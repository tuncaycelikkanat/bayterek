// Run `npm run build` first. These tests need no browser.

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import "./setup.mjs";

const { Folder } = await import("../../web/js/folder.js");
const { setLanguage } = await import("../../web/js/i18n.js");

const entry = (name, kind = "file", size = 1, modified = 0) => ({ name, kind, size, modified, mode: 0o644, target: null, locked: false });
const ENTRIES = [
  entry("b10.txt", "file", 5, 30),
  entry("b9.txt", "file", 700, 10),
  entry("Music", "folder", 3, 20),
  entry(".hidden", "file", 1, 50),
  entry("photo.jpg", "file", null, null),
  entry("archive", "folder", null, 40),
];
const names = (items) => items.map((item) => item.entry.name);
let folder;
beforeEach(() => {
  setLanguage("en");
  folder = new Folder();
  folder.load(ENTRIES, new Set());
});
const chosen = () => names(folder.chosenItems());
const number = (name) => folder.items.find((item) => item.entry.name === name).index;

test("folders are first and numbers count as numbers", () => {
  assert.deepEqual(names(folder.rows()), ["archive", "Music", "b9.txt", "b10.txt", "photo.jpg"]);
  folder.down = true;
  assert.deepEqual(names(folder.rows()), ["Music", "archive", "photo.jpg", "b10.txt", "b9.txt"]);
});

test("unknown values are last in both directions", () => {
  folder.sort = "size";
  assert.deepEqual(names(folder.rows()), ["Music", "archive", "b10.txt", "b9.txt", "photo.jpg"]);
  folder.down = true;
  assert.deepEqual(names(folder.rows()), ["Music", "archive", "b9.txt", "b10.txt", "photo.jpg"]);
  folder.sort = "modified";
  assert.deepEqual(names(folder.rows()), ["archive", "b10.txt", "Music", "b9.txt", "photo.jpg"]);
});

test("a search finds all words in any order, without accents", () => {
  folder.load([entry("Yaz Tatili.jpg"), entry("tatil.txt"), entry("İŞ.txt")], new Set());
  folder.query = " tatil YAZ ";
  assert.deepEqual(names(folder.rows()), ["Yaz Tatili.jpg"]);
  folder.query = "is";
  assert.deepEqual(names(folder.rows()), ["İŞ.txt"]);
});

test("ranges start at the anchor and Ctrl keeps the others", () => {
  folder.choose(number("Music"));
  folder.choose(number("b10.txt"), "range");
  assert.deepEqual(chosen(), ["Music", "b9.txt", "b10.txt"]);
  folder.choose(number("archive"), "range");
  assert.deepEqual(chosen(), ["archive", "Music"]);
  folder.choose(number("photo.jpg"), "add");
  assert.deepEqual(chosen(), ["archive", "Music", "photo.jpg"]);
  folder.choose(number("photo.jpg"), "add");
  assert.deepEqual(chosen(), ["archive", "Music"]);
  folder.walk(number("b9.txt"), false);
  assert.deepEqual(chosen(), ["archive", "Music"]);
  assert.equal(folder.lead(), undefined);
  folder.walk(number("b9.txt"), true);
  assert.equal(folder.lead().entry.name, "b9.txt");
});

test("what is not shown is not chosen", () => {
  folder.hiddenShown = true;
  folder.chooseAll();
  assert.equal(folder.chosenItems().length, 6);
  folder.hiddenShown = false;
  assert.equal(folder.leaveUnseen(), true);
  assert.ok(!folder.chosen.has(number(".hidden")));
  folder.query = "b";
  assert.equal(folder.leaveUnseen(), true);
  assert.deepEqual(chosen(), ["b9.txt", "b10.txt"]);
  assert.equal(folder.leaveUnseen(), false);
});

test("the choice follows the names when the folder is read again", () => {
  folder.choose(number("b9.txt"));
  folder.choose(number("photo.jpg"), "add");
  folder.load([entry("0.txt"), ...ENTRIES.filter(({ name }) => name !== "b9.txt")], null);
  assert.deepEqual(chosen(), ["photo.jpg"]);
  assert.equal(folder.lead().entry.name, "photo.jpg");
});

test("a new entry ends a search that hides it, others do not", () => {
  folder.query = "photo";
  folder.load(ENTRIES, new Set(["Music"]));
  assert.deepEqual([chosen(), folder.query], [[], "photo"]);
  folder.load(ENTRIES, new Set(["Music"]), true);
  assert.deepEqual([chosen(), folder.query], [["Music"], ""]);
});

test("names that look the same stay apart", () => {
  folder.load([entry("a\\x80"), entry("a\\x80")], new Set(["a\\x80"]));
  assert.equal(new Set(folder.items.map((item) => item.key)).size, 2);
  assert.equal(folder.chosen.size, 1);
});

test("an entry cannot go into itself, a file or another chosen one", () => {
  const [music, archive] = ["Music", "archive"].map((name) => folder.item(number(name)));
  assert.equal(folder.canTake(number("b9.txt"), music), true);
  assert.equal(folder.canTake(music.index, music), false);
  assert.equal(folder.canTake(music.index, folder.item(number("b9.txt"))), false);
  folder.choose(music.index);
  folder.choose(number("b9.txt"), "add");
  assert.equal(folder.canTake(number("b9.txt"), music), false);
  assert.equal(folder.canTake(number("b9.txt"), archive), true);
  assert.deepEqual(names(folder.dragged(number("b9.txt"))), ["Music", "b9.txt"]);
  assert.deepEqual(names(folder.dragged(number("photo.jpg"))), ["photo.jpg"]);
});

test("the nearest row follows what goes", () => {
  const next = (...gone) => folder.neighbour(gone.map((name) => folder.item(number(name))))?.entry.name;
  assert.equal(next("Music"), "b9.txt");
  assert.equal(next("photo.jpg"), "b10.txt");
  assert.equal(next("b10.txt", "photo.jpg"), "b9.txt");
  assert.equal(next(...names(folder.rows())), undefined);
});

test("the first rows and the selected entry get drops, in their own order", () => {
  const all = Array.from({ length: 20 }, (_, index) => entry(`${index}`, "file", index));
  folder.load(all, new Set());
  assert.equal(folder.drops(20).rest, 0);
  assert.deepEqual([names(folder.drops(5).items), folder.drops(5).rest], [["0", "1", "2", "3"], 16]);
  folder.sort = "size";
  folder.down = true;
  assert.deepEqual(names(folder.drops(5).items), ["16", "17", "18", "19"]);
  folder.choose(7);
  assert.deepEqual(names(folder.drops(5).items), ["7", "17", "18", "19"]);
  folder.query = "1";
  assert.ok(folder.drops(5).items.length === 4);
});

test("the order follows the language", () => {
  folder.load([entry("ı"), entry("i"), entry("ç"), entry("d")], new Set());
  setLanguage("tr");
  assert.deepEqual(names(folder.rows()), ["ç", "d", "ı", "i"]);
});
