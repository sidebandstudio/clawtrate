// The lines the engine writes in a task (`TranscriptItem.engineLine`) that the phone draws, in the
// desktop's words (`packages/ui/src/engine-lines.ts`): what a step on the bot's skills left as it
// was, a call the bot's rules blocked, a subscription a bot checked, words that ended the owner's
// connected accounts in a chat, where the bot moved here from, a new bot it suggested, and, with a
// team, who stopped a run, which has no time of its own.
// A bot's made, rename, learned-skill, move, own-settings, effort, View only and routine lines come
// with their buttons, and are drawn apart (`BotLine`); a kind this build doesn't know draws nothing.
// Pure, so the unit tests cover it.

import type { EngineLine } from "@clawtrate/core";
import { engineLineWords, type EngineLineWords } from "../../../../packages/ui/src/engine-lines.ts";

/**
 * A bot's own line: one it made, its own rename, a skill it learned, its move of a bot, its change
 * to its own job, instructions or Ask before changes, to its effort or fast mode, to View only of its
 * Mac, or to a routine.
 */
export type BotOwnLine = Extract<
  EngineLine,
  {
    kind:
      | "bot-made"
      | "bot-renamed"
      | "skill-learned"
      | "runs-on-changed"
      | "bot-setting-changed"
      | "run-setting-changed"
      | "mac-view-only"
      | "routine-changed";
  }
>;

/**
 * The words of a line the phone draws, `bot` its task's bot's name, or null for one it doesn't.
 * `machine` is the engine's computer as a sentence names it (`machineName`), where a device is marked.
 */
export const shownEngineLine = (
  line: EngineLine,
  bot: string,
  machine?: string,
): EngineLineWords | null =>
  line.kind === "skill-left" ||
  line.kind === "skills-left" ||
  line.kind === "blocked" ||
  line.kind === "subscription-checked" ||
  line.kind === "accounts-ended" ||
  line.kind === "run-stopped" ||
  line.kind === "bot-moved" ||
  line.kind === "bot-proposed"
    ? engineLineWords(line, bot, false, undefined, machine)
    : null;
