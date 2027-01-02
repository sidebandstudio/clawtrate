// The app quit and started again, a fresh host on the same test folders, on the machine it was
// using: its last view is there at once, from the copy it kept, while the machine answers. Real
// engines in this process stand in for the machine reached over SSH and for a computer paired by a
// setup code; a made-up sealing stands in for secure storage, and a refused rename or removal for
// a file another program holds open on Windows. Times are measured and printed.
import { isTerminal, type BotHome, type ClawtrateState } from "@clawtrate/core";
import type { SecretBox } from "@clawtrate/core/node";
import { createEngineClient, engineLink, type EngineSocket } from "@clawtrate/engine-client";
import { startEngine } from "@clawtrate/engine";
import type { Transport } from "@clawtrate/machines";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import type * as Files from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import { freePort } from "../../../../packages/engine/test/socket.ts";
import { tempDir } from "../../../../test/temp-dir.ts";
import { throughSocket } from "../../src/host/machine-socket.ts";
import {
  sealedMachineStore,
  withMachines,
  type KeptMachine,
  type MachinesOptions,
} from "../../src/host/machines.ts";
import {
  listOf,
  NOT_FOUND,
  REMOVED,
  SAVE_FAILED,
  sealedComputerStore,
  withOtherComputer,
  type ComputerStore,
  type Computers,
} from "../../src/host/other-computer.ts";
import { startHostRuntime } from "../../src/host/runtime.ts";
import {
  pairingId,
  SAVED_VERSION,
  savedViews,
  type SavedViews,
} from "../../src/host/saved-view.ts";
import {
  passwordStoreFor,
  safeStorageBox,
  usesSecureStorage,
  type SafeStorageLike,
} from "../../src/main/secret-box.ts";
import { resolveSetupLaunch } from "../../src/setup/sandbox.ts";
import {
  agents,
  boxTransport,
  engineBox,
  PKG,
  seedBox,
  showingNoKey,
  until,
} from "./engine-box.ts";

/**
 * The disk as Windows answers while another program holds a file open without sharing its
 * removal: a rename onto a path in `rename`, or a removal of one in `rm`, is refused, and each
 * refused path is added to `refusals`. Every other call goes to the real one.
 */
const held = vi.hoisted(() => ({
  rename: new Set<string>(),
  rm: new Set<string>(),
  refusals: [] as string[],
}));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof Files>();
  const refuse = (path: string) => {
    held.refusals.push(path);
    return Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
  };
  return {
    ...fs,
    rename: async (from: string, to: string) => {
      if (held.rename.has(to)) throw refuse(to);
      return fs.rename(from, to);
    },
    rm: async (path: string, options?: Parameters<typeof fs.rm>[1]) => {
      if (held.rm.has(path)) throw refuse(path);
      return fs.rm(path, options);
    },
  };
});
afterEach(() => {
  held.rename.clear();
  held.rm.clear();
  held.refusals.length = 0;
});

/** A stand-in for the system's secure storage: what it seals isn't the text. */
const testBox = (): SecretBox => ({
  available: async () => true,
  encrypt: async (text) => Buffer.from(text, "utf8").map((byte) => byte ^ 0x5a),
  decrypt: async (data) =>
    Buffer.from(Buffer.from(data).map((byte) => byte ^ 0x5a)).toString("utf8"),
});

const QUESTION = "How many photos made the cut?";

/** This Mac's engine, as the app runs it. */
async function thisMac() {
  const runtime = await startHostRuntime({
    kind: "desktop",
    displayName: "Clawtrate Desktop",
    version: "0.2.0",
    engine: { home: join(tempDir("mac-"), "home"), agents: agents(), env: {} },
  });
  onTestFinished(() => runtime.stop());
  return runtime;
}

/** Where the app keeps things between starts: one profile's data folder. */
const profile = () => {
  const dir = tempDir("profile-");
  return {
    machine: join(dir, "machine"),
    computer: join(dir, "other-computer"),
    views: join(dir, "machine-views"),
    box: testBox(),
  };
};
type Profile = ReturnType<typeof profile>;

/**
 * Sockets that hold what the engine says: its welcome until `welcome`, its bot list until `bots`,
 * and a task's history until `history`, each in its order.
 */
function staggered(gates: {
  welcome?: Promise<void>;
  bots?: Promise<void>;
  history?: Promise<void>;
}) {
  return (inner: EngineSocket): EngineSocket => {
    const outer: EngineSocket = {
      get readyState() {
        return inner.readyState;
      },
      send: (data) => inner.send(data),
      close: (code) => inner.close(code),
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
    };
    let bots = Promise.resolve();
    let history = Promise.resolve();
    inner.onopen = ((event: never) => outer.onopen?.(event)) as never;
    inner.onclose = ((event: never) => outer.onclose?.(event)) as never;
    inner.onerror = ((event: never) => outer.onerror?.(event)) as never;
    inner.onmessage = ((event: { data: unknown }) => {
      const kind = (JSON.parse(String(event.data)) as { t?: string }).t ?? "";
      const pass = () => outer.onmessage?.(event as never);
      if (kind === "welcome" && gates.welcome) void gates.welcome.then(pass);
      else if (kind === "shell" && gates.bots) bots = bots.then(() => gates.bots).then(pass);
      else if (kind.startsWith("task.") && gates.history)
        history = history.then(() => gates.history).then(pass);
      else pass();
    }) as never;
    return outer;
  };
}

/** The app's host on `kept`, with this Mac's engine under it. */
async function host(
  local: Awaited<ReturnType<typeof thisMac>>,
  kept: Profile,
  transport: Transport,
  hold: ReturnType<typeof staggered> = (socket) => socket,
  sealed: SecretBox | null = kept.box,
  views: SavedViews = savedViews(kept.views, sealed, { writeMs: 5 }),
  computerStore: ComputerStore = sealedComputerStore(kept.computer, sealed),
  joinWaitMs?: number,
  revokeWaitMs?: number,
  keyring?: MachinesOptions["keyring"],
) {
  const computers = await withOtherComputer({
    local,
    store: computerStore,
    open: (url) => hold(new WebSocket(url) as unknown as EngineSocket),
    deviceName: "Studio Mac",
    ...(revokeWaitMs === undefined ? {} : { revokeWaitMs }),
  });
  const runtime = await withMachines({
    computers,
    transport,
    store: sealedMachineStore(kept.machine, sealed),
    views,
    pkg: PKG,
    deviceName: "Studio Mac",
    revokeWaitMs: 2_000,
    open: showingNoKey((socketPath, url) => hold(throughSocket(socketPath, url))),
    ...(joinWaitMs === undefined ? {} : { joinWaitMs }),
    ...(keyring && { keyring }),
  });
  hosts.push(runtime);
  return runtime;
}
/**
 * Each host stopped before the test's folders go: its last write lands before then, and the other
 * computer's client, which would try again by itself, stops with it.
 */
const hosts: Awaited<ReturnType<typeof withMachines>>[] = [];
afterEach(async () => {
  for (const runtime of hosts.splice(0)) await runtime.stop();
});
type Host = Awaited<ReturnType<typeof host>>;

/**
 * A window's chat in the first task of Ada: asked, answered, its run ended, and open. A reply whose
 * run is still under way is never kept, so a quit before the run ends keeps the question alone.
 */
async function chatIn(runtime: Host, name = "Ada") {
  await until(runtime.client.store, (state) => state.bots.some((bot) => bot.name === name));
  const window = runtime.session({});
  const botId = runtime.client.state.bots.find((bot) => bot.name === name)!.id;
  const { key } = await window.apply({ type: "createTask", botId, text: QUESTION, label: null });
  await window.apply({ type: "openSession", key });
  await until(runtime.client.store, (state) => {
    const chat = state.transcripts[key];
    return (
      chat?.items.some((item) => item.role === "assistant") &&
      chat.runs.length > 0 &&
      chat.runs.every((run) => isTerminal(run.state)) &&
      state.tasksByBot[botId]?.some((task) => task.key === key)
    );
  });
  return key;
}

/** What a window sees of the chat: each message's words, in order. */
const words = (state: ClawtrateState, key: string) =>
  (state.transcripts[key]?.items ?? []).map((item) =>
    item.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])).join(""),
  );

/**
 * Every state a window is sent, from the first: the kept view is never covered by a wait or an
 * empty list, a message is never shown twice, nothing kept looks live, and the chat never empties.
 */
function watch(runtime: Host, key: string) {
  const states: ClawtrateState[] = [runtime.client.state];
  const stop = runtime.client.store.subscribe(() => states.push(runtime.client.state));
  onTestFinished(stop);
  const check = () => {
    for (const state of states) {
      const ids = (state.transcripts[key]?.items ?? []).map((item) => item.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.length).toBeGreaterThanOrEqual(2);
      expect(state.bots.map((bot) => bot.name)).toContain("Ada");
      if (state.connection.saved === undefined) continue;
      // Kept: nothing runs, waits, is unread or asks for anything, until its own reads come.
      const tasks = Object.values(state.tasksByBot).flat();
      if (!state.discovery.botsRead)
        expect(tasks.every((task) => task.status === "idle" && !task.unread)).toBe(true);
      if (state.connection.saved.tasks.includes(key)) {
        const chat = state.transcripts[key]!;
        expect([chat.runs, chat.approvals, chat.questions, chat.outbox]).toEqual([[], [], [], []]);
      }
    }
  };
  return { states, check };
}

const ms = (since: number) => Math.round(performance.now() - since);

/** No machine reached over SSH: every call refused. */
const nowhere = {
  run: async () => {
    throw new Error("No machine here.");
  },
} as unknown as Transport;

