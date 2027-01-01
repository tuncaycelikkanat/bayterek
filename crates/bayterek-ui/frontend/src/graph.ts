// Draws the home directory, the scanned places and their folders in 3D. It uses
// a plain canvas: a few hundred points need no library and no WebGL.

import { onRatioChange } from "./dom.js";
import { type Vector, clamp, difference, mix, move, noise, turn } from "./space.js";

export type Kind = "installed" | "known" | "unknown" | "leftover";

export interface GraphFolder {
  name: string;
  place: string;
  group: string;
  kind: Kind;
}

/** Home and the places have their own color. */
type Tone = Kind | "hub";

interface GraphNode {
  label: string;
  tone: Tone;
  radius: number;
  position: Vector;
  parent: GraphNode | null;
  /** Position in the folders, null for the home directory and the places. */
  index: number | null;
  group: string | null;
}

interface Projected {
  node: GraphNode;
  x: number;
  y: number;
  depth: number;
  scale: number;
  alpha: number;
}

interface Camera {
  target: Vector;
  yaw: number;
  pitch: number;
  distance: number;
  /** How much the selection fades the rest, from 0 to 1. */
  focus: number;
}

type Colors = Record<Tone | "strong" | "text" | "halo" | "plate" | "plateText", string>;

/** The colors are in style.css, where the legend uses them too. */
function readColors(): Colors {
  const style = getComputedStyle(document.documentElement);
  const read = (name: string) => style.getPropertyValue(`--graph-${name}`).trim();
  return {
    installed: read("installed"),
    known: read("known"),
    unknown: read("unknown"),
    leftover: read("leftover"),
    hub: read("hub"),
    strong: read("strong"),
    text: read("text"),
    halo: read("halo"),
    plate: style.getPropertyValue("--accent").trim(),
    plateText: style.getPropertyValue("--accent-text").trim(),
  };
}

const HOME = "~";

const PLACE_DISTANCE = 400;
const WORLD_RADIUS = 640;
const OVERVIEW: Omit<Camera, "yaw"> = { target: [0, 0, 0], pitch: 0.28, distance: 1000, focus: 0 };
const CLOSE_DISTANCE = 430;
/** Farther away, the selected folder would be too small. */
const RELATED_DISTANCE = 1000;
/** Related folders are at least this far from the camera. */
const RELATED_DEPTH = 220;
const DISTANCE_LIMITS = [120, 2600] as const;
const MAX_PITCH = 1.4;
/** World distance at which folders beside the selected one are faded. */
const FOCUS_RADIUS = 210;
const NEAR_PLANE = 30;
const MAX_LABELS = 34;
/** The overview turns slowly for a while, then it rests to save power. */
const TURN_TIME = 25_000;
const TURN_SPEED = 0.00012;

const zoomOf = (width: number, height: number) => Math.min(height, width * 0.85);

/** Spreads `count` points evenly over a sphere. */
function direction(index: number, count: number): Vector {
  const y = 1 - (2 * index + 1) / count;
  const ring = Math.sqrt(1 - y * y);
  const angle = index * Math.PI * (3 - Math.sqrt(5));
  return [Math.cos(angle) * ring, y, Math.sin(angle) * ring];
}

/**
 * Positions depend only on the folders and the shape of the picture, so they are
 * the same each time. In a high picture, the places are farther above each other.
 */
function layout(folders: GraphFolder[], rise: number): GraphNode[] {
  const home: GraphNode = {
    label: HOME,
    tone: "hub",
    radius: 24,
    position: [0, 0, 0],
    parent: null,
    index: null,
    group: null,
  };
  const nodes = [home];
  const places = [...new Set(folders.map((folder) => folder.place))].sort();
  places.forEach((place, number) => {
    const [across, up, away] = direction(number, places.length);
    const hub: GraphNode = {
      ...home,
      label: place,
      radius: 15,
      position: move(home.position, [across, up * rise, away], PLACE_DISTANCE),
      parent: home,
    };
    nodes.push(hub);
    const members = folders
      .map((folder, index) => ({ folder, index }))
      .filter(({ folder }) => folder.place === place)
      .sort((a, b) => noise(a.folder.name) - noise(b.folder.name));
    const size = 50 + 15 * Math.sqrt(members.length);
    members.forEach(({ folder, index }, position) => {
      const distance = size * (0.72 + 0.5 * noise(`${folder.name}/${place}`));
      nodes.push({
        label: folder.name,
        tone: folder.kind,
        radius: folder.kind === "leftover" ? 13 : 9,
        position: move(hub.position, direction(position, members.length), distance),
        parent: hub,
        index,
        group: folder.group,
      });
    });
  });
  return nodes;
}

