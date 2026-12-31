// Numbers, dates and names as the file browser writes them.

import type { Entry } from "./api.js";
import { visible } from "./dom.js";
import { formatSize, language, t } from "./i18n.js";

/** The program counts only so far. */
export const MAX_COUNT = 1000;

export function itemsText(count: number): string {
  return count === 1 ? t("files.item") : t("files.items", { count });
}

/** The name of a single entry, or the number of them. */
export function whatText(entries: readonly { name: string }[]): string {
  return entries.length === 1 ? `“${visible(entries[0]!.name)}”` : itemsText(entries.length);
}

export function sizeText(entry: Entry): string {
  if (entry.size === null) return "";
  if (entry.kind === "file") return formatSize(entry.size);
  return entry.size >= MAX_COUNT ? t("files.items", { count: `${MAX_COUNT}+` }) : itemsText(entry.size);
}

export const dateText = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString(language(), { dateStyle: "medium", timeStyle: "short" });

/** Short enough for the list. */
export function shortDate({ modified }: Entry): string {
  if (modified === null) return "";
  const date = new Date(modified * 1000);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return date.toLocaleTimeString(language(), { timeStyle: "short" });
  const isRecent = Math.abs(now.getTime() - date.getTime()) < 300 * 24 * 3600 * 1000;
  return date.toLocaleDateString(language(), isRecent ? { day: "numeric", month: "short" } : { dateStyle: "short" });
}

/** Like `ls` writes them. */
export const modeText = (mode: number) =>
  [...mode.toString(8).padStart(3, "0").slice(-3)]
    .map((digit) => [..."rwx"].map((letter, bit) => (Number(digit) & (4 >> bit) ? letter : "-")).join(""))
    .join("");
