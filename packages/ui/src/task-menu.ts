// What a task's menu offers and says, apart from how it is drawn: the desktop's rail draws it
// (Rail.tsx, RailActions.tsx) and so does the iPhone's task list (apps/mobile). Which actions
// apply, in their order, their words, the questions before archiving a working task and before
// deleting one, and the words of the Archived group (visual-language.md, section 7; F-022, F-056,
// F-277, F-278, F-424).

import { ACTIVE_RUN_MESSAGE, type Task } from "@clawtrate/core";

/** A task's run is active: archiving or deleting it stops the run first. */
export function isActive(task: Pick<Task, "status">): boolean {
  return task.status === "running" || task.status === "waiting" || task.status === "queued";
}

/** Main, then pinned tasks, then newest activity first, keeping input order on ties. */
export function sortTasksPinnedFirst<
  T extends {
    isMain?: boolean | undefined;
    pinned?: boolean | undefined;
    updatedAt: number | null;
  },
>(tasks: readonly T[]): T[] {
  return [...tasks].sort(
    (a, b) =>
      Number(b.isMain === true) - Number(a.isMain === true) ||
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

/** On the iPhone, how long the line after an action stays, with its Restore: then it goes. */
export const NOTICE_MS = 8000;

/**
 * How long the rail's notice stays, unheld: longer with a way on to reach (Undo, Open), shorter
 * as a line alone. Hovered or focused, it stays; let go, it starts again.
 */
export const RAIL_NOTICE_MS = { action: 6800, alone: 2800 } as const;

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

// The desktop's words ---------------------------------------------------------------
// On the desktop a task is settled and reopened: the same archive and restore underneath, said in
// the desktop's words. The words above stay the iPhone's until it says "settle" too.

/** The desktop's menu words: Settle for Archive, Reopen for Restore. */
export const SETTLE_MENU_WORDS = {
  ...TASK_MENU_WORDS,
  archive: "Settle",
  stopAndArchive: "Stop and settle…",
  archiveNote: "Find it again under Settled.",
  restore: "Reopen",
} as const;

/** Settle, or "Stop and settle…" for a task whose run is active: that one asks first. */
export const settleWords = (task: Pick<Task, "status">) =>
  isActive(task) ? SETTLE_MENU_WORDS.stopAndArchive : SETTLE_MENU_WORDS.archive;

/**
 * What Settle says under it: while something runs, is queued or waits in the task, that settling
 * ends it; otherwise where the task goes.
 */
export const settleNote = (task: Pick<Task, "status">) =>
  isActive(task) ? TASK_MENU_WORDS.archiveNote : SETTLE_MENU_WORDS.archiveNote;

/** The question before settling a task whose run is active. */
export function stopAndSettleQuestion(title: string, botName: string): TaskQuestion {
  return {
    title: `Stop and settle “${title}”?`,
    body: [`${botName} is still working on this task. Settling it will stop this run.`],
    confirm: "Stop and settle",
  };
}

/** What a task action did on the desktop, as it is announced; the notice after a settle says it. */
export const SETTLE_SAID = {
  ...TASK_SAID,
  archived: (title: string) => `Settled “${title}”`,
  restored: (title: string) => `Reopened ${title}.`,
  stoppedByArchive: "Settled. A run that had just started was stopped.",
} as const;

/**
 * Why the circle settles nothing on a task with something running, queued or waiting: only the
 * menu's "Stop and settle…" ends a run. Nothing failed, so it is said plainly, without a name.
 */
export const SETTLE_BUSY = ACTIVE_RUN_MESSAGE;

/** What a refused settle or reopen failed to do, as "Couldn't …" says it. */
export const SETTLE_FAILED = {
  ...TASK_FAILED,
  archive: (title: string) => `settle ${title}`,
  restore: (title: string) => `reopen ${title}`,
} as const;

/** The settle notice's way back: Undo reopens the task where it was. */
export const UNDO_SETTLE = "Undo";

/** The Settled group's words. */
export const SETTLED_WORDS = {
  group: "Settled",
  list: (botName: string) => `${botName}'s settled tasks`,
  /** A settled row reopens its task when pressed. */
  row: (title: string) => `Reopen ${title}`,
  at: (time: string) => `Settled ${time}`,
  /** The count beside the group's name, as it is read. */
  count: (count: number) => `${count} settled`,
  loading: "Loading settled tasks…",
  none: "Use the circle beside a task to settle it.",
  failed: (error: string) => `Couldn't read the settled tasks. ${error}`,
  more: ARCHIVED_WORDS.more,
  /** The circle at a task row's left that settles it. */
  control: (title: string) => `Settle ${title}`,
  /** The circle's tooltip. */
  tip: "Settle",
} as const;
