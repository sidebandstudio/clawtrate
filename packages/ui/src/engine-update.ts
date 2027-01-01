// The engine's own update from the app (`engineUpdate`, packages/engine-client/src/engine-update.ts)
// in the words the title bar's panel and Settings › Updates show: one card for each phase.

import {
  longRestartLine,
  notBackLine,
  type BotHome,
  type ClawtrateState,
  type EngineUpdateDetail,
  type EngineUpdateFailure,
  type EngineUpdateSsh,
  type EngineUpdateState,
  type UpdateRoom,
} from "@clawtrate/core";
import {
  ENGINE_REASONS,
  MAKE_ROOM,
  UPDATE_REASONS,
  UPDATE_THE_APP,
  updateBackSaid,
  updateBusy,
  updatedByApp,
  updateDiskFull,
  updateFileKept,
  updateInApp,
  updateNoRoom,
  updateTooOld,
  updateUnexpected,
  updateUnfinished,
  updateUnsupported,
  updateWaits,
} from "@clawtrate/engine/update-words";
import { runsComputer } from "./access.ts";
import { BACKGROUND_WORDS, onBackground } from "./background-engine.ts";
import { botsElsewhere, hereOf, machineName } from "./format.ts";

/** What the window says in place of its lost connection while the engine restarts on its update. */
export const ENGINE_RESTARTING = "Engine restarting…";
/** The same over a chat and on a computer's page, where that is another computer. */
export const restartingOn = (name: string) => `Restarting Clawtrate on ${name}…`;

/**
 * The name of the other computer the engine runs on, or null on this one. There every line of the
 * update says Clawtrate, by that name; here they name the engine.
 */
export const updatedElsewhere = (connection: ClawtrateState["connection"]): string | null =>
  botsElsewhere(connection) ? machineName(connection) : null;

/** The restart in the window's own lines: over a chat, and at the foot of the bots' list. */
export const restartingSaid = (connection: ClawtrateState["connection"]): string => {
  if (onBackground(connection)) return BACKGROUND_WORDS.restarting;
  const there = updatedElsewhere(connection);
  return there === null ? ENGINE_RESTARTING : restartingOn(there);
};

/** Of a computer that isn't connected: it restarts on its update, so nothing is to be pressed. */
export const restarts = ({ engineUpdate }: Pick<BotHome, "engineUpdate">): boolean =>
  engineUpdate?.phase === "restarting";

/** An update that went through, with the name of the computer it was on (`updatedElsewhere`). */
export type EngineResult = { to: string; there: string | null };
export const updatedSaid = ({ to, there }: EngineResult): string =>
  there === null ? `Engine updated to ${to}.` : `Clawtrate on ${there} updated to ${to}.`;

/** What a screen reader calls the panel and its card. */
export const updateName = (there: string | null): string =>
  there === null ? "Engine update" : "Clawtrate update";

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
  /**
   * `update` waits for the bots at work, `now` stops them, `ssh` goes over SSH and with `stops`,
   * where the card names the bots at work, stops them, `check` only looks for a newer engine, and
   * `dismiss` puts the state away.
   */
  actions: Array<{
    label: string;
    send: "update" | "now" | "ssh" | "check" | "dismiss";
    stops?: true;
    filled?: true;
  }>;
  busy?: true;
};

/**
 * Each reason's grey sentence, on another computer in the iPhone's words (`there`) where this one's
 * names the engine, and whether Try again can help.
 */
const FAILURES: Record<
  EngineUpdateFailure,
  {
    why: (on: string, On: string) => string;
    there?: (on: string, On: string) => string;
    retry: boolean;
  }
