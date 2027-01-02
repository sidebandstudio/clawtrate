// System notifications on the desktop (docs/design/notifications.md): when a bot finishes or waits
// for the person, and they aren't looking at it. Made from the state the host already holds, by
// comparing each state with the one before: a task notifies when its status moves, never while it
// stays. Nothing is asked of the gateway and nothing leaves the device. A notification is drawn by
// the system outside the app, on a locked screen too, so it carries no words of a bot or of a
// gateway: the bot's name, the task's name and one of four fixed sentences. During quiet hours,
// by the wall clock, none is shown. A task's own setting takes precedence over its bot's switch.

import { lastRunFailed, openServiceWaits, serviceWaitId } from "./service-waits.ts";
import {
  timeWords,
  type ClockStyle,
  type OffFor,
  type OffForAWhile,
  type OffWhat,
} from "./off-for-a-while.ts";
import type { ClawtrateState, ReadStamp, Task } from "./types.ts";

/** The longest title or task name a notification carries, in characters; a longer one is cut with "…". */
export const MAX_NOTICE_LINE_CHARS = 120;
/** The longest body, in characters: the task's name, a line break and the longest sentence. */
export const MAX_NOTICE_BODY_CHARS = 144;
/** Notifications the host keeps for their choice at once; the oldest is closed first. */
export const MAX_NOTICES_SHOWN = 16;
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
/** The device-wide switch in the file, at its longest: `"enabled":false,`. */
const ENABLED_BYTES = 16;
/** Desktop switches can prefix each bot id with its 32-character home id and a colon. */
const HOME_PREFIX_BYTES = 33;
/**
 * The largest file of switches, in bytes after encoding, read or written: the device-wide switch,
 * `MAX_NOTIFICATIONS_OFF` bot ids with their home prefixes, quotes and commas, quiet
 * hours, and `MAX_TASK_NOTIFY_CHOICES` tasks' own settings with their ids at their longest (plain
 * characters only, so nothing in an id is escaped), and the brackets and names around them. The ends
 * of what is off for a while (#5081) and bots' creation times (#7391) count towards the same limit.
 * A change past it is refused so that an older app can still read the file.
 */
export const MAX_NOTIFICATION_FILE_BYTES =
  ENABLED_BYTES +
  MAX_NOTIFICATIONS_OFF * (HOME_PREFIX_BYTES + MAX_NOTIFY_BOT_ID_CHARS + 3) +
  QUIET_BYTES +
  MAX_TASK_NOTIFY_CHOICES *
    (MAX_NOTIFY_GATEWAY_ID_CHARS + 2 * MAX_NOTIFY_TASK_ID_CHARS + TASK_CHOICE_BYTES) +
  32;
/**
 * How long the desktop host waits for the saved switches at start, in milliseconds.
 * After that the window can open, but notifications still wait for the switches.
 */
export const MAX_NOTIFICATION_READ_MS = 3_000;
/**
 * The requests told of kept, each with its task and its engine: a request asked again, however its
 * task's waiting moved meanwhile (another request in its place, a queued message run), is not told
 * again. The oldest is let go first.
 */
export const MAX_REQUESTS_TOLD = 64;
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
  /**
   * On the engine, the request a question or an approval is about, by its card's id: each is told
   * of once, and choosing it brings that very card into view.
   */
  requestId?: string;
};

export type TaskNotice = NoticeTarget & {
  endsWithRun?: true;
  /** A failure can leave nothing unread. Only a read reaching this event clears the notice. */
  unreadThrough?: number;
  event: NoticeEvent;
  title: string;
  body: string;
};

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
  /** Notifications on this device as a whole: on by default; false silences every event here. */
  enabled?: boolean;
  /** The bot whose conversation is on screen, or null. */
  onScreenBot: string | null;
  /** The task that conversation is, by its key; absent or null while it isn't known. */
  onScreenTask?: string | null;
  /** The app's window has the keyboard. */
  focused: boolean;
  /** Bots whose Notifications switch is off on this device. */
  off: readonly string[];
  /** Tasks with their own setting on this device, over their bot's switch. */
  tasks?: readonly TaskNotifyChoice[];
  /** Quiet hours are in force: nothing is shown. */
  quiet?: boolean;
  /** The task the app has a call on, by its key: its replies are heard, so none is shown. */
  calling?: string | null;
  /** How this device writes a time of day. */
  clock?: ClockStyle;
  /** This device's clock, in milliseconds. */
  now?: number;
};

