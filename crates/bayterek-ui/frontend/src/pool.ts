// Shows a folder in the looks from the future. All drops are one liquid: WebGL draws
// them and the background in the whole window. Lines are on a plain canvas above, and
// names and icons are elements. The picture, the places and the movements are those
// of the approved demo, so change their numbers only on purpose.

import { el } from "./dom.js";
import type { Actions, DropItem, Droplets, Way } from "./droplets.js";
import { type PlainKind, plainIcon } from "./kinds.js";
import { modeOf } from "./list.js";
import { type Box, type Floating, type Seat, arrange, boxOf, shellOf, turnTo } from "./looks.js";
import { FRAGMENT, MAX_DROPS, VERTEX } from "./shader.js";

/** What both kinds of pictures can do. */
export type Surface = Pick<
  Droplets,
  "show" | "select" | "highlight" | "setPicture" | "touch" | "takeBack" | "stopDrag" | "aim" | "zoom" | "resetView" | "updateColors" | "capacity"
>;

export type PoolItem = Omit<DropItem, "kind" | "size"> & { kind: PlainKind };
export interface PoolScene {
  key: string;
  label: string;
  note: string;
  items: PoolItem[];
}

type Rgb = readonly [number, number, number];

interface Node extends Seat {
  key: string;
  index: number | null;
  locked: boolean;
  folder: boolean;
  core: boolean;
  /** It leaves, and is gone soon. */
  old: boolean;
  /** It leaves by flying away. */
  fly: boolean;
  hidden: boolean;
  dim: boolean;
  x: number;
  y: number;
  r: number;
  vx: number;
  vy: number;
  vr: number;
  /** Where it is drawn. */
  sx: number;
  sy: number;
  /** Seconds since it came, or since it began to leave. */
  age: number;
  col: Rgb;
  /** What its label was made from. */
  state: string;
  el: HTMLElement;
}

const NUMBER = { orbit: 0, chrome: 1, plasma: 2, inside: 3 } as const;

const COLORS: Record<PlainKind, Rgb> = {
  folder: [0.4, 0.82, 1],
  image: [0.1, 1, 0.62],
  document: [0.3, 0.42, 1],
  audio: [0.78, 0.25, 1],
  video: [1, 0.3, 0.48],
  code: [0.6, 0.85, 0.95],
  archive: [1, 0.68, 0.22],
  cache: [0.2, 0.9, 1],
  gear: [0.62, 0.7, 1],
  user: [1, 0.45, 0.3],
  link: [0.2, 0.9, 1],
  mount: [0.62, 0.7, 1],
  other: [0.62, 0.7, 1],
};
const coreColor = (look: Floating): Rgb => (look === "chrome" ? [0.95, 0.97, 1] : [0.55, 0.85, 1]);

/** More drops than that have no space for their names. */
const MAX_ITEMS = 30;
/** Milliseconds. Then the water calms down, and then nothing is drawn any more. */
const LIVELY = 14000;
const ASLEEP = 20000;
const DOUBLE_CLICK = 450;

/** Long names show their start and their end. */
function short(name: string): string {
  const letters = [...name];
  return letters.length > 19 ? `${letters.slice(0, 11).join("")}…${letters.slice(-6).join("")}` : name;
}

export class Pool {
  readonly canvas = el("canvas", "pool-water");
  private readonly lines = el("canvas", "pool-lines");
  private readonly labels = el("div", "pool-names");
  private readonly context = this.lines.getContext("2d")!;
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly places = new Map<string, WebGLUniformLocation | null>();
  private readonly soft: WebGLTexture;
  private readonly frameBuffer: WebGLFramebuffer;
  private size = [0, 0];

  private look: Floating | null = null;
  private front: View | null = null;
  private nodes: Node[] = [];
  /** What the nodes belong to. Null if they are all gone. */
  private key: string | null = null;
  private rot = 0;
  private rotGoal = 0;
  private trans = 0;
  private time = 3;
  private speed = 1;
  /** How large the drop around everything is. */
  private mem = 0;
  private last = 0;
  private active = 0;
  private frame = 0;
  /** From -0.5 to 0.5. Near drops move more with the pointer. */
  private mouse: [number, number] = [0, 0];
  private hovered: Node | null = null;
  private drag: { x: number; y: number; rot: number; moved: boolean; node: Node | null } | null = null;
  private clicked: { node: Node | null; x: number; y: number; time: number } | null = null;
  private readonly slow = matchMedia("(prefers-reduced-motion: reduce)");

