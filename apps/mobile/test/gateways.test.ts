import {
  ClawtrateClient,
  createBridgeSession,
  GATEWAY_NAMES_KEY,
  GATEWAY_SWITCH_WAITING,
  INTERACTIVE_SCOPES,
  randomId,
  toBase64,
  utf8Bytes,
  validateGatewayUrl,
  type Task,
} from "@clawtrate/core";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { desktopSignInKey, desktopSignIns } from "../../../packages/core/src/desktop.ts";
import {
  helloOk,
  deferred,
  memoryStorage,
  testHost,
  sleep,
  tokenKey,
  until,
} from "../../../packages/core/test/fake-gateway.ts";
import {
  phoneStorage,
  QuietGateway,
  URL_A,
  URL_B,
} from "../../../packages/core/test/quiet-gateway.ts";
import { createArrangements } from "../src/arrangements.ts";
import { PHONE_CLIENT } from "../src/client-options.ts";
import { createDrafts, DRAFTS_KEY, MAX_DRAFTS } from "../src/drafts.ts";
import { manageGateways } from "../src/gateways.ts";
import {
  createGatewayStore,
  GATEWAYS_KEY,
  GATEWAY_LIMIT,
  MAX_GATEWAYS,
  savedConnectAddress,
} from "../src/host/gateways.ts";
import { SETUP_CODE_WORDS } from "../src/presentation/connect-words.ts";
import { createSetupCodes } from "../src/setup-code.ts";
import { createReadsForget, loadReads, readTask, saveReads } from "../src/reads.ts";

const connection = (url: string, token: string | null = null) => JSON.stringify({ url, token });
const saved = (gatewayUrl: string, gatewayId = gatewayUrl) => ({
  gatewayUrl,
  gatewayId,
  gatewayName: null,
});
const KEY = "agent:pip:main";
const SETUP_ADDRESS = "wss://setup.example.test";

function codeFor(url = SETUP_ADDRESS) {
  const bootstrapToken = randomId();
  const encoded = toBase64(
    utf8Bytes(JSON.stringify({ url, bootstrapToken, expiresAtMs: Date.now() + 60_000 })),
  )
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return { encoded, bootstrapToken };
}

function reviewCode(codes: ReturnType<typeof createSetupCodes>, value: string) {
  const inspected = codes.inspect(value);
  if ("problem" in inspected) throw new Error("Expected a code review");
  return inspected.review;
}

async function paired(store: ReturnType<typeof createGatewayStore>, url: string, id?: string) {
  await store.storage.set("connection", connection(url));
  await store.confirm(saved(url, id));
}

