// This Mac's background engine, as the desktop app on a Mac draws it (#4124): its words, and which
// of them show for what the host told the window (`connection.backgroundEngine`). The screens are
// in `BackgroundEngine.tsx`; the host answers each press (`backgroundEngine*` commands).

import {
  connectionEnded,
  type BackgroundEngine,
  type BotHome,
  type ClawtrateState,
  type ConnectionState,
} from "@clawtrate/core";
import { ENGINE_AGENT_NAMES } from "./bots/words.ts";
import { JOIN_WORDS, waitingJoin } from "./join-words.ts";

/** The engine's program as an install keeps it: the full path, which every Mac finds. */
export const ENGINE_PROGRAM = "~/.local/bin/clawtrate-engine";

export const BACKGROUND_WORDS = {
  loading: "Loading your bots",
  starting: "They're starting on this Mac.",
  noAnswer: "Your bots on this Mac aren't responding",
  noAnswerLine: "Clawtrate keeps trying. If this goes on, restart this Mac.",
  /** Beside the app's own bots, where only a start or a press looks again. */
  noAnswerBeside: "If this goes on, restart this Mac.",
  stopped: "Your bots on this Mac aren't running",
  stoppedBoth: "To start them, restart this Mac. Or run this in Terminal:",
  stoppedLauncher: "To start them, run this in Terminal:",
  stoppedService: "To start them, restart this Mac.",
  start: `${ENGINE_PROGRAM} service install`,
  held: "Your bots on this Mac couldn't finish updating",
  heldLine: "To see why and how to go back, run this in Terminal:",
  status: `${ENGINE_PROGRAM} status`,
  tooOld: "Your bots on this Mac need an update",
  tooOldLine: (version: string | undefined) =>
    `${version === undefined ? "" : `They run version ${version}. `}To update, run this in Terminal:`,
  update: `${ENGINE_PROGRAM} update`,
  tooNew: "Clawtrate needs an update",
  tooNewLine: (version: string, app: string) =>
    `Your bots on this Mac run version ${version}. This app is ${app}.`,
  gone: "Your bots on this Mac can't be found",
  goneLine: "The folder they were in was removed or replaced.",
  tryNow: "Try now",
  tryAgain: "Try again",
  checkUpdates: "Check for updates",
  without: "Open without them",
  offer: "Clawtrate also runs in the background on this Mac",
  /** Removed there, or 30 days without use. */
  removedThere: "This app's connection to it has ended, so you can't see its bots here.",
  removedHere: "You removed it from this app.",
  openedWithout: "You opened Clawtrate without it.",
  lastFailed: "The last connection didn't work.",
  letIn:
    "You're let in. When you're done here, press Connect. Clawtrate then restarts and shows those bots.",
  /** The same where the app's own engine holds something, so Connect only lists them. */
  letInBeside:
    "You're let in. When you're done here, press Connect. Those bots are then listed beside yours.",
  /** Listed since, by the yes that came or by that Connect: on the card it came to. */
  nowBeside: "You're let in. Those bots are now beside yours.",
  sharingOff:
    "Sharing is off there. Connecting turns it on, so phones and other apps can connect with a setup code.",
  turnOnSharing: "Turn on sharing and connect",
  noKeychain: "This Mac's keychain isn't available, so the connection can't be saved.",
  connect: "Connect",
  /** Under a plain Connect, with no reason to tell. */
  connectLine: "Connect to see its bots here.",
  connectAgain: "Connect again",
  failed: "Couldn't connect. Press Try again.",
  /** Open without them, failed. */
  withoutFailed: "That didn't work. Try again.",
  /** Connect, while something here isn't done that a restart would end or lose. */
  working:
    "Something here isn't finished, or hasn't been sent. Finish it or close it, then press Connect.",
  /** The same for a message on its way and nothing else: there is only waiting to do. */
  sending: "Your message is still on its way. Wait until it's sent, then press Connect.",
  /** The same where the app knows what it is (`unfinishedWords`). */
  unfinished: (what: string) =>
    `${what} isn't finished. Finish it or close it, then press Connect.`,
  addingComputer: "Adding another computer",
  bringingBots: "Bringing your bots over",
  signingIn: (agent: string) => `Signing in to ${agent}`,
  /** Nothing to finish or close there: it ends by itself. */
  installing: (agent: string) =>
    `Installing ${agent} isn't finished. Wait until it's done, then press Connect.`,
  /** The rail's foot, once nothing starts or connects there. */
  notRunning: "Not running",
  notConnected: "Not connected",
  /** What only an engine's owner may do, on bots nobody holds that for (section 4). */
  googleNotYet: "Bots that run in the background can't use Google accounts yet.",
  folderNotYet:
    "Its folder has moved or changed, and bots that run in the background can't confirm it yet. Choose another subscription for the bots on it.",
  sharingOffLine:
    "To remove every phone and app at once, including this one, run this in Terminal:",
  /** Under it, as this app is a device there too. */
  sharingOffBack:
    "This also disconnects this app. To connect it again, you then need the administrator's command on this Mac.",
  sharingOffCommand: `${ENGINE_PROGRAM} sharing off`,
  noWayIn: "Phones can't reach this Mac yet. To let them in, run this in Terminal:",
  tunnelOn: `${ENGINE_PROGRAM} tunnel on`,
  lanOn: `${ENGINE_PROGRAM} lan on`,
} as const;

