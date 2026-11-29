// #913: a gateway that restarts. OpenClaw 2026.10.6 and 2026.11.10 send `shutdown` with
// `restartExpectedMs` before an in-process restart closes the connection with 1012, and
// `shutdown` with its reason alone before a stop (measured, `docs/decisions.md`).

import { afterEach, describe, expect, it, vi } from "vitest";
import { ClawtrateClient, RESTART_WAIT_MS, type ClientOptions } from "../src/client.ts";
import { KEY, openTask, URL_A } from "./client-harness.ts";
import { FakeGateway, testHost, until } from "./fake-gateway.ts";

const RESTARTING = { reason: "gateway restarting", restartExpectedMs: 1500 };
const STOPPING = { reason: "gateway stopping" };
/** A backoff that doubles from 20 ms, so a few attempts show whether it grew. */
const DOUBLING: ClientOptions = { reconnect: { initialMs: 20, maxMs: 2_000 } };

async function connected(options: ClientOptions = DOUBLING) {
  const gateway = new FakeGateway();
  const client = new ClawtrateClient(testHost(gateway), options);
  await client.start();
  await client.connect({ url: URL_A, token: "bootstrap" });
  await until(() => client.state.discovery.status === "ready");
  return { client, gateway };
}

/** The wait before each reconnect attempt the client schedules from now on. */
function delays(client: ClawtrateClient): number[] {
  const seen: number[] = [];
  let last: number | null = null;
  client.store.subscribe((state) => {
    const at = state.connection.retryAt;
    if (at !== null && at !== last) seen.push(at - Date.now());
    last = at;
  });
  return seen;
}

/** The gateway goes away, announcing it with `notice` or with nothing, and refuses for a while. */
function goAway(gateway: FakeGateway, notice: object | null) {
  if (notice) gateway.emit("shutdown", notice);
  gateway.refuseConnections = true;
  gateway.dropAll();
}

afterEach(() => {
  vi.useRealTimers();
});

describe("F-614: a restart the gateway announces", () => {
  it("F-614: from the notice until the next hello it reads as restarting, and every attempt waits the first delay instead of doubling", async () => {
    const { client, gateway } = await connected();
    const waits = delays(client);
    goAway(gateway, RESTARTING);
    await until(() => client.state.connection.status === "reconnecting");
    expect(client.state.connection.restart).toBe("restarting");
    await until(() => waits.length >= 6);
    // Doubling from 20 ms, the sixth attempt would wait 640 ms.
    expect(Math.max(...waits)).toBeLessThan(30);
    gateway.refuseConnections = false;
    await until(() => client.state.connection.status === "connected");
    expect(client.state.connection.restart).toBeNull();
    client.stop();
  });

  it("F-614: two minutes after the notice without a hello it reads as late, and the attempts back off again", async () => {
    const { client, gateway } = await connected({ reconnect: { initialMs: 1_000, maxMs: 30_000 } });
    expect(RESTART_WAIT_MS).toBe(2 * 60_000);
    vi.useFakeTimers();
    goAway(gateway, RESTARTING);
    await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS - 1);
    expect(client.state.connection).toMatchObject({
      status: "reconnecting",
      restart: "restarting",
    });
    await vi.advanceTimersByTimeAsync(1);
    expect(client.state.connection.restart).toBe("late");
    const waits = delays(client);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(Math.max(...waits)).toBeGreaterThan(1_500);
    gateway.refuseConnections = false;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(client.state.connection).toMatchObject({ status: "connected", restart: null });
    client.stop();
  });

  it("F-614: a send the closed connection may have delivered is not sent again on the new one", async () => {
    const { client, gateway, transcript } = await openTask();
    // The gateway took the message and went away before it answered.
    gateway.handlers["chat.send"] = () => new Promise(() => {});
    client.sendMessage(KEY, "Are you back?");
    await until(() => gateway.calls("chat.send").length === 1);
    goAway(gateway, RESTARTING);
    await until(() => client.state.connection.restart === "restarting");
    gateway.refuseConnections = false;
    await until(() => client.state.connection.status === "connected");
    await until(
      () => transcript().status === "ready" && transcript().outbox[0]?.status !== "sending",
    );
    expect(gateway.calls("chat.send")).toHaveLength(1);
    client.stop();
  });
});

