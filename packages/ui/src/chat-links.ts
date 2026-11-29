// Clawtrate links into a bot's chat (docs/design/links.md, F-248): what a validated link the host
// hands over leads to, judged on the state the app already has. A link adds no gateway call and
// asks for no access; it waits only while startup's connection and discovery are under way.

import type { ChatLink, ClawtrateState, HostInfo } from "@clawtrate/core";
import { canWrite } from "./access.ts";

/** Why a link can't open, in the order section 3 checks them. */
export type LinkRefusal =
  "invalid" | "no-gateway" | "unavailable" | "different" | "unknown-bot" | "no-chat" | "read-only";

/** The reason the "Can't open link" card gives for each refusal. */
export const LINK_REFUSALS: Record<LinkRefusal, string> = {
  invalid: "This Clawtrate link is invalid. Ask for a new link.",
  "no-gateway":
    "Clawtrate isn't connected to a gateway. Connect to the right gateway, then open the link again.",
  unavailable:
    "Clawtrate couldn't verify the gateway or load its bots and chats. Open the link again when they're available.",
  different:
    "This link is for a different gateway. Connect to that gateway, then open the link again.",
  "unknown-bot": "This bot isn't on the connected gateway. Check the link or ask for a new one.",
  "no-chat": "This bot has no chat to open.",
  "read-only": "This device can read this chat. It can't edit the draft.",
};

/** What the status line above the composer says once a link's text is in it. */
export const LINK_ADDED = "Link text added to your draft. Nothing was sent.";

/**
 * What "Replace your draft?" says (links.md, section 2): Replace draft puts the link's text in
 * place of the draft's words, and its files and its chosen skill or command stay.
 */
export function replaceWords(bot: string, files: number, chips: number): string {
  const attached = files === 1 ? "attached file" : "attached files";
  const kept =
    files > 0 && chips > 0
      ? ` Its ${attached} and its skill or command stay.`
      : files > 0
        ? ` Its ${attached} ${files === 1 ? "stays" : "stay"}.`
        : chips > 0
          ? " Its skill or command stays."
          : "";
  return `You already have a draft in this chat with ${bot}. Replacing it puts the link's text in place of its words.${kept}`;
}

export type LinkOutcome =
  { kind: "wait" } | { kind: "refuse"; refusal: LinkRefusal } | { kind: "open"; botId: string };

const WAIT: LinkOutcome = { kind: "wait" };
const refuse = (refusal: LinkRefusal): LinkOutcome => ({ kind: "refuse", refusal });

/**
 * Where a link leads now: a chat to open, a refusal, or a wait while this connection's first try,
 * or its bots and tasks, are still coming. `link` is null for one the host found invalid.
 */
export function linkOutcome(
  link: ChatLink | null,
  state: Pick<ClawtrateState, "connection" | "discovery" | "bots" | "tasksByBot">,
  info: Pick<HostInfo, "readOnly">,
): LinkOutcome {
  if (!link) return refuse("invalid");
  const { connection, discovery } = state;
  if (connection.status !== "connected") {
    // A try under way, at startup or after a drop, has its outcome still to come. One that failed
    // says so (`error`) and waits for its next try (`retryAt`): no gateway is connected now.
    const trying =
      (connection.status === "connecting" || connection.status === "reconnecting") &&
      connection.error === null &&
      connection.retryAt === null;
    return trying ? WAIT : refuse("no-gateway");
  }
  if (discovery.status === "error") return refuse("unavailable");
  // The lists of this connection, read after its identity settled (`bootstrap`): a list from an
  // earlier connection proves nothing about this gateway.
  const read = discovery.tasksRead;
  const loaded =
    discovery.status === "ready" &&
    read !== null &&
    read.target === connection.target &&
    read.connectedAt === connection.connectedAt;
  if (!loaded) return WAIT;
  if (connection.gatewayId === null) return refuse("unavailable");
  if (connection.gatewayId !== link.gateway) return refuse("different");
  if (!state.bots.some((bot) => bot.id === link.bot)) return refuse("unknown-bot");
  // A list the gateway cut short (`partial`) can't prove the bot has no chat.
  if ((state.tasksByBot[link.bot]?.length ?? 0) === 0)
    return refuse(discovery.partial ? "unavailable" : "no-chat");
  if (!canWrite(connection, info)) return refuse("read-only");
  return { kind: "open", botId: link.bot };
}