const W = BACKGROUND_WORDS;

/** What a button does: look again, connect, open Settings › Updates, or open without them. */
export type BackgroundPress =
  | { send: "look" }
  | { send: "connect"; sharing: boolean }
  | { send: "updates" }
  | { send: "without" };

export type BackgroundButton = BackgroundPress & { label: string };

/**
 * One state or offer, as a screen draws it: `kind` "state" for an engine whose bots can't be shown
 * (section 1), "offer" for one that is open and waits on the person to connect (section 2). `main`
 * is the filled button; `without`, the grey Open without them under or beside it.
 */
export type BackgroundRow = {
  kind: "state" | "offer";
  /** Still: nothing moves on a state that waits on the person. */
  moving: boolean;
  title: string;
  line: string | null;
  command: string | null;
  main: BackgroundButton | null;
  without: boolean;
};

const LOOK_NOW: BackgroundButton = { send: "look", label: W.tryNow };
const LOOK_AGAIN: BackgroundButton = { send: "look", label: W.tryAgain };

/** The words of a state other than open. `on`: the app shows these bots, and may open without them. */
function stateRow(engine: BackgroundEngine, on: boolean, app: string): BackgroundRow {
  const row = (
    title: string,
    line: string | null,
    command: string | null,
    main: BackgroundButton | null,
  ): BackgroundRow => ({ kind: "state", moving: false, title, line, command, main, without: on });
  switch (engine.state) {
    case "no-answer":
      return row(W.noAnswer, on ? W.noAnswerLine : W.noAnswerBeside, null, LOOK_NOW);
    case "stopped": {
      const { service = false, launcher = false } = engine;
      const line = launcher
        ? service
          ? W.stoppedBoth
          : W.stoppedLauncher
        : service
          ? W.stoppedService
          : null;
      return row(W.stopped, line, launcher ? W.start : null, LOOK_AGAIN);
    }
    case "held":
      return row(W.held, W.heldLine, W.status, LOOK_AGAIN);
    case "too-old":
      return row(W.tooOld, W.tooOldLine(engine.version), W.update, LOOK_AGAIN);
    case "too-new":
      return row(
        W.tooNew,
        engine.version === undefined ? null : W.tooNewLine(engine.version, app),
        null,
        { send: "updates", label: W.checkUpdates },
      );
    case "gone":
      // Open without them is its one button, filled.
      return {
        ...row(W.gone, W.goneLine, null, on ? { send: "without", label: W.without } : null),
        without: false,
      };
    default:
      return { ...row(W.loading, W.starting, null, null), moving: true, without: false };
  }
}

/** The offers Connect again is pressed on; sharing that is off wins over each. */
const CONNECTS: Partial<Record<NonNullable<BackgroundEngine["offer"]>, string>> = {
  "device-removed": W.removedThere,
  "computer-removed": W.removedHere,
  "opened-without": W.openedWithout,
  unfinished: W.lastFailed,
  "session-unreadable": W.lastFailed,
};

