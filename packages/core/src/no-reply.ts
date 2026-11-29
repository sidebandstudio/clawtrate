// A message the bot took and never answered (#1244). The gateway can end a person's turn with
// no message at all: OpenClaw 2026.11.10 and later take an answer of exactly the silent token
// `NO_REPLY` as the turn's end, and a turn can end on tool calls alone. A steer that joined such a
// run then has nothing under it but the run's line. These say which messages went into a run and
// whether anything came back after the last of them, from history, so every interface draws the
// same thing.

import { handsBack } from "./actions.ts";
import { replyAwaited, type Run } from "./runs.ts";
import type { Transcript, TranscriptItem } from "./types.ts";

/** The line under a message the bot took into a run that finished with nothing after it. */
export function noReplyWords(bot: string): string {
  return `${bot} finished without replying.`;
}

/** A steer's row is stored under the steer's own id (`chat.send`'s idempotency key). */
function rowKey(item: TranscriptItem): string | null {
  const key = item.idempotencyKey;
  if (key === undefined) return null;
  return key.endsWith(":user") ? key.slice(0, -":user".length) : key;
}

/**
 * The person's messages in history that went into `run` after the one it is anchored at, in
 * order: each row of theirs that history places inside the run (`steered`), or that this client
 * saw the gateway take into it (`Run.steers`), which history cannot mark when no row of the run
 * follows. The first row of the person's that is neither ends them. Empty when the run's anchor
 * is not in history.
 */
export function steersInto(run: Run, transcript: Pick<Transcript, "items">): TranscriptItem[] {
  const items = transcript.items;
  const start =
    run.anchorItemId === null ? -1 : items.findIndex((item) => item.id === run.anchorItemId);
  if (start < 0) return [];
  const steers: TranscriptItem[] = [];
  for (const item of items.slice(start + 1)) {
    if (item.role !== "user") continue;
    const key = rowKey(item);
    if (item.steered !== true && !(key !== null && run.steers?.includes(key) === true)) break;
    steers.push(item);
  }
  return steers;
}

/**
 * A history row of the person's that the gateway took into a run as a steer, as far as this
 * client knows: history marks it (`steered`), or a run here holds the gateway's confirmation of it
 * (`Run.steers`) after its outgoing message left the outbox.
 */
export function isSteerRow(item: TranscriptItem, transcript: Pick<Transcript, "runs">): boolean {
  if (item.role !== "user") return false;
  if (item.steered === true) return true;
  const key = rowKey(item);
  return key !== null && transcript.runs.some((run) => run.steers?.includes(key) === true);
}

/** Something the bot gave back in this history item: text, a picture or file, or a call that hands something back. */
function givesBack(item: TranscriptItem): boolean {
  // The gateway's note that a background review saved a skill says nothing to the person.
  if (item.skillNote) return false;
  if ((item.pictures?.length ?? 0) > 0 || (item.files?.length ?? 0) > 0) return true;
  return item.blocks.some(
    (block) =>
      (block.kind === "text" && block.text.trim() !== "") ||
      (block.kind === "tool-call" && handsBack(block.name)),
  );
}

/**
 * The history item of the person's message under which `noReplyWords` stands: the last message
 * sent into `run` (its own, or the last steer that joined it), when the run is known to have
 * completed and nothing the bot gave back follows that message. Null whenever that is not
 * established:
 * - the run is going, failed, was stopped, or its end is only inferred (`outcomeKnown`);
 * - no message of the person's is known to have started it (a routine, a check-in, a hand-off,
 *   or a run drawn under a message only by position), or history does not hold that message;
 * - a message sent into it is still in the outbox, or a live end's rows are not read yet;
 * - it is a steer's own id, which the gateway took into another run;
 * - anything after that message gives back text, a picture or file, a question, a message, a
 *   started task or media (`handsBack`), a card is still pending, or the gateway's history holds a
 *   final reply of the run;
 * - a turn the gateway started itself comes between.
 */
export function unansweredMessage(
  run: Run,
  transcript: Pick<Transcript, "items" | "runs" | "outbox" | "steerAliases" | "interSession">,
): string | null {
  if (run.state !== "completed" || !run.outcomeKnown || run.finishedBeforeStop) return null;
  if (run.endUnread || replyAwaited(run, transcript.items)) return null;
  if (run.pendingCards.length > 0 || run.answeredInHistory) return null;
  if (
    Object.hasOwn(transcript.steerAliases, run.id) ||
    transcript.runs.some((other) => other.steers?.includes(run.id) === true)
  )
    return null;
  if (!run.anchorKeyed || run.anchorItemId === null) return null;
  const items = transcript.items;
  const start = items.findIndex((item) => item.id === run.anchorItemId);
  const anchor = items[start];
  if (
    !anchor ||
    anchor.role !== "user" ||
    anchor.brief ||
    transcript.interSession.some((message) => message.itemId === anchor.id)
  )
    return null;
  if (
    transcript.outbox.some(
      (message) =>
        message.id === run.messageId ||
        (message.mode === "steer" &&
          (message.runId === run.id || transcript.steerAliases[message.id] === run.id)),
    )
  )
    return null;
  const steers = steersInto(run, transcript);
  // With no steer, all the run wrote answers its message.
  if (steers.length === 0 && run.text.trim() !== "") return null;
  const last = steers.at(-1) ?? anchor;
  for (const item of items.slice(items.indexOf(last) + 1)) {
    if (item.role === "user") break;
    if (item.role === "system" || givesBack(item)) return null;
  }
  return last.id;
}
