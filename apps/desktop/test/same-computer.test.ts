// The app's connections to an engine at this computer's own address. The background engine is a real
// one in this process, with the scripted agent and the control socket `serve` opens; stand-ins play
// the rest.
import { ScriptedAgent } from "@clawtrate/agents";
import {
  createEngineClient,
  engineLink,
  type EngineClient,
  type EngineSocket,
} from "@clawtrate/engine-client";
import type { ClawtrateState } from "@clawtrate/core";
import { startEngine } from "@clawtrate/engine";
import { once } from "node:events";
import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { freePort } from "../../../packages/engine/test/socket.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  withOtherComputer,
  type ComputerStore,
  type Dial,
  type KeptComputer,
  type OtherComputerOptions,
} from "../src/host/other-computer.ts";
import { startHostRuntime } from "../src/host/runtime.ts";
import { dialSameComputer, reachesThisComputer, runsBeside } from "../src/host/same-computer.ts";

const SECRET = "owner-secret-6c1f-4a2b-9d0e-7b3a-11ce";
const agents = () => new Map([["codex", new ScriptedAgent({ turns: [] })]]);

/** A folder for the background engine, short enough for its control socket's path. */
function backgroundHome() {
  const parent = process.platform === "darwin" && tmpdir().length > 20 ? "/tmp" : undefined;
  return join(tempDir("same-", parent), "home");
}

/** This computer's background engine, as `serve` runs it, and its owner's client. */
async function background(home = backgroundHome(), port?: number) {
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: agents(),
    env: {},
    control: { platform: process.platform },
    computer: { host: "studio", os: "macOS 26.1", arch: "arm64" },
    // One no other test's server is given while it is closed.
    port: port ?? (await freePort()),
  });
  const owner = createEngineClient({
    credential: SECRET,
    open: (url) => new WebSocket(url) as unknown as EngineSocket,
  });
  const close = async () => {
    owner.stop();
    await engine.close();
  };
  onTestFinished(close);
  void owner.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
  await until(owner, (state) => state.connection.status === "connected");
  /** A setup link that names this computer as `name`. */
  const link = async (name = "127.0.0.1") => {
    const host = `${name}:${engine.port}`;
    const { code } = (await owner.call("device.code.create", { host })) as { code: string };
    return engineLink(host, code);
  };
  const devices = async () => (await owner.read("devices.list", {})) as { id: string }[];
  return {
    home,
    port: engine.port,
    id: owner.state.connection.gatewayId!,
    link,
    devices,
    owner,
    close,
  };
}

