// The engine's own update from the app (`engineUpdate`, packages/engine-client/src/engine-update.ts)
// in the words the title bar's panel and Settings › Updates show: one card for each phase.

import type {
  ClawtrateState,
  EngineUpdateDetail,
  EngineUpdateFailure,
  EngineUpdateState,
} from "@clawtrate/core";
import {
  ENGINE_REASONS,
  MAKE_ROOM,
  UPDATE_REASONS,
  updateBackSaid,
  updateBusy,
  updateDiskFull,
  updateFileKept,
  updateNoRoom,
  updateUnexpected,
  updateUnfinished,
} from "@clawtrate/engine/update-words";
import { runsComputer } from "./access.ts";
import { machineName } from "./format.ts";

/** What the window says in place of its lost connection while the engine restarts on its update. */
export const ENGINE_RESTARTING = "Engine restarting…";

/** The person chose to update once the bots finish, or the engine's own update waits for them. */
export const waitsForBots = (update: EngineUpdateState | undefined): boolean =>
  update?.phase === "waiting" || (update?.phase === "updating" && update.waitsForBots === true);

/** `engineBehind`'s answer: the engine's computer and version, and the app's. */
type Behind = { computer: string; version: string; app: string };

export type EngineCard = {
  title: string;
  /** Its one grey sentence. */
  line?: string;
  /** What holds all the same, under it. */
  still?: string;
  /** The computer to run `clawtrate-engine update` on, under Other ways. */
  otherWays?: string;
  /**
   * `update` waits for the bots at work, `now` stops them, `dismiss` puts the state away, `check`
   * asks for the newest release again.
   */
  actions: Array<{ label: string; send: "update" | "now" | "dismiss" | "check"; filled?: true }>;
  busy?: true;
};

/** Each reason's grey sentence, whether Try again can help, and whether the command there can. */
const FAILURES: Record<
  EngineUpdateFailure,
  { why: (on: string, On: string) => string; retry: boolean; otherWays?: true }
> = {
  "no-feed": { why: () => UPDATE_REASONS["no-feed"], retry: true },
  "bad-signature": { why: () => UPDATE_REASONS["bad-signature"], retry: true },
  "bad-feed": { why: () => UPDATE_REASONS["bad-feed"], retry: true },
  "no-file": {
    why: () => ENGINE_REASONS["no-file"],
    retry: false,
  },
  "not-newer": { why: () => ENGINE_REASONS["not-newer"], retry: false },
  "bad-download": { why: () => UPDATE_REASONS["bad-download"], retry: true },
  "bad-package": { why: () => UPDATE_REASONS["bad-package"], retry: true },
  busy: { why: (on) => updateBusy(`on ${on}`), retry: true },
  root: {
    why: () => "The engine runs as an administrator account, so it can't update itself.",
    retry: false,
  },
  "not-supported": {
    why: (_, On) => `${On} can't update its engine from the app.`,
    retry: false,
    otherWays: true,
  },
  "not-available": {
    why: () => "This engine is too old to update from here.",
    retry: false,
    otherWays: true,
  },
  "not-allowed": { why: () => "This device isn't allowed to update the engine.", retry: false },
  "not-connected": { why: () => "The engine isn't connected.", retry: true },
  "not-running": { why: () => "The engine hasn't come back after 5 minutes.", retry: true },
  // The command refuses an engine not installed from a release too.
  "not-packaged": {
    why: () =>
      "This engine wasn't installed from a release, so update it the way it was installed.",
    retry: false,
  },
  failed: { why: (on) => updateFileKept(`on ${on}`), retry: true },
};

/** The same for what a detail says in place of its reason. */
const DETAILS: Record<EngineUpdateDetail, (on: string, missing: number | undefined) => string> = {
  "no-room": (on, missing) => updateNoRoom(`on ${on}`, missing),
  "disk-full": (on) => `${updateDiskFull(`on ${on}`)} ${MAKE_ROOM}`,
  unfinished: (on) => updateUnfinished(`on ${on}`),
  unexpected: (on) => updateUnexpected(on),
};

const TRY_AGAIN = { label: "Try again", send: "update", filled: true } as const;
const CHECK_AGAIN = { ...TRY_AGAIN, send: "check" } as const;

