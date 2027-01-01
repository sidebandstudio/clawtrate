// A bot that asks before changes, and its calls of the engine's own tools (#4168): the engine puts
// up the card as the call comes to it, a call it would refuse anyway gets none, a yes is for that
// one call, and a card keeps the whole text its words cut. On the scripted agent, against a test
// record.
import { randomUUID } from "node:crypto";
import { chmodSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type AgentAdapter,
  ClaudeAdapter,
  type ClaudeAdapterOptions,
  ScriptedAgent,
  type ScriptStep,
} from "@clawtrate/agents";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { OWN_HOME, tempDir } from "../../../test/temp-dir.ts";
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
import { onceWords, zoneCity } from "../src/checkins/schedule-words.ts";
import { usableTimeZone } from "../src/situation.ts";
import { MODEL_COST } from "../src/subscriptions/record.ts";
import { CHANGED, DECLINED, NOT_ANSWERED, STOPPED, TOO_LONG } from "../src/tools/asking.ts";
import { MAX_BOT_CHECKINS } from "../src/tools/record.ts";
import { MAX_TASKS_PER_TURN, type ToolPrograms } from "../src/tools/tool.ts";
import { MAX_TASKS_PER_MESSAGE } from "../src/turns/first-message.ts";
import { NAME_CHARS } from "../src/tools/server.ts";
import { ASK_FIRST_MIGRATION } from "../src/schema.ts";
import { recordAt, recordPath, testRecord } from "./helpers.ts";
import { MAX_TASK_FILE_BYTES } from "../src/wire/frames.ts";
import { manualClock, serve, type Frame } from "./socket.ts";

const NOT_YOUR_ROUTINE =
  "That routine isn't one of yours. list_routines lists yours, with their ids.";
const CAME_OVER =
  "That routine came over with you, and it stays off until the person turns it on, on the " +
  "Routines page. Nothing was changed.";
const NOT_OPEN = "That question is no longer open.";
const HANDED_OFF = "This turn handed off its work.";
const MOST_TASKS = `This turn has already started or sent to ${MAX_TASKS_PER_TURN} tasks, the most one turn may.`;

const ARCHIVED = "That task is archived, so nothing can be sent to it.";
const NOT_STARTED =
  "You didn't start that task, so you can't send to it. You can send only to a task you started " +
  "with start_task.";

/** Monday 21 December 2026, 12:00 UTC. */
const NOON = Date.UTC(2026, 11, 21, 12, 0);
const DAILY_8 = { kind: "cron", expression: "0 8 * * *", timeZone: "Europe/Berlin" };
const HOLD: ScriptStep = { type: "pause", ms: 1 };
const MESSAGE = { bot: "Bo", message: "The tide tables changed." };
const TASK = { handoff: "background", message: "Water the beds." };
const GARDEN = { ...TASK, title: "Garden plan" };

/** Codex as its last look on this computer found it: two models a bot can be moved to. */
const PROGRAMS = {
  list: () => [
    {
      agent: "codex",
      state: "ready",
      canAskFirst: true,
      models: ["gpt-a", "gpt-b"].map((id) => ({ id, name: id, isDefault: id === "gpt-a" })),
      modelsListed: true,
    },
  ],
} as unknown as ToolPrograms;

/** A card about a call of the engine's tool, as an adapter that asks itself makes one. */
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

type ClaudeQuery = Parameters<NonNullable<ClaudeAdapterOptions["run"]>>[0];

/**
 * Claude Code's adapter on a stand-in for its program that takes the turn's message and starts
 * nothing. `sends` is a call's input as Claude Code sends it: as the session's own hooks leave it,
 * for the item `id`.
 */
function claudeCode() {
  const claudePath = join(tempDir("approved-claude-"), "claude");
  writeFileSync(claudePath, "#!/bin/sh\nexit 1\n");
  chmodSync(claudePath, 0o755);
  const running = Promise.withResolvers<ClaudeQuery["options"]>();
  const adapter = new ClaudeAdapter({
    claudePath,
    startProgram: () => ({
      ended: Promise.resolve({ code: 0, stdout: "2.1.337 (Claude Code)\n" }),
      stop() {},
    }),
    log: () => {},
    run: ({ prompt, options }) => {
      void prompt[Symbol.asyncIterator]()
        .next()
        .then(() => running.resolve(options));
      return {
        [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }),
        interrupt: async () => undefined,
        setModel: async () => {},
        applyFlagSettings: async () => {},
        supportedModels: async () => [],
        close() {},
      };
    },
  });
  const sends = async (tool: string, input: Frame, id: string): Promise<Frame> => {
    const { hooks, cwd } = await running.promise;
    const name = `mcp__clawtrate__${tool}`;
    let given = input;
    for (const { matcher, hooks: each } of hooks?.PreToolUse ?? []) {
      if (matcher !== undefined && !new RegExp(matcher, "u").test(name)) continue;
      for (const hook of each) {
        const said = await hook(
          {
            hook_event_name: "PreToolUse",
            session_id: "session-1",
            transcript_path: "",
            cwd: cwd ?? "",
            tool_name: name,
            tool_input: given,
            tool_use_id: id,
          },
          id,
          { signal: new AbortController().signal },
        );
        const own = "hookSpecificOutput" in said ? said.hookSpecificOutput : undefined;
        if (own?.hookEventName === "PreToolUse" && own.updatedInput) given = own.updatedInput;
      }
    }
    return given;
  };
  return { adapter, sends };
}

/**
 * A record with the ready bots Ada, who asks before changes or runs without asking, and Bo; Ada's
 * turn, playing `script` on a scripted agent and then held until `release`; and calls of her
 * session's tools, as her program makes them. The turn is in a task of hers, or with `inMain` in
 * her main one. With `claude` she is on that adapter, which plays no script.
 */
