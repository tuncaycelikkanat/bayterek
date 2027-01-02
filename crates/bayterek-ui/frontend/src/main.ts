import * as api from "./api.js";
import { diagram } from "./diagram.js";
import { type Child, announce, byId, el, visible } from "./dom.js";
import { Files } from "./files.js";
import { Graph, type Kind } from "./graph.js";
import { type PlainKind, plainIcon, sign } from "./kinds.js";
import { THEMES, type Theme, floating, isTheme } from "./looks.js";
import { showMenu } from "./menu.js";
import { Pool, type PoolScene, View } from "./pool.js";
import { type Key, fold, formatSize, language, setLanguage, t, tCode } from "./i18n.js";

const ui = {
  tabs: { folders: byId("tab-folders"), files: byId("tab-files"), history: byId("tab-history") },
  views: { folders: byId("folders"), files: byId("files"), history: byId("history") },
  scan: byId<HTMLButtonElement>("scan"),
  language: byId<HTMLSelectElement>("language"),
  theme: byId<HTMLSelectElement>("theme"),
  message: byId("message"),
  search: byId<HTMLInputElement>("search"),
  status: byId<HTMLSelectElement>("status"),
  place: byId<HTMLSelectElement>("place"),
  list: byId("list"),
  found: byId("found"),
  detail: byId("detail"),
  graph: byId<HTMLCanvasElement>("graph-canvas"),
  graphAll: byId<HTMLButtonElement>("graph-all"),
  confirm: byId<HTMLDialogElement>("confirm"),
  confirmBody: byId("confirm-body"),
  confirmYes: byId<HTMLButtonElement>("confirm-yes"),
  confirmNo: byId<HTMLButtonElement>("confirm-no"),
};

type Tab = keyof typeof ui.tabs;

const HISTORY_PAGE = 200;

const state = {
  tab: "folders" as Tab,
  busy: null as Key | null,
  scan: null as api.Scan | null,
  /** Position in the folders of the scan. */
  selected: null as number | null,
  /** Null until it is loaded, and again when it is out of date. */
  history: null as api.Action[] | null,
  /** What the file browser changed. Loaded together with the history. */
  changes: [] as api.Change[],
  /** Stops a failed load from being repeated until the user asks again. */
  historyFailed: false,
  /** How many rows of the history exist. Thousands of them would block the window. */
  historyRows: HISTORY_PAGE,
  /** Rebuilt on every render, so that it follows the language. */
  message: null as { error: boolean; text: () => string } | null,
  /** The other folders are below the leftovers. In some looks they wait for a click. */
  othersShown: false,
};

function failureText(error: unknown): string {
  if (typeof error !== "object" || error === null || typeof (error as Partial<api.Failure>).code !== "string") {
    return `${t("error.unknown")} ${visible(String(error))}`;
  }
  const { code, detail } = error as api.Failure;
  const text = tCode("error", code);
  return detail ? `${text} (${visible(detail)})` : text;
}

/** Runs one command at a time and shows its error, if any. */
async function run(busy: Key, work: () => Promise<void>): Promise<void> {
  if (state.busy) return;
  const before = document.activeElement;
  state.busy = busy;
  state.message = null;
  render();
  try {
    await work();
  } catch (error) {
    state.message = { error: true, text: () => failureText(error) };
  }
  state.busy = null;
  render();
  // Rendering may have removed or disabled the element that had the focus.
  if (document.activeElement === document.body) {
    if (!ui.message.textContent && before instanceof HTMLElement) before.focus();
    if (document.activeElement === document.body) (ui.message.textContent ? ui.message : ui.tabs[state.tab]).focus();
  }
  showHistory();
}

/** Loads the history if it is visible. A running command calls this again. */
function showHistory(): void {
  if (state.tab === "history" && !state.history && !state.busy && !state.historyFailed) {
    const { message } = state;
    void run("loading", async () => {
      state.historyFailed = true;
      state.changes = await api.changes();
      state.history = await api.history();
      state.historyFailed = false;
      state.message = message;
    });
  }
}

async function loadScan(): Promise<void> {
  state.scan = null;
  state.selected = null;
  state.scan = await api.scan();
}

const scan = () => run("scan.running", loadScan);

function startScan(): Promise<void> {
  state.tab = "folders";
  return scan();
}

/** Moves files, then scans again. Shows the result of both if both matter. */
async function change(busy: Key, move: () => Promise<unknown>, success: () => string): Promise<void> {
  await run(busy, async () => {
    let result = { error: false, text: success };
    try {
      await move();
    } catch (error) {
      result = { error: true, text: () => failureText(error) };
    }
    // Whatever happened, the old lists are no longer right.
    state.history = null;
    try {
      await loadScan();
    } catch (error) {
      const { text } = result;
      result = { error: true, text: () => `${text()}\n${failureText(error)}` };
    }
    state.message = result;
  });
}

