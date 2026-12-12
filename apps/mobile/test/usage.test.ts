// The Usage screen's reader on iPhone (`createUsageReader`), apart from a connection: one read at a
// time across screens, a stale or mismatched answer dropped, and errors in fixed, scrubbed words.
// Its reads through a gateway's client are in usage-gateway.test.ts; on the engine, in
// engine-usage.test.ts.

import { type BridgeCommand, type BridgeResultFor, type UsageReport } from "@clawtrate/core";
import { describe, expect, it, vi } from "vitest";
import { deferred, until } from "./fixtures/waits.ts";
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
