import {
  historyHoldsRow,
  lastRunFailed,
  seenThroughQuietTail,
  seenThroughSessionNotice,
  seenThroughSkillNote,
  seenThroughUpdateNotice,
  updateNoticeScope,
  waitsForPerson,
  type Bot,
  type BotHome,
  type ClawtrateState,
  type Task,
} from "@clawtrate/core";
import { transcriptInSync } from "./live-flags.ts";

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

// The last words of a streaming reply can arrive without a new timestamp.
export const unreadKey = (task: Task, home: string | undefined) =>
  JSON.stringify([
    "unread",
    home,
    task.key,
    task.sessionId,
    task.unreadMarker,
    task.updatedAt,
    task.readThrough,
  ]);

/** Oldest listed activity first. A completed task can still have a post waiting in Needs you. */
export function unreadReplies(
  bots: readonly Bot[],
  state: ClawtrateState | BotHome,
  seen: SeenMap,
  onScreenKey: string | null,
): { bot: Bot; task: Task }[] {
  const replies = [];
  for (const bot of bots) {
    if (!Object.hasOwn(state.tasksByBot, bot.id)) continue;
    for (const task of state.tasksByBot[bot.id]!) {
      // A reply from another bot leaves this task's run status unchanged, even after Stop.
      if (
        task.key === onScreenKey ||
        !isUnread(task, seen) ||
        (task.unreadMarker == null && (task.replyInProgress || task.noMessages)) ||
        (task.cantWrite && (!task.whose || task.unreadMarker == null)) ||
        task.waitsForOthers ||
        task.openRequests?.length ||
        waitsForPerson(task)
      )
        continue;
      if (task.status === "running" || task.status === "queued") {
        // An older engine or a long list can omit openRequests. Wait for the chat in that case.
        const chat = "transcripts" in state ? state.transcripts[task.key] : undefined;
        if (chat && "connection" in state && transcriptInSync(state.connection, chat)) {
          if ([...chat.questions, ...chat.approvals].some((card) => card.status === "pending"))
            continue;
        } else if (!task.openRequests) continue;
      }
      replies.push({ bot, task });
    }
  }
  return replies.sort((a, b) => (a.task.updatedAt ?? Infinity) - (b.task.updatedAt ?? Infinity));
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

export type HiddenTask = Pick<Task, "key" | "updatedAt"> & { onCall?: boolean };

/**
 * A task may be both waiting and unread, but gets only one place on the badge, and another person's
 * chat none while it waits for someone else.
 */
export function badgeCount(
  tasksByBot: Record<string, Task[]>,
  seen: SeenMap,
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
          : isUnread(task, seen);
      if (waitsForPerson(task) || (unread && !quietOnCall(task, calling))) count += 1;
    }
  }
  return count;
}

/** No local reads: unread is the gateway's alone. */
const NOTHING_SEEN: SeenMap = Object.freeze({}) as SeenMap;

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
