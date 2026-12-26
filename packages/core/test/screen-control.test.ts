// A bot that can't control the gateway's screen (#1780, F-690): the `computer` call OpenClaw
// 2026.10.6 refuses with `COMPUTER_DRIVER_UNAVAILABLE`, read from the code wherever the gateway puts
// it; the Computer tab's newest call; and Get help opened from it. Every name is made up.

import { describe, expect, it } from "vitest";
import {
  lineOf,
  noScreenControl,
  parseBridgeCommand,
  screenControlRefusal,
  type ActionCall,
} from "../src/index.ts";

const REFUSED = "COMPUTER_DRIVER_UNAVAILABLE: the Gateway desktop provider is unavailable";
/** What the tool adapter returns for the thrown refusal: these details, and the same JSON as text. */
const adapted = (error: string) => ({ status: "error", tool: "computer", error });

function call(more: Partial<ActionCall> = {}): ActionCall {
  const details = adapted(REFUSED);
  return {
    id: "call_1",
    name: "computer",
    args: { action: "screenshot" },
    status: "returned",
    isError: false,
    text: JSON.stringify(details, null, 2),
    details,
    commandBearing: false,
    startedAt: 1_000,
    endedAt: 1_300,
    fromHistory: false,
    ...more,
  };
}

describe("F-690: the refused call's card", () => {
  it("F-690: says the gateway can't control a screen yet, live, from history's text alone, and from a node", () => {
    const plain = "This gateway can't control its computer's screen yet";
    expect(lineOf(call()).detail).toBe(plain);
    expect(lineOf(call()).outcome).toBe("failed");
    // History that kept no details: the result's JSON text.
    expect(lineOf(call({ details: null, fromHistory: true })).detail).toBe(plain);
    // A node's refusal comes wrapped in the gateway's own code and the error's name.
    const node = adapted(`INVALID_REQUEST: Error: ${REFUSED}`);
    const nodeCall = call({ details: node, text: JSON.stringify(node) });
    expect(lineOf(nodeCall).detail).toBe(plain);
    expect(screenControlRefusal(call())).toBe("gateway");
    expect(screenControlRefusal(nodeCall)).toBe("node");
  });

  it("F-690: keeps the gateway's reason for another code, for words without the code, and for another tool", () => {
    for (const error of [
      "COMPUTER_HOST_BUSY: another execution owns the Gateway computer",
      "the Gateway desktop provider is unavailable",
    ]) {
      const details = adapted(error);
      const line = lineOf(call({ details, text: JSON.stringify(details) }));
      expect(noScreenControl(call({ details, text: JSON.stringify(details) }))).toBe(false);
      expect(line.detail).toBe(error);
    }
    expect(noScreenControl(call({ name: "browser" }))).toBe(false);
  });

  it("F-690: ignores a succeeded computer call whose text quotes the code", () => {
    const okPlain = call({
      details: { status: "ok" },
      text: `${REFUSED}\nwindow Terminal`,
    });
    expect(noScreenControl(okPlain)).toBe(false);
    const okJson = call({
      details: { status: "ok" },
      text: JSON.stringify({ status: "ok", message: REFUSED }),
    });
    expect(noScreenControl(okJson)).toBe(false);
  });
});

describe("F-690: Get help from the refused call", () => {
  it("F-690: the bridge's Get help command keeps a subject from a refused computer call", () => {
    expect(
      parseBridgeCommand({ type: "helpCheck", subject: { botId: "otto", desktop: true } }),
    ).toEqual({ type: "helpCheck", subject: { botId: "otto", desktop: true } });
    expect(
      parseBridgeCommand({ type: "helpCheck", subject: { botId: "otto", desktop: "node" } }),
    ).toEqual({ type: "helpCheck", subject: { botId: "otto", desktop: "node" } });
  });
});
