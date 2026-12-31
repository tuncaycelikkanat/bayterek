// Shows a folder as a drop of water with its contents around it. WebGL draws the
// water. A plain canvas on top has the names and the icons, and takes the input.

import { type Vector, clamp, difference, mix, noise, turn } from "./space.js";
import { type Backdrop, type Color, type Drop, type Strand, Water } from "./water.js";

export const KINDS = ["folder", "document", "image", "video", "audio", "code", "archive", "other"] as const;
export type DropKind = (typeof KINDS)[number] | "link";

export interface DropItem {
  /** Position in the listing. Null for the drop that stands for the rest. */
  index: number | null;
  /** Unique in its folder. */
  key: string;
  label: string;
  kind: DropKind;
  /** From 0 to 1. */
  size: number;
  hidden: boolean;
}

export interface Scene {
  /** Unique, like a path. */
  key: string;
  label: string;
  items: DropItem[];
}

/** How a new scene follows the old one. */
export type Way = { into: number } | { outOf: string } | "refresh";

interface Node {
  key: string;
  label: string;
  kind: DropKind;
  index: number | null;
  center: boolean;
  hidden: boolean;
  radius: number;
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
}

interface Shown extends Drop {
  node: Node;
  depth: number;
}

interface View {
  target: Vector;
  yaw: number;
  pitch: number;
  distance: number;
}

const CENTER_RADIUS = 66;
const FIRST_RING = 150;
const SPACING = 62;
/** The picture is wider than high. */
const STRETCH = [1.22, 0.86] as const;
/** The notes at the bottom of the page need more space than the path above. */
const RAISED = 14;
const NEAR_PLANE = 40;
const DISTANCE_LIMITS = [260, 4000] as const;
/** The camera looks down a little. */
const PITCH = 0.1;
const MAX_TURN = 0.95;
const MAX_LABELS = 90;
/** Without input the water calms down after this time, to save power. */
const LIVELY_TIME = 20;
const CALM_TIME = 3;
const STIFFNESS = 70;
const DAMPING = 11.5;

/** Outlines on a field of 24 by 24. */
const ICONS: Record<DropKind, Path2D> = {
  folder: new Path2D("M3.5 7.5a2 2 0 0 1 2-2h4l2.2 2.5h6.8a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"),
  document: new Path2D("M7 3.5h7l4 4v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2zM8.5 11.5h6M8.5 15.5h6"),
  image: new Path2D(
    "M5.5 5h13a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM4 16.5l4.5-4.5 3.5 3.5 2.5-2.5 5.5 5M16.5 9a1 1 0 1 1-2 0 1 1 0 1 1 2 0",
  ),
  video: new Path2D("M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 1 0 0-17zM10 8.5l5.5 3.5-5.5 3.5z"),
  audio: new Path2D("M9 17.5V6l10-2v11.5M9 17.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M19 15.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0"),
  code: new Path2D("M8.5 7.5L4 12l4.5 4.5M15.5 7.5L20 12l-4.5 4.5M13.5 5l-3 14"),
  archive: new Path2D("M4 4.5h16v4H4zM5.5 8.5h13v11h-13zM10 12h4"),
  link: new Path2D("M10 14a4 4 0 0 0 6 .4l2.5-2.5a4 4 0 0 0-5.7-5.7l-1.3 1.3M14 10a4 4 0 0 0-6-.4L5.5 12.1a4 4 0 0 0 5.7 5.7l1.3-1.3"),
  other: new Path2D("M7 3.5h7l4 4v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2z"),
};

interface Colors {
  drops: Record<DropKind, Color>;
  backdrop: Backdrop;
  text: string;
  halo: string;
}

