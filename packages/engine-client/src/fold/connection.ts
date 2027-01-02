// The connection's part of the state: what the engine said when it let this client in, or why it
// did not.
import {
  GOOGLE_GROUPS,
  type ConnectionError,
  type ConnectionState,
  type GoogleOffer,
  type SendLimits,
} from "@clawtrate/core";
import {
  DEVICE_NAME_MAX_CHARS,
  ENGINE_PROTOCOL,
  MAX_MESSAGE_FILES,
  MAX_SENT_FILE_BYTES,
  type RefusedReason,
  type ServerFrame,
} from "@clawtrate/engine/wire";

/**
 * The engine's welcome. `briefRoutines`: a brief routine's `checkin.create` takes the `taskId` its
 * runs go to, its `deliver.phone` is honoured, and a brief may have no routine behind it; an engine
 * without all three says nothing.
 */
export type Welcome = Extract<ServerFrame, { t: "welcome" }>;

/**
 * What one message may carry on the engine: any file up to its ceiling, a picture included, and
 * no bound on the whole, since files go up a piece at a time. One object, so a fold never makes
 * another. A host gives it to its client (`fileLimits`) with its store's `ENGINE_ATTACHMENTS`.
 */
export const ENGINE_SEND_LIMITS: SendLimits = {
  imageBytes: MAX_SENT_FILE_BYTES,
  fileBytes: MAX_SENT_FILE_BYTES,
  payloadBytes: Number.MAX_SAFE_INTEGER,
  files: MAX_MESSAGE_FILES,
};

/**
 * The computer the engine's bots run on, as the app says it. The engine's owner is on that
 * computer: "this Mac" or "this PC". A paired app, or an owner's that is `away` on another device
 * (`EngineClientOptions.here` false), is on another, said by its name, which `shown` may shorten.
 */
export function computerOf(
  frame: Pick<Welcome, "scopes" | "computer">,
  shown: (name: string) => string = (name) => name,
  away = false,
): string {
  const { computer } = frame;
  if (computer === undefined) return "this computer";
  // A name of nothing would read "Not on ".
  if (away || !frame.scopes.includes("owner"))
    return shown(computer.host.trim()) || "this computer";
  if (computer.os.startsWith("macOS")) return "this Mac";
  if (computer.os.startsWith("Windows")) return "this PC";
  return "this computer";
}

/**
 * What the engine offers its owner on this computer for Google, as the welcome says it: only to
 * the owner, and only the groups this app knows. Undefined for anyone else and from an engine
 * before it.
 */
function googleOf(frame: Welcome): GoogleOffer | undefined {
  const offer = frame.google;
  if (offer === undefined || !frame.scopes.includes("owner")) return undefined;
  const groups: unknown = offer.groups;
  return {
    groups: GOOGLE_GROUPS.filter((group) => Array.isArray(groups) && groups.includes(group)),
    disconnect: offer.disconnect === true,
  };
}

