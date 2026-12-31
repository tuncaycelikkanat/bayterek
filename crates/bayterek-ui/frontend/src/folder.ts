// The entries of the open folder: which ones are shown, in which order, and
// which ones are chosen. Knows nothing of the page, so it can be tested alone.

import type { Entry } from "./api.js";
import { visible } from "./dom.js";
import { fold, language } from "./i18n.js";
import { type EntryKind, KINDS, kindOf } from "./kinds.js";
import type { SelectMode } from "./list.js";

export const SORTS = ["name", "size", "modified", "kind"] as const;
export type Sort = (typeof SORTS)[number];

export interface Item {
  /** The position in the listing, which is also its number for the program. */
  index: number;
  entry: Entry;
  kind: EntryKind;
  hidden: boolean;
  /** Unique in the folder. */
  key: string;
}

/** The names that lead to a folder as one text. */
export const keyOf = (names: readonly string[]) => names.map((name) => `/${name}`).join("");

export class Folder {
  items: readonly Item[] = [];
  sort: Sort = "name";
  /** The largest, newest or last one comes first. */
  down = false;
  hiddenShown = false;
  /** What is searched for. */
  query = "";
  chosen: ReadonlySet<number> = new Set();
  /** The chosen entry that the keys move from. */
  selected: number | null = null;
  /** Where a range starts. */
  private anchor: number | null = null;
  /** The rows of the list, until something that they depend on changes. */
  private sorted: { state: string; items: Item[] } | null = null;
  /** Those of them that the search finds. */
  private found: { query: string; sorted: object; items: Item[] } | null = null;
  /** The words of the search, and the names in the same form. */
  private words: { query: string; words: string[] } = { query: "", words: [] };
  private readonly texts = new Map<Item, string>();
  /** The entries in the order of their drops. */
  private dropOrder: { state: string; items: Item[] } | null = null;
  /** The position of each entry by name. Comparing names is slow. */
  private ranks: { language: string; ranks: Int32Array } | null = null;

  /**
   * Takes new entries. `keys` are the ones to choose, and null keeps the chosen
   * ones. What `mustShow` ends a search that does not find it.
   */
  load(entries: readonly Entry[], keys: ReadonlySet<string> | null, mustShow = false): void {
    const lead = this.item(this.selected)?.key;
    const wanted = keys ?? new Set(this.items.filter((item) => this.chosen.has(item.index)).map((item) => item.key));
    const seen = new Set<string>();
    this.items = entries.map((entry, index) => {
      // Names that cannot be written can look the same here.
      const key = seen.has(entry.name) ? `${entry.name}/${index}` : entry.name;
      seen.add(key);
      return { index, entry, kind: kindOf(entry), hidden: entry.name.startsWith("."), key };
    });
    this.sorted = this.found = this.dropOrder = this.ranks = null;
    this.texts.clear();
    const found = this.items.filter((item) => wanted.has(item.key) && this.isShown(item));
    if (mustShow && !found.every((item) => this.matches(item))) this.query = "";
    const chosen = found.filter((item) => this.matches(item));
    this.set(chosen.map((item) => item.index), (chosen.find((item) => item.key === lead) ?? chosen[0])?.index ?? null);
  }

  item(index: number | null): Item | undefined {
    return index === null ? undefined : this.items[index];
  }

  get isSearching(): boolean {
    return this.query.trim() !== "";
  }

  isShown(item: Item): boolean {
    return this.hiddenShown || !item.hidden;
  }

  matches(item: Item): boolean {
    if (!this.isSearching) return true;
    if (this.words.query !== this.query) this.words = { query: this.query, words: fold(this.query).trim().split(/\s+/) };
    let text = this.texts.get(item);
    if (text === undefined) this.texts.set(item, (text = fold(visible(item.entry.name))));
    return this.words.words.every((word) => text.includes(word));
  }

  /** The rows of the list. */
  rows(): readonly Item[] {
    const state = [this.sort, this.down, this.hiddenShown, language()].join("\n");
    if (this.sorted?.state !== state) this.sorted = { state, items: this.sortItems() };
    const { sorted, query } = this;
    if (!this.isSearching) return sorted.items;
    if (this.found?.query !== query || this.found.sorted !== sorted) {
      this.found = { query, sorted, items: sorted.items.filter((item) => this.matches(item)) };
    }
    return this.found.items;
  }

  /** The chosen entries that the list shows. The others stay untouched. */
  chosenItems(): Item[] {
    return this.chosen.size === 0 ? [] : this.rows().filter((item) => this.chosen.has(item.index));
  }

  onlyItem(): Item | undefined {
    const items = this.chosenItems();
    return items.length === 1 ? items[0] : undefined;
  }

  /** The entry that the properties are about. Ctrl can move the keys to another row without choosing it. */
  lead(): Item | undefined {
    if (this.chosen.size === 1) return this.onlyItem();
    return this.selected !== null && this.chosen.has(this.selected) ? this.item(this.selected) : undefined;
  }

  /** A dragged entry takes the other chosen ones with it. */
  dragged(index: number): Item[] {
    if (this.chosen.has(index)) return this.chosenItems();
    const item = this.item(index);
    return item ? [item] : [];
  }

  /** Whether a dragged entry can go into this one. */
  canTake(index: number, into: Item): boolean {
    return into.kind === "folder" && !this.dragged(index).includes(into);
  }

