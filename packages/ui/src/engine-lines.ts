// The words of a line the engine wrote in a task (`engineLine`), for any screen: plain text, no
// React and no DOM, so the phone takes them too. A path is given apart, for the code face.
import type { EngineLine } from "@clawtrate/core";
import { blockedWords } from "./bots/rule-words.ts";

/** A line's words: `path`, when it has one, goes between `before` and `after`. */
export type EngineLineWords = { before: string; path: string | null; after: string };

const plain = (text: string): EngineLineWords => ({ before: text, path: null, after: "" });

/** A product bots are brought over from, by its own name. */
export const PRODUCT_NAMES: Readonly<Record<"openclaw" | "hermes", string>> = {
  openclaw: "OpenClaw",
  hermes: "Hermes",
};

/** The programs a `tools-shadowed` line names, as a person knows them (`ENGINE_AGENT_NAMES`). */
const SHADOWING_PROGRAMS: Readonly<Record<string, string>> = {
  claude: "Claude Code",
  codex: "Codex",
};

/** "7 Dec" in the reader's own order. */
export const dayOf = (at: number): string =>
  new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });

/** The line where a conversation brought over ends, and what follows it. */
export const freshStartWords = (product: "openclaw" | "hermes", at: number, bot: string) => ({
  title: `Brought over from ${PRODUCT_NAMES[product]} on ${dayOf(at)}`,
  line: `${bot} starts fresh from here, with its memory.`,
});

/**
 * A learned skill's row, the same on every screen: what the bot did, what Undo is doing, or what it
 * did once the record says so.
 */
export function skillLineWords(
  line: Extract<EngineLine, { kind: "skill-learned" }>,
  working = false,
): string {
  const made = line.change === "made";
  if (line.undone) {
    return made ? `Archived the skill ${line.name}` : `Put back the earlier skill ${line.name}`;
  }
  if (working) return `Undoing the skill ${line.name}…`;
  return made ? `Learned a skill: ${line.name}` : `Updated the skill ${line.name}`;
}

/**
 * What a line says; `bot` is the task's bot's name. `working` is a line's own action under way
 * (Undo, on a bot's made line or its own rename). A line with an action gets only its words;
 * its buttons and what became of them are the screen's. Null for a kind this build doesn't know.
 */
export function engineLineWords(
  line: EngineLine,
  bot: string,
  working = false,
): EngineLineWords | null {
  switch (line.kind) {
    case "fresh-start":
      return plain(freshStartWords(line.product, line.at, bot).title);
    case "skill-left": {
      if (line.reason === "place") {
        return { before: `${bot}'s skills couldn't be set up in `, path: line.path, after: "." };
      }
      const what = line.name === null ? "A skill isn't" : `The skill "${line.name}" isn't`;
      return {
        before: `${what} set up: something at `,
        path: line.path,
        after: " is in the way. It was left as it is.",
      };
    }
    case "skills-left":
      return plain(`${line.count} more couldn't be set up.`);
    case "tools-shadowed": {
      const program = SHADOWING_PROGRAMS[line.agent];
      if (program === undefined) return null;
      return plain(
        `${bot} can't use Clawtrate's tools: ${program} has another tool server named “clawtrate”. ` +
          `Rename or remove that server in ${program}'s settings.`,
      );
    }
    case "blocked":
      return plain(blockedWords(line.what, line.rule));
    case "bot-made":
      return plain(
        line.undone
          ? `${line.name} was removed.`
          : working
            ? `Removing ${line.name}…`
            : `${bot} made ${line.name}.`,
      );
    case "bot-renamed":
      return plain(
        line.undone
          ? `Back to ${line.from}.`
          : working
            ? `Putting back ${line.from}…`
            : `${line.from} renamed itself to ${line.to}.`,
      );
    case "skill-learned":
      return plain(skillLineWords(line, working));
    default:
      return null;
  }
}
