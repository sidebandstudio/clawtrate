// A bot's tools for Clawtrate's own settings (#3873), each a setting of `setting-changes.ts`: the
// change goes at once, said in a line with Undo, when a person's own message began the run and
// every word in it may make it; else the bot asks with one card, which says what changes and what it
// is now. A change that gives the bot more access always asks, and one that gives it less doesn't ask
// only because the bot asks before changes. Allow does exactly what the card showed, once: a change
// made meanwhile refuses it. A card nobody answers never becomes a yes, and a call whose run was
// stopped changes nothing. Then the tool reads the setting back and says what it found.
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  mayAskFor,
  SETTINGS,
  settingCardId,
  ownerChangeRefusal,
  type SettingEntry,
  type SettingWords,
} from "../setting-changes.ts";
import { settingKey } from "../setting-written.ts";
import { DECLINE } from "../turns/commands.ts";
import { personBegan } from "../turns/run-limit.ts";
import { turnAsks, wordsMayManage } from "../turns/speaker.ts";
import { TURN_LIMIT_MAX_MINUTES, TURN_LIMIT_MIN_MINUTES } from "../wire/frames.ts";
import type { Scope } from "../wire/protocol.ts";
import { commandScope } from "../wire/scopes.ts";
import { AGENT_NAMES } from "../wire/subscription-name.ts";
import { CHANGED, DECLINED, NOT_ANSWERED, STOPPED } from "./asking.ts";
import { SUBSCRIPTION_REFUSALS } from "./subscriptions.ts";
import {
  defineTool,
  goesOn,
  refuse,
  receiptRefusal,
  runningTurn,
  ToolRefusal,
  type ToolContext,
} from "./tool.ts";

const ALLOW = "allow_once";
/** Allow and Don't allow, never Always allow: a yes is for this one change. */
const OPTIONS = [
  { id: ALLOW, label: "Allow" },
  { id: DECLINE, label: "Don't allow" },
] as const;

const NOT_SAVED = "That setting could not be saved. Nothing was changed.";
/** The change was accepted, and the setting isn't what was asked for: what the call's row says. */
const READS_OTHERWISE = "The change was accepted, but the setting reads differently now.";

/**
 * Whether the change asks first: the bot asks before changes, or did when this run began, or the
 * run wasn't begun by a person's own message whose words may all change settings. A setting whose
 * own command needs another right than that always asks. So do one that can't be undone
 * (`SettingEntry.final`), more access (`SettingEntry.access`) and what costs the person money on top
 * of their plan (`SettingEntry.billed`); less access asks only for the sake
 * of the run's words, whatever right its command needs.
 */
function cardFirst(
  context: ToolContext,
  entry: SettingEntry,
  of: string,
  from: unknown,
  to: unknown,
) {
  const access = entry.access?.(from, to);
  if (context.record.view((state) => entry.billed?.(state, of, to))) return true;
  // Refused already where it would ask.
  if (entry.personsOnly) return false;
  if (entry.final || access === "more") return true;
  if (access === "less") return runAsks(context, "manage", false);
  return runAsks(context, commandScope(entry.command));
}

/**
 * Whether what the call does, which needs the right `needs`, asks first in this run; `asks` false
 * where that the bot asks before changes doesn't count.
 */
export function runAsks(context: ToolContext, needs: Scope | undefined, asks = true): boolean {
  if (asks && context.stillAsks?.(context.turnId) === true) return true;
  return context.record.view((state) => {
    const turnId = context.turnId;
    const turn = turnId === undefined ? undefined : state.turn(turnId);
    const theirs =
      turn !== undefined &&
      personBegan(state, turn) &&
      needs === "manage" &&
      wordsMayManage(state, turn.id);
    return (asks && turnAsks(state, context.botId, turnId)) || !theirs;
  });
}

/** The subscriptions whose last look found them signed out, by their ids. */
function signedOutNow({ record, programs }: ToolContext): ReadonlySet<string> {
  const out = record
    .view((state) => state.subscriptions())
    .filter((each) => {
      const seen = programs?.signInOf(each);
      return seen?.state === "not-signed-in" && seen.signedOutBecause !== "unreachable";
    });
  return new Set(out.map(({ id }) => id));
}

/** What the change is now: the setting as it is, and the words of changing it to `to`. */
function now(context: ToolContext, setting: string, of: string, to: unknown) {
  const entry = SETTINGS[setting]!;
  // Before the read below: what is known of a sign-in reads the record itself.
  const signedOut = setting === "subscription-removed" ? signedOutNow(context) : undefined;
  return context.record.view((state) => {
    const from = entry.read(state, of);
    const words = from === undefined ? undefined : entry.words(state, of, from, to, signedOut);
    return { entry, from, words };
  });
}

/** Refuses a call whose own run was stopped or ended: it came late, or its card waited too long. */
export function heldToRun(context: ToolContext): void {
  if (context.signal.aborted || !goesOn(context)) refuse(STOPPED);
}

