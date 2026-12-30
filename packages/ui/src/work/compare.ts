// Two handed-over text files compared line by line (#1370, F-638), as the person chose them:
// nothing here says one came from the other. The lines only in the first are removed, those only
// in the second added, and inside a removed line and the added line paired with it the words that
// differ are marked. The comparison is bounded as a whole: the lines and characters of both files
// together, and the steps the algorithm may take; past a bound it stops and says so. Plain
// arithmetic over strings, so every rule can be held without a browser. Text stays text: nothing
// here parses, renders or fetches anything.

import {
  MAX_COMPARE_CHARS,
  MAX_COMPARE_LINES,
  MAX_COMPARE_MARKS,
  MAX_COMPARE_WORK,
} from "@clawtrate/core";

/** A piece of a changed line: the same in both files, or only in this one. */
export type Part = { text: string; changed: boolean };

/** One line of the comparison, with its number in each file it is in, from 1. */
export type Row =
  | { kind: "same"; text: string; left: number; right: number }
  /** Its parts mark the words that differ from the added line paired with it; null for none. */
  | { kind: "removed"; text: string; left: number; parts: Part[] | null }
  | { kind: "added"; text: string; right: number; parts: Part[] | null };

export type Comparison =
  | { status: "same" }
  /** The same lines, only the end of the last one differs (a line break, or none). */
  | { status: "line-ends" }
  /** Past the lines or the characters the comparison takes. */
  | { status: "too-long" }
  /** Past the steps the comparison may take: the files differ too much to compare. */
  | { status: "too-different" }
  | {
      status: "compared";
      rows: Row[];
      added: number;
      removed: number;
      /** Past `MAX_COMPARE_MARKS` pieces, the changed lines after are marked whole. */
      marksCut: boolean;
    };

export type CompareLimits = { lines: number; chars: number; work: number; marks: number };

export const COMPARE_LIMITS: CompareLimits = {
  lines: MAX_COMPARE_LINES,
  chars: MAX_COMPARE_CHARS,
  work: MAX_COMPARE_WORK,
  marks: MAX_COMPARE_MARKS,
};

/** A text's lines: its line ends as the reader draws them, `\n`, and no empty line after the last. */
export function linesOf(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** Steps left for one comparison, shared by its lines and the words inside them. */
type Budget = { left: number };

/**
 * The shortest edit from `a` to `b` (Myers' algorithm), as a list of what each step keeps,
 * removes or adds; null once it would take more steps than `budget` has left. Each diagonal
 * tried and each match followed costs a step.
 */
export function editScript(
  a: readonly number[],
  b: readonly number[],
  budget: Budget,
): Array<"same" | "removed" | "added"> | null {
  const n = a.length;
  const m = b.length;
  const max = n + m;
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d += 1) {
    trace.push(v.slice(offset - d - 1, offset + d + 2));
    for (let k = -d; k <= d; k += 2) {
      if (--budget.left < 0) return null;
      let x =
        k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)
          ? v[offset + k + 1]!
          : v[offset + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        if (--budget.left < 0) return null;
        x += 1;
        y += 1;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
  }
  // Back from the end, through the furthest point each step reached before it.
  const steps: Array<"same" | "removed" | "added"> = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d -= 1) {
    const at = trace[d]!;
    const get = (k: number) => at[k + d + 1]!;
    const k = x - y;
    const down = k === -d || (k !== d && get(k - 1) < get(k + 1));
    const previous = down ? k + 1 : k - 1;
    const startX = get(previous);
    const startY = startX - previous;
    while (x > startX && y > startY) {
      steps.push("same");
      x -= 1;
      y -= 1;
    }
    steps.push(down ? "added" : "removed");
    if (down) y -= 1;
    else x -= 1;
  }
  while (x > 0 && y > 0) {
    steps.push("same");
    x -= 1;
    y -= 1;
  }
  return steps.reverse();
}

/** The same pieces of text as the same numbers, so they compare at once. */
function numbered(...lists: (readonly string[])[]): number[][] {
  const ids = new Map<string, number>();
  return lists.map((list) =>
    list.map((each) => {
      let id = ids.get(each);
      if (id === undefined) {
        id = ids.size;
        ids.set(each, id);
      }
      return id;
    }),
  );
}

