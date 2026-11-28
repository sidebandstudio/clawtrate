// The setup connection (docs/design/setup.md §7, §19 "What the engine
// supplies"): the host's one-time code is sent once, kept in memory only, and
// the first device token is written only when the gateway granted the
// operator role and exactly `operator.read`.

import { describe, expect, it } from "vitest";
import {
  ClawtrateClient,
  SETUP_ENDPOINT_CHANGED,
  SETUP_PAIRING_APPEARED,
  SETUP_PAIRING_UNSAVED,
  SETUP_GRANT_REFUSED,
  setupGrant,
} from "../src/client.ts";
import { PROTOCOL_VERSION } from "@openclaw/gateway-protocol";
import { INTERACTIVE_SCOPES } from "../src/scopes.ts";
import { READ_AGAIN_TRIES } from "../src/read-again.ts";
import {
  deferred,
  FakeGateway,
  GatewayError,
  gatedStorage,
  helloOk,
  memoryStorage,
  sleep,
  testHost,
  tokenKey,
  until,
} from "./fake-gateway.ts";

const URL = "ws://127.0.0.1:19940";
const CODE = "setup-bootstrap-0123456789abcdefghijklmnopqrstuvw";
const FAST = { reconnect: { initialMs: 20, maxMs: 40 }, readAgainMs: 5 };
const LATER = () => Date.now() + 600_000;

type ConnectParams = {
  scopes: string[];
  role: string;
  auth?: { bootstrapToken?: string; token?: string; deviceToken?: string };
};

/** A gateway that answers the setup connect with the given auth block. */
function gatewayGranting(auth: Record<string, unknown>) {
  const gateway = new FakeGateway();
  gateway.connectReply = (params) => {
    const { auth: sent } = params as ConnectParams;
    if (sent?.deviceToken === "device-token")
      return { ok: true, payload: helloOk(["operator.read"], "device-token") };
    return { ok: true, payload: { ...helloOk(), auth } };
  };
  return gateway;
}

/** Every value the client wrote to storage, and its state, as one string. */
function everywhere(client: ClawtrateClient, storage: { data: Map<string, string> }): string {
  return JSON.stringify([...storage.data.entries()]) + JSON.stringify(client.state);
}

