// This Mac's background engine, as the desktop app on a Mac draws it (#4124): its words, and which
// of them show for what the host told the window (`connection.backgroundEngine`). The screens are
// in `BackgroundEngine.tsx`; the host answers each press (`backgroundEngine*` commands).

import { connectionEnded, type BackgroundEngine, type ConnectionState } from "@clawtrate/core";

/** The engine's program as an install keeps it: the full path, which every Mac finds. */
export const ENGINE_PROGRAM = "~/.local/bin/clawtrate-engine";

export const BACKGROUND_WORDS = {
  loading: "Loading your bots",
  starting: "They're starting on this Mac.",
  noAnswer: "Your bots on this Mac aren't responding",
  noAnswerLine: "Clawtrate keeps trying. If this goes on, restart this Mac.",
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
  removedThere: "This app was removed from it, so you can't see its bots here.",
  removedHere: "You removed it from this app.",
  openedWithout: "You opened Clawtrate without it.",
  lastFailed: "The last connection didn't work.",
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
  working: "One of your bots is working. Try again once it's done.",
  /** The rail's foot, once nothing starts or connects there. */
  notRunning: "Not running",
  notConnected: "Not connected",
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
      return row(W.noAnswer, W.noAnswerLine, null, LOOK_NOW);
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
  if (offer === "sharing-off" || engine.sharing === false)
    return row(W.sharingOff, { send: "connect", sharing: true, label: W.turnOnSharing });
  return row(CONNECTS[offer] ?? null, { send: "connect", sharing: false, label: W.connectAgain });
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
  const on = engine.app === "on";
  if (engine.state !== "open")
    return on || engine.offer !== undefined || !listed ? stateRow(engine, on, app) : null;
  if (engine.offer !== undefined) return offerRow(engine);
  if (on) return read ? null : stateRow({ ...engine, state: "starting" }, on, app);
  return listed ? null : offerRow(engine);
}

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
/** Its bots are shown and it stopped: only a look helps, at once, as often as one is asked for. */
export const backgroundStopped = (connection: ConnectionState) =>
  onBackground(connection) &&
  connection.status !== "connected" &&
  connection.backgroundEngine?.state === "stopped";
