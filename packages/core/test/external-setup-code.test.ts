import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  ClawtrateClient,
  INTERACTIVE_SCOPES,
  openSetupCode,
  parseSetupCode,
  randomId,
  sha256Hex,
  toBase64,
  utf8Bytes,
  type SetupCode,
  type SetupCodeClaim,
} from "../src/index.ts";
import {
  deferred,
  FakeGateway,
  helloOk,
  memoryStorage,
  testHost,
  tokenKey,
  until,
} from "./fake-gateway.ts";

const FIRST = "wss://first.example";
const SECOND = "wss://second.example";

const base64url = (bytes: Uint8Array) =>
  toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const randomValue = () => base64url(utf8Bytes(randomId().replace(/-/g, "")));

function encoded(fields: object = {}, access: string | null = "limited") {
  const token = randomValue();
  const expiresAtMs = Date.now() + 60_000;
  const setupCode = base64url(
    utf8Bytes(JSON.stringify({ url: FIRST, bootstrapToken: token, expiresAtMs, ...fields })),
  );
  return {
    token,
    setupCode,
    value: access === null ? setupCode : JSON.stringify({ setupCode, access }),
  };
}

function ready(value: string): SetupCode {
  const parsed = parseSetupCode(value);
  if (parsed.kind !== "ready") throw new Error(`Code was refused: ${parsed.kind}`);
  return parsed.code;
}

function setup(gateway = new FakeGateway()) {
  const storage = memoryStorage();
  const host = testHost(gateway, storage);
  const log = vi.fn();
  const ordinarySocket = vi.fn(host.createWebSocket);
  const client = new ClawtrateClient(
    {
      ...host,
      signer: {
        ...host.signer,
        loadIdentity: async () => ({
          deviceId: "device-1",
          publicKey: randomValue(),
        }),
      },
      secureCredentials: async () => true,
      createWebSocket: ordinarySocket,
      log,
    },
    { reconnect: { initialMs: 15, maxMs: 30 }, readAgainMs: 5 },
  );
  onTestFinished(() => client.stop());
  return { client, gateway, storage, ordinarySocket, log };
}

const refusal = (code: string, details: object = {}) => ({
  ok: false as const,
  error: { code: "INVALID_REQUEST", message: "gateway text", details: { code, ...details } },
});

