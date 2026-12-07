import type { DatabaseSync } from "node:sqlite";
import type { BotCheckIns, CheckInView } from "./checkins/state.ts";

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
  /** As a person sees it: idle, queued, running, waiting, done, failed or stopped. */
  status: string;
  /** While waiting: what for, a question or an approval. */
  waitingFor: string | null;
  /** The agent's own id of the conversation, so the next turn resumes it. */
  agentSessionId: string | null;
  createdAt: number;
  updatedAt: number;
  lastSequence: number;
}

export interface Message {
  id: string;
  taskId: string;
  /** person, bot or system. */
  role: string;
  text: string;
  /** A person's: sent, or steered (given to the running turn). A bot's: streaming or whole. */
  status: string;
  /** A bot's reply's turn, or the running turn a person's message steered. */
  turnId: string | null;
  /** The check-in that sent it, or whose missed run it tells of. */
  checkInId: string | null;
  createdAt: number;
  ordinal: number;
}

export type TurnStatus = "queued" | "running" | "finished" | "stopped" | "failed";
export type FailureKind =
  "usage-limit" | "not-signed-in" | "process-ended" | "engine-restarted" | "other";

export interface Turn {
  id: string;
  taskId: string;
  /** The message that started it. */
  messageId: string;
  status: TurnStatus;
  canSteer: boolean;
  stopRequested: boolean;
  createdAt: number;
  startedAt: number | null;
  endedAt: number | null;
  failureKind: FailureKind | null;
  failureMessage: string | null;
  /** When a usage limit resets, in milliseconds since the epoch. */
  resetsAt: number | null;
}

export interface WorkItem {
  id: string;
  turnId: string;
  taskId: string;
  kind: string;
  /** running, completed, failed, or interrupted when its turn ended first. */
  status: string;
  title: string;
  detail: unknown;
  ordinal: number;
}

export interface AgentRequest {
  id: string;
  turnId: string;
  taskId: string;
  kind: "question" | "approval";
  prompt: string;
  options: { id: string; label: string }[];
  /** open, answered, skipped, or closed when its turn ended first (an approval; a question stays open). */
  status: string;
  answer: unknown;
  createdAt: number;
}

/** What a decider may read. */
export interface StateView extends CheckInView {
  task(id: string): Task | undefined;
  messages(taskId: string): Message[];
  message(id: string): Message | undefined;
  turn(id: string): Turn | undefined;
  /** The task's running turn, if it has one. */
  runningTurn(taskId: string): Turn | undefined;
  turnOfMessage(messageId: string): Turn | undefined;
  request(turnId: string, id: string): AgentRequest | undefined;
  /** Turns left running, or queued with their start no longer waiting, by a process that ended. */
  unfinishedTurns(): Turn[];
}

export type Decision = { events: NewEvent[]; effects: NewEffect[] } | { refused: string };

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
  turns: Turn[];
  items: WorkItem[];
  requests: AgentRequest[];
}

/** The small state a client keeps whole: for now the tasks, newest first, without their messages. */
export interface Shell {
  /** The last event sequence this state reflects. */
  sequence: number;
  tasks: Task[];
  /** For each bot with a check-in on: how many, and when the next is. */
  checkIns: BotCheckIns[];
}

export interface FollowCursor {
  taskId: string;
  /** The last sequence the follower has. */
  after: number;
}

/** Answers one read kind from the state rows. */
export type Reader = (
  db: DatabaseSync,
  payload: Payload,
) => { value: unknown } | { refused: string };

export type FollowResult =
  { mode: "events"; events: StoredEvent[] } | { mode: "snapshot"; snapshot: Snapshot };
