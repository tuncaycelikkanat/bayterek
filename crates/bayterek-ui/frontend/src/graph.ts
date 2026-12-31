// Draws the home directory, the scanned places and their folders in 3D. It uses
// a plain canvas: a few hundred points need no library and no WebGL.

export type Kind = "installed" | "known" | "unknown" | "leftover";

export interface GraphFolder {
  name: string;
  place: string;
  group: string;
  kind: Kind;
}

type Vector = [number, number, number];

interface GraphNode {
  label: string;
  color: string;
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

// The legend in style.css has the same colors.
const COLORS: Record<Kind, string> = {
  installed: "#1f9d76",
  known: "#3f7fe0",
  unknown: "#a9b4bd",
  leftover: "#f0672e",
};
const HUB_COLOR = "#26323a";
const SELECTED_COLOR = "#0f3d30";
const TEXT = "29, 40, 36";
const HOME = "~";

const PLACE_DISTANCE = 400;
const WORLD_RADIUS = 640;
const OVERVIEW: Omit<Camera, "yaw"> = { target: [0, 0, 0], pitch: 0.28, distance: 1190, focus: 0 };
const CLOSE_DISTANCE = 430;
const DISTANCE_LIMITS = [120, 2600] as const;
const MAX_PITCH = 1.4;
/** World distance at which folders beside the selected one are faded. */
const FOCUS_RADIUS = 210;
const NEAR_PLANE = 30;
const MAX_LABELS = 34;
/** The overview turns slowly for a while, then it rests to save power. */
const TURN_TIME = 25_000;
const TURN_SPEED = 0.00012;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const mix = (from: number, to: number, part: number) => from + (to - from) * part;
const difference = (a: Vector, b: Vector): Vector => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const move = (a: Vector, direction: Vector, length: number): Vector => [
  a[0] + direction[0] * length,
  a[1] + direction[1] * length,
  a[2] + direction[2] * length,
];

/** Spreads `count` points evenly over a sphere. */
function direction(index: number, count: number): Vector {
  const y = 1 - (2 * index + 1) / count;
  const ring = Math.sqrt(1 - y * y);
  const angle = index * Math.PI * (3 - Math.sqrt(5));
  return [Math.cos(angle) * ring, y, Math.sin(angle) * ring];
}

/** A number from 0 to 1 that is always the same for a text. */
function noise(text: string): number {
  let hash = 2166136261;
  for (const letter of text) hash = Math.imul(hash ^ (letter.codePointAt(0) ?? 0), 16777619);
  return ((hash >>> 0) % 1000) / 1000;
}

/** Positions depend only on the folders, so the picture is the same each time. */
function layout(folders: GraphFolder[]): GraphNode[] {
  const home: GraphNode = {
    label: HOME,
    color: HUB_COLOR,
    radius: 24,
    position: [0, 0, 0],
    parent: null,
    index: null,
    group: null,
  };
  const nodes = [home];
  const places = [...new Set(folders.map((folder) => folder.place))].sort();
  places.forEach((place, number) => {
    const hub: GraphNode = {
      ...home,
      label: place,
      radius: 15,
      position: move(home.position, direction(number, places.length), PLACE_DISTANCE),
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
        color: COLORS[folder.kind],
        radius: folder.kind === "leftover" ? 12 : 6.5,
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

/** A shaded ball. `blur` from 0 to 3 makes its edge soft. */
function sprite(color: string, blur: number): HTMLCanvasElement {
  const key = `${color}${blur}`;
  const known = sprites.get(key);
  if (known) return known;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const context = canvas.getContext("2d")!;
  const edge = 0.97 - blur * 0.22;
  const ball = context.createRadialGradient(64, 64, 0, 64, 64, 64);
  ball.addColorStop(0, color);
  ball.addColorStop(edge, color);
  ball.addColorStop(1, `${color}00`);
  context.fillStyle = ball;
  context.fillRect(0, 0, 128, 128);
  // Light and shade only where the ball already is.
  context.globalCompositeOperation = "source-atop";
  const light = context.createRadialGradient(46, 40, 4, 58, 56, 74);
  light.addColorStop(0, "rgba(255, 255, 255, 0.75)");
  light.addColorStop(0.45, "rgba(255, 255, 255, 0.08)");
  light.addColorStop(1, "rgba(0, 20, 30, 0.28)");
  context.fillStyle = light;
  context.fillRect(0, 0, 128, 128);
  sprites.set(key, canvas);
  return canvas;
}

export class Graph {
  private readonly context: CanvasRenderingContext2D;
  private nodes: GraphNode[] = [];
  private projected: Projected[] = [];
  private selected: GraphNode | null = null;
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
    canvas.addEventListener(
      "wheel",
      (event) => {
        event.preventDefault();
        this.turnUntil = 0;
        const factor = Math.exp(clamp(event.deltaY, -120, 120) * 0.0018);
        this.goal.distance = clamp(this.goal.distance * factor, ...DISTANCE_LIMITS);
        this.request();
      },
      { passive: false },
    );
  }

  setFolders(folders: GraphFolder[]): void {
    this.nodes = layout(folders);
    this.selected = this.hovered = null;
    this.projected = [];
    this.goal = { ...OVERVIEW, yaw: this.camera.yaw };
    this.turnUntil = performance.now() + TURN_TIME;
    this.request();
  }

  /** Centers a folder and fades what is far from it. Null shows everything. */
  select(index: number | null): void {
    const node = this.nodes.find((candidate) => index !== null && candidate.index === index) ?? null;
    if (node === this.selected) return;
    this.selected = node;
    this.turnUntil = 0;
    if (node?.parent) {
      // Look from outside, so that no other folder is in front, but from the
      // side, so that the place is not hidden behind the folder.
      const [x, y, z] = difference(node.position, node.parent.position);
      const yaw = Math.atan2(-x, -z) + 0.95;
      const turn = 2 * Math.PI;
      this.goal = {
        target: node.position,
        yaw: yaw + turn * Math.round((this.camera.yaw - yaw) / turn),
        pitch: clamp(Math.atan2(-y, Math.hypot(x, z)) + 0.2, -MAX_PITCH, MAX_PITCH),
        distance: CLOSE_DISTANCE,
        focus: 1,
      };
    } else {
      this.goal = { ...OVERVIEW, yaw: this.camera.yaw };
    }
    this.request();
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
    this.goal.yaw -= x * 0.006;
    this.goal.pitch = clamp(this.goal.pitch - y * 0.006, -MAX_PITCH, MAX_PITCH);
    this.request();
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
    this.choose(node?.index ?? null);
  }

  private nodeAt(event: PointerEvent): GraphNode | null {
    const { left, top } = this.canvas.getBoundingClientRect();
    const x = event.clientX - left;
    const y = event.clientY - top;
    const hits = this.projected.filter(
      (item) => Math.hypot(item.x - x, item.y - y) < Math.max(9, item.node.radius * item.scale + 3),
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
    const [x, y, z] = difference(position, target);
    const across = x * Math.cos(yaw) - z * Math.sin(yaw);
    const away = x * Math.sin(yaw) + z * Math.cos(yaw);
    const up = y * Math.cos(pitch) - away * Math.sin(pitch);
    const depth = y * Math.sin(pitch) + away * Math.cos(pitch) + distance;
    const scale = Math.min(height, width * 0.85) / Math.max(depth, NEAR_PLANE);
    return { x: width / 2 + across * scale, y: height / 2 - up * scale, depth, scale };
  }

  private isRelated(node: GraphNode): boolean {
    const { selected } = this;
    if (!selected) return false;
    return node === selected || node === selected.parent || (node.group !== null && node.group === selected.group);
  }

  private alphaOf(node: GraphNode, depth: number): number {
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

  private drawBranch(item: Projected, parent: Projected): void {
    const { context } = this;
    const hub = item.node.index === null;
    const strong = item.node === this.selected;
    context.globalAlpha = Math.min(item.alpha, parent.alpha + 0.1) * (hub ? 0.5 : strong ? 0.9 : 0.3);
    context.strokeStyle = hub ? HUB_COLOR : strong ? SELECTED_COLOR : item.node.color;
    context.lineWidth = clamp((hub ? 3 : strong ? 2.6 : 1.3) * item.scale, 0.5, 4);
    context.beginPath();
    context.moveTo(parent.x, parent.y);
    context.lineTo(item.x, item.y);
    context.stroke();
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
      context.strokeStyle = strong ? SELECTED_COLOR : node.color;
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
    const radius = Math.max(1.6, node.radius * scale * (selected ? 1.7 : node === this.hovered ? 1.25 : 1));
    context.globalAlpha = alpha;
    const blur = clamp(Math.round((1 - alpha) * 3.4), 0, 3);
    const size = radius * (1 + blur * 0.22);
    context.drawImage(sprite(node.color, blur), x - size, y - size, 2 * size, 2 * size);
    if (!selected && node.color !== COLORS.leftover) return;
    context.globalAlpha = alpha * (selected ? 1 : 0.45);
    context.strokeStyle = selected ? SELECTED_COLOR : node.color;
    context.lineWidth = selected ? 3 : 2;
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
      if (node.index === null) return this.selected ? alpha : 2;
      if (node.color === COLORS.leftover) return this.selected ? alpha : 1.5;
      return alpha > 0.35 && scale > 0.62 ? alpha : 0;
    };
    const items = this.projected
      .map((item) => ({ item, rank: rank(item) }))
      .filter(({ item, rank }) => rank > 0.3 && item.x > 0 && item.x < width && item.y > 0 && item.y < height)
      .sort((a, b) => b.rank - a.rank || a.item.depth - b.item.depth)
      .slice(0, 2 * MAX_LABELS);
    const taken: [number, number, number, number][] = [];
    context.textAlign = "center";
    context.textBaseline = "top";
    for (const { item, rank } of items) {
      if (taken.length >= MAX_LABELS) break;
      const strong = rank >= 1.5;
      const size = item.node === this.selected ? 16 : strong ? 13.5 : 12;
      context.font = `${strong ? 600 : 400} ${size}px system-ui, sans-serif`;
      const half = context.measureText(item.node.label).width / 2 + 3;
      const x = clamp(item.x, half, Math.max(half, width - half));
      const grown = item.node === this.selected ? 1.7 : 1;
      const y = item.y + item.node.radius * item.scale * grown + (strong ? 9 : 4);
      const box: [number, number, number, number] = [x - half, y, x + half, y + size + 3];
      const covered = taken.some((b) => box[0] < b[2] && b[0] < box[2] && box[1] < b[3] && b[1] < box[3]);
      if (covered && rank < 4) continue;
      taken.push(box);
      context.globalAlpha = strong ? 1 : clamp(item.alpha + 0.15, 0.4, 0.9);
      // A white edge keeps names readable on top of lines.
      context.lineWidth = 4;
      context.lineJoin = "round";
      context.strokeStyle = "rgba(255, 255, 255, 0.9)";
      context.strokeText(item.node.label, x, y);
      context.fillStyle = `rgb(${TEXT})`;
      context.fillText(item.node.label, x, y);
    }
    context.globalAlpha = 1;
  }
}
