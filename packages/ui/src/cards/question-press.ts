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

type Host = {
  getState(): Pick<ClawtrateState, "connection">;
  subscribe(listener: (state: Pick<ClawtrateState, "connection">) => void): () => void;
  invoke(command: BridgeCommand): Promise<unknown>;
};

/** Sends the press stamped with where the card was drawn; resolves to why it wasn't taken, or null. */
export async function pressQuestion(
  host: Host,
  shown: ShownStamp,
  press: QuestionPress,
): Promise<string | null> {
  try {
    await host.invoke({ ...press, stamp: await screenStamp(host, shown) });
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}
