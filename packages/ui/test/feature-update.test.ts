import { initialState, type ClawtrateState, type ConnectionState } from "@clawtrate/core";
import { expect, it } from "vitest";
import { engineTooOld } from "../src/memory/memory-edits.ts";
import { featureUpdateWords } from "../src/feature-update-words.ts";
import { featureUpdate, updateFor } from "../src/feature-update.tsx";

const engine = { computer: "Studio", version: "1.0.0", app: "1.1.0" };
const owner = (change: Partial<ConnectionState> = {}): ClawtrateState => ({
  ...initialState,
  connection: {
    ...initialState.connection,
    status: "connected",
    engine: true,
    gatewayId: "studio",
    computer: engine.computer,
    serverVersion: engine.version,
    canManage: true,
    ...change,
  },
});

const reading = { app: true, engine, connection: owner().connection };

it("#8666: shared memory edits name the same engine as the desktop update action", () => {
  const words = featureUpdateWords("memory", "Studio");
  expect(words).toEqual({
    target: "engine",
    line: "The engine on Studio needs an update to edit this note.",
  });
  expect(engineTooOld(owner().connection)).toBe(words.line);
  expect(featureUpdate("memory", "Studio").line).toBe(words.line);
});

it("#8666: a page names the app or the engine that cannot save the change", () => {
  expect(featureUpdate("app").line).toBe(
    "The Clawtrate app on this device needs an update to save changes to this page.",
  );
  expect(featureUpdate("page", "Studio").line).toBe(
    "The engine on Studio needs an update to save changes to this page.",
  );
  expect(updateFor("app", reading, owner())).toBe("app");
  expect(updateFor("app", { ...reading, app: false }, owner())).toBeNull();
  expect(updateFor("engine", { ...reading, app: false }, owner())).toBe("engine");
  expect(updateFor("engine", reading, owner({ bundledEngine: true }))).toBe("app");
  expect(
    updateFor("engine", { ...reading, app: false }, owner({ bundledEngine: true })),
  ).toBeNull();
});

it("#8666: a manager, a reader and a disconnected device get no update shortcut", () => {
  for (const state of [
    owner({ cantRunComputer: true }),
    owner({ canManage: false }),
    owner({ onlyReads: true }),
    owner({ status: "reconnecting" }),
    owner({ gatewayId: null }),
    owner({ gatewayId: "different" }),
    owner({ target: reading.connection.target + 1 }),
    owner({ pairingId: "different" }),
    initialState,
  ]) {
    expect(updateFor("engine", reading, state)).toBeNull();
    expect(updateFor("app", reading, state)).toBeNull();
  }
});

it("#8666: a check for a different computer, an unavailable update and a current engine offer no action", () => {
  expect(updateFor("engine", reading, owner({ computer: "Workshop" }))).toBeNull();
  expect(updateFor("engine", reading, owner({ serverVersion: "1.2.0" }))).toBeNull();
  expect(updateFor("engine", { ...reading, engine: null }, owner())).toBeNull();
  for (const engineUpdate of [
    { phase: "current", current: engine.version },
    { phase: "failed", reason: "not-allowed" },
    { phase: "checking" },
    { phase: "available", current: "0.9.0", newest: "1.1.0" },
  ] as const)
    expect(updateFor("engine", reading, { ...owner(), engineUpdate })).toBeNull();
});

it("#8666: only the current computer's working SSH route can replace an unsupported engine update", () => {
  for (const [current, revoked] of [
    [true, false],
    [false, false],
    [true, true],
  ] as const) {
    const state = owner({
      machine: {
        kept: null,
        run: null,
        list: [{ id: "studio", name: "Studio", target: "studio", current, revoked, removal: null }],
      },
    });
    expect(
      updateFor("engine", reading, {
        ...state,
        engineUpdate: { phase: "failed", reason: "not-available" },
      }),
    ).toBe(current && !revoked ? "engine" : null);
  }
});