/** A bot on this Mac's engine, made as New bot makes one. */
async function seedHere(local: Awaited<ReturnType<typeof thisMac>>, name: string) {
  await until(local.client.store, (state) => state.connection.status === "connected");
  const session = local.session({});
  const { connection } = local.client.state;
  await session.apply({
    type: "createBot",
    name,
    avatar: null,
    account: null,
    provider: "codex",
    model: "",
    effort: null,
    job: "Keeps this Mac tidy.",
    stamp: { gatewayId: connection.gatewayId, target: connection.target },
  });
  await until(local.client.store, (state) => state.bots.some((bot) => bot.name === name));
  session.dispose();
}

/**
 * Another computer's engine with a bot named `name`, and a setup code for it each time asked.
 * `again`: that engine started again on its own home and port, its bot already there.
 */
async function computerWith(name: string, again?: { home: string; port: number }) {
  const home = again?.home ?? join(tempDir("computer-"), "home");
  const engine = await startEngine({
    home,
    ownerSecret: "owner-secret-4e2d-9b1c-7a3f-55aa",
    agents: agents(),
    env: {},
    computer: { host: name.toLowerCase(), os: "macOS 26.1", arch: "arm64" },
    // One no other test's server is given while it is closed.
    port: again?.port ?? (await freePort()),
  });
  onTestFinished(() => engine.close());
  const owner = createEngineClient({
    credential: "owner-secret-4e2d-9b1c-7a3f-55aa",
    open: (url) => new WebSocket(url) as unknown as EngineSocket,
  });
  onTestFinished(() => owner.stop());
  void owner.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
  await until(owner.store, (state) => state.connection.status === "connected");
  if (!again) await seedBox(owner, name);
  return {
    owner,
    engine,
    home,
    /** The sessions let in there, by their device ids. */
    devices: async () =>
      ((await owner.read("devices.list", {})) as { id: string }[]).map((device) => device.id),
    link: async () => {
      const { code } = (await owner.call("device.code.create", {})) as { code: string };
      return engineLink(`127.0.0.1:${engine.port}`, code);
    },
  };
}

