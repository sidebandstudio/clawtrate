// Full access, with no switch (docs/decisions.md, "Scopes, once, at the first pairing"):
// a first pairing asks for all six operator scopes, the gateway's confirmed grant is the
// limit, a reconnect asks for exactly what is held, and an existing pairing keeps its
// grant. It needs a host that keeps credentials in secure storage, and stays off otherwise.

import { describe, expect, it } from "vitest";
import { PROTOCOL_VERSION } from "@openclaw/gateway-protocol";
import {
  ClawtrateClient,
  FULL_PAIRING_LIMIT,
  setupGrant,
  type ClientOptions,
} from "../src/client.ts";
import {
  plainRemoteGatewayUrl,
  protectedGatewayUrl,
  validateGatewayUrl,
} from "../src/gateway-url.ts";
import type { KeyValueStore } from "../src/host.ts";
import { FULL_SCOPES, INTERACTIVE_SCOPES, READ_SCOPES } from "../src/scopes.ts";
import { gatewayStamp } from "../src/types.ts";
import {
  deferred,
  FakeGateway,
  helloOk,
  memoryStorage,
  testHost,
  tokenKey,
  until,
} from "./fake-gateway.ts";

const URL = "wss://gateway.example:19950";
const SHARED = "shared-gateway-token-7d3f";
const ISSUED = "issued-device-token-41ac";
const ROTATED = "rotated-device-token-c5e0";
const CODE = "setup-bootstrap-0123456789abcdefghijklmnopqrstuvw";
const FAST = { reconnect: { initialMs: 20, maxMs: 40 } };

type ConnectParams = {
  scopes: string[];
  caps: string[];
  auth?: { token?: string; deviceToken?: string; bootstrapToken?: string };
};
const connectAt = (gateway: FakeGateway, index: number) =>
  gateway.connects.at(index) as ConnectParams;

/** A gateway that grants what is asked for, or only `grant` of it, and issues one device token. */
function grantingGateway(grant?: readonly string[]) {
  const gateway = new FakeGateway();
  gateway.connectReply = (params) => {
    const { scopes, auth } = params as ConnectParams;
    return { ok: true, payload: helloOk([...(grant ?? scopes)], auth?.deviceToken ?? ISSUED) };
  };
  return gateway;
}

function fullClient(
  gateway: FakeGateway,
  options: {
    storage?: KeyValueStore & { data: Map<string, string> };
    secure?: (() => Promise<boolean>) | null;
    client?: ClientOptions;
    logs?: string[];
  } = {},
) {
  const storage = options.storage ?? memoryStorage();
  const secure = options.secure === undefined ? async () => true : options.secure;
  const host = {
    ...testHost(gateway, storage),
    ...(secure ? { secureCredentials: secure } : {}),
    log: (_level: string, line: string) => options.logs?.push(line),
  };
  const client = new ClawtrateClient(host, { ...FAST, ...options.client });
  return { client, storage };
}

const stored = (storage: { data: Map<string, string> }) =>
  JSON.parse(storage.data.get(tokenKey(URL)) ?? "null") as {
    token: string;
    heldScopes: string[];
    adminHeld?: boolean;
    pairingHeld?: boolean;
    fullGrant?: boolean;
  } | null;

