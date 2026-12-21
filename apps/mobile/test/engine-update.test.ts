// The engine's own update on the phone (F-791), outside Settings: the strip that says a dropped
// connection says the update's restart instead. Settings' row and sheet are in settings.test.ts.
import { initialState, type ClawtrateState, type ConnectionState } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { updateView } from "../src/presentation/engine-update.ts";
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
        text: "Garden Mac is restarting Clawtrate…",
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

describe("#3737: iPhone update words name the computer and Clawtrate", () => {
  it("offers Update Clawtrate on the computer, says the computer restarts it, and names it in a failure", () => {
    const on = { computer: "Garden Mac", working: [] };
    expect(updateView({ phase: "available", current: "1.0.0", newest: "1.2.0" }, on)).toMatchObject(
      {
        title: "Clawtrate 1.2.0 is available for Garden Mac",
        primary: { label: "Update Clawtrate on Garden Mac" },
      },
    );
    expect(updateView({ phase: "restarting" }, on)?.title).toBe(
      "Garden Mac is restarting Clawtrate…",
    );
    expect(strip("reconnecting", true)?.text).toBe("Garden Mac is restarting Clawtrate…");
    expect(updateView({ phase: "failed", reason: "no-feed", asked: true }, on)).toMatchObject({
      title: "Couldn't update Clawtrate on Garden Mac.",
      line: "Couldn't reach the update server.",
    });
    for (const view of [
      updateView({ phase: "available", current: "1.0.0", newest: "1.2.0" }, on),
      updateView({ phase: "failed", reason: "not-running", asked: true }, on),
      updateView({ phase: "updated", from: "1.0.0", to: "1.2.0" }, on),
    ])
      for (const words of [view?.title, view?.line, view?.primary?.label])
        expect(words ?? "").not.toMatch(/\bengine\b/i);
  });
});
