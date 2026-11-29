// What an action's card in a task's chat on iPhone says (conversation.md, 7.2 to 7.4, 7.9, 8.6
// and 9): its line, a fold's rows, the readable view it opens to, and Raw, what the gateway sent.
// The words and the bounds are the desktop's: the engine's reading (`lineOf`, `foldLineOf`,
// `readableOf`) and its Raw (`rawContentOf`, `raw-format.ts`); every text is scrubbed of the
// credentials this device holds, as the chat scrubs what it shows. Also what touch and hold
// copies, and whether a fold opens as it is drawn. Pure, so the unit tests cover it.

import {
  actionWords,
  foldLineOf,
  isOpenOutcome,
  lineOf,
  readableOf,
  tookOf,
  type ActionCall,
  type ActionIcon,
  type ReadingContext,
} from "@clawtrate/core";
import type { RawContent } from "../../../../packages/ui/src/cards/raw.ts";
import {
  CLIP_LINES,
  countLines,
  formatJson,
  moreWords,
  RAW_WORDS,
} from "../../../../packages/ui/src/cards/raw-format.ts";
import { viewKeys } from "../../../../packages/ui/src/actions/view-state.ts";

type Redact = (text: string) => string;

export const ACTION_DETAIL_WORDS = {
  copyResult: "Copy result",
  copyList: "Copy list",
  /** What a copy of a result the gateway cut says it copied. */
  received: "what was received",
  /** VoiceOver's word for a card or row that is closed. */
  collapsed: "collapsed",
} as const;

/** What shows at the right of a line. */
export type ShownState =
  | { type: "word"; word: string; tone: "danger" | "warn" | "accent" | null }
  /** The time it took, "0.6s". */
  | { type: "time"; text: string }
  /** How long it has run, from its start's time, once that passes 2 seconds. */
  | { type: "elapsed"; since: number | null }
  | { type: "none" };

/** A card's line, or a fold row's, in the engine's words, scrubbed. */
export type ShownLine = {
  verb: string;
  object: string;
  icon: ActionIcon;
  /** The working mark takes the icon's place. */
  working: boolean;
  detail: string;
  /** The detail is a command line. */
  mono: boolean;
  /** "exit 1", after the detail. */
  exit: string;
  /** A fold's detail names a problem. */
  detailTone: "danger" | "muted" | null;
  state: ShownState;
  /** The accessible name: one sentence, the verb and object, the detail and the state. */
  spoken: string;
};

/** One call's line (7.2, 7.3): a single card's, or a row's in an opened fold. */
export function callLine(call: ActionCall, ctx: ReadingContext, redact: Redact): ShownLine {
  const line = lineOf(call, ctx);
  const s = line.state;
  const took = tookOf(call);
  return {
    verb: redact(line.verb),
    object: redact(line.object),
    icon: line.icon,
    working: isOpenOutcome(line.outcome) && line.outcome !== "waiting" && !line.leaves,
    detail: redact(line.detail),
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
    spoken: redact(line.spoken),
  };
}

