import { noticeName } from "./notifications.ts";
import { mainTaskKey } from "./task-actions.ts";
import type { ClawtrateState } from "./types.ts";

/** Among the keys reported to the window's host, only this one names a recording. */
export const RECORDING_DRAFT = "recording ";

type Listed = Pick<ClawtrateState, "bots" | "tasksByBot"> &
  Partial<Pick<ClawtrateState, "connection" | "botHomes">>;

/** Restart and Quit name the bot only when its own computer still lists the chat. */
export function waitingRecording(key: string, state: Listed | null): string {
  const [, engine, task] = /^engine:([^|]+)\|(.+)$/s.exec(key) ?? [];
  const home = state?.botHomes
    ? state.botHomes.find((each) => (each.gatewayId ?? each.engineId) === engine)
    : state?.connection?.gatewayId === engine
      ? state
      : null;
  const bot =
    task &&
    home?.bots.find(
      ({ id }) =>
        mainTaskKey(id) === task || home.tasksByBot[id]?.some((each) => each.key === task),
    );
  const name = bot && noticeName(bot.name);
  return name ? `A recording is waiting in ${name}'s chat.` : "A recording is waiting.";
}
