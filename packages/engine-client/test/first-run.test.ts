// The first-run page over an engine in this process: two scripted agents whose looks the test
// answers, a stand-in for the installer's fetch and start, and sign-ins whose programs are files
// in a temporary folder that nothing runs. No installer or agent program is ever started. On a
// paired connection, Claude Code's sign-in by code is a stand-in that prints a made-up address and
// takes what is written to it; Codex's device way answers a made-up page and code.
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CLAUDE_SIGN_IN,
  CLAUDE_SIGN_IN_AWAY,
  CODEX_SIGN_IN,
  ScriptedAgent,
  sessionProgram,
  SIGN_IN_BROWSER,
  type AgentLook,
  type ProgramLaunch,
  type ScriptStep,
} from "@clawtrate/agents";
import {
  CHANGED_WHILE_CHOOSING,
  gatewayStamp,
  noDesktopUpdates,
  type ClawtrateBridge,
  type ClawtrateState,
  type EngineAgent,
} from "@clawtrate/core";
import {
  LOOK_AGAIN_MS,
  ownEnvironment,
  type AwayChild,
  type SetUpChild,
  type SetUpEnd,
} from "@clawtrate/engine";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import { tempDir } from "../../../test/temp-dir.ts";
import { PROGRAM } from "../../agents/test/windows-host.ts";
import { windowsPrepared } from "../../engine/test/setup-fixtures.ts";
import { BridgeProvider } from "../../ui/src/bridge.tsx";
import { RunEnding } from "../../ui/src/LiveTurn.tsx";
import { FirstRun } from "../../ui/src/setup/FirstRun.tsx";
import {
  createEngineClient,
  createEngineSession,
  RETRY_FIRST_MS,
  type EngineSocket,
  type PairedDevice,
} from "../src/index.ts";
import { connected, engine, manualClock, peer, until } from "./engine.ts";

const SCRIPT = new TextEncoder().encode("#!/bin/sh\nexit 0\n");
const ARGS = { claude: CLAUDE_SIGN_IN, codex: CODEX_SIGN_IN } as const;
type Agent = keyof typeof ARGS;
/** The agent's program as this computer looks for it (on Windows `.exe`). */
const programFile = (agent: Agent) => (process.platform === "win32" ? `${agent}.exe` : agent);
// Made up: no sign-in page, code or account is real.
const ADDRESS = "https://claude.ai/oauth/authorize?code=true&state=made-up-address-7f3c";
const PASTED = "made-up-pasted-code-91d2#state-4b";
const DEVICE_PAGE = "https://auth.example.test/codex/device-made-up-page-5e1";
const SHORT_CODE = "MADE-UP-0A9";

/**
 * Two scripted agents, the stand-ins the engine sets them up with, and the engine. With `windows`,
 * the engine sets them up as on Windows: into the person's own folders, on its PATH, with the
 * installer's preparation made by `windowsPrepared`.
 */
