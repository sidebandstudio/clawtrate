// What a task's agent made, changed or removed: one row a file in `task_changes`, kept as each
// work item that changed files completes, with what happened to it last. A file is named by its
// path in the bot's folder, or by its name alone when it is outside; no full path is ever stored
// or sent. `task.files` (bots/work.ts) lists a page of the rows and looks at the disk only for it.
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { hasControl } from "../bots/index.ts";
import type { Reader, StoredEvent } from "../types.ts";
import type { TaskChangedFile } from "../wire/frames.ts";

/** `task.files` lists at most this many files a page. */
export const TASK_FILES_PAGE = 200;
/** One work item's changes past this many are not kept. */
const ITEM_CHANGES_MAX = 1000;
const PATH_MAX_CHARS = 4096;
const KINDS = new Set(["made", "changed", "removed"]);

/** A change as the record keeps it. */
export interface TaskChange {
  path: string;
  kind: TaskChangedFile["change"];
  outside?: true;
}

/** Whether `rel`, a relative path, climbs out of the folder it is relative to. */
const climbs = (rel: string): boolean =>
  rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);

/**
 * A change the agent reported, named as the record keeps it: by its path in the bot's folder
 * (`folder`, or `real`, that folder with its links resolved, as a program may name it), or its
 * name alone when it is outside. A path that does not parse, the folder itself, or one with a
 * control character is dropped.
 */
export function namedChange(
  folder: string,
  real: string | undefined,
  change: { path: unknown; kind: unknown },
): TaskChange | undefined {
  const { path, kind } = change;
  if (typeof path !== "string" || path === "" || path.length > PATH_MAX_CHARS) return undefined;
  if (hasControl(path) || typeof kind !== "string" || !KINDS.has(kind)) return undefined;
  const as = kind as TaskChange["kind"];
  const full = resolve(folder, path);
  for (const base of real === undefined || real === folder ? [folder] : [folder, real]) {
    const rel = relative(base, full);
    if (rel === "") return undefined;
    if (!climbs(rel)) return { path: rel.split(sep).join("/"), kind: as };
  }
  const name = basename(full);
  return name === "" ? undefined : { path: name, kind: as, outside: true };
}

/** The changes a `turn.item` report carries, each checked; what is not one is dropped. */
export function checkedChanges(value: unknown): TaskChange[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.slice(0, ITEM_CHANGES_MAX).flatMap((change: unknown): TaskChange[] => {
    const { path, kind, outside } = (change ?? {}) as Record<string, unknown>;
    if (typeof path !== "string" || path.length > PATH_MAX_CHARS || hasControl(path)) return [];
    if (typeof kind !== "string" || !KINDS.has(kind)) return [];
    const parts = path.split("/");
    if (parts.some((part) => part === "" || part === "." || part === "..")) return [];
    if (outside === true && parts.length !== 1) return [];
    const as = kind as TaskChange["kind"];
    return [outside === true ? { path, kind: as, outside: true } : { path, kind: as }];
  });
}

/** Keeps what a completed work item changed; a change takes a new id, the newest the highest. */
export function recordChanges(db: DatabaseSync, event: StoredEvent): void {
  const changes = checkedChanges(event.payload.changes);
  if (event.payload.status !== "completed" || changes === undefined) return;
  const put = db.prepare(
    `REPLACE INTO task_changes (task_id, path, outside, change, turn_id, changed_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  for (const change of changes) {
    put.run(
      event.taskId,
      change.path,
      change.outside ? 1 : 0,
      change.kind,
      String(event.payload.turnId),
      event.occurredAt,
    );
  }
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
    const task = db.prepare("SELECT bot_id FROM tasks WHERE id = ?").get(taskId);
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
