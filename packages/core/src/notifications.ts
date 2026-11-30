// System notifications on the desktop (docs/design/notifications.md): when a bot finishes or waits
// for the person, and they aren't looking at it. Made from the state the host already holds, by
// comparing each state with the one before: a task notifies when its status moves, never while it
// stays. Nothing is asked of the gateway and nothing leaves the device.

import { neverRan } from "./not-run.ts";
import type { Run } from "./runs.ts";
import type { ClawtrateState, Task } from "./types.ts";

/** The longest title or line a notification carries, in characters; a longer one is cut with "…". */
export const MAX_NOTICE_LINE_CHARS = 120;
/** Notifications the host keeps for their choice at once; the oldest is closed first. */
export const MAX_NOTICES_SHOWN = 16;
/** "Finished." notices waiting to see whether the task asks or fails at once. */
export const MAX_NOTICES_HELD = 16;
/** Bots switched off kept on this device. */
export const MAX_NOTIFICATIONS_OFF = 64;
/** The longest bot id a switch is kept for, in characters. */
export const MAX_NOTIFY_BOT_ID_CHARS = 256;
/** How long a "Finished." waits to give way to a question, an approval or a failure of its task. */
export const NOTICE_SETTLE_MS = 1_500;

export type NoticeEvent = "finished" | "question" | "approval" | "failed";

/** What choosing a notification opens: the task, on the gateway it came from, and its card. */
export type NoticeTarget = {
  gatewayId: string;
  botId: string;
  taskKey: string;
  card: "question" | "approval" | null;
};

export type TaskNotice = NoticeTarget & { event: NoticeEvent; title: string; body: string };

/** What the person is looking at, and what they switched off. */
export type NoticeView = {
  /** The bot whose conversation is on screen, or null. */
  onScreenBot: string | null;
  /** The app's window has the keyboard. */
  focused: boolean;
  /** Bots whose Notifications switch is off on this device. */
  off: readonly string[];
};

/** The system's answer for Clawtrate: not asked yet (or not known), showing them, or off. */
export type SystemNotifications = "unknown" | "on" | "off";

export type NotificationsSnapshot = {
  off: string[];
  system: SystemNotifications;
  /** Where the system's own switch is: the words differ (`NotificationsRow`). */
  platform: "darwin" | "win32" | "other";
};

/**
 * The desktop host's notifications, as the interface uses them (`ClawtrateBridge.notifications`).
 * Absent where the host shows none: the web preview and the iPhone app.
 */
export type DesktopNotifications = {
  get(): Promise<NotificationsSnapshot>;
  setBot(botId: string, on: boolean): Promise<NotificationsSnapshot>;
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
  "connection" | "bots" | "tasksByBot" | "transcripts"
>;

/** One line of `text`: its first non-empty line, spaces collapsed, cut to the longest kept. */
export function noticeLine(text: string): string | null {
  const line = text
    .split(/\r\n|\r|\n/)
    .map((each) => each.replace(/\s+/g, " ").trim())
    .find((each) => each.length > 0);
  if (!line) return null;
  const chars = Array.from(line);
  return chars.length <= MAX_NOTICE_LINE_CHARS
    ? line
    : `${chars.slice(0, MAX_NOTICE_LINE_CHARS - 1).join("")}…`;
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

const runStart = (run: Run) => run.reportedStartAt ?? run.startedAt ?? 0;

/** The text of a task's event: the conversation's own line where this device holds it. */
function noticeText(event: NoticeEvent, task: Task, state: NoticeState): string {
  const transcript = state.transcripts[task.key];
  if (event === "question" && transcript) {
    const pending = transcript.questions
      .filter((card) => card.status === "pending")
      .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))[0];
    const first = pending?.questions[0];
    const line = first && (noticeLine(first.question) ?? noticeLine(first.header));
    if (line) return line;
  }
  if (event === "failed" && transcript) {
    let latest: Run | null = null;
    for (const run of transcript.runs)
      if (run.state !== "queued" && (!latest || runStart(run) >= runStart(latest))) latest = run;
    const line =
      latest?.state === "failed" && !neverRan(latest) && latest.error
        ? noticeLine(latest.error.message)
        : null;
    if (line) return line;
  }
  return NOTICE_WORDS[event];
}

/**
 * The notifications the move from `before` to `after` makes (F-204): one per task whose status
 * moved to an event, on the same gateway while connected; none for a task first seen, for a bot
 * switched off, or for the bot on screen while the window is focused.
 */
export function noticesBetween(
  before: NoticeState,
  after: NoticeState,
  view: NoticeView,
): TaskNotice[] {
  const gatewayId = after.connection.gatewayId;
  if (
    gatewayId === null ||
    before.connection.gatewayId !== gatewayId ||
    before.connection.status !== "connected" ||
    after.connection.status !== "connected"
  )
    return [];
  const notices: TaskNotice[] = [];
  for (const [botId, tasks] of Object.entries(after.tasksByBot)) {
    if (view.off.includes(botId)) continue;
    if (view.focused && view.onScreenBot === botId) continue;
    const earlier = before.tasksByBot[botId];
    if (!earlier) continue;
    for (const task of tasks) {
      const was = earlier.find((each) => each.key === task.key);
      if (!was) continue;
      const event = noticeEvent(was, task);
      if (!event) continue;
      const bot = after.bots.find((each) => each.id === botId);
      const name = task.isMain ? null : noticeLine(task.title);
      const text = noticeText(event, task, after);
      notices.push({
        event,
        gatewayId,
        botId,
        taskKey: task.key,
        card: event === "question" || event === "approval" ? event : null,
        title: noticeLine(bot?.name ?? "") ?? botId,
        body: name ? `${name}\n${text}` : text,
      });
    }
  }
  return notices;
}

export type NotifierOptions = {
  view(): NoticeView;
  show(notice: TaskNotice): void;
  setTimer(run: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
};

/**
 * Holds the state before, and shows each notice the next state makes. A "Finished." waits
 * `NOTICE_SETTLE_MS`, and gives way to a question, an approval or a failure of the same task in
 * that time: a run that ends and asks at once makes one notification.
 */
export function createNotifier(options: NotifierOptions) {
  let before: NoticeState | null = null;
  // At most `MAX_NOTICES_HELD`, each until its wait ends or a later notice of its task.
  const held = new Map<string, unknown>();
  const release = (key: string) => {
    const timer = held.get(key);
    if (timer === undefined) return;
    options.clearTimer(timer);
    held.delete(key);
  };
  // Looked at again when its wait ends: the bot switched off or brought on screen meanwhile, or
  // the app on another gateway or not connected, and it isn't shown.
  const stillDue = (notice: TaskNotice): boolean => {
    const view = options.view();
    return (
      before?.connection.status === "connected" &&
      before.connection.gatewayId === notice.gatewayId &&
      !view.off.includes(notice.botId) &&
      !(view.focused && view.onScreenBot === notice.botId)
    );
  };
  return {
    update(state: NoticeState): void {
      const notices = before ? noticesBetween(before, state, options.view()) : [];
      before = state;
      for (const notice of notices) {
        release(notice.taskKey);
        if (notice.event !== "finished" || held.size >= MAX_NOTICES_HELD) {
          options.show(notice);
          continue;
        }
        const timer = options.setTimer(() => {
          held.delete(notice.taskKey);
          if (stillDue(notice)) options.show(notice);
        }, NOTICE_SETTLE_MS);
        held.set(notice.taskKey, timer);
      }
    },
    stop(): void {
      for (const key of [...held.keys()]) release(key);
      before = null;
    },
  };
}

export type Notifier = ReturnType<typeof createNotifier>;
