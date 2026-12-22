// Where a task's conversation was made, as the record keeps it with its id.

import { createHash } from "node:crypto";
import { ownSettingsOnly } from "@clawtrate/agents";
import type { BotSetup } from "./runner.ts";

/**
 * The subscription, and for a conversation on a machine bots work on, that machine. A conversation
 * goes on only where it was made.
 */
export const madeOn = (subscription: string, machine: string | undefined): string =>
  machine === undefined ? subscription : `${subscription}@${machine}`;

/**
 * The bot's `AGENTS.md` where the engine gives it because its program runs with the person's own
 * settings alone (`ownSettingsOnly`), "" when it has none; undefined for every other conversation
 * made here, whose program loads the file itself. Neither kind goes on as the other, so each has
 * the text once. The program takes start text only as a conversation begins, so a changed one goes
 * with the next turn's note.
 */
export function givenInstructions(
  bot: BotSetup,
  machine: string | undefined,
): { text: string; hash: string } | undefined {
  if (machine !== undefined || !ownSettingsOnly(bot.agent, bot.botRules)) return undefined;
  const text = (
    bot.parts === undefined
      ? bot.instructions
      : (bot.parts.find((part) => part.kind === "instructions")?.text ?? "")
  ).trim();
  return { text, hash: createHash("sha256").update(text).digest("hex").slice(0, 16) };
}

/** Stands in the task's row between the subscription and the hash; no subscription's id holds a `#`. */
const GIVEN = "#given:";

/** The task's row of a conversation: its subscription, with the hash of the instructions it was given. */
export const keptMadeOn = (subscription: string, given: string | undefined): string =>
  given === undefined ? subscription : subscription + GIVEN + given;

/** The two back from the row. Only the subscription ever leaves the engine as one. */
export function readMadeOn(kept: string): { subscription: string; given: string | null } {
  const [subscription, given] = kept.split(GIVEN) as [string, string?];
  return { subscription, given: given ?? null };
}
