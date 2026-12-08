// The subscriptions' limits through the session, against a real engine in this process.
import { GATEWAY_CHANGED_MESSAGE } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { OutcomeUnknownError } from "../src/index.ts";
import { bot, connected, engine, peer, stamp, until, type Peer } from "./engine.ts";

const shellRead = (me: Peer) => until(me.client, (state) => state.discovery.status === "ready");

describe("usage limits on the engine", () => {
  it("lists the two default subscriptions with no windows before any agent reports", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    await connected(me.client);
    // Asked before the first shell comes: the answer waits for it.
    expect(me.client.subscriptions()).toBeNull();
    const limits = await me.apply({ type: "readUsageLimits", stamp: stamp(me.client) });
    expect(limits).toEqual({
      status: "ok",
      updatedAt: null,
      refreshing: false,
      providers: ["codex", "claude"].map((agent) => ({
        provider: agent,
        displayName: agent === "codex" ? "Codex" : "Claude Code",
        windows: [],
        error: null,
        subscription: agent,
        plan: null,
        seenAt: null,
        out: null,
      })),
    });
  });

  it("gives the windows, plan and times an agent reported", async () => {
    const { address } = await engine([
      [
        {
          type: "limits",
          limits: {
            windows: [
              {
                id: "primary",
                usedPercent: 12.5,
                resetsAt: "2026-12-07T20:00:00.000Z",
                windowMinutes: 300,
              },
              { id: "secondary", usedPercent: 40, windowMinutes: 10080 },
              // No percentage: nothing to show.
              { id: "tertiary", windowMinutes: 60 },
            ],
            plan: "plus",
          },
        },
        { type: "say", pieces: ["Done."] },
      ],
    ]);
    const me = await peer(address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: null });
    // The limits are committed before the turn ends, so their shell comes first.
    await until(me.client, (state) =>
      state.tasksByBot[botId]?.some((task) => task.key === key && task.status === "done"),
    );
    const limits = await me.apply({ type: "readUsageLimits", stamp: stamp(me.client) });
    const seenAt = limits.updatedAt;
    expect(seenAt).toEqual(expect.any(Number));
    expect(limits.providers[0]).toEqual({
      provider: "codex",
      displayName: "Codex",
      windows: [
        {
          label: "5-hour",
          usedPercent: 12.5,
          resetAt: Date.parse("2026-12-07T20:00:00.000Z"),
          windowMinutes: 300,
        },
        { label: "Weekly", usedPercent: 40, resetAt: null, windowMinutes: 10080 },
      ],
      error: null,
      subscription: "codex",
      plan: "plus",
      seenAt,
      out: null,
    });
    expect(limits.providers[1]).toMatchObject({ provider: "claude", windows: [], seenAt: null });
  });

  it("fails as unknown when the connection ends before the first shell", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    await connected(me.client);
    const read = me.apply({ type: "readUsageLimits", stamp: stamp(me.client) });
    me.client.suspend();
    await expect(read).rejects.toBeInstanceOf(OutcomeUnknownError);
    expect(me.client.subscriptions()).toBeNull();
  });

  it("refuses a stamp from another connection", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    await shellRead(me);
    const stale = { ...stamp(me.client), target: stamp(me.client).target - 1 };
    await expect(me.apply({ type: "readUsageLimits", stamp: stale })).rejects.toThrow(
      GATEWAY_CHANGED_MESSAGE,
    );
  });
});
