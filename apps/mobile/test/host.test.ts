import { createPrivateKey, createPublicKey, createHash, sign, verify } from "node:crypto";
import {
  ClawtrateClient,
  createBridgeSession,
  type ClawtrateState,
  type KeyValueStore,
  type MenuRow,
  type Task,
} from "@clawtrate/core";
import { describe, expect, it, vi } from "vitest";
import { grantingGateway, KEY, URL_A } from "../../../packages/core/test/client-harness.ts";
import {
  deferred,
  FakeGateway,
  helloOk,
  testHost,
  tokenKey,
  until,
} from "../../../packages/core/test/fake-gateway.ts";
import { checkPairing, forgetGateway } from "../src/gateway-actions.ts";
import {
  DEVICE_SERVICE,
  itemName,
  STATE_SERVICE,
  type KeychainOptions,
  type SecureStoreLike,
} from "../src/host/keychain.ts";
import { createKeychainSigner, DEVICE_KEY_ITEM } from "../src/host/signer.ts";
import { createSocketFactory, type WebSocketConstructor } from "../src/host/socket.ts";
import { createSecrets, learningStore, REDACTED } from "../src/host/secrets.ts";
import { createKeychainStore } from "../src/host/store.ts";
import { shownRows } from "../src/presentation/composer-menus.ts";
import { homeModel } from "../src/lists.ts";
import { DEVICE_SWITCHES } from "../src/presentation/gateway-state.ts";

/** A Keychain of generic-password items, keyed by service and name, as expo-secure-store keeps them. */
function fakeKeychain() {
  const items = new Map<string, string>();
  const calls: Array<{ op: string; key: string; options: KeychainOptions }> = [];
  const id = (key: string, options: KeychainOptions) => `${options.keychainService}/${key}`;
  const keychain: SecureStoreLike & { items: Map<string, string>; calls: typeof calls } = {
    items,
    calls,
    async getItemAsync(key, options) {
      calls.push({ op: "get", key, options });
      return items.get(id(key, options)) ?? null;
    },
    async setItemAsync(key, value, options) {
      calls.push({ op: "set", key, options });
      // expo-secure-store refuses any other character in a key.
      if (!/^[\w.-]+$/.test(key)) throw new Error(`invalid key ${key}`);
      items.set(id(key, options), value);
    },
    async deleteItemAsync(key, options) {
      calls.push({ op: "delete", key, options });
      items.delete(id(key, options));
    },
  };
  return keychain;
}

const ACCESSIBLE = 7;
const GATEWAY = "wss://gateway.example";

function fakePairingGateway() {
  const gateway = new FakeGateway();
  gateway.connectReply = () => ({
    ok: false,
    error: {
      code: "NOT_PAIRED",
      message: "pairing required",
      details: { code: "PAIRING_REQUIRED", requestId: "req-123" },
    },
  });
  return gateway;
}

function readOnlyClient(gateway: FakeGateway, storage: KeyValueStore) {
  return new ClawtrateClient(
    { ...testHost(gateway), storage },
    { readOnly: true, reconnect: { initialMs: 60_000, maxMs: 60_000 } },
  );
}

it("F-071: the phone host scrubs a library skill before display and excludes a row whose command or attachment identifiers carry a saved credential", async () => {
  const secrets = createSecrets();
  const storage = learningStore(createKeychainStore(fakeKeychain(), ACCESSIBLE), secrets);
  await storage.set(
    tokenKey(GATEWAY),
    JSON.stringify({ token: "sample-device-token", grantedScopes: ["operator.write"] }),
  );
  const row: MenuRow = {
    kind: "your-skill",
    name: "moon-phase",
    description: "Read sample-device-token",
    insert: "/skill s_moon",
    attach: { skillId: "moon", revision: "first" },
  };
  expect(
    shownRows(
      [
        row,
        { ...row, insert: "/skill sample-device-token" },
        { ...row, attach: { skillId: "sample-device-token", revision: "first" } },
        { ...row, attach: { skillId: "moon", revision: "sample-device-token" } },
      ],
      "",
      secrets.redact,
    ),
  ).toEqual([{ ...row, description: "Read " + REDACTED }]);
});