function readColors(): Colors {
  const style = getComputedStyle(document.documentElement);
  const read = (name: string) => style.getPropertyValue(`--${name}`).trim();
  /** The style sheet writes these with six digits. */
  const color = (name: string): Color => {
    const number = parseInt(read(name).slice(1), 16);
    return [(number >> 16) / 255, ((number >> 8) & 255) / 255, (number & 255) / 255];
  };
  const drops = Object.fromEntries([...KINDS, "link" as const].map((kind) => [kind, color(`drop-${kind}`)]));
  return {
    drops: drops as Record<DropKind, Color>,
    backdrop: {
      center: color("bg-center"),
      edge: color("bg"),
      dark: document.documentElement.dataset.theme === "dark",
    },
    text: read("graph-text"),
    halo: read("graph-halo"),
  };
}

const css = (color: Color, factor: number, alpha: number) =>
  `rgb(${color.map((part) => Math.round(clamp(part * factor, 0, 1) * 255)).join(" ")} / ${alpha})`;

/** Like the seeds of a sunflower, on a bowl that opens away from the viewer. */
function place(number: number, key: string): Vector {
  const angle = number * Math.PI * (3 - Math.sqrt(5)) - 0.6;
  const distance = Math.sqrt(FIRST_RING * FIRST_RING + number * SPACING * SPACING);
  return [
    Math.cos(angle) * distance * STRETCH[0],
    Math.sin(angle) * distance * STRETCH[1],
    (distance * distance) / 2200 + (noise(key) - 0.5) * 110,
  ];
}

/** Pushes drops apart until none covers another one or its name. */
function spread(nodes: Node[]): void {
  for (let round = 0; round < 60; round += 1) {
    let moved = false;
    for (let first = 0; first < nodes.length; first += 1) {
      for (let second = first + 1; second < nodes.length; second += 1) {
        const a = nodes[first]!;
        const b = nodes[second]!;
        const x = b.goal[0] - a.goal[0];
        // Names are below the drops, so they need more space there.
        const y = (b.goal[1] - a.goal[1]) * 0.8;
        const distance = Math.hypot(x, y) || 1;
        const missing = a.radius + b.radius + (a.center ? 46 : 20) - distance;
        if (missing <= 0.5) continue;
        moved = true;
        // The center stays where it is.
        const part = a.center ? 1 : 0.5;
        const [right, up] = [(x / distance) * missing, (y / distance) * missing];
        b.goal = [b.goal[0] + right * part, b.goal[1] + up * part, b.goal[2]];
        if (!a.center) a.goal = [a.goal[0] - right * part, a.goal[1] - up * part, a.goal[2]];
      }
    }
    if (!moved) return;
  }
}

export class Droplets {
  private readonly context: CanvasRenderingContext2D;
  /** Null if the system has no WebGL2. The drops are plain balls then. */
  private readonly water: Water | null;
  private colors = readColors();
  private scene: Scene | null = null;
  private nodes: Node[] = [];
  private shown: Shown[] = [];
  private hovered: Node | null = null;
  private focused: Node | null = null;
  private view: View = { target: [0, 0, 0], yaw: 0, pitch: PITCH, distance: 1500 };
  private goal: View = { ...this.view };
  private readonly still = matchMedia("(prefers-reduced-motion: reduce)");
  private lively = 0;
  private time = 0;
  private lastFrame = 0;
  private frame = 0;
  private drag: { x: number; y: number; moved: boolean } | null = null;
  private readonly intervals: number[] = [];
  private work = 0;

  constructor(
    water: HTMLCanvasElement,
    private readonly canvas: HTMLCanvasElement,
    private readonly choose: (index: number | null) => void,
    private readonly leave: () => void,
  ) {
    this.context = canvas.getContext("2d")!;
    this.water = Water.create(water);
    water.hidden = this.water === null;
    // The browser may bring the context back, but then all pictures are gone.
    water.addEventListener("webglcontextlost", () => (water.hidden = true));
    new ResizeObserver(() => this.wake()).observe(canvas);
    canvas.onpointerdown = (event) => {
      if (event.button !== 0) return;
      canvas.setPointerCapture(event.pointerId);
      this.drag = { x: event.clientX, y: event.clientY, moved: false };
    };
    canvas.onpointermove = (event) => this.pointerMove(event);
    canvas.onpointerup = (event) => {
      const clicked = this.drag !== null && !this.drag.moved;
      this.drag = null;
      if (clicked) this.press(this.nodeAt(event));
    };
    canvas.onpointercancel = () => (this.drag = null);
    canvas.onpointerleave = () => this.hover(null);
    canvas.onblur = () => {
      this.focused = null;
      this.wake();
    };
    canvas.onkeydown = (event) => this.key(event);
    canvas.addEventListener(
      "wheel",
      (event) => {
        event.preventDefault();
        this.zoom(Math.exp(clamp(event.deltaY, -120, 120) * 0.0018));
      },
      { passive: false },
    );
  }

