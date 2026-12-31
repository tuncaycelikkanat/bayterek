// The file browser: a list, the drops and the properties of one folder. All
// three show the same selection. Files change only through the commands in
// `api.ts`, which check and record everything.

import * as api from "./api.js";
import { ask, isAsking } from "./ask.js";
import { type Child, byId, el, visible } from "./dom.js";
import { type DropItem, Droplets, type Way } from "./droplets.js";
import { fold, formatSize, language, t } from "./i18n.js";
import { Preview } from "./preview.js";
import { type EntryKind, KINDS, icon, kindOf, sign, type Sign } from "./kinds.js";
import { List, type SelectMode } from "./list.js";
import { type MenuItem, closeMenu, isMenuOpen, showMenu } from "./menu.js";
import { hasPicture, loadPicture } from "./pictures.js";

const SORTS = ["name", "size", "modified", "kind"] as const;
type Sort = (typeof SORTS)[number];

/** The program counts only so far. */
const MAX_COUNT = 1000;
const SLOW = 400;
const WATCH = 3000;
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
  return entry.size >= MAX_COUNT ? t("files.items", { count: `${MAX_COUNT}+` }) : itemsText(entry.size);
}

const dateText = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString(language(), { dateStyle: "medium", timeStyle: "short" });

/** Short enough for the list. */
function shortDate({ modified }: api.Entry): string {
  if (modified === null) return "";
  const date = new Date(modified * 1000);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return date.toLocaleTimeString(language(), { timeStyle: "short" });
  const isRecent = Math.abs(now.getTime() - date.getTime()) < 300 * 24 * 3600 * 1000;
  return date.toLocaleDateString(language(), isRecent ? { day: "numeric", month: "short" } : { dateStyle: "short" });
}

/** Like `ls` writes them. */
const modeText = (mode: number) =>
  [...mode.toString(8).padStart(3, "0").slice(-3)]
    .map((digit) => [..."rwx"].map((letter, bit) => (Number(digit) & (4 >> bit) ? letter : "-")).join(""))
    .join("");

function itemsText(count: number): string {
  return count === 1 ? t("files.item") : t("files.items", { count });
}

const canOpen = ({ entry }: Item) => entry.kind === "folder" || entry.kind === "file";

const isStale = (error: unknown) => (error as Partial<api.Failure>).code === "stale-listing";

const keyOf = (folder: string[]) => folder.map((name) => `/${name}`).join("");

export class Files {
  private listing: api.Listing | null = null;
  private items: Item[] = [];
  private drawn = new Set<number>();
  private chosen: ReadonlySet<number> = new Set();
  /** The chosen entry that the keys move from. */
  private selected: number | null = null;
  /** Where a range starts. */
  private anchor: number | null = null;
  /** What to choose when the folder is read again after a change. */
  private follow: { place: string; keys: string[] } | null = null;
  /** The rows of the list, until something that they depend on changes. */
  private sorted: { state: string; items: Item[] } | null = null;
  /** The entries in the order of their drops, without hidden ones if those are not shown. */
  private order: { hidden: boolean; items: Item[] } | null = null;
  private collator: { language: string; compare: (a: string, b: string) => number } | null = null;
  /** The key of the entry that was selected last in each folder. */
  private readonly remembered = new Map<string, string>();
  private error: (() => string) | null = null;
  /** What just happened, until the next action. */
  private news: (() => string) | null = null;
  /** The changes that the news are about, if they can be taken back. */
  private newsUndo: number[] | null = null;
  /** What each action since the start changed, the newest last. */
  private readonly undoable: number[][] = [];
  /** One change at a time. */
  private changing = false;
  /** The entries that wait to be moved or copied. */
  private taken: { copy: boolean; folder: string; items: { key: string; name: string }[] } | null = null;
  /** The names in `taken`, to find them faster. */
  private cut: { taken: object; keys: Set<string> } | null = null;
  /** The space of folders of this listing. Null while it is calculated. */
  private readonly sizes = new Map<string, api.Size | null>();
  private searching = 0;
  /** A change did not read the folder again, because somebody left it. */
  private outdated = false;
  private waiting: "slow" | "very-slow" | null = null;
  private request = 0;
  private hiddenShown = false;
  /** Names of the folders for downloads, pictures and so on. */
  private places: string[][] = [];
  /** The newest request goes to another folder. */
  private traveling = false;
  private started = false;
  private sort: Sort;
  private down: boolean;
  private readonly droplets: Droplets;
  private readonly list: List;
  private readonly preview: Preview;
  /** Follows the pointer while something is dragged. */
  private ghost: HTMLElement | null = null;
  /** Where the list was scrolled to in each folder. */
  private readonly scrolled = new Map<string, number>();
  private readonly ui = {
    back: byId<HTMLButtonElement>("files-back"),
    forward: byId<HTMLButtonElement>("files-forward"),
    up: byId<HTMLButtonElement>("files-up"),
    path: byId("files-path"),
    search: byId<HTMLInputElement>("files-search"),
    hidden: byId<HTMLButtonElement>("files-hidden"),
    places: byId("files-places"),
    sort: byId<HTMLSelectElement>("files-sort"),
    direction: byId<HTMLButtonElement>("files-direction"),
    list: byId("files-list"),
    empty: byId("files-empty"),
    canvas: byId<HTMLCanvasElement>("files-canvas"),
    detail: byId("files-detail"),
    note: byId("files-note"),
    spoken: byId("files-spoken"),
    progress: byId("files-progress"),
    copied: byId("files-copied"),
    stop: byId<HTMLButtonElement>("files-stop"),
    legend: byId("files-legend"),
  };

