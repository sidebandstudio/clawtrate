// The chat that was open last, asked for as the window starts (#7238): its first drawing takes a while,
// and the engine reads the chat meanwhile instead of after it.
import { botMainConversation, type ClawtrateBridge, type ClawtrateState } from "@clawtrate/core";
import { chatBotId, chatTasks, shownConversation } from "./selection.ts";

/** How long it is held for a window that opens something else: until then its shell has opened it. */
export const AHEAD_MS = 10_000;

/** Its key, as the shell will open it; null while the engine hasn't listed it, or with nothing kept. */
function lastChat({ botHomeId = "", connection, tasksByBot }: ClawtrateState): string | null {
  const bot = chatBotId(botHomeId);
  // A list kept from last time is drawn before the engine answers, and nothing can be read then.
  if (bot === null || connection.status !== "connected" || connection.saved) return null;
  const tasks = tasksByBot[bot];
  if (!tasks?.length) return null;
  const main = botMainConversation(bot, tasks);
  return shownConversation(tasks, chatTasks(botHomeId)[bot], null, main).key;
}

/**
 * Asks for it before the page is drawn, or with the first list of chats when that comes later. The
 * shell's own open takes the read over (`prefetchTask`); one it never opens is let go.
 */
export function askLastChatAhead(bridge: ClawtrateBridge): void {
  const { prefetchTask } = bridge;
  if (prefetchTask === undefined) return;
  let stop = () => {};
  const ask = (state: ClawtrateState): boolean => {
    const key = lastChat(state);
    if (key === null) return false;
    stop();
    setTimeout(prefetchTask(key, 0), AHEAD_MS);
    return true;
  };
  if (ask(bridge.getState())) return;
  stop = bridge.subscribe(ask);
  setTimeout(stop, AHEAD_MS);
}
