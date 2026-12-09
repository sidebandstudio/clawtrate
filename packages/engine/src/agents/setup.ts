// Getting each agent's program ready on the engine's computer: a look at whether it is there and
// signed in, an install with its maker's own installer, and the start of its own sign-in. The
// engine never reads what an installer or a sign-in prints, and never sees a link, a code or a
// credential: a look's checks answer only found, signed in, a known plan's name and the models the
// program lists, which are kept in the record, one list a subscription, until a look replaces it.
import { randomUUID } from "node:crypto";
import { spawn as nodeSpawn } from "node:child_process";
import { dirname, join } from "node:path";
import {
  CLAUDE_HOME_VARIABLE,
  CLAUDE_SIGN_IN,
  CODEX_HOME_VARIABLE,
  CODEX_SIGN_IN,
  programOnPath,
  type AgentAdapter,
  type AgentLook,
  type ProgramLaunch,
} from "@clawtrate/agents";
import type { DirectCall } from "../server.ts";
import type { EngineRecord } from "../record.ts";
import { checkHome, homeChangedLine } from "../subscriptions/record.ts";
import type { TurnClock } from "../turns/runner.ts";
import { REPORT_ID_PREFIX } from "../worker.ts";
import {
  AGENTS,
  type AgentState,
  type BotAgent,
  type ShellAgent,
  type SignInEnd,
} from "../wire/frames.ts";
import {
  seenOf,
  shellModels,
  shownList,
  whyReadModels,
  type KeptModel,
  type KeptRead,
  type ReadFacts,
} from "./models.ts";
import {
  canRun,
  fetchInstaller,
  INSTALLERS,
  installCheck,
  installHomeRefused,
  installLaunch,
  installLockFile,
  LOCK_BUSY,
  LOCK_CANT_CREATE,
  LOCK_SYSTEM,
  lockUsable,
  NOT_NORMAL,
  prepareAttempt,
  removeAttempt,
  startRecord,
  type InstallerGet,
  type Reservation,
} from "./install.ts";
import { installLine, signInCommand } from "./installers.ts";

/** How long a look's checks have; a look cut short finds nothing and nothing acts on it. */
export const LOOK_DEADLINE_MS = 20_000;
/** How recent a look at an agent must be for a client that follows the shell to get it without another. */
export const FOLLOW_LOOK_MS = 60_000;
/** How recent a look must be for `agents.look` to answer it again without another. */
export const LOOK_AGAIN_MS = 5_000;
/**
 * How long the engine waits for an installer. Then it stops waiting and answers `timed-out`; the
 * installer, the lock and the start record are left as they are, as the desktop app's copy of this
 * install leaves them: neither ever ends an installer.
 */
export const INSTALL_LIMIT_MS = 15 * 60_000;
/**
 * How long a start on record counts as an install running elsewhere (`busy`); older, it is one
 * that did not finish (`unfinished`). The desktop app's ten minutes.
 */
export const INSTALL_HOLD_MS = 10 * 60_000;
/** How often a sign-in under way looks again, and for how long at most it is waited on. */
export const SIGN_IN_LOOK_MS = 5_000;
export const SIGN_IN_LIMIT_MS = 10 * 60_000;
/** How long a program asked to stop has before it is killed, and again before it is let go. */
export const STOP_GRACE_MS = 2_000;
/** When a sign-in is ended for its time: early enough that its program's end is over by the limit. */
export const SIGN_IN_DEADLINE_MS = SIGN_IN_LIMIT_MS - 2 * STOP_GRACE_MS;

/**
 * How a started program ended, as its own handle said: an exit code, or a signal; or, when it
 * never started, `started` false.
 */
export interface SetUpEnd {
  readonly code: number | null;
  readonly signal: string | null;
  readonly started: boolean;
}

/** An installer or a sign-in, started by the engine. Nothing of its output is here. */
export interface SetUpChild {
  /** Settles once its own exit is seen, or it never started. */
  readonly exited: Promise<SetUpEnd>;
  /** Ends it by its own handle, never a group: asked to stop, then killed after a grace. */
  end(): Promise<void>;
}

