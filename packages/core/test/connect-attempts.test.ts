// Get help's short history of failed attempts to connect (#1756, F-688): each attempt's kind from
// what its socket and the gateway reported, never a guess; at most ten within seven days, kept in
// the host's own storage under a digest of the gateway's address so it outlasts a restart; and no
// address, credential or gateway words in what is kept.

import { describe, expect, it } from "vitest";
import { ClawtrateClient } from "../src/client.ts";
import {
  CONNECT_ATTEMPT_MS,
  connectHistory,
  failedAttempt,
  MAX_CONNECT_ATTEMPTS,
  type ConnectAttempt,
} from "../src/connect-errors.ts";
import { connectionCheck, restartCheck } from "../src/diagnostics.ts";
import { initialState } from "../src/types.ts";
import { FAST, grantingGateway, ONCE, URL_A } from "./client-harness.ts";
import { memoryStorage, testHost, until } from "./fake-gateway.ts";

// Every marker below is made up, and put together at run time, so the repository's own leak
// check never reads a literal that looks like a real one.
const HELD = ["typed", "gateway", "token", "5521"].join("-");
const SECRET = ["sk", "live", "7c1d9e3b5a2f4c6d"].join("-");
const CODE_SHAPED_SECRET = ["CERT", "FAKE", "PASSWORD", "5521"].join("_");
const ADDRESS = ["192", "0", "2", "61"].join(".");
const HOST = ["gw", "pipkin", "example"].join(".");
const FORGED = `refused from ${ADDRESS} (${HOST}): token=${SECRET}; held ${HELD}`;
const MARKERS = [HELD, SECRET, ADDRESS, HOST, "127.0.0.1", "19001"];

const NOW = Date.UTC(2026, 11, 6, 12, 0);
const socketFailed = { socketOpened: false, connectRequestSent: false, refusal: null };

describe("F-688: how a failed attempt is classified", () => {
  it("F-688: each kind comes only from what the socket or the gateway reported", () => {
    const socket = (failure: unknown, code = 1006) =>
      failedAttempt({ ...socketFailed, code, reason: "", failure }, NOW);
    expect(socket("ECONNREFUSED")).toEqual({
      at: NOW,
      stage: "socket",
      kind: "not-listening",
      code: "ECONNREFUSED",
      close: 1006,
    });
    expect(socket("UND_ERR_CONNECT_TIMEOUT").kind).toBe("no-answer");
    expect(socket("ETIMEDOUT").kind).toBe("no-answer");
    expect(socket("ENOTFOUND").kind).toBe("name");
    expect(socket("EAI_AGAIN").kind).toBe("name");
    expect(socket("DEPTH_ZERO_SELF_SIGNED_CERT").kind).toBe("secure");
    expect(socket("CERT_HAS_EXPIRED").kind).toBe("secure");
    expect(socket("ERR_TLS_CERT_ALTNAME_INVALID").kind).toBe("secure");
    // A code the classifier doesn't know is kept, and said as not known.
    expect(socket("EHOSTUNREACH")).toMatchObject({ kind: "unknown", code: "EHOSTUNREACH" });
    expect(socket(CODE_SHAPED_SECRET)).toMatchObject({ kind: "unknown", code: null });
    // No report from the host: the kind is unknown, whatever the close code.
    expect(socket(undefined)).toMatchObject({ kind: "unknown", code: null, close: 1006 });
    expect(socket(null, 1015)).toMatchObject({ kind: "unknown", code: null, close: 1015 });

    const opened = { socketOpened: true, connectRequestSent: false, refusal: null, failure: null };
    expect(
      failedAttempt({ ...opened, code: 1008, reason: "connect challenge timeout" }, NOW),
    ).toMatchObject({ stage: "open", kind: "no-answer" });
    expect(
      failedAttempt(
        { ...opened, connectRequestSent: true, code: 4000, reason: "connect timeout" },
        NOW,
      ),
    ).toMatchObject({ stage: "asked", kind: "no-answer" });
    // The gateway closing for its own reason is not a time limit, and a socket that opened
    // carries no socket failure.
    expect(
      failedAttempt(
        { ...opened, code: 1008, reason: "invalid-handshake", failure: "ECONNREFUSED" },
        NOW,
      ),
    ).toMatchObject({ stage: "open", kind: "unknown", code: null });

    const asked = (code: unknown) =>
      failedAttempt(
        {
          socketOpened: true,
          connectRequestSent: true,
          code: 1000,
          reason: "connect rejected",
          refusal: { code },
          failure: null,
        },
        NOW,
      );
    expect(asked("PAIRING_REQUIRED")).toMatchObject({ kind: "approval", code: "PAIRING_REQUIRED" });
    expect(asked("DEVICE_IDENTITY_REQUIRED").kind).toBe("approval");
    expect(asked("AUTH_TOKEN_MISMATCH").kind).toBe("credentials");
    expect(asked("AUTH_DEVICE_TOKEN_MISMATCH").kind).toBe("credentials");
    expect(asked("DEVICE_AUTH_SIGNATURE_INVALID").kind).toBe("credentials");
    expect(asked("PROTOCOL_MISMATCH")).toMatchObject({
      kind: "refused",
      code: "PROTOCOL_MISMATCH",
    });
    // A code the pinned protocol doesn't name is a refusal with no code kept.
    expect(asked(`SK_LIVE_${SECRET.toUpperCase().replace(/-/g, "_")}`)).toMatchObject({
      kind: "refused",
      code: null,
    });
    expect(asked(FORGED)).toMatchObject({ kind: "refused", code: null });
  });

  it("F-688: a rejected pairing is a refusal, including in saved history", () => {
    const attempt = failedAttempt(
      {
        socketOpened: true,
        connectRequestSent: true,
        code: 1000,
        reason: "connect rejected",
        refusal: { code: "PAIRING_REJECTED" },
        failure: null,
      },
      NOW,
    );
    expect(attempt).toMatchObject({ kind: "refused", code: "PAIRING_REJECTED" });
    const legacy = JSON.stringify({
      gateway: "gw-1",
      attempts: [{ ...attempt, kind: "approval" }],
    });
    expect(connectHistory(legacy, "gw-1", NOW).attempts).toEqual([attempt]);
  });
});

