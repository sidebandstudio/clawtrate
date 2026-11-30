import {
  ClawtrateClient,
  createBridgeSession,
  gatewayStamp,
  initialUsage,
  type BridgeCommand,
  type BridgeResultFor,
  type UsageReport,
} from "@clawtrate/core";
import { describe, expect, it, vi } from "vitest";
import { FAST, URL_A, identifiedGateway } from "../../../packages/core/test/client-harness.ts";
import { deferred, testHost, until } from "../../../packages/core/test/fake-gateway.ts";
import { PHONE_CLIENT } from "../src/client-options.ts";
import { createUsageReader, safeUsageError } from "../src/usage-read.ts";

type Read = Extract<BridgeCommand, { type: "readUsage" }>;

function report(read: Read): UsageReport {
  return {
    botId: read.botId,
    period: read.period,
    range: { timeZone: read.timeZone, startDate: "2026-11-01", endDate: "2026-11-29" },
    figure: {
      tokens: { input: 120, output: 80, cacheRead: 0, cacheWrite: 0, total: 200 },
      cost: { status: "estimate", usd: 0 },
      asOf: null,
      counting: false,
    },
    bots: null,
    tasks: null,
    tasksOmitted: 0,
    tasksCapped: false,
    detailCounting: false,
    sources: null,
    detailError: null,
  };
}

const stamp = { gatewayId: "gateway", target: 1 };
const request = { stamp, botId: "pip", period: "week", timeZone: "UTC" } as const;
const clean = (error: unknown) => safeUsageError(error, null, (text) => text);

/** Use the command's result type at the boundary, as the real bridge does. */
const sendVia =
  (handle: (command: BridgeCommand) => Promise<unknown>) =>
  <C extends BridgeCommand>(command: C) =>
    handle(command) as Promise<BridgeResultFor<C>>;

