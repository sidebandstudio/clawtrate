// What each run used, kept in the commit that ends it (`turns/usage.ts`): every way a run ends, and
// each way a number could be counted twice or lost. The program is a stand-in the test speaks for.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type {
  AgentAdapter,
  AgentEvent,
  TurnFailure,
  UsageCount,
  UsageEvent,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { realpathSync } from "node:fs";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  createTurnRunner,
  Live,
  subscriptionDeciders,
  type BotSetup,
  type StoredEvent,
} from "../src/index.ts";
import { viewEvent } from "../src/older-view.ts";
import {
  migrateTo,
  MIGRATIONS,
  openDatabase,
  RUN_REPORT_MIGRATION,
  RUN_USE_MIGRATION,
} from "../src/schema.ts";
import { usedSince } from "../src/turns/usage.ts";
import { BUCKETS, bucketStarts, keepSubscriptionName, USAGE_ROWS_MAX } from "../src/turns/use.ts";
import { MAX_ANSWER_BYTES, type UsageBuckets } from "../src/wire/frames.ts";
import { readScope } from "../src/wire/scopes.ts";
import {
  BEFORE_RUN_REPORT,
  BEFORE_RUN_USE,
  BEFORE_USAGE,
  createTask,
  recordPath,
  taskIdOf,
  testRecord,
} from "./helpers.ts";
import { manualClock } from "./socket.ts";

const BOT: BotSetup = { folder: "/bots/ada", agent: "scripted", instructions: "Be brief." };

const tokens = (read: number, reread: number, written: number) => ({ read, reread, written });
const usd = (amount: number) => ({ amount, unit: "USD" });

/** A turn the program has, which the test speaks for. */
interface Given {
  say(event: AgentEvent): void;
  /** A report of what was used, of this turn unless `turnId` names another. */
  used(report: Omit<UsageEvent, "type" | "turnId">, turnId?: string): void;
  end(outcome: "finished" | "stopped"): void;
  fail(failure: TurnFailure): void;
  /** The conversation is gone: the program goes on in a new one, `id`. */
  goesOnIn(id: string): void;
  /** The program ends with the turn still running. */
  crash(): void;
}

/**
 * A program that resumes a conversation, and starts a new one with the next of `ids`; with
 * `model`, it says its sessions run on that one.
 */
function program(ids: string[] = ["c-1"], model?: string, effort?: string) {
  const given: Given[] = [];
  const waiting: ((turn: Given) => void)[] = [];
  /** The next turn the program is given. */
  const next = () =>
    new Promise<Given>((resolve) => {
      const turn = given.shift();
      if (turn) resolve(turn);
      else waiting.push(resolve);
    });
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => ({
      canSteer: false,
      canResumeAfterRestart: true,
      permissionModes: [],
      hasSpeedOption: false,
    }),
    async openSession(input) {
      const listeners = new Set<(event: AgentEvent) => void>();
      const say = (event: AgentEvent) => {
        for (const listener of [...listeners]) listener(event);
      };
      const ready = { type: "session", status: "ready" } as const;
      const agentSessionId = input.resumeSessionId ?? ids.shift()!;
      let running = "";
      return {
        subscribe(listener) {
          listeners.add(listener);
          listener({
            ...ready,
            agentSessionId,
            ...(model !== undefined && { model }),
            ...(effort !== undefined && { effort }),
          });
          return () => listeners.delete(listener);
        },
        async startTurn({ turnId }) {
          running = turnId;
          say({ type: "turn_started", turnId });
          const turn: Given = {
            say,
            used: (report, of = turnId) => say({ type: "usage", turnId: of, ...report }),
            end: (outcome) => say({ type: "turn_ended", turnId, outcome }),
            fail: (failure) => say({ type: "turn_ended", turnId, outcome: "failed", failure }),
            goesOnIn(id) {
              say({ ...ready, conversationGone: true });
              say({ ...ready, agentSessionId: id });
            },
            crash: () => say({ type: "session", status: "closed" }),
          };
          const waits = waiting.shift();
          if (waits) waits(turn);
          else given.push(turn);
        },
        steerTurn: async () => {},
        interruptTurn: async () => say({ type: "turn_ended", turnId: running, outcome: "stopped" }),
        respond: async () => {},
        close: async () => say({ type: "session", status: "closed" }),
      };
    },
  };
  return { adapter, next };
}

