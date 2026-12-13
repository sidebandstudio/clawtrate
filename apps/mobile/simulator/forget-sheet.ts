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

const positive = (b: Bounds | null): b is Bounds => b !== null && b.x2 > b.x1 && b.y2 > b.y1;
const inside = (b: Bounds, outer: Bounds) =>
  b.x1 >= outer.x1 && b.y1 >= outer.y1 && b.x2 <= outer.x2 && b.y2 <= outer.y2;
const box = (b: Bounds) => `[${b.x1},${b.y1}][${b.x2},${b.y2}]${b.enabled ? "" : " disabled"}`;

/**
 * The confirm titled `title`, explaining `message`, with Forget and Cancel. Each label must be on
 * screen exactly once, counted with or without bounds, must have a box with area, and the
 * explanation and both choices must be inside the titled confirm. The viewport is the nearest view
 * between the confirm and its explanation, inside the confirm and shorter than it (so not the
 * taller scrolling content); views with the same box agree, but none, or two with different boxes,
 * is a problem.
 */
export function readSheet(hierarchy: string, title: string, message: string): SheetReading {
  let tree: Node;
  try {
    tree = JSON.parse(hierarchy.slice(hierarchy.indexOf("{"))) as Node;
  } catch {
    return { problem: "the hierarchy could not be read" };
  }
  const found: Record<"title" | "text" | "Forget" | "Cancel", { node: Node; path: Node[] }[]> = {
    title: [],
    text: [],
    Forget: [],
    Cancel: [],
  };
  const walk = (node: Node, path: Node[]) => {
    const label = node.attributes?.accessibilityText;
    if (label === title) found.title.push({ node, path });
    if (label === message) found.text.push({ node, path });
    if (label === "Forget" || label === "Cancel") found[label].push({ node, path });
    for (const child of node.children ?? []) walk(child, [...path, node]);
  };
  walk(tree, []);
  const counts = `title ${found.title.length}, explanation ${found.text.length}, Forget ${found.Forget.length}, Cancel ${found.Cancel.length}`;
  if (Object.values(found).some((each) => each.length !== 1))
    return { problem: `not exactly one of each: ${counts}` };
  const [dialogNode, text, forget, cancel] = [
    found.title[0]!.node,
    found.text[0]!,
    found.Forget[0]!,
    found.Cancel[0]!,
  ];
  const boxes = {
    title: boundsOf(dialogNode),
    explanation: boundsOf(text.node),
    Forget: boundsOf(forget.node),
    Cancel: boundsOf(cancel.node),
  };
  const empty = Object.entries(boxes)
    .filter(([, b]) => !positive(b))
    .map(([name, b]) => `${name} ${b ? box(b) : "none"}`);
  if (empty.length > 0) return { problem: `no box with area: ${empty.join(", ")}` };
  const dialog = boxes.title!;
  // The explanation and both choices are the titled confirm's own; the choices are inside its box.
  // The explanation scrolls, so its box may run past the confirm's: its end is checked against its
  // viewport.
  const strays = [
    ["explanation", text, boxes.explanation!, false],
    ["Forget", forget, boxes.Forget!, true],
    ["Cancel", cancel, boxes.Cancel!, true],
  ] as const;
  const outside = strays
    .filter(
      ([, each, b, boxed]) => !each.path.includes(dialogNode) || (boxed && !inside(b, dialog)),
    )
    .map(([name, , b]) => `${name} ${box(b)}`);
  if (outside.length > 0)
    return { problem: `not the confirm's own ${box(dialog)}: ${outside.join(", ")}` };
  // The views from the confirm down to the explanation that clip it, nearest first.
  const clips = text.path
    .slice(text.path.indexOf(dialogNode) + 1)
    .map(boundsOf)
    .filter(
      (b): b is Bounds => positive(b) && inside(b, dialog) && b.y2 - b.y1 < dialog.y2 - dialog.y1,
    )
    .reverse();
  const viewport = clips[0];
  if (!viewport)
    return { problem: `no view clips the explanation inside the confirm ${box(dialog)}` };
  // Every view that could be the viewport has the same box, or which one clips is ambiguous.
  const others = clips.filter(
    (b) =>
      b.x1 !== viewport.x1 || b.y1 !== viewport.y1 || b.x2 !== viewport.x2 || b.y2 !== viewport.y2,
  );
  if (others.length > 0)
    return {
      problem: `more than one view could be the viewport: ${[viewport, ...others].map(box).join(", ")}`,
    };
  return {
    geometry: {
      text: boxes.explanation!,
      viewport,
      forget: boxes.Forget!,
      cancel: boxes.Cancel!,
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

/** What a check logs of a reading: numbers and the problem's own words, nothing of the screen. */
export function sheetNumbers(reading: SheetReading): string {
  if ("problem" in reading) return reading.problem;
  const { text, viewport, forget, cancel } = reading.geometry;
  return `text ${box(text)}, viewport ${box(viewport)}, Forget ${box(forget)}, Cancel ${box(cancel)}`;
}
