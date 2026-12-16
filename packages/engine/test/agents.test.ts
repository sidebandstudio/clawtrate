// The engine's look at the agents' programs, their install and the start of their sign-in. No
// program is ever started: each test gives its own stand-in starters, and the programs it finds
// are files in temporary folders that nothing runs.
import { EventEmitter } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PassThrough } from "node:stream";
import {
  ClaudeAdapter,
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
import { describe, expect, it, onTestFinished, vi, type TestContext } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { npmScriptLauncher, PROGRAM, windowsHost } from "../../agents/test/windows-host.ts";
import {
  INSTALLER_FETCH_MS,
  INSTALLER_MAX_BYTES,
  INSTALLERS,
  installCheck,
  installLockFile,
  LOCK_BUSY,
  LOCKF,
  startRecord,
  type InstallerGet,
  type InstallerResponse,
} from "../src/agents/install.ts";
import { WINDOWS_SOURCES } from "../src/agents/installers.ts";
import {
  createAgentWork,
  setUpStarter,
  SIGN_IN_END_WAIT_MS,
  type SetUpChild,
  type SetUpEnd,
} from "../src/agents/setup.ts";
import { runEngine } from "../src/bin.ts";
import {
  FOLLOW_LOOK_MS,
  MODELS_EMPTY_KEEP_MS,
  MODELS_KEEP_MS,
  INSTALL_HOLD_MS,
  INSTALL_LIMIT_MS,
  LOOK_AGAIN_MS,
  SIGN_IN_LIMIT_MS,
  LOOK_DEADLINE_MS,
  ownEnvironment,
  SIGN_IN_LOOK_MS,
  startEngine,
  homeChangedLine,
  subscriptionDeciders,
  type ShellAgent,
} from "../src/index.ts";
import { MODEL_DESCRIPTION_MAX_CHARS } from "../src/wire/frames.ts";
import { callScope } from "../src/wire/scopes.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { countingClock, windowsPrepared } from "./setup-fixtures.ts";
import { manualClock, owner, SECRET, type Frame } from "./socket.ts";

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

/**
 * A file named like the program as this computer looks for it (on Windows `.exe`, starting as a
 * program does, `PROGRAM`), which nothing runs.
 */
function placeProgram(folder: string, name: string): string {
  const windows = process.platform === "win32";
  const path = join(folder, windows ? `${name}.exe` : name);
  writeFileSync(path, windows ? PROGRAM : "#!/bin/sh\nexit 3\n");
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
    plan: "max",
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
  const launches: ProgramLaunch[] = [];
  const children: (SetUpChild & { exit(code: number | null): void; ends: number })[] = [];
  const start = (launch: ProgramLaunch) => {
    launches.push(launch);
    let ended!: (end: SetUpEnd) => void;
    const exited = new Promise<SetUpEnd>((resolve) => (ended = resolve));
    const child = {
      exited,
      exit: (code: number | null) => ended({ code, signal: null, started: true }),
      ends: 0,
      end: async () => {
        child.ends += 1;
        ended({ code: null, signal: "SIGTERM", started: true });
      },
    };
    children.push(child);
    return child;
  };
  return { launches, children, start };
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
    home?: string;
    /** Stand-in adapters in place of the two over stand-in programs. */
    agents?: ReadonlyMap<string, AgentAdapter>;
  } = {},
) {
  const folder = tempDir("agents-path-");
  const cwd = tempDir("engine-home-");
  const path = recordPath();
  const record = testRecord(path, { deciders: subscriptionDeciders({ engineHome: cwd }) });
  const claude = claudeChecks();
  const codex = codexChecks();
  const stand = setUpStand();
  const clock = countingClock();
  const env = options.env ?? { PATH: folder, [MARKER]: "from-the-engine" };
  const home = options.home ?? realpathSync(tempDir("person-"));
  const fetcher = fetchStand();
  const setUp = {
    // A Windows install's preparation is made as its PowerShell makes it, and kept with the launches.
    start:
      options.platform === "win32" ? windowsPrepared(stand.start, stand.launches) : stand.start,
    platform: options.platform ?? "darwin",
    home,
    fetch: fetcher.get,
    canRun: () => true,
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
  const lockFile = (agent: "claude" | "codex") => installLockFile(home, INSTALLERS[agent]!);
  const records = (agent: "claude" | "codex") =>
    startRecord(dirname(lockFile(agent)), INSTALLERS[agent]!.starts);
  const attempts = () => {
    const root = join(cwd, "installs");
    return existsSync(root) ? readdirSync(root) : [];
  };
  return {
    ...{ work, folder, cwd, env, home, claude, codex, stand, fetcher, clock, call, entry },
    ...{ addSubscription, lockFile, records, attempts, record, path },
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
    const refused = { refused: "Work's folder has moved or changed. Confirm it under Providers." };
    expect(refused.refused).toBe(homeChangedLine("Work"));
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
    mkdirSync(env.PATH!, { recursive: true });
    placeProgram(env.PATH!, "claude");
    await work.lookAll();
    expect(entry("claude").state).toBe("not-signed-in");
  });

  it.runIf(process.platform === "win32")(
    "finds each program its Windows installer put in its folder after the engine started",
    async () => {
      const home = realpathSync.native(tempDir("person-"));
      const env = ownEnvironment({ Path: "", USERPROFILE: home }, "win32", home);
      const { work, entry } = setUpWork({ env, platform: "win32" });
      await work.lookAll();
      expect([entry("claude").state, entry("codex").state]).toEqual(["not-found", "not-found"]);
      const [claudeFolder, codexFolder] = env.Path!.split(";");
      // Each starts as a program does; nothing runs it.
      for (const [folder, name] of [
        [claudeFolder!, "claude.exe"],
        [codexFolder!, "codex.exe"],
      ] as const) {
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, name), PROGRAM);
      }
      await work.lookAll();
      expect([entry("claude").state, entry("codex").state]).toEqual([
        "not-signed-in",
        "not-signed-in",
      ]);
    },
  );
});

/**
 * Skips on Windows a case of what only the macOS install does: `lockf` and `bash`, POSIX modes,
 * the start record, or an installer left running. `why` names the case that checks what the
 * Windows install does instead.
 */
const macInstall = ({ skip }: TestContext, why: string) => skip(process.platform === "win32", why);

/**
 * A person's home as Windows gives it, the engine's environment with the installers' folders on
 * its PATH, and `place`, which puts a program where its Windows installer puts it.
 */
