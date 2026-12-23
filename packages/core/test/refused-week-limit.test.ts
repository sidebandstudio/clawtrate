// New work refused because its bot has used its tokens for the week (#4659), said by the error's
// own field and never by its words: as the engine-client throws it, as it crosses a host
// (`refusalFields`), and as a window's bridge throws it again (`bridgeError`). And Send once anyway,
// as the bridge takes it.
import { describe, expect, it } from "vitest";
import {
  bridgeError,
  parseBridgeCommand,
  refusalFields,
  refusedActiveRun,
  refusedWeekLimit,
} from "../src/index.ts";

const WORDS = "Otto has used its 5M tokens this week. New work can start on Monday.";
const LIMIT = {
  botId: "otto",
  botName: "Otto",
  tokens: 5_000_000,
  resetsAt: 1_800_000_000_000,
  mayChange: true,
};
const refused = (weekLimit: unknown) => Object.assign(new Error(WORDS), { weekLimit });

describe("#4659: work refused at a weekly limit", () => {
  it("#4659: is known only by its field, whole, never by its words", () => {
    expect(refusedWeekLimit(refused({ ...LIMIT, other: 1 }))).toEqual(LIMIT);
    for (const error of [
      new Error(WORDS),
      refused(null),
      refused("week-limit"),
      refused({ ...LIMIT, botId: "../otto" }),
      refused({ ...LIMIT, tokens: "5000000" }),
      refused({ ...LIMIT, mayChange: undefined }),
      null,
      WORDS,
    ])
      expect(refusedWeekLimit(error)).toBeNull();
  });

  it("#4659: crosses a host as its own field and is thrown again with it", () => {
    expect(refusalFields(refused(LIMIT))).toEqual({ weekLimit: LIMIT });
    expect(refusalFields(refused({ ...LIMIT, tokens: null }))).toEqual({});
    const none = undefined;
    const again = bridgeError(WORDS, none, none, none, none, none, none, LIMIT);
    expect(again.message).toBe(WORDS);
    expect(refusedWeekLimit(again)).toEqual(LIMIT);
    expect(refusedActiveRun(again)).toBe(false);
    expect(refusedWeekLimit(bridgeError(WORDS))).toBeNull();
  });

  const key = "agent:otto:main";
  const stamp = { gatewayId: "engine-a", target: 1 };
  it.each([
    { type: "sendMessage", key, text: "Hi", mode: "auto", attachmentIds: [] },
    { type: "createTask", botId: "otto", text: "Hi", label: null },
    { type: "sendAgain", key, messageId: "m1" },
    { type: "retryNotRun", key, runId: "r1", stamp },
    { type: "sendSpoken", key, callId: "c1", text: "Hi" },
    { type: "sendSetupMessage", key, text: "Hi", stamp },
    { type: "runRoutineNow", id: "routine-1", listedOn: 1, stamp },
  ])("#4659: $type goes past the limit only when it says so", (command) => {
    expect(parseBridgeCommand({ ...command, pastWeekLimit: true })).toMatchObject({
      type: command.type,
      pastWeekLimit: true,
    });
    for (const past of [false, "true", 1, undefined])
      expect(parseBridgeCommand({ ...command, pastWeekLimit: past })).not.toHaveProperty(
        "pastWeekLimit",
      );
  });
});
