// Getting each agent's program ready on the engine's computer: a look at whether it is there and
// signed in, an install with its maker's own installer, and the start of its own sign-in. The
// engine never reads what an installer or a sign-in prints, and never sees a link, a code or a
// credential: a look's checks answer only found, signed in and a known plan's name.
import { spawn as nodeSpawn } from "node:child_process";
import { dirname, join } from "node:path";
import type { AgentAdapter, AgentLook, ProgramLaunch } from "@clawtrate/agents";
import type { DirectCall } from "../server.ts";
import type { EngineRecord } from "../record.ts";
import { ownFolder, SUBSCRIPTION_HOME_CHANGED } from "../subscriptions/record.ts";
import type { TurnClock } from "../turns/runner.ts";
import {
  AGENTS,
  type AgentState,
  type BotAgent,
  type ShellAgent,
  type SignInEnd,
} from "../wire/frames.ts";
import {
  canRun,
  fetchInstaller,
  INSTALLERS,
  installCheck,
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

/** How long a look's checks have before the look answers not signed in. */
export const LOOK_DEADLINE_MS = 20_000;
/** How recent a look at an agent must be for a client that follows the shell to get it without another. */
export const FOLLOW_LOOK_MS = 60_000;
/**
 * How long an installer has before it is ended, by its own handle. The desktop app's copy of this
 * install never ends one; the decision this follows gives it a limit.
 */
export const INSTALL_LIMIT_MS = 15 * 60_000;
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
       * `busy`: another copy of the app or another engine is installing it, or one that started
       * did not end in a way that can be told; `cannot-start`: nothing ran.
       */
      reason:
        | "timed-out"
        | "installer-failed"
        | "still-not-found"
        | "busy"
        | "not-supported"
        | "download-failed"
        | "cannot-start";
    };

export type SignInAnswer =
  | { result: "started" | "already" }
  | { result: "failed"; reason: "not-found" | "signing-in" | "could-not-start" };

/** A subscription's look: its program's state, and its sign-in's. */
export interface SubscriptionLook {
  subscription: string;
  agent: BotAgent;
  state: Exclude<AgentState, "looking">;
  plan?: string;
  signingIn: boolean;
  lastSignIn: SignInEnd | null;
}

export interface AgentWorkOptions {
  record: EngineRecord;
  agents: ReadonlyMap<string, AgentAdapter>;
  /** The environment an agent's program, its checks and its sign-in are started with; never an installer. */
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
  /** `listener` is called when `list` may have changed; the function returned stops it. */
  subscribe(listener: () => void): () => void;
  /** Looks at each agent's default subscription. */
  lookAll(): Promise<void>;
  /**
   * A client follows the shell: each agent not looked at in the last `FOLLOW_LOOK_MS` is looked at
   * now, sharing a look under way. Until a client does, the engine starts no agent program itself.
   */
  followed(): void;
  readonly callers: Readonly<Record<string, DirectCall>>;
  /** Ends every look and sign-in under way; an install is left to finish. */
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
}

interface SignIn {
  child: SetUpChild | undefined;
  over: boolean;
  cancel: (() => void)[];
}

const stateOf = (look: AgentLook): Looked =>
  !look.found
    ? { state: "not-found" }
    : look.signedIn
      ? { state: "ready", ...(look.plan === undefined ? {} : { plan: look.plan }) }
      : { state: "not-signed-in" };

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