/** A card's line: one call's, or a fold's of several (7.4). */
export function cardLine(
  calls: readonly ActionCall[],
  ctx: ReadingContext,
  redact: Redact,
): ShownLine {
  if (calls.length === 1) return callLine(calls[0]!, ctx, redact);
  const fold = foldLineOf([...calls], ctx);
  const s = fold.state;
  const { STATE_WORDS } = actionWords;
  return {
    verb: redact(fold.verb),
    object: redact(fold.object),
    icon: fold.icon,
    working:
      s.type === "running" && fold.running !== null && !fold.running.leaves && fold.tone === null,
    detail: redact(fold.detail),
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
    spoken: redact(fold.spoken),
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

/** An opened card's readable view (8.1 "Opened", 8.6), scrubbed. */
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
 * What a card opens to, in the desktop's words (`readableOf`). `truncated` is the engine's step's
 * flag that the gateway cut the call's text, as the desktop's view reads it.
 */
export function readableShown(
  call: ActionCall,
  ctx: ReadingContext,
  truncated: boolean,
  redact: Redact,
): ShownReadable {
  const view = readableOf(call, ctx);
  const status = (value: string) =>
    value === "completed" || value === "in_progress" ? value : "pending";
  return {
    rows: view.rows.map((row) => ({
      label: redact(row.label),
      value: redact(row.value),
      mono: row.mono === true,
    })),
    sentence: view.sentence && redact(view.sentence),
    note: view.note && redact(view.note),
    links: view.links.map((link) => ({ title: redact(link.title), host: redact(link.host) })),
    plan: view.plan.map((step) => ({
      step: redact(step.step),
      status: status(step.status),
      spoken: `${redact(step.step)}, ${status(step.status).replace("_", " ")}`,
    })),
    files: view.files.map((file) => redact(file.split("/").at(-1) ?? file)),
    block: view.block && {
      label: view.block.label,
      text: redact(view.block.text),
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

/** What "Copy list" puts on the clipboard: a fold's actions, each its singular line, one per line. */
export function listToCopy(
  calls: readonly ActionCall[],
  ctx: ReadingContext,
  redact: Redact,
): string {
  return calls.map((call) => redact(lineOf(call, ctx).title)).join("\n");
}

/** A long block's first lines, until all of it is asked for (8.6), and the button's words. */
export function blockShown(
  text: string,
  all: boolean,
): { text: string; clipped: boolean; more: string | null } {
  const lines = countLines(text);
  const clipped = !all && lines > CLIP_LINES;
  return {
    text: clipped ? text.split("\n").slice(0, CLIP_LINES).join("\n") : text,
    clipped,
    more: lines > CLIP_LINES ? moreWords(all, lines) : null,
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

/** What Raw shows of what the gateway sent, as the desktop's panel lays it out, scrubbed. */
export function rawShown(raw: RawContent, redact: Redact): ShownRaw {
  if (raw.state === "loading") return { state: "loading", text: RAW_WORDS.loading };
  if (raw.state === "unavailable") return { state: "unavailable", text: redact(raw.reason) };
  if (raw.state === "failed") return { state: "failed", text: RAW_WORDS.failed, retry: raw.retry };
  const parts: RawPart[] = [];
  const block = (label: string, value: unknown, danger = false, truncated = false) =>
    parts.push({
      type: "block",
      label: redact(label),
      text: redact(formatJson(value)),
      danger,
      truncated,
    });
  const missing = (label: string) => {
    for (const part of raw.missing ?? [])
      if (part.label === label)
        parts.push({ type: "missing", label: part.label, text: redact(part.text) });
  };
  for (const note of raw.notes ?? []) parts.push({ type: "note", text: redact(note) });
  if (raw.tool) parts.push({ type: "tool", label: RAW_WORDS.tool, name: redact(raw.tool) });
  missing(RAW_WORDS.arguments);
  if (raw.args !== undefined) block(raw.argsLabel ?? RAW_WORDS.arguments, raw.args);
  if (raw.error) block(raw.resultLabel ?? RAW_WORDS.error, raw.error, true);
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
        rows: rows.map((row) => ({ label: row.label, value: redact(row.value) })),
      });
  };
  values(RAW_WORDS.timing, raw.timing);
  values(RAW_WORDS.identifiers, raw.ids);
  return { state: "loaded", parts };
}

/**
 * Whether a fold opens as it is first drawn (7.4): as the card it grew from was left, so an open
 * card becomes an open fold with that card as its open first row, or as the fold it split from was
 * left. `read` reads the task's view state (`view-state.ts`).
 */
export function foldStartsOpen(
  read: (key: string) => boolean | string | undefined,
  first: string,
): boolean {
  const from = read(viewKeys.member(first));
  return (
    read(viewKeys.call(first)) === true ||
    (typeof from === "string" && read(viewKeys.fold(from)) === true)
  );
}
