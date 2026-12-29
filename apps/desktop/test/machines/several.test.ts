// Several computers at once: machines reached over SSH, each over a made-up transport in front of
// a real engine in this process, and computers paired by setup code, each a real engine here. Each
// is its own entry: adding one never replaces another, and what one does leaves the others alone.
import type { ClawtrateState } from "@clawtrate/core";
import type { SecretBox } from "@clawtrate/core/node";
import { startEngine } from "@clawtrate/engine";
import {
  createEngineClient,
  NOT_CONNECTED,
  PING_AFTER_MS,
  SILENT_MS,
  type EngineClient,
  engineLink,
  type EngineSocket,
  type PairedDevice,
} from "@clawtrate/engine-client";
import type { Answer, Transport } from "@clawtrate/machines";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { connect as dial, createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { setTimeout as later } from "node:timers/promises";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { tempDir } from "../../../../test/temp-dir.ts";
import {
  sealedMachineStore,
  withMachines,
  type KeptMachines,
  type MachineStore,
} from "../../src/host/machines.ts";
import {
  botHome,
  sealedComputerStore,
  withOtherComputer,
  type ComputerStore,
} from "../../src/host/other-computer.ts";
import { startHostRuntime } from "../../src/host/runtime.ts";
import { throughSocket } from "../../src/host/machine-socket.ts";
import { pairingId } from "../../src/host/saved-view.ts";
import { answerMachineCommand } from "../../src/main/machine-commands.ts";
import { answerOtherComputerCommand } from "../../src/main/other-computer-commands.ts";
import {
  agents,
  boxTransport,
  chat,
  heldWaits,
  engineBox,
  PKG,
  seedBox,
  showingNoKey,
  socketInFront,
  stampOf,
  until,
  type Say,
} from "./engine-box.ts";

/** A stand-in for the system's secure storage: what it seals isn't the text. */
const fakeBox = (): SecretBox => ({
  available: async () => true,
  encrypt: async (text) => Buffer.from(text, "utf8").map((byte) => byte ^ 0x5a),
  decrypt: async (data) =>
    Buffer.from(Buffer.from(data).map((byte) => byte ^ 0x5a)).toString("utf8"),
});

const SECRET = "owner-secret-1c8a-4b2e-9d07-33ff";
const botNames = (state: ClawtrateState) => state.bots.map((bot) => bot.name).sort();

/** This Mac's engine, as the app runs it, with one bot. */
async function thisMac() {
  const runtime = await startHostRuntime({
    kind: "desktop",
    displayName: "Clawtrate Desktop",
    version: "0.2.0",
    engine: { home: join(tempDir("mac-"), "home"), agents: agents(), env: {} },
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

/**
 * A computer paired by setup code: its engine, named `host`, with one bot, and a code for it. With
 * no `bot`, its engine has what `home` holds already.
 */
async function codeComputer(
  host: string,
  bot: string | null,
  home = join(tempDir("code-"), "home"),
  programs = agents(),
) {
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: programs,
    env: {},
    computer: { host, os: "macOS 26.1", arch: "arm64" },
  });
  onTestFinished(() => engine.close());
  const owner = createEngineClient({
    credential: SECRET,
    open: (url) => new WebSocket(url) as unknown as EngineSocket,
  });
  onTestFinished(() => owner.stop());
  void owner.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
  await until(owner.store, (state) => state.connection.status === "connected");
  if (bot !== null) await seedBox(owner, bot);
  const link = async () => {
    const { code } = (await owner.call("device.code.create", {})) as { code: string };
    return engineLink(`127.0.0.1:${engine.port}`, code);
  };
  const devices = async () =>
    (await owner.read("devices.list", {})) as { id: string; name: string }[];
  return { engine, owner, link, devices };
}

/** One transport in front of several made-up boxes, each reached by its own SSH name. */
function routed(boxes: Record<string, ReturnType<typeof boxTransport>>): Transport {
  const of = (name: string) => {
    const box = boxes[name];
    if (box === undefined) throw new Error(`no box is named ${name}`);
    return box.transport;
  };
  const any = Object.values(boxes)[0]!.transport;
  return {
    run: (name, command, options) => of(name).run(name, command, options),
    resolve: (name, options) => of(name).resolve(name, options),
    known: (...args) => any.known(...args),
    newKey: (name, host, options) => of(name).newKey(name, host, options),
    keepKey: (...args) => any.keepKey(...args),
    forward: (name, port, options) => of(name).forward(name, port, options),
    settingsText: (options) => any.settingsText(options),
    peersText: (options) => any.peersText(options),
  };
}

/** Two made-up boxes, `box` with Ada and `mini` with Bea, and the transport in front of both. */
async function twoBoxes(say: { box?: Say; mini?: Say } = {}) {
  const box = await engineBox();
  const mini = await engineBox();
  await seedBox(box.owner, "Ada");
  await seedBox(mini.owner, "Bea");
  const fakes = { box: boxTransport(box, say.box), mini: boxTransport(mini, say.mini) };
  return { box, mini, fakes, transport: routed(fakes) };
}

/** Where the app keeps its machines and its computers paired by code, between starts. */
const keptFiles = () => ({
  machines: join(tempDir("kept-"), "machine"),
  computers: join(tempDir("kept-"), "other"),
});

/** The app's runtime, this Mac's, the computers by code over it, and the machines over both. */
async function app(
  local: Awaited<ReturnType<typeof thisMac>>,
  transport: Transport,
  files: ReturnType<typeof keptFiles>,
  codeStore: ComputerStore = sealedComputerStore(files.computers, fakeBox()),
  sshStore: MachineStore = sealedMachineStore(files.machines, fakeBox()),
  dialled: string[] = [],
  change: Partial<Parameters<typeof withOtherComputer>[0]> = {},
  changeSsh: Partial<Parameters<typeof withMachines>[0]> = {},
) {
  const computers = await withOtherComputer({
    local,
    store: codeStore,
    open: (url) => {
      dialled.push(url);
      return new WebSocket(url) as unknown as EngineSocket;
    },
    deviceName: "Studio Mac",
    revokeWaitMs: 2_000,
    ...change,
  });
  const runtime = await withMachines({
    computers,
    transport,
    store: sshStore,
    pkg: PKG,
    deviceName: "Studio Mac",
    revokeWaitMs: 2_000,
    retryFirstMs: 50,
    open: showingNoKey(),
    ...changeSsh,
  });
  onTestFinished(() => runtime.close());
  return runtime;
}
type App = Awaited<ReturnType<typeof app>>;

/** Adds the machine `name` and waits for its run to end, which it says. */
async function addMachine(runtime: App, name: string) {
  runtime.add(name);
  const run = await until(runtime.client.store, (state) => {
    const ran = state.connection.machine?.run;
    return ran?.name === name && ran.status !== "running" && ran;
  });
  expect(run.status).toBe("done");
}

/** Every computer kept here, of either kind, as the window lists them. */
const entries = (runtime: App) =>
  (runtime.client.state.botHomes ?? []).flatMap(({ id, kind, name, current, connected }) =>
    kind === "ssh" || kind === "code" ? [{ id, kind, name, current, connected }] : [],
  );

/** A press of a button for a machine over SSH, answered as the host answers the window. */
const press = <C extends Parameters<typeof answerMachineCommand>[0]>(runtime: App, command: C) =>
  answerMachineCommand(
    command,
    runtime,
    () => true,
    async () => {},
  );
/** A press of a button for a computer by setup code, answered as the host answers the window. */
const pressCode = <C extends Parameters<typeof answerOtherComputerCommand>[0]>(
  runtime: App,
  command: C,
) => answerOtherComputerCommand(command, runtime, () => true);
/** The latest run for `name`, once it ended. */
const ended = (runtime: App, name: string) =>
  until(runtime.client.store, (state) => {
    const ran = state.connection.machine?.run;
    return ran?.name === name && ran.status !== "running" && ran;
  });

/** The id of the entry named `name`. */
const idOf = (runtime: App, name: string) => {
  const entry = entries(runtime).find((each) => each.name === name);
  if (entry === undefined) throw new Error(`no computer is named ${name}`);
  return entry.id;
};

/** Each entry's client, by the entry's name, once it is connected to its own engine. */
const connectedEach = (runtime: App) =>
  until(runtime.client.store, () => {
    const clients = runtime.homeClients();
    const kept = entries(runtime);
    const each = kept.map((entry) => clients.get(entry.id));
    return (
      each.every((client) => client?.state.connection.status === "connected") &&
      Object.fromEntries(kept.map((entry, i) => [entry.name, each[i]!]))
    );
  });

/** Switches to the entry named `name`, and waits for its own bots. */
async function switchTo(runtime: App, name: string, bots: string) {
  const id = idOf(runtime, name);
  await until(runtime.client.store, () => runtime.useBotHome(id));
  return until(
    runtime.client.store,
    (state) => state.botHomeId === id && botNames(state).join() === bots && state,
  );
}

const NAMES = ["box", "mini", "office", "studio"];

/** Two machines over SSH and two computers by setup code, added one after the other. */
async function four() {
  const local = await thisMac();
  const { box, mini, fakes, transport } = await twoBoxes();
  const studio = await codeComputer("studio", "Cy");
  const office = await codeComputer("office", "Dee");
  const files = keptFiles();
  const runtime = await app(local, transport, files);
  await addMachine(runtime, "box");
  await addMachine(runtime, "mini");
  expect((await runtime.connect(await studio.link())).kind).toBe("connected");
  expect((await runtime.connect(await office.link())).kind).toBe("connected");
  // Each computer by code is named once its engine has said its name.
  await until(runtime.client.store, () =>
    NAMES.every((name) => entries(runtime).some((each) => each.name === name)),
  );
  return { local, box, mini, fakes, studio, office, files, runtime };
}

describe("an open SSH forward that stops carrying traffic", () => {
  async function setup(...retries: number[]) {
    vi.useFakeTimers({ toFake: ["Date", "performance"] });
    onTestFinished(() => void vi.useRealTimers());
    const waits = heldWaits(PING_AFTER_MS, 5_000, ...retries);
    const { transport, fakes, mini } = await twoBoxes();
    const sockets: EngineSocket[] = [];
    const runtime = await app(
      await thisMac(),
      transport,
      keptFiles(),
      undefined,
      undefined,
      [],
      {},
      {
        open: showingNoKey((path, url) => {
          const socket = throughSocket(path, url);
          sockets.push(socket);
          return socket;
        }),
      },
    );
    await addMachine(runtime, "box");
    await addMachine(runtime, "mini");
    await switchTo(runtime, "mini", "Bea");
    const clients = await connectedEach(runtime);
    const socket = sockets.at(-1)!;
    return { runtime, fakes, clients, socket, sockets, mini, waits };
  }

  it("#6092: on wake each machine waits for an answer, replaces a silent forward and keeps a message once", async () => {
    const { runtime, fakes, clients, socket, mini, waits } = await setup();
    const { send, received } = await chat(runtime, mini.owner);
    socket.onmessage = () => {};
    const sent = send("Water the roses").then(
      () => "sent",
      (error: unknown) => error,
    );
    await received("Water the roses");
    const writes: string[] = [];
    socket.send = (data) => writes.push(data);
    vi.setSystemTime(Date.now() + 3_600_000);
    runtime.afterWake();
    runtime.afterWake();
    expect(runtime.client.state.connection.status).toBe("reconnecting");
    expect(entries(runtime).map((entry) => entry.connected)).toEqual([false, false]);
    await expect(send("And the beans")).rejects.toThrow(NOT_CONNECTED);
    expect(writes).toEqual([JSON.stringify({ t: "ping" })]);
    await until(clients.box!.store, (state) => state.connection.status === "connected");
    expect(clients.mini!.sendsNow()).toBe(false);
    expect(fakes.box.forwards).toHaveLength(1);
    vi.advanceTimersByTime(5_000);
    waits.pass(5_000);
    await connectedEach(runtime);
    expect(fakes.mini.forwards).toHaveLength(2);
    expect(await sent).toBe("sent");
    await send("And the beans");
    expect(await received("And the beans")).toBe(1);
    expect(await received("Water the roses")).toBe(1);
  });

  it("#6092: a late reply from before sleep cannot stand in for the wake check, and a slow reply keeps the tunnel", async () => {
    const { runtime, fakes, socket, waits } = await setup();
    const hear = socket.onmessage!;
    socket.onmessage = () => {};
    socket.send = () => {};
    vi.advanceTimersByTime(PING_AFTER_MS);
    waits.pass(PING_AFTER_MS);
    runtime.afterWake();
    const pong = { data: JSON.stringify({ t: "pong" }) } as never;
    hear(pong);
    expect(runtime.client.state.connection.status).toBe("reconnecting");
    vi.advanceTimersByTime(4_900);
    hear(pong);
    expect(runtime.client.state.connection.status).toBe("connected");
    vi.advanceTimersByTime(100);
    waits.pass(5_000);
    expect(runtime.client.state.connection.status).toBe("connected");
    expect(fakes.mini.forwards).toHaveLength(1);
  });

  it("#6092: waking again without a network leaves the staggered SSH retries and backoff alone", async () => {
    const { runtime, fakes, sockets, waits } = await setup(50, 100, 300);
    for (const socket of sockets) socket.send = () => {};
    for (const fake of Object.values(fakes)) {
      fake.say.down = true;
      fake.calls.length = 0;
    }
    runtime.afterWake();
    vi.advanceTimersByTime(5_000);
    waits.pass(5_000);
    const tries = () =>
      Object.values(fakes).map((fake) => fake.calls.filter((call) => call === "status").length);
    runtime.afterWake();
    expect(tries()).toEqual([0, 0]);
    waits.pass(50);
    await later(0);
    expect(tries()).toEqual([1, 0]);
    runtime.afterWake();
    waits.pass(50);
    await later(0);
    expect(tries()).toEqual([1, 0]);
    waits.pass(100);
    waits.pass(300);
    await until(runtime.client.store, (state) => state.connection.wait?.failed === 1);
    expect(tries()).toEqual([2, 1]);
  });

  it("#6092: without a wake event an idle SSH machine is checked and a silent tunnel is replaced", async () => {
    const { runtime, fakes, socket, waits } = await setup();
    socket.onmessage = () => {};
    const writes: string[] = [];
    socket.send = (data) => writes.push(data);
    for (let ms = PING_AFTER_MS; ms < SILENT_MS; ms += PING_AFTER_MS) {
      vi.advanceTimersByTime(PING_AFTER_MS);
      waits.pass(PING_AFTER_MS);
    }
    expect(writes).toContain(JSON.stringify({ t: "ping" }));
    vi.advanceTimersByTime(SILENT_MS % PING_AFTER_MS);
    waits.pass(SILENT_MS % PING_AFTER_MS);
    expect(runtime.client.state.connection.status).toBe("reconnecting");
    await connectedEach(runtime);
    expect(fakes.mini.forwards).toHaveLength(2);
  });
});

describe("several computers", () => {
  it("keeps two machines over SSH and two computers by setup code, each reachable on its own", async () => {
    const { box, mini, studio, office, files, runtime } = await four();

    // Adding one never replaced another: all four are kept, each its own entry with its own id.
    const kept = entries(runtime);
    expect(kept.map((each) => [each.name, each.kind]).sort()).toEqual([
      ["box", "ssh"],
      ["mini", "ssh"],
      ["office", "code"],
      ["studio", "code"],
    ]);
    expect(new Set(kept.map((each) => each.id)).size).toBe(4);
    expect(runtime.client.state.connection.machine?.list?.map((each) => each.name)).toEqual([
      "box",
      "mini",
    ]);
    // Each has its own client, connected to its own engine: none was let go.
    const clients = await connectedEach(runtime);
    expect(clients.box!.state.connection.gatewayId).toBe(box.engine.engineId);
    expect(clients.mini!.state.connection.gatewayId).toBe(mini.engine.engineId);
    expect(clients.studio!.state.connection.gatewayId).toBe(studio.engine.engineId);
    expect(clients.office!.state.connection.gatewayId).toBe(office.engine.engineId);
    expect(new Set(Object.values(clients)).size).toBe(4);
    for (const engine of [box, mini, studio, office])
      expect((await engine.devices()).map((device) => device.name)).toEqual(["Studio Mac"]);

    // And each one's bots, on its own.
    await switchTo(runtime, "box", "Ada");
    await switchTo(runtime, "mini", "Bea");
    await switchTo(runtime, "studio", "Cy");
    await switchTo(runtime, "office", "Dee");

    // All four are kept for the next start, in their own files, each still sealed.
    const machines = await sealedMachineStore(files.machines, fakeBox()).load();
    expect([machines?.name, ...(machines?.others ?? []).map((each) => each.name)]).toEqual([
      "box",
      "mini",
    ]);
    const computers = await sealedComputerStore(files.computers, fakeBox()).load();
    expect(1 + (computers?.others?.length ?? 0)).toBe(2);
    expect(NAMES.every((name) => kept.some((each) => each.name === name))).toBe(true);
  });

  it("#4658: each connected computer's entry says its own engine's version, and none is said of one not connected", async () => {
    const { runtime } = await four();
    const clients = await connectedEach(runtime);
    const said = Object.fromEntries(
      runtime.client.state.botHomes!.map((home) => [home.name, home.engineVersion]),
    );
    for (const name of NAMES) {
      expect(said[name]).toBeTruthy();
      expect(said[name]).toBe(clients[name]!.state.connection.serverVersion);
    }
    const { state } = clients.box!;
    const away = { ...state, connection: { ...state.connection, status: "reconnecting" as const } };
    expect(botHome("box", "box", "ssh", false, state).engineVersion).toBe(said.box);
    expect(botHome("box", "box", "ssh", false, away).engineVersion).toBeUndefined();
  });

  it("#4658: a computer's entry says where its own engine's update stands, and follows it", async () => {
    const { runtime } = await four();
    const clients = await connectedEach(runtime);
    const said = (name: string) =>
      runtime.client.state.botHomes!.find((home) => home.name === name)!.engineUpdate;
    for (const name of NAMES) expect(said(name)).toBeUndefined();
    clients.box!.engineUpdate.check();
    await until(runtime.client.store, () => {
      const phase = said("box")?.phase;
      return phase !== undefined && phase !== "checking";
    });
    expect(said("box")).toEqual(clients.box!.state.engineUpdate);
    for (const name of NAMES.filter((each) => each !== "box")) expect(said(name)).toBeUndefined();
  });

  it("switches the current home among them, and back to this Mac", async () => {
    const { runtime } = await four();
    await connectedEach(runtime);
    const currentOf = (state: ClawtrateState) =>
      state.botHomes!.filter((home) => home.current).map((home) => home.name);

    let state = await switchTo(runtime, "mini", "Bea");
    expect(currentOf(state)).toEqual(["mini"]);
    expect(state.connection.computer).toBe("mini");
    expect(state.connection.machine?.list?.map((each) => each.current)).toEqual([false, true]);
    state = await switchTo(runtime, "box", "Ada");
    expect(currentOf(state)).toEqual(["box"]);
    expect(state.connection.machine?.list?.map((each) => each.current)).toEqual([true, false]);
    state = await switchTo(runtime, "studio", "Cy");
    expect(currentOf(state)).toEqual(["studio"]);
    expect(state.connection.machine?.list?.every((each) => !each.current)).toBe(true);
    state = await switchTo(runtime, "mini", "Bea");
    expect(currentOf(state)).toEqual(["mini"]);

    await runtime.useMachine("this");
    state = await until(
      runtime.client.store,
      (each) => botNames(each).join() === "Mia" && each.botHomes!.find((home) => home.current),
    ).then(() => runtime.client.state);
    expect(currentOf(state)).toEqual([state.botHomes!.find((home) => home.kind === "here")!.name]);
    // The others stayed connected throughout.
    await connectedEach(runtime);
  });

  it("removes the machine in use and forgets the computer by code in use, leaving the others connected", async () => {
    const { box, mini, fakes, studio, office, files, runtime } = await four();
    await connectedEach(runtime);
    await switchTo(runtime, "box", "Ada");

    expect(await runtime.remove(idOf(runtime, "box"))).toMatchObject({ state: "removed" });
    expect(fakes.box.calls).toContain("remove");
    expect(fakes.mini.calls).not.toContain("remove");
    expect(await box.devices()).toEqual([]);
    expect(
      entries(runtime)
        .map((each) => each.name)
        .sort(),
    ).toEqual(["mini", "office", "studio"]);

    await switchTo(runtime, "studio", "Cy");
    await runtime.forget(idOf(runtime, "studio"));
    expect(await studio.devices()).toEqual([]);
    expect(
      entries(runtime)
        .map((each) => each.name)
        .sort(),
    ).toEqual(["mini", "office"]);
    const clients = await connectedEach(runtime);
    expect(clients.mini!.state.connection.gatewayId).toBe(mini.engine.engineId);
    expect(clients.office!.state.connection.gatewayId).toBe(office.engine.engineId);
    expect((await mini.devices()).map((device) => device.name)).toEqual(["Studio Mac"]);
    expect((await office.devices()).map((device) => device.name)).toEqual(["Studio Mac"]);

    // What is kept holds exactly the ones left.
    await runtime.written();
    const machines = await sealedMachineStore(files.machines, fakeBox()).load();
    expect(machines).toMatchObject({ name: "mini" });
    expect(machines?.others).toBeUndefined();
  });

  it("a session one engine revoked ends that entry alone", async () => {
    const { box, mini, fakes, runtime } = await four();
    await connectedEach(runtime);
    await switchTo(runtime, "mini", "Bea");
    const homeOf = () => runtime.client.state.botHomes!.find((home) => home.name === "box")!;
    const engineId = homeOf().gatewayId;
    expect(engineId).toEqual(expect.any(String));
    expect(homeOf()).not.toHaveProperty("engineId");

    // Its forward drops, and its engine let this device go meanwhile: connecting again says so.
    const [onBox] = await box.devices();
    await fakes.box.drop();
    await box.owner.call("device.revoke", { deviceId: onBox!.id });
    const list = await until(runtime.client.store, (state) => {
      const machines = state.connection.machine?.list;
      return machines?.find((each) => each.target === "box")?.revoked && machines;
    });
    expect(list.find((each) => each.target === "mini")?.revoked).toBe(false);
    // The machine in use is still in use, connected, with its bots.
    expect(runtime.client.state.connection.status).toBe("connected");
    expect(botNames(runtime.client.state)).toEqual(["Bea"]);
    const clients = runtime.homeClients();
    expect(clients.get(idOf(runtime, "mini"))?.state.connection.status).toBe("connected");
    expect(clients.get(idOf(runtime, "studio"))?.state.connection.status).toBe("connected");
    expect(clients.get(idOf(runtime, "office"))?.state.connection.status).toBe("connected");
    expect(clients.has(idOf(runtime, "box"))).toBe(false);
    // Which engine it was is still said, so what was typed for it can go with it (#4124).
    expect(homeOf()).toMatchObject({ ended: true, gatewayId: null, engineId });
    expect((await mini.devices()).length).toBe(1);
  });

  it("carries over a machine and a computer kept by an earlier build, with nothing set up again", async () => {
    // An earlier build's files: one machine and one computer by code, each in the old shape.
    const local = await thisMac();
    const { box, mini, transport } = await twoBoxes();
    const studio = await codeComputer("studio", "Cy");
    const first = keptFiles();
    const before = await app(local, transport, first);
    await addMachine(before, "box");
    expect((await before.connect(await studio.link())).kind).toBe("connected");
    // Its engine's name, kept once it said it.
    await until(before.client.store, () => entries(before).some((each) => each.name === "studio"));
    while ((await sealedComputerStore(first.computers, fakeBox()).load())?.name !== "studio")
      await new Promise((done) => setTimeout(done, 20));
    const machine = await sealedMachineStore(first.machines, fakeBox()).load();
    const computer = await sealedComputerStore(first.computers, fakeBox()).load();
    await before.close();
    const files = keptFiles();
    const device: PairedDevice = machine!.device;
    await sealedMachineStore(files.machines, fakeBox()).save({
      name: "box",
      device,
      current: true,
    });
    await sealedComputerStore(files.computers, fakeBox()).save({
      host: computer!.host,
      device: computer!.device,
      name: computer!.name,
      current: false,
    });
    const devicesBefore = (await box.devices()).map((each) => each.id);

    const runtime = await app(local, transport, files);
    // Each loads as one entry, with the id its home had before, and connects with its own session.
    const id = pairingId({ kind: "machine", device: device.id });
    expect(entries(runtime).map((each) => [each.name, each.kind])).toEqual([
      ["studio", "code"],
      ["box", "ssh"],
    ]);
    expect(idOf(runtime, "box")).toBe(id);
    await connectedEach(runtime);
    expect((await box.devices()).map((each) => each.id)).toEqual(devicesBefore);
    await switchTo(runtime, "box", "Ada");

    // The next save writes the new shape: the same entry, now with its id; and a second one added
    // beside it is kept too.
    await addMachine(runtime, "mini");
    await runtime.written();
    const written = (await sealedMachineStore(files.machines, fakeBox()).load()) as KeptMachines;
    expect(written).toMatchObject({ name: "box", id, current: false });
    expect(written.others).toEqual([
      expect.objectContaining({ name: "mini", current: true, id: idOf(runtime, "mini") }),
    ]);
    expect((await mini.devices()).length).toBe(1);
  });

  it("never loses an entry the new format wrote, across starts and changes", async () => {
    const { local, fakes, files, runtime } = await four();
    const ids = entries(runtime)
      .map((each) => each.id)
      .sort();
    await runtime.close();
    await local.stop();

    // Started again: all four, with the same ids.
    const here = await thisMac();
    const again = await app(here, routed(fakes), files);
    expect(
      entries(again)
        .map((each) => each.id)
        .sort(),
    ).toEqual(ids);
    await connectedEach(again);
    // Switching and connecting again each change one entry, and every machine stays.
    await switchTo(again, "box", "Ada");
    await switchTo(again, "mini", "Bea");
    again.connectAgain();
    await until(again.client.store, (state) => {
      const run = state.connection.machine?.run;
      return run?.status === "done" && run.name === "mini";
    });
    await again.written();
    const kept = (await sealedMachineStore(files.machines, fakeBox()).load()) as KeptMachines;
    expect([kept, ...(kept.others ?? [])].map((each) => [each.name, each.current])).toEqual([
      ["box", false],
      ["mini", true],
    ]);
    const computers = await sealedComputerStore(files.computers, fakeBox()).load();
    expect(1 + (computers?.others?.length ?? 0)).toBe(2);
  });

  it("keeps two computers of the same name as two entries, through a restart", async () => {
    const local = await thisMac();
    const { fakes, transport } = await twoBoxes();
    const one = await codeComputer("studio", "Cy");
    const two = await codeComputer("studio", "Dee");
    const files = keptFiles();
    const runtime = await app(local, transport, files);
    await addMachine(runtime, "box");
    await addMachine(runtime, "mini");
    expect((await runtime.connect(await one.link())).kind).toBe("connected");
    expect((await runtime.connect(await two.link())).kind).toBe("connected");
    // Both engines say the same name.
    await until(
      runtime.client.store,
      () => entries(runtime).filter((each) => each.name.startsWith("studio · ")).length === 2,
    );
    const before = entries(runtime);
    expect(before).toHaveLength(4);
    expect(new Set(before.map((each) => each.id)).size).toBe(4);
    // Shown apart by their ids, as the sidebar says them.
    expect(new Set(before.map((each) => each.name)).size).toBe(4);
    await runtime.close();
    await local.stop();

    const again = await app(await thisMac(), routed(fakes), files);
    const after = entries(again);
    expect(after.map((each) => each.id).sort()).toEqual(before.map((each) => each.id).sort());
    await connectedEach(again);
    const clients = again.homeClients();
    expect(clients.get(before.find((each) => each.kind === "code")!.id)).not.toBe(
      clients.get(before.findLast((each) => each.kind === "code")!.id),
    );
  });

  it("#4146: another device marked on any computer is said once, by the computer's name here", async () => {
    const local = await thisMac();
    const { box, transport } = await twoBoxes();
    const runtime = await app(local, transport, keptFiles());
    await addMachine(runtime, "box");
    const homeId = idOf(runtime, "box");
    const on = runtime.devicesOn()!;
    expect(on.ssh).toEqual({ homeId, name: "box" });
    const mark = async (client: EngineClient, deviceId: string) => {
      const { code } = (await client.call("device.owner.ask", {})) as { code: string };
      await box.owner.call("device.owner.set", { deviceId, ownerDevice: true, code });
    };
    const shown = () => runtime.client.state.deviceMarked;
    await mark(on.client, on.self!);
    // Its own mark is no news here, and another computer is in use when the next one comes.
    await addMachine(runtime, "mini");
    expect(shown()).toBeUndefined();
    const { code } = (await box.owner.call("device.code.create", {})) as { code: string };
    const laptop = createEngineClient({
      open: (url) => new WebSocket(url) as unknown as EngineSocket,
      pair: { code, name: "Laptop" },
      onPaired() {},
    });
    onTestFinished(() => laptop.stop());
    void laptop.connect({ url: `ws://127.0.0.1:${box.engine.port}/ws` });
    await until(laptop.store, (state) => state.connection.status === "connected");
    await mark(laptop, (await box.devices()).find(({ name }) => name === "Laptop")!.id);
    const said = await until(runtime.client.store, (state) => state.deviceMarked);
    expect(said).toMatchObject({ name: "Laptop", computer: "box", app: true });
    const session = runtime.session({});
    await session.apply({ type: "dismissDeviceMarked", id: said.id });
    session.dispose();
    expect(shown()).toBeUndefined();
  });

  it("#4146: a computer added over SSH or with a code says how many devices are marked there already, once, while it is in use", async () => {
    const local = await thisMac();
    const { box, transport } = await twoBoxes();
    const studio = await codeComputer("studio", "Cy");
    const markOn = async ({ engine, owner }: Pick<typeof studio, "engine" | "owner">) => {
      const { code } = (await owner.call("device.code.create", {})) as { code: string };
      const laptop = createEngineClient({
        open: (url) => new WebSocket(url) as unknown as EngineSocket,
        pair: { code, name: "Laptop" },
        onPaired() {},
      });
      onTestFinished(() => laptop.stop());
      void laptop.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
      await until(laptop.store, (state) => state.connection.status === "connected");
      const devices = (await owner.read("devices.list", {})) as { id: string; name: string }[];
      const { code: mark } = (await laptop.call("device.owner.ask", {})) as { code: string };
      await owner.call("device.owner.set", {
        deviceId: devices.find(({ name }) => name === "Laptop")!.id,
        ownerDevice: true,
        code: mark,
      });
    };
    await markOn(box);
    await markOn(studio);
    const files = keptFiles();
    const runtime = await app(local, transport, files);
    const shown = () => runtime.client.state.markedAlready;
    const say = async () => {
      const said = await until(runtime.client.store, (state) => state.markedAlready);
      const session = runtime.session({});
      await session.apply({ type: "dismissDeviceMarked", id: said.id });
      session.dispose();
      expect(shown()).toBeUndefined();
      return said;
    };
    await addMachine(runtime, "box");
    expect(await say()).toMatchObject({ computer: "box", count: 1 });
    expect((await runtime.connect(await studio.link())).kind).toBe("connected");
    const said = await until(runtime.client.store, (state) => state.markedAlready);
    expect(said).toMatchObject({ computer: "studio", count: 1 });
    // On another computer it waits, and none is marked on that one.
    await addMachine(runtime, "mini");
    expect(shown()).toBeUndefined();
    expect(runtime.useBotHome(entries(runtime).find(({ name }) => name === "studio")!.id)).toBe(
      true,
    );
    expect((await say()).id).toBe(said.id);
  });

  it("a third that fails to connect leaves the working entries and the one in use", async () => {
    const local = await thisMac();
    const { box, mini, fakes } = await twoBoxes();
    const attic = boxTransport(await engineBox(), { down: true });
    const transport = routed({ ...fakes, attic });
    const studio = await codeComputer("studio", "Cy");
    const runtime = await app(local, transport, keptFiles());
    await addMachine(runtime, "box");
    await addMachine(runtime, "mini");
    expect((await runtime.connect(await studio.link())).kind).toBe("connected");
    // Every entry settled, by its state: the code entry named by its engine and all connected.
    await until(runtime.client.store, () =>
      entries(runtime).some((each) => each.name === "studio"),
    );
    await connectedEach(runtime);
    await switchTo(runtime, "mini", "Bea");
    const before = entries(runtime);
    const inUse = runtime.client.state.botHomeId;

    await press(runtime, { type: "machineAdd", name: "attic" });
    expect((await ended(runtime, "attic")).status).toBe("stopped");
    // A code nobody made fails too.
    const refused = await pressCode(runtime, {
      type: "otherComputerConnect",
      text: engineLink(`127.0.0.1:${box.engine.port}`, "NOCODEABCDEFGHJKMNPQ"),
    });
    expect(refused.kind).not.toBe("connected");

    expect(entries(runtime)).toEqual(before);
    expect(runtime.client.state.botHomeId).toBe(inUse);
    expect(botNames(runtime.client.state)).toEqual(["Bea"]);
    expect(runtime.client.state.connection.machine?.list?.map((each) => each.target)).toEqual([
      "box",
      "mini",
    ]);
    await connectedEach(runtime);
    expect((await mini.devices()).length).toBe(1);
  });

  describe("Remove, through its buttons: the bots stay on that computer every time", () => {
    /** What `fake` ran from now on. */
    const from = (fake: { calls: string[] }) => {
      const at = fake.calls.length;
      return () => fake.calls.slice(at);
    };

    it("removes Clawtrate from the machine over SSH in use", async () => {
      const { box, mini, fakes, runtime } = await four();
      await connectedEach(runtime);
      await switchTo(runtime, "box", "Ada");
      const [onBox, onMini] = [from(fakes.box), from(fakes.mini)];
      const removed = await press(runtime, { type: "machineRemove", homeId: idOf(runtime, "box") });
      expect(removed).toMatchObject({ state: "removed" });
      expect(onBox()).toContain("remove");
      expect(onMini()).toEqual([]);
      expect(entries(runtime).map((each) => each.name)).not.toContain("box");
      expect(botNames(box.owner.state)).toEqual(["Ada"]);
      expect(botNames(mini.owner.state)).toEqual(["Bea"]);
    });

    it("keeps machines it couldn't remove from, each with the same result", async () => {
      const { box, mini, fakes, runtime } = await four();
      await connectedEach(runtime);
      fakes.box.say.down = true;
      fakes.mini.say.down = true;
      const [onBox, onMini] = [from(fakes.box), from(fakes.mini)];
      // Each one removed while it is the one in use.
      await switchTo(runtime, "box", "Ada");
      const first = await press(runtime, { type: "machineRemove", homeId: idOf(runtime, "box") });
      await switchTo(runtime, "mini", "Bea");
      const second = await press(runtime, { type: "machineRemove", homeId: idOf(runtime, "mini") });
      expect((first as { state: string }).state).not.toBe("removed");
      expect(second).toEqual(first);
      expect(onMini()).toEqual(onBox());
      // Both stay here, with the removal's result; Clawtrate and the bots stay there.
      expect(entries(runtime)).toHaveLength(4);
      const list = runtime.client.state.connection.machine?.list ?? [];
      expect(list.map((each) => each.removal)).toEqual([first, first]);
      expect(botNames(box.owner.state)).toEqual(["Ada"]);
      expect(botNames(mini.owner.state)).toEqual(["Bea"]);
    });

    it("only removes a machine from this Mac, as Only remove it from does", async () => {
      const { box, fakes, runtime } = await four();
      await connectedEach(runtime);
      await switchTo(runtime, "box", "Ada");
      const onBox = from(fakes.box);
      expect(await press(runtime, { type: "machineForget", homeId: idOf(runtime, "box") })).toEqual(
        { state: "removed" },
      );
      expect(onBox()).not.toContain("remove");
      expect(onBox()).not.toContain("uninstall");
      expect(entries(runtime).map((each) => each.name)).not.toContain("box");
      expect(botNames(box.owner.state)).toEqual(["Ada"]);
      expect(await box.devices()).toHaveLength(1);
    });

    it("removes a computer by setup code from this Mac", async () => {
      const { studio, runtime } = await four();
      await connectedEach(runtime);
      await switchTo(runtime, "studio", "Cy");
      await pressCode(runtime, { type: "otherComputerForget", homeId: idOf(runtime, "studio") });
      // It let this device go there, and nothing else.
      expect(await studio.devices()).toEqual([]);
      expect(entries(runtime).map((each) => each.name)).not.toContain("studio");
      expect(botNames(studio.owner.state)).toEqual(["Cy"]);
    });
  });
});

describe("#3973: one rule per class, on the buttons' paths", () => {
  it("rule 1: a setup code pressed while an SSH setup runs is refused, and nothing is made", async () => {
    const local = await thisMac();
    const { promise: answered, resolve: approve } = Promise.withResolvers<"approved" | "expired">();
    const { transport } = await twoBoxes({
      box: { check: { at: "true", link: "https://login.tailscale.com/a/made-up-box", answered } },
    });
    const studio = await codeComputer("studio", "Cy");
    const runtime = await app(local, transport, keptFiles());
    await press(runtime, { type: "machineAdd", name: "box" });
    await until(runtime.client.store, () => runtime.checkLink() !== null);

    const answer = await pressCode(runtime, {
      type: "otherComputerConnect",
      text: await studio.link(),
    });
    expect(answer).toMatchObject({ kind: "failed" });
    expect(entries(runtime)).toEqual([]);
    expect(await studio.devices()).toEqual([]);
    approve("approved");
    expect((await ended(runtime, "box")).status).toBe("done");
    expect(entries(runtime).map((each) => each.kind)).toEqual(["ssh"]);
  });

  it("rule 2: a save that fails changes neither the list nor the current computer", async () => {
    const local = await thisMac();
    const { mini, transport } = await twoBoxes();
    const files = keptFiles();
    const runtime = await app(local, transport, files);
    await addMachine(runtime, "box");
    await connectedEach(runtime);
    await runtime.written();
    const before = entries(runtime);
    const focused = runtime.client.state.botHomeId;
    const onDisk = await readFile(files.machines);
    // The sealed file's next copy can't be written: every save fails.
    await mkdir(files.machines + ".next");

    await press(runtime, { type: "machineAdd", name: "mini" });
    expect((await ended(runtime, "mini")).status).toBe("stopped");
    expect(await readFile(files.machines)).toEqual(onDisk);
    expect({ list: entries(runtime), focused: runtime.client.state.botHomeId }).toEqual({
      list: before,
      focused,
    });
    // Nor is this device left let in there.
    expect(await mini.devices()).toEqual([]);
  });

  it("rule 2: a next file an interrupted write left behind never takes the kept one's place", async () => {
    const local = await thisMac();
    const { fakes, transport } = await twoBoxes();
    const files = keptFiles();
    const runtime = await app(local, transport, files);
    await addMachine(runtime, "box");
    await addMachine(runtime, "mini");
    const ids = entries(runtime)
      .map((each) => each.id)
      .sort();
    await runtime.close();
    await writeFile(files.machines + ".next", Buffer.from([0, 1, 2]));
    const again = await app(await thisMac(), routed(fakes), files);
    expect(
      entries(again)
        .map((each) => each.id)
        .sort(),
    ).toEqual(ids);
  });

  it("#3973: a Switch pressed while a code add is saving: what the add says matches the computer in use", async () => {
    const { transport } = await twoBoxes();
    const studio = await codeComputer("studio", "Cy");
    const files = keptFiles();
    const code = held(sealedComputerStore(files.computers, fakeBox()));
    const runtime = await app(await thisMac(), transport, files, code.store);
    await addMachine(runtime, "box");
    const here = runtime.client.state.botHomes!.find((home) => home.kind === "here")!.id;

    code.hold();
    const adding = pressCode(runtime, { type: "otherComputerConnect", text: await studio.link() });
    await code.saving;
    // The person goes back to this Mac while the new entry is being saved.
    expect(runtime.useBotHome(here)).toBe(true);
    code.release();
    const answer = await adding;
    const [device] = await studio.devices();
    const id = pairingId({ kind: "computer", device: device!.id });
    // Its own entry, by its id, is the one kept: never whichever home is current now.
    expect(entries(runtime).find((each) => each.id === id)).toMatchObject({ kind: "code" });
    // Saved, then switched to as Switch does: it says so only when it is the one in use.
    expect({ said: answer.kind, current: runtime.client.state.botHomeId }).toEqual({
      said: "connected",
      current: id,
    });
    await runtime.written();
    const kept = await sealedComputerStore(files.computers, fakeBox()).load();
    expect(kept).toMatchObject({ device: { id: device!.id }, current: true });
  });

  it("rule 4: a drop and a Tailscale check in the background stay with their own entry, shown only for the one in use", async () => {
    const local = await thisMac();
    const { box, mini, fakes, transport } = await twoBoxes();
    const runtime = await app(local, transport, keptFiles());
    await addMachine(runtime, "mini");
    await addMachine(runtime, "box");
    const boxId = idOf(runtime, "box");
    const miniId = idOf(runtime, "mini");
    const boxClient = runtime.homeClients().get(boxId);
    const { promise: answered, resolve: expire } = Promise.withResolvers<"expired">();
    const link = "https://login.tailscale.com/a/made-up-mini-check";
    fakes.mini.say.check = { link, answered };
    const tried = fakes.mini.calls.length;
    await fakes.mini.drop();
    // mini, not in use, tries again by itself: Tailscale holds that try for its check, unshown.
    await until(runtime.client.store, () => fakes.mini.calls.slice(tried).includes("status"));
    await later(0);
    expect(runtime.checkLink()).toBeNull();
    expect(runtime.homeClients().get(boxId)).toBe(boxClient);
    expect(runtime.client.state.botHomeId).toBe(boxId);

    // The machine in use, box, has its session ended meanwhile.
    await box.owner.call("device.revoke", { deviceId: (await box.devices())[0]!.id });
    const list = await until(runtime.client.store, (state) => {
      const machines = state.connection.machine?.list;
      return machines?.find((each) => each.id === boxId)?.revoked && machines;
    });
    // Each entry says its own: box ended; mini, not in use, its check never shown.
    expect(list.find((each) => each.id === boxId)).toMatchObject({ revoked: true });
    expect(list.find((each) => each.id === miniId)).toMatchObject({ revoked: false });
    expect(runtime.checkLink()).toBeNull();
    const opened: string[] = [];
    await answerMachineCommand(
      { type: "machineVerify", homeId: miniId, key: 1 },
      runtime,
      () => true,
      async (href) => {
        opened.push(href);
      },
    );
    expect(opened).toEqual([]);
    expire("expired");
    expect(await mini.devices()).toHaveLength(1);
  });

  it("rule 5: a computer by setup code whose session ended is never said to be connected again", async () => {
    const local = await thisMac();
    const { transport } = await twoBoxes();
    const studio = await codeComputer("studio", "Cy");
    const runtime = await app(local, transport, keptFiles());
    await pressCode(runtime, { type: "otherComputerConnect", text: await studio.link() });
    await until(runtime.client.store, (state) => state.connection.status === "connected");
    const id = runtime.client.state.botHomeId!;
    await studio.owner.call("device.revoke", { deviceId: (await studio.devices())[0]!.id });
    await until(
      runtime.client.store,
      (state) => state.connection.error?.code === "DEVICE_SESSION_ENDED",
    );
    await pressCode(runtime, { type: "retryBotHome", homeId: id });
    expect(runtime.client.state.connection.error?.code).toBe("DEVICE_SESSION_ENDED");
    expect(runtime.homeClients().has(id)).toBe(false);
    expect(await studio.devices()).toEqual([]);
  });

  it("rule 6: a Remove after Only remove it from here removes nothing there", async () => {
    const local = await thisMac();
    const { box, fakes, transport } = await twoBoxes();
    const runtime = await app(local, transport, keptFiles());
    await addMachine(runtime, "box");
    await addMachine(runtime, "mini");
    const id = idOf(runtime, "box");
    const here = runtime.client.state.botHomes!.find((home) => home.kind === "here")!.id;

    await press(runtime, { type: "machineForget", homeId: id });
    // #4082: an entry that isn't listed is said as such, never as removed there.
    expect(await press(runtime, { type: "machineRemove", homeId: id })).toEqual({
      state: "not-found",
    });
    // This computer is never an entry Remove can touch.
    expect(await press(runtime, { type: "machineRemove", homeId: here })).toEqual({
      state: "not-found",
    });
    expect(await box.devices()).toHaveLength(1);
    expect(fakes.box.calls).not.toContain("uninstall");
    expect(fakes.box.calls).not.toContain("remove");
    expect(entries(runtime).map((each) => each.name)).toEqual(["mini"]);
  });

  it("rule 7: a damaged entry is set aside, the others load, and the next save keeps it as it was", async () => {
    const local = await thisMac();
    const { fakes, transport } = await twoBoxes();
    const files = keptFiles();
    const runtime = await app(local, transport, files);
    await addMachine(runtime, "box");
    await addMachine(runtime, "mini");
    const ids = { box: idOf(runtime, "box"), mini: idOf(runtime, "mini") };
    await runtime.close();
    const sealed = fakeBox();
    const stored = JSON.parse(await sealed.decrypt(await readFile(files.machines))) as KeptMachines;
    delete (stored.others![0]!.device as { token?: string }).token;
    const damaged = structuredClone(stored.others![0]);
    await writeFile(files.machines, await sealed.encrypt(JSON.stringify(stored)));

    const again = await app(await thisMac(), routed(fakes), files);
    expect(entries(again).map((each) => each.id)).toEqual([ids.box]);
    expect(again.client.state.connection.machine?.list?.map((each) => each.target)).toEqual([
      "box",
    ]);
    // A save after it holds the damaged entry, unchanged.
    await until(again.client.store, () => again.useBotHome(ids.box));
    await again.written();
    const written = JSON.parse(
      await sealed.decrypt(await readFile(files.machines)),
    ) as KeptMachines;
    expect(written).toMatchObject({ id: ids.box, current: true });
    expect(written.others).toEqual([damaged]);
  });

  it("a fresh code for the same computer replaces its entry, and only that", async () => {
    const local = await thisMac();
    const { transport } = await twoBoxes();
    const studio = await codeComputer("studio", "Cy");
    const runtime = await app(local, transport, keptFiles());
    await pressCode(runtime, { type: "otherComputerConnect", text: await studio.link() });
    await until(runtime.client.store, () =>
      entries(runtime).some((each) => each.name === "studio"),
    );
    const first = idOf(runtime, "studio");
    const session = runtime.pairings().get(first);

    await pressCode(runtime, { type: "otherComputerConnect", text: await studio.link() });
    expect(runtime.pairings().get(first)).not.toBe(session);
    expect(entries(runtime).map((each) => [each.id, each.kind, each.name, each.current])).toEqual([
      [first, "code", "studio", true],
    ]);
  });

  it("rule 9: the task a relaunch restored stays selected before the engine says anything", async () => {
    const local = await thisMac();
    const { transport } = await twoBoxes();
    const studio = await codeComputer("studio", "Cy");
    const files = keptFiles();
    const first = await app(local, transport, files);
    await first.connect(await studio.link());
    await until(first.client.store, (state) => state.connection.status === "connected");
    await first.written();
    const kept = (await sealedComputerStore(files.computers, fakeBox()).load())!;
    await first.close();

    // Its engine never answers: no event comes before the saved view is read.
    const computers = await withOtherComputer({
      local,
      store: { load: async () => kept, save: async () => true },
      open: () =>
        ({
          readyState: 0,
          onopen: null,
          onmessage: null,
          onclose: null,
          onerror: null,
          send() {},
          close() {},
        }) as unknown as EngineSocket,
      deviceName: "Studio Mac",
    });
    const selected = "relaunch-task";
    const started = await withMachines({
      computers,
      transport,
      store: sealedMachineStore(files.machines, fakeBox()),
      pkg: PKG,
      deviceName: "Studio Mac",
      views: {
        load: async () => ({
          at: 1,
          engineId: studio.engine.engineId,
          url: null,
          bots: [],
          tasksByBot: {},
          selected,
          chat: null,
          place: null,
        }),
        keep() {},
        clear: async () => {},
        forget: async () => {},
        flush: async () => {},
      } as never,
    });
    onTestFinished(() => started.close());
    expect(started.client.state.connection.saved?.tasks).toEqual([selected]);
  });
});

/**
 * Makes every later write of the file at `path` fail: its next file is a folder. One write under
 * way lands first.
 */
async function failWrites(path: string) {
  for (;;) {
    const made = await mkdir(path + ".next").then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
        return false;
      },
    );
    if (made) return;
    await later(5);
  }
}

