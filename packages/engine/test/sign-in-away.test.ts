// An agent's sign-in for a person at another computer. No agent program is started: Claude Code's
// sign-in is a shell script written here, in a temporary folder, that prints what a sign-in prints
// and reads its standard input; Codex's app-server is a stand-in transport that answers its
// requests. The address and the codes are made up.
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PassThrough } from "node:stream";
import {
  ClaudeAdapter,
  SIGN_IN_BROWSER,
  claudeSignInAddress,
  CodexAdapter,
  type AgentAdapter,
  type AgentTransport,
  type ClaudeAdapterOptions,
  type StartProgram,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  awayStarter,
  createAgentWork,
  SIGN_INS,
  spawnAwayProgram,
  spawnSetUpProgram,
  type AwayChild,
} from "../src/agents/setup.ts";
import type { WindowsPrograms } from "../src/agents/windows-sign-in.ts";
import {
  AWAY_SIGN_IN_LIMIT_MS,
  ENGINE_PROTOCOL,
  LOOK_AGAIN_MS,
  SIGN_IN_LINK_WAIT_MS,
  SIGN_IN_LOOK_MS,
  SIGN_IN_SLOW_MS,
  SIGN_IN_ADDRESS_WAIT_MS,
  subscriptionDeciders,
  type ShellAgent,
  type ShellSubscription,
} from "../src/index.ts";
import type * as Scopes from "../src/wire/scopes.ts";
import { callScope } from "../src/wire/scopes.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { connect, manualClock, owner, serve, type Frame, type Peer } from "./socket.ts";

// A second credential that may read and operate but not manage.
const OPERATOR = "operator-secret-7a2d-41c9-9e0b-6f3a";
vi.mock("../src/wire/scopes.ts", async (actual) => {
  const real = await actual<typeof Scopes>();
  return {
    ...real,
    credentialScopes: (credential: string, ownerSecret: string) =>
      credential === OPERATOR
        ? ["read", "operate"]
        : real.credentialScopes(credential, ownerSecret),
  };
});

const ADDRESS = "https://claude.ai/oauth/authorize?code=true&state=made-up-address-7f3c";
const PASTED = "made-up-pasted-code-91d2#state-4b";
const DEVICE_PAGE = "https://auth.example.test/codex/device-made-up-page-5e1";
const SHORT_CODE = "MADE-UP-USER-CODE-0A9";

/** The link a sign-in on this computer prints, as each program words its own. */
const LINK = "https://claude.com/cai/oauth/authorize?code=true&state=made-up-link-2c7e";
const CODEX_LINK =
  "https://auth.openai.com/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback&state=made-up-link-b83a";

const NO_CODE_WAITED = { refused: "No sign-in of yours is waiting for a code." };
const NOT_A_CODE = { refused: "That is not a code the sign-in can take." };
const NOT_YOURS = { refused: "No sign-in of yours is running." };

const until = (check: () => void) => vi.waitFor(check, { timeout: 10_000, interval: 10 });
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

/** Claude Code's look, answered by a stand-in: `--version`, then `auth status --json`. */
function claudeLooks() {
  /**
   * `hold`, when set, is waited for before `auth status` answers. `signed` is the default's;
   * a named subscription is signed in when its home is in `signedHomes`.
   */
  const state = {
    signed: false,
    signedHomes: new Set<string>(),
    hold: undefined as Promise<void> | undefined,
  };
  const start: StartProgram = (call) => {
    if (call.args[0] === "--version") {
      return { ended: Promise.resolve({ code: 0, stdout: "2.1.326 (Claude Code)\n" }), stop() {} };
    }
    const ended = Promise.resolve(state.hold).then(() => {
      const home = call.env.CLAUDE_CONFIG_DIR;
      const signed = home === undefined ? state.signed : state.signedHomes.has(home);
      const stdout = JSON.stringify({ loggedIn: signed, authMethod: "claude.ai" });
      return { code: signed ? 0 : 1, stdout };
    });
    return { ended, stop() {} };
  };
  const run: NonNullable<ClaudeAdapterOptions["run"]> = () => ({
    [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }),
    interrupt: async () => undefined,
    setModel: async () => {},
    applyFlagSettings: async () => {},
    supportedModels: async () => {
      throw new Error("none");
    },
    close() {},
  });
  return { state, adapter: new ClaudeAdapter({ startProgram: start, run }) };
}

/**
 * Claude Code's sign-in, as a shell script named `claude` on the engine's PATH: it writes down
 * its arguments, `BROWSER` and the home it was given, prints the lines of `print`, then (unless `quit`) reads one line,
 * writes it down, and exits with `status`. Only the shell's own builtins: its PATH has nothing else.
 */
function claudeScript(
  folder: string,
  lines: readonly string[],
  options: { status?: number; quit?: boolean } = {},
) {
  const at = (name: string) => join(folder, name);
  writeFileSync(at("print"), lines.map((line) => `${line}\n`).join(""));
  const script = [
    "#!/bin/sh",
    `printf '%s' "$*" > '${at("args")}'`,
    `printf '%s' "$BROWSER" > '${at("browser")}'`,
    `printf '%s' "$CLAUDE_CONFIG_DIR" > '${at("home")}'`,
    `while IFS= read -r line <&3; do printf '%s\\n' "$line"; done 3< '${at("print")}'`,
    options.quit === true ? "exit 1" : "",
    `IFS= read -r code || exit 4`,
    `printf '%s' "$code" > '${at("got")}'`,
    `exit ${options.status ?? 0}`,
    "",
  ].join("\n");
  writeFileSync(at("claude"), script);
  chmodSync(at("claude"), 0o755);
  const read = (name: string) =>
    existsSync(at(name)) ? readFileSync(at(name), "utf8") : undefined;
  return { read };
}

/**
 * `codex login`, as a shell script: it prints `lines` on its standard error, then waits to be ended,
 * or with `quit` ends at once.
 */
function codexScript(folder: string, lines: readonly string[], options: { quit?: boolean } = {}) {
  const print = join(folder, "print-codex");
  writeFileSync(print, lines.map((line) => `${line}\n`).join(""));
  const script = [
    "#!/bin/sh",
    `while IFS= read -r line <&3; do printf '%s\\n' "$line" >&2; done 3< '${print}'`,
    options.quit === true ? "exit 1" : "exec /bin/sleep 60",
    "",
  ].join("\n");
  writeFileSync(join(folder, "codex"), script);
  chmodSync(join(folder, "codex"), 0o755);
}

/** A file named `codex`, which nothing runs: the adapter's stand-in transport is started instead. */
function placeCodex(folder: string) {
  writeFileSync(join(folder, "codex"), "#!/bin/sh\nexit 3\n");
  chmodSync(join(folder, "codex"), 0o755);
}

/**
 * `codex app-server`, answered by a stand-in transport: the handshake, the account, and the
 * device way's start and cancel. `complete` sends `account/login/completed` on each running one.
 */
function codexServer() {
  const state = {
    signed: false,
    start: {
      type: "chatgptDeviceCode",
      loginId: "login-1",
      userCode: SHORT_CODE,
      verificationUrl: DEVICE_PAGE,
    } as unknown,
    startError: undefined as string | undefined,
    /** The start is left unanswered, as by an app-server that is slow. */
    holdStart: false,
    cancels: [] as unknown[],
    deviceStops: 0,
  };
  const devices: { emit(frame: unknown): void; exit(): void }[] = [];
  const start = () => {
    const frames = new EventEmitter();
    const exits = new EventEmitter();
    let device = false;
    const reply = (frame: unknown) => queueMicrotask(() => frames.emit("frame", frame));
    const transport: AgentTransport = {
      send(frame) {
        const { id, method, params } = frame as { id?: number; method?: string; params?: unknown };
        if (id === undefined) return;
        if (method === "initialize") return reply({ id, result: {} });
        if (method === "account/read") {
          const account = state.signed ? { type: "chatgpt", email: "x", planType: "plus" } : null;
          return reply({ id, result: { account, requiresOpenaiAuth: true } });
        }
        if (method === "account/login/start") {
          device = true;
          devices.push({
            emit: (each) => frames.emit("frame", each),
            exit: () => exits.emit("exit"),
          });
          if (state.holdStart) return;
          if (state.startError !== undefined)
            return reply({ id, error: { code: -32600, message: state.startError } });
          return reply({ id, result: state.start });
        }
        if (method === "account/login/cancel") {
          state.cancels.push(params);
          return reply({ id, result: {} });
        }
        reply({ id, error: { code: -32601, message: "unknown" } });
      },
      onFrame(listener) {
        frames.on("frame", listener);
        return () => frames.off("frame", listener);
      },
      onExit(listener) {
        const once = () => listener({ status: "error", error: "ended" });
        exits.on("exit", once);
        return () => exits.off("exit", once);
      },
    };
    return {
      transport,
      stop: () => {
        if (!device) return;
        state.deviceStops += 1;
        exits.emit("exit");
      },
    };
  };
  const complete = (params: Record<string, unknown>) => {
    for (const device of devices) device.emit({ method: "account/login/completed", params });
  };
  return { state, start, complete, devices };
}

let asks = 0;
async function ask(peer: Peer, kind: string, payload: Frame = {}) {
  const id = `ask-${++asks}`;
  peer.send({ t: "call", id, kind, payload });
  for (;;) {
    const frame = await peer.next();
    if (frame.t === "answer" && frame.id === id)
      return frame.ok === true ? { value: frame.value } : { refused: frame.reason };
  }
}

/** An engine's server with its agents' work, the owner following its shell, and devices to pair. */
async function awayEngine(
  options: { codex?: boolean; windows?: WindowsPrograms; here?: boolean } = {},
) {
  const folder = realpathSync(tempDir("away-path-"));
  const cwd = realpathSync(tempDir("away-home-"));
  const path = recordPath();
  const record = testRecord(path, { deciders: subscriptionDeciders({ engineHome: cwd }) });
  const clock = manualClock();
  const claude = claudeLooks();
  const codex = codexServer();
  const awayChildren: AwayChild[] = [];
  /** Each line of a sign-in's output the address check was given, and what it took of it. */
  const offered: { line: string; taken: string | undefined }[] = [];
  const agents = new Map<string, AgentAdapter>([
    ["claude", claude.adapter],
    ...(options.codex === false
      ? []
      : [["codex", new CodexAdapter({ version: "0.0.0", start: codex.start })] as const]),
  ]);
  const work = createAgentWork({
    record,
    agents,
    env: { PATH: folder },
    cwd,
    clock,
    setUp: {
      // A sign-in on this computer is started only by a test of one (`here`).
      start: (launch, output) => {
        if (options.here !== true) throw new Error("not this way");
        return spawnSetUpProgram(launch, output);
      },
      startAway: (launch, pick) => {
        const child = spawnAwayProgram(launch, (line) => {
          const taken = pick(line);
          offered.push({ line, taken });
          return taken;
        });
        awayChildren.push(child);
        return child;
      },
      ...(options.windows === undefined
        ? { platform: "darwin" as const }
        : { platform: "win32" as const, windows: options.windows }),
      home: realpathSync(tempDir("away-person-")),
      canRun: () => true,
    },
  });
  onTestFinished(() => work.close());
  const server = await serve(record, { clock, callers: work.callers, programs: work });
  const me = await owner(server.port);
  me.send({ t: "follow", stream: "shell" });
  const shellAgents: ShellAgent[][] = [];
  const watch = (peer: Peer) => {
    const from = peer.texts.length;
    return () =>
      peer.texts
        .slice(from)
        .map((text) => JSON.parse(text) as Frame)
        .filter((frame) => frame.t === "shell")
        .map((frame) => frame.agents as ShellAgent[]);
  };
  const entry = (agent: string) => work.list().find((each) => each.agent === agent)!;
  /** A paired device: its id, its token, and a socket said hello with it. */
  const device = async () => {
    const code = await ask(me, "device.code.create");
    const made = (code as { value: { code: string } }).value.code;
    const pairing = await connect(server.port);
    pairing.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code: made, name: "Phone" } });
    const welcome = await pairing.next();
    const { id, token } = (welcome as { device: { id: string; token: string } }).device;
    pairing.socket.close();
    const hello = async () => {
      const peer = await connect(server.port);
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
      expect(await peer.next()).toMatchObject({ t: "welcome" });
      return peer;
    };
    return { id, token, peer: await hello(), hello };
  };
  return {
    ...{ folder, cwd, path, record, clock, claude, codex, work, server, me, entry, device },
    ...{ awayChildren, offered, shellAgents, watch },
  };
}

