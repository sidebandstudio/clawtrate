// What an agent's program offers to run by name from a message, as an adapter reports it and the
// engine keeps it. The program's texts are data: each is cleaned and cut, the list is bounded, and
// an entry whose name is not one word that fits is left out. Nothing here refuses.
//
// Only kinds that do their work inside a turn are kept: a skill; a plugin's command
// (`plugin:name`); a command that is not the program's own (one the person or the bot keeps as a
// prompt, or a tool server's); and a command of the program's own only when `KEPT_OWN_COMMANDS`
// names it. Whatever else the program offers (changing the session, its settings, its sign-in or
// its tools, or ending it) is left out, so a person never runs it behind the engine's record.
import type { AgentCommand } from "./adapter.ts";
import { cleanText } from "./text.ts";

/** The most entries a list holds; the rest are cut. */
export const COMMANDS_MAX = 200;
/** The longest name an entry may have; one longer is left out. */
export const COMMAND_NAME_MAX_CHARS = 64;
/** The longest description or hint; a longer one is cut. */
export const COMMAND_TEXT_MAX_CHARS = 160;

/**
 * Each program's own commands that are kept, by its adapter's kind: each only does work inside a
 * turn or only prints. Any other of a program's own is left out whatever it is, so one a later
 * version adds is not offered until it is named here.
 */
export const KEPT_OWN_COMMANDS: Readonly<Record<string, readonly string[]>> = {
  claude: ["init", "review", "security-review", "context", "usage"],
  codex: [],
};

/** An entry as an adapter gives it: `builtin` when it is one of the program's own commands. */
export interface OfferedCommand extends AgentCommand {
  readonly builtin?: boolean;
}

/** One word: letters and digits, then those and `_`, `-`, `.` and `:` (a plugin's own `plugin:name`). */
const WORD = /^[\p{L}\p{N}][\p{L}\p{N}_.:-]*$/u;

/** A name an entry can be run by: one word of at most `COMMAND_NAME_MAX_CHARS` characters. */
export const isCommandName = (value: unknown): value is string =>
  typeof value === "string" && WORD.test(value) && [...value].length <= COMMAND_NAME_MAX_CHARS;

/**
 * The list as it is kept: each name once, in the program's order, its texts cleaned, and only the
 * kinds kept. An entry marked `builtin` that is neither a skill nor a plugin's is kept only when
 * `keptOwn` (the program's own in `KEPT_OWN_COMMANDS`) names it; what is kept is never marked.
 */
export function agentCommands(given: unknown, keptOwn: readonly string[] = []): AgentCommand[] {
  if (!Array.isArray(given)) return [];
  const commands: AgentCommand[] = [];
  const seen = new Set<string>();
  for (const entry of given as readonly unknown[]) {
    if (commands.length === COMMANDS_MAX) break;
    if (typeof entry !== "object" || entry === null) continue;
    const { name, kind, description, hint, builtin } = entry as Partial<
      Record<keyof OfferedCommand, unknown>
    >;
    if (!isCommandName(name) || seen.has(name)) continue;
    if (kind !== "command" && kind !== "skill") continue;
    const own = kind === "command" && builtin === true && !name.includes(":");
    if (own && !keptOwn.includes(name)) continue;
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
