// Notifications while the app is closed (F-011, docs/design/push.md): the phone, paired with a real
// engine by its link, asks iOS at its first message sent, registers with a stand-in sender, and
// gives the engine the address. Going to the background closes its socket, so the engine notifies
// the sender.

import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { join } from "node:path";
import type { ClawtrateState, KeyValueStore, WebSocketLike } from "@clawtrate/core";
import { createEngineClient, type EngineClient, type EngineSocket } from "@clawtrate/engine-client";
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import { ScriptedAgent } from "../../../packages/agents/src/index.ts";
import { startEngine, type Engine } from "../../../packages/engine/src/index.ts";
import { pairLink } from "../../../packages/engine/src/serve.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import type { EngineSession } from "../src/host/engine-session.ts";
import type { IosHost } from "../src/host/index.ts";
import type { Pickers } from "../src/host/pickers.ts";
import {
  apnsEnvironment,
  pushSender,
  tapOf,
  type Permission,
  type PushHost,
} from "../src/host/push.ts";
import { HOME, tappedRoute } from "../src/navigation.ts";
import type { Runtime } from "../src/runtime.ts";

/** What the app did through its host, and what iOS answers about notifications. */
const host = vi.hoisted(() => ({
  opened: [] as string[],
  pending: [] as { id: string; uri: string }[],
  /** While set, the folder opened files wait in cannot be readied. */
  fullPhone: false,
  canPresentFile: vi.fn(async () => true),
  /** Each frame the app sent the engine, as it went. */
  sent: [] as string[],
  session: null as EngineSession | null,
  push: null as PushHost | null,
  permission: "undetermined" as Permission,
  /** What the person answers the system's dialog. */
  answer: "granted" as Permission,
  asks: 0,
  /** While set, registering with the sender waits for it. */
  registering: null as Promise<void> | null,
  /** While set, reading a file a message carries waits for it. */
  reading: null as Promise<void> | null,
  /** While set, the engine can't be reached. */
  unreachable: false,
  /** While set, what the engine sends waits here, in order, until `release`. */
  held: null as (() => void)[] | null,
  /** The kind of request whose answer alone is held, from when it goes out. */
  holdFrom: null as string | null,
  /** The id of that request, once it went. */
  holdId: null as string | null,
}));

/** Hands the app what the engine sent while it was held, in order. */
const release = () => {
  const held = host.held ?? [];
  host.held = null;
  host.holdId = null;
  for (const deliver of held) deliver();
};

