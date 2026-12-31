// One engine per Mac (#4124): how the app finds the engine already running in the background on this
// Mac and joins it, over real engines in this process with the scripted agent. Every folder here is
// a test's own: nothing looks for the background engine of the Mac the tests run on.
import { ScriptedAgent } from "@clawtrate/agents";
import {
  letInWay,
  type BackgroundEngineDrawn,
  type BridgeCommand,
  type ClawtrateState,
} from "@clawtrate/core";
import type { SecretBox } from "@clawtrate/core/node";
import { JOIN_WAIT_MS, startEngine, UNCLAIMED_SESSION_MS, type LanSetUp } from "@clawtrate/engine";
import { askControlWithin, controlPath } from "@clawtrate/engine/control";
import {
  createEngineClient,
  engineLink,
  EngineRefusal,
  parseEngineLink,
  type EngineClient,
  type EngineSocket,
} from "@clawtrate/engine-client";
import { KEY_GONE, KEY_UNREADABLE } from "@clawtrate/engine/key-words";
import { lanPortTaken } from "@clawtrate/engine/wire";
import type { Transport } from "@clawtrate/machines";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TLSSocket } from "node:tls";
import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { pinOf } from "../../../packages/engine/src/lan/key.ts";
import { migrateTo } from "../../../packages/engine/src/schema.ts";
import {
  freePort as portOfItsOwn,
  heldAfter,
  manualClock,
} from "../../../packages/engine/test/socket.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { answerOtherComputerCommand } from "../src/main/other-computer-commands.ts";
import { installService, standInProgram } from "./background-program.ts";
import {
  answering,
  byAccount,
  boxTransport,
  engineBox,
  PKG,
  closesAfter,
  doorCode,
  hadDevice,
  heldWaits,
  tellsOfWait,
} from "./machines/engine-box.ts";
import { JOINS_THIS_MAC, joinsThisMac } from "../src/engine/mode.ts";
import { onBackgroundEngine } from "../src/fixture/background-engine.ts";
import {
  idOf,
  RENAMED,
  sealedComputerStore,
  withOtherComputer,
  YES_WAIT_MS,
  type KeptComputer,
} from "../src/host/other-computer.ts";
import { sealedMachineStore, withMachines } from "../src/host/machines.ts";
import { startHostRuntime } from "../src/host/runtime.ts";
import { dialSameComputer, runsBeside } from "../src/host/same-computer.ts";
import {
  holdsNothing,
  joinNotes,
  openThisMac,
  type ThisMac,
  type ThisMacHooks,
  type ThisMacOptions,
} from "../src/host/this-mac.ts";
import {
  answerBackgroundEngineCommand,
  isBackgroundEngineCommand,
  type BackgroundEngineCommand,
} from "../src/main/background-engine-commands.ts";
import { backgroundBots, caughtUp } from "../src/main/menu-bar.ts";
import { createSendsGoing } from "../src/main/sends-going.ts";
import { restartHeld } from "../src/main/update/idle-install.ts";

const SECRET = "owner-secret-6c1f-4a2b-9d0e-7b3a-11ce";
const SRC = fileURLToPath(new URL("../src", import.meta.url));
const agents = () =>
  new Map([["codex", new ScriptedAgent({ turns: [[{ type: "say", pieces: ["Hi"] }]] })]]);
const dial = (url: string, host?: string) =>
  new WebSocket(url, host === undefined ? {} : { headers: { host } }) as unknown as EngineSocket;

/** What the screen drew when the person pressed: what the windows were told. */
const drawn = (here: ThisMac): BackgroundEngineDrawn => {
  const { state, offer, app } = here.shown()!;
  return { state, app, ...(offer !== undefined && { offer }) };
};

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
const connected = (client: { store: EngineClient["store"] }) =>
  until(client.store, (state) => state.connection.status === "connected");

/** The folders of one Mac: its background engine's, and the app's own. */
function mac() {
  const run = tempDir("tm-");
  return {
    run,
    home: join(run, "h"),
    own: join(run, "own"),
    notes: join(run, "notes"),
    kept: join(run, "kept"),
    /** A made-up home folder of the person's, never the real one. */
    person: join(run, "person"),
  };
}
type Mac = ReturnType<typeof mac>;

/**
 * An engine in `home` as `serve` runs it, with its control socket, and its owner's client; or, with
 * `app`, as the app runs its own, without one. Its sharing is on, as Add a computer leaves it, unless
 * `shares` is false.
 */
async function background(
  home: string,
  {
    app = false,
    shares = !app,
    ...more
  }: Partial<Parameters<typeof startEngine>[0]> & { app?: boolean; shares?: boolean } = {},
) {
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: agents(),
    env: {},
    computer: { host: "studio", os: "macOS 26.1", arch: "arm64" },
    ...(app ? {} : { control: { platform: process.platform } }),
    // The port it keeps for a paired device is one no other test's server is given meanwhile.
    ...(!existsSync(join(home, "record.sqlite")) && { port: await portOfItsOwn() }),
    ...more,
  });
  const owner = createEngineClient({ credential: SECRET, open: dial });
  const close = async () => {
    owner.stop();
    await engine.close();
  };
  onTestFinished(close);
  void owner.connect({ url: `ws://127.0.0.1:${engine.port}/ws` });
  await connected(owner);
  // Making a code is what turns it on.
  if (shares) await owner.call("device.code.create", {});
  const devices = async () =>
    (await owner.read("devices.list", {})) as {
      id: string;
      name: string;
      ownerDevice?: true;
    }[];
  return { engine, owner, devices, close, port: engine.port };
}

/** The Wi-Fi, which is this computer alone, with nothing published. */
const wifi: LanSetUp = {
  bonjour: {
    publish: async (service) => ({ hostname: () => service.name, end: async () => {} }),
    close: async () => {},
  },
  addresses: () => ["127.0.0.1"],
  bindHost: "127.0.0.1",
  firstPort: 0,
};

const createBot = (owner: EngineClient, name: string) =>
  owner.command("bot.create", { name, job: "Keeps the garden.", agent: "codex" });

/** What answers on a control socket in place of an engine: `null` never answers. */
async function standIn(home: string, answer: (request: string) => unknown) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const asked: string[] = [];
  /** The same, each as it was written. */
  const lines: string[] = [];
  const server = createServer((socket) => {
    socket.on("error", () => {});
    socket.once("data", (data) => {
      const { request } = JSON.parse(String(data)) as { request: string };
      asked.push(request);
      lines.push(String(data));
      const said = answer(request);
      if (said !== null) socket.end(typeof said === "string" ? said : `${JSON.stringify(said)}\n`);
    });
    onTestFinished(() => void socket.destroy());
  });
  await new Promise<void>((resolve) => server.listen(controlPath(home), resolve));
  const close = () => new Promise<void>((resolve) => server.close(() => resolve()));
  onTestFinished(async () => {
    if (server.listening) await close();
  });
  return { asked, lines, close };
}

/**
 * A listener at a port: what it received, and how many connected. It answers each hello as an
 * engine that let the device go does.
 */
async function listenerAt(port: number) {
  const received: string[] = [];
  let came = 0;
  const server = new WebSocketServer({ host: "127.0.0.1", port });
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  server.on("connection", (socket) => {
    came += 1;
    socket.on("error", () => {});
    socket.on("message", (data) => {
      received.push(String(data));
      socket.send(JSON.stringify({ t: "refused", reason: "credential" }));
      socket.close();
    });
  });
  const close = () =>
    new Promise<void>((resolve) => {
      for (const socket of server.clients) socket.terminate();
      server.close(() => resolve());
    });
  onTestFinished(close);
  return { received, came: () => came, close };
}

/**
 * One start of the app, as a new process makes it: only what is on disk is known from before.
 * `open` stands in for the socket under the check of `dialSameComputer`.
 */
async function start(
  at: Mac,
  more: Partial<Omit<ThisMacOptions, "open">> & { open?: typeof dial } = {},
) {
  const dialled: string[] = [];
  const { open: under = dial, ...rest } = more;
  const open = dialSameComputer({
    home: more.home ?? at.home,
    open: (url, host) => {
      dialled.push(url);
      return under(url, host);
    },
  });
  const here = await openThisMac({
    home: at.home,
    personHome: at.person,
    own: at.own,
    notes: at.notes,
    store: sealedComputerStore(at.kept, fakeBox()),
    secure: async () => true,
    open,
    // No test asks a real shell.
    loginShell: async () => ({}),
    deviceName: "Studio Mac",
    version: "0.2.0",
    // One without Login Items' switches, whatever the test runs on.
    system: "21.0.0",
    retryFirstMs: 20,
    ...rest,
  });
  onTestFinished(() => here.engine?.stop());
  const runtime = await here.engine?.started;
  return {
    here,
    open,
    dialled,
    client: runtime?.client as EngineClient | undefined,
    quit: async () => here.engine?.stop(),
  };
}

/** The computers in what a store loaded. */
const listedOf = (kept: Awaited<ReturnType<ThisMac["store"]["load"]>>): KeptComputer[] =>
  kept === null ? [] : [kept, ...(kept.others ?? [])];

/** The computers a new start would read from the sealed file. */
async function keptAt(at: Mac): Promise<KeptComputer[]> {
  const kept = await sealedComputerStore(at.kept, fakeBox()).load();
  if (kept === null) return [];
  const { others = [], ...first } = kept;
  return [first, ...others];
}

/** The app's own engine, holding a bot, stopped again. */
async function ownWithABot(at: Mac) {
  const { owner, close } = await background(at.own, { app: true });
  await createBot(owner, "Mia");
  await close();
}

/** The app on its own engine, with the other computers beside it, as the main process puts it. */
async function withOwn(
  at: Mac,
  { here, open }: Awaited<ReturnType<typeof start>>,
  more: Partial<Parameters<typeof withOtherComputer>[0]> = {},
) {
  const local = await startHostRuntime({
    kind: "desktop",
    displayName: "Clawtrate Desktop",
    version: "0.2.0",
    engine: { home: at.own, agents: agents(), env: {} },
  });
  const runtime = await withOtherComputer({
    local,
    store: here.store,
    open,
    deviceName: "Studio Mac",
    left: here.left,
    revokeWaitMs: 2_000,
    ...more,
  });
  const quit = async () => {
    runtime.client.stop();
    // As the app's own quit: a folder removed under its last save can stay.
    await runtime.written();
    await local.stop();
  };
  onTestFinished(quit);
  return { runtime, quit };
}

/** The app with only this Mac's background bots: its one client, with no computer in use beside. */
async function onlyThose(at: Mac, app: Awaited<ReturnType<typeof start>>) {
  await connected(app.client!);
  const { runtime } = await withOwn(at, app, {
    local: {
      client: app.client!,
      joined: { engineId: app.here.engineId, device: () => null, computer: () => "this Mac" },
    } as unknown as Parameters<typeof withOtherComputer>[0]["local"],
  });
  return runtime;
}

/**
 * Adds the engine at `port` with a typed code for `name`, one of this Mac's own, as a person does in
 * an app that doesn't look for it; then quits. The session is for that one address.
 */
async function typed(
  at: Mac,
  { owner, port }: Pick<Awaited<ReturnType<typeof background>>, "owner" | "port">,
  name = "127.0.0.1",
) {
  const opened = await start(at, { home: join(at.run, "none") });
  const app = await withOwn(at, {
    ...opened,
    open: dialSameComputer({ home: at.home, open: dial }),
  });
  const host = `${name}:${port}`;
  const { code } = (await owner.call("device.code.create", { host })) as { code: string };
  expect(await app.runtime.connect(engineLink(host, code))).toEqual({ kind: "connected" });
  await app.quit();
  return host;
}

/** The client of the one computer listed beside the app's own engine. */
function listedClient({ runtime }: Awaited<ReturnType<typeof withOwn>>): EngineClient {
  const listed = [...runtime.homeClients().values()].filter((client) => client !== runtime.local);
  expect(listed).toHaveLength(1);
  return listed[0]!;
}

/** The next try of `client` that ends without getting in, one asked for now if none is under way. */
async function failedTry(client: EngineClient) {
  client.retry();
  await until(client.store, ({ connection }) => connection.status !== "connecting");
  expect(client.state.connection.status).toBe("reconnecting");
}

/** Everything in a folder, by its path in it, with its bytes and when it last changed. */
function everything(folder: string): Record<string, unknown> {
  const found: Record<string, unknown> = {};
  const visit = (path: string) => {
    const stat = lstatSync(path);
    found[relative(folder, path)] = [stat.mode, stat.mtimeMs, stat.ctimeMs, stat.ino];
    if (stat.isDirectory()) for (const name of readdirSync(path)) visit(join(path, name));
    else if (stat.isFile() && (stat.mode & 0o400) !== 0)
      found[`${relative(folder, path)} bytes`] = readFileSync(path).toString("base64");
  };
  if (existsSync(folder)) visit(folder);
  return found;
}

const sources = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? sources(join(folder, entry.name))
      : /\.tsx?$/.test(entry.name)
        ? [join(folder, entry.name)]
        : [],
  );

