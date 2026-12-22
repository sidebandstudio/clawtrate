// A card about a call of the engine's own tool (#4168): a call the engine would refuse anyway is
// refused before any card, and a card keeps the whole text its words cut. On the scripted agent,
// against a test record.
import { randomUUID } from "node:crypto";
import { ScriptedAgent, type RequestEvent, type ScriptStep } from "@clawtrate/agents";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { Asks } from "../../agents/src/claude/asks.ts";
import { TOOL_SERVER_NAME } from "../../agents/src/engine-tools.ts";
import {
  botEffectHandlers,
  createBotResolver,
  createToolEndpoint,
  createTurnRunner,
  Live,
  TOOLS_RULES,
  type EngineRecord,
  type StoredEvent,
} from "../src/index.ts";
import { MAX_BOT_CHECKINS } from "../src/tools/record.ts";
import { MAX_TASKS_PER_TURN } from "../src/tools/tool.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { manualClock, serve, type Frame } from "./socket.ts";

const NOT_YOUR_ROUTINE =
  "That routine isn't one of yours. list_routines lists yours, with their ids.";
const CAME_OVER =
  "That routine came over with you, and it stays off until the person turns it on, on the " +
  "Routines page. Nothing was changed.";

/** Monday 21 December 2026, 12:00 UTC. */
const NOON = Date.UTC(2026, 11, 21, 12, 0);
const DAILY_8 = { kind: "cron", expression: "0 8 * * *", timeZone: "Europe/Berlin" };
const HOLD: ScriptStep = { type: "pause", ms: 1 };
const MESSAGE = { bot: "Bo", message: "The tide tables changed." };

/** A card about a call of the engine's tool, as Claude Code's adapter makes one. */
const card = (
  id: string,
  extra: Partial<Extract<ScriptStep, { type: "ask" }>> = {},
): ScriptStep => ({
  type: "ask",
  id,
  kind: "approval",
  prompt: `Message Bo: ${MESSAGE.message}`,
  options: [
    { id: "allow_once", label: "Allow" },
    { id: "decline", label: "Decline" },
  ],
  ...extra,
});

const until = (record: EngineRecord, match: (event: StoredEvent) => boolean) =>
  new Promise<StoredEvent>((resolve) => {
    const stop = record.subscribe((event) => {
      if (!match(event)) return;
      stop();
      resolve(event);
    });
  });

/**
 * A record with the ready bots Ada and Bo, Ada's turn playing `script` on a scripted agent, her
 * session's card words, and a way to answer her cards.
 */
async function engine(script: ScriptStep[], asks: "ask" | "full" = "ask") {
  const record = testRecord(recordPath(), { newId: randomUUID });
  const root = tempDir("bots-");
  const clock = manualClock();
  clock.jump(NOON);
  const agent = new ScriptedAgent({
    turns: [[...script, HOLD]],
    clock: { sleep: () => new Promise<void>(() => {}) },
  });
  const endpoint = createToolEndpoint({ record, botsRoot: root, home: tempDir("home-"), clock });
  onTestFinished(() => endpoint.close());
  // Ada's grant: the first given. A task her calls start gets its own, which is not hers.
  let given: ReturnType<typeof endpoint.grant> | undefined;
  const tools = {
    ...endpoint,
    handle: endpoint.handle.bind(endpoint),
    grant(...args: Parameters<typeof endpoint.grant>) {
      const grant = endpoint.grant(...args);
      given ??= grant;
      return grant;
    },
  };
  const runner = createTurnRunner({
    record,
    agents: new Map([["codex", agent]]),
    resolveBot: createBotResolver({ record, botsRoot: root, rules: TOOLS_RULES }),
    live: new Live(),
    clock,
    tools,
  });
  onTestFinished(() => runner.close());
  const worker = record.startWorker({
    handlers: { ...botEffectHandlers(record, root), ...runner.handlers },
    now: clock.now,
  });
  const server = await serve(record, { tools, clock, readers: endpoint.readers() });
  const url = `http://127.0.0.1:${server.port}/mcp`;
  endpoint.listening(url);
  let n = 0;
  const commit = (kind: string, payload: Frame) =>
    record.commit({ id: `test-${++n}`, kind, payload, at: clock.now() });
  commit("bot.create", { name: "Ada", job: "", agent: "codex", permissions: asks });
  commit("bot.create", { name: "Bo", job: "", agent: "codex", permissions: "full" });
  await worker.drain();
  const taskId = String(commit("task.create", { botId: "ada" }).events[0]?.taskId);
  const began = until(record, (event) => event.kind === "turn.began" && event.taskId === taskId);
  commit("message.send", { taskId, text: "Tell Bo about the tide" });
  await began;
  const turnId = record.snapshot(taskId).turns.find((turn) => turn.status === "running")!.id;
  /** The task's card `id`, once its agent has put it up. */
  const opened = async (id: string) => {
    for (;;) {
      const request = record.view((state) => state.request(turnId, id));
      if (request !== undefined) return request;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  /** The person's answer to the card `id`, once it is up. */
  const answer = async (id: string, optionId: string) => {
    await opened(id);
    return commit("request.answer", { turnId, requestId: id, answer: { optionId } });
  };
  return {
    record,
    commit,
    answer,
    opened,
    turnId,
    taskId,
    card: given!.card!,
    /** Calls Ada's tool `name` over her session's endpoint, as her program would. */
    async call(name: string, args: Frame) {
      const mcp = new Client({ name: "test", version: "1" });
      const headers = { Authorization: `Bearer ${given!.toolServer.bearerToken}` };
      await mcp.connect(
        new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }),
      );
      try {
        return await mcp.callTool({ name, arguments: args });
      } finally {
        await mcp.close();
      }
    },
  };
}