  /** Call this after the theme of the page has changed. */
  updateColors(): void {
    this.colors = readColors();
    this.wake();
  }

  /** Frames per second and milliseconds of work for one, of the last second. */
  speed(): { frames: number; work: number } | null {
    if (this.frame === 0 || this.intervals.length < 20) return null;
    const total = this.intervals.reduce((sum, interval) => sum + interval, 0);
    return { frames: (1000 * this.intervals.length) / total, work: this.work };
  }

  show(scene: Scene, way: Way): void {
    const old = new Map(this.nodes.filter((node) => node.growGoal > 0).map((node) => [node.key, node]));
    const oldCenter = this.nodes.find((node) => node.center && node.growGoal > 0);
    this.scene = scene;
    this.hovered = this.focused = null;

    const nodes = [this.create(scene.key, null, 0)];
    nodes.push(...scene.items.map((item, number) => this.create(`${scene.key}/${item.key}`, item, number)));
    spread(nodes);
    const center = nodes[0]!;

    // The old picture moves so that the shared drop is where it has to be.
    let shift: Vector = [0, 0, 0];
    let source: Node | undefined;
    if (way === "refresh") source = oldCenter;
    else if ("into" in way) {
      source = this.nodes.find((node) => node.index === way.into && node.growGoal > 0);
      if (source) shift = [-source.position[0], -source.position[1], -source.position[2]];
    } else {
      const child = nodes.find((node) => node.key === way.outOf);
      if (child) shift = [...child.goal];
    }
    const outOf = typeof way === "object" && "outOf" in way;
    for (const node of this.nodes) for (const axis of [0, 1, 2] as const) node.position[axis] += shift[axis];
    const target = this.view.target.map((value, axis) => value + shift[axis]!) as Vector;

    const kept = new Set<Node>();
    for (const node of nodes) {
      const same = node === center && source ? source : old.get(node.key);
      if (same) {
        // The same drop goes on, with a new size and place.
        kept.add(same);
        const { position, speed, wobble, ripple, phase } = same;
        const grown = (same.grown * same.radius) / node.radius;
        Object.assign(node, { position, speed, wobble, ripple, phase, grown, delay: 0 });
      } else if (outOf) {
        // The folder above appears around the drop that it contains.
        node.position = node.goal.map((value) => value * 0.8) as Vector;
      }
    }
    for (const node of this.nodes) {
      if (kept.has(node)) continue;
      node.growGoal = 0;
      node.delay = 0;
      // Contents flow back into their folder. Everything else stays and fades.
      node.goal = outOf ? [...shift] : [...node.position];
    }
    this.nodes = [...this.nodes.filter((node) => !kept.has(node)), ...nodes];
    center.wobble = Math.max(center.wobble, 0.09);

    this.view = { ...this.view, target };
    this.goal = { target: [0, 0, 0], yaw: 0, pitch: PITCH, distance: this.fit(nodes) };
    if (this.still.matches) this.finish();
    this.wake();
  }