const moveToTrash = (number: number, item: number, name: string) =>
  change("trash.running", () => api.trash(number, item), () => t("trash.done", { name }));

const restore = (action: api.Action) =>
  change("restore.running", () => api.restore(action.id), () => t("restore.done", { path: visible(action.path) }));

function askToTrash(number: number, item: number, leftover: api.Leftover): void {
  ui.confirmBody.replaceChildren(
    el("p", "path", visible(leftover.path)),
    facts(leftover),
    ...warnings(leftover),
    el("p", "muted", t("confirm.note")),
  );
  ui.confirmYes.onclick = () => {
    ui.confirm.close();
    void moveToTrash(number, item, visible(leftover.name));
  };
  ui.confirm.showModal();
  ui.confirmNo.focus();
  // With large text, the focus would scroll past the question.
  ui.confirm.scrollTop = 0;
}

function contents(leftover: api.Leftover): string {
  const kinds = (["cache", "config", "userData"] as const)
    .filter((kind) => leftover[kind].files > 0)
    .map((kind) => `${t(`kind.${kind}`)}: ${formatSize(leftover[kind].bytes)}`);
  return kinds.join(", ") || t("detail.contents.none");
}

function facts(leftover: api.Leftover): HTMLElement {
  const size = formatSize(leftover.bytes);
  const rows: [Key, string][] = [
    ["detail.size", leftover.incomplete ? t("detail.size.incomplete", { size }) : size],
    ["detail.contents", contents(leftover)],
    ["detail.source", t(`source.${leftover.source}`)],
    ["detail.confidence", t(`confidence.${leftover.confidence}`)],
    ["detail.reason", tCode("evidence", leftover.evidence, { package: leftover.package ?? "" })],
  ];
  return definitions(rows);
}

const definitions = (rows: [Key, string][]) =>
  el("dl", "", ...rows.flatMap(([key, value]) => [el("dt", "", t(key)), el("dd", "", value)]));

function warnings(leftover: api.Leftover): HTMLElement[] {
  const keys: Key[] = [];
  if (leftover.userData.files > 0) keys.push("warning.userData");
  if (leftover.incomplete) keys.push("warning.incomplete");
  return keys.map((key) => el("p", "warning", `⚠ ${t(key)}`));
}

function renderList(scan: api.Scan): Child[] {
  const items: Child[] = scan.problems.map((problem) => {
    const reason = tCode("problem", problem.code, { subject: visible(problem.subject) });
    const text = t("problem", { source: t(`source.${problem.source}`), reason });
    return el("p", "warning", `⚠ ${text}${problem.detail ? ` (${visible(problem.detail)})` : ""}`);
  });
  if (scan.problems.length > 0) items.push(el("p", "", t("list.incomplete")));
  else if (scan.leftovers.length === 0) items.push(el("p", "", t("list.empty")));
  const shown = scan.folders
    .map((folder, index) => ({ folder, index }))
    .filter(({ folder }) => matches(folder))
    .sort((a, b) => a.folder.name.localeCompare(b.folder.name, language()));
  const leftovers = shown.filter(({ folder }) => folder.leftover !== null);
  const others = shown.filter(({ folder }) => folder.leftover === null);
  if (shown.length === 0 && scan.folders.length > 0) items.push(el("p", "", t("list.noMatch")));
  for (const [key, group] of [
    ["list.leftovers", leftovers],
    ["list.others", others],
  ] as const) {
    if (group.length === 0) continue;
    items.push(el("h3", "", t(key, { count: group.length })));
    if (key === "list.others" && floating() && !isFiltered()) {
      const button = el("button", "more", t(key, { count: group.length }));
      button.type = "button";
      button.setAttribute("aria-expanded", String(state.othersShown));
      button.onclick = () => {
        state.othersShown = !state.othersShown;
        render();
        ui.list.querySelector<HTMLElement>(".more")?.focus();
      };
      items.push(button);
      if (!state.othersShown && !group.some(({ index }) => index === state.selected)) continue;
    }
    items.push(...group.map(({ folder, index }) => renderItem(scan, folder, index)));
  }
  return items;
}

/** All kinds of evidence for an installed package have the same status. */
function statusOf(folder: api.Folder): string {
  if (folder.leftover !== null) return "leftover";
  return folder.origin.startsWith("installed-") ? "installed" : folder.origin;
}

function matches(folder: api.Folder): boolean {
  if (ui.status.value && ui.status.value !== statusOf(folder)) return false;
  if (ui.place.value && ui.place.value !== folder.place) return false;
  const text = fold(`${folder.place}/${folder.name} ${folder.package ?? ""}`);
  return fold(ui.search.value)
    .split(/\s+/)
    .every((word) => text.includes(word));
}