describe("who may look for this Mac's background engine", () => {
  it("#4124: no test or development launch looks for this Mac's background engine, even switched on", () => {
    for (const launch of ["refused", "windows", "sandbox"] as const)
      for (const platform of ["darwin", "linux", "win32"] as const)
        expect(joinsThisMac(true, launch, platform), launch).toBe(false);
    // A person's own launch does, on a Mac alone.
    expect(joinsThisMac(true, "production", "linux")).toBe(false);
    expect(joinsThisMac(true, "production", "win32")).toBe(false);
    expect(joinsThisMac(true, "production", "darwin")).toBe(true);
    // And nothing else in the app names that folder, or opens the look at one.
    const naming = (words: RegExp) =>
      sources(SRC)
        .filter((file) => words.test(readFileSync(file, "utf8")))
        .map((file) => relative(SRC, file));
    expect(naming(/defaultServeHome\(|"\.clawtrate-engine"/)).toEqual([join("engine", "mode.ts")]);
    expect(naming(/\bopenThisMac\(\{/)).toEqual([join("main", "index.ts")]);
  });

  it("#4124: looking for it is off in every build", () => {
    expect(JOINS_THIS_MAC).toBe(false);
    expect(joinsThisMac(JOINS_THIS_MAC, "production", "darwin")).toBe(false);
  });
});

describe("joining this Mac's background engine", () => {
  it("#6058: only removals retried on this Mac's current listener belong on its page", async () => {
    const at = mac();
    const { engine, port } = await background(at.home);
    const { here, open, client } = await start(at);
    await connected(client!);
    const computers = await withOtherComputer({
      local: await here.engine!.started,
      store: here.store,
      open,
      deviceName: "Studio Mac",
      background: here,
    });
    onTestFinished(() => computers.client.stop());
    const match = (via?: string) => computers.removalHome(engine.engineId, client!.engineKey!, via);
    const { botHomeId } = computers.client.state;
    expect(botHomeId).toBeTruthy();
    expect(match()).toBe(botHomeId);
    expect(match("lan")).toBeUndefined();
    for (const host of ["127.0.0.1", "localhost", "[::1]"]) {
      expect(match(`ws://${host}:${port}/ws`)).toBe(botHomeId);
      expect(match(`ws://${host}:1/ws`)).toBeUndefined();
    }
  });

  it("#4124: the app opens on the bots that live there, with no code typed and no engine of its own", async () => {
    const at = mac();
    const { owner, devices } = await background(at.home);
    await createBot(owner, "Ada");
    const { here, client } = await start(at);
    expect(here.status()).toMatchObject({ engine: { state: "open" }, joined: true, offer: null });
    await until(client!.store, (state) => state.bots.some((bot) => bot.name === "Ada"));
    expect(await devices()).toMatchObject([{ name: "Studio Mac" }]);
    expect(existsSync(at.own)).toBe(false);
    // It is This Mac here, so it isn't listed among the other computers as well.
    expect(await here.store.load()).toBeNull();
    expect(await keptAt(at)).toHaveLength(1);
    // The note of it holds nothing secret.
    const [note] = readdirSync(at.notes);
    const said = readFileSync(join(at.notes, note!), "utf8");
    expect(JSON.parse(said)).toEqual({
      at: expect.any(Number),
      session: "joined",
      device: (await devices())[0]!.id,
    });
    expect(readFileSync(at.kept, "utf8")).not.toContain((await keptAt(at))[0]!.device.token);
  });

  it("#4124: the joined app is an ordinary device: never marked the person's own, never the owner", async () => {
    const at = mac();
    const { devices } = await background(at.home);
    const sent: string[] = [];
    const { client } = await start(at, {
      open: (url) => {
        const socket = dial(url);
        const send = socket.send.bind(socket);
        socket.send = (data) => {
          sent.push(String(data));
          send(data);
        };
        return socket;
      },
    });
    await connected(client!);
    const [device] = await devices();
    expect(device).not.toHaveProperty("ownerDevice");
    expect(sent.length).toBeGreaterThan(1);
    for (const frame of sent) expect(frame).not.toMatch(/owner/i);
    // What only an owner may do is refused, the mark itself included.
    await expect(
      client!.call("device.owner.set", { deviceId: device!.id, ownerDevice: true }),
    ).rejects.toThrow("not allowed");
    await expect(client!.call("sharing.off", {})).rejects.toThrow("not allowed");
    expect((await devices())[0]).not.toHaveProperty("ownerDevice");
  });

  it("#4325 #4730 #4176 #5153: the joined app tells the engine it lists the files a bot asks to send, reads the mark on its notes and shows an email's files and a draft", async () => {
    const at = mac();
    await background(at.home);
    const said: unknown[] = [];
    const { client } = await start(at, {
      open: (url) => {
        const socket = dial(url);
        const send = socket.send.bind(socket);
        socket.send = (data) => {
          const { kind, payload } = JSON.parse(String(data));
          if (kind === "connection.understands")
            said.push([
              payload.files,
              payload.progress,
              payload.mailFiles,
              payload.t3Code,
              payload.drafts,
              payload.limitIn,
            ]);
          send(data);
        };
        return socket;
      },
    });
    await connected(client!);
    expect(said.at(-1)).toEqual([true, true, true, true, true, true]);
  });

  it("#4124: ten starts leave one device", async () => {
    const at = mac();
    const { devices } = await background(at.home);
    for (let n = 0; n < 10; n += 1) {
      const { here, client, quit } = await start(at);
      await connected(client!);
      expect(here.status(), `start ${n + 1}`).toMatchObject({ joined: true, offer: null });
      expect(await devices(), `start ${n + 1}`).toHaveLength(1);
      await quit();
    }
    expect(await keptAt(at)).toHaveLength(1);
  });

  it("#4124: ten starts of an app with bots of its own leave one device, listed beside them", async () => {
    const at = mac();
    await ownWithABot(at);
    const { devices } = await background(at.home);
    for (let n = 0; n < 10; n += 1) {
      const { here } = await start(at);
      expect(here.engine).toBeNull();
      expect(here.status()).toMatchObject({ joined: true, offer: null });
      expect(await here.store.load()).toMatchObject({ device: { id: (await devices())[0]!.id } });
      expect(await devices(), `start ${n + 1}`).toHaveLength(1);
    }
  });

  it("#4124: two starts at almost the same time leave one device, and the next start has it", async () => {
    const at = mac();
    const { devices } = await background(at.home);
    const both = await Promise.all([start(at), start(at)]);
    expect(both.filter(({ here }) => here.status().joined)).toHaveLength(1);
    expect(await devices()).toHaveLength(1);
    for (const { quit } of both) await quit();
    const { here, client } = await start(at);
    await connected(client!);
    expect(here.status()).toMatchObject({ joined: true, offer: null });
    expect(await devices()).toHaveLength(1);
  });

  it("#4124: a session the person made with a typed code is used, not a second one", async () => {
    const at = mac();
    await ownWithABot(at);
    const { devices, ...engine } = await background(at.home);
    await typed(at, engine);
    const { here } = await start(at);
    expect(here.status()).toMatchObject({ joined: true, offer: null });
    expect(await devices()).toHaveLength(1);
  });

  it("#4124: a computer added with a typed code shows once while its engine is still starting", async () => {
    const at = mac();
    const { owner, close, port } = await background(at.home);
    await typed(at, { owner, port });
    await close();
    expect(holdsNothing(at.own)).toBe(true);
    expect(existsSync(at.notes)).toBe(false);
    /** How many times a start shows it: as This Mac, and in the list. */
    const shown = async ({ here }: Awaited<ReturnType<typeof start>>) =>
      Number(here.engine !== null) + Number((await here.store.load()) !== null);
    const starting = await standIn(at.home, () => ({ ok: false, reason: "settling" }));
    const next = await start(at);
    expect(await shown(next)).toBe(1);
    // Listed beside the app's own engine, it gets in by itself once it is open.
    const beside = await withOwn(at, next);
    await failedTry(listedClient(beside));
    await starting.close();
    const again = await background(at.home, { port });
    listedClient(beside).retry();
    await connected(listedClient(beside));
    expect(await again.devices()).toHaveLength(1);
    await beside.quit();
    // From the next start it is This Mac, and no longer in the list.
    const last = await start(at);
    await connected(last.client!);
    expect(await shown(last)).toBe(1);
    expect(await again.devices()).toHaveLength(1);
  });

  it("#4124: an engine the person added by another address is left as it is", async () => {
    const at = mac();
    const { engine, devices } = await background(at.home);
    const elsewhere: KeptComputer = {
      host: "studio.example.com",
      device: { id: "d-1", token: "token" },
      name: null,
      current: true,
      engineId: engine.engineId,
    };
    await sealedComputerStore(at.kept, fakeBox()).save(elsewhere);
    const { here } = await start(at);
    expect(here.engine).toBeNull();
    expect(here.status()).toMatchObject({ joined: false, offer: "added-elsewhere" });
    expect(await devices()).toEqual([]);
    expect(await keptAt(at)).toEqual([elsewhere]);
  });
});

describe("where the app says it runs", () => {
  /** A dial that keeps, for each socket, its address and every frame the app sent on it. */
  function recorder() {
    const sockets: { url: string; sent: Record<string, unknown>[] }[] = [];
    const open = (url: string, host?: string) => {
      const socket = dial(url, host);
      const seen = { url, sent: [] as Record<string, unknown>[] };
      sockets.push(seen);
      const send = socket.send.bind(socket);
      socket.send = (data) => {
        seen.sent.push(JSON.parse(String(data)) as Record<string, unknown>);
        send(data);
      };
      return socket;
    };
    /** Each `device.here` the app said on the sockets to `port`. */
    const said = (port: number) =>
      sockets
        .filter(({ url }) => url.includes(`:${port}/`))
        .flatMap(({ sent }) => sent.filter((frame) => frame.kind === "device.here"))
        .map((frame) => (frame.payload as { here: boolean }).here);
    return { sockets, open, said };
  }

  it("#4124: on this Mac's own engine: here, in the hello it joins in and after a later welcome", async () => {
    const at = mac();
    await background(at.home);
    const first = recorder();
    const joined = await start(at, { open: first.open });
    await connected(joined.client!);
    const [pairing] = first.sockets.filter(
      ({ sent }) => sent[0] !== undefined && "pair" in sent[0],
    );
    expect(pairing!.sent[0]).toMatchObject({ waits: true, here: true });
    await joined.quit();

    const later = recorder();
    const { client } = await start(at, { open: later.open });
    await connected(client!);
    await vi.waitFor(() =>
      expect(later.sockets.flatMap(({ sent }) => sent)).toContainEqual({
        t: "call",
        id: "device-here",
        kind: "device.here",
        payload: { here: true },
      }),
    );
    for (const { sent } of later.sockets) {
      expect(sent.filter((frame) => frame.kind === "device.here")).not.toContainEqual(
        expect.objectContaining({ payload: { here: false } }),
      );
      if (sent[0]?.t === "hello") expect(Object.keys(sent[0])).not.toContain("here");
    }
  });

  /** The app, which doesn't look for this Mac's engine, given a setup code of `there`'s for `name`. */
  async function codeFor(
    at: Mac,
    there: Awaited<ReturnType<typeof background>>,
    name: string,
    lookMs?: number,
  ) {
    const opened = await start(at, { home: join(at.run, "none") });
    const seen = recorder();
    const look = runsBeside({ home: at.home, ...(lookMs !== undefined && { lookMs }) });
    const looks: Promise<boolean | undefined>[] = [];
    const hosts: (string | undefined)[] = [];
    // Every name leads to this computer: the engines on it stand in for ones on several.
    const app = await withOwn(
      at,
      {
        ...opened,
        open: (url) => seen.open(`ws://127.0.0.1:${there.port}/ws`, new URL(url).host),
      },
      {
        runsHere: (engineId, url) => {
          const told = look(engineId, url);
          looks.push(told);
          hosts.push(url && new URL(url).host);
          return told;
        },
      },
    );
    const host = `${name}:${there.port}`;
    const { code } = (await there.owner.call("device.code.create", { host })) as { code: string };
    expect(await app.runtime.connect(engineLink(host, code))).toEqual({ kind: "connected" });
    // The connection the code was given on, and the one kept after it.
    await vi.waitFor(() => expect(looks).toHaveLength(2));
    expect(hosts).toEqual([host, host]);
    await Promise.all(looks);
    await new Promise(setImmediate);
    // The hello a setup code is given in can't know which engine it reaches: it says only the wait.
    const [hello] = seen.sockets.flatMap(({ sent }) => sent.filter((frame) => "pair" in frame));
    expect(hello).toMatchObject({ waits: true });
    expect(hello).not.toHaveProperty("here");
    return seen.said(there.port);
  }

  it.each([
    ["at this Mac's own address", "127.0.0.1"],
    ["at another address of this Mac's, by the engine in its folder", "studio.example.com"],
  ])("#4124: with a setup code %s: here, though the app doesn't look for it", async (_, name) => {
    const at = mac();
    const own = await background(at.home);
    const said = await codeFor(at, own, name);
    expect(new Set(said)).toEqual(new Set([true]));
  });

  it.each(["no engine's folder", "another engine in its folder"])(
    "#4124: with a setup code of another computer's: elsewhere, with %s on this Mac",
    async (folder) => {
      const at = mac();
      const other = await background(join(at.run, "o"));
      if (folder !== "no engine's folder") await background(at.home);
      const said = await codeFor(at, other, "studio.example.com");
      expect(new Set(said)).toEqual(new Set([false]));
    },
  );

  it("#4124: with a setup code, while this Mac's folder doesn't say which engine it has: nothing", async () => {
    const at = mac();
    const other = await background(join(at.run, "o"));
    await standIn(at.home, () => null);
    expect(await codeFor(at, other, "studio.example.com", 50)).toEqual([]);
  });
});

describe("a wait for a yes", () => {
  const over = (owner: EngineClient) =>
    until(owner.store, (state) => state.joining?.requests.length === 0);

  /** A setup code from that computer's own `pair`, given here, whose wait went past the join's own. */
  async function codeThatWaits(
    more: Partial<Parameters<typeof withOtherComputer>[0]> = {},
    leaving?: (tablet: Awaited<ReturnType<typeof answering>>) => Promise<void>,
    stuck = false,
    slowRemoval = false,
  ) {
    const at = mac();
    const there = await background(join(at.run, "o"), {
      waitForYes: "always",
      administratorCommand: "sudo ~/.local/bin/clawtrate-engine pair --home ~/.clawtrate-engine",
    });
    const tablet = await answering(there.owner, there.port);
    const opened = await start(at, { home: join(at.run, "none") });
    const held = heldWaits(20_001, YES_WAIT_MS);
    const { told, open } = tellsOfWait(
      leaving ? closesAfter(dial, () => leaving(tablet), stuck) : dial,
    );
    let first = true;
    const app = await withOwn(
      at,
      {
        ...opened,
        open: (url) => {
          if (slowRemoval && !first)
            return {
              readyState: 0,
              onopen: null,
              onmessage: null,
              onclose: null,
              onerror: null,
              close() {},
              send() {},
            };
          first = false;
          return open(url);
        },
      },
      { joinWaitMs: 20_001, ...more },
    );
    const host = `127.0.0.1:${there.port}`;
    const { code } = (await doorCode(join(at.run, "o"), host)) as unknown as { code: string };
    const answer = app.runtime.connect(engineLink(host, code));
    await told;
    held.pass(20_001);
    return { at, there, tablet, app, answer, held };
  }

  it("#4124: a setup code goes on past the join's own wait, and a yes there lists that computer without going to it", async () => {
    const { tablet, app, answer } = await codeThatWaits();
    const before = app.runtime.client.state.botHomeId;
    await tablet.says(true);
    expect(await answer).toEqual({
      kind: "added",
      name: "studio",
      homeId: expect.any(String),
      waited: true,
    });
    expect(app.runtime.client.state.botHomeId).toBe(before);
  });

  it("#4124: a setup code's wait that ends with a no says so, however long it took", async () => {
    let now = Date.now();
    const { there, tablet, app, answer } = await codeThatWaits({ now: () => now });
    now += 9 * 60_000;
    await tablet.says(false);
    expect(await answer).toEqual({ kind: "not-let-in", ended: "declined" });
    expect(app.runtime.setup.join).toBeNull();
    expect((await there.devices()).map(({ name }) => name)).toEqual(["Tablet"]);
  });

  it("#4124: a setup code's wait whose end never comes ends here, after the engine's own", async () => {
    expect(YES_WAIT_MS).toBeGreaterThan(JOIN_WAIT_MS);
    const { there, answer, held } = await codeThatWaits();
    held.pass(YES_WAIT_MS);
    expect(await answer).toEqual({ kind: "not-let-in", ended: "expired" });
    await over(there.owner);
  });

  it("#4124: a quit ends a setup code's wait there", async () => {
    const { there, app, answer } = await codeThatWaits();
    await app.quit();
    expect(await answer).toEqual({ kind: "cancelled" });
    await over(there.owner);
  });

  it("#4124: a setup code's wait is told while it lasts, with the engine's command, and once its computer goes, that the connection closed", async () => {
    const { there, app, answer } = await codeThatWaits();
    expect(app.runtime.setup.join).toEqual({
      expiresAt: expect.any(Number),
      command: "sudo ~/.local/bin/clawtrate-engine pair --home ~/.clawtrate-engine",
      way: "here",
    });
    await there.close();
    expect(await answer).toEqual({ kind: "not-let-in", ended: "closed" });
    expect(app.runtime.setup.join).toBeNull();
  });

  it("#4124: Cancel ends a setup code's wait there at once, and the next add starts", async () => {
    const { there, app, answer } = await codeThatWaits();
    expect(
      await answerOtherComputerCommand({ type: "otherComputerCancel" }, app.runtime, () => false),
    ).toBe(false);
    expect(app.runtime.setup.join).not.toBeNull();
    await answerOtherComputerCommand({ type: "otherComputerCancel" }, app.runtime, () => true);
    expect(await answer).toEqual({ kind: "cancelled" });
    await over(there.owner);
    expect(app.runtime.setup).toMatchObject({ by: null, join: null });
    const { code } = (await there.owner.call("device.code.create", { host: null })) as {
      code: string;
    };
    expect(await app.runtime.connect(engineLink(`127.0.0.1:${there.port}`, code))).toEqual({
      kind: "connected",
    });
  });

  it.each(["while it waits", "before it waits"])(
    "#4124: a page that goes %s ends its setup code's wait as Cancel does, and the next add starts",
    async (when) => {
      const at = mac();
      const there = await background(join(at.run, "o"), { waitForYes: "always" });
      await answering(there.owner, there.port);
      const opened = await start(at, { home: join(at.run, "none") });
      const { told, open } = tellsOfWait(dial);
      const app = await withOwn(at, { ...opened, open: (url) => open(url) });
      const host = `127.0.0.1:${there.port}`;
      const code = async () =>
        engineLink(
          host,
          ((await doorCode(join(at.run, "o"), host)) as unknown as { code: string }).code,
        );
      const answer = app.runtime.connect(await code(), "window-one");
      if (when === "before it waits") app.runtime.setup.leave();
      await told;
      if (when === "while it waits") {
        await vi.waitFor(() => expect(app.runtime.setup.join).not.toBeNull());
        app.runtime.setup.leave();
      }
      expect(await answer).toEqual({ kind: "cancelled" });
      await over(there.owner);
      // The next one waits: nothing of the page that went is left on it.
      void app.runtime.connect(await code(), "window-two");
      await vi.waitFor(() => expect(app.runtime.setup.join).not.toBeNull());
      await until(there.owner.store, (state) => state.joining?.requests.length === 1);
    },
  );

  it("#4124: a page that goes ends no wait that no page asked for", async () => {
    const { app } = await codeThatWaits();
    app.runtime.setup.leave();
    expect(app.runtime.setup.join).not.toBeNull();
  });

  it.each(["Cancel", "a quit"])(
    "#4124: a yes that crosses %s of a setup code's wait leaves no device there",
    async (by) => {
      const crossed = vi.fn((tablet: Awaited<ReturnType<typeof answering>>) => tablet.says(true));
      const { there, app, answer } = await codeThatWaits({}, crossed);
      if (by === "Cancel") app.runtime.setup.cancel();
      else app.runtime.client.stop();
      expect(await answer).toEqual({ kind: "cancelled" });
      // What a quit waits for.
      await app.runtime.written();
      // The yes was given before that wait was over, not after.
      expect(crossed.mock.settledResults).toMatchObject([{ type: "fulfilled" }]);
      expect((await there.devices()).map(({ name }) => name)).toEqual(["Tablet"]);
    },
  );

  it("#4124: a yes that crosses Cancel leaves no device there, also when the closing isn't answered", async () => {
    const crossed = vi.fn((tablet: Awaited<ReturnType<typeof answering>>) => tablet.says(true));
    const { there, app, answer } = await codeThatWaits({ revokeWaitMs: 1_000 }, crossed, true);
    app.runtime.setup.cancel();
    expect(await answer).toEqual({ kind: "cancelled" });
    await app.runtime.written();
    expect(crossed.mock.settledResults).toMatchObject([{ type: "fulfilled" }]);
    expect((await there.devices()).map(({ name }) => name)).toEqual(["Tablet"]);
  });

  it("#6058: at the limit only the link with the matching key can free a place before using its code", async () => {
    const at = mac();
    const home = join(at.run, "o");
    const there = await background(home);
    const opened = await start(at, { store: sealedComputerStore(at.kept, null) });
    const removals = opened.here.store.cancelled!;
    const { code, key } = (await there.owner.call("device.code.create", { host: null })) as {
      code: string;
      key: string;
    };
    const reserve = () => {
      const slot = removals.reserve("Study");
      if ("waiting" in slot) throw new Error("Full too soon");
      return slot;
    };
    reserve().remember({
      engineId: there.owner.state.connection.gatewayId!,
      key,
      via: `ws://127.0.0.1:${there.port}/ws`,
      deviceId: "removed",
      token: "no-longer-accepted",
    });
    for (let i = 1; i < 100; i++) reserve();
    const open = vi.fn(dialSameComputer({ home }));
    const { runtime } = await withOwn(at, opened, { open });
    const host = `127.0.0.1:${there.port}`;
    expect(await runtime.connect(engineLink(host, code, undefined, "A".repeat(43)))).toMatchObject({
      kind: "failed",
      reason: expect.stringContaining("Study"),
    });
    expect(open).not.toHaveBeenCalled();
    expect(await runtime.connect(engineLink(host, code, undefined, key))).toEqual({
      kind: "connected",
    });
    expect(removals.full).toBe(false);
    expect(await there.devices()).toHaveLength(1);
  });

  it("#6058: quit starts cleanup for other devices while a setup code deletion stalls", async () => {
    const store = sealedComputerStore(join(tempDir("kept-"), "machine"), fakeBox());
    const queue = store.cancelled!;
    const { app, answer } = await codeThatWaits({ store }, (tablet) => tablet.says(true));
    const stalled = Promise.withResolvers<void>();
    const forget = vi.spyOn(queue, "forget").mockReturnValueOnce(stalled.promise);
    const flush = vi.spyOn(queue, "flush");
    app.runtime.client.stop();
    const written = app.runtime.written();
    try {
      expect(await answer).toEqual({ kind: "cancelled" });
      await vi.waitFor(() => expect(forget).toHaveBeenCalledOnce());
      await vi.waitFor(() => expect(flush).toHaveBeenCalledOnce());
    } finally {
      stalled.resolve();
      await written;
    }
  });

  it("#6058: a slow removal after Cancel leaves the setup code off the list and retries after restart", async () => {
    const { at, there, app, answer } = await codeThatWaits(
      { revokeWaitMs: 200 },
      (tablet) => tablet.says(true),
      false,
      true,
    );
    app.runtime.setup.cancel();
    expect(await answer).toEqual({ kind: "cancelled" });
    await app.runtime.written();
    expect(await keptAt(at)).toEqual([]);
    const left = (await there.devices()).find(({ name }) => name === "Studio Mac")!;
    expect(left).toBeDefined();
    await app.quit();

    const next = await withOwn(at, await start(at, { home: join(at.run, "none") }), {
      open: dialSameComputer({ home: join(at.run, "o") }),
    });
    const { code } = (await there.owner.call("device.code.create", { host: null })) as {
      code: string;
    };
    expect(await next.runtime.connect(engineLink(`127.0.0.1:${there.port}`, code))).toEqual({
      kind: "connected",
    });
    await vi.waitFor(async () => {
      expect((await there.devices()).map(({ id }) => id)).not.toContain(left.id);
      expect(readdirSync(at.run).filter((name) => name.startsWith("kept.cancelled-"))).toEqual([]);
    });
  });

  it("#4124: with nobody there to say yes, a setup code says so at once, and works once the account is an administrator's", async () => {
    const at = mac();
    const { administrator, start: account } = byAccount();
    const there = await background(join(at.run, "o"), account);
    await hadDevice(there.owner, there.port);
    const opened = await start(at, { home: join(at.run, "none") });
    const app = await withOwn(at, { ...opened, open: (url) => dial(url) });
    const host = `127.0.0.1:${there.port}`;
    const { code } = (await doorCode(join(at.run, "o"), host)) as unknown as { code: string };
    const link = engineLink(host, code);
    expect(await app.runtime.connect(link)).toEqual({ kind: "not-let-in", ended: "nobody" });
    expect(app.runtime.setup).toMatchObject({ by: null, join: null });
    administrator.now = true;
    const answer = app.runtime.connect(link);
    await vi.waitFor(() =>
      expect(app.runtime.setup.join).toMatchObject({ command: account.administratorCommand }),
    );
    app.runtime.setup.cancel();
    expect(await answer).toEqual({ kind: "cancelled" });
  });

  it.each(["on", "beside"])(
    "#4124: this Mac's own engine, the app %s it: with nobody to say yes the card says so, and Connect again waits with the command once the account is an administrator's",
    async (where) => {
      const at = mac();
      const { administrator, start: account } = byAccount();
      const there = await background(at.home, account);
      if (where === "beside") {
        await hadDevice(there.owner, there.port);
        await ownWithABot(at);
      }
      const opened = await start(at);
      const { here } = opened;
      // Open on it, the app is removed there: Connect again is the first to be told.
      if (where === "on") {
        await connected(opened.client!);
        await there.owner.call("device.revoke", { deviceId: (await there.devices())[0]!.id });
        await vi.waitFor(() => expect(here.shown()?.offer).toBe("device-removed"));
      }
      const beside = where === "beside" ? await withOwn(at, opened) : null;
      here.attach({
        restart: () => "restarting",
        own: () => null,
        addKept: async () => false,
        add: async (link, _show, waits) =>
          (await beside?.runtime.connect(link, undefined, undefined, waits)) ?? {
            kind: "failed",
            name: "This Mac",
          },
      });
      const nobody = { app: where, offer: "unfinished", join: { ended: "nobody" } };
      // Beside the app's own bots, its start was told already.
      if (where === "beside") await vi.waitFor(() => expect(here.shown()).toMatchObject(nobody));
      expect(await here.press.connect(drawn(here), false)).toEqual({ kind: "changed" });
      expect(here.shown()).toMatchObject(nobody);
      administrator.now = true;
      const answer = here.press.connect(drawn(here), false);
      await vi.waitFor(() =>
        expect(here.shown()?.join).toEqual({
          expiresAt: expect.any(Number),
          command: account.administratorCommand,
          way: "here",
        }),
      );
      here.cancel();
      await answer;
      expect(await there.devices()).toEqual([]);
    },
  );

  /** The windows' runtime for an app open on this Mac's own engine, as the main process puts it. */
  async function openOn({ here, open }: Awaited<ReturnType<typeof start>>) {
    const runtime = await withOtherComputer({
      local: (await here.engine!.started)!,
      store: here.store,
      open,
      deviceName: "Studio Mac",
      left: here.left,
      background: here,
    });
    onTestFinished(() => runtime.client.stop());
    return { runtime };
  }

  /** The app opened on this Mac's own engine, whose join waits past its own wait. */
  async function hereThatWaits(
    leaving?: (tablet: Awaited<ReturnType<typeof answering>>) => Promise<void>,
    under = dial,
  ) {
    const at = mac();
    const there = await background(at.home, { waitForYes: "always" });
    const tablet = await answering(there.owner, there.port);
    const own = heldWaits(4_001, 5_001);
    const { told, open } = tellsOfWait(leaving ? closesAfter(under, () => leaving(tablet)) : under);
    const opening = start(at, { open, pairMs: 4_001, startMs: 5_001 });
    await told;
    // Its start is over only once the wait is there, however slow this computer is.
    own.pass(5_001);
    const app = await opening;
    own.pass(4_001);
    return { at, there, tablet, app };
  }

  it("#4124: this Mac's own engine: the app opens and waits, and a yes connects it", async () => {
    const { at, tablet, app } = await hereThatWaits();
    expect(app.here.shown()).toMatchObject({
      state: "open",
      app: "on",
      join: { expiresAt: expect.any(Number) },
    });
    expect(app.here.shown()).not.toHaveProperty("offer");
    await tablet.says(true);
    await connected(app.client!);
    expect(await keptAt(at)).toHaveLength(1);
    expect(app.here.shown()).not.toHaveProperty("join");
  });

  it("#4124: this Mac's own engine: a no says so, and no other code is asked for", async () => {
    const { at, there, tablet, app } = await hereThatWaits();
    await tablet.says(false);
    await vi.waitFor(() =>
      expect(app.here.shown()).toMatchObject({
        offer: "unfinished",
        join: { ended: "declined" },
      }),
    );
    expect(await keptAt(at)).toEqual([]);
    expect((await there.devices()).map(({ name }) => name)).toEqual(["Tablet"]);
  });

  it("#4124: this Mac's own engine: a quit ends the wait there", async () => {
    const { there, app } = await hereThatWaits();
    await app.quit();
    await over(there.owner);
  });

  it("#4124: this Mac's own engine: while it waits a press is turned away at once and a look answers; Cancel ends the wait there, and says nothing of how", async () => {
    const { there, app } = await hereThatWaits();
    const { here } = app;
    here.attach({
      restart: () => "restarting",
      own: () => null,
      addKept: async () => false,
      add: async () => ({ kind: "failed", name: "This Mac" }),
    });
    expect(await here.press.look()).toMatchObject({ kind: "busy" });
    await here.check();
    await answerBackgroundEngineCommand({ type: "backgroundEngineCancel" }, here, () => false);
    expect(here.shown()).toHaveProperty("join");
    await answerBackgroundEngineCommand({ type: "backgroundEngineCancel" }, here, () => true);
    await over(there.owner);
    await vi.waitFor(() => expect(here.shown()).toMatchObject({ offer: "unfinished" }));
    expect(here.shown()).not.toHaveProperty("join");
    expect((await there.devices()).map(({ name }) => name)).toEqual(["Tablet"]);
  });

  it("#4124: this Mac's own engine: Enter link and Cancel end its wait without waiting for the look the card asked for as it opened", async () => {
    const at = mac();
    const real = join(at.run, "real");
    const there = await background(real, { waitForYes: "always" });
    await answering(there.owner, there.port);
    // The engine's control socket, through a stand-in: its code comes once the card has asked for
    // its look, and from the press on it answers nothing.
    const asked = Promise.withResolvers<void>();
    let answers = true;
    mkdirSync(at.home, { recursive: true, mode: 0o700 });
    const server = createServer((socket) => {
      socket.on("error", () => {});
      onTestFinished(() => void socket.destroy());
      socket.once("data", async (data) => {
        const request = JSON.parse(String(data)) as { request: "status" | "code" };
        if (request.request === "code") await asked.promise;
        if (!answers) return;
        const said = await askControlWithin(real, request, process.platform, 5_000);
        socket.end(`${JSON.stringify(said)}\n`);
      });
    });
    await new Promise<void>((resolve) => server.listen(controlPath(at.home), resolve));
    onTestFinished(() => void server.close());
    const { told, open } = tellsOfWait(dial);
    const { here } = await start(at, { open, startMs: 50, lookMs: 600_000 });
    const look = vi.fn();
    void here.check().then(look);
    asked.resolve();
    await told;
    await vi.waitFor(() => expect(here.shown()).toHaveProperty("join"));
    answers = false;
    expect(await here.cancel()).toBe(true);
    expect(here.shown()).not.toHaveProperty("join");
    expect(look).not.toHaveBeenCalled();
  });

  it("#6058: Enter link retries a late yes whose removal failed while this computer still says unfinished", async () => {
    let dropped = false;
    const { there, app } = await hereThatWaits(
      (tablet) => tablet.says(true),
      (url, host) => {
        if (url.endsWith("/key") && !dropped) {
          dropped = true;
          throw new Error("Connection lost");
        }
        return dial(url, host);
      },
    );
    app.here.attach({
      restart: () => "restarting",
      own: () => null,
      addKept: async () => false,
      add: async () => ({ kind: "failed", name: "This Mac" }),
    });
    const { runtime } = await openOn(app);
    const { code, key } = (await there.owner.call("device.code.create", { host: null })) as {
      code: string;
      key: string;
    };
    expect(await app.here.cancel()).toBe(true);
    await vi.waitFor(() => expect(dropped).toBe(true));
    expect(app.here.status().offer).toBe("unfinished");
    expect(await there.devices()).toHaveLength(2);
    expect(
      await runtime.connect(engineLink(`127.0.0.1:${there.port}`, code, undefined, key)),
    ).toEqual({ kind: "connected" });
    await connected(app.client!);
    await vi.waitFor(async () => expect(await there.devices()).toHaveLength(2));
  });

  it("#4124: this Mac's own engine: after Enter link, the link its command printed connects the app that is open on it, once", async () => {
    const { at, there, app } = await hereThatWaits();
    const { here } = app;
    here.attach({
      restart: () => "restarting",
      own: () => null,
      addKept: async () => false,
      add: async () => ({ kind: "failed", name: "This Mac" }),
    });
    const { runtime } = await openOn(app);
    const { code, key } = (await there.owner.call("device.code.create", { host: null })) as {
      code: string;
      key: string;
    };
    const link = engineLink(`127.0.0.1:${there.port}`, code, undefined, key);
    // While it waits, a link starts nothing.
    expect(await runtime.connect(link)).toMatchObject({ kind: "failed", name: "this Mac" });
    const cancel = { type: "backgroundEngineCancel" } as const;
    expect(await answerBackgroundEngineCommand(cancel, here, () => true)).toBe(true);
    expect(await answerBackgroundEngineCommand(cancel, here, () => true)).toBe(false);
    expect(await runtime.connect(link)).toEqual({ kind: "connected" });
    await connected(app.client!);
    expect(here.shown()).not.toHaveProperty("offer");
    // It is the app's own session there, and no computer beside it.
    expect(await keptAt(at)).toHaveLength(1);
    expect(runtime.client.state.botHomes).toBeUndefined();
    // Joined, it needs no code.
    expect(await runtime.connect(link)).toEqual({ kind: "connected" });
    expect((await there.devices()).map(({ name }) => name).sort()).toEqual([
      "Studio Mac",
      "Tablet",
    ]);
  });

  it("#4124: this Mac's own engine: a link whose code it refuses is said to have run out once it has, and to be used before", async () => {
    const { there, app } = await hereThatWaits();
    const { here } = app;
    here.attach({
      restart: () => "restarting",
      own: () => null,
      addKept: async () => false,
      add: async () => ({ kind: "failed", name: "This Mac" }),
    });
    await openOn(app);
    const { key } = (await there.owner.call("device.code.create", { host: null })) as {
      key: string;
    };
    const host = `127.0.0.1:${there.port}`;
    const link = parseEngineLink(engineLink(host, "ABCDEFGHIJKLMNOPQRST", undefined, key))!;
    expect(await here.cancel()).toBe(true);
    for (const [past, kind] of [
      [false, "used"],
      [true, "expired"],
    ] as const)
      expect(
        await here.enter(
          link,
          () => {},
          () => past,
        ),
      ).toMatchObject({ kind });
  });

  it.each(["Cancel", "a quit"])(
    "#4124: this Mac's own engine: a yes that crosses %s leaves no device there",
    async (by) => {
      const crossed = vi.fn((tablet: Awaited<ReturnType<typeof answering>>) => tablet.says(true));
      const { there, app } = await hereThatWaits(crossed);
      if (by === "Cancel") app.here.cancel();
      // What a quit waits for.
      await app.here.quit();
      // The yes was given before that wait was over, not after.
      expect(crossed.mock.settledResults).toMatchObject([{ type: "fulfilled" }]);
      expect((await there.devices()).map(({ name }) => name)).toEqual(["Tablet"]);
    },
  );

  it.each([
    ["a no", "unfinished"],
    ["Cancel", "device-removed"],
  ])(
    "#4124: Connect again beside the app's own bots waits on this Mac's card alone, and %s leaves it at %s",
    async (end, offer) => {
      const at = mac();
      const there = await background(at.home);
      const first = await start(at);
      await connected(first.client!);
      await there.owner.call("device.revoke", { deviceId: (await there.devices())[0]!.id });
      await vi.waitFor(() => expect(first.here.status().offer).toBe("device-removed"));
      await first.quit();
      await there.close();
      const again = await background(at.home, { waitForYes: "always" });
      const tablet = await answering(again.owner, again.port);
      await ownWithABot(at);
      const opened = await start(at);
      const { runtime } = await withOwn(at, opened);
      const { here } = opened;
      here.attach({
        restart: () => "restarting",
        own: () => null,
        addKept: async () => false,
        add: (link, _show, waits) => runtime.connect(link, undefined, undefined, waits),
      });
      const answer = here.press.connect(drawn(here), false);
      await vi.waitFor(() => expect(here.shown()).toHaveProperty("join"));
      expect(runtime.setup).toMatchObject({ by: "", join: null });
      if (end === "a no") await tablet.says(false);
      else here.cancel();
      // What the state says is all there is to say.
      expect(await answer).toEqual({ kind: "changed" });
      expect(here.shown()).toMatchObject({ offer });
      expect(here.shown()?.join?.ended).toBe(end === "a no" ? "declined" : undefined);
      expect((await again.devices()).map(({ name }) => name)).toEqual(["Tablet"]);
    },
  );
});

describe("which engine the session is used with", () => {
  it("#4124: an engine that stops being open as the app connects ends that try, and the session stays", async () => {
    const at = mac();
    const { engine, close, port } = await background(at.home);
    const first = await start(at);
    await connected(first.client!);
    await first.quit();
    await close();
    const listener = await listenerAt(port);
    // The engine is open there each time it is asked, until the app has dialled.
    await standIn(at.home, () =>
      listener.came() === 0
        ? { ok: true, engineId: engine.engineId, port, version: "1.0.0", sharing: true }
        : { ok: false, reason: "starting" },
    );
    const next = await start(at);
    await vi.waitFor(() => expect(listener.came()).toBe(1));
    await vi.waitFor(() => expect(next.here.status().engine.state).toBe("starting"));
    expect(listener.received).toEqual([]);
    expect(next.here.status()).toMatchObject({ joined: true, offer: null });
    expect(await keptAt(at)).toHaveLength(1);
  });

  it.each([
    ["This Mac", false],
    ["a computer beside the app's own bots", true],
  ])(
    "#4124: a session made with a code for a name of this Mac is used under that name after a start, as %s",
    async (_, own) => {
      const at = mac();
      if (own) await ownWithABot(at);
      const { devices, ...engine } = await background(at.home);
      const host = await typed(at, engine, "localhost");
      const [device] = await devices();
      for (let n = 0; n < 2; n += 1) {
        const next = await start(at);
        expect(next.here.status()).toMatchObject({ joined: true, offer: null });
        expect(next.here.engine !== null).toBe(!own);
        const beside = own ? await withOwn(at, next) : null;
        await connected(beside ? listedClient(beside) : next.client!);
        await (beside ?? next).quit();
        expect(await keptAt(at)).toMatchObject([{ host, device: { id: device!.id } }]);
        expect(await devices()).toMatchObject([{ id: device!.id }]);
      }
    },
  );
});

describe("a start after the engine moved to another port", () => {
  const computer = (name: string): KeptComputer => ({
    host: `${name}.example.com`,
    device: { id: name, token: "token" },
    name,
    current: false,
    engineId: name,
  });
  /** Only this Mac's own address is dialled for real: nothing at another ever opens. */
  const open: typeof dial = (url, host) =>
    new URL(url).hostname === "127.0.0.1"
      ? dial(url, host)
      : ({ readyState: 0, send() {}, close() {} } as unknown as EngineSocket);
  /** The engine in `at.home` started again on another port. */
  const again = async (at: Mac, port: number) =>
    background(at.home, { port: await freePort(port) });

  it("#4124: the app joined by itself is back beside its own bots, as the same device", async () => {
    const at = mac();
    await ownWithABot(at);
    const first = await background(at.home);
    const app = await withOwn(at, await start(at));
    await connected(listedClient(app));
    const [device] = await first.devices();
    await app.quit();
    await first.close();
    const moved = await again(at, first.port);
    const next = await start(at);
    expect(next.here.status()).toMatchObject({ joined: true, offer: null });
    await connected(listedClient(await withOwn(at, next)));
    expect(await moved.devices()).toMatchObject([{ id: device!.id }]);
    expect(await keptAt(at)).toMatchObject([
      { host: `127.0.0.1:${moved.port}`, device: { id: device!.id } },
    ]);
  });

  it("#4124: with the engine's key gone, and with a new one, the app stays joined and another joins", async () => {
    const at = mac();
    /** Another app on this Mac: its own folders, the same engine. */
    const beside = (): Mac => ({ ...mac(), home: at.home });
    const joins = async (app: Awaited<ReturnType<typeof start>>) => {
      await connected(app.client!);
      expect(app.here.status()).toMatchObject({ joined: true, offer: null });
    };
    const key = join(at.home, "lan", "key.pem");
    const first = await background(at.home);
    const before = await start(at);
    await joins(before);
    const [device] = await first.devices();
    await before.quit();
    await first.close();
    rmSync(key);

    const said: string[] = [];
    const engine = await background(at.home, { shares: false, log: (line) => said.push(line) });
    expect(said).toEqual([KEY_GONE]);
    const app = await start(at);
    await joins(app);
    await joins(await start(beside()));
    expect(await engine.devices()).toHaveLength(2);
    expect(existsSync(key)).toBe(false);

    // What `--new-key` asks of the engine.
    expect(
      await askControlWithin(at.home, { request: "key-renew" }, process.platform, 5_000),
    ).toMatchObject({ ok: true, key: expect.any(String) });
    expect(existsSync(key)).toBe(true);
    // The open connection goes on, the next start is the same device, and a new app joins.
    expect(app.client!.store.get().connection).toMatchObject({ status: "connected", hello: 1 });
    await app.quit();
    await joins(await start(at));
    expect((await engine.devices())[0]!.id).toBe(device!.id);
    expect(await engine.devices()).toHaveLength(2);
    await joins(await start(beside()));
    expect(await engine.devices()).toHaveLength(3);
  });

  it("#4124: the app opens on it at its new port even when that can't be saved", async () => {
    const at = mac();
    const first = await background(at.home);
    const opened = await start(at);
    await connected(opened.client!);
    const [device] = await first.devices();
    await opened.quit();
    await first.close();
    const moved = await again(at, first.port);
    const { load } = sealedComputerStore(at.kept, fakeBox());
    const next = await start(at, { store: { load, save: async () => false } });
    await connected(next.client!);
    expect(next.here.status()).toMatchObject({ joined: true, offer: null });
    expect(await moved.devices()).toMatchObject([{ id: device!.id }]);
  });

  it("#4124: one added with a typed code is joined again in its place, by its name, and its old device goes", async () => {
    const at = mac();
    await ownWithABot(at);
    const first = await background(at.home);
    await typed(at, first);
    const [device] = await first.devices();
    const store = sealedComputerStore(at.kept, fakeBox());
    const [mine] = await keptAt(at);
    await store.save({
      ...computer("attic"),
      others: [{ ...mine!, called: "Always on" }, computer("office")],
    });
    await first.close();
    const moved = await again(at, first.port);
    const next = await start(at, { open });
    expect(next.here.status()).toMatchObject({ joined: true, offer: null });
    // One device, a new one: the old one was removed there.
    const [now, ...more] = await moved.devices();
    expect(more).toEqual([]);
    expect(now!.id).not.toBe(device!.id);
    const kept = await keptAt(at);
    expect(kept.map((each) => each.called ?? each.name)).toEqual(["attic", "Always on", "office"]);
    expect(kept[1]).toMatchObject({
      host: `127.0.0.1:${moved.port}`,
      device: { id: now!.id },
      id: idOf(mine!),
    });
    const { runtime } = await withOwn(at, next);
    await until(runtime.client.store, ({ botHomes }) =>
      botHomes?.some(
        ({ id, name, connected }) => id === idOf(mine!) && name === "Always on" && connected,
      ),
    );
    // From then on it is the app's own session, which no later start replaces.
    await moved.close();
    const last = await again(at, moved.port);
    expect((await start(at, { open })).here.status()).toMatchObject({ joined: true, offer: null });
    expect(await last.devices()).toMatchObject([{ id: now!.id }]);
  });

  it("#4124: one added with a typed code that is This Mac is joined again", async () => {
    const at = mac();
    const first = await background(at.home);
    await typed(at, first);
    const [device] = await first.devices();
    await first.close();
    const moved = await again(at, first.port);
    const { here, client } = await start(at);
    await connected(client!);
    expect(here.status()).toMatchObject({ joined: true, offer: null });
    const [now, ...more] = await moved.devices();
    expect(more).toEqual([]);
    expect(now!.id).not.toBe(device!.id);
    expect(await keptAt(at)).toMatchObject([{ device: { id: now!.id } }]);
  });

  it("#4124: one whose device was removed at the engine meanwhile isn't joined again", async () => {
    const at = mac();
    await ownWithABot(at);
    const first = await background(at.home);
    await typed(at, first);
    const [device] = await first.devices();
    await first.close();
    const moved = await again(at, first.port);
    await moved.owner.call("device.revoke", { deviceId: device!.id });
    for (let n = 0; n < 2; n += 1) {
      const { here } = await start(at);
      expect(here.engine).toBeNull();
      expect(here.status()).toMatchObject({ joined: false, offer: "device-removed" });
      expect(await moved.devices()).toEqual([]);
      // It stays in the list, not connected, as any computer does then.
      expect(await keptAt(at)).toMatchObject([{ device: { id: device!.id, token: "" } }]);
    }
  });

  it.each(["disconnect", "timeout"])(
    "#6058: a %s during the replacement device check releases the slot and keeps the earlier session",
    async (failure) => {
      const at = mac();
      await ownWithABot(at);
      const first = await background(at.home);
      await typed(at, first);
      const before = await keptAt(at);
      await first.close();
      const moved = await again(at, first.port);
      const store = sealedComputerStore(at.kept, fakeBox());
      const queue = store.cancelled!;
      for (let i = 0; i < 99; i++) queue.reserve("Study");
      const app = await start(at, {
        store,
        pairMs: 500,
        startMs: 3000,
        open: (url, host) => {
          const socket = dial(url, host);
          // Leave the binary carrier and its write callbacks intact for the pinned removal.
          if (url.endsWith("/key")) return socket;
          const send = socket.send.bind(socket);
          socket.send = (data) => {
            if (JSON.parse(data).kind !== "devices.list") send(data);
            else if (failure === "disconnect") socket.close();
          };
          return socket;
        },
      });
      expect(app.here.status().offer).toBe("unfinished");
      await app.here.quit();
      expect(queue.full).toBe(false);
      expect(await moved.devices()).toMatchObject([{ id: before[0]!.device.id }]);
      expect(await keptAt(at)).toEqual(before);
    },
  );

  it("#4124: a try to join again that can't tell which devices are there is the only one", async () => {
    const at = mac();
    const first = await background(at.home);
    await typed(at, first);
    let codes = 0;
    const under: typeof dial = (url, host) => {
      const socket = dial(url, host);
      const send = socket.send.bind(socket);
      socket.send = (data) => {
        const said = String(data);
        if (said.includes('"pair":')) codes += 1;
        // The engine refuses a question it doesn't know.
        send(said.replace('"devices.list"', '"devices.unknown"'));
      };
      return socket;
    };
    const { here, client } = await start(at, { open: under });
    await connected(client!);
    const before = await keptAt(at);
    await first.close();
    const moved = await again(at, first.port);
    await vi.waitFor(() => expect(here.status().offer).toBe("unfinished"), 5_000);
    expect(codes).toBe(1);
    // Neither another look nor another start uses a second code.
    const runtime = await here.engine!.started;
    const session = runtime.session({});
    await session.apply({ type: "retry" });
    session.dispose();
    await here.engine!.stop();
    expect((await start(at, { open: under })).here.status().offer).toBe("unfinished");
    expect(codes).toBe(1);
    await vi.waitFor(async () =>
      expect(await moved.devices()).toMatchObject([{ id: before[0]!.device.id }]),
    );
    expect(await keptAt(at)).toEqual(before);
  });

  it.each([
    [
      "whose answer never came",
      {
        pairMs: 300,
        open: (url: string, host?: string) => {
          const socket = dial(url, host);
          Object.defineProperty(socket, "onmessage", { get: () => null, set() {} });
          return socket;
        },
      },
      2,
    ],
    ["that couldn't be kept", { save: false }, 1],
  ])(
    "#4124: a try to join again %s keeps the session before it, and isn't made twice",
    async (
      _,
      { save = true, ...more }: Parameters<typeof start>[1] & { save?: boolean },
      count,
    ) => {
      const at = mac();
      await ownWithABot(at);
      const first = await background(at.home);
      await typed(at, first);
      const before = await keptAt(at);
      await first.close();
      const moved = await again(at, first.port);
      const { load } = sealedComputerStore(at.kept, fakeBox());
      const tried = await start(at, {
        ...more,
        ...(!save && { store: { load, save: async () => false } }),
      });
      expect(tried.here.status().offer).toBe("unfinished");
      expect(await moved.devices()).toHaveLength(count);
      expect(await keptAt(at)).toEqual(before);
      expect((await start(at)).here.status().offer).toBe("unfinished");
      expect(await moved.devices()).toHaveLength(count);
    },
  );

  it("#6079: an app update pauses nothing on the background engine, which goes on through it", async () => {
    const at = mac();
    const first = await background(at.home);
    await typed(at, first);
    const paused = vi.spyOn(first.engine, "pauseRuns");
    const { here, client } = await start(at);
    await connected(client!);
    await here.engine!.pauseRuns(true);
    await here.engine!.pauseRuns(false);
    expect(paused).not.toHaveBeenCalled();
    await connected(client!);
  });
});

describe("what keeps the app from joining by itself again", () => {
  /** Starts twice more, and expects each to offer, and the engine to list no more devices. */
  async function offers(
    at: Mac,
    offer: string,
    devices: () => Promise<unknown[]>,
    more: Parameters<typeof start>[1] = {},
  ) {
    const before = (await devices()).length;
    for (let n = 0; n < 2; n += 1) {
      const { here, dialled } = await start(at, more);
      expect(here.engine, "the app's own engine starts").toBeNull();
      expect(here.status()).toMatchObject({
        engine: { state: "open" },
        joined: false,
        offer,
      });
      expect(dialled).toEqual([]);
      expect(await devices()).toHaveLength(before);
    }
  }

  it("#4124: a device removed at the engine while the app is open isn't joined again", async () => {
    const at = mac();
    const { owner, devices } = await background(at.home);
    const { here, client, quit } = await start(at);
    await connected(client!);
    await owner.call("device.revoke", { deviceId: (await devices())[0]!.id });
    await vi.waitFor(() =>
      expect(here.status()).toMatchObject({ joined: false, offer: "device-removed" }),
    );
    await vi.waitFor(async () => expect(await keptAt(at)).toEqual([]));
    await quit();
    await offers(at, "device-removed", devices);
  });

  it.each([
    ["the connection there stops", ({ engine }: ThisMac) => engine!.stop()],
    ["the waits there end", ({ quit }: ThisMac) => quit()],
  ] as const)(
    "#8645: a quit waits until the session the engine ended is out of the file, as %s",
    async (_, quits) => {
      const at = mac();
      const { owner, devices } = await background(at.home);
      const sealed = sealedComputerStore(at.kept, fakeBox());
      const removing = Promise.withResolvers<void>();
      const slow = Promise.withResolvers<void>();
      const store: typeof sealed = {
        ...sealed,
        async save(kept, requireSave) {
          if (kept === null) {
            removing.resolve();
            await slow.promise;
          }
          return sealed.save(kept, requireSave);
        },
      };
      const { here, client } = await start(at, { store });
      await connected(client!);
      await owner.call("device.revoke", { deviceId: (await devices())[0]!.id });
      await removing.promise;
      let over = false;
      const quitting = quits(here).then(() => (over = true));
      // Time for a quit that doesn't wait to be over.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(over).toBe(false);
      slow.resolve();
      await quitting;
      expect(existsSync(at.kept)).toBe(false);
    },
  );

  it("#4124: a device removed at the engine while the app was closed isn't joined again", async () => {
    const at = mac();
    const { owner, devices } = await background(at.home);
    const { client, quit } = await start(at);
    await connected(client!);
    await quit();
    await owner.call("device.revoke", { deviceId: (await devices())[0]!.id });
    const next = await start(at);
    expect(next.here.engine).toBeNull();
    expect(next.here.status()).toMatchObject({ joined: false, offer: "device-removed" });
    await vi.waitFor(async () => expect(await keptAt(at)).toEqual([]));
    await offers(at, "device-removed", devices);
  });

  it("#4124: beside the app's own bots, a device removed at the engine isn't joined again", async () => {
    const at = mac();
    await ownWithABot(at);
    const { owner, devices } = await background(at.home);
    const first = await start(at);
    const { quit } = await withOwn(at, first);
    const [device] = await devices();
    await owner.call("device.revoke", { deviceId: device!.id });
    await vi.waitFor(() => expect(first.here.status().offer).toBe("device-removed"));
    // It stays in the list, not connected, as any computer does then.
    await vi.waitFor(async () =>
      expect(await keptAt(at)).toMatchObject([{ device: { id: device!.id, token: "" } }]),
    );
    await quit();
    await offers(at, "device-removed", devices);
  });

  it.each([
    ["ended", {}, "device-removed"],
    ["ended because another engine answered at its address", { replaced: true }, "added-elsewhere"],
  ] as const)(
    "#4124: one listed as not connected, whose session %s, isn't joined by itself",
    async (_, more, offer) => {
      const at = mac();
      const { engine, devices } = await background(at.home);
      const kept: KeptComputer = {
        host: "studio.example.com",
        device: { id: "d-1", token: "" },
        name: "Studio",
        current: false,
        engineId: engine.engineId,
        ...more,
      };
      await sealedComputerStore(at.kept, fakeBox()).save(kept);
      await offers(at, offer, devices);
      expect(await devices()).toEqual([]);
      expect(await keptAt(at)).toEqual([kept]);
    },
  );

  it("#4124: a computer the person removed from the app isn't joined again", async () => {
    const at = mac();
    await ownWithABot(at);
    const { devices } = await background(at.home);
    const first = await start(at);
    const { runtime, quit } = await withOwn(at, first);
    expect(await devices()).toHaveLength(1);
    await runtime.forget();
    expect(first.here.status()).toMatchObject({ joined: false, offer: "computer-removed" });
    await vi.waitFor(async () => expect(await devices()).toEqual([]));
    await quit();
    await offers(at, "computer-removed", devices);
  });

  it("#4124: one added by another address and removed while it was stopped isn't joined again", async () => {
    const at = mac();
    await ownWithABot(at);
    const { engine, close } = await background(at.home);
    await close();
    await sealedComputerStore(at.kept, fakeBox()).save({
      host: "studio.example.com",
      device: { id: "d-1", token: "token" },
      name: null,
      current: false,
      engineId: engine.engineId,
    });
    // Its address isn't dialled for real: nothing there ever opens.
    const open = (url: string) =>
      new URL(url).hostname === "127.0.0.1"
        ? dial(url)
        : ({ readyState: 0, send() {}, close() {} } as unknown as EngineSocket);
    const { runtime, quit } = await withOwn(at, await start(at, { open }));
    expect(await runtime.forget()).toEqual({ state: "removed" });
    await quit();
    // While it is stopped, nothing says that computer is this Mac.
    const stopped = await start(at, { open });
    expect(stopped.here.status()).toEqual({
      engine: { state: "none" },
      joined: false,
      offer: null,
    });
    const { devices } = await background(at.home);
    await offers(at, "computer-removed", devices);
    expect(await devices()).toEqual([]);
  });

  it.each(["here", "there"] as const)(
    "#4124: the same engine listed by another address and removed %s leaves This Mac connected",
    async (by) => {
      const at = mac();
      const { engine, close, devices, port } = await background(at.home);
      const { here, client } = await start(at);
      await connected(client!);
      const [device] = await devices();
      const note = join(at.notes, `${engine.engineId}.json`);
      const noted = readFileSync(note, "utf8");
      here.left(
        {
          host: "studio.example.com",
          device: { id: "d-1", token: "token" },
          name: null,
          current: false,
          engineId: engine.engineId,
        },
        by,
      );
      expect(here.status()).toMatchObject({ joined: true, offer: null });
      expect(readFileSync(note, "utf8")).toBe(noted);
      // It still comes back by itself once the engine has started again.
      await close();
      await until(client!.store, (state) => state.connection.status === "reconnecting");
      const again = await background(at.home, { port });
      await connected(client!);
      expect(await again.devices()).toMatchObject([{ id: device!.id }]);
    },
  );

  it("#4124: a listed computer connected again with a new code and then removed isn't joined again", async () => {
    const at = mac();
    await ownWithABot(at);
    const { owner, devices, port } = await background(at.home);
    const first = await start(at);
    const { runtime, quit } = await withOwn(at, first);
    const [device] = await devices();
    const host = `127.0.0.1:${port}`;
    const { code } = (await owner.call("device.code.create", { host })) as { code: string };
    expect(await runtime.connect(engineLink(host, code))).toEqual({ kind: "connected" });
    expect((await keptAt(at))[0]!.device.id).not.toBe(device!.id);
    expect(await runtime.forget()).toEqual({ state: "removed" });
    expect(first.here.status()).toMatchObject({ joined: false, offer: "computer-removed" });
    await quit();
    await offers(at, "computer-removed", devices);
  });

  it("#4124: a session that can't be read is offered again, not made again", async () => {
    const at = mac();
    const { devices } = await background(at.home);
    const { client, quit } = await start(at);
    await connected(client!);
    await quit();
    writeFileSync(at.kept, "not sealed by this Mac");
    await offers(at, "session-unreadable", devices);
  });

  it("#4124: with no secure storage it joins nothing, and still can once there is some", async () => {
    const at = mac();
    const { devices } = await background(at.home);
    await offers(at, "no-secure-storage", devices, { secure: async () => false });
    expect(await devices()).toEqual([]);
    const { here } = await start(at);
    expect(here.status()).toMatchObject({ joined: true, offer: null });
  });

  it("#4124: an engine whose sharing is off stays that way, with no device, until the person turns it on", async () => {
    const at = mac();
    const { owner, devices } = await background(at.home, { shares: false });
    const sharing = async () =>
      (await askControlWithin(at.home, { request: "status" }, process.platform, 2_000)).sharing;
    expect(await sharing()).toBe(false);
    await offers(at, "sharing-off", devices);
    expect(await sharing()).toBe(false);
    expect(await devices()).toEqual([]);
    expect(await keptAt(at)).toEqual([]);
    expect(existsSync(at.notes)).toBe(false);
    // Turned on by the person, it is joined at the next start.
    await owner.call("device.code.create", {});
    const { here } = await start(at);
    expect(here.status()).toMatchObject({ joined: true, offer: null });
    expect(await devices()).toHaveLength(1);
  });

  it("#4124: sharing turned off while the app waits for its saved computers stays off", async () => {
    const at = mac();
    const { owner, devices } = await background(at.home);
    const sharing = async () =>
      (await askControlWithin(at.home, { request: "status" }, process.platform, 2_000)).sharing;
    expect(await sharing()).toBe(true);
    const kept = sealedComputerStore(at.kept, fakeBox());
    const { here, dialled } = await start(at, {
      store: {
        save: kept.save,
        // The Keychain asks the person, who turns sharing off meanwhile.
        load: async () => {
          await owner.call("sharing.off", {});
          return kept.load();
        },
      },
    });
    expect(here.engine).toBeNull();
    expect(here.status()).toMatchObject({ joined: false, offer: "sharing-off" });
    expect(await sharing()).toBe(false);
    expect(dialled).toEqual([]);
    expect(await devices()).toEqual([]);
    expect(existsSync(at.notes)).toBe(false);
  });

  it("#4124: an engine that doesn't say whether its sharing is on is asked for no code", async () => {
    const at = mac();
    const { asked } = await standIn(at.home, () => ({
      ok: true,
      engineId: "00000000-0000-4000-8000-000000000000",
      port: 1,
      version: "0.1.0",
    }));
    const { here, dialled } = await start(at);
    expect(here.engine).toBeNull();
    expect(here.status()).toMatchObject({ joined: false, offer: "sharing-off" });
    expect(asked).toEqual(["status"]);
    expect(dialled).toEqual([]);
    expect(existsSync(at.notes)).toBe(false);
  });

  it("#4124: a first try whose answer never came leaves no second device, and its own goes in 10 minutes", async () => {
    const at = mac();
    const clock = manualClock();
    const { devices } = await background(at.home, { clock });
    const { here } = await start(at, {
      pairMs: 300,
      open: (url) => {
        const socket = dial(url);
        // The engine's answer is lost on its way.
        Object.defineProperty(socket, "onmessage", { get: () => null, set() {} });
        return socket;
      },
    });
    expect(here.status()).toMatchObject({ joined: false, offer: "unfinished" });
    // The engine took the code: a session nobody holds.
    expect(await devices()).toHaveLength(1);
    await offers(at, "unfinished", devices);
    clock.advance(UNCLAIMED_SESSION_MS + 1);
    expect(await devices()).toEqual([]);
    await offers(at, "unfinished", devices);
  });

  it("#4124: a code the engine never got leaves the try for a later start", async () => {
    const at = mac();
    const { devices } = await background(at.home);
    const { here, quit } = await start(at, {
      pairMs: 100,
      retryFirstMs: 60_000,
      // Nothing ever opens.
      open: () => ({ readyState: 0, send() {}, close() {} }) as unknown as EngineSocket,
    });
    expect(here.status()).toMatchObject({ engine: { state: "no-answer" }, offer: null });
    expect(await devices()).toEqual([]);
    await quit();
    const next = await start(at);
    expect(next.here.status()).toMatchObject({ joined: true, offer: null });
    expect(await devices()).toHaveLength(1);
  });

  const dropRevoke = (url: string, host?: string) => {
    const socket = dial(url, host);
    const send = socket.send.bind(socket);
    socket.send = (data) => {
      if (JSON.parse(data).kind === "device.revoke") socket.close();
      else send(data);
    };
    return socket;
  };

  it("#6058: an unsaved background join fills the last place for both SSH and pasted codes", async () => {
    const at = mac();
    const here = await background(at.home);
    const machines = sealedMachineStore(join(at.run, "machine"), null);
    const queue = machines.cancelled!;
    for (let i = 0; i < 99; i++) {
      const slot = queue.reserve("Study");
      if ("waiting" in slot) throw new Error("Full too soon");
      slot.remember({ engineId: "old", deviceId: String(i), key: "old", token: "stand-in" });
    }
    const store = sealedComputerStore(at.kept, null, queue);
    const started = await start(at, {
      store: { ...store, save: async () => false },
      open: dropRevoke,
    });
    expect(await here.devices()).toHaveLength(1);
    expect(queue.full).toBe(true);
    const app = await withOwn(at, started);
    const box = await engineBox();
    const fake = boxTransport(box, { streams: true, key: box.owner.engineKey! });
    const runtime = await withMachines({
      computers: app.runtime,
      store: machines,
      transport: fake.transport,
      pkg: PKG,
      deviceName: "Studio Mac",
    });
    onTestFinished(() => runtime.close());
    runtime.add("box");
    const stopped = await until(
      runtime.client.store,
      ({ connection: { machine } }) => machine?.run?.status === "stopped" && machine.run,
    );
    expect(stopped.results.connect).toEqual({ state: "removals-full", waiting: "Study" });
    expect(fake.dials).toEqual([]);
    const { code } = (await here.owner.call("device.code.create", { host: null })) as {
      code: string;
    };
    expect(await runtime.connect(engineLink(`127.0.0.1:${here.port}`, code))).toMatchObject({
      kind: "failed",
      reason: expect.stringContaining("Study"),
    });
    expect(await here.devices()).toHaveLength(1);
    expect(queue.full).toBe(true);
  });

  it.each([false, true])(
    "#6058: a later write never lists a background join refused by secure storage, previous sign-in %s",
    async (replace) => {
      const at = mac();
      await ownWithABot(at);
      const first = await background(at.home);
      if (replace) {
        await typed(at, first);
        await first.close();
      }
      const before = await keptAt(at);
      const engine = replace
        ? await background(at.home, { port: await freePort(first.port) })
        : first;
      const box = fakeBox();
      let available = true;
      box.available = async () => available;
      const store = sealedComputerStore(at.kept, box);
      const { here } = await start(at, {
        store,
        open: (url, host) => {
          available = false;
          return dropRevoke(url, host);
        },
      });
      expect(here.status().offer).toBe("unfinished");
      const waiting = await engine.devices();
      expect(waiting).toHaveLength(before.length + 1);
      const listed = listedOf(await here.store.load());
      expect(listed).toEqual(before);
      available = true;
      const other = {
        host: "other.example.com",
        name: "Office",
        device: { id: "other", token: "stand-in" },
        current: false,
      };
      expect(await here.store.save({ ...other, others: listed })).toBe(true);
      await here.quit();
      expect(await keptAt(at)).toEqual([other, ...before]);
      const next = await start(at);
      expect((await engine.devices()).map(({ id }) => id)).toEqual(
        before.map(({ device }) => device.id),
      );
      expect(await keptAt(at)).toEqual([other, ...before]);
      await next.here.quit();
    },
  );

  it("#6058: a join approved after the app opens still needs a saved sign-in", async () => {
    const at = mac();
    await ownWithABot(at);
    const there = await background(at.home, { waitForYes: "always" });
    const tablet = await answering(there.owner, there.port);
    const box = fakeBox();
    let available = true;
    box.available = async () => available;
    const store = sealedComputerStore(at.kept, box);
    const { told, open } = tellsOfWait(dropRevoke);
    const { here } = await start(at, { store, open, startMs: 0 });
    await told;
    expect(await here.store.load()).toBeNull();
    available = false;
    await tablet.says(true);
    await vi.waitFor(() => expect(here.status().offer).toBe("unfinished"));
    await here.quit();
    expect(await there.devices()).toHaveLength(2);
    expect(await store.load()).toBeNull();
    available = true;
    await store.cancelled!.flush();
    await start(at);
    expect((await there.devices()).map(({ name }) => name)).toEqual(["Tablet"]);
    expect(await keptAt(at)).toEqual([]);
  });

  it("#6058: a saved background device clears its stale removal on restart without another dial", async () => {
    const at = mac();
    await ownWithABot(at);
    const there = await background(at.home);
    const store = sealedComputerStore(at.kept, fakeBox());
    const first = await start(at, { store });
    await first.here.quit();
    const [kept] = await keptAt(at);
    const slot = store.cancelled!.reserve("Study");
    if ("waiting" in slot) throw new Error("Full too soon");
    slot.remember({
      engineId: there.engine.engineId,
      key: there.owner.engineKey!,
      deviceId: kept!.device.id,
      token: kept!.device.token,
    });
    await store.cancelled!.flush();
    expect(readdirSync(at.run).some((name) => name.startsWith("kept.cancelled-"))).toBe(true);
    const next = await start(at);
    expect(next.dialled).toEqual([]);
    expect(await there.devices()).toMatchObject([{ id: kept!.device.id }]);
    expect(readdirSync(at.run).some((name) => name.startsWith("kept.cancelled-"))).toBe(false);
  });

  it("#6058: a lost connection while removing an unsaved background join is retried on the next start", async () => {
    const at = mac();
    const { devices } = await background(at.home);
    const kept = sealedComputerStore(at.kept, fakeBox());
    const first = await start(at, {
      store: { ...kept, save: async () => false },
      open: dropRevoke,
    });
    expect(first.here.status()).toMatchObject({ joined: false, offer: "unfinished" });
    await first.here.quit();
    expect(await devices()).toHaveLength(1);
    expect(await keptAt(at)).toEqual([]);
    const next = await start(at);
    expect(next.here.status()).toMatchObject({ joined: false, offer: "unfinished" });
    await vi.waitFor(async () => {
      expect(await devices()).toEqual([]);
      expect(readdirSync(at.run).filter((name) => name.startsWith("kept.cancelled-"))).toEqual([]);
    });
  });

  it("#4124: a session that couldn't be kept is let go of at the engine", async () => {
    const at = mac();
    const { devices } = await background(at.home);
    const kept = sealedComputerStore(at.kept, fakeBox());
    const { here } = await start(at, { store: { load: kept.load, save: async () => false } });
    expect(here.status()).toMatchObject({ joined: false, offer: "unfinished" });
    expect(await devices()).toEqual([]);
    await offers(at, "unfinished", devices);
  });
});

describe("the app's own engine", () => {
  it("#4124: with a bot of its own both run, and nothing of its own is moved or changed", async () => {
    const at = mac();
    await ownWithABot(at);
    const { owner } = await background(at.home);
    await createBot(owner, "Ada");
    const before = everything(at.own);
    const first = await start(at);
    expect(everything(at.own)).toEqual(before);
    expect(first.here.engine).toBeNull();
    const { runtime } = await withOwn(at, first);
    // The engine lets the app in before it sends its bots: the first list it sends is what counts.
    const bots = await until(
      runtime.client.store,
      (state) => state.discovery.botsRead != null && state.bots,
    );
    expect(bots.map((bot) => bot.name)).toEqual(["Mia"]);
    expect(runtime.client.state.connection.otherComputer).toMatchObject({ current: false });
    expect(owner.state.bots.map((bot) => bot.name)).toEqual(["Ada"]);
  });

  it("#4124: the look at it changes nothing on disk, and what can't be told counts as bots", async () => {
    const at = mac();
    // Never made: nothing there, and nothing is made.
    expect(holdsNothing(at.own)).toBe(true);
    expect(existsSync(at.own)).toBe(false);
    const looked = (home: string) => {
      const before = everything(home);
      const empty = holdsNothing(home);
      expect(everything(home)).toEqual(before);
      return empty;
    };
    // An engine that ran and holds nothing.
    await (await background(at.own, { app: true })).close();
    expect(looked(at.own)).toBe(true);
    // Changes an engine left without closing, which its record's own file doesn't show.
    const left = join(at.own, "record.sqlite-wal");
    writeFileSync(left, "changes");
    expect(looked(at.own)).toBe(false);
    writeFileSync(left, "");
    expect(looked(at.own)).toBe(true);
    // A record that can't be read, or opened, or isn't one.
    const record = join(at.own, "record.sqlite");
    chmodSync(record, 0o000);
    expect(looked(at.own)).toBe(false);
    chmodSync(record, 0o600);
    writeFileSync(record, "not a record");
    expect(looked(at.own)).toBe(false);
    // A link in its place, and a folder of something else.
    const link = join(at.run, "link");
    symlinkSync(at.own, link);
    expect(looked(link)).toBe(false);
    const other = join(at.run, "other");
    mkdirSync(other);
    expect(looked(other)).toBe(true);
    writeFileSync(join(other, "letter.txt"), "Dear");
    expect(looked(other)).toBe(false);
  });

  it("#4124: a bot or a chat in its record counts", async () => {
    const at = mac();
    await ownWithABot(at);
    expect(holdsNothing(at.own)).toBe(false);
  });

  it("#4124: a Google account in its record counts, and a subscription alone doesn't", async () => {
    const at = mac();
    await (await background(at.own, { app: true })).close();
    const put = (sql: string) => {
      const db = new DatabaseSync(join(at.own, "record.sqlite"));
      db.exec(sql);
      db.close();
    };
    put(`INSERT INTO subscriptions (id, agent, name, home, created_at)
      VALUES ('work', 'codex', 'Work', '/stand-in/work', 1)`);
    expect(holdsNothing(at.own)).toBe(true);
    put(`INSERT INTO connections
      (id, provider, address, connected_by, state, scopes_json, connected_at, revision, reported)
      VALUES ('account', 'google', 'ada@example.com', 'person', 'connected', '[]', 1, 1, 1)`);
    const before = everything(at.own);
    expect(holdsNothing(at.own)).toBe(false);
    expect(everything(at.own)).toEqual(before);
    // So both run, and the account stays where it was connected.
    await background(at.home);
    const { here } = await start(at);
    expect(here.engine).toBeNull();
    expect(here.status()).toMatchObject({ joined: true, offer: null });
  });

  it("#4124: a record from before accounts existed counts, since it can't be told", () => {
    const at = mac();
    mkdirSync(at.own);
    const db = new DatabaseSync(join(at.own, "record.sqlite"));
    // The last schema with no table of accounts.
    migrateTo(db, 65);
    db.close();
    const before = everything(at.own);
    expect(holdsNothing(at.own)).toBe(false);
    expect(everything(at.own)).toEqual(before);
  });

  it("#4124: other computers kept before stay kept through a join that ends late", async () => {
    const at = mac();
    const { devices } = await background(at.home);
    const office: KeptComputer = {
      host: "office.example.com",
      device: { id: "d-1", token: "token" },
      name: null,
      current: false,
      engineId: "office",
    };
    await sealedComputerStore(at.kept, fakeBox()).save(office);
    // The app opens before the look has ended, and nothing has asked for the list yet.
    const { here } = await start(at, { startMs: 0 });
    await vi.waitFor(() => expect(here.status().joined).toBe(true));
    const kept = await keptAt(at);
    expect(kept.map((each) => each.host)).toEqual([office.host, expect.stringMatching(/^127\./)]);
    expect(kept[1]!.device.id).toBe((await devices())[0]!.id);
    // What the rest of the app reads and writes leaves this one out, and never loses it.
    expect(await here.store.load()).toEqual(office);
    expect(await here.store.save(null)).toBe(true);
    expect((await keptAt(at)).map((each) => each.host)).toEqual([kept[1]!.host]);
  });
});

describe("each state the background engine can be in", () => {
  it("#4124: a folder or socket that isn't an engine's own is taken as not there, and no link is followed", async () => {
    const at = mac();
    const { engine, devices } = await background(at.home);
    const none = async (home: string, why: string) => {
      const { here, dialled } = await start({ ...at, home });
      expect(here.status(), why).toEqual({
        engine: { state: "none" },
        joined: false,
        offer: null,
      });
      expect(here.engine, why).toBeNull();
      expect(dialled, why).toEqual([]);
    };
    const made = (name: string) => {
      const folder = join(at.run, name);
      mkdirSync(folder, { mode: 0o700 });
      return folder;
    };
    await none(join(at.run, "nothing"), "no folder");
    await none(made("a"), "no socket");
    const file = made("b");
    writeFileSync(controlPath(file), "");
    await none(file, "a file for a socket");
    const socketLink = made("c");
    symlinkSync(controlPath(at.home), controlPath(socketLink));
    await none(socketLink, "a link to the socket");
    const folderLink = join(at.run, "d");
    symlinkSync(at.home, folderLink);
    await none(folderLink, "a link to the folder");
    chmodSync(at.home, 0o777);
    await none(at.home, "a folder others may write to");
    chmodSync(at.home, 0o700);
    const uid = process.getuid!();
    const another = vi.spyOn(process, "getuid").mockReturnValue(uid + 1);
    await none(at.home, "another user's folder");
    another.mockRestore();
    expect(await devices()).toEqual([]);
    expect(engine.engineId).toBeTruthy();
  });

  it.each([
    [
      "starting after an update",
      { ok: false, reason: "settling", version: "2.0.0" },
      { state: "starting", version: "2.0.0" },
    ],
    ["starting", { ok: false, reason: "starting" }, { state: "starting", version: null }],
    [
      "held closed after a failed update",
      { ok: false, reason: "held", why: "failing", version: "2.0.0", failures: 3 },
      { state: "held", version: "2.0.0", why: "failing" },
    ],
    [
      "held closed with no copy of its record",
      { ok: false, reason: "held", why: "no-copy", version: "2.0.0" },
      { state: "held", version: "2.0.0", why: "no-copy" },
    ],
    [
      "held closed by a file it can't use",
      { ok: false, reason: "held", why: "blocked", version: "2.0.0" },
      { state: "held", version: "2.0.0", why: "blocked", stays: true },
    ],
    [
      "held closed by a file it names, with a service that tries again",
      {
        ...{ ok: false, reason: "busy", closed: "held", why: "blocked", version: "2.0.0" },
        ...{ service: true, detail: `Another program is using ${"a".repeat(600)}.` },
      },
      {
        ...{ state: "held", version: "2.0.0", why: "blocked", stays: true, retries: true },
        reason: `Another program is using ${"a".repeat(475)}`,
      },
    ],
    [
      "too old to say which it is",
      { ok: true, port: 1, version: "0.1.0" },
      { state: "too-old", version: "0.1.0" },
    ],
    [
      "too old to know the question",
      { ok: false, reason: "unknown request" },
      { state: "too-old", version: null },
    ],
    ["busy", { ok: false, reason: "busy" }, { state: "no-answer" }],
    ["saying nothing that can be read", "hello\n", { state: "no-answer" }],
    ["not answering", null, { state: "no-answer" }],
  ])(
    "#4124: an engine %s is told apart, and none is started in its place",
    async (_, said, state) => {
      const at = mac();
      const { asked } = await standIn(at.home, () => said);
      const { here, client, dialled } = await start(at, { lookMs: 100, retryFirstMs: 60_000 });
      expect(here.status()).toEqual({ engine: state, joined: false, offer: null });
      expect(client!.state.connection).toMatchObject({ status: "reconnecting", error: null });
      expect(dialled).toEqual([]);
      // No code was asked for.
      expect(asked).toEqual(["status"]);
      expect(existsSync(at.own)).toBe(false);
    },
  );

  it("#4124: an engine that speaks another protocol is too old, and keeps no device", async () => {
    const at = mac();
    const { devices } = await background(at.home);
    const { here } = await start(at, {
      retryFirstMs: 60_000,
      open: (url) => {
        const socket = dial(url);
        const send = socket.send.bind(socket);
        socket.send = (data) => send(String(data).replace(/"protocol":\d+/, '"protocol":0'));
        return socket;
      },
    });
    expect(here.status()).toMatchObject({
      engine: { state: "too-old", version: expect.any(String) },
      joined: false,
      offer: null,
    });
    expect(await devices()).toEqual([]);
    // Nothing was joined: once it can be, a later start does.
    expect((await start(at)).here.status()).toMatchObject({ joined: true });
  });

  it("#4124: an engine that speaks another protocol is asked for one code, until its version changes", async () => {
    const at = mac();
    // A real engine, in another folder, that refuses the protocol; what answers for it is counted.
    const { engine, owner, port } = await background(join(at.run, "real"));
    const { code } = (await owner.call("device.code.create", {})) as { code: string };
    let version = "1.0.0";
    const { asked } = await standIn(at.home, () => ({
      ok: true,
      engineId: engine.engineId,
      port,
      version,
      sharing: true,
      code,
    }));
    const { here } = await start(at, {
      // Later than either version it says: it is too old, not too new.
      version: "3.0.0",
      open: (url) => {
        const socket = dial(url);
        const send = socket.send.bind(socket);
        socket.send = (data) => send(String(data).replace(/"protocol":\d+/, '"protocol":0'));
        return socket;
      },
    });
    const times = (request: string) => asked.filter((each) => each === request).length;
    const looks = times("status");
    // It says so all along, not only between two looks.
    const said = new Set<string>();
    while (times("status") <= looks + 3) {
      said.add(JSON.stringify(here.status().engine));
      await new Promise((next) => setImmediate(next));
    }
    expect([...said].map((each) => JSON.parse(each))).toEqual([
      { state: "too-old", version: "1.0.0" },
    ]);
    expect(times("code")).toBe(1);
    version = "2.0.0";
    await vi.waitFor(() => expect(times("code")).toBe(2), 10_000);
  });

  it("#4124: one joined before says stopped when nothing runs there, and gone when its folder is", async () => {
    const at = mac();
    const { close } = await background(at.home);
    const first = await start(at);
    await connected(first.client!);
    await first.quit();
    await close();
    const stopped = await start(at, { retryFirstMs: 60_000 });
    expect(stopped.here.status()).toEqual({
      engine: { state: "stopped", service: false, launcher: false },
      joined: true,
      offer: null,
    });
    // It never opens on an empty engine of its own without saying why.
    expect(stopped.client!.state.connection.status).toBe("reconnecting");
    expect(stopped.dialled).toEqual([]);
    await stopped.quit();
    const gone = await start({ ...at, home: join(at.run, "x") }, { retryFirstMs: 60_000 });
    expect(gone.here.status()).toEqual({ engine: { state: "gone" }, joined: true, offer: null });
    expect(existsSync(at.own)).toBe(false);
  });

  it("#4124: a stopped engine says whether this Mac has its service, and whether Start can work", async () => {
    const at = mac();
    const { close } = await background(at.home);
    const first = await start(at);
    await connected(first.client!);
    await first.quit();
    await close();
    const service = join(at.person, "Library", "LaunchAgents", "dev.clawtrate.engine.plist");
    const launcher = join(at.person, ".local", "bin", "clawtrate-engine");
    const facts = async () => {
      const again = await start(at, { retryFirstMs: 60_000 });
      const shown = again.here.shown();
      await again.quit();
      return { service: shown?.service, launcher: shown?.launcher };
    };
    expect(await facts()).toEqual({ service: false, launcher: false });
    await installService(at.person, at.home, { path: "/usr/bin:/bin" });
    expect(await facts()).toEqual({ service: true, launcher: false });
    // The program is never opened for it.
    mkdirSync(join(launcher, ".."), { recursive: true });
    writeFileSync(launcher, "", { mode: 0o000 });
    expect(await facts()).toEqual({ service: true, launcher: true });
    // Another engine's service is in the way: Start would take its place.
    rmSync(service);
    await installService(at.person, join(at.run, "other"), { path: "/usr/bin:/bin" });
    expect(await facts()).toEqual({ service: false, launcher: false });
    rmSync(service);
    expect(await facts()).toEqual({ service: false, launcher: true });
    // A link to nowhere runs nothing, so it isn't there.
    rmSync(launcher);
    symlinkSync(join(at.person, "nowhere"), launcher);
    expect(await facts()).toEqual({ service: false, launcher: false });
    // Both are told only while it is stopped.
    rmSync(launcher);
    writeFileSync(launcher, "", { mode: 0o000 });
    await background(at.home);
    const app = await start(at);
    await connected(app.client!);
    expect(app.here.shown()).toMatchObject({ state: "open", app: "on" });
    expect(app.here.shown()).not.toHaveProperty("launcher");
    expect(app.here.shown()).not.toHaveProperty("service");
  });

  it("#4124: a phone's code from this Mac's background bots is for the Wi-Fi once a phone can get in, alone and beside the app's own", async () => {
    const at = mac();
    const { owner, port } = await background(at.home, { lan: wifi });
    const alone = await start(at);
    const runtime = await onlyThose(at, alone);
    expect(alone.client!.state.connection).toMatchObject({ phoneCodes: true });
    // Beside bots of the app's own, those are the ones in use.
    const other = { ...mac(), home: at.home };
    await ownWithABot(other);
    const started = await start(other);
    const beside = await withOwn(other, started, { background: started.here });
    await connected(listedClient(beside));
    await beside.runtime.use("other");
    // No way in: no code, rather than one for an address only this Mac reaches.
    for (const each of [runtime, beside.runtime])
      expect(await each.phoneCode()).toEqual({ kind: "failed" });
    const on = (await owner.call("lan.on", {})) as { port: number; pin: string };
    expect(on.port).not.toBe(port);
    for (const each of [runtime, beside.runtime]) {
      const made = await each.phoneCode();
      if (made.kind !== "made") throw new Error("no code");
      expect(new URL(made.link).searchParams.get("host")).toBe(`127.0.0.1:${on.port}`);
      expect(made.link).toContain(on.pin);
    }
  });

  it("#5146: a phone's code names the port another program holds, and is made at the next ask once it is free", async () => {
    const { at, port, free } = await heldAfter(async () => {
      const at = mac();
      const lan = { ...wifi, firstPort: await portOfItsOwn() };
      const first = await background(at.home, { lan });
      const { port } = (await first.owner.call("lan.on", {})) as { port: number };
      await first.close();
      return { at, port };
    });
    await background(at.home, { lan: wifi });
    const app = await start(at);
    const runtime = await onlyThose(at, app);
    expect(await runtime.phoneCode()).toEqual({ kind: "port-taken", port });
    await free();
    const made = await runtime.phoneCode();
    if (made.kind !== "made") throw new Error("no code");
    expect(new URL(made.link).searchParams.get("host")).toBe(`127.0.0.1:${port}`);
  });

  it("#4124: with the Wi-Fi on and no network here, a phone's code says so", async () => {
    const at = mac();
    const { owner } = await background(at.home, { lan: { ...wifi, addresses: () => [] } });
    const app = await start(at);
    const runtime = await onlyThose(at, app);
    expect(await runtime.phoneCode()).toEqual({ kind: "failed" });
    await owner.call("lan.on", {});
    await until(app.client!.store, ({ connection }) => connection.lan?.listening === true);
    expect(await runtime.phoneCode()).toEqual({ kind: "no-network" });
  });

  it("#5146: an engine from before this names no port, and the page says what it did", async () => {
    const at = mac();
    await background(at.home);
    const app = await start(at);
    const runtime = await onlyThose(at, app);
    const refusal = new EngineRefusal("No phone can reach this computer yet.");
    vi.spyOn(app.client!, "call").mockRejectedValue(refusal);
    expect(await runtime.phoneCode()).toEqual({ kind: "failed" });
  });

  it("#4124: after a lost key the page's own way works from start to end: a new key and a code, both made in the app, and a phone in with it", async () => {
    const at = mac();
    // Each of its listeners closes and opens again on its port: one no other server is given.
    const lan = { ...wifi, firstPort: await portOfItsOwn() };
    const options = { lan, waitForYes: "always" } as const;
    const first = await background(at.home, { ...options, port: await portOfItsOwn() });
    const before = await start(at);
    await connected(before.client!);
    // One that may say yes, which the new key then shuts out.
    await answering(first.owner, first.port);
    const { pin: lost } = (await first.owner.call("lan.on", {})) as { pin: string };
    await before.quit();
    await first.close();
    rmSync(join(at.home, "lan", "key.pem"));

    const engine = await background(at.home, { ...options, shares: false, log: () => {} });
    const app = await start(at);
    const runtime = await onlyThose(at, app);
    expect(await runtime.phoneCode()).toEqual({ kind: "no-key", why: "gone" });
    app.here.attach({
      restart: () => "restarting",
      own: () => null,
      addKept: async () => false,
      add: async () => ({ kind: "failed", name: "This Mac" }),
    });
    expect(await app.here.press.newKey(drawn(app.here))).toEqual({ kind: "done" });

    const made = await runtime.phoneCode();
    if (made.kind !== "made") throw new Error("no code");
    const link = parseEngineLink(made.link)!;
    expect(link.key).not.toBe(lost);
    const shown: string[] = [];
    const phone = createEngineClient({
      pair: { code: link.code, name: "iPhone" },
      onPaired() {},
      here: false,
      open: (url) => {
        const socket = new WebSocket(url, { rejectUnauthorized: false });
        socket.once("upgrade", (response) => {
          const { publicKey } = (response.socket as TLSSocket).getPeerX509Certificate()!;
          shown.push(pinOf(publicKey));
        });
        return socket as unknown as EngineSocket;
      },
    });
    onTestFinished(() => phone.stop());
    // The Wi-Fi's listener speaks TLS alone, here at this computer's own address.
    void phone.connect({ url: `wss://${link.host}/ws` });
    await connected(phone);
    expect(shown).toEqual([link.key]);
    expect((await engine.devices()).map(({ name }) => name).toSorted()).toEqual([
      "Studio Mac",
      "Tablet",
      "iPhone",
    ]);
    expect(engine.owner.state.joining?.requests ?? []).toEqual([]);
  });

  it("#4124: a start never waits longer than its limit, whatever the engine does", async () => {
    const at = mac();
    await standIn(at.home, () => null);
    const began = performance.now();
    const { here, client } = await start(at, { lookMs: 60_000, startMs: 200 });
    expect(performance.now() - began).toBeLessThan(3_000);
    expect(here.status()).toEqual({ engine: { state: "no-answer" }, joined: false, offer: null });
    expect(client!.state.connection.status).toBe("reconnecting");
  });

  it("#4124: the app joins by itself once an engine that was starting opens", async () => {
    const at = mac();
    // It ran here before and keeps its sharing on: off for a moment, it would only be offered.
    await (await background(at.home)).close();
    const starting = await standIn(at.home, () => ({ ok: false, reason: "settling" }));
    const { here, client } = await start(at);
    expect(here.status().engine).toEqual({ state: "starting", version: null });
    await starting.close();
    const { devices } = await background(at.home);
    await connected(client!);
    expect(here.status()).toMatchObject({ engine: { state: "open" }, joined: true, offer: null });
    expect(await devices()).toHaveLength(1);
  });

  it("#4124: after the engine starts again on another port the app is back by itself, as the same device", async () => {
    const at = mac();
    const first = await background(at.home);
    const { client, dialled } = await start(at);
    await connected(client!);
    const [device] = await first.devices();
    await first.close();
    await until(client!.store, (state) => state.connection.status === "reconnecting");
    const again = await background(at.home, { port: await freePort(first.port) });
    await connected(client!);
    expect(await again.devices()).toMatchObject([{ id: device!.id }]);
    // It dialled only where the engine said it was.
    expect(new Set(dialled)).toEqual(
      new Set([first.port, again.port].map((port) => `ws://127.0.0.1:${port}/ws`)),
    );
    expect((await keptAt(at))[0]!.host).toBe(`127.0.0.1:${again.port}`);
  });

  it("#4124: the app uses the session only with the engine it joined, and doesn't follow another in this start", async () => {
    const at = mac();
    const first = await background(at.home);
    const { here, client, dialled } = await start(at);
    await connected(client!);
    await first.close();
    const id = "00000000-0000-4000-8000-000000000000";
    await standIn(at.home, () => ({ ok: true, engineId: id, port: first.port, version: "2.0.0" }));
    const before = dialled.length;
    await vi.waitFor(() => expect(here.status().engine).toEqual({ state: "gone" }));
    expect(client!.state.connection.status).toBe("reconnecting");
    expect(dialled).toHaveLength(before);
  });
});

/** A port nothing listens on, other than `not`. */
async function freePort(not: number): Promise<number> {
  const port = await portOfItsOwn();
  return port === not ? freePort(not) : port;
}

describe("starting and updating this Mac's background engine", () => {
  const PATH = "/made/up/person/bin:/usr/bin:/bin";
  const SPEED = { retryFirstMs: 60_000, answersMs: 5_000, updateLookMs: 20 };

  /** One this app joined before and has stopped, with its program and its service. */
  async function stoppedBefore(at: Mac, more: Parameters<typeof start>[1] = {}) {
    const { close } = await background(at.home);
    const first = await start(at);
    await connected(first.client!);
    await first.quit();
    await close();
    mkdirSync(at.person, { recursive: true });
    const program = standInProgram(at.person);
    await installService(at.person, at.home, { path: PATH });
    const app = await start(at, { ...SPEED, ...more });
    expect(app.here.shown()).toEqual({
      state: "stopped",
      service: true,
      launcher: true,
      app: "on",
    });
    app.here.attach({
      restart: () => "restarting",
      own: () => null,
      addKept: async () => false,
      add: async () => ({ kind: "failed", name: "This Mac" }),
    });
    return { ...app, program, ran: () => program.runs().map(({ args }) => args) };
  }

  /** One of an earlier version, whose `now` the test changes, with its program and its service. */
  async function tooOld(at: Mac, more: Parameters<typeof start>[1] = {}) {
    const now = { version: "0.1.0", turnsRunning: false };
    const { close } = await standIn(at.home, () => ({ ok: true, engineId: "made-up", ...now }));
    mkdirSync(at.person, { recursive: true });
    const program = standInProgram(at.person);
    await installService(at.person, at.home, { path: PATH });
    const app = await start(at, { ...SPEED, ...more });
    expect(app.here.shown()).toEqual({
      state: "too-old",
      version: "0.1.0",
      launcher: true,
      app: "on",
    });
    app.here.attach({
      restart: () => "restarting",
      own: () => null,
      addKept: async () => false,
      add: async () => ({ kind: "failed", name: "This Mac" }),
    });
    /** The new version in its place: an engine this app can join. */
    const updated = async () => {
      await close();
      await background(at.home);
    };
    return { ...app, now, updated, program, ran: () => program.runs().map(({ args }) => args) };
  }
  const updateOf = (here: ThisMac) => here.shown()?.update;

  /** One held closed after an update, with the version from before kept beside its program. */
  async function heldClosed(at: Mac, { kept = "1.9.0" as string | null } = {}) {
    const now: { said: object } = { said: { ok: false, reason: "held", version: "2.0.0" } };
    Object.assign(now.said, { why: "failing", detail: "Words of its own." });
    const { close } = await standIn(at.home, () => now.said);
    mkdirSync(at.person, { recursive: true });
    const program = standInProgram(at.person);
    if (kept !== null) program.keep(kept);
    await installService(at.person, at.home, { path: PATH });
    const app = await start(at, SPEED);
    expect(app.here.shown()).toEqual({
      state: "held",
      version: "2.0.0",
      why: "failing",
      launcher: true,
      ...(kept !== null && { back: kept }),
      app: "on",
    });
    app.here.attach({
      restart: () => "restarting",
      own: () => null,
      addKept: async () => false,
      add: async () => ({ kind: "failed", name: "This Mac" }),
    });
    return { ...app, now, close, program, ran: () => program.runs().map(({ args }) => args) };
  }

  it("#4124: Start runs `service install` once, waits until the engine answers, and the app connects to it", async () => {
    const at = mac();
    const { here, client, program, ran } = await stoppedBefore(at);
    const file = join(at.person, "Library", "LaunchAgents", "dev.clawtrate.engine.plist");
    const before = readFileSync(file, "utf8");
    const answer = here.press.start(drawn(here));
    await vi.waitFor(() => expect(ran()).toEqual(["[service] [install] [--json]"]), 10_000);
    // A second press meanwhile does nothing, and says so.
    expect(await here.press.start(drawn(here))).toMatchObject({ kind: "busy" });
    expect(program.runs()[0]!.env).toEqual({ HOME: at.person, PATH });
    await background(at.home);
    program.say({ installed: true, running: true });
    expect(await answer).toEqual({ kind: "done" });
    expect(here.shown()).toMatchObject({ state: "open", app: "on" });
    await connected(client!);
    expect(ran()).toHaveLength(1);
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("#4124: each way Start doesn't go through says why, with nothing of the program's own words", async () => {
    const at = mac();
    const { here, program, ran } = await stoppedBefore(at, { answersMs: 50 });
    const ends = [
      [{ refused: "port-in-use", port: 4999, message: "Words of its own." }, "port-in-use", 4999],
      [{ refused: "port-in-use", port: "4999; more" }, "port-in-use"],
      [{ refused: "no-session", message: "Words of its own." }, "no-session"],
      [{ refused: "unit-value" }, "failed"],
      ["Words of its own.\n", "failed"],
      // It says it runs, and nothing answers.
      [{ installed: true, running: true }, "no-answer"],
    ] as const;
    for (const [index, [said, why, port]] of ends.entries()) {
      const answer = here.press.start(drawn(here));
      await vi.waitFor(() => expect(ran()).toHaveLength(index + 1), 10_000);
      program.say(said);
      expect(await answer).toEqual({
        kind: "not-started",
        why,
        ...(port !== undefined && { port }),
      });
    }
    expect(here.shown()).toMatchObject({ state: "stopped" });
  });

  it("#4124: Start names Login Items where macOS lists the bots there as Clawtrate, and only where that may be why", async () => {
    const at = mac();
    const { here, program, ran } = await stoppedBefore(at, { answersMs: 50, system: "22.0.0" });
    const file = join(at.person, "Library", "LaunchAgents", "dev.clawtrate.engine.plist");
    const ends = async (said: unknown) => {
      const answer = here.press.start(drawn(here));
      const runs = ran().length;
      await vi.waitFor(() => expect(ran()).toHaveLength(runs + 1), 10_000);
      program.say(said);
      return answer;
    };
    const items = { loginItems: true };
    expect(await ends({ refused: "unit-value" })).toEqual({
      kind: "not-started",
      why: "failed",
      ...items,
    });
    expect(await ends({ installed: true, running: true })).toEqual({
      kind: "not-started",
      why: "no-answer",
      ...items,
    });
    expect(await ends({ refused: "no-session" })).toEqual({
      kind: "not-started",
      why: "no-session",
    });
    // One set up before macOS was told the app's name is listed by another.
    const text = readFileSync(file, "utf8");
    const unnamed = text.replace(
      / *<key>AssociatedBundleIdentifiers<\/key>\n[^]*?<\/(array|string)>\n/,
      "",
    );
    expect(unnamed).not.toBe(text);
    writeFileSync(file, unnamed);
    expect(await ends({ refused: "unit-value" })).toEqual({ kind: "not-started", why: "failed" });
  });

  it("#4124: Start that takes too long says so, and the next press waits for the same run", async () => {
    const at = mac();
    const { here, program, ran } = await stoppedBefore(at, { serviceMs: 100 });
    expect(await here.press.start(drawn(here))).toEqual({ kind: "not-started", why: "slow" });
    await vi.waitFor(() => expect(ran()).toHaveLength(1), 10_000);
    expect(await here.press.start(drawn(here))).toEqual({ kind: "not-started", why: "slow" });
    expect(ran()).toHaveLength(1);
    program.say({ refused: "no-session" });
  });

  it("#4124: Start from a page out of date, or where it can't work, runs nothing", async () => {
    const at = mac();
    const { here, program, ran } = await stoppedBefore(at);
    expect(await here.press.start({ state: "no-answer", app: "on" })).toEqual({ kind: "changed" });
    expect(await here.press.update(drawn(here))).toMatchObject({ kind: "refused" });
    // Its program went since the page was drawn.
    rmSync(program.link);
    const shown = drawn(here);
    expect(await here.press.start(shown)).toMatchObject({ kind: "refused" });
    // It runs again: there is nothing to start.
    await background(at.home);
    expect(await here.press.start(shown)).toEqual({ kind: "changed" });
    expect(ran()).toEqual([]);
  });

  it("#4124: Update runs `update` once and answers at once; the page follows it, waits with it, and connects", async () => {
    const at = mac();
    const { here, client, now, updated, program, ran } = await tooOld(at);
    expect(await here.press.update(drawn(here))).toEqual({ kind: "done" });
    expect(updateOf(here)).toEqual({ state: "running" });
    await vi.waitFor(() => expect(ran()).toEqual(["[update] [--json]"]), 10_000);
    expect(program.runs()[0]!.env).toEqual({
      HOME: at.person,
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    });
    // A second press meanwhile runs nothing, and other presses aren't held.
    expect(await here.press.update(drawn(here))).toEqual({ kind: "changed" });
    expect(await here.press.look()).toEqual({ kind: "done" });
    now.turnsRunning = true;
    await vi.waitFor(() => expect(updateOf(here)).toEqual({ state: "waiting" }), 10_000);
    now.turnsRunning = false;
    await vi.waitFor(() => expect(updateOf(here)).toEqual({ state: "running" }), 10_000);
    await updated();
    program.say({ updated: true, from: "0.1.0", to: "0.2.0" });
    await connected(client!);
    expect(here.shown()).toMatchObject({ state: "open", app: "on" });
    expect(updateOf(here)).toBeUndefined();
    expect(ran()).toHaveLength(1);
  });

  it("#4124: each way an update doesn't go through says why, and the next press runs it again", async () => {
    const at = mac();
    const { here, program, ran } = await tooOld(at);
    const ends = [
      [{ refused: "no-feed", message: "Words of its own." }, { why: "no-feed" }],
      [{ refused: "bad-signature" }, { why: "bad-signature" }],
      [
        { refused: "no-room", missing: 1_000 },
        { why: "no-room", missing: 1_000 },
      ],
      [{ refused: "no-room", missing: "a lot" }, { why: "no-room" }],
      [{ refused: "rolled-back" }, { why: "rolled-back" }],
      [{ refused: "not-running" }, { why: "unfinished" }],
      // Its lock went before it was looked at.
      [{ refused: "busy" }, { why: "busy" }],
      [{ refused: "constructor" }, { why: "failed" }],
      [{ refused: "words nobody knows" }, { why: "failed" }],
      ["Words of its own.\n", { why: "failed" }],
      [{ updated: false, current: "0.1.0" }, { why: "newest" }],
      [{ updated: true, from: "0.1.0", to: "0.2.0" }, { why: "restart" }],
    ] as const;
    for (const [index, [said, why]] of ends.entries()) {
      expect(await here.press.update(drawn(here))).toEqual({ kind: "done" });
      expect(updateOf(here)).toEqual({ state: "running" });
      await vi.waitFor(() => expect(ran()).toHaveLength(index + 1), 10_000);
      program.say(said);
      await vi.waitFor(() => expect(updateOf(here)).toEqual({ state: "failed", ...why }), 10_000);
    }
  });

  it("#4124: Update isn't offered without the engine's program, or with a service that isn't its own", async () => {
    const at = mac();
    const { here, program, ran } = await tooOld(at);
    const shown = drawn(here);
    const service = join(at.person, "Library", "LaunchAgents", "dev.clawtrate.engine.plist");
    rmSync(service);
    expect(await here.press.update(shown)).toMatchObject({ kind: "refused" });
    expect(here.shown()).not.toHaveProperty("launcher");
    await installService(at.person, at.home, { path: PATH });
    rmSync(program.link);
    expect(await here.press.update(shown)).toMatchObject({ kind: "refused" });
    expect(await here.press.update({ state: "stopped", app: "on" })).toEqual({ kind: "changed" });
    expect(ran()).toEqual([]);
  });

  it("#4124: an update goes on after the app quits, and the next start shows where it stands", async () => {
    const at = mac();
    const { here, now, quit, program, ran } = await tooOld(at);
    expect(await here.press.update(drawn(here))).toEqual({ kind: "done" });
    await vi.waitFor(() => expect(ran()).toHaveLength(1), 10_000);
    await quit();
    const { pid } = program.runs()[0]!;
    // As the program holds its lock while it runs.
    writeFileSync(join(program.root, ".update.lock"), `${pid}\n`);
    const next = await start(at, SPEED);
    expect(updateOf(next.here)).toEqual({ state: "running" });
    next.here.attach({
      restart: () => "restarting",
      own: () => null,
      addKept: async () => false,
      add: async () => ({ kind: "failed", name: "This Mac" }),
    });
    expect(await next.here.press.update(drawn(next.here))).toEqual({ kind: "changed" });
    now.turnsRunning = true;
    await vi.waitFor(() => expect(updateOf(next.here)).toEqual({ state: "waiting" }), 10_000);
    // It ends without a new version: what it said is gone with the app that began it.
    program.say({ refused: "no-feed" });
    await vi.waitFor(
      () => expect(updateOf(next.here)).toEqual({ state: "failed", why: "failed" }),
      10_000,
    );
    expect(ran()).toHaveLength(1);
  });

  it("#4124: an update that failed while Clawtrate was closed says why at its next start, for a day", async () => {
    const at = mac();
    const { program, quit, here } = await tooOld(at);
    expect(updateOf(here)).toBeUndefined();
    await quit();
    const next = async (note: object) => {
      program.note({ result: "failed", step: "download", ...note });
      const app = await start(at, SPEED);
      const update = updateOf(app.here);
      await app.quit();
      return update;
    };
    expect(await next({ reason: "no-room", missing: 1_000 })).toEqual({
      state: "failed",
      why: "no-room",
      missing: 1_000,
    });
    expect(await next({ reason: "bad-signature" })).toEqual({
      state: "failed",
      why: "bad-signature",
    });
    // What was in its way then is no news now, and going back is no failed update.
    expect(await next({ reason: "busy" })).toBeUndefined();
    expect(await next({ result: "back", step: undefined, to: "1.0.0" })).toBeUndefined();
    expect(
      await next({ reason: "no-feed", endedAt: Date.now() - 25 * 60 * 60_000 }),
    ).toBeUndefined();
  });

  it("#4124: an update that ends without its own answer says why from what it left behind", async () => {
    const at = mac();
    const { here, program } = await tooOld(at);
    const lock = join(program.root, ".update.lock");
    writeFileSync(lock, `${process.pid}\n`);
    await here.press.look();
    expect(updateOf(here)).toEqual({ state: "running" });
    program.note({ result: "failed", reason: "no-feed", step: "look" });
    rmSync(lock);
    await vi.waitFor(
      () => expect(updateOf(here)).toEqual({ state: "failed", why: "no-feed" }),
      10_000,
    );
  });

  it("#4124: Go back runs `update --back` once and answers at once; the page follows it, and connects", async () => {
    const at = mac();
    const { here, client, close, program, ran } = await heldClosed(at);
    // What else a page put on it goes nowhere.
    const shown = { ...drawn(here), version: "9.9.9", path: "/tmp/x", args: ["--home", "/tmp/x"] };
    expect(await here.press.back(shown, "1.9.0")).toEqual({ kind: "done" });
    expect(updateOf(here)).toEqual({ state: "running", back: true });
    await vi.waitFor(() => expect(ran()).toEqual(["[update] [--back] [--json]"]), 10_000);
    expect(program.runs()[0]!.env).toEqual({
      HOME: at.person,
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    });
    // A second press meanwhile runs nothing.
    expect(await here.press.back(drawn(here), "1.9.0")).toEqual({ kind: "changed" });
    await close();
    await background(at.home);
    program.say({ back: true, from: "2.0.0", to: "1.9.0" });
    await connected(client!);
    expect(here.shown()).toMatchObject({ state: "open", app: "on" });
    expect(updateOf(here)).toBeUndefined();
    expect(here.shown()).not.toHaveProperty("back");
    expect(ran()).toHaveLength(1);
  });

  it("#4124: each way going back doesn't go through says why, and the next press runs it again", async () => {
    const at = mac();
    const { here, program, ran } = await heldClosed(at);
    const ends = [
      [{ refused: "no-previous", message: "Words of its own." }, { why: "no-previous" }],
      [{ refused: "record-newer" }, { why: "record-newer" }],
      [{ refused: "rolled-back" }, { why: "rolled-back" }],
      [{ refused: "not-running" }, { why: "unfinished" }],
      [{ refused: "disk-full" }, { why: "disk-full" }],
      [{ refused: "words nobody knows" }, { why: "failed" }],
      ["Words of its own.\n", { why: "failed" }],
      [{ back: true, from: "2.0.0", to: "1.9.0" }, { why: "restart" }],
    ] as const;
    for (const [index, [said, why]] of ends.entries()) {
      expect(await here.press.back(drawn(here), "1.9.0")).toEqual({ kind: "done" });
      await vi.waitFor(() => expect(ran()).toHaveLength(index + 1), 10_000);
      program.say(said);
      await vi.waitFor(
        () => expect(updateOf(here)).toEqual({ state: "failed", back: true, ...why }),
        10_000,
      );
    }
  });

  it("#4124: back on a version too old for this app, the page offers its update", async () => {
    const at = mac();
    const { here, now, program, ran } = await heldClosed(at);
    expect(await here.press.back(drawn(here), "1.9.0")).toEqual({ kind: "done" });
    await vi.waitFor(() => expect(ran()).toHaveLength(1), 10_000);
    now.said = { ok: true, engineId: "made-up", version: "0.1.0", turnsRunning: false };
    program.say({ back: true, from: "2.0.0", to: "0.1.0" });
    await vi.waitFor(
      () =>
        expect(here.shown()).toEqual({
          state: "too-old",
          version: "0.1.0",
          launcher: true,
          app: "on",
        }),
      10_000,
    );
  });

  it("#4124: going back after an update that failed says so of the update, beside the offer of a new one", async () => {
    const at = mac();
    const { here, now, program, ran } = await heldClosed(at);
    expect(await here.press.back(drawn(here), "1.9.0")).toEqual({ kind: "done" });
    await vi.waitFor(() => expect(ran()).toHaveLength(1), 10_000);
    now.said = { ok: true, engineId: "made-up", version: "0.1.0", turnsRunning: false };
    // What the program answers then, and leaves: it undid the update that never finished.
    program.note({ result: "rolled-back", to: "2.0.0" });
    program.say({ refused: "rolled-back" });
    await vi.waitFor(
      () =>
        expect(here.shown()).toMatchObject({
          state: "too-old",
          version: "0.1.0",
          update: { state: "failed", why: "rolled-back" },
        }),
      10_000,
    );
  });

  it("#4124: Go back from a page out of date, or where it can't work, runs nothing", async () => {
    const at = mac();
    const { here, now, program, ran } = await heldClosed(at);
    const shown = drawn(here);
    const changed = { kind: "changed" };
    expect(await here.press.back({ ...shown, state: "too-old" }, "1.9.0")).toEqual(changed);
    // Another version than the one on its button, or none where one was named.
    expect(await here.press.back(shown, "1.8.0")).toEqual(changed);
    expect(await here.press.back(shown, null)).toEqual(changed);
    program.keep("1.8.0");
    expect(await here.press.back(shown, "1.9.0")).toEqual(changed);
    expect(here.shown()).toMatchObject({ state: "held", back: "1.8.0" });
    // Its program went.
    rmSync(program.link);
    expect(await here.press.back(shown, null)).toMatchObject({ kind: "refused" });
    expect(here.shown()).not.toHaveProperty("back");
    // It opened since.
    now.said = { ok: false, reason: "starting" };
    expect(await here.press.back(shown, "1.9.0")).toEqual(changed);
    expect(ran()).toEqual([]);
  });

  it.each([
    ["#5673", "its copy is gone", { why: "failing", copyGone: true }, {}],
    [
      "#5672",
      "a file is in the way",
      { why: "blocked", service: true },
      { why: "blocked", reason: "Words of its own.", retries: true },
    ],
  ] as const)(
    "%s: Go back isn't offered while %s, and one from a page already open runs nothing",
    async (_issue, _when, said, why) => {
      const { here, now, ran } = await heldClosed(mac());
      const shown = drawn(here);
      expect(here.shown()).toHaveProperty("back", "1.9.0");
      Object.assign(now.said, said);
      expect(await here.press.back(shown, "1.9.0")).toEqual({ kind: "changed" });
      expect(here.shown()).toEqual({ state: "held", version: "2.0.0", app: "on", ...why });
      expect(await here.press.back(drawn(here), null)).toMatchObject({ kind: "refused" });
      expect(ran()).toEqual([]);
    },
  );

  it("#4124: with no version kept that can be named, the page names none, and Go back still asks", async () => {
    const at = mac();
    const { here, program, ran } = await heldClosed(at, { kept: null });
    expect(await here.press.back(drawn(here), null)).toEqual({ kind: "done" });
    await vi.waitFor(() => expect(ran()).toEqual(["[update] [--back] [--json]"]), 10_000);
    program.say({ refused: "no-previous" });
    await vi.waitFor(
      () => expect(updateOf(here)).toEqual({ state: "failed", back: true, why: "no-previous" }),
      10_000,
    );
  });

  it("#4124: an update that another run holds is followed until that one ends", async () => {
    const at = mac();
    const { here, client, updated, program, ran } = await tooOld(at);
    const lock = join(program.root, ".update.lock");
    writeFileSync(lock, `${process.pid}\n`);
    // A look tells that one goes on.
    await here.press.look();
    expect(updateOf(here)).toEqual({ state: "running" });
    expect(await here.press.update(drawn(here))).toEqual({ kind: "changed" });
    await updated();
    rmSync(lock);
    await connected(client!);
    expect(here.shown()).toMatchObject({ state: "open", app: "on" });
    expect(updateOf(here)).toBeUndefined();
    expect(ran()).toEqual([]);
  });

  it("#6007: while an update begun elsewhere restarts the engine it is said to restart, and Start comes back only once that update is over", async () => {
    const at = mac();
    const { here, program, ran } = await stoppedBefore(at);
    const stopped = drawn(here);
    const lock = join(program.root, ".update.lock");
    writeFileSync(lock, `${process.pid}\n`);
    await here.press.look();
    expect(updateOf(here)).toEqual({ state: "running", restarting: true });
    expect(await here.press.start(stopped)).toEqual({ kind: "changed" });
    expect(ran()).toEqual([]);
    // It ended without the engine.
    rmSync(lock);
    await vi.waitFor(() => expect(updateOf(here)).toBeUndefined(), 10_000);
    expect(here.shown()).toMatchObject({ state: "stopped", launcher: true });
    // A lock whose update was cut off holds nothing up.
    writeFileSync(lock, "1\n");
    const answer = here.press.start(drawn(here));
    await vi.waitFor(() => expect(ran()).toHaveLength(1), 10_000);
    expect(updateOf(here)).toBeUndefined();
    program.say({ refused: "no-session" });
    expect(await answer).toEqual({ kind: "not-started", why: "no-session" });
  });

  it("#6007: a restart by an update begun elsewhere is said to be long once it is", async () => {
    const at = mac();
    const { here, program } = await stoppedBefore(at, { longRestartMs: 0 });
    writeFileSync(join(program.root, ".update.lock"), `${process.pid}\n`);
    await here.press.look();
    expect(updateOf(here)).toEqual({ state: "running", restarting: true, long: true });
  });

  it("#6007: an update is said to restart the engine only while that one is away or getting ready", async () => {
    const at = mac();
    const { here, now, program } = await heldClosed(at);
    writeFileSync(join(program.root, ".update.lock"), `${process.pid}\n`);
    await here.press.look();
    expect(updateOf(here)).toEqual({ state: "running" });
    const says = (said: object, update: object) => {
      now.said = said;
      return vi.waitFor(() => expect(updateOf(here)).toEqual(update), 10_000);
    };
    const version = "2.0.0";
    await says({ ok: false, reason: "settling", version }, { state: "running", restarting: true });
    await says({ ok: true, version, turnsRunning: true }, { state: "waiting" });
    await says({ ok: false, reason: "starting" }, { state: "running", restarting: true });
    await says({ ok: true, version, turnsRunning: false }, { state: "running" });
  });

  it("#6007: Start that finds an update just begun leaves the engine to it, and says nothing failed", async () => {
    const at = mac();
    const { here, program, ran } = await stoppedBefore(at);
    const answer = here.press.start(drawn(here));
    await vi.waitFor(() => expect(ran()).toHaveLength(1), 10_000);
    writeFileSync(join(program.root, ".update.lock"), `${process.pid}\n`);
    program.say({ refused: "busy", message: "Words of its own." });
    expect(await answer).toEqual({ kind: "changed" });
    expect(updateOf(here)).toEqual({ state: "running", restarting: true });
  });
});

describe("letting devices in to this Mac's background engine", () => {
  /** What its status says of the two ways in: none on, and Tailscale there. */
  const OUT = {
    tunnel: { on: false, available: true },
    lan: { on: false, listening: false },
  };
  const NO_TAILSCALE = { ...OUT, tunnel: { on: false, available: false } };
  const TAILSCALE_ON = {
    ok: true,
    result: "on",
    host: ["desk-pc", "pictures-only", "ts", "net"].join("."),
  };
  const WIFI_ON = {
    ok: true,
    on: true,
    listening: true,
    port: 4791,
    addresses: [[192, 0, 2, 7].join(".")],
  };
  const hooks: ThisMacHooks = {
    restart: () => "restarting",
    own: () => null,
    addKept: async () => false,
    add: async () => ({ kind: "failed", name: "This Mac" }),
  };

  /**
   * The app on an engine it joined, whose control socket is a stand-in's from then on: `said` is
   * what its status adds, and `answer` what it says to anything else (null: never).
   */
  async function joined(at: Mac, more: Parameters<typeof start>[1] = {}) {
    const { close, port, engine } = await background(at.home);
    const first = await start(at);
    await connected(first.client!);
    await first.quit();
    await close();
    const now: { said: object; answer: unknown } = { said: OUT, answer: TAILSCALE_ON };
    const open = { ok: true, port, engineId: engine.engineId, version: "0.2.0", sharing: true };
    const socket = await standIn(at.home, (request) =>
      request === "status" ? { ...open, ...now.said } : now.answer,
    );
    const { here } = await start(at, { retryFirstMs: 60_000, ...more });
    expect(here.shown()).toEqual({ state: "open", version: "0.2.0", sharing: true, app: "on" });
    here.attach(hooks);
    /** What it was asked but for its status, as it was written. */
    const asked = () => socket.lines.filter((line) => !line.includes('"status"'));
    return { here, now, asked, socket };
  }

  it("#4124: Let devices in asks the engine for the one way it names, with nothing added", async () => {
    const at = mac();
    const { here, now, asked } = await joined(at);
    // What else a page put on it goes nowhere.
    const shown = { ...drawn(here), port: 1, host: "other.example", version: "9.9.9" };
    expect(await here.press.letIn(shown, "tailscale")).toEqual({ kind: "done" });
    expect(asked()).toEqual(['{"request":"tunnel-on"}\n']);
    now.said = NO_TAILSCALE;
    now.answer = WIFI_ON;
    expect(await here.press.letIn(shown, "wifi")).toEqual({ kind: "done" });
    expect(asked().slice(1)).toEqual(['{"request":"lan-on"}\n']);
    // Nothing of this Mac's was run or made for it.
    expect(existsSync(at.person)).toBe(false);
  });

  it("#4124: a second press while phones are let in does nothing, and says so", async () => {
    const { here, asked } = await joined(mac());
    const first = here.press.letIn(drawn(here), "tailscale");
    expect(await here.press.letIn(drawn(here), "tailscale")).toMatchObject({ kind: "busy" });
    expect(await first).toEqual({ kind: "done" });
    expect(asked()).toHaveLength(1);
  });

  it("#4124: a page out of date turns nothing on", async () => {
    const { here, now, asked } = await joined(mac());
    const shown = drawn(here);
    const changed = { kind: "changed" };
    // A phone can get in already, by either way.
    now.said = { ...OUT, tunnel: { on: true, available: true } };
    expect(await here.press.letIn(shown, "tailscale")).toEqual(changed);
    now.said = { ...NO_TAILSCALE, lan: { on: true, listening: true } };
    expect(await here.press.letIn(shown, "tailscale")).toEqual(changed);
    expect(await here.press.letIn(shown, "wifi")).toEqual(changed);
    // On and not listening: turning it on again changes nothing.
    for (const tunnel of [OUT.tunnel, NO_TAILSCALE.tunnel]) {
      now.said = { tunnel, lan: { on: true, listening: false } };
      expect(await here.press.letIn(shown, "wifi")).toEqual(changed);
    }
    // An engine with neither way.
    now.said = { tunnel: null, lan: null };
    expect(await here.press.letIn(shown, "tailscale")).toEqual(changed);
    expect(await here.press.letIn(shown, "wifi")).toEqual(changed);
    // Another state than the one drawn, and another engine in this one's place.
    now.said = OUT;
    expect(await here.press.letIn({ ...shown, state: "stopped" }, "tailscale")).toEqual(changed);
    now.said = { ...OUT, engineId: "00000000-0000-4000-8000-000000000000" };
    expect(await here.press.letIn(shown, "tailscale")).toEqual(changed);
    expect(asked()).toEqual([]);
  });

  it("#4124: phones are let in only on an engine that is open", async () => {
    const { here, now, asked } = await joined(mac());
    now.said = { ok: false, reason: "starting" };
    await here.press.look();
    expect(await here.press.letIn(drawn(here), "tailscale")).toMatchObject({ kind: "refused" });
    expect(asked()).toEqual([]);
  });

  it("#4124: each way Tailscale can't let devices in says why, with nothing of the engine's words", async () => {
    const { here, now, asked } = await joined(mac());
    const ends = [
      ...(
        [
          "not-found",
          "not-signed-in",
          "not-running",
          "no-https",
          "version",
          "not-supported",
        ] as const
      ).map((why) => [{ ok: true, result: "failed", reason: why }, why] as const),
      [{ ok: true, result: "failed", reason: "no-port" }, "no-port"],
      [{ ok: true, result: "failed", reason: "pending" }, "pending"],
      [{ ok: true, result: "failed", reason: "slow" }, "slow"],
      [{ ok: true, result: "failed", reason: "Words of its own." }, "failed"],
      [{ ok: true, result: "on" }, "failed"],
      [{ ok: false, reason: "Words of its own." }, "refused"],
      ["Words of its own.\n", "refused"],
    ] as const;
    for (const [answer, tailscale] of ends) {
      now.answer = answer;
      expect(await here.press.letIn(drawn(here), "tailscale")).toEqual({
        kind: "not-let-in",
        tailscale,
      });
    }
    // The engine says at once that Tailscale isn't there: asked again, it looks again itself.
    now.said = NO_TAILSCALE;
    now.answer = TAILSCALE_ON;
    expect(await here.press.letIn(drawn(here), "tailscale")).toEqual({ kind: "done" });
    expect(asked()).toHaveLength(ends.length + 1);
  });

  it("#4124: each way the Wi-Fi can't let devices in says why, with nothing of the engine's words", async () => {
    const { here, now } = await joined(mac());
    now.said = NO_TAILSCALE;
    const ends = [
      [lanPortTaken(4999), { kind: "port-taken", port: 4999 }],
      [KEY_GONE, { kind: "no-key", why: "gone" }],
      [KEY_UNREADABLE, { kind: "no-key", why: "unreadable" }],
      ["Port 4999 has words of its own.", { kind: "failed" }],
      [undefined, { kind: "failed" }],
    ] as const;
    for (const [reason, wifi] of ends) {
      now.answer = { ok: false, reason };
      expect(await here.press.letIn(drawn(here), "wifi")).toEqual({ kind: "not-let-in", wifi });
    }
  });

  it("#4124: after Tailscale didn't work the Wi-Fi is turned on, though the engine still says Tailscale is there", async () => {
    const { here, now, asked } = await joined(mac());
    now.answer = { ok: true, result: "failed", reason: "slow" };
    const slow = { kind: "not-let-in", tailscale: "slow" };
    expect(await here.press.letIn(drawn(here), "tailscale")).toEqual(slow);
    now.answer = WIFI_ON;
    expect(await here.press.letIn(drawn(here), "wifi")).toEqual({ kind: "done" });
    expect(asked()).toEqual(['{"request":"tunnel-on"}\n', '{"request":"lan-on"}\n']);
  });

  it("#4124: Make a new key asks the engine for one, with nothing added, and says only how it ended", async () => {
    const at = mac();
    const { here, now, asked } = await joined(at);
    // What else a page put on it goes nowhere.
    const shown = { ...drawn(here), key: "made-up", path: "/tmp/x" };
    now.answer = { ok: true, key: "made-up-pin", made: true };
    expect(await here.press.newKey(shown)).toEqual({ kind: "done" });
    // Its command to move the old key reaches no page.
    now.answer = { ok: true, byHand: "sudo mv /tmp/x /tmp/y" };
    expect(await here.press.newKey(shown)).toEqual({ kind: "old-key" });
    for (const answer of [{ ok: false, reason: "Words of its own." }, "Words of its own.\n"]) {
      now.answer = answer;
      expect(await here.press.newKey(shown)).toEqual({ kind: "failed" });
    }
    expect(asked()).toEqual(Array.from({ length: 4 }, () => '{"request":"key-renew"}\n'));
    expect(existsSync(at.person)).toBe(false);
  });

  it("#4124: a second press while a key is made does nothing, and neither does a page out of date or an engine that isn't open", async () => {
    const { here, now, asked } = await joined(mac());
    const shown = drawn(here);
    now.answer = { ok: true, key: "made-up-pin", made: true };
    const first = here.press.newKey(shown);
    expect(await here.press.newKey(shown)).toMatchObject({ kind: "busy" });
    expect(await first).toEqual({ kind: "done" });
    const changed = { kind: "changed" };
    expect(await here.press.newKey({ ...shown, state: "stopped" })).toEqual(changed);
    now.said = { engineId: "00000000-0000-4000-8000-000000000000" };
    expect(await here.press.newKey(shown)).toEqual(changed);
    now.said = { ok: false, reason: "starting" };
    await here.press.look();
    expect(await here.press.newKey(drawn(here))).toMatchObject({ kind: "refused" });
    expect(asked()).toHaveLength(1);
  });

  it("#4124: Remove all phones and apps asks the engine to turn sharing off, with nothing added", async () => {
    const at = mac();
    const { here, now, asked } = await joined(at);
    const shown = { ...drawn(here), device: "made-up", path: "/tmp/x" };
    for (const answer of [{ ok: false, reason: "Words of its own." }, "Words of its own.\n"]) {
      now.answer = answer;
      expect(await here.press.sharingOff(shown)).toEqual({ kind: "failed" });
    }
    now.answer = { ok: true };
    const first = here.press.sharingOff(shown);
    // A second press meanwhile does nothing, and says so.
    expect(await here.press.sharingOff(shown)).toMatchObject({ kind: "busy" });
    expect(await first).toEqual({ kind: "done" });
    expect(asked()).toEqual(Array.from({ length: 3 }, () => '{"request":"sharing-off"}\n'));
    expect(existsSync(at.person)).toBe(false);
  });

  it("#4124: a page out of date, or an engine that isn't open, removes no phone or app", async () => {
    const { here, now, asked } = await joined(mac());
    const shown = drawn(here);
    const changed = { kind: "changed" };
    expect(await here.press.sharingOff({ ...shown, state: "stopped" })).toEqual(changed);
    now.said = { ...OUT, engineId: "00000000-0000-4000-8000-000000000000" };
    expect(await here.press.sharingOff(shown)).toEqual(changed);
    now.said = { ok: false, reason: "starting" };
    await here.press.look();
    expect(await here.press.sharingOff(drawn(here))).toMatchObject({ kind: "refused" });
    expect(asked()).toEqual([]);
  });

  it("#4124: with the engine itself, Remove all phones and apps lets every one go, and one press brings this app back", async () => {
    const at = mac();
    const { devices, owner, port } = await background(at.home, { lan: wifi });
    const { here, client } = await start(at);
    await connected(client!);
    here.attach(hooks);
    await answering(owner, port);
    expect((await devices()).map(({ name }) => name).toSorted()).toEqual(["Studio Mac", "Tablet"]);
    expect(await here.press.sharingOff(drawn(here))).toEqual({ kind: "done" });
    expect(await devices()).toEqual([]);
    expect(here.shown()).toMatchObject({ state: "open", sharing: false, offer: "device-removed" });
    expect(await here.press.connect(drawn(here), true)).toEqual({ kind: "done" });
    await connected(client!);
    expect((await devices()).map(({ name }) => name)).toEqual(["Studio Mac"]);
  });

  it("#4124: no answer in time says so, and the next press asks again", async () => {
    const { here, now, asked } = await joined(mac(), { askMs: 50 });
    now.answer = null;
    const slow = { kind: "not-let-in", tailscale: "slow" };
    expect(await here.press.letIn(drawn(here), "tailscale")).toEqual(slow);
    now.said = NO_TAILSCALE;
    const failed = { kind: "not-let-in", wifi: { kind: "failed" } };
    expect(await here.press.letIn(drawn(here), "wifi")).toEqual(failed);
    expect(await here.press.newKey(drawn(here))).toEqual({ kind: "failed" });
    expect(await here.press.sharingOff(drawn(here))).toEqual({ kind: "failed" });
    now.answer = WIFI_ON;
    expect(await here.press.letIn(drawn(here), "wifi")).toEqual({ kind: "done" });
    expect(asked()).toHaveLength(5);
  });

  it("#4124: with the engine itself, the app is told that phones can get in, and a code for one is made", async () => {
    const at = mac();
    const { owner } = await background(at.home, {
      lan: wifi,
      tunnel: { run: async () => ({ found: false }) },
    });
    const { here, client } = await start(at);
    await connected(client!);
    here.attach(hooks);
    await owner.call("tunnel.look", {});
    const ways = await until(client!.store, ({ connection }) =>
      connection.tunnel === undefined ? undefined : connection,
    );
    expect(letInWay(ways)).toBe("wifi");
    expect(await here.press.letIn(drawn(here), "wifi")).toEqual({ kind: "done" });
    await until(client!.store, ({ connection }) => connection.lan?.listening === true);
    expect(await client!.call("device.code.create", { phone: true })).toMatchObject({
      host: expect.stringMatching(/^127\.0\.0\.1:\d+$/),
    });
  });
});

describe("what the windows are told of this Mac's background engine", () => {
  const told = (state: ClawtrateState) => state.connection.backgroundEngine;

  /** The windows' state on the background engine the app opened on, as the main process puts it. */
  async function windowsOn({ here, open }: Awaited<ReturnType<typeof start>>) {
    const runtime = await withOtherComputer({
      local: await here.engine!.started,
      store: here.store,
      open,
      deviceName: "Studio Mac",
      left: here.left,
      background: here,
    });
    onTestFinished(() => runtime.client.stop());
    return runtime.client.store;
  }

  it("#4124: each state of the engine reaches the windows by itself: stopped, open, stopped, a failed update", async () => {
    const at = mac();
    const first = await background(at.home);
    const joined = await start(at);
    await connected(joined.client!);
    await joined.quit();
    await first.close();
    const windows = await windowsOn(await start(at));
    expect(told(windows.get())).toEqual({
      state: "stopped",
      service: false,
      launcher: false,
      app: "on",
    });
    const again = await background(at.home);
    await until(windows, (state) => told(state)?.state === "open");
    expect(told(windows.get())).toEqual({
      state: "open",
      version: expect.any(String),
      sharing: true,
      app: "on",
    });
    await again.close();
    await until(windows, (state) => told(state)?.state === "stopped");
    await standIn(at.home, () => ({ ok: false, reason: "held", why: "failing", version: "2.0.0" }));
    await until(windows, (state) => told(state)?.state === "held");
    expect(told(windows.get())).toEqual({
      state: "held",
      version: "2.0.0",
      why: "failing",
      app: "on",
    });
  });

  it("#4124: sharing that is off reaches the windows by itself once the engine opens, and on at the next start", async () => {
    const at = mac();
    const starting = await standIn(at.home, () => ({ ok: false, reason: "starting" }));
    const windows = await windowsOn(await start(at));
    expect(told(windows.get())).toEqual({ state: "starting", app: "on" });
    await starting.close();
    const { owner } = await background(at.home, { shares: false });
    await until(windows, (state) => told(state)?.offer !== undefined);
    expect(told(windows.get())).toEqual({
      state: "open",
      version: expect.any(String),
      sharing: false,
      offer: "sharing-off",
      app: "on",
    });
    await owner.call("device.code.create", {});
    const next = await start(at);
    const shown = await windowsOn(next);
    await connected(next.client!);
    expect(told(shown.get())).toEqual({
      state: "open",
      version: expect.any(String),
      sharing: true,
      app: "on",
    });
  });

  it.each([
    ["removed there", "removed-there", "device-removed"],
    ["removed here", "removed-here", "computer-removed"],
    ["whose try never ended", "trying", "unfinished"],
    ["whose session can't be read", "joined", "session-unreadable"],
  ] as const)(
    "#4124: an engine %s reaches the windows as an offer, beside the app's own",
    async (_, session, offer) => {
      const at = mac();
      const { engine } = await background(at.home);
      joinNotes(at.notes).set(engine.engineId, session);
      const started = await start(at);
      const { runtime } = await withOwn(at, started, { background: started.here });
      expect(told(runtime.client.state)).toEqual({
        state: "open",
        version: expect.any(String),
        sharing: true,
        offer,
        app: "beside",
      });
    },
  );

  it("#4124: sharing that is off, no secure storage, and one added by another address reach the windows beside the app's own", async () => {
    const at = mac();
    const { owner, engine } = await background(at.home, { shares: false });
    const besideOwn = async (more: Parameters<typeof start>[1] = {}) => {
      const started = await start(at, more);
      const { runtime, quit } = await withOwn(at, started, { background: started.here });
      const shown = told(runtime.client.state);
      await quit();
      return shown;
    };
    const open = { state: "open", version: expect.any(String), app: "beside" };
    expect(await besideOwn()).toEqual({ ...open, sharing: false, offer: "sharing-off" });
    await owner.call("device.code.create", {});
    expect(await besideOwn({ secure: async () => false })).toEqual({
      ...open,
      sharing: true,
      offer: "no-secure-storage",
    });
    // Listed already by another address: there is nothing to offer.
    await sealedComputerStore(at.kept, fakeBox()).save({
      host: "studio.example.com",
      device: { id: "d-1", token: "" },
      name: "Studio",
      current: false,
      engineId: engine.engineId,
      replaced: true,
    });
    expect(await besideOwn()).toEqual({ ...open, sharing: true });
  });

  it.each([
    ["an earlier version", "0.1.0", "too-old"],
    ["a later version", "9.0.0", "too-new"],
    ["a version that can't be compared", "source", "too-old"],
  ] as const)(
    "#4124: an engine of another protocol that runs %s is too old or too new",
    async (_, version, state) => {
      const at = mac();
      const { engine, owner, port } = await background(join(at.run, "real"));
      const { code } = (await owner.call("device.code.create", {})) as { code: string };
      const answer = { ok: true, engineId: engine.engineId, port, version, sharing: true, code };
      await standIn(at.home, () => answer);
      const started = await start(at, {
        retryFirstMs: 60_000,
        open: (url) => {
          const socket = dial(url);
          const send = socket.send.bind(socket);
          socket.send = (data) => send(String(data).replace(/"protocol":\d+/, '"protocol":0'));
          return socket;
        },
      });
      expect(started.here.status().engine).toEqual({ state, version });
      expect(told((await windowsOn(started)).get())).toEqual({ state, version, app: "on" });
    },
  );

  it.each([
    ["added by code and in use", "code"],
    ["added by code and not in use", "code"],
    ["added over SSH and not in use", "ssh"],
  ] as const)(
    "#4124: once the engine removed this app, no list has its bots, with another computer %s",
    async (how, kind) => {
      const at = mac();
      const { owner, devices } = await background(at.home);
      await createBot(owner, "Otto");
      const other = await background(join(at.run, "other"));
      await createBot(other.owner, "Ada");
      const { code } = (await other.owner.call("device.code.create", {})) as { code: string };
      const host = `127.0.0.1:${other.port}`;
      const started = await start(at);
      await connected(started.client!);
      const computers = await withOtherComputer({
        local: await started.here.engine!.started,
        store: started.here.store,
        open: (url) => dial(url),
        deviceName: "Studio Mac",
        left: started.here.left,
        background: started.here,
        revokeWaitMs: 500,
      });
      onTestFinished(() => computers.client.stop());
      let store = computers.client.store;
      if (kind === "code") {
        expect(await computers.connect(engineLink(host, code))).toEqual({ kind: "connected" });
        await until(store, ({ botHomes }) => botHomes?.[1]?.bots.length === 1);
      } else {
        // One kept over SSH, with no session left, so nothing dials it: only its place in the list
        // matters here.
        const machines = await withMachines({
          computers,
          transport: {} as Transport,
          store: {
            load: async () => ({
              name: "office",
              device: { id: "d-1", token: "" },
              current: false,
            }),
            save: async () => true,
          },
          pkg: null,
          deviceName: "Studio Mac",
        });
        onTestFinished(() => machines.close());
        store = machines.client.store;
      }
      const here = () => store.get().botHomes!.find((home) => home.kind === "here")!;
      await vi.waitFor(() => expect(here().bots.map((bot) => bot.name)).toEqual(["Otto"]));
      const elsewhere = how === "added by code and in use";
      if (kind === "code" && !elsewhere) computers.useBotHome(here().id);
      expect(here().current).toBe(!elsewhere);
      await owner.call("device.revoke", { deviceId: (await devices())[0]!.id });
      await until(store, (state) => told(state)?.offer === "device-removed");
      expect(here()).toMatchObject({ connected: false, ended: true, bots: [], tasksByBot: {} });
      // The other computer's stay.
      if (kind === "code")
        expect(store.get().botHomes![1]!.bots.map((bot) => bot.name)).toEqual(["Ada"]);
    },
  );

  it("#4124: with a bot on each side, the background engine is This Mac and the app's own is This Mac while Clawtrate is open", async () => {
    const at = mac();
    await ownWithABot(at);
    const { owner } = await background(at.home);
    await createBot(owner, "Otto");
    const started = await start(at);
    expect(started.here.engine).toBeNull();
    const listed = async (more: Parameters<typeof withOwn>[2] = {}) => {
      const app = await withOwn(at, started, more);
      const homes = await until(
        app.runtime.client.store,
        ({ botHomes }) =>
          botHomes?.length === 2 && botHomes.every((home) => home.bots.length > 0) && botHomes,
      );
      return { ...app, homes };
    };
    const names = (homes: { name: string; ownName?: string; bots: { name: string }[] }[]) =>
      homes.map(({ name, ownName, bots }) => ({
        name,
        ownName,
        bots: bots.map((bot) => bot.name),
      }));
    // With the switch off, as before: this computer, and the engine by the name it says.
    const off = await listed();
    expect(names(off.homes)).toEqual([
      { name: off.runtime.local.state.connection.computer, ownName: undefined, bots: ["Mia"] },
      { name: "studio", ownName: "studio", bots: ["Otto"] },
    ]);
    await off.quit();
    const on = await listed({ background: started.here });
    expect(names(on.homes)).toEqual([
      { name: "This Mac, while Clawtrate is open", ownName: undefined, bots: ["Mia"] },
      { name: "This Mac", ownName: "This Mac", bots: ["Otto"] },
    ]);
    expect(on.runtime.client.state.connection.otherComputer?.name).toBe("This Mac");
    // Settings › Computers tells its row by this, and by nothing of its address.
    expect(on.homes.map(({ thisMac }) => thisMac)).toEqual([undefined, true]);
    // In use, it is known as this Mac's own for its mark, by its id in the list; the app's own isn't.
    on.runtime.useBotHome(on.homes[0]!.id);
    expect(on.runtime.devicesOn()).toEqual({ client: on.runtime.local, self: null });
    on.runtime.useBotHome(on.homes[1]!.id);
    expect(on.runtime.devicesOn()?.thisMac).toEqual({ homeId: on.homes[1]!.id });
    // A name the person gave it still wins.
    expect(await on.runtime.rename(on.homes[1]!.id, "Studio desk")).toEqual(RENAMED);
    expect(on.runtime.client.state.botHomes!.map(({ name }) => name)).toEqual([
      "This Mac, while Clawtrate is open",
      "Studio desk",
    ]);
  });

  it("#5207: listed beside the app's own and in use, the background engine is This Mac in the list and this Mac inside a sentence", async () => {
    const at = mac();
    await ownWithABot(at);
    const { owner, port, devices } = await background(at.home, { markTerminal: async () => "yes" });
    await createBot(owner, "Otto");
    // Another computer listed too, its session ended.
    await sealedComputerStore(at.kept, fakeBox()).save({
      host: "127.0.0.1:1",
      device: { id: "d-1", token: "" },
      name: "Attic",
      current: false,
      engineId: "00000000-0000-4000-8000-000000000000",
    });
    const started = await start(at);
    const { runtime } = await withOwn(at, started, { background: started.here });
    const machines = await withMachines({
      computers: runtime,
      transport: {} as Transport,
      store: { load: async () => null, save: async () => true },
      pkg: null,
      deviceName: "Studio Mac",
    });
    onTestFinished(() => machines.close());
    const { store } = machines.client;
    const homes = await until(
      store,
      ({ botHomes }) => botHomes?.some((home) => home.thisMac && home.connected) && botHomes,
    );
    const mine = homes.find((home) => home.thisMac)!;
    const names = () => {
      const { botHomes, connection } = store.get();
      return {
        listed: botHomes!.find(({ id }) => id === mine.id)!.name,
        other: connection.otherComputer!.name,
        inside: connection.computer,
      };
    };
    await machines.useBotHome(mine.id);
    expect(names()).toEqual({ listed: "This Mac", other: "This Mac", inside: "this Mac" });
    // Its code pasted on another computer's page: the answer is said inside a sentence.
    const { code } = (await owner.call("device.code.create", {})) as { code: string };
    const attic = homes.find((home) => home.name === "Attic")!;
    expect(
      await machines.connect(engineLink(`127.0.0.1:${port}`, code), undefined, attic.id),
    ).toMatchObject({ kind: "another", name: "this Mac", listed: "This Mac" });
    // Another device of the owner's, marked there while this app is one: said inside a sentence too.
    const mark = async (client: EngineClient, deviceId: string) => {
      const { code } = (await client.call("device.owner.ask", {})) as { code: string };
      await owner.call("device.owner.set", { deviceId, ownerDevice: true, code });
    };
    const { client, self } = machines.devicesOn()!;
    await mark(client, self!);
    const made = (await owner.call("device.code.create", {})) as { code: string };
    const laptop = createEngineClient({
      open: (url) => new WebSocket(url) as unknown as EngineSocket,
      pair: { code: made.code, name: "Laptop" },
      onPaired() {},
    });
    onTestFinished(() => laptop.stop());
    void laptop.connect({ url: `ws://127.0.0.1:${port}/ws` });
    await connected(laptop);
    await mark(laptop, (await devices()).find(({ name }) => name === "Laptop")!.id);
    const marked = await until(store, (state) => state.deviceMarked);
    expect(marked).toMatchObject({ name: "Laptop", computer: "this Mac" });
    // A name the person gave it is the same everywhere.
    expect(await machines.rename(mine.id, "Studio desk")).toEqual(RENAMED);
    expect(names()).toEqual({
      listed: "Studio desk",
      other: "Studio desk",
      inside: "Studio desk",
    });
  });

  it("#4124: on the background engine this Mac is called this Mac, never by its network name", async () => {
    const at = mac();
    const { owner } = await background(at.home, {
      computer: { host: "studio.local", os: "macOS 26.1", arch: "arm64" },
    });
    await createBot(owner, "Otto");
    // Another computer listed too, not connected.
    await sealedComputerStore(at.kept, fakeBox()).save({
      host: "127.0.0.1:1",
      device: { id: "d-1", token: "" },
      name: "Attic",
      current: false,
      engineId: "00000000-0000-4000-8000-000000000000",
    });
    const windows = async (started: Awaited<ReturnType<typeof start>>) => {
      const runtime = await withOtherComputer({
        local: await started.here.engine!.started,
        store: started.here.store,
        open: started.open,
        deviceName: "Studio Mac",
        left: started.here.left,
        background: started.here,
      });
      onTestFinished(() => runtime.client.stop());
      return until(runtime.client.store, (state) => state.bots.length === 1 && state);
    };
    const started = await start(at);
    const { connection, botHomes } = await windows(started);
    expect(connection.computer).toBe("this Mac");
    expect(botHomes!.map(({ name }) => name)).toEqual(["this Mac", "Attic"]);
    // The one name to compare with what Terminal asks about is there still.
    expect(connection.gatewayName).toBe("studio.local");
    await started.quit();
    // A name the person gave it in the list wins, once the app opens on it too.
    const kept = await keptAt(at);
    const [first, ...others] = kept.map((each) =>
      each.name === "Attic" ? each : { ...each, called: "Desk" },
    );
    await sealedComputerStore(at.kept, fakeBox()).save({ ...first!, others });
    const again = await windows(await start(at));
    expect(again.connection.computer).toBe("Desk");
    expect(again.botHomes![0]!.name).toBe("Desk");
  });

  it("#4124: before the background engine has answered, this Mac is this Mac, and nothing is called a gateway", async () => {
    const at = mac();
    const first = await background(at.home);
    await (await start(at)).quit();
    await first.close();
    await standIn(at.home, () => null);
    const started = await start(at, { lookMs: 50, startMs: 200 });
    expect(started.here.status()).toMatchObject({ engine: { state: "no-answer" } });
    const runtime = await withOtherComputer({
      local: await started.here.engine!.started,
      store: started.here.store,
      open: started.open,
      deviceName: "Studio Mac",
      background: started.here,
    });
    onTestFinished(() => runtime.client.stop());
    const { connection } = runtime.client.state;
    expect(connection).toMatchObject({ status: "reconnecting", gatewayUrl: null });
    // What the sidebar's foot names it by, and what the pictures of this state draw.
    const drawn = onBackgroundEngine(
      runtime.client.state,
      { state: "no-answer", app: "on" },
      false,
    ).connection;
    expect(connection.engine).toBe(drawn.engine);
    expect(connection.computer).toBe("this Mac");
    expect(drawn.computer).toBe("this Mac");
  });

  it("#4124: with the switch off, and with no background engine, the windows' state is the same as before, field for field", async () => {
    const at = mac();
    // A computer listed before, not connected, so that both lists are drawn.
    await sealedComputerStore(at.kept, fakeBox()).save({
      host: "127.0.0.1:1",
      device: { id: "d-1", token: "" },
      name: "Studio",
      current: false,
      engineId: "00000000-0000-4000-8000-000000000000",
    });
    const started = await start(at);
    expect(started.here.status().engine).toEqual({ state: "none" });
    expect(started.here.shown()).toBeUndefined();
    const local = await startHostRuntime({
      kind: "desktop",
      displayName: "Clawtrate Desktop",
      version: "0.2.0",
      engine: { home: at.own, agents: agents(), env: {} },
    });
    onTestFinished(() => local.stop());
    const windows = async (more: Partial<Parameters<typeof withOtherComputer>[0]>) => {
      const runtime = await withOtherComputer({
        local,
        store: started.here.store,
        open: started.open,
        deviceName: "Studio Mac",
        ...more,
      });
      onTestFinished(() => runtime.client.stop());
      return runtime.client;
    };
    // Switched off, the main process gives it nothing of this Mac.
    const without = await windows({});
    const beside = await windows({ left: started.here.left, background: started.here });
    // Both read at one moment: the app's own engine is still telling them more.
    const [off, none] = [without.state, beside.state];
    expect(none).toStrictEqual(off);
    expect(off.botHomes!.map(({ name }) => name)).toEqual([
      local.client.state.connection.computer,
      "Studio",
    ]);
    expect("backgroundEngine" in none.connection).toBe(false);
  });

  it("#4146: the app on the background engine knows it as this Mac's own, by the id its page has", async () => {
    const at = mac();
    await background(at.home);
    const started = await start(at);
    const runtime = await withOtherComputer({
      local: await started.here.engine!.started,
      store: started.here.store,
      open: started.open,
      deviceName: "Studio Mac",
      left: started.here.left,
      background: started.here,
    });
    onTestFinished(() => runtime.client.stop());
    await until(runtime.client.store, ({ connection }) => connection.status === "connected");
    const on = runtime.devicesOn()!;
    expect(on.self).not.toBeNull();
    // The only computer the app has: it lists none, and says that one's id alone.
    const { botHomeId, botHomes } = runtime.client.state;
    expect(botHomes).toBeUndefined();
    expect(on.thisMac).toEqual({ homeId: botHomeId });
  });

  it("#4146: an engine at another address isn't this Mac's own, whatever name and id it says", async () => {
    const at = mac();
    const { owner } = await background(at.home);
    const { gatewayId } = owner.state.connection;
    await sealedComputerStore(at.kept, fakeBox()).save({
      host: "studio.example.com",
      device: { id: "d-1", token: "token-1" },
      name: "This Mac",
      current: true,
      engineId: gatewayId!,
    });
    const local = await startHostRuntime({
      kind: "desktop",
      displayName: "Clawtrate Desktop",
      version: "0.2.0",
      engine: { home: at.own, agents: agents(), env: {} },
    });
    onTestFinished(() => local.stop());
    const runtime = await withOtherComputer({
      local,
      store: sealedComputerStore(at.kept, fakeBox()),
      open: () => ({ readyState: 0, send() {}, close() {} }) as unknown as ReturnType<typeof dial>,
      deviceName: "Studio Mac",
      background: { engineId: gatewayId, shown: () => undefined, follow() {} },
    });
    onTestFinished(() => runtime.client.stop());
    const on = runtime.devicesOn()!;
    expect(on.self).toBe("d-1");
    expect(on).not.toHaveProperty("thisMac");
  });

  it("#4124: no token, code or folder of this Mac's reaches the windows", async () => {
    const at = mac();
    await background(at.home);
    const sent: string[] = [];
    const started = await start(at, {
      open: (url, host) => {
        const socket = dial(url, host);
        const send = socket.send.bind(socket);
        socket.send = (data) => {
          sent.push(String(data));
          send(data);
        };
        return socket;
      },
    });
    const windows = await windowsOn(started);
    const seen = [JSON.stringify(windows.get())];
    windows.subscribe(() => seen.push(JSON.stringify(windows.get())));
    await connected(started.client!);
    const code = sent.map((frame) => /"code":"([^"]+)"/.exec(frame)?.[1]).find(Boolean);
    const [kept] = await keptAt(at);
    const secrets = [code, kept!.device.token, at.home, at.notes, at.kept, at.own];
    expect(secrets.every((secret) => typeof secret === "string" && secret.length > 0)).toBe(true);
    for (const state of seen) for (const secret of secrets) expect(state).not.toContain(secret);
    expect(told(windows.get())).toEqual({
      state: "open",
      version: expect.any(String),
      sharing: true,
      app: "on",
    });
  });
});

describe("the bots that keep the app in the menu bar, and that a quit is asked about", () => {
  it("#4124: the app open on the background engine has its bots, joined until its device is removed there", async () => {
    const at = mac();
    const { owner, devices } = await background(at.home);
    await createBot(owner, "Otto");
    const { here, open } = await start(at);
    const computers = await withOtherComputer({
      local: await here.engine!.started,
      store: here.store,
      open,
      deviceName: "Studio Mac",
      left: here.left,
      background: here,
    });
    onTestFinished(() => computers.client.stop());
    const bots = () => backgroundBots(here, computers)!;
    await until(bots().client.store, (state) => state.bots.length === 1);
    expect(bots().joined).toBe(true);
    await owner.call("device.revoke", { deviceId: (await devices())[0]!.id });
    await vi.waitFor(() => expect(bots().joined).toBe(false));
  });

  it("#4124: beside the app's own engine they are This Mac's in the list, and gone once it is removed", async () => {
    const at = mac();
    await ownWithABot(at);
    const { owner } = await background(at.home);
    await createBot(owner, "Otto");
    const started = await start(at);
    const { runtime } = await withOwn(at, started, { background: started.here });
    await until(runtime.client.store, ({ botHomes }) => botHomes?.[1]?.bots.length === 1);
    const found = backgroundBots(started.here, runtime)!;
    expect(found.client.state.bots.map(({ name }) => name)).toEqual(["Otto"]);
    expect(found.joined).toBe(true);
    await runtime.forget(runtime.client.state.botHomes![1]!.id);
    expect(backgroundBots(started.here, runtime)).toBeNull();
  });

  it("#4124: once caught up, the app knows of a bot made and of an engine stopped just before", async () => {
    const at = mac();
    const { owner, close } = await background(at.home);
    const { client } = await start(at);
    await connected(client!);
    await createBot(owner, "Otto");
    await caughtUp([client!]);
    expect(client!.state.bots.map(({ name }) => name)).toEqual(["Otto"]);
    await close();
    await caughtUp([client!]);
    expect(client!.state.connection.status).not.toBe("connected");
  });
});

describe("what the person can do about this Mac's background engine", () => {
  /** The app's own engine, running and connected, with nothing in it. */
  const nothing = () => ({ bots: [] });

  /** The person's presses, with a restart the test counts in place of the app's. */
  function presses(here: ThisMac, more: Partial<ThisMacHooks> = {}) {
    let restarts = 0;
    here.attach({
      restart: () => {
        restarts += 1;
        return "restarting";
      },
      own: () => null,
      addKept: async () => false,
      add: async () => ({ kind: "failed", name: "This Mac" }),
      ...more,
    });
    return { press: here.press, restarts: () => restarts };
  }

  const sharingAt = async (home: string) =>
    (await askControlWithin(home, { request: "status" }, process.platform, 2_000)).sharing;

  /** The app open on the background engine, which then removed this app's device. */
  async function removedThere(at: Mac, more: Parameters<typeof background>[1] = {}) {
    const engine = await background(at.home, more);
    const opened = await start(at);
    await connected(opened.client!);
    await engine.owner.call("device.revoke", { deviceId: (await engine.devices())[0]!.id });
    await vi.waitFor(() => expect(opened.here.status().offer).toBe("device-removed"));
    return { ...engine, ...opened };
  }

  it("#4124: Connect again joins once and restarts on This Mac, and the next start opens on it", async () => {
    const at = mac();
    const { here, devices, quit } = await removedThere(at);
    expect(await devices()).toEqual([]);
    const { press, restarts } = presses(here);
    expect(await press.connect(drawn(here), false)).toEqual({ kind: "done" });
    expect(restarts()).toBe(1);
    expect(here.status()).toMatchObject({ joined: true, offer: null });
    const [device] = await devices();
    expect(await devices()).toHaveLength(1);
    await quit();
    const next = await start(at);
    expect(next.here.engine).not.toBeNull();
    expect(next.here.status()).toMatchObject({ joined: true, offer: null });
    await connected(next.client!);
    expect(await devices()).toEqual([expect.objectContaining({ id: device!.id })]);
  });

  it("#4124: with sharing off, Connect again asks for nothing, sharing stays off, and the answer says why", async () => {
    const at = mac();
    const { here, owner, devices } = await removedThere(at);
    // Turned off after the screen was drawn with sharing on.
    const shown = drawn(here);
    await owner.call("sharing.off", {});
    const { press, restarts } = presses(here);
    expect(await press.connect(shown, false)).toEqual({ kind: "sharing-off" });
    expect(here.shown()).toMatchObject({ sharing: false, offer: "device-removed" });
    expect(await sharingAt(at.home)).toBe(false);
    expect(await devices()).toEqual([]);
    expect(restarts()).toBe(0);
    // Drawn again, the same button still asks for nothing.
    expect(await press.connect(drawn(here), false)).toEqual({ kind: "sharing-off" });
    expect(await sharingAt(at.home)).toBe(false);
    expect(await devices()).toEqual([]);
  });

  it("#4124: Turn on sharing and connect turns sharing on and joins once", async () => {
    const at = mac();
    const { devices } = await background(at.home, { shares: false });
    const { here, quit } = await start(at);
    expect(here.shown()).toMatchObject({ sharing: false, offer: "sharing-off", app: "beside" });
    const { press, restarts } = presses(here, { own: nothing });
    expect(await press.connect(drawn(here), true)).toEqual({ kind: "done" });
    expect(await sharingAt(at.home)).toBe(true);
    expect(await devices()).toHaveLength(1);
    expect(restarts()).toBe(1);
    await quit();
    const next = await start(at);
    expect(next.here.engine).not.toBeNull();
    expect(next.here.status()).toMatchObject({ joined: true, offer: null });
    expect(await devices()).toHaveLength(1);
  });

  it("#4124: a press on what the screen no longer shows does nothing, and the state is told again", async () => {
    const at = mac();
    const { here, close } = await removedThere(at);
    const shown = drawn(here);
    await close();
    const { press, restarts } = presses(here);
    expect(await press.connect(shown, false)).toEqual({ kind: "changed" });
    expect(await press.without(shown)).toEqual({ kind: "changed" });
    expect(here.shown()).toMatchObject({ state: "stopped", offer: "device-removed" });
    expect(restarts()).toBe(0);
    expect(existsSync(join(at.notes, "without.json"))).toBe(false);
    expect(await (await background(at.home)).devices()).toEqual([]);
  });

  it("#4124: a second press while one runs says to try again once it's done, and one device is made", async () => {
    const at = mac();
    const { here, devices } = await removedThere(at);
    const { press, restarts } = presses(here);
    const shown = drawn(here);
    const answers = await Promise.all([
      press.connect(shown, false),
      press.connect(shown, false),
      press.look(),
    ]);
    const busy = {
      kind: "busy",
      message: "Clawtrate is still doing what you asked. Try again once it's done.",
    };
    expect(answers).toEqual([{ kind: "done" }, busy, busy]);
    expect(await devices()).toHaveLength(1);
    expect(restarts()).toBe(1);
  });

  it("#4124: a Connect that fails leaves no device and says so", async () => {
    const at = mac();
    const { devices } = await background(at.home, { shares: false });
    const kept = sealedComputerStore(at.kept, fakeBox());
    const { here } = await start(at, { store: { load: kept.load, save: async () => false } });
    const { press, restarts } = presses(here, { own: nothing });
    expect(await press.connect(drawn(here), true)).toEqual({ kind: "failed" });
    expect(await devices()).toEqual([]);
    expect(restarts()).toBe(0);
    expect(await keptAt(at)).toEqual([]);
  });

  it.each(["same", "different"])(
    "#6058: after Cancel beside existing bots, a late yes is removed once on restart at the %s port",
    async (port) => {
      const at = mac();
      await ownWithABot(at);
      const there = await background(at.home, { waitForYes: "always" });
      const tablet = await answering(there.owner, there.port);
      joinNotes(at.notes).set(there.engine.engineId, "trying");
      const crossed = closesAfter(dial, () => tablet.says(true));
      const first = await start(at, {
        open: (url, host) => {
          if (url.endsWith("/key")) throw new Error("Removal disconnected");
          return crossed(url, host);
        },
      });
      const app = await withOwn(at, first, { background: first.here });
      const { press } = pressesOn(first.here, app);
      const answer = press.connect(drawn(first.here), false);
      await vi.waitFor(() => expect(first.here.shown()).toHaveProperty("join"));
      expect(await first.here.cancel()).toBe(true);
      expect(await answer).toEqual({ kind: "changed" });
      await app.runtime.written();
      expect(await keptAt(at)).toEqual([]);
      expect(await there.devices()).toHaveLength(2);
      await app.quit();
      await first.here.quit();
      await there.close();
      const next = await background(at.home, {
        port: port === "same" ? there.port : await freePort(there.port),
      });
      const opened = await start(at);
      expect(opened.dialled).toEqual([`ws://127.0.0.1:${next.port}/key`]);
      expect((await next.devices()).map(({ name }) => name)).toEqual(["Tablet"]);
      expect(readdirSync(at.run).filter((name) => name.startsWith("kept.cancelled-"))).toEqual([]);
    },
  );

  it("#6058: Enter link at the limit makes just one attempt to remove a device on this port", async () => {
    const at = mac();
    const there = await background(at.home);
    const host = `127.0.0.1:${there.port}`;
    const { code, key } = (await there.owner.call("device.code.create", { host })) as {
      code: string;
      key: string;
    };
    joinNotes(at.notes).set(there.engine.engineId, "trying");
    const store = sealedComputerStore(at.kept, null);
    const { here, dialled } = await start(at, {
      store,
      open: () => {
        throw new Error("Removal disconnected");
      },
    });
    presses(here);
    const queue = store.cancelled!;
    const link = parseEngineLink(engineLink(host, code, undefined, key))!;
    const slot = queue.reserve("Study");
    if ("waiting" in slot) throw new Error("Full too soon");
    slot.remember({
      engineId: there.engine.engineId,
      key,
      via: link.url,
      deviceId: "removed",
      token: "stand-in",
    });
    for (let i = 1; i < 100; i++) queue.reserve("Study");
    expect(
      await here.enter(
        link,
        () => {},
        () => false,
      ),
    ).toMatchObject({
      kind: "failed",
      reason: expect.stringContaining("Study"),
    });
    expect(dialled).toEqual([`ws://${host}/key`]);
  });

  it.each(["127.0.0.1", "localhost"])(
    "#6058: an unsaved Enter link for %s waits for its original port before removing the device",
    async (name) => {
      const at = mac();
      const first = await background(at.home);
      const host = `${name}:${first.port}`;
      const { code, key } = (await first.owner.call("device.code.create", { host })) as {
        code: string;
        key: string;
      };
      joinNotes(at.notes).set(first.engine.engineId, "trying");
      const { here } = await start(at, {
        store: {
          ...sealedComputerStore(at.kept, fakeBox()),
          save: async () => {
            await first.close();
            return false;
          },
        },
      });
      presses(here);
      const link = parseEngineLink(engineLink(host, code, undefined, key))!;
      expect(
        await here.enter(
          link,
          () => {},
          () => false,
        ),
      ).toMatchObject({ kind: "failed" });
      await here.quit();
      const pending = () =>
        readdirSync(at.run).filter((file) => file.startsWith("kept.cancelled-"));
      expect(pending()).toHaveLength(1);
      const moved = await background(at.home, { port: await freePort(first.port) });
      const second = await start(at);
      expect(second.dialled).toEqual([]);
      expect(pending()).toHaveLength(1);
      expect(await moved.devices()).toHaveLength(1);
      await second.here.quit();
      await moved.close();
      const back = await background(at.home, { port: first.port });
      const open = vi.fn(dial);
      await start(at, { open });
      expect(open.mock.calls).toEqual([[`ws://127.0.0.1:${first.port}/key`, host]]);
      expect(await back.devices()).toEqual([]);
      expect(pending()).toEqual([]);
    },
  );

  it("#4124: beside the app's own bots, Connect again lists This Mac as a typed code does, with no restart", async () => {
    const at = mac();
    await ownWithABot(at);
    const { devices } = await background(at.home);
    const first = await start(at);
    const { runtime, quit } = await withOwn(at, first, { background: first.here });
    await runtime.forget();
    await vi.waitFor(async () => expect(await devices()).toEqual([]));
    expect(first.here.shown()).toMatchObject({ offer: "computer-removed", app: "beside" });
    const { press, restarts } = presses(first.here, { add: (link) => runtime.connect(link) });
    expect(await press.connect(drawn(first.here), false)).toEqual({ kind: "done" });
    expect(restarts()).toBe(0);
    expect(first.here.status()).toMatchObject({ joined: true, offer: null });
    expect(await devices()).toHaveLength(1);
    expect(runtime.client.state.botHomes!.map(({ name }) => name)).toContain("This Mac");
    await quit();
    // The next start has it listed, and offers nothing.
    const next = await start(at);
    expect(next.here.status()).toMatchObject({ joined: true, offer: null });
    expect(await devices()).toHaveLength(1);
  });

  it("#4124: adding This Mac with a setup link takes its offer away", async () => {
    const at = mac();
    await ownWithABot(at);
    const { owner, port } = await background(at.home);
    const first = await start(at);
    const { runtime } = await withOwn(at, first);
    await runtime.forget();
    expect(first.here.shown()).toMatchObject({ offer: "computer-removed" });
    const host = `127.0.0.1:${port}`;
    const { code } = (await owner.call("device.code.create", { host })) as { code: string };
    expect(await runtime.connect(engineLink(host, code))).toEqual({ kind: "connected" });
    expect(first.here.status()).toMatchObject({ joined: true, offer: null });
    expect(first.here.shown()).not.toHaveProperty("offer");
  });

  it("#4124: Try again once secure storage is back restarts, and the next start joins", async () => {
    const at = mac();
    const { devices } = await background(at.home);
    let secure = false;
    const { here, quit } = await start(at, { secure: async () => secure });
    expect(here.status()).toMatchObject({ offer: "no-secure-storage" });
    const { press, restarts } = presses(here, { own: nothing });
    // Still none: it looks, says so again, and does nothing.
    expect(await press.look()).toEqual({ kind: "done" });
    expect(here.status()).toMatchObject({ offer: "no-secure-storage" });
    expect(restarts()).toBe(0);
    secure = true;
    expect(await press.look()).toEqual({ kind: "done" });
    expect(here.shown()).not.toHaveProperty("offer");
    expect(restarts()).toBe(1);
    expect(await devices()).toEqual([]);
    await quit();
    const next = await start(at);
    expect(next.here.status()).toMatchObject({ joined: true, offer: null });
    expect(await devices()).toHaveLength(1);
  });

  it("#4124: beside the app's own bots, Try again once sharing is on lists This Mac, with no restart", async () => {
    const at = mac();
    await ownWithABot(at);
    const { owner, devices } = await background(at.home, { shares: false });
    const first = await start(at);
    const { runtime } = await withOwn(at, first);
    expect(first.here.status()).toMatchObject({ offer: "sharing-off" });
    const { press, restarts } = presses(first.here, { add: (link) => runtime.connect(link) });
    expect(await press.look()).toEqual({ kind: "done" });
    expect(first.here.status()).toMatchObject({ offer: "sharing-off" });
    expect(await devices()).toEqual([]);
    expect(await sharingAt(at.home)).toBe(false);
    await owner.call("device.code.create", {});
    expect(await press.look()).toEqual({ kind: "done" });
    expect(first.here.status()).toMatchObject({ joined: true, offer: null });
    expect(await devices()).toHaveLength(1);
    expect(restarts()).toBe(0);
  });

  it("#4124: Open without them restarts on the app's own engine, keeps the session out of the list, and holds across starts", async () => {
    const at = mac();
    const { port, close, devices } = await background(at.home);
    const opened = await start(at);
    await connected(opened.client!);
    const [device] = await devices();
    await close();
    await vi.waitFor(() => expect(opened.here.shown()?.state).toBe("stopped"));
    const { press, restarts } = presses(opened.here);
    expect(await press.without(drawn(opened.here))).toEqual({ kind: "done" });
    expect(restarts()).toBe(1);
    expect(opened.here.shown()).toMatchObject({ offer: "opened-without" });
    await opened.quit();
    const again = await background(at.home, { port });
    for (let n = 0; n < 2; n += 1) {
      const { here, dialled } = await start(at);
      expect(here.engine, `start ${n + 1}`).toBeNull();
      expect(here.shown()).toMatchObject({ state: "open", offer: "opened-without", app: "beside" });
      expect(dialled).toEqual([]);
      // Kept, and not among the computers the app lists.
      expect(await here.store.load()).toBeNull();
      expect(await keptAt(at)).toMatchObject([{ device: { id: device!.id } }]);
      expect(await again.devices()).toEqual([expect.objectContaining({ id: device!.id })]);
    }
  });

  it("#4124: Connect again after Open without them uses the session it kept: no code and no new device", async () => {
    const at = mac();
    const { devices } = await background(at.home);
    const opened = await start(at);
    await connected(opened.client!);
    const [device] = await devices();
    expect(await presses(opened.here).press.without(drawn(opened.here))).toEqual({ kind: "done" });
    await opened.quit();
    const { here, quit, dialled } = await start(at);
    const { press, restarts } = presses(here, { own: nothing });
    expect(await press.connect(drawn(here), false)).toEqual({ kind: "done" });
    expect(restarts()).toBe(1);
    expect(dialled).toEqual([]);
    expect(await devices()).toEqual([expect.objectContaining({ id: device!.id })]);
    expect(existsSync(join(at.notes, "without.json"))).toBe(false);
    await quit();
    const next = await start(at);
    expect(next.here.engine).not.toBeNull();
    await connected(next.client!);
    expect(await devices()).toEqual([expect.objectContaining({ id: device!.id })]);
  });

  it("#4124: Remove This Mac from this app lets go of its device, and the next start opens on the app's own engine", async () => {
    const at = mac();
    const { devices } = await background(at.home);
    const opened = await start(at);
    await connected(opened.client!);
    const { press, restarts } = presses(opened.here);
    expect(await press.remove(drawn(opened.here))).toEqual({ kind: "done" });
    expect(restarts()).toBe(1);
    expect(await devices()).toEqual([]);
    expect(await keptAt(at)).toEqual([]);
    await opened.quit();
    const next = await start(at);
    expect(next.here.engine).toBeNull();
    expect(next.here.status()).toMatchObject({ joined: false, offer: "computer-removed" });
    expect(await devices()).toEqual([]);
  });

  it.each([true, false])(
    "#4124: Remove after the engine moved, with a session from a typed code, leaves no device there (sharing on: %s)",
    async (sharing) => {
      const at = mac();
      const first = await background(at.home);
      await typed(at, first);
      // It looks again by itself only long after the press.
      const opened = await start(at, { retryFirstMs: 60_000 });
      await connected(opened.client!);
      const { press, restarts } = presses(opened.here);
      await first.close();
      await until(opened.client!.store, (state) => state.connection.status !== "connected");
      const port = await freePort(first.port);
      const moved = await background(at.home, { port, shares: sharing });
      if (!sharing) await moved.owner.call("sharing.off", {});
      expect(await sharingAt(at.home)).toBe(sharing);
      const answer = await press.remove(drawn(opened.here));
      if (sharing) expect(answer).toEqual({ kind: "done" });
      else {
        // What the screen showed isn't so any more. Nothing was asked for, and the next press removes it.
        expect(answer).toEqual({ kind: "changed" });
        expect(restarts()).toBe(0);
        expect(await press.remove(drawn(opened.here))).toEqual({ kind: "done" });
      }
      expect(restarts()).toBe(1);
      expect(await sharingAt(at.home)).toBe(sharing);
      expect(await moved.devices()).toEqual([]);
      expect(await keptAt(at)).toEqual([]);
    },
  );

  it("#4124: Open without them and Remove beside the app's own bots say what to do, and nothing changes", async () => {
    const at = mac();
    await ownWithABot(at);
    const { devices } = await background(at.home);
    const first = await start(at);
    await withOwn(at, first);
    const { press, restarts } = presses(first.here);
    const shown = drawn(first.here);
    expect(shown.app).toBe("beside");
    const refused = {
      kind: "refused",
      message: "This has changed. Close it and open it again to see what you can do now.",
    };
    expect(await press.without(shown)).toEqual(refused);
    expect(await press.remove(shown)).toEqual(refused);
    expect(restarts()).toBe(0);
    expect(await devices()).toHaveLength(1);
    expect(existsSync(join(at.notes, "without.json"))).toBe(false);
  });

  it("#4124: with a message not sent yet, the app open on This Mac connects again without a restart", async () => {
    const at = mac();
    const { here, client, devices, quit } = await removedThere(at);
    const { press } = presses(here, { restart: (anyway) => (anyway ? "restarting" : "working") });
    expect(await press.connect(drawn(here), false)).toEqual({ kind: "changed" });
    await connected(client!);
    expect(here.shown()).not.toHaveProperty("offer");
    expect(await devices()).toHaveLength(1);
    await quit();
    expect((await start(at)).here.status()).toMatchObject({ joined: true, offer: null });
  });

  it.each(["Connect", "Try now"])(
    "#4124: %s lists This Mac, with no restart, while a move of the app's last bot still runs",
    async (button) => {
      const at = mac();
      const { owner, devices } = await background(at.home, { shares: button === "Connect" });
      const opened = await start(at);
      if (button === "Connect") {
        await connected(opened.client!);
        await presses(opened.here).press.without(drawn(opened.here));
      }
      await opened.quit();
      const next = await start(at);
      const { here } = next;
      const { runtime } = await withOwn(at, next, { background: here });
      // The bot has left the app's own engine, and the engine it goes to hasn't answered yet.
      const bots = [{ id: "b1", name: "Wren" }];
      const move = { id: "m1", bots, moved: 0, state: "moving" as const };
      const { press, restarts } = presses(here, {
        own: () => ({ bots: [], engineWork: { joined: true, move } }),
        add: (link) => runtime.connect(link),
      });
      if (button === "Connect") {
        expect(await press.connect(drawn(here), false)).toEqual({ kind: "done" });
      } else {
        await owner.call("device.code.create", {});
        expect(await press.look()).toEqual({ kind: "done" });
      }
      expect(restarts()).toBe(0);
      expect(here.status()).toMatchObject({ joined: true, offer: null });
      await vi.waitFor(async () => expect(await devices()).toHaveLength(1));
    },
  );

  it("#4124: a press before the app has started, or once it quits, says so and does nothing", async () => {
    const at = mac();
    const { here, quit, devices } = await removedThere(at);
    const shown = drawn(here);
    const starting = {
      kind: "busy",
      message: "Clawtrate is still starting. Try again in a moment.",
    };
    expect(await here.press.connect(shown, false)).toEqual(starting);
    expect(await here.press.look()).toEqual(starting);
    const { restarts } = presses(here);
    await quit();
    expect(await here.press.connect(shown, false)).toEqual({
      kind: "busy",
      message: "Clawtrate is closing. Try again once it's open.",
    });
    expect(await devices()).toEqual([]);
    expect(restarts()).toBe(0);
  });

  it("#4124: with the switch off, from another page, or while quitting, every press says why and nothing runs", async () => {
    expect(JOINS_THIS_MAC).toBe(false);
    const shown: BackgroundEngineDrawn = { state: "open", offer: "sharing-off", app: "beside" };
    const commands: BridgeCommand[] = [
      { type: "backgroundEngineLook" },
      { type: "backgroundEngineStart", drawn: shown },
      { type: "backgroundEngineUpdate", drawn: shown },
      { type: "backgroundEngineLetIn", drawn: shown, way: "wifi" },
      { type: "backgroundEngineNewKey", drawn: shown },
      { type: "backgroundEngineBack", drawn: shown, to: "1.9.0" },
      { type: "backgroundEngineSharingOff", drawn: shown },
      { type: "backgroundEngineConnect", drawn: shown, sharing: true },
      { type: "backgroundEngineWithout", drawn: shown },
      { type: "backgroundEngineRemove", drawn: shown },
    ];
    const pressed: string[] = [];
    const here = {
      press: {
        look: async () => (pressed.push("look"), { kind: "done" as const }),
        start: async () => (pressed.push("start"), { kind: "done" as const }),
        update: async () => (pressed.push("update"), { kind: "done" as const }),
        letIn: async () => (pressed.push("letIn"), { kind: "done" as const }),
        newKey: async () => (pressed.push("newKey"), { kind: "done" as const }),
        back: async () => (pressed.push("back"), { kind: "done" as const }),
        sharingOff: async () => (pressed.push("sharingOff"), { kind: "done" as const }),
        connect: async () => (pressed.push("connect"), { kind: "done" as const }),
        without: async () => (pressed.push("without"), { kind: "done" as const }),
        remove: async () => (pressed.push("remove"), { kind: "done" as const }),
      },
      check: async () => void pressed.push("check"),
      cancel: async () => pressed.push("cancel") > 0,
    };
    const refused = {
      kind: "refused",
      message: "Clawtrate can't do that here. Use the Clawtrate app on this Mac.",
    };
    for (const command of commands) {
      const sent = command as BackgroundEngineCommand;
      expect(isBackgroundEngineCommand(command)).toBe(true);
      expect(await answerBackgroundEngineCommand(sent, null, () => true)).toEqual(refused);
      expect(await answerBackgroundEngineCommand(sent, here, () => false)).toEqual(refused);
      expect(
        await answerBackgroundEngineCommand(
          sent,
          here,
          () => true,
          () => true,
        ),
      ).toEqual({ kind: "busy", message: "Clawtrate is closing. Try again once it's open." });
    }
    // Cancel says that it ended no wait, and ends none.
    for (const [given, caller] of [
      [null, true],
      [here, false],
    ] as const)
      expect(
        await answerBackgroundEngineCommand(
          { type: "backgroundEngineCancel" },
          given,
          () => caller,
        ),
      ).toBe(false);
    // Login Items opens for the app's own page alone, on a launch that looks for this engine.
    let opened = 0;
    for (const [given, caller] of [
      [null, true],
      [here, false],
      [here, true],
    ] as const)
      expect(
        await answerBackgroundEngineCommand(
          { type: "backgroundEngineLoginItems" },
          given,
          () => caller,
          () => false,
          async () => void (opened += 1),
        ),
      ).toBeUndefined();
    expect(opened).toBe(1);
    // A screen's look answers nothing, and doesn't look either.
    for (const [given, caller, quitting] of [
      [null, true, false],
      [here, false, false],
      [here, true, true],
    ] as const)
      expect(
        await answerBackgroundEngineCommand(
          { type: "backgroundEngineCheck" },
          given,
          () => caller,
          () => quitting,
        ),
      ).toBeUndefined();
    expect(pressed).toEqual([]);
  });

  it("#4124: a screen's look at an engine an empty app could join tells it, and joins, restarts and asks for nothing", async () => {
    const at = mac();
    // Nothing there at the start: the app opens on its own engine.
    const { here, quit } = await start(at);
    expect(here.engine).toBeNull();
    expect(here.shown()).toBeUndefined();
    const { owner, devices } = await background(at.home, { shares: false });
    const { restarts } = presses(here, { own: nothing });
    await here.check();
    expect(here.shown()).toEqual({
      state: "open",
      version: expect.any(String),
      sharing: false,
      app: "beside",
    });
    expect(here.status()).toMatchObject({ joined: false, offer: null });
    // Sharing on: still nothing is joined, and no code is asked for.
    await owner.call("device.code.create", {});
    const codes = (await owner.read("devices.list", {})) as unknown[];
    await here.check();
    expect(here.shown()).toMatchObject({ state: "open", sharing: true });
    expect(await devices()).toEqual(codes);
    expect(await devices()).toEqual([]);
    expect(restarts()).toBe(0);
    expect(existsSync(at.notes)).toBe(false);
    expect(await keptAt(at)).toEqual([]);
    await quit();
  });

  it("#4124: a screen's look takes away only an offer whose reason is gone", async () => {
    const at = mac();
    const { owner, devices } = await background(at.home, { shares: false });
    let secure = false;
    const { here } = await start(at, { secure: async () => secure });
    expect(here.status().offer).toBe("no-secure-storage");
    const { restarts } = presses(here, { own: nothing });
    await here.check();
    expect(here.status().offer).toBe("no-secure-storage");
    secure = true;
    await here.check();
    expect(here.status().offer).toBeNull();
    expect(restarts()).toBe(0);
    // Sharing that is off is an offer until it is on.
    const next = await start(at);
    expect(next.here.status().offer).toBe("sharing-off");
    await next.here.check();
    expect(next.here.status().offer).toBe("sharing-off");
    await owner.call("device.code.create", {});
    await next.here.check();
    expect(next.here.status().offer).toBeNull();
    expect(await devices()).toEqual([]);
    expect(existsSync(at.notes)).toBe(false);
  });

  it("#4124: a person's own choice stays offered through a screen's look", async () => {
    const at = mac();
    await ownWithABot(at);
    const { devices } = await background(at.home);
    const first = await start(at);
    const { runtime } = await withOwn(at, first);
    await runtime.forget();
    await vi.waitFor(async () => expect(await devices()).toEqual([]));
    await first.here.check();
    expect(first.here.status()).toMatchObject({ joined: false, offer: "computer-removed" });
    expect(await devices()).toEqual([]);
  });

  /**
   * A control socket in `home` that says its engine is starting, until `up`: then it passes each
   * request to the engine in `real`, as if that engine had opened there.
   */
  async function rising(home: string, real: string) {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    let up = false;
    const server = createServer((socket) => {
      socket.on("error", () => {});
      socket.once("data", async (data) => {
        const request = JSON.parse(String(data)) as { request: "status" };
        const said = up
          ? await askControlWithin(real, request, process.platform, 5_000).catch(() => null)
          : { ok: false, reason: "starting", version: "0.2.0" };
        socket.end(`${JSON.stringify(said)}\n`);
      });
    });
    await new Promise<void>((resolve) => server.listen(controlPath(home), resolve));
    onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
    return { open: () => void (up = true) };
  }

  it("#4124: beside the app's own bots, an engine still starting is looked at until it opens, then listed without a switch", async () => {
    const at = mac();
    await ownWithABot(at);
    const real = join(at.run, "real");
    const { devices } = await background(real);
    const there = await rising(at.home, real);
    const first = await start(at);
    expect(first.here.engine).toBeNull();
    expect(first.here.shown()).toMatchObject({ state: "starting", app: "beside" });
    const { runtime } = await withOwn(at, first, { background: first.here });
    const shown = runtime.client.state.botHomeId;
    const { restarts } = presses(first.here, {
      add: (link, show) =>
        show
          ? runtime.connect(link)
          : (runtime.setup.run(undefined, () =>
              runtime.addCode(
                link,
                () => false,
                () => false,
              ),
            ) ?? Promise.resolve({ kind: "busy" })),
    });
    there.open();
    // Its note is the join's last write.
    await vi.waitFor(() => {
      const [note] = existsSync(at.notes) ? readdirSync(at.notes) : [];
      expect(JSON.parse(readFileSync(join(at.notes, note!), "utf8"))).toMatchObject({
        session: "joined",
        device: expect.any(String),
      });
    });
    expect(first.here.status()).toMatchObject({ engine: { state: "open" }, joined: true });
    expect(await devices()).toHaveLength(1);
    expect(runtime.client.state.botHomes!.map(({ name }) => name)).toContain("This Mac");
    expect(runtime.client.state.botHomeId).toBe(shown);
    expect(restarts()).toBe(0);
  });

  it("#4124: while an offer stands and the app is open on the engine, a stop and a start are told, and nothing joins", async () => {
    const at = mac();
    const { here, close, port } = await removedThere(at);
    await close();
    await vi.waitFor(() => expect(here.shown()).toMatchObject({ state: "stopped" }));
    const again = await background(at.home, { port });
    await vi.waitFor(() =>
      expect(here.shown()).toMatchObject({ state: "open", offer: "device-removed" }),
    );
    expect(await again.devices()).toEqual([]);
    expect(here.status().joined).toBe(false);
  });

  it("#4124: screens that look at once share one look, and a press meanwhile isn't refused", async () => {
    const at = mac();
    const { asked } = await standIn(at.home, () => ({
      ok: true,
      engineId: "00000000-0000-4000-8000-000000000000",
      port: 1,
      version: "0.1.0",
      sharing: false,
    }));
    const { here } = await start(at);
    expect(here.status().offer).toBe("sharing-off");
    const { press } = presses(here, { own: nothing });
    const before = asked.length;
    await Promise.all([here.check(), here.check()]);
    expect(asked.length - before).toBe(1);
    const [, , pressed] = await Promise.all([here.check(), here.check(), press.look()]);
    expect(pressed).toEqual({ kind: "done" });
    expect(asked.every((request) => request === "status")).toBe(true);
  });

  /** A new code for this Mac's engine at `host`, as Add a computer makes it. */
  const linkFor = async (owner: EngineClient, host: string) => {
    const { code } = (await owner.call("device.code.create", { host })) as { code: string };
    return engineLink(host, code);
  };
  /** The names the list shows beside the app's own engine. */
  const names = ({ runtime }: Awaited<ReturnType<typeof withOwn>>) =>
    (runtime.client.state.botHomes ?? []).map(({ name }) => name);

  it.each(["device", "sharing"] as const)(
    "#4124: Connect works at the start after the %s there ended while the app was closed",
    async (how) => {
      const at = mac();
      const { owner, devices } = await background(at.home);
      const first = await start(at);
      await connected(first.client!);
      await first.quit();
      if (how === "device")
        await owner.call("device.revoke", { deviceId: (await devices())[0]!.id });
      else await owner.call("sharing.off", {});
      const { here } = await start(at);
      expect(here.engine).toBeNull();
      const { press, restarts } = presses(here, { own: nothing });
      expect(await press.connect(drawn(here), how === "sharing")).toEqual({ kind: "done" });
      expect(await press.look()).toEqual({ kind: "done" });
      expect(restarts()).toBe(1);
      expect(await devices()).toHaveLength(1);
      expect((await start(at)).here.status()).toMatchObject({ joined: true, offer: null });
    },
  );

  /** Opened without This Mac, then started again, with `bots` in the app's own engine or none. */
  async function openedWithout(at: Mac, bots: boolean) {
    const engine = await background(at.home);
    const opened = await start(at);
    await connected(opened.client!);
    expect(await presses(opened.here).press.without(drawn(opened.here))).toEqual({
      kind: "done",
    });
    await opened.quit();
    if (bots) await ownWithABot(at);
    const second = await start(at);
    expect(second.here.shown()).toMatchObject({ offer: "opened-without", app: "beside" });
    const app = await withOwn(at, second, { background: second.here });
    return { ...engine, second, app };
  }

  it.each([true, false])(
    "#4124: opened without This Mac, then added with a setup link and removed: removed stays removed after a restart (own bots: %s)",
    async (bots) => {
      const at = mac();
      const { owner, port, devices, second, app } = await openedWithout(at, bots);
      expect(await app.runtime.connect(await linkFor(owner, `127.0.0.1:${port}`))).toEqual({
        kind: "connected",
      });
      // The session kept out of the list is let go of: This Mac is the list's now.
      expect(await keptAt(at)).toHaveLength(1);
      await vi.waitFor(async () => expect(await devices()).toHaveLength(1));
      expect(existsSync(join(at.notes, "without.json"))).toBe(false);
      expect(await app.runtime.forget()).toEqual({ state: "removed" });
      expect(second.here.status()).toMatchObject({ joined: false, offer: "computer-removed" });
      await vi.waitFor(async () => expect(await devices()).toEqual([]));
      await app.quit();
      expect(await keptAt(at)).toEqual([]);
      const next = await start(at);
      expect(next.here.status()).toMatchObject({ joined: false, offer: "computer-removed" });
      expect(await devices()).toEqual([]);
    },
  );

  it("#4124: opened without This Mac, then added with a setup link: the next start lists it once", async () => {
    const at = mac();
    const { owner, port, devices, app } = await openedWithout(at, true);
    await app.runtime.connect(await linkFor(owner, `127.0.0.1:${port}`));
    await app.quit();
    const next = await start(at);
    expect(next.here.status()).toMatchObject({ joined: true, offer: null });
    const again = await withOwn(at, next, { background: next.here });
    expect(names(again).filter((name) => name === "This Mac")).toHaveLength(1);
    expect(await devices()).toHaveLength(1);
  });

  it.each(["answers", "is stopped"])(
    "#4124: opened without This Mac, Connect beside the app's own bots, Try now, Remove: removed stays removed after a restart (the engine %s at Try now)",
    async (how) => {
      const at = mac();
      const engine = await openedWithout(at, true);
      const { second, app, devices } = engine;
      const { press } = presses(second.here, { add: (link) => app.runtime.connect(link) });
      expect(await press.connect(drawn(second.here), false)).toEqual({ kind: "done" });
      expect(await keptAt(at)).toHaveLength(1);
      if (how === "is stopped") await engine.close();
      expect(await press.look()).toEqual({ kind: "done" });
      expect(await app.runtime.forget()).toEqual({ state: "removed" });
      expect(await keptAt(at)).toEqual([]);
      expect(second.here.status()).toMatchObject({ joined: false, offer: "computer-removed" });
      await app.quit();
      if (how === "is stopped") await background(at.home, { port: engine.port });
      const next = await start(at);
      expect(next.here.status()).toMatchObject({ joined: false, offer: "computer-removed" });
      const listed = await withOwn(at, next, { background: next.here });
      expect(names(listed)).not.toContain("This Mac");
      expect(await keptAt(at)).toEqual([]);
      if (how === "answers") await vi.waitFor(async () => expect(await devices()).toEqual([]));
    },
  );

  it("#4124: the app open on This Mac connects again after the same engine was added by another address and restarted", async () => {
    const at = mac();
    const engine = await background(at.home);
    const far = "studio.example.com";
    const open = (url: string, host?: string) =>
      url.includes(far) ? dial(`ws://127.0.0.1:${engine.port}/ws`, far) : dial(url, host);
    const first = await start(at, { open });
    await connected(first.client!);
    const local = (await first.here.engine!.started) as Parameters<
      typeof withOtherComputer
    >[0]["local"];
    const runtime = await withOtherComputer({
      local,
      store: first.here.store,
      open: first.open,
      deviceName: "Studio Mac",
      left: first.here.left,
      background: first.here,
    });
    onTestFinished(() => runtime.client.stop());
    expect(await runtime.connect(await linkFor(engine.owner, far))).toEqual({
      kind: "connected",
    });
    expect(first.here.status()).toMatchObject({ joined: true, offer: null });
    await engine.close();
    await until(first.client!.store, (state) => state.connection.status !== "connected");
    await background(at.home, { port: engine.port });
    await connected(first.client!);
    expect(first.here.status()).toMatchObject({ joined: true, offer: null });
  });

  it("#4124: opened without This Mac before it said which it is, then added with a setup link: the next start lists it and offers nothing", async () => {
    const at = mac();
    const held = await standIn(at.home, () => ({
      ok: false,
      reason: "starting",
      version: "0.2.0",
    }));
    const opened = await start(at);
    expect(opened.here.engine).not.toBeNull();
    expect(await presses(opened.here).press.without(drawn(opened.here))).toEqual({
      kind: "done",
    });
    await opened.quit();
    await ownWithABot(at);
    const second = await start(at);
    expect(second.here.shown()).toMatchObject({ offer: "opened-without" });
    await held.close();
    const { owner, port } = await background(at.home);
    const app = await withOwn(at, second, { background: second.here });
    expect(await app.runtime.connect(await linkFor(owner, `127.0.0.1:${port}`))).toEqual({
      kind: "connected",
    });
    await app.quit();
    const next = await start(at);
    expect(next.here.status()).toMatchObject({ joined: true, offer: null });
    expect(await next.here.store.load()).not.toBeNull();
    expect(existsSync(join(at.notes, "without.json"))).toBe(false);
  });

  it("#4124: Connect again after a typed code's engine moved leaves one device there and keeps the person's name for it", async () => {
    const at = mac();
    const first = await background(at.home);
    await typed(at, first);
    const store = sealedComputerStore(at.kept, fakeBox());
    await store.save({ ...(await store.load())!, called: "Kitchen" });
    await first.close();
    const moved = await background(at.home, { port: await freePort(first.port) });
    joinNotes(at.notes).set(moved.engine.engineId, "trying");
    const { here } = await start(at);
    expect(here.shown()).toMatchObject({ offer: "unfinished", app: "beside" });
    const { press, restarts } = presses(here, { own: nothing });
    expect(await press.connect(drawn(here), false)).toEqual({ kind: "done" });
    expect(restarts()).toBe(1);
    await vi.waitFor(async () => expect(await moved.devices()).toHaveLength(1));
    const kept = await keptAt(at);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ called: "Kitchen", host: `127.0.0.1:${moved.port}` });
    expect((await moved.devices())[0]!.id).toBe(kept[0]!.device.id);
  });

  it("#4124: Connect again after the engine moved lasts, though the list still had the session it replaced and saved it", async () => {
    const at = mac();
    const first = await background(at.home);
    await typed(at, first);
    await first.close();
    const moved = await background(at.home, { port: await freePort(first.port) });
    joinNotes(at.notes).set(moved.engine.engineId, "trying");
    const { here } = await start(at);
    // What the rest of the app read at its start, and goes on with until Clawtrate restarts.
    const read = (await here.store.load())!;
    expect(read.host).toBe(`127.0.0.1:${first.port}`);
    let saved: unknown;
    const { press } = presses(here, {
      own: nothing,
      restart: () => {
        saved = here.store.save(read);
        return "restarting";
      },
    });
    expect(await press.connect(drawn(here), false)).toEqual({ kind: "done" });
    expect(await saved).toBe(true);
    expect(here.status()).toMatchObject({ joined: true, offer: null });
    expect((await keptAt(at)).map(({ host }) => host)).toEqual([`127.0.0.1:${moved.port}`]);
    const next = await start(at);
    await connected(next.client!);
    expect(next.here.status()).toMatchObject({ joined: true, offer: null });
    expect(await moved.devices()).toHaveLength(1);
  });

  it("#4124: Turn on sharing and connect after a typed code's engine moved lists This Mac once", async () => {
    const at = mac();
    const first = await background(at.home);
    await typed(at, first);
    await ownWithABot(at);
    await first.owner.call("sharing.off", {});
    await first.close();
    const moved = await background(at.home, { port: await freePort(first.port), shares: false });
    const second = await start(at);
    expect(second.here.shown()).toMatchObject({ offer: "sharing-off", app: "beside" });
    const app = await withOwn(at, second, { background: second.here });
    const { press } = presses(second.here, { add: (link) => app.runtime.connect(link) });
    expect(await press.connect(drawn(second.here), true)).toEqual({ kind: "done" });
    expect(names(app).filter((name) => name === "This Mac")).toHaveLength(1);
    expect(await keptAt(at)).toHaveLength(1);
    // The session for the address it left is ended over the new one.
    await vi.waitFor(async () => expect(await moved.devices()).toHaveLength(1));
  });

  it.each(["is refused", "throws"])(
    "#4124: Remove whose save %s changes nothing: the session stays through the list's next save, and Remove then works",
    async (how) => {
      const at = mac();
      const engine = await background(at.home);
      const kept = sealedComputerStore(at.kept, fakeBox());
      let full = false;
      const { here, client, quit } = await start(at, {
        store: {
          load: kept.load,
          save: async (list) => {
            if (!full) return kept.save(list);
            if (how === "throws") throw new Error("The disk is full.");
            return false;
          },
        },
      });
      await connected(client!);
      const [device] = await engine.devices();
      const { press, restarts } = presses(here);
      // What the rest of the app read at its start: no other computer.
      const list = await here.store.load();
      full = true;
      expect(await press.remove(drawn(here))).toEqual({ kind: "failed" });
      expect(restarts()).toBe(0);
      expect(here.status()).toMatchObject({ joined: true, offer: null });
      full = false;
      expect(await here.store.save(list)).toBe(true);
      expect(await keptAt(at)).toMatchObject([{ device: { id: device!.id } }]);
      // The engine restarts: the app connects again, on the same session.
      await engine.close();
      await until(client!.store, (state) => state.connection.status !== "connected");
      const again = await background(at.home, { port: engine.port });
      await connected(client!);
      expect(await again.devices()).toMatchObject([{ id: device!.id }]);
      expect(await press.remove(drawn(here))).toEqual({ kind: "done" });
      expect(restarts()).toBe(1);
      expect(await again.devices()).toEqual([]);
      expect(await keptAt(at)).toEqual([]);
      await quit();
      expect((await start(at)).here.status()).toMatchObject({
        joined: false,
        offer: "computer-removed",
      });
    },
  );

  it("#4124: Remove lets go of the earlier sessions there too, which the session in use was still to end", async () => {
    const at = mac();
    const engine = await background(at.home);
    await typed(at, engine);
    await typed(at, engine, "localhost");
    const [earlier, later] = await keptAt(at);
    await sealedComputerStore(at.kept, fakeBox()).save({
      ...later!,
      toEnd: [earlier!.device.id],
    });
    expect(await engine.devices()).toHaveLength(2);
    const { here, client } = await start(at);
    await connected(client!);
    const { press, restarts } = presses(here);
    expect(await press.remove(drawn(here))).toEqual({ kind: "done" });
    expect(restarts()).toBe(1);
    expect(await engine.devices()).toEqual([]);
  });

  it("#4124: This Mac added by its own address while the app is open on it is one computer after the next start", async () => {
    const at = mac();
    const engine = await background(at.home);
    const first = await start(at);
    await connected(first.client!);
    const [own] = await keptAt(at);
    const local = (await first.here.engine!.started) as Parameters<
      typeof withOtherComputer
    >[0]["local"];
    const runtime = await withOtherComputer({
      local,
      store: first.here.store,
      open: first.open,
      deviceName: "Studio Mac",
      left: first.here.left,
      background: first.here,
    });
    onTestFinished(() => runtime.client.stop());
    expect(await runtime.connect(await linkFor(engine.owner, `127.0.0.1:${engine.port}`))).toEqual({
      kind: "connected",
    });
    expect(await engine.devices()).toHaveLength(2);
    runtime.client.stop();
    await first.quit();
    const next = await start(at);
    await connected(next.client!);
    // The app is open on it, and lists it nowhere else.
    expect(await next.here.store.load()).toBeNull();
    // The session the app's own code made is the one that stays: it is good at any port.
    expect((await keptAt(at)).map(({ device }) => device.id)).toEqual([own!.device.id]);
    await vi.waitFor(async () => expect(await engine.devices()).toHaveLength(1));
  });

  it("#4124: This Mac listed twice stays so while its engine is stopped, when no session there can be ended", async () => {
    const at = mac();
    const engine = await background(at.home);
    await typed(at, engine);
    await typed(at, engine, "localhost");
    const entries = await keptAt(at);
    expect(entries).toHaveLength(2);
    // The app joined it before: a start knows which engine it was, though nothing answers there.
    joinNotes(at.notes).set(engine.engine.engineId, "joined");
    await engine.close();
    const stopped = await start(at);
    expect(stopped.here.status().engine).toMatchObject({ state: "stopped" });
    expect(await keptAt(at)).toEqual(entries);
    await stopped.quit();
  });

  it.each(["first", "last"])(
    "#4124: This Mac listed twice keeps the name the person typed when the start makes it one, with the named entry %s",
    async (named) => {
      const at = mac();
      const engine = await background(at.home);
      await typed(at, engine);
      await typed(at, engine, "localhost");
      const [one, other] = await keptAt(at);
      const entries =
        named === "first"
          ? [{ ...other!, called: "Studio" }, one!]
          : [one!, { ...other!, called: "Studio" }];
      const [head, ...others] = entries;
      await sealedComputerStore(at.kept, fakeBox()).save({ ...head!, others });
      expect(await engine.devices()).toHaveLength(2);
      // A write that fails drops nothing, and the name stays where it was.
      const real = sealedComputerStore(at.kept, fakeBox());
      const failing = await start(at, {
        store: { load: () => real.load(), save: async () => false },
      });
      await connected(failing.client!);
      expect(await keptAt(at)).toEqual(entries);
      expect(await engine.devices()).toHaveLength(2);
      await failing.quit();
      const next = await start(at);
      await connected(next.client!);
      expect(await keptAt(at)).toMatchObject([{ called: "Studio" }]);
      await vi.waitFor(async () => expect(await engine.devices()).toHaveLength(1));
    },
  );

  it("#4124: the app open on an engine that stops before it ever opened says it isn't running", async () => {
    const at = mac();
    const held = await standIn(at.home, () => ({
      ok: false,
      reason: "starting",
      version: "0.2.0",
    }));
    const opened = await start(at, { retryFirstMs: 60_000 });
    expect(opened.here.engine).not.toBeNull();
    expect(opened.here.shown()).toMatchObject({ state: "starting", app: "on" });
    await held.close();
    await opened.here.check();
    expect(opened.here.shown()).toMatchObject({ state: "stopped", app: "on" });
  });

  it("#4124: beside the app's own bots, a first join let in late lists This Mac at once, with no press and no second yes", async () => {
    const at = mac();
    await ownWithABot(at);
    const there = await background(at.home, { waitForYes: "always" });
    const tablet = await answering(there.owner, there.port);
    const { told, open } = tellsOfWait(dial);
    const first = await start(at, { startMs: 0, open });
    expect(first.here.engine).toBeNull();
    await told;
    const app = await withOwn(at, first, { background: first.here });
    const { restarts } = pressesOn(first.here, app);
    expect(names(app)).not.toContain("This Mac");
    const shown = app.runtime.client.state.botHomeId;
    await tablet.says(true);
    await vi.waitFor(() => expect(names(app)).toContain("This Mac"));
    expect(app.runtime.client.state.botHomeId).toBe(shown);
    expect(restarts()).toBe(0);
    await vi.waitFor(() =>
      expect(first.here.status()).toMatchObject({ joined: true, offer: null }),
    );
    expect(await keptAt(at)).toHaveLength(1);
    expect((await there.devices()).map(({ name }) => name).toSorted()).toEqual([
      "Studio Mac",
      "Tablet",
    ]);
    expect(there.owner.state.joining?.requests ?? []).toEqual([]);
  });

  type Own = Pick<
    ClawtrateState,
    | "connection"
    | "bots"
    | "tasksByBot"
    | "engineImport"
    | "engineWork"
    | "engineAgents"
    | "accounts"
    | "workMachines"
  >;
  /** The presses as the main process answers them, with `over` for what goes on in the app. */
  function pressesOn(
    here: ThisMac,
    { runtime }: Awaited<ReturnType<typeof withOwn>>,
    over: {
      state?: Partial<Own>;
      unsent?: boolean;
      inCall?: boolean;
      unlisted?: boolean;
      sending?(): boolean;
    } = {},
  ) {
    let restarts = 0;
    const own = () => ({ ...runtime.local.state, ...over.state });
    const { press } = presses(here, {
      restart(anyway) {
        const held = restartHeld({
          engine: own(),
          unsent: over.unsent === true,
          setupBy: runtime.setup.by,
          sending: over.sending?.() === true,
          inCall: over.inCall === true,
        });
        if (!anyway && held !== null) return held;
        restarts += 1;
        return "restarting";
      },
      own,
      add: (link, _show, waits) => runtime.connect(link, undefined, undefined, waits),
      addKept: async (session) => !over.unlisted && runtime.addKept(session),
    });
    return { press, restarts: () => restarts };
  }

  /**
   * An app with no bots of its own, whose device on this Mac's engine was removed there. Connect
   * again was pressed, and waits for the tablet's yes; what `over` says goes on only since then.
   */
  async function waitsOn(
    over: Parameters<typeof pressesOn>[2] = {},
    more: { store?(at: Mac): ReturnType<typeof sealedComputerStore>; dial?: typeof dial } = {},
  ) {
    const at = mac();
    const there = await background(at.home, { waitForYes: "always" });
    const joined = await start(at);
    await connected(joined.client!);
    await joined.quit();
    await there.owner.call("device.revoke", { deviceId: (await there.devices())[0]!.id });
    const tablet = await answering(there.owner, there.port);
    const { told, open } = tellsOfWait(more.dial ?? dial);
    const second = await start(at, { open, ...(more.store && { store: more.store(at) }) });
    const { here } = second;
    expect(here.shown()).toMatchObject({ offer: "device-removed", app: "beside" });
    const app = await withOwn(at, second, { background: here });
    const going = {};
    const { press, restarts } = pressesOn(here, app, going);
    const answer = press.connect(drawn(here), false);
    await told;
    Object.assign(going, over);
    return { at, there, tablet, here, app, going, press, restarts, answer };
  }
  /** That engine's devices, by name, and whether any waits there: one more code would. */
  const letIn = async ({ devices, owner }: Awaited<ReturnType<typeof background>>) => {
    expect(owner.state.joining?.requests).toEqual([]);
    return (await devices()).map(({ name }) => name).toSorted();
  };

  it("#4124: a yes that comes once the app has a bot of its own and brings others over lists This Mac beside them, with no restart", async () => {
    const importing = { state: { engineImport: { state: "running" } } } as object;
    const { at, there, tablet, here, app, restarts, answer } = await waitsOn(importing);
    await createBot(app.runtime.local, "Mia");
    await until(app.runtime.local.store, ({ bots }) => bots.length === 1);
    const shown = app.runtime.client.state.botHomeId;
    await tablet.says(true);
    expect(await answer).toEqual({ kind: "done" });
    expect(restarts()).toBe(0);
    expect(names(app)).toContain("This Mac");
    expect(app.runtime.client.state.botHomeId).toBe(shown);
    expect(here.shown()).not.toHaveProperty("offer");
    expect(await letIn(there)).toEqual(["Studio Mac", "Tablet"]);
    // The next start has it listed once, beside them.
    await app.quit();
    const next = await start(at);
    expect(next.here.engine).toBeNull();
    expect(next.here.status()).toMatchObject({ joined: true, offer: null });
    expect(await keptAt(at)).toHaveLength(1);
  });

  it.each([
    ["an import", { state: { engineImport: {} } }],
    ["an agent program's install", { state: { engineAgents: [{ installing: true }] } }],
    ["a sign-in", { state: { engineAgents: [{ signingIn: true }] } }],
    [
      "a sign-in of a subscription",
      { state: { accounts: { accounts: [{ ownSigningIn: true }] } } },
    ],
    ["a move of bots to this Mac", { state: { workMachines: [{ bringing: true }] } }],
    ["a message not sent yet", { unsent: true }],
    ["a call with a bot on another computer", { inCall: true }],
  ] as unknown as [string, Parameters<typeof pressesOn>[2]][])(
    "#4124: a yes that comes during %s restarts nothing until Connect, which then needs no other code or yes",
    async (_, over) => {
      const { at, there, tablet, here, app, going, press, restarts, answer } = await waitsOn(over);
      await tablet.says(true);
      const devices = ["Studio Mac", "Tablet"];
      const kept = { state: "open", offer: "let-in", app: "beside" };
      expect(await answer).toEqual({ kind: "changed" });
      expect(here.shown()).toMatchObject(kept);
      // Still going on: Connect says why it can't, and nothing else happens.
      expect(await press.connect(drawn(here), false)).toEqual({ kind: "working" });
      expect(here.shown()).toMatchObject(kept);
      expect(restarts()).toBe(0);
      expect(await letIn(there)).toEqual(devices);
      Object.assign(going, { state: {}, unsent: false, inCall: false });
      expect(await press.connect(drawn(here), false)).toEqual({ kind: "done" });
      expect(restarts()).toBe(1);
      expect(await letIn(there)).toEqual(devices);
      await app.quit();
      const next = await start(at);
      await connected(next.client!);
      expect(await letIn(there)).toEqual(devices);
    },
  );

  it("#4124: a yes that comes while nothing goes on waits for Connect too, and only that press restarts", async () => {
    const { there, tablet, here, press, restarts, answer } = await waitsOn();
    await tablet.says(true);
    expect(await answer).toEqual({ kind: "changed" });
    expect(here.shown()).toMatchObject({ state: "open", offer: "let-in", app: "beside" });
    expect(here.shown()).not.toHaveProperty("lists");
    // A screen's look, or Try again, isn't that press.
    await here.check();
    expect(await press.look()).toEqual({ kind: "done" });
    expect(here.shown()).toMatchObject({ state: "open", offer: "let-in", app: "beside" });
    expect(restarts()).toBe(0);
    expect(await press.connect(drawn(here), false)).toEqual({ kind: "done" });
    expect(restarts()).toBe(1);
    expect(await letIn(there)).toEqual(["Studio Mac", "Tablet"]);
  });

  it("#4124: a message on its way to a bot on another computer holds Connect back, which restarts once it has arrived", async () => {
    const far = await background(mac().home);
    await createBot(far.owner, "Wren");
    // What goes to that engine waits here, as on a slow connection.
    const waiting: (() => void)[] = [];
    let slow = false;
    const { tablet, here, app, going, press, restarts, answer } = await waitsOn(
      {},
      {
        dial(url, host) {
          if (!url.includes(`:${far.port}/`)) return dial(url, host);
          // By a name of its own, as this Mac's address is only its own engine's.
          const socket = dial(`ws://127.0.0.1:${far.port}/ws`);
          const send = socket.send.bind(socket);
          socket.send = (data) => void (slow ? waiting.push(() => send(data)) : send(data));
          return socket;
        },
      },
    );
    await tablet.says(true);
    expect(await answer).toEqual({ kind: "changed" });
    const { code } = (await far.owner.call("device.code.create", {})) as { code: string };
    const { runtime } = app;
    expect(await runtime.connect(engineLink(`mini.example:${far.port}`, code))).toEqual({
      kind: "connected",
    });
    const botId = await until(runtime.client.store, ({ bots }) => bots[0]?.id);
    const sends = createSendsGoing();
    Object.assign(going, { sending: sends.any });
    const session = runtime.session({});
    onTestFinished(() => session.dispose());
    slow = true;
    const command = { type: "createTask", botId, text: "Water the beds", label: null } as const;
    const sent = sends.follow(command, session.apply(command));
    await vi.waitFor(() => expect(waiting).not.toEqual([]));
    expect(await press.connect(drawn(here), false)).toEqual({ kind: "sending" });
    // With anything else that isn't done, waiting alone doesn't help.
    Object.assign(going, { unsent: true });
    expect(await press.connect(drawn(here), false)).toEqual({ kind: "working" });
    Object.assign(going, { unsent: false });
    expect(here.shown()).toMatchObject({ offer: "let-in" });
    expect(restarts()).toBe(0);
    slow = false;
    for (const go of waiting.splice(0)) go();
    const { key } = await sent;
    await until(far.owner.store, ({ tasksByBot }) =>
      tasksByBot[botId]?.some((task) => task.key === key),
    );
    expect(await press.connect(drawn(here), false)).toEqual({ kind: "done" });
    expect(restarts()).toBe(1);
  });

  it("#4124: with a Google account and no bot of its own, the card says Connect lists This Mac, and it does", async () => {
    const { tablet, here, app, going, press, restarts, answer } = await waitsOn({
      state: { connections: { accounts: [{ id: "g1" }] } },
      unlisted: true,
    } as object);
    await tablet.says(true);
    expect(await answer).toEqual({ kind: "changed" });
    expect(here.shown()).toMatchObject({ offer: "let-in", lists: true });
    Object.assign(going, { unlisted: false });
    expect(await press.connect(drawn(here), false)).toEqual({ kind: "done" });
    expect(restarts()).toBe(0);
    expect(names(app)).toContain("This Mac");
  });

  it("#4124: a bot made or deleted here while the card is up changes what the window says Connect does", async () => {
    const { tablet, here, app, press, restarts, answer } = await waitsOn({ unsent: true });
    await tablet.says(true);
    expect(await answer).toEqual({ kind: "changed" });
    const { client, local } = app.runtime;
    const card = () => client.state.connection.backgroundEngine;
    await vi.waitFor(() => expect(card()).toMatchObject({ offer: "let-in" }));
    expect(card()).not.toHaveProperty("lists");
    await createBot(local, "Mia");
    await vi.waitFor(() => expect(card()).toMatchObject({ offer: "let-in", lists: true }));
    await local.command("bot.remove", { botId: local.state.bots[0]!.id });
    await vi.waitFor(() => expect(card()).not.toHaveProperty("lists"));
    // What it says is what the press goes by: this one would restart, and something isn't sent.
    expect(await press.connect(drawn(here), false)).toEqual({ kind: "working" });
    expect(restarts()).toBe(0);
  });

  it("#4124: a yes that comes while another computer is being added restarts nothing, and neither does Connect until that is over", async () => {
    const { tablet, here, app, press, restarts, answer } = await waitsOn();
    const adds = Promise.withResolvers<void>();
    void app.runtime.setup.run("window", () => adds.promise);
    await tablet.says(true);
    expect(await answer).toEqual({ kind: "changed" });
    expect(here.shown()).toMatchObject({ offer: "let-in" });
    expect(await press.connect(drawn(here), false)).toEqual({ kind: "working" });
    expect(restarts()).toBe(0);
    adds.resolve();
    await vi.waitFor(() => expect(app.runtime.setup.by).toBeNull());
    expect(await press.connect(drawn(here), false)).toEqual({ kind: "done" });
    expect(restarts()).toBe(1);
  });

  it("#4124: let in, then removed there before Connect: it says the connection has ended, and nothing restarts", async () => {
    const { there, tablet, here, press, restarts, answer } = await waitsOn();
    await tablet.says(true);
    await answer;
    const mine = (await there.devices()).find(({ name }) => name === "Studio Mac")!;
    await there.owner.call("device.revoke", { deviceId: mine.id });
    expect(await press.connect(drawn(here), false)).toEqual({ kind: "changed" });
    expect(here.shown()).toMatchObject({ offer: "device-removed", app: "beside" });
    expect(restarts()).toBe(0);
  });

  it("#4124: a yes that comes while the app's last bot still moves away lists This Mac, with no restart", async () => {
    const move = { id: "m1", bots: [{ id: "b1", name: "Wren" }], moved: 0, state: "moving" };
    const over = { state: { engineWork: { joined: true, move } } } as object;
    const { there, tablet, app, restarts, answer } = await waitsOn(over);
    await tablet.says(true);
    expect(await answer).toEqual({ kind: "done" });
    expect(restarts()).toBe(0);
    expect(names(app)).toContain("This Mac");
    expect(await letIn(there)).toEqual(["Studio Mac", "Tablet"]);
  });

  it("#4124: let in while something went on, then given a bot of its own, the app lists This Mac at Connect, with no switch, restart, code or yes", async () => {
    const { there, tablet, here, app, going, press, restarts, answer } = await waitsOn({
      unsent: true,
    });
    await tablet.says(true);
    await answer;
    await createBot(app.runtime.local, "Mia");
    await until(app.runtime.local.store, ({ bots }) => bots.length === 1);
    Object.assign(going, { unsent: false });
    const shown = app.runtime.client.state.botHomeId;
    expect(await press.connect(drawn(here), false)).toEqual({ kind: "done" });
    expect(restarts()).toBe(0);
    expect(names(app)).toContain("This Mac");
    expect(app.runtime.client.state.botHomeId).toBe(shown);
    expect(await letIn(there)).toEqual(["Studio Mac", "Tablet"]);
  });

  it.each([true, false])(
    "#4124: let in while something went on, a quit and an engine started again elsewhere lose nothing (own bots since: %s)",
    async (bots) => {
      const { at, there, tablet, here, app, press, restarts, answer } = await waitsOn({
        unsent: true,
      });
      await tablet.says(true);
      await answer;
      await there.close();
      await here.check();
      expect(here.shown()).toMatchObject({ state: "stopped", offer: "let-in" });
      // Try again finds nothing yet, and what it says next is the same.
      expect(await press.look()).toEqual({ kind: "done" });
      expect(here.shown()).toMatchObject({ state: "stopped", offer: "let-in" });
      expect(restarts()).toBe(0);
      await app.quit();
      if (bots) await ownWithABot(at);
      const again = await background(at.home, {
        waitForYes: "always",
        port: await freePort(there.port),
      });
      const next = await start(at);
      expect(next.here.engine === null).toBe(bots);
      expect(next.here.status()).toMatchObject({ joined: true, offer: null });
      if (bots) await connected(listedClient(await withOwn(at, next, { background: next.here })));
      else await connected(next.client!);
      expect(await letIn(again)).toEqual(["Studio Mac", "Tablet"]);
    },
  );

  it("#4124: a session that can't be listed is kept for Connect, which lists it where the engine listens by now", async () => {
    const { at, there, tablet, here, app, going, press, answer } = await waitsOn({
      unlisted: true,
    });
    await createBot(app.runtime.local, "Mia");
    await until(app.runtime.local.store, ({ bots }) => bots.length === 1);
    await tablet.says(true);
    expect(await answer).toEqual({ kind: "changed" });
    // The windows are told what that Connect does.
    expect(app.runtime.client.state.connection.backgroundEngine).toMatchObject({
      offer: "let-in",
      lists: true,
    });
    expect(await press.connect(drawn(here), false)).toEqual({ kind: "failed" });
    expect(names(app)).not.toContain("This Mac");
    await there.close();
    const port = await freePort(there.port);
    const again = await background(at.home, { waitForYes: "always", port });
    Object.assign(going, { unlisted: false });
    expect(await press.connect(drawn(here), false)).toEqual({ kind: "done" });
    await connected(listedClient(app));
    expect(await letIn(again)).toEqual(["Studio Mac", "Tablet"]);
  });

  it("#4124: a list whose write fails as it takes This Mac in loses no session: Connect lists it, with no code or yes", async () => {
    let fails: "" | "next" | "now" = "";
    const { there, tablet, here, app, press, answer } = await waitsOn(
      {},
      {
        store(at) {
          const real = sealedComputerStore(at.kept, fakeBox());
          const save: typeof real.save = async (list) => {
            if (fails === "now") throw new Error("No space left");
            const saved = await real.save(list);
            // The new session itself is kept first, and the list's own write comes after.
            if (fails === "next") fails = "now";
            return saved;
          };
          return { load: () => real.load(), save };
        },
      },
    );
    await createBot(app.runtime.local, "Mia");
    await until(app.runtime.local.store, ({ bots }) => bots.length === 1);
    fails = "next";
    await tablet.says(true);
    expect(await answer).toEqual({ kind: "changed" });
    expect(fails).toBe("now");
    expect(here.shown()).toMatchObject({ offer: "let-in" });
    expect(names(app)).not.toContain("This Mac");
    fails = "";
    expect(await press.connect(drawn(here), false)).toEqual({ kind: "done" });
    expect(names(app)).toContain("This Mac");
    await connected(listedClient(app));
    expect(await letIn(there)).toEqual(["Studio Mac", "Tablet"]);
  });

  it("#4124: Connect while something goes on joins with this press, and restarts only at the next one", async () => {
    const at = mac();
    let secure = false;
    const { devices } = await background(at.home);
    const first = await start(at, { secure: async () => secure });
    expect(first.here.shown()).toMatchObject({ offer: "no-secure-storage", app: "beside" });
    const app = await withOwn(at, first, { background: first.here });
    const going = { unsent: true };
    const { press, restarts } = pressesOn(first.here, app, going);
    secure = true;
    expect(await press.look()).toEqual({ kind: "changed" });
    expect(first.here.shown()).toMatchObject({ offer: "let-in" });
    expect(await devices()).toHaveLength(1);
    going.unsent = false;
    expect(await press.connect(drawn(first.here), false)).toEqual({ kind: "done" });
    expect(restarts()).toBe(1);
    expect(await devices()).toHaveLength(1);
  });

  it("#4124: once Turn on sharing and connect has made its code, sharing isn't said to be off any more", async () => {
    const at = mac();
    const there = await background(at.home, { waitForYes: "always" });
    await answering(there.owner, there.port);
    await there.owner.call("sharing.off", {});
    const { told, open } = tellsOfWait(dial);
    const { here } = await start(at, { open });
    expect(here.shown()).toMatchObject({ offer: "sharing-off", sharing: false });
    const { press } = presses(here, { own: nothing });
    const answer = press.connect(drawn(here), true);
    await told;
    await vi.waitFor(() => expect(here.shown()).toHaveProperty("join"));
    expect(here.shown()).toMatchObject({ sharing: true });
    await here.cancel();
    await answer;
    expect(here.shown()).toMatchObject({ sharing: true });
  });

  it("#4124: beside bots of the app's own, that code says it too while its yes is waited for", async () => {
    const at = mac();
    await ownWithABot(at);
    const there = await background(at.home, { waitForYes: "always" });
    await answering(there.owner, there.port);
    await there.owner.call("sharing.off", {});
    const { told, open } = tellsOfWait(dial);
    const first = await start(at, { open });
    const { here } = first;
    const app = await withOwn(at, first, { background: here });
    await until(app.runtime.local.store, ({ bots }) => bots.length === 1);
    expect(here.shown()).toMatchObject({ offer: "sharing-off", sharing: false });
    const { press } = pressesOn(here, app);
    const answer = press.connect(drawn(here), true);
    await told;
    await vi.waitFor(() => expect(here.shown()).toHaveProperty("join"));
    expect(here.shown()).toMatchObject({ sharing: true });
    await here.cancel();
    await answer;
  });

  it("#4124: opened without This Mac, a start whose first look is slower than its limit opens on the app's own engine", async () => {
    const at = mac();
    await background(at.home);
    const opened = await start(at);
    await connected(opened.client!);
    expect(await presses(opened.here).press.without(drawn(opened.here))).toEqual({
      kind: "done",
    });
    await opened.quit();
    const next = await start(at, { startMs: 0 });
    expect(next.here.engine).toBeNull();
    await vi.waitFor(() =>
      expect(next.here.shown()).toMatchObject({ offer: "opened-without", app: "beside" }),
    );
    expect(next.dialled).toEqual([]);
  });

  it("#4124: a session the app's own code made is let go of where the engine listens now", async () => {
    const at = mac();
    const { close, port, second, app } = await openedWithout(at, true);
    await app.quit();
    expect(second.here.engine).toBeNull();
    await close();
    const moved = await background(at.home, { port: await freePort(port) });
    const third = await start(at);
    expect(third.here.shown()).toMatchObject({ offer: "opened-without" });
    const listing = await withOwn(at, third, { background: third.here });
    expect(
      await listing.runtime.connect(await linkFor(moved.owner, `127.0.0.1:${moved.port}`)),
    ).toEqual({ kind: "connected" });
    // The kept session's device goes, though its saved address is the port the engine left.
    await vi.waitFor(async () => expect(await moved.devices()).toHaveLength(1));
  });

  it("#4124: opened without This Mac and added since, a start that can't write the list keeps the choice and lists This Mac once", async () => {
    const at = mac();
    const engine = await background(at.home);
    const opened = await start(at);
    await connected(opened.client!);
    expect(await presses(opened.here).press.without(drawn(opened.here))).toEqual({
      kind: "done",
    });
    await opened.quit();
    await ownWithABot(at);
    // Added since with a setup link, by an app that doesn't look for it: the kept session stays.
    const elsewhere = { ...mac(), home: at.home };
    await typed(elsewhere, engine, "localhost");
    const [kept] = await keptAt(at);
    const [added] = await keptAt(elsewhere);
    await sealedComputerStore(at.kept, fakeBox()).save({ ...kept!, others: [added!] });
    expect(await engine.devices()).toHaveLength(2);
    const real = sealedComputerStore(at.kept, fakeBox());
    const failing = await start(at, {
      store: { load: () => real.load(), save: async () => false },
    });
    expect(listedOf(await failing.here.store.load())).toHaveLength(1);
    expect(existsSync(join(at.notes, "without.json"))).toBe(true);
    const next = await start(at);
    expect(next.here.status()).toMatchObject({ joined: true, offer: null });
    expect(await keptAt(at)).toHaveLength(1);
    expect(existsSync(join(at.notes, "without.json"))).toBe(false);
    await vi.waitFor(async () => expect(await engine.devices()).toHaveLength(1));
  });
});