describe("F-562: the gateway's own bot on iPhone", () => {
  function setup() {
    const setting = DEVICE_SWITCHES.find((entry) => entry.id === "gateway-bot");
    const gateway = new FakeGateway();
    gateway.handlers["agents.list"] = () => ({
      defaultId: "atlas",
      agents: [{ id: "atlas" }, { id: "pip" }],
    });
    const keychain = fakeKeychain();
    const open = () => {
      const storage = learningStore(createKeychainStore(keychain, ACCESSIBLE), createSecrets());
      const client = readOnlyClient(gateway, storage);
      const session = createBridgeSession(client);
      return {
        client,
        session,
        close: () => {
          session.dispose();
          client.stop();
        },
      };
    };
    return { setting, gateway, open };
  }

  const ready = (client: ClawtrateClient) =>
    until(
      () =>
        client.state.connection.status === "connected" && client.state.discovery.status === "ready",
    );
  const homeIds = (state: ClawtrateState) =>
    homeModel(state, {}, Date.now()).rows.map((row) => row.bot.id);

  it("F-562: the gateway bot starts hidden, and its switch changes Home on a read-only connection", async () => {
    const { setting, gateway, open } = setup();
    expect(setting?.label).toBe("Show the gateway's own bot");
    const app = open();
    const { client, session } = app;
    try {
      await client.start();
      await session.apply({ type: "connect", url: GATEWAY });
      await ready(client);
      expect(client.state.connection.scopes).toEqual(["operator.read"]);
      expect(client.state[setting!.stateKey]).toBe(false);
      expect(homeIds(client.state)).toEqual(["pip"]);

      const requests = gateway.requests.length;
      await session.apply({ type: setting!.command, on: true });
      expect(client.state[setting!.stateKey]).toBe(true);
      expect(homeIds(client.state)).toEqual(["atlas", "pip"]);
      await session.apply({ type: setting!.command, on: false });
      expect(client.state[setting!.stateKey]).toBe(false);
      expect(homeIds(client.state)).toEqual(["pip"]);
      expect(gateway.requests).toHaveLength(requests);
    } finally {
      app.close();
    }
  });

  it("F-562: keeps the choice in the iPhone Keychain across a restart and a reconnect", async () => {
    const { setting, open } = setup();
    expect(setting).toBeDefined();
    const first = open();
    try {
      await first.client.start();
      await first.session.apply({ type: "connect", url: GATEWAY });
      await ready(first.client);
      await first.session.apply({ type: setting!.command, on: true });
    } finally {
      first.close();
    }

    const reopened = open();
    const { client, session } = reopened;
    try {
      await client.start();
      await ready(client);
      expect(client.state[setting!.stateKey]).toBe(true);
      expect(homeIds(client.state)).toContain("atlas");

      await session.apply({ type: "suspend" });
      expect(client.state.connection.status).toBe("disconnected");
      await session.apply({ type: "retry" });
      await ready(client);
      expect(client.state[setting!.stateKey]).toBe(true);
      expect(homeIds(client.state)).toContain("atlas");
    } finally {
      reopened.close();
    }
  });

  it("F-562: either switch setting keeps the gateway's only bot and a bot with a waiting task on Home", async () => {
    const { setting, open } = setup();
    expect(setting).toBeDefined();
    const app = open();
    const { client, session } = app;
    const waiting: Task = {
      key: "agent:atlas:main",
      botId: "atlas",
      sessionId: null,
      title: "Main",
      preview: null,
      updatedAt: null,
      status: "waiting",
      unread: false,
    };
    try {
      await client.start();
      await session.apply({ type: "connect", url: GATEWAY });
      await ready(client);
      for (const on of [true, false]) {
        await session.apply({ type: setting!.command, on });
        expect(client.state[setting!.stateKey]).toBe(on);
        const solo = { ...client.state, bots: client.state.bots.filter((bot) => bot.isDefault) };
        expect(homeIds(solo)).toEqual(["atlas"]);
        const tasksByBot = { ...client.state.tasksByBot, atlas: [waiting] };
        expect(homeIds({ ...client.state, tasksByBot })).toContain("atlas");
      }
    } finally {
      app.close();
    }
  });
});