describe("#4168: no card for a call the engine would refuse", () => {
  it("#4168: a routine that came over with its bot is refused before any card, and nothing changes", async () => {
    const e = await engine([]);
    const made = (botId: string) =>
      String(
        e.commit("checkin.create", {
          botId,
          name: "Morning tide",
          text: "Check the tide tables for the harbour.",
          schedule: DAILY_8,
        }).receipt.made[0],
      );
    const id = made("ada");
    // As an import leaves one: off until a person turns it on.
    e.commit("checkin.disable", { checkInId: id, pausedReason: "imported" });
    const before = e.record.view((state) => state.checkIn(id));
    const requests: RequestEvent[] = [];
    const asks = new Asks(
      (event) => event.type === "request" && requests.push(event),
      true,
      undefined,
      undefined,
      { name: TOOL_SERVER_NAME, card: e.card },
    );
    const options = { signal: new AbortController().signal, toolUseID: "t1", requestId: "r" };
    const name = `mcp__${TOOL_SERVER_NAME}__resume_routine`;
    expect(await asks.decide(e.turnId, name, { routine_id: id }, options)).toMatchObject({
      behavior: "deny",
      message: CAME_OVER,
    });
    expect(requests).toEqual([]);
    expect(e.record.view((state) => state.checkIn(id))).toEqual(before);
    // Another bot's routine, a routine that isn't there, and a bot that isn't there.
    const theirs = made("bo");
    for (const routine_id of [theirs, "nowhere"]) {
      expect(e.card("change_routine_message", { routine_id, message: "x" })).toEqual({
        refused: NOT_YOUR_ROUTINE,
      });
    }
    expect(e.card("message_bot", { bot: "Nobody", message: "Hi" })).toEqual({
      refused: "No bot is named Nobody.",
    });
    expect(e.card("message_bot", { bot: "Ada", message: "Hi" })).toEqual({
      refused: "You cannot message yourself.",
    });
    // One that may still go asks as before.
    expect(e.card("message_bot", { bot: "Bo", message: "Hi" })).toBe("Message Bo: Hi");
    // Resuming one already on is refused too, by the change's own check; a paused one asks.
    const on = made("ada");
    expect(e.card("resume_routine", { routine_id: on })).toEqual({
      refused: "That routine is already on.",
    });
    e.commit("checkin.disable", { checkInId: on });
    expect(e.card("resume_routine", { routine_id: on })).toBeTypeOf("string");
  });
});

