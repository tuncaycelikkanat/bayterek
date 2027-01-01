// The page shows a code of the program as it is if it has no text for it.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "./setup.mjs";

const { tCode } = await import("../../web/js/i18n.js");

test("every reason why something failed has a text", () => {
  const source = readFileSync(new URL("../../../bayterek-safety/src/failure.rs", import.meta.url), "utf8");
  const codes = [...source.matchAll(/^ +Self::.* => "([a-z-]+)",$/gm)].map(([, code]) => code);
  assert.ok(codes.length > 20);
  assert.deepEqual(codes.filter((code) => tCode("error", code) === code), []);
});