/**
 * A store whose save, once `hold(after)` is called, waits for `release()` before it writes: the
 * next one, or the one after `after` more. Its writes so far are counted in `writes`.
 */
function held<K, R>(disk: { load(): Promise<K | null>; save(kept: K | null): Promise<R> }) {
  const saving = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  let holding = false;
  let skip = 0;
  const counted = { writes: 0 };
  return {
    store: {
      load: () => disk.load(),
      async save(kept: K | null) {
        counted.writes++;
        if (holding && skip-- === 0) {
          holding = false;
          saving.resolve();
          await gate.promise;
        }
        return disk.save(kept);
      },
    },
    counted,
    hold: (after = 0) => {
      holding = true;
      skip = after;
    },
    saving: saving.promise,
    release: () => gate.resolve(),
  };
}

describe("#3973: one setup at a time, each write its own change, and a quit that waits for them", () => {
  it("#3973: keeps Connect again out while a code add is saving", async () => {
    const { box, fakes, transport } = await twoBoxes();
    const studio = await codeComputer("studio", "Cy");
    const files = keptFiles();
    const code = held(sealedComputerStore(files.computers, fakeBox()));
    const runtime = await app(await thisMac(), transport, files, code.store);
    await addMachine(runtime, "box");
    const id = idOf(runtime, "box");
    await box.owner.call("device.revoke", { deviceId: (await box.devices())[0]!.id });
    await until(runtime.client.store, (state) =>
      state.connection.machine?.list?.some((entry) => entry.id === id && entry.revoked),
    );
    code.hold();
    const adding = pressCode(runtime, { type: "otherComputerConnect", text: await studio.link() });
    await code.saving;
    try {
      await press(runtime, { type: "machineConnectAgain" });
      expect(runtime.client.state.connection.machine?.run?.status).not.toBe("running");
      expect(fakes.box.calls.filter((call) => call === "pair")).toHaveLength(1);
    } finally {
      code.release();
      await adding;
    }
  });

  /**
   * `mini` and then `box`, in use, whose engine ended this Mac's session; Connect again pressed for
   * it, with the write of its new pairing held.
   */
  async function pairingAgain() {
    const { box, fakes, transport } = await twoBoxes();
    const files = keptFiles();
    const ssh = held(sealedMachineStore(files.machines, fakeBox()));
    const runtime = await app(await thisMac(), transport, files, undefined, ssh.store);
    await addMachine(runtime, "mini");
    await addMachine(runtime, "box");
    const [boxId, miniId] = [idOf(runtime, "box"), idOf(runtime, "mini")];
    await box.owner.call("device.revoke", { deviceId: (await box.devices())[0]!.id });
    await until(runtime.client.store, (state) =>
      state.connection.machine?.list?.some((entry) => entry.id === boxId && entry.revoked),
    );
    await runtime.written();
    ssh.hold();
    await press(runtime, { type: "machineConnectAgain" });
    await ssh.saving;
    return { fakes, files, ssh, runtime, miniId };
  }

  it("#3973: a Switch pressed while Connect again saves its new pairing leaves one computer in use, the one switched to", async () => {
    const { files, ssh, runtime, miniId } = await pairingAgain();
    try {
      expect(runtime.useBotHome(miniId)).toBe(true);
    } finally {
      ssh.release();
    }
    expect((await ended(runtime, "box")).status).toBe("done");
    await runtime.written();
    const inUse = () =>
      entries(runtime)
        .filter((each) => each.current)
        .map((each) => each.name);
    expect(inUse()).toEqual(["mini"]);
    expect(runtime.client.state.botHomeId).toBe(miniId);
    expect(runtime.client.state.connection.machine?.list?.map((each) => each.current)).toEqual([
      true,
      false,
    ]);
    const kept = (await sealedMachineStore(files.machines, fakeBox()).load())!;
    expect(
      [kept, ...(kept.others ?? [])].filter((each) => each.current).map((each) => each.name),
    ).toEqual(["mini"]);
    // Both are let in, and Switch still moves between them.
    await switchTo(runtime, "box", "Ada");
    await switchTo(runtime, "mini", "Bea");
    expect(inUse()).toEqual(["mini"]);
  });

  it("#3973: a connection that drops while Connect again saves its new pairing is made again by itself", async () => {
    const { fakes, ssh, runtime } = await pairingAgain();
    const made = fakes.box.calls.filter((call) => call === "forward").length;
    try {
      await fakes.box.drop();
    } finally {
      ssh.release();
    }
    expect((await ended(runtime, "box")).status).toBe("done");
    // A new one over SSH, with the pairing just saved: nothing is pressed.
    await until(
      runtime.client.store,
      () => fakes.box.calls.filter((call) => call === "forward").length > made,
    );
    await connectedEach(runtime);
    await switchTo(runtime, "box", "Ada");
  });

  it("#3973: with a machine over SSH in use, a code add whose write fails leaves it in use and its file untouched", async () => {
    const { transport } = await twoBoxes();
    const studio = await codeComputer("studio", "Cy");
    const files = keptFiles();
    const ssh = held(sealedMachineStore(files.machines, fakeBox()));
    const runtime = await app(await thisMac(), transport, files, undefined, ssh.store);
    await addMachine(runtime, "box");
    await runtime.written();
    const before = {
      entries: entries(runtime),
      current: runtime.client.state.botHomeId,
      file: await readFile(files.machines),
      writes: ssh.counted.writes,
    };
    expect(before.current).toBe(idOf(runtime, "box"));
    // The computers' file can't be written: the add's one write fails.
    await failWrites(files.computers);
    const result = await pressCode(runtime, {
      type: "otherComputerConnect",
      text: await studio.link(),
    });
    expect(result.kind).toBe("failed");
    await runtime.written();
    // No write of the machines' file at all, so none to undo.
    expect({
      entries: entries(runtime),
      current: runtime.client.state.botHomeId,
      file: await readFile(files.machines),
      writes: ssh.counted.writes,
      saved: await sealedComputerStore(files.computers, fakeBox()).load(),
      sessions: await studio.devices(),
    }).toEqual({ ...before, saved: null, sessions: [] });
  });

  it("#3973: while a code add from one window runs, an add from another window starts nothing", async () => {
    const { fakes, transport } = await twoBoxes();
    const studio = await codeComputer("studio", "Cy");
    const office = await codeComputer("office", "Dee");
    const files = keptFiles();
    const code = held(sealedComputerStore(files.computers, fakeBox()));
    const runtime = await app(await thisMac(), transport, files, code.store);
    code.hold();
    const adding = pressCode(runtime, {
      type: "otherComputerConnect",
      text: await studio.link(),
      by: "window-one",
    });
    await code.saving;
    try {
      // Every window is told a setup runs, and whose it is.
      expect(runtime.client.state.connection.machine?.setup).toEqual({ by: "window-one" });
      const second = await pressCode(runtime, {
        type: "otherComputerConnect",
        text: await office.link(),
        by: "window-two",
      });
      expect(second).toMatchObject({ kind: "failed" });
      await press(runtime, { type: "machineAdd", name: "box", by: "window-two" });
      expect(fakes.box.calls).toEqual([]);
      expect(await office.devices()).toEqual([]);
    } finally {
      code.release();
    }
    expect(await adding).toEqual({ kind: "connected" });
    expect(runtime.client.state.connection.machine?.setup).toBeUndefined();
  });

  it("#3973: an add over SSH from one window and a code add from another both stay kept", async () => {
    const { transport } = await twoBoxes();
    const studio = await codeComputer("studio", "Cy");
    const files = keptFiles();
    const runtime = await app(await thisMac(), transport, files);
    // Each once the other's setup is done: a setup holds until its switch is written.
    await press(runtime, { type: "machineAdd", name: "box", by: "window-one" });
    expect((await ended(runtime, "box")).status).toBe("done");
    const answer = await pressCode(runtime, {
      type: "otherComputerConnect",
      text: await studio.link(),
      by: "window-two",
    });
    expect(answer).toEqual({ kind: "connected" });
    await runtime.close();

    const again = await app(await thisMac(), transport, files);
    expect(entries(again).map((each) => [each.kind, each.current])).toEqual([
      ["code", true],
      ["ssh", false],
    ]);
  });

  it("#4082: a session that ends while a code add is writing changes only its own entry, and the add keeps its own", async () => {
    const { transport } = await twoBoxes();
    const studio = await codeComputer("studio", "Cy");
    const office = await codeComputer("office", "Dee");
    const files = keptFiles();
    const code = held(sealedComputerStore(files.computers, fakeBox()));
    const runtime = await app(await thisMac(), transport, files, code.store);
    expect((await runtime.connect(await office.link())).kind).toBe("connected");
    const [onOffice] = await office.devices();
    const officeId = pairingId({ kind: "computer", device: onOffice!.id });
    await runtime.use("this");
    await runtime.written();

    // The add's write is under way when office's engine lets this device go.
    code.hold();
    const adding = pressCode(runtime, { type: "otherComputerConnect", text: await studio.link() });
    await code.saving;
    await office.owner.call("device.revoke", { deviceId: onOffice!.id });
    await until(runtime.client.store, (state) =>
      state.botHomes?.some((home) => home.id === officeId && home.ended),
    );
    code.release();
    expect(await adding).toEqual({ kind: "connected" });
    await runtime.written();
    const [onStudio] = await studio.devices();
    const kept = await sealedComputerStore(files.computers, fakeBox()).load();
    expect(
      [kept, ...(kept?.others ?? [])].map((each) => [each?.device.id, each?.device.token !== ""]),
    ).toEqual([
      [onStudio!.id, true],
      [onOffice!.id, false],
    ]);
    expect(entries(runtime).map((each) => each.id)).toEqual([
      officeId,
      pairingId({ kind: "computer", device: onStudio!.id }),
    ]);
  });

  it("#3973: a Switch pressed while an add over SSH is writing keeps the new entry", async () => {
    const { transport } = await twoBoxes();
    const studio = await codeComputer("studio", "Cy");
    const files = keptFiles();
    const ssh = held(sealedMachineStore(files.machines, fakeBox()));
    const runtime = await app(await thisMac(), transport, files, undefined, ssh.store);
    await addMachine(runtime, "box");
    expect((await runtime.connect(await studio.link())).kind).toBe("connected");
    const studioId = runtime.client.state.botHomeId!;
    await switchTo(runtime, "box", "Ada");
    await runtime.written();

    ssh.hold();
    await press(runtime, { type: "machineAdd", name: "mini" });
    await ssh.saving;
    // The person switches to the computer by code while mini's entry is written.
    expect(runtime.useBotHome(studioId)).toBe(true);
    ssh.release();
    expect((await ended(runtime, "mini")).status).toBe("done");
    await runtime.written();
    const kept = (await sealedMachineStore(files.machines, fakeBox()).load())!;
    expect([kept, ...(kept.others ?? [])].map((each) => each.name)).toEqual(["box", "mini"]);
    expect(
      entries(runtime)
        .filter((each) => each.kind === "ssh")
        .map((each) => each.name),
    ).toEqual(["box", "mini"]);
  });

  it.each(["ssh", "code"])(
    "#3973: keeps a damaged null record through removing the last good %s entry",
    async (kind) => {
      const { transport } = await twoBoxes();
      const studio = await codeComputer("studio", "Cy");
      const files = keptFiles();
      const first = await app(await thisMac(), transport, files);
      if (kind === "ssh") await addMachine(first, "box");
      else {
        expect((await first.connect(await studio.link())).kind).toBe("connected");
        await until(first.client.store, () =>
          entries(first).some((entry) => entry.name === "studio"),
        );
      }
      const id = idOf(first, kind === "ssh" ? "box" : "studio");
      await first.close();
      const file = kind === "ssh" ? files.machines : files.computers;
      const sealer = fakeBox();
      const record = JSON.parse(await sealer.decrypt(await readFile(file)));
      await writeFile(file, await sealer.encrypt(JSON.stringify({ ...record, others: [null] })));

      const again = await app(await thisMac(), transport, files);
      expect(entries(again).map((entry) => entry.id)).toEqual([id]);
      if (kind === "ssh") await press(again, { type: "machineForget", homeId: id });
      else await pressCode(again, { type: "otherComputerForget", homeId: id });
      expect(entries(again)).toEqual([]);
      const third = await app(await thisMac(), transport, files);
      expect(entries(third)).toEqual([]);
      if (kind === "ssh") await addMachine(third, "mini");
      else {
        const office = await codeComputer("office", "Dee");
        expect((await third.connect(await office.link())).kind).toBe("connected");
      }
      const kept = JSON.parse(await sealer.decrypt(await readFile(file)));
      expect(kept.others).toEqual([null]);
    },
  );

  it("#3973: a quit while an add's write is paused leaves the file as it was or as written", async () => {
    const { transport } = await twoBoxes();
    const files = keptFiles();
    const ssh = held(sealedMachineStore(files.machines, fakeBox()));
    const runtime = await app(await thisMac(), transport, files, undefined, ssh.store);
    await addMachine(runtime, "box");
    await runtime.written();
    ssh.hold();
    await press(runtime, { type: "machineAdd", name: "mini" });
    await ssh.saving;
    const closing = runtime.close();
    ssh.release();
    await closing;

    // Started again: the file reads whole, with mini's entry or without it.
    const again = await app(await thisMac(), transport, files);
    expect([["box"], ["box", "mini"]]).toContainEqual(entries(again).map((each) => each.name));
  });

  it("#3973: a quit waits for a Switch's write that is under way", async () => {
    const { transport } = await twoBoxes();
    const files = keptFiles();
    const ssh = held(sealedMachineStore(files.machines, fakeBox()));
    const runtime = await app(await thisMac(), transport, files, undefined, ssh.store);
    await addMachine(runtime, "box");
    await addMachine(runtime, "mini");
    await runtime.written();
    ssh.hold();
    await switchTo(runtime, "box", "Ada");
    await ssh.saving;
    let closed = false;
    const closing = runtime.close().then(() => {
      closed = true;
    });
    // Everything else of the quit has had its time: only the write is left.
    await Promise.race([closing, later(1_500)]);
    expect(closed).toBe(false);
    ssh.release();
    await closing;
    const kept = (await sealedMachineStore(files.machines, fakeBox()).load())!;
    expect([kept, ...(kept.others ?? [])].map((each) => [each.name, each.current])).toEqual([
      ["box", true],
      ["mini", false],
    ]);
  });

  it("#3973: a failed setup-code store write really revokes the just-made pairing", async () => {
    const { transport } = await twoBoxes();
    const files = keptFiles();
    const studio = await codeComputer("studio", "Cy");
    const runtime = await app(await thisMac(), transport, files);
    await failWrites(files.computers);
    const result = await pressCode(runtime, {
      type: "otherComputerConnect",
      text: await studio.link(),
    });
    expect(result.kind).toBe("failed");
    expect(entries(runtime)).toEqual([]);
    // Let go of before it answers: nothing it made is left there.
    expect(await studio.devices()).toEqual([]);
  });
});

