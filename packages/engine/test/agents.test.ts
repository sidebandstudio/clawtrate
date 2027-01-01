// The engine's look at the agents' programs, their install and the start of their sign-in. No
// program is ever started: each test gives its own stand-in starters, and the programs it finds
// are files in temporary folders that nothing runs.
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join, win32 } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PassThrough } from "node:stream";
import {
  AcpAdapter,
  ClaudeAdapter,
  COPILOT,
  type AgentAdapter,
  type AgentLook,
  type ClaudeAdapterOptions,
  CodexAdapter,
  COULD_NOT_LOOK,
  type AgentTransport,
  type ProgramCall,
  type ProgramLaunch,
  type StartProgram,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  fetchInstaller,
  INSTALL_LOCKS,
  INSTALLER_FETCH_MS,
  INSTALLER_MAX_BYTES,
  INSTALLERS,
  installCheck,
  installLaunch,
  installLockFile,
  LOCK_BUSY,
  outputOf,
  ownRuntime,
  startRecord,
  stepSaid,
  type InstallerGet,
  type InstallerResponse,
} from "../src/agents/install.ts";
import {
  createAgentWork,
  INSTALL_SETTLE_MS,
  INSTALL_SLOW_MS,
  INSTALL_STEP_MS,
  setUpStarter,
  type StartAwayProgram,
  type StartSetUpProgram,
  SIGN_IN_END_WAIT_MS,
  type SetUpChild,
  type SetUpEnd,
  START_AGAIN_MS,
  WINDOWS_COPY_MS,
} from "../src/agents/setup.ts";
import { installLine } from "../src/agents/installers.ts";
import type { WindowsPrograms } from "../src/agents/windows-sign-in.ts";
import { runEngine } from "../src/bin.ts";
import {
  FOLLOW_LOOK_MS,
  MODELS_EMPTY_KEEP_MS,
  MODELS_KEEP_MS,
  INSTALL_HOLD_MS,
  LOCK_TRY_MS,
  INSTALL_LIMIT_MS,
  LOOK_AGAIN_MS,
  SIGN_IN_LIMIT_MS,
  LOOK_DEADLINE_MS,
  ownEnvironment,
  SIGN_IN_FIND_MS,
  SIGN_IN_LOOK_MS,
  SIGN_IN_SLOW_MS,
  startEngine,
  homeChangedLine,
  ENGINE_PROTOCOL,
  subscriptionDeciders,
  type ShellAgent,
} from "../src/index.ts";
import { MODEL_DESCRIPTION_MAX_CHARS, offerUnreleased } from "../src/wire/frames.ts";
import { callScope } from "../src/wire/scopes.ts";
import {
  addDevice,
  addPerson,
  createTask,
  recordPath,
  sendMessage,
  taskIdOf,
  testRecord,
} from "./helpers.ts";
import { connect, manualClock, owner, SECRET, serve, type Frame, type Peer } from "./socket.ts";

/** Something a check printed that must never be passed on. */
const PRINTED = "someone@example.com";
const CLAUDE_LINE = "curl -fsSL https://claude.ai/install.sh | bash";
const CODEX_LINE = "curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh";

type Signed = "yes" | "no" | "slow";

/** `security list-keychains` as a session at the screen prints it, and as a background one does. */
const SCREEN_KEYCHAINS =
  '    "/Volumes/Homes/someone/Library/Keychains/login.keychain-db"\n    "/Library/Keychains/System.keychain"\n';
const BACKGROUND_KEYCHAINS =
  '    "/Library/Keychains/System.keychain"\n    "/Library/Keychains/System.keychain"\n';

/** A file named like the program, which nothing runs. */
function placeProgram(folder: string, name: string): string {
  const path = join(folder, name);
  writeFileSync(path, "#!/bin/sh\nexit 3\n");
  chmodSync(path, 0o755);
  return path;
}

/**
 * Claude Code's two checks, answered by a stand-in: `--version`, then `auth status --json`; the
 * keychain list a signed-out look asks on macOS, counted apart; and the query a look opens for the
 * models, which reports `models` or, unset, none.
 */
function claudeChecks() {
  const state = {
    signed: "no" as Signed,
    calls: [] as ProgramCall[],
    /** When set, `auth status` answers once it settles. */
    gate: undefined as Promise<void> | undefined,
    models: undefined as unknown[] | "never" | undefined,
    queries: 0,
    /** What `--version` prints first, and the plan `auth status` names. */
    version: "2.1.326",
    plan: "max" as string | null,
    /** The look's waits for the models, each released by the test. */
    waits: [] as (() => void)[],
    keychains: SCREEN_KEYCHAINS,
    keychainLists: 0,
  };
  const clock = { sleep: () => new Promise<void>((wake) => state.waits.push(wake)) };
  const run: NonNullable<ClaudeAdapterOptions["run"]> = () => {
    state.queries += 1;
    return {
      [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }),
      interrupt: async () => undefined,
      setModel: async () => {},
      applyFlagSettings: async () => {},
      supportedModels: async () => {
        if (state.models === "never") return new Promise<never>(() => {});
        if (state.models === undefined) throw new Error("none");
        // The program's report as it gave it: its shape is what the test says.
        return state.models as never;
      },
      close() {},
    };
  };
  const start: StartProgram = (call) => {
    if (call.command === "/usr/bin/security" && call.args.join(" ") === "list-keychains") {
      state.keychainLists += 1;
      return { ended: Promise.resolve({ code: 0, stdout: state.keychains }), stop() {} };
    }
    state.calls.push(call);
    if (call.args[0] === "--version") {
      const stdout = `${state.version} (Claude Code)\n`;
      return { ended: Promise.resolve({ code: 0, stdout }), stop() {} };
    }
    if (state.signed === "slow") return { ended: new Promise(() => {}), stop() {} };
    const gate = state.gate ?? Promise.resolve();
    const loggedIn = state.signed === "yes";
    const stdout = JSON.stringify({
      loggedIn,
      authMethod: "claude.ai",
      subscriptionType: state.plan,
      email: PRINTED,
    });
    return { ended: gate.then(() => ({ code: loggedIn ? 0 : 1, stdout })), stop() {} };
  };
  return { state, start, run, clock };
}

/** A promise the test settles. */
function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

/** A clock that moves only when the test says, and counts the timers armed on it. */
function countingClock() {
  const clock = manualClock();
  let armed = 0;
  return {
    now: clock.now,
    advance: clock.advance,
    armed: () => armed,
    after(ms: number, fn: () => void) {
      armed += 1;
      let done = false;
      const settle = () => {
        if (done) return false;
        done = true;
        armed -= 1;
        return true;
      };
      const cancel = clock.after(ms, () => {
        if (settle()) fn();
      });
      return () => {
        if (settle()) cancel();
      };
    },
  };
}

/**
 * `codex app-server`, answered by a stand-in transport: the handshake, the account and the models,
 * `models` as one page or, unset, an error.
 */
function codexChecks() {
  const state = {
    signed: "no" as Signed,
    launches: [] as unknown[],
    stops: 0,
    plan: "plus" as unknown,
    models: undefined as unknown[] | undefined,
  };
  const start = (launch: unknown) => {
    state.launches.push(launch);
    const frames = new EventEmitter();
    const answer = (id: unknown, method: unknown): unknown => {
      if (method === "initialize") return {};
      if (method === "account/rateLimits/read") return { rateLimits: null };
      if (state.signed === "yes") {
        const account = {
          type: "chatgpt",
          email: PRINTED,
          planType: state.plan,
          workspaceName: null,
        };
        return { account, requiresOpenaiAuth: true };
      }
      return { account: null, requiresOpenaiAuth: true };
    };
    const transport: AgentTransport = {
      send(frame) {
        const { id, method } = frame as { id?: number; method?: string };
        if (id === undefined || (state.signed === "slow" && method === "account/read")) return;
        const reply =
          method !== "model/list"
            ? { id, result: answer(id, method) }
            : state.models === undefined
              ? { id, error: { code: -32601, message: "unknown" } }
              : { id, result: { data: state.models, nextCursor: null } };
        queueMicrotask(() => frames.emit("frame", reply));
      },
      onFrame(listener) {
        frames.on("frame", listener);
        return () => frames.off("frame", listener);
      },
      onExit: () => () => {},
    };
    return { transport, stop: () => void state.stops++ };
  };
  return { state, start };
}

/** Stands in for the installer's and the sign-in's start; each child ends when the test says. */
function setUpStand() {
  type Child = SetUpChild & {
    exit(code: number | null): void;
    /** Prints a line, as an installer does. */
    print(line: string): void;
    ends: number;
  };
  const launches: ProgramLaunch[] = [];
  const children: Child[] = [];
  /** Linux's lock: how each try of it ends, free unless a test says else, and the waits for it. */
  const lock = {
    tries: [] as ProgramLaunch[],
    says: (_scoped: boolean): number | null | "stalls" => 0,
    /** The tries that end only when they are ended. */
    stalled: [] as Child[],
    waits: [] as (Child & { launch: ProgramLaunch })[],
  };
  const start = (launch: ProgramLaunch, output?: unknown) => {
    const { command, args } = launch;
    const onlyLock = args.slice(-2).join(" ") === "-c exit 0";
    const waits = args[0] === "-w";
    if (!onlyLock) launches.push(launch);
    let ended!: (end: SetUpEnd) => void;
    const exited = new Promise<SetUpEnd>((resolve) => (ended = resolve));
    const child = {
      exited,
      exit: (code: number | null) => ended({ code, signal: null, started: true }),
      print: (line: string) => void writeSync(output as number, `${line}\n`),
      ends: 0,
      end: async () => {
        child.ends += 1;
        ended({ code: null, signal: "SIGTERM", started: true });
      },
    };
    if (!onlyLock) children.push(child);
    else if (waits) lock.waits.push(Object.assign(child, { launch }));
    else {
      lock.tries.push(launch);
      const code = lock.says(command !== "/usr/bin/flock");
      if (code === "stalls") lock.stalled.push(child);
      else child.exit(code);
    }
    return child;
  };
  return { launches, children, start, lock };
}

/** What the stand-in installer is: never run. */
const SCRIPT = new TextEncoder().encode("#!/bin/sh\nexit 0\n");
/** Set in the engine's environment: an installer must never get it. */
const MARKER = "ENGINE_MARKER";

const answer = (
  status: number,
  parts: Uint8Array[] = [],
  location: string | null = null,
): InstallerResponse => ({
  status,
  location,
  body: (async function* () {
    yield* parts;
  })(),
  close() {},
});

/** Stands in for the installer's fetch: each address asked, answered as the test says. */
interface FetchStand {
  asked: string[];
  signals: AbortSignal[];
  answer: (url: URL) => InstallerResponse | "slow";
  get: InstallerGet;
}

