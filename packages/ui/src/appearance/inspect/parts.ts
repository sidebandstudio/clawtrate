import { paintToken, type PaintToken } from "../paint-tokens.ts";
import { domElements, seeThrough } from "./elements.ts";
import { readRecord } from "./record.ts";
import { resolver, usesOf, type Box, type Paint } from "./resolve.ts";

export type Part = { box: Box; colors: PaintToken[]; choice?: PaintToken; note?: string };
const tokenOf = (paint?: Paint) => (paint?.kind === "token" ? paintToken(paint.token) : undefined);

export function partColors(fill: Paint | undefined, own: boolean, ink?: Paint) {
  const ground = tokenOf(fill);
  const text = tokenOf(ink);
  const colors = [ground, text].filter(
    (color, i, all): color is PaintToken => !!color && all.indexOf(color) === i,
  );
  const choice = own || !ink ? ground : text;
  return choice ? { colors, choice } : { colors: [], note: "Fixed color" };
}

const EXCLUDE = ".theme-panel, .tp-pill, .ti-layer";
const MEDIA = "img, video, canvas, iframe, object, embed";
export function inspector(doc: Document) {
  const record = readRecord(doc);
  const elements = domElements(doc);
  const { paintOf, clearWinners } = resolver(record, elements);
  const hit = (x: number, y: number) =>
    doc.elementsFromPoint(x, y).find((part) => !part.closest(".ti-layer"));

  function at(x: number, y: number): Part | null {
    elements.scan?.();
    clearWinners();
    const target = hit(x, y);
    if (!target || target.closest(EXCLUDE)) return null;
    const element = target.closest("svg") ?? target;
    const box = elements.box(element, false);
    if (!box) return null;
    // Never look into a page, an image or the screen of another computer.
    if (element.matches(MEDIA) || getComputedStyle(element).backgroundImage.includes("url("))
      return { box, colors: [], note: "Picture" };
    const visible = (paint: Paint) =>
      paint.kind === "token"
        ? elements.visible?.(paint.token) !== false
        : paint.kind === "fixed" && !seeThrough(paint.value);
    const placeholder = element.matches(":placeholder-shown");
    const text = placeholder ? box : elements.box(element, true);
    const paint = text && paintOf(element, "color", placeholder ? "placeholder" : "");
    const ink = paint && visible(paint) ? paint : undefined;
    const mark = ink && text;
    // Pass through transparent wrappers. A text part without a fill selects its ink,
    // but its tag also shows the color behind it.
    for (let node: Element | null = element; node; node = node.parentElement) {
      const fill = paintOf(node, "background-color");
      if (!visible(fill)) continue;
      const own = node === element;
      return {
        box: own ? box : (mark ?? elements.box(node, false) ?? box),
        ...partColors(fill, own, ink),
      };
    }
    return { box: mark ?? box, ...partColors(undefined, false, ink) };
  }

  function rings(colors: ReadonlySet<string>, bottom: number) {
    const boxes: Box[] = [];
    for (const { element, box } of usesOf(record, elements, colors)) {
      if (element.closest(EXCLUDE) || box.y >= bottom) continue;
      const height = Math.min(box.height, bottom - box.y);
      if (height < 1) continue;
      const front = hit(box.x + box.width / 2, box.y + height / 2);
      if (front && !element.contains(front) && !front.contains(element)) continue;
      boxes.push({ ...box, height });
    }
    return boxes;
  }
  return { at, rings };
}
