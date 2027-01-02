import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./setup.mjs";

const { THEMES, columnSeat, freeSeats, insideSeat, isLook, isTheme, orbitSeat, orbits, shellRadius, spinTo } = await import("../../web/js/looks.js");

const near = (a, b, error = 1e-6) => assert.ok(Math.abs(a - b) < error, `${a} is not ${b}`);
const closest = (points) => {
  let least = Infinity;
  points.forEach((a, i) => points.slice(0, i).forEach((b) => (least = Math.min(least, Math.hypot(a[0] - b[0], a[1] - b[1])))));
  return least;
};
const seats = (total) => Array.from({ length: total }, (_, seat) => seat);

test("every orbit seat is used once, and no two are close", () => {
  for (const stretch of [0.8, 1, 1.3]) {
    for (const total of [1, 2, 9, 11, 27, 60, 150]) {
      const all = orbits(total, stretch);
      assert.equal(all.reduce((sum, { count }) => sum + count, 0), total);
      if (total > 1) assert.ok(closest(seats(total).map((seat) => orbitSeat(seat, all, 0.7))) > 75, `${total} drops`);
    }
  }
  assert.deepEqual(orbits(0, 1), []);
});

test("a chosen drop comes to the front by the shorter way", () => {
  const all = orbits(40, 1.2);
  for (const spin of [0, 2, -9]) {
    for (const seat of seats(40)) {
      const goal = spinTo(seat, all, spin);
      assert.ok(Math.abs(goal - spin) <= Math.PI + 1e-9);
      const [x, y] = orbitSeat(seat, all, goal);
      near(x, 0);
      assert.ok(y < 0);
    }
  }
});

test("columns keep the drops apart and away from the folder", () => {
  for (const aspect of [0.6, 1, 2]) {
    for (const total of [1, 2, 7, 22, 150]) {
      const all = seats(total).map((seat) => columnSeat(seat, total, aspect));
      assert.ok(all.every((point) => point.every(Number.isFinite) && point[0] > 150));
      if (total > 1) assert.ok(closest(all) > 100);
    }
  }
});

test("the large drop has all others inside", () => {
  const drops = seats(40).map((seat) => ({ goal: insideSeat(seat, `n${seat}`, 1.2), radius: 40 }));
  const size = shellRadius(drops, 1.2);
  for (const { goal, radius } of drops) assert.ok(Math.hypot(goal[0] / 1.2, goal[1] * 1.2) + radius < size);
  assert.ok(shellRadius([], 1) > 100);
});

test("new drops take the lowest free seats", () => {
  assert.deepEqual(freeSeats(new Set([0, 2, 3]), 3), [1, 4, 5]);
  assert.deepEqual(freeSeats(new Set(), 0), []);
});

test("the settings offer every theme", () => {
  const page = readFileSync(new URL("../../web/index.html", import.meta.url), "utf8");
  const options = page.match(/<select id="theme">[^]*?<\/select>/)[0].matchAll(/value="(\w+)"/g);
  assert.deepEqual([...options].map(([, value]) => value), Object.keys(THEMES));
  const style = readFileSync(new URL("../../web/style.css", import.meta.url), "utf8");
  for (const { look } of Object.values(THEMES)) assert.ok(look === "flow" || style.includes(`:root[data-look="${look}"]`));
  assert.ok(isTheme("orbit") && !isTheme("toString") && !isTheme(null));
  assert.ok(isLook("inside") && !isLook(undefined));
});
