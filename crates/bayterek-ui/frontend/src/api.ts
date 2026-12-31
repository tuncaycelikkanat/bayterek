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

export interface Scan {
  scan: number;
  leftovers: Leftover[];
  skipped: { source: Source; name: string; reason: string }[];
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
