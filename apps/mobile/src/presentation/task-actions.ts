// What touching and holding a task offers on iPhone, apart from how it is drawn: the desktop's
// menu as packages/ui/src/task-menu.ts decides it (pins on the engine); its words;
// what a row shows while a rename is on its way; whether a sheet still belongs to the gateway it
// was opened for and to the same session of its task; and what follows a task leaving the list
// (F-022, F-056, F-277, F-278, F-424, F-715); and the circle that settles a task (#3602).
// components/TaskActions.tsx draws it. Pure, so the unit tests cover it.

import {
  type ArchivedTask,
  type Bot,
  type ConnectionState,
  type GatewayStamp,
  type Task,
} from "@clawtrate/core";
import {
  archivedMenuItems,
  isActive,
  linkOffered,
  markWords,
  pinWords,
  SETTLED_WORDS,
  settleNote,
  settleWords,
  TASK_MENU_WORDS,
  taskMenuItems,
  type ArchivedMenuItem,
} from "../../../../packages/ui/src/task-menu.ts";
import type { ChatMenuRow } from "./chat-menu.ts";

/** What a listed task's sheet offers here, in the desktop's order. */
export type HeldTaskAction =
  | "beside"
  | "rename"
  | "regenerate"
  | "pin"
  | "mark"
  | "copy"
  | "archive"
  | "delete";

/**
 * Copy link is available for a conversation the gateway lists, including on read access.
 * Regenerate name follows Rename on the engine (`engine`, the connection's own word), as on the
 * desktop: every task there is one Clawtrate made, and its session is its id. Pin and Unpin are
 * offered on the engine where the connection writes. A bot's main row offers only Copy link.
 * With a team, a Member is offered no Rename, Pin or Settle on a chat that isn't theirs
 * (`cantChange`), and no Delete on any (`cantDelete`): the engine would refuse them.
 */
export function heldTaskActions(
  task: Task,
  writes: boolean,
  liveWrite: boolean,
  listed: readonly Task[],
  engine: boolean,
): HeldTaskAction[] {
  return taskMenuItems(task, writes && !task.isMain).flatMap<HeldTaskAction>((item) => {
    if (task.cantDelete && item === "delete") return [];
    if (task.cantChange && (item === "rename" || item === "pin" || item === "archive")) return [];
    if (item === "rename" && engine && liveWrite && task.sessionId) return ["rename", "regenerate"];
    if ((item === "pin" && !engine) || (item === "copy" && !linkOffered(task, listed))) return [];
    return [item];
  });
}

/** A choice's words on the sheet. */
export function heldTaskWords(action: HeldTaskAction, task: Task, unread: boolean): string {
  switch (action) {
    case "beside":
      return "Open beside";
    case "rename":
      return TASK_MENU_WORDS.rename;
    case "regenerate":
      return TASK_MENU_WORDS.regenerate;
    case "pin":
      return pinWords(task.pinned === true);
    case "mark":
      return markWords(unread);
    case "copy":
      return TASK_MENU_WORDS.copyLink;
    case "archive":
      return settleWords(task);
    case "delete":
      return TASK_MENU_WORDS.delete;
  }
}

/**
 * A choice as VoiceOver's custom action names it: the sheet's words, and for a Settle that asks
 * nothing, what the menu says under it, since an action has no line of its own.
 */
export function spokenTaskWords(action: HeldTaskAction, task: Task, unread: boolean): string {
  return action === "archive" && !isActive(task)
    ? `${settleWords(task)}: ${lowerFirst(settleNote(task))}`
    : heldTaskWords(action, task, unread);
}

export type TaskSheet = {
  title: string;
  message?: string;
  options: string[];
  cancelButtonIndex: number;
  destructiveButtonIndex?: number;
  disabledButtonIndices?: number[];
};

const TASK_SYMBOLS: Record<Exclude<HeldTaskAction, "pin" | "mark">, string> = {
  beside: "rectangle.split.2x1",
  rename: "pencil",
  regenerate: "arrow.triangle.2.circlepath",
  copy: "link",
  archive: "checkmark.circle",
  delete: "trash",
};

const taskSymbol = (action: HeldTaskAction, task: Task, unread: boolean) =>
  action === "pin"
    ? task.pinned === true
      ? "pin.slash"
      : "pin"
    : action === "mark"
      ? unread
        ? "message"
        : "message.badge"
      : TASK_SYMBOLS[action];

/**
 * The system's context menu for a held task: its whole title, then the choices with their
 * symbols, Delete destructive. Under Settle, the desktop's note: where the task goes, or, while
 * something runs, that settling ends it.
 */
