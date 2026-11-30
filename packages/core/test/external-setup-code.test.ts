import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  ClawtrateClient,
  INTERACTIVE_SCOPES,
  openSetupCode,
  parseSetupCode,
  randomId,
  toBase64,
  utf8Bytes,
  type SetupCode,
} from "../src/index.ts";
import { FakeGateway, helloOk, memoryStorage, testHost, tokenKey, until } from "./fake-gateway.ts";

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
    expect(parseSetupCode(encoded({}, "full").value)).toEqual({ kind: "invalid" });
    expect(parseSetupCode(encoded({}, "node").value)).toEqual({ kind: "invalid" });
    expect(parseSetupCode(encoded({ access: "full" }).value)).toEqual({ kind: "invalid" });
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
