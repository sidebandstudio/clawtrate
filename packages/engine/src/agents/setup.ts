// Getting each agent's program ready on the engine's computer: a look at whether it is there and
// signed in, an install with its maker's own installer, and the start of its own sign-in. Of what
// an installer prints the engine takes only the step it names and that download's size
// (`stepSaid`). It never sees a credential: a look's checks answer only found, signed in, a known
// plan's name and the models the program lists, which are kept in the record, one list a
// subscription, until a look replaces it. Of what a sign-in prints it takes one line, the page's
// address (`sign-in-link.ts` for one on this computer), and of Codex's app-server only its device
// answer's three fields. The address and the short code go in the one answer to who asked, and the
// code pasted back goes in one write to the program; none of them is kept, shown, logged or put in
// an error.
import { randomUUID } from "node:crypto";
import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { closeSync, existsSync } from "node:fs";
import type { Socket } from "node:net";
import { dirname, join } from "node:path";
import type { Readable } from "node:stream";
import {
  asksNotYet,
  CLAUDE_HOME_VARIABLE,
  CLAUDE_SIGN_IN,
  CLAUDE_SIGN_IN_AWAY,
  COPILOT_SIGN_IN,
  claudeSignInAddress,
  CODEX_HOME_VARIABLE,
  CODEX_SIGN_IN,
  programOnPath,
  runProgram,
  SIGN_IN_ADDRESS_MAX_CHARS,
  SIGN_IN_BROWSER,
  spawnProgram,
  type AgentAdapter,
  type AgentLook,
  type DeviceSignInInput,
  type ProgramInput,
  type ProgramLaunch,
  type SignInAccount,
  type StartProgram,
} from "@clawtrate/agents";
import type { Caller } from "../devices/devices.ts";
import type { DirectCall } from "../server.ts";
import type { EngineRecord } from "../record.ts";
import {
  checkHome,
  homeChangedLine,
  signingInLine,
  type Subscription,
  subscriptionName,
} from "../subscriptions/record.ts";
import {
  createLimitReads,
  type LimitReads,
  type LimitsAnswered,
} from "../subscriptions/limit-reads.ts";
import type { TurnClock } from "../turns/runner.ts";
import {
  sameWindowsProgram,
  THIS_WINDOWS,
  windowsSignInProgram,
  type WindowsPrograms,
} from "./windows-sign-in.ts";
import { SIGN_IN_LINKS } from "./sign-in-link.ts";
import { REPORT_ID_PREFIX } from "../worker.ts";
import {
  AGENT_NAMES,
  AGENTS,
  isKnown,
  NOT_OFFERED_LINE,
  type AgentState,
  type BotAgent,
  type CheckFailure,
  type InstallStep,
  type KnownAgent,
  type ShellAgent,
  type SignInEnd,
  type SubscriptionSignIn,
} from "../wire/frames.ts";
import {
  lacksPrices,
  seenOf,
  shellModels,
  shownList,
  whyReadModels,
  withKnownPrices,
  type KeptModel,
  type KeptRead,
  type ReadFacts,
} from "./models.ts";
import {
  attemptsOf,
  canRun,
  fetchInstaller,
  INSTALL_LOCKS,
  INSTALLERS,
  installCheck,
  installHomeRefused,
  installLaunch,
  installLockFile,
  LOCK_BUSY,
  lockRunnable,
  lockTry,
  lockUsable,
  lockWait,
  outputOf,
  ownRuntime,
  prepareAttempt,
  removeAttempt,
  removeEnded,
  startRecord,
  stepSaid,
  type InstallerGet,
  type InstallerSpec,
  type Reservation,
} from "./install.ts";
import { installLine, signedInBy, signInCommand } from "./installers.ts";
import {
  installOnWindows,
  windowsInstallsNow,
  windowsPlaces,
  type WindowsInstalls,
} from "./install-windows.ts";
import {
  copyOf,
  copyOnWindows,
  newestAt,
  npmLaunch,
  ownLaunch,
  staysWithin,
  UPDATES,
  type Copy,
  type CopyHost,
} from "./update.ts";

/** How long a look's checks have; a look cut short finds nothing and nothing acts on it. */
export const LOOK_DEADLINE_MS = 20_000;
/**
 * How long after a program didn't start a look tries it once more: its own update or a virus
 * scanner can hold its file for a moment.
 */
export const START_AGAIN_MS = 2_000;
/** How long a sign-in's own look for its program has, and again the check right before its start. */
export const SIGN_IN_FIND_MS = 10_000;
/** How recent a look at an agent must be for a client that follows the shell to get it without another. */
export const FOLLOW_LOOK_MS = 60_000;
/**
 * How recent a look must be for `agents.look` to answer it again without another: only for a look
 * the app asks for by itself. One a person pressed for (`fresh`, Check again) always looks.
 */
export const LOOK_AGAIN_MS = 5_000;
/**
 * How long the engine waits for an installer. Then it stops waiting and answers `timed-out`; the
 * installer, the lock and the start record are left as they are, as the desktop app's copy of this
 * install leaves them: neither ever ends an installer. On Windows the engine ends it then, and
 * answers `too-long`.
 */
export const INSTALL_LIMIT_MS = 15 * 60_000;
/**
 * On macOS, whose lock doesn't tell, how long a start on record counts as an install running
 * elsewhere (`busy`); older, it is one that did not finish (`unfinished`). The desktop app's ten
 * minutes.
 */
export const INSTALL_HOLD_MS = 10 * 60_000;
/** How long an install goes on before its row says so (`installSlow`). */
export const INSTALL_SLOW_MS = 30_000;
/** How long after an installer's good end a program not found is looked for once more. */
export const INSTALL_SETTLE_MS = 3_000;
/** How often what an installer printed is looked at for the step it is at. */
export const INSTALL_STEP_MS = 1_000;
/** How long npm has to say what the person set (`CopyHost.ask`). */
export const NPM_ASK_MS = 10_000;
/** How long a look on Windows has to tell how a copy that is too old came. */
export const WINDOWS_COPY_MS = 2_000;
/** How long a try of an install's lock may take: then it is ended, and says nothing of the lock. */
export const LOCK_TRY_MS = 10_000;
/** How often a sign-in under way looks again, and for how long at most it is waited on. */
export const SIGN_IN_LOOK_MS = 5_000;
/** How long a sign-in on this computer goes on before its row says so (`signInSlow`). */
export const SIGN_IN_SLOW_MS = 20_000;
/** How long the start of a sign-in on this computer waits for the link its program prints. */
export const SIGN_IN_LINK_WAIT_MS = 10_000;
/** How long the looks go on once a sign-in's program says it completed, before it has failed. */
export const SIGN_IN_DONE_WAIT_MS = 30_000;
export const SIGN_IN_LIMIT_MS = 10 * 60_000;
/** How long a program asked to stop has before it is killed, and again before it is let go. */
export const STOP_GRACE_MS = 2_000;
/**
 * How long a sign-in ended for its subscription's removal is waited for: past both of its program's
 * grace periods. Then the removal goes on without looking at its folder.
 */
export const SIGN_IN_END_WAIT_MS = 3 * STOP_GRACE_MS;
/** When a sign-in is ended for its time: early enough that its program's end is over by the limit. */
export const SIGN_IN_DEADLINE_MS = SIGN_IN_LIMIT_MS - 2 * STOP_GRACE_MS;
/** An away sign-in's own limit, from its program's start: then its program is ended (`expired`). */
export const AWAY_SIGN_IN_LIMIT_MS = 5 * 60_000;
/** How long an away sign-in's program has to print its address; then it is ended (`no-address`). */
export const SIGN_IN_ADDRESS_WAIT_MS = 30_000;
/**
 * How much of what an away sign-in's program prints is looked at for its address, in characters;
 * past it, and once the address is found, the rest is dropped unread.
 */
export const SIGN_IN_OUTPUT_MAX_CHARS = 64 * 1024;
/** The longest code an away sign-in takes, trimmed. */
export const SIGN_IN_CODE_MAX_CHARS = 4_096;

/**
 * How a started program ended, as its own handle said: an exit code, or a signal; or, when it
 * never started, `started` false.
 */
export interface SetUpEnd {
  readonly code: number | null;
  readonly signal: string | null;
  readonly started: boolean;
}

/** An installer or a sign-in, started by the engine. */
export interface SetUpChild {
  /** Settles once its own exit is seen, or it never started. */
  readonly exited: Promise<SetUpEnd>;
  /** True once the system has started it, false when it could not; a stand-in may leave it out. */
  readonly started?: Promise<boolean>;
  /** Ends it by its own handle, never a group: asked to stop, then killed after a grace. */
  end(): Promise<void>;
  /**
   * What was asked for with `SignInReads`: the first line `pick` takes, undefined once it ends or
   * prints too much first.
   */
  readonly address?: Promise<string | undefined>;
  /** Writes `text` to its standard input, which stays open; only the first write is made. */
  write?(text: string): boolean;
}

/** What is read of a sign-in's program on this computer. */
export interface SignInReads {
  /** A line's address, or none; every other line is dropped where it is read. */
  readonly pick: (line: string) => string | undefined;
  /** Its standard input stays open, for the code its page may show. */
  readonly input: boolean;
}

/**
 * Starts an installer or a sign-in; tests give a stand-in. It may throw before anything starts.
 * `output`: the open file an installer prints to (`outputOf`), or what is read of a sign-in's
 * program, instead of nowhere.
 */
export type StartSetUpProgram = (
  launch: ProgramLaunch,
  output?: number | SignInReads,
) => SetUpChild;

/** An away sign-in's program: the address it printed, and its standard input, once. */
export type AwayChild = SetUpChild &
  Required<Pick<SetUpChild, "address" | "write">> & {
    /** Whether its process runs now, asked of the system: false before `exited`, which waits for its output. */
    isRunning?(): boolean;
  };

/** Starts an away sign-in's program; `pick` gives a line's address, or none. It may throw. */
export type StartAwayProgram = (
  launch: ProgramLaunch,
  pick: (line: string) => string | undefined,
) => AwayChild;

/** What lets an engine install an agent's program and start its sign-in. */
export interface AgentSetUp {
  readonly start: StartSetUpProgram;
  /** Starts an away sign-in's program; `spawnAwayProgram` when not given. */
  readonly startAway?: StartAwayProgram;
  /** The person's home folder: an installer's `HOME`, and where the lock every copy shares is. */
  readonly home: string;
  /** An installer's `LANG`; `en_US.UTF-8` when not given. */
  readonly lang?: string;
  /** This computer's system; installs are offered on macOS and Linux. */
  readonly platform?: NodeJS.Platform;
  /** On Windows, the agents it installs and how; tests give it, as none is on yet. */
  readonly windowsInstalls?: WindowsInstalls;
  /** Whether a folder is on a drive of this PC, by its path; tests on another system give it. */
  readonly isPlain?: (path: string) => boolean;
  /** Fetches an installer; tests give a stand-in. */
  readonly fetch?: InstallerGet;
  /** Starts npm to ask it for its settings; tests give a stand-in. */
  readonly run?: StartProgram;
  /** Whether a program is there and may be run (the lock tool, `bash`); tests give a stand-in. */
  readonly canRun?: (path: string) => boolean;
  /** On Windows, how a sign-in's program is found and checked; tests give a stand-in. */
  readonly windows?: WindowsPrograms;
  /** Whether the person's own runtime folder is there, on Linux; tests give a stand-in. */
  readonly ownRuntime?: () => boolean;
}

/** Whether `promise` settles within `ms`. */
const within = (promise: Promise<unknown>, ms: number): Promise<boolean> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    void promise.then(() => {
      clearTimeout(timer);
      resolve(true);
    });
  });

/**
 * Starts a program as a plain child of the engine: no shell, in the engine's own process group,
 * and all three streams ignored, or what it prints put in `output`'s file, so the engine holds no
 * pipe or terminal to it. On Windows no console window opens for it either. It is ended only
 * through its own handle. With `SignInReads` both outputs are read instead, as neither program says
 * which it prints its link on for good: until one line is taken or it has ended, then unread.
 */
export const setUpStarter =
  (spawn: typeof nodeSpawn = nodeSpawn): StartSetUpProgram =>
  (launch, output) => {
    const reads = typeof output === "object" ? output : undefined;
    const to = typeof output === "object" ? "pipe" : (output ?? "ignore");
    const child = spawn(launch.command, [...launch.args], {
      cwd: launch.cwd,
      env: { ...launch.env },
      stdio: [reads?.input ? "pipe" : "ignore", to, to],
      detached: false,
      shell: false,
      windowsHide: true,
      ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    });
    const handle = handleOf(child);
    if (reads === undefined) return handle;
    const outputs = [child.stdout!, child.stderr!];
    const looks = outputs.map((stream) => readAddress(stream, reads.pick));
    const address = Promise.race([
      ...looks.map((look) => look.address.then((found) => found ?? new Promise<never>(() => {}))),
      Promise.all(looks.map((look) => look.address)).then(() => undefined),
      handle.exited.then(() => undefined),
    ]);
    void address.then(() => looks.forEach((look) => look.stop()));
    // A browser it opened may hold its outputs: they go on being emptied, and keep nothing alive.
    for (const stream of outputs) (stream as Partial<Socket>).unref?.();
    return { ...handle, address, ...(reads.input && { write: writeOnce(child, handle) }) };
  };

/** A started program's end, and its end by its own handle. */
function handleOf(child: ChildProcess): SetUpChild {
  let done = false;
  const exited = new Promise<SetUpEnd>((resolve) => {
    child.once("exit", (code, signal) => {
      done = true;
      resolve({ code, signal, started: true });
    });
    // Only an error before it ran is its end: one once it runs is a signal that could not be sent.
    child.on("error", () => {
      if (child.pid !== undefined) return;
      done = true;
      resolve({ code: null, signal: null, started: false });
    });
  });
  const started = new Promise<boolean>((resolve) => {
    child.once("spawn", () => resolve(true));
    void exited.then(({ started }) => resolve(started));
  });
  let ending: Promise<void> | undefined;
  return {
    exited,
    started,
    end: () =>
      (ending ??= (async () => {
        if (done) return;
        child.kill("SIGTERM");
        if (await within(exited, STOP_GRACE_MS)) return;
        child.kill("SIGKILL");
        await within(exited, STOP_GRACE_MS);
      })()),
  };
}

export const spawnSetUpProgram: StartSetUpProgram = setUpStarter();

/**
 * The first line of `stream` that `pick` takes: only whole lines of at most
 * `SIGN_IN_ADDRESS_MAX_CHARS` that end within the first `SIGN_IN_OUTPUT_MAX_CHARS` are given to it,
 * however the stream is cut into pieces, until it takes one or `stop` is called; a line it does not
 * take is dropped there, and everything after is dropped unread.
 */
function readAddress(
  stream: Readable,
  pick: (line: string) => string | undefined,
): { address: Promise<string | undefined>; stop: () => void } {
  let found!: (address: string | undefined) => void;
  const address = new Promise<string | undefined>((resolve) => (found = resolve));
  let looking = true;
  let seen = 0;
  let line = "";
  // A line's end, a line break of two characters, is let past the address's own length.
  const longest = SIGN_IN_ADDRESS_MAX_CHARS + 2;
  /** The line under way is too long to be an address: it is dropped up to its end. */
  let dropping = false;
  const done = (given: string | undefined): void => {
    looking = false;
    line = "";
    found(given);
  };
  const offer = (whole: string): boolean => {
    const given = pick(whole);
    if (given !== undefined) done(given);
    return given !== undefined;
  };
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    if (!looking) return;
    let rest = chunk;
    for (let end = rest.indexOf("\n"); end !== -1; end = rest.indexOf("\n")) {
      const whole = dropping ? undefined : line + rest.slice(0, end);
      line = "";
      dropping = false;
      rest = rest.slice(end + 1);
      seen += end + 1;
      if (seen > SIGN_IN_OUTPUT_MAX_CHARS) return done(undefined);
      if (whole !== undefined && whole.length <= longest && offer(whole)) return;
    }
    seen += rest.length;
    if (!dropping) line += rest;
    if (line.length > longest) {
      line = "";
      dropping = true;
    }
    if (seen > SIGN_IN_OUTPUT_MAX_CHARS) done(undefined);
  });
  stream.on("close", () => {
    if (!looking) return;
    if (!dropping && line !== "" && offer(line)) return;
    done(undefined);
  });
  return { address, stop: () => done(undefined) };
}

/** Writes to `child`'s standard input once, and not once it has ended: nothing would read it. */
function writeOnce(child: ChildProcess, handle: SetUpChild): (text: string) => boolean {
  // A write after the program ended fails here instead of throwing.
  child.stdin!.on("error", () => {});
  let over = false;
  void handle.exited.then(() => (over = true));
  return (text) => {
    if (over) return false;
    over = true;
    try {
      child.stdin!.write(text);
      return true;
    } catch {
      return false;
    }
  };
}

/**
 * Starts an away sign-in's program as a plain child, as `setUpStarter` does, with its standard
 * output read and its standard input open; its standard error is ignored. It has ended once it
 * has exited and its output has closed, or `STOP_GRACE_MS` after its exit. Its output is read by
 * `readAddress`.
 */