describe("the setup connection's token gate", () => {
  it("F-494 F-492: the host's code is sent once asking for read alone, the read token is written, and the code is in no storage or state", async () => {
    const gateway = gatewayGranting({
      role: "operator",
      scopes: ["operator.read"],
      deviceToken: "device-token",
    });
    const storage = memoryStorage();
    const client = new ClawtrateClient(testHost(gateway, storage), FAST);
    await client.start();
    await client.connectWithSetupCode({ url: URL, bootstrapToken: CODE, expiresAtMs: LATER() });
    await until(() => client.state.connection.status === "connected");

    const sent = gateway.connects[0] as ConnectParams;
    expect(sent.auth?.bootstrapToken).toBe(CODE);
    expect(sent.auth?.token).toBeUndefined();
    expect(sent.role).toBe("operator");
    expect(sent.scopes).toEqual(["operator.read"]);
    expect(JSON.parse(storage.data.get(tokenKey(URL))!)).toMatchObject({
      token: "device-token",
      heldScopes: ["operator.read"],
    });
    expect(JSON.parse(storage.data.get("connection")!)).toEqual({ url: URL, token: null });
    expect(everywhere(client, storage)).not.toContain(CODE);

    // A reconnect uses the device token; the code is never sent again.
    gateway.dropAll();
    await until(() => gateway.connects.length === 2);
    await until(() => client.state.connection.status === "connected");
    expect((gateway.connects[1] as ConnectParams).auth).toEqual({ deviceToken: "device-token" });
    client.stop();
  });

  const refused: Array<[string, Record<string, unknown>]> = [
    ["extra scopes", { role: "operator", scopes: ["operator.read", "operator.write"] }],
    ["no scopes", { role: "operator", scopes: [] }],
    ["another role", { role: "node", scopes: ["operator.read"] }],
    ["talk beside read", { role: "operator", scopes: ["operator.read", "operator.talk"] }],
  ];
  for (const [name, auth] of refused) {
    it(`F-492: a grant with ${name} writes nothing, saves no gateway and disconnects`, async () => {
      const gateway = gatewayGranting({ ...auth, deviceToken: "granted-token" });
      const storage = memoryStorage();
      const client = new ClawtrateClient(testHost(gateway, storage), FAST);
      await client.start();
      await client.connectWithSetupCode({ url: URL, bootstrapToken: CODE, expiresAtMs: LATER() });
      await until(() => client.state.connection.status === "error");

      expect(client.state.connection.error?.code).toBe(SETUP_GRANT_REFUSED);
      expect(client.state.connection.error?.message).toBe(
        "The gateway granted something other than read access, so Clawtrate disconnected.",
      );
      expect([...storage.data.keys()].filter((key) => key.startsWith("deviceToken:"))).toEqual([]);
      expect(storage.data.has("connection")).toBe(false);
      expect(everywhere(client, storage)).not.toContain("granted-token");
      expect(everywhere(client, storage)).not.toContain(CODE);
      // Nothing reconnects by itself, and nothing sends the code again.
      await sleep(200);
      expect(gateway.connects).toHaveLength(1);
      client.stop();
    });
  }

  it("F-492: a pairing whose save loses the token to another connection on this store ends in an error, never connected, and Retry sends nothing without a new consent", async () => {
    const gateway = gatewayGranting({
      role: "operator",
      scopes: ["operator.read"],
      deviceToken: "device-token",
    });
    // The hello's save waits while another connection on this store opens and closes unsaved.
    const reply = gateway.connectReply;
    let holdNext = false;
    gateway.connectReply = (params, url) => {
      holdNext = true;
      return reply(params, url);
    };
    const storage = memoryStorage();
    const held = deferred<void>();
    let waiting = false;
    const get = storage.get;
    storage.get = async (key) => {
      if (holdNext && key === tokenKey(URL)) {
        holdNext = false;
        waiting = true;
        await held.promise;
      }
      return get(key);
    };
    const client = new ClawtrateClient(testHost(gateway, storage), FAST);
    const statuses: string[] = [];
    client.store.subscribe(() => statuses.push(client.state.connection.status));
    const closing = new FakeGateway();
    closing.refuseConnections = true;
    const other = new ClawtrateClient(testHost(closing, storage), FAST);
    try {
      await client.start();
      await client.connectWithSetupCode({ url: URL, bootstrapToken: CODE, expiresAtMs: LATER() });
      await until(() => waiting);
      await other.connectForSetup(URL);
      await until(() => closing.sockets.some((socket) => socket.readyState === 3));
      other.stop();
      held.resolve();
      await until(() => ["error", "connected"].includes(client.state.connection.status));
      await sleep(30);
      expect(statuses).not.toContain("connected");
      expect(client.state.connection.error?.code).toBe(SETUP_PAIRING_UNSAVED);
      expect(storage.data.has(tokenKey(URL))).toBe(false);
      // Another connection saves a pairing for the address afterwards: Retry sends nothing,
      // since the person never agreed to use it.
      storage.data.set(
        tokenKey(URL),
        JSON.stringify({
          token: "device-token",
          grantedScopes: ["operator.read"],
          heldScopes: ["operator.read"],
        }),
      );
      const sent = gateway.connects.length;
      await client.retryNow();
      await sleep(60);
      expect(gateway.connects.length).toBe(sent);
    } finally {
      held.resolve();
      other.stop();
      client.stop();
    }
  });

  it("F-492: a pairing whose save comes after an approved rotation of the same token keeps the rotated token and ends in an error", async () => {
    const storage = memoryStorage();
    // Another client on this store is connected with the shared token, with nothing saved, and
    // waits for an access request to be approved.
    const approval = deferred<unknown>();
    const otherGateway = new FakeGateway();
    otherGateway.connectReply = (params) => ({
      ok: true,
      payload: helloOk((params as ConnectParams).scopes),
    });
    otherGateway.handlers["device.scopes.requestUpgrade"] = () => ({ requestId: "up-1" });
    otherGateway.handlers["device.scopes.waitUpgrade"] = () => approval.promise;
    const other = new ClawtrateClient(testHost(otherGateway, storage), FAST);
    // The setup's hello save waits, and so does the rotation's write once it has started.
    const gateway = gatewayGranting({
      role: "operator",
      scopes: ["operator.read"],
      deviceToken: "device-token",
    });
    const reply = gateway.connectReply;
    let holdNext = false;
    gateway.connectReply = (params, url) => {
      holdNext = true;
      return reply(params, url);
    };
    const helloHeld = deferred<void>();
    let helloWaiting = false;
    const get = storage.get;
    storage.get = async (key) => {
      if (holdNext && key === tokenKey(URL)) {
        holdNext = false;
        helloWaiting = true;
        await helloHeld.promise;
      }
      return get(key);
    };
    const writeHeld = deferred<void>();
    let writeWaiting = false;
    const set = storage.set;
    storage.set = async (key, value) => {
      if (key === tokenKey(URL) && value.includes('"token-R"')) {
        writeWaiting = true;
        await writeHeld.promise;
      }
      return set(key, value);
    };
    const client = new ClawtrateClient(testHost(gateway, storage), FAST);
    const statuses: string[] = [];
    client.store.subscribe(() => statuses.push(client.state.connection.status));
    try {
      await client.start();
      await other.connect({ url: URL, token: "shared" });
      await until(() => other.state.connection.status === "connected");
      await other.requestAccess();
      await until(() => other.state.connection.upgrade.status === "pending");
      await client.connectWithSetupCode({ url: URL, bootstrapToken: CODE, expiresAtMs: LATER() });
      await until(() => helloWaiting);
      approval.resolve({
        status: "approved",
        requestId: "up-1",
        deviceToken: "token-R",
        scopes: [...INTERACTIVE_SCOPES],
      });
      await until(() => writeWaiting);
      // The setup's token is staged and its save queued behind the rotation's write. The other
      // client stops, so no reconnect of its own opens a socket after the rotation.
      helloHeld.resolve();
      await sleep(30);
      other.stop();
      writeHeld.resolve();
      await until(() => ["error", "connected"].includes(client.state.connection.status));
      await sleep(30);
      expect(JSON.parse(storage.data.get(tokenKey(URL))!).token).toBe("token-R");
      expect(statuses).not.toContain("connected");
      expect(client.state.connection.error?.code).toBe(SETUP_PAIRING_UNSAVED);
    } finally {
      helloHeld.resolve();
      writeHeld.resolve();
      other.stop();
      client.stop();
    }
  });

  it("F-492: a connection cancelled before its grant is checked writes nothing", async () => {
    const gateway = gatewayGranting({
      role: "operator",
      scopes: ["operator.read"],
      deviceToken: "device-token",
    });
    const storage = gatedStorage();
    const replied = gateway.connectReply;
    // The lifecycle reads the stored token before it stores the new one: hold that read.
    gateway.connectReply = (params, url) => {
      storage.hold(tokenKey(URL));
      return replied(params, url);
    };
    const client = new ClawtrateClient(testHost(gateway, storage), FAST);
    await client.start();
    await client.connectWithSetupCode({ url: URL, bootstrapToken: CODE, expiresAtMs: LATER() });
    await until(() => storage.waiting(tokenKey(URL)) > 0);
    await client.disconnect();
    storage.release(tokenKey(URL));
    await sleep(100);

    expect(storage.data.has(tokenKey(URL))).toBe(false);
    expect(storage.data.has("connection")).toBe(false);
    expect(client.state.connection.status).toBe("idle");
    client.stop();
  });

  it("F-494 F-492: a refused code ends in its own error, is forgotten and is not sent again", async () => {
    const gateway = new FakeGateway();
    gateway.connectReply = () => ({
      ok: false,
      error: {
        code: "INVALID_REQUEST",
        message: "unauthorized: setup code invalid, expired, revoked, or already used",
        details: { code: "AUTH_BOOTSTRAP_TOKEN_INVALID", canRetryWithDeviceToken: false },
      },
    });
    const storage = memoryStorage();
    const client = new ClawtrateClient(testHost(gateway, storage), FAST);
    await client.start();
    await client.connectWithSetupCode({ url: URL, bootstrapToken: CODE, expiresAtMs: LATER() });
    await until(() => client.state.connection.status === "error");
    expect(client.state.connection.error?.code).toBe("AUTH_BOOTSTRAP_TOKEN_INVALID");
    await sleep(200);
    expect(gateway.connects).toHaveLength(1);
    // A retry has no code left to send, and sends nothing else in its place.
    await client.retryNow();
    await sleep(200);
    expect(gateway.connects).toHaveLength(1);
    expect(client.state.connection.error?.code).toBe("AUTH_BOOTSTRAP_TOKEN_INVALID");
    expect(everywhere(client, storage)).not.toContain(CODE);
    client.stop();
  });

  it("F-492: a Retry after a refused code sends no pairing saved meanwhile, and asks for a new consent", async () => {
    const gateway = new FakeGateway();
    gateway.connectReply = () => ({
      ok: false,
      error: {
        code: "INVALID_REQUEST",
        message: "unauthorized: setup code invalid",
        details: { code: "AUTH_BOOTSTRAP_TOKEN_INVALID", canRetryWithDeviceToken: false },
      },
    });
    const storage = memoryStorage();
    const client = new ClawtrateClient(testHost(gateway, storage), FAST);
    await client.start();
    await client.connectWithSetupCode({ url: URL, bootstrapToken: CODE, expiresAtMs: LATER() });
    await until(() => client.state.connection.error?.code === "AUTH_BOOTSTRAP_TOKEN_INVALID");
    // A pairing for this address is saved meanwhile (another window, another setup).
    storage.data.set(
      tokenKey(URL),
      JSON.stringify({
        token: "device-token",
        grantedScopes: ["operator.read"],
        heldScopes: ["operator.read"],
      }),
    );
    await client.retryNow();
    await until(() => client.state.connection.error?.code === SETUP_PAIRING_APPEARED);
    await sleep(100);
    expect(gateway.connects).toHaveLength(1);
    expect(JSON.stringify(gateway.connects)).not.toContain("device-token");
    client.stop();
  });

  it("F-492: a setup pairing that waits for the owner's approval still completes once approved", async () => {
    const gateway = new FakeGateway();
    let approved = false;
    gateway.connectReply = (params) => {
      const { auth } = params as ConnectParams;
      expect(auth?.bootstrapToken).toBe(CODE);
      if (!approved)
        return {
          ok: false,
          error: {
            code: "INVALID_REQUEST",
            message: "pairing required",
            details: { code: "PAIRING_REQUIRED", requestId: "r-1" },
          },
        };
      return { ok: true, payload: helloOk(["operator.read"], "device-token") };
    };
    const storage = memoryStorage();
    const client = new ClawtrateClient(testHost(gateway, storage), FAST);
    await client.start();
    await client.connectWithSetupCode({ url: URL, bootstrapToken: CODE, expiresAtMs: LATER() });
    await until(() => client.state.connection.status === "pairing");
    approved = true;
    await until(() => client.state.connection.status === "connected", 15_000);
    expect(JSON.parse(storage.data.get(tokenKey(URL))!).token).toBe("device-token");
    client.stop();
  }, 20_000);

  it("F-492: nothing answering on the port ends in its own error without retrying", async () => {
    const gateway = new FakeGateway();
    gateway.refuseConnections = true;
    const client = new ClawtrateClient(testHost(gateway, memoryStorage()), FAST);
    await client.start();
    await client.connectWithSetupCode({ url: URL, bootstrapToken: CODE, expiresAtMs: LATER() });
    await until(() => client.state.connection.status === "error");
    expect(client.state.connection.error?.code).toBe("UNREACHABLE");
    const attempts = gateway.sockets.length;
    await sleep(200);
    expect(gateway.sockets).toHaveLength(attempts);
    client.stop();
  });

  it("F-492: a gateway that asks before every device ends on the pairing screen, and approval then writes the read token", async () => {
    const gateway = new FakeGateway();
    let approved = false;
    gateway.connectReply = (params) => {
      const { auth } = params as ConnectParams;
      if (!approved)
        return {
          ok: false,
          error: {
            code: "NOT_PAIRED",
            message: "device pairing required",
            details: {
              code: "PAIRING_REQUIRED",
              requestId: "e5eb4aa8-175f-40f1-bc7a-8f15cfc40942",
              deviceId: "device-1",
              requestedScopes: ["operator.read"],
            },
          },
        };
      expect(auth?.bootstrapToken).toBe(CODE);
      return { ok: true, payload: helloOk(["operator.read"], "device-token") };
    };
    const storage = memoryStorage();
    const client = new ClawtrateClient(testHost(gateway, storage), FAST);
    await client.start();
    await client.connectWithSetupCode({ url: URL, bootstrapToken: CODE, expiresAtMs: LATER() });
    await until(() => client.state.connection.status === "pairing");
    // This device, the scopes it asked for and the pending-devices instruction: no request field.
    expect(client.state.connection.pairing).toMatchObject({
      requestId: "",
      deviceId: "device-1",
      requestedScopes: ["operator.read"],
      approveCommand: "openclaw devices list",
    });
    expect(storage.data.has(tokenKey(URL))).toBe(false);
    approved = true;
    await client.retryNow();
    await until(() => client.state.connection.status === "connected");
    expect(JSON.parse(storage.data.get(tokenKey(URL))!).heldScopes).toEqual(["operator.read"]);
    expect(everywhere(client, storage)).not.toContain(CODE);
    client.stop();
  });

  it("F-494: an expired code is never sent", async () => {
    const gateway = gatewayGranting({ role: "operator", scopes: ["operator.read"] });
    const client = new ClawtrateClient(testHost(gateway, memoryStorage()), FAST);
    await client.start();
    await client.connectWithSetupCode({
      url: URL,
      bootstrapToken: CODE,
      expiresAtMs: Date.now() - 1,
    });
    // An initial pairing whose plan carries no code sends no frame at all, with or without auth.
    await until(() => client.state.connection.status === "error");
    expect(client.state.connection.error?.code).toBe(SETUP_ENDPOINT_CHANGED);
    expect(gateway.sockets.length).toBeGreaterThan(0);
    expect(gateway.connects).toHaveLength(0);
    client.stop();
  });

  it("F-492: the grant check accepts the operator role with exactly read, on this protocol, and nothing else", () => {
    const hello = (auth: Record<string, unknown>, protocol: number = PROTOCOL_VERSION) =>
      ({ protocol, auth }) as Parameters<typeof setupGrant>[0];
    expect(setupGrant(hello({ role: "operator", scopes: ["operator.read"] }))).toBe("read");
    expect(setupGrant(hello({ role: "operator", scopes: ["operator.read"] }, 3))).toBe("other");
    expect(setupGrant(hello({ role: "operator", scopes: ["operator.write"] }))).toBe("other");
    expect(setupGrant(hello({ role: "operator", scopes: ["operator.admin"] }))).toBe("other");
    expect(setupGrant(hello({ role: "operator" }))).toBe("other");
    expect(setupGrant(hello({ scopes: ["operator.read"] }))).toBe("other");
    expect(setupGrant(hello({ role: "node", scopes: ["operator.read"] }))).toBe("other");
  });
});

