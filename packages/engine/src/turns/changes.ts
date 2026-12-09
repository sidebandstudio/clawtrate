// What a task's agent made, changed or removed: one row a file in `task_changes`, kept as each
// work item that changed files completes, with what happened to it last, and two numbers on the
// task's row (how many files, and a revision). A file is named by its path in the bot's folder,
// or by its name alone when it is outside; no full path is ever stored or sent. `task.files` (bots/work.ts) lists a page of the rows and looks at the disk only for it.
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { shownName } from "../bots/index.ts";
import type { Reader, StoredEvent } from "../types.ts";
import type { TaskChangedFile } from "../wire/frames.ts";

/** `task.files` lists at most this many files a page. */
export const TASK_FILES_PAGE = 200;
/** One work item's changes kept in the task's list; past it, the list says it is not complete. */
export const ITEM_CHANGES_MAX = 10_000;
/** One event carries at most this many changes, with the item's total beside them. */
export const EVENT_CHANGES_MAX = 200;
/** A file-change item's title names at most this many files, then how many more. */
const TITLE_FILES = 3;
/** Each name in a title is shown with at most this many characters. */
const TITLE_NAME_CHARS = 100;
/** The title of a file-change item that names no file it can show. */
export const FILE_CHANGE_TITLE = "File change";
const PATH_MAX_CHARS = 4096;
const KINDS = new Set(["made", "changed", "removed"]);

/** A change as the record keeps it. */
export interface TaskChange {
  path: string;
  kind: TaskChangedFile["change"];
  outside?: true;
  /** False when it did not happen: only its file is named. */
  applied?: false;
}

/** Whether `rel`, a relative path, climbs out of the folder it is relative to. */
const climbs = (rel: string): boolean =>
  rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);

/** A path some system takes: not empty, not too long, and with no NUL in it. */
const parses = (path: unknown): path is string =>
  typeof path === "string" && path !== "" && path.length <= PATH_MAX_CHARS && !path.includes("\0");

/**
 * A change the agent reported, named as the record keeps it: by its exact path in the bot's
 * folder (`folder`, or `real`, that folder with its links resolved, as a program may name it), or
 * its name alone when it is outside. A path that does not parse, or the folder itself, is dropped.
 * The text alone decides here; a link on the way is found when the list is read.
 */
export function namedChange(
  folder: string,
  real: string | undefined,
  change: { path: unknown; kind: unknown; applied?: unknown },
): TaskChange | undefined {
  const { path, kind } = change;
  if (!parses(path) || typeof kind !== "string" || !KINDS.has(kind)) return undefined;
  const as = {
    kind: kind as TaskChange["kind"],
    ...(change.applied === false && { applied: false as const }),
  };
  const full = resolve(folder, path);
  for (const base of real === undefined || real === folder ? [folder] : [folder, real]) {
    const rel = relative(base, full);
    if (rel === "") return undefined;
    if (!climbs(rel)) return { path: rel.split(sep).join("/"), ...as };
  }
  const name = basename(full);
  return name === "" ? undefined : { path: name, ...as, outside: true };
}

/**
 * A file-change item's title: at most `TITLE_FILES` of its files by their shown names, then how
 * many more; `FILE_CHANGE_TITLE` when it names none.
 */
export function fileChangeTitle(changes: readonly TaskChange[]): string {
  if (changes.length === 0) return FILE_CHANGE_TITLE;
  const names = changes
    .slice(0, TITLE_FILES)
    .map((change) => shownName(change.path, TITLE_NAME_CHARS));
  const more = changes.length - names.length;
  return more > 0 ? `${names.join(", ")} and ${more} more` : names.join(", ");
}

/** The changes a report or an event carries, each checked; what is not one is dropped. */
export function checkedChanges(value: unknown): TaskChange[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.slice(0, ITEM_CHANGES_MAX).flatMap((change: unknown): TaskChange[] => {
    const { path, kind, outside, applied } = (change ?? {}) as Record<string, unknown>;
    if (!parses(path) || typeof kind !== "string" || !KINDS.has(kind)) return [];
    const parts = path.split("/");
    if (parts.some((part) => part === "" || part === "." || part === "..")) return [];
    if (outside === true && parts.length !== 1) return [];
    return [
      {
        path,
        kind: kind as TaskChange["kind"],
        ...(outside === true && { outside: true as const }),
        ...(applied === false && { applied: false as const }),
      },
    ];
  });
}

/**
 * Keeps what a completed work item changed, in the same transaction as its event: each change
 * that happened takes a new id, the newest the highest, and the task's row counts the files
 * listed and goes up one revision. `cut`: the item had more changes than are kept.
 */
export function recordChanges(db: DatabaseSync, event: StoredEvent, cut = false): void {
  const changes = checkedChanges(event.payload.changes)?.filter(
    (change) => change.applied !== false,
  );
  if (changes === undefined || (changes.length === 0 && !cut)) return;
  const there = db.prepare(
    "SELECT 1 FROM task_changes WHERE task_id = ? AND outside = ? AND path = ?",
  );
  const put = db.prepare(
    `REPLACE INTO task_changes (task_id, path, outside, change, turn_id, changed_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  let added = 0;
  for (const change of changes) {
    const outside = change.outside ? 1 : 0;
    if (there.get(event.taskId, outside, change.path) === undefined) added += 1;
    put.run(
      event.taskId,
      change.path,
      outside,
      change.kind,
      String(event.payload.turnId),
      event.occurredAt,
    );
  }
  db.prepare(
    `UPDATE tasks SET changed_files = changed_files + ?, files_rev = files_rev + 1,
       files_cut = MAX(files_cut, ?) WHERE id = ?`,
  ).run(added, cut ? 1 : 0, event.taskId);
}

const NO_TASK = "No such task.";

/** The record's own reads of the rows; no client reads them directly. */
export const TASK_CHANGE_READERS: Record<string, Reader> = {
  /** A page of the task's changes, newest first, after the id `after`, with its bot. */
  "task.changes"(db, payload) {
    const { taskId, after, limit } = payload as {
      taskId: string;
      after: number | null;
      limit: number;
    };
    const task = db.prepare("SELECT bot_id, files_cut FROM tasks WHERE id = ?").get(taskId);
    if (task === undefined) return { refused: NO_TASK };
    const rows = db
      .prepare(
        `SELECT * FROM task_changes WHERE task_id = ? AND (? IS NULL OR id < ?)
         ORDER BY id DESC LIMIT ?`,
      )
      .all(taskId, after, after, limit + 1);
    return {
      value: {
        botId: String(task.bot_id),
        complete: task.files_cut === 0,
        rows: rows.slice(0, limit),
        next: rows.length > limit ? Number(rows[limit - 1]?.id) : null,
      },
    };
  },
  /** The task's bot, and whether the task's changes name `path` inside the bot's folder. */
  "task.change"(db, payload) {
    const task = db.prepare("SELECT bot_id FROM tasks WHERE id = ?").get(String(payload.taskId));
    if (task === undefined) return { refused: NO_TASK };
    const found = db
      .prepare("SELECT 1 FROM task_changes WHERE task_id = ? AND outside = 0 AND path = ?")
      .get(String(payload.taskId), String(payload.path));
    return { value: { botId: String(task.bot_id), listed: found !== undefined } };
  },
};