> = {
  "no-feed": { why: () => UPDATE_REASONS["no-feed"], retry: true },
  "bad-signature": { why: () => UPDATE_REASONS["bad-signature"], retry: true },
  "bad-feed": { why: () => UPDATE_REASONS["bad-feed"], retry: true },
  "no-file": {
    why: () => ENGINE_REASONS["no-file"],
    there: () => "There's no Clawtrate release for this kind of computer yet.",
    retry: false,
  },
  "not-newer": {
    why: () => ENGINE_REASONS["not-newer"],
    there: (on) => `The newest release is older than Clawtrate on ${on}.`,
    retry: false,
  },
  "bad-download": { why: () => UPDATE_REASONS["bad-download"], retry: true },
  "bad-package": { why: () => UPDATE_REASONS["bad-package"], retry: true },
  busy: { why: (on) => updateBusy(`on ${on}`), retry: true },
  root: {
    why: () => "The engine runs as an administrator account, so it can't update itself.",
    there: (on) =>
      `Clawtrate runs as an administrator account on ${on}, so it can't update itself.`,
    retry: false,
  },
  "not-supported": {
    why: (_, On) => `${On} can't update its engine from the app.`,
    there: (on) => updateUnsupported(`on ${on}`),
    retry: false,
  },
  "not-available": {
    why: () => "This engine is too old to update from here.",
    there: (on) => updateTooOld(`on ${on}`),
    retry: false,
  },
  "not-allowed": {
    why: () => "This device isn't allowed to update the engine.",
    there: (on) => `This device isn't allowed to update Clawtrate on ${on}.`,
    retry: false,
  },
  "not-connected": {
    why: () => "The engine isn't connected.",
    there: (_, On) => `${On} isn't connected.`,
    retry: true,
  },
  "not-running": {
    why: () => notBackLine("The engine"),
    there: (on) => notBackLine(`Clawtrate on ${on}`),
    retry: true,
  },
  "not-packaged": {
    why: () =>
      "This engine wasn't installed from a release, so update it the way it was installed.",
    there: (on) =>
      `Clawtrate on ${on} wasn't installed from a release, so update it the way it was installed.`,
    retry: false,
  },
  failed: {
    why: (on) => updateFileKept(`on ${on}`),
    there: (on) => `A file of Clawtrate's on ${on} couldn't be changed.`,
    retry: true,
  },
};

export const canRetryEngineCheck = (reason: EngineUpdateFailure): boolean => FAILURES[reason].retry;

const whyOf = (reason: EngineUpdateFailure, connection: ClawtrateState["connection"]): string => {
  const { why, there } = FAILURES[reason];
  const say = updatedElsewhere(connection) === null ? why : (there ?? why);
  return say(machineName(connection), machineName(connection, true));
};

/** The same for what a detail says in place of its reason. */
const DETAILS: Record<
  EngineUpdateDetail,
  (on: string, missing: number | undefined, room: UpdateRoom | undefined) => string
> = {
  "no-room": (on, missing, room) => updateNoRoom(`on ${on}`, missing, room),
  "disk-full": (on) => `${updateDiskFull(`on ${on}`)} ${MAKE_ROOM}`,
  unfinished: (on) => updateUnfinished(`on ${on}`),
  unexpected: (on) => updateUnexpected(on),
  "in-app": (on) => updateInApp(`on ${on}`),
};

/** Why the separate engine on this Mac kept its version, by its reason or detail; null: not known. */
export function engineWhy(reason: string, missing?: number, room?: UpdateRoom): string | null {
  if (Object.hasOwn(DETAILS, reason))
    return DETAILS[reason as EngineUpdateDetail]("this Mac", missing, room);
  if (Object.hasOwn(FAILURES, reason))
    return FAILURES[reason as EngineUpdateFailure].why("this Mac", "This Mac");
  return null;
}

/**
 * Whether the card has something to press, to wait for, or to say of an update that was asked. A place
 * that says itself why the engine has to be updated shows no other one.
 */
export const updateOffered = (card: EngineCard, update: EngineUpdateState | undefined): boolean =>
  card.actions.length > 0 ||
  card.busy === true ||
  update?.phase === "updated" ||
  (update?.phase === "failed" && (update.asked === true || update.ssh !== undefined));

/**
 * Whether such a place leads to Settings › Updates instead: the app itself has to be updated first,
 * or that page has another way. Not while the engine is still asked, and never for a person who may
 * not update it.
 */
export function updateElsewhere(
  behind: Behind | null | undefined,
  state: Parameters<typeof engineCard>[1],
): boolean {
  if (!runsComputer(state.connection) || engineCheckDue(behind, state)) return false;
  const card = engineCard(behind, state);
  return (
    state.engineUpdate?.phase !== "checking" && !(card && updateOffered(card, state.engineUpdate))
  );
}

/** Trying again goes the way the update went. `stops`: the card names the bots that stops. */
const tryAgain = (update: { ssh?: EngineUpdateSsh }, stops: boolean): EngineCard["actions"][0] => ({
  ...{ label: "Try again", send: update.ssh ? "ssh" : "update", filled: true },
  ...(update.ssh && stops && { stops }),
});

/**
 * After a check of the engine that the Clawtrate app there runs: it has no update of its own to
 * check for, so what updates it is said, and not that the check failed.
 */
export const appUpdatesIt = (connection: ClawtrateState["connection"]): string =>
  updatedByApp(` on ${machineName(connection)}`);

/**
 * A check that failed: nobody asked for an update, and nothing was changed. What ended it is said
 * only where its reason is one of a check's own: the rest speak of a file or an update.
 */