describe("a setup connection's other reads", () => {
  it("F-492: a failed read beside the bots, such as the preferences, says fixed words, never the gateway's own", async () => {
    const gateway = new FakeGateway();
    gateway.connectReply = () => ({
      ok: true,
      payload: helloOk(["operator.read"], "device-token"),
    });
    const secret = "gateway-says-internal-path-/srv/secret-9f2c";
    const fail = () => {
      throw new GatewayError({ code: "UNAVAILABLE", message: secret });
    };
    gateway.handlers["users.prefs.get"] = fail;
    const { client, everything } = recorded(gateway);
    await client.start();
    await client.connectWithSetupCode({ url: URL, bootstrapToken: CODE, expiresAtMs: LATER() });
    await until(() => client.state.discovery.status === "ready");
    // Logged once the read's own retries give up, however long they take under load.
    await until(() => everything().includes("users.prefs.get failed on the setup connection"));
    expect(everything()).not.toContain(secret);
    client.stop();
  });
});

describe("a setup connection's late failures", () => {
  it("F-492: a session read sent on the setup connection that fails after a replacement logs fixed words", async () => {
    const gateway = new FakeGateway();
    gateway.connectReply = () => ({
      ok: true,
      payload: helloOk(["operator.read"], "device-token"),
    });
    const { client, everything } = recorded(gateway);
    await client.start();
    await client.connectWithSetupCode({ url: URL, bootstrapToken: CODE, expiresAtMs: LATER() });
    await until(() => client.state.discovery.status === "ready");
    // A refresh of the task list goes out on the setup connection and doesn't answer.
    const listed = deferred<object>();
    const secret = "gateway-says-internal-path-/srv/secret-7d1e";
    gateway.handlers["sessions.list"] = () => listed.promise;
    gateway.emit("sessions.changed", { reason: "fixture" });
    await until(() => gateway.calls("sessions.list").length > 0);
    // An ordinary connection replaces it; the old read fails only then.
    await client.connect({ url: "ws://127.0.0.1:19941", token: "typed-shared-token-0123456789" });
    listed.reject(new GatewayError({ code: "UNAVAILABLE", message: secret }));
    await sleep(200);
    const text = everything();
    expect(text).not.toContain(secret);
    expect(text).not.toMatch(/sessions\.list failed: /);
    client.stop();
  });
});

