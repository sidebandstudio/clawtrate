// Chats deleted elsewhere: from another device, or with their bot. What waits for one here, a file, a
// passage or a recording, can't be sent or taken back any more, so it holds nothing back
// (unsent-here.ts). Only an engine's own whole list says so, never one that isn't connected or whose
// tasks are still being read. An archived chat leaves that list too and can still be opened, so where
// a bot has archived ones the engine is asked for them first, once its computer is in use.
import { MAX_LISTED_TASKS, type ArchivedList, type ClawtrateState } from "@clawtrate/core";
import { tasksGone, tasksListed } from "./unsent-here.ts";

type Seen = Pick<ClawtrateState, "connection" | "discovery" | "bots" | "tasksByBot" | "botHomes">;

/** Looks at the lists of `state`, and answers what stops a question still out. */
export function followGoneChats(
  { connection, discovery, bots, tasksByBot, botHomes }: Seen,
  listArchived: (botId: string) => Promise<ArchivedList>,
): () => void {
  let open = true;
  const { status, gatewayId, connectedAt, target } = connection;
  const last = discovery.tasksRead;
  const read =
    status === "connected" &&
    last?.gatewayId === gatewayId &&
    last.connectedAt === connectedAt &&
    last.target === target;
  const homes = botHomes ?? [
    { current: true, connected: read, tasksRead: read, gatewayId, bots, tasksByBot },
  ];
  for (const home of homes) {
    const engineId = home.gatewayId;
    if (!engineId) continue;
    const keys = Object.values(home.tasksByBot).flatMap((tasks) => tasks.map(({ key }) => key));
    // A list cut at its bound doesn't say a task past it is gone.
    const whole = home.connected && home.tasksRead === true && keys.length < MAX_LISTED_TASKS;
    const missing = tasksListed(engineId, keys, whole);
    if (missing.length === 0) continue;
    const archives = home.bots.filter((bot) => bot.archivedTasks);
    if (archives.length === 0) tasksGone(engineId, missing);
    else if (home.current)
      Promise.all(archives.map((bot) => listArchived(bot.id))).then(
        (lists) => {
          // Only the newest are read: with more, a missing chat may be an older one.
          if (lists.some(({ more }) => more)) return;
          const kept = new Set(lists.flatMap(({ tasks }) => tasks.map(({ key }) => key)));
          if (open)
            tasksGone(
              engineId,
              missing.filter((key) => !kept.has(key)),
            );
        },
        () => {}, // Asked again with the next change of its tasks or bots.
      );
  }
  return () => {
    open = false;
  };
}
