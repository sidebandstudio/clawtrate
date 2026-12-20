// "Allow" and "Don't allow" on an approval's notification (#3754), answered while the app stays in
// the background: the task is held open as a chat holds it, and the approval answered with the
// bridge command its card sends, on this phone's own engine session. An approval that isn't this
// phone's to answer, on another engine or without the scope to approve, is left alone. One that
// can't be answered is said in words, for a note that opens the task.

import type { BridgeCommand, ClawtrateState, Store } from "@clawtrate/core";
import type { EngineClient } from "@clawtrate/engine-client";
import type { NoticeAnswer } from "./host/push.ts";

/** How long the engine has to say the approval is still waiting before the phone gives up. */
export const ANSWER_WAIT_MS = 20_000;

export const NOT_ANSWERED = {
  gone: "Couldn't answer: that approval was already answered or is no longer waiting.",
  unreachable: "Couldn't reach the computer to answer that approval. Open the task to answer it.",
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
  try {
    await send({ type: "openSession", key });
  } catch {
    return failed();
  }
  try {
    const found = await new Promise<"open" | "gone" | "not-ours" | "late">((resolve) => {
      const done = (end: "open" | "gone" | "not-ours" | "late") => {
        clearTimeout(timer);
        stop();
        resolve(end);
      };
      const look = () => {
        const { connection } = client.store.get();
        if (connection.status !== "connected") return;
        if (connection.gatewayId !== notice.engineId || !connection.canApprove)
          return done("not-ours");
        const record = work.record(key);
        if (record === undefined) return;
        const request = record.requests.find(
          (each) => each.turnId === notice.turnId && each.id === notice.requestId,
        );
        done(request?.status === "open" ? "open" : "gone");
      };
      const timer = setTimeout(() => done("late"), wait);
      const stop = client.store.subscribe(look);
      look();
    });
    if (found === "not-ours") return null;
    if (found === "gone") return NOT_ANSWERED.gone;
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
  } catch {
    return failed();
  } finally {
    void send({ type: "closeSession", key }).catch(() => {});
  }
}
