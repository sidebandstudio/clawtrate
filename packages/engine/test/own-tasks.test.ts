// A bot's own tasks (#4327): list_tasks lists them, and message_task sends to one the bot started,
// from the bot and never from the person. On the scripted agent, against a test record, with a
// manual clock: each turn is held until the test stops it.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent, type AgentAdapter, type ScriptStep } from "@clawtrate/agents";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  botEffectHandlers,
  createBotResolver,
  createToolEndpoint,
  createTurnRunner,
  Live,
  TOOLS,
  TOOLS_RULES,
  type ComputerHost,
  type EngineRecord,
  type StoredEvent,
  type WorkCounts,
} from "../src/index.ts";
import { MAC_LEVEL_WORDS } from "../src/bots/mac-level.ts";
import type { From } from "../src/turns/speaker.ts";
import { addPerson, recordPath, testRecord } from "./helpers.ts";
import { manualClock, serve, type Frame } from "./socket.ts";

// The words a refusal gives, word for word.
const ONLY_STARTED = "You can send only to a task you started with start_task.";
const OTHER_BOT = `That task is another bot's. ${ONLY_STARTED}`;
const NOT_STARTED = `You didn't start that task, so you can't send to it. ${ONLY_STARTED}`;
const HERE = "That is the task you are in. Answer here instead.";
const ARCHIVED = "That task is archived, so nothing can be sent to it.";
const STOPPED = "This turn was stopped, so it sends nothing.";
const FULL = "This turn has already started or sent to 5 tasks, the most one turn may.";
const TOO_DEEP =
  "This message comes from a chain of 3 tasks, each started or sent to from the one before by " +
  "a tool, the most there may be: it can't go further.";
const START_TOO_DEEP =
  "This task was started by a chain of 3 tasks, each started from the one before by a tool, the " +
  "most there may be: it cannot start another.";

/** Monday 21 December 2026, 12:00 UTC. */
const NOON = Date.UTC(2026, 11, 21, 12, 0);
const DAILY_8 = { kind: "cron", expression: "0 8 * * *", timeZone: "Europe/Berlin" };
/** A turn that waits until it is stopped. */
const HOLD: ScriptStep[] = [
  { type: "pause", ms: 1 },
  { type: "say", pieces: ["Done"] },
];

const until = (record: EngineRecord, match: (event: StoredEvent) => boolean) =>
  new Promise<StoredEvent>((resolve) => {
    const stop = record.subscribe((event) => {
      if (!match(event)) return;
      stop();
      resolve(event);
    });
  });

/** A tool call as the agent of a turn makes one. */
type Caller = (name: string, args: Frame) => Promise<{ text: string; error: boolean }>;

/** The id of the task a `start_task` call started, from what it returned. */
const startedId = (result: { text: string }) =>
  /^Started task (\S+)\.$/.exec(result.text)?.[1] ?? "";

/**
 * A record with the ready bots Ada and Bo, a turn runner whose scripted agent holds each turn until
 * it is stopped, and the tool endpoint. `first`: what the first turn of all does before it is
 * held; no other task's turn does it. `computerHost`: the Mac the bots may use, once allowed.
 */