/** Starts an installer or a sign-in; tests give a stand-in. It may throw before anything starts. */
export type StartSetUpProgram = (launch: ProgramLaunch) => SetUpChild;

/** What lets an engine install an agent's program and start its sign-in. */
export interface AgentSetUp {
  readonly start: StartSetUpProgram;
  /** The person's home folder: an installer's `HOME`, and where the lock every copy shares is. */
  readonly home: string;
  /** An installer's `LANG`; `en_US.UTF-8` when not given. */
  readonly lang?: string;
  /** This computer's system; installs are offered on macOS only. */
  readonly platform?: NodeJS.Platform;
  /** Fetches an installer; tests give a stand-in. */
  readonly fetch?: InstallerGet;
  /** Whether a program is there and may be run (`lockf`, `bash`); tests give a stand-in. */
  readonly canRun?: (path: string) => boolean;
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
 * and all three streams ignored, so the engine holds no pipe or terminal to it and reads nothing
 * of it. It is ended only through its own handle.
 */
export const setUpStarter =
  (spawn: typeof nodeSpawn = nodeSpawn): StartSetUpProgram =>
  (launch) => {
    const child = spawn(launch.command, [...launch.args], {
      cwd: launch.cwd,
      env: { ...launch.env },
      stdio: ["ignore", "ignore", "ignore"],
      detached: false,
      shell: false,
      ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    });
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
    let ending: Promise<void> | undefined;
    return {
      exited,
      end: () =>
        (ending ??= (async () => {
          if (done) return;
          child.kill("SIGTERM");
          if (await within(exited, STOP_GRACE_MS)) return;
          child.kill("SIGKILL");
          await within(exited, STOP_GRACE_MS);
        })()),
    };
  };

export const spawnSetUpProgram: StartSetUpProgram = setUpStarter();

export type InstallAnswer =
  | { result: "already" | "installed" }
  | {
      result: "failed";
      /**
       * `busy`: an install of it started less than `INSTALL_HOLD_MS` ago elsewhere (another copy of
       * the app or another engine) or here in a way that can't be told; `unfinished`: one on record
       * that is older, which did not finish; `cannot-start`: nothing ran.
       */
      reason:
        | "timed-out"
        | "installer-failed"
        | "still-not-found"
        | "busy"
        | "unfinished"
        | "not-supported"
        | "download-failed"
        | "cannot-start";
    };

export type SignInAnswer =
  | { result: "started" | "already" }
  | {
      result: "failed";
      reason: "not-found" | "signing-in" | "could-not-start" | "not-supported";
    };

/** A subscription's look: its program's state, its own models as kept, and its sign-in's. */
export interface SubscriptionLook extends Pick<ShellAgent, "models" | "modelsListed" | "modelsAt"> {
  subscription: string;
  agent: BotAgent;
  state: Exclude<AgentState, "looking">;
  plan?: string;
  /** As on the agent's row. */
  signedOutBecause?: "unreachable";
  signingIn: boolean;
  lastSignIn: SignInEnd | null;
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
  /** Without it, nothing is installed and no sign-in is started. */
  setUp?: AgentSetUp;
}

export interface AgentWork {
  /** Each agent kind whose adapter can look, as last looked at. */
  list(): ShellAgent[];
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
   * has started is left to finish, and nothing of this engine watches or ends it.
   */
  close(): Promise<void>;
}

/** What is looked at: a subscription's program, on its home when it has one. */
interface Target {
  id: string;
  agent: BotAgent;
  home?: string;
}

interface Looked {
  state: Exclude<AgentState, "looking">;
  plan?: string;
  signedOutBecause?: "unreachable";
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
}

/** What the engine last saw of an agent's default subscription. */
interface Seen extends Looked {
  lookedAt: number;
  /** False when the last look did not finish: the state is an earlier one's, or `unchecked`. */
  finished: boolean;
  /** A start on record older than `INSTALL_HOLD_MS`, and no program found. */
  installUnfinished: boolean;
}

interface SignIn {
  /** Set once its program has started: only then does it show, and only then is its end kept. */
  child: SetUpChild | undefined;
  over: boolean;
  cancel: (() => void)[];
  /** Ends every wait of it at once. */
  stop: () => void;
}

const stateOf = (look: Exclude<AgentLook, { couldNotLook: true }>): Looked =>
  !look.found
    ? { state: "not-found" }
    : look.signedIn
      ? { state: "ready", ...(look.plan === undefined ? {} : { plan: look.plan }) }
      : {
          state: "not-signed-in",
          ...(look.signedOutBecause === undefined
            ? {}
            : { signedOutBecause: look.signedOutBecause }),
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

/** Each agent's own sign-in as a session's program is started for it. */
const SIGN_INS: Readonly<
  Record<BotAgent, { program: string; args: readonly string[]; homeVariable: string }>
> = {
  claude: { program: "claude", args: CLAUDE_SIGN_IN, homeVariable: CLAUDE_HOME_VARIABLE },
  codex: { program: "codex", args: CODEX_SIGN_IN, homeVariable: CODEX_HOME_VARIABLE },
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

export function createAgentWork(options: AgentWorkOptions): AgentWork {
  const { record, agents, env, cwd, clock, setUp } = options;
  const platform = setUp?.platform ?? process.platform;
  /** Installs are offered where the desktop app's install has been proven: macOS. */
  const canInstallHere = setUp !== undefined && platform === "darwin";
  /** A sign-in is started only where its command can be checked exactly: not on Windows. */
  const canSignInHere = setUp !== undefined && platform !== "win32";
  const kinds = AGENTS.filter((agent) => agents.get(agent)?.look !== undefined);
  const defaults = new Map<BotAgent, Seen>();
  /** Named subscriptions' last looks, for `agents.look`. */
  const named = new Map<string, Looked & { lookedAt: number }>();
  const looks = new Map<string, Promise<LookResult>>();
  /** Defaults with a look under way that a client asked for: they show `looking`. */
  const showing = new Set<BotAgent>();
  const installs = new Map<BotAgent, Promise<InstallAnswer>>();
  /** Installs whose installer has started: only they show `installing`. */
  const installersRunning = new Set<BotAgent>();
  const signIns = new Map<string, SignIn>();
  const lastSignIns = new Map<string, SignInEnd>();
  const listeners = new Set<() => void>();
  const closing = new AbortController();
  let closed = false;
  const shut = new Promise<"closed">((resolve) =>
    closing.signal.addEventListener("abort", () => resolve("closed"), { once: true }),
  );

  /** The start records of `agent`'s installs, beside the lock every copy shares; none without installs. */
  const startRecordOf = (agent: BotAgent) => {
    if (!canInstallHere) return undefined;
    const spec = INSTALLERS[agent];
    return startRecord(dirname(installLockFile(setUp!.home, spec)), spec.starts);
  };

  /**
   * What a start on record means, by the desktop app's rule: none; one younger than
   * `INSTALL_HOLD_MS`, an install running (`busy`); or one older, from a time to come or that can't
   * be read, an install that did not finish (`unfinished`).
   */
  const recordState = (agent: BotAgent): "none" | "busy" | "unfinished" => {
    const found = startRecordOf(agent)?.read() ?? null;
    if (found === null) return "none";
    if (found === "malformed") return "unfinished";
    const now = clock.now();
    return found.at <= now && now - found.at < INSTALL_HOLD_MS ? "busy" : "unfinished";
  };

  /**
   * The models a look last kept for a subscription, and when it first saw them; with `own`, as a
   * subscription's row has them, with no time while it has none.
   */
  const storedModels = (subscription: string, own = false) => {
    const state = record.view((view) => view.subscriptionState(subscription));
    return shownList(state?.models, state?.modelsAt, own);
  };

  const list = (): ShellAgent[] =>
    kinds.map((agent): ShellAgent => {
      const seen = defaults.get(agent);
      const line = installLine(agent, platform) ?? null;
      const canSignIn = agents.get(agent)?.signInLaunch !== undefined;
      const looking = seen === undefined || showing.has(agent);
      // Unchecked, the engine does not know enough to offer an install or a sign-in.
      const known = looking || seen.state !== "unchecked";
      return {
        agent,
        state: looking ? "looking" : seen.state,
        ...(looking || seen.plan === undefined ? {} : { plan: seen.plan }),
        ...(looking || seen.signedOutBecause === undefined
          ? {}
          : { signedOutBecause: seen.signedOutBecause }),
        ...storedModels(agent),
        lookedAt: seen?.lookedAt ?? null,
        canInstall: canInstallHere && known,
        canSignIn: canSignInHere && canSignIn && known,
        installCommand: line,
        signInCommand: canSignIn ? signInCommand(agent) : null,
        installing: installersRunning.has(agent),
        installUnfinished: seen?.installUnfinished ?? false,
        signingIn: signIns.get(agent)?.child !== undefined,
        lastSignIn: lastSignIns.get(agent) ?? null,
      };
    });

  /** What a person sees of the list: everything but `lookedAt`. */
  const shown = (): string => JSON.stringify(list().map(({ lookedAt: _, ...rest }) => rest));
  let lastShown = shown();

  /** Tells the listeners, only when what a person sees has changed. */
  const changed = (): void => {
    if (closed) return;
    const now = shown();
    if (now === lastShown) return;
    lastShown = now;
    for (const listener of [...listeners]) listener();
  };

  /** What was kept of the last read of a subscription's models. */
  const keptRead = (subscription: string): KeptRead | undefined => {
    const state = record.view((view) => view.subscriptionState(subscription));
    if (state === undefined) return undefined;
    return {
      listed: state.models !== null,
      seen: state.modelsSeen === null ? null : (JSON.parse(state.modelsSeen) as ReadFacts),
      readAt: state.modelsAt,
    };
  };

  /**
   * One look at `target` at a time: a look asked while one runs gets that one's answer. `asked`:
   * a client asked for it (a shell follow, `agents.look`), so its row shows `looking` meanwhile.
   * `again`: a person asked to look again (`agents.look`), so its models are read again too.
   */
  const look = (target: Target, asked = false, again = false): Promise<LookResult> => {
    const isDefault = target.home === undefined;
    if (asked && isDefault && !closed && !showing.has(target.agent)) {
      showing.add(target.agent);
      changed();
    }
    const running = looks.get(target.id);
    if (running !== undefined) return running;
    /** What a look that did not finish answers: the state the last finished one gave, if any. */
    const unfinished = (): LookResult => {
      const kept = isDefault ? defaults.get(target.agent) : named.get(target.id);
      if (kept === undefined) return { state: "unchecked", finished: false };
      return {
        state: kept.state,
        ...(kept.plan === undefined ? {} : { plan: kept.plan }),
        ...(kept.signedOutBecause === undefined ? {} : { signedOutBecause: kept.signedOutBecause }),
        finished: false,
      };
    };
    const looking = (async (): Promise<LookResult> => {
      const adapter = agents.get(target.agent);
      if (adapter?.look === undefined || closed) return unfinished();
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
      const readModels = (given: Parameters<typeof seenOf>[0]): boolean => {
        seenThen = seenOf(given);
        const now = clock.now();
        read = whyReadModels(kept, seenThen, { now, askedAgain: again }) !== undefined;
        return read;
      };
      try {
        const input = { env, cwd, signal: cut.signal, readModels };
        const seen = adapter
          .look(isDefault ? input : { ...input, home: target.home! })
          .catch(() => "failed" as const);
        const answer = await Promise.race([seen, cutShort]);
        // Cut short, by its deadline or the close, failed, or the program could not be looked at:
        // it says nothing of the sign-in.
        if (answer === "cut" || answer === "failed" || cut.signal.aborted) return unfinished();
        if ("couldNotLook" in answer) return unfinished();
        const looked = stateOf(answer);
        if (records !== undefined && looked.state !== "not-found")
          quietly(() => records.remove(before));
        const models = answer.found && answer.signedIn ? shellModels(answer.models) : null;
        const facts = seenThen ?? seenOf(answer.found ? answer : { signedIn: false });
        const chosen = seenThen !== undefined;
        return { ...looked, finished: true, models, read, facts, chosen };
      } finally {
        cancel();
        cut.abort();
        closing.signal.removeEventListener("abort", stop);
      }
    })();
    looks.set(target.id, looking);
    void looking.then(({ finished, models, read, facts, chosen, ...looked }) => {
      looks.delete(target.id);
      if (closed) return;
      const lookedAt = clock.now();
      // A finished look that read the models replaces the list kept, an empty answer included.
      if (finished && read === true)
        keepModels(target.id, models ?? null, facts ?? null, chosen === true);
      if (!isDefault) {
        if (finished) named.set(target.id, { ...looked, lookedAt });
        return;
      }
      showing.delete(target.agent);
      // A look that did not finish keeps the last finished one's state, and changes nothing else.
      const before = defaults.get(target.agent);
      const installUnfinished = finished
        ? looked.state === "not-found" && recordState(target.agent) === "unfinished"
        : (before?.installUnfinished ?? false);
      defaults.set(target.agent, { ...looked, lookedAt, installUnfinished, finished });
      changed();
    });
    return looking;
  };

  const keepModels = (
    subscriptionId: string,
    models: KeptModel[] | null,
    facts: ReadFacts | null,
    chosen: boolean,
  ): void => {
    try {
      record.commit({
        id: `${REPORT_ID_PREFIX}models:${subscriptionId}:${randomUUID()}`,
        kind: "subscription.models",
        payload: { subscriptionId, models, seen: facts, chosen },
        at: clock.now(),
      });
    } catch {
      // The record is closed: this process is ending.
    }
  };

  const defaultTarget = (agent: BotAgent): Target => ({ id: agent, agent });

  /** The subscription `id` names, ready to look at; a refusal when there is none to look at. */
  const targetOf = (id: unknown): Target | string => {
    if (typeof id !== "string") return "Name a subscription.";
    const subscription = record.view((state) => state.subscription(id));
    if (subscription === undefined || !kinds.includes(subscription.agent))
      return "That subscription does not exist.";
    if (subscription.home === null) return defaultTarget(subscription.agent);
    // The program never starts on a home that is no longer the folder that was added.
    const report = (payload: Record<string, unknown>) => {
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
    if (!checkHome(subscription, report)) return homeChangedLine(subscription.name);
    return { id, agent: subscription.agent, home: subscription.home };
  };

  /** The target of a sign-in's payload: `{ agent }` for its default, or `{ subscription }`. */
  const signInTarget = (payload: Record<string, unknown>): Target | string => {
    if (payload.subscription !== undefined) return targetOf(payload.subscription);
    if (!isAgent(payload.agent) || !kinds.includes(payload.agent)) return "Name an agent.";
    return defaultTarget(payload.agent);
  };

  /** Where each install's attempt folder is made: the engine's own. */
  const installRoot = join(cwd, "installs");

  /**
   * The install of `agent`, as the desktop app's Set up does it: the lock usable; a look that
   * finds no program (one installed by hand since clears the start records and answers `already`);
   * no start on record; the installer fetched and written whole to a new folder of its own; then,
   * with no wait after it, a fresh look that finds no program, the lock still usable and the shared
   * start record reserved for this attempt; and the start, which lets only the command built here
   * through. An end that can't be told apart from `lockf`'s own leaves the record and the script.
   */
  const install = async (agent: BotAgent): Promise<InstallAnswer> => {
    const { home, lang = "en_US.UTF-8", fetch, canRun: runnable = canRun } = setUp!;
    const spec = INSTALLERS[agent];
    const lockFile = installLockFile(home, spec);
    const record = startRecord(dirname(lockFile), spec.starts);
    const failed = (reason: Extract<InstallAnswer, { result: "failed" }>["reason"]) =>
      ({ result: "failed", reason }) as const;
    if (!lockUsable(lockFile, runnable)) return failed("cannot-start");
    const first = await look(defaultTarget(agent));
    if (!first.finished) return failed("cannot-start");
    // A program that is there is never installed again.
    if (first.state !== "not-found") return { result: "already" };
    const onRecord = recordState(agent);
    if (onRecord !== "none") return failed(onRecord);
    let bytes: Uint8Array;
    try {
      bytes = await fetchInstaller(
        spec,
        (ms, fn) => clock.after(ms, fn),
        fetch,
        undefined,
        closing.signal,
      );
    } catch {
      return failed("download-failed");
    }
    if (closed) return failed("cannot-start");
    let script: string;
    try {
      script = await prepareAttempt(installRoot, bytes);
    } catch {
      return failed("cannot-start");
    }
    const removeFolder = (): void => quietly(() => removeAttempt(script));
    if (closed) {
      removeFolder();
      return failed("cannot-start");
    }
    const fresh = await look(defaultTarget(agent));
    if (!fresh.finished || fresh.state !== "not-found") {
      removeFolder();
      return fresh.finished ? { result: "already" } : failed("cannot-start");
    }
    if (closed || !lockUsable(lockFile, runnable)) {
      removeFolder();
      return failed("cannot-start");
    }
    let mine: Reservation | null;
    try {
      mine = record.reserve(clock.now());
    } catch {
      mine = null;
    }
    if (mine === null) {
      removeFolder();
      return failed("busy");
    }
    const reservation = mine;
    const release = (): void => quietly(() => record.release(reservation));
    let child: SetUpChild;
    try {
      const launch = installLaunch(spec, lockFile, script, home, lang);
      // The starter is given only the command built here, with only its own variables.
      installCheck(spec, lockFile, installRoot, home)(launch);
      child = setUp!.start(launch);
    } catch {
      release();
      removeFolder();
      return failed("cannot-start");
    }
    installersRunning.add(agent);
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
      if (ended === "closed") return failed("cannot-start");
      if (ended === "late") {
        installersRunning.delete(agent);
        await look(defaultTarget(agent));
        return failed("timed-out");
      }
      installersRunning.delete(agent);
      if (!ended.started) {
        removeFolder();
        release();
        return failed("cannot-start");
      }
      if (
        ended.signal !== null ||
        ended.code === null ||
        [NOT_NORMAL, LOCK_SYSTEM, LOCK_BUSY].includes(ended.code)
      ) {
        // An end the engine can't tell from `lockf`'s own, or not normal: its writer may still run.
        await look(defaultTarget(agent));
        return failed(ended.code === LOCK_BUSY ? "busy" : "installer-failed");
      }
      removeFolder();
      release();
      // `lockf` couldn't create the lock file, so nothing ran.
      if (ended.code === LOCK_CANT_CREATE) return failed("cannot-start");
      const after = await look(defaultTarget(agent));
      if (ended.code !== 0) return failed("installer-failed");
      return after.state === "not-found" ? failed("still-not-found") : { result: "installed" };
    } finally {
      installersRunning.delete(agent);
    }
  };

  /**
   * Ends the sign-in: its timers, then its program by its own handle; looks once more unless a look
   * ended it. Its end is kept only when a program was started.
   */
  const endSignIn = (target: Target, signIn: SignIn, end: SignInEnd, looked: boolean): void => {
    if (signIn.over) return;
    signIn.over = true;
    signIn.stop();
    for (const cancel of signIn.cancel) cancel();
    signIn.cancel = [];
    if (signIns.get(target.id) === signIn) signIns.delete(target.id);
    if (signIn.child !== undefined) lastSignIns.set(target.id, end);
    changed();
    void signIn.child?.end().then(() => {
      if (!looked && !closed) void look(target);
    });
  };

  /** Looks every few seconds until signed in, the program ends, it is stopped or its time is up. */
  const waitForSignIn = (target: Target, signIn: SignIn, child: SetUpChild): void => {
    signIn.cancel.push(
      clock.after(SIGN_IN_DEADLINE_MS, () => endSignIn(target, signIn, "not-finished", false)),
    );
    const next = (): void => {
      if (signIn.over) return;
      signIn.cancel.push(
        clock.after(SIGN_IN_LOOK_MS, () => {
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
    // Once more after its program has ended, and then no more.
    void child.exited.then(async () => {
      if (signIn.over) return;
      const looked = await look(target);
      if (signIn.over) return;
      const ready = looked.finished && looked.state === "ready";
      endSignIn(target, signIn, ready ? "finished" : "not-finished", true);
    });
  };

  /**
   * The check right before a sign-in's start: the program is the one a session of the agent starts
   * (the first on the agents' PATH), the arguments exactly its sign-in's, the folder the engine's
   * home, and the environment exactly a session's (the agents' own, with a named subscription's
   * home variable). It throws before anything starts.
   */
  const checkSignIn = async (target: Target, launch: ProgramLaunch): Promise<void> => {
    const sign = SIGN_INS[target.agent];
    const program = await programOnPath(sign.program, env);
    const expected =
      target.home === undefined ? { ...env } : { ...env, [sign.homeVariable]: target.home };
    if (
      program === undefined ||
      launch.command !== program ||
      !sameList(launch.args, sign.args) ||
      launch.cwd !== cwd ||
      launch.windowsVerbatimArguments !== undefined ||
      !sameEnv(launch.env, expected)
    )
      throw new Error("refusing a sign-in the engine doesn't start");
  };

  const signIn = async (target: Target): Promise<SignInAnswer> => {
    if (signIns.has(target.id)) return { result: "failed", reason: "signing-in" };
    // Held from now, before any wait: a second call finds it. It shows once its program starts.
    const going: SignIn = { child: undefined, over: false, cancel: [], stop: () => {} };
    const stopped = new Promise<"stopped">((resolve) => (going.stop = () => resolve("stopped")));
    signIns.set(target.id, going);
    const release = (): void => {
      going.over = true;
      if (signIns.get(target.id) === going) signIns.delete(target.id);
    };
    // Started only when a look just before, that finished, says the program is there and not signed in.
    const looked = await Promise.race([look(target), stopped]);
    if (looked === "stopped" || going.over || closed)
      return { result: "failed", reason: "could-not-start" };
    if (!looked.finished || looked.state !== "not-signed-in") {
      release();
      if (!looked.finished) return { result: "failed", reason: "could-not-start" };
      return looked.state === "ready"
        ? { result: "already" }
        : { result: "failed", reason: "not-found" };
    }
    const adapter = agents.get(target.agent)!;
    const input = { env, cwd, signal: closing.signal };
    const launch = await adapter
      .signInLaunch?.(target.home === undefined ? input : { ...input, home: target.home })
      .catch(() => undefined);
    if (going.over || closed) return { result: "failed", reason: "could-not-start" };
    if (launch === undefined) {
      release();
      return { result: "failed", reason: "not-found" };
    }
    try {
      await checkSignIn(target, launch);
      if (going.over || closed) return { result: "failed", reason: "could-not-start" };
      going.child = setUp!.start(launch);
    } catch {
      release();
      return { result: "failed", reason: "could-not-start" };
    }
    changed();
    waitForSignIn(target, going, going.child);
    return { result: "started" };
  };

  const subscriptionLook = (target: Target, looked: Looked): SubscriptionLook => ({
    subscription: target.id,
    agent: target.agent,
    ...looked,
    ...storedModels(target.id, true),
    signingIn: signIns.get(target.id)?.child !== undefined,
    lastSignIn: lastSignIns.get(target.id) ?? null,
  });

  /**
   * What was last seen of `target`, when that was less than `LOOK_AGAIN_MS` ago; never after a
   * look that did not finish, so the next `agents.look` looks again.
   */
  const recent = (target: Target): Looked | undefined => {
    const seen = target.home === undefined ? defaults.get(target.agent) : named.get(target.id);
    if (seen === undefined || clock.now() - seen.lookedAt >= LOOK_AGAIN_MS) return undefined;
    if ("finished" in seen && !seen.finished) return undefined;
    return {
      state: seen.state,
      ...(seen.plan === undefined ? {} : { plan: seen.plan }),
      ...(seen.signedOutBecause === undefined ? {} : { signedOutBecause: seen.signedOutBecause }),
    };
  };

  const notAvailable = { refused: "This engine does not set agents up." };

  return {
    list,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async lookAll() {
      if (closed) return;
      await Promise.all(kinds.map((agent) => look(defaultTarget(agent))));
    },
    followed() {
      if (closed) return;
      const now = clock.now();
      for (const agent of kinds) {
        const seen = defaults.get(agent);
        if (seen !== undefined && now - seen.lookedAt < FOLLOW_LOOK_MS) continue;
        void look(defaultTarget(agent), true);
      }
    },
    callers: {
      async "agents.look"(payload) {
        if (closed) return CLOSING;
        if (payload.subscription === undefined) {
          // A target looked at a moment ago is answered as it is, with nothing started.
          await Promise.all(
            kinds
              .filter((agent) => recent(defaultTarget(agent)) === undefined)
              .map((agent) => look(defaultTarget(agent), true, true)),
          );
          if (closed) return CLOSING;
          return { value: { agents: list() } };
        }
        const target = targetOf(payload.subscription);
        if (typeof target === "string") return { refused: target };
        const held = recent(target);
        if (held !== undefined) return { value: subscriptionLook(target, held) };
        const looked = await look(target, true, true);
        if (closed) return CLOSING;
        const {
          finished: _,
          models: _models,
          read: _read,
          facts: _facts,
          chosen: _chosen,
          ...state
        } = looked;
        return { value: subscriptionLook(target, state) };
      },
      async "agent.install"(payload) {
        if (closed) return CLOSING;
        if (setUp === undefined) return notAvailable;
        const { agent } = payload;
        if (!isAgent(agent) || !kinds.includes(agent)) return { refused: "Name an agent." };
        if (!canInstallHere) return { value: { result: "failed", reason: "not-supported" } };
        // Before anything is fetched: the installer's PATH is made of this home.
        const homeRefused = installHomeRefused(setUp.home);
        if (homeRefused !== undefined) return { refused: homeRefused };
        // One install of an agent at a time: a second call gets the first one's answer.
        let installing = installs.get(agent);
        if (installing === undefined) {
          installing = install(agent);
          installs.set(agent, installing);
          void installing.finally(() => installs.delete(agent));
        }
        const answer = await installing;
        return closed ? CLOSING : { value: answer };
      },
      async "agent.sign-in"(payload) {
        if (closed) return CLOSING;
        if (setUp === undefined) return notAvailable;
        const target = signInTarget(payload);
        if (typeof target === "string") return { refused: target };
        if (agents.get(target.agent)?.signInLaunch === undefined) return notAvailable;
        if (!canSignInHere) return { value: { result: "failed", reason: "not-supported" } };
        const answer = await signIn(target);
        return closed ? CLOSING : { value: answer };
      },
      async "agent.sign-in.stop"(payload) {
        if (closed) return CLOSING;
        if (setUp === undefined) return notAvailable;
        const target = signInTarget(payload);
        if (typeof target === "string") return { refused: target };
        const going = signIns.get(target.id);
        if (going === undefined) return { value: { result: "none" } };
        endSignIn(target, going, "not-finished", false);
        return { value: { result: "stopped" } };
      },
    },
    async close() {
      // First and at once: every call from here is refused, and every wait of this module ends.
      closed = true;
      closing.abort();
      const ending = [...signIns.values()].map((going) => {
        going.over = true;
        going.stop();
        for (const cancel of going.cancel) cancel();
        going.cancel = [];
        return going.child?.end();
      });
      signIns.clear();
      await Promise.all(ending);
    },
  };
}