describe("the away sign-in's calls", () => {
  it("need manage, are calls of their own, and leave today's the owner's", () => {
    expect(callScope("agent.sign-in.away")).toBe("manage");
    expect(callScope("agent.sign-in.code")).toBe("manage");
    expect(callScope("agent.sign-in.away.stop")).toBe("manage");
    expect(callScope("agent.sign-in")).toBe("owner");
    expect(callScope("agent.sign-in.stop")).toBe("owner");
  });

  it("#5929: only the starting device can stop its unanswered sign-in after reconnecting", async () => {
    const engine = await awayEngine();
    placeCodex(engine.folder);
    const phone = await engine.device();
    const other = await engine.device();
    expect(JSON.parse(phone.peer.texts[0]!)).toMatchObject({ t: "welcome", signInAttempts: true });
    const attempt = randomUUID();
    engine.codex.state.holdStart = true;
    phone.peer.send({
      t: "call",
      id: "lost",
      kind: "agent.sign-in.away",
      payload: { agent: "codex", attempt },
    });
    await until(() => expect(engine.codex.devices).toHaveLength(1));
    phone.peer.socket.close();
    await phone.peer.closed;
    const back = await phone.hello();
    for (const peer of [engine.me, other.peer])
      expect(await ask(peer, "agent.sign-in.away.stop", { attempt })).toEqual({
        value: { result: "none" },
      });
    expect(engine.codex.state.deviceStops).toBe(0);
    expect(await ask(back, "agent.sign-in.away.stop", { attempt })).toEqual({
      value: { result: "stopped" },
    });
    await until(() => expect(engine.codex.state.deviceStops).toBe(1));
  });

  it("#5929: a stop on reconnect can arrive before the start on the old connection", async () => {
    const engine = await awayEngine();
    placeCodex(engine.folder);
    const phone = await engine.device();
    const back = await phone.hello();
    const attempt = randomUUID();
    expect(await ask(back, "agent.sign-in.away.stop", { attempt })).toEqual({
      value: { result: "none" },
    });
    const start = { agent: "codex", attempt };
    expect(await ask(phone.peer, "agent.sign-in.away", start)).toHaveProperty("refused");
    expect(engine.codex.devices).toHaveLength(0);
    expect(
      await ask(back, "agent.sign-in.away", { ...start, attempt: randomUUID() }),
    ).toMatchObject({
      value: { result: "started" },
    });
  });

  it("#5929: a delayed stop from another window leaves the next sign-in and its own result mark alone", async () => {
    const engine = await awayEngine();
    placeCodex(engine.folder);
    const phone = await engine.device();
    const other = await phone.hello();
    const agent = "codex";
    const first = randomUUID();
    const attempt = randomUUID();
    expect(await ask(phone.peer, "agent.sign-in.away", { agent, attempt: first })).toMatchObject({
      value: { result: "started" },
    });
    engine.clock.advance(AWAY_SIGN_IN_LIMIT_MS);
    const started = await ask(other, "agent.sign-in.away", { agent, attempt });
    expect(started).toMatchObject({ value: { result: "started", id: expect.any(String) } });
    expect(await ask(phone.peer, "agent.sign-in.away.stop", { attempt: first })).toEqual({
      value: { result: "none" },
    });
    expect(engine.entry(agent).signingIn).toBe(true);
    expect(await ask(other, "agent.sign-in.away.stop", { attempt })).toEqual({
      value: { result: "stopped" },
    });
    expect(engine.entry(agent).lastSignInId).toBe((started.value as { id: string }).id);
    expect(JSON.stringify([started, engine.work.list(), engine.me.texts])).not.toContain(attempt);
  });

  it("#5929: attempts cannot name two running sign-ins or fall back to a stop by agent or subscription", async () => {
    const engine = await awayEngine();
    placeCodex(engine.folder);
    claudeScript(engine.folder, [ADDRESS]);
    const attempt = randomUUID();
    const stop = "agent.sign-in.away.stop";
    expect(await ask(engine.me, "agent.sign-in.away", { agent: "codex", attempt })).toMatchObject({
      value: { result: "started" },
    });
    for (const mark of [attempt, null, ""])
      expect(
        await ask(engine.me, "agent.sign-in.away", { agent: "claude", attempt: mark }),
      ).toHaveProperty("refused");
    for (const payload of [
      { agent: "codex", attempt },
      { subscription: "codex", attempt },
      { attempt: null },
    ])
      expect(await ask(engine.me, stop, payload)).toEqual(NOT_YOURS);
    expect(engine.entry("codex").signingIn).toBe(true);
    expect(await ask(engine.me, stop, { attempt })).toEqual({ value: { result: "stopped" } });
  });
});

describe("Claude Code's sign-in address", () => {
  it("is a line that starts https:// on one of its three hosts or under one, with no whitespace", () => {
    for (const taken of [
      ADDRESS,
      "https://claude.com/x",
      "https://console.anthropic.com/oauth?x=1",
      `  ${ADDRESS}\r`,
    ])
      expect(claudeSignInAddress(taken)).toBe(taken.trim());
    for (const refused of [
      "Open this page: https://claude.ai/x",
      "http://claude.ai/x",
      "https://evil.example/claude.ai",
      "https://claude.ai.evil.example/x",
      "https://notclaude.ai/x",
      // A user and a password before the host.
      ["https://user:pass", "claude.ai/x"].join("@"),
      "https://claude.ai/a b",
      `https://claude.ai/${"a".repeat(16_384)}`,
    ])
      expect(claudeSignInAddress(refused)).toBeUndefined();
  });

  it("is given as it was read, never as printed, and refuses a port or a control character", () => {
    // Each of these is read as claude.ai, so that is what is handed on.
    expect(claudeSignInAddress("https://claude.ai\\@evil.example/")).toBe(
      "https://claude.ai/@evil.example/",
    );
    expect(claudeSignInAddress("https://claude%2Eai/x")).toBe("https://claude.ai/x");
    expect(claudeSignInAddress("https://claude\uFF0Eai/x")).toBe("https://claude.ai/x");
    expect(claudeSignInAddress("https://CLAUDE.ai/x")).toBe("https://claude.ai/x");
    for (const refused of [
      "https://claude.ai:8443/x",
      "https://claude.ai/\u001B[2Jx",
      "https://claude.ai/\u0000x",
    ])
      expect(claudeSignInAddress(refused)).toBeUndefined();
  });
});

/** The away starter over a fake spawn: its output fed in chunks, its input kept. */
function fakeAway(chunks: readonly string[]) {
  const stdout = new PassThrough();
  const stdin = new PassThrough();
  const written: string[] = [];
  stdin.on("data", (data: Buffer) => written.push(data.toString("utf8")));
  const calls: unknown[][] = [];
  const child = Object.assign(new EventEmitter(), { pid: 1, kill: () => true, stdout, stdin });
  const spawn = ((...args: unknown[]) => {
    calls.push(args);
    return child;
  }) as never;
  const launch = {
    command: "/x/claude",
    args: ["auth", "login", "--claudeai"],
    cwd: "/x",
    env: { A: "1" },
  };
  const started = awayStarter(spawn)(launch, claudeSignInAddress);
  for (const chunk of chunks) stdout.write(chunk);
  return { started, calls, written, stdout, child };
}

describe("the away starter", () => {
  it("starts a plain child with its output read and its input open, its errors ignored", () => {
    const { calls } = fakeAway([]);
    expect(calls).toEqual([
      [
        "/x/claude",
        ["auth", "login", "--claudeai"],
        {
          cwd: "/x",
          env: { A: "1" },
          stdio: ["pipe", "pipe", "ignore"],
          detached: false,
          shell: false,
          windowsHide: true,
        },
      ],
    ]);
  });

  it("takes the first address among other lines, across chunks, past an over-long line", async () => {
    const long = `https://claude.ai/${"a".repeat(20_000)}`;
    const { started } = fakeAway([
      "Opening your browser…\nhttps://evil.example/x\n",
      long.slice(0, 9_000),
      `${long.slice(9_000)}\n${ADDRESS.slice(0, 20)}`,
      `${ADDRESS.slice(20)}\nhttps://claude.ai/second\n`,
    ]);
    expect(await started.address).toBe(ADDRESS);
  });

  it("gives none when the output ends without one, or is too much before one", async () => {
    const ended = fakeAway(["no address here\n", "https://evil.example/\n"]);
    ended.stdout.end();
    expect(await ended.started.address).toBeUndefined();
    const noisy = fakeAway([`${"x".repeat(1_000)}\n`.repeat(70), `${ADDRESS}\n`]);
    expect(await noisy.started.address).toBeUndefined();
  });

  it("writes once, exactly what it is given", async () => {
    const { started, written } = fakeAway([`${ADDRESS}\n`]);
    await started.address;
    expect(started.write(`${PASTED}\n`)).toBe(true);
    expect(started.write("again\n")).toBe(false);
    await settle();
    expect(written.join("")).toBe(`${PASTED}\n`);
  });
});

