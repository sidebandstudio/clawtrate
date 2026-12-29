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
  heading?: Bounds;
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
const same = (b: Bounds | null, other: Bounds) =>
  b !== null && b.x1 === other.x1 && b.y1 === other.y1 && b.x2 === other.x2 && b.y2 === other.y2;
const box = (b: Bounds) => `[${b.x1},${b.y1}][${b.x2},${b.y2}]${b.enabled ? "" : " disabled"}`;

type Found = { node: Node; path: Node[] };

/** How far, in points, the heading's bottom may run into the explanation's top (see readSheet). */
const EDGE_OVERLAP = 3;

/**
 * The confirm titled `title`, explaining `message`, with Forget and Cancel.
 *
 * The explanation and each choice must be on screen exactly once, counted with or without bounds.
 * The confirm is the one element with the exact title that holds all three. One more element may
 * carry the exact title only as the confirm's own heading: a leaf with a box with area, inside the
 * confirm, above the explanation and outside the choices' part of it. Its sides are within the
 * confirm's; its box is inside the confirm's, or it scrolls in the explanation's own viewport (so
 * it may have moved above the confirm with the explanation). Any other title is a problem.
 *
 * Above means its bottom is at or above the explanation's top, with one exception at that edge
 * alone: its bottom may run up to `EDGE_OVERLAP` points into the explanation's top when it starts
 * above it, has the explanation's left and right edges, is in the same content of the scroll
 * view as the explanation (not only under the same viewport), and that overlap lies inside the
 * viewport. Given the reading `before` a scroll, the overlap may have left the viewport only by
 * moving with the explanation: the heading's bottom by the same distance as the explanation's top,
 * give or take the point each edge is rounded to, with its sides where they were, while both
 * choices stay put. Only that shared edge is compared: far above the screen the heading's top is
 * reported a point or two off.
 *
 * The explanation and the confirm need boxes with area; the choices too, inside the confirm's box.
 * The explanation scrolls, so its box may run above the confirm's: its end is checked against its
 * viewport, and its left and right edges must be inside the viewport on every reading. The viewport
 * is the nearest view between the confirm and its explanation, inside the confirm and shorter than
 * it (so not the taller scrolling content); views with the same box agree, but none, or two with
 * different boxes, is a problem.
 */
