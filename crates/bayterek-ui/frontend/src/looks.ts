// The looks of the browser: where the drops of each one rest. The drops of the first
// look are in `droplets.ts`, and those of the others in `pool.ts`.

export const LOOKS = ["flow", "orbit", "chrome", "plasma", "inside"] as const;
export type Look = (typeof LOOKS)[number];
/** The looks from the future. Their panels float on the water. */
export type Floating = Exclude<Look, "flow">;

/** What the user chooses. A theme is a look with light or dark colors. */
export const THEMES = {
  light: { dark: false, look: "flow" },
  dark: { dark: true, look: "flow" },
  orbit: { dark: true, look: "orbit" },
  chrome: { dark: false, look: "chrome" },
  plasma: { dark: true, look: "plasma" },
  inside: { dark: true, look: "inside" },
} as const satisfies Record<string, { dark: boolean; look: Look }>;
export type Theme = keyof typeof THEMES;

export const isTheme = (text: string | null): text is Theme => text !== null && Object.hasOwn(THEMES, text);

/** The look of the page now. Null for the first one. */
export function floating(): Floating | null {
  const look = LOOKS.find((name) => name === document.documentElement.dataset.look);
  return look === undefined || look === "flow" ? null : look;
}

/** The part of the window between the panels, and its middle. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
  /** The height of the window. */
  H: number;
}

/** The panels have these widths in `style.css`. */
export function boxOf(width: number, height: number): Box {
  const left = width < 1150 ? 300 : 352;
  const right = width < 1150 ? 248 : 296;
  return { x: left + (width - left - right) / 2, y: height / 2 + 6, w: width - left - right, h: height - 180, H: height };
}

export interface Seat {
  /** The radius that its contents give it. */
  r0: number;
  /** Where it rests, and how large it is there. */
  tx: number;
  ty: number;
  tr: number;
  /** From -1 behind to 1 in front. */
  z: number;
  /** Its angle on the orbit, before anything turned. */
  an: number;
  /** Half of the width and height of its orbit. */
  ring: [number, number] | null;
}

/** Half of the height of the drop around everything. */
export const shellOf = ({ w, h }: Box) => Math.min(h * 0.565, (w * 0.5) / 1.17);

/** Gives every drop its place. `spin` is how far the orbits are turned. */
export function arrange(look: Floating, core: Seat, seats: Seat[], box: Box, spin: number): void {
  const n = seats.length;
  const m = Math.min(box.w, box.h * 1.15);
  const scale = Math.min(1, Math.sqrt(15 / Math.max(n, 1)) * 1.05) * Math.min(1, m / 640);
  if (look === "plasma") arrangeColumns(core, seats, box);
  else if (look === "orbit") arrangeOrbits(core, seats, box, spin, scale, m);
  else arrangeField(look, core, seats, box, scale, m);
}

function arrangeColumns(core: Seat, seats: Seat[], box: Box): void {
  const n = seats.length;
  [core.tx, core.ty, core.tr] = [box.x - box.w / 2 + 62, box.y, 48];
  const columns = Math.ceil(n / 7);
  const rows = Math.ceil(n / columns);
  seats.forEach((seat, i) => {
    const column = Math.floor(i / rows);
    const count = Math.min(rows, n - column * rows);
    const u = (i % rows) - (count - 1) / 2;
    const part = columns > 1 ? column / (columns - 1) : 0.5;
    seat.tx = core.tx + box.w * (0.38 + 0.48 * part) - u * u * 2.2;
    seat.ty = box.y + u * (box.h / Math.max(rows, 5)) + (columns > 1 && column % 2 ? 16 : 0);
    seat.tr = seat.r0 * Math.min(1, box.h / rows / 104 + 0.12);
    seat.z = 0;
  });
}

const ACROSS = [[0.38], [0.27, 0.46], [0.215, 0.345, 0.465]];
const UP = [[0.34], [0.27, 0.43], [0.19, 0.325, 0.452]];
const SHARE = [[], [0.38], [0.17, 0.34]];

function arrangeOrbits(core: Seat, seats: Seat[], box: Box, spin: number, scale: number, m: number): void {
  const n = seats.length;
  [core.tx, core.ty, core.tr] = [box.x, box.y - 6, 62 * Math.min(1, m / 600)];
  const rings = n > 14 ? 3 : n > 7 ? 2 : 1;
  let i = 0;
  for (let k = 0; k < rings; k += 1) {
    const count = k === rings - 1 ? n - i : Math.round(n * SHARE[rings - 1]![k]!);
    const ring: [number, number] = [box.w * ACROSS[rings - 1]![k]!, box.h * UP[rings - 1]![k]!];
    for (let j = 0; j < count; j += 1, i += 1) {
      const seat = seats[i]!;
      seat.an = (j / count) * 6.2832 + k * 0.5 + 0.3;
      const z = Math.sin(seat.an + spin);
      seat.tx = box.x + Math.cos(seat.an + spin) * ring[0] * (1 + 0.06 * z);
      seat.ty = box.y - 6 + z * ring[1];
      seat.tr = seat.r0 * scale * (rings > 2 ? 0.9 : 1) * (1 + 0.24 * z);
      seat.z = z;
      seat.ring = ring;
    }
  }
}

/** Like the seeds of a sunflower. Then the drops push each other apart. */
function arrangeField(look: "chrome" | "inside", core: Seat, seats: Seat[], box: Box, scale: number, m: number): void {
  const n = seats.length;
  const inside = look === "inside";
  const shell = shellOf(box);
  [core.tx, core.ty, core.tr] = [box.x, box.y, inside ? 0 : 70 * Math.min(1, m / 600)];
  seats.forEach((seat, i) => {
    const angle = i * 2.39996 + 0.6;
    const r = Math.sqrt((i + (inside ? 0.55 : 2.1)) / (n + (inside ? 0.3 : 1.6)));
    seat.tx = box.x + Math.cos(angle) * r * (inside ? shell * 1.05 : box.w * 0.47);
    seat.ty = box.y + Math.sin(angle) * r * (inside ? shell * 0.86 : box.h * 0.49);
    seat.tr = seat.r0 * scale * (inside ? 1.2 : 1.25);
    seat.z = 0;
  });
  const [X, Y] = inside ? [shell * 1.16 - 66, shell - 58] : [box.w * 0.5, box.h * 0.5];
  const others = inside ? seats : [...seats, core];
  for (let round = 0; round < 160; round += 1) {
    for (const seat of seats) {
      for (const other of others) {
        if (seat === other) continue;
        const dx = seat.tx - other.tx || 0.1;
        const dy = seat.ty - other.ty;
        const need = seat.tr + other.tr + (inside ? 34 : 30);
        const d = Math.hypot(dx, dy * 0.86) || 1;
        if (d >= need) continue;
        const u = ((need - d) / d) * 0.28;
        seat.tx += dx * u;
        seat.ty += dy * u;
      }
      seat.tx = Math.max(box.x - X, Math.min(box.x + X, seat.tx));
      seat.ty = Math.max(box.y - Y, Math.min(box.y + Y - 16, seat.ty));
      if (!inside) continue;
      const e = Math.hypot((seat.tx - box.x) / X, (seat.ty - box.y) / Y);
      if (e <= 1) continue;
      seat.tx = box.x + (seat.tx - box.x) / e;
      seat.ty = box.y + (seat.ty - box.y) / e;
    }
  }
}

/** How far the orbits must turn until this seat is in front, by the shorter way. */
export function turnTo(seat: Seat, spin: number): number {
  const away = 1.5708 - seat.an - spin;
  return spin + away - 6.2832 * Math.round(away / 6.2832);
}