/** Secure storage that can go away, as it may while the app runs: writes then aren't kept. */
const awayBox = () => {
  const state = { up: true };
  return { state, box: { ...fakeBox(), available: async () => state.up } satisfies SecretBox };
};

/** The names of the entries a store keeps. */
const keptNames = async (store: {
  load(): Promise<{ name: string | null; others?: { name: string | null }[] } | null>;
}) => {
  const kept = await store.load();
  return kept === null ? [] : [kept, ...(kept.others ?? [])].map((each) => each.name);
};

describe("#4082: remove any computer in the list", () => {
  it("#4082: removes one machine and forgets one computer by code, leaving the others connected", async () => {
    const { box, mini, fakes, studio, office, files, runtime } = await four();
    await connectedEach(runtime);
    await switchTo(runtime, "mini", "Bea");

    expect(await runtime.remove(idOf(runtime, "box"))).toMatchObject({ state: "removed" });
    expect(fakes.box.calls).toContain("remove");
    expect(fakes.mini.calls).not.toContain("remove");
    expect(await box.devices()).toEqual([]);
    expect(
      entries(runtime)
        .map((each) => each.name)
        .sort(),
    ).toEqual(["mini", "office", "studio"]);
    // The machine in use stayed in use, with its bots.
    expect(runtime.client.state.botHomeId).toBe(idOf(runtime, "mini"));
    expect(botNames(runtime.client.state)).toEqual(["Bea"]);

    expect(await runtime.forget(idOf(runtime, "studio"))).toEqual({ state: "removed" });
    expect(await studio.devices()).toEqual([]);
    expect(
      entries(runtime)
        .map((each) => each.name)
        .sort(),
    ).toEqual(["mini", "office"]);
    expect(runtime.client.state.botHomeId).toBe(idOf(runtime, "mini"));
    const clients = await connectedEach(runtime);
    expect(clients.mini!.state.connection.gatewayId).toBe(mini.engine.engineId);
    expect(clients.office!.state.connection.gatewayId).toBe(office.engine.engineId);
    expect((await mini.devices()).map((device) => device.name)).toEqual(["Studio Mac"]);
    expect((await office.devices()).map((device) => device.name)).toEqual(["Studio Mac"]);

    // What is kept holds exactly the ones left.
    await runtime.written();
    expect(await keptNames(sealedMachineStore(files.machines, fakeBox()))).toEqual(["mini"]);
    expect(await keptNames(sealedComputerStore(files.computers, fakeBox()))).toEqual(["office"]);
  });

  it("#4082: a Forget while Connect again runs answers busy, and Connect again goes on", async () => {
    const { box, fakes, transport } = await twoBoxes();
    const files = keptFiles();
    const runtime = await app(await thisMac(), transport, files);
    await addMachine(runtime, "mini");
    await addMachine(runtime, "box");
    const id = idOf(runtime, "box");
    await box.owner.call("device.revoke", { deviceId: (await box.devices())[0]!.id });
    await until(runtime.client.store, (state) =>
      state.connection.machine?.list?.some((entry) => entry.id === id && entry.revoked),
    );
    const answer = Promise.withResolvers<"approved">();
    const link = "https://login.tailscale.com/a/made-up-box";
    fakes.box.say.check = { link, answered: answer.promise };
    await press(runtime, { type: "machineConnectAgain" });
    await until(runtime.client.store, () => runtime.checkLink() === link);
    expect(await press(runtime, { type: "machineForget", homeId: id })).toEqual({ state: "busy" });
    expect(entries(runtime).map((entry) => entry.id)).toContain(id);
    expect(runtime.checkLink()).toBe(link);
    answer.resolve("approved");
    await until(runtime.client.store, () =>
      entries(runtime).some((entry) => entry.id === id && entry.connected),
    );
  });

  it("#4082: a Forget over SSH whose write fails leaves the reconnect under way to get in", async () => {
    const { fakes, transport } = await twoBoxes();
    const files = keptFiles();
    const sealer = awayBox();
    const store = sealedMachineStore(files.machines, sealer.box);
    const runtime = await app(await thisMac(), transport, files, undefined, store);
    await addMachine(runtime, "mini");
    await addMachine(runtime, "box");
    await runtime.written();
    const id = idOf(runtime, "box");
    const forwards = () => fakes.box.calls.filter((call) => call === "forward").length;
    const forward = Promise.withResolvers<void>();
    fakes.box.say.hold = forward.promise;
    const before = forwards();
    await fakes.box.drop();
    await expect.poll(forwards).toBe(before + 1);

    sealer.state.up = false;
    expect(await press(runtime, { type: "machineForget", homeId: id })).toEqual({
      state: "save-failed",
    });
    expect(entries(runtime).map((entry) => entry.id)).toContain(id);
    // The same try, never stopped or made again.
    forward.resolve();
    await expect
      .poll(() => runtime.homeClients().get(id)?.state.connection.status)
      .toBe("connected");
    expect(forwards()).toBe(before + 1);
  });

  it("#4082: does not resurrect a concurrently forgotten code entry on relaunch", async () => {
    const { transport } = await twoBoxes();
    const studio = await codeComputer("studio", "Cy");
    const office = await codeComputer("office", "Dee");
    const files = keptFiles();
    const code = held(sealedComputerStore(files.computers, fakeBox()));
    const runtime = await app(await thisMac(), transport, files, code.store);
    for (const computer of [studio, office])
      expect((await runtime.connect(await computer.link())).kind).toBe("connected");
    await until(runtime.client.store, () =>
      ["studio", "office"].every((name) => entries(runtime).some((each) => each.name === name)),
    );
    const [studioId, officeId] = [idOf(runtime, "studio"), idOf(runtime, "office")];
    await runtime.use("this");
    await runtime.written();
    code.hold();
    const forgettingStudio = pressCode(runtime, { type: "otherComputerForget", homeId: studioId });
    await code.saving;
    // A second removal meanwhile changes nothing, and is never made later.
    expect(await pressCode(runtime, { type: "otherComputerForget", homeId: officeId })).toEqual({
      state: "busy",
    });
    code.release();
    expect(await forgettingStudio).toEqual({ state: "removed" });
    expect(entries(runtime).map(({ id }) => id)).toEqual([officeId]);
    expect(await office.devices()).toHaveLength(1);
    await runtime.close();
    const again = await app(await thisMac(), transport, files);
    expect(entries(again).map(({ id }) => id)).toEqual([officeId]);
  });

  it("#4082: with one Remove held at its write, a Remove of another computer and an Add each answer busy, and nothing of theirs runs once the first ends", async () => {
    const { fakes, transport } = await twoBoxes();
    const studio = await codeComputer("studio", "Cy");
    const files = keptFiles();
    const ssh = held(sealedMachineStore(files.machines, fakeBox()));
    const runtime = await app(await thisMac(), transport, files, undefined, ssh.store);
    await addMachine(runtime, "box");
    await addMachine(runtime, "mini");
    await runtime.written();
    const [boxId, miniId] = [idOf(runtime, "box"), idOf(runtime, "mini")];
    ssh.hold();
    const removing = press(runtime, { type: "machineForget", homeId: boxId });
    await ssh.saving;
    // A removal holds the one change at a time, and says it is one.
    expect(runtime.client.state.connection.machine?.setup).toEqual({ removal: true });
    const onMini = fakes.mini.calls.length;
    const writes = ssh.counted.writes;

    expect(await press(runtime, { type: "machineRemove", homeId: miniId })).toEqual({
      state: "busy",
    });
    expect(await press(runtime, { type: "machineForget", homeId: miniId })).toEqual({
      state: "busy",
    });
    expect(
      await pressCode(runtime, { type: "otherComputerConnect", text: await studio.link() }),
    ).toMatchObject({
      kind: "failed",
      reason: "A computer is being added or removed. Try again when that's done.",
    });
    await press(runtime, { type: "machineAdd", name: "mini" });
    ssh.release();
    expect(await removing).toEqual({ state: "removed" });
    expect(await studio.devices()).toEqual([]);
    expect(runtime.client.state.connection.machine?.setup).toBeUndefined();
    await runtime.written();
    expect(ssh.counted.writes).toBe(writes);

    // The next change takes the lock at once: none of the presses refused was kept for later.
    expect((await runtime.connect(await studio.link())).kind).toBe("connected");
    await runtime.written();
    expect(
      entries(runtime)
        .map((each) => each.kind)
        .sort(),
    ).toEqual(["code", "ssh"]);
    expect(entries(runtime).map((each) => each.id)).toContain(miniId);
    expect(fakes.mini.calls.slice(onMini)).toEqual([]);
    expect(await studio.devices()).toHaveLength(1);
  });

  it("#4082: a setup-code removal whose write fails: listed, connected, and in use as before", async () => {
    const { transport } = await twoBoxes();
    const studio = await codeComputer("studio", "Cy");
    const files = keptFiles();
    // Secure storage goes away: the write isn't kept. (Taking out the last entry removes the file
    // rather than writing it, so a blocked next copy wouldn't fail it.)
    const sealer = awayBox();
    const store = sealedComputerStore(files.computers, sealer.box);
    const runtime = await app(await thisMac(), transport, files, store);
    expect((await runtime.connect(await studio.link())).kind).toBe("connected");
    await until(runtime.client.store, () =>
      entries(runtime).some((each) => each.name === "studio"),
    );
    await switchTo(runtime, "studio", "Cy");
    await runtime.written();
    const id = idOf(runtime, "studio");
    const onDisk = await readFile(files.computers);
    sealer.state.up = false;

    expect(await pressCode(runtime, { type: "otherComputerForget", homeId: id })).toEqual({
      state: "save-failed",
    });
    expect(await readFile(files.computers)).toEqual(onDisk);
    expect(entries(runtime)).toEqual([
      { id, kind: "code", name: "studio", current: true, connected: true },
    ]);
    expect(runtime.client.state.botHomeId).toBe(id);
    expect(botNames(runtime.client.state)).toEqual(["Cy"]);
    expect(runtime.homeClients().get(id)?.state.connection.status).toBe("connected");
    expect(await studio.devices()).toHaveLength(1);
  });

  /**
   * `box` and `mini` added, `box` in use, and Remove pressed for `box` with secure storage away, so
   * its entry's write isn't kept once Clawtrate was removed there.
   */
  async function removedThereOnly() {
    const { box, mini, fakes } = await twoBoxes();
    const transport = routed(fakes);
    const files = keptFiles();
    const sealer = awayBox();
    const store = sealedMachineStore(files.machines, sealer.box);
    const runtime = await app(await thisMac(), transport, files, undefined, store);
    await addMachine(runtime, "mini");
    await addMachine(runtime, "box");
    await runtime.written();
    const id = idOf(runtime, "box");
    sealer.state.up = false;
    const answer = await press(runtime, { type: "machineRemove", homeId: id });
    return { box, mini, fakes, transport, files, sealer, runtime, id, answer };
  }

  it("#4082: an uninstall that worked with a write that fails: save-failed, the entry reads Not connected, Try again makes no SSH call and removes it", async () => {
    const { box, mini, fakes, files, sealer, runtime, id, answer } = await removedThereOnly();
    expect(answer).toEqual({ state: "save-failed" });
    expect(fakes.box.calls).toContain("uninstall");
    expect(await box.devices()).toEqual([]);
    // Still listed, with its session gone: not connected, never offline, and not in use.
    const entry = runtime.client.state.connection.machine?.list?.find((each) => each.id === id);
    expect(entry).toMatchObject({
      revoked: true,
      current: false,
      removal: { state: "save-failed" },
    });
    expect(entries(runtime).find((each) => each.id === id)).toMatchObject({
      connected: false,
      current: false,
    });
    // The other machine stays as it was.
    expect(runtime.homeClients().get(idOf(runtime, "mini"))?.state.connection.status).toBe(
      "connected",
    );
    expect(await mini.devices()).toHaveLength(1);

    sealer.state.up = true;
    const before = { box: fakes.box.calls.length, mini: fakes.mini.calls.length };
    expect(await press(runtime, { type: "machineRemove", homeId: id })).toMatchObject({
      state: "removed",
    });
    expect(fakes.box.calls.slice(before.box)).toEqual([]);
    expect(fakes.mini.calls.slice(before.mini)).toEqual([]);
    expect(entries(runtime).map((each) => each.name)).toEqual(["mini"]);
    await runtime.written();
    expect(await keptNames(sealedMachineStore(files.machines, fakeBox()))).toEqual(["mini"]);
  });

  it("#4082: a machine added again after that is removed there again, never only from the list", async () => {
    const { box, fakes, sealer, runtime, id } = await removedThereOnly();
    sealer.state.up = true;
    await addMachine(runtime, "box");
    await runtime.written();
    // The same entry, connected, with Clawtrate there again.
    expect(entries(runtime).find((each) => each.id === id)).toMatchObject({ connected: true });
    expect(await box.devices()).toHaveLength(1);

    const before = fakes.box.calls.length;
    expect(await press(runtime, { type: "machineRemove", homeId: id })).toMatchObject({
      state: "removed",
    });
    expect(fakes.box.calls.slice(before)).toContain("uninstall");
    expect(await box.devices()).toEqual([]);
    expect(entries(runtime).map((each) => each.name)).toEqual(["mini"]);
  });

  it.each(["machineRemove", "machineForget"] as const)(
    "#4082: after a relaunch, %s of a machine Clawtrate was removed from but still listed takes it out",
    async (type) => {
      const { fakes, transport, files, runtime, id, answer } = await removedThereOnly();
      expect(answer).toEqual({ state: "save-failed" });
      await runtime.close();

      // The failed write couldn't say it was removed there: it is listed as before.
      const again = await app(await thisMac(), transport, files);
      expect(entries(again).map((each) => each.id)).toContain(id);
      const before = fakes.box.calls.length;
      expect(await press(again, { type, homeId: id })).toMatchObject({ state: "removed" });
      // Nothing is installed there to remove: done all the same, and nothing paired again.
      if (type === "machineRemove") expect(fakes.box.calls.slice(before)).toContain("remove");
      expect(fakes.box.calls.slice(before)).not.toContain("pair");
      expect(entries(again).map((each) => each.name)).toEqual(["mini"]);
      await again.written();
      expect(await keptNames(sealedMachineStore(files.machines, fakeBox()))).toEqual(["mini"]);
    },
  );

  it("#4082: a reconnect that comes in while a removal is writing: the entry isn't back, on the list or in the file, and no client or forward is left open", async () => {
    const { fakes, transport } = await twoBoxes();
    const files = keptFiles();
    const ssh = held(sealedMachineStore(files.machines, fakeBox()));
    const runtime = await app(await thisMac(), transport, files, undefined, ssh.store);
    await addMachine(runtime, "box");
    await addMachine(runtime, "mini");
    await runtime.written();
    const id = idOf(runtime, "box");
    const forwards = () => fakes.box.calls.filter((call) => call === "forward").length;
    const closes = () => fakes.box.calls.filter((call) => call === "close").length;

    // Its forward drops, and its reconnect waits at the forward.
    const forward = Promise.withResolvers<void>();
    fakes.box.say.hold = forward.promise;
    const tried = forwards();
    await fakes.box.drop();
    await expect.poll(forwards).toBeGreaterThan(tried);

    ssh.hold();
    const removing = press(runtime, { type: "machineForget", homeId: id });
    await ssh.saving;
    // The reconnect gets in while the removal's write is under way.
    forward.resolve();
    await expect
      .poll(() => runtime.homeClients().get(id)?.state.connection.status)
      .toBe("connected");
    ssh.release();
    expect(await removing).toEqual({ state: "removed" });
    await expect.poll(closes).toBe(forwards());
    // Another write of the same list comes after any the reconnect asked for.
    await switchTo(runtime, "mini", "Bea");
    await runtime.written();

    expect(entries(runtime).map((each) => each.name)).toEqual(["mini"]);
    expect(runtime.homeClients().has(id)).toBe(false);
    expect(await keptNames(sealedMachineStore(files.machines, fakeBox()))).toEqual(["mini"]);
    expect(closes()).toBe(forwards());
  });

  it("#4082: a quit while a removal is writing: once the write lands, the computer is out of the file and this Mac is let go there", async () => {
    const { transport } = await twoBoxes();
    const studio = await codeComputer("studio", "Cy");
    const office = await codeComputer("office", "Dee");
    const files = keptFiles();
    const code = held(sealedComputerStore(files.computers, fakeBox()));
    const runtime = await app(await thisMac(), transport, files, code.store);
    for (const computer of [studio, office])
      expect((await runtime.connect(await computer.link())).kind).toBe("connected");
    await until(runtime.client.store, () =>
      ["studio", "office"].every((name) => entries(runtime).some((each) => each.name === name)),
    );
    await runtime.written();
    code.hold();
    const removing = pressCode(runtime, {
      type: "otherComputerForget",
      homeId: idOf(runtime, "studio"),
    });
    await code.saving;
    const closing = runtime.close();
    code.release();
    await closing;

    expect(await keptNames(sealedComputerStore(files.computers, fakeBox()))).toEqual(["office"]);
    expect(await removing).toEqual({ state: "removed" });
    await expect.poll(studio.devices).toEqual([]);
    expect(await office.devices()).toHaveLength(1);
  });

  it("#4082: a quit while a removal is writing: when the write isn't kept, the computer stays in the file and this Mac stays let in there", async () => {
    const { transport } = await twoBoxes();
    const studio = await codeComputer("studio", "Cy");
    const files = keptFiles();
    const sealer = awayBox();
    const code = held(sealedComputerStore(files.computers, sealer.box));
    const runtime = await app(await thisMac(), transport, files, code.store);
    expect((await runtime.connect(await studio.link())).kind).toBe("connected");
    await until(runtime.client.store, () =>
      entries(runtime).some((each) => each.name === "studio"),
    );
    await runtime.written();
    const id = idOf(runtime, "studio");
    const stopped = vi.spyOn(runtime.homeClients().get(id)!, "stop");
    const onDisk = await readFile(files.computers);
    code.hold();
    const removing = pressCode(runtime, { type: "otherComputerForget", homeId: id });
    await code.saving;
    const closing = runtime.close();
    sealer.state.up = false;
    code.release();
    await closing;

    expect(await removing).toEqual({ state: "save-failed" });
    expect(await readFile(files.computers)).toEqual(onDisk);
    // Its connection was left to the removal, which ends it.
    expect(stopped).toHaveBeenCalledTimes(1);
    expect(await studio.devices()).toHaveLength(1);
  });

  it("#7437: a temporary pairing can be saved without another code or another device", async () => {
    const { transport } = await twoBoxes();
    const files = keptFiles();
    const sealer = awayBox();
    sealer.state.up = false;
    const runtime = await app(
      await thisMac(),
      transport,
      files,
      sealedComputerStore(files.computers, sealer.box),
    );
    const studio = await codeComputer("studio", "Cy");
    await runtime.connect(await studio.link());
    const homeId = idOf(runtime, "studio");
    const devices = (await studio.devices()).map((device) => device.id);
    expect(devices).toHaveLength(1);
    const save = () => pressCode(runtime, { type: "otherComputerSave", homeId });
    expect(homeOf(runtime, homeId)?.unsavedPairing).toBe(true);
    expect(await save()).toBe(false);
    expect(homeOf(runtime, homeId)?.unsavedPairing).toBe(true);
    expect(existsSync(files.computers)).toBe(false);
    sealer.state.up = true;
    expect(await save()).toBe(true);
    expect(homeOf(runtime, homeId)?.unsavedPairing).toBeUndefined();
    await runtime.close();
    const again = await app(await thisMac(), transport, files);
    await until(again.client.store, () => homeOf(again, homeId)?.connected);
    expect(homeOf(again, homeId)?.unsavedPairing).toBeUndefined();
    expect((await studio.devices()).map((device) => device.id)).toEqual(devices);
  });

  it("#4082: a computer by setup code added while secure storage is away is removed at once, and lets this Mac go", async () => {
    const { transport } = await twoBoxes();
    const studio = await codeComputer("studio", "Cy");
    const files = keptFiles();
    const sealer = awayBox();
    sealer.state.up = false;
    const store = sealedComputerStore(files.computers, sealer.box);
    const runtime = await app(await thisMac(), transport, files, store);
    expect((await runtime.connect(await studio.link())).kind).toBe("connected");
    await until(runtime.client.store, () =>
      entries(runtime).some((each) => each.name === "studio"),
    );
    expect(await studio.devices()).toHaveLength(1);

    const homeId = idOf(runtime, "studio");
    expect(await pressCode(runtime, { type: "otherComputerForget", homeId })).toEqual({
      state: "removed",
    });
    expect(entries(runtime)).toEqual([]);
    expect(await studio.devices()).toEqual([]);
    sealer.state.up = true;
    expect(await pressCode(runtime, { type: "otherComputerSave", homeId })).toBe(false);
    expect(existsSync(files.computers)).toBe(false);
  });

  it("#4082: a machine over SSH added while secure storage is away is removed once Clawtrate is off it, never left as not connected", async () => {
    const { box, mini, fakes, transport } = await twoBoxes();
    const files = keptFiles();
    const sealer = awayBox();
    sealer.state.up = false;
    const store = sealedMachineStore(files.machines, sealer.box);
    const runtime = await app(await thisMac(), transport, files, undefined, store);
    await addMachine(runtime, "box");
    await addMachine(runtime, "mini");

    expect(
      await press(runtime, { type: "machineRemove", homeId: idOf(runtime, "box") }),
    ).toMatchObject({ state: "removed" });
    expect(fakes.box.calls).toContain("uninstall");
    expect(await box.devices()).toEqual([]);
    expect(entries(runtime).map((each) => each.name)).toEqual(["mini"]);
    // Only from here: off the list, and nothing done there.
    const before = fakes.mini.calls.length;
    expect(await press(runtime, { type: "machineForget", homeId: idOf(runtime, "mini") })).toEqual({
      state: "removed",
    });
    expect(entries(runtime)).toEqual([]);
    expect(fakes.mini.calls.slice(before)).not.toContain("uninstall");
    expect(await mini.devices()).toHaveLength(1);
    expect(existsSync(files.machines)).toBe(false);
  });

  it("#4082: one added while secure storage is away and saved since needs its removal saved too, also after a save that wasn't kept", async () => {
    const { box, fakes, transport } = await twoBoxes();
    const studio = await codeComputer("studio", "Cy");
    const office = await codeComputer("office", "Dee");
    const files = keptFiles();
    const sealer = awayBox();
    sealer.state.up = false;
    const runtime = await app(
      await thisMac(),
      transport,
      files,
      sealedComputerStore(files.computers, sealer.box),
      sealedMachineStore(files.machines, sealer.box),
    );
    await addMachine(runtime, "box");
    expect((await runtime.connect(await studio.link())).kind).toBe("connected");
    // Storage is back, and a later save of each list holds them.
    sealer.state.up = true;
    await addMachine(runtime, "mini");
    expect((await runtime.connect(await office.link())).kind).toBe("connected");
    await until(runtime.client.store, () =>
      NAMES.every((name) => entries(runtime).some((each) => each.name === name)),
    );
    await runtime.written();
    const onDisk = {
      machines: await readFile(files.machines),
      computers: await readFile(files.computers),
    };

    // Storage is away again, and a later save of each list isn't kept: the files still hold them.
    sealer.state.up = false;
    await switchTo(runtime, "mini", "Bea");
    await switchTo(runtime, "office", "Dee");
    await runtime.written();
    const before = { entries: entries(runtime), ...onDisk };
    const calls = fakes.box.calls.length;
    expect(
      await pressCode(runtime, { type: "otherComputerForget", homeId: idOf(runtime, "studio") }),
    ).toEqual({ state: "save-failed" });
    expect(await press(runtime, { type: "machineForget", homeId: idOf(runtime, "box") })).toEqual({
      state: "save-failed",
    });
    expect({
      entries: entries(runtime),
      machines: await readFile(files.machines),
      computers: await readFile(files.computers),
    }).toEqual(before);
    expect(fakes.box.calls.slice(calls)).toEqual([]);
    expect(await studio.devices()).toHaveLength(1);
    expect(await box.devices()).toHaveLength(1);
  });

  it("#4082: two windows remove a different computer each, in turn: both stay removed after a relaunch, and a Remove of one already gone answers not-found", async () => {
    const { box, mini, fakes, studio, office, files, runtime } = await four();
    await connectedEach(runtime);
    const [boxId, studioId] = [idOf(runtime, "box"), idOf(runtime, "studio")];
    // One window removes box; the other, studio, in turn.
    expect(await press(runtime, { type: "machineRemove", homeId: boxId })).toMatchObject({
      state: "removed",
    });
    expect(await pressCode(runtime, { type: "otherComputerForget", homeId: studioId })).toEqual({
      state: "removed",
    });
    // The second window's sheet for box, still open there: nothing is done again.
    const before = fakes.box.calls.length;
    expect(await press(runtime, { type: "machineRemove", homeId: boxId })).toEqual({
      state: "not-found",
    });
    expect(await press(runtime, { type: "machineForget", homeId: boxId })).toEqual({
      state: "not-found",
    });
    expect(await pressCode(runtime, { type: "otherComputerForget", homeId: studioId })).toEqual({
      state: "not-found",
    });
    expect(fakes.box.calls.slice(before)).toEqual([]);
    expect(await box.devices()).toEqual([]);
    expect(await studio.devices()).toEqual([]);
    expect((await mini.devices()).length).toBe(1);
    expect((await office.devices()).length).toBe(1);
    await runtime.close();

    const again = await app(await thisMac(), routed(fakes), files);
    expect(
      entries(again)
        .map((each) => each.name)
        .sort(),
    ).toEqual(["mini", "office"]);
  });
});

