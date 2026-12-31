// The task whose bot waits for this Mac while Settings › Computer use is open (#6669): the setup
// card leads back to it, also once it waits no more. Nothing is kept past the page.
import { useState } from "react";
import type { Bot, ClawtrateState, Task } from "@clawtrate/core";

type Read = Pick<ClawtrateState, "connection" | "bots" | "tasksByBot">;
type Waited = { gatewayId: string | null; botId: string; key: string };

/** The task with an open request about the engine's Mac: for the person's yes, or for macOS's. */
function waitsForMac({ connection, bots, tasksByBot }: Read): Waited | null {
  for (const { id: botId } of bots) {
    const task = tasksByBot[botId]?.find(
      ({ asking }) => asking?.action?.computer !== undefined || asking?.action?.macBlocked,
    );
    if (task) return { gatewayId: connection.gatewayId, botId, key: task.key };
  }
  return null;
}

/** The last task seen waiting for the Mac, as it is now; null once it is gone. */
export function useMacWaited(state: Read): { bot: Bot; task: Task } | null {
  const [seen, setSeen] = useState<Waited | null>(null);
  const now = waitsForMac(state);
  if (now && (now.key !== seen?.key || now.gatewayId !== seen.gatewayId)) setSeen(now);
  const last = now ?? seen;
  if (last === null || last.gatewayId !== state.connection.gatewayId) return null;
  const bot = state.bots.find(({ id }) => id === last.botId);
  const task = state.tasksByBot[last.botId]?.find(({ key }) => key === last.key);
  return bot && task ? { bot, task } : null;
}