describe("gateway actions when the iOS Keychain is unavailable", () => {
  it("reports a failed manual pairing check and lets the next check connect", async () => {
    const keychain = fakeKeychain();
    const gateway = fakePairingGateway();
    const client = readOnlyClient(gateway, createKeychainStore(keychain, ACCESSIBLE));
    const session = createBridgeSession(client);
    const send = session.apply.bind(session);
    const read = keychain.getItemAsync;
    const get = vi.spyOn(keychain, "getItemAsync");
    try {
      await send({ type: "connect", url: GATEWAY });
      await until(() => {
        const connection = client.state.connection;
        return connection.status === "pairing" && connection.retryAt !== null;
      });
      expect(gateway.connects).toHaveLength(1);
      get.mockImplementation(async (key, options) => {
        if (key === itemName(tokenKey(GATEWAY))) throw new Error("Keychain unavailable");
        return read(key, options);
      });

      await expect(checkPairing(send)).resolves.toBe("failed");
      expect(client.state.connection.status).toBe("pairing");
      expect(gateway.connects).toHaveLength(1);

      get.mockRestore();
      gateway.connectReply = () => ({ ok: true, payload: helloOk() });
      await expect(checkPairing(send)).resolves.toBe("checked");
      await until(() => client.state.connection.status === "connected");
      expect(gateway.connects).toHaveLength(2);
    } finally {
      session.dispose();
      client.stop();
    }
  });

  it.each(["pairing", "connected"] as const)(
    "keeps the %s gateway, and its drafts, until forgetting it succeeds",
    async (status) => {
      const keychain = fakeKeychain();
      const storage = createKeychainStore(keychain, ACCESSIBLE);
      const gateway = status === "pairing" ? fakePairingGateway() : new FakeGateway();
      const client = readOnlyClient(gateway, storage);
      const session = createBridgeSession(client);
      const send = session.apply.bind(session);
      const showAddress = vi.fn();
      const deletion = deferred<void>();
      const remove = vi.spyOn(keychain, "deleteItemAsync").mockReturnValueOnce(deletion.promise);
      try {
        await send({ type: "connect", url: GATEWAY });
        await until(() => client.state.connection.status === status);
        const saved = await storage.get("connection");
        expect(saved).not.toBeNull();

        // Its drafts go with it, and stay with a gateway that stays.
        const drafts = { forget: vi.fn() };
        const attempt = forgetGateway(send, GATEWAY, showAddress, drafts);
        await until(() => remove.mock.calls.length > 0);
        expect(showAddress).not.toHaveBeenCalled();
        deletion.reject(new Error("Keychain unavailable"));
        await expect(attempt).resolves.toBe(false);
        expect(showAddress).not.toHaveBeenCalled();
        expect(drafts.forget).not.toHaveBeenCalled();
        expect(await storage.get("connection")).toBe(saved);
        expect(client.state.connection).toMatchObject({ status, gatewayUrl: GATEWAY });

        await expect(forgetGateway(send, GATEWAY, showAddress, drafts)).resolves.toBe(true);
        expect(showAddress).toHaveBeenCalledTimes(1);
        expect(drafts.forget).toHaveBeenCalledTimes(1);
        expect(await storage.get("connection")).toBeNull();
        expect(client.state.connection.gatewayUrl).toBeNull();
      } finally {
        deletion.resolve();
        session.dispose();
        client.stop();
      }
    },
  );
});

describe("forgetting the gateway on iOS", () => {
  it("says it failed when its drafts couldn't be deleted, and pressed again deletes them without disconnecting twice", async () => {
    const send = vi.fn(async () => ({}));
    const showAddress = vi.fn();
    let deletes = 0;
    const drafts = {
      forget: vi.fn(async () => {
        if ((deletes += 1) === 1) throw new Error("Keychain unavailable");
      }),
    };
    await expect(forgetGateway(send, GATEWAY, showAddress, drafts)).resolves.toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
    expect(showAddress).not.toHaveBeenCalled();
    // The disconnect stays done: the screen has no gateway left to disconnect.
    await expect(forgetGateway(send, null, showAddress, drafts)).resolves.toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(drafts.forget).toHaveBeenCalledTimes(2);
    expect(showAddress).toHaveBeenCalledTimes(1);
  });
});