/**
 * `box` and then `mini` added, `mini` in use; `box`'s engine has ended this Mac's session, so it
 * reads Not connected. Every write so far has landed.
 */
async function endedAway(changeSsh: Partial<Parameters<typeof withMachines>[0]> = {}) {
  const { box, mini, fakes, transport } = await twoBoxes();
  const files = keptFiles();
  const ssh = held(sealedMachineStore(files.machines, fakeBox()));
  const code = held(sealedComputerStore(files.computers, fakeBox()));
  const runtime = await app(
    await thisMac(),
    transport,
    files,
    code.store,
    ssh.store,
    [],
    {},
    changeSsh,
  );
  await addMachine(runtime, "box");
  await addMachine(runtime, "mini");
  const [boxId, miniId] = [idOf(runtime, "box"), idOf(runtime, "mini")];
  expect(runtime.client.state.botHomeId).toBe(miniId);
  await box.owner.call("device.revoke", { deviceId: (await box.devices())[0]!.id });
  await until(runtime.client.store, (state) =>
    state.connection.machine?.list?.some((entry) => entry.id === boxId && entry.revoked),
  );
  await runtime.written();
  return { box, mini, fakes, files, ssh, code, runtime, boxId, miniId };
}

/** Each machine's entry as the window is told it, by its name. */
const listed = (runtime: App) =>
  Object.fromEntries(
    (runtime.client.state.connection.machine?.list ?? []).map((entry) => [entry.target, entry]),
  );

/** What the file keeps of each machine, by its name: in use, and whether its session is kept. */
const onDisk = async (path: string) => {
  const kept = await sealedMachineStore(path, fakeBox()).load();
  return Object.fromEntries(
    (kept === null ? [] : [kept, ...(kept.others ?? [])]).map((each) => [
      each.name,
      { current: each.current, paired: each.device.token !== "" },
    ]),
  );
};

