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

/** Joins an emoji of several parts, or separates letters in Persian words. These change the look. */
const JOINER = String.raw`(?<=[\p{ExtPict}\p{EMod}\ufe0f])\u200d\p{ExtPict}|(?<=\p{Script=Arabic})\u200c\p{Script=Arabic}`;
/** Some of the empty characters count as letters. */
const HIDDEN = new RegExp(String.raw`(?!${JOINER})[\p{C}\u2028\u2029\u034f\u115f\u1160\u180b-\u180f\u2800\u3164\uffa0\u{e0100}-\u{e01ef}]`, "gu");

/** Makes invisible characters visible, so that a file name cannot mislead. */
export const visible = (text: string) => text.replace(HIDDEN, (c) => `\\u{${c.codePointAt(0)?.toString(16)}}`);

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