describe("iPhone usage reads", () => {
  it("F-235: opens a read-only path with no polling, refuses a different stamp and keeps no limits", async () => {
    const gateway = identifiedGateway();
    gateway.handlers["usage.status"] = () => ({ providers: [], updatedAt: 70 });
    gateway.handlers["usage.cost"] = () => ({
      totals: { totalTokens: 200, input: 120, output: 80, cacheRead: 0 },
    });
    const client = new ClawtrateClient(testHost(gateway), { ...FAST, ...PHONE_CLIENT });
    const session = createBridgeSession(client);
    try {
      await client.connect({ url: URL_A, token: "fixture" });
      await until(
        () =>
          client.state.discovery.status === "ready" && client.state.connection.gatewayId !== null,
      );
      expect(gateway.calls("usage.status")).toHaveLength(0);
      expect(gateway.calls("usage.cost")).toHaveLength(0);
      expect(gateway.calls("users.prefs.get")).not.toContainEqual({ keys: ["clawtrate.budgets"] });
      const on = gatewayStamp(client.state.connection);
      expect(client.state.connection.canWrite).toBe(false);
      const limitCommand = { type: "readUsageLimits", stamp: on } as const;
      const reportCommand = {
        type: "readUsage",
        ...request,
        stamp: on,
        detail: false,
      } as const;
      const stale = { ...on, target: on.target + 1 };
      await expect(session.apply({ ...limitCommand, stamp: stale })).rejects.toThrow();
      await expect(session.apply({ ...reportCommand, stamp: stale })).rejects.toThrow();
      expect(gateway.calls("usage.status")).toHaveLength(0);
      expect(gateway.calls("usage.cost")).toHaveLength(0);
      await expect(session.apply(limitCommand)).resolves.toMatchObject({
        status: "ok",
        updatedAt: 70,
        providers: [],
      });
      await expect(session.apply(reportCommand)).resolves.toMatchObject({
        figure: { missingTokens: ["cacheWrite"] },
      });
      expect(client.state.usage?.limits ?? initialUsage.limits).toEqual(initialUsage.limits);
    } finally {
      client.stop();
    }
  });

  it("F-237: a cancelled detail sends no more history requests and releases the reader", async () => {
    const gateway = identifiedGateway();
    gateway.handlers["usage.cost"] = () => ({ totals: { totalTokens: 100 } });
    gateway.handlers["sessions.usage"] = () => ({
      totals: { totalTokens: 100 },
      sessions: Array.from({ length: 10 }, (_, i) => ({
        key: `agent:pip:task-${i}`,
        usage: { totalTokens: 10 },
      })),
    });
    const first = deferred<unknown>();
    gateway.handlers["chat.history"] = () => first.promise;
    const client = new ClawtrateClient(testHost(gateway), { ...FAST, ...PHONE_CLIENT });
    const session = createBridgeSession(client);
    const send: Parameters<ReturnType<typeof createUsageReader>>[0] = async (command, current) => {
      if (command.type === "readUsage")
        return (await client.readUsage(command, command.stamp, current)) as never;
      return session.apply(command);
    };
    try {
      await client.connect({ url: URL_A, token: "fixture" });
      await until(
        () =>
          client.state.discovery.status === "ready" && client.state.connection.gatewayId !== null,
      );
      const asked = { ...request, stamp: gatewayStamp(client.state.connection) };
      const read = createUsageReader();
      let active = true;
      const pending = read(send, asked, () => active, clean);
      await until(() => gateway.calls("chat.history").length === 4);
      active = false;
      first.resolve({ messages: [] });
      await expect(pending).resolves.toBeNull();
      expect(gateway.calls("chat.history")).toHaveLength(4);
      await expect(read(send, { ...asked, botId: null }, () => true, clean)).resolves.toMatchObject(
        {
          report: { status: "ready" },
        },
      );
    } finally {
      client.stop();
    }
  });

  it("serializes reads across screens, skips obsolete queued periods, and drops the old answer", async () => {
    const read = createUsageReader();
    const first = deferred<UsageReport>();
    const handle = vi.fn(async (command: BridgeCommand) => {
      if (command.type !== "readUsage") throw new Error("unexpected command");
      return command.period === "week" ? first.promise : report(command);
    });
    const send = sendVia(handle);
    let isOld = true;
    const old = read(send, request, () => isOld, clean);
    await until(() => handle.mock.calls.length === 1);
    isOld = false;
    const skipped = read(send, { ...request, botId: null, period: "today" }, () => false, clean);
    const latest = read(send, { ...request, period: "month", botId: "otto" }, () => true, clean);
    await Promise.resolve();
    expect(handle).toHaveBeenCalledTimes(1);
    first.resolve(report(handle.mock.calls[0]![0] as Read));
    await expect(old).resolves.toBeNull();
    await expect(skipped).resolves.toBeNull();
    await expect(latest).resolves.toMatchObject({
      report: { status: "ready", value: { botId: "otto", period: "month" } },
    });
    expect(handle).toHaveBeenCalledTimes(2);
  });

  it("drops a stale overview before sending its second request", async () => {
    const read = createUsageReader();
    const limits = deferred<unknown>();
    const handle = vi.fn(() => limits.promise);
    let current = true;
    const old = read(sendVia(handle), { ...request, botId: null }, () => current, clean);
    await until(() => handle.mock.calls.length === 1);
    current = false;
    limits.resolve({ providers: [] });
    await expect(old).resolves.toBeNull();
    expect(handle).toHaveBeenCalledExactlyOnceWith({ type: "readUsageLimits", stamp });
  });

  it.each([{ botId: "otto" }, { period: "today" }])(
    "drops a mismatched reply (%j)",
    async (wrong) => {
      const read = createUsageReader();
      const send = sendVia(async (command) => ({ ...report(command as Read), ...wrong }));
      await expect(read(send, request, () => true, clean)).resolves.toMatchObject({
        report: { status: "error" },
      });
    },
  );

  it("distinguishes an unknown method from a failure and scrubs addresses and credentials", async () => {
    const read = createUsageReader();
    const url = "wss://gateway.example.test:3333/ws";
    const redact = (error: unknown) =>
      safeUsageError(error, url, (line) => line.replaceAll("fixture-secret", "•••"));
    const send = sendVia(async (command) => {
      if (command.type === "readUsageLimits") throw new Error("unknown method: usage.status");
      throw new Error(
        `Timed out on ${url}, Gateway.Example.Test:3333, gateway.example.test (fixture-secret).`,
      );
    });
    await expect(read(send, { ...request, botId: null }, () => true, redact)).resolves.toEqual({
      limits: { status: "unavailable" },
      report: {
        status: "error",
        message: "Timed out on the gateway, the gateway, the gateway (•••).",
      },
    });
  });
});