describe("on a Windows engine", () => {
  it("#2108: the owner's own app is offered Sign in, a paired device is not, and its sign-in by code is refused as before", async () => {
    const program = "C:\\Users\\someone\\.local\\bin\\claude.exe";
    const engine = await awayEngine({
      codex: false,
      windows: {
        find: async (agent, env) => (agent === "claude" ? { path: program, env } : undefined),
        realpath: async (path) => path,
      },
    });
    claudeScript(engine.folder, []);
    await engine.work.lookAll();
    /** The Claude Code row of the next shell `peer` is sent. */
    const shellRow = async (peer: Peer) => {
      for (;;) {
        const frame = await peer.next();
        if (frame.t !== "shell") continue;
        return (frame.agents as ShellAgent[]).find((row) => row.agent === "claude");
      }
    };
    const me = await owner(engine.server.port);
    me.send({ t: "follow", stream: "shell" });
    expect(await shellRow(me)).toMatchObject({ state: "not-signed-in", canSignIn: true });
    const phone = await engine.device();
    phone.peer.send({ t: "follow", stream: "shell" });
    expect(await shellRow(phone.peer)).toMatchObject({ state: "not-signed-in", canSignIn: false });
    expect(await ask(phone.peer, "agent.sign-in.away", { agent: "claude" })).toEqual({
      value: { result: "failed", reason: "not-supported" },
    });
    expect(engine.awayChildren).toEqual([]);
  });

  it("#2108: a look asked for answers each app as its shell shows it: Sign in for the owner's own app, none for a paired device", async () => {
    const program = "C:\\Users\\someone\\.local\\bin\\claude.exe";
    const engine = await awayEngine({
      codex: false,
      windows: {
        find: async (agent, env) => (agent === "claude" ? { path: program, env } : undefined),
        realpath: async (path) => path,
      },
    });
    claudeScript(engine.folder, []);
    const claudeRow = (answer: { value?: unknown }) =>
      (answer.value as { agents: ShellAgent[] }).agents.find((row) => row.agent === "claude");
    const me = await owner(engine.server.port);
    expect(claudeRow(await ask(me, "agents.look", { fresh: true }))).toMatchObject({
      state: "not-signed-in",
      canSignIn: true,
    });
    const phone = await engine.device();
    expect(claudeRow(await ask(phone.peer, "agents.look", { fresh: true }))).toMatchObject({
      state: "not-signed-in",
      canSignIn: false,
    });
  });
});

describe("Claude Code's sign-in from another computer", () => {
  it("starts from unknown, as from signed out, when its look says nothing of the sign-in", async () => {
    const engine = await awayEngine();
    claudeScript(engine.folder, [
      "Opening the sign-in page…",
      ADDRESS,
      "Paste code here if prompted >",
    ]);
    // Its own look, with its answer on the sign-in left out.
    const look = engine.claude.adapter.look.bind(engine.claude.adapter);
    Object.assign(engine.claude.adapter, {
      look: async (input: Parameters<typeof look>[0]) => {
        const { signedIn: _, ...rest } = (await look(input)) as { signedIn?: boolean };
        return rest as Awaited<ReturnType<typeof look>>;
      },
    });
    await engine.work.lookAll();
    expect(engine.entry("claude")).toMatchObject({ state: "unknown", canSignIn: true });
    const phone = await engine.device();
    expect(await ask(phone.peer, "agent.sign-in.away", { agent: "claude" })).toEqual({
      value: {
        result: "started",
        id: expect.any(String),
        way: "paste",
        url: ADDRESS,
        expiresAt: AWAY_SIGN_IN_LIMIT_MS,
      },
    });
  });

  it("hands its address to the device that asked, takes its code once, and ends signed in", async () => {
    const engine = await awayEngine();
    const script = claudeScript(engine.folder, [
      "Opening the sign-in page…",
      "https://evil.example/oauth",
      ADDRESS,
      "Paste code here if prompted >",
    ]);
    const phone = await engine.device();
    const other = await engine.device();
    const answer = await ask(phone.peer, "agent.sign-in.away", { agent: "claude" });
    expect(answer).toEqual({
      value: {
        result: "started",
        id: expect.any(String),
        way: "paste",
        url: ADDRESS,
        expiresAt: AWAY_SIGN_IN_LIMIT_MS,
      },
    });
    expect(script.read("args")).toBe("auth login --claudeai");
    expect(script.read("browser")).toBe("/usr/bin/true");
    expect(engine.entry("claude")).toMatchObject({ signingIn: true, lastSignIn: null });
    // A second start, whoever asks, is refused while it runs.
    expect(await ask(other.peer, "agent.sign-in.away", { agent: "claude" })).toEqual({
      value: { result: "failed", reason: "signing-in" },
    });
    // A code with a space or a line break; another device's; the owner's, who did not start it.
    for (const code of ["two words", "a\nb", "", "x".repeat(4_097), "tab\there"])
      expect(await ask(phone.peer, "agent.sign-in.code", { agent: "claude", code })).toEqual(
        NOT_A_CODE,
      );
    expect(await ask(other.peer, "agent.sign-in.code", { agent: "claude", code: PASTED })).toEqual(
      NO_CODE_WAITED,
    );
    expect(await ask(engine.me, "agent.sign-in.code", { agent: "claude", code: PASTED })).toEqual(
      NO_CODE_WAITED,
    );
    expect(await ask(other.peer, "agent.sign-in.away.stop", { agent: "claude" })).toEqual(
      NOT_YOURS,
    );
    // The phone's connection drops on the sign-in page; it comes back and sends the code.
    phone.peer.socket.close();
    const back = await phone.hello();
    engine.claude.state.signed = true;
    expect(await ask(back, "agent.sign-in.code", { agent: "claude", code: ` ${PASTED} ` })).toEqual(
      {
        value: { result: "sent" },
      },
    );
    expect(await ask(back, "agent.sign-in.code", { agent: "claude", code: PASTED })).toEqual(
      NO_CODE_WAITED,
    );
    await until(() => expect(script.read("got")).toBe(PASTED));
    await until(() =>
      expect(engine.entry("claude")).toMatchObject({ signingIn: false, lastSignIn: "finished" }),
    );
    expect(engine.entry("claude").state).toBe("ready");
  });

  it("#8994: a sign-in by code never says that it has waited, whose page opens where the person is", async () => {
    const engine = await awayEngine();
    claudeScript(engine.folder, [ADDRESS]);
    const phone = await engine.device();
    expect(await ask(phone.peer, "agent.sign-in.away", { agent: "claude" })).toMatchObject({
      value: { result: "started", way: "paste" },
    });
    engine.clock.advance(SIGN_IN_SLOW_MS);
    expect(engine.entry("claude")).toMatchObject({ signingIn: true });
    expect(engine.entry("claude")).not.toHaveProperty("signInSlow");
  });

  it("carries each subscription's own sign-in and plan once read; a named one never takes its default's", async () => {
    const engine = await awayEngine();
    claudeScript(engine.folder, []);
    placeCodex(engine.folder);
    engine.claude.state.signed = true;
    engine.codex.state.signed = true;
    const rows = () => {
      const frames = engine.me.texts
        .map((text) => JSON.parse(text) as Frame)
        .filter((frame) => frame.t === "shell");
      return (frames.at(-1)?.subscriptions ?? []) as ShellSubscription[];
    };
    const row = (subscription: string) => rows().find((each) => each.id === subscription);
    await ask(engine.me, "agents.look");
    // A default's is its agent's, the plan with it, as the agent's row has them.
    await until(() => expect(row("codex")).toMatchObject({ state: "ready", signingIn: false }));
    expect(row("codex")?.plan).toBe(engine.entry("codex").plan);
    expect(row("codex")?.plan).toBeDefined();
    expect(row("claude")).toMatchObject({ state: "ready", lastSignIn: null });

    const { receipt } = engine.record.commit({
      id: "add-work",
      kind: "subscription.add",
      payload: { agent: "claude", name: "Work" },
      at: 1,
    });
    const id = String(receipt.made[0]);
    // Its default signed in, a named one not looked at is not known: no state or plan is lent.
    await until(() => expect(row(id)).toMatchObject({ state: "unchecked", lastSignIn: null }));
    expect(row(id)?.plan).toBeUndefined();
    // Looked at on its own folder, where no one has signed in.
    await ask(engine.me, "agents.look", { subscription: id });
    await until(() => expect(row(id)?.state).toBe("not-signed-in"));
    expect(row("claude")?.state).toBe("ready");
  });

  it("lands a named subscription's sign-in in its own folder, and the shell says so on its row alone", async () => {
    const engine = await awayEngine();
    const script = claudeScript(engine.folder, [ADDRESS, "Paste code here if prompted >"]);
    // Added with no folder named: the engine makes it its own, in the engine's home.
    const { receipt } = engine.record.commit({
      id: "add-work",
      kind: "subscription.add",
      payload: { agent: "claude", name: "Work" },
      at: 1,
    });
    const id = String(receipt.made[0]);
    const home = String(engine.record.shell().subscriptions.find((each) => each.id === id)?.home);
    expect(home.startsWith(engine.cwd)).toBe(true);
    const rows = () => {
      const frames = engine.me.texts
        .map((text) => JSON.parse(text) as Frame)
        .filter((frame) => frame.t === "shell");
      return (frames.at(-1)?.subscriptions ?? []) as ShellSubscription[];
    };
    const row = (subscription: string) => rows().find((each) => each.id === subscription);
    // Never looked at: not known, and never the default's.
    await until(() => expect(row(id)).toMatchObject({ state: "unchecked", signingIn: false }));

    const phone = await engine.device();
    expect(await ask(phone.peer, "agent.sign-in.away", { subscription: id })).toMatchObject({
      value: { result: "started", way: "paste", url: ADDRESS },
    });
    await until(() => expect(row(id)).toMatchObject({ signingIn: true, lastSignIn: null }));
    expect(row("claude")).toMatchObject({ signingIn: false });

    engine.claude.state.signedHomes.add(home);
    expect(await ask(phone.peer, "agent.sign-in.code", { subscription: id, code: PASTED })).toEqual(
      {
        value: { result: "sent" },
      },
    );
    await until(() => expect(script.read("got")).toBe(PASTED));
    // Its program was given that subscription's own folder.
    expect(script.read("home")).toBe(home);
    await until(() =>
      expect(row(id)).toMatchObject({ state: "ready", signingIn: false, lastSignIn: "finished" }),
    );
    // The default's row is its own: no sign-in of it was started, and it is not signed in.
    expect(row("claude")).toMatchObject({ signingIn: false, lastSignIn: null });
    expect(row("claude")?.state).not.toBe("ready");
    expect(engine.entry("claude")).toMatchObject({ signingIn: false, lastSignIn: null });
  });

  it("ends code-refused when its program ends after a code without signing in", async () => {
    const engine = await awayEngine();
    claudeScript(engine.folder, [ADDRESS], { status: 1 });
    const phone = await engine.device();
    await ask(phone.peer, "agent.sign-in.away", { agent: "claude" });
    expect(await ask(phone.peer, "agent.sign-in.code", { agent: "claude", code: PASTED })).toEqual({
      value: { result: "sent" },
    });
    await until(() => expect(engine.entry("claude").lastSignIn).toBe("code-refused"));
  });

  it("ends failed when its program ends before a code", async () => {
    const engine = await awayEngine();
    claudeScript(engine.folder, [ADDRESS], { quit: true });
    const phone = await engine.device();
    expect(await ask(phone.peer, "agent.sign-in.away", { agent: "claude" })).toMatchObject({
      value: { result: "started" },
    });
    await until(() => expect(engine.entry("claude").lastSignIn).toBe("failed"));
    expect(await ask(phone.peer, "agent.sign-in.code", { agent: "claude", code: PASTED })).toEqual(
      NO_CODE_WAITED,
    );
  });

  it("gives each sign-in its own mark, the one its end carries on the row", async () => {
    const engine = await awayEngine();
    claudeScript(engine.folder, [ADDRESS], { quit: true });
    const phone = await engine.device();
    const first = (await ask(phone.peer, "agent.sign-in.away", { agent: "claude" })) as {
      value: { id: string };
    };
    await until(() => expect(engine.entry("claude").lastSignIn).toBe("failed"));
    expect(engine.entry("claude").lastSignInId).toBe(first.value.id);
    claudeScript(engine.folder, [ADDRESS], { quit: true });
    const second = (await ask(phone.peer, "agent.sign-in.away", { agent: "claude" })) as {
      value: { id: string };
    };
    expect(second.value.id).not.toBe(first.value.id);
    await until(() => expect(engine.entry("claude").lastSignInId).toBe(second.value.id));
    expect(engine.entry("claude").lastSignIn).toBe("failed");
  });

  it("takes no code once its program has ended, and ends failed", async () => {
    const engine = await awayEngine();
    claudeScript(engine.folder, [ADDRESS], { quit: true });
    const phone = await engine.device();
    expect(await ask(phone.peer, "agent.sign-in.away", { agent: "claude" })).toMatchObject({
      value: { result: "started" },
    });
    // The look after its end is held, so the sign-in is still listed when the code comes.
    let release = (): void => {};
    engine.claude.state.hold = new Promise<void>((resolve) => (release = resolve));
    await engine.awayChildren[0]!.exited;
    await settle();
    expect(await ask(phone.peer, "agent.sign-in.code", { agent: "claude", code: PASTED })).toEqual(
      NO_CODE_WAITED,
    );
    release();
    await until(() => expect(engine.entry("claude").lastSignIn).toBe("failed"));
  });

  it("is ended when no address comes in time, or the address is on another host", async () => {
    const engine = await awayEngine();
    const elsewhere = "https://claude.ai.evil.example/oauth";
    claudeScript(engine.folder, ["Opening…", elsewhere]);
    const phone = await engine.device();
    const answer = ask(phone.peer, "agent.sign-in.away", { agent: "claude" });
    // The address on another host is read, and not taken, before the time is up.
    await until(() =>
      expect(engine.offered).toEqual([
        { line: "Opening…", taken: undefined },
        { line: elsewhere, taken: undefined },
      ]),
    );
    engine.clock.advance(SIGN_IN_ADDRESS_WAIT_MS);
    expect(await answer).toEqual({ value: { result: "failed", reason: "no-address" } });
    expect(await engine.awayChildren[0]!.exited).toMatchObject({ signal: "SIGTERM" });
    expect(engine.entry("claude")).toMatchObject({ signingIn: false, lastSignIn: "failed" });
  });

  it("is ended by its limit, expired, and by its starter's or the owner's stop", async () => {
    const engine = await awayEngine();
    claudeScript(engine.folder, [ADDRESS]);
    const phone = await engine.device();
    await ask(phone.peer, "agent.sign-in.away", { agent: "claude" });
    engine.clock.advance(AWAY_SIGN_IN_LIMIT_MS);
    expect(await engine.awayChildren[0]!.exited).toMatchObject({ signal: "SIGTERM" });
    await until(() => expect(engine.entry("claude").lastSignIn).toBe("expired"));

    await ask(phone.peer, "agent.sign-in.away", { agent: "claude" });
    expect(await ask(phone.peer, "agent.sign-in.away.stop", { agent: "claude" })).toEqual({
      value: { result: "stopped" },
    });
    expect(await engine.awayChildren[1]!.exited).toMatchObject({ signal: "SIGTERM" });
    expect(engine.entry("claude").lastSignIn).toBe("not-finished");

    await ask(phone.peer, "agent.sign-in.away", { agent: "claude" });
    expect(await ask(engine.me, "agent.sign-in.away.stop", { agent: "claude" })).toEqual({
      value: { result: "stopped" },
    });
    expect(await engine.awayChildren[2]!.exited).toMatchObject({ signal: "SIGTERM" });
    expect(await ask(phone.peer, "agent.sign-in.away.stop", { agent: "claude" })).toEqual({
      value: { result: "none" },
    });
  });
});

