// What a scripted agent in these checks plays a turn by: the words another bot sent, when the turn
// is given them as a brief or a reply in a handoff of its own, else the turn's own text.
import type { TurnInput } from "../packages/agents/src/index.ts";

/** The one entry of a brief's handoff: its intro, then who sent it and when, then its words. */
const BRIEF = /<task-history>\n\n[^\n]*\n\n\[[^\]\n]+\]\n([\s\S]*?)\n\n<\/task-history>/;

export function briefWords(turn: Pick<TurnInput, "text" | "context">): string {
  return (turn.context === undefined ? undefined : BRIEF.exec(turn.context)?.[1]) ?? turn.text;
}
