// Names given to gateways on this device (docs/design/titlebar.md, section 4).
import { describe, expect, it } from "vitest";
import { parseBridgeCommand } from "../src/bridge.ts";
import { MAX_GATEWAY_NAME_CHARS, cleanGatewayName } from "../src/gateway-names.ts";

const URL = "ws://127.0.0.1:19001";

describe("F-526: gateway names", () => {
  it("a name stays within two JSON characters per character, lone surrogates and all", () => {
    for (const raw of [
      "\ud800".repeat(60),
      "a\udfffb".repeat(20),
      '"\\'.repeat(30),
      "😀".repeat(60),
    ]) {
      const name = cleanGatewayName(raw);
      expect(JSON.stringify(name).length - 2, JSON.stringify(raw).slice(0, 20)).toBeLessThanOrEqual(
        2 * MAX_GATEWAY_NAME_CHARS,
      );
    }
    expect(cleanGatewayName("Dev\ud800box")).toBe("Dev box");
    expect(cleanGatewayName("😀 Lab")).toBe("😀 Lab");
  });

  it("refuses a malformed command before it reaches the client", () => {
    expect(() => parseBridgeCommand({ type: "nameGateway", gatewayUrl: URL })).toThrow(
      "invalid name",
    );
    expect(() => parseBridgeCommand({ type: "nameGateway", name: "x" })).toThrow("invalid url");
    expect(() =>
      parseBridgeCommand({ type: "nameGateway", gatewayUrl: URL, name: "x".repeat(1001) }),
    ).toThrow("invalid name");
  });
});