async function engine(
  permissions: "ask" | "full" = "ask",
  script: ScriptStep[] = [],
  { inMain = false, claude }: { inMain?: boolean; claude?: AgentAdapter } = {},
) {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const root = tempDir("bots-");
  const clock = manualClock();
  clock.jump(NOON);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const agent = new ScriptedAgent({
    turns: Array.from({ length: 10 }, (_, n) => (n === 0 ? [...script, HOLD] : [HOLD])),
    clock: { sleep: () => held },
  });
  const endpoint = createToolEndpoint({
    record,
    botsRoot: root,
    home: tempDir("home-"),
    clock,
    programs: PROGRAMS,
    computerHost: null,
  });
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
    agents: new Map<string, AgentAdapter>([
      ["codex", agent],
      ...(claude === undefined ? [] : [["claude", claude] as const]),
    ]),
    resolveBot: createBotResolver({ record, botsRoot: root, rules: TOOLS_RULES }),
    live: new Live(),
    env: OWN_HOME,
    clock,
    tools,
  });
  onTestFinished(() => runner.close());
  // A new bot's setting up, which waits for this.
  let settingUp = Promise.resolve();
  const bots = botEffectHandlers(record, root);
  const worker = record.startWorker({
    handlers: {
      ...bots,
      ...runner.handlers,
      "bot.create": async (effect) => (await settingUp, bots["bot.create"]!(effect)),
    },
    now: clock.now,
  });
  const server = await serve(record, { tools, clock, readers: endpoint.readers() });
  const url = `http://127.0.0.1:${server.port}/mcp`;
  endpoint.listening(url);
  let n = 0;
  const commit = (kind: string, payload: Frame) =>
    record.commit({ id: `test-${++n}`, kind, payload, at: clock.now() });
  const on = claude === undefined ? "codex" : "claude";
  commit("bot.create", { name: "Ada", job: "", agent: on, permissions });
  commit("bot.create", { name: "Bo", job: "", agent: "codex", permissions: "full" });
  await worker.drain();
  const taskId = inMain
    ? String(record.shell().tasks.find((task) => task.botId === "ada" && task.isMain)?.id)
    : String(commit("task.create", { botId: "ada" }).events[0]?.taskId);
  const began = until(record, (event) => event.kind === "turn.began" && event.taskId === taskId);
  commit("message.send", { taskId, text: "Tell Bo about the tide" });
  await began;
  const turnId = record.snapshot(taskId).turns.find((turn) => turn.status === "running")!.id;

  const mcp = new Client({ name: "test", version: "1" });
  const headers = { Authorization: `Bearer ${given!.toolServer.bearerToken}` };
  await mcp.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
  onTestFinished(() => mcp.close());
  /** Calls Ada's tool `name`; `signal` gives the call up, as her program can. */
  const call = async (name: string, args: Frame, signal?: AbortSignal) => {
    const given = signal === undefined ? undefined : { signal };
    const result = await mcp.callTool({ name, arguments: args }, undefined, given);
    const text = (result.content as { text: string }[])[0]?.text ?? "";
    return { text, error: result.isError === true };
  };
  /** The names of the tools Ada's session is given. */
  const listed = async () => (await mcp.listTools()).tools.map((tool) => tool.name).sort();
  const requestOf = (id: string) => record.view((state) => state.request(turnId, id))!;
  /** The same for a call that asks, once its card is up: the card, and what the call ends with. */
  const asked = async (name: string, args: Frame, signal?: AbortSignal) => {
    const up = until(
      record,
      (event) => event.kind === "request.changed" && event.payload.status === "open",
    );
    const said = call(name, args, signal);
    const event = await Promise.race([
      up,
      said.then((end) => {
        throw new Error(`${name} ended with no card: ${end.text}`);
      }),
    ]);
    return { card: requestOf(String(event.payload.requestId)), said };
  };
  /** The person's answer to a card. */
  const answer = (requestId: string, optionId: string) =>
    commit("request.answer", { turnId, requestId, answer: { optionId } }).receipt;
  return {
    record,
    path,
    root,
    agent,
    endpoint,
    worker,
    commit,
    turnId,
    taskId,
    call,
    listed,
    asked,
    answer,
    requestOf,
    release,
    /** Leaves each bot made from here on not ready, until the test ends. */
    holdNewBots: () => {
      settingUp = new Promise((resolve) => onTestFinished(() => resolve()));
    },
    cards: () => record.snapshot(taskId).requests,
    /** The tasks of `botId` that a call started. */
    started: (botId = "bo") =>
      record
        .shell()
        .tasks.filter((task) => task.botId === botId && !task.isMain && task.id !== taskId),
  };
}

type Engine = Awaited<ReturnType<typeof engine>>;
const refused = (text: unknown) => ({ text, error: true });

/** What ends a call whose card is up, before the person answers, and what the call is told. */
const ENDS: [string, (e: Engine) => unknown, string][] = [
  ["the person stops the run", (e: Engine) => e.commit("turn.stop", { turnId: e.turnId }), STOPPED],
  [
    "the task is archived",
    (e: Engine) => e.commit("task.archive", { taskId: e.taskId, stop: true }),
    STOPPED,
  ],
  ["the run ends", (e: Engine) => e.release(), STOPPED],
  ["the engine closes", (e: Engine) => e.endpoint.close(), NOT_ANSWERED],
];

/** What changes while the card is up, and what the call is told after the yes. */
const CHANGES: [string, (e: Engine) => unknown, unknown][] = [
  [
    "the bot it goes to was closed to this one",
    (e: Engine) => e.commit("bot.update", { botId: "bo", closedTo: ["ada"] }),
    "You can't message Bo.",
  ],
  [
    "the bot's own rules now deny it",
    (e: Engine) =>
      e.commit("bot.update", {
        botId: "ada",
        rules: { deny: ["mcp__clawtrate__message_bot"] },
      }),
    expect.stringContaining("message_bot"),
  ],
  [
    "the bot it goes to is called something else",
    async (e: Engine) => {
      const settled = until(e.record, (event) => event.kind === "bot.settled");
      e.commit("bot.rename", { botId: "bo", name: "Otto" });
      await settled;
    },
    CHANGED,
  ],
];

