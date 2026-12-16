// The engine's own update on the phone (F-791), outside Settings: the strip that says a dropped
// connection says the update's restart instead. Settings' row and sheet are in settings.test.ts.
import { initialState, type ClawtrateState, type ConnectionState } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { stripFor } from "../src/presentation/strip.ts";

const strip = (status: ConnectionState["status"], restarting: boolean) =>
  stripFor(
    {
      ...initialState,
      connection: { ...initialState.connection, status, gatewayName: "Garden Mac" },
      ...(restarting && { engineUpdate: { phase: "restarting" } }),
    } as ClawtrateState,
    "dropped",
    null,
    "Garden Mac",
  );

describe("F-791: on iPhone, the engine's restart for its update", () => {
  it("is said where a dropped connection is, as a plain state with nothing to press", () => {
    for (const status of ["reconnecting", "connecting", "error"] as const)
      expect(strip(status, true), status).toEqual({
        tone: "off",
        text: "Engine restarting…",
        more: null,
        action: null,
        countdown: false,
      });
    // Back on the engine, the strip goes; a drop with no update is said as before.
    expect(strip("connected", true)).toBeNull();
    expect(strip("reconnecting", false)).toMatchObject({
      tone: "warn",
      text: "Reconnecting to Garden Mac",
      action: "retry",
    });
  });
});