describe("external setup codes", () => {
  it("shows declared access and ordered routes without disclosing the credential", () => {
    const { token, value, setupCode } = encoded({ urls: [FIRST, SECOND] });
    const code = ready(value);
    expect(code.urls).toEqual([FIRST, SECOND]);
    expect(code.access).toBe("limited");
    expect(JSON.stringify(code)).not.toContain(token);
    expect(JSON.stringify(code)).not.toContain(setupCode);
    expect(String(code)).not.toContain(token);
  });

  it("refuses an unsupported access declaration before creating an attempt", () => {
    expect(ready(encoded({}, null).value).access).toBe("unknown");
    // The gateway's own word for a code that isn't limited has its kind; any other is invalid.
    expect(parseSetupCode(encoded({}, "full").value)).toEqual({ kind: "full-access" });
    expect(parseSetupCode(encoded({ access: "full" }).value)).toEqual({ kind: "full-access" });
    expect(parseSetupCode(encoded({ access: "full" }, "limited").value)).toEqual({
      kind: "full-access",
    });
    expect(parseSetupCode(encoded({}, "node").value)).toEqual({ kind: "invalid" });
    expect(parseSetupCode(encoded({ access: "node" }, "full").value)).toEqual({ kind: "invalid" });
    expect(parseSetupCode("ordinary text")).toEqual({ kind: "invalid" });
    expect(parseSetupCode(encoded({ expiresAtMs: Date.now() - 1 }).value)).toEqual({
      kind: "expired",
    });
  });

  it("sends nothing for a code declared full", async () => {
    const { client, gateway } = setup();
    const createSocket = vi.fn(gateway.createWebSocket);
    const parsed = parseSetupCode(encoded({}, "full").value);
    if (parsed.kind === "ready") {
      await openSetupCode(client, parsed.code, { createSocket }).result;
    }
    expect(createSocket).not.toHaveBeenCalled();
    expect(gateway.connects).toHaveLength(0);
  });

  it.each([
    ["ws://gateway.example", "cleartext"],
    ["wss://127.1", "unsafe-address"],
    ["wss://gateway.example/?", "unsafe-address"],
    ["wss://user@gateway.example", "unsafe-address"],
    ["wss://gateway.example/x/..", "unsafe-address"],
    ["wss://gateway.example/#fragment", "unsafe-address"],
  ])("rejects %s before dialing it", (url, kind) => {
    expect(parseSetupCode(encoded({ urls: [url] }).value)).toEqual({ kind });
  });

  it.each(["limited", null])(
    "waits under the operator identity and stores only a confirmed pairing with access %s",
    async (access) => {
      const { client, gateway, storage, ordinarySocket, log } = setup();
      const { token, value, setupCode } = encoded({}, access);
      let approved = false;
      gateway.connectReply = () =>
        approved
          ? { ok: true, payload: helloOk([...INTERACTIVE_SCOPES], "paired-device-token") }
          : refusal("PAIRING_REQUIRED", { requestId: "request-example" });
      const onWaiting = vi.fn();
      const code = ready(value);
      const attempt = openSetupCode(client, code, {
        createSocket: gateway.createWebSocket,
        onWaiting,
      });
      await until(() => onWaiting.mock.calls.length === 1);
      expect(onWaiting).toHaveBeenCalledWith({
        kind: "waiting",
        url: FIRST,
        deviceCode: expect.stringMatching(/^.{4}-.{4}$/),
      });
      expect(client.state.connection.status).toBe("pairing");
      expect(storage.data.size).toBe(0);
      expect(gateway.connects[0]).toMatchObject({
        client: { id: "gateway-client" },
        role: "operator",
        scopes: INTERACTIVE_SCOPES,
        auth: { bootstrapToken: token },
      });
      expect(ordinarySocket).not.toHaveBeenCalled();
      approved = true;
      await client.retryNow();
      expect(await attempt.result).toEqual({ kind: "paired", url: FIRST });
      expect(storage.data.has(tokenKey(FIRST))).toBe(true);
      expect(JSON.parse(storage.data.get("connection")!)).toEqual({ url: FIRST, token: null });
      const exposed = JSON.stringify([client.state, [...storage.data.entries()], log.mock.calls]);
      expect(exposed).not.toContain(token);
      expect(exposed).not.toContain(setupCode);
      expect(
        await openSetupCode(client, code, { createSocket: gateway.createWebSocket }).result,
      ).toEqual({ kind: "invalid" });
    },
  );

  it("refuses a bearer token carrying wider scopes", async () => {
    const { client, gateway, storage } = setup();
    gateway.connectReply = () => ({
      ok: true,
      payload: helloOk([...INTERACTIVE_SCOPES, "operator.talk.secrets"], "wide-device-token"),
    });
    const attempt = openSetupCode(client, ready(encoded().value), {
      createSocket: gateway.createWebSocket,
    });
    expect(await attempt.result).toEqual({ kind: "failed" });
    expect(storage.data.size).toBe(0);
  });

  it("refuses a hello that echoes the bootstrap credential as a device token", async () => {
    const { client, gateway, storage } = setup();
    const { token, value } = encoded();
    gateway.connectReply = () => ({
      ok: true,
      payload: helloOk([...INTERACTIVE_SCOPES], token),
    });
    const attempt = openSetupCode(client, ready(value), { createSocket: gateway.createWebSocket });
    expect(await attempt.result).toEqual({ kind: "failed" });
    expect(client.state.connection.error?.code).toBe("SETUP_GRANT_REFUSED");
    expect(storage.data.size).toBe(0);
  });

  it("keeps a pairing that appeared after the credential frame", async () => {
    const { client, gateway, storage } = setup();
    const key = tokenKey(FIRST);
    const other = JSON.stringify({ token: "other-device-token", heldScopes: ["operator.read"] });
    gateway.connectReply = () => {
      storage.data.set(key, other);
      return { ok: true, payload: helloOk([...INTERACTIVE_SCOPES], "new-device-token") };
    };
    const attempt = openSetupCode(client, ready(encoded().value), {
      createSocket: gateway.createWebSocket,
    });
    expect(await attempt.result).toEqual({ kind: "pairing-appeared" });
    expect(client.state.connection.error?.code).toBe("SETUP_PAIRING_APPEARED");
    expect([...storage.data.entries()]).toEqual([[key, other]]);
  });

  it.each([
    ["stop", "token"],
    ["stop", "connection"],
    ["cancel", "token"],
    ["cancel", "connection"],
  ])(
    "past the point of no return, a %s during the %s write keeps both records, and the attempt ends paired",
    async (action, write) => {
      const { client, gateway, storage } = setup();
      const existing = JSON.stringify({ url: SECOND, token: null });
      storage.data.set("connection", existing);
      await client.start({ resume: "disconnected" });
      const writing = deferred<void>();
      const release = deferred<void>();
      const set = storage.set;
      const heldKey = write === "token" ? tokenKey(FIRST) : "connection";
      let held = false;
      storage.set = async (key, value) => {
        if (key === heldKey && !held) {
          held = true;
          writing.resolve();
          await release.promise;
        }
        await set(key, value);
      };
      gateway.connectReply = () => ({
        ok: true,
        payload: helloOk([...INTERACTIVE_SCOPES], "new-device-token"),
      });
      const attempt = openSetupCode(client, ready(encoded().value), {
        createSocket: gateway.createWebSocket,
      });
      await writing.promise;
      const stopped = action === "cancel" ? attempt.cancel() : client.stop();
      release.resolve();
      // A Cancel there is no longer the attempt's: it says so, and nothing is taken back.
      if (action === "cancel") expect(await stopped).toBe(false);
      else await stopped;
      expect(await attempt.result).toEqual({ kind: "paired", url: FIRST });
      expect(storage.data.has(tokenKey(FIRST))).toBe(true);
      expect(JSON.parse(storage.data.get("connection")!).url).toBe(FIRST);
    },
  );

  it("rolls the token back when the gateway selection cannot be saved", async () => {
    const { client, gateway, storage } = setup();
    const set = storage.set;
    storage.set = async (key, value) => {
      if (key === "connection") throw new Error("Can't write");
      await set(key, value);
    };
    gateway.connectReply = () => ({
      ok: true,
      payload: helloOk([...INTERACTIVE_SCOPES], "new-device-token"),
    });
    const attempt = openSetupCode(client, ready(encoded().value), {
      createSocket: gateway.createWebSocket,
    });
    expect(await attempt.result).toEqual({ kind: "failed" });
    expect(storage.data.size).toBe(0);
  });

  it("calls the host's claim with a digest before opening a socket", async () => {
    const { client, gateway } = setup();
    const { token, value } = encoded();
    const code = ready(value);
    const claim = vi.fn(async () => false);
    const createSocket = vi.fn(gateway.createWebSocket);
    expect(await openSetupCode(client, code, { createSocket, claim }).result).toEqual({
      kind: "code-refused",
    });
    expect(claim).toHaveBeenCalledWith(sha256Hex(utf8Bytes(token)), code.expiresAtMs, null);
    expect(createSocket).not.toHaveBeenCalled();
  });

  it("releases the host's claim, which names the one address dialled, only when the gateway refused nothing there", async () => {
    const run = async (
      reply: "wait" | "refuse" | "drop",
      options: { url?: string; urls?: string[] } = { url: FIRST },
    ) => {
      const { client, gateway } = setup();
      gateway.connectReply = () => {
        if (reply === "drop") gateway.dropAll();
        return reply === "refuse"
          ? refusal("AUTH_BOOTSTRAP_TOKEN_INVALID")
          : refusal("PAIRING_REQUIRED", { requestId: "request-example" });
      };
      const { token, value } = encoded(options.urls ? { urls: options.urls } : {});
      const release = vi.fn();
      const claim = vi.fn<SetupCodeClaim>(async () => true);
      const attempt = openSetupCode(client, ready(value), {
        createSocket: gateway.createWebSocket,
        ...(options.url ? { url: options.url } : {}),
        claim,
        release,
      });
      if (reply === "wait") {
        await until(() => client.state.connection.status === "pairing");
        await attempt.cancel();
      }
      const outcome = (await attempt.result).kind;
      expect(claim.mock.calls[0]?.[2]).toBe(options.url ?? null);
      return { outcome, released: release.mock.calls, digest: sha256Hex(utf8Bytes(token)) };
    };
    const cancelled = await run("wait");
    expect(cancelled.outcome).toBe("cancelled");
    expect(cancelled.released).toEqual([[cancelled.digest]]);
    const dropped = await run("drop");
    expect(dropped.outcome).toBe("unreachable");
    expect(dropped.released).toEqual([[dropped.digest]]);
    expect(await run("refuse")).toMatchObject({ outcome: "code-refused", released: [] });
    // With no address confirmed, a retry could dial another: the claim is kept, sent or not.
    expect(await run("drop", { urls: [SECOND] })).toMatchObject({
      outcome: "unreachable",
      released: [],
    });
    expect(await run("wait", { urls: [SECOND] })).toMatchObject({
      outcome: "cancelled",
      released: [],
    });
  });

  it("an attempt dials only the address its code names, its retries included", async () => {
    const { client, gateway, ordinarySocket } = setup();
    gateway.connectReply = () => refusal("PAIRING_REQUIRED", { requestId: "request-example" });
    const routes: string[] = [];
    const attempt = openSetupCode(client, ready(encoded().value), {
      createSocket: (url) => {
        routes.push(url);
        return gateway.createWebSocket(url);
      },
    });
    // While its request waits, it is tried again, and only there.
    await until(() => client.state.connection.status === "pairing");
    await client.retryNow();
    await until(() => routes.length >= 2);
    await attempt.cancel();
    expect(await attempt.result).toEqual({ kind: "cancelled" });
    expect(routes.every((route) => route === FIRST)).toBe(true);
    expect(ordinarySocket).not.toHaveBeenCalled();
  });

  it("tries the next proven address after a connection closes without sending a credential", async () => {
    const { client, gateway, ordinarySocket } = setup();
    gateway.connectReply = () => ({
      ok: true,
      payload: helloOk(["operator.read"], "device-token"),
    });
    const refused = new FakeGateway();
    refused.refuseConnections = true;
    const routes: string[] = [];
    const attempt = openSetupCode(client, ready(encoded({ urls: [FIRST, SECOND] }).value), {
      createSocket: (url) => {
        routes.push(url);
        return url === FIRST ? refused.createWebSocket(url) : gateway.createWebSocket(url);
      },
    });
    expect(await attempt.result).toEqual({ kind: "paired", url: SECOND });
    expect(routes).toEqual([FIRST, SECOND]);
    expect(refused.connects).toHaveLength(0);
    expect(ordinarySocket).not.toHaveBeenCalled();
  });

  it("does not try another address after sending a credential", async () => {
    const { client, gateway } = setup();
    gateway.connectReply = () => {
      gateway.dropAll();
      return refusal("unused");
    };
    const createSocket = vi.fn(gateway.createWebSocket);
    const attempt = openSetupCode(client, ready(encoded({ urls: [SECOND] }).value), {
      createSocket,
    });
    expect(await attempt.result).toEqual({ kind: "unreachable" });
    expect(createSocket.mock.calls).toEqual([[FIRST]]);
  });

  it("cancels a waiting request and leaves the earlier saved gateway and drafts alone", async () => {
    const { client, gateway, storage } = setup();
    const saved = JSON.stringify({ url: SECOND, token: null });
    storage.data.set("connection", saved);
    await client.start({ resume: "disconnected" });
    gateway.connectReply = () => refusal("PAIRING_REQUIRED", { requestId: "request-example" });
    const attempt = openSetupCode(client, ready(encoded().value), {
      createSocket: gateway.createWebSocket,
    });
    await until(() => client.state.connection.status === "pairing");
    await attempt.cancel();
    expect(await attempt.result).toEqual({ kind: "cancelled" });
    expect([...storage.data.entries()]).toEqual([["connection", saved]]);
    expect(client.state.connection.gatewayUrl).toBe(SECOND);
    expect(client.state.connection.status).toBe("disconnected");
    expect(gateway.sockets.every((socket) => socket.readyState === 3)).toBe(true);
  });

  it("does not open a socket after immediate cancellation or expiry", async () => {
    const { client, gateway } = setup();
    const socket = vi.fn(gateway.createWebSocket);
    const code = ready(encoded().value);
    const cancelled = openSetupCode(client, code, { createSocket: socket });
    await cancelled.cancel();
    expect(await cancelled.result).toEqual({ kind: "cancelled" });
    const expired = ready(encoded().value);
    expect(
      await openSetupCode(client, expired, { createSocket: socket, now: () => expired.expiresAtMs })
        .result,
    ).toEqual({ kind: "expired" });
    expect(socket).not.toHaveBeenCalled();
  });

  it("reports a gateway on an older protocol without saving its grant", async () => {
    const { client, gateway, storage } = setup();
    gateway.connectReply = () => ({
      ok: true,
      payload: { ...helloOk(["operator.read"], "too-old-device-token"), protocol: 0 },
    });
    expect(
      await openSetupCode(client, ready(encoded().value), { createSocket: gateway.createWebSocket })
        .result,
    ).toEqual({ kind: "too-old" });
    expect(storage.data.size).toBe(0);
  });

  it.each([
    ["AUTH_BOOTSTRAP_TOKEN_INVALID", {}, "code-refused"],
    [
      "PAIRING_REQUIRED",
      { requestId: "request-ended", recommendedNextStep: "other" },
      "pairing-ended",
    ],
  ])("reports %s without retaining the code", async (remote, details, kind) => {
    const { client, gateway, storage } = setup();
    gateway.connectReply = () => refusal(remote, details);
    const code = ready(encoded().value);
    expect(
      await openSetupCode(client, code, { createSocket: gateway.createWebSocket }).result,
    ).toEqual({ kind });
    expect(storage.data.size).toBe(0);
    expect(
      await openSetupCode(client, code, { createSocket: gateway.createWebSocket }).result,
    ).toEqual({ kind: "invalid" });
  });
});