describe("#4168: a bot that asks waits for the person's yes before a call", () => {
  it("#4168: one card for one call, in the call's own words, and nothing is done until the person allows it", async () => {
    const e = await engine();
    const { card: up, said } = await e.asked("message_bot", MESSAGE);
    expect(up).toMatchObject({
      kind: "approval",
      status: "open",
      prompt: "Message Bo: The tide tables changed.",
      options: [
        { id: "allow_once", label: "Allow" },
        { id: "decline", label: "Decline" },
      ],
    });
    // The session's own adapter is told not to ask for the same call: by the name of every tool
    // the engine's server gives it, and no other.
    const [opened] = e.agent.opened;
    expect(opened?.permissionMode).toBe("ask");
    expect([...(opened?.engineAsks?.tools ?? [])].sort()).toEqual(await e.listed());
    expect(opened?.engineAsks?.tools).toContain("computer");
    expect(opened?.engineAsks?.own()).toBe(true);
    expect(e.record.snapshot(e.taskId).task?.status).toBe("waiting");
    expect(e.started()).toEqual([]);
    expect(e.answer(up.id, "allow_once").status).toBe("accepted");
    expect(await said).toEqual({
      text: expect.stringMatching(/^Started task \S+ of Bo\.$/),
      error: false,
    });
    expect(e.started()).toHaveLength(1);
    expect(e.cards()).toHaveLength(1);
    expect(e.requestOf(up.id).status).toBe("answered");
  });

  it("#6522: the card shows an indented message exactly as the other bot gets it", async () => {
    const e = await engine();
    const message = "    if ready:\n        run()\n";
    const { card: up, said } = await e.asked("message_bot", { ...MESSAGE, message });
    expect(up).toMatchObject({ prompt: "Message Bo: if ready: run()", text: message });
    e.answer(up.id, "allow_once");
    expect(await said).toMatchObject({ error: false });
    expect(e.record.snapshot(e.started()[0]!.id).messages[0]!.text).toBe(message);
  });

  it("#4320: a rule turned on while the person decides blocks the call, with a row in the chat", async () => {
    const e = await engine();
    const { card: up, said } = await e.asked("message_bot", MESSAGE);
    const rules = { deny: ["mcp__clawtrate__message_bot"] };
    e.commit("bot.update", { botId: "ada", rules });
    expect(e.answer(up.id, "allow_once").status).toBe("accepted");
    const what = "using clawtrate's message_bot";
    expect(await said).toEqual(refused(`Not allowed for this bot: ${what}.`));
    // The next call is refused before any card.
    expect(await e.call("message_bot", MESSAGE)).toEqual(
      refused(`Not allowed for this bot: ${what}.`),
    );
    const row = { kind: "blocked", what, rule: "no mcp__clawtrate__message_bot" };
    const rows = e.record.snapshot(e.taskId).messages.flatMap((each) => each.line ?? []);
    expect(rows).toEqual([row, row]);
    expect(e.cards()).toHaveLength(1);
    expect(e.started()).toEqual([]);
  });

  it("#4168: a declined or skipped call does nothing and says so", async () => {
    const e = await engine();
    const declined = await e.asked("message_bot", MESSAGE);
    e.answer(declined.card.id, "decline");
    expect(await declined.said).toEqual(refused(DECLINED));
    const skipped = await e.asked("message_bot", MESSAGE);
    e.commit("request.skip", { turnId: e.turnId, requestId: skipped.card.id });
    expect(await skipped.said).toEqual(refused(DECLINED));
    expect(e.started()).toEqual([]);
  });

  it("#4168: a yes is for one call: the same call again, at once or later, has its own card", async () => {
    const e = await engine();
    const one = await e.asked("message_bot", MESSAGE);
    const two = await e.asked("message_bot", MESSAGE);
    expect(two.card.id).not.toBe(one.card.id);
    e.answer(one.card.id, "allow_once");
    expect(await one.said).toMatchObject({ error: false });
    expect(e.requestOf(two.card.id).status).toBe("open");
    expect(e.started()).toHaveLength(1);
    // A second yes to a card already answered is no yes to another.
    expect(e.answer(one.card.id, "allow_once")).toMatchObject({ error: NOT_OPEN });
    const three = await e.asked("message_bot", { ...MESSAGE, message: "Low water at noon." });
    expect(three.card.prompt).toBe("Message Bo: Low water at noon.");
    for (const each of [two, three]) {
      e.answer(each.card.id, "decline");
      expect(await each.said).toEqual(refused(DECLINED));
    }
    expect(e.started()).toHaveLength(1);
  });

  it("#4168: a bot that runs without asking gets no card, and asking turned on or off in a run holds from the next call", async () => {
    const e = await engine("full");
    expect(await e.call("message_bot", MESSAGE)).toMatchObject({ error: false });
    expect(e.cards()).toEqual([]);
    e.commit("bot.update", { botId: "ada", permissions: "ask" });
    const { card: up, said } = await e.asked("message_bot", MESSAGE);
    e.answer(up.id, "decline");
    expect(await said).toEqual(refused(DECLINED));
    e.commit("bot.update", { botId: "ada", permissions: "full" });
    expect(await e.call("message_bot", MESSAGE)).toMatchObject({ error: false });
    expect(e.cards()).toHaveLength(1);
    expect(e.started()).toHaveLength(2);
  });

  it("#4168: tools that only reach the person or the bot itself put up no card", async () => {
    const e = await engine();
    for (const [name, args] of [
      ["list_routines", {}],
      ["read_task", {}],
      ["remember", { scope: "task", text: "High water at six." }],
      ["set_job", { job: "Watches the tide." }],
    ] as const) {
      expect(await e.call(name, args), name).toMatchObject({ error: false });
    }
    expect(e.cards()).toEqual([]);
  });

  it("#4168: a turn's first task of the bot's own starts with no card, and each later one asks, a declined one counted", async () => {
    const e = await engine();
    expect(await e.call("start_task", TASK)).toMatchObject({ error: false });
    expect(e.cards()).toEqual([]);
    const second = await e.asked("start_task", TASK);
    expect(second.card.prompt).toBe("Start a new task of its own: Water the beds.");
    e.answer(second.card.id, "decline");
    expect(await second.said).toEqual(refused(DECLINED));
    const third = await e.asked("start_task", TASK);
    expect(third.card.prompt).toBe("Start a new task of its own: Water the beds.");
    e.answer(third.card.id, "allow_once");
    expect(await third.said).toMatchObject({ error: false });
    expect(e.started("ada")).toHaveLength(2);
  });

  it("#4327: a turn's first of start_task and message_task runs with no card and each later one of either asks, naming the task as it is called now", async () => {
    const e = await engine();
    expect(await e.call("start_task", GARDEN)).toMatchObject({ error: false });
    const [garden] = e.started("ada");
    const send = { task_id: garden!.id, message: "Order the seeds." };
    const sent = () =>
      e.record
        .snapshot(garden!.id)
        .messages.map((message) => message.text)
        .slice(1);
    // Listing its tasks never asks, and is not counted.
    expect(await e.call("list_tasks", {})).toMatchObject({ error: false });
    expect(e.cards()).toEqual([]);
    const second = await e.asked("message_task", send);
    expect(second.card.prompt).toBe("Send a message to its task “Garden plan”: Order the seeds.");
    expect(sent()).toEqual([]);
    e.answer(second.card.id, "allow_once");
    expect(await second.said).toEqual({ text: `Sent to task ${garden!.id}.`, error: false });
    expect(sent()).toEqual(["Order the seeds."]);
    const third = await e.asked("start_task", TASK);
    expect(third.card.prompt).toBe("Start a new task of its own: Water the beds.");
    e.answer(third.card.id, "decline");
    expect(await third.said).toEqual(refused(DECLINED));
    e.commit("task.rename", { taskId: garden!.id, title: "Spring beds" });
    const long = `${"Order the seeds. ".repeat(20)}\nThen water them.`;
    const fourth = await e.asked("message_task", { ...send, message: long });
    expect(fourth.card.prompt).toMatch(
      /^Send a message to its task “Spring beds”: Order the seeds\./,
    );
    expect(fourth.card).toMatchObject({ text: long });
    e.answer(fourth.card.id, "decline");
    expect(await fourth.said).toEqual(refused(DECLINED));
    expect(sent()).toEqual(["Order the seeds."]);
  });

  it("#4327: a yes to a message holds when its task is given another title while the card is up", async () => {
    const e = await engine();
    expect(await e.call("start_task", GARDEN)).toMatchObject({ error: false });
    const [garden] = e.started("ada");
    const send = { task_id: garden!.id, message: "Order the seeds." };
    const { card: up, said } = await e.asked("message_task", send);
    expect(up.prompt).toBe("Send a message to its task “Garden plan”: Order the seeds.");
    e.commit("task.rename", { taskId: garden!.id, title: "Spring beds" });
    e.answer(up.id, "allow_once");
    expect(await said).toEqual({ text: `Sent to task ${garden!.id}.`, error: false });
    const { messages } = e.record.snapshot(garden!.id);
    expect(messages.at(-1)).toMatchObject({ text: "Order the seeds.", fromBot: "ada" });
  });

  it("#4327: a turn whose first is a message to its task sends it with no card, and the task it starts next asks", async () => {
    const e = await engine();
    // One an earlier turn of hers started.
    const other = String(e.commit("task.create", { botId: "ada" }).events[0]?.taskId);
    const began = until(e.record, (event) => event.kind === "turn.began" && event.taskId === other);
    e.commit("message.send", { taskId: other, text: "Plan the garden" });
    await began;
    const { id: turnId } = e.record.snapshot(other).turns[0]!;
    const startedBy = { botId: "ada", taskId: other, turnId, tool: "start_task" };
    const start = { botId: "ada", text: "Draw the beds.", title: "Garden plan", startedBy };
    const garden = String(e.commit("task.start", start).events[0]?.taskId);
    const send = { task_id: garden, message: "Order the seeds." };
    expect(await e.call("message_task", send)).toMatchObject({ error: false });
    expect(e.cards()).toEqual([]);
    const next = await e.asked("start_task", TASK);
    expect(next.card.prompt).toBe("Start a new task of its own: Water the beds.");
    e.answer(next.card.id, "decline");
    expect(await next.said).toEqual(refused(DECLINED));
  });
});

