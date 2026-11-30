// System notifications on the desktop (docs/design/notifications.md): when a bot finishes or waits
// for the person, and they aren't looking at it. Made from the state the host already holds, by
// comparing each state with the one before: a task notifies when its status moves, never while it
// stays. Nothing is asked of the gateway and nothing leaves the device. A notification is drawn by
// the system outside the app, on a locked screen too, so it carries no words of a bot or of a
// gateway: the bot's name, the task's name and one of four fixed sentences. Quiet hours hold
// every notification back by the wall clock; when they end, what still waits on the person is
// said, read from the state then. A task's own setting takes precedence over its bot's switch.

import { MAX_LISTED_TASKS } from "./state-bounds.ts";
import type { ClawtrateState, ReadStamp, Task } from "./types.ts";

/** The longest title or task name a notification carries, in characters; a longer one is cut with "…". */
export const MAX_NOTICE_LINE_CHARS = 120;
/** The longest body, in characters: the task's name, a line break and the longest sentence. */
export const MAX_NOTICE_BODY_CHARS = 144;
/** Notifications the host keeps for their choice at once; the oldest is closed first. */
export const MAX_NOTICES_SHOWN = 16;
/** "Finished." notices waiting to see whether the task asks or fails at once. */
export const MAX_NOTICES_HELD = 16;
/** Bots switched off kept on this device. */
export const MAX_NOTIFICATIONS_OFF = 64;
/** The longest bot id a switch is kept for, in characters, as the bridge takes one. */
export const MAX_NOTIFY_BOT_ID_CHARS = 128;
/**
 * Tasks with their own notification setting kept on this device. Each is set by hand, one task
 * at a time: far more than a person keeps, and the file stays small.
 */
export const MAX_TASK_NOTIFY_CHOICES = 64;
/** The longest gateway identity a task's own setting is kept for, in characters. */
export const MAX_NOTIFY_GATEWAY_ID_CHARS = 128;
/** The longest task key, or session id, a task's own setting is kept for, in characters. */
export const MAX_NOTIFY_TASK_ID_CHARS = 256;
/** One task's own setting in the file, past its three ids: `{"gateway":"","key":"","session":"","on":false},`. */
const TASK_CHOICE_BYTES = 49;
/** Quiet hours in the file, at their longest: `,"quiet":{"on":false,"from":{"hour":23,"minute":59},"to":{"hour":23,"minute":59}}`. */
const QUIET_BYTES = 84;
/**
 * The largest file of switches, in bytes after encoding, read or written: `MAX_NOTIFICATIONS_OFF`
 * ids of `MAX_NOTIFY_BOT_ID_CHARS` with their quotes and commas, quiet hours, and
 * `MAX_TASK_NOTIFY_CHOICES` tasks' own settings with their ids at their longest (plain characters
 * only, so nothing in an id is escaped), and the brackets and names around them.
 */
export const MAX_NOTIFICATION_FILE_BYTES =
  MAX_NOTIFICATIONS_OFF * (MAX_NOTIFY_BOT_ID_CHARS + 3) +
  QUIET_BYTES +
  MAX_TASK_NOTIFY_CHOICES *
    (MAX_NOTIFY_GATEWAY_ID_CHARS + 2 * MAX_NOTIFY_TASK_ID_CHARS + TASK_CHOICE_BYTES) +
  32;
/**
 * How long the desktop host waits for the saved switches at start, in milliseconds; past it the
 * defaults stand for this launch (every bot on).
 */
export const MAX_NOTIFICATION_READ_MS = 3_000;
/** How long a "Finished." waits to give way to a question, an approval or a failure of its task. */
export const NOTICE_SETTLE_MS = 1_500;

export type NoticeEvent = "finished" | "question" | "approval" | "failed";

/**
 * What choosing a notification opens: the task, on the gateway it came from, and its card. The
 * task is named by its key and its session's id, so a key that now belongs to another
 * conversation opens nothing.
 */
export type NoticeTarget = {
  gatewayId: string;
  botId: string;
  taskKey: string;
  sessionId: string;
  card: "question" | "approval" | null;
};

export type TaskNotice = NoticeTarget & { event: NoticeEvent; title: string; body: string };

/** A time of day on this device's wall clock: an hour (0 to 23) and a minute (0 to 59). */
export type ClockTime = { hour: number; minute: number };

/** Quiet hours: from `from` until `to` on this device's clock, spanning midnight when `from` is later. */
export type QuietHours = { on: boolean; from: ClockTime; to: ClockTime };

