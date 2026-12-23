// An offered agent that needs a model the person chose: simulated here by taking OpenCode as
// offered, which no build does yet. A write that would start a turn is refused until the bot has a
// model chosen for the subscription it runs on, or the task has its own; a choice made on another
// subscription is no choice here.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent, type AgentAdapter, type ScriptStep } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createTurnRunner, Live, type EngineRecord, type Payload } from "../src/index.ts";
import { RESOLVE_TRIES, SETTINGS_CHANGED_LINE, type BotSetup } from "../src/turns/runner.ts";
import { CHOICE_NEEDED_LINE } from "../src/wire/frames.ts";
import type * as Frames from "../src/wire/frames.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

const SAY: ScriptStep = { type: "say", pieces: ["Hi."] };

vi.mock("../src/wire/frames.ts", async (actual) => {
  const real = await actual<typeof Frames>();
  return {
    ...real,
    isOffered: (value: unknown): boolean => value === "opencode" || real.isOffered(value),
  };
});

const commit = (record: EngineRecord, kind: string, payload: Payload) =>
  record.commit({ id: randomUUID(), kind, payload, at: 5000 });
const refusal = (result: ReturnType<typeof commit>) => result.receipt.error;
const madeId = (result: ReturnType<typeof commit>) => result.receipt.made[0] as string;

function record() {
  const path = recordPath();
  const made = testRecord(path, { newId: randomUUID });
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  db.prepare(
    `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
     VALUES ('oc', 'Otto', 'null', 'opencode', 'full', 1, 'ready', 'opencode')`,
  ).run();
  const taskId = madeId(commit(made, "task.create", { botId: "oc", title: "Plan" }));
  const choose = (model: string | null, under: string | null) =>
    db
      .prepare("UPDATE bots SET model = ?, model_subscription = ? WHERE id = 'oc'")
      .run(model, under);
  const send = () => commit(made, "message.send", { taskId, text: "Hello" });
  const create = () => commit(made, "task.create", { botId: "oc", title: "", text: "Hello" });
  return { record: made, db, taskId, choose, send, create };
}

describe("an agent that needs a chosen model", () => {
  it("is sent nothing with none chosen, or one chosen on another subscription", () => {
    const { choose, send, create } = record();
    expect(refusal(send())).toBe(CHOICE_NEEDED_LINE);
    expect(refusal(create())).toBe(CHOICE_NEEDED_LINE);
    choose("small", "elsewhere");
    expect(refusal(send())).toBe(CHOICE_NEEDED_LINE);
    expect(refusal(create())).toBe(CHOICE_NEEDED_LINE);
  });

  it("runs once a model is chosen for its subscription, or the task has its own", () => {
    const { db, taskId, choose, send, create } = record();
    db.prepare("UPDATE tasks SET model = 'large' WHERE id = ?").run(taskId);
    expect(refusal(send())).toBeNull();
    choose("small", "opencode");
    expect(refusal(create())).toBeNull();
  });
});

