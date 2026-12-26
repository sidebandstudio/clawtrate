// A flowchart (F-639), read and laid out by the app's own code: its nodes in the common shapes,
// edges of the common kinds with their labels, and subgraphs, laid out in layers along its
// direction. Every edge runs between the rows of boxes, never through one; every label has a
// place of its own in the row between; a subgraph keeps its nodes together. After the layout the
// picture is checked as a person would look at it, and one that fails (an edge through a box,
// labels that collide, a subgraph that holds another's node) is refused: its source shows.

import { MAX_MERMAID_EDGES, MAX_MERMAID_NESTING, MAX_MERMAID_NODES } from "@clawtrate/core";
import { DiagramRefused } from "./sequence.ts";
import {
  circle,
  type Colours,
  decoded,
  LINE_HEIGHT,
  line,
  type Measure,
  picture,
  polygon,
  polyline,
  rect,
  text,
} from "./svg.ts";

export type Direction = "TB" | "BT" | "LR" | "RL";
export type ShapeKind =
  | "rect"
  | "round"
  | "stadium"
  | "subroutine"
  | "cylinder"
  | "circle"
  | "diamond"
  | "hexagon"
  | "lean"
  | "leanBack"
  | "flag";
export type FlowNode = { id: string; label: string[]; shape: ShapeKind; group: number | null };
export type FlowEdge = {
  from: number;
  to: number;
  label: string[] | null;
  line: "solid" | "dotted" | "thick";
  head: "arrow" | "circle" | "cross" | "none";
  both: boolean;
};
export type Subgraph = { id: string; label: string[]; parent: number | null };
export type Flowchart = {
  direction: Direction;
  nodes: FlowNode[];
  edges: FlowEdge[];
  groups: Subgraph[];
};

/** The most boxes, real and in-between, a layout may hold before it is refused as too large. */
const MAX_VERTICES = 2_000;

const ID = String.raw`[\p{L}\p{N}_]+`;
// A node's shape by its brackets, the longest openings first.
const SHAPES: Array<[string, string, ShapeKind]> = [
  ["([", "])", "stadium"],
  ["[[", "]]", "subroutine"],
  ["[(", ")]", "cylinder"],
  ["((", "))", "circle"],
  ["{{", "}}", "hexagon"],
  ["[/", "/]", "lean"],
  ["[\\", "\\]", "leanBack"],
  ["[", "]", "rect"],
  ["(", ")", "round"],
  ["{", "}", "diamond"],
  [">", "]", "flag"],
];
// Edges: the line and its ends. Longest first, so `-.->` is never read as `-`.
type Link = { line: FlowEdge["line"]; head: FlowEdge["head"]; both: boolean };
const LINKS: Array<[string, Link]> = [
  ["<-.->", { line: "dotted", head: "arrow", both: true }],
  ["<==>", { line: "thick", head: "arrow", both: true }],
  ["<-->", { line: "solid", head: "arrow", both: true }],
  // Read only where a link is due, after a node: `ops o--o xray` joins the nodes `ops` and `xray`.
  ["o--o", { line: "solid", head: "circle", both: true }],
  ["x--x", { line: "solid", head: "cross", both: true }],
  ["-.->", { line: "dotted", head: "arrow", both: false }],
  ["-.-", { line: "dotted", head: "none", both: false }],
  ["==>", { line: "thick", head: "arrow", both: false }],
  ["===", { line: "thick", head: "none", both: false }],
  ["--o", { line: "solid", head: "circle", both: false }],
  ["--x", { line: "solid", head: "cross", both: false }],
  ["-->", { line: "solid", head: "arrow", both: false }],
  ["---", { line: "solid", head: "none", both: false }],
];

const labelOf = (raw: string): string[] => {
  let inner = raw.trim();
  if (inner.length >= 2 && inner.startsWith('"') && inner.endsWith('"')) inner = inner.slice(1, -1);
  return inner.split(/<br\s*\/?>/i).map((part) => decoded(part.trim()));
};

/** Read a flowchart's source, its first statement `flowchart` or `graph` with a direction. */
export function parseFlowchart(source: string): Flowchart {
  const nodes: FlowNode[] = [];
  const index = new Map<string, number>();
  const edges: FlowEdge[] = [];
  const groups: Subgraph[] = [];
  const open: number[] = [];
  let direction: Direction | null = null;
  const lines = source.split(/\r\n|\r|\n/);
  const node = (id: string, at: number): number => {
    const known = index.get(id);
    if (known !== undefined) return known;
    if (groups.some((each) => each.id === id)) throw new DiagramRefused("layout", at);
    if (nodes.length >= MAX_MERMAID_NODES) throw new DiagramRefused("bound", at);
    nodes.push({ id, label: [id], shape: "rect", group: open.at(-1) ?? null });
    index.set(id, nodes.length - 1);
    return nodes.length - 1;
  };
  /** A node at the start of `text`: its id and, when given, its shape and label; and the rest. */
  const nodeAt = (text: string, at: number): { node: number; rest: string } => {
    const match = new RegExp(`^(${ID})`, "u").exec(text);
    if (!match) throw new DiagramRefused("parse", at);
    const id = match[1]!;
    let rest = text.slice(id.length);
    const known = index.has(id);
    const which = node(id, at);
    for (const [openBracket, close, shape] of SHAPES) {
      if (!rest.startsWith(openBracket)) continue;
      // A quoted label may hold the closing bracket: it ends at its closing quote.
      const from = openBracket.length;
      const quoted = rest[from] === '"' ? rest.indexOf('"', from + 1) : -1;
      const end = rest.indexOf(close, quoted === -1 ? from : quoted + 1);
      if (end === -1 || (rest[from] === '"' && quoted === -1))
        throw new DiagramRefused("parse", at);
      const label = labelOf(rest.slice(from, end));
      nodes[which] = { ...nodes[which]!, label, shape };
      rest = rest.slice(end + close.length);
      break;
    }
    // A node keeps the subgraph it was first named in.
    if (!known && nodes[which]!.group === null) nodes[which]!.group = open.at(-1) ?? null;
    return { node: which, rest: rest.trimStart() };
  };
  for (let at = 0; at < lines.length; at += 1) {
    const number = at + 1;
    const statement = lines[at]!.replace(/;\s*$/, "").trim();
    if (statement === "" || statement.startsWith("%%")) continue;
    let match: RegExpExecArray | null;
    if (direction === null) {
      match = /^(?:flowchart|graph)(?:\s+(TB|TD|BT|LR|RL))?$/.exec(statement);
      if (!match) throw new DiagramRefused("parse", number);
      direction = match[1] === undefined || match[1] === "TD" ? "TB" : (match[1] as Direction);
      continue;
    }
    // What changes only colours, classes, links or a subgraph's own direction: not drawn.
    if (/^(classDef|class|style|linkStyle|click|direction)\b/.test(statement)) continue;
    if (
      (match = new RegExp(`^subgraph\\s+(${ID})(?:\\s*\\[(.*)\\])?$|^subgraph\\s+(.+)$`, "u").exec(
        statement,
      ))
    ) {
      if (open.length >= MAX_MERMAID_NESTING) throw new DiagramRefused("bound", number);
      const id = match[1] ?? match[3]!.trim();
      const label = match[2] !== undefined ? labelOf(match[2]) : labelOf(match[1] ?? match[3]!);
      if (index.has(id) || groups.some((each) => each.id === id))
        throw new DiagramRefused("layout", number);
      groups.push({ id, label, parent: open.at(-1) ?? null });
      open.push(groups.length - 1);
      continue;
    }
    if (statement === "end") {
      if (open.length === 0) throw new DiagramRefused("parse", number);
      open.pop();
      continue;
    }
    // A chain: a node or nodes (`A & B`), then links, each to the next node or nodes.
    let rest = statement;
    const nodesAt = (): number[] => {
      const out: number[] = [];
      for (;;) {
        const read = nodeAt(rest, number);
        out.push(read.node);
        rest = read.rest;
        if (!rest.startsWith("&")) return out;
        rest = rest.slice(1).trimStart();
      }
    };
    let sources = nodesAt();
    while (rest !== "") {
      let link: Link | null = null;
      let label: string[] | null = null;
      // `A -- text --> B` and `A -. text .-> B`: the text between the link's two halves.
      const between = /^(--|-\.|==)\s+(.+?)\s+(-->|---|\.->|-\.-|==>|===)/.exec(rest);
      if (between) {
        const token = `${between[1]}${between[3]}`
          .replace("---->", "-->")
          .replace("-----", "---")
          .replace("-..->", "-.->")
          .replace("-.-.-", "-.-")
          .replace("=====", "===")
          .replace("====>", "==>");
        link = LINKS.find(([each]) => each === token)?.[1] ?? null;
        label = labelOf(between[2]!);
        rest = rest.slice(between[0].length).trimStart();
      } else {
        const found = LINKS.find(([token]) => rest.startsWith(token));
        if (found) {
          link = found[1];
          rest = rest.slice(found[0].length).trimStart();
          const piped = /^\|([^|]*)\|/.exec(rest);
          if (piped) {
            label = labelOf(piped[1]!);
            rest = rest.slice(piped[0].length).trimStart();
          }
        }
      }
      if (!link) throw new DiagramRefused("parse", number);
      const targets = nodesAt();
      for (const from of sources)
        for (const to of targets) {
          if (edges.length >= MAX_MERMAID_EDGES) throw new DiagramRefused("bound", number);
          edges.push({ from, to, label: label?.some(Boolean) ? label : null, ...link });
        }
      sources = targets;
    }
  }
  if (direction === null || nodes.length === 0) throw new DiagramRefused("parse", lines.length);
  if (open.length > 0) throw new DiagramRefused("parse", lines.length);
  return { direction, nodes, edges, groups };
}

