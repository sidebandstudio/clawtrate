import {
  botMainConversation,
  type Bot,
  type BotHome,
  type ChatLink,
  type ChatLinkDelivery,
  type Task,
} from "@clawtrate/core";

/** What the sidebar says about a chat link (F-248). */
export const LINK_WORDS = {
  added: "Link text added to your draft. Nothing was sent.",
  invalid: "That link can't be opened. It isn't a whole Clawtrate chat link.",
  notPaired: "That chat is on a machine this Mac isn't paired with.",
  offline: (machine: string) => `${machine} isn't connected, so that chat can't open.`,
  here: "this machine",
  noBot: (machine: string) => `That bot isn't on ${machine} any more.`,
  noTask: (machine: string) => `That task isn't on ${machine} any more.`,
} as const;

/**
 * Where a chat link leads: the bot and task it names on the machine whose engine id it carries,
 * the bot's main conversation when it names no task, or why it opens nothing. `botHomes` is the
 * window's machines, or undefined while there is one, whose engine id is `gatewayId`.
 */
export function chatLinkTarget(
  delivery: Exclude<ChatLinkDelivery, { status: "pair" }>,
  botHomes: readonly BotHome[] | undefined,
  gatewayId: string | null,
  botsOn: (home: BotHome | undefined) => readonly Bot[],
  tasksOf: (bot: Bot) => readonly Task[],
): { refusal: string } | { link: ChatLink; bot: Bot; task: Task } {
  if (delivery.status === "invalid") return { refusal: LINK_WORDS.invalid };
  const { link } = delivery;
  const home = botHomes?.find((each) => each.gatewayId === link.gateway);
  if (botHomes ? !home : gatewayId !== link.gateway) return { refusal: LINK_WORDS.notPaired };
  if (home && !home.connected) return { refusal: LINK_WORDS.offline(home.name) };
  const where = home?.name ?? LINK_WORDS.here;
  const bot = botsOn(home).find((each) => each.id === link.bot);
  if (!bot) return { refusal: LINK_WORDS.noBot(where) };
  const tasks = tasksOf(bot);
  const task =
    link.task === undefined
      ? botMainConversation(bot.id, tasks)
      : tasks.find((each) => each.key === link.task);
  return task ? { link, bot, task } : { refusal: LINK_WORDS.noTask(where) };
}