describe("full access, with no switch", () => {
  it("with silent local pairing, the first pairing asks for the six and holds them, and a reconnect asks for exactly those", async () => {
    const gateway = grantingGateway();
    const logs: string[] = [];
    const { client, storage } = fullClient(gateway, { logs });
    await client.start();
    await client.connect({ url: URL, token: SHARED });
    await until(() => client.state.connection.status === "connected");

    expect(connectAt(gateway, 0).scopes).toEqual([...FULL_SCOPES]);
    expect(connectAt(gateway, 0).caps).toEqual(
      expect.arrayContaining(["tool-events", "approvals", "exec-approvals", "plugin-approvals"]),
    );
    expect(stored(storage)).toMatchObject({
      token: ISSUED,
      heldScopes: [...FULL_SCOPES],
      fullGrant: true,
    });
    expect(client.state.connection).toMatchObject({
      scopes: [...FULL_SCOPES],
      canWrite: true,
      canApprove: true,
      canAnswer: true,
      canAdmin: true,
      fullPairing: true,
    });

    gateway.dropAll();
    await until(() => gateway.connects.length === 2);
    await until(() => client.state.connection.status === "connected");
    expect(connectAt(gateway, 1)).toMatchObject({
      scopes: [...FULL_SCOPES],
      auth: { deviceToken: ISSUED },
    });

    // Neither credential reaches the state the interface is given, nor the log.
    for (const secret of [SHARED, ISSUED]) {
      expect(JSON.stringify(client.state)).not.toContain(secret);
      expect(logs.join("\n")).not.toContain(secret);
    }
    client.stop();
  });

  it("F-002: with an ordinary pending approval, one request lists the six, and its approval grants them", async () => {
    const gateway = new FakeGateway();
    let approved = false;
    gateway.connectReply = (params) => {
      const { scopes } = params as ConnectParams;
      if (approved) return { ok: true, payload: helloOk([...scopes], ISSUED) };
      return {
        ok: false,
        error: {
          code: "NOT_PAIRED",
          message: "device pairing required",
          details: {
            code: "PAIRING_REQUIRED",
            requestId: "req-1",
            deviceId: "device-1",
            // What the gateway reports is not what is shown: the signed request is.
            requestedScopes: ["operator.read"],
          },
        },
      };
    };
    const { client, storage } = fullClient(gateway);
    await client.start();
    await client.connect({ url: URL, token: SHARED });
    await until(() => client.state.connection.status === "pairing");
    expect(client.state.connection.pairing?.requestedScopes).toEqual([...FULL_SCOPES]);
    expect(connectAt(gateway, 0).scopes).toEqual([...FULL_SCOPES]);

    approved = true;
    await until(() => client.state.connection.status === "connected");
    for (const each of gateway.connects as ConnectParams[])
      expect(each.scopes).toEqual([...FULL_SCOPES]);
    expect(stored(storage)?.heldScopes).toEqual([...FULL_SCOPES]);
    expect(gateway.calls("device.scopes.requestUpgrade")).toEqual([]);
    client.stop();
  });

  it("a narrower grant is the limit: it is held, a reconnect asks for it, nothing asks again, and read-only works", async () => {
    const gateway = grantingGateway(READ_SCOPES);
    gateway.handlers["device.scopes.requestUpgrade"] = () => ({ requestId: "never" });
    const { client, storage } = fullClient(gateway);
    await client.start();
    await client.connect({ url: URL, token: SHARED });
    await until(() => client.state.connection.status === "connected");
    expect(connectAt(gateway, 0).scopes).toEqual([...FULL_SCOPES]);
    expect(stored(storage)).toMatchObject({ heldScopes: [...READ_SCOPES] });
    expect(stored(storage)?.adminHeld).toBeUndefined();
    expect(client.state.connection).toMatchObject({
      scopes: [...READ_SCOPES],
      canWrite: false,
      canAdmin: false,
      // Still a full pairing, holding less: the interface says so and asks for nothing.
      fullPairing: true,
    });

    gateway.dropAll();
    await until(() => gateway.connects.length === 2);
    await until(() => client.state.connection.status === "connected");
    expect(connectAt(gateway, 1).scopes).toEqual([...READ_SCOPES]);
    expect(gateway.calls("device.scopes.requestUpgrade")).toEqual([]);
    client.stop();
  });

  it("F-002: on a full pairing nothing later asks the gateway again: send, Stop, an approval, a question, admin, devices", async () => {
    // The gateway granted read alone of the six: every later ask Clawtrate used to make is refused
    // by core at once, and no request reaches the gateway (docs/decisions.md, 2026-11-25).
    const gateway = grantingGateway(READ_SCOPES);
    gateway.handlers["device.scopes.requestUpgrade"] = () => ({ requestId: "never" });
    // Named, so the send isn't refused first as written for an unnamed gateway.
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway-test" });
    const { client } = fullClient(gateway);
    await client.start();
    await client.connect({ url: URL, token: SHARED });
    await until(() => client.state.connection.status === "connected");
    expect(client.state.connection.fullPairing).toBe(true);
    const ask = client as unknown as { ensureScope(scope: string): Promise<void> };
    const asks: Array<[string, () => Promise<unknown>]> = [
      // The Request access buttons (AccessBar, Conversation, Shell, cards, Settings).
      ["the interactive tier", () => client.requestAccess()],
      // New bot, a bot's account, model or fallbacks (bots/parts.tsx).
      ["admin", () => client.requestAccess("admin")],
      // Machines' paired devices (machines/Machines.tsx).
      ["devices", () => client.requestAccess("pairing")],
      // The first send, a Stop, an approval and a question answer wait for their scope.
      ["a send", () => client.createTask("main", "Hello")],
      ["a Stop", () => ask.ensureScope("operator.write")],
      ["an approval", () => ask.ensureScope("operator.approvals")],
      ["a question", () => ask.ensureScope("operator.questions")],
    ];
    for (const [name, call] of asks) await expect(call(), name).rejects.toThrow(FULL_PAIRING_LIMIT);
    expect(gateway.calls("device.scopes.requestUpgrade")).toEqual([]);
    expect(gateway.connects).toHaveLength(1);
    expect(client.state.connection.upgrade.status).not.toBe("pending");
    client.stop();
  });

  it("a plain ws:// address on another computer is warned about, and a first pairing there asks for read", async () => {
    for (const url of ["ws://gateway.example", "ws://openclaw-box.lan:18789", "ws://[2001:db8::1]"])
      expect(plainRemoteGatewayUrl(url), url).toBe(true);
    for (const url of [
      "wss://gateway.example",
      "ws://127.0.0.1:18789",
      "ws://localhost:18789",
      "ws://[::1]:18789",
      "ws://0x7f000001",
      "not an address",
      "",
    ])
      expect(plainRemoteGatewayUrl(url), url).toBe(false);
    const gateway = grantingGateway();
    const { client, storage } = fullClient(gateway);
    const plain = "ws://openclaw-box.lan:18789";
    await client.start();
    await client.connect({ url: plain, token: SHARED });
    await until(() => client.state.connection.status === "connected");
    expect(connectAt(gateway, 0).scopes).toEqual([...READ_SCOPES]);
    expect(client.state.connection.fullPairing).toBe(false);
    expect(JSON.parse(storage.data.get(tokenKey(plain)) ?? "null")?.fullGrant).toBeUndefined();
    client.stop();
  });

  it("an existing pairing keeps its grant: a read token asks for read, and its record is unchanged", async () => {
    const gateway = grantingGateway();
    const record = JSON.stringify({
      token: "device-token",
      grantedScopes: READ_SCOPES,
      heldScopes: READ_SCOPES,
    });
    const storage = memoryStorage({
      connection: JSON.stringify({ url: URL, token: null }),
      [tokenKey(URL)]: record,
    });
    const { client } = fullClient(gateway, { storage });
    await client.start();
    await until(() => client.state.connection.status === "connected");
    expect(connectAt(gateway, 0).scopes).toEqual([...READ_SCOPES]);
    expect(storage.data.get(tokenKey(URL))).toBe(record);
    expect(client.state.connection.fullPairing).toBe(false);
    client.stop();
  });

  const closed: Array<[string, (() => Promise<boolean>) | null, ClientOptions]> = [
    ["a host without secure storage", null, {}],
    ["a host whose secure storage isn't in use", async () => false, {}],
    ["a host whose secure storage can't say", async () => Promise.reject(new Error("no")), {}],
    ["a read-only host", async () => true, { readOnly: true }],
  ];
  for (const [name, secure, options] of closed) {
    it(`stays off for ${name}: the first pairing asks for read alone`, async () => {
      const gateway = grantingGateway();
      const { client, storage } = fullClient(gateway, { secure, client: options });
      await client.start();
      await client.connect({ url: URL, token: SHARED });
      await until(() => client.state.connection.status === "connected");
      expect(connectAt(gateway, 0).scopes).toEqual([...READ_SCOPES]);
      expect(stored(storage)?.heldScopes).toEqual([...READ_SCOPES]);
      expect(client.state.connection.canAdmin).toBe(false);
      expect(client.state.connection.fullPairing).toBe(false);
      client.stop();
    });
  }

  // docs/design/setup-effortless.md §3 and §4: full access only over `wss://` to an address
  // that isn't loopback, until the send gate proves a local socket.
  const unprotected = [
    ["plain ws:// to another computer", "ws://gateway.example:19950"],
    ["ws:// on loopback", "ws://127.0.0.1:19950"],
    ["wss:// on loopback", "wss://127.0.0.1:19950"],
    ["wss:// to localhost", "wss://localhost:19950"],
    ["wss:// to IPv6 loopback", "wss://[::1]:19950"],
  ];
  for (const [name, url] of unprotected) {
    it(`stays off for ${name}: a first pairing there asks for read alone`, async () => {
      const gateway = grantingGateway();
      const { client, storage } = fullClient(gateway);
      await client.start();
      await client.connect({ url: url!, token: SHARED });
      await until(() => client.state.connection.status === "connected");
      expect(connectAt(gateway, 0).scopes).toEqual([...READ_SCOPES]);
      const record = JSON.parse(storage.data.get(tokenKey(url!)) ?? "null") as {
        fullGrant?: boolean;
      };
      expect(record.fullGrant).toBeUndefined();
      expect(client.state.connection).toMatchObject({ canAdmin: false, fullPairing: false });
      client.stop();
    });
  }

  // §3's send gate: this computer's gateway through local connect's proved sockets. Every socket
  // of the connection comes from that route, and the person's consent holds when it opens.
  const LOOPBACK = "ws://127.0.0.1:19950";
  const ROUTE = ".openclaw-clawtrate";
  const provedRoute = (gateway: FakeGateway, consent: () => boolean) => {
    const made: string[] = [];
    const proofs: number[] = [];
    const createSocket = (url: string) => (made.push(url), gateway.createWebSocket(url));
    const prove = async () => (proofs.push(made.length), true);
    return {
      made,
      proofs,
      sockets: { createSocket, verify: prove },
      setup: { createSocket, prove, route: ROUTE, consent },
    };
  };

  it("through local connect's proved sockets, with the person's consent, a first pairing at this computer's gateway asks for the six", async () => {
    const gateway = grantingGateway();
    const { client, storage } = fullClient(gateway);
    const route = provedRoute(gateway, () => true);
    await client.start();
    await client.connect({ url: LOOPBACK, token: SHARED }, route.setup);
    await until(() => client.state.connection.status === "connected");
    expect(connectAt(gateway, 0).scopes).toEqual([...FULL_SCOPES]);
    expect(route.made).toEqual([LOOPBACK]);
    const record = JSON.parse(storage.data.get(tokenKey(LOOPBACK)) ?? "null") as {
      fullGrant?: boolean;
    };
    expect(record.fullGrant).toBe(true);
    // A retry after setup's first read still goes over the proved route, never the host's socket.
    await until(() => client.state.discovery.status === "ready");
    gateway.dropAll();
    await until(() => gateway.connects.length === 2);
    expect(route.made).toEqual([LOOPBACK, LOOPBACK]);
    // Each socket, the retry's included, was proved again last before its frame.
    expect(route.proofs).toEqual([1, 2]);
    expect(connectAt(gateway, 1)).toMatchObject({
      scopes: [...FULL_SCOPES],
      auth: { deviceToken: ISSUED },
    });
    client.stop();
  });

  it("F-492: a full pairing made through the proved sockets goes, after a restart, only on a proved socket of its route", async () => {
    const gateway = grantingGateway();
    const { client, storage } = fullClient(gateway);
    const route = provedRoute(gateway, () => true);
    await client.start();
    await client.connect({ url: LOOPBACK, token: SHARED }, route.setup);
    await until(() => client.state.discovery.status === "ready");
    // Saved with its route: the gateway, and its six-scope token.
    expect(JSON.parse(storage.data.get("connection")!).route).toBe(ROUTE);
    const record = JSON.parse(storage.data.get(tokenKey(LOOPBACK))!) as {
      route?: string;
      fullGrant?: boolean;
    };
    expect(record).toMatchObject({ route: ROUTE, fullGrant: true });
    client.stop();

    // A restart: every socket comes from the route the host gives, proved again last.
    const later = provedRoute(gateway, () => false);
    const host = { ...testHost(gateway, storage), secureCredentials: async () => true };
    const plain: string[] = [];
    host.createWebSocket = (url) => (plain.push(url), gateway.createWebSocket(url));
    const restarted = new ClawtrateClient(host, {
      ...FAST,
      localConnect: () => later.sockets,
    });
    await restarted.start();
    await until(() => gateway.connects.length === 2);
    expect(connectAt(gateway, 1)).toMatchObject({
      scopes: [...FULL_SCOPES],
      auth: { deviceToken: ISSUED },
    });
    expect(later.made).toEqual([LOOPBACK]);
    expect(later.proofs).toEqual([1]);
    expect(plain).toEqual([]);
    restarted.stop();

    // And a restart whose host can't prove the route sends nothing at all.
    const none = new ClawtrateClient(host, { ...FAST });
    await none.start();
    await until(() => none.state.connection.error?.code === "LOCAL_UNVERIFIED");
    expect(gateway.connects).toHaveLength(2);
    expect(plain).toEqual([]);
    none.stop();
  });

  it("setup's reuse of a saved pairing through the proved sockets asks for read, and so do its retries", async () => {
    const gateway = grantingGateway();
    const route = provedRoute(gateway, () => true);
    // The bots' guides would read the bot list too: this counts setup's reads alone.
    const { client } = fullClient(gateway, {
      client: { localConnect: () => route.sockets, keepGuides: false },
    });
    await client.start();
    await client.connect({ url: LOOPBACK, token: SHARED }, route.setup);
    await until(() => client.state.discovery.status === "ready");
    expect(client.state.connection.fullPairing).toBe(true);
    await client.connectForSetup(LOOPBACK, route.setup);
    await until(() => gateway.connects.length === 2);
    expect(connectAt(gateway, 1).scopes).toEqual([...READ_SCOPES]);
    // The reuse's own read of the bots ends setup; its retries are then the saved gateway's own.
    await until(
      () => gateway.calls("agents.list").length === 2 && client.state.discovery.status === "ready",
    );
    expect(client.state.connection.fullPairing).toBe(false);
    gateway.dropAll();
    await until(() => gateway.connects.length === 3);
    expect(connectAt(gateway, 2).scopes).toEqual([...READ_SCOPES]);
    client.stop();
  });

  it("a socket factory with no last proof before the credential proves nothing: it asks for read", async () => {
    const gateway = grantingGateway();
    const { client } = fullClient(gateway);
    const { createSocket, consent } = provedRoute(gateway, () => true).setup;
    await client.start();
    await client.connect({ url: LOOPBACK, token: SHARED }, { createSocket, consent });
    await until(() => client.state.connection.status === "connected");
    expect(connectAt(gateway, 0).scopes).toEqual([...READ_SCOPES]);
    client.stop();
  });

  it("a socket factory with no last proof proves nothing, even beside a route the host can prove", async () => {
    const gateway = grantingGateway();
    const { client } = fullClient(gateway, {
      client: { localConnect: () => provedRoute(gateway, () => true).sockets },
    });
    const { createSocket, consent } = provedRoute(gateway, () => true).setup;
    await client.start();
    await client.connect({ url: LOOPBACK, token: SHARED }, { createSocket, consent, route: ROUTE });
    await until(() => gateway.connects.length === 1);
    expect(connectAt(gateway, 0).scopes).toEqual([...READ_SCOPES]);
    client.stop();
  });

  it("through the proved sockets without the person's consent, it asks for read alone", async () => {
    const gateway = grantingGateway();
    const { client } = fullClient(gateway);
    await client.start();
    await client.connect({ url: LOOPBACK, token: SHARED }, provedRoute(gateway, () => false).setup);
    await until(() => client.state.connection.status === "connected");
    expect(connectAt(gateway, 0).scopes).toEqual([...READ_SCOPES]);
    client.stop();
  });

  it("a loopback setup code still starts read-only, even through the proved sockets (F-509)", async () => {
    const gateway = grantingGateway();
    const { client } = fullClient(gateway);
    await client.start();
    await client.connectWithSetupCode(
      { url: LOOPBACK, bootstrapToken: CODE, expiresAtMs: Date.now() + 600_000 },
      provedRoute(gateway, () => true).setup,
    );
    await until(() => client.state.connection.status === "connected");
    expect(connectAt(gateway, 0).scopes).toEqual([...READ_SCOPES]);
    client.stop();
  });

  it("a first pairing's six that wait for approval are asked for again on its retries, after consent runs out", async () => {
    const gateway = new FakeGateway();
    let approved = false;
    gateway.connectReply = (params) => {
      const { scopes, auth } = params as ConnectParams;
      if (approved) return { ok: true, payload: helloOk([...scopes], auth?.deviceToken ?? ISSUED) };
      return {
        ok: false,
        error: {
          code: "NOT_PAIRED",
          message: "pairing required",
          details: { code: "PAIRING_REQUIRED", requestId: "req-1" },
        },
      };
    };
    const { client, storage } = fullClient(gateway);
    let consent = true;
    await client.start();
    await client.connect(
      { url: LOOPBACK, token: SHARED },
      provedRoute(gateway, () => consent).setup,
    );
    await until(() => client.state.connection.status === "pairing");
    // OpenClaw keeps the pending request's six whatever a retry asks, and approves them.
    consent = false;
    approved = true;
    await client.retryNow();
    await until(() => client.state.connection.status === "connected");
    expect(connectAt(gateway, 1).scopes).toEqual([...FULL_SCOPES]);
    const record = JSON.parse(storage.data.get(tokenKey(LOOPBACK)) ?? "null") as {
      fullGrant?: boolean;
    };
    expect(record.fullGrant).toBe(true);
    client.stop();
  });

  it("a typed loopback address with a saved full pairing asks for read over the host's socket, in every spelling", async () => {
    for (const [typed, routed] of [LOOPBACK, "ws://localhost:19950", "ws://[::1]:19950"].flatMap(
      (url) => [[url, false] as const, [url, true] as const],
    )) {
      const url = validateGatewayUrl(typed);
      const gateway = grantingGateway();
      const storage = memoryStorage();
      // Also where the gateway was saved before with a proved route: a typed address replaces it.
      if (routed)
        storage.data.set("connection", JSON.stringify({ url, token: null, route: ROUTE }));
      storage.data.set(
        tokenKey(url),
        JSON.stringify({
          token: ISSUED,
          grantedScopes: [...FULL_SCOPES],
          heldScopes: [...FULL_SCOPES],
          fullGrant: true,
        }),
      );
      const { client } = fullClient(gateway, { storage });
      await client.start();
      // A setup check that brings no proved sockets proves nothing either.
      await client.connect({ url: typed, token: SHARED }, { consent: () => true });
      await until(() => gateway.connects.length === 1);
      expect(connectAt(gateway, 0)).toMatchObject({
        scopes: [...READ_SCOPES],
        auth: { deviceToken: ISSUED },
      });
      client.stop();
    }
  });

  it("a protected route is wss:// to an address that isn't loopback, in any spelling", () => {
    for (const url of [
      "wss://gateway.example",
      "wss://gateway.example:8443/openclaw",
      "wss://gateway.example.org",
      "wss://203.example",
      "wss://[2001:db8::1]",
      " wss://GATEWAY.example. ",
    ])
      expect(protectedGatewayUrl(url), url).toBe(true);
    for (const url of [
      "ws://gateway.example",
      "wss://localhost",
      "wss://LOCALHOST.",
      "wss://app.localhost",
      "wss://127.0.1",
      "wss://127.1",
      "wss://0x7f000001",
      "wss://2130706433",
      "wss://127.0.0.1",
      "wss://0.0.0.0",
      "wss://[::1]",
      "wss://[::]",
      "wss://[::ffff:127.0.0.1]",
      "wss://[0:0:0:0:0:0:0:1]",
      // §4: an address with a user name, password or fragment can't be used.
      "wss://user:pw@gateway.example.com",
      "wss://user@gateway.example.com",
      "wss://gateway.example#x",
      "wss://gateway.example#",
      "wss://gateway.example#/",
      "https://gateway.example",
      "not an address",
      "",
    ])
      expect(protectedGatewayUrl(url), url).toBe(false);
    // The form reads the address as typed, the client the address saved: they must agree.
    for (const url of [
      "wss://gateway.example",
      " wss://GATEWAY.example. ",
      "wss://gateway.example/",
      "wss://gateway.example#",
      "wss://gateway.example#/",
      "wss://gateway.example/#/",
      "wss://[::ffff:127.0.0.1]",
      "wss://user@gateway.example.com",
    ])
      expect(protectedGatewayUrl(validateGatewayUrl(url)), url).toBe(protectedGatewayUrl(url));
  });

  it("F-509: a full setup code's first pairing asks for the six, and its token is written with exactly the grant", async () => {
    const gateway = grantingGateway();
    const { client, storage } = fullClient(gateway);
    await client.start();
    await client.connectWithSetupCode({
      url: URL,
      bootstrapToken: CODE,
      expiresAtMs: Date.now() + 600_000,
    });
    await until(() => client.state.connection.status === "connected");
    expect(connectAt(gateway, 0)).toMatchObject({
      scopes: [...FULL_SCOPES],
      auth: { bootstrapToken: CODE },
    });
    expect(stored(storage)).toMatchObject({
      token: ISSUED,
      heldScopes: [...FULL_SCOPES],
      fullGrant: true,
    });
    client.stop();
  });

  it("F-509: a setup retry keeps full access while approval is pending and asks only for read after it ends", async () => {
    const gateway = new FakeGateway();
    let nextStep = "wait_then_retry";
    gateway.connectReply = () => ({
      ok: false,
      error: {
        code: "NOT_PAIRED",
        message: "pairing required",
        details: { code: "PAIRING_REQUIRED", requestId: "req-1", recommendedNextStep: nextStep },
      },
    });
    const { client } = fullClient(gateway);
    try {
      await client.start();
      await client.connectWithSetupCode({
        url: URL,
        bootstrapToken: CODE,
        expiresAtMs: Date.now() + 600_000,
      });
      await until(() => client.state.connection.status === "pairing");

      nextStep = "contact_owner";
      await client.retryNow();
      await until(() => client.state.connection.error?.code === "PAIRING_ENDED");
      expect(connectAt(gateway, -1)).toMatchObject({
        scopes: [...FULL_SCOPES],
        auth: { bootstrapToken: CODE },
      });

      const before = gateway.connects.length;
      await client.retryNow();
      await until(() => gateway.connects.length > before);
      const retry = connectAt(gateway, before);
      expect(retry.scopes).toEqual([...READ_SCOPES]);
      expect(retry.auth?.bootstrapToken).toBeUndefined();
    } finally {
      client.stop();
    }
  });

  it("F-509: a limited code refuses the six; nothing is kept and nothing smaller is asked for by itself", async () => {
    const gateway = new FakeGateway();
    gateway.connectReply = () => ({
      ok: false,
      error: {
        code: "UNAUTHORIZED",
        message: "bootstrap token invalid",
        details: { code: "AUTH_BOOTSTRAP_TOKEN_INVALID" },
      },
    });
    const { client, storage } = fullClient(gateway);
    await client.start();
    await client.connectWithSetupCode({
      url: URL,
      bootstrapToken: CODE,
      expiresAtMs: Date.now() + 600_000,
    });
    await until(() => client.state.connection.status === "error");
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
    expect(stored(storage)).toBe(null);
    for (const each of gateway.connects as ConnectParams[])
      expect(each.scopes).toEqual([...FULL_SCOPES]);
    client.stop();
  });

  const exact: Array<[string, string[], string[]]> = [
    ["questions alone", ["operator.questions"], ["operator.questions"]],
    ["admin alone", ["operator.admin"], ["operator.admin"]],
    [
      "read and pairing, and one it never asked for",
      ["operator.read", "operator.pairing", "operator.talk"],
      ["operator.read", "operator.pairing"],
    ],
  ];
  for (const [name, grant, held] of exact) {
    it(`keeps exactly what was granted by name (${name}), and a reconnect asks for no more`, async () => {
      const gateway = grantingGateway(grant);
      const { client, storage } = fullClient(gateway);
      await client.start();
      await client.connect({ url: URL, token: SHARED });
      await until(() => client.state.connection.status === "connected");
      expect(stored(storage)).toMatchObject({ heldScopes: held, fullGrant: true });
      gateway.dropAll();
      await until(() => gateway.connects.length === 2);
      await until(() => client.state.connection.status === "connected");
      expect(connectAt(gateway, 1).scopes).toEqual(held);
      client.stop();
    });
  }

  it("a reconnect whose grant narrowed, with the same token, narrows the record, and the next asks for that", async () => {
    let grant: string[] | null = null;
    const gateway = new FakeGateway();
    gateway.connectReply = (params) => {
      const { scopes, auth } = params as ConnectParams;
      return { ok: true, payload: helloOk(grant ?? scopes, auth?.deviceToken ?? ISSUED) };
    };
    const { client, storage } = fullClient(gateway);
    await client.start();
    await client.connect({ url: URL, token: SHARED });
    await until(() => client.state.connection.status === "connected");
    expect(stored(storage)?.heldScopes).toEqual([...FULL_SCOPES]);
    grant = [...READ_SCOPES];
    gateway.dropAll();
    await until(() => stored(storage)?.heldScopes.length === 1);
    expect(stored(storage)).toMatchObject({ token: ISSUED, heldScopes: [...READ_SCOPES] });
    gateway.dropAll();
    await until(() => gateway.connects.length === 3);
    expect(connectAt(gateway, 2).scopes).toEqual([...READ_SCOPES]);
    client.stop();
  });

  it("a malformed hello on a first full pairing writes nothing", async () => {
    const gateway = new FakeGateway();
    gateway.connectReply = () => ({
      ok: true,
      payload: {
        ...helloOk([...FULL_SCOPES], ISSUED),
        auth: { role: "operator", scopes: "operator.admin", deviceToken: ISSUED },
      },
    });
    const { client, storage } = fullClient(gateway);
    await client.start();
    await client.connect({ url: URL, token: SHARED });
    await until(() => gateway.connects.length >= 1);
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
    expect(stored(storage)).toBe(null);
    client.stop();
  });

  it("a full pairing's refused token ends the attempt: nothing asks for the six again until the person connects", async () => {
    const gateway = grantingGateway();
    const { client, storage } = fullClient(gateway);
    await client.start();
    await client.connect({ url: URL, token: SHARED });
    await until(() => client.state.connection.status === "connected");
    gateway.connectReply = () => ({
      ok: false,
      error: {
        code: "UNAUTHORIZED",
        message: "device token mismatch",
        details: { code: "AUTH_DEVICE_TOKEN_MISMATCH" },
      },
    });
    gateway.dropAll();
    await until(() => stored(storage) === null);
    // Waiting for approval from here on: every attempt can be seen, and none is granted.
    const pending = {
      ok: false as const,
      error: {
        code: "NOT_PAIRED",
        message: "device pairing required",
        details: { code: "PAIRING_REQUIRED", requestId: "req-2", deviceId: "device-1" },
      },
    };
    gateway.connectReply = () => pending;
    const before = gateway.connects.length;
    await client.retryNow();
    await until(() => gateway.connects.length > before);
    for (const each of (gateway.connects as ConnectParams[]).slice(before))
      expect(each.scopes).toEqual([...READ_SCOPES]);
    await client.connect({ url: URL, token: SHARED });
    await until(() => (gateway.connects.at(-1) as ConnectParams).scopes.length === 6);
    client.stop();
  });

  it("a full pairing's token asks for read alone on a host without secure storage", async () => {
    const gateway = grantingGateway();
    const record = JSON.stringify({
      token: "device-token",
      grantedScopes: FULL_SCOPES,
      heldScopes: FULL_SCOPES,
      fullGrant: true,
    });
    const storage = memoryStorage({
      connection: JSON.stringify({ url: URL, token: null }),
      [tokenKey(URL)]: record,
    });
    const { client } = fullClient(gateway, { storage, secure: async () => false });
    await client.start();
    await until(() => client.state.connection.status === "connected");
    expect(connectAt(gateway, 0).scopes).toEqual([...READ_SCOPES]);
    expect(stored(storage)?.heldScopes).toEqual([...FULL_SCOPES]);
    client.stop();
  });

  it("a setup grant is within the six only for the operator role and scopes it asked for", () => {
    const hello = (role: string, scopes: string[]) => ({
      protocol: PROTOCOL_VERSION,
      auth: { role, scopes } as never,
    });
    expect(setupGrant(hello("operator", [...FULL_SCOPES]), FULL_SCOPES)).toBe("within");
    expect(setupGrant(hello("operator", [...READ_SCOPES]), FULL_SCOPES)).toBe("within");
    expect(setupGrant(hello("operator", [...FULL_SCOPES, "operator.talk"]), FULL_SCOPES)).toBe(
      "other",
    );
    expect(setupGrant(hello("operator", []), FULL_SCOPES)).toBe("other");
    expect(setupGrant(hello("node", [...READ_SCOPES]), FULL_SCOPES)).toBe("other");
    expect(
      setupGrant(hello("operator", ["operator.sessions.read"]), ["operator.sessions.read"]),
    ).toBe("other");
    // Without full access, exactly read, as before.
    expect(setupGrant(hello("operator", [...READ_SCOPES]))).toBe("read");
    expect(setupGrant(hello("operator", [...FULL_SCOPES]))).toBe("other");
  });
});

