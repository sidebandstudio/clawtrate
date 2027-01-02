// This Mac's background engine, as the desktop app on a Mac draws it (#4124): its words, and which
// of them show for what the host told the window (`connection.backgroundEngine`). The screens are
// in `BackgroundEngine.tsx`; the host answers each press (`backgroundEngine*` commands).

import {
  connectionEnded,
  longRestartLine,
  type BackgroundEngine,
  type BackgroundEngineAnswer,
  type BackgroundEngineDrawn,
  type BackgroundEngineUpdate,
  type BackgroundUpdateWhy,
  type BotHome,
  type ClawtrateState,
  type ConnectionState,
  type MissedWhy,
  letInWay,
  type LetInWay,
} from "@clawtrate/core";
import {
  MAKE_ROOM,
  UPDATE_REASONS,
  updateBusy,
  updateDiskFull,
  updateNoRoom,
  updateUnfinished,
} from "@clawtrate/engine/update-words";
import { ENGINE_AGENT_NAMES } from "./bots/words.ts";
import { JOIN_WORDS, waitingJoin } from "./join-words.ts";

const TURN_ON_SHARING = "Turn on sharing and connect";

export const BACKGROUND_WORDS = {
  loading: "Loading your bots",
  starting: "They're starting on this Mac.",
  noAnswer: "Your bots on this Mac aren't responding",
  noAnswerLine: "Clawtrate keeps trying. If this goes on, restart this Mac.",
  /** Beside the app's own bots, where only a start or a press looks again. */
  noAnswerBeside: "If this goes on, restart this Mac.",
  stopped: "Your bots on this Mac aren't running",
  /** With no program there for Start. */
  stoppedService: "To start them, restart this Mac.",
  /** Without the service too: set up another way than the app's own. */
  stoppedByHand:
    "Clawtrate can't start them from here. Start them the way they were set up, then press Try again.",
  start: "Start",
  startingNow: "Starting…",
  startFailed: {
    "port-in-use": (port: number | undefined) =>
      port === undefined
        ? "Another program on this Mac is in the way. Quit it, or restart this Mac, then press Try again."
        : `Another program on this Mac is in the way (port ${port}). Quit it, or restart this Mac, then press Try again.`,
    "no-session": () => "Nobody is logged in at this Mac's screen. Log in there, then try again.",
    slow: () => "They're taking long to start. Try again in a minute.",
    "no-answer": () => "They were started, but don't respond yet. Try again in a minute.",
    failed: () => "They didn't start. If this goes on, restart this Mac.",
  },
  /** The same two where macOS lists them as Clawtrate in Login Items, and may have them off. */
  checkLoginItems: {
    "no-answer":
      "They were started, but don't respond yet. Check that Clawtrate is on in Login Items, then press Try again.",
    failed: "They didn't start. Check that Clawtrate is on in Login Items, then press Try again.",
  },
  openLoginItems: "Open Login Items",
  held: "Your bots on this Mac couldn't finish updating",
  heldWhy: {
    failing: "The new version didn't start. Your data was put back.",
    "no-copy": "Your data couldn't be backed up first, so the update wasn't installed.",
    /** Where the engine didn't say which file. */
    blocked: "A file the update needs is in use by another program, or can't be changed.",
  },
  heldSafe: "Your data is safe.",
  /** Its service starts it again: `BLOCKED_MS` in the engine's `service.ts`. */
  heldRetries:
    "The update tries again by itself every five minutes. If this keeps happening, restart this Mac.",
  /** With no service that does. */
  heldByHand:
    "Once that is fixed, start your bots again the way they were set up, then press Try again.",
  heldBack: (to: string) => `You can go back to version ${to}.`,
  /** Its next start tries the update again. */
  heldRestart: "Restart this Mac, then press Try again.",
  heldRoomRestart: "Make room on this Mac, restart it, then press Try again.",
  heldRoom: "To try the update again, make room on this Mac, then restart it.",
  goBack: (to: string | undefined) => (to === undefined ? "Go back" : `Go back to ${to}`),
  goingBack: "Going back…",
  tooOld: "Your bots on this Mac need an update",
  tooOldLine: (version: string | undefined) =>
    version === undefined
      ? "Their version is too old for this Clawtrate."
      : `They run version ${version}, which is too old for this Clawtrate.`,
  /** After it, where the app can't update them: set up another way than its own. */
  updateByHand: "Update them the way they were set up, then press Try again.",
  update: "Update",
  updating: "Updating…",
  updatingLine: "This can take a few minutes.",
  /** While its update restarts it: over a chat, and in its place. */
  restarting: "Restarting your bots on this Mac…",
  /** The same at the rail's foot. */
  restartingNow: "Restarting…",
  /** While bots there work: the update's restart would stop them. */
  updateWaits: "Bots are still working, so the update waits until they finish.",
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
  turnOnSharing: TURN_ON_SHARING,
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
  removeAll: {
    press: "Remove all phones and apps",
    line: "Disconnects every phone and app from your bots on this Mac, this app too.",
    title: "Remove all phones and apps?",
    /** `names`: those of the others in line, or nothing where the page hasn't read any. */
    asks: (names: string) =>
      `This disconnects ${names || "every phone and app"} from your bots on this Mac, and this app too.`,
    /** The computers its bots work on, by their names in line: they go as well. */
    computers: (names: string) => `${names} will stop running bots for this Mac.`,
    others: "Each phone or app needs a new setup code to connect again.",
    othersToo: "Each phone, app or computer needs a new setup code to connect again.",
    thisApp: `To bring this app back, press “${TURN_ON_SHARING}” in it on this Mac.`,
    all: "Remove all",
    removing: "Removing…",
    failed: "Couldn't remove them. They may still be connected. Press Try again.",
  },
  phonesIn: {
    press: "Let devices in",
    running: "Letting devices in…",
    /** What the press does, by the way it turns on. */
    line: {
      tailscale: "Once you let devices in, they can connect from anywhere with Tailscale.",
      wifi: "Once you let devices in, they can connect on the same Wi-Fi as this Mac.",
    },
    info: {
      tailscale:
        "This adds one secure address for this Mac to Tailscale. Only devices on your Tailscale network can reach it, and each still needs a setup code.",
      wifi: "Only devices on the same network can then reach this Mac, and each still needs a setup code. Away from this Wi-Fi they can't connect.",
    },
    /** After Tailscale didn't work, where the Wi-Fi can still be turned on. */
    useWifi: "Use Wi-Fi instead",
    /** Read out once one can, in place of the button. */
    done: "Devices can connect now.",
    /** Over Make a new key, after which phones are let in. */
    keyGone: "This Mac lost the key your devices check. To let devices in, make a new key.",
    keyUnreadable:
      "Clawtrate can't read the key your devices check. Restart this Mac, then press Try again.",
  },
} as const;

