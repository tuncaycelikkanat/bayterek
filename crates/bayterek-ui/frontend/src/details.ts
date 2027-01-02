// The panel with the properties of the chosen entries or of the open folder,
// and the buttons for them.

import * as api from "./api.js";
import { type Child, copyOf, el, visible } from "./dom.js";
import { type Folder, type Item, keyOf } from "./folder.js";
import { dateText, itemsText, modeText, sizeText } from "./format.js";
import { formatSize, language, t } from "./i18n.js";
import { KINDS, type Sign, icon, sign } from "./kinds.js";
import { floating } from "./looks.js";
import type { MenuItem } from "./menu.js";
import { hasPicture, loadPicture } from "./pictures.js";

export type Change = MenuItem & { picture?: Sign };

export interface DetailsOptions {
  listing(): api.Listing | null;
  open(item: Item): void;
  /** The actions that change something. */
  changes(): Change[];
  showMenu(x: number, y: number): void;
  /** Shows the entry in the usual file manager. */
  showOutside(): void;
  /** Tells where a folder comes from, for the names that lead to it. */
  explain(folder: string[]): Child[];
  fail(error: unknown): void;
  /** Tells something to screen readers. */
  speak(text: string): void;
  /** The panel cannot keep the focus. */
  leave(): void;
}

export const canOpen = ({ entry }: Item) => entry.kind === "folder" || entry.kind === "file";

const nameOf = (button: Element) => (button as HTMLElement).dataset.name ?? button.getAttribute("aria-label") ?? button.textContent;

const pair = (name: string, value: string, title?: string): Child[] => {
  const text = el("dd", "", value);
  if (title) text.title = title;
  return [el("dt", "", name), text];
};

const note = (text: string) => el("p", "muted note", text);

function bytesOf(items: readonly Item[]): number {
  return items.reduce((sum, { entry }) => sum + (entry.kind === "file" ? (entry.size ?? 0) : 0), 0);
}

export class Details {
  /** The space of folders of this listing. Null while it is calculated. */
  private sizes = new Map<string, api.Size | null>();
  /** The number of the last calculation. Older ones do not count. */
  private measuring = 0;

  constructor(
    private readonly element: HTMLElement,
    private readonly folder: Folder,
    private readonly options: DetailsOptions,
  ) {}

  /** Another folder is open. */
  forgetSizes(): void {
    if ([...this.sizes.values()].includes(null)) void api.stopMeasuring();
    this.sizes = new Map();
  }

  /** The same folder has new entries. Only the sizes of the others are still right. */
  keepSizes(before: readonly Item[]): void {
    const states = new Map(before.map((item) => [item.key, JSON.stringify(item.entry)]));
    const same = new Set(this.folder.items.filter((item) => states.get(item.key) === JSON.stringify(item.entry)).map((item) => item.key));
    // In a busy folder, a calculation that starts again would never end.
    for (const [key, size] of this.sizes) if (size !== null && !same.has(key)) this.sizes.delete(key);
  }

  render(): void {
    const listing = this.options.listing();
    if (!listing) this.element.replaceChildren();
    else if (this.folder.chosen.size > 1) this.renderMany();
    else if (floating()) this.renderShort(listing, this.folder.lead());
    else this.renderOne(listing, this.folder.lead());
  }

  /** Asks again for a picture that an old listing could not read. */
  retry(): void {
    if (this.element.querySelector(".preview:empty")) this.render();
  }

  /** A button that had the focus keeps it. */
  private replace(...children: Child[]): void {
    const { element } = this;
    const focused = element.contains(document.activeElement) ? nameOf(document.activeElement!) : null;
    element.replaceChildren(...children);
    if (focused === null) return;
    const same = [...element.querySelectorAll("button")].find((button) => !button.disabled && nameOf(button) === focused);
    if (same) same.focus();
    else this.options.leave();
  }

