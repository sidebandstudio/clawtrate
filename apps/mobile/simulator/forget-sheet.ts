// The geometry of a native confirm at the largest text size, read from the screen's hierarchy: its
// explanation, by its whole label; the viewport that scrolls it, its nearest enclosing view shorter
// than the confirm; and its two choices. A check scrolls the explanation in that viewport until its
// end is inside it, above both choices. Only numbers leave here: never the hierarchy itself.

type Node = { attributes?: Record<string, string>; children?: Node[] };
export type Bounds = { x1: number; y1: number; x2: number; y2: number; enabled: boolean };
export type SheetGeometry = {
  text: Bounds;
  viewport: Bounds;
  forget: Bounds;
  cancel: Bounds;
};
export type SheetReading = { geometry: SheetGeometry } | { problem: string };

const BOUNDS = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/;

function boundsOf(node: Node): Bounds | null {
  const m = BOUNDS.exec(node.attributes?.bounds ?? "");
  if (!m) return null;
  const [x1, y1, x2, y2] = m.slice(1).map(Number) as [number, number, number, number];
  return { x1, y1, x2, y2, enabled: node.attributes?.enabled === "true" };
}

/**
 * The confirm titled `title`, explaining `message`, with Forget and Cancel. Each must be on screen
 * exactly once, with bounds, as must the viewport; anything missing or found twice is a problem.
 */
export function readSheet(hierarchy: string, title: string, message: string): SheetReading {
  let tree: Node;
  try {
    tree = JSON.parse(hierarchy.slice(hierarchy.indexOf("{"))) as Node;
  } catch {
    return { problem: "the hierarchy could not be read" };
  }
  const titles: Bounds[] = [];
  const texts: { bounds: Bounds; path: Node[] }[] = [];
  const choices: Record<"Forget" | "Cancel", Bounds[]> = { Forget: [], Cancel: [] };
  const walk = (node: Node, path: Node[]) => {
    const label = node.attributes?.accessibilityText;
    const at = boundsOf(node);
    if (at && label === title) titles.push(at);
    if (at && label === message) texts.push({ bounds: at, path });
    if (at && (label === "Forget" || label === "Cancel")) choices[label].push(at);
    for (const child of node.children ?? []) walk(child, [...path, node]);
  };
  walk(tree, []);
  const counts = `title ${titles.length}, explanation ${texts.length}, Forget ${choices.Forget.length}, Cancel ${choices.Cancel.length}`;
  if (
    titles.length !== 1 ||
    texts.length !== 1 ||
    choices.Forget.length !== 1 ||
    choices.Cancel.length !== 1
  )
    return { problem: `not exactly one of each: ${counts}` };
  const dialog = titles[0]!;
  const text = texts[0]!;
  const height = dialog.y2 - dialog.y1;
  const viewport = [...text.path]
    .reverse()
    .map(boundsOf)
    .find((each) => each !== null && each.y2 - each.y1 < height);
  if (!viewport) return { problem: "no view shorter than the confirm holds the explanation" };
  return {
    geometry: {
      text: text.bounds,
      viewport,
      forget: choices.Forget[0]!,
      cancel: choices.Cancel[0]!,
    },
  };
}

/** The explanation's end is inside its viewport, and both choices are below it and enabled. */
export function endInView({ text, viewport, forget, cancel }: SheetGeometry): boolean {
  return (
    text.y2 > viewport.y1 &&
    text.y2 <= viewport.y2 &&
    [forget, cancel].every((choice) => choice.enabled && choice.y1 >= viewport.y2)
  );
}

const box = (b: Bounds) => `[${b.x1},${b.y1}][${b.x2},${b.y2}]${b.enabled ? "" : " disabled"}`;

/** What a check logs of a reading: numbers and the problem's own words, nothing of the screen. */
export function sheetNumbers(reading: SheetReading): string {
  if ("problem" in reading) return reading.problem;
  const { text, viewport, forget, cancel } = reading.geometry;
  return `text ${box(text)}, viewport ${box(viewport)}, Forget ${box(forget)}, Cancel ${box(cancel)}`;
}
