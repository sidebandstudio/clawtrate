// A launch that can't use the system's secure storage reads nothing of what it kept, and leaves the
// files as they are. Secure storage can answer again later in that run, and the person can pair a
// computer then. These check that the computers kept before are still kept after that save: the
// computers' store on its own, then the app's host over real engines in this process, which stand
// in for computers paired by setup code and for a machine reached over SSH. Every box here is a
// made-up sealing that can be told to say no: no real secure storage is touched.
import type { SecretBox } from "@clawtrate/core/node";
import { createEngineClient, engineLink, type EngineSocket } from "@clawtrate/engine-client";
import { startEngine } from "@clawtrate/engine";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { WebSocket } from "ws";
import { tempDir } from "../../../../test/temp-dir.ts";
import { sealedMachineStore, withMachines } from "../../src/host/machines.ts";
import {
  sealedComputerStore,
  withOtherComputer,
  type ComputerStore,
  type KeptComputer,
} from "../../src/host/other-computer.ts";
import { startHostRuntime } from "../../src/host/runtime.ts";
import { savedViews } from "../../src/host/saved-view.ts";
import { agents, boxTransport, engineBox, PKG, seedBox, until } from "./engine-box.ts";

/** A sealing by XOR with `key` that secure storage says is there while `state.available` says so. */
function switchable(key = 0x5a) {
  const state = { available: true, refuse: false, asked: 0, decrypted: 0 };
  const box: SecretBox = {
    available: async () => {
      state.asked += 1;
      return state.available;
    },
    encrypt: async (text) => {
      if (state.refuse) throw new Error("Secure storage refused.");
      return Buffer.from(text, "utf8").map((byte) => byte ^ key);
    },
    decrypt: async (data) => {
      state.decrypted += 1;
      const text = Buffer.from(Buffer.from(data).map((byte) => byte ^ key)).toString("utf8");
      // Another key's file reads as no JSON: refused, as a box refuses data that isn't its own.
      JSON.parse(text);
      return text;
    },
  };
  return { box, state };
}

/** What the file at `path` holds, unsealed with `key`; null when there is none. */
const onDisk = (path: string, key = 0x5a) =>
  existsSync(path)
    ? (JSON.parse(Buffer.from(readFileSync(path).map((byte) => byte ^ key)).toString("utf8")) as {
        others?: KeptComputer[];
      } & KeptComputer)
    : null;

const computer = (n: number, current = false): KeptComputer => ({
  host: `studio-${n}.example.net`,
  device: { id: `device-${n}`, token: `token-${n}` },
  name: `Studio ${n}`,
  current,
  engineId: `engine-${n}`,
});

/** Two computers kept, then a store that loaded them while secure storage said no. */
async function skipped() {
  const path = join(tempDir("kept-"), "other-computer");
  const sealer = switchable();
  await sealedComputerStore(path, sealer.box).save({
    ...computer(1, true),
    others: [computer(2)],
  });
  const before = readFileSync(path);
  sealer.state.available = false;
  const store = sealedComputerStore(path, sealer.box);
  expect(await store.load()).toBeNull();
  expect(readFileSync(path)).toEqual(before);
  return { path, store, before, ...sealer };
}

