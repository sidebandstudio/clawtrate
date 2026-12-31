// A message the bot took and never answered (#1244). The gateway can end a person's turn with
// no message at all: OpenClaw 2026.11.10 and later take an answer of exactly the silent token
// `NO_REPLY` as the turn's end, and a turn can end on tool calls alone. A steer that joined such a
// run then has nothing under it but the run's line. These say which messages went into a run and
// whether anything came back after the last of them, from history, so every interface draws the
// same thing.

import { handsBack } from "./actions.ts";
import { compactionItem } from "./mapping.ts";
import { rowAt } from "./row-places.ts";
import type { Run } from "./runs.ts";
import { MAX_STEERS_PER_RUN } from "./state-bounds.ts";
import type { Transcript, TranscriptItem } from "./types.ts";

/** The line under a message the bot took into a run that finished with nothing after it. */
export function noReplyWords(bot: string): string {
  return `${bot} finished without replying.`;
}

/** The line in its place under a run that ended on a no to what it asked to do (`Run.endedOnNo`). */
export function stoppedOnNoWords(bot: string, by: NonNullable<Run["endedOnNo"]>): string {
  const no = by === "you" ? "You didn't allow this" : "This wasn't allowed";
  return `${no}, so ${bot} stopped. Tell ${bot} what to do instead.`;
}

type Scope = Pick<Transcript, "items" | "runs" | "steerAliases" | "queueAliases">;

/** A steer's row is stored under the steer's own id (`chat.send`'s idempotency key). */
function rowKey(item: TranscriptItem): string | null {
  const key = item.idempotencyKey;
  if (key === undefined) return null;
  return key.endsWith(":user") ? key.slice(0, -":user".length) : key;
}

type Names = { ids: ReadonlySet<string>; steers: ReadonlySet<string> };
/** The ids of each version of a chat's runs, and of the steers they took: every run asks both. */
const namesHeld = new WeakMap<Transcript["runs"], Names>();

function namesOf(runs: Transcript["runs"]): Names {
  const held = namesHeld.get(runs);
  if (held) return held;
  const names = {
    ids: new Set(runs.map(({ id }) => id)),
    steers: new Set(runs.flatMap(({ steers }) => steers ?? [])),
  };
  namesHeld.set(runs, names);
  return names;
}

/** A run's id as the task holds it now: through a rename to its send's id (`queueAliases`). */
const canonical = (scope: Scope, id: string) => scope.queueAliases[id] ?? id;

/** One of `run`'s recorded steers (`Run.steers`): by the row's key, or its own id when matched by sequence number. */
function recorded(run: Run, item: TranscriptItem): boolean {
  const key = rowKey(item);
  return (
    (key !== null && run.steers?.includes(key) === true) ||
    (item.messageId !== undefined && run.steers?.includes(item.messageId) === true)
  );
}

/** A row of the person's this client sent into `run` as a steer, by its alias, not yet a run of its own. */
function aliasedTo(run: Run, item: TranscriptItem, scope: Scope): boolean {
  const key = rowKey(item);
  const target = key === null ? undefined : scope.steerAliases[key];
  return target !== undefined && canonical(scope, target) === run.id;
}

/** A row of the person's keyed to another run than `run`: that run's own message. */
function keyedElsewhere(run: Run, item: TranscriptItem, scope: Scope): boolean {
  const key = rowKey(item);
  if (key === null) return false;
  const named = canonical(scope, key);
  return named !== run.id && namesOf(scope.runs).ids.has(named);
}

/**
 * A system item that starts a turn of its own: a turn the gateway started itself, or a reset. A
 * compaction can stand inside a run, so it ends nothing.
 */
const startsTurn = (item: TranscriptItem) => item.role === "system" && !compactionItem(item);

/**
 * On the engine, the person's answer to a question of the run it stands in: the run took it as the
 * answer, as it takes a steer. One that started a run of its own, after its question's turn ended,
 * is that run's message.
 */
const answersInRun = (item: TranscriptItem, scope: Scope) =>
  item.answers !== undefined && !scope.runs.some((other) => other.anchorItemId === item.id);

/**
 * A run's place in history: the index of its message, the person's messages that went into it
 * after that one (its steers), and where its rows end (the next turn's first item, or the end).
 * A row of the person's is one of its steers when this client recorded it (`Run.steers`), sent it
 * into the run (its alias), it is an answer the run took (`answersInRun`), or history places it
 * inside the run (`steered`) and it is no other run's own message. A row the record lost because
 * it keeps only the newest steers is one too, when a recorded steer follows it. Any other row of the person's, a row keyed to another run, or a
 * system item that starts a turn ends the run's rows. Null when history does not hold its message.
 */
