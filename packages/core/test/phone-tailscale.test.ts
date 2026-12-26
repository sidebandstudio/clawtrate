// With Tailscale on the bridge: the two commands a window may send for this computer's own engine,
// each naming the engine it was shown, and the tunnel's state, kept within its bound and to what it
// is: never an address or a command a window could be handed.
import { describe, expect, it } from "vitest";
import { parseBridgeCommand } from "../src/bridge.ts";
import { initialState } from "../src/index.ts";
import { MAX_ID_CHARS, enforceState } from "../src/state-bounds.ts";
import type { ClawtrateState } from "../src/types.ts";

describe("#2112: With Tailscale on the bridge", () => {
  it("takes each command only with the id of the engine it was shown, and nothing else of it", () => {
    for (const type of ["phoneTailscaleCode", "phoneTailscaleOff"] as const) {
      expect(parseBridgeCommand({ type, engineId: "engine-1", host: "other.example" })).toEqual({
        type,
        engineId: "engine-1",
      });
      for (const engineId of [undefined, 7, null, "x".repeat(MAX_ID_CHARS + 1)])
        expect(() => parseBridgeCommand({ type, engineId })).toThrow("Invalid engine.");
    }
  });

  it("keeps the tunnel's state within its bound, with no field it doesn't name", () => {
    const tunnel = {
      looking: false,
      working: false,
      available: true,
      on: true,
      ours: true,
      host: "desk-pc.pictures-only.ts.net",
      command: "tailscale serve --bg --https=443 http://127.0.0.1:4790",
    };
    const state = {
      ...initialState,
      connection: { ...initialState.connection, tunnel },
    } as unknown as ClawtrateState;
    expect(enforceState(state).connection.tunnel).toEqual({
      looking: false,
      working: false,
      available: true,
      on: true,
      ours: true,
    });
    const long = {
      ...initialState,
      connection: {
        ...initialState.connection,
        tunnel: {
          looking: false,
          working: false,
          available: false,
          on: false,
          reason: "x".repeat(400),
        },
      },
    } as unknown as ClawtrateState;
    expect(JSON.stringify(enforceState(long).connection.tunnel).length).toBeLessThan(200);
  });

  it("#2112: keeps that Turn off waits on an add Tailscale may still finish", () => {
    const tunnel = { looking: false, working: false, offPending: true, available: true, on: false };
    const state = {
      ...initialState,
      connection: { ...initialState.connection, tunnel },
    } as unknown as ClawtrateState;
    expect(enforceState(state).connection.tunnel).toEqual(tunnel);
  });
});

describe("#5138: a screen's look at Tailscale on the bridge", () => {
  it("#5138: takes the look only with the id of the engine the screen shows, and nothing else of it", () => {
    const type = "phoneTailscaleLook";
    expect(parseBridgeCommand({ type, engineId: "engine-1", on: true })).toEqual({
      type,
      engineId: "engine-1",
    });
    for (const engineId of [undefined, 7, null, "x".repeat(MAX_ID_CHARS + 1)])
      expect(() => parseBridgeCommand({ type, engineId })).toThrow("Invalid engine.");
  });
});
