// A list that can have many thousands of rows. Only the visible ones exist.

import { el } from "./dom.js";
import { floating } from "./looks.js";

export interface Row {
  /** Position in the listing. */
  index: number;
  /** Builds the contents when the row becomes visible. */
  fill: () => Node[];
  className: string;
}

/** What a click or a key does with the entries that were chosen before. */
export type SelectMode = "only" | "add" | "range";

export const modeOf = (event: MouseEvent | KeyboardEvent): SelectMode =>
  event.shiftKey ? "range" : event.ctrlKey ? "add" : "only";

export interface ListActions {
  /** Null for the space below the rows. */
  select(index: number | null, mode?: SelectMode): void;
  /** Selects or leaves the row, or only moves to it. */
  walk(index: number, toggle: boolean): void;
  open(index: number): void;
  /** The right button, on a row or below them. */
  menu(index: number | null, x: number, y: number): void;
  /** The pointer is over this row. Null if it left the list. */
  touch(index: number | null): void;
  /** A row is dragged over this place of the window. */
  carry(index: number, x: number, y: number): void;
  /** The drag ended there. Null if it was given up. */
  drop(index: number, at: { x: number; y: number } | null): void;
}

/** 34 pixels, or more with larger text. The rows have the same height in `style.css`. */
const heightOfRow = () => (floating() ? 33 : Math.round((parseFloat(getComputedStyle(document.documentElement).fontSize) * 34) / 15));
const EXTRA_ROWS = 6;
const DOUBLE_CLICK = 450;
/** A drag this near to the top or bottom scrolls. */
const EDGE = 30;

export class List {
  private rows: Row[] = [];
  private rowHeight = heightOfRow();
  private chosen: ReadonlySet<number> = new Set();
  private selected: number | null = null;
  private clicked: { index: number; time: number } | null = null;
  /** Where the left button went down. */
  private drag: { index: number; x: number; y: number } | null = null;
  /** The pointer moved since then, so its click means nothing. */
  private dragged = false;
  private scrolling: number | undefined;
  /** Where a dragged row is, and how fast the list scrolls there. */
  private edge = { index: 0, x: 0, y: 0, speed: 0 };
  private readonly space = el("div", "space");

  constructor(
    private readonly element: HTMLElement,
    private readonly actions: ListActions,
  ) {
    this.space.setAttribute("role", "presentation");
    element.setAttribute("aria-multiselectable", "true");
    element.append(this.space);
    element.onscroll = () => {
      this.render();
      // Another row is below the pointer now, and the new rows have no mark.
      if (this.drag && this.dragged) actions.carry(this.drag.index, this.edge.x, this.edge.y);
    };
    new ResizeObserver(() => this.render()).observe(element);
    const rowOf = (event: Event) => {
      const row = (event.target as Element).closest<HTMLElement>("[data-index]");
      return row ? Number(row.dataset.index) : null;
    };
    element.onclick = (event) => {
      if (this.dragged) return;
      const index = rowOf(event);
      if (index === null) {
        if (modeOf(event) === "only") actions.select(null);
        return;
      }
      // Selecting draws the rows again, so the page sees no double click.
      const mode = modeOf(event);
      const twice = mode === "only" && this.clicked?.index === index && event.timeStamp - this.clicked.time < DOUBLE_CLICK;
      this.clicked = twice ? null : { index, time: event.timeStamp };
      if (twice) actions.open(index);
      else actions.select(index, mode);
    };
    element.oncontextmenu = (event) => {
      event.preventDefault();
      actions.menu(rowOf(event), event.clientX, event.clientY);
    };
    element.onpointerover = (event) => {
      const index = rowOf(event);
      if (index !== null) actions.touch(index);
    };
    element.onpointerleave = () => actions.touch(null);
    element.onpointerdown = (event) => {
      this.stopDrag();
      const index = rowOf(event);
      this.dragged = false;
      this.drag = event.button === 0 && index !== null ? { index, x: event.clientX, y: event.clientY } : null;
    };
    element.onpointermove = (event) => {
      const { drag } = this;
      // The button can be let go where nobody tells the page.
      if (!(event.buttons & 1)) return this.endDrag(null);
      if (!drag || (!this.dragged && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6)) return;
      if (!this.dragged) element.setPointerCapture(event.pointerId);
      this.dragged = true;
      actions.carry(drag.index, event.clientX, event.clientY);
      this.scrollAtEdge(drag.index, event.clientX, event.clientY);
    };
    // The rows are no text, and dragging would mark what is around them.
    element.onselectstart = (event) => event.preventDefault();
    element.onpointerup = (event) => this.endDrag({ x: event.clientX, y: event.clientY });
    element.onpointercancel = element.onlostpointercapture = () => this.endDrag(null);
    window.addEventListener("blur", () => this.endDrag(null));
    element.onkeydown = (event) => this.key(event);
  }

  set(rows: Row[]): void {
    // The numbers can mean other entries now, also for a button that is only held.
    this.endDrag(null);
    this.rows = rows;
    this.clicked = null;
    this.space.style.height = `${rows.length * this.rowHeight}px`;
    this.render();
  }

  /** Call this after the look of the page has changed. */
  resize(): void {
    this.rowHeight = heightOfRow();
    this.space.style.height = `${this.rows.length * this.rowHeight}px`;
    this.render();
  }

