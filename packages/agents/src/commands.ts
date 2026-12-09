// What an agent's program offers to run by name from a message, as an adapter reports it and the
// engine keeps it. The program's texts are data: each is cleaned and cut, the list is bounded, and
// an entry whose name is not one word that fits is left out. Nothing here refuses.
import type { AgentCommand } from "./adapter.ts";
import { cleanText } from "./text.ts";

/** The most entries a list holds; the rest are cut. */
export const COMMANDS_MAX = 200;
/** The longest name an entry may have; one longer is left out. */
export const COMMAND_NAME_MAX_CHARS = 64;
/** The longest description or hint; a longer one is cut. */
export const COMMAND_TEXT_MAX_CHARS = 160;

/** One word: letters and digits, then those and `_`, `-`, `.` and `:` (a plugin's own `plugin:name`). */
const WORD = /^[\p{L}\p{N}][\p{L}\p{N}_.:-]*$/u;

/** A name an entry can be run by: one word of at most `COMMAND_NAME_MAX_CHARS` characters. */
export const isCommandName = (value: unknown): value is string =>
  typeof value === "string" && WORD.test(value) && [...value].length <= COMMAND_NAME_MAX_CHARS;

/** The list as it is kept: each name once, in the program's order, its texts cleaned. */
export function agentCommands(given: unknown): AgentCommand[] {
  if (!Array.isArray(given)) return [];
  const commands: AgentCommand[] = [];
  const seen = new Set<string>();
  for (const entry of given as readonly unknown[]) {
    if (commands.length === COMMANDS_MAX) break;
    if (typeof entry !== "object" || entry === null) continue;
    const { name, kind, description, hint } = entry as Partial<Record<keyof AgentCommand, unknown>>;
    if (!isCommandName(name) || seen.has(name)) continue;
    if (kind !== "command" && kind !== "skill") continue;
    seen.add(name);
    const about =
      typeof description === "string" ? cleanText(description, COMMAND_TEXT_MAX_CHARS) : "";
    const takes = typeof hint === "string" ? cleanText(hint, COMMAND_TEXT_MAX_CHARS) : "";
    commands.push({
      name,
      kind,
      ...(about === "" ? {} : { description: about }),
      ...(takes === "" ? {} : { hint: takes }),
    });
  }
  return commands;
}