describe("F-688: the attempts kept", () => {
  const attempt = (at: number, kind: ConnectAttempt["kind"] = "not-listening"): ConnectAttempt => ({
    at,
    stage: "socket",
    kind,
    code: "ECONNREFUSED",
    close: 1006,
  });

  it("F-688: at most ten, newest first, none older than seven days, only the gateway's own", () => {
    let raw: string | null = null;
    for (let i = 0; i < 14; i += 1) {
      raw = connectHistory(raw, "gw-1", NOW, { ...attempt(NOW - 14 + i), close: 1000 + i }).update;
    }
    const kept = connectHistory(raw, "gw-1", NOW).attempts;
    expect(kept).toHaveLength(MAX_CONNECT_ATTEMPTS);
    expect(kept.map((each) => each.at)).toEqual(
      Array.from({ length: MAX_CONNECT_ATTEMPTS }, (_, i) => NOW - 1 - i),
    );
    // A week on, every one of them has gone.
    expect(connectHistory(raw, "gw-1", NOW - 1 + CONNECT_ATTEMPT_MS).attempts).toEqual([]);
    expect(connectHistory(raw, "gw-1", NOW - 2 + CONNECT_ATTEMPT_MS).attempts).toHaveLength(1);
    // Another gateway's attempts are not this one's, and its first failure starts its own list.
    expect(connectHistory(raw, "gw-2", NOW)).toEqual({ attempts: [], update: null });
    expect(connectHistory(raw, "gw-2", NOW, attempt(NOW)).attempts).toEqual([attempt(NOW)]);
    expect(connectHistory("not json", "gw-1", NOW).attempts).toEqual([]);
    expect(connectHistory(null, "gw-1", NOW).attempts).toEqual([]);
  });

  it("F-688: a stored record is read field by field, so planted words, addresses and secrets never come back", () => {
    const planted = JSON.stringify({
      gateway: "gw-1",
      attempts: [
        { ...attempt(NOW - 1), code: FORGED, close: 1006, words: FORGED, url: `ws://${HOST}` },
        { ...attempt(NOW - 2), kind: FORGED },
        { ...attempt(NOW - 3), stage: "anywhere" },
        { ...attempt(NOW - 4), close: FORGED },
        { ...attempt(NOW - 5), code: CODE_SHAPED_SECRET },
      ],
    });
    const { attempts: kept, update: stored } = connectHistory(planted, "gw-1", NOW);
    expect(kept).toEqual([
      { at: NOW - 1, stage: "socket", kind: "not-listening", code: null, close: 1006 },
      { at: NOW - 4, stage: "socket", kind: "not-listening", code: "ECONNREFUSED", close: null },
      { at: NOW - 5, stage: "socket", kind: "not-listening", code: null, close: 1006 },
    ]);
    expect(stored).not.toBeNull();
    for (const marker of [FORGED, HOST, SECRET, CODE_SHAPED_SECRET])
      expect(stored, marker).not.toContain(marker);
  });
});

