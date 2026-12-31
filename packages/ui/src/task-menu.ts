// The Mac rail and the iPhone task list share these actions and words. Settle and Reopen
// use the engine's archive and restore commands.

import {
  ACTIVE_RUN_MESSAGE,
  MAX_ARCHIVED_LISTED,
  type ArchivedTask,
  type Task,
} from "@clawtrate/core";
import { unsure } from "./task-model.ts";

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
 * writes; Copy link always; Settle and Delete where it writes, but never for a bot's
 * main task, which the gateway neither archives nor deletes (F-424). With a team, what the engine
 * says this person can't do with the chat is left out, and a device that is nobody's yet, which every
 * chat tells without whose it is, marks nothing.
 */
export function taskMenuItems(
  task: Pick<Task, "isMain" | "cantChange" | "cantDelete" | "cantWrite" | "whose">,
  writes: boolean,
): TaskMenuItem[] {
  const changes = writes && !task.cantChange;
  const marks = writes && !(task.cantWrite && !task.whose);
  return [
    ...(changes ? (["rename", "pin"] as const) : []),
    ...(marks ? (["mark"] as const) : []),
    "copy",
    ...(changes && !task.isMain ? (["archive"] as const) : []),
    ...(writes && !task.isMain && !task.cantDelete ? (["delete"] as const) : []),
  ];
}

export type ArchivedMenuItem = "restore" | "delete";

/**
 * A settled task's menu: Reopen and Delete where the connection writes, else nothing. With `task`,
 * what the engine says this person can't do with it is left out.
 */
export function archivedMenuItems(
  writes: boolean,
  task: Pick<ArchivedTask, "cantChange" | "cantDelete"> = {},
): ArchivedMenuItem[] {
  if (!writes) return [];
  return [
    ...(task.cantChange ? [] : (["restore"] as const)),
    ...(task.cantDelete ? [] : (["delete"] as const)),
  ];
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
  archive: "Settle",
  stopAndArchive: "Stop and settle…",
  archiveNote: "Find it again under Settled.",
  stopAndArchiveNote: "Ends anything running in this task.",
  delete: "Delete…",
  restore: "Reopen",
  cancel: "Cancel",
} as const;

/** Unpin for a pinned task, else Pin. */
export const pinWords = (pinned: boolean) => (pinned ? TASK_MENU_WORDS.unpin : TASK_MENU_WORDS.pin);

/** Mark as read for a task that reads as unread, else Mark as unread. */
export const markWords = (unread: boolean) =>
  unread ? TASK_MENU_WORDS.markRead : TASK_MENU_WORDS.markUnread;

export const settleWords = (task: Pick<Task, "status">) =>
  isActive(task) ? TASK_MENU_WORDS.stopAndArchive : TASK_MENU_WORDS.archive;

export const settleNote = (task: Pick<Task, "status">) =>
  isActive(task) ? TASK_MENU_WORDS.stopAndArchiveNote : TASK_MENU_WORDS.archiveNote;

/**
 * A chat, told from another under its key: one it was reset to. On the engine its session is its key,
 * which one kept from the last connection may not have.
 */
export const chatIs = ({ key, sessionId }: Pick<Task, "key" | "sessionId">) =>
  sessionId === null || sessionId === key ? key : `${key} ${sessionId}`;

/** What settling it now does, and to which run. */
export const settleIs = (task: Pick<Task, "status" | "running">) =>
  `${settleNote(task)} ${task.running?.turnId ?? ""}`;

export type TaskQuestion = { title: string; body: string[]; confirm: string };

export function stopAndSettleQuestion(
  title: string,
  botName: string,
  waiting = 0,
  /** The draft in this chat's box goes to another bot. */
  apart = false,
): TaskQuestion {
  const body = [`${botName} is still working on this task. Settling it will stop this run.`];
  const [messages, go, appear] =
    waiting === 1
      ? ["Your waiting message", "goes", "appears"]
      : [`Your ${waiting} waiting messages`, "go", "appear"];
  if (waiting > 0)
    body.push(
      apart
        ? `Your draft stays in the message box. ${messages} ${appear} above it.`
        : `${messages} ${go} back into this chat's message box.`,
    );
  return {
    title: `Stop and settle “${title}”?`,
    body,
    confirm: "Stop and settle",
  };
}