export const awayStarter =
  (spawn: typeof nodeSpawn = nodeSpawn): StartAwayProgram =>
  (launch, pick) => {
    const child = spawn(launch.command, [...launch.args], {
      cwd: launch.cwd,
      env: { ...launch.env },
      stdio: ["pipe", "pipe", "ignore"],
      detached: false,
      shell: false,
      windowsHide: true,
      ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    });
    const handle = handleOf(child);
    const stdout = child.stdout!;
    const { address, stop } = readAddress(stdout, pick);
    void handle.exited.then(({ started }) => {
      if (!started) stop();
    });
    // Its end is seen once what it printed has been read too, so its address comes first.
    const closed = new Promise<void>((resolve) => stdout.once("close", () => resolve()));
    const exited = handle.exited.then(async (end) => {
      if (end.started) await within(closed, STOP_GRACE_MS);
      return end;
    });
    let ended = false;
    void handle.exited.then(() => (ended = true));
    return {
      exited,
      end: handle.end,
      address,
      isRunning: () => !ended && child.kill(0),
      write: writeOnce(child, handle),
    };
  };

export const spawnAwayProgram: StartAwayProgram = awayStarter();

export type InstallAnswer = (
  | { result: "already" | "installed" }
  | {
      result: "failed";
      /**
       * `busy`: an install of it runs, started elsewhere (another copy of the app or another
       * engine) or before this engine was; `unfinished`: one on record that did not finish;
       * `cannot-start`: nothing ran. `startState` says how the two are told apart. On Windows
       * only: `not-genuine`, what was fetched isn't known to be its maker's, so it didn't run;
       * `blocked-by-policy`, a setting of the PC doesn't let it run; `could-not-check`, whether it
       * may run here can't be told, so it didn't; `as-administrator`, the engine has administrator
       * rights, which it isn't given; `path-unreadable`, the person's stored `PATH` can't be read,
       * so nothing was installed; `disk-full`, no room to get it ready; `too-long`, the engine
       * ended it.
       */
      reason:
        | "not-genuine"
        | "blocked-by-policy"
        | "could-not-check"
        | "disk-full"
        | "as-administrator"
        | "path-unreadable"
        | "too-long"
        | "timed-out"
        | "installer-failed"
        | "still-not-found"
        | "busy"
        | "unfinished"
        | "not-supported"
        | "download-failed"
        | "cannot-start";
      /** With `timed-out` and `installer-failed`: the last step the installer named, if any. */
      during?: InstallStep;
    }
) & {
  /**
   * On Windows only, beside any result: the installer may have changed the person's `PATH`, and it
   * couldn't be put back (`INSTALL_WORDS.pathLeft`). Nothing keeps it after this answer.
   */
  pathLeft?: true;
};

export type SignInAnswer =
  | { result: "already" }
  /**
   * `id`: this sign-in's own mark, the one its end carries on the row (`lastSignInId`), so a page
   * tells its own end from an earlier one's whatever order the two reach it in. `link`, for the
   * client that asked only: the page's own address, as its program printed it (`SIGN_IN_LINKS`),
   * where it did within `SIGN_IN_LINK_WAIT_MS`; `takesCode`, that page can end on a code for
   * `agent.sign-in.code`.
   */
  | { result: "started"; id: string; link?: string; takesCode?: true }
  /**
   * An away sign-in under way, for the client that asked only: the page's address (and, the device
   * way, the short code to type there). `expiresAt` is when the engine's own limit ends it, in
   * milliseconds since the epoch.
   */
  | { result: "started"; id: string; way: "paste"; url: string; expiresAt: number }
  | { result: "started"; id: string; way: "device"; url: string; code: string; expiresAt: number }
  | {
      result: "failed";
      /**
       * Away only: `no-address`, the program printed no sign-in address within
       * `SIGN_IN_ADDRESS_WAIT_MS`; `device-off`, the device way is not on for the account;
       * `account-needed`, the call named none of the row's `signInAccounts`. Either way:
       * `no-key-store`, the program has nowhere on this computer to keep a sign-in.
       */
      reason:
        | "not-found"
        | "signing-in"
        | "could-not-start"
        | "not-supported"
        | "no-address"
        | "device-off"
        | "account-needed"
        | "no-key-store";
      /**
       * With `signing-in`, when the one under way is for another of the agent's subscriptions: the
       * sentence that says which. An app from before shows a sign-in that didn't finish. With
       * `could-not-start`, when the program wasn't found in time: the sentence that says so. With
       * `account-needed`: where the person can choose, for an app that has no such choice.
       */
      line?: string;
      /** With that `line`: the id of the subscription the one under way is for, for the app to name. */
      subscription?: string;
    };

/**
 * What became of a sign-in, for whoever waits here for its end (`signInUntilEnded`). It never goes
 * on the wire, where `SignInEnd` stays as it is, and it holds nothing the program showed.
 * `stopped`: a person's Stop, or the end of what asked for it. `not-finished`: its program ended
 * with no one signed in, which a closed page and a refused one both are. `needs-code`: the agent's
 * page can't sign this engine in, only a code can.
 */
export type SignInOutcome =
  | "signed-in"
  | "already"
  | "stopped"
  | "timed-out"
  | "not-finished"
  | "could-not-start"
  | "not-found"
  | "needs-code"
  | "not-supported";

/** What an end kept for the row says to whoever waits, when nothing more is known. */
const OUTCOME_OF: Readonly<Record<SignInEnd, SignInOutcome>> = {
  finished: "signed-in",
  expired: "timed-out",
  "not-finished": "not-finished",
  "code-refused": "not-finished",
  failed: "not-finished",
};

/** A subscription's look: its program's state, its own models as kept, and its sign-in's. */
export interface SubscriptionLook extends Pick<
  ShellAgent,
  "models" | "modelsListed" | "modelsAt" | "launcherRefused" | "sameCopy"
> {
  subscription: string;
  agent: BotAgent;
  state: Exclude<AgentState, "looking">;
  plan?: string;
  /** As on the agent's row. */
  signedOutBecause?: "unreachable";
  signingIn: boolean;
  lastSignIn: SignInEnd | null;
  /** As on the agent's row: why this look did not finish. */
  checkFailed?: CheckFailure;
}

export interface AgentWorkOptions {
  record: EngineRecord;
  agents: ReadonlyMap<string, AgentAdapter>;
  /**
   * The agents' environment: a session's, a look's checks' and a sign-in's (with a named
   * subscription's home variable); never an installer's.
   */
  env: Readonly<Record<string, string>>;
  /** The engine's home: checks and sign-ins start in it, and installers' attempt folders are made in it. */
  cwd: string;
  clock: TurnClock;
  /** When a program is asked for its plan's limits; shared with the turn runner. Its own when not given. */
  limitReads?: LimitReads;
  /** Without it, nothing is installed and no sign-in is started. */
  setUp?: AgentSetUp;
}

export interface AgentWork {
  /**
   * Each agent kind whose adapter can look, as last looked at; with `away`, as an app that signs
   * in by code, from another computer, is shown them.
   */
  list(away?: boolean): ShellAgent[];
  /**
   * A subscription's own sign-in, from its own looks and sign-ins only; undefined for an agent
   * this engine does not look at. `subscribe` is told when it changes too.
   */
  signInOf(subscription: {
    id: string;
    agent: BotAgent;
    isDefault: boolean;
  }): SubscriptionSignIn | undefined;
  /**
   * Whether the last finished look of a named subscription, given as the record has it, found it
   * signed in. It reads nothing from the record, so a write can ask it while it decides, where
   * `signInOf` can't be called.
   */
  foundSignedIn(subscription: Subscription): boolean;
  /**
   * Whether the last finished look found that subscription's program signed out, or not there; false
   * while none has finished. Read while a write decides, as `foundSignedIn` is.
   */
  foundSignedOut(subscription: string): boolean;
  /**
   * What the engine knows of the sign-in of exactly the subscription `id`: signed in as a look of
   * its own found it, in the folder it has now, not yet looked at, or anything else.
   */
  isSignedIn(id: string): boolean | "unchecked";
  /**
   * Whether the last look found exactly the subscription `id` signed in with a key that a command in
   * the person's settings of its program gives.
   */
  signsInByKeyHelper(id: string): boolean;
  /** Looks at that one subscription, as no app asked for; settles once that look is over. */
  lookAt(id: string): Promise<void>;
  /**
   * Looks again at one whose program last named no paid plan, after a run on it
   * failed: whether that still holds. No other is looked at.
   */
  lookAtUnpaid(id: string): Promise<void>;
  /**
   * A run on the subscription `id` that began at `startedAt` ended, `refused` for its sign-in or
   * answered. A program can go on calling a sign-in that was revoked signed in. Refused again after
   * a look said so, it counts as signed out here, so it can be signed in: until it is, or a run on
   * it is answered.
   */
  ran(id: string, run: { startedAt: number; refused: boolean }): void;
  /**
   * Whether the last finished look at the agent's own program found only its own models without a sign-in,
   * undefined while none has finished since the engine started. Read while a write decides, as
   * `foundSignedIn` is.
   */
  foundOnlyFree(agent: unknown): boolean | undefined;
  /** Whether a bot's install asks the person first, whoever's words began its run: on Windows. */
  readonly asksToInstall: boolean;
  /**
   * Whether an install of it is under way, from its call on, or one it follows; `installing` is
   * only of an installer.
   */
  isInstalling(agent: BotAgent): boolean;
  /**
   * `agent.install` for a bot's run. Until its installer starts, aborting `signal` keeps it from
   * starting, unless a person's own call has come to wait on the same install. `began` is called
   * as the installer starts: from then on nothing ends it, but on Windows its time limit and the
   * engine's close.
   */
  installUnlessStopped(
    agent: BotAgent,
    signal: AbortSignal,
    began: () => void,
  ): Promise<{ value: InstallAnswer } | { refused: string }>;
  /**
   * Settles once no update of `agent`'s program that this engine started runs, or `signal` aborts:
   * a program started meanwhile could be half of each version. It answers how many have run: a
   * program started before the last of them is not the one there now.
   */
  updated(agent: unknown, signal: AbortSignal): Promise<number>;
  /** `listener` is called when what `list` shows has changed; the function returned stops it. */
  subscribe(listener: () => void): () => void;
  /** Looks at each agent's default subscription. */
  lookAll(): Promise<void>;
  /**
   * A client follows the shell: each agent not looked at in the last `FOLLOW_LOOK_MS` is looked at
   * now, sharing a look under way. Until a client does, the engine starts no agent program itself.
   */
  followed(): void;
  readonly callers: Readonly<Record<string, DirectCall>>;
  /**
   * From its first moment every call is refused and starts nothing, and no timer of this module is
   * left armed. Looks and sign-ins under way end; a fetch in flight is stopped; an installer that
   * has started is left to finish, and nothing of this engine watches or ends it. On Linux, in a
   * scope of its own, it outlives the engine's service too, and the next engine follows it. On
   * Windows it is ended.
   */
  close(): Promise<void>;
  /**
   * Ends the sign-in the engine started for subscription `id`, if one runs, and waits up to
   * `SIGN_IN_END_WAIT_MS` for its program to exit, also when that sign-in was ended before this:
   * true once it has, or when none runs; false when it had not by then. A sign-in with Codex's code
   * that ended before Codex gave the code is not waited for. Nothing is looked at after. For a
   * subscription being removed.
   */
  endSignInOf(id: string): Promise<boolean>;
  /**
   * Ends every sign-in the device sessions `ids` started, as their own stop does, for sessions that
   * have ended. Once its program has exited, its subscription is looked at again.
   */
  endSignInsBy(ids: readonly string[]): void;
  /**
   * The sign-in `agent.sign-in` starts for the subscription `id` (an agent's own has the agent's
   * id), waited for until it has really ended. One already under way for it, whoever started it, is
   * waited for instead of a second; while one of the agent's others runs, or the program of an
   * ended one is still exiting, `line` says which, and a refused one (its folder moved or changed,
   * the subscription gone) gives the refusal as `line`.
   * Aborting `signal` ends the sign-in this call started, also while it is still starting; for one
   * it only waits for, it ends the wait alone.
   */
  signInUntilEnded(id: string, signal: AbortSignal): Promise<SignInOutcome | { line: string }>;
}

/** What is looked at: a subscription's program, on its home when it has one. */
interface Target {
  id: string;
  agent: BotAgent;
  home?: string;
  /** A named one's folder identity as the record held it when the target was checked. */
  identity?: string | null;
}

interface Looked {
  state: Exclude<AgentState, "looking">;
  plan?: string;
  /** With `ready`: its program named no paid plan (`AgentLook.noPlanNamed`). */
  noPlanNamed?: true;
  /** With `ready`: by a key its settings bring (`AgentLook.byKeyHelper`). */
  byKeyHelper?: true;
  signedOutBecause?: "unreachable";
  /** With `not-found` (`ShellAgent.launcherRefused`). */
  launcherRefused?: true;
  /**
   * The program is there and didn't start, twice: with `unchecked`, it doesn't start
   * (`ShellAgent.doesntStart`); with `not-found`, Windows doesn't start its file. `copy` tells its
   * file apart (`AgentLook.brokenCopy`), and `again` is what installs it again, where that is known.
   */
  broke?: { readonly copy: string; readonly again?: string };
  /** With `unknown`: not signed in, and all it can run are its own models. Their prices are separate. */
  onlyFree?: true;
  /** The program's version, cleaned, when the look learned it. */
  version?: string;
  /** What the program is too old for (`ShellAgent.programNeeds`). */
  needs?: "runs" | "asks";
  /** Then, its copy: whether this engine can update it, and how a person does. */
  copy?: Copy;
  /** That copy, or one that doesn't start, is what the look before found (`ShellAgent.sameCopy`). */
  sameCopy?: true;
  /** The first number of a version no bot runs on yet (`ShellAgent.programUntried`). */
  untried?: number;
  /** Why the look did not finish; never on a finished one. */
  checkFailed?: CheckFailure;
}

/**
 * A look's answer; `finished` false when it was cut short or failed, so that nothing acts on it:
 * its state is then the last finished look's.
 */
interface LookResult extends Looked {
  finished: boolean;
  /** The program's models, cleaned; null when it listed none. */
  models?: KeptModel[] | null;
  /** Whether this look read them, and what the program was when it did. */
  read?: boolean;
  facts?: ReadFacts;
  /** The rule chose to read them, rather than the program giving them at every look. */
  chosen?: boolean;
  /** Another account may be signed in, and this look didn't ask for its limits: they are asked for next. */
  askLimits?: boolean;
  /** No program, and a start on record that did not finish. */
  cutOff?: boolean;
  /** The program should have said its version and didn't: it may be too old for all this look says. */
  noVersion?: boolean;
}

/** An installer's `LANG` when the engine is given none. */
const DEFAULT_LANG = "en_US.UTF-8";

/** What a try of an install's lock found, and whether it was made in a scope of its own. */
interface LockTried {
  lock: "free" | "held" | "unknown";
  scoped: boolean;
}

/** What the engine last saw of an agent's default subscription. */
interface Seen extends Looked {
  lookedAt: number;
  /** False when the last look did not finish: the state is an earlier one's, or `unchecked`. */
  finished: boolean;
  /** A start on record that did not finish (`startState`), and no program found. */
  installUnfinished: boolean;
}

/** What the engine holds of an away sign-in: never its address or a code. */
interface Away {
  way: "paste" | "device";
  /** The device session that started it, or null for the owner. */
  by: string | null;
  /** The app's mark, known even when the answer with the program's id never arrives. */
  attempt: string | undefined;
}

/** The program's standard input for the code its page shows, once its address has been handed over. */
interface TakesCode {
  /** As `Away`'s: who it was handed to, who alone may send the code. */
  by: string | null;
  write: (text: string) => boolean;
  /** A code has been written to it. */
  sent: boolean;
}

interface SignIn {
  /** Its own mark, random, made as it is: given with its start and kept with its end. */
  id: string;
  /** What it signs in. */
  target: Target;
  /**
   * Set once its program has started: only then does it show, and only then is its end kept.
   * `exited` settles once it has ended, the device way with how.
   */
  child:
    | {
        readonly exited: Promise<unknown>;
        end(): Promise<void>;
        /** The device way: its program's own exit, which comes after `exited`. */
        readonly gone?: Promise<void>;
      }
    | undefined;
  away?: Away;
  code?: TakesCode;
  /** One on this computer that has waited `SIGN_IN_SLOW_MS`. */
  slow?: true;
  over: boolean;
  cancel: (() => void)[];
  /** Ends every wait of it at once. */
  stop: () => void;
  /** Settles once, with what became of it, for `signInUntilEnded`; the first `tell` counts. */
  readonly ended: Promise<SignInOutcome | { line: string }>;
  readonly tell: (outcome: SignInOutcome | { line: string }) => void;
}

/** An install under way. */
interface Installing {
  answer: Promise<InstallAnswer>;
  /** A person's own call waits on it, so a bot's Stop doesn't keep it from starting. */
  wanted: boolean;
}