describe("Codex's sign-in from another computer", () => {
  it("hands the device way's page and short code over, ignores another login, and ends signed in", async () => {
    const engine = await awayEngine();
    placeCodex(engine.folder);
    const phone = await engine.device();
    expect(await ask(phone.peer, "agent.sign-in.away", { agent: "codex" })).toEqual({
      value: {
        result: "started",
        id: expect.any(String),
        way: "device",
        url: DEVICE_PAGE,
        code: SHORT_CODE,
        expiresAt: AWAY_SIGN_IN_LIMIT_MS,
      },
    });
    expect(engine.entry("codex")).toMatchObject({ signingIn: true });
    // Nothing is pasted back on this way.
    expect(await ask(phone.peer, "agent.sign-in.code", { agent: "codex", code: PASTED })).toEqual(
      NO_CODE_WAITED,
    );
    engine.codex.complete({ loginId: "login-other", success: false, error: "x" });
    await settle();
    expect(engine.entry("codex")).toMatchObject({ signingIn: true, lastSignIn: null });
    engine.codex.state.signed = true;
    engine.codex.complete({ loginId: "login-1", success: true, error: null });
    await until(() =>
      expect(engine.entry("codex")).toMatchObject({ signingIn: false, lastSignIn: "finished" }),
    );
    // It completed: nothing is cancelled, and its app-server is ended.
    expect(engine.codex.state.cancels).toEqual([]);
    expect(engine.codex.state.deviceStops).toBe(1);
  });

  it("sends the cancel for its login on the stop, at the limit and when the engine closes", async () => {
    const engine = await awayEngine();
    placeCodex(engine.folder);
    const phone = await engine.device();
    await ask(phone.peer, "agent.sign-in.away", { agent: "codex" });
    await ask(phone.peer, "agent.sign-in.away.stop", { agent: "codex" });
    await until(() => expect(engine.codex.state.cancels).toEqual([{ loginId: "login-1" }]));
    await until(() => expect(engine.codex.state.deviceStops).toBe(1));
    expect(engine.entry("codex").lastSignIn).toBe("not-finished");

    await ask(phone.peer, "agent.sign-in.away", { agent: "codex" });
    engine.clock.advance(AWAY_SIGN_IN_LIMIT_MS);
    await until(() => expect(engine.codex.state.cancels).toHaveLength(2));
    await until(() => expect(engine.entry("codex").lastSignIn).toBe("expired"));

    await ask(phone.peer, "agent.sign-in.away", { agent: "codex" });
    await engine.work.close();
    expect(engine.codex.state.cancels).toHaveLength(3);
    expect(engine.codex.state.deviceStops).toBe(3);
  });

  it("ends its app-server at once on a stop or a close while the start is still unanswered", async () => {
    const engine = await awayEngine();
    placeCodex(engine.folder);
    const phone = await engine.device();
    engine.codex.state.holdStart = true;
    const first = ask(phone.peer, "agent.sign-in.away", { agent: "codex" });
    await until(() => expect(engine.codex.devices).toHaveLength(1));
    // Stopped by the owner: the phone's own connection is still waiting for its answer.
    expect(await ask(engine.me, "agent.sign-in.away.stop", { agent: "codex" })).toEqual({
      value: { result: "stopped" },
    });
    expect(await first).toEqual({ value: { result: "failed", reason: "could-not-start" } });
    expect(engine.codex.state.deviceStops).toBe(1);
    expect(engine.entry("codex")).toMatchObject({ signingIn: false, lastSignIn: null });

    void ask(phone.peer, "agent.sign-in.away", { agent: "codex" }).catch(() => {});
    await until(() => expect(engine.codex.devices).toHaveLength(2));
    await engine.work.close();
    expect(engine.codex.state.deviceStops).toBe(2);
    // Nothing was started on its side, so there is nothing to cancel.
    expect(engine.codex.state.cancels).toEqual([]);
  });

  it("answers device-off when the device way is not on, and ends expired or failed as Codex says", async () => {
    const engine = await awayEngine();
    placeCodex(engine.folder);
    const phone = await engine.device();
    engine.codex.state.startError = "device code login is not enabled for this workspace";
    expect(await ask(phone.peer, "agent.sign-in.away", { agent: "codex" })).toEqual({
      value: { result: "failed", reason: "device-off" },
    });
    expect(engine.codex.state.deviceStops).toBe(1);
    engine.codex.state.startError = undefined;

    await ask(phone.peer, "agent.sign-in.away", { agent: "codex" });
    engine.codex.complete({ loginId: "login-1", success: false, error: "device code expired" });
    await until(() => expect(engine.entry("codex").lastSignIn).toBe("expired"));

    await ask(phone.peer, "agent.sign-in.away", { agent: "codex" });
    engine.codex.devices.at(-1)!.exit();
    await until(() => expect(engine.entry("codex").lastSignIn).toBe("failed"));
  });
});

describe("who may sign an agent in from another computer", () => {
  it("a device with manage; never today's sign-in, which stays the owner's", async () => {
    const engine = await awayEngine();
    claudeScript(engine.folder, [ADDRESS]);
    const phone = await engine.device();
    for (const kind of ["agent.sign-in", "agent.sign-in.stop"])
      expect(await ask(phone.peer, kind, { agent: "claude" })).toEqual({ refused: "not allowed" });
    // Today's call never starts an away one.
    expect(await ask(engine.me, "agent.sign-in", { agent: "claude", away: true })).toEqual({
      refused: "A sign-in from another computer is agent.sign-in.away.",
    });
    expect(engine.awayChildren).toHaveLength(0);
    // The owner may start one too, and stop any with today's stop.
    expect(await ask(engine.me, "agent.sign-in.away", { agent: "claude" })).toMatchObject({
      value: { result: "started", way: "paste" },
    });
    expect(await ask(engine.me, "agent.sign-in.stop", { agent: "claude" })).toEqual({
      value: { result: "stopped" },
    });
  });

  it("refuses a caller without manage", async () => {
    const answered: string[] = [];
    const kinds = ["agent.sign-in.away", "agent.sign-in.code", "agent.sign-in.away.stop"];
    const callers = Object.fromEntries(
      kinds.map((kind) => [
        kind,
        async () => {
          answered.push(kind);
          return { value: null };
        },
      ]),
    );
    const server = await serve(testRecord(), { clock: manualClock(), callers });
    const operator = await connect(server.port);
    operator.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: OPERATOR });
    expect(await operator.next()).toMatchObject({ t: "welcome", scopes: ["read", "operate"] });
    for (const kind of kinds)
      expect(await ask(operator, kind, { agent: "claude", code: PASTED })).toEqual({
        refused: "not allowed",
      });
    expect(answered).toEqual([]);
  });
});

/** Starts `agent`'s sign-in on this computer from the owner's app, and gives its answer. */
const startHere = async (engine: Awaited<ReturnType<typeof awayEngine>>, agent: string) =>
  ((await ask(engine.me, "agent.sign-in", { agent })) as { value: Frame }).value;

