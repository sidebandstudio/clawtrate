// The interface's side of system notifications (docs/design/notifications.md): the host's
// switches and the system's answer, the "i" words of a bot's Notifications row, and what a chosen
// notification opens.

import type {
  ClawtrateState,
  DesktopNotifications,
  NoticeTarget,
  NotificationsSnapshot,
} from "@clawtrate/core";
import { useEffect, useState } from "react";

/** The host's switches and the system's answer, once read; null before, and where there are none. */
export function useNotificationsSnapshot(
  host: DesktopNotifications | undefined,
): NotificationsSnapshot | null {
  const [snapshot, setSnapshot] = useState<NotificationsSnapshot | null>(null);
  useEffect(() => {
    if (!host) return;
    let live = true;
    const stop = host.subscribe((next) => setSnapshot(next));
    void host.get().then(
      (read) => {
        if (live) setSnapshot(read);
      },
      () => {},
    );
    return () => {
      live = false;
      stop();
    };
  }, [host]);
  return host ? snapshot : null;
}

/** Where the system's own switch for Clawtrate is. */
const SYSTEM_PLACE: Record<NotificationsSnapshot["platform"], string> = {
  darwin: "in System Settings › Notifications › Clawtrate",
  win32: "in Settings › System › Notifications › Clawtrate",
  other: "in your system's settings",
};

/** What the "i" beside a bot's Notifications switch says. */
export function notificationsNote(snapshot: Pick<NotificationsSnapshot, "system" | "platform">) {
  const kept = "Kept on this device.";
  return snapshot.system === "off"
    ? `Your system has notifications off for Clawtrate. Turn them on ${SYSTEM_PLACE[snapshot.platform]}. ${kept}`
    : kept;
}

/**
 * The bot whose conversation is on screen, for the host's focus rule: none while Routines or a
 * failed conversation takes its place, while Settings covers the app, or while the one-pane
 * layout shows the list.
 */
export function botOnScreen(view: {
  botId: string | null;
  conversationVisible: boolean;
  covered: boolean;
  listShown: boolean;
}): string | null {
  return view.conversationVisible && !view.covered && !view.listShown ? view.botId : null;
}

/**
 * What a chosen notification opens here: that very task, only while on the gateway it came from
 * and while its key is still that conversation's (the same session); otherwise nothing.
 */
export function noticeOpening(
  target: NoticeTarget,
  state: Pick<ClawtrateState, "connection" | "tasksByBot">,
): NoticeTarget | null {
  if (state.connection.gatewayId !== target.gatewayId) return null;
  const task = state.tasksByBot[target.botId]?.find((each) => each.key === target.taskKey);
  return task && task.sessionId === target.sessionId ? target : null;
}

// The task whose waiting card a chosen notification brings into view once it is open, once.
let cardArrival: string | null = null;

export function arriveAtCard(taskKey: string): void {
  cardArrival = taskKey;
}

/** Whether a chosen notification asked for `taskKey`'s waiting card: true once. */
export function takeCardArrival(taskKey: string): boolean {
  if (cardArrival !== taskKey) return false;
  cardArrival = null;
  return true;
}
