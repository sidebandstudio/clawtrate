// The subscriptions' limits through the session and in the state, against a real engine in this
// process.
import type { LimitWindow } from "@clawtrate/agents";
import { CHANGED_WHILE_CHOOSING } from "@clawtrate/core";
import type { ShellSubscription } from "@clawtrate/engine/wire";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { limitsOf } from "../src/fold/usage.ts";
import { NotAvailable } from "../src/errors.ts";
import { NOT_CONNECTED, RETRY_FIRST_MS } from "../src/index.ts";
import { bot, connected, engine, peer, stamp, until, type Peer } from "./engine.ts";

const shellRead = (me: Peer) => until(me.client, (state) => state.discovery.status === "ready");
const read = (me: Peer) => me.apply({ type: "readUsageLimits", stamp: stamp(me.client) });

/** The limits after a turn in which the agent reported `windows` and `plan`. */
async function reported(windows: LimitWindow[], plan?: string) {
  const limits = { windows, ...(plan === undefined ? {} : { plan }) };
  const { address } = await engine([
    [
      { type: "limits", limits },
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
  return { me, botId, key, limits: await read(me) };
}

describe("usage limits on the engine", () => {
  it("lists the default subscriptions with no windows before any agent reports", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    await connected(me.client);
    // Asked before the first shell comes: the answer waits for it.
    expect(me.client.subscriptions()).toBeNull();
    const limits = await read(me);
    expect(limits).toEqual({
      status: "ok",
      updatedAt: null,
      refreshing: false,
      providers: ["codex", "claude", "opencode", "kiro", "pi", "antigravity"].map((agent) => ({
        provider: agent,
        displayName: {
          codex: "Codex",
          claude: "Claude Code",
          opencode: "OpenCode",
          kiro: "Kiro",
          pi: "pi",
          antigravity: "Antigravity",
        }[agent],
        windows: [],
        error: null,
        account: `${agent}:${agent}`,
        subscription: agent,
        plan: null,
        seenAt: null,
        out: null,
      })),
    });
    expect(limits).toMatchObject(me.client.state.usage!.limits);
  });

  it("gives the windows, plan and times an agent reported, in the answer and the state", async () => {
    const { me, botId, key, limits } = await reported(
      [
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
      "plus",
    );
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
          // Each window's own reading time, for the screen to say when it was read.
          readAt: seenAt,
          windowMinutes: 300,
        },
        { label: "Weekly", usedPercent: 40, resetAt: null, readAt: seenAt, windowMinutes: 10080 },
      ],
      error: null,
      account: "codex:codex",
      subscription: "codex",
      plan: "plus",
      seenAt,
      out: null,
    });
    expect(limits.providers[1]).toMatchObject({ provider: "claude", windows: [], seenAt: null });

    // The state holds the same entries, with only the fields its type names.
    const usage = me.client.state.usage!;
    expect(limits).toMatchObject(usage.limits);
    expect(Object.keys(usage.limits.providers[0]!).sort()).toEqual([
      "account",
      "displayName",
      "error",
      "provider",
      "windows",
    ]);
    // A shell whose subscriptions read the same keeps the state's usage.
    await me.apply({ type: "pinTask", key, pinned: true, stamp: stamp(me.client) });
    expect(me.client.state.tasksByBot[botId]?.find((task) => task.key === key)?.pinned).toBe(true);
    expect(me.client.state.usage).toBe(usage);
  });

  it("gives no time when none is reported and a subscription was never read (#2211)", async () => {
    const { limits } = await reported([]);
    // Codex was read and reported nothing; Claude Code, OpenCode, Kiro, pi and Antigravity were
    // never read, so no time covers them all.
    expect(limits.providers).toMatchObject([
      { seenAt: expect.any(Number) },
      { seenAt: null },
      { seenAt: null },
      { seenAt: null },
      { seenAt: null },
      { seenAt: null },
    ]);
    expect(limits.updatedAt).toBeNull();
  });

  it("keeps the oldest time when every subscription was read and none reported figures", () => {
    const read = (agent: "codex" | "claude", seenAt: number): ShellSubscription => ({
      id: agent,
      agent,
      name: agent,
      isDefault: true,
      homeChanged: false,
      limits: { windows: [], seenAt },
      out: null,
      models: [],
      modelsListed: false,
      modelsAt: null,
    });
    expect(limitsOf([read("codex", 2_000), read("claude", 1_000)]).updatedAt).toBe(1_000);
  });

  it("#3783: a newer reading leaves the weekly time alone and supplies missing times on older records", () => {
    const snapshot: ShellSubscription = {
      id: "codex",
      agent: "codex",
      name: "codex",
      isDefault: true,
      homeChanged: false,
      limits: {
        seenAt: 2_000,
        windows: [
          { id: "primary", usedPercent: 12, recordedAt: 2_000 },
          { id: "secondary", usedPercent: 40, recordedAt: 1_000 },
          { id: "legacy", usedPercent: 10 },
        ],
      },
      out: null,
      models: [],
      modelsListed: false,
      modelsAt: null,
    };
    const windows = limitsOf([snapshot]).providers[0]?.windows;
    expect(windows?.map((window) => window.readAt)).toEqual([2_000, 1_000, 2_000]);
    // #6734: only the older record's is marked as not its own.
    expect(windows?.map((window) => window.readAtShared)).toEqual([undefined, undefined, true]);
  });

  it("#3783: a run started by a person is counted while its question waits in the task list", async () => {
    const { address } = await engine([
      [{ type: "ask", id: "q", kind: "question", prompt: "Which bed?" }],
    ]);
    const me = await peer(address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "Water", label: null });
    await until(me.client, (state) =>
      state.tasksByBot[botId]?.some((task) => task.key === key && task.waitingFor === "question"),
    );
    const row = me.client.state.tasksByBot[botId]?.find((task) => task.key === key);
    expect(row?.asking).toMatchObject({ kind: "question", prompt: "Which bed?" });
    const counts = await me.apply({ type: "readWorkCounts", stamp: stamp(me.client), since: 0 });
    // Counted as it runs; what it uses is known once it ends.
    expect(counts).toEqual({
      since: 0,
      rows: [
        {
          botId,
          routineId: null,
          source: "person",
          runs: 1,
          use: {
            taskKey: key,
            taskTitle: "Water",
            account: "codex:codex",
            counted: 0,
            partly: 0,
            unreported: 0,
          },
        },
      ],
    });
  });

  it("#4318: the runs come with what they used, in their task and on their subscription", async () => {
    const used = { tokens: { read: 300, reread: 9000, written: 40 } };
    const { address } = await engine([
      [
        { type: "usage", of: "turn", count: used, covers: "part" },
        { type: "say", pieces: ["Done."] },
      ],
    ]);
    const me = await peer(address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "Water", label: null });
    await until(me.client, (state) =>
      state.tasksByBot[botId]?.some((task) => task.key === key && task.status === "done"),
    );
    const counts = await me.apply({ type: "readWorkCounts", stamp: stamp(me.client), since: 0 });
    expect(counts.rows.map((row) => row.use)).toEqual([
      {
        taskKey: key,
        taskTitle: "Water",
        account: "codex:codex",
        counted: 1,
        partly: 1,
        unreported: 0,
        ...used,
      },
    ]);
  });

  it("#4318: an engine that doesn't keep what runs use still gives its counts", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    await shellRead(me);
    // As an engine from before answers: `use` ignored, the plain rows.
    const row = { botId: "bot-1", checkInId: null, source: "person", runs: 3 };
    const read = vi
      .spyOn(me.client, "read")
      .mockImplementation(async () => ({ since: 0, rows: [row] }) as never);
    const counts = await me.apply({ type: "readWorkCounts", stamp: stamp(me.client), since: 0 });
    expect(read).toHaveBeenCalledWith("work.counts", { since: 0, use: true });
    expect(counts).toEqual({
      since: 0,
      rows: [{ botId: "bot-1", routineId: null, source: "person", runs: 3 }],
    });
  });

  it("#4318: a task whose title an engine doesn't say has none, not a made-up one", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    await shellRead(me);
    const row = { botId: "bot-1", checkInId: null, source: "person", runs: 3, taskId: "task-1" };
    const use = { subscriptionId: null, counted: 0, partly: 0, unreported: 3, used: {} };
    vi.spyOn(me.client, "read").mockImplementation(
      async () => ({ since: 0, rows: [{ ...row, ...use }] }) as never,
    );
    const counts = await me.apply({ type: "readWorkCounts", stamp: stamp(me.client), since: 0 });
    expect(counts.rows[0]?.use).toMatchObject({ taskKey: "task-1", taskTitle: "", unreported: 3 });
  });

  it("#4655: what runs used comes by hour, on its subscription's account", async () => {
    const used = { tokens: { read: 300, reread: 9000, written: 40 } };
    const { address, clock } = await engine([
      [
        { type: "usage", of: "turn", count: used },
        { type: "say", pieces: ["Done."] },
      ],
    ]);
    const me = await peer(address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "Water", label: null });
    await until(me.client, (state) =>
      state.tasksByBot[botId]?.some((task) => task.key === key && task.status === "done"),
    );
    // The engine reads the hours up to its own time, which this test's clock keeps.
    const now = vi.spyOn(Date, "now").mockReturnValue(clock.now());
    onTestFinished(() => now.mockRestore());
    const history = await me.apply({
      type: "readUsageHistory",
      stamp: stamp(me.client),
      range: "24h",
      timeZone: "UTC",
    });
    expect(history?.starts).toHaveLength(25);
    expect(history?.rows).toHaveLength(1);
    expect(history?.rows).toMatchObject([
      {
        bucket: 23,
        botId,
        agent: "codex",
        account: "codex:codex",
        runs: 1,
        counted: 1,
        partly: 0,
        unreported: 0,
        tokens: used.tokens,
      },
    ]);
  });

  it("#4654: says whether the engine kept any run at all, and nothing of it from an older engine", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    await shellRead(me);
    const answer = { range: "7d", zone: "UTC", starts: [0, 1], countedFrom: null, rows: [] };
    const history = async (ran: { ran?: boolean }) => {
      vi.spyOn(me.client, "read").mockResolvedValueOnce({ ...answer, ...ran } as never);
      return me.apply({
        type: "readUsageHistory",
        stamp: stamp(me.client),
        range: "7d",
        timeZone: "UTC",
      });
    };
    expect(await history({ ran: false })).toMatchObject({ ran: false, rows: [] });
    expect(await history({ ran: true })).toMatchObject({ ran: true });
    expect(await history({})).not.toHaveProperty("ran");
  });

  it("#4655: an engine without the usage history answers none, and the page keeps the limits", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    await shellRead(me);
    vi.spyOn(me.client, "read").mockImplementation(async () => {
      throw new NotAvailable();
    });
    const history = await me.apply({
      type: "readUsageHistory",
      stamp: stamp(me.client),
      range: "7d",
      timeZone: "UTC",
    });
    expect(history).toBeNull();
    expect(await read(me)).toMatchObject({ status: "ok" });
  });

  it("names windows given by id alone, as Claude Code gives them", async () => {
    const { limits } = await reported([
      { id: "five_hour", usedPercent: 10 },
      { id: "seven_day", usedPercent: 20 },
      { id: "seven_day_opus", usedPercent: 30 },
    ]);
    expect(limits.providers[0]?.windows.map((window) => window.label)).toEqual([
      "5-hour",
      "Weekly",
      "Opus",
    ]);
  });

  it("fails at once while the connection is not up", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    await shellRead(me);
    me.sockets.at(-1)!.socket.terminate();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    await expect(read(me)).rejects.toThrow(NOT_CONNECTED);
  });

  it("fails when the connection ends before the first shell", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    await connected(me.client);
    const reading = read(me);
    me.client.suspend();
    await expect(reading).rejects.toThrow(NOT_CONNECTED);
  });

  it("refuses a stamp from another connection, and the old engine's once another answers", async () => {
    const old = await engine([]);
    const me = await peer(old.address);
    await shellRead(me);
    const stale = { ...stamp(me.client), target: stamp(me.client).target - 1 };
    await expect(me.apply({ type: "readUsageLimits", stamp: stale })).rejects.toThrow(
      CHANGED_WHILE_CHOOSING,
    );

    // Stamped on the old engine, asked once another engine answers at the same address.
    const onOld = stamp(me.client);
    await old.close();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    const fresh = await engine([]);
    me.routeTo(fresh);
    me.clock.advance(RETRY_FIRST_MS);
    await until(me.client, (state) => state.connection.gatewayId === fresh.engineId);
    expect(me.sockets.at(-1)!.requested).toBe(old.address);
    await expect(me.apply({ type: "readUsageLimits", stamp: onOld })).rejects.toThrow(
      CHANGED_WHILE_CHOOSING,
    );
    await expect(read(me)).resolves.toMatchObject({ status: "ok" });
  });
});
