// The engine's own update from iPhone Settings (F-791), in the words the desktop says too: what
// each phase of `engineUpdate` says and what it offers to press. Pure, so the unit tests cover it.

import type { ClawtrateState, EngineUpdateFailure, EngineUpdateState } from "@clawtrate/core";
import { atStart } from "../../../../packages/ui/src/format.ts";

export const UPDATE_ENGINE = "Update engine";
/** Where the phone says a dropped connection, while the update restarts the engine. */
export const ENGINE_RESTARTING = "Engine restarting…";
export const UPDATE_COMMAND = "clawtrate-engine update";

export type UpdatePress = { type: "updateEngine"; now?: true } | { type: "dismissEngineUpdate" };
export type UpdateButton = { id: string; label: string; press: UpdatePress };

export type UpdateView = {
  /** The state, first. */
  title: string;
  /** Its one grey sentence. */
  line?: string;
  /** That the computer kept the engine it had. */
  still?: string;
  /** The one filled button. */
  primary?: UpdateButton;
  secondary: UpdateButton[];
  /** How the command line starts, where the sheet says to run `clawtrate-engine update`. */
  run?: "Or run" | "Run";
  /** The update is under way, with nothing to press. */
  busy?: true;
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

/** Each failure's grey sentence, given the computer's name, and what the sheet offers after it. */
const FAILURES: Record<
  EngineUpdateFailure,
  { line: (computer: string) => string; then: "again" | "run" | null }
> = {
  "no-feed": { line: () => "Couldn't reach the update server.", then: "again" },
  "bad-signature": {
    line: () => "The download wasn't signed by Clawtrate, so it wasn't installed.",
    then: "again",
  },
  "bad-feed": { line: () => "The update server's answer couldn't be read.", then: "again" },
  "no-file": { line: () => "There's no engine release for this kind of computer yet.", then: null },
  "not-newer": { line: () => "The newest release is older than this engine.", then: null },
  "bad-download": { line: () => "The download didn't finish intact.", then: "again" },
  "bad-package": {
    line: () => "The download didn't pass its checks, so it wasn't installed.",
    then: "again",
  },
  busy: { line: (on) => `Another update is already running on ${on}.`, then: "again" },
  root: {
    line: () => "The engine runs as an administrator account, so it can't update itself.",
    then: null,
  },
  "not-supported": {
    line: (on) => `${atStart(on)} can't update its engine from the app.`,
    then: "run",
  },
  "not-available": {
    line: (on) => `This engine is too old to update from the app. Update it once from ${on}.`,
    then: "run",
  },
  "not-allowed": { line: () => "This device isn't allowed to update the engine.", then: null },
  "not-connected": { line: () => "The engine isn't connected.", then: "again" },
  "not-running": { line: () => "The engine hasn't come back after 5 minutes.", then: "again" },
  "not-packaged": {
    line: () => "This engine wasn't installed from a release, so it can't update itself.",
    then: "run",
  },
  failed: { line: (on) => `A file of the engine's on ${on} couldn't be changed.`, then: "again" },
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

const named = ([first, second, ...rest]: string[]) =>
  second === undefined
    ? first
    : rest.length === 0
      ? `${first} and ${second}`
      : `${first}, ${second} and ${rest.length} more`;

/**
 * What the sheet says and offers in `update`'s phase, or null while there is nothing to say: a
 * check under way, or the engine on the newest release. `computer` is the machine's name,
 * `working` the bots at work, and `version` the engine's version while connected.
 */
export function updateView(
  update: EngineUpdateState,
  { computer, working, version }: { computer: string; working: string[]; version: string | null },
): UpdateView | null {
  const one = working.length === 1;
  switch (update.phase) {
    case "checking":
    case "current":
      return null;
    case "available": {
      const title = `Engine ${update.newest} is available`;
      if (working.length === 0)
        return {
          title,
          line: `Updating restarts the engine on ${computer}. It takes about a minute.`,
          primary: start(UPDATE_ENGINE),
          secondary: [],
          run: "Or run",
        };
      return {
        title,
        line: `${named(working)} ${one ? "is" : "are"} working. Updating now stops what ${one ? "it's" : "they're"} doing.`,
        primary: start(one ? "Update when it finishes" : "Update when they finish"),
        secondary: [NOW],
      };
    }
    case "waiting":
      return {
        title:
          working.length === 0
            ? "The engine updates once the bots finish."
            : `The engine updates once ${named(working)} ${one ? "finishes" : "finish"}.`,
        secondary: [NOW, CANCEL],
      };
    case "updating":
      return {
        title: `Updating the engine on ${computer}…`,
        line: "Downloading and checking the new version.",
        secondary: [],
        busy: true,
      };
    case "restarting":
      return { title: "Restarting the engine…", secondary: [], busy: true };
    case "updated":
      return {
        title: update.atNextStart
          ? `${update.to} is installed. The engine starts on it the next time it restarts.`
          : `Engine updated to ${update.to}.`,
        secondary: [],
      };
    case "rolled-back":
      return {
        title: `The new engine didn't start, so ${computer} went back to ${update.version}.`,
        primary: AGAIN,
        secondary: [],
      };
    case "failed": {
      const { line, then } = FAILURES[update.reason];
      return {
        title: "Couldn't update the engine.",
        line: line(computer),
        ...(version !== null && { still: `${atStart(computer)} is still on ${version}.` }),
        ...(then === "again" && { primary: AGAIN }),
        ...(then === "run" && { run: "Run" as const }),
        secondary: [],
      };
    }
  }
}