  private create(key: string, item: DropItem | null, number: number): Node {
    return {
      key,
      label: item ? item.label : (this.scene?.label ?? ""),
      kind: item?.kind ?? "folder",
      index: item?.index ?? null,
      center: item === null,
      hidden: item?.hidden ?? false,
      radius: item ? mix(17, item.kind === "folder" ? 44 : 36, item.size) : CENTER_RADIUS,
      position: [0, 0, 0],
      speed: [0, 0, 0],
      goal: item ? place(number, item.key) : [0, 0, 0],
      grown: 0,
      growSpeed: 0,
      growGoal: 1,
      delay: item ? 0.05 + Math.min(number * 0.006, 0.45) : 0,
      wobble: 0.1,
      ripple: 0,
      phase: noise(key) * 2 * Math.PI,
    };
  }

  /** The distance from which all nodes are visible. */
  private fit(nodes: Node[]): number {
    const width = this.canvas.clientWidth || 1;
    const height = this.canvas.clientHeight || 1;
    const distances = nodes.map(({ goal, radius }) => {
      const [x, y, z] = turn(goal, 0, PITCH);
      const across = (Math.abs(x) + radius + 24) / (width / 2);
      const up = (Math.abs(y) + radius + 34) / (height / 2 - 40);
      return Math.max(across, up) * height * 1.05 - z;
    });
    return clamp(Math.max(620, ...distances), ...DISTANCE_LIMITS);
  }

  private finish(): void {
    this.nodes = this.nodes.filter((node) => node.growGoal > 0);
    for (const node of this.nodes) {
      node.position = [...node.goal];
      node.speed = [0, 0, 0];
      node.grown = 1;
      node.growSpeed = node.delay = node.wobble = node.ripple = 0;
    }
    this.view = { ...this.goal };
  }

  private press(node: Node | null): void {
    if (!node || node.growGoal === 0) return;
    node.ripple = 1;
    node.wobble = Math.max(node.wobble, 0.07);
    this.wake();
    if (!node.center) this.choose(node.index);
  }

  private zoom(factor: number): void {
    this.goal.distance = clamp(this.goal.distance * factor, ...DISTANCE_LIMITS);
    this.wake();
  }

  private key(event: KeyboardEvent): void {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const actions: Record<string, () => void> = {
      ArrowLeft: () => this.step(-1, 0),
      ArrowRight: () => this.step(1, 0),
      ArrowUp: () => this.step(0, -1),
      ArrowDown: () => this.step(0, 1),
      Enter: () => this.press(this.focused),
      Backspace: this.leave,
      "+": () => this.zoom(0.85),
      "=": () => this.zoom(0.85),
      "-": () => this.zoom(1 / 0.85),
    };
    const action = actions[event.key];
    if (!action) return;
    event.preventDefault();
    action();
  }

  /** Moves the focus to the nearest drop in this direction. */
  private step(right: number, down: number): void {
    const from = this.shown.find(({ node }) => node === (this.focused ?? this.nodes.find((other) => other.center)));
    if (!from) return;
    let best: { node: Node; score: number } | null = null;
    for (const { node, x, y } of this.shown) {
      if (node.growGoal === 0 || node === from.node) continue;
      const along = (x - from.x) * right + (y - from.y) * down;
      const beside = Math.abs((x - from.x) * down) + Math.abs((y - from.y) * right);
      const score = along + 2 * beside;
      if (along > 2 && beside < 2 * along && (!best || score < best.score)) best = { node, score };
    }
    if (!best) return;
    this.focused = best.node;
    this.focused.wobble = Math.max(this.focused.wobble, 0.05);
    this.wake();
  }