function windowsPerson() {
  const home = realpathSync.native(tempDir("person-"));
  const env = ownEnvironment({ Path: "", USERPROFILE: home }, "win32", home);
  const folders = env.Path!.split(";");
  const place = (agent: "claude" | "codex") => {
    const folder = folders[agent === "claude" ? 0 : 1]!;
    mkdirSync(folder, { recursive: true });
    placeProgram(folder, agent);
  };
  return { home, env, place };
}

/**
 * The agents' work, installing as this computer's engine installs. On Windows that is the Windows
 * install: into the person's own folders, with its preparation made by `windowsPrepared` and its
 * attempts' folders in the home. Elsewhere it is the macOS install with the platform passed in.
 * `place` puts a program where its installer puts it, `source` is where its installer is fetched
 * from, and `ext` is the installer's extension there and in its file's name.
 */
function installWork() {
  if (process.platform !== "win32") {
    const work = setUpWork();
    return {
      ...work,
      windows: false,
      ext: "sh",
      source: (agent: "claude" | "codex") => INSTALLERS[agent]!.url,
      place: (agent: "claude" | "codex") => void placeProgram(work.folder, agent),
    };
  }
  const { home, env, place } = windowsPerson();
  const work = setUpWork({ env, platform: "win32", home });
  return {
    ...work,
    windows: true,
    ext: "ps1",
    source: (agent: "claude" | "codex") => WINDOWS_SOURCES[agent],
    place,
    attempts: () => readdirSync(home).filter((name) => name.startsWith(".clawtrate-install-")),
  };
}