/**
 * What the system said of the notifications it was given. A failed one on Windows or Linux says
 * nothing about the system's notification setting: on Linux it is mostly that no notification
 * service is running. `unsupported`: a Linux system that can't show any, with no libnotify.
 */
export type SystemNotifications = "unknown" | "on" | "off" | "failed" | "unsupported";

export const NOTIFICATIONS_UNREAD =
  "The notification settings saved on this device couldn't be read.";

export type NotificationsSnapshot = {
  /** The host is ready but the saved switches are unknown. Nothing is shown or changed. */
  unread?: true;
  /** Notifications on this device as a whole: on by default; false silences every event here. */
  enabled: boolean;
  off: string[];
  system: SystemNotifications;
  /** Where the system's own switch is: the words differ (`NotificationsRow`). */
  platform: "darwin" | "win32" | "linux" | "other";
  quiet: QuietHours;
  /** The tasks' own settings, of every gateway: the interface draws one only for the gateway now. */
  tasks: TaskNotifyChoice[];
  /**
   * What is off for a while now (#5081), over the switches above, which say what it is afterwards.
   * Absent when nothing is.
   */
  forAWhile?: OffForAWhile;
  /**
   * The bots of the other computers that are off, by their `BotHome` id: until a moment, or until
   * turned on (null). One kept before computers were told apart names none (null) and is of every
   * computer, as its notifications are. Absent when none is.
   */
  elsewhere?: { homeId: string | null; id: string; until: number | null }[];
  /** How this device writes a time of day; absent, as the page's own language does. */
  clock?: ClockStyle;
};

/**
 * The desktop host's notifications, as the interface uses them (`ClawtrateBridge.notifications`).
 * Absent where the host shows none: the web preview and the iPhone app.
 */
export type DesktopNotifications = {
  /** Open the system's notification controls, without changing a switch. */
  openSystem?(): Promise<boolean>;
  /** Try again asks for another read if the saved switches are still unknown. */
  get(retry?: boolean): Promise<NotificationsSnapshot>;
  setEnabled(on: boolean): Promise<NotificationsSnapshot>;
  setBot(botId: string, on: boolean): Promise<NotificationsSnapshot>;
  setQuiet(quiet: QuietHours): Promise<NotificationsSnapshot>;
  /** A task's own setting; the host takes it only for a task it lists on the connection now. */
  setTask(task: NotifyTask, choice: TaskNotify): Promise<NotificationsSnapshot>;
  /** Turns one off for a while (#5081). Any choice above for it ends that. */
  setOffFor(what: OffWhat, offFor: OffFor): Promise<NotificationsSnapshot>;
  subscribe(listener: (snapshot: NotificationsSnapshot) => void): () => void;
  /** The bot whose conversation is on screen, and that conversation's task by its key, or null. */
  showing(botId: string | null, taskKey: string | null): void;
  /** The task the window has a call on, by its key, or null: its completion stays quiet. */
  calling?(taskKey: string | null): void;
  /** Each notification the person chose, once. */
  onOpen(listener: (target: NoticeTarget) => void): () => void;
  /** Each computer, by its `BotHome` id, that a chosen notification waited for in vain. */
  onUnreached?(listener: (homeId: string) => void): () => void;
};

export const NOTICE_WORDS = {
  finished: "Finished.",
  approval: "Needs your approval.",
  question: "Has a question for you.",
  failed: "Couldn't finish.",
} as const;

/**
 * In place of `failed`'s, for a run whose machine disconnected before its end was known
 * (`Task.cutOff`): it never says the run failed or stopped.
 */
export const CUT_OFF_NOTICE = "Disconnected. We couldn't confirm how this run ended.";

/** In place of `failed`'s, for a run the engine stopped at the time limit (`Task.endedAs`). */
export const TIME_LIMIT_NOTICE = "Stopped at the time limit.";

/**
 * For a try the engine had promised and gave up (`Task.notTriedAgain`), by its time, with the day
 * where that isn't today. One given up before its time, as when its subscription's folder is found
 * moved, was cancelled. The chat's card says why.
 */
export function notTriedNotice(at: number, now = at, clock?: ClockStyle): string {
  const time = new Date(at);
  const day =
    time.toDateString() === new Date(now).toDateString()
      ? ""
      : `${time.toLocaleDateString(clock?.locale, { month: "short", day: "numeric" })}, `;
  const when = `${day}${timeWords(time, clock, true)}`;
  return now < at ? `The try at ${when} was cancelled.` : `Not tried again at ${when}.`;
}