export function welcomed(
  connection: ConnectionState,
  frame: Welcome,
  now: number,
  sendLimits: SendLimits | null = null,
  shown?: (name: string) => string,
  away = false,
): ConnectionState {
  const operate = frame.scopes.includes("operate");
  // Said again by each welcome: one that says nothing of it leaves none from before.
  const { google: _before, askFirst: _asked, wordsRemoved: _removed, ...held } = connection;
  const google = googleOf(frame);
  return {
    ...held,
    status: "connected",
    gatewayId: frame.engineId,
    engineStartId: frame.startId,
    serverVersion: frame.version,
    protocol: frame.protocol,
    scopes: [...frame.scopes],
    canOperate: operate,
    replyQuotes: frame.replyQuotes === true,
    quoteTags: frame.quoteTags === true,
    signInAttempts: frame.signInAttempts === true,
    pushKinds: frame.pushKinds === true,
    pushOffUntil: frame.pushOffUntil === true,
    pushBotCode: frame.pushBotCode === true,
    pushWidgets: frame.pushWidgets === true,
    pushActivities: frame.pushActivities === true,
    apps: frame.apps === true,
    appsStay: frame.appsStay === true,
    putsBack: frame.putsBack === true,
    widgets: frame.widgets === true,
    pageEdits: frame.pageEdits === true,
    botTeams: frame.botTeams !== undefined,
    botTeamProposals: frame.botTeams?.proposals === true,
    botTeamOpen: frame.botTeams?.open === true,
    botTeamPause: frame.botTeams?.pause === true,
    routineRestore: frame.routineRestore === true,
    sendsAtReset: frame.sendsAtReset === true,
    sendsRunAgain: frame.sendsRunAgain === true,
    routineGuards: frame.routineGuards === true,
    routineFiles: frame.routineFiles === true,
    teamRoutines: frame.teamRoutines === true,
    routineSkip: frame.routineSkip === true,
    checksBots: frame.checksBots === true,
    macComputer: frame.macComputer === true && frame.scopes.includes("manage"),
    macAccessOnly: frame.macAccessOnly === true && frame.scopes.includes("manage"),
    macTaskAccess: frame.macTaskAccess === true && frame.scopes.includes("manage"),
    virtualScreen: frame.virtualScreen === true && frame.scopes.includes("manage"),
    googleAccounts: frame.connections === true,
    phoneCodes: frame.phoneCodes === true,
    calls: frame.calls === true,
    briefs: frame.briefs === true,
    briefRoutines: frame.briefRoutines === true,
    proposalReceipts: frame.proposalReceipts === true,
    ...(google && { google }),
    unknownAccounts: frame.unknownAccounts === true,
    pageRevisions: frame.pageRevisions === true,
    ...(frame.wordsRemoved !== undefined && { wordsRemoved: frame.wordsRemoved }),
    botEdits: frame.botEdits === true,
    importFileTarget: frame.importFileTarget === true,
    givenNames: frame.givenNames === true,
    ...(frame.askFirst && {
      askFirst: {
        tools: [...frame.askFirst.tools],
        on: Object.fromEntries(
          Object.entries(frame.askFirst.on).map(([agent, kinds]) => [agent, [...kinds]]),
        ),
      },
    }),
    queueSends: frame.queueSends === true,
    sendsAsRun: frame.sendsAsRun === true,
    copySource: frame.copySource === true,
    retryTargets: frame.retryTargets === true,
    skillSamples: frame.skillSamples === true,
    waitsAsSent: frame.waitsAsSent === true,
    branchTask: operate && frame.branchTask === true,
    handTo: operate && frame.handTo !== undefined,
    library: frame.library === true,
    libraryOwn: frame.libraryOwn === true,
    canAnswer: operate,
    canApprove: operate,
    // On the same engine it only reads until the shell says otherwise, so nothing shows in between.
    canManage:
      frame.scopes.includes("manage") &&
      !(connection.onlyReads === true && connection.gatewayId === frame.engineId),
    error: null,
    retryAt: null,
    connectedAt: now,
    hello: connection.hello + 1,
    paired: true,
    engine: true,
    sendLimits,
    computer: computerOf(frame, shown, away),
    // In full: it is compared and kept. The screens say the address when the engine gives no name.
    gatewayName: frame.computer?.host.trim() || null,
  };
}

/** The code of the error for a device whose session was revoked or expired. */
export const DEVICE_SESSION_ENDED = "DEVICE_SESSION_ENDED";
/** The code of the error for a pairing code the engine did not take: wrong, used or expired. */
export const PAIR_CODE_REFUSED = "PAIR_CODE_REFUSED";
/** The code of the error for a device name the engine would not take: nothing is dialled. */
export const DEVICE_NAME_INVALID = "DEVICE_NAME_INVALID";

export const DEVICE_NAME_ERROR: ConnectionError = {
  code: DEVICE_NAME_INVALID,
  message: `This device's name can't be used. Give it one line of at most ${DEVICE_NAME_MAX_CHARS} characters.`,
  hint: null,
};

/**
 * A refusal is not retried: the person has to act. `as` says who the client spoke for: a device
 * pairing with a code, whose code was not taken, or a device with a session, whose credential is
 * refused only once the session has ended; either is paired again. A device whose person was
 * removed (`removed`) isn't: only a new invite lets them back in.
 */
export function refusal(
  reason: RefusedReason,
  as: "owner" | "pairing" | "device" = "owner",
  removed = false,
): ConnectionError {
  if (as === "pairing" && reason === "credential") {
    return {
      code: PAIR_CODE_REFUSED,
      message: "The engine didn't take this code: it is wrong, used or expired. Ask for a new one.",
      hint: null,
    };
  }
  if (reason === "revoked" && removed) {
    return {
      code: DEVICE_SESSION_ENDED,
      message: "You no longer have access here. An Owner removed you.",
      hint: null,
      removed,
    };
  }
  if (reason === "revoked" || (as === "device" && reason === "credential")) {
    return {
      code: DEVICE_SESSION_ENDED,
      message: "This device is no longer let in to the engine. Pair it again.",
      hint: null,
    };
  }
  switch (reason) {
    case "protocol":
      return {
        code: "PROTOCOL_MISMATCH",
        message: `This engine does not speak protocol ${ENGINE_PROTOCOL}, the one this version of Clawtrate speaks.`,
        hint: null,
        protocol: { gateway: null, client: ENGINE_PROTOCOL },
      };
    case "credential":
      return {
        code: "AUTH_TOKEN_MISMATCH",
        message: "The engine did not take this app's key.",
        hint: null,
      };
    case "malformed":
      return {
        code: "MALFORMED",
        message: "The engine could not read what this app sent.",
        hint: null,
      };
  }
}
