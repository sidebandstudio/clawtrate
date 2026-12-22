// What an action's card in a task's chat on iPhone says (conversation.md, 7.2 to 7.4, 7.9, 8.6
// and 9): its line, a fold's rows, the readable view it opens to, and Raw, what the gateway sent.
// The words and the bounds are the desktop's: the engine's reading (`lineOf`, `foldLineOf`,
// `readableOf`) and its Raw (`rawContentOf`, `raw-format.ts`). A call is scrubbed once, before
// anything reads it (`redactCall`): every key and every string the gateway sent, of its
// arguments, result, output and details, and of what Raw shows of it (`scrubValue`), so the line,
// the readable view, Raw, Copy and VoiceOver all read what was scrubbed, never a credential cut
// short or escaped by what they make of it. Also what touch and hold copies, how a long block is
// drawn, and whether a fold opens as it is drawn. Pure, so the unit tests cover it.

import {
  actionWords,
  foldLineOf,
  isOpenOutcome,
  readableOf,
  tookOf,
  type ActionCall,
  type ActionIcon,
  type ReadingContext,
  type Step,
  type StepRaw,
} from "@clawtrate/core";
import type { RawContent } from "../../../../packages/ui/src/cards/raw.ts";
import {
  CLIP_LINES,
  countLines,
  formatJson,
  MAX_INDENT_DEPTH,
  moreWords,
  rawPlace,
  RAW_WORDS,
} from "../../../../packages/ui/src/cards/raw-format.ts";
import { viewKeys } from "../../../../packages/ui/src/actions/view-state.ts";
import { REDACTED } from "../host/secrets.ts";
import { carriesCredential } from "../markdown.ts";
import { shownLineOf } from "./memory.ts";

/** Any credential this device holds, scrubbed out of a text (`Secrets.redact`). */
type Redact = (text: string) => string;

export const ACTION_DETAIL_WORDS = {
  copyResult: "Copy result",
  copyCommand: "Copy command",
  copyList: "Copy list",
  /** What a copy of a result the gateway cut says it copied. */
  received: "what was received",
  /** VoiceOver's word for a card or row that is closed. */
  collapsed: "collapsed",
  /** Raw, while the connection is on another gateway than the one the chat was opened on. */
  elsewhere: "This chat was opened on another gateway. What it sent is read only from that one.",
  elsewhereHere: "This chat was opened on another computer. What it sent can only be read there.",
} as const;

// Scrubbing ---------------------------------------------------------------------------

/** A run of text, each scanned once however long; with a percent escape in it, it can be an address. */
const RUN = /[^\s"'<>()[\]{}]+/g;
const ESCAPE = /%[0-9a-f]{2}/i;

/**
 * A text with every credential this device holds scrubbed out, as written; and each run of it
 * that carries one percent-encoded goes, as a link whose address carries one does
 * (`carriesCredential`).
 */
export function scrubText(text: string, redact: Redact): string {
  const scrubbed = redact(text);
  if (!scrubbed.includes("%")) return scrubbed;
  return scrubbed.replace(RUN, (run) =>
    ESCAPE.test(run) && carriesCredential(run, redact) ? REDACTED : run,
  );
}

/**
 * A value the gateway sent with every key and every string in it scrubbed (`scrubText`), at any
 * depth: past `MAX_INDENT_DEPTH` levels, the rest as its JSON text, its keys and strings
 * scrubbed before it is written, since JSON escapes again what a string already escapes.
 */
export function scrubValue(value: unknown, redact: Redact, depth = 0): unknown {
  if (typeof value === "string") return scrubText(value, redact);
  if (value === null || typeof value !== "object") return value;
  if (depth > MAX_INDENT_DEPTH) return scrubText(formatJson(scrubbedDeep(value, redact)), redact);
  if (Array.isArray(value)) return value.map((each) => scrubValue(each, redact, depth + 1));
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, each]) => [
      scrubText(key, redact),
      scrubValue(each, redact, depth + 1),
    ]),
  );
}