const isFiltered = () => ui.search.value.trim() !== "" || ui.status.value !== "" || ui.place.value !== "";

const items = () => [...ui.list.querySelectorAll<HTMLButtonElement>(".item")];

function select(index: number | null): void {
  state.selected = index;
  render();
  ui.list.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
}

/** Tab reaches the list once. The arrow keys move inside it. */
function enterList(item: HTMLButtonElement | undefined): void {
  if (!item) return;
  for (const other of items()) other.tabIndex = other === item ? 0 : -1;
  item.focus();
}

function renderItem(scan: api.Scan, folder: api.Folder, index: number): HTMLElement {
  const leftover = folder.leftover === null ? undefined : scan.leftovers[folder.leftover];
  const note = leftover ? `${t(`confidence.${leftover.confidence}`)} · ` : "";
  const button = el(
    "button",
    leftover ? "item leftover" : "item",
    ...(floating() ? [plainIcon(leftover ? contentOf(leftover) : "folder", 16)] : []),
    el("span", "name", visible(folder.name)),
    el("span", "bytes", leftover ? formatSize(leftover.bytes) : ""),
    el("span", "note", `${note}${tCode("status", statusOf(folder))} · ${visible(folder.place)}`),
  );
  button.type = "button";
  button.setAttribute("aria-current", String(index === state.selected));
  button.onclick = () => {
    select(index);
    // Rendering replaced the button that had the focus.
    ui.list.querySelector<HTMLElement>('[aria-current="true"]')?.focus();
  };
  return button;
}

/** Fills a filter with the values that occur, and keeps the choice. */
function renderFilter(filter: HTMLSelectElement, values: string[], label: (value: string) => string): void {
  const chosen = filter.value;
  const all = [...new Set(values)].sort((a, b) => label(a).localeCompare(label(b), language()));
  filter.replaceChildren(
    ...["", ...all].map((value) => {
      const option = el("option", "", value ? label(value) : t("filter.all"));
      option.value = value;
      return option;
    }),
  );
  filter.value = all.includes(chosen) ? chosen : "";
}

function originText(folder: api.Folder): string {
  const named = folder.origin === "installed" || folder.origin === "removed";
  const code = named && !folder.sameName ? `${folder.origin}.similar` : folder.origin;
  return tCode("origin", code, { package: visible(folder.package ?? "") });
}

/** Counts the folders by status while none is selected. */
function summary(scan: api.Scan): Child[] {
  const counts = new Map<string, number>();
  for (const status of scan.folders.map(statusOf)) counts.set(status, (counts.get(status) ?? 0) + 1);
  const rows = [...counts].sort((a, b) => b[1] - a[1]);
  return [
    el("h2", "", t("summary", { count: scan.folders.length })),
    el("dl", "counts", ...rows.flatMap(([status, count]) => [el("dt", "", tCode("status", status)), el("dd", "", String(count))])),
    el("p", "muted", t("detail.empty")),
  ];
}

/** The most precious of its contents. */
const contentOf = (leftover: api.Leftover): PlainKind =>
  leftover.userData.files > 0 || leftover.incomplete ? "user" : leftover.config.files > 0 ? "gear" : "cache";

const contentKeys = { user: "kind.userData", gear: "kind.config", cache: "kind.cache" } as const;

/** The details in the looks from the future. */
function renderShort(scan: api.Scan): Child[] {
  const folder = state.selected === null ? undefined : scan.folders[state.selected];
  const leftover = folder?.leftover == null ? undefined : scan.leftovers[folder.leftover];
  if (!folder) {
    const again = el("button", "primary", t("scan"));
    again.type = "button";
    again.disabled = state.busy !== null;
    again.onclick = () => void startScan();
    return [
      el("h2", "", t("tab.folders")),
      el("p", "path", t("clean.unchosen")),
      definitions([
        ["clean.type", t("clean.kind")],
        ["detail.size", formatSize(scan.leftovers.reduce((sum, { bytes }) => sum + bytes, 0))],
        ["files.within", t("clean.count", { count: scan.leftovers.length })],
      ]),
      again,
    ];
  }
  const title = el("h2", "", visible(folder.name));
  title.tabIndex = -1;
  const head = [title, el("p", "path", visible(folder.path))];
  if (!leftover) return [...head, ...folderDetail(folder), lookInside(scan, state.selected ?? 0)];
  const size = formatSize(leftover.bytes);
  const button = trashButton(scan.scan, folder.leftover!, leftover);
  const content = contentOf(leftover);
  return [
    ...head,
    definitions([
      ["clean.type", t(contentKeys[content as keyof typeof contentKeys])],
      ["detail.size", leftover.incomplete ? t("detail.size.incomplete", { size }) : size],
      ["detail.confidence", t(`confidence.${leftover.confidence}`)],
      ["clean.source", tCode("evidence", leftover.evidence, { package: leftover.package ?? "" })],
    ]),
    ...warnings(leftover).map(({ textContent }) => el("div", "warn", textContent ?? "")),
    ...(leftover.blocked ? [el("div", "warn", failureText(leftover.blocked))] : []),
    button,
  ];
}

