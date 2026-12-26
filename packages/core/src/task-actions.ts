// Managing a bot's tasks from the rail: new, rename, pin, mark unread or read,
// archive, restore and delete, and the bot's Archived list. Every call stays at
// `operator.write`, the interactive tier: the parameters are only those the
// gateway's own policy admits at write (`resolveSessionsPatchRequiredScope`,
// `resolveSessionsCreateRequiredScope` and `resolveSessionsDeleteRequiredScope`
// in OpenClaw 2026.10.6's `session-method-scopes-base`), so none of them can
// ask for admin. Nothing here is kept: the Archived list is an answer, read
// again each time, and the task list itself is the client's, updated by the
// gateway's `sessions.changed`.

/** The longest label the gateway takes (`SESSION_LABEL_MAX_LENGTH`). */
export const MAX_TASK_LABEL_CHARS = 512;
/** Archived tasks one read lists; past it `more` is true. */
export const MAX_ARCHIVED_LISTED = 50;
/**
 * A bot's canonical main task: the key the gateway treats as the bot's main
 * session (`isMain`), which it never archives or deletes, and which
 * `sessions.create` makes once: a second create of the same key while the
 * first is under way is refused with "session changed before sessions.create;
 * retry the request", and the retry answers the same session.
 */
export function mainTaskKey(botId: string): string {
  return `agent:${botId}:main`;
}

/** What an archive did beyond archiving: a run that had just started was stopped by it. */
export type ArchiveResult = { stoppedRun: boolean };

/** What the engine saw when the Delete question opened. */
export type TaskDeleteRead = {
  revision: string;
  title: string;
  active: boolean;
  archivedAt: number | null;
};

/** An archived task, as the Archived group shows it. */
export type ArchivedTask = {
  key: string;
  botId: string;
  sessionId: string | null;
  title: string;
  preview: string | null;
  archivedAt: number | null;
  updatedAt: number | null;
  /** As on a listed task (`Task.cantChange`, `Task.cantDelete`). */
  cantChange?: true;
  cantDelete?: true;
};

/** Tasks one command archived, and when by the engine's clock: its Undo knows them by both. */
export type ArchivedTogether = { keys: string[]; at: number };

/** What came of archiving many tasks at once. */
export type ArchivedMany = {
  archived: ArchivedTogether[];
  /** Some were archived and then it failed: the rest weren't. */
  failed: boolean;
  /** Any of the tasks asked for is still in the list. */
  left: boolean;
};

export type ArchivedList = { tasks: ArchivedTask[]; more: boolean };

/** The archived task a page starts after: the last one of the page before. */
export type ArchivedPlace = { archivedAt: number; key: string };

/** Archive or delete was asked of a task whose run is still active, without "Stop and …". */
/** What an archive refused because the task is working says; it crosses the bridge as a message. */
export const ACTIVE_RUN_MESSAGE = "This task is still working. Stop it first.";

export class ActiveRunError extends Error {
  /** What the refusal is about, as a field that crosses a host with it (`refusedActiveRun`). */
  readonly kind = "active-run";

  constructor() {
    super(ACTIVE_RUN_MESSAGE);
    this.name = "ActiveRunError";
  }
}

// Parameters -------------------------------------------------------------------

/** A label as the gateway takes it: trimmed, 1 to 512 characters, one line. */
export function taskLabel(value: string): string {
  const label = value.replace(/\s+/g, " ").trim();
  if (!label) throw new Error("A task needs a name.");
  if (label.length > MAX_TASK_LABEL_CHARS)
    throw new Error(`A task's name can be at most ${MAX_TASK_LABEL_CHARS} characters.`);
  return label;
}
