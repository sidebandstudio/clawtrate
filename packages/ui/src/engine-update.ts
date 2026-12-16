// The engine's own update from the app (`engineUpdate`, packages/engine-client/src/engine-update.ts)
// in the words the title bar's panel and Settings › Updates show: one card for each phase.

import type { ClawtrateState, EngineUpdateFailure } from "@clawtrate/core";
import { machineName } from "./format.ts";

/** What the window says in place of its lost connection while the engine restarts on its update. */
export const ENGINE_RESTARTING = "Engine restarting…";

/** `engineBehind`'s answer: the engine's computer and version, and the app's. */
type Behind = { computer: string; version: string; app: string };

export type EngineCard = {
  title: string;
  line?: string;
  /** "Run `clawtrate-engine update` on {computer}.", led by "Or run" beside Update engine. */
  command?: { lead: "Or run" | "Run"; on: string };
  /** `update` waits for the bots at work, `now` stops them, `dismiss` puts the state away. */
  actions: Array<{ label: string; send: "update" | "now" | "dismiss"; filled?: true }>;
  busy?: true;
};

/** Each reason's grey sentence, and what it leaves the person: Try again, the command, or none. */
const FAILURES: Record<
  EngineUpdateFailure,
  { why: (on: string, On: string) => string; then: "retry" | "command" | null }
> = {
  "no-feed": { why: () => "Couldn't reach the update server.", then: "retry" },
  "bad-signature": {
    why: () => "The download wasn't signed by Clawtrate, so it wasn't installed.",
    then: "retry",
  },
  "bad-feed": { why: () => "The update server's answer couldn't be read.", then: "retry" },
  "no-file": { why: () => "There's no engine release for this kind of computer yet.", then: null },
  "not-newer": { why: () => "The newest release is older than this engine.", then: null },
  "bad-download": { why: () => "The download didn't finish intact.", then: "retry" },
  "bad-package": {
    why: () => "The download didn't pass its checks, so it wasn't installed.",
    then: "retry",
  },
  busy: { why: (on) => `Another update is already running on ${on}.`, then: "retry" },
  root: {
    why: () => "The engine runs as an administrator account, so it can't update itself.",
    then: null,
  },
  "not-supported": {
    why: (_, On) => `${On} can't update its engine from the app.`,
    then: "command",
  },
  "not-available": {
    why: (on) => `This engine is too old to update from the app. Update it once from ${on}.`,
    then: "command",
  },
  "not-allowed": { why: () => "This device isn't allowed to update the engine.", then: null },
  "not-connected": { why: () => "The engine isn't connected.", then: "retry" },
  "not-running": { why: () => "The engine hasn't come back after 5 minutes.", then: "retry" },
  "not-packaged": {
    why: () => "This engine wasn't installed from a release, so it can't update itself.",
    then: "command",
  },
  failed: { why: (on) => `A file of the engine's on ${on} couldn't be changed.`, then: "retry" },
};

const TRY_AGAIN = { label: "Try again", send: "update", filled: true } as const;

/**
 * The bots a restart now would stop, by the engine client's own rule: a task of theirs running,
 * queued or waiting on the person. "Pip", "Pip and Otto", "Pip, Otto and 2 more".
 */
export function workingBots(
  state: Pick<ClawtrateState, "bots" | "tasksByBot">,
): { who: string; one: boolean } | null {
  const names = state.bots
    .filter((bot) =>
      state.tasksByBot[bot.id]?.some(
        ({ status }) => status === "running" || status === "queued" || status === "waiting",
      ),
    )
    .map((bot) => bot.name);
  if (names.length === 0) return null;
  const [first, second] = names;
  return {
    who:
      names.length === 1
        ? first!
        : names.length === 2
          ? `${first} and ${second}`
          : `${first}, ${second} and ${names.length - 2} more`,
    one: names.length === 1,
  };
}

/** The card for where the update stands; null while the engine isn't behind and none is under way. */
export function engineCard(
  behind: Behind | null | undefined,
  state: Pick<ClawtrateState, "engineUpdate" | "connection" | "bots" | "tasksByBot">,
): EngineCard | null {
  const update = state.engineUpdate;
  const on = machineName(state.connection);
  const On = machineName(state.connection, true);
  switch (update?.phase) {
    case "waiting": {
      const names = workingBots(state);
      return {
        title: names
          ? `The engine updates once ${names.who} ${names.one ? "finishes" : "finish"}.`
          : "The engine updates once the bots finish.",
        actions: [
          { label: "Update now", send: "now" },
          { label: "Cancel", send: "dismiss" },
        ],
      };
    }
    case "updating":
      return {
        title: `Updating the engine on ${on}…`,
        line: "Downloading and checking the new version.",
        actions: [],
        busy: true,
      };
    case "restarting":
      return { title: "Restarting the engine…", actions: [], busy: true };
    case "rolled-back":
      return {
        title: `The new engine didn't start, so ${on} went back to ${update.version}.`,
        actions: [TRY_AGAIN],
      };
    case "failed": {
      const { why, then } = FAILURES[update.reason];
      return {
        title: "Couldn't update the engine.",
        // Only while the engine answers does the app know the version it is still on.
        line: why(on, On) + (behind ? ` ${On} is still on ${behind.version}.` : ""),
        ...(then === "command" && { command: { lead: "Run", on } }),
        actions: then === "retry" ? [TRY_AGAIN] : [],
      };
    }
  }
  if (!behind) return null;
  if (update?.phase === "current")
    return {
      title: `The engine is on ${update.current}, the newest release.`,
      line: "A newer engine isn't out yet.",
      actions: [],
    };
  if (update?.phase === "updated" && update.atNextStart)
    return {
      title: `${update.to} is installed. The engine starts on it the next time it restarts.`,
      actions: [],
    };
  const names = workingBots(state);
  return {
    title: `Engine ${behind.version} is behind Clawtrate ${behind.app}`,
    line: names
      ? names.one
        ? `${names.who} is working. Updating now stops what it's doing.`
        : `${names.who} are working. Updating now stops what they're doing.`
      : `Updating restarts the engine on ${on}. It takes about a minute.`,
    command: { lead: "Or run", on },
    actions: names
      ? [
          {
            label: names.one ? "Update when it finishes" : "Update when they finish",
            send: "update",
            filled: true,
          },
          { label: "Update now", send: "now" },
        ]
      : [{ label: "Update engine", send: "update", filled: true }],
  };
}
