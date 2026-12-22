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
import { REDACTED_SECRET } from "../src/gateway-settings.ts";

describe("#794: a settings patch", () => {
  it("the bridge takes a setting's key, a JSON value, what was shown and the connection, and refuses the secret marker", () => {
    const stamp = { gatewayId: "gateway-a", target: 1, hello: 2 };
    const shown = { value: 18790, set: true };
    expect(
      parseBridgeCommand({
        type: "changeGatewaySetting",
        path: "gateway.port",
        value: 18800,
        shown,
        stamp,
      }),
    ).toEqual({ type: "changeGatewaySetting", path: "gateway.port", value: 18800, shown, stamp });
    for (const bad of [
      { path: "gateway..port", value: 1, shown },
      { path: "__proto__.x", value: 1, shown },
      { path: "gateway.port", value: REDACTED_SECRET, shown },
      { path: "gateway.port", value: { token: REDACTED_SECRET }, shown },
      { path: "gateway.port", value: "x".repeat(2_001), shown },
      { path: "gateway.port", value: 1 },
      { path: "gateway.port", value: 1, shown: { value: REDACTED_SECRET, set: true } },
    ])
      expect(() => parseBridgeCommand({ type: "changeGatewaySetting", ...bad, stamp })).toThrow();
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