/** Off, from 22:00 to 08:00 once turned on. */
export const QUIET_HOURS_DEFAULT: QuietHours = {
  on: false,
  from: { hour: 22, minute: 0 },
  to: { hour: 8, minute: 0 },
};

/** A task's own notification setting, as a person chooses it: its bot's own, on or off. */
export type TaskNotify = "bot" | "on" | "off";

/** A task, on the gateway it was read from: by the gateway's identity, its key and its session. */
export type NotifyTask = { gatewayId: string; taskKey: string; sessionId: string };

/** A task's own setting kept on this device: On or Off, over its bot's switch. */
export type TaskNotifyChoice = NotifyTask & { on: boolean };

/** What the person is looking at, and what they switched off. */
export type NoticeView = {
  /** The bot whose conversation is on screen, or null. */
  onScreenBot: string | null;
  /** The app's window has the keyboard. */
  focused: boolean;
  /** Bots whose Notifications switch is off on this device. */
  off: readonly string[];
  /** Tasks with their own setting on this device, over their bot's switch. */
  tasks?: readonly TaskNotifyChoice[];
  /** Quiet hours are in force: nothing is shown. */
  quiet?: boolean;
};

/** The system's answer for Clawtrate: not asked yet (or not known), showing them, or off. */
export type SystemNotifications = "unknown" | "on" | "off";

export type NotificationsSnapshot = {
  off: string[];
  system: SystemNotifications;
  /** Where the system's own switch is: the words differ (`NotificationsRow`). */
  platform: "darwin" | "win32" | "other";
  quiet: QuietHours;
  /** The tasks' own settings, of every gateway: the interface draws one only for the gateway now. */
  tasks: TaskNotifyChoice[];
};

/**
 * The desktop host's notifications, as the interface uses them (`ClawtrateBridge.notifications`).
 * Absent where the host shows none: the web preview and the iPhone app.
 */
export type DesktopNotifications = {
  get(): Promise<NotificationsSnapshot>;
  setBot(botId: string, on: boolean): Promise<NotificationsSnapshot>;
  setQuiet(quiet: QuietHours): Promise<NotificationsSnapshot>;
  /** A task's own setting; the host takes it only for a task it lists on the connection now. */
  setTask(task: NotifyTask, choice: TaskNotify): Promise<NotificationsSnapshot>;
  subscribe(listener: (snapshot: NotificationsSnapshot) => void): () => void;
  /** The bot whose conversation is on screen, or null. */
  showing(botId: string | null): void;
  /** Each notification the person chose, once. */
  onOpen(listener: (target: NoticeTarget) => void): () => void;
};

export const NOTICE_WORDS = {
  finished: "Finished.",
  approval: "Needs your approval.",
  question: "Has a question for you.",
  failed: "Couldn't finish.",
} as const;

export type NoticeState = Pick<
  ClawtrateState,
  "connection" | "discovery" | "bots" | "tasksByBot" | "showChannelChats" | "showOtherToolSessions"
>;

/** The minute of the day a time is. */
const minuteOf = (time: ClockTime) => time.hour * 60 + time.minute;

/**
 * Whether quiet hours are in force at `now`, by this device's wall clock (F-203): from the start's
 * minute until the end's, across midnight when the start is later. A start equal to the end is
 * none.
 */
export function inQuietHours(quiet: QuietHours, now: Date): boolean {
  const from = minuteOf(quiet.from);
  const to = minuteOf(quiet.to);
  if (!quiet.on || from === to) return false;
  const at = now.getHours() * 60 + now.getMinutes();
  return from < to ? at >= from && at < to : at >= from || at < to;
}

/**
 * The next end of quiet hours after `now`, by the wall clock, in milliseconds: the end's minute
 * today if it is still to come, else tomorrow. Null when there are none (off, or a start equal to
 * the end).
 */
export function quietHoursEnd(quiet: QuietHours, now: Date): number | null {
  if (!quiet.on || minuteOf(quiet.from) === minuteOf(quiet.to)) return null;
  const end = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    quiet.to.hour,
    quiet.to.minute,
  );
  if (end.getTime() <= now.getTime()) end.setDate(end.getDate() + 1);
  return end.getTime();
}

/**
 * Whether a task notifies by the person's settings (F-367): its own On or Off, chosen on this
 * gateway for this very session, else its bot's switch.
 */
export function taskNotifies(
  view: Pick<NoticeView, "off" | "tasks">,
  gatewayId: string,
  botId: string,
  task: { key: string; sessionId: string | null },
): boolean {
  const own = view.tasks?.find(
    (each) =>
      each.gatewayId === gatewayId &&
      each.taskKey === task.key &&
      each.sessionId === task.sessionId,
  );
  return own ? own.on : !view.off.includes(botId);
}

