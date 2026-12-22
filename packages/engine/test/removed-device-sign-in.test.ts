// Removing a device also ends a sign-in it started. No agent program is started: Claude Code's
// sign-in is a child this file ends by hand, and Codex's app-server is a stand-in transport whose
// program exits when a test says.
import { CodexAdapter, SIGN_IN_BROWSER, type AgentAdapter } from "@clawtrate/agents";
import { mkdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createAgentWork, SIGN_IN_END_WAIT_MS, SIGN_INS } from "../src/agents/setup.ts";
import { DEVICE_SESSION_TTL_MS } from "../src/devices/devices.ts";
import { ENGINE_PROTOCOL, subscriptionDeciders } from "../src/index.ts";
import type { DirectCall } from "../src/server.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { connect, manualClock, owner, serve, type Frame, type Peer } from "./socket.ts";

const AWAY = "agent.sign-in.away";
const STARTED = { value: { result: "started" } };
const NOT_STARTED = { value: { result: "failed", reason: "could-not-start" } };

const until = (check: () => void) => vi.waitFor(check, { timeout: 10_000, interval: 5 });
/** Time for anything that was going to happen to have happened. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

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

/** What the test holds of one agent's stand-in program. */
function program() {
  return {
    signed: false,
    looks: 0,
    /** A look waits for this before it answers. */
    look: undefined as Promise<void> | undefined,
    /** How many sign-ins it started, and how many of them were asked to stop. */
    starts: 0,
    stops: 0,
    /** The program of the last sign-in exits. */
    exit: () => {},
  };
}

/** `codex app-server` as its transport: a look's, or a sign-in's, which stops only at `exit`. */
function codexServer(state: ReturnType<typeof program> & { cancels: unknown[]; answers: boolean }) {
  return () => {
    let signIn = false;
    const frames = new Set<(frame: unknown) => void>();
    const exits = new Set<() => void>();
    const reply = (id: unknown, result: unknown) =>
      queueMicrotask(() => frames.forEach((each) => each({ id, result })));
    return {
      transport: {
        send(frame: unknown) {
          const { id, method, params } = frame as { id?: number; method: string; params: unknown };
          if (id === undefined) return;
          if (method === "account/read") {
            state.looks += 1;
            return void Promise.resolve(state.look).then(() =>
              reply(id, {
                account: state.signed ? { type: "chatgpt", planType: "plus" } : null,
                requiresOpenaiAuth: true,
              }),
            );
          }
          if (method === "account/login/start") {
            signIn = true;
            state.starts += 1;
            state.exit = () => exits.forEach((each) => each());
            if (!state.answers) return;
          }
          if (method === "account/login/cancel") state.cancels.push(params);
          reply(id, {
            type: "chatgptDeviceCode",
            loginId: `login-${state.starts}`,
            userCode: "MADE-UP",
            verificationUrl: "https://example.invalid/device",
          });
        },
        onFrame: (listener: (frame: unknown) => void) => (
          frames.add(listener),
          () => frames.delete(listener)
        ),
        onExit(listener: (exit: { status: "cancelled" }) => void) {
          const once = () => listener({ status: "cancelled" });
          exits.add(once);
          return () => exits.delete(once);
        },
      },
      stop: () => void (signIn && (state.stops += 1)),
    };
  };
}

