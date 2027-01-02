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
export const OUTLINES: Record<EntryKind, string> = {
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

/** The icons of the looks from the future. They also tell what a leftover contains. */
const PLAIN = {
  ...OUTLINES,
  folder: "M3 6h6l2 2h10v11H3z",
  image: "M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 4M15.500 9h.01",
  document: "M6 3h8l4 4v14H6zM9 12h6M9 16h6",
  audio: "M9 18V6l10-2v12M9 18a2.500 2.500 0 1 1-5 0 2.500 2.500 0 0 1 5 0M19 16a2.500 2.500 0 1 1-5 0 2.500 2.500 0 0 1 5 0",
  video: "M4 6h16v12H4zM10 9.500v5l4.500-2.500z",
  code: "m8 8-4 4 4 4M16 8l4 4-4 4",
  archive: "M4 8h16v12H4zM3 4h18v4H3zM10 12h4",
  cache: "M19 12a7 7 0 1 1-2-5l2 2M19 4v5h-5",
  gear: "M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4",
  user: "M12 11a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7M5 20c0-4 3-6 7-6s7 2 7 6",
  home: "M3 11 12 4l9 7v9H3z",
  clean: "M12 3s7 8 7 12a7 7 0 0 1-14 0c0-4 7-12 7-12",
  up: "M15 5l-7 7 7 7",
};
export type PlainKind = EntryKind | "cache" | "gear" | "user";

/** Icons for buttons. */
const SIGNS = {
  back: "M15 5l-7 7 7 7",
  forward: "M9 5l7 7-7 7",
  up: "M5 13l7-7 7 7M12 6.5v12.5",
  eye: "M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12zM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  info: "M5.500 4.500h13a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2zM14.500 4.500v15",
  files: "M3.500 7.500a2 2 0 0 1 2-2h4l2.200 2.500h6.800a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2zM3.500 11.500h17",
  clean: "M14.500 3.500l-3 8M7.500 11.500h8l1.500 9h-11.500zM9.500 20.500v-3M13 20.500v-3",
  history: "M4 12a8 8 0 1 0 2.600-5.900L4 8.500M4 4v4.500h4.500M12 8v4.500l3 1.800",
  desktop: "M4.500 5h15a1 1 0 0 1 1 1v9.500a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM12 16.500v3M8.500 19.500h7",
  downloads: "M12 4v11M7.500 10.500l4.500 4.500 4.500-4.500M4.500 19.500h15",
  home: "M4 11.5l8-7 8 7M6 10v9h12v-9",
  newFolder: "M3.5 7.5a2 2 0 0 1 2-2h4l2.2 2.5h6.8a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2zM12 10.500v6M9 13.500h6",
  paste: "M9 5.500H7a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-11a2 2 0 0 0-2-2h-2M9 4h6v3.500H9zM12 10.500v6M9.500 14l2.500 2.500 2.500-2.500",
  rename: "M4.500 19.500l.8-3.800L15.800 5.200a2 2 0 0 1 3 3L8.300 18.700zM13.800 7.200l3 3",
  cut: "M8.500 17.500a2.500 2.500 0 1 1-5 0 2.500 2.500 0 1 1 5 0M20.500 17.500a2.500 2.500 0 1 1-5 0 2.500 2.500 0 1 1 5 0M7.500 15.500L16.500 4M16.500 15.500L7.500 4",
  copy: "M10 8.500h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2zM5 15.500a1.500 1.500 0 0 1-1-1.400V6a2 2 0 0 1 2-2h8.100a1.500 1.500 0 0 1 1.400 1",
  discard: "M4.500 6.500h15M9.500 6.500V4h5v2.500M6.500 6.500l.8 12a2 2 0 0 0 2 1.900h5.400a2 2 0 0 0 2-1.900l.8-12M10.500 10.500v6M13.500 10.500v6",
  more: "M5.500 12h.010M12 12h.010M18.500 12h.010",
  settings: PLAIN.gear,
};
export type Sign = keyof typeof SIGNS;

export function sign(name: Sign): SVGElement {
  return outline(SIGNS[name], name in PLAIN ? PLAIN[name as keyof typeof PLAIN] : null);
}

/** The same icon for the page. */
export function icon(kind: EntryKind): SVGElement {
  const svg = outline(OUTLINES[kind], PLAIN[kind]);
  svg.classList.add(kind);
  return svg;
}

/** Only for the looks from the future. */
export function plainIcon(kind: PlainKind, size: number): SVGElement {
  const svg = outline(PLAIN[kind]);
  svg.style.width = svg.style.height = `${size}px`;
  return svg;
}

/** With `plain`, the style sheet shows one of both. */
function outline(way: string, plain: string | null = null): SVGElement {
  const space = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(space, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("icon");
  for (const [d, name] of plain ? [[way, "usual"], [plain, "plain"]] as const : [[way, ""]] as const) {
    const path = document.createElementNS(space, "path");
    path.setAttribute("d", d);
    if (name) path.classList.add(name);
    svg.append(path);
  }
  return svg;
}