describe("external setup codes: the attempt's guard and leaving it", () => {
  /** Nothing of a code attempt is stored: no device token and no chosen gateway. */
  const nothingStored = (storage: ReturnType<typeof memoryStorage>) =>
    !storage.data.has("connection") && !storage.data.has(tokenKey(FIRST));

  it("a guard that says no once the socket is open sends no frame with the code", async () => {
    const { client, gateway, storage } = setup();
    gateway.connectReply = () => ({ ok: true, payload: helloOk([...INTERACTIVE_SCOPES], "t") });
    let here = true;
    const attempt = openSetupCode(client, ready(encoded().value), {
      createSocket: (url) => {
        const socket = gateway.createWebSocket(url);
        // The page leaves after the socket opened, before the challenge is answered.
        here = false;
        return socket;
      },
      allowed: () => here,
    });
    expect(await attempt.result).toEqual({ kind: "cancelled" });
    expect(gateway.connects).toHaveLength(0);
    expect(nothingStored(storage)).toBe(true);
  });

  it("a guard that says no at the point of no return stores nothing", async () => {
    const { client, gateway, storage } = setup();
    // The page leaves once the code has gone, before the grant is saved.
    gateway.connectReply = () => {
      here = false;
      return { ok: true, payload: helloOk([...INTERACTIVE_SCOPES], "paired-token") };
    };
    let here = true;
    const attempt = openSetupCode(client, ready(encoded().value), {
      createSocket: gateway.createWebSocket,
      allowed: () => here,
    });
    expect(await attempt.result).toEqual({ kind: "cancelled" });
    expect(gateway.connects).toHaveLength(1);
    expect(nothingStored(storage)).toBe(true);
    expect(client.state.connection.status === "connected").toBe(false);
  });

  it("past the point of no return the guard is no longer asked: both records are stored", async () => {
    const { client, gateway, storage } = setup();
    gateway.connectReply = () => ({
      ok: true,
      payload: helloOk([...INTERACTIVE_SCOPES], "paired-token"),
    });
    let here = true;
    const set = storage.set;
    storage.set = async (key, value) => {
      await set(key, value);
      // The page leaves between the two writes.
      if (key === tokenKey(FIRST)) here = false;
    };
    const attempt = openSetupCode(client, ready(encoded().value), {
      createSocket: gateway.createWebSocket,
      allowed: () => here,
    });
    expect(await attempt.result).toEqual({ kind: "paired", url: FIRST });
    expect(storage.data.has(tokenKey(FIRST))).toBe(true);
    expect(JSON.parse(storage.data.get("connection")!).url).toBe(FIRST);
  });

  it("Cancel during a storage read inside the attempt's open: no socket opens after it", async () => {
    const { client, gateway, storage } = setup();
    const reached = deferred<void>();
    const release = deferred<void>();
    let holding = false;
    const get = storage.get;
    storage.get = async (key) => {
      if (holding) {
        holding = false;
        reached.resolve();
        await release.promise;
      }
      return get(key);
    };
    const socket = vi.fn(gateway.createWebSocket);
    holding = true;
    const attempt = openSetupCode(client, ready(encoded().value), { createSocket: socket });
    await reached.promise;
    const cancelled = attempt.cancel();
    release.resolve();
    await cancelled;
    expect(await attempt.result).toEqual({ kind: "cancelled" });
    await new Promise<void>((done) => setTimeout(done, 50));
    expect(socket).not.toHaveBeenCalled();
    expect(nothingStored(storage)).toBe(true);
  });

  for (const order of ["the press, then the retry", "the retry, then the press"] as const)
    it(`Use another gateway while the request waits: before the point of no return nothing is stored; after it, a Disconnect like any other (${order})`, async () => {
      const { client, gateway, storage } = setup();
      let approved = false;
      gateway.connectReply = () =>
        approved
          ? { ok: true, payload: helloOk([...INTERACTIVE_SCOPES], "paired-token") }
          : refusal("PAIRING_REQUIRED", { requestId: "request-example" });
      // The token's write waits, so the press can land while the pairing is being written.
      const writing = deferred<void>();
      const held = deferred<void>();
      const set = storage.set;
      storage.set = async (key, value) => {
        if (key === tokenKey(FIRST)) {
          writing.resolve();
          await held.promise;
        }
        await set(key, value);
      };
      const attempt = openSetupCode(client, ready(encoded().value), {
        createSocket: gateway.createWebSocket,
      });
      await until(() => client.state.connection.status === "pairing");
      approved = true;
      let left: Promise<void>;
      if (order === "the press, then the retry") {
        left = client.disconnect();
        void client.retryNow();
        held.resolve();
      } else {
        void client.retryNow();
        await writing.promise;
        left = client.disconnect();
        held.resolve();
      }
      await left;
      if (order === "the press, then the retry") {
        // Pressed before the grant: the attempt ends, and nothing is stored.
        expect(await attempt.result).toEqual({ kind: "cancelled" });
        await until(() => client.state.connection.status !== "connecting");
        expect(nothingStored(storage)).toBe(true);
      } else {
        // Pressed while the grant is saved: the pairing is saved, never "cancelled", and the
        // Disconnect then forgets the gateway as it does any saved one.
        expect(await attempt.result).toEqual({ kind: "paired", url: FIRST });
        expect(storage.data.has(tokenKey(FIRST))).toBe(true);
      }
      expect(client.state.connection.status === "connected").toBe(false);
    });
});

