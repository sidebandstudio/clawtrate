// The colors chosen in the panel, and the part under its inspection layer.
import { editorColors } from "../editor-colors.ts";
import { PAINT_TOKENS, paintToken, type PaintSide, type PaintToken } from "../paint-tokens.ts";
import type { ThemePalette, TokenName } from "../theme-overrides.ts";
import { domElements } from "./elements.ts";
import { readRecord } from "./record.ts";
import { resolver, usesOf, type Box, type Paint } from "./resolve.ts";

export function spotlightColors(
  row: PaintToken,
  advanced: boolean,
  palette: ThemePalette,
  side: PaintSide,
) {
  const colors = new Set<TokenName>([row.token]);
  if (advanced) return colors;
  const { inputs } = editorColors(palette, side);
  const links = PAINT_TOKENS.map((each) => ({ token: each.token, from: inputs(each) }));
  // Set iteration visits new members, including colors made from other derived colors.
  for (const color of colors)
    for (const { token, from } of links) if (from.includes(color)) colors.add(token);
  return colors;
}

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
  const { paintOf } = resolver(record, elements);
  const hit = (x: number, y: number) =>
    doc.elementsFromPoint(x, y).find((part) => !part.closest(".ti-layer"));

  function at(x: number, y: number): Part | null {
    elements.scan?.();
    const target = hit(x, y);
    if (!target || target.closest(EXCLUDE)) return null;
    const element = target.closest("svg") ?? target;
    const box = elements.box(element, false);
    if (!box) return null;
    // Never look into a page, an image or the screen of another computer.
    if (element.matches(MEDIA) || getComputedStyle(element).backgroundImage.includes("url("))
      return { box, colors: [], note: "Picture" };
    const visible = (paint: Paint) =>
      paint.kind !== "none" &&
      (paint.kind !== "token" || elements.visible?.(paint.token) !== false);
    const mark = element.matches(":placeholder-shown") ? box : elements.box(element, true);
    const ink = mark
      ? paintOf(element, "color", element.matches(":placeholder-shown") ? "placeholder" : "")
      : undefined;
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