/** A line's words, the spaces between them and each other sign, in order. */
export const wordsOf = (line: string): string[] =>
  line.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? [];

/** The most pieces of a line the words inside it are compared by; a longer line is marked whole. */
export const MAX_LINE_WORDS = 400;

/**
 * The words that differ between a removed line and the added line paired with it, as the parts of
 * each; null for both when the lines have too many words, or the budget is spent.
 */
export function changedWords(
  removed: string,
  added: string,
  budget: Budget = { left: MAX_COMPARE_WORK },
): { removed: Part[]; added: Part[] } | null {
  const a = wordsOf(removed);
  const b = wordsOf(added);
  if (a.length > MAX_LINE_WORDS || b.length > MAX_LINE_WORDS) return null;
  const [left, right] = numbered(a, b);
  const steps = editScript(left!, right!, budget);
  if (!steps) return null;
  const parts = { removed: [] as Part[], added: [] as Part[] };
  const push = (list: Part[], text: string, changed: boolean) => {
    const last = list.at(-1);
    if (last && last.changed === changed) last.text += text;
    else list.push({ text, changed });
  };
  let i = 0;
  let j = 0;
  for (const step of steps) {
    if (step === "same") {
      push(parts.removed, a[i++]!, false);
      push(parts.added, b[j++]!, false);
    } else if (step === "removed") push(parts.removed, a[i++]!, true);
    else push(parts.added, b[j++]!, true);
  }
  return parts;
}

/**
 * The two texts compared line by line. The same text says so; past the lines or characters of
 * `limits` (both texts together) nothing is compared; past its steps, on the lines or the words
 * inside them, the comparison stops. Two lines are the same where `keysOf` gives the same for them.
 */
export function compareTexts(
  first: string,
  second: string,
  limits: CompareLimits = COMPARE_LIMITS,
  keysOf: (lines: readonly string[]) => readonly string[] = (lines) => lines,
): Comparison {
  if (first === second) return { status: "same" };
  if (first.length + second.length > limits.chars) return { status: "too-long" };
  const a = linesOf(first);
  const b = linesOf(second);
  if (a.length + b.length > limits.lines) return { status: "too-long" };
  if (a.length === b.length && a.every((line, at) => line === b[at]))
    return { status: "line-ends" };
  const budget = { left: limits.work };
  const [left, right] = numbered(keysOf(a), keysOf(b));
  const steps = editScript(left!, right!, budget);
  if (!steps) return { status: "too-different" };
  const rows: Row[] = [];
  let i = 0;
  let j = 0;
  let added = 0;
  let removed = 0;
  let at = 0;
  // The pieces drawn word by word so far: past the bound, a changed line is marked whole.
  let marks = 0;
  let marksCut = false;
  while (at < steps.length) {
    if (steps[at] === "same") {
      rows.push({ kind: "same", text: b[j]!, left: ++i, right: ++j });
      at += 1;
      continue;
    }
    // A run of changes: its removed lines, then its added ones, each pair's words compared.
    const out: Row[] = [];
    const into: Row[] = [];
    while (at < steps.length && steps[at] !== "same") {
      if (steps[at] === "removed")
        out.push({ kind: "removed", text: a[i]!, left: ++i, parts: null });
      else into.push({ kind: "added", text: b[j]!, right: ++j, parts: null });
      at += 1;
    }
    for (let pair = 0; pair < Math.min(out.length, into.length) && !marksCut; pair += 1) {
      const was = out[pair] as Extract<Row, { kind: "removed" }>;
      const now = into[pair] as Extract<Row, { kind: "added" }>;
      const words = changedWords(was.text, now.text, budget);
      // The words spent the steps the lines share: too different, as past them on the lines.
      if (budget.left < 0) return { status: "too-different" };
      if (!words) continue;
      const pieces = words.removed.length + words.added.length;
      if (marks + pieces > limits.marks) {
        marksCut = true;
        break;
      }
      marks += pieces;
      was.parts = words.removed;
      now.parts = words.added;
    }
    removed += out.length;
    added += into.length;
    rows.push(...out, ...into);
  }
  return { status: "compared", rows, added, removed, marksCut };
}

