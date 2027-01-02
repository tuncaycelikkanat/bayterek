// Shows a folder as a drop of water with its contents around it. WebGL draws the
// water. A plain canvas on top has the names and the icons, and takes the input.

import { onRatioChange } from "./dom.js";
import { type EntryKind, KINDS, OUTLINES } from "./kinds.js";
import { type SelectMode, modeOf } from "./list.js";
import { type Look, type Orbit, columnSeat, freeSeats, insideSeat, isLook, onOrbit, orbitSeat, orbits, shellRadius, spinTo } from "./looks.js";
import { type Vector, clamp, difference, mix, noise, turn } from "./space.js";
import { type Backdrop, type Color, type Drop, type Strand, MAX_PICTURES, Water } from "./water.js";

export interface DropItem {
  /** Position in the listing. Null for the drop that stands for the rest. */
  index: number | null;
  /** Unique in its folder. */
  key: string;
  label: string;
  kind: EntryKind;
  /** From 0 to 1. */
  size: number;
  hidden: boolean;
  /** It cannot be dragged. */
  locked: boolean;
  /** Another one means that the entry changed, so its picture is old. */
  version: string;
}

export interface Actions {
  /** Null for the background, and for the current folder. */
  select(index: number | null, mode?: SelectMode): void;
  open(index: number): void;
  /** A double click on the current folder. */
  up(): void;
  /** The right button, on an entry or on nothing. */
  menu(index: number | null, x: number, y: number): void;
  /** Somebody clicked the drop that stands for the rest. */
  showRest(): void;
  /** Whether a dragged entry can go into this folder. */
  canTake(index: number, into: number): boolean;
  /** An entry was dragged into a folder. `takeBack` undoes the movement. */
  put(index: number, into: number): void;
  /** A dragged entry is at this place of the window. `isOutside` if that is not in the picture. */
  carry(index: number, x: number, y: number, isOutside: boolean): void;
  /** The drag ended there. Null if that is in the picture, or if it was given up. */
  drop(index: number, at: { x: number; y: number } | null): void;
  /** The picture has another size now. */
  resized(): void;
}

export interface Scene {
  /** Unique, like a path. */
  key: string;
  label: string;
  /** Below the name of the folder. */
  note: string;
  items: DropItem[];
}

/** How a new scene follows the old one. */
export type Way = { into: number } | { outOf: string } | "refresh" | "jump";

interface Node {
  key: string;
  label: string;
  kind: EntryKind;
  index: number | null;
  center: boolean;
  hidden: boolean;
  locked: boolean;
  version: string;
  radius: number;
  /** Its number in the looks that have a fixed place for each. */
  seat: number;
  position: Vector;
  speed: Vector;
  goal: Vector;
  /** From 0 to 1. It may be a little more for a moment. */
  grown: number;
  growSpeed: number;
  growGoal: number;
  /** Seconds until it starts to move. */
  delay: number;
  wobble: number;
  ripple: number;
  phase: number;
  /** See `Drop`. */
  picture: number;
  /** Factor for the size, near the pointer for example. It eases to `scaleFor`. */
  scale: number;
  /** How visible it is next to the others. It eases to `presenceFor`. */
  presence: number;
  /** How strong its strand is, from 0 to 1. It eases to `glowFor`. */
  glow: number;
  /** The drop that its strand comes from. */
  root: Node | null;
  /** Whether the last picture had its name. */
  named: boolean;
  /** How visible its name is. */
  nameAlpha: number;
}

interface Shown extends Drop {
  node: Node;
  depth: number;
}

interface ShownStrand extends Strand {
  from: Shown;
  to: Shown;
}

interface View {
  target: Vector;
  yaw: number;
  pitch: number;
  distance: number;
}

const ICONS = Object.fromEntries(KINDS.map((kind) => [kind, new Path2D(OUTLINES[kind])])) as Record<EntryKind, Path2D>;

const CENTER_RADIUS = 66;
const FIRST_RING = 150;
const SPACING = 74;
/** Names are below the drops, so the picture is a little higher. */
const RAISED = 6;
const NEAR_PLANE = 40;
/** Space around the drops, and above and below them for names. */
const EDGE = 34;
const NAME_EDGE = 30;
/** Pixels. In a lower picture, names would cover the drops. */
const LOW = 220;
const DISTANCE_LIMITS = [260, 4000] as const;
/** The camera looks down a little. */
const PITCH = 0.1;
const MAX_TURN = 0.95;
const MAX_LABELS = 90;
/** The space that a drop with its name needs on the screen. */
const CELL = 124 * 104;
/** Of more chosen drops, only those with space show their names. */
const MANY_CHOSEN = 8;
/** Presses right after a change were meant for the old picture. */
const PRESS_DELAY = 350;
/** More strands than this would hide each other. */
const MANY_STRANDS = 24;
/** Without input the water calms down after this time, to save power. */
const LIVELY_TIME = 7;
const CALM_TIME = 2.5;
const STIFFNESS = 70;
const DAMPING = 11.5;
/** The camera speeds up and slows down softly. */
const CAMERA_PACE = 12.5;
/** Milliseconds. A chosen drop waits so long before it comes to the front, or a double click would miss it. */
const SPIN_DELAY = 550;

interface Colors {
  drops: Record<EntryKind, Color>;
  /** The open folder. */
  center: Color;
  backdrop: Backdrop;
  text: string;
  accent: string;
}

function readColors(): Colors {
  const style = getComputedStyle(document.documentElement);
  const read = (name: string) => style.getPropertyValue(`--${name}`).trim();
  /** The style sheet writes these with six digits. */
  const color = (name: string): Color => {
    const number = parseInt(read(name).slice(1), 16);
    return [(number >> 16) / 255, ((number >> 8) & 255) / 255, (number & 255) / 255];
  };
  const drops = Object.fromEntries(KINDS.map((kind) => [kind, color(`drop-${kind}`)]));
  return {
    drops: drops as Record<EntryKind, Color>,
    center: color("drop-center"),
    backdrop: {
      center: color("bg-center"),
      dark: document.documentElement.dataset.theme === "dark",
    },
    text: read("graph-text"),
    accent: read("accent"),
  };
}

const css = (color: Color, factor: number, alpha: number) =>
  `rgb(${color.map((part) => Math.round(clamp(part * factor, 0, 1) * 255)).join(" ")} / ${alpha})`;

/** Like the seeds of a sunflower, on a bowl that opens away from the viewer. */
function place(number: number, key: string, stretch: number): Vector {
  // The first two are above the name of the folder.
  const angle = number * Math.PI * (3 - Math.sqrt(5)) + 0.6;
  const distance = Math.sqrt(FIRST_RING * FIRST_RING + number * SPACING * SPACING);
  return [
    Math.cos(angle) * distance * stretch,
    Math.sin(angle) * distance / stretch,
    (distance * distance) / 2200 + (noise(key) - 0.5) * 24,
  ];
}

