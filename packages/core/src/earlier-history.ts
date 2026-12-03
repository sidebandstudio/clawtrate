// A task's history page can begin inside a run: `chat.history` answers its latest rows, and a run
// of many actions fills a page (each action is two rows), so the person's message that started it
// falls outside. The rows before such a page are read until that run's start is in (#1670).
//
// What the gateway gives (measured on development gateways of OpenClaw 2026.10.6 and 2026.11.10):
// a page that doesn't reach the transcript's start says `hasMore: true` with `nextOffset`, and on
// 2026.11.10 also an `olderCursor`; 2026.10.6 gives no cursor on a latest-rows page. Both answer
// `{cursor: olderCursor}` and `{offset: nextOffset}` with the rows just before the page. A page
// read by cursor carries no `hasMore`: an `olderCursor` on it says that there are rows before it.

import { jsonLength } from "./bounds.ts";
import { asRecord, mapHistory, type RawRecord } from "./mapping.ts";
import {
  MAX_HISTORY_ATTACHMENTS,
  MAX_HISTORY_BLOCKS,
  MAX_HISTORY_FILES,
  MAX_HISTORY_ITEMS,
  MAX_HISTORY_PICTURES,
} from "./state-bounds.ts";

/**
 * Earlier pages one history read reads at most: to reach the start of the run its page begins in,
 * and, when the reader reached the conversation's top, the page before what it shows and the start
 * of the run that page begins in.
 */
export const MAX_EARLIER_PAGES = 3;
/**
 * The JSON characters of one task's history rows the client keeps from one read to the next, when
 * they hold rows read before the latest page (`heldHistory`): past them none are kept, and the next
 * read starts again from the latest rows.
 */
export const MAX_HELD_HISTORY_CHARS = 4_000_000;

const meta = (row: RawRecord) => asRecord(row.__openclaw) ?? {};
const text = (value: unknown) => (typeof value === "string" && value ? value : null);

/**
 * The run the rows begin inside, when their first row is not where a run starts: a row of a run
 * (`__openclaw.runId`, or the gateway's aborted-partial row's `openclawAbort.runId`) that is not a
 * person's message. A person's message, a message from another session and a row of no run are
 * each where what is shown can begin. The same row `runsFromHistory` takes for a cut run.
 */
export function runCutAtStart(messages: unknown): string | null {
  const first = asRecord(Array.isArray(messages) ? messages[0] : null);
  if (!first || first.role === "user") return null;
  return text(meta(first).runId) ?? text(asRecord(first.openclawAbort)?.runId);
}

/** How to ask for the rows just before a page, or null when it says it has none. */
export function earlierSelector(page: RawRecord): { cursor: string } | { offset: number } | null {
  const cursor = text(page.olderCursor);
  if (cursor) return { cursor };
  const offset = page.nextOffset;
  return page.hasMore === true &&
    typeof offset === "number" &&
    Number.isInteger(offset) &&
    offset > 0
    ? { offset }
    : null;
}

/**
 * An earlier page put before a later one, as one page: its rows first, without those the later
 * page already holds (by the gateway's row id), and the earlier page's word on what comes before
 * it. Null when the two can't be joined: the earlier page has no rows, says the transcript was
 * reset, or, read by offset (which counts from the transcript's end), was read from a transcript
 * of another length, so that rows may lie between them or be shown twice.
 */
export function joinEarlier(
  earlier: RawRecord,
  later: RawRecord,
  byOffset: boolean,
): RawRecord | null {
  const rows = Array.isArray(earlier.messages) ? earlier.messages : [];
  const after = Array.isArray(later.messages) ? later.messages : [];
  if (rows.length === 0 || earlier.windowReset === true) return null;
  if (byOffset && earlier.totalMessages !== later.totalMessages) return null;
  const held = new Set(after.flatMap((row) => text(meta(asRecord(row) ?? {}).id) ?? []));
  const before = rows.filter((row) => {
    const id = text(meta(asRecord(row) ?? {}).id);
    return id === null || !held.has(id);
  });
  const more = earlierSelector(earlier) !== null;
  const joined: RawRecord = { ...later, messages: [...before, ...after], hasMore: more };
  delete joined.olderCursor;
  delete joined.nextOffset;
  if (more) {
    if (text(earlier.olderCursor)) joined.olderCursor = earlier.olderCursor;
    if (typeof earlier.nextOffset === "number") joined.nextOffset = earlier.nextOffset;
  }
  return joined;
}

