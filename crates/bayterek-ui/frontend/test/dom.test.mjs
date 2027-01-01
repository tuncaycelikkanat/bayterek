import assert from "node:assert/strict";
import { test } from "node:test";
import "./setup.mjs";

const { visible } = await import("../../web/js/dom.js");

test("characters that nobody can see are shown", () => {
  for (const [name, shown] of [
    ["a\nb", "a\\u{a}b"],
    ["  ", "\\u{20}\\u{20}"],
    ["a\u202egpj.exe", "a\\u{202e}gpj.exe"],
    ["a.pdf\u3164", "a.pdf\\u{3164}"],
    ["a\u200db\u200cc", "a\\u{200d}b\\u{200c}c"],
    ["\u{1f4c4}\u200d.pdf", "\u{1f4c4}\\u{200d}.pdf"],
  ]) assert.equal(visible(name), shown);
});

test("emoji of several parts and Persian words stay as they are", () => {
  for (const name of ["👨‍💻 iş.txt", "👩🏽‍🚀", "🏳️‍🌈", "می‌خواهم.txt", "çöp şğı 日本"]) assert.equal(visible(name), name);
});
