// Joining an engine by its link: the real engine in this process, its agent scripted, reached over
// a socket as the phone reaches it. The code is made by the engine's owner, as the computer's
// Clawtrate makes it; the phone keeps the session it is handed, starts on it again after a launch,
// shows the ended session without dialling again, and forgets it even when the revoke can't go.
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import type { ClawtrateState, KeyValueStore, WebSocketLike } from "@clawtrate/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { ScriptedAgent } from "../../../packages/agents/src/index.ts";
import {
  createEngineClient,
  DEVICE_SESSION_ENDED,
  type EngineClient,
  type EngineSocket,
} from "../../../packages/engine-client/src/index.ts";
import { startEngine, type Engine } from "../../../packages/engine/src/index.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { ENGINE_CODE_MS, engineCodes, forgetEngine, type EngineJoin } from "../src/engine-join.ts";
import { deviceNameFor, isEngineLink, parseEngineLink } from "../src/engine-link.ts";
import { createGatewayStore } from "../src/host/gateways.ts";
import { createEngineSessions, type EngineSession } from "../src/host/engine-session.ts";
import { createSecrets } from "../src/host/secrets.ts";
import type { IosHost } from "../src/host/index.ts";
import { codeProblemWords, SETUP_CODE_WORDS } from "../src/presentation/connect-words.ts";
import type { Runtime } from "../src/runtime.ts";
import { setupCodeSelection, type SetupCodes } from "../src/setup-code.ts";

/** What the app did through its host: each socket it opened, and the session it keeps. */
const host = vi.hoisted(() => ({
  opened: [] as string[],
  session: null as EngineSession | null,
}));

vi.mock("react-native", () => ({ Settings: { get: () => undefined, set: () => {} } }));
vi.mock("../src/host/index.ts", () => {
  const storage: KeyValueStore = {
    get: async () => null,
    set: async () => {},
    delete: async () => {},
  };
  const unused = () => {
    throw new Error("not on a gateway");
  };
  const iosHost: Partial<IosHost> = {
    host: {
      client: { displayName: "Clawtrate iPhone", version: "0.1.0", platform: "ios" },
      storage,
      createWebSocket: (url) => {
        host.opened.push(url);
        return new WebSocket(url) as unknown as WebSocketLike;
      },
      signer: { loadIdentity: unused, sign: unused },
      randomId: randomUUID,
    },
    gateways: createGatewayStore(storage),
    devGateway: null,
    devEngine: null,
    engineSessions: {
      read: () => host.session,
      save: async (session) => {
        host.session = session;
      },
      forget: async () => {
        host.session = null;
      },
    },
    deviceName: async () => "Ali's iPhone",
    simulator: true,
    secrets: { redact: (text) => text, excerpt: (text) => text } as IosHost["secrets"],
    installedBefore: false,
    markInstalled: () => {},
  };
  return { createIosHost: () => iosHost };
});

// Forgetting the computer starts the app on a gateway again, as a development build would not.
(globalThis as { __DEV__?: boolean }).__DEV__ = false;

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
    return `clawtrate://pair?host=${at}#code=${code}`;
  });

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
function codes(overrides: Partial<EngineJoin> = {}, gateway?: SetupCodes) {
  const joined: { host: string; id: string; token: string }[] = [];
  const setup = engineCodes(
    {
      open,
      deviceName: async () => "Ali's iPhone",
      loopback: true,
      joined: async (host, device) => void joined.push({ host, ...device }),
      ...overrides,
    },
    gateway,
  );
  return { setup, joined };
}

async function redeem(setup: SetupCodes, link: string) {
  const found = setup.inspect(link);
  if (!("review" in found)) throw new Error(`not a review: ${found.problem}`);
  return found.review.redeem();
}

/** A socket that opens, takes the hello, and drops before any answer. */
function droppingSocket(opens: boolean): EngineSocket {
  const socket: EngineSocket = {
    readyState: 0,
    send: () => void queueMicrotask(() => socket.onclose?.({ code: 1006, reason: "" } as never)),
    close: () => {},
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
  };
  queueMicrotask(() => {
    if (!opens) return socket.onclose?.({ code: 1006, reason: "" } as never);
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
    computer: { host: "Garden Mac", os: "macOS 27.0", arch: "arm64" },
  });
  at = `127.0.0.1:${engine.port}`;
});

afterAll(async () => {
  await engine?.close();
});

