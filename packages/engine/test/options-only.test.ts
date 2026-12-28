// A question that takes only its choices: the engine refuses words for it, whatever app they come
// from, and the bot goes on once it has a choice, or none. Scripted programs.
import { randomUUID } from "node:crypto";
import {
  ScriptedAgent,
  type AgentAdapter,
  type RequestAnswer,
  type ScriptStep,
} from "@clawtrate/agents";
import { expect, it, onTestFinished, vi } from "vitest";
import { AcpAdapter } from "../../agents/src/acp/adapter.ts";
import { OPENCODE } from "../../agents/src/acp/opencode.ts";
import { ManualClock, ScriptedAcp, SESSION } from "../../agents/test/acp/scripted.ts";
import { createTurnRunner, Live } from "../src/index.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

const REFUSED = "This question takes only the answers it offers. Pick one of them.";
const LAKE = { id: " lake ", label: "Lake loop" };
const ask = (id: string, more: Partial<Extract<ScriptStep, { type: "ask" }>> = {}): ScriptStep => ({
  ...{ type: "ask", id, kind: "question", prompt: "Which trail?", options: [LAKE] },
  optionsOnly: true,
  ...more,
});
const say = (text: string): ScriptStep => ({ type: "say", pieces: [text] });

const scripted = (...turns: ScriptStep[][]) =>
  new ScriptedAgent({ turns, clock: { sleep: () => new Promise<void>(() => {}) } });

/** A chat on an engine whose bots run on `agent`, with its first message sent. */
function start(agent: AgentAdapter, model?: string) {
  const record = testRecord(recordPath(), { newId: randomUUID });
  const clock = manualClock();
  const runner = createTurnRunner({
    record,
    agents: new Map([["scripted", agent]]),
    resolveBot: async () => ({
      ...{ folder: "/bots/ada", agent: "scripted", subscription: "codex" },
      instructions: "Be brief.",
      ...(model !== undefined && { model }),
    }),
    live: new Live(),
    clock,
  });
  const worker = record.startWorker({
    handlers: runner.handlers,
    wakes: runner.wakes,
    now: clock.now,
    wait: () => new Promise<void>(() => {}),
  });
  onTestFinished(() => {
    void worker.stop();
    return runner.close();
  });
  const act = (kind: string, payload: Record<string, unknown>) =>
    record.commit({ id: randomUUID(), kind, payload, at: clock.now() });
  const taskId = String(
    act("task.create", { botId: "bot-1", title: "Trails" }).events[0]!.taskId,
  );
  act("message.send", { taskId, text: "Start" });
  const chat = () => record.snapshot(taskId);
  /** The question `id`, once its bot has asked it. */
  const asked = (id: string) =>
    vi.waitFor(() => {
      const request = chat().requests.find((each) => each.id === id);
      expect(request).toBeDefined();
      return request!;
    });
  const answer = async (id: string, given: RequestAnswer) => {
    const { turnId } = await asked(id);
    const { receipt } = act("request.answer", { turnId, requestId: id, answer: given });
    return receipt.error ?? receipt.status;
  };
  const words = () => chat().messages.map(({ text }) => text);
  const over = () =>
    vi.waitFor(() => expect(chat().turns.map(({ status }) => status)).not.toContain("running"));
  return { act, taskId, chat, asked, answer, words, over };
}

it("#5890: words for a question that takes only its choices are refused, and it stays open for a choice", async () => {
  const e = start(scripted([ask("trail"), say("Mapped.")], [say("Next.")]));
  expect(await e.asked("trail")).toMatchObject({ status: "open", optionsOnly: true });
  for (const text of ["Coast path", LAKE.label, LAKE.id])
    expect(await e.answer("trail", { text })).toBe(REFUSED);
  expect(await e.asked("trail")).toMatchObject({ status: "open", answer: null });
  expect(e.words()).toEqual(["Start"]);
  // The choice is taken by the id the bot gave it, spaces and all.
  expect(await e.answer("trail", { optionId: LAKE.id })).toBe("accepted");
  await e.over();
  expect(e.words()).toEqual(["Start", "Lake loop", "Mapped."]);
  expect(await e.asked("trail")).toMatchObject({ status: "answered", optionsOnly: true });
  // Another device's answer comes too late, and is told that, not to pick.
  expect(await e.answer("trail", { text: "Coast path" })).toBe("That question is no longer open.");
  // What is written next starts at once.
  e.act("message.send", { taskId: e.taskId, text: "And now?" });
  await vi.waitFor(() => expect(e.words()).toContain("Next."));
});

