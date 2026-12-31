// The kinds of entries that the file browser tells apart, with their icons.

import type { Entry } from "./api.js";

export const KINDS = ["folder", "document", "image", "video", "audio", "code", "archive", "link", "mount", "other"] as const;
export type EntryKind = (typeof KINDS)[number];

const TYPES: Partial<Record<EntryKind, string>> = {
  document: "pdf txt md odt ods odp doc docx xls xlsx ppt pptx rtf tex epub csv log",
  image: "png jpg jpeg gif webp svg bmp tif tiff heic avif ico xcf kra psd raw",
  video: "mp4 mkv webm avi mov wmv m4v mpg mpeg",
  audio: "mp3 flac ogg opus wav m4a aac wma mid",
  code: "rs ts js py c h cpp hpp java kt go rb php sh bash zsh fish lua html css scss json toml yaml yml xml sql ipynb conf ini desktop",
  archive: "zip tar gz xz zst bz2 7z rar iso img deb rpm appimage jar",
};
const KIND_OF = new Map(
  Object.entries(TYPES).flatMap(([kind, endings]) => (endings ?? "").split(" ").map((ending) => [ending, kind as EntryKind])),
);

/** Looks only at the name, so it is a hint and not a check. */
export function kindOf(entry: Entry): EntryKind {
  if (entry.kind !== "file") return entry.kind;
  return KIND_OF.get(/[^.]\.([^.]+)$/.exec(entry.name)?.[1]?.toLowerCase() ?? "") ?? "other";
}

/** Outlines on a field of 24 by 24. */
const OUTLINES: Record<EntryKind, string> = {
  folder: "M3.5 7.5a2 2 0 0 1 2-2h4l2.2 2.5h6.8a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z",
  document: "M7 3.5h7l4 4v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2zM8.5 11.5h6M8.5 15.5h6",
  image: "M5.5 5h13a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM4 16.5l4.5-4.5 3.5 3.5 2.5-2.5 5.5 5M16.5 9a1 1 0 1 1-2 0 1 1 0 1 1 2 0",
  video: "M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 1 0 0-17zM10 8.5l5.5 3.5-5.5 3.5z",
  audio: "M9 17.5V6l10-2v11.5M9 17.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M19 15.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0",
  code: "M8.5 7.5L4 12l4.5 4.5M15.5 7.5L20 12l-4.5 4.5M13.5 5l-3 14",
  archive: "M4 4.5h16v4H4zM5.5 8.5h13v11h-13zM10 12h4",
  link: "M10 14a4 4 0 0 0 6 .4l2.5-2.5a4 4 0 0 0-5.7-5.7l-1.3 1.3M14 10a4 4 0 0 0-6-.4L5.5 12.1a4 4 0 0 0 5.7 5.7l1.3-1.3",
  other: "M7 3.5h7l4 4v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2z",
  mount: "M4 6.5h16v11H4zM4 13.5h16M16.5 15.500h.010",
};

export const ICONS = Object.fromEntries(
  KINDS.map((kind) => [kind, new Path2D(OUTLINES[kind])]),
) as Record<EntryKind, Path2D>;

/** Icons for buttons. */
const SIGNS = {
  back: "M15 5l-7 7 7 7",
  forward: "M9 5l7 7-7 7",
  up: "M5 13l7-7 7 7M12 6.5v12.5",
  eye: "M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12zM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  home: "M4 11.5l8-7 8 7M6 10v9h12v-9",
};

export function sign(name: keyof typeof SIGNS): SVGElement {
  return outline(SIGNS[name]);
}

/** The same icon for the page. */
export function icon(kind: EntryKind): SVGElement {
  const svg = outline(OUTLINES[kind]);
  svg.classList.add(kind);
  return svg;
}

function outline(way: string): SVGElement {
  const space = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(space, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("icon");
  const path = document.createElementNS(space, "path");
  path.setAttribute("d", way);
  svg.append(path);
  return svg;
}