vi.mock("expo", () => ({
  requireNativeView: vi.fn(),
  requireNativeModule: () => ({
    isSimulator: () => false,
    sweep: async () => {},
    openedFiles: async (keep: boolean) => {
      if (keep && host.fullPhone) throw new Error("No room.");
      return [...host.pending];
    },
    finishOpenedFile: async (id: string) => {
      const index = host.pending.findIndex((item) => item.id === id);
      if (index >= 0) host.pending.splice(index, 1);
    },
    canPresentFile: host.canPresentFile,
  }),
}));
vi.mock("expo-application", () => ({ nativeApplicationVersion: "0.2.42" }));
vi.mock("expo-crypto", async (actual) => ({
  ...(await actual<object>()),
  randomUUID,
  getRandomBytes: randomBytes,
}));
vi.mock("expo-document-picker", () => ({}));
vi.mock("expo-file-system", () => ({ Directory: class {}, Paths: {} }));
vi.mock("expo-image-picker", () => ({}));
vi.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  getItem: () => null,
  setItemAsync: vi.fn(async () => {}),
  deleteItemAsync: async () => {},
}));
vi.mock("react-native", () => ({ Settings: { get: () => undefined, set: () => {} } }));
vi.mock("../src/host/index.ts", () => {
  const iosHost: Partial<IosHost> = {
    // A joined session's drafts keep their files' copies in a folder: none here.
    pickers: {
      kept: () => [],
      keptFolders: () => {},
      keep: (uri) => uri,
      remove: () => {},
      read: async () => {
        await host.reading;
        return Buffer.from("hi").toString("base64");
      },
    } as Partial<Pickers> as Pickers,
    forgetOpened: async () => {},
    createWebSocket: (url) => {
      host.opened.push(url);
      // Nothing listens on port 9 (discard).
      const socket = new WebSocket(host.unreachable ? "ws://127.0.0.1:9/ws" : url);
      const send = socket.send.bind(socket);
      socket.send = ((data: string) => {
        host.sent.push(data);
        const frame = JSON.parse(data) as { kind?: string; id?: string };
        if (host.holdFrom !== null && frame.kind === host.holdFrom) {
          host.holdFrom = null;
          host.holdId = frame.id ?? null;
          host.held = [];
        }
        send(data);
      }) as typeof socket.send;
      // The app's handler gets what the engine sends late while `held` is set.
      return new Proxy(socket, {
        get: (target, name) => {
          const value: unknown = Reflect.get(target, name, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
        set: (target, name, value: unknown) => {
          if (name !== "onmessage" || typeof value !== "function")
            return Reflect.set(target, name, value, target);
          target.onmessage = (event) => {
            const holds =
              host.held !== null &&
              (host.holdId === null || String(event.data).includes(`"${host.holdId}"`));
            if (holds) host.held!.push(() => value(event));
            else value(event);
          };
          return true;
        },
      }) as unknown as WebSocketLike;
    },
    randomId: randomUUID,
    devEngine: null,
    keychain: { get: async () => null, set: async () => {}, delete: async () => {} },
    engineSessions: {
      read: () => (host.session ? [host.session] : []),
      save: async (session) => {
        host.session = session;
      },
      forget: async () => {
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
  return {
    createIosHost: () => ({ ...iosHost, push: host.push }),
  };
});

(globalThis as { __DEV__?: boolean }).__DEV__ = false;

/** The sender, standing in: `/register` answers an address, and the engine's pushes are kept. */
const sender = { url: "", registered: [] as unknown[], pushed: [] as Record<string, string>[] };
const server = createServer((request, response) => {
  const pieces: Buffer[] = [];
  request.on("data", (piece: Buffer) => pieces.push(piece));
  request.on("end", () => {
    const body = JSON.parse(Buffer.concat(pieces).toString("utf8")) as Record<string, string>;
    if (request.url === "/register") {
      sender.registered.push(body);
      const address = `address-${sender.registered.length}`;
      response.writeHead(200, { "content-type": "application/json" });
      return void response.end(JSON.stringify({ address }));
    }
    sender.pushed.push(body);
    response.writeHead(200).end();
  });
});

/** This phone's Keychain, kept across launches. */
const keychainItems = new Map<string, string>();
const keychain: KeyValueStore = {
  get: async (key) => keychainItems.get(key) ?? null,
  set: async (key, value) => void keychainItems.set(key, value),
  delete: async (key) => void keychainItems.delete(key),
};

const system: PushHost["system"] = {
  permission: async () => host.permission,
  ask: async () => {
    host.asks += 1;
    host.permission = host.answer;
    return host.permission;
  },
  registration: async () => {
    await host.registering;
    return { apnsToken: "a1b2c3", environment: "development" };
  },
};

let engine: Engine;
let ownerSecret: string;
let at: string;
const open = (url: string) => new WebSocket(url) as unknown as EngineSocket;
const runtimes: Runtime[] = [];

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

const connected = (runtime: Runtime) =>
  whenState(runtime.client.store, (state) => state.connection.status === "connected");

/** A fresh launch of the app, with what `startRuntime` reads now. */
async function launch(): Promise<Runtime> {
  vi.resetModules();
  const runtime = (await import("../src/runtime.ts")).startRuntime();
  runtimes.push(runtime);
  return runtime;
}

/** Pairs as the person does, with the computer's link on Welcome, and waits for the engine. */
async function pair(): Promise<Runtime> {
  const welcome = await launch();
  expect(welcome.engine).toBeUndefined();
  const link = await asOwner(async (owner) => {
    const { code } = (await owner.call("device.code.create", { host: at })) as { code: string };
    return pairLink(at, code);
  });
  const found = welcome.setupCodes!.inspect(link);
  if (!("review" in found)) throw new Error(`not a review: ${found.problem}`);
  expect(await found.review.redeem()).toBe("paired");
  const { shownRuntime } = await import("../src/runtime.ts");
  const runtime = shownRuntime.get();
  runtimes.push(runtime);
  expect(runtime.engine).toBe(true);
  await connected(runtime);
  return runtime;
}

/** What the app asked the engine about its push address, in order. */
const pushCalls = () =>
  host.sent
    .map((data) => JSON.parse(data) as { t: string; kind?: string; payload?: unknown })
    .filter((frame) => frame.t === "call" && frame.kind?.startsWith("device.push."))
    .map((frame) => [frame.kind, frame.payload]);

/** Long enough for anything the app does unasked to show. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

let made = 0;

async function botAndTask(runtime: Runtime) {
  const { botId } = await runtime.send({
    type: "createBot",
    name: `Ada ${++made}`,
    avatar: null,
    account: null,
    provider: "codex",
    model: "",
    effort: null,
    job: "Looks after the garden.",
    stamp: {
      gatewayId: runtime.client.state.connection.gatewayId,
      target: runtime.client.state.connection.target,
    },
  });
  await whenState(runtime.client.store, (state) => state.bots.some((bot) => bot.id === botId));
  const { key } = await runtime.send({
    type: "createTask",
    botId,
    text: "Water the beds",
    label: null,
  });
  return key;
}

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  sender.url = `http://127.0.0.1:${port}`;
  ownerSecret = randomBytes(32).toString("base64url");
  const say = (text: string) => [{ type: "say" as const, pieces: [text] }];
  engine = await startEngine({
    home: join(tempDir("mobile-notifications-"), "home"),
    ownerSecret,
    agents: new Map([["codex", new ScriptedAgent({ turns: [say("Watered."), say("Done.")] })]]),
    env: {},
    pushUrl: `${sender.url}/notify`,
    computer: { host: "Garden Mac", os: "macOS 27.0", arch: "arm64" },
  });
  at = `127.0.0.1:${engine.port}`;
});

afterEach(async () => {
  for (const runtime of runtimes.splice(0)) runtime.client.stop();
  // A device of an earlier test, closed with an address, would be notified too.
  await asOwner(async (owner) => {
    const listed = (await owner.read("devices.list", {})) as { id: string }[];
    for (const { id } of listed) await owner.call("device.revoke", { deviceId: id });
  });
  Object.assign(host, {
    opened: [],
    sent: [],
    session: null,
    push: null,
    permission: "undetermined",
    answer: "granted",
    asks: 0,
    registering: null,
    reading: null,
    unreachable: false,
    held: null,
    holdFrom: null,
    holdId: null,
  });
  sender.registered = [];
  sender.pushed = [];
  keychainItems.clear();
});

afterAll(async () => {
  await engine?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

describe("F-011: notifications on the engine", () => {
  it("are asked for at the first message sent, never at pairing or launch, and the sender's address goes to device.push.set", async () => {
    host.push = { sender: sender.url, system, briefs: null, keychain };
    const paired = await pair();
    await settle();
    expect(host.asks).toBe(0);
    paired.client.stop();
    const runtime = await launch();
    await connected(runtime);
    await settle();
    expect(host.asks).toBe(0);
    expect(pushCalls()).toEqual([]);

    const key = await botAndTask(runtime);
    await vi.waitFor(() =>
      expect(pushCalls()).toEqual([["device.push.set", { address: "address-1", botCode: true }]]),
    );
    expect(host.asks).toBe(1);
    expect(sender.registered).toEqual([{ apnsToken: "a1b2c3", environment: "development" }]);

    await runtime.send({
      type: "sendMessage",
      key,
      text: "And the roses?",
      mode: "auto",
      attachmentIds: [],
    });
    await settle();
    expect(host.asks).toBe(1);
  });

  it("clear the engine's address after a No, and nothing asks again", async () => {
    host.push = { sender: sender.url, system, briefs: null, keychain };
    host.answer = "denied";
    const paired = await pair();
    const key = await botAndTask(paired);
    await vi.waitFor(() => expect(pushCalls()).toEqual([["device.push.clear", {}]]));
    expect(host.asks).toBe(1);
    expect(sender.registered).toEqual([]);

    paired.client.stop();
    const runtime = await launch();
    await connected(runtime);
    await runtime.send({ type: "openSession", key });
    await runtime.send({
      type: "sendMessage",
      key,
      text: "Again?",
      mode: "auto",
      attachmentIds: [],
    });
    await settle();
    expect(host.asks).toBe(1);
    expect(sender.registered).toEqual([]);
  });

  it("clear the engine's address once turned off in iOS, when the app comes back", async () => {
    host.push = { sender: sender.url, system, briefs: null, keychain };
    host.permission = "granted";
    const runtime = await pair();
    await vi.waitFor(() =>
      expect(pushCalls()).toEqual([["device.push.set", { address: "address-1", botCode: true }]]),
    );

    host.permission = "denied";
    runtime.away!(true);
    await vi.waitFor(() => expect(runtime.client.state.connection.status).toBe("disconnected"));
    runtime.away!(false);
    await connected(runtime);
    await vi.waitFor(() =>
      expect(pushCalls()).toEqual([
        ["device.push.set", { address: "address-1", botCode: true }],
        ["device.push.clear", {}],
      ]),
    );
    expect(host.asks).toBe(0);
  });

  it("are never asked for in a build that names no sender", async () => {
    const runtime = await pair();
    const key = await botAndTask(runtime);
    await settle();
    expect(host.asks).toBe(0);
    expect(pushCalls()).toEqual([]);
    expect(sender.registered).toEqual([]);

    // The same phone, in a build that names one, asks at its next message.
    runtime.client.stop();
    host.push = { sender: sender.url, system, briefs: null, keychain };
    const named = await launch();
    await connected(named);
    await named.send({ type: "openSession", key });
    await named.send({ type: "sendMessage", key, text: "Now?", mode: "auto", attachmentIds: [] });
    await vi.waitFor(() =>
      expect(pushCalls()).toEqual([["device.push.set", { address: "address-1", botCode: true }]]),
    );
    expect(host.asks).toBe(1);
  });
});

describe("#5925: the push address this phone keeps", () => {
  it("#5925: moves to a new address when a computer is removed while it can't be reached", async () => {
    host.push = { sender: sender.url, system, briefs: null, keychain };
    host.permission = "granted";
    const runtime = await pair();
    await vi.waitFor(() =>
      expect(pushCalls()).toEqual([["device.push.set", { address: "address-1", botCode: true }]]),
    );
    expect([...keychainItems.values()]).toEqual(["address-1"]);
    runtime.away!(true);
    await vi.waitFor(() => expect(runtime.client.state.connection.status).toBe("disconnected"));

    await runtime.engineSession!.forget();
    // Nothing is given back, so the sender moves the phone to a new address.
    await vi.waitFor(() =>
      expect(sender.registered).toEqual([
        { apnsToken: "a1b2c3", environment: "development" },
        { apnsToken: "a1b2c3", environment: "development" },
      ]),
    );
    await vi.waitFor(() => expect([...keychainItems.values()]).toEqual(["address-2"]));
  });

  it("#5925: keeps its address when the removed computer heard it", async () => {
    host.push = { sender: sender.url, system, briefs: null, keychain };
    host.permission = "granted";
    const runtime = await pair();
    await vi.waitFor(() =>
      expect(pushCalls()).toEqual([["device.push.set", { address: "address-1", botCode: true }]]),
    );
    const phone = host.session!.id;
    await runtime.engineSession!.forget();
    await vi.waitFor(async () => {
      const listed = (await asOwner((owner) => owner.read("devices.list", {}))) as { id: string }[];
      expect(listed.map(({ id }) => id)).not.toContain(phone);
    });
    await settle();
    expect(sender.registered).toHaveLength(1);
    expect([...keychainItems.values()]).toEqual(["address-1"]);
  });

  it("#5925: is kept in this phone's Keychain alone, never backed up or synced", async () => {
    vi.resetModules();
    vi.doMock("expo-notifications", () => ({ setNotificationCategoryAsync: async () => {} }));
    vi.stubEnv("EXPO_PUBLIC_CLAWTRATE_PUSH_URL", "https://push.example.invalid");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const { createIosHost } = await vi.importActual<{ createIosHost(): IosHost }>(
      "../src/host/index.ts",
    );
    const SecureStore = await import("expo-secure-store");
    await createIosHost().push!.keychain.set("clawtrate.push.address", "address-1");
    expect(SecureStore.setItemAsync).toHaveBeenCalledWith(
      expect.any(String),
      "address-1",
      expect.objectContaining({ keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }),
    );
  });
});

describe("F-206: what iOS says, read each time the app comes to the foreground", () => {
  it("clears the engine's address when turned off in iOS, and sets it again when turned back on, with the socket still open", async () => {
    host.push = { sender: sender.url, system, briefs: null, keychain };
    host.permission = "granted";
    const runtime = await pair();
    await vi.waitFor(() =>
      expect(pushCalls()).toEqual([["device.push.set", { address: "address-1", botCode: true }]]),
    );
    expect(runtime.push!.permission.get()).toBe("granted");
    const opened = host.opened.length;

    host.permission = "denied";
    runtime.away!(false);
    await vi.waitFor(() => expect(runtime.push!.permission.get()).toBe("denied"));
    await vi.waitFor(() => expect(pushCalls().at(-1)).toEqual(["device.push.clear", {}]));

    host.permission = "granted";
    runtime.away!(false);
    await vi.waitFor(() =>
      expect(pushCalls().at(-1)).toEqual([
        "device.push.set",
        { address: "address-1", botCode: true },
      ]),
    );
    expect(runtime.push!.permission.get()).toBe("granted");

    // Unchanged, the engine hears nothing.
    runtime.away!(false);
    await settle();
    expect(pushCalls()).toEqual([
      ["device.push.set", { address: "address-1", botCode: true }],
      ["device.push.clear", {}],
      ["device.push.set", { address: "address-1", botCode: true }],
    ]);
    expect(host.opened).toHaveLength(opened);
    expect(host.asks).toBe(0);
  });

  it("leaves the address cleared when turned off in iOS while an Allow was still registering", async () => {
    host.push = { sender: sender.url, system, briefs: null, keychain };
    let registered!: () => void;
    host.registering = new Promise((resolve) => (registered = resolve));
    const runtime = await pair();
    await vi.waitFor(() => expect(runtime.push!.permission.get()).toBe("undetermined"));
    runtime.push!.ask();
    await vi.waitFor(() => expect(runtime.push!.permission.get()).toBe("granted"));

    host.permission = "denied";
    runtime.away!(false);
    await vi.waitFor(() => expect(pushCalls()).toEqual([["device.push.clear", {}]]));
    registered();
    await vi.waitFor(() => expect(sender.registered).toHaveLength(1));
    await settle();
    expect(pushCalls()).toEqual([["device.push.clear", {}]]);
  });

  it("shows what iOS says on coming back even before the engine can be reached again, which then hears it", async () => {
    host.push = { sender: sender.url, system, briefs: null, keychain };
    host.permission = "granted";
    const runtime = await pair();
    await vi.waitFor(() =>
      expect(pushCalls()).toEqual([["device.push.set", { address: "address-1", botCode: true }]]),
    );
    runtime.away!(true);
    await vi.waitFor(() => expect(runtime.client.state.connection.status).toBe("disconnected"));

    host.permission = "denied";
    host.unreachable = true;
    runtime.away!(false);
    await vi.waitFor(() => expect(runtime.push!.permission.get()).toBe("denied"));
    expect(runtime.client.state.connection.status).not.toBe("connected");

    host.unreachable = false;
    await runtime.send({ type: "retry" });
    await connected(runtime);
    await vi.waitFor(() =>
      expect(pushCalls()).toEqual([
        ["device.push.set", { address: "address-1", botCode: true }],
        ["device.push.clear", {}],
      ]),
    );
  });

  it("is known before anything is asked, and asking from Settings sets the address", async () => {
    host.push = { sender: sender.url, system, briefs: null, keychain };
    const runtime = await pair();
    await vi.waitFor(() => expect(runtime.push!.permission.get()).toBe("undetermined"));
    expect(pushCalls()).toEqual([]);

    runtime.push!.ask();
    await vi.waitFor(() =>
      expect(pushCalls()).toEqual([["device.push.set", { address: "address-1", botCode: true }]]),
    );
    expect(host.asks).toBe(1);
    expect(runtime.push!.permission.get()).toBe("granted");
  });
});

it("#5925: forgetting the computer takes its bots' names from the notification extension", async () => {
  const briefs = {
    key: async () => ({ p256dh: "", auth: "" }),
    names: vi.fn(async (_engineId: string, _json: string) => {}),
    forgetNames: vi.fn(async (_engineId: string) => {}),
    forget: vi.fn(async () => {}),
  };
  host.push = { sender: sender.url, system, briefs, keychain };
  const runtime = await pair();
  runtime.push!.showWords!.set(true);
  const engineId = runtime.client.state.connection.gatewayId!;
  await vi.waitFor(() => expect(briefs.names).toHaveBeenCalledWith(engineId, expect.any(String)));

  await runtime.engineSession!.forget();
  expect(briefs.forgetNames.mock.calls).toEqual([[engineId]]);
  expect(briefs.forget).not.toHaveBeenCalled();
});

describe("in the background", () => {
  it("the engine socket closes, so the engine notifies the sender, and it opens again on coming back", async () => {
    host.push = { sender: sender.url, system, briefs: null, keychain };
    host.permission = "granted";
    const runtime = await pair();
    const key = await botAndTask(runtime);
    await whenState(
      runtime.client.store,
      (state) => state.transcripts[key]?.runs[0]?.state === "completed",
    );
    await vi.waitFor(() =>
      expect(pushCalls()).toEqual([["device.push.set", { address: "address-1", botCode: true }]]),
    );
    const opened = host.opened.length;
    const phone = host.session!.id;

    runtime.away!(true);
    await vi.waitFor(() => expect(runtime.client.state.connection.status).toBe("disconnected"));
    await vi.waitFor(async () => {
      const listed = (await asOwner((owner) => owner.read("devices.list", {}))) as {
        id: string;
        connected: boolean;
      }[];
      expect(listed.find((device) => device.id === phone)?.connected).toBe(false);
    });
    await asOwner((owner) => owner.command("message.send", { taskId: key, text: "And now?" }));
    await vi.waitFor(() =>
      expect(sender.pushed).toEqual([
        expect.objectContaining({ address: "address-1", kind: "finished" }),
      ]),
    );

    runtime.away!(false);
    await connected(runtime);
    expect(host.opened).toHaveLength(opened + 1);
  });
});

describe("F-207: a tapped notification", () => {
  it("cannot replay a live tap on the next launch", async () => {
    const payload = { engineId: "engine", botId: "ada", taskId: "garden" };
    const response = { notification: { request: { trigger: { payload } } } };
    let last: typeof response | null = response;
    let deliver!: (value: typeof response) => void;
    vi.doMock("expo-notifications", () => ({
      addNotificationResponseReceivedListener: (listener: typeof deliver) => {
        deliver = listener;
        return { remove: vi.fn() };
      },
      getLastNotificationResponse: () => last,
      clearLastNotificationResponse: () => (last = null),
    }));
    const { createIosHost } = await vi.importActual<{ createIosHost(): IosHost }>(
      "../src/host/index.ts",
    );
    const listener = vi.fn();
    const stop = createIosHost().taps.listen(listener);
    deliver(response);
    expect(listener).toHaveBeenCalledWith(payload);
    stop();
    expect(createIosHost().taps.launched()).toBeNull();
  });

  it("#3754: gives an approval's action to the answers, not a tap, and a failed answer's note opens the task", async () => {
    const ids = { engineId: "engine", botId: "ada", taskId: "garden" };
    const payload = { ...ids, kind: "approval", turnId: "turn", requestId: "call" };
    const remote = (actionIdentifier: string) => ({
      actionIdentifier,
      notification: { request: { trigger: { payload } } },
    });
    vi.resetModules();
    let last: object | null = remote("deny");
    const listeners: ((response: object) => void)[] = [];
    const categories: unknown[] = [];
    const notes: { content: { title: string; body: string; data: object }; trigger: null }[] = [];
    vi.doMock("expo-notifications", () => ({
      addNotificationResponseReceivedListener: (listener: (response: object) => void) => {
        listeners.push(listener);
        return { remove: vi.fn() };
      },
      getLastNotificationResponse: () => last,
      clearLastNotificationResponse: () => (last = null),
      setNotificationCategoryAsync: async (...given: unknown[]) => void categories.push(given),
      scheduleNotificationAsync: async (request: (typeof notes)[number]) => {
        notes.push(request);
        return "note";
      },
    }));
    vi.stubEnv("EXPO_PUBLIC_CLAWTRATE_PUSH_URL", "https://push.example.invalid");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const { createIosHost } = await vi.importActual<{ createIosHost(): IosHost }>(
      "../src/host/index.ts",
    );
    const { APPROVAL_ACTIONS } = await import("../src/host/push.ts");
    const ios = createIosHost();
    expect(categories).toEqual([["approval", APPROVAL_ACTIONS]]);

    // "Don't allow" launched the app in the background: the first screen opens no task for it.
    expect(ios.taps.launched()).toBeNull();
    const answer = { ...ids, turnId: "turn", requestId: "call", decision: "deny" };
    expect(ios.answers.launched()).toEqual(answer);
    expect(ios.answers.launched()).toBeNull();

    const tapped = vi.fn();
    const answered = vi.fn();
    ios.taps.listen(tapped);
    ios.answers.listen(answered);
    for (const listener of listeners) listener(remote("allow"));
    expect(answered).toHaveBeenCalledWith({ ...answer, decision: "allow-once" });
    expect(tapped).not.toHaveBeenCalled();

    await ios.answers.couldNot({ ...answer, decision: "allow-once" }, "Couldn't answer.");
    expect(notes).toEqual([
      { content: { title: "Clawtrate", body: "Couldn't answer.", data: ids }, trigger: null },
    ]);
    const note = {
      actionIdentifier: "expo.modules.notifications.actions.DEFAULT",
      notification: { request: { content: notes[0]!.content, trigger: null } },
    };
    for (const listener of listeners) listener(note);
    expect(tapped).toHaveBeenCalledWith(ids);
    expect(answered).toHaveBeenCalledTimes(1);
  });

  it("opens a task made while the phone was away on the first route after reconnecting", async () => {
    host.push = { sender: sender.url, system, briefs: null, keychain };
    host.permission = "granted";
    const runtime = await pair();
    const key = await botAndTask(runtime);
    const botId = Object.keys(runtime.client.state.tasksByBot).find((bot) =>
      runtime.client.state.tasksByBot[bot]!.some((task) => task.key === key),
    );
    await whenState(
      runtime.client.store,
      (state) => state.transcripts[key]?.runs[0]?.state === "completed",
    );
    await vi.waitFor(() =>
      expect(pushCalls()).toEqual([["device.push.set", { address: "address-1", botCode: true }]]),
    );
    runtime.away!(true);
    await vi.waitFor(() => expect(runtime.client.state.connection.status).toBe("disconnected"));
    await vi.waitFor(async () => {
      const listed = (await asOwner((owner) => owner.read("devices.list", {}))) as {
        connected: boolean;
      }[];
      expect(listed.some((device) => device.connected)).toBe(false);
    });
    const { made } = await asOwner((owner) =>
      owner.command("task.create", { botId, text: "Check the roses" }),
    );
    const taskId = made[0]!;
    await vi.waitFor(() => expect(sender.pushed).toHaveLength(1));
    // The sender hands APNs these ids as they came (packages/push-sender). With no key, the task's
    // id stands for the bot (#6376).
    const tap = tapOf(sender.pushed[0])!;
    expect(tap).toEqual({ engineId: engine.engineId, botId: taskId, taskId });

    // Tapped before the engine says welcome: nothing opens yet.
    expect(tappedRoute(tap, runtime.client.state)).toBeNull();
    const firstRoute = whenState(
      runtime.client.store,
      (now) => tappedRoute(tap, now) !== null && now,
    );
    runtime.away!(false);
    const state = await firstRoute;
    expect(tappedRoute(tap, state)).toEqual({ name: "task", botId, key: taskId });
    expect(tappedRoute({ ...tap, engineId: "another-engine" }, state)).toBe(HOME);
    expect(tappedRoute({ ...tap, taskId: "a-task-that-is-gone" }, state)).toBe(HOME);
    // The task alone finds the bot, whatever stands for it: a code, the bot's id, or nothing known.
    for (const stands of ["3_cnHevGmBIt8Uj4iOMnFV", botId!, "a-bot-that-is-gone"])
      expect(tappedRoute({ ...tap, botId: stands }, state)).toEqual({
        name: "task",
        botId,
        key: taskId,
      });
  });
});

describe("a message sent just before the app goes to the background", () => {
  /** A paired phone's task, its first run ended, and its device id. */
  async function ready() {
    const runtime = await pair();
    const key = await botAndTask(runtime);
    await whenState(
      runtime.client.store,
      (state) => state.transcripts[key]?.runs[0]?.state === "completed",
    );
    return { runtime, key, phone: host.session!.id };
  }

  /** Sends while the engine's answers are held, and returns once the message has gone. */
  async function sendHeld(runtime: Runtime, key: string, text: string) {
    host.held = [];
    const went = host.sent.length;
    const sending = runtime.send({
      type: "sendMessage",
      key,
      text,
      mode: "auto",
      attachmentIds: [],
    });
    await vi.waitFor(() =>
      expect(host.sent.slice(went).some((data) => data.includes('"message.send"'))).toBe(true),
    );
    return { sending };
  }

  const connectedOnEngine = async (phone: string) => {
    const listed = (await asOwner((owner) => owner.read("devices.list", {}))) as {
      id: string;
      connected: boolean;
    }[];
    return listed.find((device) => device.id === phone)?.connected;
  };

  /** The person's messages with `text` in the task, as the phone holds it. */
  const sentAs = (runtime: Runtime, key: string, text: string) =>
    (runtime.client.state.transcripts[key]?.items ?? []).filter(
      (item) =>
        item.role === "user" &&
        item.blocks.some((block) => block.kind === "text" && block.text === text),
    ).length;

  it("is answered, and its send ends as sent", async () => {
    const { runtime, key } = await ready();
    const { sending } = await sendHeld(runtime, key, "And the roses?");
    runtime.away!(true);
    await settle();
    release();
    await expect(sending).resolves.toEqual(
      expect.objectContaining({ messageId: expect.any(String) }),
    );
    await vi.waitFor(() => expect(sentAs(runtime, key, "And the roses?")).toBe(1));
  });

  it("keeps the socket open until it is answered, and then closes it", async () => {
    const { runtime, key, phone } = await ready();
    const { sending } = await sendHeld(runtime, key, "And the roses?");
    runtime.away!(true);
    await settle();
    expect(runtime.client.state.connection.status).toBe("connected");
    expect(await connectedOnEngine(phone)).toBe(true);
    release();
    await sending;
    await vi.waitFor(() => expect(runtime.client.state.connection.status).toBe("disconnected"));
    await vi.waitFor(async () => expect(await connectedOnEngine(phone)).toBe(false));
  });

  it("is not closed under when the app comes back before the answer", async () => {
    const { runtime, key } = await ready();
    const opened = host.opened.length;
    const { sending } = await sendHeld(runtime, key, "And the roses?");
    runtime.away!(true);
    await settle();
    runtime.away!(false);
    release();
    await sending;
    await settle();
    expect(runtime.client.state.connection.status).toBe("connected");
    expect(host.opened).toHaveLength(opened);
  });

  it("is answered when it starts a task and links another one", async () => {
    const { runtime, key, phone } = await ready();
    const botId = Object.entries(runtime.client.state.tasksByBot).find(([, tasks]) =>
      tasks.some((task) => task.key === key),
    )![0];
    // Its link is checked first, and other reads go on: only the creation's own answer is held.
    host.holdFrom = "task.create";
    const creating = runtime.send({
      type: "createTask",
      botId,
      text: "Compare it with this",
      label: null,
      linkKeys: [key],
    });
    await vi.waitFor(() => expect(host.held).not.toBeNull());
    runtime.away!(true);
    await settle();
    expect(runtime.client.state.connection.status).toBe("connected");
    expect(await connectedOnEngine(phone)).toBe(true);
    release();
    await expect(creating).resolves.toEqual(expect.objectContaining({ key: expect.any(String) }));
    await vi.waitFor(() => expect(runtime.client.state.connection.status).toBe("disconnected"));
  });

  it("still unanswered when the app has waited its time is sent once when it comes back", async () => {
    const { AWAY_MS } = await import("../src/runtime.ts");
    const { runtime, key } = await ready();
    const { sending } = await sendHeld(runtime, key, "And the roses?");
    runtime.away!(true);
    await vi.waitFor(() => expect(runtime.client.state.connection.status).toBe("disconnected"), {
      timeout: AWAY_MS + 2_000,
    });
    // The engine's answer to the socket that closed is lost with it.
    host.held = null;
    runtime.away!(false);
    await expect(sending).resolves.toEqual(
      expect.objectContaining({ messageId: expect.any(String) }),
    );
    await whenState(
      runtime.client.store,
      (state) => state.transcripts[key]?.runs[1]?.state === "completed",
    );
    await settle();
    expect(sentAs(runtime, key, "And the roses?")).toBe(1);
  }, 20_000);

  /** Sends a message with a file, as the chat does. */
  const sendFile = (runtime: Runtime, key: string) => {
    const draft = runtime.drafts.place(runtime.client.state.connection, key).key;
    const file = { uri: "file:///leak.txt", name: "leak.txt", mimeType: "text/plain", bytes: 2 };
    runtime.attached.add(draft, [file]);
    const sending = runtime.attached.send(draft, (attachmentIds) =>
      runtime.send({ type: "sendMessage", key, text: "The leak", mode: "auto", attachmentIds }),
    );
    sending.catch(() => {});
    return sending;
  };

  it("#8487: with its file still going up when iOS stops the app, is sent once when it comes back", async () => {
    const { AWAY_MS } = await import("../src/runtime.ts");
    const { runtime, key } = await ready();
    host.holdFrom = "file.put.piece";
    const sending = sendFile(runtime, key);
    await vi.waitFor(() => expect(host.held).not.toBeNull());
    runtime.away!(true);
    // iOS stops the app's timers with it: the time passes, and nothing here runs.
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + AWAY_MS);
    runtime.away!(false);
    clock.mockRestore();
    host.held = null;
    await expect(sending).resolves.toMatchObject({ messageId: expect.any(String) });
    await settle();
    expect(sentAs(runtime, key, "The leak")).toBe(1);
  });

  it("#8487: with its file still being read, goes before the app closes its connection", async () => {
    const { runtime, key } = await ready();
    let read!: () => void;
    host.reading = new Promise((resolve) => (read = resolve));
    const sending = sendFile(runtime, key);
    runtime.away!(true);
    await settle();
    expect(runtime.client.state.connection.status).toBe("connected");
    read();
    await expect(sending).resolves.toMatchObject({ messageId: expect.any(String) });
    await vi.waitFor(() => expect(runtime.client.state.connection.status).toBe("disconnected"));
  });
});

describe("the sender a build names", () => {
  const device = (simulator: boolean, standIn?: string) => ({
    isSimulator: () => simulator,
    simulatorEnvironment: () => standIn,
  });

  it("is an https address, or a Simulator check's stand-in on loopback; else there is none", () => {
    expect(pushSender("https://push.example/v1", device(false))).toBe("https://push.example/v1");
    expect(pushSender(undefined, device(false))).toBeNull();
    expect(pushSender("http://push.example", device(false))).toBeNull();
    expect(pushSender(undefined, device(false, "http://127.0.0.1:9"))).toBeNull();
    expect(pushSender(undefined, device(true, "http://127.0.0.1:9"))).toBe("http://127.0.0.1:9");
    expect(pushSender(undefined, device(true, "http://192.0.2.1:9"))).toBeNull();
  });
});

describe("the APNs environment a token is for", () => {
  const on = (simulator: boolean) => ({ isSimulator: () => simulator });

  it("is the profile's, else production on a phone, as in a TestFlight build, and development in the Simulator", () => {
    expect(apnsEnvironment("development", on(false))).toBe("development");
    expect(apnsEnvironment("production", on(true))).toBe("production");
    expect(apnsEnvironment(null, on(false))).toBe("production");
    expect(apnsEnvironment(null, on(true))).toBe("development");
  });
});

it("#3718: the iPhone screens use the installed app’s version", async () => {
  vi.doMock("expo-notifications", () => ({}));
  try {
    const { APP_VERSION } = await vi.importActual<{ APP_VERSION: string }>("../src/host/index.ts");
    expect(APP_VERSION).toBe("0.2.42");
  } finally {
    vi.doUnmock("expo-notifications");
  }
});

async function openedFiles() {
  vi.resetModules();
  const inbox = "file:///app/Documents/Inbox";
  host.pending.length = 0;
  let deliver!: () => void;
  vi.doMock("expo-notifications", () => ({}));
  vi.doMock("react-native", () => ({
    Settings: { get: () => undefined, set: vi.fn() },
    Linking: {
      addEventListener: (_: "url", listener: typeof deliver) => {
        deliver = listener;
        return { remove: vi.fn() };
      },
    },
  }));
  const copies = new Set<string>();
  vi.doMock("expo-file-system", () => ({
    Directory: class {
      uri: string;
      constructor(parent: { uri: string }, ...names: string[]) {
        this.uri = [parent.uri, ...names].join("/");
      }
      create() {}
    },
    Paths: {
      document: { parentDirectory: { uri: "file:///app/" } },
      cache: { uri: "file:///cache", parentDirectory: { uri: "file:///library" } },
    },
    File: class {
      size = 120;
      uri: string;
      constructor(at: string | { uri: string }, name?: string) {
        this.uri = typeof at === "string" ? at : `${at.uri}/${name}`;
      }
      get exists() {
        return copies.has(this.uri);
      }
      moveSync(to: { uri: string }) {
        copies.delete(this.uri);
        copies.add(to.uri);
      }
      delete() {
        copies.delete(this.uri);
      }
    },
  }));
  onTestFinished(() => {
    vi.doUnmock("expo-notifications");
    vi.doUnmock("react-native");
    vi.doUnmock("expo-file-system");
  });
  const { createIosHost, whenFileCanOpen } = await vi.importActual<{
    createIosHost(): IosHost;
    whenFileCanOpen(open: () => void): () => void;
  }>("../src/host/index.ts");
  const enqueue = (name: string) => {
    const file = { id: randomUUID(), uri: `${inbox}/${name}` };
    copies.add(file.uri);
    host.pending.push(file);
    return file;
  };
  return {
    createIosHost,
    whenFileCanOpen,
    enqueue,
    pending: host.pending,
    copies,
    deliver: () => deliver(),
  };
}

it("#6036: a file that launched the app goes to the first listener alone, then each file opened while it runs", async () => {
  const { createIosHost, enqueue, pending, deliver } = await openedFiles();
  const ios = createIosHost();
  const first = vi.fn();
  const wren = enqueue("wren.clawtrate-bot.json");
  const stop = ios.opened(first);
  await Promise.resolve();
  expect(first).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ name: "wren.clawtrate-bot.json" }),
  );
  stop();
  const again = vi.fn();
  ios.opened(again);
  pending.push({ id: "link", uri: "https://example.invalid/otto" });
  deliver();
  const otto = enqueue("otto.clawtrate-bot.json");
  deliver();
  await Promise.resolve();
  expect(again).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ name: "otto.clawtrate-bot.json" }),
  );
  expect(pending).toEqual([wren, otto]);
  expect(first).toHaveBeenCalledTimes(1);
});