function renderDetail(scan: api.Scan): Child[] {
  if (floating()) return renderShort(scan);
  const folder = state.selected === null ? undefined : scan.folders[state.selected];
  if (!folder) return scan.folders.length > 0 ? summary(scan) : [];
  const title = el("h2", "", visible(folder.name));
  title.tabIndex = -1;
  const head = [title, el("p", "path", visible(folder.path)), lookInside(scan, state.selected ?? 0)];
  const leftover = folder.leftover === null ? undefined : scan.leftovers[folder.leftover];
  if (folder.leftover === null || !leftover) return [...head, ...folderDetail(folder), ...relations(scan, folder)];
  return [...head, ...leftoverDetail(scan.scan, folder.leftover, leftover), ...relations(scan, folder)];
}

/** The program that the origin of a folder names. */
function programOf(folder: api.Folder): { title: string; notes: string[] } {
  if (folder.origin === "unknown") return { title: t("relations.unknown"), notes: [] };
  if (folder.origin === "plasma") return { title: t("relations.kde"), notes: [] };
  if (folder.origin === "shared" || folder.origin === "bayterek") {
    return { title: tCode("status", folder.origin), notes: [] };
  }
  const notes = [tCode("status", folder.origin.startsWith("installed-") ? "installed" : folder.origin)];
  if (folder.removedAt !== null) {
    const date = new Date(folder.removedAt * 1000).toLocaleDateString(language());
    notes.push(t("relations.removed", { date }));
  }
  return { title: visible(folder.package ?? folder.group), notes };
}

/** Shows the program of a folder and the other folders with the same name. */
function relations(scan: api.Scan, folder: api.Folder): Child[] {
  const group = scan.folders
    .map((other, index) => ({ other, index }))
    .filter(({ other }) => other.group === folder.group);
  const open = (index: number) => {
    select(index);
    // The old detail is gone, so the focus goes to the new one.
    ui.detail.querySelector<HTMLElement>("h2")?.focus();
  };
  const program = programOf(folder);
  const others = group.filter(({ other }) => other !== folder);
  const links = others.map(({ other, index }) => {
    const button = el("button", "", `${visible(other.place)}/${visible(other.name)}`);
    button.type = "button";
    button.onclick = () => open(index);
    return el("li", "", button, ` ${tCode("status", statusOf(other))}`);
  });
  return [
    el("h3", "", t("relations")),
    el("p", "", [program.title, ...program.notes].join(" · ")),
    links.length > 0 ? el("ul", "links", ...links) : el("p", "muted", t("relations.none")),
    diagram(
      program,
      group.map(({ other, index }) => ({
        title: visible(other.name),
        note: visible(other.place),
        sure: other.sameName && other.package === folder.package,
        selected: other === folder,
        open: () => open(index),
      })),
    ),
    el("p", "muted legend", el("span", "", `━ ${t("relations.sure")}`), el("span", "", `┅ ${t("relations.unsure")}`)),
  ];
}

function folderDetail(folder: api.Folder): Child[] {
  const rows: [Key, string][] = [["detail.origin", originText(folder)]];
  // For these origins, the reason would say the same again.
  if (folder.skipped && !["app", "plasma"].includes(folder.origin)) {
    rows.push(["detail.notLeftover", tCode("skip", folder.skipped)]);
  }
  const byName = folder.origin.startsWith("installed") || ["shortcut", "program", "removed", "known", "available"].includes(folder.origin);
  return [
    definitions(rows),
    ...(byName ? [el("p", "muted note", t("info.name"))] : []),
    el("p", "muted note", t("info.only")),
  ];
}

function trashButton(number: number, item: number, leftover: api.Leftover): HTMLElement {
  const button = el("button", "primary", t("trash"));
  button.type = "button";
  button.disabled = state.busy !== null || leftover.blocked !== null;
  button.onclick = () => askToTrash(number, item, leftover);
  return button;
}

function leftoverDetail(number: number, item: number, leftover: api.Leftover): Child[] {
  const button = trashButton(number, item, leftover);
  return [
    facts(leftover),
    ...warnings(leftover),
    ...(leftover.blocked ? [el("p", "warning", `⚠ ${failureText(leftover.blocked)}`)] : []),
    button,
    el("p", "muted note", t("confidence.note")),
  ];
}

