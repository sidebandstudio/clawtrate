// An engine's link, read in the form the engine's own `pairLink` writes and in no other.
import { describe, expect, it } from "vitest";
import { pairLink } from "../../engine/src/serve.ts";
import {
  computerOf,
  engineLink,
  engineUrl,
  isEngineLink,
  isLoopback,
  parseEngineLink,
} from "../src/index.ts";

const CODE = "ABCDEFGHIJKLMNOPQRST";

describe("an engine's link", () => {
  it("is read in the form pairLink writes, and in no other", () => {
    expect(parseEngineLink(pairLink("127.0.0.1:4410", CODE))).toEqual({
      host: "127.0.0.1:4410",
      code: CODE,
      url: "ws://127.0.0.1:4410/ws",
      loopback: true,
    });
    expect(parseEngineLink(pairLink("Studio.example.com:443", CODE.toLowerCase()))).toEqual({
      host: "studio.example.com:443",
      code: CODE,
      url: "wss://studio.example.com:443/ws",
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
      pairLink("ws://studio.example.com:80", CODE),
      `${pairLink("a.example.com:443", CODE)}&host=b.example.com%3A443`,
      `${pairLink("a.example.com:443", CODE)}&code=${CODE}`,
      `clawtrate://pair?code=${CODE}`,
      "clawtrate://pair/x?" + pairLink("a.example.com:443", CODE).split("?")[1],
      "clawtrate://me@pair?" + pairLink("a.example.com:443", CODE).split("?")[1],
      "ws://studio.example.com:80/ws",
    ])
      expect(parseEngineLink(bad), bad).toBeNull();
    expect(isEngineLink("  CLAWTRATE://pair?host=x")).toBe(true);
    expect(isEngineLink("eyJ1cmwiOiJ3c3M6Ly9nYXRld2F5In0")).toBe(false);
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
});