/** Pushes drops apart until none covers another one or its name. */
export function spread(nodes: Pick<Node, "center" | "goal" | "radius" | "phase">[], pinned: ReadonlySet<unknown>): void {
  const fixed = (node: (typeof nodes)[number]) => node.center || pinned.has(node);
  for (let round = 0; round < 60; round += 1) {
    let moved = false;
    for (let first = 0; first < nodes.length; first += 1) {
      for (let second = first + 1; second < nodes.length; second += 1) {
        const a = nodes[first]!;
        const b = nodes[second]!;
        if (fixed(a) && fixed(b)) continue;
        // Names are wide and below the drops, so they need more space there.
        let x = (b.goal[0] - a.goal[0]) * 0.74;
        let y = (b.goal[1] - a.goal[1]) * 0.86;
        // Two drops at the same place need some direction, too.
        if (Math.hypot(x, y) < 0.01) [x, y] = [Math.cos(b.phase) * 0.01, Math.sin(b.phase) * 0.01];
        const distance = Math.hypot(x, y);
        const missing = a.radius + b.radius + (a.center ? 46 : 30) - distance;
        if (missing <= 0.5) continue;
        moved = true;
        const forward = fixed(b) ? 0 : fixed(a) ? 1 : 0.5;
        const backward = fixed(a) ? 0 : 1 - forward;
        const [right, up] = [(x / distance) * missing, (y / distance) * missing];
        b.goal = [b.goal[0] + right * forward, b.goal[1] + up * forward, b.goal[2]];
        a.goal = [a.goal[0] - right * backward, a.goal[1] - up * backward, a.goal[2]];
      }
    }
    if (!moved) return;
  }
}

export class Droplets {
  private readonly context: CanvasRenderingContext2D;
  /** Null if the system has no WebGL2. The drops are plain balls then. */
  private water: Water | null;
  private colors = readColors();
  private scene: Scene | null = null;
  /** What the scene shows, without the numbers of the entries. */
  private state = "";
  private nodes: Node[] = [];
  private shown: Shown[] = [];
  private hovered: Node | null = null;
  private chosen: ReadonlySet<number> = new Set();
  /** The chosen entry that the keys move from. */
  private selected: number | null = null;
  /** The entries that match the search. Null without a search. */
  private found: ReadonlySet<number> | null = null;
  private pointerInside = false;
  private zoomed = false;
  private changedAt = 0;
  /** When somebody last clicked a drop. */
  private pressedAt = -Infinity;
  private orbits: Orbit[] = [];
  private readonly names = new Map<string, string>();
  /** Where the pictures are, the oldest first. */
  private readonly places = new Map<HTMLCanvasElement, number>();
  private view: View = { target: [0, 0, 0], yaw: 0, pitch: PITCH, distance: 1500 };
  private goal: View = { ...this.view };
  private viewSpeed: { target: Vector; distance: number } = { target: [0, 0, 0], distance: 0 };
  private readonly still = matchMedia("(prefers-reduced-motion: reduce)");
  private lively = 0;
  /** How far the drops float now. It follows `life`, so waking up does not move them at once. */
  private breath = 0;
  private time = 0;
  /** How much the camera moves on its own. It stops under the pointer. */
  private sway = 0;
  private lastFrame = 0;
  private frame = 0;
  private drag: { x: number; y: number; moved: boolean } | null = null;
  private skip = false;
  /** A drop that the pointer drags, and the place where it belongs. */
  private carried: { node: Node; home: Vector } | null = null;
  /** A drop that flows into a folder until the folder is read again. */
  private sunk: { node: Node; home: Vector; into: Node } | null = null;
  /** The drops fill the shape of the picture. */
  private stretch = 1;
  private look: Look = "flow";
  /** How far the orbits are turned, and where they turn to. */
  private spin = 0;
  private spinGoal = 0;
  private spinTimer = 0;
  /** 1 when another folder opens, then it falls to 0. The drops hold together so long. */
  private melt = 0;

  constructor(
    water: HTMLCanvasElement,
    private readonly canvas: HTMLCanvasElement,
    private readonly actions: Actions,
  ) {
    this.context = canvas.getContext("2d")!;
    this.water = Water.create(water);
    water.hidden = this.water === null;
    this.look = this.findLook();
    // From here on, the plain canvas draws everything.
    water.addEventListener("webglcontextlost", () => {
      this.water = null;
      this.places.clear();
      for (const node of this.nodes) node.picture = 0;
      water.hidden = true;
      this.updateColors();
    });
    new ResizeObserver(() => this.resize()).observe(canvas);
    onRatioChange(() => this.wake());
    canvas.onpointerdown = (event) => {
      if (event.button !== 0) return;
      canvas.setPointerCapture(event.pointerId);
      this.drag = { x: event.clientX, y: event.clientY, moved: false };
      const node = this.nodeAt(event);
      if (node && !node.center && node.index !== null && !node.locked && !this.sunk && this.isSettled()) {
        this.carried = { node, home: [...node.goal] };
      }
    };
    canvas.onpointermove = (event) => this.pointerMove(event);
    canvas.onpointerup = (event) => {
      const clicked = this.drag !== null && !this.drag.moved;
      this.drag = null;
      if (clicked) {
        this.carried = null;
        this.press(this.nodeAt(event), modeOf(event));
      } else {
        const index = this.carried?.node.index ?? null;
        this.letGo(this.folderAt(event));
        if (index !== null) this.actions.drop(index, this.isOutside(event) ? { x: event.clientX, y: event.clientY } : null);
      }
    };
    const cancel = () => {
      if (!this.drag) return;
      this.drag = null;
      this.giveUp();
    };
    canvas.onpointercancel = canvas.onlostpointercapture = cancel;
    window.addEventListener("blur", cancel);
    canvas.onpointerenter = () => (this.pointerInside = true);
    canvas.onpointerleave = () => {
      this.pointerInside = false;
      this.hover(null);
    };
    canvas.ondblclick = (event) => {
      const node = this.nodeAt(event);
      if (!this.isSettled() || modeOf(event) !== "only") return;
      if (!node) {
        // Out of the drop that has everything inside.
        if (this.isOutOfShell(event)) this.actions.up();
      } else if (node.center) this.actions.up();
      else if (node.index !== null) this.actions.open(node.index);
    };
    canvas.oncontextmenu = (event) => {
      event.preventDefault();
      actions.menu(this.nodeAt(event)?.index ?? null, event.clientX, event.clientY);
    };
    canvas.onfocus = canvas.onblur = () => this.wake();
    canvas.onkeydown = (event) => this.key(event);
    canvas.addEventListener(
      "wheel",
      (event) => {
        event.preventDefault();
        // It would tear the dragged drop off the pointer.
        if (!this.carried) this.zoom(Math.exp(clamp(event.deltaY, -120, 120) * 0.0018));
      },
      { passive: false },
    );
  }

  /** Call this after the theme of the page has changed. */
  updateColors(): void {
    this.colors = readColors();
    const look = this.findLook();
    if (look !== this.look) {
      this.look = look;
      this.arrange();
    }
    this.wake();
  }

  /** The look of the page, or the first one if the system cannot draw it. */
  private findLook(): Look {
    const { look } = document.documentElement.dataset;
    return isLook(look) && look !== "flow" && this.water?.supports(look) ? look : "flow";
  }

  /** Gives all drops their places in the new look. */
  private arrange(): void {
    const { scene, chosen, selected, found } = this;
    if (!scene) return;
    this.show(scene, "jump");
    [this.chosen, this.selected, this.found] = [chosen, selected, found];
    this.turnToFront(0);
  }

  /** How many drops with names fit into the picture. */
  capacity(): number {
    const { clientWidth, clientHeight } = this.canvas;
    return clamp(Math.floor((clientWidth * clientHeight) / CELL), 12, 150);
  }

  /** The chosen entries, and the one of them that the keys move from. */
  select(chosen: ReadonlySet<number>, index: number | null): void {
    // The folder was only read again, so the water can stay calm.
    if (index === this.selected && chosen.size === this.chosen.size && [...chosen].every((one) => this.chosen.has(one))) return;
    this.chosen = chosen;
    this.wake();
    if (index === this.selected) return;
    this.selected = index;
    const node = this.nodes.find((candidate) => index !== null && candidate.index === index && candidate.growGoal > 0);
    if (node) node.wobble = Math.max(node.wobble, 0.05);
    this.turnToFront(this.drag || performance.now() - this.pressedAt < SPIN_DELAY ? SPIN_DELAY : 0);
  }