/** A row of the history. */
interface Entry {
  what: string;
  path: string;
  result: string;
  undo: (() => Promise<void>) | null;
  undoLabel: Key;
}

/** Takes back a change of the file browser from the history. */
const undo = (change: api.Change) =>
  run("undo.running", async () => {
    try {
      const { failed } = await api.undo([change.id]);
      if (failed[0]) throw failed[0].error;
      files.tookBack(change.id);
    } finally {
      state.history = null;
    }
    state.message = { error: false, text: () => t("files.undone", { what: `${t(`history.${change.kind}`)} (${visible(change.path)})` }) };
  });

function renderHistory(): Child[] {
  // Without its rows, the view scrolls to the top. That must not add rows.
  ui.views.history.onscroll = null;
  if (!state.history || state.tab !== "history") return [];
  if (state.history.length + state.changes.length === 0) return [el("p", "", t("history.empty"))];
  const head = (["history.time", "history.action", "history.path", "history.state"] as const).map((key) =>
    el("th", "", t(key)),
  );
  const body = el("tbody");
  const entries = historyEntries(state.history, state.changes);
  const fill = () => {
    const next = entries.slice(body.rows.length, state.historyRows);
    body.append(...next.map(({ time, read }) => historyRow(time, read())));
  };
  fill();
  // More rows come when somebody scrolls down to them.
  const { history } = ui.views;
  history.onscroll = () => {
    if (body.rows.length === entries.length || history.scrollTop + 2 * history.clientHeight < history.scrollHeight) return;
    state.historyRows = body.rows.length + HISTORY_PAGE;
    fill();
  };
  return [el("table", "", el("thead", "", el("tr", "", ...head, el("th", "", el("span", "spoken", t("files.more"))))), body)];
}

/** Both histories together, the newest first. `read` makes the texts of a row. */
function historyEntries(history: api.Action[], changes: api.Change[]): { time: string; read: () => Entry }[] {
  const numbered = new Map(changes.map((change) => [change.id, change]));
  const entries = [
    ...history.map((action) => ({ time: action.time, read: () => actionEntry(action) })),
    ...changes.map((change) => ({ time: change.time, read: () => changeEntry(change, numbered) })),
  ];
  // Both lists are in order, so equal times keep their order, too.
  return entries.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0)).reverse();
}

function actionEntry(action: api.Action): Entry {
  const kind = action.restores === null ? "trash" : "restore";
  const actionKey: Key = action.state === "done" ? `history.${kind}` : `history.${kind}.failed`;
  const result =
    action.state === "failed"
      ? t("state.failed", { reason: failureText(action) })
      : t(action.restored ? "state.restored" : `state.${action.state}`);
  return {
    what: `${action.id}. ${t(actionKey, { id: action.restores ?? "" })}`,
    path: visible(action.path),
    result,
    undo: action.canRestore ? () => restore(action) : null,
    undoLabel: "restore",
  };
}

function changeEntry(change: api.Change, changes: ReadonlyMap<number, api.Change>): Entry {
  // A stopped copy left it, and nobody wants it back.
  const isPart = change.kind === "discard" && /\/\.bayterek-copy-\d+(\.test)?$/.test(change.path);
  const kind = t(isPart ? "history.part" : `history.${change.kind}`);
  // Tells what was taken back. The path tells where the entry is now.
  const source = change.undoes === null ? undefined : changes.get(change.undoes);
  return {
    what: source ? t("history.undo", { kind: t(`history.${source.kind}`) }) : kind,
    path: visible(change.path) + (change.destination === null ? "" : ` → ${visible(change.destination)}`),
    result:
      change.state === "failed"
        ? t("state.failed", { reason: failureText(change) })
        : t(change.undone ? "state.undone" : `state.${change.state}`),
    undo: change.canUndo && !isPart ? () => undo(change) : null,
    undoLabel: "undo",
  };
}

function historyRow(time: string, entry: Entry): HTMLElement {
  const last = el("td");
  if (entry.undo) {
    const button = el("button", "", t(entry.undoLabel));
    button.type = "button";
    // All buttons of the column have the same text.
    button.setAttribute("aria-label", `${t(entry.undoLabel)}: ${entry.what}, ${entry.path}`);
    button.disabled = state.busy !== null;
    button.onclick = () => void entry.undo?.();
    last.append(button);
  }
  return el(
    "tr",
    "",
    el("td", "", new Date(time).toLocaleString(language(), { dateStyle: "medium", timeStyle: "short" })),
    el("td", "", entry.what),
    el("td", "path", entry.path),
    el("td", "", entry.result),
    last,
  );
}