const checkFailed = (
  { reason, detail }: Extract<EngineUpdateState, { phase: "failed" }>,
  connection: ClawtrateState["connection"],
): EngineCard => {
  if (detail === "in-app")
    return { title: appUpdatesIt(connection), line: UPDATE_THE_APP, actions: [] };
  const on = machineName(connection);
  const there = updatedElsewhere(connection);
  const line =
    detail === "disk-full" || detail === "unfinished"
      ? DETAILS[detail](on, undefined, undefined)
      : reason === "failed"
        ? undefined
        : reason === "not-available" && there
          ? `Clawtrate on ${there} can't check for updates from here.`
          : whyOf(reason, connection);
  return {
    title: there ? `Couldn't check for updates on ${there}.` : "Couldn't check for updates.",
    ...(line !== undefined && { line }),
    actions: canRetryEngineCheck(reason)
      ? [{ label: "Try again", send: "check", filled: true }]
      : [],
  };
};

/** What of an update over SSH went otherwise than its reason says. */
const SSH_FAILURES: Partial<Record<EngineUpdateSsh, (on: string) => string>> = {
  "sign-in": (on) => `Clawtrate couldn't sign in to ${on} over SSH.`,
  "no-answer": (on) => `Clawtrate couldn't get an answer from ${on}.`,
};

/** The computer in use, by its home, when it was added over SSH: its engine can be updated that way. */
export const sshHome = ({ machine }: ClawtrateState["connection"]): string | undefined =>
  machine?.list?.find((each) => each.current && !each.revoked)?.id;

/**
 * A check the engine gave no answer: it has no such call (switched off, or from before it), this
 * device may not use it, or the connection went. Do not retry an unsupported call.
 */
const NO_ANSWER: readonly EngineUpdateFailure[] = ["not-available", "not-allowed", "not-connected"];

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
 * queued or waiting on the person. "Pip", "Pip and Otto", "Pip, Otto and 2 more". With
 * `statuses`, only those with a task in one of them.
 */
