// Refresh in the Model menu (#565, F-588): one press asks the gateway to look
// for a provider's models again, compares the menu's rows before and after, and
// says what the gateway reported for the provider. The answer is given only on
// the gateway and connection it was asked on, a second press shares the first,
// and the config's model list for bots is read with the accounts.

import { describe, expect, it } from "vitest";
import { parseBridgeCommand } from "../src/bridge.ts";

describe("F-588: Refresh in the Model menu", () => {
  it("F-588: the bridge takes a provider and the screen's stamp, and refuses anything else", () => {
    const stamp = { gatewayId: "gateway-a", target: 4 };
    expect(parseBridgeCommand({ type: "refreshModels", provider: "acme", stamp })).toEqual({
      type: "refreshModels",
      provider: "acme",
      stamp,
    });
    const own = { type: "refreshModels", provider: "acme", account: "acme:work", stamp };
    expect(parseBridgeCommand(own)).toEqual(own);
    expect(() => parseBridgeCommand({ ...own, account: "" })).toThrow();
    // #4240: of the computer the bot works on.
    const there = { ...own, machine: "m1" };
    expect(parseBridgeCommand(there)).toEqual(there);
    expect(() => parseBridgeCommand({ ...own, machine: "" })).toThrow();
    expect(() => parseBridgeCommand({ type: "refreshModels", provider: "acme" })).toThrow();
    expect(() => parseBridgeCommand({ type: "refreshModels", provider: "", stamp })).toThrow();
  });
});
