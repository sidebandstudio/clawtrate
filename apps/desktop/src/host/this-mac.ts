// One engine per Mac (#4124): as the app starts, it looks for the engine already running in the
// background on this Mac and joins it as a paired device, with a code it asks that engine's control
// socket for. It joins by itself once for each engine. When the app's own engine holds nothing, that
// engine is This Mac here, and the app's own isn't started. It does nothing a pairing by a typed code
// doesn't: the session is a device's, never the owner's, and nothing marks it as the person's own.

import {
  BACKGROUND_ENGINE_SAYS,
  type BackgroundEngine,
  type BackgroundEngineAnswer,
  type BackgroundEngineDrawn,
  type BackgroundEngineUpdate,
  type BackgroundStartWhy,
  type BackgroundUpdateWhy,
  type ClawtrateState,
  type JoinWait,
  type LetInWay,
  LONG_RESTART_MS,
  type OtherComputerAnswer,
  phonesOut,
} from "@clawtrate/core";
import {
  createEngineClient,
  createStartRecovery,
  DEVICE_SESSION_ENDED,
  ENGINE_SEND_LIMITS,
  engineLink,
  EngineRefusal,
  engineUrl,
  handedForSave,
  isLoopback,
  RETRY_FIRST_MS,
  RETRY_MAX_MS,
  type EngineClient,
  type EngineLink,
  workFileForSave,
} from "@clawtrate/engine-client";
import {
  askControlWithin,
  NoAnswerError,
  UnreadableAnswerError,
  type ControlAnswer,
  type ControlRequest,
} from "@clawtrate/engine/control";
import { compareVersions, VERSION_PATTERN } from "@clawtrate/engine/version";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { release } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import type { DesktopEngine } from "../engine/process.ts";
import { cancelledDevices } from "./cancelled-devices.ts";
import { windowSession } from "./engine-runtime.ts";
import { engineProgram, type Said } from "./engine-program.ts";
import {
  endedOf,
  idOf,
  listOf,
  pairByCode,
  revokeDevice,
  REVOKE_WAIT_MS,
  withinRemovalWait,
  type Computers,
  type ComputerStore,
  type Dial,
  type KeptComputer,
  type Waits,
} from "./other-computer.ts";
import { tunnelHost, wifiProblem } from "./phone-wifi.ts";
import type { EngineHostRuntime } from "./runtime.ts";
import { isEngineFolder, LOOK_MS } from "./same-computer.ts";
import { windowFiles } from "./waiting-files.ts";

/**
 * How long the engine has to turn each way in for phones on, to make a new key or to turn sharing
 * off: past the longest it takes, which for Tailscale is a minute (`CONTROL_WAIT_MS` in the engine's
 * `control.ts`).
 */
const ASK_MS = { tailscale: 70_000, wifi: 10_000, key: 10_000, sharing: 10_000 } as const;
/** How long the pairing has for each of its two steps, on loopback. */
export const PAIR_MS = 4_000;
/** The longest the app's start waits for all of it; what is still under way then goes on after. */
export const START_MS = 5_000;
/** How long the person's Start waits for the program that starts the engine. */
export const SERVICE_MS = 60_000;
/** How long an engine it says it started then has to answer. */
export const ANSWERS_MS = 15_000;
/** How often an update under way is looked at, and an engine just started. */
export const UPDATE_LOOK_MS = 3_000;
const ANSWER_LOOK_MS = 500;
/** How long after an update failed it is still said why: what stood in its way may be gone by then. */
const TOLD_MS = 24 * 60 * 60_000;

/** What is known of this Mac's background engine. */
export type HereEngine =
  /** None is there, and the app never joined one. */
  | { state: "none" }
  /** Open to apps; `sharing`: whether it lets devices in. One that doesn't say counts as not. */
  | { state: "open"; engineId: string; port: number; version: string; sharing: boolean }
  /** Starting, or settling after an update: it opens by itself. */
  | { state: "starting"; version: string | null }
  /**
   * Closed to apps after an update that failed; `no-copy`: it couldn't copy its record first;
   * `blocked`: it can't read or change a file it needs, which `reason` names; `retries`: its service
   * has it try again. With `stays`, the version before can't open the record as it is, so there is no
   * going back.
   */
  | {
      state: "held";
      version: string | null;
      why: "failing" | "no-copy" | "blocked" | null;
      stays?: true;
      reason?: string;
      retries?: true;
    }
  /**
   * The app joined one before, and nothing listens now: installed, but stopped. `service`: whether
   * this Mac has the service that starts it at login. `launcher`: whether Start can work, with the
   * program's link on the `PATH` and no service of another engine's in the way.
   */
  | { state: "stopped"; service: boolean; launcher: boolean }
  /** The app joined one before, and its folder is gone, or holds another engine now. */
  | { state: "gone" }
  /** Its answer lacks what this app needs, or it refuses this app's version of the protocol. */
  | { state: "too-old"; version: string | null }
  /** It refuses this app's version of the protocol, and runs a later version than this app. */
  | { state: "too-new"; version: string }
  /** Its socket is there, and no answer came in time, or none that can be read. */
  | { state: "no-answer" };

/** Why the app doesn't join by itself, and leaves it to the person. */
export type HereOffer =
  /** The engine ended this app's session: the person removed this device there. */
  | "device-removed"
  /** The person removed this computer from the app. */
  | "computer-removed"
  /** The app joined, and its session can't be read any more. */
  | "session-unreadable"
  /** This Mac has no secure storage now to keep a session in. */
  | "no-secure-storage"
  /** It tried once, and how that ended isn't known, or its session couldn't be kept. */
  | "unfinished"
  /** The person already added this engine by another address. */
  | "added-elsewhere"
  /** Its sharing is off, and making a code would turn it on: joins by itself once it is on. */
  | "sharing-off"
  /** The person chose to open Clawtrate without it (`joinNotes`'s `without`). */
  | "opened-without"
  /** Joined, and this module holds the session: Clawtrate restarts on it at the person's Connect. */
  | "let-in";

export type HereStatus = {
  engine: HereEngine;
  /** This app holds a session there. */
  joined: boolean;
  offer: HereOffer | null;
};

/** What became of the one try at an engine. */
type Note = {
  engineId: string;
  at: number;
  session: "trying" | "joined" | "removed-here" | "removed-there";
  /** The device the app joined by itself as, whose session is for this Mac itself at any port. */
  device?: string;
  /** Removed from the app under another address, and never known to be this Mac's. */
  elsewhere?: true;
};

/** Opened without an engine, as the person chose (`joinNotes`'s `without`). */
type Without = { engineId: string | null; device?: string };

/** An engine's id as every engine makes it, so it can name a file. */
const ENGINE_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const NOTE_FILE = /^([0-9a-f-]{36})\.json$/;
const WITHOUT = "without.json";

/**
 * The notes of which engines the app joined by itself, a small file for each by its id, apart from
 * the sealed sessions and with nothing secret in them. One that can't be read still says it tried.
 */
