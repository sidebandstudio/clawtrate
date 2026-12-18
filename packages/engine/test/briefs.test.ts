import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  ScriptedAgent,
  type AgentAdapter,
  type OpenSessionInput,
  type ScriptStep,
} from "@clawtrate/agents";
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
  MAX_BRIEF_ITEM_ACTIONS,
  MAX_BRIEF_ITEM_CHARS,
  MAX_BRIEF_ITEM_SOURCES,
  MAX_BRIEF_LISTED,
  MAX_BRIEF_SECTION_ITEMS,
  MAX_BRIEF_TITLE_CHARS,
  SCHEMA_VERSION,
  TOOLS_RULES,
  type EngineRecord,
  type StoredEvent,
} from "../src/index.ts";
import type { Brief, Message } from "../src/wire/frames.ts";
import {
  BEFORE_LAST_MIGRATION,
  createTask,
  recordPath,
  sendMessage,
  taskIdOf,
  testRecord,
} from "./helpers.ts";
import { manualClock, serve, type Frame } from "./socket.ts";

/** A turn held until the test lets it go, then "Done". */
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

const ALL_READS = [{ kind: "overnight" }, { kind: "questions" }, { kind: "tasks" }];

/**
 * A record with three bots, Ada (the brief's), Bo and Cy, Cy closed to Ada; each session plays the
 * next script queued, and a session with none holds its turn. The tool endpoint is on the
 * engine's server, so a test calls `publish_brief` as the brief run's agent would.
 */