  private pointerMove(event: PointerEvent): void {
    if (!this.drag) {
      this.hover(this.nodeAt(event));
      return;
    }
    const x = event.clientX - this.drag.x;
    const y = event.clientY - this.drag.y;
    if (!this.drag.moved && Math.hypot(x, y) < 4) return;
    this.drag = { x: event.clientX, y: event.clientY, moved: true };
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

  private nodeAt(event: PointerEvent): Node | null {
    const { left, top } = this.canvas.getBoundingClientRect();
    const x = event.clientX - left;
    const y = event.clientY - top;
    // The nearest one is last.
    const hits = this.shown.filter(
      (item) => item.node.growGoal > 0 && Math.hypot(item.x - x, item.y - y) < Math.max(10, item.radius + 2),
    );
    return hits.at(-1)?.node ?? null;
  }

  /** Starts the animation, or keeps it going. */
  private wake(): void {
    this.lively = LIVELY_TIME;
    if (this.frame === 0) {
      this.lastFrame = 0;
      this.intervals.length = 0;
      this.frame = requestAnimationFrame((time) => this.tick(time));
    }
  }

  private tick(now: number): void {
    this.frame = 0;
    // Hidden, so wait until the size changes again.
    if (this.canvas.clientWidth === 0) return;
    const interval = this.lastFrame === 0 ? 16 : now - this.lastFrame;
    if (this.lastFrame !== 0) this.intervals.push(interval);
    if (this.intervals.length > 60) this.intervals.shift();
    this.lastFrame = now;

    const start = performance.now();
    const elapsed = clamp(interval, 0, 50) / 1000;
    if (this.still.matches) {
      this.finish();
      this.lively = 0;
    } else {
      this.time += elapsed;
      this.lively -= elapsed;
      this.advance(elapsed);
    }
    this.draw();
    this.work = mix(this.work, performance.now() - start, 0.1);
    if (this.lively > 0) this.frame = requestAnimationFrame((time) => this.tick(time));
  }

  /** 1 while the water moves, and slowly to 0 when it calms down. */
  private get life(): number {
    return clamp(this.lively / CALM_TIME, 0, 1);
  }

  private advance(elapsed: number): void {
    const steps = 3;
    const time = elapsed / steps;
    for (const node of this.nodes) {
      node.wobble *= Math.exp(-elapsed * 1.5);
      node.ripple *= Math.exp(-elapsed * 1.7);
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

    const part = 1 - Math.exp(-elapsed / 0.2);
    const { view, goal } = this;
    this.view = {
      target: view.target.map((value, axis) => mix(value, goal.target[axis]!, part)) as Vector,
      yaw: mix(view.yaw, goal.yaw, part),
      pitch: mix(view.pitch, goal.pitch, part),
      distance: mix(view.distance, goal.distance, part),
    };
  }

  private project(node: Node, width: number, height: number): Shown | null {
    const { life, time } = this;
    const { target, distance } = this.view;
    const yaw = this.view.yaw + Math.sin(time * 0.3) * 0.13 * life;
    const pitch = this.view.pitch + Math.sin(time * 0.23 + 1) * 0.06 * life;
    // Every drop floats a little on its own.
    const floating = node.center ? 2 : 5;
    const [x, y, z] = difference(node.position, target);
    const [across, up, away] = turn(
      [x + Math.sin(time * 0.7 + node.phase) * floating * life, y + Math.cos(time * 0.9 + node.phase) * floating * life, z],
      yaw,
      pitch,
    );
    const depth = away + distance;
    if (depth < NEAR_PLANE) return null;
    const scale = height / depth;
    const large = node === this.hovered || node === this.focused ? 1.12 : 1;
    const far = clamp((depth - this.goal.distance) / 900, 0, 1);
    return {
      node,
      depth,
      x: width / 2 + across * scale,
      y: height / 2 - RAISED - up * scale,
      radius: Math.max(0.01, node.radius * node.grown * large * scale),
      color: this.colors.drops[node.kind],
      alpha: mix(1, 0.72, far) * (node.hidden ? 0.5 : 1) * clamp(node.grown * 1.6, 0, 1) * clamp((depth - NEAR_PLANE) / 150, 0, 1),
      wobble: node.wobble + 0.016 * life,
      phase: node.phase,
      ripple: node.ripple,
      blur: far * 0.35,
    };
  }

  private draw(): void {
    const { canvas, context, water, colors } = this;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    this.shown = this.nodes
      .flatMap((node) => this.project(node, width, height) ?? [])
      .sort((a, b) => b.depth - a.depth);
    const center = this.shown.find(({ node }) => node.center && node.growGoal > 0);
    const strands: Strand[] = [];
    for (const to of this.shown) {
      if (!center || to === center || to.node.growGoal === 0) continue;
      const strong = to.node === this.hovered || to.node === this.focused;
      strands.push({ from: center, to, alpha: to.alpha * (strong ? 0.95 : 0.4) });
    }
    water?.draw(this.time, colors.backdrop, strands, this.shown);

    const ratio = Math.min(devicePixelRatio, 2);
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    if (!water) this.drawPlain(strands);
    this.drawIcons();
    this.drawLabels(width, height);
  }

  /** Without WebGL2. */
  private drawPlain(strands: Strand[]): void {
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
      if (radius < 11) return;
      // A nearer drop covers it.
      if (shown.some((other, index) => index > position && Math.hypot(other.x - x, other.y - y) < other.radius)) return;
      const size = (radius * (node.center ? 0.62 : 0.85)) / 24;
      context.save();
      context.globalAlpha = item.alpha * 0.85;
      context.translate(x - 12 * size, y - 12 * size);
      context.scale(size, size);
      context.strokeStyle = css(item.color, colors.backdrop.dark ? 2.2 : 0.42, 1);
      context.stroke(ICONS[node.kind]);
      context.restore();
    });
    const { focused } = this;
    const focus = focused && shown.find(({ node }) => node === focused);
    if (!focus) return;
    context.strokeStyle = colors.text;
    context.lineWidth = 2;
    context.beginPath();
    context.arc(focus.x, focus.y, focus.radius + 6, 0, 2 * Math.PI);
    context.stroke();
  }