  /** Null if the system cannot draw it. */
  static create(parent: HTMLElement, lost: () => void): Pool | null {
    try {
      return new Pool(parent, lost);
    } catch (error) {
      console.error(error);
      parent.replaceChildren();
      return null;
    }
  }

  private constructor(parent: HTMLElement, lost: () => void) {
    const { canvas } = this;
    const gl = canvas.getContext("webgl2", { antialias: false });
    if (!gl) throw new Error("no WebGL2");
    this.gl = gl;
    this.program = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, VERTEX],
      [gl.FRAGMENT_SHADER, FRAGMENT],
    ] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "shader");
      gl.attachShader(this.program, shader);
    }
    gl.linkProgram(this.program);
    if (!gl.getProgramParameter(this.program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(this.program) ?? "program");
    gl.useProgram(this.program);
    this.soft = gl.createTexture();
    this.frameBuffer = gl.createFramebuffer();

    canvas.tabIndex = 0;
    canvas.setAttribute("role", "application");
    this.labels.setAttribute("aria-hidden", "true");
    parent.append(canvas, this.lines, this.labels);
    canvas.addEventListener("webglcontextlost", lost);
    this.listen();
  }

  /** Null hides it. */
  setLook(look: Floating | null): void {
    if (look === this.look) return;
    const isFirst = this.look === null;
    this.look = look;
    if (!look) {
      cancelAnimationFrame(this.frame);
      this.frame = 0;
      this.clear();
      return;
    }
    this.rot = this.rotGoal = 0;
    for (const node of this.nodes) if (node.core) node.col = coreColor(look);
    this.trans = 0.7;
    this.mem = look === "inside" ? 0.3 : 1;
    if (isFirst) this.front?.replay();
    this.place();
    this.wake();
  }

  /** Only one view is in the window. Null leaves only the background. */
  setFront(view: View | null): void {
    if (view === this.front) return;
    this.stopDrag();
    this.front = view;
    if (!this.look) return;
    if (view) view.replay();
    else this.leave(null);
    this.wake();
  }

  isFront = (view: View) => view === this.front && this.look !== null;

  private clear(): void {
    for (const node of this.nodes) node.el.remove();
    this.nodes = [];
    this.key = null;
    this.hovered = this.drag = this.clicked = null;
  }

  private box(): Box {
    return boxOf(innerWidth, innerHeight);
  }

  private core(): Node | undefined {
    return this.nodes.find((node) => node.core && !node.old);
  }

  capacity(): number {
    const { w, h } = this.box();
    return Math.max(8, Math.min(MAX_ITEMS, Math.floor((w * h) / 12000)));
  }

  /** Gives all drops that stay their places. */
  private place(): void {
    const core = this.core();
    if (!core || !this.look) return;
    const carried = this.drag?.moved ? this.drag.node : null;
    const spot = carried && ([carried.tx, carried.ty] as const);
    arrange(this.look, core, this.nodes.filter((node) => !node.core && !node.old), this.box(), this.rot);
    if (carried && spot) [carried.tx, carried.ty] = spot;
  }

  private create(key: string, item: PoolItem | null, scene: PoolScene, x: number, y: number, r: number): Node {
    const r0 = item ? item.radius : 62;
    const node: Node = {
      key, x, y, r, r0,
      index: null, locked: true, folder: false, hidden: false,
      core: item === null,
      old: false, fly: false, dim: false,
      vx: 0, vy: 0, vr: 0, sx: x, sy: y, tx: x, ty: y, tr: r, z: 0, an: 0, ring: null, age: 0,
      col: item ? COLORS[item.kind] : coreColor(this.look!),
      state: "",
      el: el("div", item ? "n" : "n core"),
    };
    this.update(node, item, scene);
    this.labels.append(node.el);
    return node;
  }

  /** The same drop can have another number, size or name now. */
  private update(node: Node, item: PoolItem | null, scene: PoolScene): void {
    const { label, note } = item ?? scene;
    if (item) {
      Object.assign(node, { index: item.index, locked: item.locked, folder: item.kind === "folder", hidden: item.hidden, r0: item.radius, col: COLORS[item.kind] });
    }
    const state = JSON.stringify([label, note, item?.kind, node.r0]);
    if (node.state === state) return;
    node.state = state;
    const isRest = item !== null && item.index === null;
    const picture = item && !isRest ? [plainIcon(item.kind, Math.round(node.r0 * 0.86))] : [];
    node.el.classList.toggle("rest", isRest);
    node.el.replaceChildren(...picture, el("span", "", short(label), el("i", "", note)));
  }

  show(scene: PoolScene, way: Way): void {
    const { look } = this;
    if (!look) return;
    const keyOf = (item: PoolItem) => `${scene.key}/${item.key}`;
    if (this.key === scene.key && this.core()) return this.refresh(scene, keyOf);

    const box = this.box();
    const into = typeof way === "object" && "into" in way ? this.nodes.find((node) => node.index === way.into && !node.core && !node.old) : undefined;
    const from = typeof way === "object" && "outOf" in way ? way.outOf : null;
    const [x, y, r] = into ? [into.x, into.y, into.r] : [box.x, box.y, 12];
    this.leave(into ?? null, from !== null);
    this.key = scene.key;
    const near = () => (Math.random() - 0.5) * 16;
    this.nodes.push(this.create(scene.key, null, scene, x, y, r));
    for (const item of scene.items) this.nodes.push(this.create(keyOf(item), item, scene, x + near(), y + near(), keyOf(item) === from ? 30 : 3));
    this.trans = 1;
    this.mem = from !== null ? 2.2 : into ? 0.06 : 0.3;
    this.rot = this.rotGoal = 0;
    this.place();
    if (this.slow.matches) this.settle();
    this.wake();
  }

  /** The old drops make room. `hit` is the one that opens. */
  private leave(hit: Node | null, back = false): void {
    this.stopDrag();
    const box = this.box();
    const [x, y] = hit ? [hit.x, hit.y] : [box.x, box.y];
    for (const node of this.nodes) {
      if (node.old) continue;
      node.old = true;
      node.age = 0;
      if (back) [node.tx, node.ty, node.tr] = [box.x, box.y, 0];
      else if (this.look === "inside") {
        // Diving in, the others stay behind.
        node.tx = node.x + (node.x - x) * 2.4;
        node.ty = node.y + (node.y - y) * 2.4;
        node.tr = node === hit ? 0 : node.r * 2.2;
        node.fly = true;
      } else if (this.look === "plasma") [node.tx, node.ty, node.tr] = [-90, node.y, 0];
      else [node.tx, node.ty, node.tr] = [x, y, 0];
    }
    this.key = null;
    this.hovered = null;
  }

  /** The same folder was read again. */
  private refresh(scene: PoolScene, keyOf: (item: PoolItem) => string): void {
    const box = this.box();
    const core = this.core()!;
    const before = new Map(this.nodes.filter((node) => !node.old && !node.core).map((node) => [node.key, node]));
    const sunk = this.front?.sunk ?? null;
    this.update(core, null, scene);
    const now = scene.items.map((item) => {
      const node = before.get(keyOf(item));
      if (!node) return this.create(keyOf(item), item, scene, box.x, box.H + 60, 10);
      before.delete(node.key);
      this.update(node, item, scene);
      return node;
    });
    for (const node of before.values()) {
      node.old = true;
      node.age = 0;
      const target = node.key === sunk?.key ? now.find((other) => other.key === sunk.into) : undefined;
      if (target) [node.tx, node.ty, node.tr] = [target.tx, target.ty, 0];
      else [node.tx, node.ty, node.tr, node.fly] = [box.x, box.H + 80, node.r * 0.5, true];
      if (this.drag?.node === node) this.stopDrag();
      if (this.hovered === node) this.hovered = null;
    }
    if (this.front) this.front.sunk = null;
    this.nodes = [...this.nodes.filter((node) => node.old), core, ...now];
    this.place();
    if (this.slow.matches) this.settle();
    this.wake();
  }

  /** Without movements, everything is at its place at once. */
  private settle(): void {
    for (const node of this.nodes) {
      if (node.old) node.el.remove();
      else Object.assign(node, { x: node.tx, y: node.ty, r: node.tr, vx: 0, vy: 0, vr: 0, age: 9 });
    }
    this.nodes = this.nodes.filter((node) => !node.old);
    this.mem = 1;
    this.trans = 0;
    this.rot = this.rotGoal;
  }

  /** The chosen entry comes to the front of its orbit. */
  turnToChosen(index: number | null): void {
    const node = this.nodes.find((other) => !other.old && index !== null && other.index === index);
    if (!node || this.look !== "orbit") return;
    this.rotGoal = turnTo(node, this.rotGoal);
    if (this.slow.matches) {
      this.rot = this.rotGoal;
      this.place();
    }
  }

  /** The folder at this place of the window gets ready to take something. */
  aim(at: { clientX: number; clientY: number } | null): number | null {
    const node = at && this.at(at, this.drag?.node ?? null);
    this.hovered = node && node.folder && !node.core ? node : null;
    this.wake();
    return this.hovered?.index ?? null;
  }

  private at(event: { clientX: number; clientY: number }, except: Node | null = null): Node | null {
    let best: Node | null = null;
    let least = 12;
    for (const node of this.nodes) {
      if (node.old || node === except || (node.core && this.look === "inside")) continue;
      const d = Math.hypot(event.clientX - node.x, event.clientY - node.y) - node.r;
      if (d < least) [least, best] = [d, node];
    }
    return best;
  }

  /** The water has the whole window, and panels lie on it. */
  private isOutside(event: MouseEvent): boolean {
    return document.elementFromPoint(event.clientX, event.clientY) !== this.canvas;
  }

  private folderBelow(event: MouseEvent): Node | null {
    const from = this.drag?.node?.index ?? null;
    const node = from === null || this.isOutside(event) ? null : this.at(event, this.drag!.node);
    return node && !node.core && node.index !== null && this.front?.actions.canTake(from!, node.index) ? node : null;
  }

  /** Ends a drag without a change. False if there is none. */
  stopDrag(): boolean {
    const { drag } = this;
    this.drag = null;
    this.hovered = null;
    this.place();
    if (!drag?.moved || !drag.node) return false;
    if (drag.node.index !== null) this.front?.actions.drop(drag.node.index, null);
    this.wake();
    return true;
  }

  private listen(): void {
    const { canvas } = this;
    window.addEventListener("resize", () => {
      this.place();
      this.wake();
      if (this.look) this.front?.actions.resized();
    });
    window.addEventListener("blur", () => this.stopDrag());
    window.addEventListener("pointermove", (event) => {
      if (!this.look) return;
      if (!this.slow.matches) this.mouse = [event.clientX / innerWidth - 0.5, event.clientY / innerHeight - 0.5];
      this.move(event);
      this.wake();
    });
    canvas.onpointerdown = (event) => {
      if (event.button !== 0) return;
      canvas.setPointerCapture(event.pointerId);
      const node = this.at(event);
      this.drag = { x: event.clientX, y: event.clientY, rot: this.rotGoal, moved: false, node: node && !node.core && !node.locked ? node : null };
    };
    canvas.onpointerup = (event) => {
      const { drag } = this;
      if (!drag) return;
      if (!drag.moved) {
        this.drag = null;
        return this.click(event);
      }
      const into = drag.node && this.folderBelow(event);
      const isOutside = this.isOutside(event);
      const index = drag.node?.index ?? null;
      this.drag = this.hovered = null;
      if (drag.node && index !== null) {
        if (into?.index != null && this.front) {
          // It flows into the folder until the folder is read again.
          this.front.sunk = { key: drag.node.key, into: into.key };
          [drag.node.tx, drag.node.ty, drag.node.tr] = [into.tx, into.ty, 0];
          this.front.actions.put(index, into.index);
          this.front?.actions.drop(index, null);
        } else {
          this.place();
          this.front?.actions.drop(index, isOutside ? { x: event.clientX, y: event.clientY } : null);
        }
      }
      this.wake();
    };
    canvas.onpointercancel = canvas.onlostpointercapture = () => {
      if (this.drag) this.stopDrag();
    };
    canvas.ondblclick = (event) => {
      const node = this.clicked?.node;
      if (!node || node.old || modeOf(event) !== "only") return;
      this.clicked = null;
      if (node.core) this.front?.actions.up();
      else if (node.index !== null) this.front?.actions.open(node.index);
    };
    canvas.oncontextmenu = (event) => {
      event.preventDefault();
      this.front?.actions.menu(this.at(event)?.index ?? null, event.clientX, event.clientY);
    };
    canvas.onkeydown = (event) => this.press(event);
  }

  private click(event: PointerEvent): void {
    const { clicked } = this;
    const isSecond = clicked && event.timeStamp - clicked.time < DOUBLE_CLICK && Math.hypot(event.clientX - clicked.x, event.clientY - clicked.y) < 6;
    // After the first click, the drop can already be on its way to the front.
    if (isSecond && clicked.node) return;
    const node = this.at(event);
    this.clicked = { node, x: event.clientX, y: event.clientY, time: event.timeStamp };
    const mode = modeOf(event);
    if (node && !node.core && node.index === null) this.front?.actions.showRest();
    else if (node?.index != null) this.front?.actions.select(node.index, mode);
    else if (!node && mode === "only") this.front?.actions.select(null);
    this.wake();
  }

  private move(event: PointerEvent): void {
    const { drag } = this;
    if (!drag) {
      this.hovered = event.target === this.canvas ? this.at(event) : null;
      this.canvas.classList.toggle("over", this.hovered !== null);
      return;
    }
    // The button can be let go where nobody tells the page.
    if (!(event.buttons & 1)) {
      this.stopDrag();
      return;
    }
    const [x, y] = [event.clientX - drag.x, event.clientY - drag.y];
    if (!drag.moved && Math.hypot(x, y) < 5) return;
    drag.moved = true;
    const { node } = drag;
    if (node) {
      [node.tx, node.ty] = [event.clientX, event.clientY];
      this.hovered = this.folderBelow(event);
      if (node.index !== null) this.front?.actions.carry(node.index, event.clientX, event.clientY, this.isOutside(event));
    } else if (this.look === "orbit") this.rotGoal = drag.rot - x * 0.005;
  }

  private press(event: KeyboardEvent): void {
    if (event.ctrlKey || event.altKey || event.metaKey || !this.front) return;
    const items = this.nodes.filter((node) => !node.old && !node.core && node.index !== null);
    const { selected } = this.front;
    const at = items.findIndex((node) => node.index === selected);
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
    if (step && items.length > 0) {
      const next = at < 0 && step < 0 ? items.length - 1 : (at + step + items.length) % items.length;
      this.front.actions.select(items[next]!.index);
    } else if (event.key === "Enter" && selected !== null) {
      if (!event.repeat) this.front.actions.open(selected);
    } else return;
    event.preventDefault();
  }

  /** Starts the animation, or keeps it going. */
  wake(): void {
    if (!this.look) return;
    const now = performance.now();
    this.active = now;
    if (this.frame !== 0) return;
    this.last = now;
    this.frame = requestAnimationFrame((time) => this.tick(time));
  }

  private tick(now: number): void {
    this.frame = 0;
    const elapsed = Math.max(0, Math.min(0.04, (now - this.last) / 1000));
    this.last = now;
    const idle = now - this.active;
    this.speed += ((idle < LIVELY && !this.slow.matches ? 1 : 0) - this.speed) * Math.min(1, elapsed * 1.5);
    if (idle >= (this.slow.matches ? 1000 : ASLEEP) && this.speed <= 0.01 && this.trans <= 0.01) return;
    this.draw(elapsed);
    this.frame = requestAnimationFrame((time) => this.tick(time));
  }

  private uniform(name: string): WebGLUniformLocation | null {
    if (!this.places.has(name)) this.places.set(name, this.gl.getUniformLocation(this.program, name));
    return this.places.get(name) ?? null;
  }

  private draw(dt: number): void {
    const { look, front } = this;
    if (!look) return;
    this.advance(dt);
    const box = this.box();
    const inside = look === "inside";
    const shown = this.nodes.filter((node) => node.r > 1 && !(inside && node.core)).slice(0, MAX_DROPS);
    const ratio = Math.min(devicePixelRatio || 1, 1.5);
    const places = new Float32Array(MAX_DROPS * 4);
    const colors = new Float32Array(MAX_DROPS * 4);
    const isChosen = (node: Node) => !node.old && node.index !== null && front !== null && front.chosen.has(node.index);
    shown.forEach((node, i) => {
      const depth = node.z * 10;
      const isCarried = this.drag?.moved === true && this.drag.node === node;
      const sway = isCarried ? 0 : 1;
      node.sx = node.x - sway * this.mouse[0] * (14 + depth) + Math.sin(this.time * 0.55 + i * 1.9) * 2.2 * this.speed;
      node.sy = node.y - sway * this.mouse[1] * (10 + depth) + Math.cos(this.time * 0.48 + i * 2.3) * 2.6 * this.speed;
      const fade = node.fly ? Math.max(0, 1 - node.age * 1.4) : 1;
      places.set([node.sx * ratio, node.sy * ratio, node.r * ratio * fade, Math.min(3, 1 + Math.hypot(node.vx, node.vy, node.vr * 3) * 0.006)], i * 4);
      const bright = node.dim ? 0.18 : (look === "orbit" ? 0.82 + 0.18 * node.z : 1) * (node.hidden ? 0.5 : 1);
      const light = node.core && !node.old ? 0.35 : isChosen(node) ? 1 : this.hovered === node ? 0.5 : 0;
      colors.set([...node.col.map((value) => value * bright), light], i * 4);
    });
    this.drawWater(look, shown.length, places, colors, box, ratio);
    this.drawLines(look, shown, isChosen, ratio);
    for (const node of this.nodes) {
      const seen = node.old ? Math.max(0, 1 - node.age * 5) : Math.min(1, Math.max(0, (node.age - 0.42) * 3.2));
      const alpha = seen * (node.dim ? 0.25 : look === "orbit" ? 0.78 + 0.22 * node.z : 1) * (inside && node.core ? 0 : 1);
      node.el.style.opacity = String(alpha);
      node.el.style.transform = `translate(${node.sx.toFixed(1)}px,${node.sy.toFixed(1)}px)`;
      const name = node.el.querySelector<HTMLElement>("span")!;
      name.style.top = node.core ? "-21px" : node.el.classList.contains("rest") ? "-9px" : `${(node.r + 6).toFixed(1)}px`;
      const picture = node.el.querySelector<SVGElement>("svg");
      if (picture) picture.style.scale = Math.min(1.2, node.r / node.r0).toFixed(2);
    }
  }

  private advance(dt: number): void {
    const { slow, front } = this;
    this.time += dt * this.speed;
    this.trans = slow.matches ? 0 : Math.max(0, this.trans - dt * 0.95);
    if (Math.abs(this.rotGoal - this.rot) > 0.0005) {
      this.rot += (this.rotGoal - this.rot) * Math.min(1, dt * 6);
      this.place();
    }
    // Without a folder, there is nothing that the large drop could have inside.
    this.mem += ((this.key === null ? 0 : 1) - this.mem) * Math.min(1, dt * 3.4);
    this.nodes = this.nodes.filter((node) => {
      node.age += dt;
      if (!node.old || node.age <= (node.fly ? 0.75 : 0.9)) return true;
      node.el.remove();
      return false;
    });
    const steps = 2;
    const h = dt / steps;
    for (const node of this.nodes) {
      const isCarried = this.drag?.moved === true && this.drag.node === node;
      const k = slow.matches || isCarried ? 400 : node.old ? 60 : 46;
      const c = slow.matches || isCarried ? 40 : node.old ? 13 : 8.2;
      const start = node.old || node.core ? 1 : Math.min(1, node.age * 3);
      const isChosen = !node.old && node.index !== null && front?.selected === node.index;
      const size = node.tr * (isChosen ? 1.16 : this.hovered === node ? 1.07 : 1);
      for (let step = 0; step < steps; step += 1) {
        node.vx += ((node.tx - node.x) * k * start - node.vx * c) * h;
        node.vy += ((node.ty - node.y) * k * start - node.vy * c) * h;
        node.vr += ((size - node.r) * 90 - node.vr * 11) * h;
        node.x += node.vx * h;
        node.y += node.vy * h;
        node.r = Math.max(0, node.r + node.vr * h);
      }
    }
  }

  private drawWater(look: Floating, count: number, places: Float32Array, colors: Float32Array, box: Box, ratio: number): void {
    const { gl, trans } = this;
    if (gl.isContextLost()) return;
    const width = Math.floor(innerWidth * ratio);
    const height = Math.floor(innerHeight * ratio);
    const half = [(width + 1) >> 1, (height + 1) >> 1] as const;
    gl.bindTexture(gl.TEXTURE_2D, this.soft);
    if (this.size[0] !== width || this.size[1] !== height) {
      this.size = [width, height];
      this.canvas.width = this.lines.width = width;
      this.canvas.height = this.lines.height = height;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, ...half, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      for (const name of [gl.TEXTURE_MAG_FILTER, gl.TEXTURE_MIN_FILTER]) gl.texParameteri(gl.TEXTURE_2D, name, gl.LINEAR);
      for (const name of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, name, gl.CLAMP_TO_EDGE);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.frameBuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.soft, 0);
    }
    const inside = look === "inside";
    gl.uniform4fv(this.uniform("B"), places);
    gl.uniform4fv(this.uniform("C"), colors);
    gl.uniform1i(this.uniform("n"), count);
    gl.uniform2f(this.uniform("R"), width, height);
    gl.uniform2f(this.uniform("ct"), (box.x - this.mouse[0] * 14) * ratio, (box.y - this.mouse[1] * 10) * ratio);
    gl.uniform1f(this.uniform("t"), this.time);
    gl.uniform1f(this.uniform("K"), ((look === "chrome" ? 7 : 4.5) + (inside ? 6 : 16) * trans * trans) * ratio);
    gl.uniform1f(this.uniform("mr"), Math.max(0.01, shellOf(box) * this.mem * ratio));
    gl.uniform1i(this.uniform("S"), NUMBER[look]);
    gl.uniform3f(this.uniform("mc"), 0.8, 0.4, 0.9);
    // The soft background first, at half the size. It must not be read at the same time.
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.frameBuffer);
    gl.viewport(0, 0, ...half);
    gl.uniform1i(this.uniform("P"), 1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, this.soft);
    gl.viewport(0, 0, width, height);
    gl.uniform1i(this.uniform("P"), 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private drawLines(look: Floating, shown: Node[], isChosen: (node: Node) => boolean, ratio: number): void {
    const { context } = this;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, innerWidth, innerHeight);
    const core = shown.find((node) => node.core && !node.old);
    if (!core || look === "inside") return;
    const drops = shown.filter((node) => !node.core && !node.old);
    if (look === "orbit") return this.drawOrbits(core, drops, shown);
    for (const node of drops) {
      const isLit = isChosen(node) || this.hovered === node;
      if (look === "chrome" && !isLit) continue;
      const [dx, dy] = [node.sx - core.sx, node.sy - core.sy];
      const d = Math.hypot(dx, dy) || 1;
      const point = (u: number): [number, number] => {
        if (look === "chrome") {
          const s = core.r + u * (d - core.r - node.r);
          return [core.sx + (dx / d) * s, core.sy + (dy / d) * s];
        }
        const [x0, x1] = [core.sx + core.r, node.sx - node.r];
        const m = x0 + (x1 - x0) * 0.5;
        const v = 1 - u;
        return [
          v * v * v * x0 + 3 * v * v * u * m + 3 * v * u * u * m + u * u * u * x1,
          v * v * v * core.sy + 3 * v * v * u * core.sy + 3 * v * u * u * node.sy + u * u * u * node.sy,
        ];
      };
      const rgb = node.col.map((value) => Math.floor(value * 255)).join(",");
      context.beginPath();
      for (let i = 0; i <= 22; i += 1) context.lineTo(...point(i / 22));
      context.strokeStyle = look === "chrome" ? "#5a35ffaa" : `rgba(${rgb},${node.dim ? 0.06 : isLit ? 0.95 : 0.3})`;
      context.lineWidth = isLit ? 2 : 1.1;
      context.stroke();
      if (look !== "plasma" || node.dim || this.slow.matches) continue;
      // A spark runs to the drop.
      const [x, y] = point((this.time * 0.32 + node.tx * 0.013 + Math.abs(node.ty) * 0.0071) % 1);
      context.fillStyle = `rgba(${rgb},.95)`;
      context.shadowColor = `rgb(${rgb})`;
      context.shadowBlur = 10;
      context.beginPath();
      context.arc(x, y, isLit ? 3 : 2, 0, 6.3);
      context.fill();
      context.shadowBlur = 0;
    }
  }

  private drawOrbits(core: Node, drops: Node[], shown: Node[]): void {
    const { context } = this;
    const rings = new Map(drops.flatMap(({ ring }) => (ring ? [[ring[0], ring] as const] : [])));
    for (const [across, up] of rings.values()) {
      const colors = context.createLinearGradient(0, core.sy - up, 0, core.sy + up);
      colors.addColorStop(0, "#7fdcff12");
      colors.addColorStop(1, "#9fe4ff70");
      context.strokeStyle = colors;
      context.lineWidth = 1;
      context.save();
      context.beginPath();
      context.rect(0, 0, innerWidth, innerHeight);
      for (const { sx, sy, r } of shown) {
        context.moveTo(sx + r, sy);
        context.arc(sx, sy, r, 0, 6.3);
      }
      context.clip("evenodd");
      context.beginPath();
      context.ellipse(core.sx, core.sy, across, up, 0, 0, 6.3);
      context.stroke();
      context.restore();
    }
  }

  dim(found: ReadonlySet<number> | null): void {
    for (const node of this.nodes) node.dim = found !== null && !node.core && !node.old && (node.index === null || !found.has(node.index));
  }
}

