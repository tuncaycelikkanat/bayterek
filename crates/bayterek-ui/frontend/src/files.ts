// The file browser: a list, the drops and the properties of one folder. All
// three show the same selection. Files change only through the commands in
// `api.ts`, which check and record everything.

import * as api from "./api.js";
import { ask, isAsking } from "./ask.js";
import { type Child, byId, el, visible } from "./dom.js";
import { type DropItem, Droplets, type Way } from "./droplets.js";
import { fold, formatSize, language, t } from "./i18n.js";
import { type EntryKind, KINDS, icon, kindOf } from "./kinds.js";
import { List } from "./list.js";
import { type MenuItem, closeMenu, isMenuOpen, showMenu } from "./menu.js";
import { hasPicture, loadPicture } from "./pictures.js";

const SORTS = ["name", "size", "modified", "kind"] as const;
type Sort = (typeof SORTS)[number];

/** The program counts only so far. */
const MAX_COUNT = 1000;
const SLOW = 400;
const VERY_SLOW = 8000;

export interface FilesOptions {
  failureText(error: unknown): string;
  /** Tells where a folder comes from, for the names that lead to it. */
  explain(folder: string[]): Child[];
  /** Files changed, so other views are out of date. */
  changed(): void;
}

interface Item {
  index: number;
  entry: api.Entry;
  kind: EntryKind;
  hidden: boolean;
  /** Unique in the folder. */
  key: string;
}

/** From 0 to 1. Each step means many times more, so small drops stay visible. */
function sizeOf({ entry }: Item): number {
  if (entry.size === null) return 0.25;
  const most = entry.kind === "folder" ? MAX_COUNT : 4 * 1024 ** 3;
  return Math.min(1, Math.log(1 + entry.size) / Math.log(1 + most));
}

function sizeText(entry: api.Entry): string {
  if (entry.size === null) return "";
  if (entry.kind === "file") return formatSize(entry.size);
  const count = entry.size >= MAX_COUNT ? `${MAX_COUNT}+` : String(entry.size);
  return t("files.items", { count });
}

/** Like `ls` writes them. */
const modeText = (mode: number) =>
  [...mode.toString(8).padStart(3, "0").slice(-3)]
    .map((digit) => [..."rwx"].map((letter, bit) => (Number(digit) & (4 >> bit) ? letter : "-")).join(""))
    .join("");

const keyOf = (folder: string[]) => folder.map((name) => `/${name}`).join("");

export class Files {
  private listing: api.Listing | null = null;
  private items: Item[] = [];
  private drawn = new Set<number>();
  private selected: number | null = null;
  /** The key of the entry that was selected last in each folder. */
  private readonly remembered = new Map<string, string>();
  private error: (() => string) | null = null;
  /** What just happened, until the next action. */
  private news: (() => string) | null = null;
  /** The change that the news are about, if it can be taken back. */
  private newsUndo: number | null = null;
  /** Changes since the start that can be taken back, the newest last. */
  private readonly undoable: number[] = [];
  /** One change at a time. */
  private changing = false;
  /** The entry that waits for its new place. */
  private cut: { folder: string; key: string; name: string } | null = null;
  private waiting: "slow" | "very-slow" | null = null;
  private request = 0;
  private started = false;
  private sort: Sort;
  private down: boolean;
  private readonly droplets: Droplets;
  private readonly list: List;
  private readonly ui = {
    back: byId<HTMLButtonElement>("files-back"),
    forward: byId<HTMLButtonElement>("files-forward"),
    up: byId<HTMLButtonElement>("files-up"),
    path: byId("files-path"),
    search: byId<HTMLInputElement>("files-search"),
    hidden: byId<HTMLInputElement>("files-hidden"),
    sort: byId<HTMLSelectElement>("files-sort"),
    direction: byId<HTMLButtonElement>("files-direction"),
    list: byId("files-list"),
    empty: byId("files-empty"),
    canvas: byId<HTMLCanvasElement>("files-canvas"),
    detail: byId("files-detail"),
    note: byId("files-note"),
    legend: byId("files-legend"),
  };

