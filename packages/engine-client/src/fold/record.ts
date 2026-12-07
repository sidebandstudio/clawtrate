// What the client holds of one followed task: the engine's rows as its snapshot and events leave
// them, folded here the way the engine's own projectors write them. Pure: a change makes new arrays
// and new rows only where something changed.
import type {
  AgentRequest,
  LivePiece,
  Message,
  Payload,
  ServerFrame,
  StoredEvent,
  Task,
  Turn,
  WorkItem,
} from "@clawtrate/engine/wire";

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
  /** A reply's text while it streams, by message id, until the stored message is whole. */
  live: Readonly<Record<string, LivePiece>>;
}

type Snapshot = Extract<ServerFrame, { t: "task.snapshot" }>;

/** A record from a snapshot; what streamed of a message that is still not whole is kept. */
export function fromSnapshot(frame: Snapshot, held?: TaskRecord): TaskRecord {
  const { sequence, task, messages, turns, items, requests } = frame;
  return settleLive({ sequence, task, messages, turns, items, requests, live: held?.live ?? {} });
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

type Projector = (record: TaskRecord, event: StoredEvent) => TaskRecord;

const text = (payload: Payload, key: string): string => String(payload[key] ?? "");
const orNull = <T>(value: unknown): T | null => (value === undefined ? null : (value as T));

/** `list` with each row `match` takes changed; the same list when none changed. */
function change<T>(list: readonly T[], match: (row: T) => boolean, edit: (row: T) => T) {
  let changed = false;
  const next = list.map((row) => {
    if (!match(row)) return row;
    const edited = edit(row);
    changed ||= edited !== row;
    return edited;
  });
  return changed ? next : list;
}

const byOrdinal = (a: Message, b: Message) => a.ordinal - b.ordinal;

function queuedTurn(event: StoredEvent, id: string, messageId: string): Turn {
  return {
    id,
    taskId: event.taskId ?? "",
    messageId,
    status: "queued",
    canSteer: false,
    stopRequested: false,
    createdAt: event.occurredAt,
    startedAt: null,
    endedAt: null,
    failureKind: null,
    failureMessage: null,
    resetsAt: null,
  };
}

/** A turn for the message; a message that could not steer the turn it was sent to has its own. */
function queue(record: TaskRecord, event: StoredEvent, turnId: string, messageId: string) {
  const messages = change(
    record.messages,
    (message) => message.id === messageId && message.status === "steered",
    (message) => ({ ...message, status: "sent", turnId: null }),
  );
  return { ...record, messages, turns: [...record.turns, queuedTurn(event, turnId, messageId)] };
}

const editTurn = (record: TaskRecord, id: string, edit: (turn: Turn) => Turn): TaskRecord => ({
  ...record,
  turns: change(record.turns, (turn) => turn.id === id, edit),
});

const editRequest = (
  record: TaskRecord,
  payload: Payload,
  edit: (request: AgentRequest) => AgentRequest,
): TaskRecord => ({
  ...record,
  requests: change(
    record.requests,
    (request) =>
      request.turnId === text(payload, "turnId") && request.id === text(payload, "requestId"),
    edit,
  ),
});

const PROJECT: Record<string, Projector> = {
  "message.sent"(record, event) {
    const { payload } = event;
    const message: Message = {
      id: text(payload, "messageId"),
      taskId: event.taskId ?? "",
      role: text(payload, "role"),
      text: text(payload, "text"),
      status: typeof payload.status === "string" ? payload.status : "sent",
      turnId: typeof payload.turnId === "string" ? payload.turnId : null,
      createdAt: event.occurredAt,
      ordinal: Number(payload.ordinal),
    };
    const next = { ...record, messages: [...record.messages, message].sort(byOrdinal) };
    const { startsTurn } = payload;
    return typeof startsTurn === "string" ? queue(next, event, startsTurn, message.id) : next;
  },
  "turn.queued": (record, event) =>
    queue(record, event, text(event.payload, "turnId"), text(event.payload, "messageId")),
  "turn.began": (record, event) =>
    editTurn(record, text(event.payload, "turnId"), (turn) => ({
      ...turn,
      status: "running",
      startedAt: event.occurredAt,
      canSteer: event.payload.canSteer === true,
    })),
  "turn.stopping": (record, event) =>
    editTurn(record, text(event.payload, "turnId"), (turn) => ({ ...turn, stopRequested: true })),
  "turn.ended"(record, event) {
    const { payload } = event;
    const turnId = text(payload, "turnId");
    const ended = editTurn(record, turnId, (turn) => ({
      ...turn,
      status: payload.status as Turn["status"],
      endedAt: event.occurredAt,
      failureKind: orNull(payload.failureKind),
      failureMessage: orNull(payload.failureMessage),
      resetsAt: orNull(payload.resetsAt),
    }));
    // Whatever the turn left open ends with it, but a question: it never expires.
    return {
      ...ended,
      items: change(
        ended.items,
        (item) => item.turnId === turnId && item.status === "running",
        (item) => ({ ...item, status: "interrupted" }),
      ),
      requests: change(
        ended.requests,
        (request) =>
          request.turnId === turnId && request.status === "open" && request.kind === "approval",
        (request) => ({ ...request, status: "closed" }),
      ),
      messages: change(
        ended.messages,
        (message) =>
          message.turnId === turnId && message.role === "bot" && message.status === "streaming",
        (message) => ({ ...message, status: "whole" }),
      ),
    };
  },
  "turn.cancelled"(record, event) {
    const turnId = text(event.payload, "turnId");
    const messageId = text(event.payload, "messageId");
    return {
      ...record,
      turns: record.turns.filter((turn) => turn.id !== turnId),
      messages: record.messages.filter((message) => message.id !== messageId),
    };
  },
  "bot.message"(record, event) {
    const { payload } = event;
    const id = text(payload, "messageId");
    const known = record.messages.find((message) => message.id === id);
    if (known?.status === "whole") return record;
    const message: Message = {
      id,
      taskId: event.taskId ?? "",
      role: "bot",
      text: text(payload, "text"),
      status: text(payload, "status"),
      turnId: text(payload, "turnId"),
      createdAt: known?.createdAt ?? event.occurredAt,
      ordinal: known?.ordinal ?? Number(payload.ordinal),
    };
    const others = record.messages.filter((each) => each.id !== id);
    return { ...record, messages: [...others, message].sort(byOrdinal) };
  },
  "item.changed"(record, event) {
    const { payload } = event;
    const turnId = text(payload, "turnId");
    const id = text(payload, "itemId");
    const fields = {
      kind: text(payload, "kind"),
      status: text(payload, "status"),
      title: text(payload, "title"),
      detail: payload.detail ?? null,
    };
    const known = record.items.find((item) => item.turnId === turnId && item.id === id);
    if (known !== undefined) {
      const items = change(
        record.items,
        (item) => item === known,
        (item) => ({ ...item, ...fields }),
      );
      return { ...record, items };
    }
    const last = Math.max(
      0,
      ...record.items.filter((i) => i.turnId === turnId).map((i) => i.ordinal),
    );
    const item: WorkItem = { id, turnId, taskId: event.taskId ?? "", ...fields, ordinal: last + 1 };
    return { ...record, items: [...record.items, item] };
  },
  "request.changed"(record, event) {
    const { payload } = event;
    const turnId = text(payload, "turnId");
    const id = text(payload, "requestId");
    let next = record;
    if (!record.requests.some((request) => request.turnId === turnId && request.id === id)) {
      const request: AgentRequest = {
        id,
        turnId,
        taskId: event.taskId ?? "",
        kind: payload.kind === "approval" ? "approval" : "question",
        prompt: text(payload, "prompt"),
        options: (payload.options ?? []) as AgentRequest["options"],
        status: "open",
        answer: null,
        createdAt: event.occurredAt,
      };
      next = { ...record, requests: [...record.requests, request] };
    }
    // The agent stopped waiting: an approval is closed, a question stays open (it never expires).
    const status = text(payload, "status");
    if (status !== "answered" && status !== "dismissed") return next;
    return editRequest(next, payload, (request) =>
      request.status === "open" && (status === "answered" || request.kind === "approval")
        ? { ...request, status: status === "answered" ? "answered" : "closed" }
        : request,
    );
  },
  "request.answered": (record, event) =>
    editRequest(record, event.payload, (request) => ({
      ...request,
      status: "answered",
      answer: event.payload.answer,
    })),
  "request.closed": (record, event) =>
    editRequest(record, event.payload, (request) =>
      request.status === "open" || request.status === "answered"
        ? { ...request, status: "closed" }
        : request,
    ),
  "request.skipped": (record, event) =>
    editRequest(record, event.payload, (request) => ({ ...request, status: "skipped" })),
};
