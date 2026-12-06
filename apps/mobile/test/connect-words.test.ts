import { initialState, type ConnectionState } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  CONNECT_WORDS,
  footWords,
  setupSteps,
  waitingWords,
} from "../src/presentation/connect-words.ts";

const gateway = "wss://gateway.example.test";
const connection: ConnectionState = {
  ...initialState.connection,
  gatewayUrl: gateway,
  deviceId: "d1e2v3i4c5e6",
  status: "connecting",
};
const pairing = (requestId: string): ConnectionState => ({
  ...connection,
  status: "pairing",
  pairing: {
    requestId,
    deviceId: "d1e2v3i4c5e6",
    message: "Approve this device.",
    approveCommand: "",
    approveNote: null,
    requestedScopes: ["operator.read"],
    code: null,
  },
});

describe("the iPhone's setup words", () => {
  it("F-003: once the screen shows a failure, no step is under way and the one that was goes back to its name", () => {
    const failed = { ...connection, status: "error" as const };
    expect(setupSteps(failed, false, true)).toEqual([
      { state: "pending", label: "Connect to gateway.example.test" },
      { state: "pending", label: "Pair this device" },
      { state: "pending", label: "Load bots" },
    ]);
    expect(setupSteps({ ...connection, status: "connected" }, true, true)).toEqual([
      { state: "done", label: "Connected to gateway.example.test" },
      { state: "done", label: "This device is paired" },
      { state: "pending", label: "Load bots" },
    ]);
    // A connection that hasn't failed still says what is under way.
    expect(setupSteps(connection, false)[0]).toEqual({
      state: "current",
      label: "Connecting to gateway.example.test",
    });
    expect(setupSteps({ ...connection, status: "connected" }, true)[2]).toEqual({
      state: "current",
      label: "Loading bots",
    });
  });

  it("F-507: under a setup code's title, Waiting for approval, the waiting step says what the gateway answered", () => {
    for (const check of ["idle", "checked"] as const) {
      expect(waitingWords(check, " now", true)).toBe("Not approved yet, checking again now");
      expect(waitingWords(check, " in 4s", true)).toBe("Not approved yet, checking again in 4s");
    }
    for (const check of ["checking", "failed"] as const)
      expect(waitingWords(check, " now", true)).toBe("Not approved yet");
    for (const check of ["idle", "checked", "checking", "failed"] as const)
      expect(waitingWords(check, " in 4s", true)).not.toContain(CONNECT_WORDS.waitingStep);
    // Under "Approve this device" the words stay as they were.
    expect(waitingWords("idle", " in 4s", false)).toBe(
      "Waiting for approval, checking again in 4s",
    );
    expect(waitingWords("checked", " now", false)).toBe("Not approved yet, checking again now");
    expect(waitingWords("checking", " now", false)).toBe("Waiting for approval");
  });

  it("F-002: the foot shows the host and its version, with the request and this device one level down", () => {
    expect(footWords("pairing", pairing("5d2a90c4e1f2"), "iPhone 0.1.0")).toEqual({
      line: "iPhone 0.1.0",
      details: "Request 5d2a90c4 · this device d1e2v3i4",
    });
    // A setup code's pairing has no request id to name.
    expect(footWords("pairing", pairing(""), "iPhone 0.1.0")).toEqual({
      line: "iPhone 0.1.0",
      details: "This device d1e2v3i4",
    });
    expect(footWords("connect", connection, "iPhone 0.1.0")).toEqual({
      line: "iPhone 0.1.0",
      details: "This device d1e2v3i4",
    });
    expect(footWords("connect", { ...connection, deviceId: null }, "iPhone 0.1.0")).toEqual({
      line: "iPhone 0.1.0",
      details: CONNECT_WORDS.preparingIdentity,
    });
  });
});