describe("the iOS host's store", () => {
  it("keeps every value core stores in the Keychain, one item per key, readable only on this device", async () => {
    const keychain = fakeKeychain();
    const store = createKeychainStore(keychain, ACCESSIBLE);
    const tokenKey = `deviceToken:${encodeURIComponent("ws://127.0.0.1:19201")}:abc:operator`;
    await store.set("connection", '{"url":"ws://127.0.0.1:19201","token":"bootstrap"}');
    await store.set(tokenKey, '{"token":"device"}');
    expect(await store.get("connection")).toBe(
      '{"url":"ws://127.0.0.1:19201","token":"bootstrap"}',
    );
    expect(await store.get(tokenKey)).toBe('{"token":"device"}');
    expect(await store.get("missing")).toBeNull();
    await store.delete("connection");
    expect(await store.get("connection")).toBeNull();
    expect(await store.get(tokenKey)).toBe('{"token":"device"}');
    expect(keychain.calls.every((call) => call.options.keychainService === STATE_SERVICE)).toBe(
      true,
    );
    expect(keychain.calls.every((call) => call.options.keychainAccessible === ACCESSIBLE)).toBe(
      true,
    );
  });

  it("names items with letters, digits, dots, dashes and underscores only, one name per key", () => {
    const keys = [
      "connection",
      "deviceToken:ws%3A%2F%2Fa:1:operator",
      "deviceToken:ws%3A%2F%2Fb:1:operator",
      "ä:/",
    ];
    const names = keys.map(itemName);
    for (const name of names) expect(name).toMatch(/^[\w.-]+$/);
    expect(new Set(names).size).toBe(keys.length);
  });
});

/** Node's view of a raw Ed25519 key pair, to check the signer against an independent implementation. */
function nodeKeys(secretKey: Uint8Array, publicKey: Uint8Array) {
  const b64u = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
  const jwk = { kty: "OKP", crv: "Ed25519", d: b64u(secretKey), x: b64u(publicKey) };
  return {
    privateKey: createPrivateKey({ key: jwk, format: "jwk" }),
    publicKey: createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: jwk.x }, format: "jwk" }),
  };
}

describe("the iOS host's device signer", () => {
  const seed = Uint8Array.from({ length: 32 }, (_, i) => i * 7 + 1);

  it("makes the key once from the system's random source, keeps it in the Keychain and signs as Node does", async () => {
    const keychain = fakeKeychain();
    const random = vi.fn((count: number) => seed.slice(0, count));
    const signer = createKeychainSigner(keychain, ACCESSIBLE, random);
    const [first, second] = await Promise.all([signer.loadIdentity(), signer.loadIdentity()]);
    expect(random).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
    // The key is in the device service's item, and nowhere else.
    expect([...keychain.items.keys()]).toEqual([`${DEVICE_SERVICE}/${DEVICE_KEY_ITEM}`]);
    expect(keychain.items.get(`${DEVICE_SERVICE}/${DEVICE_KEY_ITEM}`)).toBe(
      Buffer.from(seed).toString("base64"),
    );
    expect(keychain.calls.every((call) => call.options.keychainAccessible === ACCESSIBLE)).toBe(
      true,
    );

    // The identity is what the gateway expects: the raw public key in base64url, its SHA-256 in hex.
    const raw = Buffer.from(first.publicKey, "base64url");
    expect(raw).toHaveLength(32);
    expect(first.deviceId).toBe(createHash("sha256").update(raw).digest("hex"));
    const keys = nodeKeys(seed, raw);
    expect(Buffer.from(keys.publicKey.export({ format: "jwk" }).x!, "base64url")).toEqual(raw);

    const payload =
      "v3|device|gateway-client|ui|operator|operator.read|1794921969869|token|nonce|ios|";
    const signature = await signer.sign(payload);
    expect(
      verify(null, Buffer.from(payload), keys.publicKey, Buffer.from(signature, "base64url")),
    ).toBe(true);
    // Ed25519 is deterministic: Node's signature with the same key is the same bytes.
    expect(signature).toBe(sign(null, Buffer.from(payload), keys.privateKey).toString("base64url"));
  });

  it("loads the same identity in a later launch without making a new key", async () => {
    const keychain = fakeKeychain();
    const before = await createKeychainSigner(keychain, ACCESSIBLE, () => seed).loadIdentity();
    const random = vi.fn(() => new Uint8Array(32));
    const after = await createKeychainSigner(keychain, ACCESSIBLE, random).loadIdentity();
    expect(after).toEqual(before);
    expect(random).not.toHaveBeenCalled();
  });

  it("keeps the identity when the Keychain cannot be read, and tries again next time", async () => {
    const keychain = fakeKeychain();
    await createKeychainSigner(keychain, ACCESSIBLE, () => seed).loadIdentity();
    const stored = keychain.items.get(`${DEVICE_SERVICE}/${DEVICE_KEY_ITEM}`);
    const random = vi.fn(() => new Uint8Array(32).fill(9));
    const locked = {
      ...keychain,
      getItemAsync: vi
        .fn()
        .mockRejectedValueOnce(new Error("locked"))
        .mockImplementation(keychain.getItemAsync),
    };
    const signer = createKeychainSigner(locked, ACCESSIBLE, random);
    await expect(signer.loadIdentity()).rejects.toThrow("locked");
    expect(random).not.toHaveBeenCalled();
    expect(keychain.items.get(`${DEVICE_SERVICE}/${DEVICE_KEY_ITEM}`)).toBe(stored);
    // Unlocked again, the same key.
    const identity = await signer.loadIdentity();
    expect(identity.deviceId).toBe(
      (await createKeychainSigner(keychain, ACCESSIBLE, random).loadIdentity()).deviceId,
    );
    expect(random).not.toHaveBeenCalled();
  });

  it("refuses a stored key that is not 32 bytes rather than replace it", async () => {
    const keychain = fakeKeychain();
    keychain.items.set(
      `${DEVICE_SERVICE}/${DEVICE_KEY_ITEM}`,
      Buffer.from("short").toString("base64"),
    );
    const random = vi.fn(() => seed);
    await expect(createKeychainSigner(keychain, ACCESSIBLE, random).loadIdentity()).rejects.toThrow(
      "unreadable",
    );
    expect(random).not.toHaveBeenCalled();
  });
});

