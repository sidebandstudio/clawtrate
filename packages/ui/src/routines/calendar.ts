// Whether a routine's runs can read the person's calendar, by what the engine tells its owner. Only
// an owner is told of accounts: for anyone else nothing is known, and nothing is offered.
import { denyingRule, TOOL_SERVER_NAME } from "@clawtrate/agents/rules";
import type { Bot, ClawtrateState } from "@clawtrate/core";
import { fits } from "../connections/task-words.ts";
import { accountState, allowedFor } from "../connections/words.ts";
import { readPreference, writePreference } from "../preferences.ts";
import type { Draft } from "./draft.ts";
import type { RoutineTemplate } from "./templates.ts";

/**
 * "read": the bot's runs read it without asking. "add": it can be set up here. Null: neither, or not
 * known, as where each read asks first and a run at eight would wait for the person.
 */
export function calendarFor(
  { connection, connections }: Pick<ClawtrateState, "connection" | "connections">,
  bot: Bot | undefined,
): "read" | "add" | null {
  if (!bot || !connections || bot.google?.access !== undefined) return null;
  // Match the engine's tool name, including a rule on its whole server.
  const tool = `mcp__${TOOL_SERVER_NAME}__read_calendar`;
  if (
    connections.readsAsk ||
    bot.askFirst?.includes("read_calendar") ||
    denyingRule(bot.rules?.deny ?? [], tool) ||
    denyingRule(bot.askFirst ?? [], tool)
  )
    return null;
  const offer = connection.google;
  // A saved grant can outlast the engine's calendar support.
  if (offer && !offer.groups.includes("calendar")) return null;
  const { accounts } = connections;
  const read = accounts.filter(
    (account) =>
      accountState(account, offer) === null &&
      allowedFor(account, bot.id).includes("calendar-read"),
  );
  if (read.length > 0) return read.some((account) => account.readsAsk) ? null : "read";
  if (accounts.length === 0) return offer ? "add" : null;
  return accounts.some((account) => !account.readsAsk && fits(account, "calendar", offer))
    ? "add"
    : null;
}

/** The draft with the template's words for a calendar that is there, or for one that isn't. */
export function withCalendar(draft: Draft, template: RoutineTemplate, reads: boolean): Draft {
  const { text, calendarText } = template;
  // Words the person changed are theirs.
  if (calendarText === undefined || (draft.text !== text && draft.text !== calendarText))
    return draft;
  const wanted = reads ? calendarText : text;
  return draft.text === wanted ? draft : { ...draft, text: wanted };
}

const DISMISSED = "routineCalendar";
export const calendarDismissed = () => readPreference(DISMISSED) === "dismissed";
export const dismissCalendar = () => writePreference(DISMISSED, "dismissed");