it("#5890: a question that takes words, or doesn't say, takes them as before, beside one that doesn't", async () => {
  const { optionsOnly: _, ...open } = ask("open") as Extract<ScriptStep, { type: "ask" }>;
  const e = start(scripted([ask("closed"), open, say("Mapped.")]));
  expect(await e.answer("closed", { text: "Coast path" })).toBe(REFUSED);
  expect(await e.answer("closed", { optionId: LAKE.id })).toBe("accepted");
  expect(await e.asked("open")).not.toHaveProperty("optionsOnly");
  expect(await e.answer("open", { text: "Coast path" })).toBe("accepted");
  await e.over();
  expect(e.words()).toEqual(["Start", "Lake loop", "Coast path", "Mapped."]);
});

it("#5890: a question whose run was stopped still takes only its choices", async () => {
  const e = start(scripted([ask("trail")], [say("Mapped.")]));
  const { turnId } = await e.asked("trail");
  e.act("turn.stop", { turnId });
  await e.over();
  expect(await e.answer("trail", { text: "Coast path" })).toBe(REFUSED);
  expect(await e.answer("trail", { optionId: LAKE.id })).toBe("accepted");
  await vi.waitFor(() => expect(e.words()).toContain("Mapped."));
});

it("#5890: a secret question that takes only its choices refuses words and keeps none of them", async () => {
  const e = start(scripted([ask("trail", { secret: true }), say("Mapped.")]));
  expect(await e.answer("trail", { text: "stand-in-moss-417" })).toBe(REFUSED);
  const open = await e.asked("trail");
  expect(open).toMatchObject({ status: "open", answer: null, secret: true, optionsOnly: true });
  expect(open).not.toHaveProperty("delivery");
  expect(JSON.stringify(e.chat())).not.toContain("stand-in-moss-417");
  expect(await e.answer("trail", { optionId: LAKE.id })).toBe("accepted");
  await vi.waitFor(async () =>
    expect(await e.asked("trail")).toMatchObject({ delivery: "given", answer: null }),
  );
});

it("#5890: closing OpenCode's question that takes only its choices ends its wait, and the next message starts", async () => {
  const acp = new ScriptedAcp();
  const clock = new ManualClock();
  const agent = new AcpAdapter({ agent: OPENCODE, version: "1", start: () => acp.process, clock });
  const e = start(agent, "local/small");
  const prompt = await acp.next("session/prompt");
  const oneOf = [{ const: "red", title: "Red" }];
  const answered = acp.ask(
    "elicitation/create",
    {
      ...{ mode: "form", sessionId: SESSION, message: "Questions" },
      requestedSchema: {
        type: "object",
        properties: { q0: { type: "string", title: "Which color?", oneOf } },
      },
    },
    7,
  );
  const { turnId } = await e.asked("acp:7");
  expect(await e.answer("acp:7", { text: "Green" })).toBe(REFUSED);
  e.act("message.send", { taskId: e.taskId, text: "And now?" });
  e.act("request.skip", { turnId, requestId: "acp:7" });
  expect((await answered).result).toEqual({ action: "decline" });
  prompt.answer({ stopReason: "end_turn" });
  const next = await acp.next("session/prompt");
  expect(JSON.stringify(next.params)).toContain("And now?");
  expect(await e.asked("acp:7")).toMatchObject({ status: "skipped", answer: null });
});

it("#5890: only a question can take its choices alone: an approval is as it was", async () => {
  const e = start(scripted([ask("run", { kind: "approval" }), say("Ran.")]));
  expect(await e.asked("run")).not.toHaveProperty("optionsOnly");
});