// The layout -----------------------------------------------------------------------------------

const PAD = 10;
const GAP = 28;
const ROW_GAP = 22;
const MARGIN = 16;
const GROUP_PAD = 12;
const TITLE = LINE_HEIGHT + 6;
/** A subgraph's title band, as deep as its lines. */
const titleHeight = (lines: string[]) => lines.length * LINE_HEIGHT + 6;
/** How far a node's loop to itself reaches out of its side. */
const LOOP = 22;
/** The longest mark at an edge's end: an arrow's head. */
const MARK = 10;
/** The most room between two rows, for edges that cross far between them. */
const MOST_ROW_GAP = 56;

export type Box = { x: number; y: number; w: number; h: number };
export type FlowLayout = {
  width: number;
  height: number;
  /** Each box, with where each line of its label is drawn. */
  nodes: Array<Box & { label: string[]; shape: ShapeKind; lines: Box[] }>;
  edges: Array<{
    points: Array<[number, number]>;
    line: FlowEdge["line"];
    head: FlowEdge["head"];
    both: boolean;
    from: number;
    to: number;
    label: (Box & { lines: string[] }) | null;
  }>;
  groups: Array<Box & { label: string[]; title: Box }>;
};

/** How far from a box's middle the far edge of each line of its label lies, up or down. */
const lineReach = (count: number) =>
  Array.from({ length: count }, (_, at) => Math.abs(at - (count - 1) / 2) * LINE_HEIGHT + 9);

/**
 * A node's box for its label and shape. A diamond, a circle and a stadium curve in toward their
 * text, so each is sized to hold every line of its label where that line is drawn.
 */
function sizeOf(node: FlowNode, measure: Measure): { w: number; h: number } {
  const widths = node.label.map((each) => measure(each));
  const textW = Math.max(...widths, 8);
  const textH = node.label.length * LINE_HEIGHT;
  const reach = lineReach(node.label.length);
  const w =
    textW + 2 * PAD + (["subroutine", "lean", "leanBack", "flag"].includes(node.shape) ? 16 : 0);
  const h = textH + 2 * PAD;
  if (node.shape === "diamond") {
    // Every line's corners inside |x|/a + |y|/b <= 1: the smallest diamond of the heights tried.
    let best = { w: Infinity, h: Infinity };
    for (let step = 0; step <= 16; step += 1) {
      const b = (textH / 2 + PAD) * (1.3 + step * 0.1);
      const a = Math.max(...widths.map((each, at) => (each / 2 + 6) / (1 - reach[at]! / b)));
      if (4 * a * b < best.w * best.h) best = { w: 2 * a, h: 2 * b };
    }
    return { w: Math.max(best.w, 40), h: best.h };
  }
  if (node.shape === "circle") {
    const r = Math.max(...widths.map((each, at) => Math.hypot(each / 2, reach[at]!))) + 8;
    return { w: 2 * r, h: 2 * r };
  }
  if (node.shape === "stadium") {
    const r = h / 2;
    const ends = widths.map(
      (each, at) => each + 2 * (r - Math.sqrt(Math.max(0, r * r - reach[at]! ** 2)) + 6),
    );
    return { w: Math.max(w, 40, h, ...ends), h };
  }
  if (node.shape === "hexagon") return { w: w + 20, h };
  if (node.shape === "cylinder") return { w, h: h + 12 };
  return { w: Math.max(w, 40), h };
}

/** Where each line of a box's label is drawn, as the picture draws it. */
function linesOf(label: string[], cx: number, cy: number, measure: Measure): Box[] {
  return label.map((each, at) => {
    const base = cy - ((label.length - 1) * LINE_HEIGHT) / 2 + 5 + at * LINE_HEIGHT;
    const w = measure(each);
    return { x: cx - w / 2, y: base - 12, w, h: 16 };
  });
}

type Vertex = {
  /** A real node's index, or null for a point an edge passes through. */
  node: number | null;
  /** The edge it belongs to, when it is a point. */
  edge: number | null;
  /** Its label's lines, when the edge's label sits here. */
  label: string[] | null;
  /** The subgraph it keeps room for, in a row where none of the subgraph's own lies. */
  filler: number | null;
  rank: number;
  /** Across the rows and along them, as laid out before the direction is applied. */
  cross: number;
  crossSize: number;
  mainSize: number;
  /** The subgraphs it lies in, outermost first. */
  path: number[];
  order: number;
};