  constructor(private readonly options: FilesOptions) {
    const { ui } = this;
    const select = (index: number | null, mode?: SelectMode) => this.select(index, mode);
    const open = (index: number) => this.open(index);
    const menu = (index: number | null, x: number, y: number) => {
      if (index === null || !this.chosen.has(index)) this.select(index);
      this.showMenu(x, y);
    };
    this.droplets = new Droplets(byId<HTMLCanvasElement>("files-water"), ui.canvas, {
      select,
      open,
      up: () => this.up(),
      menu,
      showRest: () => this.list.focus(),
      put: (index, into) => {
        const folder = this.items.find((item) => item.index === into);
        this.putInto(index, { item: into }, folder ? visible(folder.entry.name) : "");
      },
      carry: (index, x, y, isOutside) => this.carry(index, x, y, isOutside),
      drop: (index, at) => this.drop(index, at),
      resized: () => {
        // Another number of drops may fit now.
        if (this.listing && this.dropCount() !== this.drawn.size) this.drawDrops("refresh");
      },
    });
    this.list = new List(ui.list, {
      select,
      open,
      menu,
      touch: (index) => this.droplets.touch(index),
      walk: (index, toggle) => this.walk(index, toggle),
      carry: (index, x, y) => this.carry(index, x, y, true),
      drop: (index, at) => this.drop(index, at),
    });
    this.preview = new Preview(() => this.closePreview());
    // Downloads and other programs change folders, too.
    setInterval(() => void this.watch(), WATCH);

    const sort = localStorage.getItem("files.sort");
    this.sort = SORTS.find((name) => name === sort) ?? "name";
    this.down = localStorage.getItem("files.down") === "true";
    this.hiddenShown = localStorage.getItem("files.hidden") === "true";

    // Only names that are cut need a tooltip.
    byId("files-side").onpointerover = (event) => {
      const text = event.target instanceof Element ? event.target.closest(".row, button")?.querySelector<HTMLElement>("span") : null;
      if (text && !this.ghost) text.title = text.scrollWidth > text.clientWidth ? (text.textContent ?? "") : "";
    };
    ui.back.append(sign("back"));
    ui.forward.append(sign("forward"));
    ui.up.append(sign("up"));
    ui.hidden.append(sign("eye"));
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
    ui.hidden.onclick = () => {
      this.hiddenShown = !this.hiddenShown;
      localStorage.setItem("files.hidden", String(this.hiddenShown));
      const chosen = this.items.filter((item) => this.chosen.has(item.index) && this.isShown(item));
      this.chosen = new Set(chosen.map((item) => item.index));
      if (this.selected !== null && !this.chosen.has(this.selected)) this.selected = chosen[0]?.index ?? null;
      this.drawDrops("refresh");
      this.render();
    };
    ui.sort.onchange = () => {
      this.sort = SORTS.find((name) => name === ui.sort.value) ?? "name";
      // The largest and the newest are what people look for.
      this.setDirection(this.sort === "size" || this.sort === "modified");
    };
    ui.stop.onclick = () => void api.stopCopy();
    ui.direction.onclick = () => this.setDirection(!this.down);
  }

  /** Opens the home directory the first time, and looks for changes later. */
  start(): void {
    if (!this.started) {
      this.started = true;
      this.load(() => api.openParent(0), "refresh");
      this.loadPlaces();
    } else this.refresh();
  }

  /** Opens a folder of the last scan. */
  openScanned(scan: number, folder: number): void {
    if (!this.started) this.loadPlaces();
    this.started = true;
    this.load(() => api.openScanned(scan, folder), "travel");
  }

  private loadPlaces(): void {
    api.places().then(
      (names) => {
        this.places = names;
        this.renderPlaces();
      },
      // The list of places is only a shortcut.
      () => {},
    );
  }

  private renderPlaces(): void {
    const button = (position: number | null, folder: string[], name: string, picture: SVGElement, open: () => Promise<api.Listing>) => {
      const item = el("button", "", picture, el("span", "", name));
      item.type = "button";
      item.dataset.place = keyOf(folder);
      if (position !== null) item.dataset.position = String(position);
      item.onclick = () => this.load(open, "travel");
      return item;
    };
    const { places } = this.ui;
    // New buttons would lose the focus.
    const state = [language(), ...this.places.map(keyOf)].join("\n");
    if (places.dataset.state === state) return this.markPlace();
    places.dataset.state = state;
    places.setAttribute("aria-label", t("files.places"));
    places.replaceChildren(
      button(null, [], t("files.home"), sign("home"), () => api.openParent(0)),
      ...this.places.map((names, place) => button(place, names, visible(names.at(-1) ?? ""), icon("folder"), () => api.openPlace(place))),
    );
    this.markPlace();
  }

  private markPlace(): void {
    const here = this.listing ? this.place() : null;
    for (const button of this.ui.places.querySelectorAll("button")) {
      if (button.dataset.place === here) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    }
  }

  refresh(): void {
    // The numbers in an open question belong to the old listing.
    if (this.listing && this.waiting === null && !this.changing && !this.traveling && !isAsking()) this.load(() => api.refresh(), "refresh");
  }

  updateColors(): void {
    this.droplets.updateColors();
  }