const W = BACKGROUND_WORDS;

const HERE = "on this Mac";
const LATER = "Try again later.";
type Words = (missing: number | undefined) => string;
/** Why an update there didn't go through, where the engine's own update has words for it in those. */
const UPDATE_FAILED: Record<Exclude<BackgroundUpdateWhy, "no-previous" | "record-newer">, Words> = {
  "no-feed": () =>
    `${UPDATE_REASONS["no-feed"]} Check your internet connection, then press Try again.`,
  "bad-signature": () => UPDATE_REASONS["bad-signature"],
  "bad-feed": () => `${UPDATE_REASONS["bad-feed"]} ${LATER}`,
  "bad-download": () => `${UPDATE_REASONS["bad-download"]} Press Try again.`,
  "bad-package": () => `${UPDATE_REASONS["bad-package"]} Press Try again.`,
  "no-file": () => `There's no new version for this kind of Mac yet. ${LATER}`,
  newest: () => `There's no newer version for them yet. ${LATER}`,
  busy: () => `${updateBusy(HERE)} Wait until it's done, then press Try again.`,
  "no-room": (missing) => updateNoRoom(HERE, missing),
  "disk-full": () => `${updateDiskFull(HERE)} ${MAKE_ROOM}`,
  "no-copy": () =>
    "Your data couldn't be backed up first, so the update wasn't installed. Make sure this Mac has free space, then press Try again.",
  "rolled-back": () =>
    `The new version didn't start, so they went back to the one before. ${LATER}`,
  unfinished: () => updateUnfinished(HERE),
  "not-packaged": () => `Clawtrate can't update them from here. ${W.updateByHand}`,
  restart: () => "The new version is installed. To use it, restart this Mac.",
  failed: () => "The update didn't go through. Try again in a minute.",
};
/** The same for going back to the version before. */
const BACK_FAILED: Partial<Record<BackgroundUpdateWhy, Words>> & { failed: Words } = {
  busy: UPDATE_FAILED.busy,
  "disk-full": UPDATE_FAILED["disk-full"],
  "no-previous": () => `The version before isn't on this Mac any more. ${W.heldRestart}`,
  "record-newer": () => `The version before can't read your data as it is now. ${W.heldRestart}`,
  "rolled-back": () => `The version before didn't start either. ${W.heldRestart}`,
  restart: () => "The version before is back in place. To use it, restart this Mac.",
  failed: () => `They couldn't go back. ${W.heldRestart}`,
};
export function updateFailedWords(update: BackgroundEngineUpdate): string {
  const { why = "failed", missing, back } = update;
  const words: typeof BACK_FAILED = back ? BACK_FAILED : UPDATE_FAILED;
  return (words[why] ?? words.failed)(missing);
}