/** Lay a flowchart out in layers along its direction. */
export function layoutFlowchart(chart: Flowchart, measure: Measure): FlowLayout {
  const { nodes, edges, groups } = chart;
  const across = chart.direction === "LR" || chart.direction === "RL";
  const flip = chart.direction === "BT" || chart.direction === "RL";
  const pathOf = (group: number | null): number[] => {
    const out: number[] = [];
    for (let at = group; at !== null; at = groups[at]!.parent) out.unshift(at);
    return out;
  };
  // A subgraph's title band: as deep as its lines.
  const titleHOf = groups.map((each) => titleHeight(each.label));
  const tallestTitle = Math.max(TITLE, ...titleHOf);
  const sizes = nodes.map((each) => sizeOf(each, measure));
  // A node's loop to itself, out of its side across the rows, with room kept for it and its label.
  const loops = nodes.map(() => [] as number[]);
  edges.forEach((edge, at) => {
    if (edge.from === edge.to) loops[edge.from]!.push(at);
  });
  if (loops.some((each) => each.length > 1)) throw new DiagramRefused("layout");
  const loopRoom = loops.map((each) => {
    if (each.length === 0) return 0;
    const own = edges[each[0]!]!.label;
    const labelW = own ? Math.max(...own.map((line) => measure(line))) + 8 : 0;
    const labelH = own ? own.length * LINE_HEIGHT + 4 : 0;
    return LOOP + 4 + (own ? (across ? labelH : labelW) + 4 : 0);
  });
  // Along the rows, the loop's label stays within its node's row.
  const loopLength = loops.map((each) => {
    const own = each.length ? edges[each[0]!]!.label : null;
    if (!own) return 0;
    return across
      ? Math.max(...own.map((line) => measure(line))) + 8
      : own.length * LINE_HEIGHT + 4;
  });
  // Break cycles: an edge back to a node still being walked is laid out the other way.
  const outgoing = nodes.map(() => [] as number[]);
  edges.forEach((edge, at) => {
    if (edge.from !== edge.to) outgoing[edge.from]!.push(at);
  });
  const reversed = new Set<number>();
  const state = nodes.map(() => 0);
  const walk = (start: number) => {
    const stack: Array<{ node: number; next: number }> = [{ node: start, next: 0 }];
    state[start] = 1;
    while (stack.length) {
      const top = stack.at(-1)!;
      const out = outgoing[top.node]!;
      if (top.next >= out.length) {
        state[top.node] = 2;
        stack.pop();
        continue;
      }
      const edge = out[top.next++]!;
      const to = edges[edge]!.to;
      if (state[to] === 1) reversed.add(edge);
      else if (state[to] === 0) {
        state[to] = 1;
        stack.push({ node: to, next: 0 });
      }
    }
  };
  nodes.forEach((_, at) => {
    if (state[at] === 0) walk(at);
  });
  const oriented = edges.map((edge, at) =>
    reversed.has(at) ? { from: edge.to, to: edge.from } : { from: edge.from, to: edge.to },
  );
  // Ranks: the longest path to each node, doubled so every edge has a row between its ends.
  const rank = nodes.map(() => 0);
  for (let pass = 0; pass < nodes.length; pass += 1) {
    let moved = false;
    oriented.forEach(({ from, to }, at) => {
      if (from === to || edges[at]!.from === edges[at]!.to) return;
      if (rank[to]! < rank[from]! + 2) {
        rank[to] = rank[from]! + 2;
        moved = true;
      }
    });
    if (!moved) break;
  }
  const vertices: Vertex[] = nodes.map((each, at) => ({
    node: at,
    edge: null,
    label: null,
    filler: null,
    rank: rank[at]!,
    cross: 0,
    crossSize: (across ? sizes[at]!.h : sizes[at]!.w) + loopRoom[at]!,
    mainSize: Math.max(across ? sizes[at]!.w : sizes[at]!.h, loopLength[at]!),
    path: pathOf(each.group),
    order: at,
  }));
  // Each edge: a chain of points through the rows between its ends; its label on the middle one.
  const chains: number[][] = [];
  oriented.forEach(({ from, to }, at) => {
    const edge = edges[at]!;
    if (edge.from === edge.to) {
      chains.push([from]);
      return;
    }
    const chain = [from];
    const common: number[] = [];
    const a = vertices[from]!.path;
    const b = vertices[to]!.path;
    for (let level = 0; level < Math.min(a.length, b.length) && a[level] === b[level]; level += 1)
      common.push(a[level]!);
    const middle = Math.floor((rank[from]! + rank[to]!) / 2);
    for (let r = rank[from]! + 1; r < rank[to]!; r += 1) {
      const labelled = edge.label && r === middle;
      const labelW = labelled ? Math.max(...edge.label!.map((each) => measure(each))) + 8 : 0;
      const labelH = labelled ? edge.label!.length * LINE_HEIGHT + 4 : 0;
      vertices.push({
        node: null,
        edge: at,
        label: labelled ? edge.label : null,
        filler: null,
        rank: r,
        cross: 0,
        crossSize: labelled ? (across ? labelH : labelW) : 8,
        mainSize: labelled ? (across ? labelW : labelH) : 0,
        path: common,
        order: nodes.length + at,
      });
      if (vertices.length > MAX_VERTICES) throw new DiagramRefused("bound");
      chain.push(vertices.length - 1);
    }
    chain.push(to);
    chains.push(chain);
  });
  // Each subgraph's rows, first to last; in a row between where none of its own lies, a point that
  // keeps its place, so the rows around it never take the room its frame will need.
  const rangeOf = groups.map(() => [Infinity, -Infinity] as [number, number]);
  for (const v of vertices)
    for (const g of v.path)
      rangeOf[g] = [Math.min(rangeOf[g]![0], v.rank), Math.max(rangeOf[g]![1], v.rank)];
  groups.forEach((_, g) => {
    const [first, last] = rangeOf[g]!;
    for (let r = first + 1; r < last; r += 1) {
      if (vertices.some((v) => v.rank === r && v.path.includes(g))) continue;
      vertices.push({
        node: null,
        edge: null,
        label: null,
        filler: g,
        rank: r,
        cross: 0,
        crossSize: 0,
        mainSize: 0,
        path: pathOf(g),
        order: vertices.length,
      });
      if (vertices.length > MAX_VERTICES) throw new DiagramRefused("bound");
    }
  });
  const maxRank = Math.max(...vertices.map((each) => each.rank));
  const layers: number[][] = Array.from({ length: maxRank + 1 }, () => []);
  vertices.forEach((each, at) => layers[each.rank]!.push(at));
  for (const layer of layers) layer.sort((a, b) => vertices[a]!.order - vertices[b]!.order);
  // Each vertex's neighbours in the rows above and below.
  const up = vertices.map(() => [] as number[]);
  const down = vertices.map(() => [] as number[]);
  for (const chain of chains)
    for (let at = 1; at < chain.length; at += 1) {
      down[chain[at - 1]!]!.push(chain[at]!);
      up[chain[at]!]!.push(chain[at - 1]!);
    }
  const position = new Map<number, number>();
  const placeOrders = () =>
    layers.forEach((layer) => layer.forEach((v, at) => position.set(v, at)));
  placeOrders();
  // Subgraphs side by side keep one order in every row, so their frames never cross: each one's
  // place is where its own lie on average, across all its rows.
  let groupOrder = groups.map((_, g) => g);
  const orderGroups = () => {
    const mean = groups.map((_, g) => {
      let sum = 0;
      let count = 0;
      layers.forEach((layer) =>
        layer.forEach((v, at) => {
          if (!vertices[v]!.path.includes(g)) return;
          sum += (at + 0.5) / layer.length;
          count += 1;
        }),
      );
      return count ? sum / count : 0;
    });
    const sorted = groups.map((_, g) => g).sort((a, b) => mean[a]! - mean[b]! || a - b);
    groupOrder = groups.map(() => 0);
    sorted.forEach((g, at) => (groupOrder[g] = at));
  };
  /** Sort a row by `key`, keeping each subgraph's vertices together, nested ones inside. */
  const sortLayer = (layer: number[], key: Map<number, number>) => {
    // A subgraph's key here: the mean of its own; then subgraphs beside each other trade keys so
    // they stand in their one order.
    const local = new Map<number, number>();
    const present = new Set(layer.flatMap((v) => vertices[v]!.path));
    for (const g of present) {
      const members = layer.filter((v) => vertices[v]!.path.includes(g));
      local.set(g, members.reduce((sum, v) => sum + key.get(v)!, 0) / members.length);
    }
    const siblings = new Map<number | null, number[]>();
    for (const g of present)
      siblings.set(groups[g]!.parent, [...(siblings.get(groups[g]!.parent) ?? []), g]);
    for (const list of siblings.values()) {
      const keys = list.map((g) => local.get(g)!).sort((a, b) => a - b);
      list.sort((a, b) => groupOrder[a]! - groupOrder[b]!);
      list.forEach((g, at) => local.set(g, keys[at]!));
    }
    layer.sort((a, b) => {
      const pa = vertices[a]!.path;
      const pb = vertices[b]!.path;
      for (let level = 0; ; level += 1) {
        const ga = pa[level];
        const gb = pb[level];
        if (ga === gb && ga !== undefined) continue;
        const ka = ga === undefined ? key.get(a)! : local.get(ga)!;
        const kb = gb === undefined ? key.get(b)! : local.get(gb)!;
        if (ka !== kb) return ka - kb;
        if (ga !== gb)
          return (
            (ga === undefined ? -1 : groupOrder[ga]!) - (gb === undefined ? -1 : groupOrder[gb]!)
          );
        return vertices[a]!.order - vertices[b]!.order;
      }
    });
  };
  // The first order: as written, each subgraph's together.
  orderGroups();
  for (const layer of layers) sortLayer(layer, new Map(layer.map((v, at) => [v, at])));
  placeOrders();
  const crossings = () => {
    let count = 0;
    for (let r = 0; r < maxRank; r += 1) {
      const pairs: Array<[number, number]> = [];
      for (const v of layers[r]!)
        for (const w of down[v]!) pairs.push([position.get(v)!, position.get(w)!]);
      for (let i = 0; i < pairs.length; i += 1)
        for (let j = i + 1; j < pairs.length; j += 1)
          if ((pairs[i]![0] - pairs[j]![0]) * (pairs[i]![1] - pairs[j]![1]) < 0) count += 1;
    }
    return count;
  };
  let best = layers.map((layer) => [...layer]);
  let fewest = crossings();
  for (let sweep = 0; sweep < 8 && fewest > 0; sweep += 1) {
    const downward = sweep % 2 === 0;
    orderGroups();
    const order = downward ? layers.map((_, r) => r) : layers.map((_, r) => maxRank - r);
    for (const r of order) {
      const layer = layers[r]!;
      const key = new Map<number, number>();
      for (const v of layer) {
        const near = downward ? up[v]! : down[v]!;
        key.set(
          v,
          near.length
            ? near.reduce((sum, w) => sum + position.get(w)!, 0) / near.length
            : position.get(v)!,
        );
      }
      sortLayer(layer, key);
      layer.forEach((v, at) => position.set(v, at));
    }
    const now = crossings();
    if (now < fewest) {
      fewest = now;
      best = layers.map((layer) => [...layer]);
    }
  }
  best.forEach((layer, r) => (layers[r] = layer));
  placeOrders();
  // Across the rows: each vertex near the mean of its neighbours, never nearer its neighbour in
  // the row than their sizes and the gap, more where they lie in different subgraphs.
  const gapBetween = (a: number, b: number) => {
    const pa = vertices[a]!.path;
    const pb = vertices[b]!.path;
    let shared = 0;
    while (shared < pa.length && shared < pb.length && pa[shared] === pb[shared]) shared += 1;
    const apart = pa.length - shared + (pb.length - shared);
    const point = vertices[a]!.node === null && vertices[b]!.node === null;
    return (point ? GAP / 2 : GAP) + apart * (GROUP_PAD + (across ? tallestTitle : 0));
  };
  for (const layer of layers) {
    let at = 0;
    for (let i = 0; i < layer.length; i += 1) {
      const v = vertices[layer[i]!]!;
      if (i > 0)
        at += vertices[layer[i - 1]!]!.crossSize / 2 + gapBetween(layer[i - 1]!, layer[i]!);
      at += i > 0 ? v.crossSize / 2 : 0;
      v.cross = at;
    }
  }
  for (let pass = 0; pass < 12; pass += 1) {
    const downward = pass % 2 === 0;
    const order = downward ? layers.map((_, r) => r) : layers.map((_, r) => maxRank - r);
    for (const r of order) {
      const layer = layers[r]!;
      const wanted = layer.map((v) => {
        const filler = vertices[v]!.filler;
        if (filler !== null) {
          const own = vertices.filter((w) => w.filler === null && w.path.includes(filler));
          return own.reduce((sum, w) => sum + w.cross, 0) / own.length;
        }
        const near = [...up[v]!, ...down[v]!];
        return near.length
          ? near.reduce((sum, w) => sum + vertices[w]!.cross, 0) / near.length
          : vertices[v]!.cross;
      });
      // From the left, then from the right, each as near its wish as the row allows; the mean.
      const left = [...wanted];
      for (let i = 1; i < layer.length; i += 1) {
        const min =
          left[i - 1]! +
          (vertices[layer[i - 1]!]!.crossSize + vertices[layer[i]!]!.crossSize) / 2 +
          gapBetween(layer[i - 1]!, layer[i]!);
        left[i] = Math.max(left[i]!, min);
      }
      const right = [...wanted];
      for (let i = layer.length - 2; i >= 0; i -= 1) {
        const max =
          right[i + 1]! -
          (vertices[layer[i]!]!.crossSize + vertices[layer[i + 1]!]!.crossSize) / 2 -
          gapBetween(layer[i]!, layer[i + 1]!);
        right[i] = Math.min(right[i]!, max);
      }
      const mean = layer.map((_, i) => (left[i]! + right[i]!) / 2);
      // The mean can pull two neighbours too near: settle from the left once more.
      for (let i = 1; i < layer.length; i += 1) {
        const min =
          mean[i - 1]! +
          (vertices[layer[i - 1]!]!.crossSize + vertices[layer[i]!]!.crossSize) / 2 +
          gapBetween(layer[i - 1]!, layer[i]!);
        mean[i] = Math.max(mean[i]!, min);
      }
      layer.forEach((v, i) => (vertices[v]!.cross = mean[i]!));
    }
  }
  // Subgraphs' frames apart: across all its rows a subgraph's frame spans from its first to its
  // last, so whatever isn't its own, in any of those rows, is kept outside it, pushed on.
  const below = (g: number) =>
    groups.filter((each) => each.parent === g).map((each) => groups.indexOf(each));
  const byDepth = groups.map((_, g) => g).sort((a, b) => pathOf(b).length - pathOf(a).length);
  const settleRow = (layer: number[]) => {
    for (let i = 1; i < layer.length; i += 1) {
      const least =
        vertices[layer[i - 1]!]!.cross +
        (vertices[layer[i - 1]!]!.crossSize + vertices[layer[i]!]!.crossSize) / 2 +
        gapBetween(layer[i - 1]!, layer[i]!);
      if (vertices[layer[i]!]!.cross < least) vertices[layer[i]!]!.cross = least;
    }
  };
  const titleWOf = groups.map(
    (each) => Math.max(...each.label.map((line) => measure(line, true))) + 2 * PAD,
  );
  // Down the page, the boxes in a subgraph's top row whose edges come in from above it: its title
  // must find room beside those lines.
  const fromAbove = new Set<number>();
  for (const chain of chains) if (chain.length > 1) fromAbove.add(flip ? chain[0]! : chain.at(-1)!);
  for (let pass = 0; pass < 60 && groups.length > 0; pass += 1) {
    const lo: number[] = [];
    const hi: number[] = [];
    for (const g of byDepth) {
      const own = vertices.filter((v) => v.path.at(-1) === g);
      const inner = below(g);
      lo[g] =
        Math.min(...own.map((v) => v.cross - v.crossSize / 2), ...inner.map((c) => lo[c]!)) -
        GROUP_PAD -
        (across ? titleHOf[g]! : 0);
      hi[g] =
        Math.max(...own.map((v) => v.cross + v.crossSize / 2), ...inner.map((c) => hi[c]!)) +
        GROUP_PAD;
      // Down the page, a frame is at least as wide as its title, and has room for it beside the
      // lines that come into its top row.
      if (!across) {
        const top = flip ? rangeOf[g]![1] : rangeOf[g]![0];
        const lines = nodes.flatMap((_, n) =>
          rank[n] === top && fromAbove.has(n) && vertices[n]!.path.includes(g)
            ? [vertices[n]!.cross - loopRoom[n]! / 2 + sizes[n]!.w * 0.3]
            : [],
        );
        const room = lines.length ? Math.max(...lines) + 4 : lo[g]!;
        hi[g] = Math.max(hi[g]!, lo[g]! + titleWOf[g]!, room + titleWOf[g]!);
      }
    }
    let moved = false;
    groups.forEach((_, g) => {
      const level = pathOf(g).length - 1;
      const outer = pathOf(g).slice(0, level);
      // Only what shares this subgraph's parents and lies beside it, not in it.
      const beside = (v: number) => {
        const path = vertices[v]!.path;
        return outer.every((each, at) => path[at] === each) && path[level] !== g;
      };
      const [first, last] = rangeOf[g]!;
      for (let r = first; r <= last; r += 1) {
        const layer = layers[r]!;
        const mine = layer.flatMap((v, at) => (vertices[v]!.path.includes(g) ? [at] : []));
        if (mine.length === 0) continue;
        layer.forEach((v, at) => {
          if (!beside(v)) return;
          const u = vertices[v]!;
          // What lies beside: a subgraph's whole frame, or a vertex alone.
          const other = u.path[level];
          const ownLo = other === undefined ? u.cross - u.crossSize / 2 : lo[other]!;
          const ownHi = other === undefined ? u.cross + u.crossSize / 2 : hi[other]!;
          const shift = (group: number | undefined, by: number) => {
            if (group === undefined) u.cross += by;
            else for (const w of vertices) if (w.path.includes(group)) w.cross += by;
            if (group !== undefined) {
              lo[group] = lo[group]! + by;
              hi[group] = hi[group]! + by;
            }
            moved = true;
          };
          if (at < mine[0]!) {
            const by = ownHi + GAP / 2 - lo[g]!;
            if (by > 0.01) shift(g, by);
          } else if (at > mine.at(-1)!) {
            const by = hi[g]! + GAP / 2 - ownLo;
            if (by > 0.01) shift(other, by);
          }
        });
      }
    });
    layers.forEach(settleRow);
    if (!moved) break;
  }
  // A node's own centre across the rows: its vertex's, less half the room kept for its loop.
  const centreOf = (v: number) => vertices[v]!.cross - (v < nodes.length ? loopRoom[v]! / 2 : 0);
  // Where each edge leaves and meets a node: spread along the node's side in the order of where
  // the edges go, so edges between the same rows never share a line.
  const leaveAt = new Map<number, number>();
  const meetAt = new Map<number, number>();
  const spread = (
    node: number,
    ends: Array<{ chain: number; next: number; far: number }>,
    into: Map<number, number>,
  ) => {
    ends.sort((a, b) => vertices[a.next]!.cross - vertices[b.next]!.cross || a.chain - b.chain);
    const size = across ? sizes[node]!.h : sizes[node]!.w;
    // A diamond's or a circle's edges leave and meet it at its point, as a person draws them: only
    // those between the same two boxes lie side by side.
    const pointed = nodes[node]!.shape === "diamond" || nodes[node]!.shape === "circle";
    for (const each of ends) {
      const beside = pointed ? ends.filter((other) => other.far === each.far) : ends;
      const between = beside.length - 1;
      const step = between > 0 ? Math.min(14, (size * (pointed ? 0.3 : 0.6)) / between) : 0;
      into.set(each.chain, centreOf(node) + (beside.indexOf(each) - between / 2) * step);
    }
  };
  nodes.forEach((_, n) => {
    const leaving: Array<{ chain: number; next: number; far: number }> = [];
    const meeting: Array<{ chain: number; next: number; far: number }> = [];
    chains.forEach((chain, at) => {
      if (chain.length < 2) return;
      if (chain[0] === n) leaving.push({ chain: at, next: chain[1]!, far: chain.at(-1)! });
      if (chain.at(-1) === n) meeting.push({ chain: at, next: chain.at(-2)!, far: chain[0]! });
    });
    spread(n, leaving, leaveAt);
    spread(n, meeting, meetAt);
  });
  // Each edge's path across the rows, before the direction: straight along its row through every
  // row it passes, slanting only in the room between rows, where nothing else is drawn.
  const portsOf = chains.map((chain, at) =>
    chain.map((v, i) =>
      i === 0 ? leaveAt.get(at)! : i === chain.length - 1 ? meetAt.get(at)! : vertices[v]!.cross,
    ),
  );
  // Along the rows: each row as deep as its deepest vertex, and the room after it wider when
  // edges cross far in it, so they slant rather than lie flat.
  const rowSize = layers.map((layer) => Math.max(0, ...layer.map((v) => vertices[v]!.mainSize)));
  const gapAfter = layers.map(() => ROW_GAP);
  chains.forEach((chain, at) => {
    for (let i = 1; i < chain.length; i += 1) {
      const r = vertices[chain[i - 1]!]!.rank;
      const shift = Math.abs(portsOf[at]![i]! - portsOf[at]![i - 1]!);
      gapAfter[r] = Math.max(gapAfter[r]!, Math.min(MOST_ROW_GAP, shift * 0.25));
    }
  });
  // Room between rows for subgraphs' frames, and their titles when the chart runs down: at the
  // start of the room after a row, for the frames that end there, and at its end, for those that
  // begin in the next row. An edge crosses those straight and slants only in the room between.
  const roomPrev = layers.map(() => 0);
  const roomNext = layers.map(() => 0);
  groups.forEach((_, g) => {
    const [first, last] = rangeOf[g]!;
    const titled = across ? 0 : titleHOf[g]!;
    if (first > 0) roomNext[first - 1] = roomNext[first - 1]! + GROUP_PAD + (flip ? 0 : titled);
    if (last < maxRank) roomPrev[last] = roomPrev[last]! + GROUP_PAD + (flip ? titled : 0);
  });
  layers.forEach((_, r) => {
    const room = roomPrev[r]! + roomNext[r]!;
    if (room > 0) gapAfter[r] = Math.max(gapAfter[r]!, room + ROW_GAP / 2);
  });
  const rowAt: number[] = [];
  let main = 0;
  const placeRows = () => {
    main = 0;
    layers.forEach((_, r) => {
      rowAt[r] = main + rowSize[r]! / 2;
      main += rowSize[r]! + gapAfter[r]!;
    });
  };
  placeRows();
  // Across the page, a frame is at least as long as its title: room after its last row.
  if (across) {
    for (const g of byDepth) {
      const [first, last] = rangeOf[g]!;
      const span =
        rowAt[last]! + rowSize[last]! / 2 - (rowAt[first]! - rowSize[first]! / 2) + 2 * GROUP_PAD;
      if (titleWOf[g]! > span && last < maxRank)
        gapAfter[last] = gapAfter[last]! + titleWOf[g]! - span;
      placeRows();
    }
  }
  const extent = main - gapAfter[maxRank]!;
  // The direction: across or down, and which way.
  const minCross = Math.min(...vertices.map((v) => v.cross - v.crossSize / 2));
  const toXY = (cross: number, along: number): [number, number] => {
    const c = cross - minCross;
    const m = flip ? extent - along : along;
    return across ? [m, c] : [c, m];
  };
  const layout: FlowLayout = { width: 0, height: 0, nodes: [], edges: [], groups: [] };
  nodes.forEach((each, at) => {
    const [cx, cy] = toXY(centreOf(at), rowAt[rank[at]!]!);
    layout.nodes.push({
      x: cx - sizes[at]!.w / 2,
      y: cy - sizes[at]!.h / 2,
      w: sizes[at]!.w,
      h: sizes[at]!.h,
      label: each.label,
      shape: each.shape,
      lines: linesOf(each.label, cx, cy, measure),
    });
  });
  chains.forEach((chain, at) => {
    const edge = edges[at]!;
    const ports = portsOf[at]!;
    const raw: Array<[number, number]> = [];
    chain.forEach((v, i) => {
      const r = vertices[v]!.rank;
      const start = rowAt[r]! - rowSize[r]! / 2;
      const stop = rowAt[r]! + rowSize[r]! / 2;
      if (i > 0) {
        const before = r - 1;
        const left = rowAt[before]! + rowSize[before]! / 2;
        raw.push([ports[i - 1]!, left + roomPrev[before]!], [ports[i]!, start - roomNext[before]!]);
      }
      if (i === 0) raw.push([centreOf(v), rowAt[r]!], [ports[i]!, stop]);
      else if (i === chain.length - 1) raw.push([ports[i]!, start], [centreOf(v), rowAt[r]!]);
      // A label's own place is on its line.
      else if (vertices[v]!.label)
        raw.push([ports[i]!, start], [ports[i]!, rowAt[r]!], [ports[i]!, stop]);
      else raw.push([ports[i]!, start], [ports[i]!, stop]);
    });
    let path = raw
      .filter((p, i) => i === 0 || p[0] !== raw[i - 1]![0] || p[1] !== raw[i - 1]![1])
      .map(([c, m]) => toXY(c, m));
    if (reversed.has(at)) path = path.reverse();
    const labelVertex = chain.find((v) => vertices[v]!.label);
    let label: FlowLayout["edges"][number]["label"] = null;
    if (labelVertex !== undefined) {
      const [cx, cy] = toXY(vertices[labelVertex]!.cross, rowAt[vertices[labelVertex]!.rank]!);
      const w = Math.max(...edge.label!.map((each) => measure(each))) + 8;
      const h = edge.label!.length * LINE_HEIGHT + 4;
      label = { x: cx - w / 2, y: cy - h / 2, w, h, lines: edge.label! };
    }
    layout.edges.push({
      points: path,
      line: edge.line,
      head: edge.head,
      both: edge.both,
      from: edge.from,
      to: edge.to,
      label,
    });
  });
  // Loops to itself: out of the node's side across the rows (its right, or below it when the
  // chart runs across), its label beyond, in the room kept for them.
  layout.edges.forEach((edge, at) => {
    if (edge.from !== edge.to) return;
    const box = layout.nodes[edge.from]!;
    const own = edges[at]!.label;
    const w = own ? Math.max(...own.map((each) => measure(each))) + 8 : 0;
    const h = own ? own.length * LINE_HEIGHT + 4 : 0;
    if (!across) {
      const x = box.x + box.w;
      const y = box.y + box.h / 2;
      const side = (at: number) => outlineAt(box, [box.x + box.w / 2, at], [x, at]);
      edge.points = [side(y - 8), [x + LOOP, y - 8], [x + LOOP, y + 8], side(y + 8)];
      edge.label = own ? { x: x + LOOP + 4, y: y - h / 2, w, h, lines: own } : null;
    } else {
      const x = box.x + box.w / 2;
      const y = box.y + box.h;
      const side = (at: number) => outlineAt(box, [at, box.y + box.h / 2], [at, y]);
      edge.points = [side(x + 8), [x + 8, y + LOOP], [x - 8, y + LOOP], side(x - 8)];
      edge.label = own ? { x: x - w / 2, y: y + LOOP + 4, w, h, lines: own } : null;
    }
  });
  // Each edge as straight as it may be: a point it passes is dropped where the straight line
  // between its neighbours keeps clear of every box but its own two, of every other label, of
  // every subgraph it neither leaves nor enters, and of the title band of one it leaves or enters.
  // Where it leaves a box and meets one, and its own label, stay.
  // What a subgraph's frame holds: its boxes, and the edges between them, their labels and
  // their loops too.
  const heldBy = (g: number): Box[] => [
    ...layout.nodes.filter((_, n) => vertices[n]!.path.includes(g)),
    ...layout.edges.flatMap((edge) =>
      vertices[edge.from]!.path.includes(g) && vertices[edge.to]!.path.includes(g)
        ? [
            ...(edge.label ? [edge.label] : []),
            ...edge.points.map(([x, y]) => ({ x, y, w: 0, h: 0 })),
          ]
        : [],
    ),
  ];
  const frameOf = (g: number, held: Box[] = heldBy(g)): Box => {
    const left = Math.min(...held.map((b) => b.x)) - GROUP_PAD;
    const top = Math.min(...held.map((b) => b.y)) - GROUP_PAD - titleHOf[g]!;
    return {
      x: left,
      y: top,
      w: Math.max(...held.map((b) => b.x + b.w)) + GROUP_PAD - left,
      h: Math.max(...held.map((b) => b.y + b.h)) + GROUP_PAD - top,
    };
  };
  const frames = groups.map((_, g) =>
    nodes.some((__, n) => vertices[n]!.path.includes(g)) ? frameOf(g) : null,
  );
  const grown = (box: Box, by: number): Box => ({
    x: box.x - by,
    y: box.y - by,
    w: box.w + 2 * by,
    h: box.h + 2 * by,
  });
  /** What an edge keeps clear of. */
  const obstaclesOf = (edge: FlowLayout["edges"][number]): Box[] => {
    const ends = [vertices[edge.from]!.path, vertices[edge.to]!.path];
    return [
      ...layout.nodes.flatMap((box, n) =>
        n === edge.from || n === edge.to ? [] : [grown(box, 4)],
      ),
      ...layout.edges.flatMap((other) =>
        other !== edge && other.label ? [grown(other.label, 2)] : [],
      ),
      ...frames.flatMap((frame, g) =>
        frame && !ends.some((path) => path.includes(g)) ? [frame] : [],
      ),
      // Where a subgraph's title may go, its frame made longer for it either way: no edge that
      // only enters or leaves the subgraph is drawn across.
      ...frames.flatMap((frame, g) =>
        frame && ends.some((path) => path.includes(g)) && !ends.every((path) => path.includes(g))
          ? [
              {
                x: frame.x - titleWOf[g]!,
                y: frame.y,
                w: frame.w + 2 * titleWOf[g]!,
                h: titleHOf[g]!,
              },
            ]
          : [],
      ),
    ];
  };
  for (const edge of layout.edges) {
    if (edge.from === edge.to) continue;
    const obstacles = obstaclesOf(edge);
    const own = edge.label ? grown(edge.label, 1) : null;
    const pts = edge.points;
    for (let i = 2; i < pts.length - 2;) {
      const point = pts[i]!;
      const kept = own !== null && inside(own, point[0], point[1]);
      if (!kept && obstacles.every((box) => !crosses(box, pts[i - 1]!, pts[i + 1]!)))
        pts.splice(i, 1);
      else i += 1;
    }
  }
  // Clip each edge's ends to the boxes it joins. No two of its points are one, so each end has a
  // direction for its arrow.
  const apart = (a: [number, number], b: [number, number], by: number) =>
    Math.hypot(a[0] - b[0], a[1] - b[1]) >= by;
  const distinct = (pts: Array<[number, number]>) =>
    pts.filter((p, i) => i === 0 || apart(p, pts[i - 1]!, 0.5));
  for (const edge of layout.edges) {
    if (edge.from === edge.to) continue;
    const from = layout.nodes[edge.from]!;
    const to = layout.nodes[edge.to]!;
    const pts = distinct(edge.points);
    pts[0] = clip(from, pts[1]!);
    pts[pts.length - 1] = clip(to, pts[pts.length - 2]!);
    edge.points = pts;
    // A bend on an end goes, and one nearer it than its mark is long where the way on is clear.
    for (const [end, bend, on] of [
      [0, 1, 2],
      [-1, -2, -3],
    ] as const) {
      const [a, b, c] = [pts.at(end)!, pts.at(bend)!, pts.at(on)];
      if (!c || apart(a, b, MARK)) continue;
      if (!apart(a, b, 0.5) || obstaclesOf(edge).every((box) => !crosses(box, a, c)))
        pts.splice(bend, 1);
    }
  }
  // Subgraphs: around everything inside them, nested ones within, a title along the top at the
  // first place no line runs under and no label lies, the frame made longer when it must be.
  const framed: Array<FlowLayout["groups"][number]> = [];
  for (const g of byDepth) {
    if (!nodes.some((_, n) => vertices[n]!.path.includes(g))) throw new DiagramRefused("layout");
    const base = frameOf(g, [...heldBy(g), ...below(g).map((c) => framed[c]!)]);
    const { x, y } = base;
    const x2 = base.x + base.w;
    const y2 = base.y + base.h;
    const titleW = titleWOf[g]!;
    const band = (at: number): Box => ({ x: at, y, w: titleW, h: titleHOf[g]! });
    const clear = (place: Box) =>
      layout.edges.every(
        (edge) =>
          !(edge.label && overlap(edge.label, place)) &&
          edge.points.every((p, i) => i === 0 || !crosses(place, edge.points[i - 1]!, p)),
      );
    // The first clear place from the left; past the frame's end, the frame is made longer on
    // whichever side keeps it off what isn't its own.
    const frameAt = (at: number): Box => {
      const from = Math.min(x, at);
      return { x: from, y, w: Math.max(x2, at + titleW) - from, h: y2 - y };
    };
    // Off every box, label and frame that isn't its own: a frame not laid yet, by what it holds.
    const free = (box: Box) =>
      layout.nodes.every((node, n) => vertices[n]!.path.includes(g) || !overlap(node, box)) &&
      layout.edges.every(
        (edge) =>
          !edge.label ||
          (vertices[edge.from]!.path.includes(g) && vertices[edge.to]!.path.includes(g)) ||
          !overlap(edge.label, box),
      ) &&
      groups.every(
        (_, h) =>
          h === g ||
          pathOf(h).includes(g) ||
          pathOf(g).includes(h) ||
          !nodes.some((__, n) => vertices[n]!.path.includes(h)) ||
          !overlap(framed[h] ?? frameOf(h), box),
      );
    // Places within the frame first, from the left; then those that lengthen it least.
    const places: number[] = [];
    for (let at = x; at <= x2 + titleW; at += 4) places.push(at);
    for (let at = x - 4; at >= x - 2 * titleW; at -= 4) places.push(at);
    const growth = (at: number) => frameAt(at).w - (x2 - x);
    places.sort((a, b) => growth(a) - growth(b) || (growth(a) === 0 ? a - b : 0));
    const titleX =
      places.find((at) => clear(band(at)) && (growth(at) === 0 || free(frameAt(at)))) ?? x;
    framed[g] = {
      ...frameAt(titleX),
      label: groups[g]!.label,
      title: band(titleX),
    };
  }
  layout.groups = framed;
  // The picture: everything drawn, moved to sit its margin in from the top and the left.
  const boxes: Box[] = [
    ...layout.nodes,
    ...layout.groups,
    ...layout.groups.map((group) => group.title),
    ...layout.edges.flatMap((e) => (e.label ? [e.label] : [])),
  ];
  const lineBoxes = layout.nodes.flatMap((node) => node.lines);
  const reach = layout.edges.flatMap((e) => e.points);
  const dx = MARGIN - Math.min(...boxes.map((b) => b.x), ...reach.map((p) => p[0]));
  const dy = MARGIN - Math.min(...boxes.map((b) => b.y), ...reach.map((p) => p[1]));
  for (const box of [...boxes, ...lineBoxes]) {
    box.x += dx;
    box.y += dy;
  }
  for (const point of reach) {
    point[0] += dx;
    point[1] += dy;
  }
  layout.width = Math.max(...boxes.map((b) => b.x + b.w), ...reach.map((p) => p[0])) + MARGIN;
  layout.height = Math.max(...boxes.map((b) => b.y + b.h), ...reach.map((p) => p[1])) + MARGIN;
  return layout;
}

