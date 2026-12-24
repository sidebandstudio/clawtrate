// A bot's Ask first list, as its own changes to it from its chat (#5129) name what is on it: each
// entry a setting of its own, so a later change of another one leaves an earlier line's Undo.
import { settingKey, settingWritten } from "../setting-written.ts";
import type { NewEvent, StateView } from "../types.ts";
import { OWN, ownOf } from "./ask-words.ts";
import type { BotRow } from "./record.ts";

/** What of one bot's list goes on and off it together: the routines' tools, else the one entry. */
export const asksFirstOf = (botId: string, pattern: string): string =>
  `${botId}:${ownOf(pattern)?.tools[0] ?? pattern}`;

/** The bot and the entries such a name is of, those of the engine's own tools in one fixed order. */
export function asksFirstNamed(of: string): { botId: string; patterns: string[] } {
  const at = of.lastIndexOf(":");
  const key = of.slice(at + 1);
  const own = ownOf(`${OWN}${key}`)?.tools.map((tool) => `${OWN}${tool}`);
  return { botId: of.slice(0, at), patterns: own ?? [key] };
}

/** What putting `to` on the bot's list adds beside it: each entry it changes takes its lines' Undo. */
export function asksFirstWritten(
  state: StateView,
  { id, askFirst }: BotRow,
  to: readonly string[],
  commandId: string,
): NewEvent[] {
  const changed = [
    ...to.filter((each) => !askFirst.includes(each)),
    ...askFirst.filter((each) => !to.includes(each)),
  ];
  return [...new Set(changed.map((each) => asksFirstOf(id, each)))].flatMap((of) =>
    settingWritten(state, settingKey("asks-first", of), commandId),
  );
}
