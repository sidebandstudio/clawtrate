// A task's history page can begin inside a run: `chat.history` answers its latest rows, and a run
// of many actions fills a page (each action is two rows), so the person's message that started it
// falls outside. The rows before such a page are read until that run's start is in (#1670).
//
// What the gateway gives (measured on development gateways of OpenClaw 2026.10.6 and 2026.11.10):
// a page that doesn't reach the transcript's start says `hasMore: true` with `nextOffset`, and on
// 2026.11.10 also an `olderCursor`; 2026.10.6 gives no cursor on a latest-rows page. Both answer
// `{cursor: olderCursor}` and `{offset: nextOffset}` with the rows just before the page. A page
// read by cursor carries no `hasMore`: an `olderCursor` on it says that there are rows before it.

import { asRecord, interSessionStart, mapHistory, type RawRecord } from "./mapping.ts";
import type { TranscriptItem } from "./types.ts";
import { rowIdempotencyKey } from "./update-notice.ts";
import {
  MAX_HISTORY_ATTACHMENTS,
  MAX_HISTORY_BLOCKS,
  MAX_HISTORY_FILES,
  MAX_HISTORY_ITEMS,
  MAX_HISTORY_PICTURES,
} from "./state-bounds.ts";

/** Earlier pages one history read reads at most to reach the start of the run its page begins in. */
export const MAX_EARLIER_PAGES = 3;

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
  if (!first || first.role === "user" || interSessionStart(first) !== null) return null;
  return runOf(first);
}

/** The run a row is of: `__openclaw.runId`, or the aborted-partial row's `openclawAbort.runId`. */
function runOf(row: unknown): string | null {
  const record = asRecord(row);
  return record ? (text(meta(record).runId) ?? text(asRecord(record.openclawAbort)?.runId)) : null;
}

/**
 * Where the run `runId` starts among the rows, once they hold its own start; null while they
 * don't. Its start is, nearest above its first row: the row keyed to it (`<run>:user` or the run's
 * id, a person's message or one from another session), or the row after an older run's last row.
 * A person's row keyed to anything else is a steer or a message of another run, never its start.
 * Rows that reach the transcript's start (`complete`) hold it at their first row.
 */
export function runStartIndex(messages: unknown, runId: string, complete: boolean): number | null {
  const rows = Array.isArray(messages) ? messages : [];
  const first = rows.findIndex((row) => runOf(row) === runId);
  if (first < 0) return null;
  // A message from another conversation that names its run is that run's first row and its start.
  const opener = asRecord(rows[first]);
  if (opener && interSessionStart(opener) === runId) return first;
  for (let at = first - 1; at >= 0; at--) {
    const row = asRecord(rows[at]);
    if (!row) continue;
    const key = rowIdempotencyKey(row);
    const keyed = key === runId || key === `${runId}:user`;
    if (keyed && (row.role === "user" || interSessionStart(row) === runId)) return at;
    const other = runOf(row);
    if (other !== null && other !== runId) return at + 1;
  }
  return complete ? 0 : null;
}

/**
 * The rows from `at` on. Rows left out leave no word on what is before them: `hasMore` stays, and
 * no cursor or offset does, since those pointed above rows no longer shown.
 */
export function fromRow(page: RawRecord, at: number): RawRecord {
  if (at <= 0) return page;
  const rows = Array.isArray(page.messages) ? page.messages : [];
  const trimmed: RawRecord = { ...page, messages: rows.slice(at), hasMore: true };
  delete trimmed.olderCursor;
  delete trimmed.nextOffset;
  return trimmed;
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
  // Rows of another session under the same task, after a reset, are another transcript.
  if (text(earlier.sessionId) && text(later.sessionId) && earlier.sessionId !== later.sessionId)
    return null;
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
export function fitsTranscript(
  messages: unknown,
  /** The options the transcript is mapped with, so the count is the transcript's own. */
  mapping: Parameters<typeof mapHistory>[1] = {},
): boolean {
  const items = mapHistory(messages, mapping);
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

/**
 * The gateway's row ids of the text an item shows: its own message's (`messageId`) and each text
 * block's. What a whole read is checked against, wherever the item's first row stands (#1670).
 */
export function textRows(item: TranscriptItem | undefined): string[] {
  if (!item) return [];
  const ids = item.blocks.flatMap((block) =>
    block.kind === "text" && block.messageId ? [block.messageId] : [],
  );
  return item.messageId ? [item.messageId, ...ids] : ids;
}

/**
 * The item a whole read finds for an item shown, by its id. `historyItemId` is `<row id>:<index in
 * the page>`, and a page joined with the rows before it moves every index.
 * - Rows not joined: the item with the same id is it.
 * - Otherwise the one item whose first row is the shown item's first row (its gateway row id),
 *   when only one is; an id with no row id of the gateway's (`row-<n>`) is only its place, which
 *   names another row once joined.
 * - Otherwise, once joined, the one item that holds a row of the text the shown item shows
 *   (`textRows`): an item whose first row is on an earlier page begins elsewhere in a read of the
 *   latest rows, and it is the text being read whole that has to be found.
 */
export function findHistoryItem(
  items: readonly TranscriptItem[],
  id: string,
  /** The rows shown were joined with rows read before their page: indexes differ between reads. */
  joined = false,
  /** The shown item's text rows (`textRows`). */
  rows: readonly string[] = [],
): TranscriptItem | null {
  if (!joined) {
    const exact = items.find((item) => item.id === id);
    if (exact) return exact;
  }
  const head = (each: string) => {
    const at = each.lastIndexOf(":");
    const part = at < 0 ? each : each.slice(0, at);
    return /^row-\d+$/.test(part) ? null : part;
  };
  const wanted = head(id);
  const same = wanted === null ? [] : items.filter((item) => head(item.id) === wanted);
  if (same.length === 1) return same[0]!;
  if (!joined || rows.length === 0 || same.length > 1) return null;
  const holding = items.filter((item) => textRows(item).some((row) => rows.includes(row)));
  return holding.length === 1 ? holding[0]! : null;
}