/** Where a line from a box's centre toward `toward` leaves the box's shape. */
function clip(box: Box & { shape: ShapeKind }, toward: [number, number]): [number, number] {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const dx = toward[0] - cx;
  const dy = toward[1] - cy;
  if (dx === 0 && dy === 0) return [cx, cy];
  const t = Math.min(
    dx === 0 ? Infinity : box.w / 2 / Math.abs(dx),
    dy === 0 ? Infinity : box.h / 2 / Math.abs(dy),
  );
  return outlineAt(box, [cx, cy], [cx + dx * t, cy + dy * t]);
}

/** Where the way from `from`, inside a box's outline as it is drawn, to `to` leaves it. */
function outlineAt(
  box: Box & { shape: ShapeKind },
  from: [number, number],
  to: [number, number],
): [number, number] {
  const at = (t: number): [number, number] => [
    from[0] + (to[0] - from[0]) * t,
    from[1] + (to[1] - from[1]) * t,
  ];
  let within = 0;
  let past = 1;
  for (let step = 0; step < 20; step += 1) {
    const middle = (within + past) / 2;
    if (inShape(box, ...at(middle))) within = middle;
    else past = middle;
  }
  return at(past);
}

// The check: as a person would look at the picture ---------------------------------------------

/** A shape drawn as a polygon: its corners, as the picture draws them. */
function outlineOf(node: Box & { shape: ShapeKind }): Array<[number, number]> | null {
  const { x, y, w, h } = node;
  const cx = x + w / 2;
  const cy = y + h / 2;
  switch (node.shape) {
    case "diamond":
      return [
        [cx, y],
        [x + w, cy],
        [cx, y + h],
        [x, cy],
      ];
    case "hexagon":
      return [
        [x + 12, y],
        [x + w - 12, y],
        [x + w, cy],
        [x + w - 12, y + h],
        [x + 12, y + h],
        [x, cy],
      ];
    case "flag":
      return [
        [x, y],
        [x + w, y],
        [x + w, y + h],
        [x, y + h],
        [x + 10, cy],
      ];
    case "lean":
      return [
        [x + 10, y],
        [x + w, y],
        [x + w - 10, y + h],
        [x, y + h],
      ];
    case "leanBack":
      return [
        [x, y],
        [x + w - 10, y],
        [x + w, y + h],
        [x + 10, y + h],
      ];
    default:
      return null;
  }
}

