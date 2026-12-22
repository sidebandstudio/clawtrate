import { describe, expect, it, vi } from "vitest";
import { connectAttemptCode, defaultApprovalInstructions } from "../src/index.ts";

const gateway = vi.hoisted(() => ({ loaded: false }));
vi.mock("@openclaw/gateway-client/browser", (load) => {
  gateway.loaded = true;
  return load();
});

it("#3889: core recognises connection errors without loading the old gateway client", () => {
  expect(connectAttemptCode("AUTH_TOKEN_MISSING")).toBe("AUTH_TOKEN_MISSING");
  expect(connectAttemptCode("unrecognised")).toBeNull();
  expect(gateway.loaded).toBe(false);
});

describe("pairing instructions (A3)", () => {
  it("names the gateway port, including the default for each WebSocket scheme", () => {
    expect(defaultApprovalInstructions("ws://192.0.2.10:18789", "req-1")).toEqual({
      command: "openclaw devices approve req-1",
      note: "On the computer running OpenClaw, open http://127.0.0.1:18789, go to Settings › Devices and approve this device. If that page asks to approve the browser first, or that computer has no browser, run this there instead.",
    });
    // A setup connection keeps no request id: the pending list, with the same limits.
    expect(defaultApprovalInstructions("ws://127.0.0.1:19001", "")).toEqual({
      command: "openclaw devices list",
      note: "On the computer running OpenClaw, open http://127.0.0.1:19001, go to Settings › Devices and approve this device. If that page asks to approve the browser first, or that computer has no browser, find it with this there instead.",
    });
    for (const [url, port] of [
      ["ws://192.0.2.10", "80"],
      ["ws://192.0.2.10:80", "80"],
      ["wss://gateway.example.invalid", "443"],
      ["wss://gateway.example.invalid:443", "443"],
      ["wss://gateway.example.invalid:8443", "8443"],
      ["not an address", "18789"],
    ] as const)
      expect(defaultApprovalInstructions(url, "req-1").note, url).toMatch(
        new RegExp(`open http://127\\.0\\.0\\.1:${port}(?:,| \\()`),
      );
  });
});
