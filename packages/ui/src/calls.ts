// A task's calls in its chat: each held call (`Transcript.calls`) is one row at its start, and the
// messages said in it (`TranscriptItem.callId`) fold under that row instead of standing in the
// chat. A message whose call is no longer held (a task keeps its newest calls only) is drawn as
// any message, under no row. Messages typed during a call carry no call and stay where they are.
// What the row says comes from the call's record only, never from the words of a message, except
// a call with no subject yet, which shows its first words as the engine would name it meanwhile.
import {
  isActive,
  type ConnectionState,
  type Run,
  type TaskActivity,
  type TaskCall,
  type TranscriptItem,
} from "@clawtrate/core";
import type { CallPhase } from "./call-session.ts";

/** Where each held call's row goes, and which messages fold under one. */
export type CallFold = {
  /** The messages said in each held call, in the chat's order, by its id. */
  said: ReadonlyMap<string, readonly TranscriptItem[]>;
  /** Each folded message's call, by the message's id. */
  folded: ReadonlyMap<string, string>;
  /** The rows drawn just before a message, by that message's id, oldest first. */
  before: ReadonlyMap<string, readonly TaskCall[]>;
  /** The rows of calls that began after every message shown, oldest first. */
  after: readonly TaskCall[];
};

const NONE: CallFold = { said: new Map(), folded: new Map(), before: new Map(), after: [] };

/**
 * The rows of `calls` among `items`. A call's row sits at its first message shown. A call with no
 * message shown sits before the first message that came after it began; when that would be the
 * first message shown and earlier history isn't read yet (`hasMore`), it waits for that page, as
 * its place is somewhere in it. Cached per transcript, as the chat draws it on every change.
 */
export function foldCalls(transcript: {
  items: readonly TranscriptItem[];
  calls?: readonly TaskCall[] | undefined;
  hasMore: boolean;
}): CallFold {
  const calls = transcript.calls;
  if (!calls?.length) return NONE;
  const cached = folds.get(transcript.items);
  if (cached && cached.calls === calls && cached.hasMore === transcript.hasMore) return cached.fold;
  const byId = new Map(calls.map((call) => [call.id, call]));
  const said = new Map<string, TranscriptItem[]>();
  const folded = new Map<string, string>();
  const before = new Map<string, TaskCall[]>();
  const after: TaskCall[] = [];
  const put = (id: string, call: TaskCall) => {
    const list = before.get(id);
    if (list) list.push(call);
    else before.set(id, [call]);
  };
  for (const item of transcript.items) {
    const callId = item.callId;
    if (callId === undefined || !byId.has(callId)) continue;
    folded.set(item.id, callId);
    const list = said.get(callId);
    if (list) list.push(item);
    else {
      said.set(callId, [item]);
      put(item.id, byId.get(callId)!);
    }
  }
  const items = transcript.items;
  for (const call of calls) {
    if (said.has(call.id)) continue;
    // A later call's first line has a row here, even though its words are folded under it.
    const next = items.findIndex(
      (item) =>
        item.timestamp !== null &&
        item.timestamp > call.startedAt &&
        (!folded.has(item.id) || before.has(item.id)),
    );
    if (next === -1) after.push(call);
    else if (next === 0 && transcript.hasMore) continue;
    else put(items[next]!.id, call);
  }
  // Two rows before one message keep the order their calls began in.
  for (const list of before.values()) list.sort((a, b) => a.startedAt - b.startedAt);
  const fold = { said, folded, before, after };
  folds.set(transcript.items, { calls, hasMore: transcript.hasMore, fold });
  return fold;
}

const folds = new WeakMap<
  readonly TranscriptItem[],
  { calls: readonly TaskCall[]; hasMore: boolean; fold: CallFold }
>();

/** The longest a call's subject is, in characters, as the engine cuts one. */
export const MAX_CALL_SUBJECT_CHARS = 60;

/**
 * What a call is called until its bot names it: the first line of words the person first said in
 * it, cut at a word to `MAX_CALL_SUBJECT_CHARS`, as the engine works it out
 * (`callSubjectFloor` there). Null with no words yet.
 */