  constructor(private readonly options: FilesOptions) {
    const { ui } = this;
    const select = (index: number | null) => this.select(index);
    const open = (index: number) => this.open(index);
    const menu = (index: number | null, x: number, y: number) => {
      this.select(index);
      this.showMenu(x, y);
    };
    this.droplets = new Droplets(byId<HTMLCanvasElement>("files-water"), ui.canvas, {
      select,
      open,
      menu,
      showRest: () => this.list.focus(),
      put: (index, into) => this.putInto(index, into),
      resized: () => {
        // Another number of drops may fit now.
        if (this.listing && this.dropCount() !== this.drawn.size) this.drawDrops("refresh");
      },
    });
    this.list = new List(ui.list, { select, open, menu, touch: (index) => this.droplets.touch(index) });

    const sort = localStorage.getItem("files.sort");
    this.sort = SORTS.find((name) => name === sort) ?? "name";
    this.down = localStorage.getItem("files.down") === "true";
    ui.hidden.checked = localStorage.getItem("files.hidden") === "true";

    ui.back.onclick = () => this.back();
    ui.forward.onclick = () => this.forward();
    ui.up.onclick = () => this.up();
    ui.search.oninput = () => this.showSearch();
    ui.search.onkeydown = (event) => {
      const first = this.shownItems()[0];
      if (event.key === "ArrowDown") this.list.focus();
      else if (event.key === "Enter" && first) {
        this.select(first.index);
        this.list.focus();
      } else return;
      event.preventDefault();
    };
    ui.hidden.onchange = () => {
      localStorage.setItem("files.hidden", String(ui.hidden.checked));
      const chosen = this.items.find((item) => item.index === this.selected);
      if (chosen?.hidden && !ui.hidden.checked) this.selected = null;
      this.drawDrops("refresh");
      this.render();
    };
    ui.sort.onchange = () => {
      this.sort = SORTS.find((name) => name === ui.sort.value) ?? "name";
      // The largest and the newest are what people look for.
      this.setDirection(this.sort === "size" || this.sort === "modified");
    };
    ui.direction.onclick = () => this.setDirection(!this.down);
  }

  /** Opens the home directory the first time, and looks for changes later. */
  start(): void {
    if (!this.started) {
      this.started = true;
      this.load(() => api.openParent(0), "refresh");
    } else this.refresh();
  }

  /** Opens a folder of the last scan. */
  openScanned(scan: number, folder: number): void {
    this.started = true;
    this.load(() => api.openScanned(scan, folder), "refresh");
  }

  refresh(): void {
    // The numbers in an open question belong to the old listing.
    if (this.listing && this.waiting === null && !this.changing && !isAsking()) this.load(() => api.refresh(), "refresh");
  }

  updateColors(): void {
    this.droplets.updateColors();
  }