function fetchStand(): FetchStand {
  const stand: FetchStand = {
    asked: [],
    signals: [],
    answer: () => answer(200, [SCRIPT]),
    get: async (url, signal) => {
      stand.asked.push(url.href);
      stand.signals.push(signal);
      const given = stand.answer(url);
      return given === "slow" ? new Promise<never>(() => {}) : given;
    },
  };
  return stand;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const until = (check: () => void) => vi.waitFor(check, { timeout: 5_000, interval: 5 });

function setUpWork(
  options: {
    setUp?: boolean;
    env?: Record<string, string>;
    platform?: NodeJS.Platform;
    /** The programs that can't be run here; every one can by default. */
    without?: readonly string[];
    /** Whether the person's own runtime folder is there: only a test of the scope says so. */
    ownRuntime?: () => boolean;
    home?: string;
    /** The engine's folder, as an engine before it left it. */
    cwd?: string;
    /** Starts the installers and sign-ins in place of the stand-in. */
    start?: StartSetUpProgram;
    /** Starts the sign-ins from another device; none of the tests here runs a real program. */
    startAway?: StartAwayProgram;
    /** Stand-in adapters in place of the two over stand-in programs. */
    agents?: ReadonlyMap<string, AgentAdapter>;
    /** On Windows, the computer's programs, made up. */
    windows?: WindowsPrograms;
  } = {},
) {
  const folder = tempDir("agents-path-");
  const cwd = options.cwd ?? tempDir("engine-home-");
  const path = recordPath();
  const record = testRecord(path, { deciders: subscriptionDeciders({ engineHome: cwd }) });
  const claude = claudeChecks();
  const codex = codexChecks();
  const stand = setUpStand();
  const clock = countingClock();
  const env = options.env ?? { PATH: folder, [MARKER]: "from-the-engine" };
  const home = options.home ?? realpathSync(tempDir("person-"));
  const fetcher = fetchStand();
  const platform = options.platform ?? "darwin";
  const setUp = {
    start: options.start ?? stand.start,
    ...(options.startAway === undefined ? {} : { startAway: options.startAway }),
    platform,
    home,
    fetch: fetcher.get,
    canRun: (program: string) => !(options.without ?? []).includes(program),
    ...(options.windows === undefined ? {} : { windows: options.windows }),
    ownRuntime: options.ownRuntime ?? (() => false),
  };
  const work = createAgentWork({
    record,
    agents:
      options.agents ??
      new Map<string, AgentAdapter>([
        ["claude", new ClaudeAdapter({ ...claude, startProgram: claude.start })],
        ["codex", new CodexAdapter({ version: "0.0.0", start: codex.start })],
      ]),
    env,
    cwd,
    clock,
    ...(options.setUp === false ? {} : { setUp }),
  });
  onTestFinished(() => work.close());
  const call = (kind: string, payload: Record<string, unknown> = {}) =>
    work.callers[kind]!(payload, new AbortController().signal);
  const entry = (agent: string) => work.list().find((each) => each.agent === agent)!;
  const addSubscription = (agent: string) => {
    const home = realpathSync(tempDir(`${agent}-home-`));
    const { receipt } = record.commit({
      id: `add-${agent}`,
      kind: "subscription.add",
      payload: { agent, name: "Work", home },
      at: 1,
    });
    return { id: receipt.made[0] as string, home };
  };
  const lockFile = (agent: "claude" | "codex") =>
    installLockFile(INSTALL_LOCKS[platform]!, home, INSTALLERS[agent]!);
  const records = (agent: "claude" | "codex") =>
    startRecord(dirname(lockFile(agent)), INSTALLERS[agent]!.starts);
  /** An install a bot's `install_agent` asks for. */
  const byBot = (agent: "claude" | "codex") =>
    work.installUnlessStopped(agent, new AbortController().signal, () => {});
  const attempts = () => {
    const root = join(cwd, "installs");
    return existsSync(root) ? readdirSync(root) : [];
  };
  return {
    ...{ work, folder, cwd, env, home, claude, codex, stand, fetcher, clock, call, entry },
    ...{ addSubscription, lockFile, records, attempts, record, path, byBot },
  };
}

describe("the models a look finds", () => {
  /** One Codex model as `model/list` gives it. */
  const codexModel = (id: string, more: Record<string, unknown> = {}) => ({
    id,
    model: id,
    displayName: `${id} name`,
    supportedReasoningEfforts: [{ reasoningEffort: "low", description: "" }],
    defaultReasoningEffort: "low",
    additionalSpeedTiers: [],
    serviceTiers: [],
    isDefault: false,
    ...more,
  });

  it("answers a named subscription's own list, and carries it on its row; a default's is its agent's", async () => {
    const { work, record, folder, claude, codex, clock, call, entry, addSubscription } =
      setUpWork();
    placeProgram(folder, "codex");
    placeProgram(folder, "claude");
    codex.state.signed = "yes";
    claude.state.signed = "yes";
    codex.state.models = [
      codexModel("gpt-a", { isDefault: true, serviceTiers: [{ id: "priority", name: "Fast" }] }),
    ];
    await work.lookAll();
    // One whose program gives no list has none of its own.
    const listless = { models: [], modelsListed: false, modelsAt: null };
    const none = addSubscription("claude");
    expect(await call("agents.look", { subscription: none.id })).toMatchObject({
      value: listless,
    });
    const tiers = [{ id: "priority", name: "Fast" }];
    codex.state.models = [codexModel("gpt-own", { isDefault: true, serviceTiers: tiers })];
    clock.advance(60_000);
    const named = addSubscription("codex");
    const own = {
      models: [
        {
          id: "gpt-own",
          name: "gpt-own name",
          isDefault: true,
          efforts: ["low"],
          defaultEffort: "low",
          fast: true,
        },
      ],
      modelsListed: true,
      modelsAt: 60_000,
    };
    expect(await call("agents.look", { subscription: named.id })).toMatchObject({ value: own });
    const rows = record.shell().subscriptions;
    expect(rows.find((row) => row.id === named.id)).toMatchObject(own);
    expect(rows.find((row) => row.id === none.id)).toMatchObject(listless);
    // The default's list is on its agent's row, with the faster mode's own id left out.
    expect(rows.find((row) => row.id === "codex")).toMatchObject(listless);
    const answer = await call("agents.look", { subscription: "codex" });
    expect(answer).toMatchObject({ value: { models: entry("codex").models, modelsListed: true } });
    expect(JSON.stringify([answer, rows])).not.toContain("priority");
  });

  it("leaves out a model its program hides, and carries each one's description, one line and cut", async () => {
    const { work, folder, claude, codex, entry } = setUpWork();
    placeProgram(folder, "claude");
    placeProgram(folder, "codex");
    claude.state.signed = "yes";
    codex.state.signed = "yes";
    claude.state.models = [
      { value: "opus", displayName: "Opus", description: "Most capable\nfor long work" },
    ];
    codex.state.models = [
      codexModel("gpt-a", { isDefault: true, description: "x".repeat(500) }),
      codexModel("gpt-hidden", { hidden: true, description: "Not offered" }),
      codexModel("gpt-b", { hidden: false, description: "" }),
    ];
    await work.lookAll();
    expect(entry("claude").models).toMatchObject([
      { id: "opus", description: "Most capable for long work" },
    ]);
    const codexModels = entry("codex").models;
    expect(codexModels.map((each) => each.id)).toEqual(["gpt-a", "gpt-b"]);
    expect(codexModels[0]?.description).toBe("x".repeat(MODEL_DESCRIPTION_MAX_CHARS));
    expect(codexModels[1]).not.toHaveProperty("description");
  });

  it("shows the program's version on its row where the look learns it, and none where it does not", async () => {
    const { work, folder, claude, codex, entry } = setUpWork();
    placeProgram(folder, "claude");
    placeProgram(folder, "codex");
    codex.state.signed = "yes";
    // Signed out, the row has its version and nothing more.
    claude.state.signed = "no";
    await work.lookAll();
    expect(entry("claude")).toMatchObject({ state: "not-signed-in", version: "2.1.326" });
    expect(entry("codex")).toMatchObject({ state: "ready" });
    expect(entry("codex")).not.toHaveProperty("version");
  });

  it("shows each agent's list in its row, keeps it for a later start, and a new look replaces it", async () => {
    const { work, record, folder, claude, codex, cwd, env, clock, entry, call } = setUpWork();
    placeProgram(folder, "claude");
    placeProgram(folder, "codex");
    claude.state.signed = "yes";
    codex.state.signed = "yes";
    claude.state.models = [
      { value: "default", displayName: "Default", description: "", resolvedModel: "opus-x" },
      {
        value: "opus",
        resolvedModel: "opus-x",
        displayName: `Opus${"!".repeat(200)}`,
        description: "",
        supportsEffort: true,
        supportedEffortLevels: ["low", "high"],
        supportsFastMode: true,
      },
    ];
    codex.state.models = [
      codexModel("gpt-a", { isDefault: true, serviceTiers: [{ id: "priority", name: "Fast" }] }),
      codexModel("gpt-\u0000b"),
    ];
    await work.lookAll();
    expect(entry("claude")).toMatchObject({
      state: "ready",
      models: [
        {
          id: "opus",
          name: `Opus${"!".repeat(96)}`,
          isDefault: true,
          efforts: ["low", "high"],
          defaultEffort: null,
          fast: true,
        },
      ],
      modelsListed: true,
      modelsAt: 0,
    });
    // An id with a control character cannot be named as it is: it is left out.
    expect(entry("codex")).toMatchObject({
      models: [
        {
          id: "gpt-a",
          name: "gpt-a name",
          isDefault: true,
          efforts: ["low"],
          defaultEffort: "low",
          fast: true,
        },
      ],
      modelsListed: true,
    });
    expect(claude.state.queries).toBe(1);
    // What a fast turn sends is kept for it, and not shown.
    expect(entry("codex").models[0]).not.toHaveProperty("fastTier");
    const kept = record.view((state) => state.subscriptionState("codex")?.models);
    expect(JSON.parse(kept ?? "[]")[0]).toMatchObject({ id: "gpt-a", fastTier: "priority" });

    // A later start of the engine shows the list kept, before any look of its own.
    const later = createAgentWork({
      record,
      agents: new Map<string, AgentAdapter>([
        ["claude", new ClaudeAdapter({ startProgram: claude.start, run: claude.run })],
      ]),
      env,
      cwd,
      clock,
    });
    onTestFinished(() => later.close());
    const [row] = later.list();
    expect(row).toMatchObject({ agent: "claude", state: "looking", modelsListed: true });
    expect(row?.models.map((each) => each.id)).toEqual(["opus"]);

    // A list that does not come in time is none: the row keeps what the look found. A person's
    // look reads the models again.
    claude.state.models = "never";
    claude.state.waits.length = 0;
    clock.advance(LOOK_AGAIN_MS);
    const looking = call("agents.look");
    await until(() => expect(claude.state.waits).toHaveLength(1));
    for (const wake of claude.state.waits.splice(0)) wake();
    await looking;
    expect(entry("claude")).toMatchObject({ state: "ready", models: [], modelsListed: false });

    // A look whose program gives no list, and one not signed in, each replace it with none.
    claude.state.models = undefined;
    codex.state.signed = "no";
    clock.advance(LOOK_AGAIN_MS);
    await call("agents.look");
    expect(entry("claude")).toMatchObject({ models: [], modelsListed: false });
    expect(entry("codex")).toMatchObject({ models: [], modelsListed: false });
  }, 20_000);
});

describe("when a look reads the models again", () => {
  const OPUS = [{ value: "opus", displayName: "Opus", description: "" }];

  /** Claude Code signed in with a list read by a first look at time 0, and Codex not there. */
  async function read() {
    const set = setUpWork();
    placeProgram(set.folder, "claude");
    set.claude.state.signed = "yes";
    set.claude.state.models = OPUS;
    await set.work.lookAll();
    expect(set.claude.state.queries).toBe(1);
    return set;
  }

  it("keeps the list for a look inside a day with the same version and sign-in", async () => {
    const { work, claude, clock, entry } = await read();
    claude.state.models = [{ value: "sonnet", displayName: "Sonnet", description: "" }];
    clock.advance(FOLLOW_LOOK_MS);
    work.followed();
    await until(() => expect(entry("claude").lookedAt).toBe(FOLLOW_LOOK_MS));
    expect(claude.state.queries).toBe(1);
    expect(entry("claude")).toMatchObject({ state: "ready", modelsListed: true, modelsAt: 0 });
    expect(entry("claude").models.map((each) => each.id)).toEqual(["opus"]);
  });

  it("reads again when the version or the sign-in changed", async () => {
    const { work, claude, clock } = await read();
    claude.state.version = "2.1.400";
    clock.advance(1_000);
    await work.lookAll();
    expect(claude.state.queries).toBe(2);
    claude.state.plan = "pro";
    clock.advance(1_000);
    await work.lookAll();
    expect(claude.state.queries).toBe(3);
    clock.advance(1_000);
    await work.lookAll();
    expect(claude.state.queries).toBe(3);
  });

  it("reads again when a person asks, or the list is older than a day", async () => {
    const { work, claude, clock, call, entry } = await read();
    clock.advance(LOOK_AGAIN_MS);
    await call("agents.look");
    expect(claude.state.queries).toBe(2);
    expect(entry("claude").modelsAt).toBe(LOOK_AGAIN_MS);
    clock.advance(MODELS_KEEP_MS - 1);
    await work.lookAll();
    expect(claude.state.queries).toBe(2);
    clock.advance(1);
    await work.lookAll();
    expect(claude.state.queries).toBe(3);
  });

  it("does not retry a read that gave nothing at the next follow's look, but does when asked", async () => {
    const set = setUpWork();
    placeProgram(set.folder, "claude");
    set.claude.state.signed = "yes";
    await set.work.lookAll();
    expect(set.claude.state.queries).toBe(1);
    // No list read: no time either.
    expect(set.entry("claude")).toMatchObject({ modelsListed: false, modelsAt: null });
    set.clock.advance(FOLLOW_LOOK_MS);
    set.work.followed();
    await until(() => expect(set.entry("claude").lookedAt).toBe(FOLLOW_LOOK_MS));
    expect(set.claude.state.queries).toBe(1);
    set.clock.advance(LOOK_AGAIN_MS);
    await set.call("agents.look");
    expect(set.claude.state.queries).toBe(2);
    // Past the shorter time kept for none, a look reads again by itself.
    set.clock.advance(MODELS_EMPTY_KEEP_MS);
    await set.work.lookAll();
    expect(set.claude.state.queries).toBe(3);
  });

  it("reads once a list this engine kept before it kept the version, then keeps it", async () => {
    const { work, claude, clock, path } = await read();
    const db = new DatabaseSync(path);
    db.exec("UPDATE subscription_state SET models_seen_json = NULL");
    db.close();
    clock.advance(1_000);
    await work.lookAll();
    expect(claude.state.queries).toBe(2);
    clock.advance(1_000);
    await work.lookAll();
    expect(claude.state.queries).toBe(2);
  });
});

describe("the look at the agents' programs", () => {
  it("is looking until the first look ends, then says each agent's state", async () => {
    const { work, folder, claude, codex, entry } = setUpWork();
    expect(work.list().map(({ agent, state }) => ({ agent, state }))).toEqual([
      { agent: "codex", state: "looking" },
      { agent: "claude", state: "looking" },
    ]);
    await work.lookAll();
    expect(entry("claude")).toMatchObject({ state: "not-found", lookedAt: 0 });
    expect(entry("codex")).toMatchObject({ state: "not-found" });
    expect(claude.state.calls).toEqual([]);
    expect(codex.state.launches).toEqual([]);

    placeProgram(folder, "claude");
    placeProgram(folder, "codex");
    await work.lookAll();
    expect(entry("claude").state).toBe("not-signed-in");
    expect(entry("codex").state).toBe("not-signed-in");

    claude.state.signed = "yes";
    codex.state.signed = "yes";
    await work.lookAll();
    expect(entry("claude")).toMatchObject({ state: "ready", plan: "max" });
    expect(entry("codex")).toMatchObject({ state: "ready", plan: "plus" });
    expect(codex.state.stops).toBe(2);
    expect(JSON.stringify(work.list())).not.toContain(PRINTED);
  });

  it("says a signed-out Claude's sign-in can't be reached from this session, on its row and a subscription's, until signed in", async () => {
    const folder = tempDir("agents-path-");
    placeProgram(folder, "claude");
    const cwd = tempDir("engine-home-");
    const record = testRecord(recordPath(), {
      deciders: subscriptionDeciders({ engineHome: cwd }),
    });
    const claude = claudeChecks();
    const clock = countingClock();
    const adapter = new ClaudeAdapter({
      ...claude,
      startProgram: claude.start,
      platform: "darwin",
    });
    const work = createAgentWork({
      record,
      agents: new Map<string, AgentAdapter>([["claude", adapter]]),
      env: { PATH: folder },
      cwd,
      clock,
    });
    onTestFinished(() => work.close());
    const entry = () => work.list().find((each) => each.agent === "claude")!;
    const { receipt } = record.commit({
      id: "add-claude",
      kind: "subscription.add",
      payload: { agent: "claude", name: "Work", home: realpathSync(tempDir("claude-home-")) },
      at: 1,
    });
    const subscription = receipt.made[0] as string;
    const lookAtIt = () =>
      work.callers["agents.look"]!({ subscription }, new AbortController().signal);

    // At the screen, the login keychain is on the list: signed out, as today.
    await work.lookAll();
    expect(entry().state).toBe("not-signed-in");
    expect(entry()).not.toHaveProperty("signedOutBecause");
    expect(claude.state.keychainLists).toBe(1);

    claude.state.keychains = BACKGROUND_KEYCHAINS;
    await work.lookAll();
    expect(entry()).toMatchObject({ state: "not-signed-in", signedOutBecause: "unreachable" });
    expect(await lookAtIt()).toMatchObject({
      value: { subscription, state: "not-signed-in", signedOutBecause: "unreachable" },
    });

    claude.state.signed = "yes";
    clock.advance(LOOK_AGAIN_MS);
    const ready = work.lookAll();
    for (const wake of claude.state.waits.splice(0)) wake();
    await ready;
    expect(entry().state).toBe("ready");
    expect(entry()).not.toHaveProperty("signedOutBecause");
    const signedIn = await lookAtIt();
    expect(signedIn).toMatchObject({ value: { state: "ready" } });
    expect(signedIn).not.toHaveProperty("value.signedOutBecause");
    expect(claude.state.keychainLists).toBe(3);
  });

  it("asks each check of the program found, in the engine's folder, with the given environment", async () => {
    const { work, folder, cwd, env, claude, codex } = setUpWork();
    const claudePath = placeProgram(folder, "claude");
    const codexPath = placeProgram(folder, "codex");
    await work.lookAll();
    expect(claude.state.calls.map(({ command, args }) => [command, ...args])).toEqual([
      [claudePath, "--version"],
      [claudePath, "auth", "status", "--json"],
    ]);
    expect(claude.state.calls[0]).toMatchObject({ cwd, env });
    expect(codex.state.launches).toEqual([{ command: codexPath, args: ["app-server"], cwd, env }]);
  });

  it("ends a slow check at its deadline as unchecked, offering neither install nor sign-in", async () => {
    const { work, folder, claude, codex, clock, entry } = setUpWork();
    placeProgram(folder, "claude");
    placeProgram(folder, "codex");
    claude.state.signed = "slow";
    codex.state.signed = "slow";
    const looked = work.lookAll();
    await until(() => expect(codex.state.launches).toHaveLength(1));
    await until(() => expect(claude.state.calls).toHaveLength(2));
    expect(entry("claude").state).toBe("looking");
    clock.advance(LOOK_DEADLINE_MS);
    await looked;
    for (const agent of ["claude", "codex"]) {
      expect(entry(agent)).toMatchObject({
        state: "unchecked",
        canInstall: false,
        canSignIn: false,
      });
    }
  });

  it("answers agents.look with the list, and nothing a check printed", async () => {
    const { folder, claude, call } = setUpWork();
    placeProgram(folder, "claude");
    claude.state.signed = "yes";
    const answer = await call("agents.look");
    expect(answer).toMatchObject({
      value: {
        agents: [
          {
            agent: "codex",
            state: "not-found",
            canInstall: true,
            canSignIn: true,
            installCommand: CODEX_LINE,
            signInCommand: "codex login",
            installing: false,
            signingIn: false,
            lastSignIn: null,
          },
          {
            agent: "claude",
            state: "ready",
            plan: "max",
            installCommand: CLAUDE_LINE,
            signInCommand: "claude auth login",
          },
        ],
      },
    });
    expect(JSON.stringify(answer)).not.toContain(PRINTED);
  });

  it("looks at a named subscription on its own home, as a session is started", async () => {
    const { folder, claude, codex, call, addSubscription } = setUpWork();
    placeProgram(folder, "claude");
    placeProgram(folder, "codex");
    const claudeWork = addSubscription("claude");
    const codexWork = addSubscription("codex");
    claude.state.signed = "yes";
    expect(await call("agents.look", { subscription: claudeWork.id })).toEqual({
      value: {
        subscription: claudeWork.id,
        agent: "claude",
        state: "ready",
        plan: "max",
        models: [],
        modelsListed: false,
        modelsAt: null,
        signingIn: false,
        lastSignIn: null,
      },
    });
    expect(claude.state.calls.at(-1)?.env).toEqual({
      PATH: folder,
      [MARKER]: "from-the-engine",
      CLAUDE_CONFIG_DIR: claudeWork.home,
    });
    expect(await call("agents.look", { subscription: codexWork.id })).toMatchObject({
      value: { state: "not-signed-in" },
    });
    expect(codex.state.launches.at(-1)).toMatchObject({
      env: { PATH: folder, CODEX_HOME: codexWork.home },
    });
    expect(await call("agents.look", { subscription: "nobody" })).toEqual({
      refused: "That subscription does not exist.",
    });
  });

  it("neither looks at nor signs in a subscription whose folder is another inode", async () => {
    const { folder, claude, call, addSubscription, record, path, stand } = setUpWork();
    placeProgram(folder, "claude");
    claude.state.signed = "yes";
    const work = addSubscription("claude");
    const changed = () =>
      record.shell().subscriptions.find((each) => each.id === work.id)?.homeChanged;
    const found = statSync(work.home, { bigint: true });
    const birth = found.birthtimeNs === found.ctimeNs ? 0n : found.birthtimeNs;
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    db.prepare("UPDATE subscriptions SET home_identity = ? WHERE id = ?").run(
      `${found.ino + 1n}:${birth}`,
      work.id,
    );
    const calls = claude.state.calls.length;
    const refused = {
      refused: "Claude Code\u00a0·\u00a0Work's folder has moved or changed.",
    };
    expect(refused.refused).toBe(homeChangedLine("Claude Code\u00a0·\u00a0Work"));
    expect(await call("agents.look", { subscription: work.id })).toEqual(refused);
    expect(await call("agent.sign-in", { subscription: work.id })).toEqual(refused);
    expect(claude.state.calls).toHaveLength(calls);
    expect(stand.launches).toEqual([]);
    expect(changed()).toBe(true);

    const { receipt } = record.commit({
      id: "confirm",
      kind: "subscription.home.confirm",
      payload: { subscriptionId: work.id },
      at: 2,
    });
    expect(receipt.status).toBe("accepted");
    expect(changed()).toBe(false);
    expect(await call("agents.look", { subscription: work.id })).toMatchObject({
      value: { state: "ready" },
    });
  });

  it("finds a program put in an installer's folder after the engine started", async () => {
    const home = tempDir("person-");
    const env = ownEnvironment({ PATH: "", HOME: home }, "darwin", home);
    const { work, entry } = setUpWork({ env });
    await work.lookAll();
    expect(entry("claude").state).toBe("not-found");
    for (const folder of env.PATH!.split(":")) {
      mkdirSync(folder, { recursive: true });
      placeProgram(folder, "claude");
      await work.lookAll();
      expect(entry("claude").state, folder).toBe("not-signed-in");
      rmSync(folder, { recursive: true });
      await work.lookAll();
      expect(entry("claude").state, folder).toBe("not-found");
    }
  });
});

describe("an install", () => {
  /** An installer's variables: the system's folders, then the person's own `~/.local/bin`, last. */
  const fixed = (home: string) => ({
    HOME: home,
    LANG: "en_US.UTF-8",
    PATH: `/usr/bin:/bin:/usr/sbin:/sbin:${home}/.local/bin`,
  });

  it("fetches the maker's installer into a private folder and starts it under the shared lock", async () => {
    const { folder, home, stand, fetcher, call, entry, lockFile, records, attempts } = setUpWork();
    const installing = call("agent.install", { agent: "claude" });
    await until(() => expect(stand.children).toHaveLength(1));
    const launch = stand.launches[0]!;
    const script = launch.args[6]!;
    expect(launch).toEqual({
      command: "/usr/bin/lockf",
      args: ["-k", "-s", "-t", "0", lockFile("claude"), "/bin/bash", script],
      cwd: dirname(script),
      env: fixed(home),
    });
    expect(JSON.stringify(launch)).not.toContain(MARKER);
    expect(fetcher.asked).toEqual(["https://claude.ai/install.sh"]);
    expect(statSync(dirname(script)).mode & 0o777).toBe(0o700);
    expect(statSync(script).mode & 0o777).toBe(0o600);
    expect(new Uint8Array(readFileSync(script))).toEqual(SCRIPT);
    expect(records("claude").names()).toHaveLength(1);
    expect(entry("claude").installing).toBe(true);
    placeProgram(folder, "claude");
    stand.children[0]!.exit(0);
    expect(await installing).toEqual({ value: { result: "installed" } });
    expect(entry("claude")).toMatchObject({ installing: false, state: "not-signed-in" });
    // The attempt's folder and its start record go once it has ended.
    expect(attempts()).toEqual([]);
    expect(records("claude").names()).toEqual([]);
  });

  /** Claude Code's installer ends well, and the look after it has ended too. */
  const endedWell = async (
    { clock, entry }: Pick<ReturnType<typeof setUpWork>, "clock" | "entry">,
    installer: { exit(code: number): void },
  ) => {
    clock.advance(1);
    installer.exit(0);
    await until(() => expect(entry("claude").lookedAt).toBe(clock.now()));
  };

  /** An install whose looks answer what `looks.now` says, each once `looks.gate` settles. */
  const steered = () => {
    const looks = {
      now: { found: false } as AgentLook,
      gate: undefined as Promise<void> | undefined,
      begun: 0,
    };
    const adapter = {
      kind: "claude",
      async look() {
        const { now, gate } = looks;
        looks.begun += 1;
        await gate;
        return now;
      },
    } as unknown as AgentAdapter;
    return { ...setUpWork({ agents: new Map([["claude", adapter]]) }), looks };
  };

  it("#5785: a look that began before the installer's end never answers for the time after it", async () => {
    // Its end, one that can't be told from the lock tool's own, and none in time.
    for (const [code, value] of [
      [0, { result: "installed" }],
      [LOCK_BUSY, { result: "failed", reason: "busy" }],
      [undefined, { result: "failed", reason: "timed-out" }],
    ] as const) {
      const { looks, stand, clock, call, entry } = steered();
      const installing = call("agent.install", { agent: "claude" });
      await until(() => expect(stand.children).toHaveLength(1));
      // Someone presses Check again while the installer runs: that look finds nothing yet.
      const gate = Promise.withResolvers<void>();
      looks.gate = gate.promise;
      const before = call("agents.look", { subscription: "claude", fresh: true });
      await until(() => expect(looks.begun).toBe(3));
      looks.now = { found: true, signedIn: true };
      looks.gate = undefined;
      if (code === undefined) clock.advance(INSTALL_LIMIT_MS);
      else stand.children[0]!.exit(code);
      await until(() => expect(entry("claude").installing).toBe(false));
      gate.resolve();
      expect(await before).toMatchObject({ value: { state: "not-found" } });
      expect(await installing).toEqual({ value });
      expect(looks.begun).toBe(4);
      expect(entry("claude").state).toBe("ready");
    }
  });

  it("#5785: a program that is there but can't be looked at yet is installed, not missing", async () => {
    const { looks, stand, call, entry, work } = steered();
    const installing = call("agent.install", { agent: "claude" });
    await until(() => expect(stand.children).toHaveLength(1));
    looks.now = COULD_NOT_LOOK;
    stand.children[0]!.exit(0);
    expect(await installing).toEqual({ value: { result: "installed" } });
    expect(entry("claude")).toMatchObject({
      state: "unchecked",
      checkFailed: "could-not-look",
      canInstall: false,
    });
    looks.now = { found: true, signedIn: true };
    await work.lookAll();
    expect(entry("claude").state).toBe("ready");
  });

  it("#5658: goes look, fetch, look, start, look, and a look that began before the installer's end never answers after it", async () => {
    const steps: string[] = [];
    const looks = {
      now: { found: false } as AgentLook,
      /** When set, a look that begins answers once it settles. */
      gate: undefined as Promise<void> | undefined,
    };
    const adapter: AgentAdapter = {
      kind: "claude",
      capabilities: () => new ClaudeAdapter({}).capabilities(),
      openSession: () => Promise.reject(new Error("no session here")),
      async look() {
        const { now, gate } = looks;
        steps.push("look");
        await gate;
        return now;
      },
    };
    const ends = Promise.withResolvers<SetUpEnd>();
    const { fetcher, call, attempts } = setUpWork({
      agents: new Map([["claude", adapter]]),
      start: () => {
        steps.push("start");
        return { exited: ends.promise, end: async () => {} };
      },
    });
    fetcher.answer = () => {
      steps.push("fetch");
      return answer(200, [SCRIPT]);
    };
    const installing = call("agent.install", { agent: "claude" });
    await until(() => expect(steps).toEqual(["look", "fetch", "look", "start"]));
    // Someone presses Check again while the installer runs: that look finds nothing yet.
    const gate = Promise.withResolvers<void>();
    looks.gate = gate.promise;
    const before = call("agents.look", { subscription: "claude", fresh: true });
    await until(() => expect(steps).toHaveLength(5));
    looks.now = { found: true, signedIn: true };
    looks.gate = undefined;
    ends.resolve({ code: 0, signal: null, started: true });
    // The attempt's folder goes as the end is taken, before the look after it.
    await until(() => expect(attempts()).toEqual([]));
    gate.resolve();
    expect(await before).toMatchObject({ value: { state: "not-found" } });
    expect(await installing).toEqual({ value: { result: "installed" } });
    expect(steps).toEqual(["look", "fetch", "look", "start", "look", "look"]);
  });

  it("#5785: a look after the installer's end that doesn't finish never says the program is missing", async () => {
    for (const checkFailed of ["timed-out", "failed"] as const) {
      const { looks, stand, clock, call, entry, work } = steered();
      const installing = call("agent.install", { agent: "claude" });
      await until(() => expect(stand.children).toHaveLength(1));
      const gate = Promise.withResolvers<void>();
      looks.now = { found: true, signedIn: true };
      looks.gate = gate.promise;
      stand.children[0]!.exit(0);
      await until(() => expect(looks.begun).toBe(3));
      if (checkFailed === "failed") gate.reject(new Error("The program could not be started."));
      else clock.advance(LOOK_DEADLINE_MS);
      expect(await installing).toEqual({ value: { result: "installed" } });
      const unchecked = { state: "unchecked", checkFailed, canInstall: false };
      expect(entry("claude")).toMatchObject(unchecked);
      // Nor does the next one that doesn't finish.
      looks.gate = Promise.reject(new Error("The program could not be started."));
      looks.gate.catch(() => undefined);
      await work.lookAll();
      expect(entry("claude")).toMatchObject({ ...unchecked, checkFailed: "failed" });
      looks.gate = undefined;
      await work.lookAll();
      expect(entry("claude").state).toBe("ready");
    }
  });

  it("#5785: a program that shows up a moment after its installer's end is installed", async () => {
    const { looks, stand, clock, call, entry } = steered();
    // Two windows, one press each: both get the one install's answer.
    const presses = [1, 2].map(() => call("agent.install", { agent: "claude" }));
    await until(() => expect(stand.children).toHaveLength(1));
    await endedWell({ clock, entry }, stand.children[0]!);
    // Its row goes on saying that the engine looks.
    expect(entry("claude")).toMatchObject({ state: "not-found", installStep: "check" });
    looks.now = { found: true, signedIn: false };
    clock.advance(INSTALL_SETTLE_MS);
    for (const press of presses) expect(await press).toEqual({ value: { result: "installed" } });
    expect(entry("claude").state).toBe("not-signed-in");
    expect(stand.children).toHaveLength(1);
  });

  it("#5785: a program that never shows up is looked for once more, and then said to be missing", async () => {
    const { looks, stand, clock, call, entry } = steered();
    const installing = call("agent.install", { agent: "claude" });
    await until(() => expect(stand.children).toHaveLength(1));
    await endedWell({ clock, entry }, stand.children[0]!);
    // A second end of the same installer changes nothing.
    stand.children[0]!.exit(0);
    clock.advance(INSTALL_SETTLE_MS);
    expect(await installing).toEqual({
      value: { result: "failed", reason: "still-not-found" },
    });
    clock.advance(INSTALL_LIMIT_MS);
    expect(looks.begun).toBe(4);
    expect(entry("claude")).toMatchObject({ state: "not-found", canInstall: true });
  });

  it("#5785: an engine that closes while it waits to look once more ends the wait", async () => {
    const { looks, stand, clock, call, entry, work } = steered();
    const installing = call("agent.install", { agent: "claude" });
    await until(() => expect(stand.children).toHaveLength(1));
    await endedWell({ clock, entry }, stand.children[0]!);
    await work.close();
    expect(await installing).toHaveProperty("refused");
    expect(looks.begun).toBe(3);
  });

  it("gives Codex's installer its own address, lock and one variable", async () => {
    const { home, stand, fetcher, call, lockFile } = setUpWork();
    void call("agent.install", { agent: "codex" });
    await until(() => expect(stand.children).toHaveLength(1));
    expect(fetcher.asked).toEqual(["https://chatgpt.com/codex/install.sh"]);
    expect(stand.launches[0]).toMatchObject({
      args: expect.arrayContaining([lockFile("codex")]),
      env: { ...fixed(home), CODEX_NON_INTERACTIVE: "1" },
    });
    expect(lockFile("codex")).not.toBe(lockFile("claude"));
    stand.children[0]!.exit(0);
  });

  it("follows Codex's address to the host that serves its installer", async () => {
    const { stand, fetcher, call } = setUpWork();
    fetcher.answer = (url) =>
      url.hostname === "chatgpt.com"
        ? answer(302, [], "https://releases.openai.com/codex/install.sh")
        : answer(200, [SCRIPT]);
    void call("agent.install", { agent: "codex" });
    await until(() => expect(stand.children).toHaveLength(1));
    expect(fetcher.asked).toEqual([
      "https://chatgpt.com/codex/install.sh",
      "https://releases.openai.com/codex/install.sh",
    ]);
    stand.children[0]!.exit(0);
  });

  it("follows a redirect only to the maker's own hosts, and runs nothing after a refused one", async () => {
    const { stand, fetcher, call, attempts } = setUpWork();
    fetcher.answer = (url) =>
      url.hostname === "claude.ai"
        ? answer(302, [], "https://downloads.claude.ai/install.sh")
        : url.hostname === "downloads.claude.ai"
          ? answer(302, [], "https://elsewhere.example/install.sh")
          : answer(200, [SCRIPT]);
    expect(await call("agent.install", { agent: "claude" })).toEqual({
      value: { result: "failed", reason: "download-failed" },
    });
    expect(fetcher.asked).toEqual([
      "https://claude.ai/install.sh",
      "https://downloads.claude.ai/install.sh",
    ]);
    expect(stand.launches).toEqual([]);
    expect(attempts()).toEqual([]);
  });

  it("#5467: takes GitHub Copilot's installer only from GitHub's own repository for it, and starts nothing after any other address", async () => {
    offerUnreleased(true);
    onTestFinished(() => offerUnreleased(false));
    const { stand, fetcher, call, attempts } = setUpWork({
      agents: new Map<string, AgentAdapter>([
        ["copilot", new AcpAdapter({ agent: COPILOT, version: "0.0.0" })],
      ]),
    });
    const raw = "https://raw.githubusercontent.com";
    const own = `${raw}/github/copilot-cli/refs/heads/main/install.sh`;
    for (const to of [
      `${raw}/someone/copilot-cli/refs/heads/main/install.sh`,
      `${raw}/github/another/refs/heads/main/install.sh`,
      `${raw}/github/copilot-cli-other/refs/heads/main/install.sh`,
      `${raw}/github/copilot-cli`,
      `${raw}/GitHub/copilot-cli/refs/heads/main/install.sh`,
      `${raw}/github/Copilot-CLI/refs/heads/main/install.sh`,
      `${raw}/github/copilot-cli/refs/pull/1/head/install.sh`,
      `${raw}/github/copilot-cli/0123456789abcdef0123456789abcdef01234567/install.sh`,
      `${raw}/github/copilot-cli/refs/heads/../../../../someone/copilot-cli/install.sh`,
      `${raw}/github/copilot-cli/refs/heads/%2e%2e/%2E%2E/pull/1/head/install.sh`,
      `${raw}/github/copilot-cli/refs/heads/..%2f..%2fpull/1/head/install.sh`,
      `${raw}/github/copilot-cli/refs/heads/..%5c..%5cpull/1/head/install.sh`,
      `${raw}/github/copilot-cli/refs/heads/..\\..\\pull\\1\\head\\install.sh`,
      `${raw}//github/copilot-cli/refs/heads/main/install.sh`,
      "https://gist.githubusercontent.com/github/copilot-cli/refs/heads/main/install.sh",
    ]) {
      // From the short address, and from the script's own.
      for (const from of ["https://gh.io/copilot-install", own]) {
        fetcher.asked.length = 0;
        fetcher.answer = (url) => {
          if (url.href === from) return answer(302, [], to);
          return url.hostname === "gh.io" ? answer(301, [], own) : answer(200, [SCRIPT]);
        };
        expect([to, await call("agent.install", { agent: "copilot" })]).toEqual([
          to,
          { value: { result: "failed", reason: "download-failed" } },
        ]);
        expect(fetcher.asked.at(-1)).toBe(from);
      }
    }
    expect(stand.launches).toEqual([]);
    expect(attempts()).toEqual([]);

    fetcher.asked.length = 0;
    fetcher.answer = (url) =>
      url.hostname === "gh.io" ? answer(301, [], own) : answer(200, [SCRIPT]);
    const installing = call("agent.install", { agent: "copilot" });
    await until(() => expect(stand.children).toHaveLength(1));
    expect(fetcher.asked).toEqual(["https://gh.io/copilot-install", own]);
    stand.children[0]!.exit(1);
    await installing;
  });

  it("#5467: takes OpenCode's installer only from its own address and its maker's own repository", async () => {
    const raw = "https://raw.githubusercontent.com";
    const own = `${raw}/anomalyco/opencode/refs/heads/dev/install`;
    const from = (to: string) =>
      fetchInstaller(
        INSTALLERS.opencode!,
        () => () => {},
        async (url) =>
          url.href === "https://opencode.ai/install" ? answer(302, [], to) : answer(200, [SCRIPT]),
      );
    await expect(from(own)).resolves.toEqual(new Uint8Array(SCRIPT));
    for (const to of [
      `${raw}/someone/opencode/refs/heads/dev/install`,
      `${raw}/anomalyco/another/refs/heads/dev/install`,
      `${raw}/anomalyco/opencode/0123456789abcdef0123456789abcdef01234567/install`,
      `${raw}/anomalyco/opencode/refs/pull/1/head/install`,
      "https://opencode.ai.example/install",
    ])
      await expect(from(to), to).rejects.toThrow("refusing to fetch");
  });

  it("#5467: holds an installer's first address to its path too", async () => {
    const at = (path: string) =>
      fetchInstaller(
        {
          ...INSTALLERS.copilot!,
          url: `https://host.example${path}`,
          hosts: ["host.example/own/"],
        },
        () => () => {},
        async () => answer(200, [SCRIPT]),
      );
    await expect(at("/own/install.sh")).resolves.toEqual(new Uint8Array(SCRIPT));
    for (const path of ["/other/install.sh", "/own", "/own/%2f/install.sh"])
      await expect(at(path)).rejects.toThrow("refusing to fetch");
  });

  it("refuses a home that can't go on an installer's PATH, before anything is fetched", async () => {
    for (const home of ["/people/some:one", "people/someone"]) {
      const { stand, fetcher, call } = setUpWork({ home });
      expect(await call("agent.install", { agent: "codex" })).toEqual({
        refused: `The home folder ${JSON.stringify(home)} can't be put on an installer's PATH: it must be absolute and hold no ":".`,
      });
      expect(fetcher.asked).toEqual([]);
      expect(stand.launches).toEqual([]);
    }
  });

  it("refuses for Claude Code the host Codex's installer is served from, and a host with a trailing dot", async () => {
    const { stand, fetcher, call } = setUpWork();
    fetcher.answer = (url) =>
      url.hostname === "claude.ai"
        ? answer(302, [], "https://releases.openai.com/codex/install.sh")
        : answer(200, [SCRIPT]);
    expect(await call("agent.install", { agent: "claude" })).toEqual({
      value: { result: "failed", reason: "download-failed" },
    });
    expect(fetcher.asked).toEqual(["https://claude.ai/install.sh"]);
    const dotted = {
      claude: "https://downloads.claude.ai./install.sh",
      codex: "https://releases.openai.com./codex/install.sh",
    } as const;
    for (const agent of ["claude", "codex"] as const) {
      fetcher.asked.length = 0;
      fetcher.answer = (url) =>
        url.hostname.endsWith(".") ? answer(200, [SCRIPT]) : answer(302, [], dotted[agent]);
      expect(await call("agent.install", { agent })).toEqual({
        value: { result: "failed", reason: "download-failed" },
      });
      expect(fetcher.asked).toEqual([INSTALLERS[agent]!.url]);
    }
    expect(stand.launches).toEqual([]);
  });

  it("takes an installer of 256 KiB, a good way past the largest seen", async () => {
    expect(INSTALLER_MAX_BYTES).toBe(256 * 1024);
    const { stand, fetcher, call } = setUpWork();
    fetcher.answer = () => answer(200, [new Uint8Array(INSTALLER_MAX_BYTES)]);
    void call("agent.install", { agent: "codex" });
    await until(() => expect(stand.children).toHaveLength(1));
    stand.children[0]!.exit(0);
  });

  it("refuses an installer larger than the cap, and one that does not come in time", async () => {
    const { stand, fetcher, clock, call } = setUpWork();
    fetcher.answer = () => answer(200, [new Uint8Array(INSTALLER_MAX_BYTES), new Uint8Array(1)]);
    expect(await call("agent.install", { agent: "claude" })).toEqual({
      value: { result: "failed", reason: "download-failed" },
    });
    fetcher.answer = () => "slow";
    const slow = call("agent.install", { agent: "claude" });
    await until(() => expect(fetcher.asked).toHaveLength(2));
    clock.advance(INSTALLER_FETCH_MS);
    expect(await slow).toEqual({ value: { result: "failed", reason: "download-failed" } });
    expect(stand.launches).toEqual([]);
  });

  it("starts nothing for a program that is there", async () => {
    const { folder, stand, fetcher, call } = setUpWork();
    placeProgram(folder, "codex");
    expect(await call("agent.install", { agent: "codex" })).toEqual({
      value: { result: "already" },
    });
    expect(fetcher.asked).toEqual([]);
    expect(stand.launches).toEqual([]);
  });

  it("gives a second call the first one's answer and starts nothing more", async () => {
    const { folder, stand, call } = setUpWork();
    const first = call("agent.install", { agent: "codex" });
    await until(() => expect(stand.children).toHaveLength(1));
    const second = call("agent.install", { agent: "codex" });
    placeProgram(folder, "codex");
    stand.children[0]!.exit(0);
    expect(await first).toEqual({ value: { result: "installed" } });
    expect(await second).toEqual({ value: { result: "installed" } });
    expect(stand.launches).toHaveLength(1);
  });

  it("is busy, and starts nothing, while another copy's start is on record", async () => {
    const work = setUpWork();
    const { stand, fetcher, call, records } = work;
    const { clock } = work;
    expect(records("claude").reserve(clock.now())).not.toBeNull();
    expect(await call("agent.install", { agent: "claude" })).toEqual({
      value: { result: "failed", reason: "busy" },
    });
    expect(fetcher.asked).toEqual([]);
    expect(stand.launches).toEqual([]);
  });

  it("clears the start records once a look finds the program", async () => {
    const { work, folder, records } = setUpWork();
    records("codex").reserve(0);
    await work.lookAll();
    expect(records("codex").names()).toHaveLength(1);
    placeProgram(folder, "codex");
    await work.lookAll();
    expect(records("codex").names()).toEqual([]);
  });

  it("is busy when the lock is held elsewhere, and keeps its record as the desktop does", async () => {
    const { stand, call, records } = setUpWork();
    const held = call("agent.install", { agent: "claude" });
    await until(() => expect(stand.children).toHaveLength(1));
    stand.children[0]!.exit(LOCK_BUSY);
    expect(await held).toEqual({ value: { result: "failed", reason: "busy" } });
    // An end that can't be told from the lock tool's own fails closed: nothing else starts.
    expect(records("claude").names()).toHaveLength(1);
    expect(await call("agent.install", { agent: "claude" })).toEqual({
      value: { result: "failed", reason: "busy" },
    });
    expect(stand.launches).toHaveLength(1);
  });

  it("says why it failed, with nothing the installer printed", async () => {
    const { stand, clock, call, entry, attempts } = setUpWork();
    const errored = call("agent.install", { agent: "claude" });
    await until(() => expect(stand.children).toHaveLength(1));
    stand.children[0]!.exit(1);
    expect(await errored).toEqual({ value: { result: "failed", reason: "installer-failed" } });

    const missing = call("agent.install", { agent: "claude" });
    await until(() => expect(stand.children).toHaveLength(2));
    await endedWell({ clock, entry }, stand.children[1]!);
    clock.advance(INSTALL_SETTLE_MS);
    expect(await missing).toEqual({ value: { result: "failed", reason: "still-not-found" } });
    expect(attempts()).toEqual([]);

    const late = call("agent.install", { agent: "claude" });
    await until(() => expect(stand.children).toHaveLength(3));
    clock.advance(INSTALL_LIMIT_MS);
    expect(await late).toEqual({ value: { result: "failed", reason: "timed-out" } });
    // The engine stops waiting and ends nothing.
    expect(stand.children.map((child) => child.ends)).toEqual([0, 0, 0]);
  });

  it("starts nothing without a usable lock tool", async () => {
    const work = setUpWork();
    const refused = createAgentWork({
      record: testRecord(recordPath()),
      agents: new Map<string, AgentAdapter>([["claude", new ClaudeAdapter()]]),
      env: { PATH: tempDir("empty-") },
      cwd: work.cwd,
      clock: work.clock,
      setUp: { start: work.stand.start, platform: "darwin", home: work.home, canRun: () => false },
    });
    onTestFinished(() => refused.close());
    expect(
      await refused.callers["agent.install"]!({ agent: "claude" }, new AbortController().signal),
    ).toEqual({ value: { result: "failed", reason: "cannot-start" } });
    expect(work.stand.launches).toEqual([]);
  });

  it("#5429: on Linux runs under flock, its lock and start records in the person's state folder", async () => {
    const work = setUpWork({ platform: "linux" });
    const { folder, home, stand, fetcher, call, entry, lockFile, records, attempts } = work;
    for (const [at, agent] of (["claude", "codex"] as const).entries()) {
      expect(entry(agent).canInstall).toBe(true);
      const installing = call("agent.install", { agent });
      await until(() => expect(stand.children).toHaveLength(at + 1));
      const launch = stand.launches[at]!;
      const script = launch.args[5]!;
      const lock = join(
        home,
        ".local",
        "state",
        "clawtrate",
        `${agent === "claude" ? "claude-code" : "codex"}-install.lock`,
      );
      expect(launch).toEqual({
        command: "/usr/bin/flock",
        args: ["-n", "-E", "75", lock, "/bin/bash", script],
        cwd: dirname(script),
        env: { ...fixed(home), ...INSTALLERS[agent]!.env },
      });
      expect(fetcher.asked[at]).toBe(INSTALLERS[agent]!.url);
      expect(lockFile(agent)).toBe(lock);
      expect(statSync(dirname(lock)).mode & 0o777).toBe(0o700);
      expect(statSync(lock).mode & 0o777).toBe(0o600);
      expect(records(agent).names()).toHaveLength(1);
      placeProgram(folder, agent);
      stand.children[at]!.exit(0);
      expect(await installing).toEqual({ value: { result: "installed" } });
      expect(records(agent).names()).toEqual([]);
      expect(attempts()).toEqual([]);
    }
    expect(existsSync(join(home, "Library"))).toBe(false);
  });

  it("#5429: on Linux is busy when the lock is held elsewhere, and keeps its record", async () => {
    const { stand, call, records } = setUpWork({ platform: "linux" });
    const held = call("agent.install", { agent: "claude" });
    await until(() => expect(stand.children).toHaveLength(1));
    stand.children[0]!.exit(LOCK_BUSY);
    expect(await held).toEqual({ value: { result: "failed", reason: "busy" } });
    expect(records("claude").names()).toHaveLength(1);
  });

  it("#5429: on Linux, one whose installer was ended can be tried again at once: the lock says whether it still runs", async () => {
    const { stand, call, records, attempts } = setUpWork({ platform: "linux" });
    // 137: ended by the system for want of memory, say. 70 and 71 are the script's own there.
    for (const [at, code] of [137, 143, 70].entries()) {
      const ended = call("agent.install", { agent: "claude" });
      await until(() => expect(stand.children).toHaveLength(at + 1));
      stand.children[at]!.exit(code);
      expect(await ended).toEqual({ value: { result: "failed", reason: "installer-failed" } });
      expect(records("claude").names()).toEqual([]);
      expect(attempts()).toEqual([]);
    }
  });

  it("#5429: on Linux, an installer that ends with an error leaves no start on record, and a second press starts it again", async () => {
    const work = setUpWork({ platform: "linux" });
    const { folder, stand, fetcher, call, records, attempts } = work;
    for (const [at, agent] of (["claude", "codex"] as const).entries()) {
      const first = call("agent.install", { agent });
      await until(() => expect(stand.children).toHaveLength(2 * at + 1));
      expect(records(agent).names()).toHaveLength(1);
      stand.children[2 * at]!.exit(1);
      expect(await first).toEqual({ value: { result: "failed", reason: "installer-failed" } });
      expect(records(agent).names()).toEqual([]);
      expect(attempts()).toEqual([]);

      // At once, with no wait: its own installer, fetched anew.
      const second = call("agent.install", { agent });
      await until(() => expect(stand.children).toHaveLength(2 * at + 2));
      const launch = stand.launches[2 * at + 1]!;
      expect(launch.command).toBe("/usr/bin/flock");
      expect(launch.args.at(-1)).toMatch(/\/attempt-[a-z]+-[A-Za-z0-9]{6}\/install\.sh$/);
      expect(launch.args.at(-1)).not.toBe(stand.launches[2 * at]!.args.at(-1));
      expect(fetcher.asked).toHaveLength(2 * at + 2);
      placeProgram(folder, agent);
      stand.children[2 * at + 1]!.exit(0);
      expect(await second).toEqual({ value: { result: "installed" } });
      expect(records(agent).names()).toEqual([]);
    }
  });

  /** The try of `agent`'s lock alone, as it is started without a scope. */
  const tryOf = ({ home, lockFile }: ReturnType<typeof setUpWork>, agent: "claude" | "codex") => ({
    command: "/usr/bin/flock",
    args: ["-n", "-E", "75", lockFile(agent), "/bin/bash", "-c", "exit 0"],
    cwd: dirname(lockFile(agent)),
    env: { HOME: home, LANG: "en_US.UTF-8", PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
  });
  const busy = { value: { result: "failed", reason: "busy" } };

  it("#5459: on Linux, a start on record whose lock is free did not finish, however young: the row says so, a bot's request too, and a person's press goes on", async () => {
    const work = setUpWork({ platform: "linux" });
    const { stand, fetcher, clock, call, entry, records, byBot } = work;
    const ended = records("claude").reserve(clock.now())!;
    await call("agents.look", { agent: "claude" });
    expect(entry("claude")).toMatchObject({ installing: false, installUnfinished: true });
    expect(await byBot("claude")).toEqual({ value: { result: "failed", reason: "unfinished" } });
    expect(fetcher.asked).toEqual([]);

    const pressed = call("agent.install", { agent: "claude" });
    await until(() => expect(stand.children).toHaveLength(1));
    for (const each of stand.lock.tries) expect(each).toEqual(tryOf(work, "claude"));
    expect(stand.launches[0]!.args.at(-1)).toMatch(/install\.sh$/);
    expect(records("claude").names()).toHaveLength(1);
    expect(records("claude").names()).not.toContain(ended.name);
    stand.children[0]!.exit(1);
    expect(await pressed).toEqual({ value: { result: "failed", reason: "installer-failed" } });
    expect(records("claude").names()).toEqual([]);
  });

  it("#5459: on Linux, a held lock is busy whether or not a start is on record, and one that can't be tried starts nothing: nothing is fetched", async () => {
    const { stand, fetcher, clock, call, records } = setUpWork({ platform: "linux" });
    const press = () => call("agent.install", { agent: "codex" });
    for (const [code, reason] of [
      [LOCK_BUSY, "busy"],
      [66, "cannot-start"],
      [null, "cannot-start"],
    ] as const) {
      stand.lock.says = () => code;
      expect(await press()).toEqual({ value: { result: "failed", reason } });
    }
    expect(stand.lock.waits).toEqual([]);
    const running = records("codex").reserve(clock.now())!;
    stand.lock.says = () => LOCK_BUSY;
    expect(await press()).toEqual(busy);
    expect(fetcher.asked).toEqual([]);
    expect(stand.launches).toEqual([]);
    expect(records("codex").names()).toEqual([running.name]);
  });

  describe("#5459: in a scope of its own on Linux", () => {
    const SCOPE = ["--user", "--scope", "--collect", "--quiet", "--"];
    const scopedOf = ({ command, args, env, ...rest }: ProgramLaunch): ProgramLaunch => ({
      command: "/usr/bin/systemd-run",
      args: [...SCOPE, command, ...args],
      env: { ...env, XDG_RUNTIME_DIR: `/run/user/${process.getuid!()}` },
      ...rest,
    });

    it("#5459: the lock is tried and the installer started by the same command, with the person's own runtime folder and never one from the engine's environment", async () => {
      vi.stubEnv("XDG_RUNTIME_DIR", "/run/user/4242");
      onTestFinished(() => void vi.unstubAllEnvs());
      const env = { PATH: tempDir("path-"), XDG_RUNTIME_DIR: "/run/user/4242" };
      const work = setUpWork({ platform: "linux", ownRuntime: () => true, env });
      const { home, stand, call, lockFile, records, attempts } = work;
      const installing = call("agent.install", { agent: "codex" });
      await until(() => expect(stand.children).toHaveLength(1));
      expect(stand.lock.tries).toEqual([scopedOf(tryOf(work, "codex"))]);
      const script = stand.launches[0]!.args.at(-1)!;
      expect(stand.launches[0]).toEqual(
        scopedOf({
          command: "/usr/bin/flock",
          args: ["-n", "-E", "75", lockFile("codex"), "/bin/bash", script],
          cwd: dirname(script),
          env: { ...fixed(home), ...INSTALLERS.codex!.env },
        }),
      );
      // Its ends are the installer's own, as without a scope.
      stand.children[0]!.exit(143);
      expect(await installing).toEqual({ value: { result: "failed", reason: "installer-failed" } });
      expect(records("codex").names()).toEqual([]);
      expect(attempts()).toEqual([]);
    });

    it("#5459: without one where systemd-run isn't there, the runtime folder isn't the person's own, or no scope can be made", async () => {
      const plain = async (options: Parameters<typeof setUpWork>[0], tries: number) => {
        const work = setUpWork({ platform: "linux", ownRuntime: () => true, ...options });
        // As systemd-run ends when no service manager answers.
        work.stand.lock.says = (scoped) => (scoped ? 1 : 0);
        const installing = work.call("agent.install", { agent: "claude" });
        await until(() => expect(work.stand.children).toHaveLength(1));
        expect(work.stand.lock.tries).toHaveLength(tries);
        expect(work.stand.lock.tries.at(-1)).toEqual(tryOf(work, "claude"));
        expect(work.stand.launches[0]!.command).toBe("/usr/bin/flock");
        expect(work.stand.launches[0]!.env).toEqual(fixed(work.home));
        work.stand.children[0]!.exit(1);
        await installing;
      };
      await plain({ without: ["/usr/bin/systemd-run"] }, 1);
      await plain({ ownRuntime: () => false }, 1);
      await plain({}, 2);
    });

    it("#5459: a try of the lock that doesn't end is ended after ten seconds, and with the engine", async () => {
      const work = setUpWork({ platform: "linux", ownRuntime: () => true });
      const { stand, call, clock } = work;
      stand.lock.says = (scoped) => (scoped ? "stalls" : 0);
      const installing = call("agent.install", { agent: "claude" });
      await until(() => expect(stand.lock.stalled).toHaveLength(1));
      clock.advance(LOCK_TRY_MS - 1);
      await settle();
      expect(stand.lock.stalled[0]!.ends).toBe(0);
      clock.advance(1);
      // No scope can be made then: the install goes on without one.
      await until(() => expect(stand.children).toHaveLength(1));
      expect(stand.lock.stalled[0]!.ends).toBe(1);
      expect(stand.launches[0]!.command).toBe("/usr/bin/flock");
      stand.children[0]!.exit(1);
      await installing;

      const closing = call("agent.install", { agent: "codex" });
      await until(() => expect(stand.lock.stalled).toHaveLength(2));
      const tries = stand.lock.tries.length;
      await work.work.close();
      expect(stand.lock.stalled[1]!.ends).toBe(1);
      await closing;
      expect(stand.lock.tries).toHaveLength(tries);
      expect(stand.children).toHaveLength(1);
    });

    it("#5459: the runtime folder counts only as a folder of the person's own that no one else can write in", () => {
      const at = tempDir("run-");
      const folder = join(at, "own");
      mkdirSync(folder, { mode: 0o700 });
      expect(ownRuntime(folder)).toBe(true);
      symlinkSync(folder, join(at, "link"));
      expect(ownRuntime(join(at, "link"))).toBe(false);
      writeFileSync(join(at, "file"), "");
      expect(ownRuntime(join(at, "file"))).toBe(false);
      expect(ownRuntime(join(at, "none"))).toBe(false);
      chmodSync(folder, 0o770);
      expect(ownRuntime(folder)).toBe(false);
      // Another person's: this process says it is someone else.
      chmodSync(folder, 0o700);
      const uid = vi.spyOn(process, "getuid").mockReturnValue(process.getuid!() + 1);
      onTestFinished(() => uid.mockRestore());
      expect(ownRuntime(folder)).toBe(false);
    });

    it("#5459: without one when the runtime folder stops being the person's own before the start", async () => {
      let own = true;
      const work = setUpWork({ platform: "linux", ownRuntime: () => own });
      work.fetcher.answer = () => {
        own = false;
        return answer(200, [SCRIPT]);
      };
      const installing = work.call("agent.install", { agent: "claude" });
      await until(() => expect(work.stand.children).toHaveLength(1));
      expect(work.stand.lock.tries[0]!.command).toBe("/usr/bin/systemd-run");
      expect(work.stand.launches[0]!.command).toBe("/usr/bin/flock");
      work.stand.children[0]!.exit(1);
      await installing;
    });

    it("#5459: refuses a scoped start that isn't exactly the one built, or without the scope", () => {
      const root = "/engine/installs";
      const home = "/people/someone";
      const lock = `${home}/.local/state/clawtrate/codex-install.lock`;
      const linux = INSTALL_LOCKS.linux!;
      const spec = INSTALLERS.codex!;
      const script = `${root}/attempt-codex-AbC123/install.sh`;
      const built = (scoped: boolean) =>
        installLaunch(linux, spec, lock, script, home, "en_US.UTF-8", scoped);
      const check = installCheck(linux, spec, lock, root, home, true);
      const good = built(true);
      expect(() => check(good)).not.toThrow();
      const { XDG_RUNTIME_DIR: _, ...bare } = good.env;
      for (const changed of [
        built(false),
        { ...good, command: "systemd-run" },
        { ...good, args: good.args.filter((each) => each !== "--user") },
        { ...good, args: ["--setenv=A=1", ...good.args] },
        { ...good, args: good.args.map((each) => (each === "/usr/bin/flock" ? "flock" : each)) },
        { ...good, env: bare },
        { ...good, env: { ...good.env, XDG_RUNTIME_DIR: "/run/user/4242" } },
        { ...good, env: { ...good.env, XDG_RUNTIME_DIR: `${good.env.XDG_RUNTIME_DIR}/` } },
        { ...good, env: { ...good.env, DBUS_SESSION_BUS_ADDRESS: "unix:path=/tmp/bus" } },
      ])
        expect(() => check(changed)).toThrow(/refusing/u);
      expect(() => installCheck(linux, spec, lock, root, home)(good)).toThrow(/refusing/u);
    });
  });

  describe("#5459: an install that goes on when its Linux engine starts again", () => {
    /** An engine that starts while an install made before it, `ago` milliseconds since, holds its lock. */
    const startedAgain = async (ago = 0) => {
      const cwd = tempDir("engine-home-");
      const name = "attempt-claude-AbC123";
      mkdirSync(join(cwd, "installs", name), { recursive: true });
      writeFileSync(join(cwd, "installs", name, "install.sh"), SCRIPT);
      const home = realpathSync(tempDir("person-"));
      const lockFile = installLockFile(INSTALL_LOCKS.linux!, home, INSTALLERS.claude!);
      const now = countingClock().now();
      startRecord(dirname(lockFile), INSTALLERS.claude!.starts).reserve(now - ago);
      let code = LOCK_BUSY;
      const stand = setUpStand();
      stand.lock.says = () => code;
      const work = setUpWork({ platform: "linux", cwd, home, start: stand.start });
      await settle();
      const free = () => (code = 0);
      return { ...work, stand, free, attempt: name };
    };

    it("#5459: its row says installing until the lock is free, a second press and a bot's are busy, and then its program is found", async () => {
      const e = await startedAgain(60_000);
      expect(e.stand.lock.waits).toHaveLength(1);
      expect(e.stand.lock.waits[0]!.launch).toEqual({
        ...tryOf(e, "claude"),
        args: ["-w", "840", "-E", "75", e.lockFile("claude"), "/bin/bash", "-c", "exit 0"],
      });
      expect(e.entry("claude").installing).toBe(true);
      expect(e.entry("codex").installing).toBe(false);
      expect(e.work.isInstalling("claude")).toBe(true);
      expect(await e.call("agent.install", { agent: "claude" })).toEqual(busy);
      expect(await e.byBot("claude")).toEqual(busy);
      expect(e.entry("claude")).toMatchObject({ state: "not-found", installUnfinished: false });
      expect(e.stand.lock.waits).toHaveLength(1);
      expect(e.fetcher.asked).toEqual([]);
      expect(e.attempts()).toEqual([e.attempt]);

      placeProgram(e.folder, "claude");
      e.free();
      e.stand.lock.waits[0]!.exit(0);
      await until(() => expect(e.entry("claude").state).toBe("not-signed-in"));
      expect(e.entry("claude")).toMatchObject({ installing: false, installUnfinished: false });
      expect(e.work.isInstalling("claude")).toBe(false);
      expect(e.records("claude").names()).toEqual([]);
      expect(e.attempts()).toEqual([]);
    });

    it("#5785: once it has ended, a look that doesn't finish never says its program is missing", async () => {
      const e = await startedAgain();
      await e.work.lookAll();
      expect(e.entry("claude").state).toBe("not-found");
      placeProgram(e.folder, "claude");
      e.claude.state.signed = "slow";
      e.free();
      e.stand.lock.waits[0]!.exit(0);
      await until(() => expect(e.claude.state.calls).toHaveLength(2));
      e.clock.advance(LOOK_DEADLINE_MS);
      await until(() =>
        expect(e.entry("claude")).toMatchObject({ state: "unchecked", checkFailed: "timed-out" }),
      );
    });

    it("#5459: one that ends with no program there was cut off, as after a logout, and the next press installs it", async () => {
      const e = await startedAgain();
      const seen: ShellAgent[] = [];
      e.work.subscribe(() => seen.push(e.entry("claude")));
      e.free();
      e.stand.lock.waits[0]!.exit(0);
      await until(() => expect(e.entry("claude").installUnfinished).toBe(true));
      // From installing to cut off in one step.
      expect(seen.map((row) => [row.installing, row.installUnfinished])).toEqual([[false, true]]);
      expect(e.attempts()).toEqual([]);
      const pressed = e.call("agent.install", { agent: "claude" });
      await until(() => expect(e.stand.children).toHaveLength(1));
      placeProgram(e.folder, "claude");
      e.stand.children[0]!.exit(0);
      expect(await pressed).toEqual({ value: { result: "installed" } });
    });

    it("#5459: is followed for fifteen minutes from its start and no longer, though its lock stays held", async () => {
      const e = await startedAgain(60_000);
      e.clock.advance(INSTALL_LIMIT_MS);
      e.stand.lock.waits[0]!.exit(LOCK_BUSY);
      await until(() => expect(e.entry("claude").installing).toBe(false));
      await settle();
      expect(e.entry("claude")).toMatchObject({ state: "not-found", installUnfinished: false });
      expect(e.stand.lock.waits).toHaveLength(1);
      expect(e.attempts()).toEqual([e.attempt]);
      expect(await e.call("agent.install", { agent: "claude" })).toEqual(busy);
      // One already older as the engine starts isn't followed at all.
      const old = await startedAgain(INSTALL_LIMIT_MS);
      expect(old.stand.lock.waits).toEqual([]);
      expect(old.entry("claude").installing).toBe(false);
    });

    it("#5459: closing the engine ends only its own wait, and nothing is looked at or removed after", async () => {
      const e = await startedAgain();
      await e.work.close();
      expect(e.stand.lock.waits[0]!.ends).toBe(1);
      await settle();
      expect(e.stand.launches).toEqual([]);
      expect(e.attempts()).toEqual([e.attempt]);
      expect(e.records("claude").names()).toHaveLength(1);
    });
  });

  describe("what an engine that starts on Linux finds of installs that ended with the one before", () => {
    /** An engine's folder with these attempts in it, each with its script, and an engine started. */
    const after = (names: readonly string[], more: (installs: string) => void = () => {}) => {
      const cwd = tempDir("engine-home-");
      const installs = join(cwd, "installs");
      for (const name of names) {
        mkdirSync(join(installs, name), { recursive: true });
        writeFileSync(join(installs, name, "install.sh"), SCRIPT);
      }
      more(installs);
      const started = (platform: NodeJS.Platform = "linux", start?: StartSetUpProgram) =>
        setUpWork({ platform, cwd, ...(start && { start }) });
      return { installs, started };
    };
    /** Every start held until the test ends it, a try of the lock too. */
    const tryStand = () => {
      const stand = setUpStand();
      const start = (launch: ProgramLaunch) => {
        const child = stand.start({ ...launch, args: [...launch.args, "held"] });
        stand.launches[stand.launches.length - 1] = launch;
        return child;
      };
      return { ...stand, start };
    };
    const claude = ["attempt-claude-AbC123", "attempt-claude-dEf456"];

    it("#5429: a script left there goes, once its agent's lock is found free, before any install starts", async () => {
      const { started } = after([...claude, "attempt-codex-AbC123"]);
      const held = tryStand();
      const work = started("linux", held.start);
      const { attempts, call } = work;
      // One agent after the other: its lock's try, and nothing gone before that answers.
      const pressed = call("agent.install", { agent: "claude" });
      for (const [at, agent] of (["codex", "claude"] as const).entries()) {
        await until(() => expect(held.launches).toHaveLength(at + 1));
        await settle();
        expect(held.launches.slice(at)).toEqual([tryOf(work, agent)]);
        expect(attempts()).toHaveLength(at === 0 ? 3 : 2);
        held.children[at]!.exit(0);
      }
      // Then the press's own try, and its installer.
      await until(() => expect(held.launches).toHaveLength(3));
      held.children[2]!.exit(0);
      await until(() => expect(held.launches).toHaveLength(4));
      expect(attempts()).toEqual([basename(held.launches[3]!.cwd)]);
      held.children[3]!.exit(1);
      await pressed;
    });

    it("#5429: the script of an install that still runs stays, as all do where the lock can't be tried", async () => {
      for (const code of [LOCK_BUSY, 66, null]) {
        const held = tryStand();
        const { attempts } = after(claude).started("linux", held.start);
        held.children[0]!.exit(code);
        await settle();
        expect(attempts().toSorted()).toEqual(claude);
        expect(held.launches).toHaveLength(1);
      }
      // A Mac's lock doesn't tell whether an installer runs.
      const mac = after(claude).started("darwin");
      await settle();
      expect([...mac.stand.launches, ...mac.stand.lock.tries]).toEqual([]);
      expect(mac.attempts().toSorted()).toEqual(claude);
    });

    it("#5429: whatever has another name stays, and a folder with anything else in it", async () => {
      const others = ["attempt-AbC123", "attempt-claude-AbC1234", "attempt-other-AbC123", "notes"];
      const { installs, started } = after([...others, ...claude], (folder) => {
        writeFileSync(join(folder, "attempt-claude-fIle12"), "text");
        writeFileSync(join(folder, claude[1]!, "notes.txt"), "text");
      });
      const { attempts } = started();
      await until(() => expect(attempts()).not.toContain(claude[0]));
      await settle();
      expect(attempts().toSorted()).toEqual(
        [...others, claude[1]!, "attempt-claude-fIle12"].toSorted(),
      );
      expect(readdirSync(join(installs, claude[1]!)).toSorted()).toEqual([
        "install.sh",
        "notes.txt",
      ]);
      for (const name of others) expect(readdirSync(join(installs, name))).toEqual(["install.sh"]);
    });

    it("#5429: a link by such a name is not followed, for the folder or for its script", async () => {
      const elsewhere = tempDir("elsewhere-");
      writeFileSync(join(elsewhere, "install.sh"), "kept");
      const { installs, started } = after(claude.slice(0, 1), (folder) => {
        symlinkSync(elsewhere, join(folder, "attempt-claude-lInk12"));
        mkdirSync(join(folder, "attempt-claude-lInk34"));
        symlinkSync(
          join(elsewhere, "install.sh"),
          join(folder, "attempt-claude-lInk34", "install.sh"),
        );
      });
      const { attempts } = started();
      await until(() => expect(attempts()).not.toContain(claude[0]));
      await settle();
      expect(attempts().toSorted()).toEqual(["attempt-claude-lInk12", "attempt-claude-lInk34"]);
      expect(readdirSync(join(installs, "attempt-claude-lInk34"))).toEqual(["install.sh"]);
      expect(readFileSync(join(elsewhere, "install.sh"), "utf8")).toBe("kept");
    });
  });

  it("#5429: on Linux, a lock that can't be opened or taken there starts nothing, and leaves no record", async () => {
    const { stand, call, records } = setUpWork({ platform: "linux" });
    for (const [at, code] of [65, 66, 69, 71, 73].entries()) {
      const ended = call("agent.install", { agent: "codex" });
      await until(() => expect(stand.children).toHaveLength(at + 1));
      stand.children[at]!.exit(code);
      expect(await ended).toEqual({ value: { result: "failed", reason: "cannot-start" } });
      expect(records("codex").names()).toEqual([]);
    }
  });

  it("#5429: a row stops saying it installs as soon as its lock couldn't be taken", async () => {
    const { work, stand, call } = setUpWork({ platform: "linux" });
    const seen: ShellAgent[][] = [];
    work.subscribe(() => seen.push(work.list()));
    const said = () => seen.at(-1)?.find((each) => each.agent === "codex")?.installing;
    const ended = call("agent.install", { agent: "codex" });
    await until(() => expect(said()).toBe(true));
    stand.children[0]!.exit(65);
    expect(await ended).toEqual({ value: { result: "failed", reason: "cannot-start" } });
    expect(said()).toBe(false);
  });

  it("#5429: is not offered on Windows, or on a Linux without flock or bash, which still show the maker's line", async () => {
    for (const options of [
      { platform: "win32" },
      { platform: "linux", without: ["/usr/bin/flock"] },
      { platform: "linux", without: ["/bin/bash"] },
    ] as const) {
      const { platform } = options;
      const { stand, fetcher, call, entry } = setUpWork(options);
      expect(await call("agent.install", { agent: "claude" })).toEqual({
        value: { result: "failed", reason: "not-supported" },
      });
      // A sign-in's command is checked exactly where it is started as is: not on Windows.
      expect(entry("claude")).toMatchObject({
        canInstall: false,
        canSignIn: platform !== "win32",
      });
      expect(entry("claude").installCommand).toContain("https://claude.ai/install.");
      expect(fetcher.asked).toEqual([]);
      expect(stand.launches).toEqual([]);
    }
  });

  it("#8657: a Windows engine's row gives a sign-in command that runs in PowerShell, however the program came", () => {
    const entry = (platform: "win32" | "linux") => setUpWork({ platform }).entry("codex");
    expect(entry("win32").signInCommand).toBe(
      'cmd /c "set NoDefaultCurrentDirectoryInExePath=1& codex login"',
    );
    expect(entry("linux").signInCommand).toBe("codex login");
  });

  it("refuses at the start anything but the command built from the table", () => {
    const root = "/engine/installs";
    const lock = "/people/someone/Library/Application Support/Clawtrate/claude-code-install.lock";
    const script = `${root}/attempt-claude-AbC123/install.sh`;
    const built = {
      command: "/usr/bin/lockf",
      args: ["-k", "-s", "-t", "0", lock, "/bin/bash", script],
      cwd: `${root}/attempt-claude-AbC123`,
      env: fixed("/people/someone"),
    };
    const check = installCheck(
      INSTALL_LOCKS.darwin!,
      INSTALLERS.claude!,
      lock,
      root,
      "/people/someone",
    );
    expect(() => check(built)).not.toThrow();
    for (const changed of [
      { ...built, command: "/bin/sh" },
      { ...built, args: [...built.args.slice(0, 5), "/bin/zsh", script] },
      { ...built, args: [...built.args.slice(0, 6), "/tmp/attempt-claude-AbC123/install.sh"] },
      { ...built, env: { ...built.env, [MARKER]: "1" } },
      { ...built, env: { ...built.env, PATH: "/opt/bin:/usr/bin" } },
      // The system's folders alone, the person's folder first, or another person's home.
      { ...built, env: { ...built.env, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" } },
      {
        ...built,
        env: { ...built.env, PATH: "/people/someone/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin" },
      },
      { ...built, env: fixed("/people/other") },
      { ...built, cwd: root },
    ])
      expect(() => check(changed)).toThrow(/refusing/u);
    expect(() =>
      installCheck(
        INSTALL_LOCKS.darwin!,
        INSTALLERS.codex!,
        lock,
        root,
        "/people/someone",
      )({ ...built, env: built.env }),
    ).toThrow(/refusing/u);
    // Linux's own command, and only there: its tool, its flags, every one of its arguments.
    const onLinux = {
      ...built,
      command: "/usr/bin/flock",
      args: ["-n", "-E", "75", ...built.args.slice(4)],
    };
    const linux = installCheck(
      INSTALL_LOCKS.linux!,
      INSTALLERS.claude!,
      lock,
      root,
      "/people/someone",
    );
    expect(() => linux(onLinux)).not.toThrow();
    expect(() => check(onLinux)).toThrow(/refusing/u);
    for (const changed of [
      built,
      { ...onLinux, args: onLinux.args.slice(1) },
      { ...onLinux, args: ["-n", "-E", "0", ...onLinux.args.slice(3)] },
      { ...onLinux, args: [...onLinux.args, "-x"] },
    ])
      expect(() => linux(changed)).toThrow(/refusing/u);
  });

  it("#5467: starts OpenCode's, Kiro's and GitHub Copilot's installers for one fixed version, and with nothing more", () => {
    const root = "/engine/installs";
    const script = `${root}/attempt-kiro-AbC123/install.sh`;
    const home = "/people/someone";
    const version = (fixed: string) => ["--version", fixed, "--no-modify-path"];
    for (const [agent, args, env] of [
      ["opencode", version("1.19.6"), {}],
      ["kiro", version("3.14.0"), {}],
      ["copilot", [], { VERSION: "v1.0.129" }],
    ] as const) {
      const spec = INSTALLERS[agent]!;
      for (const lock of [INSTALL_LOCKS.darwin!, INSTALL_LOCKS.linux!]) {
        const file = installLockFile(lock, home, spec);
        const launch = installLaunch(lock, spec, file, script, home, "en_US.UTF-8");
        expect(launch.args.slice(lock.flags.length)).toEqual([file, "/bin/bash", script, ...args]);
        expect(launch.env).toEqual({ ...fixed(home), ...env });
        const check = installCheck(lock, spec, file, root, home);
        expect(() => check(launch)).not.toThrow();
        expect(() => check({ ...launch, args: [...launch.args, "--force"] })).toThrow(/refusing/u);
        if (args.length > 0)
          expect(() => check({ ...launch, args: launch.args.slice(0, -1) })).toThrow(/refusing/u);
      }
    }
    // Each has a lock and start records of its own.
    const all = Object.values(INSTALLERS);
    expect(new Set(all.map((each) => each.lock)).size).toBe(all.length);
    expect(new Set(all.map((each) => each.starts)).size).toBe(all.length);
  });

  it("is refused by an engine not started to set agents up", async () => {
    const { stand, call, entry } = setUpWork({ setUp: false });
    for (const kind of ["agent.install", "agent.update", "agent.sign-in", "agent.sign-in.stop"]) {
      expect(await call(kind, { agent: "claude" })).toEqual({
        refused: "This engine does not set agents up.",
      });
    }
    expect(entry("claude")).toMatchObject({ canInstall: false, canSignIn: false });
    expect(stand.launches).toEqual([]);
  });
});

describe("a sign-in", () => {
  it("starts the program's own sign-in from unknown, as from signed out, when pressed", async () => {
    // Claude Code's own adapter, but its look says nothing of the sign-in.
    const claude = claudeChecks();
    const real = new ClaudeAdapter({ ...claude, startProgram: claude.start });
    const quiet: AgentAdapter = {
      kind: "claude",
      capabilities: () => real.capabilities(),
      openSession: (input) => real.openSession(input),
      look: async () => ({ found: true }) as unknown as AgentLook,
      signInLaunch: (input) => real.signInLaunch(input),
    };
    const { folder, cwd, env, stand, call, entry, work } = setUpWork({
      agents: new Map([["claude", quiet]]),
    });
    const claudePath = placeProgram(folder, "claude");
    await work.lookAll();
    expect(entry("claude")).toMatchObject({ state: "unknown", canSignIn: true });
    expect(await call("agent.sign-in", { agent: "claude" })).toEqual({
      value: { result: "started", id: expect.any(String) },
    });
    expect(stand.launches).toEqual([{ command: claudePath, args: ["auth", "login"], cwd, env }]);
  });

  it("starts each program's own sign-in with no flags, on a named subscription's home", async () => {
    const { folder, cwd, env, stand, call, addSubscription } = setUpWork();
    const claudePath = placeProgram(folder, "claude");
    const codexPath = placeProgram(folder, "codex");
    expect(await call("agent.sign-in", { agent: "claude" })).toEqual({
      value: { result: "started", id: expect.any(String) },
    });
    expect(await call("agent.sign-in", { agent: "codex" })).toEqual({
      value: { result: "started", id: expect.any(String) },
    });
    // One of an agent's at a time.
    await call("agent.sign-in.stop", { agent: "claude" });
    const work = addSubscription("claude");
    expect(await call("agent.sign-in", { subscription: work.id })).toEqual({
      value: { result: "started", id: expect.any(String) },
    });
    expect(stand.launches).toEqual([
      { command: claudePath, args: ["auth", "login"], cwd, env },
      { command: codexPath, args: ["login"], cwd, env },
      {
        command: claudePath,
        args: ["auth", "login"],
        cwd,
        env: { ...env, CLAUDE_CONFIG_DIR: work.home },
      },
    ]);
  });

  it("looks again every few seconds until signed in, then stops", async () => {
    const { folder, claude, stand, clock, call, entry } = setUpWork();
    placeProgram(folder, "claude");
    await call("agent.sign-in", { agent: "claude" });
    expect(entry("claude")).toMatchObject({ signingIn: true, lastSignIn: null });
    const looks = () => claude.state.calls.filter((each) => each.args[0] === "auth").length;
    const before = looks();
    clock.advance(SIGN_IN_LOOK_MS);
    await until(() => expect(looks()).toBe(before + 1));
    // Its answer is in once the entry has the time it was looked at; the next look is then due.
    await until(() => expect(entry("claude").lookedAt).toBe(SIGN_IN_LOOK_MS));
    expect(entry("claude").state).toBe("not-signed-in");
    claude.state.signed = "yes";
    clock.advance(SIGN_IN_LOOK_MS);
    await until(() => expect(entry("claude").signingIn).toBe(false));
    expect(entry("claude")).toMatchObject({
      state: "ready",
      signingIn: false,
      lastSignIn: "finished",
    });
    expect(stand.children[0]!.ends).toBe(1);
    const after = looks();
    clock.advance(10 * SIGN_IN_LOOK_MS);
    await settle();
    expect(looks()).toBe(after);
  });

  it("#8994: a sign-in's row says that it has waited 20 seconds from its own start, to an app that starts it here, and no longer once it is over", async () => {
    const { folder, clock, call, entry, work } = setUpWork();
    placeProgram(folder, "claude");
    placeProgram(folder, "codex");
    expect(SIGN_IN_SLOW_MS).toBe(20_000);
    for (const [agent, command] of [
      ["claude", "claude auth login"],
      ["codex", "codex login"],
    ] as const) {
      const slow = () => entry(agent).signInSlow;
      const start = () => call("agent.sign-in", { agent });
      const told: unknown[] = [];
      onTestFinished(work.subscribe(() => void told.push(slow())));
      await start();
      clock.advance(SIGN_IN_SLOW_MS - 1);
      expect(slow()).toBeUndefined();
      expect(told).not.toContain(true);
      clock.advance(1);
      expect(told.at(-1)).toBe(true);
      expect(entry(agent)).toMatchObject({
        signingIn: true,
        signInSlow: true,
        signInCommand: command,
      });
      // An app on another computer signs in by code.
      expect(work.list(true).find((each) => each.agent === agent)).not.toHaveProperty("signInSlow");
      await call("agent.sign-in.stop", { agent });
      expect(slow()).toBeUndefined();
      // The next one counts from its own start.
      await start();
      clock.advance(SIGN_IN_SLOW_MS - 1);
      expect(entry(agent)).toMatchObject({ signingIn: true });
      expect(slow()).toBeUndefined();
      clock.advance(1);
      expect(slow()).toBe(true);
      await call("agent.sign-in.stop", { agent });
      clock.advance(SIGN_IN_LIMIT_MS);
      expect(slow()).toBeUndefined();
    }
  });

  it("#8994: a named subscription's wait is never said on its agent's own row, whose command would sign in another account", async () => {
    const { folder, clock, call, entry, work, addSubscription } = setUpWork();
    placeProgram(folder, "claude");
    const { id } = addSubscription("claude");
    expect(await call("agent.sign-in", { subscription: id })).toMatchObject({
      value: { result: "started" },
    });
    clock.advance(SIGN_IN_SLOW_MS);
    expect(work.signInOf({ id, agent: "claude", isDefault: false } as never)).toMatchObject({
      signingIn: true,
    });
    expect(entry("claude")).not.toHaveProperty("signInSlow");
  });

  it("#8994: signed in by hand beside a sign-in that waits, the next look turns the row to Ready and ends that one, which changes nothing after", async () => {
    const { folder, claude, stand, clock, call, entry } = setUpWork();
    placeProgram(folder, "claude");
    const start = await call("agent.sign-in", { agent: "claude" });
    const { id } = (start as { value: { id: string } }).value;
    clock.advance(SIGN_IN_SLOW_MS);
    await until(() => expect(entry("claude").lookedAt).toBe(SIGN_IN_SLOW_MS));
    expect(entry("claude")).toMatchObject({ state: "not-signed-in", signInSlow: true });
    // The person's own `claude auth login`, in a terminal: only a look tells.
    claude.state.signed = "yes";
    clock.advance(SIGN_IN_LOOK_MS);
    await until(() => expect(entry("claude").signingIn).toBe(false));
    const ready = { state: "ready", signingIn: false, lastSignIn: "finished", lastSignInId: id };
    expect(entry("claude")).toMatchObject(ready);
    expect(entry("claude")).not.toHaveProperty("signInSlow");
    // The one that waited is ended then, not left to its limit.
    const forgotten = stand.children[0]!;
    expect(forgotten.ends).toBe(1);
    await settle();
    const calls = claude.state.calls.length;
    clock.advance(SIGN_IN_LIMIT_MS);
    await settle();
    expect(claude.state.calls).toHaveLength(calls);
    expect(forgotten.ends).toBe(1);
    expect(entry("claude")).toMatchObject(ready);
    // Signed out later, the next press starts at once.
    claude.state.signed = "no";
    expect(await call("agent.sign-in", { agent: "claude" })).toMatchObject({
      value: { result: "started" },
    });
    expect(entry("claude")).toMatchObject({ signingIn: true });
    expect(stand.children).toHaveLength(2);
    expect(stand.children[1]!.ends).toBe(0);
  });

  it("#8994: Codex's own sign-in, run by hand, ends the one that waited, and Check again finds the person signed in", async () => {
    const { folder, codex, stand, clock, call, entry } = setUpWork();
    placeProgram(folder, "codex");
    const start = await call("agent.sign-in", { agent: "codex" });
    const { id } = (start as { value: { id: string } }).value;
    clock.advance(SIGN_IN_SLOW_MS);
    expect(entry("codex").signInSlow).toBe(true);
    // The second one asks the first to cancel, which then ends with an error.
    stand.children[0]!.exit(1);
    await until(() => expect(entry("codex").signingIn).toBe(false));
    expect(entry("codex")).toMatchObject({ lastSignIn: "not-finished", lastSignInId: id });
    expect(entry("codex")).not.toHaveProperty("signInSlow");
    codex.state.signed = "yes";
    await call("agents.look", { fresh: true });
    await until(() => expect(entry("codex").state).toBe("ready"));
  });

  it("#8848: signs in a program that calls itself signed in, once runs on it are refused all the same", async () => {
    const { folder, claude, stand, clock, call, entry, work } = setUpWork();
    placeProgram(folder, "claude");
    claude.state.signed = "yes";
    const refused = () => {
      clock.advance(1);
      work.ran("claude", { startedAt: clock.now(), refused: true });
    };
    const look = async () => {
      clock.advance(1);
      await work.lookAt("claude");
    };
    await look();
    // The first time, a look's yes may be of a sign-in made since.
    refused();
    await look();
    expect(entry("claude").state).toBe("ready");
    refused();
    await until(() => expect(entry("claude").state).toBe("not-signed-in"));
    expect(await call("agent.sign-in", { agent: "claude" })).toMatchObject({
      value: { result: "started" },
    });
    // Its program goes on until the person has signed in, whatever it says of the one before.
    const lookedAt = entry("claude").lookedAt!;
    clock.advance(SIGN_IN_LOOK_MS);
    await until(() => expect(entry("claude").lookedAt).toBeGreaterThan(lookedAt));
    expect(entry("claude")).toMatchObject({ state: "not-signed-in", signingIn: true });
    stand.children[0]!.exit(0);
    await until(() =>
      expect(entry("claude")).toMatchObject({ state: "ready", lastSignIn: "finished" }),
    );
  });

  it("#8848: a run that is answered ends what a refused sign-in left", async () => {
    const { folder, claude, clock, entry, work } = setUpWork();
    placeProgram(folder, "claude");
    claude.state.signed = "yes";
    for (let n = 0; n < 2; n += 1) {
      clock.advance(1);
      await work.lookAt("claude");
      clock.advance(1);
      work.ran("claude", { startedAt: clock.now(), refused: true });
    }
    await until(() => expect(entry("claude").state).toBe("not-signed-in"));
    work.ran("claude", { startedAt: clock.now(), refused: false });
    await until(() => expect(entry("claude").state).toBe("ready"));
  });

  it("#8848: Check again believes a program that was signed in from a terminal after runs on it were refused", async () => {
    const { folder, claude, clock, call, entry, work } = setUpWork();
    placeProgram(folder, "claude");
    claude.state.signed = "yes";
    for (let n = 0; n < 2; n += 1) {
      clock.advance(1);
      await work.lookAt("claude");
      clock.advance(1);
      work.ran("claude", { startedAt: clock.now(), refused: true });
    }
    await until(() => expect(entry("claude").state).toBe("not-signed-in"));
    clock.advance(1);
    await call("agents.look", { subscription: "claude" });
    expect(entry("claude").state).toBe("not-signed-in");
    await call("agents.look", { subscription: "claude", fresh: true });
    await until(() => expect(entry("claude").state).toBe("ready"));
  });

  /** Runs on `id` refused twice, with a look between that found it signed in. */
  const refusedTwice = async ({ clock, work }: ReturnType<typeof setUpWork>, id = "claude") => {
    for (let n = 0; n < 2; n += 1) {
      clock.advance(1);
      await work.lookAt(id);
      clock.advance(1);
      work.ran(id, { startedAt: clock.now(), refused: true });
    }
    // The look that follows the second is over.
    await work.lookAt(id);
  };

  it("#8848: a folder confirmed in place of one whose sign-in was refused is believed", async () => {
    const set = setUpWork();
    const { folder, claude, clock, call, addSubscription, record } = set;
    placeProgram(folder, "claude");
    claude.state.signed = "yes";
    const { id, home } = addSubscription("claude");
    const state = async () => {
      clock.advance(60_000);
      return await call("agents.look", { subscription: id });
    };
    await refusedTwice(set, id);
    expect(await state()).toMatchObject({ value: { state: "not-signed-in" } });
    renameSync(home, join(tempDir("before-"), "home"));
    mkdirSync(home);
    expect(await state()).toHaveProperty("refused");
    const payload = { subscriptionId: id };
    record.commit({ id: "confirm", kind: "subscription.home.confirm", payload, at: 2 });
    expect(await state()).toMatchObject({ value: { state: "ready" } });
  });

  it("#8848: a program that has called itself signed out is believed once it says signed in", async () => {
    const set = setUpWork();
    const { folder, claude, clock, entry, work } = set;
    placeProgram(folder, "claude");
    claude.state.signed = "yes";
    await refusedTwice(set);
    expect(entry("claude").state).toBe("not-signed-in");
    for (const signed of ["no", "yes"] as const) {
      claude.state.signed = signed;
      clock.advance(1);
      await work.lookAt("claude");
    }
    expect(entry("claude").state).toBe("ready");
  });

  it("#8848: a look that didn't finish is no word that a refused sign-in is good", async () => {
    const { folder, claude, clock, entry, work } = setUpWork();
    placeProgram(folder, "claude");
    const refused = () => {
      clock.advance(1);
      work.ran("claude", { startedAt: clock.now(), refused: true });
    };
    claude.state.signed = "yes";
    await work.lookAt("claude");
    refused();
    claude.state.signed = "slow";
    const looked = work.lookAt("claude");
    clock.advance(LOOK_DEADLINE_MS);
    await looked;
    expect(entry("claude")).toMatchObject({ state: "ready", checkFailed: "timed-out" });
    claude.state.signed = "yes";
    refused();
    await work.lookAt("claude");
    expect(entry("claude").state).toBe("ready");
  });

  it("#8848: Check again counts for a look already under way on Windows", async () => {
    const there = windowsComputer({ claude: CLAUDE_EXE });
    let held: Promise<void> | undefined;
    const windows: WindowsPrograms = {
      ...there,
      find: async (agent, env) => (await held, there.find(agent, env)),
    };
    const agent = windowsAgent("claude", windows);
    const agents = new Map<string, AgentAdapter>([
      ["claude", { ...agent, look: async () => ({ found: true, signedIn: true }) }],
    ]);
    const set = setUpWork({ platform: "win32", windows, agents });
    const { clock, call, entry, work } = set;
    await refusedTwice(set);
    expect(entry("claude").state).toBe("not-signed-in");
    let release!: () => void;
    held = new Promise((resolve) => (release = resolve));
    clock.advance(1);
    const looked = work.lookAt("claude");
    await settle();
    const again = call("agents.look", { subscription: "claude", fresh: true });
    release();
    await looked;
    expect(await again).toMatchObject({ value: { state: "ready" } });
  });

  it("refuses a second while one is under way, and starts nothing when signed in or missing", async () => {
    const { folder, claude, stand, call } = setUpWork();
    expect(await call("agent.sign-in", { agent: "claude" })).toEqual({
      value: { result: "failed", reason: "not-found" },
    });
    placeProgram(folder, "claude");
    const first = call("agent.sign-in", { agent: "claude" });
    expect(await call("agent.sign-in", { agent: "claude" })).toEqual({
      value: { result: "failed", reason: "signing-in" },
    });
    expect(await first).toEqual({ value: { result: "started", id: expect.any(String) } });
    await call("agent.sign-in.stop", { agent: "claude" });
    claude.state.signed = "yes";
    expect(await call("agent.sign-in", { agent: "claude" })).toEqual({
      value: { result: "already" },
    });
    expect(stand.launches).toHaveLength(1);
  });

  it("#4127: an agent has one sign-in at a time whichever subscription it is for, and the refusal says whose is open", async () => {
    const { folder, stand, call, addSubscription } = setUpWork();
    placeProgram(folder, "claude");
    placeProgram(folder, "codex");
    const started = { value: { result: "started", id: expect.any(String) } };
    // With the id of the one under way, for the app to name it (#4119).
    const refused = (line: string, subscription: string) => ({
      value: { result: "failed", reason: "signing-in", line, subscription },
    });
    const work = addSubscription("claude");
    // Held from the press, before its look is in.
    const first = call("agent.sign-in", { subscription: work.id });
    const named = "Claude Code\u00a0·\u00a0Work is already signing in. Finish that first.";
    for (const kind of ["agent.sign-in", "agent.sign-in.away"])
      expect(await call(kind, { agent: "claude" })).toEqual(refused(named, work.id));
    expect(await first).toEqual(started);
    expect(await call("agent.sign-in", { agent: "claude" })).toEqual(refused(named, work.id));
    // Another agent's is its own.
    expect(await call("agent.sign-in", { agent: "codex" })).toEqual(started);
    expect(stand.launches).toHaveLength(2);

    await call("agent.sign-in.stop", { subscription: work.id });
    expect(await call("agent.sign-in", { agent: "claude" })).toEqual(started);
    // The agent's own, beside Work, as Settings names it.
    expect(await call("agent.sign-in", { subscription: work.id })).toEqual(
      refused("Claude Code is already signing in. Finish that first.", "claude"),
    );
    expect(stand.launches).toHaveLength(3);
  });

  it("#4119: a refused sign-in tells whoever waits for it the refusal: a moved folder, a subscription removed", async () => {
    const { folder, stand, work, record, addSubscription } = setUpWork();
    placeProgram(folder, "claude");
    const signal = new AbortController().signal;
    const moved = addSubscription("claude");
    renameSync(moved.home, join(tempDir("before-"), "home"));
    mkdirSync(moved.home);
    expect(await work.signInUntilEnded(moved.id, signal)).toEqual({
      line: "Claude Code\u00a0·\u00a0Work's folder has moved or changed.",
    });
    // Removed since the bot was told of it: the engine's own sentence, not "can't open a sign-in".
    const { receipt } = record.commit({
      id: "remove",
      kind: "subscription.remove",
      payload: { subscriptionId: moved.id },
      at: 2,
    });
    expect(receipt.status).toBe("accepted");
    expect(await work.signInUntilEnded(moved.id, signal)).toEqual({
      line: "That subscription does not exist.",
    });
    expect(stand.launches).toEqual([]);
  });

  it("#6713: a stop by its mark ends that sign-in or none, never the one started after it", async () => {
    const { folder, stand, call, entry } = setUpWork();
    placeProgram(folder, "codex");
    const [first, second] = [randomUUID(), randomUUID()];
    const start = (attempt: string) => call("agent.sign-in", { agent: "codex", attempt });
    const stop = (payload: Record<string, unknown>) => call("agent.sign-in.stop", payload);
    expect(entry("codex").signingInId).toBeNull();
    expect(await start(first)).toEqual({ value: { result: "started", id: first } });
    expect(entry("codex")).toMatchObject({ signingIn: true, signingInId: first });
    expect(await stop({ attempt: first })).toEqual({ value: { result: "stopped" } });
    expect(entry("codex")).toMatchObject({ signingIn: false, signingInId: null });
    expect(await start(second)).toEqual({ value: { result: "started", id: second } });

    // The old one's stop, pressed late: the one that runs now goes on, and the row still names it.
    expect(await stop({ attempt: first })).toEqual({ value: { result: "none" } });
    expect(stand.children.map(({ ends }) => ends)).toEqual([1, 0]);
    expect(entry("codex")).toMatchObject({
      ...{ signingIn: true, signingInId: second },
      ...{ lastSignIn: "not-finished", lastSignInId: first },
    });
    // Named with its agent, or by no mark at all, it is refused rather than guessed.
    for (const payload of [{ agent: "codex", attempt: first }, { attempt: "codex" }])
      expect(await stop(payload)).toEqual({ refused: "No sign-in of yours is running." });
    expect(stand.children[1]!.ends).toBe(0);
    expect(await stop({ attempt: second })).toEqual({ value: { result: "stopped" } });
    expect(stand.children[1]!.ends).toBe(1);
  });

  it("#6713: a stop by its mark ends a sign-in still starting, and its mark starts no other", async () => {
    const { folder, claude, stand, call, entry } = setUpWork();
    placeProgram(folder, "claude");
    claude.state.signed = "slow";
    const attempt = randomUUID();
    const starting = call("agent.sign-in", { agent: "claude", attempt });
    await until(() => expect(claude.state.calls).toHaveLength(2));
    // Not shown before its program starts.
    expect(entry("claude")).toMatchObject({ signingIn: false, signingInId: null });
    for (const used of [attempt, "not-a-mark"])
      expect(await call("agent.sign-in", { agent: "codex", attempt: used })).toEqual({
        refused: "Name a new sign-in attempt.",
      });
    expect(await call("agent.sign-in.stop", { attempt })).toEqual({ value: { result: "stopped" } });
    expect(await starting).toEqual({ value: { result: "failed", reason: "could-not-start" } });
    expect(stand.launches).toEqual([]);
  });

  it("#6713: a named subscription names its own sign-in that runs, and each new one is told to the apps", async () => {
    const { folder, stand, work, call, entry, addSubscription } = setUpWork();
    placeProgram(folder, "claude");
    const { id } = addSubscription("claude");
    const named = () => work.signInOf({ id, agent: "claude", isDefault: false })!;
    /** What an app was told runs, each time something changed. */
    const told: (string | null | undefined)[] = [];
    onTestFinished(work.subscribe(() => void told.push(named().signingInId)));
    const [first, second] = [randomUUID(), randomUUID()];
    const start = (attempt: string) => call("agent.sign-in", { subscription: id, attempt });
    const stop = (attempt: string) => call("agent.sign-in.stop", { attempt });
    expect(named().signingInId).toBeNull();
    expect(await start(first)).toEqual({ value: { result: "started", id: first } });
    expect(named()).toMatchObject({ signingIn: true, signingInId: first });
    // Never on its agent's row, which is of the agent's own.
    expect(entry("claude")).toMatchObject({ signingIn: false, signingInId: null });
    expect(await stop(first)).toEqual({ value: { result: "stopped" } });
    expect(named()).toMatchObject({ signingIn: false, signingInId: null });
    expect(await start(second)).toEqual({ value: { result: "started", id: second } });
    expect(await stop(first)).toEqual({ value: { result: "none" } });
    expect(stand.children.map(({ ends }) => ends)).toEqual([1, 0]);
    expect(named()).toMatchObject({
      ...{ signingIn: true, signingInId: second },
      ...{ lastSignIn: "not-finished", lastSignInId: first },
    });
    expect(told).toEqual(expect.arrayContaining([first, null, second]));
    expect(await stop(second)).toEqual({ value: { result: "stopped" } });
  });

  it("ends not finished when stopped, when its program ends, or at ten minutes", async () => {
    const { folder, stand, clock, call, entry } = setUpWork();
    placeProgram(folder, "codex");
    await call("agent.sign-in", { agent: "codex" });
    expect(await call("agent.sign-in.stop", { agent: "codex" })).toEqual({
      value: { result: "stopped" },
    });
    expect(entry("codex")).toMatchObject({ signingIn: false, lastSignIn: "not-finished" });
    expect(stand.children[0]!.ends).toBe(1);
    expect(await call("agent.sign-in.stop", { agent: "codex" })).toEqual({
      value: { result: "none" },
    });

    await call("agent.sign-in", { agent: "codex" });
    stand.children[1]!.exit(0);
    await until(() =>
      expect(entry("codex")).toMatchObject({ signingIn: false, lastSignIn: "not-finished" }),
    );

    await call("agent.sign-in", { agent: "codex" });
    expect(entry("codex").signingIn).toBe(true);
    clock.advance(10 * 60_000);
    await until(() => expect(entry("codex").signingIn).toBe(false));
    expect(entry("codex").lastSignIn).toBe("not-finished");
    expect(stand.children[2]!.ends).toBe(1);
  });

  /**
   * Claude Code's sign-in under way, on this computer or `away`, by code from another device, and
   * of a `named` subscription or its own; then a look that has its answer from before the sign-in
   * was saved, and gives it when the test says: the engine's own, or a person's Check again.
   */
  async function lookedTooEarly({ away = false, named = false, checkAgain = false } = {}) {
    const stand = setUpStand();
    const e = setUpWork({
      start: stand.start,
      startAway: (launch) =>
        Object.assign(stand.start(launch), {
          address: Promise.resolve("https://claude.ai/oauth/authorize?code=true"),
          write: () => true,
        }),
    });
    placeProgram(e.folder, "claude");
    const work = named ? e.addSubscription("claude") : undefined;
    const target = work === undefined ? { agent: "claude" } : { subscription: work.id };
    const started = await e.call(away ? "agent.sign-in.away" : "agent.sign-in", target);
    expect(started).toMatchObject({ value: { result: "started" } });
    const row = () =>
      work === undefined
        ? e.entry("claude")
        : e.work.signInOf({ id: work.id, agent: "claude", isDefault: false })!;
    const looks = () => e.claude.state.calls.filter(({ args }) => args[0] === "auth").length;
    const before = looks();
    const early = gate();
    e.claude.state.gate = early.promise;
    if (checkAgain) void e.call("agents.look", { subscription: work?.id ?? "claude", fresh: true });
    else e.clock.advance(SIGN_IN_LOOK_MS);
    await until(() => expect(looks()).toBe(before + 1));
    e.claude.state.gate = undefined;
    const child = stand.children[0]!;
    /** How many looks began after that one. */
    const later = () => looks() - before - 1;
    return { ...e, child, early, target, row, later, home: work?.home };
  }
  const WAYS = [false, true].flatMap((away) =>
    [false, true].flatMap((named) =>
      [false, true].map((checkAgain) => ({ away, named, checkAgain })),
    ),
  );

  it.each(WAYS)(
    "#5858: a look that began before a sign-in was saved never says it didn't finish (away $away, named $named, Check again $checkAgain)",
    async (way) => {
      const { claude, call, child, early, target, row, later } = await lookedTooEarly(way);
      if (way.away)
        expect(await call("agent.sign-in.code", { ...target, code: "a-code" })).toEqual({
          value: { result: "sent" },
        });
      claude.state.signed = "yes";
      child.exit(0);
      await settle();
      early.open();
      await until(() => expect(row().signingIn).toBe(false));
      expect(row()).toMatchObject({ state: "ready", lastSignIn: "finished" });
      expect(later()).toBe(1);
    },
  );

  it("#6507: a named subscription's row says when its own last finished look ended, never its agent's", async () => {
    const e = setUpWork();
    placeProgram(e.folder, "claude");
    const { id, home } = e.addSubscription("claude");
    const row = () => e.work.signInOf({ id, agent: "claude", isDefault: false })!;
    const look = (subscription: string) => e.call("agents.look", { subscription, fresh: true });
    await look("claude");
    expect(row()).not.toHaveProperty("lookedAt");
    e.clock.advance(1_000);
    e.claude.state.signed = "yes";
    await look(id);
    const first = row().lookedAt!;
    expect(first).toBeGreaterThanOrEqual(1_000);
    expect(row().state).toBe("ready");
    // A later look that says the same is newer evidence; one of the agent's own is none.
    e.clock.advance(1_000);
    await look("claude");
    expect(row().lookedAt).toBe(first);
    await look(id);
    expect(row().lookedAt).toBeGreaterThan(first);
    // The agent's own has its time on its agent's row alone.
    expect(e.work.signInOf({ id: "claude", agent: "claude", isDefault: true })).not.toHaveProperty(
      "lookedAt",
    );
    // Another folder at its path: what the one before was found to be says nothing of it.
    renameSync(home, join(tempDir("before-"), "home"));
    mkdirSync(home);
    await look(id);
    expect(row()).not.toHaveProperty("lookedAt");
  });

  /** What the app is told of a missing plan, on the agent's own Claude Code; `look` asks it again. */
  const unpaid = () => {
    const e = setUpWork();
    placeProgram(e.folder, "claude");
    e.claude.state.signed = "yes";
    const look = async (plan: string | null) => {
      e.claude.state.plan = plan;
      await e.call("agents.look", { subscription: "claude", fresh: true });
    };
    const said = () =>
      e.work.signInOf({ id: "claude", agent: "claude", isDefault: true })!.namesNoPaidPlan === true;
    const commit = (kind: string, payload: Record<string, unknown>) =>
      expect(e.record.commit({ id: randomUUID(), kind, payload, at: 5 }).receipt.error).toBeNull();
    /** A run that ended so, on `subscriptionId` where the record says one. */
    const ran = (end: Record<string, unknown>, subscriptionId?: string) => {
      const taskId = taskIdOf(createTask(e.record, randomUUID()));
      sendMessage(e.record, taskId, randomUUID());
      const turnId = e.record.snapshot(taskId).turns[0]!.id;
      commit("turn.begin", { turnId, ...(subscriptionId && { subscriptionId }) });
      commit("turn.end", { turnId, ...end });
    };
    return { ...e, look, said, commit, ran };
  };
  const FAILED = { status: "failed", failureKind: "not-signed-in", failureMessage: "No." };

  it("#7464: Setup and fresh and cached looks agree when signed-in Claude Code needs a paid plan", async () => {
    const e = unpaid();
    const own = { id: "claude", agent: "claude", isDefault: true } as const;
    await e.look(null);
    expect(e.entry("claude").state).toBe("needs-plan");
    expect(e.work.signInOf(own)).toMatchObject({ state: "needs-plan", namesNoPaidPlan: true });
    expect(e.work.isSignedIn("claude")).toBe(true);
    const { id } = e.addSubscription("claude");
    for (const subscription of ["claude", id]) {
      for (const fresh of [true, false])
        expect(
          await e.call("agents.look", { subscription, ...(fresh && { fresh }) }),
        ).toMatchObject({
          value: { state: "needs-plan" },
        });
    }
    await e.look("pro");
    expect(e.entry("claude")).toMatchObject({ state: "ready", plan: "pro" });
    expect(e.work.signInOf({ ...own, id, isDefault: false })?.state).toBe("needs-plan");
    await e.look(null);
    expect(e.entry("claude").state).toBe("ready");
  });

  it("#7464: an account for which no paid plan was ever named is said so, also after a run on it failed", async () => {
    const e = unpaid();
    expect(e.said()).toBe(false);
    await e.look(null);
    expect(e.said()).toBe(true);
    e.ran(FAILED, "claude");
    // Another subscription's run says nothing of this one.
    e.ran({ status: "finished" }, "codex");
    expect(e.said()).toBe(true);
    // A named one's own account is its own.
    const { id } = e.addSubscription("claude");
    const named = () => e.work.signInOf({ id, agent: "claude", isDefault: false })!;
    expect(named()).not.toHaveProperty("namesNoPaidPlan");
    e.claude.state.plan = "pro";
    await e.call("agents.look", { subscription: id, fresh: true });
    expect(named()).toMatchObject({ state: "ready", plan: "pro" });
    expect(named()).not.toHaveProperty("namesNoPaidPlan");
    expect(e.said()).toBe(true);
  });

  it.each<[string, (e: ReturnType<typeof unpaid>) => void | Promise<void>]>([
    ["an earlier look named a plan", (e) => e.look("pro")],
    [
      "the engine before this one kept a plan",
      (e) => {
        const db = new DatabaseSync(e.path);
        db.prepare(
          "INSERT INTO subscription_state (subscription_id, models_seen_json) VALUES ('claude', ?)",
        ).run(JSON.stringify({ version: "2.1.1", signedIn: true, plan: "max" }));
        db.close();
      },
    ],
    [
      "a session's limits named a plan",
      (e) =>
        e.commit("subscription.limits", {
          subscriptionId: "claude",
          limits: { windows: [{ id: "five_hour", usedPercent: 3 }], plan: "max" },
        }),
    ],
    ["a run on it finished", (e) => e.ran({ status: "finished" }, "claude")],
    ["a run that doesn't say what it ran on finished", (e) => e.ran({ status: "finished" })],
  ])("#7464: somebody with a paid plan never gets it, once %s", async (_, before) => {
    const e = unpaid();
    await before(e);
    await e.look(null);
    expect(e.said()).toBe(false);
    // What is kept of that account is replaced by later looks, and it still counts.
    await e.look("free");
    expect(e.said()).toBe(false);
  });

  it("#7464: a plan bought meanwhile ends it at the next look, for good", async () => {
    const e = unpaid();
    await e.look(null);
    await e.look("max");
    expect(e.said()).toBe(false);
    await e.look(null);
    expect(e.said()).toBe(false);
  });

  it("#7464: signed out, or with a look that couldn't finish, nothing is said of a missing plan", async () => {
    const e = unpaid();
    await e.look(null);
    e.claude.state.signed = "no";
    await e.look(null);
    expect(e.said()).toBe(false);
    e.claude.state.signed = "yes";
    await e.look(null);
    expect(e.said()).toBe(true);
    e.claude.state.signed = "slow";
    const slow = e.look(null);
    await settle();
    e.clock.advance(LOOK_DEADLINE_MS);
    await slow;
    expect(e.said()).toBe(false);
  });

  it("#7464: after a failed run only an account with no paid plan named is looked at again, and its newer look is told", async () => {
    const e = unpaid();
    await e.look("max");
    let asked = e.claude.state.calls.length;
    await e.work.lookAtUnpaid("claude");
    expect(e.claude.state.calls).toHaveLength(asked);

    const free = unpaid();
    await free.look(null);
    asked = free.claude.state.calls.length;
    const before = free.entry("claude").lookedAt!;
    let told = 0;
    free.work.subscribe(() => (told += 1));
    free.clock.advance(1_000);
    await free.work.lookAtUnpaid("claude");
    expect(free.claude.state.calls.length).toBeGreaterThan(asked);
    expect(free.entry("claude").lookedAt).toBeGreaterThan(before);
    expect(told).toBeGreaterThan(0);
    expect(free.said()).toBe(true);
  });

  it("#5858: a sign-in that ended with no one signed in still says so, after one look from after its end", async () => {
    for (const [away, lastSignIn] of [
      [false, "not-finished"],
      [true, "failed"],
    ] as const) {
      const { child, early, row, later } = await lookedTooEarly({ away });
      child.exit(1);
      await settle();
      early.open();
      await until(() => expect(row().signingIn).toBe(false));
      expect(row()).toMatchObject({ state: "not-signed-in", lastSignIn });
      expect(later()).toBe(1);
    }
  });

  it("#5858: a sign-in is looked at once after its end when no look was under way, or when that one says signed in", async () => {
    const alone = await lookedTooEarly();
    alone.early.open();
    await until(() => expect(alone.entry("claude").lookedAt).toBe(SIGN_IN_LOOK_MS));
    alone.child.exit(0);
    await until(() => expect(alone.row().signingIn).toBe(false));
    expect(alone.row().lastSignIn).toBe("not-finished");
    expect(alone.later()).toBe(1);

    // Saved before that look asked, which gives its answer after the end: nothing is left to ask.
    const e = setUpWork();
    placeProgram(e.folder, "claude");
    await e.call("agent.sign-in", { agent: "claude" });
    e.claude.state.signed = "yes";
    const held = gate();
    e.claude.state.gate = held.promise;
    const looks = () => e.claude.state.calls.filter(({ args }) => args[0] === "auth").length;
    const before = looks();
    void e.call("agents.look", { subscription: "claude", fresh: true });
    await until(() => expect(looks()).toBe(before + 1));
    e.stand.children[0]!.exit(0);
    await settle();
    held.open();
    await until(() => expect(e.entry("claude").signingIn).toBe(false));
    expect(e.entry("claude").lastSignIn).toBe("finished");
    await settle();
    expect(looks()).toBe(before + 1);
  });

  it.each([
    ["stopped", false, "not-finished"],
    ["stopped", true, "not-finished"],
    ["out of time", false, "not-finished"],
    ["out of time", true, "expired"],
    ["on a folder since replaced", false, null],
    ["on a folder since replaced", true, null],
    ["left as the engine closes", false, null],
    ["left as the engine closes", true, null],
  ] as const)(
    "#5858: a sign-in %s while a look after its end is waited for ends as it did before (away %s)",
    async (how, away, lastSignIn) => {
      const e = await lookedTooEarly({ away, named: true });
      const { work, clock, call, claude, child, early, target, row, later } = e;
      claude.state.signed = "yes";
      child.exit(0);
      await settle();
      expect(row().signingIn).toBe(true);
      if (how === "stopped")
        expect(await call(away ? "agent.sign-in.away.stop" : "agent.sign-in.stop", target)).toEqual(
          { value: { result: "stopped" } },
        );
      // The look's own deadline is over first: then the one after the sign-in's end is under way.
      if (how === "out of time") {
        claude.state.gate = new Promise(() => {});
        clock.advance(LOOK_DEADLINE_MS);
        await until(() => expect(later()).toBe(1));
        clock.advance(SIGN_IN_LIMIT_MS);
      }
      if (how === "on a folder since replaced") {
        renameSync(e.home!, join(tempDir("before-"), "home"));
        mkdirSync(e.home!);
      }
      if (how === "left as the engine closes") await work.close();
      early.open();
      await until(() => expect(row().signingIn).toBe(false));
      // Long enough for a look too many to have asked.
      for (let i = 0; i < 5; i += 1) await settle();
      expect(row().lastSignIn).toBe(lastSignIn);
      expect(later()).toBe(how === "out of time" ? 1 : 0);
    },
  );

  it("#5858: a login completed by code on another device is looked at again at once after an early look", async () => {
    const looks = {
      now: { found: true, signedIn: false } as AgentLook,
      gate: undefined as Promise<void> | undefined,
      begun: 0,
    };
    const login = Promise.withResolvers<"completed" | "expired" | "failed">();
    const adapter = {
      kind: "codex",
      async look() {
        const { now, gate } = looks;
        looks.begun += 1;
        await gate;
        return now;
      },
      deviceSignIn: async () => ({
        started: {
          url: "https://auth.openai.com/codex/device",
          code: "ABCD-EFGH",
          ended: login.promise,
          stop: async () => {},
          exited: Promise.resolve(),
        },
      }),
    } as unknown as AgentAdapter;
    const { call, entry } = setUpWork({ agents: new Map([["codex", adapter]]) });
    expect(await call("agent.sign-in.away", { agent: "codex" })).toMatchObject({
      value: { result: "started", way: "device" },
    });
    const early = gate();
    looks.gate = early.promise;
    void call("agents.look", { subscription: "codex", fresh: true });
    await until(() => expect(looks.begun).toBe(2));
    looks.now = { found: true, signedIn: true };
    looks.gate = undefined;
    login.resolve("completed");
    await settle();
    early.open();
    // No time passes on the engine's clock: its next look every few seconds isn't waited for.
    await until(() => expect(entry("codex").signingIn).toBe(false));
    expect(entry("codex")).toMatchObject({ state: "ready", lastSignIn: "finished" });
    expect(looks.begun).toBe(3);
  });

  it("ended for a removal, is waited for only so long: a program that won't end is said not to have", async () => {
    const { folder, stand, clock, call, work, addSubscription } = setUpWork();
    placeProgram(folder, "claude");
    placeProgram(folder, "codex");
    expect(await work.endSignInOf("none-running")).toBe(true);

    // A program that ends when asked: the wait is over once it has.
    const ends = addSubscription("codex");
    await call("agent.sign-in", { subscription: ends.id });
    expect(await work.endSignInOf(ends.id)).toBe(true);
    expect(stand.children[0]!.ends).toBe(1);

    // A program that won't end: the wait ends at its bound all the same, and says so.
    const stuck = addSubscription("claude");
    await call("agent.sign-in", { subscription: stuck.id });
    const child = stand.children[1]!;
    child.end = async () => void (child.ends += 1);
    let answer: boolean | undefined;
    const waiting = work.endSignInOf(stuck.id).then((ended) => (answer = ended));
    await settle();
    expect(child.ends).toBe(1);
    clock.advance(SIGN_IN_END_WAIT_MS - 1);
    await settle();
    expect(answer).toBeUndefined();
    clock.advance(1);
    await waiting;
    expect(answer).toBe(false);
    // Once its program has exited, nothing waits on it any more.
    child.exit(0);
    expect(await work.endSignInOf(stuck.id)).toBe(true);
  });

  /** A named Codex sign-in stopped while its program goes on running, until the test's `exit`. */
  async function stillExiting() {
    const e = setUpWork();
    placeProgram(e.folder, "codex");
    const { id, home } = e.addSubscription("codex");
    const signIn = () => e.call("agent.sign-in", { subscription: id });
    const stop = () => e.call("agent.sign-in.stop", { subscription: id });
    expect(await signIn()).toMatchObject({ value: { result: "started" } });
    const child = e.stand.children[0]!;
    child.end = async () => void (child.ends += 1);
    expect(await stop()).toEqual({ value: { result: "stopped" } });
    /** How many times Codex was started to be looked at. */
    const looks = () => e.codex.state.launches.length;
    // The sign-in looked once, and its Stop looks once more, a moment later.
    await vi.waitFor(() => expect(looks()).toBe(2));
    await settle();
    expect(child.ends).toBe(1);
    return { ...e, id, home, signIn, stop, exit: () => child.exit(0), looks };
  }
  const NOT_STARTED = { value: { result: "failed", reason: "could-not-start" } };

  it("#4119: a sign-in waits for the one before to exit, then starts", async () => {
    const e = await stillExiting();
    const next = e.signIn();
    await settle();
    expect(e.stand.launches).toHaveLength(1);
    e.exit();
    expect(await next).toMatchObject({ value: { result: "started" } });
    expect(e.stand.launches).toHaveLength(2);
  });

  it("#4119: a sign-in never starts, and never looks, on a folder replaced while it waited", async () => {
    const e = await stillExiting();
    const looks = e.looks();
    const next = e.signIn();
    await settle();
    renameSync(e.home, join(tempDir("before-"), "home"));
    mkdirSync(e.home);
    e.exit();
    expect(await next).toEqual(NOT_STARTED);
    await settle();
    expect([e.looks(), e.stand.launches.length]).toEqual([looks, 1]);
    // Its place is given back: once the person confirms the folder, it can be signed in.
    const payload = { subscriptionId: e.id };
    e.record.commit({ id: "confirm", kind: "subscription.home.confirm", payload, at: 2 });
    expect(await e.signIn()).toMatchObject({ value: { result: "started" } });
  });

  it("#4119: a sign-in stopped while it waits, or as the engine closes, looks at nothing and starts nothing", async () => {
    const e = await stillExiting();
    const looks = e.looks();
    const stopped = e.signIn();
    await settle();
    expect(await e.stop()).toEqual({ value: { result: "stopped" } });
    expect(await stopped).toEqual(NOT_STARTED);
    const closing = e.signIn();
    await settle();
    await e.work.close();
    expect(await closing).toHaveProperty("refused");
    await settle();
    expect([e.looks(), e.stand.launches.length]).toEqual([looks, 1]);
  });

  it("#4119: removing a subscription waits for the program of a sign-in stopped before it", async () => {
    const e = await stillExiting();
    let answer: boolean | undefined;
    const waiting = e.work.endSignInOf(e.id).then((ended) => (answer = ended));
    await settle();
    expect(answer).toBeUndefined();
    e.exit();
    await waiting;
    expect(answer).toBe(true);

    // One that does not exit in time is said not to have, so its folder is kept.
    const stuck = await stillExiting();
    const late = stuck.work.endSignInOf(stuck.id);
    await settle();
    stuck.clock.advance(SIGN_IN_END_WAIT_MS);
    expect(await late).toBe(false);
  });

  it("#4119: a bot that asks while the one before is still exiting is told it is signing in, never that it couldn't start", async () => {
    const e = await stillExiting();
    const asked = e.work.signInUntilEnded(e.id, new AbortController().signal);
    await settle();
    e.clock.advance(SIGN_IN_END_WAIT_MS);
    expect(await asked).toEqual({
      line: "Codex\u00a0·\u00a0Work is already signing in. Finish that first.",
    });
    // A call gets what a second sign-in gets, and either may be asked for again.
    const called = e.signIn();
    await settle();
    e.clock.advance(SIGN_IN_END_WAIT_MS);
    expect(await called).toEqual({ value: { result: "failed", reason: "signing-in" } });
    e.exit();
    expect(await e.signIn()).toMatchObject({ value: { result: "started" } });
  });
});

describe("the set-up starter", () => {
  it("starts a plain child with every stream ignored, and on Windows no console window", () => {
    const calls: unknown[][] = [];
    const child = Object.assign(new EventEmitter(), { pid: 1, kill: () => true });
    const spawn = ((...args: unknown[]) => {
      calls.push(args);
      return child;
    }) as never;
    const launch = { command: "/x/claude", args: ["auth", "login"], cwd: "/x", env: { A: "1" } };
    setUpStarter(spawn)(launch);
    expect(calls).toEqual([
      [
        "/x/claude",
        ["auth", "login"],
        {
          cwd: "/x",
          env: { A: "1" },
          stdio: ["ignore", "ignore", "ignore"],
          detached: false,
          shell: false,
          windowsHide: true,
        },
      ],
    ]);
  });
});

describe("the calls' scopes", () => {
  it("lets a reader look and only a manager install or sign in", () => {
    expect(callScope("agents.look")).toBe("read");
    expect(callScope("agent.install")).toBe("manage");
    expect(callScope("agent.update")).toBe("manage");
    // A sign-in opens a browser on the engine's computer: the owner's own app only.
    expect(callScope("agent.sign-in")).toBe("owner");
    expect(callScope("agent.sign-in.stop")).toBe("owner");
  });
});

describe("the shell's agents", () => {
  it("carries the list after the first follow's look and after an install ends", async () => {
    const folder = tempDir("agents-path-");
    const stand = setUpStand();
    const claude = claudeChecks();
    const engine = await startEngine({
      home: join(tempDir("engine-"), "home"),
      ownerSecret: SECRET,
      agents: new Map([
        ["claude", new ClaudeAdapter({ startProgram: claude.start, run: claude.run })],
      ]),
      env: { PATH: folder },
      clock: manualClock(),
      setUp: {
        start: stand.start,
        platform: "darwin",
        home: realpathSync(tempDir("person-")),
        fetch: fetchStand().get,
        canRun: () => true,
      },
    });
    onTestFinished(() => engine.close());
    const peer = await owner(engine.port);
    peer.send({ t: "follow", stream: "shell" });
    const agentsOf = (frame: Frame) => frame.agents as ShellAgent[];
    const shellUntil = async (match: (agent: ShellAgent) => boolean) => {
      for (;;) {
        const frame = await peer.next();
        if (frame.t === "shell" && match(agentsOf(frame)[0]!)) return agentsOf(frame);
      }
    };
    expect(await shellUntil((agent) => agent.state === "not-found")).toMatchObject([
      { agent: "claude", canInstall: true, installing: false },
    ]);
    peer.send({ t: "call", id: "c1", kind: "agent.install", payload: { agent: "claude" } });
    await shellUntil((agent) => agent.installing);
    await until(() => expect(stand.children).toHaveLength(1));
    placeProgram(folder, "claude");
    stand.children[0]!.exit(0);
    await shellUntil((agent) => agent.state === "not-signed-in" && !agent.installing);
  });
});

/** Both real adapters on stand-in starters, with both programs on the PATH. */
function standInAgents() {
  const folder = tempDir("agents-path-");
  placeProgram(folder, "claude");
  placeProgram(folder, "codex");
  const claude = claudeChecks();
  const codex = codexChecks();
  const agents = new Map<string, AgentAdapter>([
    ["claude", new ClaudeAdapter({ startProgram: claude.start, run: claude.run })],
    ["codex", new CodexAdapter({ version: "0.0.0", start: codex.start })],
  ]);
  const started = () => claude.state.calls.length + codex.state.launches.length;
  return { folder, claude, codex, agents, started };
}

describe("an engine nobody follows", () => {
  async function engineWith() {
    const stand = standInAgents();
    const setUp = setUpStand();
    const clock = manualClock();
    const engine = await startEngine({
      home: join(tempDir("engine-"), "home"),
      ownerSecret: SECRET,
      agents: stand.agents,
      env: { PATH: stand.folder },
      clock,
      setUp: { start: setUp.start, platform: "darwin", home: tempDir("person-") },
    });
    onTestFinished(() => engine.close());
    return { ...stand, setUp, clock, engine };
  }

  it("starts no agent program, however long it runs", async () => {
    const { started, setUp, clock, engine } = await engineWith();
    await owner(engine.port);
    await settle();
    clock.advance(60 * 60_000);
    await settle();
    expect(started()).toBe(0);
    expect(setUp.launches).toEqual([]);
  });

  it("looks once when a client first follows the shell: looking, then each state", async () => {
    const { claude, codex, engine } = await engineWith();
    const peer = await owner(engine.port);
    peer.send({ t: "follow", stream: "shell" });
    const first = await peer.next();
    expect((first.agents as ShellAgent[]).map(({ state }) => state)).toEqual([
      "looking",
      "looking",
    ]);
    for (;;) {
      const frame = await peer.next();
      const states = (frame.agents as ShellAgent[]).map(({ state }) => state);
      if (states.every((state) => state === "not-signed-in")) break;
    }
    expect(claude.state.calls).toHaveLength(2);
    expect(codex.state.launches).toHaveLength(1);
  });

  it("shares a look between followers that arrive together, and repeats none within a minute", async () => {
    const { started, clock, engine } = await engineWith();
    const first = await owner(engine.port);
    const second = await owner(engine.port);
    first.send({ t: "follow", stream: "shell" });
    second.send({ t: "follow", stream: "shell" });
    await until(() => expect(started()).toBe(3));
    await settle();
    expect(started()).toBe(3);

    clock.advance(FOLLOW_LOOK_MS - 1);
    const third = await owner(engine.port);
    third.send({ t: "follow", stream: "shell" });
    await third.next();
    await settle();
    expect(started()).toBe(3);

    clock.advance(1);
    const fourth = await owner(engine.port);
    fourth.send({ t: "follow", stream: "shell" });
    await until(() => expect(started()).toBe(6));
  });

  it("starts nothing through clawtrate-engine's own path with no client", async () => {
    const stand = standInAgents();
    const folder = tempDir("engine-run-");
    writeFileSync(join(folder, "secret"), `${SECRET}\n`);
    const stdin = new PassThrough();
    const running = await runEngine({
      argv: [
        "--home",
        join(folder, "home"),
        "--secret-fd",
        String(openSync(join(folder, "secret"), "r")),
      ],
      agents: stand.agents,
      env: { PATH: stand.folder },
      stdin,
      stdout: new PassThrough(),
    });
    onTestFinished(() => running.engine.close());
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(stand.started()).toBe(0);
    stdin.end();
    await running.closed;
    expect(stand.started()).toBe(0);
  });
});

describe("the close", () => {
  const CLOSING = { refused: "The engine is closing." };
  const KINDS = [
    ...["agents.look", "agent.install", "agent.update", "agent.sign-in", "agent.sign-in.stop"],
  ];

  it("refuses every call from its first moment, starts nothing and leaves no timer", async () => {
    const { work, folder, claude, codex, stand, fetcher, clock, call } = setUpWork();
    placeProgram(folder, "claude");
    const closed = work.close();
    for (const kind of KINDS) expect(await call(kind, { agent: "claude" })).toEqual(CLOSING);
    await closed;
    work.followed();
    await work.lookAll();
    expect(claude.state.calls).toEqual([]);
    expect(codex.state.launches).toEqual([]);
    expect(fetcher.asked).toEqual([]);
    expect(stand.launches).toEqual([]);
    expect(clock.armed()).toBe(0);
  });

  it("starts no sign-in whose first look was under way, and acts on no look it cut", async () => {
    const { work, folder, claude, stand, clock, call, entry } = setUpWork();
    placeProgram(folder, "claude");
    claude.state.signed = "slow";
    const signingIn = call("agent.sign-in", { agent: "claude" });
    await until(() => expect(claude.state.calls).toHaveLength(2));
    await work.close();
    expect(await signingIn).toEqual(CLOSING);
    expect(stand.launches).toEqual([]);
    expect(entry("claude")).toMatchObject({ signingIn: false, lastSignIn: null });
    expect(clock.armed()).toBe(0);
  });

  it("ends a sign-in under way, and nothing of it looks or fires after", async () => {
    const { work, folder, claude, stand, clock, call } = setUpWork();
    placeProgram(folder, "claude");
    await call("agent.sign-in", { agent: "claude" });
    await work.close();
    expect(stand.children[0]!.ends).toBe(1);
    expect(clock.armed()).toBe(0);
    const calls = claude.state.calls.length;
    clock.advance(SIGN_IN_LIMIT_MS);
    stand.children[0]!.exit(0);
    await settle();
    expect(claude.state.calls).toHaveLength(calls);
  });

  it("stops a fetch in flight: nothing is written or run", async () => {
    const { work, stand, fetcher, clock, call, attempts } = setUpWork();
    const { signals } = fetcher;
    fetcher.answer = () => "slow";
    const installing = call("agent.install", { agent: "claude" });
    await until(() => expect(signals).toHaveLength(1));
    await work.close();
    expect(await installing).toEqual(CLOSING);
    expect(signals[0]!.aborted).toBe(true);
    expect(attempts()).toEqual([]);
    expect(stand.launches).toEqual([]);
    expect(clock.armed()).toBe(0);
  });

  it("leaves an installer that has started to finish, and nothing of the engine watches it", async () => {
    const { work, claude, stand, clock, call, records, attempts } = setUpWork();
    const installing = call("agent.install", { agent: "claude" });
    await until(() => expect(stand.children).toHaveLength(1));
    await work.close();
    expect(await installing).toEqual(CLOSING);
    expect(clock.armed()).toBe(0);
    const calls = claude.state.calls.length;
    stand.children[0]!.exit(0);
    await settle();
    expect(stand.children[0]!.ends).toBe(0);
    expect(claude.state.calls).toHaveLength(calls);
    expect(records("claude").names()).toHaveLength(1);
    expect(attempts()).toHaveLength(1);
  });

  it("is first in the engine's own close, before its socket stops taking calls", async () => {
    const stand = standInAgents();
    const setUp = setUpStand();
    const engine = await startEngine({
      home: join(tempDir("engine-"), "home"),
      ownerSecret: SECRET,
      agents: stand.agents,
      env: { PATH: stand.folder },
      clock: manualClock(),
      setUp: { start: setUp.start, platform: "darwin", home: tempDir("person-") },
    });
    const peer = await owner(engine.port);
    const closed = engine.close();
    peer.send({ t: "call", id: "late", kind: "agent.sign-in", payload: { agent: "claude" } });
    await closed;
    expect(setUp.launches).toEqual([]);
    expect(stand.started()).toBe(0);
  });
});

describe("a look cut short", () => {
  /** A Claude whose every look answers what `look.next` gives: a stand-in adapter, no program. */
  const stubbed = () => {
    const look = { next: (): Promise<AgentLook> => new Promise(() => {}) };
    const adapter = {
      kind: "claude",
      look: () => look.next(),
      signInLaunch: async () => ({ command: "claude", args: ["auth", "login"] }),
    } as unknown as AgentAdapter;
    return { ...setUpWork({ agents: new Map([["claude", adapter]]) }), look };
  };
  const MODEL = { id: "m-1", name: "M one", isDefault: true, efforts: [], fast: false };
  const never = () => new Promise<AgentLook>(() => {});
  const failing = () => Promise.reject(new Error("The program could not be started."));

  it("#7464: a failed check cannot turn a missing paid plan into Ready", async () => {
    const { work, entry, look } = stubbed();
    look.next = async () => ({ found: true, signedIn: true, noPlanNamed: true });
    await work.lookAll();
    look.next = failing;
    await work.lookAll();
    expect(entry("claude")).toMatchObject({ state: "needs-plan", checkFailed: "failed" });
    expect(work.signInOf({ id: "claude", agent: "claude", isDefault: true })).not.toHaveProperty(
      "namesNoPaidPlan",
    );
  });

  it("keeps a finished ready look's state, plan and models through one cut short, failed or that could not look", async () => {
    const { work, clock, entry, look } = stubbed();
    look.next = async () => ({ found: true, signedIn: true, plan: "max", models: [MODEL] });
    await work.lookAll();
    const ready = entry("claude");
    expect(ready).toMatchObject({ state: "ready", plan: "max", models: [{ id: "m-1" }] });
    look.next = never;
    const looked = work.lookAll();
    clock.advance(LOOK_DEADLINE_MS);
    await looked;
    // Each says why it didn't finish, and nothing else changes.
    expect(entry("claude")).toEqual({ ...ready, lookedAt: clock.now(), checkFailed: "timed-out" });
    look.next = failing;
    await work.lookAll();
    expect(entry("claude")).toEqual({ ...ready, lookedAt: clock.now(), checkFailed: "failed" });
    look.next = async () => COULD_NOT_LOOK;
    await work.lookAll();
    expect(entry("claude")).toEqual({
      ...ready,
      lookedAt: clock.now(),
      checkFailed: "could-not-look",
    });
  });

  const BROKEN: AgentLook = { found: true, couldNotLook: true, brokenCopy: "file-1" };
  const READY: AgentLook = { found: true, signedIn: true, plan: "max", models: [MODEL] };
  /** Agent work whose looks answer `answers` in turn, the last one again once they run out. */
  const answering = () => {
    const stand = stubbed();
    const looks = { answers: [] as (() => Promise<AgentLook>)[], made: 0 };
    stand.look.next = () => {
      looks.made += 1;
      return (looks.answers.length > 1 ? looks.answers.shift()! : looks.answers[0]!)();
    };
    /** Looks once more: past the wait for the second try, or, cut short, to the look's end. */
    const lookOnce = async (cutShort = false) => {
      const looked = stand.work.lookAll();
      await settle();
      if (!cutShort) {
        stand.clock.advance(START_AGAIN_MS - 1);
        await settle();
        const before = looks.made;
        stand.clock.advance(1);
        await settle();
        const tried = looks.made - before;
        await looked;
        return tried;
      }
      stand.clock.advance(START_AGAIN_MS);
      await settle();
      stand.clock.advance(LOOK_DEADLINE_MS);
      await looked;
      return 0;
    };
    return { ...stand, looks, lookOnce };
  };

  it("#8989: a program that didn't start is tried once more, two seconds later, and only then doesn't start", async () => {
    for (const first of [undefined, READY, { found: true, signedIn: false } as AgentLook]) {
      const { looks, lookOnce, entry } = answering();
      if (first !== undefined) {
        looks.answers = [async () => first];
        // One that starts is tried once.
        expect(await lookOnce()).toBe(0);
      }
      looks.answers = [async () => BROKEN];
      expect(await lookOnce()).toBe(1);
      expect(entry("claude")).toMatchObject({
        ...{ state: "unchecked", doesntStart: true, checkFailed: "could-not-look" },
        // Nothing of it is offered: the engine would put another copy beside it.
        ...{ canInstall: false, canSignIn: false },
      });
      expect(JSON.stringify(entry("claude"))).not.toContain("file-1");
    }
  });

  it("#8989: one that starts the second time is what that look says, with nothing of the first", async () => {
    for (const next of [READY, { found: true, signedIn: false } as AgentLook]) {
      const { looks, lookOnce, entry } = answering();
      looks.answers = [async () => BROKEN, async () => next];
      expect(await lookOnce()).toBe(1);
      expect(entry("claude").state).toBe(next === READY ? "ready" : "not-signed-in");
      for (const none of ["doesntStart", "checkFailed"])
        expect(entry("claude")).not.toHaveProperty(none);
    }
  });

  it("#8989: a look that takes too long, or whose second try does, couldn't check", async () => {
    for (const answers of [
      [never],
      [async () => BROKEN, never],
      [async () => BROKEN, failing],
      [async () => BROKEN, async () => COULD_NOT_LOOK],
    ]) {
      const { looks, lookOnce, entry } = answering();
      looks.answers = [...answers];
      await lookOnce(answers.at(-1) === never);
      expect(entry("claude").state).toBe("unchecked");
      expect(entry("claude")).not.toHaveProperty("doesntStart");
    }
  });

  it("#8989: with no time left for a second try, a look couldn't check", async () => {
    const { work, looks, clock, entry } = answering();
    const { promise, resolve } = Promise.withResolvers<AgentLook>();
    looks.answers = [() => promise];
    const looked = work.lookAll();
    await settle();
    clock.advance(LOOK_DEADLINE_MS - START_AGAIN_MS + 1);
    resolve(BROKEN);
    await settle();
    clock.advance(START_AGAIN_MS - 1);
    await looked;
    expect(looks.made).toBe(1);
    expect(entry("claude")).toMatchObject({ state: "unchecked", checkFailed: "timed-out" });
    expect(entry("claude")).not.toHaveProperty("doesntStart");
  });

  it("#8989: it doesn't start until a look says otherwise: not while one runs, nor after one cut short", async () => {
    const { work, looks, lookOnce, clock, entry, call } = answering();
    looks.answers = [async () => BROKEN];
    await lookOnce();
    looks.answers = [never];
    await lookOnce(true);
    expect(entry("claude")).toMatchObject({ doesntStart: true, checkFailed: "timed-out" });
    // It started, and its sign-in couldn't be read: it may be used again.
    looks.answers = [async () => COULD_NOT_LOOK];
    await work.lookAll();
    expect(entry("claude").state).toBe("unchecked");
    expect(entry("claude")).not.toHaveProperty("doesntStart");
    looks.answers = [async () => BROKEN];
    await lookOnce();
    looks.answers = [async () => READY];
    clock.advance(LOOK_AGAIN_MS);
    await call("agents.look", { subscription: "claude", fresh: true });
    expect(entry("claude").state).toBe("ready");
    expect(entry("claude")).not.toHaveProperty("doesntStart");
  });

  it("#8989: one that doesn't start is the same copy only while its file is the same", async () => {
    const { looks, lookOnce, entry } = answering();
    looks.answers = [async () => BROKEN];
    await lookOnce();
    expect(entry("claude")).not.toHaveProperty("sameCopy");
    await lookOnce();
    expect(entry("claude")).toMatchObject({ doesntStart: true, sameCopy: true });
    // Installed again over itself, and it still doesn't start.
    looks.answers = [async () => ({ ...BROKEN, brokenCopy: "file-2" })];
    await lookOnce();
    expect(entry("claude")).toMatchObject({ doesntStart: true });
    expect(entry("claude")).not.toHaveProperty("sameCopy");
    // A file that couldn't be read is no file to compare.
    looks.answers = [async () => ({ ...BROKEN, brokenCopy: "" })];
    await lookOnce();
    await lookOnce();
    expect(entry("claude")).not.toHaveProperty("sameCopy");
  });

  it("#8989: a named subscription's own look leaves what its agent's row says, and what it had", async () => {
    const { looks, lookOnce, addSubscription, clock, call, entry } = answering();
    const named = addSubscription("claude");
    looks.answers = [async () => READY];
    await lookOnce();
    await call("agents.look", { subscription: named.id });
    looks.answers = [async () => BROKEN];
    clock.advance(LOOK_AGAIN_MS);
    const looked = call("agents.look", { subscription: named.id, fresh: true });
    await settle();
    clock.advance(START_AGAIN_MS);
    expect(await looked).toMatchObject({
      value: { state: "ready", checkFailed: "could-not-look" },
    });
    expect(entry("claude")).toMatchObject({ state: "ready" });
  });

  it("#8989: no app is told the file of a program that doesn't start, a Member's or an Owner's", async () => {
    const file = "2049 77 512 1 /opt/tools/bin/claude";
    /** All that an app is told of one subscription's look. */
    const TOLD =
      "subscription agent state plan signedOutBecause launcherRefused sameCopy checkFailed " +
      "models modelsListed modelsAt signingIn lastSignIn";
    for (const [look, says] of [
      [
        { ...BROKEN, brokenCopy: file },
        { state: "unchecked", checkFailed: "could-not-look" },
      ],
      [
        { found: false, launcherRefused: true, brokenCopy: file },
        { state: "not-found", launcherRefused: true },
      ],
    ] as [AgentLook, object][]) {
      const { looks, clock, record, path, work, addSubscription } = answering();
      const named = addSubscription("claude");
      looks.answers = [async () => look];
      const db = new DatabaseSync(path);
      onTestFinished(() => db.close());
      const credential = addDevice(record, db, "sam", ["read"]);
      addPerson(db, "sam", "member");
      const { port } = await serve(record, { programs: work, callers: work.callers });
      const member = await connect(port);
      member.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
      expect(await member.next()).toMatchObject({ t: "welcome" });
      const told: string[] = [];
      const until = async (peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> => {
        for (;;) {
          const frame = await peer.next();
          told.push(JSON.stringify(frame));
          if (match(frame)) return frame;
        }
      };
      for (const peer of [await owner(port), member])
        for (const payload of [
          { subscription: "claude", fresh: true },
          { subscription: "claude" },
          { subscription: named.id, fresh: true },
          { subscription: named.id },
          { fresh: true },
        ]) {
          const id = randomUUID();
          let answer: Frame | undefined;
          peer.send({ t: "call", id, kind: "agents.look", payload });
          void until(peer, (frame) => frame.id === id).then((frame) => (answer = frame));
          await vi.waitFor(() => {
            // The first try is made, and its second waits.
            if (looks.made % 2 === 1) clock.advance(START_AGAIN_MS);
            expect(answer).toMatchObject({ ok: true });
          });
          if (payload.subscription === undefined) continue;
          const value = answer!.value as Frame;
          if (payload.fresh) expect(value).toMatchObject(says);
          // The Member's look finds the very copy that the Owner's found.
          if (payload.fresh && payload.subscription === "claude")
            expect(value.sameCopy).toBe(peer === member ? true : undefined);
          expect(Object.keys(value).filter((each) => !TOLD.split(" ").includes(each))).toEqual([]);
        }
      member.send({ t: "follow", stream: "shell" });
      const shell = await until(member, (frame) => frame.t === "shell");
      expect(shell.agents).toMatchObject([{ agent: "claude", sameCopy: true }]);
      for (const each of told) expect(each).not.toContain("/opt/tools");
    }
  });

  it("keeps not signed in, or not found, through a look that does not finish", async () => {
    const { work, clock, entry, look } = stubbed();
    for (const found of [
      { found: true, signedIn: false },
      { found: false },
    ] satisfies AgentLook[]) {
      look.next = async () => found;
      await work.lookAll();
      const kept = entry("claude");
      expect(kept.state).toBe(found.found ? "not-signed-in" : "not-found");
      look.next = never;
      const looked = work.lookAll();
      clock.advance(LOOK_DEADLINE_MS);
      await looked;
      expect(entry("claude")).toEqual({ ...kept, lookedAt: clock.now(), checkFailed: "timed-out" });
      look.next = failing;
      await work.lookAll();
      expect(entry("claude")).toEqual({ ...kept, lookedAt: clock.now(), checkFailed: "failed" });
    }
  });

  it("is unchecked with no finished look kept, until the next agents.look finishes one", async () => {
    const { work, entry, call, look } = stubbed();
    for (const next of [failing, async () => COULD_NOT_LOOK]) {
      look.next = next;
      await work.lookAll();
      expect(entry("claude")).toMatchObject({
        state: "unchecked",
        canInstall: false,
        canSignIn: false,
      });
    }
    // At once: a look that did not finish is not held, so this one looks again.
    look.next = async () => ({ found: true, signedIn: false });
    expect(await call("agents.look")).toMatchObject({
      value: {
        agents: [{ agent: "claude", state: "not-signed-in", canInstall: true, canSignIn: true }],
      },
    });
  });

  it("answers a named subscription's look that does not finish with its last finished state, or unchecked", async () => {
    const { clock, call, look, addSubscription } = stubbed();
    const named = addSubscription("claude");
    look.next = failing;
    expect(await call("agents.look", { subscription: named.id })).toMatchObject({
      value: { state: "unchecked" },
    });
    look.next = async () => ({ found: true, signedIn: true, plan: "max", models: [MODEL] });
    const ready = await call("agents.look", { subscription: named.id });
    expect(ready).toMatchObject({
      value: { state: "ready", plan: "max", models: [{ id: "m-1" }] },
    });
    clock.advance(LOOK_AGAIN_MS);
    look.next = never;
    const cut = call("agents.look", { subscription: named.id });
    clock.advance(LOOK_DEADLINE_MS);
    const keptWith = (checkFailed: string) => ({
      value: { ...(ready as { value: object }).value, checkFailed },
    });
    expect(await cut).toEqual(keptWith("timed-out"));
    look.next = failing;
    expect(await call("agents.look", { subscription: named.id })).toEqual(keptWith("failed"));
  });

  it("finds nothing and clears no start record, at its deadline or at the close", async () => {
    const { work, folder, claude, clock, records } = setUpWork();
    placeProgram(folder, "claude");
    records("claude").reserve(clock.now());
    claude.state.signed = "slow";
    const looked = work.lookAll();
    await until(() => expect(claude.state.calls).toHaveLength(2));
    clock.advance(LOOK_DEADLINE_MS);
    await looked;
    expect(records("claude").names()).toHaveLength(1);
    void work.lookAll();
    await until(() => expect(claude.state.calls).toHaveLength(4));
    await work.close();
    expect(records("claude").names()).toHaveLength(1);
  });

  it("is not taken by an install for a program that is there", async () => {
    const { folder, claude, stand, fetcher, clock, call } = setUpWork();
    placeProgram(folder, "claude");
    claude.state.signed = "slow";
    const installing = call("agent.install", { agent: "claude" });
    await until(() => expect(claude.state.calls).toHaveLength(2));
    clock.advance(LOOK_DEADLINE_MS);
    expect(await installing).toEqual({ value: { result: "failed", reason: "cannot-start" } });
    expect(fetcher.asked).toEqual([]);
    expect(stand.launches).toEqual([]);
  });
});

describe("what a row shows", () => {
  it("is looking while a look a client asked for runs, and only then", async () => {
    const { work, folder, claude, clock, call, entry } = setUpWork();
    placeProgram(folder, "claude");
    await work.lookAll();
    expect(entry("claude").state).toBe("not-signed-in");
    const held = gate();
    claude.state.gate = held.promise;
    clock.advance(LOOK_AGAIN_MS);
    const asked = call("agents.look");
    await until(() => expect(entry("claude").state).toBe("looking"));
    held.open();
    await asked;
    expect(entry("claude").state).toBe("not-signed-in");
  });

  it("keeps its state through the engine's own looks while a sign-in is under way", async () => {
    const { folder, claude, clock, call, entry } = setUpWork();
    placeProgram(folder, "claude");
    await call("agent.sign-in", { agent: "claude" });
    const held = gate();
    claude.state.gate = held.promise;
    const auths = () => claude.state.calls.filter((each) => each.args[0] === "auth").length;
    const before = auths();
    clock.advance(SIGN_IN_LOOK_MS);
    await until(() => expect(auths()).toBe(before + 1));
    expect(entry("claude")).toMatchObject({ state: "not-signed-in", signingIn: true });
    held.open();
  });

  it("tells nothing when only lookedAt moves", async () => {
    const { work, folder, clock, entry } = setUpWork();
    placeProgram(folder, "claude");
    let told = 0;
    work.subscribe(() => (told += 1));
    await work.lookAll();
    const after = told;
    clock.advance(1_000);
    await work.lookAll();
    expect(entry("claude").lookedAt).toBe(1_000);
    expect(told).toBe(after);
  });

  it("never shows installing or signing in for one that answers at once or fails before it starts", async () => {
    const { work, folder, claude, fetcher, call } = setUpWork();
    const seen: ShellAgent[][] = [];
    work.subscribe(() => seen.push(work.list()));
    fetcher.answer = () => answer(404);
    expect(await call("agent.install", { agent: "claude" })).toEqual({
      value: { result: "failed", reason: "download-failed" },
    });
    placeProgram(folder, "claude");
    placeProgram(folder, "codex");
    expect(await call("agent.install", { agent: "codex" })).toEqual({
      value: { result: "already" },
    });
    claude.state.signed = "yes";
    expect(await call("agent.sign-in", { agent: "claude" })).toEqual({
      value: { result: "already" },
    });
    expect(seen.flat().some((each) => each.installing || each.signingIn)).toBe(false);
  });
});

describe("an install's start on record", () => {
  it("is busy while young, unfinished once older, and gone when the program is found", async () => {
    const { work, folder, stand, clock, call, entry, records, byBot } = setUpWork();
    records("claude").reserve(clock.now());
    expect(await call("agent.install", { agent: "claude" })).toEqual({
      value: { result: "failed", reason: "busy" },
    });
    clock.advance(INSTALL_HOLD_MS);
    expect(await byBot("claude")).toEqual({
      value: { result: "failed", reason: "unfinished" },
    });
    expect(entry("claude")).toMatchObject({ state: "not-found", installUnfinished: true });
    placeProgram(folder, "claude");
    clock.advance(LOOK_AGAIN_MS);
    expect(await call("agent.install", { agent: "claude" })).toEqual({
      value: { result: "already" },
    });
    expect(records("claude").names()).toEqual([]);
    expect(entry("claude").installUnfinished).toBe(false);
    await work.lookAll();
    expect(stand.launches).toEqual([]);
  });

  it("#5403: once older, gives way to a person's install, and never to a bot's", async () => {
    const { stand, fetcher, clock, call, records, byBot } = setUpWork();
    const old = records("claude").reserve(clock.now())!;
    clock.advance(INSTALL_HOLD_MS);
    expect(await byBot("claude")).toEqual({ value: { result: "failed", reason: "unfinished" } });
    expect(fetcher.asked).toEqual([]);
    expect(records("claude").names()).toEqual([old.name]);

    const pressed = call("agent.install", { agent: "claude" });
    await until(() => expect(stand.children).toHaveLength(1));
    const [now, ...more] = records("claude").names();
    expect(more).toEqual([]);
    expect(now).not.toBe(old.name);
    stand.children[0]!.exit(1);
    expect(await pressed).toEqual({ value: { result: "failed", reason: "installer-failed" } });
    expect(records("claude").names()).toEqual([]);
  });

  it("#5403: stays when the installer couldn't be fetched, so the next look still tells of it", async () => {
    const { fetcher, stand, clock, call, records } = setUpWork();
    const old = records("claude").reserve(clock.now())!;
    clock.advance(INSTALL_HOLD_MS);
    fetcher.answer = () => answer(404);
    expect(await call("agent.install", { agent: "claude" })).toEqual({
      value: { result: "failed", reason: "download-failed" },
    });
    expect(records("claude").names()).toEqual([old.name]);
    expect(stand.launches).toEqual([]);
  });

  it("#5403: whose installer still runs holds the lock: a person's install is busy", async () => {
    const { stand, clock, call, records } = setUpWork();
    records("claude").reserve(clock.now());
    clock.advance(INSTALL_HOLD_MS);
    const pressed = call("agent.install", { agent: "claude" });
    await until(() => expect(stand.children).toHaveLength(1));
    stand.children[0]!.exit(LOCK_BUSY);
    expect(await pressed).toEqual({ value: { result: "failed", reason: "busy" } });
    expect(records("claude").names()).toHaveLength(1);
  });

  it("#5403: however old, answers busy while the installer this engine started still runs", async () => {
    const { stand, fetcher, clock, call, records, byBot } = setUpWork();
    const late = call("agent.install", { agent: "claude" });
    await until(() => expect(stand.children).toHaveLength(1));
    const left = records("claude").names();
    clock.advance(INSTALL_LIMIT_MS);
    expect(await late).toEqual({ value: { result: "failed", reason: "timed-out" } });
    // Older than the ten minutes, and its installer is still there.
    const asked = fetcher.asked.length;
    const busy = { value: { result: "failed", reason: "busy" } };
    expect(await call("agent.install", { agent: "claude" })).toEqual(busy);
    expect(await byBot("claude")).toEqual(busy);
    expect(fetcher.asked).toHaveLength(asked);
    expect(records("claude").names()).toEqual(left);
    expect(stand.launches).toHaveLength(1);

    // Seen to end: a person's press goes on.
    stand.children[0]!.exit(null);
    const again = call("agent.install", { agent: "claude" });
    await until(() => expect(stand.children).toHaveLength(2));
    stand.children[1]!.exit(1);
    expect(await again).toEqual({ value: { result: "failed", reason: "installer-failed" } });
  });

  it("#5403: gives way once that installer has ended, though its process id is another program's now", async () => {
    // Each program gets the id of one that runs: this test's own.
    const programs: EventEmitter[] = [];
    const spawn = () => {
      const program = Object.assign(new EventEmitter(), { pid: process.pid, kill: () => true });
      programs.push(program);
      return program;
    };
    const start = setUpStarter(spawn as unknown as Parameters<typeof setUpStarter>[0]);
    const { clock, call } = setUpWork({ start });
    const late = call("agent.install", { agent: "claude" });
    await until(() => expect(programs).toHaveLength(1));
    clock.advance(INSTALL_LIMIT_MS);
    expect(await late).toEqual({ value: { result: "failed", reason: "timed-out" } });
    expect(await call("agent.install", { agent: "claude" })).toEqual({
      value: { result: "failed", reason: "busy" },
    });
    programs[0]!.emit("exit", 1, null);
    const again = call("agent.install", { agent: "claude" });
    await until(() => expect(programs).toHaveLength(2));
    programs[1]!.emit("exit", 1, null);
    expect(await again).toEqual({ value: { result: "failed", reason: "installer-failed" } });
  });

  it("is left in place, with its script, when the engine stops waiting at the limit", async () => {
    const { stand, clock, call, records, attempts } = setUpWork();
    const late = call("agent.install", { agent: "claude" });
    await until(() => expect(stand.children).toHaveLength(1));
    clock.advance(INSTALL_LIMIT_MS);
    expect(await late).toEqual({ value: { result: "failed", reason: "timed-out" } });
    expect(stand.children[0]!.ends).toBe(0);
    expect(records("claude").names()).toHaveLength(1);
    expect(attempts()).toHaveLength(1);
  });
});

describe("what an install says while it runs", () => {
  /** Codex's install begun with the stand-in installer, whose row is read a second later. */
  const begun = async (options: Parameters<typeof setUpWork>[0] = {}) => {
    const work = setUpWork(options);
    const pressed = work.call("agent.install", { agent: "codex" });
    await until(() => expect(work.stand.children).toHaveLength(1));
    const child = work.stand.children[0]!;
    const shows = () => {
      const { installing, installStep, installSize, installSlow } = work.entry("codex");
      return { installing, installStep, installSize, installSlow };
    };
    const print = (line: string) => {
      child.print(line);
      work.clock.advance(INSTALL_STEP_MS);
      return shows();
    };
    return { ...work, pressed, child, shows, print };
  };
  const running = (
    installStep?: string,
    installSize?: string,
    installSlow?: true,
  ): Record<string, unknown> => ({ installing: true, installStep, installSize, installSlow });

  it("#6602: a quick install says each step as it comes, and nothing once it is over", async () => {
    const work = setUpWork();
    const { folder, stand, fetcher, clock, call, entry } = work;
    const fetched = gate();
    fetcher.answer = () => ({
      ...answer(200),
      body: (async function* () {
        await fetched.promise;
        yield SCRIPT;
      })(),
    });
    const seen: string[] = [];
    work.work.subscribe(() => {
      const { installStep, installSlow } = entry("codex");
      const now = `${installStep}${installSlow ? " slow" : ""}`;
      if (seen.at(-1) !== now) seen.push(now);
    });
    const pressed = call("agent.install", { agent: "codex" });
    await until(() => expect(entry("codex").installStep).toBe("fetch"));
    expect(entry("codex").installing).toBe(false);
    fetched.open();
    await until(() => expect(stand.children).toHaveLength(1));
    const child = stand.children[0]!;
    // Its installer has said nothing yet, so neither does the row.
    expect(entry("codex")).toMatchObject({ installing: true });
    expect(entry("codex")).not.toHaveProperty("installStep");
    for (const line of ["==> Installing Codex CLI", "==> Downloading Codex CLI"]) child.print(line);
    clock.advance(INSTALL_STEP_MS);
    child.print("==> Installing standalone package to /srv/someone/private");
    clock.advance(INSTALL_STEP_MS);
    expect(JSON.stringify(entry("codex"))).not.toContain("someone");
    placeProgram(folder, "codex");
    child.exit(0);
    expect(await pressed).toEqual({ value: { result: "installed" } });
    expect(seen.filter((step) => step !== "undefined")).toEqual([
      "fetch",
      "download",
      "place",
      "check",
    ]);
    expect(entry("codex")).not.toHaveProperty("installStep");
    expect(clock.armed()).toBe(0);
  });

  it("#6602: a download's size shows only when the installer gives it, and goes with that step", async () => {
    const { print, child, pressed } = await begun();
    expect(print("==> Downloading Codex CLI")).toEqual(running("download"));
    expect(print("==> Downloading Codex CLI (187.5 MB)")).toEqual(running("download", "187.5 MB"));
    expect(print("==> Installing standalone package to /x")).toEqual(running("place"));
    child.exit(1);
    await pressed;
  });

  it("#6602: an install says it is slow after thirty seconds, whatever its step, and not before", async () => {
    const { clock, shows, print, child, pressed, entry } = await begun();
    clock.advance(INSTALL_SLOW_MS - 1);
    expect(shows()).toEqual(running());
    clock.advance(1);
    expect(shows()).toEqual(running(undefined, undefined, true));
    expect(print("==> Downloading Codex CLI")).toEqual(running("download", undefined, true));
    child.exit(1);
    await pressed;
    expect(entry("codex")).not.toHaveProperty("installSlow");
    // The next one starts anew.
    const again = await begun();
    expect(again.shows()).toEqual(running());
    again.child.exit(1);
    await again.pressed;
  });

  it("#6602: an install that fails says the last step its installer named, and Try again starts one more", async () => {
    const { child, pressed, call, stand, attempts } = await begun();
    child.print("==> Downloading Codex CLI");
    child.exit(1);
    expect(await pressed).toEqual({
      value: { result: "failed", reason: "installer-failed", during: "download" },
    });
    const again = call("agent.install", { agent: "codex" });
    await until(() => expect(stand.children).toHaveLength(2));
    expect(stand.launches).toHaveLength(2);
    stand.children[1]!.exit(1);
    // One that named none says none, never the step of the try before.
    expect(await again).toEqual({ value: { result: "failed", reason: "installer-failed" } });
    expect(attempts()).toEqual([]);
  });

  it("#6602: Try again on a stalled install starts no second one while it runs, and a late end shows by itself", async () => {
    const { folder, child, clock, pressed, call, stand, entry, print } = await begun();
    print("==> Downloading Codex CLI");
    clock.advance(INSTALL_LIMIT_MS);
    expect(await pressed).toEqual({
      value: { result: "failed", reason: "timed-out", during: "download" },
    });
    expect(await call("agent.install", { agent: "codex" })).toEqual({
      value: { result: "failed", reason: "busy" },
    });
    expect(stand.launches).toHaveLength(1);
    expect(child.ends).toBe(0);
    // It still runs, so no row says that it was cut off.
    expect(entry("codex").installUnfinished).toBe(false);
    placeProgram(folder, "codex");
    child.exit(0);
    await until(() => expect(entry("codex").state).toBe("not-signed-in"));
    expect(await call("agent.install", { agent: "codex" })).toEqual({
      value: { result: "already" },
    });
    expect(stand.launches).toHaveLength(1);
  });

  it("#6602: a stalled install whose installer then fails says so by itself, and Try again starts one more", async () => {
    const { child, clock, pressed, call, stand, entry } = await begun();
    clock.advance(INSTALL_LIMIT_MS);
    expect(await pressed).toEqual({ value: { result: "failed", reason: "timed-out" } });
    expect(entry("codex").installUnfinished).toBe(false);
    child.exit(1);
    await until(() => expect(entry("codex").installUnfinished).toBe(true));
    const again = call("agent.install", { agent: "codex" });
    await until(() => expect(stand.children).toHaveLength(2));
    stand.children[1]!.exit(1);
    expect(await again).toEqual({ value: { result: "failed", reason: "installer-failed" } });
  });

  it("#6602: what an installer prints has no name in its folder, and only a whole line's step and size leave it", async () => {
    const script = join(tempDir("attempt-"), "install.sh");
    writeFileSync(script, "");
    const output = outputOf(script)!;
    onTestFinished(() => closeSync(output));
    expect(readdirSync(dirname(script))).toEqual(["install.sh"]);
    const codex = INSTALLERS.codex!;
    expect(stepSaid(output, codex)).toBeUndefined();
    const child = setUpStarter()(
      {
        command: "/bin/sh",
        args: ["-c", "echo someone private; echo '==> Downloading Codex CLI (2 GB)' >&2"],
        cwd: dirname(script),
        env: {},
      },
      output,
    );
    expect(await child.exited).toMatchObject({ code: 0 });
    expect(stepSaid(output, codex)).toEqual({ step: "download", size: "2 GB" });
    writeSync(output, "==> Installing standalone package");
    expect(stepSaid(output, codex)).toEqual({ step: "download", size: "2 GB" });
    writeSync(output, " to /x\n");
    expect(stepSaid(output, codex)).toEqual({ step: "place" });
    // An installer with no lines of its own names none, whatever it prints.
    expect(stepSaid(output, INSTALLERS.opencode!)).toBeUndefined();
    // A folder that can't take the file: the install goes on without steps.
    expect(outputOf(join(dirname(script), "gone", "install.sh"))).toBeUndefined();
  });
});

describe("a sign-in stopped before it started", () => {
  it("keeps no end for it", async () => {
    const { folder, claude, stand, call, entry } = setUpWork();
    placeProgram(folder, "claude");
    claude.state.signed = "slow";
    const signingIn = call("agent.sign-in", { agent: "claude" });
    await until(() => expect(claude.state.calls).toHaveLength(2));
    expect(await call("agent.sign-in.stop", { agent: "claude" })).toEqual({
      value: { result: "stopped" },
    });
    expect(await signingIn).toEqual({ value: { result: "failed", reason: "could-not-start" } });
    expect(entry("claude")).toMatchObject({ signingIn: false, lastSignIn: null });
    expect(stand.launches).toEqual([]);
  });
});

describe("a sign-in's command", () => {
  /** Claude Code's adapter, with its sign-in's command changed by `change`. */
  class Changed extends ClaudeAdapter {
    readonly #change: (launch: ProgramLaunch) => ProgramLaunch;
    constructor(start: StartProgram, change: (launch: ProgramLaunch) => ProgramLaunch) {
      super({ startProgram: start });
      this.#change = change;
    }
    override async signInLaunch(input: Parameters<ClaudeAdapter["signInLaunch"]>[0]) {
      const launch = await super.signInLaunch(input);
      return launch && this.#change(launch);
    }
  }

  it("is refused at the start unless it is exactly the one a session's program gets", async () => {
    const changes: ((launch: ProgramLaunch) => ProgramLaunch)[] = [
      (launch) => ({ ...launch, args: [...launch.args, "--console"] }),
      (launch) => ({ ...launch, command: "/usr/bin/true" }),
      (launch) => ({ ...launch, cwd: "/tmp" }),
      (launch) => ({ ...launch, env: { ...launch.env, EXTRA: "1" } }),
      (launch) => ({ ...launch, env: { PATH: launch.env.PATH! } }),
    ];
    for (const change of changes) {
      const folder = tempDir("agents-path-");
      placeProgram(folder, "claude");
      const claude = claudeChecks();
      const stand = setUpStand();
      const work = createAgentWork({
        record: testRecord(recordPath()),
        agents: new Map<string, AgentAdapter>([["claude", new Changed(claude.start, change)]]),
        env: { PATH: folder, [MARKER]: "kept" },
        cwd: tempDir("engine-home-"),
        clock: countingClock(),
        setUp: { start: stand.start, platform: "darwin", home: tempDir("person-") },
      });
      onTestFinished(() => work.close());
      expect(
        await work.callers["agent.sign-in"]!({ agent: "claude" }, new AbortController().signal),
      ).toEqual({ value: { result: "failed", reason: "could-not-start" } });
      expect(stand.launches).toEqual([]);
    }
  });

  it("and a look's checks get exactly the agents' environment", async () => {
    const { work, folder, env, claude, codex } = setUpWork();
    placeProgram(folder, "claude");
    placeProgram(folder, "codex");
    await work.lookAll();
    for (const call of claude.state.calls) expect(call.env).toEqual(env);
    expect((codex.state.launches[0] as ProgramLaunch).env).toEqual(env);
  });
});

/** Where each agent's program is on a made-up Windows computer, under a profile of many scripts. */
const PROFILE = "C:\\Users\\Zoë Ünal & 100%\\";
const CLAUDE_EXE = `${PROFILE}.local\\bin\\claude.exe`;
const CODEX_EXE = `${PROFILE}AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe`;

/**
 * A made-up Windows computer: the program a session of each agent starts, and each file's real
 * path, a path in another letter case naming the same file unless a file has that very path, as
 * in a folder that tells case apart. A session starts each program with its environment and what
 * `added` gives for its agent, as Codex's own launcher adds its own.
 */
function windowsComputer(
  found: Partial<Record<"claude" | "codex", string>>,
  real: Readonly<Record<string, string>> = Object.fromEntries(
    Object.values(found).map((path) => [path, path]),
  ),
  added: Partial<Record<"claude" | "codex", Record<string, string>>> = {},
): WindowsPrograms {
  return {
    find: async (agent, env) => {
      const path = found[agent as "claude" | "codex"];
      return path === undefined
        ? undefined
        : { path, env: { ...env, ...added[agent as "claude" | "codex"] } };
    },
    realpath: async (path) => {
      const file = Object.hasOwn(real, path)
        ? path
        : Object.keys(real).find((each) => each.toUpperCase() === path.toUpperCase());
      if (file === undefined) throw new Error("no such file");
      return real[file]!;
    },
  };
}

/**
 * An agent on that computer: its look finds it signed out, and its sign-in starts what `launch`
 * gives, by default its program found as a session finds it, with a session's environment, as
 * the adapters build it: what the computer adds, then a named subscription's folder.
 */
function windowsAgent(
  kind: "claude" | "codex",
  windows: WindowsPrograms,
  change: (launch: ProgramLaunch) => ProgramLaunch = (launch) => launch,
): AgentAdapter {
  const real = kind === "claude" ? new ClaudeAdapter() : new CodexAdapter({ version: "0.0.0" });
  const home = kind === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
  return {
    kind,
    capabilities: () => real.capabilities(),
    openSession: (input) => real.openSession(input),
    look: async () => ({ found: true, signedIn: false }),
    async signInLaunch(input) {
      const found = await windows.find(kind, input.env);
      if (found === undefined) return undefined;
      const env =
        input.home === undefined ? { ...found.env } : { ...found.env, [home]: input.home };
      const args = kind === "claude" ? ["auth", "login"] : ["login"];
      return change({ command: found.path, args, cwd: input.cwd, env });
    },
  };
}

/** Both agents on a made-up Windows computer, an engine there, and its look done. */
async function windowsWork(
  windows: WindowsPrograms,
  change?: (launch: ProgramLaunch) => ProgramLaunch,
) {
  const agents = new Map<string, AgentAdapter>([
    ["claude", windowsAgent("claude", windows, change)],
    ["codex", windowsAgent("codex", windows, change)],
  ]);
  const set = setUpWork({ platform: "win32", windows, agents });
  await set.work.lookAll();
  return set;
}

describe("a sign-in on Windows", () => {
  it("#5684: a launcher Clawtrate doesn't start is said beside not-found, kept by a look cut short, and gone once a program is found", async () => {
    let now: AgentLook = { found: false, launcherRefused: true };
    let hangs = false;
    const adapter = {
      kind: "codex",
      look: async () => (hangs ? new Promise<never>(() => {}) : now),
    } as unknown as AgentAdapter;
    const windows = windowsComputer({});
    const agents = new Map([["codex", adapter]]);
    const { work, clock, entry, call } = setUpWork({ platform: "win32", windows, agents });
    await work.lookAll();
    expect(entry("codex")).toMatchObject({ state: "not-found", launcherRefused: true });
    // Nothing more is offered for it, and no path is told.
    expect(entry("codex")).toMatchObject({ canInstall: false, canSignIn: false });
    expect(JSON.stringify(entry("codex"))).not.toContain(".cmd");
    hangs = true;
    clock.advance(LOOK_AGAIN_MS);
    const looked = call("agents.look", { subscription: "codex", fresh: true });
    await settle();
    // Kept while that look runs, for what reads the row then.
    expect(entry("codex")).toMatchObject({ launcherRefused: true });
    clock.advance(LOOK_DEADLINE_MS);
    await looked;
    expect(entry("codex")).toMatchObject({
      state: "not-found",
      launcherRefused: true,
      checkFailed: "timed-out",
    });
    hangs = false;
    for (const next of [{ found: false }, { found: true, signedIn: false }] as AgentLook[]) {
      now = next;
      clock.advance(LOOK_AGAIN_MS);
      await call("agents.look", { subscription: "codex", fresh: true });
      expect(entry("codex").state).toBe(next.found ? "not-signed-in" : "not-found");
      expect(entry("codex")).not.toHaveProperty("launcherRefused");
    }
  });

  it("#8992: a program too old has the line that updates that copy, and says when the next look finds the same one", async () => {
    const npm = `${PROFILE}AppData\\Roaming\\npm\\node_modules`;
    const opencode = `${npm}\\opencode-ai\\bin\\opencode`;
    const launcher = `${PROFILE}AppData\\Roaming\\npm\\opencode.cmd`;
    const real = Object.fromEntries(
      [CLAUDE_EXE, win32.dirname(CLAUDE_EXE), npm, opencode].map((path) => [path, path]),
    );
    const windows = {
      ...windowsComputer({ claude: CLAUDE_EXE }, real),
      fileOf: async (path: string) => (path === launcher ? opencode : path),
    };
    let tooOld = "1.0.0";
    const agents = new Map(
      (["claude", "opencode"] as const).map((kind) => [
        kind as string,
        {
          kind,
          look: async (): Promise<AgentLook> => ({
            ...{ found: true, signedIn: true, needs: "runs", tooOld },
            ...(kind === "opencode" && { program: launcher }),
          }),
        } as unknown as AgentAdapter,
      ]),
    );
    const env = { USERPROFILE: PROFILE, APPDATA: `${PROFILE}AppData\\Roaming` };
    const { work, clock, entry, call } = setUpWork({ platform: "win32", windows, agents, env });
    const checkAgain = async () => {
      clock.advance(LOOK_AGAIN_MS);
      await call("agents.look", { fresh: true });
    };
    await work.lookAll();
    expect(entry("claude")).toMatchObject({
      programNeeds: "runs",
      updateCommand: '& "$env:USERPROFILE\\.local\\bin\\claude.exe" update',
    });
    expect(entry("opencode").updateCommand).toBe(
      'npm.cmd install -g --prefix "$env:APPDATA\\npm" --allow-scripts=opencode-ai opencode-ai@1',
    );
    // The engine updates none there, and says no place of a copy.
    for (const agent of ["claude", "opencode"]) {
      expect(entry(agent)).not.toHaveProperty("canUpdate");
      expect(entry(agent)).not.toHaveProperty("sameCopy");
      expect(JSON.stringify(entry(agent))).not.toContain("Zoë");
    }
    await checkAgain();
    expect(entry("claude").sameCopy).toBe(true);
    expect(JSON.stringify(entry("claude"))).not.toContain("Zoë");
    // Still too old, but another version: that copy did change.
    tooOld = "1.0.1";
    await checkAgain();
    expect(entry("claude")).toMatchObject({ programNeeds: "runs" });
    expect(entry("claude")).not.toHaveProperty("sameCopy");
  });

  it("#8989: one that doesn't start, or that Windows doesn't start, has the line that installs that copy again", async () => {
    const npm = `${PROFILE}AppData\\Roaming\\npm\\node_modules`;
    const byNpm = `${npm}\\@anthropic-ai\\claude-code\\bin\\claude.exe`;
    const again =
      'npm.cmd install -g --prefix "$env:APPDATA\\npm" --allow-scripts=@anthropic-ai/claude-code @anthropic-ai/claude-code@2';
    const env = { USERPROFILE: PROFILE, APPDATA: `${PROFILE}AppData\\Roaming` };
    for (const [look, state] of [
      [{ found: true, couldNotLook: true, brokenCopy: "file" }, "unchecked"],
      [{ found: false, launcherRefused: true, brokenCopy: "file" }, "not-found"],
    ] as [AgentLook, string][])
      for (const [path, line] of [
        [byNpm, again],
        ["E:\\Tools\\claude.exe", installLine("claude", "win32")],
      ] as const) {
        const adapter = { kind: "claude", look: async () => look } as unknown as AgentAdapter;
        const real = Object.fromEntries([path, npm].map((each) => [each, each]));
        const windows = windowsComputer({ claude: path }, real);
        const agents = new Map([["claude", adapter]]);
        const { work, clock, entry } = setUpWork({ platform: "win32", windows, agents, env });
        for (const sameCopy of [false, true]) {
          const looked = work.lookAll();
          await settle();
          clock.advance(START_AGAIN_MS);
          await looked;
          expect(entry("claude")).toMatchObject({ state, installCommand: line });
          expect(entry("claude").sameCopy === true).toBe(sameCopy);
        }
        expect(entry("claude").doesntStart === true).toBe(state === "unchecked");
        expect(JSON.stringify(entry("claude"))).not.toMatch(/Zoë|Tools/u);
      }
  });

  it("#8992: a folder that never answers costs a program too old its command, and not what the look knows", async () => {
    const opencode = `${PROFILE}AppData\\Roaming\\npm\\opencode.cmd`;
    const computer = windowsComputer({ claude: CLAUDE_EXE }, { [CLAUDE_EXE]: CLAUDE_EXE });
    const asked: string[] = [];
    const windows = {
      ...computer,
      realpath: (path: string) => {
        if (path === CLAUDE_EXE) return computer.realpath(path);
        asked.push(path);
        return new Promise<string>(() => {});
      },
    };
    const agents = new Map(
      (["claude", "opencode"] as const).map((kind) => [
        kind as string,
        {
          kind,
          look: async (): Promise<AgentLook> => ({
            ...{ found: true, signedIn: true, needs: "runs", tooOld: "1.0.0" },
            ...(kind === "opencode" && { program: opencode }),
          }),
        } as unknown as AgentAdapter,
      ]),
    );
    const env = { USERPROFILE: PROFILE, APPDATA: `${PROFILE}AppData\\Roaming` };
    const { work, clock, entry } = setUpWork({ platform: "win32", windows, agents, env });
    const looked = work.lookAll();
    await until(() => expect(asked).toHaveLength(2));
    clock.advance(WINDOWS_COPY_MS);
    await until(() => {
      for (const agent of ["claude", "opencode"]) expect(entry(agent).state).not.toBe("looking");
    });
    await looked;
    for (const agent of ["claude", "opencode"]) {
      expect(entry(agent)).toMatchObject({ state: "ready", programNeeds: "runs" });
      expect(entry(agent)).not.toHaveProperty("updateCommand");
      expect(entry(agent)).not.toHaveProperty("checkFailed");
    }
  });

  it("#8657: the command to copy names the `.cmd` of a program npm installed, and is the plain one for any other", async () => {
    const npm = `${PROFILE}AppData\\Roaming\\npm\\node_modules\\`;
    const byNpm = await windowsWork(
      windowsComputer({
        claude: `${npm}@anthropic-ai\\claude-code\\bin\\claude.exe`,
        codex: `${npm}@openai\\codex\\bin\\codex.exe`,
      }),
    );
    expect(byNpm.entry("claude").signInCommand).toBe("claude.cmd auth login");
    expect(byNpm.entry("codex").signInCommand).toBe("codex.cmd login");
    const other = await windowsWork(windowsComputer({ claude: CLAUDE_EXE, codex: CODEX_EXE }));
    expect(other.entry("claude").signInCommand).toBe("claude auth login");
    expect(other.entry("codex").signInCommand).toBe("codex login");
  });

  it("#5684: a PATH folder that answers slowly still ends in not found, never in a check that timed out", async () => {
    let asked = 0;
    const isFile = () => {
      asked += 1;
      return new Promise<boolean>((resolve) => void clock.after(6_000, () => resolve(false)));
    };
    const files = { isFile, real: async () => undefined, head: async () => undefined };
    const adapter = new CodexAdapter({
      version: "0.0.0",
      host: { platform: "win32", arch: "x64", files },
    });
    const { work, clock, entry } = setUpWork({
      platform: "win32",
      windows: windowsComputer({}),
      env: { Path: "\\\\gone\\tools" },
      agents: new Map([["codex", adapter]]),
    });
    const looked = work.lookAll();
    for (let step = 0; step < 4; step += 1) {
      await settle();
      clock.advance(6_000);
    }
    await looked;
    expect(asked).toBe(2);
    expect(entry("codex")).toMatchObject({ state: "not-found" });
    expect(entry("codex")).not.toHaveProperty("checkFailed");
  });

  it("#8994: the command to copy names Claude Code by its place in the person's own folder, and only there", async () => {
    const commandOf = async (claude: string, env?: Record<string, string>) => {
      const windows = windowsComputer({ claude, codex: CODEX_EXE });
      const agents = new Map<string, AgentAdapter>([
        ["claude", windowsAgent("claude", windows)],
        ["codex", windowsAgent("codex", windows)],
      ]);
      const set = setUpWork({ platform: "win32", windows, agents, ...(env && { env }) });
      await set.work.lookAll();
      expect(set.entry("codex").signInCommand).toBe("codex login");
      return set.entry("claude").signInCommand;
    };
    const own = { Path: "C:\\Windows", UserProfile: PROFILE };
    const placed = String.raw`& "$env:USERPROFILE\.local\bin\claude.exe" auth login`;
    expect(await commandOf(CLAUDE_EXE, own)).toBe(placed);
    expect(await commandOf(CLAUDE_EXE.toUpperCase(), own)).toBe(placed);
    for (const other of [
      `${PROFILE}.local\\bin\\tools\\claude.exe`,
      `${PROFILE}AppData\\Local\\Microsoft\\WinGet\\Links\\claude.exe`,
      "C:\\Users\\Someone\\.local\\bin\\claude.exe",
      "C:\\Tools\\claude.exe",
    ])
      expect(await commandOf(other, own)).toBe("claude auth login");
    // With no folder of the person's named, nothing tells that it is theirs.
    expect(await commandOf(CLAUDE_EXE)).toBe("claude auth login");
  });

  it("#2108: starts the .exe a session would start, directly, for each agent and a named subscription", async () => {
    const windows = windowsComputer({ claude: CLAUDE_EXE, codex: CODEX_EXE });
    const { cwd, env, stand, call, entry, addSubscription } = await windowsWork(windows);
    expect(entry("claude")).toMatchObject({ state: "not-signed-in", canSignIn: true });
    expect(entry("codex")).toMatchObject({ state: "not-signed-in", canSignIn: true });
    const started = { value: { result: "started", id: expect.any(String) } };
    expect(await call("agent.sign-in", { agent: "claude" })).toEqual(started);
    expect(await call("agent.sign-in", { agent: "codex" })).toEqual(started);
    await call("agent.sign-in.stop", { agent: "claude" });
    const named = addSubscription("claude");
    expect(await call("agent.sign-in", { subscription: named.id })).toEqual(started);
    // Each exactly as given: no shell, and no arguments quoted for one.
    expect(stand.launches).toStrictEqual([
      { command: CLAUDE_EXE, args: ["auth", "login"], cwd, env },
      { command: CODEX_EXE, args: ["login"], cwd, env },
      {
        command: CLAUDE_EXE,
        args: ["auth", "login"],
        cwd,
        env: { ...env, CLAUDE_CONFIG_DIR: named.home },
      },
    ]);
  });

  it("#2108: starts only the program a session would, the same path in any case, never another program or another spelling of it", async () => {
    const OTHER = `${PROFILE}Downloads\\claude.exe`;
    const LINKED = "C:\\Tools\\claude.exe";
    const windows = windowsComputer(
      { claude: CLAUDE_EXE },
      { [CLAUDE_EXE]: CLAUDE_EXE, [OTHER]: OTHER, [LINKED]: CLAUDE_EXE },
    );
    const cases: [(launch: ProgramLaunch) => ProgramLaunch, boolean, WindowsPrograms?][] = [
      [(launch) => launch, true],
      [(launch) => ({ ...launch, command: CLAUDE_EXE.toLowerCase() }), true],
      [(launch) => ({ ...launch, command: CLAUDE_EXE.toUpperCase() }), true],
      // In a folder that tells case apart, the same path in another case is another file.
      [
        (launch) => ({ ...launch, command: CLAUDE_EXE.toUpperCase() }),
        false,
        windowsComputer(
          { claude: CLAUDE_EXE },
          { [CLAUDE_EXE]: CLAUDE_EXE, [CLAUDE_EXE.toUpperCase()]: CLAUDE_EXE.toUpperCase() },
        ),
      ],
      // Another program, the same one by another path, and one that isn't there.
      [(launch) => ({ ...launch, command: OTHER }), false],
      [(launch) => ({ ...launch, command: LINKED }), false],
      [(launch) => ({ ...launch, command: `${PROFILE}.local\\bin\\claude.exe.exe` }), false],
      // Through a shell.
      [
        (launch) => ({
          ...launch,
          command: "C:\\Windows\\System32\\cmd.exe",
          args: ["/d", "/s", "/c", `"${launch.command} auth login"`],
          windowsVerbatimArguments: true,
        }),
        false,
      ],
      [(launch) => ({ ...launch, windowsVerbatimArguments: true }), false],
    ];
    for (const [change, starts, computer = windows] of cases) {
      const { stand, call } = await windowsWork(computer, change);
      expect(await call("agent.sign-in", { agent: "claude" })).toEqual(
        starts
          ? { value: { result: "started", id: expect.any(String) } }
          : { value: { result: "failed", reason: "could-not-start" } },
      );
      expect(stand.launches).toHaveLength(starts ? 1 : 0);
    }
  });

  it("#2108: starts Codex installed with npm, the program in its package, with what its own launcher sets, for its own and a named subscription", async () => {
    const npm = `${PROFILE}AppData\\Roaming\\npm\\node_modules\\@openai\\codex`;
    const program = `${npm}\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe`;
    const managed = { CODEX_MANAGED_PACKAGE_ROOT: npm, CODEX_MANAGED_BY_NPM: "1" };
    const windows = windowsComputer({ codex: program }, undefined, { codex: managed });
    const { cwd, env, stand, call, entry, addSubscription } = await windowsWork(windows);
    expect(entry("codex")).toMatchObject({ state: "not-signed-in", canSignIn: true });
    const started = { value: { result: "started", id: expect.any(String) } };
    expect(await call("agent.sign-in", { agent: "codex" })).toEqual(started);
    await call("agent.sign-in.stop", { agent: "codex" });
    const named = addSubscription("codex");
    expect(await call("agent.sign-in", { subscription: named.id })).toEqual(started);
    expect(stand.launches).toStrictEqual([
      { command: program, args: ["login"], cwd, env: { ...env, ...managed } },
      {
        command: program,
        args: ["login"],
        cwd,
        env: { ...env, ...managed, CODEX_HOME: named.home },
      },
    ]);
    // A sign-in that would start it with anything else is refused: without the launcher's
    // variables, or with one more.
    for (const change of [
      (launch: ProgramLaunch) => ({ ...launch, env: { ...env } }),
      (launch: ProgramLaunch) => ({
        ...launch,
        env: { ...launch.env, CODEX_MANAGED_BY_PNPM: "1" },
      }),
    ]) {
      const other = await windowsWork(windows, change);
      expect(await other.call("agent.sign-in", { agent: "codex" })).toEqual({
        value: { result: "failed", reason: "could-not-start" },
      });
      expect(other.stand.launches).toEqual([]);
    }
  });

  it("#2108: a look whose search for the program doesn't answer ends at the look's deadline, and offers no sign-in", async () => {
    const answers = windowsComputer({ codex: CODEX_EXE });
    let asked = 0;
    let holds = true;
    const windows: WindowsPrograms = {
      ...answers,
      // A PATH folder on a share that never answers.
      find: (agent, env) => {
        asked += 1;
        return holds ? new Promise(() => {}) : answers.find(agent, env);
      },
    };
    const agents = new Map<string, AgentAdapter>([["codex", windowsAgent("codex", windows)]]);
    const { work, clock, entry, call } = setUpWork({ platform: "win32", windows, agents });
    const looked = work.lookAll();
    await until(() => expect(asked).toBe(1));
    clock.advance(LOOK_DEADLINE_MS);
    const ends = await Promise.race([
      looked.then(() => "ended"),
      new Promise((resolve) => setTimeout(resolve, 1_000, "still waiting")),
    ]);
    expect(ends).toBe("ended");
    expect(entry("codex")).toMatchObject({ checkFailed: "timed-out", canSignIn: false });
    // The setup is sound: once the search answers, the same look offers it.
    holds = false;
    await work.lookAll();
    expect(entry("codex")).toMatchObject({ state: "not-signed-in", canSignIn: true });
    expect(await call("agent.sign-in", { agent: "codex" })).toMatchObject({
      value: { result: "started" },
    });
  });

  const LATE = "Couldn't check Codex in time. Try again.";

  /** Codex on a made-up Windows computer whose first `answers` searches answer, and no later one. */
  async function searches(answers: number) {
    const there = windowsComputer({ codex: CODEX_EXE });
    const search = { asked: 0, answers, signals: [] as AbortSignal[] };
    const windows: WindowsPrograms = {
      ...there,
      find: (agent, env, signal) => {
        search.asked += 1;
        if (signal !== undefined) search.signals.push(signal);
        return search.asked > search.answers ? new Promise(() => {}) : there.find(agent, env);
      },
    };
    const agents = new Map<string, AgentAdapter>([["codex", windowsAgent("codex", windows)]]);
    const set = setUpWork({ platform: "win32", windows, agents });
    await set.work.lookAll();
    expect(set.entry("codex")).toMatchObject({ state: "not-signed-in", canSignIn: true });
    return { ...set, search };
  }

  // The look at every start searched once. A press looks, asks for what to start, and checks it.
  it.each([
    ["its look", 1, LOOK_DEADLINE_MS],
    ["what it starts", 2, SIGN_IN_FIND_MS],
    ["the check before its start", 3, SIGN_IN_FIND_MS],
  ])(
    "#5623: Sign in says so when the search for %s doesn't answer in time, and the next press starts",
    async (_, answers, deadline) => {
      const { work, clock, call, entry, stand, search } = await searches(answers);
      for (const bot of [false, true]) {
        const asked = search.asked;
        const pressed = bot
          ? work.signInUntilEnded("codex", new AbortController().signal)
          : call("agent.sign-in", { agent: "codex" });
        await until(() => expect(search.asked).toBe(asked + answers));
        clock.advance(deadline);
        expect(await pressed).toEqual(
          bot
            ? { line: LATE }
            : { value: { result: "failed", reason: "could-not-start", line: LATE } },
        );
        // The search is told that nobody waits for it, and nothing holds the sign-in's place.
        if (answers !== 2) expect(search.signals.at(-1)?.aborted).toBe(true);
        expect(entry("codex")).toMatchObject({ signingIn: false, lastSignIn: null });
        search.answers = search.asked + answers - 1;
      }
      expect(stand.launches).toEqual([]);
      search.answers = Infinity;
      expect(await call("agent.sign-in", { agent: "codex" })).toMatchObject({
        value: { result: "started" },
      });
    },
  );

  it.each([
    ["what it starts", 2],
    ["the check before its start", 3],
  ])(
    "#5623: a Stop ends a sign-in whose search for %s doesn't answer, at once",
    async (_, answers) => {
      const { call, entry, stand, search } = await searches(answers);
      const pressed = call("agent.sign-in", { agent: "codex" });
      await until(() => expect(search.asked).toBe(answers + 1));
      expect(await call("agent.sign-in.stop", { agent: "codex" })).toEqual({
        value: { result: "stopped" },
      });
      // No time passes on the engine's clock. A person's own Stop needs no reason.
      expect(await pressed).toEqual({ value: { result: "failed", reason: "could-not-start" } });
      expect(stand.launches).toEqual([]);
      expect(entry("codex")).toMatchObject({ signingIn: false, lastSignIn: null });
    },
  );

  it("#5623: a sign-in with a code whose search for Codex took too long says so", async () => {
    const adapter = {
      kind: "codex",
      look: async () => ({ found: true, signedIn: false }),
      deviceSignIn: async () => ({ failed: "find-late" }),
    } as unknown as AgentAdapter;
    const { call } = setUpWork({ agents: new Map([["codex", adapter]]) });
    expect(await call("agent.sign-in.away", { agent: "codex" })).toEqual({
      value: { result: "failed", reason: "could-not-start", line: LATE },
    });
  });

  it("#2108: is neither offered nor started where a session would start a launcher, or a program from no drive or share", async () => {
    const TOOLS = "C:\\Tools\\codex.exe";
    const refused: [string | undefined, Record<string, string>?][] = [
      ["C:\\npm\\codex.cmd"],
      ["C:\\npm\\codex.bat"],
      ["C:\\npm\\codex.ps1"],
      ["C:\\npm\\codex"],
      // The current folder, the current drive, a drive's current folder, and device paths.
      ["codex.exe"],
      [".\\codex.exe"],
      ["\\Tools\\codex.exe"],
      ["C:codex.exe"],
      ["C:/Tools/codex.exe"],
      ["\\\\?\\C:\\Tools\\codex.exe"],
      ["\\\\.\\C:\\Tools\\codex.exe"],
      // A link to a launcher, a launcher's name on a link to a program, and a file that isn't there.
      [TOOLS, { [TOOLS]: "C:\\npm\\codex.cmd" }],
      ["C:\\npm\\codex.cmd", { "C:\\npm\\codex.cmd": TOOLS }],
      [TOOLS, {}],
      [undefined],
    ];
    for (const [found, real] of refused) {
      const windows = windowsComputer(found === undefined ? {} : { codex: found }, real);
      const { stand, call, entry } = await windowsWork(windows);
      expect(entry("codex").canSignIn, found).toBe(false);
      expect(await call("agent.sign-in", { agent: "codex" }), found).toEqual({
        value: { result: "failed", reason: "not-supported" },
      });
      expect(stand.launches).toEqual([]);
    }
    // A drive's folder and a share's are taken.
    for (const found of [TOOLS, "\\\\server\\share\\Codex\\codex.EXE"]) {
      const { stand, call, entry } = await windowsWork(windowsComputer({ codex: found }));
      expect(entry("codex").canSignIn, found).toBe(true);
      expect(await call("agent.sign-in", { agent: "codex" })).toMatchObject({
        value: { result: "started" },
      });
      expect(stand.launches).toHaveLength(1);
    }
  });
});

describe("a sign-in's start", () => {
  it("#2108: answers started only once its program has started, and one that can't start leaves no sign-in", async () => {
    let gone = true;
    const { folder, call, entry } = setUpWork({
      // The program is taken away between the check and the start, the first time.
      start: (launch) => {
        if (gone) rmSync(launch.command);
        gone = false;
        return setUpStarter()(launch);
      },
    });
    placeProgram(folder, "claude");
    expect(await call("agent.sign-in", { agent: "claude" })).toEqual({
      value: { result: "failed", reason: "could-not-start" },
    });
    expect(entry("claude")).toMatchObject({
      signingIn: false,
      lastSignIn: null,
      lastSignInId: null,
    });
    // Nothing holds its place: with the program there, the next one starts.
    placeProgram(folder, "claude");
    expect(await call("agent.sign-in", { agent: "claude" })).toEqual({
      value: { result: "started", id: expect.any(String) },
    });
  });

  it("#2108: a Stop while its program starts ends that program, and keeps no sign-in", async () => {
    const stand = setUpStand();
    const starting: ((started: boolean) => void)[] = [];
    const { folder, call, entry } = setUpWork({
      start: (launch) => {
        const child = stand.start(launch);
        const started = new Promise<boolean>((resolve) => starting.push(resolve));
        return Object.assign(child, { started });
      },
    });
    placeProgram(folder, "claude");
    const stopped = call("agent.sign-in", { agent: "claude" });
    await until(() => expect(starting).toHaveLength(1));
    expect(entry("claude").signingIn).toBe(false);
    expect(await call("agent.sign-in.stop", { agent: "claude" })).toEqual({
      value: { result: "stopped" },
    });
    expect(stand.children[0]!.ends).toBe(1);
    starting[0]!(true);
    expect(await stopped).toEqual({ value: { result: "failed", reason: "could-not-start" } });
    expect(entry("claude")).toMatchObject({ signingIn: false, lastSignIn: null });
    // One the system couldn't start says so; one it started shows.
    const failed = call("agent.sign-in", { agent: "claude" });
    await until(() => expect(starting).toHaveLength(2));
    starting[1]!(false);
    expect(await failed).toEqual({ value: { result: "failed", reason: "could-not-start" } });
    expect(entry("claude")).toMatchObject({ signingIn: false, lastSignIn: null });
    const started = call("agent.sign-in", { agent: "claude" });
    await until(() => expect(starting).toHaveLength(3));
    starting[2]!(true);
    expect(await started).toEqual({ value: { result: "started", id: expect.any(String) } });
    expect(entry("claude").signingIn).toBe(true);
  });
});

describe("Codex's plan", () => {
  it("is passed on only as a name from the protocol's own list", async () => {
    const { work, folder, codex, clock, entry } = setUpWork();
    placeProgram(folder, "codex");
    codex.state.signed = "yes";
    for (const [given, shown] of [
      ["pro", "pro"],
      ["Someone's own words", undefined],
      [{ name: "pro" }, undefined],
      ["unknown", undefined],
    ] as const) {
      codex.state.plan = given;
      clock.advance(LOOK_AGAIN_MS);
      await work.lookAll();
      expect(entry("codex").plan).toBe(shown);
    }
  });
});

describe("agents.look asked again at once", () => {
  it("answers what is held and starts nothing", async () => {
    const { folder, claude, clock, call, addSubscription } = setUpWork();
    placeProgram(folder, "claude");
    await call("agents.look");
    const calls = claude.state.calls.length;
    await call("agents.look");
    expect(claude.state.calls).toHaveLength(calls);
    clock.advance(LOOK_AGAIN_MS);
    await call("agents.look");
    expect(claude.state.calls).toHaveLength(calls + 2);

    const work = addSubscription("claude");
    await call("agents.look", { subscription: work.id });
    expect(await call("agents.look", { subscription: work.id })).toMatchObject({
      value: { subscription: work.id, state: "not-signed-in" },
    });
    expect(claude.state.calls).toHaveLength(calls + 4);
  });

  it("looks again when a person pressed for it, however recent the last look", async () => {
    const { folder, claude, call, addSubscription } = setUpWork();
    placeProgram(folder, "claude");
    await call("agents.look");
    const calls = claude.state.calls.length;
    await call("agents.look", { fresh: true });
    expect(claude.state.calls).toHaveLength(calls + 2);

    const work = addSubscription("claude");
    await call("agents.look", { subscription: work.id });
    await call("agents.look", { subscription: work.id, fresh: true });
    expect(claude.state.calls).toHaveLength(calls + 6);
  });
});
