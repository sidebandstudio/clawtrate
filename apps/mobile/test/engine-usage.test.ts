// The Usage screen's read on the engine (F-235), through the phone's own reader
// (`createUsageReader`) and a session on a real engine in this process: it asks the engine for the
// subscriptions' limits only, as the engine keeps no counts, and a read held to an older
// connection is refused.

import type { BridgeCommand, BridgeResultFor } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  connected,
  engine,
  peer,
  stamp,
  until,
} from "../../../packages/engine-client/test/engine.ts";
import { createUsageReader } from "../src/usage-read.ts";

const clean = (error: unknown) => String(error);

describe("F-235 on the engine: the Usage screen's read", () => {
  it("asks only for the limits, reads no counts, and refuses an older connection's read", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    await connected(me.client);
    await until(me.client, (state) => state.discovery.status === "ready");
    const asked: string[] = [];
    const send = async <C extends BridgeCommand>(command: C): Promise<BridgeResultFor<C>> => {
      asked.push(command.type);
      return me.apply(command);
    };
    const request = {
      stamp: stamp(me.client),
      botId: null,
      period: "week" as const,
      timeZone: "UTC",
      counts: false,
    };
    const read = createUsageReader();
    const now = await read(send, request, () => true, clean);
    expect(now).toMatchObject({
      limits: {
        status: "ready",
        value: {
          status: "ok",
          providers: [
            { provider: "codex" },
            { provider: "claude" },
            { provider: "opencode" },
            { provider: "kiro" },
            { provider: "pi" },
            { provider: "antigravity" },
          ],
        },
      },
      report: { status: "unavailable" },
    });
    expect(asked).toEqual(["readUsageLimits"]);

    const older = { ...request.stamp, target: request.stamp.target - 1 };
    const stale = await createUsageReader()(send, { ...request, stamp: older }, () => true, clean);
    expect(stale?.limits).toMatchObject({ status: "error" });
    expect(stale?.report).toEqual({ status: "unavailable" });
  });
});