describe("the iOS host's socket factory", () => {
  it("opens React Native's WebSocket at the gateway's address", () => {
    const opened: string[] = [];
    class Socket {
      readyState = 0;
      onopen = null;
      onmessage = null;
      onclose = null;
      onerror = null;
      constructor(url: string) {
        opened.push(url);
      }
      send() {}
      close() {}
    }
    const factory = createSocketFactory(Socket as unknown as WebSocketConstructor);
    const socket = factory("wss://gateway.example:443");
    expect(socket).toBeInstanceOf(Socket);
    factory("ws://127.0.0.1:19201");
    expect(opened).toEqual(["wss://gateway.example:443", "ws://127.0.0.1:19201"]);
  });

  it("opens nothing for another scheme", () => {
    const Socket = vi.fn();
    const factory = createSocketFactory(Socket as unknown as WebSocketConstructor);
    for (const url of [
      "http://127.0.0.1:19201",
      "https://gateway.example",
      "file:///etc/hosts",
      "127.0.0.1:19201",
    ])
      expect(() => factory(url)).toThrow(/ws: or wss:/);
    expect(Socket).not.toHaveBeenCalled();
  });
});

describe("the iOS host's credential scrubbing", () => {
  it("scrubs a short token the connect form accepted", () => {
    const secrets = createSecrets();
    secrets.learn("connection", JSON.stringify({ token: "Rv7q" }));
    expect(secrets.redact("Gateway refused Rv7q")).toBe(`Gateway refused ${REDACTED}`);
  });

  it("scrubs a longer token whole when a shorter known token is its prefix", () => {
    const secrets = createSecrets();
    const bootstrap = "check-prefix";
    const device = `${bootstrap}-sentinel-tail`;
    secrets.learn("connection", JSON.stringify({ token: bootstrap }));
    secrets.learn("deviceToken:sample", JSON.stringify({ token: device }));
    expect(secrets.redact(device)).toBe(REDACTED);
    expect(secrets.redact(`${bootstrap} and ${device}`)).toBe(`${REDACTED} and ${REDACTED}`);
  });

  it("scrubs a token with a quote or a backslash in JSON text too, as it is written there (#1269)", () => {
    const secrets = createSecrets();
    const token = 'pass"word\\tail';
    secrets.learn("connection", JSON.stringify({ token }));
    const json = JSON.stringify({ args: { password: token } });
    expect(json).not.toContain(token);
    expect(secrets.redact(json)).toBe(`{"args":{"password":"${REDACTED}"}}`);
    expect(secrets.redact(`said ${token}`)).toBe(`said ${REDACTED}`);
  });

  it("scrubs a token the gateway's redaction shortened around an ellipsis (#1944)", () => {
    const secrets = createSecrets();
    // Made up, and put together here: "AKID" six characters in looks like a vendor key's start.
    const token = ["Qx7pZm", "AKIDn3", "Rt5uVw8y", "Ab3dEf6g", "pL2e"].join("");
    secrets.learn("connection", JSON.stringify({ token }));
    // The stretch from "AKID" kept its first 6 and last 4, so 12 of the token's start show.
    const cut = `${token.slice(0, 12)}…${token.slice(-4)}`;
    expect(secrets.redact(`The setup token was ${cut}.`)).toBe(`The setup token was ${REDACTED}.`);
    // A stretch from the token's start keeps 6; one past its end, or from before it, one side.
    expect(secrets.redact(`${token.slice(0, 6)}…${token.slice(-4)}`)).toBe(REDACTED);
    expect(secrets.redact(`was ${token.slice(0, 10)}…9xQ2 then`)).toBe(`was ${REDACTED}…9xQ2 then`);
    expect(secrets.redact(`was QQ7v…${token.slice(-8)}.`)).toBe(`was QQ7v…${REDACTED}.`);
    // An ellipsis next to other words, or fewer of the token's characters, is left alone.
    expect(secrets.redact("Loading… pL2e is a word here")).toBe("Loading… pL2e is a word here");
    expect(secrets.redact(`${token.slice(0, 5)}… and …${token.slice(-3)}`)).toBe(
      `${token.slice(0, 5)}… and …${token.slice(-3)}`,
    );
  });

  it("scrubs every held token whole before any shortened piece, so a piece of one never takes part of another (#1944)", () => {
    const pair = ["abcdef-middle-WXYZ", "WXYZ12345678"];
    for (const order of [pair, [...pair].reverse()]) {
      const secrets = createSecrets();
      order.forEach((token, n) => secrets.learn(`deviceToken:${n}`, JSON.stringify({ token })));
      const shown = secrets.redact("…WXYZ12345678 and abcdef…WXYZ");
      expect(shown).toBe(`…${REDACTED} and ${REDACTED}`);
      for (const piece of ["WXYZ", "1234", "abcdef"]) expect(shown).not.toContain(piece);
    }
  });

  it("finds every shortened and edge piece in the text as the gateway sent it, so one taken out never hides another (#1944)", () => {
    const shared = [
      ["Qx7pZm", "AKIDn3", "Rt5uVw8y", "Ab3dEf6g", "pL2e"].join(""),
      "AKIDn3-more-padding-than-the-other-secret-WXYZ",
    ];
    const edge = ["AKIDn3-more-padding-than-the-other-secret-WXYZ", "other-secret-Qx7pZmAKIDn3"];
    for (const order of [shared, [...shared].reverse()]) {
      const secrets = createSecrets();
      order.forEach((token, n) => secrets.learn(`deviceToken:${n}`, JSON.stringify({ token })));
      expect(secrets.redact("was Qx7pZmAKIDn3…pL2e then")).toBe(`was ${REDACTED} then`);
    }
    for (const order of [edge, [...edge].reverse()]) {
      const secrets = createSecrets();
      order.forEach((token, n) => secrets.learn(`deviceToken:${n}`, JSON.stringify({ token })));
      expect(secrets.excerpt("Qx7pZmAKIDn3… more")).toBe(`${REDACTED}… more`);
    }
  });

  it("joins host secrets with core so a shorter active device token never leaves a longer saved token's tail showing", async () => {
    const shorter = "device-token";
    const longer = "device-token-7f3a9c2e";
    const secrets = createSecrets();
    const storage = learningStore(createKeychainStore(fakeKeychain(), ACCESSIBLE), secrets);
    await storage.set("connection", JSON.stringify({ url: URL_A, token: null }));
    await storage.set(
      tokenKey(URL_A),
      JSON.stringify({
        token: shorter,
        grantedScopes: ["operator.read"],
        heldScopes: ["operator.read"],
      }),
    );
    secrets.learn("deviceToken:other-gateway", JSON.stringify({ token: longer }));
    const gateway = grantingGateway();
    gateway.handlers["chat.history"] = () => ({
      messages: [
        {
          role: "assistant",
          content: [{ type: "text", text: `Saved token is ${longer}.` }],
          __openclaw: { id: "a1", seq: 1, runId: "run-1" },
        },
      ],
      hasMore: false,
    });
    const client = new ClawtrateClient(
      { ...testHost(gateway), storage, heldSecrets: secrets.held },
      { keepGuides: false, reconnect: { initialMs: 60_000, maxMs: 60_000 } },
    );
    try {
      await client.start();
      await until(() => client.state.discovery.status === "ready");
      client.openSession(KEY);
      await until(() => client.state.transcripts[KEY]?.status === "ready");
      const block = client.state.transcripts[KEY]!.items[0]!.blocks[0]!;
      expect(block).toMatchObject({ kind: "text", text: `Saved token is ${REDACTED}.` });
      if (block.kind === "text")
        expect(secrets.redact(block.text)).toBe(`Saved token is ${REDACTED}.`);
    } finally {
      client.stop();
    }
  });
});