/** A curve across a box at `at`, bent six up or down, as a drum's top and bottom are drawn. */
const curveOf = ({ x, w }: Box, at: number, down: number): Array<[number, number]> =>
  Array.from({ length: 13 }, (_, i) => {
    const t = (i / 12) * Math.PI;
    return [x + w / 2 - (w / 2) * Math.cos(t), at + down * 6 * Math.sin(t)];
  });

/** A drum's outline: a box with a curved top and bottom. */
const drumOf = (box: Box) => [
  ...curveOf(box, box.y + 6, -1),
  ...curveOf(box, box.y + box.h - 6, 1).reverse(),
];

/** Whether a point lies inside a polygon. */
function inPolygon(points: Array<[number, number]>, px: number, py: number): boolean {
  let within = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const [xi, yi] = points[i]!;
    const [xj, yj] = points[j]!;
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) within = !within;
  }
  return within;
}

/** Whether a point lies inside a box with corners rounded to `r`. */
function inRounded(box: Box, r: number, px: number, py: number): boolean {
  if (!inside(box, px, py)) return false;
  const nx = Math.min(Math.max(px, box.x + r), box.x + box.w - r);
  const ny = Math.min(Math.max(py, box.y + r), box.y + box.h - r);
  return Math.hypot(px - nx, py - ny) < r;
}