async function engine() {
  const record = testRecord(recordPath(), { newId: randomUUID });
  const root = tempDir("bots-");
  const clock = manualClock();
  clock.advance(10_000);
  const scripts: ScriptStep[][] = [];
  const held: (() => void)[] = [];
  const opening: OpenSessionInput[] = [];
  const contexts: (string | undefined)[] = [];
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    async openSession(input) {
      opening.push(input);
      const agent = new ScriptedAgent({
        turns: [scripts.shift() ?? HOLD, HOLD],
        clock: { sleep: () => new Promise<void>((resolve) => held.push(resolve)) },
      });
      const session = await agent.openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn: (turn) => (contexts.push(turn.context), session.startTurn(turn)),
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  const endpoint = createToolEndpoint({ record, botsRoot: root, home: tempDir("home-"), clock });
  onTestFinished(() => endpoint.close());
  const runner = createTurnRunner({
    record,
    agents: new Map([["codex", adapter]]),
    resolveBot: createBotResolver({ record, botsRoot: root, rules: TOOLS_RULES }),
    live: new Live(),
    clock,
    tools: endpoint,
  });
  onTestFinished(() => runner.close());
  const worker = record.startWorker({
    handlers: { ...botEffectHandlers(record, root), ...runner.handlers },
    now: clock.now,
  });
  const server = await serve(record, { tools: endpoint, clock, readers: endpoint.readers() });
  let n = 0;
  const commit = (kind: string, payload: Frame) =>
    record.commit({ id: `test-${++n}`, kind, payload, at: clock.now() });
  for (const name of ["Ada", "Bo", "Cy"]) commit("bot.create", { name, job: "", agent: "codex" });
  await worker.drain();
  expect(commit("bot.update", { botId: "cy", closedTo: ["ada"] }).receipt.error).toBeNull();
  await worker.drain();

  /** A task of `botId` whose first turn plays `script`, once `settled` takes an event of it. */
  const task = async (
    botId: string,
    text: string,
    script: ScriptStep[],
    settled: (event: StoredEvent) => boolean,
  ) => {
    const taskId = String(commit("task.create", { botId }).events[0]?.taskId);
    scripts.push(script);
    const done = until(record, (event) => event.taskId === taskId && settled(event));
    commit("message.send", { taskId, text });
    await done;
    return taskId;
  };
  const ended = (event: StoredEvent) => event.kind === "turn.ended";

  // Bo's work since the last brief: a reply and a file.
  const build = await task("bo", "Fix the build.", [{ type: "say", pieces: ["Fixed it."] }], ended);
  const reply = record.snapshot(build).messages.find((each) => each.role === "bot")!;
  const sent = commit("file.send", {
    taskId: build,
    name: "notes.md",
    type: "text/plain",
    size: 3,
    hash: "a".repeat(64),
  });
  const fileId = (sent.events[0]?.payload.file as { id: string }).id;
  // A question of Bo's that waits on the person.
  const ask: ScriptStep = {
    type: "ask",
    id: "deploy",
    kind: "question",
    prompt: "Deploy now?",
    options: [
      { id: "yes", label: "Yes" },
      { id: "no", label: "No" },
    ],
  };
  const asking = await task(
    "bo",
    "Get ready to deploy.",
    [ask],
    (event) => event.kind === "request.changed" && event.payload.status === "open",
  );
  const question = { turnId: record.snapshot(asking).turns[0]!.id, id: "deploy" };
  // A task of Bo's whose last run failed.
  const failure = { kind: "other" as const, message: "The disk is full." };
  const failed = await task(
    "bo",
    "Back up the photos.",
    [{ type: "end", outcome: "failed", failure }],
    ended,
  );
  // Cy's work, closed to Ada.
  const secret = await task(
    "cy",
    "Plan the party.",
    [{ type: "say", pieces: ["Planned."] }],
    ended,
  );

  /** Ada's brief routine, run now: its task, and an MCP client of its run's session. */
  const brief = async (reads: Frame[] = ALL_READS) => {
    const made = commit("checkin.create", {
      botId: "ada",
      name: "Morning brief",
      text: "Write my brief.",
      schedule: { kind: "cron", expression: "30 7 * * *", timeZone: "UTC" },
      purpose: "brief",
      reads,
      deliver: { chat: true, phone: false },
    });
    expect(made.receipt.error).toBeNull();
    const checkInId = made.receipt.made[0]!;
    const opened = opening.length;
    const given = contexts.length;
    const began = until(record, (event) => event.kind === "turn.began");
    commit("checkin.run", { checkInId });
    const { taskId } = await began;
    const token = opening[opened]?.toolServer?.bearerToken;
    if (token === undefined) throw new Error("no tool server was given");
    // The turn's input, once the runner has given it.
    await vi.waitFor(() => expect(contexts).toHaveLength(given + 1));
    return {
      checkInId,
      taskId: String(taskId),
      context: contexts.at(-1),
      ...(await client(token)),
    };
  };

  /** An MCP client of the endpoint with `token`, and a call of a tool. */
  const client = async (token: string) => {
    const mcp = new Client({ name: "test", version: "1" });
    const url = new URL(`http://127.0.0.1:${server.port}/mcp`);
    const headers = { Authorization: `Bearer ${token}` };
    await mcp.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
    onTestFinished(() => mcp.close());
    const call = async (args: Frame) => {
      const result = await mcp.callTool({ name: "publish_brief", arguments: args });
      const text = (result.content as { text: string }[])[0]?.text ?? "";
      return { text, error: result.isError === true };
    };
    return { call };
  };

  /** Ada's task with an ordinary turn running, and a client of its session. */
  const ordinary = async () => {
    const taskId = String(commit("task.create", { botId: "ada" }).events[0]?.taskId);
    const opened = opening.length;
    const began = until(record, (event) => event.kind === "turn.began" && event.taskId === taskId);
    commit("message.send", { taskId, text: "Hello" });
    await began;
    return client(String(opening[opened]?.toolServer?.bearerToken));
  };

  const briefs = (taskId: string): Message[] =>
    record.snapshot(taskId).messages.filter((each) => each.brief !== undefined);

  return {
    record,
    commit,
    brief,
    ordinary,
    briefs,
    release: () => held.splice(0).forEach((resolve) => resolve()),
    ids: { build, reply: reply.id, fileId, asking, question, failed, secret },
  };
}

const EMPTY = { needs_you: [], today: [], overnight: [] };

describe("publish_brief", () => {
  it("#3365: tells the run what its brief may read, from bots open to it only, and that every row needs a source", async () => {
    const e = await engine();
    const { context } = await e.brief();
    const { build, reply, fileId, question, failed, secret } = e.ids;
    expect(context).toContain('This run is your brief routine "Morning brief".');
    expect(context).toContain("Every row needs at least one source from the list");
    const listed = JSON.parse(
      context!.slice(
        context!.indexOf("<brief-material>") + 16,
        context!.indexOf("</brief-material>"),
      ),
    );
    expect(listed).toMatchObject({
      overnight: [
        {
          bot: "Bo",
          source: { kind: "task", id: build },
          reply: { source: { kind: "message", id: reply }, text: "Fixed it." },
          files: [{ source: { kind: "file", id: fileId }, name: "notes.md" }],
        },
      ],
      overnight_total: 1,
      questions: [
        {
          bot: "Bo",
          source: { kind: "request", id: "deploy", turn_id: question.turnId },
          prompt: "Deploy now?",
          options: ["Yes", "No"],
        },
      ],
      questions_total: 1,
      tasks: [{ bot: "Bo", source: { kind: "task", id: failed }, failure: "The disk is full." }],
      tasks_total: 1,
    });
    // Cy is closed to Ada: nothing of Cy's is listed.
    expect(context).not.toContain(secret);
    expect(context).not.toContain("Cy");
  });

  it("#3365: stores the brief as the bot's reply, its text a whole markdown brief with numbered sources and its structure in brief, the read summary counted by the engine", async () => {
    const e = await engine();
    const run = await e.brief();
    const { build, reply, fileId, question, failed } = e.ids;
    const answer = await run.call({
      title: "Your morning",
      needs_you: [
        {
          text: "Bo asks whether to deploy now.",
          sources: [{ kind: "request", id: question.id, turn_id: question.turnId }],
          answers: [{ turn_id: question.turnId, id: question.id }],
        },
        { text: "Backing up the photos failed.", sources: [{ kind: "task", id: failed }] },
      ],
      today: [],
      overnight: [
        {
          text: "Bo fixed the build and wrote notes. I read 99 emails.",
          sources: [
            { kind: "task", id: build },
            { kind: "message", id: reply },
            { kind: "file", id: fileId },
          ],
        },
      ],
    });
    expect(answer).toEqual({
      text: "Published the brief as your reply in this task. End your turn without repeating it.",
      error: false,
    });
    const [message, ...more] = e.briefs(run.taskId);
    expect(more).toEqual([]);
    const titleOf = (taskId: string) => e.record.snapshot(taskId).task?.title;
    expect(message).toMatchObject({ role: "bot", status: "whole" });
    const brief = message!.brief as Brief;
    expect(brief).toEqual({
      checkInId: run.checkInId,
      title: "Your morning",
      sections: {
        needsYou: [
          {
            text: "Bo asks whether to deploy now.",
            sources: [
              {
                kind: "request",
                turnId: question.turnId,
                requestId: "deploy",
                taskId: e.ids.asking,
                botId: "bo",
              },
            ],
            actions: [
              {
                kind: "answer",
                turnId: question.turnId,
                requestId: "deploy",
                taskId: e.ids.asking,
              },
            ],
          },
          {
            text: "Backing up the photos failed.",
            sources: [{ kind: "task", taskId: failed, botId: "bo" }],
          },
        ],
        today: [],
        overnight: [
          {
            text: "Bo fixed the build and wrote notes. I read 99 emails.",
            sources: [
              { kind: "task", taskId: build, botId: "bo" },
              { kind: "message", messageId: reply, taskId: build, botId: "bo" },
              { kind: "file", fileId, taskId: build, botId: "bo" },
            ],
          },
        ],
      },
      // Counted from the record: Bo's one task with work, its one question and its one failed
      // task. Cy's work is closed to Ada and not counted; the bot's own words count for nothing.
      read: { since: brief.read.since, bots: 1, overnight: 1, questions: 1, tasks: 1 },
    });
    expect(message!.text).toBe(
      [
        "# Your morning",
        "## Needs you",
        "- Bo asks whether to deploy now. [1]\n- Backing up the photos failed. [2]",
        "## Overnight",
        "- Bo fixed the build and wrote notes. I read 99 emails. [3, 4, 5]",
        "*Read the work of 1 bot: 1 task with work since the last brief, 1 question waiting on you, 1 task whose last run failed.*",
        "**Sources**",
        [
          `1. Bo's question in “${titleOf(e.ids.asking)}”: “Deploy now?”`,
          `2. Bo's task “${titleOf(failed)}”`,
          `3. Bo's task “${titleOf(build)}”`,
          `4. A message in Bo's task “${titleOf(build)}”`,
          `5. The file “notes.md” in Bo's task “${titleOf(build)}”`,
        ].join("\n"),
      ].join("\n\n"),
    );
    // One brief a run.
    expect(await run.call({ title: "Again", ...EMPTY })).toEqual({
      text: "This run has already published its brief.",
      error: true,
    });
  });

  it("#3365: says nothing needs the person when nothing does, and counts what it read all the same", async () => {
    const e = await engine();
    const run = await e.brief([{ kind: "overnight" }]);
    expect((await run.call({ title: "Quiet night", ...EMPTY })).error).toBe(false);
    const [message] = e.briefs(run.taskId);
    expect(message!.brief?.read).toMatchObject({ bots: 1, overnight: 1 });
    expect(message!.brief?.read).not.toHaveProperty("questions");
    expect(message!.text).toBe(
      "# Quiet night\n\n## Needs you\n\nNothing needs you.\n\n*Read the work of 1 bot: 1 task with work since the last brief.*",
    );
  });

  it("#3365: refuses a reference of each kind that does not check out, a bot closed to the brief's or an archived task, and stores nothing", async () => {
    const e = await engine();
    const run = await e.brief();
    const row = (source: Frame) => ({
      title: "Brief",
      ...EMPTY,
      overnight: [{ text: "Something.", sources: [source] }],
    });
    const refused = async (source: Frame) => {
      const answer = await run.call(row(source));
      expect(answer.error).toBe(true);
      return answer.text;
    };
    expect(await refused({ kind: "task", id: "nope" })).toBe(
      "No task nope is one this brief may read.",
    );
    expect(await refused({ kind: "message", id: "nope" })).toBe(
      "No message nope is one this brief may read.",
    );
    expect(await refused({ kind: "request", id: "nope", turn_id: e.ids.question.turnId })).toBe(
      "No question nope is one this brief may read.",
    );
    expect(await refused({ kind: "request", id: e.ids.question.id })).toBe(
      "No question deploy is one this brief may read.",
    );
    expect(await refused({ kind: "file", id: "nope" })).toBe(
      "No file nope is one this brief may read.",
    );
    // Cy's task is there, but Cy is closed to Ada: refused as one that isn't.
    expect(await refused({ kind: "task", id: e.ids.secret })).toBe(
      `No task ${e.ids.secret} is one this brief may read.`,
    );
    const cyReply = e.record.snapshot(e.ids.secret).messages.find((each) => each.role === "bot")!;
    expect(await refused({ kind: "message", id: cyReply.id })).toBe(
      `No message ${cyReply.id} is one this brief may read.`,
    );
    // A task archived since it was listed: refused as one that isn't.
    expect(e.commit("task.archive", { taskId: e.ids.failed }).receipt.error).toBeNull();
    expect(await refused({ kind: "task", id: e.ids.failed })).toBe(
      `No task ${e.ids.failed} is one this brief may read.`,
    );
    expect(e.briefs(run.taskId)).toEqual([]);
  });

  it("#3365: refuses a row with no source, an answer outside needs you or to a question it doesn't name, and a question no longer waiting", async () => {
    const e = await engine();
    const run = await e.brief();
    const { question, failed } = e.ids;
    const request = { kind: "request", id: question.id, turn_id: question.turnId };
    const answers = [{ turn_id: question.turnId, id: question.id }];
    expect(
      await run.call({
        title: "Brief",
        ...EMPTY,
        today: [{ text: "Lunch at noon.", sources: [] }],
      }),
    ).toEqual({
      text: "Every row of a brief needs at least one source. “Lunch at noon.” has none.",
      error: true,
    });
    expect(
      await run.call({
        title: "Brief",
        ...EMPTY,
        overnight: [{ text: "Bo asked.", sources: [request], answers }],
      }),
    ).toEqual({ text: "Only a row of needs you answers a question.", error: true });
    expect(
      await run.call({
        title: "Brief",
        ...EMPTY,
        needs_you: [{ text: "It failed.", sources: [{ kind: "task", id: failed }], answers }],
      }),
    ).toEqual({ text: "A row answers only a question it names as a source.", error: true });
    // Answered meanwhile, the question no longer waits on the person.
    expect(
      e.commit("request.answer", {
        turnId: question.turnId,
        requestId: question.id,
        answer: { optionId: "yes" },
      }).receipt.error,
    ).toBeNull();
    expect(
      await run.call({
        title: "Brief",
        ...EMPTY,
        needs_you: [{ text: "Deploy?", sources: [request] }],
      }),
    ).toEqual({
      text: "The question deploy no longer waits on the person.",
      error: true,
    });
    expect(e.briefs(run.taskId)).toEqual([]);
  });

  it("#3365: takes a source only of a kind its routine reads", async () => {
    const e = await engine();
    const run = await e.brief([{ kind: "questions" }]);
    const row = (source: Frame) => ({
      title: "Brief",
      ...EMPTY,
      needs_you: [{ text: "Something.", sources: [source] }],
    });
    expect(await run.call(row({ kind: "task", id: e.ids.failed }))).toEqual({
      text: "This brief reads no tasks.",
      error: true,
    });
    expect(await run.call(row({ kind: "message", id: e.ids.reply }))).toEqual({
      text: "This brief reads no messages: only overnight work has them.",
      error: true,
    });
    expect(await run.call(row({ kind: "file", id: e.ids.fileId }))).toEqual({
      text: "This brief reads no files: only overnight work has them.",
      error: true,
    });
    const request = { kind: "request", id: e.ids.question.id, turn_id: e.ids.question.turnId };
    expect((await run.call(row(request))).error).toBe(false);
    expect(e.briefs(run.taskId)[0]?.brief?.read).toEqual({
      since: expect.any(Number),
      bots: 1,
      questions: 1,
    });
  });

  it("#3365: publishes nothing outside a brief routine's run", async () => {
    const e = await engine();
    const { call } = await e.ordinary();
    expect(await call({ title: "Brief", ...EMPTY })).toEqual({
      text: "Only a run of a brief routine publishes a brief.",
      error: true,
    });
  });

  it("#3365: holds a brief to its bounds", async () => {
    expect({
      MAX_BRIEF_TITLE_CHARS,
      MAX_BRIEF_SECTION_ITEMS,
      MAX_BRIEF_ITEM_CHARS,
      MAX_BRIEF_ITEM_SOURCES,
      MAX_BRIEF_ITEM_ACTIONS,
      MAX_BRIEF_LISTED,
    }).toEqual({
      MAX_BRIEF_TITLE_CHARS: 120,
      MAX_BRIEF_SECTION_ITEMS: 8,
      MAX_BRIEF_ITEM_CHARS: 500,
      MAX_BRIEF_ITEM_SOURCES: 5,
      MAX_BRIEF_ITEM_ACTIONS: 2,
      MAX_BRIEF_LISTED: 20,
    });
    const e = await engine();
    const run = await e.brief();
    const source = { kind: "task", id: e.ids.failed };
    const row = { text: "Something.", sources: [source] };
    const over = [
      { title: "x".repeat(MAX_BRIEF_TITLE_CHARS + 1), ...EMPTY },
      { title: "Brief", ...EMPTY, today: Array(MAX_BRIEF_SECTION_ITEMS + 1).fill(row) },
      { title: "Brief", ...EMPTY, today: [{ ...row, text: "x".repeat(MAX_BRIEF_ITEM_CHARS + 1) }] },
      {
        title: "Brief",
        ...EMPTY,
        today: [{ ...row, sources: Array(MAX_BRIEF_ITEM_SOURCES + 1).fill(source) }],
      },
    ];
    for (const args of over) expect((await run.call(args)).error).toBe(true);
    expect(e.briefs(run.taskId)).toEqual([]);
    // At the bounds, it is taken.
    const most = {
      title: "x".repeat(MAX_BRIEF_TITLE_CHARS),
      ...EMPTY,
      today: Array(MAX_BRIEF_SECTION_ITEMS).fill({
        text: "x".repeat(MAX_BRIEF_ITEM_CHARS),
        sources: Array(MAX_BRIEF_ITEM_SOURCES).fill(source),
      }),
    };
    expect((await run.call(most)).error).toBe(false);
    expect(e.briefs(run.taskId)[0]?.brief?.sections.today).toHaveLength(MAX_BRIEF_SECTION_ITEMS);
  });

  it("#3365: a record from the release before opens with its messages as they were, and none of them a brief", () => {
    const path = recordPath();
    const first = testRecord(path);
    const taskId = taskIdOf(createTask(first));
    expect(sendMessage(first, taskId, "send-1").receipt.error).toBeNull();
    first.close();
    const db = new DatabaseSync(path);
    db.exec(
      `${BEFORE_LAST_MIGRATION} UPDATE meta SET value = '${SCHEMA_VERSION - 1}' WHERE key = 'schema_version';`,
    );
    db.close();
    const again = testRecord(path);
    const [message] = again.snapshot(taskId).messages;
    expect(message).toMatchObject({ role: "person", text: "Hello" });
    expect(message).not.toHaveProperty("brief");
  });
});
