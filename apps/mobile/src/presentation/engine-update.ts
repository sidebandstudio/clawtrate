// The engine's own update from iPhone Settings (F-791): what each phase of `engineUpdate` says
// and what it offers to press. Pure, so the unit tests cover it.

import {
  longRestartLine,
  notBackLine,
  type ClawtrateState,
  type EngineUpdateDetail,
  type EngineUpdateFailure,
  type EngineUpdateState,
} from "@clawtrate/core";
import {
  MAKE_ROOM,
  UPDATE_REASONS,
  UPDATE_THE_APP,
  updatedByApp,
  updateDiskFull,
  updateInApp,
  updateNoRoom,
  updateUnexpected,
  updateUnfinished,
} from "../../../../packages/engine/src/update-words.ts";
import { runsComputer } from "../../../../packages/ui/src/access.ts";
import { atStart } from "../../../../packages/ui/src/format.ts";
import { ENGINE_PROGRAM } from "../../../../packages/ui/src/setup/machine-words.ts";

export const updateOn = (computer: string) => `Update Clawtrate on ${computer}`;
/** Where the phone says a dropped connection, while the update restarts the engine. */
export const restartingOn = (computer: string) => `${atStart(computer)} is restarting Clawtrate…`;
export const UPDATE_COMMAND = `${ENGINE_PROGRAM} update`;

/** The engine's update has restarted it: the drop is expected, with nothing to retry. */
export const engineRestarting = (state: ClawtrateState) =>
  state.connection.status !== "connected" && state.engineUpdate?.phase === "restarting";

/** Updates are an Owner's: the rest are offered none. */
export const mayUpdateEngine = (
  { engine, sample }: { engine?: true; sample?: unknown },
  connection: ClawtrateState["connection"],
) => engine === true && !sample && connection.canManage && runsComputer(connection);

export type UpdatePress =
  | { type: "checkEngineUpdate" }
  | { type: "updateEngine"; now?: true }
  | { type: "dismissEngineUpdate" };
export type UpdateButton = { id: string; label: string; press: UpdatePress };

export type UpdateView = {
  /** The state, first. */
  title: string;
  /** Its one grey sentence. */
  line?: string;
  /** Only `UPDATE_COMMAND` there helps, under Other ways. */
  otherWays?: true;
  /** The one filled button. */
  primary?: UpdateButton;
  secondary: UpdateButton[];
  /** The update is under way, with nothing to press. */
  busy?: true;
};

const CHECK: UpdateButton = {
  id: "engine-update-check",
  label: "Check again",
  press: { type: "checkEngineUpdate" },
};
const AGAIN: UpdateButton = {
  id: "engine-update-again",
  label: "Try again",
  press: { type: "updateEngine" },
};
const NOW: UpdateButton = {
  id: "engine-update-now",
  label: "Update now",
  press: { type: "updateEngine", now: true },
};
const CANCEL: UpdateButton = {
  id: "engine-update-cancel",
  label: "Cancel",
  press: { type: "dismissEngineUpdate" },
};
const start = (label: string): UpdateButton => ({
  id: "engine-update-start",
  label,
  press: { type: "updateEngine" },
});

/**
 * Each failure's grey sentence, given the computer's name, whether Try again can help, and whether
 * the command there can.
 */
const FAILURES: Record<
  EngineUpdateFailure,
  { line: (computer: string) => string; then: "again" | null; otherWays?: true }
> = {
  "no-feed": { line: () => UPDATE_REASONS["no-feed"], then: "again" },
  "bad-signature": { line: () => UPDATE_REASONS["bad-signature"], then: "again" },
  "bad-feed": { line: () => UPDATE_REASONS["bad-feed"], then: "again" },
  "no-file": {
    line: () => "There's no Clawtrate release for this kind of computer yet.",
    then: null,
  },
  "not-newer": { line: (on) => `The newest release is older than Clawtrate on ${on}.`, then: null },
  "bad-download": { line: () => UPDATE_REASONS["bad-download"], then: "again" },
  "bad-package": { line: () => UPDATE_REASONS["bad-package"], then: "again" },
  busy: { line: (on) => `Another install or update is already running on ${on}.`, then: "again" },
  root: {
    line: (on) => `Clawtrate runs as an administrator account on ${on}, so it can't update itself.`,
    then: null,
  },
  "not-supported": {
    line: (on) => `${atStart(on)} can't update Clawtrate from the app.`,
    then: null,
    otherWays: true,
  },
  "not-available": {
    line: (on) => `Clawtrate on ${on} is too old to update from the app.`,
    then: null,
    otherWays: true,
  },
  "not-allowed": {
    line: (on) => `This device isn't allowed to update Clawtrate on ${on}.`,
    then: null,
  },
  "not-connected": { line: (on) => `${atStart(on)} isn't connected.`, then: "again" },
  "not-running": {
    line: (on) => notBackLine(`Clawtrate on ${on}`),
    then: "again",
  },
  // The command refuses there too.
  "not-packaged": {
    line: (on) =>
      `Clawtrate on ${on} wasn't installed from a release, so update it the way it was installed.`,
    then: null,
  },
  failed: { line: (on) => `A file of Clawtrate's on ${on} couldn't be changed.`, then: "again" },
};

/** The same for what a detail says in place of its reason, which keeps its button. */
const DETAILS: Record<EngineUpdateDetail, (on: string, missing: number | undefined) => string> = {
  "no-room": (on, missing) => updateNoRoom(`on ${on}`, missing),
  "disk-full": (on) => `${updateDiskFull(`on ${on}`)} ${MAKE_ROOM}`,
  unfinished: (on) => updateUnfinished(`on ${on}`),
  unexpected: (on) => updateUnexpected(on),
  "in-app": (on) => updateInApp(`on ${on}`),
};