/**
 * Refuses a call that changes the setting `setting` in a run with words that aren't the original
 * owner's (`mayAskFor`). Before anything is looked up: what is set, and what isn't, is for the
 * owner's words alone to be told.
 */
export function heldToOwner(context: ToolContext, setting: string): void {
  heldToRun(context);
  const { record, turnId } = context;
  const entry = SETTINGS[setting]!;
  if (turnId === undefined || !record.view((state) => mayAskFor(state, entry, turnId)))
    refuse(ownerChangeRefusal(setting));
}

/**
 * Puts the card up and returns once the person allowed it, with the record's sequence as the card
 * came: what they had seen. Else it refuses, with nothing done. `who`:
 * whose Allow it takes, when that isn't only with a team the owner's alone.
 */
export async function ask(
  context: ToolContext,
  key: string,
  words: Pick<SettingWords, "card" | "whole">,
  who?: { ownerOnly: true } | { byOwner: true } | Record<string, never>,
): Promise<number> {
  const { record } = context;
  const turnId = runningTurn(context);
  const request = {
    turnId,
    requestId: settingCardId(key),
    kind: "approval",
    prompt: words.card,
    ...(words.whole !== undefined && { text: words.whole }),
    options: [...OPTIONS],
    status: "open",
    // With a team, only the original owner allows it, as a subscription's.
    ...(who ?? (record.view((state) => state.team()) && { ownerOnly: true })),
    // As every tool's card: tied to its call's item when the call is known by one.
    ...(context.itemId !== undefined && { itemId: context.itemId }),
  };
  let seen = 0;
  const answer = await context.awaitAnswer(turnId, request.requestId, () => {
    const [shown] = context.commit("turn.request", request).events;
    seen = shown?.sequence ?? seen;
    return shown !== undefined;
  });
  if (answer === undefined) {
    if (record.view((state) => state.request(turnId, request.requestId))?.status === "open")
      context.commit("turn.request", { ...request, status: "dismissed", unanswered: true });
    return refuse(goesOn(context) ? NOT_ANSWERED : STOPPED);
  }
  if (!("optionId" in answer) || answer.optionId !== ALLOW) return refuse(DECLINED);
  heldToRun(context);
  return seen;
}

/**
 * Changes the setting `setting` of `of` to `to` for the bot, at once or after its card, and
 * answers what the setting reads afterwards. `already` is what to say when it is `to` already.
 * `offered`: the person didn't ask for it by name, so it goes only by their press on its card.
 */
export async function changeSetting(
  context: ToolContext,
  setting: string,
  of: string,
  to: unknown,
  already: string,
  offered = false,
): Promise<string> {
  heldToOwner(context, setting);
  const before = now(context, setting, of, to);
  if (before.from === undefined) return refuse(NOT_SAVED);
  if (isDeepStrictEqual(before.from, to)) return already;
  if (before.words === undefined) return refuse(NOT_SAVED);
  const { botId, taskId, turnId } = context;
  const payload = { botId, taskId, turnId, setting, of, to };
  const refused = context.refusal("setting.change.bot", payload);
  if (refused !== undefined) return refuse(refused);
  if (offered || cardFirst(context, before.entry, of, before.from, to)) {
    // Whoever may make the change themselves may allow it, where anyone who manages may ask for it.
    await ask(context, settingKey(setting, of), before.words, before.entry.managers && {});
    // Allow does what the card showed: a change made meanwhile, or other names, isn't covered.
    const after = now(context, setting, of, to);
    const same =
      isDeepStrictEqual(after.from, before.from) &&
      after.words?.card === before.words.card &&
      isDeepStrictEqual(after.words.standsFor, before.words.standsFor) &&
      after.words.whole === before.words.whole;
    if (!same) refuse(CHANGED);
  }
  const result = context.commit("setting.change.bot", payload);
  if (result.receipt.status === "refused") throw receiptRefusal(result.receipt, NOT_SAVED);
  // Read back from the record.
  const read = now(context, setting, of, to);
  if (!isDeepStrictEqual(read.from, to))
    throw new ToolRefusal(
      `${READS_OTHERWISE} Read it again before you tell the person or change it again.`,
      { forPerson: READS_OTHERWISE },
    );
  // The line's own sentence, as the person reads it.
  const line = result.events.find((event) => event.kind === "message.sent")!;
  return (
    `${String(line.payload.text)} The task shows a line saying so` +
    (before.entry.final ? "." : ", and the person can undo it.")
  );
}