/** A record with a runner on `agent`; `restart` ends this engine and opens its record in another. */
function engine(agent: ReturnType<typeof program>, path = recordPath()) {
  const engineHome = realpathSync(tempDir("engine-home-"));
  const clock = manualClock();
  clock.advance(10_000);
  const start = () => {
    const deciders = subscriptionDeciders({ engineHome });
    const record = testRecord(path, { newId: randomUUID, deciders });
    const runner = createTurnRunner({
      record,
      agents: new Map([[agent.adapter.kind, agent.adapter]]),
      resolveBot: async () => ({ ...BOT, agent: agent.adapter.kind }),
      live: new Live(),
      clock,
    });
    record.startWorker({ handlers: runner.handlers, now: clock.now });
    onTestFinished(() => runner.close());
    return record;
  };
  let record = start();
  const commit = (kind: string, payload: Record<string, unknown>) => {
    const result = record.commit({ id: randomUUID(), kind, payload, at: clock.now() });
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  const taskId = taskIdOf(createTask(record));
  const ended = () =>
    new Promise<StoredEvent>((resolve) => {
      const stop = record.subscribe((event) => {
        if (event.kind !== "turn.ended") return;
        stop();
        resolve(event);
      });
    });
  /** Sends a message and speaks for the program until its run ends; the run's end. */
  const run = async (speak: (turn: Given, turnId: string) => void, task = taskId) => {
    const over = ended();
    const sent = commit("message.send", { taskId: task, text: "Go" });
    speak(await agent.next(), String(sent.events[0]?.payload.startsTurn));
    return over;
  };
  /** Rows of the record as they are on disk now. */
  const rows = (sql: string) => {
    const db = new DatabaseSync(path);
    try {
      return db.prepare(sql).all();
    } finally {
      db.close();
    }
  };
  /** Each run in order: what it used, or null where nothing is kept. */
  const uses = () =>
    rows(
      `SELECT turn_usage.* FROM turns LEFT JOIN turn_usage ON turn_id = turns.id ORDER BY turns.rowid`,
    ).map((row) =>
      row.turn_id === null
        ? null
        : {
            ...(row.tokens_read !== null && {
              tokens: tokens(
                Number(row.tokens_read),
                Number(row.tokens_reread),
                Number(row.tokens_written),
              ),
            }),
            ...(row.cost !== null && { cost: { amount: row.cost, unit: row.cost_unit } }),
            part: row.part === 1,
          },
    );
  const restart = () => {
    record.close();
    record = start();
  };
  const write = (sql: string) => {
    const db = new DatabaseSync(path);
    try {
      db.exec(sql);
    } finally {
      db.close();
    }
  };
  const read = (payload: Record<string, unknown>) =>
    (record.readers()["work.counts"]?.(payload) as { value: Record<string, unknown> }).value;
  /** What `usage.buckets` answers for the last day by hour, in UTC, at the clock's time. */
  const buckets = (payload: Record<string, unknown> = {}) =>
    record
      .readers()
      ["usage.buckets"]?.({ range: "24h", zone: "UTC", now: clock.now(), ...payload });
  return {
    taskId,
    commit,
    ended,
    run,
    rows,
    uses,
    restart,
    write,
    read,
    buckets,
    record: () => record,
  };
}

/** The program's running total for its conversation, as Claude Code gives it with each result. */
const total = (count: UsageCount, atLeast?: UsageEvent["atLeast"]) => ({
  of: "conversation" as const,
  count,
  covers: "whole" as const,
  ...(atLeast && { atLeast }),
});
const own = (read: number, reread: number, written: number) => ({
  of: "turn" as const,
  count: { tokens: tokens(read, reread, written) },
});

describe("what a run used", () => {
  it("#4318: a finished run keeps the last its program said, in the commit that ends it", async () => {
    const e = engine(program());
    const end = await e.run((turn) => {
      turn.used(own(100, 0, 5));
      turn.used(own(150, 900, 12));
      turn.end("finished");
    });
    expect(end.payload.used).toEqual({ count: { tokens: tokens(150, 900, 12) } });
    expect(e.uses()).toEqual([{ tokens: tokens(150, 900, 12), part: false }]);
  });

  it("#4318: a run whose program says nothing keeps nothing, never a zero", async () => {
    const e = engine(program());
    const end = await e.run((turn) => turn.end("finished"));
    expect(end.payload).not.toHaveProperty("used");
    expect(e.uses()).toEqual([null]);
  });

  it("#4318: each run of a conversation keeps only what the total grew by", async () => {
    const e = engine(program());
    await e.run((turn) => {
      turn.used(total({ tokens: tokens(100, 1000, 10), cost: usd(0.25) }));
      turn.end("finished");
    });
    await e.run((turn) => {
      turn.used(total({ tokens: tokens(130, 3000, 25), cost: usd(0.75) }, tokens(20, 1500, 10)));
      turn.end("finished");
    });
    // The same total again: nothing more was used.
    await e.run((turn) => {
      turn.used(total({ tokens: tokens(130, 3000, 25), cost: usd(0.75) }));
      turn.end("finished");
    });
    expect(e.uses()).toEqual([
      { tokens: tokens(100, 1000, 10), cost: usd(0.25), part: false },
      { tokens: tokens(30, 2000, 15), cost: usd(0.5), part: false },
      null,
    ]);
  });

  it("#4318: a conversation resumed after a restart goes on from its last total", async () => {
    const e = engine(program());
    await e.run((turn) => {
      turn.used(total({ cost: usd(1) }));
      turn.end("finished");
    });
    e.restart();
    await e.run((turn) => {
      turn.used(total({ cost: usd(1.5) }));
      turn.end("finished");
    });
    expect(e.uses()).toMatchObject([{ cost: usd(1) }, { cost: usd(0.5) }]);
  });

  it("#4318: a total a restarted program began again counts whole, though it is higher than before", async () => {
    // The recording `multi_turn_restart`: 11,792 read again and then 11,811, each run's own.
    const e = engine(program());
    const first = tokens(3, 11_792, 7);
    const second = tokens(3, 11_811, 7);
    await e.run((turn) => {
      turn.used(total({ tokens: first, cost: usd(0.0036516) }, first));
      turn.end("finished");
    });
    e.restart();
    await e.run((turn) => {
      turn.used(total({ tokens: second, cost: usd(0.0036573) }, second));
      turn.end("finished");
    });
    expect(e.uses()).toEqual([
      { tokens: first, cost: usd(0.0036516), part: false },
      { tokens: second, cost: usd(0.0036573), part: false },
    ]);
  });

  it("#4318: a total gone on from an older save gives that run nothing, never all of it, and the next counts on", async () => {
    const e = engine(program());
    await e.run((turn) => {
      turn.used(total({ tokens: tokens(60_000, 1_030_000, 10_000), cost: usd(4) }));
      turn.end("finished");
    });
    e.restart();
    const own = tokens(10_000, 39_000, 1000);
    await e.run((turn) => {
      turn.used(total({ tokens: tokens(50_000, 990_000, 10_000), cost: usd(3.8) }, own));
      turn.end("finished");
    });
    await e.run((turn) => {
      turn.used(total({ tokens: tokens(60_000, 1_029_000, 11_000), cost: usd(4) }, own));
      turn.end("finished");
    });
    expect(e.uses()).toMatchObject([{ part: false }, null, { tokens: own, part: false }]);
  });

  it("#4318: a conversation from before the counting gives its first run nothing, and counts from it on", async () => {
    const e = engine(program());
    await e.run((turn) => turn.end("finished"));
    e.write("DELETE FROM conversation_usage");
    const first = await e.run((turn) => {
      turn.used(total({ cost: usd(8) }));
      turn.end("finished");
    });
    expect(first.payload.used).toEqual({
      totals: [{ conversation: "c-1", count: { cost: usd(8) } }],
    });
    await e.run((turn) => {
      turn.used(total({ cost: usd(8.5) }));
      turn.end("finished");
    });
    expect(e.uses()).toEqual([null, null, { cost: usd(0.5), part: false }]);
  });

  it.each([
    ["a person's Stop", "turn.stop"],
    ["the time limit", "turn.limit"],
  ])("#4318: a run ended by %s keeps what came back before it, as part of it", async (_, kind) => {
    const e = engine(program());
    await e.run((turn, turnId) => {
      turn.used(own(100, 0, 5));
      e.commit(kind, { turnId });
    });
    expect(e.record().snapshot(e.taskId).turns).toMatchObject([{ status: "stopped" }]);
    expect(e.uses()).toEqual([{ tokens: tokens(100, 0, 5), part: true }]);
  });

  it("#4318: a stopped run is whole when its program counts the call it cut", async () => {
    const e = engine(program());
    await e.run((turn) => {
      turn.used(total({ cost: usd(0.5) }));
      turn.end("stopped");
    });
    expect(e.uses()).toEqual([{ cost: usd(0.5), part: false }]);
  });

  it("#4318: a failed run, and one whose program ended, keep what was said, and the next counts on from it", async () => {
    const e = engine(program());
    await e.run((turn) => {
      turn.used({ of: "conversation", count: { cost: usd(1) } });
      turn.fail({ kind: "other", message: "It broke." });
    });
    await e.run((turn) => {
      turn.used({ of: "conversation", count: { cost: usd(1.5) } });
      turn.crash();
    });
    await e.run((turn) => {
      turn.used({ of: "conversation", count: { cost: usd(3) } });
      turn.end("finished");
    });
    expect(e.uses()).toEqual([
      { cost: usd(1), part: true },
      { cost: usd(0.5), part: true },
      { cost: usd(1.5), part: false },
    ]);
  });

  it("#4318: a run a restart cut keeps nothing, and what it used is in the next run's, once", async () => {
    const agent = program();
    const e = engine(agent);
    await e.run((turn) => {
      turn.used(total({ cost: usd(1) }));
      turn.end("finished");
    });
    e.commit("message.send", { taskId: e.taskId, text: "Go" });
    (await agent.next()).used(total({ cost: usd(1.25) }));
    e.restart();
    expect(e.record().snapshot(e.taskId).turns.at(-1)).toMatchObject({ status: "stopped" });
    await e.run((turn) => {
      turn.used(total({ cost: usd(2) }));
      turn.end("finished");
    });
    expect(e.uses()).toMatchObject([{ cost: usd(1) }, null, { cost: usd(1) }]);
  });

  it("#4318: a run that goes on in a new conversation keeps what both used", async () => {
    const e = engine(program(["c-1"]));
    await e.run((turn) => {
      turn.used(total({ cost: usd(1) }));
      turn.end("finished");
    });
    await e.run((turn) => {
      turn.used(total({ cost: usd(1.5) }));
      turn.goesOnIn("c-2");
      turn.used(total({ cost: usd(0.25) }));
      turn.end("finished");
    });
    await e.run((turn) => {
      turn.used(total({ cost: usd(1.25) }));
      turn.end("finished");
    });
    expect(e.uses()).toMatchObject([
      { cost: usd(1) },
      { cost: usd(0.75), part: false },
      { cost: usd(1) },
    ]);
  });

  it("#4318: a helper's work the program doesn't count makes a finished run part of it", async () => {
    const e = engine(program());
    await e.run((turn) => {
      turn.used({ ...own(100, 0, 5), covers: "part" });
      turn.end("finished");
    });
    expect(e.uses()).toEqual([{ tokens: tokens(100, 0, 5), part: true }]);
  });

  it("#4318: a report for another run, or after the run ended, is not counted", async () => {
    const e = engine(program());
    await e.run((turn) => {
      turn.used(own(100, 0, 5));
      turn.used(own(900, 0, 90), "another");
      turn.end("finished");
      turn.used(own(800, 0, 80));
    });
    expect(e.uses()).toEqual([{ tokens: tokens(100, 0, 5), part: false }]);
  });

  it("#4318: two runs of one message, as a failed one and its retry are, each keep their own, once", () => {
    const e = engine(program());
    e.write(`INSERT INTO turns (id, task_id, message_id, status, created_at, started_at, subscription_id)
        VALUES ('t-1', '${e.taskId}', 'm-1', 'running', 1, 1, 'codex');
      INSERT INTO messages (id, task_id, role, text, status, turn_id, created_at, ordinal)
        VALUES ('m-1', '${e.taskId}', 'person', 'Go', 'sent', 't-1', 1, 1);`);
    e.commit("turn.session", { taskId: e.taskId, agentSessionId: "c-9", begun: true });
    const end = (turnId: string, amount: number, more: Record<string, unknown>) =>
      e.commit("turn.end", {
        turnId,
        ...more,
        usage: [{ ...total({ cost: usd(amount) }), conversation: "c-9" }],
      });
    const failure = { failureKind: "usage-limit", failureMessage: "Out.", resetsAt: 50_000 };
    end("t-1", 1, { status: "failed", ...failure });
    e.write(`INSERT INTO turns (id, task_id, message_id, status, created_at, started_at,
        subscription_id) VALUES ('t-2', '${e.taskId}', 'm-1', 'running', 2, 2, 'codex');`);
    end("t-2", 3, { status: "finished" });
    // The first run's end said again changes nothing.
    expect(end("t-1", 5, { status: "finished" }).events).toEqual([]);
    expect(e.uses()).toMatchObject([{ cost: usd(1) }, { cost: usd(2) }]);
  });

  it("#4318: goes with its task, and with its bot", async () => {
    const e = engine(program(["c-1", "c-2"]));
    const other = String(e.commit("task.create", { botId: "bot-1" }).events[0]?.taskId);
    for (const task of [e.taskId, other]) {
      await e.run((turn) => {
        turn.used(total({ cost: usd(1) }));
        turn.end("finished");
      }, task);
    }
    const kept = () => [
      e.rows("SELECT turn_id FROM turn_usage").length,
      e
        .rows("SELECT conversation_id FROM conversation_usage ORDER BY conversation_id")
        .map((row) => row.conversation_id),
    ];
    expect(kept()).toEqual([2, ["c-1", "c-2"]]);
    e.commit("task.delete", { taskId: e.taskId });
    expect(kept()).toEqual([1, ["c-2"]]);
    e.write("UPDATE bots SET status = 'removed' WHERE id = 'bot-1'");
    e.commit("bot.settle", { botId: "bot-1", work: "purge", ok: true });
    expect(kept()).toEqual([0, []]);
  });

  it("#6491: prompt settings belong only to that turn and a model refusal keeps only the request", async () => {
    const e = engine(program(["c-1"], "auto", "high"));
    e.commit("task.model.set", { taskId: e.taskId, model: "alias", effort: "low" });
    const first = await e.run((turn, turnId) => {
      turn.say({ type: "turn_settings", turnId, model: "confirmed", effort: "low" });
      turn.say({ type: "turn_settings", turnId: "another", model: "late" });
      turn.used(own(5, 0, 1));
      turn.end("finished");
    });
    const refused = await e.run((turn) => turn.fail({ kind: "model_refused" }));
    expect(first.payload).toMatchObject({ ranModel: "confirmed", ranEffort: "low" });
    expect(refused.payload).toMatchObject({ failureChoice: "alias", failureKind: "model-refused" });
    expect(refused.payload).not.toHaveProperty("ranModel");
    expect(refused.payload).not.toHaveProperty("ranEffort");
    expect(e.rows("SELECT model FROM run_use")).toEqual([{ model: "alias" }, { model: "alias" }]);
    e.restart();
    const [one, two] = e.record().snapshot(e.taskId).turns;
    expect(one).toMatchObject({ model: "alias", ranModel: "confirmed", ranEffort: "low" });
    expect(two).not.toHaveProperty("ranModel");
  });

  it("#6491: an ACP startup model never fills a missing prompt report on a reused session", async () => {
    const standIn = program(["c-1"], "auto", "high");
    const e = engine({ ...standIn, adapter: { ...standIn.adapter, kind: "kiro" } });
    e.commit("task.model.set", { taskId: e.taskId, model: "selected" });
    const first = await e.run((turn, turnId) => {
      turn.say({ type: "turn_settings", turnId, model: "selected" });
      turn.end("finished");
    });
    expect(first.payload).toMatchObject({ ranModel: "selected" });
    expect(first.payload).not.toHaveProperty("ranEffort");
    const next = await e.run((turn) => turn.end("stopped"));
    expect(next.payload).not.toHaveProperty("ranModel");
    expect(next.payload).not.toHaveProperty("ranEffort");
    const sessions = e
      .record()
      .eventsAfter(0)
      .filter(({ kind }) => kind === "agent.session");
    expect(sessions.map(({ payload }) => payload.model)).toEqual(["auto"]);
  });

  it("#6491: a folder path an agent reports is never kept as the run's model, and a plain id is", async () => {
    const e = engine(program());
    const reported = ["folder/name", "/folder/name", "folder/inner/name", "plain-1.5"];
    for (const model of reported) {
      await e.run((turn, turnId) => {
        turn.say({ type: "turn_settings", turnId, model });
        turn.end("finished");
      });
    }
    const ends = e
      .record()
      .eventsAfter(0)
      .filter(({ kind }) => kind === "turn.ended");
    const kept = [undefined, undefined, undefined, "plain-1.5"];
    expect(ends.map(({ payload }) => payload.ranModel)).toEqual(kept);
    e.restart();
    expect(
      e
        .record()
        .snapshot(e.taskId)
        .turns.map(({ ranModel }) => ranModel),
    ).toEqual(kept);
  });

  /** A stand-in of OpenCode, what gives a subscription its list, and the models its runs kept. */
  const makers = () => {
    const standIn = program();
    const e = engine({ ...standIn, adapter: { ...standIn.adapter, kind: "opencode" } });
    const lists = (subscriptionId: string, ...ids: string[]) =>
      e.commit("subscription.models", {
        subscriptionId,
        models: ids.map((id) => ({ id, name: id, isDefault: false, efforts: [], fast: false })),
      });
    const kept = () => {
      const { turns } = e.record().snapshot(e.taskId);
      return turns.map(({ ranModel }) => ranModel);
    };
    return { e, lists, kept };
  };

  it("#6788: a reported model with a slash is kept only as its subscription's own list has it, also after a restart", async () => {
    const { e, lists, kept } = makers();
    const odd = ["https://maker.invalid/m", "../maker/m", "maker.invalid/m", "/maker/m", "~/m"];
    const more = ["maker/", "maker//m", "maker/../m", "maker/a b", "maker:80/m", "maker\\m/x"];
    lists("opencode", "maker/fern-1", "maker/deep/moss:free", "m/us.fern-v1:0", ...odd, ...more);
    lists("codex", "maker/other");
    e.commit("task.model.set", { taskId: e.taskId, model: "maker/fern-1" });
    const said: [string | undefined, string | undefined][] = [
      ["maker/fern-1", "maker/fern-1"],
      ["maker/deep/moss:free", "maker/deep/moss:free"],
      ["m/us.fern-v1:0", "m/us.fern-v1:0"],
      ["plain-1.5", "plain-1.5"],
      [undefined, undefined],
      // Not in the list as it was said, or only in another subscription's.
      ...["maker/fern", "Maker/fern-1", "maker/fern-1/", "folder/inner/name", "maker/other"].map(
        (model): [string, undefined] => [model, undefined],
      ),
      // An address, a place on a disk or free text, even where the list has it.
      ...[...odd, ...more].map((model): [string, undefined] => [model, undefined]),
    ];
    const ends = [];
    for (const [model] of said)
      ends.push(
        await e.run((turn, turnId) => {
          if (model !== undefined) turn.say({ type: "turn_settings", turnId, model });
          turn.end("finished");
        }),
      );
    const expected = said.map(([, model]) => model);
    expect(ends.map(({ payload }) => payload.ranModel)).toEqual(expected);
    expect(kept()).toEqual(expected);
    // What the list says later changes no run before it.
    lists("opencode", "folder/inner/name");
    e.restart();
    expect(kept()).toEqual(expected);
  });

  it("#6788: a model with a slash is looked for in the list of the subscription and the computer the run was on", () => {
    const { e, lists, kept } = makers();
    lists("opencode", "maker/here");
    e.write(`INSERT INTO subscriptions (id, agent, name, home, created_at)
      VALUES ('second', 'opencode', 'Second', '/second', 1)`);
    e.record().modelsThere = (machineId, agent) =>
      machineId === "laptop" && agent === "opencode"
        ? [
            {
              ...{ id: "maker/there", name: "There", isDefault: true, efforts: [] },
              ...{ defaultEffort: null, fast: false },
            },
          ]
        : undefined;
    let n = 0;
    const ran = (subscription: string | null, worksOn: string | null, ranModel: string) => {
      const id = `t-${(n += 1)}`;
      const text = (value: string | null) => (value === null ? "NULL" : `'${value}'`);
      e.write(`INSERT INTO messages (id, task_id, role, text, status, turn_id, created_at, ordinal, handed_at)
          VALUES ('m-${n}', '${e.taskId}', 'person', 'Go', 'sent', '${id}', ${n}, ${n}, ${n});
        INSERT INTO turns (id, task_id, message_id, status, created_at, started_at, subscription_id, works_on)
          VALUES ('${id}', '${e.taskId}', 'm-${n}', 'running', ${n}, ${n}, ${text(subscription)}, ${text(worksOn)});`);
      e.commit("turn.end", { turnId: id, status: "finished", ranModel });
      return kept().at(-1);
    };
    expect(ran("opencode", null, "maker/here")).toBe("maker/here");
    expect(ran("opencode", null, "maker/there")).toBeUndefined();
    expect(ran("opencode", "laptop", "maker/there")).toBe("maker/there");
    expect(ran("opencode", "laptop", "maker/here")).toBeUndefined();
    // A computer that said no list, and a run whose subscription isn't known.
    expect(ran("opencode", "other", "maker/there")).toBeUndefined();
    expect(ran(null, null, "maker/here")).toBeUndefined();
    // Another sign-in of the same agent goes by its own list alone, once it has one.
    expect(ran("second", null, "maker/here")).toBeUndefined();
    lists("second", "maker/second");
    expect(ran("second", null, "maker/here")).toBeUndefined();
    expect(ran("second", null, "maker/second")).toBe("maker/second");
    expect(ran("opencode", null, "maker/second")).toBeUndefined();
  });

  it("#6491: a replacement process on the same conversation loses the retired settings", async () => {
    const e = engine(program(["c-1"], "old", "high"));
    const end = await e.run((turn) => {
      turn.say({ type: "session", status: "starting", retired: true, agentSessionId: "c-1" });
      turn.say({ type: "session", status: "ready", retired: true, agentSessionId: "c-1" });
      turn.end("finished");
    });
    expect(end.payload).not.toHaveProperty("ranModel");
    expect(end.payload).not.toHaveProperty("ranEffort");
  });

  it("#6491: keeps the program's model and effort on each run through a restart, even without usage", async () => {
    const e = engine(program(["c-1"], "gpt-5.4-2026-03-05", "high"));
    const report = { ranModel: "gpt-5.4-2026-03-05", ranEffort: "high" };
    const first = await e.run((turn) => {
      turn.used(own(7, 0, 1));
      turn.fail({ kind: "other" });
    });
    expect(first.payload).toMatchObject(report);
    const next = await e.run((turn) => turn.end("finished"));
    expect(next.payload).toMatchObject(report);
    expect(next.payload).not.toHaveProperty("used");
    e.commit("task.model.set", { taskId: e.taskId, model: "next", effort: "low" });
    const changed = await e.run((turn) => turn.end("finished"));
    expect(changed.payload).not.toHaveProperty("ranModel");
    expect(changed.payload).not.toHaveProperty("ranEffort");
    e.restart();
    expect(e.record().snapshot(e.taskId).turns).toMatchObject([report, report, { model: "next" }]);
  });

  it("#6629: each Claude Code run keeps the model that answered it, live and reopened", async () => {
    const standIn = program(["c-1"]);
    const e = engine({ ...standIn, adapter: { ...standIn.adapter, kind: "claude" } });
    const settings = (turnId: string, model?: string): AgentEvent => ({
      type: "turn_settings",
      turnId,
      ...(model !== undefined && { model }),
    });
    const first = await e.run((turn, turnId) => {
      turn.say({ type: "session", status: "ready", agentSessionId: "c-1", model: "model-x" });
      turn.say(settings(turnId, "model-x"));
      turn.end("finished");
    });
    const second = await e.run((turn, turnId) => {
      turn.say(settings(turnId, "model-y"));
      turn.end("finished");
    });
    const failed = await e.run((turn, turnId) => {
      turn.say(settings(turnId, "model-y"));
      turn.fail({ kind: "other" });
    });
    const unanswered = await e.run((turn) => turn.fail({ kind: "other" }));
    const unknown = await e.run((turn, turnId) => {
      turn.say(settings(turnId, "model-x"));
      turn.say(settings(turnId));
      turn.end("finished");
    });
    const kept = ["model-x", "model-y", "model-y", undefined, undefined];
    const live = [first, second, failed, unanswered, unknown];
    expect(live.map(({ payload }) => payload.ranModel)).toEqual(kept);
    e.restart();
    const { turns } = e.record().snapshot(e.taskId);
    expect(turns.map(({ ranModel }) => ranModel)).toEqual(kept);
  });

  it("#6629: a model only a Claude Code session names, as an older engine sends it, is that run's alone", async () => {
    const standIn = program(["c-1"]);
    const e = engine({ ...standIn, adapter: { ...standIn.adapter, kind: "claude" } });
    const first = await e.run((turn) => {
      turn.say({ type: "session", status: "ready", agentSessionId: "c-1", model: "model-x" });
      turn.end("finished");
    });
    const second = await e.run((turn) => turn.end("finished"));
    expect(first.payload).toMatchObject({ ranModel: "model-x" });
    expect(second.payload).not.toHaveProperty("ranModel");
  });

  it("#6629: a rerouted run keeps its own model or none, and the next is back on the session's", async () => {
    const e = engine(program(["c-1"], "model-x", "high"));
    const rerouted = await e.run((turn, turnId) => {
      turn.say({ type: "turn_settings", turnId, model: "model-y" });
      turn.fail({ kind: "other" });
    });
    const unknown = await e.run((turn, turnId) => {
      turn.say({ type: "turn_settings", turnId });
      turn.end("finished");
    });
    const next = await e.run((turn) => turn.end("finished"));
    const reports = [rerouted, unknown, next].map(({ payload }) => [
      payload.ranModel,
      payload.ranEffort,
    ]);
    const kept = [
      ["model-y", undefined],
      [undefined, undefined],
      ["model-x", "high"],
    ];
    expect(reports).toEqual(kept);
    e.restart();
    const { turns } = e.record().snapshot(e.taskId);
    expect(turns.map(({ ranModel, ranEffort }) => [ranModel, ranEffort])).toEqual(kept);
  });

  function upgrade(e: ReturnType<typeof engine>) {
    e.write(`${BEFORE_RUN_REPORT}
      UPDATE events SET payload_json = json_remove(payload_json, '$.ranModel', '$.ranEffort')
        WHERE kind = 'turn.ended';
      UPDATE meta SET value = '${RUN_REPORT_MIGRATION - 1}' WHERE key IN ('schema_version', 'opened_for_schema');`);
    e.restart();
  }

  it("#6491: a fresh attempt or an invalid session cannot supply an old run report", async () => {
    for (const change of [
      "UPDATE events SET kind = 'turn.afresh' WHERE kind = 'turn.handed'",
      "UPDATE events SET payload_json = json_remove(payload_json, '$.agentSessionId') WHERE kind = 'agent.session'",
      "UPDATE events SET payload_json = json_set(payload_json, '$.handed', json('false')) WHERE kind = 'turn.ended'",
      "UPDATE events SET payload_json = json_set(payload_json, '$.turnId', 'other') WHERE kind = 'turn.began'",
      "UPDATE events SET payload_json = json_set(payload_json, '$.model', 'private.invalid/path') WHERE kind = 'agent.session'",
      `INSERT INTO events(event_id, command_id, task_id, kind, occurred_at, payload_json)
        SELECT 'duplicate', command_id, task_id, kind, occurred_at, payload_json
        FROM events WHERE kind = 'turn.ended'`,
      "UPDATE events SET payload_json = json_set(payload_json, '$.model', json('true')) WHERE kind = 'agent.session'",
      "UPDATE events SET payload_json = '{' WHERE kind = 'agent.session'",
    ]) {
      const e = engine(program(["c-1"], "old", "high"));
      await e.run((turn) => turn.end("finished"));
      e.write(change);
      upgrade(e);
      const [turn] = e.record().snapshot(e.taskId).turns;
      expect(turn, change).not.toHaveProperty("ranModel");
      expect(turn, change).not.toHaveProperty("ranEffort");
    }
  });

  it("#6491: a previous request does not mask the latest default attempt's own usage model", async () => {
    const e = engine(program(["c-1"], "default-model"));
    await e.run((turn) => {
      turn.used(own(1, 0, 1));
      turn.end("finished");
    });
    e.write(`DELETE FROM events WHERE kind = 'agent.session';
      UPDATE turn_attempts SET generation = 2;
      INSERT INTO turn_attempts(turn_id, generation, phase, model, updated_at)
        SELECT id, 1, 'ended', 'alias', 1 FROM turns;`);
    upgrade(e);
    expect(e.record().snapshot(e.taskId).turns[0]).toMatchObject({ ranModel: "default-model" });
    const end = e
      .record()
      .eventsAfter(0)
      .find(({ kind }) => kind === "turn.ended");
    expect(end?.payload).toMatchObject({ ranModel: "default-model" });
  });

  it("#6491: an upgrade keeps default models on replay and snapshot but cannot prove an old effort", async () => {
    const e = engine(program(["c-1"], "gpt-5.4", "high"));
    await e.run((turn) => turn.end("finished"));
    await e.run((turn) => {
      turn.used(own(7, 0, 1));
      turn.end("finished");
    });
    await e.run((turn) => turn.end("finished"));
    upgrade(e);
    expect(
      e
        .record()
        .snapshot(e.taskId)
        .turns.map(({ ranModel, ranEffort }) => [ranModel, ranEffort]),
    ).toEqual([
      ["gpt-5.4", undefined],
      ["gpt-5.4", undefined],
      [undefined, undefined],
    ]);
    const replay = e.record().follow({ taskId: e.taskId, after: 0 });
    expect(replay.mode).toBe("events");
    if (replay.mode === "events") {
      expect(
        replay.events
          .filter(({ kind }) => kind === "turn.ended")
          .map(({ payload }) => [payload.ranModel, payload.ranEffort]),
      ).toEqual([
        ["gpt-5.4", undefined],
        ["gpt-5.4", undefined],
        [undefined, undefined],
      ]);
    }
  });

  it("#6491: an old startup model cannot prove a turn override", async () => {
    const e = engine(program(["c-1"], "auto", "high"));
    e.commit("task.model.set", { taskId: e.taskId, model: "chosen", effort: "low" });
    await e.run((turn) => {
      turn.used(own(5, 0, 1));
      turn.end("finished");
    });
    upgrade(e);
    expect(e.record().snapshot(e.taskId).turns[0]).not.toHaveProperty("ranModel");
    expect(e.record().snapshot(e.taskId).turns[0]).not.toHaveProperty("ranEffort");
    expect(e.rows("SELECT model FROM run_use")).toEqual([{ model: "chosen" }]);
  });

  it("#4318: is not in what a connection is sent of the run's end, whatever its app reads", async () => {
    const e = engine(program());
    const end = await e.run((turn) => {
      turn.used(total({ cost: usd(1) }));
      turn.end("finished");
    });
    const { used, ...rest } = end.payload;
    expect(used).toBeDefined();
    for (const reads of [true, false]) {
      const view = {
        retries: reads,
        recovery: reads,
        quotes: reads,
        mail: reads,
        files: reads,
        progress: reads,
        mailFiles: reads,
        t3Code: reads,
        drafts: reads,
      };
      expect(viewEvent(end, view)).toEqual({ ...end, payload: rest });
    }
  });
});

describe("a conversation's total", () => {
  const since = (now: number[], before: number[], atLeast?: number[]) => {
    const of = ([read, reread, written]: number[]) => tokens(read!, reread!, written!);
    return usedSince({ tokens: of(now) }, { tokens: of(before) }, atLeast && of(atLeast))?.tokens;
  };

  it("#4318: began again when any part of it fell and it is what the run itself used", () => {
    expect(since([50, 100, 5], [40, 900, 3], [45, 100, 5])).toEqual(tokens(50, 100, 5));
  });

  it("#4318: one that fell but is far above the run's own use says nothing of the run", () => {
    // Kept at 1,100,000, gone on from an older save at 1,000,000, and 50,000 used since.
    expect(
      since([50_000, 990_000, 10_000], [60_000, 1_030_000, 10_000], [10_000, 39_000, 1000]),
    ).toBe(undefined);
  });

  it("#4318: a little less growth than the run's own use is no new beginning: the conversation is not counted again", () => {
    expect(since([1090, 90_000, 505], [1000, 80_000, 500], [95, 10_000, 5])).toEqual(
      tokens(90, 10_000, 5),
    );
  });

  it("#4318: a cost in another unit than before has nothing to count from", () => {
    expect(usedSince({ cost: { amount: 3, unit: "credits" } }, { cost: usd(1) })).toBeUndefined();
  });

  it("#4318: a cost that fell began again, and what adding fractions leaves over is nothing", () => {
    expect(usedSince({ cost: usd(0.2) }, { cost: usd(1) })).toEqual({ cost: usd(0.2) });
    expect(usedSince({ cost: usd(0.1 + 0.2) }, { cost: usd(0.3) })).toBeUndefined();
  });
});

describe("work.counts asked with `use`", () => {
  it("#4318: sums what the runs used by bot, task, routine, source and subscription, and says which gave nothing", async () => {
    const e = engine(program(["c-1", "c-2"]));
    e.write("UPDATE meta SET value = '0' WHERE key = 'usage_counted_from'");
    // Archived, a task is in no client's list: its row carries its title.
    const named = { botId: "bot-1", title: "Garden plan" };
    const other = String(e.commit("task.create", named).events[0]?.taskId);
    await e.run((turn) => {
      turn.used(total({ tokens: tokens(10, 100, 1), cost: usd(1) }));
      turn.end("finished");
    });
    await e.run((turn) => {
      turn.used({ of: "conversation", count: { tokens: tokens(30, 300, 3), cost: usd(3) } });
      turn.end("stopped");
    });
    await e.run((turn) => turn.end("finished"));
    await e.run((turn) => turn.end("finished"), other);
    e.commit("task.archive", { taskId: other });
    const row = { botId: "bot-1", checkInId: null, source: "person", subscriptionId: "scripted" };
    const answer = e.read({ since: 0, use: true });
    expect(answer).toEqual({
      since: 0,
      rows: expect.arrayContaining([
        {
          ...row,
          taskId: e.taskId,
          taskTitle: "Plan",
          runs: 2,
          counted: 2,
          partly: 1,
          unreported: 0,
          used: { tokens: tokens(30, 300, 3), cost: usd(3) },
        },
        {
          ...row,
          taskId: e.taskId,
          taskTitle: "Plan",
          runs: 1,
          counted: 0,
          partly: 0,
          unreported: 1,
          used: {},
        },
        {
          ...row,
          taskId: other,
          taskTitle: "Garden plan",
          runs: 1,
          counted: 0,
          partly: 0,
          unreported: 1,
          used: {},
        },
      ]),
    });
    expect(answer.rows).toHaveLength(3);
    // An app that doesn't ask is answered as before, field for field.
    expect(e.read({ since: 0 })).toEqual({
      since: 0,
      rows: [{ botId: "bot-1", checkInId: null, source: "person", runs: 4 }],
    });
  });

  it("#4318: a run its program was never given counts as a run, not as one that gave nothing", () => {
    const e = engine(program());
    e.write(`UPDATE meta SET value = '0' WHERE key = 'usage_counted_from';
      INSERT INTO turns (id, task_id, message_id, status, created_at, started_at)
        VALUES ('t-1', '${e.taskId}', 'm-1', 'running', 1, 1);
      INSERT INTO messages (id, task_id, role, text, status, turn_id, created_at, ordinal)
        VALUES ('m-1', '${e.taskId}', 'person', 'Go', 'sent', 't-1', 1, 1);`);
    e.commit("turn.end", { turnId: "t-1", status: "failed", failureKind: "not-signed-in" });
    expect(e.read({ since: 0, use: true }).rows).toMatchObject([
      { runs: 1, counted: 0, unreported: 0, used: {} },
    ]);
  });

  it("#4318: a record from before it says from when it counts, while a run from before is in the time asked about", async () => {
    const path = recordPath();
    const before = engine(program(), path);
    await before.run((turn) => turn.end("finished"));
    before.record().close();
    const db = new DatabaseSync(path);
    db.exec(`${BEFORE_USAGE} UPDATE meta SET value = '82' WHERE key = 'schema_version';`);
    db.close();
    const e = engine(program(["c-2"]), path);
    // The clock here is the test's: every run of it ended long before the record was brought up.
    const from = Number(
      e.rows("SELECT value FROM meta WHERE key = 'usage_counted_from'")[0]?.value,
    );
    expect(from).toBeGreaterThan(10_000);
    expect(e.read({ since: 0, use: true })).toMatchObject({
      countedFrom: from,
      rows: [{ runs: 1, counted: 0, unreported: 0 }],
    });
    expect(e.read({ since: 10_001, use: true })).toEqual({ since: 10_001, rows: [] });
  });
});

const HOUR = 60 * 60 * 1000;
/** Each bucket's length in hours. */
const lengths = (starts: number[]) =>
  starts.slice(1).map((end, index) => (end - starts[index]!) / HOUR);

describe("what runs used, by hour or by day", () => {
  it("#4655: is read by bucket, bot, subscription and model, with the runs that said nothing", async () => {
    const e = engine(program());
    await e.run((turn) => {
      turn.used(own(100, 900, 12));
      turn.end("finished");
    });
    await e.run((turn) => turn.end("finished"));
    const { value } = e.buckets() as { value: Record<string, unknown> };
    expect(value).toMatchObject({ range: "24h", zone: "UTC", countedFrom: expect.any(Number) });
    expect((value.starts as number[]).length).toBe(25);
    expect(value.rows).toEqual([
      {
        bucket: 23,
        botId: "bot-1",
        agent: "codex",
        subscriptionId: "scripted",
        model: null,
        runs: 2,
        counted: 1,
        partly: 0,
        unreported: 1,
        tokens: { read: 100, reread: 900, written: 12 },
      },
    ]);
  });

  it("#4654: says whether any run was kept before the first one, after it, and in a span without one", async () => {
    const e = engine(program());
    const ran = (payload: Record<string, unknown> = {}) =>
      (e.buckets(payload) as { value: { ran: boolean; rows: unknown[] } }).value;
    expect(ran()).toMatchObject({ ran: false, rows: [] });
    await e.run((turn) => turn.end("finished"));
    expect(ran()).toMatchObject({ ran: true, rows: [expect.anything()] });
    // A day read a month on has no run in it.
    expect(ran({ now: 30 * 24 * 3_600_000 })).toMatchObject({ ran: true, rows: [] });
  });

  it("#4654: a run from before the engine counted what runs use still says that something ran", async () => {
    const e = engine(program());
    await e.run((turn) => turn.end("finished"));
    // As after an update from an engine that kept no use: the run is there, its use isn't.
    e.write("DELETE FROM run_use");
    expect(e.buckets()).toMatchObject({ value: { ran: true, rows: [] } });
  });

  it("#4655: a deleted task's use stays, and a bot deleted for good leaves its numbers alone", async () => {
    const e = engine(program(["c-1", "c-2"]));
    const other = String(e.commit("task.create", { botId: "bot-1" }).events[0]?.taskId);
    for (const task of [e.taskId, other]) {
      await e.run((turn) => {
        turn.used(own(10, 0, 1));
        turn.end("finished");
      }, task);
    }
    e.commit("task.delete", { taskId: e.taskId });
    const rows = () => (e.buckets() as { value: { rows: Record<string, unknown>[] } }).value.rows;
    expect(rows()).toMatchObject([{ botId: "bot-1", runs: 2, tokens: { read: 20 } }]);
    e.write("UPDATE bots SET status = 'removed' WHERE id = 'bot-1'");
    expect(rows()).toMatchObject([{ botId: "bot-1", runs: 2 }]);
    e.commit("bot.settle", { botId: "bot-1", work: "purge", ok: true });
    expect(rows()).toMatchObject([{ botId: null, agent: "codex", runs: 2, tokens: { read: 20 } }]);
    expect(JSON.stringify(e.rows("SELECT * FROM run_use"))).not.toContain("bot-1");
  });

  it("#4655: a removed subscription's use stays under its last name", () => {
    const db = openDatabase(recordPath());
    onTestFinished(() => db.close());
    db.exec(`INSERT INTO subscriptions (id, agent, name, home, created_at)
        VALUES ('sub-1', 'codex', 'Work', '/x', 0);
      INSERT INTO run_use (turn_id, ended_at, bot_id, agent, subscription_id, reported, part)
        VALUES ('t-1', 5, 'bot-1', 'codex', 'sub-1', 0, 0), ('t-2', 5, 'bot-1', 'codex', 'codex', 0, 0);`);
    keepSubscriptionName(db, "sub-1");
    expect(db.prepare("SELECT turn_id, subscription_name FROM run_use ORDER BY 1").all()).toEqual([
      { turn_id: "t-1", subscription_name: "Work" },
      { turn_id: "t-2", subscription_name: null },
    ]);
  });

  /** The record taken back to before `run_use`, counting from the start, and opened again. */
  const upToDate = (e: ReturnType<typeof engine>) => {
    e.write(`${BEFORE_RUN_USE}
      UPDATE meta SET value = '${RUN_USE_MIGRATION - 1}'
        WHERE key IN ('schema_version', 'opened_for_schema');
      UPDATE meta SET value = '0' WHERE key = 'usage_counted_from';`);
    e.restart();
  };

  it("#4655: is filled from the runs since counting began when the record is brought up to date", async () => {
    const e = engine(program());
    await e.run((turn) => {
      turn.used(own(7, 0, 1));
      turn.end("finished");
    });
    await e.run((turn) => turn.end("finished"));
    upToDate(e);
    expect(
      e.rows("SELECT reported, tokens_read, bot_id FROM run_use ORDER BY reported DESC"),
    ).toEqual([
      { reported: 1, tokens_read: 7, bot_id: "bot-1" },
      { reported: 0, tokens_read: null, bot_id: "bot-1" },
    ]);
  });

  it("#4655: is filled with no imported run, none never handed over, none a restart cut, and of a message's attempts that said nothing only its newest", () => {
    const e = engine(program());
    const message = (id: string, handed: number | null, source: string | null = null) =>
      `('${id}', '${e.taskId}', 'person', 'Go', 'sent', 1, ${id.charCodeAt(2)}, ${handed}, ${source === null ? "NULL" : `'${source}'`})`;
    const run = (id: string, on: string, made: number, how: string, kind: string | null = null) =>
      `('${id}', '${e.taskId}', '${on}', '${how}', ${made}, ${made}, ${made + 1}, ${kind === null ? "NULL" : `'${kind}'`}, 'codex')`;
    e.write(`INSERT INTO messages (id, task_id, role, text, status, created_at, ordinal, handed_at,
        source) VALUES ${[
          message("m-a", 5),
          message("m-b", 5, "openclaw"),
          message("m-c", null),
          message("m-d", 5),
          message("m-e", 5),
        ].join(", ")};
      INSERT INTO turns (id, task_id, message_id, status, created_at, started_at, ended_at,
        failure_kind, subscription_id) VALUES ${[
          // A failed attempt that said nothing, and its retry, which ran.
          run("t-a1", "m-a", 1, "failed", "other"),
          run("t-a2", "m-a", 4, "finished"),
          run("t-b", "m-b", 1, "finished"),
          run("t-c", "m-c", 1, "finished"),
          run("t-d", "m-d", 1, "stopped", "engine-restarted"),
          // An attempt that said what it used counts, whatever came after it.
          run("t-e1", "m-e", 1, "failed", "other"),
          run("t-e2", "m-e", 4, "finished"),
        ].join(", ")};
      INSERT INTO turn_usage (turn_id, part, tokens_read, tokens_reread, tokens_written)
        VALUES ('t-b', 0, 1, 0, 0), ('t-e1', 1, 2, 0, 0), ('t-e2', 0, 3, 0, 0);`);
    upToDate(e);
    expect(e.rows("SELECT turn_id, reported FROM run_use ORDER BY turn_id")).toEqual([
      { turn_id: "t-a2", reported: 0 },
      { turn_id: "t-e1", reported: 1 },
      { turn_id: "t-e2", reported: 1 },
    ]);
  });

  it("#4655: a run a restart cut that said nothing is not missing use: the next run's report has it", async () => {
    const agent = program();
    const e = engine(agent);
    e.commit("message.send", { taskId: e.taskId, text: "Go" });
    await agent.next();
    e.restart();
    await e.run((turn) => {
      turn.used(total({ tokens: tokens(10, 0, 1) }));
      turn.end("finished");
    });
    expect(e.rows("SELECT failure_kind FROM turns ORDER BY rowid")).toEqual([
      { failure_kind: "engine-restarted" },
      { failure_kind: null },
    ]);
    const { value } = e.buckets() as { value: { rows: Record<string, unknown>[] } };
    expect(value.rows).toMatchObject([{ runs: 1, counted: 1, unreported: 0 }]);
  });

  it("#4655: a subscription removed with its bots moved keeps its name, on the runs before the update and on one that ends after it", () => {
    const e = engine(program());
    const work = String(
      e.commit("subscription.add", { agent: "codex", name: "Work" }).receipt.made[0],
    );
    e.write(`UPDATE bots SET subscription = '${work}' WHERE id = 'bot-1';
      INSERT INTO messages (id, task_id, role, text, status, created_at, ordinal, handed_at)
        VALUES ('m-1', '${e.taskId}', 'person', 'Go', 'sent', 1, 1, 2),
          ('m-2', '${e.taskId}', 'person', 'Go', 'sent', 3, 2, 4);
      INSERT INTO turns (id, task_id, message_id, status, created_at, started_at, subscription_id)
        VALUES ('t-1', '${e.taskId}', 'm-1', 'running', 1, 2, '${work}'),
          ('t-2', '${e.taskId}', 'm-2', 'running', 3, 4, '${work}');`);
    const end = (turnId: string) =>
      e.commit("turn.end", {
        turnId,
        status: "finished",
        usage: [{ ...own(5, 0, 1), conversation: null }],
      });
    end("t-1");
    e.commit("subscription.remove", { subscriptionId: work, moveBotsTo: "codex" });
    expect(e.rows("SELECT subscription FROM bots WHERE id = 'bot-1'")).not.toEqual([
      { subscription: work },
    ]);
    end("t-2");
    const names = () => e.rows("SELECT turn_id, subscription_name FROM run_use ORDER BY turn_id");
    const both = [
      { turn_id: "t-1", subscription_name: "Work" },
      { turn_id: "t-2", subscription_name: "Work" },
    ];
    expect(names()).toEqual(both);
    upToDate(e);
    expect(names()).toEqual(both);
  });

  it("#4655: is filled in one statement, each run's rows found by an index", () => {
    const { sql } = MIGRATIONS.find(({ version }) => version === RUN_USE_MIGRATION)!;
    const statements = sql.split(";").filter((each) => each.trim() !== "");
    expect(statements.map((each) => each.trim().split(/\s+/).slice(0, 2).join(" "))).toEqual([
      "CREATE TABLE",
      "CREATE INDEX",
      "INSERT INTO",
    ]);
    const db = new DatabaseSync(":memory:");
    onTestFinished(() => db.close());
    migrateTo(db, RUN_USE_MIGRATION - 1);
    const select = statements[2]!.slice(statements[2]!.indexOf("SELECT"));
    const plan = db
      .prepare(`EXPLAIN QUERY PLAN ${select}`)
      .all()
      .map((row) => String(row.detail));
    // One pass over the runs, sorted once to find each message's newest; every other table, and
    // the latest attempt, by its key. `runs` is that pass's own output, not a table.
    const tables = plan.filter((each) => /^SCAN [a-z_]+$/.test(each) && each !== "SCAN runs");
    expect(tables).toEqual(["SCAN turns"]);
    for (const table of [
      "tasks",
      "bots",
      "messages",
      "turn_usage",
      "turn_attempts",
      "subscriptions",
      "subscription_removals",
    ])
      expect(
        plan.some((each) => new RegExp(`^SEARCH ${table} USING .*(INDEX|PRIMARY KEY)`).test(each)),
        table,
      ).toBe(true);
  });

  it("#4655: a run on its agent's default model keeps the model its program said, and its own cost", async () => {
    const e = engine(program(["c-1"], "model-b"));
    await e.run((turn) => {
      turn.used(total({ tokens: tokens(100, 1000, 10), cost: usd(1) }));
      turn.end("finished");
    });
    await e.run((turn) => {
      turn.used(total({ tokens: tokens(130, 3000, 25), cost: usd(1.75) }, tokens(20, 1500, 10)));
      turn.end("finished");
    });
    // One conversation's running total: each run keeps its own share of the cost.
    expect(e.rows("SELECT model, cost, cost_unit FROM run_use ORDER BY rowid")).toEqual([
      { model: "model-b", cost: 1, cost_unit: "USD" },
      { model: "model-b", cost: 0.75, cost_unit: "USD" },
    ]);
    const { value } = e.buckets() as { value: { rows: Record<string, unknown>[] } };
    expect(value.rows).toEqual([
      expect.objectContaining({
        model: "model-b",
        tokens: { read: 130, reread: 3000, written: 25 },
        costed: { usd: 1.75, tokens: { read: 130, reread: 3000, written: 25 } },
      }),
    ]);
  });

  it("#4655: what a program gives no cost for, or a cost in no currency, is left to price", async () => {
    const e = engine(program());
    await e.run((turn) => {
      turn.used(own(10, 0, 1));
      turn.end("finished");
    });
    await e.run((turn) => {
      turn.used(total({ tokens: tokens(5, 0, 1), cost: { amount: 3, unit: "credits" } }));
      turn.end("finished");
    });
    const { value } = e.buckets() as { value: { rows: Record<string, unknown>[] } };
    expect(value.rows).toEqual([
      expect.objectContaining({ model: null, tokens: { read: 15, reread: 0, written: 2 } }),
    ]);
    expect(value.rows[0]).not.toHaveProperty("costed");
  });

  it("#6504: a run that gave a cost and no tokens isn't one that said it used none, and both keep their cost", async () => {
    const rowsOf = async (...counts: UsageCount[]) => {
      const e = engine(program());
      for (const count of counts)
        await e.run((turn) => {
          turn.used({ of: "turn", count });
          turn.end("finished");
        });
      return (e.buckets() as { value: { rows: Record<string, unknown>[] } }).value.rows;
    };
    const none = tokens(0, 0, 0);
    const counted = { runs: 1, counted: 1, partly: 0, unreported: 0, tokens: none };
    const costed = { usd: 0.37, tokens: none };
    const [alone] = await rowsOf({ cost: usd(0.37) });
    expect(alone).toMatchObject({ ...counted, costOnly: 1, costed });
    const [zero] = await rowsOf({ tokens: none, cost: usd(0.37) });
    expect(zero).toMatchObject({ ...counted, costed });
    expect(zero).not.toHaveProperty("costOnly");
    // A cost in no currency is in no dollar, and its run's tokens are as unknown.
    const [credits] = await rowsOf({ cost: { amount: 3, unit: "credits" } });
    expect(credits).toMatchObject({ ...counted, costOnly: 1 });
    expect(credits).not.toHaveProperty("costed");
  });

  it("#6504: among runs that gave tokens and one that gave nothing, those with a cost alone are counted apart, also in a record from before", async () => {
    const e = engine(program());
    const say = (count: UsageCount) =>
      e.run((turn) => {
        turn.used({ of: "turn", count });
        turn.end("finished");
      });
    await say({ tokens: tokens(29, 7, 5), cost: usd(0.37) });
    await say({ cost: usd(0.37) });
    await say({ tokens: tokens(0, 0, 0), cost: usd(0.01) });
    await e.run((turn) => turn.end("finished"));
    const rows = () => (e.buckets() as { value: { rows: Record<string, unknown>[] } }).value.rows;
    const mixed = {
      runs: 4,
      counted: 3,
      costOnly: 1,
      partly: 0,
      unreported: 1,
      tokens: tokens(29, 7, 5),
      costed: { usd: expect.any(Number), tokens: tokens(29, 7, 5) },
    };
    expect(rows()).toEqual([expect.objectContaining(mixed)]);
    expect((rows()[0]?.costed as { usd: number }).usd).toBeCloseTo(0.75, 9);
    // What each run gave was always kept as it was given, so nothing is written again to tell.
    upToDate(e);
    expect(rows()).toEqual([expect.objectContaining(mixed)]);
  });

  it("#4655: is filled with the cost a program gave before the update", async () => {
    const e = engine(program());
    await e.run((turn) => {
      turn.used(total({ tokens: tokens(40, 400, 4), cost: usd(2) }));
      turn.end("finished");
    });
    upToDate(e);
    expect(e.rows("SELECT cost, cost_unit FROM run_use")).toEqual([{ cost: 2, cost_unit: "USD" }]);
    const { value } = e.buckets() as { value: { rows: Record<string, unknown>[] } };
    expect(value.rows[0]?.costed).toEqual({
      usd: 2,
      tokens: { read: 40, reread: 400, written: 4 },
    });
  });

  it("#4655: days are the person's own, 23 or 25 hours long where the clocks change", () => {
    const zone = "America/New_York";
    // Noon on Tuesday 10 March 2026 there: the clocks went forward on Sunday the 8th.
    const spring = bucketStarts("7d", zone, Date.UTC(2026, 2, 10, 16));
    expect(spring.length).toBe(8);
    expect(spring[0]).toBe(Date.UTC(2026, 2, 4, 5));
    expect(lengths(spring)).toEqual([24, 24, 24, 24, 23, 24, 24]);
    // The clocks went back on Sunday 1 November 2026.
    expect(lengths(bucketStarts("7d", zone, Date.UTC(2026, 10, 3, 17)))).toEqual([
      24, 24, 24, 24, 25, 24, 24,
    ]);
    expect(bucketStarts("90d", zone, Date.UTC(2026, 10, 3, 17)).length).toBe(91);
  });

  it("#8323: a day starts at the first repeated midnight and moves past a missing one", () => {
    const zone = "America/Havana";
    const spring = bucketStarts("90d", zone, Date.UTC(2026, 2, 10, 16));
    expect(spring.slice(-4, -2)).toEqual([Date.UTC(2026, 2, 8, 5), Date.UTC(2026, 2, 9, 4)]);
    const fall = bucketStarts("90d", zone, Date.UTC(2026, 10, 3, 17));
    expect(fall.slice(-4, -2)).toEqual([Date.UTC(2026, 10, 1, 4), Date.UTC(2026, 10, 2, 5)]);
  });

  it("#4655: hours are real hours from the start of the person's hour", () => {
    // 10:47 in Kolkata, UTC+5:30: the hour began at 10:00 there, 04:30 UTC.
    const starts = bucketStarts("24h", "Asia/Kolkata", Date.UTC(2026, 5, 1, 5, 17));
    expect(starts.length).toBe(25);
    expect(starts.at(-2)).toBe(Date.UTC(2026, 5, 1, 4, 30));
    expect(new Set(lengths(starts))).toEqual(new Set([1]));
    // In the hour said twice as New York's clocks go back, each is its own.
    const back = bucketStarts("24h", "America/New_York", Date.UTC(2026, 10, 1, 7, 10));
    expect(back.at(-2)).toBe(Date.UTC(2026, 10, 1, 7));
    expect(back.at(-3)).toBe(Date.UTC(2026, 10, 1, 6));
  });

  const frameBytes = (value: UsageBuckets, id = "\u0000".repeat(256)) =>
    Buffer.byteLength(JSON.stringify({ t: "answer", id, ok: true, value }));

  it("#6504: 9,990 cost-only groups keep the newest whole days that fit in one answer", () => {
    const e = engine(program());
    const now = Date.UTC(2026, 9, 29, 12);
    const starts = bucketStarts("90d", "UTC", now);
    const name = "s".repeat(60);
    const subscription = "00000000-0000-4000-8000-000000000001";
    // 90 days, 37 bots and three 30-character models each day on a removed subscription.
    e.write(`UPDATE meta SET value = '${starts[0]}' WHERE key = 'usage_counted_from';
      WITH RECURSIVE groups(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM groups WHERE n<9989)
      INSERT INTO run_use (turn_id, ended_at, bot_id, agent, subscription_id, subscription_name,
        model, reported, part, cost, cost_unit)
      SELECT n, ${starts[0]} + (n / 111) * 86400000,
        printf('00000000-0000-4000-8000-%012d', n / 3 % 37 + 1), 'opencode', '${subscription}',
        '${name}', 'provider/${"a".repeat(20)}' || (n % 3), 1, 0, 0.37, 'USD' FROM groups`);
    const { value } = e.buckets({ range: "90d", now }) as { value: UsageBuckets };
    expect(value.starts).toEqual(starts);
    expect(value.cut).toBe(starts[2]);
    expect(value.rows).toHaveLength(88 * 111);
    expect(frameBytes(value, subscription)).toBe(4_171_506);
    expect(frameBytes(value)).toBe(4_173_006);
    expect(
      value.rows.every(
        (row, i) =>
          row.bucket === 89 - Math.floor(i / 111) &&
          row.runs === 1 &&
          row.counted === 1 &&
          row.costOnly === 1 &&
          row.costed?.usd === 0.37 &&
          row.subscriptionId === subscription &&
          row.subscriptionName === name,
      ),
    ).toBe(true);
  });

  it("#6504: an hour at the byte limit fits until one more byte or a cut is needed", () => {
    const e = engine(program());
    const read = () => (e.buckets({ zone: "Asia/Kolkata" }) as { value: UsageBuckets }).value;
    const { starts } = read();
    const name = "界".repeat(58) + '"\\';
    const insert = (count: number, extra: number) =>
      e.write(`WITH RECURSIVE groups(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM groups WHERE n<${count})
        INSERT INTO run_use (turn_id, ended_at, bot_id, agent, subscription_id, subscription_name,
          model, reported, part, cost, cost_unit)
        SELECT n, ${starts[23]}, printf('bot-%05d', n), 'opencode', 'sub', '${name}',
          CASE WHEN n <= ${extra} THEN 'provider/ab' ELSE 'provider/a' END, 1, 0, 0.37, 'USD'
        FROM groups`);
    insert(1, 0);
    const sample = read();
    const empty = frameBytes({ ...sample, rows: [] });
    // Count one comma per row, then give the first row's comma back.
    const each = frameBytes(sample) - empty + 1;
    const room = MAX_ANSWER_BYTES - empty + 1;
    const count = Math.floor(room / each);
    expect(count).toBeLessThan(USAGE_ROWS_MAX);
    e.write("DELETE FROM run_use");
    insert(count, room % each);
    const full = read();
    expect(full.rows).toHaveLength(count);
    expect(full.cut).toBeUndefined();
    expect(frameBytes(full)).toBe(MAX_ANSWER_BYTES);

    const expectOmitted = () => {
      const answer = read();
      expect(answer.rows.length).toBe(0);
      expect(answer.ran).toBe(true);
      expect(answer.cut).toBe(starts.at(-1));
    };
    e.write(`INSERT INTO run_use (turn_id, ended_at, agent, reported, part)
      VALUES ('older', ${starts[22]}, 'opencode', 0, 0)`);
    expectOmitted();
    e.write(`DELETE FROM run_use WHERE turn_id = 'older';
      UPDATE run_use SET model = model || 'a' WHERE turn_id = '1'`);
    expectOmitted();
  });

  it("#6504: 10,000 small groups fit and the next group in that hour leaves it all out", () => {
    const e = engine(program());
    const read = () => (e.buckets() as { value: UsageBuckets }).value;
    const { starts } = read();
    e.write(`WITH RECURSIVE groups(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM groups WHERE n<10000)
      INSERT INTO run_use (turn_id, ended_at, bot_id, agent, reported, part)
      SELECT n, ${starts[23]}, 'bot-' || n, 'codex', 0, 0 FROM groups`);
    const full = read();
    expect(full.rows).toHaveLength(10_000);
    expect(full.cut).toBeUndefined();
    e.write(`INSERT INTO run_use (turn_id, ended_at, bot_id, agent, reported, part)
      VALUES ('extra', ${starts[23]}, 'extra', 'codex', 0, 0)`);
    const omitted = read();
    expect(omitted.rows.length).toBe(0);
    expect(omitted.ran).toBe(true);
    expect(omitted.cut).toBe(starts[24]);
  });

  it("#4655: reads only its span, by its index, and past its rows leaves out the bucket it can't send whole", () => {
    const e = engine(program());
    const { starts } = (e.buckets() as { value: { starts: number[] } }).value;
    // Three rows in the last hour, and in the one before more than an answer holds.
    const groups = Array.from(
      { length: USAGE_ROWS_MAX + 3 },
      (_, index) =>
        `('t-${index}', ${index < 3 ? starts[23] : starts[22]}, 'bot-${index}', 'codex', 'codex', 1, 0, 1, 0, 0)`,
    );
    e.write(`INSERT INTO run_use (turn_id, ended_at, bot_id, agent, subscription_id, reported,
        part, tokens_read, tokens_reread, tokens_written) VALUES ${groups.join(", ")};`);
    const { value } = e.buckets() as { value: { rows: { bucket: number }[]; cut?: number } };
    expect(value.rows.length).toBe(3);
    expect(new Set(value.rows.map((row) => row.bucket))).toEqual(new Set([23]));
    expect(value.cut).toBe(starts[23]);
    const plan = e
      .rows(
        `EXPLAIN QUERY PLAN ${BUCKETS.replaceAll(":starts", "'[1, 2]'").replace(":limit", "1")}`,
      )
      .map((row) => String(row.detail));
    expect(plan.join("\n")).toMatch(
      /SEARCH run_use USING INDEX run_use_by_end \(ended_at>\? AND ended_at<\?\)/,
    );
  });

  it("#4655: is a read, and refuses a span or a time zone it doesn't know", () => {
    expect(readScope("usage.buckets")).toBe("read");
    const e = engine(program());
    expect(e.buckets({ range: "1y" })).toEqual({ refused: "Bad read." });
    expect(e.buckets({ zone: "Nowhere/Else" })).toEqual({ refused: "Bad read." });
  });
});