export function taskMenu(
  task: Task,
  actions: HeldTaskAction[],
  unread: boolean,
  regenerating = false,
): { title: string; rows: ChatMenuRow[] } {
  return {
    title: task.title,
    rows: actions.map((action) => ({
      id:
        action === "mark"
          ? unread
            ? "task:mark-read"
            : "task:mark-unread"
          : action === "pin" && task.pinned
            ? "task:unpin"
            : action === "archive" && isActive(task)
              ? "task:stop-archive"
              : `task:${action}`,
      title: heldTaskWords(action, task, unread),
      symbol: taskSymbol(action, task, unread),
      ...(action === "archive" && { subtitle: settleNote(task) }),
      ...(action === "delete" && { destructive: true as const }),
      ...(action === "regenerate" && regenerating && { disabled: true as const }),
    })),
  };
}

const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/**
 * A settled task's choices: Reopen and Delete where the connection writes. With a team, a Member
 * has no Reopen of a chat that isn't theirs (`cantChange`), and no Delete (`cantDelete`).
 */
export const archivedTaskActions = (task: ArchivedTask, writes: boolean): ArchivedMenuItem[] =>
  archivedMenuItems(writes).filter((action) =>
    action === "restore" ? !task.cantChange : !task.cantDelete,
  );

export const archivedTaskWords = (action: ArchivedMenuItem) =>
  action === "restore" ? TASK_MENU_WORDS.restore : TASK_MENU_WORDS.delete;

/** The sheet for a settled task: its title, then Reopen and Delete. */
export function archivedSheet(task: ArchivedTask, actions: ArchivedMenuItem[]): TaskSheet {
  const destructive = actions.indexOf("delete");
  return {
    title: task.title,
    message: SETTLED_WORDS.group,
    options: [...actions.map(archivedTaskWords), W.cancel],
    cancelButtonIndex: actions.length,
    ...(destructive >= 0 ? { destructiveButtonIndex: destructive } : {}),
  };
}

/** The phone's own words around the desktop's. */
export const TASK_ACTION_WORDS = {
  cancel: TASK_MENU_WORDS.cancel,
  save: "Save",
  renameTitle: "Rename task",
  name: "Name",
  /** The desktop's Rename dialog says what a new name changes. */
  renameBody: "The new name shows in the list and at the top of the conversation.",
  empty: "Name is empty.",
  /** A choice made after the list it came from was read on another gateway (core's words). */
  connectionChanged:
    "The connection changed since this screen was read, so nothing was sent. Look again, then try again.",
  /** A choice made on a task that is no longer the one it was made on. */
  taskChanged:
    "This task changed since it was shown, so nothing was sent. Look again, then try again.",
  deleteFailed: (title: string) => `delete ${title}`,
  /** A deleted task's draft the store didn't let go of: tried again, then left to the next save. */
  draftKept: (title: string) =>
    `Couldn't remove what was typed in ${title} from this iPhone. Trying again.`,
  draftKeptAgain: (title: string) =>
    `Couldn't remove what was typed in ${title} from this iPhone. It goes when this iPhone next saves a draft.`,
  renameFailed: (title: string) => `rename ${title}`,
  regeneratingName: "Regenerating name",
  nameUnchanged: "The name already fits this task.",
  nameTimedOut: "Clawtrate couldn't confirm a new name in time.",
  newMainFailed: (botName: string) => `start a task for ${botName}`,
  archivedOpen: (botName: string) => `Show ${botName}'s settled tasks`,
  dismiss: "Dismiss",
  tryAgain: "Try again",
} as const;
const W = TASK_ACTION_WORDS;

/**
 * Whether a sheet opened on `opened` still belongs to the connection: the same target, and no
 * other gateway named on it. While a reconnect has the gateway say who it is again, it stays; a
 * write from it then carries the stamp it was opened with, which core refuses anywhere else.
 */
export function stillOn(
  opened: GatewayStamp,
  connection: Pick<ConnectionState, "gatewayId" | "target">,
): boolean {
  return (
    connection.target === opened.target &&
    (opened.gatewayId === null ||
      connection.gatewayId === null ||
      connection.gatewayId === opened.gatewayId)
  );
}

/** A rename this phone sent: the row shows the new name at once. */
export type Renaming = {
  key: string;
  /** The session renamed: another under the same key keeps its own title. */
  sessionId: string | null;
  /** The name as the gateway takes it: one line, trimmed. */
  label: string;
  /** The title the list had when the rename was sent. */
  from: string;
  status: "sending" | "sent";
};

/** A name as the gateway keeps it (core's `taskLabel` without its checks). */
export const asLabel = (value: string) => value.replace(/\s+/g, " ").trim();