describe("a turn of an agent that needs a chosen model, started as the bot changes", () => {
  /**
   * A record with that bot on subscription A, its model chosen there, and a runner over a scripted
   * agent. The bot is resolved from the record as the engine resolves it, then `whileResolving`
   * changes the record before the runner goes on: what it was handed is then out of date.
   */
  function engine(whileResolving: ((db: DatabaseSync) => void)[] = []) {
    const path = recordPath();
    const record = testRecord(path, { newId: randomUUID });
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    for (const id of ["A", "B"]) {
      db.prepare(
        "INSERT INTO subscriptions (id, agent, name, home, created_at) VALUES (?, 'opencode', ?, ?, 1)",
      ).run(id, id, tempDir(`opencode-${id}-`));
    }
    db.prepare(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription,
         model, model_subscription)
       VALUES ('oc', 'Otto', 'null', 'opencode', 'full', 1, 'ready', 'A', 'one/small', 'A')`,
    ).run();
    const taskId = madeId(commit(record, "task.create", { botId: "oc", title: "Plan" }));
    const scripted = new ScriptedAgent({ turns: [[SAY], [SAY]], sessionId: "s-1" });
    let afterOpen: (() => void) | undefined;
    const adapter: AgentAdapter = {
      kind: "opencode",
      capabilities: () => scripted.capabilities(),
      openSession: (input) => (afterOpen?.(), scripted.openSession(input)),
    };
    const resolveBot = async (botId: string): Promise<BotSetup | undefined> => {
      const bot = record.shell().bots.find((each) => each.id === botId);
      if (bot === undefined) return undefined;
      const resolved: BotSetup = {
        folder: tempDir("bot-"),
        agent: bot.agent,
        subscription: bot.subscription,
        ...(bot.model === null ? {} : { model: bot.model }),
        fast: bot.fast,
        ...(bot.askFirst !== undefined && { askFirst: bot.askFirst }),
        instructions: "",
      };
      whileResolving.shift()?.(db);
      return resolved;
    };
    const runner = createTurnRunner({
      record,
      agents: new Map([["opencode", adapter]]),
      resolveBot,
      live: new Live(),
      clock: manualClock(),
      env: {},
    });
    onTestFinished(() => runner.close());
    const worker = record.startWorker({ handlers: runner.handlers });
    const turn = async () => {
      expect(refusal(commit(record, "message.send", { taskId, text: "Hello" }))).toBeNull();
      await worker.drain();
      return record.snapshot(taskId).turns.at(-1)!;
    };
    return { db, scripted, turn, taskId, onOpen: (fn: () => void) => (afterOpen = fn) };
  }
  const move = (to: string, model?: string, chosenOn?: string) => (db: DatabaseSync) =>
    db
      .prepare(
        "UPDATE bots SET subscription = ?, model = COALESCE(?, model), model_subscription = COALESCE(?, model_subscription) WHERE id = 'oc'",
      )
      .run(to, model ?? null, chosenOn ?? null);

  it("runs on what was chosen for its subscription when nothing changes", async () => {
    const e = engine();
    expect(await e.turn()).toMatchObject({ status: "finished", subscriptionId: "A" });
    expect(e.scripted.opened.map((each) => each.model)).toEqual(["one/small"]);
  });

  it("moved to B while resolving, with nothing chosen there: nothing starts", async () => {
    const e = engine([move("B")]);
    expect(await e.turn()).toMatchObject({ status: "failed", failureKind: "choice-needed" });
    expect(e.scripted.opened).toEqual([]);
  });

  it("moved to B with a model chosen there while resolving: runs on B and that model, never A's", async () => {
    const e = engine([move("B", "two/selected", "B")]);
    expect(await e.turn()).toMatchObject({ status: "finished", subscriptionId: "B" });
    expect(e.scripted.opened.map((each) => each.model)).toEqual(["two/selected"]);
  });

  it("a task's own model taken away while resolving: nothing starts on the bot's stale choice", async () => {
    const e = engine([(db) => db.prepare("UPDATE tasks SET model = NULL").run()]);
    e.db.prepare("UPDATE bots SET model_subscription = 'elsewhere' WHERE id = 'oc'").run();
    e.db.prepare("UPDATE tasks SET model = 'three/own' WHERE id = ?").run(e.taskId);
    expect(await e.turn()).toMatchObject({ status: "failed", failureKind: "choice-needed" });
    expect(e.scripted.opened).toEqual([]);
  });

  it("moved once it has begun: keeps the subscription it began on", async () => {
    const e = engine();
    e.onOpen(() => move("B", "two/selected", "B")(e.db));
    expect(await e.turn()).toMatchObject({ status: "finished", subscriptionId: "A" });
    expect(e.scripted.opened.map((each) => each.model)).toEqual(["one/small"]);
  });

  it("changing every time it is resolved: tries a few times, then starts nothing", async () => {
    const flip = (db: DatabaseSync) => db.prepare("UPDATE bots SET fast = 1 - fast").run();
    const e = engine(Array.from({ length: RESOLVE_TRIES }, () => flip));
    expect(await e.turn()).toMatchObject({
      status: "failed",
      failureMessage: SETTINGS_CHANGED_LINE,
    });
    expect(e.scripted.opened).toEqual([]);
  });

  it("changing once while resolving, then settled: resolves again and runs on the settled values", async () => {
    const e = engine([(db) => db.prepare("UPDATE bots SET fast = 1 WHERE id = 'oc'").run()]);
    expect(await e.turn()).toMatchObject({ status: "finished", subscriptionId: "A" });
    expect(e.scripted.opened).toHaveLength(1);
  });

  it("#4320: a tool the bot asks about, set while resolving, is one its session is opened with", async () => {
    const askFirst = ["mcp__clawtrate__message_bot"];
    const set = (db: DatabaseSync) =>
      db.prepare("UPDATE bots SET ask_first_json = ?").run(JSON.stringify(askFirst));
    const e = engine([set]);
    expect(await e.turn()).toMatchObject({ status: "finished" });
    expect(e.scripted.opened.map((each) => each.askFirst)).toEqual([askFirst]);
  });
});