/** An engine's server with both agents' work, the owner's connection, and devices to pair. */
async function engine() {
  const path = realpathSync(tempDir("removed-path-"));
  const cwd = realpathSync(tempDir("removed-home-"));
  for (const name of ["claude", "codex"]) writeFileSync(join(path, name), "", { mode: 0o700 });
  const record = testRecord(recordPath(), { deciders: subscriptionDeciders({ engineHome: cwd }) });
  const clock = manualClock();
  const claude = program();
  const codex = { ...program(), cancels: [] as unknown[], answers: true };
  const startAway = () => {
    claude.starts += 1;
    const exited = new Promise((resolve) => (claude.exit = () => resolve({ started: true })));
    return {
      exited,
      end: async () => void (claude.stops += 1),
      address: Promise.resolve("https://example.invalid/sign-in"),
      write: () => true,
    };
  };
  const adapter = {
    kind: "claude",
    look: async () => {
      claude.looks += 1;
      const signedIn = claude.signed;
      await claude.look;
      return { found: true, signedIn };
    },
    signInLaunch: async ({ home, away }: { home?: string; away?: boolean }) => ({
      cwd,
      command: join(path, "claude"),
      env: {
        PATH: path,
        ...(home && { CLAUDE_CONFIG_DIR: home }),
        ...(away && { BROWSER: SIGN_IN_BROWSER }),
      },
      args: SIGN_INS.claude.away,
    }),
  } as unknown as AgentAdapter;
  const work = createAgentWork({
    record,
    agents: new Map<string, AgentAdapter>([
      ["claude", adapter],
      ["codex", new CodexAdapter({ version: "0.0.0", start: codexServer(codex) })],
    ]),
    env: { PATH: path },
    cwd,
    clock,
    setUp: { home: cwd, platform: "darwin", startAway, canRun: () => true } as never,
  });
  onTestFinished(() => work.close());
  /** Calls wait for this, as they do while an engine is still starting. */
  const start = { over: undefined as Promise<void> | undefined };
  const callers = Object.fromEntries(
    Object.entries(work.callers).map(([kind, call]): [string, DirectCall] => [
      kind,
      async (...given) => {
        await start.over;
        return call(...given);
      },
    ]),
  );
  const server = await serve(record, { clock, callers, programs: work });
  const me = await owner(server.port);
  const device = async () => {
    const made = (await ask(me, "device.code.create")) as { value: { code: string } };
    const peer = await connect(server.port);
    peer.send({
      t: "hello",
      protocol: ENGINE_PROTOCOL,
      pair: { code: made.value.code, name: "Phone" },
    });
    const { id } = ((await peer.next()) as { device: { id: string } }).device;
    // Taken up, as a device that has sent something since it paired.
    expect(await ask(peer, "agents.look", { fresh: true })).toHaveProperty("value");
    return { id, peer };
  };
  const row = (agent: string) => work.list().find((each) => each.agent === agent)!;
  const remove = (deviceId: string) => ask(me, "device.revoke", { deviceId });
  return { record, clock, claude, codex, work, server, me, device, row, remove, start };
}

/** A promise and what settles it. */
const gate = () => Promise.withResolvers<void>();

