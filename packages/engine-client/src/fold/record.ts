// What the client holds of one followed task: the engine's rows as its snapshot and events leave
// them (`events.ts`). Pure: a change makes new arrays and new rows only where something changed.
import type {
  AgentRequest,
  Call,
  Brief,
  LivePiece,
  Message,
  ServerFrame,
  StoredEvent,
  T3Call,
  Task,
  TryingAgain,
  Turn,
  WorkItem,
} from "@clawtrate/engine/wire";
import {
  HELD_MARK,
  MAX_HISTORY_ITEMS,
  scrubHeld,
  storedRunPrefix,
  type ReplyQuote,
} from "@clawtrate/core";
import { begin, commandIdOf, keptCalls, PROJECT } from "./events.ts";

export { keptCalls };

/** When hiding a credential changed the text, offsets match only up to the first change. */
export type ShownMessage = Message & {
  unchangedUpTo?: number;
  /** When a waiting message was told to the running turn, as this client heard, until it is given. */
  toldAt?: number;
};

type Skipped = { below: string; from?: string; tooLarge?: true };

/** The newest messages that stay while older ones are read, and the page read once no more fit. */
export const PART = 50;
/** The most that stay, where a run at work or what waits behind it began further up. */
export const MOST_NEWEST = 2 * PART;

/**
 * Where messages between two held parts were let go: between the ordinals `after` and `before`,
 * `before` being where the newest part begins. `passed`: the oldest message there that was too large
 * to send, passed over on the way down.
 */
type Gap = { after: number; before: number; passed?: string };