describe("#4082: connect any computer over SSH again from its own page", () => {
  it("#4082: Connect again on a computer not in use connects it there, and the one in use keeps its connection, its window and its place", async () => {
    const { box, fakes, files, runtime, boxId, miniId } = await endedAway();
    const miniClient = runtime.homeClients().get(miniId);
    const view = runtime.session({});
    onTestFinished(() => view.dispose());
    const tasks = await until(runtime.client.store, (state) => {
      const all = Object.values(state.tasksByBot).flat();
      return all.length > 0 && all;
    });
    const task = tasks[0]!.key;
    await view.apply({ type: "openSession", key: task });
    const onMini = fakes.mini.calls.length;

    expect(await press(runtime, { type: "machineConnectAgain", homeId: boxId })).toEqual({
      state: "started",
    });
    expect((await ended(runtime, "box")).status).toBe("done");
    // Paired again there, over SSH; nothing asked of mini.
    expect(fakes.box.calls.filter((call) => call === "pair")).toHaveLength(2);
    expect(await box.devices()).toHaveLength(1);
    expect(fakes.mini.calls.slice(onMini)).toEqual([]);
    await until(runtime.client.store, () =>
      entries(runtime).some((each) => each.id === boxId && each.connected),
    );
    // Still on mini, with the same connection and the task the window had open.
    expect(runtime.client.state.botHomeId).toBe(miniId);
    expect(botNames(runtime.client.state)).toEqual(["Bea"]);
    expect(runtime.homeClients().get(miniId)).toBe(miniClient);
    expect([...view.openTasks()]).toEqual([task]);
    expect(listed(runtime)).toMatchObject({
      box: { revoked: false, current: false },
      mini: { revoked: false, current: true },
    });
    await runtime.written();
    expect(await onDisk(files.machines)).toEqual({
      box: { current: false, paired: true },
      mini: { current: true, paired: true },
    });
  });

  it("#4082: Connect again pressed while another window sets a computer up or a removal runs answers busy, changes nothing, and is never made later", async () => {
    const { fakes, ssh, code, runtime, boxId, miniId } = await endedAway();
    const studio = await codeComputer("studio", "Cy");
    const onBox = fakes.box.calls.length;

    code.hold();
    const adding = pressCode(runtime, {
      type: "otherComputerConnect",
      text: await studio.link(),
      by: "another-window",
    });
    await code.saving;
    expect(runtime.client.state.connection.machine?.setup).toEqual({ by: "another-window" });
    expect(await press(runtime, { type: "machineConnectAgain", homeId: boxId })).toEqual({
      state: "busy",
    });
    code.release();
    await adding;

    ssh.hold();
    const removing = press(runtime, { type: "machineForget", homeId: miniId });
    await ssh.saving;
    expect(runtime.client.state.connection.machine?.setup).toEqual({ removal: true });
    expect(
      await press(runtime, { type: "machineConnectAgain", homeId: boxId, by: "this-window" }),
    ).toEqual({ state: "busy" });
    ssh.release();
    expect(await removing).toEqual({ state: "removed" });
    await runtime.written();

    // Nothing of either press ran, then or once the change before it ended.
    expect(fakes.box.calls.slice(onBox)).toEqual([]);
    expect(runtime.client.state.connection.machine?.run?.name).not.toBe("box");
    expect(listed(runtime).box).toMatchObject({ revoked: true });
    // The next press is a change of its own, at once.
    expect(await press(runtime, { type: "machineConnectAgain", homeId: boxId })).toEqual({
      state: "started",
    });
    expect((await ended(runtime, "box")).status).toBe("done");
  });

  it("#4082: Connect again uses its new session only once its entry is written, and a write that fails lets that session go there and leaves the entry as it was", async () => {
    const { box, fakes, files, ssh, runtime, boxId, miniId } = await endedAway();
    const before = await readFile(files.machines);
    const count = (call: string) => fakes.box.calls.filter((each) => each === call).length;
    const was = { forwards: count("forward"), closes: count("close") };
    ssh.hold();
    expect(await press(runtime, { type: "machineConnectAgain", homeId: boxId })).toEqual({
      state: "started",
    });
    await ssh.saving;
    // Paired there, and not yet used here: still not connected.
    expect(await box.devices()).toHaveLength(1);
    expect(runtime.homeClients().has(boxId)).toBe(false);
    expect(listed(runtime).box).toMatchObject({ revoked: true });
    expect(entries(runtime).find((each) => each.id === boxId)).toMatchObject({ connected: false });

    await failWrites(files.machines);
    ssh.release();
    expect((await ended(runtime, "box")).status).toBe("stopped");
    // The session made there is let go, and nothing here changed.
    expect(await box.devices()).toEqual([]);
    expect(listed(runtime).box).toMatchObject({ revoked: true, current: false });
    expect(runtime.homeClients().has(boxId)).toBe(false);
    expect(runtime.client.state.botHomeId).toBe(miniId);
    expect(await readFile(files.machines)).toEqual(before);
    // Its own forward closed; the entry's stays as it was.
    expect({ forwards: count("forward"), closes: count("close") }).toEqual({
      forwards: was.forwards + 1,
      closes: was.closes + 1,
    });
  });

  it("#4082: a removal under way when Connect again is pressed wins: the entry never comes back, on the list or in the file, and no client or forward is left open", async () => {
    const { fakes, files, ssh, runtime, boxId, miniId } = await endedAway();
    const onBox = fakes.box.calls.length;
    ssh.hold();
    // Only remove it from this Mac, from one window; Connect again from another, meanwhile.
    const removing = press(runtime, { type: "machineForget", homeId: boxId });
    await ssh.saving;
    expect(
      await press(runtime, { type: "machineConnectAgain", homeId: boxId, by: "another-window" }),
    ).toEqual({ state: "busy" });
    ssh.release();
    expect(await removing).toEqual({ state: "removed" });
    // Its page, still open in that window: it isn't listed anymore.
    expect(
      await press(runtime, { type: "machineConnectAgain", homeId: boxId, by: "another-window" }),
    ).toEqual({ state: "not-found" });
    await runtime.written();

    expect(fakes.box.calls.slice(onBox).filter((call) => call !== "close")).toEqual([]);
    expect(entries(runtime).map((each) => each.id)).toEqual([miniId]);
    expect(runtime.homeClients().has(boxId)).toBe(false);
    expect(await onDisk(files.machines)).toEqual({ mini: { current: true, paired: true } });
    const forwards = fakes.box.calls.filter((call) => call === "forward").length;
    expect(fakes.box.calls.filter((call) => call === "close")).toHaveLength(forwards);
  });

  it("#4082: a computer's own Tailscale check is said on its entry alone, and another computer's Verify and Try again never open or clear it", async () => {
    const { fakes, runtime, boxId, miniId } = await endedAway();
    const answer = (link: string) => ({
      link,
      ...Promise.withResolvers<"approved" | "expired">(),
    });
    const checks = {
      box: answer("https://login.tailscale.com/a/made-up-box"),
      mini: answer("https://login.tailscale.com/a/made-up-mini"),
    };
    onTestFinished(() => {
      checks.box.resolve("expired");
      checks.mini.resolve("expired");
    });
    // mini, in use, drops, and its try by itself waits on its check.
    fakes.mini.say.check = { link: checks.mini.link, answered: checks.mini.promise };
    await fakes.mini.drop();
    await until(runtime.client.store, () => listed(runtime).mini?.check?.state === "waiting");
    // box, not in use, waits on its own, for Connect again pressed on its page.
    fakes.box.say.check = { link: checks.box.link, answered: checks.box.promise };
    await press(runtime, { type: "machineConnectAgain", homeId: boxId });
    await until(runtime.client.store, () => listed(runtime).box?.check?.state === "waiting");

    expect(listed(runtime).box?.check).toMatchObject({ name: "box", id: boxId });
    expect(listed(runtime).mini?.check).toMatchObject({ name: "mini", id: miniId });
    const opened: string[] = [];
    const verify = (homeId: string, key: number) =>
      answerMachineCommand(
        { type: "machineVerify", homeId, key },
        runtime,
        () => true,
        async (link) => {
          opened.push(link);
        },
      );
    await verify(miniId, listed(runtime).mini!.check!.key - 1);
    expect(opened).toEqual([]);
    await verify(miniId, listed(runtime).mini!.check!.key);
    expect(opened).toEqual([checks.mini.link]);
    await verify(boxId, listed(runtime).box!.check!.key);
    expect(opened).toEqual([checks.mini.link, checks.box.link]);

    // mini's Try again: its own try only, and box's check stays as it was.
    await pressCode(runtime, { type: "retryBotHome", homeId: miniId });
    expect(listed(runtime).box?.check).toMatchObject({ state: "waiting", id: boxId });
    expect(runtime.checkLink(boxId)).toBe(checks.box.link);
    expect(runtime.checkLink(miniId)).toBe(checks.mini.link);
    // Approved: box connects, and only its own check goes.
    checks.box.resolve("approved");
    expect((await ended(runtime, "box")).status).toBe("done");
    expect(listed(runtime).box?.check).toBeUndefined();
    expect(listed(runtime).mini?.check).toMatchObject({ state: "waiting", id: miniId });
    expect(runtime.client.state.botHomeId).toBe(miniId);
  });

  it("#5651: a first Add whose check ended is made again on that computer, by the name ssh knows, with the one in use left alone", async () => {
    const { box, mini, fakes } = await twoBoxes();
    const transport = routed({ box: fakes.box, "mini.local": fakes.mini });
    const runtime = await app(await thisMac(), transport, keptFiles());
    await addMachine(runtime, "box");
    const ran = fakes.box.calls.length;
    const link = "https://login.tailscale.com/a/made-up-mini";
    fakes.mini.say.check = { link, answered: Promise.resolve("expired"), at: "true" };
    runtime.add("mini.local");
    expect((await ended(runtime, "mini.local")).status).toBe("stopped");
    const check = runtime.client.state.connection.machine?.check;
    expect(check).toMatchObject({ state: "ended", name: "mini", target: "mini.local" });
    expect(check).not.toHaveProperty("id");

    // While another change runs, it starts nothing.
    const name = check!.target!;
    const gone = Promise.withResolvers<void>();
    void runtime.setup.run(undefined, () => gone.promise, true);
    const before = fakes.mini.calls.length;
    expect(await press(runtime, { type: "machineAdd", name })).toEqual({ state: "busy" });
    expect(fakes.mini.calls.length).toBe(before);
    gone.resolve();
    await until(runtime.client.store, (state) => state.connection.machine?.setup === undefined);

    delete fakes.mini.say.check;
    expect(await press(runtime, { type: "machineAdd", name })).toEqual({ state: "started" });
    await until(runtime.client.store, () => listed(runtime)["mini.local"]?.current);
    expect(runtime.client.state.connection.machine?.check).toBeUndefined();
    expect(await mini.devices()).toHaveLength(1);
    expect(await box.devices()).toHaveLength(1);
    expect(fakes.box.calls.length).toBe(ran);
  });

  /** `endedAway`, with Install again on `name` stopped by a check that ran out at the call `at`. */
  async function installHeld(
    name: "box" | "mini",
    at: string,
    changeSsh: Parameters<typeof endedAway>[0] = {},
  ) {
    const made = await endedAway(changeSsh);
    const { fakes, runtime } = made;
    const homeId = name === "box" ? made.boxId : made.miniId;
    const link = `https://login.tailscale.com/a/made-up-${name}`;
    fakes[name].say.check = { link, answered: Promise.resolve("expired"), at };
    await press(runtime, { type: "machineAdd", name });
    expect((await ended(runtime, name)).status).toBe("stopped");
    return { ...made, homeId, fake: fakes[name] };
  }
  const windowCheck = (runtime: App) => runtime.client.state.connection.machine?.check;

  it("#6056: a late Verify for a first Add never opens a listed computer's waiting page", async () => {
    const { fakes, transport } = await twoBoxes();
    const runtime = await app(await thisMac(), transport, keptFiles());
    await addMachine(runtime, "box");
    const { promise: answered, resolve } = Promise.withResolvers<"expired">();
    onTestFinished(() => resolve("expired"));
    const link = "https://login.tailscale.com/a/made-up-box";
    fakes.box.say.check = { link, answered };
    await fakes.box.drop();
    await until(runtime.client.store, () => windowCheck(runtime)?.state === "waiting");
    const first = Promise.withResolvers<"expired">();
    onTestFinished(() => first.resolve("expired"));
    const page = "https://login.tailscale.com/a/made-up-mini";
    fakes.mini.say.check = { link: page, answered: first.promise, at: "true" };
    await press(runtime, { type: "machineAdd", name: "mini" });
    await until(runtime.client.store, () => windowCheck(runtime)?.target === "mini");
    const { target, key } = windowCheck(runtime)!;
    const verify = { type: "machineVerify", target: target!, key } as const;
    const opened: string[] = [];
    const open = async (href: string) => void opened.push(href);
    await answerMachineCommand({ ...verify, key: key - 1 }, runtime, () => true, open);
    await answerMachineCommand({ ...verify, target: "other" }, runtime, () => true, open);
    expect(opened).toEqual([]);
    await answerMachineCommand(verify, runtime, () => true, open);
    expect(opened).toEqual([page]);
    first.resolve("expired");
    expect((await ended(runtime, "mini")).status).toBe("stopped");
    expect(runtime.checkLink()).toBe(link);
    await answerMachineCommand(verify, runtime, () => true, open);
    expect(opened).toEqual([page]);
  });

  it("#6056: switching away hides an automatic reconnect whose check ended in use", async () => {
    const { fakes, transport } = await twoBoxes();
    const runtime = await app(
      await thisMac(),
      transport,
      keptFiles(),
      undefined,
      undefined,
      [],
      {},
      { giveUpMs: 0 },
    );
    await addMachine(runtime, "mini");
    await addMachine(runtime, "box");
    const homeId = idOf(runtime, "box");
    fakes.box.say.check = {
      link: "https://login.tailscale.com/a/made-up-box",
      answered: Promise.resolve("expired"),
    };
    await fakes.box.drop();
    await until(
      runtime.client.store,
      () => windowCheck(runtime)?.state === "ended" && runtime.tries(homeId)?.goOn === false,
    );
    await switchTo(runtime, "mini", "Bea");
    expect(listed(runtime).box?.check).toBeUndefined();
    expect(windowCheck(runtime)).toBeUndefined();
  });

  it.each([
    ["Install again", "takes the prompt"],
    ["Connect again", "takes the prompt"],
    ["reconnect", "takes the prompt"],
    ["background reconnect", "stays hidden"],
  ])("#6056: after a new Add's check ended, %s on a listed computer %s", async (way) => {
    const { box, fakes } = await twoBoxes();
    const spare = boxTransport(box, {
      check: {
        link: "https://login.tailscale.com/a/made-up-spare",
        answered: Promise.resolve("expired"),
        at: "true",
      },
    });
    const runtime = await app(
      await thisMac(),
      routed({ ...fakes, spare }),
      keptFiles(),
      undefined,
      undefined,
      [],
      {},
      { giveUpMs: 0 },
    );
    await addMachine(runtime, "box");
    const homeId = idOf(runtime, "box");
    if (way !== "reconnect") await addMachine(runtime, "mini");
    if (way === "Connect again") {
      await box.owner.call("device.revoke", { deviceId: (await box.devices())[0]!.id });
      await until(runtime.client.store, () => listed(runtime).box?.revoked);
    }
    await press(runtime, { type: "machineAdd", name: "spare" });
    expect((await ended(runtime, "spare")).status).toBe("stopped");
    const previous = windowCheck(runtime);
    expect(previous).toMatchObject({ state: "ended", target: "spare" });

    const link = "https://login.tailscale.com/a/made-up-box";
    const { promise: answered, resolve } = Promise.withResolvers<"expired">();
    onTestFinished(() => resolve("expired"));
    const install = way === "Install again";
    fakes.box.say.check = { link, answered, at: install ? "true" : "status" };
    const before = fakes.box.calls.length;
    if (install) await press(runtime, { type: "machineAdd", name: "box" });
    else if (way === "Connect again") await press(runtime, { type: "machineConnectAgain", homeId });
    else await fakes.box.drop();
    if (way === "background reconnect") {
      await vi.waitFor(() => expect(fakes.box.calls.slice(before)).toContain("status"));
      expect(listed(runtime).box?.check).toBeUndefined();
      expect(windowCheck(runtime)).toEqual(previous);
      expect(runtime.checkLink()).toBeNull();
      return;
    }

    await until(runtime.client.store, () => listed(runtime).box?.check?.state === "waiting");
    expect(windowCheck(runtime)).toMatchObject({ name: "box", id: homeId, state: "waiting" });
    expect(runtime.checkLink()).toBe(link);
    const opened: string[] = [];
    await answerMachineCommand(
      { type: "machineVerify", homeId: windowCheck(runtime)!.id!, key: windowCheck(runtime)!.key },
      runtime,
      () => true,
      async (page) => void opened.push(page),
    );
    expect(opened).toEqual([link]);

    resolve("expired");
    if (way === "reconnect")
      await until(runtime.client.store, () => runtime.tries(homeId)?.goOn === false);
    else expect((await ended(runtime, "box")).status).toBe("stopped");
    if (way === "Connect again")
      await until(runtime.client.store, () => listed(runtime).box?.check === undefined);
    const check = windowCheck(runtime)!;
    expect(check).toMatchObject({ name: "box", id: homeId, state: "ended" });
    expect(check.target).toBe(install ? "box" : undefined);
    expect(runtime.checkLink()).toBeNull();

    delete fakes.box.say.check;
    const from = fakes.box.calls.length;
    if (install) await press(runtime, { type: "machineAdd", name: check.target! });
    else if (way === "Connect again")
      await press(runtime, { type: "machineConnectAgain", homeId: check.id! });
    else await pressCode(runtime, { type: "retryBotHome", homeId: check.id! });
    await connectedEach(runtime);
    if (way !== "reconnect") expect((await ended(runtime, "box")).status).toBe("done");
    expect(fakes.box.calls.slice(from).includes("install")).toBe(install);
    expect(spare.calls).toEqual(["true"]);
    expect(windowCheck(runtime)).toEqual(previous);
  });

  it("#6056: when two installs expire, Try again installs only on the last computer tried, even if the other is in use", async () => {
    const { runtime, fakes, boxId } = await installHeld("mini", "true");
    fakes.box.say.check = {
      link: "https://login.tailscale.com/a/made-up-box",
      answered: Promise.resolve("expired"),
      at: "true",
    };
    await press(runtime, { type: "machineAdd", name: "box" });
    expect((await ended(runtime, "box")).status).toBe("stopped");
    await runtime.written();
    expect(listed(runtime).mini?.check).toMatchObject({ state: "ended", target: "mini" });
    expect(windowCheck(runtime)).toMatchObject({ state: "ended", id: boxId, target: "box" });
    delete fakes.box.say.check;
    delete fakes.mini.say.check;
    const before = fakes.mini.calls.length;
    await press(runtime, { type: "machineAdd", name: windowCheck(runtime)!.target! });
    expect((await ended(runtime, "box")).status).toBe("done");
    expect(fakes.box.calls.filter((step) => step === "install")).toHaveLength(2);
    expect(fakes.mini.calls.slice(before)).not.toContain("install");
  });

  it.each<["box" | "mini", string, string]>([
    ["box", "true", "not in use, held at its first call"],
    ["box", "service", "not in use, held once it was installed"],
    ["box", "status", "not in use, held as it connects"],
    ["mini", "true", "in use, held at its first call"],
    ["mini", "status", "in use, held as it connects"],
  ])(
    "#5680: after a check ran out during Install again on %s, held at %s (%s), Try again's name installs there and only there",
    async (name, at) => {
      const { fakes, runtime, homeId, fake } = await installHeld(name, at);
      const other = fakes[name === "box" ? "mini" : "box"].calls;
      const check = { state: "ended", name, id: homeId, target: name };
      expect(windowCheck(runtime)).toMatchObject(check);
      expect(listed(runtime)[name]?.check).toMatchObject(check);

      // Approved only now: nothing is installed by itself.
      delete fake.say.check;
      const [ran, elsewhere] = [fake.calls.length, other.length];
      await later(200);
      expect(fake.calls.slice(ran)).not.toContain("install");
      expect(windowCheck(runtime)).toMatchObject(check);

      const from = fake.calls.length;
      await press(runtime, { type: "machineAdd", name: windowCheck(runtime)!.target! });
      expect((await ended(runtime, name)).status).toBe("done");
      expect(fake.calls.slice(from)).toContain("install");
      expect(other.slice(elsewhere)).toEqual([]);
      expect(listed(runtime)[name]).toMatchObject({ id: homeId, revoked: false });
      expect(listed(runtime)[name]).not.toHaveProperty("check");
      expect(windowCheck(runtime)).toBeUndefined();
      expect(entries(runtime)).toHaveLength(2);
    },
  );

  it("#5680: a check approved while Install again waits lets that install go on, with no other press", async () => {
    const { fakes, runtime, boxId } = await endedAway();
    const { promise: answered, resolve } = Promise.withResolvers<"approved" | "expired">();
    onTestFinished(() => resolve("expired"));
    fakes.box.say.check = { link: "https://login.tailscale.com/a/made-up", answered, at: "true" };
    await press(runtime, { type: "machineAdd", name: "box" });
    await until(runtime.client.store, () => windowCheck(runtime)?.state === "waiting");
    expect(windowCheck(runtime)).toMatchObject({ id: boxId, target: "box" });
    resolve("approved");
    expect((await ended(runtime, "box")).status).toBe("done");
    expect(fakes.box.calls.filter((each) => each === "install")).toHaveLength(2);
    expect(windowCheck(runtime)).toBeUndefined();
  });

  it("#5680: an install made again that fails for another reason leaves no check, and installs nothing later", async () => {
    const { runtime, fake } = await installHeld("box", "true");
    delete fake.say.check;
    fake.say.down = true;
    await press(runtime, { type: "machineAdd", name: "box" });
    await until(runtime.client.store, () => windowCheck(runtime) === undefined);
    expect((await ended(runtime, "box")).results.reach?.state).toBe("ssh-failed");
    expect(listed(runtime).box).not.toHaveProperty("check");
    fake.say.down = false;
    const from = fake.calls.length;
    await later(200);
    expect(fake.calls.slice(from)).toEqual([]);
  });

  it.each<["box" | "mini", string]>([
    ["box", "not-installed"],
    ["box", "check-ended"],
    ["mini", "not-installed"],
    ["mini", "check-ended"],
  ])(
    "#5680: on %s, whose Connect again failed before (%s), only an Install again's own check that ran out takes that reason's place",
    async (name, before) => {
      const { mini, fakes, runtime, boxId, miniId } = await endedAway();
      const [fake, homeId] = name === "box" ? [fakes.box, boxId] : [fakes.mini, miniId];
      if (name === "mini") {
        await mini.owner.call("device.revoke", { deviceId: (await mini.devices())[0]!.id });
        await until(runtime.client.store, () => listed(runtime).mini?.revoked);
      }
      const link = "https://login.tailscale.com/a/made-up";
      const expired = { link, answered: Promise.resolve("expired" as const) };
      if (before === "check-ended") fake.say.check = expired;
      else answers(fake, "status", { code: 127, stdout: "" });
      await press(runtime, { type: "machineConnectAgain", homeId });
      expect((await ended(runtime, name)).status).toBe("stopped");
      expect(listed(runtime)[name]).toMatchObject({ failed: { state: before } });

      // An Install again that can't reach it says nothing newer of it.
      delete fake.say.check;
      fake.say.down = true;
      await press(runtime, { type: "machineAdd", name });
      expect((await ended(runtime, name)).results.reach?.state).toBe("ssh-failed");
      expect(listed(runtime)[name]).toMatchObject({ failed: { state: before } });

      fake.say.down = false;
      fake.say.check = { ...expired, at: "true" };
      await press(runtime, { type: "machineAdd", name });
      await until(runtime.client.store, () => listed(runtime)[name]?.check?.state === "ended");
      expect(listed(runtime)[name]).toMatchObject({
        current: name === "mini",
        check: { id: homeId, target: name },
      });
      expect(listed(runtime)[name]).not.toHaveProperty("failed");
    },
  );

  it.each(["drops", "ends its session"])(
    "#5680: an Install again's check that ran out on a connected computer is gone once that computer %s",
    async (how) => {
      const { mini, runtime, fake } = await installHeld("mini", "true", { retryFirstMs: 60_000 });
      expect(listed(runtime).mini?.check).toMatchObject({ state: "ended", target: "mini" });
      expect(runtime.client.state.connection.status).toBe("connected");
      if (how === "drops") await fake.drop();
      else await mini.owner.call("device.revoke", { deviceId: (await mini.devices())[0]!.id });
      await until(runtime.client.store, (state) => state.connection.status !== "connected");
      await until(runtime.client.store, () => listed(runtime).mini?.check === undefined);
      expect(windowCheck(runtime)).toBeUndefined();
    },
  );

  it("#5680: once only the engine goes on a connected computer, an Install again's check that ran out is gone there, and Try again only connects", async () => {
    const { mini, runtime, fake, miniId } = await installHeld("mini", "true");
    expect(windowCheck(runtime)).toMatchObject({ state: "ended", target: "mini" });
    delete fake.say.check;
    // SSH and its forward stay up.
    await mini.engine.close();
    await until(runtime.client.store, (state) => state.connection.status !== "connected");
    expect(listed(runtime).mini).toMatchObject({ current: true });
    expect(listed(runtime).mini).not.toHaveProperty("check");
    expect(windowCheck(runtime)).toBeUndefined();

    // The card's button, by what its entry says, as the interface reads it.
    const from = fake.calls.length;
    const target = listed(runtime).mini?.check?.target;
    if (target !== undefined) await press(runtime, { type: "machineAdd", name: target });
    else await pressCode(runtime, { type: "retryBotHome", homeId: miniId });
    await until(runtime.client.store, () => fake.calls.slice(from).includes("status"));
    await later(200);
    expect(fake.calls.slice(from)).not.toContain("install");
  });

  it("#5680: an Install again stopped while its check waits, by a switch away, leaves why Connect again failed before", async () => {
    const { mini, runtime, fakes, miniId } = await endedAway();
    await mini.owner.call("device.revoke", { deviceId: (await mini.devices())[0]!.id });
    await until(runtime.client.store, () => listed(runtime).mini?.revoked);
    answers(fakes.mini, "status", { code: 127, stdout: "" });
    await press(runtime, { type: "machineConnectAgain", homeId: miniId });
    expect((await ended(runtime, "mini")).status).toBe("stopped");
    expect(listed(runtime).mini).toMatchObject({ failed: { state: "not-installed" } });
    const { promise: answered, resolve } = Promise.withResolvers<"expired">();
    onTestFinished(() => resolve("expired"));
    fakes.mini.say.check = { link: "https://login.tailscale.com/a/made-up", answered, at: "true" };
    await press(runtime, { type: "machineAdd", name: "mini" });
    await until(runtime.client.store, () => listed(runtime).mini?.check?.state === "waiting");

    await press(runtime, { type: "machineUse", computer: "this" });
    expect((await ended(runtime, "mini")).status).toBe("stopped");
    expect(listed(runtime).mini).not.toHaveProperty("check");
    expect(listed(runtime).mini).toMatchObject({
      current: false,
      failed: { state: "not-installed" },
    });
  });

  it("#5680: a check that only a connect asked for never names an install, also after an Install again's", async () => {
    const { runtime, boxId, fake, fakes, miniId } = await installHeld("box", "true");
    // Connect again on that computer: its check is a connect's from its press on.
    const { promise: answered, resolve } = Promise.withResolvers<"expired">();
    onTestFinished(() => resolve("expired"));
    fake.say.check = { link: "https://login.tailscale.com/a/made-up-again", answered };
    await press(runtime, { type: "machineConnectAgain", homeId: boxId });
    await until(runtime.client.store, () => listed(runtime).box?.check?.state === "waiting");
    expect(listed(runtime).box?.check).toMatchObject({ id: boxId });
    expect(listed(runtime).box?.check).not.toHaveProperty("target");
    resolve("expired");
    expect((await ended(runtime, "box")).status).toBe("stopped");
    await until(runtime.client.store, () => listed(runtime).box?.check === undefined);
    expect(listed(runtime).box).toMatchObject({ failed: { state: "check-ended" } });

    // Nor does a try by itself of the one in use.
    fakes.mini.say.check = {
      link: "https://login.tailscale.com/a/made-up-mini",
      answered: Promise.resolve("expired"),
    };
    await fakes.mini.drop();
    await until(runtime.client.store, () => listed(runtime).mini?.check?.state === "ended");
    expect(windowCheck(runtime)).toMatchObject({ state: "ended", id: miniId });
    expect(windowCheck(runtime)).not.toHaveProperty("target");
    expect(fake.calls.filter((each) => each === "install")).toHaveLength(1);
  });

  it("#5680: Remove takes back an Install again whose check ran out, also when it can't reach the computer", async () => {
    const { runtime, boxId, fake } = await installHeld("box", "true");
    delete fake.say.check;
    fake.say.down = true;
    await press(runtime, { type: "machineRemove", homeId: boxId });
    expect(listed(runtime).box?.removal).not.toBeNull();
    expect(listed(runtime).box).not.toHaveProperty("check");
    expect(windowCheck(runtime)).toBeUndefined();
  });

  it("#5680: a saved name for ssh at its longest is read whole, and a saved list with a longer one isn't read", async () => {
    const { fakes } = await twoBoxes();
    const longest = `${"u".repeat(32)}@${"h".repeat(253)}`;
    const files = keptFiles();
    const transport = routed({ [longest]: fakes.box });
    const first = await app(await thisMac(), transport, files);
    await addMachine(first, longest);
    const target = (runtime: App) => runtime.client.state.connection.machine?.list?.[0]?.target;
    expect(target(first)).toBe(longest);
    await first.close();

    const store = sealedMachineStore(files.machines, fakeBox());
    const kept = (await store.load())!;
    expect(kept.name).toBe(longest);
    const again = await app(await thisMac(), transport, files);
    expect(target(again)).toBe(longest);
    await again.close();
    // Longer than ssh's own names can be: no part of it is taken for a computer.
    await store.save({ ...kept, name: `${longest}h` });
    const calls = fakes.box.calls.length;
    const last = await app(await thisMac(), transport, files);
    expect(target(last)).toBeUndefined();
    expect(fakes.box.calls.length).toBe(calls);
  });

  it("#4082: Retry on a computer not in use says it connects, with its own check, until that try ends", async () => {
    const local = await thisMac();
    const { fakes, transport } = await twoBoxes();
    const runtime = await app(local, transport, keptFiles());
    await addMachine(runtime, "mini");
    await addMachine(runtime, "box");
    const miniId = idOf(runtime, "mini");
    const { promise: answered, resolve: end } = Promise.withResolvers<"expired">();
    onTestFinished(() => end("expired"));
    const link = "https://login.tailscale.com/a/made-up-retry";
    fakes.mini.say.check = { link, answered };
    const tried = fakes.mini.calls.length;
    await fakes.mini.drop();
    // Its try by itself waits on the check, and nothing says so.
    await until(runtime.client.store, () => fakes.mini.calls.slice(tried).includes("status"));
    await later(0);
    expect(listed(runtime).mini).not.toHaveProperty("trying");
    expect(listed(runtime).mini).not.toHaveProperty("check");

    await pressCode(runtime, { type: "retryBotHome", homeId: miniId });
    await until(runtime.client.store, () => listed(runtime).mini?.check !== undefined);
    expect(listed(runtime).mini).toMatchObject({
      trying: true,
      check: { state: "waiting", name: "mini", id: miniId },
    });
    expect(runtime.checkLink(miniId)).toBe(link);
    // The computer in use has none, so the window's own prompt stays shut.
    expect(runtime.checkLink()).toBeNull();

    end("expired");
    await until(runtime.client.store, () => listed(runtime).mini?.trying === undefined);
    expect(listed(runtime).mini).not.toHaveProperty("check");
    expect(runtime.checkLink(miniId)).toBeNull();
  });

  it("#4281: a computer over SSH whose session ended says so in the window's list, in use or not and after a relaunch, until it is connected again", async () => {
    const { mini, fakes, files, runtime, boxId, miniId } = await endedAway();
    // Not in use.
    expect(homeOf(runtime, boxId)).toMatchObject({ ended: true, connected: false, current: false });
    expect(homeOf(runtime, miniId)).not.toHaveProperty("ended");
    // In use.
    await mini.owner.call("device.revoke", { deviceId: (await mini.devices())[0]!.id });
    await until(runtime.client.store, () => homeOf(runtime, miniId)?.ended);
    expect(runtime.client.state.connection.error?.code).toBe("DEVICE_SESSION_ENDED");
    expect(homeOf(runtime, miniId)).toMatchObject({ ended: true, connected: false, current: true });
    await runtime.written();
    await runtime.close();

    const again = await app(await thisMac(), routed(fakes), files);
    expect(homeOf(again, boxId)).toMatchObject({ ended: true, connected: false });
    expect(homeOf(again, miniId)).toMatchObject({ ended: true, connected: false });
    expect(await press(again, { type: "machineConnectAgain", homeId: boxId })).toEqual({
      state: "started",
    });
    expect((await ended(again, "box")).status).toBe("done");
    await until(again.client.store, () => homeOf(again, boxId)?.connected);
    expect(homeOf(again, boxId)).not.toHaveProperty("ended");
  });

  it("#4082: a switch made while Connect again of another computer connects stands: it finishes without switching back", async () => {
    const { files, ssh, runtime, boxId } = await endedAway();
    const here = runtime.client.state.botHomes!.find((home) => home.kind === "here")!.id;
    ssh.hold();
    await press(runtime, { type: "machineConnectAgain", homeId: boxId });
    await ssh.saving;
    // Back to This Mac meanwhile: in use at once.
    expect(runtime.useBotHome(here)).toBe(true);
    ssh.release();
    expect((await ended(runtime, "box")).status).toBe("done");
    await runtime.written();
    expect(runtime.client.state.botHomeId).toBe(here);
    expect(entries(runtime).filter((each) => each.current)).toEqual([]);
    expect(listed(runtime).box).toMatchObject({ revoked: false, current: false });
    expect(await onDisk(files.machines)).toEqual({
      box: { current: false, paired: true },
      mini: { current: false, paired: true },
    });
  });

  it("#4082: after a relaunch, a computer that was not connected still is, and Connect again from its page connects it, not in use", async () => {
    const { fakes, files, runtime, boxId, miniId } = await endedAway();
    await runtime.close();
    const again = await app(await thisMac(), routed(fakes), files);
    expect(listed(again).box).toMatchObject({ revoked: true, current: false });
    expect(again.homeClients().has(boxId)).toBe(false);
    const pairs = fakes.box.calls.filter((call) => call === "pair").length;

    expect(await press(again, { type: "machineConnectAgain", homeId: boxId })).toEqual({
      state: "started",
    });
    expect((await ended(again, "box")).status).toBe("done");
    expect(fakes.box.calls.filter((call) => call === "pair")).toHaveLength(pairs + 1);
    expect(listed(again).box).toMatchObject({ revoked: false, current: false });
    expect(again.client.state.botHomeId).toBe(miniId);
    await until(again.client.store, () => entries(again).every((each) => each.connected));
  });

  it.each([
    ["lands", true],
    ["fails", false],
  ] as const)(
    "#4082: a quit while Connect again of a computer not in use is writing waits for it: when the write %s, the file and that engine agree",
    async (_, lands) => {
      const { box, fakes, files, ssh, runtime, boxId } = await endedAway();
      const before = await readFile(files.machines);
      ssh.hold();
      await press(runtime, { type: "machineConnectAgain", homeId: boxId });
      await ssh.saving;
      const closing = runtime.close();
      if (!lands) await failWrites(files.machines);
      ssh.release();
      await closing;

      if (lands) {
        expect((await onDisk(files.machines)).box).toEqual({ current: false, paired: true });
        expect(await box.devices()).toHaveLength(1);
      } else {
        expect(await readFile(files.machines)).toEqual(before);
        expect(await box.devices()).toEqual([]);
      }
      const forwards = fakes.box.calls.filter((call) => call === "forward").length;
      expect(fakes.box.calls.filter((call) => call === "close")).toHaveLength(forwards);
    },
  );
});