export type NoticeState = Pick<
  ClawtrateState,
  "connection" | "discovery" | "bots" | "tasksByBot" | "taskNews" | "engineCopied"
>;

/**
 * An engine copied from another computer whose bots don't work there (#7319): what it has is what
 * they did on the other one, so none of it is news here.
 */
const isHeldCopy = (state: NoticeState): boolean => state.engineCopied?.state !== undefined;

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

/**
 * The event a task's move from `before` to `after` is, or null: one per move, none while it stays.
 * In another person's chat only what waits for this one is (`waitingFor`), never how a run ended.
 * A run that ends while an earlier one's request still waits is told by its id (`lastRun`), and not
 * again as that request closes: a question that closes after its own run was over ends no run.
 * A run the time limit stopped is told as one that failed, since nobody asked for that; one that
 * only handed its work on to another task isn't told, as that task's own end is (`Task.endedAs`).
 */
export function noticeEvent(before: Task, after: Task): NoticeEvent | null {
  const ended = after.lastRun;
  const atWork = ["waiting", "running", "queued"].includes(before.status);
  if (after.status === "waiting" && !after.asking?.live && !after.cantWrite)
    if (ended && atWork && ended.id !== before.lastRun?.id) {
      if (ended.status === "failed") return "failed";
      if (!ended.asks && after.endedAs !== "handed-on") return "finished";
    }
  if (after.status === "waiting") {
    if (!after.waitingFor) return null;
    if (before.status !== "waiting") return after.waitingFor;
    // On the engine each request is named: another one asked in its place is news of its own.
    const same =
      before.asking && after.asking
        ? before.asking.requestId === after.asking.requestId
        : before.waitingFor === after.waitingFor;
    return same ? null : after.waitingFor;
  }
  if (after.cantWrite) return null;
  // The run it waited on was over before: only its request closed.
  const over = before.status === "waiting" && !before.asking?.live;
  // Told as it failed: neither the wait for a plan's reset nor its end is news of the run.
  if (lastRunFailed(after))
    return lastRunFailed(before) || (over && before.lastRun?.status === "failed") ? null : "failed";
  const told = before.lastRun && !before.lastRun.asks;
  if (over && (told || before.asking?.kind === "question")) return null;
  if (after.status === "stopped")
    return after.endedAs === "time-limit" && atWork && !over ? "failed" : null;
  if (after.status === "done" && after.endedAs !== "handed-on")
    return before.status === "running" || before.status === "waiting" ? "finished" : null;
  return null;
}

/** What began to wait from Slack or Discord since `before`: a late message, or a reply to post. */
const newWaits = (before: Task | undefined, after: Task) => {
  const had = before && openServiceWaits(before).map(({ seq }) => seq);
  return openServiceWaits(after).filter(({ seq }) => !had?.includes(seq));
};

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

/** A notice's very task in `state`'s rows; the caller asks that they are read (`rowsReadOn`). */
const taskIn = (
  notice: Pick<TaskNotice, "botId" | "taskKey" | "sessionId">,
  state: NoticeState,
): Task | undefined =>
  state.tasksByBot[notice.botId]?.find(
    (each) => each.key === notice.taskKey && each.sessionId === notice.sessionId,
  );

export function noticeRead(
  notice: Pick<TaskNotice, "gatewayId" | "botId" | "taskKey" | "sessionId" | "unreadThrough">,
  state: NoticeState,
): boolean {
  if (notice.unreadThrough === undefined || rowsReadOn(state) !== notice.gatewayId) return false;
  const task = state.tasksByBot[notice.botId]?.find((each) => each.key === notice.taskKey);
  if (!task) return !state.discovery.partial;
  return (
    task.sessionId === notice.sessionId &&
    !task.unread &&
    (task.readThrough ?? 0) >= notice.unreadThrough
  );
}

/** On the engine's record a task waits, runs or is queued while any request of it is open. */
const mayAsk = (task: Task | undefined): task is Task =>
  task !== undefined && ["waiting", "running", "queued"].includes(task.status);

/**
 * Whether a notice's very task is over in `state`, or gone, so nothing it asked is open: all that
 * tells a request without an id, from an engine before it named them (`asking`), has ended. False
 * while the rows aren't read on the connection open now of the gateway it came from.
 */