describe("an install", () => {
  /** An installer's variables: the system's folders, then the person's own `~/.local/bin`, last. */
  const fixed = (home: string) => ({
    HOME: home,
    LANG: "en_US.UTF-8",
    PATH: `/usr/bin:/bin:/usr/sbin:/sbin:${join(home, ".local", "bin")}`,
  });

  it("fetches the maker's installer into a private folder and starts it under the shared lock", async (context) => {
    macInstall(
      context,
      "lockf, bash and POSIX modes: windows-install.test.ts runs only the shown command and keeps the folder private",
    );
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

  it("gives Codex's installer its own address, lock and one variable", async (context) => {
    macInstall(
      context,
      "lockf's lock and variables: windows-install.test.ts runs only the shown codex command",
    );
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
    const { stand, fetcher, call, ext } = installWork();
    fetcher.answer = (url) =>
      url.hostname === "chatgpt.com"
        ? answer(302, [], `https://releases.openai.com/codex/install.${ext}`)
        : answer(200, [SCRIPT]);
    void call("agent.install", { agent: "codex" });
    await until(() => expect(stand.children).toHaveLength(1));
    expect(fetcher.asked).toEqual([
      `https://chatgpt.com/codex/install.${ext}`,
      `https://releases.openai.com/codex/install.${ext}`,
    ]);
    stand.children[0]!.exit(0);
  });

  it("follows a redirect only to the maker's own hosts, and runs nothing after a refused one", async () => {
    const { stand, fetcher, call, attempts, ext } = installWork();
    fetcher.answer = (url) =>
      url.hostname === "claude.ai"
        ? answer(302, [], `https://downloads.claude.ai/install.${ext}`)
        : url.hostname === "downloads.claude.ai"
          ? answer(302, [], `https://elsewhere.example/install.${ext}`)
          : answer(200, [SCRIPT]);
    expect(await call("agent.install", { agent: "claude" })).toEqual({
      value: { result: "failed", reason: "download-failed" },
    });
    expect(fetcher.asked).toEqual([
      `https://claude.ai/install.${ext}`,
      `https://downloads.claude.ai/install.${ext}`,
    ]);
    expect(stand.launches).toEqual([]);
    expect(attempts()).toEqual([]);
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
    const { stand, fetcher, call, ext, source } = installWork();
    fetcher.answer = (url) =>
      url.hostname === "claude.ai"
        ? answer(302, [], `https://releases.openai.com/codex/install.${ext}`)
        : answer(200, [SCRIPT]);
    expect(await call("agent.install", { agent: "claude" })).toEqual({
      value: { result: "failed", reason: "download-failed" },
    });
    expect(fetcher.asked).toEqual([`https://claude.ai/install.${ext}`]);
    const dotted = {
      claude: `https://downloads.claude.ai./install.${ext}`,
      codex: `https://releases.openai.com./codex/install.${ext}`,
    } as const;
    for (const agent of ["claude", "codex"] as const) {
      fetcher.asked.length = 0;
      fetcher.answer = (url) =>
        url.hostname.endsWith(".") ? answer(200, [SCRIPT]) : answer(302, [], dotted[agent]);
      expect(await call("agent.install", { agent })).toEqual({
        value: { result: "failed", reason: "download-failed" },
      });
      expect(fetcher.asked).toEqual([source(agent)]);
    }
    expect(stand.launches).toEqual([]);
  });

  it("takes an installer of 256 KiB, a good way past the largest seen", async () => {
    expect(INSTALLER_MAX_BYTES).toBe(256 * 1024);
    const { stand, fetcher, call, ext } = installWork();
    fetcher.answer = () => answer(200, [new Uint8Array(INSTALLER_MAX_BYTES)]);
    void call("agent.install", { agent: "codex" });
    await until(() => expect(stand.children).toHaveLength(1));
    // Written whole, in the attempt's own folder, where its installer starts.
    const script = join(stand.launches.at(-1)!.cwd, `install.${ext}`);
    expect(statSync(script).size).toBe(INSTALLER_MAX_BYTES);
    stand.children[0]!.exit(0);
  });

  it("refuses an installer larger than the cap, and one that does not come in time", async () => {
    const { stand, fetcher, clock, call } = installWork();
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
    const { stand, fetcher, call, place } = installWork();
    place("codex");
    expect(await call("agent.install", { agent: "codex" })).toEqual({
      value: { result: "already" },
    });
    expect(fetcher.asked).toEqual([]);
    expect(stand.launches).toEqual([]);
  });

  it("gives a second call the first one's answer and starts nothing more", async () => {
    const { stand, fetcher, call, place, windows } = installWork();
    const first = call("agent.install", { agent: "codex" });
    await until(() => expect(stand.children).toHaveLength(1));
    const second = call("agent.install", { agent: "codex" });
    place("codex");
    stand.children[0]!.exit(0);
    expect(await first).toEqual({ value: { result: "installed" } });
    expect(await second).toEqual({ value: { result: "installed" } });
    // One install's starts: on Windows its preparation, then its installer.
    expect(stand.launches).toHaveLength(windows ? 2 : 1);
    expect(fetcher.asked).toHaveLength(1);
  });

  it("is busy, and starts nothing, while another copy's start is on record", async (context) => {
    macInstall(
      context,
      "the start record: windows-install.test.ts holds the install until a child the installer left running has exited",
    );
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

  it("is busy when the lock is held elsewhere, and keeps its record as the desktop does", async (context) => {
    macInstall(
      context,
      "lockf's busy end and the start record: windows-install.test.ts holds the lock in the interpreter",
    );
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
    const { stand, clock, call, attempts, windows } = installWork();
    const errored = call("agent.install", { agent: "claude" });
    await until(() => expect(stand.children).toHaveLength(1));
    stand.children[0]!.exit(1);
    expect(await errored).toEqual({ value: { result: "failed", reason: "installer-failed" } });

    const missing = call("agent.install", { agent: "claude" });
    await until(() => expect(stand.children).toHaveLength(2));
    stand.children[1]!.exit(0);
    expect(await missing).toEqual({ value: { result: "failed", reason: "still-not-found" } });
    expect(attempts()).toEqual([]);

    const late = call("agent.install", { agent: "claude" });
    await until(() => expect(stand.children).toHaveLength(3));
    clock.advance(INSTALL_LIMIT_MS);
    expect(await late).toEqual({ value: { result: "failed", reason: "timed-out" } });
    // The engine stops waiting and ends nothing. On Windows it ends the installer's job, which it
    // holds, and removes the attempt's folder.
    expect(stand.children.map((child) => child.ends)).toEqual(windows ? [0, 0, 1] : [0, 0, 0]);
    if (windows) expect(attempts()).toEqual([]);
  });

  it("starts nothing without a usable lock tool", async () => {
    const work = setUpWork();
    // On Windows the install's lock is held by its interpreter, PowerShell.
    const windows = process.platform === "win32";
    const person = windows
      ? windowsPerson()
      : { home: work.home, env: { PATH: tempDir("empty-") } };
    const asked: string[] = [];
    const claude = claudeChecks();
    const adapter = new ClaudeAdapter({ ...claude, startProgram: claude.start });
    const look = vi.spyOn(adapter, "look");
    const refused = createAgentWork({
      record: testRecord(recordPath()),
      agents: new Map([["claude", adapter]]),
      env: person.env,
      cwd: work.cwd,
      clock: work.clock,
      setUp: {
        start: work.stand.start,
        platform: windows ? "win32" : "darwin",
        home: person.home,
        fetch: work.fetcher.get,
        canRun: (path) => {
          asked.push(path);
          return false;
        },
      },
    });
    onTestFinished(() => refused.close());
    // Keep every update so a brief Installing row can't disappear before the refusal.
    const shown: ShellAgent[] = [];
    refused.subscribe(() => shown.push(...refused.list()));
    expect(
      await refused.callers["agent.install"]!({ agent: "claude" }, new AbortController().signal),
    ).toEqual({ value: { result: "failed", reason: "cannot-start" } });
    expect(work.fetcher.asked).toEqual([]);
    expect(work.stand.launches).toEqual([]);
    expect([...shown, ...refused.list()].some((each) => each.installing)).toBe(false);
    expect(look).not.toHaveBeenCalled();
    // Asked before anything is looked at, fetched or made in the home.
    expect(asked).toEqual([
      windows
        ? join(process.env.SystemRoot!, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
        : LOCKF,
    ]);
    expect(claude.state.calls).toEqual([]);
    expect(readdirSync(person.home)).toEqual([]);
  });

  it("shows the maker's line on Linux without offering to run it", async () => {
    const { stand, fetcher, call, entry } = setUpWork({ platform: "linux" });
    expect(await call("agent.install", { agent: "claude" })).toEqual({
      value: { result: "failed", reason: "not-supported" },
    });
    expect(entry("claude")).toMatchObject({ canInstall: false, canSignIn: true });
    expect(entry("claude").installCommand).toContain("https://claude.ai/install.");
    expect(fetcher.asked).toEqual([]);
    expect(stand.launches).toEqual([]);
  });

  it("refuses at the start anything but the command built from the table", () => {
    const root = "/engine/installs";
    const lock = "/people/someone/Library/Application Support/Clawtrate/claude-code-install.lock";
    const script = `${root}/attempt-AbC123/install.sh`;
    const built = {
      command: "/usr/bin/lockf",
      args: ["-k", "-s", "-t", "0", lock, "/bin/bash", script],
      cwd: `${root}/attempt-AbC123`,
      env: fixed("/people/someone"),
    };
    const check = installCheck(INSTALLERS.claude!, lock, root, "/people/someone");
    expect(() => check(built)).not.toThrow();
    for (const changed of [
      { ...built, command: "/bin/sh" },
      { ...built, args: [...built.args.slice(0, 5), "/bin/zsh", script] },
      { ...built, args: [...built.args.slice(0, 6), "/tmp/attempt-AbC123/install.sh"] },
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
      installCheck(INSTALLERS.codex!, lock, root, "/people/someone")({ ...built, env: built.env }),
    ).toThrow(/refusing/u);
  });

  it("is refused by an engine not started to set agents up", async () => {
    const { stand, call, entry } = setUpWork({ setUp: false });
    for (const kind of ["agent.install", "agent.sign-in", "agent.sign-in.stop"]) {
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
    // The sign-in is over for the engine, and nothing waits on it any more.
    expect(await work.endSignInOf(stuck.id)).toBe(true);
  });
});

describe("the set-up starter", () => {
  it("starts a plain child with every stream ignored", () => {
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
        },
      ],
    ]);
  });

  it("throws for a program Node could not start, and takes the error Node gives after", () => {
    // Node's handle for a program it could not start: no process id, and the error a turn later.
    const child = Object.assign(new EventEmitter(), { pid: undefined, kill: () => true });
    const spawn = (() => child) as never;
    const launch = { command: "/x/claude", args: ["auth", "login"], cwd: "/x", env: {} };
    expect(() => setUpStarter(spawn)(launch)).toThrow();
    expect(() => child.emit("error", new Error("spawn /x/claude ENOENT"))).not.toThrow();
  });
});

describe("the calls' scopes", () => {
  it("lets a reader look and only a manager install or sign in", () => {
    expect(callScope("agents.look")).toBe("read");
    expect(callScope("agent.install")).toBe("manage");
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
    // As this computer's engine installs: on Windows its own way, into the person's own folder.
    const person = process.platform === "win32" ? windowsPerson() : undefined;
    const engine = await startEngine({
      home: join(tempDir("engine-"), "home"),
      ownerSecret: SECRET,
      agents: new Map([
        ["claude", new ClaudeAdapter({ startProgram: claude.start, run: claude.run })],
      ]),
      env: person?.env ?? { PATH: folder },
      clock: manualClock(),
      setUp: {
        start: person ? windowsPrepared(stand.start) : stand.start,
        platform: person ? "win32" : "darwin",
        home: person?.home ?? realpathSync(tempDir("person-")),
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
    if (person) person.place("claude");
    else placeProgram(folder, "claude");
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
  const KINDS = ["agents.look", "agent.install", "agent.sign-in", "agent.sign-in.stop"];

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
    const { work, stand, fetcher, clock, call, attempts } = installWork();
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

  it("leaves an installer that has started to finish, and nothing of the engine watches it", async (context) => {
    macInstall(context, "Windows' close ends the installer's job: the next case");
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

  it.runIf(process.platform === "win32")(
    "ends an installer that has started where Windows holds its job, and nothing of the engine watches it",
    async () => {
      const { work, claude, stand, clock, call, home, place, attempts } = installWork();
      const installing = call("agent.install", { agent: "claude" });
      await until(() => expect(stand.children).toHaveLength(1));
      const child = stand.children[0]!;
      // The stop request can finish after its grace period without observing the exit.
      const stopping = gate();
      child.end = () => {
        child.ends += 1;
        return stopping.promise;
      };
      const exited = vi.fn();
      void child.exited.then(exited);
      const look = vi.spyOn(ClaudeAdapter.prototype, "look");
      onTestFinished(() => look.mockRestore());
      const calls = claude.state.calls.length;
      const answered = vi.fn();
      const closed = vi.fn();
      void installing.then(answered);
      const closing = work.close().then(closed);
      try {
        await until(() => expect(child.ends).toBe(1));
        expect(closed).not.toHaveBeenCalled();
        expect(answered).not.toHaveBeenCalled();
        expect(attempts()).toHaveLength(1);
      } finally {
        stopping.open();
      }
      await closing;
      expect(await installing).toEqual(CLOSING);
      expect(exited).not.toHaveBeenCalled();
      expect(clock.armed()).toBe(0);
      expect(readdirSync(home)).toEqual([]);

      // Even a successful exit after close must not start verification.
      place("claude");
      child.exit(0);
      expect(await child.exited).toMatchObject({ code: 0, signal: null });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(child.ends).toBe(1);
      expect(look).not.toHaveBeenCalled();
      expect(claude.state.calls).toHaveLength(calls);
      expect(clock.armed()).toBe(0);
    },
  );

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
    const { claude, stand, fetcher, clock, call, place } = installWork();
    place("claude");
    claude.state.signed = "slow";
    const installing = call("agent.install", { agent: "claude" });
    await until(() => expect(claude.state.calls).toHaveLength(2));
    clock.advance(LOOK_DEADLINE_MS);
    expect(await installing).toEqual({ value: { result: "failed", reason: "cannot-start" } });
    expect(fetcher.asked).toEqual([]);
    expect(stand.launches).toEqual([]);
  });

  it("reports still not found when the look after a successful install times out", async () => {
    const { claude, stand, clock, call, place, attempts, records, home, windows, entry } =
      installWork();
    const installing = call("agent.install", { agent: "claude" });
    const answered = vi.fn();
    void installing.then(answered);
    await until(() => expect(stand.children).toHaveLength(1));
    // Only the verification after the successful exit stalls.
    place("claude");
    claude.state.signed = "slow";
    stand.children[0]!.exit(0);
    await until(() => expect(claude.state.calls).toHaveLength(2));
    clock.advance(LOOK_DEADLINE_MS - 1);
    expect(answered).not.toHaveBeenCalled();
    expect(clock.armed()).toBe(1);
    clock.advance(1);
    expect(clock.armed()).toBe(0);
    expect(await installing).toEqual({ value: { result: "failed", reason: "still-not-found" } });
    expect(entry("claude")).toMatchObject({ installing: false, checkFailed: "timed-out" });
    expect(clock.armed()).toBe(0);
    expect(claude.state.calls).toHaveLength(2);
    expect(stand.children.map((child) => child.ends)).toEqual([0]);
    expect(attempts()).toEqual([]);
    if (windows) expect(readdirSync(home)).toEqual([".local"]);
    else expect(records("claude").names()).toEqual([]);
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
    const { work, claude, fetcher, call, place } = installWork();
    const seen: ShellAgent[][] = [];
    work.subscribe(() => seen.push(work.list()));
    fetcher.answer = () => answer(404);
    expect(await call("agent.install", { agent: "claude" })).toEqual({
      value: { result: "failed", reason: "download-failed" },
    });
    place("claude");
    place("codex");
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
  it("is busy while young, unfinished once older, and gone when the program is found", async (context) => {
    macInstall(
      context,
      "no start record to age, Windows drops the hold with its holder: windows-install.test.ts reclaims only an idle unchanged attempt",
    );
    const { work, folder, stand, clock, call, entry, records } = setUpWork();
    records("claude").reserve(clock.now());
    expect(await call("agent.install", { agent: "claude" })).toEqual({
      value: { result: "failed", reason: "busy" },
    });
    clock.advance(INSTALL_HOLD_MS);
    expect(await call("agent.install", { agent: "claude" })).toEqual({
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

  it("is left in place, with its script, when the engine stops waiting at the limit", async (context) => {
    macInstall(
      context,
      "Windows ends the installer at the limit: windows-install.test.ts ends the attempt and releases its folder on timeout",
    );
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

describe("a sign-in whose program can't be started", () => {
  it("answers could-not-start, never shows it signing in and keeps no end", async () => {
    const folder = tempDir("agents-path-");
    placeProgram(folder, "claude");
    const claude = claudeChecks();
    const work = createAgentWork({
      record: testRecord(recordPath()),
      agents: new Map<string, AgentAdapter>([
        ["claude", new ClaudeAdapter({ ...claude, startProgram: claude.start })],
      ]),
      env: { PATH: folder },
      cwd: tempDir("engine-home-"),
      clock: countingClock(),
      setUp: {
        // The engine's own starter, its program gone after the check: Node gives back a handle
        // and says only after that it could not start it. Nothing runs.
        start: (launch) => {
          rmSync(launch.command);
          return setUpStarter()(launch);
        },
        home: tempDir("person-"),
      },
    });
    onTestFinished(() => work.close());
    const shown: ShellAgent[] = [];
    work.subscribe(() => shown.push(...work.list()));
    expect(
      await work.callers["agent.sign-in"]!({ agent: "claude" }, new AbortController().signal),
    ).toEqual({ value: { result: "failed", reason: "could-not-start" } });
    await settle();
    expect(shown.some((each) => each.signingIn)).toBe(false);
    expect(work.list().find((each) => each.agent === "claude")).toMatchObject({
      state: "not-signed-in",
      signingIn: false,
      lastSignIn: null,
    });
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

describe("F-474: a sign-in on Windows", () => {
  /** Claude Code's adapter, found signed out, whose sign-in starts `command`. */
  class Starting extends ClaudeAdapter {
    readonly #command: string;
    constructor(command: string) {
      super();
      this.#command = command;
    }
    override async look(): Promise<AgentLook> {
      return { found: true, signedIn: false };
    }
    override async signInLaunch(input: Parameters<ClaudeAdapter["signInLaunch"]>[0]) {
      return { command: this.#command, args: ["auth", "login"], cwd: input.cwd, env: input.env };
    }
  }

  it("starts only the program a session would start, its path compared as Windows resolves it, with the platform passed in", async () => {
    // A made-up computer: only these files, each name matching whatever its case, and two links
    // to Claude Code's program, a launcher's name and another program's.
    const paths = ["C:\\Tools\\claude.exe", "C:\\Other\\claude.exe"];
    const links = ["C:\\Tools\\claude.cmd", "C:\\Alias\\claude.exe"];
    // `\\?\` before a drive's path hands the rest to the file system as it is.
    const real = (given: string) => {
      const path = given.replace(/^\\\\\?\\(?=[A-Za-z]:\\)/u, "");
      return links.some((link) => link.toLowerCase() === path.toLowerCase())
        ? paths[0]
        : paths.find((each) => each.toLowerCase() === path.toLowerCase());
    };
    const host = {
      platform: "win32" as const,
      exists: (path: string) => real(path) !== undefined,
      read: () => undefined,
      // Each file starts as a Windows program does.
      withFile: <T>(path: string, use: (at: (position: number, length: number) => Buffer) => T) => {
        if (real(path) === undefined) return undefined;
        const bytes = Buffer.from(PROGRAM, "latin1");
        return use((position, length) => bytes.subarray(position, position + length));
      },
      real,
    };
    const env = { Path: "C:\\Tools", PATHEXT: ".COM;.EXE;.BAT;.CMD" };
    const signIn = async (command: string, path = env) => {
      // The engine's own starter, over a stand-in for Node's spawn: nothing runs.
      const spawned: unknown[][] = [];
      const child = Object.assign(new EventEmitter(), {
        pid: 1,
        kill: () => (setImmediate(() => child.emit("exit", null, "SIGTERM")), true),
      });
      const spawn = ((...args: unknown[]) => (spawned.push(args), child)) as never;
      const cwd = tempDir("engine-home-");
      const work = createAgentWork({
        record: testRecord(recordPath()),
        agents: new Map<string, AgentAdapter>([["claude", new Starting(command)]]),
        env: path,
        cwd,
        clock: countingClock(),
        setUp: { start: setUpStarter(spawn), platform: "win32", home: tempDir("person-"), host },
      });
      onTestFinished(() => work.close());
      const asked = work.callers["agent.sign-in"]!(
        { agent: "claude" },
        new AbortController().signal,
      );
      return { answer: await asked, spawned, cwd };
    };
    for (const same of ["C:\\Tools\\claude.exe", "c:\\TOOLS\\Claude.EXE"]) {
      const { answer, spawned, cwd } = await signIn(same);
      expect(answer).toEqual({ value: { result: "started", id: expect.any(String) } });
      // The program the engine found, not the adapter's spelling of it, with no shell and every
      // stream ignored.
      expect(spawned).toEqual([
        [
          "C:\\Tools\\claude.exe",
          ["auth", "login"],
          { cwd, env, stdio: ["ignore", "ignore", "ignore"], detached: false, shell: false },
        ],
      ]);
    }
    const refused = { answer: { value: { result: "failed", reason: "could-not-start" } } };
    for (const other of [
      // A launcher's name and another path, each leading to that program.
      "C:\\Tools\\claude.cmd",
      "C:\\Alias\\claude.exe",
      "C:\\Other\\claude.exe",
      "C:\\Missing\\claude.exe",
      "C:\\Tools\\..\\Tools\\claude.exe",
      "C:\\Tools\\claude.exe.",
      "\\\\?\\C:\\Tools\\claude.exe",
    ])
      expect(await signIn(other)).toMatchObject({ ...refused, spawned: [] });
    // A PATH folder written with `\\?\`: both looks find the program in its plain spelling, which
    // starts; the adapter's `\\?\` spelling of it still doesn't.
    const verbatim = { Path: "\\\\?\\C:\\Tools", PATHEXT: env.PATHEXT };
    const plain = await signIn("C:\\Tools\\claude.exe", verbatim);
    expect(plain.answer).toEqual({ value: { result: "started", id: expect.any(String) } });
    expect(plain.spawned.map(([command]) => command)).toEqual(["C:\\Tools\\claude.exe"]);
    expect(await signIn("\\\\?\\C:\\Tools\\claude.exe", verbatim)).toMatchObject({
      ...refused,
      spawned: [],
    });
    // No program where a session would look: whatever the adapter names, nothing starts.
    const nowhere = { Path: "C:\\Empty", PATHEXT: env.PATHEXT };
    expect(await signIn("C:\\Tools\\claude.exe", nowhere)).toMatchObject({
      ...refused,
      spawned: [],
    });
  });

  it("starts Codex with what its launcher's script would hand it, as the engine's own look finds it, and nothing else, with the platform passed in", async () => {
    // A made-up computer with Codex as npm installs it; nothing runs.
    const npm = "C:\\Users\\person\\AppData\\Roaming\\npm";
    const codex = `${npm}\\node_modules\\@openai\\codex`;
    const platform = `${codex}\\node_modules\\@openai\\codex-win32-x64`;
    const program = `${platform}\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe`;
    const host = windowsHost({
      [`${npm}\\codex.cmd`]: npmScriptLauncher("node_modules\\@openai\\codex\\bin\\codex.js"),
      [`${codex}\\bin\\codex.js`]: "a script",
      [`${codex}\\package.json`]: JSON.stringify({
        name: "@openai/codex",
        version: "0.177.3",
        optionalDependencies: { "@openai/codex-win32-x64": "npm:@openai/codex@0.177.3-win32-x64" },
      }),
      [`${platform}\\package.json`]: JSON.stringify({
        name: "@openai/codex",
        version: "0.177.3-win32-x64",
        os: ["win32"],
        cpu: ["x64"],
      }),
      [program]: PROGRAM,
    });
    /** Codex's adapter on that computer, its sign-in's command changed by `change`. */
    class Changed extends CodexAdapter {
      readonly #change: (launch: ProgramLaunch) => ProgramLaunch;
      constructor(
        start: ConstructorParameters<typeof CodexAdapter>[0]["start"],
        change: (launch: ProgramLaunch) => ProgramLaunch,
      ) {
        super({ version: "0.0.0", host, ...(start === undefined ? {} : { start }) });
        this.#change = change;
      }
      override async signInLaunch(input: Parameters<CodexAdapter["signInLaunch"]>[0]) {
        const launch = await super.signInLaunch(input);
        return launch && this.#change(launch);
      }
    }
    // Another manager's mark and a terminal's token, which Codex's script takes out.
    const path = { Path: npm, PATHEXT: ".COM;.EXE;.BAT;.CMD" };
    const env = { ...path, codex_managed_by_bun: "1", OSC7577_TOKEN: "pane" };
    const managed = { ...path, CODEX_MANAGED_PACKAGE_ROOT: codex, CODEX_MANAGED_BY_NPM: "1" };
    const signIn = async (
      change: (launch: ProgramLaunch) => ProgramLaunch = (launch) => launch,
    ) => {
      const stand = setUpStand();
      const cwd = tempDir("engine-home-");
      const work = createAgentWork({
        record: testRecord(recordPath()),
        agents: new Map<string, AgentAdapter>([
          ["codex", new Changed(codexChecks().start, change)],
        ]),
        env,
        cwd,
        clock: countingClock(),
        setUp: { start: stand.start, platform: "win32", home: tempDir("person-"), host },
      });
      onTestFinished(() => work.close());
      const asked = work.callers["agent.sign-in"]!(
        { agent: "codex" },
        new AbortController().signal,
      );
      return { answer: await asked, launches: stand.launches, cwd };
    };
    const started = await signIn();
    expect(started.answer).toEqual({ value: { result: "started", id: expect.any(String) } });
    expect(started.launches).toEqual([
      { command: program, args: ["login"], cwd: started.cwd, env: managed },
    ]);
    const without = (from: Readonly<Record<string, string>>, name: string) =>
      Object.fromEntries(Object.entries(from).filter(([key]) => key !== name));
    for (const change of [
      // As a program found as itself starts: the environment as it was given.
      (launch: ProgramLaunch) => ({ ...launch, env }),
      (launch: ProgramLaunch) => ({ ...launch, env: path }),
      // Another manager's mark, Codex's package elsewhere, a mark in another case, a token kept.
      (launch: ProgramLaunch) => ({
        ...launch,
        env: { ...without(launch.env, "CODEX_MANAGED_BY_NPM"), CODEX_MANAGED_BY_PNPM: "1" },
      }),
      (launch: ProgramLaunch) => ({
        ...launch,
        env: { ...launch.env, CODEX_MANAGED_PACKAGE_ROOT: `${npm}\\elsewhere` },
      }),
      (launch: ProgramLaunch) => ({ ...launch, env: { ...launch.env, codex_managed_by_npm: "1" } }),
      (launch: ProgramLaunch) => ({ ...launch, env: { ...launch.env, OSC7577_TOKEN: "pane" } }),
      // Its launcher, which leads to the same program.
      (launch: ProgramLaunch) => ({ ...launch, command: `${npm}\\codex.cmd` }),
    ]) {
      const refused = await signIn(change);
      expect(refused.answer).toEqual({ value: { result: "failed", reason: "could-not-start" } });
      expect(refused.launches).toEqual([]);
    }
  });

  it.runIf(process.platform === "win32")(
    "starts the program npm's launcher leads to, never the launcher, on this computer",
    async () => {
      const { folder, cwd, env, stand, call } = setUpWork({ platform: "win32" });
      // Nothing there yet: the look says so, and nothing starts.
      for (const agent of ["claude", "codex"])
        expect(await call("agent.sign-in", { agent })).toEqual({
          value: { result: "failed", reason: "not-found" },
        });
      expect(stand.launches).toEqual([]);
      /** A file at `path`, its folders made; nothing runs it. */
      const place = (path: string, text: string) => {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, text);
        return path;
      };
      // Each launcher as npm (cmd-shim 8) writes it, for a program and for a Node script.
      const head =
        "@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n";
      place(
        join(folder, "claude.cmd"),
        `${head}"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n`,
      );
      place(
        join(folder, "codex.cmd"),
        `${head}\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n`,
      );
      // Each program first the text an install leaves when it is missing: no program, so no look
      // finds one and nothing starts.
      const placeholder = 'echo "Error: native binary not installed." >&2\nexit 1\n';
      const claudePath = place(
        join(folder, "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe"),
        placeholder,
      );
      const codex = join(folder, "node_modules", "@openai", "codex");
      place(join(codex, "bin", "codex.js"), "a script");
      const [name, triple] =
        process.arch === "arm64"
          ? ["codex-win32-arm64", "aarch64-pc-windows-msvc"]
          : ["codex-win32-x64", "x86_64-pc-windows-msvc"];
      // Each manifest as 0.177.3 publishes it.
      const version = `0.177.3-win32-${process.arch}`;
      place(
        join(codex, "package.json"),
        JSON.stringify({
          name: "@openai/codex",
          version: "0.177.3",
          optionalDependencies: { [`@openai/${name}`]: `npm:@openai/codex@${version}` },
        }),
      );
      const platform = join(codex, "node_modules", "@openai", name);
      place(
        join(platform, "package.json"),
        JSON.stringify({ name: "@openai/codex", version, os: ["win32"], cpu: [process.arch] }),
      );
      const codexPath = place(join(platform, "vendor", triple, "bin", "codex.exe"), placeholder);
      for (const agent of ["claude", "codex"])
        expect(await call("agent.sign-in", { agent })).toEqual({
          value: { result: "failed", reason: "not-found" },
        });
      expect(stand.launches).toEqual([]);
      // Then programs, starting as every Windows program does; none ever runs.
      place(claudePath, PROGRAM);
      place(codexPath, PROGRAM);
      expect(await call("agent.sign-in", { agent: "claude" })).toEqual({
        value: { result: "started", id: expect.any(String) },
      });
      expect(await call("agent.sign-in", { agent: "codex" })).toEqual({
        value: { result: "started", id: expect.any(String) },
      });
      // Codex with what its launcher's script would hand it: its package, and npm's mark.
      const managed = {
        ...env,
        CODEX_MANAGED_PACKAGE_ROOT: realpathSync.native(codex),
        CODEX_MANAGED_BY_NPM: "1",
      };
      expect(stand.launches).toEqual([
        { command: realpathSync.native(claudePath), args: ["auth", "login"], cwd, env },
        { command: realpathSync.native(codexPath), args: ["login"], cwd, env: managed },
      ]);
    },
  );

  it.runIf(process.platform === "win32")(
    "starts the program in a PATH folder written with \\\\?\\ in its plain spelling, on this computer",
    async () => {
      const folder = realpathSync.native(tempDir("agents-path-"));
      const env = { PATH: `\\\\?\\${folder}` };
      const { cwd, stand, call } = setUpWork({ platform: "win32", env });
      const program = placeProgram(folder, "claude");
      expect(await call("agent.sign-in", { agent: "claude" })).toEqual({
        value: { result: "started", id: expect.any(String) },
      });
      expect(stand.launches).toEqual([{ command: program, args: ["auth", "login"], cwd, env }]);
    },
  );

  it.runIf(process.platform === "win32")(
    "starts nothing in another package that a junction at the agent's package leads to, on this computer",
    async () => {
      const { folder, stand, call } = setUpWork({ platform: "win32" });
      const place = (path: string, text: string) => {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, text);
      };
      const head =
        "@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n";
      place(
        join(folder, "claude.cmd"),
        `${head}"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n`,
      );
      place(
        join(folder, "codex.cmd"),
        `${head}\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n`,
      );
      // Another package beside them, with a program where each agent's would be; none ever runs.
      const [name, triple] =
        process.arch === "arm64"
          ? ["codex-win32-arm64", "aarch64-pc-windows-msvc"]
          : ["codex-win32-x64", "x86_64-pc-windows-msvc"];
      const other = join(folder, "node_modules", "other");
      // Its manifest Codex's for this processor, as Codex's own declares it: only where the
      // junction leads keeps it out.
      const version = `0.177.3-win32-${process.arch}`;
      place(
        join(other, "package.json"),
        JSON.stringify({ name: "@openai/codex", version, os: ["win32"], cpu: [process.arch] }),
      );
      place(join(other, "bin", "claude.exe"), PROGRAM);
      place(join(other, "vendor", triple, "bin", "codex.exe"), PROGRAM);
      // Claude Code's package, and Codex's package for this processor, each a junction to it.
      const junction = (from: string) => {
        mkdirSync(dirname(from), { recursive: true });
        symlinkSync(other, from, "junction");
      };
      junction(join(folder, "node_modules", "@anthropic-ai", "claude-code"));
      const codex = join(folder, "node_modules", "@openai", "codex");
      place(join(codex, "bin", "codex.js"), "a script");
      place(
        join(codex, "package.json"),
        JSON.stringify({
          name: "@openai/codex",
          version: "0.177.3",
          optionalDependencies: { [`@openai/${name}`]: `npm:@openai/codex@${version}` },
        }),
      );
      junction(join(codex, "node_modules", "@openai", name));
      for (const agent of ["claude", "codex"])
        expect(await call("agent.sign-in", { agent })).toEqual({
          value: { result: "failed", reason: "not-found" },
        });
      expect(stand.launches).toEqual([]);
    },
  );

  it.runIf(process.platform === "win32")(
    "starts Codex's program through the alias pnpm 11 links for this processor, and none another version's, on this computer",
    async () => {
      const place = (path: string, text: string) => {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, text);
        return path;
      };
      const junction = (from: string, to: string) => {
        mkdirSync(dirname(from), { recursive: true });
        symlinkSync(to, from, "junction");
      };
      const [tag, triple] =
        process.arch === "arm64"
          ? ["win32-arm64", "aarch64-pc-windows-msvc"]
          : ["win32-x64", "x86_64-pc-windows-msvc"];
      /**
       * Codex installed by pnpm 11.9 in a home of its own: its launcher in `bin`, its install a
       * junction to Codex in the store, and the alias Codex declares for this processor a junction to
       * Codex at `version` there, under Codex's own name. Each manifest as 0.177.3 publishes it.
       */
      const pnpm11 = (version: string) => {
        const home = join(realpathSync.native(tempDir("pnpm-")), "pnpm");
        const install = "1ab8-1a269efd57f";
        const target = `..\\global\\v11\\${install}\\node_modules\\@openai\\codex\\bin\\codex.js`;
        place(
          join(home, "bin", "codex.CMD"),
          `@SETLOCAL\r\n@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\${target}" %*\r\n) ELSE (\r\n  @SET PATHEXT=%PATHEXT:;.JS;=;%\r\n  node  "%~dp0\\${target}" %*\r\n)\r\n`,
        );
        const inStore = (at: string) =>
          join(home, "store", "v11", "links", "@openai", "codex", at, "97467f61", "node_modules");
        const codex = join(inStore("0.177.3"), "@openai", "codex");
        place(
          join(codex, "package.json"),
          JSON.stringify({
            name: "@openai/codex",
            version: "0.177.3",
            bin: { codex: "bin/codex.js" },
            optionalDependencies: {
              [`@openai/codex-${tag}`]: `npm:@openai/codex@0.177.3-${tag}`,
            },
          }),
        );
        place(join(codex, "bin", "codex.js"), "a script");
        junction(join(home, "global", "v11", install, "node_modules", "@openai", "codex"), codex);
        const platform = join(inStore(version), "@openai", "codex");
        place(
          join(platform, "package.json"),
          JSON.stringify({ name: "@openai/codex", version, os: ["win32"], cpu: [process.arch] }),
        );
        const program = place(join(platform, "vendor", triple, "bin", "codex.exe"), PROGRAM);
        junction(join(dirname(codex), `codex-${tag}`), platform);
        return { env: { PATH: join(home, "bin") }, program, codex };
      };

      const declared = pnpm11(`0.177.3-${tag}`);
      const { cwd, stand, call } = setUpWork({ platform: "win32", env: declared.env });
      expect(await call("agent.sign-in", { agent: "codex" })).toEqual({
        value: { result: "started", id: expect.any(String) },
      });
      // With what Codex's script would hand it: its package where the store keeps it, and pnpm's mark.
      const env = {
        ...declared.env,
        CODEX_MANAGED_PACKAGE_ROOT: realpathSync.native(declared.codex),
        CODEX_MANAGED_BY_PNPM: "1",
      };
      expect(stand.launches).toEqual([
        { command: realpathSync.native(declared.program), args: ["login"], cwd, env },
      ]);

      const another = setUpWork({ platform: "win32", env: pnpm11(`0.170.0-${tag}`).env });
      expect(await another.call("agent.sign-in", { agent: "codex" })).toEqual({
        value: { result: "failed", reason: "not-found" },
      });
      expect(another.stand.launches).toEqual([]);
    },
  );

  it.runIf(process.platform === "win32")(
    "starts Codex's program that pnpm's launcher in a project's .bin leads to in the project's own store, and none outside it, on this computer",
    async () => {
      const place = (path: string, text: string) => {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, text);
        return path;
      };
      const [tag, triple] =
        process.arch === "arm64"
          ? ["win32-arm64", "aarch64-pc-windows-msvc"]
          : ["win32-x64", "x86_64-pc-windows-msvc"];
      /**
       * A project's pnpm 11.9 install of Codex: its launcher in `node_modules\.bin`, Codex in one
       * folder of the project's store, and the alias Codex declares for this processor a junction
       * to Codex at that processor's version, at `platform` or in that store. Each manifest as
       * 0.177.3 publishes it.
       */
      const project = (platform?: string) => {
        const modules = join(realpathSync.native(tempDir("pnpm-project-")), "node_modules");
        const at = "@openai+codex@0.177.3";
        const target = `..\\.pnpm\\${at}\\node_modules\\@openai\\codex\\bin\\codex.js`;
        const nodePath = join(modules, ".pnpm", "node_modules");
        place(
          join(modules, ".bin", "codex.CMD"),
          `@SETLOCAL\r\n@IF NOT DEFINED NODE_PATH (\r\n  @SET "NODE_PATH=${nodePath}"\r\n) ELSE (\r\n  @SET "NODE_PATH=${nodePath};%NODE_PATH%"\r\n)\r\n@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\${target}" %*\r\n) ELSE (\r\n  @SET PATHEXT=%PATHEXT:;.JS;=;%\r\n  node  "%~dp0\\${target}" %*\r\n)\r\n`,
        );
        const codex = join(modules, ".pnpm", at, "node_modules", "@openai", "codex");
        place(
          join(codex, "package.json"),
          JSON.stringify({
            name: "@openai/codex",
            version: "0.177.3",
            bin: { codex: "bin/codex.js" },
            optionalDependencies: {
              [`@openai/codex-${tag}`]: `npm:@openai/codex@0.177.3-${tag}`,
            },
          }),
        );
        place(join(codex, "bin", "codex.js"), "a script");
        const processor =
          platform ?? join(modules, ".pnpm", `${at}-${tag}`, "node_modules", "@openai", "codex");
        place(
          join(processor, "package.json"),
          JSON.stringify({
            name: "@openai/codex",
            version: `0.177.3-${tag}`,
            os: ["win32"],
            cpu: [process.arch],
          }),
        );
        const program = place(join(processor, "vendor", triple, "bin", "codex.exe"), PROGRAM);
        symlinkSync(processor, join(dirname(codex), `codex-${tag}`), "junction");
        return { env: { PATH: join(modules, ".bin") }, program, codex };
      };

      const local = project();
      const { cwd, stand, call } = setUpWork({ platform: "win32", env: local.env });
      expect(await call("agent.sign-in", { agent: "codex" })).toEqual({
        value: { result: "started", id: expect.any(String) },
      });
      // With what Codex's script would hand it: its package in the project's store, and pnpm's mark.
      const env = {
        ...local.env,
        CODEX_MANAGED_PACKAGE_ROOT: realpathSync.native(local.codex),
        CODEX_MANAGED_BY_PNPM: "1",
      };
      expect(stand.launches).toEqual([
        { command: realpathSync.native(local.program), args: ["login"], cwd, env },
      ]);

      // The alias a junction to a package of Codex's name outside the project's store.
      const outside = join(realpathSync.native(tempDir("pnpm-outside-")), "node_modules");
      const escaped = setUpWork({
        platform: "win32",
        env: project(join(outside, "@openai", "codex")).env,
      });
      expect(await escaped.call("agent.sign-in", { agent: "codex" })).toEqual({
        value: { result: "failed", reason: "not-found" },
      });
      expect(escaped.stand.launches).toEqual([]);
    },
  );

  it("from another computer is not offered: it reads the program's output and its browser is a POSIX path", async () => {
    const { stand, call } = setUpWork({ platform: "win32" });
    for (const agent of ["claude", "codex"])
      expect(await call("agent.sign-in.away", { agent })).toEqual({
        value: { result: "failed", reason: "not-supported" },
      });
    expect(stand.launches).toEqual([]);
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

  it("looks now at the one subscription a person asks again for, a moment after a look said it was signed out", async () => {
    const { work, folder, claude, codex, clock, call, entry } = setUpWork();
    placeProgram(folder, "claude");
    placeProgram(folder, "codex");
    await call("agents.look");
    expect(entry("codex").state).toBe("not-signed-in");
    const looks = codex.state.launches.length;
    const checks = claude.state.calls.length;
    // Signed in just now, in the program itself.
    codex.state.signed = "yes";
    // Asked as before, the look a moment old is the answer, and nothing starts.
    await call("agents.look");
    expect(await call("agents.look", { subscription: "codex" })).toMatchObject({
      value: { subscription: "codex", state: "not-signed-in" },
    });
    expect(codex.state.launches).toHaveLength(looks);
    // Asked again, it looks now; two asks together share the one look.
    const [first, second] = await Promise.all([
      call("agents.look", { subscription: "codex", again: true }),
      call("agents.look", { subscription: "codex", again: true }),
    ]);
    expect(first).toMatchObject({ value: { subscription: "codex", state: "ready" } });
    expect(second).toEqual(first);
    expect(codex.state.launches).toHaveLength(looks + 1);
    expect(entry("codex").state).toBe("ready");
    // Claude Code's program is not looked at.
    expect(claude.state.calls).toHaveLength(checks);
    // That look is what an ask without again then gets, with nothing started.
    await call("agents.look");
    expect(await call("agents.look", { subscription: "codex" })).toMatchObject({
      value: { state: "ready" },
    });
    expect(codex.state.launches).toHaveLength(looks + 1);
    // A look under way, as a follow starts one, is joined rather than started again.
    clock.advance(FOLLOW_LOOK_MS);
    work.followed();
    await call("agents.look", { subscription: "codex", again: true });
    expect(codex.state.launches).toHaveLength(looks + 2);
  });

  it("refuses again that is not true, or that names no subscription, and starts nothing", async () => {
    const { folder, claude, codex, call } = setUpWork();
    placeProgram(folder, "claude");
    placeProgram(folder, "codex");
    const refused = { refused: "Name one subscription to look at again, with again: true." };
    for (const again of [false, "true", 1, null, {}])
      expect(await call("agents.look", { subscription: "codex", again })).toEqual(refused);
    expect(await call("agents.look", { again: true })).toEqual(refused);
    expect(codex.state.launches).toEqual([]);
    expect(claude.state.calls).toEqual([]);
    // A client that sends no again is answered as before.
    expect(await call("agents.look", {})).toMatchObject({ value: { agents: [{}, {}] } });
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