/** Shows what the last scan says about a folder of the file browser. */
function explain(names: string[]): Child[] {
  const head = el("h3", "", t("files.origin"));
  const { scan } = state;
  if (!scan) return [head, el("p", "muted note", t(state.busy ? "files.origin.waiting" : "list.failed"))];
  for (let depth = names.length; depth > 0; depth -= 1) {
    const path = ["~", ...names.slice(0, depth)].join("/");
    const index = scan.folders.findIndex((folder) => `${folder.place}/${folder.name}` === path);
    const folder = scan.folders[index];
    if (!folder) continue;
    const button = el("button", "", t("files.showScanned"));
    button.type = "button";
    button.onclick = () => {
      state.tab = "folders";
      select(index);
      ui.detail.querySelector<HTMLElement>("h2")?.focus();
    };
    return [
      head,
      ...(depth < names.length ? [el("p", "muted", t("files.origin.inside", { path: visible(path) }))] : []),
      el("p", "", originText(folder)),
      el("p", "muted note", t("info.only")),
      button,
    ];
  }
  return [];
}

/** Opens a scanned folder in the file browser. */
function lookInside(scan: api.Scan, index: number): HTMLElement {
  const button = el("button", "", t("files.look"));
  button.type = "button";
  button.onclick = () => openInside(scan, index);
  return el("p", "look", button);
}

function openInside(scan: api.Scan, index: number): void {
  state.tab = "files";
  state.message = null;
  render();
  files.openScanned(scan.scan, index);
  byId("files-list").focus();
}

/** The water of the looks from the future. All views share it. */
const pool = Pool.create(byId("pool"), () => applyTheme(THEMES[storedTheme()].dark ? "dark" : "light"));

const files = new Files({
  pool,
  failureText,
  explain,
  show: () => {
    if (state.tab === "files") return;
    state.tab = "files";
    state.message = null;
    render();
  },
  changed: () => {
    state.history = null;
    if (state.tab === "history") showHistory();
  },
});
const graph = new Graph(ui.graph, select);
/** The leftovers as drops. */
const cleanup =
  pool &&
  new View(pool, {
    select,
    open: (index) => {
      if (state.scan) openInside(state.scan, index);
    },
    up: () => openHome(),
    menu: (index) => select(index),
    showRest: () => enterList(items()[0]),
    canTake: () => false,
    put: () => {},
    carry: () => {},
    drop: () => {},
    resized: () => renderPool(state.scan, true),
  });
let pooled = "";

/** Shows the leftovers in the looks from the future. */
function renderPool(scan: api.Scan | null, isNew = false): void {
  pool?.setFront(state.tab === "files" ? files.view : state.tab === "folders" ? cleanup : null);
  if (!cleanup || !pool || !floating()) return;
  cleanup.canvas.setAttribute("aria-label", t(state.tab === "files" ? "files.label" : "graph.label"));
  // While it scans again, the old drops stay.
  if (scan || !state.busy) {
    const all = (scan?.folders ?? []).flatMap((folder, index) => (folder.leftover === null ? [] : [{ folder, index, leftover: scan!.leftovers[folder.leftover]! }]));
    const rest = all.length > pool.capacity() ? all.length - pool.capacity() + 1 : 0;
    const shown = all.slice(0, all.length - rest);
    const scene: PoolScene = {
      key: "cleanup",
      label: t("tab.folders"),
      note: t("clean.count", { count: all.length }),
      items: shown.map(({ folder, index, leftover }) => ({
        index,
        key: `${folder.place}/${folder.name}`,
        label: visible(folder.name),
        kind: contentOf(leftover),
        radius: 20 + Math.min(18, Math.log2(1 + leftover.bytes / 1e6) * 1.55),
        note: formatSize(leftover.bytes),
        hidden: false,
        locked: true,
        version: "",
      })),
    };
    if (rest > 0) scene.items.push({ index: null, key: "/", label: `+${rest}`, kind: "other", radius: 30, note: "", hidden: false, locked: true, version: "" });
    const now = JSON.stringify(scene);
    if (isNew || now !== pooled) cleanup.show(scene, "refresh");
    pooled = now;
  }
  cleanup.select(new Set(state.selected === null ? [] : [state.selected]), state.selected);
  const found = scan?.folders.flatMap((folder, index) => (matches(folder) ? [index] : []));
  cleanup.highlight(found && isFiltered() ? new Set(found) : null);
}