it("#4325: a computer that has not said it takes bot files gets none, and nobody is asked", async () => {
  for (const permissions of ["ask", "full"] as const) {
    const e = await engine(permissions);
    writeFileSync(join(e.root, "ada", "tides.csv"), "6:12,low");
    const db = new DatabaseSync(e.path);
    db.exec("UPDATE bots SET works_on = 'machine-1' WHERE id = 'bo'");
    db.close();
    expect(await e.call("message_bot", { ...MESSAGE, files: ["tides.csv"] })).toEqual(
      refused("Bo works on another computer. Files can't go with a message there yet."),
    );
    expect(e.cards()).toEqual([]);
    expect(e.started()).toEqual([]);
  }
});

describe("#4168: a call the person has not answered does nothing", () => {
  it.each(ENDS)(
    "#4168: when %s, its card closes and a later yes is refused",
    async (_when, end, told) => {
      const e = await engine();
      const { card: up, said } = await e.asked("message_bot", MESSAGE);
      // The connection may go with the engine: the call then has no answer at all.
      const ended = said.catch(() => undefined);
      end(e);
      expect((await ended) ?? refused(told)).toEqual(refused(told));
      await vi.waitFor(() => expect(e.requestOf(up.id).status).not.toBe("open"));
      expect(e.answer(up.id, "allow_once")).toMatchObject({ status: "refused" });
      e.release();
      await e.worker.drain();
      expect(e.started()).toEqual([]);
    },
  );

  it("#4168: when its program gives the call up, its card closes and the run goes on", async () => {
    const e = await engine();
    const gaveUp = new AbortController();
    const { card: up, said } = await e.asked("message_bot", MESSAGE, gaveUp.signal);
    const ended = said.catch(() => "gave up");
    gaveUp.abort();
    expect(await ended).toBe("gave up");
    await vi.waitFor(() => expect(e.requestOf(up.id).status).toBe("closed"));
    expect(e.answer(up.id, "allow_once")).toMatchObject({ error: NOT_OPEN });
    expect(e.started()).toEqual([]);
    const again = await e.asked("message_bot", MESSAGE);
    e.answer(again.card.id, "allow_once");
    expect(await again.said).toMatchObject({ error: false });
    expect(e.started()).toHaveLength(1);
  });

  it("#4168: a Stop pressed right after the yes still stops the call", async () => {
    const e = await engine();
    const { card: up, said } = await e.asked("message_bot", MESSAGE);
    e.answer(up.id, "allow_once");
    e.commit("turn.stop", { turnId: e.turnId });
    expect(await said).toEqual(refused(STOPPED));
    await e.worker.drain();
    expect(e.started()).toEqual([]);
  });
});