  /** Writes the most useful names first and leaves out those without space. */
  private drawLabels(width: number, height: number): void {
    const { context, colors } = this;
    const rank = ({ node, radius }: Shown) =>
      node === this.hovered || node === this.focused ? 1e6 : node.center ? 1e5 : radius;
    const items = this.shown.filter((item) => item.node.growGoal > 0 && item.radius > 5).sort((a, b) => rank(b) - rank(a));
    const taken: [number, number, number, number][] = [];
    context.textAlign = "center";
    context.textBaseline = "top";
    context.lineJoin = "round";
    context.lineWidth = 4;
    for (const item of items.slice(0, MAX_LABELS)) {
      const { node, radius } = item;
      const strong = rank(item) >= 1e5;
      const size = node.center ? 16 : strong ? 14 : clamp(radius * 0.5, 11, 13);
      context.font = `${strong ? 600 : 500} ${size}px system-ui, sans-serif`;
      const label = strong ? node.label : this.shorten(node.label, Math.max(84, radius * 3.2));
      const half = context.measureText(label).width / 2 + 3;
      const x = clamp(item.x, half, Math.max(half, width - half));
      const y = Math.min(item.y + radius + 5, height - size - 3);
      const free = !taken.some((b) => x - half < b[2] && b[0] < x + half && y < b[3] && b[1] < y + size + 2);
      if (!free && !strong) continue;
      taken.push([x - half, y, x + half, y + size + 2]);
      context.globalAlpha = strong ? 1 : clamp(item.alpha + 0.2, 0, 0.95) * clamp(node.grown, 0, 1);
      // An edge in the color of the background keeps names readable.
      context.strokeStyle = colors.halo;
      context.strokeText(label, x, y);
      context.fillStyle = colors.text;
      context.fillText(label, x, y);
    }
    context.globalAlpha = 1;
  }

  /** Keeps the end, because it often tells the type of the file. */
  private shorten(text: string, width: number): string {
    const { context } = this;
    if (context.measureText(text).width <= width) return text;
    const letters = [...text];
    const end = letters.slice(-5).join("");
    let count = Math.min(letters.length - 5, 40);
    const cut = () => `${letters.slice(0, count).join("")}…${end}`;
    while (count > 2 && context.measureText(cut()).width > width) count -= 1;
    return cut();
  }
}
