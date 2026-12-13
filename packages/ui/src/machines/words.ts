// The words of Settings, Machines (controls.md section 15), from the engine's
// facts. Nothing here decides a verdict: each sentence says what the gateway's
// settings store or what the gateway reported.

import { choiceOf, type ApprovalLevels, type DefaultsChoice } from "@clawtrate/core";
import { stampTime } from "../format.ts";

/** A list of names in a sentence: "Pip", "Pip and Marlow", "Pip, Marlow and Otto". */
export function names(list: readonly string[]): string {
  if (list.length <= 1) return list[0] ?? "";
  return `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;
}

/** "Last seen 5:12 PM (connect)", with the gateway's reason as given. */
export function lastSeen(
  seen: { lastSeenAt: number | null; lastSeenReason: string | null },
  now: number,
): string {
  if (seen.lastSeenAt === null) return "Last seen: not reported";
  const reason = seen.lastSeenReason ? ` (${seen.lastSeenReason})` : "";
  return `Last seen ${stampTime(seen.lastSeenAt, now)}${reason}`;
}

/** A machine's state: "Connected" or "Not connected · Last seen …". */
export function nodeState(
  node: { connected: boolean; lastSeenAt: number | null; lastSeenReason: string | null },
  now: number,
): string {
  return node.connected ? "Connected" : `Not connected · ${lastSeen(node, now)}`;
}

export const CHOICE_WORDS: Record<DefaultsChoice, string> = {
  always: "Ask every time",
  miss: "Ask for commands not on the allowlist",
  allow: "Allow every command",
  never: "Never allow",
};

/** A file's levels as stored: one of the four choices by name, or the pair as it is. */
export function levelsWords(levels: ApprovalLevels): string {
  const choice = choiceOf(levels);
  if (choice) return CHOICE_WORDS[choice];
  if (levels.security === null && levels.ask === null) return "No levels set";
  return `security ${levels.security ?? "not set"}, ask ${levels.ask ?? "not set"}`;
}
