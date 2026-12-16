// The engine's own update from the app (F-790): `engineupdate=<scene>` opens the fixture on
// Devbox's engine, a release behind the app, at that step of `engineUpdate` as the engine's client
// keeps it (packages/engine-client/src/engine-update.ts); no engine runs. Update and Cancel move it
// as the client would, short of the engine's call.

import type { BridgeCommand, ClawtrateState, EngineUpdateState } from "@clawtrate/core";

/** The engine's version, and the one it updates to: the fixture app's own (`updates.ts`). */
const OLD = "0.0.9";
const NEW = "0.1.0";

const SCENES = {
  ready: undefined,
  working: undefined,
  waiting: { phase: "waiting" },
  updating: { phase: "updating" },
  restarting: { phase: "restarting" },
  updated: { phase: "updated", from: OLD, to: NEW },
  installed: { phase: "updated", from: OLD, to: NEW, atNextStart: true },
  current: { phase: "current", current: OLD },
  "rolled-back": { phase: "rolled-back", version: OLD },
  "no-feed": { phase: "failed", reason: "no-feed" },
  "not-available": { phase: "failed", reason: "not-available" },
  root: { phase: "failed", reason: "root" },
  "not-packaged": { phase: "failed", reason: "not-packaged" },
} satisfies Record<string, EngineUpdateState | undefined>;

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
      ...state.connection,
      engine: true,
      computer: "Devbox",
      scopes: ["read", "operate", "manage"],
      serverVersion: scene === "updated" ? NEW : OLD,
      ...(scene === "restarting" && { status: "reconnecting" as const, retryAt: null }),
    },
    ...(engineUpdate && { engineUpdate }),
  };
}

/** Update waits while a bot works, unless it is now; Cancel ends a wait or clears an end. */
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
  if (command.type === "dismissEngineUpdate" && phase !== "updating" && phase !== "restarting")
    set(state);
  if (command.type === "updateEngine" && phase !== "updating" && phase !== "restarting")
    set({
      ...state,
      engineUpdate: { phase: command.now || !working(state) ? "updating" : "waiting" },
    });
  return Promise.resolve();
}
