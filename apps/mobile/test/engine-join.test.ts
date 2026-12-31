// Joining an engine by its link: the real engine in this process, its agent scripted, reached over
// a socket as the phone reaches it. The code is made by the engine's owner and the link written by
// the engine's own `pairLink`, as the computer's Clawtrate shows it; the phone keeps the session it
// is handed and starts on it again after a launch, lets go of it once the engine ends it, revokes a
// session it replaces, and forgets it even when the revoke can't go.
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  createStore,
  initialState,
  type ClawtrateState,
  type WebSocketLike,
} from "@clawtrate/core";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import { ScriptedAgent } from "../../../packages/agents/src/index.ts";
import {
  createEngineClient,
  DEVICE_SESSION_ENDED,
  RETRY_FIRST_MS,
  type EngineClient,
  type EngineSocket,
} from "../../../packages/engine-client/src/index.ts";
import {
  bot,
  connected,
  engine as scriptedEngine,
  peer,
  stamp,
  type Peer,
} from "../../../packages/engine-client/test/engine.ts";
import { startEngine, type Engine } from "../../../packages/engine/src/index.ts";
import { openRecord } from "../../../packages/engine/src/record.ts";
import { SETS } from "../../../packages/engine/test/app-record.ts";
import { pairLink } from "../../../packages/engine/src/serve.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  ENGINE_CODE_MS,
  engineCodes,
  forgetEngine,
  setupCodeSelection,
  type EngineJoin,
  type SetupCodes,
} from "../src/engine-join.ts";
import {
  deviceNameFor,
  isEngineLink,
  parseEngineLink,
  savedEngineUrl,
} from "../src/engine-link.ts";
import {
  createEngineSessions,
  INSTALLED_KEY,
  sessionScope,
  type EngineSession,
} from "../src/host/engine-session.ts";
import { createSecrets, ENGINE_CODE } from "../src/host/secrets.ts";
import {
  createSocketFactory,
  type PinnedSockets,
  type WebSocketConstructor,
} from "../src/host/socket.ts";
import type { IosHost } from "../src/host/index.ts";
import type { Pickers } from "../src/host/pickers.ts";
import { codeProblemWords, SETUP_CODE_WORDS } from "../src/presentation/connect-words.ts";
import type { Runtime } from "../src/runtime.ts";
import { keepMachine, keptMachine, keptWithApp } from "../src/kept-machine.ts";
import { machineLabel } from "../src/machine-name.ts";
import { loadFolded, toggleFolded, UNFOLDED_KEY } from "../src/folded.ts";
import { READS_STORE } from "../src/reads-store.ts";
import { READS_KEY } from "../src/reads.ts";

/** A dotted address from its parts: test spellings, never a real computer's. */
const dotted = (...parts: (string | number)[]) => parts.join(".");

const GARDEN = { host: "Garden Mac", os: "macOS 26.1", arch: "arm64" };

/** What the app did through its host: each socket it opened, and the session it keeps. */
const host = vi.hoisted(() => ({
  opened: [] as string[],
  /** How many of those sockets reach their engine; the rest never open. */
  reaches: Infinity,
  session: null as EngineSession | null,
  forgetFails: false,
  /** What the next Keychain delete waits on, once. */
  forgetHeld: undefined as Promise<void> | undefined,
  /** The phone's settings (UserDefaults). */
  settings: new Map<string, unknown>(),
  /** The Keychain items the runtime keeps of its own: a joined session's drafts. */
  keychain: new Map<string, string>(),
  /** While set, the Keychain refuses those items, as iOS does while the phone is locked. */
  keychainLocked: false,
}));

vi.mock("react-native", () => ({
  Settings: {
    get: (key: string) => host.settings.get(key),
    set: (values: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(values)) host.settings.set(key, value);
    },
  },
}));
vi.mock("../src/host/index.ts", () => {
  const iosHost: Partial<IosHost> = {
    // A joined session's drafts keep their files' copies in a folder: none here.
    pickers: { kept: () => [], keptFolders: () => {} } as Partial<Pickers> as Pickers,
    createWebSocket: (url) => {
      host.opened.push(url);
      if (host.opened.length > host.reaches)
        return fakeSocket(false, "silent") as unknown as WebSocketLike;
      return new WebSocket(url) as unknown as WebSocketLike;
    },
    randomId: randomUUID,
    devEngine: null,
    forgetOpened: async () => {},
    keychain: {
      get: async (key) => {
        if (host.keychainLocked) throw new Error("The phone is locked.");
        return host.keychain.get(key) ?? null;
      },
      set: async (key, value) => {
        if (host.keychainLocked) throw new Error("The phone is locked.");
        host.keychain.set(key, value);
      },
      delete: async (key) => void host.keychain.delete(key),
    },
    engineSessions: {
      read: () => (host.session ? [host.session] : []),
      save: async (session) => {
        host.session = session;
      },
      forget: async () => {
        const held = host.forgetHeld;
        host.forgetHeld = undefined;
        await held;
        if (host.forgetFails) throw new Error("The Keychain refused the delete.");
        host.session = null;
      },
    },
    deviceModel: () => "iPhone18,3",
    simulator: true,
    secrets: {
      redact: (text) => text,
      excerpt: (text) => text,
      learn: () => {},
      held: () => [],
    },
  };
  return { createIosHost: () => iosHost };
});

// Forgetting the computer starts the app on no engine again, as a development build would not.
(globalThis as { __DEV__?: boolean }).__DEV__ = false;

const CODE = "ABCDEFGHIJKLMNOPQRST";

let engine: Engine;
let ownerSecret: string;
let at: string;

const open = (url: string) => new WebSocket(url) as unknown as EngineSocket;

/** Runs `work` as the engine's owner, once let in. */
async function asOwner<T>(work: (owner: EngineClient) => Promise<T>): Promise<T> {
  const owner = createEngineClient({ open, credential: ownerSecret });
  try {
    await owner.connect({ url: `ws://${at}/ws` });
    await whenState(owner.store, (state) => state.connection.status === "connected");
    return await work(owner);
  } finally {
    owner.stop();
  }
}

/** A link as the computer's Clawtrate shows it, for a code its owner just made. */
const newLink = () =>
  asOwner(async (owner) => {
    const { code } = (await owner.call("device.code.create", { host: at })) as { code: string };
    return pairLink(at, code);
  });

async function freshPairing() {
  const { address } = await scriptedEngine([]);
  const owner = await peer(address);
  await connected(owner.client);
  const hostName = new URL(address).host;
  const { code } = (await owner.client.call("device.code.create", { host: hostName })) as {
    code: string;
  };
  return { address, hostName, code };
}

const devices = () =>
  asOwner((owner) => owner.read("devices.list", {})) as Promise<{ id: string; name: string }[]>;

function whenState<T>(
  store: { get(): ClawtrateState; subscribe(listener: () => void): () => void },
  pick: (state: ClawtrateState) => T | undefined | null | false,
): Promise<T> {
  return new Promise((resolve) => {
    const check = () => {
      const found = pick(store.get());
      if (found === undefined || found === null || found === false) return;
      stop();
      resolve(found);
    };
    const stop = store.subscribe(check);
    check();
  });
}

/** Engine codes whose joins are recorded, not moved onto. */
function codes(overrides: Partial<EngineJoin> = {}) {
  const joined: EngineSession[] = [];
  const learned: string[] = [];
  const setup = engineCodes({
    open,
    deviceModel: () => "iPhone18,3",
    loopback: true,
    joined: async (host, device, name) => void joined.push({ host, ...device, name }),
    learn: (code) => void learned.push(code),
    ...overrides,
  });
  return { setup, joined, learned };
}

function review(setup: SetupCodes, link: string) {
  const found = setup.inspect(link);
  if (!("review" in found)) throw new Error(`not a review: ${found.problem}`);
  return found.review;
}

const redeem = (setup: SetupCodes, link: string) => review(setup, link).redeem();

/** A socket that opens or not, and then drops on the hello, or never answers it. */
function fakeSocket(opens: boolean, then: "drop" | "silent" = "drop"): EngineSocket {
  const socket: EngineSocket = {
    readyState: 0,
    send: () => {
      if (then === "drop")
        queueMicrotask(() => socket.onclose?.({ code: 1006, reason: "" } as never));
    },
    close: () => {},
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
  };
  queueMicrotask(() => {
    if (!opens) {
      if (then === "drop") socket.onclose?.({ code: 1006, reason: "" } as never);
      return;
    }
    (socket as { readyState: number }).readyState = 1;
    socket.onopen?.({} as never);
  });
  return socket;
}

beforeAll(async () => {
  ownerSecret = randomBytes(32).toString("base64url");
  engine = await startEngine({
    home: join(tempDir("mobile-engine-join-"), "home"),
    ownerSecret,
    agents: new Map([["codex", new ScriptedAgent({ turns: [] })]]),
    env: {},
    computer: { host: "Garden Mac.local", os: "macOS 27.0", arch: "arm64" },
  });
  at = `127.0.0.1:${engine.port}`;
});

afterAll(async () => {
  await engine?.close();
});