describe("external setup codes: the guard ends with the attempt, and Disconnect's scope", () => {
  it("once paired, a dropped connection reconnects though the page that asked has gone", async () => {
    const { client, gateway } = setup();
    gateway.connectReply = () => ({
      ok: true,
      payload: helloOk([...INTERACTIVE_SCOPES], "paired-token"),
    });
    let here = true;
    const routes: string[] = [];
    const attempt = openSetupCode(client, ready(encoded().value), {
      createSocket: (url) => (routes.push(url), gateway.createWebSocket(url)),
      allowed: () => here,
    });
    expect((await attempt.result).kind).toBe("paired");
    await until(() => client.state.connection.status === "connected");
    await new Promise<void>((done) => setTimeout(done, 50));
    // The page is replaced, then the socket drops: an ordinary reconnect, which asks no page.
    here = false;
    const opened = gateway.sockets.length;
    gateway.dropAll();
    await until(() => gateway.sockets.length > opened);
    await until(() => client.state.connection.status === "connected");
  });

  it("an attempt not yet committed, the page gone, opens no socket on its retry", async () => {
    const { client, gateway } = setup();
    gateway.connectReply = () => refusal("PAIRING_REQUIRED", { requestId: "request-example" });
    let here = true;
    const attempt = openSetupCode(client, ready(encoded().value), {
      createSocket: gateway.createWebSocket,
      allowed: () => here,
    });
    await until(() => client.state.connection.status === "pairing");
    const opened = gateway.sockets.length;
    here = false;
    await client.retryNow();
    expect(await attempt.result).toEqual({ kind: "cancelled" });
    await new Promise<void>((done) => setTimeout(done, 50));
    expect(gateway.sockets.length).toBe(opened);
  });

  it("a Disconnect meant for another gateway leaves a code's attempt alone", async () => {
    const { client, gateway } = setup();
    gateway.connectReply = () => refusal("PAIRING_REQUIRED", { requestId: "request-example" });
    const attempt = openSetupCode(client, ready(encoded().value), {
      createSocket: gateway.createWebSocket,
    });
    await until(() => client.state.connection.status === "pairing");
    await expect(client.disconnect(SECOND)).rejects.toThrow();
    // Still waiting: neither ended nor undone.
    let ended = false;
    void attempt.result.then(() => (ended = true));
    await new Promise<void>((done) => setTimeout(done, 50));
    expect(ended).toBe(false);
    expect(client.state.connection.status).toBe("pairing");
    await attempt.cancel();
    expect(await attempt.result).toEqual({ kind: "cancelled" });
  });
});