describe("a sign-in on this computer, with the link its program prints", () => {
  it("#8994: answers with Claude Code's link, whose page can show a code; that code, sent once by the owner's app, signs in", async () => {
    const engine = await awayEngine({ here: true });
    const { read } = claudeScript(engine.folder, ["Opening browser to sign in…", LINK, "Paste >"]);
    const phone = await engine.device();
    const start = await startHere(engine, "claude");
    expect(start).toEqual({
      ...{ result: "started", id: expect.any(String), link: LINK, takesCode: true },
    });
    // Its page opens as before: nothing stands in for the browser.
    expect(read("args")).toBe("auth login");
    expect(read("browser")).toBe("");
    const code = { agent: "claude", code: PASTED, attempt: start.id };
    expect(await ask(phone.peer, "agent.sign-in.code", code)).toEqual(NO_CODE_WAITED);
    expect(await ask(engine.me, "agent.sign-in.code", { ...code, code: "two words" })).toEqual(
      NOT_A_CODE,
    );
    engine.claude.state.signed = true;
    expect(await ask(engine.me, "agent.sign-in.code", code)).toEqual({ value: { result: "sent" } });
    expect(await ask(engine.me, "agent.sign-in.code", code)).toEqual(NO_CODE_WAITED);
    await until(() => expect(engine.entry("claude").lastSignIn).toBe("finished"));
    expect(read("got")).toBe(PASTED);
  });

  it("#8994: a late code for a sign-in that is over never reaches the one another window started since, which still takes its own", async () => {
    const engine = await awayEngine({ here: true });
    const { read } = claudeScript(engine.folder, [LINK]);
    const other = await owner(engine.server.port);
    const first = await startHere(engine, "claude");
    expect(await ask(other, "agent.sign-in.stop", { agent: "claude" })).toEqual({
      value: { result: "stopped" },
    });
    await until(() => expect(engine.entry("claude").signingIn).toBe(false));
    const next = LINK.replace("claude.com", "claude.ai");
    claudeScript(engine.folder, [next]);
    const { value } = (await ask(other, "agent.sign-in", { agent: "claude" })) as { value: Frame };
    expect(value).toMatchObject({ result: "started", link: next });
    const send = (from: typeof other, code: string, attempt?: unknown) =>
      ask(from, "agent.sign-in.code", { agent: "claude", code, ...(attempt ? { attempt } : {}) });
    // The first window's page, whose sign-in the other one stopped; and one that names none.
    for (const late of [first.id, randomUUID(), "x", undefined])
      expect(await send(engine.me, "made-up-late", late)).toEqual(NO_CODE_WAITED);
    engine.claude.state.signed = true;
    expect(await send(other, PASTED, value.id)).toEqual({ value: { result: "sent" } });
    await until(() => expect(engine.entry("claude").lastSignIn).toBe("finished"));
    expect(read("got")).toBe(PASTED);
  });

  it("#8994: a late code for a sign-in here never reaches one from another computer that its owner started since", async () => {
    const engine = await awayEngine({ here: true });
    const { read } = claudeScript(engine.folder, [LINK]);
    const id = (await startHere(engine, "claude")).id as string;
    await ask(engine.me, "agent.sign-in.stop", { agent: "claude" });
    await until(() => expect(engine.entry("claude").signingIn).toBe(false));
    expect(await ask(engine.me, "agent.sign-in.away", { agent: "claude" })).toMatchObject({
      value: { result: "started" },
    });
    const send = (code: string, attempt?: string) =>
      ask(engine.me, "agent.sign-in.code", { agent: "claude", code, ...(attempt && { attempt }) });
    expect(await send("made-up-late", id)).toEqual(NO_CODE_WAITED);
    engine.claude.state.signed = true;
    expect(await send(PASTED)).toEqual({ value: { result: "sent" } });
    await until(() => expect(engine.entry("claude").lastSignIn).toBe("finished"));
    expect(read("got")).toBe(PASTED);
  });

  it("#8994: a code that doesn't sign in ends it as code-refused", async () => {
    const engine = await awayEngine({ here: true });
    claudeScript(engine.folder, [LINK], { status: 1 });
    const { id } = await startHere(engine, "claude");
    await ask(engine.me, "agent.sign-in.code", { agent: "claude", code: PASTED, attempt: id });
    await until(() => expect(engine.entry("claude").lastSignIn).toBe("code-refused"));
  });

  it("#8994: answers with Codex's link, which signs in by itself: no code is taken", async () => {
    const engine = await awayEngine({ here: true });
    codexScript(engine.folder, ["Starting local login server.", "", CODEX_LINK, "", "Or --x"]);
    const start = await startHere(engine, "codex");
    expect(start).toEqual({
      ...{ result: "started", id: expect.any(String), link: CODEX_LINK },
    });
    const code = { agent: "codex", code: PASTED, attempt: start.id };
    expect(await ask(engine.me, "agent.sign-in.code", code)).toEqual(NO_CODE_WAITED);
  });

  it("#8994: a named subscription's own gives its link too, and its row alone says that it waits, to the owner's app only", async () => {
    const engine = await awayEngine({ here: true });
    claudeScript(engine.folder, [LINK]);
    const phone = await engine.device();
    const seen = [engine.me, phone.peer].map((peer) => {
      const from = peer.texts.length;
      const last = () =>
        peer.texts
          .slice(from)
          .map((text) => JSON.parse(text) as Frame)
          .findLast((frame) => frame.t === "shell");
      return { peer, last };
    });
    phone.peer.send({ t: "follow", stream: "shell" });
    const home = realpathSync(tempDir("named-home-"));
    const { receipt } = engine.record.commit({
      ...{ id: "add-work", kind: "subscription.add", at: 1 },
      payload: { agent: "claude", name: "Work", home },
    });
    const id = receipt.made[0] as string;
    const start = await ask(engine.me, "agent.sign-in", { subscription: id });
    expect(start).toMatchObject({ value: { result: "started", link: LINK, takesCode: true } });
    const row = (at: number) =>
      (seen[at]!.last()?.subscriptions as ShellSubscription[] | undefined)?.find(
        (each) => each.id === id,
      );
    await until(() => expect(row(1)).toMatchObject({ signingIn: true }));
    expect(row(0)).not.toHaveProperty("signInSlow");
    engine.clock.advance(SIGN_IN_SLOW_MS);
    await until(() => expect(row(0)).toMatchObject({ signingIn: true, signInSlow: true }));
    expect(engine.entry("claude")).not.toHaveProperty("signInSlow");
    await settle();
    expect(row(1)).toMatchObject({ signingIn: true });
    expect(row(1)).not.toHaveProperty("signInSlow");
  });

  it("#8994: starts all the same without a link: none within its time, another site's, or a program that ended", async () => {
    const engine = await awayEngine({ here: true });
    codexScript(engine.folder, ["https://example.com/oauth/authorize", `See ${CODEX_LINK}`]);
    const start = startHere(engine, "codex");
    let answered = false;
    void start.then(() => (answered = true));
    // The page shows the wait meanwhile.
    await until(() => expect(engine.entry("codex").signingIn).toBe(true));
    engine.clock.advance(SIGN_IN_LINK_WAIT_MS - 1);
    await settle();
    expect(answered).toBe(false);
    engine.clock.advance(1);
    const bare = { result: "started", id: expect.any(String) };
    expect(await start).toEqual(bare);
    expect(engine.entry("codex").signingIn).toBe(true);
    await ask(engine.me, "agent.sign-in.stop", { agent: "codex" });
    codexScript(engine.folder, [], { quit: true });
    expect(await startHere(engine, "codex")).toEqual(bare);
  });

  it("#8994: a Cancel while its link is waited for answers that start at once, with none", async () => {
    const engine = await awayEngine({ here: true });
    codexScript(engine.folder, []);
    const start = startHere(engine, "codex");
    await until(() => expect(engine.entry("codex").signingIn).toBe(true));
    const other = await owner(engine.server.port);
    expect(await ask(other, "agent.sign-in.stop", { agent: "codex" })).toEqual({
      value: { result: "stopped" },
    });
    expect(await start).toEqual({ result: "started", id: expect.any(String) });
  });

  it("#8994: the owner's stop ends a sign-in by code by the mark its start gave, and that one only", async () => {
    const engine = await awayEngine();
    placeCodex(engine.folder);
    const start = await ask(engine.me, "agent.sign-in.away", { agent: "codex" });
    const { id } = start.value as { id: string };
    const stop = (attempt: string) => ask(engine.me, "agent.sign-in.stop", { attempt });
    expect(await stop(randomUUID())).toEqual({ value: { result: "none" } });
    expect(engine.entry("codex")).toMatchObject({ signingIn: true, signingInId: id });
    expect(await stop(id)).toEqual({ value: { result: "stopped" } });
    await until(() =>
      expect(engine.entry("codex")).toMatchObject({
        ...{ signingIn: false, lastSignIn: "not-finished", lastSignInId: id },
      }),
    );
  });

  it("#8994: once its program has ended the row no longer says that it waits, before the look after it is in", async () => {
    const engine = await awayEngine({ here: true });
    claudeScript(engine.folder, [LINK], { status: 1 });
    const { id } = await startHere(engine, "claude");
    engine.clock.advance(SIGN_IN_SLOW_MS);
    expect(engine.entry("claude").signInSlow).toBe(true);
    await settle();
    const held = Promise.withResolvers<void>();
    engine.claude.state.hold = held.promise;
    await ask(engine.me, "agent.sign-in.code", { agent: "claude", code: PASTED, attempt: id });
    await until(() => expect(engine.entry("claude")).not.toHaveProperty("signInSlow"));
    expect(engine.entry("claude").signingIn).toBe(true);
    held.resolve();
    await until(() => expect(engine.entry("claude").signingIn).toBe(false));
  });
});