/** Whether a point lies inside a node's outline, clear of the lines drawn inside it. */
function inOutline(node: Box & { shape: ShapeKind }, px: number, py: number): boolean {
  const { x, y, w, h } = node;
  switch (node.shape) {
    case "circle":
      return Math.hypot(px - (x + w / 2), py - (y + h / 2)) < w / 2;
    case "stadium":
      return inRounded(node, h / 2, px, py);
    case "round":
      return inRounded(node, 10, px, py);
    case "subroutine":
      return inside({ x: x + 8, y, w: w - 16, h }, px, py);
    case "cylinder":
      return inside({ x, y: y + 12, w, h: h - 18 }, px, py);
    case "rect":
      return inRounded(node, 3, px, py);
    default:
      return inPolygon(outlineOf(node)!, px, py);
  }
}

/** Whether a point lies inside a node's outline, whatever lines are drawn inside it. */
function inShape(node: Box & { shape: ShapeKind }, px: number, py: number): boolean {
  if (node.shape === "subroutine") return inside(node, px, py);
  if (node.shape === "cylinder") return inPolygon(drumOf(node), px, py);
  return inOutline(node, px, py);
}

/** Points around a box's edge, a pixel out, two pixels apart. */
function around(box: Box): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const [x, y, w, h] = [box.x - 1, box.y - 1, box.w + 2, box.h + 2];
  for (let at = 0; at <= w; at += 2) out.push([x + at, y], [x + at, y + h]);
  for (let at = 0; at <= h; at += 2) out.push([x, y + at], [x + w, y + at]);
  out.push([x + w, y + h]);
  return out;
}

