// Small versions of pictures. The page decodes them like any browser does, one
// at a time, and keeps the last ones.

import * as api from "./api.js";

const TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  bmp: "image/bmp",
};
/** A small file can hold a picture that needs gigabytes. */
const MAX_PIXELS = 60_000_000;
const MAX_BYTES = 24 * 1024 * 1024;
/** How many are kept. */
const MAX_SMALL = 400;
const MAX_LARGE = 12;
const MAX_FULL = 4;
/** Pixels on each side. */
export const SMALL = 128;
const LARGE = 520;
const FULL = 1600;

/** For a drop, for the properties and for the preview. */
export type PictureSize = "small" | "large" | "full";

const typeOf = (entry: api.Entry) => TYPES[/\.([^.]+)$/.exec(entry.name)?.[1]?.toLowerCase() ?? ""];

export const hasPicture = (entry: api.Entry) =>
  entry.kind === "file" && typeOf(entry) !== undefined && entry.size !== null && entry.size > 0 && entry.size <= MAX_BYTES;

const keptSmall = new Map<string, HTMLCanvasElement | null>();
const keptLarge = new Map<string, HTMLCanvasElement | null>();
const keptFull = new Map<string, HTMLCanvasElement | null>();
let last: Promise<unknown> = Promise.resolve();

/** Reads the number of pixels from the start of the file. Null if unknown. */
export function pixelsOf(bytes: ArrayBuffer): number | null {
  const data = new DataView(bytes);
  const has = (at: number, text: string) => [...text].every((letter, index) => data.getUint8(at + index) === letter.charCodeAt(0));
  const uint24 = (at: number) => data.getUint16(at, true) + data.getUint8(at + 2) * 65536;
  try {
    if (has(1, "PNG") && has(12, "IHDR")) return data.getUint32(16) * data.getUint32(20);
    if (has(0, "GIF8")) {
      const tableSize = (flags: number) => (flags & 0x80 ? 3 << ((flags & 7) + 1) : 0);
      let at = 13 + tableSize(data.getUint8(10));
      // Extensions come first. Each has blocks, and an empty one is the last.
      while (data.getUint8(at) === 0x21) {
        for (at += 2; data.getUint8(at) !== 0; ) at += 1 + data.getUint8(at);
        at += 1;
      }
      if (data.getUint8(at) !== 0x2c) return null;
      // WebKit takes the size of the first picture if that is larger.
      const side = (screen: number, picture: number) => Math.max(data.getUint16(screen, true), data.getUint16(at + picture, true));
      return side(6, 5) * side(8, 7);
    }
    if (has(0, "BM")) return Math.abs(data.getInt32(18, true) * data.getInt32(22, true));
    if (has(0, "RIFF") && has(8, "WEBP")) {
      if (has(12, "VP8X")) return (uint24(24) + 1) * (uint24(27) + 1);
      if (has(12, "VP8L")) {
        const size = data.getUint32(21, true);
        return ((size & 0x3fff) + 1) * (((size >> 14) & 0x3fff) + 1);
      }
      if (!has(12, "VP8 ")) return null;
      return (data.getUint16(26, true) & 0x3fff) * (data.getUint16(28, true) & 0x3fff);
    }
    if (data.getUint16(0) !== 0xffd8) return null;
    for (let at = 2; data.getUint8(at) === 0xff; at += 2 + data.getUint16(at + 2)) {
      while (data.getUint8(at + 1) === 0xff) at += 1;
      const marker = data.getUint8(at + 1);
      // These have no length, so what follows would be read in the wrong way.
      if (marker <= 0x01 || (marker >= 0xd0 && marker <= 0xd9)) return null;
      // The start of a frame, but not a table with a number between them.
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return data.getUint16(at + 5) * data.getUint16(at + 7);
      }
    }
  } catch {
    // The file is shorter than it says.
  }
  return null;
}

async function decode(bytes: ArrayBuffer, entry: api.Entry, size: PictureSize): Promise<HTMLCanvasElement> {
  const pixels = pixelsOf(bytes);
  if (pixels === null || pixels > MAX_PIXELS) throw new Error("no usable size");
  const picture = await createImageBitmap(new Blob([bytes], { type: typeOf(entry)! }));
  const canvas = document.createElement("canvas");
  if (size !== "small") {
    const side = size === "full" ? FULL : LARGE;
    const scale = Math.min(1, side / picture.width, side / picture.height);
    canvas.width = Math.max(1, Math.round(picture.width * scale));
    canvas.height = Math.max(1, Math.round(picture.height * scale));
  } else canvas.width = canvas.height = SMALL;
  const context = canvas.getContext("2d")!;
  context.imageSmoothingQuality = "high";
  // The small one shows the middle of the picture and has no empty edges.
  const scale = Math.max(canvas.width / picture.width, canvas.height / picture.height);
  const [width, height] = [picture.width * scale, picture.height * scale];
  context.drawImage(picture, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
  picture.close();
  return canvas;
}

/**
 * `folder` and the entry name the picture. Returns null if it cannot be shown,
 * or if it is not `wanted` any more when its turn comes.
 */
export function loadPicture(
  folder: string,
  entry: api.Entry,
  size: PictureSize,
  wanted: () => boolean,
  read: () => Promise<ArrayBuffer>,
): Promise<HTMLCanvasElement | null> {
  const [kept, limit] = {
    small: [keptSmall, MAX_SMALL] as const,
    large: [keptLarge, MAX_LARGE] as const,
    full: [keptFull, MAX_FULL] as const,
  }[size];
  const key = `${folder}/${entry.name}/${entry.modified}/${entry.size}`;
  const known = kept.get(key);
  if (known !== undefined) {
    // Now it is the newest.
    kept.delete(key);
    kept.set(key, known);
    return Promise.resolve(known);
  }
  const work = last.then(async () => {
    const known = kept.get(key);
    if (known !== undefined || !wanted()) return known ?? null;
    let picture: HTMLCanvasElement | null = null;
    try {
      picture = await decode(await read(), entry, size);
    } catch (error) {
      // An old listing says nothing about the file itself.
      if ((error as Partial<api.Failure>).code === "stale-listing") return null;
    }
    kept.set(key, picture);
    const oldest = kept.keys().next();
    if (kept.size > limit && !oldest.done) kept.delete(oldest.value);
    return picture;
  });
  last = work;
  return work;
}