/**
 * `studio` and then `office` added by setup code, `office` in use; `studio`'s engine has ended this
 * Mac's session, so it reads Not connected. Every write so far has landed.
 */
async function endedCode() {
  const { transport } = await twoBoxes();
  const home = join(tempDir("code-"), "home");
  const studio = await codeComputer("studio", "Cy", home);
  const office = await codeComputer("office", "Dee");
  const files = keptFiles();
  const code = held(sealedComputerStore(files.computers, fakeBox()));
  const runtime = await app(await thisMac(), transport, files, code.store);
  for (const computer of [studio, office])
    expect((await runtime.connect(await computer.link())).kind).toBe("connected");
  await until(runtime.client.store, () =>
    ["studio", "office"].every((name) => entries(runtime).some((each) => each.name === name)),
  );
  const [studioId, officeId] = [idOf(runtime, "studio"), idOf(runtime, "office")];
  expect(runtime.client.state.botHomeId).toBe(officeId);
  await endSession(runtime, studio, studioId);
  await runtime.written();
  return { transport, home, studio, office, files, code, runtime, studioId, officeId };
}

/** `computer`'s engine ends this Mac's session, and the entry `id` says so. */
async function endSession(
  runtime: App,
  computer: Awaited<ReturnType<typeof codeComputer>>,
  id: string,
) {
  await computer.owner.call("device.revoke", { deviceId: (await computer.devices())[0]!.id });
  await until(runtime.client.store, () => homeOf(runtime, id)?.ended);
}

/** The home `id` names, as the window is told it. */
const homeOf = (runtime: App, id: string) =>
  runtime.client.state.botHomes?.find((home) => home.id === id);

/** What the file keeps of each computer by setup code, in its order. */
const codesOnDisk = async (path: string) => {
  const kept = await sealedComputerStore(path, fakeBox()).load();
  return (kept === null ? [] : [kept, ...(kept.others ?? [])]).map((each) => ({
    name: each.name,
    current: each.current,
    paired: each.device.token !== "",
  }));
};

/** Paste a setup code on the page of the computer `homeId` names, in the window `by`. */
const paste = (runtime: App, homeId: string, text: string, by = "this-window") =>
  pressCode(runtime, { type: "otherComputerConnect", text, by, homeId });

describe("#4082: a computer added with a setup code stays when its session ends, and takes a new code on its page", () => {
  it("#4082: it stays listed as not connected, with no bots and no token, a relaunch keeps it so and never dials it, and Remove takes it off", async () => {
    const { transport, studio, files, runtime, studioId, officeId } = await endedCode();
    const gone = { connected: false, ended: true, current: false, bots: [], tasksByBot: {} };
    expect(homeOf(runtime, studioId)).toMatchObject({ name: "studio", ...gone });
    expect(runtime.homeClients().has(studioId)).toBe(false);
    expect(runtime.pairings().has(studioId)).toBe(false);
    // Nothing connects it, by itself or by a Retry or a Switch, without a new code.
    await pressCode(runtime, { type: "retryBotHome", homeId: studioId });
    expect(runtime.useBotHome(studioId)).toBe(false);
    expect(runtime.client.state.botHomeId).toBe(officeId);
    expect(await codesOnDisk(files.computers)).toEqual([
      { name: "office", current: true, paired: true },
      { name: "studio", current: false, paired: false },
    ]);
    await runtime.close();

    const dialled: string[] = [];
    const again = await app(await thisMac(), transport, files, undefined, undefined, dialled);
    await until(again.client.store, () => homeOf(again, officeId)?.connected);
    expect(homeOf(again, studioId)).toMatchObject({ name: "studio", ...gone });
    expect(dialled.filter((url) => url.includes(`:${studio.engine.port}/`))).toEqual([]);
    expect(dialled).not.toEqual([]);

    expect(await pressCode(again, { type: "otherComputerForget", homeId: studioId })).toEqual({
      state: "removed",
    });
    expect(entries(again).map((each) => each.id)).toEqual([officeId]);
    expect((await codesOnDisk(files.computers)).map((each) => each.name)).toEqual(["office"]);
  });

  it("#4082: a new code on its page connects it again in its place, and the one in use keeps its connection", async () => {
    const { studio, files, runtime, studioId, officeId } = await endedCode();
    const officeClient = runtime.homeClients().get(officeId);
    expect(await paste(runtime, studioId, await studio.link())).toEqual({ kind: "connected" });
    expect(entries(runtime)).toEqual([
      { id: studioId, kind: "code", name: "studio", current: false, connected: true },
      { id: officeId, kind: "code", name: "office", current: true, connected: true },
    ]);
    expect(homeOf(runtime, studioId)?.ended).toBeUndefined();
    await until(runtime.client.store, () => homeOf(runtime, studioId)?.bots.length === 1);
    expect(runtime.client.state.botHomeId).toBe(officeId);
    expect(runtime.homeClients().get(officeId)).toBe(officeClient);
    expect(await studio.devices()).toHaveLength(1);
    expect(await codesOnDisk(files.computers)).toEqual([
      { name: "office", current: true, paired: true },
      { name: "studio", current: false, paired: true },
    ]);
    // It is the entry it was: switched to and removed by the same id.
    await switchTo(runtime, "studio", "Cy");
    expect(runtime.client.state.botHomeId).toBe(studioId);
  });

  it("#4082: a code from the same engine at a new address takes its place", async () => {
    const { home, studio, files, runtime, studioId, officeId } = await endedCode();
    studio.owner.stop();
    await studio.engine.close();
    const moved = await codeComputer("studio", null, home);
    expect(moved.engine.port).not.toBe(studio.engine.port);
    expect(await paste(runtime, studioId, await moved.link())).toEqual({ kind: "connected" });
    expect(entries(runtime).map((each) => [each.id, each.connected])).toEqual([
      [studioId, true],
      [officeId, true],
    ]);
    await runtime.written();
    const kept = await sealedComputerStore(files.computers, fakeBox()).load();
    expect(kept?.others?.map((each) => each.host)).toEqual([`127.0.0.1:${moved.engine.port}`]);
  });

  it("#4082: an entry that never stored its engine takes a code from the same address, and no other", async () => {
    const { transport } = await twoBoxes();
    const studio = await codeComputer("studio", "Cy");
    const office = await codeComputer("office", "Dee");
    const files = keptFiles();
    await sealedComputerStore(files.computers, fakeBox()).save({
      host: `127.0.0.1:${studio.engine.port}`,
      device: { id: "an-earlier-pairing", token: "" },
      name: "studio",
      current: false,
    });
    const runtime = await app(await thisMac(), transport, files);
    const id = pairingId({ kind: "computer", device: "an-earlier-pairing" });
    expect(await paste(runtime, id, await office.link())).toEqual({
      kind: "another",
      name: "office",
      was: "new",
    });
    expect(homeOf(runtime, id)?.ended).toBe(true);
    expect(await paste(runtime, id, await studio.link())).toEqual({ kind: "connected" });
    expect(homeOf(runtime, id)).toMatchObject({ name: "studio", connected: true });
    expect(entries(runtime)).toHaveLength(2);
  });

  it("#4082: a code for another computer adds that one, says so, and leaves this one and the one in use as they are", async () => {
    const { files, runtime, studioId, officeId } = await endedCode();
    const attic = await codeComputer("attic", "Eve");
    expect(await paste(runtime, studioId, await attic.link())).toEqual({
      kind: "another",
      name: "attic",
      was: "new",
    });
    expect(homeOf(runtime, studioId)).toMatchObject({ ended: true, connected: false });
    expect(entries(runtime).map((each) => [each.name, each.current])).toEqual([
      ["studio", false],
      ["office", true],
      ["attic", false],
    ]);
    expect(runtime.client.state.botHomeId).toBe(officeId);
    await runtime.written();
    expect(await codesOnDisk(files.computers)).toEqual([
      { name: "office", current: true, paired: true },
      { name: "studio", current: false, paired: false },
      { name: "attic", current: false, paired: true },
    ]);
  });

  it("#4082: a code for another computer that is connected already says so, and leaves both listed as they were", async () => {
    const { office, runtime, studioId } = await endedCode();
    expect(await paste(runtime, studioId, await office.link())).toEqual({
      kind: "another",
      name: "office",
      was: "connected",
    });
    expect(homeOf(runtime, studioId)).toMatchObject({ ended: true, connected: false });
    // Its new pairing takes the place of its earlier one, and it is still the one in use.
    await until(runtime.client.store, () =>
      entries(runtime).some((each) => each.name === "office" && each.connected),
    );
    expect(entries(runtime).map((each) => [each.name, each.current])).toEqual([
      ["studio", false],
      ["office", true],
    ]);
    await expect.poll(async () => (await office.devices()).length).toBe(1);
  });

  it("#4082: one in use when its session ends stays in use, and a new code connects it there; left, it stays listed", async () => {
    const { transport, studio, office, files, runtime, studioId, officeId } = await endedCode();
    await endSession(runtime, office, officeId);
    // As before: in use, with nothing of its bots, until the person leaves it or gives it a code.
    expect(runtime.client.state).toMatchObject({
      botHomeId: officeId,
      bots: [],
      connection: { status: "error", error: { code: "DEVICE_SESSION_ENDED" } },
    });
    expect(await paste(runtime, officeId, await office.link())).toEqual({ kind: "connected" });
    await until(runtime.client.store, (state) => botNames(state).join() === "Dee");
    expect(runtime.client.state.botHomeId).toBe(officeId);
    await runtime.written();
    expect((await codesOnDisk(files.computers))[0]).toEqual({
      name: "office",
      current: true,
      paired: true,
    });

    // Its code for another computer, listed or not, goes to that one, as adding it does. Listed and
    // not connected, that one connects again.
    await endSession(runtime, office, officeId);
    expect(await paste(runtime, officeId, await studio.link())).toEqual({
      kind: "another",
      name: "studio",
      was: "away",
    });
    expect(runtime.client.state.botHomeId).toBe(studioId);
    expect(homeOf(runtime, officeId)).toMatchObject({ ended: true, current: false });

    // A relaunch after one in use ended opens on this Mac, with both listed.
    await endSession(runtime, studio, studioId);
    await runtime.close();
    const again = await app(await thisMac(), transport, files);
    expect(botNames(again.client.state)).toEqual(["Mia"]);
    expect(
      entries(again)
        .map((each) => [each.id, each.current, homeOf(again, each.id)?.ended])
        .sort(),
    ).toEqual(
      [
        [officeId, false, true],
        [studioId, false, true],
      ].sort(),
    );
  });

  it("#4082: a switch made while a new code is writing stands: it connects without switching back", async () => {
    const { office, code, runtime, studioId, officeId } = await endedCode();
    const here = runtime.client.state.botHomes!.find((home) => home.kind === "here")!.id;
    await endSession(runtime, office, officeId);
    await runtime.written();
    code.hold();
    const connecting = paste(runtime, officeId, await office.link());
    await code.saving;
    expect(runtime.useBotHome(here)).toBe(true);
    code.release();
    expect(await connecting).toEqual({ kind: "connected" });
    expect(runtime.client.state.botHomeId).toBe(here);
    expect(entries(runtime).map((each) => [each.id, each.connected, each.current])).toEqual([
      [studioId, false, false],
      [officeId, true, false],
    ]);
  });

  it("#4082: a code pasted while another window sets a computer up or a removal runs answers busy, is never used later, and works once pressed again", async () => {
    const { studio, code, runtime, studioId, officeId } = await endedCode();
    const attic = await codeComputer("attic", "Eve");
    const link = await studio.link();
    code.hold();
    const adding = pressCode(runtime, {
      type: "otherComputerConnect",
      text: await attic.link(),
      by: "another-window",
    });
    await code.saving;
    expect(await paste(runtime, studioId, link)).toEqual({ kind: "busy" });
    code.release();
    expect(await adding).toEqual({ kind: "connected" });
    await runtime.written();
    expect(await studio.devices()).toEqual([]);
    expect(homeOf(runtime, studioId)?.ended).toBe(true);

    // Remove and an add wait for no code's connect either.
    const connecting = paste(runtime, studioId, link);
    for (const homeId of [studioId, officeId])
      expect(await pressCode(runtime, { type: "otherComputerForget", homeId })).toEqual({
        state: "busy",
      });
    expect(await connecting).toEqual({ kind: "connected" });
    expect(await studio.devices()).toHaveLength(1);
    expect(entries(runtime)).toHaveLength(3);
  });

  it("#4082: a new session is used only once its entry is written, and a write that fails lets that session go there and leaves the entry as it was", async () => {
    const { studio, files, code, runtime, studioId, officeId } = await endedCode();
    const before = await readFile(files.computers);
    code.hold();
    const connecting = paste(runtime, studioId, await studio.link());
    await code.saving;
    // Paired there, and not yet used here.
    expect(await studio.devices()).toHaveLength(1);
    expect(homeOf(runtime, studioId)).toMatchObject({ ended: true, connected: false });
    expect(runtime.homeClients().has(studioId)).toBe(false);
    await failWrites(files.computers);
    code.release();
    expect(await connecting).toEqual({ kind: "failed", name: "127.0.0.1" });
    expect(await studio.devices()).toEqual([]);
    expect(homeOf(runtime, studioId)).toMatchObject({ ended: true, name: "studio" });
    expect(runtime.homeClients().has(studioId)).toBe(false);
    expect(runtime.client.state.botHomeId).toBe(officeId);
    expect(await readFile(files.computers)).toEqual(before);
  });

  it("#4082: a removal under way when a code is pasted wins: the entry never comes back, on the list or in the file, and nothing is let in there", async () => {
    const { studio, files, code, runtime, studioId, officeId } = await endedCode();
    const link = await studio.link();
    code.hold();
    const removing = pressCode(runtime, { type: "otherComputerForget", homeId: studioId });
    await code.saving;
    expect(await paste(runtime, studioId, link, "another-window")).toEqual({ kind: "busy" });
    code.release();
    expect(await removing).toEqual({ state: "removed" });
    // Its page's sheet, still open in that window: it isn't listed any more.
    expect(await paste(runtime, studioId, link, "another-window")).toEqual({ kind: "gone" });
    await runtime.written();
    expect(entries(runtime).map((each) => each.id)).toEqual([officeId]);
    expect(runtime.homeClients().has(studioId)).toBe(false);
    expect(await studio.devices()).toEqual([]);
    expect((await codesOnDisk(files.computers)).map((each) => each.name)).toEqual(["office"]);
  });

  it("#4082: a session that ends while a removal is writing, its own or another's, brings nothing back and loses nothing", async () => {
    const { transport } = await twoBoxes();
    const studio = await codeComputer("studio", "Cy");
    const office = await codeComputer("office", "Dee");
    const files = keptFiles();
    const code = held(sealedComputerStore(files.computers, fakeBox()));
    const runtime = await app(await thisMac(), transport, files, code.store);
    for (const computer of [studio, office])
      expect((await runtime.connect(await computer.link())).kind).toBe("connected");
    await until(runtime.client.store, () =>
      ["studio", "office"].every((name) => entries(runtime).some((each) => each.name === name)),
    );
    const [studioId, officeId] = [idOf(runtime, "studio"), idOf(runtime, "office")];
    await runtime.written();
    code.hold();
    const removing = pressCode(runtime, { type: "otherComputerForget", homeId: studioId });
    await code.saving;
    await endSession(runtime, studio, studioId);
    await endSession(runtime, office, officeId);
    code.release();
    expect(await removing).toEqual({ state: "removed" });
    await runtime.written();
    expect(entries(runtime).map((each) => each.id)).toEqual([officeId]);
    expect(await codesOnDisk(files.computers)).toEqual([
      { name: "office", current: false, paired: false },
    ]);
  });

  it.each([
    ["lands", true],
    ["fails", false],
  ] as const)(
    "#4082: a quit while a new code's entry is writing waits for it: when the write %s, the file and that engine agree",
    async (_, lands) => {
      const { transport, studio, files, code, runtime, studioId } = await endedCode();
      const before = await readFile(files.computers);
      code.hold();
      const connecting = paste(runtime, studioId, await studio.link());
      await code.saving;
      let quit = false;
      const closing = runtime.close().then(() => (quit = true));
      await later(0);
      expect(quit).toBe(false);
      if (!lands) await failWrites(files.computers);
      code.release();
      await closing;
      await connecting;
      if (!lands) {
        expect(await readFile(files.computers)).toEqual(before);
        expect(await studio.devices()).toEqual([]);
        return;
      }
      expect(await studio.devices()).toHaveLength(1);
      const again = await app(await thisMac(), transport, files);
      await until(again.client.store, () => homeOf(again, studioId)?.connected);
    },
  );
});