export function noticeTaskOver(
  notice: Pick<TaskNotice, "gatewayId" | "botId" | "taskKey" | "sessionId">,
  state: NoticeState,
): boolean {
  return rowsReadOn(state) === notice.gatewayId && !mayAsk(taskIn(notice, state));
}

/**
 * Every open request of `task` by its id, as the rows read on the connection open now have them;
 * undefined where they don't say it of all of them.
 */
export const openRequestsNow = (task: Task, state: NoticeState): readonly string[] | undefined =>
  rowsReadOn(state) === null ? undefined : mayAsk(task) ? task.openRequests : [];

type NotifiedRequest = Pick<
  TaskNotice,
  "gatewayId" | "botId" | "taskKey" | "sessionId" | "requestId"
>;

/**
 * True when the engine confirms this request is open, false when it has ended, undefined when
 * neither is known. An older engine can name the current question without listing all requests.
 * Another question in its place can't tell us whether this one is still open.
 */
export function noticeRequestOpen(
  notice: NotifiedRequest,
  state: NoticeState,
): boolean | undefined {
  const id = notice.requestId;
  if (id === undefined || rowsReadOn(state) !== notice.gatewayId) return undefined;
  const task = taskIn(notice, state);
  if (id.startsWith(serviceWaitId("")))
    return openServiceWaits(task ?? {}).some(({ seq }) => serviceWaitId(seq) === id);
  if (!mayAsk(task)) return false;
  if (task.openRequests !== undefined) return task.openRequests.includes(id);
  return task.asking?.requestId === id ? true : undefined;
}

/** Leave a notification in place until its request is known to have ended. */
export function requestSettled(notice: NotifiedRequest, state: NoticeState): boolean {
  return noticeRequestOpen(notice, state) === false;
}

/** The notification of `event` in `task`, one of `botId`'s in rows read on the connection open now. */
function taskNotice(
  state: NoticeState,
  gatewayId: string,
  botId: string,
  task: Task & { sessionId: string },
  event: NoticeEvent,
  requestId: string | undefined,
  /** In place of the event's own sentence. */
  said?: string,
): TaskNotice {
  const failed = task.cutOff
    ? CUT_OFF_NOTICE
    : task.endedAs === "time-limit"
      ? TIME_LIMIT_NOTICE
      : NOTICE_WORDS.failed;
  const sentence = said ?? (event === "failed" ? failed : NOTICE_WORDS[event]);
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
    sessionId: task.sessionId,
    card: event === "question" || event === "approval" ? event : null,
    // A bot's name only from a bot list read on the connection its tasks were read on: else the
    // app's own name, and nothing of another gateway's.
    title: readNow(state, state.discovery.botsRead)
      ? (noticeName(state.bots.find((each) => each.id === botId)?.name ?? "") ??
        noticeName(botId) ??
        "Clawtrate")
      : "Clawtrate",
    body: name ? `${name}\n${sentence}` : sentence,
    ...(task.unread &&
      (event === "finished" || event === "failed") && {
        unreadThrough: task.readThrough ?? 0,
      }),
    ...(requestId === undefined ? {} : { requestId }),
    ...(event === "question" &&
      requestId !== undefined &&
      task.asking?.requestId === requestId &&
      task.asking.endsWithRun && { endsWithRun: true }),
  };
}

/** One thing that waits for the person, with its own notification, since `at` in milliseconds. */
export type WaitingNotice = { notice: TaskNotice; at: number };

/**
 * Everything that waits for the person in `state`, the longest first, as Needs you lists it: each
 * bot's open questions and approvals, and what waits from Slack or Discord. Null while the tasks
 * aren't read on the connection open now: what waits isn't known then. None on a copied engine whose
 * bots don't work there.
 */
export function waitingNotices(state: NoticeState): WaitingNotice[] | null {
  const gatewayId = rowsReadOn(state);
  if (gatewayId === null) return null;
  if (isHeldCopy(state)) return [];
  return state.bots
    .flatMap(({ id }) =>
      (state.tasksByBot[id] ?? []).flatMap((task) => {
        const { sessionId, asking } = task;
        if (sessionId === null) return [];
        const waits = (event: NoticeEvent, requestId: string, at: number): WaitingNotice => ({
          notice: taskNotice(state, gatewayId, id, { ...task, sessionId }, event, requestId),
          at,
        });
        return [
          ...(task.status === "waiting" && asking
            ? [waits(asking.kind, asking.requestId, asking.createdAt)]
            : []),
          ...openServiceWaits(task).map(({ seq, at }) => waits("approval", serviceWaitId(seq), at)),
        ];
      }),
    )
    .sort((a, b) => a.at - b.at);
}