/**
 * The program of a sign-in that is over, while it may still run; none for one with Codex's code
 * that ended before Codex gave the code.
 */
interface Leaving {
  /** Settles once it has exited. */
  readonly exited: Promise<unknown>;
  /** Then once no look from before that runs: such a look can't say how it left things. */
  readonly clear: Promise<void>;
}

/**
 * A finished look's state. Only the program's own yes or no on its sign-in decides `ready` or
 * `not-signed-in`; a look that found the program and gave neither is `unknown`.
 */
const stateOf = (look: Exclude<AgentLook, { couldNotLook: true }>): Looked =>
  !look.found
    ? { state: "not-found", ...(look.launcherRefused && { launcherRefused: true }) }
    : look.signedIn === true
      ? {
          state: "ready",
          ...(look.plan === undefined ? {} : { plan: look.plan }),
          ...(look.noPlanNamed && { noPlanNamed: true }),
          ...(look.byKeyHelper && { byKeyHelper: true }),
        }
      : look.signedIn === false
        ? {
            state: "not-signed-in",
            ...(look.signedOutBecause === undefined
              ? {}
              : { signedOutBecause: look.signedOutBecause }),
          }
        : { state: "unknown", ...(look.onlyFree === true ? { onlyFree: true } : {}) };

/**
 * Whether a finished look found OpenCode signed in, or a model of another provider in its list. Its
 * used-up mark is only ever of its free models. One that couldn't tell says neither.
 */
const hasAnother = (
  agent: BotAgent,
  { state }: Looked,
  models: readonly KeptModel[] | null | undefined,
): boolean =>
  agent === "opencode" &&
  (state === "ready" || models?.some(({ id }) => !id.startsWith("opencode/")) === true);

/**
 * Whether a finished look says another account may be signed in than at the look before (`was`, or
 * `kept` from before this engine started): none is, one is again, or its plan is another.
 */
const anotherAccount = (
  was: Looked | undefined,
  kept: ReadFacts | null | undefined,
  now: Looked,
): boolean => {
  if (now.state === "not-signed-in") return true;
  if (now.state !== "ready") return false;
  const before =
    was === undefined || was.state === "unchecked"
      ? kept
      : { signedIn: was.state === "ready", plan: was.plan ?? null };
  if (before == null) return false;
  return before.signedIn !== true || before.plan !== (now.plan ?? null);
};

/** Runs a cleanup step; a step that fails leaves its thing as it is and stops nothing else. */
const quietly = (step: () => void): void => {
  try {
    step();
  } catch {
    // Left as it is.
  }
};

const isAgent = (value: unknown): value is BotAgent =>
  typeof value === "string" && (AGENTS as readonly string[]).includes(value);

/** Why a call names no agent here: one known and not offered says so, never falling to another. */
const agentRefusal = (value: unknown): string =>
  isKnown(value) && !isAgent(value) ? NOT_OFFERED_LINE : "Name an agent.";

/**
 * Each agent kind's own sign-in as a session's program is started for it, and the way its away
 * sign-in goes: Claude Code's prints an address and takes a pasted code (`away` its arguments);
 * the others' is the device way, their adapter's (`deviceSignIn`). Every known kind has its own,
 * so no kind's sign-in can start another's program. `homeVariable` is null for a kind with one
 * subscription.
 */
export const SIGN_INS: Readonly<
  Record<
    KnownAgent,
    {
      program: string;
      args: readonly string[];
      homeVariable: string | null;
      away?: readonly string[];
    }
  >
> = {
  claude: {
    program: "claude",
    args: CLAUDE_SIGN_IN,
    homeVariable: CLAUDE_HOME_VARIABLE,
    away: CLAUDE_SIGN_IN_AWAY,
  },
  codex: { program: "codex", args: CODEX_SIGN_IN, homeVariable: CODEX_HOME_VARIABLE },
  opencode: { program: "opencode", args: ["auth", "login"], homeVariable: null },
  kiro: { program: "kiro-cli", args: ["login"], homeVariable: null },
  copilot: { program: "copilot", args: COPILOT_SIGN_IN, homeVariable: null },
};

const sameList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index]);

const sameEnv = (
  a: Readonly<Record<string, string>>,
  b: Readonly<Record<string, string>>,
): boolean =>
  Object.keys(a).length === Object.keys(b).length &&
  Object.entries(a).every(([key, value]) => Object.hasOwn(b, key) && b[key] === value);

const CLOSING = { refused: "The engine is closing." };
/** Every refusal of a code that is not about the code itself: it tells nothing of the sign-in. */
const NO_CODE_WAITED = { refused: "No sign-in of yours is waiting for a code." };
/**
 * A named subscription's look whose folder was replaced before it answered: nothing is said of
 * the folder now there, and nothing is started on it.
 */
const STALE_LOOK = { state: "unchecked", checkFailed: "could-not-look", finished: false } as const;
/** What `agents.look` answers for such a look: not looked at, no models, no sign-in of its own. */
const STALE_ANSWER = {
  state: "unchecked",
  checkFailed: "could-not-look",
  models: [],
  modelsListed: false,
  modelsAt: null,
  signingIn: false,
  lastSignIn: null,
} as const;
const NOT_A_CODE = { refused: "That is not a code the sign-in can take." };
const NOT_YOURS = { refused: "No sign-in of yours is running." };
const AWAY_ELSEWHERE = { refused: "A sign-in from another computer is agent.sign-in.away." };

/** Who started a call: a device session, or null for the owner. */
const starterOf = (caller: Caller | undefined): string | null => caller?.deviceId ?? null;
const isAttempt = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);

/**
 * The kinds whose adapter can hold a bot to ask first, but whose asking hasn't been checked on the
 * real program yet: a bot on one is offered no asks-first setting until it is.
 */
const ASK_FIRST_UNCHECKED: readonly string[] = ["copilot"];

/** Whether the engine can hold a bot on `agent` to ask before changes. */
export const canAskFirst = (agents: ReadonlyMap<string, AgentAdapter>, agent: unknown): boolean =>
  typeof agent === "string" &&
  // A stand-in with no capabilities says nothing of its own asks.
  agents.get(agent)?.capabilities?.().ownPermissions !== true &&
  !ASK_FIRST_UNCHECKED.includes(agent);

/**
 * Whether the engine can hold a bot on `agent` to ask before every change, whatever its program's
 * own settings say: what a turn with a Member's words needs (`asksForWords`). "needs-update": only
 * a newer version of its program can. Undefined while that hasn't been looked at, or has changed
 * since.
 */
export const knownToAskEveryTime = (
  agents: ReadonlyMap<string, AgentAdapter>,
  agent: unknown,
): boolean | "needs-update" | undefined => {
  if (!canAskFirst(agents, agent)) return false;
  const says = agents.get(agent as string)?.capabilities?.().asksEveryTime ?? false;
  return says === "unknown" ? undefined : says;
};

/** The same, where not known is a no. */
export const canAskEveryTime = (
  agents: ReadonlyMap<string, AgentAdapter>,
  agent: unknown,
): boolean => knownToAskEveryTime(agents, agent) === true;

/**
 * `canAskEveryTime` of the agent's program as it is now: one whose answer goes by its version is
 * asked it again when it isn't the one last looked at, and an older or unknown one can't.
 */
export async function canAskEveryTimeNow(
  agents: ReadonlyMap<string, AgentAdapter>,
  agent: unknown,
  program: ProgramInput,
): Promise<boolean> {
  if (!canAskFirst(agents, agent)) return false;
  const adapter = agents.get(agent as string);
  return adapter?.asksEveryTimeNow?.(program) ?? canAskEveryTime(agents, agent);
}

