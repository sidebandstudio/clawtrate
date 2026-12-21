// Names given to gateways on this device (docs/design/titlebar.md, section 4).
import { describe, expect, it } from "vitest";
import { parseBridgeCommand } from "../src/bridge.ts";
import {
  MAX_GATEWAY_NAMES,
  MAX_GATEWAY_NAME_CHARS,
  cleanGatewayName,
  gatewayAddress,
  gatewayNameFor,
  readGatewayNames,
  withGatewayName,
  writeGatewayNames,
} from "../src/gateway-names.ts";

const URL = "ws://127.0.0.1:19001";

describe("F-526: gateway names", () => {
  it("keys a name by the normalised address: host case, a default port and a trailing slash don't matter", () => {
    expect(gatewayAddress("wss://Devbox.Example.test:443/")).toBe("wss://devbox.example.test");
    expect(gatewayAddress("ws://127.0.0.1:19001/gw/")).toBe("ws://127.0.0.1:19001/gw");
    expect(gatewayAddress("not a url")).toBeNull();
    expect(
      gatewayAddress(`ws://127.0.0.1:19001/${"a".repeat(2048)}`),
      "too long to name",
    ).toBeNull();
    const names = withGatewayName([], "wss://devbox.example.test/", "Devbox");
    expect(gatewayNameFor(names, "wss://DEVBOX.example.test:443")).toBe("Devbox");
    expect(gatewayNameFor(names, "wss://devbox.example.test:8443")).toBeNull();
    expect(gatewayNameFor(names, null)).toBeNull();
  });

  it("an empty name removes the name; a name is one trimmed line of at most 40 characters", () => {
    const named = withGatewayName([], URL, "Devbox");
    expect(withGatewayName(named, URL, "   ")).toEqual([]);
    expect(cleanGatewayName("  Dev\nbox\u0000 \u202e ")).toBe("Dev box");
    expect([...cleanGatewayName("x".repeat(60))]).toHaveLength(40);
  });

  it("a name keeps the zero-width joiner and non-joiner an emoji or a word needs, and a name of joiners alone is none", () => {
    const zwj = String.fromCodePoint(0x200d);
    const zwnj = String.fromCodePoint(0x200c);
    const coder = `${String.fromCodePoint(0x1f469)}${zwj}${String.fromCodePoint(0x1f4bb)}`;
    // Changed on purpose: these joiners used to become a space, splitting the emoji and the word.
    expect(cleanGatewayName(`${coder} Lab`)).toBe(`${coder} Lab`);
    expect(cleanGatewayName(`ﻣﯽ${zwnj}خواهم`)).toBe(`ﻣﯽ${zwnj}خواهم`);
    expect(cleanGatewayName(` ${zwj}${zwnj} `)).toBe("");
    expect(cleanGatewayName(`${zwj} Lab ${zwnj}`)).toBe("Lab");
    expect(withGatewayName([], URL, zwj)).toEqual([]);
  });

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

  it("keeps the newest 32 and reads anything unreadable as no names", () => {
    let names = withGatewayName([], URL, "First");
    for (let i = 1; i <= MAX_GATEWAY_NAMES; i++)
      names = withGatewayName(names, `ws://127.0.0.1:${20000 + i}`, `Gateway ${i}`);
    expect(names).toHaveLength(MAX_GATEWAY_NAMES);
    expect(gatewayNameFor(names, URL), "the oldest is dropped").toBeNull();
    expect(readGatewayNames(writeGatewayNames(names))).toEqual(names);
    expect(readGatewayNames("{")).toEqual([]);
    expect(readGatewayNames('{"a":1}')).toEqual([]);
    expect(readGatewayNames('[["ws://a",""],[1,"x"],["ws://b","B"]]')).toEqual([
      { address: "ws://b", name: "B" },
    ]);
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
