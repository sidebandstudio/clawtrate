// The lines the engine writes in a task (`TranscriptItem.engineLine`) that the phone draws, in the
// desktop's words (`packages/ui/src/engine-lines.ts`): what a step on the bot's skills left as it
// was, and a call the bot's rules blocked. A bot's made and rename lines come with their buttons, and are drawn apart (`BotLine`); a
// kind this build doesn't know draws nothing. Pure, so the unit tests cover it.

import type { EngineLine } from "@clawtrate/core";
import { engineLineWords, type EngineLineWords } from "../../../../packages/ui/src/engine-lines.ts";

/** A bot's own line: one it made, or its own rename. */
export type BotOwnLine = Extract<EngineLine, { kind: "bot-made" | "bot-renamed" }>;

/** The words of a line the phone draws, `bot` its task's bot's name, or null for one it doesn't. */
export const shownEngineLine = (line: EngineLine, bot: string): EngineLineWords | null =>
  line.kind === "skill-left" || line.kind === "skills-left" || line.kind === "blocked"
    ? engineLineWords(line, bot)
    : null;
