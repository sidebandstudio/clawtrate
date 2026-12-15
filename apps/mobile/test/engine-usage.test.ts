// The Usage screen's read on the engine (F-235), through the phone's own reader
// (`createUsageReader`) and a session on a real engine in this process: it asks the engine for the
// subscriptions' limits only, as the engine keeps no counts, and a read held to an older
// connection is refused. The agents that never report their limits are named in one line, only
// those installed on the engine's computer.

import type { BridgeCommand, BridgeResultFor, ProviderLimits } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  connected,
  engine,
  peer,
  stamp,
  until,
} from "../../../packages/engine-client/test/engine.ts";
import { ScriptedAgent } from "../../../packages/agents/src/index.ts";
import { noLimitsLine } from "../../../packages/ui/src/usage/words.ts";
import { limitsShown } from "../src/presentation/usage.ts";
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

  it("names OpenCode and Kiro in one line only once the engine has found them on its computer", async () => {
    const found = () =>
      Object.assign(new ScriptedAgent({ turns: [] }), {
        look: async () => ({ found: true as const, signedIn: true }),
      });
    const shown = async (agents: string[]) => {
      const { address } = await engine([], {
        agents: new Map([["codex", found()], ...agents.map((agent) => [agent, found()] as const)]),
      });
      const me = await peer(address);
      await connected(me.client);
      await until(me.client, (state) =>
        agents.every((agent) =>
          state.engineAgents?.some((each) => each.agent === agent && each.state === "ready"),
        ),
      );
      const limits = (await me.apply({
        type: "readUsageLimits",
        stamp: stamp(me.client),
      })) as ProviderLimits;
      // Kiro's default subscription is in the read whether or not it is there.
      expect(limits.providers.map((each) => each.provider)).toContain("kiro");
      const { providers, never } = limitsShown(limits, me.client.state.engineAgents ?? []);
      return {
        providers: providers.map((each) => each.provider),
        line: never.length ? noLimitsLine(never) : null,
      };
    };
    expect(await shown(["opencode", "kiro"])).toEqual({
      providers: ["codex", "claude"],
      line: "OpenCode and Kiro don't report their limits.",
    });
    expect(await shown(["kiro"])).toEqual({
      providers: ["codex", "claude"],
      line: "Kiro doesn't report its limits.",
    });
    expect(await shown([])).toEqual({ providers: ["codex", "claude"], line: null });
  });
});
