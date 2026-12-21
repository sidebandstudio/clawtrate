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
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { WebSocket } from "ws";
import { tempDir } from "../../../../test/temp-dir.ts";
import {
  KEPT_REQUESTS,
  sealedMachineStore,
  withMachines,
  type KeptMachines,
} from "../../src/host/machines.ts";
import { sealedComputerStore, withOtherComputer } from "../../src/host/other-computer.ts";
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
) {
  const computers = await withOtherComputer({
    local,
    store: sealedComputerStore(files.computers, fakeBox()),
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

/** The id of the entry named `name`. */
const idOf = (runtime: App, name: string) => {
  const entry = runtime.computerCalls.list().find((each) => each.name === name);
  if (entry === undefined) throw new Error(`no computer is named ${name}`);
  return entry.id;
};

/** Each entry's client, by the entry's name, once it is connected to its own engine. */
const connectedEach = (runtime: App) =>
  until(runtime.client.store, () => {
    const clients = runtime.homeClients();
    const entries = runtime.computerCalls.list();
    const each = entries.map((entry) => clients.get(entry.id));
    return (
      each.every((client) => client?.state.connection.status === "connected") &&
      Object.fromEntries(entries.map((entry, i) => [entry.name, each[i]!]))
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
    NAMES.every((name) => runtime.computerCalls.list().some((each) => each.name === name)),
  );
  return { local, box, mini, fakes, studio, office, files, runtime };
}

describe("several computers", () => {
  it("keeps two machines over SSH and two computers by setup code, each reachable on its own", async () => {
    const { box, mini, studio, office, files, runtime } = await four();

    // Adding one never replaced another: all four are kept, each its own entry with its own id.
    const entries = runtime.computerCalls.list();
    expect(entries.map((each) => [each.name, each.kind]).sort()).toEqual([
      ["box", "ssh"],
      ["mini", "ssh"],
      ["office", "code"],
      ["studio", "code"],
    ]);
    expect(new Set(entries.map((each) => each.id)).size).toBe(4);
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
    expect(NAMES.every((name) => entries.some((each) => each.name === name))).toBe(true);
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
      runtime.computerCalls
        .list()
        .map((each) => each.name)
        .sort(),
    ).toEqual(["mini", "office", "studio"]);
    // The machine in use stayed in use, with its bots.
    expect(runtime.client.state.botHomeId).toBe(idOf(runtime, "mini"));
    expect(botNames(runtime.client.state)).toEqual(["Bea"]);

    await runtime.forget(idOf(runtime, "studio"));
    expect(await studio.devices()).toEqual([]);
    expect(
      runtime.computerCalls
        .list()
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
      runtime.computerCalls.list().every((each) => each.name !== "studio"),
    );
    const clients = runtime.homeClients();
    expect(clients.get(idOf(runtime, "mini"))?.state.connection.status).toBe("connected");
    expect(clients.get(idOf(runtime, "office"))?.state.connection.status).toBe("connected");
    expect(clients.has(idOf(runtime, "box"))).toBe(false);
    expect((await mini.devices()).length).toBe(1);
  });

  it("renames one entry of each kind, and keeps the names for the next start", async () => {
    const { local, fakes, files, runtime } = await four();
    const others = Object.fromEntries(
      runtime.computerCalls.list().map((each) => [each.id, each.name]),
    );
    const mini = idOf(runtime, "mini");
    const studio = idOf(runtime, "studio");

    expect(await runtime.rename(mini, "Mac mini")).toBe(true);
    expect(await runtime.rename(studio, "Studio Mac Pro")).toBe(true);
    // A name the engine wouldn't take is refused, and nothing changes.
    expect(await runtime.rename(mini, "   ")).toBe(false);
    expect(await runtime.rename("nobody", "Elsewhere")).toBe(false);

    const renamed = Object.fromEntries(
      runtime.computerCalls.list().map((each) => [each.id, each.name]),
    );
    expect(renamed).toEqual({ ...others, [mini]: "Mac mini", [studio]: "Studio Mac Pro" });
    // The machine is still reached by the name it was added by.
    expect(
      runtime.client.state.connection.machine?.list?.find((each) => each.id === mini),
    ).toMatchObject({ name: "Mac mini", target: "mini" });

    await runtime.close();
    await local.stop();
    const again = await app(await thisMac(), routed(fakes), files);
    const names = Object.fromEntries(
      again.computerCalls.list().map((each) => [each.id, each.name]),
    );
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
    expect(runtime.computerCalls.list().map((each) => [each.name, each.kind])).toEqual([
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
    const ids = runtime.computerCalls
      .list()
      .map((each) => each.id)
      .sort();
    await runtime.close();
    await local.stop();

    // Started again: all four, with the same ids.
    const here = await thisMac();
    const again = await app(here, routed(fakes), files);
    expect(
      again.computerCalls
        .list()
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
      () =>
        runtime.computerCalls.list().filter((each) => each.name.startsWith("studio · ")).length ===
        2,
    );
    // Both machines over SSH given the same name too.
    const ssh = runtime.computerCalls.list().filter((each) => each.kind === "ssh");
    for (const [i, each] of ssh.entries())
      expect(
        await runtime.computerCalls.rename({ requestId: `name-${i}`, id: each.id, name: "Garage" }),
      ).toMatchObject({ kind: "done" });
    const before = runtime.computerCalls.list();
    expect(before).toHaveLength(4);
    expect(new Set(before.map((each) => each.id)).size).toBe(4);
    // Shown apart by their ids, as the sidebar says them.
    expect(new Set(before.map((each) => each.name)).size).toBe(4);
    await runtime.close();
    await local.stop();

    const again = await app(await thisMac(), routed(fakes), files);
    const after = again.computerCalls.list();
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
    await switchTo(runtime, "mini", "Bea");
    const before = runtime.computerCalls.list();
    const inUse = runtime.client.state.botHomeId;

    const failed = await runtime.computerCalls.add({ requestId: "attic", ssh: "attic" });
    expect(failed).toMatchObject({ kind: "failed", why: "stopped" });
    // A code nobody made fails too.
    const refused = await runtime.computerCalls.add({
      requestId: "bad-code",
      code: engineLink(`127.0.0.1:${box.engine.port}`, "NOCODEABCDEFGHJKMNPQ"),
    });
    expect(refused.kind).toBe("failed");

    expect(runtime.computerCalls.list()).toEqual(before);
    expect(runtime.client.state.botHomeId).toBe(inUse);
    expect(botNames(runtime.client.state)).toEqual(["Bea"]);
    expect(runtime.client.state.connection.machine?.list?.map((each) => each.target)).toEqual([
      "box",
      "mini",
    ]);
    await connectedEach(runtime);
    expect((await mini.devices()).length).toBe(1);
  });

  it("an add tried again under the same request id gives one entry, even after its reply was lost", async () => {
    const local = await thisMac();
    const { fakes, transport } = await twoBoxes();
    const studio = await codeComputer("studio", "Cy");
    const runtime = await app(local, transport, keptFiles());

    // The first reply never reached the caller; it asks again, during the run and after it.
    const first = runtime.computerCalls.add({ requestId: "add-box", ssh: "box" });
    const during = runtime.computerCalls.add({ requestId: "add-box", ssh: "box" });
    const outcome = await first;
    expect(outcome).toMatchObject({ kind: "done", computer: { name: "box", kind: "ssh" } });
    expect(await during).toEqual(outcome);
    expect(await runtime.computerCalls.add({ requestId: "add-box", ssh: "box" })).toEqual(outcome);
    expect(fakes.box.calls.filter((call) => call === "pair")).toHaveLength(1);

    const code = await studio.link();
    const byCode = await runtime.computerCalls.add({ requestId: "add-studio", code });
    expect(byCode).toMatchObject({ kind: "done", computer: { kind: "code" } });
    expect(await runtime.computerCalls.add({ requestId: "add-studio", code })).toEqual(byCode);
    expect(await studio.devices()).toHaveLength(1);
    expect(
      runtime.computerCalls
        .list()
        .map((each) => each.kind)
        .sort(),
    ).toEqual(["code", "ssh"]);
  });

  it("never removes this computer, and Only remove it from leaves Clawtrate and its bots there", async () => {
    const { box, fakes, studio, runtime } = await four();
    await connectedEach(runtime);
    const here = runtime.client.state.botHomes!.find((home) => home.kind === "here")!.id;
    expect(await runtime.computerCalls.remove({ requestId: "here", id: here })).toEqual({
      kind: "failed",
      why: "not-found",
    });
    expect(runtime.computerCalls.list()).toHaveLength(4);

    const id = idOf(runtime, "box");
    const removed = await runtime.computerCalls.remove({
      requestId: "forget-box",
      id,
      only: "here",
    });
    expect(removed).toMatchObject({ kind: "removed", computer: { id, name: "box" } });
    expect(
      await runtime.computerCalls.remove({ requestId: "forget-box", id, only: "here" }),
    ).toEqual(removed);
    // Clawtrate and its bots stay on box: nothing was removed there.
    expect(fakes.box.calls).not.toContain("remove");
    expect(fakes.box.calls).not.toContain("uninstall");
    expect(botNames(box.owner.state)).toEqual(["Ada"]);
    expect(
      runtime.computerCalls
        .list()
        .map((each) => each.name)
        .sort(),
    ).toEqual(["mini", "office", "studio"]);
    const forgotten = await runtime.computerCalls.remove({
      requestId: "forget-studio",
      id: idOf(runtime, "studio"),
    });
    expect(forgotten.kind).toBe("removed");
    expect(botNames(studio.owner.state)).toEqual(["Cy"]);
    await connectedEach(runtime);
  });

  it("keeps the latest 64 requests' outcomes, the oldest dropped first", async () => {
    const { runtime } = await four();
    const mini = idOf(runtime, "mini");
    const first = await runtime.computerCalls.rename({ requestId: "r0", id: mini, name: "One" });
    expect(first).toMatchObject({ kind: "done", computer: { name: "One" } });
    // Room for KEPT_REQUESTS in all: r0 and 63 more, and r0 is still answered as it was.
    expect(KEPT_REQUESTS).toBe(64);
    for (let i = 1; i < KEPT_REQUESTS; i++)
      await runtime.computerCalls.check({ requestId: `filler-${i}`, id: "nobody" });
    expect(await runtime.computerCalls.rename({ requestId: "r0", id: mini, name: "Two" })).toEqual(
      first,
    );
    expect(idOf(runtime, "One")).toBe(mini);
    // One more drops the oldest, r0: asked again, it is a request of its own.
    await runtime.computerCalls.check({ requestId: `filler-${KEPT_REQUESTS}`, id: "nobody" });
    expect(
      await runtime.computerCalls.rename({ requestId: "r0", id: mini, name: "Two" }),
    ).toMatchObject({ kind: "done", computer: { name: "Two" } });
  });

  describe("remove: the button and the seam are one action", () => {
    /** What `fake` ran from now on. */
    const from = (fake: { calls: string[] }) => {
      const at = fake.calls.length;
      return () => fake.calls.slice(at);
    };
    const press = (runtime: App, command: Parameters<typeof answerMachineCommand>[0]) =>
      answerMachineCommand(
        command,
        runtime,
        () => true,
        async () => {},
      );

    it("removes Clawtrate from a machine over SSH, its bots staying there", async () => {
      const { box, mini, fakes, runtime } = await four();
      await connectedEach(runtime);
      const [onBox, onMini] = [from(fakes.box), from(fakes.mini)];
      const button = await press(runtime, { type: "machineRemove", homeId: idOf(runtime, "box") });
      const id = idOf(runtime, "mini");
      const seam = await runtime.computerCalls.remove({ requestId: "remove-mini", id });
      expect(button).toMatchObject({ state: "removed" });
      expect(seam).toEqual({
        kind: "removed",
        computer: expect.objectContaining({ id }),
        result: button,
      });
      expect(onMini()).toEqual(onBox());
      expect(onBox()).toContain("remove");
      expect(runtime.computerCalls.list().map((each) => each.kind)).toEqual(["code", "code"]);
      expect(botNames(box.owner.state)).toEqual(["Ada"]);
      expect(botNames(mini.owner.state)).toEqual(["Bea"]);
    });

    it("keeps a machine it couldn't remove from, with the same result", async () => {
      const { box, mini, fakes, runtime } = await four();
      await connectedEach(runtime);
      fakes.box.say.down = true;
      fakes.mini.say.down = true;
      const [onBox, onMini] = [from(fakes.box), from(fakes.mini)];
      const button = await press(runtime, { type: "machineRemove", homeId: idOf(runtime, "box") });
      const id = idOf(runtime, "mini");
      const seam = await runtime.computerCalls.remove({ requestId: "remove-mini", id });
      expect((button as { state: string }).state).not.toBe("removed");
      expect(seam).toEqual({ kind: "failed", why: "not-removed", result: button });
      expect(onMini()).toEqual(onBox());
      // Both stay here, with the removal's result; Clawtrate and the bots stay there.
      expect(runtime.computerCalls.list()).toHaveLength(4);
      const list = runtime.client.state.connection.machine?.list ?? [];
      expect(list.map((each) => each.removal)).toEqual([button, button]);
      expect(botNames(box.owner.state)).toEqual(["Ada"]);
      expect(botNames(mini.owner.state)).toEqual(["Bea"]);
    });

    it("only removes a machine from this Mac, as Only remove it from does", async () => {
      const { box, mini, fakes, runtime } = await four();
      await connectedEach(runtime);
      const [onBox, onMini] = [from(fakes.box), from(fakes.mini)];
      const button = await press(runtime, { type: "machineForget", homeId: idOf(runtime, "box") });
      const id = idOf(runtime, "mini");
      const seam = await runtime.computerCalls.remove({ requestId: "only-mini", id, only: "here" });
      expect(button).toBeUndefined();
      expect(seam).toEqual({ kind: "removed", computer: expect.objectContaining({ id }) });
      expect(onMini()).toEqual(onBox());
      expect(onBox()).not.toContain("remove");
      expect(runtime.computerCalls.list().map((each) => each.kind)).toEqual(["code", "code"]);
      expect(botNames(box.owner.state)).toEqual(["Ada"]);
      expect(botNames(mini.owner.state)).toEqual(["Bea"]);
    });

    it("removes a computer by setup code from this Mac, its bots staying there", async () => {
      const { studio, office, runtime } = await four();
      await connectedEach(runtime);
      const button = await answerOtherComputerCommand(
        { type: "otherComputerForget", homeId: idOf(runtime, "studio") },
        runtime,
        () => true,
      );
      const id = idOf(runtime, "office");
      const seam = await runtime.computerCalls.remove({ requestId: "remove-office", id });
      expect(button).toBeUndefined();
      expect(seam).toEqual({ kind: "removed", computer: expect.objectContaining({ id }) });
      // Each let this device go there, and nothing else.
      expect(await studio.devices()).toEqual([]);
      expect(await office.devices()).toEqual([]);
      expect(runtime.computerCalls.list().map((each) => each.kind)).toEqual(["ssh", "ssh"]);
      expect(botNames(studio.owner.state)).toEqual(["Cy"]);
      expect(botNames(office.owner.state)).toEqual(["Dee"]);
    });
  });
});