/** A client whose every published state and log line is kept, as text. */
function recorded(gateway: FakeGateway, storage = memoryStorage()) {
  const logs: string[] = [];
  const host = {
    ...testHost(gateway, storage),
    log: (_level: string, line: string) => void logs.push(line),
  };
  const client = new ClawtrateClient(host, FAST);
  const snapshots: string[] = [];
  client.store.subscribe((state) => snapshots.push(JSON.stringify(state)));
  return { client, storage, everything: () => [...snapshots, ...logs].join("\n") };
}

describe("what a setup connection publishes, whatever the gateway sends", () => {
  it("F-494: a refusal that echoes the code puts it in no state, snapshot or log line", async () => {
    const gateway = new FakeGateway();
    gateway.connectReply = () => ({
      ok: false,
      error: {
        code: "INVALID_REQUEST",
        message: `unauthorized: setup code ${CODE} invalid`,
        details: { code: "AUTH_BOOTSTRAP_TOKEN_INVALID", remediationHint: `retry without ${CODE}` },
      },
    });
    const { client, everything } = recorded(gateway);
    await client.start();
    await client.connectWithSetupCode({ url: URL, bootstrapToken: CODE, expiresAtMs: LATER() });
    await until(() => client.state.connection.status === "error");
    expect(client.state.connection.error).toMatchObject({
      code: "AUTH_BOOTSTRAP_TOKEN_INVALID",
      message: "The one-time code didn't work.",
      hint: null,
    });
    expect(everything()).not.toContain(CODE);
    client.stop();
  });

  it("F-494: a pairing that echoes the code in its request, hint and scopes keeps it out of state", async () => {
    const gateway = new FakeGateway();
    gateway.connectReply = () => ({
      ok: false,
      error: {
        code: "NOT_PAIRED",
        message: `pairing required for ${CODE}`,
        details: {
          code: "PAIRING_REQUIRED",
          requestId: CODE,
          deviceId: `device-${CODE}`,
          remediationHint: `approve ${CODE}`,
          requestedScopes: ["operator.read", CODE],
        },
      },
    });
    const { client, everything } = recorded(gateway);
    await client.start();
    await client.connectWithSetupCode({ url: URL, bootstrapToken: CODE, expiresAtMs: LATER() });
    await until(() => client.state.connection.status === "pairing");
    expect(everything()).not.toContain(CODE);
    client.stop();
  });

  it("F-492: a reconnect right after a read-only first pairing uses and stores read only, whatever is granted", async () => {
    const gateway = new FakeGateway();
    let connects = 0;
    gateway.connectReply = () =>
      (connects += 1) === 1
        ? { ok: true, payload: helloOk(["operator.read"], "device-token") }
        : { ok: true, payload: helloOk(["operator.read", "operator.write"], "wider-token") };
    const storage = memoryStorage();
    const client = new ClawtrateClient(testHost(gateway, storage), FAST);
    await client.start();
    await client.connectWithSetupCode({ url: URL, bootstrapToken: CODE, expiresAtMs: LATER() });
    await until(() => client.state.connection.status === "connected");
    gateway.dropAll();
    await until(() => connects === 2 && client.state.connection.status === "connected");
    expect(client.state.connection.scopes).toEqual(["operator.read"]);
    expect(client.state.connection.canWrite).toBe(false);
    expect(JSON.parse(storage.data.get(tokenKey(URL))!)).toMatchObject({
      token: "wider-token",
      grantedScopes: ["operator.read"],
      heldScopes: ["operator.read"],
    });
    client.stop();
  });

  it("F-515: a setup hello on another protocol writes nothing and ends on the protocol notice", async () => {
    const gateway = gatewayGranting({
      role: "operator",
      scopes: ["operator.read"],
      deviceToken: "device-token",
    });
    const replied = gateway.connectReply;
    gateway.connectReply = (params, url) => {
      const reply = replied(params, url);
      return reply.ok
        ? { ok: true, payload: { ...(reply.payload as object), protocol: 3 } }
        : reply;
    };
    const storage = memoryStorage();
    const client = new ClawtrateClient(testHost(gateway, storage), FAST);
    await client.start();
    await client.connectWithSetupCode({ url: URL, bootstrapToken: CODE, expiresAtMs: LATER() });
    await until(() => client.state.connection.status === "error");
    expect(client.state.connection.error?.code).toBe("PROTOCOL_MISMATCH");
    expect(storage.data.has(tokenKey(URL))).toBe(false);
    client.stop();
  });
});