  /** The nearest row that stays when these entries go. */
  neighbour(gone: readonly Item[]): Item | undefined {
    const rows = this.rows();
    const indices = new Set(gone.map((item) => item.index));
    const last = rows.findLastIndex((row) => indices.has(row.index));
    return rows.slice(last + 1).find((row) => !indices.has(row.index)) ?? rows.slice(0, Math.max(0, last)).findLast((row) => !indices.has(row.index));
  }

  /** "add" is for a click with Ctrl, "range" for one with Shift. */
  choose(index: number | null, mode: SelectMode = "only"): void {
    if (index === null) return this.set([], null);
    if (mode === "add") {
      const chosen = new Set(this.chosen);
      if (!chosen.delete(index)) chosen.add(index);
      return this.set(chosen, chosen.has(index) ? index : ([...chosen].at(-1) ?? null), index);
    }
    if (mode === "range") {
      const rows = this.rows();
      const from = rows.findIndex((row) => row.index === this.anchor);
      const to = rows.findIndex((row) => row.index === index);
      if (from >= 0 && to >= 0) {
        const range = rows.slice(Math.min(from, to), Math.max(from, to) + 1);
        return this.set(range.map((row) => row.index), index, this.anchor);
      }
    }
    this.set([index], index);
  }

  /** Moves to a row and keeps what is chosen, or chooses or leaves it. */
  walk(index: number, toggle: boolean): void {
    const chosen = new Set(this.chosen);
    if (toggle && !chosen.delete(index)) chosen.add(index);
    this.set(chosen, index);
  }

  chooseAll(): void {
    const rows = this.rows().map((row) => row.index);
    this.set(rows, this.selected !== null && rows.includes(this.selected) ? this.selected : (rows[0] ?? null));
  }

  /** What the list does not show must not be chosen. Returns whether something was. */
  leaveUnseen(): boolean {
    const chosen = this.chosenItems().map((item) => item.index);
    if (chosen.length === this.chosen.size) return false;
    this.set(chosen, this.selected !== null && chosen.includes(this.selected) ? this.selected : (chosen[0] ?? null));
    return true;
  }

  private set(chosen: Iterable<number>, selected: number | null, anchor: number | null = selected): void {
    this.chosen = new Set(chosen);
    this.selected = selected;
    this.anchor = anchor;
  }

  /** How many entries get a drop. One place is left for the number of the others. */
  dropCount(capacity: number): number {
    const count = this.ordered().length;
    return count > capacity ? capacity - 1 : count;
  }

  /** The entries with a drop. Their order does not depend on the list. */
  drops(capacity: number): { items: Item[]; rest: number } {
    const all = this.ordered();
    const count = this.dropCount(capacity);
    if (count === all.length) return { items: all, rest: 0 };
    // Those that are first in the list get a drop, and the selected one.
    const first = new Set(this.rows().slice(0, count));
    const selected = this.item(this.selected);
    if (selected && this.isShown(selected) && !first.has(selected)) {
      const last = [...first].at(-1);
      if (last && first.size === count) first.delete(last);
      first.add(selected);
    }
    for (const item of all) if (first.size < count) first.add(item);
    const items = all.filter((item) => first.has(item));
    return { items, rest: all.length - items.length };
  }

  /** Folders are first and hidden entries last, so that drops keep their places. */
  private ordered(): Item[] {
    const state = `${this.hiddenShown}/${language()}`;
    if (this.dropOrder?.state !== state) {
      const items = this.items
        .filter((item) => this.isShown(item))
        .sort((a, b) => Number(a.hidden) - Number(b.hidden) || isFolder(b) - isFolder(a) || this.compareNames(a, b));
      this.dropOrder = { state, items };
    }
    return this.dropOrder.items;
  }

  private compareNames(a: Item, b: Item): number {
    if (this.ranks?.language !== language()) {
      const { compare } = new Intl.Collator(language(), { numeric: true });
      const ranks = new Int32Array(this.items.length);
      const byName = [...this.items].sort((a, b) => compare(a.entry.name, b.entry.name) || a.index - b.index);
      byName.forEach((item, rank) => (ranks[item.index] = rank));
      this.ranks = { language: language(), ranks };
    }
    const { ranks } = this.ranks;
    return ranks[a.index]! - ranks[b.index]!;
  }

  private sortItems(): Item[] {
    const { sort } = this;
    const value = ({ entry }: Item) => (sort === "size" ? entry.size : entry.modified);
    const compare = (a: Item, b: Item): number => {
      if (sort === "name") return this.compareNames(a, b);
      if (sort === "kind") return KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind);
      return (value(a) ?? 0) - (value(b) ?? 0);
    };
    return this.items
      .filter((item) => this.isShown(item))
      .sort((a, b) => {
        // The newest is what people look for, folder or not.
        const order = sort === "modified" ? 0 : isFolder(b) - isFolder(a);
        if (order) return order;
        if (sort === "size" || sort === "modified") {
          // Unknown values are last in both directions.
          const unknown = Number(value(a) === null) - Number(value(b) === null);
          if (unknown) return unknown;
        }
        return compare(a, b) * (this.down ? -1 : 1) || this.compareNames(a, b);
      });
  }
}

const isFolder = (item: Item) => Number(item.kind === "folder");
