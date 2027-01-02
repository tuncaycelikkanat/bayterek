import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./setup.mjs";

const { THEMES, arrange, boxOf, isTheme, shellOf, turnTo } = await import("../../web/js/looks.js");
const { FRAGMENT, MAX_DROPS } = await import("../../web/js/shader.js");

const seat = (r0 = 28) => ({ r0, tx: 0, ty: 0, tr: 0, z: 0, an: 0, ring: null });
const LOOKS = ["orbit", "chrome", "plasma", "inside"];
const WINDOWS = [[800, 600], [1280, 800], [1920, 1080], [2560, 1400]];

function arranged(look, count, size, spin = 0) {
  const box = boxOf(...size);
  const core = seat(62);
  const seats = Array.from({ length: count }, (_, i) => seat(20 + (i % 5) * 4));
  arrange(look, core, seats, box, spin);
  return { box, core, seats };
}

test("every drop gets a place in the window", () => {
  for (const look of LOOKS) {
    for (const size of WINDOWS) {
      for (const count of [0, 1, 7, 8, 15, 30]) {
        const { core, seats } = arranged(look, count, size);
        for (const { tx, ty, tr } of [core, ...seats]) {
          assert.ok([tx, ty, tr].every(Number.isFinite), `${look} ${size} ${count}`);
          assert.ok(tx > 0 && tx < size[0] && ty > 0 && ty < size[1], `${look} ${size} ${count}: ${tx} ${ty}`);
        }
      }
    }
  }
});

test("in a usual window, no drop covers another one", () => {
  for (const look of LOOKS) {
    for (const count of [5, 11, 19]) {
      const { seats } = arranged(look, count, [1920, 1080]);
      seats.forEach((a, i) => {
        for (const b of seats.slice(0, i)) assert.ok(Math.hypot(a.tx - b.tx, a.ty - b.ty) > a.tr + b.tr, `${look} ${count}`);
      });
    }
  }
});

test("the large drop has all others inside", () => {
  for (const size of WINDOWS) {
    const { box, seats } = arranged("inside", 19, size);
    for (const { tx, ty } of seats) assert.ok(Math.hypot((tx - box.x) / 1.16, ty - box.y) < shellOf(box));
  }
});

test("a chosen drop comes to the front by the shorter way", () => {
  const { seats } = arranged("orbit", 19, [1280, 800]);
  for (const spin of [0, 2, -9]) {
    for (const one of seats) {
      const goal = turnTo(one, spin);
      assert.ok(Math.abs(goal - spin) <= Math.PI + 0.001);
      assert.ok(Math.sin(one.an + goal) > 0.999);
    }
  }
});

test("the settings offer every theme", () => {
  const page = readFileSync(new URL("../../web/index.html", import.meta.url), "utf8");
  const options = page.match(/<select id="theme">[^]*?<\/select>/)[0].matchAll(/value="(\w+)"/g);
  assert.deepEqual([...options].map(([, value]) => value), Object.keys(THEMES));
  const style = readFileSync(new URL("../../web/style.css", import.meta.url), "utf8");
  for (const look of LOOKS) assert.ok(style.includes(`:root[data-look="${look}"]`));
  assert.ok(isTheme("orbit") && !isTheme("toString") && !isTheme(null));
});

test("the shader has space for two full folders", () => {
  assert.ok(FRAGMENT.includes(`const int M=${MAX_DROPS};`));
  assert.ok(MAX_DROPS >= 2 * 31);
});