export const setNewBotsStart = defineTool({
  name: "set_new_bots_start",
  description:
    "Chooses the subscription an agent's new bots start on, as New bots start here in Settings › " +
    "Providers (called Subscriptions in the iPhone app and older apps) does. It moves no bot that " +
    "exists. Use it when the person asks. The task shows a line saying so, and the person can undo " +
    "it. In a run the person's own message didn't start it asks them first. Returns where new bots " +
    "of that agent start now, read back after the change, or why nothing was changed.",
  input: {
    agent: z.enum(["claude", "codex"]).describe("The agent: claude or codex."),
    subscription: z
      .string()
      .describe("The id of one of that agent's subscriptions, from list_subscriptions."),
  },
  ownCard: true,
  async run({ agent, subscription }, context) {
    heldToOwner(context, "new-bots-start");
    const listed = context.record.view((state) => state.subscription(subscription));
    if (listed === undefined || listed.agent !== agent)
      return refuse(
        `That isn't one of ${AGENT_NAMES[agent]}'s subscriptions. list_subscriptions lists them, with their ids.`,
      );
    return changeSetting(
      context,
      "new-bots-start",
      agent,
      subscription,
      "New bots of that agent start there already. Nothing was changed.",
    );
  },
});

export const renameSubscription = defineTool({
  name: "rename_subscription",
  description:
    "Gives a named subscription another name, as its page in Settings › Providers (called " +
    "Subscriptions in the iPhone app and older apps) does. An agent's own subscription has no name " +
    "to change. It moves no bot and changes no sign-in. Use it when the person asks. The task shows " +
    "a line saying so, and the person can undo it until it is renamed again. In a run the person's " +
    "own message didn't start it asks them first. Returns what it is called now, read back after " +
    "the change, or why nothing was changed.",
  input: {
    subscription: z.string().describe("The subscription's id, from list_subscriptions."),
    name: z
      .string()
      .describe(
        "Its new name alone, as the person gave it, such as Client, without the agent's: one line, " +
          "at most 60 characters, not another subscription of that agent's.",
      ),
  },
  ownCard: true,
  async run({ subscription, name }, context) {
    heldToOwner(context, "subscription-name");
    if (context.record.view((state) => state.subscription(subscription)) === undefined)
      return refuse(SUBSCRIPTION_REFUSALS.noSubscription);
    return changeSetting(
      context,
      "subscription-name",
      subscription,
      // As the engine keeps it, so what is read back is what was set.
      name.trim(),
      "That subscription has that name already. Nothing was changed.",
    );
  },
});

export const removeSubscription = defineTool({
  name: "remove_subscription",
  description:
    "Removes a named subscription: takes it off Clawtrate's list, as Remove on its page in " +
    "Settings › Providers (called Subscriptions in the iPhone app and older apps) does. The bots on " +
    "it, you included, move to where that agent's new bots start, from their next run. Use it only " +
    "when the person asks to remove one or to sign out of one. It doesn't sign out in the agent's " +
    "program: when they said sign out, tell them in your own words that this takes the subscription " +
    "off Clawtrate and that the sign-in itself may stay on the bot's computer. An agent's own " +
    "subscription can't be removed. It can't be undone, so it always asks the person on a card, " +
    "which says which bots move and where. Returns what was done, read back after it, or why " +
    "nothing was changed.",
  input: {
    subscription: z.string().describe("The subscription's id, from list_subscriptions."),
  },
  ownCard: true,
  async run({ subscription }, context) {
    heldToOwner(context, "subscription-removed");
    if (context.record.view((state) => state.subscription(subscription)) === undefined)
      return refuse(SUBSCRIPTION_REFUSALS.noSubscription);
    const on = context.record.view((state) =>
      state.bots().flatMap((bot) => (bot.subscription === subscription ? [bot.id] : [])),
    );
    const removed = await changeSetting(
      context,
      "subscription-removed",
      subscription,
      "gone",
      SUBSCRIPTION_REFUSALS.noSubscription,
    );
    context.checks?.repaired(context, (bot) => on.includes(bot.id));
    return removed;
  },
});

export const setRunTimeLimit = defineTool({
  name: "set_run_time_limit",
  description:
    "Sets how many minutes a reply may take before Clawtrate stops it, for every bot, as Stop a reply " +
    "that runs longer than in Settings › General does. It isn't how many runs a day a bot may have: " +
    "that is set_run_limit. It holds at once, for replies going on too, so one that has taken longer " +
    "stops, yours included. Use it when the person asks. The task shows a line saying so, and the " +
    "person can undo it. In a run the person's own message didn't start it asks them first. Returns " +
    "the limit now, read back after the change, or why nothing was changed.",
  input: {
    minutes: z
      .number()
      .int()
      .min(TURN_LIMIT_MIN_MINUTES)
      .max(TURN_LIMIT_MAX_MINUTES)
      .describe("How many minutes a reply may take, a whole number."),
  },
  ownCard: true,
  run: ({ minutes }, context) =>
    changeSetting(
      context,
      "turn-limit",
      "every-bot",
      minutes,
      "Replies stop after that long already. Nothing was changed.",
    ),
});

/** The tools that change a setting with the one line and the one card above. */
export const SETTING_CHANGE_TOOLS = [
  setNewBotsStart,
  renameSubscription,
  removeSubscription,
  setRunTimeLimit,
];
