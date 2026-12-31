import { listedTasks } from "./gateway-bot.ts";
import {
  seenThroughQuietTail,
  seenThroughSessionNotice,
  seenThroughSkillNote,
  seenThroughUpdateNotice,
} from "./mapping.ts";
import { connectionEnded } from "./other-computer.ts";
import { historyHoldsRow } from "./quiet-lines.ts";
import { lastRunFailed, waitsForPerson } from "./service-waits.ts";
import type { ClawtrateState, Task } from "./types.ts";
import { updateNoticeScope } from "./update-notice.ts";

/**
 * When this viewer last read each task, as the task's activity time at that
 * moment. A repeated mark can advance past the message clock, so keep it separately.
 */
type Seen = number | { at: number; marker: number };
export type SeenMap = Record<string, Seen>;

export const seenAt = (read: Seen | undefined) => (typeof read === "number" ? read : read?.at);

export function unseen(task: Task, seen: SeenMap): boolean {
  const at = seenAt(seen[task.key]);
  return at === undefined || (task.updatedAt ?? 0) > at;
}

export function isUnread(task: Task, seen: SeenMap): boolean {
  if (!task.unread) return false;
  const read = seen[task.key];
  const marker = typeof read === "number" ? undefined : read?.marker;
  return unseen(task, seen) || (task.unreadMarker ?? undefined) !== marker;
}

/** Record that the viewer has read a task as of its current activity. */
export function markSeen(seen: SeenMap, task: Task): SeenMap {
  if (task.replyInProgress) return seen;
  const at = task.updatedAt ?? 0;
  const marker = task.unreadMarker;
  const read = seen[task.key];
  if (marker == null) return read === at ? seen : { ...seen, [task.key]: at };
  if (typeof read === "object" && read.at === at && read.marker === marker) return seen;
  return { ...seen, [task.key]: { at, marker } };
}

/** The person's words and the reply stay quiet. A failure or a request still needs attention. */
export const quietOnCall = (task: Task, calling: string | null) =>
  task.key === calling && !lastRunFailed(task) && !waitsForPerson(task);

export type HiddenTask = Pick<Task, "key" | "updatedAt"> & {
  onCall?: boolean;
  /** It turned unread since, so its turning read again is somebody reading it elsewhere. */
  unread?: boolean;
};

/**
 * A task may be both waiting and unread, but gets only one place on the badge, and another person's
 * chat none while it waits for someone else.
 */
export function badgeCount(
  tasksByBot: Record<string, Task[]>,
  /** Null when only another window knows what was read. Requests still count. */
  seen: SeenMap | null,
  onScreenKey: string | null,
  atHide: HiddenTask | null = null,
  /** The task this window has a call on: its replies are heard, hidden or not. */
  calling: string | null = null,
): number {
  let count = 0;
  for (const tasks of Object.values(tasksByBot)) {
    for (const task of tasks) {
      if (task.key === onScreenKey) continue;
      if (task.cantWrite && task.waitsForOthers && !waitsForPerson(task)) continue;
      const unread =
        task.key === atHide?.key
          ? (task.updatedAt ?? 0) > (atHide.updatedAt ?? 0) ||
            // A failure can leave the person's spoken message as the last message.
            (atHide.onCall === true && lastRunFailed(task))
          : seen !== null && isUnread(task, seen);
      if (waitsForPerson(task) || (unread && !quietOnCall(task, calling))) count += 1;
    }
  }
  return count;
}

/** No local reads: unread is the gateway's alone. */
const NOTHING_SEEN: SeenMap = Object.freeze({}) as SeenMap;

/** What a window knows of the computer in use, as `badgeCount` takes it. */
export type WindowSees = {
  /** The gateway's own bot, while the person keeps it open (`listedTasks`). */
  kept: string | null;
  seen: SeenMap;
  onScreenKey: string | null;
  atHide: HiddenTask | null;
  calling: string | null;
};

const ended = ({ connection }: ClawtrateState) =>
  connection.error?.code === "DEVICE_SESSION_ENDED" || connectionEnded(connection);

/** Whether the list of the computer in use is its own, read since it connected. */
const listRead = ({ connection, discovery: { tasksRead } }: ClawtrateState): boolean =>
  connection.status === "connected" &&
  connection.gatewayId !== null &&
  tasksRead?.gatewayId === connection.gatewayId &&
  tasksRead.target === connection.target &&
  tasksRead.connectedAt === connection.connectedAt;

/**
 * The computers whose list is told by now, each for itself: one that is away holds up no other, and
 * one just back counts for nothing while it still shows what it had before.
 */
const told = (state: ClawtrateState) =>
  state.botHomes?.filter(
    (home) =>
      !home.ended && home.connected && (home.current ? listRead(state) : home.tasksRead === true),
  );