/**
 * A check the engine gave no answer: it has no such call (switched off, or from before it), this
 * device may not use it, or the connection went. Then nothing is offered but the command.
 */
export const NO_ANSWER: readonly EngineUpdateFailure[] = [
  "not-available",
  "not-allowed",
  "not-connected",
];

/** Nothing is known of its update: it wasn't asked, or the connection went before it answered. */
const unasked = (update: EngineUpdateState | undefined): boolean =>
  update === undefined ||
  (update.phase === "failed" && update.reason === "not-connected" && !update.asked);

/**
 * Whether the card asks the engine first: it is behind and nothing is known of its update. Update
 * engine is offered only once the engine answered the check. Never for a person who may not update it.
 */
export const engineCheckDue = (
  behind: Behind | null | undefined,
  state: Pick<ClawtrateState, "engineUpdate" | "connection">,
): boolean => !!behind && unasked(state.engineUpdate) && runsComputer(state.connection);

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

/**
 * The card for where the update stands; null while the engine isn't behind and none is under way,
 * and for a person who may not update it.
 */
export function engineCard(
  behind: Behind | null | undefined,
  state: Pick<ClawtrateState, "engineUpdate" | "connection" | "bots" | "tasksByBot">,
): EngineCard | null {
  if (!runsComputer(state.connection)) return null;
  const update = state.engineUpdate;
  const on = machineName(state.connection);
  const On = machineName(state.connection, true);
  const unanswered =
    update?.phase === "failed" && update.asked !== true && NO_ANSWER.includes(update.reason);
  if (!unanswered)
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
          line: update.waitsForBots
            ? "Waiting for the bots to finish before restarting. Updating now stops them."
            : "Downloading and checking the new version.",
          // Not while the connection is lost: Update now couldn't reach the engine.
          actions:
            update.waitsForBots && state.connection.status === "connected"
              ? [{ label: "Update now", send: "now" }]
              : [],
          busy: true,
        };
      case "restarting":
        return { title: "Restarting the engine…", actions: [], busy: true };
      case "rolled-back":
        return {
          title: updateBackSaid(on, update.version),
          actions: [TRY_AGAIN],
        };
      case "failed": {
        const { why, retry, otherWays } = FAILURES[update.reason];
        // A check nobody asked for changed nothing, so it says only why it couldn't look, and Try
        // again looks again. A file that couldn't be changed says nothing of a check.
        if (!update.asked)
          return {
            title: "Couldn't check for updates.",
            ...(update.reason !== "failed" && { line: why(on, On) }),
            ...(otherWays && { otherWays: on }),
            actions: retry ? [CHECK_AGAIN] : [],
          };
        const { detail, missing } = update;
        return {
          title: "Couldn't update the engine.",
          line: update.cutOff
            ? `The update on ${on} was cut off. Try again to finish it.`
            : detail
              ? DETAILS[detail](on, missing)
              : why(on, On),
          // Known for these two alone: nothing was switched yet.
          ...((detail === "no-room" || detail === "disk-full") && {
            still: `${On} still runs the version it had.`,
          }),
          ...(otherWays && { otherWays: on }),
          actions: retry ? [TRY_AGAIN] : [],
        };
      }
    }
  if (!behind) return null;
  const title = `Engine ${behind.version} is behind Clawtrate ${behind.app}`;
  // The check is out: nothing is offered until the engine answers it.
  if (update === undefined || unasked(update) || update.phase === "checking")
    return { title, actions: [] };
  if (unanswered)
    return { title, line: FAILURES[update.reason].why(on, On), otherWays: on, actions: [] };
  if (update.phase === "current")
    return {
      title: `The engine is on ${update.current}, the newest release.`,
      line: "A newer engine isn't out yet.",
      actions: [],
    };
  if (update.phase === "updated" && update.atNextStart)
    return {
      title: `${update.to} is installed. The engine starts on it the next time it restarts.`,
      actions: [],
    };
  const names = workingBots(state);
  return {
    title,
    line: names
      ? `${names.who} ${names.one ? "is working, so updating now stops it." : "are working, so updating now stops them."}`
      : `Updating restarts the engine on ${on} for about a minute.`,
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