async function engine({
  first = [],
  computerHost,
}: { first?: ScriptStep[]; computerHost?: ComputerHost } = {}) {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const root = tempDir("bots-");
  const clock = manualClock();
  clock.jump(NOON);
  // Each task's session plays its agent's turns from the start, so `first` has an agent of its own.
  const playing = (opening: ScriptStep[]) =>
    new ScriptedAgent({
      turns: [[...opening, ...HOLD], ...Array.from({ length: 30 }, () => HOLD)],
      capabilities: { canSteer: false },
      clock: { sleep: () => new Promise<void>(() => {}) },
    });
  const agent = playing([]);
  let next = playing(first);
  // Each turn's text as its agent was given it, in order.
  const given: string[] = [];
  const adapter: AgentAdapter = {
    kind: agent.kind,
    capabilities: () => agent.capabilities(),
    async openSession(input) {
      const session = await next.openSession(input);
      next = agent;
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn: (turn) => (given.push(turn.text), session.startTurn(turn)),
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  const endpoint = createToolEndpoint({
    record,
    botsRoot: root,
    home: tempDir("home-"),
    clock,
    ...(computerHost && { computerHost }),
  });
  onTestFinished(() => endpoint.close());
  /** Each task's tool grant, as its latest session was given it. */
  const granted = new Map<string, ReturnType<typeof endpoint.grant>>();
  const tools = {
    ...endpoint,
    handle: endpoint.handle.bind(endpoint),
    grant(...args: Parameters<typeof endpoint.grant>) {
      const given = endpoint.grant(...args);
      granted.set(args[1], given);
      return given;
    },
  };
  const runner = createTurnRunner({
    record,
    agents: new Map([["codex", adapter]]),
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
  endpoint.listening(`http://127.0.0.1:${server.port}/mcp`);
  let n = 0;
  /** A command, at the clock's time, `from` whoever a client's connection says. */
  const commit = (kind: string, payload: Frame, from?: From) =>
    record.commit({
      id: `test-${++n}`,
      kind,
      payload,
      at: clock.now(),
      ...(from && { from }),
    });
  // Neither asks before changes: what a bot that asks puts to the person is in
  // approved-calls.test.ts.
  for (const name of ["Ada", "Bo"])
    commit("bot.create", { name, job: "", agent: "codex", permissions: "full" });
  await worker.drain();
  const url = new URL(`http://127.0.0.1:${server.port}/mcp`);

  /** Resolves with the task of the next turn to begin where `match` takes its task. */
  const begins = (match: (taskId: string) => boolean) =>
    until(record, (event) => event.kind === "turn.began" && match(String(event.taskId))).then(
      (event) => String(event.taskId),
    );
  /** A new task of `botId` with the person's message, once its turn runs. */
  const working = async (botId = "ada", text = "Hello", from?: From) => {
    const taskId = String(commit("task.create", { botId }).events[0]?.taskId);
    const began = begins((id) => id === taskId);
    commit("message.send", { taskId, text }, from);
    await began;
    return taskId;
  };
  /** Calls the engine's tools as the agent of the turn running in `taskId`. */
  const callIn = async (taskId: string): Promise<Caller> => {
    const mcp = new Client({ name: "test", version: "1" });
    const bearer = granted.get(taskId)?.toolServer.bearerToken;
    const headers = { Authorization: `Bearer ${bearer}` };
    await mcp.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
    onTestFinished(() => mcp.close());
    return async (name: string, args: Frame) => {
      const result = await mcp.callTool({ name, arguments: args });
      const text = (result.content as { text: string }[])[0]?.text ?? "";
      return { text, error: result.isError === true };
    };
  };
  /** Starts a task of Ada's own with the call, once its turn runs. */
  const start = async (call: Caller, message: string, title?: string) => {
    const began = begins((id) => id !== "");
    const taskId = startedId(
      await call("start_task", { handoff: "background", message, ...(title && { title }) }),
    );
    expect(await began).toBe(taskId);
    return taskId;
  };
  const running = (taskId: string) => record.view((state) => state.runningTurn(taskId));
  /** Stops the turn running in `taskId`, and waits until the next one queued there runs. */
  const endTurn = async (taskId: string) => {
    const turnId = running(taskId)?.id;
    const next = begins((id) => id === taskId);
    commit("turn.stop", { turnId });
    await next;
  };
  return {
    path,
    record,
    endpoint,
    clock,
    commit,
    given,
    working,
    callIn,
    start,
    running,
    endTurn,
    begins,
  };
}

/** `engine` with a Mac, and what its bot's turns do there. */
async function engineWithMac() {
  const pressed: string[] = [];
  /** Set, the Mac says that it couldn't do what it is asked. */
  const mac: { fails?: boolean } = {};
  const e = await engine({
    computerHost: {
      perform: async (action) => {
        if (mac.fails) return { status: "failed" };
        if (action.action === "check") return { status: "ready" };
        if (action.action === "screenshot")
          return { status: "picture", width: 100, height: 100, png: "screen" };
        if (action.action === "key") pressed.push(action.key);
        return { status: "confirmed" };
      },
      preview: async () => ({ status: "frame", jpeg: "screen" }),
      close: () => {},
    },
  });
  /** Whether the task's view says its bot is at work on the Mac. */
  const atWork = async (taskId: string) => {
    const view = e.endpoint.computer?.["computer.view"];
    const answer = await view?.({ taskId, full: false }, new AbortController().signal);
    return (answer as { value: { working: boolean } }).value.working;
  };
  /**
   * Looks at the Mac and presses a key in the turn running in `taskId`: whether that put up a card first,
   * which is then answered "Allow for this task", or `optionId`. Nothing is pressed before the yes.
   */
  const asksToPress = async (taskId: string, optionId = "allow_once"): Promise<boolean> => {
    const call = await e.callIn(taskId);
    const before = pressed.length;
    const up = until(
      e.record,
      (event) =>
        event.kind === "request.changed" &&
        event.taskId === taskId &&
        event.payload.status === "open",
    );
    const said = call("computer", { action: "screenshot" });
    const card = await Promise.race([up, said.then(() => undefined)]);
    if (card !== undefined) {
      const { turnId, requestId } = card.payload;
      expect(card.payload).toMatchObject({ turnId: e.running(taskId)?.id });
      expect(pressed).toHaveLength(before);
      expect(await atWork(taskId)).toBe(false);
      e.commit("request.answer", { turnId, requestId, answer: { optionId } });
    }
    expect((await said).error).toBe(false);
    expect((await call("computer", { action: "key", keys: "cmd+space" })).error).toBe(false);
    expect(pressed).toHaveLength(before + 1);
    expect(await atWork(taskId)).toBe(true);
    return card !== undefined;
  };
  /** Sends to the task `taskId` with `message_task` from the turn running in `from`. */
  const send = async (from: string, taskId: string, message = "Test the page.") => {
    const call = await e.callIn(from);
    expect((await call("message_task", { task_id: taskId, message })).error).toBe(false);
  };
  return { ...e, mac, asksToPress, send };
}

describe("a bot's own tasks (#4327)", () => {
  it("#4327: a bot is told of list_tasks and message_task in their own words, beside read_task", () => {
    const described = (name: string) => TOOLS.find((tool) => tool.name === name)?.description;
    expect(described("list_tasks")).toBe(
      "Lists your own tasks that aren't archived, newest first by their last message: for each " +
        "its id, title, state, whether you started it with start_task, and when its last message " +
        "was sent in milliseconds since 1970. state is one of running, queued, " +
        "waiting_for_person, done, failed, stopped or idle. Gives at most 20; left_out says how " +
        "many more there are, and earlier is a mark: call again with it as before for the next " +
        "20. read_task reads one; message_task sends to one you started.",
    );
    expect(described("message_task")).toBe(
      "Sends a message from you to a task you started with start_task. It runs there as a turn " +
        "of its own, after any turn already running or queued in it, and what it does stays in " +
        "that task: read it with read_task. It counts toward the same limit as start_task: one " +
        "turn may start tasks and send to them 5 times in all. It never comes from the person.",
    );
    expect(TOOLS_RULES).toContain(
      "read_task reads one of your tasks, including earlier messages and long replies; " +
        "list_tasks lists your tasks and their states; message_task sends to one you started;",
    );
  });

  it("#4327: list_tasks lists the bot's own tasks not archived, newest first by their last message, with each one's state, and none it started for another bot", async () => {
    const e = await engine({
      first: [{ type: "ask", id: "q1", kind: "question", prompt: "Which beds?" }],
    });
    const main = e.record.shell().tasks.find((task) => task.botId === "ada" && task.isMain)!;
    const here = await e.working();
    await vi.waitFor(() =>
      expect(e.record.view((state) => state.task(here))?.status).toBe("waiting"),
    );
    const call = await e.callIn(here);
    e.clock.advance(60_000);
    const garden = await e.start(call, "Plan the garden.", "Garden plan");
    e.clock.advance(60_000);
    // A task it started for Bo is Bo's, and an archived one of its own is left out.
    expect((await call("message_bot", { bot: "Bo", message: "Hi" })).error).toBe(false);
    const archived = String(e.commit("task.create", { botId: "ada" }).events[0]?.taskId);
    e.commit("task.archive", { taskId: archived });
    e.clock.advance(60_000);
    const stopped = await e.working("ada", "Tidy the shed");
    const ended = until(e.record, (event) => event.kind === "turn.ended");
    e.commit("turn.stop", { turnId: e.running(stopped)?.id });
    await ended;
    const listed = await call("list_tasks", {});
    expect(listed.error).toBe(false);
    expect(JSON.parse(listed.text)).toEqual({
      tasks: [
        {
          id: stopped,
          title: expect.any(String),
          state: "stopped",
          started: false,
          last_message_at: expect.any(Number),
        },
        {
          id: garden,
          title: "Garden plan",
          state: "running",
          started: true,
          last_message_at: NOON + 60_000,
        },
        {
          id: here,
          title: expect.any(String),
          state: "waiting_for_person",
          waiting_for: "question",
          started: false,
          last_message_at: NOON,
          here: true,
        },
        {
          id: main.id,
          title: main.title,
          state: "idle",
          started: false,
          last_message_at: null,
          main: true,
        },
      ],
      left_out: 0,
      earlier: null,
    });
  });

  it("#4327: list_tasks gives 20 at a time, says how many more there are, and a mark lists the next", async () => {
    const e = await engine();
    const here = await e.working();
    for (let n = 0; n < 24; n += 1) {
      e.clock.advance(1000);
      e.commit("task.create", { botId: "ada" });
    }
    const all = e.record
      .shell()
      .tasks.filter((task) => task.botId === "ada")
      .map((task) => task.id);
    expect(all).toHaveLength(26);
    const call = await e.callIn(here);
    const first = JSON.parse((await call("list_tasks", {})).text);
    expect(first.tasks).toHaveLength(20);
    expect(first.left_out).toBe(6);
    const next = JSON.parse((await call("list_tasks", { before: first.earlier })).text);
    expect(next).toMatchObject({ left_out: 0, earlier: null });
    const ids = [...first.tasks, ...next.tasks].map((task: { id: string }) => task.id);
    expect(ids).toEqual(all);
    expect(await call("list_tasks", { before: "soon" })).toEqual({
      text: "That mark isn't one list_tasks gave. Call it again without before to start from the newest.",
      error: true,
    });
  });

  it("#4327: message_task sends from the bot, never the person, from any of its tasks to one it started, and its run waits behind the one running there", async () => {
    const e = await engine();
    const here = await e.working();
    const garden = await e.start(await e.callIn(here), "Plan the garden.", "Garden plan");
    // From another task of Ada's, not the one that started it.
    const other = await e.working("ada", "Order the seeds");
    const call = await e.callIn(other);
    expect(await call("message_task", { task_id: garden, message: "Water the beds." })).toEqual({
      text: `Sent to task ${garden}.`,
      error: false,
    });
    const { messages, turns } = e.record.snapshot(garden);
    const written = messages.at(-1)!;
    expect(written).toMatchObject({
      role: "person",
      text: "Water the beds.",
      status: "sent",
      turnId: null,
      fromBot: "ada",
      fromTask: other,
      checkInId: null,
    });
    // Never steered into the turn running there: a turn of its own waits behind it.
    expect(turns.map((turn) => [turn.status, turn.messageId])).toEqual([
      ["running", turns[0]!.messageId],
      ["queued", written.id],
    ]);
    // It carries the words of the turn that sent it, as a task that turn starts does.
    const brief = await e.start(call, "Count the pots.");
    const briefId = e.record.snapshot(brief).messages[0]!.id;
    expect(e.record.view((state) => state.speakerOf(written.id))).toEqual(
      e.record.view((state) => state.speakerOf(briefId)),
    );
    // Its turn is told it is the bot's own message from that task, never the person's.
    await e.endTurn(garden);
    await vi.waitFor(() => expect(e.given.at(-1)).toMatch(/^A message you sent yourself /));
    expect(e.given.at(-1)).toMatch(/^A message you sent yourself from your task "[^"\n]+" /);
    expect(e.given.at(-1)).toContain(
      `(task_id ${other}); not a message from the person:\n` +
        "<bot-message>\nWater the beds.\n</bot-message>",
    );
    // It is no reply that came back: a message to another bot from its turn still has its reply
    // come back there.
    const asking = e.begins((id) => id !== garden);
    const fromWritten = await e.callIn(garden);
    expect((await fromWritten("message_bot", { bot: "Bo", message: "Seeds?" })).error).toBe(false);
    const bos = await asking;
    expect(e.record.view((state) => state.handoffOf(bos))).toMatchObject({ replyBack: true });
    // Ada's runs are counted as its own work, never another bot's; Bo's is Ada's message.
    const counts = e.record.readers()["work.counts"]?.({ since: 0 }) as { value: WorkCounts };
    const fromBots = counts.value.rows.filter((row) => row.source === "bot");
    expect(fromBots).toEqual([{ botId: "bo", checkInId: null, source: "bot", runs: 1 }]);
  });

  it("#4327: search gives a message the bot sent to its own task as the bot's, and the person's own as theirs", async () => {
    const e = await engine();
    const here = await e.working("ada", "Hello");
    const garden = await e.start(await e.callIn(here), "Plan it.");
    const call = await e.callIn(here);
    await call("message_task", { task_id: garden, message: "Water the seeds." });
    e.commit("message.send", { taskId: garden, text: "Count the seeds." });
    const found = e.record.readers()["messages.search"]?.({ text: "seeds" }) as {
      value: { hits: { excerpt: string; role: string }[] };
    };
    const roles = new Map(found.value.hits.map((hit) => [hit.excerpt, hit.role]));
    expect(roles).toEqual(
      new Map([
        ["Water the seeds.", "bot"],
        ["Count the seeds.", "person"],
      ]),
    );
    // Its own message names no other bot as its sender.
    expect(found.value.hits.filter((hit) => "fromBot" in hit)).toEqual([]);
  });

  it("#4327: read_task says whose a message from another task of the bot's own is, and gives it so", async () => {
    expect(TOOLS.find((tool) => tool.name === "read_task")?.description).toContain(
      "one you sent yourself with message_task from another task of yours has your own.",
    );
    const e = await engine();
    const here = await e.working();
    const call = await e.callIn(here);
    const garden = await e.start(call, "Plan the garden.");
    await call("message_task", { task_id: garden, message: "Water the beds." });
    await e.endTurn(garden);
    await vi.waitFor(async () => {
      const read = JSON.parse((await call("read_task", { task_id: garden })).text);
      expect(read.messages).toContainEqual({
        role: "bot",
        from_bot: { id: "ada", name: "Ada" },
        text: "Water the beds.",
        at: NOON,
      });
    });
  });

  it("#4327: message_task refuses another bot's task, one it didn't start, the one it is in, an archived one and one after a Stop, word for word, and writes nothing", async () => {
    const e = await engine();
    const here = await e.working();
    const call = await e.callIn(here);
    const garden = await e.start(call, "Plan the garden.");
    const shed = await e.start(call, "Tidy the shed.");
    expect((await call("message_bot", { bot: "Bo", message: "Hi" })).error).toBe(false);
    const bos = e.record.shell().tasks.find((task) => task.botId === "bo" && !task.isMain)!.id;
    const main = e.record.shell().tasks.find((task) => task.botId === "ada" && task.isMain)!.id;
    e.commit("task.archive", { taskId: shed, stop: true });
    const before = e.record.snapshot(garden).messages.length;
    const send = (task_id: string, message = "Water the beds.") =>
      call("message_task", { task_id, message });
    expect(await send(bos)).toEqual({ text: OTHER_BOT, error: true });
    expect(await send(main)).toEqual({ text: NOT_STARTED, error: true });
    expect(await send(here)).toEqual({ text: HERE, error: true });
    expect(await send(shed)).toEqual({ text: ARCHIVED, error: true });
    expect(await send("no-such-task")).toEqual({ text: "That task does not exist.", error: true });
    expect(await send(garden, "   ")).toEqual({ text: "A message needs text.", error: true });
    // From the task it started too, the task it is in is refused as such.
    expect(
      await (
        await e.callIn(garden)
      )("message_task", { task_id: garden, message: "Hi" }),
    ).toEqual({ text: HERE, error: true });
    // A Stop decided first leaves nothing for a late call to send.
    const turnId = e.running(here)!.id;
    e.commit("turn.stop", { turnId });
    const late = e.commit("task.write", {
      botId: "ada",
      taskId: garden,
      text: "Water the beds.",
      from: { taskId: here, turnId },
    });
    expect(late.receipt).toMatchObject({ status: "refused", error: STOPPED });
    expect(e.record.snapshot(garden).messages).toHaveLength(before);
  });

  it("#4327: message_task and start_task count toward one limit of 5 a turn, and the 6th of either is refused", async () => {
    const e = await engine();
    const here = await e.working();
    const call = await e.callIn(here);
    const garden = await e.start(call, "Plan the garden.");
    for (let n = 2; n <= 5; n += 1) {
      const sent = await call("message_task", { task_id: garden, message: `Step ${n}.` });
      expect(sent.error).toBe(false);
    }
    expect(await call("message_task", { task_id: garden, message: "Step 6." })).toEqual({
      text: FULL,
      error: true,
    });
    expect(await call("start_task", { handoff: "background", message: "One more." })).toEqual({
      text: FULL,
      error: true,
    });
    expect(e.record.snapshot(garden).messages.map((message) => message.text)).toEqual([
      "Plan the garden.",
      "Step 2.",
      "Step 3.",
      "Step 4.",
      "Step 5.",
    ]);
  });

  it("#4327: a message is one deeper than the turn that sent it, so two tasks can't send to each other on and on, and a Stop of the sender doesn't reach it", async () => {
    const e = await engine();
    const here = await e.working();
    const call = await e.callIn(here);
    const one = await e.start(call, "Plan the garden.");
    const two = await e.start(call, "Plan the pots.");
    // From a task at depth 1, a message at depth 2.
    const fromFirst = await e.callIn(one);
    expect((await fromFirst("message_task", { task_id: two, message: "A" })).error).toBe(false);
    await e.endTurn(two);
    const fromOne = e.running(two)!;
    // From that turn, a message at depth 3, the most there may be.
    const fromA = await e.callIn(two);
    expect((await fromA("message_task", { task_id: one, message: "B" })).error).toBe(false);
    // The turn that sent "A" is stopped: the turn its message started runs on.
    await e.endTurn(one);
    expect(e.running(two)?.id).toBe(fromOne.id);
    // From the turn "B" started, at depth 3, nothing goes further, by either tool.
    const deepest = await e.callIn(one);
    expect(await deepest("message_task", { task_id: two, message: "C" })).toEqual({
      text: TOO_DEEP,
      error: true,
    });
    expect(await deepest("start_task", { handoff: "background", message: "D" })).toEqual({
      text: START_TOO_DEEP,
      error: true,
    });
  });

  it("#4327: a routine that sends to a task on every run stays inside the same limits, and a paused or removed routine sends nothing", async () => {
    const e = await engine();
    const here = await e.working();
    const garden = await e.start(await e.callIn(here), "Plan the garden.");
    const routine = (name: string) =>
      String(
        e.commit("checkin.create", {
          botId: "ada",
          name,
          text: "Check the beds.",
          schedule: DAILY_8,
        }).receipt.made[0],
      );
    const tide = routine("Morning tide");
    const ran = e.begins((id) => id !== here && id !== garden);
    expect(e.commit("checkin.run", { checkInId: tide }).receipt.status).toBe("accepted");
    const run = await ran;
    // A run sends at most 5 times, as any turn.
    const fromRun = await e.callIn(run);
    for (let n = 1; n <= 5; n += 1) {
      const sent = await fromRun("message_task", { task_id: garden, message: `Look ${n}.` });
      expect(sent.error).toBe(false);
    }
    expect(await fromRun("message_task", { task_id: garden, message: "Look 6." })).toEqual({
      text: FULL,
      error: true,
    });
    // Work its message leads to keeps the routine's minimum: a check-in set there runs no sooner
    // than ten minutes after the run.
    await e.endTurn(garden);
    const there = await e.callIn(garden);
    expect(
      await there("schedule_check_in", { text: "Again.", at: "2026-12-21T12:01:00Z" }),
    ).toEqual({
      text:
        "That would run it first at 2026-12-21 12:01 (UTC), less than 10 minutes after the run " +
        'of "Morning tide" that led to this turn, at 2026-12-21 12:00 (UTC). A check-in you ' +
        "schedule in work a routine's run led to runs no sooner than 10 minutes after that run.",
      error: true,
    });
    // A paused routine's time comes and nothing runs, so nothing is sent; a removed one's too.
    const tasks = e.record.shell().tasks.length;
    const sent = e.record.snapshot(garden).messages.length;
    const fire = (id: string, slot: unknown) => e.commit("checkin.fire", { checkInId: id, slot });
    const paused = e.record.view((state) => state.checkIn(tide))!.nextRunAt;
    e.commit("checkin.disable", { checkInId: tide });
    expect(fire(tide, paused).events).toEqual([]);
    const gone = routine("Evening tide");
    const due = e.record.view((state) => state.checkIn(gone))!.nextRunAt;
    e.commit("checkin.remove", { checkInId: gone });
    expect(fire(gone, due).events).toEqual([]);
    expect(e.record.shell().tasks).toHaveLength(tasks);
    expect(e.record.snapshot(garden).messages).toHaveLength(sent);
  });
});

describe("the Mac in a run a bot's own message starts (#4327)", () => {
  it("#4327: in a task allowed before the message is sent, its run asks once and the same message sent again asks again, while the person's next message asks nothing", async () => {
    const e = await engineWithMac();
    const here = await e.working();
    const site = await e.start(await e.callIn(here), "Test the site.");
    expect(await e.asksToPress(site)).toBe(true);
    expect(await e.asksToPress(site)).toBe(false);
    await e.send(here, site);
    await e.endTurn(site);
    expect(await e.asksToPress(site)).toBe(true);
    // The yes holds for the rest of that run, and for no later one the bot starts itself.
    expect(await e.asksToPress(site)).toBe(false);
    await e.send(here, site);
    await e.endTurn(site);
    expect(await e.asksToPress(site)).toBe(true);
    e.commit("message.send", { taskId: site, text: "Now the front page." });
    await e.endTurn(site);
    expect(await e.asksToPress(site)).toBe(false);
  });

  it("#4327: in a task allowed while the message waits in line, its run asks", async () => {
    const e = await engineWithMac();
    const here = await e.working();
    const site = await e.start(await e.callIn(here), "Test the site.");
    await e.send(here, site);
    expect(await e.asksToPress(site)).toBe(true);
    await e.endTurn(site);
    expect(await e.asksToPress(site)).toBe(true);
  });

  it("#4327: a message passed on through a task that is allowed starts a run that asks", async () => {
    const e = await engineWithMac();
    const here = await e.working();
    const call = await e.callIn(here);
    const [site, shop] = [await e.start(call, "Test the site."), await e.start(call, "Test shop.")];
    expect(await e.asksToPress(site)).toBe(true);
    await e.send(here, site);
    await e.endTurn(site);
    // The Mac is free once the site's run ended: the shop's task is allowed too.
    expect(await e.asksToPress(shop)).toBe(true);
    await e.send(site, shop);
    await e.endTurn(shop);
    expect(await e.asksToPress(shop)).toBe(true);
  });

  it("#4327: in a task allowed, another bot's reply starts a run that asks when the bot's own message started the run that asked it, and not when the person's did", async () => {
    const e = await engineWithMac();
    const here = await e.working();
    const site = await e.start(await e.callIn(here), "Test the site.");
    expect(await e.asksToPress(site)).toBe(true);
    /** The run in the site's task asks Bo and ends, and Bo's answer starts the next one there. */
    const answered = async () => {
      const began = e.begins((id) => id !== site);
      const call = await e.callIn(site);
      const sent = await call("message_bot", { bot: "Bo", message: "Which account?" });
      expect(sent.error).toBe(false);
      const turnId = e.running(await began)?.id;
      const words = { turnId, messageId: randomUUID(), text: "The test one.", whole: true };
      expect(e.commit("turn.message", words).receipt.error).toBeNull();
      expect(e.commit("turn.end", { turnId, status: "finished" }).receipt.error).toBeNull();
      // At the time limit: a person's Stop would keep the answer for the next run.
      const next = e.begins((id) => id === site);
      e.commit("turn.limit", { turnId: e.running(site)?.id });
      await next;
      expect(e.record.snapshot(site).messages.at(-1)?.text).toBe("The test one.");
    };
    e.commit("message.send", { taskId: site, text: "Now the front page." });
    await e.endTurn(site);
    await answered();
    expect(await e.asksToPress(site)).toBe(false);

    await e.send(here, site);
    await e.endTurn(site);
    await answered();
    expect(await e.asksToPress(site)).toBe(true);
    // The yes holds for the rest of that run, as in any other.
    expect(await e.asksToPress(site)).toBe(false);
  });

  it("#4327: with Always allow it asks nothing", async () => {
    const e = await engineWithMac();
    const here = await e.working();
    const site = await e.start(await e.callIn(here), "Test the site.");
    e.commit("computer.permission", { botId: "ada", on: true });
    await e.send(here, site);
    await e.endTurn(site);
    expect(await e.asksToPress(site)).toBe(false);
  });
});

describe("#3617: the Mac in a turn that isn't the owner's", () => {
  const OWNERS: From = { allowed: "owner", owner: true };
  const SAMS: From = { allowed: "operate", owner: false, person: "sam" };
  const KITS: From = { allowed: "manage", owner: false, person: "kit" };
  const FOR_GOOD = [
    { id: "allow_run", label: "Allow for this run" },
    { id: "allow_once", label: "Allow for this task" },
    { id: "always_allow", label: "Always allow" },
  ];
  const ONCE = [
    { id: "allow_once", label: "Allow" },
    { id: "decline", label: "Don't allow" },
  ];

  /** `engineWithMac` with a team: Sam, a Member, and Kit, a Manager. */
  async function shared() {
    const e = await engineWithMac();
    const db = new DatabaseSync(e.path);
    addPerson(db);
    addPerson(db, "kit", "manager");
    db.close();
    /** The next turn in the task, started by a message of `from`'s. */
    const next = async (taskId: string, from: From) => {
      e.commit("message.send", { taskId, text: "Now the front page." }, from);
      // Its session may be one of its own: its tools are called once that is open.
      const given = until(
        e.record,
        (event) => event.kind === "turn.handed" && event.taskId === taskId,
      );
      await e.endTurn(taskId);
      await given;
    };
    /** What the task's latest card says and offers. */
    const card = (taskId: string) => {
      const { prompt, options } = e.record.snapshot(taskId).requests.at(-1)!;
      return { prompt, options };
    };
    return { ...e, next, card };
  }

  it("#3617: neither Allow for this task nor Always allow counts in it: each such turn asks once, for whom, and the owner's own don't", async () => {
    const e = await shared();
    const taskId = await e.working("ada", "Test the site.", OWNERS);
    expect(await e.asksToPress(taskId)).toBe(true);
    expect(e.card(taskId)).toEqual({ prompt: "Ada wants to use this Mac", options: FOR_GOOD });
    for (const always of [false, true]) {
      if (always) e.commit("computer.permission", { botId: "ada", on: true });
      for (const [from, by] of [
        [SAMS, "sam"],
        [KITS, "kit"],
        [SAMS, "sam"],
      ] as const) {
        await e.next(taskId, from);
        expect(await e.asksToPress(taskId)).toBe(true);
        expect(e.card(taskId)).toEqual({
          prompt: `Ada wants to use this Mac for ${by}'s message`,
          options: ONCE,
        });
        // The yes holds for the rest of that turn.
        expect(await e.asksToPress(taskId)).toBe(false);
      }
      await e.next(taskId, OWNERS);
      expect(await e.asksToPress(taskId)).toBe(false);
    }
  });

  it("#3617: in a task the owner's turn starts from a chat someone else wrote in, its card says so and offers a yes for that turn alone", async () => {
    const e = await shared();
    const taskId = await e.working("ada", "Test the site.", SAMS);
    e.commit("computer.permission", { botId: "ada", on: true });
    await e.next(taskId, OWNERS);
    const site = await e.start(await e.callIn(taskId), "Test the site.");
    expect(await e.asksToPress(site)).toBe(true);
    expect(e.card(site)).toEqual({
      prompt: "Ada wants to use this Mac for a chat someone else wrote in",
      options: ONCE,
    });
    expect(await e.asksToPress(site)).toBe(false);
  });

  it("#3617: once the owner's own turn read a chat someone else wrote in, it asks for that turn alone", async () => {
    const e = await shared();
    const kits = await e.working("ada", "Write the front page.", KITS);
    e.commit("computer.permission", { botId: "ada", on: true });
    const taskId = await e.working("ada", "Test the site.", OWNERS);
    expect(await e.asksToPress(taskId)).toBe(false);
    const call = await e.callIn(taskId);
    expect(await call("read_task", { task_id: kits })).toMatchObject({ error: false });
    expect(await e.asksToPress(taskId)).toBe(true);
    expect(e.card(taskId)).toEqual({
      prompt: "Ada wants to use this Mac for a chat someone else wrote in",
      options: ONCE,
    });
    expect(await e.asksToPress(taskId)).toBe(false);
    await e.next(taskId, OWNERS);
    expect(await e.asksToPress(taskId)).toBe(false);
  });

  it("#7298: a check before a new card can't use up the Mac's refusal of Take control", async () => {
    const e = await shared();
    const kits = await e.working("ada", "Write the front page.", KITS);
    e.commit("computer.permission", { botId: "ada", on: true });
    const taskId = await e.working("ada", "Test the site.", OWNERS);
    expect(await e.asksToPress(taskId)).toBe(false);
    const call = await e.callIn(taskId);
    e.mac.fails = true;
    expect((await call("computer", { action: "key", keys: "enter" })).error).toBe(true);
    // From here on it has to ask, and the Mac is checked before that card.
    expect(await call("read_task", { task_id: kits })).toMatchObject({ error: false });
    const up = until(
      e.record,
      ({ kind, taskId: id, payload }) =>
        kind === "request.changed" && id === taskId && payload.status === "open",
    );
    const looking = call("computer", { action: "screenshot" });
    const { turnId, requestId } = (await up).payload;
    expect(e.record.snapshot(taskId).requests.at(-1)?.action).toMatchObject({
      macBlocked: "unknown",
    });
    // The Mac said it once, so it answers the next check as if nothing had been.
    e.mac.fails = false;
    const control = e.endpoint.computer!["computer.control"]!;
    expect(await control({ take: true }, new AbortController().signal)).toEqual({
      refused: "The Mac couldn't confirm that the keys and mouse buttons were released.",
    });
    e.commit("request.answer", { turnId, requestId, answer: { optionId: "decline" } });
    expect((await looking).error).toBe(true);
  });

  it("#6463: the owner's yes for one run ends once that run reads a chat someone else wrote in", async () => {
    const e = await shared();
    const kits = await e.working("ada", "Write the front page.", KITS);
    const taskId = await e.working("ada", "Test the site.", OWNERS);
    expect(await e.asksToPress(taskId, "allow_run")).toBe(true);
    expect(await e.asksToPress(taskId)).toBe(false);
    const call = await e.callIn(taskId);
    expect(await call("read_task", { task_id: kits })).toMatchObject({ error: false });
    expect(await e.asksToPress(taskId)).toBe(true);
    expect(e.card(taskId).options).toEqual(ONCE);
    await e.next(taskId, OWNERS);
    expect(await e.asksToPress(taskId, "allow_run")).toBe(true);
    expect(e.card(taskId).options).toEqual(FOR_GOOD);
  });

  it("#3617: a yes to it allows nothing in the owner's next turn, and a no uses nothing", async () => {
    const e = await shared();
    const taskId = await e.working("ada", "Test the site.", SAMS);
    expect(await e.asksToPress(taskId)).toBe(true);
    expect(e.record.view((state) => state.canUseMac("ada", taskId))).toBe(false);
    await e.next(taskId, OWNERS);
    expect(await e.asksToPress(taskId)).toBe(true);
    expect(e.card(taskId).options).toEqual(FOR_GOOD);

    await e.next(taskId, SAMS);
    const call = await e.callIn(taskId);
    const up = until(
      e.record,
      (event) => event.kind === "request.changed" && event.payload.status === "open",
    );
    const said = call("computer", { action: "key", keys: "cmd+space" });
    const { turnId, requestId } = (await up).payload;
    const answer = (optionId: string) =>
      e.commit("request.answer", { turnId, requestId, answer: { optionId } }).receipt.status;
    // An app from before this still shows Always allow: it isn't an answer here.
    expect(answer("always_allow")).toBe("refused");
    expect(answer("allow_run")).toBe("refused");
    expect(answer("decline")).toBe("accepted");
    expect(await said).toEqual({ text: "Computer use stopped.", error: true });
  });

  it("#3617: a bot on View only asks to see this Mac in it, for that turn alone, and asks again once it has control", async () => {
    const e = await shared();
    e.commit("computer.level", { botId: "ada", level: "view" });
    e.commit("computer.permission", { botId: "ada", on: true });
    const taskId = await e.working("ada", "Test the site.", KITS);
    /** What the card of a look at the Mac says, answered with Allow, or that none came. */
    const looks = async () => {
      const call = await e.callIn(taskId);
      const up = until(
        e.record,
        (event) => event.kind === "request.changed" && event.payload.status === "open",
      );
      const said = call("computer", { action: "screenshot" });
      const asked = await Promise.race([up, said.then(() => undefined)]);
      if (asked !== undefined) {
        const { turnId, requestId } = asked.payload;
        e.commit("request.answer", { turnId, requestId, answer: { optionId: "allow_once" } });
      }
      expect((await said).error).toBe(false);
      return asked && e.card(taskId);
    };
    const see = { prompt: "Ada wants to see this Mac for kit's message", options: ONCE };
    expect(await looks()).toEqual(see);
    expect(await looks()).toBeUndefined();
    e.commit("computer.level", { botId: "ada", level: "control" });
    expect(await e.asksToPress(taskId)).toBe(true);
    expect(e.card(taskId).prompt).toBe("Ada wants to use this Mac for kit's message");
    expect(e.record.view((state) => state.canUseMac("ada", taskId))).toBe(false);
    e.commit("computer.level", { botId: "ada", level: "view" });
    await e.next(taskId, SAMS);
    expect((await looks())?.prompt).toBe("Ada wants to see this Mac for sam's message");
  });

  it("#3617: a bot changes what it may do on this Mac only in a turn that is all the owner's", async () => {
    const e = await shared();
    const viewOnly = () => e.record.view((state) => state.bot("ada")?.macViewOnly);
    const down = { level: "view_only" };
    const up = { level: "view_and_control" };
    const taskId = await e.working("ada", "Look after the Mac.", KITS);
    for (const from of [KITS, SAMS]) {
      if (from === SAMS) await e.next(taskId, SAMS);
      const call = await e.callIn(taskId);
      for (const [level, given] of [
        ["control", down],
        ["view", up],
      ] as const) {
        e.commit("computer.level", { botId: "ada", level });
        const said = await call("set_mac_level", given);
        expect(said.error).toBe(true);
        if (from === KITS) expect(said.text).toBe(MAC_LEVEL_WORDS.onlyTheOwner);
        expect(viewOnly()).toBe(level === "view");
      }
    }
    expect(e.record.snapshot(taskId).requests).toEqual([]);

    e.commit("computer.level", { botId: "ada", level: "control" });
    await e.next(taskId, OWNERS);
    const call = await e.callIn(taskId);
    expect((await call("set_mac_level", down)).error).toBe(false);
    expect(viewOnly()).toBe(true);
    const asked = until(
      e.record,
      (event) => event.kind === "request.changed" && event.payload.status === "open",
    );
    const said = call("set_mac_level", up);
    const { turnId, requestId } = (await asked).payload;
    e.commit("request.answer", { turnId, requestId, answer: { optionId: "give_control" } });
    expect(await said).toEqual({ text: MAC_LEVEL_WORDS.given, error: false });
    expect(viewOnly()).toBe(false);
  });
});