const inside = (box: Box, x: number, y: number, slack = 0) =>
  x > box.x + slack && x < box.x + box.w - slack && y > box.y + slack && y < box.y + box.h - slack;
const overlap = (a: Box, b: Box) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Whether a segment passes through a box, more than two in from its edge. */
export function crosses(box: Box, a: [number, number], b: [number, number]): boolean {
  let enters = 0;
  let leaves = 1;
  for (const [from, to, low, high] of [
    [a[0], b[0], box.x + 2, box.x + box.w - 2],
    [a[1], b[1], box.y + 2, box.y + box.h - 2],
  ] as const) {
    if (low >= high || (from === to && (from <= low || from >= high))) return false;
    if (from === to) continue;
    const [one, two] = [(low - from) / (to - from), (high - from) / (to - from)];
    enters = Math.max(enters, Math.min(one, two));
    leaves = Math.min(leaves, Math.max(one, two));
  }
  return enters < leaves;
}

/**
 * What a person would see wrong in the picture, if anything: boxes that overlap, an edge through
 * a box it doesn't join, labels that collide with a box or each other, an edge through another's
 * label, a subgraph holding a node that isn't its own or crossing another subgraph.
 */
export function problemsOf(layout: FlowLayout, chart: Flowchart): string[] {
  const out: string[] = [];
  const boxes = layout.nodes;
  for (let i = 0; i < boxes.length; i += 1)
    for (let j = i + 1; j < boxes.length; j += 1)
      if (overlap(boxes[i]!, boxes[j]!)) out.push(`boxes ${i} and ${j} overlap`);
  layout.edges.forEach((edge, at) => {
    if (edge.from === edge.to) return;
    for (let s = 1; s < edge.points.length; s += 1)
      boxes.forEach((box, n) => {
        if (n === edge.from || n === edge.to) return;
        if (crosses(box, edge.points[s - 1]!, edge.points[s]!))
          out.push(`edge ${at} runs through box ${n}`);
      });
  });
  // Each line of a box's label inside the box's outline.
  boxes.forEach((node, n) => {
    if (node.lines.some((line) => around(line).some(([x, y]) => !inOutline(node, x, y))))
      out.push(`label of box ${n} crosses its outline`);
  });
  const labels = layout.edges.flatMap((edge, at) =>
    edge.label ? [{ box: edge.label, edge: at }] : [],
  );
  for (const { box, edge } of labels) {
    boxes.forEach((node, n) => {
      if (overlap(box, node)) out.push(`label of edge ${edge} on box ${n}`);
    });
    layout.edges.forEach((other, at) => {
      if (at === edge || other.from === other.to) return;
      for (let s = 1; s < other.points.length; s += 1)
        if (crosses(box, other.points[s - 1]!, other.points[s]!))
          out.push(`edge ${at} through label of edge ${edge}`);
    });
  }
  for (let i = 0; i < labels.length; i += 1)
    for (let j = i + 1; j < labels.length; j += 1)
      if (overlap(labels[i]!.box, labels[j]!.box))
        out.push(`labels of edges ${labels[i]!.edge} and ${labels[j]!.edge} collide`);
  const within = (node: number, group: number) => {
    for (let at = chart.nodes[node]!.group; at !== null; at = chart.groups[at]!.parent)
      if (at === group) return true;
    return false;
  };
  const nestedIn = (inner: number, outer: number) => {
    for (let at = chart.groups[inner]!.parent; at !== null; at = chart.groups[at]!.parent)
      if (at === outer) return true;
    return false;
  };
  layout.groups.forEach((frame, g) => {
    // Its title as deep as its lines are drawn, whatever band the layout gave it.
    const group = {
      ...frame,
      title: { ...frame.title, h: Math.max(frame.title.h, titleHeight(frame.label)) },
    };
    boxes.forEach((box, n) => {
      if (!within(n, g) && overlap(group, box)) out.push(`subgraph ${g} holds box ${n}`);
    });
    for (const { box, edge } of labels) {
      if (overlap(group.title, box)) out.push(`subgraph ${g}'s title on label of edge ${edge}`);
      // An edge's label lies wholly inside the frame of a subgraph it runs within, else wholly
      // outside: never across a frame's border.
      const runsWithin = within(layout.edges[edge]!.from, g) && within(layout.edges[edge]!.to, g);
      const held =
        box.x >= group.x &&
        box.y >= group.y &&
        box.x + box.w <= group.x + group.w &&
        box.y + box.h <= group.y + group.h;
      if (runsWithin ? !held : overlap(group, box))
        out.push(`subgraph ${g}'s frame through label of edge ${edge}`);
    }
    boxes.forEach((box, n) => {
      if (overlap(group.title, box)) out.push(`subgraph ${g}'s title on box ${n}`);
    });
    layout.edges.forEach((edge, at) => {
      for (let s = 1; s < edge.points.length; s += 1)
        if (crosses(group.title, edge.points[s - 1]!, edge.points[s]!))
          out.push(`edge ${at} through subgraph ${g}'s title`);
    });
    layout.groups.forEach((other, h) => {
      if (h <= g || nestedIn(g, h) || nestedIn(h, g)) return;
      if (overlap(group, other)) out.push(`subgraphs ${g} and ${h} cross`);
    });
  });
  return out;
}