export function joinNotes(folder: string, now: () => number = Date.now) {
  const at = (engineId: string) => join(folder, `${engineId}.json`);
  const read = (engineId: string): Note | null => {
    let text: string;
    try {
      text = readFileSync(at(engineId), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      return { engineId, at: 0, session: "trying" };
    }
    try {
      const note = JSON.parse(text) as Partial<Note>;
      const session = note.session;
      if (session === "joined" || session === "removed-here" || session === "removed-there")
        return {
          engineId,
          at: Number(note.at) || 0,
          session,
          ...(typeof note.device === "string" && { device: note.device }),
          ...(note.elsewhere === true && { elsewhere: true }),
        };
    } catch {
      // Cut short: it says only that the try began.
    }
    return { engineId, at: 0, session: "trying" };
  };
  const text = (session: Note["session"], more: Pick<Note, "device" | "elsewhere"> = {}) =>
    JSON.stringify({ at: now(), session, ...more });
  return {
    read,
    /**
     * This Mac's engine last tried, for when none answers to say which it is: one still joined
     * before any other.
     */
    latest(): Note | null {
      let names: string[];
      try {
        names = readdirSync(folder);
      } catch {
        return null;
      }
      let last: Note | null = null;
      for (const name of names) {
        const id = NOTE_FILE.exec(name)?.[1];
        const note = id === undefined ? null : read(id);
        if (note === null || note.elsewhere) continue;
        const ahead = Number(note.session === "joined") - Number(last?.session === "joined");
        if (last === null || ahead > 0 || (ahead === 0 && note.at > last.at)) last = note;
      }
      return last;
    },
    /** Takes the one try at an engine: only the first to ask gets it, of two starts at once too. */
    claim(engineId: string): boolean {
      try {
        mkdirSync(folder, { recursive: true, mode: 0o700 });
        writeFileSync(at(engineId), text("trying"), { flag: "wx", mode: 0o600 });
        return true;
      } catch {
        // There already, or it can't be kept: a try nobody would remember isn't made.
        return false;
      }
    },
    /** Whether it was written: if not, the note before it stays. */
    set(engineId: string, ...said: Parameters<typeof text>): boolean {
      try {
        mkdirSync(folder, { recursive: true, mode: 0o700 });
        const next = `${at(engineId)}.next`;
        writeFileSync(next, text(...said), { mode: 0o600 });
        renameSync(next, at(engineId));
        return true;
      } catch {
        return false;
      }
    },
    /** Gives the try back, once it is certain that the engine never took the code. */
    release: (engineId: string): void => rmSync(at(engineId), { force: true }),
    /**
     * The person opened Clawtrate without the engine `engineId`, or without the one in its folder
     * when none had said which it is: a file of its own, which a note's name can't be. `device`: the
     * session there kept out of the list then, if there was one.
     */
    without(): Without | null {
      try {
        const { engineId, device } = JSON.parse(readFileSync(join(folder, WITHOUT), "utf8")) as {
          engineId?: unknown;
          device?: unknown;
        };
        return {
          engineId: typeof engineId === "string" ? engineId : null,
          ...(typeof device === "string" && { device }),
        };
      } catch (error) {
        // One that can't be read still says it was chosen.
        return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : { engineId: null };
      }
    },
    setWithout(engineId: string | null, device?: string): boolean {
      try {
        mkdirSync(folder, { recursive: true, mode: 0o700 });
        const next = join(folder, `${WITHOUT}.next`);
        writeFileSync(next, JSON.stringify({ at: now(), engineId, device }), { mode: 0o600 });
        renameSync(next, join(folder, WITHOUT));
        return true;
      } catch {
        return false;
      }
    },
    /** Whether it is gone: the person connected again. */
    clearWithout(): boolean {
      try {
        rmSync(join(folder, WITHOUT), { force: true });
        return true;
      } catch {
        return false;
      }
    },
  };
}

/**
 * Whether the app's own engine holds no bot, no chat and no Google account, read without changing
 * anything on disk. A subscription alone doesn't count: it lives with its agent program. Whatever
 * can't be told counts as holding some: a record an engine left without closing, one that can't be
 * read or is from before accounts existed, or a folder that holds something else.
 */
export function holdsNothing(home: string): boolean {
  try {
    const folder = lstatSync(home, { throwIfNoEntry: false });
    if (folder === undefined) return true;
    if (!folder.isDirectory()) return false;
    const names = readdirSync(home);
    if (names.length === 0) return true;
    const record = join(home, "record.sqlite");
    if (!lstatSync(record).isFile()) return false;
    // Changes not yet in the record's own file, which only an engine may put there.
    for (const beside of ["-wal", "-journal"])
      if ((lstatSync(`${record}${beside}`, { throwIfNoEntry: false })?.size ?? 0) > 0) return false;
    if (names.includes("bots") && readdirSync(join(home, "bots")).length > 0) return false;
    // Immutable: SQLite takes no lock and makes no file beside it.
    const db = new DatabaseSync(`${pathToFileURL(record).href}?mode=ro&immutable=1`, {
      readOnly: true,
    });
    try {
      const { held } = db
        .prepare(
          `SELECT EXISTS (SELECT 1 FROM bots) OR EXISTS (SELECT 1 FROM tasks)
             OR EXISTS (SELECT 1 FROM connections) AS held`,
        )
        .get() as { held: number };
      return held === 0;
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}

/** One look at the background engine, before what the app remembers of it is counted in. */
type Look =
  | Exclude<HereEngine, { state: "none" | "stopped" | "gone" }>
  /** Nothing listens there; `folder`: whether the engine's folder is there. */
  | { state: "none"; folder: boolean };

/** The states an update there shows over: it may restart the engine, and be undone, meanwhile. */
const UPDATES_OVER: ReadonlySet<HereEngine["state"]> = new Set([
  "too-old",
  "stopped",
  "starting",
  "no-answer",
  "held",
]);

/** The same while the engine is away: what an update's restart makes of it for a while. */
const AWAY: ReadonlySet<HereEngine["state"]> = new Set(["stopped", "starting", "no-answer"]);

/** Whether a failed update is still news of the engine: it needs one, or is held and didn't go back. */
const failsOver = ({ back }: BackgroundEngineUpdate, { state }: HereEngine): boolean =>
  state === (back ? "held" : "too-old");

/** Why the engine doesn't run, from what `service install` said; null for one it says runs. */
function startWhy(said: Said): { why: BackgroundStartWhy; port?: number } | null {
  if (said.running === true) return null;
  const { refused, port } = said;
  if (refused === "port-in-use")
    return {
      why: refused,
      ...(Number.isInteger(port) && (port as number) > 0 && (port as number) <= 65_535
        ? { port: port as number }
        : {}),
    };
  return { why: refused === "no-session" ? refused : "failed" };
}

/** The program's own words for an update that didn't go through, as the app's. */
const UPDATE_WHYS: Readonly<Record<string, BackgroundUpdateWhy>> = {
  "no-feed": "no-feed",
  "bad-signature": "bad-signature",
  "bad-feed": "bad-feed",
  "bad-download": "bad-download",
  "bad-package": "bad-package",
  "no-file": "no-file",
  "not-newer": "newest",
  busy: "busy",
  "no-room": "no-room",
  "disk-full": "disk-full",
  "no-copy": "no-copy",
  "rolled-back": "rolled-back",
  "not-running": "unfinished",
  "not-packaged": "not-packaged",
  "no-previous": "no-previous",
  "record-newer": "record-newer",
};

/**
 * Why the engine that runs `version` still needs an update, from what `update` said; or, for
 * `update --back`, why it is still held.
 */
function updateWhy(said: Said, version: string | null): BackgroundEngineUpdate {
  const { refused, missing } = said;
  const failed = (why: BackgroundUpdateWhy) => ({ state: "failed" as const, why });
  if (typeof refused === "string") {
    const why = Object.hasOwn(UPDATE_WHYS, refused) ? UPDATE_WHYS[refused]! : "failed";
    return why === "no-room" && Number.isSafeInteger(missing) && (missing as number) > 0
      ? { ...failed(why), missing: missing as number }
      : failed(why);
  }
  // In use now, or before: only its engine wasn't started again on it.
  const inUse =
    said.updated === true || said.back === true
      ? said.to
      : said.updated === false
        ? said.current
        : undefined;
  return failed(typeof inUse !== "string" ? "failed" : inUse === version ? "newest" : "restart");
}

/** What is no reason any more once some time has passed. */
const NOT_LATER: ReadonlySet<BackgroundUpdateWhy> = new Set(["busy", "newest"]);

const versionOf = ({ version }: ControlAnswer): string | null =>
  typeof version === "string" ? version : null;

/**
 * An engine that refuses this app's version of the protocol: too new when it runs a later version
 * than the app, as releases number both alike; too old otherwise, and whenever that can't be told.
 */
const unspokenAs = (version: string | null, app: string): HereEngine =>
  version !== null &&
  VERSION_PATTERN.test(version) &&
  VERSION_PATTERN.test(app) &&
  compareVersions(version, app) > 0
    ? { state: "too-new", version }
    : { state: "too-old", version };

/**
 * What the windows are told of it: nothing of the app's session there, and of where it is only the
 * file that keeps it closed.
 */
function shownOf(
  { engine, offer }: HereStatus,
  on: boolean,
  /** `updates`: Update can work, and going back; `kept`: the version from before that goes to. */
  { updates, kept }: { updates: boolean; kept: string | null },
  wait: JoinWait | null,
  update: BackgroundEngineUpdate | null,
): BackgroundEngine | undefined {
  if (engine.state === "none") return undefined;
  const shown: BackgroundEngine = { state: engine.state, app: on ? "on" : "beside" };
  if ("version" in engine && engine.version !== null) shown.version = engine.version;
  if (engine.state === "held") {
    if (engine.why !== null) shown.why = engine.why;
    if (engine.reason !== undefined) shown.reason = engine.reason;
    if (engine.retries) shown.retries = true;
  }
  if (engine.state === "open") shown.sharing = engine.sharing;
  if (engine.state === "stopped") {
    shown.service = engine.service;
    shown.launcher = engine.launcher;
  }
  if ((engine.state === "too-old" || engine.state === "held") && updates) shown.launcher = true;
  if (engine.state === "held" && updates && kept !== null) shown.back = kept;
  if (
    update !== null &&
    (update.state === "failed" ? failsOver(update, engine) : UPDATES_OVER.has(engine.state))
  )
    shown.update = update;
  // Already listed by another address: nothing to offer.
  if (offer !== null && offer !== "added-elsewhere") shown.offer = offer;
  if (wait !== null && (wait.ended === undefined || offer === "unfinished")) shown.join = wait;
  return shown;
}

/** What an answer other than the one asked for says. */
function closedAs(answer: ControlAnswer): Look {
  if (answer.ok) return { state: "too-old", version: versionOf(answer) };
  const version = versionOf(answer);
  switch (answer.reason) {
    case "starting":
    case "settling":
      return { state: "starting", version };
    case "held": {
      const { why, copyGone, detail, service } = answer;
      // `failing` says the record was put back, which it can't be without its copy.
      if (copyGone === true) return { state: "held", version, why: null, stays: true };
      if (why === "blocked")
        return {
          state: "held",
          version,
          why,
          stays: true,
          ...(typeof detail === "string" && detail !== "" && { reason: detail.slice(0, 500) }),
          ...(service === true && { retries: true }),
        };
      return { state: "held", version, why: why === "failing" || why === "no-copy" ? why : null };
    }
    case "malformed":
    case "unknown request":
      return { state: "too-old", version };
    default:
      return { state: "no-answer" };
  }
}

/**
 * Looks once, for at most `waitMs`, at the engine whose folder is `home`. A folder or a socket that
 * is a link, isn't this user's, or that others may write to is treated as not there.
 */
async function lookAt(home: string, platform: NodeJS.Platform, waitMs: number): Promise<Look> {
  let folder = false;
  try {
    folder = isEngineFolder(home);
    if (!folder) return { state: "none", folder };
    const answer = await ask(home, platform, waitMs, { request: "status" });
    if (!answer.ok) return closedAs(answer);
    const { engineId, port } = answer;
    const version = versionOf(answer);
    return typeof engineId === "string" &&
      ENGINE_ID.test(engineId) &&
      Number.isInteger(port) &&
      (port as number) > 0 &&
      (port as number) <= 65_535 &&
      version !== null
      ? {
          state: "open",
          engineId,
          port: port as number,
          version,
          sharing: answer.sharing === true,
        }
      : { state: "too-old", version };
  } catch (error) {
    return error instanceof NoAnswerError || error instanceof UnreadableAnswerError
      ? { state: "no-answer" }
      : { state: "none", folder };
  }
}

/** Asks the socket in `home`; what it says is only taken for an answer when it is an object. */
const ask = (home: string, platform: NodeJS.Platform, waitMs: number, request: ControlRequest) =>
  askControlWithin(home, request, platform, waitMs).then((answer: unknown) => {
    if (typeof answer !== "object" || answer === null) throw new UnreadableAnswerError();
    return answer as ControlAnswer;
  });

export type ThisMacOptions = {
  /** The background engine's folder. There is no default: only a person's own launch names the real one. */
  home: string;
  /**
   * The person's home folder, where the engine's service and program link are looked for, and run
   * from. No default, as `home`.
   */
  personHome: string;
  /** The packaged app's launcher, which the engine's program is started through (`engineLauncher`). */
  helper?: string | undefined;
  /** What the person's login shell has for a service that isn't there yet (`askLoginShell`). */
  loginShell: Parameters<typeof engineProgram>[0]["loginShell"];
  /** The app's own engine's folder. */
  own: string;
  /** Where the notes of the engines joined are kept. */
  notes: string;
  /** The paired computers' store, which keeps this session with the others. */
  store: ComputerStore;
  /** Whether secure storage can seal a session now. */
  secure(): Promise<boolean>;
  /** The app's sockets (`dialSameComputer`), which open here only at the engine in `home`. */
  open: Dial;
  /** The name this device gives the engine. */
  deviceName: string;
  /** The version the app runs. */
  version: string;
  platform?: NodeJS.Platform;
  /** The system's own release, `release()`'s. */
  system?: string;
  now?: () => number;
  lookMs?: number;
  pairMs?: number;
  startMs?: number;
  serviceMs?: number;
  answersMs?: number;
  updateLookMs?: number;
  longRestartMs?: number;
  askMs?: number;
  /** The first wait before looking again; each one that finds it away doubles it, up to `RETRY_MAX_MS`. */
  retryFirstMs?: number;
};

/** What the app gives once it has started, for the person's presses. */
export type ThisMacHooks = {
  /**
   * Restarts Clawtrate as an update does, without the quit question: `working`, with nothing done,
   * while something goes on that it would end or lose (`restartHeld`), unless `anyway`, and
   * `sending` when that is only a message on its way; `quitting`, with nothing done, while it quits
   * anyway.
   */
  restart(anyway: boolean): "restarting" | "working" | "sending" | "quitting";
  /** The app's own engine's state, while it runs and is connected; else null. */
  own(): Pick<ClawtrateState, "bots" | "connections" | "engineWork"> | null;
  /**
   * Adds a computer by its setup link and, with `show`, switches to it, as a typed code does.
   * `waits`: told of its wait for a yes.
   */
  add(link: string, show: boolean, waits: Waits): Promise<OtherComputerAnswer>;
  /** Lists one by a session the app has there (`addKept`), and switches to nothing. */
  addKept(session: () => KeptComputer | null): Promise<boolean>;
};

/** The person's presses: each answers once it is done, and one runs at a time. */
export type ThisMacPress = {
  /** One look now; when that is enough, what a start would do follows. */
  look(): Promise<BackgroundEngineAnswer>;
  /** Joins it again. `sharing`: the person agreed to turn its sharing on. */
  connect(drawn: BackgroundEngineDrawn, sharing: boolean): Promise<BackgroundEngineAnswer>;
  /** Restarts on the app's own engine, and remembers that for this engine. */
  without(drawn: BackgroundEngineDrawn): Promise<BackgroundEngineAnswer>;
  /** Lets go of the app's session there and restarts on the app's own engine. */
  remove(drawn: BackgroundEngineDrawn): Promise<BackgroundEngineAnswer>;
  /** Starts the engine where it stopped, and answers once it does. */
  start(drawn: BackgroundEngineDrawn): Promise<BackgroundEngineAnswer>;
  /** Begins its update, and answers at once: where it stands is on the state from then on. */
  update(drawn: BackgroundEngineDrawn): Promise<BackgroundEngineAnswer>;
  /**
   * Turns on the one way in for phones the person was shown, and answers once it is on. The engine
   * is asked for it by name alone: which port or address is the engine's own to choose.
   */
  letIn(drawn: BackgroundEngineDrawn, way: LetInWay): Promise<BackgroundEngineAnswer>;
  /** Has the engine make a new key where its last one is gone or can't be read; else nothing changes. */
  newKey(drawn: BackgroundEngineDrawn): Promise<BackgroundEngineAnswer>;
  /** Begins going back to the version before, as `update` begins an update. `to`: the one shown. */
  back(drawn: BackgroundEngineDrawn, to: string | null): Promise<BackgroundEngineAnswer>;
  /** Turns its sharing off: every device there is let go, and this app with them. */
  sharingOff(drawn: BackgroundEngineDrawn): Promise<BackgroundEngineAnswer>;
};

export type ThisMac = {
  status(): HereStatus;
  madeForHere(code: string): boolean;
  retriesHere(via: string): boolean;
  /** What the windows are told of it (`ConnectionState.backgroundEngine`): none while there is none. */
  shown(): BackgroundEngine | undefined;
  /** Its id, once this start knows it: the computer listed with it is This Mac. */
  readonly engineId: string | null;
  /** `told` runs each time `shown` or `engineId` changes, in place of the one given before. */
  follow(told: () => void): void;
  /**
   * The windows' engine, in place of the app's own, which then isn't started: the background
   * engine, whether or not it answers now. Null when the app starts its own as ever.
   */
  engine: DesktopEngine | null;
  /** The paired computers' store for the rest of the app, without the one `engine` already is. */
  store: ComputerStore;
  /** `withOtherComputer`'s word that a computer was removed here, or its session ended there. */
  left(kept: KeptComputer, by: "here" | "there"): void;
  /** Once the app has started: until then, every press is refused. */
  attach(hooks: ThisMacHooks): void;
  press: ThisMacPress;
  /**
   * A screen's look as it opens: tells what it finds, and takes away an offer whose reason is gone.
   * It joins nothing, restarts nothing and asks for no code. Screens that ask meanwhile share it.
   */
  check(): Promise<void>;
  /**
   * Ends a join's wait for a yes there, if there is one: nothing is joined. Answers whether there
   * was one, once that join is over.
   */
  cancel(): Promise<boolean>;
  /**
   * Joins it with `link`, which it made for this Mac itself and whose key it has shown, for the app
   * open on it. `waits`: told of a wait for a yes, beside the card. `isPast`: whether its code has
   * run out.
   */
  enter(link: EngineLink, waits: Waits, isPast: () => boolean): Promise<OtherComputerAnswer>;
  /** The app quits: a wait for a yes ends, and settles once it is over there. */
  quit(): Promise<void>;
};

const listed = ([first, ...others]: KeptComputer[]): Computers | null =>
  first === undefined ? null : { ...first, ...(others.length === 0 ? {} : { others }) };

/** The offers Connect is pressed on: no secure storage is Try again's. */
const CONNECTS: ReadonlySet<HereOffer> = new Set([
  "device-removed",
  "computer-removed",
  "session-unreadable",
  "unfinished",
  "sharing-off",
  "opened-without",
  "let-in",
]);

const NOTE_OFFERS = {
  trying: "unfinished",
  joined: "session-unreadable",
  "removed-here": "computer-removed",
  "removed-there": "device-removed",
} as const satisfies Record<Note["session"], HereOffer>;

export async function openThisMac(options: ThisMacOptions): Promise<ThisMac> {
  const { home, store, open, deviceName, version } = options;
  const platform = options.platform ?? process.platform;
  const lookMs = options.lookMs ?? LOOK_MS;
  const pairMs = options.pairMs ?? PAIR_MS;
  const retryFirstMs = options.retryFirstMs ?? RETRY_FIRST_MS;
  const notes = joinNotes(options.notes, options.now);
  const removals = store.cancelled ?? cancelledDevices("", null);
  const status: HereStatus = { engine: { state: "no-answer" }, joined: false, offer: null };
  /** The engine this start is about, once known: another one in its place is never followed. */
  let engineId: string | null = null;
  const program = engineProgram({
    home,
    personHome: options.personHome,
    helper: options.helper,
    loginShell: options.loginShell,
  });
  /** What this Mac had of the engine's program at the last look. */
  let has = { updates: false, kept: null as string | null };
  /** An update there that goes on, or the last one seen here that failed. */
  let update: BackgroundEngineUpdate | null = null;
  /**
   * The one session there this module holds, out of the list the rest of the app gets: the app
   * opens on it, or the person opened without it, or it was made once the list was handed. Null:
   * it holds none, and any session there in the list is the list's. Until the start hands the list
   * over, the session the start found or made, which is the list's then unless the app opens on it.
   */
  let held: KeptComputer | null = null;
  /** The version found to speak another protocol: it isn't dialled or asked for a code again. */
  let unspoken: string | null = null;
  /**
   * Whether a listed computer may turn out to be this same engine, not known yet: the app's own
   * engine then starts, so that it never shows both as This Mac and in the list.
   */
  let unsure = false;

  /** Open without them, as the person chose: the session there is kept, out of the list. */
  let mark = notes.without();
  /** About this engine, or one that hasn't said which it is. */
  const markHere = (id = engineId) => mark !== null && (mark.engineId ?? id) === id;

  /** The app quits: nothing more is done. */
  let closed = false;
  const quit = new AbortController();
  /** A join's wait for a yes there; `ended`, how the last one ended, said on an `unfinished` offer. */
  let waitOn: JoinWait | null = null;
  /** Ends the wait for a yes there, while there is one. */
  let cancelWait: (() => void) | null = null;
  /** The last wait, for how it ended to be said of it; none since the last press. */
  let lastWait: JoinWait | null = null;
  /** Once every wait that was left is over there: only a quit waits for it. */
  let endings: Promise<unknown> = Promise.resolve();
  const waits: Waits = (wait) => {
    cancelWait = wait?.cancel ?? null;
    waitOn = wait?.join ?? null;
    lastWait = wait?.join ?? lastWait;
    tell();
  };
  const quitting = async () => {
    closed = true;
    quit.abort();
    await endings;
    await written();
    await withinRemovalWait(REVOKE_WAIT_MS, () => removals.flush());
  };
  /** The app opens on it, with no engine of its own. */
  let on = false;
  let told = () => {};
  let said = "";
  /** Tells the follower, when what it is told of changed. */
  const tell = () => {
    const now = JSON.stringify([shownOf(status, on, has, waitOn, update), engineId]);
    if (now === said) return;
    said = now;
    told();
  };

  /**
   * The store the rest of the app gets. The session this module holds (`held`) is left out of what
   * it reads and put back in all it writes. One change at a time. While the app opens on it, or
   * the person opened without it, the list waits for the start's look to find that session.
   */
  /** The rest of the app has the store: a session made from here on stays this module's. */
  let handed = false;
  /** Settles once the session kept from an earlier start is found, or there is none to find. */
  const searched = Promise.withResolvers<void>();
  /** The computers beside it, once read: a write never starts from none for want of a look. */
  let others: KeptComputer[] | null = null;
  let turn: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const done = turn.then(work);
    turn = done.catch(() => {});
    return done;
  };
  /**
   * Once every change to the list asked so far has landed or failed, those asked meanwhile too. A
   * quit waits no longer than for a removal: secure storage can wait on the person.
   */
  const written = () =>
    withinRemovalWait(REVOKE_WAIT_MS, async () => {
      let tail: Promise<unknown>;
      do {
        tail = turn;
        await tail;
      } while (tail !== turn);
    });
  const isHeld = ({ device }: KeptComputer) => device.id === held?.device.id;
  /** Sessions `keep` took out of the list since it was handed over: the rest may still have them. */
  const replaced = new Set<string>();
  const write = (list: KeptComputer[], requireSave = false) =>
    store.save(listed(held === null ? list : [...list, { ...held, current: false }]), requireSave);
  /** The live sessions at this engine that `list` has and `before` hadn't. */
  const newly = (list: KeptComputer[], before: KeptComputer[] | null) => {
    const was = new Set(before?.map((kept) => kept.device.id));
    return engineId === null
      ? []
      : list.filter(
          (kept) =>
            kept.engineId === engineId && kept.device.token !== "" && !was.has(kept.device.id),
        );
  };
  const shared: ComputerStore = {
    cancelled: removals,
    load: () =>
      inTurn(async () => {
        if (on || mark !== null) await searched.promise;
        others = listOf(await store.load()).filter((kept) => !isHeld(kept));
        return listed(others);
      }),
    save: (kept) =>
      inTurn(async () => {
        const next = listOf(kept).filter(({ device }) => !replaced.has(device.id));
        const live = newly(next, others);
        // This Mac in the list now: the session this module held is let go of in the same write.
        // The app open on it runs on that one, whatever the list holds.
        const gone = live.length > 0 && !on ? held : null;
        if (gone !== null) held = null;
        let saved = false;
        try {
          saved = await write(next);
        } finally {
          if (!saved && gone !== null) held = gone;
        }
        if (!saved) return saved;
        others = next;
        if (live.length > 0 && !on) listedAgain(live);
        // Unless it is the one listed (`listHeld`).
        if (gone !== null && !live.some(({ device }) => device.id === gone.device.id))
          void letGoOf(gone);
        return saved;
      }),
  };
  /**
   * Keeps `next` as this module's session there, or none, in place of `before`, beside the other
   * computers. Before the list is handed, in the file where `before` was, as any computer connected
   * again. When it can't be written, everything is as it was.
   */
  const keep = (next: KeptComputer | null, before: KeptComputer | null = held) =>
    inTurn(async () => {
      const out = (kept: KeptComputer) => isHeld(kept) || kept.device.id === before?.device.id;
      const all = (handed ? others : null) ?? listOf(await store.load());
      const list = all.filter((kept) => !out(kept));
      const was = { held, others };
      const given = handed;
      held = next;
      if (given) others = list;
      const at = all.findIndex(out);
      let saved = false;
      try {
        saved = await (given
          ? write(list, true)
          : store.save(
              listed(next === null ? list : list.toSpliced(at < 0 ? list.length : at, 0, next)),
              true,
            ));
      } finally {
        if (!saved) {
          // Unless the start said meanwhile that the session is the list's.
          if (held === next) held = was.held;
          others = was.others;
        }
      }
      if (saved && given && before !== null && !isHeld(before)) replaced.add(before.device.id);
      return saved;
    });

  /**
   * Takes `gone` out of the list, before it is handed, and answers `stays` as written; null when
   * that failed, and nothing changed. A name the person typed for one of `gone` goes to `stays`,
   * which keeps its own, in the same write.
   */
  const drop = (gone: KeptComputer[], stays: KeptComputer) =>
    inTurn(async () => {
      const ids = new Set(gone.map(({ device }) => device.id));
      const all = listOf(await store.load());
      const called = all.find(
        (kept) => ids.has(kept.device.id) && kept.called !== undefined,
      )?.called;
      const named = (kept: KeptComputer) =>
        kept.device.id === stays.device.id && kept.called === undefined && called !== undefined
          ? { ...kept, called }
          : kept;
      const list = all.filter(({ device }) => !ids.has(device.id)).map(named);
      if (!(await store.save(listed(list)))) return null;
      return list.find(({ device }) => device.id === stays.device.id) ?? stays;
    }).catch(() => null);

  /** The person added this engine (`live`), with a setup link or by another address. */
  const listedAgain = (live: KeptComputer[]) => {
    const here = live.some((kept) => isLoopback(kept.host));
    if (mark !== null && notes.clearWithout()) mark = null;
    status.offer = here ? null : "added-elsewhere";
    status.joined = here;
    tell();
  };

  const left = (kept: KeptComputer, by: "here" | "there") => {
    if (kept.engineId === undefined || !ENGINE_ID.test(kept.engineId)) return;
    // The same engine listed by another address: the session the app is open on there goes on. One
    // in the list isn't told apart by its device, which a new code may have replaced.
    if (held !== null && held.engineId === kept.engineId && !isHeld(kept)) return;
    const removed = by === "here" ? "removed-here" : "removed-there";
    // Whatever its address, it isn't joined by itself after this, should it be this Mac's.
    const before = notes.read(kept.engineId);
    const here =
      kept.engineId === engineId ||
      isLoopback(kept.host) ||
      (before !== null && before.elsewhere !== true);
    notes.set(kept.engineId, removed, here ? {} : { elsewhere: true });
    if (kept.engineId !== engineId) return;
    status.joined = false;
    status.offer = NOTE_OFFERS[removed];
    tell();
  };

  /** A code's one try ended with nothing joined, `refused`: how a wait for a yes ended is said. */
  const unfinished = (refused: OtherComputerAnswer) => {
    status.offer = "unfinished";
    // With nobody there to say yes no wait started, so none was told.
    if (refused.kind === "not-let-in")
      lastWait = { ...(lastWait ?? { expiresAt: 0 }), ended: refused.ended };
    waitOn = refused.kind === "not-let-in" ? lastWait : null;
  };

  /** Puts back the note an engine had, or none. */
  const noteBack = (id: string, was: Note | null) =>
    was === null
      ? notes.release(id)
      : notes.set(id, was.session, {
          ...(was.device !== undefined && { device: was.device }),
          ...(was.elsewhere && { elsewhere: true }),
        });

  /** A link given to join with, who else is told of its wait, and why it joined nothing. */
  type Given = {
    link: EngineLink;
    waits: Waits;
    isPast: () => boolean;
    refused?: OtherComputerAnswer;
  };
  /**
   * Joins the engine a look found open, once ever; what stands in the way is on `status`. `before`:
   * this device's session there for an address the engine has since left, which the new one takes
   * the place of, with its name, unless the engine doesn't have that device any more.
   */
  const join = async (
    found: Extract<Look, { state: "open" }>,
    before: KeptComputer | null,
    /**
     * The person pressed Connect; `agreed`: on the button that turns sharing on. `given`: with a
     * link it made, whose code is used in place of one asked for; `refused`, why that joined nothing.
     */
    pressed?: { agreed: boolean; given?: Given },
  ): Promise<void> => {
    const given = pressed?.given;
    const id = found.engineId;
    // Asked again, since the sealed list may have waited on the person: a code turns sharing on.
    const still = await lookAt(home, platform, lookMs);
    if (still.state !== "open" || still.engineId !== id)
      return void (status.engine = { state: "no-answer" });
    // Turned off since the press looked: what was pressed was for sharing that is on.
    if (!still.sharing && pressed?.agreed !== true)
      return void (pressed ? (status.engine = still) : (status.offer = "sharing-off"));
    const answer: ControlAnswer | null = given
      ? { ok: true, code: given.link.code, port: still.port, engineId: id }
      : await ask(home, platform, lookMs, { request: "code", host: null }).catch(() => null);
    if (answer === null) return void (status.engine = { state: "no-answer" });
    const { code, port } = answer;
    if (!answer.ok || typeof code !== "string") {
      const as = closedAs(answer);
      if (as.state !== "none") status.engine = as;
      return;
    }
    // Making it turned sharing on.
    status.engine = { ...still, sharing: true };
    // Started again meanwhile, as another engine or elsewhere: the next look finds it.
    if (closed || answer.engineId !== id || port !== found.port) return;
    // Before the code is used, so no later start uses another, whatever becomes of this one.
    const was = notes.read(id);
    if (!(before === null && !pressed ? notes.claim(id) : notes.set(id, "trying")))
      return void (status.offer = "unfinished");
    // What it said before: a press that took nothing leaves the person's reason as it was.
    const giveBack = () => noteBack(id, was);
    const host = given?.link.host ?? `127.0.0.1:${found.port}`;
    const outcome = await pairByCode({
      via: given && engineUrl(host),
      removals,
      key: given?.link.key,
      open: (url, _, key = given?.link.key) => open(url, { engineId: id }, key),
      deviceName,
      joinWaitMs: pairMs,
      url: engineUrl(host),
      code,
      name: deviceName,
      expired: () => given?.isPast() ?? false,
      // This Mac's own background engine, by the id its control socket gave.
      here: true,
      quit: quit.signal,
      waits: (wait) => {
        waits(wait);
        given?.waits(wait);
      },
      way: "here",
      leaves: (left) => (endings = Promise.all([endings, left])),
      revokeWaitMs: REVOKE_WAIT_MS,
    });
    if ("refused" in outcome) {
      const { refused } = outcome;
      if (given) given.refused = refused;
      // Cancelled by the person who pressed Connect: their reason stays as it was.
      if (refused.kind === "cancelled" && pressed && !closed) return void giveBack();
      const mismatch = outcome.error?.code === "PROTOCOL_MISMATCH";
      if (mismatch || outcome.refused.kind === "unreachable") {
        // It never took the code: nothing was joined, and a later start may still.
        giveBack();
        if (mismatch) unspoken = found.version;
        status.engine = mismatch ? unspokenAs(found.version, version) : { state: "no-answer" };
      } else unfinished(refused);
      return;
    }
    const { device, client } = outcome;
    const letGo = async () => {
      if (device.id !== before?.device.id) return outcome.discard();
      outcome.kept();
      client.stop();
    };
    if (before !== null) {
      // A replacement has no reconnect to answer a read that was cut off.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const devices = await Promise.race([
        client.readNow("devices.list", {}),
        new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), pairMs))),
      ]).catch(() => null);
      clearTimeout(timer);
      if (devices === null) {
        // The one try, whose device may have stayed there: the person chooses whether to try again.
        status.offer = "unfinished";
        return letGo();
      }
      // The rest of the app has the session before in its list now: a later start does this.
      // A press goes on, and Clawtrate restarts on the new one.
      if (!pressed && before !== held) {
        giveBack();
        return letGo();
      }
      // Not there any more: a press takes its place all the same.
      if (!pressed && !(devices as { id: string }[]).some((each) => each.id === before.device.id)) {
        left(before, "there");
        // Beside the app's own bots it stays listed, not connected, as any computer does then.
        await keep(empty ? null : endedOf(before), before).catch(() => false);
        held = null;
        return letGo();
      }
    }
    const kept: KeptComputer = {
      name: null,
      current: false,
      // The same computer in the list, by its id and the person's name for it.
      ...(before !== null && { ...before, id: idOf(before) }),
      host,
      device,
      engineId: id,
    };
    const saved = outcome.engineId === id && (await keep(kept, before).catch(() => false)) === true;
    if (!saved) {
      // A session nobody could use again is let go of, so the engine lists no device for it.
      status.offer = "unfinished";
      return letGo();
    }
    outcome.kept();
    notes.set(id, "joined", given ? {} : { device: device.id });
    status.joined = true;
    status.offer = null;
    if (before === null) return client.stop();
    // Kept, so the one before it is let go of there.
    await revokeDevice(client, [before.device.id], REVOKE_WAIT_MS);
  };

  /** Looks, and the person's presses, one at a time. */
  let looks: Promise<unknown> = Promise.resolve();
  /** The one under way. */
  let underWay: Promise<unknown> = looks;
  const inLook = <T>(work: () => Promise<T>): Promise<T> => {
    const done = looks.then(() => {
      const now = work();
      underWay = now.catch(() => {});
      return now;
    });
    looks = done.catch(() => {});
    return done;
  };
  type Open = Extract<Look, { state: "open" }>;
  /** What a look does with an engine it may join by itself: joins it, unless told otherwise. */
  type Joins = ((found: Open) => Promise<void>) | null;
  /** One look, and what follows from it: the session there is, a join, or an offer. */
  const step = (joins?: Joins): Promise<void> => inLook(() => looked(joins).finally(tell));
  /** Looks, and puts what it found on `status.engine`: null for another engine in its place. */
  const seen = async () => {
    const found = await lookAt(home, platform, lookMs);
    const launcher = program.there();
    const service = program.service();
    const installed = launcher && service === "own";
    const updates = installed && !(found.state === "held" && found.stays === true);
    has = { updates, kept: updates && found.state === "held" ? program.kept() : null };
    const known = engineId ?? notes.latest()?.engineId ?? null;
    if (found.state === "none")
      status.engine =
        // The app open on it knows it is there, though it never said which it is.
        known === null && !on
          ? { state: "none" }
          : found.folder
            ? {
                state: "stopped",
                service: service === "own",
                launcher: launcher && service !== "other",
              }
            : { state: "gone" };
    else if (found.state === "open" && engineId !== null && found.engineId !== engineId) {
      status.engine = { state: "gone" };
      return null;
    } else
      status.engine =
        found.state === "open" && found.version === unspoken
          ? unspokenAs(found.version, version)
          : found;
    if (update !== null && !updating() && !failsOver(update, status.engine)) update = null;
    // One that failed while Clawtrate wasn't open.
    if (update === null && has.updates && status.engine.state === "too-old") {
      const last = program.ended(Date.now() - TOLD_MS);
      // Going back isn't an update: it has nothing to say here.
      const failed = last && last.back !== true && updateWhy(last, status.engine.version);
      if (failed && !NOT_LATER.has(failed.why!)) update = failed;
    }
    // One begun by an earlier start of Clawtrate, or by hand.
    if (installed && !updating() && UPDATES_OVER.has(status.engine.state) && program.updating())
      follow(null);
    tell();
    return { found, known };
  };
  const localRoutes = (port: number) =>
    [
      engineUrl(`127.0.0.1:${port}`),
      engineUrl(`localhost:${port}`),
      engineUrl(`[::1]:${port}`),
    ] as const;
  const retryHere = ({ engineId: id, port }: Open) => {
    // A supplied code can bind the session to the exact Host. Only the control socket's
    // current port is safe to dial. The app's own codes work at any port of this engine.
    const routes = localRoutes(port);
    return withinRemovalWait(
      REVOKE_WAIT_MS,
      (signal) =>
        removals.retry(
          id,
          (key, via) => open(via ?? routes[0], { engineId: id }, key),
          REVOKE_WAIT_MS,
          signal,
          undefined,
          [undefined, ...routes],
        ),
      quit.signal,
    );
  };
  const looked = async (joins: Joins = (found) => join(found, null)): Promise<void> => {
    const both = await seen();
    if (both === null || closed) return;
    const { found, known } = both;
    if (status.offer !== null) {
      // Enter link and Connect look once, then kick the client without another look. A late
      // yes can still be on its way. Let the press proceed while that removal finishes.
      if (joins === null && found.state === "open") {
        const retry = endings.then(() => retryHere(found));
        if (removals.full) await retry;
      }
      return;
    }
    const id = found.state === "open" ? found.engineId : known;
    if (id === null) {
      if (mark !== null && mark.engineId === null) return void (status.offer = "opened-without");
      // It doesn't say which it is yet: any computer listed may be it.
      if (handed || status.engine.state === "none") return;
      unsure = true;
      unsure = await store.load().then(
        (kept) => kept !== null,
        () => true,
      );
      return;
    }
    engineId = id;
    if (found.state === "open") {
      await retryHere(found);
      if (closed) return;
    }
    /** This app's session there: the one this module holds, else the one the list has. */
    let session = held;
    if (session === null) {
      unsure = !handed && notes.read(id) === null;
      const all = listOf(await store.load().catch(() => null));
      unsure = false;
      const its = all.filter((kept) => kept.engineId === id);
      const live = its.filter((kept) => kept.device.token !== "");
      const here = live.filter((kept) => isLoopback(kept.host));
      // The one kept out of the list when the person opened without it, if that was about this one.
      const without = markHere(id)
        ? here.find(({ device }) => device.id === mark!.device)
        : undefined;
      const inList = here.filter((kept) => kept !== without);
      // This Mac was listed since, with a setup link: nothing is kept out of the list any more,
      // once the list says so. Until then the choice stays, and so does the session it kept.
      const out =
        inList.length > 0 &&
        markHere(id) &&
        (without === undefined || (await keep(null, without).catch(() => false)));
      if (out) {
        forgetWithout();
        if (without !== undefined) void letGoOf(without);
      }
      // The one the app's own code made stays before any other: it is for this Mac at any port.
      const { device: made } = notes.read(id) ?? {};
      const listedOne = inList.find(({ device }) => device.id === made) ?? inList[0];
      session = (out || !markHere(id) ? listedOne : undefined) ?? without ?? null;
      // One engine is one computer, whatever address it was added by: the others there go, once it
      // is open to end their sessions.
      const extra =
        session === null || session === without
          ? []
          : live.filter((kept) => kept !== session && kept !== without);
      const merges = !handed && found.state === "open" && extra.length > 0;
      const stays = merges && session !== null ? await drop(extra, session) : null;
      if (stays !== null) {
        session = stays;
        for (const kept of extra) void letGoOf(kept);
      }
      // One another engine's answer ended says nothing of a removal at this one.
      if (session === null && (live.length > 0 || its.some((kept) => kept.replaced)))
        return void (status.offer = "added-elsewhere");
      // Kept in the list as not connected: its session here ended.
      if (session === null && its.length > 0) return void (status.offer = "device-removed");
    }
    if (markHere(id)) {
      // About this engine, now that it says which it is.
      if (mark!.engineId === null && notes.setWithout(id, mark!.device))
        mark = { ...mark, engineId: id };
      if (session !== null) held = session;
      searched.resolve();
      return void (status.offer = "opened-without");
    }
    // The start's, until it hands the list over; after, only the app open on it holds one.
    if (session !== null && (!handed || on)) held = session;
    searched.resolve();
    const note = notes.read(id);
    if (session !== null) {
      status.joined = true;
      const { host } = session;
      if (found.state === "open" && new URL(engineUrl(host)).port !== String(found.port))
        return moved(found, session);
      // One the person paired by a typed code counts as joined too.
      if (note?.session !== "joined") notes.set(id, "joined");
      return;
    }
    const removed = note?.session === "removed-here" || note?.session === "removed-there";
    if (!removed && !(await options.secure().catch(() => false)))
      return void (status.offer = "no-secure-storage");
    if (note !== null) return void (status.offer = NOTE_OFFERS[note.session]);
    if (found.state !== "open" || found.version === unspoken) return;
    // No code is asked for and nothing is noted, so a start once sharing is on joins.
    if (!found.sharing) return void (status.offer = "sharing-off");
    await joins?.(found);
  };

  /** The engine it has a session at listens at another port than the session's address says. */
  const moved = async (
    found: Extract<Look, { state: "open" }>,
    before: KeptComputer,
  ): Promise<void> => {
    // In the list of the rest of the app: the next start does it.
    if (before !== held) return;
    const note = notes.read(found.engineId);
    // The app's own code named no address, so the engine lets that session in where it listens now.
    if (note?.device === before.device.id) {
      const here = { ...before, host: `127.0.0.1:${found.port}` };
      // Not kept, it is still where the engine listens now: this start opens on it there.
      if (!(await keep(here).catch(() => false)) && held === before) held = here;
      return;
    }
    // A typed code's session is for its one address. A new one takes its place, by one try.
    if (note?.session === "trying") return void (status.offer = "unfinished");
    if (found.version === unspoken) return;
    if (!found.sharing) return void (status.offer = "sharing-off");
    await join(found, before);
  };

  // The person's presses (`ThisMacPress`), which only the app's own page sends. Each looks first,
  // and does nothing when what the screen drew isn't so any more.
  let hooks: ThisMacHooks | null = null;
  let pressing = false;
  /** The app open on it: its connection connects now, if it can (`followed`). */
  let kick: (() => Promise<void>) | null = null;
  /** How a press ended; `not-offered`: what was drawn offers no such button. */
  type Done =
    | Exclude<BackgroundEngineAnswer["kind"], "busy" | "refused" | "not-started" | "not-let-in">
    | "not-offered"
    | Extract<BackgroundEngineAnswer, { kind: "not-started" | "not-let-in" }>;
  const pressed = async (
    work: (hooks: ThisMacHooks) => Promise<Done>,
  ): Promise<BackgroundEngineAnswer> => {
    const busy = closed
      ? "quitting"
      : hooks === null
        ? "starting"
        : pressing || cancelWait !== null
          ? "pressing"
          : null;
    if (busy !== null) return { kind: "busy", message: BACKGROUND_ENGINE_SAYS[busy] };
    pressing = true;
    lastWait = null;
    try {
      const kind = await work(hooks!);
      if (typeof kind === "object") return kind;
      return kind === "not-offered"
        ? { kind: "refused", message: BACKGROUND_ENGINE_SAYS["not-offered"] }
        : { kind };
    } finally {
      pressing = false;
      tell();
    }
  };
  let checking: Promise<void> | null = null;
  const check = (): Promise<void> => {
    // One look at a time, and the one that waits for a yes may take minutes: it tells what is so.
    if (cancelWait !== null) return Promise.resolve();
    return (checking ??= inLook(async () => {
      await seen();
      if (status.offer === "sharing-off" && status.engine.state === "open" && status.engine.sharing)
        status.offer = null;
      if (status.offer === "no-secure-storage" && (await options.secure().catch(() => false)))
        status.offer = null;
    }).finally(() => {
      checking = null;
      tell();
    }));
  };
  /**
   * A press's look: it joins no engine the app holds no session with. A session from a typed code,
   * whose engine has moved to another port, is made anew there as at a start (`moved`), while sharing
   * is on: only that way can the press reach the engine, and Remove let go of the device.
   */
  const refreshed = () => inLook(() => looked(null).finally(tell));
  const drawnNow = (drawn: BackgroundEngineDrawn) => {
    const now = shownOf(status, on, has, waitOn, update);
    return now?.state === drawn.state && now.offer === drawn.offer && now.app === drawn.app;
  };
  /** The app's own engine holds nothing, as `holdsNothing` read it, and nothing came since. */
  const ownEmpty = ({ own }: ThisMacHooks) => {
    if (!empty || on) return empty;
    const state = own();
    return (
      state !== null &&
      state.bots.length === 0 &&
      (state.connections?.accounts.length ?? 0) === 0 &&
      // The last bot a move takes is gone from the list before the move is done with it.
      state.engineWork?.move?.state !== "moving"
    );
  };
  /** A press joined nothing. How a wait for a yes ended is on the state; a Cancel has nothing to say. */
  const notJoined = (): Done => (lastWait === null ? "failed" : "changed");
  /** Clawtrate was asked to restart, and does. */
  let restarting = false;
  const restarted = ({ restart }: ThisMacHooks, anyway = false): Done => {
    const said = restart(anyway);
    if (said === "restarting") restarting = true;
    return said === "working" || said === "sending" ? said : "done";
  };
  /** The one listing of the session held here that runs, if one does. */
  let listing: Promise<boolean> | null = null;
  /**
   * Gives the list the session this module holds (`shared`), where the engine listens now: whether
   * it is there. The app's own code made it, so it is for this Mac at any port.
   */
  const listHeld = ({ addKept }: ThisMacHooks) =>
    (listing ??= addKept(() => {
      const { engine: now } = status;
      return held && now.state === "open" ? { ...held, host: `127.0.0.1:${now.port}` } : held;
    })
      .catch(() => false)
      // Added with a setup link meanwhile, that one is there in its place.
      .then((added) => added || held === null)
      .finally(() => (listing = null)));
  /** A connection of its own by a session of this app's there, on its way. */
  const dialled = (kept: KeptComputer) => {
    const client = createEngineClient({
      device: kept.device,
      open: (url) => open(url, kept),
      here: true,
      reconnect: false,
    });
    // One the app's own code made is for this Mac at any port; a typed code's, for its address.
    const now = status.engine;
    const ours =
      kept.engineId !== undefined && notes.read(kept.engineId)?.device === kept.device.id;
    const host =
      ours && now.state === "open" && now.engineId === kept.engineId
        ? `127.0.0.1:${now.port}`
        : kept.host;
    void client.connect({ url: engineUrl(host) });
    return client;
  };
  /**
   * Lets go of a session of this app's there: the device asks for its own removal, and for that of
   * the earlier sessions it was still to end, as the list's Remove does.
   */
  const letGoOf = (kept: KeptComputer) =>
    revokeDevice(dialled(kept), [...(kept.toEnd ?? []), kept.device.id], REVOKE_WAIT_MS);
  /** Whether the engine ended the session held here meanwhile: said then, as any that ended there. */
  const endedThere = async () => {
    const kept = held!;
    const client = dialled(kept);
    const settled = Promise.withResolvers<void>();
    const timer = setTimeout(settled.resolve, REVOKE_WAIT_MS);
    const check = () =>
      ["connected", "error"].includes(client.state.connection.status) && settled.resolve();
    const stop = client.store.subscribe(check);
    check();
    await settled.promise;
    clearTimeout(timer);
    stop();
    const ended = client.state.connection.error?.code === DEVICE_SESSION_ENDED;
    client.stop();
    if (ended) {
      left(kept, "there");
      await keep(null).catch(() => {});
    }
    return ended;
  };
  /**
   * What follows a join, with the session this module holds. Beside bots of the app's own it is
   * listed, and the app stays where the person is. With none, Clawtrate restarts on it, but never by
   * itself once the join waited for a yes (`lastWait`): the person may have begun anything since. The
   * session is then kept for Connect (`let-in`, pressed: `letIn`) or, for the app open on it,
   * connected. So it is while something goes on that a restart would end or lose.
   */
  const goOn = async (given: ThisMacHooks, letIn = false): Promise<Done> => {
    if (!ownEmpty(given)) {
      if (await listHeld(given)) return "done";
      status.offer = "let-in";
      return letIn ? "failed" : "changed";
    }
    if (letIn && (await endedThere())) return "changed";
    const said = letIn || lastWait === null ? restarted(given) : "changed";
    if (said === "done") return said;
    if (on) await kick?.();
    else status.offer = "let-in";
    return letIn ? said : "changed";
  };
  const forgetWithout = () => {
    if (mark !== null && notes.clearWithout()) mark = null;
    return mark === null;
  };
  /** This app's session there that the list has, at this Mac's own address. */
  const listedHere = async () =>
    listOf(await store.load().catch(() => null)).find(
      (kept) =>
        kept.engineId === engineId &&
        kept.device.token !== "" &&
        isLoopback(kept.host) &&
        !isHeld(kept),
    ) ?? null;

  let adding: string | undefined;
  /**
   * Beside the app's own bots: a code there for this Mac itself, added as a typed code is, which
   * switches to it unless it waited for a yes. A session kept when the person opened without it is
   * let go of once it is.
   * One listed for an address the engine has left is the one the list replaces.
   */
  const list = async (found: Open, agreed: boolean, { add }: ThisMacHooks, show = true) => {
    const id = found.engineId;
    // Asked right before the code, which turns sharing on.
    const now = await lookAt(home, platform, lookMs);
    if (now.state !== "open" || now.engineId !== id) return false;
    if (!now.sharing && !agreed) return (void (status.engine = now), false);
    const was = notes.read(id);
    if (!notes.set(id, "trying")) return false;
    const answer = await ask(home, platform, lookMs, { request: "code", host: null }).catch(
      () => null,
    );
    const code = answer?.code;
    if (answer?.ok !== true || typeof code !== "string" || answer.engineId !== id) {
      noteBack(id, was);
      return false;
    }
    status.engine = { ...now, sharing: true };
    let added: OtherComputerAnswer | null;
    adding = code;
    try {
      added = await add(engineLink(`127.0.0.1:${now.port}`, code), show, waits).catch(() => null);
    } finally {
      adding = undefined;
    }
    if (added?.kind !== "connected" && added?.kind !== "added" && added?.kind !== "connecting") {
      // The engine may have taken the code: one try, as a start's that ended so.
      // One cancelled is a try all the same, unless there was a reason before: that one stays.
      if (
        added?.kind === "used" ||
        added?.kind === "not-let-in" ||
        (added?.kind === "cancelled" && (was === null || closed))
      )
        unfinished(added);
      else noteBack(id, was);
      return false;
    }
    // The list's write let go of the session this module held there (`shared`).
    const listed = await listedHere();
    notes.set(id, "joined", listed === null ? {} : { device: listed.device.id });
    forgetWithout();
    status.offer = null;
    status.joined = true;
    return true;
  };

  /**
   * Beside the app's own engine: one that is starting is looked at again, with the waits the app
   * open on it uses, until it opens, stops or is held. Opened and never joined, it is joined as a
   * start would, beside the app's own bots: into the list, with no switch. With none of the app's
   * own, a start opens on it and waits there (`followed`); here it is only told.
   */
  let rising: ReturnType<typeof setTimeout> | undefined;
  let risen = 0;
  const joinsBeside = async (found: Open) => {
    if (hooks !== null && !ownEmpty(hooks)) await list(found, false, hooks, false);
  };
  const whileStarting = () => {
    clearTimeout(rising);
    if (on || closed || status.engine.state !== "starting") return;
    rising = setTimeout(
      () => void step(joinsBeside).finally(whileStarting),
      Math.min(retryFirstMs * 2 ** risen++, RETRY_MAX_MS),
    );
    rising.unref?.();
  };

  /** The engine is back, or may be: what follows is what follows any look that finds it. */
  const cameBack = async () => {
    await step(on ? undefined : joinsBeside);
    if (on) return void (await kick?.());
    risen = 0;
    whileStarting();
  };

  function updating() {
    return update !== null && update.state !== "failed";
  }
  /**
   * Follows an update until it is over, beside every press: `ran`, what the one begun here answers;
   * null for one begun elsewhere, which is over once nothing holds its program. `back`: it goes back
   * to the version before.
   */
  function follow(ran: Promise<Said> | null, back = false) {
    const goes = back ? { back: true as const } : {};
    const begun = Date.now();
    /** Since when the engine is away; null while it answers. */
    let since = AWAY.has(status.engine.state) ? begun : null;
    const runs = (): BackgroundEngineUpdate => {
      if (since === null || back) return { state: "running", ...goes };
      const long = Date.now() - since >= (options.longRestartMs ?? LONG_RESTART_MS);
      return { state: "running", restarting: true, ...(long && { long: true as const }) };
    };
    update = runs();
    const going = { said: null as Said | null };
    void ran?.then((said) => (going.said = said));
    const rest = () =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, options.updateLookMs ?? UPDATE_LOOK_MS);
        timer.unref?.();
        void ran?.then(() => (clearTimeout(timer), resolve()));
      });
    void (async () => {
      for (;;) {
        const answer = await ask(home, platform, lookMs, { request: "status" }).catch(() => null);
        if (closed) return;
        if (going.said !== null || (ran === null && !program.updating())) break;
        // While its bots work, the update waits with its restart.
        const waits = answer?.ok === true && answer.turnsRunning === true;
        const away = answer === null || AWAY.has(closedAs(answer).state);
        since = away ? (since ?? Date.now()) : null;
        update = waits ? { state: "waiting", ...goes } : runs();
        tell();
        await rest();
        if (closed) return;
      }
      const said = going.said ?? program.ended(begun) ?? {};
      // Another run has the program: that one is followed, not this one that did nothing.
      if (said.refused === "busy" && program.updating()) return follow(null);
      await inLook(() => seen()).catch(() => {});
      const { engine: now } = status;
      // Back on a version too old for this app, there is only its update to offer.
      update = null;
      if (now.state === "held" && back) update = { ...updateWhy(said, now.version), ...goes };
      if (now.state === "too-old" && !back && said.back !== true)
        update = updateWhy(said, now.version);
      tell();
      await cameBack();
    })().catch(() => {});
  }

  /** Turns `way` on at the engine `id`, while that engine says no phone can reach it. */
  const phonesLetIn = async (id: string, way: LetInWay): Promise<Done> => {
    const failed: Done =
      way === "tailscale"
        ? { kind: "not-let-in", tailscale: "refused" }
        : { kind: "not-let-in", wifi: { kind: "failed" } };
    const said = await ask(home, platform, lookMs, { request: "status" }).catch(() => null);
    if (said?.ok !== true) return failed;
    const ways = said as Parameters<typeof phonesOut>[0];
    if (said.engineId !== id || !phonesOut(ways)) return "changed";
    // Tailscale is asked for whatever the engine's last look said: it looks again itself, and says
    // why where it still can't.
    if (way === "wifi" && ways.lan?.on !== false) return "changed";
    const waitMs = options.askMs ?? ASK_MS[way];
    try {
      if (way === "wifi") {
        const on = await ask(home, platform, waitMs, { request: "lan-on" });
        if (on.ok) return "done";
        return { kind: "not-let-in", wifi: wifiProblem(new EngineRefusal(String(on.reason))) };
      }
      const on = await ask(home, platform, waitMs, { request: "tunnel-on" });
      if (!on.ok) return failed;
      const there = tunnelHost(on);
      return "host" in there ? "done" : { kind: "not-let-in", tailscale: there.reason };
    } catch (error) {
      // Nothing of the error. With no answer in time it may still come on: the state then says so.
      return way === "tailscale" && error instanceof NoAnswerError
        ? { kind: "not-let-in", tailscale: "slow" }
        : failed;
    }
  };

  /** From macOS 13 on, Login Items lists what runs in the background, and switches it off. */
  const loginItems = Number.parseInt(options.system ?? release(), 10) >= 22 ? true : undefined;
  /** The program that starts the engine, while it runs: a press after one that took long waits on. */
  let starting: Promise<Said> | null = null;
  const started = async (): Promise<Done> => {
    const ran = (starting ??= program.start().finally(() => (starting = null)));
    let late: ReturnType<typeof setTimeout> | undefined;
    const said = await Promise.race([
      ran,
      new Promise<null>((resolve) => {
        late = setTimeout(() => resolve(null), options.serviceMs ?? SERVICE_MS);
      }),
    ]);
    clearTimeout(late);
    const failed = said === null ? { why: "slow" as const } : startWhy(said);
    const until = Date.now() + (failed === null ? (options.answersMs ?? ANSWERS_MS) : 0);
    for (;;) {
      await refreshed();
      // Whatever the program said, it runs.
      if (status.engine.state !== "stopped") break;
      // An update began just before, which starts it itself.
      if (closed || updating()) return "changed";
      if (Date.now() >= until) {
        const why = failed ?? { why: "no-answer" as const };
        const items = why.why === "failed" || why.why === "no-answer";
        return {
          kind: "not-started",
          ...why,
          ...(items && loginItems && program.namesApp() && { loginItems }),
        };
      }
      await new Promise((resolve) => setTimeout(resolve, ANSWER_LOOK_MS));
    }
    await cameBack();
    return "done";
  };

  const press: ThisMacPress = {
    look: () =>
      pressed(async (given) => {
        // What a start would do: every reason is read again. Let in after a wait, it stays so: only
        // Connect restarts Clawtrate then.
        const letIn = status.offer === "let-in";
        status.offer = null;
        let joinable = null as Open | null;
        // Open on it, it joins as its start does; beside the app's own engine, that is below.
        const joins = on ? undefined : async (found: Open) => void (joinable = found);
        await inLook(() => looked(joins).finally(tell));
        if (on) return (void (await kick?.()), "done");
        if (joinable === null) {
          // A session made once the list was handed is in no list, and needs no code.
          if (held === null || mark !== null || restarting || status.offer !== null) return "done";
          if (status.engine.state === "open" && !(letIn && ownEmpty(given))) return goOn(given);
          return (void (status.offer = "let-in"), "done");
        }
        if (!ownEmpty(given))
          return (await inLook(() => list(joinable!, false, given))) ? "done" : notJoined();
        // The next start joins it by itself; while something goes on here, this press does.
        const said = restarted(given);
        if (said === "done") return said;
        await inLook(() => join(joinable!, null));
        return status.joined ? goOn(given) : notJoined();
      }),
    connect: (drawn, agreed) =>
      pressed(async (given) => {
        await refreshed();
        if (!drawnNow(drawn)) return "changed";
        const { engine: now, offer } = status;
        if (now.state !== "open" || offer === null || !CONNECTS.has(offer)) return "not-offered";
        if (!now.sharing && !agreed) return "sharing-off";
        if (!(await options.secure().catch(() => false))) {
          status.offer = "no-secure-storage";
          return "changed";
        }
        const failed = (): Done =>
          status.engine.state === "open" && !status.engine.sharing && !agreed
            ? "sharing-off"
            : notJoined();
        // Let in before: that session, whatever the app holds by now. Sharing turned off ended it.
        const letIn = held !== null && offer === "let-in" && now.sharing;
        if (!letIn && !ownEmpty(given))
          return (await inLook(() => list(now, agreed, given))) ? "done" : failed();
        // The session kept when the person opened without it: no code, and nothing turned on.
        if (!letIn && !(held !== null && offer === "opened-without" && now.sharing)) {
          // One for an address the engine has left: the new one takes its place, and its name.
          const before = held ?? (await listedHere());
          await inLook(() => join(now, before, { agreed }));
          if (!status.joined) return failed();
        }
        if (!forgetWithout()) return "failed";
        status.offer = null;
        status.joined = true;
        return goOn(given, letIn);
      }),
    without: (drawn) =>
      pressed(async (given) => {
        await refreshed();
        if (!drawnNow(drawn)) return "changed";
        if (!on) return "not-offered";
        // Written first: the next start opens on the app's own engine whatever happens after.
        const device = held?.device.id;
        if (!notes.setWithout(engineId, device)) return "failed";
        mark = { engineId, ...(device !== undefined && { device }) };
        status.offer = "opened-without";
        return restarted(given, true);
      }),
    remove: (drawn) =>
      pressed(async (given) => {
        await refreshed();
        if (!drawnNow(drawn)) return "changed";
        const kept = held;
        const id = engineId;
        if (!on || kept === null || id === null) return "not-offered";
        const was = notes.read(id);
        // Written first, so no start joins it by itself again, whatever happens after.
        if (!notes.set(id, "removed-here")) return "failed";
        if (!(await keep(null).catch(() => false))) {
          noteBack(id, was);
          return "failed";
        }
        status.joined = false;
        status.offer = "computer-removed";
        tell();
        await letGoOf(kept);
        return restarted(given, true);
      }),
    start: (drawn) =>
      pressed(async () => {
        await refreshed();
        // Stopped for a moment by the restart of an update there: that starts it again.
        if (!drawnNow(drawn) || updating()) return "changed";
        const { engine: now } = status;
        return now.state === "stopped" && now.launcher ? started() : "not-offered";
      }),
    update: (drawn) =>
      pressed(async () => {
        await refreshed();
        if (!drawnNow(drawn) || updating()) return "changed";
        if (status.engine.state !== "too-old" || !has.updates) return "not-offered";
        follow(program.update());
        return "done";
      }),
    letIn: (drawn, way) =>
      pressed(async () => {
        await refreshed();
        if (!drawnNow(drawn)) return "changed";
        const { engine: now, offer } = status;
        if (now.state !== "open" || offer !== null) return "not-offered";
        return phonesLetIn(now.engineId, way);
      }),
    newKey: (drawn) =>
      pressed(async () => {
        await refreshed();
        if (!drawnNow(drawn)) return "changed";
        const { engine: now, offer } = status;
        if (now.state !== "open" || offer !== null) return "not-offered";
        const waitMs = options.askMs ?? ASK_MS.key;
        const said = await ask(home, platform, waitMs, { request: "key-renew" }).catch(() => null);
        if (said?.ok !== true) return "failed";
        // The command that would move the old key by hand: the app runs none, and shows none.
        return "byHand" in said ? "old-key" : "done";
      }),
    back: (drawn, to) =>
      pressed(async () => {
        await refreshed();
        if (!drawnNow(drawn) || updating() || has.kept !== to) return "changed";
        if (status.engine.state !== "held" || !has.updates) return "not-offered";
        follow(program.back(), true);
        return "done";
      }),
    sharingOff: (drawn) =>
      pressed(async () => {
        await refreshed();
        if (!drawnNow(drawn)) return "changed";
        const { engine: now, offer } = status;
        if (now.state !== "open" || offer !== null) return "not-offered";
        const waitMs = options.askMs ?? ASK_MS.sharing;
        const off = await ask(home, platform, waitMs, { request: "sharing-off" }).catch(() => null);
        // With no answer in time it may still go off: the state then says so.
        if (off?.ok !== true) return "failed";
        await refreshed();
        return "done";
      }),
  };

  const enter: ThisMac["enter"] = async (link, told, isPast) => {
    const given: Given = { link, waits: told, isPast };
    const answer = await pressed(async () => {
      await refreshed();
      const { engine: now, offer } = status;
      if (now.state !== "open" || !isLoopback(link.host) || !link.host.endsWith(`:${now.port}`))
        return "failed";
      // Joined already: the code isn't needed.
      if (status.joined && offer === null) return "done";
      if (!(await options.secure().catch(() => false))) return "failed";
      await inLook(async () => join(now, held ?? (await listedHere()), { agreed: true, given }));
      if (!status.joined || !forgetWithout()) return "failed";
      await kick?.();
      return "done";
    });
    if (answer.kind === "done") return { kind: "connected" };
    return (
      given.refused ?? {
        kind: "failed",
        name: "this Mac",
        ...("message" in answer && { reason: answer.message }),
      }
    );
  };

  const empty = holdsNothing(options.own);
  let expire: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>(
    (resolve) => (expire = setTimeout(resolve, options.startMs ?? START_MS)),
  );
  let firstLooked = false;
  const first = step().finally(() => {
    firstLooked = true;
    searched.resolve();
  });
  await Promise.race([first, late]);

  handed = true;
  const made = (engine: DesktopEngine | null): ThisMac => {
    on = engine !== null;
    // Beside the app's own engine, the session the start found is the list's.
    if (!on && !markHere()) held = null;
    return {
      status: () => ({ ...status }),
      madeForHere: (code) => code === adding,
      retriesHere: (via) =>
        status.engine.state === "open" && localRoutes(status.engine.port).includes(via),
      shown: () => {
        const now = shownOf(status, on, has, waitOn, update);
        // As `goOn` decides at Connect.
        const lists = now?.offer === "let-in" && !(hooks === null ? empty : ownEmpty(hooks));
        return lists ? { ...now!, lists } : now;
      },
      get engineId() {
        return engineId;
      },
      follow: (next) => void (told = next),
      engine,
      store: shared,
      left,
      attach: (given) => {
        hooks = given;
        void first.finally(async () => {
          whileStarting();
          // Let in only once the list was handed: beside the app's own bots it is listed now, and with
          // none a yes leaves the rest to Connect. The next start opens on it.
          if (on || held === null || markHere() || status.offer !== null) return;
          if (lastWait === null && ownEmpty(given)) return;
          await goOn(given);
          tell();
        });
      },
      press,
      check,
      async cancel() {
        if (cancelWait === null) return false;
        // What waits, and not the looks asked for since.
        const waits = underWay;
        cancelWait();
        await waits;
        return true;
      },
      enter,
      quit: quitting,
    };
  };
  // The app's own engine starts when it holds something, when there is no other, when joining the
  // other is the person's to choose, and when the other may be in the list already. A session still
  // being made is then kept, and the app lists it from its next start.
  // The person opened without it once: not until the look says whether that was this engine.
  const choosing = mark !== null && !firstLooked;
  if (!empty || status.engine.state === "none" || status.offer !== null || unsure || choosing) {
    clearTimeout(expire);
    return made(null);
  }
  on = true;
  const { runtime, begin, end, stop } = followed();
  await Promise.race([begin(first), late]);
  clearTimeout(expire);
  // It let this app go while the app was closed: the app's own engine starts, as at the next start.
  // Its connection there ends; the app goes on, and its presses with it.
  if (status.offer !== null) {
    end();
    return made(null);
  }
  return made({
    started: Promise.resolve(runtime),
    // An app update doesn't end this engine, so its runs go on.
    pauseRuns: async () => {},
    stop,
  });

  /** The runtime on the background engine: its client goes there only when a look says where it is. */
  function followed() {
    /** This Mac, never by its network name: a name the person gave it in the list still wins. */
    const computer = () => held?.called ?? "this Mac";
    const client: EngineClient = createEngineClient({
      // The session is given with each connect: there may be none yet.
      device: { id: "", token: "" },
      open: (url) => open(url, held!),
      beside: (url) => open(url, held!),
      here: true,
      reconnect: false,
      shownComputer: computer,
      fileLimits: ENGINE_SEND_LIMITS,
      showsFiles: true,
      showsMailFiles: true,
      showsT3Code: true,
      showsDrafts: true,
      showsNeedsPlan: true,
      showsWidgets: true,
      readsProgress: true,
      showsLimit: true,
      showsServiceWaits: true,
      showsWorkspaces: true,
      readsBack: true,
      readsRoutineFiles: true,
      liveness: true,
    });
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let looking = false;
    /** Its connection there ended (`end`): the app quits, or opens on its own engine. */
    let ended = false;
    const connection = (change: Partial<EngineClient["state"]["connection"]>) =>
      client.store.update((state) => ({
        ...state,
        connection: { ...state.connection, ...change },
      }));
    const later = () => {
      if (ended) return;
      const wait = Math.min(retryFirstMs * 2 ** attempt, RETRY_MAX_MS);
      attempt += 1;
      clearTimeout(timer);
      timer = setTimeout(() => void again(), wait);
    };
    /** Looks, and connects when it is open; else looks again later, unless it is the person's turn. */
    const again = async (looked?: Promise<void>): Promise<void> => {
      if (looking || ended) return;
      looking = true;
      clearTimeout(timer);
      await (looked ?? step()).catch(() => {});
      looking = false;
      if (ended) return;
      // The person's to choose: it is only told what it finds, and joined by nothing here.
      if (status.offer !== null) return later();
      if (status.engine.state !== "open" || held === null || held.engineId !== engineId)
        return later();
      await client.connect({
        url: engineUrl(held.host),
        token: held.device.token,
        engineId: held.engineId!,
      });
    };
    connection({ status: "reconnecting", retryAt: null, gatewayId: engineId });
    let was = client.state.connection.status;
    const unfollow = client.store.subscribe(({ connection: { status: now, error, gatewayId } }) => {
      const before = was;
      was = now;
      if (now === before) return;
      if (now === "connected") {
        attempt = 0;
        // Its own look named it a moment ago: another one here took its place since.
        if (gatewayId === engineId) return;
        client.disconnect();
        connection({ status: "reconnecting", retryAt: null });
        later();
      } else if (now === "reconnecting" && (before === "connected" || before === "connecting"))
        later();
      else if (now === "error" && error?.code === DEVICE_SESSION_ENDED) {
        if (held !== null) left(held, "there");
        void keep(null).catch(() => {});
        later();
      } else if (now === "error") {
        if (error?.code === "PROTOCOL_MISMATCH" && status.engine.state === "open") {
          unspoken = status.engine.version;
          status.engine = unspokenAs(unspoken, version);
          tell();
        }
        // An update there may end it.
        later();
      }
    });
    kick = () => again(Promise.resolve());
    const runtime: EngineHostRuntime = {
      joined: {
        get engineId() {
          return engineId;
        },
        device: () => held?.device.id ?? null,
        computer,
      },
      client,
      info: { kind: "desktop", version, deviceName: "Clawtrate Desktop", engine: true },
      policy: { attachments: windowFiles() },
      session: (policy, recovery = createStartRecovery()) =>
        windowSession(
          client,
          policy,
          false,
          () => {
            attempt = 0;
            if (client.state.connection.status !== "connected") return again();
          },
          recovery,
        ),
      handedFile: (stamp, taskId, fileId) => handedForSave(client, stamp, taskId, fileId),
      workFile: (stamp, file) => workFileForSave(client, stamp, file),
      // No process of the app's runs it, so nothing tells the client where it went but a look.
      reattach: async () => {},
      detach: () => {},
      stop,
    };
    /** The app quits. */
    async function stop() {
      end();
      void quitting();
      // The session its engine ended may still be on its way out of the file.
      await written();
    }
    function end() {
      ended = true;
      clearTimeout(timer);
      unfollow();
      client.stop();
    }
    /** Until it is connected, or can't be yet. */
    const begin = async (looked: Promise<void>) => {
      await again(looked);
      if (client.state.connection.status !== "connecting") return;
      await new Promise<void>((resolve) => {
        const done = client.store.subscribe(({ connection: { status: now } }) => {
          if (now === "connecting") return;
          done();
          resolve();
        });
      });
    };
    return { runtime, begin, end, stop };
  }
}