/** One view of the page, for example the browser. It remembers its scene while another one is in front. */
export class View implements Surface {
  chosen: ReadonlySet<number> = new Set();
  selected: number | null = null;
  /** A dragged drop that flows into a folder. */
  sunk: { key: string; into: string } | null = null;
  private scene: PoolScene | null = null;
  private found: ReadonlySet<number> | null = null;

  constructor(
    private readonly pool: Pool,
    readonly actions: Actions,
  ) {}

  get canvas(): HTMLCanvasElement {
    return this.pool.canvas;
  }

  show(scene: PoolScene, way: Way): void {
    this.scene = scene;
    this.chosen = new Set();
    this.selected = null;
    this.found = null;
    if (this.pool.isFront(this)) this.pool.show(scene, way);
  }

  /** It is in front again. */
  replay(): void {
    if (!this.scene) return;
    this.pool.show(this.scene, "jump");
    this.pool.dim(this.found);
  }

  select(chosen: ReadonlySet<number>, index: number | null): void {
    const isSame = index === this.selected && chosen.size === this.chosen.size && [...chosen].every((one) => this.chosen.has(one));
    if (isSame) return;
    const isNew = index !== this.selected;
    this.chosen = chosen;
    this.selected = index;
    if (!this.pool.isFront(this)) return;
    if (isNew) this.pool.turnToChosen(index);
    this.pool.wake();
  }

  highlight(found: ReadonlySet<number> | null): void {
    this.found = found;
    if (!this.pool.isFront(this)) return;
    this.pool.dim(found);
    this.pool.wake();
  }

  takeBack(): void {
    this.sunk = null;
    // The same places again, also for the drop that was on its way.
    if (this.scene && this.pool.isFront(this)) this.pool.show(this.scene, "refresh");
  }

  stopDrag(): boolean {
    return this.pool.isFront(this) && this.pool.stopDrag();
  }

  aim(at: { clientX: number; clientY: number } | null): number | null {
    return this.pool.isFront(this) ? this.pool.aim(at) : null;
  }

  capacity(): number {
    return this.pool.capacity();
  }

  /** These looks show icons only, have no zoom, and do not answer the rows of the list. */
  setPicture(): void {}
  touch(): void {}
  zoom(): void {}
  resetView(): void {}
  updateColors(): void {}
}
