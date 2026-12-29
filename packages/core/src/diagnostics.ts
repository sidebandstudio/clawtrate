// Get help (#1649): the panel's checks as the host publishes them. Each check is one fixed
// sentence, with its reason and where its evidence came from behind an information button. On an
// engine they are the engine's own facts (`engine-client`'s `commands/help.ts`).

import { scrubHeld } from "./diagnostic-words.ts";
export { gatewayWords, heldSpans, MAX_HELP_WORDS_CHARS, scrubHeld } from "./diagnostic-words.ts";
import type { ConnectAttempt } from "./connect-errors.ts";
import type { HelpSubject } from "./diagnostics-bot.ts";
import type { HelpFinding } from "./help-report.ts";
import type { EngineAgentKind, Transcript, TranscriptItem } from "./types.ts";

/**
 * The checks, in the order they are shown. `engine` to `folder`, with `attempt`, on an engine
 * (`engine-client`'s `commands/help.ts`), `computer` only for a bot that works on another computer,
 * `space` on an engine that says it. The others are a gateway's, which the panel still reads.
 */
export const HELP_CHECK_IDS = [
  "connection",
  "restart",
  "gateway",
  "version",
  "engine",
  "computer",
  "program",
  "subscription",
  "folder",
  "space",
  "account",
  "sign-in",
  "model",
  "attempt",
  "routine",
  "desktop",
] as const;
export type HelpCheckId = (typeof HELP_CHECK_IDS)[number];

/**
 * The app's own repair a check offers, opened for the person and never done by Help: the bot's
 * model menu, its Change account page, the Connect page (the gateway's own sign-in), or reading
 * the bot's accounts again. On an engine, each the same as the app's own button elsewhere: the
 * agent's sign-in or install, the bot's subscription, its model menu, a moved folder confirmed, or
 * the connection's Reconnect (Restart engine for this computer's own engine that stopped
 * answering).
 */
export type HelpFix =
  | "model"
  | "account"
  | "connect"
  | "read-again"
  | "sign-in"
  | "install"
  | "subscription"
  | "confirm-folder"
  | "reconnect";

/** How a check came out: fine, worth knowing, wrong, still in progress, or not known. */
export type HelpOutcome = "ok" | "note" | "problem" | "waiting" | "unknown";

export type HelpCheck = {
  id: HelpCheckId;
  outcome: HelpOutcome;
  /** Get help builds its report from these facts alone, never the words below. */
  finding?: HelpFinding;
  agent?: EngineAgentKind;
  programVersion?: string;
  /** This run failed without a specific reason in the engine's check. */
  unexplained?: true;
  /** One of the check's fixed sentences. */
  line: string;
  /** Why, in fixed words. */
  reason: string;
  /** Where the evidence came from, in fixed words. */
  source: string;
  /** The gateway's own words, scrubbed and cut (`gatewayWords`), or null. Never a line. */
  words: string | null;
  /** The app's repair this check offers, when there is one. */
  fix?: HelpFix;
  /** On an engine: the subscription a `sign-in`, `install` or `confirm-folder` is for (account id). */
  account?: string;
  /** In place of a repair this person can't make from here: who can, or where. */
  instead?: string;
  /** What could explain it, in fixed words, said apart from the reason: never confirmed. */
  causes?: string;
};

/**
 * The gateway Help was opened about: its identity and the host's target then. Help never reads,
 * or reconnects to, any other.
 */
export type HelpOrigin = { gatewayId: string | null; target: number };

/**
 * Where a repair ended: the read worked again on the gateway asked about, or not; a gateway
 * answered but Clawtrate can't tell which (`unconfirmed`); or nothing was reconnected because the
 * person disconnected in Settings (`disconnected`, #1738).
 */
export type HelpRepair =
  | "restored"
  | "not-restored"
  | "other-gateway"
  | "unconfirmed"
  | "disconnected";