/** First in that question where it is asked again, as it said other apps. */
export const APPS_CHANGED = "The apps made here have changed since you looked.";
/** Beneath it then, in place of why the engine refused the delete as it was first asked. */
export const CHECK_APPS = "Check what goes, then delete again.";
/** The question before deleting a task (F-278); `active` when its run is stopped first. */
export function deleteQuestion(
  title: string,
  botName: string,
  active: boolean,
  /** On the engine, the machine the task is on. */
  on?: string,
  /** How many apps made in it nobody saved: they go with it, and a saved one stays. Null: not known. */
  unsavedApps: number | null = 0,
  /** It is another person's chat, whose apps were theirs to save. */
  theirs = false,
  recording = false,
  /** Its bot's move here from another computer hasn't ended. */
  arriving = false,
): TaskQuestion {
  const apps =
    unsavedApps === null
      ? `Apps made here that ${theirs ? "haven't been saved" : "you haven't saved"} may go too.`
      : unsavedApps === 1
        ? `1 app made here that ${theirs ? "hasn't been saved" : "you haven't saved"} goes too, with everything kept in it.`
        : `${unsavedApps} apps made here that ${theirs ? "haven't been saved" : "you haven't saved"} go too, with everything kept in them.`;
  // The engine keeps copies of a chat's files, and the bot's notes on it: both go at once. The files
  // they are copies of stay where they are, which "Clawtrate's copies" says.
  const goes =
    on === undefined
      ? `This removes the task and its conversation from the gateway. It can't be undone. What ${botName} saved to memory during it stays.`
      : `This removes the task, its conversation and ${botName}'s notes on it from ${on}, with Clawtrate's copies of the files sent in it. It can't be undone. Anything else ${botName} saved to its memory or folder stays.`;
  return {
    title: `Delete “${title}”?`,
    body: [
      goes,
      ...(arriving
        ? [
            `${botName} hasn't finished moving here. The original of this task, on the computer ${botName} came from, goes too once it has. It may be gone already.`,
          ]
        : []),
      ...(unsavedApps !== 0 ? [`${apps} Saved apps stay in Apps.`] : []),
      ...(recording ? ["Your Dictate recording in this task goes too."] : []),
      ...(active ? ["Its run is stopped first."] : []),
    ],
    confirm: "Delete",
  };
}

/** What a task action did, as it is announced. */
export const TASK_SAID = {
  archived: (title: string) => `Settled “${title}”`,
  deleted: (title: string) => `Deleted ${title}.`,
  restored: (title: string) => `Reopened ${title}.`,
  renamed: (label: string) => `Renamed to ${label}.`,
  pinned: (title: string) => `Pinned ${title}.`,
  unpinned: (title: string) => `Unpinned ${title}.`,
  /** A Regenerate whose model wrote the name the task already has. */
  nameFits: "The name already fits this task.",
  /** The gateway's archive stopped a run that started while the archive was on its way. */
  stoppedByArchive: "Settled. A run that had just started was stopped.",
} as const;

/** What a refused action failed to do, as "Couldn't …" says it. */
export const TASK_FAILED = {
  archive: (title: string) => `settle ${title}`,
  restore: (title: string) => `reopen ${title}`,
  pin: (pinned: boolean) => (pinned ? "pin it" : "unpin it"),
  mark: (unread: boolean) => (unread ? "mark it unread" : "mark it read"),
  regenerate: "regenerate the name",
} as const;

/** On the iPhone, how long the line after an action stays, with its Undo: then it goes. */
export const NOTICE_MS = 8000;

/**
 * How long the rail's notice stays, unheld: longer with a way on to reach (Undo, Open), shorter
 * as a line alone. Hovered or focused, it stays; let go, it starts again.
 */
export const RAIL_NOTICE_MS = { action: 6800, alone: 2800 } as const;

/** A refusal in the notice's words. */
export function couldnt(what: string, failure: unknown): string {
  const message = failure instanceof Error ? failure.message : String(failure);
  // It may have worked: only the engine's own words are true then.
  return unsure(failure) ? message : `Couldn't ${what}. ${message}`;
}

/**
 * Why the circle settles nothing on a task with something running, queued or waiting: only the
 * menu's "Stop and settle…" ends a run. Nothing failed, so it is said plainly, without a name.
 */
export const SETTLE_BUSY = ACTIVE_RUN_MESSAGE;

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
  /** The row at the end of the list that shows the next page. */
  older: (left: number) =>
    left > 0 ? `Show ${Math.min(left, MAX_ARCHIVED_LISTED)} more` : "Show more",
  /** The circle at a task row's left that settles it. */
  control: (title: string) => `Settle ${title}`,
  /** The circle's tooltip. */
  tip: TASK_MENU_WORDS.archive,
} as const;