// The picture ----------------------------------------------------------------------------------

/** A flowchart's picture, in the app's colours. */
export function drawFlowchart(layout: FlowLayout, colours: Colours, label: string): string {
  const parts: string[] = [];
  for (const group of layout.groups)
    parts.push(
      rect({
        x: group.x,
        y: group.y,
        width: group.w,
        height: group.h,
        rx: 6,
        fill: colours.box,
        stroke: colours.outline,
        "stroke-width": 1,
        "stroke-dasharray": "4 3",
      }),
      text(group.label, group.title.x + PAD, group.y + LINE_HEIGHT, {
        fill: colours.text,
        "font-weight": "bold",
      }),
    );
  for (const edge of layout.edges) {
    const stroke = {
      stroke: colours.line,
      "stroke-width": edge.line === "thick" ? 3 : 1.5,
      fill: "none",
      ...(edge.line === "dotted" ? { "stroke-dasharray": "4 4" } : {}),
    };
    const pts = edge.points;
    // An arrow's line stops inside its head, so a thick one never shows past the point.
    const drawnPts = [...pts];
    if (edge.head === "arrow" && pts.length >= 2) {
      drawnPts[pts.length - 1] = towards(pts[pts.length - 1]!, pts[pts.length - 2]!, 6);
      if (edge.both) drawnPts[0] = towards(pts[0]!, pts[1]!, 6);
    }
    parts.push(polyline(drawnPts, stroke));
    parts.push(end(pts[pts.length - 1]!, pts[pts.length - 2]!, edge.head, colours));
    if (edge.both) parts.push(end(pts[0]!, pts[1]!, edge.head, colours));
    if (edge.label)
      parts.push(
        rect({
          x: edge.label.x,
          y: edge.label.y,
          width: edge.label.w,
          height: edge.label.h,
          fill: colours.ground,
        }),
        text(edge.label.lines, edge.label.x + edge.label.w / 2, edge.label.y + LINE_HEIGHT - 2, {
          fill: colours.text,
          "text-anchor": "middle",
        }),
      );
  }
  for (const node of layout.nodes) {
    const style = { fill: colours.box, stroke: colours.outline, "stroke-width": 1.2 };
    const { x, y, w, h } = node;
    const cx = x + w / 2;
    const cy = y + h / 2;
    switch (node.shape) {
      case "diamond":
      case "hexagon":
      case "flag":
      case "lean":
      case "leanBack":
        parts.push(polygon(outlineOf(node)!, style));
        break;
      case "circle":
        parts.push(circle({ cx, cy, r: w / 2, ...style }));
        break;
      case "cylinder": {
        parts.push(
          polygon(drumOf(node), style),
          polyline(curveOf(node, y + 6, 1), {
            stroke: colours.outline,
            "stroke-width": 1.2,
            fill: "none",
          }),
        );
        break;
      }
      default:
        parts.push(
          rect({
            x,
            y,
            width: w,
            height: h,
            rx: node.shape === "round" ? 10 : node.shape === "stadium" ? h / 2 : 3,
            ...style,
          }),
        );
        if (node.shape === "subroutine")
          parts.push(
            line({
              x1: x + 8,
              y1: y,
              x2: x + 8,
              y2: y + h,
              stroke: colours.outline,
              "stroke-width": 1.2,
            }),
            line({
              x1: x + w - 8,
              y1: y,
              x2: x + w - 8,
              y2: y + h,
              stroke: colours.outline,
              "stroke-width": 1.2,
            }),
          );
    }
    parts.push(
      text(node.label, cx, cy - ((node.label.length - 1) * LINE_HEIGHT) / 2 + 5, {
        fill: colours.text,
        "text-anchor": "middle",
      }),
    );
  }
  return picture(layout.width, layout.height, label, colours.ground, parts);
}

/** The point `by` along from `at` toward `from`, or `at` when they are nearer than that. */
function towards(at: [number, number], from: [number, number], by: number): [number, number] {
  const length = Math.hypot(from[0] - at[0], from[1] - at[1]);
  if (length <= by) return at;
  return [at[0] + ((from[0] - at[0]) / length) * by, at[1] + ((from[1] - at[1]) / length) * by];
}

/** An edge's end at `at`, coming from `from`. */
function end(
  at: [number, number],
  from: [number, number],
  kind: FlowEdge["head"],
  colours: Colours,
): string {
  if (kind === "none") return "";
  const angle = Math.atan2(at[1] - from[1], at[0] - from[0]);
  const back = (length: number, turn: number): [number, number] => [
    at[0] - length * Math.cos(angle + turn),
    at[1] - length * Math.sin(angle + turn),
  ];
  if (kind === "circle") {
    const [cx, cy] = back(4, 0);
    return circle({
      cx,
      cy,
      r: 4,
      fill: colours.ground,
      stroke: colours.line,
      "stroke-width": 1.5,
    });
  }
  if (kind === "cross") {
    const [mx, my] = back(5, 0);
    const d = 4;
    return (
      line({
        x1: mx - d,
        y1: my - d,
        x2: mx + d,
        y2: my + d,
        stroke: colours.line,
        "stroke-width": 1.5,
      }) +
      line({
        x1: mx - d,
        y1: my + d,
        x2: mx + d,
        y2: my - d,
        stroke: colours.line,
        "stroke-width": 1.5,
      })
    );
  }
  return polygon([back(10, Math.PI / 7), at, back(10, -Math.PI / 7)], { fill: colours.line });
}