/** The kept computer's store, its next save held until `release`; `saving` once it waits. */
function pausedStore(kept: Profile) {
  const inner = sealedComputerStore(kept.computer, kept.box);
  const held = { saving: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
  let paused = false;
  const store: ComputerStore = {
    load: () => inner.load(),
    async save(next) {
      if (paused) {
        held.saving.resolve();
        await held.release.promise;
        paused = false;
      }
      return inner.save(next);
    },
  };
  return { store, held, pause: () => (paused = true) };
}

/** The kept computer's session on its engine, as the profile keeps it. */
const computerDevice = async (kept: Profile) =>
  (
    JSON.parse(await kept.box.decrypt(readFileSync(kept.computer))) as {
      device: { id: string };
    }
  ).device.id;

/** This device's session on the machine, as the profile keeps it. */
const deviceOf = async (kept: Profile) =>
  (
    JSON.parse(await kept.box.decrypt(readFileSync(kept.machine))) as {
      device: { id: string };
    }
  ).device.id;

describe("the app started again on a machine it was using", () => {
  it("F-003 F-104 over SSH held 110 s: the kept chat first, then the bot list, then the chat", async () => {
    const local = await thisMac();
    const box = await engineBox();
    await seedBox(box.owner);
    const fake = boxTransport(box);
    const kept = profile();
    const first = await host(local, kept, fake.transport);
    first.add("box");
    await until(first.client.store, (state) => state.connection.machine?.run?.status === "done");
    const key = await chatIn(first);
    await first.close();

    // Started again: its SSH connection held, then its list, then the chat's history.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    onTestFinished(() => void vi.useRealTimers());
    const ssh = Promise.withResolvers<void>();
    const bots = Promise.withResolvers<void>();
    const history = Promise.withResolvers<void>();
    const held: Transport = {
      ...fake.transport,
      run: async (...args) => (await ssh.promise, fake.transport.run(...args)),
    };
    const started = performance.now();
    const again = await host(
      local,
      kept,
      held,
      staggered({ bots: bots.promise, history: history.promise }),
    );
    const usable = ms(started);
    const seen = watch(again, key);
    const shown = again.client.state;
    expect(shown.connection.saved).toMatchObject({ tasks: [key] });
    expect(shown.connection.status).not.toBe("connected");
    expect(words(shown, key)).toEqual([QUESTION, "Hi"]);
    // A window opens what it had open.
    const window = again.session({});
    await window.apply({ type: "openSession", key });

    // 110 seconds on the clock with the first try still under way: the kept view stays.
    vi.setSystemTime(Date.now() + 110_000);
    await new Promise((done) => setTimeout(done, 50));
    expect(again.client.state.connection.saved).toBeDefined();
    expect(again.client.state.connection.wait?.failed).toBe(0);

    const answered = performance.now();
    ssh.resolve();
    await until(again.client.store, (state) => state.connection.status === "connected");
    expect(again.client.state.connection.saved).toMatchObject({ tasks: [key] });
    bots.resolve();
    // The list is the engine's own now; the chat is still the kept one.
    const listed = await until(again.client.store, (state) =>
      state.discovery.botsRead && state.connection.saved ? state : undefined,
    );
    expect(listed.connection.saved!.tasks).toEqual([key]);
    expect(words(listed, key)).toEqual([QUESTION, "Hi"]);
    history.resolve();
    const live = await until(
      again.client.store,
      (state) => state.connection.saved === undefined && state,
    );
    const liveAfter = ms(answered);
    expect(words(live, key)).toEqual([QUESTION, "Hi"]);
    seen.check();
    console.log(
      `relaunch over SSH held 110 s: first usable chat ${usable} ms; live answer 110 s + ${liveAfter} ms after the machine answered`,
    );
  });

  it("F-003 F-104 with instant answers, and over a setup code", async () => {
    // Over SSH, nothing held.
    const local = await thisMac();
    const box = await engineBox();
    await seedBox(box.owner);
    const fake = boxTransport(box);
    const kept = profile();
    const first = await host(local, kept, fake.transport);
    first.add("box");
    await until(first.client.store, (state) => state.connection.machine?.run?.status === "done");
    const key = await chatIn(first);
    await first.close();
    let started = performance.now();
    const again = await host(local, kept, fake.transport);
    const usable = ms(started);
    const seen = watch(again, key);
    expect(words(again.client.state, key)).toEqual([QUESTION, "Hi"]);
    await again.session({}).apply({ type: "openSession", key });
    await until(again.client.store, (state) => state.connection.saved === undefined);
    seen.check();
    console.log(
      `relaunch over SSH, instant: first usable chat ${usable} ms; live answer ${ms(started)} ms`,
    );

    // A computer paired by a setup code.
    const studio = await startEngine({
      home: join(tempDir("studio-"), "home"),
      ownerSecret: "owner-secret-4e2d-9b1c-7a3f-55aa",
      agents: agents(),
      env: {},
      computer: { host: "studio", os: "macOS 26.1", arch: "arm64" },
    });
    onTestFinished(() => studio.close());
    const owner = createEngineClient({
      credential: "owner-secret-4e2d-9b1c-7a3f-55aa",
      open: (url) => new WebSocket(url) as unknown as EngineSocket,
    });
    onTestFinished(() => owner.stop());
    void owner.connect({ url: `ws://127.0.0.1:${studio.port}/ws` });
    await until(owner.store, (state) => state.connection.status === "connected");
    await seedBox(owner);
    const paired = profile();
    // An app of its own, stopped as a quit stops it.
    const coded = await host(await thisMac(), paired, fake.transport);
    const { code } = (await owner.call("device.code.create", {})) as { code: string };
    expect(await coded.connect(engineLink(`127.0.0.1:${studio.port}`, code))).toEqual({
      kind: "connected",
    });
    const codeKey = await chatIn(coded);
    await coded.close();
    await coded.stop();
    const bots = Promise.withResolvers<void>();
    started = performance.now();
    const reopened = await host(local, paired, fake.transport, staggered({ bots: bots.promise }));
    const codeUsable = ms(started);
    expect(reopened.client.state.connection.saved).toMatchObject({ tasks: [codeKey] });
    expect(words(reopened.client.state, codeKey)).toEqual([QUESTION, "Hi"]);
    await reopened.session({}).apply({ type: "openSession", key: codeKey });
    const coding = watch(reopened, codeKey);
    bots.resolve();
    await until(reopened.client.store, (state) => state.connection.saved === undefined);
    coding.check();
    console.log(
      `relaunch over a setup code: first usable chat ${codeUsable} ms; live answer ${ms(started)} ms`,
    );
  });

  it("#3721: an offline background home reopens with only its sealed sidebar and no live actions", async () => {
    const local = await thisMac();
    const kept = profile();
    const other = await computerWith("Alder");
    const first = await host(local, kept, nowhere);
    await first.connect(await other.link());
    const key = await chatIn(first, "Alder");
    const remote = first.client.state.botHomeId!;
    await first.use("this");
    await first.close();
    other.owner.stop();
    await other.engine.close();
    const again = await host(local, kept, nowhere);
    const home = await until(again.client.store, (state) =>
      state.botHomes?.find((home) => home.id === remote && home.bots.length > 0),
    );
    expect(home).toMatchObject({ current: false, connected: false, bots: [{ name: "Alder" }] });
    expect(
      Object.values(home.tasksByBot)
        .flat()
        .find((task) => task.key === key),
    ).toMatchObject({
      sessionId: null,
      preview: null,
      status: "idle",
      unread: false,
    });
    expect(again.client.state.transcripts).toEqual({});
    expect(again.useBotHome(remote)).toBe(false);
    await again.forget(remote);
    expect(again.client.state.botHomes).toBeUndefined();
  });

  it("#4401: a computer added again whose bots aren't read in time is said to be added, still loading, and then connected with nothing pressed", async () => {
    const local = await thisMac();
    const kept = profile();
    const other = await computerWith("Alder");
    const first = await host(local, kept, nowhere);
    await first.connect(await other.link());
    await until(first.client.store, (state) => state.bots.length > 0);
    const homeId = first.client.state.botHomeId!;
    await first.use("this");
    await first.close();

    const bots = Promise.withResolvers<void>();
    const again = await host(
      local,
      kept,
      nowhere,
      staggered({ bots: bots.promise }),
      undefined,
      undefined,
      undefined,
      0,
    );
    const home = () => again.client.state.botHomes?.find((each) => each.id === homeId);
    await until(again.client.store, () => home()?.bots.length);
    expect(await again.connect(await other.link())).toEqual({
      kind: "added",
      name: "alder",
      homeId,
    });
    await until(again.client.store, () => home()?.connecting);
    expect(home()).toMatchObject({ connected: false, connecting: true });
    bots.resolve();
    await until(again.client.store, () => home()?.connected);
    expect(home()).not.toHaveProperty("connecting");
  });

  describe("setting up a computer that's already listed, still shown as it was last read", () => {
    const runEnded = (runtime: Host) =>
      until(runtime.client.store, (state) => {
        const run = state.connection.machine?.run;
        return run !== null && run !== undefined && run.status !== "running" && run;
      });

    /**
     * A machine over SSH kept by an earlier launch, not in use, then a launch that can't reach it
     * and shows its saved bots. `reachable` lets SSH through; its bot list waits for `bots`.
     */
    async function listedMachine(joinWaitMs?: number) {
      const local = await thisMac();
      const box = await engineBox();
      await seedBox(box.owner);
      const fake = boxTransport(box);
      const kept = profile();
      const first = await host(local, kept, fake.transport);
      first.add("box");
      expect((await runEnded(first)).status).toBe("done");
      await until(first.client.store, (state) => state.bots.length > 0);
      const id = first.client.state.botHomeId!;
      await first.use("this");
      await first.close();

      fake.say.down = true;
      const bots = Promise.withResolvers<void>();
      const again = await host(
        local,
        kept,
        fake.transport,
        staggered({ bots: bots.promise }),
        undefined,
        undefined,
        undefined,
        joinWaitMs,
      );
      await until(again.client.store, (state) =>
        state.botHomes?.some((home) => home.id === id && home.bots.length > 0),
      );
      fake.say.down = false;
      again.add("box");
      // Let in there, with its bots not read yet.
      await until(
        again.client.store,
        () => again.homeClients().get(id)?.state.connection.status === "connected",
      );
      // And what it keeps of that is written: only the switch is left.
      await again.written();
      await new Promise((done) => setTimeout(done, 0));
      return { again, id, bots };
    }

    it("#4082: over SSH, the setup ends opened, with that computer in use", async () => {
      const { again, id, bots } = await listedMachine();
      bots.resolve();
      const run = await runEnded(again);
      expect({ status: run.status, opened: run.opened }).toEqual({
        status: "done",
        opened: undefined,
      });
      expect(again.client.state.botHomeId).toBe(id);
    });

    it("#4082: over SSH, a computer whose bots are never read is still said not to have opened", async () => {
      const { again, id } = await listedMachine(1_500);
      expect(await runEnded(again)).toMatchObject({ status: "done", opened: false });
      expect(again.client.state.botHomeId).not.toBe(id);
    });

    it("#4082: a quit doesn't wait for that computer's bots", async () => {
      const { again } = await listedMachine(600_000);
      await again.close();
      expect(again.closed).toBe(true);
    });

    it("#4082: a fresh setup code for the computer in use answers at once, before its new connection is let in", async () => {
      const local = await thisMac();
      const studio = await computerWith("Alder");
      const ssh = boxTransport(await engineBox()).transport;
      const welcome = Promise.withResolvers<void>();
      const held = staggered({ welcome: welcome.promise });
      let sockets = 0;
      let heldFrom = Infinity;
      const runtime = await host(local, profile(), ssh, (socket) =>
        ++sockets >= heldFrom ? held(socket) : socket,
      );
      expect(await runtime.connect(await studio.link())).toEqual({ kind: "connected" });
      await until(runtime.client.store, (state) => state.bots.some((bot) => bot.name === "Alder"));
      const before = runtime.client.state.botHomeId!;

      // The code is redeemed on the next connection. The one after it, the entry's own, hears nothing.
      heldFrom = sockets + 2;
      const late = new Promise((done) => setTimeout(() => done("still waiting"), 3_000));
      expect(await Promise.race([runtime.connect(await studio.link()), late])).toEqual({
        kind: "connected",
      });
      expect([...runtime.pairings().keys()]).toEqual([before]);
      expect(runtime.client.state.botHomeId).toBe(before);
      expect(runtime.homeClients().get(before)?.state.connection.status).not.toBe("connected");
      welcome.resolve();
      await until(runtime.client.store, (state) => state.bots.some((bot) => bot.name === "Alder"));
    });

    it("#4082: with a setup code, the setup ends opened, with that computer in use", async () => {
      const local = await thisMac();
      const box = await engineBox();
      await seedBox(box.owner);
      const fake = boxTransport(box);
      const kept = profile();
      const studio = await computerWith("Alder");
      const first = await host(local, kept, fake.transport);
      expect(await first.connect(await studio.link())).toEqual({ kind: "connected" });
      await until(first.client.store, (state) => state.bots.some((bot) => bot.name === "Alder"));
      const before = first.client.state.botHomeId!;
      // Another computer is in use when the app quits.
      first.add("box");
      expect((await runEnded(first)).status).toBe("done");
      await first.close();

      const bots = Promise.withResolvers<void>();
      const again = await host(local, kept, fake.transport, staggered({ bots: bots.promise }));
      await until(again.client.store, (state) =>
        state.botHomes?.some((home) => home.id === before && home.bots.length > 0),
      );
      expect(again.client.state.botHomeId).not.toBe(before);
      const session = again.pairings().get(before);
      const adding = again.connect(await studio.link());
      // Let in there on its new session, with its bots not read yet: it opens once they are.
      await until(
        again.client.store,
        () =>
          again.pairings().get(before) !== session &&
          again.homeClients().get(before)?.state.connection.status === "connected",
      );
      expect(again.client.state.botHomeId).not.toBe(before);
      bots.resolve();
      expect(await adding).toEqual({ kind: "connected" });
      expect([...again.pairings().keys()]).toEqual([before]);
      expect(again.client.state.botHomeId).toBe(before);
      await until(again.client.store, (state) => state.bots.some((bot) => bot.name === "Alder"));
    });
  });

  it("F-104 with many large kept chats, reads only the one it opens", async () => {
    const local = await thisMac();
    const box = await engineBox();
    await seedBox(box.owner);
    const fake = boxTransport(box);
    const kept = profile();
    const first = await host(local, kept, fake.transport);
    first.add("box");
    await until(first.client.store, (state) => state.connection.machine?.run?.status === "done");
    const key = await chatIn(first);
    // Thirty more chats of a full window each, kept for the same machine and engine, once the app
    // that kept the first has quit: one writer at a time, as in one app.
    const state = first.client.state;
    await first.close();
    const big = "x".repeat(1_000_000);
    const many = Object.fromEntries(
      Array.from({ length: 30 }, (_, at) => [
        `big-${at}`,
        {
          ...state.transcripts[key]!,
          sessionKey: `big-${at}`,
          items: [
            {
              id: `u${at}`,
              role: "user" as const,
              timestamp: 1,
              blocks: [{ kind: "text" as const, text: "Long one" }],
              model: null,
            },
            {
              id: `a${at}`,
              role: "assistant" as const,
              timestamp: 2,
              blocks: [{ kind: "text" as const, text: big }],
              model: null,
            },
          ],
        },
      ]),
    );
    const botId = state.bots.find((bot) => bot.name === "Ada")!.id;
    const filler = savedViews(kept.views, kept.box, { writeMs: 5 });
    filler.keep(
      {
        kind: "machine",
        device: (
          JSON.parse(await kept.box.decrypt(readFileSync(kept.machine))) as {
            device: { id: string };
          }
        ).device.id,
      },
      {
        ...state,
        tasksByBot: {
          ...state.tasksByBot,
          [botId]: [
            ...state.tasksByBot[botId]!,
            ...Object.keys(many).map((each) => ({
              ...state.tasksByBot[botId]![0]!,
              key: each,
              isMain: false,
            })),
          ],
        },
        transcripts: { ...state.transcripts, ...many },
      },
      key,
    );
    await filler.flush();
    const opened = vi.spyOn(kept.box, "decrypt");
    const started = performance.now();
    const again = await host(local, kept, fake.transport);
    const usable = ms(started);
    expect(words(again.client.state, key)).toEqual([QUESTION, "Hi"]);
    // This device's session, the sidebar and the chat: nothing of the other chats.
    expect(opened).toHaveBeenCalledTimes(3);
    await again.session({}).apply({ type: "openSession", key });
    await until(again.client.store, (state) => state.connection.saved === undefined);
    console.log(
      `relaunch with 30 kept chats of 1 MB: first usable chat ${usable} ms; live answer ${ms(started)} ms`,
    );
  });

  it("F-287 holds the open chat with no kept words until its history answers, past the bot list", async () => {
    const local = await thisMac();
    const box = await engineBox();
    await seedBox(box.owner);
    const fake = boxTransport(box);
    const kept = profile();
    const first = await host(local, kept, fake.transport);
    first.add("box");
    await until(first.client.store, (state) => state.connection.machine?.run?.status === "done");
    const key = await chatIn(first);
    await first.close();
    // The sidebar kept, the chat's words not.
    const folder = join(kept.views, pairingId({ kind: "machine", device: await deviceOf(kept) }));
    for (const name of readdirSync(folder)) if (name !== "sidebar") rmSync(join(folder, name));
    const bots = Promise.withResolvers<void>();
    const history = Promise.withResolvers<void>();
    const again = await host(
      local,
      kept,
      fake.transport,
      staggered({ bots: bots.promise, history: history.promise }),
    );
    expect(again.client.state.connection.saved).toMatchObject({ tasks: [key] });
    expect(again.client.state.transcripts[key]?.items ?? []).toEqual([]);
    await again.session({}).apply({ type: "openSession", key });
    bots.resolve();
    const listed = await until(again.client.store, (state) =>
      state.discovery.botsRead && state.connection.status === "connected" ? state : undefined,
    );
    // The list is live; the chat is held for its own history.
    expect(listed.connection.saved).toMatchObject({ tasks: [key] });
    await new Promise((done) => setTimeout(done, 100));
    expect(again.client.state.connection.saved).toMatchObject({ tasks: [key] });
    history.resolve();
    const live = await until(again.client.store, (state) =>
      state.connection.saved === undefined ? state : undefined,
    );
    expect(words(live, key)).toEqual([QUESTION, "Hi"]);
  });

  it("F-287 lets a task opened before the kept one answered go live on its own answer", async () => {
    const local = await thisMac();
    const box = await engineBox();
    await seedBox(box.owner);
    const fake = boxTransport(box);
    const kept = profile();
    const first = await host(local, kept, fake.transport);
    first.add("box");
    await until(first.client.store, (state) => state.connection.machine?.run?.status === "done");
    const other = await chatIn(first);
    const key = await chatIn(first);
    expect(key).not.toBe(other);
    await first.close();
    const bots = Promise.withResolvers<void>();
    const history = Promise.withResolvers<void>();
    const again = await host(
      local,
      kept,
      fake.transport,
      staggered({ bots: bots.promise, history: history.promise }),
    );
    expect(again.client.state.connection.saved).toMatchObject({ tasks: [key] });
    // The window leaves the kept chat for another before either answered.
    const window = again.session({});
    await window.apply({ type: "openSession", key });
    await window.apply({ type: "closeSession", key });
    await window.apply({ type: "openSession", key: other });
    expect(again.client.state.connection.saved).toMatchObject({ tasks: [] });
    // The list: nothing held any more, the history still on its way.
    bots.resolve();
    await until(again.client.store, (state) => state.connection.saved === undefined);
    expect(again.client.state.transcripts[other]?.status ?? "loading").toBe("loading");
    history.resolve();
    const live = await until(again.client.store, (state) =>
      state.transcripts[other]?.status === "ready" ? state : undefined,
    );
    expect(words(live, other)).toEqual([QUESTION, "Hi"]);
  });

  it("closes the machine's forward at a quit without waiting for a slow write of its view", async () => {
    const local = await thisMac();
    const box = await engineBox();
    await seedBox(box.owner);
    const fake = boxTransport(box);
    const kept = profile();
    const slow = Promise.withResolvers<void>();
    const views = savedViews(kept.views, kept.box, { writeMs: 5 });
    const first = await host(local, kept, fake.transport, undefined, kept.box, {
      ...views,
      flush: () => slow.promise.then(() => views.flush()),
    });
    first.add("box");
    await until(first.client.store, (state) => state.connection.machine?.run?.status === "done");
    await until(first.client.store, (state) => state.connection.status === "connected");
    const closed = first.close();
    // The forward goes at once; the quit waits for the write, which still lands.
    await expect.poll(() => fake.calls.includes("close")).toBe(true);
    slow.resolve();
    await closed;
  });

  it("#3461: a preview reads a remote chat without saving it until a window opens it", async () => {
    const local = await thisMac();
    const box = await engineBox();
    await seedBox(box.owner);
    const fake = boxTransport(box);
    const kept = profile();
    const first = await host(local, kept, fake.transport);
    first.add("box");
    await until(first.client.store, (state) => state.connection.machine?.run?.status === "done");
    const other = await chatIn(first);
    const key = await chatIn(first);
    await first.close();
    const folder = join(kept.views, pairingId({ kind: "machine", device: await deviceOf(kept) }));
    const chats = () => readdirSync(folder).filter((name) => name !== "sidebar");
    // Start again with only the sidebar. Both chats will have to come over the wire.
    for (const name of chats()) rmSync(join(folder, name));
    const views = savedViews(kept.views, kept.box);
    const again = await host(local, kept, fake.transport, undefined, kept.box, views);
    const window = again.session({});
    await window.apply({ type: "openSession", key });
    await until(again.client.store, (state) => state.transcripts[key]?.status === "ready");
    await views.flush();
    const before = chats();
    expect(before).toHaveLength(1);
    await window.apply({ type: "openSession", key: other, preview: true });
    await until(again.client.store, (state) => state.transcripts[other]?.status === "ready");
    expect(words(again.client.state, other)).toEqual([QUESTION, "Hi"]);
    await views.flush();
    expect(chats()).toEqual(before);
    await window.apply({ type: "openSession", key: other });
    await views.flush();
    expect(chats()).toHaveLength(2);
  });

  it("F-287 keeps a result Search previews from taking the held chat's place, and keeps one accepted", async () => {
    const local = await thisMac();
    const box = await engineBox();
    await seedBox(box.owner);
    const fake = boxTransport(box);
    const kept = profile();
    const first = await host(local, kept, fake.transport);
    first.add("box");
    await until(first.client.store, (state) => state.connection.machine?.run?.status === "done");
    const other = await chatIn(first);
    const key = await chatIn(first);
    await first.close();
    const bots = Promise.withResolvers<void>();
    const history = Promise.withResolvers<void>();
    const again = await host(
      local,
      kept,
      fake.transport,
      staggered({ bots: bots.promise, history: history.promise }),
    );
    const window = again.session({});
    await window.apply({ type: "openSession", key });
    // Search's preview of another task, opened and left.
    await window.apply({ type: "openSession", key: other, preview: true });
    expect(again.client.state.connection.saved).toMatchObject({ tasks: [key] });
    bots.resolve();
    await until(again.client.store, (state) => Boolean(state.discovery.botsRead));
    // Cancelled: the kept chat stays the held one.
    await window.apply({ type: "closeSession", key: other });
    expect(again.client.state.connection.saved).toMatchObject({ tasks: [key] });
    expect(words(again.client.state, key)).toEqual([QUESTION, "Hi"]);
    history.resolve();
    await until(again.client.store, (state) => state.connection.saved === undefined);
    await again.close();
    let view = await savedViews(kept.views, kept.box).load({
      kind: "machine",
      device: await deviceOf(kept),
    });
    expect(view!.selected).toBe(key);
    // Accepted: Search's preview, then the chat's own open of it, the last one left. It is the
    // window's open task, and the one kept as open.
    const later = await host(local, kept, fake.transport);
    const shown = later.session({});
    await shown.apply({ type: "openSession", key });
    await until(later.client.store, (state) => state.connection.saved === undefined);
    await shown.apply({ type: "openSession", key: other, preview: true });
    await shown.apply({ type: "openSession", key: other });
    await shown.apply({ type: "closeSession", key });
    await until(later.client.store, (state) => state.transcripts[other]?.status === "ready");
    await later.close();
    view = await savedViews(kept.views, kept.box).load({
      kind: "machine",
      device: await deviceOf(kept),
    });
    expect(view!.selected).toBe(other);
    expect(view!.chat!.sessionKey).toBe(other);
  });

  it("F-287 lets the held chat go once no window has it open", async () => {
    const local = await thisMac();
    const box = await engineBox();
    await seedBox(box.owner);
    const fake = boxTransport(box);
    const kept = profile();
    const first = await host(local, kept, fake.transport);
    first.add("box");
    await until(first.client.store, (state) => state.connection.machine?.run?.status === "done");
    const key = await chatIn(first);
    await first.close();
    const bots = Promise.withResolvers<void>();
    const history = Promise.withResolvers<void>();
    onTestFinished(() => history.resolve());
    const again = await host(
      local,
      kept,
      fake.transport,
      staggered({ bots: bots.promise, history: history.promise }),
    );
    const window = again.session({});
    await window.apply({ type: "openSession", key });
    // The window leaves the chat for no other, before its history answered: nothing waits on it.
    await window.apply({ type: "closeSession", key });
    expect(again.client.state.connection.saved).toMatchObject({ tasks: [] });
    bots.resolve();
    await until(again.client.store, (state) => state.connection.saved === undefined);
  });

  it("#3990: forgets the place of a task gone from the engine's list, never of one still listed, an archived one a window shows, or one missing only from the saved view's part of it", async () => {
    const local = await thisMac();
    const box = await engineBox();
    await seedBox(box.owner);
    const fake = boxTransport(box);
    const kept = profile();
    // The reading places a host keeps, as it hands them to its views.
    let places: ReadonlyMap<string, unknown> = new Map();
    const watched = (): SavedViews => {
      const views = savedViews(kept.views, kept.box, { writeMs: 5 });
      return {
        ...views,
        keep: (pairing, state, selected, held, opened) => {
          places = held!;
          views.keep(pairing, state, selected, held, opened);
        },
      };
    };
    const first = await host(local, kept, fake.transport, undefined, kept.box, watched());
    first.add("box");
    await until(first.client.store, (state) => state.connection.machine?.run?.status === "done");
    const stays = await chatIn(first);
    const window = first.session({});
    const botId = first.client.state.bots.find((bot) => bot.name === "Ada")!.id;
    const { key: gone } = await window.apply({ type: "newTask", botId, label: null });
    const { key: archived } = await window.apply({ type: "newTask", botId, label: null });
    const listed = (state: ClawtrateState, key: string) =>
      Object.values(state.tasksByBot).some((tasks) => tasks.some((task) => task.key === key));
    await until(first.client.store, (state) => listed(state, gone) && listed(state, archived));
    for (const key of [stays, gone, archived])
      await window.apply({ type: "keepPlace", key, item: null, offset: 0 });
    expect([...places.keys()].sort()).toEqual([stays, gone, archived].sort());
    // The archived chat stays open in the window; the deleted one is open in none.
    await window.apply({ type: "openSession", key: archived });
    const { gatewayId, target } = first.client.state.connection;
    const stamp = { gatewayId, target };
    await window.apply({ type: "archiveTask", key: archived, stop: false, stamp });
    await window.apply({ type: "deleteTask", key: gone, stamp });
    await until(first.client.store, (state) => !listed(state, gone) && !listed(state, archived));
    expect([...places.keys()].sort()).toEqual([stays, archived].sort());
    await window.apply({ type: "openSession", key: stays });
    await first.close();

    // Started again with the engine's list held back: the place the saved view restores stays.
    places = new Map();
    const bots = Promise.withResolvers<void>();
    onTestFinished(() => bots.resolve());
    const again = await host(
      local,
      kept,
      fake.transport,
      staggered({ bots: bots.promise }),
      kept.box,
      watched(),
    );
    await until(again.client.store, (state) => state.connection.status === "connected");
    await expect.poll(() => [...places.keys()]).toEqual([stays]);
    expect(again.client.state.connection.saved).toBeDefined();
    bots.resolve();
    await until(again.client.store, (state) => state.discovery.tasksRead !== null);
    expect([...places.keys()]).toEqual([stays]);
  });

  it("F-150 never keeps this Mac's or another computer's view as a computer paired meanwhile", async () => {
    const local = await thisMac();
    await seedHere(local, "Mia");
    const a = await computerWith("Alder");
    const b = await computerWith("Birch");
    const answers = Promise.withResolvers<void>();
    onTestFinished(() => answers.resolve());
    // This Mac, then B paired while its record's save is held and this Mac changes meanwhile.
    for (const before of ["this Mac", "A"] as const) {
      const kept = profile();
      const paused = pausedStore(kept);
      const held = staggered({ bots: answers.promise, history: answers.promise });
      if (before === "A") {
        // A in use, its chat open and its view kept.
        const live = await host(local, kept, nowhere, undefined, kept.box, undefined, paused.store);
        expect(await live.connect(await a.link())).toEqual({ kind: "connected" });
        await chatIn(live, "Alder");
        await live.close();
        const device = await computerDevice(kept);
        const view = await savedViews(kept.views, kept.box).load({ kind: "computer", device });
        expect(view!.bots.map((bot) => bot.name)).toEqual(["Alder"]);
      }
      const app = await host(local, kept, nowhere, held, kept.box, undefined, paused.store);
      paused.pause();
      const connecting = app.connect(await b.link());
      await paused.held.saving.promise;
      // Meanwhile this Mac's bots change, and A's.
      await seedHere(local, `Basil ${before === "A" ? 2 : 1}`);
      if (before === "A") await seedBox(a.owner, "Aspen");
      await new Promise((done) => setTimeout(done, 50));
      paused.held.release.resolve();
      expect(await connecting).toEqual({ kind: "connected" });
      await app.close();
      // B never answered: it has no record, so nothing of this Mac's or A's.
      const device = await computerDevice(kept);
      expect(await savedViews(kept.views, kept.box).load({ kind: "computer", device })).toBeNull();
      // Started again with B still not answering: no one else's bots or chats.
      const again = await host(local, kept, nowhere, held);
      expect(again.client.state.connection.saved).toBeUndefined();
      expect(again.client.state.bots).toEqual([]);
      expect(Object.keys(again.client.state.transcripts)).toEqual([]);
    }
  });

  it("F-150 shows no kept view without secure storage, or after Forget", async () => {
    const local = await thisMac();
    const box = await engineBox();
    await seedBox(box.owner);
    const fake = boxTransport(box);
    const kept = profile();
    const first = await host(local, kept, fake.transport);
    first.add("box");
    await until(first.client.store, (state) => state.connection.machine?.run?.status === "done");
    const key = await chatIn(first);
    await first.close();
    // Without secure storage, nothing kept is read: the loader's path, its wait and all.
    const ssh = Promise.withResolvers<void>();
    onTestFinished(() => ssh.resolve());
    const held: Transport = {
      ...fake.transport,
      run: async (...args) => (await ssh.promise, fake.transport.run(...args)),
    };
    const unsealed = await host(local, { ...kept, box: testBox() }, held, undefined, null);
    expect(unsealed.client.state.connection.saved).toBeUndefined();
    expect(unsealed.client.state.bots).toEqual([]);
    await unsealed.close();
    // Kept, then Forget: gone, and not back on the next start.
    const again = await host(local, kept, fake.transport);
    expect(words(again.client.state, key)).toEqual([QUESTION, "Hi"]);
    await until(again.client.store, (state) => state.connection.status === "connected");
    await again.forgetHere();
    await again.close();
    const after = await host(local, kept, fake.transport);
    expect(after.client.state.connection.saved).toBeUndefined();
    expect(after.client.state.transcripts[key]).toBeUndefined();
    expect(after.client.state.bots.map((bot) => bot.name)).not.toContain("Ada");
  });
});

/**
 * A stand-in for Electron's safeStorage on Windows: it seals with a key of the profile's own, so
 * what it seals isn't the text, and refuses what another key sealed, as AES-GCM does. `available`
 * false is secure storage away; `failing`, a seal refused. The backend is a Linux question, never
 * asked on Windows.
 */
function windowsSafeStorage() {
  const key = randomBytes(32);
  const mark = key.subarray(0, 4);
  const xor = (data: Uint8Array) => Buffer.from(data.map((byte, at) => byte ^ key[at % 32]!));
  const storage = {
    available: true,
    failing: false,
    isAsyncEncryptionAvailable: async () => storage.available,
    encryptStringAsync: async (text: string) => {
      if (storage.failing) throw new Error("Encryption failed.");
      return Buffer.concat([mark, xor(Buffer.from(text, "utf8"))]);
    },
    decryptStringAsync: async (data: Buffer) => {
      if (!data.subarray(0, 4).equals(mark)) throw new Error("Decryption failed.");
      return { result: xor(data.subarray(4)).toString("utf8") };
    },
    getSelectedStorageBackend: (): string => {
      throw new Error("Linux only.");
    },
  };
  return storage;
}

/** The profile of a person's own launch on Windows, sealed by the box main makes for it. */
function windowsProfile(storage: SafeStorageLike): Profile {
  const launch = resolveSetupLaunch({
    packaged: true,
    env: {},
    switches: () => false,
    switchValue: () => "",
    context: { platform: "win32", home: null, uid: null },
  });
  expect(usesSecureStorage(launch, "win32", null)).toBe(true);
  return { ...profile(), box: safeStorageBox(storage, "win32") };
}

/** Every file in the profile: none holds a kept token or a chat's words in plain text. */
function expectNothingPlain(kept: Profile, words: string[]) {
  const dir = dirname(kept.computer);
  const forms = words.flatMap((each) => [Buffer.from(each), Buffer.from(each, "utf16le")]);
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const bytes = readFileSync(join(entry.parentPath, entry.name));
    for (const form of forms) expect(bytes.includes(form), entry.name).toBe(false);
  }
}

