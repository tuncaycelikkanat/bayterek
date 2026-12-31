// The 3D math that both graphs share.

export type Vector = [number, number, number];

export const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
export const mix = (from: number, to: number, part: number) => from + (to - from) * part;
export const difference = (a: Vector, b: Vector): Vector => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const move = (a: Vector, direction: Vector, length: number): Vector => [
  a[0] + direction[0] * length,
  a[1] + direction[1] * length,
  a[2] + direction[2] * length,
];

/** Turns a point into the view of the camera: to the right, up and away. */
export function turn([x, y, z]: Vector, yaw: number, pitch: number): Vector {
  const across = x * Math.cos(yaw) - z * Math.sin(yaw);
  const away = x * Math.sin(yaw) + z * Math.cos(yaw);
  return [
    across,
    y * Math.cos(pitch) - away * Math.sin(pitch),
    y * Math.sin(pitch) + away * Math.cos(pitch),
  ];
}

/** A number from 0 to 1 that is always the same for a text. */
export function noise(text: string): number {
  let hash = 2166136261;
  for (const letter of text) hash = Math.imul(hash ^ (letter.codePointAt(0) ?? 0), 16777619);
  return ((hash >>> 0) % 1000) / 1000;
}
