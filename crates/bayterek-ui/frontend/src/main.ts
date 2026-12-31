import * as api from "./api.js";
import { diagram } from "./diagram.js";
import { Graph, type Kind } from "./graph.js";
import { type Key, fold, formatSize, language, setLanguage, t, tCode } from "./i18n.js";

type Child = Node | string;

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`#${id} is missing`);
  return element as T;
}

/** Creates an element. Strings become text, never HTML. */
function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.append(...children);
  return element;
}

/** Makes invisible characters visible, so that a file name cannot mislead. */
const visible = (text: string) =>
  text.replace(/[\p{C}\u2028\u2029]/gu, (c) => `\\u{${c.codePointAt(0)?.toString(16)}}`);

const ui = {
  tabs: { leftovers: byId("tab-leftovers"), graph: byId("tab-graph"), history: byId("tab-history") },
  views: { leftovers: byId("leftovers"), graph: byId("graph"), history: byId("history") },
  scan: byId<HTMLButtonElement>("scan"),
  language: byId<HTMLSelectElement>("language"),
  message: byId("message"),
  search: byId<HTMLInputElement>("search"),
  status: byId<HTMLSelectElement>("status"),
  place: byId<HTMLSelectElement>("place"),
  list: byId("list"),
  detail: byId("detail"),
  graph: byId<HTMLCanvasElement>("graph-canvas"),
  graphInfo: byId("graph-info"),
  confirm: byId<HTMLDialogElement>("confirm"),
  confirmBody: byId("confirm-body"),
  confirmYes: byId<HTMLButtonElement>("confirm-yes"),
  confirmNo: byId<HTMLButtonElement>("confirm-no"),
};

type Tab = keyof typeof ui.tabs;

const state = {
  tab: "leftovers" as Tab,
  busy: null as Key | null,
  scan: null as api.Scan | null,
  /** Position in the folders of the scan. */
  selected: null as number | null,
  /** Null until it is loaded, and again when it is out of date. */
  history: null as api.Action[] | null,
  /** Stops a failed load from being repeated until the user asks again. */
  historyFailed: false,
  /** Rebuilt on every render, so that it follows the language. */
  message: null as { error: boolean; text: () => string } | null,
};

function failureText(error: unknown): string {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return `${t("error.unknown")} ${visible(String(error))}`;
  }
  const { code, detail } = error as api.Failure;
  const text = tCode("error", code);
  return detail ? `${text} (${visible(detail)})` : text;
}

/** Runs one command at a time and shows its error, if any. */
async function run(busy: Key, work: () => Promise<void>): Promise<void> {
  if (state.busy) return;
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
    (ui.message.hidden ? ui.tabs[state.tab] : ui.message).focus();
  }
  showHistory();
}

