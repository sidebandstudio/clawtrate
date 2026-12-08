// Getting each agent's program ready on the engine's computer: a look at whether it is there and
// signed in, an install with its maker's own installer, and the start of its own sign-in. The
// engine never reads what an installer or a sign-in prints, and never sees a link, a code or a
// credential: a look's checks answer only found, signed in and a known plan's name.
import { spawn as nodeSpawn } from "node:child_process";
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
import { installCall, installLine, signInCommand } from "./installers.ts";

/** How long a look's checks have before the look answers not signed in. */
export const LOOK_DEADLINE_MS = 20_000;
/** How recent a look at an agent must be for a client that follows the shell to get it without another. */
export const FOLLOW_LOOK_MS = 60_000;
/** How long an installer has before it is ended. */
export const INSTALL_LIMIT_MS = 15 * 60_000;
/** How often a sign-in under way looks again, and for how long at most it is waited on. */
export const SIGN_IN_LOOK_MS = 5_000;
export const SIGN_IN_LIMIT_MS = 10 * 60_000;
/** How long a program asked to stop has before it is killed, and again before it is let go. */
export const STOP_GRACE_MS = 2_000;
/** When a sign-in is ended for its time: early enough that its program's end is over by the limit. */
export const SIGN_IN_DEADLINE_MS = SIGN_IN_LIMIT_MS - 2 * STOP_GRACE_MS;

/** An installer or a sign-in, started by the engine. Nothing of its output is here. */
export interface SetUpChild {
  /** Settles with its exit code once its own exit is seen; null when it never started or was ended. */
  readonly exited: Promise<number | null>;
  /** Ends it by its own handle, never a group: asked to stop, then killed after a grace. */
  end(): Promise<void>;
}

/** Starts an installer or a sign-in; tests give a stand-in. It may throw before anything starts. */
export type StartSetUpProgram = (launch: ProgramLaunch) => SetUpChild;

/** What lets an engine install an agent's program and start its sign-in. */
export interface AgentSetUp {
  readonly start: StartSetUpProgram;
  /** The system the installer's line is chosen for; this computer's when not given. */
  readonly platform?: NodeJS.Platform;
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
    const exited = new Promise<number | null>((resolve) => {
      child.once("exit", (code) => {
        done = true;
        resolve(code);
      });
      // Only an error before it ran is its end: one once it runs is a signal that could not be sent.
      child.on("error", () => {
        if (child.pid !== undefined) return;
        done = true;
        resolve(null);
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
  | { result: "failed"; reason: "timed-out" | "installer-failed" | "still-not-found" };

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
  /** The environment an agent's program, its installer and its sign-in are started with. */
  env: Readonly<Record<string, string>>;
  /** The folder checks, installers and sign-ins start in. */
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

const isAgent = (value: unknown): value is BotAgent =>
  typeof value === "string" && (AGENTS as readonly string[]).includes(value);

export function createAgentWork(options: AgentWorkOptions): AgentWork {
  const { record, agents, env, cwd, clock, setUp } = options;
  const platform = setUp?.platform ?? process.platform;
  const kinds = AGENTS.filter((agent) => agents.get(agent)?.look !== undefined);
  const defaults = new Map<BotAgent, Looked & { lookedAt: number | null }>();
  const looks = new Map<string, Promise<Looked>>();
  const installs = new Map<BotAgent, Promise<InstallAnswer>>();
  const signIns = new Map<string, SignIn>();
  const lastSignIns = new Map<string, SignInEnd>();
  const listeners = new Set<() => void>();
  const closing = new AbortController();
  let closed = false;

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
        return stateOf(await Promise.race([seen, cutShort]));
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

  const install = async (agent: BotAgent, line: string): Promise<InstallAnswer> => {
    const before = await look(defaultTarget(agent));
    // A program that is there is never installed again.
    if (before.state !== "not-found") return { result: "already" };
    let child: SetUpChild;
    try {
      // With no input, its output dropped and nothing but the engine's environment for agents.
      child = setUp!.start({ ...installCall(line, platform), cwd, env: { ...env } });
    } catch {
      return { result: "failed", reason: "installer-failed" };
    }
    // An engine closing while an installer runs leaves it to finish: ended partway, it could
    // leave a program half in place. Nothing waits for it then and nothing looks after it.
    let cancel = (): void => {};
    const late = new Promise<"late">((resolve) => {
      cancel = clock.after(INSTALL_LIMIT_MS, () => resolve("late"));
    });
    const ended = await Promise.race([child.exited, late]);
    cancel();
    if (ended === "late") await child.end();
    const after = await look(defaultTarget(agent));
    if (ended === "late") return { result: "failed", reason: "timed-out" };
    if (ended !== 0) return { result: "failed", reason: "installer-failed" };
    return after.state === "not-found"
      ? { result: "failed", reason: "still-not-found" }
      : { result: "installed" };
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
        canInstall: setUp !== undefined && line !== null,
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
        const line = installLine(agent, platform);
        if (line === undefined) return { refused: "There is no installer for this system." };
        // One install of an agent at a time: a second call gets the first one's answer.
        let installing = installs.get(agent);
        if (installing === undefined) {
          installing = install(agent, line);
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
