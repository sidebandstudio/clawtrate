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

type Runs = Parameters<typeof createTurnRunner>[0];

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

describe("a bot moved to a subscription whose models aren't known, of an agent that needs one chosen", () => {
  /** The bot `botId` as the shell has it, and why a message to it is refused, if it is. */
  const after = (made: EngineRecord, botId: string) => {
    const bot = made.shell().bots.find((each) => each.id === botId)!;
    const taskId = madeId(commit(made, "task.create", { botId, title: "Plan" }));
    return { bot, why: refusal(commit(made, "message.send", { taskId, text: "Hello" })) };
  };
  const there = { known: true, runs: true, connected: true, reported: true, ready: ["opencode"] };

  it.each([
    ["bot.update", { agent: "opencode", subscription: "opencode" }],
    ["bot.relocate", { worksOn: "machine-1", subscription: "opencode", there }],
  ])("#5230: %s from another agent keeps none of that agent's model", (kind, move) => {
    const made = testRecord(undefined, { newId: randomUUID });
    const botId = "bot-1";
    expect(refusal(commit(made, "bot.update", { botId, model: "gpt-x" }))).toBeNull();
    expect(refusal(commit(made, kind, { botId, ...move }))).toBeNull();
    const { bot, why } = after(made, botId);
    expect(bot).toMatchObject({ agent: "opencode", subscription: "opencode", model: null });
    expect(why).toBe(CHOICE_NEEDED_LINE);
  });

  it("#5230: a move to another subscription of the same agent asks again, whatever was chosen before", () => {
    const { record: made, db, choose } = record();
    db.prepare(
      "INSERT INTO subscriptions (id, agent, name, home, created_at) VALUES ('B', 'opencode', 'B', ?, 1)",
    ).run(tempDir("opencode-B-"));
    choose("small", "opencode");
    expect(after(made, "oc").why).toBeNull();
    expect(refusal(commit(made, "bot.update", { botId: "oc", subscription: "B" }))).toBeNull();
    const { bot, why } = after(made, "oc");
    expect(bot).toMatchObject({ subscription: "B" });
    expect(why).toBe(CHOICE_NEEDED_LINE);
  });
});