/** What holds back a Connect that would restart Clawtrate, named when the state says it. */
export function unfinishedWords({
  connection,
  botHomes,
  engineImport,
  engineAgents,
}: Pick<ClawtrateState, "connection" | "botHomes" | "engineImport" | "engineAgents">): string {
  const setup = connection.machine?.setup;
  if (setup && !setup.removal) return W.unfinished(W.addingComputer);
  // Of another computer in use, the state says nothing of the app's own engine.
  if (botHomes?.some((home) => home.current && home.kind !== "here")) return W.working;
  if (engineImport !== undefined) return W.unfinished(W.bringingBots);
  const agent = engineAgents?.find((each) => each.signingIn || each.installing);
  if (agent === undefined) return W.working;
  const name = ENGINE_AGENT_NAMES[agent.agent] ?? agent.agent;
  return agent.signingIn ? W.unfinished(W.signingIn(name)) : W.installing(name);
}

function offerRow(engine: BackgroundEngine): BackgroundRow {
  const row = (line: string | null, main: BackgroundButton): BackgroundRow => ({
    kind: "offer",
    moving: false,
    title: W.offer,
    line,
    command: null,
    main,
    without: engine.app === "on",
  });
  const { offer } = engine;
  if (offer === "no-secure-storage") return row(W.noKeychain, LOOK_AGAIN);
  // No offer: connected by a look, which joins it as a start would. The host takes Connect only
  // for an offer.
  if (offer === undefined) return row(W.connectLine, { send: "look", label: W.connect });
  // On again since, as once a code is made there, it isn't said to be off.
  if (engine.sharing === false || (offer === "sharing-off" && engine.sharing === undefined))
    return row(W.sharingOff, { send: "connect", sharing: true, label: W.turnOnSharing });
  const connect: BackgroundButton = { send: "connect", sharing: false, label: W.connect };
  if (offer === "sharing-off") return row(W.connectLine, connect);
  if (offer === "let-in") return row(engine.lists ? W.letInBeside : W.letIn, connect);
  const again: BackgroundButton = { send: "connect", sharing: false, label: W.connectAgain };
  const ended = engine.join?.ended;
  if (ended === "nobody") return { ...row(null, again), ...JOIN_WORDS.nobody.here };
  return row(ended === undefined ? (CONNECTS[offer] ?? null) : JOIN_WORDS.ended[ended], again);
}

/**
 * What shows of the background engine, or null for nothing. `read`: the bots of the engine the app
 * is on have answered. `listed`: the window lists other computers, one of which may be this engine.
 * `app`: this app's version. With the app on it, every state not open is the cover's, and so is an
 * offer, and its bots loading; beside the app's own engine, a state not open shows only with an
 * offer or with nothing listed, and an open one with no offer only while nothing is listed.
 */
export function backgroundRow(
  engine: BackgroundEngine | undefined,
  { read, listed, app }: { read: boolean; listed: boolean; app: string },
): BackgroundRow | null {
  if (engine === undefined) return null;
  // Drawn as `JoinWaiting` with Cancel, wherever the card is.
  if (waitingJoin(engine.join) !== undefined)
    return {
      kind: "offer",
      moving: false,
      title: JOIN_WORDS.waiting,
      line: null,
      command: null,
      main: null,
      without: false,
    };
  const on = engine.app === "on";
  if (engine.state !== "open")
    return on || engine.offer !== undefined || !listed ? stateRow(engine, on, app) : null;
  if (engine.offer !== undefined) return offerRow(engine);
  if (on) return read ? null : stateRow({ ...engine, state: "starting" }, on, app);
  return listed ? null : offerRow(engine);
}

/**
 * The card once a yes, or Connect after one, listed these bots beside the app's own: what it says
 * where it still is. It has nothing left to press.
 */
export const BESIDE_ROW: BackgroundRow = {
  kind: "offer",
  moving: false,
  title: W.offer,
  line: W.nowBeside,
  command: null,
  main: null,
  without: false,
};

/**
 * Whether this Mac's background bots are on screen in this window, given whether they `were`. They
 * are once the window has them from a live connection (`live`), an engine with no bots included, or
 * has drawn them with no cover over them (a view kept of them). From then on they stay, whatever
 * the engine does, until the engine ends the connection or the host holds none of them (`held`).
 */
