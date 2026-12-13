// Quiet lines at the end of a task's history (skill notes the gateway marks, update lines this
// device followed, the gateway's notice that a task changed): what a list shows in their place.

import { plainPreview } from "./plain-preview.ts";
import {
  gatewayPreviewOf,
  listPreviewCut,
  updateNoticeLine,
  updateNoticeText,
  type UpdateNoticeScope,
} from "./update-notice.ts";
import type { QuietEnd, QuietTail, Task, Transcript, TranscriptItem } from "./types.ts";

/**
 * The time a viewer must have read a task at to have read it through, past the quiet lines its
 * history ends with (`readThroughQuietLines`): the latest row before the first of them; 0, so any
 * read, when the whole conversation has nothing else; null when no read is enough: the history
 * doesn't end with a quiet line, or what came before them has no time or isn't loaded.
 */
export function quietLinesReadFrom(
  taskKey: string,
  history: Pick<Transcript, "items" | "hasMore">,
  scope: UpdateNoticeScope,
): number | null {
  const items = history.items;
  const quiet = (item: TranscriptItem | undefined) => quietLine(item, taskKey, scope);
  if (!quiet(items.at(-1))) return null;
  let first = items.length - 1;
  while (first > 0 && quiet(items[first - 1])) first -= 1;
  // Nothing loaded before the lines: the conversation had nothing else only if it is all loaded.
  if (first === 0) return history.hasMore ? null : 0;
  const head = items[first]!;
  if (head.skillNote) return head.skillNote.after ?? null;
  return (head.sessionNotice ? head.sessionNoticeAfter : head.updateNoticeAfter) ?? null;
}

/**
 * Whether an item of task `taskKey` is a quiet line (`readThroughQuietLines`): a skill note the
 * gateway marks, or an update line this device followed. A row the gateway cut is still to read: a
 * real notice is never that long (the gateway cuts at 8,000 characters; a note folds only up to
 * `MAX_SKILL_NOTE_CHARS`).
 */
function quietLine(
  item: TranscriptItem | undefined,
  taskKey: string,
  scope: UpdateNoticeScope,
): boolean {
  return (
    item?.truncated !== true &&
    ((item?.skillNote !== undefined && item.skillNote.agentId !== null) ||
      item?.sessionNotice === true ||
      updateNoticeLine(item, taskKey, scope) !== null)
  );
}

/**
 * The `lastMessagePreview` the gateway lists for a quiet line when it is the task's last message
 * (`gatewayPreviewOf`), or null when that can't be told. The gateway's notice that a task changed
 * is listed as its text, flattened to one line: the gateway's Markdown flattening leaves its plain
 * words as they are, the `_` of `session_status` included (OpenClaw 2026.10.6,
 * `projectSessionDisplayMessage`).
 */
export function listedPreviewOf(item: TranscriptItem): string | null {
  if (!item.sessionNotice) return gatewayPreviewOf(updateNoticeText(item));
  const text = item.blocks[1];
  return text?.kind === "text" ? listPreviewCut(text.text.replace(/\s+/g, " ").trim()) : null;
}

/** The most of a message's words kept for a preview in place of the gateway's: more than two lines show. */
const MAX_PREVIEW_CHARS = 400;

/**
 * Whether a task's loaded history was asked for while the list held the row it lists now
 * (`Transcript.listedAs`). Only then does it hold whatever made that row: the gateway stamps a
 * row's `updatedAt` after writing what moved it, and this client held that row before it asked.
 * A row moved since, by a newer reply or a change without a preview, is not yet in it.
 */
export function historyHoldsRow(
  task: Task,
  transcript: Transcript | undefined,
): transcript is Transcript {
  const row = transcript?.listedAs;
  return row !== undefined && row.updatedAt === task.updatedAt && row.preview === task.preview;
}

/**
 * The quiet lines a task's history ends with, read after the list held its row (F-560, F-590):
 * null unless the last row is a quiet line (`quietLine`) and the listed preview is the one the
 * gateway makes of it (`gatewayPreviewOf`). Then the time a viewer must have read at to have read
 * them through (`quietLinesReadFrom`), and the latest text before them that isn't a quiet line too,
 * null when nothing loaded has any, so the title shows. A quiet line is not what the bot said.
 */
export function quietEnd(
  task: Task,
  history: Pick<Transcript, "items" | "hasMore">,
  scope: UpdateNoticeScope,
): QuietEnd | null {
  const items = history.items;
  const quiet = (item: TranscriptItem | undefined) => quietLine(item, task.key, scope);
  const last = items.at(-1);
  if (task.preview === null || !last || !quiet(last)) return null;
  const listed = listedPreviewOf(last);
  if (listed === null || plainPreview(listed) !== task.preview) return null;
  let shown: string | null = null;
  for (let index = items.length - 2; index >= 0 && shown === null; index -= 1) {
    const item = items[index]!;
    if (item.role === "system" || quiet(item)) continue;
    const text = item.blocks.findLast((block) => block.kind === "text" && block.text.trim());
    // Cut after its Markdown is read, so a long link isn't cut inside its address.
    if (text?.kind === "text") shown = plainPreview(text.text)?.slice(0, MAX_PREVIEW_CHARS) ?? null;
  }
  return { readFrom: quietLinesReadFrom(task.key, history, scope), shown };
}

/** Whether a read of a task's last rows was for the row it lists now, on this gateway. */
export function tailHoldsRow(
  task: Task | undefined,
  tail: QuietTail | undefined,
  gatewayId: string | null,
): tail is QuietTail {
  return (
    task !== undefined &&
    gatewayId !== null &&
    tail?.gatewayId === gatewayId &&
    tail.updatedAt === task.updatedAt &&
    tail.preview === task.preview
  );
}

/** The quiet end a read of a task's last rows found, while it holds the row the task lists. */
export function tailEnd(
  task: Task,
  tail: QuietTail | undefined,
  gatewayId: string | null,
): QuietEnd | null {
  return tailHoldsRow(task, tail, gatewayId) ? tail.end : null;
}

/**
 * A task as a list shows it (the iPhone's Home): while its newest rows are quiet lines, as its
 * loaded history read after the list held its row says (`historyHoldsRow`), or else a read of its
 * last rows for that row (`tail`), its preview is the text before them (`quietEnd`). No time is
 * changed, so the order stays the gateway's. Otherwise the task as listed.
 */
export function taskWithoutQuietLines(
  task: Task,
  transcript: Transcript | undefined,
  scope: UpdateNoticeScope,
  tail?: QuietTail,
): Task {
  const end = historyHoldsRow(task, transcript)
    ? quietEnd(task, transcript, scope)
    : tailEnd(task, tail, scope.gatewayId);
  return !end || end.shown === task.preview ? task : { ...task, preview: end.shown };
}
