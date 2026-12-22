// A bot's daily run limit as the app has it (#4319): folded from the record and written against a
// real engine in this process, and the line in the bot's chat that says its runs are used.
import { isRunsADay, MAX_RUNS_A_DAY } from "@clawtrate/core";
import { RUNS_A_DAY_MAX, type ShellBot } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { botOf } from "../src/fold/shell.ts";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

const limitOf = (me: Peer, botId: string) =>
  me.client.state.bots.find((each) => each.id === botId)?.runsADay;

const SAID =
  "Ada has used its 1 run for today. Routines and other bots can start it again tomorrow.";

describe("a bot's daily run limit in the app", () => {
  it("#4319: a limit set from one app reaches every app, and its runs today are counted by the engine", async () => {
    const { address, clock } = await engine([[{ type: "say", pieces: ["Done"] }]]);
    const me = await peer(address);
    const other = await peer(address);
    const botId = await bot(me);
    await until(other.client, () => limitOf(other, botId) === null);
    const runs = () => me.apply({ type: "readBotRuns", botId, stamp: stamp(me.client) });
    const set = (runsADay: number | null) =>
      me.apply({ type: "setBotRunLimit", botId, runsADay, stamp: stamp(me.client) });
    expect(await runs()).toEqual({ runsADay: null, used: 0, resetsAt: expect.any(Number) });

    await set(5);
    await until(me.client, () => limitOf(me, botId) === 5);
    await until(other.client, () => limitOf(other, botId) === 5);
    await me.apply({ type: "createTask", botId, text: "Hi", label: null });
    await until(me.client, (state) => state.tasksByBot[botId]?.some((t) => t.status === "done"));
    const now = await runs();
    expect(now).toMatchObject({ runsADay: 5, used: 1 });
    expect(now.resetsAt).toBeGreaterThan(clock.now());

    await set(null);
    await until(other.client, () => limitOf(other, botId) === null);
  });

  it("#4319: a write held to another connection, and one the engine refuses, change nothing", async () => {
    const { address } = await engine([]);
    const me = await peer(address, {
      rewrite: (frame) => {
        const payload = frame.payload as { runsADay?: number } | undefined;
        if (frame.kind === "bot.update" && payload?.runsADay === 7) payload.runsADay = 0;
      },
    });
    const botId = await bot(me);
    const elsewhere = { ...stamp(me.client), target: -1 };
    await expect(
      me.apply({ type: "setBotRunLimit", botId, runsADay: 5, stamp: elsewhere }),
    ).rejects.toThrow();
    await expect(
      me.apply({ type: "setBotRunLimit", botId, runsADay: 7, stamp: stamp(me.client) }),
    ).rejects.toThrow("Runs a day is a whole number from 1 to 1000.");
    expect(limitOf(me, botId)).toBeNull();
  });

  it("#4319: a bot from an engine that can hold no limit has none to set", () => {
    const row = { id: "ada", name: "Ada", renameId: null, previousName: null } as ShellBot;
    expect(botOf(row)).not.toHaveProperty("runsADay");
    expect(botOf({ ...row, runsADay: null })).toHaveProperty("runsADay", null);
  });

  it("#4319: the app takes the numbers the engine takes", () => {
    expect(MAX_RUNS_A_DAY).toBe(RUNS_A_DAY_MAX);
    expect([1, RUNS_A_DAY_MAX].every(isRunsADay)).toBe(true);
    expect([0, RUNS_A_DAY_MAX + 1, 1.5, NaN, "5", null].some(isRunsADay)).toBe(false);
  });

  it("#4319: the line that its runs are used is an item with the number, in the engine's words, live and read again", async () => {
    const { address, clock } = await engine([[{ type: "say", pieces: ["Done"] }]]);
    const me = await peer(address);
    const botId = await bot(me);
    await me.apply({ type: "setBotRunLimit", botId, runsADay: 1, stamp: stamp(me.client) });
    const main = await until(
      me.client,
      (state) => state.tasksByBot[botId]?.find((task) => task.isMain)?.key,
    );
    await me.apply({ type: "openSession", key: main });
    await me.apply({ type: "createTask", botId, text: "Hi", label: null });
    await until(me.client, (state) => state.tasksByBot[botId]?.some((t) => t.status === "done"));
    await me.client.command("checkin.create", {
      botId,
      name: "Hourly",
      text: "Look around",
      schedule: { kind: "every", ms: 3_600_000, anchor: clock.now() },
      target: "new-task",
    });
    // Due, and skipped: the bot's one run is used.
    clock.advance(3_600_000);
    const line = (peer: Peer) =>
      until(peer.client, (state) =>
        state.transcripts[main]?.items.find((item) => item.runsUsed !== undefined),
      );
    const shown = { role: "system", runsUsed: 1, blocks: [{ kind: "text", text: SAID }] };
    expect(await line(me)).toMatchObject(shown);
    const other = await peer(address);
    await until(other.client, (state) => state.tasksByBot[botId]);
    await other.apply({ type: "openSession", key: main });
    expect(await line(other)).toMatchObject(shown);
  });
});