export const botsOnScreen = (
  were: boolean,
  now: { ended: boolean; held: boolean; live: boolean; covered: boolean },
): boolean => !now.ended && now.held && (were || now.live || !now.covered);

/** What a screen shows on this Mac's background bots for what the app can't do there (#4124). */
export type NotYet = {
  /** Connections: its bots can't use Google accounts. */
  google: boolean;
  /** A subscription's moved folder can't be confirmed. */
  folder: boolean;
  /** The command that turns sharing off, and the one that lets a phone in while none can. */
  sharingOff: string | null;
  letIn: string | null;
};

/** Whether the bots in use are this Mac's background engine's, alone or beside the app's own. */
export const backgroundShown = (
  { backgroundEngine: engine, otherComputer }: ConnectionState,
  homes?: readonly BotHome[],
): boolean =>
  engine !== undefined &&
  ((engine.app === "on" && !otherComputer?.current) ||
    homes?.some((home) => home.current && home.thisMac) === true);

const NOTHING: NotYet = { google: false, folder: false, sharingOff: null, letIn: null };

/**
 * Each follows what that engine says of itself or of this device, never a version, so it goes once
 * the engine can. Nothing on any other engine, and nothing not known yet: today's words stand then.
 * A command needs the program's link, and names no folder: the app joins only the default one.
 */
export function notYetOf(connection: ConnectionState, homes?: readonly BotHome[]): NotYet {
  const { backgroundEngine: engine, scopes, lan, tunnel } = connection;
  // Before its welcome, an engine has said no scopes.
  if (engine === undefined || !backgroundShown(connection, homes) || scopes.length === 0)
    return NOTHING;
  if (scopes.includes("owner")) return NOTHING;
  const terminal = engine.state === "open" && engine.launcher === true;
  const shut = tunnel?.on === false && lan?.listening !== true;
  // Wi-Fi that is on and doesn't listen isn't turned on by the command.
  const way = tunnel?.available ? W.tunnelOn : lan?.on === false ? W.lanOn : null;
  return {
    google: connection.googleAccounts === false,
    folder: true,
    sharingOff: terminal ? W.sharingOffCommand : null,
    letIn: terminal && connection.phoneCodes === true && shut ? way : null,
  };
}

/**
 * What the rail's foot says while the app is on this Mac's background bots and nothing starts or
 * connects there; null while something does, and once connected: the foot has its own words then.
 */
export function backgroundFoot(connection: ConnectionState): string | null {
  const { backgroundEngine: engine, status, otherComputer } = connection;
  if (engine?.app !== "on" || status === "connected" || otherComputer?.current) return null;
  if (engine.state === "stopped") return W.notRunning;
  if (engine.state === "starting" || engine.state === "no-answer") return null;
  return engine.state !== "open" || engine.offer !== undefined || connectionEnded(connection)
    ? W.notConnected
    : null;
}

/** Whether a row is the one an open engine with no offer shows: a join is done, or one is offered. */
export const isBareOffer = (row: BackgroundRow | null) =>
  row?.kind === "offer" && row.line === W.connectLine;

/** The app is on this Mac's background engine, and no other computer's bots are shown. */
export const onBackground = ({ backgroundEngine: engine, otherComputer }: ConnectionState) =>
  engine?.app === "on" && !otherComputer?.current;
/** Whether this computer's own bots run inside the app, so that they stop with it. */
export const botsInApp = ({ backgroundEngine }: ConnectionState) => backgroundEngine?.app !== "on";
/**
 * Why nothing ran at a routine's time, after the computer's name. An engine inside this app can't
 * tell the computer's sleep from the app being closed.
 */
export const awayWords = (connection: ConnectionState): string =>
  connection.scopes.includes("owner") && botsInApp(connection)
    ? "was asleep or Clawtrate was closed"
    : "was away";
/** Its bots are shown and it stopped: only a look helps, at once, as often as one is asked for. */
export const backgroundStopped = (connection: ConnectionState) =>
  onBackground(connection) &&
  connection.status !== "connected" &&
  connection.backgroundEngine?.state === "stopped";