  /** Brings the chosen drop to the front of its orbit. */
  private turnToFront(delay: number): void {
    clearTimeout(this.spinTimer);
    if (this.look !== "orbit" || this.chosen.size !== 1) return;
    this.spinTimer = window.setTimeout(() => {
      const node = this.nodes.find(({ index, growGoal }) => index !== null && index === this.selected && growGoal > 0);
      if (!node || this.drag || this.carried || this.sunk) return;
      this.spinGoal = spinTo(node.seat, this.orbits, this.spin);
      if (this.still.matches) {
        this.spin = this.spinGoal;
        this.seatAll();
      }
      this.wake();
    }, delay);
  }

  /** Fades all entries except these. Null ends the search. */
  highlight(found: ReadonlySet<number> | null): void {
    if (found === null && this.found === null) return;
    this.found = found;
    this.wake();
  }

  /** Shows a picture inside a drop. */
  setPicture(index: number, picture: HTMLCanvasElement): void {
    const node = this.nodes.find((candidate) => candidate.index === index && candidate.growGoal > 0);
    if (!node || !this.water) return;
    let place = this.places.get(picture);
    const isShown = place !== undefined && node.picture === place;
    if (place === undefined) {
      place = this.places.size + 1;
      if (place > MAX_PICTURES) {
        const [oldest, free] = this.places.entries().next().value!;
        this.places.delete(oldest);
        place = free;
      }
      this.water.setPicture(place, picture);
    } else this.places.delete(picture);
    // Now it is the newest.
    this.places.set(picture, place);
    if (isShown) return;
    node.picture = place;
    this.wake();
  }

  /** Makes a drop move, because the pointer is over its row in the list. */
  touch(index: number): void {
    const node = this.nodes.find((candidate) => candidate.index === index && candidate.growGoal > 0);
    if (!node) return;
    node.ripple = Math.max(node.ripple, 0.6);
    node.wobble = Math.max(node.wobble, 0.06);
    this.wake();
  }

  /** The dragged drop returns to its place. */
  takeBack(): void {
    if (!this.sunk) return;
    this.sunk.node.goal = this.sunk.home;
    this.sunk = null;
    this.wake();
  }

  /** Ends a drag without a change. False if there is none. */
  stopDrag(): boolean {
    if (!this.carried || !this.drag?.moved) return false;
    this.drag = null;
    this.giveUp();
    return true;
  }

  private giveUp(): void {
    const index = this.carried?.node.index ?? null;
    this.letGo(null);
    if (index !== null) this.actions.drop(index, null);
  }

  private isOutside(event: MouseEvent): boolean {
    const { left, top, right, bottom } = this.canvas.getBoundingClientRect();
    return event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom;
  }

  /** The entry of the folder drop at this place of the window. It gets ready to take something. */
  aim(at: { clientX: number; clientY: number } | null): number | null {
    const node = at && this.nodeAt(at);
    const folder = node && node.kind === "folder" && !node.center && node.index !== null ? node : null;
    this.hover(folder);
    return folder?.index ?? null;
  }

  private letGo(into: Node | null): void {
    const { carried } = this;
    this.carried = null;
    this.hover(null);
    if (!carried) return;
    const { node, home } = carried;
    node.goal = home;
    this.wake();
    if (!into || into.index === null || node.index === null || node.growGoal === 0) return;
    this.sunk = { node, home, into };
    node.goal = [...into.goal];
    into.ripple = 1;
    into.wobble = Math.max(into.wobble, 0.08);
    // It swells for a moment, like after a gulp.
    into.growSpeed += 3.2;
    this.actions.put(node.index, into.index);
  }

  /** The folder below a dragged drop. */
  private folderAt(event: MouseEvent): Node | null {
    if (!this.carried) return null;
    const { index } = this.carried.node;
    const node = this.nodeAt(event, this.carried.node);
    return node && !node.center && node.index !== null && index !== null && this.actions.canTake(index, node.index) ? node : null;
  }

