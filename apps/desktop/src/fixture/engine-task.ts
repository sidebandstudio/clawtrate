// A task as this Mac's engine sends it, its snapshot frame and the reply streaming in it, folded
// into the transcript as the engine client folds them (`@clawtrate/engine-client/fold`). Each row
// gives only what its scene needs; the rest is what the engine writes for a person's task. No
// engine runs and no socket opens.
import type { Bot, Transcript } from "@clawtrate/core";
import type {
  AgentRequest,
  LivePiece,
  Message,
  Task,
  Turn,
  WorkItem,
} from "@clawtrate/engine/wire";
import { applyLive, fromSnapshot, transcriptOf } from "@clawtrate/engine-client/fold";

type Row<T, K extends keyof T> = Pick<T, K> & Partial<Omit<T, "taskId">>;

export const message = (
  row: Row<Message, "id" | "role" | "text" | "createdAt" | "ordinal">,
): Omit<Message, "taskId"> => ({
  status: row.role === "bot" ? "whole" : "sent",
  turnId: null,
  fromBot: null,
  file: null,
  files: [],
  links: [],
  checkInId: null,
  line: null,
  reactions: [],
  commandId: null,
  ...row,
});

export const turn = (row: Row<Turn, "id" | "messageId" | "createdAt">): Omit<Turn, "taskId"> => ({
  status: "running",
  canSteer: true,
  stopRequested: false,
  startedAt: row.createdAt,
  endedAt: null,
  failureKind: null,
  failureMessage: null,
  resetsAt: null,
  stopReason: null,
  handed: true,
  ...row,
});

export const item = (
  row: Row<WorkItem, "id" | "turnId" | "kind" | "title" | "ordinal">,
): Omit<WorkItem, "taskId"> => ({ status: "completed", detail: null, ...row });

export const request = (
  row: Row<AgentRequest, "id" | "turnId" | "kind" | "prompt" | "options" | "createdAt">,
): Omit<AgentRequest, "taskId"> => ({ status: "open", answer: null, ...row });

export type TaskRows = {
  messages?: Omit<Message, "taskId">[];
  turns?: Omit<Turn, "taskId">[];
  items?: Omit<WorkItem, "taskId">[];
  requests?: Omit<AgentRequest, "taskId">[];
  /** The bot's reply streaming in a turn: its message, and its text so far. */
  live?: Omit<LivePiece, "taskId">;
};

/**
 * The transcript of task `key` of bot `botId`, as the engine client draws it from the task's
 * snapshot at `at`. `turnLimitMinutes` is the engine's turn limit; `bots` name the bots its
 * messages came from or went to.
 */
export function folded(
  key: string,
  botId: string,
  rows: TaskRows,
  at: number,
  { bots = [], turnLimitMinutes }: { bots?: readonly Bot[]; turnLimitMinutes?: number } = {},
): Transcript {
  const ofTask = <T>(row: T) => ({ ...row, taskId: key });
  const turns = (rows.turns ?? []).map(ofTask);
  const task: Task = {
    id: key,
    botId,
    title: "",
    status: turns.some((each) => each.status === "running") ? "running" : "idle",
    waitingFor: null,
    agentSessionId: null,
    agentSubscription: null,
    titleSource: "first-message",
    pinned: false,
    unread: false,
    archivedAt: null,
    startedBy: null,
    isMain: false,
    model: null,
    effort: null,
    fast: null,
    fastUnavailable: false,
    createdAt: at,
    updatedAt: at,
    lastSequence: 1,
  };
  const snapshot = fromSnapshot({
    t: "task.snapshot",
    taskId: key,
    sequence: 1,
    task,
    messages: (rows.messages ?? []).map(ofTask),
    turns,
    items: (rows.items ?? []).map(ofTask),
    requests: (rows.requests ?? []).map(ofTask),
    earlier: false,
  });
  const record = rows.live ? applyLive(snapshot, ofTask(rows.live)) : snapshot;
  return transcriptOf(key, record, at, turnLimitMinutes, bots);
}
