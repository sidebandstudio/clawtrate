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
  // It has gone on for five minutes.
  "restarting-long": { phase: "restarting", long: true },
  updated: { phase: "updated", from: OLD, to: NEW },
  installed: { phase: "updated", from: OLD, to: NEW, atNextStart: true },
  current: { phase: "current", current: OLD },
  "rolled-back": { phase: "rolled-back", version: OLD },
  "no-feed": { phase: "failed", reason: "no-feed", asked: true },
  // The check failed, with no update asked for.
  "check-no-feed": { phase: "failed", reason: "no-feed" },
  // The Clawtrate app there runs the engine, so the check found nothing to ask.
  "check-in-app": { phase: "failed", reason: "not-packaged", detail: "in-app" },
  "cut-off": { phase: "failed", reason: "failed", asked: true, cutOff: true },
  "no-room": {
    ...{ phase: "failed", reason: "failed", asked: true },
    ...{ detail: "no-room", missing: 1_600_000_000 },
  },
  "disk-full": { phase: "failed", reason: "failed", asked: true, detail: "disk-full" },
  unfinished: { phase: "failed", reason: "not-running", asked: true, detail: "unfinished" },
  unexpected: { phase: "failed", reason: "failed", asked: true, detail: "unexpected" },
  "not-available": { phase: "failed", reason: "not-available", asked: true },
  "not-supported": { phase: "failed", reason: "not-supported", asked: true },
  root: { phase: "failed", reason: "root", asked: true },
  "not-packaged": { phase: "failed", reason: "not-packaged", asked: true },
  // An engine without the calls (switched off, or from before them): the check is still out.
  older: undefined,
  // The same on a computer added over SSH, with no bot at work and with one, and how its update
  // there can end.
  "older-ssh": undefined,
  "older-ssh-working": undefined,
  "ssh-updating": { phase: "updating", stopsBots: true },
  "ssh-sign-in": { phase: "failed", reason: "not-connected", asked: true, ssh: "sign-in" },
  "ssh-no-answer": { phase: "failed", reason: "not-connected", asked: true, ssh: "no-answer" },
  "ssh-other": { phase: "failed", reason: "not-connected", asked: true, ssh: "other" },
  "ssh-not-back": { phase: "failed", reason: "not-running", asked: true, ssh: "ran" },
  "ssh-down": { phase: "failed", reason: "not-running", asked: true, ssh: "down" },
  "ssh-busy": { phase: "failed", reason: "busy", asked: true, ssh: "ran" },
} satisfies Record<string, EngineUpdateState | undefined>;

/** Devbox as a computer added over SSH. */
const DEVBOX = {
  ...{ name: "Devbox", current: true, revoked: false, removal: null },
  ...{ id: "devbox-1", target: "devbox" },
};

/** Whether the fixture's engine has the update's calls: all but the `older` ones'. */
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
  calls = !scene.startsWith("older");
  return {
    ...state,
    // These have no bot at work; the fixture's Otto rotates logs in every other scene.
    tasksByBot:
      scene === "ready" || scene === "older-ssh"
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
      ...(scene.includes("ssh") && {
        machine: { kept: DEVBOX, list: [DEVBOX], run: null },
        otherComputer: { name: "Devbox", host: "devbox", current: true, here: "this Mac" },
      }),
      ...(/^(restarting|ssh-(not-back|down|busy)$)/.test(scene) && {
        status: "reconnecting" as const,
        retryAt: null,
      }),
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
    command.type !== "machineUpdateEngine" &&
    command.type !== "dismissEngineUpdate" &&
    command.type !== "checkEngineUpdate"
  )
    return undefined;
  const { engineUpdate, ...state } = get();
  const phase = engineUpdate?.phase;
  const unanswered = { phase: "failed", reason: "not-available" } as const;
  const checkFailed = engineUpdate?.phase === "failed" && !engineUpdate.asked;
  if (command.type === "checkEngineUpdate" && (phase === undefined || checkFailed))
    set({ ...state, engineUpdate: calls ? AVAILABLE : unanswered });
  if (command.type === "machineUpdateEngine") {
    set({ ...state, engineUpdate: { phase: "updating", stopsBots: true } });
    return Promise.resolve();
  }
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