export function createAgentWork(options: AgentWorkOptions): AgentWork {
  const { record, agents, env, cwd, clock, setUp } = options;
  const platform = setUp?.platform ?? process.platform;
  /** Installs are offered where the desktop app's install has been proven: macOS. */
  const canInstallHere = setUp !== undefined && platform === "darwin";
  const kinds = AGENTS.filter((agent) => agents.get(agent)?.look !== undefined);
  const defaults = new Map<BotAgent, Looked & { lookedAt: number | null }>();
  const looks = new Map<string, Promise<Looked>>();
  const installs = new Map<BotAgent, Promise<InstallAnswer>>();
  const signIns = new Map<string, SignIn>();
  const lastSignIns = new Map<string, SignInEnd>();
  const listeners = new Set<() => void>();
  const closing = new AbortController();
  let closed = false;

  /** The start records of `agent`'s installs, beside the lock every copy shares; none without installs. */
  const startRecordOf = (agent: BotAgent) => {
    if (!canInstallHere) return undefined;
    const spec = INSTALLERS[agent];
    return startRecord(dirname(installLockFile(setUp!.home, spec)), spec.starts);
  };

  const changed = (): void => {
    if (closed) return;
    for (const listener of [...listeners]) listener();
  };

  /** One look at `target` at a time: a look asked while one runs gets that one's answer. */
  const look = (target: Target): Promise<Looked> => {
    const running = looks.get(target.id);
    if (running !== undefined) return running;
    const looking = (async (): Promise<Looked> => {
      const adapter = agents.get(target.agent);
      if (adapter?.look === undefined || closed) return { state: "not-signed-in" };
      // A look that finds the program clears the start records listed before it began.
      const records = target.home === undefined ? startRecordOf(target.agent) : undefined;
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
      const cutShort = new Promise<AgentLook>((resolve) =>
        cut.signal.addEventListener("abort", () => resolve({ found: true, signedIn: false })),
      );
      try {
        const input = { env, cwd, signal: cut.signal };
        const seen = adapter.look(
          target.home === undefined ? input : { ...input, home: target.home },
        );
        const looked = stateOf(await Promise.race([seen, cutShort]));
        if (records !== undefined && looked.state !== "not-found")
          quietly(() => records.remove(before));
        return looked;
      } catch {
        return { state: "not-signed-in" };
      } finally {
        cancel();
        cut.abort();
        closing.signal.removeEventListener("abort", stop);
      }
    })();
    looks.set(target.id, looking);
    void looking.then((looked) => {
      looks.delete(target.id);
      if (target.home !== undefined || closed) return;
      defaults.set(target.agent, { ...looked, lookedAt: clock.now() });
      changed();
    });
    return looking;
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
    if (ownFolder(subscription.home) === undefined) return SUBSCRIPTION_HOME_CHANGED;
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
   * The install of `agent`, as the desktop app's Set up does it: the lock usable and no start on
   * record; a look that finds no program; the installer fetched and written whole to a new folder
   * of its own; then, with no wait after it, a fresh look that finds no program, the lock still
   * usable and the shared start record reserved for this attempt; and the start, which lets only
   * the command built here through. An end that can't be told apart from `lockf`'s own leaves the
   * record and the script in place, so no other install starts until a look finds the program.
   */
  const install = async (agent: BotAgent): Promise<InstallAnswer> => {
    const { home, lang = "en_US.UTF-8", fetch, canRun: runnable = canRun } = setUp!;
    const spec = INSTALLERS[agent];
    const lockFile = installLockFile(home, spec);
    const record = startRecord(dirname(lockFile), spec.starts);
    const failed = (reason: Extract<InstallAnswer, { result: "failed" }>["reason"]) =>
      ({ result: "failed", reason }) as const;
    if (!lockUsable(lockFile, runnable)) return failed("cannot-start");
    if (record.read() !== null) return failed("busy");
    // A program that is there is never installed again.
    if ((await look(defaultTarget(agent))).state !== "not-found") return { result: "already" };
    let bytes: Uint8Array;
    try {
      bytes = await fetchInstaller(spec, (ms, fn) => clock.after(ms, fn), fetch);
    } catch {
      return failed("download-failed");
    }
    let script: string;
    try {
      script = await prepareAttempt(installRoot, bytes);
    } catch {
      return failed("cannot-start");
    }
    const removeFolder = (): void => quietly(() => removeAttempt(script));
    const fresh = await look(defaultTarget(agent));
    if (fresh.state !== "not-found") {
      removeFolder();
      return { result: "already" };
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
      installCheck(spec, lockFile, installRoot)(launch);
      child = setUp!.start(launch);
    } catch {
      release();
      removeFolder();
      return failed("cannot-start");
    }
    // An engine closing while an installer runs leaves it to finish: ended partway, it could
    // leave a program half in place. Nothing waits for it then and nothing looks after it.
    let cancel = (): void => {};
    const late = new Promise<"late">((resolve) => {
      cancel = clock.after(INSTALL_LIMIT_MS, () => resolve("late"));
    });
    const ended = await Promise.race([child.exited, late]);
    cancel();
    if (ended === "late") {
      // Only the process the engine started is ended, by its own handle. As with any end that
      // can't be told, the record and the script stay.
      await child.end();
      await look(defaultTarget(agent));
      return failed("timed-out");
    }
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
  };

  /** Ends the sign-in: its timers, then its program by its own handle; looks once more unless a look ended it. */
  const endSignIn = (target: Target, signIn: SignIn, end: SignInEnd, looked: boolean): void => {
    if (signIn.over) return;
    signIn.over = true;
    for (const cancel of signIn.cancel) cancel();
    if (signIns.get(target.id) === signIn) signIns.delete(target.id);
    lastSignIns.set(target.id, end);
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
      signIn.cancel.push(
        clock.after(SIGN_IN_LOOK_MS, () => {
          void look(target).then((looked) => {
            if (signIn.over) return;
            if (looked.state === "ready") return endSignIn(target, signIn, "finished", true);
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
      endSignIn(target, signIn, looked.state === "ready" ? "finished" : "not-finished", true);
    });
  };

  const signIn = async (target: Target): Promise<SignInAnswer> => {
    if (signIns.has(target.id)) return { result: "failed", reason: "signing-in" };
    // Held from now, before any wait: a second call finds it.
    const going: SignIn = { child: undefined, over: false, cancel: [] };
    signIns.set(target.id, going);
    changed();
    const release = (): void => {
      going.over = true;
      signIns.delete(target.id);
      changed();
    };
    // Started only when a look just before says the program is there and not signed in.
    const looked = await look(target);
    if (going.over) return { result: "failed", reason: "could-not-start" };
    if (looked.state !== "not-signed-in") {
      release();
      return looked.state === "ready"
        ? { result: "already" }
        : { result: "failed", reason: "not-found" };
    }
    const adapter = agents.get(target.agent)!;
    const input = { env, cwd, signal: closing.signal };
    const launch = await adapter
      .signInLaunch?.(target.home === undefined ? input : { ...input, home: target.home })
      .catch(() => undefined);
    if (going.over) return { result: "failed", reason: "could-not-start" };
    if (launch === undefined) {
      release();
      return { result: "failed", reason: "not-found" };
    }
    try {
      going.child = setUp!.start(launch);
    } catch {
      release();
      return { result: "failed", reason: "could-not-start" };
    }
    waitForSignIn(target, going, going.child);
    return { result: "started" };
  };

  const subscriptionLook = (target: Target, looked: Looked): SubscriptionLook => ({
    subscription: target.id,
    agent: target.agent,
    ...looked,
    signingIn: signIns.has(target.id),
    lastSignIn: lastSignIns.get(target.id) ?? null,
  });

  const notAvailable = { refused: "This engine does not set agents up." };

  const list = (): ShellAgent[] =>
    kinds.map((agent): ShellAgent => {
      const seen = defaults.get(agent);
      const line = installLine(agent, platform) ?? null;
      const canSignIn = agents.get(agent)?.signInLaunch !== undefined;
      return {
        agent,
        state: seen?.state ?? "looking",
        ...(seen?.plan === undefined ? {} : { plan: seen.plan }),
        lookedAt: seen?.lookedAt ?? null,
        canInstall: canInstallHere,
        canSignIn: setUp !== undefined && canSignIn,
        installCommand: line,
        signInCommand: canSignIn ? signInCommand(agent) : null,
        installing: installs.has(agent),
        signingIn: signIns.has(agent),
        lastSignIn: lastSignIns.get(agent) ?? null,
      };
    });

  return {
    list,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async lookAll() {
      await Promise.all(kinds.map((agent) => look(defaultTarget(agent))));
    },
    followed() {
      const now = clock.now();
      for (const agent of kinds) {
        const seen = defaults.get(agent);
        if (seen?.lookedAt != null && now - seen.lookedAt < FOLLOW_LOOK_MS) continue;
        void look(defaultTarget(agent));
      }
    },
    callers: {
      async "agents.look"(payload) {
        if (payload.subscription === undefined) {
          await Promise.all(kinds.map((agent) => look(defaultTarget(agent))));
          return { value: { agents: list() } };
        }
        const target = targetOf(payload.subscription);
        if (typeof target === "string") return { refused: target };
        return { value: subscriptionLook(target, await look(target)) };
      },
      async "agent.install"(payload) {
        if (setUp === undefined) return notAvailable;
        const { agent } = payload;
        if (!isAgent(agent) || !kinds.includes(agent)) return { refused: "Name an agent." };
        if (!canInstallHere) return { value: { result: "failed", reason: "not-supported" } };
        // One install of an agent at a time: a second call gets the first one's answer.
        let installing = installs.get(agent);
        if (installing === undefined) {
          installing = install(agent);
          installs.set(agent, installing);
          changed();
          void installing.finally(() => {
            installs.delete(agent);
            changed();
          });
        }
        return { value: await installing };
      },
      async "agent.sign-in"(payload) {
        if (setUp === undefined) return notAvailable;
        const target = signInTarget(payload);
        if (typeof target === "string") return { refused: target };
        if (agents.get(target.agent)?.signInLaunch === undefined) return notAvailable;
        return { value: await signIn(target) };
      },
      async "agent.sign-in.stop"(payload) {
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
      closed = true;
      closing.abort();
      const ending = [...signIns.values()].map((going) => {
        going.over = true;
        for (const cancel of going.cancel) cancel();
        return going.child?.end();
      });
      signIns.clear();
      await Promise.all(ending);
    },
  };
}
