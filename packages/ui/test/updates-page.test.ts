// Settings › Updates' Your computers: where the engine's update stands, in words, for each step the
// engine's client records.
import { initialState, type ClawtrateState, type EngineUpdateState } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { engineState, otherState } from "../src/settings/UpdatesPage.tsx";
import type { Machine } from "../src/setup/MachinesSection.tsx";

function at(
  engineUpdate?: EngineUpdateState,
  status: ClawtrateState["connection"]["status"] = "connected",
): Pick<ClawtrateState, "connection" | "engineUpdate"> {
  return {
    connection: {
      ...initialState.connection,
      status,
      engine: true,
      computer: "Devbox",
      serverVersion: "0.1.0",
    } as ClawtrateState["connection"],
    ...(engineUpdate && { engineUpdate }),
  };
}

const words = (
  update?: EngineUpdateState,
  behind = false,
  status?: ClawtrateState["connection"]["status"],
  unreached = status === "error",
) => engineState(at(update, status), behind, unreached)?.words ?? null;

describe("Settings › Updates, Your computers", () => {
  it("#4658: says each step of the engine's update in words", () => {
    expect(words(undefined, true)).toBe("Older than this app");
    expect(words({ phase: "checking" }, true)).toBe("Checking");
    expect(words({ phase: "available", current: "0.0.9", newest: "0.1.0" }, true)).toBe(
      "Update available",
    );
    expect(words({ phase: "current", current: "0.1.0" })).toBe("Up to date");
    expect(words({ phase: "waiting" }, true)).toBe("Waiting for bots");
    expect(words({ phase: "updating" }, true)).toBe("Updating");
    expect(words({ phase: "restarting" }, false, "reconnecting")).toBe("Restarting");
    expect(words({ phase: "updated", from: "0.0.9", to: "0.1.0" })).toBe("Up to date");
    expect(words({ phase: "updated", from: "0.0.9", to: "0.1.0", atNextStart: true })).toBe(
      "Ready at next restart",
    );
    expect(words({ phase: "rolled-back", version: "0.0.9" })).toBe("Couldn't update");
    expect(words({ phase: "failed", reason: "no-feed", asked: true })).toBe("Couldn't update");
  });

  it("#5519: a check nobody asked for that couldn't look says Couldn't check, not that an update failed", () => {
    expect(engineState(at({ phase: "failed", reason: "no-feed" }), true, false)).toEqual({
      words: "Couldn't check",
      tone: "warn",
    });
    expect(words({ phase: "failed", reason: "not-supported" })).toBe("Couldn't check");
    expect(words({ phase: "failed", reason: "not-supported", asked: true })).toBe(
      "Couldn't update",
    );
  });

  it("#4658: a check the engine never answered is not a failed update", () => {
    expect(words({ phase: "failed", reason: "not-available" }, true)).toBe("Older than this app");
    expect(words({ phase: "failed", reason: "not-available", asked: true }, true)).toBe(
      "Couldn't update",
    );
  });

  it("#4658: up to date only when a check on record said so", () => {
    expect(words()).toBeNull();
    expect(words({ phase: "current", current: "0.1.0" })).toBe("Up to date");
    expect(words({ phase: "updated", from: "0.0.9", to: "0.1.0" })).toBe("Up to date");
  });

  it("#4658: can't be reached only once the window's own line says so", () => {
    expect(words(undefined, false, "error")).toBe("Can't be reached");
    expect(words(undefined, false, "reconnecting", true)).toBe("Can't be reached");
    expect(words(undefined, false, "reconnecting", false)).toBeNull();
    expect(words(undefined, false, "connecting")).toBeNull();
    expect(words(undefined, false, "pairing")).toBeNull();
    expect(words(undefined, false, "disconnected")).toBeNull();
    expect(words({ phase: "current", current: "0.1.0" }, false, "disconnected")).toBeNull();
  });

  it("#4658: another computer says Older than this app or how it is away, and nothing while it is connected and not older", () => {
    const other = (change: Partial<Machine>, behind = false) =>
      otherState(
        {
          kind: "code",
          name: "studio",
          current: false,
          how: "code",
          state: "connected",
          ...change,
        },
        behind,
      );
    expect(other({}, true)).toEqual({ words: "Older than this app", tone: "warn" });
    expect(other({})).toBeNull();
    expect(other({ state: "offline" })).toEqual({ words: "Offline", tone: "off" });
    expect(other({ state: "offline", connecting: true })?.words).toBe("Connecting…");
    expect(other({ state: "ended" })).toEqual({ words: "Not connected", tone: "danger" });
  });

  it("#4658: an engine is said the same of wherever the bots live, by its own check and not its version alone", () => {
    const updates: EngineUpdateState[] = [
      { phase: "checking" },
      { phase: "available", current: "0.1.0", newest: "0.2.0" },
      { phase: "current", current: "0.1.0" },
      { phase: "waiting" },
      { phase: "updating" },
      { phase: "updating", waitsForBots: true },
      { phase: "restarting" },
      { phase: "updated", from: "0.1.0", to: "0.2.0" },
      { phase: "updated", from: "0.1.0", to: "0.2.0", atNextStart: true },
      { phase: "rolled-back", version: "0.1.0" },
      { phase: "failed", reason: "bad-download", asked: true },
      { phase: "failed", reason: "not-supported" },
    ];
    const there = (engineUpdate: EngineUpdateState, state: Machine["state"] = "connected") =>
      otherState(
        { kind: "code", name: "studio", current: false, how: "code", state, engineUpdate },
        true,
      );
    for (const update of updates)
      expect(there(update)).toEqual(engineState(at(update), true, false));
    // Older than this app, and the newest there is: nothing to update, and not up to date either.
    for (const update of [
      { phase: "current", current: "0.1.0" },
      { phase: "updated", from: "0.0.9", to: "0.1.0" },
    ] as const)
      expect(there(update)).toEqual({ words: "No newer version yet", tone: "off" });
    expect(there({ phase: "current", current: "0.1.0" }, "offline")?.words).toBe("Offline");
  });

  it("#4658: a check of a version the computer no longer has says nothing, once it was updated from elsewhere", () => {
    const at = (engineVersion: string, behind = false) =>
      otherState(
        {
          ...{ kind: "code", name: "studio", current: false, how: "code", state: "connected" },
          engineVersion,
          engineUpdate: { phase: "available", current: "0.1.0", newest: "0.2.0" },
        },
        behind,
      );
    expect(at("0.1.0")?.words).toBe("Update available");
    expect(at("0.2.0")).toBeNull();
    expect(at("0.1.5", true)?.words).toBe("Older than this app");
  });

  it("#4658: an update that waits for bots before its restart says so, and away only that the computer is", () => {
    const waits: EngineUpdateState[] = [
      { phase: "updating", waitsForBots: true },
      { phase: "waiting" },
    ];
    for (const engineUpdate of waits) {
      const other = { kind: "code", name: "studio", current: false, how: "code" } as const;
      expect(engineState(at(engineUpdate), true, false)).toEqual({
        words: "Waiting for bots",
        tone: "off",
      });
      expect(otherState({ ...other, state: "connected", engineUpdate }, true)?.words).toBe(
        "Waiting for bots",
      );
      expect(otherState({ ...other, state: "offline", engineUpdate }, true)?.words).toBe("Offline");
    }
  });
});
