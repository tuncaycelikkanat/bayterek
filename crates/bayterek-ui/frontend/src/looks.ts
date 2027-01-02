// The looks of the browser: where the drops of each one rest. The water itself is
// in `water.ts` for the first look and in `fluid.ts` for the others.

import { type Vector, clamp, noise } from "./space.js";

export const LOOKS = ["flow", "orbit", "chrome", "plasma", "inside"] as const;
export type Look = (typeof LOOKS)[number];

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
export const isLook = (text: string | undefined): text is Look => LOOKS.some((look) => look === text);

/** The middle of the lower side, which is nearest to the viewer. */
const FRONT = -Math.PI / 2;
const FIRST_ORBIT = 190;
const ORBIT_GAP = 140;
/** The space for one drop on its orbit. */
const ORBIT_STEP = 128;
/** How far an orbit leans away from the viewer. */
const LEAN = 0.34;

export interface Orbit {
  /** Half of the width and of the height. */
  size: [number, number];
  first: number;
  count: number;
}

/** The orbits for so many drops. Only the last one changes when another drop comes. */
export function orbits(total: number, stretch: number): Orbit[] {
  const all: Orbit[] = [];
  for (let first = 0; first < total; ) {
    const radius = FIRST_ORBIT + all.length * ORBIT_GAP;
    const size: [number, number] = [radius * Math.max(1, stretch), radius * clamp(1 / stretch, 0.82, 1)];
    const room = Math.floor((Math.PI * (size[0] + size[1])) / ORBIT_STEP);
    // A few more move closer together, or an almost empty orbit would make everything small.
    const left = total - first;
    const count = left <= room * 1.2 ? left : room;
    all.push({ size, first, count });
    first += count;
  }
  return all;
}

export const onOrbit = ({ size }: Orbit, angle: number): Vector => [
  Math.cos(angle) * size[0],
  Math.sin(angle) * size[1],
  Math.sin(angle) * size[1] * LEAN,
];

/** The angle of a seat, before anything turned. */
function angleOf(seat: number, all: Orbit[]): { orbit: Orbit; angle: number } {
  const number = Math.max(0, all.findLastIndex((orbit) => orbit.first <= seat));
  const orbit = all[number]!;
  return { orbit, angle: FRONT + ((seat - orbit.first) / orbit.count) * 2 * Math.PI + number * 0.5 };
}

export function orbitSeat(seat: number, all: Orbit[], spin: number): Vector {
  const { orbit, angle } = angleOf(seat, all);
  return onOrbit(orbit, angle + spin);
}

/** The nearest turn to `spin` that brings a seat to the front. */
export function spinTo(seat: number, all: Orbit[], spin: number): number {
  const away = FRONT - angleOf(seat, all).angle - spin;
  return spin + away - 2 * Math.PI * Math.round(away / (2 * Math.PI));
}

const COLUMN = 176;
const ROW = 118;

/** Columns to the right of the folder. `aspect` is the width of the picture by its height. */
export function columnSeat(seat: number, total: number, aspect: number): Vector {
  const columns = clamp(Math.round(Math.sqrt((total * ROW * aspect) / COLUMN) - 0.4), 1, total);
  const rows = Math.ceil(total / columns);
  const column = Math.floor(seat / rows);
  const count = Math.min(rows, total - column * rows);
  const away = (count - 1) / 2 - (seat % rows);
  // The ends of a column bend towards the folder.
  const bend = (away / Math.max(1, rows / 2)) ** 2 * 34;
  return [250 + column * COLUMN - bend, away * ROW, 0];
}

/** Like the seeds of a sunflower, inside of a large drop. */
export function insideSeat(seat: number, key: string, stretch: number): Vector {
  const angle = seat * Math.PI * (3 - Math.sqrt(5)) + 0.6;
  const distance = Math.sqrt(seat + 0.45) * 84;
  return [Math.cos(angle) * distance * stretch, (Math.sin(angle) * distance) / stretch, (noise(key) - 0.5) * 50];
}

/** How large the drop must be that has all of these inside. */
export function shellRadius(drops: { goal: Vector; radius: number }[], stretch: number): number {
  return Math.max(230, ...drops.map(({ goal: [x, y], radius }) => Math.hypot(x / stretch, y * stretch) + radius + 44));
}

/** The lowest free seats for drops that have none. */
export function freeSeats(taken: ReadonlySet<number>, count: number): number[] {
  const free: number[] = [];
  for (let seat = 0; free.length < count; seat += 1) if (!taken.has(seat)) free.push(seat);
  return free;
}
