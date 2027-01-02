// The file browser: a list, the drops and the properties of one folder. All
// three show the same selection. Files change only through the commands in
// `api.ts`, which check and record everything.

import * as api from "./api.js";
import { ask, isAsking } from "./ask.js";
import { type Child, announce, byId, el, visible } from "./dom.js";
import { type Actions, type DropItem, Droplets, type Way } from "./droplets.js";
import { type Change, Details, canOpen } from "./details.js";
import { Folder, type Item, SORTS, keyOf } from "./folder.js";
import { MAX_COUNT, itemsText, shortDate, sizeText, whatText } from "./format.js";
import { formatSize, language, t } from "./i18n.js";
import { Preview } from "./preview.js";
import { KINDS, icon, sign } from "./kinds.js";
import { List, type SelectMode } from "./list.js";
import { type Floating, floating } from "./looks.js";
import { type MenuItem, closeMenu, isMenuOpen, showMenu } from "./menu.js";
import { hasPicture, loadPicture } from "./pictures.js";
import { type Pool, type Surface, View } from "./pool.js";

const SLOW = 400;
const WATCH = 3000;
const MAX_PAUSE = 9;
const VERY_SLOW = 8000;

export interface FilesOptions {
  failureText(error: unknown): string;
  /** Shows the file browser instead of another view. */
  show(): void;
  /** Tells where a folder comes from, for the names that lead to it. */
  explain(folder: string[]): Child[];
  /** Files changed, so other views are out of date. */
  changed(): void;
  /** The water of the looks from the future. Null if the system cannot draw it. */
  pool: Pool | null;
}

/** Pixels in the looks from the future. */
function radiusOf({ entry }: Item): number {
  if (entry.kind === "folder") return 24 + Math.min(entry.size ?? 0, 20) * 0.75;
  return 20 + Math.min(18, Math.log2(1 + (entry.size ?? 0) / 1e6) * 1.55);
}

/** The icons of the places that have their own. */
const PLACES: Partial<Record<string, () => SVGElement>> = {
  DESKTOP: () => sign("desktop"),
  DOWNLOAD: () => sign("downloads"),
  DOCUMENTS: () => icon("document"),
  PICTURES: () => icon("image"),
  MUSIC: () => icon("audio"),
  VIDEOS: () => icon("video"),
};

/** Entries that wait to be moved or copied. */
interface Taken {
  copy: boolean;
  /** Where they were. */
  folder: string;
  items: { key: string; name: string }[];
  keys: ReadonlySet<string>;
}

/** From 0 to 1. Each step means many times more, so small drops stay visible. */
function sizeOf({ entry }: Item): number {
  if (entry.size === null) return 0.25;
  const most = entry.kind === "folder" ? MAX_COUNT : 4 * 1024 ** 3;
  return Math.min(1, Math.log(1 + entry.size) / Math.log(1 + most));
}

const isStale = (error: unknown) => (error as Partial<api.Failure>).code === "stale-listing";