describe("removing a device also ends a sign-in it started", () => {
  for (const agent of ["claude", "codex"] as const) {
    it(`${agent}'s own sign-in is stopped`, async () => {
      const e = await engine();
      const phone = await e.device();
      expect(await ask(phone.peer, AWAY, { agent })).toMatchObject(STARTED);
      expect(e.row(agent)).toMatchObject({ signingIn: true });
      expect(await e.remove(phone.id)).toEqual({ value: null });
      expect(e.row(agent)).toMatchObject({ signingIn: false, lastSignIn: "not-finished" });
      await until(() => expect(e[agent].stops).toBe(1));
      expect(e.codex.cancels).toEqual(agent === "codex" ? [{ loginId: "login-1" }] : []);
    });
  }

  it("when the device removes itself", async () => {
    const e = await engine();
    const phone = await e.device();
    await ask(phone.peer, AWAY, { agent: "codex" });
    phone.peer.send({
      t: "call",
      id: "leave",
      kind: "device.revoke",
      payload: { deviceId: phone.id },
    });
    await phone.peer.closed;
    await until(() => expect(e.codex.stops).toBe(1));
    expect(e.row("codex")).toMatchObject({ signingIn: false, lastSignIn: "not-finished" });
  });

  it("when the device's session is past its time", async () => {
    const e = await engine();
    const phone = await e.device();
    await ask(phone.peer, AWAY, { agent: "codex" });
    e.clock.jump(DEVICE_SESSION_TTL_MS + 1);
    phone.peer.send({ t: "ping" });
    await phone.peer.closed;
    await until(() => expect(e.codex.stops).toBe(1));
    expect(e.row("codex")).toMatchObject({ signingIn: false, lastSignIn: "not-finished" });
  });

  it("when sharing is turned off, every device's", async () => {
    const e = await engine();
    const phone = await e.device();
    const laptop = await e.device();
    await ask(phone.peer, AWAY, { agent: "codex" });
    await ask(laptop.peer, AWAY, { agent: "claude" });
    expect(await ask(e.me, "sharing.off")).toEqual({ value: null });
    await until(() => expect([e.codex.stops, e.claude.stops]).toEqual([1, 1]));
  });

  it("while it is still starting: nothing is started", async () => {
    const e = await engine();
    const phone = await e.device();
    const looked = gate();
    e.claude.look = looked.promise;
    const { looks } = e.claude;
    phone.peer.send({ t: "call", id: "away", kind: AWAY, payload: { agent: "claude" } });
    await until(() => expect(e.claude.looks).toBe(looks + 1));
    await e.remove(phone.id);
    looked.resolve();
    await settle();
    expect(e.claude.starts).toBe(0);
    expect(e.row("claude")).toMatchObject({ signingIn: false, lastSignIn: null });
    // Its place is given back.
    expect(await ask(e.me, AWAY, { agent: "claude" })).toMatchObject(STARTED);
  });

  it("while its program is still starting: the program is stopped", async () => {
    const e = await engine();
    const phone = await e.device();
    e.codex.answers = false;
    phone.peer.send({ t: "call", id: "away", kind: AWAY, payload: { agent: "codex" } });
    await until(() => expect(e.codex.starts).toBe(1));
    await e.remove(phone.id);
    expect(e.codex.stops).toBe(1);
    expect(e.row("codex")).toMatchObject({ signingIn: false, lastSignIn: null });
  });

  it("one asked for while the engine is still starting never starts", async () => {
    const e = await engine();
    const phone = await e.device();
    const working = gate();
    e.start.over = working.promise;
    phone.peer.send({ t: "call", id: "away", kind: AWAY, payload: { agent: "claude" } });
    const { looks } = e.claude;
    await e.remove(phone.id);
    working.resolve();
    await settle();
    expect([e.claude.looks, e.claude.starts]).toEqual([looks, 0]);
    // A device that is still there is served once the engine has started.
    const laptop = await e.device();
    expect(await ask(laptop.peer, AWAY, { agent: "claude" })).toMatchObject(STARTED);
  });

  it("leaves the owner's and another device's alone, and one whose device only lost its connection", async () => {
    const e = await engine();
    const phone = await e.device();
    const laptop = await e.device();
    phone.peer.send({ t: "follow", stream: "shell" });
    await ask(e.me, AWAY, { agent: "claude" });
    await ask(laptop.peer, AWAY, { agent: "codex" });
    await e.remove(phone.id);
    laptop.peer.socket.close();
    await laptop.peer.closed;
    await settle();
    expect([e.claude.stops, e.codex.stops]).toEqual([0, 0]);
    expect(e.row("claude")).toMatchObject({ signingIn: true });
    expect(e.row("codex")).toMatchObject({ signingIn: true });
  });
});