describe("the setup connection's endpoint check", () => {
  it("S7: retries stop when the setup listener or description no longer passes", async () => {
    const gateway = new FakeGateway();
    gateway.connectReply = () => ({
      ok: false,
      error: {
        code: "NOT_PAIRED",
        message: "device pairing required",
        details: { code: "PAIRING_REQUIRED", requestId: "e5eb4aa8-175f-40f1-bc7a-8f15cfc40942" },
      },
    });
    const active = { passes: true };
    const storage = memoryStorage();
    const client = new ClawtrateClient(testHost(gateway, storage), FAST);
    await client.start();
    await client.connectWithSetupCode(
      { url: URL, bootstrapToken: CODE, expiresAtMs: LATER() },
      { check: () => active.passes },
    );
    await until(() => client.state.connection.status === "pairing");
    expect(gateway.sockets).toHaveLength(1);
    active.passes = false;
    // The pairing's own retry, then the person's.
    await sleep(3_500);
    await client.retryNow();
    await sleep(100);
    expect(gateway.sockets).toHaveLength(1);
    expect(client.state.connection.error?.code).toBe(SETUP_ENDPOINT_CHANGED);
    expect([...storage.data.keys()].filter((key) => key.startsWith("deviceToken:"))).toEqual([]);
    client.stop();
  }, 10_000);

  it("S8: removing the description during signing sends no setup credentials", async () => {
    const gateway = new FakeGateway();
    gateway.connectReply = () => ({
      ok: true,
      payload: helloOk(["operator.read"], "device-token"),
    });
    const active = { passes: true };
    const signing = deferred<string>();
    const storage = memoryStorage();
    const host = testHost(gateway, storage);
    let signs = 0;
    const client = new ClawtrateClient(
      {
        ...host,
        signer: {
          ...host.signer,
          sign: () => {
            signs += 1;
            // The description goes while this device signs the connect.
            active.passes = false;
            return signing.promise;
          },
        },
      },
      FAST,
    );
    await client.start();
    await client.connectWithSetupCode(
      { url: URL, bootstrapToken: CODE, expiresAtMs: LATER() },
      { check: () => active.passes },
    );
    await until(() => signs === 1);
    signing.resolve("signature");
    await until(() => client.state.connection.status === "error");
    await sleep(100);
    expect(gateway.connects).toEqual([]);
    expect(client.state.connection.error?.code).toBe(SETUP_ENDPOINT_CHANGED);
    expect([...storage.data.keys()].filter((key) => key.startsWith("deviceToken:"))).toEqual([]);
    expect(everywhere(client, storage)).not.toContain(CODE);
    client.stop();
  });

  it("F-492: a setup connection opens no socket when the host's check of its listener fails, and sends no code", async () => {
    const gateway = gatewayGranting({
      role: "operator",
      scopes: ["operator.read"],
      deviceToken: "device-token",
    });
    const storage = memoryStorage();
    const client = new ClawtrateClient(testHost(gateway, storage), FAST);
    await client.start();
    await client.connectWithSetupCode(
      { url: URL, bootstrapToken: CODE, expiresAtMs: LATER() },
      { check: () => false },
    );
    await until(() => client.state.connection.status === "error");
    expect(client.state.connection.error?.code).toBe(SETUP_ENDPOINT_CHANGED);
    expect(gateway.sockets).toHaveLength(0);
    expect(storage.data.has(tokenKey(URL))).toBe(false);
    expect(everywhere(client, storage)).not.toContain(CODE);
    client.stop();
  });

  it("F-492: while a pairing waits, a retry after the listener changed opens no second socket", async () => {
    const gateway = new FakeGateway();
    let approved = false;
    gateway.connectReply = () =>
      approved
        ? { ok: true, payload: helloOk(["operator.read"], "device-token") }
        : {
            ok: false,
            error: {
              code: "NOT_PAIRED",
              message: "device pairing required",
              details: {
                code: "PAIRING_REQUIRED",
                requestId: "e5eb4aa8-175f-40f1-bc7a-8f15cfc40942",
              },
            },
          };
    let same = true;
    const storage = memoryStorage();
    const client = new ClawtrateClient(testHost(gateway, storage), FAST);
    await client.start();
    await client.connectWithSetupCode(
      { url: URL, bootstrapToken: CODE, expiresAtMs: LATER() },
      { check: () => same },
    );
    await until(() => client.state.connection.status === "pairing");
    expect(gateway.sockets).toHaveLength(1);
    same = false;
    approved = true;
    await client.retryNow();
    await until(() => client.state.connection.error?.code === SETUP_ENDPOINT_CHANGED);
    expect(gateway.sockets).toHaveLength(1);
    expect(storage.data.has(tokenKey(URL))).toBe(false);
    client.stop();
  });
});