  /** Handles a key of the whole page. Returns whether it did something. */
  key(event: KeyboardEvent): boolean {
    if (isMenuOpen() || isAsking()) return false;
    // A key that is held must not act on one entry after the other.
    const once = !event.repeat;
    // After a change, the same button can belong to the next entry.
    if (event.repeat && (event.key === "Enter" || event.key === " ") && event.target instanceof HTMLButtonElement) return true;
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
      } else if (event.shiftKey && letter === "c") this.copyPath();
      else if (event.shiftKey && letter === "n") void this.askForFolder();
      else if (!event.shiftKey && !writes && ["a", "c", "x", "v", "z"].includes(letter)) {
        if (letter === "a") this.selectAll();
        else if (letter === "x" && once) this.takeChosen(false);
        else if (letter === "c" && once) this.takeChosen(true);
        else if (letter === "v" && once) this.paste();
        else if (letter === "z" && once) this.undo(this.undoable.at(-1));
      } else if (letter === "h") ui.hidden.click();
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
      if (this.droplets.stopDrag() || this.list.stopDrag()) return true;
      if (this.preview.isOpen) {
        this.closePreview();
        return true;
      }
      if (ui.search.value) this.clearSearch();
      else if (this.selected === null && this.taken) {
        this.taken = null;
        this.renderList();
        this.renderDetail();
        this.renderNote();
      } else this.select(null);
      if (writes) this.ui.list.focus();
    } else if (event.key === " " && (event.target === ui.list || event.target === ui.canvas)) {
      if (this.preview.isOpen) this.closePreview();
      else if (this.onlyItem()) this.showPreview();
      else return false;
    } else if (event.key === "Backspace" && !writes) this.up();
    else if (event.key === "Delete" && !writes) {
      if (once) void this.askToDiscard();
    } else if (event.key === "F2") void this.askForName();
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
        if (request === this.request) this.tell(news);
      },
      (error: unknown) => {
        if (request !== this.request) return;
        this.fail(error);
        if (isStale(error)) this.refresh();
      },
    );
  }

  /** Reads the folder again if something came or went. */
  private async watch(): Promise<void> {
    const isIdle = () => !this.changing && !this.traveling && this.waiting === null && !isMenuOpen() && !isAsking() && !this.ghost;
    if (!this.listing || byId("files").hidden || !document.hasFocus() || !isIdle()) return;
    const number = this.number();
    const isOutdated = await api.isOutdated(number).catch(() => false);
    if (isOutdated && this.listing.listing === number && isIdle()) this.load(() => api.refresh(), "refresh");
  }

  private showPreview(): void {
    const item = this.onlyItem();
    if (!item || !this.listing) return this.closePreview();
    const name = visible(item.entry.name);
    if (!hasPicture(item.entry)) return this.preview.show(name, null, t("files.preview.none"));
    const { items } = this;
    const wanted = () => this.preview.isOpen && this.items === items && this.selected === item.index;
    this.preview.show(name, null, t("files.preview.waiting"));
    const read = () => api.picture(this.number(), item.index);
    void loadPicture(this.place(), item.entry, "full", wanted, read).then((picture) => {
      if (wanted()) this.preview.show(name, picture, t("files.preview.none"));
    });
  }

  private closePreview(): void {
    if (this.preview.isOpen) this.preview.close();
  }

  /** The folder at this place of the window that can take a dragged entry. */
  private targetAt(index: number, x: number, y: number): { element: HTMLElement; target: api.Target; name: string } | null {
    const button = document.elementFromPoint(x, y)?.closest<HTMLElement>("#files [data-index], #files-places button, #files-path button");
    if (!button || !this.listing) return null;
    const { index: row, position, depth } = button.dataset;
    if (row !== undefined) {
      const item = this.items.find((candidate) => candidate.index === Number(row));
      const moves = item && (item.index === index || (this.chosen.has(index) && this.chosen.has(item.index)));
      if (!item || item.kind !== "folder" || moves) return null;
      return { element: button, target: { item: item.index }, name: visible(item.entry.name) };
    }
    const name = button.textContent ?? "";
    // Everything is in the open folder already.
    if (depth !== undefined) return Number(depth) < this.listing.folder.length ? { element: button, target: { depth: Number(depth) }, name } : null;
    if (button.dataset.place === this.place()) return null;
    return { element: button, target: position === undefined ? { depth: 0 } : { place: Number(position) }, name };
  }

  /** Shows what is dragged and marks the folder below it. */
  private carry(index: number, x: number, y: number, isOutside: boolean): void {
    this.clearAim();
    if (!isOutside) return;
    const item = this.items.find((candidate) => candidate.index === index);
    if (!item || item.entry.locked) return;
    const count = this.chosen.has(index) ? this.chosenItems().length : 1;
    const target = this.targetAt(index, x, y);
    target?.element.classList.add("aim");
    let to = target?.name;
    const isOverDrops = document.elementFromPoint(x, y) === this.ui.canvas;
    const drop = isOverDrops ? this.droplets.aim({ clientX: x, clientY: y }) : null;
    if (drop !== null && drop !== index) to = visible(this.items.find((candidate) => candidate.index === drop)?.entry.name ?? "");
    this.ghost = el("div", "", `${visible(item.entry.name)}${count > 1 ? ` +${count - 1}` : ""}${to ? ` → ${to}` : ""}`);
    this.ghost.id = "files-ghost";
    document.body.append(this.ghost);
    this.ghost.style.left = `${Math.min(x + 12, innerWidth - this.ghost.offsetWidth - 4)}px`;
    this.ghost.style.top = `${Math.min(y + 14, innerHeight - this.ghost.offsetHeight - 4)}px`;
  }

  private clearAim(): void {
    this.ghost?.remove();
    this.ghost = null;
    for (const element of document.querySelectorAll("#files .aim")) element.classList.remove("aim");
  }

  private drop(index: number, at: { x: number; y: number } | null): void {
    const wasShown = this.ghost !== null;
    this.clearAim();
    if (!at || !wasShown) return;
    const isOverDrops = document.elementFromPoint(at.x, at.y) === this.ui.canvas;
    const into = isOverDrops ? this.droplets.aim({ clientX: at.x, clientY: at.y }) : null;
    this.droplets.aim(null);
    const folder = this.items.find((item) => item.index === into);
    if (folder && folder.index !== index) this.putInto(index, { item: folder.index }, visible(folder.entry.name));
    const target = this.targetAt(index, at.x, at.y);
    if (target) this.putInto(index, target.target, target.name);
  }

  private showOutside(): void {
    if (this.listing) this.act(api.showOutside(this.number(), this.lead()), () => t("files.shownOutside"));
  }

  private copyPath(): void {
    if (!this.listing) return;
    const work = api.pathOf(this.number(), this.lead()).then((path) => navigator.clipboard.writeText(path));
    this.act(work, () => t("files.copied"));
  }

  /** Tells why nothing new can start. */
  private isBusy(): boolean {
    if (this.changing) this.tell(() => t("files.busy"));
    return this.changing;
  }

  /**
   * Changes files, then reads the folder again. `work` is one command that names
   * all entries, so nothing that the page shows in the meantime can mix them up.
   * The result is told at once and does not depend on the reading.
   */
  private async change(
    work: () => Promise<api.Changes>,
    news: (what: string) => string,
    /** What to choose afterwards. Null leaves the choice alone. */
    follow: (changes: api.Changes) => string[] | null,
    remember = true,
  ): Promise<api.Changes | null> {
    if (!this.listing || this.isBusy()) return null;
    this.changing = true;
    const place = this.place();
    // An answer that is still on its way would show the folder as it was before.
    if (!this.traveling) {
      this.request += 1;
      this.waiting = null;
    }
    this.renderNote();
    let changes: api.Changes | null = null;
    let problem: unknown = null;
    try {
      changes = await work();
    } catch (error) {
      problem = error;
    }
    this.changing = false;
    this.options.changed();
    const done = changes?.done ?? [];
    const failed = changes?.failed ?? [];
    const ids = done.map(({ id }) => id);
    if (remember && ids.length > 0) this.undoable.push(ids);
    if (changes) {
      const keys = follow(changes);
      if (keys) this.follow = { place, keys };
    }
    if (done.length === 0) this.droplets.takeBack();

    const first = failed[0];
    this.clearNews();
    if (done.length > 0) {
      this.news = () => news(done.length === 1 ? `“${visible(done[0]!.name)}”` : itemsText(done.length));
    }
    if (first) {
      this.error = () => {
        const reason = this.options.failureText(first.error);
        const isAlone = failed.length + done.length === 1 || first.error.code === "cancelled";
        return isAlone ? reason : t("files.failed", { count: failed.length, name: visible(first.name), reason });
      };
    } else if (problem) this.error = () => this.options.failureText(problem);
    this.newsUndo = remember && ids.length > 0 ? ids : null;
    this.renderNote();
    // Somebody already goes to another folder. If that fails, this one is read.
    if (this.traveling) this.outdated = true;
    else this.load(() => api.refresh(), "refresh");
    return changes;
  }

  /** The same for one entry. */
  private changeOne(work: () => Promise<api.Changed>, news: (what: string) => string): void {
    void this.change(async () => ({ done: [await work()], failed: [] }), news, ({ done }) => done.map(({ name }) => name));
  }

  /** Takes back the changes of one action, the last one first. */
  private undo(ids: number[] | undefined): void {
    if (this.isBusy()) return;
    if (!ids) return this.tell(() => t("files.noUndo"));
    // A failed undo would fail again and hide older ones. History still has it.
    this.forgetUndo(ids);
    const place = this.place();
    const here = ({ folder }: api.Changed) => folder !== null && keyOf(folder) === place;
    void this.change(
      () => api.undo([...ids].reverse()),
      (what) => t("files.undone", { what }),
      ({ done }) => {
        const names = done.filter(here).map(({ name }) => name);
        return names.length > 0 ? names : null;
      },
      false,
    ).then((changes) => {
      // Another process was in the way, so the same undo can work later.
      const wait = changes ? changes.failed.filter(({ error }) => error.code === "busy") : [];
      const left = changes ? ids.filter((_, at) => wait.some(({ position }) => position === ids.length - 1 - at)) : ids;
      if (left.length > 0) this.undoable.push(left);
    });
  }

  private forgetUndo(ids: number[]): void {
    const at = this.undoable.indexOf(ids);
    if (at >= 0) this.undoable.splice(at, 1);
  }

  /** The history took back this change. */
  tookBack(id: number): void {
    for (const ids of [...this.undoable]) {
      const at = ids.indexOf(id);
      if (at >= 0) ids.splice(at, 1);
      if (ids.length === 0) this.forgetUndo(ids);
    }
    this.clearNews();
  }

  /** The chosen entries that the list shows. The others stay untouched. */
  private chosenItems(): Item[] {
    return this.shownItems().filter((item) => this.chosen.has(item.index));
  }

  /** The selected entry, unless Ctrl only moved to it. */
  private lead(): number | null {
    return this.selected !== null && this.chosen.has(this.selected) ? this.selected : null;
  }

  private onlyItem(): Item | undefined {
    const items = this.chosenItems();
    return items.length === 1 ? items[0] : undefined;
  }

  /**
   * Finds entries again after a question. The folder can be read again in the
   * meantime, so numbers are not enough. Null if it is another folder now.
   */
  private again(place: string, items: Item[]): Item[] | null {
    if (!this.listing || keyOf(this.listing.folder) !== place) return null;
    const keys = new Set(items.map((item) => item.key));
    return this.items.filter((item) => keys.has(item.key));
  }

  private place(): string {
    return keyOf(this.listing?.folder ?? []);
  }

  private checkName(name: string, old: string | null): string | null {
    if (!name.trim() || /[/\p{Cc}]/u.test(name) || name === "." || name === "..") return t("error.bad-name");
    if (new TextEncoder().encode(name).length > 255) return t("files.longName");
    if (name !== old && this.items.some((item) => item.entry.name === name)) return t("files.nameTaken");
    return null;
  }

  /** The entries move into the new folder. */
  private async askForFolder(chosen: Item[] = []): Promise<void> {
    if (!this.listing || this.isBusy()) return;
    const place = this.place();
    const name = await ask({
      title: t(chosen.length > 0 ? "files.gather" : "files.newFolder"),
      yes: t("files.create"),
      value: "",
      check: (value) => this.checkName(value, null),
    });
    const items = this.again(place, chosen.filter((item) => !item.entry.locked));
    if (name === null || !items) return;
    if (chosen.length > 0) {
      if (items.length === 0) return;
      this.forgetCut(items);
      const work = () => api.gather(this.number(), items.map((item) => item.index), name);
      const news = ({ done }: api.Changes) => {
        const moved = done.slice(1);
        const what = moved.length === 1 ? `“${visible(moved[0]!.name)}”` : itemsText(moved.length);
        return t(moved.length > 0 ? "files.gathered" : "files.gather.none", { folder: visible(name), what });
      };
      let changes: api.Changes | null = null;
      const keep = async () => (changes = await work());
      void this.change(keep, () => (changes ? news(changes) : ""), () => [name]);
      return;
    }
    this.changeOne(() => api.createFolder(this.number(), name), (what) => t("files.created", { what }));
  }

  private async askForName(): Promise<void> {
    const item = this.onlyItem();
    if (!item || this.isBusy()) return;
    if (item.entry.locked) return this.tell(() => t("files.locked"));
    const place = this.place();
    const old = item.entry.name;
    const dot = item.entry.kind === "file" ? old.lastIndexOf(".") : -1;
    const name = await ask({
      title: t("files.rename"),
      // The field cannot hold every character that a name can have.
      ...(visible(old) !== old || old.includes("\\x") ? { text: `${visible(old)}\n\n${t("files.oddName")}` } : {}),
      yes: t("files.rename.yes"),
      value: old,
      // The end tells the type of a file, so it usually stays.
      selected: dot > 0 ? dot : old.length,
      check: (value) => this.checkName(value, old),
    });
    const now = this.again(place, [item])?.[0];
    if (name === null || !now) return;
    this.forgetCut([now]);
    this.changeOne(() => api.rename(this.number(), now.index, name), (what) => t("files.renamed", { what }));
  }

  private async askToDiscard(): Promise<void> {
    const chosen = this.chosenItems();
    if (!this.listing || chosen.length === 0 || this.isBusy()) return;
    if (chosen.every((item) => item.entry.locked)) return this.tell(() => t("files.locked"));
    const place = this.place();
    const { folder } = this.listing;
    // Programs keep their data in hidden places. Everything else only needs undo.
    const hidden = folder.some((name) => name.startsWith(".")) ? chosen : chosen.filter((item) => item.hidden);
    if (hidden.length > 0) {
      const paths = hidden.slice(0, 5).map((item) => ["~", ...folder, item.entry.name].map(visible).join("/"));
      if (hidden.length > paths.length) paths.push(`+${hidden.length - paths.length}`);
      const answer = await ask({
        title: chosen.length === 1 ? t("files.discard.title") : t("files.discard.many", { what: itemsText(chosen.length) }),
        text: `${paths.join("\n")}\n\n${t("files.discard.hidden")}`,
        yes: t("confirm.yes"),
        danger: true,
      });
      if (answer === null) return;
    }
    const items = this.again(place, chosen);
    if (!items || items.length === 0) return;
    const rows = this.shownItems();
    const gone = new Set(items.map((item) => item.index));
    const last = rows.findLastIndex((row) => gone.has(row.index));
    const next = rows.slice(last + 1).find((row) => !gone.has(row.index)) ?? rows.slice(0, last).findLast((row) => !gone.has(row.index));
    this.forgetCut(items);
    void this.change(
      () => api.discard(this.number(), items.map((item) => item.index)),
      (what) => t("files.discarded", { what }),
      // What could not go stays chosen.
      ({ failed }) => (failed.length > 0 ? failed.map(({ position }) => items[position]!.key) : next ? [next.key] : []),
    );
  }

  private takeChosen(copy: boolean): void {
    const chosen = this.chosenItems();
    const items = copy ? chosen : chosen.filter((item) => !item.entry.locked);
    if (!this.listing || chosen.length === 0 || this.isBusy()) return;
    if (items.length === 0) return this.tell(() => t("files.locked"));
    const taken = { copy, folder: this.place(), items: items.map((item) => ({ key: item.key, name: item.entry.name })) };
    // Until the answer comes, there is nothing to paste.
    this.taken = null;
    const work = api.take(this.number(), items.map((item) => item.index), copy).then(() => {
      this.taken = taken;
      this.renderList();
      this.renderNote();
    });
    this.act(work, () => t(copy ? "files.copy.done" : "files.cut.done", { what: this.takenText(taken.items) }));
  }

  private takenText(items: { name: string }[]): string {
    return items.length === 1 ? `“${visible(items[0]!.name)}”` : itemsText(items.length);
  }

  /** An entry with a new name or place is not the one that was cut. */
  private forgetCut(items: Item[]): void {
    if (this.taken && items.some((item) => this.isCut(item))) this.taken = null;
  }

  private paste(into: Item | null = null): void {
    const { taken } = this;
    if (!taken || this.isBusy()) return;
    const names = ({ done }: api.Changes) => done.map((changed) => changed.name);
    const target = into?.index ?? null;
    const follow = into ? () => [into.key] : names;
    if (taken.copy) return this.pasteCopies(target, follow);
    void this.change(() => api.paste(this.number(), target), (what) => t("files.moved", { what }), follow).then((changes) => {
      if (!changes || this.taken !== taken) return;
      // What could not move still waits.
      const items = changes.failed.map(({ position }) => taken.items[position]!);
      this.taken = items.length > 0 ? { ...taken, items } : null;
      this.renderList();
      this.renderNote();
    });
  }

  private pasteCopies(into: number | null, follow: (changes: api.Changes) => string[]): void {
    const show = (bytes: number) => {
      this.ui.copied.textContent = t("files.copying", { size: formatSize(bytes) });
    };
    const watch = setInterval(() => void api.copied().then(show), 400);
    this.ui.progress.hidden = false;
    show(0);
    void this.change(() => api.paste(this.number(), into), (what) => t("files.copy.made", { what }), follow).finally(() => {
      clearInterval(watch);
      const hadFocus = document.activeElement === this.ui.stop;
      this.ui.progress.hidden = true;
      if (hadFocus) this.ui.list.focus();
    });
  }

  /** The dragged entry takes the other chosen ones with it. */
  private putInto(index: number, into: api.Target, target: string): void {
    const together = this.chosen.has(index) ? this.chosenItems() : this.items.filter((item) => item.index === index);
    const items = together.filter((item) => !("item" in into) || item.index !== into.item);
    if (items.length === 0 || this.isBusy()) return this.droplets.takeBack();
    this.forgetCut(items);
    void this.change(
      () => api.putInto(this.number(), items.map((item) => item.index), into),
      (what) => t("files.movedInto", { what, folder: target }),
      ({ failed }) => failed.map(({ position }) => items[position]!.key),
    );
  }

  /** The number of the listing that is shown. */
  private number(): number {
    return this.listing?.listing ?? 0;
  }

  /** The actions for the chosen entry, or for the folder. */
  private actionsFor(): MenuItem[] {
    const item = this.onlyItem();
    if (this.chosen.size > 1) return [];
    const items: MenuItem[] = [];
    if (item && canOpen(item)) {
      items.push({ label: t("files.open"), key: t("files.key.enter"), run: () => this.open(item.index) });
    }
    if (item && hasPicture(item.entry)) items.push({ label: t("files.preview"), key: t("files.key.space"), run: () => this.showPreview() });
    items.push({ label: t("files.showOutside"), run: () => this.showOutside() });
    items.push({ label: t("files.copyPath"), key: "Ctrl+Shift+C", run: () => this.copyPath() });
    return items;
  }

  /** The actions that change something. */
  private changesFor(): (MenuItem & { picture?: Sign })[] {
    const items = this.chosenItems();
    if (items.length === 0) {
      return [
        { label: t("files.newFolder"), key: "Ctrl+Shift+N", picture: "newFolder", run: () => void this.askForFolder() },
        { label: t(this.taken?.copy ? "files.paste.copy" : "files.paste"), key: "Ctrl+V", picture: "paste", run: () => this.paste(), disabled: !this.taken },
      ];
    }
    const disabled = items.every((item) => item.entry.locked);
    const folder = items.length === 1 && items[0]!.kind === "folder" ? items[0]! : null;
    const { taken } = this;
    const paste: (MenuItem & { picture?: Sign })[] = [];
    if (taken && folder) paste.push({ label: t(taken.copy ? "files.paste.copyInto" : "files.paste.into"), run: () => this.paste(folder) });
    if (taken) paste.push({ label: t(taken.copy ? "files.paste.copy" : "files.paste"), key: "Ctrl+V", run: () => this.paste() });
    const rename = { label: t("files.rename"), key: "F2", picture: "rename" as const, run: () => void this.askForName(), disabled };
    return [
      ...(items.length === 1 ? [rename] : []),
      { label: t("files.cut"), key: "Ctrl+X", picture: "cut", run: () => this.takeChosen(false), disabled },
      { label: t("files.copy"), key: "Ctrl+C", picture: "copy", run: () => this.takeChosen(true) },
      { label: t("files.discard"), key: t("files.key.delete"), picture: "discard", run: () => void this.askToDiscard(), disabled },
      { label: t("files.gather"), run: () => void this.askForFolder(this.chosenItems()), disabled },
      ...paste,
    ];
  }

  private showMenu(x: number, y: number): void {
    if (!this.listing) return;
    const actions = this.actionsFor();
    showMenu(x, y, [...actions, ...(actions.length > 0 ? [null] : []), ...this.changesFor()]);
  }

  /** Fills the drops of pictures one after the other. */
  private loadPictures(): void {
    const { items } = this;
    const folder = this.place();
    for (const item of items) {
      if (!this.drawn.has(item.index) || !hasPicture(item.entry)) continue;
      const wanted = () => this.items === items && this.drawn.has(item.index);
      const read = () => api.picture(this.number(), item.index);
      void loadPicture(folder, item.entry, "small", wanted, read).then((picture) => {
        if (picture && wanted()) this.droplets.setPicture(item.index, picture);
      });
    }
  }

  private tell(news: () => string): void {
    this.clearNews();
    this.news = news;
    this.renderNote();
  }

  private fail(error: unknown): void {
    this.error = () => this.options.failureText(error);
    this.renderNote();
  }

  /**
   * The newest request wins, so a folder that does not answer never blocks the
   * browser. After an error, the old folder stays.
   */
  private load(open: () => Promise<api.Listing>, kind: "travel" | "refresh"): void {
    this.request += 1;
    const { request } = this;
    const isNewest = () => request === this.request;
    this.waiting = null;
    this.traveling = kind === "travel";
    if (this.traveling) this.clearNews();
    const timers = ([["slow", SLOW], ["very-slow", VERY_SLOW]] as const).map(([state, delay]) =>
      setTimeout(() => {
        if (!isNewest()) return;
        this.waiting = state;
        this.renderNote();
      }, delay),
    );
    const finish = () => {
      timers.forEach(clearTimeout);
      if (!isNewest()) return false;
      this.waiting = null;
      this.traveling = false;
      return true;
    };
    open().then(
      (listing) => {
        if (finish()) this.show(listing);
      },
      (error: unknown) => {
        if (!finish()) return;
        this.droplets.takeBack();
        this.fail(error);
        // The numbers of an old listing are useless, so get new ones.
        if (isStale(error) || this.outdated) this.refresh();
        this.outdated = false;
      },
    );
  }

  private show(listing: api.Listing): void {
    const old = this.listing;
    if (old) this.scrolled.set(keyOf(old.folder), this.list.scroll);
    const { follow } = this;
    const { outdated } = this;
    this.follow = null;
    this.outdated = false;
    const place = keyOf(listing.folder);
    const same = old !== null && keyOf(old.folder) === place;
    if (same && !follow && JSON.stringify(old.entries) === JSON.stringify(listing.entries)) {
      // Only the number is new. New rows would swallow a click that just began.
      this.listing = listing;
      this.renderSteps();
      this.renderNote();
      // Requests with the old number failed.
      this.loadPictures();
      if (this.ui.detail.querySelector(".preview:empty")) this.renderDetail();
      if (outdated) this.refresh();
      return;
    }
    const way = this.wayTo(listing);
    const kept = this.items.filter((item) => this.chosen.has(item.index)).map((item) => item.key);
    const lead = this.items.find((item) => item.index === this.selected)?.key;
    this.listing = listing;
    closeMenu();
    const seen = new Set<string>();
    this.items = listing.entries.map((entry, index) => {
      const key = seen.has(entry.name) ? `${entry.name}/${index}` : entry.name;
      seen.add(key);
      return { index, entry, kind: kindOf(entry), hidden: entry.name.startsWith("."), key };
    });
    this.sorted = this.order = null;
    if ([...this.sizes.values()].includes(null)) void api.stopMeasuring();
    this.sizes.clear();
    if (!same) this.ui.search.value = "";
    const remembered = this.remembered.get(place);
    const keys = new Set(follow?.place === place ? follow.keys : same ? kept : remembered === undefined ? [] : [remembered]);
    const wanted = this.items.filter((item) => keys.has(item.key) && this.isShown(item));
    // What just changed must be visible. Everything else obeys the search.
    if (follow?.place === place && !wanted.every((item) => this.matches(item))) this.ui.search.value = "";
    const chosen = wanted.filter((item) => this.matches(item));
    this.chosen = new Set(chosen.map((item) => item.index));
    this.selected = (chosen.find((item) => item.key === lead) ?? chosen[0])?.index ?? null;
    this.anchor = this.selected;
    this.drawDrops(way);
    if (!same) this.closePreview();
    this.render();
    if (!same) this.list.scrollTo(this.scrolled.get(place) ?? 0);
    this.list.select(this.chosen, this.selected);
    if (this.preview.isOpen) this.showPreview();
    // It was read before a change ended.
    if (outdated) this.refresh();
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

  /** "add" is for a click with Ctrl, "range" for one with Shift. */
  /** Moves to a row and keeps what is chosen, or chooses or leaves it. */
  private walk(index: number, toggle: boolean): void {
    const chosen = new Set(this.chosen);
    if (toggle && !chosen.delete(index)) chosen.add(index);
    this.setChosen(chosen, index);
  }

  private select(index: number | null, mode: SelectMode = "only"): void {
    const rows = mode === "range" ? this.shownItems() : [];
    const from = rows.findIndex((row) => row.index === this.anchor);
    const to = rows.findIndex((row) => row.index === index);
    const item = this.items.find((candidate) => candidate.index === index);
    // A drop that the search fades can still be clicked.
    if (item && !this.matches(item)) this.clearSearch();
    if (index === null) this.setChosen([], null);
    else if (mode === "range" && from >= 0 && to >= 0) {
      const range = rows.slice(Math.min(from, to), Math.max(from, to) + 1);
      this.setChosen(range.map((row) => row.index), index, this.anchor);
    } else if (mode === "add") {
      const chosen = new Set(this.chosen);
      if (!chosen.delete(index)) chosen.add(index);
      this.setChosen(chosen, chosen.has(index) ? index : ([...chosen].at(-1) ?? null), index);
    } else this.setChosen([index], index);
  }

  private selectAll(): void {
    const rows = this.shownItems().map((row) => row.index);
    this.setChosen(rows, this.selected !== null && rows.includes(this.selected) ? this.selected : (rows[0] ?? null));
  }

  private setChosen(chosen: Iterable<number>, selected: number | null, anchor: number | null = selected): void {
    this.chosen = new Set(chosen);
    this.selected = selected;
    this.anchor = anchor;
    const item = this.items.find((candidate) => candidate.index === selected);
    if (item) this.remembered.set(this.place(), item.key);
    else this.remembered.delete(this.place());
    this.clearNews();
    if (item && !this.drawn.has(item.index)) this.drawDrops("refresh");
    this.droplets.select(this.chosen, selected);
    this.list.select(this.chosen, selected);
    this.renderDetail();
    this.renderNote();
    if (this.preview.isOpen) this.showPreview();
    this.ui.spoken.textContent = item
      ? [visible(item.entry.name), t(`files.kind.${item.kind}`), sizeText(item.entry), this.chosenText()].filter(Boolean).join(", ")
      : "";
  }

  private chosenText(): string {
    return this.chosen.size > 1 ? t("files.chosen", { what: itemsText(this.chosen.size) }) : "";
  }

  private clearNews(): void {
    this.news = null;
    this.newsUndo = null;
    this.error = null;
  }

  private isShown(item: Item): boolean {
    return this.hiddenShown || !item.hidden;
  }

  private matches(item: Item): boolean {
    const text = fold(visible(item.entry.name));
    return fold(this.ui.search.value)
      .split(/\s+/)
      .every((word) => text.includes(word));
  }

  private compareNames(a: Item, b: Item): number {
    if (this.collator?.language !== language()) {
      this.collator = { language: language(), compare: new Intl.Collator(language(), { numeric: true }).compare };
      this.sorted = this.order = null;
    }
    return this.collator.compare(a.entry.name, b.entry.name) || a.index - b.index;
  }

  /** The rows of the list. */
  private shownItems(): Item[] {
    const state = [this.sort, this.down, this.hiddenShown, this.ui.search.value, language()].join("\n");
    if (this.sorted?.state !== state) {
      const items = this.sortItems();
      this.sorted = { state, items };
    }
    return this.sorted.items;
  }

  private sortItems(): Item[] {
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
        // The newest is what people look for, folder or not.
        const order = this.sort === "modified" ? 0 : isFolder(b) - isFolder(a);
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
    if (this.order?.hidden !== this.hiddenShown) this.order = null;
    this.order ??= {
      hidden: this.hiddenShown,
      items: this.items
        .filter((item) => this.isShown(item))
        .sort(
          (a, b) =>
            Number(a.hidden) - Number(b.hidden) ||
            Number(b.kind === "folder") - Number(a.kind === "folder") ||
            this.compareNames(a, b),
        ),
    };
    const { items: ordered } = this.order;
    const count = this.dropCount();
    const all = ordered;
    let drawn = all;
    if (count < all.length) {
      // Those that are first in the list get a drop, but in their usual order.
      const first = new Set(this.shownItems().slice(0, count));
      for (const item of all) if (first.size < count) first.add(item);
      drawn = all.filter((item) => first.has(item));
    }
    const chosen = all.find((item) => item.index === this.selected);
    if (chosen && !drawn.includes(chosen)) drawn = [...drawn.slice(0, -1), chosen];
    this.drawn = new Set(drawn.map((item) => item.index));
    const drops: DropItem[] = drawn.map((item) => ({
      index: item.index,
      key: item.key,
      label: visible(item.entry.name),
      kind: item.kind,
      size: sizeOf(item),
      hidden: item.hidden,
      locked: item.entry.locked,
      version: `${item.entry.kind}/${item.entry.modified}/${item.entry.size}`,
    }));
    if (all.length > drawn.length) {
      const label = `+${all.length - drawn.length}`;
      // No file name can contain a slash.
      drops.push({ index: null, key: "/", label, kind: "other", size: 1, hidden: false, locked: true, version: "" });
    }
    const { folder } = listing;
    this.droplets.show({ key: keyOf(folder), label: visible(folder.at(-1) ?? t("files.home")), items: drops }, way);
    this.droplets.select(this.chosen, this.selected);
    this.highlight();
    this.loadPictures();
  }

  private highlight(): void {
    const found = this.items.filter((item) => this.matches(item)).map((item) => item.index);
    this.droplets.highlight(this.ui.search.value.trim() ? new Set(found) : null);
  }

  private showSearch(): void {
    const rows = new Set(this.shownItems().map((item) => item.index));
    const chosen = [...this.chosen].filter((index) => rows.has(index));
    // What the list does not show must not be chosen.
    if (chosen.length < this.chosen.size) {
      this.setChosen(chosen, this.selected !== null && rows.has(this.selected) ? this.selected : (chosen[0] ?? null));
    }
    this.highlight();
    // Redrawing for every letter would be restless.
    clearTimeout(this.searching);
    const { items } = this;
    if (items.length > this.drawn.size) {
      this.searching = setTimeout(() => {
        if (this.items === items && !this.traveling) this.drawDrops("refresh");
      }, 180);
    }
    this.list.scrollTo(0);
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
    if (this.items.length > this.drawn.size) this.drawDrops("refresh");
    this.render();
  }

  /** The buttons for the ways to other folders. */
  private renderSteps(): void {
    const { ui, listing } = this;
    for (const [button, key, enabled] of [
      [ui.back, "files.back", listing?.canBack],
      [ui.forward, "files.forward", listing?.canForward],
      [ui.up, "files.up", (listing?.folder.length ?? 0) > 0],
    ] as const) {
      button.title = t(key);
      button.setAttribute("aria-label", t(key));
      // A disabled button would swallow the keys.
      if (!enabled && document.activeElement === button) ui.list.focus();
      button.disabled = !enabled;
    }
  }

  render(): void {
    const { ui } = this;
    this.renderSteps();
    ui.search.placeholder = t("files.search");
    ui.search.setAttribute("aria-label", t("files.search"));
    ui.hidden.title = t("files.hidden");
    ui.hidden.setAttribute("aria-label", t("files.hidden"));
    ui.hidden.setAttribute("aria-pressed", String(this.hiddenShown));
    this.renderPlaces();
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
    ui.stop.textContent = t("files.copy.stop");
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
      button.dataset.depth = String(depth);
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
          el("span", "spoken", t(`files.kind.${item.kind}`)),
          this.sort === "modified" ? el("span", "size", shortDate(item.entry)) : el("span", "size", sizeText(item.entry)),
        ],
      })),
    );
    this.list.select(this.chosen, this.selected);
    const text = !this.listing
      ? ""
      : this.items.length === 0
        ? t("files.empty")
        : this.ui.search.value.trim()
          ? t("files.noMatch")
          : t("files.onlyHidden");
    this.ui.empty.textContent = items.length === 0 ? text : "";
    // An empty list would push the text down, but it keeps its focus.
    this.ui.list.classList.toggle("empty", items.length === 0);
  }

  /** New contents for the panel. A button that had the focus keeps it. */
  private replaceDetail(...children: Child[]): void {
    const { detail } = this.ui;
    const nameOf = (button: Element) => button.getAttribute("aria-label") ?? button.textContent;
    const focused = detail.contains(document.activeElement) ? nameOf(document.activeElement!) : null;
    detail.replaceChildren(...children);
    if (focused === null) return;
    const same = [...detail.querySelectorAll("button")].find((button) => !button.disabled && nameOf(button) === focused);
    (same ?? this.ui.list).focus();
  }

  private detailButtons(item: Item | undefined): HTMLButtonElement[] {
    const buttons: HTMLButtonElement[] = [];
    if (item && canOpen(item)) {
      const button = el("button", "primary", t("files.open"));
      button.onclick = () => this.open(item.index);
      buttons.push(button);
    }
    // The menu says the same with words.
    for (const { label, key, run, disabled, picture } of this.changesFor()) {
      if (!picture) continue;
      const button = el("button", "tool", sign(picture));
      button.title = key ? `${label} (${key})` : label;
      button.setAttribute("aria-label", label);
      button.disabled = disabled ?? false;
      button.onclick = run;
      buttons.push(button);
    }
    const more = el("button", "tool", sign("more"));
    more.title = t("files.more");
    more.setAttribute("aria-label", more.title);
    more.setAttribute("aria-haspopup", "menu");
    more.onclick = () => {
      const { left, bottom } = more.getBoundingClientRect();
      this.showMenu(left, bottom + 4);
    };
    buttons.push(more);
    for (const button of buttons) button.type = "button";
    return buttons;
  }

  /** The panel for several entries. */
  private renderChosen(): void {
    const items = this.items.filter((item) => this.chosen.has(item.index));
    const files = items.filter((item) => item.entry.kind === "file");
    const bytes = files.reduce((sum, { entry }) => sum + (entry.size ?? 0), 0);
    const kinds = KINDS.map((kind) => [kind, items.filter((item) => item.kind === kind).length] as const);
    this.replaceDetail(
      el("h2", "", this.chosenText()),
      el(
        "dl",
        "",
        ...kinds.filter(([, count]) => count > 0).flatMap(([kind, count]) => [el("dt", "", t(`files.kind.${kind}`)), el("dd", "", String(count))]),
        ...(files.length > 0 ? [el("dt", "", t("files.filesHere.chosen")), el("dd", "", formatSize(bytes))] : []),
      ),
      ...(items.some((item) => item.entry.locked) ? [el("p", "muted note", t("files.locked.some"))] : []),
      el("div", "buttons", ...this.detailButtons(undefined)),
    );
  }

  private isCut(item: Item): boolean {
    if (!this.taken || this.taken.copy) return false;
    // Every row asks, and there can be thousands.
    if (this.cut?.taken !== this.taken) this.cut = { taken: this.taken, keys: new Set(this.taken.items.map(({ key }) => key)) };
    const { keys } = this.cut;
    return this.listing !== null && this.taken.folder === keyOf(this.listing.folder) && keys.has(item.key);
  }

  private renderDetail(): void {
    const { listing } = this;
    if (!listing) return this.ui.detail.replaceChildren();
    if (this.chosen.size > 1) return this.renderChosen();
    const item = this.items.find((candidate) => candidate.index === this.lead());
    const folder = item ? [...listing.folder, item.entry.name] : listing.folder;
    const kind = item?.kind ?? "folder";
    const rows: [string, string, string?][] = [[t("files.type"), t(`files.kind.${kind}`)]];
    if (item) {
      const { entry } = item;
      if (entry.size !== null) {
        const exact = entry.kind === "file" && entry.size >= 1024;
        const bytes = exact ? t("files.bytes", { count: entry.size.toLocaleString(language()) }) : undefined;
        rows.push([t(entry.kind === "file" ? "detail.size" : "files.inside"), sizeText(entry), bytes]);
      } else if (entry.kind === "folder") rows.push([t("files.inside"), t("files.unreadable")]);
      if (entry.target !== null) rows.push([t("files.target"), visible(entry.target)]);
      if (entry.modified !== null) {
        rows.push([t("files.modified"), dateText(entry.modified), new Date(entry.modified * 1000).toLocaleString(language())]);
      }
      if (entry.mode !== null && entry.kind !== "link") rows.push([t("files.mode"), modeText(entry.mode)]);
    } else {
      const files = this.items.filter((other) => other.entry.kind === "file");
      const bytes = files.reduce((sum, { entry }) => sum + (entry.size ?? 0), 0);
      rows.push([t("files.inside"), itemsText(this.items.length)]);
      rows.push([t("files.filesHere"), formatSize(bytes)]);
    }
    const space = kind === "folder" ? this.spaceRow(item) : [];
    const path = ["~", ...folder.map(visible)].join("/");
    const title = el("h2", "", item ? visible(item.entry.name) : visible(folder.at(-1) ?? t("files.home")));
    const notes: Child[] = [];
    if (kind === "mount") notes.push(el("p", "muted note", t("error.mount")));
    if (kind === "link") notes.push(el("p", "muted note", t("files.linkNote")));
    if (item?.entry.locked && kind !== "mount") notes.push(el("p", "muted note", t("files.locked")));
    const buttons = this.detailButtons(item);
    const preview = el("div", "preview");
    preview.hidden = true;
    if (item && hasPicture(item.entry)) {
      const { items } = this;
      const wanted = () => this.items === items && this.selected === item.index;
      const read = () => api.picture(this.number(), item.index);
      void loadPicture(keyOf(listing.folder), item.entry, "large", wanted, read).then((picture) => {
        if (!picture || !wanted() || !preview.isConnected) return;
        // WebKit can lose the contents of a canvas that is taken out and put back.
        const copy = el("canvas");
        [copy.width, copy.height] = [picture.width, picture.height];
        copy.getContext("2d")?.drawImage(picture, 0, 0);
        preview.replaceChildren(copy);
        preview.hidden = false;
      });
    }
    this.replaceDetail(
      preview,
      el("div", "head", icon(kind), title),
      el("p", "path", path),
      el("dl", "", ...rows.flatMap(([name, value, title]) => {
          const text = el("dd", "", value);
          if (title) text.title = title;
          return [el("dt", "", name), text];
        }), ...space),
      ...notes,
      el("div", "buttons", ...buttons),
      ...(kind === "folder" && folder.length > 0 ? this.options.explain(folder) : []),
    );
  }

  /** Adding up a folder can take long, so it only happens on request. */
  private spaceRow(item: Item | undefined): Child[] {
    // No name is empty.
    const key = item?.key ?? "";
    const size = this.sizes.get(key);
    const value = el("dd");
    if (size === undefined) {
      const button = el("button", "small", t("files.measure"));
      button.type = "button";
      button.onclick = () => {
        const { sizes, listing } = this;
        // A new one stops the old one.
        for (const [other, known] of sizes) if (known === null) sizes.delete(other);
        sizes.set(key, null);
        this.renderDetail();
        const isWaiting = () => sizes.get(key) === null;
        const isHere = () => this.listing !== null && listing !== null && keyOf(this.listing.folder) === keyOf(listing.folder);
        api.measure(this.number(), item?.index ?? null).then(
          (result) => {
            if (!isWaiting() || !isHere()) return;
            sizes.set(key, result);
            this.renderDetail();
          },
          (error: unknown) => {
            if (!isWaiting() || !isHere() || (error as Partial<api.Failure>).code === "superseded") return;
            sizes.delete(key);
            this.renderDetail();
            this.fail(error);
          },
        );
      };
      value.append(button);
    } else if (size === null) value.textContent = t("files.measuring");
    else {
      const text = { size: formatSize(size.bytes), files: size.files.toLocaleString(language()) };
      value.textContent = t(size.isIncomplete ? "files.space.least" : "files.space.text", text);
    }
    return [el("dt", "", t("files.space")), value];
  }

  private renderNote(): void {
    const { note, legend } = this.ui;
    const hadFocus = note.contains(document.activeElement);
    const undo = this.waiting ? null : this.newsUndo;
    const text = this.waiting ? t(`files.${this.waiting}`) : ([this.news?.(), this.error?.()].filter(Boolean).join(" · ") || this.counts());
    // Screen readers read it again when it is replaced.
    const state = `${text}/${language()}/${undo?.join() ?? ""}`;
    if (note.dataset.state !== state) {
      note.dataset.state = state;
      note.textContent = text;
      if (undo) this.addUndo(undo);
    }
    if (hadFocus && !note.contains(document.activeElement)) (note.querySelector("button") ?? this.ui.list).focus();
    note.classList.toggle("error", this.error !== null || this.waiting === "very-slow");
    const present = new Set(this.items.filter((item) => this.isShown(item)).map((item) => item.kind));
    legend.replaceChildren(...KINDS.filter((kind) => present.has(kind)).map((kind) => el("li", kind, t(`files.kind.${kind}`))));
  }

  private addUndo(ids: number[]): void {
    const button = el("button", "", t("restore"));
    button.type = "button";
    button.title = "Ctrl+Z";
    button.onclick = () => this.undo(ids);
    this.ui.note.append(" ", button);
  }

  private counts(): string {
    if (!this.listing) return "";
    const hidden = this.items.filter((item) => item.hidden && !this.hiddenShown);
    if (this.ui.search.value.trim()) {
      const parts = [t("files.found", { count: this.shownItems().length })];
      const more = hidden.filter((item) => this.matches(item)).length;
      if (more > 0) parts.push(t("files.foundHidden", { count: more }));
      return parts.join(" · ");
    }
    const parts = [this.chosenText() || itemsText(this.items.length - hidden.length)];
    if (this.taken) parts.push(t(this.taken.copy ? "files.copy.waiting" : "files.cut.waiting", { what: this.takenText(this.taken.items) }));
    if (hidden.length > 0) parts.push(t("files.hiddenCount", { count: hidden.length }));
    return parts.join(" · ");
  }
}