describe("removing a device also ends a sign-in it started, then looks at its subscription", () => {
  for (const agent of ["claude", "codex"] as const) {
    it(`${agent}: once its program has exited`, async () => {
      const e = await engine();
      const phone = await e.device();
      await ask(phone.peer, AWAY, { agent });
      await e.remove(phone.id);
      await until(() => expect(e[agent].stops).toBe(1));
      await settle();
      expect(e.row(agent)).toMatchObject({ state: "not-signed-in" });
      e[agent].signed = true;
      e[agent].exit();
      await until(() => expect(e.row(agent)).toMatchObject({ state: "ready", signingIn: false }));
    });
  }

  it("again, when an earlier look is still under way as its program exits", async () => {
    const e = await engine();
    const phone = await e.device();
    await ask(phone.peer, AWAY, { agent: "claude" });
    // This look has read its answer, signed out, and gives it late. A connection of its own asks.
    const laptop = await e.device();
    const late = gate();
    const { looks } = e.claude;
    e.claude.look = late.promise;
    const looking = ask(laptop.peer, "agents.look", { fresh: true });
    await until(() => expect(e.claude.looks).toBe(looks + 1));
    await e.remove(phone.id);
    e.claude.signed = true;
    e.claude.exit();
    await settle();
    e.claude.look = undefined;
    late.resolve();
    await looking;
    await until(() => expect(e.row("claude")).toMatchObject({ state: "ready" }));
  });

  it("but at nothing when its folder has been replaced", async () => {
    const e = await engine();
    const phone = await e.device();
    const home = join(realpathSync(tempDir("removed-folder-")), "work");
    mkdirSync(home);
    const add = { agent: "claude", name: "Work", home };
    const subscription = String(
      e.record.commit({ id: "add", kind: "subscription.add", payload: add, at: 1 }).receipt.made[0],
    );
    expect(await ask(phone.peer, AWAY, { subscription })).toMatchObject(STARTED);
    await e.remove(phone.id);
    renameSync(home, join(tempDir("before-"), "home"));
    mkdirSync(home);
    expect(await ask(e.me, "agents.look", { subscription })).toHaveProperty("refused");
    const payload = { subscriptionId: subscription };
    e.record.commit({ id: "confirm", kind: "subscription.home.confirm", payload, at: 2 });
    const { looks } = e.claude;
    e.claude.exit();
    await settle();
    expect(e.claude.looks).toBe(looks);
  });
});

it("#4119: removing a subscription waits for the program of a sign-in that ended with its device", async () => {
  const e = await engine();
  const phone = await e.device();
  await ask(phone.peer, AWAY, { agent: "codex" });
  await e.remove(phone.id);
  let answer: boolean | undefined;
  const waiting = e.work.endSignInOf("codex").then((ended) => (answer = ended));
  await until(() => expect(e.codex.stops).toBe(1));
  await settle();
  expect(answer).toBeUndefined();
  e.codex.exit();
  await waiting;
  expect(answer).toBe(true);
});

describe("a new sign-in after a removed device's", () => {
  it("starts once the program before it has exited", async () => {
    const e = await engine();
    const phone = await e.device();
    await ask(phone.peer, AWAY, { agent: "codex" });
    await e.remove(phone.id);
    const next = ask(e.me, AWAY, { agent: "codex" });
    await until(() => expect(e.codex.stops).toBe(1));
    await settle();
    expect(e.codex.starts).toBe(1);
    e.codex.exit();
    expect(await next).toMatchObject(STARTED);
    expect(e.codex.starts).toBe(2);
  });

  it("is refused as a second one is when that program does not exit in time, and may be tried again", async () => {
    const e = await engine();
    const phone = await e.device();
    await ask(phone.peer, AWAY, { agent: "claude" });
    await e.remove(phone.id);
    const next = ask(e.me, AWAY, { agent: "claude" });
    await settle();
    e.clock.advance(SIGN_IN_END_WAIT_MS);
    expect(await next).toEqual({ value: { result: "failed", reason: "signing-in" } });
    expect(e.claude.starts).toBe(1);
    e.claude.exit();
    expect(await ask(e.me, AWAY, { agent: "claude" })).toMatchObject(STARTED);
  });

  it("#4127: a bot's gets the words of a second one when that program does not exit in time", async () => {
    const e = await engine();
    const phone = await e.device();
    await ask(phone.peer, AWAY, { agent: "claude" });
    await e.remove(phone.id);
    const next = e.work.signInUntilEnded("claude", new AbortController().signal);
    await settle();
    e.clock.advance(SIGN_IN_END_WAIT_MS);
    expect(await next).toEqual({
      line: "Claude Code is already signing in for your Claude plan. Finish that first.",
    });
    expect(e.claude.starts).toBe(1);
  });

  it("can be stopped while it waits", async () => {
    const e = await engine();
    const phone = await e.device();
    await ask(phone.peer, AWAY, { agent: "claude" });
    await e.remove(phone.id);
    const laptop = await e.device();
    const next = ask(laptop.peer, AWAY, { agent: "claude" });
    await settle();
    expect(await ask(e.me, `${AWAY}.stop`, { agent: "claude" })).toEqual({
      value: { result: "stopped" },
    });
    expect(await next).toEqual(NOT_STARTED);
    expect(e.claude.starts).toBe(1);
  });
});