/** Every key and string of a value scrubbed, however deep, by JSON's own walk of it. */
function scrubbedDeep(value: unknown, redact: Redact): unknown {
  try {
    return JSON.parse(
      JSON.stringify(value, (_key, each: unknown) => {
        if (typeof each === "string") return scrubText(each, redact);
        if (each === null || typeof each !== "object" || Array.isArray(each)) return each;
        return Object.fromEntries(
          Object.entries(each).map(([key, inner]) => [scrubText(key, redact), inner]),
        );
      }),
    );
  } catch {
    return value;
  }
}

/**
 * A call as every view of it reads it: its name, its arguments, its result's text, its output so
 * far and its details, each key and string scrubbed. Its id stays: it is the gateway's key for the
 * call, and what it is kept under.
 */
export function redactCall(call: ActionCall, redact: Redact): ActionCall {
  const rec = (value: Record<string, unknown>) =>
    scrubValue(value, redact) as Record<string, unknown>;
  const text = (value: string) => scrubText(value, redact);
  return {
    ...call,
    name: text(call.name),
    args: rec(call.args),
    text: call.text === null ? null : text(call.text),
    details: call.details === null ? null : rec(call.details),
    ...(typeof call.partial === "string" ? { partial: text(call.partial) } : {}),
    ...(call.textTail !== undefined ? { textTail: text(call.textTail) } : {}),
    ...(typeof call.gatewayTitle === "string" ? { gatewayTitle: text(call.gatewayTitle) } : {}),
    ...(call.rowArgs?.kept
      ? { rowArgs: { kept: true, value: scrubValue(call.rowArgs.value, redact) } }
      : {}),
  };
}

/** What Raw shows of a call's payload, scrubbed: the call's start and its result as received. */
export const redactRaw = (raw: StepRaw, redact: Redact): StepRaw => ({
  ...raw,
  call: scrubValue(raw.call, redact),
  result: scrubValue(raw.result, redact),
});

/** The engine's step as Raw reads it: the arguments' text it keeps, scrubbed. */
export const redactStep = (step: Step, redact: Redact): Step =>
  step.argsText
    ? { ...step, argsText: { ...step.argsText, text: scrubText(step.argsText.text, redact) } }
    : step;

/**
 * An action's row of the chat with its calls scrubbed, and its words and accessible name read
 * from them, as the line reads them (`lineOf`, `foldLineOf`).
 */
export function scrubAction<
  R extends { calls: readonly ActionCall[]; text: string; spoken: string },
>(row: R, ctx: ReadingContext, redact: Redact): R {
  const calls = row.calls.map((call) => redactCall(call, redact));
  const line = calls.length === 1 ? shownLineOf(calls[0]!, ctx) : foldLineOf(calls, ctx);
  return { ...row, calls, text: line.title, spoken: line.spoken };
}

// The line ----------------------------------------------------------------------------

/** What shows at the right of a line. */
export type ShownState =
  | { type: "word"; word: string; tone: "danger" | "warn" | "accent" | null }
  /** The time it took, "0.6s". */
  | { type: "time"; text: string }
  /** How long it has run, from its start's time, once that passes 2 seconds. */
  | { type: "elapsed"; since: number | null }
  | { type: "none" };

/** A card's line, or a fold row's, in the engine's words. */
export type ShownLine = {
  verb: string;
  object: string;
  icon: ActionIcon;
  /** The working mark takes the icon's place. */
  working: boolean;
  detail: string;
  uncut?: string;
  /** The detail is a command line. */
  mono: boolean;
  /** The whole command line, where the line shows it as its object (`ActionLine.command`). */
  command?: string;
  /** "exit 1", after the detail. */
  exit: string;
  /** A fold's detail names a problem. */
  detailTone: "danger" | "muted" | null;
  state: ShownState;
  /** The accessible name: one sentence, the verb and object, the detail and the state. */
  spoken: string;
};

