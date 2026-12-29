// The app checks it reached the engine it was paired with, on every way in, before it sends its code
// or its sign-in: over real engines in this process with the scripted agent, at made-up addresses
// that lead to loopback, and over a made-up transport for SSH. No real network, proxy or `ssh`.
import {
  chatsReadNow,
  createEngineClient,
  engineLink,
  type EngineSocket,
  type PairedDevice,
} from "@clawtrate/engine-client";
import type { SecretBox } from "@clawtrate/core/node";
import type { BotHome, ClawtrateState } from "@clawtrate/core";
import { cpSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { tempDir } from "../../../test/temp-dir.ts";
import { sealedMachineStore, withMachines } from "../src/host/machines.ts";
import {
  sealedComputerStore,
  withOtherComputer,
  type KeptComputer,
} from "../src/host/other-computer.ts";
import { ownMarkHost } from "../src/host/owner-mark.ts";
import { startHostRuntime } from "../src/host/runtime.ts";
import { dialSameComputer } from "../src/host/same-computer.ts";
import { throughSocket } from "../src/host/machine-socket.ts";
import { engineWithKey } from "./key-engine.ts";
import {
  agents,
  boxTransport,
  engineBox,
  PKG,
  seedBox,
  until,
  type Say,
} from "./machines/engine-box.ts";

const HOST = "studio.example";
/** A port nothing listens on, as at a computer that is off. */
const OFF = 1;
/** How often a computer that didn't show its key is tried by itself, here. */
const QUIET_MS = 50;

/** A stand-in for the system's secure storage: what it seals isn't the text. */
const fakeBox = (): SecretBox => ({
  available: async () => true,
  encrypt: async (text) => Buffer.from(text, "utf8").map((byte) => byte ^ 0x5a),
  decrypt: async (data) =>
    Buffer.from(Buffer.from(data).map((byte) => byte ^ 0x5a)).toString("utf8"),
});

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

/** The engine on the other computer, its key, one bot, and links for it at `HOST`. */
async function studio(home?: string) {
  const box = await engineBox({
    computer: { host: "studio", os: "macOS 26.1", arch: "arm64" },
    markTerminal: async () => "yes",
    // A copy of another's folder: not on that one's port.
    ...(home !== undefined && { home, port: 0 }),
  });
  if (home === undefined) await seedBox(box.owner);
  const code = async () =>
    ((await box.owner.call("device.code.create", { host: HOST })) as { code: string }).code;
  return {
    ...box,
    get engine() {
      return box.engine;
    },
    get port() {
      return box.engine.port;
    },
    key: box.owner.engineKey!,
    link: async (key?: string) => engineLink(HOST, await code(), undefined, key),
    code,
  };
}

/** `HOST`'s way in: `leads.to` is the port there now, and `dialled` the page each dial asked for. */
function road(port: number) {
  const leads = { to: port };
  const dialled: string[] = [];
  return {
    leads,
    dialled,
    open: dialSameComputer({
      home: join(tempDir("here-"), "none"),
      open: (url) => {
        const { host, pathname } = new URL(url);
        dialled.push(pathname);
        return new WebSocket(`ws://127.0.0.1:${leads.to}${pathname}`, {
          headers: { host },
        }) as unknown as EngineSocket;
      },
    }),
  };
}

/** The app, with the computers it keeps at `path`. */
async function app(way: ReturnType<typeof road>, path = join(tempDir("kept-"), "other")) {
  const runtime = await withOtherComputer({
    local: await thisMac(),
    store: sealedComputerStore(path, fakeBox()),
    open: way.open,
    deviceName: "Studio Mac",
    revokeWaitMs: 2_000,
    quietRetryMs: QUIET_MS,
  });
  onTestFinished(() => runtime.stop());
  return { runtime, path, kept: () => sealedComputerStore(path, fakeBox()).load() };
}
type App = Awaited<ReturnType<typeof app>>["runtime"];

/** The bot home of the one computer elsewhere, once it is as `is` says. */
const home = (runtime: { client: App["client"] }, is: (home: BotHome) => boolean) =>
  until(runtime.client.store, (state: ClawtrateState) =>
    state.botHomes?.find((each) => each.kind !== "here" && is(each)),
  );
const connected = (runtime: { client: App["client"] }) => home(runtime, (each) => each.connected);
const stopped = (runtime: { client: App["client"] }) =>
  home(runtime, (each) => each.keyFound !== undefined);
const withAda = (each: BotHome) => each.bots?.some((bot) => bot.name === "Ada") === true;

/** What stands at an address with no key to show: every page is missing, and `heard` says which. */
async function keyless() {
  const heard: string[] = [];
  const server = createServer().on("upgrade", (request, socket) => {
    heard.push(request.url!);
    socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => void server.close());
  return { heard, port: (server.address() as AddressInfo).port };
}

/** An engine's proxy that passes `/ws` alone, as one set up by hand may. */
async function onlyWs(port: number) {
  const server = createServer();
  const ways = new WebSocketServer({ server, path: "/ws" });
  ways.on("connection", (near) => {
    const far = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { host: HOST } });
    const early: string[] = [];
    near.on("message", (data) =>
      far.readyState === WebSocket.OPEN ? far.send(String(data)) : early.push(String(data)),
    );
    far.on("open", () => early.splice(0).forEach((each) => far.send(each)));
    far.on("message", (data) => near.send(String(data)));
    near.on("error", () => {}).on("close", () => far.terminate());
    far.on("error", () => {}).on("close", () => near.terminate());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => {
    for (const each of ways.clients) each.terminate();
    server.close();
  });
  return (server.address() as AddressInfo).port;
}

/** This device's session on that engine, made as any device's is. */
async function sessionOn(box: Awaited<ReturnType<typeof studio>>, host: string | null) {
  const { code } = (await box.owner.call("device.code.create", { host })) as { code: string };
  const saved = Promise.withResolvers<PairedDevice>();
  const device = createEngineClient({
    pair: { code, name: "Studio Mac" },
    onPaired: ({ id, token }) => saved.resolve({ id, token }),
    open: (url) =>
      new WebSocket(url, host === null ? {} : { headers: { host } }) as unknown as EngineSocket,
  });
  void device.connect({ url: `ws://127.0.0.1:${box.port}/ws` });
  const session = await saved.promise;
  device.stop();
  return session;
}
/** A list as a released version sealed it, before the app kept a key. */
async function savedBefore(entry: object) {
  const path = join(tempDir("kept-"), "saved");
  writeFileSync(path, await fakeBox().encrypt(JSON.stringify(entry)));
  return path;
}

describe("a setup code of a computer elsewhere", () => {
  it("#4551: the engine shows the key its setup code names before the code is sent, and the app keeps that key", async () => {
    const other = await studio();
    const way = road(other.port);
    const { runtime, kept } = await app(way);
    expect(await runtime.connect(await other.link(other.key))).toEqual({ kind: "connected" });
    await connected(runtime);
    await runtime.written();
    expect(await kept()).toMatchObject({ host: HOST, key: other.key });
    expect(new Set(way.dialled)).toEqual(new Set(["/key"]));
  });

  it("#4551: an engine that shows another key than the code's isn't sent the code, and nothing is added", async () => {
    const other = await studio();
    const another = await engineWithKey();
    const { runtime, kept } = await app(road(another.port));
    expect(await runtime.connect(await other.link(other.key))).toEqual({
      kind: "key",
      name: HOST,
      found: "other",
    });
    expect(another.heard).toEqual([]);
    expect(await kept()).toBeNull();
  });

  it("#4551: what has no key to show isn't sent a code that names one", async () => {
    const other = await studio();
    const none = await keyless();
    const { runtime } = await app(road(none.port));
    expect(await runtime.connect(await other.link(other.key))).toEqual({
      kind: "key",
      name: HOST,
      found: "none",
    });
    expect(new Set(none.heard)).toEqual(new Set(["/key"]));
  });

  it("#4551: a code that names no key connects as before, and checks the key of a computer in the list", async () => {
    const other = await studio();
    const way = road(await onlyWs(other.port));
    const { runtime, kept } = await app(way);
    expect(await runtime.connect(await other.link())).toEqual({ kind: "connected" });
    await connected(runtime);
    // Its address never showed the key, so none is kept.
    await vi.waitFor(() => expect(way.dialled.at(-1)).toBe("/key"));
    await runtime.written();
    expect((await kept())!.key).toBeUndefined();

    way.leads.to = other.port;
    expect(await runtime.connect(await other.link(other.key))).toEqual({ kind: "connected" });
    const another = await engineWithKey();
    way.leads.to = another.port;
    expect(await runtime.connect(await other.link())).toMatchObject({ kind: "key" });
    expect(another.heard).toEqual([]);
  });
});

describe("a computer in the list", () => {
  /** The app paired with a computer by a code that names its key, and that app gone again. */
  async function saved() {
    const other = await studio();
    const way = road(other.port);
    const first = await app(way);
    expect(await first.runtime.connect(await other.link(other.key))).toEqual({
      kind: "connected",
    });
    await home(first.runtime, withAda);
    await first.runtime.written();
    await first.runtime.stop();
    return { other, way, path: first.path };
  }

  it.each(["other", "none"] as const)(
    "#4551: one that shows %s in place of its key isn't sent the sign-in, stays in the list, and connects by itself once it shows its key",
    async (found) => {
      const { other, way, path } = await saved();
      const there = found === "other" ? await engineWithKey() : await keyless();
      way.leads.to = there.port;
      const { runtime, kept } = await app(way, path);
      const listed = await stopped(runtime);
      expect(listed).toMatchObject({ name: "studio", connected: false, keyFound: found });
      expect(runtime.client.state.connection.wait?.gaveUp).toEqual({ why: "key", found });
      // Tried again by itself, and told nothing then either.
      const tries = way.dialled.length;
      await vi.waitFor(() => expect(way.dialled.length).toBeGreaterThan(tries + 1));
      expect(new Set(way.dialled)).toEqual(new Set(["/key"]));
      expect(there.heard.filter((each) => each !== "/key")).toEqual([]);
      expect(await kept()).toMatchObject({ key: other.key, current: true });

      way.leads.to = other.port;
      expect((await home(runtime, withAda)).id).toBe(listed.id);
      expect((await connected(runtime)).keyFound).toBeUndefined();
      expect(await other.devices()).toHaveLength(1);
    },
  );

  it("#4551: one that shows another key while the app runs keeps its bots, and is sent nothing", async () => {
    const other = await studio();
    const way = road(other.port);
    const { runtime } = await app(way);
    expect(await runtime.connect(await other.link(other.key))).toEqual({ kind: "connected" });
    await until(runtime.client.store, (state) => state.bots.some((bot) => bot.name === "Ada"));
    const another = await engineWithKey();
    way.leads.to = another.port;
    await other.engine.close();
    await stopped(runtime);
    expect(runtime.client.state.bots.map((bot) => bot.name)).toEqual(["Ada"]);
    expect(another.heard).toEqual([]);
  });

  it("#4551: one that goes off after it showed another key is said to be away, as any other", async () => {
    const { way, path } = await saved();
    way.leads.to = (await engineWithKey()).port;
    const { runtime } = await app(way, path);
    const { id } = await stopped(runtime);
    way.leads.to = OFF;
    expect(await home(runtime, (each) => each.keyFound === undefined)).toMatchObject({
      id,
      connected: false,
    });
    expect(runtime.client.state.connection.wait?.gaveUp?.why).not.toBe("key");
  });

  it("#4551: one that shows its key again and speaks another version is said to do that, and no longer to have no key", async () => {
    const other = await engineWithKey((socket) => {
      socket.send(JSON.stringify({ t: "refused", reason: "protocol" }));
      socket.close(1008);
    });
    const path = await savedBefore({
      host: HOST,
      device: { id: "device-1", token: "token-1" },
      name: "studio",
      current: true,
      engineId: "engine-1",
      key: other.key,
    });
    const way = road((await keyless()).port);
    const { runtime } = await app(way, path);
    await stopped(runtime);
    way.leads.to = other.port;
    await until(
      runtime.client.store,
      ({ connection }) => connection.error?.code === "PROTOCOL_MISMATCH",
    );
    expect((await home(runtime, () => true)).keyFound).toBeUndefined();
    expect(runtime.client.state.connection.wait?.gaveUp).toBeUndefined();
  });

  it("#4551: one set up afresh is the one in use once its new code is pasted on its page", async () => {
    const { way, path } = await saved();
    const afresh = await studio();
    // An engine answers at an address only once a code was made for it.
    const link = await afresh.link(afresh.key);
    way.leads.to = afresh.port;
    const { runtime } = await app(way, path);
    const { id } = await stopped(runtime);
    expect(await runtime.connect(link, undefined, id)).toMatchObject({
      kind: "another",
      was: "new",
    });
    expect((await home(runtime, (each) => each.current && each.connected)).id).not.toBe(id);
  });

  it("#4551: a new code pasted on its page names its new key, which is kept in place of the last", async () => {
    const { other, way, path } = await saved();
    // Its key is gone, and a person there made a new one.
    await other.restart(
      (async () => rmSync(join(other.home, "lan"), { recursive: true, force: true }))(),
    );
    await until(other.owner.store, (state) => state.connection.status === "connected");
    const { key } = (await other.owner.call("key.renew", {})) as { key: string };
    expect(key).not.toBe(other.key);
    const { runtime, kept } = await app(way, path);
    const { id } = await stopped(runtime);
    // A code that names no key is held to the one known.
    expect(await runtime.connect(await other.link(), undefined, id)).toMatchObject({ kind: "key" });
    expect(await runtime.connect(await other.link(key), undefined, id)).toEqual({
      kind: "connected",
    });
    expect((await home(runtime, withAda)).id).toBe(id);
    await runtime.written();
    expect(await kept()).toMatchObject({ key });
  });
});

describe("a computer added before the app kept a key", () => {
  it("#4551: a list a released version saved connects as before, with nothing said, and its key is kept once it was let in and showed it", async () => {
    const other = await studio();
    const device = await sessionOn(other, HOST);
    const entry = {
      host: HOST,
      device,
      name: "studio",
      current: true,
      engineId: other.engine.engineId,
    };
    const path = await savedBefore(entry);
    const way = road(other.port);
    const first = await app(way, path);
    expect((await connected(first.runtime)).keyFound).toBeUndefined();
    await home(first.runtime, withAda);
    expect(way.dialled[0]).toBe("/ws");
    await vi.waitFor(async () =>
      expect(await first.kept()).toMatchObject({ ...entry, key: other.key }),
    );
    // Looked for on a connection that says nothing: the first one there goes on.
    expect(way.dialled).toEqual(["/ws", "/key"]);
    expect(await other.devices()).toEqual([expect.objectContaining({ id: device.id })]);
    await first.runtime.stop();

    way.dialled.length = 0;
    const next = await app(way, path);
    await connected(next.runtime);
    expect(way.dialled).toEqual(["/key"]);
  });

  it("#4551: where its address doesn't show the key it goes on as before at every start, and none is kept", async () => {
    const other = await studio();
    const entry = {
      host: HOST,
      device: await sessionOn(other, HOST),
      name: "studio",
      current: true,
      engineId: other.engine.engineId,
    };
    const path = await savedBefore(entry);
    const way = road(await onlyWs(other.port));
    for (const _start of ["first", "second"]) {
      way.dialled.length = 0;
      const { runtime, kept } = await app(way, path);
      await home(runtime, withAda);
      await vi.waitFor(() => expect(way.dialled).toEqual(["/ws", "/key"]));
      await runtime.stop();
      expect((await connected(runtime)).keyFound).toBeUndefined();
      expect(((await kept()) as KeptComputer).key).toBeUndefined();
    }
  });
});

describe("a machine reached over SSH", () => {
  /** The app over `box`, with the machines it keeps at `path`, and each page it dialled. */
  async function overSsh(
    box: Awaited<ReturnType<typeof engineBox>>,
    say: Say,
    path = join(tempDir("kept-"), "machine"),
    open = throughSocket,
  ) {
    const fake = boxTransport(box, say);
    const dialled: string[] = [];
    const runtime = await withMachines({
      computers: await withOtherComputer({
        local: await thisMac(),
        store: sealedComputerStore(join(tempDir("other-"), "other"), fakeBox()),
        open: (url) => new WebSocket(url) as unknown as EngineSocket,
        deviceName: "Studio Mac",
      }),
      transport: fake.transport,
      store: sealedMachineStore(path, fakeBox()),
      pkg: PKG,
      deviceName: "Studio Mac",
      revokeWaitMs: 2_000,
      retryFirstMs: 20,
      quietRetryMs: QUIET_MS,
      open: (socketPath, url) => {
        dialled.push(new URL(url).pathname);
        return open(socketPath, url);
      },
    });
    onTestFinished(() => runtime.close());
    const ended = () =>
      until(runtime.client.store, ({ connection: { machine } }) =>
        machine?.run && machine.run.status !== "running" ? machine.run : undefined,
      );
    return {
      runtime,
      fake,
      dialled,
      path,
      ended,
      kept: () => sealedMachineStore(path, fakeBox()).load(),
    };
  }
  /** One added by a build that checks its key, with a bot there. */
  async function added() {
    const box = await studio();
    const made = await overSsh(box, { key: box.key });
    made.runtime.add("box");
    expect((await made.ended()).status).toBe("done");
    await home(made.runtime, withAda);
    return { box, ...made };
  }

  it("#4551: Add checks the key said over SSH before it sends the code, and keeps it", async () => {
    const { box, dialled, kept } = await added();
    expect(await kept()).toMatchObject({ name: "box", key: box.key });
    expect(new Set(dialled)).toEqual(new Set(["/key"]));
  });

  it("#4551: Add stops at an engine that shows another key than the one said over SSH, with no code sent", async () => {
    const box = await studio();
    const another = await engineWithKey();
    const { runtime, ended, kept } = await overSsh(box, { key: box.key, leadsTo: another.port });
    runtime.add("box");
    const run = await ended();
    expect(run.status).toBe("stopped");
    expect(run.results.connect).toEqual({ state: "key", found: "other" });
    expect(another.heard).toEqual([]);
    expect(await kept()).toBeNull();
  });

  it.each(["other", "none"] as const)(
    "#4551: a machine that shows %s in place of its key isn't sent the sign-in, stays in the list, and connects by itself once it shows its key",
    async (found) => {
      const { box, fake, runtime, dialled, kept } = await added();
      const there = found === "other" ? await engineWithKey() : await keyless();
      fake.say.leadsTo = there.port;
      dialled.length = 0;
      await fake.drop();
      const listed = await stopped(runtime);
      expect(listed.keyFound).toBe(found);
      expect(withAda(listed)).toBe(true);
      const tries = dialled.length;
      await vi.waitFor(() => expect(dialled.length).toBeGreaterThan(tries + 1));
      expect(new Set(dialled)).toEqual(new Set(["/key"]));
      expect(there.heard.filter((each) => each !== "/key")).toEqual([]);
      expect(await kept()).toMatchObject({ key: box.key });

      delete fake.say.leadsTo;
      expect((await connected(runtime)).id).toBe(listed.id);
      expect(await box.devices()).toHaveLength(1);
    },
  );

  it("#4551: a machine whose engine stops after it had no key to show is said to be away, as any other", async () => {
    const { box, runtime } = await added();
    await box.restart(
      (async () => rmSync(join(box.home, "lan"), { recursive: true, force: true }))(),
    );
    const { id } = await stopped(runtime);
    await box.engine.close();
    expect(await home(runtime, (each) => each.keyFound === undefined)).toMatchObject({
      id,
      connected: false,
    });
  });

  it("#4551: Cancel on Connect again leaves a machine that didn't show its key tried by itself, as before the press", async () => {
    const { box, fake, runtime } = await added();
    fake.say.leadsTo = (await engineWithKey()).port;
    await fake.drop();
    const { id } = await stopped(runtime);
    const forward = Promise.withResolvers<void>();
    fake.say.hold = forward.promise;
    expect(runtime.connectAgain(id)).toEqual({ state: "started" });
    runtime.cancelConnectAgain(id);
    forward.resolve();
    await cancelled(runtime);
    delete fake.say.leadsTo;
    expect((await connected(runtime)).id).toBe(id);
    expect(await box.devices()).toHaveLength(1);
  });

  /** Once Connect again was cancelled there, and what the app does by itself from then on is set. */
  const cancelled = async ({ client }: Awaited<ReturnType<typeof overSsh>>["runtime"]) => {
    await until(
      client.store,
      ({ connection: { machine } }) => machine?.run?.again && machine.run.status === "stopped",
    );
    await new Promise((resolve) => setImmediate(resolve));
  };

  it("#4551: Cancel while Tailscale's check waits brings no try by itself, and so no other check", async () => {
    const { fake, runtime } = await added();
    fake.say.leadsTo = (await engineWithKey()).port;
    await fake.drop();
    const { id } = await stopped(runtime);
    fake.say.check = {
      link: "https://login.tailscale.com/a/1a2b3c4d5e6f",
      answered: new Promise(() => {}),
    };
    // Again too, where the check of the last press is no longer shown.
    for (const _press of ["first", "second"]) {
      expect(runtime.connectAgain(id)).toEqual({ state: "started" });
      await until(
        runtime.client.store,
        ({ connection: { machine } }) => machine?.check?.state === "waiting",
      );
      runtime.cancelConnectAgain(id);
      await cancelled(runtime);
      expect(runtime.tries(id)?.goOn).toBe(false);
    }
  });

  it("#4551: Cancel on Connect again leaves a machine whose forward is up tried through that forward alone", async () => {
    const { box, fake, runtime } = await added();
    const lan = join(box.home, "lan");
    await box.restart((async () => renameSync(lan, `${lan}-away`))());
    const { id } = await stopped(runtime);
    expect(runtime.connectAgain(id)).toEqual({ state: "started" });
    runtime.cancelConnectAgain(id);
    await cancelled(runtime);
    expect(runtime.tries(id)?.goOn).toBe(false);
    const forwards = fake.forwards.length;
    await box.restart(
      (async () => {
        rmSync(lan, { recursive: true, force: true });
        renameSync(`${lan}-away`, lan);
      })(),
    );
    expect((await connected(runtime)).id).toBe(id);
    expect(fake.forwards).toHaveLength(forwards);
  });

  /** The engine there makes a new key: `say` says it from then on. */
  async function newKey({ box, fake, runtime }: Awaited<ReturnType<typeof added>>) {
    await box.restart(
      (async () => rmSync(join(box.home, "lan"), { recursive: true, force: true }))(),
    );
    expect((await stopped(runtime)).keyFound).toBe("none");
    await until(box.owner.store, (state) => state.connection.status === "connected");
    const { key } = (await box.owner.call("key.renew", {})) as { key: string };
    const { id } = await home(runtime, (each) => each.keyFound === "other");
    fake.say.key = key;
    return { id, key };
  }
  /** Each connection to it goes on to `box`'s engine; `heard`, all that was said on them. */
  const inFrontOf = (box: Awaited<ReturnType<typeof studio>>) => {
    const ways = new WeakMap<WebSocket, { far: WebSocket; early: string[] }>();
    return engineWithKey((near, said) => {
      let way = ways.get(near);
      if (way === undefined) {
        const far = new WebSocket(`ws://127.0.0.1:${box.port}/ws`);
        const early: string[] = [];
        ways.set(near, (way = { far, early }));
        far.on("open", () => early.splice(0).forEach((each) => far.send(each)));
        far.on("message", (data) => near.send(String(data)));
        far.on("error", () => {}).on("close", () => near.close());
        near.on("close", () => far.terminate());
      }
      if (way.far.readyState === WebSocket.OPEN) way.far.send(said);
      else way.early.push(said);
    });
  };

  it("#5462: Connect again signs in anew on a computer whose Clawtrate has a new key, in the same place in the list, and its earlier device is removed there", async () => {
    const made = await added();
    const { box, runtime, ended, kept } = made;
    const before = (await kept())!.device.id;
    const { id, key } = await newKey(made);
    expect(runtime.connectAgain(id)).toEqual({ state: "started" });
    expect((await home(runtime, (each) => each.connected && withAda(each))).id).toBe(id);
    expect((await ended()).status).toBe("done");
    await vi.waitFor(async () => expect(await box.devices()).toHaveLength(1));
    expect((await box.devices())[0]!.id).not.toBe(before);
    await vi.waitFor(async () => {
      const now = (await kept())!;
      expect(now).toMatchObject({ name: "box", key, id, current: true });
      expect(now.toEnd).toBeUndefined();
      expect([now.device.id]).toEqual((await box.devices()).map((each) => each.id));
    });
  });

  it("#5462: Connect again with another engine signs in anew with the new code, and leaves the first engine as it was", async () => {
    const { box, fake, runtime, kept } = await added();
    const { device } = (await kept())!;
    const copy = join(tempDir("copy-"), "home");
    await box.restart((async () => cpSync(box.home, copy, { recursive: true }))());
    await connected(runtime);
    const other = await studio(copy);
    expect(other.engine.engineId).toBe(box.engine.engineId);
    await other.owner.call("device.revoke", { deviceId: device.id });
    const there = await inFrontOf(other);
    fake.say.leadsTo = there.port;
    fake.say.key = there.key;
    await fake.drop();
    const { id } = await stopped(runtime);
    expect(there.heard).toEqual([]);

    fake.say.owner = other.owner;
    expect(runtime.connectAgain(id)).toEqual({ state: "started" });
    await connected(runtime);
    await vi.waitFor(async () => {
      expect(await kept()).toMatchObject({ id, key: there.key });
      expect((await kept())!.toEnd).toBeUndefined();
    });
    const heard = there.heard.join("\n");
    expect(heard).toContain(fake.codes.at(-1));
    expect(heard).not.toContain(device.token);
    expect(heard).not.toContain(device.id);
    expect(await box.devices()).toEqual([expect.objectContaining({ id: device.id })]);
    expect(await other.devices()).toHaveLength(1);
  });

  it("#5462: a start of the app and a removal use the sign-in only with the engine whose key is kept", async () => {
    const { box, fake, runtime, path } = await added();
    await runtime.close();
    const there = await engineWithKey();
    const next = await overSsh(box, { ...fake.say, key: there.key, leadsTo: there.port }, path);
    const { id } = await stopped(next.runtime);
    await next.runtime.remove(id);
    expect(there.heard).toEqual([]);
    expect(await box.devices()).toHaveLength(1);
  });

  it("#5462: an earlier device that wasn't removed yet when the app quit is removed at its next start", async () => {
    const { box, fake, runtime, path, kept } = await added();
    await runtime.close();
    const saved = (await kept())!;
    const earlier = await sessionOn(box, null);
    const toEnd = [earlier.id, "device-elsewhere"];
    await sealedMachineStore(path, fakeBox()).save({ ...saved, toEnd });
    const next = await overSsh(box, fake.say, path);
    await connected(next.runtime);
    await vi.waitFor(async () => expect((await next.kept())!.toEnd).toBeUndefined());
    expect(await box.devices()).toEqual([expect.objectContaining({ id: saved.device.id })]);
  });

  it("#5462: Connect again to another engine is said once, and the mark as the owner's own is offered again", async () => {
    const made = await added();
    const { box, runtime, kept } = made;
    const marks = ownMarkHost(() => runtime.devicesOn());
    const code = await marks.code(() => true);
    if (code.kind !== "made") throw new Error("no code");
    const { device } = (await kept())!;
    await box.owner.call("device.owner.set", {
      ...{ deviceId: device.id, ownerDevice: true, code: code.code },
    });
    expect(await marks.read(() => true)).toEqual({ kind: "mine" });
    const { id } = await newKey(made);
    expect(runtime.client.state.newEngine).toBeUndefined();
    runtime.connectAgain(id);
    const said = await until(runtime.client.store, (state) => state.newEngine);
    expect(said).toEqual({ id: expect.any(String), name: "box" });
    await connected(runtime);
    expect(await marks.read(() => true)).toEqual({ kind: "offered", by: "terminal" });
    const session = runtime.session({});
    await session.apply({ type: "dismissNewEngine", id: said.id });
    session.dispose();
    expect(runtime.client.state.newEngine).toBeUndefined();
  });

  it("#5412: Connect again to another engine puts away how the earlier engine's update over SSH ended", async () => {
    const made = await added();
    const { box, fake, runtime } = made;
    fake.say.update = Promise.resolve({ refused: "not-running" });
    const { id: homeId } = await connected(runtime);
    await until(runtime.client.store, chatsReadNow);
    runtime.updateEngine(homeId, false);
    const card = { phase: "failed", reason: "not-running", ssh: "ran" };
    await until(runtime.client.store, ({ engineUpdate }) => engineUpdate?.phase === "failed");
    const { id } = await newKey(made);
    expect(runtime.client.state.engineUpdate).toMatchObject(card);
    runtime.connectAgain(id);
    await connected(runtime);
    // On the version the earlier one ran.
    const { connection, engineUpdate } = runtime.client.state;
    expect(connection.serverVersion).toBe(box.owner.state.connection.serverVersion);
    expect(engineUpdate).toBeUndefined();
  });

  it("#5589: a link of another engine there puts away how the earlier one's update ended, also with no key kept for that one", async () => {
    const box = await studio();
    // As an engine from before keys.
    let shows = false;
    const { runtime, fake, ended, kept } = await overSsh(box, {}, undefined, (path, url) =>
      throughSocket(path, url.endsWith("/key") && !shows ? `${url}-none` : url),
    );
    runtime.add("box");
    expect((await ended()).status).toBe("done");
    const { id } = await connected(runtime);
    fake.say.update = Promise.resolve({ refused: "not-running" });
    await until(runtime.client.store, chatsReadNow);
    runtime.updateEngine(id, false);
    await until(runtime.client.store, ({ engineUpdate }) => engineUpdate?.phase === "failed");
    expect((await kept())!.key).toBeUndefined();

    const other = await studio();
    shows = true;
    fake.say.engineId = other.engine.engineId;
    fake.say.port = fake.say.leadsTo = other.port;
    const { code } = (await other.owner.call("device.code.create", { host: null })) as {
      code: string;
    };
    const link = engineLink(`127.0.0.1:${other.port}`, code, undefined, other.key);
    expect(await runtime.connect(link, undefined, id)).toEqual({ kind: "connected" });
    const { connection, engineUpdate } = runtime.client.state;
    expect(connection.gatewayId).toBe(other.engine.engineId);
    expect(connection.serverVersion).toBe(box.owner.state.connection.serverVersion);
    expect(engineUpdate).toBeUndefined();
  });

  it("#5462: a machine kept without a key has one once it is connected, though its engine says nothing more", async () => {
    const box = await studio();
    const entry = {
      name: "box",
      device: await sessionOn(box, null),
      current: true,
      engineId: box.engine.engineId,
    };
    /** After its welcome, nothing it says comes through. */
    const quiet = (socketPath: string, url: string) => {
      const socket = throughSocket(socketPath, url);
      if (!url.endsWith("/ws")) return socket;
      let welcomed = false;
      const ws = socket as unknown as WebSocket;
      const emit = ws.emit.bind(ws);
      ws.emit = (event: string | symbol, ...given: unknown[]) => {
        if (event === "message" && welcomed) return true;
        welcomed ||= event === "message";
        return emit(event, ...given);
      };
      return socket;
    };
    const { runtime, kept } = await overSsh(box, {}, await savedBefore(entry), quiet);
    await until(runtime.client.store, ({ connection }) => connection.status === "connected");
    await vi.waitFor(async () => expect(await kept()).toMatchObject({ key: box.key }));
  });

  it("#4146: a machine kept without a key isn't known by the one its connection says, until it has shown it", async () => {
    const box = await studio();
    const entry = {
      name: "box",
      device: await sessionOn(box, null),
      current: true,
      engineId: box.engine.engineId,
    };
    /** Asked to show its key, nothing there does. */
    const hides = (socketPath: string, url: string) =>
      throughSocket(socketPath, url.replace(/\/key$/, "/nothing"));
    const { runtime, kept } = await overSsh(box, {}, await savedBefore(entry), hides);
    await until(runtime.client.store, ({ connection }) => connection.status === "connected");
    const on = runtime.devicesOn()!;
    expect(on.client.engineKey).toBe(box.key);
    // So no password for it is asked for either (`ownMarkHost`).
    expect(on.ssh).toEqual({ homeId: expect.any(String), name: "box" });
    expect(await kept()).not.toHaveProperty("key");
  });

  it("#4551: a machine a released version saved connects as before, with nothing said, and its key is kept once it was let in and showed it", async () => {
    const box = await studio();
    const entry = {
      name: "box",
      device: await sessionOn(box, null),
      current: true,
      engineId: box.engine.engineId,
    };
    const { runtime, dialled, kept } = await overSsh(box, {}, await savedBefore(entry));
    expect((await connected(runtime)).keyFound).toBeUndefined();
    await home(runtime, withAda);
    await vi.waitFor(async () => expect(await kept()).toMatchObject({ ...entry, key: box.key }));
    expect(dialled).toEqual(["/ws", "/key"]);
  });
});