/** A stand-in at an address: it says `greeting` to each connection and counts what comes. */
async function standIn(port = 0, greeting?: string) {
  const received: string[] = [];
  let connections = 0;
  const server = new WebSocketServer({ host: "127.0.0.1", port });
  server.on("connection", (socket) => {
    connections += 1;
    socket.on("error", () => {});
    socket.on("message", (data) => received.push(String(data)));
    if (greeting !== undefined) socket.send(greeting);
  });
  await once(server, "listening");
  const close = async () => {
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  onTestFinished(close);
  return {
    port: (server.address() as { port: number }).port,
    received,
    connections: () => connections,
    close,
  };
}

/** A control socket in `home` that answers its nth request with `answer(n)`, and none for null. */
async function controlSays(home: string, answer: (n: number) => object | null | Promise<object>) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  let asked = 0;
  const open = new Set<Socket>();
  const server = createServer((socket) => {
    open.add(socket);
    socket.on("error", () => {});
    socket.once("data", async () => {
      const said = await answer((asked += 1));
      if (said !== null) socket.end(`${JSON.stringify(said)}\n`);
    });
  });
  server.listen(join(home, "control.sock"));
  await once(server, "listening");
  const close = async () => {
    for (const socket of open) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  onTestFinished(close);
  return { asked: () => asked, close };
}

const status = (engineId: string, port: number, start?: string) => ({
  ok: true,
  engineId,
  port,
  ...(start === undefined ? {} : { start }),
});

function until(
  client: { store: Pick<EngineClient["store"], "get" | "subscribe"> },
  is: (state: ClawtrateState) => boolean,
) {
  return new Promise<void>((resolve) => {
    const check = () => {
      if (!is(client.store.get())) return;
      stop();
      resolve();
    };
    const stop = client.store.subscribe(check);
    check();
  });
}

/** Whether a socket opens or closes, and what it brings first. */
function outcome(socket: EngineSocket) {
  const brought = vi.fn();
  socket.onmessage = brought;
  socket.onerror = () => {};
  const ended = new Promise<"open" | "closed">((resolve) => {
    socket.onopen = () => resolve("open");
    socket.onclose = () => resolve("closed");
  });
  return { ended, brought };
}

/** A list of computers in memory. */
function memory(first: KeptComputer | null = null): ComputerStore & { kept: KeptComputer | null } {
  const store = {
    kept: first,
    load: async () => structuredClone(store.kept),
    save: async (kept: KeptComputer | null) => {
      store.kept = structuredClone(kept);
      return true;
    },
  };
  return store;
}

/** The app with `home` as the background engine's folder: each dial it made, and each socket. */
async function app(
  home: string,
  store: ComputerStore,
  options: Partial<OtherComputerOptions> = {},
) {
  const local = await startHostRuntime({
    kind: "desktop",
    displayName: "Clawtrate Desktop",
    version: "0.2.0",
    engine: { home: join(tempDir("this-app-"), "home"), agents: agents(), env: {} },
  });
  const dials: { url: string; kept: Parameters<Dial>[1] }[] = [];
  const sockets: { url: string; host: string | undefined; socket: WebSocket }[] = [];
  const checked = dialSameComputer({
    home,
    open: (url, host) => {
      const socket = new WebSocket(url, host === undefined ? {} : { headers: { host } });
      sockets.push({ url, host, socket });
      return socket as unknown as EngineSocket;
    },
  });
  const runtime = await withOtherComputer({
    local,
    store,
    open: (url, kept) => {
      dials.push({ url, kept });
      return checked(url, kept);
    },
    deviceName: "Studio Mac",
    revokeWaitMs: 300,
    ...options,
  });
  let stopped: Promise<void> | undefined;
  const stop = () => (stopped ??= runtime.stop());
  onTestFinished(stop);
  const connected = () =>
    until(
      runtime.client,
      ({ connection }) => connection.status === "connected" && !!connection.otherComputer?.current,
    );
  /** The computer in use is away, and `n` more dials to it have come to nothing. */
  const tries = async (n: number) => {
    const made = dials.length + n;
    await vi.waitFor(() => expect(dials.length).toBeGreaterThan(made), { timeout: 12_000 });
    expect(runtime.client.state.connection.status).not.toBe("connected");
  };
  const tryNow = () => runtime.retryBotHome(runtime.client.state.botHomeId!);
  return { runtime, dials, sockets, connected, tries, tryNow, stop };
}

/** The app, paired with the background engine by its link and connected. */
async function paired(name?: string, options?: Partial<OtherComputerOptions>) {
  const engine = await background();
  const store = memory();
  const running = await app(engine.home, store, options);
  expect(await running.runtime.connect(await engine.link(name))).toEqual({ kind: "connected" });
  await running.connected();
  await vi.waitFor(() => expect(store.kept).toMatchObject({ name: "studio", current: true }));
  return { engine, store, ...running };
}

describe("a computer at this computer's own address", () => {
  it("connects only to the engine it was paired with, at each reconnect and each Try now", async () => {
    const { engine, store, sockets, connected, tries, tryNow } = await paired();
    const kept = structuredClone(store.kept);
    expect(kept).toMatchObject({ engineId: engine.id, host: `127.0.0.1:${engine.port}` });

    await engine.close();
    const other = await standIn(engine.port);
    const before = sockets.length;
    await tries(1);
    await tryNow();
    await tries(1);
    expect(sockets).toHaveLength(before);
    expect(other.connections()).toBe(0);
    expect(store.kept).toEqual(kept);

    // The engine is back: so is the connection, on the session kept.
    await other.close();
    const again = await background(engine.home, engine.port);
    await tryNow();
    await connected();
    expect(await again.devices()).toHaveLength(1);
    expect(store.kept).toEqual(kept);
  });

  it("connects only to the engine it was paired with, once it tries only quietly", async () => {
    const { engine, store, runtime, tries, connected } = await paired(undefined, {
      giveUpMs: 0,
      quietRetryMs: 50,
    });
    const kept = structuredClone(store.kept);
    await engine.close();
    const other = await standIn(engine.port);
    await until(runtime.client, ({ connection }) => connection.wait?.gaveUp !== undefined);
    await tries(2);
    expect(runtime.client.state.connection.wait?.gaveUp).toEqual({ why: "unreachable" });
    expect(other.connections()).toBe(0);
    expect(store.kept).toEqual(kept);

    await other.close();
    await background(engine.home, engine.port);
    await connected();
  });

  it("connects only to the engine it was paired with, as the app starts", async () => {
    const first = await paired();
    const { engine, store } = first;
    const kept = structuredClone(store.kept);
    await first.stop();
    await engine.close();
    const other = await standIn(engine.port);

    const next = await app(engine.home, store);
    await next.tries(1);
    expect(other.connections()).toBe(0);
    expect(store.kept).toEqual(kept);

    await other.close();
    await background(engine.home, engine.port);
    await next.connected();
  });

  it("connects only to the engine it was paired with, not to another one of this person's", async () => {
    const { engine, store, sockets, tries } = await paired();
    const kept = structuredClone(store.kept);
    await engine.close();
    rmSync(engine.home, { recursive: true });
    const other = await background(engine.home, engine.port);
    expect(other.id).not.toBe(engine.id);
    const before = sockets.length;
    await tries(2);
    expect(sockets).toHaveLength(before);
    expect(store.kept).toEqual(kept);
  });

  it("keeps the session while it can't tell that the engine is there", async () => {
    const { engine, store, runtime, sockets, tries, connected } = await paired();
    const kept = structuredClone(store.kept);
    await engine.close();
    const other = await standIn(engine.port, JSON.stringify({ t: "refused", reason: "revoked" }));
    // There as the app looks before it dials, and gone as it looks again.
    const control = await controlSays(engine.home, (n) =>
      n % 2 === 1 ? status(engine.id, engine.port, "one") : { ok: false, reason: "starting" },
    );
    const before = sockets.length;
    await tries(2);
    expect(sockets.length).toBeGreaterThan(before);
    expect(other.received).toEqual([]);
    expect(runtime.client.state.connection.error).toBeNull();
    expect(store.kept).toEqual(kept);

    await control.close();
    await other.close();
    await background(engine.home, engine.port);
    await connected();
  });

  it("lets go of a session only at the engine it was paired with", async () => {
    const { engine, store, runtime, dials } = await paired();
    await engine.close();
    const other = await standIn(engine.port);
    await until(runtime.client, ({ connection }) => connection.status !== "connected");
    const before = dials.length;
    expect(await runtime.forget()).toEqual({ state: "removed" });
    expect(dials.length).toBeGreaterThan(before);
    expect(other.connections()).toBe(0);
    expect(store.kept).toBeNull();
  });

  it("lets go of a pairing it couldn't keep only at the engine it was paired with", async () => {
    const engine = await background();
    let other: Awaited<ReturnType<typeof standIn>> | undefined;
    const store = memory();
    const { runtime, dials, sockets } = await app(engine.home, {
      ...store,
      save: async () => {
        const gone = once(sockets.at(-1)!.socket, "close");
        await engine.close();
        await gone;
        other = await standIn(engine.port);
        throw new Error("nothing is kept");
      },
    });
    expect(await runtime.connect(await engine.link())).toMatchObject({ kind: "failed" });
    // The code's dial, then the new session's.
    expect(dials.map(({ kept }) => kept)).toEqual([undefined, { engineId: engine.id }]);
    expect(sockets).toHaveLength(1);
    expect(other!.connections()).toBe(0);
  });

  it("gives a setup code only to this computer's own engine", async () => {
    const engine = await background();
    const other = await standIn();
    const { runtime } = await app(engine.home, memory());
    // Another address than the engine's, and then the engine's once it isn't there.
    expect(
      await runtime.connect(engineLink(`127.0.0.1:${other.port}`, "A".repeat(20))),
    ).toMatchObject({
      kind: "unreachable",
    });
    expect(other.connections()).toBe(0);
    const link = await engine.link();
    await engine.close();
    const there = await standIn(engine.port);
    expect(await runtime.connect(link)).toMatchObject({ kind: "unreachable" });
    expect(there.connections()).toBe(0);
  });

  it("connects by each name of this computer, as the engine it was paired with there", async () => {
    const { engine, store, sockets, connected, tryNow } = await paired("localhost");
    expect(store.kept?.host).toBe(`localhost:${engine.port}`);
    await engine.close();
    await background(engine.home, engine.port);
    await tryNow();
    await connected();
    for (const { url, host } of sockets)
      expect([url, host]).toEqual([`ws://127.0.0.1:${engine.port}/ws`, `localhost:${engine.port}`]);
  });

  it("takes this person's own engine for one saved without its id, and saves the id once", async () => {
    const first = await paired();
    const { engine, store } = first;
    const kept = structuredClone(store.kept)!;
    await first.stop();
    const older = { ...kept };
    delete older.engineId;
    store.kept = older;

    const next = await app(engine.home, store);
    await next.connected();
    await vi.waitFor(() => expect(store.kept).toEqual(kept));
    expect(next.dials[0]!.kept).not.toHaveProperty("engineId");
  });

  it("ends the session when the engine it was paired with says so", async () => {
    const { engine, store, runtime } = await paired();
    const kept = structuredClone(store.kept)!;
    await engine.owner.call("device.revoke", { deviceId: kept.device.id });
    await until(runtime.client, ({ connection }) => connection.status === "error");
    expect(runtime.client.state.connection.error?.code).toBe("DEVICE_SESSION_ENDED");
    // The computer stays listed, with no session to connect with.
    const ended = { ...kept, device: { id: kept.device.id, token: "" }, current: false };
    await vi.waitFor(() => expect(store.kept).toEqual(ended));
  });
});

describe("the check before a connection to this computer opens", () => {
  /** A dial for the engine `paired` at a stand-in's port, while the control socket says `says`. */
  async function dialled(
    says: (port: number) => (n: number) => object | null | Promise<object>,
    greeting?: string,
    kept: { engineId?: string } = { engineId: "paired" },
  ) {
    const home = backgroundHome();
    const other = await standIn(0, greeting);
    const control = await controlSays(home, says(other.port));
    const arrived = vi.fn();
    const dial = dialSameComputer({
      home,
      lookMs: 200,
      open: (url, host) => {
        const socket = new WebSocket(url, { headers: { host: host! } });
        socket.on("message", arrived);
        return socket as unknown as EngineSocket;
      },
    });
    const again = () => dial(`ws://127.0.0.1:${other.port}/ws`, kept);
    const socket = again();
    const { ended, brought } = outcome(socket);
    socket.send("too early");
    return { other, control, arrived, socket, ended, brought, again };
  }

  it.each([
    ["an engine is busy", { ok: false, reason: "busy" }],
    ["an engine is still starting", { ok: false, reason: "starting" }],
    ["no answer comes in time", null],
    ["the answer names no engine", { ok: true }],
  ])("dials nothing while %s", async (_, answer) => {
    const { other, ended } = await dialled(() => () => answer);
    expect(await ended).toBe("closed");
    expect(other.connections()).toBe(0);
  });

  it.each([
    ["another engine", (port: number) => status("another", port, "one")],
    ["an engine at another port", (port: number) => status("paired", port + 1, "one")],
    [
      "an engine that isn't open to apps",
      (port: number) => ({ ...status("paired", port, "one"), ok: false, reason: "settling" }),
    ],
  ])("dials nothing for %s", async (_, says) => {
    const { other, ended } = await dialled((port) => () => says(port));
    expect(await ended).toBe("closed");
    expect(other.connections()).toBe(0);
  });

  it.each([
    ["it is gone", () => ({ ok: false, reason: "starting" })],
    ["another engine is there", (port: number) => status("another", port, "one")],
    ["it started again", (port: number) => status("paired", port, "two")],
    ["it is at another port", (port: number) => status("paired", port + 1, "one")],
  ])("opens nothing when, once connected, %s", async (_, second) => {
    const { other, control, ended } = await dialled(
      (port) => (n) => (n === 1 ? status("paired", port, "one") : second(port)),
    );
    expect(await ended).toBe("closed");
    expect(control.asked()).toBe(2);
    expect(other.received).toEqual([]);
  });

  it("opens nothing for a computer saved without its id when another engine is there once connected", async () => {
    const { control, other, ended } = await dialled(
      (port) => (n) => status(n === 1 ? "one" : "another", port),
      undefined,
      {},
    );
    expect(await ended).toBe("closed");
    expect(control.asked()).toBe(2);
    expect(other.received).toEqual([]);
  });

  it("hands on nothing that comes before it opens", async () => {
    const looked = Promise.withResolvers<object>();
    const { arrived, ended, brought } = await dialled(
      (port) => (n) => (n === 1 ? status("paired", port, "one") : looked.promise),
      "early",
    );
    await vi.waitFor(() => expect(arrived).toHaveBeenCalledOnce());
    looked.resolve({ ok: false, reason: "busy" });
    expect(await ended).toBe("closed");
    expect(brought).not.toHaveBeenCalled();
  });

  it("closes without dialling when it is let go as it looks", async () => {
    const looked = Promise.withResolvers<object>();
    const asked = Promise.withResolvers<void>();
    let port = 0;
    const { other, socket, ended, again } = await dialled((at) => () => {
      port = at;
      asked.resolve();
      return looked.promise;
    });
    await asked.promise;
    socket.close();
    looked.resolve(status("paired", port, "one"));
    expect(await ended).toBe("closed");
    expect(socket.readyState).toBe(WebSocket.CLOSED);
    // A later dial, which looks after it, is the only one there.
    expect(await outcome(again()).ended).toBe("open");
    expect(other.connections()).toBe(1);
  });

  it.each([
    ["one that names its start", "one"],
    ["an older one that names none", undefined],
  ])("opens at the engine it was paired with, %s", async (_, start) => {
    const { other, socket, ended } = await dialled((port) => () => status("paired", port, start));
    expect(await ended).toBe("open");
    socket.send("hello");
    await vi.waitFor(() => expect(other.received).toEqual(["hello"]));
    const closed = outcome(socket).ended;
    socket.close();
    expect(await closed).toBe("closed");
  });

  it("looks only in a folder that is this person's alone", async () => {
    const root = backgroundHome();
    const real = join(root, "real");
    const other = await standIn();
    const control = await controlSays(real, () => status("paired", other.port, "one"));
    const from = (home: string) =>
      outcome(dialSameComputer({ home })(`ws://127.0.0.1:${other.port}/ws`, { engineId: "paired" }))
        .ended;
    symlinkSync(real, join(root, "link"));
    expect(await from(join(root, "link"))).toBe("closed");
    expect(await from(join(root, "missing"))).toBe("closed");
    chmodSync(real, 0o777);
    expect(await from(real)).toBe("closed");
    expect(control.asked()).toBe(0);
    chmodSync(real, 0o700);
    const uid = vi.spyOn(process, "getuid").mockReturnValue(process.getuid!() + 1);
    expect(await from(real)).toBe("closed");
    uid.mockRestore();
    expect(control.asked()).toBe(0);
    expect(await from(real)).toBe("open");
  });

  it.each([
    "ws://127.0.0.1:4790/ws",
    "ws://localhost:4790/ws",
    "ws://[::1]:4790/ws",
    "wss://LOCALHOST:4790/ws",
    "wss://localhost.:4790/ws",
    "wss://app.localhost:4790/ws",
    "wss://127.0.0.1:4790/ws",
    "wss://127.1:4790/ws",
    "wss://127.2:4790/ws",
    "wss://2130706433:4790/ws",
    "wss://0x7f000001:4790/ws",
    "wss://0.0.0.0:4790/ws",
    "wss://[::]:4790/ws",
    "wss://[0:0:0:0:0:0:0:1]:4790/ws",
    "wss://[::ffff:127.0.0.1]:4790/ws",
    // Unencrypted goes only to this computer, so a name that isn't known is checked too.
    "ws://studio.example.com:4790/ws",
  ])("covers this computer by any spelling: %s", async (url) => {
    expect(reachesThisComputer(url)).toBe(true);
    const open = vi.fn<(url: string, host?: string) => EngineSocket>();
    const dial = dialSameComputer({ home: join(backgroundHome(), "none"), open });
    expect(await outcome(dial(url)).ended).toBe("closed");
    expect(open).not.toHaveBeenCalled();
  });

  it.each([
    "wss://studio.example.com/ws",
    "wss://localhost.example.com/ws",
    "wss://128.1:4790/ws",
    "wss://[2001:db8::1]:4790/ws",
  ])("dials another computer at once, with no look here: %s", async (url) => {
    const home = backgroundHome();
    const control = await controlSays(home, () => ({ ok: false, reason: "busy" }));
    const socket = {} as EngineSocket;
    const open = vi.fn((_url: string, _host?: string) => socket);
    expect(dialSameComputer({ home, open })(url, { engineId: "paired" })).toBe(socket);
    expect(open.mock.calls).toEqual([[url]]);
    expect(control.asked()).toBe(0);
  });
});

describe("whether this app runs on an engine's computer", () => {
  const AWAY = "wss://studio.example.com/ws";

  it("#4124: here at this computer's own address, with no look in its folder", async () => {
    const home = backgroundHome();
    const control = await controlSays(home, () => ({ ok: false, reason: "busy" }));
    const runsHere = runsBeside({ home });
    expect(await runsHere("one", "wss://localhost:4790/ws")).toBe(true);
    expect(await runsHere("one", "ws://127.0.0.1:4790/ws")).toBe(true);
    expect(control.asked()).toBe(0);
  });

  it("#4124: by the engine in this computer's folder: here when it is that one, else on another computer", async () => {
    const home = backgroundHome();
    await controlSays(home, () => status("one", 4790));
    const runsHere = runsBeside({ home });
    // By another address, and over SSH, which gives none.
    for (const url of [AWAY, undefined]) {
      expect(await runsHere("one", url)).toBe(true);
      expect(await runsHere("two", url)).toBe(false);
    }
  });

  it("#4124: on another computer when this one has no such folder", async () => {
    const runsHere = runsBeside({ home: join(backgroundHome(), "none") });
    expect(await runsHere("one", AWAY)).toBe(false);
    expect(await runsHere("one")).toBe(false);
  });

  it.each([
    ["is busy", { ok: false, reason: "busy" }],
    ["is still starting", { ok: false, reason: "starting" }],
    ["doesn't answer in time", null],
    ["names no engine", { ok: true }],
  ])("#4124: can't be told while the engine in that folder %s", async (_, answer) => {
    const home = backgroundHome();
    await controlSays(home, () => answer);
    const runsHere = runsBeside({ home, lookMs: 200 });
    expect(await runsHere("one", AWAY)).toBeUndefined();
    expect(await runsHere("one")).toBeUndefined();
  });

  it("#4124: can't be told where the folder can't be looked at", async () => {
    const parent = backgroundHome();
    mkdirSync(parent, { recursive: true });
    writeFileSync(join(parent, "file"), "");
    expect(await runsBeside({ home: join(parent, "file", "home") })("one")).toBeUndefined();
  });

  it("#4124: can't be told by a folder whose engine is stopped, or one that isn't this user's alone", async () => {
    const home = backgroundHome();
    const control = await controlSays(home, () => status("two", 4790));
    const runsHere = runsBeside({ home });
    chmodSync(home, 0o770);
    expect(await runsHere("one")).toBeUndefined();
    chmodSync(home, 0o700);
    expect(await runsHere("one")).toBe(false);
    await control.close();
    expect(await runsHere("one")).toBeUndefined();
    const link = join(backgroundHome(), "..", "link");
    symlinkSync(join(home, "none"), link);
    expect(await runsBeside({ home: link })("one")).toBeUndefined();
  });
});
