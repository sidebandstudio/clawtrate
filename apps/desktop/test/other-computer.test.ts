// Bots on another computer, over two real engines in this process with the scripted agent: this
// Mac's, as the app runs it, and "the other computer's", reached on loopback by its setup link.
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import {
  createEngineClient,
  createEngineSession,
  createStartRecovery,
  engineLink,
  BACK,
  RETRY_FIRST_MS,
  START_ELSEWHERE,
  DEVICE_SESSION_ENDED,
  type EngineClient,
  type EngineSocket,
} from "@clawtrate/engine-client";
import { GIVE_UP_MS, RESTART_WAIT_MS, type ClawtrateState } from "@clawtrate/core";
import type { SecretBox } from "@clawtrate/core/node";
import { startEngine, type StartEngineOptions } from "@clawtrate/engine";
import { readdirSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import { tempDir } from "../../../test/temp-dir.ts";
import { phoneWifiHost, type OwnerEngine } from "../src/host/phone-wifi.ts";
import { answerOtherComputerCommand, givenSetupLink } from "../src/main/other-computer-commands.ts";
import {
  deviceNameOf,
  ENGINE_CODE_MS,
  SEEN_CODES,
  retryCodeRemovals,
  sealedComputerStore,
  withOtherComputer,
  type ComputerStore,
  type OtherComputerRuntime,
} from "../src/host/other-computer.ts";
import { followEngine, startNotifications } from "../src/main/notifications.ts";
import { startHostRuntime } from "../src/host/runtime.ts";
import { availableScreen } from "../../../packages/ui/src/format.ts";
import { heldWaits } from "./machines/engine-box.ts";

const SECRET = "owner-secret-6c1f-4a2b-9d0e-7b3a-11ce";
const agents = (turns: ScriptStep[][] = [[{ type: "say", pieces: ["Hi"] }]]) =>
  new Map([["codex", new ScriptedAgent({ turns })]]);

/** A stand-in for the system's secure storage: what it seals isn't the text. */
const fakeBox = (): SecretBox => ({
  available: async () => true,
  encrypt: async (text) => Buffer.from(text, "utf8").map((byte) => byte ^ 0x5a),
  decrypt: async (data) =>
    Buffer.from(Buffer.from(data).map((byte) => byte ^ 0x5a)).toString("utf8"),
});

function until<T>(
  store: { get(): ClawtrateState; subscribe(listener: () => void): () => void },
  pick: (state: ClawtrateState) => T | undefined | false,
) {
  return new Promise<T>((resolve) => {
    const check = () => {
      const found = pick(store.get());
      if (found === undefined || found === false) return;
      stop();
      resolve(found);
    };
    const stop = store.subscribe(check);
    check();
  });
}

const stampOf = ({ connection: { gatewayId, target } }: ClawtrateState) => ({ gatewayId, target });
const botNames = (state: ClawtrateState) => state.bots.map((bot) => bot.name).sort();

/** This Mac's engine, as the app runs it. */
async function thisMac() {
  const runtime = await startHostRuntime({
    kind: "desktop",
    displayName: "Clawtrate Desktop",
    version: "0.2.0",
    engine: { home: join(tempDir("this-mac-"), "home"), agents: agents(), env: {} },
  });
  onTestFinished(() => runtime.stop());
  const session = runtime.session({});
  await session.apply({
    type: "createBot",
    name: "Mia",
    avatar: null,
    account: null,
    provider: "codex",
    model: "",
    effort: null,
    job: "Keeps this Mac tidy.",
    stamp: stampOf(runtime.client.state),
  });
  await until(runtime.client.store, (state) => state.bots.length === 1);
  session.dispose();
  return runtime;
}

/** The other computer's engine, and its owner's client there. */
async function otherComputer(
  home = join(tempDir("other-"), "home"),
  port?: number,
  turns?: ScriptStep[][],
  update?: StartEngineOptions["update"],
  people?: boolean,
) {
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: agents(turns),
    env: {},
    computer: { host: "studio", os: "macOS 26.1", arch: "arm64" },
    ...(port === undefined ? {} : { port }),
    ...(update === undefined ? {} : { update }),
    ...(people === undefined ? {} : { people }),
  });
  onTestFinished(() => engine.close());
  const owner = createEngineClient({
    credential: SECRET,
    open: (url) => new WebSocket(url) as unknown as EngineSocket,
  });
  onTestFinished(() => owner.stop());
  void owner.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
  await until(owner.store, (state) => state.connection.status === "connected");
  const host = `127.0.0.1:${engine.port}`;
  const link = async () => {
    const { code } = (await owner.call("device.code.create", {})) as { code: string };
    return engineLink(host, code);
  };
  const devices = async () =>
    (await owner.read("devices.list", {})) as { id: string; name: string }[];
  return { engine, owner, host, home, link, devices };
}

async function seedOther(owner: EngineClient) {
  const session = createEngineSession(owner);
  const { botId } = await session.apply({
    type: "createBot",
    name: "Ada",
    avatar: null,
    account: null,
    provider: "codex",
    model: "",
    effort: null,
    job: "Keeps the garden.",
    stamp: stampOf(owner.state),
  });
  await until(owner.store, (state) => state.bots.length === 1);
  await session.apply({ type: "createTask", botId, text: "Water the roses", label: null });
  session.dispose();
}

/** The app's runtime over this Mac's, with the sockets it dialled. */
/** How often the other computer is tried quietly once its client gave up, here. */
const QUIET_MS = 400;

async function app(
  local: Awaited<ReturnType<typeof thisMac>>,
  store: ComputerStore,
  now?: () => number,
  openSocket?: (url: string, index: number) => EngineSocket,
) {
  const dialled: string[] = [];
  const runtime = await withOtherComputer({
    local,
    store,
    open: (url) => {
      dialled.push(url);
      return openSocket
        ? openSocket(url, dialled.length)
        : (new WebSocket(url) as unknown as EngineSocket);
    },
    deviceName: "Studio Mac",
    ...(now ? { now } : {}),
    revokeWaitMs: 2_000,
    quietRetryMs: QUIET_MS,
  });
  // The app's own quit, which waits for its last save: a folder removed under one can stay (#4624).
  onTestFinished(() => runtime.stop());
  return { runtime, dialled };
}

/** A socket that opens, receives hello, and immediately answers with a refusal frame. */
function refusingSocket(reason: "malformed" | "credential" | "revoked" | "protocol"): EngineSocket {
  const socket: {
    readyState: number;
    onopen: (() => void) | null;
    onmessage: ((event: { data: string }) => void) | null;
    onclose: (() => void) | null;
    onerror: (() => void) | null;
    send(): void;
    close(): void;
  } = {
    readyState: 0,
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    send() {
      queueMicrotask(() => {
        socket.onmessage?.({ data: JSON.stringify({ t: "refused", reason }) });
        socket.readyState = 3;
        socket.onclose?.();
      });
    },
    close() {
      socket.readyState = 3;
    },
  };
  queueMicrotask(() => {
    socket.readyState = 1;
    socket.onopen?.();
  });
  return socket as unknown as EngineSocket;
}

/** A machine that can't be reached: the socket fails as it opens. */
function unreachableSocket(): EngineSocket {
  const socket = {
    readyState: 0,
    onopen: null,
    onmessage: null,
    onclose: null as (() => void) | null,
    onerror: null as (() => void) | null,
    send() {},
    close() {},
  };
  queueMicrotask(() => {
    socket.readyState = 3;
    socket.onerror?.();
    socket.onclose?.();
  });
  return socket as unknown as EngineSocket;
}

const connectedTo = (runtime: OtherComputerRuntime, name: string) =>
  until(
    runtime.client.store,
    (state) =>
      state.connection.status === "connected" &&
      state.connection.otherComputer?.current === true &&
      state.connection.otherComputer.name === name,
  );

