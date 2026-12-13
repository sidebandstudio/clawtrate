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
import { HELD_MARK } from "@clawtrate/core";
import { begin, commandIdOf, PROJECT } from "./events.ts";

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
  /**
   * For each bot message this client saw begin, and each steer it saw sent, in the engine's order
   * of events and stream: the highest ordinal of its turn's items the record held then (0 for
   * none). A message first known from a snapshot or an older page is not here: where it began
   * among its turn's items is not known.
   */
  begun?: Readonly<Record<string, number>>;
}

type Snapshot = Extract<ServerFrame, { t: "task.snapshot" }>;

/**
 * The messages as the engine read them, each one's command id kept when it is one and null
 * otherwise (as from an engine that sends none); a row already right is the same row.
 */
const withCommandIds = (messages: readonly Message[]): Message[] =>
  messages.map((message) => {
    const commandId = commandIdOf(message.commandId);
    return message.commandId === commandId ? message : { ...message, commandId };
  });

/** A record from a snapshot; streamed text the snapshot does not hold yet is kept. */
export function fromSnapshot(frame: Snapshot, held?: TaskRecord): TaskRecord {
  const { sequence, task, turns, items, requests, earlier } = frame;
  const messages = withCommandIds(frame.messages);
  const live = held?.live ?? {};
  // What this client saw begin stays known through a snapshot taken again.
  const begun = held?.begun === undefined ? {} : { begun: held.begun };
  return settleLive({ sequence, task, messages, turns, items, requests, earlier, live, ...begun });
}

/** The page before a record's oldest message, as the engine's `task.history` reads it. */
export type EarlierPage = Pick<TaskRecord, "messages" | "turns" | "items" | "requests" | "earlier">;

/** Rows of `page` the record does not hold yet, in their order. */
const missing = <T>(held: readonly T[], page: readonly T[], id: (row: T) => string) => {
  const ids = new Set(held.map(id));
  return page.filter((row) => !ids.has(id(row)));
};
const ofTurn = (row: { turnId: string; id: string }) => `${row.turnId}\n${row.id}`;

/**
 * The older page joined before what the record holds: each row once, oldest first. Turns go by
 * the messages that started them; one whose message is older than all held stays first.
 */
export function withEarlier(record: TaskRecord, page: EarlierPage): TaskRecord {
  const messages = [
    ...withCommandIds(missing(record.messages, page.messages, (row) => row.id)),
    ...record.messages,
  ];
  const ordinal = new Map(messages.map((message) => [message.id, message.ordinal]));
  const at = (turn: Turn) => ordinal.get(turn.messageId) ?? Number.MIN_SAFE_INTEGER;
  return {
    ...record,
    messages,
    turns: [...missing(record.turns, page.turns, (row) => row.id), ...record.turns].sort(
      (a, b) => at(a) - at(b),
    ),
    items: [...missing(record.items, page.items, ofTurn), ...record.items],
    requests: [...missing(record.requests, page.requests, ofTurn), ...record.requests],
    earlier: page.earlier,
  };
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

/**
 * Whether streamed text is behind what the record holds: its message is stored whole or at least
 * as long, or its turn has ended. Nothing of an ended turn stays streamed.
 */
function stale(record: TaskRecord, piece: LivePiece): boolean {
  const stored = record.messages.find((message) => message.id === piece.messageId);
  const turn = record.turns.find((each) => each.id === piece.turnId);
  return (
    stored?.status === "whole" ||
    (stored !== undefined && stored.text.length >= piece.text.length) ||
    (turn !== undefined && turn.status !== "queued" && turn.status !== "running")
  );
}

/** A streaming reply's text so far, while it is ahead of what is stored. */
export function applyLive(record: TaskRecord, piece: LivePiece): TaskRecord {
  if (stale(record, piece) || record.live[piece.messageId]?.text === piece.text) return record;
  const begun = begin(record, piece.messageId, piece.turnId);
  return { ...begun, live: { ...begun.live, [piece.messageId]: piece } };
}

function settleLive(record: TaskRecord): TaskRecord {
  const behind = Object.values(record.live).filter((piece) => stale(record, piece));
  if (behind.length === 0) return record;
  const live = { ...record.live };
  for (const piece of behind) delete live[piece.messageId];
  return { ...record, live };
}

/** `text` with `own`, this device's own credential for the engine, shown as `HELD_MARK`. */
export const withoutOwn = (text: string, own: string | null) =>
  own ? text.replaceAll(own, HELD_MARK) : text;

/** `value` with `hide` over its JSON text; the same value when nothing was hidden. */
function hiddenIn<T>(value: T, hide: (text: string) => string): T {
  if (value === undefined) return value;
  const json = JSON.stringify(value);
  const shown = hide(json);
  return shown === json ? value : (JSON.parse(shown) as T);
}

/** A work item with `hide` over what its action shows: its title, its input and its output. */
export function shownItem(item: WorkItem, hide: (text: string) => string): WorkItem {
  const title = hide(item.title);
  const detail = hiddenIn(item.detail, hide);
  const input = hiddenIn(item.input, hide);
  return title === item.title && detail === item.detail && input === item.input
    ? item
    : { ...item, title, detail, ...(input === undefined ? {} : { input }) };
}

/**
 * `record` with `hide` over the text its screens show of a bot's words and work: its messages,
 * their streaming pieces and its work items. A row with nothing hidden is the same row.
 */
export function shownRecord(record: TaskRecord, hide: (text: string) => string): TaskRecord {
  const text = <R extends { text: string }>(row: R) => {
    const shown = hide(row.text);
    return shown === row.text ? row : { ...row, text: shown };
  };
  const messages = record.messages.map(text);
  const items = record.items.map((item) => shownItem(item, hide));
  const live = Object.fromEntries(
    Object.entries(record.live).map(([id, piece]) => [id, text(piece)]),
  );
  const same = (a: readonly unknown[], b: readonly unknown[]) =>
    a.every((row, at) => row === b[at]);
  return same(messages, record.messages) &&
    same(items, record.items) &&
    same(Object.values(live), Object.values(record.live))
    ? record
    : { ...record, messages, items, live };
}
