// The weekly limits a person has already been told they reached (#6473): by the note over a task's
// message box, once they close it, or by a refusal. Said once for a limit in all of the bot's tasks,
// until its week ends or the app quits.
import type { WeekLimit } from "@clawtrate/core";
import { useSyncExternalStore } from "react";

/** Each limit told, and when the week it was reached in ends. */
const told = new Map<string, number>();
const watching = new Set<() => void>();

/** One limit of one bot: raised, lowered or set to do something else, it is another. */
export const limitKey = (
  gatewayId: string | null,
  botId: string,
  { tokens, pause }: Pick<WeekLimit, "tokens" | "pause">,
): string => JSON.stringify([gatewayId, botId, tokens, pause]);

export function tellReached(key: string, resetsAt: number): void {
  if (told.get(key) === resetsAt) return;
  told.set(key, resetsAt);
  for (const watch of watching) watch();
}

const watchTold = (watch: () => void) => {
  watching.add(watch);
  return () => void watching.delete(watch);
};

/** Whether the limit was told in the week that holds `now`. */
export function useTold(key: string | null, now: number): boolean {
  const read = () => (key === null ? undefined : told.get(key));
  const until = useSyncExternalStore(watchTold, read, read);
  return until !== undefined && now < until;
}
