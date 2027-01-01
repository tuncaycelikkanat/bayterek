// A context menu that works with the mouse and the keyboard.

import { byId, el } from "./dom.js";
import { t } from "./i18n.js";

export interface MenuItem {
  label: string;
  /** The key that does the same. */
  key?: string;
  run: () => void;
  disabled?: boolean;
}

let close: (() => void) | null = null;

export function closeMenu(): void {
  close?.();
}

export const isMenuOpen = () => close !== null;

/** Shows the menu at this place of the window. Null draws a line. */
export function showMenu(x: number, y: number, items: (MenuItem | null)[]): void {
  closeMenu();
  const before = document.activeElement;
  const menu = el("div", "menu card");
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", t("files.more"));
  menu.tabIndex = -1;
  const buttons: HTMLButtonElement[] = [];
  for (const item of items) {
    if (!item) {
      const line = el("div", "line");
      line.setAttribute("role", "separator");
      menu.append(line);
      continue;
    }
    const button = el("button", "", el("span", "", item.label), el("kbd", "", item.key ?? ""));
    button.type = "button";
    button.tabIndex = -1;
    button.disabled = item.disabled ?? false;
    button.setAttribute("role", "menuitem");
    button.onclick = () => {
      closeMenu();
      item.run();
    };
    button.onpointerenter = () => button.focus();
    buttons.push(button);
    menu.append(button);
  }
  const usable = buttons.filter((button) => !button.disabled);
  menu.onkeydown = (event) => {
    event.stopPropagation();
    const at = usable.indexOf(document.activeElement as HTMLButtonElement);
    const next = { ArrowDown: at + 1, ArrowUp: at < 0 ? -1 : at - 1, Home: 0, End: -1 }[event.key];
    if (next !== undefined) usable.at(next % Math.max(1, usable.length))?.focus();
    else if (event.key === "Escape" || event.key === "Tab") closeMenu();
    else return;
    event.preventDefault();
  };
  menu.oncontextmenu = (event) => event.preventDefault();
  const outside = (event: Event) => {
    if (!(event.target instanceof Node) || !menu.contains(event.target)) closeMenu();
  };
  document.addEventListener("pointerdown", outside, true);
  window.addEventListener("blur", closeMenu);
  window.addEventListener("resize", closeMenu);
  close = () => {
    close = null;
    document.removeEventListener("pointerdown", outside, true);
    window.removeEventListener("blur", closeMenu);
    window.removeEventListener("resize", closeMenu);
    const hadFocus = menu.contains(document.activeElement);
    menu.remove();
    // The button that had the focus can be gone.
    if (hadFocus) (before instanceof HTMLElement && before.isConnected ? before : byId("files-list")).focus();
  };
  document.body.append(menu);
  menu.style.left = `${Math.max(4, Math.min(x, innerWidth - menu.offsetWidth - 4))}px`;
  menu.style.top = `${Math.max(4, Math.min(y, innerHeight - menu.offsetHeight - 4))}px`;
  menu.focus();
}