export function createAgentWork(options: AgentWorkOptions): AgentWork {
  const { record, agents, env, cwd, clock, setUp } = options;
  const limitReads = options.limitReads ?? createLimitReads({ record, clock });
  const platform = setUp?.platform ?? process.platform;
  /**
   * The lock tool of the systems an install is offered on. A Mac always has its own. A Linux
   * without it, or without `/bin/bash`, is offered no install: its row shows the maker's line.
   */
  const installLock = setUp === undefined ? undefined : INSTALL_LOCKS[platform];
  const canInstallHere =
    installLock !== undefined &&
    (platform === "darwin" || lockRunnable(installLock, setUp?.canRun));
  const windows = platform === "win32" ? (setUp?.windows ?? THIS_WINDOWS) : undefined;
  /** The agents an engine on Windows installs, and what an install there runs with, if it can. */
  const mine = windows === undefined ? {} : (setUp?.windowsInstalls ?? windowsInstallsNow());
  const places =
    setUp === undefined || Object.keys(mine).length === 0
      ? undefined
      : windowsPlaces(env, setUp.home, setUp.canRun ?? canRun, setUp.isPlain);
  const onWindows = places === undefined ? {} : mine;
  /** The installs under way there, which the engine's close ends and waits for. */
  const installing = new Set<Promise<unknown>>();
  /** Whether this engine installs `agent` here. */
  const installsHere = (agent: BotAgent): boolean =>
    windows === undefined
      ? canInstallHere && INSTALLERS[agent] !== undefined
      : onWindows[agent] !== undefined;
  /** A sign-in is started only where its command can be checked exactly. */
  const canSignInHere = setUp !== undefined;
  /** One for a person at another computer: not on Windows yet. */
  const canSignInAway = canSignInHere && windows === undefined;
  /** On Windows, the program a sign-in may start, as the last look found it, by agent. */
  const startsHere = new Map<BotAgent, string | undefined>();
  const kinds = AGENTS.filter((agent) => agents.get(agent)?.look !== undefined);
  const defaults = new Map<BotAgent, Seen>();
  /** By subscription, when a run on it was last refused for its sign-in, and whether `again` (`ran`). */
  const refusals = new Map<string, { at: number; again: boolean }>();
  /** Named subscriptions' last looks, for `agents.look`. */
  const named = new Map<string, Looked & { lookedAt: number; identity: string | null }>();
  /** The folder a named subscription is on now, as the record says; undefined while it can't run. */
  const currentFolder = (id: string): { identity: string | null } | undefined => {
    const subscription = record.view((state) => state.subscription(id));
    if (subscription === undefined || subscription.homeChanged) return undefined;
    return { identity: subscription.homeIdentity };
  };
  /**
   * A named subscription's last finished look, only while it is of the folder the subscription is
   * on now: none while its folder has moved or changed, and none once another was confirmed in
   * its place, which drops it for good.
   */
  const namedSeen = (id: string) => {
    const seen = named.get(id);
    if (seen === undefined) return undefined;
    const folder = currentFolder(id);
    if (folder === undefined) return undefined;
    if (folder.identity !== seen.identity) {
      named.delete(id);
      return undefined;
    }
    return seen;
  };
  /** What shares a look: a default by its id; a named one by its id and the folder it is of. */
  const lookKey = (target: Target): string =>
    target.home === undefined ? target.id : `${target.id}\u0000${target.identity ?? ""}`;
  /** How a check of a subscription's folder reports what it found, in the record. */
  const reportHome = (id: string) => (payload: Record<string, unknown>) => {
    try {
      record.commit({
        id: `${REPORT_ID_PREFIX}home:${id}:${randomUUID()}`,
        kind: "subscription.home",
        payload,
        at: clock.now(),
      });
    } catch {
      // The record is closed: this process is ending.
    }
  };
  /**
   * A named target whose folder is no longer the one it was checked on: by the record, or by the
   * folder now at its path, which is checked again here and a change recorded as any check does.
   */
  const stale = (target: Target): boolean => {
    if (target.home === undefined) return false;
    if (currentFolder(target.id)?.identity !== (target.identity ?? null)) return true;
    const subscription = record.view((state) => state.subscription(target.id));
    if (subscription === undefined) return true;
    return !checkHome(subscription, reportHome(target.id));
  };
  /**
   * A sign-in of a folder replaced while it ran: ended, its program stopped and its place given
   * back, with nothing of it said of the folder now there.
   */
  const dropStale = (target: Target, signIn: SignIn): void => {
    // Once: a check that finds the change retires it as it records it, and the caller after.
    if (signIn.over) return;
    signIn.over = true;
    signIn.tell("not-finished");
    signIn.stop();
    for (const cancel of signIn.cancel) cancel();
    signIn.cancel = [];
    if (signIns.get(target.id) === signIn) signIns.delete(target.id);
    leave(target, signIn);
    void signIn.child?.end();
    changed();
  };
  /** A named target whose folder the record no longer holds as the one it was checked on. */
  const replaced = (target: Target): boolean =>
    target.home !== undefined && currentFolder(target.id)?.identity !== (target.identity ?? null);
  /**
   * The sign-in under way for subscription `id`, of the folder it is on now: one of a folder
   * replaced since is retired here, once, and is no sign-in of the one now there.
   */
  const activeOf = (id: string): SignIn | undefined => {
    const going = signIns.get(id);
    if (going === undefined || going.over) return undefined;
    if (!replaced(going.target)) return going;
    dropStale(going.target, going);
    return undefined;
  };
  /** How subscription `id`'s last sign-in ended, only while it was of the folder it is on now. */
  const lastOf = (id: string): SignInEnd | null => {
    const kept = lastSignIns.get(id);
    if (kept === undefined) return null;
    if (kept.identity === null) return kept.end;
    return currentFolder(id)?.identity === kept.identity ? kept.end : null;
  };
  // A folder found replaced or another confirmed: a sign-in under way on the one before is retired
  // then, once; it is never anyone's Stop, and nothing of it is said or looked at after.
  const unwatchFolders = record.subscribe((event) => {
    if (event.kind !== "subscription.home.changed" && event.kind !== "subscription.home.confirmed")
      return;
    // What was refused was the sign-in in the folder before.
    refusals.delete(String(event.payload.subscriptionId));
    const going = signIns.get(String(event.payload.subscriptionId));
    if (going !== undefined && !going.over && replaced(going.target)) {
      dropStale(going.target, going);
    }
  });
  const looks = new Map<string, Promise<LookResult>>();
  /** Defaults with a look under way that a client asked for: they show `looking`. */
  const showing = new Set<BotAgent>();
  const installs = new Map<BotAgent, Installing>();
  /** Installs whose installer has started: only they show `installing`. */
  const installersRunning = new Set<BotAgent>();
  /**
   * The agents whose installer this engine started and hasn't seen end, past its time limit too.
   * Known by the program's own handle, never by its process id, which another program can get.
   */
  const installersAlive = new Set<BotAgent>();
  /** What each install by this engine does, from its fetch to the look after it. */
  const progress = new Map<
    BotAgent,
    Pick<ShellAgent, "installStep" | "installSize" | "installSlow">
  >();
  /** The updates whose installer has started, each settled once it is over. */
  const updates = new Map<BotAgent, Promise<unknown>>();
  /** By agent, how many of its updates have started an installer. */
  const updatesRun = new Map<BotAgent, number>();
  /** The updates that wait for the bots at work to finish. */
  const waiting = new Set<BotAgent>();
  /** The agents whose last finished look is from before an install that ended well. */
  const outdated = new Set<BotAgent>();
  /** The agents whose program an update left so that no look at it could finish since. */
  const broken = new Set<BotAgent>();
  /**
   * Linux only: installs under way that this engine did not start, each by the wait for its lock.
   * They show `installing` too.
   */
  const following = new Map<BotAgent, SetUpChild>();
  const signIns = new Map<string, SignIn>();
  // A stop on a new connection can overtake the start on the old one.
  const dismissed = new Set<string>();
  const attemptOf = (by: string | null, attempt: string) =>
    [...signIns.values()].find(({ away }) => away?.by === by && away.attempt === attempt);
  /** By subscription, its last sign-in to end, until that one's program has exited. */
  const leaving = new Map<string, Leaving>();
  const leave = (target: Target, { child }: SignIn): void => {
    if (child === undefined) return;
    const exited = child.gone ?? child.exited;
    const clear = exited
      .then(() => looks.get(lookKey(target)))
      .then(() => {
        if (leaving.get(target.id) === left) leaving.delete(target.id);
      });
    const left: Leaving = { exited, clear };
    leaving.set(target.id, left);
  };
  /** Whether `done` settles before `SIGN_IN_END_WAIT_MS` is up. */
  const inTime = async (done: Promise<unknown>): Promise<boolean> => {
    let cancel = (): void => {};
    const late = new Promise<false>((resolve) => {
      cancel = clock.after(SIGN_IN_END_WAIT_MS, () => resolve(false));
    });
    const settled = await Promise.race([done.then(() => true), late]);
    cancel();
    return settled;
  };
  /** Why another sign-in is refused while the one for `target` runs or its program still exits. */
  const heldLine = ({ agent, id }: Target): string =>
    record.view((state) => {
      const found = state.subscription(id);
      return signingInLine(found === undefined ? AGENT_NAMES[agent] : subscriptionName(found));
    });
  /** Why a sign-in that names no account isn't started. */
  const accountLine = (agent: Target["agent"]): string =>
    `Sign in to ${AGENT_NAMES[agent]} on your computer in Clawtrate.`;
  /** How each subscription's last sign-in ended, with the folder it was of (null for a default). */
  const lastSignIns = new Map<string, { end: SignInEnd; identity: string | null; id: string }>();
  const listeners = new Set<() => void>();
  const closing = new AbortController();
  let closed = false;
  const shut = new Promise<"closed">((resolve) =>
    closing.signal.addEventListener("abort", () => resolve("closed"), { once: true }),
  );

  /** The start records of `agent`'s installs, beside the lock every copy shares; none without installs. */
  const startRecordOf = (agent: BotAgent) => {
    const spec = INSTALLERS[agent];
    if (!canInstallHere || spec === undefined) return undefined;
    return startRecord(dirname(installLockFile(installLock, setUp!.home, spec)), spec.starts);
  };

  /** Where each install's attempt folder is made: the engine's own. */
  const installRoot = join(cwd, "installs");
  /** The scripts left there by `agent`'s installs. */
  const scriptsOf = (agent: BotAgent): string[] =>
    existsSync(installRoot) ? attemptsOf(installRoot, agent) : [];

  const tries = new Map<BotAgent, Promise<LockTried>>();
  /** The programs of those tries, which end with this engine. */
  const trying = new Set<SetUpChild>();
  /**
   * Whether `agent`'s lock is free now, on Linux, by the very start an install would have: in a
   * scope of its own, and only when that is neither free nor held, without one, as where no service
   * manager answers. One try at a time, so that none is ever held by another of this engine's.
   */
  const tryLock = (agent: BotAgent): Promise<LockTried> => {
    const under = tries.get(agent);
    if (under !== undefined) return under;
    const tried = (async (): Promise<LockTried> => {
      const { home, lang = DEFAULT_LANG, start, canRun: runnable = canRun } = setUp!;
      const lock = installLock!;
      const lockFile = installLockFile(lock, home, INSTALLERS[agent]!);
      if (!lockUsable(lock, lockFile, runnable)) return { lock: "unknown", scoped: false };
      const scope = lock.scope !== undefined && runnable(lock.scope.tool) && inOwnRuntime();
      for (const scoped of scope ? [true, false] : [false]) {
        if (closed) break;
        const child = start(lockTry(lock, lockFile, home, lang, scoped));
        trying.add(child);
        const cancel = clock.after(LOCK_TRY_MS, () => void child.end());
        const { code } = await child.exited;
        cancel();
        trying.delete(child);
        if (code === 0) return { lock: "free", scoped };
        if (code === LOCK_BUSY) return { lock: "held", scoped };
      }
      return { lock: "unknown", scoped: false };
    })().catch((): LockTried => ({ lock: "unknown", scoped: false }));
    tries.set(agent, tried);
    void tried.then(() => tries.delete(agent));
    return tried;
  };
  const inOwnRuntime = (): boolean => setUp?.ownRuntime?.() ?? ownRuntime();

  /**
   * On Linux, an install that this engine did not start and that holds its lock: its row says so
   * until the lock is free, at most `INSTALL_LIMIT_MS` from its start. Then its script goes, and a
   * look says what came of it.
   */
  const follow = (agent: BotAgent, at: number): void => {
    const left = Math.min(at + INSTALL_LIMIT_MS - clock.now(), INSTALL_LIMIT_MS);
    if (closed || left <= 0 || following.has(agent) || installersAlive.has(agent)) return;
    const { home, lang = DEFAULT_LANG, start } = setUp!;
    const lockFile = installLockFile(installLock!, home, INSTALLERS[agent]!);
    const scripts = scriptsOf(agent);
    let wait: SetUpChild;
    try {
      wait = start(lockWait(installLock!, lockFile, home, lang, Math.ceil(left / 1000)));
    } catch {
      return;
    }
    following.set(agent, wait);
    changed();
    void wait.exited.then(async ({ code }) => {
      following.delete(agent);
      if (closed) return;
      if (code === 0) for (const folder of scripts) quietly(() => removeEnded(folder));
      // A wait that failed says nothing, and the next look a client asks for tries the lock again.
      if (code === 0 || code === LOCK_BUSY) await lookAfterInstaller(agent, code === 0);
      changed();
    });
  };

  /**
   * What a start on record means. This engine's own installer still running, however long, is
   * `busy`. Else on Linux the lock says it: held, an install running (`busy`), which is then
   * followed; free, one that did not finish (`unfinished`). On macOS its age does, by the desktop
   * app's rule: one younger than `INSTALL_HOLD_MS` is `busy`; one older, from a time to come or that
   * can't be read is `unfinished`.
   */
  const startState = async (agent: BotAgent): Promise<"none" | "busy" | "unfinished"> => {
    const found = startRecordOf(agent)?.read() ?? null;
    if (found === null) return "none";
    if (installersAlive.has(agent)) return "busy";
    if (installLock?.tellsRunning === true) {
      const { lock } = await tryLock(agent);
      if (lock === "held" && found !== "malformed") follow(agent, found.at);
      return lock === "free" ? "unfinished" : "busy";
    }
    if (found === "malformed") return "unfinished";
    const now = clock.now();
    return found.at <= now && now - found.at < INSTALL_HOLD_MS ? "busy" : "unfinished";
  };

  /** The models a look last kept for a subscription, and when it read them. */
  const storedModels = (subscription: string, agent: BotAgent) => {
    const state = record.view((view) => view.subscriptionState(subscription));
    return shownList(state?.models, state?.modelsAt, agent, state?.modelsSeen);
  };

  // A sign-in can finish without a paid plan. Check the record when showing the
  // result, since a run or a report of limits can settle it after the look.
  const shownState = (
    id: string,
    state: Looked["state"],
    noPlanNamed?: true,
  ): SubscriptionSignIn["state"] =>
    noPlanNamed && !record.view((view) => view.everWorked(id)) ? "needs-plan" : state;

  const list = (away = false): ShellAgent[] => {
    const freeModels = record.view((view) => view.settings().freeModels) ? "chosen" : "offered";
    return kinds.map((agent): ShellAgent => {
      const seen = defaults.get(agent);
      const line = installLine(agent, platform) ?? null;
      const by = signedInBy(agent);
      const adapter = agents.get(agent);
      const canSignIn = by === "engine" && adapter?.signInLaunch !== undefined;
      /** Every app starts its sign-in by `canSignIn`; the others' needs one that knows `signsInBy`. */
      const everyApp = agent === "claude" || agent === "codex";
      // One whose update waits or runs keeps its row through a look.
      const inUpdate = waiting.has(agent) || updates.has(agent);
      const looking = seen === undefined || (showing.has(agent) && !inUpdate);
      // Unchecked, the engine does not know enough to offer an install or a sign-in.
      const known = looking || seen.state !== "unchecked";
      const signsInBy = canSignIn
        ? "page"
        : by === "code" && adapter?.deviceSignIn !== undefined
          ? "code"
          : undefined;
      return {
        agent,
        state: looking ? "looking" : shownState(agent, seen.state, seen.noPlanNamed),
        ...(looking || seen.plan === undefined ? {} : { plan: seen.plan }),
        ...(looking || seen.signedOutBecause === undefined
          ? {}
          : { signedOutBecause: seen.signedOutBecause }),
        ...(seen?.launcherRefused && { launcherRefused: true }),
        ...(!looking && seen.state === "unchecked" && seen.broke && { doesntStart: true }),
        ...(looking || seen.onlyFree === undefined ? {} : { freeModels }),
        ...(looking || seen.version === undefined ? {} : { version: seen.version }),
        ...(looking || seen.needs === undefined ? {} : { programNeeds: seen.needs }),
        ...(looking || seen.untried === undefined ? {} : { programUntried: seen.untried }),
        ...(looking || seen.copy?.by === undefined ? {} : { canUpdate: true }),
        ...(!looking && seen.copy?.losesChats === true && { updateLosesChats: true }),
        ...(looking || seen.copy?.line === undefined ? {} : { updateCommand: seen.copy.line }),
        ...(!looking && seen.copy?.homebrewAhead === true && { homebrewAhead: true }),
        ...(looking || seen.copy?.updateTo === undefined ? {} : { updateTo: seen.copy.updateTo }),
        ...(looking || seen.copy?.updateFrom === undefined
          ? {}
          : { updateFrom: seen.copy.updateFrom }),
        ...(!looking && seen.sameCopy && { sameCopy: true }),
        ...(waiting.has(agent) && { updateWaits: true }),
        ...(updates.has(agent) && { updating: true }),
        ...(broken.has(agent) && { updateBroke: true }),
        ...storedModels(agent, agent),
        lookedAt: seen?.lookedAt ?? null,
        canAskFirst: canAskFirst(agents, agent),
        ...(asksNotYet(adapter?.capabilities?.()) && { asksNotYet: true }),
        canInstall: installsHere(agent) && known,
        canSignIn:
          everyApp &&
          (away ? canSignInAway : canSignInHere) &&
          (windows === undefined || startsHere.get(agent) !== undefined) &&
          canSignIn &&
          known,
        // The others' aren't started on Windows yet.
        ...(!everyApp && canSignInAway && known && signsInBy !== undefined
          ? {
              signsInBy,
              ...(adapter?.signInAccounts === undefined
                ? {}
                : { signInAccounts: [...adapter.signInAccounts] }),
            }
          : {}),
        installCommand: seen?.broke?.again ?? line,
        // For the person to copy, where they run it or an app can't start it.
        signInCommand:
          canSignIn || !everyApp
            ? signInCommand(agent, platform, startsHere.get(agent), env)
            : null,
        installing: installersRunning.has(agent) || following.has(agent),
        ...progress.get(agent),
        installUnfinished: seen?.installUnfinished ?? false,
        signingIn: signIns.get(agent)?.child !== undefined,
        ...(everyApp && !away && signIns.get(agent)?.slow && { signInSlow: true }),
        lastSignIn: lastSignIns.get(agent)?.end ?? null,
        lastSignInId: lastSignIns.get(agent)?.id ?? null,
        signingInId: signIns.get(agent)?.child === undefined ? null : signIns.get(agent)!.id,
        ...(looking || seen.checkFailed === undefined ? {} : { checkFailed: seen.checkFailed }),
      };
    });
  };

  /**
   * A subscription's own sign-in, as the last finished look of it found it: a default one's from
   * its agent's looks, a named one's from its own, never another's. `unchecked` until one of its
   * own looks has finished. Undefined for an agent this engine does not look at.
   */
  const signInOf = (subscription: {
    id: string;
    agent: BotAgent;
    isDefault: boolean;
  }): SubscriptionSignIn | undefined => {
    if (!kinds.includes(subscription.agent)) return undefined;
    const key = subscription.isDefault ? subscription.agent : subscription.id;
    const seen = subscription.isDefault ? defaults.get(subscription.agent) : namedSeen(key);
    // A default look that did not finish keeps the last finished one's state; with none, unchecked.
    const state = seen ? shownState(subscription.id, seen.state, seen.noPlanNamed) : "unchecked";
    const lastSignIn = lastOf(key);
    const going = activeOf(key);
    return {
      state,
      ...(seen?.plan === undefined ? {} : { plan: seen.plan }),
      ...(state === "needs-plan" && !seen?.checkFailed && { namesNoPaidPlan: true }),
      ...(seen?.signedOutBecause === undefined ? {} : { signedOutBecause: seen.signedOutBecause }),
      signingIn: going?.child !== undefined,
      signingInId: going?.child === undefined ? null : going.id,
      ...(going?.slow && { signInSlow: true as const }),
      lastSignIn,
      // Its mark, with the end it is of: none without one, as for a folder no longer there.
      ...(lastSignIn === null ? {} : { lastSignInId: lastSignIns.get(key)?.id ?? null }),
      ...(subscription.isDefault || seen === undefined ? {} : { lookedAt: seen.lookedAt }),
    };
  };

  /**
   * What a person sees: the list but `lookedAt`, whether a Member can use a bot on each, and each
   * named subscription's sign-in as `signInOf` gives it.
   */
  const shown = (): string =>
    JSON.stringify([
      list().map(({ lookedAt: _, ...rest }) => rest),
      kinds.map((agent) => knownToAskEveryTime(agents, agent) ?? null),
      // When it was said last counts there: an app goes by it only where it is newer than a failed run.
      [...defaults, ...named].flatMap(([id, seen]) =>
        seen.noPlanNamed ? [[id, seen.lookedAt]] : [],
      ),
      [...named.keys(), ...signIns.keys(), ...lastSignIns.keys()]
        .filter((id) => !(kinds as readonly string[]).includes(id))
        .sort()
        .map((id) => [
          id,
          namedSeen(id)?.state,
          namedSeen(id)?.plan,
          namedSeen(id)?.signedOutBecause,
          // The folder it is of: another folder's answer is news even when it reads the same.
          namedSeen(id)?.identity,
          activeOf(id)?.child === undefined ? null : activeOf(id)!.id,
          activeOf(id)?.slow,
          lastOf(id),
          lastSignIns.get(id)?.id,
        ]),
    ]);
  let lastShown = shown();

  /** Tells the listeners, only when what a person sees has changed. */
  const changed = (): void => {
    if (closed) return;
    const now = shown();
    if (now === lastShown) return;
    lastShown = now;
    for (const listener of [...listeners]) listener();
  };

  /** Whether the subscription is marked as used up. */
  const isMarkedOut = (subscription: string): boolean =>
    record.view((view) => view.subscriptionState(subscription)?.outAt != null);

  /** What was kept of the last read of a subscription's models. */
  const keptRead = (subscription: string): KeptRead | undefined => {
    const state = record.view((view) => view.subscriptionState(subscription));
    if (state === undefined) return undefined;
    const seen = state.modelsSeen === null ? null : (JSON.parse(state.modelsSeen) as ReadFacts);
    const models = state.models === null ? null : (JSON.parse(state.models) as KeptModel[]);
    return {
      listed: models !== null,
      unpriced: seen?.unpriced === true || lacksPrices(models),
      seen,
      readAt: state.modelsAt,
    };
  };

  /**
   * One look at `target` at a time: a look asked while one runs gets that one's answer. `asked`:
   * a client asked for it (a shell follow, `agents.look`), so its row shows `looking` meanwhile.
   * `again`: a person asked to look again (`agents.look`), so its models are read again too.
   * `forLimits`: it is made to ask for the plan's limits, so the program is opened as for its models.
   */
  const look = (
    target: Target,
    asked = false,
    again = false,
    forLimits = false,
  ): Promise<LookResult> => {
    const isDefault = target.home === undefined;
    if (asked && isDefault && !closed && !showing.has(target.agent)) {
      showing.add(target.agent);
      changed();
    }
    const key = lookKey(target);
    const running = looks.get(key);
    if (running !== undefined) return running;
    /**
     * What a look that did not finish answers: the state the last finished one gave, if any. Never
     * `not-found` for one that could not be looked at, as that program is there, nor from before
     * an install that ended well.
     */
    const unfinished = (checkFailed: CheckFailure): LookResult => {
      const kept = isDefault ? defaults.get(target.agent) : namedSeen(target.id);
      const mayBeThere =
        checkFailed === "could-not-look" || (isDefault && outdated.has(target.agent));
      if (kept === undefined || (kept.state === "not-found" && mayBeThere))
        return { state: "unchecked", checkFailed, finished: false };
      return {
        state: kept.state,
        ...(kept.noPlanNamed && { noPlanNamed: true }),
        ...(kept.byKeyHelper && { byKeyHelper: true }),
        ...(kept.plan === undefined ? {} : { plan: kept.plan }),
        ...(kept.signedOutBecause === undefined ? {} : { signedOutBecause: kept.signedOutBecause }),
        ...(kept.launcherRefused && { launcherRefused: true }),
        // One that could not be looked at another way may start by now.
        ...(kept.broke && checkFailed !== "could-not-look" && { broke: kept.broke }),
        ...(kept.onlyFree === undefined ? {} : { onlyFree: kept.onlyFree }),
        ...(kept.version === undefined ? {} : { version: kept.version }),
        ...(kept.needs === undefined ? {} : { needs: kept.needs }),
        ...(kept.copy === undefined ? {} : { copy: kept.copy }),
        ...(kept.untried === undefined ? {} : { untried: kept.untried }),
        checkFailed,
        finished: false,
      };
    };
    const looking = (async (): Promise<LookResult> => {
      const adapter = agents.get(target.agent);
      if (adapter?.look === undefined || closed) return unfinished("could-not-look");
      // A look that finds the program clears the start records listed before it began.
      const records = isDefault ? startRecordOf(target.agent) : undefined;
      let before: readonly string[] = [];
      try {
        before = records?.names() ?? [];
      } catch {
        // Nothing is removed for a look whose records couldn't be listed.
      }
      const cut = new AbortController();
      const stop = (): void => cut.abort();
      closing.signal.addEventListener("abort", stop, { once: true });
      const cancel = clock.after(LOOK_DEADLINE_MS, stop);
      const cutShort = new Promise<"cut">((resolve) =>
        cut.signal.addEventListener("abort", () => resolve("cut"), { once: true }),
      );
      // The models are read only when they could have changed: `whyReadModels` says.
      const kept = keptRead(target.id);
      let read = true;
      let seenThen: ReadFacts | undefined;
      const was = isDefault ? defaults.get(target.agent) : namedSeen(target.id);
      let forgot = false;
      const stateNow = (answer: Parameters<typeof stateOf>[0]): Looked => {
        const said = stateOf(answer);
        // Said by the program itself: once it calls itself signed in again, that is another sign-in.
        if (said.state === "not-signed-in" && said.signedOutBecause === undefined)
          refusals.delete(target.id);
        const refused = said.state === "ready" && refusals.get(target.id)?.again === true;
        return refused ? { state: "not-signed-in" } : said;
      };
      /** Another account's limits go as soon as the program says so: before it is asked for its own. */
      const forgetOther = (now: Looked): void => {
        if (forgot || adapter.readsLimits !== true || stale(target)) return;
        if (!anotherAccount(was, kept?.seen, now)) return;
        forgot = true;
        limitReads.forget(target.id);
      };
      const readModels = (given: Parameters<typeof seenOf>[0]): boolean => {
        seenThen = seenOf(given);
        forgetOther(stateNow({ found: true, ...given }));
        const now = clock.now();
        read = whyReadModels(kept, seenThen, { now, askedAgain: again || forLimits }) !== undefined;
        return read;
      };
      const ask: { answered?: LimitsAnswered | undefined } = {};
      const readLimits = (): boolean => (ask.answered = limitReads.take(target.id)) !== undefined;
      try {
        const input = { env, cwd, signal: cut.signal, readModels, readLimits };
        const tried = () =>
          Promise.race([
            adapter.look!(isDefault ? input : { ...input, home: target.home! }).catch(
              () => "failed" as const,
            ),
            cutShort,
          ]);
        let answer = await tried();
        if (typeof answer === "object" && "brokenCopy" in answer) {
          const { promise: over, resolve } = Promise.withResolvers<void>();
          const cancelWait = clock.after(START_AGAIN_MS, resolve);
          const waited = await Promise.race([over, cutShort]);
          cancelWait();
          answer = waited === "cut" ? waited : await tried();
        }
        // Cut short, by its deadline or the close, failed, or the program could not be looked at:
        // it says nothing of the sign-in.
        if (answer === "failed") return unfinished("failed");
        if (answer === "cut" || cut.signal.aborted) return unfinished("timed-out");
        const file = "brokenCopy" in answer ? answer.brokenCopy : undefined;
        const again =
          file === undefined || !isDefault
            ? undefined
            : await Promise.race([toInstallAgain(target.agent, cut.signal, cutShort), cutShort]);
        if (again === "cut" || cut.signal.aborted) return unfinished("timed-out");
        const broke = file !== undefined && {
          broke: { copy: file, ...(again !== undefined && { again }) },
          ...(file !== "" && file === was?.broke?.copy && { sameCopy: true as const }),
        };
        if ("couldNotLook" in answer) {
          // An update that ran or runs has its own words, and needs what was known of the copy.
          const updated = broken.has(target.agent) || updates.has(target.agent);
          return broke && isDefault && !updated
            ? { state: "unchecked", checkFailed: "could-not-look", ...broke, finished: false }
            : unfinished("could-not-look");
        }
        // On Windows, whether a sign-in may start the program a session would: found within the
        // same deadline, since a PATH folder on a share may never answer.
        if (windows !== undefined) {
          const program = answer.found
            ? await Promise.race([
                windowsSignInProgram(target.agent, env, windows, cut.signal),
                cutShort,
              ])
            : undefined;
          if (program === "cut" || cut.signal.aborted) return unfinished("timed-out");
          startsHere.set(target.agent, program?.path);
        }
        // After that wait: Check again may have come meanwhile, and joins this look.
        const looked = stateNow(answer);
        let askLimits = false;
        if (answer.found && !stale(target)) {
          const before = forgot;
          forgetOther(looked);
          // What this look was told is of the account now signed in, so it is kept as a new ask's.
          if (forgot && !before && ask.answered !== undefined)
            ask.answered = limitReads.take(target.id);
          askLimits = forgot && looked.state === "ready" && ask.answered === undefined;
          ask.answered?.(answer.limits);
        }
        if (records !== undefined && looked.state !== "not-found")
          quietly(() => records.remove(before));
        // A list is kept unless the program said it is signed out; it never says it is signed in.
        const models =
          answer.found && answer.signedIn !== false ? shellModels(answer.models) : null;
        const facts = seenThen ?? seenOf(answer.found ? answer : { signedIn: false });
        const chosen = seenThen !== undefined;
        // Read only for the limits' sake, a list that didn't come leaves the one kept.
        if (
          forLimits &&
          !models?.length &&
          whyReadModels(kept, facts, { now: clock.now(), askedAgain: false }) === undefined
        )
          read = false;
        // The version is what the program told the look before its models were read, if it did.
        const {
          needs = undefined,
          tooOld = undefined,
          program = undefined,
          untried = undefined,
        } = answer.found ? answer : {};
        const isOld = needs === "runs" || needs === "asks";
        const old = tooOld ?? (isOld ? (facts.version ?? undefined) : undefined);
        const copy =
          !isDefault || old === undefined
            ? undefined
            : canInstallHere
              ? await copyOf(target.agent, old, copyHost())
              : windows !== undefined && setUp !== undefined
                ? await windowsCopy(target.agent, old, windows, program, cutShort)
                : undefined;
        const sameCopy =
          windows !== undefined && copy !== undefined && copy.mark === was?.copy?.mark;
        const version = {
          ...(facts.version === null ? {} : { version: facts.version }),
          ...(isOld && { needs }),
          ...(copy !== undefined && { copy }),
          ...(sameCopy && { sameCopy: true as const }),
          ...(untried !== undefined && { untried }),
        };
        const cutOff =
          records !== undefined &&
          looked.state === "not-found" &&
          (await startState(target.agent)) === "unfinished";
        const noVersion = needs === "version";
        const said = { models, read, facts, chosen, askLimits, cutOff, noVersion };
        return { ...looked, ...version, ...broke, finished: true, ...said };
      } finally {
        // An ask with no answer above had none.
        ask.answered?.(undefined);
        cancel();
        cut.abort();
        closing.signal.removeEventListener("abort", stop);
      }
    })();
    // Every caller of this key, the first and any that join while it runs, gets this one answer:
    // checked against the folder when it comes, never the raw one.
    const guarded = looking.then((result) => (stale(target) ? STALE_LOOK : result));
    looks.set(key, guarded);
    void looking.then((result) => {
      const { finished, models, read, facts, chosen, askLimits, cutOff, ...rest } = result;
      const { noVersion: _noVersion, ...looked } = rest;
      // Only its own: a look of a folder confirmed since may be under way under another key.
      if (looks.get(key) === guarded) looks.delete(key);
      if (closed) return;
      // A named one's folder replaced while it looked: nothing of it is kept, its models included.
      if (stale(target)) return changed();
      const lookedAt = clock.now();
      // A finished look that read the models replaces the list kept, an empty answer included.
      if (finished && read === true)
        keepModels(target.id, models ?? null, facts ?? null, chosen === true);
      if (!isDefault) {
        // Kept as the look of the folder it began on, which is still the one.
        if (finished)
          named.set(target.id, { ...looked, lookedAt, identity: target.identity ?? null });
        changed();
        if (askLimits === true) void look(target, false, false, true);
        return;
      }
      showing.delete(target.agent);
      // A look that did not finish keeps the last finished one's state, and changes nothing else.
      const before = defaults.get(target.agent);
      // It has more than its free models now: their limit is no longer all of it.
      if (finished && hasAnother(target.agent, looked, models) && isMarkedOut(target.id))
        limitReads.forget(target.id);
      const installUnfinished = finished ? cutOff === true : (before?.installUnfinished ?? false);
      defaults.set(target.agent, { ...looked, lookedAt, installUnfinished, finished });
      if (finished) {
        broken.delete(target.agent);
        outdated.delete(target.agent);
      }
      changed();
      if (askLimits === true) void look(target, false, false, true);
    });
    // Its answer is of the folder it began on: once another is confirmed, its caller learns only
    // that the folder is not the one it looked at.
    return guarded;
  };

  const keepModels = (
    subscriptionId: string,
    models: KeptModel[] | null,
    facts: ReadFacts | null,
    chosen: boolean,
  ): void => {
    try {
      // Prices are read on their own and can be late: until they come, the list says which models
      // were free and which cost something before.
      const unpriced = lacksPrices(models);
      const before = unpriced
        ? record.view((state) => state.subscriptionState(subscriptionId)?.models)
        : undefined;
      const known = before == null ? undefined : (JSON.parse(before) as KeptModel[]);
      record.commit({
        id: `${REPORT_ID_PREFIX}models:${subscriptionId}:${randomUUID()}`,
        kind: "subscription.models",
        payload: {
          subscriptionId,
          models: models && withKnownPrices(models, known),
          seen: facts && { ...facts, ...(unpriced && { unpriced }) },
          chosen,
        },
        at: clock.now(),
      });
    } catch {
      // The record is closed: this process is ending.
    }
  };

  const defaultTarget = (agent: BotAgent): Target => ({ id: agent, agent });

  /**
   * The look that says what an installer's end came to: one that began before that end may have
   * missed the program, so it is waited for and never joined. `well`: the installer ended well, so
   * what a look said before it no longer holds.
   */
  const lookAfterInstaller = async (agent: BotAgent, well: boolean): Promise<LookResult> => {
    await looks.get(lookKey(defaultTarget(agent)));
    if (well) outdated.add(agent);
    return look(defaultTarget(agent));
  };

  /** The subscription `id` names, ready to look at; a refusal when there is none to look at. */
  const targetOf = (id: unknown): Target | string => {
    if (typeof id !== "string") return "Name a subscription.";
    const subscription = record.view((state) => state.subscription(id));
    if (subscription === undefined) return "That subscription does not exist.";
    // One a newer build made for an agent this engine doesn't offer is never looked at or run.
    if (!kinds.includes(subscription.agent))
      return isKnown(subscription.agent) && !isAgent(subscription.agent)
        ? NOT_OFFERED_LINE
        : "That subscription does not exist.";
    if (subscription.home === null) return defaultTarget(subscription.agent);
    // The program never starts on a home that is no longer the folder that was added.
    if (!checkHome(subscription, reportHome(id)))
      return homeChangedLine(subscriptionName(subscription));
    // The identity the check left in the record: what this look is of.
    const identity = currentFolder(id)?.identity ?? null;
    return { id, agent: subscription.agent, home: subscription.home, identity };
  };

  /**
   * Each program whose limits are due is asked for them, one after another, in a look that reads its
   * models too, which is what opens a program to ask. One last found signed out or missing isn't
   * started for it.
   */
  const readAllLimits = async (): Promise<void> => {
    for (const each of record.view((state) => state.subscriptions())) {
      const { id } = each;
      if (agents.get(each.agent)?.readsLimits !== true || updates.has(each.agent)) continue;
      const found = signInOf(each)?.state;
      if (found === "not-signed-in" || found === "not-found") continue;
      // Twice, as a look already under way can end without having asked.
      for (let tries = 0; tries < 2 && !closed && limitReads.due(id); tries += 1) {
        const target = targetOf(id);
        if (
          typeof target === "string" ||
          (await look(target, false, false, true)).state !== "ready"
        )
          break;
      }
    }
  };

  /** The target of a sign-in's payload: `{ agent }` for its default, or `{ subscription }`. */
  const signInTarget = (payload: Record<string, unknown>): Target | string => {
    if (payload.subscription !== undefined) return targetOf(payload.subscription);
    if (!isAgent(payload.agent) || !kinds.includes(payload.agent))
      return agentRefusal(payload.agent);
    return defaultTarget(payload.agent);
  };

  /**
   * As a Linux engine starts: each agent with a start on record, or a script left by an install,
   * has its lock tried. Held, that install runs on and is followed; free, its scripts go.
   */
  const takeUp = async (): Promise<void> => {
    if (!canInstallHere || !installLock.tellsRunning) return;
    for (const agent of kinds) {
      if (INSTALLERS[agent] === undefined) continue;
      const scripts = scriptsOf(agent);
      const found = startRecordOf(agent)?.read() ?? null;
      if (scripts.length === 0 && found === null) continue;
      const { lock } = await tryLock(agent);
      if (lock === "held" && found !== null && found !== "malformed") follow(agent, found.at);
      if (lock === "free") for (const folder of scripts) quietly(() => removeEnded(folder));
    }
  };
  // An install waits for it, so that it never finds the lock taken by this.
  const takenUp = takeUp().catch(() => {});

  type Failed = Extract<InstallAnswer, { result: "failed" }>;
  const failed = (reason: Failed["reason"]): Failed => ({ result: "failed", reason });

  /** What an install or an update starts with: its installer, its lock and its start record. */
  const startOf = (agent: BotAgent) => {
    const { home, canRun: runnable = canRun } = setUp!;
    const spec = INSTALLERS[agent];
    // A kind the person installs has no installer here: nothing is fetched or started.
    if (spec === undefined || installLock === undefined) return undefined;
    const lockFile = installLockFile(installLock, home, spec);
    return {
      agent,
      spec,
      lock: installLock,
      lockFile,
      record: startRecord(dirname(lockFile), spec.starts),
      usable: () => lockUsable(installLock, lockFile, runnable),
    };
  };
  type Start = NonNullable<ReturnType<typeof startOf>>;

  /** Whether another install or update runs or was cut off: the old records to set aside, or why not. */
  const clearToStart = async (
    { agent, lock, record }: Start,
    person: boolean,
  ): Promise<{ there: readonly string[]; scoped: boolean } | Failed> => {
    // The records there first, then what they mean: one published in between is never set aside.
    let there: readonly string[];
    try {
      there = record.names();
    } catch {
      return failed("unfinished");
    }
    // Its own installer from before still runs: said before anything is fetched or set aside.
    if (installersAlive.has(agent)) return failed("busy");
    // Held, nothing is fetched and any record stays as it is, whoever's install it is.
    const tried = lock.tellsRunning ? await tryLock(agent) : undefined;
    if (tried?.lock === "held") return failed("busy");
    if (tried?.lock === "unknown") return failed("cannot-start");
    const onRecord =
      tried === undefined ? await startState(agent) : there.length > 0 ? "unfinished" : "none";
    if (onRecord === "busy") return failed("busy");
    if (onRecord === "unfinished" && !person) return failed("unfinished");
    return { there, scoped: tried?.scoped === true };
  };

  /** What `copyOf` reads a copy with: npm is asked here, for `NPM_ASK_MS` at most. */
  const copyHost = (): CopyHost => {
    const { home, lang = DEFAULT_LANG, run = spawnProgram } = setUp!;
    const ask = async (launch: ProgramLaunch): Promise<string | undefined> => {
      const late = new AbortController();
      const cancel = clock.after(NPM_ASK_MS, () => late.abort());
      const signal = AbortSignal.any([late.signal, closing.signal]);
      try {
        const { code, stdout } = await runProgram(run, { ...launch, stdin: "" }, "npm", signal);
        return code === 0 ? stdout : undefined;
      } catch {
        return undefined;
      } finally {
        cancel();
      }
    };
    return { env, home, lang, cwd, ask };
  };

  /**
   * The copy of `agent` that a session starts on Windows, which said `version`: the
   * file its look gave, `program`, or the one a sign-in starts. A folder on a share may never answer: past
   * `WINDOWS_COPY_MS`, or once `stopped`, there is none, and the look goes on with what it knows.
   */
  const windowsCopy = async (
    agent: BotAgent,
    version: string,
    programs: WindowsPrograms,
    program: string | undefined,
    stopped: Promise<unknown>,
  ): Promise<Copy | undefined> => {
    const read = async () => {
      const file =
        program === undefined
          ? startsHere.get(agent)
          : ((await programs.fileOf?.(program).catch(() => undefined)) ?? program);
      return copyOnWindows(agent, version, file, env, setUp!.home, programs);
    };
    let cancel = () => {};
    const late = new Promise<undefined>((resolve) => {
      cancel = clock.after(WINDOWS_COPY_MS, () => resolve(undefined));
    });
    try {
      return await Promise.race([read(), late, stopped.then(() => undefined)]);
    } finally {
      cancel();
    }
  };

  /**
   * What a person runs to install the copy of `agent` that doesn't start again, the way it came: one
   * put anywhere else would leave this one to be found first.
   */
  const toInstallAgain = async (
    agent: BotAgent,
    signal: AbortSignal,
    stopped: Promise<unknown>,
  ): Promise<string | undefined> => {
    if (canInstallHere) return (await copyOf(agent, "", copyHost()))?.again;
    if (windows === undefined || setUp === undefined) return undefined;
    const program = await windowsSignInProgram(agent, env, windows, signal);
    return (await windowsCopy(agent, "", windows, program?.path, stopped))?.again;
  };

  /** An install, with its row saying what it does (`progress`) until it is over. */
  const withSteps = async (
    agent: BotAgent,
    run: () => Promise<InstallAnswer>,
  ): Promise<InstallAnswer> => {
    progress.set(agent, {});
    const cancel = clock.after(INSTALL_SLOW_MS, () => {
      progress.set(agent, { ...progress.get(agent), installSlow: true });
      changed();
    });
    try {
      return await run();
    } finally {
      cancel();
      progress.delete(agent);
      changed();
    }
  };

  /** Shows `step` in place of the one before it, on a row that shows any; none while not known. */
  const atStep = (agent: BotAgent, step?: InstallStep, size?: string): void => {
    const now = progress.get(agent);
    if (now === undefined || (now.installStep === step && now.installSize === size)) return;
    progress.set(agent, {
      ...(step !== undefined && { installStep: step }),
      ...(size !== undefined && { installSize: size }),
      ...(now.installSlow && { installSlow: true }),
    });
    changed();
  };

  /**
   * Follows what `agent`'s installer names as its step in `output`'s file, which it closes at the
   * end. What it gives back ends that, and says the last step named.
   */
  const followSteps = (agent: BotAgent, spec: InstallerSpec, output: number) => {
    let last: InstallStep | undefined;
    const read = (): void =>
      quietly(() => {
        const said = stepSaid(output, spec);
        if (said === undefined) return;
        last = said.step;
        atStep(agent, said.step, said.size);
      });
    let cancel = (): void => {};
    const again = (): void => {
      read();
      cancel = clock.after(INSTALL_STEP_MS, again);
    };
    atStep(agent);
    again();
    return (): InstallStep | undefined => {
      cancel();
      read();
      quietly(() => closeSync(output));
      return last;
    };
  };

  /** The installer, fetched and written whole to a new folder of its own: its script, or why not. */
  const fetchScript = async ({ agent, spec }: Start): Promise<string | Failed> => {
    let bytes: Uint8Array;
    try {
      bytes = await fetchInstaller(
        spec,
        (ms, fn) => clock.after(ms, fn),
        setUp!.fetch,
        undefined,
        closing.signal,
      );
    } catch {
      return failed("download-failed");
    }
    if (closed) return failed("cannot-start");
    let script: string;
    try {
      script = await prepareAttempt(installRoot, agent, bytes);
    } catch {
      return failed("cannot-start");
    }
    if (!closed) return script;
    quietly(() => removeAttempt(script));
    return failed("cannot-start");
  };

  /** Why `agent`'s script can't be run to update it: it would put a version there no bot was tried on. */
  const goesTooFar = async (agent: BotAgent): Promise<Failed | undefined> => {
    const newest = newestAt(agent);
    if (newest === undefined) return undefined;
    const after = (ms: number, fn: () => void) => clock.after(ms, fn);
    try {
      const { fetch } = setUp!;
      const answer = await fetchInstaller(newest, after, fetch, undefined, closing.signal);
      return staysWithin(agent, answer) ? undefined : failed("not-supported");
    } catch {
      return failed("download-failed");
    }
  };

  /** A fetched installer's start, checked: only the command built here goes through. */
  const scriptLaunch = ({ spec, lock, lockFile }: Start, script: string, scoped: boolean) => {
    const { home, lang = DEFAULT_LANG } = setUp!;
    const launch = installLaunch(lock, spec, lockFile, script, home, lang, scoped);
    installCheck(lock, spec, lockFile, installRoot, home, scoped)(launch);
    return launch;
  };

  /**
   * An install's or an update's start and end, with no wait before the start: the old records
   * removed, the shared one reserved for this attempt, and what `launch` builds started, with only
   * its own variables. It answers with the look after an end that is a good one, else with why it
   * isn't. An end that leaves it unsure whether an installer still runs (`InstallLock.unsure`)
   * leaves the record and the script; any other calls `clean`. With `script`, an install's own, its
   * steps show on the row.
   */
  const runInstaller = async (
    { agent, spec, lock, record }: Start,
    clear: { there: readonly string[]; scoped: boolean },
    launch: (scoped: boolean) => ProgramLaunch,
    clean: () => void,
    began: () => void,
    script?: string,
  ): Promise<LookResult | Failed> => {
    let mine: Reservation | null;
    try {
      // Of an install that did not finish. The lock is held for as long as that start's lock tool
      // runs its installer, and this start then ends `busy`.
      record.remove(clear.there);
      mine = record.reserve(clock.now());
    } catch {
      mine = null;
    }
    if (mine === null) {
      clean();
      return failed("busy");
    }
    const reservation = mine;
    const release = (): void => quietly(() => record.release(reservation));
    const output = script === undefined ? undefined : outputOf(script);
    let child: SetUpChild;
    try {
      // As the lock was tried, while the person's runtime folder is still their own.
      child = setUp!.start(launch(clear.scoped && inOwnRuntime()), output);
    } catch {
      if (output !== undefined) closeSync(output);
      release();
      clean();
      return failed("cannot-start");
    }
    installersRunning.add(agent);
    installersAlive.add(agent);
    void child.exited.then(() => installersAlive.delete(agent));
    const steps = output === undefined ? undefined : followSteps(agent, spec, output);
    began();
    changed();
    try {
      // The engine waits for its end, its time limit or the engine's close, whichever is first.
      // Neither the limit nor the close ends the installer: ended partway, it could leave a
      // program half in place. It is left with its lock, its record and its script, as they are.
      let cancel = (): void => {};
      const late = new Promise<"late">((resolve) => {
        cancel = clock.after(INSTALL_LIMIT_MS, () => resolve("late"));
      });
      const ended = await Promise.race([child.exited, late, shut]);
      cancel();
      const last = steps?.();
      const during = last === undefined ? {} : { during: last };
      if (ended === "closed") return failed("cannot-start");
      installersRunning.delete(agent);
      atStep(agent, "check");
      if (ended === "late") {
        // It may still finish by itself: a look then says what came of it.
        void child.exited.then(async ({ code }) => {
          if (closed) return;
          await lookAfterInstaller(agent, code === 0);
          changed();
        });
        await lookAfterInstaller(agent, false);
        return { ...failed("timed-out"), ...during };
      }
      if (!ended.started) {
        clean();
        release();
        return failed("cannot-start");
      }
      if (ended.signal !== null || ended.code === null || lock.unsure.includes(ended.code)) {
        // An end the engine can't tell from the lock tool's own, or not normal: its writer may
        // still run.
        await lookAfterInstaller(agent, false);
        return ended.code === LOCK_BUSY
          ? failed("busy")
          : { ...failed("installer-failed"), ...during };
      }
      clean();
      release();
      // The lock tool started nothing.
      if (lock.neverStarted.includes(ended.code)) return failed("cannot-start");
      const after = await lookAfterInstaller(agent, ended.code === 0);
      return ended.code === 0 ? after : { ...failed("installer-failed"), ...during };
    } finally {
      installersRunning.delete(agent);
      changed();
    }
  };

  /**
   * The look after one that missed the program right after its installer's good end: it can be there
   * only a moment later. Then it's missing.
   */
  const lookOnceMore = async (agent: BotAgent): Promise<LookResult> => {
    let cancel = (): void => {};
    const settled = new Promise<void>((resolve) => {
      cancel = clock.after(INSTALL_SETTLE_MS, resolve);
    });
    await Promise.race([settled, shut]);
    cancel();
    return lookAfterInstaller(agent, false);
  };

  /** The install of `agent` on Windows (`installOnWindows`), and the look after it. */
  const installThere = async (
    agent: BotAgent,
    stop: AbortSignal | undefined,
    stopped: () => boolean,
    began: () => void,
  ): Promise<InstallAnswer> => {
    const { home, start, startAway = spawnAwayProgram, fetch } = setUp!;
    let ran = false;
    let pathLeft = {};
    const end = await installOnWindows({
      ...{ agent, home, start, stop, stopped, startTalk: startAway, get: fetch },
      ...{ install: onWindows[agent]!, windows: places!, limitMs: INSTALL_LIMIT_MS },
      after: (ms, fn) => clock.after(ms, fn),
      now: () => clock.now(),
      closing: closing.signal,
      step: (step, size) => atStep(agent, step, size),
      pathLeft: () => void (pathLeft = { pathLeft: true }),
      isThere: async (over) => {
        // Never the answer of a look already under way: the program can have come since it began.
        await looks.get(lookKey(defaultTarget(agent)));
        if (over.aborted) return undefined;
        const seen = await look(defaultTarget(agent));
        return seen.finished ? seen.state !== "not-found" : undefined;
      },
      began: () => {
        ran = true;
        installersRunning.add(agent);
        began();
        changed();
      },
      ended: () => {
        installersRunning.delete(agent);
        atStep(agent, "check");
        changed();
      },
      endedLate: () => {
        if (!closed) void lookAfterInstaller(agent, false).then(changed);
      },
    });
    if (closed) return failed("cannot-start");
    if (end === "already") return { result: "already" };
    if (end !== "ran" && !(ran && ["installer-failed", "too-long", "timed-out"].includes(end)))
      return failed(end);
    let after = await Promise.race([lookAfterInstaller(agent, end === "ran"), shut]);
    if (end !== "ran") return { ...failed(end), ...pathLeft };
    if (after !== "closed" && after.state === "not-found")
      after = await Promise.race([lookOnceMore(agent), shut]);
    if (closed || after === "closed") return failed("cannot-start");
    return {
      ...(after.state === "not-found" ? failed("still-not-found") : { result: "installed" }),
      ...pathLeft,
    };
  };

  /**
   * The install of `agent`, as the desktop app's Set up does it: the lock usable; a look that
   * finds no program (one installed by hand since clears the start records and answers `already`);
   * no installer of this engine's own still running, whatever its record's age; on Linux, the lock
   * tried and free, by the start this install will have;
   * no start on record, or only of an install that did not finish and a `person` who asked, never
   * a bot;
   * the installer fetched and written whole to a new folder of its own; then, with no wait
   * after it, a fresh look that finds no program, the lock still usable, and the start
   * (`runInstaller`). `stopped` is asked with no wait before the start: true, nothing starts and
   * the answer is `cannot-start`. `began` is called once the installer has started.
   */
  const install = async (
    agent: BotAgent,
    person: boolean,
    stopped: () => boolean,
    began: () => void,
  ): Promise<InstallAnswer> => {
    const start = startOf(agent);
    if (!start?.usable()) return failed("cannot-start");
    await takenUp;
    const first = await look(defaultTarget(agent));
    if (!first.finished) return failed("cannot-start");
    // A program that is there is never installed again.
    if (first.state !== "not-found") return { result: "already" };
    const clear = await clearToStart(start, person);
    if ("result" in clear) return clear;
    atStep(agent, "fetch");
    const script = await fetchScript(start);
    if (typeof script !== "string") return script;
    const clean = (): void => quietly(() => removeAttempt(script));
    const fresh = await look(defaultTarget(agent));
    if (!fresh.finished || fresh.state !== "not-found") {
      clean();
      return fresh.finished ? { result: "already" } : failed("cannot-start");
    }
    if (closed || stopped() || !start.usable()) {
      clean();
      return failed("cannot-start");
    }
    const launch = (scoped: boolean) => scriptLaunch(start, script, scoped);
    let after = await runInstaller(start, clear, launch, clean, began, script);
    if ("result" in after) return after;
    if (after.state === "not-found") {
      after = await lookOnceMore(agent);
      if (closed) return failed("cannot-start");
    }
    return after.state === "not-found" ? failed("still-not-found") : { result: "installed" };
  };

  /**
   * The update of `agent`'s program, too old for a bot here, to a version every bot runs on: in
   * place, the way its copy came (`copyOf`), and never beside it. It has an install's lock,
   * start record and time limit. The look first says what the copy is and that it is too old. While
   * a bot is at work on the program here, the update waits, and then looks again. The copy is read
   * again right before the start: one changed meanwhile is left alone. A bot that starts from then
   * on waits for its end (`updated`). Only the look after says it is `installed`, whatever the
   * installer said.
   */
  const update = async (agent: BotAgent): Promise<InstallAnswer> => {
    const start = startOf(agent);
    if (!start?.usable()) return failed("cannot-start");
    await takenUp;
    for (;;) {
      const tried = await updateOnce(start);
      if (tried !== "at-work") return tried;
      await botsFinish(agent);
      if (closed) return failed("cannot-start");
    }
  };

  /** One try at that update: `at-work` when it started nothing, as a bot is at work. */
  const updateOnce = async (start: Start): Promise<InstallAnswer | "at-work"> => {
    const { agent } = start;
    const first = await look(defaultTarget(agent));
    // One that an earlier update left broken can't be looked at: what it was before still holds.
    const again = !first.finished && broken.has(agent) && first.copy !== undefined;
    if ((!first.finished && !again) || first.noVersion === true) return failed("cannot-start");
    if (first.state === "not-found") return failed("still-not-found");
    // One not tried yet is past the version an update goes to.
    if (first.untried !== undefined) return failed("not-supported");
    if (first.needs === undefined) return { result: "already" };
    const copy = again ? await copyOf(agent, first.copy!.version, copyHost()) : first.copy;
    if (copy?.by === undefined) return failed("not-supported");
    const { by } = copy;
    if (record.agentAtWork(agent)) return "at-work";
    const clear = await clearToStart(start, true);
    if ("result" in clear) return clear;
    const tooFar = by === "script" ? await goesTooFar(agent) : undefined;
    if (tooFar !== undefined) return tooFar;
    const script = by === "script" ? await fetchScript(start) : undefined;
    if (typeof script === "object") return script;
    const clean = (): void => {
      if (script !== undefined) quietly(() => removeAttempt(script));
    };
    const { home, lang = DEFAULT_LANG } = setUp!;
    const now = await copyOf(agent, copy.version, copyHost());
    if (closed || now?.mark !== copy.mark || !start.usable()) {
      clean();
      // So that the row says how the copy now there is updated.
      if (!closed) await look(defaultTarget(agent));
      return failed("cannot-start");
    }
    // With no wait from here to the start: a bot that starts after this finds the update running.
    if (record.agentAtWork(agent)) {
      clean();
      return "at-work";
    }
    const launch = (scoped: boolean): ProgramLaunch =>
      by === "script"
        ? scriptLaunch(start, script!, scoped)
        : "npm" in by
          ? npmLaunch(start.lock, start.lockFile, by, home, lang, scoped)
          : ownLaunch(start.lock, start.lockFile, by, home, lang, scoped);
    const { promise: over, resolve: end } = Promise.withResolvers<void>();
    try {
      const began = (): void => {
        updates.set(agent, over);
        updatesRun.set(agent, (updatesRun.get(agent) ?? 0) + 1);
      };
      let after = await runInstaller(start, clear, launch, clean, began);
      const ended = !("result" in after) || after.reason === "installer-failed";
      const unread = () => ended && !closed && defaults.get(agent)?.finished === false;
      // A program's first start can take longer than a look waits for it: once more then.
      if (unread() || (!("result" in after) && after.noVersion === true)) {
        const seen = await look(defaultTarget(agent));
        if (!("result" in after)) after = seen;
      }
      if (unread()) broken.add(agent);
      if ("result" in after) return after;
      const known = after.finished && after.state !== "not-found" && after.noVersion !== true;
      return known && after.needs === undefined && after.untried === undefined
        ? { result: "installed" }
        : failed("installer-failed");
    } finally {
      updates.delete(agent);
      end();
      changed();
    }
  };

  /** Until no bot is at work on `agent`'s program here, or the engine closes. The row says it waits. */
  const botsFinish = async (agent: BotAgent): Promise<void> => {
    const { promise: finished, resolve } = Promise.withResolvers<void>();
    let asked = false;
    const unwatch = record.subscribe(() => {
      if (asked) return;
      asked = true;
      // Never from inside the commit that ended a run.
      queueMicrotask(() => {
        asked = false;
        if (!closed && !record.agentAtWork(agent)) resolve();
      });
    });
    waiting.add(agent);
    changed();
    try {
      if (record.agentAtWork(agent)) await Promise.race([finished, shut]);
    } finally {
      unwatch();
      waiting.delete(agent);
      changed();
    }
  };

  /** One install or update of an agent at a time: a second call gets the first one's answer. */
  const installNow = async (
    agent: unknown,
    bots?: { signal: AbortSignal; began: () => void },
    updating = false,
  ): Promise<{ value: InstallAnswer } | { refused: string }> => {
    if (closed) return CLOSING;
    if (setUp === undefined) return notAvailable;
    if (!isAgent(agent) || !kinds.includes(agent)) return { refused: agentRefusal(agent) };
    // An update takes one of `INSTALL_LOCKS`, so none runs on Windows yet.
    if (!(updating ? canInstallHere && UPDATES[agent] !== undefined : installsHere(agent))) {
      return { value: { result: "failed", reason: "not-supported" } };
    }
    // Before anything is fetched: the installer's PATH is made of this home.
    const homeRefused = windows === undefined ? installHomeRefused(setUp.home) : undefined;
    if (homeRefused !== undefined) return { refused: homeRefused };
    const known = installs.get(agent);
    if (known !== undefined && bots === undefined) known.wanted = true;
    let answering = known?.answer;
    if (answering === undefined) {
      const wanted = bots === undefined;
      const stopped = () => bots?.signal.aborted === true && installs.get(agent)?.wanted !== true;
      const began = () => bots?.began();
      answering = updating
        ? update(agent)
        : withSteps(agent, () =>
            windows === undefined
              ? install(agent, wanted, stopped, began)
              : installThere(agent, bots?.signal, stopped, began),
          );
      if (windows !== undefined) {
        const over = answering.then(
          () => {},
          () => {},
        );
        installing.add(over);
        void over.then(() => installing.delete(over));
      }
      installs.set(agent, { answer: answering, wanted });
      void answering.finally(() => installs.delete(agent));
    }
    const answer = await answering;
    return closed ? CLOSING : { value: answer };
  };

  /**
   * Ends the sign-in: its timers, then its program by its own handle; looks once more unless a look
   * ended it. Its end is kept only when a program was started. `outcome` tells whoever waits for it
   * more than the row's `end` can say.
   */
  const endSignIn = (
    target: Target,
    signIn: SignIn,
    end: SignInEnd,
    looked: boolean,
    outcome: SignInOutcome = OUTCOME_OF[end],
  ): void => {
    if (signIn.over) return;
    signIn.over = true;
    signIn.tell(outcome);
    signIn.stop();
    for (const cancel of signIn.cancel) cancel();
    signIn.cancel = [];
    if (signIns.get(target.id) === signIn) signIns.delete(target.id);
    // How a sign-in of a folder since replaced ended is not said of the one now there.
    if (signIn.child !== undefined && !stale(target)) {
      lastSignIns.set(target.id, { end, identity: target.identity ?? null, id: signIn.id });
    }
    changed();
    leave(target, signIn);
    void signIn.child?.end().then(() => {
      // Never a look of a folder other than the one it signed in.
      if (!looked && !closed && !replaced(target)) void look(target);
    });
  };

  /**
   * How a sign-in whose program ended, or whose login completed, ended when the look after says it
   * is not signed in: one that took a code, `code-refused`; any other away one, `failed` or, when
   * the program said its code ran out, `expired`.
   */
  const unready = (signIn: SignIn, how: unknown): SignInEnd => {
    if (signIn.code?.sent) return "code-refused";
    if (signIn.away === undefined) return "not-finished";
    return how === "expired" ? "expired" : "failed";
  };

  /** Looks every few seconds until signed in, the program ends, it is stopped or its time is up. */
  const waitForSignIn = (
    target: Target,
    signIn: SignIn,
    child: NonNullable<SignIn["child"]>,
  ): void => {
    signIn.cancel.push(
      signIn.away === undefined
        ? clock.after(SIGN_IN_DEADLINE_MS, () =>
            endSignIn(target, signIn, "not-finished", false, "timed-out"),
          )
        : clock.after(AWAY_SIGN_IN_LIMIT_MS, () => endSignIn(target, signIn, "expired", false)),
    );
    if (signIn.away === undefined) {
      let ended = false;
      signIn.cancel.push(
        clock.after(SIGN_IN_SLOW_MS, () => {
          if (ended) return;
          signIn.slow = true;
          changed();
        }),
      );
      // Its page is no way in from here, whatever the look after it says.
      void child.exited.then(() => {
        ended = true;
        if (signIn.over || !signIn.slow) return;
        delete signIn.slow;
        changed();
      });
    }
    const next = (): void => {
      if (signIn.over) return;
      signIn.cancel.push(
        clock.after(SIGN_IN_LOOK_MS, () => {
          if (stale(target)) return dropStale(target, signIn);
          void look(target).then((looked) => {
            if (signIn.over) return;
            if (looked.finished && looked.state === "ready")
              return endSignIn(target, signIn, "finished", true);
            next();
          });
        }),
      );
    };
    next();
    // Once more after its program has ended (the device way: its login completed), then no more. One
    // that says it completed is given a little longer: only a look says that it is signed in.
    void child.exited.then(async (how) => {
      if (signIn.over) return;
      // Its folder replaced: retired, with no look of the one now there.
      if (stale(target)) return dropStale(target, signIn);
      const signedIn = (looked: LookResult) => looked.finished && looked.state === "ready";
      if (how === "completed" || (how as Partial<SetUpEnd> | undefined)?.code === 0)
        refusals.delete(target.id);
      // One under way began before that, so it may have missed what was saved: only its yes counts.
      const early = looks.has(lookKey(target));
      let ready = signedIn(await look(target));
      if (early && !ready && !signIn.over) ready = signedIn(await look(target));
      if (signIn.over) return;
      if (!ready && how === "completed") {
        signIn.cancel.push(
          clock.after(SIGN_IN_DONE_WAIT_MS, () => endSignIn(target, signIn, "failed", false)),
        );
        return;
      }
      endSignIn(target, signIn, ready ? "finished" : unready(signIn, how), true);
    });
  };

  /**
   * The check right before a sign-in's start: the program is the one a session of the agent starts
   * (the first on the agents' PATH), the arguments exactly its sign-in's, the folder the engine's
   * home, and the environment exactly a session's (the agents' own, with a named subscription's
   * home variable, and on Windows what Codex's own launcher would set). It throws before anything
   * starts. `signal` ends its look for the program.
   */
  const checkSignIn = async (
    target: Target,
    launch: ProgramLaunch,
    away: boolean,
    signal: AbortSignal,
  ): Promise<void> => {
    const sign = SIGN_INS[target.agent];
    // A home for a kind with no home of its own is never started.
    if (target.home !== undefined && sign.homeVariable === null)
      throw new Error("refusing a sign-in the engine doesn't start");
    const session =
      target.home === undefined || sign.homeVariable === null
        ? { ...env }
        : { ...env, [sign.homeVariable]: target.home };
    const found =
      windows === undefined
        ? undefined
        : await windowsSignInProgram(target.agent, session, windows, signal);
    const program = windows === undefined ? await programOnPath(sign.program, env) : found?.path;
    // Away, its arguments are its away sign-in's, and nothing opens a browser here.
    const expected = away ? { ...session, BROWSER: SIGN_IN_BROWSER } : (found?.env ?? session);
    const args = away ? sign.away : sign.args;
    if (
      program === undefined ||
      args === undefined ||
      (windows === undefined
        ? launch.command !== program
        : !(await sameWindowsProgram(launch.command, program, windows))) ||
      !sameList(launch.args, args) ||
      launch.cwd !== cwd ||
      launch.windowsVerbatimArguments !== undefined ||
      !sameEnv(launch.env, expected)
    )
      throw new Error("refusing a sign-in the engine doesn't start");
  };

  /** A sign-in not started, since the look for its program didn't end in time: it says so. */
  const tooLate = (
    { agent }: Target,
    release: (outcome: { line: string }) => void,
  ): SignInAnswer => {
    const line = `Couldn't check ${AGENT_NAMES[agent]} in time. Try again.`;
    release({ line });
    return { result: "failed", reason: "could-not-start", line };
  };
  /**
   * What `find` gives, or `late` after `SIGN_IN_FIND_MS`, or at once when `going` is stopped: a
   * PATH folder on a share that is gone may never answer. `find` is told to stop looking then.
   */
  const foundInTime = async <T>(
    going: SignIn,
    find: (signal: AbortSignal) => Promise<T>,
  ): Promise<T | "late"> => {
    const cut = new AbortController();
    const late = new Promise<"late">((resolve) =>
      cut.signal.addEventListener("abort", () => resolve("late"), { once: true }),
    );
    const stop = (): void => cut.abort();
    const cancel = clock.after(SIGN_IN_FIND_MS, stop);
    going.cancel.push(stop);
    try {
      return await Promise.race([find(cut.signal), late]);
    } finally {
      cancel();
      going.cancel = going.cancel.filter((each) => each !== stop);
    }
  };

  /**
   * A sign-in of `target`; with `starter`, an away one, which belongs to that device session or
   * the owner from the start. `byPage`: none is started where the page would sign the person in
   * and leave this engine out, as the look says; Settings offers the way with a code there.
   */
  const signIn = async (
    target: Target,
    starter?: Pick<Away, "by" | "attempt">,
    byPage = false,
    account?: SignInAccount,
    id: string = randomUUID(),
  ): Promise<SignInAnswer> => {
    // One of a folder replaced since is retired first: it holds nothing of the folder now there.
    const held = signIns.get(target.id);
    if (held !== undefined && stale(held.target)) dropStale(held.target, held);
    if (signIns.has(target.id)) return { result: "failed", reason: "signing-in" };
    // One page of an agent at a time, whichever subscription it is for: with two open, a person can
    // sign the wrong account in to one.
    for (const other of [...signIns.values()]) {
      if (other.target.agent !== target.agent) continue;
      if (stale(other.target)) {
        dropStale(other.target, other);
        continue;
      }
      return {
        result: "failed",
        reason: "signing-in",
        line: heldLine(other.target),
        subscription: other.target.id,
      };
    }
    // Held from now, before any wait: a second call finds it. It shows once its program starts.
    const { promise: ended, resolve: tell } = Promise.withResolvers<
      SignInOutcome | { line: string }
    >();
    const going: SignIn = {
      id,
      target,
      child: undefined,
      over: false,
      cancel: [],
      stop: () => {},
      ended,
      tell,
    };
    if (starter !== undefined) {
      const way = agents.get(target.agent)?.deviceSignIn === undefined ? "paste" : "device";
      going.away = { way, ...starter };
    }
    const stopped = new Promise<"stopped">((resolve) => (going.stop = () => resolve("stopped")));
    signIns.set(target.id, going);
    const release = (outcome: SignInOutcome | { line: string } = "could-not-start"): void => {
      going.over = true;
      tell(outcome);
      if (signIns.get(target.id) === going) signIns.delete(target.id);
    };
    // The program of the one before may still be exiting: this one waits for that, never for long.
    const before = leaving.get(target.id);
    if (before !== undefined) {
      const left = await inTime(Promise.race([before.clear, stopped]));
      if (going.over || closed) return { result: "failed", reason: "could-not-start" };
      if (!left) {
        release({ line: heldLine(target) });
        return { result: "failed", reason: "signing-in" };
      }
      // Its folder replaced while it waited: nothing is looked at or started on the one now there.
      if (stale(target)) {
        release();
        return { result: "failed", reason: "could-not-start" };
      }
    }
    // Started only when a look just before, that finished, says the program is there and not
    // signed in, or there with nothing said of its sign-in.
    const looked = await Promise.race([look(target), stopped]);
    if (looked === "stopped" || going.over || closed)
      return { result: "failed", reason: "could-not-start" };
    const startable = looked.state === "not-signed-in" || looked.state === "unknown";
    if (!looked.finished && looked.checkFailed === "timed-out") return tooLate(target, release);
    if (!looked.finished || !startable) {
      const there = looked.state === "ready" ? "already" : "not-found";
      release(looked.finished ? there : "could-not-start");
      if (!looked.finished) return { result: "failed", reason: "could-not-start" };
      return looked.state === "ready"
        ? { result: "already" }
        : { result: "failed", reason: "not-found" };
    }
    if (byPage && looked.signedOutBecause === "unreachable") {
      release("needs-code");
      return { result: "failed", reason: "could-not-start" };
    }
    // On Windows, where a session would start a program a sign-in may not, it is not offered.
    if (windows !== undefined && startsHere.get(target.agent) === undefined) {
      release("not-supported");
      return { result: "failed", reason: "not-supported" };
    }
    // Checked again once the look is in: nothing is started on a folder other than the one asked.
    if (stale(target)) {
      release();
      return { result: "failed", reason: "could-not-start" };
    }
    const adapter = agents.get(target.agent)!;
    const input = { env, cwd, signal: closing.signal };
    const given = target.home === undefined ? input : { ...input, home: target.home };
    // Said before a page is opened or a code handed over that could only end in nothing.
    const lacks = (await adapter.lacksKeyStore?.(given).catch(() => false)) === true;
    if (going.over || closed) return { result: "failed", reason: "could-not-start" };
    if (lacks) {
      release();
      return { result: "failed", reason: "no-key-store" };
    }
    if (going.away?.way === "device") {
      const chosen = account === undefined ? given : { ...given, account };
      return deviceSignIn(target, going, adapter, chosen, release);
    }
    const away = going.away !== undefined;
    const launch = await foundInTime(
      going,
      async (signal) =>
        await adapter
          .signInLaunch?.({ ...given, signal, ...(away && { away }) })
          .catch(() => undefined),
    );
    if (going.over || closed) return { result: "failed", reason: "could-not-start" };
    if (launch === "late") return tooLate(target, release);
    // Never started on a folder other than the one checked.
    if (stale(target)) {
      release();
      return { result: "failed", reason: "could-not-start" };
    }
    if (launch === undefined) {
      release("not-found");
      return { result: "failed", reason: "not-found" };
    }
    if (away) return pasteSignIn(target, going, launch, release);
    const link = isKnown(target.agent) ? SIGN_IN_LINKS[target.agent] : undefined;
    let child: SetUpChild;
    try {
      const checked = await foundInTime(going, (signal) =>
        checkSignIn(target, launch, false, signal),
      );
      if (going.over || closed) return { result: "failed", reason: "could-not-start" };
      if (checked === "late") return tooLate(target, release);
      // Checked again after the wait: never started on a folder other than the one checked.
      if (stale(target)) {
        release();
        return { result: "failed", reason: "could-not-start" };
      }
      child = setUp!.start(launch, link && { pick: link.pick, input: link.takesCode });
    } catch {
      release();
      return { result: "failed", reason: "could-not-start" };
    }
    // Shown only once the system has started it: a Stop or the close meanwhile ends it.
    if (child.started !== undefined) {
      const endEarly = (): void => void child.end();
      going.cancel.push(endEarly);
      const started = await child.started;
      going.cancel = going.cancel.filter((each) => each !== endEarly);
      if (going.over || closed) return { result: "failed", reason: "could-not-start" };
      if (!started) {
        release();
        return { result: "failed", reason: "could-not-start" };
      }
    }
    going.child = child;
    changed();
    waitForSignIn(target, going, child);
    const url = await inSignIn(going, SIGN_IN_LINK_WAIT_MS, child.address);
    if (url === undefined) return { result: "started", id: going.id };
    if (link?.takesCode && child.write !== undefined)
      going.code = { by: null, write: (text) => child.write!(text), sent: false };
    return {
      result: "started",
      id: going.id,
      link: url,
      ...(going.code !== undefined && { takesCode: true }),
    };
  };

  /** What `given` settles with within `ms`, while `going` isn't over; else undefined. */
  const inSignIn = async (
    going: SignIn,
    ms: number,
    given: Promise<string | undefined> | undefined,
  ): Promise<string | undefined> => {
    if (given === undefined || going.over) return undefined;
    let cancel = (): void => {};
    const late = new Promise<undefined>((resolve) => {
      cancel = clock.after(ms, () => resolve(undefined));
    });
    const over = new Promise<undefined>((resolve) => going.cancel.push(() => resolve(undefined)));
    const found = await Promise.race([given, late, over]);
    cancel();
    return going.over || closed ? undefined : found;
  };

  /**
   * Claude Code's away sign-in: its program started with its output read, then its address, the
   * first line that is one, within `SIGN_IN_ADDRESS_WAIT_MS`. The address goes only in the answer.
   */
  const pasteSignIn = async (
    target: Target,
    going: SignIn,
    launch: ProgramLaunch,
    release: (outcome?: SignInOutcome | { line: string }) => void,
  ): Promise<SignInAnswer> => {
    let child: AwayChild;
    try {
      const checked = await foundInTime(going, (signal) =>
        checkSignIn(target, launch, true, signal),
      );
      if (going.over || closed) return { result: "failed", reason: "could-not-start" };
      if (checked === "late") return tooLate(target, release);
      if (stale(target)) {
        release();
        return { result: "failed", reason: "could-not-start" };
      }
      child = (setUp!.startAway ?? spawnAwayProgram)(launch, claudeSignInAddress);
    } catch {
      release();
      return { result: "failed", reason: "could-not-start" };
    }
    going.child = child;
    const expiresAt = clock.now() + AWAY_SIGN_IN_LIMIT_MS;
    changed();
    waitForSignIn(target, going, child);
    const url = await inSignIn(going, SIGN_IN_ADDRESS_WAIT_MS, child.address);
    if (going.over || closed) return { result: "failed", reason: "could-not-start" };
    if (stale(target)) {
      dropStale(target, going);
      return { result: "failed", reason: "could-not-start" };
    }
    if (url === undefined) {
      endSignIn(target, going, "failed", false);
      return { result: "failed", reason: "no-address" };
    }
    going.code = { by: going.away!.by, write: (text) => child.write(text), sent: false };
    return { result: "started", id: going.id, way: "paste", url, expiresAt };
  };

  /**
   * An away sign-in the device way, as Codex's, Kiro's and GitHub Copilot's are: its page and
   * short code go only in the answer.
   */
  const deviceSignIn = async (
    target: Target,
    going: SignIn,
    adapter: AgentAdapter,
    input: DeviceSignInInput,
    release: (outcome?: SignInOutcome | { line: string }) => void,
  ): Promise<SignInAnswer> => {
    // A stop, or the engine closing, while it is still starting ends its program at once.
    const starting = new AbortController();
    going.cancel.push(() => starting.abort());
    const answer = await adapter.deviceSignIn!({ ...input, signal: starting.signal }).catch(
      () => ({ failed: "could-not-start" }) as const,
    );
    if ("failed" in answer) {
      const { failed } = answer;
      const over = going.over || closed;
      if (!over && failed === "find-late") return tooLate(target, release);
      release();
      const reason = over || failed === "find-late" ? "could-not-start" : failed;
      return { result: "failed", reason };
    }
    const device = answer.started;
    if (going.over || closed) {
      void device.stop();
      return { result: "failed", reason: "could-not-start" };
    }
    if (stale(target)) {
      void device.stop();
      dropStale(target, going);
      return { result: "failed", reason: "could-not-start" };
    }
    going.child = { exited: device.ended, end: () => device.stop(), gone: device.exited };
    const expiresAt = clock.now() + AWAY_SIGN_IN_LIMIT_MS;
    changed();
    waitForSignIn(target, going, going.child);
    const { url, code } = device;
    return { result: "started", id: going.id, way: "device", url, code, expiresAt };
  };

  /** By name, as every app that may read gets it: what else a look holds is the engine's alone. */
  const subscriptionLook = (target: Target, looked: Looked): SubscriptionLook => ({
    subscription: target.id,
    agent: target.agent,
    state: shownState(target.id, looked.state, looked.noPlanNamed),
    ...(looked.plan !== undefined && { plan: looked.plan }),
    ...(looked.signedOutBecause && { signedOutBecause: looked.signedOutBecause }),
    ...(looked.launcherRefused && { launcherRefused: true }),
    ...(looked.sameCopy && { sameCopy: true }),
    ...(looked.checkFailed && { checkFailed: looked.checkFailed }),
    ...storedModels(target.id, target.agent),
    signingIn: activeOf(target.id)?.child !== undefined,
    lastSignIn: lastOf(target.id),
  });

  /**
   * What was last seen of `target`, when that was less than `LOOK_AGAIN_MS` ago; never after a
   * look that did not finish, so the next `agents.look` looks again.
   */
  const recent = (target: Target): Looked | undefined => {
    const seen = target.home === undefined ? defaults.get(target.agent) : namedSeen(target.id);
    if (seen === undefined || clock.now() - seen.lookedAt >= LOOK_AGAIN_MS) return undefined;
    if ("finished" in seen && !seen.finished) return undefined;
    return lastSeen(target);
  };

  /** What was last seen of `target`, however long ago. */
  const lastSeen = (target: Target): Looked | undefined => {
    const seen = target.home === undefined ? defaults.get(target.agent) : namedSeen(target.id);
    if (seen === undefined) return undefined;
    return {
      state: seen.state,
      ...(seen.noPlanNamed && { noPlanNamed: true }),
      ...(seen.plan === undefined ? {} : { plan: seen.plan }),
      ...(seen.signedOutBecause === undefined ? {} : { signedOutBecause: seen.signedOutBecause }),
    };
  };

  /** The kinds a look may be at now: a program being updated can be half of each version. */
  const whole = (): BotAgent[] => kinds.filter((agent) => !updates.has(agent));

  const notAvailable = { refused: "This engine does not set agents up." };

  /** A sign-in on this computer: the agent's own page, opened by its own program (`agent.sign-in`). */
  const signInHere = async (
    payload: Record<string, unknown>,
    byPage = false,
  ): Promise<{ value: SignInAnswer } | { refused: string }> => {
    if (closed) return CLOSING;
    if (setUp === undefined) return notAvailable;
    if (payload.away !== undefined) return AWAY_ELSEWHERE;
    const target = signInTarget(payload);
    if (typeof target === "string") return { refused: target };
    // One the person runs in a terminal of their own, or that goes by a code, is never started here.
    if (signedInBy(target.agent) !== "engine")
      return { value: { result: "failed", reason: "not-supported" } };
    if (agents.get(target.agent)?.signInLaunch === undefined) return notAvailable;
    if (!canSignInHere) return { value: { result: "failed", reason: "not-supported" } };
    // The page's own name for it is its mark, so its Cancel can name it before this answers.
    const { attempt } = payload;
    if (
      attempt !== undefined &&
      (!isAttempt(attempt) ||
        [...signIns.values(), ...lastSignIns.values()].some(({ id }) => id === attempt))
    )
      return { refused: "Name a new sign-in attempt." };
    const answer = await signIn(target, undefined, byPage, undefined, attempt);
    return closed ? CLOSING : { value: answer };
  };

  const signInUntilEnded: AgentWork["signInUntilEnded"] = async (id, signal) => {
    const cut = new Promise<"stopped">((resolve) => {
      if (signal.aborted) resolve("stopped");
      else signal.addEventListener("abort", () => resolve("stopped"), { once: true });
    });
    if (closed || signal.aborted) return "stopped";
    const going = activeOf(id);
    if (going !== undefined) return Promise.race([going.ended, cut]);
    const answering = signInHere({ subscription: id }, true);
    // `signIn` holds its place before its first wait, so this is the one just asked for.
    const mine = signIns.get(id);
    if (mine === undefined) {
      const answer = await answering;
      // Refused (its folder moved or changed, the subscription gone): the refusal's own sentence.
      if ("refused" in answer) return { line: answer.refused };
      const line = answer.value.result === "failed" ? answer.value.line : undefined;
      return line === undefined ? "not-supported" : { line };
    }
    void cut.then(() => endSignIn(mine.target, mine, "not-finished", false, "stopped"));
    return Promise.race([mine.ended, answering.then(() => mine.ended)]);
  };

  const lookAt = async (id: string): Promise<void> => {
    const target = targetOf(id);
    if (!closed && typeof target !== "string" && !updates.has(target.agent)) await look(target);
  };

  return {
    list,
    signInOf,
    asksToInstall: windows !== undefined,
    isInstalling: (agent) => installs.has(agent) || following.has(agent),
    installUnlessStopped: (agent, signal, began) => installNow(agent, { signal, began }),
    async updated(agent, signal) {
      const running = updates.get(agent as BotAgent);
      if (running !== undefined && !signal.aborted) {
        const { promise: stopped, resolve } = Promise.withResolvers<void>();
        signal.addEventListener("abort", () => resolve(), { once: true });
        await Promise.race([running, stopped]);
      }
      return updatesRun.get(agent as BotAgent) ?? 0;
    },
    signInUntilEnded,
    foundSignedIn({ id, homeChanged, homeIdentity }) {
      const seen = named.get(id);
      return seen?.state === "ready" && !homeChanged && seen.identity === homeIdentity;
    },
    foundSignedOut: (id) => {
      const seen = named.get(id) ?? defaults.get(id as BotAgent);
      return seen?.state === "not-signed-in" || seen?.state === "not-found";
    },
    isSignedIn(id) {
      const found = record.view((state) => state.subscription(id));
      const state = found && signInOf(found)?.state;
      if (state === "unchecked") return state;
      // A named one's folder is still the one confirmed for it, not another sign-in in its place.
      const own =
        found?.home === null ||
        (found?.homeChanged === false && named.get(id)?.identity === found.homeIdentity);
      return (state === "ready" || state === "needs-plan") && own;
    },
    signsInByKeyHelper(id) {
      return (named.get(id) ?? defaults.get(id as BotAgent))?.byKeyHelper === true;
    },
    lookAt,
    async lookAtUnpaid(id) {
      const seen = named.get(id) ?? defaults.get(id as BotAgent);
      if (seen?.noPlanNamed) await lookAt(id);
    },
    ran(id, { startedAt, refused }) {
      const before = refusals.get(id);
      if (!refused) {
        refusals.delete(id);
        if (before?.again) void lookAt(id);
        return;
      }
      // One that didn't finish keeps the state of an earlier look, with its own time.
      const byDefault = defaults.get(id as BotAgent);
      const seen = named.get(id) ?? (byDefault?.finished ? byDefault : undefined);
      const again =
        before !== undefined &&
        (before.again ||
          (seen?.state === "ready" && seen.lookedAt > before.at && startedAt >= seen.lookedAt));
      refusals.set(id, { at: clock.now(), again });
      if (again) void lookAt(id);
    },
    foundOnlyFree: (agent) => {
      const seen = defaults.get(agent as BotAgent);
      return seen === undefined || seen.state === "unchecked" ? undefined : seen.onlyFree === true;
    },
    async endSignInOf(id) {
      const going = signIns.get(id);
      if (going !== undefined) endSignIn(going.target, going, "not-finished", true, "stopped");
      const left = leaving.get(id);
      return left === undefined || inTime(left.exited);
    },
    endSignInsBy(ids) {
      for (const going of signIns.values()) {
        const { target, away } = going;
        if (going.over || typeof away?.by !== "string" || !ids.includes(away.by)) continue;
        endSignIn(target, going, "not-finished", true);
        if (going.child === undefined) continue;
        void leaving.get(target.id)!.clear.then(() => {
          if (!closed && !replaced(target)) void look(target);
        });
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async lookAll() {
      if (closed) return;
      await Promise.all(whole().map((agent) => look(defaultTarget(agent))));
    },
    followed() {
      if (closed) return;
      const now = clock.now();
      for (const agent of whole()) {
        const seen = defaults.get(agent);
        if (seen !== undefined && now - seen.lookedAt < FOLLOW_LOOK_MS) continue;
        void look(defaultTarget(agent), true);
      }
    },
    callers: {
      async "agents.look"(payload, _signal, caller) {
        if (closed) return CLOSING;
        // A person's press looks afresh; a look the app asks for by itself may be answered with
        // one from a moment ago.
        const held = (target: Target) => (payload.fresh === true ? undefined : recent(target));
        // They may have signed in elsewhere since a run was refused, so its program is believed again.
        if (payload.fresh === true) {
          if (payload.subscription === undefined) refusals.clear();
          else refusals.delete(String(payload.subscription));
        }
        if (payload.subscription === undefined) {
          // A target looked at a moment ago is answered as it is, with nothing started.
          await Promise.all(
            whole()
              .filter((agent) => held(defaultTarget(agent)) === undefined)
              .map((agent) => look(defaultTarget(agent), true, true)),
          );
          if (closed) return CLOSING;
          // Each row as the shell shows it to the one who asks.
          return { value: { agents: list(caller?.signsInByCode === true) } };
        }
        const target = targetOf(payload.subscription);
        if (typeof target === "string") return { refused: target };
        // A program being updated isn't looked at, whoever asks: what was last seen of it stands.
        const kept = updates.has(target.agent)
          ? (lastSeen(target) ?? { state: "unchecked" as const })
          : held(target);
        if (kept !== undefined) return { value: subscriptionLook(target, kept) };
        const looked = await look(target, true, true);
        if (closed) return CLOSING;
        // A look of a folder replaced while it ran: nothing of either folder is said.
        if (looked === STALE_LOOK) {
          return {
            value: {
              subscription: target.id,
              agent: target.agent,
              ...STALE_ANSWER,
            },
          };
        }
        return { value: subscriptionLook(target, looked) };
      },
      // It answers at once: what the programs say comes with the shell.
      async "limits.read"() {
        if (closed) return CLOSING;
        void readAllLimits().catch(() => undefined);
        return { value: {} };
      },
      "agent.install": ({ agent }) => installNow(agent),
      "agent.update": ({ agent }) => installNow(agent, undefined, true),
      "agent.sign-in": (payload) => signInHere(payload),
      async "agent.sign-in.stop"(payload) {
        if (closed) return CLOSING;
        if (setUp === undefined) return notAvailable;
        const { attempt } = payload;
        if (attempt !== undefined) {
          // Named alone, so an older engine refuses it and never stops the sign-in after it.
          if (!isAttempt(attempt) || Object.keys(payload).length !== 1) return NOT_YOURS;
          // Found and ended with no wait between: one started since is another's, and goes on.
          const named = [...signIns.values()].find(({ id }) => id === attempt);
          const own = named && activeOf(named.target.id);
          if (own === undefined) return { value: { result: "none" } };
          endSignIn(own.target, own, "not-finished", false, "stopped");
          return { value: { result: "stopped" } };
        }
        const target = signInTarget(payload);
        if (typeof target === "string") return { refused: target };
        const going = activeOf(target.id);
        if (going === undefined) return { value: { result: "none" } };
        endSignIn(target, going, "not-finished", false, "stopped");
        return { value: { result: "stopped" } };
      },
      // A sign-in for a person at another computer: nothing opens here, and what the person needs
      // goes in this answer, to whoever asked, who alone may send its code.
      async "agent.sign-in.away"(payload, _signal, caller) {
        if (closed) return CLOSING;
        if (setUp === undefined) return notAvailable;
        if (caller?.removed?.()) return NOT_YOURS;
        const target = signInTarget(payload);
        if (typeof target === "string") return { refused: target };
        if (signedInBy(target.agent) === "person")
          return { value: { result: "failed", reason: "not-supported" } };
        const adapter = agents.get(target.agent);
        const pastes =
          adapter?.signInLaunch !== undefined && SIGN_INS[target.agent].away !== undefined;
        if (adapter?.deviceSignIn === undefined && !pastes) return notAvailable;
        if (!canSignInAway) return { value: { result: "failed", reason: "not-supported" } };
        const account = adapter?.signInAccounts?.find((each) => each === payload.account);
        if (adapter?.signInAccounts !== undefined && account === undefined)
          return {
            value: { result: "failed", reason: "account-needed", line: accountLine(target.agent) },
          };
        const by = starterOf(caller);
        const { attempt } = payload;
        if (
          attempt !== undefined &&
          (!isAttempt(attempt) ||
            dismissed.has(JSON.stringify([by, attempt])) ||
            attemptOf(by, attempt))
        )
          return { refused: "Name a new sign-in attempt." };
        const answer = await signIn(target, { by, attempt }, false, account);
        return closed ? CLOSING : { value: answer };
      },
      // Untraced and never kept: the code is in this frame and in one write to the program.
      async "agent.sign-in.code"(payload, _signal, caller) {
        if (closed) return CLOSING;
        if (setUp === undefined) return notAvailable;
        const target = signInTarget(payload);
        if (typeof target === "string") return { refused: target };
        const code = typeof payload.code === "string" ? payload.code.trim() : "";
        if (code === "" || code.length > SIGN_IN_CODE_MAX_CHARS || /[\s\p{Cc}]/u.test(code))
          return NOT_A_CODE;
        const going = activeOf(target.id);
        const waits = going?.code;
        if (waits === undefined || waits.sent || waits.by !== starterOf(caller))
          return NO_CODE_WAITED;
        // One on this computer is any owner's app's to send to, so its code names the sign-in whose
        // page showed it: a late one never reaches the sign-in after it.
        const { attempt } = payload;
        if (attempt === undefined ? going?.away === undefined : attempt !== going?.id)
          return NO_CODE_WAITED;
        if (!waits.write(`${code}\n`)) return NO_CODE_WAITED;
        waits.sent = true;
        return { value: { result: "sent" } };
      },
      async "agent.sign-in.away.stop"(payload, _signal, caller) {
        if (closed) return CLOSING;
        if (setUp === undefined) return notAvailable;
        const by = starterOf(caller);
        const { attempt } = payload;
        if (attempt !== undefined) {
          // An older engine must refuse this stop, never apply it to the next sign-in.
          if (!isAttempt(attempt) || Object.keys(payload).length !== 1) return NOT_YOURS;
          const key = JSON.stringify([by, attempt]);
          dismissed.delete(key);
          dismissed.add(key);
          if (dismissed.size > 64) dismissed.delete(dismissed.values().next().value!);
          const going = attemptOf(by, attempt);
          if (going === undefined) return { value: { result: "none" } };
          endSignIn(going.target, going, "not-finished", false, "stopped");
          return { value: { result: "stopped" } };
        }
        // By agent or subscription the owner may also stop a device's sign-in.
        const target = signInTarget(payload);
        if (typeof target === "string") return { refused: target };
        const going = activeOf(target.id);
        if (going === undefined) return { value: { result: "none" } };
        if (going.away === undefined || (by !== null && going.away.by !== by)) return NOT_YOURS;
        endSignIn(target, going, "not-finished", false, "stopped");
        return { value: { result: "stopped" } };
      },
    },
    async close() {
      // First and at once: every call from here is refused, and every wait of this module ends.
      closed = true;
      closing.abort();
      unwatchFolders();
      const ending: (Promise<unknown> | undefined)[] = [...signIns.values()].map((going) => {
        going.over = true;
        going.tell("stopped");
        going.stop();
        for (const cancel of going.cancel) cancel();
        going.cancel = [];
        return going.child?.end();
      });
      signIns.clear();
      // Only the tries of a lock and the waits for one: the installs themselves go on.
      for (const each of [...trying, ...following.values()]) ending.push(each.end());
      // On Windows an install ends with the engine.
      ending.push(...installing);
      await Promise.all(ending);
    },
  };
}
