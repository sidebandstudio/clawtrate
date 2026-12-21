// An answer bound to the gateway its card was shown on (`answerQuestion`'s `stamp`, #57): it never
// goes to another gateway, even one with the same task and question ids at the same address, nor
// across an opening of the task, and an earlier answer whose reply was lost is settled on the
// gateway before another goes. Without a stamp nothing changes (the desktop's answers).

import { describe, expect, it } from "vitest";
import { parseBridgeCommand } from "../src/bridge.ts";
import { KEY } from "./client-harness.ts";

const ASK = "ask_1";

describe("an answer stamped with the gateway its card was shown on (#57)", () => {
  it("keeps its stamp when the command comes over a bridge, and refuses a malformed one", () => {
    const stamp = { gatewayId: "gateway-test", target: 3 };
    for (const command of [
      { type: "answerQuestion", key: KEY, questionId: ASK, answers: { color: ["Teal"] }, stamp },
      { type: "dismissQuestion", key: KEY, questionId: ASK, stamp },
    ] as const) {
      expect(parseBridgeCommand(command)).toEqual(command);
      expect(() => parseBridgeCommand({ ...command, stamp: { gatewayId: 7 } })).toThrow();
    }
    expect(parseBridgeCommand({ type: "dismissQuestion", key: KEY, questionId: ASK })).toEqual({
      type: "dismissQuestion",
      key: KEY,
      questionId: ASK,
    });
  });
});