/**
 * A name as a notification carries it: every format character (direction overrides and
 * isolates, zero-width marks) removed, control characters and line breaks made spaces, spaces
 * collapsed, cut to `max` characters with "…"; null when nothing is left.
 */
export function noticeName(text: string, max = MAX_NOTICE_LINE_CHARS): string | null {
  const line = text
    .replace(/\p{Cf}/gu, "")
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!line) return null;
  const chars = Array.from(line);
  return chars.length <= max ? line : `${chars.slice(0, max - 1).join("")}…`;
}

/** The event a task's move from `before` to `after` is, or null: one per move, none while it stays. */
export function noticeEvent(before: Task, after: Task): NoticeEvent | null {
  if (after.status === "waiting") {
    if (!after.waitingFor) return null;
    return before.status === "waiting" && before.waitingFor === after.waitingFor
      ? null
      : after.waitingFor;
  }
  if (after.status === "failed") return before.status === "failed" ? null : "failed";
  if (after.status === "done")
    return before.status === "running" || before.status === "waiting" ? "finished" : null;
  return null;
}

/** Whether `read` was a read on the connection open now. */
function readNow(state: NoticeState, read: ReadStamp | null | undefined): boolean {
  const { connection } = state;
  return (
    read != null &&
    read.gatewayId === connection.gatewayId &&
    read.target === connection.target &&
    read.connectedAt === connection.connectedAt
  );
}

/**
 * The gateway whose task rows `state` shows, read on its connection as it is now; null when the
 * rows were kept from an earlier connection, or the app isn't connected to a gateway it knows.
 */
export function rowsReadOn(state: NoticeState): string | null {
  const { connection } = state;
  return connection.status === "connected" &&
    connection.gatewayId !== null &&
    readNow(state, state.discovery.tasksRead)
    ? connection.gatewayId
    : null;
}

/**
 * Whether a chosen notice still names that very task in `state`: on the gateway it came from,
 * its rows read on the connection open now, and its key still holding that session.
 */
export function noticeStillOpens(target: NoticeTarget, state: NoticeState): boolean {
  return (
    rowsReadOn(state) === target.gatewayId &&
    (state.tasksByBot[target.botId]?.some(
      (each) => each.key === target.taskKey && each.sessionId === target.sessionId,
    ) ??
      false)
  );
}

/**
 * The notifications the move from `before` to `after` makes (F-204): one per task whose status
 * moved to an event, while both show task rows read on the same connection of the same gateway;
 * none for a task first seen, a task without a session, a task switched off (its own setting, else
 * its bot's switch, `taskNotifies`), or the bot on screen while the window is focused.
 */
export function noticesBetween(
  before: NoticeState,
  after: NoticeState,
  view: NoticeView,
): TaskNotice[] {
  const gatewayId = rowsReadOn(after);
  const read = after.discovery.tasksRead;
  const readBefore = before.discovery.tasksRead;
  if (
    gatewayId === null ||
    rowsReadOn(before) !== gatewayId ||
    readBefore?.target !== read?.target ||
    readBefore?.connectedAt !== read?.connectedAt
  )
    return [];
  const notices: TaskNotice[] = [];
  for (const [botId, tasks] of Object.entries(after.tasksByBot)) {
    if (view.focused && view.onScreenBot === botId) continue;
    const earlier = before.tasksByBot[botId];
    if (!earlier) continue;
    for (const task of tasks) {
      // Without its session's id, choosing it couldn't prove it opens this very task.
      if (task.sessionId === null) continue;
      if (!taskNotifies(view, gatewayId, botId, task)) continue;
      const was = earlier.find((each) => each.key === task.key);
      if (!was || was.sessionId !== task.sessionId) continue;
      const event = noticeEvent(was, task);
      if (event) notices.push(noticeOf(after, gatewayId, botId, task, task.sessionId, event));
    }
  }
  return notices;
}

/** The notification of `event` for `task`, as `state` names its bot and the task. */
function noticeOf(
  state: NoticeState,
  gatewayId: string,
  botId: string,
  task: Task,
  sessionId: string,
  event: NoticeEvent,
): TaskNotice {
  // A bot's name only from a bot list read on the connection its tasks were read on: else the
  // app's own name, and nothing of another gateway's.
  const named = readNow(state, state.discovery.botsRead);
  const sentence = NOTICE_WORDS[event];
  const name = task.isMain
    ? null
    : noticeName(
        task.title,
        Math.min(MAX_NOTICE_LINE_CHARS, MAX_NOTICE_BODY_CHARS - 1 - sentence.length),
      );
  return {
    event,
    gatewayId,
    botId,
    taskKey: task.key,
    sessionId,
    card: event === "question" || event === "approval" ? event : null,
    title: named
      ? (noticeName(state.bots.find((each) => each.id === botId)?.name ?? "") ??
        noticeName(botId) ??
        "Clawtrate")
      : "Clawtrate",
    body: name ? `${name}\n${sentence}` : sentence,
  };
}

