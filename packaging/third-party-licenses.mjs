// Prints the license texts of all Rust crates inside the programs. Their
// licenses require that the texts come with the binaries.
//
// Usage: node packaging/third-party-licenses.mjs > THIRD-PARTY-LICENSES

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";

const cargo = (...args) => execFileSync("cargo", args, { encoding: "utf8", maxBuffer: 1 << 28 });

// `cargo tree` knows which crates are really used, `cargo metadata` where they are.
const used = new Set(
  cargo("tree", "--locked", "-p", "bayterek-cli", "-p", "bayterek-ui", "-e", "normal", "--prefix", "none", "-f", "{p}")
    .split("\n")
    .map((line) => line.split(" ").slice(0, 2).join(" ").replace(" v", " ")),
);
// Without the platform, it would download the crates of all others.
const platform = /^host: (.+)$/m.exec(execFileSync("rustc", ["-vV"], { encoding: "utf8" }))[1];
const { packages } = JSON.parse(cargo("metadata", "--locked", "--filter-platform", platform, "--format-version", "1"));
const crates = packages
  .filter(({ name, version, source }) => source && used.has(`${name} ${version}`))
  .sort((a, b) => (`${a.name} ${a.version}` < `${b.name} ${b.version}` ? -1 : 1));
if (crates.length === 0) throw new Error("no crates found");

const texts = new Map();
const lines = [
  "Bayterek contains the crates below. The source code of each one is available",
  "at https://crates.io/crates/<name>/<version>. The license texts follow the list.",
  "",
];
for (const { name, version, license, authors, manifest_path } of crates) {
  if (!license) throw new Error(`${name} ${version} has no license`);
  lines.push(`${name} ${version} (${license})`);
  const directory = dirname(manifest_path);
  const files = readdirSync(directory, { withFileTypes: true })
    .filter((file) => file.isFile() && /^(licen[cs]e|copying|copyright|notice|unlicense)/i.test(file.name))
    .map((file) => file.name)
    .sort();
  // Without a file, the authors stand for the copyright notice.
  if (files.length === 0) lines.push(`    No license file. Authors: ${authors.join(", ") || "not named"}`);
  for (const file of files) {
    const text = readFileSync(join(directory, file), "utf8").replace(/\r\n/g, "\n").trim();
    texts.set(text, [...(texts.get(text) ?? []), `${name} ${version}`]);
  }
}
for (const [text, names] of texts) lines.push("", "=".repeat(78), names.join(", "), "", text);
process.stdout.write(`${lines.join("\n")}\n`);
