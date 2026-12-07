// What the client holds of one followed task: the engine's rows as its snapshot and events leave
// them (`events.ts`). Pure: a change makes new arrays and new rows only where something changed.
import type {
  AgentRequest,
  LivePiece,
  Message,
  ServerFrame,
  StoredEvent,
  Task,
  Turn,
  WorkItem,
} from "@clawtrate/engine/wire";
import { PROJECT } from "./events.ts";

export interface TaskRecord {
  /** The last event sequence this record reflects. */
  sequence: number;
  /** Null when the engine has no such task. */
  task: Task | null;
  /** In their order. */
  messages: readonly Message[];
  turns: readonly Turn[];
  items: readonly WorkItem[];
  requests: readonly AgentRequest[];
  /** Older messages were left out of the snapshot. */
  earlier: boolean;
  /** A reply's text while it streams, by message id, until the stored message is whole. */
  live: Readonly<Record<string, LivePiece>>;
}

type Snapshot = Extract<ServerFrame, { t: "task.snapshot" }>;

/** A record from a snapshot; what streamed of a message that is still not whole is kept. */
export function fromSnapshot(frame: Snapshot, held?: TaskRecord): TaskRecord {
  const { sequence, task, messages, turns, items, requests, earlier } = frame;
  const live = held?.live ?? {};
  return settleLive({ sequence, task, messages, turns, items, requests, earlier, live });
}

/** Events at or before the record's sequence are already in it: nothing is applied twice. */
export function applyEvents(record: TaskRecord, events: readonly StoredEvent[]): TaskRecord {
  let next = record;
  for (const event of events) {
    if (event.sequence <= next.sequence) continue;
    next = { ...(PROJECT[event.kind]?.(next, event) ?? next), sequence: event.sequence };
  }
  return next === record ? record : settleLive(next);
}

/** A streaming reply's text so far; dropped for a message already stored whole. */
export function applyLive(record: TaskRecord, piece: LivePiece): TaskRecord {
  const stored = record.messages.find((message) => message.id === piece.messageId);
  if (stored?.status === "whole" || record.live[piece.messageId]?.text === piece.text) {
    return record;
  }
  return { ...record, live: { ...record.live, [piece.messageId]: piece } };
}

function settleLive(record: TaskRecord): TaskRecord {
  const whole = Object.keys(record.live).filter((id) =>
    record.messages.some((message) => message.id === id && message.status === "whole"),
  );
  if (whole.length === 0) return record;
  const live = { ...record.live };
  for (const id of whole) delete live[id];
  return { ...record, live };
}
