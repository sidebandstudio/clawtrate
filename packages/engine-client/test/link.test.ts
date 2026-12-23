// An engine's link, read in the form the engine's own `pairLink` writes and in no other.
import { describe, expect, it } from "vitest";
import { pairLink } from "../../engine/src/serve.ts";
import {
  computerOf,
  engineLink,
  engineUrl,
  isEngineLink,
  isLoopback,
  isNewerLink,
  parseEngineLink,
  PIN_PATTERN,
  savedEngineUrl,
  wayOf,
} from "../src/index.ts";

const CODE = "ABCDEFGHIJKLMNOPQRST";
const dotted = (...parts: (string | number)[]) => parts.join(".");

describe("an engine's link", () => {
  it("is read in the form pairLink writes, and in no other", () => {
    expect(parseEngineLink(pairLink("127.0.0.1:4410", CODE))).toEqual({
      host: "127.0.0.1:4410",
      code: CODE,
      url: "ws://127.0.0.1:4410/ws",
      loopback: true,
    });
    // The host as written, in its own case; the code in the engine's.
    expect(parseEngineLink(pairLink("Studio.example.com:443", CODE.toLowerCase()))).toEqual({
      host: "Studio.example.com:443",
      code: CODE,
      url: "wss://Studio.example.com:443/ws",
      loopback: false,
    });
    expect(parseEngineLink(pairLink("[::1]:4410", CODE))?.url).toBe("ws://[::1]:4410/ws");
    // The engine leaves out 443, as for a Tailscale address: dialled on wss's own port.
    expect(parseEngineLink(pairLink("box.tailnet.example", CODE))).toEqual({
      host: "box.tailnet.example",
      code: CODE,
      url: "wss://box.tailnet.example/ws",
      loopback: false,
    });
    for (const bad of [
      "clawtrate://pair?host=127.0.0.1:4410#code=" + CODE, // the code in the hash
      `${pairLink("127.0.0.1:4410", CODE)}#x`,
      pairLink("127.0.0.1:4410", ""),
      pairLink("127.0.0.1:4410", "ABC"),
      pairLink("127.0.0.1", CODE), // loopback without its port
      pairLink("box.tailnet.example:0", CODE),
      pairLink("127.0.0.1:99999", CODE),
      pairLink("evil.example/ws?x=:443", CODE),
      pairLink("me@studio.example.com:443", CODE),
      `${pairLink("a.example.com:443", CODE)}&host=b.example.com%3A443`,
      `${pairLink("a.example.com:443", CODE)}&code=${CODE}`,
      `clawtrate://pair?code=${CODE}`,
      "clawtrate://pair/x?" + pairLink("a.example.com:443", CODE).split("?")[1],
      "clawtrate://me@pair?" + pairLink("a.example.com:443", CODE).split("?")[1],
    ])
      expect(parseEngineLink(bad), bad).toBeNull();
    expect(isEngineLink("  CLAWTRATE://pair?host=x")).toBe(true);
    expect(isEngineLink("eyJ1cmwiOiJ3c3M6Ly9nYXRld2F5In0")).toBe(false);
  });

  it("#4364: a link for a newer Clawtrate is told by its start alone", () => {
    for (const newer of [
      "clawtrate://enroll?",
      "clawtrate://enroll?v=9&anything=at%20all#x",
      `clawtrate://enroll?host=studio.example.com&code=${CODE}`,
      "  CLAWTRATE://Enroll?%zz\n",
    ]) {
      expect(isNewerLink(newer), newer).toBe(true);
      // It is none of today's links.
      expect(isEngineLink(newer), newer).toBe(false);
      expect(parseEngineLink(newer), newer).toBeNull();
    }
    for (const other of [
      pairLink("studio.example.com:443", CODE),
      "clawtrate://enroll",
      "clawtrate://enroll/x?a=b",
      "clawtrate://enrolled?a=b",
      "clawtrate://chat?bot=ada",
      "https://example.com/?next=clawtrate://enroll?",
      "",
    ])
      expect(isNewerLink(other), other).toBe(false);
  });

  it("#4216: a long pasted link still checks the last field for a repeated pin", () => {
    const pin = Buffer.alloc(32, 0xa7).toString("base64url");
    const link = pairLink("garden.example.com:4410", CODE, pin) + "&extra=x".repeat(10_000);
    expect(parseEngineLink(link)?.pin).toBe(pin);
    expect(parseEngineLink(`${link}&p%69n=${pin}`)).toBeNull();
  });

  it("carries the engine's pin for the local network, exactly as the engine writes one", () => {
    // 32 bytes as base64url without padding: what the engine's pin is.
    const pin = Buffer.alloc(32, 0xa7).toString("base64url");
    const lan = `${dotted(192, 168, 1, 20)}:51234`;
    expect(pin).toMatch(PIN_PATTERN);
    expect(parseEngineLink(pairLink(lan, CODE, pin))).toEqual({
      host: lan,
      code: CODE,
      url: `wss://${lan}/ws`,
      loopback: false,
      pin,
    });
    expect(engineLink(lan, CODE, pin)).toBe(pairLink(lan, CODE, pin));
    // A link without one has none.
    expect(parseEngineLink(pairLink(lan, CODE))).not.toHaveProperty("pin");
    for (const bad of [
      pin.slice(1), // 42 characters
      `${pin}A`, // 44
      `${pin}=`, // padded
      `${pin.slice(0, 42)}B`, // a last character no 32 bytes end with
      pin.replace(/^./, "+"), // base64, not base64url
      "",
    ]) {
      expect(parseEngineLink(pairLink(lan, CODE, bad)), bad).toBeNull();
    }
    // Given twice, it is refused, even the same twice.
    expect(parseEngineLink(`${pairLink(lan, CODE, pin)}&pin=${pin}`)).toBeNull();
  });

  it("#4551: names the engine's key on any link, exactly as the engine writes one", () => {
    const key = Buffer.alloc(32, 0xa7).toString("base64url");
    for (const [host, pin] of [
      ["box.tailnet.example"],
      ["127.0.0.1:4410"],
      ["studio:51234", key],
    ]) {
      const link = pairLink(host!, CODE, pin, key);
      expect(parseEngineLink(link)).toMatchObject({ host, key, ...(pin && { pin }) });
      expect(engineLink(host!, CODE, pin, key)).toBe(link);
    }
    const tunnel = pairLink("box.tailnet.example", CODE, undefined, key);
    // Never taken for the pin, which is another connection's to check.
    expect(parseEngineLink(tunnel)).not.toHaveProperty("pin");
    expect(parseEngineLink(pairLink("box.tailnet.example", CODE))).not.toHaveProperty("key");
    for (const bad of [key.slice(1), `${key}A`, `${key.slice(0, 42)}B`, ""])
      expect(parseEngineLink(pairLink("studio", CODE, undefined, bad)), bad).toBeNull();
    expect(parseEngineLink(`${tunnel}&key=${key}`)).toBeNull();
  });

  it("takes only 127.0.0.1, localhost and [::1] as this device, and dials any other spelling encrypted, as written", () => {
    for (const host of ["127.0.0.1:4410", "localhost:4410", "[::1]:4410"]) {
      const link = parseEngineLink(pairLink(host, CODE))!;
      expect(link, host).toMatchObject({ host, loopback: true, url: `ws://${host}/ws` });
    }
    for (const host of [
      `${dotted(127, 0, 0, 2)}:4410`,
      `${dotted(10, 0, 0, 5)}:4410`,
      "0.0.0.0:4410",
      "garden-mac.home.example.net",
      "garden-mac.home.example.net:8443",
      // Only the exact spellings are this device: another case is another computer's, dialled
      // encrypted and shown as written.
      "LOCALHOST:4410",
      "LocalHost:4410",
      "Garden-Mac.home.example.net",
      "[2001:db8:1::1]:4410",
      "[2001:db8::1:0:0:1]:4410",
    ]) {
      const link = parseEngineLink(pairLink(host, CODE))!;
      // What the review draws and what is dialled are the one parsed host.
      expect(link, host).toMatchObject({ host, loopback: false, url: `wss://${host}/ws` });
    }
  });

  it("refuses a host a URL parser would read as another address", () => {
    for (const host of [
      "0x7f.1:8080",
      "0x7f000001:8080",
      "2130706433:8080",
      "127.1:8080",
      `${dotted("010", 0, 0, 1)}:8080`,
      `${dotted(127, 0, 0, "01")}:8080`,
      `${dotted(256, 0, 0, 1)}:8080`,
      `${dotted(1, 2, 3, 4, 5)}:8080`,
      "garden.0x10:8080",
      "garden.42:8080",
      "[0:0:0:0:0:0:0:1]:8080",
      "[::0001]:8080",
      "[2001:db8:0:0:1:0:0:1]:8080",
      "[::ffff:127.0.0.1]:8080",
      "[1::2::3]:8080",
      "0X7f.1:8080",
      "garden.0X10:8080",
      "[::FFFF:7f00:1]:8080",
      // The Kelvin sign, which lower-cases to a plain k.
      "\u212Aevil.example:443",
    ])
      expect(parseEngineLink(pairLink(host, CODE)), host).toBeNull();
  });

  it("dials a saved engine only at a host a link could give now, and this device only where it may be dialled", () => {
    for (const host of ["127.0.0.1:4410", "localhost:4410", "[::1]:4410"]) {
      expect(savedEngineUrl(host, true), host).toBe(`ws://${host}/ws`);
      expect(savedEngineUrl(host, false), host).toBeNull();
    }
    for (const host of ["garden-mac.home.example.net", "LOCALHOST:4410"])
      for (const simulator of [true, false])
        expect(savedEngineUrl(host, simulator), host).toBe(`wss://${host}/ws`);
    for (const host of ["0x7f.1:4410", "2130706433:4410", "127.0.0.1", "evil.example/ws?x=:443"])
      expect(savedEngineUrl(host, true), host).toBeNull();
  });

  it("is dialled unencrypted only on loopback", () => {
    expect(engineUrl("studio.example.net:4410")).toBe("wss://studio.example.net:4410/ws");
    expect(engineUrl("127.0.0.1:4410")).toBe("ws://127.0.0.1:4410/ws");
    expect(isLoopback("127.0.0.1:1")).toBe(true);
    expect(isLoopback("studio.example.net:1")).toBe(false);
    expect(computerOf("studio.example.net:8443")).toBe("studio.example.net");
  });

  it("is written as the engine writes it", () => {
    for (const host of ["box.tailnet.example", "127.0.0.1:4410", "[::1]:4410"])
      expect(engineLink(host, CODE)).toBe(pairLink(host, CODE));
  });

  it("#4124: a link says how a device that uses it reaches the engine", () => {
    const way = (host: string, pin?: string) =>
      wayOf(parseEngineLink(engineLink(host, CODE, pin))!);
    expect(way("127.0.0.1:4410")).toBe("here");
    expect(way(dotted(192, 0, 2, 10) + ":4411", "A".repeat(43))).toBe("lan");
    // Its own name on Tailscale, or one its owner typed: the link can't tell.
    expect(way(dotted("Studio.example", "ts", "net"))).toBeUndefined();
    expect(way(dotted("studio.example", "ts", "net") + ":8443")).toBeUndefined();
    // The engine gives out no other address by itself.
    expect(way("studio.example.com")).toBe("own-address");
    expect(way(dotted("studio", "ts", "net", "example.com") + ":8443")).toBe("own-address");
    expect(way(dotted(100, 64, 0, 1) + ":8443")).toBe("own-address");
  });
});