async function setUp(options: { claudeTurns?: (readonly ScriptStep[])[]; windows?: boolean } = {}) {
  const folder = tempDir("first-run-path-");
  const windows = options.windows === true;
  const person = tempDir("first-run-person-");
  const home = windows ? realpathSync.native(person) : realpathSync(person);
  const env = windows
    ? ownEnvironment({ Path: "", USERPROFILE: home }, "win32", home)
    : { PATH: folder };
  const signed: Record<Agent, boolean> = { claude: false, codex: false };
  let opened!: () => void;
  const firstLook = new Promise<void>((resolve) => (opened = resolve));
  // On Windows it starts as a program does; nothing runs it.
  const place = (agent: Agent) => {
    const text = process.platform === "win32" ? PROGRAM : "#!/bin/sh\nexit 3\n";
    // Where its Windows installer puts it: Claude Code's folder, then Codex's.
    const at = windows ? env.Path!.split(";")[agent === "claude" ? 0 : 1]! : folder;
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, programFile(agent)), text);
    chmodSync(join(at, programFile(agent)), 0o755);
  };
  // Each agent finds its program as its sessions do, which is what the engine checks a sign-in by.
  const agentOf = (agent: Agent) =>
    Object.assign(
      new ScriptedAgent({ turns: agent === "claude" ? (options.claudeTurns ?? []) : [] }),
      {
        async look(input: { env: Readonly<Record<string, string>> }): Promise<AgentLook> {
          await firstLook;
          if ((await sessionProgram(agent, input.env)) === undefined) return { found: false };
          return { found: true, signedIn: signed[agent] };
        },
        async signInLaunch(input: {
          env: Readonly<Record<string, string>>;
          cwd: string;
          away?: boolean;
        }) {
          const command = await sessionProgram(agent, input.env);
          if (command === undefined) return undefined;
          if (input.away !== true)
            return { command, args: ARGS[agent], cwd: input.cwd, env: { ...input.env } };
          const env = { ...input.env, BROWSER: SIGN_IN_BROWSER };
          return { command, args: CLAUDE_SIGN_IN_AWAY, cwd: input.cwd, env };
        },
        // Codex signs in from another computer the device way.
        ...(agent === "codex"
          ? {
              deviceSignIn: async () => ({
                started: {
                  url: DEVICE_PAGE,
                  code: SHORT_CODE,
                  ended: new Promise<never>(() => {}),
                  stop: async () => {},
                },
              }),
            }
          : {}),
      },
    );
  /** What was written to Claude Code's sign-in by code. */
  const written: string[] = [];
  const startAway = (
    _launch: ProgramLaunch,
    pick: (line: string) => string | undefined,
  ): AwayChild => {
    let ended!: (end: SetUpEnd) => void;
    const exited = new Promise<SetUpEnd>((resolve) => (ended = resolve));
    return {
      exited,
      end: async () => ended({ code: null, signal: "SIGTERM", started: true }),
      address: Promise.resolve(pick(ADDRESS)),
      write: (text) => (written.push(text), true),
    };
  };
  const launches: (ProgramLaunch & { exit(code: number | null): void; ends: number })[] = [];
  const start = (launch: ProgramLaunch): SetUpChild => {
    let ended!: (end: SetUpEnd) => void;
    const exited = new Promise<SetUpEnd>((resolve) => (ended = resolve));
    const child = {
      ...launch,
      ends: 0,
      exit: (code: number | null) => ended({ code, signal: null, started: true }),
    };
    launches.push(child);
    return {
      exited,
      end: async () => {
        child.ends += 1;
        ended({ code: null, signal: "SIGTERM", started: true });
      },
    };
  };
  const started = await engine([], {
    agents: new Map([
      ["claude", agentOf("claude")],
      ["codex", agentOf("codex")],
    ]),
    env,
    computer: { host: "studio", os: "macOS 26.1", arch: "arm64" },
    setUp: {
      start: windows ? windowsPrepared(start) : start,
      startAway,
      platform: windows ? "win32" : "darwin",
      home,
      fetch: async () => ({
        status: 200,
        location: null,
        body: (async function* () {
          yield SCRIPT;
        })(),
        close() {},
      }),
      canRun: () => true,
    },
  });
  const viewer = await peer(started.address);
  const installs = () =>
    launches.filter((each) => !Object.values(ARGS).includes(each.args as never));
  const signIns = (agent: Agent) =>
    launches.filter((each) => each.command === join(folder, programFile(agent)));
  return {
    ...viewer,
    address: started.address,
    engineClock: started.clock,
    signed,
    opened,
    place,
    installs,
    signIns,
    written,
  };
}

/**
 * Another computer's app, paired with a code the owner made: it holds no owner scope. `drop` cuts
 * its connection, which it makes again by itself on its clock.
 */
async function pairedApp(address: string, owner: Awaited<ReturnType<typeof peer>>) {
  const { code } = (await owner.client.call("device.code.create", {})) as { code: string };
  const frames: string[] = [];
  const sockets: WebSocket[] = [];
  const clock = manualClock();
  let paired!: PairedDevice;
  const client = createEngineClient({
    pair: { code, name: "Laptop" },
    onPaired(device) {
      paired = device;
    },
    clock,
    open(url) {
      const socket = new WebSocket(url);
      sockets.push(socket);
      const send = socket.send.bind(socket);
      socket.send = ((data: string) => {
        frames.push(data);
        send(data);
      }) as typeof socket.send;
      return socket as unknown as EngineSocket;
    },
  });
  onTestFinished(() => client.stop());
  void client.connect({ url: address });
  await connected(client);
  const drop = () => sockets.at(-1)!.terminate();
  return { client, session: createEngineSession(client), frames, clock, drop, paired };
}