/** One scrubbed call's line (7.2, 7.3): a single card's, or a row's in an opened fold. */
export function callLine(call: ActionCall, ctx: ReadingContext, forgot = false): ShownLine {
  const line = shownLineOf(call, ctx, forgot);
  const s = line.state;
  const took = tookOf(call);
  // A command line is the object, whole and in one typeface, not its program over the rest.
  const command = line.command;
  return {
    verb: line.verb,
    object: command ?? line.object,
    icon: line.icon,
    working: isOpenOutcome(line.outcome) && line.outcome !== "waiting" && !line.leaves,
    detail: command === undefined ? line.detail : "",
    ...(line.uncut !== undefined ? { uncut: line.uncut } : {}),
    ...(line.command !== undefined ? { command: line.command } : {}),
    mono: line.mono,
    exit: line.exit,
    detailTone: null,
    state:
      s.type === "time"
        ? took === null
          ? { type: "none" }
          : { type: "time", text: actionWords.tookWords(took) }
        : s.type === "elapsed"
          ? { type: "elapsed", since: call.startedAt }
          : { type: "word", word: s.word, tone: s.tone ?? null },
    spoken: line.spoken,
  };
}

/** A card's line: one scrubbed call's, or a fold's of several (7.4). */
export function cardLine(
  calls: readonly ActionCall[],
  ctx: ReadingContext,
  forgot = false,
): ShownLine {
  if (calls.length === 1) return callLine(calls[0]!, ctx, forgot);
  const fold = foldLineOf([...calls], ctx);
  const s = fold.state;
  const { STATE_WORDS } = actionWords;
  return {
    verb: fold.verb,
    object: fold.object,
    icon: fold.icon,
    working:
      s.type === "running" && fold.running !== null && !fold.running.leaves && fold.tone === null,
    detail: fold.detail,
    mono: false,
    exit: "",
    detailTone: fold.tone,
    state:
      s.type === "waiting"
        ? {
            type: "word",
            word: s.readOnly ? STATE_WORDS.waitingForApproval : STATE_WORDS.waitingForYou,
            tone: "warn",
          }
        : s.type === "running"
          ? s.lastSeen
            ? { type: "word", word: STATE_WORDS.lastSeenRunning, tone: null }
            : { type: "elapsed", since: s.since }
          : s.type === "counts"
            ? { type: "word", word: s.words, tone: s.danger ? "danger" : null }
            : s.ms === null
              ? { type: "none" }
              : { type: "time", text: actionWords.tookWords(s.ms) },
    spoken: fold.spoken,
  };
}

/** The words at the right of a line at `now`; null where nothing shows there. */
export function stateText(state: ShownState, now: number): string | null {
  switch (state.type) {
    case "word":
      return state.word;
    case "time":
      return state.text;
    case "elapsed":
      return state.since === null || now - state.since < 2000
        ? null
        : actionWords.elapsedWords(now - state.since);
    case "none":
      return null;
  }
}

// Opened ------------------------------------------------------------------------------

/** An opened card's readable view (8.1 "Opened", 8.6). */
export type ShownReadable = {
  rows: Array<{ label: string; value: string; mono: boolean }>;
  sentence: string | null;
  note: string | null;
  /** Search results: a title and the host it is on. */
  links: Array<{ title: string; host: string }>;
  plan: Array<{ step: string; status: "completed" | "in_progress" | "pending"; spoken: string }>;
  /** The names of the files the action made. */
  files: string[];
  block: {
    label: string;
    text: string;
    error: boolean;
    /** Output so far, while the call runs (F-432). */
    live: boolean;
    /** The gateway cut what it stored of the text. */
    truncated: boolean;
  } | null;
  empty: string | null;
  exitCode: string | null;
};

/**
 * Whether the gateway cut what it stored of a call's text: its engine step's flag, as the
 * desktop's view reads it, or for a call only history holds, its row's (`cut`), as Raw reads it.
 */
export function cutByGateway(call: ActionCall, step: Pick<Step, "truncated"> | undefined): boolean {
  return step ? step.truncated === true : call.cut === true;
}

/**
 * What a scrubbed call opens to, in the desktop's words (`readableOf`). `truncated`: the gateway
 * cut the call's text (`cutByGateway`).
 */