/** A time this device was quiet, from then until then. */
export type QuietSpan = { from: number; to: number };

/** How a routine's last run ended, with its own notification, and whether it wrote a brief. */
export type RoutineEnd = { notice: TaskNotice; at: number; brief: boolean };

/**
 * The routines whose last run ended while this device was quiet, in a chat still unread. It goes by
 * what the engine says of that run alone (`Task.routineRun`), so one from before it says none.
 */
export function routinesEnded(state: NoticeState, quiet: readonly QuietSpan[]): RoutineEnd[] {
  const gatewayId = rowsReadOn(state);
  if (gatewayId === null || isHeldCopy(state)) return [];
  return Object.entries(state.tasksByBot).flatMap(([botId, tasks]) =>
    tasks.flatMap((task) => {
      const { sessionId, routineRun: run, unread, cantWrite } = task;
      if (sessionId === null || run === undefined || !unread || cantWrite) return [];
      const { endedAt: at, failed, brief = false } = run;
      if (!quiet.some(({ from, to }) => at >= from && at < to)) return [];
      const event = failed ? "failed" : "finished";
      const notice = taskNotice(state, gatewayId, botId, { ...task, sessionId }, event, undefined);
      return [{ notice, at, brief }];
    }),
  );
}

/**
 * The one notification for several things that wait (#5081), on so many computers, and for the
 * routines that couldn't finish or finished meanwhile. It carries numbers alone, as it can be on a
 * locked screen.
 */
export function waitingWords(
  things: number,
  computers: number,
  { failed = 0, finished = 0 } = {},
): string {
  const routines = (count: number) => `${count} ${count === 1 ? "routine" : "routines"}`;
  const on = computers === 1 ? "" : ` on ${computers} computers`;
  const parts = [
    things > 0 && `${things} ${things === 1 ? "thing needs" : "things need"} you${on}`,
    failed > 0 && `${routines(failed)} couldn't finish`,
    finished > 0 && `${failed > 0 ? finished : routines(finished)} finished`,
  ].filter((part) => part !== false);
  const last = parts.pop();
  if (parts.length === 0) return `${last}.`;
  return `${parts.join(", ")}, and ${last}.`;
}

/**
 * The notifications the move from `before` to `after` makes (F-204): one per task whose status
 * moved to an event, or in which the engine says a run ended or a request opened meanwhile
 * (`taskNews`), while both show task rows read on the same connection of the same gateway;
 * none for any other task first seen (but one that a late message from Slack or Discord made, which
 * waits for the person), a task without a session, a task switched off (its own setting, else
 * its bot's switch, `taskNotifies`), or the task on screen while the window is focused. In another
 * task of the bot on screen then, a question, an approval and a failure notify, and a run that
 * finished doesn't: its mark is in the list beside the person.
 */