const row = (state: ClawtrateState, agent: Agent): EngineAgent | undefined =>
  state.engineAgents?.find((each) => each.agent === agent);

/** The page as the client's state draws it. */
function page(state: ClawtrateState): string {
  const bridge = { invoke: () => new Promise(() => {}) } as unknown as ClawtrateBridge;
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(FirstRun, {
        agents: state.engineAgents ?? [],
        accounts: state.accounts.accounts,
        computer: state.connection.computer ?? "this computer",
        onStart: () => {},
        onClose: () => {},
      }),
    }),
  );
}

describe("the first-run page on the engine", () => {
  it("F-792: never replays Set up after a drop or queues a press while disconnected", async () => {
    const run = await setUp();
    run.opened();
    const viewer = await peer(run.address, { withhold: (frame) => frame.kind === "agent.install" });
    await connected(viewer.client);
    const press = () => viewer.apply({ type: "installAgent", agent: "codex" });
    const lost = expect(press()).rejects.toMatchObject({ name: "OutcomeUnknownError" });
    await vi.waitFor(() =>
      expect(viewer.sockets[0]!.sent.some((frame) => frame.kind === "agent.install")).toBe(true),
    );
    viewer.sockets.at(-1)!.socket.terminate();
    await lost;
    await until(viewer.client, (state) => state.connection.status === "reconnecting");
    await expect(press()).rejects.toThrow("Not connected to the engine.");
    viewer.clock.advance(RETRY_FIRST_MS);
    await connected(viewer.client);
    expect(
      viewer.sockets.map(
        ({ sent }) => sent.filter((frame) => frame.kind === "agent.install").length,
      ),
    ).toEqual([1, 0]);
    expect(run.installs()).toEqual([]);
  });

  it("waits for the look, then shows each row's state", async () => {
    vi.stubGlobal("document", { activeElement: null });
    const run = await setUp();
    run.place("codex");
    const looking = await until(run.client, (state) => row(state, "claude")?.state === "looking");
    expect(looking).toBe(true);
    const waiting = page(run.client.state);
    expect(waiting.match(/Looking on this Mac…/g)).toHaveLength(2);
    expect(waiting).not.toContain("Set up");
    run.opened();
    await until(run.client, (state) => row(state, "codex")?.state === "not-signed-in");
    await until(run.client, (state) => row(state, "claude")?.state === "not-found");
    const found = page(run.client.state);
    expect(found).toContain("Your Claude plan. Not on this Mac.");
    expect(found).toContain("Not signed in");
    // Installed ones first: Codex, signed out, above Claude Code, not on this Mac.
    expect(found.indexOf('data-agent="codex"')).toBeLessThan(found.indexOf('data-agent="claude"'));
    // The one white button before one is ready: the first row's, Codex's Sign in.
    expect(found.match(/data-variant="primary"[^>]*>Sign in</g)).toHaveLength(1);
    expect(found.match(/data-variant="primary"[^>]*>Set up</g)).toBeNull();
    expect(found).toContain("Skip for now");
    vi.unstubAllGlobals();
  });

  it("installs once for two presses, and Ready comes only from the look", async () => {
    // As this computer's engine installs: on Windows, its own way.
    const run = await setUp({ windows: process.platform === "win32" });
    run.opened();
    await until(run.client, (state) => row(state, "claude")?.state === "not-found");
    const first = run.apply({ type: "installAgent", agent: "claude" });
    const second = run.apply({ type: "installAgent", agent: "claude" });
    await until(run.client, (state) => row(state, "claude")?.installing);
    expect(run.installs()).toHaveLength(1);
    run.place("claude");
    run.installs()[0]!.exit(0);
    expect(await first).toEqual({ result: "installed" });
    expect(await second).toEqual({ result: "installed" });
    expect(run.installs()).toHaveLength(1);
    // The installer ended well: the program is there and signed out, not ready.
    await until(run.client, (state) => row(state, "claude")?.state === "not-signed-in");
    run.signed.claude = true;
    run.engineClock.advance(LOOK_AGAIN_MS);
    await run.apply({ type: "refreshAccounts" });
    await until(run.client, (state) => row(state, "claude")?.state === "ready");
  });

  it("Check again looks afresh, even a moment after the last look", async () => {
    const run = await setUp();
    run.place("claude");
    run.opened();
    await until(run.client, (state) => row(state, "claude")?.state === "not-signed-in");
    run.signed.claude = true;
    // The app's own read a moment later is answered with the look it just had.
    await run.apply({ type: "refreshAccounts" });
    expect(row(run.client.state, "claude")?.state).toBe("not-signed-in");
    // A person's press looks again at once.
    await run.apply({ type: "refreshAccounts", fresh: true });
    await until(run.client, (state) => row(state, "claude")?.state === "ready");
  });

  it("says how an install that ended badly ended", async () => {
    const run = await setUp({ windows: process.platform === "win32" });
    run.opened();
    await until(run.client, (state) => row(state, "codex")?.state === "not-found");
    const install = run.apply({ type: "installAgent", agent: "codex" });
    await until(run.client, (state) => row(state, "codex")?.installing);
    run.installs()[0]!.exit(1);
    expect(await install).toEqual({ result: "failed", reason: "installer-failed" });
    expect(row(run.client.state, "codex")).toMatchObject({ state: "not-found", installing: false });
  });

  it("starts the engine's sign-in, and Cancel stops only that one", async () => {
    const run = await setUp();
    run.place("claude");
    run.place("codex");
    run.opened();
    await until(run.client, (state) => row(state, "codex")?.state === "not-signed-in");
    expect(await run.apply({ type: "signInAgent", agent: "claude" })).toEqual({
      result: "started",
      id: expect.any(String),
    });
    expect(await run.apply({ type: "signInAgent", agent: "codex" })).toEqual({
      result: "started",
      id: expect.any(String),
    });
    await until(
      run.client,
      (state) => row(state, "codex")?.signingIn && row(state, "claude")?.signingIn,
    );
    await run.apply({ type: "stopAgentSignIn", agent: "claude" });
    await until(run.client, (state) => row(state, "claude")?.lastSignIn === "not-finished");
    expect(row(run.client.state, "claude")?.signingIn).toBe(false);
    expect(row(run.client.state, "codex")?.signingIn).toBe(true);
    expect(run.signIns("claude").map((each) => each.ends)).toEqual([1]);
    expect(run.signIns("codex").map((each) => each.ends)).toEqual([0]);
  });

  it("F-474: sign-in recovery can tell two devices on the same engine apart across reconnects", async () => {
    const run = await setUp();
    run.opened();
    await connected(run.client);
    const app = await pairedApp(run.address, run);
    const { id } = app.paired;
    expect(app.client.state.connection.deviceId).toBe(id);
    expect(run.client.state.connection.deviceId).toBeNull();
    app.drop();
    await until(app.client, (state) => state.connection.status === "reconnecting");
    expect(app.client.state.connection.deviceId).toBe(id);
    await expect(
      app.session.apply({ type: "stopAgentSignIn", agent: "codex", away: true }),
    ).rejects.toThrow("Not connected to the engine.");
    app.clock.advance(RETRY_FIRST_MS);
    await connected(app.client);
    expect(app.client.state.connection.deviceId).toBe(id);
    const other = await pairedApp(run.address, run);
    expect(other.client.state.connection.deviceId).not.toBe(id);
    await app.client.stop();
    const reopened = createEngineClient({
      device: app.paired,
      open: (url) => new WebSocket(url) as unknown as EngineSocket,
    });
    onTestFinished(() => reopened.stop());
    void reopened.connect({ url: run.address });
    await connected(reopened);
    expect(reopened.state.connection.deviceId).toBe(id);
    expect(JSON.stringify(reopened.state)).not.toContain(app.paired.token);
  });

  it("on a paired connection, Claude Code's code goes once to its sign-in, and nothing keeps it", async () => {
    const run = await setUp();
    run.place("claude");
    run.opened();
    await until(run.client, (state) => row(state, "claude")?.state === "not-signed-in");
    const app = await pairedApp(run.address, run);
    expect(app.client.state.connection.scopes).not.toContain("owner");
    expect(app.client.state.connection.computer).toBe("studio");
    expect(
      await app.session.apply({ type: "signInAgent", agent: "claude", away: true }),
    ).toMatchObject({ result: "started", way: "paste", url: ADDRESS });
    await app.session.apply({ type: "sendAgentSignInCode", agent: "claude", code: PASTED });
    expect(run.written).toEqual([`${PASTED}\n`]);
    await expect(
      app.session.apply({ type: "sendAgentSignInCode", agent: "claude", code: PASTED }),
    ).rejects.toThrow("No sign-in of yours is waiting for a code.");
    // Each send carried it in one frame, none sent again; the state holds neither it nor the address.
    expect(app.frames.filter((frame) => frame.includes(PASTED))).toHaveLength(2);
    const kept = JSON.stringify(app.client.state);
    expect(kept).not.toContain(PASTED);
    expect(kept).not.toContain("made-up-address");
  });

  it("on a paired connection, Codex's code comes in the answer alone, with its time", async () => {
    const run = await setUp();
    run.place("codex");
    run.opened();
    await until(run.client, (state) => row(state, "codex")?.state === "not-signed-in");
    const app = await pairedApp(run.address, run);
    const answer = await app.session.apply({ type: "signInAgent", agent: "codex", away: true });
    expect(answer).toMatchObject({
      result: "started",
      way: "device",
      url: DEVICE_PAGE,
      code: SHORT_CODE,
    });
    expect(typeof (answer as { expiresAt: number }).expiresAt).toBe("number");
    await until(app.client, (state) => row(state, "codex")?.signingIn);
    expect(JSON.stringify(app.client.state)).not.toContain(SHORT_CODE);
    await app.session.apply({ type: "stopAgentSignIn", agent: "codex", away: true });
    await until(app.client, (state) => row(state, "codex")?.signingIn === false);
  });

  it("on a paired connection, a sign-in's start, stop and code stamped for another engine go nowhere, and those for this one go, after a reconnect too", async () => {
    const run = await setUp();
    run.place("claude");
    run.place("codex");
    run.opened();
    await until(run.client, (state) => row(state, "codex")?.state === "not-signed-in");
    const app = await pairedApp(run.address, run);
    const here = gatewayStamp(app.client.state.connection);
    const sent = () => app.frames.filter((frame) => frame.includes('"agent.sign-in')).length;
    const away = { type: "signInAgent", agent: "codex", away: true } as const;
    expect(await app.session.apply({ ...away, stamp: here })).toMatchObject({ way: "device" });
    await until(app.client, (state) => row(state, "codex")?.signingIn);
    // Another engine, or this one's address after the host moved to another target: none is sent.
    const before = sent();
    for (const elsewhere of [
      { gatewayId: "made-up-workshop-engine", target: here.target },
      { gatewayId: here.gatewayId, target: here.target + 1 },
    ]) {
      for (const command of [
        { type: "stopAgentSignIn", agent: "codex", away: true, stamp: elsewhere },
        { type: "signInAgent", agent: "claude", away: true, stamp: elsewhere },
        { type: "sendAgentSignInCode", agent: "claude", code: PASTED, stamp: elsewhere },
      ] as const)
        await expect(app.session.apply(command)).rejects.toThrow(CHANGED_WHILE_CHOOSING);
    }
    expect(sent()).toBe(before);
    expect(run.written).toEqual([]);
    expect(row(app.client.state, "codex")?.signingIn).toBe(true);
    expect(row(app.client.state, "claude")?.signingIn).toBe(false);
    // Back on this engine after a drop, the sign-in it holds is stopped by its stamp.
    const hello = app.client.state.connection.hello;
    app.drop();
    await until(app.client, (state) => state.connection.status === "reconnecting");
    app.clock.advance(RETRY_FIRST_MS);
    await until(
      app.client,
      (state) => state.connection.hello > hello && state.connection.status === "connected",
    );
    expect(gatewayStamp(app.client.state.connection)).toEqual(here);
    await app.session.apply({ type: "stopAgentSignIn", agent: "codex", away: true, stamp: here });
    await until(app.client, (state) => row(state, "codex")?.signingIn === false);
    expect(sent()).toBe(before + 1);
  });

  it("a turn that ends because the agent is signed out shows the card with Sign in", async () => {
    const run = await setUp({
      claudeTurns: [[{ type: "end", outcome: "failed", failure: { kind: "not_signed_in" } }]],
    });
    run.place("claude");
    run.signed.claude = true;
    run.opened();
    await until(run.client, (state) => row(state, "claude")?.state === "ready");
    const { botId } = await run.apply({
      type: "createBot",
      name: "Otto",
      avatar: null,
      account: null,
      provider: "claude",
      model: "",
      effort: null,
      job: "Plans the day.",
      stamp: {
        gatewayId: run.client.state.connection.gatewayId,
        target: run.client.state.connection.target,
      },
    });
    const { key } = await run.apply({
      type: "createTask",
      botId,
      text: "Morning. What's on today?",
      label: "Morning",
    });
    const state = await until(run.client, (now) => {
      const failed = now.transcripts[key]?.runs[0]?.error?.kind === "not-signed-in";
      return failed && now.accounts.bindings.some((each) => each.botId === botId) && now;
    });
    const bridge = {
      desktopUpdates: noDesktopUpdates,
      info: { kind: "desktop", version: "test", devGateway: null },
      getState: () => state,
      subscribe: () => () => {},
      send: () => Promise.reject(new Error("not in this test")),
      invoke: () => Promise.reject(new Error("not in this test")),
      attach: () => Promise.reject(new Error("not in this test")),
    } as unknown as ClawtrateBridge;
    const transcript = state.transcripts[key]!;
    const card = renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(RunEnding, {
          run: transcript.runs[0]!,
          bot: state.bots.find((each) => each.id === botId)!,
          transcript,
          taskKey: key,
        }),
      }),
    );
    expect(card).toContain("Otto can&#x27;t answer yet");
    expect(card).toContain("Claude Code isn&#x27;t signed in on this Mac.");
    expect(card.match(/data-variant="primary"[^>]*>Sign in</g)).toHaveLength(1);
  });

  it("a turn that ends signed out says the agent is ready, with Try again, once a later look finds it so", async () => {
    const run = await setUp({
      claudeTurns: [[{ type: "end", outcome: "failed", failure: { kind: "not_signed_in" } }]],
    });
    run.place("claude");
    run.signed.claude = true;
    run.opened();
    await until(run.client, (state) => row(state, "claude")?.state === "ready");
    const { botId } = await run.apply({
      type: "createBot",
      name: "Otto",
      avatar: null,
      account: null,
      provider: "claude",
      model: "",
      effort: null,
      job: "Plans the day.",
      stamp: {
        gatewayId: run.client.state.connection.gatewayId,
        target: run.client.state.connection.target,
      },
    });
    const { key } = await run.apply({
      type: "createTask",
      botId,
      text: "Morning. What's on today?",
      label: "Morning",
    });
    const failed = await until(run.client, (now) => {
      const ended = now.transcripts[key]?.runs[0];
      return ended?.error?.kind === "not-signed-in" && ended;
    });
    // Signed in again since: a look after the failure finds it ready.
    run.engineClock.advance(LOOK_AGAIN_MS);
    await run.client.call("agents.look", {});
    const state = await until(run.client, (now) => {
      const looked = row(now, "claude");
      return (
        looked?.state === "ready" &&
        (looked.lookedAt ?? 0) > (failed.endedAt ?? Infinity) &&
        now.accounts.bindings.some((each) => each.botId === botId) &&
        now
      );
    });
    const bridge = {
      desktopUpdates: noDesktopUpdates,
      info: { kind: "desktop", version: "test", devGateway: null },
      getState: () => state,
      subscribe: () => () => {},
      send: () => Promise.reject(new Error("not in this test")),
      invoke: () => Promise.reject(new Error("not in this test")),
      attach: () => Promise.reject(new Error("not in this test")),
    } as unknown as ClawtrateBridge;
    const transcript = state.transcripts[key]!;
    const card = renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(RunEnding, {
          run: transcript.runs[0]!,
          bot: state.bots.find((each) => each.id === botId)!,
          transcript,
          taskKey: key,
        }),
      }),
    );
    expect(card).toContain("Claude Code is ready on this Mac.");
    expect(card).not.toContain("isn&#x27;t signed in");
    expect(card.match(/data-variant="primary"[^>]*>Try again</g)).toHaveLength(1);
  });
});
