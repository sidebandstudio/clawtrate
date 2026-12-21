// Parity rows for connecting and pairing that the core decides.
import { PROTOCOL_VERSION } from "@openclaw/gateway-client/browser";
import { describe, expect, it } from "vitest";
import { parseBridgeCommand } from "../src/bridge.ts";
import { MAX_GATEWAY_URL_CHARS } from "../src/gateway-url.ts";
import { pairingEnded, protocolMismatch } from "../src/connect-errors.ts";

describe("pairing", () => {
  it("F-009: a request has ended only when a different one replaces it", () => {
    expect(pairingEnded(null, "a")).toBe(false);
    expect(pairingEnded("a", "a")).toBe(false);
    expect(pairingEnded("a", "")).toBe(false);
    expect(pairingEnded("a", "b")).toBe(true);
  });
});

describe("connecting", () => {
  it("F-263: reads the protocol the gateway names from its error details", () => {
    expect(protocolMismatch({ code: "PROTOCOL_MISMATCH", expectedProtocol: 5 })).toEqual({
      gateway: 5,
      client: PROTOCOL_VERSION,
    });
    expect(protocolMismatch({ code: "PROTOCOL_MISMATCH" })).toEqual({
      gateway: null,
      client: PROTOCOL_VERSION,
    });
    expect(protocolMismatch({ code: "PAIRING_REQUIRED" })).toBe(null);
  });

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
