// A task's conversation as the engine's `task.snapshot` carries it, folded by the engine client as
// the app folds it (`fromSnapshot`, `transcriptOf`). No engine runs and no socket opens.
import type { Transcript } from "@clawtrate/core";
import { fromSnapshot, transcriptOf } from "@clawtrate/engine-client/fold";
import type { Message, TaskFile, Turn, WorkItem } from "@clawtrate/engine/wire";

/** A person's message and the bot's turn that answered it. */
export interface Exchange {
  /** The person's words, and when they were sent. */
  ask: string;
  at: number;
  /** The turn's id. */
  turn: string;
  /** What the turn did before it replied, each a finished work item. */
  work?: Pick<WorkItem, "id" | "kind" | "title" | "changes">[];
  /** The bot's words ("" for none), and when its turn ended. */
  reply: string;
  repliedAt: number;
  /** What the turn handed over: the first with the reply, as its caption; each other its own message. */
  files?: TaskFile[];
}

const message = (
  fields: Pick<
    Message,
    "id" | "taskId" | "role" | "text" | "status" | "turnId" | "createdAt" | "ordinal"
  >,
  file: TaskFile | null = null,
  callsBefore?: number,
): Message => ({
  ...fields,
  fromBot: null,
  file,
  files: [],
  links: [],
  checkInId: null,
  line: null,
  reactions: [],
  commandId: null,
  ...(callsBefore === undefined ? {} : { callsBefore }),
});

/** The task `taskId` of `botId`, its exchanges in order, as its transcript reads when opened at `now`. */
export function engineTranscript(
  taskId: string,
  botId: string,
  exchanges: readonly Exchange[],
  now: number,
): Transcript {
  const messages: Message[] = [];
  const turns: Turn[] = [];
  const items: WorkItem[] = [];
  for (const { ask, at, turn, work = [], reply, repliedAt, files = [] } of exchanges) {
    const asked = `${turn}-ask`;
    messages.push(
      message({
        id: asked,
        taskId,
        role: "person",
        text: ask,
        status: "sent",
        turnId: null,
        createdAt: at,
        ordinal: messages.length + 1,
      }),
    );
    turns.push({
      id: turn,
      taskId,
      messageId: asked,
      status: "finished",
      canSteer: false,
      stopRequested: false,
      createdAt: at,
      startedAt: at,
      endedAt: repliedAt,
      failureKind: null,
      failureMessage: null,
      resetsAt: null,
      stopReason: null,
      handed: true,
    });
    for (const each of work)
      items.push({
        ...each,
        turnId: turn,
        taskId,
        status: "completed",
        detail: null,
        ordinal: items.length + 1,
      });
    const said = (n: number, text: string, file: TaskFile | null) =>
      messages.push(
        message(
          {
            id: n === 0 ? `${turn}-reply` : `${turn}-file-${n}`,
            taskId,
            role: "bot",
            text,
            status: "whole",
            turnId: turn,
            createdAt: repliedAt,
            ordinal: messages.length + 1,
          },
          file,
          work.length,
        ),
      );
    said(0, reply, files[0] ?? null);
    files.slice(1).forEach((file, n) => said(n + 1, "", file));
  }
  const last = exchanges.at(-1);
  const record = fromSnapshot({
    t: "task.snapshot",
    taskId,
    sequence: messages.length,
    task: {
      id: taskId,
      botId,
      title: "",
      status: "done",
      waitingFor: null,
      agentSessionId: null,
      agentSubscription: null,
      titleSource: null,
      pinned: false,
      unread: false,
      archivedAt: null,
      startedBy: null,
      isMain: false,
      model: null,
      effort: null,
      fast: null,
      fastUnavailable: false,
      createdAt: exchanges[0]?.at ?? now,
      updatedAt: last?.repliedAt ?? now,
      lastSequence: messages.length,
    },
    messages,
    turns,
    items,
    requests: [],
    earlier: false,
  });
  return transcriptOf(taskId, record, now);
}