export function subjectFloor(said: string | undefined): string | null {
  const line = (said ?? "")
    .split("\n")
    .map((each) => each.trim())
    .find((each) => /[\p{L}\p{N}]/u.test(each));
  if (line === undefined) return null;
  const chars = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(line)].map(
    (each) => each.segment,
  );
  if (chars.length <= MAX_CALL_SUBJECT_CHARS) return line;
  let end = MAX_CALL_SUBJECT_CHARS - 1;
  if (!/^\s+$/u.test(chars[end] ?? "")) {
    let space = end - 1;
    while (space > 0 && !/^\s+$/u.test(chars[space] ?? "")) space--;
    if (space >= MAX_CALL_SUBJECT_CHARS / 2) end = space;
  }
  return `${chars.slice(0, end).join("").trimEnd()}…`;
}

/** The engine counts heardUpTo in the original text, including any leading whitespace. */
function recordedWords(item: TranscriptItem): string {
  return item.blocks.map((block) => (block.kind === "text" ? block.text : "")).join("");
}

export function saidWords(item: TranscriptItem): string {
  return recordedWords(item).trim();
}

/** The call's subject, or its first words while it has none, or null when neither. */
export function callSubject(call: TaskCall, said: readonly TranscriptItem[] = []): string | null {
  if (call.subject) return call.subject;
  const first = said.find((item) => item.role === "user");
  return first ? subjectFloor(saidWords(first)) : null;
}

/** Minutes and seconds: "3:12", or hours too past an hour: "1:02:09". */
export function callTime(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const s = String(seconds % 60).padStart(2, "0");
  if (seconds < 3600) return `${Math.floor(seconds / 60)}:${s}`;
  const m = String(Math.floor(seconds / 60) % 60).padStart(2, "0");
  return `${Math.floor(seconds / 3600)}:${m}:${s}`;
}

/** An ended call's length from its record; null while it is on. */
export const callLength = (call: TaskCall): number | null =>
  call.endedAt === null ? null : Math.max(0, call.endedAt - call.startedAt);

/**
 * A bot reply's words split where the person stopped hearing them (`heardUpTo`): the part heard,
 * and the rest, "" when it was heard whole. A place past the words, or none, is whole.
 */
export function heardSplit(item: TranscriptItem): { heard: string; rest: string } {
  const words = recordedWords(item);
  const upTo = item.heardUpTo;
  if (upTo === undefined || upTo >= words.length) return { heard: words.trim(), rest: "" };
  // Never split inside a pair of UTF-16 units.
  const at = /[\uDC00-\uDFFF]/.test(words[upTo] ?? "") ? upTo - 1 : upTo;
  return { heard: words.slice(0, Math.max(0, at)).trim(), rest: words.slice(Math.max(0, at)) };
}

/** Every word a call's row shows. */
export const CALL_WORDS = {
  you: "You",
  row: (bot: string) => `Call with ${bot}`,
  onCall: (bot: string) => `On a call with ${bot}`,
  good: "Good call",
  bad: "Bad call",
  cutOff: "cut off",
  voice: (voice: string | null) => (voice ? `${voice} voice` : "System voice"),
  audio: "Audio not saved",
  kept: "Transcript kept in this task",
  incomplete: "Incomplete: the call ended mid-sentence",
  dropped: "Call ended: the connection dropped.",
  transcriptOf: (bot: string) => `Transcript of the call with ${bot}`,
  again: "Call again",
  liveTranscript: "Live transcript",
} as const;

/** Every word a call shows while it is on: the composer's Call, the strip, the sheet, the line. */
export const CALL_SCREEN_WORDS = {
  call: "Call",
  callTitle: (bot: string) => `Call ${bot}`,
  onCall: "On call",
  olderEngine: (machine: string) => `Update the engine on ${machine} to call.`,
  otherWindow: "This task is on a call in another window.",
  calling: "Calling…",
  listening: "Listening",
  speaking: "Speaking",
  working: (bot: string) => `${bot} is working`,
  muted: "Muted",
  mutedLine: (bot: string) => `You're muted · ${bot} waits for you`,
  /** Muted while the bot works on its reply or reads it: it still answers. */
  mutedAnswering: (bot: string) => `You're muted · ${bot} can still answer`,
  /** While the microphone is on its way: at the start, after Unmute and after a card. */
  moment: "One moment…",
  turningOn: "Turning the microphone on…",
  hears: (bot: string) => `Mic on · only ${bot} hears you`,
  /** While the bot works or its reply is read aloud. */
  answering: (bot: string) => `Not listening · ${bot} is answering`,
  /** While a question or an approval is open: it is never answered by voice. */
  onCard: "Not listening · answer on the card",
  waiting: "Waiting for you",
  stopReading: "Stop reading",
  strip: (bot: string) => `Call with ${bot}`,
  transcript: "Transcript",
  mute: "Mute",
  unmute: "Unmute",
  hangUp: "Hang up",
  liveTranscript: "Live transcript",
  close: "Close · the call continues",
  sheetFoot: "Live captions can miss words. Audio isn't saved.",
  ended: "Call ended. The microphone is off.",
  failed: (reason: string) => `Call ended. ${reason}`,
} as const;