describe("#4168: after the person's yes, the call is checked again", () => {
  it.each(CHANGES)("#4168: nothing is done when %s", async (_when, change, text) => {
    const e = await engine();
    // By its id, so a new name still finds it.
    const { card: up, said } = await e.asked("message_bot", { ...MESSAGE, bot: "bo" });
    await change(e);
    e.answer(up.id, "allow_once");
    expect(await said).toEqual(refused(text));
    expect(e.started()).toEqual([]);
  });

  it.each([
    ["message_bot", MESSAGE],
    ["set_bot_model", { bot: "Bo", subscription: "codex", model: "gpt-b" }],
  ])(
    "#4168: %s does nothing when the name on its card is another bot's by the yes",
    async (tool, input) => {
      const e = await engine();
      const settle = async (kind: string, payload: Frame) => {
        const settled = until(e.record, (event) => event.kind === "bot.settled");
        e.commit(kind, payload);
        await settled;
      };
      await settle("bot.create", { name: "Cy", job: "", agent: "codex", permissions: "full" });
      const { card: up, said } = await e.asked(tool, input);
      await settle("bot.rename", { botId: "bo", name: "Otto" });
      await settle("bot.rename", { botId: "cy", name: "Bo" });
      const runsOn = () => e.record.shell().bots.map(({ id, name, model }) => [id, name, model]);
      const before = runsOn();
      e.answer(up.id, "allow_once");
      expect(await said).toEqual(refused(CHANGED));
      expect([...e.started("bo"), ...e.started("cy")]).toEqual([]);
      expect(runsOn()).toEqual(before);
      // Asked again, it has a card of its own, and does it.
      const again = await e.asked(tool, input);
      expect(again.card.prompt).toBe(up.prompt);
      e.answer(again.card.id, "allow_once");
      expect(await again.said).toMatchObject({ error: false });
    },
  );

  it("#4327: a message to its task isn't sent once the task on its card is archived", async () => {
    const e = await engine();
    expect(await e.call("start_task", GARDEN)).toMatchObject({ error: false });
    const [garden] = e.started("ada");
    const taskId = garden!.id;
    const send = { task_id: taskId, message: "Order the seeds." };
    const archived = await e.asked("message_task", send);
    e.commit("task.archive", { taskId, stop: true });
    e.answer(archived.card.id, "allow_once");
    expect(await archived.said).toEqual(refused(ARCHIVED));
    expect(e.record.snapshot(taskId).messages).toHaveLength(1);
  });

  it("#4168: a new bot whose card says it asks first isn't made once its maker no longer asks", async () => {
    const e = await engine("ask", [], { inMain: true });
    const { card: up, said } = await e.asked("make_bot", { name: "Dee", job: "Keeps the plan." });
    expect(up.prompt).toBe('Make a bot named "Dee" that asks before changes: Keeps the plan.');
    const settled = until(e.record, (event) => event.kind === "bot.settled");
    e.commit("bot.update", { botId: "ada", permissions: "full" });
    await settled;
    e.answer(up.id, "allow_once");
    expect(await said).toEqual(refused(CHANGED));
    expect(e.record.shell().bots.map((bot) => bot.name)).not.toContain("Dee");
  });

  it("#4425: a card for a bot's move names the subscription as Settings does, and a new name asks again", async () => {
    const e = await engine();
    const home = realpathSync(tempDir("work-"));
    const { receipt } = e.commit("subscription.add", { agent: "codex", name: "Work", home });
    const [subscription] = receipt.made!;
    const move = { bot: "Bo", subscription, model: "gpt-b" };
    const { card: up, said } = await e.asked("set_bot_model", move);
    expect(up.prompt).toBe('Move "Bo" to Codex\u00a0·\u00a0Work, with gpt-b');
    const renamed = { subscriptionId: subscription, name: "Office" };
    expect(e.commit("subscription.rename", renamed).receipt.status).toBe("accepted");
    e.answer(up.id, "allow_once");
    expect(await said).toEqual(refused(CHANGED));
    const own = await e.asked("set_bot_model", { ...move, subscription: "codex" });
    expect(own.card.prompt).toBe('Change the model of "Bo" to gpt-b');
    e.answer(own.card.id, "decline");
    expect(await own.said).toEqual(refused(DECLINED));
  });

  it("#9109: a bot that doesn't ask asks before another model where replies can be billed by use, and the card says so", async () => {
    const e = await engine("full");
    const db = new DatabaseSync(e.path);
    db.exec(`INSERT INTO subscription_state (subscription_id, limits_json)
      VALUES ('codex', '{"windows":[],"none":true}')
      ON CONFLICT (subscription_id) DO UPDATE SET limits_json = excluded.limits_json`);
    db.close();
    const { card: up, said } = await e.asked("set_bot_model", {
      bot: "Bo",
      subscription: "codex",
      model: "gpt-b",
    });
    expect(up.prompt).toBe(`Change the model of "Bo" to gpt-b\n${MODEL_COST}`);
    e.answer(up.id, "decline");
    expect(await said).toEqual(refused(DECLINED));
  });

  it("#9350: a card for another model gives its name in the list, and says what it costs without saying more or less", async () => {
    const e = await engine("full");
    const listed = (...names: string[]) => {
      const models = names.map((name, at) => ({
        id: `gpt-${"abc"[at]}`,
        name,
        isDefault: at === 0,
        efforts: [],
      }));
      const db = new DatabaseSync(e.path);
      db.prepare(
        `INSERT INTO subscription_state (subscription_id, limits_json, models_json, models_at)
         VALUES ('codex', '{"windows":[],"none":true}', ?, 1)
         ON CONFLICT (subscription_id) DO UPDATE SET
           limits_json = excluded.limits_json, models_json = excluded.models_json, models_at = 1`,
      ).run(JSON.stringify(models));
      db.close();
    };
    const asked = async () => {
      const move = { bot: "Bo", subscription: "codex", model: "gpt-b" };
      const { card: up, said } = await e.asked("set_bot_model", move);
      e.answer(up.id, "decline");
      expect(await said).toEqual(refused(DECLINED));
      return up.prompt;
    };
    listed("GPT A", "GPT B");
    expect(await asked()).toBe(
      'Change the model of "Bo" to GPT B\n' +
        "Replies here can be billed by use, and each model has its own price.",
    );
    // Two of one name can't be told apart by it.
    listed("GPT A", "GPT B", "GPT B");
    expect(await asked()).toMatch(/^Change the model of "Bo" to gpt-b\n/u);
  });

  it("#1649: a card for a move names the bot that moves, and one for a new model alone says no move", async () => {
    const e = await engine();
    const home = realpathSync(tempDir("work-"));
    const { receipt } = e.commit("subscription.add", { agent: "codex", name: "Work", home });
    const [subscription] = receipt.made!;
    const asked = async (move: Frame) => {
      const { card: up, said } = await e.asked("set_bot_model", move);
      e.answer(up.id, "decline");
      expect(await said).toEqual(refused(DECLINED));
      return up.prompt;
    };
    const work = "Codex\u00a0·\u00a0Work";
    // By its id, and the caller itself: each by its name.
    expect(await asked({ bot: "bo", subscription, model: "default" })).toBe(
      `Move "Bo" to ${work}, with the model Codex picks`,
    );
    expect(await asked({ subscription, model: "gpt-b" })).toBe(`Move "Ada" to ${work}, with gpt-b`);
    // On the subscription it is on, only the model changes, and each has its name there too.
    e.commit("bot.update", { botId: "bo", model: "gpt-b" });
    expect(await asked({ bot: "bo", subscription: "codex", model: "default" })).toBe(
      'Change the model of "Bo" to the model Codex picks',
    );
    expect(await asked({ subscription: "codex", model: "gpt-b" })).toBe(
      'Change the model of "Ada" to gpt-b',
    );
  });

  it("#4320: a Stop closes the card of a bot's move as unanswered, and the bot stays", async () => {
    const e = await engine();
    const move = { bot: "Bo", subscription: "codex", model: "gpt-b" };
    const { card: up, said } = await e.asked("set_bot_model", move);
    e.commit("turn.stop", { turnId: e.turnId });
    expect(await said).toEqual(refused(STOPPED));
    expect(e.requestOf(up.id)).toHaveProperty("unanswered", true);
    expect(e.record.shell().bots.map(({ model }) => model)).not.toContain("gpt-b");
  });

  it("#4345: a new routine's card names the city its time is in", async () => {
    const e = await engine();
    const here = usableTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
    const at = "2026-12-24T09:00:00Z";
    for (const [time, when] of [
      [{ cron: "0 8 * * 1-5", time_zone: "Europe/Berlin" }, "weekdays at 8:00 AM Berlin"],
      [{ cron: "0 8 * * 1-5", time_zone: "America/New_York" }, "weekdays at 8:00 AM New York"],
      // A single time has no zone of its own: it is told in the engine's.
      [{ at }, `${onceWords(Date.parse(at), here)} ${zoneCity(here)}`],
    ] as const) {
      const tide = { name: "Harbour tide", text: "Read the tide tables.", ...time };
      const { card: up, said } = await e.asked("schedule_check_in", tide);
      expect(up.prompt).toBe(`Schedule a routine "Harbour tide", ${when}: Read the tide tables.`);
      e.answer(up.id, "decline");
      expect(await said).toEqual(refused(DECLINED));
    }
  });

  it("#4168: a run that handed off its work does nothing more, with no card and after a yes", async () => {
    const e = await engine();
    const { card: up, said } = await e.asked("message_bot", MESSAGE);
    expect(await e.call("start_task", { ...TASK, handoff: "here" })).toMatchObject({
      error: false,
    });
    expect(await e.call("message_bot", MESSAGE)).toEqual(refused(HANDED_OFF));
    expect(e.cards()).toHaveLength(1);
    e.answer(up.id, "allow_once");
    expect(await said).toEqual(refused(HANDED_OFF));
    expect(e.started()).toEqual([]);
  });
});