it("#8187: all files from successive deliveries before launch and repeated URL signals arrive once", async () => {
  const { createIosHost, enqueue, pending, deliver } = await openedFiles();
  const received = vi.fn();
  const files = ["first.pdf", "second.jpg", "third.txt", "fourth.png"];
  const waiting = files.slice(0, 3).map(enqueue);
  createIosHost().opened(received);
  deliver();
  waiting.push(enqueue(files[3]!));
  deliver();
  deliver();
  await Promise.resolve();
  expect(received.mock.calls.map(([file]) => file.name)).toEqual(files);
  expect(pending).toEqual(waiting);
});

it("#8325: a restart offers waiting files in order, skipping a missing copy and never repeating a cancelled one", async () => {
  const { createIosHost, enqueue, pending, copies, deliver } = await openedFiles();
  const waiting = ["one.pdf", "missing.pdf", "three.pdf"].map(enqueue);
  const received = vi.fn();
  const stop = createIosHost().opened(received);
  await Promise.resolve();
  stop();
  const [first, missing, last] = received.mock.calls.map(([file]) => file);
  copies.delete(missing.uri);
  const ios = createIosHost();
  const again = vi.fn();
  ios.opened(again);
  deliver();
  await Promise.resolve();
  expect(again.mock.calls).toEqual([[first], [last]]);
  expect(pending).toEqual([waiting[0], waiting[2]]);
  ios.pickers.remove(first.uri);
  expect(copies.has(first.uri)).toBe(false);
  expect(pending).toEqual([waiting[2]]);
  const next = createIosHost();
  const remaining = vi.fn();
  next.opened(remaining);
  await Promise.resolve();
  expect(remaining).toHaveBeenCalledExactlyOnceWith(last);
  next.pickers.remove(last.uri);
  expect(pending).toEqual([]);
  expect(copies.size).toBe(0);
});