/** Get help's panel as the host publishes it (`ClawtrateState.help`). */
export type HelpState = {
  status: "checking" | "ready" | "repairing";
  origin: HelpOrigin;
  /**
   * At most `HELP_CHECK_IDS.length`, one per check (an engine's `program` once per program), in
   * that order.
   */
  checks: HelpCheck[];
  /** The last repair's outcome, until the next check or repair begins. */
  repair: HelpRepair | null;
  /** When the checks shown were made (epoch ms), or null before the first. */
  checkedAt: number | null;
  /** The bot and failure Help was opened from, or null when opened from the menu. */
  subject: HelpSubject | null;
  /** The failed attempts to connect kept for this gateway, newest first. */
  attempts: ConnectAttempt[];
};

/** The longest of a check's fixed sentences (its line, reason or source), with a version in it. */
export const MAX_HELP_LINE_CHARS = 512;

/** A version as Help may show it: a date version and nothing else. */
export const shownVersion = (value: string | null) =>
  value !== null && /^\d{4}\.\d{1,2}\.\d{1,3}$/.test(value) ? value : null;

/** What a credential this device holds shows as in a message, on every screen. */
export const HELD_MARK = "•••";

/** `item` with each of `held` shown as `HELD_MARK` in its text and reply quote (`scrubHeld`). */
export function itemWithoutHeld(item: TranscriptItem, held: readonly string[]): TranscriptItem {
  let blocksChanged = false;
  const blocks = item.blocks.map((block) => {
    if (block.kind !== "text") return block;
    const text = scrubHeld(block.text, held, HELD_MARK);
    if (text === block.text) return block;
    blocksChanged = true;
    return { ...block, text };
  });
  const replyText =
    item.replyTo && item.replyTo.text !== null
      ? scrubHeld(item.replyTo.text, held, HELD_MARK)
      : null;
  const replyChanged = item.replyTo !== undefined && replyText !== item.replyTo.text;
  if (!blocksChanged && !replyChanged) return item;
  return {
    ...item,
    ...(blocksChanged ? { blocks } : {}),
    ...(replyChanged ? { replyTo: { ...item.replyTo!, text: replyText } } : {}),
  };
}

function mapKept<T>(
  list: readonly T[],
  before: readonly T[] | undefined,
  scrub: (entry: T) => T,
): T[] {
  if (list === before) return list as T[];
  const kept = before && before.length > 0 ? new Set(before) : null;
  let changed = false;
  const out = list.map((entry) => {
    if (kept?.has(entry)) return entry;
    const next = scrub(entry);
    if (next !== entry) changed = true;
    return next;
  });
  return changed ? out : (list as T[]);
}

/**
 * `transcript` with each of `held` shown as `HELD_MARK` in its messages, reply quotes,
 * inter-session messages and runs' replies, so a bot that repeats a token this device holds never
 * shows it, nor does Copy (#1955). Lists and entries `before` holds are so already and stay as
 * they are, so a streamed word scrubs one run.
 */
export function withoutHeld(
  transcript: Transcript,
  held: readonly string[],
  before?: Transcript,
): Transcript {
  if (transcript === before || held.length === 0) return transcript;
  const items = mapKept(transcript.items, before?.items, (item) => itemWithoutHeld(item, held));
  const runs = mapKept(transcript.runs, before?.runs, (run) => {
    const text = scrubHeld(run.text, held, HELD_MARK);
    return text === run.text ? run : { ...run, text };
  });
  const interSession = mapKept(transcript.interSession, before?.interSession, (message) => {
    const text = scrubHeld(message.text, held, HELD_MARK);
    return text === message.text ? message : { ...message, text };
  });
  let live = transcript.live;
  if (live && live !== before?.live) {
    const text = scrubHeld(live.text, held, HELD_MARK);
    if (text !== live.text) live = { ...live, text };
  }
  if (
    items === transcript.items &&
    runs === transcript.runs &&
    interSession === transcript.interSession &&
    live === transcript.live
  )
    return transcript;
  return { ...transcript, items, runs, interSession, live };
}