function spanOf(
  run: Run,
  scope: Scope,
): { start: number; steers: TranscriptItem[]; end: number; endsTurn: boolean } | null {
  const items = scope.items;
  const start = rowAt(items, run.anchorItemId);
  if (start < 0) return null;
  const full = (run.steers?.length ?? 0) >= MAX_STEERS_PER_RUN;
  // Whether a recorded steer stands later in the run's rows, before anything that ends them.
  const recordedLater = (from: number) => {
    for (const item of items.slice(from + 1)) {
      if (startsTurn(item)) return false;
      if (item.role !== "user") continue;
      if (recorded(run, item)) return true;
      if (keyedElsewhere(run, item, scope)) return false;
    }
    return false;
  };
  const steers: TranscriptItem[] = [];
  for (let i = start + 1; i < items.length; i++) {
    const item = items[i]!;
    if (startsTurn(item)) return { start, steers, end: i, endsTurn: true };
    if (item.role !== "user") continue;
    const ours =
      recorded(run, item) ||
      aliasedTo(run, item, scope) ||
      answersInRun(item, scope) ||
      (!keyedElsewhere(run, item, scope) && (item.steered === true || (full && recordedLater(i))));
    if (!ours) return { start, steers, end: i, endsTurn: false };
    steers.push(item);
  }
  return { start, steers, end: items.length, endsTurn: false };
}

/**
 * The person's messages in history that went into `run` after the one it is anchored at, in
 * order (`spanOf`). Empty when the run's anchor is not in history.
 */
export function steersInto(run: Run, transcript: Scope): TranscriptItem[] {
  return spanOf(run, transcript)?.steers ?? [];
}

/**
 * A history row of the person's that the gateway took into a run as a steer, as far as this
 * client knows: history marks it (`steered`), or a run here holds the gateway's confirmation of it
 * (`Run.steers`) after its outgoing message left the outbox.
 */
export function isSteerRow(item: TranscriptItem, transcript: Pick<Transcript, "runs">): boolean {
  if (item.role !== "user") return false;
  if (item.steered === true) return true;
  return transcript.runs.some((run) => recorded(run, item));
}

/** Something the bot gave back in this history item: text, a picture or file, or a call that hands something back. */
function givesBack(item: TranscriptItem): boolean {
  // The gateway's note that a background review saved a skill says nothing to the person.
  if (item.skillNote) return false;
  if ((item.pictures?.length ?? 0) > 0 || (item.files?.length ?? 0) > 0) return true;
  return item.blocks.some(
    (block) =>
      (block.kind === "text" && block.text.trim() !== "") ||
      (block.kind === "tool-call" && handsBack(block.name, block.argumentsText)),
  );
}

/** Whether a row of the run's in history holds the text the run holds (it was streamed and written). */
function textHeld(text: string, items: readonly TranscriptItem[]): boolean {
  const said = text.trim();
  return items.some(
    (item) =>
      item.role === "assistant" &&
      item.blocks.some((block) => {
        const row = block.kind === "text" ? block.text.trim() : "";
        return row !== "" && (said.includes(row) || row.includes(said));
      }),
  );
}

type Rounds = { of: ReadonlyMap<string, string>; from: Transcript["interSession"] };
/** The rounds of each version of a chat's runs: every run of it is asked about, one after another. */
const roundsHeld = new WeakMap<Transcript["runs"], Rounds>();

/** Each run's round, by the run that began it: runs stand in the order they were asked for. */
function roundsOf({ runs, interSession }: Pick<Transcript, "runs" | "interSession">) {
  const held = roundsHeld.get(runs);
  if (held?.from === interSession) return held.of;
  const askedBy = new Map(
    runs.flatMap(({ id, steps }) =>
      steps.flatMap(({ messaged }) => (messaged?.taskId ? [[messaged.taskId, id] as const] : [])),
    ),
  );
  const cameFrom = new Map(interSession.map((each) => [each.itemId, each.sourceSessionKey]));
  const rounds = new Map<string, string>();
  for (const { id, anchorItemId, state } of runs) {
    if (state === "cancelled") continue;
    const asker = askedBy.get(cameFrom.get(anchorItemId ?? "") ?? "");
    rounds.set(id, (asker !== undefined && rounds.get(asker)) || id);
  }
  roundsHeld.set(runs, { of: rounds, from: interSession });
  return rounds;
}