it("#8325: forgetting clears a waiting file even when the phone couldn't ready its folder", async () => {
  const { createIosHost, enqueue, pending } = await openedFiles();
  const ios = createIosHost();
  const received = vi.fn();
  host.fullPhone = true;
  onTestFinished(() => {
    host.fullPhone = false;
  });
  enqueue("one.pdf");
  ios.opened(received);
  await Promise.resolve();
  expect(received).not.toHaveBeenCalled();
  expect(pending).toHaveLength(1);
  await ios.forgetOpened();
  expect(pending).toEqual([]);
});

it("#8325: forgetting clears both offered and unread deliveries, leaving a later unpaired file alone", async () => {
  const { createIosHost, enqueue, pending, copies, deliver } = await openedFiles();
  const ios = createIosHost();
  const received = vi.fn();
  enqueue("one.pdf");
  ios.opened(received);
  await Promise.resolve();
  enqueue("two.pdf");
  deliver();
  await ios.forgetOpened();
  expect(received).toHaveBeenCalledOnce();
  expect(pending).toEqual([]);
  expect(copies.size).toBe(0);
  const next = enqueue("next.pdf");
  deliver();
  await Promise.resolve();
  expect(pending).toEqual([next]);
  expect(received).toHaveBeenLastCalledWith(expect.objectContaining({ name: "next.pdf" }));
});

it("#8187: a native alert or action sheet delays the file and a cancelled wait stays cancelled", async () => {
  const { whenFileCanOpen } = await openedFiles();
  vi.useFakeTimers();
  try {
    host.canPresentFile.mockResolvedValueOnce(false).mockResolvedValueOnce(false);
    const old = vi.fn();
    const stop = whenFileCanOpen(old);
    const open = vi.fn();
    whenFileCanOpen(open);
    await Promise.resolve();
    expect(open).not.toHaveBeenCalled();
    stop();
    // Only as far as the next look: the engine's own timers here start themselves again.
    await vi.advanceTimersByTimeAsync(200);
    expect(old).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