/**
 * The number on the app's icon: the chats that wait for the person or are unread, on each computer
 * whose list is told (`told`). Only tasks of the bots the sidebar lists (F-562): a count always has
 * something to open.
 */
export function appBadge(
  state: ClawtrateState,
  { kept, seen, onScreenKey, atHide, calling }: WindowSees,
): number {
  const here = () => badgeCount(listedTasks(state, kept), seen, onScreenKey, atHide, calling);
  const homes = told(state);
  if (!homes) return ended(state) ? 0 : here();
  // Bot and chat keys can be the same on two computers. Only this one has the window's read marks.
  let count = 0;
  for (const home of homes) {
    count += home.current
      ? here()
      : badgeCount(listedTasks(home), home.canOperate === false ? null : NOTHING_SEEN, null);
  }
  return count;
}

/** While no list is ready, keep only counts from computers that can still return. */
export function countsWithoutWindow(
  state: ClawtrateState,
  previous: ReadonlyMap<string, number>,
): Map<string, number> {
  const counts = new Map<string, number>();
  const homes = told(state);
  if (!homes) {
    const id = state.botHomeId ?? "";
    if (ended(state)) return counts;
    if (listRead(state) && state.connection.canOperate)
      counts.set(id, badgeCount(listedTasks(state), NOTHING_SEEN, null));
    else if (previous.has(id)) counts.set(id, previous.get(id)!);
    return counts;
  }
  for (const home of homes) {
    const canOperate = home.current ? state.connection.canOperate : home.canOperate;
    const tasks = listedTasks(home.current ? state : home);
    counts.set(home.id, badgeCount(tasks, canOperate === false ? null : NOTHING_SEEN, null));
  }
  if (!counts.size) {
    for (const home of state.botHomes!) {
      if (!home.ended && previous.has(home.id)) counts.set(home.id, previous.get(home.id)!);
    }
  }
  return counts;
}

/** What that count is made of, each by its identity: nothing of a chat's own words is in it. */
export const countedFrom = (state: ClawtrateState): unknown[] => [
  ...[
    listRead(state),
    state.connection.canOperate,
    state.botHomeId,
    ended(state),
    !!state.botHomes,
  ],
  ...[state.bots, state.tasksByBot, state.showGatewayBot],
  ...(state.botHomes?.flatMap((home) => [
    home.id,
    home.current,
    home.connected,
    home.ended,
    home.tasksRead,
    home.canOperate,
    ...(!home.current && home.connected && home.tasksRead ? [home.bots, home.tasksByBot] : []),
  ]) ?? []),
];

/**
 * What this viewer read, for unread. On a connection that writes, nothing: the gateway's word
 * alone. On a read-only one, its own memory, past the quiet lines that are all that came since
 * (F-560, F-590, #1061): a skill note, an update line or the gateway's notice that a task changed
 * alone doesn't make a task unread. Only a history read after the list held the task's row says
 * so (`historyHoldsRow`), or a read of its last rows for that row (`quietTails`). A run that
 * failed is news whether or not it wrote a row, so a failed task is passed nothing.
 */
export function unreadSeenOf(
  seen: SeenMap,
  gatewayOwnsUnread: boolean,
  state: Pick<
    ClawtrateState,
    "bots" | "tasksByBot" | "transcripts" | "connection" | "openclawUpdating" | "quietTails"
  >,
): SeenMap {
  if (gatewayOwnsUnread) return NOTHING_SEEN;
  const scope = updateNoticeScope(state);
  const updates = Boolean(scope.updated?.length) && scope.mainKey !== null;
  let next: SeenMap | null = null;
  for (const each of Object.values(state.tasksByBot).flat()) {
    if (lastRunFailed(each)) continue;
    // A skill note by itself doesn't mark a task unread (F-560), nor does an update line (F-590),
    // nor the gateway's notice that a task changed (#1061).
    const loaded = state.transcripts[each.key];
    const transcript = historyHoldsRow(each, loaded) ? loaded : undefined;
    const read = seen[each.key];
    const at = seenAt(read);
    const pastSkills = seenThroughSkillNote(each, at, transcript, scope);
    const pastNotes = seenThroughSessionNotice(each, pastSkills, transcript, scope);
    const pastLines = updates
      ? seenThroughUpdateNotice(each, pastNotes, transcript, scope)
      : pastNotes;
    const through = seenThroughQuietTail(
      each,
      pastLines,
      state.quietTails?.[each.key],
      scope.gatewayId,
    );
    if (through !== undefined && through !== at)
      (next ??= { ...seen })[each.key] =
        typeof read === "object" ? { ...read, at: through } : through;
  }
  return next ?? seen;
}