describe("an engine's link", () => {
  it("is told from a gateway's setup code by its form, and read only whole", () => {
    const code = "ABCDEFGHIJKLMNOPQRST";
    expect(parseEngineLink(`clawtrate://pair?host=127.0.0.1:4410#code=${code}`)).toEqual({
      host: "127.0.0.1:4410",
      code,
      url: "ws://127.0.0.1:4410/ws",
      loopback: true,
    });
    expect(
      parseEngineLink(`clawtrate://pair?host=Devbox.example.ts.net:443#code=${code.toLowerCase()}`),
    ).toEqual({
      host: "devbox.example.ts.net:443",
      code,
      url: "wss://devbox.example.ts.net:443/ws",
      loopback: false,
    });
    for (const bad of [
      `clawtrate://pair?host=127.0.0.1:4410&code=${code}`, // no hash
      `clawtrate://pair?host=127.0.0.1:4410#code=`,
      `clawtrate://pair?host=127.0.0.1:4410#code=ABC`,
      `clawtrate://pair?host=127.0.0.1#code=${code}`, // no port
      `clawtrate://pair?host=127.0.0.1:99999#code=${code}`,
      `clawtrate://pair?host=evil.example/ws?x=:443#code=${code}`,
      `clawtrate://pair?host=a.example:443&host=b.example:443#code=${code}`,
      `clawtrate://pair#code=${code}`,
    ])
      expect(parseEngineLink(bad), bad).toBeNull();
    expect(isEngineLink("  CLAWTRATE://pair?host=x")).toBe(true);
    expect(isEngineLink("eyJ1cmwiOiJ3c3M6Ly9nYXRld2F5In0")).toBe(false);
  });

  it("hands a gateway's setup code to the gateway's own, and refuses one where there is none", () => {
    const inspect = vi.fn<SetupCodes["inspect"]>(() => ({ problem: "too-old" }));
    const { setup } = codes({}, { inspect, cancel: async () => {} });
    expect(setup.inspect("eyJ1cmwiOiJ3c3M6Ly9nYXRld2F5In0")).toEqual({ problem: "too-old" });
    expect(inspect).toHaveBeenCalledWith("eyJ1cmwiOiJ3c3M6Ly9nYXRld2F5In0");
    expect(codes().setup.inspect("eyJ1cmwiOiJ3c3M6Ly9nYXRld2F5In0")).toEqual({
      problem: "invalid",
    });
    expect(codes().setup.inspect("clawtrate://pair?host=x.example#code=A")).toEqual({
      problem: "invalid",
    });
    // On a device, loopback is the phone itself.
    expect(
      codes({ loopback: false }).setup.inspect(
        `clawtrate://pair?host=${"127.0.0.1:1"}#code=${"A".repeat(20)}`,
      ),
    ).toEqual({ problem: "unsafe-address" });
  });

  it("gives the engine the device's own name on one line, or iPhone", () => {
    expect(deviceNameFor("Ali's iPhone")).toBe("Ali's iPhone");
    expect(deviceNameFor("Ali's\niPhone")).toBe("Ali's iPhone");
    expect(deviceNameFor("x".repeat(70))).toBe("x".repeat(60));
    expect(deviceNameFor("")).toBe("iPhone");
    expect(deviceNameFor(" ​ ")).toBe("iPhone");
    expect(deviceNameFor(null)).toBe("iPhone");
  });
});