  /** Marks the chosen rows. `reveal` scrolls to the selected one. */
  select(chosen: ReadonlySet<number>, selected: number | null, reveal = true): void {
    this.chosen = chosen;
    this.selected = selected;
    const position = reveal ? this.position() : -1;
    if (position >= 0) {
      const top = position * this.rowHeight;
      const { scrollTop, clientHeight } = this.element;
      if (top < scrollTop) this.element.scrollTop = top;
      else if (top + this.rowHeight > scrollTop + clientHeight) this.element.scrollTop = top + this.rowHeight - clientHeight;
    }
    this.render();
  }

  /** Where a menu for the chosen row belongs. */
  menuPlace(): { x: number; y: number } {
    const index = this.selected !== null && this.chosen.has(this.selected) ? this.selected : [...this.chosen][0];
    const row = this.space.querySelector(`#row-${index}`) ?? this.element;
    const { left, top } = row.getBoundingClientRect();
    return { x: left + 40, y: top + this.rowHeight };
  }

  /** Ends a drag without a change. False if there is none. */
  stopDrag(): boolean {
    if (!this.drag || !this.dragged) return false;
    this.endDrag(null);
    return true;
  }

  private endDrag(at: { x: number; y: number } | null): void {
    const { drag } = this;
    clearInterval(this.scrolling);
    this.scrolling = undefined;
    this.drag = null;
    if (drag && this.dragged) this.actions.drop(drag.index, at);
  }

  /** Goes on while the pointer rests there. */
  private scrollAtEdge(index: number, x: number, y: number): void {
    const { left, right, top, bottom } = this.element.getBoundingClientRect();
    const isNear = x >= left && x <= right && y >= top - EDGE && y <= bottom + EDGE;
    this.edge = { index, x, y, speed: !isNear ? 0 : y < top + EDGE ? y - top - EDGE : Math.max(0, y - bottom + EDGE) };
    // It must not start again with every move of the pointer.
    this.scrolling ??= window.setInterval(() => {
      const { index, x, y, speed } = this.edge;
      const before = this.element.scrollTop;
      this.element.scrollTop += speed / 3;
      if (this.element.scrollTop === before) return;
      this.render();
      // Another row is below the pointer now.
      this.actions.carry(index, x, y);
    }, 16);
  }

  /** Selects the row above or below. */
  step(by: number): void {
    const row = this.rows[this.position() + by];
    if (row) this.actions.select(row.index, "only");
  }

  get scroll(): number {
    return this.element.scrollTop;
  }

  scrollTo(top: number): void {
    this.element.scrollTop = top;
  }

  focus(): void {
    this.element.focus();
    if (this.position() < 0 && this.rows[0]) this.actions.select(this.rows[0].index);
  }

  private position(): number {
    return this.rows.findIndex((row) => row.index === this.selected);
  }

  private render(): void {
    const { scrollTop, clientHeight } = this.element;
    const first = Math.max(0, Math.floor(scrollTop / this.rowHeight) - EXTRA_ROWS);
    const last = Math.min(this.rows.length, Math.ceil((scrollTop + clientHeight) / this.rowHeight) + EXTRA_ROWS);
    this.space.replaceChildren(
      ...this.rows.slice(first, last).map((row, offset) => {
        const position = first + offset;
        const lead = row.index === this.selected ? "lead" : "";
        const element = el("div", `row ${row.className} ${lead}`, ...row.fill());
        element.id = `row-${row.index}`;
        element.dataset.index = String(row.index);
        element.setAttribute("role", "option");
        element.setAttribute("aria-selected", String(this.chosen.has(row.index)));
        element.setAttribute("aria-setsize", String(this.rows.length));
        element.setAttribute("aria-posinset", String(position + 1));
        element.style.top = `${position * this.rowHeight}px`;
        return element;
      }),
    );
    // Screen readers read this row while the list itself has the focus.
    if (this.space.querySelector(`#row-${this.selected}`)) this.element.setAttribute("aria-activedescendant", `row-${this.selected}`);
    else this.element.removeAttribute("aria-activedescendant");
  }

  private key(event: KeyboardEvent): void {
    if (event.altKey || event.metaKey) return;
    const at = this.position();
    if (event.ctrlKey && event.key === " " && this.selected !== null && at >= 0) {
      event.preventDefault();
      this.actions.walk(this.selected, true);
      return;
    }
    if (event.ctrlKey && !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const mode = modeOf(event);
    if (event.key === "Enter" && this.selected !== null && at >= 0) {
      event.preventDefault();
      // A held key would open it again and again.
      if (event.repeat) return;
      this.actions.open(this.selected);
      return;
    }
    const page = Math.max(1, Math.floor(this.element.clientHeight / this.rowHeight) - 1);
    const end = this.rows.length - 1;
    const next = {
      ArrowDown: at + 1,
      ArrowUp: at < 0 ? end : at - 1,
      PageDown: at + page,
      PageUp: at - page,
      Home: 0,
      End: end,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const row = this.rows[Math.min(end, Math.max(0, next))];
    if (row && event.ctrlKey && !event.shiftKey) this.actions.walk(row.index, false);
    else if (row) this.actions.select(row.index, mode);
  }
}
