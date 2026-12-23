// Settings › Updates' Your computers: where the engine's update stands, in words, for each step the
// engine's client records.
import { initialState, type ClawtrateState, type EngineUpdateState } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { engineState } from "../src/settings/UpdatesPage.tsx";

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
    expect(words({ phase: "failed", reason: "no-feed" })).toBe("Couldn't update");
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
});