describe("an engine's link", () => {
  const wifiHost = `${dotted(192, 168, 1, 8)}:4410`;
  const pin = randomBytes(32).toString("base64url");
  const wifi = pairLink(wifiHost, CODE, pin);

  it("#4216: the phone keeps the Mac's Wi-Fi key from the engine's setup link", () => {
    expect(review(codes().setup, wifi).engine).toMatchObject({ host: wifiHost, code: CODE, pin });
  });

  it("#4216: the phone refuses a second Wi-Fi key in a setup link", () => {
    expect(parseEngineLink(`${wifi}&pin=${pin}`)).toBeNull();
  });

  it("#4216: the phone refuses a malformed Wi-Fi key instead of dropping it", () => {
    for (const bad of ["", "invalid", `${pin.slice(0, -1)}Z`]) {
      expect(parseEngineLink(pairLink(wifiHost, CODE, bad))).toBeNull();
    }
  });

  it("is read in the form pairLink writes, and in no other", () => {
    expect(parseEngineLink(pairLink("127.0.0.1:4410", CODE))).toEqual({
      host: "127.0.0.1:4410",
      code: CODE,
      url: "ws://127.0.0.1:4410/ws",
      loopback: true,
    });
    // The host as written, in its own case; the code in the engine's.
    expect(parseEngineLink(pairLink("Studio.example.com:443", CODE.toLowerCase()))).toEqual({
      host: "Studio.example.com:443",
      code: CODE,
      url: "wss://Studio.example.com:443/ws",
      loopback: false,
    });
    expect(parseEngineLink(pairLink("[::1]:4410", CODE))?.url).toBe("ws://[::1]:4410/ws");
    // The engine leaves out 443, as for a Tailscale address: dialled on wss's own port.
    expect(parseEngineLink(pairLink("box.tailnet.example", CODE))).toEqual({
      host: "box.tailnet.example",
      code: CODE,
      url: "wss://box.tailnet.example/ws",
      loopback: false,
    });
    for (const bad of [
      "clawtrate://pair?host=127.0.0.1:4410#code=" + CODE, // the code in the hash
      `${pairLink("127.0.0.1:4410", CODE)}#x`,
      pairLink("127.0.0.1:4410", ""),
      pairLink("127.0.0.1:4410", "ABC"),
      pairLink("127.0.0.1", CODE), // loopback without its port
      pairLink("box.tailnet.example:0", CODE),
      pairLink("127.0.0.1:99999", CODE),
      pairLink("evil.example/ws?x=:443", CODE),
      pairLink("me@studio.example.com:443", CODE),
      `${pairLink("a.example.com:443", CODE)}&host=b.example.com%3A443`,
      `${pairLink("a.example.com:443", CODE)}&code=${CODE}`,
      `clawtrate://pair?code=${CODE}`,
      "clawtrate://pair/x?" + pairLink("a.example.com:443", CODE).split("?")[1],
      "clawtrate://me@pair?" + pairLink("a.example.com:443", CODE).split("?")[1],
    ])
      expect(parseEngineLink(bad), bad).toBeNull();
    expect(isEngineLink("  CLAWTRATE://pair?host=x")).toBe(true);
    expect(isEngineLink("eyJ1cmwiOiJ3c3M6Ly9nYXRld2F5In0")).toBe(false);
  });

  it("takes only 127.0.0.1, localhost and [::1] as this device, and dials any other spelling encrypted, as written", () => {
    for (const host of ["127.0.0.1:4410", "localhost:4410", "[::1]:4410"]) {
      const link = parseEngineLink(pairLink(host, CODE))!;
      expect(link, host).toMatchObject({ host, loopback: true, url: `ws://${host}/ws` });
    }
    for (const host of [
      `${dotted(127, 0, 0, 2)}:4410`,
      `${dotted(10, 0, 0, 5)}:4410`,
      "0.0.0.0:4410",
      "garden-mac.home.example.net",
      "garden-mac.home.example.net:8443",
      // Only the exact spellings are this device: another case is another computer's, dialled
      // encrypted and shown as written.
      "LOCALHOST:4410",
      "LocalHost:4410",
      "Garden-Mac.home.example.net",
      "[2001:db8:1::1]:4410",
      "[2001:db8::1:0:0:1]:4410",
    ]) {
      const link = parseEngineLink(pairLink(host, CODE))!;
      // What the review draws and what is dialled are the one parsed host.
      expect(link, host).toMatchObject({ host, loopback: false, url: `wss://${host}/ws` });
    }
  });

  it("refuses a host a URL parser would read as another address", () => {
    for (const host of [
      "0x7f.1:8080",
      "0x7f000001:8080",
      "2130706433:8080",
      "127.1:8080",
      `${dotted("010", 0, 0, 1)}:8080`,
      `${dotted(127, 0, 0, "01")}:8080`,
      `${dotted(256, 0, 0, 1)}:8080`,
      `${dotted(1, 2, 3, 4, 5)}:8080`,
      "garden.0x10:8080",
      "garden.42:8080",
      "[0:0:0:0:0:0:0:1]:8080",
      "[::0001]:8080",
      "[2001:db8:0:0:1:0:0:1]:8080",
      "[::ffff:127.0.0.1]:8080",
      "[1::2::3]:8080",
      "0X7f.1:8080",
      "garden.0X10:8080",
      "[::FFFF:7f00:1]:8080",
      // The Kelvin sign, which lower-cases to a plain k.
      "\u212Aevil.example:443",
    ])
      expect(parseEngineLink(pairLink(host, CODE)), host).toBeNull();
  });

  it("dials a saved engine only at a host a link could give now, and this device only in the Simulator", () => {
    for (const host of ["127.0.0.1:4410", "localhost:4410", "[::1]:4410"]) {
      expect(savedEngineUrl(host, true), host).toBe(`ws://${host}/ws`);
      expect(savedEngineUrl(host, false), host).toBeNull();
    }
    for (const host of ["garden-mac.home.example.net", "LOCALHOST:4410"])
      for (const simulator of [true, false])
        expect(savedEngineUrl(host, simulator), host).toBe(`wss://${host}/ws`);
    for (const host of ["0x7f.1:4410", "2130706433:4410", "127.0.0.1", "evil.example/ws?x=:443"])
      expect(savedEngineUrl(host, true), host).toBeNull();
  });

  it("takes a link to this device only in the Simulator, and refuses it on a device", () => {
    for (const host of ["127.0.0.1:4410", "localhost:4410", "[::1]:4410"]) {
      expect(codes({ loopback: true }).setup.inspect(pairLink(host, CODE)), host).toMatchObject({
        review: { url: `ws://${host}/ws`, engine: { host, loopback: true } },
      });
      expect(codes({ loopback: false }).setup.inspect(pairLink(host, CODE)), host).toEqual({
        problem: "unsafe-address",
      });
    }
    // Another computer's address is taken on a device.
    expect(
      codes({ loopback: false }).setup.inspect(pairLink(`${dotted(127, 0, 0, 2)}:4410`, CODE)),
    ).toMatchObject({ review: { url: `wss://${dotted(127, 0, 0, 2)}:4410/ws` } });
  });

  it("refuses a code that isn't an engine's link", () => {
    expect(codes().setup.inspect("eyJ1cmwiOiJ3c3M6Ly9nYXRld2F5In0")).toEqual({
      problem: "invalid",
    });
    expect(codes().setup.inspect(pairLink("x.example.com:0", CODE))).toEqual({
      problem: "invalid",
    });
    // On a device, loopback is the phone itself.
    expect(codes({ loopback: false }).setup.inspect(pairLink("127.0.0.1:1", CODE))).toEqual({
      problem: "unsafe-address",
    });
  });

  it("#4364: a link for a newer Clawtrate is told apart by its start alone, and nothing in it is read", () => {
    const { setup, learned } = codes();
    for (const link of [
      "clawtrate://enroll?",
      ` CLAWTRATE://enroll?host=studio.example.com&code=${CODE}\n`,
    ])
      expect(setup.inspect(link), link).toEqual({ problem: "newer" });
    expect(learned).toEqual([]);
    for (const link of ["clawtrate://enroll", "clawtrate://enrolled?a=b"])
      expect(setup.inspect(link), link).toEqual({ problem: "invalid" });
  });

  it("scrubs the code it read wherever it could show", () => {
    const { setup, learned } = codes();
    setup.inspect(pairLink("127.0.0.1:4410", CODE));
    expect(learned).toEqual([CODE]);
    const secrets = createSecrets();
    secrets.learn(ENGINE_CODE, CODE);
    expect(secrets.redact(`refused ${CODE}`)).toBe("refused •••");
  });

  it("#2074: scrubs the code it read in whatever case it shows", () => {
    const secrets = createSecrets();
    const { setup } = codes({ learn: (code) => secrets.learn(ENGINE_CODE, code) });
    const typed = "abcdEFGHijklMNOPqrst";
    setup.inspect(pairLink("127.0.0.1:4410", typed));
    for (const shown of [typed, CODE, CODE.toLowerCase()]) {
      expect(secrets.redact(`refused ${shown}, then ${shown}.`)).toBe("refused •••, then •••.");
      expect(secrets.excerpt(`… sent ${shown} …`)).toBe("… sent ••• …");
      // Shortened around an ellipsis, and cut by an excerpt's edges.
      expect(secrets.redact(`sent ${shown.slice(0, 6)}…${shown.slice(-4)}.`)).toBe("sent •••.");
      expect(secrets.excerpt(`${shown.slice(8)} or ${shown.slice(0, 8)}`)).toBe("••• or •••");
    }
  });

  it("gives the engine its model's name, and iPhone for a model it doesn't know", () => {
    expect(deviceNameFor("iPhone18,1")).toBe("iPhone 17 Pro");
    expect(deviceNameFor("iPhone17,3")).toBe("iPhone 16");
    expect(deviceNameFor("iPhone99,9")).toBe("iPhone");
    expect(deviceNameFor("x86_64")).toBe("iPhone");
    expect(deviceNameFor("toString")).toBe("iPhone");
    expect(deviceNameFor(null)).toBe("iPhone");
  });
});