describe("the address and the codes", () => {
  /** Each away sign-in, from its start to its end, by a paired device. */
  const runs: Record<
    string,
    (engine: Awaited<ReturnType<typeof awayEngine>>, phone: Peer) => Promise<void>
  > = {
    "Claude Code, signed in": async (engine, phone) => {
      claudeScript(engine.folder, ["Opening…", ADDRESS, "Paste code here if prompted >"]);
      await ask(phone, "agent.sign-in.away", { agent: "claude" });
      engine.claude.state.signed = true;
      await ask(phone, "agent.sign-in.code", { agent: "claude", code: PASTED });
      await until(() => expect(engine.entry("claude").lastSignIn).toBe("finished"));
    },
    "Claude Code, its code refused": async (engine, phone) => {
      claudeScript(engine.folder, [ADDRESS], { status: 1 });
      await ask(phone, "agent.sign-in.away", { agent: "claude" });
      await ask(phone, "agent.sign-in.code", { agent: "claude", code: PASTED });
      await ask(phone, "agent.sign-in.code", { agent: "claude", code: PASTED });
      await until(() => expect(engine.entry("claude").lastSignIn).toBe("code-refused"));
    },
    "Claude Code, failed": async (engine, phone) => {
      claudeScript(engine.folder, [ADDRESS], { quit: true });
      await ask(phone, "agent.sign-in.away", { agent: "claude" });
      await until(() => expect(engine.entry("claude").lastSignIn).toBe("failed"));
      await ask(phone, "agent.sign-in.code", { agent: "claude", code: PASTED });
    },
    "Codex, signed in": async (engine, phone) => {
      placeCodex(engine.folder);
      await ask(phone, "agent.sign-in.away", { agent: "codex" });
      await ask(phone, "agent.sign-in.code", { agent: "codex", code: PASTED });
      engine.codex.state.signed = true;
      engine.codex.complete({ loginId: "login-1", success: true });
      await until(() => expect(engine.entry("codex").lastSignIn).toBe("finished"));
    },
    "Codex, failed": async (engine, phone) => {
      placeCodex(engine.folder);
      await ask(phone, "agent.sign-in.away", { agent: "codex" });
      engine.codex.complete({ loginId: "login-1", success: false, error: `no ${SHORT_CODE}` });
      await until(() => expect(engine.entry("codex").lastSignIn).toBe("failed"));
    },
  };

  /** Each sign-in on this computer the same, by the owner's app, while a paired device looks on. */
  const here: typeof runs = {
    "#8994: Claude Code on this computer, signed in": async (engine, phone) => {
      claudeScript(engine.folder, ["Opening…", LINK, "Paste code here if prompted >"]);
      const { id: attempt } = await startHere(engine, "claude");
      await ask(phone, "agent.sign-in.code", { agent: "claude", code: PASTED, attempt });
      engine.claude.state.signed = true;
      await ask(engine.me, "agent.sign-in.code", { agent: "claude", code: PASTED, attempt });
      await until(() => expect(engine.entry("claude").lastSignIn).toBe("finished"));
    },
    "#8994: Claude Code on this computer, its code refused": async (engine) => {
      claudeScript(engine.folder, [LINK], { status: 1 });
      const { id: attempt } = await startHere(engine, "claude");
      await ask(engine.me, "agent.sign-in.code", { agent: "claude", code: PASTED, attempt });
      await ask(engine.me, "agent.sign-in.code", { agent: "claude", code: PASTED, attempt });
      await until(() => expect(engine.entry("claude").lastSignIn).toBe("code-refused"));
    },
    "#8994: Codex on this computer, waited for and cancelled": async (engine) => {
      codexScript(engine.folder, [CODEX_LINK]);
      const { id: attempt } = await startHere(engine, "codex");
      await ask(engine.me, "agent.sign-in.code", { agent: "codex", code: PASTED, attempt });
      engine.clock.advance(SIGN_IN_SLOW_MS);
      await ask(engine.me, "agent.sign-in.stop", { agent: "codex" });
      await until(() => expect(engine.entry("codex").lastSignIn).toBe("not-finished"));
    },
  };

  const all = { ...runs, ...here };
  it.each(Object.keys(all))("are in the one answer and nowhere else: %s", async (name) => {
    const printed: string[] = [];
    onTestFinished(() => void vi.restoreAllMocks());
    for (const method of ["log", "info", "warn", "error", "debug"] as const)
      vi.spyOn(console, method).mockImplementation((...args) => void printed.push(args.join(" ")));
    for (const stream of [process.stdout, process.stderr])
      vi.spyOn(stream, "write").mockImplementation((chunk: unknown) => {
        printed.push(String(chunk));
        return true;
      });
    const own = name in here;
    const engine = await awayEngine({ here: own });
    const phone = await engine.device();
    phone.peer.send({ t: "follow", stream: "shell" });
    // The owner's app in a second window.
    const second = await owner(engine.server.port);
    second.send({ t: "follow", stream: "shell" });
    await all[name]!(engine, phone.peer);
    await settle();
    const secrets = [ADDRESS, DEVICE_PAGE, SHORT_CODE, PASTED, LINK, CODEX_LINK];
    const codex = name.includes("Codex");
    const handed = own
      ? [codex ? CODEX_LINK : LINK]
      : codex
        ? [DEVICE_PAGE, SHORT_CODE]
        : [ADDRESS];
    const asker = own ? engine.me : phone.peer;
    // The app that asked got the address (and the short code) in one frame, the answer.
    for (const secret of handed)
      expect(asker.texts.filter((text) => text.includes(secret))).toHaveLength(1);
    const answer = JSON.parse(asker.texts.find((text) => text.includes(handed[0]!))!) as Frame;
    expect(answer).toMatchObject({ t: "answer", ok: true, value: { result: "started" } });
    const elsewhere = [
      ...asker.texts.filter((text) => text !== JSON.stringify(answer)),
      ...(own ? phone.peer : engine.me).texts,
      ...second.texts,
      JSON.stringify(engine.work.list()),
      JSON.stringify(engine.work.list(true)),
      JSON.stringify(engine.record.shell()),
      String(engine.server.lastError),
      JSON.stringify(engine.server.lastError ?? null),
      ...printed,
    ].join("\n");
    // The others followed the shell throughout and saw the sign-in run.
    for (const peer of [engine.me, second, ...(own ? [phone.peer] : [])])
      expect(peer.texts.some((text) => text.includes('"signingIn":true'))).toBe(true);
    const db = new DatabaseSync(engine.path, { readOnly: true });
    onTestFinished(() => db.close());
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => String(row.name));
    expect(tables).toEqual(expect.arrayContaining(["events", "receipts", "effects", "devices"]));
    const rows = tables.map((table) =>
      JSON.stringify(db.prepare(`SELECT * FROM "${table}"`).all()),
    );
    for (const secret of secrets) {
      expect(elsewhere).not.toContain(secret);
      for (const [index, table] of tables.entries())
        expect(rows[index], table).not.toContain(secret);
    }
  });
});

