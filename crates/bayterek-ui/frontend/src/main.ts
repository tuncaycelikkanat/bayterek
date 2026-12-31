import * as api from "./api.js";
import { type Key, formatSize, language, setLanguage, t, tCode } from "./i18n.js";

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
  tabs: { leftovers: byId("tab-leftovers"), history: byId("tab-history") },
  views: { leftovers: byId("leftovers"), history: byId("history") },
  scan: byId<HTMLButtonElement>("scan"),
  language: byId<HTMLSelectElement>("language"),
  message: byId("message"),
  list: byId("list"),
  detail: byId("detail"),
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
  return el("dl", "", ...rows.flatMap(([key, value]) => [el("dt", "", t(key)), el("dd", "", value)]));
}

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
  scan.leftovers.forEach((leftover, index) => {
    const button = el(
      "button",
      "item",
      el("span", "name", visible(leftover.name)),
      el("span", "", formatSize(leftover.bytes)),
      el("span", "note", `${t(`source.${leftover.source}`)} · ${t(`confidence.${leftover.confidence}`)}`),
    );
    button.type = "button";
    button.setAttribute("aria-current", String(index === state.selected));
    button.onclick = () => {
      state.selected = index;
      render();
      // Rendering replaced the button that had the focus.
      ui.list.querySelector<HTMLElement>('[aria-current="true"]')?.focus();
    };
    items.push(button);
  });

  const reasons = new Map<string, string[]>();
  for (const item of scan.skipped) {
    reasons.set(item.reason, [...(reasons.get(item.reason) ?? []), item.name]);
  }
  if (reasons.size > 0) items.push(el("h3", "", t("list.skipped")));
  for (const [reason, names] of reasons) {
    items.push(
      el(
        "details",
        "",
        el("summary", "", `${tCode("skip", reason)} (${names.length})`),
        el("ul", "", ...names.map((name) => el("li", "", visible(name)))),
      ),
    );
  }
  return items;
}

function renderDetail(scan: api.Scan): Child[] {
  const item = state.selected;
  const leftover = item === null ? undefined : scan.leftovers[item];
  if (item === null || !leftover) {
    return scan.leftovers.length > 0 ? [el("p", "muted", t("detail.empty"))] : [];
  }
  const button = el("button", "primary", t("trash"));
  button.type = "button";
  button.disabled = state.busy !== null || leftover.blocked !== null;
  button.onclick = () => askToTrash(scan.scan, item, leftover);
  return [
    el("h2", "", visible(leftover.name)),
    el("p", "path", visible(leftover.path)),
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

function render(): void {
  document.documentElement.lang = language();
  for (const tab of ["leftovers", "history"] as const) {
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
  ui.list.replaceChildren(...(scan ? renderList(scan) : state.busy ? [] : [el("p", "", t("list.failed"))]));
  ui.detail.replaceChildren(...(scan ? renderDetail(scan) : []));
  ui.views.history.replaceChildren(...renderHistory());
}

ui.scan.onclick = () => {
  state.tab = "leftovers";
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
ui.confirmNo.onclick = () => ui.confirm.close();

void scan();