/**
 * Whether the rows make no more than a transcript keeps (`MAX_HISTORY_ITEMS` items and their
 * pools of blocks, pictures, files and attachments). The state keeps the newest of each and lets
 * the oldest go, so rows that make more would lose the very message they were read for.
 */
export function fitsTranscript(messages: unknown): boolean {
  const items = mapHistory(messages);
  const count = (of: (item: (typeof items)[number]) => readonly unknown[] | undefined) =>
    items.reduce((sum, item) => sum + (of(item)?.length ?? 0), 0);
  return (
    items.length <= MAX_HISTORY_ITEMS &&
    count((item) => item.blocks) <= MAX_HISTORY_BLOCKS &&
    count((item) => item.pictures) <= MAX_HISTORY_PICTURES &&
    count((item) => item.files) <= MAX_HISTORY_FILES &&
    count((item) => item.attachments) <= MAX_HISTORY_ATTACHMENTS
  );
}

/** Whether rows can be kept from one read to the next: they fit a transcript and their bound. */
export function keepable(page: RawRecord): boolean {
  return fitsTranscript(page.messages) && jsonLength(page.messages) <= MAX_HELD_HISTORY_CHARS;
}

/**
 * A page joined to the rows a task showed before it (`held`), where the page begins among them:
 * the held rows before the page's first row, then the page, with no request. What the held rows
 * said is before them carries over; an offset, counted from the transcript's end, moves on by the
 * rows the transcript gained since. Null when the page's first row has no id or is not among the
 * held rows after their first, or the two are of different sessions.
 */
export function spliceHeld(held: RawRecord, page: RawRecord): RawRecord | null {
  const rows = Array.isArray(held.messages) ? held.messages : [];
  const after = Array.isArray(page.messages) ? page.messages : [];
  const first = text(meta(asRecord(after[0]) ?? {}).id);
  if (first === null) return null;
  if (text(held.sessionId) && text(page.sessionId) && held.sessionId !== page.sessionId)
    return null;
  const at = rows.findIndex((row) => text(meta(asRecord(row) ?? {}).id) === first);
  if (at <= 0) return null;
  const joined: RawRecord = {
    ...page,
    messages: [...rows.slice(0, at), ...after],
    hasMore: held.hasMore === true,
  };
  delete joined.olderCursor;
  delete joined.nextOffset;
  if (text(held.olderCursor)) joined.olderCursor = held.olderCursor;
  const gained =
    typeof page.totalMessages === "number" && typeof held.totalMessages === "number"
      ? page.totalMessages - held.totalMessages
      : null;
  if (typeof held.nextOffset === "number" && gained !== null && gained >= 0)
    joined.nextOffset = held.nextOffset + gained;
  return joined;
}

/**
 * The item a whole read finds for an item shown, by its id. `historyItemId` is `<row id>:<index in
 * the page>`, and a page joined with the rows before it moves every index, so an item with the
 * same id is it, and otherwise the one item whose gateway row id is the same, when only one is.
 * An id with no row id of the gateway's (`row-<n>`) is only ever itself.
 */
export function findHistoryItem<T extends { id: string }>(
  items: readonly T[],
  id: string,
): T | null {
  const exact = items.find((item) => item.id === id);
  if (exact) return exact;
  const row = (each: string) => {
    const at = each.lastIndexOf(":");
    const head = at < 0 ? each : each.slice(0, at);
    return /^row-\d+$/.test(head) ? null : head;
  };
  const wanted = row(id);
  if (wanted === null) return null;
  const same = items.filter((item) => row(item.id) === wanted);
  return same.length === 1 ? same[0]! : null;
}