describe("F-614: what ends a restart before its hello", () => {
  it("F-614: a stop's notice after a restart notice ends the restart, and the backoff doubles", async () => {
    const { client, gateway } = await connected();
    gateway.emit("shutdown", RESTARTING);
    await until(() => client.state.connection.restart === "restarting");
    const waits = delays(client);
    goAway(gateway, STOPPING);
    await until(() => waits.length >= 6, 8_000);
    expect(client.state.connection).toMatchObject({ status: "reconnecting", restart: null });
    expect(Math.max(...waits)).toBeGreaterThan(300);
    client.stop();
  });

  it("F-614: Disconnect, or stopping the client, during a restart ends the restart", async () => {
    for (const end of ["disconnect", "stop"] as const) {
      const { client, gateway } = await connected();
      gateway.emit("shutdown", RESTARTING);
      await until(() => client.state.connection.restart === "restarting");
      if (end === "disconnect") await client.suspend();
      else client.stop();
      expect(client.state.connection.restart, end).toBeNull();
      client.stop();
    }
  });

  it("F-614: a gateway back from its restart that asks for pairing, or refuses this device, ends the restart", async () => {
    const refusals = [
      [
        "pairing",
        {
          code: "NOT_PAIRED",
          message: "pairing required",
          details: { code: "PAIRING_REQUIRED", requestId: "req-1", deviceId: "device-1" },
        },
      ],
      [
        "error",
        {
          code: "UNAUTHORIZED",
          message: "device token mismatch",
          details: { code: "AUTH_DEVICE_TOKEN_MISMATCH" },
        },
      ],
    ] as const;
    for (const [status, error] of refusals) {
      const { client, gateway } = await connected();
      goAway(gateway, RESTARTING);
      await until(() => client.state.connection.restart === "restarting");
      gateway.connectReply = () => ({ ok: false, error });
      gateway.refuseConnections = false;
      await until(() => client.state.connection.status === status);
      expect(client.state.connection.restart).toBeNull();
      client.stop();
    }
  });
});

describe("F-614: a gateway back on another protocol", () => {
  it("F-614: ends the restart, whether it refuses the hello or answers on that protocol, since nothing retries", async () => {
    for (const how of ["refused", "answered"] as const) {
      const { client, gateway } = await connected();
      goAway(gateway, RESTARTING);
      await until(() => client.state.connection.restart === "restarting");
      const replied = gateway.connectReply;
      gateway.connectReply = (params, url) => {
        if (how === "refused")
          return {
            ok: false,
            error: {
              code: "INVALID_REQUEST",
              message: "protocol mismatch",
              details: { code: "PROTOCOL_MISMATCH", expectedProtocol: 3 },
            },
          };
        const reply = replied(params, url);
        return reply.ok
          ? { ok: true, payload: { ...(reply.payload as object), protocol: 3 } }
          : reply;
      };
      gateway.refuseConnections = false;
      await until(() => client.state.connection.error?.code === "PROTOCOL_MISMATCH");
      expect(client.state.connection.restart, how).toBeNull();
      client.stop();
    }
  });
});

describe("F-614: a stop, or a drop the gateway didn't announce", () => {
  it("F-614: a stop's notice, and no notice at all, read as any lost connection: no restart, and the backoff doubles", async () => {
    for (const notice of [STOPPING, null]) {
      const { client, gateway } = await connected();
      const waits = delays(client);
      goAway(gateway, notice);
      await until(() => waits.length >= 6, 8_000);
      expect(client.state.connection).toMatchObject({ status: "reconnecting", restart: null });
      expect(Math.max(...waits)).toBeGreaterThan(300);
      client.stop();
    }
  });
});