describe("F-688: the connection check", () => {
  const down = {
    ...initialState.connection,
    status: "reconnecting" as const,
    gatewayUrl: URL_A,
    target: 1,
  };
  const checkWith = (lastConnectFailure: ConnectAttempt["kind"] | null) =>
    connectionCheck({
      connection: down,
      origin: { gatewayId: null, target: 1 },
      read: { kind: "not-sent" },
      setup: undefined,
      lastConnectFailure,
    });

  it("F-688: says the last attempt's kind first, its reason apart from what could explain it, and nothing it wasn't told", () => {
    const approval = checkWith("approval");
    expect(approval).toMatchObject({
      outcome: "problem",
      line: "Your gateway answered, and wants this device approved.",
      causes: "No one has approved it on the gateway yet, or the request expired.",
    });
    expect(approval.reason).toMatch(/Clawtrate keeps trying by itself\.$/);
    // Not reported: the line it always had, and no causes.
    const unknown = checkWith("unknown");
    expect(unknown.line).toBe("This device can't reach your gateway.");
    expect(unknown.causes).toBeUndefined();
    expect(checkWith(null).line).toBe("This device can't reach your gateway.");
  });

  it("F-688: the restart check says the gateway rejected the pairing", () => {
    expect(
      restartCheck({
        connection: {
          ...down,
          error: { code: "PAIRING_REJECTED", message: "Pairing rejected", hint: null },
        },
        origin: { gatewayId: null, target: 1 },
        read: { kind: "not-sent" },
        setup: undefined,
      }),
    ).toMatchObject({ outcome: "problem", line: "The gateway rejected this device's pairing." });
  });
});