/**
 * What still waits on the person in `state`, as quiet hours end (F-368): one notification for
 * each task waiting for a question or an approval, in rows read on the connection open now, by
 * the same rules as any other (the bot's switch and the task's own setting, the bot on screen
 * in a focused window), at most `MAX_NOTICES_SHOWN`, the most recently changed first. A run that
 * finished or failed meanwhile isn't said: nothing is kept for this, it is read from the state.
 */
export function noticesWaiting(state: NoticeState, view: NoticeView): TaskNotice[] {
  const gatewayId = rowsReadOn(state);
  if (gatewayId === null) return [];
  const waiting: { notice: TaskNotice; at: number }[] = [];
  for (const [botId, tasks] of Object.entries(state.tasksByBot)) {
    if (view.focused && view.onScreenBot === botId) continue;
    for (const task of tasks) {
      if (task.sessionId === null || task.status !== "waiting" || !task.waitingFor) continue;
      if (!taskNotifies(view, gatewayId, botId, task)) continue;
      waiting.push({
        notice: noticeOf(state, gatewayId, botId, task, task.sessionId, task.waitingFor),
        at: task.updatedAt ?? 0,
      });
    }
  }
  return waiting
    .sort((a, b) => b.at - a.at)
    .slice(0, MAX_NOTICES_SHOWN)
    .map((each) => each.notice);
}

/**
 * The gateway whose whole set of tasks `after` has just read, or null: discovery ready on this
 * connection, the read neither partial nor failed, fewer rows than the engine keeps, and neither
 * channel chats nor other tools' sessions hidden from the list, so every task the gateway has is
 * in it and one missing is gone. Only the move to ready says so, once per read.
 */
export function wholeListRead(before: NoticeState | null, after: NoticeState): string | null {
  const gatewayId = rowsReadOn(after);
  const { discovery } = after;
  if (gatewayId === null || discovery.status !== "ready" || discovery.partial) return null;
  if (after.showChannelChats !== true || after.showOtherToolSessions !== true) return null;
  if (before !== null && before.discovery.status === "ready") return null;
  let rows = 0;
  for (const tasks of Object.values(after.tasksByBot)) rows += tasks.length;
  return rows < MAX_LISTED_TASKS ? gatewayId : null;
}

/** The tasks' own settings a whole list read on `gatewayId` keeps: another gateway's, and those it lists. */
export function listedChoices(
  choices: readonly TaskNotifyChoice[],
  state: NoticeState,
  gatewayId: string,
): TaskNotifyChoice[] {
  const listed = new Set<string>();
  for (const tasks of Object.values(state.tasksByBot))
    for (const task of tasks)
      if (task.sessionId !== null) listed.add(JSON.stringify([task.key, task.sessionId]));
  return choices.filter(
    (each) =>
      each.gatewayId !== gatewayId || listed.has(JSON.stringify([each.taskKey, each.sessionId])),
  );
}

/** Whether `task` is listed in `state`, in rows read on the connection open now of its gateway. */
export function notifyTaskListed(task: NotifyTask, state: NoticeState): boolean {
  return (
    rowsReadOn(state) === task.gatewayId &&
    Object.values(state.tasksByBot).some((tasks) =>
      tasks.some((each) => each.key === task.taskKey && each.sessionId === task.sessionId),
    )
  );
}