describe("#4168: a tool's own limits, before any card", () => {
  it("#4168: each is refused before a card in the words its call would get, and asking writes nothing", async () => {
    const e = await engine([]);
    const written: StoredEvent[] = [];
    // A bot not ready yet: made, its folder not settled.
    e.commit("bot.create", { name: "Cy", job: "", agent: "codex", permissions: "full" });
    // Places for routines full, as the bot's own scheduling fills them.
    const schedule = (text: string) => ({
      botId: "ada",
      taskId: e.taskId,
      text,
      schedule: { kind: "every", ms: 60 * 60_000 },
      target: "one-task",
    });
    for (let n = 0; n < MAX_BOT_CHECKINS; n++) e.commit("checkin.schedule", schedule(`Run ${n}`));
    const make = { botId: "ada", taskId: e.taskId, name: "Dee", job: "Keeps the plan." };

    const stop = e.record.subscribe((event) => written.push(event));
    const notReady = e.card("message_bot", { bot: "Cy", message: "Hi" });
    const full = e.card("schedule_check_in", { text: "One more", every_minutes: 60 });
    // make_bot works only in its maker's main conversation, and this is another task.
    const elsewhere = e.card("make_bot", { name: make.name, job: make.job });
    stop();
    expect(written).toEqual([]);

    expect(notReady).toEqual({ refused: expect.stringMatching(/^Cy is not ready: it is /) });
    expect(full).toEqual({
      refused: e.commit("checkin.schedule", schedule("One more")).receipt.error,
    });
    expect(elsewhere).toEqual({ refused: e.commit("bot.make", make).receipt.error });
    expect(full).toEqual({ refused: expect.any(String) });
    expect(elsewhere).toEqual({ refused: expect.any(String) });
  });

  it("#4168: input a tool does not take is refused before a card, in the words its call would get", async () => {
    const e = await engine([]);
    const long = "x".repeat(20_001);
    const calls: [string, Frame][] = [
      ["message_bot", { bot: "Bo", message: "" }],
      ["message_bot", { bot: "Bo", message: long }],
      ["message_bot", { bot: "Bo" }],
      ["start_task", { handoff: "background", message: long }],
      ["schedule_check_in", { text: "", every_minutes: 60 }],
      ["resume_routine", { routine_id: 4 }],
      ["make_bot", { name: 4, job: "" }],
    ];
    for (const [name, input] of calls) {
      const ran = await e.call(name, input);
      const [said] = ran.content as { text: string }[];
      expect(ran.isError, name).toBe(true);
      expect(e.card(name, input), name).toEqual({ refused: said?.text });
      expect(said?.text).toContain(`Invalid arguments for tool ${name}: `);
    }
    // At its longest, a message still asks.
    expect(e.card("message_bot", { bot: "Bo", message: long.slice(1) })).toBeTypeOf("string");
  });

  it("#4168: a turn that has started its tasks is refused another before a card", async () => {
    const e = await engine([]);
    const task = { handoff: "background", message: "Water the beds." };
    // Not refused: the card is the adapter's own words.
    expect(e.card("start_task", task)).toBeUndefined();
    for (let n = 0; n < MAX_TASKS_PER_TURN; n++) {
      expect(await e.call("start_task", task)).not.toHaveProperty("isError");
    }
    expect(e.card("start_task", task)).toEqual({
      refused: `This turn has already started ${MAX_TASKS_PER_TURN} tasks, the most one turn may.`,
    });
    expect(e.card("message_bot", { bot: "Bo", message: "Hi" })).toEqual({
      refused: `This turn has already started ${MAX_TASKS_PER_TURN} tasks, the most one turn may.`,
    });
  });
});

describe("#4168: a card keeps the whole text its words cut", () => {
  it("#4168: the record keeps a card's whole text, says when the call's was longer, and the list names no action for it", async () => {
    const whole = `${"The tide tables changed again. ".repeat(20)}\nSee you at the harbour.`;
    const e = await engine([
      card("whole", { text: whole }),
      card("cut", { text: "x".repeat(20_000), textCut: true }),
      // Past the bound it is not kept at all.
      card("over", { text: "x".repeat(20_001) }),
    ]);
    await e.answer("whole", "decline");
    await e.answer("cut", "decline");
    await e.opened("over");
    const request = (id: string) => e.record.view((state) => state.request(e.turnId, id));
    expect(request("whole")).toMatchObject({ text: whole });
    expect(request("whole")).not.toHaveProperty("action");
    expect(request("cut")).toMatchObject({ text: "x".repeat(20_000), textCut: true });
    expect(request("over")).not.toHaveProperty("text");
    // A task waiting on it lists it with no action.
    const waiting = e.record.shell().tasks.find((task) => task.id === e.taskId);
    expect(waiting?.asking).toMatchObject({ requestId: "over" });
    expect(waiting?.asking).not.toHaveProperty("action");
  });
});
