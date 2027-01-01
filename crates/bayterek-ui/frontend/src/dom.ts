export type Child = Node | string;

export function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`#${id} is missing`);
  return element as T;
}

/** Creates an element. Strings become text, never HTML. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.append(...children);
  return element;
}

/**
 * Changes the text of a live region. WebKit tells screen readers about new
 * elements there, but not about plain text, so the text gets its own element.
 */
export function announce(region: HTMLElement, text: string): void {
  if (region.textContent !== text) region.replaceChildren(...(text ? [el("p", "said", text)] : []));
}

// Joiners change the look inside an emoji of several parts and inside Persian
// words. They come first, because WebKit cannot look behind an emoji.
const PART = String.raw`\p{ExtPict}[\p{EMod}\ufe0f]*`;
const JOINED = String.raw`${PART}(?:\u200d${PART})+|\p{Script=Arabic}+(?:\u200c\p{Script=Arabic}+)+`;
/** Some of the empty characters count as letters. */
const HIDDEN = String.raw`[\p{C}\u2028\u2029\u034f\u115f\u1160\u180b-\u180f\u2800\u3164\uffa0\u{e0100}-\u{e01ef}]`;
const JOINED_OR_HIDDEN = new RegExp(`${JOINED}|(${HIDDEN})`, "gu");

/** Makes invisible characters visible, so that a file name cannot mislead. */
export const visible = (text: string) =>
  // Of a name that has only spaces, nothing would be there to see.
  text.replace(text.trim() ? JOINED_OR_HIDDEN : /(.)/gsu, (found: string, hidden?: string) => (hidden ? `\\u{${hidden.codePointAt(0)?.toString(16)}}` : found));

/** The same picture for another place. WebKit can also lose the contents of a canvas that is moved. */
export function copyOf(picture: HTMLCanvasElement): HTMLCanvasElement {
  const copy = el("canvas");
  [copy.width, copy.height] = [picture.width, picture.height];
  copy.getContext("2d")?.drawImage(picture, 0, 0);
  return copy;
}

/** Runs when the window gets another pixel density. Its size in CSS pixels can stay the same. */
export function onRatioChange(run: () => void): void {
  const change = () => {
    run();
    onRatioChange(run);
  };
  matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener("change", change, { once: true });
}