/**
 * The bots a restart now would stop, by name: those with a task running, queued or waiting, as the
 * engine's client waits for (`engine-update.ts`).
 */
export const workingBots = ({ bots, tasksByBot }: Pick<ClawtrateState, "bots" | "tasksByBot">) =>
  bots
    .filter((bot) =>
      tasksByBot[bot.id]?.some(
        ({ status }) => status === "running" || status === "queued" || status === "waiting",
      ),
    )
    .map((bot) => bot.name);

/** A check must never offer to retry an installation. */
export function updateAsked(update: EngineUpdateState | undefined) {
  if (update?.phase === "failed" || update?.phase === "current") return update.asked === true;
  return update !== undefined && update.phase !== "checking" && update.phase !== "available";
}

/** An update that was asked for and ended: Settings shows it until it is seen. */
export function updateEnded(update: EngineUpdateState | undefined) {
  return (
    updateAsked(update) &&
    (update!.phase === "failed" ||
      update!.phase === "current" ||
      update!.phase === "updated" ||
      update!.phase === "rolled-back")
  );
}

type WithSession = { engineSession?: { withApp?: boolean } };

/**
 * The engine that the Clawtrate app on a computer runs is updated with that app: a check of it can
 * only fail, so none is sent.
 */
export const updatesWithApp = ({ engineSession }: WithSession): boolean =>
  engineSession?.withApp === true;

/** What such an engine's update says in place of a check. Null for any other, or one too old to say. */
export const appUpdatesIt = (
  runtime: WithSession,
  computer: () => string,
  update: EngineUpdateState | undefined,
): UpdateView | null =>
  updatesWithApp(runtime) &&
  (!update || (update.phase === "failed" && update.reason === "not-packaged" && !update.asked))
    ? {
        title: updatedByApp(` on ${computer()}`),
        line: UPDATE_THE_APP,
        secondary: [],
      }
    : null;

const named = ([first, second, ...rest]: string[]) =>
  second === undefined
    ? first
    : rest.length === 0
      ? `${first} and ${second}`
      : `${first}, ${second} and ${rest.length} more`;

export function updateView(
  update: EngineUpdateState,
  { computer, working, connected }: { computer: string; working: string[]; connected: boolean },
): UpdateView {
  const one = working.length === 1;
  switch (update.phase) {
    case "checking":
      return { title: `Checking for updates on ${computer}…`, busy: true, secondary: [] };
    case "current":
      return update.asked
        ? {
            title: `Clawtrate on ${computer} is on ${update.current}, the newest release.`,
            line: "A newer one isn't out yet.",
            secondary: [],
          }
        : {
            title: `Clawtrate on ${computer} is up to date.`,
            line: `Version ${update.current}`,
            primary: CHECK,
            secondary: [],
          };
    case "available": {
      const title = `Clawtrate ${update.newest} is available for ${computer}`;
      if (working.length === 0)
        return {
          title,
          line: "This usually takes about a minute. With a long chat history it can take longer.",
          primary: start(updateOn(computer)),
          secondary: [],
        };
      return {
        title,
        line: `${named(working)} ${one ? "is" : "are"} working, so updating now stops ${one ? "it" : "them"}.`,
        primary: start(one ? "Update when it finishes" : "Update when they finish"),
        secondary: [NOW],
      };
    }
    case "waiting":
      return {
        title:
          working.length === 0
            ? `Clawtrate on ${computer} updates once the bots finish.`
            : `Clawtrate on ${computer} updates once ${named(working)} ${one ? "finishes" : "finish"}.`,
        secondary: [NOW, CANCEL],
      };
    case "updating":
      return {
        title: `Updating Clawtrate on ${computer}…`,
        line: update.waitsForBots
          ? "Waiting for the bots to finish before restarting. Updating now stops them."
          : "Downloading and checking the new version.",
        // Not while the connection is lost: Update now couldn't reach the engine.
        secondary: update.waitsForBots && connected ? [NOW] : [],
        busy: true,
      };
    case "restarting":
      return {
        title: restartingOn(computer),
        ...(update.long && { line: longRestartLine() }),
        secondary: [],
        busy: true,
      };
    case "updated":
      return {
        title: update.atNextStart
          ? `${update.to} is installed. Clawtrate on ${computer} starts on it the next time it restarts.`
          : `Clawtrate on ${computer} updated to ${update.to}.`,
        secondary: [],
      };
    case "rolled-back":
      return {
        title: `The new version didn't start, so ${computer} went back to ${update.version}.`,
        primary: AGAIN,
        secondary: [],
      };
    case "failed": {
      const { line, then, otherWays } = FAILURES[update.reason];
      if (!update.asked)
        return {
          title: `Couldn't check for updates on ${computer}.`,
          ...(update.detail === "in-app"
            ? { line: DETAILS["in-app"](computer, undefined) }
            : update.reason !== "failed" && { line: line(computer) }),
          ...(otherWays && { otherWays }),
          ...(then === "again" && { primary: CHECK }),
          secondary: [],
        };
      return {
        title: `Couldn't update Clawtrate on ${computer}.`,
        line: update.cutOff
          ? `The update on ${computer} was cut off. Try again to finish it.`
          : update.detail
            ? DETAILS[update.detail](computer, update.missing)
            : line(computer),
        ...(otherWays && { otherWays }),
        ...(then === "again" && { primary: AGAIN }),
        secondary: [],
      };
    }
  }
}