export class Files {
  private listing: api.Listing | null = null;
  private readonly folder = new Folder();
  /** The entries that have a drop. */
  private withDrop = new Set<number>();
  /** What to choose when the folder is read again after a change. */
  private follow: { place: string; keys: string[] } | null = null;
  /** The key of the entry that was selected last in each folder. */
  private readonly remembered = new Map<string, string>();
  private error: (() => string) | null = null;
  /** What just happened, until the next action. */
  private news: (() => string) | null = null;
  /** The changes that the news are about, if they can be taken back. */
  private newsUndo: number[] | null = null;
  /** Another file manager can do what the error is about. */
  private refused = false;
  /** What each action since the start changed, the newest last. */
  private readonly undoable: number[][] = [];
  /** One change at a time. */
  private changing = false;
  /** A change takes so long that a note says it. */
  private working = false;
  /** The entries that wait to be moved or copied. */
  private taken: Taken | null = null;
  /** The entry whose row is under the pointer. */
  private touched: string | null = null;
  private taking = 0;
  /** Ctrl is held, so a dragged entry is copied. */
  private ctrl = false;
  /** The last call of `carry`, while something is dragged. */
  private carried: [index: number, x: number, y: number, isOutside: boolean] | null = null;
  private drawing = 0;
  /** The picture contains words, too. */
  private sceneLanguage = "";
  /** A change did not read the folder again, because somebody left it. */
  private outdated = false;
  private waiting: "slow" | "very-slow" | null = null;
  private request = 0;
  /** Names of the folders for downloads, pictures and so on. */
  private places: readonly api.Place[] = [];
  /** The newest request goes to another folder. */
  private traveling = false;
  private started = false;
  private readonly flow: Droplets;
  /** The same for the looks from the future. */
  readonly view: View | null;
  private look: Floating | null = null;
  private readonly list: List;
  private readonly preview: Preview;
  private readonly details: Details;
  private isDragging = false;
  private isWatching = false;
  /** The folder could not be read again. Only the user tries that twice. */
  private watchFailed = false;
  /** How often `watch` still does nothing. */
  private pause = 0;
  private nextPause = 0;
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
    create: byId<HTMLButtonElement>("files-new"),
    info: byId<HTMLButtonElement>("files-info"),
    order: byId("files-order"),
    list: byId("files-list"),
    empty: byId("files-empty"),
    canvas: byId<HTMLCanvasElement>("files-canvas"),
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
      if (index === null || !this.folder.chosen.has(index)) this.select(index);
      this.showMenu(x, y);
    };
    const actions: Actions = {
      select,
      open,
      up: () => this.up(),
      menu,
      showRest: () => this.list.focus(),
      canTake: (index, into) => this.canTake(index, into),
      put: (index, into) => this.putInto(index, { item: into }, visible(this.folder.item(into)?.entry.name ?? "")),
      carry: (index, x, y, isOutside) => this.carry(index, x, y, isOutside),
      drop: (index, at) => this.drop(index, at),
      resized: () => {
        // Another number of drops may fit now.
        if (this.listing && this.folder.dropCount(this.droplets.capacity()) !== this.withDrop.size) this.drawDrops("refresh");
      },
    };
    this.flow = new Droplets(byId<HTMLCanvasElement>("files-water"), ui.canvas, actions);
    this.view = options.pool && new View(options.pool, actions);
    this.list = new List(ui.list, {
      select,
      open,
      menu,
      touch: (index) => this.touch(index),
      walk: (index, toggle) => {
        this.folder.walk(index, toggle);
        this.showChoice();
      },
      carry: (index, x, y) => this.carry(index, x, y, true),
      drop: (index, at) => this.drop(index, at),
    });
    // A drag asks at its end, and the mouse tells about the key only in its events.
    for (const type of ["pointermove", "pointerup", "keydown", "keyup"] as const) {
      window.addEventListener(
        type,
        (event) => {
          // The label tells at once whether it moves or copies.
          const isNew = this.ctrl !== event.ctrlKey;
          this.ctrl = event.ctrlKey;
          if (isNew && this.carried && event instanceof KeyboardEvent) this.carry(...this.carried);
        },
        true,
      );
    }
    this.preview = new Preview(() => this.closePreview());
    this.details = new Details(byId("files-detail"), this.folder, {
      listing: () => this.listing,
      open: (item) => this.open(item.index),
      changes: () => this.changesFor(),
      showMenu: (x, y) => this.showMenu(x, y),
      explain: (names) => options.explain(names),
      showOutside: () => this.showOutside(),
      fail: (error) => this.fail(error),
      speak: (text) => this.say(text),
      leave: () => ui.list.focus(),
    });
    // Downloads and other programs change folders, too.
    setInterval(() => void this.watch(), WATCH);

    const { folder } = this;
    const sort = localStorage.getItem("files.sort");
    folder.sort = SORTS.find((name) => name === sort) ?? "name";
    folder.down = localStorage.getItem("files.down") === "true";
    folder.hiddenShown = localStorage.getItem("files.hidden") === "true";

    // Only names that are cut need a tooltip.
    byId("files-side").onpointerover = ui.places.onpointerover = (event) => {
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
      const first = folder.rows()[0];
      if (event.key === "ArrowDown") this.list.focus();
      else if (event.key === "Enter" && first) {
        this.select(first.index);
        this.list.focus();
      } else return;
      event.preventDefault();
    };
    ui.hidden.onclick = () => {
      folder.hiddenShown = !folder.hiddenShown;
      localStorage.setItem("files.hidden", String(folder.hiddenShown));
      folder.leaveUnseen();
      this.drawDrops("refresh");
      this.render();
    };
    ui.create.append(sign("newFolder"));
    ui.create.onclick = () => void this.askForFolder();
    ui.info.append(sign("info"));
    ui.info.onclick = () => this.showDetails(ui.info.getAttribute("aria-pressed") !== "true");
    this.showDetails(localStorage.getItem("files.info") !== "false");
    for (const name of ["kind", "name", "size", "modified"] as const) {
      const button = el("button", "", el("span"));
      button.type = "button";
      button.dataset.sort = name;
      button.onclick = () => this.sortBy(name);
      ui.order.append(button);
    }
    ui.stop.onclick = () => void api.stopCopy();
  }

  private showDetails(shown: boolean): void {
    localStorage.setItem("files.info", String(shown));
    this.ui.info.setAttribute("aria-pressed", String(shown));
    byId("files-detail").hidden = !shown;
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
    this.load(() => api.openScanned(scan, folder), "travel");
  }

  loadPlaces(): void {
    api.places().then(
      (places) => {
        this.places = places;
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
      // In some looks, only the icon is visible.
      item.title = name;
      item.dataset.place = keyOf(folder);
      if (position !== null) item.dataset.position = String(position);
      item.onclick = () => {
        this.started = true;
        this.options.show();
        this.load(open, "travel");
      };
      return item;
    };
    const { places } = this.ui;
    // New buttons would lose the focus.
    const state = [language(), ...this.places.map(({ kind, folder }) => kind + keyOf(folder))].join("\n");
    if (places.dataset.state === state) return this.markPlace();
    places.dataset.state = state;
    places.setAttribute("aria-label", t("files.places"));
    places.replaceChildren(
      button(null, [], t("files.home"), sign("home"), () => api.openParent(0)),
      ...this.places.map(({ kind, folder }, place) =>
        button(place, folder, visible(folder.at(-1) ?? ""), PLACES[kind]?.() ?? icon("folder"), () => api.openPlace(place)),
      ),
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

  /** The theme of the page has changed. */
  updateColors(): void {
    this.droplets.updateColors();
    const look = floating();
    const isOther = (look === null) !== (this.look === null);
    this.look = look;
    if (!isOther) return;
    // The other kind of picture knows nothing about this folder yet.
    this.list.resize();
    this.drawDrops("jump");
    this.render();
  }

  private get droplets(): Surface {
    return (this.look && this.view) || this.flow;
  }

  private get canvas(): HTMLCanvasElement {
    return (this.look && this.view?.canvas) || this.ui.canvas;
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
    // Marked text, for example a path in the properties.
    if (event.ctrlKey && letter === "c" && !event.shiftKey && getSelection()?.isCollapsed === false) return false;
    if (event.key === "Escape" && (this.droplets.stopDrag() || this.list.stopDrag())) return true;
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
        if (letter === "a") {
          this.folder.chooseAll();
          this.showChoice();
        } else if (letter === "x" && once) this.takeChosen(false);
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
      if (this.preview.isOpen) {
        this.closePreview();
        return true;
      }
      if (ui.search.value) this.clearSearch();
      else if (this.folder.selected === null && this.taken) this.setTaken(null);
      else this.select(null);
      if (writes) this.ui.list.focus();
    } else if (event.key === " " && (event.target === ui.list || event.target === this.canvas)) {
      if (!once) return true;
      if (this.preview.isOpen) this.closePreview();
      else if (this.folder.onlyItem()) this.showPreview();
      else return false;
    } else if (this.preview.isOpen && (event.key === "ArrowLeft" || event.key === "ArrowRight") && event.target === ui.list) {
      this.list.step(event.key === "ArrowLeft" ? -1 : 1);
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
      this.act(api.openFile(listing.listing, index), () => t("files.opened", { name }), true);
    } else this.fail({ code: "not-a-file", detail: "" });
  }

  /** Waits for something that does not change the folder. */
  private act(work: Promise<unknown>, news: () => string, opens = false): void {
    const place = this.place();
    work.then(
      () => {
        if (place === this.place()) this.tell(news);
      },
      (error: unknown) => {
        if (place !== this.place()) return;
        this.refused = opens && ["program", "no-handler"].includes((error as Partial<api.Failure>).code ?? "");
        this.fail(error);
        if (isStale(error)) this.refresh();
      },
    );
  }

  /** Reads the folder again if something came or went. */
  private async watch(): Promise<void> {
    const isIdle = () => !this.changing && !this.traveling && this.waiting === null && !isMenuOpen() && !isAsking() && !this.isDragging;
    if (!this.listing || byId("files").hidden || !document.hasFocus() || !isIdle() || this.isWatching || this.watchFailed) return;
    if (this.pause > 0) {
      this.pause -= 1;
      return;
    }
    const number = this.number();
    this.isWatching = true;
    const isOutdated = await api.isOutdated(number).catch(() => false);
    this.isWatching = false;
    // A folder that always changes is read less and less often.
    this.nextPause = isOutdated ? Math.min(MAX_PAUSE, 2 * this.nextPause + 1) : 0;
    this.pause = this.nextPause;
    if (isOutdated && this.listing.listing === number && isIdle()) {
      this.watchFailed = true;
      this.load(() => api.refresh(), "refresh");
    }
  }

  private showPreview(again = false): void {
    const item = this.folder.onlyItem();
    if (!item || !this.listing) return this.closePreview();
    const name = visible(item.entry.name);
    const tell = () => {
      const text = `${name}, ${t("files.preview.none")}`;
      // The same news at every reading of the folder would disturb.
      if (again) announce(this.ui.spoken, text);
      else this.say(text);
    };
    if (!hasPicture(item.entry)) {
      tell();
      return this.preview.show(name, null, t("files.preview.none"));
    }
    const { items } = this.folder;
    const wanted = () => this.preview.isOpen && this.folder.items === items && this.folder.onlyItem() === item;
    this.preview.show(name, null, t("files.preview.waiting"));
    const read = () => api.picture(this.number(), item.index);
    void loadPicture(this.place(), item.entry, "full", wanted, read).then((picture) => {
      if (!wanted()) return;
      this.preview.show(name, picture, t("files.preview.none"));
      if (!picture) tell();
    });
  }

  private closePreview(): void {
    if (this.preview.isOpen) this.preview.close();
  }

  /** The folder at this place of the window that can take a dragged entry. */
  private targetAt(index: number, x: number, y: number): { element: HTMLElement | null; target: api.Target; name: string } | null {
    const element = document.elementFromPoint(x, y);
    if (element !== this.canvas) this.droplets.aim(null);
    const button = element?.closest<HTMLElement>("#files [data-index], #files-places button, #files-path button");
    const row = element === this.canvas ? this.droplets.aim({ clientX: x, clientY: y }) : button?.dataset.index;
    if (row !== undefined && row !== null) {
      const item = this.folder.item(Number(row));
      if (!item || !this.folder.canTake(index, item)) return null;
      return { element: button ?? null, target: { item: item.index }, name: visible(item.entry.name) };
    }
    if (!button || !this.listing) return null;
    const { position, depth } = button.dataset;
    const name = button.textContent ?? "";
    // Everything is in the open folder already.
    if (depth !== undefined) return Number(depth) < this.listing.folder.length ? { element: button, target: { depth: Number(depth) }, name } : null;
    if (button.dataset.place === this.place()) return null;
    return { element: button, target: position === undefined ? { depth: 0 } : { place: Number(position) }, name };
  }

  private canTake(index: number, into: number): boolean {
    const item = this.folder.item(into);
    return item !== undefined && this.folder.canTake(index, item);
  }

  /** Shows what is dragged and marks the folder below it. */
  private carry(index: number, x: number, y: number, isOutside: boolean): void {
    this.clearAim();
    this.isDragging = true;
    this.carried = [index, x, y, isOutside];
    // Inside the picture, the drop itself shows where it goes.
    if (!isOutside && !this.ctrl) return;
    const items = this.folder.dragged(index);
    const item = this.folder.item(index);
    if (!item || item.entry.locked) return;
    const target = this.targetAt(index, x, y);
    target?.element?.classList.add("aim");
    const more = items.length > 1 ? ` +${items.length - 1}` : "";
    const name = `${visible(item.entry.name)}${more}`;
    this.ghost = el("div", "", target ? t(this.ctrl ? "files.drag.copy" : "files.drag.move", { name, folder: target.name }) : name);
    this.ghost.id = "files-ghost";
    document.body.append(this.ghost);
    this.ghost.style.left = `${Math.min(x + 12, innerWidth - this.ghost.offsetWidth - 4)}px`;
    this.ghost.style.top = `${Math.min(y + 14, innerHeight - this.ghost.offsetHeight - 4)}px`;
  }

  private clearAim(): void {
    this.ghost?.remove();
    this.ghost = null;
    for (const element of document.querySelectorAll(".aim")) element.classList.remove("aim");
  }

  /** The dragged entry and the other chosen ones go where the pointer is. */
  private drop(index: number, at: { x: number; y: number } | null): void {
    this.clearAim();
    this.isDragging = false;
    this.carried = null;
    const target = at && this.folder.item(index)?.entry.locked === false ? this.targetAt(index, at.x, at.y) : null;
    this.droplets.aim(null);
    if (target) this.putInto(index, target.target, target.name);
  }

  private showOutside(): void {
    if (this.listing) this.act(api.showOutside(this.number(), this.folder.lead()?.index ?? null), () => t("files.shownOutside"));
  }

  private copyPath(): void {
    if (!this.listing || this.folder.chosen.size > 1) return;
    const work = api.pathOf(this.number(), this.folder.lead()?.index ?? null).then((path) => navigator.clipboard.writeText(path));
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
    news: (what: string, done: api.Changed[]) => string,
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
    // Many entries take a while. A copy shows its own progress.
    const slow = setTimeout(() => {
      this.working = this.ui.progress.hidden === true;
      this.renderNote();
    }, SLOW);
    let changes: api.Changes | null = null;
    let problem: unknown = null;
    let isUnseen = false;
    try {
      changes = await work();
    } catch (error) {
      problem = error;
    }
    clearTimeout(slow);
    this.changing = this.working = false;
    this.options.changed();
    const done = changes?.done ?? [];
    const failed = changes?.failed ?? [];
    const ids = done.map(({ id }) => id);
    if (remember && ids.length > 0) this.undoable.push(ids);
    if (changes) {
      const keys = follow(changes);
      if (keys) this.follow = { place, keys };
      // The user would think that it is lost.
      isUnseen = !this.folder.hiddenShown && done.length > 0 && (keys?.some((key) => key.startsWith(".")) ?? false);
    }
    if (done.length === 0) this.droplets.takeBack();

    const first = failed[0];
    this.clearNews();
    if (done.length > 0) {
      this.news = () => [news(whatText(done), done), ...(isUnseen ? [t("files.unseen")] : [])].join(" ");
    }
    if (first) {
      this.error = () => {
        const reason = this.options.failureText(first.error);
        const isAlone = failed.length + done.length === 1 || first.error.code === "cancelled";
        return isAlone ? reason : t("files.failed", { what: itemsText(failed.length), name: visible(first.name), reason });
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
    const order = [...ids].reverse();
    void this.change(
      () => api.undo(order),
      (what) => t("files.undone", { what }),
      ({ done }) => {
        const names = done.filter(here).map(({ name }) => name);
        return names.length > 0 ? names : null;
      },
      false,
    ).then((changes) => {
      // Another process was in the way, so the same undo can work later.
      const left = changes ? changes.failed.filter(({ error }) => error.code === "busy").map(({ position }) => order[position]!) : order;
      if (left.length > 0) this.undoable.push(left.reverse());
      const lost = changes?.failed.filter(({ error }) => error.code !== "busy") ?? [];
      if (lost.length === 0) return;
      this.error = () => t("files.undoFailed", { what: whatText(lost), reason: this.options.failureText(lost[0]!.error) });
      this.renderNote();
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

  /**
   * Finds entries again after a question. The folder can be read again in the
   * meantime, so numbers are not enough. Null if it is another folder now.
   */
  private again(place: string, items: Item[]): Item[] | null {
    if (!this.listing || keyOf(this.listing.folder) !== place) return null;
    const keys = new Set(items.map((item) => item.key));
    return this.folder.items.filter((item) => keys.has(item.key));
  }

  private place(): string {
    return keyOf(this.listing?.folder ?? []);
  }

  private checkName(name: string, old: string | null): string | null {
    if (!name.trim() || /[/\p{Cc}]/u.test(name) || name === "." || name === "..") return t("error.bad-name");
    if (new TextEncoder().encode(name).length > 255) return t("files.longName");
    if (name !== old && this.folder.items.some((item) => item.entry.name === name)) return t("files.nameTaken");
    return null;
  }

  /** The entries move into the new folder. */
  private async askForFolder(chosen: Item[] = []): Promise<void> {
    if (!this.listing || this.isBusy()) return;
    const free = chosen.filter((item) => !item.entry.locked);
    if (chosen.length > 0 && free.length === 0) return this.tellLocked(chosen);
    const place = this.place();
    const name = await ask({
      title: t(chosen.length > 0 ? "files.gather" : "files.newFolder"),
      ...(chosen.length > 0 ? { text: t("files.gather.text", { what: whatText(free.map(({ entry }) => entry)) }) } : {}),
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
      const news = (_: string, done: api.Changed[]) =>
        t(done.length > 1 ? "files.gathered" : "files.gather.none", { folder: visible(name), what: whatText(done.slice(1)) });
      void this.change(work, news, () => [name]);
      return;
    }
    this.changeOne(() => api.createFolder(this.number(), name), (what) => t("files.created", { what }));
  }

  private async askForName(): Promise<void> {
    const item = this.folder.onlyItem();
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
    const chosen = this.folder.chosenItems();
    if (!this.listing || chosen.length === 0 || this.isBusy()) return;
    if (chosen.every((item) => item.entry.locked)) return this.tellLocked(chosen);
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
    const next = this.folder.neighbour(items);
    this.forgetCut(items);
    void this.change(
      () => api.discard(this.number(), items.map((item) => item.index)),
      (what) => t("files.discarded", { what }),
      // What could not go stays chosen.
      ({ failed }) => (failed.length > 0 ? failed.map(({ position }) => items[position]!.key) : next ? [next.key] : []),
    );
  }

  private tellLocked(items: Item[]): void {
    this.tell(() => t(items.length > 1 ? "files.locked.all" : "files.locked"));
  }

  private takeChosen(copy: boolean): void {
    const chosen = this.folder.chosenItems();
    const items = copy ? chosen : chosen.filter((item) => !item.entry.locked);
    if (!this.listing || chosen.length === 0 || this.isBusy()) return;
    if (items.length === 0) return this.tellLocked(chosen);
    const taken: Taken = {
      copy,
      folder: this.place(),
      items: items.map((item) => ({ key: item.key, name: item.entry.name })),
      keys: new Set(items.map((item) => item.key)),
    };
    // Until the answer comes, there is nothing to paste.
    this.setTaken(null);
    this.taking += 1;
    const { taking } = this;
    const work = api.take(this.number(), items.map((item) => item.index), copy).then(() => {
      // Only the last request counts.
      if (taking === this.taking) this.setTaken(taken);
    });
    this.act(work, () => t(copy ? "files.copy.done" : "files.cut.done", { what: whatText(taken.items) }));
  }

  /** The list, the buttons and the note depend on it. */
  private setTaken(taken: Taken | null): void {
    this.taken = taken;
    this.renderList();
    this.details.render();
    this.renderNote();
  }

  /** An entry with a new name or place is not the one that was cut. */
  private forgetCut(items: Item[]): void {
    if (items.some((item) => this.isCut(item))) this.setTaken(null);
  }

  private paste(into: Item | null = null): void {
    const { taken } = this;
    if (!taken || this.isBusy()) return;
    const names = ({ done }: api.Changes) => done.map((changed) => changed.name);
    const work = () => api.paste(this.number(), into?.index ?? null);
    const folder = into ? visible(into.entry.name) : null;
    // Nothing changes here, and the user may have gone on in the meantime.
    if (taken.copy) {
      const news = (what: string) => (folder === null ? t("files.copy.made", { what }) : t("files.copiedInto", { what, folder }));
      return this.copy(work, news, into ? () => null : names);
    }
    if (!into && taken.folder === this.place()) {
      // It is where it should go.
      this.clearNews();
      return this.setTaken(null);
    }
    const news = (what: string) => (folder === null ? t("files.moved", { what }) : t("files.movedInto", { what, folder }));
    void this.change(work, news, into ? () => [into.key] : names).then((changes) => {
      if (!changes || this.taken !== taken) return;
      // What could not move still waits.
      const items = changes.failed.map(({ position }) => taken.items[position]!);
      this.setTaken(items.length > 0 ? { ...taken, items, keys: new Set(items.map(({ key }) => key)) } : null);
    });
  }

  /** Shows how far a copy is, and a button that stops it. */
  private copy(work: () => Promise<api.Changes>, news: (what: string) => string, follow: (changes: api.Changes) => string[] | null): void {
    const show = (bytes: number) => {
      this.ui.copied.textContent = t("files.copying", { size: formatSize(bytes) });
    };
    const watch = setInterval(() => void api.copied().then(show), 400);
    this.ui.progress.hidden = false;
    show(0);
    this.say(this.ui.copied.textContent ?? "");
    void this.change(work, news, follow).finally(() => {
      clearInterval(watch);
      const hadFocus = document.activeElement === this.ui.stop;
      this.ui.progress.hidden = true;
      if (hadFocus) this.ui.list.focus();
    });
  }

  /** The dragged entry takes the other chosen ones with it. */
  private putInto(index: number, into: api.Target, target: string): void {
    const items = this.folder.dragged(index);
    if (items.length === 0 || this.isBusy()) return this.droplets.takeBack();
    const put = (copy: boolean) => api.putInto(this.number(), items.map((item) => item.index), into, copy);
    if (this.ctrl) {
      // The original stays here.
      this.droplets.takeBack();
      return this.copy(() => put(true), (what) => t("files.copiedInto", { what, folder: target }), () => null);
    }
    this.forgetCut(items);
    void this.change(
      () => put(false),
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
    const item = this.folder.onlyItem();
    if (this.folder.chosen.size > 1) return [];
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
  private changesFor(): Change[] {
    const items = this.folder.chosenItems();
    if (items.length === 0) {
      return [
        { label: t("files.newFolder"), key: "Ctrl+Shift+N", picture: "newFolder", run: () => void this.askForFolder() },
        { label: t(this.taken?.copy ? "files.paste.copy" : "files.paste"), key: "Ctrl+V", picture: "paste", run: () => this.paste(), disabled: !this.taken },
      ];
    }
    const disabled = items.every((item) => item.entry.locked);
    const folder = items.length === 1 && items[0]!.kind === "folder" ? items[0]! : null;
    const { taken } = this;
    const paste: Change[] = [];
    if (taken && folder) paste.push({ label: t(taken.copy ? "files.paste.copyInto" : "files.paste.into"), run: () => this.paste(folder) });
    if (taken) paste.push({ label: t(taken.copy ? "files.paste.copy" : "files.paste"), key: "Ctrl+V", run: () => this.paste() });
    const rename = { label: t("files.rename"), key: "F2", picture: "rename" as const, run: () => void this.askForName(), disabled };
    return [
      ...(items.length === 1 ? [rename] : []),
      { label: t("files.cut"), key: "Ctrl+X", picture: "cut", run: () => this.takeChosen(false), disabled },
      { label: t("files.copy"), key: "Ctrl+C", picture: "copy", run: () => this.takeChosen(true) },
      { label: t("files.discard"), key: t("files.key.delete"), picture: "discard", run: () => void this.askToDiscard(), disabled },
      { label: t("files.gather"), run: () => void this.askForFolder(this.folder.chosenItems()), disabled },
      ...paste,
    ];
  }

  private showMenu(x: number, y: number): void {
    if (!this.listing) return;
    const actions = this.actionsFor();
    showMenu(x, y, [...actions, ...(actions.length > 0 ? [null] : []), ...this.changesFor(), ...this.viewItems()]);
  }

  /** What has a button of its own in the first look. */
  private viewItems(): (MenuItem | null)[] {
    const { folder } = this;
    if (!this.look || folder.chosen.size > 0) return [];
    const sorts = (["name", "kind", "size", "modified"] as const).map((name) => {
      const mark = folder.sort === name ? (folder.down ? " ↓" : " ↑") : "";
      return { label: t("files.sortBy", { name: t(`files.sort.${name}`) }) + mark, run: () => this.sortBy(name) };
    });
    return [null, ...sorts, null, { label: `${folder.hiddenShown ? "✓ " : ""}${t("files.hidden.short")}`, key: "Ctrl+H", run: () => this.ui.hidden.click() }];
  }

  private sortBy(name: (typeof SORTS)[number]): void {
    const { folder } = this;
    // The largest and the newest are what people look for.
    const down = folder.sort === name ? !folder.down : name === "size" || name === "modified";
    folder.sort = name;
    this.setDirection(down);
  }

  private touch(index: number | null): void {
    const key = this.folder.item(index)?.key ?? null;
    // New rows under a resting pointer say this again, also with new numbers.
    if (key === this.touched) return;
    this.touched = key;
    if (index !== null) this.droplets.touch(index);
  }

  /** Fills the drops of pictures one after the other. */
  private loadPictures(): void {
    const { items } = this.folder;
    const folder = this.place();
    for (const item of items) {
      if (!this.withDrop.has(item.index) || !hasPicture(item.entry)) continue;
      const wanted = () => this.folder.items === items && this.withDrop.has(item.index);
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
        const { length } = this.listing?.folder ?? [];
        if (kind === "refresh" && length > 0 && (error as api.Failure).code === "folder-gone") {
          this.leaveGone(length - 1);
          return;
        }
        this.fail(error);
        if (!this.listing) {
          // A scanned folder can fail before any other was open.
          if (kind === "travel") this.load(() => api.openParent(0), "refresh");
          return;
        }
        // The numbers of an old listing are useless, so get new ones. A step to
        // another folder can have ended a reading, or taken a visit from the history.
        if (kind === "travel" || isStale(error) || (error as api.Failure).code === "superseded" || this.outdated) this.refresh();
        this.outdated = false;
      },
    );
  }

  /** The shown folder is gone, so the nearest one above it opens. */
  private leaveGone(depth: number): void {
    let request = 0;
    const open = (depth: number): Promise<api.Listing> =>
      api.openParent(depth).catch((error: unknown) => {
        // The user may go somewhere else in the meantime.
        if (request !== this.request || depth === 0 || (error as api.Failure).code !== "folder-gone") throw error;
        return open(depth - 1);
      });
    this.follow = null;
    this.outdated = false;
    this.error = () => t("files.gone");
    this.load(() => {
      request = this.request;
      return open(depth);
    }, "refresh");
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
      this.watchFailed = false;
      this.renderSteps();
      this.renderNote();
      // Requests with the old number failed.
      this.loadPictures();
      this.details.retry();
      if (outdated) this.refresh();
      return;
    }
    const way = this.wayTo(listing);
    // The pause belongs to the folder that always changed.
    if (!same) this.pause = this.nextPause = 0;
    this.listing = listing;
    closeMenu();
    this.watchFailed = false;
    const { folder, ui } = this;
    const { items } = folder;
    if (!same) folder.query = "";
    const remembered = this.remembered.get(place);
    const isFollowed = follow?.place === place;
    // What just changed must be visible. Everything else obeys the search.
    if (isFollowed) folder.load(listing.entries, new Set(follow.keys), true);
    else folder.load(listing.entries, same ? null : new Set(remembered === undefined ? [] : [remembered]));
    ui.search.value = folder.query;
    if (same) this.details.keepSizes(items);
    else this.details.forgetSizes();
    this.drawDrops(way);
    if (!same) this.closePreview();
    this.render();
    if (!same) this.list.scrollTo(this.scrolled.get(place) ?? 0);
    // When something else changes, the list stays where it was scrolled to.
    this.list.select(folder.chosen, folder.selected, !same || isFollowed);
    if (this.preview.isOpen) this.showPreview(true);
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
      const index = this.folder.items.find((item) => item.key === to[from.length])?.index;
      return index === undefined ? "jump" : { into: index };
    }
    if (before.startsWith(`${after}/`)) return { outOf: keyOf(from.slice(0, to.length + 1)) };
    return "jump";
  }

  private select(index: number | null, mode: SelectMode = "only"): void {
    const { folder } = this;
    const item = folder.item(index);
    // A drop that the search fades can still be clicked.
    const isFaded = item !== undefined && !folder.matches(item);
    if (isFaded) this.clearSearch();
    folder.choose(index, isFaded && mode === "range" ? "only" : mode);
    this.showChoice();
  }

  /** Shows everywhere what is chosen now. */
  private showChoice(): void {
    const { folder } = this;
    const item = folder.item(folder.selected);
    if (item) this.remembered.set(this.place(), item.key);
    else this.remembered.delete(this.place());
    this.clearNews();
    if (item && !this.withDrop.has(item.index)) this.drawSoon();
    this.droplets.select(folder.chosen, folder.selected);
    this.list.select(folder.chosen, folder.selected);
    this.details.render();
    this.renderNote();
    // The list tells about its rows itself.
    const isSilent = !item || document.activeElement === this.ui.list;
    this.say(isSilent ? "" : [visible(item.entry.name), t(`files.kind.${item.kind}`), sizeText(item.entry)].filter(Boolean).join(", "));
    // It can have something to say, too.
    if (this.preview.isOpen) this.showPreview();
  }

  /** Tells something to screen readers, also if it is the same as before. */
  private say(text: string): void {
    this.ui.spoken.replaceChildren();
    announce(this.ui.spoken, text);
  }

  private chosenText(): string {
    return this.folder.chosen.size > 1 ? t("files.chosen", { what: itemsText(this.folder.chosen.size) }) : "";
  }

  private clearNews(): void {
    this.news = null;
    this.newsUndo = null;
    this.refused = false;
    this.error = null;
  }

  /** Shows the entries that `folder` gives a drop. */
  private drawDrops(way: Way): void {
    const { listing } = this;
    if (!listing) return;
    const { items, rest } = this.folder.drops(this.droplets.capacity());
    this.withDrop = new Set(items.map((item) => item.index));
    const drops: DropItem[] = items.map((item) => ({
      index: item.index,
      key: item.key,
      label: visible(item.entry.name),
      kind: item.kind,
      size: sizeOf(item),
      radius: radiusOf(item),
      note: sizeText(item.entry),
      hidden: item.hidden,
      locked: item.entry.locked,
      version: `${item.entry.kind}/${item.entry.modified}/${item.entry.size}`,
    }));
    // No file name can contain a slash.
    if (rest > 0) drops.push({ index: null, key: "/", label: `+${rest}`, kind: "other", size: 1, radius: 30, note: "", hidden: false, locked: true, version: "" });
    const { folder } = listing;
    const count = items.length + rest;
    const note = count > 0 ? itemsText(count) : t(this.folder.items.length > 0 ? "files.onlyHidden" : "files.empty");
    this.sceneLanguage = language();
    this.droplets.show({ key: keyOf(folder), label: visible(folder.at(-1) ?? t(this.look ? "home.short" : "files.home")), note, items: drops }, way);
    this.droplets.select(this.folder.chosen, this.folder.selected);
    this.highlight();
    this.loadPictures();
  }

  private highlight(): void {
    const { folder } = this;
    const found = () => new Set(folder.items.filter((item) => folder.matches(item)).map((item) => item.index));
    this.droplets.highlight(folder.isSearching ? found() : null);
  }

  private showSearch(): void {
    const { folder } = this;
    folder.query = this.ui.search.value;
    if (folder.leaveUnseen()) this.showChoice();
    this.highlight();
    if (folder.items.length > this.withDrop.size) this.drawSoon();
    this.list.scrollTo(0);
    this.renderList();
    this.renderNote();
  }

  /** Redrawing for every letter and every row would be restless. */
  private drawSoon(): void {
    clearTimeout(this.drawing);
    const { items } = this.folder;
    this.drawing = setTimeout(() => {
      if (this.folder.items !== items) return;
      // Another picture would end the drag, and a new folder has its own.
      if (this.isDragging || this.traveling) this.drawSoon();
      else this.drawDrops("refresh");
    }, 180);
  }

  private clearSearch(): void {
    this.ui.search.value = "";
    this.showSearch();
  }

  private setDirection(down: boolean): void {
    this.folder.down = down;
    localStorage.setItem("files.sort", this.folder.sort);
    localStorage.setItem("files.down", String(down));
    if (this.folder.items.length > this.withDrop.size) this.drawDrops("refresh");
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
    if (this.listing && this.sceneLanguage !== language()) this.drawDrops("refresh");
    this.renderSteps();
    ui.search.placeholder = t(this.look ? "search.short" : "files.search");
    ui.search.setAttribute("aria-label", t("files.search"));
    ui.hidden.title = t("files.hidden");
    ui.hidden.setAttribute("aria-label", t("files.hidden"));
    ui.hidden.setAttribute("aria-pressed", String(this.folder.hiddenShown));
    this.renderPlaces();
    byId("files-side").dataset.sort = this.folder.sort;
    ui.order.setAttribute("aria-label", t("files.sort"));
    for (const button of ui.order.querySelectorAll("button")) {
      const name = SORTS.find((sort) => sort === button.dataset.sort)!;
      const current = name === this.folder.sort;
      const text = t(`files.sort.${name}`);
      button.querySelector("span")!.textContent = name === "kind" ? "" : text;
      button.title = t("files.sortBy", { name: text });
      button.setAttribute("aria-label", current ? `${button.title}, ${t(this.folder.down ? "files.down" : "files.ascending")}` : button.title);
      button.setAttribute("aria-pressed", String(current));
      button.classList.toggle("down", current && this.folder.down);
    }
    for (const [button, key] of [[ui.create, "files.newFolder"], [ui.info, "files.info"]] as const) {
      button.title = t(key);
      button.setAttribute("aria-label", t(key));
    }
    ui.stop.textContent = t("files.copy.stop");
    ui.list.setAttribute("aria-label", t("files.list"));
    for (const canvas of [ui.canvas, this.view?.canvas]) canvas?.setAttribute("aria-label", t("files.label"));
    this.renderPath();
    this.renderList();
    this.details.render();
    this.renderNote();
  }

  private renderPath(): void {
    const { path } = this.ui;
    const focused = path.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.depth : undefined;
    path.setAttribute("aria-label", t("files.path"));
    const names = [t(this.look ? "home.short" : "files.home"), ...(this.listing?.folder.map(visible) ?? [])];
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
    if (focused !== undefined) (buttons[Number(focused)] ?? buttons.at(-1))?.focus();
  }

  private renderList(): void {
    const items = this.folder.rows();
    this.list.set(
      items.map((item) => ({
        index: item.index,
        className: `${item.hidden ? "hidden-file" : ""} ${this.isCut(item) ? "cut" : ""}`,
        fill: () => [
          icon(item.kind),
          el("span", "name", visible(item.entry.name)),
          el("span", "spoken", t(`files.kind.${item.kind}`)),
          el("span", "size", sizeText(item.entry)),
          el("span", "date", shortDate(item.entry)),
        ],
      })),
    );
    this.list.select(this.folder.chosen, this.folder.selected, false);
    const text = !this.listing
      ? ""
      : this.folder.items.length === 0
        ? t("files.empty")
        : this.folder.isSearching
          ? t("files.noMatch")
          : t("files.onlyHidden");
    this.ui.empty.textContent = items.length === 0 ? text : "";
    // An empty list would push the text down, but it keeps its focus.
    this.ui.list.classList.toggle("empty", items.length === 0);
  }

  private isCut(item: Item): boolean {
    return this.taken !== null && !this.taken.copy && this.taken.folder === this.place() && this.taken.keys.has(item.key);
  }

  private renderNote(): void {
    const { note, legend } = this.ui;
    const hadFocus = note.contains(document.activeElement);
    const undo = this.waiting || this.working ? null : this.newsUndo;
    const text = this.waiting ? t(`files.${this.waiting}`) : this.working ? t("files.working") : ([this.news?.(), this.error?.()].filter(Boolean).join(" · ") || this.counts());
    // Screen readers read it again when it is replaced.
    const state = `${text}/${language()}/${undo?.join() ?? ""}/${this.refused && !this.working}`;
    if (note.dataset.state !== state) {
      note.dataset.state = state;
      note.replaceChildren();
      announce(note, text);
      if (undo) this.addToNote(t("undo"), () => this.undo(undo), "Ctrl+Z");
      if (this.refused && !this.waiting && !this.working) this.addToNote(t("files.showOutside"), () => this.showOutside());
    }
    if (hadFocus && !note.contains(document.activeElement)) (note.querySelector("button") ?? this.ui.list).focus();
    // Some looks show the note only while it has something to say.
    note.classList.toggle("news", this.waiting !== null || this.working || this.news !== null || this.error !== null);
    note.classList.toggle("busy", this.waiting !== null || this.working);
    note.classList.toggle("error", (this.error !== null && !this.working) || this.waiting === "very-slow");
    const present = new Set(this.folder.items.filter((item) => this.folder.isShown(item)).map((item) => item.kind));
    legend.replaceChildren(...KINDS.filter((kind) => present.has(kind)).map((kind) => el("li", kind, t(`files.kind.${kind}`))));
  }

  private addToNote(label: string, run: () => void, key = ""): void {
    const button = el("button", "", label);
    button.type = "button";
    button.title = key;
    button.onclick = run;
    this.ui.note.append(" ", button);
  }

  private counts(): string {
    if (!this.listing) return "";
    const hidden = this.folder.items.filter((item) => item.hidden && !this.folder.hiddenShown);
    if (this.folder.isSearching) {
      const parts = [t("files.found", { count: this.folder.rows().length })];
      const more = hidden.filter((item) => this.folder.matches(item)).length;
      if (more > 0) parts.push(t("files.foundHidden", { count: more }));
      return parts.join(" · ");
    }
    const parts = [this.chosenText() || itemsText(this.folder.items.length - hidden.length)];
    if (this.taken) parts.push(t(this.taken.copy ? "files.copy.waiting" : "files.cut.waiting", { what: whatText(this.taken.items) }));
    if (hidden.length > 0) parts.push(t("files.hiddenCount", { count: hidden.length }));
    return parts.join(" · ");
  }
}
