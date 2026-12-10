// The lines the engine writes in a task (`TranscriptItem.engineLine`) that the phone draws, in the
// desktop's words (`packages/ui/src/engine-lines.ts`): what a step on the bot's skills left as it
// was. A bot's made and rename lines come with their buttons, which the phone has yet to draw, so
// they draw nothing for now, as does a kind this build doesn't know. Pure, so the unit tests cover it.

import type { EngineLine } from "@clawtrate/core";
import { engineLineWords, type EngineLineWords } from "../../../../packages/ui/src/engine-lines.ts";

/** The words of a line the phone draws, `bot` its task's bot's name, or null for one it doesn't. */
export const shownEngineLine = (line: EngineLine, bot: string): EngineLineWords | null =>
  line.kind === "skill-left" || line.kind === "skills-left" ? engineLineWords(line, bot) : null;