/** The latest Connect again of `box`, pressed and ended. */
async function againOnBox(runtime: App, homeId: string) {
  expect(await press(runtime, { type: "machineConnectAgain", homeId })).toEqual({
    state: "started",
  });
  return (await ended(runtime, "box")).status;
}

/** What `box`'s call `step` answers from now on, in place of its own. */
function answers(fake: ReturnType<typeof boxTransport>, step: string, instead: Partial<Answer>) {
  const { run } = fake.transport;
  fake.transport.run = async (...call) => {
    const said = await run(...call);
    return fake.calls.at(-1) === step ? { ...said, ...instead } : said;
  };
}

/** A computer's engine from another version: it refuses what it is sent, as that engine would. */
async function otherVersion() {
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await once(server, "listening");
  onTestFinished(() => {
    for (const socket of server.clients) socket.terminate();
    server.close();
  });
  server.on("connection", (socket) =>
    socket.once("message", () => {
      socket.send(JSON.stringify({ t: "refused", reason: "protocol" }));
      socket.close(1008);
    }),
  );
  return (server.address() as AddressInfo).port;
}

describe("#4227: a computer over SSH says why Connect again failed, and can be stopped", () => {
  type Made = Awaited<ReturnType<typeof endedAway>>;
  it.each<[string, (made: Made) => Promise<void> | void, string]>([
    [
      "the computer is off",
      ({ fakes }) => {
        fakes.box.say.down = true;
        const stderr = "ssh: connect to host box.example port 22: Connection refused\n";
        answers(fakes.box, "true", { stderr });
      },
      "unreachable",
    ],
    [
      "Clawtrate is gone there",
      ({ fakes }) => answers(fakes.box, "status", { code: 127, stdout: "" }),
      "not-installed",
    ],
    [
      "Clawtrate isn't running there",
      ({ fakes }) => void (fakes.box.say.stopped = true),
      "not-running",
    ],
    [
      "its version is another",
      async ({ fakes }) => {
        const front = await socketInFront(await otherVersion());
        const { forward } = fakes.box.transport;
        fakes.box.transport.forward = async (...call) => {
          const made = await forward(...call);
          if (made.state !== "forwarded" || made.socketPath === null) return made;
          return { ...made, socketPath: front.socketPath };
        };
      },
      "other-version",
    ],
    [
      "its check ran out",
      ({ fakes }) =>
        void (fakes.box.say.check = {
          link: "https://login.tailscale.com/a/made-up",
          answered: Promise.resolve("expired"),
        }),
      "check-ended",
    ],
  ])(
    "#4227: when %s, its entry says so until it connects, and nothing else changes",
    async (_, fail, state) => {
      const made = await endedAway();
      const { files, runtime, boxId, miniId } = made;
      await fail(made);
      expect(await againOnBox(runtime, boxId)).toBe("stopped");
      expect(listed(runtime).box).toMatchObject({ revoked: true, failed: { state } });
      expect(listed(runtime).mini).not.toHaveProperty("failed");
      expect(runtime.client.state.botHomeId).toBe(miniId);
      await runtime.written();
      expect(await onDisk(files.machines)).toEqual({
        box: { current: false, paired: false },
        mini: { current: true, paired: true },
      });
    },
  );

  it("#4227: a press after a failure takes the reason away, and one that gets in leaves none", async () => {
    const { fakes, runtime, boxId } = await endedAway();
    fakes.box.say.down = true;
    await againOnBox(runtime, boxId);
    expect(listed(runtime).box?.failed).toMatchObject({ state: "ssh-failed" });
    fakes.box.say.down = false;
    const forward = Promise.withResolvers<void>();
    fakes.box.say.hold = forward.promise;
    await press(runtime, { type: "machineConnectAgain", homeId: boxId });
    expect(listed(runtime).box).not.toHaveProperty("failed");
    forward.resolve();
    expect((await ended(runtime, "box")).status).toBe("done");
    expect(listed(runtime).box).toMatchObject({ revoked: false });
    expect(listed(runtime).box).not.toHaveProperty("failed");
  });

  it("#4227: where Clawtrate wasn't running, Try again starts it there, or says who has to sign in", async () => {
    const { fakes, runtime, boxId } = await endedAway();
    fakes.box.say.stopped = true;
    const from = fakes.box.calls.length;
    await againOnBox(runtime, boxId);
    // The first press only tries: nothing is started there before the page has said it isn't running.
    expect(fakes.box.calls.slice(from)).not.toContain("service");

    fakes.box.say.service = { refused: "no-session" };
    await againOnBox(runtime, boxId);
    expect(listed(runtime).box?.failed).toEqual({ state: "no-session" });

    delete fakes.box.say.service;
    fakes.box.say.stopped = false;
    const then = fakes.box.calls.length;
    expect(await againOnBox(runtime, boxId)).toBe("done");
    expect(fakes.box.calls.slice(then)).toContain("service");
  });

  it.each<[string, Record<string, unknown>, string]>([
    [
      "another program held its port",
      { installed: true, refused: "port-in-use", port: 4790 },
      "port-in-use",
    ],
    ["it couldn't be kept running", { installed: true, running: false }, "keep-running-failed"],
  ])("#4227: after %s, one Try again starts it there and connects", async (_, service, state) => {
    const { fakes, runtime, boxId } = await endedAway();
    fakes.box.say.stopped = true;
    await againOnBox(runtime, boxId);
    fakes.box.say.service = service;
    await againOnBox(runtime, boxId);
    expect(listed(runtime).box?.failed?.state).toBe(state);

    delete fakes.box.say.service;
    fakes.box.say.stopped = false;
    const then = fakes.box.calls.length;
    expect(await againOnBox(runtime, boxId)).toBe("done");
    expect(fakes.box.calls.slice(then)).toContain("service");
  });

  it("#4227: one that waits for a check is stopped, says nothing of it, and an Add starts at once", async () => {
    const { fakes, runtime, boxId } = await endedAway();
    const { promise: answered, resolve: end } = Promise.withResolvers<"expired">();
    onTestFinished(() => end("expired"));
    fakes.box.say.check = { link: "https://login.tailscale.com/a/made-up", answered };
    await press(runtime, { type: "machineConnectAgain", homeId: boxId });
    await until(runtime.client.store, () => listed(runtime).box?.check?.state === "waiting");
    expect(runtime.client.state.connection.machine?.run).toMatchObject({
      name: "box",
      again: true,
    });

    expect(
      await press(runtime, { type: "machineConnectAgain", homeId: boxId, cancel: true }),
    ).toEqual({ state: "stopped" });
    expect((await ended(runtime, "box")).status).toBe("stopped");
    expect(listed(runtime).box).toMatchObject({ revoked: true });
    expect(listed(runtime).box).not.toHaveProperty("failed");
    expect(listed(runtime).box).not.toHaveProperty("check");
    expect(runtime.checkLink(boxId)).toBeNull();
    expect(runtime.client.state.connection.machine?.setup).toBeUndefined();

    // Nothing waits for it any more: another change starts at its own press.
    expect(await press(runtime, { type: "machineAdd", name: "mini" })).toEqual({
      state: "started",
    });
    expect((await ended(runtime, "mini")).status).toBe("done");
  });

  it("#4227: Cancel ends only a Connect again of its own computer, never an Add", async () => {
    const { fakes, runtime, boxId, miniId } = await endedAway();
    const forward = Promise.withResolvers<void>();
    onTestFinished(() => forward.resolve());
    fakes.box.say.hold = forward.promise;
    await press(runtime, { type: "machineAdd", name: "box" });
    for (const homeId of [boxId, miniId])
      expect(await press(runtime, { type: "machineConnectAgain", homeId, cancel: true })).toEqual({
        state: "stopped",
      });
    expect(
      await press(runtime, { type: "machineConnectAgain", homeId: "home-gone", cancel: true }),
    ).toEqual({ state: "not-found" });
    expect(runtime.client.state.connection.machine?.run).toMatchObject({ status: "running" });
    expect(runtime.client.state.connection.machine?.run).not.toHaveProperty("again");
    forward.resolve();
    expect((await ended(runtime, "box")).status).toBe("done");
  });
});

/** Clawtrate is off `box`, and the app quit before the list could say so. `mini` stays in use. */
async function removedUnwritten() {
  const { fakes, transport } = await twoBoxes();
  const files = keptFiles();
  const sealer = awayBox();
  const store = sealedMachineStore(files.machines, sealer.box);
  const runtime = await app(await thisMac(), transport, files, undefined, store);
  await addMachine(runtime, "mini");
  await addMachine(runtime, "box");
  await runtime.written();
  const id = idOf(runtime, "box");
  // Secure storage goes away once Clawtrate is off that computer, before the list is written.
  const { run } = fakes.box.transport;
  fakes.box.transport.run = async (...call) => {
    const said = await run(...call);
    if (fakes.box.calls.at(-1) === "remove") sealer.state.up = false;
    return said;
  };
  expect(await press(runtime, { type: "machineRemove", homeId: id })).toEqual({
    state: "save-failed",
  });
  await runtime.close();
  fakes.box.transport.run = run;
  return { fakes, transport, files, id };
}

describe("#4227: a removal that stops halfway, or whose answer is lost", () => {
  it("#4227: an Add and Connect again pressed while a removal runs each answer busy, leave the run shown as it was, and start nothing later", async () => {
    const { fakes, ssh, runtime, boxId, miniId } = await endedAway();
    const run = runtime.client.state.connection.machine?.run;
    ssh.hold();
    const removing = press(runtime, { type: "machineForget", homeId: miniId });
    await ssh.saving;
    const onBox = fakes.box.calls.length;
    expect(await press(runtime, { type: "machineAdd", name: "box" })).toEqual({ state: "busy" });
    expect(await press(runtime, { type: "machineConnectAgain", homeId: boxId })).toEqual({
      state: "busy",
    });
    expect(runtime.client.state.connection.machine?.run).toEqual(run);
    ssh.release();
    expect(await removing).toEqual({ state: "removed" });
    await runtime.written();
    expect(fakes.box.calls.slice(onBox)).toEqual([]);
    expect(runtime.client.state.connection.machine?.run?.name).not.toBe("box");
  });

  it("#4227: after a removal whose last write failed, a relaunch lists it as one only Remove is left for", async () => {
    const { transport, files, id } = await removedUnwritten();
    const again = await app(await thisMac(), transport, files);
    expect(listed(again).box).toMatchObject({ unfinished: true, current: false });
    expect(listed(again).mini).not.toHaveProperty("unfinished");
    // Not connected, never offered as one that is only offline.
    expect(homeOf(again, id)).toMatchObject({ connected: false, ended: true });
    expect(await press(again, { type: "machineRemove", homeId: id })).toMatchObject({
      state: "removed",
    });
    expect(entries(again).map((each) => each.name)).toEqual(["mini"]);
  });

  it("#4227: a computer only Remove is left for stays that while a Remove can't reach it, after a relaunch too", async () => {
    const { fakes, transport, files, id } = await removedUnwritten();
    fakes.box.say.down = true;
    for (let launch = 0; launch < 2; launch++) {
      const again = await app(await thisMac(), transport, files);
      expect(await press(again, { type: "machineRemove", homeId: id })).toEqual({
        ...{ state: "remove-failed", at: "reach" },
        // Clawtrate may be off it already.
        unsure: true,
      });
      expect(listed(again).box).toMatchObject({ unfinished: true, current: false });
      await again.close();
    }
    fakes.box.say.down = false;
    // Reached, and Clawtrate couldn't be taken off: it is there, so Connect again is offered.
    fakes.box.say.remove = { result: "remove-failed", at: "program" };
    const again = await app(await thisMac(), transport, files);
    await press(again, { type: "machineRemove", homeId: id });
    expect(listed(again).box).not.toHaveProperty("unfinished");
  });

  it("#3873: once a Remove got no answer, one that can't reach the computer doesn't say Clawtrate is there, after a relaunch too, until one shows it is", async () => {
    const { fakes, transport } = await twoBoxes();
    const files = keptFiles();
    const runtime = await app(await thisMac(), transport, files);
    await addMachine(runtime, "box");
    const homeId = idOf(runtime, "box");
    const remove = (on: typeof runtime) => press(on, { type: "machineRemove", homeId });
    const unreached = { state: "remove-failed", at: "reach" };
    fakes.box.say.remove = { result: "cut" };
    expect(await remove(runtime)).toEqual({ state: "remove-failed", at: "no-answer" });
    fakes.box.say.down = true;
    expect(await remove(runtime)).toEqual({ ...unreached, unsure: true });
    expect(listed(runtime).box).toMatchObject({ removal: { ...unreached, unsure: true } });
    await runtime.close();
    const again = await app(await thisMac(), transport, files);
    expect(await remove(again)).toEqual({ ...unreached, unsure: true });
    // Connect again stays offered, as after any Remove this app saw fail.
    expect(listed(again).box).not.toHaveProperty("unfinished");
    // Reached, and Clawtrate couldn't be taken off: it is there, and a later try says nothing else.
    fakes.box.say.down = false;
    fakes.box.say.remove = { result: "remove-failed", at: "program" };
    expect(await remove(again)).toEqual({ state: "remove-failed", at: "program" });
    fakes.box.say.down = true;
    expect(await remove(again)).toEqual(unreached);
  });

  it("#7436: an ended session cannot remove a new installation at the old name", async () => {
    const { fakes, runtime, boxId, mini } = await endedAway();
    fakes.box.say.engineId = mini.engine.engineId;
    expect(await press(runtime, { type: "machineRemove", homeId: boxId })).toEqual({
      state: "installation-unverified",
    });
    expect(fakes.box.calls).not.toContain("uninstall");
    expect(listed(runtime).box?.removal).toEqual({ state: "installation-unverified" });
  });

  it("#4269: a Remove for a computer that is off, whose session had ended, says it couldn't be reached", async () => {
    const { fakes, runtime, boxId } = await endedAway();
    fakes.box.say.down = true;
    const unreached = { state: "remove-failed", at: "reach" };
    expect(await press(runtime, { type: "machineRemove", homeId: boxId })).toEqual(unreached);
    expect(listed(runtime).box).toMatchObject({ removal: unreached, revoked: true });
  });

  it("#4227: a removal that failed there leaves nothing unfinished after a relaunch", async () => {
    const { fakes, transport } = await twoBoxes();
    const files = keptFiles();
    const runtime = await app(await thisMac(), transport, files);
    await addMachine(runtime, "box");
    fakes.box.say.remove = { result: "remove-failed", at: "program" };
    expect(await press(runtime, { type: "machineRemove", homeId: idOf(runtime, "box") })).toEqual({
      state: "remove-failed",
      at: "program",
    });
    await runtime.close();
    const again = await app(await thisMac(), transport, files);
    expect(listed(again).box).toMatchObject({ revoked: true });
    expect(listed(again).box).not.toHaveProperty("unfinished");
  });

  it("#4227: a press the host turns away is answered as one it can't confirm, never as removed", async () => {
    const { runtime, boxId } = await endedAway();
    const turnedAway = () => false;
    for (const type of ["machineRemove", "machineForget"] as const)
      expect(
        await answerMachineCommand({ type, homeId: boxId }, runtime, turnedAway, async () => {}),
      ).toEqual({ state: "unconfirmed" });
    expect(
      await answerOtherComputerCommand(
        { type: "otherComputerForget", homeId: boxId },
        runtime,
        turnedAway,
      ),
    ).toEqual({ state: "unconfirmed" });
    expect(entries(runtime).map((each) => each.id)).toContain(boxId);
  });
});

describe("#4178: a name of the person's own for a computer", () => {
  /** Rename of the computer `homeId` names, as the window presses it. */
  const rename = (runtime: App, homeId: string, name: string | null) =>
    pressCode(runtime, { type: "otherComputerRename", homeId, name });

  /** `box` over SSH and `studio` by setup code, `studio` in use, every write landed. */
  async function two() {
    const { box, fakes, transport } = await twoBoxes();
    const studio = await codeComputer("studio", "Cy");
    const files = keptFiles();
    const ssh = held(sealedMachineStore(files.machines, fakeBox()));
    const runtime = await app(await thisMac(), transport, files, undefined, ssh.store);
    await addMachine(runtime, "box");
    expect((await runtime.connect(await studio.link())).kind).toBe("connected");
    await until(runtime.client.store, () =>
      entries(runtime).some((each) => each.name === "studio"),
    );
    await runtime.written();
    const [boxId, studioId] = [idOf(runtime, "box"), idOf(runtime, "studio")];
    return { box, fakes, transport, studio, files, ssh, runtime, boxId, studioId };
  }
  const namesOf = (runtime: App, id: string) => {
    const { name, ownName, called } = homeOf(runtime, id)!;
    return { name, ownName, called };
  };

  it("#4178: a computer over SSH and one by setup code are each shown by it, and by their own again once cleared", async () => {
    const { runtime, box, studio, boxId, studioId } = await two();
    expect(namesOf(runtime, boxId)).toEqual({ name: "box", ownName: "box", called: undefined });
    expect(await rename(runtime, boxId, "Attic")).toEqual({ state: "renamed" });
    expect(await rename(runtime, studioId, "Den")).toEqual({ state: "renamed" });
    expect(namesOf(runtime, boxId)).toEqual({ name: "Attic", ownName: "box", called: "Attic" });
    expect(namesOf(runtime, studioId)).toEqual({ name: "Den", ownName: "studio", called: "Den" });
    // The one in use, wherever the window says it.
    expect(runtime.client.state.connection.otherComputer?.name).toBe("Den");
    await switchTo(runtime, "Attic", "Ada");
    const { connection } = runtime.client.state;
    expect(connection.computer).toBe("Attic");
    expect(connection.otherComputer).toMatchObject({ name: "Attic", host: "box" });
    expect(connection.machine?.kept?.name).toBe("Attic");
    // It is told to neither computer.
    for (const computer of [box, studio])
      expect((await computer.devices()).map((device) => device.name)).toEqual(["Studio Mac"]);

    // Its own name typed is the same as none.
    expect(await rename(runtime, boxId, "box")).toEqual({ state: "renamed" });
    expect(await rename(runtime, studioId, null)).toEqual({ state: "renamed" });
    expect(namesOf(runtime, boxId)).toEqual({ name: "box", ownName: "box", called: undefined });
    expect(namesOf(runtime, studioId)).toEqual({
      name: "studio",
      ownName: "studio",
      called: undefined,
    });
  });

  it("#3873: a rename that is only for the name before it leaves one given since, of either kind", async () => {
    const { runtime, boxId, studioId } = await two();
    for (const [id, own] of [
      [boxId, "box"],
      [studioId, "studio"],
    ] as const) {
      await rename(runtime, id, "Den");
      expect(await runtime.rename(id, null, "Attic")).toEqual({ state: "changed" });
      expect(namesOf(runtime, id).name).toBe("Den");
      const replaced = vi.fn<(called: string | null) => void>();
      expect(await runtime.rename(id, null, "Den", replaced)).toEqual({ state: "renamed" });
      expect(replaced.mock.calls).toEqual([["Den"]]);
      expect(namesOf(runtime, id).name).toBe(own);
      // Asked again, it is done already.
      expect(await runtime.rename(id, null, "Den")).toEqual({ state: "renamed" });
    }
  });

  it("#4178: it stays through a relaunch, and a cleared one stays cleared", async () => {
    const { runtime, transport, files, boxId, studioId } = await two();
    await rename(runtime, boxId, "Attic");
    await rename(runtime, studioId, "Den");
    await runtime.close();
    const again = await app(await thisMac(), transport, files);
    expect(namesOf(again, boxId)).toEqual({ name: "Attic", ownName: "box", called: "Attic" });
    expect(namesOf(again, studioId)).toMatchObject({ name: "Den", called: "Den" });
    await connectedEach(again);
    expect(namesOf(again, studioId)).toEqual({ name: "Den", ownName: "studio", called: "Den" });
    await rename(again, boxId, null);
    await rename(again, studioId, null);
    await again.close();
    const last = await app(await thisMac(), transport, files);
    expect(entries(last).map((each) => each.name)).toEqual(["studio", "box"]);
  });

  it("#4178: a computer over SSH is still reached by its SSH name, by a reconnect, Connect again, a second Add and Remove", async () => {
    // The transport here answers for `box` and `mini` only: a call by another name throws.
    const { box, fakes, runtime, files, boxId } = await two();
    await rename(runtime, boxId, "Attic");
    const dialled = vi.spyOn(fakes.box.transport, "forward");
    await box.owner.call("device.revoke", { deviceId: (await box.devices())[0]!.id });
    await until(runtime.client.store, () => listed(runtime).box?.revoked);
    expect(await againOnBox(runtime, boxId)).toBe("done");
    expect(new Set(dialled.mock.calls.map(([name]) => name))).toEqual(new Set(["box"]));
    expect(namesOf(runtime, boxId)).toEqual({ name: "Attic", ownName: "box", called: "Attic" });

    await addMachine(runtime, "box");
    expect(entries(runtime).filter((each) => each.kind === "ssh")).toHaveLength(1);
    expect(listed(runtime).box).toMatchObject({ target: "box", name: "Attic" });
    await runtime.written();
    expect(await onDisk(files.machines)).toHaveProperty("box");

    expect(await press(runtime, { type: "machineRemove", homeId: boxId })).toMatchObject({
      state: "removed",
    });
    expect(fakes.box.calls).toContain("remove");
  });

  it("#4178: a computer by setup code keeps it when its session ends and a new code connects it again", async () => {
    const { runtime, studio, files, studioId } = await endedCode();
    expect(await rename(runtime, studioId, "Den")).toEqual({ state: "renamed" });
    expect(homeOf(runtime, studioId)).toMatchObject({ name: "Den", ended: true });
    expect(await paste(runtime, studioId, await studio.link())).toEqual({ kind: "connected" });
    expect(namesOf(runtime, studioId)).toEqual({ name: "Den", ownName: "studio", called: "Den" });
    await runtime.written();
    const kept = await sealedComputerStore(files.computers, fakeBox()).load();
    expect(kept?.others?.map((each) => each.called)).toEqual(["Den"]);
  });

  it("#4178: a name of the person's that a computer by setup code later takes as its own is dropped", async () => {
    const { runtime, studio, home, files, studioId } = await endedCode();
    expect(await rename(runtime, studioId, "Den")).toEqual({ state: "renamed" });
    // Its engine comes back on a computer called Den now.
    studio.owner.stop();
    await studio.engine.close();
    const den = await codeComputer("Den", null, home);
    expect(await paste(runtime, studioId, await den.link())).toEqual({ kind: "connected" });
    await until(runtime.client.store, () => homeOf(runtime, studioId)?.ownName === "Den");
    expect(namesOf(runtime, studioId)).toEqual({ name: "Den", ownName: "Den", called: undefined });
    await runtime.written();
    const kept = await sealedComputerStore(files.computers, fakeBox()).load();
    expect(kept?.others?.map(({ name, called }) => [name, called])).toEqual([["Den", undefined]]);
  });

  it("#4178: two computers may share one, each then told apart by its short code", async () => {
    const { runtime, boxId, studioId } = await two();
    await rename(runtime, boxId, "Den");
    expect(await rename(runtime, studioId, "Den")).toEqual({ state: "renamed" });
    const names = [boxId, studioId].map((id) => homeOf(runtime, id)!.name);
    for (const name of names) expect(name).toMatch(/^Den · \S+$/);
    expect(new Set(names).size).toBe(2);
    expect(homeOf(runtime, boxId)).toMatchObject({ called: "Den", ownName: "box" });
  });

  it("#4178: a write that fails changes nothing, and one no longer listed says so", async () => {
    const { runtime, files, boxId, studioId } = await two();
    // Neither sealed file's next copy can be written.
    await mkdir(files.machines + ".next");
    await mkdir(files.computers + ".next");
    expect(await rename(runtime, boxId, "Attic")).toEqual({ state: "save-failed" });
    expect(await rename(runtime, studioId, "Den")).toEqual({ state: "save-failed" });
    expect(namesOf(runtime, boxId)).toMatchObject({ name: "box", called: undefined });
    expect(namesOf(runtime, studioId)).toMatchObject({ name: "studio", called: undefined });
    expect(await rename(runtime, "home-gone", "Den")).toEqual({ state: "not-found" });
  });

  it("#4178: a Rename pressed while a removal of that computer writes doesn't bring it back", async () => {
    const { runtime, ssh, files, boxId } = await two();
    ssh.hold();
    const removing = press(runtime, { type: "machineForget", homeId: boxId });
    await ssh.saving;
    const renaming = rename(runtime, boxId, "Attic");
    ssh.release();
    expect(await removing).toEqual({ state: "removed" });
    expect(await renaming).toEqual({ state: "not-found" });
    await runtime.written();
    expect(homeOf(runtime, boxId)).toBeUndefined();
    expect(await onDisk(files.machines)).toEqual({});
  });
});

