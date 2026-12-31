import {
  isUnread,
  waitsForPerson,
  type Bot,
  type BotHome,
  type ClawtrateState,
  type SeenMap,
  type Task,
} from "@clawtrate/core";
import { transcriptInSync } from "./live-flags.ts";

// What is unread, and how many chats the Dock counts, is one rule for the window and for the app
// without one (`@clawtrate/core`).
export {
  isUnread,
  markSeen,
  quietOnCall,
  seenAt,
  unreadSeenOf,
  unseen,
  type HiddenTask,
  type SeenMap,
} from "@clawtrate/core";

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