describe("the computers' store, after a launch that couldn't read it", () => {
  it("#3872: the first save once secure storage answers keeps the computers kept before", async () => {
    const { path, store, before, state, box } = await skipped();
    // Still no answer: nothing is written.
    await store.save(computer(3, true));
    expect(readFileSync(path)).toEqual(before);
    state.available = true;
    await store.save(computer(3, true));
    // This run's computer first and in use; the earlier ones after it, exactly as kept.
    const kept = { ...computer(3, true), others: [computer(1), computer(2)] };
    expect(onDisk(path)).toEqual(kept);
    expect(await sealedComputerStore(path, box).load()).toEqual(kept);
  });

  it("#3872: later saves in that run keep them, and forgetting this run's computers leaves them", async () => {
    const { path, store, state, box } = await skipped();
    state.available = true;
    await store.save(computer(3, true));
    await store.save({ ...computer(3), others: [computer(4)] });
    expect(onDisk(path)).toEqual({
      ...computer(3),
      others: [computer(4), computer(1), computer(2)],
    });
    await store.save(computer(4));
    await store.save(null);
    expect(onDisk(path)).toEqual({ ...computer(1), others: [computer(2)] });
    expect(await sealedComputerStore(path, box).load()).toEqual({
      ...computer(1),
      others: [computer(2)],
    });
  });

  it("#3872: a computer paired again in that run takes its earlier pairing's place, which never comes back", async () => {
    const { path, store, state, box } = await skipped();
    state.available = true;
    const again = { ...computer(1, true), device: { id: "device-1b", token: "token-1b" } };
    await store.save(again);
    expect(onDisk(path)).toEqual({ ...again, others: [computer(2)] });
    await store.save(null);
    expect(onDisk(path)).toEqual(computer(2));
    expect(await sealedComputerStore(path, box).load()).toEqual(computer(2));
  });

  it("#3872: a refused write changes nothing, and the next save still keeps them", async () => {
    const { path, store, before, state } = await skipped();
    state.available = true;
    state.refuse = true;
    await expect(store.save(computer(3, true))).rejects.toThrow("refused");
    expect(readFileSync(path)).toEqual(before);
    state.refuse = false;
    await store.save(computer(3, true));
    expect(onDisk(path)).toEqual({ ...computer(3, true), others: [computer(1), computer(2)] });
  });

  it("#3872: saves asked together land in order, each keeping them", async () => {
    const { path, store, state } = await skipped();
    state.available = true;
    await Promise.all([
      store.save(computer(3, true)),
      store.save({ ...computer(3), others: [computer(4)] }),
      store.save(computer(4, true)),
    ]);
    expect(onDisk(path)).toEqual({ ...computer(4, true), others: [computer(1), computer(2)] });
  });

  it("#3872: once a load reads the file, a computer its reader drops is not brought back", async () => {
    const { path, store, state } = await skipped();
    state.available = true;
    expect(await store.load()).toEqual({ ...computer(1, true), others: [computer(2)] });
    await store.save(computer(1, true));
    expect(onDisk(path)).toEqual(computer(1, true));
  });

  it("#3872: with no file saved, secure storage is asked nothing at launch and nothing is read before the first save", async () => {
    const path = join(tempDir("kept-"), "other-computer");
    const { box, state } = switchable();
    const store = sealedComputerStore(path, box);
    expect(await store.load()).toBeNull();
    expect(state.asked).toBe(0);
    await store.save(computer(3, true));
    expect(state).toMatchObject({ asked: 1, decrypted: 0 });
    expect(onDisk(path)).toEqual(computer(3, true));
  });

  it("#3872: a file another key sealed is still replaced by the first save, as at a launch that could read", async () => {
    for (const locked of [true, false]) {
      const path = join(tempDir("kept-"), "other-computer");
      await sealedComputerStore(path, switchable(0x33).box).save({
        ...computer(1, true),
        others: [computer(2)],
      });
      const { box, state } = switchable();
      state.available = !locked;
      const store = sealedComputerStore(path, box);
      expect(await store.load()).toBeNull();
      state.available = true;
      await store.save(computer(3, true));
      expect(onDisk(path), `locked at launch: ${locked}`).toEqual(computer(3, true));
    }
  });
});

const SECRET = "owner-secret-3872-5d1e-8a0c-4f6b";

/** This Mac's engine, as the app runs it: one for each launch, stopped with it. */
const thisMac = () =>
  startHostRuntime({
    kind: "desktop",
    displayName: "Clawtrate Desktop",
    version: "0.2.0",
    engine: { home: join(tempDir("mac-"), "home"), agents: agents(), env: {} },
  });

/** Another computer's engine with a bot, a setup code for it each time asked, and its devices. */
async function computerWith(name: string) {
  const engine = await startEngine({
    home: join(tempDir("computer-"), "home"),
    ownerSecret: SECRET,
    agents: agents(),
    env: {},
    computer: { host: name.toLowerCase(), os: "macOS 26.1", arch: "arm64" },
  });
  onTestFinished(() => engine.close());
  const owner = createEngineClient({
    credential: SECRET,
    open: (url) => new WebSocket(url) as unknown as EngineSocket,
  });
  onTestFinished(() => owner.stop());
  void owner.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
  await until(owner.store, (state) => state.connection.status === "connected");
  await seedBox(owner, name);
  return {
    id: owner.state.connection.gatewayId,
    link: async () => {
      const { code } = (await owner.call("device.code.create", {})) as { code: string };
      return engineLink(`127.0.0.1:${engine.port}`, code);
    },
    devices: async () => ((await owner.read("devices.list", {})) as { id: string }[]).length,
  };
}

/** One profile's data folder, and the made-up secure storage its launches share. */
const profile = () => {
  const dir = tempDir("profile-");
  return {
    machine: join(dir, "machine"),
    computer: join(dir, "other-computer"),
    views: join(dir, "machine-views"),
    ...switchable(),
  };
};
type Profile = ReturnType<typeof profile>;

/**
 * One launch of the app's host on `kept`, over a fresh engine for this Mac. `quit` stops it once
 * every save asked of the computers' store has landed, so the next launch reads them all.
 */
async function launch(kept: Profile, transport: ReturnType<typeof boxTransport>["transport"]) {
  let saving: Promise<unknown> = Promise.resolve();
  const inner = sealedComputerStore(kept.computer, kept.box);
  const store: ComputerStore = {
    load: () => inner.load(),
    save(next) {
      const written = inner.save(next);
      saving = Promise.all([saving, written.catch(() => {})]);
      return written;
    },
  };
  const computers = await withOtherComputer({
    local: await thisMac(),
    store,
    open: (url) => new WebSocket(url) as unknown as EngineSocket,
    deviceName: "Studio Mac",
    revokeWaitMs: 2_000,
  });
  const runtime = await withMachines({
    computers,
    transport,
    store: sealedMachineStore(kept.machine, kept.box),
    views: savedViews(kept.views, kept.box, { writeMs: 5 }),
    pkg: PKG,
    deviceName: "Studio Mac",
    revokeWaitMs: 2_000,
  });
  let stopped: Promise<void> | null = null;
  const quit = () => (stopped ??= (async () => (await saving, await runtime.stop()))());
  onTestFinished(quit);
  return { runtime, quit };
}