export function readableShown(
  call: ActionCall,
  ctx: ReadingContext,
  truncated: boolean,
): ShownReadable {
  const view = readableOf(call, ctx);
  const status = (value: string) =>
    value === "completed" || value === "in_progress" ? value : "pending";
  return {
    rows: view.rows.map((row) => ({ label: row.label, value: row.value, mono: row.mono === true })),
    sentence: view.sentence,
    note: view.note,
    links: view.links.map((link) => ({ title: link.title, host: link.host })),
    plan: view.plan.map((step) => ({
      step: step.step,
      status: status(step.status),
      spoken: `${step.step}, ${status(step.status).replace("_", " ")}`,
    })),
    files: view.files.map((file) => file.split("/").at(-1) ?? file),
    block: view.block && {
      label: view.block.label,
      text: view.block.text,
      error: view.block.error,
      live: view.block.live,
      truncated: truncated && !view.block.live,
    },
    empty: view.empty,
    exitCode: view.exitCode === null ? null : String(view.exitCode),
  };
}

/**
 * What "Copy result" puts on the clipboard (F-431): exactly the result text the readable view
 * shows, all of it even where the view shows its first lines; none while the call runs, or where
 * the view shows no text. `cut` when it is only what the gateway sent of a longer text.
 */
export function resultToCopy(view: ShownReadable): { text: string; cut: boolean } | null {
  const block = view.block;
  return block && !block.live ? { text: block.text, cut: block.truncated } : null;
}

/** What "Copy list" puts on the clipboard: a fold's scrubbed actions, each its singular line. */
export function listToCopy(calls: readonly ActionCall[], ctx: ReadingContext): string {
  return calls.map((call) => shownLineOf(call, ctx).title).join("\n");
}

/** One drawn text of a long block holds at most this many lines, and this many characters. */
export const PIECE_LINES = 200;
export const PIECE_CHARS = 8_000;

/** Where to cut `text` at `at`, or one before, so no character's surrogate pair is split. */
function whole(text: string, at: number): number {
  const before = text.charCodeAt(at - 1);
  return at > 0 && at < text.length && before >= 0xd800 && before <= 0xdbff ? at - 1 : at;
}

/**
 * A block's text in pieces of at most `PIECE_LINES` lines and `PIECE_CHARS` characters, each
 * drawn as a text of its own: one very tall text draws blank on iOS. A line longer than a piece
 * continues in the next, a character that a cut would split whole in the next.
 */
export function piecesOf(text: string): string[] {
  const pieces: string[] = [];
  let start = 0;
  do {
    let end = start;
    let lines = 0;
    const limit = start + PIECE_CHARS;
    while (end < text.length && lines < PIECE_LINES) {
      // The line's break, looked for within the piece only: a long line isn't read to its end
      // for each piece it gives. Past the piece, its end is somewhere after.
      let next = end;
      while (next < text.length && next < limit && text.charCodeAt(next) !== 10) next += 1;
      const lineEnd = next === text.length ? next : next + 1;
      if (lineEnd - start > PIECE_CHARS) {
        // Full: the piece ends after its last whole line, or, with none, within the line.
        if (lines === 0) end = whole(text, start + PIECE_CHARS);
        break;
      }
      end = lineEnd;
      lines += 1;
    }
    // A piece that ends at a line break another piece follows leaves it out: that piece starts on
    // a line of its own.
    pieces.push(text.slice(start, end < text.length && text[end - 1] === "\n" ? end - 1 : end));
    start = end;
  } while (start < text.length);
  return pieces;
}

/**
 * How a block is drawn (8.6): a long one's first eight lines, until all of it is asked for, and
 * the button's words; in full, in pieces (`piecesOf`), scrolling inside itself when it is long.
 */