/** The four looks at the bottom, and what the looks do not show in the side bar. */
function renderLooks(): void {
  const names = (Object.keys(THEMES) as Theme[]).filter((name) => THEMES[name].look !== "flow");
  byId("looks").setAttribute("aria-label", t("theme"));
  byId("looks").replaceChildren(
    ...names.map((name, at) => {
      const button = el("button", "", `${at + 1} ${t(`theme.${name}`)}`);
      button.type = "button";
      button.setAttribute("aria-pressed", String(THEMES[name].look === floating()));
      button.onclick = () => chooseTheme(name);
      return button;
    }),
  );
  const more = byId("settings-menu");
  more.title = t("settings");
  more.setAttribute("aria-label", t("settings"));
  more.onclick = () => {
    const { right, top } = more.getBoundingClientRect();
    showMenu(right + 10, top, [
      ...(["light", "dark"] as const).map((name) => ({ label: `${t("theme")}: ${t(`theme.${name}`)}`, run: () => chooseTheme(name) })),
      null,
      ...(["tr", "en"] as const).map((name) => ({ label: name === "tr" ? "Türkçe" : "English", run: () => chooseLanguage(name) })),
    ]);
  };
  const up = byId("clean-up");
  up.title = t("files.home");
  up.setAttribute("aria-label", t("files.home"));
  byId("clean-title").textContent = t("tab.folders");
}

function openHome(): void {
  byId("files-places").querySelector("button")?.click();
}
/** What the details were made from. Screen readers would read new ones again. */
let drawnDetail: unknown[] = [];
/** How far the history was scrolled when it was last shown. */
let historyTop = 0;
/** The scan that the graph shows now. */
let drawn: api.Scan | null = null;

function kindOf(folder: api.Folder): Kind {
  const status = statusOf(folder);
  if (status === "leftover" || status === "unknown") return status;
  return ["installed", "app", "program", "bayterek"].includes(status) ? "installed" : "known";
}

function renderGraph(scan: api.Scan | null): void {
  ui.graph.setAttribute("aria-label", t("graph.label"));
  byId("graph-legend").replaceChildren(
    ...(["installed", "known", "unknown", "leftover"] as const).map((kind) => el("li", kind, t(`graph.${kind}`))),
  );
  if (scan !== drawn) {
    drawn = scan;
    const folders = scan?.folders ?? [];
    graph.setFolders(
      folders.map((folder) => ({
        name: visible(folder.name),
        place: visible(folder.place),
        group: folder.group,
        kind: kindOf(folder),
      })),
    );
  }
  const found = scan?.folders.flatMap((folder, index) => (matches(folder) ? [index] : []));
  graph.highlight(found && isFiltered() ? new Set(found) : null);
  graph.select(state.selected);
  byId("graph-hint").textContent = t("graph.hint");
  ui.graphAll.textContent = t("graph.all");
  ui.graphAll.hidden = state.selected === null;
}

const THEME_KEY = "theme";

/** The page is light unless the user chose another theme. */
function applyTheme(theme: Theme): void {
  const { dark } = THEMES[theme];
  const look = pool ? THEMES[theme].look : "flow";
  const isOther = floating() !== null || look !== "flow";
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.documentElement.dataset.look = look;
  ui.theme.value = theme;
  // Its files may not be there yet, so it must come first.
  pool?.setLook(floating());
  graph.updateColors();
  files.updateColors();
  drawnDetail = [];
  pooled = "";
  if (isOther) render();
}

const storedTheme = (): Theme => {
  const name = localStorage.getItem(THEME_KEY);
  return isTheme(name) ? name : "light";
};

function chooseTheme(theme: Theme): void {
  const focused = document.activeElement?.parentElement?.id === "looks";
  localStorage.setItem(THEME_KEY, theme);
  applyTheme(theme);
  if (focused) byId("looks").querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
}

function chooseLanguage(name: string): void {
  setLanguage(name);
  render();
}