/** The tokens of the computers the profile keeps. */
const keptTokens = async (kept: Profile) =>
  listOf(JSON.parse(await kept.box.decrypt(readFileSync(kept.computer))) as Computers).map(
    (each) => each.device.token,
  );

/** The sessions of the computers the profile keeps: each one's device id and token. */
const keptDevices = async (kept: Profile) =>
  listOf(JSON.parse(await kept.box.decrypt(readFileSync(kept.computer))) as Computers).map(
    ({ device }) => ({ id: device.id, token: device.token }),
  );

/**
 * Alder and Birch paired by code on `kept`, a chat kept of each, then a quit: their engines, their
 * homes here, the device id of this app's session on each, and where Birch's view is kept.
 */
async function pairedTwo(local: Awaited<ReturnType<typeof thisMac>>, kept: Profile) {
  const alder = await computerWith("Alder");
  const birch = await computerWith("Birch");
  const first = await host(local, kept, nowhere, undefined, kept.box);
  expect(await first.connect(await alder.link())).toEqual({ kind: "connected" });
  await chatIn(first, "Alder");
  const a = first.client.state.botHomeId!;
  expect(await first.connect(await birch.link())).toEqual({ kind: "connected" });
  await chatIn(first, "Birch");
  const b = first.client.state.botHomeId!;
  await first.close();
  const [onAlder] = await alder.devices();
  const [onBirch] = await birch.devices();
  const birchView = join(kept.views, pairingId({ kind: "computer", device: onBirch! }));
  expect(existsSync(birchView)).toBe(true);
  return { alder, birch, a, b, onAlder: onAlder!, onBirch: onBirch!, birchView };
}