describe("a turn of an agent that needs a chosen model, started as the bot changes", () => {
  /**
   * A record with that bot on subscription A, its model chosen there, and a runner over a scripted
   * agent. The bot is resolved from the record as the engine resolves it, then `whileResolving`
   * changes the record before the runner goes on: what it was handed is then out of date.
   */
  function engine(whileResolving: ((db: DatabaseSync) => void)[] = [], signIns?: Runs["signIns"]) {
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
    const permissionModes = ["ask", "full-access"] as const;
    const scripted = new ScriptedAgent({
      ...{ turns: [[SAY], [SAY]], sessionId: "s-1" },
      capabilities: { permissionModes, asksEveryTime: true },
    });
    let afterOpen: (() => void) | undefined;
    const adapter: AgentAdapter = {
      kind: "opencode",
      capabilities: () => scripted.capabilities(),
      openSession: (input) => (afterOpen?.(), scripted.openSession(input)),
    };
    const resolveBot: Runs["resolveBot"] = async (botId, _taskId, sent) => {
      const found = record.shell().bots.find((each) => each.id === botId);
      if (found === undefined) return undefined;
      const bot = { ...found, ...sent };
      const resolved: BotSetup = {
        folder: tempDir("bot-"),
        agent: bot.agent,
        subscription: bot.subscription,
        ...(bot.model === null ? {} : { model: bot.model }),
        fast: bot.fast,
        ...(bot.askFirst !== undefined && { askFirst: bot.askFirst }),
        permissions: bot.permissions === "ask" ? "ask" : "full-access",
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
      ...(signIns && { signIns }),
    });
    onTestFinished(() => runner.close());
    const worker = record.startWorker({ handlers: runner.handlers });
    const turn = async () => {
      expect(refusal(commit(record, "message.send", { taskId, text: "Hello" }))).toBeNull();
      await worker.drain();
      return record.snapshot(taskId).turns.at(-1)!;
    };
    const onOpen = (fn: () => void) => (afterOpen = fn);
    return { db, record, worker, scripted, turn, taskId, onOpen };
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

  it("#6726: moved to B while resolving, with a model chosen there or none: runs on A and the model it was sent for", async () => {
    for (const moved of [move("B"), move("B", "two/selected", "B")]) {
      const e = engine([moved]);
      expect(await e.turn()).toMatchObject({ status: "finished", subscriptionId: "A" });
      expect(e.scripted.opened.map((each) => each.model)).toEqual(["one/small"]);
    }
  });

  it("#6726: a task's own model taken away while resolving: runs on that one, never the bot's stale choice", async () => {
    const e = engine([(db) => db.prepare("UPDATE tasks SET model = NULL").run()]);
    e.db.prepare("UPDATE bots SET model_subscription = 'elsewhere' WHERE id = 'oc'").run();
    e.db.prepare("UPDATE tasks SET model = 'three/own' WHERE id = ?").run(e.taskId);
    expect(await e.turn()).toMatchObject({ status: "finished", subscriptionId: "A" });
    expect(e.scripted.opened.map((each) => each.model)).toEqual(["three/own"]);
  });

  it("moved once it has begun: keeps the subscription it began on", async () => {
    const e = engine();
    e.onOpen(() => move("B", "two/selected", "B")(e.db));
    expect(await e.turn()).toMatchObject({ status: "finished", subscriptionId: "A" });
    expect(e.scripted.opened.map((each) => each.model)).toEqual(["one/small"]);
  });

  it("changing every time it is resolved: tries a few times, then starts nothing", async () => {
    // What the bot may do is never as it was sent.
    const flip = (db: DatabaseSync) =>
      db.prepare("UPDATE bots SET permissions = iif(permissions = 'full', 'ask', 'full')").run();
    const e = engine(Array.from({ length: RESOLVE_TRIES }, () => flip));
    expect(await e.turn()).toMatchObject({
      status: "failed",
      failureMessage: SETTINGS_CHANGED_LINE,
    });
    expect(e.scripted.opened).toEqual([]);
  });

  it("changing once while resolving, then settled: resolves again and runs on the settled values", async () => {
    const e = engine([(db) => db.prepare("UPDATE bots SET permissions = 'ask'").run()]);
    expect(await e.turn()).toMatchObject({ status: "finished", subscriptionId: "A" });
    expect(e.scripted.opened.map((each) => each.permissionMode)).toEqual(["ask"]);
  });

  it("#6726: answered where to go while its own sign-in was looked at: runs once, on what the answer said", async () => {
    const looking = Promise.withResolvers<void>();
    const looked = Promise.withResolvers<void>();
    let known = false;
    const e = engine([], {
      isSignedIn: (id) => id === "B" || known || "unchecked",
      async lookAt() {
        looking.resolve();
        await looked.promise;
        known = true;
      },
    });
    commit(e.record, "message.send", { taskId: e.taskId, text: "Hello" });
    move("B", "two/selected", "B")(e.db);
    await looking.promise;
    const [turn] = e.record.snapshot(e.taskId).turns;
    commit(e.record, "turn.hold", { turnId: turn!.id });
    const answer = { messageId: turn!.messageId, subscriptionId: "B", worksOn: null };
    expect(refusal(commit(e.record, "queued.send-with", answer))).toBeNull();
    looked.resolve();
    await e.worker.drain();
    expect(e.record.snapshot(e.taskId).turns).toMatchObject([
      { id: turn!.id, status: "finished", subscriptionId: "B" },
    ]);
    expect(e.scripted.opened.map((each) => each.model)).toEqual(["two/selected"]);
    expect(e.scripted.started).toHaveLength(1);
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