const sprites = new Map<string, HTMLCanvasElement>();

/** A drop like those of the file browser. `blur` from 0 to 3 makes its edge soft. */
function sprite(color: string, blur: number): HTMLCanvasElement {
  const key = `${color}${blur}`;
  const known = sprites.get(key);
  if (known) return known;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const context = canvas.getContext("2d")!;
  const paint = (fill: CanvasGradient, ...stops: [number, string][]) => {
    for (const [at, tone] of stops) fill.addColorStop(at, tone);
    context.fillStyle = fill;
    context.fillRect(0, 0, 128, 128);
  };
  const edge = 0.97 - blur * 0.22;
  paint(context.createRadialGradient(64, 64, 0, 64, 64, 64), [0, color], [edge, color], [1, `${color}00`]);
  // Light and shade only where the drop already is.
  context.globalCompositeOperation = "source-atop";
  // The light enters at the top left and gathers on the other side.
  paint(context.createRadialGradient(80, 88, 4, 64, 64, 66), [0, "rgb(255 255 255 / 0.5)"], [0.5, "rgb(255 255 255 / 0.2)"], [0.8, "rgb(0 30 50 / 0.06)"], [1, "rgb(0 30 50 / 0.34)"]);
  const spot = (x: number, y: number, width: number, height: number, strength: number) => {
    context.fillStyle = `rgb(255 255 255 / ${strength})`;
    context.beginPath();
    context.ellipse(x, y, width, height, -0.6, 0, 2 * Math.PI);
    context.fill();
  };
  spot(41, 32, 13, 8, 0.85);
  spot(88, 100, 6, 3, 0.5);
  sprites.set(key, canvas);
  return canvas;
}