export function noticesBetween(
  before: NoticeState,
  after: NoticeState,
  view: NoticeView,
): TaskNotice[] {
  if (view.enabled === false || isHeldCopy(before) || isHeldCopy(after)) return [];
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
  const news = new Set(after.taskNews === before.taskNews ? [] : after.taskNews);
  for (const [botId, tasks] of Object.entries(after.tasksByBot)) {
    const withBot = view.focused && view.onScreenBot === botId;
    const rows = before.tasksByBot[botId];
    // The same rows, as on each word of a reply: only a run between two lists is news.
    if (rows === tasks && news.size === 0) continue;
    const earlier = new Map(rows?.map((each) => [each.key, each]));
    for (const task of tasks) {
      // Without its session's id, choosing it couldn't prove it opens this very task.
      if (task.sessionId === null) continue;
      if (withBot && view.onScreenTask === task.key) continue;
      if (!taskNotifies(view, gatewayId, botId, task)) continue;
      const was = earlier.get(task.key);
      if (was && was.sessionId !== task.sessionId) continue;
      // A whole run can fit between two lists, or a task's first one: then it ran before this. A
      // request says itself whether it is another one.
      const ran = news.has(task.key) && !(was && task.status === "waiting");
      const from = ran ? { ...task, status: "running" as const } : was;
      const event = from ? noticeEvent(from, task) : null;
      const wait = newWaits(was, task)[0];
      const sessionId = task.sessionId;
      const notice = (event: NoticeEvent, requestId: string | undefined) =>
        taskNotice(after, gatewayId, botId, { ...task, sessionId }, event, requestId);
      // The reply is heard on this window's call. A question, approval or failure still matters. A
      // run that ended with its reply waiting says that alone.
      if (event && !(event === "finished" && (wait || withBot || view.calling === task.key)))
        notices.push(
          notice(
            event,
            event === "question" || event === "approval" ? task.asking?.requestId : undefined,
          ),
        );
      if (wait) notices.push(notice("approval", serviceWaitId(wait.seq)));
      // A person who moved its bot was told of it then: that chat is only unread.
      const untried = task.notTriedAgain?.moved ? undefined : task.notTriedAgain;
      if (untried && was && !task.cantWrite && was.notTriedAgain?.turnId !== untried.turnId) {
        const said = notTriedNotice(untried.at, view.now, view.clock);
        const own = { ...task, sessionId };
        notices.push(taskNotice(after, gatewayId, botId, own, "failed", undefined, said));
      }
    }
  }
  return notices;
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
   * history is being read to tell a quiet answer from a failure.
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
  // At most one for each task the state lists, until its wait ends, its task's status changes or
  // the task goes: however many end together, each waits. One whose task's end is still being
  // checked has no timer: it waits for the check (`settling`), on the connection its rows were
  // read on (`read`).
  const held = new Map<
    string,
    { timer: unknown; notice: TaskNotice; read?: NoticeState["discovery"]["tasksRead"] }
  >();
  // The requests told of, each with its engine and task, at most `MAX_REQUESTS_TOLD`, the oldest
  // let go first: one request, one notification. Another engine's ids are its own.
  const told = new Set<string>();
  const firstTold = (notice: TaskNotice): boolean => {
    if (notice.requestId === undefined) return true;
    const key = JSON.stringify([notice.gatewayId, notice.taskKey, notice.requestId]);
    if (told.has(key)) return false;
    told.add(key);
    if (told.size > MAX_REQUESTS_TOLD) told.delete(told.values().next().value!);
    return true;
  };
  const release = (key: string) => {
    const entry = held.get(key);
    if (entry === undefined) return;
    if (entry.timer !== null) options.clearTimer(entry.timer);
    held.delete(key);
  };
  // Looked at again when its wait ends: notifications turned off on this device, the task switched
  // off or its bot brought on screen meanwhile, quiet hours begun, or the app on another gateway or
  // not connected, and it isn't shown.
  const stillDue = (notice: TaskNotice): boolean => {
    const view = options.view();
    return (
      before !== null &&
      rowsReadOn(before) === notice.gatewayId &&
      view.enabled !== false &&
      !view.quiet &&
      taskNotifies(view, notice.gatewayId, notice.botId, {
        key: notice.taskKey,
        sessionId: notice.sessionId,
      }) &&
      !(view.focused && view.onScreenBot === notice.botId) &&
      view.calling !== notice.taskKey
    );
  };
  return {
    /** Told of another way: none of these requests is told of again. */
    told(notices: readonly TaskNotice[]): void {
      for (const notice of notices) firstTold(notice);
    },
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
        // Beside an earlier run's request that still waits, its last run is the one that finished.
        const done = now?.status === "waiting" && !now.asking?.live ? now.lastRun : now;
        if (done?.status !== "done" || now?.sessionId !== notice.sessionId) release(key);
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
      let notices: TaskNotice[] = [];
      if (before && live) {
        // Off on this device or during quiet hours: nothing is shown, and nothing is kept to show later.
        const view = options.view();
        if (view.enabled !== false && !view.quiet)
          notices = noticesBetween(before, state, view).filter(firstTold);
      }
      before = state;
      for (const notice of settled) if (stillDue(notice)) notices.push(notice);
      for (const notice of notices) {
        release(notice.taskKey);
        // A run whose end is still being checked may yet have failed: nothing until it is known.
        if (notice.event === "finished" && options.settling?.(notice.taskKey)) {
          held.set(notice.taskKey, { timer: null, notice, read: state.discovery.tasksRead });
          continue;
        }
        if (notice.event !== "finished") {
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
    stop(): void {
      for (const key of [...held.keys()]) release(key);
      told.clear();
      before = null;
      gateway = null;
    },
  };
}

export type Notifier = ReturnType<typeof createNotifier>;