/**
 * The sessions the stopped engine at `home` lets in, from its own record: each one's id, scopes,
 * token hash and whether it was claimed.
 */
function grantsAt(home: string) {
  const record = new DatabaseSync(join(home, "record.sqlite"));
  try {
    return record
      .prepare("SELECT id, scopes_json, token_hash, claimed FROM devices ORDER BY id")
      .all();
  } finally {
    record.close();
  }
}

/** The ids of the homes the app lists. */
const homeIds = (runtime: Host) => runtime.client.state.botHomes?.map((home) => home.id) ?? [];

/** The homes listed with `ids`, once each is there with its bots; none of the others. */
const homesOf = (runtime: Host, ids: string[]) =>
  until(runtime.client.store, (state) => {
    const homes = ids.map((id) => state.botHomes?.find((home) => home.id === id));
    return homes.every((home) => home && home.bots.length > 0) && (homes as BotHome[]);
  });

/** Each home's bots by name and its tasks' keys. */
const sidebarOf = (home: BotHome) => ({
  bots: home.bots.map((bot) => bot.name),
  tasks: Object.values(home.tasksByBot)
    .flat()
    .map((task) => task.key),
});

describe("#654: a person's own launch on Windows", () => {
  it("keeps two computers paired by code through a quit: each reopens offline with only its own bots and tasks, and both connect again", async () => {
    const local = await thisMac();
    const kept = windowsProfile(windowsSafeStorage());
    const alder = await computerWith("Alder");
    const birch = await computerWith("Birch");
    const first = await host(local, kept, nowhere, undefined, kept.box);
    expect(await first.connect(await alder.link())).toEqual({ kind: "connected" });
    const inAlder = await chatIn(first, "Alder");
    const a = first.client.state.botHomeId!;
    const [onAlder] = await alder.devices();
    expect(await first.connect(await birch.link())).toEqual({ kind: "connected" });
    const inBirch = await chatIn(first, "Birch");
    const b = first.client.state.botHomeId!;
    expect(b).not.toBe(a);
    // Adding Birch left Alder's session there as it was.
    expect(await alder.devices()).toEqual([onAlder]);
    const [onBirch] = await birch.devices();
    await first.close();
    const tokens = await keptTokens(kept);
    expect(tokens).toHaveLength(2);
    expectNothingPlain(kept, [...tokens, QUESTION]);

    // Both computers away: the app opens with both listed, each with only its own.
    for (const each of [alder, birch]) {
      each.owner.stop();
      await each.engine.close();
    }
    const again = await host(local, kept, nowhere, undefined, kept.box);
    const [offA, offB] = await homesOf(again, [a, b]);
    expect([offA, offB].map((home) => home!.connected)).toEqual([false, false]);
    for (const [home, bot, own, other] of [
      [offA!, "Alder", inAlder, inBirch],
      [offB!, "Birch", inBirch, inAlder],
    ] as const) {
      const { bots, tasks } = sidebarOf(home);
      expect(bots).toEqual([bot]);
      expect(tasks).toContain(own);
      expect(tasks).not.toContain(other);
    }

    // Back one at a time: each connects on the session it had and lists only its own, while the
    // other stays as it was kept.
    const alderBack = await computerWith("Alder", { home: alder.home, port: alder.engine.port });
    await again.retryBotHome(a);
    const [onlyA, stillB] = await until(again.client.store, (state) => {
      const found = [a, b].map((id) => state.botHomes?.find((home) => home.id === id));
      return found[0]?.connected && found[0].bots.length > 0 && found;
    });
    expect(onlyA!.bots.map((bot) => bot.name)).toEqual(["Alder"]);
    expect(stillB!.connected).toBe(false);
    expect(sidebarOf(stillB!).bots).toEqual(["Birch"]);
    expect(sidebarOf(stillB!).tasks).toContain(inBirch);
    expect(await alderBack.devices()).toEqual([onAlder]);

    const birchBack = await computerWith("Birch", { home: birch.home, port: birch.engine.port });
    await again.retryBotHome(b);
    const homes = await until(again.client.store, (state) => {
      const found = [a, b].map((id) => state.botHomes?.find((home) => home.id === id));
      return found.every((home) => home?.connected && home.bots.length > 0) && found;
    });
    expect(homes.map((home) => home!.bots.map((bot) => bot.name))).toEqual([["Alder"], ["Birch"]]);
    expect(await alderBack.devices()).toEqual([onAlder]);
    expect(await birchBack.devices()).toEqual([onBirch]);
    await again.close();
    expectNothingPlain(kept, [...tokens, QUESTION]);
  });

  it("adding a third and removing the second keeps the first and third, the second gone for good; a failed seal or secure storage away keeps the list as it was", async () => {
    const local = await thisMac();
    const storage = windowsSafeStorage();
    const kept = windowsProfile(storage);
    const alder = await computerWith("Alder");
    const birch = await computerWith("Birch");
    const cedar = await computerWith("Cedar");
    const first = await host(local, kept, nowhere, undefined, kept.box);
    expect(await first.connect(await alder.link())).toEqual({ kind: "connected" });
    const a = first.client.state.botHomeId!;
    expect(await first.connect(await birch.link())).toEqual({ kind: "connected" });
    const b = first.client.state.botHomeId!;
    await first.close();

    const second = await host(local, kept, nowhere, undefined, kept.box);
    await homesOf(second, [a, b]);
    expect(await second.connect(await cedar.link())).toEqual({ kind: "connected" });
    const c = second.client.state.botHomeId!;
    await second.forget(b);
    expect(await birch.devices()).toEqual([]);
    expect(await alder.devices()).toHaveLength(1);
    await second.close();
    const listed = readFileSync(kept.computer);
    const tokens = await keptTokens(kept);
    expect(tokens).toHaveLength(2);

    // A seal refused: a new pairing fails and is ended there, a removal changes nothing.
    storage.failing = true;
    const dawn = await computerWith("Dawn");
    const third = await host(local, kept, nowhere, undefined, kept.box);
    await homesOf(third, [a, c]);
    expect(await third.connect(await dawn.link())).toMatchObject({ kind: "failed" });
    expect(await dawn.devices()).toEqual([]);
    expect(await third.forget(a)).toEqual(SAVE_FAILED);
    expect(await alder.devices()).toHaveLength(1);
    await third.close();
    expect(readFileSync(kept.computer).equals(listed)).toBe(true);

    // Secure storage away: the computers the file keeps aren't listed, so none of them can be
    // removed; a pairing lasts only while the app runs, and the file is as it was.
    storage.failing = false;
    storage.available = false;
    const fourth = await host(local, kept, nowhere, undefined, kept.box);
    expect(await fourth.connect(await dawn.link())).toEqual({ kind: "connected" });
    const d = fourth.client.state.botHomeId!;
    expect(await fourth.forget(a)).toEqual(NOT_FOUND);
    expect(await alder.devices()).toHaveLength(1);
    await fourth.close();
    expect(readFileSync(kept.computer).equals(listed)).toBe(true);
    // Dawn still lets that session in after the quit, and nothing here keeps a record to end it.
    expect(await dawn.devices()).toHaveLength(1);

    storage.available = true;
    const fifth = await host(local, kept, nowhere, undefined, kept.box);
    await until(fifth.client.store, (state) =>
      [a, c].every((id) => state.botHomes?.some((home) => home.id === id && home.connected)),
    );
    const ids = fifth.client.state.botHomes!.map((home) => home.id);
    expect(ids).not.toContain(b);
    expect(ids).not.toContain(d);
    expect(await dawn.devices()).toHaveLength(1);
    await fifth.close();
    expectNothingPlain(kept, tokens);
  });

  it("secure storage gone while the app runs: removing a computer the file keeps says it failed and changes nothing, here or there; once it is back, the removal lands", async () => {
    const local = await thisMac();
    const storage = windowsSafeStorage();
    const kept = windowsProfile(storage);
    const { alder, birch, a, b, onAlder, onBirch } = await pairedTwo(local, kept);
    const before = await keptDevices(kept);
    const listed = readFileSync(kept.computer);

    const second = await host(local, kept, nowhere, undefined, kept.box);
    await homesOf(second, [a, b]);
    storage.available = false;
    expect(await second.forget(b)).toEqual(SAVE_FAILED);
    expect(readFileSync(kept.computer).equals(listed)).toBe(true);
    expect(await birch.devices()).toEqual([onBirch]);
    expect(await alder.devices()).toEqual([onAlder]);
    expect(homeIds(second)).toEqual(expect.arrayContaining([a, b]));

    storage.available = true;
    expect(await second.forget(b)).toEqual(REMOVED);
    expect(await birch.devices()).toEqual([]);
    expect(await alder.devices()).toEqual([onAlder]);
    expect(await keptDevices(kept)).toEqual(before.filter(({ id }) => id !== onBirch));
    await second.close();
  });

  it("a new key in place of a lost one: both lists stay sealed, pairing a computer again moves the computers' file aside unchanged, and the machines' file is never written", async () => {
    const local = await thisMac();
    const lost = windowsProfile(windowsSafeStorage());
    const { alder, birch, a, b, onAlder, onBirch } = await pairedTwo(local, lost);
    const machine: KeptMachine = {
      name: "studio",
      device: { id: randomUUID(), token: randomBytes(32).toString("hex") },
      current: false,
    };
    expect(await sealedMachineStore(lost.machine, lost.box).save(machine)).toBe(true);
    const computersFile = readFileSync(lost.computer);
    const machineFile = readFileSync(lost.machine);
    const tokens = [...(await keptTokens(lost)), machine.device.token];

    // The same folder with a key the old files weren't sealed with, as a launch makes one when
    // `Local State` holds none it can open.
    const kept = { ...lost, box: safeStorageBox(windowsSafeStorage(), "win32") };
    const cedar = await computerWith("Cedar");
    const second = await host(local, kept, nowhere, undefined, kept.box);
    expect(await second.connect(await cedar.link())).toEqual({ kind: "connected" });
    const c = second.client.state.botHomeId!;
    expect(homeIds(second)).not.toContain(a);
    expect(homeIds(second)).not.toContain(b);
    await second.close();
    const aside = () =>
      readdirSync(dirname(kept.computer)).filter((name) => name.includes(".unopened-"));
    expect(aside()).toEqual(["other-computer.unopened-1"]);
    expect(readFileSync(`${kept.computer}.unopened-1`).equals(computersFile)).toBe(true);
    expect(readFileSync(kept.machine).equals(machineFile)).toBe(true);
    expect((await keptDevices(kept)).map(({ id }) => id)).toEqual(await cedar.devices());
    // Nothing here can end the old sessions: their engines still let them in.
    expect(await alder.devices()).toEqual([onAlder]);
    expect(await birch.devices()).toEqual([onBirch]);

    // Started again: Cedar alone, and both old files as they were.
    const third = await host(local, kept, nowhere, undefined, kept.box);
    await homesOf(third, [c]);
    expect(homeIds(third)).not.toContain(a);
    expect(homeIds(third)).not.toContain(b);
    await third.close();
    expect(aside()).toEqual(["other-computer.unopened-1"]);
    expect(readFileSync(`${kept.computer}.unopened-1`).equals(computersFile)).toBe(true);
    expect(readFileSync(kept.machine).equals(machineFile)).toBe(true);
    expectNothingPlain(kept, [...tokens, QUESTION]);
  });

  it("a removal Windows refuses while another program holds the list's file says it failed and changes nothing; tried again once the file is let go, it lands and ends that session there", async () => {
    const local = await thisMac();
    const kept = windowsProfile(windowsSafeStorage());
    const { alder, birch, a, b, onAlder, onBirch, birchView } = await pairedTwo(local, kept);
    const before = await keptDevices(kept);
    const listed = readFileSync(kept.computer);

    const second = await host(local, kept, nowhere, undefined, kept.box);
    await homesOf(second, [a, b]);
    // Held: the new list can't take the old one's place.
    held.rename.add(kept.computer);
    expect(await second.forget(b)).toEqual(SAVE_FAILED);
    expect(held.refusals).toContain(kept.computer);
    expect(readFileSync(kept.computer).equals(listed)).toBe(true);
    expect(await birch.devices()).toEqual([onBirch]);
    expect(await alder.devices()).toEqual([onAlder]);
    expect(homeIds(second)).toEqual(expect.arrayContaining([a, b]));
    expect(existsSync(birchView)).toBe(true);

    // Let go: the same removal lands. Birch's session there ends and its view goes; Alder's stays.
    held.rename.clear();
    expect(await second.forget(b)).toEqual(REMOVED);
    expect(await birch.devices()).toEqual([]);
    expect(await alder.devices()).toEqual([onAlder]);
    expect(await keptDevices(kept)).toEqual(before.filter(({ id }) => id !== onBirch));
    await vi.waitFor(() => expect(existsSync(birchView)).toBe(false));
    await second.close();

    const third = await host(local, kept, nowhere, undefined, kept.box);
    await homesOf(third, [a]);
    expect(homeIds(third)).not.toContain(b);
    await third.close();
    expectNothingPlain(kept, [...before.map(({ token }) => token), QUESTION]);
  });

  it("the second computer removed while both are away: the first reopens offline and connects again on the session, engine id and grant it had, with only its own chats, and the second is never dialed again, its session there left as it was", async () => {
    const local = await thisMac();
    const kept = windowsProfile(windowsSafeStorage());
    // Every address the app dials, for computers and machines alike.
    const dialed: string[] = [];
    const hold = (socket: EngineSocket) => {
      dialed.push((socket as unknown as WebSocket).url);
      return socket;
    };
    const { alder, birch, a, b, onAlder, onBirch, birchView } = await pairedTwo(local, kept);
    const before = await keptDevices(kept);
    const words = [...before.map(({ token }) => token), QUESTION];
    // The list as this app wrote it: each computer's address, session, name and engine id.
    const sealed = listOf(
      JSON.parse(await kept.box.decrypt(readFileSync(kept.computer))) as Computers,
    );
    expect(sealed.map(({ device }) => device.id).sort()).toEqual([onAlder, onBirch].sort());
    expect(sealed.every(({ engineId }) => typeof engineId === "string" && engineId !== "")).toBe(
      true,
    );
    const alderBefore = sealed.find(({ device }) => device.id === onAlder)!;
    // The check below finds Birch's session while it is kept.
    const plainBefore = await kept.box.decrypt(readFileSync(kept.computer));
    expect(plainBefore.includes(onBirch)).toBe(true);
    for (const each of [alder, birch]) {
      each.owner.stop();
      await each.engine.close();
    }
    // What each engine lets in, from its own record: one session each, this app's.
    const [alderGrants, birchGrants] = [grantsAt(alder.home), grantsAt(birch.home)];
    expect(alderGrants.map(({ id }) => id)).toEqual([onAlder]);
    expect(birchGrants.map(({ id }) => id)).toEqual([onBirch]);

    // Both away. Each opens with only its own, and Birch is removed here.
    const second = await host(
      local,
      kept,
      nowhere,
      hold,
      kept.box,
      undefined,
      undefined,
      undefined,
      250,
    );
    const [offA, offB] = await homesOf(second, [a, b]);
    const [alderSidebar, birchSidebar] = [sidebarOf(offA!), sidebarOf(offB!)];
    expect(alderSidebar.bots).toEqual(["Alder"]);
    expect(birchSidebar.bots).toEqual(["Birch"]);
    expect(alderSidebar.tasks.some((task) => birchSidebar.tasks.includes(task))).toBe(false);
    expect(await second.forget(b)).toEqual(REMOVED);
    expect(homeIds(second)).not.toContain(b);
    expect(homeIds(second)).toContain(a);
    await vi.waitFor(() => expect(existsSync(birchView)).toBe(false));
    await second.close();
    // The removal may try to reach Birch to end its session there; nothing dials it after this.
    const removed = dialed.length;
    // Only Alder is kept, as it was written, and nothing kept names Birch's session.
    expect(await keptDevices(kept)).toEqual(before.filter(({ id }) => id !== onBirch));
    const plain = await kept.box.decrypt(readFileSync(kept.computer));
    expect(listOf(JSON.parse(plain) as Computers)).toEqual([alderBefore]);
    expect(plain.includes(onBirch)).toBe(false);
    expect(plain.includes(before.find(({ id }) => id === onBirch)!.token)).toBe(false);
    expect(readdirSync(dirname(kept.computer)).filter((name) => name.includes("."))).toEqual([]);

    // Started again, both still away: Alder alone, as it was kept.
    const third = await host(local, kept, nowhere, hold, kept.box);
    const [stillA] = await homesOf(third, [a]);
    expect(stillA!.connected).toBe(false);
    expect(sidebarOf(stillA!)).toEqual(alderSidebar);
    expect(homeIds(third)).not.toContain(b);

    // Both back. Alder connects again on its own session and lists only its own; Birch, which
    // nothing here keeps, is never dialed.
    const birchBack = await computerWith("Birch", { home: birch.home, port: birch.engine.port });
    const alderBack = await computerWith("Alder", { home: alder.home, port: alder.engine.port });
    const birchAt = `:${birch.engine.port}/`;
    const sinceRemoved = () => dialed.slice(removed);
    await third.retryBotHome(a);
    const [backA] = await until(third.client.store, (state) => {
      const home = state.botHomes?.find((each) => each.id === a);
      return home?.connected && home.bots.length > 0 && [home];
    });
    expect(backA!.bots.map((bot) => bot.name)).toEqual(["Alder"]);
    expect(sidebarOf(backA!).tasks).toEqual(expect.arrayContaining(alderSidebar.tasks));
    expect(sidebarOf(backA!).tasks.some((task) => birchSidebar.tasks.includes(task))).toBe(false);
    expect(homeIds(third)).not.toContain(b);
    expect(await alderBack.devices()).toEqual([onAlder]);
    await third.written();
    await third.close();
    expect(sinceRemoved().some((url) => url.includes(`:${alder.engine.port}/`))).toBe(true);
    expect(sinceRemoved().some((url) => url.includes(birchAt))).toBe(false);
    expect(await birchBack.devices()).toEqual([onBirch]);
    const onBirchThere = (await birchBack.owner.read("devices.list", {})) as {
      id: string;
      connected: boolean;
    }[];
    expect(onBirchThere).toEqual([expect.objectContaining({ id: onBirch, connected: false })]);
    // Connecting again kept Alder's entry, its engine id and session included, as it was.
    const reconnected = listOf(
      JSON.parse(await kept.box.decrypt(readFileSync(kept.computer))) as Computers,
    );
    expect(reconnected).toEqual([
      expect.objectContaining({
        host: alderBefore.host,
        device: alderBefore.device,
        engineId: alderBefore.engineId,
      }),
    ]);
    const listed = readFileSync(kept.computer);

    // Another start reads the same: Alder alone, and the read changes nothing.
    const fourth = await host(local, kept, nowhere, hold, kept.box);
    await homesOf(fourth, [a]);
    expect(homeIds(fourth)).not.toContain(b);
    await fourth.close();
    expect(readFileSync(kept.computer).equals(listed)).toBe(true);
    expect(sinceRemoved().some((url) => url.includes(birchAt))).toBe(false);
    expect(await birchBack.devices()).toEqual([onBirch]);
    // Each engine's record lets in the same session with the same scopes and token as before:
    // nothing was granted again on Alder, and nothing was revoked on Birch.
    for (const each of [alderBack, birchBack]) {
      each.owner.stop();
      await each.engine.close();
    }
    expect(grantsAt(alder.home)).toEqual(alderGrants);
    expect(grantsAt(birch.home)).toEqual(birchGrants);
    expectNothingPlain(kept, words);
  });

  it("a view the disk won't let go doesn't hold its computer's removal back: the computer is gone for good, and the view stays on disk, sealed and never read again", async () => {
    const local = await thisMac();
    const kept = windowsProfile(windowsSafeStorage());
    const { alder, birch, a, b, onAlder, birchView } = await pairedTwo(local, kept);
    const tokens = await keptTokens(kept);

    const second = await host(local, kept, nowhere, undefined, kept.box);
    await homesOf(second, [a, b]);
    held.rm.add(birchView);
    expect(await second.forget(b)).toEqual(REMOVED);
    expect(await birch.devices()).toEqual([]);
    expect(await alder.devices()).toEqual([onAlder]);
    await vi.waitFor(() => expect(held.refusals).toContain(birchView));
    await second.close();
    expect(existsSync(birchView)).toBe(true);

    // No list names Birch again, so nothing reads its view: only the views' size bound removes it.
    held.rm.clear();
    const third = await host(local, kept, nowhere, undefined, kept.box);
    await homesOf(third, [a]);
    expect(homeIds(third)).not.toContain(b);
    await third.close();
    expect(existsSync(birchView)).toBe(true);
    expectNothingPlain(kept, [...tokens, QUESTION]);
  });
});