  private renderMany(): void {
    const items = this.folder.chosenItems();
    const counts = KINDS.map((kind) => [kind, items.filter((item) => item.kind === kind).length] as const);
    this.replace(
      el("div", "tile many", ...[...new Set(items.map((item) => item.kind))].slice(0, 3).map((kind) => icon(kind))),
      el("div", "head", el("h2", "", t("files.chosen", { what: itemsText(items.length) }))),
      this.buttons(undefined),
      el(
        "dl",
        "",
        ...counts.filter(([, count]) => count > 0).flatMap(([kind, count]) => pair(t(`files.kind.${kind}`), String(count))),
        ...(items.some(({ entry }) => entry.kind === "file") ? pair(t("files.filesHere.chosen"), formatSize(bytesOf(items))) : []),
      ),
      ...(items.some(({ entry }) => entry.locked) ? [note(t(items.every(({ entry }) => entry.locked) ? "files.locked.all" : "files.locked.some"))] : []),
    );
  }

  /** For the looks from the future. Everything else is in the menu. */
  private renderShort(listing: api.Listing, item: Item | undefined): void {
    const names = item ? [...listing.folder, item.entry.name] : listing.folder;
    const kind = item?.kind ?? "folder";
    const count = item ? item.entry.size : this.folder.items.filter((other) => this.folder.isShown(other)).length;
    const notes = [...(kind === "mount" ? [t("error.mount")] : []), ...(kind === "link" ? [t("files.linkNote")] : [])];
    this.replace(
      el("h2", "", visible(names.at(-1) ?? t("home.short"))),
      el("p", "path", ["~", ...names.map(visible)].join("/")),
      el(
        "dl",
        "",
        ...pair(t("files.sort.kind"), t(`files.kind.${kind}`)),
        ...(kind === "folder" ? this.space(listing, item, t("detail.size")) : []),
        ...(item && item.entry.kind === "file" ? pair(t("detail.size"), sizeText(item.entry)) : []),
        ...(kind === "folder" ? pair(t("files.within"), count === null ? t("files.unreadable") : item ? sizeText(item.entry) : itemsText(count)) : []),
        ...(item && item.entry.target !== null ? pair(t("files.target"), visible(item.entry.target)) : []),
      ),
      ...notes.map((text) => el("div", "warn", text)),
      ...(item && canOpen(item) ? [this.opener(item)] : []),
    );
  }

  /** Without an item, it is about the open folder. */
  private renderOne(listing: api.Listing, item: Item | undefined): void {
    const names = item ? [...listing.folder, item.entry.name] : listing.folder;
    const kind = item?.kind ?? "folder";
    const notes: Child[] = [];
    if (kind === "mount") notes.push(note(t("error.mount")));
    if (kind === "link") notes.push(note(t("files.linkNote")));
    if (item?.entry.locked && kind !== "mount") notes.push(note(t("files.locked")));
    this.replace(
      this.picture(listing, item),
      el("div", `tile ${kind}`, icon(kind)),
      el("div", "head", el("h2", "", visible(names.at(-1) ?? t("files.home"))), el("p", "", t(`files.kind.${kind}`))),
      this.buttons(item),
      el(
        "dl",
        "",
        ...(item ? this.rowsFor(item.entry) : this.rowsForFolder()),
        ...(kind === "folder" ? this.space(listing, item) : []),
        ...pair(t("files.path"), ["~", ...names.map(visible)].join("/")),
      ),
      ...notes,
      ...(kind === "folder" && names.length > 0 ? this.options.explain(names) : []),
    );
  }

  private rowsFor(entry: api.Entry): Child[] {
    const rows: Child[] = [];
    if (entry.size !== null) {
      const exact = entry.kind === "file" && entry.size >= 1024;
      const bytes = exact ? t("files.bytes", { count: entry.size.toLocaleString(language()) }) : undefined;
      rows.push(...pair(t(entry.kind === "file" ? "detail.size" : "files.inside"), sizeText(entry), bytes));
    } else if (entry.kind === "folder") rows.push(...pair(t("files.inside"), t("files.unreadable")));
    if (entry.target !== null) rows.push(...pair(t("files.target"), visible(entry.target)));
    if (entry.modified !== null) {
      rows.push(...pair(t("files.modified"), dateText(entry.modified), new Date(entry.modified * 1000).toLocaleString(language())));
    }
    if (entry.mode !== null && entry.kind !== "link") rows.push(...pair(t("files.mode"), modeText(entry.mode)));
    return rows;
  }

  private rowsForFolder(): Child[] {
    const { items } = this.folder;
    return [...pair(t("files.inside"), itemsText(items.length)), ...pair(t("files.filesHere"), formatSize(bytesOf(items)))];
  }