/** Loads the history if it is visible. A running command calls this again. */
function showHistory(): void {
  if (state.tab === "history" && !state.history && !state.busy && !state.historyFailed) {
    const { message } = state;
    void run("loading", async () => {
      state.historyFailed = true;
      state.history = (await api.history()).reverse();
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

function select(index: number): void {
  state.selected = index;
  render();
}

function renderItem(scan: api.Scan, folder: api.Folder, index: number): HTMLElement {
  const leftover = folder.leftover === null ? undefined : scan.leftovers[folder.leftover];
  const note = leftover ? `${t(`confidence.${leftover.confidence}`)} · ` : "";
  const button = el(
    "button",
    leftover ? "item leftover" : "item",
    el("span", "name", visible(folder.name)),
    el("span", "", leftover ? formatSize(leftover.bytes) : ""),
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

function renderDetail(scan: api.Scan): Child[] {
  const folder = state.selected === null ? undefined : scan.folders[state.selected];
  if (!folder) return scan.folders.length > 0 ? [el("p", "muted", t("detail.empty"))] : [];
  const title = el("h2", "", visible(folder.name));
  title.tabIndex = -1;
  const head = [title, el("p", "path", visible(folder.path))];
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

function leftoverDetail(number: number, item: number, leftover: api.Leftover): Child[] {
  const button = el("button", "primary", t("trash"));
  button.type = "button";
  button.disabled = state.busy !== null || leftover.blocked !== null;
  button.onclick = () => askToTrash(number, item, leftover);
  return [
    facts(leftover),
    ...warnings(leftover),
    ...(leftover.blocked ? [el("p", "warning", `⚠ ${failureText(leftover.blocked)}`)] : []),
    button,
    el("p", "muted note", t("confidence.note")),
  ];
}

function renderHistory(): Child[] {
  if (!state.history) return [];
  if (state.history.length === 0) return [el("p", "", t("history.empty"))];
  const head = (["history.time", "history.action", "history.path", "history.state"] as const).map((key) =>
    el("th", "", t(key)),
  );
  const rows = state.history.map((action) => {
    const kind = action.restores === null ? "trash" : "restore";
    const actionKey: Key = action.state === "done" ? `history.${kind}` : `history.${kind}.failed`;
    const result =
      action.state === "failed"
        ? t("state.failed", { reason: failureText(action) })
        : t(action.restored ? "state.restored" : `state.${action.state}`);
    const last = el("td");
    if (action.canRestore) {
      const button = el("button", "", t("restore"));
      button.type = "button";
      button.disabled = state.busy !== null;
      button.onclick = () => void restore(action);
      last.append(button);
    }
    return el(
      "tr",
      "",
      el("td", "", new Date(action.time).toLocaleString(language())),
      el("td", "", `${action.id}. ${t(actionKey, { id: action.restores ?? "" })}`),
      el("td", "path", visible(action.path)),
      el("td", "", result),
      last,
    );
  });
  return [el("table", "", el("thead", "", el("tr", "", ...head, el("th"))), el("tbody", "", ...rows))];
}

const graph = new Graph(ui.graph, (index) => {
  state.selected = index;
  render();
});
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
  graph.select(state.selected);
  const folder = state.selected === null ? undefined : scan?.folders[state.selected];
  ui.graphInfo.replaceChildren(
    ...(folder
      ? [el("h2", "", visible(folder.name)), el("p", "path", visible(folder.path)), el("p", "", originText(folder))]
      : [el("p", "muted", t("graph.hint"))]),
  );
}

function render(): void {
  document.documentElement.lang = language();
  for (const tab of ["leftovers", "graph", "history"] as const) {
    ui.tabs[tab].textContent = t(`tab.${tab}`);
    ui.tabs[tab].setAttribute("aria-current", String(state.tab === tab));
    ui.views[tab].hidden = state.tab !== tab;
  }
  ui.scan.textContent = t("scan");
  ui.scan.disabled = state.busy !== null;
  ui.language.value = language();
  byId("language-label").textContent = `${t("language")} `;
  byId("confirm-title").textContent = t("confirm.title");
  ui.confirmNo.textContent = t("confirm.no");
  ui.confirmYes.textContent = t("confirm.yes");

  const message = state.busy ? { error: false, text: () => t(state.busy!) } : state.message;
  ui.message.hidden = message === null;
  ui.message.textContent = message?.text() ?? "";
  ui.message.className = message?.error ? "error" : "";

  const { scan } = state;
  byId("search-label").textContent = t("search");
  ui.search.placeholder = t("search.hint");
  byId("status-label").textContent = t("filter.status");
  byId("place-label").textContent = t("filter.place");
  if (scan) {
    renderFilter(ui.status, scan.folders.map(statusOf), (value) => tCode("status", value));
    renderFilter(ui.place, scan.folders.map((folder) => folder.place), visible);
  }
  ui.list.replaceChildren(...(scan ? renderList(scan) : state.busy ? [] : [el("p", "", t("list.failed"))]));
  ui.detail.replaceChildren(...(scan ? renderDetail(scan) : []));
  renderGraph(scan);
  ui.views.history.replaceChildren(...renderHistory());
}

ui.tabs.graph.onclick = () => {
  state.tab = "graph";
  render();
};
ui.scan.onclick = () => {
  if (state.tab === "history") state.tab = "leftovers";
  void scan();
};
ui.tabs.leftovers.onclick = () => {
  state.tab = "leftovers";
  render();
};
ui.tabs.history.onclick = () => {
  state.tab = "history";
  state.history = null;
  state.historyFailed = false;
  render();
  showHistory();
};
ui.language.onchange = () => {
  setLanguage(ui.language.value);
  render();
};
byId("filters").onsubmit = (event) => event.preventDefault();
ui.search.oninput = render;
ui.status.onchange = render;
ui.place.onchange = render;
ui.confirmNo.onclick = () => ui.confirm.close();

void scan();
