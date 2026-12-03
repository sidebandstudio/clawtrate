// A question card's answer or dismissal goes with the stamp of the card as drawn (#1255), as the
// iPhone's does: core then sends nothing to another gateway at the same address, and after a lost
// reply reads the gateway's open questions before anything goes again, so nothing is answered
// twice. A refusal comes back in core's own words, for the card's "Couldn't send." line.

import type { BridgeCommand, ClawtrateState } from "@clawtrate/core";
import { screenStamp, type ShownStamp } from "../stamp.ts";

/** What a press sends, before its stamp. */
export type QuestionPress =
  | Omit<Extract<BridgeCommand, { type: "answerQuestion" }>, "stamp">
  | Omit<Extract<BridgeCommand, { type: "dismissQuestion" }>, "stamp">;

/** Where the stamp's wait reads the connection: the bridge. */
type StateSource = {
  getState(): Pick<ClawtrateState, "connection">;
  subscribe(listener: (state: Pick<ClawtrateState, "connection">) => void): () => void;
};

/**
 * Sends the press stamped with where the card was drawn, through the card's own `invoke` (which
 * sends nothing this connection may not answer); resolves to why it wasn't taken, or null.
 */
export async function pressQuestion(
  source: StateSource,
  invoke: (command: BridgeCommand) => Promise<unknown>,
  shown: ShownStamp,
  press: QuestionPress,
): Promise<string | null> {
  try {
    await invoke({ ...press, stamp: await screenStamp(source, shown) });
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** A press's refusal, and what the card had recorded when it was pressed. */
export type Refusal = { words: string; over: string | null };

/**
 * The card's "Couldn't send." line. The words core recorded on the card come first; a refusal
 * shows only while the card's recorded words are what they were at the press, so core refused it
 * without recording it, and it gives way once they change.
 */
export const failureWords = (refused: Refusal | null, recorded: string | null): string | null =>
  refused !== null && refused.over === recorded ? refused.words : recorded;