  private picture(listing: api.Listing, item: Item | undefined): HTMLElement {
    const preview = el("div", "preview");
    preview.hidden = true;
    if (!item || !hasPicture(item.entry)) return preview;
    const { items } = this.folder;
    const wanted = () => this.folder.items === items && this.folder.lead() === item;
    const read = () => api.picture(this.options.listing()?.listing ?? 0, item.index);
    void loadPicture(keyOf(listing.folder), item.entry, "large", wanted, read).then((picture) => {
      if (!picture || !wanted() || !preview.isConnected) return;
      preview.replaceChildren(copyOf(picture));
      preview.hidden = false;
    });
    return preview;
  }

  private buttons(item: Item | undefined): HTMLElement {
    const buttons: HTMLButtonElement[] = [];
    if (item && canOpen(item)) {
      buttons.push(this.opener(item));
    }
    for (const { label, key, run, disabled, picture } of this.options.changes()) {
      if (!picture) continue;
      const button = el("button", "tool", sign(picture), el("span", "", label));
      button.firstElementChild!.classList.add(picture);
      button.title = key ? `${label} (${key})` : label;
      button.setAttribute("aria-label", label);
      button.disabled = disabled ?? false;
      button.onclick = run;
      buttons.push(button);
    }
    const more = el("button", "tool more", sign("more"));
    more.title = t("files.more");
    more.setAttribute("aria-label", more.title);
    more.setAttribute("aria-haspopup", "menu");
    more.onclick = () => {
      const { left, bottom } = more.getBoundingClientRect();
      this.options.showMenu(left, bottom + 4);
    };
    buttons.push(more);
    for (const button of buttons) button.type = "button";
    return el("div", buttons.some((button) => button.querySelector(".newFolder")) ? "buttons few" : "buttons", ...buttons);
  }

  private opener(item: Item): HTMLButtonElement {
    // Bayterek would refuse to start it.
    const isProgram = item.entry.kind === "file" && ((item.entry.mode ?? 0) & 0o111) !== 0;
    const button = el("button", "primary", t(isProgram ? "files.showOutside" : "files.open"));
    button.type = "button";
    button.onclick = () => (isProgram ? this.options.showOutside() : this.options.open(item));
    return button;
  }

  /** Adding up a folder can take long, so it only happens on request. */
  private space(listing: api.Listing, item: Item | undefined, title = t("files.space")): Child[] {
    // No name is empty.
    const key = item?.key ?? "";
    const size = this.sizes.get(key);
    if (size) return pair(title, floating() && !size.isIncomplete ? formatSize(size.bytes) : this.spaceText(size));
    const button = el("button", "small", t(size === null ? "files.measuring" : "files.measure"));
    button.type = "button";
    // It stays while it works, so it can keep the focus.
    button.dataset.name = "measure";
    if (size === null) button.setAttribute("aria-disabled", "true");
    else button.onclick = () => this.measure(key, this.options.listing() ?? listing, item);
    return [el("dt", "", title), el("dd", "", button)];
  }

  private spaceText(size: api.Size): string {
    const files = size.files === 1 ? t("files.file") : t("files.files", { count: size.files.toLocaleString(language()) });
    const text = { size: formatSize(size.bytes), files };
    return t(size.isIncomplete ? "files.space.least" : "files.space.text", text);
  }

  private measure(key: string, listing: api.Listing, item: Item | undefined): void {
    // The entry can have another number since the button was made.
    const index = item && (this.folder.items.find((other) => other.key === key)?.index ?? null);
    if (index === null) return;
    const { sizes } = this;
    // A new one stops the old one.
    for (const [other, size] of sizes) if (size === null) sizes.delete(other);
    sizes.set(key, null);
    this.render();
    this.measuring += 1;
    const { measuring } = this;
    const isWaiting = () => this.measuring === measuring && this.sizes === sizes && sizes.get(key) === null;
    api.measure(listing.listing, index ?? null).then(
      (size) => {
        if (!isWaiting()) return;
        sizes.set(key, size);
        this.render();
        this.options.speak(this.spaceText(size));
      },
      (error: unknown) => {
        if (!isWaiting()) return;
        sizes.delete(key);
        this.render();
        this.options.fail(error);
      },
    );
  }
}
