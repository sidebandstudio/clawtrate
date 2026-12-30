import type { Bot, ClawtrateState, Task } from "@clawtrate/core";
import { liveRead } from "../task-model.ts";

export const macSessionWords = {
  accessibility: "Accessibility",
  recording: "Screen Recording",
  // The session that is running, above the rest: whose it is, in which chat, and what to do.
  using: (bot: string, looks: boolean, mac: string) =>
    `${bot} is ${looks ? "viewing" : "using"} ${mac}`,
  // Before its first picture: what is known then is only what it may do.
  mayUse: (bot: string, looks: boolean, mac: string) =>
    `${bot} may ${looks ? "see" : "use"} ${mac}`,
  needs: (bot: string, permission: string, mac: string) =>
    `${bot} is waiting for ${permission} on ${mac}`,
  waits: (mac: string) =>
    mac === "this Mac" ? "Waiting while you use the Mac" : `Waiting while someone uses ${mac}`,
  stopIt: "Stop",
  stopped: "Computer use stopped.",
  stopFailed: "Couldn’t stop computer use.",
};
const W = macSessionWords;

/** The chat whose bot has this Mac now, as the engine says it to who may watch; none otherwise. */
export function macSession(
  state: Pick<ClawtrateState, "connection" | "discovery" | "bots" | "tasksByBot">,
): { bot: Bot; task: Task; canStop: boolean } | null {
  const { connection, discovery, bots, tasksByBot } = state;
  // What is running is known only once the engine has given its chats on this very connection: after
  // a reconnect those from before stay in the list. An added Mac's is never shown here.
  if (!liveRead(discovery.tasksRead, connection) || connection.otherComputer?.current) return null;
  for (const bot of bots) {
    const task = tasksByBot[bot.id]?.find((each) => each.usesMac);
    if (task) return { bot, task, canStop: connection.scopes.includes("owner") };
  }
  return null;
}

/**
 * What the running session is called: the permission it waits for, and that the bot is at the Mac only
 * once the engine says a picture reached it.
 */
export const sessionTitle = (bot: Bot, task: Task, mac: string): string =>
  task.macNeeds
    ? W.needs(bot.name, W[task.macNeeds], mac)
    : (task.sawMac ? W.using : W.mayUse)(bot.name, bot.macLevel === "view", mac);
