import { readFileSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fromHome, ScriptedAgent } from "@clawtrate/agents";
import { expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  botEffectHandlers,
  botReaders,
  checkBots,
  createBot,
  createBotResolver,
  createTurnRunner,
  Live,
} from "../src/index.ts";
import { createTask, recordPath, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

const botId = "bot-1";

/** A bot with its real folder and resolver. The test decides when the worker can write. */
function engine(agent = new ScriptedAgent({ turns: [[], []] })) {
  const botsRoot = tempDir("bots-");
  createBot(botsRoot, { id: botId, name: "Bot", job: "", agent: "codex", at: 0 });
  const folder = join(botsRoot, botId);
  const away = join(botsRoot, ".away");
  // On Windows the temporary folder is inside the person's own, so it shows in short.
  const shown = fromHome(folder, homedir());
  const reason = `Bot's folder is missing. Put it back at ${shown}, or remove Bot.`;
  const record = testRecord(recordPath(), { botsRoot });
  const taskId = taskIdOf(createTask(record));
  let at = 1000;
  const commit = (kind: string, payload: Record<string, unknown>) =>
    record.commit({ id: `cmd-${++at}`, kind, payload, at });
  const send = (text: string) => commit("message.send", { taskId, text });
  const turns = () => record.snapshot(taskId).turns;
  const read = botReaders({ record, botsRoot })["bot.file"]!;
  const check = () => read({ botId, name: "AGENTS.md" }, new AbortController().signal);
  const missing = async () => {
    renameSync(folder, away);
    expect(await check()).toEqual({ refused: reason });
    renameSync(away, folder);
  };
  const clock = manualClock();
  clock.advance(10_000);
  const grant = vi.fn(() => undefined);
  const link = vi.fn(async () => []);
  const resolveBot = createBotResolver({ record, botsRoot, rules: "" });
  const runner = createTurnRunner({
    record,
    agents: new Map([["codex", agent]]),
    resolveBot,
    live: new Live(),
    clock,
    skills: { link },
    tools: { grant, answer: () => false },
  });
  onTestFinished(() => runner.close());
  const handlers = { ...runner.handlers, ...botEffectHandlers(record, botsRoot, runner.closeBot) };
  const work = () => record.startWorker({ handlers, now: clock.now });
  return {
    botsRoot,
    away,
    folder,
    reason,
    record,
    taskId,
    commit,
    send,
    turns,
    check,
    missing,
    agent,
    grant,
    link,
    resolveBot,
    handlers,
    work,
  };
}

it("F-762: a missing folder refuses new work while a write keeps the bot ready", async () => {
  const e = engine();
  e.commit("bot.update", { botId, model: "chosen" });
  await e.missing();
  expect(e.record.view((state) => state.bot(botId))).toMatchObject({
    status: "ready",
    failure: "missing",
    pending: 1,
    model: "chosen",
  });
  const refused = { receipt: { status: "refused", error: e.reason }, events: [] };
  expect.soft(e.send("Wait")).toMatchObject(refused);
  expect.soft(e.commit("task.create", { botId, text: "Wait" })).toMatchObject(refused);
  expect.soft(e.commit("task.create", { botId })).toMatchObject(refused);
  expect.soft(e.resolveBot.current(botId)).toBeUndefined();
  expect.soft(await e.resolveBot(botId)).toBeUndefined();
  expect(e.record.snapshot(e.taskId).messages).toEqual([]);
  const worker = e.work();
  await worker.drain();
  expect(e.agent.opened).toEqual([]);
  expect(e.grant).not.toHaveBeenCalled();
  expect(e.record.view((state) => state.bot(botId))).toMatchObject({
    status: "ready",
    failure: null,
    pending: 0,
    model: "chosen",
  });
  expect(JSON.parse(readFileSync(join(e.folder, "bot.json"), "utf8")).model).toBe("chosen");
  e.send("After the write");
  await worker.drain();
  expect(e.agent.started.map((turn) => turn.text)).toEqual(["After the write"]);
});

it("F-762: a turn queued before the loss fails once without opening the returned folder", async () => {
  const e = engine();
  e.send("Already queued");
  e.commit("bot.update", { botId, model: "chosen" });
  await e.missing();
  const messageId = e.turns()[0]!.messageId;
  expect.soft(e.commit("queued.send-now", { messageId }).receipt.error).toBe(e.reason);
  await e.work().drain();
  expect(e.turns()).toMatchObject([{ status: "failed", failureMessage: e.reason, handed: false }]);
  expect(e.agent.opened).toEqual([]);
  expect(e.agent.started).toEqual([]);
  expect(e.grant).not.toHaveBeenCalled();
  expect(e.link).not.toHaveBeenCalled();
});

it("F-762: startup remembers a missing folder even with a write waiting", async () => {
  const e = engine();
  e.commit("bot.update", { botId, model: "chosen" });
  renameSync(e.folder, e.away);
  checkBots({ record: e.record, botsRoot: e.botsRoot });
  renameSync(e.away, e.folder);
  expect(e.send("Wait").receipt.error).toBe(e.reason);
  const worker = e.work();
  await worker.drain();
  e.send("Now");
  await worker.drain();
  expect(e.agent.started.map((turn) => turn.text)).toEqual(["Now"]);
});

it("F-762: a write finished before the loss cannot clear it when its report arrives", async () => {
  const e = engine();
  e.commit("bot.update", { botId, model: "chosen" });
  const change = e.handlers["bot.change"]!;
  e.handlers["bot.change"] = async (effect) => {
    const report = await change(effect);
    await e.missing();
    return report;
  };
  const worker = e.work();
  await worker.drain();
  expect(e.send("Wait").receipt.error).toBe(e.reason);
  expect(await e.check()).toHaveProperty("value");
  e.send("After checking");
  await worker.drain();
  expect(e.agent.started.map((turn) => turn.text)).toEqual(["After checking"]);
});

it("F-762: a failed removal cannot clear a missing folder", async () => {
  const e = engine();
  expect(e.commit("bot.remove", { botId }).receipt.status).toBe("accepted");
  renameSync(e.folder, e.away);
  expect(await e.check()).toEqual({ refused: e.reason });
  await e.work().drain();
  renameSync(e.away, e.folder);
  expect(e.send("Wait").receipt.error).toBe(e.reason);
  expect(e.agent.opened).toEqual([]);
});

it("F-762: a retry that comes due while the folder is missing is cancelled", async () => {
  const e = engine();
  e.send("Limited");
  const turnId = e.turns()[0]!.id;
  e.commit("turn.begin", { turnId, subscriptionId: "codex" });
  e.commit("turn.end", {
    turnId,
    status: "failed",
    failureKind: "usage-limit",
    resetsAt: 50_000,
  });
  e.commit("bot.update", { botId, model: "chosen", subscription: "codex" });
  expect(e.commit("turn.retry.schedule", { turnId }).receipt.status).toBe("accepted");
  await e.missing();
  expect(e.commit("turn.retry", { turnId }).events).toMatchObject([
    { kind: "turn.retry.cancelled", payload: { why: "not-runnable" } },
  ]);
  expect(e.turns()).toHaveLength(1);
});

it("F-762: a session opening when the folder goes missing gets no message", async () => {
  const e = engine(new ScriptedAgent({ turns: [[]], sessionId: "unused" }));
  const open = e.agent.openSession.bind(e.agent);
  vi.spyOn(e.agent, "openSession").mockImplementationOnce(async (input) => {
    const opened = await open(input);
    await e.missing();
    return opened;
  });
  e.send("Waiting");
  await e.work().drain();
  expect(e.turns()).toMatchObject([{ status: "failed", failureMessage: e.reason, handed: false }]);
  expect(e.agent.started).toEqual([]);
  expect(e.record.snapshot(e.taskId).task?.agentSessionId).toBeNull();
  expect(e.link).toHaveBeenCalledTimes(1);
});

it("F-762: a reply from another bot is kept without a turn while the folder is missing", async () => {
  const e = engine();
  createBot(e.botsRoot, { name: "Other", job: "", agent: "codex" });
  await checkBots({ record: e.record, botsRoot: e.botsRoot });
  e.send("Ask Other");
  const turnId = e.turns()[0]!.id;
  e.commit("turn.begin", { turnId });
  const other = e.commit("task.start", {
    botId: "other",
    text: "Count",
    replyBack: true,
    startedBy: { botId, taskId: e.taskId, turnId, tool: "message_bot" },
  });
  const taskId = taskIdOf(other);
  const reply = e.record.snapshot(taskId).turns[0]!.id;
  e.commit("turn.end", { turnId, status: "finished" });
  e.commit("turn.begin", { turnId: reply });
  await e.missing();
  e.commit("turn.message", { turnId: reply, messageId: "result", text: "Seven", whole: true });
  e.commit("turn.end", { turnId: reply, status: "finished" });
  expect(e.record.snapshot(e.taskId).messages.at(-1)).toMatchObject({
    text: "Seven",
    fromBot: "other",
    fromTask: taskId,
  });
  expect(e.turns()).toHaveLength(1);
});

it("F-762: a message waiting to steer stays unhanded if the folder goes missing", async () => {
  const pause = Promise.withResolvers<void>();
  const e = engine(
    new ScriptedAgent({
      turns: [[{ type: "pause", ms: 1 }]],
      capabilities: { canSteer: true },
      clock: { sleep: () => pause.promise },
    }),
  );
  const steer = e.handlers["turn.steer"]!;
  e.handlers["turn.steer"] = async (effect) => {
    await e.missing();
    return steer(effect);
  };
  const worker = e.work();
  try {
    e.send("Running");
    await vi.waitFor(() => expect(e.agent.started).toHaveLength(1));
    e.send("Steer");
    await vi.waitFor(() => expect(e.turns()[1]).toMatchObject({ status: "failed", handed: false }));
  } finally {
    pause.resolve();
  }
  await worker.drain();
  expect(e.agent.steered).toEqual([]);
  expect(e.agent.started).toHaveLength(1);
  expect(e.turns()).toHaveLength(2);
  expect(e.turns()[1]?.failureMessage).toBe(e.reason);
});

it.each(["new", "kept", "stopped"])(
  "F-762: a folder lost during the skill wait gets no message on a %s session",
  async (which) => {
    const e = engine();
    const worker = e.work();
    const step = Promise.withResolvers<void>();
    const waiting = Promise.withResolvers<void>();
    const kept = which === "kept";
    if (kept) e.link.mockResolvedValueOnce([]);
    e.link.mockImplementationOnce(async () => {
      waiting.resolve();
      await step.promise;
      return [];
    });
    try {
      if (kept) {
        e.send("First");
        await worker.drain();
      }
      e.send("Waiting");
      await waiting.promise;
      await vi.waitFor(() => expect(e.turns().at(-1)?.status).toBe("running"));
      await e.missing();
      if (which === "stopped") {
        e.commit("turn.stop", { turnId: e.turns().at(-1)?.id });
        await vi.waitFor(() => expect(e.turns().at(-1)?.status).toBe("stopped"));
      }
    } finally {
      step.resolve();
    }
    await worker.drain();
    const end =
      which === "stopped" ? { status: "stopped" } : { status: "failed", failureMessage: e.reason };
    expect(e.turns().at(-1)).toMatchObject({ ...end, handed: false });
    expect(e.agent.opened).toHaveLength(kept ? 1 : 0);
    expect(e.grant).toHaveBeenCalledTimes(kept ? 1 : 0);
    expect(e.agent.started.map((turn) => turn.text)).toEqual(kept ? ["First"] : []);
    expect(await e.check()).toHaveProperty("value");
    e.send("Back");
    await worker.drain();
    expect(e.agent.started.map((turn) => turn.text)).toEqual(kept ? ["First", "Back"] : ["Back"]);
  },
);
