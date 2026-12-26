// Reads a chat longer than the screen by dragging it. Starting Maestro takes most of a drag's time
// on a slow Mac, so one flow makes several drags and keeps the screen's tree after each.
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { parseLayout, steps, still, type LayoutMap, type Step } from "./harness.ts";

/** What shows of the chat, in points, and where across it a drag goes. */
export type Shown = { x: number; top: number; bottom: number };
type Drag = { x: number; from: number; to: number };

const OUTPUT = join(import.meta.dirname, "../build/maestro");
const SAVED = /screen-hierarchy\/step-\d+-assertCondition-after-drag-(\d+)\.json$/;

/** A drag over three quarters of what shows, so what it brings overlaps what was read. */
function dragIn({ x, top, bottom }: Shown, toward: "above" | "below"): Drag {
  const middle = (top + bottom) / 2;
  const half = ((bottom - top) * (toward === "below" ? 1 : -1) * 3) / 8;
  return { x, from: Math.round(middle + half), to: Math.round(middle - half) };
}

/** Whether `drag` stays in what shows and moves at most three quarters of it, but for rounding. */
const fits = ({ from, to }: Drag, { top, bottom }: Shown) =>
  Math.min(from, to) >= top - 1 &&
  Math.max(from, to) <= bottom + 1 &&
  Math.abs(from - to) <= ((bottom - top) * 3) / 4 + 1;

const dragAndKeep = ({ x, from, to }: Drag, nth: number): Step[] => [
  { swipe: { start: `${x}, ${from}`, end: `${x}, ${to}`, duration: 900 } },
  still,
  // Maestro keeps the tree of an optional step that finds nothing, and nothing has this id.
  {
    extendedWaitUntil: {
      visible: { id: `after-drag-${nth}` },
      timeout: 1_000,
      optional: true,
      label: `Keep the screen after drag ${nth}`,
    },
  },
];

/** The layout after each of a flow's `count` drags, in order. Fails unless each drag has one. */
export function savedLayouts(folder: string, count: number): LayoutMap[] {
  const files = readdirSync(folder, { recursive: true, encoding: "utf8" });
  return Array.from({ length: count }, (_, index) => {
    const kept = files.filter((file) => Number(SAVED.exec(file)?.[1]) === index + 1);
    if (kept.length !== 1)
      throw new Error(
        `Maestro kept ${kept.length} trees after drag ${index + 1} of ${count}, not one`,
      );
    return parseLayout(readFileSync(join(folder, kept[0]!), "utf8")).boxes;
  });
}

/** How far the chat moved between two layouts, by the first element both have once. */
function moved(before: LayoutMap, after: LayoutMap): string {
  for (const [id, boxes] of before) {
    const now = after.get(id);
    if (id.startsWith("question-") && boxes.length === 1 && now?.length === 1)
      return String(Math.round(now[0]!.y1 - boxes[0]!.y1));
  }
  return "?";
}

/**
 * Drags the chat until `done` says a layout is the last one needed, `most` drags at most. `done`
 * gets each layout in order, from `start` on, and none after that one. Resolves with the layout the
 * chat stands at, which can be some drags further, or null when `done` never said so. A drag that
 * didn't fit what showed before it fails, one of those further ones too: it could have passed
 * something unread, or have landed outside the chat.
 */
export async function dragUntil(
  name: string,
  options: {
    start: LayoutMap;
    toward: "above" | "below";
    most: number;
    /** How many drags one flow makes. */
    perFlow: number;
    shown: (at: LayoutMap) => Shown;
    done: (at: LayoutMap) => boolean;
  },
  { run = steps, output = OUTPUT }: { run?: typeof steps; output?: string } = {},
): Promise<LayoutMap | null> {
  const { start, toward, most, perFlow, shown, done } = options;
  let at = start;
  if (done(at)) return at;
  for (let made = 0; made < most;) {
    const count = Math.min(perFlow, most - made);
    const flow = `${name}-${made}`;
    const drag = dragIn(shown(at), toward);
    // Only this flow's trees: a run before this one can have left some.
    rmSync(join(output, flow), { recursive: true, force: true });
    const drags = Array.from({ length: count }, (_, index) => dragAndKeep(drag, index + 1));
    await run(flow, drags.flat());
    const after = savedLayouts(join(output, flow), count);
    const moves = after.map((each, index) => moved(after[index - 1] ?? at, each));
    console.log(`${flow}: ${count} drags moved the chat ${moves.join(", ")} points`);
    let ended = false;
    for (const [index, each] of after.entries()) {
      if (!fits(drag, shown(at)))
        throw new Error(`${flow}: drag ${index + 1} didn't fit what showed of the chat`);
      at = each;
      if (ended || !done(at)) continue;
      ended = true;
      console.log(`${name}: done after ${made + index + 1} drags`);
    }
    if (ended) return at;
    made += count;
  }
  return null;
}

const OWN = "question-own";

/**
 * What has shown of each choice's row (`question-option-<letter>`) and of Own answer's, over layouts
 * in order.
 */
export class ChoiceRows {
  readonly #name: string;
  readonly #letters: string;
  readonly #seen = new Map<string, { text: string; height: number; from: number; to: number }>();

  constructor(name: string, letters: string) {
    this.#name = name;
    this.#letters = letters;
  }

  /** Adds what one layout shows. Fails when part of a row went by between it and the last. */
  add(at: LayoutMap, { top, bottom }: Shown) {
    for (const each of [...this.#letters, OWN]) {
      const row = at.get(each === OWN ? OWN : `question-option-${each}`)?.[0];
      const from = Math.max(row?.y1 ?? 0, top);
      const to = Math.min(row?.y2 ?? 0, bottom);
      if (!row || to <= from) continue;
      const was = this.#seen.get(each);
      if (was && from - row.y1 > was.to + 1)
        throw new Error(`${this.#name}: skipped part of ${each}`);
      this.#seen.set(each, {
        text: row.text,
        height: row.y2 - row.y1,
        from: Math.min(was?.from ?? Infinity, from - row.y1),
        to: Math.max(was?.to ?? -Infinity, to - row.y1),
      });
    }
  }

  /** The letters of the choices that have shown, whole or not. */
  get letters() {
    return [...this.#letters].filter((letter) => this.#seen.has(letter)).join("");
  }

  /** The row's words once every part of it has shown, in one layout or over several, else null. */
  #whole(each: string): string | null {
    const row = this.#seen.get(each);
    return row && row.from <= 1 && row.to >= row.height - 1 ? row.text : null;
  }

  /** Each choice's words once every part of its row has shown, else null. */
  whole(): (string | null)[] {
    return [...this.#letters].map((letter) => this.#whole(letter));
  }

  /** Whether every part of Own answer has shown. */
  get ownAnswer() {
    return this.#whole(OWN) !== null;
  }
}