describe("a named subscription's sign-in is of its own folder", () => {
  /**
   * The agents' work with a stand-in Claude Code whose look answers what `answer` holds, and a
   * named subscription on a folder of its own; the record checks that folder as it does for runs.
   */
  function named(options: { device?: boolean | "held" } = {}) {
    const cwd = realpathSync(tempDir("named-home-"));
    const record = testRecord(recordPath(), {
      deciders: subscriptionDeciders({ engineHome: cwd }),
    });
    const clock = manualClock();
    const state = {
      answer: { found: true, signedIn: false } as Record<string, unknown>,
      looks: 0,
      /** How many times the device way's sign-in was started, and its program stopped. */
      deviceStarts: 0,
      deviceStops: 0,
      /** With `device: "held"`, each start answers when this is called, and says it started. */
      startDevice: () => {},
      /** Resolves once a held device start has begun. */
      deviceBegun: Promise.resolve(),
      /** Each look takes the first of these, when there is one, and answers when it is let go. */
      held: [] as Promise<Record<string, unknown>>[],
    };
    const adapter = {
      kind: "claude",
      look: async () => {
        state.looks += 1;
        return (await state.held.shift()) ?? state.answer;
      },
      signInLaunch: async () => undefined,
      ...(options.device === true && {
        deviceSignIn: async () => {
          state.deviceStarts += 1;
          return { failed: "could-not-start" };
        },
      }),
      ...(options.device === "held" && {
        deviceSignIn: () => {
          state.deviceStarts += 1;
          begun();
          return new Promise((resolve) => {
            state.startDevice = () => {
              let ended = () => {};
              resolve({
                started: {
                  url: "https://example.invalid/device",
                  code: "MADE-UP",
                  ended: new Promise((done) => (ended = () => done("stopped"))),
                  stop: async () => {
                    state.deviceStops += 1;
                    ended();
                  },
                },
              });
            };
          });
        },
      }),
    } as unknown as AgentAdapter;
    let begun = () => {};
    state.deviceBegun = new Promise<void>((resolve) => (begun = resolve));
    const work = createAgentWork({
      record,
      agents: new Map([["claude", adapter]]),
      env: {},
      cwd,
      clock,
      setUp: { home: cwd, platform: "darwin" } as never,
    });
    /** The next look waits until `answer` is called with what it says. */
    const hold = () => {
      let answer: (said: Record<string, unknown>) => void = () => {};
      state.held.push(new Promise((resolve) => (answer = resolve)));
      return answer;
    };
    onTestFinished(() => work.close());
    const home = join(realpathSync(tempDir("named-folder-")), "work");
    mkdirSync(home);
    const add = record.commit({
      id: "add-work",
      kind: "subscription.add",
      payload: { agent: "claude", name: "Work", home },
      at: 1,
    });
    const id = String(add.receipt.made[0]);
    const row = () => record.shell(clock.now()).subscriptions.find((each) => each.id === id)!;
    const signIn = () => work.signInOf(row());
    const look = () =>
      work.callers["agents.look"]!({ subscription: id }, new AbortController().signal);
    let told = 0;
    work.subscribe(() => (told += 1));
    /** Its folder replaced at the same path by a fresh, empty one, which is then confirmed. */
    const replace = async () => {
      renameSync(home, `${home}-old-${clock.now()}`);
      mkdirSync(home);
      clock.jump(1);
      expect(await look()).toMatchObject({ refused: expect.stringMatching(/moved or changed/) });
      record.commit({
        id: `confirm-${clock.now()}`,
        kind: "subscription.home.confirm",
        payload: { subscriptionId: id },
        at: clock.now(),
      });
    };
    const models = () =>
      record.view((view) => view.subscriptionState(id)?.models ?? null) as string | null;
    const signInAway = () =>
      work.callers["agent.sign-in.away"]!({ subscription: id }, new AbortController().signal);
    return {
      record,
      clock,
      state,
      home,
      id,
      row,
      signIn,
      look,
      hold,
      replace,
      models,
      signInAway,
      told: () => told,
    };
  }

  const readyOn = (model: string) => ({
    found: true,
    signedIn: true,
    plan: "max",
    models: [{ id: model, name: model }],
  });
  /** Found, with a model list, and nothing said of its sign-in: a list is kept for it. */
  const unknownOn = (model: string) => ({ found: true, models: [{ id: model, name: model }] });
  const listed = (kept: string | null) =>
    kept === null ? null : (JSON.parse(kept) as { id: string }[]).map((model) => model.id);

  for (const order of [
    "the old folder's look answers first",
    "the new folder's look answers first",
  ]) {
    it(`a look of the folder replaced while it ran says nothing of the new one: ${order}`, async () => {
      const e = named();
      const answerA = e.hold();
      const onA = e.look();
      await e.replace();
      expect(e.signIn()).toMatchObject({ state: "unchecked" });
      const answerB = e.hold();
      const onB = e.look();
      // A sign-in asked for now is of the new folder: it shares the new folder's look.
      const away = e.signInAway();
      const first = order.startsWith("the old") ? answerA : answerB;
      const second = first === answerA ? answerB : answerA;
      first(first === answerA ? readyOn("model-a") : unknownOn("model-b"));
      await new Promise((resolve) => setTimeout(resolve, 0));
      second(second === answerA ? readyOn("model-a") : unknownOn("model-b"));
      // The old folder's caller learns nothing of either folder; the new one's gets its own.
      expect(await onA).toMatchObject({ value: { state: "unchecked" } });
      expect(await onB).toMatchObject({ value: { state: "unknown" } });
      // Never "already" from the old folder: the new one is looked at, and says nothing either way.
      expect(await away).toEqual({ value: { result: "failed", reason: "not-found" } });
      expect(listed(e.models())).toEqual(["model-b"]);
      expect(e.signIn()).toMatchObject({ state: "unknown" });
      expect(e.signIn()?.plan).toBeUndefined();
      // The old folder's look and one of the new folder's ran: its call and the sign-in shared it.
      expect(e.state.looks).toBe(2);
    });
  }

  it("a replaced folder's models are not offered again: not after the confirmation, a restart or a failed look", async () => {
    const cwd = realpathSync(tempDir("named-home-"));
    const path = recordPath();
    const home = join(realpathSync(tempDir("named-folder-")), "work");
    mkdirSync(home);
    let failing = false;
    const adapter = {
      kind: "claude",
      look: async () => {
        if (failing) throw new Error("could not look");
        return {
          found: true,
          signedIn: true,
          plan: "max",
          models: [{ id: "alpha-model", name: "Alpha" }],
        };
      },
    } as unknown as AgentAdapter;
    const clock = manualClock();
    const open = () => {
      const record = testRecord(path, { deciders: subscriptionDeciders({ engineHome: cwd }) });
      const work = createAgentWork({
        record,
        agents: new Map([["claude", adapter]]),
        env: {},
        cwd,
        clock,
      });
      onTestFinished(() => work.close());
      return { record, work };
    };
    let { record, work } = open();
    const id = String(
      record.commit({
        id: "add-work",
        kind: "subscription.add",
        payload: { agent: "claude", name: "Work", home },
        at: 1,
      }).receipt.made[0],
    );
    // A bot on it that chose the model the old folder offered.
    const raw = new DatabaseSync(path);
    raw
      .prepare(
        `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription,
           model, model_subscription)
         VALUES ('ada', 'Ada', 'null', 'claude', 'full', 0, 'ready', ?, 'alpha-model', ?)`,
      )
      .run(id, id);
    raw.close();
    const look = () =>
      work.callers["agents.look"]!({ subscription: id }, new AbortController().signal);
    const offered = (what: unknown) => JSON.stringify(what ?? null).includes("alpha-model");
    const row = () => record.shell(clock.now()).subscriptions.find((each) => each.id === id)!;
    const stored = () => record.view((view) => view.subscriptionState(id)?.models ?? null);
    expect(offered(await look())).toBe(true);
    expect(offered(stored())).toBe(true);

    renameSync(home, `${home}-prior`);
    mkdirSync(home);
    failing = true;
    clock.jump(1);
    expect(await look()).toMatchObject({ refused: expect.stringMatching(/moved or changed/) });
    expect([offered(row()), offered(stored())]).toEqual([false, false]);
    record.commit({
      id: "confirm-work",
      kind: "subscription.home.confirm",
      payload: { subscriptionId: id },
      at: 2,
    });
    expect([offered(row()), offered(stored())]).toEqual([false, false]);
    await work.close();
    record.close();
    ({ record, work } = open());
    expect([offered(row()), offered(stored())]).toEqual([false, false]);
    const failed = await look();
    expect(failed).toMatchObject({ value: { state: "unchecked", checkFailed: "failed" } });
    expect(offered(failed)).toBe(false);
    // The bot's own choice is its own: it stays.
    expect(record.shell(clock.now()).bots.find((bot) => bot.id === "ada")?.model).toBe(
      "alpha-model",
    );
  });

  for (const order of [
    "the old folder's look answers first",
    "the new folder's look answers first",
  ]) {
    it(`every caller that joined a look of the folder replaced gets the same checked answer, and nothing starts: ${order}`, async () => {
      for (const signedIn of [true, false]) {
        const e = named({ device: true });
        const answerA = e.hold();
        // Two looks and a sign-in from another computer, all waiting on the old folder's one look.
        const a1 = e.look();
        const a2 = e.look();
        const away = e.signInAway();
        await e.replace();
        const answerB = e.hold();
        const b1 = e.look();
        const b2 = e.look();
        const sayA = () =>
          answerA({ ...(signedIn ? readyOn("model-a") : unknownOn("model-a")), signedIn });
        const sayB = () => answerB(unknownOn("model-b"));
        if (order.startsWith("the old")) {
          sayA();
          await a1;
          sayB();
        } else {
          sayB();
          await b1;
          sayA();
        }
        for (const caller of [a1, a2]) {
          const answer = (await caller) as { value: { state: string; plan?: string } };
          expect(answer.value.state, `${order}, A ${signedIn ? "ready" : "signed out"}`).toBe(
            "unchecked",
          );
          expect(answer.value.plan).toBeUndefined();
        }
        expect(await away).toEqual({ value: { result: "failed", reason: "could-not-start" } });
        expect(e.state.deviceStarts).toBe(0);
        // The new folder's two callers shared its one look.
        expect(await b1).toMatchObject({ value: { state: "unknown" } });
        expect(await b2).toMatchObject({ value: { state: "unknown" } });
        expect(e.state.looks).toBe(2);
        expect(listed(e.models())).toEqual(["model-b"]);
        expect(e.signIn()).toMatchObject({ state: "unknown" });
      }
    });
  }

  it("a sign-in whose look's folder is replaced before it answers starts nothing, and the change is recorded", async () => {
    const e = named({ device: true });
    const answer = e.hold();
    const away = e.signInAway();
    // Nothing else reads the subscription: only the sign-in's own check can find the change.
    renameSync(e.home, `${e.home}-prior`);
    mkdirSync(e.home);
    answer({ found: true, signedIn: false });
    expect(await away).toEqual({ value: { result: "failed", reason: "could-not-start" } });
    expect(e.state.deviceStarts).toBe(0);
    expect(e.row().homeChanged).toBe(true);
    expect(e.signIn()).toMatchObject({ signingIn: false, lastSignIn: null });
  });

  for (const confirmed of [false, true]) {
    it(`a device sign-in begun on a folder replaced before it answers is stopped, its place given back${confirmed ? ", the new folder confirmed" : ""}`, async () => {
      const e = named({ device: "held" });
      e.state.answer = { found: true, signedIn: false };
      const away = e.signInAway();
      await e.state.deviceBegun;
      renameSync(e.home, `${e.home}-prior`);
      mkdirSync(e.home);
      if (confirmed) {
        expect(await e.look()).toMatchObject({
          refused: expect.stringMatching(/moved or changed/),
        });
        e.record.commit({
          id: "confirm-during",
          kind: "subscription.home.confirm",
          payload: { subscriptionId: e.id },
          at: 2,
        });
      }
      e.state.startDevice();
      expect(await away).toEqual({ value: { result: "failed", reason: "could-not-start" } });
      expect([e.state.deviceStarts, e.state.deviceStops]).toEqual([1, 1]);
      expect(e.signIn()).toMatchObject({ signingIn: false, lastSignIn: null });
    });
  }

  it("a device sign-in on a folder that did not change starts as before", async () => {
    const e = named({ device: "held" });
    e.state.answer = { found: true, signedIn: false };
    const away = e.signInAway();
    await e.state.deviceBegun;
    e.state.startDevice();
    expect(await away).toMatchObject({ value: { result: "started", way: "device" } });
    expect(e.state.deviceStops).toBe(0);
    expect(e.signIn()).toMatchObject({ signingIn: true });
  });

  it("callers of a replaced folder's look get nothing of either folder when the new one answered first", async () => {
    const e = named();
    const answerA = e.hold();
    const a1 = e.look();
    const a2 = e.look();
    await e.replace();
    const answerB = e.hold();
    const b = e.look();
    answerB(unknownOn("model-b"));
    expect(await b).toMatchObject({ value: { state: "unknown" } });
    answerA(readyOn("model-a"));
    for (const caller of [a1, a2]) {
      expect(await caller).toEqual({
        value: {
          subscription: e.id,
          agent: "claude",
          state: "unchecked",
          checkFailed: "could-not-look",
          models: [],
          modelsListed: false,
          modelsAt: null,
          signingIn: false,
          lastSignIn: null,
        },
      });
    }
  });

  it("a folder confirmed in place of another with no look between: its models are not the other's", async () => {
    const e = named();
    e.state.answer = readyOn("model-a");
    await e.look();
    expect(listed(e.models())).toEqual(["model-a"]);
    renameSync(e.home, `${e.home}-prior`);
    mkdirSync(e.home);
    e.record.commit({
      id: "confirm-direct",
      kind: "subscription.home.confirm",
      payload: { subscriptionId: e.id },
      at: 2,
    });
    expect(e.models()).toBeNull();
    expect(e.signIn()).toEqual({
      ...{ state: "unchecked", signingIn: false, signingInId: null, lastSignIn: null },
    });
    e.state.answer = {
      found: true,
      signedIn: true,
      plan: "max",
      models: [{ id: "model-b", name: "b" }],
    };
    expect(await e.look()).toMatchObject({ value: { state: "ready", plan: "max" } });
    expect(listed(e.models())).toEqual(["model-b"]);
  });

  it("a folder confirmed in place of another that answers the same is told once", async () => {
    const e = named();
    e.state.answer = { found: true, signedIn: true, plan: "max" };
    await e.look();
    renameSync(e.home, `${e.home}-prior`);
    mkdirSync(e.home);
    e.record.commit({
      id: "confirm-direct",
      kind: "subscription.home.confirm",
      payload: { subscriptionId: e.id },
      at: 2,
    });
    const before = e.told();
    expect(await e.look()).toMatchObject({ value: { state: "ready", plan: "max" } });
    expect(e.told()).toBe(before + 1);
    expect(e.signIn()).toMatchObject({ state: "ready", plan: "max" });
  });

  it("the same folder confirmed again keeps its models and its look, and tells nothing", async () => {
    const e = named();
    e.state.answer = readyOn("model-a");
    await e.look();
    const before = e.told();
    e.record.commit({
      id: "confirm-same",
      kind: "subscription.home.confirm",
      payload: { subscriptionId: e.id },
      at: 2,
    });
    expect(listed(e.models())).toEqual(["model-a"]);
    expect(e.signIn()).toMatchObject({ state: "ready", plan: "max" });
    expect(e.told()).toBe(before);
  });

  it("a second look of the new folder while its first runs shares it", async () => {
    const e = named();
    await e.replace();
    const answer = e.hold();
    const looks = e.state.looks;
    const one = e.look();
    const two = e.look();
    answer(unknownOn("model-b"));
    expect(await one).toMatchObject({ value: { state: "unknown" } });
    expect(await two).toMatchObject({ value: { state: "unknown" } });
    expect(e.state.looks).toBe(looks + 1);
    expect(listed(e.models())).toEqual(["model-b"]);
  });

  it("keeps nothing of a folder replaced at its path: not while it waits to be confirmed, not after, not from the look cache", async () => {
    const e = named();
    e.state.answer = { found: true, signedIn: true, plan: "max" };
    await e.look();
    expect(e.signIn()).toMatchObject({ state: "ready", plan: "max" });

    // A fresh empty folder at the same path.
    renameSync(e.home, `${e.home}-old`);
    mkdirSync(e.home);
    e.clock.jump(1);
    expect(await e.look()).toMatchObject({ refused: expect.stringMatching(/moved or changed/) });
    expect(e.row().homeChanged).toBe(true);
    // Its folder can't be run: nothing of the old one is said, a look refused included.
    expect(e.signIn()).toEqual({
      ...{ state: "unchecked", signingIn: false, signingInId: null, lastSignIn: null },
    });

    // Confirmed as the folder now there: still nothing until a look of it.
    e.record.commit({
      id: "confirm-work",
      kind: "subscription.home.confirm",
      payload: { subscriptionId: e.id },
      at: 2,
    });
    expect(e.row().homeChanged).toBe(false);
    expect(e.signIn()).toEqual({
      ...{ state: "unchecked", signingIn: false, signingInId: null, lastSignIn: null },
    });
    // A look at once, inside the window a look is kept for, asks its program again.
    const looks = e.state.looks;
    e.state.answer = { found: true, signedIn: false };
    expect(await e.look()).toMatchObject({ value: { state: "not-signed-in" } });
    expect(e.state.looks).toBe(looks + 1);
    expect(e.signIn()).toEqual({
      ...{ state: "not-signed-in", signingIn: false, signingInId: null, lastSignIn: null },
      lookedAt: e.clock.now(),
    });
  });

  it("keeps the last finished look of a folder that did not change when a look of it fails", async () => {
    const e = named();
    e.state.answer = { found: true, signedIn: true, plan: "max" };
    await e.look();
    e.clock.jump(LOOK_AGAIN_MS);
    e.state.answer = { couldNotLook: true };
    await e.look();
    expect(e.signIn()).toMatchObject({ state: "ready", plan: "max" });
  });

  it("tells a change when only why it is signed out appears, and when it clears", async () => {
    const e = named();
    await e.look();
    expect(e.signIn()).toEqual({
      ...{ state: "not-signed-in", signingIn: false, signingInId: null, lastSignIn: null },
      lookedAt: e.clock.now(),
    });
    const steps = [
      { found: true, signedIn: false, signedOutBecause: "unreachable" },
      { found: true, signedIn: false },
    ];
    for (const [index, answer] of steps.entries()) {
      e.clock.jump(LOOK_AGAIN_MS);
      e.state.answer = answer;
      const before = e.told();
      await e.look();
      expect(e.told(), `step ${index}`).toBe(before + 1);
      expect(e.signIn()?.signedOutBecause).toBe(answer.signedOutBecause);
    }
  });
});

