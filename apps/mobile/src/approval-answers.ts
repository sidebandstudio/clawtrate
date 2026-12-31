// "Allow" and "Don't allow" on an approval's notification (#3754), answered while the app stays in
// the background: the task is held open as a chat holds it, and the approval answered with the
// bridge command its card sends, on this phone's own engine session. An approval that isn't this
// phone's to answer, on another engine or without the scope to approve, is left alone. One that
// can't be answered is said in words, for a note that opens the task.
//
// Only a command or a file change is answered here, as the engine records the request now, whatever
// the payload names: an engine before #3798 still names a connector call's approval, and a Codex
// connector tool's name carries no `mcp__`. Something that can go out as the person is approved
// only on its card, where the whole call shows.

import type { BridgeCommand, ClawtrateState, Store } from "@clawtrate/core";
import { chosen, OutcomeUnknownError, type EngineClient } from "@clawtrate/engine-client";
import type { NoticeAnswer } from "./host/push.ts";

/** How long the engine has to say the approval is still waiting before the phone gives up. */
export const ANSWER_WAIT_MS = 20_000;

export const NOT_ANSWERED = {
  gone: "Couldn't answer: that approval was already answered or is no longer waiting.",
  waiting: "Couldn't answer: that approval is still waiting. Open the task to answer it.",
  unreachable: "Couldn't reach the computer to answer that approval. Open the task to answer it.",
  unsure:
    "Couldn't confirm that your answer to that approval reached the computer. Open the task to check.",
  card: "This approval is answered only in the app. Open the task to review the whole call.",
} as const;

/** What of a runtime on the engine answering takes (`runtime.ts`). */
export type Answering = {
  client: { store: Pick<Store<ClawtrateState>, "get" | "subscribe"> };
  work: Pick<EngineClient, "record">;
  send: (command: BridgeCommand) => Promise<unknown>;
};

/** Answers the approval; the words of a note when it couldn't, else null. */
export async function answerApproval(
  machine: Answering,
  notice: NoticeAnswer,
  wait = ANSWER_WAIT_MS,
): Promise<string | null> {
  const { send, work, client } = machine;
  const key = notice.taskId;
  const failed = () =>
    client.store.get().connection.status === "connected"
      ? NOT_ANSWERED.gone
      : NOT_ANSWERED.unreachable;
  const requestNow = () =>
    work
      .record(key)
      ?.requests.find((each) => each.turnId === notice.turnId && each.id === notice.requestId);
  /** After the connection went silent under the answer: whether the engine has it. */
  const confirmed = () =>
    new Promise<string | null>((resolve) => {
      const done = (words: string | null) => {
        clearTimeout(timer);
        stop();
        resolve(words);
      };
      const look = () => {
        const request = requestNow();
        // Still open may be what the phone knew before. Another answer may have come first.
        if (!request || request.status === "open") return;
        done(chosen(request) === notice.decision ? null : NOT_ANSWERED.gone);
      };
      const timer = setTimeout(() => done(NOT_ANSWERED.unsure), wait);
      const stop = client.store.subscribe(look);
      look();
    });
  try {
    // Nobody reads the chat here: its unread mark stays.
    await send({ type: "openSession", key, preview: true });
  } catch {
    return failed();
  }
  try {
    const found = await new Promise<"open" | "gone" | "card" | "not-ours" | "late">((resolve) => {
      const done = (end: "open" | "gone" | "card" | "not-ours" | "late") => {
        clearTimeout(timer);
        stop();
        resolve(end);
      };
      const look = () => {
        const { connection } = client.store.get();
        if (connection.status !== "connected") return;
        if (connection.gatewayId !== notice.engineId || !connection.canApprove)
          return done("not-ours");
        if (work.record(key) === undefined) return;
        const request = requestNow();
        if (request?.status !== "open") return done("gone");
        if (request.text && notice.decision === "allow-once") return done("card");
        const kind = request.action?.kind;
        done(kind === "command" || kind === "file_change" ? "open" : "card");
      };
      const timer = setTimeout(() => done("late"), wait);
      const stop = client.store.subscribe(look);
      look();
    });
    if (found === "not-ours") return null;
    if (found === "gone") return NOT_ANSWERED.gone;
    if (found === "card") return NOT_ANSWERED.card;
    if (found === "late") return NOT_ANSWERED.unreachable;
    await send({
      type: "resolveApproval",
      key,
      // The card's own id for its request (engine-client's `cardId`).
      approvalId: `${notice.turnId}:${notice.requestId}`,
      decision: notice.decision,
      expiresInDays: null,
      shownDigest: null,
    });
    return null;
  } catch (error) {
    if (error instanceof OutcomeUnknownError) return await confirmed();
    const words = failed();
    // The engine can refuse an answer and leave the approval open, as while its app updates.
    return words === NOT_ANSWERED.gone && requestNow()?.status === "open"
      ? NOT_ANSWERED.waiting
      : words;
  } finally {
    void send({ type: "closeSession", key, preview: true }).catch(() => {});
  }
}
