import { initialState, type ConnectionState } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { connectionDot } from "../src/connection-dot.ts";

const at = (change: Partial<ConnectionState>): ConnectionState => ({
  ...initialState.connection,
  engine: true,
  ...change,
});

describe("the dot beside the connection's words", () => {
  it("#5515: is grey while the app tries by itself, amber while this device waits to be let in, and red once nothing tries", () => {
    for (const status of ["connecting", "reconnecting"] as const)
      for (const stage of ["opening", "slow", "trying"] as const)
        expect(connectionDot(at({ status }), stage)).toBe("busy");
    expect(connectionDot(at({ status: "pairing" }), "opening")).toBe("pairing");
    // However long it waits: that is still the person's to answer.
    expect(connectionDot(at({ status: "pairing" }), "unreached")).toBe("pairing");
    expect(connectionDot(at({ status: "error" }), "unreached")).toBe("error");
    expect(connectionDot(at({ status: "connected" }), "opening")).toBe("connected");
    // The person's own doing: grey too, and still.
    expect(connectionDot(at({ status: "disconnected" }), "unreached")).toBe("disconnected");
    expect(connectionDot(at({ status: "idle" }), "opening")).toBe("idle");
    // Red: another computer the host gave up on, and this Mac's engine once it stopped responding.
    expect(connectionDot(at({ status: "reconnecting" }), "stopped")).toBe("error");
    expect(connectionDot(at({ status: "reconnecting" }), "unreached")).toBe("error");
  });

  it("#5515: is grey for as long as this Mac's background engine is looked for or updates, and red once it stopped", () => {
    const background = (change: object) =>
      connectionDot(
        at({
          status: "reconnecting",
          backgroundEngine: { app: "on", state: "no-answer", ...change } as NonNullable<
            ConnectionState["backgroundEngine"]
          >,
        }),
        "unreached",
      );
    expect(background({})).toBe("busy");
    expect(background({ state: "starting" })).toBe("busy");
    expect(background({ state: "stopped", update: { state: "waiting" } })).toBe("busy");
    expect(background({ state: "stopped" })).toBe("error");
    expect(background({ state: "too-old" })).toBe("error");
  });
});