/**
 * Whether `run`, which another bot's answer started, is not the end of its round: the run that
 * asked that bot, and every run an answer to one of the round's requests started. It isn't while a
 * later run of the round is here, or something the round asked for is still out (`messaged.going`).
 * False where that can't be known, and the line then stays: the run that asked is no longer in the
 * transcript, or the task list doesn't hold the task that was asked, which may be over.
 */
function roundGoesOn(run: Run, transcript: Pick<Transcript, "runs" | "interSession">): boolean {
  const { runs, interSession } = transcript;
  // Most runs were started by nobody's answer, and a long chat has hundreds.
  if (!interSession.some((each) => each.itemId === run.anchorItemId)) return false;
  const rounds = roundsOf(transcript);
  const began = rounds.get(run.id);
  if (began === undefined || began === run.id) return false;
  const round = runs.filter(({ id }) => rounds.get(id) === began);
  return (
    round.at(-1)!.id !== run.id ||
    round.some(({ steps }) => steps.some(({ messaged }) => messaged?.going === true))
  );
}

/**
 * The history item of the person's message under which `noReplyWords` stands: the last message
 * sent into `run` (its own, or the last steer that joined it), when the run is known to have
 * completed and nothing the bot gave back follows that message. Null whenever that is not
 * established:
 * - the run is going, failed, was stopped, or its end is only inferred (`outcomeKnown`);
 * - no read asked after its end held every row of it (`endReadWhole`), or a live end's rows are
 *   not read yet;
 * - no message is known to have started it (a brief, the gateway's message from another session,
 *   or a run drawn under a message only by position), or history does not hold that message; on
 *   the engine, a routine's message or another bot's started it as the person's does;
 * - its message was brought over from another app, which didn't keep how the run ended;
 * - a message sent into it is still in the outbox, or the last steer it recorded is not where
 *   history can place it;
 * - it is a steer's own id, which the gateway took into another run;
 * - anything after that message gives back text, a picture or file, a question, a message, a
 *   started task or helper, or media (`handsBack`), or a card is still pending, or the engine
 *   recorded the run giving back a started task or a question after it (`gaveBack`);
 * - with no steer, the run holds text, or history holds a final reply of it; with steers, the run
 *   holds text no row of it holds;
 * - its rows end where a turn the gateway started itself begins;
 * - another bot's answer started it, with no steer, and its round goes on (`roundGoesOn`, #4854).
 */
export function unansweredMessage(
  run: Run,
  transcript: Pick<
    Transcript,
    "items" | "runs" | "outbox" | "steerAliases" | "queueAliases" | "interSession"
  >,
): string | null {
  if (run.state !== "completed" || !run.outcomeKnown || run.finishedBeforeStop) return null;
  if (!run.endReadWhole || run.endUnread) return null;
  if (run.pendingCards.length > 0 || run.gaveBack) return null;
  if (Object.hasOwn(transcript.steerAliases, run.id) || namesOf(transcript.runs).steers.has(run.id))
    return null;
  if (!run.anchorKeyed || run.anchorItemId === null) return null;
  const items = transcript.items;
  const anchor = items[rowAt(items, run.anchorItemId)];
  if (
    !anchor ||
    anchor.role !== "user" ||
    anchor.brief ||
    anchor.broughtOver ||
    // On the engine, a routine's message or another bot's starts a run as the person's does.
    (anchor.sender === undefined &&
      transcript.interSession.some((message) => message.itemId === anchor.id))
  )
    return null;
  if (
    transcript.outbox.some(
      (message) =>
        message.id === run.messageId ||
        (message.mode === "steer" &&
          (message.runId === run.id ||
            canonical(transcript, transcript.steerAliases[message.id] ?? "") === run.id)),
    )
  )
    return null;
  const span = spanOf(run, transcript);
  if (!span || span.endsTurn) return null;
  const { steers } = span;
  // The newest steer the gateway confirmed must stand among them, or where it went is not known.
  const newest = run.steers?.at(-1);
  if (
    newest !== undefined &&
    !steers.some((item) => rowKey(item) === newest || item.messageId === newest)
  )
    return null;
  const said = run.text.trim();
  if (steers.length === 0) {
    // With no steer, all the run wrote answers its message.
    if (said !== "" || run.answeredInHistory) return null;
  } else if (said !== "" && !textHeld(said, items.slice(span.start + 1, span.end))) {
    // Text the run holds that no row of it holds yet may be the answer to the steer.
    return null;
  }
  const last = steers.at(-1) ?? anchor;
  for (const item of items.slice(items.indexOf(last, span.start) + 1, span.end)) {
    if (item.role === "system") continue;
    if (givesBack(item)) return null;
  }
  if (steers.length === 0 && roundGoesOn(run, transcript)) return null;
  return last.id;
}
