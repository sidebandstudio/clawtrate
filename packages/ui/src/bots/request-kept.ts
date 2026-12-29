// A new bot's first request, from the moment its bot is made until its engine has it (#6638), kept
// as a message on its way is (`kept-sends.ts`): in the browser's storage, for the bot's own main
// chat. When the app ends meanwhile, that chat asks its engine at the next start whether it has the
// request, under the id it goes under, and puts it in the message field when it doesn't. Words of
// New bot's that no press sent are kept so too, until they are in that field.
import { mainTaskKey, newSendId } from "@clawtrate/core";
import { endSends, keepLeft, keepSend, keepsSend, type KeptSend } from "../kept-sends.ts";
import { resentForm } from "./bot-forms.ts";
import type { MadeBot } from "./first-request-window.ts";
import type { SetupAsk } from "./setup-ask.ts";

type Words = { id?: string; text: string };
type Kept = { bot: MadeBot; words: Words; held: ReturnType<typeof keepSend> };
/** Those this window still has to send or to place, by their ids. */
const kept = new Map<string, Kept>();

const chatOf = ({ on, botId }: MadeBot) => `engine:${on}|${mainTaskKey(botId)}`;
const keptOf = (id: string, text: string, { made }: MadeBot): KeptSend => ({
  ...{ id, at: Date.now(), request: true, emptied: true, text, handTo: null },
  ...(made !== undefined && { made }),
  ...{ chips: [], tasks: [], files: [], quotes: [] },
});

/** The id the first request of the form `formId` goes under: the same for every try of it. */
export function requestIdOf(formId: string): string {
  const id = formId.replaceAll("-", "").toLowerCase();
  return /^[0-9a-f]{32}$/.test(id) ? `message-send:${id}` : `${formId}:ask`;
}

/** Keeps `words` for the bot its engine made, until `requestOver`. */
export function keepRequest(bot: MadeBot, words: Words | undefined): void {
  if (bot.on === null || words?.id === undefined || kept.has(words.id)) return;
  const held = keepSend(chatOf(bot), keptOf(words.id, words.text, bot));
  kept.set(words.id, { bot, words, held });
}

/** Its engine has it, it is in the message field, or the person took it away. */
export function requestOver(id: string | undefined): void {
  if (id === undefined) return;
  kept.get(id)?.held.settled();
  kept.delete(id);
}

/** Those whose chat says what became of them (`requestLeft`), by their ids. */
const left = new Set<string>();
/**
 * Nobody can say now whether it arrived: its chat says so, and asks its engine until it can. False
 * when none is kept.
 */
export function requestLeft(id: string | undefined): boolean {
  if (id === undefined || kept.get(id)?.held.leaves(true) !== true) return false;
  left.add(id);
  return kept.delete(id);
}
/** Whether its chat says of it that nobody knows, and so not that it is being sent. */
export const requestIsLeft = (id: string): boolean => left.has(id);

/** Whether the storage has it. */
export const requestKept = (id: string | undefined): boolean =>
  id !== undefined && kept.get(id)?.held.kept() === true;

/**
 * The request pressed again once its engine refused it: under an id of its own, as its engine answers
 * the one before as it did then. Kept under that before the other goes. One that may have arrived
 * goes under the id it had, always.
 */
export function requestAgain(ask: SetupAsk): SetupAsk {
  if (ask.unsure || !ask.id?.startsWith("message-send:")) return ask;
  const before = kept.get(ask.id);
  const next = { ...ask, id: newSendId() };
  if (before) keepRequest(before.bot, next);
  // With no room for it there its form stands, and says under which id it goes.
  if (!requestKept(next.id)) resentForm(ask.stamp?.gatewayId ?? null, ask.form, next.id);
  requestOver(ask.id);
  return next;
}

/** What an earlier start left of a Create whose bot is known now: its chat asks for it. */
export function requestFound(bot: MadeBot, id: string, text: string): boolean {
  // Kept for that bot already, as the app ended before its form went: what is known of it stands.
  return bot.on !== null && (keepsSend(id) || keepLeft(chatOf(bot), keptOf(id, text, bot)));
}

/** The host's own id for those it has sent, by the id they went under; null where it named none. */
const sentAs = new Map<string, string | null>();
export function requestSentAs(id: string | undefined, messageId: string | undefined): void {
  if (id !== undefined) sentAs.set(id, messageId ?? null);
}
/** As `requestSentAs` was told; undefined until then. */
export const sentIdOf = (id: string): string | null | undefined => sentAs.get(id);

/** A bot made again under the id of one that is gone never gets the words kept for that one. */
export function endRequests(on: string, bots: readonly { id: string; createdAt?: number }[]): void {
  endSends(`engine:${on}|`, ({ made }, key) => {
    if (made === undefined) return false;
    const bot = bots.find(({ id }) => chatOf({ on, botId: id, made }) === key);
    return bot !== undefined && bot.createdAt !== made;
  });
}
