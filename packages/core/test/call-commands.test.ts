// The five call commands at the bridge (#3340): each taken only in its own shape, and a gateway,
// which keeps no calls, answers each "not available" without asking its client anything.
import { describe, expect, it } from "vitest";
import { createBridgeSession, parseBridgeCommand, type BridgeCommand } from "../src/bridge.ts";
import type { ClawtrateClient } from "../src/client.ts";

const key = "agent:otto:disk-space";

describe("#3340: the call commands as the bridge takes them", () => {
  it("#3340: keeps each in its own shape, leaving out anything else", () => {
    const given: [Record<string, unknown>, BridgeCommand][] = [
      [
        { type: "startCall", key, other: 1 },
        { type: "startCall", key },
      ],
      [
        { type: "startCall", key, voice: "Ava", pace: 1.25 },
        { type: "startCall", key, voice: "Ava", pace: 1.25 },
      ],
      [
        { type: "startCall", key, voice: null },
        { type: "startCall", key, voice: null },
      ],
      [
        { type: "endCall", key, callId: "c1" },
        { type: "endCall", key, callId: "c1" },
      ],
      [
        { type: "endCall", key, callId: "c1", incomplete: true },
        { type: "endCall", key, callId: "c1", incomplete: true },
      ],
      [
        { type: "sendSpoken", key, callId: "c1", text: "Hello" },
        { type: "sendSpoken", key, callId: "c1", text: "Hello" },
      ],
      [
        { type: "heard", key, callId: "c1", messageId: "m1", upTo: 0 },
        { type: "heard", key, callId: "c1", messageId: "m1", upTo: 0 },
      ],
      [
        { type: "callFeedback", key, callId: "c1", feedback: "bad" },
        { type: "callFeedback", key, callId: "c1", feedback: "bad" },
      ],
      [
        { type: "callFeedback", key, callId: "c1", feedback: null },
        { type: "callFeedback", key, callId: "c1", feedback: null },
      ],
    ];
    for (const [raw, parsed] of given) expect(parseBridgeCommand(raw)).toEqual(parsed);
  });

  it("#3340: refuses a call command of another shape", () => {
    for (const raw of [
      { type: "startCall", key: 3 },
      { type: "startCall", key, voice: 7 },
      { type: "startCall", key, voice: "a".repeat(101) },
      { type: "startCall", key, pace: "fast" },
      { type: "startCall", key, pace: Number.NaN },
      { type: "endCall", key },
      { type: "endCall", key, callId: "c1", incomplete: false },
      { type: "sendSpoken", key, callId: "c1" },
      { type: "sendSpoken", key, callId: "", text: "Hello" },
      { type: "heard", key, callId: "c1", messageId: "m1", upTo: -1 },
      { type: "heard", key, callId: "c1", messageId: "m1", upTo: 1.5 },
      { type: "heard", key, callId: "c1", upTo: 1 },
      { type: "callFeedback", key, callId: "c1", feedback: "fine" },
      { type: "callFeedback", key, callId: "c1" },
    ]) {
      expect(() => parseBridgeCommand(raw)).toThrow();
    }
  });

  it("#3340: are not available on a gateway, which is asked nothing", async () => {
    const asked: string[] = [];
    const client = new Proxy({} as ClawtrateClient, {
      get: (_, name) => {
        asked.push(String(name));
        return () => {};
      },
    });
    const session = createBridgeSession(client);
    for (const command of [
      { type: "startCall", key },
      { type: "endCall", key, callId: "c1" },
      { type: "sendSpoken", key, callId: "c1", text: "Hello" },
      { type: "heard", key, callId: "c1", messageId: "m1", upTo: 1 },
      { type: "callFeedback", key, callId: "c1", feedback: "good" },
    ] as const) {
      await expect(session.apply(command)).rejects.toMatchObject({ name: "NotAvailable" });
    }
    expect(asked.filter((name) => /call|spoken|heard/i.test(name))).toEqual([]);
  });
});
