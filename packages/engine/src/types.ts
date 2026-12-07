import type { DatabaseSync } from "node:sqlite";
import type { BotRow, BotView } from "./bots/record.ts";

export type Payload = Record<string, unknown>;

/** Something someone asked for. The caller gives the id and the time; the same id is decided once. */
export interface Command {
  id: string;
  kind: string;
  payload: Payload;
  /** Milliseconds since the epoch. */
  at: number;
}

export interface NewEvent {
  kind: string;
  taskId?: string;
  payload: Payload;
}

export interface StoredEvent {
  sequence: number;
  eventId: string;
  commandId: string;
  taskId: string | null;
  kind: string;
  occurredAt: number;
  payload: Payload;
}

export interface NewEffect {
  kind: string;
  taskId?: string;
  payload: Payload;
  /** Set for work that runs inside the agent process, so it cannot outlive that process. */
  diesWithAgent?: boolean;
}

export type EffectStatus = "pending" | "running" | "succeeded" | "failed" | "cancelled";

export interface Effect {
  effectId: string;
  commandId: string;
  taskId: string | null;
  kind: string;
  payload: Payload;
  status: EffectStatus;
  attemptCount: number;
  availableAt: number;
  diesWithAgent: boolean;
  lastError: string | null;
}

export interface Receipt {
  commandId: string;
  kind: string;
  acceptedAt: number;
  resultSequence: number;
  status: "accepted" | "refused";
  error: string | null;
  /** The ids the command's decider made, in order (a new task's id, a message's); empty when refused. */
  made: string[];
}

export interface Task {
  id: string;
  botId: string;
  title: string;
  status: string;
  createdAt: number;
  updatedAt: number;
  lastSequence: number;
}

export interface Message {
  id: string;
  taskId: string;
  role: string;
  text: string;
  status: string;
  createdAt: number;
  ordinal: number;
}

/** What a decider may read. */
export interface StateView extends BotView {
  task(id: string): Task | undefined;
  messages(taskId: string): Message[];
}

export type Decision =
  /** `made`: ids the decider chose itself, given back with those `newId` made. */
  { events: NewEvent[]; effects: NewEffect[]; made?: string[] } | { refused: string };

/** Pure: no I/O, no clock, no ids of its own. The time is the command's and ids come from `newId`. */
export type Decider = (state: StateView, command: Command, newId: () => string) => Decision;

/** Changes the state rows for one event, inside the command's transaction. */
export type Projector = (db: DatabaseSync, event: StoredEvent) => void;

export interface CommitResult {
  /** False when the command id was already decided; the result is the earlier one. */
  committed: boolean;
  receipt: Receipt;
  events: StoredEvent[];
}

export interface Snapshot {
  /** The last event sequence this snapshot reflects. */
  sequence: number;
  task: Task | undefined;
  messages: Message[];
}

/** The small state a client keeps whole: the tasks, newest first, without their messages, and the bots. */
export interface Shell {
  /** The last event sequence this state reflects. */
  sequence: number;
  tasks: Task[];
  bots: BotRow[];
}

export interface FollowCursor {
  taskId: string;
  /** The last sequence the follower has. */
  after: number;
}

export type FollowResult =
  { mode: "events"; events: StoredEvent[] } | { mode: "snapshot"; snapshot: Snapshot };
