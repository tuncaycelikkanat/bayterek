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

/** Makes invisible characters visible, so that a file name cannot mislead. */
export const visible = (text: string) =>
  text.replace(/[\p{C}\u2028\u2029]/gu, (c) => `\\u{${c.codePointAt(0)?.toString(16)}}`);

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
