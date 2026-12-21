// Several computers at once: machines reached over SSH, each over a made-up transport in front of
// a real engine in this process, and computers paired by setup code, each a real engine here. Each
// is its own entry: adding one never replaces another, and what one does leaves the others alone.
import type { ClawtrateState } from "@clawtrate/core";
import type { SecretBox } from "@clawtrate/core/node";
import { startEngine } from "@clawtrate/engine";
import {
  createEngineClient,
  engineLink,
  type EngineSocket,
  type PairedDevice,
} from "@clawtrate/engine-client";
import type { Transport } from "@clawtrate/machines";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { WebSocket } from "ws";
import { tempDir } from "../../../../test/temp-dir.ts";
import { sealedMachineStore, withMachines, type KeptMachines } from "../../src/host/machines.ts";
import {
  sealedComputerStore,
  withOtherComputer,
  type ComputerStore,
} from "../../src/host/other-computer.ts";
import { startHostRuntime } from "../../src/host/runtime.ts";
import { pairingId } from "../../src/host/saved-view.ts";
import { answerMachineCommand } from "../../src/main/machine-commands.ts";
import { answerOtherComputerCommand } from "../../src/main/other-computer-commands.ts";
import {
  agents,
  boxTransport,
  engineBox,
  PKG,
  seedBox,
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

/** A computer paired by setup code: its engine, named `host`, with one bot, and a code for it. */
async function codeComputer(host: string, bot: string, home = join(tempDir("code-"), "home")) {
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: agents(),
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
  await seedBox(owner, bot);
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
) {
  const computers = await withOtherComputer({
    local,
    store: codeStore,
    open: (url) => new WebSocket(url) as unknown as EngineSocket,
    deviceName: "Studio Mac",
    revokeWaitMs: 2_000,
  });
  const runtime = await withMachines({
    computers,
    transport,
    store: sealedMachineStore(files.machines, fakeBox()),
    pkg: PKG,
    deviceName: "Studio Mac",
    revokeWaitMs: 2_000,
    retryFirstMs: 50,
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

  it("removes one machine and forgets one computer by code, leaving the others connected", async () => {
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
    const machines = await sealedMachineStore(files.machines, fakeBox()).load();
    expect(machines).toMatchObject({ name: "mini" });
    expect(machines?.others).toBeUndefined();
  });

  it("a session one engine revoked ends that entry alone", async () => {
    const { box, mini, fakes, studio, runtime } = await four();
    await connectedEach(runtime);
    await switchTo(runtime, "mini", "Bea");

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

    const [onStudio] = await studio.devices();
    await studio.owner.call("device.revoke", { deviceId: onStudio!.id });
    await until(runtime.client.store, () =>
      entries(runtime).every((each) => each.name !== "studio"),
    );
    const clients = runtime.homeClients();
    expect(clients.get(idOf(runtime, "mini"))?.state.connection.status).toBe("connected");
    expect(clients.get(idOf(runtime, "office"))?.state.connection.status).toBe("connected");
    expect(clients.has(idOf(runtime, "box"))).toBe(false);
    expect((await mini.devices()).length).toBe(1);
  });

  it("renames one entry of each kind, and keeps the names for the next start", async () => {
    const { local, fakes, files, runtime } = await four();
    const others = Object.fromEntries(entries(runtime).map((each) => [each.id, each.name]));
    const mini = idOf(runtime, "mini");
    const studio = idOf(runtime, "studio");

    expect(await runtime.rename(mini, "Mac mini")).toBe(true);
    expect(await runtime.rename(studio, "Studio Mac Pro")).toBe(true);
    // A name the engine wouldn't take is refused, and nothing changes.
    expect(await runtime.rename(mini, "   ")).toBe(false);
    expect(await runtime.rename("nobody", "Elsewhere")).toBe(false);

    const renamed = Object.fromEntries(entries(runtime).map((each) => [each.id, each.name]));
    expect(renamed).toEqual({ ...others, [mini]: "Mac mini", [studio]: "Studio Mac Pro" });
    // The machine is still reached by the name it was added by.
    expect(
      runtime.client.state.connection.machine?.list?.find((each) => each.id === mini),
    ).toMatchObject({ name: "Mac mini", target: "mini" });

    await runtime.close();
    await local.stop();
    const again = await app(await thisMac(), routed(fakes), files);
    const names = Object.fromEntries(entries(again).map((each) => [each.id, each.name]));
    expect(names).toEqual(renamed);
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
    // Switching, renaming and connecting again each write every machine back.
    await switchTo(again, "box", "Ada");
    await switchTo(again, "mini", "Bea");
    await again.rename(idOf(again, "box"), "Workshop");
    again.connectAgain(idOf(again, "Workshop"));
    await until(again.client.store, (state) => {
      const run = state.connection.machine?.run;
      return run?.status === "done" && run.name === "box";
    });
    const kept = (await sealedMachineStore(files.machines, fakeBox()).load()) as KeptMachines;
    expect([kept, ...(kept.others ?? [])].map((each) => [each.name, each.label])).toEqual([
      ["box", "Workshop"],
      ["mini", undefined],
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
    // Both machines over SSH given the same name too.
    const ssh = entries(runtime).filter((each) => each.kind === "ssh");
    for (const [i, each] of ssh.entries())
      expect(await runtime.rename(each.id, "Garage"), `rename ${i}`).toBe(true);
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

    it("removes Clawtrate from a machine over SSH", async () => {
      const { box, mini, fakes, runtime } = await four();
      await connectedEach(runtime);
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
      const first = await press(runtime, { type: "machineRemove", homeId: idOf(runtime, "box") });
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
      const onBox = from(fakes.box);
      expect(
        await press(runtime, { type: "machineForget", homeId: idOf(runtime, "box") }),
      ).toBeUndefined();
      expect(onBox()).not.toContain("remove");
      expect(onBox()).not.toContain("uninstall");
      expect(entries(runtime).map((each) => each.name)).not.toContain("box");
      expect(botNames(box.owner.state)).toEqual(["Ada"]);
      expect(await box.devices()).toHaveLength(1);
    });

    it("removes a computer by setup code from this Mac", async () => {
      const { studio, runtime } = await four();
      await connectedEach(runtime);
      await pressCode(runtime, { type: "otherComputerForget", homeId: idOf(runtime, "studio") });
      // It let this device go there, and nothing else.
      expect(await studio.devices()).toEqual([]);
      expect(entries(runtime).map((each) => each.name)).not.toContain("studio");
      expect(botNames(studio.owner.state)).toEqual(["Cy"]);
    });
  });
});

describe("#3973: one rule per class, on the buttons' paths", () => {
  it("rule 1: a setup code waits while an SSH setup runs, and nothing is made", async () => {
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

  it("rule 3: a setup code's add keeps its own entry, whatever is chosen while it is saved", async () => {
    const local = await thisMac();
    const { transport } = await twoBoxes();
    const studio = await codeComputer("studio", "Cy");
    const files = keptFiles();
    const disk = sealedComputerStore(files.computers, fakeBox());
    const { promise: writing, resolve: saving } = Promise.withResolvers<void>();
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    let hold = true;
    const codeStore: ComputerStore = {
      load: () => disk.load(),
      async save(kept) {
        if (hold && kept?.current) {
          hold = false;
          saving();
          await held;
        }
        return disk.save(kept);
      },
    };
    const runtime = await app(local, transport, files, codeStore);
    await addMachine(runtime, "box");
    const here = runtime.client.state.botHomes!.find((home) => home.kind === "here")!.id;

    const adding = pressCode(runtime, { type: "otherComputerConnect", text: await studio.link() });
    await writing;
    // The person goes back to this Mac while the new entry is being saved.
    expect(runtime.useBotHome(here)).toBe(true);
    release();
    const answer = await adding;
    const [device] = await studio.devices();
    const id = pairingId({ kind: "computer", device: device!.id });
    expect(answer).toEqual({ kind: "connected" });
    // Its own entry, by its id, is the one kept: never whichever home is current now.
    expect(entries(runtime).find((each) => each.id === id)).toMatchObject({ kind: "code" });
    const kept = await sealedComputerStore(files.computers, fakeBox()).load();
    expect(pairingId({ kind: "computer", device: kept!.device.id })).toBe(id);
  });

  it("rule 4: a drop and a Tailscale check in the background stay with their own entry", async () => {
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
    await fakes.mini.drop();
    await until(runtime.client.store, () => runtime.checkLink() === link);
    expect(runtime.homeClients().get(boxId)).toBe(boxClient);
    expect(runtime.client.state.botHomeId).toBe(boxId);

    // The machine in use, box, has its session ended meanwhile.
    await box.owner.call("device.revoke", { deviceId: (await box.devices())[0]!.id });
    const list = await until(runtime.client.store, (state) => {
      const machines = state.connection.machine?.list;
      return machines?.find((each) => each.id === boxId)?.revoked && machines;
    });
    // Each entry says its own: box ended, with no check; mini's check, with no end.
    expect(list.find((each) => each.id === boxId)).toMatchObject({ revoked: true });
    expect(list.find((each) => each.id === boxId)?.check).toBeUndefined();
    expect(list.find((each) => each.id === miniId)).toMatchObject({
      revoked: false,
      check: { state: "waiting", name: "mini" },
    });
    const opened: string[] = [];
    await answerMachineCommand(
      { type: "machineVerify" },
      runtime,
      () => true,
      async (href) => {
        opened.push(href);
      },
    );
    expect(opened).toEqual([link]);
    expire("expired");
    expect(await mini.devices()).toHaveLength(1);
  });

  it("rule 5: a machine over SSH whose session ended connects again by its id, without a switch", async () => {
    const local = await thisMac();
    const { box, fakes, transport } = await twoBoxes();
    const runtime = await app(local, transport, keptFiles());
    await addMachine(runtime, "box");
    await addMachine(runtime, "mini");
    const id = idOf(runtime, "box");
    const inUse = runtime.client.state.botHomeId;
    await box.owner.call("device.revoke", { deviceId: (await box.devices())[0]!.id });
    await until(runtime.client.store, (state) =>
      state.connection.machine?.list?.some((each) => each.id === id && each.revoked),
    );
    // A Retry would make no SSH call for it: only Connect again recovers it.
    const before = fakes.box.calls.length;
    await pressCode(runtime, { type: "retryBotHome", homeId: id });
    expect(fakes.box.calls).toHaveLength(before);

    await press(runtime, { type: "machineConnectAgain", homeId: id });
    expect((await ended(runtime, "box")).status).toBe("done");
    expect(fakes.box.calls.filter((call) => call === "pair")).toHaveLength(2);
    expect(runtime.client.state.botHomeId).toBe(inUse);
    expect(
      runtime.client.state.connection.machine?.list?.find((each) => each.id === id),
    ).toMatchObject({ revoked: false, current: false });
    await until(runtime.client.store, () => entries(runtime).every((each) => each.connected));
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

  it("rule 6: a Remove after Only remove it from here says the entry is gone, and removes nothing", async () => {
    const local = await thisMac();
    const { box, fakes, transport } = await twoBoxes();
    const runtime = await app(local, transport, keptFiles());
    await addMachine(runtime, "box");
    await addMachine(runtime, "mini");
    const id = idOf(runtime, "box");
    const here = runtime.client.state.botHomes!.find((home) => home.kind === "here")!.id;

    await press(runtime, { type: "machineForget", homeId: id });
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
    expect(await again.rename(ids.box, "Workshop")).toBe(true);
    const written = JSON.parse(
      await sealed.decrypt(await readFile(files.machines)),
    ) as KeptMachines;
    expect(written).toMatchObject({ id: ids.box, label: "Workshop" });
    expect(written.others).toEqual([damaged]);
  });

  it("a fresh code for the same computer keeps the name it was given here", async () => {
    const local = await thisMac();
    const { transport } = await twoBoxes();
    const studio = await codeComputer("studio", "Cy");
    const runtime = await app(local, transport, keptFiles());
    await pressCode(runtime, { type: "otherComputerConnect", text: await studio.link() });
    await until(runtime.client.store, () =>
      entries(runtime).some((each) => each.name === "studio"),
    );
    expect(await runtime.rename(idOf(runtime, "studio"), "Studio Mac Pro")).toBe(true);

    await pressCode(runtime, { type: "otherComputerConnect", text: await studio.link() });
    await until(runtime.client.store, () =>
      entries(runtime).some((each) => each.kind === "code" && each.connected),
    );
    expect(entries(runtime).map((each) => [each.kind, each.name])).toEqual([
      ["code", "Studio Mac Pro"],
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
    const kept = (await sealedComputerStore(files.computers, fakeBox()).load())!;
    await first.close();

    // Its engine never answers: no event comes before the saved view is read.
    const computers = await withOtherComputer({
      local,
      store: { load: async () => kept, save: async () => {} },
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
