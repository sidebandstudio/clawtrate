// Parity rows for connecting and pairing that the core decides.
import { describe, expect, it } from "vitest";
import { parseBridgeCommand } from "../src/bridge.ts";
import { MAX_GATEWAY_URL_CHARS } from "../src/gateway-url.ts";

describe("connecting", () => {
  it("a forget names the gateway it means", () => {
    expect(() => parseBridgeCommand({ type: "disconnect" })).toThrow("invalid url");
    expect(() =>
      parseBridgeCommand({
        type: "disconnect",
        gatewayUrl: `ws://${"a".repeat(MAX_GATEWAY_URL_CHARS)}`,
      }),
    ).toThrow("invalid url");
  });
});