/** Why a press didn't go through. `loginItems`: with the way to Login Items, which may be why. */
export type Failed = { words: string; loginItems?: true | undefined };

/** Why they didn't start, as Start's answer has it. */
export const startFailedWords = ({
  why,
  port,
  loginItems,
}: Extract<BackgroundEngineAnswer, { kind: "not-started" }>): Failed =>
  loginItems && (why === "failed" || why === "no-answer")
    ? { words: W.checkLoginItems[why], loginItems }
    : { words: W.startFailed[why](port) };

/**
 * What a button does: look again, start or update the bots, go back to the version before (`to`,
 * where it is known), connect, open Settings › Updates, or open without them.
 */
export type BackgroundPress =
  | { send: "look" }
  | { send: "start" }
  | { send: "update" }
  | { send: "back"; to: string | null }
  | { send: "connect"; sharing: boolean }
  | { send: "updates" }
  | { send: "without" };

/** `busy`: what it does goes on already, and its label says so. */
export type BackgroundButton = BackgroundPress & { label: string; busy?: true };

/** What a button says while its press runs, where that takes long. */
export const RUNNING_LABELS: Partial<Record<BackgroundPress["send"], string>> = {
  start: W.startingNow,
  update: W.updating,
  back: W.goingBack,
};

/**
 * One state or offer, as a screen draws it: `kind` "state" for an engine whose bots can't be shown
 * (section 1), "offer" for one that is open and waits on the person to connect (section 2). `main`
 * is the filled button; `without`, the grey Open without them under or beside it. `failed`: why what
 * the button does didn't go through, as the state has it.
 */
export type BackgroundRow = {
  kind: "state" | "offer";
  /** Still: nothing moves on a state that waits on the person. */
  moving: boolean;
  title: string;
  line: string | null;
  main: BackgroundButton | null;
  without: boolean;
  failed?: string;
};

const LOOK_NOW: BackgroundButton = { send: "look", label: W.tryNow };
const LOOK_AGAIN: BackgroundButton = { send: "look", label: W.tryAgain };

/** An update of it goes on: whatever state its restart puts it in meanwhile. */
const updates = ({ update }: BackgroundEngine): boolean =>
  update !== undefined && update.state !== "failed";