/**
 * The reply each stopped or failed run left off in, by its id. A call reads aloud only what its bot
 * finished saying. The record keeps such a reply as it keeps any other, so its run says it.
 */
export function cutReplies(transcript: {
  items: readonly TranscriptItem[];
  runs: readonly Pick<Run, "id" | "state">[];
}): ReadonlySet<string> {
  const cut = new Set<string>();
  for (const run of transcript.runs) {
    if (run.state !== "stopped" && run.state !== "failed" && run.state !== "cancelled") continue;
    const last = transcript.items.findLast(
      (item) => item.role === "assistant" && item.runId === run.id,
    );
    if (last?.messageId) cut.add(last.messageId);
  }
  return cut;
}

/**
 * The replies of a run that goes on, by their ids. The engine marks a reply as a note on the way to
 * the answer only once an action follows it, and never after the run. So a call reads them then.
 */
export function unfinishedReplies(transcript: {
  items: readonly TranscriptItem[];
  runs: readonly Pick<Run, "id" | "state">[];
}): ReadonlySet<string> {
  const going = new Set(transcript.runs.filter((run) => isActive(run.state)).map((run) => run.id));
  return new Set(
    transcript.items.flatMap((item) =>
      item.messageId && item.runId && going.has(item.runId) ? [item.messageId] : [],
    ),
  );
}

/** Whether the task's record holds a question or an approval still open, whatever its run's state. */
export const requestOpen = (activity: Pick<TaskActivity, "questions" | "approvals">): boolean =>
  activity.questions.some((each) => each.status === "pending") ||
  activity.approvals.some((each) => each.status === "pending");

/**
 * Whether the bot still answers during a call, for the muted line. A request open in the task's
 * record (`open`) comes first: while a question or an approval is open, the bot waits for the
 * person, whatever its run's state, even stopped, whatever is queued after it, and even while an
 * earlier reply is still read aloud. So does a turn waiting on the person. Only with neither does
 * it answer: while it reads a reply aloud, or while the record has its turn queued or running,
 * whatever started it, something said in the call or something typed. Not while one is stopping.
 * Something said and sent whose turn isn't in the record yet is answering.
 */
export function botAnswering(
  phase: CallPhase,
  runs: readonly Pick<Run, "state">[],
  open = false,
): boolean {
  if (open || runs.some((run) => run.state === "waiting")) return false;
  if (phase === "speaking") return true;
  if (runs.some((run) => run.state === "running" || run.state === "queued")) return true;
  if (runs.some((run) => run.state === "stopping")) return false;
  return phase === "working";
}

/** What Call is here: not shown, or shown and pressable, or shown disabled with why (or no words). */
export type CallOffer =
  | { shown: false }
  | { shown: true; disabled: false }
  | { shown: true; disabled: true; reason: string | null };

/**
 * Whether Call is offered, and why it can't be pressed when it can't. Only on the engine, to a
 * connection that may operate the task: the engine takes every call command on the `operate`
 * scope (`canOperate`). On an engine from before calls it shows disabled with the update it needs;
 * offline, disabled with no words; while the task is on a call this window didn't make (another
 * window's), disabled with that.
 */
export function callOffer(
  connection: Pick<ConnectionState, "engine" | "calls" | "canOperate" | "status"> & {
    computer?: string | null;
  },
  { interactive, elsewhere }: { interactive: boolean; elsewhere: boolean },
): CallOffer {
  if (connection.engine !== true || !interactive) return { shown: false };
  if (connection.status !== "connected") return { shown: true, disabled: true, reason: null };
  if (!connection.canOperate) return { shown: false };
  if (connection.calls !== true)
    return {
      shown: true,
      disabled: true,
      reason: CALL_SCREEN_WORDS.olderEngine(connection.computer || "this computer"),
    };
  if (elsewhere) return { shown: true, disabled: true, reason: CALL_SCREEN_WORDS.otherWindow };
  return { shown: true, disabled: false };
}