export type NotifierOptions = {
  view(): NoticeView;
  /**
   * Whether the task's end is still being checked: a failure the gateway marked not to show, whose
   * history is being read to tell a quiet answer from a failure (`ClawtrateClient.outcomePending`).
   */
  settling?(taskKey: string): boolean;
  show(notice: TaskNotice): void;
  setTimer(run: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
};

/**
 * Holds the state before, and shows each notice the next state makes. Only a state an event of
 * the gateway made notifies (`live`): what a list read on connecting, on connecting again or to
 * catch up brought is taken in silently. A "Finished." waits `NOTICE_SETTLE_MS`, and gives way to
 * a question, an approval or a failure of the same task in that time: a run that ends and asks at
 * once makes one notification. While quiet hours are in force (`NoticeView.quiet`) nothing is
 * shown, held or kept: the states are still taken in, so what follows them is compared as ever.
 */
export function createNotifier(options: NotifierOptions) {
  let before: NoticeState | null = null;
  // The gateway the states are of: its address and, once known, its identity.
  let gateway: { url: string | null; id: string | null } | null = null;
  // At most `MAX_NOTICES_HELD`, each until its wait ends or its task's status changes. One whose
  // task's end is still being checked has no timer: it waits for the check (`settling`), on the
  // connection its rows were read on (`read`).
  const held = new Map<
    string,
    { timer: unknown; notice: TaskNotice; read?: NoticeState["discovery"]["tasksRead"] }
  >();
  const release = (key: string) => {
    const entry = held.get(key);
    if (entry === undefined) return;
    if (entry.timer !== null) options.clearTimer(entry.timer);
    held.delete(key);
  };
  // Looked at again when its wait ends: the task switched off or its bot brought on screen
  // meanwhile, quiet hours begun, or the app on another gateway or not connected, and it isn't
  // shown.
  const stillDue = (notice: TaskNotice): boolean => {
    const view = options.view();
    return (
      before !== null &&
      rowsReadOn(before) === notice.gatewayId &&
      !view.quiet &&
      taskNotifies(view, notice.gatewayId, notice.botId, {
        key: notice.taskKey,
        sessionId: notice.sessionId,
      }) &&
      !(view.focused && view.onScreenBot === notice.botId)
    );
  };
  return {
    update(state: NoticeState, live: boolean): void {
      // Another address, or another gateway answering at it: every task is seen anew there, and
      // nothing held from the one before is shown.
      const { gatewayUrl, gatewayId } = state.connection;
      const moved =
        gateway !== null &&
        (gateway.url !== gatewayUrl ||
          (gatewayId !== null && gateway.id !== null && gateway.id !== gatewayId));
      if (moved) {
        for (const key of [...held.keys()]) release(key);
        before = null;
      }
      gateway = { url: gatewayUrl, id: gatewayId ?? (moved ? null : (gateway?.id ?? null)) };
      // A held "Finished." goes the moment its task's status changes at all, whether or not
      // that change notifies and whoever is looking. One whose end was being checked goes with
      // the connection its rows were read on; when the check finds a quiet answer, as the news
      // of the event that ended the run, it is "Finished." now. A failure is a status change: it
      // goes, and the failure makes its own notice below.
      const settled: TaskNotice[] = [];
      const readNow = state.discovery.tasksRead;
      for (const [key, { notice, timer, read }] of [...held]) {
        const now = state.tasksByBot[notice.botId]?.find((each) => each.key === key);
        if (now?.status !== "done" || now.sessionId !== notice.sessionId) release(key);
        else if (timer === null) {
          const sameRead =
            readNow?.gatewayId === read?.gatewayId &&
            readNow?.target === read?.target &&
            readNow?.connectedAt === read?.connectedAt;
          if (!sameRead) release(key);
          else if (!options.settling?.(key)) {
            release(key);
            if (live) settled.push(notice);
          }
        }
      }
      // During quiet hours nothing is shown, and nothing is kept to show later (F-368).
      const view = options.view();
      const notices = before && live && !view.quiet ? noticesBetween(before, state, view) : [];
      before = state;
      for (const notice of settled) if (stillDue(notice)) notices.push(notice);
      for (const notice of notices) {
        release(notice.taskKey);
        // A run whose end is still being checked may yet have failed: nothing until it is known.
        if (notice.event === "finished" && options.settling?.(notice.taskKey)) {
          if (held.size < MAX_NOTICES_HELD)
            held.set(notice.taskKey, { timer: null, notice, read: state.discovery.tasksRead });
          continue;
        }
        if (notice.event !== "finished" || held.size >= MAX_NOTICES_HELD) {
          options.show(notice);
          continue;
        }
        const timer = options.setTimer(() => {
          held.delete(notice.taskKey);
          if (stillDue(notice)) options.show(notice);
        }, NOTICE_SETTLE_MS);
        held.set(notice.taskKey, { timer, notice });
      }
    },
    /**
     * Quiet hours ended: each task that still waits on the person in `state`, the engine's state
     * now, is said (`noticesWaiting`), unless quiet hours are in force again.
     */
    waiting(state: NoticeState): void {
      const view = options.view();
      if (view.quiet) return;
      for (const notice of noticesWaiting(state, view)) options.show(notice);
    },
    stop(): void {
      for (const key of [...held.keys()]) release(key);
      before = null;
      gateway = null;
    },
  };
}

export type Notifier = ReturnType<typeof createNotifier>;
