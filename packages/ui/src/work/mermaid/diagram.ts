// A diagram written in Markdown (F-639): what the worker makes of a fenced `mermaid` block's
// source. A kind the app draws becomes a picture (`svg.ts`); every other kind, a source that
// doesn't read, and one past a bound are refused, and the block shows its source.

import {
  MAX_MERMAID_PICTURE_PX,
  MAX_MERMAID_SOURCE_CHARS,
  MAX_MERMAID_SVG_CHARS,
} from "@clawtrate/core";
import { drawFlowchart, layoutFlowchart, parseFlowchart, problemsOf } from "./flowchart.ts";
import { drawPie, layoutPie, parsePie, pieData, pieProblems, type PieData } from "./pie.ts";
import { DiagramRefused, drawSequence, layoutSequence, parseSequence } from "./sequence.ts";
import { checkedColours, type Colours, decoded, type Measure } from "./svg.ts";
import { MERMAID_WORDS } from "./words.ts";

export type DiagramAnswer =
  | {
      drawn: true;
      svg: string;
      width: number;
      height: number;
      label: string;
      /** A pie chart's slices, for the page to say and to show which is being read. */
      pie?: PieData;
    }
  | { drawn: false; why: "kind" | "parse" | "bound" | "layout"; line: number | null };

/** The kinds of diagram the app draws, by their first statement. */
const DRAWN = new Set(["sequenceDiagram", "flowchart", "graph", "pie"]);

/**
 * The source without a leading front matter block (`---` … `---`), its lines kept as blank lines
 * so a refusal still names the source's own line.
 */
function withoutFrontMatter(source: string): string {
  const lines = source.split(/\r\n|\r|\n/);
  const first = lines.findIndex((each) => each.trim() !== "");
  if (first === -1 || lines[first]!.trim() !== "---") return source;
  const close = lines.findIndex((each, at) => at > first && each.trim() === "---");
  if (close === -1) return source;
  return lines.map((each, at) => (at >= first && at <= close ? "" : each)).join("\n");
}

/**
 * The title a front matter block gives (`title: …`), as plain text; every other key there (a
 * theme, a configuration), and a title inside one, is never read.
 */
export function frontMatterTitle(source: string): string | null {
  const lines = source.split(/\r\n|\r|\n/);
  const first = lines.findIndex((each) => each.trim() !== "");
  if (first === -1 || lines[first]!.trim() !== "---") return null;
  const margin = /^\s*/.exec(lines[first]!)![0];
  for (let at = first + 1; at < lines.length && lines[at]!.trim() !== "---"; at += 1) {
    if (!lines[at]!.startsWith(`${margin}title:`)) continue;
    const match = /^title:\s*(.+)$/.exec(lines[at]!.trim());
    if (match) return decoded(match[1]!.replace(/^(["'])(.*)\1$/, "$2")).trim() || null;
  }
  return null;
}

/** What kind a diagram is: its first statement's first word. */
export function kindOf(source: string): string | null {
  for (const each of withoutFrontMatter(source).split(/\r\n|\r|\n/)) {
    const statement = each.trim();
    if (statement === "" || statement.startsWith("%%")) continue;
    return /^[A-Za-z-]+/.exec(statement)?.[0] ?? null;
  }
  return null;
}

/** A picture wider or taller than the worker draws. */
const tooLarge = ({ width, height }: { width: number; height: number }) =>
  !(width <= MAX_MERMAID_PICTURE_PX && height <= MAX_MERMAID_PICTURE_PX);

/** Draw a diagram's source, or say why it isn't drawn. */
export function drawDiagram(
  source: string,
  colours: Partial<Record<keyof Colours, unknown>>,
  measure: Measure,
): DiagramAnswer {
  if (source.length > MAX_MERMAID_SOURCE_CHARS) return { drawn: false, why: "bound", line: null };
  const kind = kindOf(source);
  if (kind === null) return { drawn: false, why: "parse", line: null };
  if (!DRAWN.has(kind)) return { drawn: false, why: "kind", line: null };
  try {
    if (kind === "pie") return drawnPie(source, colours, measure);
    if (kind !== "sequenceDiagram") return drawnFlowchart(source, colours, measure);
    const parsed = parseSequence(withoutFrontMatter(source));
    const titled = frontMatterTitle(source);
    const sequence = parsed.title === null && titled ? { ...parsed, title: [titled] } : parsed;
    const layout = layoutSequence(sequence, measure);
    const label = MERMAID_WORDS.sequenceLabel(
      sequence.title?.join(" ") ?? null,
      sequence.participants.map((each) => each.label.join(" ")),
    );
    if (tooLarge(layout)) return { drawn: false, why: "bound", line: null };
    const svg = drawSequence(layout, checkedColours(colours), label);
    if (svg.length > MAX_MERMAID_SVG_CHARS) return { drawn: false, why: "bound", line: null };
    return { drawn: true, svg, width: layout.width, height: layout.height, label };
  } catch (error) {
    if (error instanceof DiagramRefused) return { drawn: false, why: error.why, line: error.line };
    return { drawn: false, why: "parse", line: null };
  }
}

/** A pie chart drawn, when nothing in its picture lies outside it or on another. */
function drawnPie(
  source: string,
  colours: Partial<Record<keyof Colours, unknown>>,
  measure: Measure,
): DiagramAnswer {
  const parsed = parsePie(withoutFrontMatter(source));
  const pie = parsed.title === null ? { ...parsed, title: frontMatterTitle(source) } : parsed;
  const layout = layoutPie(pie, measure);
  if (tooLarge(layout)) return { drawn: false, why: "bound", line: null };
  if (pieProblems(layout).length > 0) return { drawn: false, why: "layout", line: null };
  const label = MERMAID_WORDS.pieLabel(
    layout.title?.lines.join(" ") ?? null,
    layout.slices.map((each) => each.label),
  );
  const svg = drawPie(layout, checkedColours(colours), label);
  if (svg.length > MAX_MERMAID_SVG_CHARS) return { drawn: false, why: "bound", line: null };
  return {
    drawn: true,
    svg,
    width: layout.width,
    height: layout.height,
    label,
    pie: pieData(layout),
  };
}

/**
 * A flowchart drawn, when its layout reads as one a person would draw: an edge through a box,
 * labels that collide or a subgraph that holds another's node refuses it, and its source shows.
 */
function drawnFlowchart(
  source: string,
  colours: Partial<Record<keyof Colours, unknown>>,
  measure: Measure,
): DiagramAnswer {
  const chart = parseFlowchart(withoutFrontMatter(source));
  const layout = layoutFlowchart(chart, measure);
  if (tooLarge(layout)) return { drawn: false, why: "bound", line: null };
  if (problemsOf(layout, chart).length > 0) return { drawn: false, why: "layout", line: null };
  const label = MERMAID_WORDS.flowchartLabel(
    frontMatterTitle(source),
    chart.nodes.map((each) => each.label.join(" ")),
  );
  const svg = drawFlowchart(layout, checkedColours(colours), label);
  if (svg.length > MAX_MERMAID_SVG_CHARS) return { drawn: false, why: "bound", line: null };
  return { drawn: true, svg, width: layout.width, height: layout.height, label };
}