/**
 * The comparison seen from the other side, as Swap shows it: the same lines kept and paired, what
 * was removed added and what was added removed, each run of changes still its removed lines
 * first. Made from the comparison, not the texts again: the other way round, lines that tie can
 * pair otherwise and take other steps, so swapping could change whether it can be shown.
 */
export function swapped(result: Comparison): Comparison {
  if (result.status !== "compared") return result;
  const rows: Row[] = [];
  let at = 0;
  while (at < result.rows.length) {
    const row = result.rows[at]!;
    if (row.kind === "same") {
      rows.push({ kind: "same", text: row.text, left: row.right, right: row.left });
      at += 1;
      continue;
    }
    const out: Row[] = [];
    const into: Row[] = [];
    for (; at < result.rows.length && result.rows[at]!.kind !== "same"; at += 1) {
      const change = result.rows[at] as Extract<Row, { kind: "removed" | "added" }>;
      const { text, parts } = change;
      if (change.kind === "removed") into.push({ kind: "added", text, right: change.left, parts });
      else out.push({ kind: "removed", text, left: change.right, parts });
    }
    rows.push(...out, ...into);
  }
  return { ...result, rows, added: result.removed, removed: result.added };
}

/** A stretch of unchanged lines folded away, to be opened. */
export type Fold = { kind: "fold"; rows: Row[] };

/** Unchanged lines kept in view around a change. */
export const FOLD_CONTEXT = 3;
/** The fewest unchanged lines folded: a shorter stretch shows whole. */
export const FOLD_MIN = 4;

/**
 * The rows as shown: every change with `context` unchanged lines around it, and each longer
 * stretch of unchanged lines between them folded, `FOLD_MIN` lines or more.
 */
export function folded(rows: readonly Row[], context = FOLD_CONTEXT): Array<Row | Fold> {
  const shown: Array<Row | Fold> = [];
  let at = 0;
  while (at < rows.length) {
    if (rows[at]!.kind !== "same") {
      shown.push(rows[at]!);
      at += 1;
      continue;
    }
    let end = at;
    while (end < rows.length && rows[end]!.kind === "same") end += 1;
    const run = rows.slice(at, end);
    // Context after the change before it and before the change after it; none at the ends.
    const head = at === 0 ? 0 : context;
    const tail = end === rows.length ? 0 : context;
    if (run.length - head - tail >= FOLD_MIN) {
      shown.push(...run.slice(0, head));
      shown.push({ kind: "fold", rows: run.slice(head, run.length - tail) });
      shown.push(...run.slice(run.length - tail));
    } else shown.push(...run);
    at = end;
  }
  return shown;
}

/** What the comparison says it found: "14 added, 3 removed". */
export const countWords = (added: number, removed: number): string =>
  `${added.toLocaleString("en-US")} added, ${removed.toLocaleString("en-US")} removed`;

/** A folded stretch: "12 unchanged lines". */
export const foldWords = (lines: number): string =>
  `${lines.toLocaleString("en-US")} unchanged ${lines === 1 ? "line" : "lines"}`;

/**
 * The files offered to compare with the one open, named `name`: those with the same name first,
 * then the rest, each newest first, by when it was sent or, in the workspace, changed (one with no
 * time last). None is chosen for the person.
 */
export function compareChoices<
  T extends {
    file: { name: string };
    sentAt: number | null;
    work?: { changedAt: number | null } | undefined;
  },
>(name: string, others: readonly T[]): { named: T[]; rest: T[] } {
  const at = (each: T) => each.work?.changedAt ?? each.sentAt ?? -Infinity;
  const newest = (a: T, b: T) => at(b) - at(a);
  return {
    named: others.filter((each) => each.file.name === name).sort(newest),
    rest: others.filter((each) => each.file.name !== name).sort(newest),
  };
}

/** Characters that turn the direction text is drawn in, shown as what they are. */
const DIRECTION_CONTROLS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

/**
 * Text as the comparison draws it: a character that would turn the direction of what follows is
 * shown as its code (`⟨U+202E⟩`), so a line is drawn as the text it is and what changed shows as
 * it is. The comparison itself is made of the text as it came.
 */
export const visibleText = (text: string): string =>
  text.replace(
    DIRECTION_CONTROLS,
    (control) => `⟨U+${control.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}⟩`,
  );