describe("what a setup connection publishes", () => {
  const BOOT = "fixture-bootstrap-ZZqv8Lw0eXk2Rj9TaNf5Hc1UbYm7Pd4Gs";
  const NEW_TOKEN = "fixture-device-token-QQ3v8Lw0eXk2Rj9TaNf5Hc1";
  const forms = (secret: string) => [
    secret,
    encodeURIComponent(secret),
    (globalThis as unknown as { btoa(text: string): string }).btoa(secret),
    JSON.stringify(secret).slice(1, -1),
  ];

  /** A setup connection to a gateway whose replies echo the code; everything published, as text. */
  async function echoed(
    configure: (gateway: FakeGateway) => void,
    settle: (client: ClawtrateClient) => boolean,
  ) {
    const gateway = new FakeGateway();
    configure(gateway);
    const storage = memoryStorage();
    const logs: string[] = [];
    const snapshots: string[] = [];
    const client = new ClawtrateClient(
      { ...testHost(gateway, storage), log: (_level, line) => void logs.push(line) },
      FAST,
    );
    client.store.subscribe((state) => snapshots.push(JSON.stringify(state)));
    await client.start();
    await client.connectWithSetupCode({ url: URL, bootstrapToken: BOOT, expiresAtMs: LATER() });
    await until(() => settle(client));
    await sleep(30);
    client.stop();
    const published = [...snapshots, JSON.stringify(client.state), ...logs].join("\n");
    return { published, storage, client };
  }
  const refusal = (error: Record<string, unknown>) => (gateway: FakeGateway) => {
    gateway.connectReply = () => ({ ok: false, error: error as never });
  };
  const failed = (client: ClawtrateClient) => client.state.connection.status === "error";

  const cases: Array<
    [string, (gateway: FakeGateway) => void, (client: ClawtrateClient) => boolean]
  > = [
    ["its outer code", refusal({ code: BOOT, message: "refused" }), failed],
    [
      "its inner code",
      refusal({ code: "INVALID_REQUEST", message: "refused", details: { code: BOOT } }),
      failed,
    ],
    ["its message", refusal({ code: "INVALID_REQUEST", message: `bad ${BOOT}` }), failed],
    [
      "its hint",
      refusal({ code: "INVALID_REQUEST", message: "refused", details: { remediationHint: BOOT } }),
      failed,
    ],
    [
      "a pairing's fields",
      refusal({
        code: "NOT_PAIRED",
        message: BOOT,
        details: {
          code: "PAIRING_REQUIRED",
          requestId: BOOT,
          deviceId: BOOT,
          requestedScopes: [BOOT],
          remediationHint: BOOT,
        },
      }),
      (client) => client.state.connection.status === "pairing",
    ],
    [
      "a terminal pairing",
      refusal({
        code: "NOT_PAIRED",
        message: BOOT,
        details: { code: "PAIRING_REQUIRED", requestId: BOOT, recommendedNextStep: BOOT },
      }),
      // A pairing the gateway says not to wait on ends the setup connection.
      (client) => client.state.connection.error?.code === "PAIRING_ENDED",
    ],
    [
      "a close reason",
      (gateway) => {
        gateway.connectReply = () => {
          for (const socket of gateway.sockets) socket.close(1008, BOOT);
          return { ok: false, error: { code: "INVALID_REQUEST", message: "closed" } };
        };
      },
      failed,
    ],
  ];
  for (const [name, configure, settle] of cases) {
    it(`F-494: a setup refusal that echoes the code in ${name} publishes it nowhere`, async () => {
      const { published, storage } = await echoed(configure, settle);
      for (const form of forms(BOOT)) expect(published).not.toContain(form);
      expect([...storage.data.keys()].filter((key) => key.startsWith("deviceToken:"))).toEqual([]);
    });
  }

  it("F-494: a setup pairing shows this device and the scopes it asked for, whatever the gateway's request says", async () => {
    const { client } = await echoed(
      refusal({
        code: "NOT_PAIRED",
        message: "pairing",
        details: {
          code: "PAIRING_REQUIRED",
          requestId: "e5eb4aa8-175f-40f1-bc7a-8f15cfc40942",
          deviceId: "another-device",
          requestedScopes: ["operator.admin"],
        },
      }),
      (c) => c.state.connection.status === "pairing",
    );
    expect(client.state.connection.pairing).toMatchObject({
      requestId: "",
      deviceId: "device-1",
      requestedScopes: ["operator.read"],
    });
  });

  it("F-494: a refusal that arrives for a setup connection already replaced changes nothing of the new one", async () => {
    const gateway = new FakeGateway();
    const OTHER = "ws://127.0.0.1:19960";
    const holder: { client?: ClawtrateClient } = {};
    gateway.connectReply = (_params, url) => {
      if (url === URL) {
        // The person chose another gateway while the setup connection was being refused.
        void holder.client!.connect({ url: OTHER, token: "typed-token" });
        return {
          ok: false,
          error: { code: "INVALID_REQUEST", message: BOOT, details: { code: "X" } },
        };
      }
      return { ok: true, payload: helloOk(["operator.read"], "device-token") };
    };
    const client = new ClawtrateClient(testHost(gateway, memoryStorage()), FAST);
    holder.client = client;
    await client.start();
    await client.connectWithSetupCode({ url: URL, bootstrapToken: BOOT, expiresAtMs: LATER() });
    await until(() => client.state.connection.status === "connected");
    await sleep(50);
    expect(client.state.connection.gatewayUrl).toBe(OTHER);
    expect(client.state.connection.error).toBeNull();
    expect(JSON.stringify(client.state)).not.toContain("SETUP_CONNECT_REFUSED");
    client.stop();
  });

  it("F-494: a refused setup connection publishes a fixed code, never the gateway's", async () => {
    const { client } = await echoed(
      refusal({ code: "INVALID_REQUEST", message: "x", details: { code: "SOMETHING_ELSE" } }),
      failed,
    );
    expect(client.state.connection.error).toEqual({
      code: "SETUP_CONNECT_REFUSED",
      message: "The gateway refused the setup connection.",
      hint: null,
    });
  });

  for (const mismatch of [false, true]) {
    it(`F-494: a hello whose version echoes the code publishes no version${mismatch ? ", on another protocol" : ""}`, async () => {
      const { published, client } = await echoed(
        (gateway) => {
          const hello = helloOk(["operator.read"], NEW_TOKEN);
          gateway.connectReply = () => ({
            ok: true,
            payload: {
              ...hello,
              protocol: hello.protocol + Number(mismatch),
              server: { ...hello.server, version: BOOT },
            },
          });
        },
        (c) => c.state.connection.status === (mismatch ? "error" : "connected"),
      );
      for (const form of forms(BOOT)) expect(published).not.toContain(form);
      expect(client.state.connection.serverVersion).toBeNull();
    });
  }

  const UPDATE = { currentVersion: "2026.10.6", latestVersion: "2026.11.6", channel: "latest" };

  it("F-494: an update report that arrives while a setup connection is open is not kept", async () => {
    const gateway = new FakeGateway();
    gateway.connectReply = () => ({ ok: true, payload: helloOk(["operator.read"], NEW_TOKEN) });
    // Setup lasts until its first read of bots completes: held, the connection stays setup's.
    const held = new Promise<never>(() => {});
    gateway.handlers["agents.list"] = () => held;
    const client = new ClawtrateClient(testHost(gateway, memoryStorage()), FAST);
    await client.start();
    await client.connectWithSetupCode({ url: URL, bootstrapToken: BOOT, expiresAtMs: LATER() });
    await until(() => client.state.connection.status === "connected");
    gateway.emit("update.available", { updateAvailable: UPDATE });
    await sleep(30);
    expect(client.state.connection.openclawUpdate).toBeNull();
    client.stop();
  });

  /** A setup connection whose first read of bots waits for `release`, and how many hellos it got. */
  async function heldSetup(hello: (gateway: FakeGateway) => void, bots: "succeed" | "fail") {
    const gateway = new FakeGateway();
    let hellos = 0;
    const reply = helloOk(["operator.read"], NEW_TOKEN);
    gateway.connectReply = () => {
      hellos += 1;
      return { ok: true, payload: reply };
    };
    hello(gateway);
    const list = gateway.handlers["agents.list"]!;
    const gate = deferred<void>();
    let reads = 0;
    gateway.handlers["agents.list"] = async (params) => {
      await gate.promise;
      // "fail": the first read and every try again fail, and a retry's read succeeds.
      if (bots === "fail" && reads++ <= READ_AGAIN_TRIES)
        throw new GatewayError({ code: "UNAVAILABLE", message: "busy" });
      return list(params);
    };
    const client = new ClawtrateClient(testHost(gateway, memoryStorage()), FAST);
    await client.start();
    await client.connectWithSetupCode({ url: URL, bootstrapToken: BOOT, expiresAtMs: LATER() });
    await until(() => client.state.connection.status === "connected");
    return { gateway, client, release: () => gate.resolve(), hellos: () => hellos };
  }
  const withUpdate = (gateway: FakeGateway) => {
    const reply = helloOk(["operator.read"], NEW_TOKEN);
    const counted = gateway.connectReply!;
    gateway.connectReply = (...args: Parameters<typeof counted>) => {
      counted(...args);
      return {
        ok: true,
        payload: { ...reply, snapshot: { ...reply.snapshot, updateAvailable: UPDATE } },
      };
    };
  };

  it("F-494: a setup that succeeds ends on the same connection, with no new hello", async () => {
    const { client, release, hellos } = await heldSetup(() => {}, "succeed");
    expect(hellos()).toBe(1);
    release();
    await until(() => client.state.discovery.status === "ready");
    await sleep(30);
    expect(hellos()).toBe(1);
    client.stop();
  });

  it("F-494: the setup hello's update report is held, then shown once setup succeeds", async () => {
    const { client, release, hellos } = await heldSetup(withUpdate, "succeed");
    expect(client.state.connection.openclawUpdate).toBeNull();
    release();
    await until(() => client.state.connection.openclawUpdate !== null);
    expect(client.state.connection.openclawUpdate).toEqual({
      current: "2026.10.6",
      latest: "2026.11.6",
      channel: "latest",
    });
    expect(hellos()).toBe(1);
    client.stop();
  });

  it("F-494: an update report during setup is held, then shown once setup succeeds", async () => {
    const { gateway, client, release } = await heldSetup(() => {}, "succeed");
    gateway.emit("update.available", { updateAvailable: UPDATE });
    await sleep(30);
    expect(client.state.connection.openclawUpdate).toBeNull();
    release();
    await until(() => client.state.connection.openclawUpdate !== null);
    expect(client.state.connection.openclawUpdate).toMatchObject({ latest: "2026.11.6" });
    client.stop();
  });

  it("F-494: a setup that fails drops its update report, even if Try again then succeeds with no new hello", async () => {
    const { client, release, hellos } = await heldSetup(withUpdate, "fail");
    release();
    await until(() => client.state.discovery.status === "error");
    expect(client.state.connection.openclawUpdate).toBeNull();
    await client.retryNow();
    await until(() => client.state.discovery.status === "ready");
    await sleep(30);
    expect(hellos()).toBe(1);
    expect(client.state.connection.openclawUpdate).toBeNull();
    client.stop();
  });

  it("F-494: setup on the address already connected doesn't carry that connection's update report", async () => {
    const gateway = new FakeGateway();
    const reply = helloOk(["operator.read"], NEW_TOKEN);
    gateway.connectReply = () => ({
      ok: true,
      payload: { ...reply, snapshot: { ...reply.snapshot, updateAvailable: UPDATE } },
    });
    const client = new ClawtrateClient(testHost(gateway, memoryStorage()), FAST);
    await client.start();
    await client.connect({ url: URL, token: "t" });
    await until(() => client.state.connection.openclawUpdate !== null);
    // Setup lasts while its first read of bots is held.
    gateway.handlers["agents.list"] = () => new Promise<never>(() => {});
    const published: Array<{ status: string; report: unknown }> = [];
    client.store.subscribe((state) =>
      published.push({ status: state.connection.status, report: state.connection.openclawUpdate }),
    );
    // Setup again on the same address, with this device's saved pairing.
    await client.connectForSetup(URL);
    await until(() => client.state.connection.status === "connected");
    await sleep(30);
    // From the setup connection's first socket on: the old connection's last state may come first.
    const during = published.slice(published.findIndex((each) => each.status !== "connected"));
    expect(during.length).toBeGreaterThan(1);
    expect(during.map((each) => each.report)).toEqual(during.map(() => null));
    client.stop();
  });

  it("F-494: setup on the address already connected doesn't carry that connection's gateway version", async () => {
    const gateway = new FakeGateway();
    let hellos = 0;
    gateway.connectReply = () => {
      hellos += 1;
      const reply = helloOk(["operator.read"], NEW_TOKEN);
      const version = hellos === 1 ? "2026.9.1" : "2026.10.6";
      return { ok: true, payload: { ...reply, server: { ...reply.server, version } } };
    };
    const client = new ClawtrateClient(testHost(gateway, memoryStorage()), FAST);
    await client.start();
    await client.connect({ url: URL, token: "t" });
    await until(() => client.state.connection.serverVersion === "2026.9.1");
    gateway.handlers["agents.list"] = () => new Promise<never>(() => {});
    const published: Array<{ status: string; version: string | null }> = [];
    client.store.subscribe((state) =>
      published.push({ status: state.connection.status, version: state.connection.serverVersion }),
    );
    await client.connectForSetup(URL);
    await until(() => client.state.connection.status === "connected");
    await sleep(30);
    const during = published.slice(published.findIndex((each) => each.status !== "connected"));
    expect(during.length).toBeGreaterThan(1);
    expect(during.map((each) => each.version)).not.toContain("2026.9.1");
    // The setup hello's own version, a date version, still shows.
    expect(client.state.connection.serverVersion).toBe("2026.10.6");
    client.stop();
  });

  it("F-494: the first read of bots after a setup hello, failing with the code or the new token in its text, publishes fixed words", async () => {
    const { published, storage, client } = await echoed(
      (gateway) => {
        gateway.connectReply = () => ({ ok: true, payload: helloOk(["operator.read"], NEW_TOKEN) });
        gateway.handlers["agents.list"] = () => {
          throw new GatewayError({ code: BOOT, message: `${BOOT} ${NEW_TOKEN}` });
        };
      },
      (c) => c.state.discovery.status === "error",
    );
    for (const secret of [BOOT, NEW_TOKEN])
      for (const form of forms(secret)) expect(published).not.toContain(form);
    expect(client.state.discovery.error).toBe("Could not load your bots.");
    // Exactly the approved device token is kept, in its own place in storage.
    const kept = [...storage.data.entries()].filter(([, value]) => value.includes(NEW_TOKEN));
    expect(kept.map(([key]) => key)).toEqual([tokenKey(URL)]);
    expect(JSON.parse(kept[0]![1])).toMatchObject({
      token: NEW_TOKEN,
      heldScopes: ["operator.read"],
    });
  });

  it("F-494: a replacement token on the setup connection's later reconnect is taken out of gateway text too", async () => {
    const ROTATED = "fixture-rotated-token-RR3v8Lw0eXk2Rj9TaNf5Hc";
    const gateway = new FakeGateway();
    let hellos = 0;
    gateway.connectReply = () => {
      hellos += 1;
      return { ok: true, payload: helloOk(["operator.read"], hellos === 1 ? NEW_TOKEN : ROTATED) };
    };
    const storage = memoryStorage();
    const logs: string[] = [];
    const snapshots: string[] = [];
    const client = new ClawtrateClient(
      { ...testHost(gateway, storage), log: (_level, line) => void logs.push(line) },
      FAST,
    );
    client.store.subscribe((state) => snapshots.push(JSON.stringify(state)));
    await client.start();
    await client.connectWithSetupCode({ url: URL, bootstrapToken: BOOT, expiresAtMs: LATER() });
    await until(() => client.state.discovery.status === "ready");
    gateway.handlers["agents.list"] = () => {
      throw new GatewayError({ code: "X", message: `bad ${ROTATED}` });
    };
    gateway.dropAll();
    await until(() => hellos === 2 && client.state.discovery.status !== "loading", 6000);
    await sleep(50);
    client.stop();
    const published = [...snapshots, ...logs].join("\n");
    expect(published).not.toContain(ROTATED);
    expect(published).not.toContain(BOOT);
  });
});