describe("joining an engine by its link", () => {
  it("#4216: the phone checks the same pin for the code, its first session and a relaunch", async () => {
    vi.resetModules();
    const ios = (await import("../src/host/index.ts")).createIosHost();
    const { address, code } = await freshPairing();
    const wifi = `${dotted(192, 168, 1, 8)}:4410`;
    const pin = randomBytes(32).toString("base64url");
    // Substitute only the native transport. The phone still pairs with a scripted local engine.
    const dial = vi
      .spyOn(ios, "createWebSocket")
      .mockImplementation(() => new WebSocket(address) as unknown as WebSocketLike);
    const previous = ios.engineSessions;
    let item: string | null = null;
    ios.engineSessions = createEngineSessions(
      {
        getItem: () => item,
        setItemAsync: async (_, value) => {
          item = value;
        },
        deleteItemAsync: async () => {
          item = null;
        },
      },
      7,
      ios.secrets.learn,
      settings(),
    );
    let app = await import("../src/runtime.ts");
    try {
      const phone = app.startRuntime();
      expect(await redeem(phone.setupCodes!, pairLink(wifi, code, pin))).toBe("paired");
      const first = app.shownRuntime.get();
      await whenState(first.client.store, (state) => state.connection.status === "connected");
      expect(ios.engineSessions.read()).toMatchObject([{ host: wifi, pin }]);
      first.client.stop();
      vi.resetModules();
      app = await import("../src/runtime.ts");
      const next = app.startRuntime();
      await whenState(next.client.store, (state) => state.connection.status === "connected");
      expect(dial.mock.calls).toEqual(Array(3).fill([`wss://${wifi}/ws`, pin]));
      await next.engineSession!.forget();
      expect(item).toBeNull();
    } finally {
      app.shownRuntime.get().client.stop();
      dial.mockRestore();
      ios.engineSessions = previous;
      host.settings.clear();
      host.opened = [];
      vi.resetModules();
    }
  });

  it("#8238: a paired iPhone can rename itself and remove its namesake, never itself", async () => {
    const { setup, joined } = codes();
    expect(await redeem(setup, await newLink())).toBe("paired");
    expect(await redeem(setup, await newLink())).toBe("paired");
    const [phone, other] = joined;
    host.session = phone!;
    const runtime = (await import("../src/runtime.ts")).startRuntime();
    try {
      await whenState(runtime.client.store, (state) => state.connection.status === "connected");
      const paired = runtime.pairedDevices!;
      const here = () => true;
      const read = await paired.list(here);
      if (read.kind !== "listed") throw new Error("No paired devices");
      expect(read.self).toBe(phone!.id);
      expect(read.devices.map((each) => each.name)).toEqual([phone!.name, phone!.name]);
      expect(await paired.remove(read.stamp, phone!.id, here)).toMatchObject({ kind: "failed" });
      expect(await paired.rename(read.stamp, phone!.id, "Phone", here)).toEqual({ kind: "done" });
      expect(await paired.remove(read.stamp, other!.id, here)).toEqual({ kind: "done" });
      expect(await devices()).toEqual([expect.objectContaining({ id: phone!.id, name: "Phone" })]);
    } finally {
      runtime.client.stop();
      host.session = null;
      host.opened = [];
      vi.resetModules();
      await asOwner(async (owner) => {
        for (const { id } of await devices()) await owner.call("device.revoke", { deviceId: id });
      });
    }
  });

  it("keeps its session, is let in by it after a launch, and lets go of it once the engine ends it", async () => {
    const link = await newLink();
    const { setup, joined } = codes();
    expect(await redeem(setup, link)).toBe("paired");
    expect(joined).toEqual([
      { host: at, id: expect.any(String), token: expect.any(String), name: "iPhone 17" },
    ]);
    host.session = joined[0]!;

    const { startRuntime, shownRuntime } = await import("../src/runtime.ts");
    const runtime: Runtime = startRuntime();
    try {
      expect(runtime.engine).toBe(true);
      expect(runtime.engineSession).toMatchObject({ computer: "127.0.0.1", host: at });
      expect(runtime.engineSession?.name).toBe("iPhone 17");
      await whenState(runtime.client.store, (state) => state.connection.status === "connected");
      expect(host.opened).toEqual([`ws://${at}/ws`]);
      // The engine names its computer; until it does, the phone goes by the host.
      expect(runtime.client.state.connection.gatewayName).toBe("Garden Mac.local");
      expect(runtime.client.state.connection.computer).toBe("Garden Mac");
      expect(await devices()).toEqual([
        expect.objectContaining({ id: joined[0]!.id, name: "iPhone 17" }),
      ]);

      // The owner removes it: the phone says so once, dials no more, and keeps nothing of it.
      await asOwner((owner) => owner.call("device.revoke", { deviceId: joined[0]!.id }));
      const ended = await whenState(runtime.client.store, (state) => state.connection.error);
      expect(ended.code).toBe(DEVICE_SESSION_ENDED);
      await vi.waitFor(() => expect(host.session).toBeNull());
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      expect(host.opened).toHaveLength(1);
      expect(runtime.client.state.connection.status).toBe("error");

      // The next launch starts on no engine: no hello goes with the old token.
      vi.resetModules();
      const relaunched = (await import("../src/runtime.ts")).startRuntime();
      expect(relaunched.engine).toBeUndefined();
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(host.opened).toHaveLength(1);
      relaunched.client.stop();

      // Forget, with the engine out of reach, leaves the ended screen for the welcome screen.
      await runtime.engineSession!.forget();
      const after = shownRuntime.get();
      expect(after).not.toBe(runtime);
      expect(after.engine).toBeUndefined();
      after.client.stop();
    } finally {
      runtime.client.stop();
      host.opened = [];
      vi.resetModules();
    }
  });

  it("keeps a joined session's unsent drafts in the Keychain under that session's own item, and Forget lets go of them; the app before any engine keeps none", async () => {
    const { setup, joined } = codes();
    expect(await redeem(setup, await newLink())).toBe("paired");
    host.session = joined[0]!;
    const item = `engine.drafts.${joined[0]!.id}`;
    const { startRuntime, shownRuntime } = await import("../src/runtime.ts");
    const runtime = startRuntime();
    try {
      await whenState(runtime.client.store, (state) => state.connection.status === "connected");
      await runtime.drafts.ready;
      const at = runtime.drafts.place(runtime.client.state.connection, "a-task").key;
      runtime.drafts.set(at, "Water the roses");
      await vi.waitFor(() => expect(host.keychain.get(item)).toContain("Water the roses"));
      expect([...host.keychain.keys()]).toEqual([item]);
      await runtime.engineSession!.forget();
      await vi.waitFor(() => expect(host.keychain.has(item)).toBe(false));
      // Back on the welcome screens, with no engine: nothing is kept.
      const after = shownRuntime.get();
      expect(after.engine).toBeUndefined();
      await after.drafts.ready;
      after.drafts.set(after.drafts.place(after.client.state.connection, "b-task").key, "Prune");
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect([...host.keychain.keys()]).toEqual([]);
      after.client.stop();
    } finally {
      runtime.client.stop();
      host.session = null;
      host.opened = [];
      host.keychain.clear();
      vi.resetModules();
    }
  });

  it("#1384: Forget lets go of the computer's file thumbnails", async () => {
    const { setup, joined } = codes();
    expect(await redeem(setup, await newLink())).toBe("paired");
    host.session = joined[0]!;
    const { startRuntime, shownRuntime } = await import("../src/runtime.ts");
    const { documentThumbnails } = await import("../src/presentation/document-previews.ts");
    const runtime = startRuntime();
    try {
      await whenState(runtime.client.store, (state) => state.connection.status === "connected");
      documentThumbnails.put("report", "data:image/png;base64,AA==");
      await runtime.engineSession!.forget();
      expect(documentThumbnails.get("report")).toBeNull();
      shownRuntime.get().client.stop();
    } finally {
      runtime.client.stop();
      host.session = null;
      host.opened = [];
      vi.resetModules();
    }
  });

  it("keeps a session whose Forget the Keychain refused, still clearing it when the engine ends it (#2074)", async () => {
    const { setup, joined } = codes();
    expect(await redeem(setup, await newLink())).toBe("paired");
    host.session = joined[0]!;
    const { startRuntime, shownRuntime } = await import("../src/runtime.ts");
    const runtime = startRuntime();
    try {
      await whenState(runtime.client.store, (state) => state.connection.status === "connected");
      const engineId = runtime.client.state.connection.gatewayId!;
      toggleFolded(READS_STORE, {}, engineId, "juniper", UNFOLDED_KEY);
      host.forgetFails = true;
      await expect(runtime.engineSession!.forget()).rejects.toThrow("The Keychain refused");
      host.forgetFails = false;
      // A bot unfolded on Home stays unfolded with it.
      expect(loadFolded(READS_STORE, UNFOLDED_KEY)[engineId]).toEqual(["juniper"]);
      // Nothing was let go: the same session, still kept, still let in, and not revoked.
      expect(shownRuntime.get()).toBe(runtime);
      expect(host.session).toEqual(joined[0]);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(runtime.client.state.connection.status).toBe("connected");
      expect((await devices()).map((device) => device.id)).toEqual([joined[0]!.id]);
      // The owner removes it later: the phone still lets go of what it keeps.
      await asOwner((owner) => owner.call("device.revoke", { deviceId: joined[0]!.id }));
      await whenState(runtime.client.store, (state) => state.connection.error);
      await vi.waitFor(() => expect(host.session).toBeNull());
      expect(loadFolded(READS_STORE, UNFOLDED_KEY)[engineId]).toBeUndefined();
    } finally {
      host.forgetFails = false;
      runtime.client.stop();
      host.session = null;
      host.opened = [];
      vi.resetModules();
    }
  });

  it.each([
    ["deletes it on the second try and leaves for the welcome screen", false],
    ["keeps it, as its failure says, when the Keychain refuses again", true],
  ])(
    "Forget, refused once while the engine ended the session, %s (#2242)",
    async (_, refusesAgain) => {
      const { setup, joined } = codes();
      expect(await redeem(setup, await newLink())).toBe("paired");
      host.session = joined[0]!;
      const { startRuntime, shownRuntime } = await import("../src/runtime.ts");
      const runtime = startRuntime();
      let refuse!: (error: Error) => void;
      host.forgetHeld = new Promise((_, reject) => (refuse = reject));
      host.forgetFails = refusesAgain;
      try {
        await whenState(runtime.client.store, (state) => state.connection.status === "connected");
        const forgetting = runtime.engineSession!.forget();
        await asOwner((owner) => owner.call("device.revoke", { deviceId: joined[0]!.id }));
        await whenState(
          runtime.client.store,
          (state) => state.connection.error?.code === DEVICE_SESSION_ENDED,
        );
        expect(host.session).toEqual(joined[0]);
        refuse(new Error("The Keychain refused the delete."));
        if (refusesAgain) {
          await expect(forgetting).rejects.toThrow("The Keychain refused");
          expect(host.session).toEqual(joined[0]);
          expect(shownRuntime.get()).toBe(runtime);
        } else {
          await forgetting;
          expect(host.session).toBeNull();
          expect(shownRuntime.get().engine).toBeUndefined();
          shownRuntime.get().client.stop();
        }
      } finally {
        host.forgetHeld = undefined;
        host.forgetFails = false;
        runtime.client.stop();
        host.session = null;
        host.opened = [];
        vi.resetModules();
      }
    },
  );

  it("revokes a session Forget let go of even when showing the next screen throws (#2242)", async () => {
    const { setup, joined } = codes();
    expect(await redeem(setup, await newLink())).toBe("paired");
    host.session = joined[0]!;
    const { startRuntime, shownRuntime } = await import("../src/runtime.ts");
    const runtime = startRuntime();
    const unsubscribe = shownRuntime.subscribe(() => {
      throw new Error("A screen failed to draw.");
    });
    try {
      await whenState(runtime.client.store, (state) => state.connection.status === "connected");
      await expect(runtime.engineSession!.forget()).rejects.toThrow("A screen failed to draw.");
      expect(host.session).toBeNull();
      await vi.waitFor(async () => expect(await devices()).toEqual([]));
    } finally {
      unsubscribe();
      shownRuntime.get().client.stop();
      runtime.client.stop();
      host.opened = [];
      vi.resetModules();
    }
  });

  it("dials a session saved for this device's own address on no device but the Simulator", async () => {
    vi.resetModules();
    const ios = (await import("../src/host/index.ts")).createIosHost() as { simulator: boolean };
    host.session = { host: at, id: randomUUID(), token: "saved", name: "iPhone 17" };
    ios.simulator = false;
    const { startRuntime } = await import("../src/runtime.ts");
    const runtime = startRuntime();
    try {
      expect(runtime.engine).toBeUndefined();
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(host.opened).toEqual([]);
    } finally {
      runtime.client.stop();
      ios.simulator = true;
      host.session = null;
      host.opened = [];
      vi.resetModules();
    }
  });

  it("#4571: keeps the full name, shows its short form on relaunch and forgets it with the session", async () => {
    const first = codes();
    expect(await redeem(first.setup, await newLink())).toBe("paired");
    host.session = first.joined[0]!;
    const launch = async () => (await import("../src/runtime.ts")).startRuntime();
    const connected = (runtime: Runtime) =>
      whenState(runtime.client.store, (state) => state.connection.status === "connected");
    const runtime = await launch();
    try {
      expect(runtime.engineSession).toMatchObject({ computer: "127.0.0.1", named: false });
      await connected(runtime);
      await vi.waitFor(() =>
        expect(keptMachine(READS_STORE, host.session!.id)).toBe("Garden Mac.local"),
      );
      // The Keychain keeps the session as it was: no name goes into it.
      expect(Object.keys(host.session!).sort()).toEqual(["host", "id", "name", "token"]);
      runtime.client.stop();

      vi.resetModules();
      const relaunched = await launch();
      expect(relaunched.engineSession).toMatchObject({ computer: "Garden Mac", named: true });
      // #4280: before its engine answers, which of that computer's two it is, as it said last.
      expect(relaunched.client.state.connection.status).not.toBe("connected");
      expect(relaunched.engineSession).toMatchObject({ withApp: true });
      relaunched.client.stop();

      // #4280: kept by an app from before: the name stays, and the engine's welcome adds the rest.
      const { id: kept } = host.session!;
      host.settings.clear();
      READS_STORE.set(
        `clawtrate.engine.machine.${kept}`,
        JSON.stringify({ id: kept, name: "Garden Mac.local" }),
      );
      vi.resetModules();
      const updated = await launch();
      expect(updated.engineSession).toMatchObject({
        computer: "Garden Mac",
        named: true,
        withApp: false,
      });
      await connected(updated);
      await vi.waitFor(() => expect(keptWithApp(READS_STORE, kept)).toBe(true));
      expect(keptMachine(READS_STORE, kept)).toBe("Garden Mac.local");
      expect(updated.engineSession).toMatchObject({ withApp: true });
      updated.client.stop();

      // Saved before names were kept: it loads, goes by its host, and connects.
      host.settings.clear();
      vi.resetModules();
      const old = await launch();
      expect(old.engineSession).toMatchObject({ computer: "127.0.0.1", withApp: false });
      await connected(old);
      await vi.waitFor(() =>
        expect(keptMachine(READS_STORE, host.session!.id)).toBe("Garden Mac.local"),
      );
      const id = host.session!.id;
      // A bot unfolded on Home goes with the engine too; another computer's stay.
      const engineId = old.client.state.connection.gatewayId!;
      const unfolded = toggleFolded(READS_STORE, {}, engineId, "juniper", UNFOLDED_KEY);
      toggleFolded(READS_STORE, unfolded, "another-engine", "quill", UNFOLDED_KEY);
      await old.engineSession!.forget();
      expect(keptMachine(READS_STORE, id)).toBeNull();
      expect(loadFolded(READS_STORE, UNFOLDED_KEY)).toEqual({ "another-engine": ["quill"] });
      (await import("../src/runtime.ts")).shownRuntime.get().client.stop();
    } finally {
      runtime.client.stop();
      host.opened = [];
      host.settings.clear();
      vi.resetModules();
    }
  });

  it("#4280: an engine that closes right after it let the phone in is known by its name at once, after a relaunch and when paired again", async () => {
    vi.resetModules();
    host.session = null;
    host.opened = [];
    host.settings.clear();
    const app = () => import("../src/runtime.ts");
    const known = async () => {
      const runtime = (await app()).shownRuntime.get();
      expect(runtime.client.state.connection.status).not.toBe("connected");
      expect(runtime.engineSession).toMatchObject({
        computer: "Garden Mac",
        named: true,
        withApp: true,
      });
      return runtime;
    };
    try {
      // Only the connection that takes the code is answered, never the session's own after it.
      host.reaches = 1;
      const phone = (await app()).startRuntime();
      expect(await redeem(phone.setupCodes!, await newLink())).toBe("paired");
      expect(host.opened).toHaveLength(2);
      (await known()).client.stop();

      vi.resetModules();
      (await app()).startRuntime();
      const again = await known();

      // A new code for the same engine takes this session's place, under what is kept of it.
      keepMachine(READS_STORE, sessionScope(host.session!), "Shed Mac.local");
      host.reaches = host.opened.length + 1;
      expect(await redeem(again.setupCodes!, await newLink())).toBe("paired");
      expect((await app()).shownRuntime.get()).not.toBe(again);
      await known();
    } finally {
      (await app()).shownRuntime.get().client.stop();
      for (const { id } of await devices())
        await asOwner((owner) => owner.call("device.revoke", { deviceId: id }));
      host.reaches = Infinity;
      host.session = null;
      host.opened = [];
      host.settings.clear();
      host.keychain.clear();
      vi.resetModules();
    }
  });

  it("#4280: an engine that no longer says its computer is called the same before and after a relaunch, also when a new code replaces its session", async () => {
    const nameless = await startEngine({
      home: join(tempDir("mobile-engine-nameless-"), "home"),
      ownerSecret,
      agents: new Map(),
      env: {},
    });
    const address = `127.0.0.1:${nameless.port}`;
    const owner = createEngineClient({ open, credential: ownerSecret });
    // Beside the computer's other engine, which runs in the background.
    const other = {
      client: { state: { connection: {} } },
      engineSession: { computer: "Garden Mac", named: true, withApp: false },
      redact: (text: string) => text,
    } as unknown as Runtime;
    const launch = async () => {
      vi.resetModules();
      const runtime = (await import("../src/runtime.ts")).startRuntime();
      runtime.machines!.set([runtime, other]);
      return runtime;
    };
    const numberedOffline = (each: Runtime) => {
      expect(each.client.state.connection.status).not.toBe("connected");
      expect(machineLabel(each)).toBe("Garden Mac 1");
    };
    let runtime: Runtime | undefined;
    try {
      await owner.connect({ url: `ws://${address}/ws` });
      await whenState(owner.store, (state) => state.connection.status === "connected");
      const link = async () => {
        const made = await owner.call("device.code.create", { host: address });
        return pairLink(address, (made as { code: string }).code);
      };
      const { setup, joined } = codes();
      expect(await redeem(setup, await link())).toBe("paired");
      const session = joined[0]!;
      host.session = session;
      keepMachine(READS_STORE, session.id, "Garden Mac.local", true);

      runtime = await launch();
      expect(machineLabel(runtime)).toBe("Garden Mac, while Clawtrate is open");
      await whenState(runtime.client.store, (state) => state.connection.status === "connected");
      await vi.waitFor(() => expect(machineLabel(runtime!)).toBe("Garden Mac 1"));
      runtime.client.stop();

      host.reaches = host.opened.length;
      runtime = await launch();
      numberedOffline(runtime);
      expect(keptMachine(READS_STORE, session.id)).toBe("Garden Mac.local");
      runtime.client.stop();

      // Out of reach but for the connection that takes a new code, which replaces the session.
      const held = { ...session, engineId: owner.state.connection.gatewayId! };
      const scope = sessionScope(held);
      host.session = held;
      keepMachine(READS_STORE, scope, "Garden Mac.local", true);
      host.reaches = host.opened.length;
      const replaced = await launch();
      runtime = replaced;
      expect(machineLabel(replaced)).toBe("Garden Mac, while Clawtrate is open");
      host.reaches = host.opened.length + 1;
      expect(await redeem(replaced.setupCodes!, await link())).toBe("paired");
      runtime = (await import("../src/runtime.ts")).shownRuntime.get();
      expect(runtime).not.toBe(replaced);
      expect(host.session.id).not.toBe(held.id);
      expect(sessionScope(host.session)).toBe(scope);
      numberedOffline(runtime);
      runtime.client.stop();
      host.reaches = host.opened.length;
      runtime = await launch();
      numberedOffline(runtime);
      expect(keptMachine(READS_STORE, scope)).toBe("Garden Mac.local");
    } finally {
      runtime?.client.stop();
      owner.stop();
      await nameless.close();
      host.reaches = Infinity;
      host.session = null;
      host.opened = [];
      host.settings.clear();
      host.keychain.clear();
      vi.resetModules();
    }
  });

  it.each([
    ["Forget", true],
    ["the engine ending it", false],
  ])("lets go of a session whose saved reads can't be read, on %s", async (_, forgets) => {
    const { setup, joined } = codes();
    expect(await redeem(setup, await newLink())).toBe("paired");
    host.session = joined[0]!;
    const { startRuntime, shownRuntime } = await import("../src/runtime.ts");
    const runtime = startRuntime();
    try {
      await whenState(runtime.client.store, (state) => state.connection.status === "connected");
      READS_STORE.set(READS_KEY, "{not json");
      if (forgets) {
        await runtime.engineSession!.forget();
        expect(shownRuntime.get().engine).toBeUndefined();
        shownRuntime.get().client.stop();
      } else {
        await asOwner((owner) => owner.call("device.revoke", { deviceId: joined[0]!.id }));
        await whenState(runtime.client.store, (state) => state.connection.error);
      }
      await vi.waitFor(() => expect(host.session).toBeNull());
      // The damaged value is left as it was, not written over.
      expect(READS_STORE.get(READS_KEY)).toBe("{not json");
    } finally {
      runtime.client.stop();
      host.session = null;
      host.opened = [];
      host.settings.clear();
      vi.resetModules();
    }
  });

  it("#5919: drafts the Keychain refused while the phone was locked are read and saved once the app comes to the front", async () => {
    const pair = codes();
    expect(await redeem(pair.setup, await newLink())).toBe("paired");
    host.session = pair.joined[0]!;
    const item = `engine.drafts.${pair.joined[0]!.id}`;
    const launch = async () => (await import("../src/runtime.ts")).startRuntime();
    let runtime = await launch();
    try {
      await whenState(runtime.client.store, (state) => state.connection.status === "connected");
      await runtime.drafts.ready;
      const { key } = runtime.drafts.place(runtime.client.state.connection, "walk");
      runtime.drafts.set(key, "Coast weekend");
      await vi.waitFor(() => expect(host.keychain.get(item)).toContain("Coast weekend"));
      runtime.client.stop();
      vi.resetModules();
      host.keychainLocked = true;
      runtime = await launch();
      await runtime.drafts.ready;
      expect(runtime.drafts.get(key)).toBe("");
      host.keychainLocked = false;
      runtime.away!(false);
      await vi.waitFor(() => expect(runtime.drafts.get(key)).toBe("Coast weekend"));
      host.keychainLocked = true;
      runtime.drafts.set(key, "Coast weekend, with the dog");
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(host.keychain.get(item)).not.toContain("with the dog");
      host.keychainLocked = false;
      runtime.away!(false);
      await vi.waitFor(() => expect(host.keychain.get(item)).toContain("with the dog"));
      await whenState(runtime.client.store, (state) => state.connection.status === "connected");
      await runtime.engineSession!.forget();
      (await import("../src/runtime.ts")).shownRuntime.get().client.stop();
    } finally {
      runtime.client.stop();
      host.session = null;
      host.keychain.clear();
      host.keychainLocked = false;
      host.opened = [];
      host.settings.clear();
      vi.resetModules();
    }
  });

  it("F-704: a paired phone restores an answer on launch and removes it on Forget", async () => {
    const pair = codes();
    expect(await redeem(pair.setup, await newLink())).toBe("paired");
    host.session = pair.joined[0]!;
    const launch = async () => (await import("../src/runtime.ts")).startRuntime();
    let runtime = await launch();
    try {
      await whenState(runtime.client.store, (state) => state.connection.status === "connected");
      await runtime.drafts.ready;
      const { key } = runtime.drafts.place(runtime.client.state.connection, "walk");
      runtime.drafts.set(key, "Coast weekend", null, [], "trip-name");
      runtime.client.stop();
      vi.resetModules();
      runtime = await launch();
      await runtime.drafts.ready;
      expect(runtime.drafts.get(key)).toBe("Coast weekend");
      expect(runtime.drafts.questionId(key)).toBe("trip-name");
      await whenState(runtime.client.store, (state) => state.connection.status === "connected");
      await runtime.engineSession!.forget();
      await vi.waitFor(() => expect(host.keychain.size).toBe(0));
      (await import("../src/runtime.ts")).shownRuntime.get().client.stop();
    } finally {
      runtime.client.stop();
      host.session = null;
      host.keychain.clear();
      host.opened = [];
      host.settings.clear();
      vi.resetModules();
    }
  });

  it("#3721: a paired address answering with a different engine ID cannot open its chats", async () => {
    const { setup, joined } = codes();
    expect(await redeem(setup, await newLink())).toBe("paired");
    host.session = { ...joined[0]!, engineId: "another-engine" };
    vi.resetModules();
    const phone = (await import("../src/runtime.ts")).startRuntime();
    try {
      const error = await whenState(phone.client.store, (state) => state.connection.error);
      expect(error.code).toBe("WRONG_ENGINE");
      expect(phone.client.state.bots).toEqual([]);
      expect(phone.client.state.connection.gatewayId).toBeNull();
      await phone.engineSession!.forget();
      // The phone must never send a revoke to the wrong engine.
      expect((await devices()).map((device) => device.id)).toContain(joined[0]!.id);
    } finally {
      phone.client.stop();
      await asOwner((owner) => owner.call("device.revoke", { deviceId: joined[0]!.id }));
      host.session = null;
      host.opened = [];
      vi.resetModules();
    }
  });

  it("#8325: an unpaired launch preserves deliveries until the last computer is forgotten", async () => {
    vi.resetModules();
    const ios = (await import("../src/host/index.ts")).createIosHost();
    const forget = vi.spyOn(ios, "forgetOpened");
    const { startRuntime, shownRuntime } = await import("../src/runtime.ts");
    host.session = null;
    const phone = startRuntime();
    try {
      expect(await redeem(phone.setupCodes!, await newLink())).toBe("paired");
      expect(forget).not.toHaveBeenCalled();
      await shownRuntime.get().engineSession!.forget();
      expect(forget).toHaveBeenCalledOnce();
    } finally {
      forget.mockRestore();
      shownRuntime.get().client.stop();
      host.session = null;
      host.opened = [];
      vi.resetModules();
    }
  });

  it("#3721: two machines keep separate chats, approvals and drafts across disconnect, relaunch and revocation", async () => {
    vi.resetModules();
    const ios = (await import("../src/host/index.ts")).createIosHost();
    const before = ios.engineSessions;
    let kept: string | null = null;
    ios.engineSessions = createEngineSessions(
      {
        getItem: () => kept,
        setItemAsync: async (_, value) => {
          kept = value;
        },
        deleteItemAsync: async () => {
          kept = null;
        },
      },
      7,
      ios.secrets.learn,
      settings(),
    );
    const pair = async (phone: Runtime) => {
      const { address } = await scriptedEngine(
        [
          [
            {
              type: "ask",
              id: "water",
              kind: "approval",
              prompt: "Water it?",
              options: [
                { id: "approved", label: "Allow" },
                { id: "denied", label: "Deny" },
              ],
            },
          ],
        ],
        { computer: GARDEN },
      );
      const owner = await peer(address);
      const botId = await bot(owner);
      const host = new URL(address).host;
      const { code } = (await owner.client.call("device.code.create", { host })) as {
        code: string;
      };
      expect(await redeem(phone.setupCodes!, pairLink(host, code))).toBe("paired");
      const next = (await import("../src/runtime.ts")).shownRuntime.get();
      await whenState(next.client.store, (state) => state.bots.find((each) => each.id === botId));
      const task = await next.send({
        type: "createTask",
        botId,
        text: "Check the beds",
        label: null,
      });
      const card = await whenState(
        next.client.store,
        (state) => state.transcripts[task.key]?.approvals[0],
      );
      return { owner, botId, phone: next, key: task.key, card };
    };
    let app = await import("../src/runtime.ts");
    try {
      const first = await pair(app.startRuntime());
      const second = await pair(first.phone);
      expect(first.botId).toBe(second.botId);
      expect(second.phone.machines!.get()).toEqual([first.phone, second.phone]);
      const saved = ios.engineSessions.read();
      expect(saved).toHaveLength(2);
      for (const [index, { phone }] of [first, second].entries()) {
        await phone.drafts.ready;
        phone.drafts.set(
          phone.drafts.place(phone.client.state.connection, "same-task").key,
          `draft ${index}`,
        );
      }
      await vi.waitFor(() => expect(host.keychain.size).toBe(2));
      first.phone.away!(true);
      await whenState(
        first.phone.client.store,
        (state) => state.connection.status === "disconnected",
      );
      await second.phone.send({
        type: "resolveApproval",
        key: second.key,
        approvalId: second.card.id,
        decision: "deny",
        expiresInDays: null,
      });
      await whenState(
        second.phone.client.store,
        (state) => state.transcripts[second.key]?.runs[0]?.state === "completed",
      );
      first.phone.away!(false);
      await whenState(
        first.phone.client.store,
        (state) => state.connection.status === "connected" && !state.transcripts[first.key]?.behind,
      );
      expect(first.phone.client.state.transcripts[first.key]?.approvals[0]?.status).toBe("pending");
      for (const phone of second.phone.machines!.get()) phone.client.stop();
      vi.resetModules();
      app = await import("../src/runtime.ts");
      const phones = app.startRuntime().machines!.get();
      expect(phones).toHaveLength(2);
      for (const [index, phone] of phones.entries()) {
        await whenState(phone.client.store, (state) => state.connection.status === "connected");
        await phone.drafts.ready;
        const key = phone.drafts.place(phone.client.state.connection, "same-task").key;
        expect(phone.drafts.get(key)).toBe(`draft ${index}`);
      }
      expect(keptMachine(READS_STORE, sessionScope(saved[0]!))).toBe("Garden Mac");
      await first.owner.client.call("device.revoke", { deviceId: saved[0]!.id });
      await vi.waitFor(() => expect(ios.engineSessions.read()).toEqual([saved[1]]));
      await vi.waitFor(() => expect(keptMachine(READS_STORE, sessionScope(saved[0]!))).toBeNull());
      expect(app.shownRuntime.get()).toBe(phones[1]);
      expect(phones[1]!.client.state.connection.status).toBe("connected");
      await phones[1]!.engineSession!.forget();
      expect(ios.engineSessions.read()).toEqual([]);
    } finally {
      for (const phone of app.shownRuntime.get().machines?.get() ?? []) phone.client.stop();
      ios.engineSessions = before;
      host.keychain.clear();
      host.settings.clear();
      host.opened = [];
      vi.resetModules();
    }
  });

  it("#8528: a computer that ends its session with this iPhone is told of, one forgotten here isn't", async () => {
    vi.resetModules();
    const ios = (await import("../src/host/index.ts")).createIosHost();
    const before = ios.engineSessions;
    let kept: string | null = null;
    ios.engineSessions = createEngineSessions(
      {
        getItem: () => kept,
        setItemAsync: async (_, value) => {
          kept = value;
        },
        deleteItemAsync: async () => {
          kept = null;
        },
      },
      7,
      ios.secrets.learn,
      settings(),
    );
    const { lostMachine, shownRuntime, startRuntime } = await import("../src/runtime.ts");
    const told: (Runtime | null)[] = [];
    lostMachine.subscribe(() => told.push(lostMachine.get()));
    try {
      let phone = startRuntime();
      const owners: Peer[] = [];
      for (let made = 0; made < 3; made += 1) {
        const { address } = await scriptedEngine([], { computer: GARDEN });
        const owner = await peer(address);
        await connected(owner.client);
        expect(await redeem(phone.setupCodes!, await linkFor(owner, address))).toBe("paired");
        phone = shownRuntime.get();
        await whenState(phone.client.store, (state) => state.connection.status === "connected");
        owners.push(owner);
      }
      const [first, second, third] = phone.machines!.get();
      await first!.engineSession!.forget();
      expect(phone.machines!.get()).toEqual([second, third]);
      expect(told).toEqual([]);

      const deviceId = ios.engineSessions.read()[1]!.id;
      await owners[2]!.client.call("device.revoke", { deviceId });
      await vi.waitFor(() => expect(phone.machines!.get()).toEqual([second]));
      expect(shownRuntime.get()).toBe(second);
      expect(told).toEqual([third]);
    } finally {
      for (const each of shownRuntime.get().machines?.get() ?? []) each.client.stop();
      ios.engineSessions = before;
      host.keychain.clear();
      host.settings.clear();
      host.opened = [];
      vi.resetModules();
    }
  });

  it.each([
    ["another", 0],
    ["the active", 1],
  ])(
    "#2074: keeps listing %s machine whose ended session the Keychain kept, until Forget deletes it",
    async (_, at) => {
      vi.resetModules();
      const ios = (await import("../src/host/index.ts")).createIosHost();
      const before = ios.engineSessions;
      let kept: string | null = null;
      let refused = 0;
      let refuses = false;
      const write = async (value: string | null) => {
        if (refuses) {
          refused += 1;
          throw new Error("The Keychain refused the write.");
        }
        kept = value;
      };
      ios.engineSessions = createEngineSessions(
        {
          getItem: () => kept,
          setItemAsync: (_, value) => write(value),
          deleteItemAsync: () => write(null),
        },
        7,
        ios.secrets.learn,
        settings(),
      );
      let app = await import("../src/runtime.ts");
      let phone = app.startRuntime();
      try {
        const owners: Peer[] = [];
        for (let made = 0; made < 2; made += 1) {
          const { address } = await scriptedEngine([], { computer: GARDEN });
          const owner = await peer(address);
          await connected(owner.client);
          const host = new URL(address).host;
          const { code } = (await owner.client.call("device.code.create", { host })) as {
            code: string;
          };
          expect(await redeem(phone.setupCodes!, pairLink(host, code))).toBe("paired");
          phone = app.shownRuntime.get();
          await whenState(phone.client.store, (state) => state.connection.status === "connected");
          owners.push(owner);
        }
        const listed = phone.machines!.get();
        const gone = listed[at]!;
        const other = listed[1 - at]!;
        expect(phone).toBe(listed[1]);
        let drawn: string | undefined;
        phone.machines!.subscribe(() => (drawn = gone.client.state.connection.error?.code));
        const saved = ios.engineSessions.read();
        expect(saved).toHaveLength(2);

        refuses = true;
        await owners[at]!.client.call("device.revoke", { deviceId: saved[at]!.id });
        await whenState(
          gone.client.store,
          (state) => state.connection.error?.code === DEVICE_SESSION_ENDED,
        );
        await vi.waitFor(() => expect(refused).toBe(1));
        // The list says so again, so its rows are drawn with the session ended.
        await vi.waitFor(() => expect(drawn).toBe(DEVICE_SESSION_ENDED));
        await expect(gone.engineSession!.forget()).rejects.toThrow(
          "The Keychain refused the write.",
        );
        expect(refused).toBeGreaterThan(1);
        // Still listed, so Forget can be tried again, beside the one that still answers.
        expect(phone.machines!.get()).toEqual(listed);
        expect(ios.engineSessions.read()).toEqual(saved);
        expect(other.client.state.connection.status).toBe("connected");

        // A relaunch still calls it by its name, not its address.
        for (const each of listed) each.client.stop();
        refused = 0;
        vi.resetModules();
        app = await import("../src/runtime.ts");
        phone = app.startRuntime();
        const again = phone.machines!.get()[at]!;
        const left = phone.machines!.get()[1 - at]!;
        await whenState(
          again.client.store,
          (state) => state.connection.error?.code === DEVICE_SESSION_ENDED,
        );
        expect(again.engineSession).toMatchObject({ computer: "Garden Mac", named: true });

        await vi.waitFor(() => expect(refused).toBe(1));
        refuses = false;
        await again.engineSession!.forget();
        expect(ios.engineSessions.read()).toEqual([saved[1 - at]]);
        expect(keptMachine(READS_STORE, sessionScope(saved[at]!))).toBeNull();
        expect(phone.machines!.get()).toEqual([left]);
        expect(app.shownRuntime.get()).toBe(left);
      } finally {
        for (const each of app.shownRuntime.get().machines?.get() ?? []) each.client.stop();
        phone.client.stop();
        ios.engineSessions = before;
        host.keychain.clear();
        host.settings.clear();
        host.opened = [];
        vi.resetModules();
      }
    },
  );

  it("#7851: a failed join leaves a device on the computer only if the phone saved it", async () => {
    vi.resetModules();
    const ios = (await import("../src/host/index.ts")).createIosHost();
    const save = vi.spyOn(ios.engineSessions, "save").mockRejectedValueOnce(new Error("locked"));
    const { startRuntime, shownRuntime } = await import("../src/runtime.ts");
    host.session = null;
    const phone = startRuntime();
    try {
      const ids = async () => (await devices()).map(({ id }) => id);
      const before = await ids();
      expect(await redeem(phone.setupCodes!, await newLink())).toBe("failed");
      expect(save).toHaveBeenCalledOnce();
      expect(await ids()).toEqual(before);

      save.mockImplementationOnce(async ({ id }) => {
        await asOwner((owner) => owner.call("device.revoke", { deviceId: id }));
        throw new Error("locked");
      });
      expect(await redeem(phone.setupCodes!, await newLink())).toBe("failed");
      expect(await ids()).toEqual(before);

      const unsubscribe = shownRuntime.subscribe(() => {
        throw new Error("A screen failed to draw.");
      });
      expect(await redeem(phone.setupCodes!, await newLink())).toBe("failed");
      unsubscribe();
      expect(await ids()).toContain(ios.engineSessions.read()[0]!.id);
      await shownRuntime.get().engineSession!.forget();
    } finally {
      save.mockRestore();
      shownRuntime.get().client.stop();
      host.session = null;
      host.opened = [];
      vi.resetModules();
    }
  });

  it("#7851: revocation during two refused replacement saves leaves no draft after pairing again and forgetting", async () => {
    vi.resetModules();
    const ios = (await import("../src/host/index.ts")).createIosHost();
    const { startRuntime, shownRuntime } = await import("../src/runtime.ts");
    host.session = null;
    const phone = startRuntime();
    const save = vi.spyOn(ios.engineSessions, "save");
    try {
      expect(await redeem(phone.setupCodes!, await newLink())).toBe("paired");
      const old = shownRuntime.get();
      const previous = ios.engineSessions.read()[0]!;
      await whenState(old.client.store, (state) => state.connection.status === "connected");
      await old.drafts.ready;
      old.drafts.set(old.drafts.place(old.client.state.connection, "walk").key, "Coast weekend");
      const item = "engine.drafts." + sessionScope(previous);
      await vi.waitFor(() => expect(host.keychain.get(item)).toContain("Coast weekend"));
      save
        .mockClear()
        .mockImplementationOnce(async () => {
          await asOwner((owner) => owner.call("device.revoke", { deviceId: previous.id }));
          await whenState(
            old.client.store,
            (state) => state.connection.error?.code === DEVICE_SESSION_ENDED,
          );
          throw new Error("locked");
        })
        .mockRejectedValueOnce(new Error("still locked"));
      expect(await redeem(old.setupCodes!, await newLink())).toBe("failed");
      expect(save).toHaveBeenCalledTimes(2);
      expect(await redeem(old.setupCodes!, await newLink())).toBe("paired");
      const next = shownRuntime.get();
      await whenState(next.client.store, (state) => state.connection.status === "connected");
      await next.drafts.ready;
      expect(sessionScope(ios.engineSessions.read()[0]!)).toBe(sessionScope(previous));
      await next.engineSession!.forget();
      await vi.waitFor(() => expect(host.keychain.has(item)).toBe(false));
    } finally {
      save.mockRestore();
      shownRuntime.get().client.stop();
      host.session = null;
      host.keychain.clear();
      host.settings.clear();
      host.opened = [];
      vi.resetModules();
    }
  });

  async function linkFor(owner: Peer, address: string) {
    const host = new URL(address).host;
    const { code } = (await owner.client.call("device.code.create", { host })) as { code: string };
    return pairLink(host, code);
  }

  it.each(["a restart", "a new code", "an upgrade"])(
    "#7032: a waiting page edit saves once after %s, with review for the older format",
    async (after) => {
      const { address } = await scriptedEngine([
        [
          {
            type: "tool",
            id: "page",
            tool: "render_page",
            input: { html: "<p>Fruit</p>", title: "Fruit" },
          },
          { type: "say", pieces: ["Here."] },
        ],
      ]);
      const owner = await peer(address);
      const botId = await bot(owner);
      const { key } = await owner.apply({ type: "createTask", botId, text: "Fruit", label: null });
      await owner.apply({ type: "openSession", key });
      const file = await whenState(owner.client.store, ({ transcripts }) =>
        transcripts[key]?.items.flatMap((item) => item.files ?? []).at(0),
      );
      const { appId } = await owner.apply({
        type: "savePageAsApp",
        key,
        artifactId: file.artifactId!,
        values: [["name", "Pear"]],
        stamp: stamp(owner.client),
      });
      vi.resetModules();
      let app = await import("../src/runtime.ts");
      const sent = vi.spyOn(WebSocket.prototype, "send");
      const writes = () =>
        sent.mock.calls.filter(
          ([data]) => typeof data === "string" && data.includes('"kind":"app.values.set"'),
        );
      try {
        expect(await redeem(app.startRuntime().setupCodes!, await linkFor(owner, address))).toBe(
          "paired",
        );
        const old = app.shownRuntime.get();
        await whenState(old.client.store, (state) => state.apps?.length);
        const { session } = await old.openApps.hold(appId).opened;
        await vi.waitFor(() => expect(session.state.status).toBe("ready"));
        old.away!(true);
        await whenState(old.client.store, (state) => state.connection.status === "disconnected");
        const item = "engine.apps." + sessionScope(host.session!);
        const values = [["name", "Plum"]];
        session.open(() => {}).receive({ kept: values });
        expect(await old.openApps.waitingEntries()).toBe(1);
        await vi.waitFor(() => expect(host.keychain.get(item)).toContain("Plum"));
        if (after === "a new code") {
          expect(await redeem(old.setupCodes!, await linkFor(owner, address))).toBe("paired");
        } else {
          old.client.stop();
          if (after === "an upgrade") {
            const writes = JSON.stringify([{ id: "one", change: { values } }]);
            host.keychain.set(item, JSON.stringify({ [appId]: { writes } }));
          }
          vi.resetModules();
          app = await import("../src/runtime.ts");
          app.startRuntime();
        }
        const next = app.shownRuntime.get();
        await whenState(next.client.store, (state) => state.apps?.length);
        if (after === "an upgrade") {
          expect(await next.openApps.waitingEntries()).toBe(1);
          const { session } = await next.openApps.hold(appId).opened;
          await vi.waitFor(() => expect(session.state.review?.canRetry).toBe(true));
          expect(writes()).toHaveLength(0);
          expect(session.state.review?.page).toEqual({ before: [["name", "Pear"]], values });
          session.retry(session.state);
        }
        await vi.waitFor(async () => expect(await next.openApps.waitingEntries()).toBe(0));
        expect(writes()).toHaveLength(1);
        expect(
          (await owner.apply({ type: "readApp", appId, stamp: stamp(owner.client) })).values,
        ).toEqual(values);
      } finally {
        sent.mockRestore();
        app.shownRuntime.get().client.stop();
        host.session = null;
        host.keychain.clear();
        host.settings.clear();
        host.opened = [];
        vi.resetModules();
      }
    },
  );

  it("#7851: a fresh code for the same computer keeps waiting entries, fields, drafts and their files", async () => {
    const first = await scriptedEngine([]);
    const maker = await peer(first.address);
    const botId = await bot(maker);
    const { key } = await maker.apply({ type: "createTask", botId, text: "Lifts", label: null });
    maker.client.stop();
    await first.close();
    const record = openRecord(join(first.home, "record.sqlite"));
    const { receipt } = record.commit({
      id: "make-lifts",
      kind: "app.make",
      at: Date.now(),
      payload: {
        botId,
        taskId: key,
        name: "Lifts",
        icon: "dumbbell",
        tint: "green",
        collections: [SETS],
        kind: "html",
        source: "<p>Lifts</p>",
      },
    });
    record.close();
    expect(receipt.error).toBeNull();
    const appId = receipt.made[0]!;
    const { address } = await scriptedEngine([], { home: first.home });
    const owner = await peer(address);
    await connected(owner.client);
    vi.resetModules();
    const ios = (await import("../src/host/index.ts")).createIosHost();
    const sessions = ios.engineSessions;
    let stored: string | null = null;
    const save = vi.fn(async (_key: string, value: string) => {
      stored = value;
    });
    ios.engineSessions = createEngineSessions(
      {
        getItem: () => stored,
        setItemAsync: save,
        deleteItemAsync: async () => {
          stored = null;
        },
      },
      7,
      ios.secrets.learn,
      settings(),
    );
    const pickers = ios.pickers;
    const files = new Set<string>();
    ios.pickers = {
      ...pickers,
      keep: (uri, folder) => {
        const copy = folder + "/" + uri;
        files.add(copy);
        return copy;
      },
      kept: (folder, names) =>
        names.map((name) => (files.has(folder + "/" + name) ? folder + "/" + name : null)),
      remove: (uri) => void files.delete(uri),
    };
    const { startRuntime, shownRuntime } = await import("../src/runtime.ts");
    const phone = startRuntime();
    try {
      expect(await redeem(phone.setupCodes!, await linkFor(owner, address))).toBe("paired");
      const old = shownRuntime.get();
      await whenState(old.client.store, (state) => state.apps?.length);
      const { session, keep } = await old.openApps.hold(appId).opened;
      await vi.waitFor(() => expect(session.state.status).toBe("ready"));
      await old.drafts.ready;
      const draft = old.drafts.place(old.client.state.connection, key).key;
      old.drafts.set(draft, "This week");
      old.attached.add(draft, [
        { uri: "plan", name: "plan.txt", mimeType: "text/plain", bytes: 4 },
      ]);
      old.away!(true);
      await whenState(old.client.store, (state) => state.connection.status === "disconnected");
      keep([["lift", "Ben"]]);
      session
        .open(() => {})
        .receive({
          appWrite: {
            n: 1,
            ops: [{ op: "add", collection: "sets", values: { exercise: "Squat" } }],
          },
        });
      expect(session.state.unsaved).toBe(1);
      const previous = ios.engineSessions.read()[0]!;
      const saved = sessionScope(previous);
      await vi.waitFor(() => expect(host.keychain.get("engine.apps." + saved)).toContain("Squat"));
      host.keychainLocked = true;
      old.drafts.set(draft, "This month");
      keep([["lift", "Benc"]]);
      expect(await redeem(old.setupCodes!, await linkFor(owner, address))).toBe("failed");
      expect(shownRuntime.get()).toBe(old);
      expect.soft(await owner.client.read("devices.list", {})).toMatchObject([{ id: previous.id }]);
      host.keychainLocked = false;
      save.mockRejectedValueOnce(new Error("locked"));
      expect(await redeem(old.setupCodes!, await linkFor(owner, address))).toBe("failed");
      expect(shownRuntime.get()).toBe(old);
      expect(ios.engineSessions.read()).toEqual([previous]);
      expect.soft(await owner.client.read("devices.list", {})).toMatchObject([{ id: previous.id }]);
      expect(files.size).toBe(1);
      expect(session.state.unsaved).toBe(1);
      save.mockImplementationOnce(async (_key, value) => {
        host.keychainLocked = true;
        keep([["lift", "Bench"]]);
        await new Promise((resolve) => setImmediate(resolve));
        host.keychainLocked = false;
        stored = value;
      });
      expect(await redeem(old.setupCodes!, await linkFor(owner, address))).toBe("paired");
      const next = shownRuntime.get();
      await next.drafts.ready;
      await whenState(next.client.store, (state) => state.apps?.length);
      const page = await next.openApps.hold(appId).opened;
      await vi.waitFor(() =>
        expect(page.session.state).toMatchObject({ status: "ready", pending: 0 }),
      );
      const { records } = await owner.apply({
        type: "readAppRecords",
        appId,
        stamp: stamp(owner.client),
      });
      expect.soft(records).toMatchObject([{ values: { exercise: "Squat" } }]);
      expect.soft(page.values()).toEqual([["lift", "Bench"]]);
      expect.soft(next.drafts.get(draft)).toBe("This month");
      expect
        .soft(next.attached.get(draft))
        .toMatchObject([{ name: "plan.txt", uri: expect.stringContaining("/plan") }]);
      expect.soft(files.size).toBe(1);
      expect.soft(sessionScope(ios.engineSessions.read()[0]!)).toBe(saved);
      expect.soft(session.state.status).toBe("closed");
      old.drafts.set(draft, "Late change");
      keep([["lift", "Late change"]]);
      await new Promise((resolve) => setImmediate(resolve));
      expect.soft(host.keychain.get("engine.drafts." + saved)).not.toContain("Late change");
      expect.soft(host.keychain.get("engine.apps." + saved)).not.toContain("Late change");
      await expect(
        next.engineSession!.forget({ ...previous, engineId: "another" }),
      ).rejects.toThrow();
      await next.engineSession!.forget();
      await vi.waitFor(() => expect(host.keychain.size).toBe(0));
      expect(files.size).toBe(0);
    } finally {
      for (const each of shownRuntime.get().machines?.get() ?? []) each.client.stop();
      shownRuntime.get().client.stop();
      ios.pickers = pickers;
      ios.engineSessions = sessions;
      host.keychainLocked = false;
      host.keychain.clear();
      host.settings.clear();
      host.opened = [];
      vi.resetModules();
    }
  });

  it("revokes the session a second link replaces, and keeps the new one", async () => {
    const first = codes();
    expect(await redeem(first.setup, await newLink())).toBe("paired");
    host.session = first.joined[0]!;
    const { startRuntime, shownRuntime } = await import("../src/runtime.ts");
    const ios = (await import("../src/host/index.ts")).createIosHost();
    const forget = vi.fn(async () => {
      expect(shownRuntime.get()).toBe(runtime);
    });
    ios.widgets = { storedEngines: () => [], forget } as unknown as NonNullable<IosHost["widgets"]>;
    onTestFinished(() => {
      delete ios.widgets;
    });
    const runtime = startRuntime();
    try {
      await whenState(runtime.client.store, (state) => state.connection.status === "connected");
      expect(await review(runtime.setupCodes!, await newLink()).redeem()).toBe("paired");
      expect(forget).toHaveBeenCalledWith(host.session!.engineId);
      const next = shownRuntime.get();
      expect(next).not.toBe(runtime);
      expect(host.session?.id).not.toBe(first.joined[0]!.id);
      await vi.waitFor(async () =>
        expect((await devices()).map((device) => device.id)).toEqual([host.session!.id]),
      );
      next.client.stop();
    } finally {
      runtime.client.stop();
      host.opened = [];
      vi.resetModules();
    }
  });

  it("keeps the machine in use while another machine's code doesn't connect: nothing is forgotten on the way", async () => {
    const first = codes();
    const used = await newLink();
    expect(await redeem(first.setup, used)).toBe("paired");
    host.session = first.joined[0]!;
    const { startRuntime, shownRuntime } = await import("../src/runtime.ts");
    const runtime = startRuntime();
    try {
      await whenState(runtime.client.store, (state) => state.connection.status === "connected");
      expect(await review(runtime.setupCodes!, used).redeem()).toBe("code-refused");
      expect(shownRuntime.get()).toBe(runtime);
      expect(host.session?.id).toBe(first.joined[0]!.id);
      expect(runtime.client.state.connection.status).toBe("connected");
      expect((await devices()).map((device) => device.id)).toContain(first.joined[0]!.id);
    } finally {
      runtime.client.stop();
      host.opened = [];
      vi.resetModules();
    }
  });

  it("says a used code couldn't be used, and a code held past its life has expired", async () => {
    const link = await newLink();
    expect(await redeem(codes().setup, link)).toBe("paired");
    const again = await redeem(codes().setup, link);
    expect(again).toBe("code-refused");
    expect(codeProblemWords(again as "code-refused", at)).toBe(
      "This code couldn't be used. It may have expired or been used already. Make a new one in Clawtrate on your computer.",
    );

    const selection = setupCodeSelection();
    selection.choose(review(codes().setup, await newLink()));
    expect(selection.take(Date.now() + ENGINE_CODE_MS + 1)).toEqual({ problem: "expired" });
    expect(codeProblemWords("expired", at)).toBe(
      "This code has expired. Make a new one in Clawtrate on your computer.",
    );
  });

  it("F-046: the iPhone is never a machine bots work on: a work code doesn't pair it, and a device code pairs it as a device, not a machine", async () => {
    const work = await asOwner(async (owner) => {
      const { code } = (await owner.call("machine.code.create", { host: at })) as { code: string };
      return pairLink(at, code);
    });
    const refused = codes();
    expect(await redeem(refused.setup, work)).toBe("code-refused");
    expect(refused.joined).toEqual([]);
    const paired = codes();
    expect(await redeem(paired.setup, await newLink())).toBe("paired");
    const listed = (kind: "devices.list" | "machines.list") =>
      asOwner((owner) => owner.read(kind, {})) as Promise<{ id: string }[]>;
    expect((await listed("devices.list")).map(({ id }) => id)).toContain(paired.joined[0]!.id);
    expect(await listed("machines.list")).toEqual([]);
  });

  it("says a code went and the connection dropped, or the engine wasn't reached, without dialling again", async () => {
    const link = pairLink(at, CODE);
    let dials = 0;
    const dropped = codes({ open: () => (dials++, fakeSocket(true)) });
    expect(await redeem(dropped.setup, link)).toBe("join-dropped");
    expect(codeProblemWords("join-dropped", at)).toBe(
      "The connection dropped while joining, and a code works only once. Make a new one in Clawtrate on your computer.",
    );
    const unreached = codes({ open: () => (dials++, fakeSocket(false)) });
    expect(await redeem(unreached.setup, link)).toBe("unreachable");
    expect(codeProblemWords("unreachable", at)).toBe(`Could not reach ${at} from your iPhone.`);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(dials).toBe(2);
    // Without a host, the words name none.
    expect(codeProblemWords("unreachable")).toBe(SETUP_CODE_WORDS.problems.unreachable);
    expect(dropped.joined).toEqual([]);
  });

  it("waits only so long for the hello to go and the welcome to come", async () => {
    const link = pairLink(at, CODE);
    const silent = codes({ open: () => fakeSocket(true, "silent"), waitMs: 100 });
    expect(await redeem(silent.setup, link)).toBe("join-dropped");
    const hung = codes({ open: () => fakeSocket(false, "silent"), waitMs: 100 });
    expect(await redeem(hung.setup, link)).toBe("unreachable");
  });

  it("stays to say the code is used up when Back cuts a join short after the hello", async () => {
    const link = pairLink(at, CODE);
    const went = codes({ open: () => fakeSocket(true, "silent") });
    const joining = redeem(went.setup, link);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await went.setup.cancel()).toBe(true);
    expect(await joining).toBe("join-dropped");

    const before = codes({ open: () => fakeSocket(false, "silent") });
    const dialling = redeem(before.setup, link);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await before.setup.cancel()).toBe(false);
    expect(await dialling).toBeUndefined();
  });
});