/** The words of a state other than open. `on`: the app shows these bots, and may open without them. */
function stateRow(engine: BackgroundEngine, on: boolean, app: string): BackgroundRow {
  const row = (
    title: string,
    line: string | null,
    main: BackgroundButton | null,
  ): BackgroundRow => ({ kind: "state", moving: false, title, line, main, without: on });
  const { back, update } = engine;
  if (updates(engine)) {
    if (update!.restarting) {
      const line = update!.long ? longRestartLine() : W.updatingLine;
      return { ...row(W.restarting, line, null), moving: true };
    }
    const line = update!.state === "waiting" ? W.updateWaits : W.updatingLine;
    const running = update!.back
      ? row(W.held, line, { send: "back", to: back ?? null, label: W.goingBack, busy: true })
      : row(W.tooOld, line, { send: "update", label: W.updating, busy: true });
    return { ...running, moving: true };
  }
  switch (engine.state) {
    case "no-answer":
      return row(W.noAnswer, on ? W.noAnswerLine : W.noAnswerBeside, LOOK_NOW);
    case "stopped": {
      const { service = false, launcher = false } = engine;
      if (launcher) return row(W.stopped, null, { send: "start", label: W.start });
      return row(W.stopped, service ? W.stoppedService : W.stoppedByHand, LOOK_AGAIN);
    }
    case "held": {
      if (engine.why === "blocked") {
        const next = engine.retries ? W.heldRetries : W.heldByHand;
        const line = [engine.reason ?? W.heldWhy.blocked, W.heldSafe, next].join(" ");
        return row(W.held, line, LOOK_AGAIN);
      }
      const why = engine.why === undefined ? null : W.heldWhy[engine.why];
      const said = (...next: string[]) => [why, ...next].filter((each) => each !== null).join(" ");
      const noCopy = engine.why === "no-copy";
      // With no program here, or no version kept to go back to, its next start is what is left.
      if (!engine.launcher || (back === undefined && update === undefined))
        return row(W.held, said(noCopy ? W.heldRoomRestart : W.heldRestart), LOOK_AGAIN);
      const to = back ?? null;
      if (update !== undefined)
        return {
          ...row(W.held, why, { send: "back", to, label: W.tryAgain }),
          failed: updateFailedWords(update),
        };
      const next = noCopy ? [W.heldBack(back!), W.heldRoom] : [W.heldBack(back!)];
      return row(W.held, said(...next), { send: "back", to, label: W.goBack(back) });
    }
    case "too-old": {
      const { version, launcher = false } = engine;
      const line = W.tooOldLine(version);
      if (!launcher) return row(W.tooOld, `${line} ${W.updateByHand}`, LOOK_AGAIN);
      if (update === undefined) return row(W.tooOld, line, { send: "update", label: W.update });
      return {
        ...row(W.tooOld, line, { send: "update", label: W.tryAgain }),
        failed: updateFailedWords(update),
      };
    }
    case "too-new":
      return row(
        W.tooNew,
        engine.version === undefined ? null : W.tooNewLine(engine.version, app),
        { send: "updates", label: W.checkUpdates },
      );
    case "gone":
      // Open without them is its one button, filled.
      return {
        ...row(W.gone, W.goneLine, on ? { send: "without", label: W.without } : null),
        without: false,
      };
    default:
      return { ...row(W.loading, W.starting, null), moving: true, without: false };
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
  if (ended === "nobody")
    return { ...row(null, again), ...JOIN_WORDS.nobody.here("this Mac", true) };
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
  /** The app is a device of an engine that runs here, where a phone's code is made like any other. */
  phones: boolean;
  /** What Let devices in turns on, while no phone can get in. */
  letIn: LetInWay | null;
};

/** What a press sends of what it was drawn on. */
export const drawnOf = (engine: BackgroundEngine): BackgroundEngineDrawn => ({
  state: engine.state,
  app: engine.app,
  ...(engine.offer !== undefined && { offer: engine.offer }),
});

/** Whether the bots in use are this Mac's background engine's, alone or beside the app's own. */
export const backgroundShown = (
  { backgroundEngine: engine, otherComputer }: ConnectionState,
  homes?: readonly BotHome[],
): boolean =>
  engine !== undefined &&
  ((engine.app === "on" && !otherComputer?.current) ||
    homes?.some((home) => home.current && home.thisMac) === true);

const NOTHING: NotYet = {
  google: false,
  folder: false,
  phones: false,
  letIn: null,
};

/**
 * Each follows what that engine says of itself or of this device, never a version, so it goes once
 * the engine can. Nothing on any other engine, and nothing not known yet: today's words stand then.
 */
export function notYetOf(connection: ConnectionState, homes?: readonly BotHome[]): NotYet {
  const { backgroundEngine: engine, scopes } = connection;
  // Before its welcome, an engine has said no scopes.
  if (engine === undefined || !backgroundShown(connection, homes) || scopes.length === 0)
    return NOTHING;
  if (scopes.includes("owner")) return NOTHING;
  const phones = engine.state === "open";
  return {
    google: connection.googleAccounts === false,
    folder: true,
    phones,
    letIn: phones && connection.phoneCodes === true ? letInWay(connection) : null,
  };
}

/**
 * What the rail's foot says while the app is on this Mac's background bots and nothing starts or
 * connects there; null while something does, and once connected: the foot has its own words then.
 */
export function backgroundFoot(connection: ConnectionState): string | null {
  const { backgroundEngine: engine, status, otherComputer } = connection;
  if (engine?.app !== "on" || status === "connected" || otherComputer?.current) return null;
  if (updates(engine)) return null;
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
/** The same of the bots shown now: those of another computer don't stop with this app. */
const stopsWithApp = (connection: ConnectionState) =>
  connection.scopes.includes("owner") && botsInApp(connection);
/**
 * Why nothing ran at a routine's time, after the computer's name. An engine inside this app can't
 * tell the computer's sleep from the app being closed.
 */
export const awayWords = (connection: ConnectionState): string =>
  stopsWithApp(connection) ? "was asleep or Clawtrate was closed" : "was away";
/** Why nothing ran at a routine's time, as a sentence says it after a colon: `why` where it is known. */
export function awayLine(connection: ConnectionState, why?: MissedWhy): string {
  const computer = connection.computer ?? "this computer";
  if (why === "closed")
    return stopsWithApp(connection)
      ? "Clawtrate was closed"
      : `Clawtrate wasn't running on ${computer}`;
  return `${computer} ${why === undefined ? awayWords(connection) : `was ${why}`}`;
}
/**
 * Why a message promised for a plan's reset didn't go then: the same for a computer asleep, a closed
 * app and a stopped engine. Another computer than this one is named.
 */
export const notRunningWords = ({ computer }: Pick<ConnectionState, "computer">): string =>
  computer === undefined || ["this Mac", "this PC", "this computer"].includes(computer)
    ? "Clawtrate wasn't running"
    : `Clawtrate wasn't running on ${computer}`;
/** What the foot says while an update of it goes on, the app on it: null else. */
export const backgroundUpdating = ({
  backgroundEngine: engine,
  status,
  otherComputer,
}: ConnectionState): string | null =>
  engine?.app === "on" && updates(engine) && status !== "connected" && !otherComputer?.current
    ? engine.update?.back
      ? W.goingBack
      : engine.update?.restarting
        ? W.restartingNow
        : W.updating
    : null;
/** Its bots are shown while its update restarts it. */
export const backgroundRestarting = (connection: ConnectionState) =>
  onBackground(connection) &&
  connection.status !== "connected" &&
  connection.backgroundEngine?.update?.restarting === true;
/** Its bots are shown and it stopped: a look helps at once, as often as one is asked for, or Start. */
export const backgroundStopped = (connection: ConnectionState) =>
  onBackground(connection) &&
  connection.status !== "connected" &&
  connection.backgroundEngine?.state === "stopped" &&
  !updates(connection.backgroundEngine);