describe("a client held to the interactive tier (`interactiveOnly`, the iOS app's)", () => {
  const HELD = { client: { interactiveOnly: true } };
  const NO_MORE = "This host asks for no admin or device access.";
  // The hello, an upgrade's target, the record an upgrade saves and a first pairing's record are
  // each capped again behind an earlier cap, so undoing one of those caps alone fails no test here.

  it("asks a first pairing at a protected address for the interactive tier alone, holds it from a gateway that grants all six, and asks for nothing more", async () => {
    const gateway = grantingGateway([...FULL_SCOPES]);
    const { client, storage } = fullClient(gateway, HELD);
    await client.start();
    await client.connect({ url: URL, token: SHARED });
    await until(() => client.state.connection.status === "connected");
    expect(connectAt(gateway, 0).scopes).toEqual([...INTERACTIVE_SCOPES]);
    expect(stored(storage)).toMatchObject({
      heldScopes: [...INTERACTIVE_SCOPES],
      fullGrant: true,
    });
    expect(client.state.connection).toMatchObject({
      scopes: [...INTERACTIVE_SCOPES],
      canWrite: true,
      canAdmin: false,
      fullPairing: true,
      fullOffer: null,
    });
    await expect(client.requestAccess("admin")).rejects.toThrow(NO_MORE);
    await expect(client.requestAccess("pairing")).rejects.toThrow(NO_MORE);
    await expect(
      client.requestFullControl({
        gatewayUrl: URL,
        deviceId: "device-1",
        stamp: gatewayStamp(client.state.connection),
      }),
    ).rejects.toThrow(NO_MORE);
    expect(gateway.calls("device.scopes.requestUpgrade")).toEqual([]);
    client.stop();
  });

  it("offers a read pairing no full control, and its request for access asks for the interactive tier", async () => {
    const gateway = grantingGateway();
    const storage = memoryStorage();
    const earlier = fullClient(gateway, { storage, client: { readOnly: true } }).client;
    await earlier.start();
    await earlier.connect({ url: URL, token: SHARED });
    await until(() => earlier.state.connection.status === "connected");
    earlier.stop();
    gateway.handlers["device.scopes.requestUpgrade"] = () => ({ requestId: "up-1" });
    const approval = deferred<unknown>();
    gateway.handlers["device.scopes.waitUpgrade"] = () => approval.promise;
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway-a" });
    const { client } = fullClient(gateway, { storage, ...HELD });
    await client.start({ resume: true });
    await until(
      () =>
        client.state.connection.status === "connected" &&
        client.state.connection.gatewayId !== null,
    );
    expect(connectAt(gateway, -1).scopes).toEqual([...READ_SCOPES]);
    expect(client.state.connection.fullOffer).toBeNull();
    await client.requestAccess();
    await until(() => client.state.connection.upgrade.status === "pending");
    expect(gateway.calls("device.scopes.requestUpgrade")).toEqual([
      { scopes: [...INTERACTIVE_SCOPES] },
    ]);
    // The owner grants all six: the rotated token is kept, and used, for the four.
    approval.resolve({
      status: "approved",
      requestId: "up-1",
      deviceToken: ROTATED,
      scopes: [...FULL_SCOPES],
    });
    await until(
      () => client.state.connection.canWrite && client.state.connection.status === "connected",
    );
    expect(stored(storage)).toMatchObject({ token: ROTATED, heldScopes: [...INTERACTIVE_SCOPES] });
    expect(stored(storage)).not.toHaveProperty("adminHeld");
    expect(connectAt(gateway, -1).scopes).toEqual([...INTERACTIVE_SCOPES]);
    expect(client.state.connection).toMatchObject({ canAdmin: false, fullOffer: null });
    client.stop();
  });

  /** A pairing a client with full access saved: all six, as a full pairing's record. */
  async function pairedWithSix(gateway: FakeGateway) {
    const storage = memoryStorage();
    const earlier = fullClient(gateway, { storage }).client;
    await earlier.start();
    await earlier.connect({ url: URL, token: SHARED });
    await until(() => earlier.state.connection.status === "connected");
    earlier.stop();
    expect(stored(storage)).toMatchObject({ heldScopes: [...FULL_SCOPES], fullGrant: true });
    return storage;
  }

  it("uses a pairing saved with all six only as far as the four, and leaves the saved record as it is", async () => {
    const gateway = grantingGateway([...FULL_SCOPES]);
    const storage = await pairedWithSix(gateway);
    const { client } = fullClient(gateway, { storage, ...HELD });
    await client.start({ resume: true });
    await until(() => client.state.connection.status === "connected");
    expect(connectAt(gateway, -1)).toMatchObject({
      scopes: [...INTERACTIVE_SCOPES],
      auth: { deviceToken: ISSUED },
    });
    expect(client.state.connection).toMatchObject({
      scopes: [...INTERACTIVE_SCOPES],
      canWrite: true,
      canAdmin: false,
    });
    await expect(client.requestAccess("admin")).rejects.toThrow(NO_MORE);
    // Read, and its token sent back as it was: what the record holds stays as another client saved it.
    expect(stored(storage)).toMatchObject({
      token: ISSUED,
      heldScopes: [...FULL_SCOPES],
      fullGrant: true,
    });
    client.stop();
  });

  it("keeps a replacement token's record to the four, whatever the record it replaces held", async () => {
    const gateway = grantingGateway([...FULL_SCOPES]);
    const storage = await pairedWithSix(gateway);
    gateway.connectReply = (params) => ({
      ok: true,
      payload: helloOk(
        [...FULL_SCOPES],
        (params as ConnectParams).auth?.deviceToken ? ROTATED : ISSUED,
      ),
    });
    const { client } = fullClient(gateway, { storage, ...HELD });
    await client.start({ resume: true });
    await until(() => stored(storage)?.token === ROTATED);
    expect(stored(storage)).toMatchObject({ heldScopes: [...INTERACTIVE_SCOPES] });
    expect(client.state.connection.canAdmin).toBe(false);
    client.stop();
  });
});