/** The app's settings, which iOS deletes with the app; `installed` once this install has launched. */
function settings(installed = true) {
  const kept = new Map<string, string>(installed ? [[INSTALLED_KEY, "1"]] : []);
  return {
    kept,
    get: (key: string) => kept.get(key) ?? null,
    set: (key: string, value: string) => void kept.set(key, value),
  };
}

describe("the session in the Keychain", () => {
  it("#4216: an ordinary saved pairing without a pin still connects after updating", async () => {
    vi.resetModules();
    const { address, hostName, code } = await freshPairing();
    const { setup, joined } = codes();
    expect(await redeem(setup, pairLink(hostName, code))).toBe("paired");
    const raw = JSON.stringify(joined[0]);
    const ios = (await import("../src/host/index.ts")).createIosHost();
    const before = ios.engineSessions;
    const keychain = { getItem: () => raw, setItemAsync: vi.fn(), deleteItemAsync: vi.fn() };
    ios.engineSessions = createEngineSessions(keychain, 7, ios.secrets.learn, settings());
    const phone = (await import("../src/runtime.ts")).startRuntime();
    try {
      await whenState(phone.client.store, (state) => state.connection.status === "connected");
      expect(ios.engineSessions.read()).toEqual(joined);
      expect(host.opened).toEqual([address]);
      expect(keychain.setItemAsync).not.toHaveBeenCalled();
      expect(keychain.deleteItemAsync).not.toHaveBeenCalled();
    } finally {
      phone.client.stop();
      ios.engineSessions = before;
      host.settings.clear();
      host.opened = [];
      vi.resetModules();
    }
  });

  it("#4216: a saved Wi-Fi session with a missing or damaged pin goes back to setup without dialling", async () => {
    vi.resetModules();
    const ios = (await import("../src/host/index.ts")).createIosHost();
    const before = ios.engineSessions;
    let item = "";
    ios.engineSessions = createEngineSessions(
      {
        getItem: () => item,
        setItemAsync: async (_, value) => {
          item = value;
        },
        deleteItemAsync: async () => {
          item = "";
        },
      },
      7,
      ios.secrets.learn,
      settings(),
    );
    const pin = randomBytes(32).toString("base64url");
    const saved = {
      id: "paired",
      name: "iPhone",
      host: "garden.local:4410",
      token: randomUUID(),
      pin,
    };
    try {
      await ios.engineSessions.save(saved);
      const [record] = JSON.parse(item);
      expect(record).not.toHaveProperty("token");
      for (const bad of ["", "broken", undefined]) {
        item = JSON.stringify([{ ...record, wifi: { token: saved.token, pin: bad } }]);
        expect(ios.engineSessions.read()).toEqual([]);
      }
      const runtime = (await import("../src/runtime.ts")).startRuntime();
      expect(runtime.engine).toBeUndefined();
      expect(runtime.setupCodes).toBeDefined();
      expect(host.opened).toEqual([]);
      runtime.client.stop();
    } finally {
      ios.engineSessions = before;
      host.opened = [];
      vi.resetModules();
    }
  });

  it("#3748: a reinstall forgets the session the Keychain kept, and a relaunch keeps it", async () => {
    const session = {
      host: at,
      id: "device-1",
      token: randomBytes(32).toString("base64url"),
      name: "iPhone 17",
    };
    let raw: string | null = JSON.stringify([session]);
    const keychain = {
      getItem: () => raw,
      setItemAsync: async (_: string, value: string) => {
        raw = value;
      },
      deleteItemAsync: vi.fn(async () => {
        raw = null;
      }),
    };
    const reinstalled = settings(false);
    const fresh = createEngineSessions(keychain, 7, createSecrets().learn, reinstalled);
    expect(fresh.read()).toEqual([]);
    await vi.waitFor(() => expect(raw).toBeNull());
    expect(reinstalled.kept.get(INSTALLED_KEY)).toBe("1");

    const joined = { ...session, token: randomBytes(32).toString("base64url") };
    await fresh.save(joined);
    keychain.deleteItemAsync.mockClear();
    const relaunched = createEngineSessions(keychain, 7, createSecrets().learn, reinstalled);
    expect(relaunched.read()).toEqual([joined]);
    expect(keychain.deleteItemAsync).not.toHaveBeenCalled();
  });

  it("#3748: an update from a version without the marker keeps its session", async () => {
    const session = {
      host: at,
      id: "device-1",
      token: randomBytes(32).toString("base64url"),
      name: "iPhone 17",
      engineId: "garden",
    };
    let raw: string | null = JSON.stringify([session]);
    const deleteItemAsync = vi.fn(async () => {
      raw = null;
    });
    const updated = settings(false);
    keepMachine(updated, sessionScope(session), "Garden Mac");
    const sessions = createEngineSessions(
      { getItem: () => raw, setItemAsync: async () => {}, deleteItemAsync },
      7,
      createSecrets().learn,
      updated,
    );
    expect(sessions.read()).toEqual([session]);
    expect(deleteItemAsync).not.toHaveBeenCalled();
    expect(updated.kept.get(INSTALLED_KEY)).toBe("1");
  });

  it("#3748: a join on a fresh install whose old session couldn't be deleted replaces it", async () => {
    const old = { host: at, id: "device-1", token: "old-token-old-token", name: "iPhone 17" };
    let raw: string | null = JSON.stringify([old]);
    const reinstalled = settings(false);
    const sessions = createEngineSessions(
      {
        getItem: () => raw,
        setItemAsync: async (_, value) => {
          raw = value;
        },
        deleteItemAsync: async () => {
          throw new Error("locked");
        },
      },
      7,
      createSecrets().learn,
      reinstalled,
    );
    const joined = { ...old, id: "device-2", token: randomBytes(32).toString("base64url") };
    await sessions.save(joined);
    expect(sessions.read()).toEqual([joined]);
    expect(reinstalled.kept.get(INSTALLED_KEY)).toBe("1");
  });

  it("#3721: a legacy pairing survives an addition, replacement and stale revocation with matching device IDs", async () => {
    const first = {
      host: at,
      id: "device-1",
      name: "iPhone",
      token: randomBytes(32).toString("base64url"),
    };
    const second = { ...first, engineId: "second", token: randomBytes(32).toString("base64url") };
    const renewed = { ...second, token: randomBytes(32).toString("base64url") };
    let raw: string | null = JSON.stringify(first);
    const secrets = createSecrets();
    const sessions = createEngineSessions(
      {
        getItem: () => raw,
        setItemAsync: async (_, value) => {
          raw = value;
        },
        deleteItemAsync: async () => {
          raw = null;
        },
      },
      7,
      secrets.learn,
      settings(),
    );
    await sessions.save(second);
    expect(sessions.read()).toEqual([first, second]);
    await Promise.all([sessions.save(renewed, second), sessions.forget(second)]);
    expect(sessions.read()).toEqual([first, renewed]);
    expect(secrets.redact(`${first.token} ${second.token} ${renewed.token}`)).toBe("••• ••• •••");
    await sessions.forget(renewed);
    expect(sessions.read()).toEqual([first]);
  });

  it("is one item of this device's, read at launch, scrubbed wherever it would show", async () => {
    const items = new Map<string, string>();
    const keychain = {
      getItem: (key: string) => items.get(key) ?? null,
      setItemAsync: async (key: string, value: string) => void items.set(key, value),
      deleteItemAsync: async (key: string) => void items.delete(key),
    };
    const secrets = createSecrets();
    const sessions = createEngineSessions(keychain, 7, secrets.learn, settings());
    expect(sessions.read()).toEqual([]);
    const session = {
      host: at,
      id: "device-1",
      token: randomBytes(32).toString("base64url"),
      name: "iPhone 17",
    };
    await sessions.save(session);
    expect([...items.keys()]).toHaveLength(1);
    expect(sessions.read()).toEqual([session]);
    expect(secrets.redact(`refused ${session.token}`)).toBe("refused •••");
    items.set([...items.keys()][0]!, "{not json");
    expect(sessions.read()).toEqual([]);
    await sessions.forget(session);
    expect(items.size).toBe(0);
  });
});