describe("#4168: the work item a request for one of the engine's tools is for", () => {
  it("#4168: on Claude Code the request names its call's item, open and once answered", async () => {
    const claude = claudeCode();
    const e = await engine("ask", [], { claude: claude.adapter });
    for (const [id, optionId] of [
      ["toolu_1", "allow_once"],
      ["toolu_2", "decline"],
    ] as const) {
      const input = await claude.sends("message_bot", MESSAGE, id);
      const { card: up, said } = await e.asked("message_bot", input);
      expect(up).toMatchObject({ status: "open", itemId: id });
      e.answer(up.id, optionId);
      expect(await said).toMatchObject({ error: optionId === "decline" });
      expect(e.requestOf(up.id)).toMatchObject({ status: "answered", itemId: id });
    }
  });

  it("#4168: a request names no item when the program gives none, or one longer than a name", async () => {
    const e = await engine();
    const { card: up, said } = await e.asked("message_bot", MESSAGE);
    expect(up).not.toHaveProperty("itemId");
    e.answer(up.id, "allow_once");
    expect(await said).toMatchObject({ error: false });
    expect(e.requestOf(up.id)).not.toHaveProperty("itemId");

    const claude = claudeCode();
    const other = await engine("ask", [], { claude: claude.adapter });
    const long = await claude.sends("message_bot", MESSAGE, "x".repeat(NAME_CHARS + 1));
    const over = await other.asked("message_bot", long);
    expect(over.card).not.toHaveProperty("itemId");
    other.answer(over.card.id, "allow_once");
    expect(await over.said).toMatchObject({ error: false });
  });
});

describe("#4168: no card for a call the engine would refuse", () => {
  it("#4168: a routine that came over with its bot is refused with no card, and nothing changes", async () => {
    const e = await engine();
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
    expect(await e.call("resume_routine", { routine_id: id })).toEqual(refused(CAME_OVER));
    expect(e.record.view((state) => state.checkIn(id))).toEqual(before);
    // Another bot's routine, a routine that isn't there, and a bot that isn't there.
    const theirs = made("bo");
    for (const routine_id of [theirs, "nowhere"]) {
      expect(await e.call("change_routine_message", { routine_id, message: "x" })).toEqual(
        refused(NOT_YOUR_ROUTINE),
      );
    }
    expect(await e.call("message_bot", { bot: "Nobody", message: "Hi" })).toEqual(
      refused("No bot is named Nobody."),
    );
    expect(await e.call("message_bot", { bot: "Ada", message: "Hi" })).toEqual(
      refused("You cannot message yourself."),
    );
    // Resuming one already on is refused too, by the change's own check; a paused one asks.
    const on = made("ada");
    expect(await e.call("resume_routine", { routine_id: on })).toEqual(
      refused("That routine is already on."),
    );
    expect(e.cards()).toEqual([]);
    e.commit("checkin.disable", { checkInId: on });
    const { card: up, said } = await e.asked("resume_routine", { routine_id: on });
    e.answer(up.id, "allow_once");
    expect(await said).toMatchObject({ error: false });
  });
});

describe("#4168: a tool's own limits, before any card", () => {
  it("#4168: each is refused with no card in the words its own write gets, and nothing is written", async () => {
    const e = await engine();
    e.holdNewBots();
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
    const make = { botId: "ada", taskId: e.taskId, name: "Dee", job: " " };
    expect(await e.call("message_bot", { bot: "Cy", message: "Hi" })).toEqual(
      refused("Cy is still being set up."),
    );
    const full = await e.call("schedule_check_in", { text: "One more", every_minutes: 60 });
    const jobless = await e.call("make_bot", { name: make.name, job: make.job });
    expect(full).toEqual(refused(e.commit("checkin.schedule", schedule("One more")).receipt.error));
    expect(jobless).toEqual(refused(e.commit("bot.make", make).receipt.error));
    expect(full.text).not.toBe("");
    expect(jobless.text).not.toBe("");
    expect(e.cards()).toEqual([]);
  });

  it("#4168: input a tool does not take is refused with no card", async () => {
    const e = await engine();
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
      expect(await e.call(name, input), name).toEqual(
        refused(expect.stringContaining(`Invalid arguments for tool ${name}: `)),
      );
    }
    expect(e.cards()).toEqual([]);
    // At its longest, a message still asks, and its card holds all of it.
    const { card: up, said } = await e.asked("message_bot", { bot: "Bo", message: long.slice(1) });
    expect(up).toMatchObject({ text: long.slice(1) });
    expect(up).not.toHaveProperty("textCut");
    e.answer(up.id, "decline");
    await said;
  });

  it("#4168: a call whose text is longer than its card can show in full is refused with no card", async () => {
    const e = await engine();
    expect(await e.call("start_task", TASK)).toMatchObject({ error: false });
    const task = { ...TASK, title: "Beds", message: "x".repeat(20_000) };
    expect(await e.call("start_task", task)).toEqual(refused(TOO_LONG));
    expect(e.cards()).toEqual([]);
    expect(e.started("ada")).toHaveLength(1);
  });

  it("#4327: a message to a task the bot didn't start is refused with no card", async () => {
    const e = await engine();
    expect(await e.call("start_task", TASK)).toMatchObject({ error: false });
    const main = e.record.shell().tasks.find((task) => task.botId === "ada" && task.isMain)!.id;
    const send = { task_id: main, message: "Order the seeds." };
    expect(await e.call("message_task", send)).toEqual(refused(NOT_STARTED));
    expect(e.cards()).toEqual([]);
  });

  it("#4168: a turn that has started its tasks is refused another with no card", async () => {
    const e = await engine("full");
    for (let n = 0; n < MAX_TASKS_PER_TURN; n++) {
      expect(await e.call("start_task", TASK)).toMatchObject({ error: false });
    }
    e.commit("bot.update", { botId: "ada", permissions: "ask" });
    expect(await e.call("start_task", TASK)).toEqual(refused(MOST_TASKS));
    expect(await e.call("message_bot", { bot: "Bo", message: "Hi" })).toEqual(refused(MOST_TASKS));
    expect(e.cards()).toEqual([]);
  });
});