describe("iPhone gateways", () => {
  it("F-526: names and clears while disconnected, keeps each address through relaunch, and sends no rename", async () => {
    const keychain = phoneStorage();
    const a = new QuietGateway("first");
    const b = new QuietGateway("second");
    const start = async () => {
      const store = createGatewayStore(keychain);
      const client = new ClawtrateClient(
        {
          ...testHost(a.fake, keychain),
          storage: store.storage,
          createWebSocket: (url) => (url === URL_A ? a : b).fake.createWebSocket(url),
        },
        PHONE_CLIENT,
      );
      const gateways = manageGateways(
        store,
        client,
        true,
        () => {},
        async () => {},
      );
      client.store.subscribe(gateways.observe);
      onTestFinished(() => client.stop());
      await gateways.start();
      return { store, client, gateways, session: createBridgeSession(client) };
    };
    const first = await start();
    await until(() => first.client.state.connection.paired);
    await first.client.connect({ url: URL_B });
    await until(() => first.store.entries().length === 2);
    await first.client.suspend();
    const received = b.fake.requests.length;
    await first.session.apply({ type: "nameGateway", gatewayUrl: URL_B, name: "Second studio" });
    expect(b.fake.requests).toHaveLength(received);
    expect(first.store.entries()).toEqual([
      { url: URL_A, name: null },
      { url: URL_B, name: "Second studio" },
    ]);
    first.client.stop();

    const again = await start();
    expect(again.client.state.connection).toMatchObject({
      status: "disconnected",
      gatewayUrl: URL_B,
      gatewayName: "Second studio",
    });
    await again.gateways.choose(URL_A);
    await until(() => again.client.state.connection.status === "connected");
    expect(again.client.state.connection.gatewayName).toBeNull();
    expect(again.store.entries()[1]?.name).toBe("Second studio");
    await again.session.apply({ type: "nameGateway", gatewayUrl: URL_A, name: "First studio" });
    await again.gateways.choose(URL_B);
    await until(() => again.client.state.connection.status === "connected");
    expect(again.client.state.connection.gatewayName).toBe("Second studio");
    await again.client.suspend();
    await again.session.apply({ type: "nameGateway", gatewayUrl: URL_B, name: "   " });
    again.client.stop();

    const cleared = await start();
    expect(cleared.store.entries()).toEqual([
      { url: URL_A, name: "First studio" },
      { url: URL_B, name: null },
    ]);
    expect(cleared.client.state.connection.gatewayName).toBeNull();
    expect([...keychain.data.values()].join(" ")).not.toContain("Second studio");
    for (const gateway of [a.fake, b.fake]) {
      expect(JSON.stringify([gateway.connects, gateway.requests])).not.toMatch(
        /First studio|Second studio|nameGateway/,
      );
    }
  });

  it("F-526: saved rows use core's address key and ignore an older name read that finishes late", async () => {
    const base = "wss://studio.example.test/print";
    const urls = [base, base + "/?tenant=one", base + "/next"];
    const keychain = memoryStorage();
    const store = createGatewayStore(keychain);
    await store.load();
    for (const url of urls) await paired(store, url);
    const older = deferred<string | null>();
    const get = vi.spyOn(keychain, "get").mockReturnValueOnce(older.promise);
    const reading = store.storage.get(GATEWAY_NAMES_KEY);
    await store.storage.set(GATEWAY_NAMES_KEY, JSON.stringify([[base, "Print studio"]]));
    older.resolve(null);
    await reading;
    get.mockRestore();
    expect(store.entries().map(({ name }) => name)).toEqual(["Print studio", "Print studio", null]);
    const set = vi.spyOn(keychain, "set").mockRejectedValueOnce(new Error("locked"));
    await expect(store.storage.set(GATEWAY_NAMES_KEY, "[]")).rejects.toThrow("locked");
    set.mockRestore();
    expect(store.entries()[0]?.name).toBe("Print studio");
  });

  it("F-230: migrates the single saved record and starts on the last paired choice", async () => {
    const keychain = memoryStorage({ connection: connection(URL_A, "original") });
    const store = createGatewayStore(keychain);
    await store.load();
    expect(store.entries()).toEqual([{ url: URL_A, name: null }]);
    expect(keychain.data.get("connection")).toBe(connection(URL_A, "original"));
    expect(keychain.data.has(GATEWAYS_KEY)).toBe(true);

    await store.storage.set("connection", connection(URL_B, "new"));
    expect(store.entries().map((entry) => entry.url)).toEqual([URL_A]);
    const interrupted = createGatewayStore(keychain);
    await interrupted.load();
    expect(await interrupted.storage.get("connection")).toBe(connection(URL_A, "original"));

    await store.confirm(saved(URL_B));
    expect(keychain.data.get("connection")).toBe(connection(URL_B, "new"));
    await store.storage.set("connection", connection(URL_A, "original"));
    expect(keychain.data.get("connection")).toBe(connection(URL_A, "original"));
    await store.storage.set("connection", connection(URL_B, "new"));
    const relaunched = createGatewayStore(keychain);
    await relaunched.load();
    expect(relaunched.entries().map((entry) => entry.url)).toEqual([URL_A, URL_B]);
    expect(await relaunched.storage.get("connection")).toBe(connection(URL_B, "new"));
  });

  it("F-230 F-389 F-507: code pairing selects and saves the gateway across launches", async () => {
    const a = new QuietGateway("gw-a");
    const b = new QuietGateway("gw-b");
    b.fake.connectReply = () => ({
      ok: true,
      payload: helloOk([...INTERACTIVE_SCOPES], "b-device-token"),
    });
    const original = connection(URL_A);
    const keychain = memoryStorage({ connection: original });
    const store = createGatewayStore(keychain);
    const client = new ClawtrateClient(
      {
        ...testHost(a.fake, keychain),
        storage: store.storage,
        secureCredentials: async () => true,
      },
      PHONE_CLIENT,
    );
    onTestFinished(() => client.stop());
    const installed = vi.fn();
    const gateways = manageGateways(store, client, false, installed, async () => {});
    client.store.subscribe(gateways.observe);
    await gateways.start();

    const codes = createSetupCodes(
      client,
      b.fake.createWebSocket,
      installed,
      gateways.prepareSetup,
    );
    const { encoded, bootstrapToken } = codeFor();
    expect(await reviewCode(codes, encoded).redeem()).toBe("paired");
    await until(() => store.entries().length === 2);
    expect(client.state.connection).toMatchObject({
      gatewayUrl: SETUP_ADDRESS,
      status: "connected",
      paired: true,
    });
    expect(installed).toHaveBeenCalledOnce();
    expect(keychain.data.get("connection")).toMatch(SETUP_ADDRESS);
    expect(keychain.data.get(tokenKey(SETUP_ADDRESS))).toContain("b-device-token");
    expect([...keychain.data.values()].join(" ")).not.toContain(bootstrapToken);
    const relaunched = createGatewayStore(keychain);
    await relaunched.load();
    expect(relaunched.entries().map(({ url }) => url)).toEqual([URL_A, SETUP_ADDRESS]);
    expect(relaunched.settings(URL_A)).toEqual(JSON.parse(original));
    expect(await relaunched.storage.get("connection")).toEqual(keychain.data.get("connection"));
  });

  it("F-230 F-507: the ninth gateway gets the same limit before opening a code socket", async () => {
    const a = new QuietGateway("gw-a");
    const keychain = memoryStorage();
    const store = createGatewayStore(keychain);
    const client = new ClawtrateClient(
      {
        ...testHost(a.fake, keychain),
        storage: store.storage,
        secureCredentials: async () => true,
      },
      PHONE_CLIENT,
    );
    onTestFinished(() => client.stop());
    for (let i = 0; i < MAX_GATEWAYS; i++) await paired(store, `wss://gateway-${i}.example.test`);
    const gateways = manageGateways(
      store,
      client,
      false,
      () => {},
      async () => {},
    );
    await gateways.start();
    const installed = vi.fn();
    const dial = vi.fn(a.fake.createWebSocket);
    const codes = createSetupCodes(client, dial, installed, gateways.prepareSetup);
    const { encoded } = codeFor();
    const before = [...keychain.data];
    expect(await reviewCode(codes, encoded).redeem()).toBe("gateway-limit");
    expect(SETUP_CODE_WORDS.problems["gateway-limit"]).toBe(GATEWAY_LIMIT);
    expect(dial).not.toHaveBeenCalled();
    expect(installed).not.toHaveBeenCalled();
    expect([...keychain.data]).toEqual(before);
  });

  it("F-230: refuses a ninth gateway before replacing the current record", async () => {
    const store = createGatewayStore(memoryStorage());
    await store.load();
    const address = (i: number) => `wss://gateway-${i}.example.test`;
    for (let i = 0; i < MAX_GATEWAYS; i++) await paired(store, address(i));
    await expect(
      store.storage.set("connection", connection(address(MAX_GATEWAYS))),
    ).rejects.toThrow("up to 8");
    expect(store.entries()).toHaveLength(8);
    expect(await store.storage.get("connection")).toBe(connection(address(7)));
  });

  it("F-230: retries an unreadable catalog and preserves the legacy record until migration lands", async () => {
    const keychain = memoryStorage({ connection: connection(URL_A) });
    const store = createGatewayStore(keychain);
    const set = keychain.set.bind(keychain);
    keychain.set = async () => {
      throw new Error("Locked");
    };
    await store.load();
    expect(store.writable()).toBe(false);
    expect(await store.storage.get("connection")).toBe(connection(URL_A));
    expect(keychain.data.get("connection")).toBe(connection(URL_A));
    keychain.set = set;
    const retry = createGatewayStore(keychain);
    await retry.load();
    expect(retry.writable()).toBe(true);
    expect(retry.entries().map((entry) => entry.url)).toEqual([URL_A]);
  });

  it("F-230: keeps the legacy record when a catalog write silently does nothing", async () => {
    const old = connection(URL_A, "original");
    const keychain = memoryStorage({ connection: old });
    const set = keychain.set;
    keychain.set = async () => {};
    const fallback = createGatewayStore(keychain);
    await fallback.load();
    expect(fallback.writable()).toBe(false);
    expect(await fallback.storage.get("connection")).toBe(old);
    expect(keychain.data.get("connection")).toBe(old);
    keychain.set = set;
    const retry = createGatewayStore(keychain);
    await retry.load();
    expect(await retry.storage.get("connection")).toBe(old);
    expect(retry.writable()).toBe(true);
    expect(keychain.data.get("connection")).toBe(old);
  });

  it("F-230: retries a partial catalog write from the intact legacy record", async () => {
    const old = connection(URL_A, "original");
    const keychain = memoryStorage({ connection: old });
    const set = keychain.set;
    keychain.set = async (key, value) => set(key, value.slice(0, 12));
    const fallback = createGatewayStore(keychain);
    await fallback.load();
    expect(fallback.writable()).toBe(false);
    expect(await fallback.storage.get("connection")).toBe(old);
    expect(keychain.data.get("connection")).toBe(old);
    expect(keychain.data.has(GATEWAYS_KEY)).toBe(true);
    keychain.set = set;
    const retry = createGatewayStore(keychain);
    await retry.load();
    expect(await retry.storage.get("connection")).toBe(old);
    expect(retry.writable()).toBe(true);
    expect(keychain.data.get("connection")).toBe(old);
  });

  it("F-230: reads locked drafts again on startup retry before committing edits", async () => {
    const first = `gw-a|${KEY}`;
    const second = `gw-b|${KEY}`;
    const original = JSON.stringify({ drafts: { [first]: "Kept before launch" } });
    const keychain = memoryStorage({ connection: connection(URL_A), [DRAFTS_KEY]: original });
    const get = keychain.get;
    let locked = true;
    keychain.get = async (key) => {
      if (locked) throw new Error("Locked");
      return get(key);
    };
    const store = createGatewayStore(keychain);
    const client = new ClawtrateClient(
      { ...testHost(new QuietGateway("gw-a").fake, keychain), storage: store.storage },
      PHONE_CLIENT,
    );
    const drafts = createDrafts(store.storage, client.store);
    const gateways = manageGateways(
      store,
      client,
      false,
      () => {},
      async () => {},
      drafts.reload,
    );
    try {
      await drafts.ready;
      expect(await gateways.start()).toBe(false);
      expect(gateways.status().problem).toBe("load");
      drafts.set(second, "Typed before retry");
      expect(keychain.data.get(DRAFTS_KEY)).toBe(original);
      locked = false;
      expect(await gateways.retry()).toBe(true);
      expect(drafts.get(first)).toBe("Kept before launch");
      await until(() => keychain.data.get(DRAFTS_KEY)?.includes("Typed before retry") ?? false);
      const reopened = createDrafts(keychain);
      await reopened.ready;
      expect(reopened.get(first)).toBe("Kept before launch");
      expect(reopened.get(second)).toBe("Typed before retry");
    } finally {
      client.stop();
    }
  });

  it("F-389: a saved address reopens at the same path or query, including a trailing slash", () => {
    for (const typed of [
      "wss://gateway.example.test/",
      "wss://gateway.example.test/path//",
      "wss://gateway.example.test/path?access=//",
    ]) {
      const stored = validateGatewayUrl(typed);
      expect(validateGatewayUrl(savedConnectAddress(stored))).toBe(stored);
    }
  });

  it("F-389: closes the old socket before dialing and only uses the selected address's pairing", async () => {
    const a = new QuietGateway("gw-a");
    const b = new QuietGateway("gw-b");
    a.fake.connectReply = () => ({
      ok: true,
      payload: helloOk(["operator.read"], "a-device-token"),
    });
    b.fake.connectReply = () => ({
      ok: true,
      payload: helloOk(["operator.read"], "b-device-token"),
    });
    a.fake.handlers["agents.list"] = () => ({ agents: [{ id: "one" }] });
    b.fake.handlers["agents.list"] = () => ({ agents: [{ id: "two" }] });
    const keychain = memoryStorage({
      connection: connection(URL_A),
      [tokenKey(URL_A)]: JSON.stringify({ token: "a-device-token", scopes: ["operator.read"] }),
    });
    const store = createGatewayStore(keychain);
    const client = new ClawtrateClient(
      {
        ...testHost(a.fake, keychain),
        storage: store.storage,
        createWebSocket(url) {
          expect([...a.fake.sockets, ...b.fake.sockets].every((s) => s.readyState === 3)).toBe(
            true,
          );
          return (url === URL_A ? a : b).fake.createWebSocket(url);
        },
      },
      PHONE_CLIENT,
    );
    const erased: string[] = [];
    const gateways = manageGateways(
      store,
      client,
      true,
      () => {},
      async (id) => {
        erased.push(id);
      },
    );
    const mixed: string[] = [];
    const carriedIdentity: string[] = [];
    let target = client.state.connection.target;
    client.store.subscribe(() => {
      gateways.observe();
      const { connection, bots } = client.state;
      if (connection.target !== target && connection.gatewayId !== null)
        carriedIdentity.push(connection.gatewayId);
      target = connection.target;
      if (connection.gatewayUrl === URL_B && bots.some((bot) => bot.id === "one"))
        mixed.push("A's bot on B");
    });
    try {
      await gateways.start();
      await until(
        () =>
          client.state.connection.gatewayId === "gw-a" &&
          client.state.bots.some((bot) => bot.id === "one"),
      );
      await client.connect({ url: URL_B, token: "b-bootstrap" });
      await until(
        () =>
          client.state.connection.gatewayId === "gw-b" &&
          client.state.bots.some((bot) => bot.id === "two"),
      );
      expect(client.state.bots.map((bot) => bot.id)).toEqual(["two"]);
      expect(mixed).toEqual([]);
      expect(carriedIdentity).toEqual([]);
      await until(() => store.entries().length === 2);
      await gateways.choose(URL_A);
      await until(() => client.state.connection.gatewayId === "gw-a");
      expect(a.fake.connects.at(-1)).toMatchObject({ auth: { deviceToken: "a-device-token" } });
      await gateways.choose(URL_B);
      await until(() => client.state.connection.gatewayId === "gw-b");
      expect(b.fake.connects.at(-1)).toMatchObject({ auth: { deviceToken: "b-device-token" } });
      const deviceId = client.state.connection.deviceId;
      expect(await gateways.remove(URL_B)).toBe(true);
      await until(() => client.state.connection.gatewayId === "gw-a");
      expect(erased).toEqual(["gw-b"]);
      expect(keychain.data.has(tokenKey(URL_B))).toBe(false);
      expect(keychain.data.has(tokenKey(URL_A))).toBe(true);
      expect(client.state.connection.deviceId).toBe(deviceId);
      expect(store.entries().map((entry) => entry.url)).toEqual([URL_A]);
    } finally {
      client.stop();
    }
  });

  it("F-389: a waiting message and its files block switching and stay on their gateway", async () => {
    const a = new QuietGateway("gw-a");
    const b = new QuietGateway("gw-b");
    const keychain = memoryStorage({ connection: connection(URL_A) });
    const store = createGatewayStore(keychain);
    const client = new ClawtrateClient(
      {
        ...testHost(a.fake, keychain),
        storage: store.storage,
        secureCredentials: async () => true,
        createWebSocket: (url) => (url === URL_A ? a : b).fake.createWebSocket(url),
      },
      PHONE_CLIENT,
    );
    const gateways = manageGateways(
      store,
      client,
      true,
      () => {},
      async () => {},
    );
    client.store.subscribe(gateways.observe);
    try {
      await store.load();
      await paired(store, URL_B, "gw-b");
      await paired(store, URL_A, "gw-a");
      await gateways.start();
      await until(() => client.state.connection.gatewayId === "gw-a");
      client.openSession(KEY);
      const files = [
        { type: "file", fileName: "notes.txt", mimeType: "text/plain", content: "YQ==" },
      ];
      const messageId = client.sendMessage(KEY, "Waiting on A", { attachments: files });
      client.store.update((state) => {
        const task = state.transcripts[KEY]!;
        return {
          ...state,
          transcripts: {
            ...state.transcripts,
            [KEY]: {
              ...task,
              outbox: task.outbox.map((item) =>
                item.id === messageId ? { ...item, status: "queued" } : item,
              ),
            },
          },
        };
      });

      expect(await gateways.remove(URL_A, false)).toBe(false);
      expect(gateways.status().problem).toBe("waiting");
      expect(await gateways.choose(URL_B)).toBe(false);
      expect(gateways.status().problem).toBe("waiting");
      await expect(client.connect({ url: URL_B })).rejects.toThrow(GATEWAY_SWITCH_WAITING);
      expect(client.state.connection.gatewayUrl).toBe(URL_A);
      expect(a.fake.sockets.some((socket) => socket.readyState === 1)).toBe(true);
      expect(b.fake.sockets).toHaveLength(0);
      expect(client.peekTakeBack(KEY, messageId)).toEqual({
        text: "Waiting on A",
        attachments: files,
      });
      const installed = vi.fn();
      const secure = new QuietGateway("setup-gateway");
      secure.fake.connectReply = () => ({
        ok: false,
        error: {
          code: "INVALID_REQUEST",
          message: "Setup response",
          details: { code: "AUTH_BOOTSTRAP_TOKEN_INVALID" },
        },
      });
      const codes = createSetupCodes(
        client,
        secure.fake.createWebSocket,
        installed,
        gateways.prepareSetup,
      );
      const { encoded } = codeFor();
      const before = [...keychain.data];
      expect(await reviewCode(codes, encoded).redeem()).toBe("switch-waiting");
      expect(SETUP_CODE_WORDS.problems["switch-waiting"]).toBe(GATEWAY_SWITCH_WAITING);
      expect(secure.fake.sockets).toHaveLength(0);
      expect([...keychain.data]).toEqual(before);
      expect(client.state.connection.gatewayUrl).toBe(URL_A);
      expect(installed).not.toHaveBeenCalled();

      client.takeBack(KEY, messageId);
      // A new review of the same code can redeem it once the waiting message is gone.
      expect(await reviewCode(codes, encoded).redeem()).toBe("code-refused");
      expect(secure.fake.connects).toHaveLength(1);
      await codes.cancel();
      const writing = deferred<void>();
      const release = deferred<void>();
      const set = keychain.set;
      keychain.set = async (key, value) => {
        if (key === GATEWAYS_KEY) {
          writing.resolve();
          await release.promise;
        }
        await set(key, value);
      };
      const retry = gateways.retry();
      await writing.promise;
      try {
        expect(() => client.sendMessage(KEY, "File read finished while switching")).toThrow(
          "Wait for the current gateway change",
        );
      } finally {
        release.resolve();
      }
      expect(await retry).toBe(true);
      await until(() => client.state.connection.gatewayId === "gw-b");
    } finally {
      client.stop();
    }
  });

  it("F-390: preserves the other address's data when both reach the same gateway", async () => {
    const store = createGatewayStore(memoryStorage());
    await store.load();
    await paired(store, URL_A, "same");
    await paired(store, URL_B, "same");
    expect(store.identitiesToErase(URL_A)).toEqual([]);
    await store.remove(URL_A);
    expect(store.identitiesToErase(URL_B)).toEqual(["same"]);
  });

  it("F-390: keeps local data while another saved address has no confirmed identity", async () => {
    const store = createGatewayStore(memoryStorage());
    await store.load();
    await paired(store, URL_A, "shared");
    await store.storage.set("connection", connection(URL_B));
    await store.confirm({ ...saved(URL_B), gatewayId: null });
    expect(store.identitiesToErase(URL_A)).toEqual([]);
    await store.confirm(saved(URL_B, "different"));
    expect(store.identitiesToErase(URL_A)).toEqual(["shared"]);
  });

  it("F-390 F-655: erases a saved computer sign-in after removing its last inactive address", async () => {
    const alias = "wss://studio-alias.example.test";
    const keychain = phoneStorage();
    const store = createGatewayStore(keychain);
    const client = new ClawtrateClient(
      { ...testHost(new QuietGateway("gw-a").fake, keychain), storage: store.storage },
      PHONE_CLIENT,
    );
    onTestFinished(() => client.stop());
    const gateways = manageGateways(
      store,
      client,
      true,
      () => {},
      async () => {},
    );
    client.store.subscribe(gateways.observe);
    await gateways.start();
    await until(() => client.state.connection.gatewayId === "gw-a");
    await paired(store, URL_B, "gw-b");
    await paired(store, alias, "gw-b");

    const deviceId = client.state.connection.deviceId!;
    const saveSignIn = (gatewayId: string, url: string) =>
      desktopSignIns({
        storage: keychain,
        secure: async () => true,
        gatewayId: () => gatewayId,
        deviceId: () => deviceId,
        gatewayUrl: () => url,
        session: new Map(),
      }).save({ username: "fixture", password: ["fixture", "password"].join("-") });
    await saveSignIn("gw-a", URL_A);
    await saveSignIn("gw-b", URL_B);
    await saveSignIn("gw-b", alias);
    const bSignIn = desktopSignInKey("gw-b", deviceId);
    const index = (url: string) =>
      `deviceToken:${encodeURIComponent(url)}:${deviceId}:desktop-sign-in-gateway`;

    expect(await gateways.remove(URL_B)).toBe(true);
    expect(await keychain.get(index(URL_B))).toBeNull();
    expect(await keychain.get(bSignIn)).not.toBeNull();
    expect(await keychain.get(index(alias))).toBe("gw-b");

    expect(await gateways.remove(alias)).toBe(true);
    expect(await keychain.get(index(alias))).toBeNull();
    expect(await keychain.get(bSignIn)).toBeNull();
    expect(await keychain.get(desktopSignInKey("gw-a", deviceId))).not.toBeNull();
    expect(client.state.connection.gatewayUrl).toBe(URL_A);

    await paired(store, alias, "gw-a");
    await saveSignIn("gw-a", alias);
    expect(await gateways.remove(URL_A)).toBe(true);
    expect(await keychain.get(index(URL_A))).toBeNull();
    expect(await keychain.get(desktopSignInKey("gw-a", deviceId))).not.toBeNull();
    expect(client.state.connection.gatewayUrl).toBe(alias);
  });

  it("F-390: a failed erase keeps the entry for Try again, which removes it", async () => {
    const keychain = memoryStorage({ connection: connection(URL_A) });
    const store = createGatewayStore(keychain);
    const a = new QuietGateway("gw-a");
    const client = new ClawtrateClient(
      { ...testHost(a.fake, keychain), storage: store.storage },
      PHONE_CLIENT,
    );
    let locked = true;
    const gateways = manageGateways(
      store,
      client,
      true,
      () => {},
      async () => {
        if (locked) throw new Error("Locked");
      },
    );
    client.store.subscribe(gateways.observe);
    try {
      await gateways.start();
      await until(() => client.state.connection.gatewayId === "gw-a");
      expect(await gateways.remove(URL_A)).toBe(false);
      expect(gateways.status().problem).toBe("remove");
      expect(store.entries()).toHaveLength(1);
      locked = false;
      expect(await gateways.retry()).toBe(true);
      expect(gateways.status().removed).toBe(true);
      expect(store.entries()).toEqual([]);
      expect(client.state.connection.gatewayUrl).toBeNull();
    } finally {
      client.stop();
    }
  });

  it("F-389 F-390: keeps other gateways' reads, pins and drafts through writes and erasure", async () => {
    const data = new Map<string, string>();
    const defaults = {
      get: (key: string) => data.get(key) ?? null,
      set: (key: string, value: string) => void data.set(key, value),
    };
    const task = { key: KEY, updatedAt: 42 } as Task;
    saveReads(defaults, readTask(readTask({}, "gw-a", task, 1), "gw-b", task, 2));
    const arrangement = createArrangements(defaults);
    arrangement.change("gw-a", { op: "pin", botId: "one", pinned: true });
    arrangement.change("gw-b", { op: "pin", botId: "two", pinned: true });
    const keychain = memoryStorage();
    const drafts = createDrafts(keychain);
    await drafts.ready;
    const a = `gw-a|${KEY}`;
    const otherA = "gw-a|another-task";
    const b = `gw-b|${KEY}`;
    drafts.set(a, "First draft");
    drafts.set(otherA, "Another draft on A");
    const generation = drafts.hold(a, "Still sending");
    drafts.set(b, "Second draft");
    for (let i = 1; i < MAX_DRAFTS; i++) drafts.set(`gw-b|task-${i}`, "Another draft");
    await sleep(0);
    const disk = createDrafts(memoryStorage(Object.fromEntries(keychain.data)));
    await disk.ready;
    expect(disk.get(a)).toBe("Still sending");
    expect(disk.get(otherA)).toBe("Another draft on A");
    expect(drafts.get(b)).toBe("Second draft");
    createReadsForget(defaults).forget("gw-a");
    arrangement.forget("gw-a");
    await drafts.forgetGateway("gw-a");
    generation.back();
    expect(loadReads(defaults)).toEqual({ "gw-b": { usedAt: 2, seen: { [KEY]: 42 } } });
    expect(arrangement.get("gw-a")).toBeNull();
    expect(arrangement.get("gw-b")?.pins).toEqual(["two"]);
    const reopened = createDrafts(keychain);
    await reopened.ready;
    expect(reopened.get(a)).toBe("");
    expect(reopened.get(b)).toBe("Second draft");
  });
});
