// Small questions in a dialog: a name, or yes and no.

import { announce, byId, el } from "./dom.js";
import { t } from "./i18n.js";

interface Question {
  title: string;
  text?: string;
  yes: string;
  danger?: boolean;
  /** Asks for a text and starts with this one. */
  value?: string;
  /** How many letters of it are selected. */
  selected?: number;
  /** Explains what is wrong with the text, or returns null. */
  check?: (value: string) => string | null;
}

export const isAsking = () => document.querySelector("dialog[open]") !== null;

/** Returns the text, which is empty for a plain yes, or null for no. */
export function ask(question: Question): Promise<string | null> {
  const dialog = byId<HTMLDialogElement>("ask");
  const form = el("form");
  const problem = el("p", "problem");
  problem.setAttribute("role", "alert");
  const no = el("button", "", t("confirm.no"));
  no.type = "button";
  const yes = el("button", question.danger ? "danger" : "primary", question.yes);
  const title = el("h2", "", question.title);
  title.id = "ask-title";
  form.append(title);
  if (question.text) form.append(el("p", "", question.text));
  const input = el("input");
  if (question.value !== undefined) {
    input.type = "text";
    input.value = question.value;
    input.autocomplete = "off";
    input.spellcheck = false;
    input.setAttribute("aria-labelledby", "ask-title");
    form.append(input, problem);
  }
  // The field may have dropped characters, which is no wish of the user.
  const start = input.value;
  form.append(el("div", "actions", no, yes));
  const check = () => {
    const text = question.value === undefined ? null : (question.check?.(input.value) ?? null);
    // An empty field needs no explanation.
    announce(problem, input.value ? (text ?? "") : "");
    yes.disabled = text !== null;
  };
  input.oninput = check;
  check();
  dialog.replaceChildren(form);
  return new Promise((resolve) => {
    let answer: string | null = null;
    form.onsubmit = (event) => {
      event.preventDefault();
      if (yes.disabled) return;
      answer = question.value && input.value === start ? null : input.value;
      dialog.close();
    };
    no.onclick = () => dialog.close();
    dialog.onclose = () => {
      // The button that had the focus can be gone.
      if (document.activeElement === document.body) byId("files-list").focus();
      resolve(answer);
    };
    dialog.showModal();
    if (question.value === undefined) no.focus();
    else {
      input.focus();
      input.setSelectionRange(0, question.selected ?? question.value.length);
    }
  });
}
