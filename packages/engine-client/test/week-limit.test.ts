// A bot's weekly limit as the app has it (#4659): folded from the record, written against a real
// engine in this process, and its week as the engine counts it.
import { isWeekTokens, WEEK_TOKENS_MAX, WEEK_TOKENS_MIN, type BotWeek } from "@clawtrate/core";
import * as wire from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { botOf } from "../src/fold/shell.ts";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

const limitOf = (me: Peer, botId: string) =>
  me.client.state.bots.find((each) => each.id === botId)?.weekLimit;
const week = (me: Peer, botId: string): Promise<BotWeek> =>
  me.apply({ type: "readBotWeek", botId, stamp: stamp(me.client) });

/** A run that says it used `tokens`. */
const using = (tokens: number) => [
  { type: "say" as const, pieces: ["Done"] },
  {
    type: "usage" as const,
    of: "turn" as const,
    count: { tokens: { read: tokens, reread: 0, written: 0 } },
  },
];

describe("a bot's weekly limit in the app", () => {
  it("#8203: the engine refuses a weekly limit meant for an earlier bot with the same id", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me);
    const createdAt = me.client.bot(botId)!.createdAt;
    const save = (at: number) =>
      me.apply({
        type: "setBotWeekLimit",
        botId,
        stamp: stamp(me.client),
        createdAt: at,
        limit: { tokens: 2000, pause: true, once: false },
      });
    await expect(save(createdAt - 1)).rejects.toThrow(wire.BOT_REPLACED);
    expect(limitOf(me, botId)).toBeNull();
    await save(createdAt);
    expect(limitOf(me, botId)?.tokens).toBe(2000);
  });

  it("#4659: a limit set from one app reaches every app, the engine counts its week, and a new chat refused at it makes none", async () => {
    const { address, clock } = await engine([using(1500)]);
    const me = await peer(address);
    const other = await peer(address);
    const botId = await bot(me);
    await until(other.client, () => limitOf(other, botId) === null);
    const set = (limit: { tokens: number; pause: boolean; once: boolean } | null) =>
      me.apply({ type: "setBotWeekLimit", botId, limit, stamp: stamp(me.client) });
    expect(await week(me, botId)).toMatchObject({ limit: null, used: 0, reports: true });

    await set({ tokens: 1000, pause: true, once: false });
    await until(me.client, () => limitOf(me, botId)?.tokens === 1000);
    await until(other.client, () => limitOf(other, botId)?.pause === true);
    await me.apply({ type: "createTask", botId, text: "Hi", label: null });
    await until(me.client, (state) => state.tasksByBot[botId]?.some((t) => t.status === "done"));
    const now = await week(me, botId);
    expect(now).toMatchObject({ used: 1500, reached: true, counted: 1, unreported: 0 });
    expect(now.resetsAt).toBeGreaterThan(clock.now());

    // New work is refused in the engine's words, and a new chat's first message leaves no chat.
    const chats = () => me.client.state.tasksByBot[botId]?.length;
    const before = chats();
    await expect(
      me.apply({ type: "createTask", botId, text: "And this", label: null }),
    ).rejects.toThrow("has used its 1,000 tokens this week. New work can start on Monday.");
    expect(chats()).toBe(before);

    await set({ tokens: 5000, pause: false, once: true });
    await until(other.client, () => limitOf(other, botId)?.until === now.resetsAt);
    expect(limitOf(other, botId)).toEqual({
      tokens: 5000,
      pause: false,
      until: now.resetsAt,
      held: true,
    });
    await set(null);
    await until(other.client, () => limitOf(other, botId) === null);
  });

  it("#7191: a one-week limit put back after its week is refused in the engine's words, and within it keeps its end", async () => {
    const { address, clock } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me);
    const limit = { tokens: 5000, pause: true, once: true };
    const set = (more: { limit: typeof limit | null; until?: number }) =>
      me.apply({ type: "setBotWeekLimit", botId, stamp: stamp(me.client), ...more });
    const ends = (await week(me, botId)).resetsAt;
    await set({ limit, until: ends });
    await until(me.client, () => limitOf(me, botId)?.until === ends);
    await set({ limit: null });
    await until(me.client, () => limitOf(me, botId) === null);
    await expect(set({ limit, until: clock.now() })).rejects.toThrow(
      "That limit was for one week only, and that week is over.",
    );
    expect(limitOf(me, botId)).toBeNull();
  });

  it("#4659: a write held to another connection, and one the engine refuses, change nothing", async () => {
    const { address } = await engine([]);
    const me = await peer(address, {
      rewrite: (frame) => {
        const payload = frame.payload as { weekLimit?: { tokens: number } } | undefined;
        if (frame.kind === "bot.update" && payload?.weekLimit?.tokens === 7000)
          payload.weekLimit.tokens = 7;
      },
    });
    const botId = await bot(me);
    const limit = { tokens: 5000, pause: true, once: false };
    await expect(
      me.apply({
        type: "setBotWeekLimit",
        botId,
        limit,
        stamp: { ...stamp(me.client), target: -1 },
      }),
    ).rejects.toThrow();
    await expect(
      me.apply({
        type: "setBotWeekLimit",
        botId,
        limit: { ...limit, tokens: 7000 },
        stamp: stamp(me.client),
      }),
    ).rejects.toThrow();
    expect(limitOf(me, botId)).toBeNull();
  });

  it("#4832: the app has when a bot's last counted run ended, and nothing from an engine that doesn't say", () => {
    const row = { id: "ada", name: "Ada", renameId: null, previousName: null } as wire.ShellBot;
    expect(botOf({ ...row, usedAt: 1500 })).toHaveProperty("usedAt", 1500);
    expect(botOf(row)).not.toHaveProperty("usedAt");
  });

  it("#4659: a bot from an engine without limits has none to set", () => {
    const row = { id: "ada", name: "Ada", renameId: null, previousName: null } as wire.ShellBot;
    expect(botOf(row)).not.toHaveProperty("weekLimit");
    expect(botOf({ ...row, weekLimit: null })).toHaveProperty("weekLimit", null);
  });

  it("#4659: the app takes the numbers the engine takes", () => {
    expect([WEEK_TOKENS_MIN, WEEK_TOKENS_MAX]).toEqual([
      wire.WEEK_TOKENS_MIN,
      wire.WEEK_TOKENS_MAX,
    ]);
    expect([WEEK_TOKENS_MIN, WEEK_TOKENS_MAX].every(isWeekTokens)).toBe(true);
    expect([999, WEEK_TOKENS_MAX + 1, 1000.5, NaN, "5000", null].some(isWeekTokens)).toBe(false);
  });
});
