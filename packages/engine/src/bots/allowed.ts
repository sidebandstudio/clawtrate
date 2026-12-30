// What a bot does without asking: how one action gets on its list, by a person's "Always allow" or
// their Undo of a bot's own taking it off (#3873), and what a line about that action names it by.
import {
  ALLOWED_LIST_CHARS,
  ALLOWED_MAX,
  allowedText,
  sameAllowed,
  type AllowedAction,
} from "@clawtrate/agents";
import { createHash } from "node:crypto";
import { settingKey, settingWritten } from "../setting-written.ts";
import type { NewEvent, StateView } from "../types.ts";
import type { BotRow } from "./record.ts";

const allowedFull = (name: string) =>
  `${name}'s list of what it does without asking is full. Remove one in Rules first.`;

/** One bot's one action, as a setting is of it: its text is too long, and too much its own, for a key. */
export const allowedOfBot = (botId: string, action: AllowedAction): string => {
  const { on } = action;
  const text = JSON.stringify([
    action.kind,
    allowedText(action),
    ...(on === undefined ? [] : [on]),
  ]);
  return `${botId}:${createHash("sha256").update(text).digest("hex").slice(0, 16)}`;
};

/** The action put on its bot's list by the command `commandId`; nothing when it is there already. */
export function putOnAllowed(
  state: StateView,
  bot: BotRow,
  action: AllowedAction,
  commandId: string,
): { events: NewEvent[] } | { refused: string } {
  const previous = bot.allowed.find((each) => sameAllowed(each, action));
  if (
    previous &&
    !(
      action.kind === "read_folder" &&
      previous.kind === "read_folder" &&
      previous.folderId !== action.folderId
    )
  )
    return { events: [] };
  // A new yes at the same path replaces the former directory's permission.
  const payload = {
    botId: bot.id,
    allowed: [...bot.allowed.filter((each) => each !== previous), action],
  };
  if (
    payload.allowed.length > ALLOWED_MAX ||
    JSON.stringify(payload.allowed).length > ALLOWED_LIST_CHARS
  )
    return { refused: allowedFull(bot.name) };
  // A line that said it asks again before this loses its Undo.
  const key = settingKey("asks-again", allowedOfBot(bot.id, action));
  return {
    events: [{ kind: "bot.allowed", payload }, ...settingWritten(state, key, commandId)],
  };
}
