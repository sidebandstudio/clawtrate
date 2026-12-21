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
import { writeFile } from "node:fs/promises";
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

  it("#3872: a later load, as Try now makes to look up its own record, keeps carrying them", async () => {
    const { path, store, state } = await skipped();
    state.available = true;
    expect(await store.load()).toEqual({ ...computer(1, true), others: [computer(2)] });
    await store.save(computer(3, true));
    expect((await store.load())?.others).toEqual([computer(1), computer(2)]);
    await store.save(computer(3));
    expect(onDisk(path)).toEqual({ ...computer(3), others: [computer(1), computer(2)] });
  });

  it("#3872: a launch that could read takes the whole list, and a computer it drops isn't brought back", async () => {
    const { path, state, box } = await skipped();
    state.available = true;
    const read = sealedComputerStore(path, box);
    expect(await read.load()).toEqual({ ...computer(1, true), others: [computer(2)] });
    await read.save(computer(1, true));
    expect(onDisk(path)).toEqual(computer(1, true));
  });

  it("#3872: a computer paired again and then forgotten while secure storage said no never comes back", async () => {
    const again = { ...computer(1, true), device: { id: "device-1b", token: "token-1b" } };
    {
      const { path, store, state } = await skipped();
      await store.save(again);
      await store.save(null);
      state.available = true;
      await store.save(computer(3, true));
      expect(onDisk(path)).toEqual({ ...computer(3, true), others: [computer(2)] });
    }
    // The same, with every save asked before the first one is written.
    const { path, store, state } = await skipped();
    const asked = [store.save(again), store.save(null)];
    state.available = true;
    asked.push(store.save(computer(3, true)));
    await Promise.all(asked);
    expect(onDisk(path)).toEqual({ ...computer(3, true), others: [computer(2)] });
  });

  it("#3872: a record kept before engines had ids is carried as it was, even beside a computer at its address", async () => {
    const path = join(tempDir("kept-"), "other-computer");
    const sealer = switchable();
    // What a build before engine ids saved: one computer, no engine id and no others.
    const older = {
      host: "studio-1.example.net",
      device: computer(1).device,
      name: "Studio 1",
      current: true,
    };
    await writeFile(path, await sealer.box.encrypt(JSON.stringify(older)));
    sealer.state.available = false;
    const store = sealedComputerStore(path, sealer.box);
    expect(await store.load()).toBeNull();
    sealer.state.available = true;
    // Its address alone doesn't say it is the same engine: that is the engine's own id to say.
    const here = { ...computer(5, true), host: older.host };
    await store.save(here);
    expect(onDisk(path)).toEqual({ ...here, others: [{ ...older, current: false }] });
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
    url: `ws://127.0.0.1:${engine.port}/ws`,
    link: async () => {
      const { code } = (await owner.call("device.code.create", {})) as { code: string };
      return engineLink(`127.0.0.1:${engine.port}`, code);
    },
    devices: async () => ((await owner.read("devices.list", {})) as { id: string }[]).length,
    deviceIds: async () =>
      ((await owner.read("devices.list", {})) as { id: string }[]).map(({ id }) => id),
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
async function launch(
  kept: Profile,
  transport: ReturnType<typeof boxTransport>["transport"],
  open: (url: string) => EngineSocket = (url) => new WebSocket(url) as unknown as EngineSocket,
) {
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
    open,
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

/** A socket that opens and is refused at its hello, as an engine refuses a session it can't read. */
function refusedSocket(): EngineSocket {
  const socket = {
    readyState: 0,
    onopen: null as (() => void) | null,
    onmessage: null as ((event: { data: string }) => void) | null,
    onclose: null as (() => void) | null,
    onerror: null,
    send() {
      queueMicrotask(() => {
        socket.onmessage?.({ data: JSON.stringify({ t: "refused", reason: "malformed" }) });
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

/**
 * Sockets to `url`, each told apart by the credential its hello carries. A session in `refuse` is
 * turned away as an engine refuses one it can't read; one in `answer` hears its welcome name that
 * engine id instead; `drop` ends a session's socket, as a dropped connection does.
 */
function relay(url: string) {
  const refuse = new Set<string>();
  const answer = new Map<string, string>();
  const live = new Map<string, WebSocket>();
  const open = (dial: string): EngineSocket => {
    const real = new WebSocket(dial);
    if (dial !== url) return real as unknown as EngineSocket;
    let credential = "";
    let refused = false;
    const outer = {
      get readyState() {
        return refused ? 3 : real.readyState;
      },
      onopen: null as (() => void) | null,
      onmessage: null as ((event: { data: string }) => void) | null,
      onclose: null as (() => void) | null,
      onerror: null as (() => void) | null,
      send(data: string) {
        const frame = JSON.parse(data) as { t?: string; credential?: string };
        if (frame.t === "hello") {
          credential = frame.credential ?? "";
          live.set(credential, real);
          if (refuse.has(credential)) {
            refused = true;
            real.close();
            queueMicrotask(() => {
              outer.onmessage?.({ data: JSON.stringify({ t: "refused", reason: "malformed" }) });
              outer.onclose?.();
            });
            return;
          }
        }
        real.send(data);
      },
      close: (code?: number) => real.close(code),
    };
    real.onopen = () => outer.onopen?.();
    real.onmessage = (event) => {
      let data = String(event.data);
      const engineId = answer.get(credential);
      const frame = JSON.parse(data) as { t?: string };
      if (engineId !== undefined && frame.t === "welcome")
        data = JSON.stringify({ ...frame, engineId });
      outer.onmessage?.({ data });
    };
    real.onclose = () => {
      if (!refused) outer.onclose?.();
    };
    real.onerror = () => outer.onerror?.();
    return outer as unknown as EngineSocket;
  };
  return { open, refuse, answer, drop: (credential: string) => live.get(credential)?.close() };
}

/** Each computer the profile keeps, the first and then the others. */
const recordsOf = (kept: Profile) => {
  const saved = onDisk(kept.computer);
  if (saved === null) return [];
  const { others = [], ...first } = saved;
  return [first, ...others];
};

/** The code homes a launch shows once every one of them is let in. */
const codeHomesOnce = (runtime: Awaited<ReturnType<typeof launch>>["runtime"]) =>
  until(runtime.client.store, (state) => {
    const code = (state.botHomes ?? []).filter((home) => home.kind === "code");
    return code.length > 0 && code.every((home) => home.connected) && code;
  });

/**
 * A computer paired by code, kept as a build before engine ids kept it, then a launch that
 * couldn't use secure storage and paired it again once secure storage answered. Both are kept.
 */
async function olderAndNewer(kept: Profile, a: Awaited<ReturnType<typeof computerWith>>) {
  const ssh = boxTransport(await engineBox()).transport;
  const first = await launch(kept, ssh);
  expect(await first.runtime.connect(await a.link())).toEqual({ kind: "connected" });
  await homesOnce(first.runtime, ["here", "code"]);
  await first.quit();
  const older = await asOlderBuild(kept);
  kept.state.available = false;
  const second = await launch(kept, ssh);
  kept.state.available = true;
  expect(await second.runtime.connect(await a.link())).toEqual({ kind: "connected" });
  await second.quit();
  const newer = recordsOf(kept).find((each) => each.device.id !== older.device.id)!;
  expect(newer).toMatchObject({ engineId: a.id, current: true });
  return { ssh, older, newer };
}

/** Rewrites the profile's computers as a build before engine ids kept them: its first alone. */
async function asOlderBuild(kept: Profile) {
  const { others: _, engineId: __, ...first } = onDisk(kept.computer)!;
  await writeFile(kept.computer, await kept.box.encrypt(JSON.stringify(first)));
  return first;
}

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
  it("#3872: Try now after a refused connection, and the next save, keep the computers kept before", async () => {
    const ssh = boxTransport(await engineBox()).transport;
    const [a, c] = await Promise.all([computerWith("Ada"), computerWith("Cy")]);
    const kept = profile();
    const first = await launch(kept, ssh);
    expect(await first.runtime.connect(await a.link())).toEqual({ kind: "connected" });
    await homesOnce(first.runtime, ["here", "code"]);
    await first.quit();

    kept.state.available = false;
    let refusing = false;
    const sockets: WebSocket[] = [];
    const second = await launch(kept, ssh, (url) => {
      if (refusing && url === c.url) return refusedSocket();
      const socket = new WebSocket(url);
      sockets.push(socket);
      return socket as unknown as EngineSocket;
    });
    kept.state.available = true;
    expect(await second.runtime.connect(await c.link())).toEqual({ kind: "connected" });
    await homesOnce(second.runtime, ["here", "code"]);
    // Its engine refuses it from now on: dropped, it is refused, and Try now reads its record again.
    refusing = true;
    for (const socket of sockets) if (socket.url === c.url) socket.close();
    await until(
      second.runtime.client.store,
      (state) => state.connection.error?.code === "MALFORMED",
    );
    const [home] = second.runtime.pairings().keys();
    await second.runtime.retryBotHome(home!);
    await second.runtime.use("this");
    await second.quit();

    const third = await launch(kept, ssh);
    expect(third.runtime.pairings().size).toBe(2);
    const homes = await homesOnce(third.runtime, ["here", "code", "code"]);
    const engines = homes.filter((each) => each.kind === "code").map((each) => each.gatewayId);
    expect(engines.sort()).toEqual([a.id, c.id].sort());
  }, 30_000);

  it("#3872: a computer paired again and forgotten before secure storage answers doesn't come back", async () => {
    const ssh = boxTransport(await engineBox()).transport;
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
    expect(await second.runtime.connect(await a.link())).toEqual({ kind: "connected" });
    const shown = await homesOnce(second.runtime, ["here", "code"]);
    await second.runtime.forget(shown.find((home) => home.kind === "code")!.id);
    kept.state.available = true;
    expect(await second.runtime.connect(await c.link())).toEqual({ kind: "connected" });
    await homesOnce(second.runtime, ["here", "code"]);
    await second.quit();

    const third = await launch(kept, ssh);
    expect(third.runtime.pairings().size).toBe(2);
    const homes = await homesOnce(third.runtime, ["here", "code", "code"]);
    const engines = homes.filter((each) => each.kind === "code").map((each) => each.gatewayId);
    expect(engines.sort()).toEqual([b.id, c.id].sort());
  }, 30_000);

  it("#3872: a computer kept before engines had ids and paired again is one computer once both are let in", async () => {
    const ssh = boxTransport(await engineBox()).transport;
    const a = await computerWith("Ada");
    const kept = profile();
    const first = await launch(kept, ssh);
    expect(await first.runtime.connect(await a.link())).toEqual({ kind: "connected" });
    await homesOnce(first.runtime, ["here", "code"]);
    await first.quit();
    const older = await asOlderBuild(kept);

    kept.state.available = false;
    const second = await launch(kept, ssh);
    kept.state.available = true;
    expect(await second.runtime.connect(await a.link())).toEqual({ kind: "connected" });
    await second.quit();
    // Both are kept: nothing in that run can tell that the older record is the same engine.
    expect(onDisk(kept.computer)?.others).toEqual([{ ...older, current: false }]);
    expect(await a.devices()).toBe(2);

    // Once both sessions are let in, the engine's own id says so: the older one is let go there.
    const third = await launch(kept, ssh);
    const homes = await until(third.runtime.client.store, (state) => {
      const code = (state.botHomes ?? []).filter((home) => home.kind === "code");
      return code.length > 0 && code.every((home) => home.connected) && code;
    });
    expect(homes.map((home) => home.gatewayId)).toEqual([a.id]);
    expect(third.runtime.client.state.connection.otherComputer?.current).toBe(true);
    for (let tries = 0; tries < 50 && (await a.devices()) !== 1; tries++)
      await new Promise((done) => setTimeout(done, 100));
    expect(await a.devices()).toBe(1);
    await third.quit();
    expect(onDisk(kept.computer)?.others).toBeUndefined();
    expect(onDisk(kept.computer)?.device.id).not.toBe(older.device.id);
  }, 30_000);
  it("#3872: a computer kept before engines had ids stays the older one through a launch where only it was let in", async () => {
    const a = await computerWith("Ada");
    const kept = profile();
    const { ssh, older, newer } = await olderAndNewer(kept, a);

    // The newer pairing is turned away for one launch; the older one is let in, and is saved.
    const turnedAway = relay(a.url);
    turnedAway.refuse.add(newer.device.token);
    const third = await launch(kept, ssh, turnedAway.open);
    await until(third.runtime.client.store, (state) =>
      (state.botHomes ?? []).some((home) => home.kind === "code" && home.connected),
    );
    await third.quit();
    // It doesn't yet say which engine it is: the next launch still knows it is the older one.
    const saved = recordsOf(kept);
    expect(saved.find((each) => each.device.id === older.device.id)?.engineId).toBeUndefined();
    expect(saved.find((each) => each.device.id === newer.device.id)).toMatchObject({
      engineId: a.id,
      current: true,
    });
    expect(await a.devices()).toBe(2);

    // Both let in: the older one is let go there, and the newer one stays, in use.
    const fourth = await launch(kept, ssh);
    expect((await codeHomesOnce(fourth.runtime)).map((home) => home.gatewayId)).toEqual([a.id]);
    expect(fourth.runtime.client.state.connection.otherComputer?.current).toBe(true);
    for (let tries = 0; tries < 50 && (await a.devices()) !== 1; tries++)
      await new Promise((done) => setTimeout(done, 100));
    expect(await a.devices()).toBe(1);
    await fourth.quit();
    expect(recordsOf(kept)).toEqual([{ ...newer, name: expect.any(String) }]);

    const fifth = await launch(kept, ssh);
    expect([...fifth.runtime.pairings().values()]).toEqual([newer.device.id]);
    expect((await codeHomesOnce(fifth.runtime)).map((home) => home.gatewayId)).toEqual([a.id]);
  }, 40_000);

  it("#3872: the newer pairing let in later in the same launch lets the older one go then", async () => {
    const a = await computerWith("Ada");
    const kept = profile();
    const { ssh, older, newer } = await olderAndNewer(kept, a);
    const later = relay(a.url);
    later.refuse.add(newer.device.token);
    const third = await launch(kept, ssh, later.open);
    await until(third.runtime.client.store, (state) =>
      (state.botHomes ?? []).some((home) => home.kind === "code" && home.connected),
    );
    later.refuse.clear();
    const home = [...third.runtime.pairings()].find(([, device]) => device === newer.device.id)![0];
    await third.runtime.retryBotHome(home);
    expect((await codeHomesOnce(third.runtime)).map((each) => each.gatewayId)).toEqual([a.id]);
    expect([...third.runtime.pairings().values()]).toEqual([newer.device.id]);
    for (let tries = 0; tries < 50 && (await a.devices()) !== 1; tries++)
      await new Promise((done) => setTimeout(done, 100));
    expect(await a.devices()).toBe(1);
    await third.quit();
    expect(recordsOf(kept).map((each) => each.device.id)).toEqual([newer.device.id]);
    expect(recordsOf(kept).some((each) => each.device.id === older.device.id)).toBe(false);
  }, 40_000);

  it("#3872: an older record of another engine stays its own computer and keeps the id it learns", async () => {
    const [a, b] = await Promise.all([computerWith("Ada"), computerWith("Bea")]);
    const kept = profile();
    const ssh = boxTransport(await engineBox()).transport;
    const first = await launch(kept, ssh);
    expect(await first.runtime.connect(await a.link())).toEqual({ kind: "connected" });
    await homesOnce(first.runtime, ["here", "code"]);
    await first.quit();
    const older = await asOlderBuild(kept);
    kept.state.available = false;
    const second = await launch(kept, ssh);
    kept.state.available = true;
    expect(await second.runtime.connect(await b.link())).toEqual({ kind: "connected" });
    await second.quit();

    const third = await launch(kept, ssh);
    const homes = await homesOnce(third.runtime, ["here", "code", "code"]);
    const engines = homes.filter((each) => each.kind === "code").map((each) => each.gatewayId);
    expect(engines.sort()).toEqual([a.id, b.id].sort());
    await third.quit();
    expect(recordsOf(kept).find((each) => each.device.id === older.device.id)?.engineId).toBe(a.id);
    expect([await a.devices(), await b.devices()]).toEqual([1, 1]);
  }, 40_000);

  it("#3872: once the older record's engine is known, another engine answering for it is turned away", async () => {
    const a = await computerWith("Ada");
    const kept = profile();
    const { ssh, older, newer } = await olderAndNewer(kept, a);
    const swapped = relay(a.url);
    swapped.refuse.add(newer.device.token);
    const third = await launch(kept, ssh, swapped.open);
    await until(third.runtime.client.store, (state) =>
      (state.botHomes ?? []).some((home) => home.kind === "code" && home.connected),
    );
    // Its connection drops, and another engine answers in its place.
    swapped.answer.set(older.device.token, "another-engine");
    swapped.drop(older.device.token);
    await until(third.runtime.client.store, () =>
      [...third.runtime.pairings().values()].every((device) => device !== older.device.id),
    );
    await third.quit();
    expect(recordsOf(kept).map((each) => each.device.id)).toEqual([newer.device.id]);
  }, 40_000);
  it("#3872: pairing a computer again while its older record is in use and its newer pairing turned away keeps only the new pairing", async () => {
    const a = await computerWith("Ada");
    const kept = profile();
    const { ssh, older, newer } = await olderAndNewer(kept, a);
    const turnedAway = relay(a.url);
    turnedAway.refuse.add(newer.device.token);
    const homeOf = (host: Awaited<ReturnType<typeof launch>>, device: string) =>
      [...host.runtime.pairings()].find(([, each]) => each === device)?.[0];
    const connected = (host: Awaited<ReturnType<typeof launch>>, device: string) =>
      until(host.runtime.client.store, (state) =>
        (state.botHomes ?? []).some((each) => each.id === homeOf(host, device) && each.connected),
      );

    // The older one let in and put in use: saved first, so the next launch starts with it.
    const third = await launch(kept, ssh, turnedAway.open);
    await connected(third, older.device.id);
    expect(third.runtime.useBotHome(homeOf(third, older.device.id)!)).toBe(true);
    await third.quit();
    expect(recordsOf(kept).map((each) => [each.device.id, each.engineId, each.current])).toEqual([
      [older.device.id, undefined, true],
      [newer.device.id, a.id, false],
    ]);

    // Still turned away, it is paired again: the new pairing takes the newer one's place, and the
    // older one is let go once the new one is let in.
    const fourth = await launch(kept, ssh, turnedAway.open);
    await connected(fourth, older.device.id);
    expect(await fourth.runtime.connect(await a.link())).toEqual({ kind: "connected" });
    const [paired] = [...fourth.runtime.pairings().values()].filter(
      (device) => device !== older.device.id && device !== newer.device.id,
    );
    await connected(fourth, paired!);
    expect([...fourth.runtime.pairings().values()]).toEqual([paired]);
    expect(fourth.runtime.client.state.connection.otherComputer?.current).toBe(true);
    await fourth.quit();
    expect(recordsOf(kept)).toEqual([expect.objectContaining({ engineId: a.id, current: true })]);
    expect(recordsOf(kept)[0]!.device.id).toBe(paired);

    // Both reachable, then once more: the new pairing alone, in use.
    for (let reopen = 0; reopen < 2; reopen++) {
      const next = await launch(kept, ssh);
      expect([...next.runtime.pairings().values()]).toEqual([paired]);
      expect((await codeHomesOnce(next.runtime)).map((home) => home.gatewayId)).toEqual([a.id]);
      expect(next.runtime.client.state.connection.otherComputer?.current).toBe(true);
      await next.quit();
    }
    const registered = await a.deviceIds();
    expect(registered).toContain(paired);
    expect(registered).not.toContain(older.device.id);
  }, 40_000);
});