export interface TaskRecord {
  /** The last event sequence this record reflects. */
  sequence: number;
  /** Null when the engine has no such task. */
  task: Task | null;
  /** In their order. */
  messages: readonly ShownMessage[];
  turns: readonly Turn[];
  items: readonly WorkItem[];
  requests: readonly AgentRequest[];
  /** Older messages were left out of the snapshot. */
  earlier: boolean;
  /** Set while the reader is far up: what is held is an older part and the newest messages. */
  gap?: Gap;
  /** This reader loaded a page above the snapshot, even if it all still fits. */
  paged?: true;
  /** The files of the messages let go last, at most `MAX_HISTORY_ITEMS`, each with its message's id. */
  filesLetGo?: readonly { messageId: string; fileId: string }[];
  /**
   * The messages here that came apart from the pages, by id: the person's own that waited for their
   * turn above what was loaded. What stands between them and the pages is still to be read.
   */
  apart?: readonly string[];
  /**
   * Where the engine sent nothing of messages, the oldest place first: they stood right above the
   * message `below`, and `from` is the oldest of them, which the page before is read from. None from
   * an engine that doesn't name it: nothing above is reached. `tooLarge` when one of them was too
   * large to send; any other is a line this person isn't sent.
   */
  skipped?: readonly Skipped[];
  /**
   * The task's calls the engine sent with its messages and since, oldest first, at most
   * `MAX_TASK_CALLS`, the newest. Absent from an engine before calls, which sends none.
   */
  calls?: readonly Call[];
  /** The latest call.started event, to identify a start whose command answer was lost. */
  lastCallStart?: { commandId: string; callId: string };
  /** A reply's text while it streams, by message id, until the stored message is whole. */
  live: Readonly<Record<string, LivePiece>>;
  /**
   * The turn whose model is asked again now (`task.trying-again`). A follow's answer ends it here:
   * the engine says it again after that answer while it goes on.
   */
  trying?: TryingAgain & { turnId: string };
  /**
   * For each bot message this client saw begin, and each steer it saw sent, in the engine's order
   * of events and stream: the highest ordinal of its turn's items the record held then (0 for
   * none). A message first known from a snapshot or an older page is not here: where it began
   * among its turn's items is not known.
   */
  begun?: Readonly<Record<string, number>>;
  /**
   * What the engine kept of a call of its T3 Code tools whose own item hasn't come yet, by its turn
   * and its item (`itemKey`): the item takes it as it comes.
   */
  t3Calls?: Readonly<Record<string, T3Call>>;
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

/**
 * A record from a snapshot; streamed text the snapshot does not hold yet is kept. Its calls are
 * the snapshot's, which says what each is now; an engine before calls sends none. One sent on top of
 * everything before it (`upToDate`) leaves the older messages loaded here as they are.
 */
export function fromSnapshot(frame: Snapshot, held?: TaskRecord): TaskRecord {
  const { sequence, task, turns, items, requests, earlier, waits } = frame;
  const messages = withCommandIds([...(waits ?? []), ...frame.messages]);
  const live = held?.live ?? {};
  // What this client saw begin stays known through a snapshot taken again.
  const begun = held?.begun === undefined ? {} : { begun: held.begun };
  const calls = frame.calls === undefined ? {} : { calls: keptCalls(frame.calls) };
  const now = settleLive({
    sequence,
    task,
    messages,
    turns,
    items,
    requests,
    earlier,
    ...(waits && { apart: waits.map(({ id }) => id) }),
    live,
    ...begun,
    ...calls,
  });
  if (!held?.task || !task) return now;
  if (held.gap !== undefined) return withOlderPart(now, held);
  if (!frame.upToDate) return now;
  const joined = withEarlier(now, { ...held, order: held.turns.map(({ id }) => id) });
  return held.paged ? { ...joined, paged: true } : joined;
}

/** The messages held below the gap, up to the newest: all of them when there is no gap. */
export const newestPart = ({ messages, gap }: TaskRecord): readonly ShownMessage[] =>
  gap === undefined ? messages : messages.filter(({ ordinal }) => ordinal >= gap.before);
export const olderPart = ({ messages, gap }: TaskRecord): readonly ShownMessage[] =>
  gap === undefined ? [] : messages.filter(({ ordinal }) => ordinal <= gap.after);

/**
 * How many of `messages`, up to the newest, stay while older ones are read: from the first of a run
 * at work or waiting on, so what waits can still be cancelled and a reply being written stays where
 * it is, but at least `PART` and at most `MOST_NEWEST`.
 */
function staying({ turns }: TaskRecord, messages: readonly Message[]): number {
  const going = new Set(
    turns.flatMap(({ id, messageId, status }) =>
      status === "queued" || status === "running" ? [id, messageId] : [],
    ),
  );
  const first = messages.findIndex(
    ({ id, turnId }) => going.has(id) || (turnId !== null && going.has(turnId)),
  );
  return first < 0 ? PART : Math.min(MOST_NEWEST, Math.max(PART, messages.length - first));
}

/**
 * The record with only these messages, in their order, and what belongs to them. A run at work or
 * with an open request stays whatever is let go, as a snapshot carries it, and so does the one whose
 * question a message here answers: taken back, that answer leaves its question open again.
 */
function holding(
  record: TaskRecord,
  older: readonly ShownMessage[],
  newest: readonly ShownMessage[],
  gap: Gap | undefined,
): TaskRecord {
  const { gap: _, ...rest } = record;
  const messages = [...older, ...newest];
  const ids = new Set(messages.map(({ id }) => id));
  const ofRuns = new Set(messages.map(({ turnId }) => turnId));
  const asks = new Set([
    ...record.requests.flatMap(({ status, turnId }) => (status === "open" ? [turnId] : [])),
    ...messages.flatMap(({ answers }) => (answers ? [answers.turnId] : [])),
  ]);
  const turns = record.turns.filter(
    ({ id, messageId, status }) =>
      ids.has(messageId) ||
      ofRuns.has(id) ||
      asks.has(id) ||
      status === "queued" ||
      status === "running",
  );
  const runs = new Set(turns.map(({ id }) => id));
  const said = new Set(messages.map(({ call }) => call?.id));
  const top = older[0]?.createdAt ?? Infinity;
  const end = older.at(-1)?.createdAt ?? -Infinity;
  const newestFrom = newest[0]?.createdAt ?? Infinity;
  const files = record.messages.flatMap(({ id, role, files }) =>
    role !== "person" || ids.has(id)
      ? []
      : files.map((file) => ({ messageId: id, fileId: file.id })),
  );
  return {
    ...rest,
    messages,
    turns,
    items: record.items.filter(({ turnId }) => runs.has(turnId)),
    requests: record.requests.filter(({ turnId }) => runs.has(turnId)),
    ...(record.apart && { apart: record.apart.filter((id) => ids.has(id)) }),
    ...(record.skipped && { skipped: record.skipped.filter(({ below }) => ids.has(below)) }),
    ...(record.calls && {
      calls: record.calls.filter(
        ({ id, ended, startedAt }) =>
          ended === null ||
          said.has(id) ||
          startedAt >= newestFrom ||
          (startedAt >= top && startedAt <= end),
      ),
    }),
    ...(files.length > 0 && {
      filesLetGo: [...(record.filesLetGo ?? []), ...files].slice(-MAX_HISTORY_ITEMS),
    }),
    ...(gap !== undefined && older.length > 0 && { gap }),
  };
}

/** The record with nothing above the newest messages it holds. */
export const onlyNewest = (record: TaskRecord): TaskRecord =>
  record.gap === undefined
    ? record
    : { ...holding(record, [], newestPart(record), undefined), earlier: true };

/** Which way a reader goes on: above all that is held, below the older part, above the newest one. */
export type Way = "up" | "down" | "newest";

/** No more than a transcript keeps, without what is farthest from where the reader goes. */
function fitted(record: TaskRecord, way: Way): TaskRecord {
  const { messages, gap } = record;
  if (messages.length <= MAX_HISTORY_ITEMS) return record;
  const below = newestPart(record);
  const stay = staying(record, below);
  if (way === "up") {
    const newest = below.slice(-stay);
    const above = gap === undefined ? messages.slice(0, -stay) : olderPart(record);
    const older = above.slice(0, MAX_HISTORY_ITEMS - newest.length);
    const before = newest.length < below.length ? newest[0]!.ordinal : gap?.before;
    const cut = gap === undefined || older.length < above.length;
    return holding(record, older, newest, {
      ...(cut ? { after: older.at(-1)!.ordinal } : gap),
      before: before ?? newest[0]!.ordinal,
    });
  }
  if (gap === undefined)
    return { ...holding(record, [], messages.slice(-MAX_HISTORY_ITEMS), gap), earlier: true };
  const newest = way === "down" ? below.slice(-stay) : below;
  const above = olderPart(record);
  const from = Math.max(0, above.length - Math.max(0, MAX_HISTORY_ITEMS - newest.length));
  const before = newest.length < below.length ? newest[0]!.ordinal : gap.before;
  const next = holding(record, above.slice(from), newest, { ...gap, before });
  return from === 0 ? next : { ...next, earlier: true };
}

const byPlace = (a: Message, b: Message) => a.ordinal - b.ordinal;

/** A page read above the newest part, or above all that is held, joined to the record. */
export function withPageAbove(record: TaskRecord, page: EarlierPage, way: Way): TaskRecord {
  const joined = withEarlier(record, page);
  if (way === "up" || record.gap === undefined) return fitted(joined, "up");
  const { gap, ...rest } = { ...joined, messages: [...joined.messages].sort(byPlace) };
  // The page reached the older part, or the start of the chat: nothing is left between them.
  const met = !page.earlier || page.messages.some(({ ordinal }) => ordinal <= record.gap!.after);
  const before = page.messages[0]?.ordinal ?? record.gap.before;
  return fitted(
    { ...rest, earlier: record.earlier, ...(!met && gap && { gap: { ...gap, before } }) },
    way,
  );
}

/** What `task.history` answers for a page read with `below`. */
export type PageBelow = EarlierPage & { later: boolean; through: number };

/** The page after the older part joined to the record; where it meets the newest part, no gap. */
export function withPageBelow(record: TaskRecord, page: PageBelow): TaskRecord {
  const { gap } = record;
  if (gap === undefined) return record;
  const { gap: _, ...joined } = withEarlier(record, page);
  const messages = [...joined.messages].sort(byPlace);
  const met = !page.later || page.through >= gap.before - 1;
  const below = messages.find(({ ordinal }) => ordinal > gap.after);
  return fitted(
    {
      ...joined,
      messages,
      earlier: record.earlier,
      ...(gap.passed !== undefined &&
        below && {
          skipped: [
            ...(joined.skipped ?? []).filter((each) => each.below !== below.id),
            { below: below.id, from: gap.passed, tooLarge: true as const },
          ],
        }),
      ...(!met && { gap: { after: page.through, before: gap.before } }),
    },
    "down",
  );
}

/** The record with its gap moved past a message too large to send. */
export const passedBelow = (record: TaskRecord, through: number, from: string): TaskRecord =>
  record.gap === undefined
    ? record
    : { ...record, gap: { ...record.gap, after: through, passed: record.gap.passed ?? from } };

/**
 * A snapshot taken while the reader is far up: their older part stays, as it was, over the newest
 * page. Not sent every event since, the app reads that part again (`olderAgain`).
 */
function withOlderPart(now: TaskRecord, held: TaskRecord): TaskRecord {
  const first = now.messages.find(({ id }) => !now.apart?.includes(id))?.ordinal ?? Infinity;
  const older = olderPart(held).filter(({ ordinal }) => ordinal < first);
  const { gap: _, ...joined } = withEarlier(now, {
    ...holding(held, older, [], undefined),
    order: held.turns.map(({ id }) => id),
  });
  const { after } = held.gap!;
  const met = first <= after + 1 || !now.earlier;
  return fitted(
    {
      ...joined,
      earlier: older.length > 0 ? held.earlier : now.earlier,
      ...(older.length > 0 && { paged: true as const }),
      ...(!met && older.length > 0 && { gap: { ...held.gap!, before: first } }),
    },
    "up",
  );
}

/** The messages from the ordinal `from` to `through` as `pages` have them now, for those held. */
export function olderAgain(
  record: TaskRecord,
  { from, through }: { from: number; through: number },
  pages: readonly PageBelow[],
): TaskRecord {
  const stays = ({ ordinal }: Message) => ordinal < from || ordinal > through;
  const newest = newestPart(record).filter(stays);
  const kept = holding(record, olderPart(record).filter(stays), newest, undefined);
  let next: TaskRecord = kept;
  for (const page of pages) next = withEarlier(next, page);
  const messages = [...next.messages].sort(byPlace);
  const read = pages.flatMap((page) => page.messages);
  const ids = new Set(messages.map(({ id }) => id));
  const skipped = record.skipped?.filter(({ below }) => ids.has(below));
  const last = Math.max(...read.map(({ ordinal }) => ordinal));
  // None of them is there any more, or can be read: what is below them is.
  if (read.length === 0) return { ...kept, earlier: pages[0]?.earlier ?? true };
  return fitted(
    {
      ...next,
      messages,
      ...(skipped && { skipped }),
      earlier: pages[0]!.earlier,
      ...(record.gap &&
        last < record.gap.before - 1 && { gap: { after: last, before: record.gap.before } }),
    },
    "up",
  );
}

/** The page before a record's oldest message, as the engine's `task.history` reads it. */
export type EarlierPage = Pick<
  TaskRecord,
  "messages" | "turns" | "items" | "requests" | "earlier" | "calls" | "skipped" | "apart"
> & {
  /** On a page with none of its messages, the oldest of those the engine left out. */
  oldest?: string;
  /**
   * The ids of the runs from the page's to the one it was read before, or after (`PageBelow`),
   * whichever way, in the engine's order. None from an engine that doesn't say it.
   */
  order?: readonly string[];
};

/** The oldest message of the record's pages. */
const oldestOf = ({ messages, apart }: TaskRecord): string | undefined =>
  messages.find(({ id }) => !apart?.includes(id))?.id;

/**
 * The message the page before the record, or before its message `first`, is read from: that one, or
 * the oldest passed over above it. Null when nothing above is reached, undefined for a record with
 * no message.
 */
export function earlierFrom(
  record: TaskRecord,
  first = oldestOf(record),
): string | null | undefined {
  const top = record.skipped?.find(({ below }) => below === first);
  return top === undefined ? first : (top.from ?? null);
}

/** The record with what is above the message `below` passed over, as far as the message `from`. */
export function withSkipped(
  record: TaskRecord,
  from: string | undefined,
  tooLarge: boolean,
  below = oldestOf(record),
): TaskRecord {
  if (below === undefined) return record;
  const here = record.skipped?.find((each) => each.below === below);
  const rest = (record.skipped ?? []).filter((each) => each !== here);
  const skipped: Skipped = {
    below,
    ...(from !== undefined && { from }),
    ...((tooLarge || here?.tooLarge) && { tooLarge: true }),
  };
  return { ...record, skipped: [skipped, ...rest] };
}

/**
 * Of a page read without its runs' steps, only the run its newest message belongs to: the ones
 * before it may fit with theirs, so they are read again.
 */
export function newestRun(page: EarlierPage): EarlierPage {
  const newest = page.messages.at(-1);
  if (newest === undefined) return page;
  const turn = page.turns.find(
    ({ id, messageId }) => id === newest.turnId || messageId === newest.id,
  );
  let start = page.messages.length - 1;
  const itsOwn = ({ id, turnId }: Message) =>
    turn !== undefined && (turnId === turn.id || id === turn.messageId);
  while (start > 0 && itsOwn(page.messages[start - 1]!)) start -= 1;
  if (start === 0) return page;
  const messages = page.messages.slice(start);
  const ids = new Set(
    messages.flatMap(({ id, turnId }) => (turnId === null ? [id] : [id, turnId])),
  );
  const turns = page.turns.filter(({ id, messageId }) => ids.has(id) || ids.has(messageId));
  const kept = new Set(turns.map(({ id }) => id));
  const said = new Set(messages.map(({ call }) => call?.id));
  return {
    messages,
    turns,
    items: page.items.filter(({ turnId }) => kept.has(turnId)),
    requests: page.requests.filter(({ turnId }) => kept.has(turnId)),
    earlier: true,
    ...(page.order && { order: page.order }),
    ...(page.calls && {
      calls: page.calls.filter(
        ({ id, startedAt }) => said.has(id) || startedAt >= messages[0]!.createdAt,
      ),
    }),
  };
}

/** Rows of `page` the record does not hold yet, in their order. */
const missing = <T>(held: readonly T[], page: readonly T[], id: (row: T) => string) => {
  const ids = new Set(held.map(id));
  return page.filter((row) => !ids.has(id(row)));
};

/** The messages that neither the record's pages nor `page` hold: what both have apart from them. */
function stillApart(record: TaskRecord, page: EarlierPage): string[] {
  const paged = new Set(
    [record, page].flatMap(({ messages, apart }) =>
      messages.flatMap(({ id }) => (apart?.includes(id) ? [] : [id])),
    ),
  );
  return [...(record.apart ?? []), ...(page.apart ?? [])].filter((id) => !paged.has(id));
}

const ofTurn = (row: { turnId: string; id: string }) => `${row.turnId}\n${row.id}`;

/**
 * The runs held with those of another page, in the order the engine keeps them, which isn't always
 * their messages': one can be sent ahead of another. An engine that doesn't say its `order` leaves
 * only the messages to go by; one whose message is older than all that are loaded stays first.
 */
function joinedTurns(
  held: readonly Turn[],
  { turns: page, order }: EarlierPage,
  messages: readonly Message[],
): Turn[] {
  const added = missing(held, page, (row) => row.id);
  const ordinal = new Map(messages.map((message) => [message.id, message.ordinal]));
  const at = (turn: Turn) => ordinal.get(turn.messageId) ?? Number.MIN_SAFE_INTEGER;
  if (order === undefined) return [...added, ...held].sort((a, b) => at(a) - at(b));
  const turns = [...held];
  const here = new Set(held.map(({ id }) => id));
  const isHere = (id: string) => here.has(id);
  const placeOf = (id: string) => turns.findIndex((turn) => turn.id === id);
  for (const turn of added) {
    const place = order.indexOf(turn.id);
    const next = order.slice(place + 1).find(isHere);
    const last = order.slice(0, place).findLast(isHere);
    let to = turns.length;
    if (next !== undefined) to = placeOf(next);
    else if (last !== undefined) to = placeOf(last) + 1;
    else {
      // None of its neighbors was sent, as beside a message too large to send.
      const later = turns.findIndex((each) => at(each) > at(turn));
      if (later !== -1) to = later;
    }
    turns.splice(to, 0, turn);
    here.add(turn.id);
  }
  return turns;
}

/** The older page joined before what the record holds: each row once, oldest first. */
export function withEarlier(record: TaskRecord, page: EarlierPage): TaskRecord {
  const messages = [
    ...withCommandIds(missing(record.messages, page.messages, (row) => row.id)),
    ...record.messages,
  ].sort((a, b) => a.ordinal - b.ordinal);
  const apart = stillApart(record, page);
  const { apart: _, ...rest } = record;
  return {
    ...rest,
    messages,
    ...(apart.length > 0 && { apart }),
    turns: joinedTurns(record.turns, page, messages),
    items: [...missing(record.items, page.items, ofTurn), ...record.items],
    requests: [...missing(record.requests, page.requests, ofTurn), ...record.requests],
    earlier: page.earlier,
    ...(page.skipped && { skipped: [...page.skipped, ...(record.skipped ?? [])] }),
    // A call the record holds is as its events left it, newer than the page's read of it.
    ...(page.calls === undefined || page.calls.length === 0
      ? {}
      : {
          calls: keptCalls([
            ...missing(record.calls ?? [], page.calls, (row) => row.id),
            ...(record.calls ?? []),
          ]),
        }),
  };
}

/** Events at or before the record's sequence are already in it: nothing is applied twice. */
export function applyEvents(record: TaskRecord, events: readonly StoredEvent[]): TaskRecord {
  let next = record;
  for (const event of events) {
    if (event.sequence <= next.sequence) continue;
    next = { ...(PROJECT[event.kind]?.(next, event) ?? next), sequence: event.sequence };
  }
  return next === record ? record : settleLive(withoutGap(next));
}

/** Without a message an event brought back into the gap: it comes with its page, in its place. */
function withoutGap(record: TaskRecord): TaskRecord {
  const { gap, messages } = record;
  if (gap === undefined) return record;
  const outside = messages.filter(({ ordinal }) => ordinal <= gap.after || ordinal >= gap.before);
  return outside.length === messages.length ? record : { ...record, messages: outside };
}

/** A resumed turn's replies have ids of their own, even if the agent reuses its message ids. */
export const onAttempt = (turn: Turn, messageId: string) =>
  turn.recovery?.outcome !== "resumed" ||
  messageId.startsWith(`${turn.id}~${turn.recovery.generation}/`);

/**
 * Whether streamed text is behind what the record holds: its message is stored whole or at least
 * as long, or its turn has ended. Nothing of an ended turn, or of a task that is gone, stays streamed.
 */
function stale(record: TaskRecord, piece: LivePiece): boolean {
  const stored = record.messages.find((message) => message.id === piece.messageId);
  const turn = record.turns.find((each) => each.id === piece.turnId);
  return (
    record.task === null ||
    piece.taskId !== record.task.id ||
    (turn !== undefined && !onAttempt(turn, piece.messageId)) ||
    (stored !== undefined && (stored.turnId !== piece.turnId || stored.role !== "bot")) ||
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

/** The record with the turn's model asked again, or no longer when `trying` is null. */
export function applyTrying(
  record: TaskRecord,
  turnId: string,
  trying: TryingAgain | null,
): TaskRecord {
  if (trying !== null) return { ...record, trying: { ...trying, turnId } };
  return record.trying?.turnId === turnId ? withoutTrying(record) : record;
}

/** The record with no turn's model asked again. */
export function withoutTrying(record: TaskRecord): TaskRecord {
  if (record.trying === undefined) return record;
  const { trying: _trying, ...rest } = record;
  return rest;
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
  // Matching trailing whitespace from every tab in a long saved answer can take seconds.
  let body = rest.trimEnd().replace(/…$/u, "");
  const trail = rest.slice(body.length);
  const longest = (fits: (length: number) => boolean) => {
    for (let length = own.length - 1; length >= OWN_PIECE_CHARS; length -= 1)
      if (fits(length)) return length;
    return 0;
  };
  const start = longest((length) => body.startsWith(own.slice(-length)));
  if (start > 0) body = HELD_MARK + body.slice(start);
  const end = longest((length) => body.endsWith(own.slice(0, length)));
  if (end > 0) body = body.slice(0, -end) + HELD_MARK;
  return shown.slice(0, lead) + body + trail;
}

/** `value` with `hide` over its strings; the same value when nothing was hidden. */
export function hiddenIn<T>(value: T, hide: (text: string) => string): T {
  if (typeof value === "string") return hide(value) as T;
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    let changed = false;
    const mapped = value.map((each) => {
      const next = hiddenIn(each, hide);
      if (next !== each) changed = true;
      return next;
    });
    return (changed ? mapped : value) as T;
  }
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    const nextKey = hide(key);
    const nextEntry = hiddenIn(entry, hide);
    if (nextKey !== key || nextEntry !== entry) changed = true;
    out[nextKey] = nextEntry;
  }
  return (changed ? out : value) as T;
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

type HideFn = (text: string) => string;

const itemCache = new WeakMap<HideFn, WeakMap<WorkItem, WorkItem>>();
const messageCache = new WeakMap<HideFn, WeakMap<Message, Message>>();
const messagesListCache = new WeakMap<HideFn, WeakMap<readonly Message[], readonly Message[]>>();
const itemsListCache = new WeakMap<HideFn, WeakMap<readonly WorkItem[], readonly WorkItem[]>>();
const livePieceCache = new WeakMap<HideFn, WeakMap<LivePiece, LivePiece>>();

function cacheFor<K extends object, V>(
  outer: WeakMap<HideFn, WeakMap<K, V>>,
  hide: HideFn,
): WeakMap<K, V> {
  let inner = outer.get(hide);
  if (inner === undefined) {
    inner = new WeakMap();
    outer.set(hide, inner);
  }
  return inner;
}

/**
 * A work item with `hide` over what its action shows: its title, its input, its output, the title of
 * the record the engine's own call acted on, what a call used of a connected service, and what it
 * asked another bot. Also what a command does, whose words come from its title and its input.
 */
export function shownItem(item: WorkItem, hide: HideFn): WorkItem {
  const cache = cacheFor(itemCache, hide);
  const cached = cache.get(item);
  if (cached !== undefined) return cached;
  const title = hide(item.title);
  const detail = hiddenIn(item.detail, hide);
  const input = hiddenIn(item.input, hide);
  const engineTitle = item.engineTitle === undefined ? undefined : hide(item.engineTitle);
  const asked = item.asked === undefined ? undefined : hide(item.asked);
  const askedBot = item.askedBot === undefined ? undefined : hide(item.askedBot);
  const askedFiles = hiddenIn(item.askedFiles, hide);
  const service = hiddenIn(item.service, hide);
  const does = hiddenIn(item.does, hide);
  const t3Call = hiddenIn(item.t3Call, hide);
  const refusedFiles = hiddenIn(item.refusedFiles, hide);
  const result =
    title === item.title &&
    detail === item.detail &&
    input === item.input &&
    engineTitle === item.engineTitle &&
    asked === item.asked &&
    askedBot === item.askedBot &&
    askedFiles === item.askedFiles &&
    service === item.service &&
    does === item.does &&
    t3Call === item.t3Call &&
    refusedFiles === item.refusedFiles
      ? item
      : {
          ...item,
          title,
          detail,
          ...(input === undefined ? {} : { input }),
          ...(engineTitle === undefined ? {} : { engineTitle }),
          ...(asked === undefined ? {} : { asked }),
          ...(askedBot === undefined ? {} : { askedBot }),
          ...(askedFiles === undefined ? {} : { askedFiles }),
          ...(service === undefined ? {} : { service }),
          ...(does === undefined ? {} : { does }),
          ...(t3Call === undefined ? {} : { t3Call }),
          ...(refusedFiles === undefined ? {} : { refusedFiles }),
        };
  cache.set(item, result);
  return result;
}

/**
 * A brief with `hide` over its bot's words, its title and each row's; the same brief when none.
 * Only words are touched: a row or section a newer engine shapes otherwise is kept as it came.
 */
function shownBrief(brief: Brief, hide: HideFn): Brief {
  const title = typeof brief.title === "string" ? hide(brief.title) : brief.title;
  let changed = title !== brief.title;
  const given = (brief.sections ?? {}) as Record<string, unknown>;
  const sections: Record<string, unknown> = {};
  for (const [section, rows] of Object.entries(given)) {
    sections[section] = !Array.isArray(rows)
      ? rows
      : rows.map((row: { text?: unknown }) => {
          if (typeof row !== "object" || row === null || typeof row.text !== "string") return row;
          const text = hide(row.text);
          if (text === row.text) return row;
          changed = true;
          return { ...row, text };
        });
  }
  return changed ? { ...brief, title, sections: sections as Brief["sections"] } : brief;
}

function shownMessage(message: Message, hide: HideFn): ShownMessage {
  const cache = cacheFor(messageCache, hide);
  const cached = cache.get(message);
  if (cached !== undefined) return cached;
  const text = hide(message.text);
  const quotes = message.quotes ? shownQuotes(message.quotes, hide) : undefined;
  const brief =
    typeof message.brief === "object" && message.brief !== null
      ? shownBrief(message.brief, hide)
      : message.brief;
  const routineMade = hiddenIn(message.routineMade, hide);
  const result =
    text === message.text &&
    quotes === message.quotes &&
    brief === message.brief &&
    routineMade === message.routineMade
      ? message
      : {
          ...message,
          text,
          ...(message.call &&
            message.status === "streaming" &&
            text !== message.text && { unchangedUpTo: storedRunPrefix(message.text, text) }),
          ...(quotes !== undefined && { quotes }),
          ...(brief !== undefined && { brief }),
          ...(routineMade !== undefined && { routineMade }),
        };
  cache.set(message, result);
  return result;
}

/**
 * `record` with `hide` over the text its screens show of a bot's words and work: its messages,
 * their streaming pieces and its work items. A row with nothing hidden is the same row.
 */
export function shownRecord(record: TaskRecord, hide: HideFn): TaskRecord {
  const msgListCache = cacheFor(messagesListCache, hide);
  let messages = msgListCache.get(record.messages);
  if (messages === undefined) {
    let changed = false;
    const mapped = record.messages.map((message) => {
      const shown = shownMessage(message, hide);
      if (shown !== message) changed = true;
      return shown;
    });
    messages = changed ? mapped : record.messages;
    msgListCache.set(record.messages, messages);
  }

  const itmListCache = cacheFor(itemsListCache, hide);
  let items = itmListCache.get(record.items);
  if (items === undefined) {
    let changed = false;
    const mapped = record.items.map((item) => {
      const shown = shownItem(item, hide);
      if (shown !== item) changed = true;
      return shown;
    });
    items = changed ? mapped : record.items;
    itmListCache.set(record.items, items);
  }

  const pieceCache = cacheFor(livePieceCache, hide);
  let liveChanged = false;
  let live: Record<string, LivePiece> | null = null;
  const liveKeys = Object.keys(record.live);
  for (let i = 0; i < liveKeys.length; i += 1) {
    const id = liveKeys[i]!;
    const piece = record.live[id]!;
    let shown = pieceCache.get(piece);
    if (shown === undefined) {
      const text = hide(piece.text);
      shown = text === piece.text ? piece : { ...piece, text };
      pieceCache.set(piece, shown);
    }
    if (shown !== piece) {
      if (live === null) {
        live = {};
        for (let j = 0; j < i; j += 1) {
          const prev = liveKeys[j]!;
          live[prev] = record.live[prev]!;
        }
      }
      live[id] = shown;
      liveChanged = true;
    } else if (live !== null) {
      live[id] = piece;
    }
  }

  // A call's subject is its bot's words.
  let calls = record.calls;
  if (calls !== undefined) {
    const shown = calls.map((call) => {
      const subject = call.subject === null ? null : hide(call.subject);
      return subject === call.subject ? call : { ...call, subject };
    });
    if (shown.some((call, i) => call !== calls![i])) calls = shown;
  }

  return messages === record.messages &&
    items === record.items &&
    !liveChanged &&
    calls === record.calls
    ? record
    : {
        ...record,
        messages,
        items,
        live: live ?? record.live,
        ...(calls === undefined ? {} : { calls }),
      };
}
