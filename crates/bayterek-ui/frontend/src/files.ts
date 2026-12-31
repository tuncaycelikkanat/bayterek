// The trial of the file browser. It only looks at folders.

import * as api from "./api.js";
import { byId, el, visible } from "./dom.js";
import { type DropItem, type DropKind, Droplets, KINDS, type Way } from "./droplets.js";
import { formatSize, language, t } from "./i18n.js";

/** More drops would be too small to tell apart. */
const MAX_DROPS = 150;

const TYPES: Partial<Record<DropKind, string>> = {
  document: "pdf txt md odt ods odp doc docx xls xlsx ppt pptx rtf tex epub csv log",
  image: "png jpg jpeg gif webp svg bmp tif tiff heic avif ico xcf kra psd raw",
  video: "mp4 mkv webm avi mov wmv m4v mpg mpeg",
  audio: "mp3 flac ogg opus wav m4a aac wma mid",
  code: "rs ts js py c h cpp hpp java kt go rb php sh bash zsh fish lua html css scss json toml yaml yml xml sql ipynb conf ini desktop",
  archive: "zip tar gz xz zst bz2 7z rar iso img deb rpm appimage jar",
};
const KIND_OF = new Map(
  Object.entries(TYPES).flatMap(([kind, endings]) => endings.split(" ").map((ending) => [ending, kind as DropKind])),
);

function kindOf(entry: api.Entry): DropKind {
  if (entry.kind !== "file") return entry.kind;
  return KIND_OF.get(/[^.]\.([^.]+)$/.exec(entry.name)?.[1]?.toLowerCase() ?? "") ?? "other";
}

/** From 0 to 1. Each step means many times more, so small drops stay visible. */
function sizeOf(entry: api.Entry): number {
  if (entry.size === null) return 0.25;
  const most = entry.kind === "folder" ? 1000 : 4 * 1024 ** 3;
  return Math.min(1, Math.log(1 + entry.size) / Math.log(1 + most));
}

const isHidden = (entry: api.Entry) => entry.name.startsWith(".");

export class Files {
  private listing: api.Listing | null = null;
  private chosen: api.Entry | null = null;
  private error: (() => string) | null = null;
  private busy = false;
  private readonly droplets: Droplets;
  private readonly path = byId("files-path");
  private readonly note = byId("files-note");
  private readonly hidden = byId<HTMLInputElement>("files-hidden");
  private readonly speed = byId("files-speed");

  constructor(private readonly failureText: (error: unknown) => string) {
    this.droplets = new Droplets(
      byId<HTMLCanvasElement>("files-water"),
      byId<HTMLCanvasElement>("files-canvas"),
      (index) => this.choose(index),
      () => this.openParent((this.listing?.folder.length ?? 0) - 1),
    );
    this.hidden.onchange = () => {
      this.chosen = null;
      this.draw("refresh");
    };
    setInterval(() => this.showSpeed(), 500);
  }

  /** Opens the home directory the first time. */
  start(): void {
    if (!this.listing) this.openParent(0);
  }

  updateColors(): void {
    this.droplets.updateColors();
  }

  render(): void {
    byId("files-hidden-label").textContent = ` ${t("files.hidden")}`;
    byId("files-canvas").setAttribute("aria-label", t("files.label"));
    byId("files-legend").replaceChildren(...KINDS.map((kind) => el("li", kind, t(`files.kind.${kind}`))));
    const names = [t("files.home"), ...(this.listing?.folder.map(visible) ?? [])];
    this.path.replaceChildren(
      ...names.map((name, depth) => {
        const button = el("button", "", name);
        button.type = "button";
        if (depth === names.length - 1) button.setAttribute("aria-current", "page");
        button.onclick = () => this.openParent(depth);
        return button;
      }),
    );
    this.note.textContent = this.error?.() ?? this.description();
    this.note.classList.toggle("error", this.error !== null);
  }

  private description(): string {
    const { chosen, listing } = this;
    if (!chosen) {
      const hidden = listing?.entries.filter(isHidden).length ?? 0;
      return listing ? t("files.count", { count: listing.entries.length, hidden }) : "";
    }
    const parts = [visible(chosen.name), t(`files.kind.${kindOf(chosen)}`)];
    if (chosen.kind === "file" && chosen.size !== null) parts.push(formatSize(chosen.size));
    return parts.join(" · ");
  }

  private choose(index: number | null): void {
    const { listing } = this;
    const entry = index === null ? undefined : listing?.entries[index];
    if (!listing || !entry || index === null) return;
    if (entry.kind === "folder") {
      void this.load(() => api.openFolder(listing.listing, index), { into: index });
      return;
    }
    this.chosen = entry;
    this.error = null;
    this.render();
  }

  private openParent(depth: number): void {
    const folder = this.listing?.folder ?? [];
    if (depth < 0) return;
    // The drop that we come out of.
    const way: Way = depth < folder.length ? { outOf: `/${folder.slice(0, depth + 1).join("/")}` } : "refresh";
    void this.load(() => api.openParent(depth), way);
  }

  /** Loads one folder at a time. After an error, the old one stays. */
  private async load(open: () => Promise<api.Listing>, way: Way): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      this.listing = await open();
      this.chosen = this.error = null;
      this.draw(way);
    } catch (error) {
      this.error = () => this.failureText(error);
    }
    this.busy = false;
    this.render();
  }

  /** Folders come first and are nearest to the center. */
  private draw(way: Way): void {
    const { listing } = this;
    if (!listing) return;
    const all = listing.entries
      .map((entry, index) => ({ entry, index }))
      .filter(({ entry }) => this.hidden.checked || !isHidden(entry))
      .sort(
        (a, b) =>
          Number(b.entry.kind === "folder") - Number(a.entry.kind === "folder") ||
          Number(isHidden(a.entry)) - Number(isHidden(b.entry)) ||
          a.entry.name.localeCompare(b.entry.name, language(), { numeric: true }),
      );
    const drawn = all.length > MAX_DROPS ? all.slice(0, MAX_DROPS - 1) : all;
    const items: DropItem[] = drawn.map(({ entry, index }) => ({
      index,
      key: entry.name,
      label: visible(entry.name),
      kind: kindOf(entry),
      size: sizeOf(entry),
      hidden: isHidden(entry),
    }));
    if (all.length > drawn.length) {
      const label = `+${all.length - drawn.length}`;
      // No file name can contain a slash.
      items.push({ index: null, key: "/", label, kind: "other", size: 1, hidden: false });
    }
    const { folder } = listing;
    const key = folder.map((name) => `/${name}`).join("");
    this.droplets.show({ key, label: visible(folder.at(-1) ?? "~"), items }, way);
  }

  /** Only for the trial. */
  private showSpeed(): void {
    const speed = this.droplets.speed();
    const work = new Intl.NumberFormat(language(), { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    const text = speed
      ? t("files.speed", { frames: Math.round(speed.frames), work: work.format(speed.work) })
      : t("files.resting");
    if (this.speed.textContent !== text) this.speed.textContent = text;
  }
}