describe("letting go of a session", () => {
  /** An engine client as Forget sees it, at `status`. */
  function client(status: ClawtrateState["connection"]["status"], call = vi.fn(async () => null)) {
    const store = createStore<ClawtrateState>({
      ...initialState,
      connection: { ...initialState.connection, status },
    });
    const engine = {
      store,
      get state() {
        return store.get();
      },
      call,
      retry: vi.fn(),
      stop: vi.fn(),
    };
    // The client's gate: the limit it is given, and the one it had before.
    let left: number | null = null;
    const dials = vi.fn((next: number | null) => {
      const before = left;
      left = next;
      return before;
    });
    return { engine, dials, call, left: () => left };
  }
  const connect = (store: ReturnType<typeof client>["engine"]["store"]) =>
    store.update((state) => ({
      ...state,
      connection: { ...state.connection, status: "connected" },
    }));

  it("drops what it keeps first, even when the revoke fails, and dials no more", async () => {
    const { engine, dials } = client(
      "connected",
      vi.fn(async () => {
        throw new Error("No such device.");
      }),
    );
    const order: string[] = [];
    dials.mockImplementation((left) => {
      order.push(`dials ${left}`);
      return null;
    });
    const untold = vi.fn();
    await forgetEngine(engine, "device-1", async () => void order.push("drop"), dials, untold);
    expect(order).toEqual(["dials 0", "drop"]);
    await vi.waitFor(() => expect(untold).toHaveBeenCalledOnce());
    expect(engine.stop).toHaveBeenCalledTimes(1);
  });

  it("asks the engine to revoke its own id when it is connected", async () => {
    const { engine, dials, call } = client("connected");
    const untold = vi.fn();
    await forgetEngine(engine, "device-1", async () => {}, dials, untold);
    await vi.waitFor(() => expect(engine.stop).toHaveBeenCalledTimes(1));
    expect(call).toHaveBeenCalledWith("device.revoke", { deviceId: "device-1" });
    expect(untold).not.toHaveBeenCalled();
  });

  it("dials once more to revoke while reconnecting, and gives up after its wait", async () => {
    const reached = client("reconnecting");
    const heard = vi.fn();
    await forgetEngine(reached.engine, "device-1", async () => {}, reached.dials, heard, 1_000);
    expect(reached.dials).toHaveBeenCalledWith(1);
    expect(reached.engine.retry).toHaveBeenCalledTimes(1);
    connect(reached.engine.store);
    await vi.waitFor(() => expect(reached.engine.stop).toHaveBeenCalledTimes(1));
    expect(reached.call).toHaveBeenCalledWith("device.revoke", { deviceId: "device-1" });
    expect(heard).not.toHaveBeenCalled();

    const lost = client("connecting");
    const untold = vi.fn(() => expect(lost.engine.stop).toHaveBeenCalledTimes(1));
    await forgetEngine(lost.engine, "device-1", async () => {}, lost.dials, untold, 50);
    expect(lost.dials).toHaveBeenCalledWith(0);
    await vi.waitFor(() => expect(untold).toHaveBeenCalledOnce());
    expect(lost.call).not.toHaveBeenCalled();
  });

  // Disconnected is Settings' Disconnect; an error with no dials left is a session the engine ended.
  it.each([
    ["connected", null],
    ["disconnected", null],
    ["error", 0],
  ] as const)(
    "dials as before when what it keeps can't be dropped while %s, and stops nothing (#2074)",
    async (status, limit) => {
      const { engine, dials, call, left } = client(status);
      dials(limit);
      const refused = new Error("The Keychain refused the delete.");
      const untold = vi.fn();
      await expect(
        forgetEngine(
          engine,
          "device-1",
          async () => {
            throw refused;
          },
          dials,
          untold,
        ),
      ).rejects.toBe(refused);
      expect(left()).toBe(limit);
      expect(engine.stop).not.toHaveBeenCalled();
      expect(call).not.toHaveBeenCalled();
      expect(untold).not.toHaveBeenCalled();
    },
  );

  it("sends nothing for a session that already ended", async () => {
    const { engine, dials, call } = client("error");
    await forgetEngine(engine, "device-1", async () => {}, dials, vi.fn());
    expect(engine.stop).toHaveBeenCalledTimes(1);
    expect(call).not.toHaveBeenCalled();
  });
});

