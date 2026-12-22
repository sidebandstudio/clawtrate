// Connect a phone (F-506, docs/design/setup.md §12): a limited code made by the gateway after the
// host's dialog, what it leads to, what became of it, and that it is never kept.

import { describe, expect, it } from "vitest";
import { parseBridgeCommand } from "../src/bridge.ts";

describe("F-506: the bridge", () => {
  it("a setup id and a device id must be bounded strings, and a stamp carries its hello count", () => {
    const stamp = { gatewayId: "g", target: 1, hello: 5 };
    expect(() =>
      parseBridgeCommand({ type: "makePhoneCode", stamp: { gatewayId: "g", target: 1 } }),
    ).toThrow();
    expect(() =>
      parseBridgeCommand({ type: "makePhoneCode", stamp: { ...stamp, hello: 1.5 } }),
    ).toThrow();
    expect(() =>
      parseBridgeCommand({ type: "removePhoneCodeDevice", setupId: "s", deviceId: "", stamp }),
    ).toThrow();
    expect(() =>
      parseBridgeCommand({ type: "removePhoneCodeDevice", deviceId: "dev-1", stamp }),
    ).toThrow();
    expect(
      parseBridgeCommand({ type: "removePhoneCodeDevice", setupId: "s", deviceId: "dev-1", stamp }),
    ).toEqual({ type: "removePhoneCodeDevice", setupId: "s", deviceId: "dev-1", stamp });
    expect(() => parseBridgeCommand({ type: "readPhoneCodeUse", setupId: "", stamp })).toThrow();
    expect(() =>
      parseBridgeCommand({ type: "readPhoneCodeUse", setupId: "x".repeat(129), stamp }),
    ).toThrow();
    expect(parseBridgeCommand({ type: "readPhoneCodeUse", setupId: "setup-1", stamp })).toEqual({
      type: "readPhoneCodeUse",
      setupId: "setup-1",
      stamp,
    });
  });
});