describe("#4407: a message that has started its 30 tasks", () => {
  it("#4407: refuses each tool that starts one, however it starts it, with no card, and still sends to a task it started", async () => {
    const e = await engine("full");
    const { taskId, turnId } = e;
    const startedBy = { botId: "ada", taskId, turnId, tool: "start_task" };
    for (let n = 1; n < MAX_TASKS_PER_MESSAGE; n++) {
      e.commit("task.start", { botId: "ada", text: `Bed ${n}`, title: `Bed ${n}`, startedBy });
    }
    expect(await e.call("start_task", GARDEN)).toMatchObject({ error: false });
    e.commit("bot.update", { botId: "ada", permissions: "ask" });
    const full = refused("This message has already started 30 tasks. Ask again to start more.");
    expect(await e.call("message_bot", MESSAGE)).toEqual(full);
    for (const handoff of ["background", "task", "here"]) {
      expect(await e.call("start_task", { ...TASK, handoff })).toEqual(full);
    }
    expect(e.cards()).toEqual([]);
    e.commit("bot.update", { botId: "ada", permissions: "full" });
    const garden = e.started("ada").find((task) => task.title === "Garden plan")!;
    const send = { task_id: garden.id, message: "Order the seeds." };
    expect(await e.call("message_task", send)).toMatchObject({ error: false });
  });
});

