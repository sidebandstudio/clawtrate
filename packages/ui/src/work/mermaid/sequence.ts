// A sequence diagram (F-639), read and laid out by the app's own code: its participants side by
// side, each message an arrow between their lifelines in the order written, notes, activations
// and the blocks people use (`loop`, `alt` with `else`, `opt`, `par` with `and`). Its layout is
// fixed by its order: widths come from the measured labels, heights from the lines. Anything it
// doesn't read is refused with the line it stopped at, and the block shows its source.

import {
  MAX_MERMAID_MESSAGES,
  MAX_MERMAID_NESTING,
  MAX_MERMAID_PARTICIPANTS,
} from "@clawtrate/core";
import {
  circle,
  CODE,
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

/** Why a source isn't drawn: a statement it doesn't read, or a bound it passes. */
export class DiagramRefused extends Error {
  /** A statement it doesn't read; a bound it passes; a layout a person wouldn't draw. */
  readonly why: "parse" | "bound" | "layout";
  /** The source's line it stopped at, counted from 1. */
  readonly line: number | null;
  constructor(why: "parse" | "bound" | "layout", line: number | null = null) {
    super(why);
    this.why = why;
    this.line = line;
  }
}

export type Participant = { id: string; label: string[]; actor: boolean };
export type Arrow = {
  dotted: boolean;
  head: "arrow" | "open" | "cross" | "none";
  /** Heads at both ends (`<<->>`). */
  both: boolean;
};
export type Item =
  | {
      kind: "message";
      from: number;
      to: number;
      text: string[];
      arrow: Arrow;
      number: number | null;
      activate: boolean;
      deactivate: boolean;
    }
  | { kind: "note"; side: "left" | "right" | "over"; from: number; to: number; text: string[] }
  | { kind: "activate" | "deactivate"; who: number }
  | { kind: "block"; type: Block; sections: Array<{ label: string[]; items: Item[] }> };
export type Block = "loop" | "alt" | "opt" | "par";
export type Sequence = { title: string[] | null; participants: Participant[]; items: Item[] };

/** A label's lines: split at `<br>`, every other character kept as text. */
const labelOf = (raw: string): string[] =>
  raw
    .trim()
    .split(/<br\s*\/?>/i)
    .map((part) => decoded(part.trim()));

const NAME = String.raw`[\p{L}\p{N}_.]`;
const ID = `${NAME}+`;
// Longest first, so `-->>` is never read as `-->` and `>`.
const ARROWS: Array<[string, Arrow]> = [
  ["<<-->>", { dotted: true, head: "arrow", both: true }],
  ["<<->>", { dotted: false, head: "arrow", both: true }],
  ["-->>", { dotted: true, head: "arrow", both: false }],
  ["->>", { dotted: false, head: "arrow", both: false }],
  ["--x", { dotted: true, head: "cross", both: false }],
  ["-x", { dotted: false, head: "cross", both: false }],
  ["--)", { dotted: true, head: "open", both: false }],
  ["-)", { dotted: false, head: "open", both: false }],
  ["-->", { dotted: true, head: "none", both: false }],
  ["->", { dotted: false, head: "none", both: false }],
];
const ARROW = ARROWS.map(([token]) => token.replace(/[()]/g, "\\$&")).join("|");
const MESSAGE = new RegExp(`^(${ID})\\s*(${ARROW})\\s*([+-]?)\\s*(${ID})\\s*:(.*)$`, "u");
const DECLARE = new RegExp(`^(participant|actor)\\s+(${ID})(?:\\s+as\\s+(.+))?$`, "iu");
const NOTE = new RegExp(
  `^note\\s+(left of|right of|over)\\s+(${ID})(?:\\s*,\\s*(${ID}))?\\s*:(.*)$`,
  "iu",
);
const ACTIVATION = new RegExp(`^(activate|deactivate)\\s+(${ID})$`, "iu");
// A keyword in ASCII letters of either case, and only where no name goes on past it: `ELSE` is
// `else`, but `loop.job`, `else.job` and `else` spelled with a long s (U+017F) are participants.
// Not the `i` flag: with `u` it folds a long s to `s`.
const keyword = (...words: string[]) =>
  words.map((word) => word.replace(/[a-z]/g, (each) => `[${each}${each.toUpperCase()}]`)).join("|");
const BLOCK = new RegExp(`^(${keyword("loop", "alt", "opt", "par")})(?!${NAME})\\s*(.*)$`, "u");
const SECTION = new RegExp(`^(${keyword("else", "and")})(?!${NAME})\\s*(.*)$`, "u");

/** What ends a statement: a semicolon, but not the one that ends a character's code (`#59;`). */
const ENDS = new RegExp(`(?<!${CODE});`);

/** Read a sequence diagram's source, its first statement `sequenceDiagram`. */
export function parseSequence(source: string): Sequence {
  const participants: Participant[] = [];
  const index = new Map<string, number>();
  const named = (id: string, at: number) => {
    const known = index.get(id);
    if (known !== undefined) return known;
    if (participants.length >= MAX_MERMAID_PARTICIPANTS) throw new DiagramRefused("bound", at);
    participants.push({ id, label: [id], actor: false });
    index.set(id, participants.length - 1);
    return participants.length - 1;
  };
  const root: Item[] = [];
  // The open blocks, innermost last, each with the section being filled.
  const open: Array<{ block: Extract<Item, { kind: "block" }>; items: Item[] }> = [];
  const here = () => open.at(-1)?.items ?? root;
  let title: string[] | null = null;
  let numbered: { next: number; step: number } | null = null;
  let counted = 0;
  let started = false;
  // How many activations are open on each participant: stacked past the nesting bound, an arrow
  // between two of them could turn around.
  const depth = new Map<number, number>();
  const activated = (who: number, step: 1 | -1, at: number) => {
    const now = Math.max(0, (depth.get(who) ?? 0) + step);
    if (now > MAX_MERMAID_NESTING) throw new DiagramRefused("bound", at);
    depth.set(who, now);
  };
  const lines = source.split(/\r\n|\r|\n/);
  // Statements, each with its line: a semicolon ends one as a line end does.
  const statements = lines.flatMap((each, at) =>
    each.trim().startsWith("%%")
      ? []
      : each.split(ENDS).map((part) => ({ statement: part.trim(), number: at + 1 })),
  );
  for (const { statement, number } of statements) {
    if (statement === "") continue;
    if (!started) {
      if (statement !== "sequenceDiagram") throw new DiagramRefused("parse", number);
      started = true;
      continue;
    }
    let match: RegExpExecArray | null;
    if ((match = /^title(?:\s*:\s*|\s+)(.*)$/i.exec(statement))) {
      title = labelOf(match[1]!);
    } else if ((match = /^autonumber(?:\s+(\d{1,6}))?(?:\s+(\d{1,6}))?$/i.exec(statement))) {
      numbered = { next: Number(match[1] ?? 1), step: Number(match[2] ?? 1) || 1 };
    } else if ((match = DECLARE.exec(statement))) {
      const at2 = named(match[2]!, number);
      participants[at2] = {
        id: match[2]!,
        label: match[3] ? labelOf(match[3]) : [match[2]!],
        actor: match[1]!.toLowerCase() === "actor",
      };
    } else if ((match = ACTIVATION.exec(statement))) {
      const kind = match[1]!.toLowerCase() as "activate" | "deactivate";
      const who = named(match[2]!, number);
      activated(who, kind === "activate" ? 1 : -1, number);
      here().push({ kind, who });
    } else if ((match = NOTE.exec(statement))) {
      if ((counted += 1) > MAX_MERMAID_MESSAGES) throw new DiagramRefused("bound", number);
      const side = match[1]!.toLowerCase();
      const from = named(match[2]!, number);
      const to = match[3] ? named(match[3], number) : from;
      if (side !== "over" && match[3]) throw new DiagramRefused("parse", number);
      here().push({
        kind: "note",
        side: side === "left of" ? "left" : side === "right of" ? "right" : "over",
        from: Math.min(from, to),
        to: Math.max(from, to),
        text: labelOf(match[4]!),
      });
    } else if ((match = BLOCK.exec(statement))) {
      if (open.length >= MAX_MERMAID_NESTING) throw new DiagramRefused("bound", number);
      const items: Item[] = [];
      const block: Extract<Item, { kind: "block" }> = {
        kind: "block",
        type: match[1]!.toLowerCase() as Block,
        sections: [{ label: labelOf(match[2]!), items }],
      };
      here().push(block);
      open.push({ block, items });
    } else if ((match = SECTION.exec(statement))) {
      const top = open.at(-1);
      const word = match[1]!.toLowerCase();
      if (
        !top ||
        (word === "else") !== (top.block.type === "alt") ||
        (word === "and") !== (top.block.type === "par")
      )
        throw new DiagramRefused("parse", number);
      const items: Item[] = [];
      top.block.sections.push({ label: labelOf(match[2]!), items });
      top.items = items;
    } else if (/^end$/i.test(statement)) {
      if (!open.pop()) throw new DiagramRefused("parse", number);
    } else if ((match = MESSAGE.exec(statement))) {
      if ((counted += 1) > MAX_MERMAID_MESSAGES) throw new DiagramRefused("bound", number);
      const arrow = ARROWS.find(([token]) => token === match![2])![1];
      const from = named(match[1]!, number);
      const to = named(match[4]!, number);
      if (match[3] === "+") activated(to, 1, number);
      if (match[3] === "-") activated(from, -1, number);
      here().push({
        kind: "message",
        from,
        to,
        text: labelOf(match[5]!),
        arrow,
        number: numbered ? numbered.next : null,
        activate: match[3] === "+",
        deactivate: match[3] === "-",
      });
      if (numbered) numbered.next += numbered.step;
    } else {
      throw new DiagramRefused("parse", number);
    }
  }
  if (!started || open.length > 0) throw new DiagramRefused("parse", lines.length);
  if (participants.length === 0) throw new DiagramRefused("parse", lines.length);
  return { title, participants, items: root };
}

// The layout -----------------------------------------------------------------------------------

const PAD = 10;
const GAP = 28;
const MARGIN = 16;
const MIN_BOX = 90;
const BOX_LINES = (lines: number) => lines * LINE_HEIGHT + 2 * PAD;
const ACTIVATION_WIDTH = 10;
const FRAME_PAD = 10;
const FRAME_STEP = 8;
const NUMBER_RADIUS = 9;
/** How far along its arrow a number's badge starts: past the head there, if there is one. */
const badgeAfter = (arrow: Arrow) => (arrow.both && arrow.head !== "none" ? 11 : 2);
/** How far out a message to oneself goes: its number's badge ends before the bend. */
const loopOf = (arrow: Arrow, badgeW: number) => Math.max(34, badgeAfter(arrow) + badgeW + 5);
/** The room a person's figure takes above its name. */
const ACTOR_FIGURE = 30;

/** Where everything in a sequence diagram is drawn: what the tests hold its invariants on. */
export type SequenceLayout = {
  width: number;
  height: number;
  title: { x: number; y: number; w: number; lines: string[] } | null;
  boxes: Array<{ x: number; y: number; w: number; h: number; label: string[]; actor: boolean }>;
  lifelines: Array<{ x: number; top: number; bottom: number }>;
  messages: Array<{
    x1: number;
    x2: number;
    y: number;
    self: boolean;
    from: number;
    to: number;
    label: { x: number; y: number; w: number; lines: string[] };
    arrow: Arrow;
    number: number | null;
    /** The number's badge width, as wide as its digits. */
    badgeW: number;
    /** The frames it lies in, by index, outermost first. */
    within: number[];
  }>;
  notes: Array<{
    x: number;
    y: number;
    w: number;
    h: number;
    lines: string[];
    within: number[];
  }>;
  activations: Array<{ x: number; top: number; bottom: number }>;
  frames: Array<{
    x: number;
    y: number;
    w: number;
    h: number;
    type: Block;
    /** The width of its tag ("loop", "alt"…) at its top left, and of its label beside it. */
    tagW: number;
    labelW: number;
    label: string[];
    dividers: Array<{ y: number; label: string[]; w: number }>;
    within: number[];
  }>;
};

const widest = (lines: string[], measure: Measure) =>
  Math.max(0, ...lines.map((each) => measure(each)));

/** The participants an item touches, its blocks' included. */
function touched(items: Item[], into: Set<number>): Set<number> {
  for (const item of items) {
    if (item.kind === "message") into.add(item.from).add(item.to);
    else if (item.kind === "note") for (let at = item.from; at <= item.to; at += 1) into.add(at);
    else if (item.kind === "block")
      for (const section of item.sections) touched(section.items, into);
    else into.add(item.who);
  }
  return into;
}

/** How many blocks nest inside an item, at most. */
const depthOf = (item: Item): number =>
  item.kind === "block"
    ? 1 + Math.max(0, ...item.sections.flatMap((section) => section.items.map(depthOf)))
    : 0;

/** Lay a sequence diagram out: places from its order and the measured width of its labels. */
export function layoutSequence(sequence: Sequence, measure: Measure): SequenceLayout {
  const { participants } = sequence;
  const count = participants.length;
  const boxW = participants.map((each) => Math.max(MIN_BOX, widest(each.label, measure) + 2 * PAD));
  // A person's box holds the figure above the name: taller than a box of the same lines.
  const boxH = Math.max(
    ...participants.map((each) =>
      each.actor
        ? ACTOR_FIGURE + each.label.length * LINE_HEIGHT + PAD
        : BOX_LINES(each.label.length),
    ),
  );
  // The distance between each participant's centre and the next's, and the room past the ends.
  const gaps = participants.slice(1).map((_, at) => (boxW[at]! + boxW[at + 1]!) / 2 + GAP);
  let left = boxW[0]! / 2;
  let right = boxW[count - 1]! / 2;
  const needSpan = (lo: number, hi: number, room: number) => {
    if (lo === hi) return;
    const have = gaps.slice(lo, hi).reduce((sum, each) => sum + each, 0);
    if (have >= room) return;
    const more = (room - have) / (hi - lo);
    for (let at = lo; at < hi; at += 1) gaps[at]! += more;
  };
  const needRight = (at: number, room: number) => {
    if (at < count - 1) gaps[at] = Math.max(gaps[at]!, room + boxW[at + 1]! / 2);
    else right = Math.max(right, room);
  };
  const needLeft = (at: number, room: number) => {
    if (at > 0) gaps[at - 1] = Math.max(gaps[at - 1]!, room + boxW[at - 1]! / 2);
    else left = Math.max(left, room);
  };
  // A number's badge: as wide as its digits at the badge's size, never narrower than round.
  const badgeOf = (number: number | null) =>
    number === null
      ? 0
      : Math.max(2 * NUMBER_RADIUS, Math.ceil((measure(String(number)) * 11) / 14) + 10);
  const numberRoom = (item: { number: number | null; arrow: Arrow }) =>
    item.number === null ? 0 : badgeOf(item.number) + badgeAfter(item.arrow) + 2;
  const walk = (items: Item[]) => {
    for (const item of items) {
      if (item.kind === "message") {
        const w = widest(item.text, measure) + numberRoom(item);
        if (item.from === item.to)
          needRight(
            item.from,
            Math.max(w + 2 * PAD + 30, loopOf(item.arrow, badgeOf(item.number)) + PAD),
          );
        else needSpan(Math.min(item.from, item.to), Math.max(item.from, item.to), w + 4 * PAD);
      } else if (item.kind === "note") {
        const w = widest(item.text, measure) + 2 * PAD;
        if (item.side === "right") needRight(item.from, w + PAD + GAP / 2);
        else if (item.side === "left") needLeft(item.from, w + PAD + GAP / 2);
        else if (item.from === item.to) {
          needLeft(item.from, w / 2 + GAP / 2);
          needRight(item.from, w / 2 + GAP / 2);
        } else needSpan(item.from, item.to, w - 2 * PAD);
      } else if (item.kind === "block") {
        for (const section of item.sections) walk(section.items);
      }
    }
  };
  walk(sequence.items);
  // Frames reach out past the participants they hold: room at both ends for the deepest.
  const deepest = Math.max(0, ...sequence.items.map(depthOf));
  const frameRoom = deepest > 0 ? FRAME_PAD + FRAME_STEP * deepest : 0;
  // Each block's tag needs its width along the top: from its leftmost participant.
  const xs: number[] = [];
  xs[0] = MARGIN + frameRoom + left;
  for (let at = 1; at < count; at += 1) xs[at] = xs[at - 1]! + gaps[at - 1]!;
  let width = xs[count - 1]! + right + frameRoom + MARGIN;

  const layout: SequenceLayout = {
    width: 0,
    height: 0,
    title: null,
    boxes: [],
    lifelines: [],
    messages: [],
    notes: [],
    activations: [],
    frames: [],
  };
  let y = MARGIN;
  if (sequence.title) {
    // Measured in the bold it is drawn in; centred once the picture's width is known.
    const w = Math.max(...sequence.title.map((each) => measure(each, true)));
    layout.title = { x: 0, y: y + LINE_HEIGHT - 4, w, lines: sequence.title };
    y += sequence.title.length * LINE_HEIGHT + PAD;
  }
  // The frames open now, innermost last, and how far left and right what they hold reaches.
  const holding: Array<{ frame: number; lo: number; hi: number }> = [];
  const within = () => holding.map((each) => each.frame);
  const holds = (lo: number, hi: number) => {
    for (const each of holding) {
      each.lo = Math.min(each.lo, lo);
      each.hi = Math.max(each.hi, hi);
    }
  };
  const top = y;
  y += boxH + GAP;
  // The open activations on each participant: the ys they started at.
  const active: number[][] = participants.map(() => []);
  // Where a message meets a lifeline: its innermost activation's side toward the other end, or
  // the lifeline itself. The nth activation's box starts half a width further right.
  const edge = (who: number, toward: number) => {
    const depth = active[who]!.length;
    if (depth === 0) return xs[who]!;
    const left = xs[who]! - ACTIVATION_WIDTH / 2 + (depth - 1) * (ACTIVATION_WIDTH / 2);
    return toward >= xs[who]! ? left + ACTIVATION_WIDTH : left;
  };
  const start = (who: number, at = y) => active[who]!.push(at);
  const stop = (who: number, at = y) => {
    const began = active[who]!.pop();
    if (began === undefined) return;
    const depth = active[who]!.length;
    layout.activations.push({
      x: xs[who]! - ACTIVATION_WIDTH / 2 + depth * (ACTIVATION_WIDTH / 2),
      top: began,
      bottom: at,
    });
  };
  const place = (items: Item[], depth: number) => {
    for (const item of items) {
      if (item.kind === "message") {
        const textH = item.text.length * LINE_HEIGHT;
        const w = widest(item.text, measure);
        if (item.from === item.to) {
          const x = edge(item.from, Infinity);
          const arrowY = y + textH + 4;
          const labelX = x + PAD + numberRoom(item);
          layout.messages.push({
            x1: x,
            x2: x,
            y: arrowY,
            self: true,
            from: item.from,
            to: item.to,
            label: { x: labelX, y: y + LINE_HEIGHT - 4, w, lines: item.text },
            arrow: item.arrow,
            number: item.number,
            badgeW: badgeOf(item.number),
            within: within(),
          });
          holds(x, Math.max(x + loopOf(item.arrow, badgeOf(item.number)), labelX + w));
          y = arrowY + 20 + GAP / 2;
        } else {
          const arrowY = y + textH + 6;
          // A message that starts an activation (`+`) starts it on its arrow and ends at it; one
          // that ends an activation (`-`) leaves from it, and it ends on its arrow.
          if (item.activate) start(item.to, arrowY);
          const x1 = edge(item.from, xs[item.to]!);
          const x2 = edge(item.to, xs[item.from]!);
          if (item.deactivate) stop(item.from, arrowY);
          layout.messages.push({
            x1,
            x2,
            y: arrowY,
            self: false,
            from: item.from,
            to: item.to,
            label: {
              x: (xs[item.from]! + xs[item.to]!) / 2,
              y: y + LINE_HEIGHT - 4,
              w,
              lines: item.text,
            },
            arrow: item.arrow,
            number: item.number,
            badgeW: badgeOf(item.number),
            within: within(),
          });
          const middle = (xs[item.from]! + xs[item.to]!) / 2;
          holds(Math.min(x1, x2, middle - w / 2), Math.max(x1, x2, middle + w / 2));
          y = arrowY + GAP / 2;
        }
        // A message to itself starts or ends its activation below its loop.
        if (item.from === item.to && item.activate) start(item.to);
        if (item.from === item.to && item.deactivate) stop(item.from);
      } else if (item.kind === "note") {
        const w = widest(item.text, measure) + 2 * PAD;
        const h = BOX_LINES(item.text.length) - PAD;
        let x: number;
        if (item.side === "right") x = xs[item.from]! + PAD;
        else if (item.side === "left") x = xs[item.from]! - PAD - w;
        else if (item.from === item.to) x = xs[item.from]! - w / 2;
        else {
          const span = xs[item.to]! - xs[item.from]! + 2 * PAD;
          x = (xs[item.from]! + xs[item.to]!) / 2 - Math.max(w, span) / 2;
          layout.notes.push({ x, y, w: Math.max(w, span), h, lines: item.text, within: within() });
          holds(x, x + Math.max(w, span));
          y += h + GAP / 2;
          continue;
        }
        layout.notes.push({ x, y, w, h, lines: item.text, within: within() });
        holds(x, x + w);
        y += h + GAP / 2;
      } else if (item.kind === "activate") {
        start(item.who);
      } else if (item.kind === "deactivate") {
        stop(item.who);
      } else if (item.kind === "block") {
        const who = touched([item], new Set());
        const all = who.size ? [...who] : participants.map((_, at) => at);
        const lo = Math.min(...all);
        const hi = Math.max(...all);
        const reach = FRAME_PAD + FRAME_STEP * (depthOf(item) - 1);
        const x = xs[lo]! - Math.max(boxW[lo]! / 2, PAD) - reach;
        // Wide enough for its tag and its label, and each section's label, beside each other.
        const tagW = measure(item.type, true) + 3 * PAD;
        const bracketed = (lines: string[]) =>
          lines.some(Boolean) ? widest(lines, measure) + measure("[]") : 0;
        const room = Math.max(
          tagW + PAD + bracketed(item.sections[0]!.label) + 2 * PAD,
          ...item.sections.slice(1).map((section) => bracketed(section.label) + 4 * PAD),
        );
        const x2 = Math.max(xs[hi]! + Math.max(boxW[hi]! / 2, PAD) + reach, x + room);
        width = Math.max(width, x2 + MARGIN);
        const frame = {
          x,
          y,
          tagW,
          labelW: bracketed(item.sections[0]!.label),
          w: x2 - x,
          h: 0,
          type: item.type,
          label: item.sections[0]!.label,
          dividers: [] as Array<{ y: number; label: string[]; w: number }>,
          within: within(),
        };
        layout.frames.push(frame);
        const holder = { frame: layout.frames.length - 1, lo: x + FRAME_PAD, hi: x2 - FRAME_PAD };
        holding.push(holder);
        y += Math.max(LINE_HEIGHT + PAD, item.sections[0]!.label.length * LINE_HEIGHT + PAD) + PAD;
        item.sections.forEach((section, at) => {
          if (at > 0) {
            frame.dividers.push({ y, label: section.label, w: bracketed(section.label) });
            y += section.label.length * LINE_HEIGHT + PAD;
          }
          place(section.items, depth + 1);
        });
        y += PAD;
        frame.h = y - frame.y;
        y += PAD;
        // Around everything it holds: its notes, its labels, its messages to themselves, the frames
        // inside it; then it counts in the frames around it.
        holding.pop();
        frame.x = Math.min(frame.x, holder.lo - FRAME_PAD);
        const right = Math.max(frame.x + frame.w, holder.hi + FRAME_PAD);
        frame.w = right - frame.x;
        holds(frame.x, frame.x + frame.w);
      }
    }
  };
  place(sequence.items, 0);
  y += PAD;
  // Activations still open end where the lifelines do.
  for (let who = 0; who < count; who += 1) while (active[who]!.length) stop(who);
  const bottom = y;
  for (let at = 0; at < count; at += 1) {
    const each = participants[at]!;
    for (const boxY of [top, bottom])
      layout.boxes.push({
        x: xs[at]! - boxW[at]! / 2,
        y: boxY,
        w: boxW[at]!,
        h: boxH,
        label: each.label,
        actor: each.actor,
      });
    layout.lifelines.push({ x: xs[at]!, top: top + boxH, bottom });
  }
  // Nothing drawn lies past the picture's right edge: it is as wide as what it draws.
  const rights = [
    ...layout.boxes.map((each) => each.x + each.w),
    ...layout.notes.map((each) => each.x + each.w),
    ...layout.frames.map((each) => each.x + each.w),
    ...layout.messages.map((each) =>
      each.self
        ? Math.max(each.x1 + loopOf(each.arrow, each.badgeW), each.label.x + each.label.w)
        : Math.max(each.x1, each.x2, each.label.x + each.label.w / 2),
    ),
  ];
  width = Math.max(width, Math.max(...rights) + MARGIN);
  if (layout.title) {
    width = Math.max(width, layout.title.w + 2 * MARGIN);
    layout.title.x = width / 2;
  }
  layout.width = width;
  layout.height = bottom + boxH + MARGIN;
  return layout;
}

// The picture ----------------------------------------------------------------------------------

/** A sequence diagram's picture, in the app's colours. */
export function drawSequence(layout: SequenceLayout, colours: Colours, label: string): string {
  const parts: string[] = [];
  const stroke = { stroke: colours.line, "stroke-width": 1.5, fill: "none" };
  if (layout.title)
    parts.push(
      text(layout.title.lines, layout.title.x, layout.title.y, {
        fill: colours.text,
        "font-weight": "bold",
        "text-anchor": "middle",
      }),
    );
  for (const life of layout.lifelines)
    parts.push(
      line({
        x1: life.x,
        y1: life.top,
        x2: life.x,
        y2: life.bottom,
        ...stroke,
        "stroke-dasharray": "3 3",
        "stroke-width": 1,
      }),
    );
  for (const each of layout.activations)
    parts.push(
      rect({
        x: each.x,
        y: each.top,
        width: ACTIVATION_WIDTH,
        height: Math.max(each.bottom - each.top, 4),
        fill: colours.box,
        stroke: colours.outline,
        "stroke-width": 1,
      }),
    );
  for (const frame of layout.frames) {
    parts.push(
      rect({
        x: frame.x,
        y: frame.y,
        width: frame.w,
        height: frame.h,
        ...stroke,
        "stroke-width": 1,
      }),
    );
    const tag = frame.type;
    const tagW = frame.tagW;
    parts.push(
      polygon(
        [
          [frame.x, frame.y],
          [frame.x + tagW, frame.y],
          [frame.x + tagW, frame.y + LINE_HEIGHT - 2],
          [frame.x + tagW - 6, frame.y + LINE_HEIGHT + 4],
          [frame.x, frame.y + LINE_HEIGHT + 4],
        ],
        { fill: colours.accent },
      ),
      text([tag], frame.x + PAD, frame.y + LINE_HEIGHT - 2, {
        fill: colours.onAccent,
        "font-weight": "bold",
      }),
    );
    if (frame.label.some(Boolean))
      parts.push(
        ground(
          frame.x + tagW + PAD,
          frame.y + LINE_HEIGHT - 2,
          frame.labelW,
          frame.label.length,
          colours,
        ),
        text(
          frame.label
            .map((each, at) => (at === 0 ? `[${each}` : each))
            .map((each, at, all) => (at === all.length - 1 ? `${each}]` : each)),
          frame.x + tagW + PAD,
          frame.y + LINE_HEIGHT - 2,
          { fill: colours.text },
        ),
      );
    for (const divider of frame.dividers) {
      parts.push(
        line({
          x1: frame.x,
          y1: divider.y,
          x2: frame.x + frame.w,
          y2: divider.y,
          ...stroke,
          "stroke-width": 1,
          "stroke-dasharray": "5 4",
        }),
      );
      if (divider.label.some(Boolean))
        parts.push(
          ground(
            frame.x + frame.w / 2 - divider.w / 2,
            divider.y + LINE_HEIGHT,
            divider.w,
            divider.label.length,
            colours,
          ),
          text(
            divider.label.map(
              (each, at, all) => `${at === 0 ? "[" : ""}${each}${at === all.length - 1 ? "]" : ""}`,
            ),
            frame.x + frame.w / 2,
            divider.y + LINE_HEIGHT,
            { fill: colours.text, "text-anchor": "middle" },
          ),
        );
    }
  }
  for (const message of layout.messages) {
    const dash = message.arrow.dotted ? { "stroke-dasharray": "5 4" } : {};
    if (message.self) {
      const x = message.x1;
      const bend = x + loopOf(message.arrow, message.badgeW);
      const points: Array<[number, number]> = [
        [x, message.y],
        [bend, message.y],
        [bend, message.y + 20],
        [x, message.y + 20],
      ];
      parts.push(polyline(points, { ...stroke, ...dash }));
      for (const y of message.arrow.both ? [message.y, message.y + 20] : [message.y + 20])
        parts.push(head(x, y, bend, y, message.arrow.head, colours.line));
    } else {
      parts.push(
        line({ x1: message.x1, y1: message.y, x2: message.x2, y2: message.y, ...stroke, ...dash }),
      );
      parts.push(
        head(message.x2, message.y, message.x1, message.y, message.arrow.head, colours.line),
      );
      if (message.arrow.both)
        parts.push(
          head(message.x1, message.y, message.x2, message.y, message.arrow.head, colours.line),
        );
    }
    const anchor = message.self ? "start" : "middle";
    parts.push(
      ground(
        message.self ? message.label.x : message.label.x - message.label.w / 2,
        message.label.y,
        message.label.w,
        message.label.lines.length,
        colours,
      ),
      text(message.label.lines, message.label.x, message.label.y, {
        fill: colours.text,
        "text-anchor": anchor,
      }),
    );
    if (message.number !== null) {
      // On the arrow, at its start, as wide as its digits: clear of its text above, and of the
      // head there when it has one at each end.
      const half = message.badgeW / 2;
      const along = badgeAfter(message.arrow) + half;
      const cx = message.x1 + (message.self || message.x2 > message.x1 ? along : -along);
      const cy = message.y;
      parts.push(
        rect({
          x: cx - half,
          y: cy - NUMBER_RADIUS,
          width: message.badgeW,
          height: 2 * NUMBER_RADIUS,
          rx: NUMBER_RADIUS,
          fill: colours.accent,
        }),
        text([String(message.number)], cx, cy + 4, {
          fill: colours.onAccent,
          "font-size": 11,
          "text-anchor": "middle",
        }),
      );
    }
  }
  for (const note of layout.notes)
    parts.push(
      rect({
        x: note.x,
        y: note.y,
        width: note.w,
        height: note.h,
        fill: colours.note,
        stroke: colours.noteLine,
        "stroke-width": 1,
      }),
      text(note.lines, note.x + PAD, note.y + LINE_HEIGHT, { fill: colours.text }),
    );
  for (const box of layout.boxes) {
    if (box.actor) {
      // A person: a head and a body above the name, inside the box's room.
      const cx = box.x + box.w / 2;
      const figure = box.y + 4;
      parts.push(
        circle({
          cx,
          cy: figure + 6,
          r: 6,
          fill: "none",
          stroke: colours.line,
          "stroke-width": 1.5,
        }),
        line({
          x1: cx,
          y1: figure + 12,
          x2: cx,
          y2: figure + 22,
          stroke: colours.line,
          "stroke-width": 1.5,
        }),
        line({
          x1: cx - 8,
          y1: figure + 15,
          x2: cx + 8,
          y2: figure + 15,
          stroke: colours.line,
          "stroke-width": 1.5,
        }),
      );
      parts.push(
        text(box.label, cx, box.y + box.h - (box.label.length - 1) * LINE_HEIGHT - 4, {
          fill: colours.text,
          "text-anchor": "middle",
        }),
      );
    } else {
      parts.push(
        rect({
          x: box.x,
          y: box.y,
          width: box.w,
          height: box.h,
          rx: 4,
          fill: colours.box,
          stroke: colours.outline,
          "stroke-width": 1,
        }),
        // Its name in the middle of the box, as tall as the tallest participant's.
        text(
          box.label,
          box.x + box.w / 2,
          box.y + (box.h - box.label.length * LINE_HEIGHT) / 2 + LINE_HEIGHT - 4,
          {
            fill: colours.text,
            "text-anchor": "middle",
          },
        ),
      );
    }
  }
  return picture(layout.width, layout.height, label, colours.ground, parts);
}

/**
 * The diagram's own ground behind a label whose first baseline is at `y`, from `x`, `w` wide: no
 * lifeline, activation or frame line runs through its text.
 */
function ground(x: number, y: number, w: number, lines: number, colours: Colours): string {
  if (w <= 0) return "";
  return rect({
    x: x - 3,
    y: y - LINE_HEIGHT + 3,
    width: w + 6,
    height: lines * LINE_HEIGHT + 2,
    fill: colours.ground,
  });
}

/** An arrow's head at (x, y), pointing away from (fromX, fromY). */
function head(
  x: number,
  y: number,
  fromX: number,
  fromY: number,
  kind: Arrow["head"],
  colour: string,
): string {
  if (kind === "none") return "";
  const angle = Math.atan2(y - fromY, x - fromX);
  const at = (length: number, turn: number): [number, number] => [
    x - length * Math.cos(angle + turn),
    y - length * Math.sin(angle + turn),
  ];
  if (kind === "cross") {
    const [ax, ay] = at(6, Math.PI / 4);
    const [bx, by] = at(6, -Math.PI / 4);
    const [cx, cy] = at(-6, Math.PI / 4);
    const [dx, dy] = at(-6, -Math.PI / 4);
    return (
      line({ x1: ax, y1: ay, x2: cx, y2: cy, stroke: colour, "stroke-width": 1.5 }) +
      line({ x1: bx, y1: by, x2: dx, y2: dy, stroke: colour, "stroke-width": 1.5 })
    );
  }
  const a = at(9, Math.PI / 7);
  const b = at(9, -Math.PI / 7);
  return kind === "open"
    ? polyline([a, [x, y], b], { stroke: colour, "stroke-width": 1.5, fill: "none" })
    : polygon([a, [x, y], b], { fill: colour });
}
