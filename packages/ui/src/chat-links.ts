import {
  botMainConversation,
  type Bot,
  type BotHome,
  type ChatLink,
  type ChatLinkDelivery,
  type ChatServiceName,
  type ClawtrateState,
  type Task,
} from "@clawtrate/core";
import type { AskedService } from "./connections/ServiceLinks.tsx";
import { homeInside } from "./computer-title.ts";
import { homeLabel } from "./format.ts";

/** A link that opens a chat, or can't. */
export type ChatDelivery = Exclude<
  ChatLinkDelivery,
  { status: "pair" | "connections" | "waiting" }
>;

/** What the sidebar says about a chat link (F-248). */
export const LINK_WORDS = {
  added: "Link text added to your draft. Nothing was sent.",
  invalid: "That link can't be opened. It isn't a whole Clawtrate chat link.",
  notPaired: "That chat is on a computer you haven't added to this app.",
  offline: (machine: string) => `${machine} isn't connected, so that chat can't open.`,
  here: "this computer",
  noBot: (machine: string) => `That bot isn't on ${machine} any more.`,
  noTask: (machine: string) => `That task isn't on ${machine} any more.`,
  /** While it waits (`useChatLinkWait`); `machine` is null until it is known which one it is for. */
  waiting: (machine: string | null) => `A link is waiting for ${machine ?? "its computer"}.`,
  /** Offered: nothing opens until the person presses Open. */
  ready: (machine: string | null) => `Open your link's chat${machine ? ` on ${machine}` : ""}?`,
  open: "Open",
  unread: (machine: string) => `${machine} hasn't listed its chats, so that one can't open.`,
  unknown: "That chat's computer isn't connected, or you haven't added it to this app.",
} as const;

/**
 * Where a chat link leads: the bot and task it names on the machine whose engine id it carries,
 * the bot's main conversation when it names no task, or why it opens nothing. `botHomes` is the
 * window's machines, or undefined while there is one, whose engine id is `gatewayId`.
 */
export function chatLinkTarget(
  delivery: ChatDelivery,
  botHomes: readonly BotHome[] | undefined,
  gatewayId: string | null,
  botsOn: (home: BotHome | undefined) => readonly Bot[],
  tasksOf: (bot: Bot) => readonly Task[],
): { refusal: string } | { link: ChatLink; bot: Bot; task: Task } {
  if (delivery.status === "invalid") return { refusal: LINK_WORDS.invalid };
  const { link } = delivery;
  const home = botHomes?.find((each) => each.gatewayId === link.gateway);
  if (botHomes ? !home : gatewayId !== link.gateway) return { refusal: LINK_WORDS.notPaired };
  if (home && !home.connected) return { refusal: LINK_WORDS.offline(homeLabel(home)) };
  const where = home ? homeInside(home) : LINK_WORDS.here;
  const bot = botsOn(home).find((each) => each.id === link.bot);
  if (!bot) return { refusal: LINK_WORDS.noBot(where) };
  const tasks = tasksOf(bot);
  const task =
    link.task === undefined
      ? botMainConversation(bot.id, tasks)
      : tasks.find((each) => each.key === link.task);
  return task ? { link, bot, task } : { refusal: LINK_WORDS.noTask(where) };
}

/**
 * What a link to Settings › Connections opens there, once the engine has said what it offers:
 * undefined until then, null for nothing. Nothing opens for a service it doesn't offer, nor for the
 * way back from a linking on another engine, whose question isn't here, or with that service's page
 * on screen already (`shown`). While Settings is open and linking asks something, only its own way
 * back opens anything: any web page can hold the other links, and opening afresh would choose the
 * first bot again.
 */
export function connectionsAsked(
  { engine, service }: Omit<Extract<ChatLinkDelivery, { status: "connections" }>, "id" | "status">,
  {
    connection,
    discovery,
    serviceLinks,
  }: Pick<ClawtrateState, "connection" | "discovery" | "serviceLinks">,
  { settingsOpen, shown }: { settingsOpen: boolean; shown: ChatServiceName | null },
): AskedService | null | undefined {
  if (connection.status !== "connected" || !discovery.tasksRead) return undefined;
  const offered = serviceLinks?.offered ?? [];
  const step = serviceLinks?.linking?.step;
  const back = engine !== undefined;
  if (back && (engine !== connection.gatewayId || service === shown)) return null;
  if (!back && settingsOpen && (step === "command" || step === "confirm" || step === "linking"))
    return null;
  const opens = service === null ? offered.length > 0 : offered.includes(service);
  return opens ? { service, back } : null;
}