/**
 * A stand-in for Electron's safeStorage on Linux, as Chromium answers there. With `keyring` on it
 * seals under `v11` with a key of the profile's own and opens only what that key sealed, as AES
 * does; with it off, the keyring away, it seals under `v10` with one fixed password and no error,
 * and opens anything under `v10`. `asked` has each call but the backend's, in order.
 */
function linuxSafeStorage(backend = "gnome_libsecret") {
  const key = randomBytes(32);
  const fixed = Buffer.alloc(32, 0x2a);
  const xor = (data: Uint8Array, by: Buffer) =>
    Buffer.from(data.map((byte, at) => byte ^ by[at % 32]!));
  const storage = {
    backend,
    keyring: true,
    asked: [] as string[],
    isAsyncEncryptionAvailable: async () => {
      storage.asked.push("available");
      return true;
    },
    encryptStringAsync: async (text: string) => {
      storage.asked.push("encrypt");
      const [tag, by] = storage.keyring ? ["v11", key] : ["v10", fixed];
      return Buffer.concat([Buffer.from(tag), by.subarray(0, 4), xor(Buffer.from(text), by)]);
    },
    decryptStringAsync: async (data: Buffer) => {
      storage.asked.push("decrypt");
      const by = data.subarray(0, 3).toString() === "v10" ? fixed : storage.keyring ? key : null;
      if (by === null || !data.subarray(3, 7).equals(by.subarray(0, 4)))
        throw new Error("Decryption failed.");
      return { result: xor(data.subarray(7), by).toString("utf8") };
    },
    getSelectedStorageBackend: () => storage.backend,
  };
  return storage;
}

