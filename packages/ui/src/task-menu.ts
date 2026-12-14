// What a task's menu offers and says, apart from how it is drawn: the desktop's rail draws it
// (Rail.tsx, RailActions.tsx) and so does the iPhone's task list (apps/mobile). Which actions
// apply, in their order, their words, the questions before archiving a working task and before
// deleting one, and the words of the Archived group (visual-language.md, section 7; F-022, F-056,
// F-277, F-278, F-424).

import type { Task } from "@clawtrate/core";

/** A task's run is active: archiving or deleting it stops the run first. */
export function isActive(task: Pick<Task, "status">): boolean {
  return task.status === "running" || task.status === "waiting" || task.status === "queued";
}

/** Pinned tasks first, then newest activity first, keeping input order on ties. */
export function sortTasksPinnedFirst<
  T extends { pinned?: boolean | undefined; updatedAt: number | null },
>(tasks: readonly T[]): T[] {
  return [...tasks].sort(
    (a, b) =>
      Number(b.pinned === true) - Number(a.pinned === true) ||
      (b.updatedAt ?? 0) - (a.updatedAt ?? 0),
  );
}

/** The row to focus once a task leaves its list: the next, else the previous, else none. */
export function neighbour(tasks: Task[], key: string): string | null {
  const index = tasks.findIndex((task) => task.key === key);
  if (index === -1) return null;
  return tasks[index + 1]?.key ?? tasks[index - 1]?.key ?? null;
}

/**
 * Whether a bot's menu offers Copy link for its conversation: only once the gateway lists it. A new
 * bot's main conversation is a stand-in until then, and its link would open nothing.
 */
export function linkOffered(
  task: Pick<Task, "key"> | null,
  listed: readonly Pick<Task, "key">[],
): task is Task {
  return task !== null && listed.some((each) => each.key === task.key);
}

export type TaskMenuItem = "rename" | "pin" | "mark" | "copy" | "archive" | "delete";

/**
 * A listed task's menu, in order: Rename, Pin and Mark as unread or read where the connection
 * writes; Copy link always; Archive and Delete where it writes, but never for a bot's
 * main task, which the gateway neither archives nor deletes (F-424).
 */
export function taskMenuItems(task: Pick<Task, "isMain">, writes: boolean): TaskMenuItem[] {
  return [
    ...(writes ? (["rename", "pin", "mark"] as const) : []),
    "copy",
    ...(writes && !task.isMain ? (["archive", "delete"] as const) : []),
  ];
}

export type ArchivedMenuItem = "restore" | "delete";

/** An archived task's menu: Restore and Delete where the connection writes, else nothing. */
export function archivedMenuItems(writes: boolean): ArchivedMenuItem[] {
  return writes ? ["restore", "delete"] : [];
}

export const TASK_MENU_WORDS = {
  rename: "Rename",
  /** Asks the bot's model for a new name from the conversation so far (`regenerateTaskName`). */
  regenerate: "Regenerate name",
  pin: "Pin",
  unpin: "Unpin",
  markRead: "Mark as read",
  markUnread: "Mark as unread",
  /** Copies the task's link with its title (`taskLinkMarkdown`). */
  copyLink: "Copy link",
  archive: "Archive",
  stopAndArchive: "Stop and archive…",
  /** The gateway's archive ends whatever runs in the task, also a run started just now. */
  archiveNote: "Ends anything running in this task.",
  delete: "Delete…",
  restore: "Restore",
  cancel: "Cancel",
} as const;

/** Unpin for a pinned task, else Pin. */
export const pinWords = (pinned: boolean) => (pinned ? TASK_MENU_WORDS.unpin : TASK_MENU_WORDS.pin);

/** Mark as read for a task that reads as unread, else Mark as unread. */
export const markWords = (unread: boolean) =>
  unread ? TASK_MENU_WORDS.markRead : TASK_MENU_WORDS.markUnread;

/** Archive, or "Stop and archive…" for a task whose run is active: that one asks first. */
export const archiveWords = (task: Pick<Task, "status">) =>
  isActive(task) ? TASK_MENU_WORDS.stopAndArchive : TASK_MENU_WORDS.archive;

/** What Archive says under it: nothing when it asks first, since the question says it. */
export const archiveNote = (task: Pick<Task, "status">) =>
  isActive(task) ? null : TASK_MENU_WORDS.archiveNote;

export type TaskQuestion = { title: string; body: string[]; confirm: string };

/** The question before archiving a task whose run is active (F-277). */
export function stopAndArchiveQuestion(title: string, botName: string): TaskQuestion {
  return {
    title: `Stop and archive “${title}”?`,
    body: [`${botName} is still working on this task. Archiving it stops its run first.`],
    confirm: "Stop and archive",
  };
}

/** The question before deleting a task (F-278); `active` when its run is stopped first. */
export function deleteQuestion(
  title: string,
  botName: string,
  active: boolean,
  /** On the engine, the machine the task is on. */
  on?: string,
): TaskQuestion {
  return {
    title: `Delete “${title}”?`,
    body: [
      `This removes the task and its conversation from ${on ?? "the gateway"}. It can't be undone. What ${botName} saved to memory during it stays.`,
      ...(active ? ["Its run is stopped first."] : []),
    ],
    confirm: "Delete",
  };
}

/** What a task action did, as it is announced. */
export const TASK_SAID = {
  archived: (title: string) => `Archived ${title}.`,
  deleted: (title: string) => `Deleted ${title}.`,
  restored: (title: string) => `Restored ${title}.`,
  renamed: (label: string) => `Renamed to ${label}.`,
  pinned: (title: string) => `Pinned ${title}.`,
  unpinned: (title: string) => `Unpinned ${title}.`,
  /** A Regenerate whose model wrote the name the task already has. */
  nameFits: "The name already fits this task.",
  /** The gateway's archive stopped a run that started while the archive was on its way. */
  stoppedByArchive: "Archived. A run that had just started was stopped.",
} as const;

/** What a refused action failed to do, as "Couldn't …" says it. */
export const TASK_FAILED = {
  archive: (title: string) => `archive ${title}`,
  restore: (title: string) => `restore ${title}`,
  pin: (pinned: boolean) => (pinned ? "pin it" : "unpin it"),
  mark: (unread: boolean) => (unread ? "mark it unread" : "mark it read"),
  regenerate: "regenerate the name",
} as const;

/** How long the line after an action stays, with its Restore: then it goes. */
export const NOTICE_MS = 8000;

/** A refusal in the notice's words. */
export function couldnt(what: string, failure: unknown): string {
  const message = failure instanceof Error ? failure.message : String(failure);
  return `Couldn't ${what}. ${message}`;
}

/** The Archived group's words. */
export const ARCHIVED_WORDS = {
  group: "Archived",
  list: (botName: string) => `${botName}'s archived tasks`,
  row: (title: string) => `${title}, archived`,
  at: (time: string) => `Archived ${time}`,
  loading: "Loading archived tasks…",
  none: "No archived tasks.",
  failed: (error: string) => `Couldn't read the archived tasks. ${error}`,
  more: "Showing the 50 most recent.",
} as const;
