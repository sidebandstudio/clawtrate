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
import { HELD_MARK, scrubHeld, type ReplyQuote } from "@clawtrate/core";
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

/**
 * The task's running turn, and whether a message sent now steers it, as the engine's
 * `message.send` and `queued.send-now` decide: its agent program takes one while it works, and no
 * Stop was asked of it. A message that doesn't steer waits behind the turns there are, or starts
 * one.
 */
export function runningTurn(
  record: TaskRecord | undefined,
): { turn: Turn; steers: boolean } | undefined {
  const turn = record?.turns.find((each) => each.status === "running");
  return turn && { turn, steers: turn.canSteer && !turn.stopRequested };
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
  own ? scrubHeld(text, [own], HELD_MARK) : text;

/**
 * The shortest piece of the credential taken for one that a cut left at an excerpt's edge, as the
 * iPhone's own excerpt step takes it (`PIECE_CHARS`): a shorter one can't be told from the end of
 * an ordinary word, and says next to nothing of a device's token, 43 characters long.
 */
export const OWN_PIECE_CHARS = 4;

/**
 * An excerpt the engine cut from a longer text, a task's preview or a search snippet, with `own`
 * hidden whole or shortened (`withoutOwn`) and also where the cut went through it: its end where the excerpt
 * starts, its start where the excerpt ends, beside the "…" that marks the cut. Only a piece of
 * `own` itself, at least `OWN_PIECE_CHARS` long, is taken; nothing is guessed from a key's shape.
 */
export function excerptWithoutOwn(text: string, own: string | null): string {
  const shown = withoutOwn(text, own);
  if (!own) return shown;
  const lead = /^\s*…?/u.exec(shown)![0].length;
  const rest = shown.slice(lead);
  const trail = /…?\s*$/u.exec(rest)![0].length;
  let body = rest.slice(0, rest.length - trail);
  const longest = (fits: (length: number) => boolean) => {
    for (let length = own.length - 1; length >= OWN_PIECE_CHARS; length -= 1)
      if (fits(length)) return length;
    return 0;
  };
  const start = longest((length) => body.startsWith(own.slice(-length)));
  if (start > 0) body = HELD_MARK + body.slice(start);
  const end = longest((length) => body.endsWith(own.slice(0, length)));
  if (end > 0) body = body.slice(0, -end) + HELD_MARK;
  return shown.slice(0, lead) + body + rest.slice(rest.length - trail);
}

/** `value` with `hide` over its JSON text; the same value when nothing was hidden. */
function hiddenIn<T>(value: T, hide: (text: string) => string): T {
  if (value === undefined) return value;
  const json = JSON.stringify(value);
  const shown = hide(json);
  return shown === json ? value : (JSON.parse(shown) as T);
}

export function shownQuotes<Q extends ReplyQuote>(
  quotes: Q[],
  hide: (text: string) => string,
): Q[] {
  const shown = quotes.map((quote) => {
    const text = hide(quote.text);
    const comment = hide(quote.comment);
    const from = quote.from && hide(quote.from);
    return text === quote.text && comment === quote.comment && from === quote.from
      ? quote
      : { ...quote, text, comment, ...(from !== undefined && { from }) };
  });
  return shown.every((quote, i) => quote === quotes[i]) ? quotes : shown;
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
  const messages = record.messages.map((message) => {
    const shown = text(message);
    if (!message.quotes) return shown;
    const quotes = shownQuotes(message.quotes, hide);
    return quotes === message.quotes ? shown : { ...shown, quotes };
  });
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