export class Graph {
  private readonly context: CanvasRenderingContext2D;
  private nodes: GraphNode[] = [];
  private projected: Projected[] = [];
  private colors = readColors();
  private selected: GraphNode | null = null;
  /** The folders that match the search. Null without a search. */
  private found: ReadonlySet<number> | null = null;
  private hovered: GraphNode | null = null;
  private camera: Camera = { ...OVERVIEW, yaw: 0.5 };
  private goal: Camera = { ...this.camera };
  private readonly still = matchMedia("(prefers-reduced-motion: reduce)");
  private turnUntil = 0;
  private frame = 0;
  private lastTime = 0;
  private drag: { x: number; y: number; moved: boolean } | null = null;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly choose: (index: number | null) => void,
  ) {
    this.context = canvas.getContext("2d")!;
    new ResizeObserver(() => this.request()).observe(canvas);
    onRatioChange(() => this.request());
    canvas.onpointerdown = (event) => {
      if (event.button !== 0) return;
      canvas.setPointerCapture(event.pointerId);
      this.drag = { x: event.clientX, y: event.clientY, moved: false };
      this.turnUntil = 0;
    };
    canvas.onpointermove = (event) => this.pointerMove(event);
    canvas.onpointerup = (event) => {
      const clicked = this.drag !== null && !this.drag.moved;
      this.drag = null;
      if (clicked) this.click(event);
    };
    canvas.onpointercancel = () => (this.drag = null);
    canvas.onpointerleave = () => this.hover(null);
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
    this.request();
  }

  setFolders(folders: GraphFolder[]): void {
    const { clientWidth, clientHeight } = this.canvas;
    this.nodes = layout(folders, clientWidth > 0 ? clamp(clientHeight / clientWidth, 1, 1.5) : 1);
    this.selected = this.hovered = null;
    this.projected = [];
    this.goal = { ...OVERVIEW, yaw: this.camera.yaw };
    this.turnUntil = performance.now() + TURN_TIME;
    this.request();
  }

  /** Fades all folders except these. Null ends the search. */
  highlight(found: ReadonlySet<number> | null): void {
    this.found = found;
    this.request();
  }

  /** Centers a folder and fades what is far from it. Null shows everything. */
  select(index: number | null): void {
    const node = this.nodes.find((candidate) => index !== null && candidate.index === index) ?? null;
    if (node === this.selected) return;
    this.selected = node;
    this.turnUntil = 0;
    if (node) this.goal = this.viewOf(node);
    else this.showAll();
    this.request();
  }

  private showAll(): void {
    this.goal = { ...OVERVIEW, yaw: this.camera.yaw };
    this.request();
  }

  /**
   * Finds a good direction to look at a folder from: the folders of the same
   * program fit in the picture, and nothing hides the folder or its place.
   */
  private viewOf(node: GraphNode): Camera {
    const width = this.canvas.clientWidth || 1;
    const height = this.canvas.clientHeight || 1;
    const zoom = zoomOf(width, height);
    const others = this.nodes
      .filter((other) => other !== node)
      .map((other) => ({ offset: difference(other.position, node.position), related: this.isRelated(other), node: other }));
    let best = { score: Infinity, yaw: 0, pitch: 0, distance: CLOSE_DISTANCE };
    for (const pitch of [0.15, 0.4, -0.15, 0.7, -0.45]) {
      for (let step = 0; step < 36; step += 1) {
        const yaw = (step * Math.PI) / 18;
        let distance = CLOSE_DISTANCE;
        let hidden = 0;
        for (const { offset, related, node: other } of others) {
          const [across, up, away] = turn(offset, yaw, pitch);
          if (related) {
            const depth = Math.max(Math.abs(across) / (width * 0.4), Math.abs(up) / (height * 0.38)) * zoom;
            distance = Math.max(distance, Math.max(depth, RELATED_DEPTH) - away);
          }
          const beside = Math.hypot(across, up);
          if (other === node.parent && beside < 45) hidden += 4;
          // Farther folders come closer to the middle of the picture.
          else if (related && (beside / Math.max(away + CLOSE_DISTANCE, RELATED_DEPTH)) * zoom < 60) hidden += 4;
          else if (away < 0 && beside < other.radius + 14) hidden += 1;
        }
        const score = distance + 70 * hidden + 60 * Math.abs(pitch);
        if (score < best.score) best = { score, yaw, pitch, distance };
      }
    }
    return {
      target: node.position,
      // The shortest way round.
      yaw: best.yaw + 2 * Math.PI * Math.round((this.camera.yaw - best.yaw) / (2 * Math.PI)),
      pitch: best.pitch,
      distance: Math.min(best.distance, RELATED_DISTANCE),
      focus: 1,
    };
  }

  private turnBy(yaw: number, pitch: number): void {
    this.turnUntil = 0;
    this.goal.yaw += yaw;
    this.goal.pitch = clamp(this.goal.pitch + pitch, -MAX_PITCH, MAX_PITCH);
    this.request();
  }

  private zoom(factor: number): void {
    this.turnUntil = 0;
    this.goal.distance = clamp(this.goal.distance * factor, ...DISTANCE_LIMITS);
    this.request();
  }

  private key(event: KeyboardEvent): void {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const actions: Record<string, () => void> = {
      ArrowLeft: () => this.turnBy(-0.15, 0),
      ArrowRight: () => this.turnBy(0.15, 0),
      ArrowUp: () => this.turnBy(0, 0.12),
      ArrowDown: () => this.turnBy(0, -0.12),
      "+": () => this.zoom(0.85),
      "=": () => this.zoom(0.85),
      "-": () => this.zoom(1 / 0.85),
    };
    const action = actions[event.key];
    if (!action) return;
    event.preventDefault();
    action();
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
    this.turnBy(-x * 0.006, -y * 0.006);
  }

  private hover(node: GraphNode | null): void {
    if (node === this.hovered) return;
    this.hovered = node;
    this.canvas.classList.toggle("over", node !== null && node.index !== null);
    this.request();
  }

  private click(event: PointerEvent): void {
    const node = this.nodeAt(event);
    // A place is not a folder that can be chosen, so nothing happens there.
    if (node && node.index === null && node.parent) return;
    if (node?.index == null && !this.selected) this.showAll();
    this.choose(node?.index ?? null);
  }

  private nodeAt(event: PointerEvent): GraphNode | null {
    const { left, top } = this.canvas.getBoundingClientRect();
    const x = event.clientX - left;
    const y = event.clientY - top;
    const hits = this.projected.filter(
      (item) =>
        // What is almost invisible counts as empty space.
        item.alpha > 0.12 &&
        Math.hypot(item.x - x, item.y - y) < Math.max(9, item.node.radius * item.scale + 3),
    );
    // The nearest one is last.
    return hits.at(-1)?.node ?? null;
  }

  private request(): void {
    if (this.frame === 0) this.frame = requestAnimationFrame((time) => this.tick(time));
  }

  private tick(time: number): void {
    this.frame = 0;
    // Hidden, so wait until the size changes again.
    if (this.canvas.clientWidth === 0) {
      this.lastTime = 0;
      return;
    }
    const elapsed = this.lastTime === 0 ? 16 : clamp(time - this.lastTime, 0, 50);
    const turning = time < this.turnUntil && !this.still.matches;
    if (turning) this.goal.yaw += elapsed * TURN_SPEED;
    const moving = this.approach(this.still.matches ? 1 : 1 - Math.exp(-elapsed / 170));
    this.draw();
    this.lastTime = moving || turning ? time : 0;
    if (moving || turning) this.request();
  }

  /** Moves the camera a part of the way. Returns false when it has arrived. */
  private approach(part: number): boolean {
    const { camera, goal } = this;
    const rest = Math.max(
      Math.hypot(...difference(goal.target, camera.target)) / 400,
      Math.abs(goal.distance - camera.distance) / 400,
      Math.abs(goal.yaw - camera.yaw),
      Math.abs(goal.pitch - camera.pitch),
      Math.abs(goal.focus - camera.focus),
    );
    if (rest < 0.0008) {
      this.camera = { ...goal };
      return false;
    }
    this.camera = {
      target: move(camera.target, difference(goal.target, camera.target), part),
      yaw: mix(camera.yaw, goal.yaw, part),
      pitch: mix(camera.pitch, goal.pitch, part),
      distance: mix(camera.distance, goal.distance, part),
      focus: mix(camera.focus, goal.focus, part),
    };
    return true;
  }

  private project(position: Vector, width: number, height: number): Omit<Projected, "node" | "alpha"> {
    const { target, yaw, pitch, distance } = this.camera;
    const [across, up, away] = turn(difference(position, target), yaw, pitch);
    const depth = away + distance;
    const scale = zoomOf(width, height) / Math.max(depth, NEAR_PLANE);
    return { x: width / 2 + across * scale, y: height / 2 - up * scale, depth, scale };
  }

  private isRelated(node: GraphNode): boolean {
    const { selected } = this;
    if (!selected) return false;
    return node === selected || node === selected.parent || (node.group !== null && node.group === selected.group);
  }

  private isFound(node: GraphNode): boolean {
    return this.found !== null && node.index !== null && this.found.has(node.index);
  }

  private alphaOf(node: GraphNode, depth: number): number {
    const alpha = this.selectionAlpha(node, depth);
    if (!this.found || this.isRelated(node)) return alpha;
    if (this.isFound(node)) return Math.max(alpha, this.selected ? 0.6 : 0.85);
    return node.index === null ? alpha : alpha * 0.14;
  }

  private selectionAlpha(node: GraphNode, depth: number): number {
    const { distance, focus } = this.camera;
    const far = clamp((depth - distance + WORLD_RADIUS) / (2 * WORLD_RADIUS), 0, 1);
    const overview = mix(1, 0.22, far);
    if (!this.selected) return overview;
    if (this.isRelated(node)) return mix(overview, 1, focus);
    const away = Math.hypot(...difference(node.position, this.selected.position)) / FOCUS_RADIUS;
    return mix(overview, 0.07 + 0.6 * Math.exp(-away * away), focus);
  }

  private draw(): void {
    const { canvas, context } = this;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const ratio = Math.min(devicePixelRatio, 2);
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);

    const items = new Map<GraphNode, Projected>();
    for (const node of this.nodes) {
      const point = this.project(node.position, width, height);
      items.set(node, { node, ...point, alpha: this.alphaOf(node, point.depth) });
    }
    this.projected = [...items.values()]
      .filter((item) => item.depth > NEAR_PLANE)
      .sort((a, b) => b.depth - a.depth);

    this.drawConnections(items, width, height);
    for (const item of this.projected) {
      const parent = item.node.parent && items.get(item.node.parent);
      if (parent && parent.depth > NEAR_PLANE) this.drawBranch(item, parent);
      this.drawBall(item);
    }
    this.drawLabels(width, height);
  }

  /** A strand of water: wide at both drops and thin between them. */
  private drawBranch(item: Projected, parent: Projected): void {
    const { context } = this;
    const hub = item.node.index === null;
    const strong = item.node === this.selected;
    const [x, y] = [item.x - parent.x, item.y - parent.y];
    const length = Math.hypot(x, y);
    // From edge to edge, because the strand would show through a faded drop.
    const begin = parent.node.radius * parent.scale * 0.9;
    const finish = length - item.node.radius * item.scale * 0.9;
    if (finish - begin < 1) return;
    const [along, across] = [x / length, y / length];
    /** A point of the strand, and half of its width there. */
    const at = (part: number, width: number): [number, number] => {
      const way = mix(begin, finish, part);
      return [parent.x + along * way - across * width, parent.y + across * way + along * width];
    };
    const start = parent.node.radius * parent.scale * (hub ? 0.42 : 0.2);
    const end = item.node.radius * item.scale * 0.5;
    const thin = clamp((hub ? 1.2 : strong ? 1.1 : 0.5) * item.scale, 0.35, 2);
    context.globalAlpha = Math.min(item.alpha, parent.alpha + 0.1) * (hub ? 0.5 : strong ? 0.9 : 0.4);
    context.fillStyle = strong ? this.colors.strong : this.colors[item.node.tone];
    context.beginPath();
    context.moveTo(...at(0, start));
    context.bezierCurveTo(...at(0.25, thin), ...at(0.75, thin), ...at(1, end));
    context.lineTo(...at(1, -end));
    context.bezierCurveTo(...at(0.75, -thin), ...at(0.25, -thin), ...at(0, -start));
    context.fill();
  }

  /** Connects the folders of the same program in different places. */
  private drawConnections(items: Map<GraphNode, Projected>, width: number, height: number): void {
    const { context } = this;
    const last = new Map<string, GraphNode>();
    for (const node of this.nodes) {
      if (node.group === null) continue;
      const other = last.get(node.group);
      last.set(node.group, node);
      if (!other) continue;
      const from = items.get(other)!;
      const to = items.get(node)!;
      // The curve bends towards the home directory.
      const middle = node.position.map((value, axis) => (value + other.position[axis]!) * 0.3) as Vector;
      const bend = this.project(middle, width, height);
      if (Math.min(from.depth, to.depth, bend.depth) <= NEAR_PLANE) continue;
      const strong = this.isRelated(node);
      context.globalAlpha = strong ? 0.85 : Math.min(from.alpha, to.alpha) * 0.28;
      context.strokeStyle = strong ? this.colors.strong : this.colors[node.tone];
      context.lineWidth = strong ? 2 : 1;
      context.beginPath();
      context.moveTo(from.x, from.y);
      context.quadraticCurveTo(bend.x, bend.y, to.x, to.y);
      context.stroke();
    }
  }

  private drawBall({ node, x, y, scale, alpha }: Projected): void {
    const { context } = this;
    const selected = node === this.selected;
    const radius = Math.max(this.isRelated(node) ? 4 : 1.6, node.radius * scale * (selected ? 1.7 : node === this.hovered ? 1.25 : 1));
    context.globalAlpha = alpha;
    const blur = clamp(Math.round((1 - alpha) * 3.4), 0, 3);
    const size = radius * (1 + blur * 0.22);
    context.drawImage(sprite(this.colors[node.tone], blur), x - size, y - size, 2 * size, 2 * size);
    if (!selected && node.tone !== "leftover") return;
    context.globalAlpha = alpha * (selected ? 1 : 0.45);
    context.strokeStyle = selected ? this.colors.strong : this.colors[node.tone];
    context.lineWidth = selected ? 2.5 : 1.5;
    context.beginPath();
    context.arc(x, y, radius + 5, 0, 2 * Math.PI);
    context.stroke();
  }

  /** Writes the most useful names first and leaves out those without space. */
  private drawLabels(width: number, height: number): void {
    const { context } = this;
    const rank = ({ node, scale, alpha }: Projected): number => {
      if (node === this.selected || node === this.hovered) return 4;
      if (this.isRelated(node)) return 3;
      if (this.isFound(node)) return 2.5;
      if (this.found && node.index !== null) return 0;
      if (node.index === null) return this.selected ? alpha : 2;
      if (node.tone === "leftover") return this.selected ? alpha : 1.5;
      return alpha > 0.35 && scale > 0.62 ? alpha : 0;
    };
    const items = this.projected
      .map((item) => ({ item, rank: rank(item) }))
      .filter(({ item, rank }) => rank > 0.3 && item.x > 0 && item.x < width && item.y > 0 && item.y < height)
      .sort((a, b) => b.rank - a.rank || a.item.depth - b.item.depth)
      .slice(0, 2 * MAX_LABELS);
    const taken: [number, number, number, number][] = [];
    const chosen = this.projected.find((item) => item.node === this.selected);
    if (chosen) {
      // No other name covers the selected folder.
      const half = chosen.node.radius * chosen.scale * 1.7 + 6;
      taken.push([chosen.x - half, chosen.y - half, chosen.x + half, chosen.y + half]);
    }
    context.textAlign = "center";
    context.textBaseline = "top";
    for (const { item, rank } of items) {
      if (taken.length >= MAX_LABELS) break;
      const strong = rank >= 1.5;
      const size = strong ? 13 : 12;
      // The folders of one program often share a name, so the place matters.
      const related = item.node.index !== null && item.node !== this.selected && this.isRelated(item.node);
      const label = related ? `${item.node.parent?.label}/${item.node.label}` : item.node.label;
      context.font = `${strong ? 600 : 500} ${size}px system-ui, sans-serif`;
      const half = context.measureText(label).width / 2 + 5;
      const x = clamp(item.x, half, Math.max(half, width - half));
      const grown = item.node === this.selected ? 1.7 : 1;
      const gap = item.node.radius * item.scale * grown + (item.node === this.selected ? 11 : strong ? 9 : 4);
      const isFree = (y: number) =>
        !taken.some((b) => x - half < b[2] && b[0] < x + half && y < b[3] && b[1] < y + size + 3) &&
        // Only the important names may cover other drops.
        (strong ||
          !this.projected.some(
            (other) =>
              other !== item &&
              other.alpha > 0.3 &&
              Math.abs(other.x - x) < half - 4 + other.node.radius * other.scale &&
              Math.abs(other.y - y - size / 2) < size / 2 + other.node.radius * other.scale - 2,
          ));
      // Below the ball, or above it if another name is there.
      const free = [item.y + gap, item.y - gap - size].find(isFree);
      if (free === undefined && rank < 4) continue;
      const y = free ?? item.y + gap;
      taken.push([x - half, y, x + half, y + size + 3]);
      context.globalAlpha = strong ? 1 : clamp(item.alpha + 0.15, 0.66, 0.9);
      if (item.node === this.selected) {
        // The same plate as in the file browser.
        context.fillStyle = this.colors.plate;
        context.beginPath();
        context.roundRect(x - half, y - 3, half * 2, size + 6, 6);
        context.fill();
        context.fillStyle = this.colors.plateText;
        context.fillText(label, x, y);
        continue;
      }
      // An edge in the color of the background keeps names readable on top of lines.
      context.lineWidth = 4;
      context.lineJoin = "round";
      context.strokeStyle = this.colors.halo;
      context.strokeText(label, x, y);
      context.fillStyle = this.colors.text;
      context.fillText(label, x, y);
    }
    context.globalAlpha = 1;
  }
}
