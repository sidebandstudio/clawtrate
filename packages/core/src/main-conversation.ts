// A bot's main conversation (docs/design/bot-opens-main.md): what a click on the bot opens, and
// not one of the tasks listed under it. The gateway's own main session for the bot: the row it
// marks main (`isMain`, `classification: "main"`), else the key `agent:<bot>:main`.
//
// Run on development gateways of OpenClaw 2026.10.6 and 2026.11.10: a bot that has no main
// session yet reads at that key as an empty history marked main, subscribing to it makes nothing,
// and the person's first `chat.send` there makes it. With `session.scope: "global"` the gateway
// files it under `global` for that bot and lists no row for it, while `agent:<bot>:main` still
// reads and sends there; so the key is right in both scopes.

import { mapSessionRow } from "./mapping.ts";
import { mainTaskKey } from "./task-actions.ts";
import type { Step } from "./runs.ts";
import type { Bot, ClawtrateState, Task } from "./types.ts";

/** The key of `botId`'s main conversation: the listed row the gateway marks main, else its own key. */
export function botMainConversationKey(botId: string, tasks: readonly Task[] | undefined): string {
  return (
    tasks?.find((task) => task.isMain === true && task.botId === botId)?.key ?? mainTaskKey(botId)
  );
}

/** The tasks listed under a bot: every one but its main conversation, in the order given. */
export function tasksUnderBot<T extends { isMain?: boolean }>(tasks: readonly T[]): T[] {
  return tasks.filter((task) => task.isMain !== true);
}

/** The rows under an unfolded bot before "Show all": the first `cap`, always with the current one. */
export function visibleTasks<T extends { key: string }>(
  tasks: T[],
  currentKey: string | null,
  showAll: boolean,
  cap: number,
): T[] {
  if (showAll || tasks.length <= cap) return tasks;
  const top = tasks.slice(0, cap);
  const current = tasks.find((task) => task.key === currentKey);
  if (current && !top.includes(current)) top[cap - 1] = current;
  return top;
}

/**
 * `botId`'s main conversation: its listed row, or, for a bot the gateway lists none for yet, a
 * stand-in at its key, empty until the person's first message makes it. Nothing is written to
 * open it.
 */
export function botMainConversation(botId: string, tasks: readonly Task[] | undefined): Task {
  const listed = tasks?.find((task) => task.isMain === true && task.botId === botId);
  if (listed) return listed;
  return mapSessionRow({ key: mainTaskKey(botId), agentId: botId, isMain: true })!;
}

/**
 * The engine's `make_bot` tool as each program names a call of it: Codex and the scripted agent
 * as `clawtrate: make_bot`, Claude Code as `mcp__clawtrate__make_bot`.
 */
const MAKE_BOT_CALLS = new Set(["clawtrate: make_bot", "mcp__clawtrate__make_bot"]);

/**
 * The main chat a failed `make_bot` call points to (F-726): its bot's, when the call failed in one
 * of that bot's tasks that is not its main conversation, the only place a bot makes a bot, and the
 * bot is still listed. Read from the record, never from the refusal's words.
 */
export function makeBotMainChat(
  step: Pick<Step, "toolName" | "status"> | undefined,
  taskKey: string,
  state: Pick<ClawtrateState, "bots" | "tasksByBot">,
): { bot: Bot; key: string } | null {
  if (step?.status !== "failed" || !MAKE_BOT_CALLS.has(step.toolName ?? "")) return null;
  const task = Object.values(state.tasksByBot)
    .flat()
    .find((each) => each.key === taskKey);
  const bot = state.bots.find((each) => each.id === task?.botId);
  if (task === undefined || task.isMain === true || bot === undefined) return null;
  return { bot, key: botMainConversationKey(bot.id, state.tasksByBot[bot.id]) };
}

/** What the card of such a call says, on the desktop and the iPhone. */
export const MAKE_BOT_MAIN_CHAT_WORDS = {
  only: (name: string) => `${name} makes new bots only from its main chat.`,
  open: (name: string) => `Open chat with ${name}`,
};