export function blockShown(
  text: string,
  all: boolean,
): { pieces: string[]; clipped: boolean; scrolls: boolean; more: string | null } {
  const lines = countLines(text);
  const long = lines > CLIP_LINES;
  if (long && !all) {
    // The first eight lines, read without splitting the whole text, and never more than a piece.
    let end = -1;
    for (let line = 0; line < CLIP_LINES; line += 1) end = text.indexOf("\n", end + 1);
    const head = text.slice(0, whole(text, Math.min(end, PIECE_CHARS)));
    return { pieces: [head], clipped: true, scrolls: false, more: moreWords(all, lines) };
  }
  return {
    pieces: piecesOf(text),
    clipped: false,
    scrolls: long || text.length > PIECE_CHARS,
    more: long ? moreWords(all, lines) : null,
  };
}

/** One part of Raw, in its order (section 9). */
export type RawPart =
  | { type: "note"; text: string }
  | { type: "tool"; label: string; name: string }
  | { type: "missing"; label: string; text: string }
  | {
      type: "block";
      label: string;
      text: string;
      danger: boolean;
      /** The gateway cut the result: a structured one, whose size received isn't said. */
      truncated: boolean;
    }
  | { type: "running"; text: string }
  | { type: "values"; label: string; rows: Array<{ label: string; value: string }> };

export type ShownRaw =
  | { state: "loading"; text: string }
  | { state: "unavailable"; text: string }
  | { state: "failed"; text: string; retry: () => void }
  | { state: "loaded"; parts: RawPart[] };

/**
 * What Raw shows, as the desktop's panel lays it out, from the scrubbed call and payload
 * (`rawContentOf` over `redactCall`, `redactRaw`, `redactStep`). The ids and times it adds of its
 * own are scrubbed too. On the engine, its loading and failed words name the machine (`on`).
 */
export function rawShown(raw: RawContent, redact: Redact, on?: string): ShownRaw {
  const place = rawPlace(on);
  if (raw.state === "loading") return { state: "loading", text: place.loading };
  if (raw.state === "unavailable") return { state: "unavailable", text: redact(raw.reason) };
  if (raw.state === "failed") return { state: "failed", text: place.failed, retry: raw.retry };
  const parts: RawPart[] = [];
  const block = (label: string, value: unknown, danger = false, truncated = false) =>
    parts.push({ type: "block", label, text: formatJson(value), danger, truncated });
  const missing = (label: string) => {
    for (const part of raw.missing ?? [])
      if (part.label === label) parts.push({ type: "missing", label: part.label, text: part.text });
  };
  for (const note of raw.notes ?? []) parts.push({ type: "note", text: note });
  if (raw.tool) parts.push({ type: "tool", label: RAW_WORDS.tool, name: raw.tool });
  missing(RAW_WORDS.arguments);
  if (raw.args !== undefined) block(raw.argsLabel ?? RAW_WORDS.arguments, raw.args);
  if (raw.error) block(raw.resultLabel ?? RAW_WORDS.error, raw.error, true, raw.truncated === true);
  else if (raw.result !== undefined && raw.result !== null)
    block(raw.resultLabel ?? RAW_WORDS.result, raw.result, false, raw.truncated === true);
  else if (raw.running) parts.push({ type: "running", text: RAW_WORDS.running });
  missing(RAW_WORDS.result);
  for (const [label, value] of raw.events ?? []) block(label, value);
  const values = (label: string, rows: Array<{ label: string; value: string }> | undefined) => {
    if (rows && rows.length > 0)
      parts.push({
        type: "values",
        label,
        rows: rows.map((row) => ({ label: row.label, value: scrubText(row.value, redact) })),
      });
  };
  values(RAW_WORDS.timing, raw.timing);
  values(RAW_WORDS.identifiers, raw.ids);
  return { state: "loaded", parts };
}

/**
 * Whether a fold opens as it is first drawn (7.4): as the fold it split from was left, closed
 * included, or else as the card it grew from was left, so an open card becomes an open fold with
 * that card as its open first row. `read` reads the task's view state (`view-state.ts`).
 */
export function foldStartsOpen(
  read: (key: string) => boolean | string | undefined,
  first: string,
): boolean {
  const from = read(viewKeys.member(first));
  return typeof from === "string" && from !== first
    ? read(viewKeys.fold(from)) === true
    : read(viewKeys.call(first)) === true;
}