describe("bots on another computer", () => {
  it("#6058: a full removal list leaves the setup code unused until a place opens", async () => {
    const local = await thisMac();
    const other = await otherComputer();
    const store = sealedComputerStore(join(tempDir("kept-"), "other"), null);
    const removals = store.cancelled!;
    const slots = Array.from({ length: 100 }, () => {
      const slot = removals.reserve("Study");
      if ("waiting" in slot) throw new Error("Full too soon");
      return slot;
    });
    const { runtime, dialled } = await app(local, store);
    const link = await other.link();
    expect(await runtime.connect(link)).toMatchObject({
      kind: "failed",
      reason: expect.stringContaining("Study"),
    });
    expect(dialled).toEqual([]);
    slots[0]!.release();
    expect(await runtime.connect(link)).toEqual({ kind: "connected" });
    expect(removals.full).toBe(false);
    expect(await other.devices()).toHaveLength(1);
  });

  it("#6058: saving the same device releases its pending removal and keeps other engines pending", async () => {
    const store = sealedComputerStore(join(tempDir("kept-"), "other"), null);
    const queue = store.cancelled!;
    const device = { id: "desk", token: "stand-in" };
    for (const engineId of ["study", "office"]) {
      const slot = queue.reserve(engineId);
      if ("waiting" in slot) throw new Error("Full too soon");
      slot.remember({ engineId, key: engineId, deviceId: device.id, token: device.token });
    }
    await store.save({
      engineId: "study",
      device,
      host: "study.example.com",
      name: null,
      current: false,
    });
    expect(queue.heldFor("study")).toBeNull();
    expect(queue.heldFor("office")).toBe("office");
  });

  it("#6058: a refused setup code returns the last place for the next join", async () => {
    const other = await otherComputer();
    const store = sealedComputerStore(join(tempDir("kept-"), "other"), null);
    const queue = store.cancelled!;
    for (let i = 0; i < 99; i++) queue.reserve("Study");
    const { runtime } = await app(await thisMac(), store);
    expect(await runtime.connect(engineLink(other.host, "ABCDEFGHIJKLMNOPQRST"))).toMatchObject({
      kind: "used",
    });
    expect(queue.full).toBe(false);
    expect(await runtime.connect(await other.link())).toEqual({ kind: "connected" });
    expect(queue.full).toBe(false);
  });

  it("#6058: a full queue tries saving again after the removal times out", async () => {
    const local = await thisMac();
    const other = await otherComputer();
    const dir = tempDir("kept-");
    const box = fakeBox();
    let writable = false;
    box.available = async () => writable;
    const store = sealedComputerStore(join(dir, "machine"), box);
    const queue = store.cancelled!;
    const key = "A".repeat(43);
    for (let i = 0; i < 100; i++) {
      const slot = queue.reserve("Study");
      if ("waiting" in slot) throw new Error("Full too soon");
      if (i === 0)
        slot.remember({
          engineId: "old",
          key,
          via: `ws://${other.host}/ws`,
          deviceId: "old",
          token: "stand-in",
        });
    }
    await queue.flush();
    const runtime = await withOtherComputer({
      local,
      store,
      deviceName: "Studio Mac",
      revokeWaitMs: 200,
      open: (url) => {
        if (writable) return new WebSocket(url) as unknown as EngineSocket;
        writable = true;
        return {
          readyState: 0,
          onopen: null,
          onclose: null,
          onmessage: null,
          onerror: null,
          close() {},
          send() {},
        };
      },
    });
    onTestFinished(() => runtime.stop());
    const { code } = (await other.owner.call("device.code.create", {})) as { code: string };
    expect(await runtime.connect(engineLink(other.host, code, undefined, key))).toEqual({
      kind: "connected",
    });
    expect(readdirSync(dir).filter((name) => name.startsWith("machine.cancelled-"))).toHaveLength(
      1,
    );
    expect(queue.full).toBe(false);
  });

  it("#6058: a Wi-Fi removal waits for the saved key even when the engine id matches", async () => {
    const dir = tempDir("kept-");
    const queue = sealedComputerStore(join(dir, "machine"), fakeBox()).cancelled!;
    const slot = queue.reserve("Study", "code");
    if ("waiting" in slot) throw new Error("Full too soon");
    const key = "A".repeat(43);
    slot.remember({ engineId: "study", key, deviceId: "old", token: "stand-in", via: "lan" });
    await queue.flush();
    const open = vi.fn(() => refusingSocket("credential"));
    const retry = (pin: string) =>
      retryCodeRemovals(
        queue,
        open,
        { host: "studio.local:4900", lan: { pin, hosts: [] } },
        "study",
        1000,
        AbortSignal.timeout(5000),
      );
    await retry("E".repeat(43));
    expect(open).not.toHaveBeenCalled();
    expect(readdirSync(dir)).toHaveLength(1);
    await retry(key);
    expect(open).toHaveBeenCalledTimes(1);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("#6058: a tunnel to the same engine leaves a failed Wi-Fi removal for the next Wi-Fi connection", async () => {
    const local = await thisMac();
    const other = await otherComputer();
    const dir = tempDir("kept-");
    const store = () => sealedComputerStore(join(dir, "machine"), fakeBox());
    const first = store();
    const { code, key } = (await other.owner.call("device.code.create", { host: null })) as {
      code: string;
      key: string;
    };
    const runtime = await withOtherComputer({
      local,
      store: {
        ...first,
        save: async () => {
          throw new Error("No room");
        },
      },
      deviceName: "Studio Mac",
      open: (_, kept) => {
        expect(kept?.lan?.pin).toBe(key);
        const socket = new WebSocket(`ws://${other.host}/ws`) as unknown as EngineSocket;
        const send = socket.send.bind(socket);
        socket.send = (data) => {
          if (JSON.parse(data).kind === "device.revoke") socket.close();
          else send(data);
        };
        return socket;
      },
    });
    onTestFinished(() => runtime.stop());
    expect(await runtime.connect(engineLink("studio.local:4900", code, key))).toMatchObject({
      kind: "failed",
    });
    await runtime.written();
    expect(await other.devices()).toHaveLength(1);
    expect(first.cancelled!.pending(runtime.removalHome)).toEqual([{ computer: "studio" }]);
    const queue = store().cancelled!;
    const engine = other.owner.state.connection.gatewayId!;
    const tunnel = vi.fn(() => refusingSocket("credential"));
    const signal = new AbortController().signal;
    await retryCodeRemovals(
      queue,
      tunnel,
      { host: "studio.example.com", key },
      engine,
      1000,
      signal,
    );
    expect(tunnel).not.toHaveBeenCalled();
    expect(readdirSync(dir)).toHaveLength(1);
    await retryCodeRemovals(
      queue,
      (_, kept) => {
        expect(kept?.lan?.pin).toBe(key);
        return new WebSocket(`ws://${other.host}/ws`) as unknown as EngineSocket;
      },
      { host: "moved.local:4900", lan: { pin: key, hosts: [] } },
      engine,
      1000,
      signal,
    );
    expect(await other.devices()).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("#6058: a listed background engine shows removals for its current loopback names only", async () => {
    const local = await thisMac();
    const other = await otherComputer();
    const engineId = other.engine.engineId;
    const key = other.owner.engineKey!;
    const listed = `ws://${other.host}/ws`;
    const localhost = `ws://localhost:${other.engine.port}/ws`;
    const ipv6 = `ws://[::1]:${other.engine.port}/ws`;
    const background = {
      engineId,
      shown: () => undefined,
      follow: () => {},
      retriesHere: (via: string) => [listed, localhost, ipv6].includes(via),
    };
    const runtime = await withOtherComputer({
      local,
      background,
      store: sealedComputerStore(join(tempDir("kept-"), "store"), fakeBox()),
      deviceName: "Studio Mac",
      open: (url) => new WebSocket(url) as unknown as EngineSocket,
    });
    onTestFinished(() => runtime.stop());
    expect(await runtime.connect(await other.link())).toEqual({ kind: "connected" });
    const home = runtime.client.state.botHomes!.find((home) => home.thisMac)!;
    expect(runtime.removalHome(engineId, key, listed)).toBe(home.id);
    expect(runtime.removalHome(engineId, key, localhost)).toBe(home.id);
    expect(runtime.removalHome(engineId, key, ipv6)).toBe(home.id);
    expect(runtime.removalHome(engineId, key, "ws://localhost:1/ws")).toBeUndefined();
    expect(runtime.removalHome(engineId, key, "lan")).toBeUndefined();
    expect(runtime.removalHome(engineId, "A".repeat(43), localhost)).toBeUndefined();
    expect(runtime.removalHome("other", key, localhost)).toBeUndefined();
    background.engineId = "other";
    expect(runtime.removalHome(engineId, key, localhost)).toBeUndefined();
    background.engineId = engineId;
    background.retriesHere = (via) => via === "ws://localhost:1/ws";
    expect(runtime.removalHome(engineId, key, "ws://localhost:1/ws")).toBeUndefined();
  });

  it("#6058: a failed setup code write leaves the saved sign-in usable and removes only the new device after restart", async () => {
    const local = await thisMac();
    const other = await otherComputer();
    const dir = tempDir("kept-");
    const store = () => sealedComputerStore(join(dir, "other"), fakeBox());
    const saved = store();
    let fail = false;
    const { runtime } = await app(
      local,
      {
        ...saved,
        save: async (list) => {
          if (fail) throw new Error("No room");
          return saved.save(list);
        },
      },
      undefined,
      (url) => {
        const socket = new WebSocket(url);
        const send = socket.send.bind(socket);
        socket.send = (data) => {
          if (fail && JSON.parse(String(data)).kind === "device.revoke") socket.close();
          else send(data);
        };
        return socket as unknown as EngineSocket;
      },
    );
    expect(await runtime.connect(await other.link())).toEqual({ kind: "connected" });
    await runtime.written();
    const before = await store().load();
    fail = true;
    expect(await runtime.connect(await other.link())).toMatchObject({ kind: "failed" });
    await runtime.written();
    expect(await store().load()).toEqual(before);
    expect(await other.devices()).toHaveLength(2);
    const home = runtime.client.state.botHomes!.find((home) => home.kind === "code")!;
    expect(saved.cancelled!.pending(runtime.removalHome)).toEqual([{ homeId: home.id }]);
    const engineId = other.owner.state.connection.gatewayId!;
    const route = `ws://${other.host}/ws`;
    expect(runtime.removalHome(engineId, "A".repeat(43), route)).toBeUndefined();
    expect(runtime.removalHome("different", other.owner.engineKey!, route)).toBeUndefined();
    runtime.client.stop();
    const next = await app(local, store());
    await connectedTo(next.runtime, "studio");
    await vi.waitFor(async () => {
      expect((await other.devices()).map(({ id }) => id)).toEqual([before!.device.id]);
      expect(readdirSync(dir)).toEqual(["other"]);
    });
  });

  it("pairs once by the link, then lists only that engine's bots and tasks; this Mac's come back unchanged", async () => {
    const local = await thisMac();
    const other = await otherComputer();
    await seedOther(other.owner);
    const { runtime } = await app(
      local,
      sealedComputerStore(join(tempDir("kept-"), "other"), fakeBox()),
    );
    const session = runtime.session({});
    expect(botNames(runtime.client.state)).toEqual(["Mia"]);

    const link = await other.link();
    expect(runtime.read(link)).toEqual({ kind: "read", host: other.host, here: true });
    expect(await runtime.connect(link)).toEqual({ kind: "connected" });
    await connectedTo(runtime, "studio");
    await until(
      runtime.client.store,
      (state) => state.bots.length === 1 && state.bots[0]!.name === "Ada",
    );
    const shown = runtime.client.state;
    expect(shown.connection.engine).toBe(true);
    expect(shown.connection.computer).toBe("studio");
    expect(shown.connection.otherComputer).toEqual({
      name: "studio",
      host: other.host,
      current: true,
      here: local.client.state.connection.computer,
    });
    await until(runtime.client.store, (state) =>
      Object.values(state.tasksByBot)
        .flat()
        .some((task) => task.title === "Water the roses"),
    );
    // One device, by the name this Mac gave.
    expect((await other.devices()).map((device) => device.name)).toEqual(["Studio Mac"]);
    // A window's session works there: a bot made in it is the other engine's.
    await session.apply({
      type: "createBot",
      name: "Bea",
      avatar: null,
      account: null,
      provider: "codex",
      model: "",
      effort: null,
      job: "Reads the post.",
      stamp: stampOf(runtime.client.state),
    });
    await until(other.owner.store, (state) => state.bots.length === 2);

    await runtime.use("this");
    expect(botNames(runtime.client.state)).toEqual(["Mia"]);
    expect(runtime.client.state.connection.otherComputer).toEqual({
      name: "studio",
      host: other.host,
      current: false,
      here: local.client.state.connection.computer,
    });
    expect(
      Object.values(runtime.client.state.tasksByBot)
        .flat()
        .map((task) => task.title),
    ).not.toContain("Water the roses");
    // Nothing on either was changed by the switch: the other keeps its two, this Mac its one.
    expect(botNames(local.client.state)).toEqual(["Mia"]);
    expect(botNames(other.owner.state)).toEqual(["Ada", "Bea"]);
    expect(await other.devices()).toHaveLength(1);

    // And back, with the session it keeps: no new device.
    await runtime.use("other");
    await connectedTo(runtime, "studio");
    await until(runtime.client.store, (state) => state.bots.length === 2);
    expect(await other.devices()).toHaveLength(1);
    session.dispose();
  });

  it("#6592: with a bot on another Mac shown, the app is never its owner nor calls it this Mac, also when a view's answer comes after a switch", async () => {
    /** A Mac that lacks Screen Recording: a stand-in that answers when it is let. */
    const mac = async (host: string, name: string) => {
      let answers = Promise.resolve();
      const preview = vi.fn(async () => {
        await answers;
        return { status: "recording" as const };
      });
      const engine = await startEngine({
        home: join(tempDir("mac-"), "home"),
        ownerSecret: SECRET,
        agents: agents(),
        env: {},
        computer: { host, os: "macOS 26.1", arch: "arm64" },
        control: { platform: "darwin" },
        computerHost: { perform: vi.fn(), close: vi.fn(), preview },
      });
      onTestFinished(() => engine.close());
      const runtime = await startHostRuntime({
        kind: "desktop",
        displayName: "Clawtrate Desktop",
        version: "0.2.0",
        engine: {
          port: engine.port,
          ownerSecret: SECRET,
          engineId: engine.engineId,
          dropped: () => {},
        },
      });
      onTestFinished(() => runtime.stop());
      const session = runtime.session({});
      const { botId } = await session.apply({
        type: "createBot",
        name,
        avatar: null,
        account: null,
        provider: "codex",
        model: "",
        effort: null,
        job: "",
        stamp: stampOf(runtime.client.state),
      });
      await until(runtime.client.store, (state) => state.bots.length === 1);
      await session.apply({ type: "createTask", botId, text: "Look around", label: null });
      session.dispose();
      const hold = () => {
        const held = Promise.withResolvers<void>();
        answers = held.promise;
        return held.resolve;
      };
      return { engine, runtime, preview, hold };
    };
    const here = await mac("laptop", "Mia");
    const there = await mac("studio", "Ada");
    // Its own engine's client, as its owner: a host is typed with less of it.
    const owner = there.runtime.client as typeof there.runtime.client & Pick<EngineClient, "call">;
    const { code } = (await owner.call("device.code.create", {})) as { code: string };
    const sockets: EngineSocket[] = [];
    const { runtime } = await app(
      here.runtime,
      sealedComputerStore(join(tempDir("kept-"), "other"), fakeBox()),
      undefined,
      (url) => {
        const socket = new WebSocket(url) as unknown as EngineSocket;
        sockets.push(socket);
        return socket;
      },
    );
    /** What the Computer tab goes by, for each state the app showed. */
    const seen: { there: boolean; owner: boolean; screens: (string | undefined)[] }[] = [];
    const look = () => {
      const { connection, bots } = runtime.client.state;
      seen.push({
        there: connection.otherComputer?.current === true,
        owner: connection.scopes.includes("owner"),
        screens: bots.map((bot) => availableScreen(connection, bot)),
      });
    };
    onTestFinished(runtime.client.store.subscribe(look));
    look();
    const session = runtime.session({});
    onTestFinished(() => session.dispose());
    const view = async () => {
      const state = await until(
        runtime.client.store,
        (now) => Object.values(now.tasksByBot).flat().length > 0 && now,
      );
      const { gatewayId, target, hello } = state.connection;
      const stamp = { gatewayId, target, hello };
      const { key } = Object.values(state.tasksByBot).flat()[0]!;
      await session.apply({ type: "openSession", key });
      return { stamp, answer: session.apply({ type: "viewMac", key, full: false, stamp }) };
    };
    const needs = { status: "recording", control: false };

    // Asked on this Mac, answered once the other Mac's bots show.
    const lateHere = here.hold();
    const onThis = await view();
    await vi.waitFor(() => expect(here.preview).toHaveBeenCalledTimes(1));
    const link = engineLink(`localhost:${there.engine.port}`, code);
    expect(await runtime.connect(link)).toEqual({ kind: "connected" });
    await connectedTo(runtime, "studio");
    lateHere();
    expect(await onThis.answer).toMatchObject(needs);
    // Dropped and welcomed again, it is still the other Mac's.
    const { hello } = runtime.client.state.connection;
    sockets.at(-1)!.close();
    await until(
      runtime.client.store,
      ({ connection }) => connection.status === "connected" && connection.hello > hello,
    );
    // And the other way round, back to this Mac.
    const lateThere = there.hold();
    const onOther = await view();
    await vi.waitFor(() => expect(there.preview).toHaveBeenCalledTimes(1));
    await runtime.use("this");
    lateThere();
    expect(await onOther.answer).toMatchObject(needs);
    // The view is kept per connection, so an answer to the one never lands in the other.
    expect(onThis.stamp.gatewayId).not.toBe(onOther.stamp.gatewayId);

    const away = seen.filter((state) => state.there);
    const own = seen.filter((state) => !state.there);
    expect(away.filter((state) => state.owner || state.screens.includes("this Mac"))).toEqual([]);
    expect(away.flatMap((state) => state.screens)).toContain("studio");
    expect(own.flatMap((state) => state.screens)).toContain("this Mac");
    expect(own.filter((state) => !state.owner)).toEqual([]);
  });

  it("#4325 #4730 #4176 #5153: tells the other computer's engine it lists the files a bot asks to send, reads the mark on its notes and shows an email's files and a draft, as it pairs and once it is kept", async () => {
    const other = await otherComputer();
    /** What each socket dialled there said of the files and of the mark, in the order dialled. */
    const said: unknown[] = [];
    const { runtime, dialled } = await app(
      await thisMac(),
      sealedComputerStore(join(tempDir("kept-"), "other"), fakeBox()),
      undefined,
      (url, index) => {
        const socket = new WebSocket(url);
        const send = socket.send.bind(socket);
        socket.send = (data: string) => {
          const { kind, payload } = JSON.parse(data);
          if (kind === "connection.understands")
            said[index - 1] = [
              payload.files,
              payload.progress,
              payload.mailFiles,
              payload.t3Code,
              payload.drafts,
              payload.limitIn,
            ];
          send(data);
        };
        return socket as unknown as EngineSocket;
      },
    );
    expect(await runtime.connect(await other.link())).toEqual({ kind: "connected" });
    await connectedTo(runtime, "studio");
    expect(dialled).toHaveLength(2);
    expect(said).toEqual([
      [true, true, true, true, true, true],
      [true, true, true, true, true, true],
    ]);
  });

  it("F-782: keeps a window's starts whose answer never came on its outer record, through each switch: read only on their own engine", async () => {
    const local = await thisMac();
    const other = await otherComputer();
    const { runtime } = await app(
      local,
      sealedComputerStore(join(tempDir("kept-"), "other"), fakeBox()),
    );
    const recovery = createStartRecovery();
    const window = runtime.session({}, recovery);
    onTestFinished(() => window.dispose());
    const stamp = () => {
      const { gatewayId, target, hello, clientId } = runtime.client.state.connection;
      return { gatewayId, target, hello, clientId: clientId! };
    };
    const startOn = () => {
      const { gatewayId, target } = runtime.client.state.connection;
      return recovery.install(
        recovery.attempt(gatewayId!, target),
        `import-start:${"2".repeat(32)}`,
      )!;
    };
    const read = (ref: string) => window.apply({ type: "importStarted", ref, stamp: stamp() });
    const onMac = startOn();
    expect(await read(onMac)).toEqual({ state: "no-receipt" });
    expect(await runtime.connect(await other.link())).toEqual({ kind: "connected" });
    await connectedTo(runtime, "studio");
    await expect(read(onMac)).rejects.toThrow(START_ELSEWHERE);
    const onOther = startOn();
    expect(await read(onOther)).toEqual({ state: "no-receipt" });
    await runtime.use("this");
    await until(
      runtime.client.store,
      (state) =>
        state.connection.status === "connected" && !state.connection.otherComputer?.current,
    );
    expect(await read(onMac)).toEqual({ state: "no-receipt" });
    await expect(read(onOther)).rejects.toThrow(START_ELSEWHERE);
  });

  it("#3721: two code pairings with matching bot IDs reconnect independently and forget only the revoked engine", async () => {
    const local = await thisMac();
    const first = await otherComputer();
    const second = await otherComputer();
    await seedOther(first.owner);
    await seedOther(second.owner);
    const path = join(tempDir("kept-"), "other");
    const launch = async () => (await app(local, sealedComputerStore(path, fakeBox()))).runtime;
    let host = await launch();
    const here = host.client.state.botHomeId!;
    expect(host.client.state.botHomes).toBeUndefined();
    const add = async (other: typeof first) => {
      expect(await host.connect(await other.link())).toEqual({ kind: "connected" });
      await until(
        host.client.store,
        (state) =>
          state.connection.gatewayId === other.owner.state.connection.gatewayId &&
          state.bots.length > 0 &&
          state.discovery.tasksRead,
      );
      return host.client.state.botHomeId!;
    };
    const a = await add(first);
    const b = await add(second);
    const homes = () => host.client.state.botHomes!;
    expect(new Set(homes().map((home) => home.id))).toEqual(new Set([here, a, b]));
    const botId = first.owner.state.bots[0]!.id;
    expect(second.owner.state.bots[0]!.id).toBe(botId);
    expect(homes().filter((home) => home.bots.some((bot) => bot.id === botId))).toHaveLength(2);
    host.client.stop();
    host = await launch();
    await until(
      host.client.store,
      (state) =>
        state.botHomes?.length === 3 &&
        state.botHomes.every((home) => home.connected && home.bots.length),
    );
    expect(host.client.state.botHomeId).toBe(b);
    const select = (homeId: string, allowed = true) =>
      answerOtherComputerCommand({ type: "useBotHome", homeId }, host, () => allowed);
    expect(await select(a, false)).toBe(false);
    expect(await select("gone")).toBe(false);
    expect(await select(a)).toBe(true);
    const session = host.session({});
    onTestFinished(() => session.dispose());
    const { key } = await session.apply({
      type: "createTask",
      botId,
      text: "First only",
      label: null,
    });
    await until(first.owner.store, (state) =>
      state.tasksByBot[botId]?.some((task) => task.key === key),
    );
    expect(second.owner.state.tasksByBot[botId]?.some((task) => task.key === key)).toBe(false);
    await first.owner.stop();
    await first.engine.close();
    const offline = await until(host.client.store, (state) =>
      state.botHomes?.find((home) => home.id === a && !home.connected),
    );
    expect(offline.bots.map((bot) => bot.name)).toEqual(["Ada"]);
    expect(
      offline.tasksByBot[botId]?.every((task) => task.preview === null && task.sessionId === null),
    ).toBe(true);
    expect(await select(b)).toBe(true);
    expect(await select(a)).toBe(false);
    expect(host.client.state.connection.gatewayId).toBe(second.owner.state.connection.gatewayId);
    const back = await otherComputer(first.home, first.engine.port);
    await host.retryBotHome(a);
    await until(host.client.store, (state) =>
      state.botHomes?.some((home) => home.id === a && home.connected),
    );
    expect(host.client.state.botHomeId).toBe(b);
    await back.owner.call("device.revoke", { deviceId: (await back.devices())[0]!.id });
    // #4082: it stays listed, with no bots, until it is removed or takes a new code.
    const ended = await until(host.client.store, (state) =>
      state.botHomes?.find((home) => home.id === a && home.ended),
    );
    expect(ended).toMatchObject({ connected: false, bots: [], tasksByBot: {} });
    expect(host.pairings().has(a)).toBe(false);
    expect(await select(a)).toBe(false);
    expect(host.client.state.botHomeId).toBe(b);
    expect(await select(here)).toBe(true);
    await host.forget(b);
    await host.forget(a);
    expect(host.client.state.botHomes).toBeUndefined();
    expect(await second.devices()).toHaveLength(0);
  });

  it("#3721: a machine that drops mid-conversation keeps its question and reply, and the other machine's matching bot stays usable", async () => {
    const local = await thisMac();
    const first = await otherComputer(undefined, undefined, [
      [
        { type: "ask", id: "ok", kind: "question", prompt: "Water them now?" },
        { type: "say", pieces: ["Watered."] },
      ],
    ]);
    const second = await otherComputer();
    await seedOther(first.owner);
    await seedOther(second.owner);
    const down = new Set<string>();
    const live = new Map<string, WebSocket>();
    const { runtime: host } = await app(
      local,
      sealedComputerStore(join(tempDir("kept-"), "other"), fakeBox()),
      undefined,
      (url) => {
        if (down.has(url)) return unreachableSocket();
        const socket = new WebSocket(url);
        live.set(url, socket);
        return socket as unknown as EngineSocket;
      },
    );
    const add = async (other: typeof first) => {
      expect(await host.connect(await other.link())).toEqual({ kind: "connected" });
      await until(
        host.client.store,
        (state) =>
          state.connection.gatewayId === other.owner.state.connection.gatewayId &&
          state.discovery.tasksRead,
      );
      return host.client.state.botHomeId!;
    };
    const a = await add(first);
    const b = await add(second);
    const botId = first.owner.state.bots[0]!.id;
    expect(second.owner.state.bots[0]!.id).toBe(botId);
    const select = (homeId: string) =>
      answerOtherComputerCommand({ type: "useBotHome", homeId }, host, () => true);
    expect(await select(a)).toBe(true);
    const session = host.session({});
    onTestFinished(() => session.dispose());
    const { key } = await session.apply({ type: "createTask", botId, text: "Roses?", label: null });
    await session.apply({ type: "openSession", key });
    const question = await until(host.client.store, (state) =>
      state.transcripts[key]?.questions.find((card) => card.status === "pending"),
    );

    const urlA = `ws://${first.host}/ws`;
    down.add(urlA);
    live.get(urlA)!.terminate();
    const offline = await until(host.client.store, (state) =>
      state.botHomes?.find((home) => home.id === a && !home.connected),
    );
    expect(offline.tasksByBot[botId]?.some((task) => task.key === key)).toBe(true);
    expect(await select(b)).toBe(true);
    const { key: onB } = await session.apply({
      type: "createTask",
      botId,
      text: "Only here",
      label: null,
    });
    await until(second.owner.store, (state) =>
      state.tasksByBot[botId]?.some((task) => task.key === onB),
    );
    expect(first.owner.state.tasksByBot[botId]?.some((task) => task.key === onB)).toBe(false);
    expect(second.owner.state.tasksByBot[botId]?.some((task) => task.key === key)).toBe(false);

    down.delete(urlA);
    await host.retryBotHome(a);
    await until(host.client.store, (state) =>
      state.botHomes?.some((home) => home.id === a && home.connected),
    );
    expect(host.client.state.botHomeId).toBe(b);
    expect(await select(a)).toBe(true);
    await session.apply({ type: "openSession", key });
    await until(host.client.store, (state) =>
      state.transcripts[key]?.questions.some(
        (card) => card.id === question.id && card.status === "pending",
      ),
    );
    await session.apply({
      type: "answerQuestion",
      key,
      questionId: question.id,
      answers: { answer: ["Yes"] },
    });
    await until(host.client.store, (state) =>
      state.transcripts[key]?.items.some((item) => JSON.stringify(item).includes("Watered.")),
    );
    expect(second.owner.state.tasksByBot[botId]?.some((task) => task.key === key)).toBe(false);
  });

  it("keeps the session sealed through a restart of the app", async () => {
    const local = await thisMac();
    const other = await otherComputer();
    const path = join(tempDir("kept-"), "other");
    const box = fakeBox();
    const first = await app(local, sealedComputerStore(path, box));
    expect(await first.runtime.connect(await other.link())).toEqual({ kind: "connected" });
    await connectedTo(first.runtime, "studio");
    const [device] = await other.devices();
    // The file holds no token in plain text.
    expect(readFileSync(path, "utf8")).not.toContain(device!.id);
    first.runtime.client.stop();
    await first.runtime.use("this").catch(() => {});

    const again = await app(local, sealedComputerStore(path, box));
    // Switched back to this Mac before the restart: it starts on this Mac, the other remembered.
    expect(again.runtime.client.state.connection.otherComputer).toMatchObject({
      name: "studio",
      current: false,
    });
    expect(again.dialled).toEqual([`ws://${other.host}/ws`]);
    await again.runtime.use("other");
    await connectedTo(again.runtime, "studio");

    const third = await app(local, sealedComputerStore(path, box));
    await connectedTo(third.runtime, "studio");
    expect(third.dialled).toEqual([`ws://${other.host}/ws`]);
    expect(await other.devices()).toHaveLength(1);
  });

  it("F-150: waits for the other engine while it is down, counting failed tries, and reconnects by itself once it is back", async () => {
    const local = await thisMac();
    const other = await otherComputer();
    await seedOther(other.owner);
    let clock = 1_000_000;
    const { runtime } = await app(
      local,
      sealedComputerStore(join(tempDir("kept-"), "other"), fakeBox()),
      () => clock,
    );
    expect(await runtime.connect(await other.link())).toEqual({ kind: "connected" });
    await connectedTo(runtime, "studio");
    const listed = await until(
      runtime.client.store,
      (state) => state.bots.length === 1 && state.discovery.botsRead,
    );
    expect(runtime.client.state.connection.wait).toBeUndefined();
    clock += 60_000;
    await other.owner.stop();
    await other.engine.close();
    // The drop starts a wait of its own; each try by itself that fails is counted in it.
    const dropped = await until(
      runtime.client.store,
      (state) =>
        state.connection.status === "reconnecting" &&
        state.connection.otherComputer?.current &&
        state.connection,
    );
    expect(dropped.computer).toBe("studio");
    expect(dropped.wait).toEqual({ since: clock, failed: 0 });
    await until(runtime.client.store, (state) => state.connection.wait?.failed === 2);
    expect(runtime.client.state.connection.wait?.since).toBe(clock);
    // Its bots and their read stay through the drop.
    expect(runtime.client.state.bots.map((bot) => bot.name)).toEqual(["Ada"]);
    expect(runtime.client.state.discovery.botsRead).toEqual(listed);
    const back = await otherComputer(other.home, other.engine.port);
    expect(back.host).toBe(other.host);
    await connectedTo(runtime, "studio");
    expect(runtime.client.state.connection.wait).toBeUndefined();
  });

  /** The app on the other computer with its bots read, then that computer gone, on `clock`. */
  async function goneAway(clock: { at: number }) {
    const local = await thisMac();
    const other = await otherComputer();
    await seedOther(other.owner);
    const made = await app(
      local,
      sealedComputerStore(join(tempDir("kept-"), "other"), fakeBox()),
      () => clock.at,
    );
    const session = made.runtime.session({});
    onTestFinished(() => session.dispose());
    expect(await made.runtime.connect(await other.link())).toEqual({ kind: "connected" });
    await connectedTo(made.runtime, "studio");
    await until(made.runtime.client.store, (state) => state.bots.length === 1);
    await other.owner.stop();
    const since = clock.at;
    const { client } = made.runtime;
    const retryAfter = (ms: number) => {
      const before = made.dialled.length;
      vi.advanceTimersByTime(ms - 1);
      expect(made.dialled).toHaveLength(before);
      vi.advanceTimersByTime(1);
      expect(made.dialled).toHaveLength(before + 1);
    };
    // Only advance a retry once the real socket has reported the last drop.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldClearNativeTimers: true });
    try {
      await other.engine.close();
      await until(client.store, (state) => state.connection.wait?.failed === 0);
      retryAfter(RETRY_FIRST_MS);
      await until(client.store, (state) => state.connection.wait?.failed === 1);
      // A try that fails a minute and a half in stays in the same wait.
      clock.at += 90_000;
      retryAfter(RETRY_FIRST_MS * 2);
      await until(client.store, (state) => state.connection.wait?.failed === 2);
      expect(client.state.connection.wait).toEqual({ since, failed: 2 });
      // Let the last retry start. Its socket fails on the next turn, back on real timers.
      clock.at = since + GIVE_UP_MS;
      retryAfter(RETRY_FIRST_MS * 4);
    } finally {
      vi.useRealTimers();
    }
    const gaveUp = await until(
      client.store,
      (state) => state.connection.wait?.gaveUp !== undefined && state.connection,
    );
    expect(gaveUp.wait).toEqual({ since, failed: 3, gaveUp: { why: "unreachable" } });
    await until(client.store, (state) => state.connection.status === "disconnected");
    return { ...made, other, session };
  }

  it("#2761: each retry waits twice as long, then a quiet retry reconnects and clears the card", async () => {
    const clock = { at: 1_000_000 };
    const { runtime, dialled, other } = await goneAway(clock);
    // A quiet try that fails: the card stays through it, and its bots stay.
    const shown: ClawtrateState["connection"][] = [];
    const unsubscribe = runtime.client.store.subscribe(() =>
      shown.push(runtime.client.state.connection),
    );
    const tries = dialled.length;
    await until(runtime.client.store, (state) => state.connection.wait?.failed === 4);
    unsubscribe();
    expect(dialled.length).toBeGreaterThan(tries);
    for (const each of shown) expect(each.wait?.gaveUp).toEqual({ why: "unreachable" });
    expect(runtime.client.state.bots.map((bot) => bot.name)).toEqual(["Ada"]);
    // Back: the next quiet try gets in, with no press, and the card goes.
    await otherComputer(other.home, other.engine.port);
    await connectedTo(runtime, "studio");
    expect(runtime.client.state.connection.wait).toBeUndefined();
  });

  it("#2761: after the client gives up, Try now starts a new wait and reconnects when the computer returns", async () => {
    const clock = { at: 1_000_000 };
    const { runtime, other, session } = await goneAway(clock);
    clock.at += 60_000;
    await session.apply({ type: "retry" });
    const fresh = await until(
      runtime.client.store,
      (state) => state.connection.wait?.since === clock.at && state.connection,
    );
    expect(fresh.wait?.gaveUp).toBeUndefined();
    await otherComputer(other.home, other.engine.port);
    await connectedTo(runtime, "studio");
    expect(runtime.client.state.connection.wait).toBeUndefined();
  });

  it("#5984: a computer whose engine restarts on its update is not given up on however long that takes, and is once the restart's own wait is over", async () => {
    const clock = { at: 1_000_000 };
    const local = await thisMac();
    // Its update's program never answers: the engine goes under it.
    const other = await otherComputer(undefined, undefined, undefined, () => new Promise(() => {}));
    await seedOther(other.owner);
    const { runtime } = await app(
      local,
      sealedComputerStore(join(tempDir("kept-"), "other"), fakeBox()),
      () => clock.at,
    );
    const session = runtime.session({});
    onTestFinished(() => session.dispose());
    expect(await runtime.connect(await other.link())).toEqual({ kind: "connected" });
    await connectedTo(runtime, "studio");
    const waits = heldWaits(RESTART_WAIT_MS);
    await session.apply({ type: "updateEngine", now: true });
    const { store } = runtime.client;
    await until(store, (state) => state.engineUpdate?.phase === "updating");
    await other.owner.stop();
    await other.engine.close();
    await until(store, (state) => state.engineUpdate?.phase === "restarting");
    clock.at += GIVE_UP_MS;
    const tried = runtime.client.state.connection.wait?.failed ?? 0;
    await until(store, (state) => (state.connection.wait?.failed ?? 0) >= tried + 2);
    expect(runtime.client.state.connection.wait?.gaveUp).toBeUndefined();
    expect(runtime.client.state.engineUpdate).toEqual({ phase: "restarting" });
    waits.pass(RESTART_WAIT_MS);
    const gaveUp = await until(store, (state) => state.connection.wait?.gaveUp);
    expect(gaveUp).toEqual({ why: "unreachable" });
    expect(runtime.client.state.engineUpdate).toMatchObject({
      phase: "failed",
      reason: "not-running",
    });
  });

  it("F-150: Try now starts a fresh connection when the client stopped with no address", async () => {
    const local = await thisMac();
    const other = await otherComputer();
    await seedOther(other.owner);
    const path = join(tempDir("kept-"), "other");
    const box = fakeBox();
    const first = await app(local, sealedComputerStore(path, box));
    expect(await first.runtime.connect(await other.link())).toEqual({ kind: "connected" });
    await connectedTo(first.runtime, "studio");
    first.runtime.client.stop();

    // Launch with saved details: the first hello is refused as malformed so the client stops
    // with status "error" and clears its address.
    const { runtime, dialled } = await app(
      local,
      sealedComputerStore(path, box),
      undefined,
      (url, index) =>
        index === 1 ? refusingSocket("malformed") : (new WebSocket(url) as unknown as EngineSocket),
    );
    const session = runtime.session({});
    onTestFinished(() => session.dispose());
    await until(
      runtime.client.store,
      (state) =>
        state.connection.status === "error" && state.connection.error?.code === "MALFORMED",
    );
    expect(runtime.client.state.connection.wait?.stopped).toBeUndefined();
    expect(dialled).toHaveLength(1);

    // Try now starts a fresh connection from the saved details and moves open sessions onto it.
    await session.apply({ type: "retry" });
    await connectedTo(runtime, "studio");
    expect(dialled).toEqual([`ws://${other.host}/ws`, `ws://${other.host}/ws`]);
    await until(
      runtime.client.store,
      (state) => state.bots.length === 1 && state.bots[0]!.name === "Ada",
    );
    expect(runtime.client.state.connection.wait).toBeUndefined();
    await session.apply({
      type: "createBot",
      name: "Bea",
      avatar: null,
      account: null,
      provider: "codex",
      model: "",
      effort: null,
      job: "Checks the post.",
      stamp: stampOf(runtime.client.state),
    });
    await until(other.owner.store, (state) => state.bots.length === 2);
  });

  it("F-150: Try now marks the wait stopped when a fresh start is impossible (saved details gone or refused for good)", async () => {
    const local = await thisMac();
    const other = await otherComputer();
    const path = join(tempDir("kept-"), "other");
    const box = fakeBox();
    const store = sealedComputerStore(path, box);
    const first = await app(local, store);
    expect(await first.runtime.connect(await other.link())).toEqual({ kind: "connected" });
    await connectedTo(first.runtime, "studio");
    first.runtime.client.stop();

    // Case 1: saved details are gone when Try now runs.
    const gone = await app(local, sealedComputerStore(path, box), undefined, () =>
      refusingSocket("malformed"),
    );
    const goneSession = gone.runtime.session({});
    onTestFinished(() => goneSession.dispose());
    await until(
      gone.runtime.client.store,
      (state) =>
        state.connection.status === "error" && state.connection.error?.code === "MALFORMED",
    );
    // Queue removal behind the first connection's write of the computer's name.
    await store.save(null);
    await goneSession.apply({ type: "retry" });
    expect(gone.dialled).toHaveLength(1);
    expect(gone.runtime.client.state.connection.wait?.stopped).toBe(true);

    // Case 2: saved details exist, but the engine refuses the fresh connection for good.
    const secondPath = join(tempDir("kept-"), "other");
    const secondFirst = await app(local, sealedComputerStore(secondPath, box));
    expect(await secondFirst.runtime.connect(await other.link())).toEqual({ kind: "connected" });
    await connectedTo(secondFirst.runtime, "studio");
    secondFirst.runtime.client.stop();

    const refused = await app(local, sealedComputerStore(secondPath, box), undefined, () =>
      refusingSocket("malformed"),
    );
    const refusedSession = refused.runtime.session({});
    onTestFinished(() => refusedSession.dispose());
    await until(
      refused.runtime.client.store,
      (state) =>
        state.connection.status === "error" && state.connection.error?.code === "MALFORMED",
    );
    expect(refused.runtime.client.state.connection.wait?.stopped).toBeUndefined();
    await refusedSession.apply({ type: "retry" });
    await until(refused.runtime.client.store, (state) => state.connection.wait?.stopped === true);
    expect(refused.dialled).toHaveLength(2);
    // Once stopped, further presses do not loop.
    await refusedSession.apply({ type: "retry" });
    expect(refused.dialled).toHaveLength(2);
  });

  it("#4082: says this Mac is no longer let in when the other engine revokes it, and the way back keeps it listed as not connected", async () => {
    const local = await thisMac();
    const other = await otherComputer();
    const store = sealedComputerStore(join(tempDir("kept-"), "other"), fakeBox());
    const { runtime } = await app(local, store);
    expect(await runtime.connect(await other.link())).toEqual({ kind: "connected" });
    await connectedTo(runtime, "studio");
    const [device] = await other.devices();
    await other.owner.call("device.revoke", { deviceId: device!.id });
    await until(
      runtime.client.store,
      (state) => state.connection.error?.code === DEVICE_SESSION_ENDED,
    );
    expect(runtime.client.state.connection.otherComputer?.current).toBe(true);
    await runtime.use("this");
    expect(botNames(runtime.client.state)).toEqual(["Mia"]);
    expect(runtime.client.state.connection.otherComputer).toBeUndefined();
    expect(runtime.client.state.botHomes).toMatchObject([
      { kind: "here", current: true },
      { kind: "code", name: "studio", current: false, connected: false, ended: true, bots: [] },
    ]);
    // Which engine it was is still said, so what was typed for it can go with it (#4124).
    const { engineId } = (await store.load())!;
    expect(engineId).toEqual(expect.any(String));
    expect(runtime.client.state.botHomes?.[1]).toMatchObject({ gatewayId: null, engineId });
    expect(await store.load()).toMatchObject({
      name: "studio",
      device: { id: device!.id, token: "" },
      current: false,
    });
  });

  it("forgets: revokes this Mac on the other engine, then drops the session here", async () => {
    const local = await thisMac();
    const other = await otherComputer();
    const store = sealedComputerStore(join(tempDir("kept-"), "other"), fakeBox());
    const { runtime } = await app(local, store);
    expect(await runtime.connect(await other.link())).toEqual({ kind: "connected" });
    await connectedTo(runtime, "studio");
    expect(await other.devices()).toHaveLength(1);
    await runtime.forget();
    expect(await other.devices()).toEqual([]);
    expect(await store.load()).toBeNull();
    expect(runtime.client.state.connection.otherComputer).toBeUndefined();
    expect(botNames(runtime.client.state)).toEqual(["Mia"]);
  });

  it("checks the kept computer's host again at start, as a new link's", async () => {
    const path = join(tempDir("kept-"), "other");
    const box = fakeBox();
    const device = { id: "d", token: "t" };
    for (const [host, kept] of [
      ["studio.example.net", true],
      ["127.0.0.1:4410", true],
      ["0x7f.1:4410", false],
      ["2130706433:4410", false],
      ["[::ffff:127.0.0.1]:4410", false],
    ] as const) {
      await writeFile(
        path,
        await box.encrypt(JSON.stringify({ host, device, name: null, current: true })),
      );
      expect(await sealedComputerStore(path, box).load(), host).toEqual(
        kept ? { host, device, name: null, current: true } : null,
      );
    }
  });

  it("refuses a link that isn't one, or that would leave unencrypted, before anything dials", async () => {
    const local = await thisMac();
    const { runtime, dialled } = await app(
      local,
      sealedComputerStore(join(tempDir("kept-"), "other"), null),
    );
    const code = "ABCDEFGHIJKLMNOPQRST";
    for (const text of [
      "ws://studio.example.net:80/ws",
      `clawtrate://pair?host=ws://studio.example.net:80&code=${code}`,
      "clawtrate://pair?host=studio.example.net",
      `clawtrate://pair?host=127.0.0.1&code=${code}`,
      "eyJ1cmwiOiJ3c3M6Ly9nYXRld2F5In0",
    ]) {
      expect(runtime.read(text), text).toEqual({ kind: "invalid" });
      expect(await runtime.connect(text), text).toEqual({ kind: "invalid" });
    }
    // One for a newer Clawtrate is told apart (#4364), whatever follows its start.
    expect(runtime.read(` clawtrate://enroll?host=studio.example.net&code=${code}`)).toEqual({
      kind: "newer",
    });
    // Any other host is dialled encrypted.
    expect(runtime.read(engineLink("studio.example.net", code))).toEqual({
      kind: "read",
      host: "studio.example.net",
      here: false,
    });
    expect(dialled).toEqual([]);
  });

  it("#4124: a code an engine from before the wait refused to read isn't used when the second hello never got there", async () => {
    const sockets = [() => refusingSocket("malformed"), unreachableSocket];
    const { runtime, dialled } = await app(
      await thisMac(),
      sealedComputerStore(join(tempDir("kept-"), "other"), null),
      undefined,
      () => sockets.shift()!(),
    );
    const link = engineLink("studio.example.net", "ABCDEFGHIJKLMNOPQRST");
    expect(await runtime.connect(link)).toEqual({
      kind: "unreachable",
      name: "studio.example.net",
    });
    expect(dialled).toHaveLength(2);
  });

  it("tells a used code from an expired one, and an address that doesn't answer", async () => {
    const local = await thisMac();
    const other = await otherComputer();
    let time = 1_000_000;
    const { runtime } = await app(
      local,
      sealedComputerStore(join(tempDir("kept-"), "other"), null),
      () => time,
    );
    const link = await other.link();
    expect(await runtime.connect(link)).toEqual({ kind: "connected" });
    await connectedTo(runtime, "studio");
    // The same link again: the engine refuses it, and it was seen just now.
    expect(await runtime.connect(link)).toEqual({ kind: "used" });
    // A link held past its five minutes reads as expired.
    const stale = await other.link();
    expect(runtime.read(stale).kind).toBe("read");
    await other.owner.call("device.revoke", { deviceId: (await other.devices())[0]!.id });
    time += ENGINE_CODE_MS + 1;
    // Used once elsewhere, then refused here past its time.
    const elsewhere = await app(local, sealedComputerStore(join(tempDir("kept-"), "other"), null));
    expect(await elsewhere.runtime.connect(stale)).toEqual({ kind: "connected" });
    expect(await runtime.connect(stale)).toEqual({ kind: "expired" });

    // It remembers only the latest few codes: one pushed out by later ones reads as used.
    const pushedOut = await other.link();
    runtime.read(pushedOut);
    for (let more = 0; more < SEEN_CODES; more += 1)
      runtime.read(engineLink(other.host, `${"A".repeat(19)}${"BCDEFGHIJK"[more]!}`));
    time += ENGINE_CODE_MS + 1;
    const another = await app(local, sealedComputerStore(join(tempDir("kept-"), "other"), null));
    expect(await another.runtime.connect(pushedOut)).toEqual({ kind: "connected" });
    expect(await runtime.connect(pushedOut)).toEqual({ kind: "used" });

    const closed = await otherComputer();
    const nowhere = await closed.link();
    await closed.owner.stop();
    await closed.engine.close();
    expect(await runtime.connect(nowhere)).toEqual({ kind: "unreachable", name: "127.0.0.1" });
  });

  it("names the computer when a Connect can't go ahead", async () => {
    const local = await thisMac();
    const other = await otherComputer();
    const { runtime } = await app(
      local,
      sealedComputerStore(join(tempDir("kept-"), "other"), null),
    );
    const [first, second] = [await other.link(), await other.link()];
    // A second Connect while the first is under way.
    const [one, two] = await Promise.all([runtime.connect(first), runtime.connect(second)]);
    expect(one).toEqual({ kind: "connected" });
    expect(two).toEqual({
      kind: "failed",
      name: "127.0.0.1",
      reason: "A computer is being added or removed. Try again when that's done.",
    });
  });

  it("makes a phone's code on the other engine", async () => {
    const local = await thisMac();
    const other = await otherComputer();
    const { runtime } = await app(
      local,
      sealedComputerStore(join(tempDir("kept-"), "other"), null),
    );
    expect(await runtime.phoneCode()).toEqual({ kind: "failed" });
    expect(await runtime.connect(await other.link())).toEqual({ kind: "connected" });
    await connectedTo(runtime, "studio");
    const made = await runtime.phoneCode();
    if (made.kind !== "made") throw new Error("no code");
    expect(made.link).toMatch(
      new RegExp(`^clawtrate://pair\\?host=127\\.0\\.0\\.1%3A${other.engine.port}&code=`),
    );
    // #4551: it names that engine's key.
    expect(made.link).toMatch(/&key=[\w-]{43}$/);
    // A phone pairs with it there.
    const phone = await app(
      await thisMac(),
      sealedComputerStore(join(tempDir("kept-"), "other"), null),
    );
    expect(await phone.runtime.connect(made.link)).toEqual({ kind: "connected" });
    expect(await other.devices()).toHaveLength(2);
  });

  it("Paired devices: on the computer this app's own device there, and none on this Mac's own engine", async () => {
    const local = await thisMac();
    const other = await otherComputer();
    const { runtime } = await app(
      local,
      sealedComputerStore(join(tempDir("kept-"), "other"), null),
    );
    // This Mac's own engine lets the app in without a device.
    expect(runtime.devicesOn()).toEqual({ client: local.client, self: null });
    expect(await runtime.connect(await other.link())).toEqual({ kind: "connected" });
    await connectedTo(runtime, "studio");
    const on = runtime.devicesOn();
    const [own] = await other.devices();
    expect(on?.self).toBe(own!.id);
    expect(on?.client).not.toBe(local.client);
    expect(on?.client.state.connection.gatewayId).toBe(other.owner.state.connection.gatewayId);
    await runtime.use("this");
    expect(runtime.devicesOn()).toEqual({ client: local.client, self: null });
  });

  it("answers only the app's own page, and only with values; this Mac is named by its own name", async () => {
    const local = await thisMac();
    const { runtime } = await app(
      local,
      sealedComputerStore(join(tempDir("kept-"), "other"), null),
    );
    const text = engineLink("studio.example.net", "ABCDEFGHIJKLMNOPQRST");
    const read = { type: "otherComputerRead", text } as const;
    expect(await answerOtherComputerCommand(read, runtime, () => true)).toMatchObject({
      kind: "read",
    });
    expect(await answerOtherComputerCommand(read, runtime, () => false)).toEqual({
      kind: "invalid",
    });
    expect(await answerOtherComputerCommand(read, null, () => true)).toEqual({ kind: "invalid" });
    // Text that isn't a link names no address: the machine it was meant for.
    expect(
      await answerOtherComputerCommand(
        { type: "otherComputerConnect", text: "my password" },
        null,
        () => true,
      ),
    ).toEqual({ kind: "failed", name: "that machine" });
    const connect = { type: "otherComputerConnect", text } as const;
    expect(await answerOtherComputerCommand(connect, runtime, () => false)).toEqual({
      kind: "failed",
      name: "studio.example.net",
    });
    // Paste gets a setup link from the clipboard, written again, and nothing else: the host as
    // written, the code in the engine's case.
    expect(
      givenSetupLink(`  CLAWTRATE://pair?code=abcdefghijklmnopqrst&host=Studio.example.net `),
    ).toBe("clawtrate://pair?host=Studio.example.net&code=ABCDEFGHIJKLMNOPQRST");
    // The key stays with a link a computer made for itself, which it tells apart, and with no other.
    const key = "k".repeat(43);
    for (const [host, kept] of [
      ["127.0.0.1:4790", `&key=${key}`],
      ["studio.example.net", ""],
    ] as const) {
      const link = engineLink(host, "ABCDEFGHIJKLMNOPQRST");
      expect(givenSetupLink(`${link}&key=${key}`)).toBe(`${link}${kept}`);
    }
    for (const other of [
      "my password",
      "ws://studio.example.net/ws",
      "clawtrate://pair?host=x",
      "",
    ])
      expect(givenSetupLink(other), other).toBeNull();
    // Of one for a newer Clawtrate (#4364), the start alone, never what follows it.
    expect(givenSetupLink(" CLAWTRATE://enroll?secret=x\n")).toBe("clawtrate://enroll?");
    expect(deviceNameOf("Studio-Mac.local")).toBe("Studio-Mac");
    expect(deviceNameOf("\n")).toBe("Clawtrate Desktop");
  });
});

describe("#2112: With Tailscale on this computer", () => {
  it("discards the route after switching away and back with the same local connection", async () => {
    const local = await thisMac();
    const other = await otherComputer();
    const { runtime } = await app(
      local,
      sealedComputerStore(join(tempDir("kept-"), "other"), fakeBox()),
    );
    const tunnel = { looking: false, working: false, available: true, on: false };
    const route = Promise.withResolvers<unknown>();
    const calls: string[] = [];
    const owner: OwnerEngine = {
      get state() {
        return { connection: { ...local.client.state.connection, tunnel } };
      },
      async call(kind) {
        calls.push(kind);
        return route.promise;
      },
      onDevicePaired: () => () => {},
    };
    const host = phoneWifiHost(owner, {
      isLocal: () => runtime.devicesOn()?.client === local.client,
      subscribe: runtime.client.store.subscribe,
    });
    onTestFinished(() => host.stop());
    const { gatewayId, hello } = local.client.state.connection;
    const ask = () => host.tailscaleCode(gatewayId!, () => true);
    const pending = ask();
    expect(calls).toEqual(["tunnel.on"]);
    expect(await runtime.connect(await other.link())).toEqual({ kind: "connected" });
    await connectedTo(runtime, "studio");
    await runtime.use("this");
    expect(local.client.state.connection.hello).toBe(hello);
    route.resolve({ result: "on", host: "homelab.pictures-only.ts.net" });
    expect(await pending).toEqual({ kind: "failed", reason: "refused" });
    await runtime.use("other");
    await connectedTo(runtime, "studio");
    expect(await ask()).toEqual({ kind: "failed", reason: "refused" });
    expect(calls).toEqual(["tunnel.on"]);
  });
});

it("#3875 review: across 100 pairings, forgetting a computer closes its question exactly once", async () => {
  const count = 100;
  const local = await thisMac();
  const remote = await otherComputer(
    undefined,
    undefined,
    Array.from({ length: count }, () => [
      {
        type: "ask",
        id: "q",
        kind: "question",
        prompt: "Which notes?",
        options: [{ id: "all", label: "All" }],
      },
      { type: "say", pieces: ["Done"] },
    ]),
  );
  const { runtime } = await app(
    local,
    sealedComputerStore(join(tempDir("review-pair-"), "other"), fakeBox()),
  );
  const actor = createEngineSession(remote.owner);
  onTestFinished(() => actor.dispose());
  const { botId } = await actor.apply({
    type: "createBot",
    name: "Reviewer",
    avatar: null,
    account: null,
    provider: "codex",
    model: "",
    effort: null,
    job: "Reviews notes",
    stamp: stampOf(remote.owner.state),
  });
  const handles: { closes: number }[] = [];
  const notifications = startNotifications({
    system: {
      show(text, events) {
        const entry = { closes: 0 };
        if (text.body.includes("Has a question for you.")) handles.push(entry);
        events.shown();
        return {
          close: () => {
            entry.closes++;
            events.closed();
          },
        };
      },
    },
    file: { read: async () => null, write: async () => {} },
    platform: "darwin",
    homes: runtime,
    focused: () => false,
    current: () => runtime.client.state,
    now: () => new Date(2026, 11, 20, 12).getTime(),
    setTimer: setTimeout,
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    changed() {},
    chosen() {},
  });
  await notifications.ready;
  const unfollow = followEngine(notifications, runtime.client);
  onTestFinished(() => {
    unfollow();
    notifications.stop();
  });
  const pair = async () => {
    expect(await runtime.connect(await remote.link())).toEqual({ kind: "connected" });
    await until(
      runtime.client.store,
      (state) =>
        state.connection.gatewayId === remote.engine.engineId &&
        state.discovery.tasksRead &&
        state.bots.some((bot) => bot.id === botId),
    );
    return runtime.client.state.botHomeId!;
  };
  let homeId = await pair();
  const oldIds = new Set<string>();
  const statuses = [];
  for (let i = 0; i < count; i++) {
    const { key } = await actor.apply({ type: "createTask", botId, text: "Review", label: null });
    const rowOf = (state: ClawtrateState) =>
      state.tasksByBot[botId]?.find((row) => row.key === key);
    await until(runtime.client.store, (state) => rowOf(state)?.status === "waiting");
    expect(handles).toHaveLength(i + 1);
    oldIds.add(homeId);
    await runtime.forget(homeId);
    expect(runtime.homeClients().has(homeId)).toBe(false);
    expect(handles[i]!.closes).toBe(1);
    const question = await until(
      remote.owner.store,
      (state) => state.transcripts[key]?.questions[0],
    );
    await actor.apply({
      type: "answerQuestion",
      key,
      questionId: question.id,
      answers: { answer: [{ option: 0 }] },
    });
    await until(remote.owner.store, (state) => rowOf(state)?.status === "done");
    await actor.apply({ type: "closeSession", key });
    homeId = await pair();
    expect(oldIds.has(homeId)).toBe(false);
    statuses.push(
      await until(runtime.client.store, (state) =>
        rowOf(state)?.status === "done" ? "done" : undefined,
      ),
    );
  }
  // Neither an answer while the computer is gone nor a new pairing closes a banner again.
  expect(handles.every((entry) => entry.closes === 1)).toBe(true);
  notifications.stop();
  expect(handles.every((entry) => entry.closes === 1)).toBe(true);
  expect(statuses).toHaveLength(count);
}, 240_000);

it("#3971: a question's notification shown before its computer is added again closes once answered there, and one clicked opens its question", async () => {
  const local = await thisMac();
  const asks: ScriptStep[] = [
    {
      type: "ask",
      id: "q",
      kind: "question",
      prompt: "Which notes?",
      options: [{ id: "all", label: "All" }],
    },
    { type: "say", pieces: ["Done"] },
  ];
  const remote = await otherComputer(undefined, undefined, [asks, asks, asks]);
  const { runtime } = await app(
    local,
    sealedComputerStore(join(tempDir("review-pair-"), "other"), fakeBox()),
  );
  const actor = createEngineSession(remote.owner);
  onTestFinished(() => actor.dispose());
  const { botId } = await actor.apply({
    type: "createBot",
    name: "Reader",
    avatar: null,
    account: null,
    provider: "codex",
    model: "",
    effort: null,
    job: "Reads notes",
    stamp: stampOf(remote.owner.state),
  });
  const banners: { closes: number; chosen: () => void }[] = [];
  let chosen = 0;
  const notifications = startNotifications({
    system: {
      show(text, events) {
        const banner = { closes: 0, chosen: events.chosen };
        if (text.body.includes("Has a question for you.")) banners.push(banner);
        events.shown();
        return {
          close: () => {
            banner.closes++;
            events.closed();
          },
        };
      },
    },
    file: { read: async () => null, write: async () => {} },
    platform: "darwin",
    homes: runtime,
    focused: () => false,
    current: () => runtime.client.state,
    now: () => new Date(2026, 11, 20, 12).getTime(),
    setTimer: setTimeout,
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    changed() {},
    chosen: () => void (chosen += 1),
  });
  await notifications.ready;
  const unfollow = followEngine(notifications, runtime.client);
  onTestFinished(() => {
    unfollow();
    notifications.stop();
  });
  const pair = async () => {
    expect(await runtime.connect(await remote.link())).toEqual({ kind: "connected" });
    return until(
      runtime.client.store,
      (state) =>
        state.connection.gatewayId === remote.engine.engineId &&
        state.discovery.tasksRead != null &&
        state.bots.some((bot) => bot.id === botId) &&
        state.botHomeId,
    );
  };
  const question = async () => {
    const { key } = await actor.apply({ type: "createTask", botId, text: "Review", label: null });
    const rowOf = (state: ClawtrateState) =>
      state.tasksByBot[botId]?.find((row) => row.key === key);
    await until(runtime.client.store, (state) => rowOf(state)?.status === "waiting");
    const { id } = await until(remote.owner.store, (state) => state.transcripts[key]?.questions[0]);
    return async () => {
      await actor.apply({
        type: "answerQuestion",
        key,
        questionId: id,
        answers: { answer: [{ option: 0 }] },
      });
      await until(runtime.client.store, (state) => rowOf(state)?.status === "done");
      await actor.apply({ type: "closeSession", key });
    };
  };

  const first = await pair();
  await (
    await question()
  )();
  expect(banners.map(({ closes }) => closes)).toEqual([1]);
  // Shown, then its computer added again while it waits, then answered there.
  const answer = await question();
  expect(await pair()).toBe(first);
  expect(banners.map(({ closes }) => closes)).toEqual([1, 0]);
  await answer();
  expect(banners.map(({ closes }) => closes)).toEqual([1, 1]);
  // Clicked after its computer is added again, while it still waits: its question opens.
  const later = await question();
  await pair();
  banners[2]!.chosen();
  expect(chosen).toBe(1);
  expect(notifications.take()).toMatchObject({ botId, card: "question" });
  await later();
  // One question, one notification: none was shown again on the new session.
  expect(banners).toHaveLength(3);
});

/** The computers by setup code, as the window lists them. */
const codeHomes = (runtime: OtherComputerRuntime) =>
  (runtime.client.state.botHomes ?? []).filter((home) => home.kind === "code");

/** The notification switches over `runtime`, with a system that shows nothing. */
async function switchesOver(runtime: OtherComputerRuntime) {
  const notifications = startNotifications({
    system: { show: () => null },
    file: { read: async () => null, write: async () => {} },
    platform: "darwin",
    homes: runtime,
    focused: () => false,
    current: () => runtime.client.state,
    now: Date.now,
    setTimer: setTimeout,
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    changed() {},
    chosen() {},
  });
  onTestFinished(() => {
    notifications.stop();
  });
  await notifications.ready;
  return notifications;
}

it("#3971: a computer added again while its session is good keeps its id, its place, the person's name for it and a bot's notifications off", async () => {
  const studio = await otherComputer();
  const office = await otherComputer();
  await seedOther(studio.owner);
  const store = sealedComputerStore(join(tempDir("kept-"), "other"), fakeBox());
  const { runtime } = await app(await thisMac(), store);
  expect(await runtime.connect(await studio.link())).toEqual({ kind: "connected" });
  const first = await until(runtime.client.store, (state) => state.bots[0]);
  const botId = first.id;
  expect(first.createdAt).toEqual(expect.any(Number));
  const id = runtime.client.state.botHomeId!;
  expect(await runtime.rename(id, "Den")).toEqual({ state: "renamed" });
  const notifications = await switchesOver(runtime);
  expect((await notifications.setBot(botId, false, id)).off).toEqual([botId]);
  expect(await runtime.connect(await office.link())).toEqual({ kind: "connected" });
  const officeId = runtime.client.state.botHomeId!;
  const session = runtime.pairings().get(id);

  expect(await runtime.connect(await studio.link())).toEqual({ kind: "connected" });
  expect(runtime.pairings().get(id)).not.toBe(session);
  expect(codeHomes(runtime).map((home) => [home.id, home.current])).toEqual([
    [id, true],
    [officeId, false],
  ]);
  expect(codeHomes(runtime)[0]).toMatchObject({ name: "Den", called: "Den" });
  // Connecting can finish before the new session lists its bots. The switch follows this bot
  // only once its creation time matches, even though the computer has the same id.
  const back = await until(runtime.client.store, (state) =>
    state.bots.find((bot) => bot.id === botId),
  );
  expect(back.createdAt).toBe(first.createdAt);
  expect((await notifications.get()).off).toEqual([botId]);
  // The next launch reads it by that id too, and its earlier session is let go there.
  await runtime.written();
  expect(await store.load()).toMatchObject({ id, called: "Den", current: true });
  await expect.poll(async () => (await studio.devices()).length).toBe(1);
});

it("#3971: another engine at the same address gets an id of its own, and none of the first one's choices", async () => {
  const studio = await otherComputer();
  await seedOther(studio.owner);
  const { runtime } = await app(
    await thisMac(),
    sealedComputerStore(join(tempDir("kept-"), "other"), fakeBox()),
  );
  expect(await runtime.connect(await studio.link())).toEqual({ kind: "connected" });
  const botId = await until(runtime.client.store, (state) => state.bots[0]?.id);
  const id = runtime.client.state.botHomeId!;
  expect(await runtime.rename(id, "Den")).toEqual({ state: "renamed" });
  const notifications = await switchesOver(runtime);
  await notifications.setBot(botId, false, id);
  studio.owner.stop();
  await studio.engine.close();

  const next = await otherComputer(undefined, studio.engine.port);
  expect(next.host).toBe(studio.host);
  expect(await runtime.connect(await next.link())).toEqual({ kind: "connected" });
  const nextId = runtime.client.state.botHomeId!;
  expect(nextId).not.toBe(id);
  expect(codeHomes(runtime).map((home) => home.id)).toEqual([id, nextId]);
  expect(codeHomes(runtime)[1]).not.toHaveProperty("called");
  expect((await notifications.get()).off).toEqual([]);
});

it("#3971: the chat a window has open stays open when the computer in use is added again", async () => {
  const other = await otherComputer();
  await seedOther(other.owner);
  const { runtime } = await app(
    await thisMac(),
    sealedComputerStore(join(tempDir("kept-"), "other"), fakeBox()),
  );
  const window = runtime.session({});
  onTestFinished(() => window.dispose());
  expect(await runtime.connect(await other.link())).toEqual({ kind: "connected" });
  const key = await until(
    runtime.client.store,
    (state) =>
      Object.values(state.tasksByBot)
        .flat()
        .find((task) => task.title === "Water the roses")?.key,
  );
  await window.apply({ type: "openSession", key });
  const read = (state: ClawtrateState) => state.transcripts[key]?.status === "ready";
  await until(runtime.client.store, read);

  // The window isn't told of a new id, so it asks for nothing: the chat is read on the new session.
  expect(await runtime.connect(await other.link())).toEqual({ kind: "connected" });
  await expect.poll(() => [...window.openTasks()]).toEqual([key]);
  await until(runtime.client.store, read);
});

it("#6091: the other computer's engine hears which of its chats somebody is at, and when nobody is", async () => {
  const other = await otherComputer();
  await seedOther(other.owner);
  const said: unknown[] = [];
  const store = sealedComputerStore(join(tempDir("kept-"), "other"), fakeBox());
  const { runtime } = await app(await thisMac(), store, undefined, (url) => {
    const socket = new WebSocket(url);
    const send = socket.send.bind(socket);
    socket.send = ((data: string) => {
      const frame = JSON.parse(data) as { kind?: string; payload?: { taskId: string | null } };
      if (frame.kind === "task.present") said.push(frame.payload!.taskId);
      send(data);
    }) as typeof socket.send;
    return socket as unknown as EngineSocket;
  });
  const window = runtime.session({});
  onTestFinished(() => window.dispose());
  expect(await runtime.connect(await other.link())).toEqual({ kind: "connected" });
  const key = await until(
    runtime.client.store,
    (state) =>
      Object.values(state.tasksByBot)
        .flat()
        .find((task) => task.title === "Water the roses")?.key,
  );
  await window.apply({ type: "openSession", key });
  window.present!(key);
  window.present!(null);
  expect(said).toEqual([key, null]);
});

it("#6129: a reply in a chat a window only previews is left unread after the computer in use is added again, and one in the chat it shows is read", async () => {
  const other = await otherComputer(undefined, undefined, [
    [{ type: "say", pieces: ["Done"] }],
    [{ type: "say", pieces: ["Done"] }],
    [{ type: "say", pieces: ["Done"] }],
  ]);
  await seedOther(other.owner);
  const { runtime } = await app(
    await thisMac(),
    sealedComputerStore(join(tempDir("kept-"), "other"), fakeBox()),
  );
  const window = runtime.session({});
  onTestFinished(() => window.dispose());
  expect(await runtime.connect(await other.link())).toEqual({ kind: "connected" });
  const rows = (state: ClawtrateState) => Object.values(state.tasksByBot).flat();
  const chat = await until(
    runtime.client.store,
    (state) => rows(state).find((task) => task.title === "Water the roses")?.key,
  );
  const botId = runtime.client.state.bots[0]!.id;
  const { key: task } = await window.apply({ type: "newTask", botId, label: "Seed order" });
  await window.apply({ type: "closeSession", key: task });
  await window.apply({ type: "openSession", key: chat });
  await window.apply({ type: "openSession", key: task, preview: true });

  expect(await runtime.connect(await other.link())).toEqual({ kind: "connected" });
  await expect.poll(() => [...window.openTasks()].sort()).toEqual([chat, task].sort());
  await until(runtime.client.store, (state) =>
    [chat, task].every((key) => state.transcripts[key]?.status === "ready"),
  );
  for (const key of [chat, task])
    await window.apply({ type: "sendMessage", key, text: "Hi", mode: "auto", attachmentIds: [] });
  const done = await until(runtime.client.store, (state) => {
    const each = [chat, task].map((key) => rows(state).find((row) => row.key === key));
    return each.every((row) => row?.status === "done") && each;
  });
  expect(done.map((row) => row?.unread)).toEqual([false, true]);
});

it("#6129: a chat that was open, closed and is then only previewed is left unread after the computer in use is added again", async () => {
  const other = await otherComputer(undefined, undefined, [
    [{ type: "say", pieces: ["Done"] }],
    [{ type: "say", pieces: ["Done"] }],
  ]);
  await seedOther(other.owner);
  const { runtime } = await app(
    await thisMac(),
    sealedComputerStore(join(tempDir("kept-"), "other"), fakeBox()),
  );
  const window = runtime.session({});
  onTestFinished(() => window.dispose());
  expect(await runtime.connect(await other.link())).toEqual({ kind: "connected" });
  const rows = (state: ClawtrateState) => Object.values(state.tasksByBot).flat();
  const key = await until(
    runtime.client.store,
    (state) => rows(state).find((task) => task.title === "Water the roses")?.key,
  );
  await window.apply({ type: "openSession", key });
  await window.apply({ type: "closeSession", key });
  await window.apply({ type: "openSession", key, preview: true });

  expect(await runtime.connect(await other.link())).toEqual({ kind: "connected" });
  await expect.poll(() => [...window.openTasks()]).toEqual([key]);
  await until(runtime.client.store, (state) => state.transcripts[key]?.status === "ready");
  const before = runtime.client.state.transcripts[key]!.runs.length;
  await window.apply({ type: "sendMessage", key, text: "Hi", mode: "auto", attachmentIds: [] });
  const done = await until(runtime.client.store, (state) => {
    const runs = state.transcripts[key]?.runs ?? [];
    const row = rows(state).find((each) => each.key === key);
    return runs.length > before && row?.status === "done" && row;
  });
  expect(done.unread).toBe(true);
});

/**
 * This Mac with the garden computer in use, its chat open in a window. `silence` makes the
 * connection it uses now one that is gone and not yet shown so: it reads open, and what is sent on
 * it from then on goes to `lost`, with nothing coming back; `deliver` first lets a frame through.
 * With a `key`, it was joined by a link with that key, at its name on Tailscale.
 */
async function silentlyGone({ people, key: shows }: { people?: boolean; key?: string } = {}) {
  const turns: ScriptStep[][] = [
    [{ type: "say", pieces: ["Done"] }],
    [{ type: "say", pieces: ["Done"] }],
    [{ type: "say", pieces: ["Done"] }],
  ];
  const other = await otherComputer(undefined, undefined, turns, undefined, people);
  await seedOther(other.owner);
  const sealed = sealedComputerStore(join(tempDir("kept-"), "other"), fakeBox());
  /** The next write waits for `go`, once `asked`. */
  let write: { asked(): void; go: Promise<void> } | null = null;
  const store: ComputerStore = {
    load: () => sealed.load(),
    async save(kept) {
      const waits = write;
      write = null;
      waits?.asked();
      await waits?.go;
      return sealed.save(kept);
    },
  };
  const lost: Record<string, unknown>[] = [];
  /** What went out on a connection that isn't gone. */
  const went: string[] = [];
  let heard = () => {};
  let latest = { silent: false };
  const held: { hello: boolean; go: (() => void)[] } = { hello: false, go: [] };
  let deliver = (_frame: Record<string, unknown>) => false;
  const { runtime } = await app(await thisMac(), store, undefined, (url) => {
    // Its names on Tailscale lead to it.
    const socket = new WebSocket(url.includes(".ts.net") ? `ws://${other.host}/ws` : url);
    const state = { silent: false };
    latest = state;
    const send = socket.send.bind(socket);
    socket.send = ((data: string) => {
      const frame = JSON.parse(data) as Record<string, unknown>;
      if (state.silent) {
        lost.push(frame);
        if (deliver(frame)) send(data);
        return heard();
      }
      // A new session's hello waits for the test; a code's goes.
      if (held.hello && frame.t === "hello" && !("pair" in frame))
        return void held.go.push(() => send(data));
      went.push(data);
      send(data);
    }) as typeof socket.send;
    return new Proxy(socket, {
      get: (target, key) => {
        const value = Reflect.get(target, key, target) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
      set: (target, key, value) => {
        const handler = value as ((event: unknown) => void) | null;
        const given =
          key === "onmessage" && handler
            ? (event: unknown) => (state.silent ? undefined : handler(event))
            : value;
        return Reflect.set(target, key, given, target);
      },
    }) as unknown as EngineSocket;
  });
  const window = runtime.session({});
  onTestFinished(() => window.dispose());
  /** A new code there, as a link with a `key` at a name on Tailscale. */
  const keyed = async (key: string, name = "studio") => {
    const { code } = (await other.owner.call("device.code.create", {})) as { code: string };
    return engineLink(`${name}.example.ts.net`, code, undefined, key);
  };
  const first = shows === undefined ? await other.link() : await keyed(shows);
  expect(await runtime.connect(first)).toEqual({ kind: "connected" });
  const key = await until(
    runtime.client.store,
    (state) =>
      Object.values(state.tasksByBot)
        .flat()
        .find((task) => task.title === "Water the roses")?.key,
  );
  await window.apply({ type: "openSession", key });
  await until(runtime.client.store, (state) => state.transcripts[key]?.status === "ready");
  return {
    other,
    runtime,
    store,
    window,
    key,
    lost,
    went,
    keyed,
    held,
    holdWrite() {
      const asked = Promise.withResolvers<void>();
      const go = Promise.withResolvers<void>();
      write = { asked: asked.resolve, go: go.promise };
      return { asked: asked.promise, release: go.resolve };
    },
    silence(through: (frame: Record<string, unknown>) => boolean = () => false) {
      deliver = through;
      latest.silent = true;
    },
    /** Sends `text`, and says what becomes of it, once its frame went into the gone connection. */
    async send(text: string, taskKey = key) {
      const went = new Promise<void>((resolve) => {
        heard = () => {
          if (lost.some((frame) => JSON.stringify(frame).includes(text))) resolve();
        };
      });
      const outcome = window
        .apply({ type: "sendMessage", key: taskKey, text, mode: "auto", attachmentIds: [] })
        .then(
          () => "sent",
          (error: Error & { unanswered?: true }) =>
            error.unanswered === true ? "unanswered" : error.message,
        );
      await went;
      return { outcome };
    },
    /** How many messages with `text` the other computer's engine holds in a task. */
    async holds(text: string, taskKey = key) {
      other.owner.follow(taskKey);
      other.owner.reload(taskKey);
      await until(
        other.owner.store,
        (state) => state.transcripts[taskKey]?.status === "ready" || undefined,
      );
      const { messages } = other.owner.record(taskKey)!;
      other.owner.unfollow(taskKey);
      return messages.filter((message) => JSON.stringify(message).includes(text)).length;
    },
  };
}

describe("a computer added again while its connection was already gone", () => {
  it("#4401: a message that never reached it comes back as one that couldn't be sent, and is never sent", async () => {
    const at = await silentlyGone();
    at.silence();
    const { outcome } = await at.send("Prune the hedge");
    expect(await at.runtime.connect(await at.other.link())).toEqual({ kind: "connected" });
    expect(await outcome).toBe(BACK.lost);
    expect(await at.holds("Prune the hedge")).toBe(0);
    await expect.poll(async () => (await at.other.devices()).length).toBe(1);
  });

  it("#4401: a message it did get, whose answer was lost, is never given back", async () => {
    const at = await silentlyGone();
    at.silence((frame) => frame.kind === "message.send");
    const { outcome } = await at.send("Prune the hedge");
    await expect.poll(() => at.holds("Prune the hedge")).toBe(1);
    expect(await at.runtime.connect(await at.other.link())).toEqual({ kind: "connected" });
    expect(await outcome).toBe("unanswered");
    expect(await at.holds("Prune the hedge")).toBe(1);
  });

  it("#4401: of two tasks' messages, only the one it never got comes back", async () => {
    const at = await silentlyGone();
    const botId = at.runtime.client.state.bots[0]!.id;
    const { key: second } = await at.window.apply({
      type: "createTask",
      botId,
      text: "Order seeds",
      label: null,
    });
    await at.window.apply({ type: "openSession", key: second });
    await until(
      at.runtime.client.store,
      (state) => state.transcripts[second]?.status === "ready" && state.transcripts[second],
    );
    at.silence((frame) => JSON.stringify(frame).includes("Which seeds came?"));
    const lost = await at.send("Prune the hedge");
    const got = await at.send("Which seeds came?", second);
    expect(await at.runtime.connect(await at.other.link())).toEqual({ kind: "connected" });
    expect(await lost.outcome).toBe(BACK.lost);
    expect(await got.outcome).toBe("unanswered");
    expect(await at.holds("Prune the hedge")).toBe(0);
    expect(await at.holds("Which seeds came?", second)).toBe(1);
  });

  it("#4401: nothing is said of the message until the new session is in and the old one is ended", async () => {
    const at = await silentlyGone();
    at.silence();
    const { outcome } = await at.send("Prune the hedge");
    let said = false;
    void outcome.then(() => (said = true));
    at.held.hello = true;
    const adding = at.runtime.connect(await at.other.link());
    await expect.poll(() => at.held.go.length).toBeGreaterThan(0);
    expect(said).toBe(false);
    at.held.hello = false;
    for (const go of at.held.go) go();
    expect(await adding).toEqual({ kind: "connected" });
    expect(await outcome).toBe(BACK.lost);
  });

  it("#4401: a message still comes back when its connection is found gone while the new pairing is being written", async () => {
    const at = await silentlyGone();
    const id = at.runtime.client.state.botHomeId!;
    const before = at.runtime.pairings().get(id)!;
    at.silence();
    const { outcome } = await at.send("Prune the hedge");
    const write = at.holdWrite();
    const adding = at.runtime.connect(await at.other.link());
    await write.asked;
    // The earlier session is over before the new one takes its place: its client gives up on it.
    await at.other.owner.call("device.revoke", { deviceId: before });
    await until(
      at.runtime.client.store,
      (state) => state.connection.error?.code === DEVICE_SESSION_ENDED,
    );
    write.release();
    expect(await adding).toEqual({ kind: "connected" });
    expect(await outcome).toBe(BACK.lost);
    expect(await at.holds("Prune the hedge")).toBe(0);
  });

  it("#4401: its earlier pairing is ended there the next time the two connect, after a quit too", async () => {
    const at = await silentlyGone();
    const id = at.runtime.client.state.botHomeId!;
    const before = at.runtime.pairings().get(id)!;
    at.silence();
    // The app quits with the new session kept and never let in.
    at.held.hello = true;
    void at.runtime.connect(await at.other.link());
    await expect.poll(() => at.held.go.length).toBeGreaterThan(0);
    await at.runtime.written();
    at.runtime.client.stop();
    expect(await at.store.load()).toMatchObject({ id, toEnd: [before] });
    expect((await at.other.devices()).map((device) => device.id)).toContain(before);

    const { runtime: next } = await app(await thisMac(), at.store);
    await expect
      .poll(async () => (await at.other.devices()).map((device) => device.id))
      .toEqual([next.pairings().get(id)]);
    await expect.poll(async () => (await at.store.load())?.toEnd).toBeUndefined();
  });

  it("#4401: removed before its new session is in: both pairings are ended there", async () => {
    const at = await silentlyGone();
    const id = at.runtime.client.state.botHomeId!;
    at.silence();
    const { outcome } = await at.send("Prune the hedge");
    at.held.hello = true;
    expect(await at.runtime.connect(await at.other.link())).toEqual({ kind: "connected" });
    await expect.poll(() => at.held.go.length).toBeGreaterThan(0);
    const removing = at.runtime.forget(id);
    // The message can't be asked about any more: it comes back as one that may have arrived.
    expect(await outcome).toBe(BACK.unsure);
    at.held.hello = false;
    for (const go of at.held.go) go();
    expect(await removing).toEqual({ state: "removed" });
    await expect.poll(async () => (await at.other.devices()).length).toBe(0);
  });
});

/** What `outcome` is, unless it takes longer than a few seconds. */
const soon = (outcome: Promise<string>) =>
  Promise.race([
    outcome,
    new Promise<string>((resolve) => setTimeout(() => resolve("still waiting"), 4_000)),
  ]);

const KEYS = ["k".repeat(43), "s".repeat(43)] as const;

/**
 * "Prune the hedge" is on its way there as the connection goes, and that engine then ends the
 * sign-in. `came`: the engine got it, and only its answer was lost.
 */
async function endedThere(came: boolean, how?: Parameters<typeof silentlyGone>[0]) {
  const at = await silentlyGone(how);
  const id = at.runtime.client.state.botHomeId!;
  at.silence((frame) => came && frame.kind === "message.send");
  const { outcome } = await at.send("Prune the hedge");
  if (came) await expect.poll(() => at.holds("Prune the hedge")).toBe(1);
  // The window leaves the chat: from then on only a question about the message names it.
  await at.window.apply({ type: "closeSession", key: at.key });
  let said = false;
  void outcome.then(() => (said = true));
  const end = async () => {
    await at.other.owner.call("device.revoke", { deviceId: at.runtime.pairings().get(id)! });
    await until(
      at.runtime.client.store,
      (state) => state.connection.error?.code === DEVICE_SESSION_ENDED,
    );
  };
  /** Whether anything that went out since then names the message or its chat. */
  const asked = () => at.went.some((data) => data.includes(at.key) || data.includes("Prune"));
  return { ...at, id, outcome, end, asked, said: () => said };
}

describe("a computer added again after its engine ended the sign-in", () => {
  it.each([
    ["that never reached it comes back as one that couldn't be sent", false, BACK.lost, 0],
    ["it did get stays in the chat, not given back", true, "unanswered", 1],
  ] as const)("#8754: a message %s", async (_, came, becomes, held) => {
    const at = await endedThere(came);
    await at.end();
    expect(await at.runtime.connect(await at.other.link())).toEqual({ kind: "connected" });
    expect(await at.outcome).toBe(becomes);
    expect(await at.holds("Prune the hedge")).toBe(held);
    expect(at.went.join("\n")).not.toContain("Prune the hedge");
  });

  it("#8754: another person's code there asks nothing about the message, which may have arrived", async () => {
    const at = await endedThere(true, { people: true });
    await at.end();
    at.went.length = 0;
    // Another Owner could read the chat, and end any device there.
    const invite = { name: "Sam", role: "owner" };
    const { code } = (await at.other.owner.call("person.invite", invite)) as { code: string };
    expect(await at.runtime.connect(engineLink(at.other.host, code))).toEqual({
      kind: "connected",
    });
    expect(await at.outcome).toBe(BACK.unsure);
    expect(at.runtime.client.state.connection.ownersAlone).toBe(true);
    expect(at.asked()).toBe(false);
  });

  it("#8754: at another address, the same engine by its key says that the message never came", async () => {
    const at = await endedThere(false, { key: KEYS[0] });
    await at.end();
    expect(await at.runtime.connect(await at.keyed(KEYS[0], "attic"))).toEqual({
      kind: "connected",
    });
    expect(await at.outcome).toBe(BACK.lost);
    expect(at.asked()).toBe(true);
  });

  it("#8754: an engine with another key is asked nothing about the message, whatever id it says", async () => {
    const at = await endedThere(true, { key: KEYS[0] });
    await at.end();
    at.went.length = 0;
    expect(await at.runtime.connect(await at.keyed(KEYS[1]))).toEqual({ kind: "connected" });
    expect(await at.outcome).toBe(BACK.unsure);
    await until(at.runtime.client.store, ({ bots }) => bots.length > 0);
    expect(at.asked()).toBe(false);
  });

  it("#8754: another Clawtrate at its address is asked nothing about the message", async () => {
    const at = await endedThere(true);
    await at.other.engine.close();
    const next = await otherComputer(undefined, at.other.engine.port);
    await until(
      at.runtime.client.store,
      (state) => state.connection.error?.code === DEVICE_SESSION_ENDED,
    );
    at.went.length = 0;
    expect((await at.runtime.connect(await next.link())).kind).not.toBe("failed");
    expect(await at.runtime.forget(at.id)).toEqual({ state: "removed" });
    expect(await at.outcome).toBe(BACK.unsure);
    expect(at.asked()).toBe(false);
  });

  it("#8754: with no key kept, the engine at another address is asked nothing about the message", async () => {
    const at = await endedThere(true);
    await at.end();
    at.went.length = 0;
    const { code } = (await at.other.owner.call("device.code.create", {})) as { code: string };
    expect(await at.runtime.connect(engineLink("attic.example.ts.net", code))).toEqual({
      kind: "connected",
    });
    expect(await at.outcome).toBe(BACK.unsure);
    expect(at.asked()).toBe(false);
  });

  it("#8754: a first message that makes its own chat may have arrived, said as soon as the sign-in ends", async () => {
    const at = await endedThere(false);
    const [bot] = at.runtime.client.state.bots;
    const making = at.window
      .apply({
        type: "createTask",
        botId: bot!.id,
        text: "Order seeds",
        label: null,
        pastWeekLimit: true,
      })
      .then(
        () => "made",
        (error: Error) => error.message,
      );
    await expect.poll(() => JSON.stringify(at.lost)).toContain("Order seeds");
    await at.end();
    expect(await soon(making)).toBe(BACK.unsure);
    // The one in a chat still waits for a new code.
    expect(at.said()).toBe(false);
  });

  it("#8754: removed before its new session is in, the message may have arrived, said at once", async () => {
    const at = await endedThere(false);
    await at.end();
    at.held.hello = true;
    expect(await at.runtime.connect(await at.other.link())).toEqual({ kind: "connected" });
    await expect.poll(() => at.held.go.length).toBeGreaterThan(0);
    const removing = at.runtime.forget(at.id);
    expect(await soon(at.outcome)).toBe(BACK.unsure);
    at.held.hello = false;
    for (const go of at.held.go) go();
    expect(await removing).toEqual({ state: "removed" });
  });

  it("#8754: a sign-in only another Clawtrate refused is ended on its own engine before the message is said to be unsent", async () => {
    const at = await endedThere(false);
    const { port } = at.other.engine;
    await at.other.engine.close();
    const between = await otherComputer(undefined, port);
    await until(
      at.runtime.client.store,
      (state) => state.connection.error?.code === DEVICE_SESSION_ENDED,
    );
    await between.engine.close();
    const back = await otherComputer(at.other.home, port);
    expect(await back.devices()).toHaveLength(1);
    expect(await at.runtime.connect(await back.link())).toEqual({ kind: "connected" });
    expect(await at.outcome).toBe(BACK.lost);
    expect((await back.devices()).map(({ id }) => id)).toEqual([at.runtime.pairings().get(at.id)]);
  });

  it("#8754: where the app quits before the new session is in, the message may have arrived", async () => {
    const at = await endedThere(false);
    await at.end();
    at.held.hello = true;
    void at.runtime.connect(await at.other.link());
    await expect.poll(() => at.held.go.length).toBeGreaterThan(0);
    expect(at.said()).toBe(false);
    at.runtime.client.stop();
    expect(await at.outcome).toBe(BACK.unsure);
  });
});
