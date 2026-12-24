// OpenClaw's own settings (docs/design/gateway-settings.md sections 2, 5 and 7): a change that
// restarts OpenClaw waits in the section's foot with the value its control was drawn from; several
// go in one write with a fresh read's hash; a staged setting another device changed writes nothing
// until the person settles the conflict they saw; one Save at a time, on the connection the screen
// showed; the foot says applied only once a read shows this write's own revision running. The
// frames are the ones OpenClaw 2026.10.6 and 2026.11.12 send: `config.schema.lookup`'s
// `reloadKind` and children, `config.patch`'s `hash` and restart sentinel, and an invalid value's
// `details.issues`. Every credential here is made up.

import { describe, expect, it } from "vitest";
import { parseBridgeCommand } from "../src/bridge.ts";

describe("#794: a settings patch", () => {
  it("the bridge takes a save and a settle only on the connection the screen showed", () => {
    const stamp = { gatewayId: "gateway-a", target: 1, hello: 2 };
    const shown = { value: 18790, set: true };
    expect(parseBridgeCommand({ type: "saveGatewaySettings", stamp })).toEqual({
      type: "saveGatewaySettings",
      stamp,
    });
    expect(() =>
      parseBridgeCommand({
        type: "saveGatewaySettings",
        stamp: { ...stamp, hello: "now" },
      }),
    ).toThrow();
    expect(() =>
      parseBridgeCommand({
        type: "settleGatewaySetting",
        path: "gateway.port",
        keep: "both",
        since: shown,
        value: 1,
        stamp,
      }),
    ).toThrow();
    expect(() =>
      parseBridgeCommand({ type: "settleGatewaySetting", path: "gateway.port", keep: "mine" }),
    ).toThrow();
    // A settle names the connection too.
    expect(() =>
      parseBridgeCommand({
        type: "settleGatewaySetting",
        path: "gateway.port",
        keep: "mine",
        since: shown,
        value: 1,
      }),
    ).toThrow();
  });
});
