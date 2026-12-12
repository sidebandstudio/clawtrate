// The Usage screen's reads through a gateway's client (F-235, F-237): a read-only path with no
// polling, and a cancelled detail that sends no more history requests. The reader alone is in
// usage.test.ts; on the engine, which keeps no counts, in engine-usage.test.ts.

import { ClawtrateClient, createBridgeSession, gatewayStamp, initialUsage } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { FAST, URL_A, identifiedGateway } from "../../../packages/core/test/client-harness.ts";
import { deferred, testHost, until } from "../../../packages/core/test/fake-gateway.ts";
import { PHONE_CLIENT } from "../src/client-options.ts";
import { createUsageReader, safeUsageError } from "../src/usage-read.ts";

const request = { botId: "pip", period: "week", timeZone: "UTC" } as const;
const clean = (error: unknown) => safeUsageError(error, null, (text) => text);

describe("iPhone usage reads through a gateway's client", () => {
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
});
