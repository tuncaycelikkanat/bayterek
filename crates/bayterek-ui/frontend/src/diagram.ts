// Draws a program and its folders. The page also shows the same connections as
// a list, so the drawing is hidden from screen readers.

export interface Center {
  title: string;
  notes: string[];
}

export interface Branch {
  title: string;
  note: string;
  /** Sure connections have a solid line, the others a dashed one. */
  sure: boolean;
  selected: boolean;
  open: () => void;
}

const NAMESPACE = "http://www.w3.org/2000/svg";
const WIDTH = 298;
const CENTER = { width: 122, height: 72 };
const BRANCH = { x: 150, width: 144, height: 44, gap: 12 };
const PADDING = 4;

function svg(tag: string, attributes: Record<string, string | number>, ...children: (Node | string)[]): SVGElement {
  const element = document.createElementNS(NAMESPACE, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value));
  element.append(...children);
  return element;
}

/** Shortens text in the middle, because names often differ at the end. */
function shorten(text: string, length: number): string {
  const letters = [...text];
  if (letters.length <= length) return text;
  const half = Math.floor((length - 1) / 2);
  return `${letters.slice(0, length - 1 - half).join("")}…${letters.slice(-half).join("")}`;
}

function box(x: number, y: number, width: number, height: number, className: string, lines: string[]): SVGElement {
  const lineHeight = 17;
  const first = y + height / 2 - ((lines.length - 1) * lineHeight) / 2;
  return svg(
    "g",
    { class: className },
    svg("title", {}, lines.join("\n")),
    svg("rect", { x, y, width, height, rx: 8 }),
    ...lines.map((line, index) =>
      svg(
        "text",
        {
          x: x + width / 2,
          y: first + index * lineHeight,
          class: index === 0 ? "title" : "note",
          "text-anchor": "middle",
          "dominant-baseline": "central",
        },
        shorten(line, Math.floor(width / (index === 0 ? 9 : 7.5))),
      ),
    ),
  );
}

export function diagram(center: Center, branches: Branch[]): SVGElement {
  const step = BRANCH.height + BRANCH.gap;
  const height = Math.max(CENTER.height, branches.length * step - BRANCH.gap) + 2 * PADDING;
  const middle = height / 2;
  const top = middle - (branches.length * step - BRANCH.gap) / 2;
  const right = PADDING + CENTER.width;
  const bend = (right + BRANCH.x) / 2;

  const lines: SVGElement[] = [];
  const boxes: SVGElement[] = [];
  branches.forEach((branch, index) => {
    const y = top + index * step;
    const end = y + BRANCH.height / 2;
    lines.push(
      svg("path", {
        class: branch.sure ? "link" : "link unsure",
        d: `M${right} ${middle} C${bend} ${middle} ${bend} ${end} ${BRANCH.x} ${end}`,
      }),
    );
    const className = branch.selected ? "branch selected" : "branch";
    const element = box(BRANCH.x, y, BRANCH.width, BRANCH.height, className, [branch.title, branch.note]);
    if (!branch.selected) element.addEventListener("click", branch.open);
    boxes.push(element);
  });
  return svg(
    "svg",
    { viewBox: `0 0 ${WIDTH} ${height}`, class: "diagram", "aria-hidden": "true" },
    ...lines,
    box(PADDING, middle - CENTER.height / 2, CENTER.width, CENTER.height, "center", [center.title, ...center.notes]),
    ...boxes,
  );
}