describe("joining an engine by its link", () => {
  it("keeps the session it is handed, and after a launch is let in by it at the same host", async () => {
    const link = await newLink();
    const { setup, joined } = codes();
    expect(await redeem(setup, link)).toBe("paired");
    expect(joined).toEqual([{ host: at, id: expect.any(String), token: expect.any(String) }]);
    host.session = joined[0]!;

    const { startRuntime, shownRuntime } = await import("../src/runtime.ts");
    const runtime: Runtime = startRuntime();
    try {
      expect(runtime.engine).toBe(true);
      expect(runtime.engineSession?.computer).toBe("127.0.0.1");
      await whenState(runtime.client.store, (state) => state.connection.status === "connected");
      // The engine says its computer's name; the host stands in for it until then.
      expect(runtime.client.state.connection.gatewayName).toBe("Garden Mac");
      expect(host.opened).toEqual([`ws://${at}/ws`]);
      const devices = await asOwner((owner) => owner.read("devices.list", {}));
      expect(devices).toEqual([
        expect.objectContaining({ id: joined[0]!.id, name: "Ali's iPhone" }),
      ]);

      // The owner removes it: the phone says so once and dials no more.
      await asOwner((owner) => owner.call("device.revoke", { deviceId: joined[0]!.id }));
      const ended = await whenState(runtime.client.store, (state) => state.connection.error);
      expect(ended.code).toBe(DEVICE_SESSION_ENDED);
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      expect(host.opened).toHaveLength(1);
      expect(runtime.client.state.connection.status).toBe("error");

      // Forget lets go of it with the engine out of reach.
      await runtime.engineSession!.forget();
      expect(host.session).toBeNull();
      const after = shownRuntime.get();
      expect(after).not.toBe(runtime);
      expect(after.engine).toBeUndefined();
      after.client.stop();
    } finally {
      runtime.client.stop();
    }
  });

  it("says a used code couldn't be used, and a code held past its life has expired", async () => {
    const link = await newLink();
    expect(await redeem(codes().setup, link)).toBe("paired");
    const again = await redeem(codes().setup, link);
    expect(again).toBe("code-refused");
    expect(codeProblemWords(again as "code-refused", at)).toBe(
      "This code couldn't be used. It may have been used already. Make a new one in Clawtrate on your computer.",
    );

    const found = codes().setup.inspect(await newLink());
    if (!("review" in found)) throw new Error("not a review");
    const selection = setupCodeSelection();
    selection.choose(found.review);
    expect(selection.take(Date.now() + ENGINE_CODE_MS + 1)).toEqual({ problem: "expired" });
    expect(codeProblemWords("expired", at)).toBe(
      "This code has expired. Make a new one in Clawtrate on your computer.",
    );
  });

  it("says a code went and the connection dropped, or the engine wasn't reached, without dialling again", async () => {
    const link = `clawtrate://pair?host=${at}#code=${"A".repeat(20)}`;
    let dials = 0;
    const dropped = codes({ open: () => (dials++, droppingSocket(true)) });
    expect(await redeem(dropped.setup, link)).toBe("join-dropped");
    expect(codeProblemWords("join-dropped", at)).toBe(
      "The connection dropped while joining, and a code works only once. Make a new one in Clawtrate on your computer.",
    );
    const unreached = codes({ open: () => (dials++, droppingSocket(false)) });
    expect(await redeem(unreached.setup, link)).toBe("unreachable");
    expect(codeProblemWords("unreachable", at)).toBe(`Could not reach ${at} from your iPhone.`);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(dials).toBe(2);
    // A gateway's setup code keeps its own words.
    expect(codeProblemWords("unreachable")).toBe(SETUP_CODE_WORDS.problems.unreachable);
    expect(dropped.joined).toEqual([]);
  });
});

describe("the session in the Keychain", () => {
  it("is one item of this device's, read at launch, scrubbed wherever it would show", async () => {
    const items = new Map<string, string>();
    const keychain = {
      getItem: (key: string) => items.get(key) ?? null,
      setItemAsync: async (key: string, value: string) => void items.set(key, value),
      deleteItemAsync: async (key: string) => void items.delete(key),
    };
    const secrets = createSecrets();
    const sessions = createEngineSessions(keychain, 7, secrets.learn);
    expect(sessions.read()).toBeNull();
    const session = { host: at, id: "device-1", token: randomBytes(32).toString("base64url") };
    await sessions.save(session);
    expect([...items.keys()]).toHaveLength(1);
    expect(sessions.read()).toEqual(session);
    expect(secrets.redact(`refused ${session.token}`)).toBe("refused •••");
    items.set([...items.keys()][0]!, "{not json");
    expect(sessions.read()).toBeNull();
    await sessions.forget();
    expect(items.size).toBe(0);
  });
});

describe("forgetting the computer", () => {
  it("drops the session even when the revoke fails", async () => {
    const stopped = vi.fn();
    let dropped = 0;
    await forgetEngine(
      {
        state: { connection: { status: "connected" } } as ClawtrateState,
        call: async () => {
          throw new Error("No such device.");
        },
        stop: stopped,
      },
      "device-1",
      async () => void (dropped += 1),
    );
    expect(dropped).toBe(1);
    await vi.waitFor(() => expect(stopped).toHaveBeenCalledTimes(1));
  });

  it("asks the engine to revoke its own id when it can reach it", async () => {
    const call = vi.fn(async () => null);
    const stopped = vi.fn();
    await forgetEngine(
      { state: { connection: { status: "connected" } } as ClawtrateState, call, stop: stopped },
      "device-1",
      async () => {},
    );
    expect(call).toHaveBeenCalledWith("device.revoke", { deviceId: "device-1" });
    await vi.waitFor(() => expect(stopped).toHaveBeenCalledTimes(1));
  });
});