/**
 * The next forward to `fake`'s box holds what its engine answers after the handshake: `made` once
 * that engine has let this Mac in, `release` to let its answer through, `closed` once the forward is.
 * After `silence`, nothing this Mac sends reaches that engine; `sent` once it has tried to.
 */
function heldWelcome(fake: ReturnType<typeof boxTransport>) {
  const made = Promise.withResolvers<void>();
  const freed = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const sent = Promise.withResolvers<void>();
  let silent = false;
  const { forward } = fake.transport;
  fake.transport.forward = async (...call) => {
    fake.transport.forward = forward;
    const held = await forward(...call);
    if (held.state !== "forwarded" || held.socketPath === null) return held;
    const socketPath = join(tempDir("f-"), "e.sock");
    const server = createServer((local) => {
      const remote = dial(held.socketPath);
      const end = () => {
        local.destroy();
        remote.destroy();
      };
      for (const socket of [local, remote]) socket.on("error", end).on("close", end);
      local.on("data", (data) => {
        if (silent) sent.resolve();
        else remote.write(data);
      });
      let shaken = false;
      remote.on("data", (data) => {
        if (!shaken) {
          shaken = true;
          local.write(data);
          return;
        }
        made.resolve();
        void freed.promise.then(() => local.write(data));
      });
    });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    onTestFinished(() => void server.close());
    return {
      ...held,
      socketPath,
      close: async () => {
        server.close();
        await held.close();
        closed.resolve();
      },
    };
  };
  return {
    made: made.promise,
    release: () => freed.resolve(),
    closed: closed.promise,
    silence: () => (silent = true),
    sent: sent.promise,
  };
}

/** A wait of `ms`, which only the test ends: `pass` is its time going by. */
function heldWait(ms: number) {
  const waits: (() => void)[] = [];
  const real = globalThis.setTimeout;
  const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
    run: () => void,
    after?: number,
    ...args: unknown[]
  ) => {
    if (after !== ms) return real(run, after, ...(args as []));
    waits.push(run);
    return real(() => {}, 0);
  }) as typeof setTimeout);
  onTestFinished(() => spy.mockRestore());
  return { pass: () => waits.at(-1)!() };
}
/** The most a quit waits on what is let go of. */
const QUIT_WAIT = 2_501;

describe("#4269: Cancel after the other computer let this Mac in", () => {
  it("#4269: Cancel once the other computer has let this Mac in ends that session there, and the computer stays as it was", async () => {
    const { box, fakes, files, runtime, boxId } = await endedAway();
    const welcome = heldWelcome(fakes.box);
    const forwards = fakes.box.calls.filter((call) => call === "forward").length;
    await press(runtime, { type: "machineConnectAgain", homeId: boxId });
    await welcome.made;
    expect(await box.devices()).toHaveLength(1);
    await press(runtime, { type: "machineConnectAgain", homeId: boxId, cancel: true });
    // It is stopped at once: what is left to do there holds nothing here.
    expect((await ended(runtime, "box")).status).toBe("stopped");
    welcome.release();
    await welcome.closed;
    expect(await box.devices()).toEqual([]);
    expect(listed(runtime).box).toMatchObject({ revoked: true });
    expect(listed(runtime).box).not.toHaveProperty("failed");
    await runtime.written();
    expect((await onDisk(files.machines)).box).toEqual({ current: false, paired: false });
    // On the connection that made it: nothing was dialled again.
    expect(fakes.box.calls.filter((call) => call === "forward")).toHaveLength(forwards + 1);
    expect(await againOnBox(runtime, boxId)).toBe("done");
    expect(await box.devices()).toHaveLength(1);
  });

  it("#4269: a quit right after that Cancel waits until the session is ended there", async () => {
    const { box, fakes, runtime, boxId } = await endedAway();
    const welcome = heldWelcome(fakes.box);
    await press(runtime, { type: "machineConnectAgain", homeId: boxId });
    await welcome.made;
    await press(runtime, { type: "machineConnectAgain", homeId: boxId, cancel: true });
    const closing = runtime.close();
    welcome.release();
    await closing;
    expect(await box.devices()).toEqual([]);
  });

  it("#4269: Cancel while the list is being written comes too late: the session is kept, and never ended there", async () => {
    const { box, files, ssh, runtime, boxId } = await endedAway();
    ssh.hold();
    await press(runtime, { type: "machineConnectAgain", homeId: boxId });
    await ssh.saving;
    await press(runtime, { type: "machineConnectAgain", homeId: boxId, cancel: true });
    ssh.release();
    expect((await ended(runtime, "box")).status).toBe("done");
    await until(runtime.client.store, () => homeOf(runtime, boxId)?.connected);
    await runtime.written();
    expect((await onDisk(files.machines)).box).toEqual({ current: false, paired: true });
    expect(await box.devices()).toHaveLength(1);
  });

  it.each([
    ["to the code", false],
    ["to letting go of the session", true],
  ] as const)(
    "#4269: a quit while that computer's answer %s never comes closes the forward within the quit's one limit",
    async (_, letIn) => {
      const quit = heldWait(QUIT_WAIT);
      // Neither wait of its own would end within the test.
      const { fakes, runtime, boxId } = await endedAway({
        revokeWaitMs: 600_000,
        quitWaitMs: QUIT_WAIT,
      });
      const welcome = heldWelcome(fakes.box);
      await press(runtime, { type: "machineConnectAgain", homeId: boxId });
      await welcome.made;
      const closing = runtime.close();
      if (letIn) {
        welcome.silence();
        welcome.release();
        await welcome.sent;
      }
      quit.pass();
      await closing;
      await welcome.closed;
      const count = (call: string) => fakes.box.calls.filter((each) => each === call).length;
      expect(count("close")).toBe(count("forward"));
    },
  );
});

/** Sockets for the app, as it opens them, until `hold`: each one after waits (`waiting`) for `release`. */
function heldSockets() {
  const waiting = Promise.withResolvers<void>();
  const freed = Promise.withResolvers<void>();
  let holding = false;
  let drop = () => {};
  const open = (url: string): EngineSocket => {
    if (!holding) return new WebSocket(url) as unknown as EngineSocket;
    let real: WebSocket | null = null;
    const socket = {
      get readyState() {
        return real?.readyState ?? 0;
      },
      onopen: null as (() => void) | null,
      onmessage: null as ((event: { data: string }) => void) | null,
      onclose: null as (() => void) | null,
      onerror: null as (() => void) | null,
      send: (data: string) => real!.send(data),
      close: (code?: number) => real?.close(code),
    };
    void freed.promise.then(() => {
      real = new WebSocket(url);
      real.onopen = () => socket.onopen?.();
      real.onmessage = (event) => socket.onmessage?.({ data: String(event.data) });
      real.onclose = () => socket.onclose?.();
      real.onerror = () => socket.onerror?.();
    });
    drop = () => socket.onclose?.();
    waiting.resolve();
    return socket as unknown as EngineSocket;
  };
  return {
    open,
    hold: () => (holding = true),
    waiting: waiting.promise,
    release: () => {
      holding = false;
      freed.resolve();
    },
    /** The one that waits closes, as when nothing answers. */
    fail: () => drop(),
  };
}

/** The join's wait, which only these tests end. */
const JOIN_WAIT = 20_001;

describe("#4269: a setup code whose new connection takes longer than the join's wait", () => {
  /** `computer`'s code pasted on studio's page, its new connection held past the join's wait. */
  async function slowJoin(which: "studio" | "attic", giveUpMs?: number) {
    const wait = heldWait(JOIN_WAIT);
    const { transport } = await twoBoxes();
    const studio = await codeComputer("studio", "Cy");
    const files = keptFiles();
    const code = held(sealedComputerStore(files.computers, fakeBox()));
    const local = await thisMac();
    const sockets = heldSockets();
    const runtime = await app(local, transport, files, code.store, undefined, [], {
      joinWaitMs: JOIN_WAIT,
      open: sockets.open,
      ...(giveUpMs !== undefined && { giveUpMs }),
    });
    expect((await runtime.connect(await studio.link())).kind).toBe("connected");
    await until(runtime.client.store, () =>
      entries(runtime).some((each) => each.name === "studio" && each.connected),
    );
    const studioId = idOf(runtime, "studio");
    await runtime.use("this");
    await endSession(runtime, studio, studioId);
    await runtime.written();
    const computer = which === "studio" ? studio : await codeComputer("attic", "Eve");
    code.hold();
    const pasting = paste(runtime, studioId, await computer.link());
    await code.saving;
    sockets.hold();
    code.release();
    await sockets.waiting;
    wait.pass();
    return { runtime, sockets, studioId, answer: await pasting };
  }

  it("#4269: it says it is still connecting, never connected, and connects with nothing pressed", async () => {
    const { runtime, sockets, studioId, answer } = await slowJoin("studio");
    expect(answer).toEqual({ kind: "connecting", name: "studio" });
    expect(homeOf(runtime, studioId)).toMatchObject({ connected: false, connecting: true });
    expect(homeOf(runtime, studioId)).not.toHaveProperty("ended");
    sockets.release();
    await until(runtime.client.store, () => homeOf(runtime, studioId)?.connected);
    expect(homeOf(runtime, studioId)).not.toHaveProperty("connecting");
  });

  it("#4269: its entry says it is connecting until its tries are given up, then only that it isn't connected", async () => {
    // The first try that fails is the last.
    const { runtime, sockets, studioId } = await slowJoin("studio", 0);
    expect(homeOf(runtime, studioId)).toMatchObject({ connected: false, connecting: true });
    sockets.fail();
    await until(runtime.client.store, () => homeOf(runtime, studioId)?.connecting === undefined);
    expect(homeOf(runtime, studioId)).toMatchObject({ connected: false });
    expect(homeOf(runtime, studioId)).not.toHaveProperty("ended");
  });

  it("#4269: a code for another computer says that one is still connecting", async () => {
    const { runtime, sockets, answer } = await slowJoin("attic");
    expect(answer).toMatchObject({ kind: "another", was: "new", connecting: true });
    sockets.release();
    await until(runtime.client.store, () =>
      entries(runtime).some((each) => each.name === "attic" && each.connected),
    );
  });
});

describe("#4269: another engine answers where a computer was", () => {
  it("#4269: over SSH its entry says so, also after a relaunch, until it is connected again", async () => {
    const { fakes, transport } = await twoBoxes();
    const files = keptFiles();
    const runtime = await app(await thisMac(), transport, files);
    await addMachine(runtime, "box");
    const id = idOf(runtime, "box");
    await until(runtime.client.store, () => homeOf(runtime, id)?.connected);
    // Clawtrate was installed afresh there.
    const [first, second] = [fakes.box, await engineBox()];
    fakes.box = boxTransport(second);
    await first.drop();
    await until(runtime.client.store, () => homeOf(runtime, id)?.ended);
    expect(homeOf(runtime, id)).toMatchObject({ replaced: true });
    await runtime.close();

    const again = await app(await thisMac(), transport, files);
    expect(homeOf(again, id)).toMatchObject({ ended: true, replaced: true });
    expect(await againOnBox(again, id)).toBe("done");
    await until(again.client.store, () => homeOf(again, id)?.connected);
    expect(homeOf(again, id)).not.toHaveProperty("replaced");
    // That engine then ends the session itself: nothing else answers there.
    await second.owner.call("device.revoke", { deviceId: (await second.devices())[0]!.id });
    await until(again.client.store, () => homeOf(again, id)?.ended);
    expect(homeOf(again, id)).not.toHaveProperty("replaced");
  });

  it("#4269: a computer by setup code that only refused this Mac never says so", async () => {
    const { runtime, studioId } = await endedCode();
    expect(homeOf(runtime, studioId)).toMatchObject({ ended: true });
    expect(homeOf(runtime, studioId)).not.toHaveProperty("replaced");
  });
});

describe("#4509: a computer's own name, shown without .local", () => {
  /** `mini.local` over SSH, and the computer by setup code `host`, in use. */
  async function named(host: string) {
    const { fakes } = await twoBoxes();
    const transport = routed({ "mini.local": fakes.mini });
    const code = await codeComputer(host, "Cy");
    const files = keptFiles();
    const runtime = await app(await thisMac(), transport, files);
    await addMachine(runtime, "mini.local");
    expect((await runtime.connect(await code.link())).kind).toBe("connected");
    const its = (kind: string) =>
      runtime.client.state.botHomes!.find((home) => home.kind === kind)!;
    await until(runtime.client.store, () => its("code").ownName === host);
    await runtime.written();
    return { runtime, files, transport, its };
  }
  const rename = (runtime: App, homeId: string, name: string | null) =>
    pressCode(runtime, { type: "otherComputerRename", homeId, name });

  it("#4509: every place that names a computer says studio, and what is kept and reached stays studio.local", async () => {
    const { runtime, files, transport, its } = await named("studio.local");
    expect(its("ssh")).toMatchObject({ name: "mini", ownName: "mini.local", ownShown: "mini" });
    expect(its("code")).toMatchObject({
      name: "studio",
      ownName: "studio.local",
      ownShown: "studio",
    });
    expect(runtime.client.state.connection).toMatchObject({
      computer: "studio",
      gatewayName: "studio.local",
      otherComputer: { name: "studio" },
    });
    await switchTo(runtime, "mini", "Bea");
    // What each computer's own client writes from it, as "Runs on" in an action's details.
    const own = await connectedEach(runtime);
    expect(own.studio!.state.connection.computer).toBe("studio");
    expect(own.mini!.state.connection.computer).not.toMatch(/\.local$/);
    const { connection } = runtime.client.state;
    expect(connection).toMatchObject({
      computer: "mini",
      otherComputer: { name: "mini", host: "mini.local" },
      machine: { kept: { name: "mini" }, list: [{ name: "mini", target: "mini.local" }] },
    });
    await runtime.written();
    const kept = await sealedComputerStore(files.computers, fakeBox()).load();
    expect(kept).toMatchObject({ name: "studio.local" });
    expect(await onDisk(files.machines)).toHaveProperty(["mini.local"]);

    // The same computers after a restart.
    await runtime.close();
    const again = await app(await thisMac(), transport, files);
    await connectedEach(again);
    expect(
      entries(again)
        .map((each) => each.name)
        .sort(),
    ).toEqual(["mini", "studio"]);
  });

  it("#4509: two computers that would share a name both keep the full one, one a person named included", async () => {
    const { runtime, its } = await named("mini");
    expect([its("ssh").name, its("code").name]).toEqual(["mini.local", "mini"]);
    expect(runtime.client.state.connection.machine?.list).toMatchObject([{ name: "mini.local" }]);
    expect(await rename(runtime, its("code").id, "Den")).toEqual({ state: "renamed" });
    expect([its("ssh").name, its("code").name]).toEqual(["mini", "Den"]);
    expect(await rename(runtime, its("code").id, "Mini")).toEqual({ state: "renamed" });
    expect([its("ssh").name, its("code").name]).toEqual(["mini.local", "Mini"]);
    // Its own name beside the one given it: what the others are called decides, not that one.
    expect([its("ssh").ownShown, its("code").ownShown]).toEqual(["mini.local", "mini"]);
    expect(await rename(runtime, its("ssh").id, "Mini")).toEqual({ state: "renamed" });
    expect(await rename(runtime, its("code").id, "Den")).toEqual({ state: "renamed" });
    expect(its("ssh")).toMatchObject({ name: "Mini", ownShown: "mini" });
  });

  it("#4509: two computers over SSH that would share a name both keep the full one", async () => {
    const { fakes } = await twoBoxes();
    const transport = routed({ "mini.local": fakes.mini, mini: fakes.box });
    const runtime = await app(await thisMac(), transport, keptFiles());
    await addMachine(runtime, "mini.local");
    expect(entries(runtime)).toMatchObject([{ name: "mini" }]);
    await addMachine(runtime, "mini");
    expect(
      entries(runtime)
        .map((each) => each.name)
        .sort(),
    ).toEqual(["mini", "mini.local"]);
  });

  it("#4509: the answer to a code for another computer names it without .local", async () => {
    const { runtime, its } = await named("studio.local");
    const attic = await codeComputer("attic.local", "Eve");
    expect(await paste(runtime, its("code").id, await attic.link())).toMatchObject({
      kind: "another",
      name: "attic",
    });
  });

  it("#4509: a name a person gave that ends in .local is shown as they wrote it, its own in full too", async () => {
    const { runtime, its } = await named("studio.local");
    for (const [kind, name] of [
      ["code", "studio.local"],
      ["ssh", "attic.local"],
    ] as const) {
      expect(await rename(runtime, its(kind).id, name)).toEqual({ state: "renamed" });
      expect(its(kind)).toMatchObject({ name, called: name });
    }
    expect(runtime.client.state.connection).toMatchObject({
      computer: "studio.local",
      otherComputer: { name: "studio.local" },
    });
    expect(await rename(runtime, its("code").id, null)).toEqual({ state: "renamed" });
    expect(its("code")).not.toHaveProperty("called");
    expect(its("code").name).toBe("studio");
  });

  it("#4509: a computer that runs the bots is shown so too, and in full beside its namesake", async () => {
    const { runtime, its } = await named("studio.local");
    const work = (names: string[]) =>
      runtime
        .homeClients()
        .get(its("code").id)!
        .store.update((state) => ({
          ...state,
          workMachines: names.map((name) => ({ id: name, name, connected: true, lastSeenAt: 1 })),
        }));
    const shown = () => runtime.client.state.workMachines?.map((each) => each.name);
    work(["attic.local", "spare"]);
    expect(shown()).toEqual(["attic", "spare"]);
    expect(its("code").name).toBe("studio");
    // One listed here that runs the bots too has one name in both, and in its Name row.
    work(["mini.local"]);
    expect([shown(), its("ssh")]).toMatchObject([["mini"], { name: "mini", ownShown: "mini" }]);
    work(["attic.local", "spare"]);
    const before = runtime.client.state.workMachines;
    work(["attic.local", "spare"]);
    expect(runtime.client.state.workMachines).toBe(before);
    work(["attic.local", "attic", "studio"]);
    expect(shown()).toEqual(["attic.local", "attic", "studio"]);
    expect(its("code").name).toBe("studio.local");
    expect(runtime.client.state.connection.computer).toBe("studio.local");
  });
});

describe("#4568: two computers of the same name, where their own clients write it", () => {
  const clientOf = (runtime: App, { engineId }: { engineId: string }) =>
    [...runtime.homeClients().values()].find(
      (each) => each.state.connection.gatewayId === engineId,
    )!;

  it("#4568: Runs on and a subscription's line say studio.local beside studio, and studio once it is alone", async () => {
    // Found and signed in there, so the line places it on the computer.
    const ready = () => {
      const found = agents();
      const look = async () => ({ found: true, signedIn: true, models: [] });
      Object.assign(found.get("codex")!, { look });
      return found;
    };
    const { transport } = await twoBoxes();
    const first = await codeComputer("studio.local", "Cy", undefined, ready());
    const second = await codeComputer("studio", "Eve", undefined, ready());
    const runtime = await app(await thisMac(), transport, keptFiles());
    /** Adds it, opens its bot's task, and gives what "Runs on" and its subscription's line say. */
    const added = async (computer: typeof first) => {
      expect((await runtime.connect(await computer.link())).kind).toBe("connected");
      const client = clientOf(runtime, computer.engine);
      const key = await until(
        client.store,
        (state) => Object.values(state.tasksByBot).flat()[0]?.key,
      );
      client.follow(key);
      const says = () => {
        const { transcripts, accounts } = client.state;
        const line = accounts.accounts.find((each) => each.provider === "codex")?.detail;
        return [transcripts[key]?.runsOn, line];
      };
      await until(client.store, () => says()[0] && says()[1]?.includes(" on "));
      return says;
    };
    const one = await added(first);
    expect(one()).toEqual(["studio", "Through Codex on studio."]);
    const two = await added(second);
    expect(one()).toEqual(["studio.local", "Through Codex on studio.local."]);
    expect(two()).toEqual(["studio", "Through Codex on studio."]);
    await runtime.forget(idOf(runtime, "studio"));
    expect(one()).toEqual(["studio", "Through Codex on studio."]);
  });

  it("#4568: computers just added over SSH are compared by the names their engines say", async () => {
    const there = (host: string) =>
      engineBox({ computer: { host, os: "Ubuntu 24.04", arch: "x64" } });
    const attic = await there("attic.local");
    const loft = await there("attic");
    const transport = routed({ one: boxTransport(attic), two: boxTransport(loft) });
    const runtime = await app(await thisMac(), transport, keptFiles());
    const says = ({ engine }: typeof attic) => clientOf(runtime, engine).state.connection.computer;
    await addMachine(runtime, "one");
    expect(says(attic)).toBe("attic");
    await addMachine(runtime, "two");
    expect([says(attic), says(loft)]).toEqual(["attic.local", "attic"]);
  });
});