describe("a sign-in under way belongs to the folder it began on", () => {
  /**
   * A named subscription with stand-in programs only: Claude Code's sign-in, local or from another
   * computer, as a child that records its starts, stops and the code written to it; and Codex's
   * device way, as a start that hands back a child the test ends.
   */
  function underWay(agent: "claude" | "codex") {
    const cwd = realpathSync(tempDir("under-way-"));
    const home = join(realpathSync(tempDir("under-way-folder-")), "work");
    mkdirSync(home);
    writeFileSync(join(cwd, "claude"), "", { mode: 0o700 });
    const record = testRecord(recordPath(), {
      deciders: subscriptionDeciders({ engineHome: cwd }),
    });
    const clock = manualClock();
    const state = { signed: false, starts: 0, stops: 0, writes: [] as string[], looks: 0 };
    /** Each child's own end, in the order they started. */
    const exits: ((how: string) => void)[] = [];
    const child = () => {
      state.starts += 1;
      let exited = (_how: string) => {};
      const ended = new Promise<string>((resolve) => (exited = resolve));
      exits.push(exited);
      return {
        exited: ended,
        end: async () => {
          state.stops += 1;
          exited("stopped");
        },
        address: Promise.resolve("https://example.invalid/sign-in"),
        write: (text: string) => (state.writes.push(text), true),
      };
    };
    /** Set to swap the folder while the launch is being made, before its program would start. */
    const during = { launch: () => {} };
    const adapter = {
      kind: agent,
      look: async () => {
        state.looks += 1;
        return { found: true, signedIn: state.signed };
      },
      signInLaunch: async ({ away }: { away?: boolean }) => {
        during.launch();
        return {
          cwd,
          command: join(cwd, "claude"),
          env: {
            PATH: cwd,
            CLAUDE_CONFIG_DIR: home,
            ...(away ? { BROWSER: SIGN_IN_BROWSER } : {}),
          },
          args: away ? SIGN_INS.claude.away : SIGN_INS.claude.args,
        };
      },
      ...(agent === "codex" && {
        deviceSignIn: async () => {
          const started = child();
          return {
            started: {
              url: "https://example.invalid/device",
              code: "MADE-UP",
              ended: started.exited,
              stop: started.end,
            },
          };
        },
      }),
    } as unknown as AgentAdapter;
    const work = createAgentWork({
      record,
      agents: new Map([[agent, adapter]]),
      env: { PATH: cwd },
      cwd,
      clock,
      setUp: {
        home: cwd,
        platform: "darwin",
        start: child,
        startAway: child,
        canRun: () => true,
      } as never,
    });
    onTestFinished(() => work.close());
    const id = String(
      record.commit({
        id: "add-work",
        kind: "subscription.add",
        payload: { agent, name: "Work", home },
        at: 1,
      }).receipt.made[0],
    );
    const call = (kind: string, payload: Record<string, unknown> = {}) =>
      work.callers[kind]!({ subscription: id, ...payload }, new AbortController().signal);
    const row = () => record.shell(clock.now()).subscriptions.find((each) => each.id === id)!;
    const signIn = () => work.signInOf(row());
    const replace = () => {
      renameSync(home, `${home}-prior-${state.starts}`);
      mkdirSync(home);
    };
    const confirm = () =>
      record.commit({
        id: `confirm-${randomUUID()}`,
        kind: "subscription.home.confirm",
        payload: { subscriptionId: id },
        at: 2,
      });
    /** The latest child ends; `which` names an earlier one by its place. */
    const exit = (how = "finished", which = exits.length - 1) => exits[which]?.(how);
    return { record, clock, state, during, call, row, signIn, replace, confirm, exit, work };
  }
  const turn = () => new Promise((resolve) => setImmediate(resolve));

  it("#5929: a stop for the old subscription folder cannot stop the sign-in on its replacement", async () => {
    const e = underWay("claude");
    const attempt = randomUUID();
    expect(await e.call("agent.sign-in.away", { attempt })).toMatchObject({
      value: { result: "started" },
    });
    e.replace();
    e.confirm();
    expect(await e.call("agent.sign-in.away", { attempt: randomUUID() })).toMatchObject({
      value: { result: "started" },
    });
    const stop = e.work.callers["agent.sign-in.away.stop"]!;
    expect(await stop({ attempt }, new AbortController().signal)).toEqual({
      value: { result: "none" },
    });
    expect(e.state.stops).toBe(1);
    expect(e.signIn()?.signingIn).toBe(true);
  });

  for (const kind of ["agent.sign-in", "agent.sign-in.away"]) {
    it(`${kind} on a folder replaced while its program is checked starts nothing, and the change is recorded`, async () => {
      const e = underWay("claude");
      // Swapped once the launch is made, while its program is still being checked.
      e.during.launch = () => process.nextTick(e.replace);
      expect(await e.call(kind)).toEqual({
        value: { result: "failed", reason: "could-not-start" },
      });
      expect(e.state.starts).toBe(0);
      expect(e.row().homeChanged).toBe(true);
      expect(e.signIn()).toMatchObject({ signingIn: false, lastSignIn: null });
    });

    it(`${kind} on a folder that did not change starts as before`, async () => {
      const e = underWay("claude");
      expect(await e.call(kind)).toMatchObject({ value: { result: "started" } });
      expect(e.state.starts).toBe(1);
      expect(e.signIn()).toMatchObject({ signingIn: true });
    });
  }

  it("a sign-in from another computer under way when its folder is replaced is retired once: no code reaches it, nothing is said of the new folder", async () => {
    const e = underWay("claude");
    expect(await e.call("agent.sign-in.away")).toMatchObject({ value: { result: "started" } });
    e.replace();
    e.confirm();
    expect(e.state.stops).toBe(1);
    expect(e.signIn()).toMatchObject({ signingIn: false, lastSignIn: null });
    expect(await e.call("agent.sign-in.code", { code: "made-up-code" })).toEqual({
      refused: "No sign-in of yours is waiting for a code.",
    });
    expect(e.state.writes).toEqual([]);
    expect(await e.call("agents.look")).toMatchObject({
      value: { signingIn: false, lastSignIn: null },
    });
  });

  it("a code for a sign-in under way on a folder that did not change is written once", async () => {
    const e = underWay("claude");
    await e.call("agent.sign-in.away");
    expect(await e.call("agent.sign-in.code", { code: "made-up-code" })).toEqual({
      value: { result: "sent" },
    });
    expect(e.state.writes).toEqual(["made-up-code\n"]);
  });

  it("how a sign-in on the folder before ended is not said of the one confirmed in its place", async () => {
    const e = underWay("claude");
    await e.call("agent.sign-in.away");
    e.state.signed = true;
    e.exit();
    await vi.waitFor(() => expect(e.signIn()?.lastSignIn).toBe("finished"));
    e.replace();
    e.confirm();
    e.state.signed = false;
    expect(e.signIn()).toMatchObject({ lastSignIn: null });
    expect(await e.call("agents.look")).toMatchObject({ value: { lastSignIn: null } });
  });

  for (const after of ["agent.sign-in.stop", "agent.sign-in.away.stop", "its program ending"]) {
    it(`a device sign-in retired with its folder: after it, ${after} says nothing of the new folder and looks at nothing`, async () => {
      const e = underWay("codex");
      expect(await e.call("agent.sign-in.away")).toMatchObject({ value: { result: "started" } });
      e.replace();
      e.confirm();
      expect(e.state.stops).toBe(1);
      const looks = e.state.looks;
      if (after === "its program ending") e.exit("stopped");
      else expect(await e.call(after)).toEqual({ value: { result: "none" } });
      await turn();
      expect(e.state.looks).toBe(looks);
      expect(e.signIn()).toMatchObject({ signingIn: false, lastSignIn: null });
    });
  }

  it("a device sign-in whose folder is replaced with nothing noticing: when its program ends, it is retired with no look", async () => {
    const e = underWay("codex");
    await e.call("agent.sign-in.away");
    e.replace();
    const looks = e.state.looks;
    e.exit("finished");
    await vi.waitFor(() => expect(e.row().homeChanged).toBe(true));
    await turn();
    expect(e.state.looks).toBe(looks);
    // Retired once: the check that found the change and the end after it stop it one time.
    expect(e.state.stops).toBe(1);
    expect(e.signIn()).toMatchObject({ signingIn: false, lastSignIn: null });
  });

  it("a device sign-in whose folder is replaced with nothing noticing: the next check while it waits retires it once, with no look", async () => {
    const e = underWay("codex");
    await e.call("agent.sign-in.away");
    e.replace();
    const looks = e.state.looks;
    e.clock.advance(SIGN_IN_LOOK_MS);
    await turn();
    expect(e.row().homeChanged).toBe(true);
    expect(e.state.looks).toBe(looks);
    expect(e.state.stops).toBe(1);
    expect(e.signIn()).toMatchObject({ signingIn: false, lastSignIn: null });
  });

  it("a new sign-in on the folder confirmed in place of the one under way starts, and the old one's end can't take its place", async () => {
    const e = underWay("codex");
    await e.call("agent.sign-in.away");
    e.replace();
    e.confirm();
    expect(await e.call("agent.sign-in.away")).toMatchObject({ value: { result: "started" } });
    expect(e.state.starts).toBe(2);
    // The first one's program ends late.
    e.exit("stopped", 0);
    await turn();
    expect(e.signIn()).toMatchObject({ signingIn: true });
  });

  it("on a folder that did not change, Stop ends the sign-in and a second start is refused", async () => {
    const e = underWay("codex");
    await e.call("agent.sign-in.away");
    expect(await e.call("agent.sign-in.away")).toEqual({
      value: { result: "failed", reason: "signing-in" },
    });
    expect(await e.call("agent.sign-in.away.stop")).toEqual({ value: { result: "stopped" } });
    expect(e.signIn()).toMatchObject({ signingIn: false, lastSignIn: "not-finished" });
  });
});