export function readSheet(
  hierarchy: string,
  title: string,
  message: string,
  before?: SheetGeometry,
): SheetReading {
  let tree: Node;
  try {
    tree = JSON.parse(hierarchy.slice(hierarchy.indexOf("{"))) as Node;
  } catch {
    return { problem: "the hierarchy could not be read" };
  }
  const found: Record<"title" | "text" | "Forget" | "Cancel", Found[]> = {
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
  if (
    found.text.length !== 1 ||
    found.Forget.length !== 1 ||
    found.Cancel.length !== 1 ||
    found.title.length < 1 ||
    found.title.length > 2
  )
    return {
      problem: `not one explanation, one Forget, one Cancel and one or two titles: ${counts}`,
    };
  const [text, forget, cancel] = [found.text[0]!, found.Forget[0]!, found.Cancel[0]!];
  // The confirm: the one titled element that holds the explanation and both choices.
  const holdsAll = (each: Found) =>
    [text, forget, cancel].every((part) => part.path.includes(each.node));
  const containers = found.title.filter(holdsAll);
  if (containers.length !== 1)
    return {
      problem: `${containers.length} titled elements hold the explanation and both choices (${counts})`,
    };
  const container = containers[0]!;
  const dialogNode = container.node;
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
  // A second exact title, if any, is the confirm's heading, and nothing else.
  const heading = found.title.find((each) => each !== container);
  // Whether the heading meets the explanation at that edge with an overlap, checked further below.
  let atEdge = false;
  if (heading) {
    // The choices' part of the confirm: below the deepest view the explanation shares with them.
    const shared = [...text.path].reverse().find((node) => holdsAllNode(node, forget, cancel));
    const branch = (part: Found) => {
      const at = part.path.indexOf(shared!);
      return part.path[at + 1] ?? part.node;
    };
    const actions = new Set([branch(forget), branch(cancel)]);
    const at = boundsOf(heading.node);
    const leaf = (heading.node.children ?? []).length === 0;
    const own = heading.path.includes(dialogNode);
    const inActions = [...actions].some(
      (node) => node === heading.node || heading.path.includes(node),
    );
    const paragraph = boxes.explanation!;
    const above = at !== null && at.y2 <= paragraph.y1;
    const overlap = at === null ? null : at.y2 - paragraph.y1;
    const startsAbove = at !== null && at.y1 < paragraph.y1;
    const sameSides = at !== null && at.x1 === paragraph.x1 && at.x2 === paragraph.x2;
    atEdge = !above && overlap !== null && overlap <= EDGE_OVERLAP && startsAbove && sameSides;
    if (!own || !leaf || !positive(at) || inActions || !(above || atEdge))
      return {
        problem: `a second title that isn't the confirm's heading: ${at ? box(at) : "no box"}, inside the confirm ${own}, a leaf ${leaf}, among the choices ${inActions}, above the explanation ${box(paragraph)} ${above}, overlap ${overlap ?? "none"}, starts above ${startsAbove}, same sides ${sameSides}`,
      };
  }
  // The explanation and both choices are the confirm's own; the choices are inside its box.
  const strays = [
    ["Forget", boxes.Forget!],
    ["Cancel", boxes.Cancel!],
  ] as const;
  const outside = strays
    .filter(([, b]) => !inside(b, dialog))
    .map(([name, b]) => `${name} ${box(b)}`);
  if (outside.length > 0)
    return { problem: `not inside the confirm ${box(dialog)}: ${outside.join(", ")}` };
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
  const others = clips.filter((b) => !same(b, viewport));
  if (others.length > 0)
    return {
      problem: `more than one view could be the viewport: ${[viewport, ...others].map(box).join(", ")}`,
    };
  // The heading sits within the confirm's sides, and inside its box unless it scrolls with the
  // explanation, in the same viewport: only then may it have moved above the confirm.
  if (heading) {
    const at = boundsOf(heading.node)!;
    const sides = at.x1 >= dialog.x1 && at.x2 <= dialog.x2;
    const scrolls = text.path
      .slice(text.path.indexOf(dialogNode) + 1)
      .some((node) => heading.path.includes(node) && same(boundsOf(node), viewport));
    if (!sides || !(inside(at, dialog) || scrolls))
      return {
        problem: `the confirm's heading ${box(at)} isn't held by the confirm ${box(dialog)}: within its sides ${sides}, inside its box ${inside(at, dialog)}, scrolling with the explanation ${scrolls}`,
      };
    // An overlap at the edge only where both scroll together, in the same content of the scroll
    // view (the explanation's own branch just below the viewport), and only where the viewport
    // shows it.
    if (atEdge) {
      const paragraph = boxes.explanation!;
      const below = text.path.slice(text.path.indexOf(dialogNode) + 1);
      const scroller = below.findLastIndex((node) => same(boundsOf(node), viewport));
      const content = below[scroller + 1] ?? text.node;
      const sameContent = heading.path.includes(content);
      const band = { x1: at.x1, y1: paragraph.y1, x2: at.x2, y2: at.y2, enabled: true };
      const shown = inside(band, viewport);
      const was = before?.heading;
      const moved = before ? paragraph.y1 - before.text.y1 : 0;
      const followed =
        was !== undefined &&
        at.x1 === was.x1 &&
        at.x2 === was.x2 &&
        Math.abs(at.y2 - was.y2 - moved) <= 1 &&
        same(boxes.Forget, before!.forget) &&
        same(boxes.Cancel, before!.cancel);
      if (!sameContent || !(shown || followed))
        return {
          problem: `the confirm's heading overlaps the explanation by ${at.y2 - paragraph.y1} points: in the explanation's scrolling content ${sameContent}, the overlap inside its viewport ${shown}, moved with the explanation since the last reading ${followed} (heading ${box(at)}, explanation ${box(paragraph)}, Forget ${box(boxes.Forget!)}, Cancel ${box(boxes.Cancel!)}${before ? `; before: ${sheetNumbers({ geometry: before })}` : ""})`,
        };
    }
  }
  // Scrolling moves the explanation only up and down: edges outside the viewport never come in.
  const explanation = boxes.explanation!;
  if (explanation.x1 < viewport.x1 || explanation.x2 > viewport.x2)
    return {
      problem: `the explanation ${box(explanation)} runs past its viewport ${box(viewport)} sideways`,
    };
  return {
    geometry: {
      text: explanation,
      viewport,
      forget: boxes.Forget!,
      cancel: boxes.Cancel!,
      ...(heading && { heading: boundsOf(heading.node)! }),
    },
  };
}

/** Whether `node` is on the paths of both choices. */
function holdsAllNode(node: Node, forget: Found, cancel: Found): boolean {
  return forget.path.includes(node) && cancel.path.includes(node);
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
  const { text, viewport, forget, cancel, heading } = reading.geometry;
  return `${heading ? `heading ${box(heading)}, ` : ""}text ${box(text)}, viewport ${box(viewport)}, Forget ${box(forget)}, Cancel ${box(cancel)}`;
}