/** The homes a launch shows once each is connected and each other computer's has its bots. */
const homesOnce = (runtime: Awaited<ReturnType<typeof launch>>["runtime"], kinds: string[]) =>
  until(runtime.client.store, (state) => {
    const homes = state.botHomes ?? [];
    return (
      homes.length === kinds.length &&
      homes.every((home) => home.connected && (home.kind === "here" || home.bots.length > 0)) &&
      homes
    );
  }).then((homes) => {
    expect(homes.map((home) => home.kind).sort()).toEqual([...kinds].sort());
    return homes;
  });

describe("the app's host, after a launch that couldn't use secure storage", () => {
  it("#3872: computers paired by setup code and the machine over SSH kept before are all back after pairing another once it answers", async () => {
    const box = await engineBox();
    await seedBox(box.owner, "Bo");
    const ssh = boxTransport(box).transport;
    const [a, b, c] = await Promise.all([
      computerWith("Ada"),
      computerWith("Bea"),
      computerWith("Cy"),
    ]);
    const kept = profile();

    const first = await launch(kept, ssh);
    first.runtime.add("box");
    await until(
      first.runtime.client.store,
      (state) => state.connection.machine?.run?.status === "done",
    );
    expect(await first.runtime.connect(await a.link())).toEqual({ kind: "connected" });
    expect(await first.runtime.connect(await b.link())).toEqual({ kind: "connected" });
    await homesOnce(first.runtime, ["here", "ssh", "code", "code"]);
    await first.quit();
    const machineFile = readFileSync(kept.machine);
    expect(onDisk(kept.computer)?.others).toHaveLength(1);

    // Started while secure storage says no: neither the computers nor the machine is read.
    kept.state.available = false;
    const second = await launch(kept, ssh);
    expect(second.runtime.client.state.botHomes).toBeUndefined();
    // It answers again in that run, and the person pairs a third computer and goes back.
    kept.state.available = true;
    expect(await second.runtime.connect(await c.link())).toEqual({ kind: "connected" });
    await homesOnce(second.runtime, ["here", "code"]);
    await second.runtime.use("this");
    await second.quit();
    expect(readFileSync(kept.machine)).toEqual(machineFile);

    const third = await launch(kept, ssh);
    expect(third.runtime.pairings().size).toBe(3);
    expect(third.runtime.client.state.connection.machine?.kept).toMatchObject({ name: "box" });
    const homes = await homesOnce(third.runtime, ["here", "ssh", "code", "code", "code"]);
    const engines = homes.filter((home) => home.kind === "code").map((home) => home.gatewayId);
    expect(engines.sort()).toEqual([a.id, b.id, c.id].sort());
    // Each still on the session it was paired with: no new device anywhere.
    expect([
      await a.devices(),
      await b.devices(),
      await c.devices(),
      (await box.devices()).length,
    ]).toEqual([1, 1, 1, 1]);
  });

  it("#3872: what that run pairs again or forgets stays that way, and nothing it never showed is lost", async () => {
    const box = await engineBox();
    const ssh = boxTransport(box).transport;
    const [a, b, c] = await Promise.all([
      computerWith("Ada"),
      computerWith("Bea"),
      computerWith("Cy"),
    ]);
    const kept = profile();

    const first = await launch(kept, ssh);
    expect(await first.runtime.connect(await a.link())).toEqual({ kind: "connected" });
    expect(await first.runtime.connect(await b.link())).toEqual({ kind: "connected" });
    await homesOnce(first.runtime, ["here", "code", "code"]);
    await first.quit();

    kept.state.available = false;
    const second = await launch(kept, ssh);
    kept.state.available = true;
    // A third computer, the first one paired again, then both forgotten.
    expect(await second.runtime.connect(await c.link())).toEqual({ kind: "connected" });
    expect(await second.runtime.connect(await a.link())).toEqual({ kind: "connected" });
    const shown = await homesOnce(second.runtime, ["here", "code", "code"]);
    for (const home of shown) if (home.kind === "code") await second.runtime.forget(home.id);
    expect(await c.devices()).toBe(0);
    await second.quit();

    const third = await launch(kept, ssh);
    // The computer paired again is gone with its new pairing: its first one isn't brought back.
    expect(third.runtime.pairings().size).toBe(1);
    const homes = await homesOnce(third.runtime, ["here", "code"]);
    expect(homes.find((home) => home.kind === "code")?.gatewayId).toBe(b.id);
  });
});
