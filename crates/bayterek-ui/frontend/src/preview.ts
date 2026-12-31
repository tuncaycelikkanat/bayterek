// A large picture above the drops. It follows the selected entry.

import { byId, copyOf, el } from "./dom.js";

export class Preview {
  private readonly element = byId("files-preview");

  constructor(close: () => void) {
    this.element.onclick = close;
  }

  get isOpen(): boolean {
    return !this.element.hidden;
  }

  /** The picture is null until it is there, or if there is none. */
  show(name: string, picture: HTMLCanvasElement | null, text: string): void {
    const parts: Node[] = [];
    if (picture) {
      const copy = copyOf(picture);
      copy.setAttribute("role", "img");
      copy.setAttribute("aria-label", name);
      parts.push(copy);
    } else parts.push(el("p", "muted", text));
    this.element.replaceChildren(...parts, el("p", "name", name));
    this.element.hidden = false;
  }

  close(): void {
    this.element.hidden = true;
    this.element.replaceChildren();
  }
}
