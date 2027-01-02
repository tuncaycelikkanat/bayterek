// Mirrors crates/bayterek-ui/src/view.rs.

export type Source = "flatpak" | "pacman";

export interface Usage {
  bytes: number;
  files: number;
}

export interface Failure {
  code: string;
  detail: string;
}

export interface Leftover {
  source: Source;
  path: string;
  name: string;
  bytes: number;
  cache: Usage;
  config: Usage;
  userData: Usage;
  incomplete: boolean;
  confidence: "high" | "guess";
  evidence: string;
  package: string | null;
  blocked: Failure | null;
}

export type Origin =
  | "installed"
  | "installed-menu"
  | "installed-program"
  | "installed-data"
  | "shortcut"
  | "app"
  | "program"
  | "removed"
  | "not-installed"
  | "plasma"
  | "known"
  | "available"
  | "shared"
  | "bayterek"
  | "unknown";

/** Any directory in the scanned places, for information only. */
export interface Folder {
  path: string;
  name: string;
  place: string;
  group: string;
  origin: Origin;
  package: string | null;
  sameName: boolean;
  removedAt: number | null;
  skipped: string | null;
  /** Position in `leftovers`, if it is one. */
  leftover: number | null;
}

export interface Scan {
  scan: number;
  leftovers: Leftover[];
  folders: Folder[];
  problems: { source: Source; code: string; subject: string; detail: string }[];
}

export interface Action {
  id: number;
  time: string;
  restores: number | null;
  path: string;
  state: "pending" | "done" | "failed";
  code: string;
  detail: string;
  restored: boolean;
  canRestore: boolean;
}

declare global {
  interface Window {
    __TAURI__: {
      core: { invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> };
    };
  }
}

const { invoke } = window.__TAURI__.core;

export const scan = () => invoke<Scan>("scan");
export const trash = (scan: number, item: number) => invoke<number>("trash", { scan, item });
export const history = () => invoke<Action[]>("history");
export const restore = (id: number) => invoke<null>("restore", { id });

/** A folder, a file or something else that the file browser shows. */
export interface Entry {
  name: string;
  kind: "folder" | "file" | "link" | "mount" | "other";
  /** Bytes of a file or entries of a folder. */
  size: number | null;
  /** Seconds since the epoch. */
  modified: number | null;
  mode: number | null;
  /** Where a symbolic link leads to. */
  target: string | null;
  /** It must stay where it is. */
  locked: boolean;
}

export interface Listing {
  listing: number;
  /** The names that lead to it from the home directory. */
  folder: string[];
  entries: Entry[];
  canBack: boolean;
  canForward: boolean;
}

export const openFolder = (listing: number, item: number) => invoke<Listing>("open_folder", { listing, item });
export const openParent = (depth: number) => invoke<Listing>("open_parent", { depth });
/** A folder of the user, like the one for downloads. */
export interface Place {
  /** As in the name of the setting, for example `DOWNLOAD`. */
  kind: string;
  folder: string[];
}
export const places = () => invoke<Place[]>("places");
export const openPlace = (place: number) => invoke<Listing>("open_place", { place });
export const goBack = () => invoke<Listing>("go_back");
export const goForward = () => invoke<Listing>("go_forward");
export const refresh = () => invoke<Listing>("refresh");
export const openScanned = (scan: number, folder: number) => invoke<Listing>("open_scanned", { scan, folder });
export const openFile = (listing: number, item: number) => invoke<null>("open_file", { listing, item });
/** Without an item, these mean the folder itself. */
export const showOutside = (listing: number, item: number | null) => invoke<null>("show_outside", { listing, item });
export const pathOf = (listing: number, item: number | null) => invoke<string>("path_of", { listing, item });
export const picture = (listing: number, item: number) => invoke<ArrayBuffer>("picture", { listing, item });

/** Every change returns this. */
export interface Changed {
  id: number;
  /** The name of the entry now. */
  name: string;
  /** The names that lead to its folder. Only an undo tells them. */
  folder: string[] | null;
}

/** What a change of several entries did. */
export interface Changes {
  done: Changed[];
  /** `position` tells which of the entries it was. */
  failed: { position: number; name: string; error: Failure }[];
}

export interface Change {
  id: number;
  time: string;
  kind: "create" | "rename" | "move" | "copy" | "discard" | "bring-back";
  path: string;
  destination: string | null;
  /** The change that this one took back. */
  undoes: number | null;
  state: "pending" | "done" | "failed";
  code: string;
  detail: string;
  undone: boolean;
  canUndo: boolean;
}

export const createFolder = (listing: number, name: string) => invoke<Changed>("create_folder", { listing, name });
export const rename = (listing: number, item: number, name: string) =>
  invoke<Changed>("rename", { listing, item, name });
export const take = (listing: number, items: number[], copy: boolean) => invoke<null>("take", { listing, items, copy });
/** How many bytes the running copy has. */
export const copied = () => invoke<number>("copied");
export const stopCopy = () => invoke<null>("stop_copy");
/** Into the shown folder, or into one of its folders. */
export const paste = (listing: number, into: number | null) => invoke<Changes>("paste", { listing, into });
/** A folder of the listing, one of `places`, or one on the way to the shown one. */
export type Target = { item: number } | { place: number } | { depth: number };
export const putInto = (listing: number, items: number[], into: Target, copy: boolean) =>
  invoke<Changes>("put_into", { listing, items, into, copy });
/** Makes a folder for the entries. The first change is the folder. */
export const gather = (listing: number, items: number[], name: string) =>
  invoke<Changes>("gather", { listing, items, name });
export interface Size {
  bytes: number;
  files: number;
  folders: number;
  isIncomplete: boolean;
}
/** The shown folder, or one of its folders. A newer call stops an older one. */
export const measure = (listing: number, item: number | null) => invoke<Size>("measure", { listing, item });
export const stopMeasuring = () => invoke<void>("stop_measuring");
export const isOutdated = (listing: number) => invoke<boolean>("is_outdated", { listing });
export const discard = (listing: number, items: number[]) => invoke<Changes>("discard", { listing, items });
/** Takes back changes in this order. */
export const undo = (ids: number[]) => invoke<Changes>("undo", { ids });
export const changes = () => invoke<Change[]>("changes");