describe("F-688: what the client keeps and Get help shows", () => {
  it("F-688: a refused connect is kept with no address, credential or gateway words, and outlasts a restart", async () => {
    const storage = memoryStorage();
    const gateway = grantingGateway();
    gateway.connectReply = () => ({
      ok: false,
      error: {
        code: "UNAUTHORIZED",
        message: FORGED,
        details: { code: "AUTH_TOKEN_MISMATCH", remediationHint: FORGED },
      },
    });
    const first = new ClawtrateClient(testHost(gateway, storage), ONCE);
    await first.start();
    void first.connect({ url: URL_A, token: HELD }).catch(() => {});
    await until(() => storage.data.has("connect-attempts"));
    first.stop();

    const stored = storage.data.get("connect-attempts")!;
    for (const marker of MARKERS) expect(stored, marker).not.toContain(marker);
    expect(JSON.parse(stored).attempts).toEqual([
      expect.objectContaining({ stage: "asked", kind: "credentials", code: "AUTH_TOKEN_MISMATCH" }),
    ]);

    // The app opens again: Help reads what was kept.
    const pending = testHost(grantingGateway(), storage);
    pending.createWebSocket = () => ({
      readyState: 0,
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
      send: () => {},
      close: () => {},
    });
    const again = new ClawtrateClient(pending, ONCE);
    await again.start();
    await again.checkHelp();
    try {
      expect(again.state.connection).toMatchObject({ status: "connecting", connectedAt: null });
      expect(again.state.help!.attempts).toEqual([
        expect.objectContaining({ kind: "credentials", code: "AUTH_TOKEN_MISMATCH" }),
      ]);
      expect(again.state.help!.checks.find((each) => each.id === "connection")?.line).toBe(
        "This device can't reach your gateway.",
      );
    } finally {
      again.stop();
    }
  });

  it("F-688: repeated reconnect failures keep their diagnosis without filling history or rewriting storage", async () => {
    const storage = memoryStorage();
    let writes = 0;
    const set = storage.set;
    storage.set = (key, value) => {
      if (key === "connect-attempts") writes += 1;
      return set(key, value);
    };
    const gateway = grantingGateway();
    gateway.refuseConnections = true;
    const host = testHost(gateway, storage);
    let now = NOW;
    let failure = "ETIMEDOUT";
    host.now = () => now;
    host.createWebSocket = (url) => Object.assign(gateway.createWebSocket(url), { failure });
    const client = new ClawtrateClient(host, ONCE);
    const check = async () => {
      await until(() => client.state.connection.retryAt !== null);
      await client.checkHelp();
      return client.state.help!;
    };
    try {
      await client.start();
      await client.connect({ url: URL_A });
      expect((await check()).attempts).toHaveLength(1);
      failure = "ECONNREFUSED";
      now += 30_000;
      await client.retryNow();
      expect((await check()).attempts.map(({ code }) => code)).toEqual([
        "ECONNREFUSED",
        "ETIMEDOUT",
      ]);
      const kept = storage.data.get("connect-attempts");

      now += 30_000;
      await client.retryNow();
      expect((await check()).checks.find((each) => each.id === "connection")?.line).toBe(
        "Nothing is listening at your gateway's address.",
      );
      expect(writes).toBe(2);
      expect(storage.data.get("connect-attempts")).toBe(kept);

      now += 9 * 60_000 + 30_000;
      await client.retryNow();
      expect((await check()).attempts.map(({ at }) => at)).toEqual([now, NOW + 30_000, NOW]);
      expect(writes).toBe(3);
    } finally {
      client.stop();
    }
  });

  it("F-688: reading history writes back the attempts still within seven days", async () => {
    const storage = memoryStorage();
    const gateway = grantingGateway();
    gateway.refuseConnections = true;
    const host = testHost(gateway, storage);
    host.now = () => NOW;
    const client = new ClawtrateClient(host, ONCE);
    try {
      await client.start();
      await client.connect({ url: URL_A });
      await until(() => storage.data.has("connect-attempts"));
      const raw = JSON.parse(storage.data.get("connect-attempts")!);
      const [recent] = raw.attempts;
      await storage.set(
        "connect-attempts",
        JSON.stringify({ ...raw, attempts: [recent, { ...recent, at: NOW - CONNECT_ATTEMPT_MS }] }),
      );

      await client.checkHelp();
      expect(client.state.help!.attempts).toEqual([recent]);
      expect(JSON.parse(storage.data.get("connect-attempts")!).attempts).toEqual([recent]);
    } finally {
      client.stop();
    }
  });

  it("F-688: setup keeps no attempt until its pairing is confirmed", async () => {
    const storage = memoryStorage();
    const gateway = grantingGateway();
    const client = new ClawtrateClient(testHost(gateway, storage), FAST);
    const setup = () =>
      client.connectWithSetupCode({
        url: URL_A,
        bootstrapToken: "fake-setup-code",
        expiresAtMs: Date.now() + 60_000,
      });
    try {
      await client.start();
      gateway.refuseConnections = true;
      await setup();
      await until(() => client.state.connection.status === "error");
      await client.checkHelp();
      expect(storage.data.has("connect-attempts")).toBe(false);

      gateway.refuseConnections = false;
      await setup();
      await until(() => client.state.discovery.status === "ready");
      expect(storage.data.has("connect-attempts")).toBe(false);

      gateway.refuseConnections = true;
      gateway.dropAll();
      await until(() => storage.data.has("connect-attempts"));
      expect(JSON.parse(storage.data.get("connect-attempts")!).attempts[0]).toMatchObject({
        stage: "socket",
        kind: "unknown",
      });
    } finally {
      client.stop();
    }
  });

  it("F-688: a socket the host says was refused makes Help say nothing is listening, with its causes apart", async () => {
    const storage = memoryStorage();
    const gateway = grantingGateway();
    gateway.refuseConnections = true;
    const host = testHost(gateway, storage);
    host.createWebSocket = (url) =>
      Object.assign(gateway.createWebSocket(url), { failure: "ECONNREFUSED" });
    const client = new ClawtrateClient(host, FAST);
    await client.start();
    void client.connect({ url: URL_A }).catch(() => {});
    await until(() => storage.data.has("connect-attempts"));
    await client.checkHelp();
    await until(() => client.state.help?.status === "ready");
    const check = client.state.help!.checks.find((each) => each.id === "connection")!;
    expect(check.line).toBe("Nothing is listening at your gateway's address.");
    expect(check.reason).toMatch(/^This device's last attempt to connect was refused/);
    expect(check.causes).toMatch(/SSH tunnel/);
    expect(check.reason).not.toMatch(/SSH/);
    expect(client.state.help!.attempts[0]).toMatchObject({
      stage: "socket",
      kind: "not-listening",
      code: "ECONNREFUSED",
    });
    for (const marker of MARKERS)
      expect(storage.data.get("connect-attempts"), marker).not.toContain(marker);
    client.stop();
  });
});
