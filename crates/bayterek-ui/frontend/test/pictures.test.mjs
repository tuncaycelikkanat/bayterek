// What a file says about its size decides whether it is decoded at all.

import assert from "node:assert/strict";
import { test } from "node:test";
import "./setup.mjs";

globalThis.window = { __TAURI__: { core: { invoke() {} } } };
const { pixelsOf } = await import("../../web/js/pictures.js");
const { visible } = await import("../../web/js/dom.js");

const words = (...numbers) => numbers.flatMap((number) => [number & 255, number >> 8]);
const text = (letters) => [...letters].map((letter) => letter.charCodeAt(0));
const pixels = (...bytes) => pixelsOf(new Uint8Array(bytes.flat()).buffer);

test("a GIF has the size of its first picture if that is larger", () => {
  const picture = (width, height) => [0x2c, words(0, 0, width, height), 0].flat();
  const screen = (flags) => [text("GIF89a"), words(300, 200), flags, 0, 0].flat();
  assert.equal(pixels(screen(0), picture(300, 200)), 60_000);
  assert.equal(pixels(screen(0), picture(1, 1)), 60_000);
  assert.equal(pixels(screen(0), picture(12000, 12000)), 144_000_000);
  const extensions = [0x21, 0xf9, 4, 0, 0, 0, 0, 0, 0x21, 0xfe, 2, 0x2c, 0x2c, 1, 0x2c, 0];
  assert.equal(pixels(screen(0x81), Array(12).fill(0x2c), extensions, picture(12000, 100)), 2_400_000);
  assert.equal(pixels(screen(0), 0x3b, picture(1, 1)), null);
  assert.equal(pixels(screen(0)), null);
});

test("a JPEG cannot hide its size behind a mark without a length", () => {
  const frame = (side) => [0xff, 0xc0, 0, 11, 8, side >> 8, side & 255, side >> 8, side & 255, 1, 1, 0x11, 0];
  const comment = [0xff, 0xfe, 0, 4, 0xff, 0xc0];
  assert.equal(pixels(0xff, 0xd8, comment, 0xff, frame(300)), 90_000);
  for (const mark of [0x00, 0x01, 0xd0, 0xd7, 0xd8, 0xd9]) {
    assert.equal(pixels(0xff, 0xd8, 0xff, mark, 0, 2, frame(8)), null);
  }
});

test("other formats need their own first part", () => {
  const sizes = [0, 0, 1, 0, 0, 0, 0, 200];
  assert.equal(pixels(0x89, text("PNG"), 13, 10, 26, 10, 0, 0, 0, 13, text("IHDR"), sizes), 51_200);
  assert.equal(pixels(0x89, text("PNG"), 13, 10, 26, 10, 0, 0, 0, 13, text("tEXt"), sizes), null);
  const webp = (part) => [text("RIFF"), 0, 0, 0, 0, text(`WEBP${part}`), Array(10).fill(0), words(300, 200)];
  assert.equal(pixels(webp("VP8 ").flat()), 60_000);
  assert.equal(pixels(webp("ALPH").flat()), null);
});

test("names show characters that nobody can see", () => {
  assert.equal(visible("a\u202eb\n"), "a\\u{202e}b\\u{a}");
  assert.equal(visible("a.pdf\u3164\u2800"), "a.pdf\\u{3164}\\u{2800}");
  assert.equal(visible("çöp 日本 한글 é"), "çöp 日本 한글 é");
});