export function workingBots(
  state: Pick<ClawtrateState, "bots" | "tasksByBot">,
  statuses: readonly string[] = ["running", "queued", "waiting"],
): { who: string; one: boolean } | null {
  const names = state.bots
    .filter((bot) =>
      state.tasksByBot[bot.id]?.some(
        ({ status, teamHeld }) => !teamHeld && statuses.includes(status),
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
 * An engine behind the app, the result of a check, or an update under way.
 * A person who may not update it sees no card.
 */
export function engineCard(
  behind: Behind | null | undefined,
  state: Pick<ClawtrateState, "engineUpdate" | "connection" | "bots" | "tasksByBot">,
): EngineCard | null {
  if (!runsComputer(state.connection)) return null;
  const update = state.engineUpdate;
  const on = machineName(state.connection);
  const On = machineName(state.connection, true);
  /** What a title names: Clawtrate on another computer, the engine on this one. */
  const it = updatedElsewhere(state.connection) === null ? null : `Clawtrate on ${on}`;
  const unanswered =
    update?.phase === "failed" && update.asked !== true && NO_ANSWER.includes(update.reason);
  // It can't update when the app asks it, and SSH gets in there.
  const overSsh =
    update?.phase === "failed" &&
    !update.ssh &&
    (update.reason === "not-available" || update.reason === "not-supported") &&
    sshHome(state.connection) !== undefined;
  // Not said of an engine that isn't there after its update: that a bot works, or that it runs.
  const gone =
    update?.phase === "failed" && !!update.ssh && state.connection.status !== "connected";
  const names = gone ? null : workingBots(state);
  const stops =
    names &&
    `${names.who} ${names.one ? "is working, so updating now stops it." : "are working, so updating now stops them."}`;
  if (!unanswered && !overSsh)
    switch (update?.phase) {
      case "waiting":
        return {
          title: names
            ? `${it ?? "The engine"} updates once ${names.who} ${names.one ? "finishes" : "finish"}.`
            : `${it ?? "The engine"} updates once the bots finish.`,
          actions: [
            { label: "Update now", send: "now" },
            { label: "Cancel", send: "dismiss" },
          ],
        };
      case "updating":
        return {
          title: `Updating ${it ?? `the engine on ${on}`}…`,
          line: update.waitsForBots
            ? updateWaits(state.connection.status === "connected")
            : "Downloading and checking the new version.",
          ...(update.stopsBots && {
            still: it
              ? `Bots that start working now are stopped when Clawtrate restarts on ${on}.`
              : "Bots that start working now are stopped when the engine restarts.",
          }),
          // Not while the connection is lost: Update now couldn't reach the engine.
          actions:
            update.waitsForBots && state.connection.status === "connected"
              ? [{ label: "Update now", send: "now" }]
              : [],
          busy: true,
        };
      case "restarting":
        return {
          title: it ? restartingOn(on) : "Restarting the engine…",
          ...(update.long && { line: longRestartLine() }),
          actions: [],
          busy: true,
        };
      case "rolled-back":
        return {
          title: it
            ? `The new version didn't start, so ${on} went back to ${update.version}.`
            : updateBackSaid(on, update.version),
          ...(update.ssh && stops && { still: stops }),
          actions: [tryAgain(update, names !== null)],
        };
      case "failed": {
        const { retry } = FAILURES[update.reason];
        const { detail, missing, room, ssh } = update;
        if (update.asked !== true && !ssh) return checkFailed(update, state.connection);
        if (ssh === "other")
          return {
            title: `A different Clawtrate answers on ${on} now, so ${hereOf(state.connection)} didn't update it.`,
            actions: [],
          };
        if (ssh === "down")
          return {
            title: `Clawtrate on ${on} didn't start again after the update.`,
            line: "Its bots and chats are still there. Clawtrate keeps looking for it.",
            // An old engine has no word for a full disk: it only doesn't start.
            still: "If its disk is full, make some room first.",
            actions: [tryAgain(update, false)],
          };
        // It may still be updating there: nothing is offered over it.
        if (ssh && update.reason === "not-running" && !detail)
          return {
            title: `Clawtrate on ${on} isn't answering yet.`,
            line: `Clawtrate keeps looking for it. Check that ${on} is on and online.`,
            actions: [],
          };
        // One that runs there now is why no engine answers: not a failure of this one.
        if (gone && update.reason === "busy")
          return {
            title: `Clawtrate on ${on} isn't answering yet.`,
            line: "An install or update is still running there.",
            actions: [tryAgain(update, false)],
          };
        return {
          title: `Couldn't update ${it ?? "the engine"}.`,
          line: update.cutOff
            ? `The update on ${on} was cut off. Try again to finish it.`
            : detail
              ? DETAILS[detail](on, missing, room)
              : ssh && update.reason === "failed"
                ? updateUnexpected(on)
                : ((ssh && SSH_FAILURES[ssh]?.(on)) ?? whyOf(update.reason, state.connection)),
          // Known for these two alone: nothing was switched yet.
          ...((detail === "no-room" || detail === "disk-full") &&
            !gone && {
              still: `${On} still runs the version it had.`,
            }),
          ...(ssh && retry && stops && { still: stops }),
          actions: retry ? [tryAgain(update, names !== null)] : [],
        };
      }
    }
  let title: string;
  if (behind) {
    title = it
      ? `Clawtrate ${behind.version} on ${on} is older than this app (${behind.app})`
      : `Engine ${behind.version} is behind Clawtrate ${behind.app}`;
  } else {
    // A check on the computer's page can find a release newer than the app too.
    const { connection } = state;
    if (
      !connection.engine ||
      connection.bundledEngine ||
      connection.status !== "connected" ||
      connection.saved ||
      !connection.canManage ||
      !connection.serverVersion
    )
      return null;
    if (
      update?.phase === "failed" &&
      !update.asked &&
      !update.ssh &&
      !canRetryEngineCheck(update.reason)
    )
      return checkFailed(update, connection);
    if (
      update?.phase !== "available" ||
      update.current !== connection.serverVersion ||
      !update.newest ||
      update.newest === update.current
    )
      return null;
    title = `Engine ${update.newest} is available`;
  }
  // The check is out: nothing is offered until the engine answers it.
  if (update === undefined || unasked(update) || update.phase === "checking")
    return { title, actions: [] };
  if (unanswered && !overSsh)
    return { title, line: whyOf(update.reason, state.connection), actions: [] };
  if (update.phase === "current")
    return {
      title: `${it ?? "The engine"} is on ${update.current}, the newest release.`,
      line: `A newer ${it ? "one" : "engine"} isn't out yet.`,
      actions: [],
    };
  if (update.phase === "updated" && update.atNextStart)
    return {
      title: `${update.to} is installed. ${it ?? "The engine"} starts on it the next time it restarts.`,
      actions: [],
    };
  const line =
    stops ??
    `Updating restarts ${it ?? `the engine on ${on}`}. This usually takes about a minute. With a long chat history it can take longer.`;
  const press = it ? `Update ${it}` : "Update engine";
  if (overSsh)
    return {
      ...{ title, line },
      // Waiting for them isn't offered: before 0.2.193 an engine can't.
      actions: [
        names
          ? { label: "Update now", send: "ssh", stops: true, filled: true }
          : { label: press, send: "ssh", filled: true },
      ],
    };
  return {
    title:
      it && update.phase === "available"
        ? `Clawtrate ${update.newest} is available for ${on}`
        : title,
    line,
    actions: names
      ? [
          {
            label: names.one ? "Update when it finishes" : "Update when they finish",
            send: "update",
            filled: true,
          },
          { label: "Update now", send: "now" },
        ]
      : [{ label: press, send: "update", filled: true }],
  };
}