describe("a Wi-Fi pairing's computer by its own name on the local network", () => {
  const WIFI = `${dotted(192, 0, 2, 8)}:4410`;
  const NAMED = "studio.local:4410";
  const PIN = randomBytes(32).toString("base64url");
  const urlOf = (where: string) => `wss://${where}/ws`;
  /** What a welcome to a device on the local network says of it, with or without the name. */
  const lanOf = (name?: string) => ({
    port: 4410,
    pin: PIN,
    addresses: [dotted(192, 0, 2, 8)],
    ...(name && { name }),
  });

  /**
   * A computer on the phone's network: the pin of the key it shows, and where it answers the engine
   * it is and the `lan` its welcome says, and how long it takes to answer a dial. A dial to a host
   * with none at it is never answered.
   */
  type Computer = { pin: string; engine?: string; lan?: ReturnType<typeof lanOf>; slow?: number };
  type SocketEvent = Parameters<Parameters<PinnedSockets["addListener"]>[1]>[0];

  /**
   * The phone, its Wi-Fi session to a scripted engine kept with `kept`, on a network of computers
   * by host. Each socket is the app's own pinned one (`host/socket.ts`); only its native part is
   * stood in for, as it acts: a computer that doesn't show the pinned key fails before it opens.
   */
  async function onWifi(
    network: (engine: string) => Record<string, Computer>,
    kept: Partial<EngineSession> = {},
  ) {
    vi.resetModules();
    const { address, hostName, code } = await freshPairing();
    const { setup, joined } = codes();
    expect(await redeem(setup, pairLink(hostName, code))).toBe("paired");
    const computers = network(address);
    const listeners = new Set<(event: SocketEvent) => void>();
    const open = new Map<string, { where: string; socket: WebSocket }>();
    const answering = new Map<string, ReturnType<typeof setTimeout>>();
    /** Each pinned dial's address and pin, and where each frame the phone sent went. */
    const dialled: [string, string][] = [];
    const sentTo: string[] = [];
    const emit = (event: SocketEvent) => {
      for (const receive of [...listeners]) receive(event);
    };
    const native: PinnedSockets = {
      addListener: (_, receive) => {
        listeners.add(receive);
        return { remove: () => void listeners.delete(receive) };
      },
      openPinnedSocket: async (id, url, pin) => {
        dialled.push([url, pin]);
        const where = new URL(url).host;
        const computer = computers[where];
        if (computer === undefined) return;
        if (computer.engine === undefined || computer.pin !== pin)
          return void setTimeout(() => emit({ id, kind: "failed" }));
        const answer = (engine: string) => {
          const socket = new WebSocket(engine);
          open.set(id, { where, socket });
          socket.on("open", () => emit({ id, kind: "open" }));
          socket.on("message", (data) => {
            const frame = JSON.parse(String(data)) as { t: string };
            const lan = frame.t === "welcome" && computers[where]?.lan;
            emit({ id, kind: "message", data: JSON.stringify(lan ? { ...frame, lan } : frame) });
          });
          socket.on("close", () => {
            open.delete(id);
            emit({ id, kind: "closed" });
          });
        };
        if (computer.slow === undefined) answer(computer.engine);
        else answering.set(id, setTimeout(answer, computer.slow, computer.engine));
      },
      sendSetupSocket: async (id, data) => {
        const { where, socket } = open.get(id)!;
        sentTo.push(where);
        socket.send(data);
      },
      closeSetupSocket: async (id) => {
        clearTimeout(answering.get(id));
        open.get(id)?.socket.close();
      },
    };
    let ids = 0;
    const plain = vi.fn();
    const ios = (await import("../src/host/index.ts")).createIosHost();
    const dial = vi.spyOn(ios, "createWebSocket").mockImplementation(
      createSocketFactory(plain as unknown as WebSocketConstructor, {
        native,
        newId: () => String(++ids),
      }),
    );
    const before = ios.engineSessions;
    let item: string | null = null;
    ios.engineSessions = createEngineSessions(
      {
        getItem: () => item,
        setItemAsync: async (_, value) => {
          item = value;
        },
        deleteItemAsync: async () => {
          item = null;
        },
      },
      7,
      ios.secrets.learn,
      settings(),
    );
    await ios.engineSessions.save({ ...joined[0]!, host: WIFI, pin: PIN, ...kept });
    let phone: Runtime | null = null;
    /** The app started afresh on what it keeps, as at a launch, `starting` just before it starts. */
    const launch = async (starting?: () => void) => {
      phone?.client.stop();
      vi.resetModules();
      const { startRuntime } = await import("../src/runtime.ts");
      starting?.();
      phone = startRuntime();
      return phone;
    };
    onTestFinished(() => {
      phone?.client.stop();
      dial.mockRestore();
      ios.engineSessions = before;
      host.settings.clear();
      vi.resetModules();
    });
    return {
      computers,
      dialled,
      sentTo,
      plain,
      launch,
      item: () => item,
      kept: () => ios.engineSessions.read(),
      /** Each socket the phone dialled, in order. */
      sockets: () => dial.mock.results.map(({ value }) => value as WebSocketLike),
      /** Every connection to the computers ends, as when the phone leaves the network. */
      drop: () => {
        for (const { socket } of open.values()) socket.close();
      },
    };
  }

  const connected = (phone: Runtime) =>
    whenState(phone.client.store, (state) => state.connection.status === "connected");
  /** A turn for what the welcome started to be written, or not. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

  it("#5351: the phone keeps the computer's own name from a welcome", async () => {
    const wifi = await onWifi((engine) => ({
      [WIFI]: { pin: PIN, engine, lan: lanOf("studio.local") },
    }));
    const phone = await wifi.launch();
    await connected(phone);
    await vi.waitFor(() =>
      expect(wifi.kept()).toEqual([
        expect.objectContaining({ host: WIFI, pin: PIN, lanName: "studio.local" }),
      ]),
    );
    expect(JSON.parse(wifi.item()!)).toEqual([
      expect.objectContaining({ host: WIFI, lanName: "studio.local", wifi: expect.anything() }),
    ]);
  });

  /** The sessions a Keychain item holding `kept` reads as. */
  const read = (kept: object) =>
    createEngineSessions(
      {
        getItem: () => JSON.stringify([kept]),
        setItemAsync: async () => {},
        deleteItemAsync: async () => {},
      },
      7,
      createSecrets().learn,
      settings(),
    ).read();

  it("#5351: a session kept before the name reads as it was, and a damaged name is let go of", () => {
    const token = randomBytes(32).toString("base64url");
    const record = { host: WIFI, id: "device-1", name: "iPhone", wifi: { pin: PIN, token } };
    const session = { host: WIFI, id: "device-1", name: "iPhone", pin: PIN, token };
    expect(read(record)).toEqual([session]);
    expect(read({ ...record, lanName: "studio.local" })).toEqual([
      { ...session, lanName: "studio.local" },
    ]);
    for (const lanName of [NAMED, "studio.example.invalid", "", 4])
      expect(read({ ...record, lanName })).toEqual([session]);
  });

  it("#5351: a welcome whose lan names no name clears the one kept", async () => {
    const wifi = await onWifi((engine) => ({ [WIFI]: { pin: PIN, engine, lan: lanOf() } }), {
      lanName: "studio.local",
    });
    await connected(await wifi.launch());
    await vi.waitFor(() => expect(wifi.kept()).toEqual([expect.objectContaining({ host: WIFI })]));
    expect(wifi.kept()[0]).not.toHaveProperty("lanName");
  });

  it("#5351: a welcome without lan leaves the kept name as it was", async () => {
    const wifi = await onWifi((engine) => ({ [WIFI]: { pin: PIN, engine } }), {
      lanName: "studio.local",
    });
    const before = wifi.item();
    await connected(await wifi.launch());
    await settle();
    expect(wifi.item()).toBe(before);
    expect(wifi.kept()).toEqual([expect.objectContaining({ host: WIFI, lanName: "studio.local" })]);
  });

  it("#5351: when the kept address doesn't answer, the name is tried with the same port, and the address that answered is kept", async () => {
    const wifi = await onWifi(
      (engine) => ({
        [WIFI]: { pin: PIN },
        [NAMED]: { pin: PIN, engine, lan: lanOf("studio.local") },
      }),
      { lanName: "studio.local" },
    );
    const phone = await wifi.launch();
    await connected(phone);
    expect(wifi.dialled).toEqual([
      [urlOf(WIFI), PIN],
      [urlOf(NAMED), PIN],
    ]);
    await vi.waitFor(() =>
      expect(wifi.kept()).toEqual([
        expect.objectContaining({ host: NAMED, lanName: "studio.local" }),
      ]),
    );
    expect(phone.engineSession?.host).toBe(NAMED);
    expect(wifi.sentTo.every((where) => where === NAMED)).toBe(true);

    // The next launch dials the address that answered first.
    await connected(await wifi.launch());
    expect(wifi.dialled.slice(2)).toEqual([[urlOf(NAMED), PIN]]);
  });

  it("#5351: Forget lets go of a session whose address moved while the app ran", async () => {
    const wifi = await onWifi(
      (engine) => ({ [WIFI]: { pin: PIN }, [NAMED]: { pin: PIN, engine } }),
      { lanName: "studio.local" },
    );
    const phone = await wifi.launch();
    await connected(phone);
    await vi.waitFor(() => expect(wifi.kept()).toEqual([expect.objectContaining({ host: NAMED })]));
    await phone.engineSession!.forget();
    expect(wifi.item()).toBeNull();
  });

  it("#5351: another computer at the name with another key gets no token, and nothing kept changes", async () => {
    const other = randomBytes(32).toString("base64url");
    const wifi = await onWifi(
      (engine) => ({ [WIFI]: { pin: PIN }, [NAMED]: { pin: other, engine } }),
      { lanName: "studio.local" },
    );
    const before = wifi.item();
    const phone = await wifi.launch();
    await vi.waitFor(() => expect(wifi.dialled).toContainEqual([urlOf(NAMED), PIN]), {
      timeout: 5_000,
    });
    await settle();
    // Only ever with the pin it keeps, and the other key closed it before the hello.
    expect(wifi.dialled.every(([, pin]) => pin === PIN)).toBe(true);
    expect(wifi.plain).not.toHaveBeenCalled();
    expect(wifi.sentTo).toEqual([]);
    expect(phone.client.state.connection.status).not.toBe("connected");
    expect(wifi.item()).toBe(before);
  });

  it("#5351: an engine from before the name says none, and the phone goes on with its address", async () => {
    const wifi = await onWifi((engine) => ({ [WIFI]: { pin: PIN, engine, lan: lanOf() } }));
    const before = wifi.item();
    const phone = await wifi.launch();
    await connected(phone);
    await settle();
    expect(wifi.item()).toBe(before);
    expect(wifi.kept()[0]).not.toHaveProperty("lanName");

    // The address stops answering: it is the one way tried, again and again.
    delete wifi.computers[WIFI]!.engine;
    wifi.drop();
    await vi.waitFor(() => expect(wifi.dialled.length).toBeGreaterThanOrEqual(3), {
      timeout: 5_000,
    });
    expect(wifi.dialled.every(([url]) => url === urlOf(WIFI))).toBe(true);
    expect(wifi.item()).toBe(before);
  });

  it("#5351: an address that doesn't answer has 5 seconds before the name is dialled", async () => {
    const { OTHER_WAY_MS } = await import("../src/runtime.ts");
    expect(OTHER_WAY_MS).toBe(5_000);
    const wifi = await onWifi(
      (engine) => ({ [NAMED]: { pin: PIN, engine, lan: lanOf("studio.local") } }),
      { lanName: "studio.local" },
    );
    // The phone's timers stand in from its start to the next dial, with no turn of the event loop
    // between: the engine in this process keeps its own.
    const phone = await wifi.launch(() =>
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }),
    );
    try {
      vi.advanceTimersByTime(OTHER_WAY_MS - 1);
      expect(wifi.dialled).toEqual([[urlOf(WIFI), PIN]]);
      expect(wifi.sockets()[0]!.readyState).toBe(0);
      vi.advanceTimersByTime(1);
      expect(wifi.sockets()[0]!.readyState).not.toBe(0);
      await whenState(phone.client.store, (state) => state.connection.status === "reconnecting");
      vi.advanceTimersByTime(RETRY_FIRST_MS);
      expect(wifi.dialled).toEqual([
        [urlOf(WIFI), PIN],
        [urlOf(NAMED), PIN],
      ]);
    } finally {
      vi.useRealTimers();
    }
    await connected(phone);
  });

  it("#5351: with no other way to try, an address that doesn't answer is waited on as before", async () => {
    const wifi = await onWifi(() => ({}));
    const phone = await wifi.launch(() =>
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }),
    );
    try {
      vi.advanceTimersByTime(60_000);
      expect(wifi.dialled).toEqual([[urlOf(WIFI), PIN]]);
      expect(wifi.sockets()[0]!.readyState).toBe(0);
    } finally {
      vi.useRealTimers();
    }
    expect(phone.client.state.connection.status).toBe("connecting");
  });

  it("#5351: a Mac slower than 5 seconds on both ways still connects", async () => {
    const { OTHER_WAY_MS } = await import("../src/runtime.ts");
    const slow = OTHER_WAY_MS + 1_000;
    const wifi = await onWifi(
      (engine) => ({
        [WIFI]: { pin: PIN, engine, slow },
        [NAMED]: { pin: PIN, engine, slow, lan: lanOf("studio.local") },
      }),
      { lanName: "studio.local" },
    );
    const phone = await wifi.launch(() =>
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }),
    );
    try {
      vi.advanceTimersByTime(OTHER_WAY_MS);
      await whenState(phone.client.store, (state) => state.connection.status === "reconnecting");
      vi.advanceTimersByTime(RETRY_FIRST_MS);
      expect(wifi.dialled).toEqual([
        [urlOf(WIFI), PIN],
        [urlOf(NAMED), PIN],
      ]);
      // The name is waited on as long as the system waits, so the slow Mac answers there.
      vi.advanceTimersByTime(slow - 1);
      expect(wifi.sockets()[1]!.readyState).toBe(0);
      vi.advanceTimersByTime(1);
    } finally {
      vi.useRealTimers();
    }
    await connected(phone);
    expect(wifi.dialled).toHaveLength(2);
  });

  it("#5351: once the name answered, the address is kept beside it and tried after it", async () => {
    const wifi = await onWifi(
      (engine) => ({
        [WIFI]: { pin: PIN },
        [NAMED]: { pin: PIN, engine, lan: lanOf("studio.local") },
      }),
      { lanName: "studio.local" },
    );
    await connected(await wifi.launch());
    await vi.waitFor(() =>
      expect(wifi.kept()).toEqual([
        expect.objectContaining({ host: NAMED, address: WIFI, lanName: "studio.local" }),
      ]),
    );
    // Where an app from before the address reads the session: it goes on by the name.
    expect(JSON.parse(wifi.item()!)).toEqual([
      expect.objectContaining({ host: NAMED, lanName: "studio.local", wifi: expect.anything() }),
    ]);

    // The computer is renamed: nothing answers at its old name, and its address answers again.
    wifi.computers[WIFI] = { ...wifi.computers[NAMED]!, lan: lanOf("den.local") };
    delete wifi.computers[NAMED]!.engine;
    await connected(await wifi.launch());
    expect(wifi.dialled.slice(2)).toEqual([
      [urlOf(NAMED), PIN],
      [urlOf(WIFI), PIN],
    ]);
    await vi.waitFor(() =>
      expect(wifi.kept()).toEqual([expect.objectContaining({ host: WIFI, lanName: "den.local" })]),
    );
    expect(wifi.kept()[0]).not.toHaveProperty("address");
  });

  it("#5351: the address kept beside the name reads back, and a damaged one is let go of", () => {
    const token = randomBytes(32).toString("base64url");
    const base = { host: NAMED, id: "device-1", name: "iPhone", lanName: "studio.local" };
    const record = { ...base, wifi: { pin: PIN, token } };
    const session = { ...base, pin: PIN, token };
    expect(read({ ...record, address: WIFI })).toEqual([{ ...session, address: WIFI }]);
    for (const address of ["localhost:4410", "", "studio local:4410", 4])
      expect(read({ ...record, address })).toEqual([session]);
  });
});

it("#7457: launch forgets widget records left by an unpaired computer", async () => {
  vi.resetModules();
  const ios = (await import("../src/host/index.ts")).createIosHost();
  const forget = vi.fn(async () => {});
  ios.widgets = { storedEngines: () => ["old"], forget } as unknown as NonNullable<
    IosHost["widgets"]
  >;
  try {
    (await import("../src/runtime.ts")).startRuntime();
    expect(forget).toHaveBeenCalledWith("old");
  } finally {
    delete ios.widgets;
  }
});