function render(): void {
  document.documentElement.lang = language();
  for (const tab of ["folders", "files", "history"] as const) {
    ui.tabs[tab].querySelector("span")!.textContent = ui.tabs[tab].title = t(`tab.${tab}`);
    ui.tabs[tab].setAttribute("aria-current", String(state.tab === tab));
    ui.views[tab].hidden = state.tab !== tab;
  }
  ui.scan.textContent = t("scan");
  ui.scan.disabled = state.busy !== null;
  ui.language.value = language();
  byId("language-label").textContent = `${t("language")} `;
  byId("places-title").textContent = t("files.places");
  byId("theme-label").textContent = `${t("theme")} `;
  for (const option of ui.theme.options) option.textContent = t(`theme.${option.value as Theme}`);
  byId("confirm-title").textContent = t("confirm.title");
  ui.confirmNo.textContent = t("confirm.no");
  ui.confirmYes.textContent = t("confirm.yes");

  const message = state.busy ? { error: false, text: () => t(state.busy!) } : state.message;
  const text = message?.text() ?? "";
  // It is never hidden, because screen readers miss the text of what just appears.
  announce(ui.message, text);
  ui.message.className = message?.error ? "error" : "";

  const { scan } = state;
  byId("search-label").textContent = t("search");
  ui.search.placeholder = t(floating() ? "search.short" : "search.hint");
  byId("status-label").textContent = t("filter.status");
  byId("place-label").textContent = t("filter.place");
  if (scan) {
    renderFilter(ui.status, scan.folders.map(statusOf), (value) => tCode("status", value));
    renderFilter(ui.place, scan.folders.map((folder) => folder.place), visible);
  }
  ui.list.replaceChildren(...(scan ? renderList(scan) : state.busy ? [] : [el("p", "", t("list.failed"))]));
  const reachable = items();
  const first = reachable.find((item) => item.getAttribute("aria-current") === "true") ?? reachable[0];
  for (const item of reachable) item.tabIndex = item === first ? 0 : -1;
  const detail = [scan, state.selected, state.busy, language()];
  if (detail.some((value, index) => value !== drawnDetail[index])) {
    drawnDetail = detail;
    ui.detail.replaceChildren(...(scan ? renderDetail(scan) : []));
  }
  renderLooks();
  announce(ui.found, scan && isFiltered() ? t("files.found", { count: reachable.length }) : "");
  renderGraph(scan);
  files.render();
  renderPool(scan);
  const { history } = ui.views;
  // The rows are gone while they load again, and the place should stay.
  if (history.querySelector("table")) historyTop = history.scrollTop;
  history.replaceChildren(...renderHistory());
  if (history.querySelector("table")) history.scrollTop = historyTop;
}

ui.scan.onclick = () => void startScan();
byId("clean-up").onclick = openHome;
ui.tabs.folders.onclick = () => {
  state.tab = "folders";
  render();
};
ui.tabs.files.onclick = () => {
  state.tab = "files";
  // The browser has its own news, and this would stay above them.
  state.message = null;
  render();
  files.start();
};
ui.tabs.history.onclick = () => {
  state.tab = "history";
  state.history = null;
  state.historyFailed = false;
  state.historyRows = HISTORY_PAGE;
  ui.views.history.scrollTop = historyTop = 0;
  render();
  showHistory();
};
ui.language.onchange = () => chooseLanguage(ui.language.value);
ui.theme.onchange = () => chooseTheme(isTheme(ui.theme.value) ? ui.theme.value : "light");
ui.graphAll.onclick = () => {
  select(null);
  // The button is hidden now.
  ui.graph.focus();
};
byId("filters").onsubmit = (event) => {
  event.preventDefault();
  items()[0]?.click();
};
ui.search.onkeydown = (event) => {
  if (event.key !== "ArrowDown") return;
  event.preventDefault();
  enterList(items()[0]);
};
ui.list.onkeydown = (event) => {
  const all = items();
  const at = all.indexOf(document.activeElement as HTMLButtonElement);
  const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[event.key];
  if (at < 0 || next === undefined) return;
  event.preventDefault();
  if (next < 0) ui.search.focus();
  else enterList(all[next]);
};
document.onkeydown = (event) => {
  const isWriting = event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement;
  const number = /^[1-4]$/.test(event.key) && !event.ctrlKey && !event.altKey && !event.metaKey;
  if (number && floating() && !isWriting && !document.querySelector("dialog[open], .menu")) {
    byId("looks").querySelectorAll("button")[Number(event.key) - 1]?.click();
    return;
  }
  if (state.tab === "files") {
    if (files.key(event)) event.preventDefault();
    return;
  }
  if (ui.confirm.open || state.tab !== "folders") return;
  if (event.ctrlKey && event.key.toLowerCase() === "f") {
    event.preventDefault();
    ui.search.focus();
    ui.search.select();
  } else if (event.key === "Escape" && !(event.target instanceof HTMLSelectElement) && event.target !== ui.search) {
    if (state.selected === null) return;
    select(null);
    // Rendering may have removed the element that had the focus.
    if (document.activeElement === document.body) ui.graph.focus();
  }
};
// The side buttons of a mouse go back and forward.
ui.views.files.onmouseup = (event) => {
  if (event.button === 3) files.back();
  else if (event.button === 4) files.forward();
};
window.onfocus = () => {
  if (state.tab === "files") files.start();
};
ui.search.oninput = render;
ui.status.onchange = render;
ui.place.onchange = render;
ui.confirmNo.onclick = () => ui.confirm.close();

for (const [tab, name] of [["files", "files"], ["folders", "clean"], ["history", "history"]] as const) {
  ui.tabs[tab].append(sign(name), el("span"));
}
byId("settings-menu").append(sign("settings"));
byId("clean-up").append(sign("up"));
files.loadPlaces();
applyTheme(storedTheme());
void scan();