  /** Handles a key of the whole page. Returns whether it did something. */
  key(event: KeyboardEvent): boolean {
    if (isMenuOpen() || isAsking()) return false;
    const { ui } = this;
    const writes = event.target === ui.search;
    const only = (key: "ctrlKey" | "altKey") =>
      event[key] && !event.metaKey && !event.shiftKey && !(key === "ctrlKey" ? event.altKey : event.ctrlKey);
    const letter = event.key.toLowerCase();
    if (only("altKey")) {
      if (event.key === "ArrowLeft") this.back();
      else if (event.key === "ArrowRight") this.forward();
      else if (event.key === "ArrowUp") this.up();
      else if (event.key === "Home") this.openParent(0);
      else if (event.key === ".") ui.hidden.click();
      else return false;
    } else if (event.ctrlKey && !event.altKey && !event.metaKey) {
      if (letter === "f") {
        ui.search.focus();
        ui.search.select();
      } else if (letter === "h") ui.hidden.click();
      else if (letter === "c" && event.shiftKey) this.copyPath();
      else if (letter === "n" && event.shiftKey) void this.askForFolder();
      else if (letter === "x" && !writes) this.cutSelected();
      else if (letter === "v" && !writes) this.paste();
      else if (letter === "z" && !writes) this.undo(this.undoable.at(-1));
      else if (letter === "r") this.refresh();
      else if (letter === "+" || letter === "=") this.droplets.zoom(0.85);
      else if (letter === "-") this.droplets.zoom(1 / 0.85);
      else if (letter === "0") this.droplets.resetView();
      else return false;
    } else if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
      const { x, y } = this.list.menuPlace();
      this.showMenu(x, y);
    } else if (event.key === "F5") this.refresh();
    else if (event.key === "Escape") {
      if (ui.search.value) this.clearSearch();
      else if (this.selected === null && this.cut) {
        this.cut = null;
        this.renderList();
        this.renderNote();
      } else this.select(null);
      if (writes) this.ui.list.focus();
    } else if (event.key === "Backspace" && !writes) this.up();
    else if (event.key === "Delete" && !writes) void this.askToDiscard();
    else if (event.key === "F2") void this.askForName();
    else {
      const free = !(event.target instanceof HTMLSelectElement) && !writes;
      // Writing anywhere starts a search. The letter goes into the field.
      if (free && !event.altKey && !event.metaKey && /^[\p{L}\p{N}._-]$/u.test(event.key)) ui.search.focus();
      return false;
    }
    return true;
  }

  back(): void {
    if (this.listing?.canBack) this.load(() => api.goBack(), "travel");
  }

  forward(): void {
    if (this.listing?.canForward) this.load(() => api.goForward(), "travel");
  }

  private up(): void {
    this.openParent((this.listing?.folder.length ?? 0) - 1);
  }

  private openParent(depth: number): void {
    const { folder } = this.listing ?? { folder: [] };
    const left = folder[depth];
    if (depth < 0 || left === undefined) return;
    // The folder that we leave is selected there.
    this.remembered.set(keyOf(folder.slice(0, depth)), left);
    this.load(() => api.openParent(depth), "travel");
  }

  private open(index: number): void {
    const { listing } = this;
    const entry = listing?.entries[index];
    if (!listing || !entry) return;
    this.select(index);
    if (entry.kind === "folder") this.load(() => api.openFolder(listing.listing, index), "travel");
    else if (entry.kind === "mount") this.fail({ code: "mount", detail: "" });
    else if (entry.kind === "link") this.fail({ code: "not-a-folder", detail: "" });
    else if (entry.kind === "file") {
      const name = visible(entry.name);
      this.act(api.openFile(listing.listing, index), () => t("files.opened", { name }));
    } else this.fail({ code: "not-a-file", detail: "" });
  }

  /** Waits for something that does not change the folder. */
  private act(work: Promise<unknown>, news: () => string): void {
    const { request } = this;
    work.then(
      () => {
        if (request !== this.request) return;
        this.error = null;
        this.clearNews();
        this.news = news;
        this.renderNote();
      },
      (error: unknown) => {
        if (request === this.request) this.fail(error);
      },
    );
  }

  private showOutside(): void {
    if (this.listing) this.act(api.showOutside(this.listing.listing, this.selected), () => t("files.shownOutside"));
  }

  private copyPath(): void {
    if (!this.listing) return;
    const work = api.pathOf(this.listing.listing, this.selected).then((path) => navigator.clipboard.writeText(path));
    this.act(work, () => t("files.copied"));
  }

  /** Changes files, then reads the folder again, whatever happened. */
  private change(work: () => Promise<api.Changed>, news: (name: string) => string, follow = true): void {
    if (this.changing || !this.listing) return;
    this.changing = true;
    const place = keyOf(this.listing.folder);
    const finish = (after: () => void) => {
      this.changing = false;
      this.options.changed();
      this.load(() => api.refresh(), "refresh", after);
    };
    work().then(
      ({ id, name }) => {
        if (follow) this.remembered.set(place, name);
        finish(() => {
          this.news = () => news(visible(name));
          this.newsUndo = this.undoable.at(-1) === id ? id : null;
          this.renderNote();
        });
      },
      (error: unknown) => {
        this.droplets.takeBack();
        finish(() => this.fail(error));
      },
    );
  }

  /** For changes that can be taken back. */
  private async remember(work: Promise<api.Changed>): Promise<api.Changed> {
    const changed = await work;
    this.undoable.push(changed.id);
    return changed;
  }

  private undo(id: number | undefined): void {
    if (id === undefined) return;
    const forget = () => {
      const at = this.undoable.indexOf(id);
      if (at >= 0) this.undoable.splice(at, 1);
    };
    // A failed undo would fail again and hide older ones. History still has it.
    this.change(() => api.undo(id).finally(forget), (name) => t("files.undone", { name }));
  }

  private selectedItem(): Item | undefined {
    return this.items.find((item) => item.index === this.selected);
  }

  private checkName(name: string, old: string | null): string | null {
    if (!name.trim()) return t("error.bad-name");
    if (/[/\p{Cc}]/u.test(name) || name === "." || name === "..") return t("error.bad-name");
    if (new TextEncoder().encode(name).length > 255) return t("files.longName");
    if (name !== old && this.items.some((item) => item.entry.name === name)) return t("files.nameTaken");
    return null;
  }

  private async askForFolder(): Promise<void> {
    const { listing } = this;
    if (!listing) return;
    const name = await ask({
      title: t("files.newFolder"),
      yes: t("files.create"),
      value: "",
      check: (value) => this.checkName(value, null),
    });
    if (name === null) return;
    this.change(() => this.remember(api.createFolder(this.number(), name)), (done) => t("files.created", { name: done }));
  }

  private async askForName(): Promise<void> {
    const item = this.selectedItem();
    if (!item || !this.listing) return;
    const { listing } = this.listing;
    const old = item.entry.name;
    const dot = item.entry.kind === "file" ? old.lastIndexOf(".") : -1;
    const name = await ask({
      title: t("files.rename"),
      yes: t("files.rename.yes"),
      value: old,
      // The end tells the type of a file, so it usually stays.
      selected: dot > 0 ? dot : old.length,
      check: (value) => this.checkName(value, old),
    });
    if (name === null || name === old) return;
    this.change(() => this.remember(api.rename(listing, item.index, name)), (done) => t("files.renamed", { name: done }));
  }

  private async askToDiscard(): Promise<void> {
    const item = this.selectedItem();
    if (!item || !this.listing) return;
    const { listing, folder } = this.listing;
    const path = ["~", ...folder, item.entry.name].map(visible).join("/");
    // Programs keep their data in hidden places. Everything else only needs undo.
    if (item.hidden || folder.some((name) => name.startsWith("."))) {
      const answer = await ask({ title: t("files.discard.title"), text: `${path}\n\n${t("files.discard.hidden")}`, yes: t("confirm.yes"), danger: true });
      if (answer === null) return;
    }
    const rows = this.shownItems();
    const at = rows.findIndex(({ index }) => index === item.index);
    const next = rows[at + 1] ?? rows[at - 1];
    if (next) this.remembered.set(keyOf(folder), next.key);
    this.change(() => this.remember(api.discard(listing, item.index)), (name) => t("files.discarded", { name }), false);
  }

  private cutSelected(): void {
    const item = this.selectedItem();
    const { listing } = this;
    if (!item || !listing) return;
    const cut = { folder: keyOf(listing.folder), key: item.key, name: item.entry.name };
    this.act(api.cut(listing.listing, item.index).then(() => {
      this.cut = cut;
      this.renderList();
    }), () => t("files.cut.done", { name: visible(cut.name) }));
  }

  private paste(): void {
    if (!this.cut) return;
    const work = async () => {
      const changed = await this.remember(api.paste(this.number()));
      this.cut = null;
      return changed;
    };
    this.change(work, (name) => t("files.moved", { name }));
  }

  private putInto(index: number, into: number): void {
    const folder = this.items.find((item) => item.index === into);
    if (!folder || this.changing) return this.droplets.takeBack();
    const target = visible(folder.entry.name);
    const work = () => this.remember(api.putInto(this.number(), index, into));
    this.change(work, (name) => t("files.movedInto", { name, folder: target }), false);
  }

  /** The number of the listing that is shown. */
  private number(): number {
    return this.listing?.listing ?? 0;
  }

  /** The actions for the selected entry, or for the folder. */
  private actionsFor(): MenuItem[] {
    const { selected } = this;
    const item = this.items.find((candidate) => candidate.index === selected);
    const items: MenuItem[] = [];
    if (item && (item.entry.kind === "folder" || item.entry.kind === "file")) {
      items.push({ label: t("files.open"), key: t("files.key.enter"), run: () => this.open(item.index) });
    }
    items.push({ label: t("files.showOutside"), run: () => this.showOutside() });
    items.push({ label: t("files.copyPath"), key: "Ctrl+Shift+C", run: () => this.copyPath() });
    return items;
  }

  /** The actions that change something. */
  private changesFor(): MenuItem[] {
    const item = this.selectedItem();
    if (item && item.entry.kind !== "mount" && item.entry.kind !== "other") {
      return [
        { label: t("files.rename"), key: "F2", run: () => void this.askForName() },
        { label: t("files.cut"), key: "Ctrl+X", run: () => this.cutSelected() },
        { label: t("files.discard"), key: t("files.key.delete"), run: () => void this.askToDiscard() },
      ];
    }
    return [
      { label: t("files.newFolder"), key: "Ctrl+Shift+N", run: () => void this.askForFolder() },
      { label: t("files.paste"), key: "Ctrl+V", run: () => this.paste(), disabled: !this.cut },
    ];
  }

  private showMenu(x: number, y: number): void {
    if (this.listing) showMenu(x, y, [...this.actionsFor(), null, ...this.changesFor()]);
  }

  /** Fills the drops of pictures one after the other. */
  private loadPictures(): void {
    const { listing } = this;
    if (!listing) return;
    const folder = keyOf(listing.folder);
    for (const item of this.items) {
      if (!this.drawn.has(item.index) || !hasPicture(item.entry)) continue;
      const wanted = () => this.listing === listing && this.drawn.has(item.index);
      void loadPicture(folder, listing.listing, item.index, item.entry, false, wanted).then((picture) => {
        if (picture && wanted()) this.droplets.setPicture(item.index, picture);
      });
    }
  }

  private fail(error: unknown): void {
    this.clearNews();
    this.error = () => this.options.failureText(error);
    this.renderNote();
  }

  /**
   * The newest request wins, so a folder that does not answer never blocks the
   * browser. After an error, the old folder stays.
   */
  private load(open: () => Promise<api.Listing>, kind: "travel" | "refresh", after = () => {}): void {
    this.request += 1;
    const { request } = this;
    const isNewest = () => request === this.request;
    this.waiting = null;
    const timers = ([["slow", SLOW], ["very-slow", VERY_SLOW]] as const).map(([state, delay]) =>
      setTimeout(() => {
        if (!isNewest()) return;
        this.waiting = state;
        this.renderNote();
      }, delay),
    );
    const finish = () => {
      timers.forEach(clearTimeout);
      if (isNewest()) this.waiting = null;
      return isNewest();
    };
    open().then(
      (listing) => {
        if (!finish()) return;
        this.show(listing, kind);
        after();
      },
      (error: unknown) => {
        if (finish()) this.fail(error);
        else return;
        // The numbers of an old listing are useless, so get new ones.
        if ((error as Partial<api.Failure>).code === "stale-listing") this.refresh();
      },
    );
  }

  private show(listing: api.Listing, kind: "travel" | "refresh"): void {
    const old = this.listing;
    const same = old !== null && keyOf(old.folder) === keyOf(listing.folder);
    if (same && JSON.stringify(old.entries) === JSON.stringify(listing.entries)) {
      // Only the number is new.
      this.listing = listing;
      this.loadPictures();
      if (kind === "travel") this.error = null;
      this.clearNews();
      this.render();
      return;
    }
    const way = this.wayTo(listing);
    this.listing = listing;
    this.error = null;
    this.clearNews();
    closeMenu();
    const seen = new Set<string>();
    this.items = listing.entries.map((entry, index) => {
      const key = seen.has(entry.name) ? `${entry.name}/${index}` : entry.name;
      seen.add(key);
      return { index, entry, kind: kindOf(entry), hidden: entry.name.startsWith("."), key };
    });
    const key = this.remembered.get(keyOf(listing.folder));
    this.selected = this.items.find((item) => item.key === key && this.isShown(item))?.index ?? null;
    if (!same) this.ui.search.value = "";
    this.drawDrops(way);
    if (!same) this.list.scrollToTop();
    this.render();
  }

  /** How the drops of the new folder follow the old ones. */
  private wayTo(listing: api.Listing): Way {
    const from = this.listing?.folder;
    const to = listing.folder;
    if (!from) return "refresh";
    const [before, after] = [keyOf(from), keyOf(to)];
    if (before === after) return "refresh";
    if (after.startsWith(`${before}/`)) {
      const index = this.items.find((item) => item.key === to[from.length])?.index;
      return index === undefined ? "jump" : { into: index };
    }
    if (before.startsWith(`${after}/`)) return { outOf: keyOf(from.slice(0, to.length + 1)) };
    return "jump";
  }

  private select(index: number | null): void {
    this.selected = index;
    const item = this.items.find((candidate) => candidate.index === index);
    if (this.listing) {
      const key = keyOf(this.listing.folder);
      if (item) this.remembered.set(key, item.key);
      else this.remembered.delete(key);
    }
    this.error = null;
    this.clearNews();
    if (item && !this.drawn.has(item.index)) this.drawDrops("refresh");
    this.droplets.select(index);
    this.list.select(index);
    this.renderDetail();
    this.renderNote();
  }

  private clearNews(): void {
    this.news = null;
    this.newsUndo = null;
  }

  private isShown(item: Item): boolean {
    return this.ui.hidden.checked || !item.hidden;
  }

  private matches(item: Item): boolean {
    const text = fold(visible(item.entry.name));
    return fold(this.ui.search.value)
      .split(/\s+/)
      .every((word) => text.includes(word));
  }

  private compareNames(a: Item, b: Item): number {
    return a.entry.name.localeCompare(b.entry.name, language(), { numeric: true }) || a.index - b.index;
  }

  /** The rows of the list. */
  private shownItems(): Item[] {
    const isFolder = (item: Item) => Number(item.kind === "folder");
    const value = ({ entry }: Item) => (this.sort === "size" ? entry.size : entry.modified);
    const compare = (a: Item, b: Item): number => {
      if (this.sort === "name") return this.compareNames(a, b);
      if (this.sort === "kind") return KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind);
      return (value(a) ?? 0) - (value(b) ?? 0);
    };
    return this.items
      .filter((item) => this.isShown(item) && this.matches(item))
      .sort((a, b) => {
        const order = isFolder(b) - isFolder(a);
        if (order) return order;
        if (this.sort !== "name" && this.sort !== "kind") {
          // Unknown values are last in both directions.
          const unknown = Number(value(a) === null) - Number(value(b) === null);
          if (unknown) return unknown;
        }
        return compare(a, b) * (this.down ? -1 : 1) || this.compareNames(a, b);
      });
  }

  private dropCount(): number {
    const count = this.items.filter((item) => this.isShown(item)).length;
    const capacity = this.droplets.capacity();
    return count > capacity ? capacity - 1 : count;
  }

  /**
   * The order does not depend on the sorting of the list, and hidden entries
   * are last, so that drops keep their places.
   */
  private drawDrops(way: Way): void {
    const { listing } = this;
    if (!listing) return;
    const all = this.items
      .filter((item) => this.isShown(item))
      .sort(
        (a, b) =>
          Number(a.hidden) - Number(b.hidden) ||
          Number(b.kind === "folder") - Number(a.kind === "folder") ||
          this.compareNames(a, b),
      );
    const drawn = all.slice(0, this.dropCount());
    const chosen = all.find((item) => item.index === this.selected);
    if (chosen && !drawn.includes(chosen)) drawn[drawn.length - 1] = chosen;
    this.drawn = new Set(drawn.map((item) => item.index));
    const drops: DropItem[] = drawn.map((item) => ({
      index: item.index,
      key: item.key,
      label: visible(item.entry.name),
      kind: item.kind,
      size: sizeOf(item),
      hidden: item.hidden,
    }));
    if (all.length > drawn.length) {
      const label = `+${all.length - drawn.length}`;
      // No file name can contain a slash.
      drops.push({ index: null, key: "/", label, kind: "other", size: 1, hidden: false });
    }
    const { folder } = listing;
    this.droplets.show({ key: keyOf(folder), label: visible(folder.at(-1) ?? t("files.home")), items: drops }, way);
    this.droplets.select(this.selected);
    this.highlight();
    this.loadPictures();
  }

  private highlight(): void {
    const found = this.items.filter((item) => this.matches(item)).map((item) => item.index);
    this.droplets.highlight(this.ui.search.value.trim() ? new Set(found) : null);
  }

  private showSearch(): void {
    this.highlight();
    this.list.scrollToTop();
    this.renderList();
    this.renderNote();
  }

  private clearSearch(): void {
    this.ui.search.value = "";
    this.showSearch();
  }

  private setDirection(down: boolean): void {
    this.down = down;
    localStorage.setItem("files.sort", this.sort);
    localStorage.setItem("files.down", String(down));
    this.render();
  }

  render(): void {
    const { ui, listing } = this;
    for (const [button, key, enabled] of [
      [ui.back, "files.back", listing?.canBack],
      [ui.forward, "files.forward", listing?.canForward],
      [ui.up, "files.up", (listing?.folder.length ?? 0) > 0],
    ] as const) {
      button.title = t(key);
      button.setAttribute("aria-label", t(key));
      button.disabled = !enabled;
    }
    ui.search.placeholder = t("files.search");
    ui.search.setAttribute("aria-label", t("files.search"));
    byId("files-hidden-label").textContent = t("files.hidden");
    byId("files-sort-label").textContent = t("files.sort");
    ui.sort.replaceChildren(
      ...SORTS.map((name) => {
        const option = el("option", "", t(`files.sort.${name}`));
        option.value = name;
        return option;
      }),
    );
    ui.sort.value = this.sort;
    ui.direction.textContent = this.down ? "↓" : "↑";
    ui.direction.title = t(this.down ? "files.down" : "files.ascending");
    ui.direction.setAttribute("aria-label", ui.direction.title);
    ui.list.setAttribute("aria-label", t("files.list"));
    ui.canvas.setAttribute("aria-label", t("files.label"));
    this.renderPath();
    this.renderList();
    this.renderDetail();
    this.renderNote();
  }

  private renderPath(): void {
    const { path } = this.ui;
    const hadFocus = path.contains(document.activeElement);
    path.setAttribute("aria-label", t("files.path"));
    const names = [t("files.home"), ...(this.listing?.folder.map(visible) ?? [])];
    const buttons = names.map((name, depth) => {
      const button = el("button", "", name);
      button.type = "button";
      if (depth === names.length - 1) button.setAttribute("aria-current", "page");
      button.onclick = () => this.openParent(depth);
      return button;
    });
    path.replaceChildren(...buttons);
    path.scrollLeft = path.scrollWidth;
    if (hadFocus) buttons.at(-1)?.focus();
  }

  private renderList(): void {
    const items = this.shownItems();
    this.list.set(
      items.map((item) => ({
        index: item.index,
        className: `${item.hidden ? "hidden-file" : ""} ${this.isCut(item) ? "cut" : ""}`,
        fill: () => [
          icon(item.kind),
          el("span", "name", visible(item.entry.name)),
          el("span", "size", sizeText(item.entry)),
        ],
      })),
    );
    this.list.select(this.selected);
    const text = !this.listing
      ? ""
      : this.items.length === 0
        ? t("files.empty")
        : this.ui.search.value.trim()
          ? t("files.noMatch")
          : t("files.onlyHidden");
    this.ui.empty.textContent = items.length === 0 ? text : "";
  }

  private isCut(item: Item): boolean {
    return this.cut !== null && this.listing !== null && this.cut.folder === keyOf(this.listing.folder) && this.cut.key === item.key;
  }

  private renderDetail(): void {
    const { listing } = this;
    if (!listing) return this.ui.detail.replaceChildren();
    const item = this.items.find((candidate) => candidate.index === this.selected);
    const folder = item ? [...listing.folder, item.entry.name] : listing.folder;
    const kind = item?.kind ?? "folder";
    const rows: [string, string][] = [[t("files.type"), t(`files.kind.${kind}`)]];
    if (item) {
      const { entry } = item;
      if (entry.size !== null) {
        const exact = entry.kind === "file" && entry.size >= 1024;
        const bytes = exact ? ` (${t("files.bytes", { count: entry.size.toLocaleString(language()) })})` : "";
        rows.push([t(entry.kind === "file" ? "detail.size" : "files.inside"), sizeText(entry) + bytes]);
      } else if (entry.kind === "folder") rows.push([t("files.inside"), t("files.unreadable")]);
      if (entry.target !== null) rows.push([t("files.target"), visible(entry.target)]);
      if (entry.modified !== null) {
        rows.push([t("files.modified"), new Date(entry.modified * 1000).toLocaleString(language())]);
      }
      if (entry.mode !== null && entry.kind !== "link") rows.push([t("files.mode"), modeText(entry.mode)]);
    } else {
      const files = this.items.filter((other) => other.entry.kind === "file");
      const bytes = files.reduce((sum, { entry }) => sum + (entry.size ?? 0), 0);
      rows.push([t("files.inside"), t("files.items", { count: this.items.length })]);
      rows.push([t("files.filesHere"), formatSize(bytes)]);
    }
    const path = ["~", ...folder.map(visible)].join("/");
    const title = el("h2", "", item ? visible(item.entry.name) : visible(folder.at(-1) ?? t("files.home")));
    const notes: Child[] = [];
    if (kind === "mount") notes.push(el("p", "muted note", t("error.mount")));
    if (kind === "link") notes.push(el("p", "muted note", t("files.linkNote")));
    const openItem = item && (item.entry.kind === "folder" || item.entry.kind === "file");
    const buttons = openItem ? [el("button", "primary", t("files.open"))] : [];
    if (openItem) buttons[0]!.onclick = () => this.open(item.index);
    const more = el("button", "", `${t("files.more")} ▾`);
    more.setAttribute("aria-haspopup", "menu");
    more.onclick = () => {
      const { left, bottom } = more.getBoundingClientRect();
      this.showMenu(left, bottom + 4);
    };
    buttons.push(more);
    for (const button of buttons) button.type = "button";
    const preview = el("div", "preview");
    preview.hidden = true;
    if (item && hasPicture(item.entry)) {
      const wanted = () => this.listing === listing && this.selected === item.index;
      void loadPicture(keyOf(listing.folder), listing.listing, item.index, item.entry, true, wanted).then((picture) => {
        if (!picture || !wanted()) return;
        // WebKit can lose the contents of a canvas that is taken out and put back.
        const copy = el("canvas");
        [copy.width, copy.height] = [picture.width, picture.height];
        copy.getContext("2d")?.drawImage(picture, 0, 0);
        preview.replaceChildren(copy);
        preview.hidden = false;
      });
    }
    this.ui.detail.replaceChildren(
      preview,
      el("div", "head", icon(kind), title),
      el("p", "path", path),
      el("dl", "", ...rows.flatMap(([name, value]) => [el("dt", "", name), el("dd", "", value)])),
      ...notes,
      el("div", "buttons", ...buttons),
      ...(kind === "folder" && folder.length > 0 ? this.options.explain(folder) : []),
    );
  }

  private renderNote(): void {
    const { note, legend } = this.ui;
    note.textContent = this.waiting ? t(`files.${this.waiting}`) : (this.error?.() ?? this.news?.() ?? this.counts());
    const undo = this.newsUndo;
    if (undo !== null && !this.waiting && !this.error) {
      const button = el("button", "", t("restore"));
      button.type = "button";
      button.title = "Ctrl+Z";
      button.onclick = () => this.undo(undo);
      note.append(" ", button);
    }
    note.classList.toggle("error", this.error !== null || this.waiting === "very-slow");
    const present = new Set(this.items.filter((item) => this.isShown(item)).map((item) => item.kind));
    legend.replaceChildren(...KINDS.filter((kind) => present.has(kind)).map((kind) => el("li", kind, t(`files.kind.${kind}`))));
  }

  private counts(): string {
    if (!this.listing) return "";
    const hidden = this.items.filter((item) => item.hidden && !this.ui.hidden.checked);
    if (this.ui.search.value.trim()) {
      const parts = [t("files.found", { count: this.shownItems().length })];
      const more = hidden.filter((item) => this.matches(item)).length;
      if (more > 0) parts.push(t("files.foundHidden", { count: more }));
      return parts.join(" · ");
    }
    const parts = [t("files.items", { count: this.items.length - hidden.length })];
    if (this.cut) parts.push(t("files.cut.waiting", { name: visible(this.cut.name) }));
    if (hidden.length > 0) parts.push(t("files.hiddenCount", { count: hidden.length }));
    return parts.join(" · ");
  }
}
