// The engine's own update from the app (F-790): `engineupdate=<scene>` opens the fixture on
// Devbox's engine, a release behind the app, at that step of `engineUpdate` as the engine's client
// keeps it (packages/engine-client/src/engine-update.ts); no engine runs. Update and Cancel move it
// as the client would, short of the engine's call, and the check is answered as an engine with the
// calls answers it, or, at `older`, as one without them.

import type { BridgeCommand, ClawtrateState, EngineUpdateState } from "@clawtrate/core";
import { withEngineTier } from "./engine-connection.ts";

/** The engine's version, and the one it updates to: the fixture app's own (`updates.ts`). */
const OLD = "0.0.9";
const NEW = "0.1.0";

/** What the check answered: the engine has the calls and a newer release is out. */
const AVAILABLE: EngineUpdateState = { phase: "available", current: OLD, newest: NEW };

const SCENES = {
  ready: AVAILABLE,
  working: AVAILABLE,
  waiting: { phase: "waiting" },
  updating: { phase: "updating" },
  // Downloaded, and the engine waits for its bots before it restarts.
  finishing: { phase: "updating", waitsForBots: true },
  restarting: { phase: "restarting" },
  updated: { phase: "updated", from: OLD, to: NEW },
  installed: { phase: "updated", from: OLD, to: NEW, atNextStart: true },
  current: { phase: "current", current: OLD },
  "rolled-back": { phase: "rolled-back", version: OLD },
  "no-feed": { phase: "failed", reason: "no-feed", asked: true },
  // The check, not an update, couldn't reach the update server.
  "check-failed": { phase: "failed", reason: "no-feed" },
  "cut-off": { phase: "failed", reason: "failed", asked: true, cutOff: true },
  "no-room": {
    ...{ phase: "failed", reason: "failed", asked: true },
    ...{ detail: "no-room", missing: 1_600_000_000 },
  },
  "disk-full": { phase: "failed", reason: "failed", asked: true, detail: "disk-full" },
  unfinished: { phase: "failed", reason: "not-running", asked: true, detail: "unfinished" },
  unexpected: { phase: "failed", reason: "failed", asked: true, detail: "unexpected" },
  "not-available": { phase: "failed", reason: "not-available", asked: true },
  root: { phase: "failed", reason: "root", asked: true },
  "not-packaged": { phase: "failed", reason: "not-packaged", asked: true },
  // An engine without the calls (switched off, or from before them): the check is still out.
  older: undefined,
} satisfies Record<string, EngineUpdateState | undefined>;

/** Whether the fixture's engine has the update's calls: all but `older`'s. */
let calls = true;

export type EngineUpdateScene = keyof typeof SCENES;

export const isEngineUpdateScene = (value: string | null): value is EngineUpdateScene =>
  value !== null && Object.hasOwn(SCENES, value);

/** A bot at work, as the client tells it: a task running, queued or waiting on the person. */
const working = (state: ClawtrateState) =>
  Object.values(state.tasksByBot).some((tasks) =>
    tasks.some(({ status }) => status === "running" || status === "queued" || status === "waiting"),
  );

export function engineUpdateScene(scene: EngineUpdateScene, state: ClawtrateState): ClawtrateState {
  const engineUpdate: EngineUpdateState | undefined = SCENES[scene];
  calls = scene !== "older";
  return {
    ...state,
    // Ready has no bot at work; the fixture's Otto rotates logs in every other scene.
    tasksByBot:
      scene === "ready"
        ? Object.fromEntries(
            Object.entries(state.tasksByBot).map(([botId, tasks]) => [
              botId,
              tasks.map((task) =>
                task.status === "running" || task.status === "queued" || task.status === "waiting"
                  ? { ...task, status: "idle" as const }
                  : task,
              ),
            ]),
          )
        : state.tasksByBot,
    connection: {
      ...withEngineTier(state.connection, "manage"),
      computer: "Devbox",
      serverVersion: scene === "updated" ? NEW : OLD,
      ...(scene === "restarting" && { status: "reconnecting" as const, retryAt: null }),
    },
    ...(engineUpdate && { engineUpdate }),
  };
}

/**
 * The check answers that a newer release is out, or not at all where the engine has no calls; Update
 * waits while a bot works, unless it is now, which ends the engine's own wait too; Cancel ends a wait
 * or clears an end.
 */
export function engineUpdateCommand(
  command: BridgeCommand,
  get: () => ClawtrateState,
  set: (state: ClawtrateState) => void,
): Promise<void> | undefined {
  if (
    command.type !== "updateEngine" &&
    command.type !== "dismissEngineUpdate" &&
    command.type !== "checkEngineUpdate"
  )
    return undefined;
  const { engineUpdate, ...state } = get();
  const phase = engineUpdate?.phase;
  const unanswered = { phase: "failed", reason: "not-available" } as const;
  if (command.type === "checkEngineUpdate" && (phase === undefined || phase === "failed"))
    set({ ...state, engineUpdate: calls ? AVAILABLE : unanswered });
  if (command.type === "updateEngine" && !calls) {
    set({ ...state, engineUpdate: { ...unanswered, asked: true } });
    return Promise.resolve();
  }
  if (
    command.type === "updateEngine" &&
    command.now &&
    engineUpdate?.phase === "updating" &&
    engineUpdate.waitsForBots
  )
    set({ ...state, engineUpdate: { phase: "restarting" } });
  if (command.type === "dismissEngineUpdate" && phase !== "updating" && phase !== "restarting")
    set(state);
  if (command.type === "updateEngine" && phase !== "updating" && phase !== "restarting")
    set({
      ...state,
      engineUpdate: { phase: command.now || !working(state) ? "updating" : "waiting" },
    });
  return Promise.resolve();
}