/** The profile of a person's own launch on Linux, sealed by the box main makes for it. */
function linuxProfile(storage: SafeStorageLike) {
  const launch = resolveSetupLaunch({
    packaged: true,
    env: {},
    switches: () => false,
    switchValue: () => "",
    context: { platform: "linux", home: null, uid: null },
  });
  expect(usesSecureStorage(launch, "linux", null)).toBe(true);
  // Its own keyring, as Chromium picks it: nothing keeps it away.
  expect(passwordStoreFor(launch, "linux")).toBe(null);
  return { ...profile(), box: safeStorageBox(storage, "linux") };
}

/** Every file in the profile's folder, by its path there, but the views folder's version mark: that
 * holds the version number alone, which it checks here. */
const filesOf = (kept: Profile) => {
  const dir = dirname(kept.computer);
  const mark = join(kept.views, "version");
  const files = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
  if (files.includes(mark)) expect(readFileSync(mark, "utf8")).toBe(String(SAVED_VERSION));
  return files.filter((file) => file !== mark);
};

describe("#6985: a person's own launch on Linux", () => {
  it("#6985: with a keyring, two computers paired by code, their views and a machine reached over SSH outlast a quit, each sealed by the keyring, and a computer connects again on the session it had", async () => {
    const local = await thisMac();
    const storage = linuxSafeStorage();
    const kept = linuxProfile(storage);
    const { alder, birch, a, b, onAlder, onBirch } = await pairedTwo(local, kept);
    const tokens = await keptTokens(kept);
    expect(tokens).toHaveLength(2);
    // Every file is the keyring's: its tag says so, and none holds a token or a chat in plain text.
    expect(filesOf(kept).length).toBeGreaterThan(1);
    for (const file of filesOf(kept))
      expect(readFileSync(file).subarray(0, 3).toString()).toBe("v11");
    expectNothingPlain(kept, [...tokens, QUESTION]);

    // Both computers away: the app opens with both listed from their kept views, each its own.
    for (const each of [alder, birch]) {
      each.owner.stop();
      await each.engine.close();
    }
    const again = await host(
      local,
      kept,
      nowhere,
      undefined,
      kept.box,
      undefined,
      undefined,
      undefined,
      undefined,
      kept.box,
    );
    const [offA, offB] = await homesOf(again, [a, b]);
    expect([offA, offB].map((home) => home!.connected)).toEqual([false, false]);
    expect([sidebarOf(offA!).bots, sidebarOf(offB!).bots]).toEqual([["Alder"], ["Birch"]]);
    expect(again.client.state.noKeyring).toBeUndefined();

    // Alder back: it connects on the session it had, and Birch's is left as it was.
    const alderBack = await computerWith("Alder", { home: alder.home, port: alder.engine.port });
    await again.retryBotHome(a);
    const [backA] = await until(again.client.store, (state) => {
      const home = state.botHomes?.find((each) => each.id === a);
      return home?.connected && home.bots.length > 0 && [home];
    });
    expect(backA!.bots.map((bot) => bot.name)).toEqual(["Alder"]);
    expect(await alderBack.devices()).toEqual([onAlder]);
    expect(grantsAt(birch.home).map(({ id }) => id)).toEqual([onBirch]);
    await again.close();

    // A machine reached over SSH, kept the same way, is there at the next launch's read.
    const machine: KeptMachine = {
      name: "studio",
      device: { id: randomUUID(), token: randomBytes(32).toString("hex") },
      current: false,
    };
    expect(await sealedMachineStore(kept.machine, kept.box).save(machine)).toBe(true);
    expect(readFileSync(kept.machine).subarray(0, 3).toString()).toBe("v11");
    const next = sealedMachineStore(kept.machine, safeStorageBox(storage, "linux"));
    expect(listOf(await next.load()).map(({ device }) => device)).toEqual([machine.device]);
    expectNothingPlain(kept, [...tokens, machine.device.token, QUESTION]);
    // Chromium's fixed password sealed nothing.
    expect(storage.asked).toContain("encrypt");
    for (const file of filesOf(kept))
      expect(readFileSync(file).subarray(0, 3).toString()).toBe("v11");
  });

  it.each(["untagged", "rejected"] as const)(
    "#6985: a keyring that goes away during a save (its seal %s) ends as one away from the start: the computer is paired for this run, Computers says so, and the file is as it was",
    async (how) => {
      const local = await thisMac();
      const storage = linuxSafeStorage();
      const kept = linuxProfile(storage);
      const alder = await computerWith("Alder");
      const birch = await computerWith("Birch");
      // No views kept here, so the pairing's own write is the first to meet the keyring gone.
      const start = () =>
        host(
          local,
          kept,
          nowhere,
          undefined,
          kept.box,
          savedViews(kept.views, null),
          undefined,
          undefined,
          undefined,
          kept.box,
        );
      const first = await start();
      expect(await first.connect(await alder.link())).toEqual({ kind: "connected" });
      const a = first.client.state.botHomeId!;
      expect(first.client.state.noKeyring).toBeUndefined();
      const listed = readFileSync(kept.computer);
      expect(listed.subarray(0, 3).toString()).toBe("v11");

      // The keyring goes away after it answered: Chromium seals under its fixed password, or
      // rejects the seal outright.
      const sealing = storage.encryptStringAsync;
      if (how === "untagged") storage.keyring = false;
      else
        storage.encryptStringAsync = async () => {
          storage.asked.push("encrypt");
          throw new Error("The keyring went away.");
        };
      expect(await first.connect(await birch.link())).toEqual({ kind: "connected" });
      const b = first.client.state.botHomeId!;
      await until(first.client.store, (state) => state.noKeyring === true);
      expect(homeIds(first)).toEqual(expect.arrayContaining([a, b]));
      // Nothing sealed by the fixed password: the file is as it was.
      expect(readFileSync(kept.computer).equals(listed)).toBe(true);
      await first.close();
      expect(readFileSync(kept.computer).equals(listed)).toBe(true);
      // Birch still lets that session in: it was paired, not rolled back.
      expect(await birch.devices()).toHaveLength(1);

      // The keyring back at the next launch: Alder is kept, Birch lasted only for that run.
      storage.keyring = true;
      storage.encryptStringAsync = sealing;
      const again = await start();
      await until(again.client.store, (state) =>
        state.botHomes?.some((home) => home.id === a && home.connected),
      );
      expect(homeIds(again)).not.toContain(b);
      expect(again.client.state.noKeyring).toBeUndefined();
      await again.close();
    },
  );

  it.each([
    ["basic_text", true],
    ["gnome_libsecret", false],
    ["kwallet6", false],
  ] as const)(
    "#6985: with no keyring (%s, keyring answering: %s), a computer paired by code lasts only until the app quits: nothing is written, Computers says so, and the next launch lists none",
    async (backend, answers) => {
      const local = await thisMac();
      const storage = linuxSafeStorage(backend);
      storage.keyring = answers;
      const kept = linuxProfile(storage);
      const alder = await computerWith("Alder");
      const start = () =>
        host(
          local,
          kept,
          nowhere,
          undefined,
          kept.box,
          undefined,
          undefined,
          undefined,
          undefined,
          kept.box,
        );
      const first = await start();
      // basic_text is no keyring from the start; a keyring backend is known to have none only
      // once it was asked, which nothing does before there is something to keep.
      expect(first.client.state.noKeyring).toBe(backend === "basic_text" ? true : undefined);
      expect(await first.connect(await alder.link())).toEqual({ kind: "connected" });
      const a = first.client.state.botHomeId!;
      await chatIn(first, "Alder");
      await until(first.client.store, (state) => state.noKeyring === true);
      await first.close();
      // Nothing written: no list, no view, no machine, sealed or not.
      expect(filesOf(kept)).toEqual([]);
      // basic_text asks safeStorage nothing; a keyring backend never seals with the fixed password.
      if (backend === "basic_text") expect(storage.asked).toEqual([]);
      else
        expect(storage.asked.filter((call) => call !== "available" && call !== "encrypt")).toEqual(
          [],
        );

      const again = await start();
      await until(again.client.store, (state) => state.connection.status === "connected");
      expect(homeIds(again)).not.toContain(a);
      await again.close();
      expect(filesOf(kept)).toEqual([]);
      // Alder still lets that session in after the quit: nothing here keeps a record to end it.
      expect(await alder.devices()).toHaveLength(1);
    },
  );
});