describe("#4168: a card keeps the whole text its words cut", () => {
  it("#4168: the record keeps a card's whole text, says when the call's was longer, and the list names no action for it", async () => {
    const whole = `${"The tide tables changed again. ".repeat(20)}\nSee you at the harbour.`;
    const e = await engine("ask", [
      card("whole", { text: whole }),
      card("cut", { text: "x".repeat(20_000), textCut: true }),
      // Past the bound it is not kept at all.
      card("over", { text: "x".repeat(20_001) }),
    ]);
    const request = (id: string) => e.record.view((state) => state.request(e.turnId, id));
    const opened = (id: string) => vi.waitFor(() => expect(request(id)?.status).toBe("open"));
    for (const id of ["whole", "cut"]) {
      await opened(id);
      e.answer(id, "decline");
    }
    await opened("over");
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

describe("#4320: a tool a bot asks about before each use", () => {
  const own = (...tools: string[]) => tools.map((tool) => `mcp__clawtrate__${tool}`);
  /** Ada, who otherwise runs without asking, once she asks about `tools`; her own routine's id. */
  const asksAbout = async (tools: string[], ...more: Parameters<typeof engine>) => {
    const e = await engine(...more);
    const set = (askFirst: string[] | null) =>
      e.commit("bot.update", { botId: "ada", askFirst }).receipt;
    expect(set(own(...tools)).status).toBe("accepted");
    writeFileSync(join(e.root, "ada", "tides.txt"), "High at nine.");
    const routine = { botId: "ada", name: "Tide", text: "Check it.", schedule: DAILY_8 };
    return { ...e, set, routine: String(e.commit("checkin.create", routine).receipt.made[0]) };
  };
  type Asking = Awaited<ReturnType<typeof asksAbout>>;

  it.each<[string, (e: Asking) => Frame, string, string?]>([
    ["message_bot", () => MESSAGE, `Message Bo: ${MESSAGE.message}`],
    ["start_task", () => TASK, "Start a new task of its own: Water the beds."],
    ["make_bot", () => ({ name: "Pia", job: "Waters." }), 'Make a bot named "Pia": Waters.'],
    ["send_file", () => ({ path: "tides.txt" }), 'Send you the file "tides.txt"'],
    [
      "schedule_check_in",
      () => ({ text: "Look.", every_minutes: 60 }),
      "Schedule a routine, every hour: Look.",
    ],
    ["pause_routine", (e) => ({ routine_id: e.routine }), 'Pause the routine "Tide"'],
    ["remove_routine", (e) => ({ routine_id: e.routine }), 'Remove the routine "Tide"'],
  ])("#4320: %s asks in full access; a no or a Stop does nothing", async (tool, input, prompt) => {
    const e = await asksAbout([tool], "full", [], { inMain: true });
    const before = e.record.shell();
    const { card: up, said } = await e.asked(tool, input(e));
    expect(up).toMatchObject({ kind: "approval", prompt, ruleAsked: true });
    expect(up.options.map((option) => option.label)).toEqual(["Allow", "Decline"]);
    e.answer(up.id, "decline");
    expect(await said).toEqual(refused(DECLINED));
    const again = await e.asked(tool, input(e));
    e.commit("turn.stop", { turnId: e.turnId });
    expect(await again.said).toEqual(refused(STOPPED));
    expect(e.requestOf(again.card.id)).toMatchObject({ status: "closed", unanswered: true });
    const { bots, tasks } = e.record.shell();
    expect([bots.length, tasks.length]).toEqual([before.bots.length, before.tasks.length]);
    expect(e.record.snapshot(e.taskId).messages).toHaveLength(1);
  });

  it.each([true, false])("#4320: a yes that crosses a Stop is an answer (%s)", async (first) => {
    const e = await asksAbout(["message_bot"], "full");
    const yes = await e.asked("message_bot", MESSAGE);
    const open = await e.asked("message_bot", MESSAGE);
    if (first) e.answer(yes.card.id, "allow_once");
    e.commit("turn.stop", { turnId: e.turnId });
    if (!first) e.answer(yes.card.id, "allow_once");
    await Promise.all([yes.said, open.said]);
    expect(e.requestOf(yes.card.id).answer).toEqual({ optionId: "allow_once" });
    expect(e.requestOf(yes.card.id)).not.toHaveProperty("unanswered");
    expect(e.requestOf(open.card.id)).toMatchObject({ status: "closed", unanswered: true });
  });

  it("#4320: a yes is for that one call, can't be for good, and the same call asks again; other tools don't", async () => {
    const e = await asksAbout(["message_bot"], "full");
    for (const count of [1, 2]) {
      const { card: up, said } = await e.asked("message_bot", MESSAGE);
      const always = { turnId: e.turnId, requestId: up.id };
      const answer = { optionId: "allow_once", always: true };
      expect(e.commit("request.answer", { ...always, answer }).receipt.status).toBe("refused");
      e.answer(up.id, "allow_once");
      expect(await said).toMatchObject({ error: false });
      expect(e.started()).toHaveLength(count);
    }
    expect(await e.call("start_task", TASK)).toMatchObject({ error: false });
    expect(e.cards()).toHaveLength(2);
    e.record.close();
    const kept = testRecord(e.path);
    expect(kept.snapshot(e.taskId).requests).toMatchObject([
      { status: "answered", ruleAsked: true },
      { status: "answered", ruleAsked: true },
    ]);
  });

  it("#4320: a file the task has no room for is refused with no card", async () => {
    const e = await asksAbout(["send_file"], "full");
    const { taskId } = e;
    for (const name of ["a", "b"]) {
      const most = { taskId, name, type: "text/plain", size: MAX_TASK_FILE_BYTES / 2, hash: name };
      expect(e.commit("file.send", most).receipt.status).toBe("accepted");
    }
    const full = refused("This chat can't take more files. Send it in a new task.");
    expect(await e.call("send_file", { path: "tides.txt" })).toEqual(full);
    expect(e.cards()).toEqual([]);
  });

  it("#4320: a tool the bot can't use stays refused with no card, and so does one it can't use once the card is up", async () => {
    const e = await asksAbout(["message_bot"], "full");
    const deny = (tools: string[]) =>
      e.commit("bot.update", { botId: "ada", rules: { deny: own(...tools) } });
    const { card: up, said } = await e.asked("message_bot", MESSAGE);
    deny(["message_bot"]);
    e.answer(up.id, "allow_once");
    const told = "Not allowed for this bot: using clawtrate's message_bot.";
    expect(await said).toEqual(refused(told));
    expect(await e.call("message_bot", MESSAGE)).toEqual(refused(told));
    expect(e.cards()).toHaveLength(1);
    expect(e.started()).toEqual([]);
  });

  it("#4320: set or taken off while a run goes, it holds from the next call, and Ask before changes goes on asking", async () => {
    const e = await asksAbout([], "ask");
    expect(await e.call("start_task", TASK)).toMatchObject({ error: false });
    e.set(own("start_task", "send_file"));
    const { card: up, said } = await e.asked("send_file", { path: "tides.txt" });
    writeFileSync(join(e.root, "ada", "tides.txt"), "Low at nine.");
    e.answer(up.id, "allow_once");
    // The yes was for the file as it was.
    expect((await said).text).toMatch(/^tides\.txt changed after the person was asked/);
    e.set(null);
    expect(await e.call("send_file", { path: "tides.txt" })).toMatchObject({ error: false });
    const other = await e.asked("message_bot", MESSAGE);
    expect(other.card).not.toHaveProperty("ruleAsked");
    e.answer(other.card.id, "decline");
    expect(await other.said).toEqual(refused(DECLINED));
  });

  it.each(ENDS)("#4320: with no answer nothing is done when %s", async (_what, end, told) => {
    const e = await asksAbout(["message_bot"], "full");
    const { card: up, said } = await e.asked("message_bot", MESSAGE);
    expect(e.record.snapshot(e.taskId).task?.status).toBe("waiting");
    end(e);
    if (told === NOT_ANSWERED) await expect(said).rejects.toThrow();
    else expect(await said).toEqual(refused(told));
    expect(e.started()).toEqual([]);
    await vi.waitFor(() => expect(e.requestOf(up.id)).toHaveProperty("unanswered", true));
  });

  it("#4320: the list is kept beside the rules, each written without the other, and a copy or a bot it makes has it", async () => {
    const e = await asksAbout(["make_bot"], "full", [], { inMain: true });
    const ada = (id = "ada") => e.record.shell().bots.find((bot) => bot.id === id)!;
    const update = (change: Frame) => e.commit("bot.update", { botId: "ada", ...change }).receipt;
    const rules = { deny: ["shell"] };
    // As an app that knows nothing of the list sends the rules back whole.
    for (const each of [rules, null, rules]) {
      update({ rules: each });
      expect(ada()).toMatchObject({ askFirst: own("make_bot") });
      expect(ada().rules).toEqual(each ?? undefined);
    }
    update({ edit: { askFirst: { add: own("send_file"), remove: own("make_bot") } } });
    expect(ada()).toMatchObject({ rules, askFirst: own("send_file") });
    expect((await e.call("make_bot", { name: "Pia", job: "Waters." })).error).toBe(false);
    expect(ada("pia")).toMatchObject({ rules, askFirst: own("send_file") });
    e.commit("bot.duplicate", { botId: "pia", name: "Kit" });
    expect(ada("kit")).toMatchObject({ rules, askFirst: own("send_file") });
    update({ askFirst: [] });
    expect(ada()).not.toHaveProperty("askFirst");
    expect(ada().rules).toEqual(rules);
  });

  it("#4320: a record from before the list has none for any bot, and keeps their rules", async () => {
    const e = await asksAbout([], "full");
    const rules = { deny: ["shell"] };
    e.commit("bot.update", { botId: "ada", rules });
    const ada = (record: EngineRecord) => record.shell().bots.find(({ id }) => id === "ada")!;
    e.record.close();
    const db = new DatabaseSync(e.path);
    recordAt(db, ASK_FIRST_MIGRATION - 1);
    db.close();
    const record = testRecord(e.path);
    expect(ada(record).rules).toEqual(rules);
    expect(ada(record)).not.toHaveProperty("askFirst");
    const askFirst = own("send_file");
    const update = {
      id: "after",
      kind: "bot.update",
      payload: { botId: "ada", askFirst },
      at: NOON,
    };
    record.commit(update);
    expect(ada(record)).toMatchObject({ rules, askFirst });
  });

  it("#4320: a tool that can't be asked about on the bot's program is refused, in words", async () => {
    const { set } = await asksAbout([]);
    const not = (tool: string) => `"${tool}" is not a tool a bot can ask about before each use.`;
    for (const tool of ["Bash", "Write", "mcp__clawtrate", "mcp__Clawtrate__send_file"])
      expect(set([tool]).error).toBe(not(tool));
    for (const tool of own("computer", "send_gmail", "list_tasks"))
      expect(set([tool]).error).toBe(not(tool));
    expect(set(["mcp__mail__send"]).error).toBe(
      "Codex can't be held to asking before using mail's send.",
    );
    expect(set(Array.from({ length: 65 }, (_, n) => `mcp__m${n}`)).error).toMatch(/at most 64/);
  });
});