/**
 * The title a row shows: while a rename is on its way, its new name; once the gateway took it,
 * still that name until the list's title moves off the one it had, to that name or to a rename
 * made elsewhere since. Only for the session renamed.
 */
export function shownTitle(task: Task, renames: readonly Renaming[]): string {
  const renaming = renames.find((each) => each.key === task.key);
  if (!renaming || renaming.sessionId !== task.sessionId) return task.title;
  if (renaming.status === "sending") return renaming.label;
  return task.title === renaming.from ? renaming.label : task.title;
}

/** The renames whose names the list has caught up with are let go. */
export function pendingRenames(renames: readonly Renaming[], tasks: readonly Task[]): Renaming[] {
  const kept = renames.filter((each) => {
    if (each.status === "sending") return true;
    const task = tasks.find((one) => one.key === each.key);
    return task !== undefined && task.title === each.from;
  });
  return kept.length === renames.length ? (renames as Renaming[]) : kept;
}

/**
 * Whether the bot's Main follows once `key` has gone from its list (F-424): when the bot is left
 * without a task, which the gateway makes once however many devices ask; never where the engine
 * would refuse the person a new main chat (`cantStartMain`), which they never asked for.
 */
export function mainFollows(
  bot: Pick<Bot, "cantStartMain">,
  tasks: readonly Task[],
  key: string,
): boolean {
  return !bot.cantStartMain && tasks.every((task) => task.key === key);
}

/** The archived tasks still shown: one this phone deleted or restored goes at once (`archivedAt`). */
export function shownArchived(
  tasks: readonly ArchivedTask[],
  gone: ReadonlyMap<string, number | null>,
): ArchivedTask[] {
  return tasks.filter((task) => !gone.has(task.key) || gone.get(task.key) !== task.archivedAt);
}

/**
 * What stays gone after an Archived read: a row the read no longer lists has left the group, so a
 * later archive of its task shows, also one with no time.
 */
export function stillGone(
  gone: ReadonlyMap<string, number | null>,
  read: readonly ArchivedTask[],
): ReadonlyMap<string, number | null> {
  const kept = [...gone].filter(([key]) => read.some((task) => task.key === key));
  return kept.length === gone.size ? gone : new Map(kept);
}

/**
 * The task a sheet, a question or a rename was opened on, as it was then: its session, whether it
 * was archived, and whether its run was active, which is what Delete's and Stop and archive's
 * questions say.
 */
export type HeldTask = {
  key: string;
  sessionId: string | null;
  archived: boolean;
  active: boolean;
};

export const heldListed = (task: Task): HeldTask => ({
  key: task.key,
  sessionId: task.sessionId,
  archived: false,
  active: isActive(task),
});

export const heldArchived = (task: ArchivedTask): HeldTask => ({
  key: task.key,
  sessionId: task.sessionId,
  archived: true,
  active: false,
});

/**
 * Whether the task is still the one a choice was made on: the same session, archived or not as it
 * was, and, for a question that said whether its run is stopped first (`active`), the same answer.
 * An archived task listed again was restored, and one the Archived group, once read, no longer
 * has under that session is another.
 */
export function sameTask(
  held: HeldTask,
  listed: readonly Task[],
  archived: readonly ArchivedTask[] | null,
  options: { active?: boolean } = {},
): boolean {
  const live = listed.find((task) => task.key === held.key);
  if (held.archived) {
    if (live) return false;
    const row = archived?.find((task) => task.key === held.key);
    return archived === null || (row !== undefined && row.sessionId === held.sessionId);
  }
  return (
    live !== undefined &&
    live.sessionId === held.sessionId &&
    (options.active !== true || isActive(live) === held.active)
  );
}

/** After a confirmed delete: the deleted session is gone, unless the key's row is another session now. */
export const replacedSince = (held: HeldTask, listed: readonly Task[]): boolean =>
  listed.some((task) => task.key === held.key && task.sessionId !== held.sessionId);

/** How long a row stays checked after its circle is tapped, so a second tap takes it back. */
export const SETTLE_HOLD_MS = 1500;

/**
 * The circle at a task row's left: none where the task can't be settled (a bot's Main, read-only),
 * the working ring while something runs, is queued or waits, checked once tapped, else open.
 */
export type SettleCircle = "open" | "checked" | "busy";

export function settleCircle(
  task: Task,
  offered: readonly HeldTaskAction[],
  checked: boolean,
): SettleCircle | null {
  if (!offered.includes("archive")) return null;
  if (checked) return "checked";
  return isActive(task) ? "busy" : "open";
}