  /** Moves the dragged drop with the pointer. Its strand follows like rubber. */
  private carry(x: number, y: number): void {
    const { carried } = this;
    const shown = this.shown.find(({ node }) => node === carried?.node);
    if (!carried || !shown) return;
    const scale = this.canvas.clientHeight / shown.depth;
    const { yaw, pitch } = this.view;
    const [right, up] = [x / scale, -y / scale];
    const axes: Vector[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    axes.forEach((axis, number) => {
      // Turning back is the same as reading the turned axes the other way.
      const [across, high] = turn(axis, yaw, pitch);
      const step = across * right + high * up;
      carried.node.goal[number as 0 | 1 | 2] += step;
      carried.node.position[number as 0 | 1 | 2] += step;
    });
  }

  resetView(): void {
    this.zoomed = false;
    this.goal = { yaw: 0, pitch: PITCH, ...this.lookAt(this.nodes) };
    this.wake();
  }

  show(scene: Scene, way: Way): void {
    const { state } = this;
    this.state = JSON.stringify([scene.key, scene.label, scene.note, scene.items.map(({ index: _, ...item }) => item)]);
    if (way === "refresh" && state === this.state && !this.sunk) {
      // Something else in the folder changed, so the water can stay calm.
      const items = new Map(scene.items.map((item) => [`${scene.key}/${item.key}`, item]));
      const nodes = this.nodes.filter((node) => node.growGoal > 0 && !node.center);
      const selected = nodes.find((node) => node.index === this.selected && node.index !== null);
      const chosen = nodes.filter((node) => node.index !== null && this.chosen.has(node.index));
      for (const node of nodes) node.index = items.get(node.key)?.index ?? null;
      this.chosen = new Set(chosen.flatMap((node) => node.index ?? []));
      this.selected = selected?.index ?? null;
      this.scene = scene;
      return;
    }
    const old = new Map(this.nodes.filter((node) => node.growGoal > 0).map((node) => [node.key, node]));
    const oldCenter = this.nodes.find((node) => node.center && node.growGoal > 0);
    this.scene = scene;
    this.hover(null);
    this.shown = [];
    this.names.clear();
    this.selected = null;
    this.chosen = new Set();
    this.found = null;
    if (way !== "refresh") this.changedAt = performance.now();

    const { sunk } = this;
    if (this.carried) {
      this.drag = null;
      this.giveUp();
    }
    if (sunk) sunk.node.goal = sunk.home;
    this.sunk = null;

    const { clientWidth, clientHeight } = this.canvas;
    if (clientWidth > 0) this.stretch = clamp(Math.sqrt(clientWidth / clientHeight), 0.8, 1.3);
    const nodes = [this.create(scene.key, null, 0)];
    nodes.push(...scene.items.map((item, number) => this.create(`${scene.key}/${item.key}`, item, number)));
    const pinned = new Set<Node>();
    if (way === "refresh") {
      for (const node of nodes) {
        const same = old.get(node.key);
        if (!same || node.center || node.label !== same.label) continue;
        node.goal = [...same.goal];
        pinned.add(node);
      }
      // The new ones take free places, or they would lie on those that stay.
      const taken = [...pinned].map((node) => node.goal);
      let number = 0;
      for (const [position, node] of nodes.entries()) {
        if (node.center || pinned.has(node)) continue;
        const isFree = (goal: Vector) => taken.every((other) => Math.hypot(goal[0] - other[0], goal[1] - other[1]) > SPACING);
        node.goal = this.placeOf(position - 1, node.key);
        for (; !isFree(node.goal) && number < 2 * nodes.length; number += 1) node.goal = this.placeOf(number, node.key);
        taken.push(node.goal);
      }
    }
    const center = nodes[0]!;
    if (this.look === "flow" || this.look === "chrome") spread(nodes, pinned);
    else if (this.look === "inside") {
      spread(nodes.slice(1), pinned);
      center.radius = shellRadius(nodes.slice(1), this.stretch);
    } else {
      // Those that stay keep their seats.
      const taken = new Set<number>();
      for (const node of pinned) {
        node.seat = old.get(node.key)!.seat;
        taken.add(node.seat);
      }
      const others = nodes.filter((node) => !node.center && !pinned.has(node));
      const free = freeSeats(taken, others.length);
      others.forEach((node, number) => (node.seat = free[number]!));
      if (way !== "refresh") this.spin = this.spinGoal = 0;
      this.seatAll(nodes);
    }
    clearTimeout(this.spinTimer);
    if (way !== "refresh") this.melt = 1;

    // The old picture moves so that the shared drop is where it has to be.
    let shift: Vector = [0, 0, 0];
    let source: Node | undefined;
    if (way === "refresh") source = oldCenter;
    else if (way !== "jump" && "into" in way) {
      source = this.nodes.find((node) => node.index === way.into && node.growGoal > 0);
      if (source) shift = [-source.position[0], -source.position[1], -source.position[2]];
    } else if (way !== "jump") {
      const child = nodes.find((node) => node.key === way.outOf);
      if (child) shift = [...child.goal];
    }
    const outOf = typeof way === "object" && "outOf" in way;
    for (const node of this.nodes) for (const axis of [0, 1, 2] as const) node.position[axis] += shift[axis];
    const target = this.view.target.map((value, axis) => value + shift[axis]!) as Vector;

    /** The drops that go on, and what they are now. */
    const kept = new Map<Node, Node>();
    // What the old strands hang on now.
    let heir = oldCenter ?? null;
    for (const node of nodes) {
      const same = node === center && source ? source : old.get(node.key);
      if (same) {
        // The same drop goes on, with a new size and place.
        kept.set(same, node);
        if (same === oldCenter) heir = node;
        const { position, speed, wobble, ripple, phase, presence, glow } = same;
        const nameAlpha = node.center === same.center ? same.nameAlpha : 0;
        const picture = same.version === node.version ? same.picture : 0;
        const grown = (same.grown * same.radius) / node.radius;
        Object.assign(node, { position, speed, wobble, ripple, phase, presence, glow, nameAlpha, picture, grown, delay: 0 });
      } else if (outOf) {
        // The folder above appears around the drop that it contains.
        node.position = node.goal.map((value) => value * 0.8) as Vector;
      }
    }
    for (const node of nodes) node.root = node === center ? (heir === oldCenter ? heir : null) : center;
    for (const node of this.nodes) {
      if (kept.has(node)) continue;
      if (node.growGoal > 0) node.root = node.center ? null : heir;
      // One that left before still hangs on the same drop.
      else if (node.root) node.root = kept.get(node.root) ?? node.root;
      node.growGoal = 0;
      node.delay = 0;
      // Contents flow back into their folder. The camera dives past what is next to an opened one.
      const apart = typeof way === "object" && "into" in way ? 1.45 : 1;
      node.goal = outOf ? [...shift] : node === sunk?.node ? (sunk.into.goal.map((value, axis) => value + shift[axis]!) as Vector) : (node.position.map((value) => value * apart) as Vector);
    }
    this.nodes = [...this.nodes.filter((node) => !kept.has(node)), ...nodes];
    if (way !== "refresh") center.wobble = Math.max(center.wobble, 0.06);

    this.view = { ...this.view, target };
    if (way === "refresh") this.goal = { ...this.goal, ...(this.zoomed ? {} : this.lookAt(nodes)) };
    else this.resetView();
    if (this.still.matches) this.finish();
    this.wake();
  }

  /** Where a drop goes before the others push it. */
  private placeOf(number: number, key: string): Vector {
    return this.look === "inside" ? insideSeat(number, key, this.stretch) : place(number, key, this.stretch);
  }

  /** Puts the drops on their seats, for the looks that have some. */
  private seatAll(nodes = this.nodes.filter((node) => node.growGoal > 0)): void {
    const drops = nodes.filter((node) => !node.center);
    const total = Math.max(0, ...drops.map((node) => node.seat + 1));
    if (this.look === "orbit") this.orbits = orbits(total, this.stretch);
    for (const node of drops) {
      if (this.look === "orbit") node.goal = orbitSeat(node.seat, this.orbits, this.spin);
      else if (this.look === "plasma") node.goal = columnSeat(node.seat, total, this.stretch ** 2);
    }
  }

  private create(key: string, item: DropItem | null, number: number): Node {
    return {
      key,
      label: item ? item.label : (this.scene?.label ?? ""),
      kind: item?.kind ?? "folder",
      index: item?.index ?? null,
      center: item === null,
      hidden: item?.hidden ?? false,
      locked: item?.locked ?? true,
      version: item?.version ?? "",
      radius: item ? mix(26, item.kind === "folder" ? 44 : 40, item.size) : CENTER_RADIUS,
      seat: number,
      position: [0, 0, 0],
      speed: [0, 0, 0],
      goal: item ? this.placeOf(number, item.key) : [0, 0, 0],
      grown: 0,
      growSpeed: 0,
      growGoal: 1,
      delay: item ? 0.02 + Math.min(number * 0.004, 0.16) : 0,
      wobble: 0.1,
      ripple: 0,
      phase: noise(key) * 2 * Math.PI,
      picture: 0,
      scale: 1,
      presence: 1,
      glow: 0,
      root: null,
      named: false,
      nameAlpha: 0,
    };
  }

  /** Where the camera has to look to show all nodes in the middle. */
  private lookAt(all: Node[]): { target: Vector; distance: number } {
    const nodes = all.filter((node) => node.growGoal > 0);
    // Before the first folder is there, nothing has a middle.
    if (nodes.length === 0) return { target: this.goal.target, distance: this.goal.distance };
    const width = this.canvas.clientWidth || 1;
    const height = this.canvas.clientHeight || 1;
    const turned = this.bounds(nodes).map(({ goal, radius }) => ({ goal: turn(goal, 0, PITCH), radius }));
    let distance = 1000;
    let middle = [0, 0];
    // Near drops look larger, so the middle and the distance depend on each other.
    for (let round = 0; round < 5; round += 1) {
      middle = [0, 1].map((axis) => {
        const ends = turned.flatMap(({ goal, radius }) =>
          [-radius, radius].map((side) => ((goal[axis as 0 | 1] - middle[axis]! + side) * distance) / Math.max(NEAR_PLANE, goal[2] + distance)),
        );
        return middle[axis]! + (Math.min(...ends) + Math.max(...ends)) / 2;
      });
      const distances = turned.map(({ goal: [x, y, z], radius }) => {
        const across = (Math.abs(x - middle[0]!) + radius) / Math.max(20, width / 2 - EDGE);
        const up = (Math.abs(y - middle[1]!) + radius) / Math.max(20, height / 2 - RAISED - NAME_EDGE);
        return Math.max(across, up) * height - z;
      });
      distance = clamp(Math.max(620, ...distances), ...DISTANCE_LIMITS);
    }
    const axes: Vector[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    const target = axes.map((axis) => {
      const [across, up] = turn(axis, 0, PITCH);
      return across * middle[0]! + up * middle[1]!;
    }) as Vector;
    return { target, distance };
  }

  /** What the camera must show: the drops, or what they can move on. */
  private bounds(nodes: Node[]): { goal: Vector; radius: number }[] {
    const center = nodes.find((node) => node.center);
    const around = (point: (angle: number) => Vector, radius: number) => Array.from({ length: 12 }, (_, number) => ({ goal: point((number / 6) * Math.PI), radius }));
    const last = this.orbits.at(-1);
    if (this.look === "orbit" && last && nodes.length > 1) return around((angle) => onOrbit(last, angle), 44);
    if (this.look === "inside" && center) {
      return around((angle) => [Math.cos(angle) * center.radius * this.stretch, (Math.sin(angle) * center.radius) / this.stretch, 0], 4);
    }
    return nodes;
  }

  private finish(): void {
    this.nodes = this.nodes.filter((node) => node.growGoal > 0);
    for (const node of this.nodes) {
      node.position = [...node.goal];
      node.speed = [0, 0, 0];
      node.grown = 1;
      node.scale = this.scaleFor(node);
      node.presence = this.presenceFor(node);
      node.glow = this.glowFor(node);
      node.nameAlpha = 1;
      if (node.center) node.root = null;
      node.growSpeed = node.delay = node.wobble = node.ripple = 0;
    }
    this.melt = 0;
    this.view = { ...this.goal };
    this.viewSpeed = { target: [0, 0, 0], distance: 0 };
  }

  private press(node: Node | null, mode: SelectMode): void {
    if (!this.isSettled()) return;
    this.pressedAt = performance.now();
    if (node) {
      node.ripple = 1;
      node.wobble = Math.max(node.wobble, 0.07);
      this.wake();
    }
    if (node && !node.center && node.index === null) this.actions.showRest();
    else if (node?.index != null) this.actions.select(node.index, mode);
    // A click with Ctrl or Shift that misses keeps what is chosen.
    else if (mode === "only") this.actions.select(null);
  }

  zoom(factor: number): void {
    this.zoomed = true;
    this.goal.distance = clamp(this.goal.distance * factor, ...DISTANCE_LIMITS);
    this.wake();
  }

  private key(event: KeyboardEvent): void {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const ways: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const way = ways[event.key];
    if (way) this.step(...way);
    else if (event.key === "Enter" && this.selected !== null) {
      if (!event.repeat) this.actions.open(this.selected);
    } else return;
    event.preventDefault();
  }

  /** Selects the nearest drop in this direction. */
  private step(right: number, down: number): void {
    const from =
      this.shown.find(({ node }) => node.index !== null && node.index === this.selected) ??
      this.shown.find(({ node }) => node.center && node.growGoal > 0);
    if (!from) return;
    let best: { index: number; score: number } | null = null;
    for (const { node, x, y } of this.shown) {
      if (node.growGoal === 0 || node === from.node || node.index === null) continue;
      const along = (x - from.x) * right + (y - from.y) * down;
      const beside = Math.abs((x - from.x) * down) + Math.abs((y - from.y) * right);
      const score = along + 2 * beside;
      if (along > 2 && beside < 2 * along && (!best || score < best.score)) best = { index: node.index, score };
    }
    if (best) this.actions.select(best.index);
  }

  private pointerMove(event: PointerEvent): void {
    if (!this.drag) {
      this.hover(this.nodeAt(event));
      return;
    }
    // The button can be let go where nobody tells the page.
    if (!(event.buttons & 1)) {
      this.drag = null;
      return this.giveUp();
    }
    const x = event.clientX - this.drag.x;
    const y = event.clientY - this.drag.y;
    if (!this.drag.moved && Math.hypot(x, y) < 4) return;
    this.drag = { x: event.clientX, y: event.clientY, moved: true };
    if (this.carried) {
      this.carry(x, y);
      this.hover(this.folderAt(event));
      if (this.carried.node.index !== null) {
        this.actions.carry(this.carried.node.index, event.clientX, event.clientY, this.isOutside(event));
      }
      this.wake();
      return;
    }
    this.goal.yaw = clamp(this.goal.yaw - x * 0.004, -MAX_TURN, MAX_TURN);
    this.goal.pitch = clamp(this.goal.pitch + y * 0.004, -MAX_TURN, MAX_TURN);
    this.wake();
  }

  private hover(node: Node | null): void {
    if (node === this.hovered) return;
    this.hovered = node;
    if (node) {
      node.ripple = Math.max(node.ripple, 0.55);
      node.wobble = Math.max(node.wobble, 0.06);
    }
    this.canvas.classList.toggle("over", node !== null && !node.center);
    this.wake();
  }

  private nodeAt(event: { clientX: number; clientY: number }, except: Node | null = null): Node | null {
    const { left, top } = this.canvas.getBoundingClientRect();
    const x = event.clientX - left;
    const y = event.clientY - top;
    // During a drag, the pointer can be over the list.
    if (x < 0 || y < 0 || x > this.canvas.clientWidth || y > this.canvas.clientHeight) return null;
    // The nearest one is last.
    const hits = this.shown.filter(
      (item) => item.node !== except && !this.isShell(item.node) && item.node.growGoal > 0 && (item.node.center || item.node.grown > 0.6) && Math.hypot(item.x - x, item.y - y) < Math.max(10, item.radius + 2),
    );
    return hits.at(-1)?.node ?? null;
  }

  /** In one look the folder is a drop around all others, so it takes no clicks. */
  private isShell(node: Node): boolean {
    return node.center && this.look === "inside";
  }

  private isOutOfShell(event: MouseEvent): boolean {
    const shell = this.shown.find(({ node }) => this.isShell(node) && node.growGoal > 0);
    if (!shell) return false;
    const { left, top } = this.canvas.getBoundingClientRect();
    return Math.hypot((event.clientX - left - shell.x) / this.stretch, (event.clientY - top - shell.y) * this.stretch) > shell.radius + 6;
  }

  /** Starts the animation, or keeps it going. */
  private wake(): void {
    this.lively = LIVELY_TIME;
    if (this.frame === 0) {
      this.lastFrame = 0;
      this.frame = requestAnimationFrame((time) => this.tick(time));
    }
  }

  private tick(now: number): void {
    this.frame = 0;
    // Hidden, so wait until the size changes again.
    if (this.canvas.clientWidth === 0) return;
    const interval = this.lastFrame === 0 ? 16 : now - this.lastFrame;
    this.lastFrame = now;

    const elapsed = clamp(interval, 0, 50) / 1000;
    if (this.still.matches) {
      this.finish();
      this.lively = 0;
    } else {
      this.time += elapsed;
      this.lively -= elapsed;
      this.advance(elapsed);
    }
    // Slow floating looks the same with half of the pictures.
    this.skip = !this.skip && !this.isBusy();
    if (!this.skip) this.draw();
    if (this.lively > 0) this.frame = requestAnimationFrame((time) => this.tick(time));
  }

  /** Whether something moves fast enough to need every picture. */
  private isBusy(): boolean {
    if (this.still.matches || this.drag || this.melt > 0 || Math.abs(this.spinGoal - this.spin) > 0.001 || this.lively > LIVELY_TIME - 1 || this.lively <= 0.05) return true;
    return this.nodes.some((node) => node.ripple > 0.05 || node.delay > 0 || Math.abs(node.growSpeed) > 0.02);
  }

  private isSettled(): boolean {
    return performance.now() - this.changedAt > PRESS_DELAY;
  }

  private resize(): void {
    if (this.canvas.clientWidth === 0) return;
    if (!this.zoomed) this.goal = { ...this.goal, ...this.lookAt(this.nodes) };
    this.wake();
    this.actions.resized();
  }

  /** 1 while the water moves, and slowly to 0 when it calms down. */
  private get life(): number {
    return clamp(this.lively / CALM_TIME, 0, 1);
  }

  private advance(elapsed: number): void {
    this.melt = Math.max(0, this.melt - elapsed * 1.05);
    if (this.spin !== this.spinGoal && !this.carried && !this.sunk) {
      this.spin = mix(this.spin, this.spinGoal, 1 - Math.exp(-elapsed * 6));
      if (Math.abs(this.spinGoal - this.spin) < 0.0005) this.spin = this.spinGoal;
      this.seatAll();
    }
    const steps = 3;
    const time = elapsed / steps;
    for (const node of this.nodes) {
      node.wobble *= Math.exp(-elapsed * 1.5);
      node.ripple *= Math.exp(-elapsed * 1.7);
      node.scale = mix(node.scale, this.scaleFor(node), 1 - Math.exp(-elapsed / 0.07));
      node.presence = mix(node.presence, this.presenceFor(node), 1 - Math.exp(-elapsed / 0.09));
      node.glow = mix(node.glow, this.glowFor(node), 1 - Math.exp(-elapsed / 0.09));
      node.nameAlpha = mix(node.nameAlpha, Number(node.named), 1 - Math.exp(-elapsed / 0.08));
      if (node.root && node.root.growGoal === 0 && node.root.grown <= 0.02) node.root = null;
      if (node.delay > 0) {
        node.delay -= elapsed;
        continue;
      }
      for (let step = 0; step < steps; step += 1) {
        for (const axis of [0, 1, 2] as const) {
          node.speed[axis] += ((node.goal[axis] - node.position[axis]) * STIFFNESS - node.speed[axis] * DAMPING) * time;
          node.position[axis] += node.speed[axis] * time;
        }
        // A drop that goes away shrinks without growing back.
        const damping = node.growGoal === 0 ? 20 : DAMPING;
        node.growSpeed += ((node.growGoal - node.grown) * 100 - node.growSpeed * damping) * time;
        node.grown = Math.max(0, node.grown + node.growSpeed * time);
      }
    }
    this.nodes = this.nodes.filter((node) => node.growGoal > 0 || node.grown > 0.02);

    this.breath = mix(this.breath, this.life, 1 - Math.exp(-elapsed / 0.5));
    this.sway = mix(this.sway, this.pointerInside || this.drag ? 0 : this.life, 1 - Math.exp(-elapsed / 0.6));
    const part = 1 - Math.exp(-elapsed / 0.16);
    const { view, goal } = this;
    const { viewSpeed } = this;
    const pull = (from: number, to: number, speed: number) => speed + ((to - from) * CAMERA_PACE - 2 * speed) * CAMERA_PACE * time;
    const target = [...view.target] as Vector;
    let { distance } = view;
    for (let step = 0; step < steps; step += 1) {
      for (const axis of [0, 1, 2] as const) {
        viewSpeed.target[axis] = pull(target[axis], goal.target[axis], viewSpeed.target[axis]);
        target[axis] += viewSpeed.target[axis] * time;
      }
      viewSpeed.distance = pull(distance, goal.distance, viewSpeed.distance);
      distance += viewSpeed.distance * time;
    }
    this.view = { target, yaw: mix(view.yaw, goal.yaw, part), pitch: mix(view.pitch, goal.pitch, part), distance };
  }

  /** The camera with its slow movement. */
  private get angles(): [number, number] {
    const { time, sway, view } = this;
    return [view.yaw + Math.sin(time * 0.3) * 0.1 * sway, view.pitch + Math.sin(time * 0.23 + 1) * 0.05 * sway];
  }

  private project(node: Node, width: number, height: number): Shown | null {
    const { breath, time } = this;
    const { target, distance } = this.view;
    const [yaw, pitch] = this.angles;
    // Every drop floats a little on its own.
    const floating = node.center ? 1.5 : 3;
    const [x, y, z] = difference(node.position, target);
    const [across, up, away] = turn(
      [x + Math.sin(time * 0.7 + node.phase) * floating * breath, y + Math.cos(time * 0.9 + node.phase) * floating * breath, z],
      yaw,
      pitch,
    );
    const depth = away + distance;
    if (depth < NEAR_PLANE) return null;
    const scale = height / depth;
    const [right, rise] = turn(node.speed, yaw, pitch);
    const fast = node === this.carried?.node ? 0 : Math.hypot(right, rise);
    const longer = Math.min(0.13, fast / 5000) / Math.max(fast, 1);
    const far = clamp((depth - this.goal.distance) / 900, 0, 1);
    return {
      node,
      depth,
      x: width / 2 + across * scale,
      y: height / 2 - RAISED - up * scale,
      radius: Math.max(0.01, node.radius * node.grown * node.scale * scale),
      color: node.center ? this.colors.center : this.colors.drops[node.kind],
      alpha: mix(1, 0.72, far) * (node.hidden ? 0.5 : 1) * node.presence * clamp(node.growGoal > 0 ? node.grown * 1.6 : node.grown * 1.3 - 0.1, 0, 1) * clamp((depth - NEAR_PLANE) / 150, 0, 1),
      wobble: node.wobble + 0.016 * breath,
      phase: node.phase,
      ripple: node.ripple,
      blur: far * 0.35,
      picture: node.picture,
      pull: [0, 0],
      stretch: [right * longer, -rise * longer],
      glow: node.glow,
    };
  }

  private presenceFor(node: Node): number {
    const matches = !this.found || node.center || (node.index !== null && this.found.has(node.index));
    // What cannot take the dragged drop steps back.
    const waits = this.carried !== null && this.drag?.moved && node !== this.carried.node && node.kind !== "folder";
    return (matches ? 1 : 0.16) * (waits ? 0.4 : 1);
  }

  private glowFor(node: Node): number {
    if (node === this.hovered || node === this.carried?.node) return 1;
    // Many strong strands would hide the center.
    return this.isChosen(node) ? (this.chosen.size > MANY_CHOSEN ? 0.5 : 1) : 0;
  }

  private scaleFor(node: Node): number {
    // The target must stay visible below the dragged drop.
    if (node === this.carried?.node) return this.hovered ? 0.55 : 1.05;
    if (node === this.sunk?.node) return 0.3;
    if (node === this.hovered) return this.carried ? 1.28 : 1.1;
    return this.isChosen(node) ? 1.1 : 1;
  }

  private isChosen(node: Node): boolean {
    return node.index !== null && this.chosen.has(node.index);
  }

  private draw(): void {
    const { canvas, context, water } = this;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    // The dragged drop is above all others, and a sunk one shows through its folder.
    const layer = ({ node }: Shown) => (node === this.carried?.node ? 1 : this.isShell(node) ? -2 : node === this.sunk?.node ? -1 : 0);
    this.shown = this.nodes
      .flatMap((node) => this.project(node, width, height) ?? [])
      .sort((a, b) => layer(a) - layer(b) || b.depth - a.depth);
    const strands: ShownStrand[] = [];
    const places = new Map(this.shown.map((item) => [item.node, item]));
    const quiet = this.shown.length > MANY_STRANDS ? 0.4 : 0.62;
    for (const to of this.shown) {
      const from = to.node.root && places.get(to.node.root);
      if (!from) continue;
      const [x, y] = [from.x - to.x, from.y - to.y];
      const distance = Math.max(1, Math.hypot(x, y));
      // A long strand pulls less.
      const pull = to.node.center ? 0 : 0.27 * clamp(1.15 - (distance - from.radius) / (to.radius * 16), 0.5, 1) * clamp((distance - from.radius) / to.radius, 0, 1);
      to.pull = [(x / distance) * pull, (y / distance) * pull];
      strands.push({ from, to, alpha: to.alpha * from.alpha * mix(quiet, 1, to.node.glow), quiet: 1 - to.node.glow });
    }
    // Water pulls the dragged drop into the folder below it.
    const carried = this.shown.find(({ node }) => node === this.carried?.node);
    const into = carried && this.shown.find(({ node }) => node === this.hovered);
    if (carried && into) strands.push({ from: carried, to: into, alpha: 1, quiet: 0 });
    if (water) this.drawWater(water, strands, width, height, carried !== undefined && into !== undefined);

    const ratio = Math.min(devicePixelRatio, 2);
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    if (!water) this.drawPlain(strands);
    if (this.look === "orbit") this.drawOrbits(width, height);
    else if (this.look !== "flow") this.drawLinks(strands);
    this.drawIcons();
    this.drawLabels(width, height);
  }

  private drawWater(water: Water, strands: ShownStrand[], width: number, height: number, isOverFolder: boolean): void {
    const { colors, look } = this;
    // The water can reach behind the panels around the picture.
    const [from, to] = [(water.canvas.getBoundingClientRect()), this.canvas.getBoundingClientRect()];
    const origin = [to.left - from.left, to.top - from.top] as const;
    if (look === "flow") return water.draw(this.time % (20 * Math.PI), colors.backdrop, strands, this.shown, origin);
    const shell = this.shown.find(({ node }) => this.isShell(node) && node.growGoal > 0);
    // The skin of the last folder is gone at once.
    const drops = this.shown.filter(({ node }) => !this.isShell(node));
    const usual = drops.reduce((sum, { radius }) => sum + radius, 0) / Math.max(1, drops.length);
    // While a folder opens, and above a folder that takes it, water holds together.
    const reach = clamp(usual * 0.13, 1.5, 4.5) + usual * 0.42 * this.melt ** 2 + (isOverFolder ? 5 : 0);
    water.drawFluid(
      this.time % 3600,
      {
        look,
        origin,
        middle: [width / 2, height / 2],
        reach,
        shell: shell ? [shell.x, shell.y, shell.radius * this.stretch, shell.radius / this.stretch] : null,
        shellColor: colors.drops.audio,
      },
      drops,
    );
  }

  /** Leaves out the places of the drops, so that lines end at them. */
  private clipDrops(width: number, height: number): void {
    const { context } = this;
    context.beginPath();
    context.rect(0, 0, width, height);
    for (const { x, y, radius } of this.shown) {
      context.moveTo(x + radius, y);
      context.arc(x, y, radius, 0, 2 * Math.PI);
    }
    context.clip("evenodd");
  }

  private drawOrbits(width: number, height: number): void {
    const { context } = this;
    const center = this.nodes.find((node) => node.center && node.growGoal > 0);
    if (!center) return;
    const [yaw, pitch] = this.angles;
    const { target, distance } = this.view;
    context.save();
    this.clipDrops(width, height);
    context.lineWidth = 1;
    for (const orbit of this.orbits) {
      let last: [number, number] | null = null;
      for (let step = 0; step <= 72; step += 1) {
        const angle = (step / 36) * Math.PI;
        const [across, up, away] = turn(difference(onOrbit(orbit, angle), target), yaw, pitch);
        const depth = away + distance;
        if (depth < NEAR_PLANE) {
          last = null;
          continue;
        }
        const point: [number, number] = [width / 2 + (across * height) / depth, height / 2 - RAISED - (up * height) / depth];
        if (last) {
          // The near side is brighter.
          context.strokeStyle = css(this.colors.center, 1, (0.26 - 0.18 * Math.sin(angle)) * clamp(center.grown, 0, 1) * (1 - this.melt));
          context.beginPath();
          context.moveTo(...last);
          context.lineTo(...point);
          context.stroke();
        }
        last = point;
      }
    }
    context.restore();
  }

  /** Thin lines from the folder. In two looks only chosen drops have one. */
  private drawLinks(strands: ShownStrand[]): void {
    const { context, look } = this;
    const quiet = this.shown.length > MANY_STRANDS ? 0.16 : 0.3;
    for (const { from, to } of strands) {
      const isMain = from.node === this.carried?.node;
      const alpha = mix(look === "plasma" ? quiet : 0, 0.95, isMain ? 1 : to.glow) * Math.min(from.alpha, to.alpha) * (1 - this.melt);
      if (alpha < 0.02 || this.isShell(from.node) || to.node.growGoal === 0) continue;
      const [x, y] = [to.x - from.x, to.y - from.y];
      const distance = Math.max(1, Math.hypot(x, y));
      if (distance <= from.radius + to.radius) continue;
      const isCurve = look === "plasma" && !isMain && x > from.radius + to.radius;
      const a = isCurve ? [from.x + from.radius, from.y] : [from.x + (x / distance) * from.radius, from.y + (y / distance) * from.radius];
      const b = isCurve ? [to.x - to.radius, to.y] : [to.x - (x / distance) * to.radius, to.y - (y / distance) * to.radius];
      const middle = (a[0]! + b[0]!) / 2;
      const [c, d] = isCurve ? [[middle, a[1]!], [middle, b[1]!]] : [a, b];
      context.globalAlpha = alpha;
      context.lineWidth = mix(1.1, 2, to.glow);
      context.strokeStyle = look === "chrome" ? this.colors.accent : css(to.color, 1, 1);
      context.beginPath();
      context.moveTo(a[0]!, a[1]!);
      context.bezierCurveTo(c[0]!, c[1]!, d[0]!, d[1]!, b[0]!, b[1]!);
      context.stroke();
      if (!isCurve || this.still.matches) continue;
      // A spark runs to the drop.
      const part = (this.time * 0.32 + to.phase) % 1;
      const rest = 1 - part;
      const at = [0, 1].map((axis) => rest ** 3 * a[axis]! + 3 * rest * rest * part * c[axis]! + 3 * rest * part * part * d[axis]! + part ** 3 * b[axis]!);
      context.globalAlpha = Math.min(1, alpha * 3) * this.breath;
      context.fillStyle = css(to.color, 1.15, 1);
      context.beginPath();
      context.arc(at[0]!, at[1]!, mix(1.8, 3, to.glow), 0, 2 * Math.PI);
      context.fill();
    }
    context.globalAlpha = 1;
  }

  /** Without WebGL2. */
  private drawPlain(strands: ShownStrand[]): void {
    const { context } = this;
    context.lineWidth = 1.5;
    for (const { from, to, alpha } of strands) {
      context.strokeStyle = css(to.color, 1, alpha);
      context.beginPath();
      context.moveTo(from.x, from.y);
      context.lineTo(to.x, to.y);
      context.stroke();
    }
    for (const { x, y, radius, color, alpha } of this.shown) {
      const light = context.createRadialGradient(x - radius * 0.35, y - radius * 0.4, 0, x, y, radius);
      light.addColorStop(0, `rgb(255 255 255 / ${alpha})`);
      light.addColorStop(0.55, css(color, 1.25, alpha * 0.8));
      light.addColorStop(1, css(color, 0.8, alpha));
      context.fillStyle = light;
      context.beginPath();
      context.arc(x, y, radius, 0, 2 * Math.PI);
      context.fill();
    }
  }

  private drawIcons(): void {
    const { context, shown, colors } = this;
    context.lineWidth = 1.7;
    context.lineCap = context.lineJoin = "round";
    shown.forEach((item, position) => {
      const { node, x, y, radius } = item;
      if (this.isShell(node) || radius < 13 || (node.index === null && !node.center) || node.picture > 0) return;
      // A nearer drop covers it.
      if (shown.some((other, index) => index > position && Math.hypot(other.x - x, other.y - y) < other.radius)) return;
      const size = (radius * (node.center ? 0.62 : 0.85)) / 24;
      context.save();
      // The icon of a hidden entry must stay visible.
      context.globalAlpha = item.alpha * (node.hidden ? 1.5 : 0.85);
      context.translate(x - 12 * size, y - 12 * size);
      context.scale(size, size);
      const { color } = item;
      context.strokeStyle = colors.backdrop.dark ? css([color[0] * 0.35 + 0.65, color[1] * 0.35 + 0.65, color[2] * 0.35 + 0.65], 1, 1) : css(color, 0.34, 1);
      context.stroke(ICONS[node.kind]);
      context.restore();
    });
    context.textAlign = "center";
    context.textBaseline = "middle";
    for (const { node, x, y, radius, alpha } of shown) {
      if (node.center || node.index !== null || node.growGoal === 0) continue;
      context.globalAlpha = alpha;
      context.fillStyle = colors.text;
      context.font = `600 ${Math.round(clamp(radius * 0.6, 11, 18))}px system-ui, sans-serif`;
      context.lineWidth = 3;
      context.strokeStyle = css(colors.backdrop.center, 1, 0.6);
      context.strokeText(node.label, x, y);
      context.fillText(node.label, x, y);
    }
    context.globalAlpha = 1;
    context.strokeStyle = colors.accent;
    for (const { node, x, y, radius } of shown) {
      if (!this.isChosen(node) || node.growGoal === 0) continue;
      const main = node.index === this.selected;
      context.lineWidth = main && document.activeElement === this.canvas ? 3.5 : main ? 2.5 : 1.5;
      context.beginPath();
      context.arc(x, y, radius + (main ? 5 : 3), 0, 2 * Math.PI);
      context.stroke();
    }
  }

  /** Writes the most useful names first and leaves out those without space. */
  private drawLabels(width: number, height: number): void {
    const { context, colors } = this;
    const rank = ({ node, radius }: Shown) => {
      if (node === this.hovered || node === this.carried?.node || (node.index !== null && node.index === this.selected)) return 1e6;
      // A name that is there stays, or names would flicker while the water moves.
      return node.center ? 1e5 : node.named ? radius + 1000 : radius;
    };
    // While somebody searches, other names would only distract.
    const isFound = (node: Node) => !this.found || node.center || this.found.has(node.index ?? -1);
    // Names of drops on their way would only flicker.
    const isThere = ({ position, goal }: Node) => Math.hypot(goal[0] - position[0], goal[1] - position[1]) < 24;
    const named = ({ node, radius }: Shown) => node.growGoal > 0 && (node.center || node === this.carried?.node || (node !== this.sunk?.node && isThere(node))) && radius > 5 && (node.center || node.index !== null) && isFound(node) && (height >= LOW || rank({ node, radius } as Shown) >= 1e5);
    // Without its drop, a name at the edge of a zoomed picture would mean nothing.
    const isInside = ({ x, y, radius }: Shown) => x + radius > 0 && x - radius < width && y + radius > 0 && y - radius < height;
    const items = this.shown.filter((item) => isInside(item) && named(item)).sort((a, b) => rank(b) - rank(a));
    const taken: [number, number, number, number][] = [];
    const center = this.shown.find(({ node }) => node.center && node.growGoal > 0);
    for (const node of this.nodes) node.named = false;
    context.textAlign = "center";
    context.textBaseline = "top";
    for (const item of items.slice(0, MAX_LABELS)) {
      const { node, radius } = item;
      // The dragged drop names its target.
      if (this.carried && node === this.hovered) continue;
      const strong = rank(item) >= 1e5;
      const size = node.center ? 16 : strong ? 13 : Math.round(clamp(radius * 0.5, 12, 13));
      context.font = `${strong ? 600 : 500} ${size}px system-ui, sans-serif`;
      const others = node === this.carried?.node && this.isChosen(node) ? this.chosen.size - 1 : 0;
      const target = node === this.carried?.node && this.hovered ? ` → ${this.hovered.label}` : "";
      const label = others > 0 || target ? `${node.label}${others > 0 ? ` +${others}` : ""}${target}` : strong ? this.shorten(node.label, Math.max(128, 0.6 * width)) : this.shorten(node.label, clamp(Math.round((radius * 3) / 8) * 8, 88, 128));
      const half = context.measureText(label).width / 2 + 5;
      const x = clamp(item.x, half, Math.max(half, width - half));
      const low = this.isShell(node) ? radius / this.stretch : radius;
      const below = Math.min(item.y + low + (this.isChosen(node) ? 11 : 7), height - size - 4);
      const above = item.y - radius - size - (this.isChosen(node) ? 12 : 7);
      const fits = (y: number) =>
        y > 4 &&
        !taken.some((b) => x - half < b[2] && b[0] < x + half && y < b[3] && b[1] < y + size + 2) &&
        !items.some(
          (other) =>
            other !== item &&
            !this.isShell(other.node) &&
            Math.abs(other.x - x) < half - 3 + other.radius &&
            Math.abs(other.y - y - size / 2) < size / 2 + other.radius - 2,
        );
      // The strand would run through a name between the drop and its folder.
      const isUnder = this.look === "flow" && !node.center && center !== undefined && center.y > item.y && Math.abs(center.x - item.x) < 0.7 * (center.y - item.y);
      const best = isUnder && (strong ? above > 4 : fits(above)) ? above : below;
      const y = strong || best === above || fits(below) ? best : above;
      if (!strong && y === above && !fits(above) && !(this.isChosen(node) && this.chosen.size <= MANY_CHOSEN)) continue;
      node.named = true;
      const note = node.center && node === center?.node ? (this.scene?.note ?? "") : "";
      taken.push([x - half, y, x + half, y + size + (note ? 18 : 2)]);
      const chosen = this.isChosen(node) && (this.chosen.size <= MANY_CHOSEN || node.index === this.selected);
      // A faded plate would hide the name on it.
      context.globalAlpha = (strong ? 1 : chosen ? node.presence : clamp(item.alpha + 0.2, 0.66 * node.presence, 0.95)) * clamp(node.grown, 0, 1) * (this.still.matches ? 1 : node.nameAlpha);
      // An edge in the color of the background keeps names readable.
      if (chosen) {
        context.fillStyle = colors.accent;
        context.beginPath();
        context.roundRect(x - half, y - 3, half * 2, size + 6, 6);
        context.fill();
      } else {
        context.lineJoin = "round";
        context.lineWidth = 4;
        context.strokeStyle = css(colors.backdrop.center, 1, 0.9);
        context.strokeText(label, x, y);
      }
      context.fillStyle = chosen ? css(colors.backdrop.center, 1, 1) : colors.text;
      context.fillText(label, x, y);
      if (!note) continue;
      context.font = "500 12px system-ui, sans-serif";
      context.globalAlpha = 0.75 * clamp(node.grown, 0, 1) * (this.still.matches ? 1 : node.nameAlpha);
      context.strokeText(note, x, y + size + 4);
      context.fillText(note, x, y + size + 4);
    }
    context.globalAlpha = 1;
  }

  /** Keeps the end, because it often tells the type of the file. */
  private shorten(text: string, width: number): string {
    const { context } = this;
    const key = `${context.font}/${width}/${text}`;
    const known = this.names.get(key);
    if (known !== undefined) return known;
    const short = this.cut(text, width);
    this.names.set(key, short);
    return short;
  }

  private cut(text: string, width: number): string {
    const { context } = this;
    if (context.measureText(text).width <= width) return text;
    const letters = [...text];
    const last = Math.min(5, Math.floor(letters.length / 2));
    const end = last > 0 ? letters.slice(-last).join("") : "";
    let count = Math.min(letters.length - last, 40);
    const cut = () => `${letters.slice(0, count).join("")}…${end}`;
    while (count > 2 && context.measureText(cut()).width > width) count -= 1;
    return cut();
  }
}
