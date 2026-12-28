import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ENGINE_TICKET,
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
  createCheckInScheduler,
  createToolEndpoint,
  createTurnRunner,
  fireCommandId,
  Live,
  MAX_BRIEF_ITEM_ACTIONS,
  MAX_BRIEF_ITEM_CHARS,
  MAX_BRIEF_ITEM_SOURCES,
  MAX_BRIEF_LISTED,
  MAX_BRIEF_SECTION_ITEMS,
  MAX_BRIEF_TITLE_CHARS,
  MAX_TOOL_RESULT_CHARS,
  TOOLS_RULES,
  type EngineRecord,
  type StoredEvent,
} from "../src/index.ts";
import type { Brief, BriefSummary, Message } from "../src/wire/frames.ts";
import { readLine } from "../src/briefs/commands.ts";
import { handBrief } from "../src/briefs/state.ts";
import { pushKindOf } from "../src/devices/push.ts";
import { RECORD } from "../src/record-copy.ts";
import {
  backFromNewer,
  clearAttempt,
  markOpened,
  OPENED_KEY,
  openForStart,
  takeHomeLock,
} from "../src/record-switch.ts";
import {
  EMPTY_BRIEF_MIGRATION,
  migrateTo,
  openDatabase,
  RecordTooNewError,
  SCHEMA_VERSION,
} from "../src/schema.ts";
import {
  BEFORE_HANDOFFS_WITHOUT_ROUTINE,
  BEFORE_PUBLISHED_BRIEFS,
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

/** A turn that finishes with no words. */
const NO_WORDS: ScriptStep[] = [{ type: "end", outcome: "finished" }];

const DAY = 24 * 60 * 60 * 1000;

const until = (record: EngineRecord, match: (event: StoredEvent) => boolean) =>
  new Promise<StoredEvent>((resolve) => {
    const stop = record.subscribe((event) => {
      if (!match(event)) return;
      stop();
      resolve(event);
    });
  });

const ALL_READS = [{ kind: "overnight" }, { kind: "questions" }, { kind: "tasks" }];
const EMPTY = { needs_you: [], today: [], overnight: [] };
const ended = (event: StoredEvent) => event.kind === "turn.ended";
const opened = (event: StoredEvent) =>
  event.kind === "request.changed" && event.payload.status === "open";

/** What a brief's run was handed, as its message lists it. */
type Listed = {
  overnight?: { source: Frame; reply?: { source: Frame; text: string }; files: Frame[] }[];
  overnight_total?: number;
  questions?: { source: Frame; prompt: string }[];
  questions_total?: number;
  tasks?: { source: Frame; why: string }[];
  tasks_total?: number;
  routines?: { bot: string; name: string; source: Frame; due: string }[];
  routines_total?: number;
};

// The tool server guards the outer marks too. Match only the delimiters on their own lines,
// leaving any guarded marks inside the JSON untouched.
const listedIn = (context: string | undefined): Listed => {
  const json = /[<‹]brief-material>\n([\s\S]*?)\n[<‹]\/brief-material>/.exec(context ?? "")?.[1];
  return json === undefined ? {} : (JSON.parse(json) as Listed);
};

/**
 * A record with three bots, Ada (the brief's), Bo and Cy, Cy closed to Ada; each session plays the
 * turns queued for it, then turns that finish with no words; `HOLD` holds a turn for good. The tool endpoint is on the
 * engine's server, so a test calls `publish_brief` as the brief run's agent would.
 */
async function engine() {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const root = tempDir("bots-");
  const clock = manualClock();
  clock.advance(10_000);
  const sessions: ScriptStep[][][] = [];
  const held: (() => void)[] = [];
  // The next session waits, once it has been asked to open, until the test lets it.
  let gate: { opening: () => void; resume: Promise<void> } | undefined;
  const holdNext = () => {
    let opening = () => {};
    let release = () => {};
    const opened = new Promise<void>((resolve) => (opening = resolve));
    gate = { opening, resume: new Promise<void>((resolve) => (release = resolve)) };
    return { opened, release };
  };
  const opening: OpenSessionInput[] = [];
  const contexts: (string | undefined)[] = [];
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    async openSession(input) {
      opening.push(input);
      if (gate !== undefined) {
        const waiting = gate;
        gate = undefined;
        waiting.opening();
        await waiting.resume;
      }
      // Past the turns queued for it, each turn of the session finishes with no words.
      const agent = new ScriptedAgent({
        turns: [...(sessions.shift() ?? [HOLD]), NO_WORDS, NO_WORDS, NO_WORDS],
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
  const resolve = createBotResolver({ record, botsRoot: root, rules: TOOLS_RULES });
  const resolveBot = Object.assign(vi.fn(resolve), resolve);
  const runner = createTurnRunner({
    record,
    agents: new Map([["codex", adapter]]),
    resolveBot,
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

  /** Sends `text` in `taskId`, its turn playing what the session was queued, until `settled`. */
  const send = async (taskId: string, text: string, settled: (event: StoredEvent) => boolean) => {
    const done = until(record, (event) => event.taskId === taskId && settled(event));
    commit("message.send", { taskId, text });
    await done;
  };
  /** A task of `botId` whose turns play `turns`, its first once `settled` takes an event of it. */
  const task = async (
    botId: string,
    text: string,
    turns: ScriptStep[][],
    settled: (event: StoredEvent) => boolean,
  ) => {
    const taskId = String(commit("task.create", { botId }).events[0]?.taskId);
    sessions.push(turns);
    await send(taskId, text, settled);
    return taskId;
  };

  // Bo's work since the last brief: a reply and a file.
  const build = await task(
    "bo",
    "Fix the build.",
    [[{ type: "say", pieces: ["Fixed it."] }]],
    ended,
  );
  const said = record.snapshot(build).messages;
  const reply = said.find((each) => each.role === "bot")!;
  const asked = said.find((each) => each.role === "person")!;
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
  const asking = await task("bo", "Get ready to deploy.", [[ask]], opened);
  const question = { turnId: record.snapshot(asking).turns[0]!.id, id: "deploy" };
  // An approval of Bo's that waits on the person: its task needs them.
  const approve: ScriptStep = {
    type: "ask",
    id: "merge",
    kind: "approval",
    prompt: "Merge the branch?",
    options: [
      { id: "accept", label: "Allow" },
      { id: "decline", label: "Decline" },
    ],
  };
  const approving = await task("bo", "Merge when ready.", [[approve]], opened);
  const approval = { turnId: record.snapshot(approving).turns[0]!.id, id: "merge" };
  // A task of Bo's whose last run failed, and still shows it.
  const failure = { kind: "other" as const, message: "The disk is full." };
  const failed = await task(
    "bo",
    "Back up the photos.",
    [[{ type: "end", outcome: "failed", failure }]],
    ended,
  );
  // Cy's work, closed to Ada.
  const secret = await task(
    "cy",
    "Plan the party.",
    [[{ type: "say", pieces: ["Planned."] }]],
    ended,
  );

  /** Runs routine `checkInId` now: its task, what it was told, and an MCP client of its session. */
  const run = async (checkInId: string, turns: ScriptStep[][] = [HOLD]) => {
    const before = opening.length;
    const given = contexts.length;
    const began = until(record, (event) => event.kind === "turn.began");
    sessions.push(turns);
    commit("checkin.run", { checkInId });
    const { taskId } = await began;
    const token = opening[before]?.toolServer?.bearerToken;
    if (token === undefined) throw new Error("no tool server was given");
    // The turn's input, once the runner has given it.
    await vi.waitFor(() => expect(contexts).toHaveLength(given + 1));
    const context = contexts.at(-1);
    return {
      checkInId,
      taskId: String(taskId),
      turnId: String(record.snapshot(String(taskId)).turns.at(-1)?.id),
      session: opening[before]!,
      context,
      listed: listedIn(context),
      ...(await client(token)),
    };
  };

  /** A routine of Ada's, a brief reading `reads` unless `plain`. */
  const routine = (reads: Frame[] | "plain", target = "new-task", taskId?: string) => {
    const made = commit("checkin.create", {
      botId: "ada",
      name: "Morning brief",
      text: "Write my brief.",
      target,
      ...(taskId && { taskId }),
      schedule: { kind: "cron", expression: "30 7 * * *", timeZone: "UTC" },
      ...(reads === "plain"
        ? {}
        : { purpose: "brief", reads, deliver: { chat: true, phone: false } }),
    });
    expect(made.receipt.error).toBeNull();
    return made.receipt.made[0]!;
  };

  /** Ada's brief routine, run now. */
  const brief = (reads: Frame[] = ALL_READS) => run(routine(reads));

  /** An MCP client of the endpoint with `token`, and a call of `publish_brief`. */
  const client = async (token: string) => {
    const mcp = new Client({ name: "test", version: "1" });
    const url = new URL(`http://127.0.0.1:${server.port}/mcp`);
    const headers = { Authorization: `Bearer ${token}` };
    await mcp.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
    onTestFinished(() => mcp.close());
    // With `ticket`, the call carries the engine's ticket for a call of one turn's.
    const callTool = async (name: string, args: Frame, ticket?: string) => {
      const result = await mcp.callTool({
        name,
        arguments: args,
        ...(ticket === undefined ? {} : { _meta: { [ENGINE_TICKET]: ticket } }),
      });
      const text = (result.content as { text: string }[])[0]?.text ?? "";
      return { text, error: result.isError === true };
    };
    const call = (args: Frame, ticket?: string) => callTool("publish_brief", args, ticket);
    /** A call of `start_brief`: its text, and the list it hands, as a brief's run is told it. */
    const start = async (ticket?: string) => {
      const result = await callTool("start_brief", {}, ticket);
      return { ...result, listed: listedIn(result.text) };
    };
    return { call, start };
  };

  /** Ada's task with an ordinary turn running, and a client of its session. */
  const ordinary = async () => (await askFor()).client;

  /**
   * A task of `botId` (`taskId`, else a new one) with an ordinary turn running, as a person's
   * "Write me a brief." starts one: its ids, its session and a client of it.
   */
  const askFor = async (botId = "ada", taskId?: string, turns: ScriptStep[][] = [HOLD]) => {
    const task = taskId ?? String(commit("task.create", { botId }).events[0]?.taskId);
    const before = opening.length;
    const began = until(record, (event) => event.kind === "turn.began" && event.taskId === task);
    sessions.push(turns);
    commit("message.send", { taskId: task, text: "Write me a brief." });
    await began;
    const session = opening[before]!;
    return {
      taskId: task,
      turnId: String(record.snapshot(task).turns.at(-1)?.id),
      session,
      client: await client(String(session.toolServer?.bearerToken)),
    };
  };

  const briefs = (taskId: string): Message[] =>
    record.snapshot(taskId).messages.filter((each) => each.brief !== undefined);

  return {
    record,
    path,
    resolveBot,
    scheduled: { prepare: worker.prepare, prepareBrief: runner.prepareBrief },
    clock,
    commit,
    task,
    send,
    sessions,
    held,
    holdNext,
    contexts,
    routine,
    run,
    brief,
    ordinary,
    askFor,
    briefs,
    ids: {
      build,
      reply: reply.id,
      asked: asked.id,
      fileId,
      asking,
      question,
      approving,
      approval,
      failed,
      secret,
    },
  };
}

/** One row in `section` resting on `source`. */
const row = (source: Frame, section = "overnight") => ({
  title: "Brief",
  ...EMPTY,
  [section]: [{ text: "Something.", sources: [source] }],
});

async function publishScheduled(
  e: Awaited<ReturnType<typeof engine>>,
  taskId: string,
  source?: { kind: "routine" | "task"; id: string },
  phone = true,
) {
  const turnId = e.record.snapshot(taskId).turns.at(-1)!.id;
  const rows = source ? [{ text: "Update", sources: [source] }] : [];
  const published = e.commit("brief.publish", {
    botId: "ada",
    taskId,
    turnId,
    title: "Brief",
    sections: {
      needsYou: [],
      today: source?.kind === "routine" ? rows : [],
      overnight: source?.kind === "task" ? rows : [],
    },
  });
  expect(published.receipt.error).toBeNull();
  const done = until(e.record, (event) => ended(event) && event.payload.turnId === turnId);
  e.held.shift()!();
  const event = await done;
  expect(e.record.view((state) => pushKindOf(event, state))).toBe(phone ? "routine" : undefined);
}

it.each([false, true])(
  "#5962: scheduled morning briefs with skipEmpty set to %s preserve news and Run now",
  async (skipEmpty) => {
    const e = await engine();
    const { record, clock } = e;
    const scheduler = createCheckInScheduler({ record, clock, briefs: e.scheduled });
    clock.jump(2 * DAY);
    const made = e.commit("checkin.create", {
      botId: "ada",
      name: "Morning brief",
      text: "Write my brief.",
      target: "one-task",
      schedule: { kind: "cron", expression: "30 7 * * *", timeZone: "UTC" },
      purpose: "brief",
      reads: [{ kind: "overnight" }],
      deliver: { chat: true, phone: true, ...(skipEmpty && { skipEmpty }) },
    });
    expect(made.receipt.error).toBeNull();
    const checkInId = made.receipt.made[0]!;
    const routine = () => record.view((state) => state.checkIn(checkInId)!);
    e.sessions.push(Array<ScriptStep[]>(7).fill([{ type: "pause", ms: 1 }, ...NO_WORDS]));
    const fire = async (work?: string, manual = false) => {
      const events: StoredEvent[] = [];
      const stop = record.subscribe((event) => events.push(event));
      const before = e.contexts.length;
      const { nextRunAt, lastRunAt } = routine();
      const due = nextRunAt!;
      const skip = skipEmpty && !manual && !work && lastRunAt !== null;
      if (manual) {
        expect(e.commit("checkin.run", { checkInId }).receipt.error).toBeNull();
      } else {
        clock.jump(due - clock.now());
        const ran = until(record, (event) => event.kind === "checkin.ran");
        scheduler.tick();
        await ran;
        expect(scheduler.lastError).toBeUndefined();
      }
      expect(routine().nextRunAt).toBe(manual ? due : due + DAY);
      const pushes = () =>
        record.view((state) => events.map((event) => pushKindOf(event, state)).filter(Boolean));
      if (skip) {
        stop();
        const run = {
          id: expect.any(String),
          checkInId,
          slot: due,
          status: "skipped-empty",
          reason: "No updates.",
          turnId: null,
          taskId: null,
        };
        expect(events).toMatchObject([{ kind: "checkin.ran", payload: { checkInId, run } }]);
        expect(record.readers()["checkin.runs"]?.({ checkInId, limit: 1 })).toMatchObject({
          value: { runs: [{ ...run, firedAt: due, turn: null }] },
        });
        expect(routine()).toMatchObject({ lastRunAt: due, lastStatus: "skipped-empty" });
        expect(e.contexts.length).toBe(before);
        expect(pushes()).toEqual([]);
        return;
      }
      await vi.waitFor(() => expect(e.held).toHaveLength(1));
      expect(e.contexts.length - before).toBe(1);
      const listed = listedIn(e.contexts.at(-1));
      expect(listed.overnight?.map((item) => item.source.id)).toEqual(work ? [work] : []);
      await publishScheduled(e, routine().taskId!, work ? { kind: "task", id: work } : undefined);
      stop();
      expect(events.filter((event) => event.kind === "message.sent")).toHaveLength(1);
      expect(events.filter((event) => event.kind === "bot.message")).toHaveLength(1);
      expect(pushes()).toEqual(["routine"]);
    };
    await fire();
    await fire();
    clock.jump(1000);
    await fire(await e.task("bo", "Build.", [NO_WORDS], ended));
    await fire();
    clock.jump(1000);
    await e.task("cy", "Closed work.", [NO_WORDS], ended);
    await fire();
    clock.jump(1000);
    await fire(await e.task("bo", "Ship.", [NO_WORDS], ended));
    clock.jump(1000);
    await fire(undefined, true);
  },
);

describe("publish_brief", () => {
  it("#3365: tells the run what its brief may read, from bots open to it only, and that every row needs a source", async () => {
    const e = await engine();
    const { context, listed } = await e.brief();
    const { build, reply, fileId, question, approving, failed, secret } = e.ids;
    expect(context).toContain('This run is your brief routine "Morning brief".');
    expect(context).toContain("Every row needs at least one source from the list");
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
      tasks: expect.arrayContaining([
        {
          bot: "Bo",
          title: expect.any(String),
          source: { kind: "task", id: approving },
          why: "approval",
          prompt: "Merge the branch?",
        },
        {
          bot: "Bo",
          title: expect.any(String),
          source: { kind: "task", id: failed },
          why: "failed",
          failure: "The disk is full.",
        },
      ]),
      tasks_total: 2,
    });
    // An approval is the task that waits on it, never a question to answer.
    expect(JSON.stringify(listed.questions)).not.toContain("merge");
    // Cy is closed to Ada: nothing of Cy's is listed.
    expect(context).not.toContain(secret);
    expect(context).not.toContain("Cy");
  });

  it("#3365: stores the brief as the bot's reply, its text a whole markdown brief with numbered sources and its structure in brief, the read summary what the run was handed", async () => {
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
      // What the run was handed: Bo's one task with work, its one question, and its two tasks that
      // need the person. Cy's work is closed to Ada; the bot's own words count for nothing.
      read: {
        since: brief.read.since,
        bots: 1,
        overnight: { handed: 1, total: 1 },
        questions: { handed: 1, total: 1 },
        approvals: { handed: 1, total: 1 },
        failed: { handed: 1, total: 1 },
      },
    });
    expect(message!.text).toBe(
      [
        "# Your morning",
        "## Needs you",
        "- Bo asks whether to deploy now. [1]\n- Backing up the photos failed. [2]",
        "## Overnight",
        "- Bo fixed the build and wrote notes. I read 99 emails. [3, 4, 5]",
        "Read 1 bot's work since the last brief: 1 task, 1 question waiting, 1 approval waiting and 1 failed task.",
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

  it("#3365: says nothing needs the person when nothing does, and counts what it was handed all the same", async () => {
    const e = await engine();
    const run = await e.brief([{ kind: "overnight" }]);
    expect((await run.call({ title: "Quiet night", ...EMPTY })).error).toBe(false);
    const [message] = e.briefs(run.taskId);
    expect(message!.brief?.read).toEqual({
      since: expect.any(Number),
      bots: 1,
      overnight: { handed: 1, total: 1 },
    });
    expect(message!.text).toBe(
      "# Quiet night\n\n## Needs you\n\nNothing needs you.\n\nRead 1 bot's work since the last brief: 1 task.",
    );
  });

  it("#3365: a brief that reads only routines says it read nothing, in words that are true", async () => {
    const e = await engine();
    const run = await e.brief([{ kind: "routines" }]);
    expect((await run.call({ title: "Routines", ...EMPTY })).error).toBe(false);
    const [message] = e.briefs(run.taskId);
    expect(message!.brief?.read).toEqual({
      since: expect.any(Number),
      bots: 0,
      routines: { handed: 0, total: 0 },
    });
    expect(message!.text).toBe("# Routines\n\n## Needs you\n\nNothing needs you.\n\nRead nothing.");
  });

  it("#3365: lists the routines due today and a row of Today cites one through the tool, the read line counting their bots", async () => {
    const e = await engine();
    const make = (botId: string, name: string, expression: string) =>
      e.commit("checkin.create", {
        botId,
        name,
        text: "Go.",
        schedule: { kind: "cron", expression, timeZone: "UTC" },
      }).receipt.made[0]!;
    const standup = make("bo", "Standup", "0 9 * * *");
    const water = make("ada", "Water the plants", "0 15 * * *");
    const party = make("cy", "Party", "0 11 * * *");
    const run = await e.brief([{ kind: "overnight" }, { kind: "routines" }]);
    expect(run.listed.routines).toEqual([
      {
        bot: "Bo",
        name: "Standup",
        source: { kind: "routine", id: standup },
        due: "1970-01-01 09:00 (UTC)",
      },
      {
        bot: "Ada",
        name: "Water the plants",
        source: { kind: "routine", id: water },
        due: "1970-01-01 15:00 (UTC)",
      },
    ]);
    expect(run.listed.routines_total).toBe(2);
    expect(run.context).not.toContain(party);
    expect(await run.call(row({ kind: "routine", id: party }, "today"))).toEqual({
      text: `The routine ${party} was not handed to this run.`,
      error: true,
    });
    expect((await run.call(row({ kind: "routine", id: standup }, "today"))).error).toBe(false);
    const [message] = e.briefs(run.taskId);
    expect(message!.brief?.sections.today[0]?.sources).toEqual([
      { kind: "routine", checkInId: standup, botId: "bo", at: Date.parse("1970-01-01T09:00:00Z") },
    ]);
    expect(message!.text).toContain(
      "Read 2 bots' work since the last brief: 1 task and 2 routines due today.",
    );
    expect(message!.text).toContain("1. Bo's routine “Standup”, due 1970-01-01 09:00 (UTC)");
  });

  it("#3365: a tasks-only brief refuses a task it was not handed, the successful build", async () => {
    const e = await engine();
    const run = await e.brief([{ kind: "tasks" }]);
    expect(await run.call(row({ kind: "task", id: e.ids.build }, "needs_you"))).toEqual({
      text: `The task ${e.ids.build} was not handed to this run.`,
      error: true,
    });
    expect(e.briefs(run.taskId)).toEqual([]);
  });

  it("#3365: an overnight brief refuses the person's own message, which it was not handed", async () => {
    const e = await engine();
    const run = await e.brief([{ kind: "overnight" }]);
    expect(await run.call(row({ kind: "message", id: e.ids.asked }))).toEqual({
      text: `The message ${e.ids.asked} was not handed to this run.`,
      error: true,
    });
    expect(e.briefs(run.taskId)).toEqual([]);
  });

  it("#3365: two days on, an old reply and an old file are not handed and are refused, and the summary says so", async () => {
    const e = await engine();
    e.clock.advance(2 * DAY);
    const run = await e.brief([{ kind: "overnight" }]);
    expect(run.listed.overnight).toEqual([]);
    expect(await run.call(row({ kind: "message", id: e.ids.reply }))).toEqual({
      text: `The message ${e.ids.reply} was not handed to this run.`,
      error: true,
    });
    expect(await run.call(row({ kind: "file", id: e.ids.fileId }))).toEqual({
      text: `The file ${e.ids.fileId} was not handed to this run.`,
      error: true,
    });
    expect((await run.call({ title: "Quiet", ...EMPTY })).error).toBe(false);
    const [quiet] = e.briefs(run.taskId);
    expect(quiet?.brief?.read).toEqual({
      since: expect.any(Number),
      bots: 0,
      overnight: { handed: 0, total: 0 },
    });
    expect(quiet?.text).toContain("\n\nRead nothing.");
  });

  it("#3365: work that finishes after the run was handed its list changes neither what it may cite nor its summary", async () => {
    const e = await engine();
    const run = await e.brief([{ kind: "overnight" }]);
    const later = await e.task(
      "bo",
      "Sweep the porch.",
      [[{ type: "say", pieces: ["Swept."] }]],
      ended,
    );
    expect(await run.call(row({ kind: "task", id: later }))).toEqual({
      text: `The task ${later} was not handed to this run.`,
      error: true,
    });
    expect((await run.call({ title: "Quiet", ...EMPTY })).error).toBe(false);
    expect(e.briefs(run.taskId)[0]?.brief?.read).toMatchObject({
      bots: 1,
      overnight: { handed: 1, total: 1 },
    });
  });

  it("#3365: a routine changed to read more while its run goes on never widens what that run may cite", async () => {
    const e = await engine();
    const run = await e.brief([{ kind: "questions" }]);
    expect(
      e.commit("checkin.update", { checkInId: run.checkInId, reads: [{ kind: "overnight" }] })
        .receipt.error,
    ).toBeNull();
    expect(await run.call(row({ kind: "task", id: e.ids.build }))).toEqual({
      text: `The task ${e.ids.build} was not handed to this run.`,
      error: true,
    });
    expect(e.briefs(run.taskId)).toEqual([]);
  });

  it("#3365: a plain routine made a brief while its ordinary run goes on cannot publish from that run", async () => {
    const e = await engine();
    const run = await e.run(e.routine("plain"));
    expect(run.context ?? "").not.toContain("<brief-material>");
    expect(
      e.commit("checkin.update", {
        checkInId: run.checkInId,
        purpose: "brief",
        reads: ALL_READS,
        deliver: { chat: true, phone: false },
      }).receipt.error,
    ).toBeNull();
    expect(await run.call({ title: "Brief", ...EMPTY })).toEqual({
      text: "Call start_brief before publish_brief. A brief routine's run doesn't need it.",
      error: true,
    });
  });

  it("#3365: lists a task by its last finished work inside the window only: an old reply is never shown as overnight work", async () => {
    const e = await engine();
    e.clock.advance(2 * DAY);
    // A new turn in the build task that finishes with no words, in a new session: the old one
    // closed while idle.
    e.sessions.push([NO_WORDS]);
    await e.send(e.ids.build, "Check the build again.", ended);
    const run = await e.brief([{ kind: "overnight" }]);
    expect(run.listed.overnight).toEqual([
      expect.objectContaining({ source: { kind: "task", id: e.ids.build }, files: [] }),
    ]);
    expect(run.listed.overnight?.[0]).not.toHaveProperty("reply");
    expect(await run.call(row({ kind: "message", id: e.ids.reply }))).toEqual({
      text: `The message ${e.ids.reply} was not handed to this run.`,
      error: true,
    });
    expect((await run.call(row({ kind: "task", id: e.ids.build }))).error).toBe(false);
  });

  it("#3365: one bot with 21 finished tasks: 20 handed, the 21st refused, and the summary says 1 bot and 20 of 21 tasks", async () => {
    const e = await engine();
    e.clock.advance(2 * DAY);
    const done: string[] = [];
    for (let i = 1; i <= MAX_BRIEF_LISTED + 1; i++) {
      done.push(
        await e.task("bo", `Chore ${i}.`, [[{ type: "say", pieces: [`Chore ${i} done.`] }]], ended),
      );
      e.clock.advance(1000);
    }
    const run = await e.brief([{ kind: "overnight" }]);
    const handed = (run.listed.overnight ?? []).map((entry) => entry.source.id);
    expect(handed).toHaveLength(MAX_BRIEF_LISTED);
    expect(run.listed.overnight_total).toBe(MAX_BRIEF_LISTED + 1);
    const left = done.filter((id) => !handed.includes(id));
    expect(left).toEqual([done[0]]);
    expect(await run.call(row({ kind: "task", id: left[0] }))).toEqual({
      text: `The task ${left[0]} was not handed to this run.`,
      error: true,
    });
    expect((await run.call({ title: "Chores", ...EMPTY })).error).toBe(false);
    const [message] = e.briefs(run.taskId);
    expect(message!.brief?.read).toEqual({
      since: expect.any(Number),
      bots: 1,
      overnight: { handed: 20, total: 21 },
    });
    expect(message!.text).toContain("Read 1 bot's work since the last brief: 20 of 21 tasks.");
  });

  it("#3365: a routine narrowed from overnight to tasks mid-run refuses the build it was handed as overnight work", async () => {
    const e = await engine();
    const run = await e.brief([{ kind: "overnight" }]);
    expect(
      e.commit("checkin.update", { checkInId: run.checkInId, reads: [{ kind: "tasks" }] }).receipt
        .error,
    ).toBeNull();
    expect(await run.call(row({ kind: "task", id: e.ids.build }, "needs_you"))).toEqual({
      text: `The task ${e.ids.build} came from a list this brief no longer reads.`,
      error: true,
    });
    expect(e.briefs(run.taskId)).toEqual([]);
  });

  it("#3365: a routine narrowed from tasks to overnight mid-run refuses the approval's task and the failed task it was handed as tasks that need the person", async () => {
    const e = await engine();
    const run = await e.brief([{ kind: "tasks" }]);
    expect(
      e.commit("checkin.update", { checkInId: run.checkInId, reads: [{ kind: "overnight" }] })
        .receipt.error,
    ).toBeNull();
    for (const id of [e.ids.approving, e.ids.failed]) {
      expect(await run.call(row({ kind: "task", id }))).toEqual({
        text: `The task ${id} came from a list this brief no longer reads.`,
        error: true,
      });
    }
    expect(e.briefs(run.taskId)).toEqual([]);
  });

  it("#3365: a task handed on both lists still counts once the routine is narrowed to either, and the summary stays as handed", async () => {
    const e = await engine();
    // Work that finished since, then a run that failed: overnight work and a task that needs you.
    const both = await e.task(
      "bo",
      "Paint the fence.",
      [
        [{ type: "say", pieces: ["Painted one side."] }],
        [{ type: "end", outcome: "failed", failure: { kind: "other", message: "Out of paint." } }],
      ],
      ended,
    );
    await e.send(both, "Paint the other side.", ended);
    for (const left of ["overnight", "tasks"]) {
      const run = await e.brief(ALL_READS);
      expect(run.listed.overnight?.map((entry) => entry.source.id)).toContain(both);
      expect(run.listed.tasks?.map((entry) => entry.source.id)).toContain(both);
      const handed = e.briefs(run.taskId);
      expect(handed).toEqual([]);
      expect(
        e.commit("checkin.update", { checkInId: run.checkInId, reads: [{ kind: left }] }).receipt
          .error,
      ).toBeNull();
      expect((await run.call(row({ kind: "task", id: both }, "needs_you"))).error).toBe(false);
      expect(e.briefs(run.taskId)[0]?.brief?.read).toMatchObject({
        overnight: { handed: 2, total: 2 },
        questions: { handed: 1, total: 1 },
        approvals: { handed: 1, total: 1 },
        failed: { handed: 2, total: 2 },
      });
    }
  });

  it("#3365: refuses a source whose id matches but whose kind or turn does not", async () => {
    const e = await engine();
    const run = await e.brief();
    const { build, question } = e.ids;
    expect(await run.call(row({ kind: "message", id: build }))).toEqual({
      text: `The message ${build} was not handed to this run.`,
      error: true,
    });
    const otherTurn = e.record.snapshot(build).turns[0]!.id;
    expect(
      await run.call(row({ kind: "request", id: question.id, turn_id: otherTurn }, "needs_you")),
    ).toEqual({ text: `The question ${question.id} was not handed to this run.`, error: true });
    expect(await run.call(row({ kind: "request", id: question.id }, "needs_you"))).toEqual({
      text: `The question ${question.id} was not handed to this run.`,
      error: true,
    });
    expect(e.briefs(run.taskId)).toEqual([]);
  });

  it("#3365: an approval is a task that needs the person: cited as its task, never as a question, and never answered from a brief", async () => {
    const e = await engine();
    const run = await e.brief();
    const { approving, approval } = e.ids;
    const asRequest = { kind: "request", id: approval.id, turn_id: approval.turnId };
    expect(await run.call(row(asRequest, "needs_you"))).toEqual({
      text: `The question ${approval.id} was not handed to this run.`,
      error: true,
    });
    const answers = [{ turn_id: approval.turnId, id: approval.id }];
    expect(
      await run.call({
        title: "Brief",
        ...EMPTY,
        needs_you: [
          { text: "Bo wants to merge.", sources: [{ kind: "task", id: approving }], answers },
        ],
      }),
    ).toEqual({ text: "Only a waiting question can be answered from a brief.", error: true });
    expect(e.briefs(run.taskId)).toEqual([]);
    expect((await run.call(row({ kind: "task", id: approving }, "needs_you"))).error).toBe(false);
    expect(e.briefs(run.taskId)[0]?.brief?.sections.needsYou[0]).toEqual({
      text: "Something.",
      sources: [{ kind: "task", taskId: approving, botId: "bo" }],
    });
  });

  it("#3365: a failure that was tried again and then passed is not a task that needs the person", async () => {
    const e = await engine();
    const resetsAt = new Date(e.clock.now() + 60_000).toISOString();
    const limited = await e.task(
      "bo",
      "Tidy the garage.",
      [
        [{ type: "end", outcome: "failed", failure: { kind: "usage_limit", resetsAt } }],
        [{ type: "say", pieces: ["Tidied."] }],
      ],
      ended,
    );
    const failedTurn = e.record.snapshot(limited).turns[0]!.id;
    expect(e.commit("turn.retry.schedule", { turnId: failedTurn }).receipt.error).toBeNull();
    e.clock.advance(60_000);
    const passed = until(
      e.record,
      (event) =>
        event.kind === "turn.ended" &&
        event.taskId === limited &&
        event.payload.status === "finished",
    );
    expect(e.commit("turn.retry", { turnId: failedTurn }).receipt.error).toBeNull();
    await passed;
    const run = await e.brief([{ kind: "tasks" }]);
    const listed = (run.listed.tasks ?? []).map((entry) => entry.source.id);
    expect(listed).toContain(e.ids.failed);
    expect(listed).not.toContain(limited);
  });

  it("#3365: rechecks at publish what it was handed: a source missing, of a bot closed or removed since, in a task archived since, a question answered since, a routine that reads less now", async () => {
    const e = await engine();
    const run = await e.brief();
    const { build, reply, failed, question } = e.ids;
    // Not handed at all: refused whatever the kind.
    for (const [kind, word] of [
      ["task", "task"],
      ["message", "message"],
      ["file", "file"],
    ] as const) {
      expect(await run.call(row({ kind, id: "nope" }))).toEqual({
        text: `The ${word} nope was not handed to this run.`,
        error: true,
      });
    }
    expect(await run.call(row({ kind: "task", id: e.ids.secret }))).toEqual({
      text: `The task ${e.ids.secret} was not handed to this run.`,
      error: true,
    });
    // Archived since it was handed.
    expect(e.commit("task.archive", { taskId: failed }).receipt.error).toBeNull();
    expect(await run.call(row({ kind: "task", id: failed }, "needs_you"))).toEqual({
      text: `No task ${failed} is one this brief may read.`,
      error: true,
    });
    // Answered since.
    expect(
      e.commit("request.answer", {
        turnId: question.turnId,
        requestId: question.id,
        answer: { optionId: "yes" },
      }).receipt.error,
    ).toBeNull();
    const request = { kind: "request", id: question.id, turn_id: question.turnId };
    expect(await run.call(row(request, "needs_you"))).toEqual({
      text: "The question deploy no longer waits on the person.",
      error: true,
    });
    // Bo closed to Ada since.
    expect(e.commit("bot.update", { botId: "bo", closedTo: ["ada"] }).receipt.error).toBeNull();
    expect(await run.call(row({ kind: "message", id: reply }))).toEqual({
      text: `No message ${reply} is one this brief may read.`,
      error: true,
    });
    expect(e.commit("bot.update", { botId: "bo", closedTo: [] }).receipt.error).toBeNull();
    // The routine reads less now.
    expect(
      e.commit("checkin.update", { checkInId: run.checkInId, reads: [{ kind: "questions" }] })
        .receipt.error,
    ).toBeNull();
    expect(await run.call(row({ kind: "task", id: build }))).toEqual({
      text: "This brief reads no tasks.",
      error: true,
    });
    expect(e.briefs(run.taskId)).toEqual([]);
  });

  it("#3365: refuses a row with no source, an answer outside needs you or to a question it doesn't name", async () => {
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
    expect(e.briefs(run.taskId)).toEqual([]);
  });

  it("#3365: takes a source only of a kind its routine reads", async () => {
    const e = await engine();
    const run = await e.brief([{ kind: "questions" }]);
    expect(await run.call(row({ kind: "task", id: e.ids.failed }, "needs_you"))).toEqual({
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
    expect((await run.call(row(request, "needs_you"))).error).toBe(false);
    expect(e.briefs(run.taskId)[0]?.brief?.read).toEqual({
      since: expect.any(Number),
      bots: 1,
      questions: { handed: 1, total: 1 },
    });
  });

  it("#3365: publishes nothing in an ordinary turn without start_brief", async () => {
    const e = await engine();
    const { call } = await e.ordinary();
    expect(await call({ title: "Brief", ...EMPTY })).toEqual({
      text: "Call start_brief before publish_brief. A brief routine's run doesn't need it.",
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
    const one = { text: "Something.", sources: [source] };
    const over = [
      { title: "x".repeat(MAX_BRIEF_TITLE_CHARS + 1), ...EMPTY },
      { title: "Brief", ...EMPTY, today: Array(MAX_BRIEF_SECTION_ITEMS + 1).fill(one) },
      { title: "Brief", ...EMPTY, today: [{ ...one, text: "x".repeat(MAX_BRIEF_ITEM_CHARS + 1) }] },
      {
        title: "Brief",
        ...EMPTY,
        today: [{ ...one, sources: Array(MAX_BRIEF_ITEM_SOURCES + 1).fill(source) }],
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

  it("#3365: a record from before briefs opens with its messages as they were, and none of them a brief", () => {
    const path = recordPath();
    const first = testRecord(path);
    const taskId = taskIdOf(createTask(first));
    expect(sendMessage(first, taskId, "send-1").receipt.error).toBeNull();
    first.close();
    const db = new DatabaseSync(path);
    db.exec(
      `${BEFORE_PUBLISHED_BRIEFS} UPDATE meta SET value = '58' WHERE key = 'schema_version';`,
    );
    db.close();
    const again = testRecord(path);
    const [message] = again.snapshot(taskId).messages;
    expect(message).toMatchObject({ role: "person", text: "Hello" });
    expect(message).not.toHaveProperty("brief");
  });
});

describe("a brief's read line", () => {
  const SINCE = 0;
  const line = (read: Omit<BriefSummary, "since">) => readLine({ since: SINCE, ...read });
  const all = (handed: number, total = handed) => ({ handed, total });

  it("#3365: says each part in the singular, the plural and as N of M when its list was cut", () => {
    expect(line({ bots: 1, overnight: all(1) })).toBe(
      "Read 1 bot's work since the last brief: 1 task.",
    );
    expect(line({ bots: 1, overnight: all(12) })).toBe(
      "Read 1 bot's work since the last brief: 12 tasks.",
    );
    expect(line({ bots: 1, overnight: all(20, 21) })).toBe(
      "Read 1 bot's work since the last brief: 20 of 21 tasks.",
    );
    expect(line({ bots: 1, questions: all(1) })).toBe(
      "Read 1 bot's work since the last brief: 1 question waiting.",
    );
    expect(line({ bots: 1, questions: all(2) })).toBe(
      "Read 1 bot's work since the last brief: 2 questions waiting.",
    );
    expect(line({ bots: 1, questions: all(20, 30) })).toBe(
      "Read 1 bot's work since the last brief: 20 of 30 questions waiting.",
    );
    expect(line({ bots: 1, approvals: all(1) })).toBe(
      "Read 1 bot's work since the last brief: 1 approval waiting.",
    );
    expect(line({ bots: 1, approvals: all(2) })).toBe(
      "Read 1 bot's work since the last brief: 2 approvals waiting.",
    );
    expect(line({ bots: 1, approvals: all(15, 25) })).toBe(
      "Read 1 bot's work since the last brief: 15 of 25 approvals waiting.",
    );
    expect(line({ bots: 1, failed: all(1) })).toBe(
      "Read 1 bot's work since the last brief: 1 failed task.",
    );
    expect(line({ bots: 1, failed: all(2) })).toBe(
      "Read 1 bot's work since the last brief: 2 failed tasks.",
    );
    expect(line({ bots: 1, failed: all(5, 9) })).toBe(
      "Read 1 bot's work since the last brief: 5 of 9 failed tasks.",
    );
  });

  it("#3365: leaves out a part that is zero, and joins one, two, three and four parts with commas and a last and", () => {
    expect(line({ bots: 2, overnight: all(3), questions: all(0), failed: all(0) })).toBe(
      "Read 2 bots' work since the last brief: 3 tasks.",
    );
    expect(line({ bots: 2, overnight: all(3), failed: all(1) })).toBe(
      "Read 2 bots' work since the last brief: 3 tasks and 1 failed task.",
    );
    expect(line({ bots: 3, questions: all(2), approvals: all(1), failed: all(2) })).toBe(
      "Read 3 bots' work since the last brief: 2 questions waiting, 1 approval waiting and 2 failed tasks.",
    );
    expect(
      line({ bots: 3, overnight: all(12), questions: all(2), approvals: all(1), failed: all(1) }),
    ).toBe(
      "Read 3 bots' work since the last brief: 12 tasks, 2 questions waiting, 1 approval waiting and 1 failed task.",
    );
  });

  it("#3365: says Read nothing when every count is zero, a routines-only brief included", () => {
    expect(line({ bots: 0 })).toBe("Read nothing.");
    expect(
      line({ bots: 0, overnight: all(0), questions: all(0), approvals: all(0), failed: all(0) }),
    ).toBe("Read nothing.");
  });
});

const failing = (message = "Stopped."): ScriptStep[][] => [
  [{ type: "end", outcome: "failed", failure: { kind: "other", message } }],
];
const approvalStep = (id: string): ScriptStep => ({
  type: "ask",
  id,
  kind: "approval",
  prompt: "Proceed?",
  options: [
    { id: "accept", label: "Allow" },
    { id: "decline", label: "Decline" },
  ],
});

describe("the tasks that need the person, in order", () => {
  it("#3365: an old approval is handed before 21 newer failures, which are cut to 19 of 21", async () => {
    const e = await engine();
    e.clock.advance(5000);
    for (let i = 0; i < 20; i++) await e.task("bo", `Chore ${i}.`, failing(), ended);
    const run = await e.brief([{ kind: "tasks" }]);
    expect(run.listed.tasks_total).toBe(22);
    expect(run.listed.tasks?.map((entry) => entry.why)).toEqual([
      "approval",
      ...Array(19).fill("failed"),
    ]);
    expect((await run.call(row({ kind: "task", id: e.ids.approving }, "needs_you"))).error).toBe(
      false,
    );
    const [message] = e.briefs(run.taskId);
    expect(message!.brief?.read).toMatchObject({
      approvals: { handed: 1, total: 1 },
      failed: { handed: 19, total: 21 },
    });
    expect(message!.text).toContain("1 approval waiting and 19 of 21 failed tasks.");
  });

  it("#3365: approvals of mixed ages come first, then the most recent 18 of 22 failures", async () => {
    const e = await engine();
    const failures: string[] = [];
    for (let i = 0; i < 21; i++) {
      e.clock.advance(1000);
      if (i === 10) await e.task("bo", "Ready to ship.", [[approvalStep("ship")]], opened);
      failures.push(await e.task("bo", `Chore ${i}.`, failing(), ended));
    }
    const run = await e.brief([{ kind: "tasks" }]);
    expect(run.listed.tasks?.map((entry) => entry.why)).toEqual([
      "approval",
      "approval",
      ...Array(18).fill("failed"),
    ]);
    expect(run.listed.tasks?.slice(2).map((entry) => entry.source.id)).toEqual(
      failures.toReversed().slice(0, 18),
    );
    expect((await run.call({ title: "Brief", ...EMPTY })).error).toBe(false);
    expect(e.briefs(run.taskId)[0]!.text).toContain(
      "2 approvals waiting and 18 of 22 failed tasks.",
    );
  });

  it("#3365: a part cut to nothing still shows its cut: 0 of 1 approval waiting", () => {
    expect(
      readLine({
        since: 0,
        bots: 1,
        questions: { handed: 0, total: 0 },
        approvals: { handed: 0, total: 1 },
        failed: { handed: 20, total: 21 },
      }),
    ).toBe(
      "Read 1 bot's work since the last brief: 0 of 1 approval waiting and 20 of 21 failed tasks.",
    );
  });
});

/**
 * A record alone, its bot ready on its subscription, and each step of a brief routine's run made as
 * the engine makes it: the run fired, its turn begun, then handed what it may read.
 */
function desk() {
  const path = recordPath();
  let record = testRecord(path, { newId: randomUUID });
  const db = new DatabaseSync(path);
  db.exec("UPDATE bots SET subscription = 'codex' WHERE id = 'bot-1'");
  db.close();
  const botId = "bot-1";
  let now = 20_000 * DAY;
  const ok = (kind: string, payload: Frame) => {
    const result = record.commit({ id: randomUUID(), kind, payload, at: now });
    expect(result.receipt.error, kind).toBeNull();
    return result;
  };
  const routine = (target = "new-task") =>
    ok("checkin.create", {
      botId,
      target,
      name: "Morning",
      text: "Today",
      purpose: "brief",
      reads: [{ kind: "overnight" }],
      deliver: { chat: true, phone: false },
      schedule: { kind: "cron", expression: "30 7 * * *", timeZone: "UTC" },
    }).receipt.made[0]!;
  /** The turn a sent message starts, begun. */
  const begin = (result: ReturnType<typeof ok>) => {
    const sent = result.events.find((event) => event.kind === "message.sent")!;
    const turnId = String(sent.payload.startsTurn);
    ok("turn.begin", { turnId, subscriptionId: "codex", folder: "/work" });
    return { botId, taskId: String(sent.taskId), turnId };
  };
  const hand = (ids: { botId: string; taskId: string; turnId: string }) =>
    handBrief(record, { ...ids, asksChanges: false }, (payload) => void ok("brief.hand", payload));
  /** Routine `checkInId` run now: its turn begun and handed what it may read. */
  const run = (checkInId: string) => {
    const fired = ok("checkin.run", { checkInId });
    const ids = begin(fired);
    const ran = fired.events.find((event) => event.kind === "checkin.ran")!.payload.run as {
      turnId: string;
    };
    return { ...ids, material: hand(ids), ran };
  };
  const publish = (at: { taskId: string; turnId: string }, tasks: string[] = []) => {
    ok("brief.publish", {
      botId,
      taskId: at.taskId,
      turnId: at.turnId,
      title: "Brief",
      sections: {
        needsYou: [],
        today: [],
        overnight:
          tasks.length === 0
            ? []
            : [{ text: "Work", sources: tasks.map((id) => ({ kind: "task", id })) }],
      },
    });
    return record.snapshot(at.taskId).messages.find((each) => each.brief !== undefined)!;
  };
  const end = (at: { turnId: string }, status = "finished") =>
    ok("turn.end", {
      turnId: at.turnId,
      status,
      ...(status === "failed" ? { failureKind: "other", failureMessage: "It failed." } : {}),
    });
  /** A task with one finished turn that said something. */
  const work = (title = "Build") => {
    const taskId = String(ok("task.create", { botId, title }).events[0]?.taskId);
    const at = begin(ok("message.send", { taskId, text: "Do it." }));
    ok("turn.message", { turnId: at.turnId, messageId: randomUUID(), text: "Done.", whole: true });
    end(at);
    return taskId;
  };
  const file = (taskId: string, name: string) =>
    ok("file.send", { taskId, name, type: "text/plain", size: 1, hash: "a".repeat(64) });
  /** A ready bot, closed to `closedTo` if given. */
  const bot = (id: string, name: string, closedTo?: string[]) => {
    const db = new DatabaseSync(path);
    try {
      db.prepare(
        `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status,
           subscription, closed_to_json) VALUES (?, ?, 'null', 'codex', 'full', 0, 'ready', 'codex', ?)`,
      ).run(id, name, closedTo === undefined ? null : JSON.stringify(closedTo));
    } finally {
      db.close();
    }
    return id;
  };
  /** A brief routine of the bot reading `reads`, on a daily cron at `expression` in `timeZone`. */
  const briefOn = (reads: Frame[], expression = "30 7 * * *", timeZone = "UTC") =>
    ok("checkin.create", {
      botId,
      name: "Morning",
      text: "Today",
      purpose: "brief",
      reads,
      deliver: { chat: true, phone: false },
      schedule: { kind: "cron", expression, timeZone },
    }).receipt.made[0]!;
  /** A plain routine of `owner` on a cron at `expression` in `timeZone`. */
  const plain = (name: string, expression: string, timeZone = "UTC", owner = botId) =>
    ok("checkin.create", {
      botId: owner,
      name,
      text: "Go.",
      schedule: { kind: "cron", expression, timeZone },
    }).receipt.made[0]!;
  /** A plain one-time routine of `owner` at `at`. */
  const once = (name: string, at: number, owner = botId) =>
    ok("checkin.create", {
      botId: owner,
      name,
      text: "Go.",
      schedule: { kind: "once", at },
    }).receipt.made[0]!;
  /** `brief.publish` of one Today row resting on `sources`, its receipt. */
  const cite = (at: { taskId: string; turnId: string }, sources: Frame[]) =>
    record.commit({
      id: randomUUID(),
      kind: "brief.publish",
      payload: {
        botId,
        taskId: at.taskId,
        turnId: at.turnId,
        title: "Brief",
        sections: { needsYou: [], today: [{ text: "Due.", sources }], overnight: [] },
      },
      at: now,
    }).receipt;
  const reopen = () => {
    record.close();
    record = testRecord(path, { newId: randomUUID });
  };
  return {
    record: () => record,
    ok,
    routine,
    begin,
    hand,
    run,
    publish,
    end,
    work,
    file,
    path,
    bot,
    briefOn,
    plain,
    once,
    cite,
    reopen,
    now: () => now,
    advance: (ms: number) => (now += ms),
  };
}

const ROUTINE_TABLES = ["check_ins", "check_in_runs"];

/** What the routine tables hold: each column, key and index, and every row. */
function routineTables(db: DatabaseSync) {
  return ROUTINE_TABLES.map((table) => ({
    table,
    columns: db.prepare(`PRAGMA table_info("${table}")`).all(),
    keys: db.prepare(`PRAGMA foreign_key_list("${table}")`).all(),
    // An automatic index is named for the table it was made with, so it is compared by what it holds.
    indexes: (
      db.prepare(`PRAGMA index_list("${table}")`).all() as {
        name: string;
        unique: number;
        origin: string;
        partial: number;
      }[]
    )
      .map(({ name, unique, origin, partial }) => ({
        ...(!name.startsWith("sqlite_") && { name }),
        unique,
        origin,
        partial,
        columns: db.prepare(`PRAGMA index_info("${name}")`).all(),
      }))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    rows: db.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all(),
  }));
}

/** Two routines and their history at the schema before `EMPTY_BRIEF_MIGRATION`, and what they hold. */
function seedRoutines(db: DatabaseSync) {
  migrateTo(db, EMPTY_BRIEF_MIGRATION - 1);
  db.exec(`INSERT INTO check_ins (id, bot_id, name, text, schedule_json, target, task_id,
        enabled, paused_reason, next_run_at, last_run_at, last_status, last_error, made_by,
        source_id, created_at, started_by_task, chain_depth, removed_at, change_id, purpose,
        reads_json, deliver_json, chain_json, undo_json, person_id, allowed, asked_for,
        week_skipped_slot, unproven, skipped_daily, kept_for, team_target, team_confirm_chat,
        team_hold)
      VALUES
        ('brief', 'bot-1', 'Morning', 'Write my brief.',
          '{"kind":"cron","expression":"30 7 * * 1-5","timeZone":"UTC"}', 'one-task', 'chat-1',
          1, NULL, 172800000, 86400000, 'sent', NULL, 'person', NULL, 1000, NULL, 0, NULL,
          'change-1', 'brief', '[{"kind":"tasks"},{"kind":"overnight"}]',
          '{"chat":true,"phone":true}', NULL, NULL, 'person-1', 'owner', 1, NULL, 0, 0, NULL,
          NULL, NULL, NULL),
        ('digest', 'bot-2', 'Digest', 'Sum up the day.',
          '{"kind":"every","everyMs":3600000}', 'new-task', NULL, 0, 'person', NULL, 90000000,
          'skipped-run-limit', 'Its bot had used its 20 runs for the day.', 'bot', 'import-7',
          2000, 'task-0', 2, 95000000, 'change-2', 'digest', '[{"kind":"questions"}]',
          '{"chat":true,"phone":false}', '{"from":"brief","depth":2}', '{"enabled":true}',
          'person-2', 'operate', 0, 604800000, 1, 1, 'person-3', 'unconfirmed',
          '["chat-2","team-1"]', 'team')`);
  db.exec(`INSERT INTO check_in_runs (id, check_in_id, slot, fired_at, task_id, turn_id,
        status, reason)
      VALUES
        ('run-1', 'brief', 86400000, 86400050, 'chat-1', 'turn-1', 'sent', NULL),
        ('run-2', 'brief', 82800000, 82800000, NULL, NULL, 'skipped-busy',
          'Its last run has not finished.'),
        ('run-3', 'digest', 90000000, 90000000, NULL, NULL, 'skipped-run-limit',
          'Its bot had used its 20 runs for the day.'),
        ('run-4', 'digest', 86400000, 86400100, 'task-9', 'turn-9', 'failed',
          'This bot no longer exists.')`);
  // Every column holds a value other than its default in some row, so none is left unchecked.
  for (const table of ROUTINE_TABLES)
    for (const { name, dflt_value } of db.prepare(`PRAGMA table_info("${table}")`).all() as {
      name: string;
      dflt_value: string | null;
    }[])
      expect(
        db
          .prepare(
            `SELECT 1 FROM "${table}" WHERE "${name}" IS NOT NULL AND "${name}" IS NOT ${dflt_value ?? "NULL"}`,
          )
          .get(),
        `${table}.${name}`,
      ).toBeDefined();
  return routineTables(db);
}

describe("a scheduled brief that skips empty mornings", () => {
  function morning(skipEmpty = true, reads = [...ALL_READS, { kind: "routines" }]) {
    const e = desk();
    const checkInId = e.routine("one-task");
    e.ok("checkin.update", {
      checkInId,
      reads,
      deliver: { chat: true, phone: false, ...(skipEmpty && { skipEmpty }) },
    });
    const fire = () => {
      const routine = e.record().view((state) => state.checkIn(checkInId)!);
      const slot = routine.nextRunAt!;
      e.advance(slot - e.now());
      const prepared = !!(skipEmpty && routine.taskId);
      if (prepared)
        e.record().commit({
          id: fireCommandId(checkInId, slot) + ":prepare",
          kind: "checkin.prepare",
          payload: { checkInId, slot },
          at: e.now(),
        });
      const fired = e.record().commit({
        id: fireCommandId(checkInId, slot),
        kind: "checkin.fire",
        payload: { checkInId, slot, prepared },
        at: e.now(),
      });
      expect(fired.receipt.error).toBeNull();
      return fired;
    };
    const first = e.begin(fire());
    e.hand(first);
    return { e, checkInId, fire, first };
  }

  it("#5962: keeps the delivery and history of an existing routine through the upgrade", () => {
    const path = recordPath();
    const db = new DatabaseSync(path);
    try {
      migrateTo(db, EMPTY_BRIEF_MIGRATION - 1);
      db.exec(`INSERT INTO check_ins (id, bot_id, name, text, schedule_json, target, enabled,
          made_by, created_at, purpose, reads_json, deliver_json, last_status, last_run_at)
        VALUES ('brief', 'bot-1', 'Morning', 'Today', '{"kind":"cron","expression":"30 7 * * *","timeZone":"UTC"}',
          'one-task', 1, 'person', 0, 'brief', '[{"kind":"tasks"}]', '{"chat":true,"phone":true}', 'sent', 2);
        INSERT INTO check_in_runs (id, check_in_id, slot, fired_at, status)
          VALUES ('first', 'brief', 1, 1, 'skipped-busy'), ('second', 'brief', 2, 2, 'sent')`);
    } finally {
      db.close();
    }
    const record = testRecord(path);
    expect(record.view((state) => state.checkIn("brief"))).toMatchObject({
      lastStatus: "sent",
      lastRunAt: 2,
      reads: [{ kind: "tasks" }],
      deliver: { chat: true, phone: true },
    });
    expect(record.view((state) => state.checkIn("brief")?.deliver)).not.toHaveProperty("skipEmpty");
    expect(record.readers()["checkin.runs"]?.({ checkInId: "brief" })).toMatchObject({
      value: {
        runs: [
          { id: "second", status: "sent" },
          { id: "first", status: "skipped-busy" },
        ],
      },
    });
  });

  it("#5962: the upgrade keeps every value, column, key and index of existing routines and their history", () => {
    const path = recordPath();
    const old = new DatabaseSync(path);
    let before;
    try {
      before = seedRoutines(old);
    } finally {
      old.close();
    }
    const migrated = openDatabase(path);
    try {
      expect(routineTables(migrated)).toEqual(before);
      expect(migrated.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally {
      migrated.close();
    }
  });

  it("#5962: going back puts back the copy made before the upgrade, and the version before refuses the upgraded record untouched", () => {
    const reads = EMPTY_BRIEF_MIGRATION - 1;
    const home = join(tempDir("brief-back-"), "h");
    mkdirSync(home, { recursive: true, mode: 0o700 });
    const path = join(home, RECORD);
    writeFileSync(path, "", { mode: 0o600 });
    const old = new DatabaseSync(path);
    let before;
    try {
      before = seedRoutines(old);
      // Opened to apps by the release before, as a person who updates has it.
      old.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(OPENED_KEY, reads);
    } finally {
      old.close();
    }
    const at = (file: string) => {
      const db = new DatabaseSync(file, { readOnly: true });
      try {
        const { value } = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()!;
        return { schema: Number(value), tables: routineTables(db) };
      } finally {
        db.close();
      }
    };
    // The version before, run as one of this build, as an update's way back runs it.
    const back = (now: number) => {
      const lock = takeHomeLock(home);
      try {
        return backFromNewer(home, { version: "1.0.0", now, reads }, lock);
      } finally {
        lock.release();
      }
    };
    const first = openForStart(home, { version: "2.0.0", now: 1 });
    try {
      if (first.mode !== "closed") throw new Error(`Expected a migrating start, not ${first.mode}`);
      expect(at(join(home, first.attempt.copy))).toEqual({ schema: reads, tables: before });
    } finally {
      first.db.close();
      first.lock.release();
    }
    // That start never came up: the version before puts the copy back.
    expect(back(2)).toBe("restored");
    expect(at(path)).toEqual({ schema: reads, tables: before });
    const second = openForStart(home, { version: "2.0.0", now: 3 });
    try {
      markOpened(second.db, SCHEMA_VERSION);
      clearAttempt(home);
    } finally {
      second.db.close();
      second.lock.release();
    }
    const bytes = readFileSync(path);
    expect(() => back(4)).toThrow(RecordTooNewError);
    expect(readFileSync(path)).toEqual(bytes);
  });

  it("#5962: ignores work and routines outside the selected sources", () => {
    const { e, first, fire } = morning(true, [{ kind: "questions" }]);
    e.publish(first);
    e.end(first);
    e.advance(1000);
    e.work();
    e.once("Standup", e.now() + DAY - 1000);
    expect(fire().events[0]?.payload.run).toMatchObject({ status: "skipped-empty" });
  });

  it.each(["restart", "edit", "reschedule", "pause", "remove", "delete chat", "resolver error"])(
    "#5962: one pending slot stays due through preparation and respects %s",
    async (action) => {
      const { e, first, checkInId } = morning();
      e.publish(first);
      e.end(first);
      const current = () => e.record().view((state) => state.checkIn(checkInId)!);
      const slot = current().nextRunAt!;
      e.advance(slot - e.now());
      const clock = manualClock();
      clock.jump(slot);
      const wait = Promise.withResolvers<undefined>();
      const resolveBot = vi.fn(() => wait.promise);
      const scheduler = () =>
        createCheckInScheduler({
          record: e.record(),
          clock,
          briefs: {
            prepare: (_, work) => void work(async () => {}),
            prepareBrief: (_, __, fire) => async () => {
              await resolveBot().catch(() => undefined);
              fire(false);
            },
          },
        });
      const count = action === "restart" ? 3 : 1;
      for (let i = 0; i < count; i++) {
        const pending = scheduler();
        pending.tick();
        pending.tick();
        expect(resolveBot).toHaveBeenCalledTimes(i + 1);
        expect(current().nextRunAt).toBe(slot);
        if (action === "restart") {
          pending.stop();
          e.reopen();
        }
      }
      if (action === "reschedule")
        e.ok("checkin.update", {
          checkInId,
          schedule: { kind: "cron", expression: "30 8 * * *", timeZone: "UTC" },
        });
      if (action === "pause") e.ok("checkin.disable", { checkInId });
      if (action === "remove") e.ok("checkin.remove", { checkInId });
      if (action === "edit")
        e.ok("checkin.update", { checkInId, purpose: null, text: "A different job." });
      if (action === "delete chat") e.ok("task.delete", { taskId: first.taskId });
      const events: StoredEvent[] = [];
      const stop = e.record().subscribe((event) => events.push(event));
      if (action === "restart") scheduler().tick();
      if (action === "resolver error") wait.reject(new Error("Unavailable"));
      else wait.resolve(undefined);
      await new Promise((resolve) => setImmediate(resolve));
      stop();
      if (action === "pause" || action === "remove") {
        expect(events).toEqual([]);
        return;
      }
      if (action === "reschedule") {
        expect(events).toEqual([]);
        expect(current().nextRunAt).toBe(slot + 60 * 60_000);
        return;
      }
      const send = action === "restart" || action === "resolver error";
      expect(events.filter((event) => event.kind === "checkin.ran")).toMatchObject([
        {
          commandId: fireCommandId(checkInId, slot),
          payload: { run: { slot, status: send ? "sent" : "failed" } },
        },
      ]);
      expect(events.filter((event) => event.kind === "message.sent")).toHaveLength(send ? 1 : 0);
      expect(events.some((event) => event.kind === "task.created")).toBe(false);
      expect(current().nextRunAt).toBe(slot + DAY);
      if (action === "restart") {
        clock.jump(DAY);
        const next = scheduler();
        next.tick();
        await vi.waitFor(() => expect(current().lastStatus).toBe("skipped-busy"));
      }
    },
  );

  it.each([
    "news at tick",
    "news on restart",
    "news after 49 hours",
    "changed job",
    "deleted chat",
    "phone only",
  ])(
    "#5962: a restart after the grace window respects the original slot and job with %s",
    async (change) => {
      const { e, first, checkInId } = morning(true, [{ kind: "overnight" }]);
      e.publish(first);
      e.end(first);
      const current = () => e.record().view((state) => state.checkIn(checkInId)!);
      const slot = current().nextRunAt!;
      const clock = manualClock();
      e.advance(slot + 599_999 - e.now());
      clock.jump(e.now());
      const work = change === "news at tick" ? e.work() : undefined;
      const pending = createCheckInScheduler({
        record: e.record(),
        clock,
        briefs: { prepare: () => {}, prepareBrief: () => async () => {} },
      });
      pending.tick();
      if (work) expect(current().lastRunAt).toBe(clock.now());
      else expect(current().nextRunAt).toBe(slot);
      if (change === "changed job")
        e.ok("checkin.update", { checkInId, purpose: null, text: "Replacement." });
      if (change === "deleted chat") e.ok("task.delete", { taskId: first.taskId });
      if (change === "phone only")
        e.ok("checkin.update", { checkInId, deliver: { chat: true, phone: true } });
      pending.stop();
      e.reopen();
      const late = change === "news after 49 hours";
      if (change.startsWith("news")) clock.jump(late ? 49 * 60 * 60_000 : 2);
      e.advance(clock.now() - e.now());
      const news = work ?? (change.startsWith("news") ? e.work() : undefined);
      const events: StoredEvent[] = [];
      const stop = e.record().subscribe((event) => events.push(event));
      const scheduler = createCheckInScheduler({ record: e.record(), clock });
      scheduler.tick();
      if (late) expect(current().nextRunAt).toBe(slot + 3 * DAY);
      scheduler.tick();
      stop();
      const send = !!news || change === "phone only";
      expect(current()).toMatchObject({
        lastStatus: send ? "sent" : "failed",
        nextRunAt: slot + (late ? 3 : 1) * DAY,
      });
      expect(events.filter((event) => event.kind === "checkin.ran")).toHaveLength(work ? 0 : 1);
      expect(events.some((event) => event.kind === "task.created")).toBe(false);
      expect(events.filter((event) => event.kind === "message.sent")).toHaveLength(
        send && !work ? 1 : 0,
      );
      const runs = e.record().readers()["checkin.runs"]?.({ checkInId, limit: 1 });
      expect(runs).toMatchObject({
        value: { runs: [{ slot, taskId: send ? first.taskId : null }] },
      });
    },
  );

  it.each(["changed job", "deleted chat"])(
    "#5962: a restart on the next morning drops the pending slot of a %s and still runs that morning once",
    (change) => {
      const { e, first, checkInId } = morning(true, [{ kind: "overnight" }]);
      e.publish(first);
      e.end(first);
      const current = () => e.record().view((state) => state.checkIn(checkInId)!);
      const slot = current().nextRunAt!;
      const clock = manualClock();
      e.advance(slot - e.now());
      clock.jump(slot);
      const pending = createCheckInScheduler({
        record: e.record(),
        clock,
        briefs: { prepare: () => {}, prepareBrief: () => async () => {} },
      });
      pending.tick();
      if (change === "changed job") e.ok("checkin.update", { checkInId, text: "Replacement." });
      else e.ok("task.delete", { taskId: first.taskId });
      expect(current().nextRunAt).toBe(slot);
      pending.stop();
      e.reopen();
      clock.jump(DAY);
      e.advance(DAY);
      const events: StoredEvent[] = [];
      const stop = e.record().subscribe((event) => events.push(event));
      const scheduler = createCheckInScheduler({ record: e.record(), clock });
      for (let tick = 0; tick < 3; tick++) scheduler.tick();
      stop();
      expect(events.filter((event) => event.kind === "checkin.ran")).toMatchObject([
        { payload: { run: { slot, status: "failed", taskId: null } } },
        { payload: { run: { slot: slot + DAY, status: "sent" } } },
      ]);
      expect(events.filter((event) => event.kind === "message.sent")).toHaveLength(1);
      expect(current().nextRunAt).toBe(slot + 2 * DAY);
    },
  );

  it("#5962: a routine ten days away leaves the next two mornings empty", () => {
    const { e, first, fire } = morning(true, [{ kind: "routines" }]);
    e.publish(first);
    e.end(first);
    e.once("Standup", e.now() + 10 * DAY);
    for (let day = 0; day < 2; day++) {
      expect(fire().events[0]?.payload.run).toMatchObject({ status: "skipped-empty" });
    }
  });

  it.each(["plain routine", "brief"])(
    "#5962: uses the recorded handoff when a scheduled %s changes purpose after it ends",
    (kind) => {
      const reads = [{ kind: "overnight" }];
      const { e, first, fire } = morning(true, reads);
      e.publish(first);
      e.end(first);
      const brief = kind === "brief";
      const checkInId = brief ? e.briefOn(reads, "30 8 * * *") : e.plain("Build", "30 8 * * *");
      const slot = e.record().view((state) => state.checkIn(checkInId)!.nextRunAt!);
      e.advance(slot - e.now());
      const run = e.begin(e.ok("checkin.fire", { checkInId, slot }));
      if (brief) {
        e.hand(run);
        e.publish(run);
      } else {
        e.ok("turn.message", {
          turnId: run.turnId,
          messageId: randomUUID(),
          text: "Done.",
          whole: true,
        });
      }
      e.end(run);
      e.ok("checkin.update", {
        checkInId,
        ...(brief
          ? { purpose: null }
          : { purpose: "brief", reads, deliver: { chat: true, phone: false } }),
      });
      const ran = fire().events.find((event) => event.kind === "checkin.ran");
      expect(ran?.payload.run).toMatchObject({ status: brief ? "skipped-empty" : "sent" });
    },
  );

  it("#5962: keeps an explicit choice through phone-only edits until an explicit opt-out", () => {
    const { e, checkInId } = morning();
    const change = (deliver: Frame) => {
      e.ok("checkin.update", { checkInId, deliver });
      return e.record().view((state) => state.checkIn(checkInId)?.deliver);
    };
    expect(change({ chat: true, phone: true })).toEqual({
      chat: true,
      phone: true,
      skipEmpty: true,
    });
    expect(change({ chat: true, phone: true, skipEmpty: false })).toEqual({
      chat: true,
      phone: true,
    });
    expect(change({ chat: true, phone: false })).toEqual({ chat: true, phone: false });
  });

  describe.each([false, true])("same inputs with skipEmpty set to %s", (skipEmpty) => {
    it.each(["fresh chats", "older work"])(
      "#5962: two overnight briefs do not count one another as news with %s",
      async (history) => {
        const e = await engine();
        const { record, clock } = e;
        const scheduler = createCheckInScheduler({ record, clock, briefs: e.scheduled });
        const days = history === "older work" ? 4 : 3;
        const turns = Array<ScriptStep[]>(days).fill([{ type: "pause", ms: 1 }, ...NO_WORDS]);
        const chats: string[] = [];
        if (history === "older work") {
          for (let i = 0; i < 2; i++)
            chats.push(await e.task("ada", "Older work.", [NO_WORDS, ...turns], ended));
        }
        clock.jump(2 * DAY);
        const ids = [7, 8].map((hour, index) => {
          const checkInId = e.routine([{ kind: "overnight" }], "one-task", chats[index]);
          expect(
            e.commit("checkin.update", {
              checkInId,
              schedule: { kind: "cron", expression: "30 " + hour + " * * *", timeZone: "UTC" },
              deliver: { chat: true, phone: true, ...(skipEmpty && { skipEmpty }) },
            }).receipt.error,
          ).toBeNull();
          if (!chats[index]) e.sessions.push(turns);
          return checkInId;
        });
        const before = e.contexts.length;
        for (let day = 0; day < days; day++) {
          for (const id of ids) {
            const routine = () => record.view((state) => state.checkIn(id)!);
            clock.jump(routine().nextRunAt! - clock.now());
            const ran = until(record, (event) => event.kind === "checkin.ran");
            scheduler.tick();
            const skip = skipEmpty && day > 0;
            expect((await ran).payload.run).toMatchObject({
              status: skip ? "skipped-empty" : "sent",
            });
            if (skip) continue;
            await vi.waitFor(() => expect(e.held).toHaveLength(1));
            expect(listedIn(e.contexts.at(-1)).overnight).toEqual([]);
            await publishScheduled(e, routine().taskId!);
          }
        }
        expect(e.contexts.length - before).toBe(skipEmpty ? 2 : 2 * days);
      },
    );

    it.each(["wake", "midnight", "resume", "DST"])(
      "#5962: scheduled morning briefs include the next routine and notify once across %s",
      async (boundary) => {
        const e = await engine();
        const { record, clock } = e;
        const scheduler = createCheckInScheduler({ record, clock, briefs: e.scheduled });
        const wake = boundary === "wake";
        const dst = boundary === "DST";
        const resume = dst || boundary === "resume";
        const midnight = dst || boundary === "midnight";
        if (dst) clock.jump(Date.parse("2026-03-06T22:00:00-05:00") - clock.now());
        const checkInId = e.routine([{ kind: "routines" }], "one-task");
        const schedule = {
          kind: "cron",
          expression: midnight ? "59 23 * * *" : "30 7 * * *",
          timeZone: dst ? "America/New_York" : "UTC",
        };
        const deliver = { chat: true, phone: true, ...(skipEmpty && { skipEmpty }) };
        expect(
          e.commit("checkin.update", { checkInId, schedule, deliver }).receipt.error,
        ).toBeNull();
        const routine = () => record.view((state) => state.checkIn(checkInId)!);
        e.sessions.push(Array<ScriptStep[]>(2).fill([{ type: "pause", ms: 1 }, ...NO_WORDS]));
        const fire = async (other?: string) => {
          const before = e.contexts.length;
          const due = routine().nextRunAt!;
          clock.jump(due - clock.now() + (other ? (midnight ? 59_999 : 60_000) : 0));
          const sent = other && wake ? 2 : 1;
          scheduler.tick();
          expect(scheduler.lastError).toBeUndefined();
          if (other && midnight) clock.jump(2);
          if (other && resume)
            expect(e.commit("checkin.enable", { checkInId: other }).receipt.error).toBeNull();
          await vi.waitFor(() => {
            expect(e.held).toHaveLength(1);
            expect(e.contexts.length - before).toBe(sent);
          });
          if (other && dst)
            expect(routine().nextRunAt).toBe(Date.parse("2026-03-08T23:59:00-04:00"));
          const lists = e.contexts
            .slice(before)
            .map(listedIn)
            .flatMap((list) => list.routines ?? []);
          expect(lists).toMatchObject(
            other
              ? [
                  {
                    source: { id: other },
                    due: expect.stringContaining(
                      dst
                        ? "2026-03-08 01:00 (America/New_York)"
                        : midnight
                          ? "01:00 (UTC)"
                          : "08:31 (UTC)",
                    ),
                  },
                ]
              : [],
          );
          await publishScheduled(
            e,
            routine().taskId!,
            other ? { kind: "routine", id: other } : undefined,
          );
        };
        await fire();
        if (wake) clock.jump(2 * 60 * 60_000);
        const other = e.commit("checkin.create", {
          botId: "bo",
          name: "Standup",
          text: "Standup",
          target: "new-task",
          schedule: wake
            ? { ...schedule, expression: "31 7,8 * * *" }
            : { kind: "once", at: clock.now() + DAY + 61 * 60_000 },
        });
        expect(other.receipt.error).toBeNull();
        const id = other.receipt.made[0]!;
        if (resume) expect(e.commit("checkin.disable", { checkInId: id }).receipt.error).toBeNull();
        e.sessions.push([NO_WORDS]);
        await fire(id);
      },
    );

    it.each([
      "restored task",
      "grace boundary",
      "phone edit",
      "older invalid JSON",
      "older JSON with trailing comma",
      "resolver failure",
      "missing reply text",
      "invalid JSON",
    ])(
      "#5962: checks the handoff after the tick and preserves the normal outcome for %s",
      async (problem) => {
        const e = await engine();
        const { record, clock } = e;
        const scheduler = createCheckInScheduler({ record, clock, briefs: e.scheduled });
        clock.jump(2 * DAY);
        const checkInId = e.routine([{ kind: "overnight" }], "one-task");
        const deliver = { chat: true, phone: true, ...(skipEmpty && { skipEmpty }) };
        expect(e.commit("checkin.update", { checkInId, deliver }).receipt.error).toBeNull();
        const routine = () => record.view((state) => state.checkIn(checkInId)!);
        e.sessions.push(Array<ScriptStep[]>(3).fill([{ type: "pause", ms: 1 }, ...NO_WORDS]));
        const fire = async (work?: string, fails = false) => {
          const before = e.contexts.length;
          const late = work && problem === "grace boundary";
          const phone = !work || problem !== "phone edit";
          clock.jump(routine().nextRunAt! - clock.now() + (late ? 599_999 : 0));
          const done =
            fails && until(record, (event) => ended(event) && event.taskId === routine().taskId);
          const ran = until(record, (event) => event.kind === "checkin.ran");
          e.resolveBot.mockClear();
          scheduler.tick();
          expect(scheduler.lastError).toBeUndefined();
          if (work) await Promise.resolve();
          if (late) clock.jump(2);
          if (!phone)
            expect(
              e.commit("checkin.update", { checkInId, deliver: { chat: true, phone } }).receipt
                .error,
            ).toBeNull();
          if (work && problem === "restored task") {
            expect(e.commit("task.restore", { taskId: work }).receipt.error).toBeNull();
          }
          expect((await ran).payload.run).toMatchObject({ status: "sent" });
          if (done) {
            const failure = await done;
            expect(failure.payload.status).toBe("failed");
            expect(record.view((state) => pushKindOf(failure, state))).toBe("failed");
            expect(e.contexts.length).toBe(before);
            if (problem === "resolver failure") expect(e.resolveBot).toHaveBeenCalledTimes(1);
            else expect(e.resolveBot.mock.calls.length).toBeLessThanOrEqual(1);
            return;
          }
          await vi.waitFor(() => expect(e.held).toHaveLength(1));
          expect(e.contexts.length - before).toBe(1);
          expect(e.resolveBot).toHaveBeenCalledTimes(1);
          expect(listedIn(e.contexts.at(-1)).overnight?.map((item) => item.source.id)).toEqual(
            work ? [work] : [],
          );
          await publishScheduled(
            e,
            routine().taskId!,
            work ? { kind: "task", id: work } : undefined,
            phone,
          );
        };
        await fire();
        if (problem === "resolver failure") {
          e.resolveBot.mockRejectedValueOnce(new Error("Unavailable"));
          await fire(undefined, true);
          return;
        }
        if (problem !== "missing reply text" && problem !== "invalid JSON") {
          clock.jump(1000);
          const taskId = await e.task("bo", "Ready.", [NO_WORDS], ended);
          if (problem === "restored task")
            expect(e.commit("task.archive", { taskId }).receipt.error).toBeNull();
          await fire(taskId);
          if (problem.startsWith("older ")) {
            const db = new DatabaseSync(e.path);
            try {
              db.prepare(
                "UPDATE messages SET brief_json = ? WHERE id = (SELECT id FROM messages WHERE brief_json IS NOT NULL ORDER BY rowid LIMIT 1)",
              ).run(problem === "older invalid JSON" ? "{" : '{"other":1,}');
            } finally {
              db.close();
            }
            await fire(undefined, true);
            return;
          }
          if (problem !== "restored task") return;
          expect(e.commit("task.archive", { taskId }).receipt.error).toBeNull();
          if (!skipEmpty) await fire();
          else {
            const ran = until(record, (event) => event.kind === "checkin.ran");
            clock.jump(routine().nextRunAt! - clock.now());
            scheduler.tick();
            expect((await ran).payload.run).toMatchObject({ status: "skipped-empty" });
          }
          return;
        }
        const db = new DatabaseSync(e.path);
        try {
          db.exec(
            problem === "invalid JSON"
              ? "UPDATE messages SET brief_json = '{' WHERE brief_json IS NOT NULL"
              : "UPDATE messages SET text = '' WHERE brief_json IS NOT NULL",
          );
        } finally {
          db.close();
        }
        await fire(undefined, problem === "invalid JSON");
      },
    );

    it("#5962: a nonempty check leaves the list and overnight cutoff to turn start", () => {
      const { e, first, fire } = morning(skipEmpty, [{ kind: "overnight" }, { kind: "routines" }]);
      e.publish(first);
      e.end(first);
      e.advance(1000);
      const early = e.work();
      const sent = fire();
      expect(sent.events.some((event) => event.kind === "brief.handed")).toBe(false);
      const later = e.work();
      const due = e.once("Standup", e.now() + 60_000);
      e.advance(1000);
      const second = e.begin(sent);
      const list = e.hand(second);
      expect(list?.overnight?.map((row) => row.taskId)).toEqual([later, early]);
      expect(list?.routines).toMatchObject([{ checkInId: due }]);
      e.publish(second, [early, later]);
      e.end(second);
      const next = fire();
      expect(e.hand(e.begin(next))?.overnight).toEqual([]);
    });

    it("#5962: a sent brief crossing midnight freezes only the new day's routines", () => {
      const { e, first, fire } = morning(skipEmpty, [{ kind: "routines" }]);
      e.publish(first);
      e.end(first);
      e.once("Today", e.now() + DAY + 60_000);
      const sent = fire();
      const next = e.once("Tomorrow", e.now() + DAY);
      e.advance(DAY - 60_000);
      const list = e.hand(e.begin(sent));
      expect(list?.routines).toMatchObject([{ checkInId: next }]);
      expect(list?.read.routines).toEqual({ handed: 1, total: 1 });
    });

    it("#5962: runs when a completion follows publication with the clock set back", () => {
      const { e, first, fire } = morning(skipEmpty, [{ kind: "overnight" }]);
      e.publish(first);
      e.end(first);
      e.advance(-1000);
      e.work();
      const brief = fire();
      expect(brief.events.some((event) => event.kind === "message.sent")).toBe(true);
      expect(e.hand(e.begin(brief))?.overnight).toEqual([]);
    });

    it("#5962: runs for an approval behind a question even when only tasks are selected", () => {
      const { e, first, fire } = morning(skipEmpty, [{ kind: "tasks" }]);
      e.publish(first);
      e.end(first);
      const taskId = e.ok("task.create", { botId: first.botId }).events[0]!.taskId;
      const { turnId } = e.begin(e.ok("message.send", { taskId, text: "Build." }));
      for (const kind of ["question", "approval"]) {
        e.ok("turn.request", {
          turnId,
          requestId: kind,
          kind,
          prompt: "Ready?",
          options: [],
          status: "open",
        });
      }
      const brief = fire();
      expect(brief.events.some((event) => event.kind === "message.sent")).toBe(true);
      expect(e.hand(e.begin(brief))?.tasks).toEqual([]);
    });

    it.each([
      "missing completion",
      "missing bot",
      "partial publication",
      "missing publication",
      "invalid handoff",
      "missing latest run",
      "unreported work",
    ])("#5962: runs with incomplete evidence (%s)", (problem) => {
      const { e, first, fire, checkInId } = morning(skipEmpty, [{ kind: "overnight" }]);
      e.publish(first);
      e.end(first);
      if (problem === "missing latest run" || problem === "unreported work") {
        e.advance(1000);
        if (problem === "unreported work") e.work();
        const second = problem === "missing latest run" ? e.run(checkInId) : e.begin(fire());
        if (problem === "unreported work") {
          expect(e.hand(second)?.overnight).toHaveLength(1);
          e.publish(second);
        }
        e.end(second);
      }
      const db = new DatabaseSync(e.path);
      try {
        if (problem === "invalid handoff") db.exec("UPDATE brief_handoffs SET sources_json = '{'");
        else if (problem === "missing latest run")
          db.exec("DELETE FROM check_in_runs WHERE rowid = (SELECT MAX(rowid) FROM check_in_runs)");
        else if (problem === "missing completion" || problem === "missing bot") {
          const taskId = e.work();
          if (problem === "missing completion")
            db.prepare("UPDATE turns SET ended_at = NULL WHERE task_id = ?").run(taskId);
          else db.prepare("UPDATE tasks SET bot_id = 'gone' WHERE id = ?").run(taskId);
        } else if (problem !== "unreported work") {
          const value = problem === "missing publication" ? null : JSON.stringify({ checkInId });
          db.prepare("UPDATE messages SET brief_json = ? WHERE turn_id = ?").run(
            value,
            first.turnId,
          );
        }
      } finally {
        db.close();
      }
      expect(fire().events.some((event) => event.kind === "message.sent")).toBe(true);
    });
  });

  it.each(["question", "approval", "failed task", "routine"])(
    "#5962: runs for a %s even when every other selected source is empty",
    (kind) => {
      const { e, first, fire } = morning();
      e.publish(first);
      e.end(first);
      e.reopen();
      expect(fire().events[0]?.payload.run).toMatchObject({ status: "skipped-empty" });
      e.advance(1000);
      if (kind === "routine") {
        e.once("Standup", e.now() + DAY + 60_000);
      } else {
        const taskId = e.ok("task.create", { botId: first.botId }).events[0]!.taskId;
        const turn = e.begin(e.ok("message.send", { taskId, text: "Build." }));
        if (kind === "failed task") e.end(turn, "failed");
        else
          e.ok("turn.request", {
            turnId: turn.turnId,
            requestId: "r1",
            kind,
            prompt: "Ready?",
            options: [],
            status: "open",
          });
      }
      const material = e.hand(e.begin(fire()));
      const key = kind === "failed task" ? "failed" : `${kind}s`;
      expect(material?.read).toMatchObject({ [key]: { handed: 1, total: 1 } });
      expect(material?.overnight).toEqual([]);
    },
  );

  it.each(["failed", "unpublished", "edited", "read error"])(
    "#5962: runs on an uncertain morning and can skip again after recovery (%s)",
    (kind) => {
      const { e, first, fire, checkInId } = morning();
      if (kind !== "unpublished") e.publish(first);
      e.end(first, kind === "failed" ? "failed" : "finished");
      if (kind === "edited") e.ok("checkin.update", { checkInId, reads: ALL_READS });
      let threw = false;
      if (kind === "read error") {
        const prepare = DatabaseSync.prototype.prepare;
        const spy = vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (
          this: DatabaseSync,
          sql: string,
        ) {
          if (!threw && sql.startsWith("SELECT fired.sequence")) {
            threw = true;
            throw new Error("Read failed.");
          }
          return prepare.call(this, sql);
        });
        onTestFinished(() => spy.mockRestore());
      }
      const retry = e.begin(fire());
      expect(threw).toBe(kind === "read error");
      expect(e.hand(retry)?.read.bots).toBe(0);
      e.publish(retry);
      e.end(retry);
      expect(fire().events[0]?.payload.run).toMatchObject({ status: "skipped-empty" });
    },
  );
});

describe("what a brief's run reads, on the record", () => {
  it("#2531: home and remote briefs each start at their own last published brief", () => {
    const e = desk();
    const id = e.routine();
    const publish = (machine: string | null) => {
      const db = new DatabaseSync(e.path);
      db.prepare("UPDATE bots SET works_on = ? WHERE id = 'bot-1'").run(machine);
      db.close();
      const run = e.run(id);
      e.publish(run);
      e.end(run);
      e.advance(1000);
      return run.material?.read.since;
    };
    const home = e.now();
    publish(null);
    const remote = e.now();
    publish("laptop");
    expect(publish(null)).toBe(home);
    expect(publish("desktop")).toBe(remote);
  });

  it("#3365: overnight starts at the last run that published: a run between that published nothing and failed hides nothing", () => {
    const e = desk();
    const id = e.routine();
    const monday = e.now();
    const first = e.run(id);
    e.publish(first);
    e.end(first);
    e.advance(DAY / 2);
    const afternoon = e.work();
    e.advance(DAY / 2);
    const tuesday = e.run(id);
    e.end(tuesday, "failed");
    e.advance(DAY);
    const wednesday = e.run(id);
    expect(wednesday.material?.read.since).toBe(monday);
    expect(wednesday.material?.overnight?.map((entry) => entry.taskId)).toContain(afternoon);
  });

  it("#3365: a run that published and then failed still moves the start, to when that run began", () => {
    const e = desk();
    const id = e.routine();
    const earlier = e.work();
    e.advance(200);
    const start = e.now();
    const first = e.run(id);
    e.advance(200);
    const meanwhile = e.work();
    e.advance(500);
    e.publish(first);
    e.end(first, "failed");
    e.advance(500);
    const later = e.run(id);
    expect(later.material?.read.since).toBe(start);
    const listed = later.material?.overnight?.map((entry) => entry.taskId);
    expect(listed).not.toContain(earlier);
    expect(listed).toContain(meanwhile);
  });

  it("#3365: a first brief that waited in the queue reads a day back from when its turn began", () => {
    const e = desk();
    const id = e.routine();
    const old = e.work();
    e.advance(DAY - 1000);
    const fired = e.ok("checkin.run", { checkInId: id });
    e.advance(2500);
    const material = e.hand(e.begin(fired));
    expect(material?.read.since).toBe(e.now() - DAY);
    expect(material?.overnight?.map((entry) => entry.taskId)).not.toContain(old);
  });

  it("#3365: a pending retry of the person's in a one-task routine's task: the run keeps its own turn and reads from the last publication", () => {
    const e = desk();
    const old = e.work();
    e.advance(3 * DAY);
    const id = e.routine("one-task");
    const first = e.run(id);
    e.publish(first);
    e.end(first);
    e.advance(100);
    const personal = e.begin(e.ok("message.send", { taskId: first.taskId, text: "Look." }));
    e.ok("turn.end", {
      turnId: personal.turnId,
      status: "failed",
      failureKind: "usage-limit",
      failureMessage: "Later.",
      resetsAt: e.now() + 90_000,
    });
    e.ok("turn.retry.schedule", { turnId: personal.turnId });
    e.advance(1000);
    const next = e.run(id);
    expect(next.ran.turnId).toBe(next.turnId);
    expect(next.material?.read.since).toBe(e.now() - 1100);
    expect(next.material?.overnight?.map((entry) => entry.taskId)).not.toContain(old);
  });

  it("#3365: a brief's own runs are never another brief's overnight work", () => {
    const e = desk();
    const job = e.work();
    e.advance(100);
    const first = e.run(e.routine());
    e.publish(first, [job]);
    e.end(first);
    e.advance(100);
    const later = e.run(e.routine());
    expect(later.material?.overnight?.map((entry) => entry.taskId)).toEqual([job]);
  });

  it("#3365: a task that mixes brief runs and ordinary turns gives only its ordinary reply and files", () => {
    const e = desk();
    const id = e.routine("one-task");
    const first = e.run(id);
    e.publish(first);
    e.end(first);
    e.advance(250);
    const normal = e.begin(e.ok("message.send", { taskId: first.taskId, text: "Other work." }));
    e.ok("turn.message", {
      turnId: normal.turnId,
      messageId: randomUUID(),
      text: "Ordinary reply.",
      whole: true,
    });
    e.file(first.taskId, "ordinary.txt");
    e.end(normal);
    e.advance(250);
    const second = e.run(id);
    e.file(second.taskId, "brief.txt");
    e.publish(second);
    e.end(second);
    e.advance(250);
    const next = e.run(e.routine());
    const seen = next.material?.overnight?.find((entry) => entry.taskId === first.taskId);
    expect(seen?.reply?.text).toBe("Ordinary reply.");
    expect(seen?.files.map((each) => each.name)).toEqual(["ordinary.txt"]);
  });

  it("#3365: a routine deleted and waiting for Undo hands its run nothing", () => {
    const e = desk();
    const id = e.routine();
    const fired = e.ok("checkin.run", { checkInId: id });
    const ids = e.begin(fired);
    e.ok("checkin.remove", { checkInId: id });
    expect(e.record().readers()["brief.material"]?.(ids)).toEqual({
      refused: "Call start_brief before publish_brief. A brief routine's run doesn't need it.",
    });
    expect(e.hand(ids)).toBeUndefined();
    expect(e.record().view((state) => state.briefHandoff(ids.turnId))).toBeUndefined();
  });

  it("#3365: a run a restart puts back keeps the hand-off it was first given, and is told nothing newer", () => {
    const e = desk();
    const id = e.routine();
    const run = e.run(id);
    const handed = e.record().view((state) => state.briefHandoff(run.turnId));
    e.advance(100);
    const later = e.work();
    e.reopen();
    const recovered = e.ok("turns.recover", {}).events.map((event) => event.kind);
    expect(recovered).toEqual(["turn.recovering"]);
    const resumed = e.ok("turn.resume", {
      turnId: run.turnId,
      subscriptionId: "codex",
      folder: "/work",
    });
    expect(resumed.events.map((event) => event.kind)).toContain("turn.resumed");
    const again = e.hand(run);
    expect(e.record().view((state) => state.briefHandoff(run.turnId))).toEqual(handed);
    expect(again?.overnight?.map((entry) => entry.taskId)).not.toContain(later);
  });

  it("#3365: numbers each source once by what it is: two tasks of one name get two numbers, one cited twice keeps its number", () => {
    const e = desk();
    const a = e.work("Build");
    const b = e.work("Build");
    e.advance(100);
    const run = e.run(e.routine());
    expect(e.publish(run, [a, b, a]).text).toContain("- Work [1, 2]");
  });
});

describe("a brief's run while its session opens", () => {
  it("#3365: an earlier routine added while the session opens cannot displace the twentieth routine", async () => {
    const e = await engine();
    const make = (minute: number) =>
      e.commit("checkin.create", {
        botId: "bo",
        name: `Routine ${minute}`,
        text: "Go.",
        schedule: { kind: "cron", expression: `${minute} 9 * * *`, timeZone: "UTC" },
      }).receipt.made[0]!;
    const original = Array.from({ length: MAX_BRIEF_LISTED }, (_, i) => make(i + 1));
    const gate = e.holdNext();
    const pending = e.brief([{ kind: "routines" }]);
    await gate.opened;
    let earlier: string;
    try {
      earlier = make(0);
    } finally {
      gate.release();
    }
    const run = await pending;
    expect(run.listed.routines?.map((entry) => entry.source.id)).toEqual(original);
    expect(run.listed.routines_total).toBe(original.length);
    expect(await run.call(row({ kind: "routine", id: earlier }, "today"))).toEqual({
      text: `The routine ${earlier} was not handed to this run.`,
      error: true,
    });
    expect((await run.call(row({ kind: "routine", id: original.at(-1)! }, "today"))).error).toBe(
      false,
    );
  });

  it("#3365: a plain run whose routine becomes a brief while its session opens is handed nothing and cannot publish", async () => {
    const e = await engine();
    const id = e.routine("plain");
    const gate = e.holdNext();
    const pending = e.run(id);
    await gate.opened;
    try {
      expect(
        e.commit("checkin.update", {
          checkInId: id,
          purpose: "brief",
          reads: ALL_READS,
          deliver: { chat: true, phone: false },
        }).receipt.error,
      ).toBeNull();
    } finally {
      gate.release();
    }
    const run = await pending;
    expect(run.context ?? "").not.toContain("<brief-material>");
    expect(await run.call({ title: "Brief", ...EMPTY })).toEqual({
      text: "Call start_brief before publish_brief. A brief routine's run doesn't need it.",
      error: true,
    });
  });

  it("#3365: work that finishes while the session opens is not handed to the run", async () => {
    const e = await engine();
    const later = await e.task(
      "bo",
      "Sweep the yard.",
      [HOLD],
      (event) => event.kind === "turn.began",
    );
    await vi.waitFor(() => expect(e.held).toHaveLength(1));
    const gate = e.holdNext();
    const pending = e.brief([{ kind: "overnight" }]);
    await gate.opened;
    try {
      e.clock.advance(1000);
      const done = until(e.record, (event) => ended(event) && event.taskId === later);
      e.held.shift()!();
      await done;
    } finally {
      gate.release();
    }
    const run = await pending;
    expect(run.listed.overnight?.map((entry) => entry.source.id)).not.toContain(later);
    expect(await run.call(row({ kind: "task", id: later }))).toEqual({
      text: `The task ${later} was not handed to this run.`,
      error: true,
    });
  });

  it("#3365: a bot closed while the session opens is gone from what the run is told", async () => {
    const e = await engine();
    const gate = e.holdNext();
    const pending = e.brief();
    await gate.opened;
    try {
      expect(e.commit("bot.update", { botId: "bo", closedTo: ["ada"] }).receipt.error).toBeNull();
    } finally {
      gate.release();
    }
    const run = await pending;
    expect(run.listed.overnight?.map((entry) => entry.source.id)).not.toContain(e.ids.build);
    expect(run.context ?? "").not.toContain("Fixed it.");
  });

  it("#3365: a routine narrowed to questions while the session opens is told no overnight work", async () => {
    const e = await engine();
    const id = e.routine(ALL_READS);
    const gate = e.holdNext();
    const pending = e.run(id);
    await gate.opened;
    try {
      expect(
        e.commit("checkin.update", { checkInId: id, reads: [{ kind: "questions" }] }).receipt.error,
      ).toBeNull();
    } finally {
      gate.release();
    }
    const run = await pending;
    expect(run.listed.overnight ?? []).toEqual([]);
    expect(run.listed.questions).toHaveLength(1);
    expect(run.context ?? "").not.toContain("Fixed it.");
  });
});

describe("a brief's hand-off and its turn", () => {
  it("#3365: purging the brief's bot removes its runs' hand-offs with their tasks", async () => {
    const e = await engine();
    const run = await e.brief();
    const handoff = () => e.record.view((state) => state.briefHandoff(run.turnId));
    expect(handoff()).toBeDefined();
    const done = until(e.record, (event) => ended(event) && event.taskId === run.taskId);
    e.held.shift()!();
    await done;
    expect(e.commit("bot.remove", { botId: "ada" }).receipt.error).toBeNull();
    await vi.waitFor(() =>
      expect(e.record.view((state) => state.bot("ada")?.status)).toBe("removed"),
    );
    expect(e.commit("bot.purge", { botId: "ada" }).receipt.error).toBeNull();
    await vi.waitFor(() => expect(e.record.view((state) => state.bot("ada"))).toBeUndefined());
    expect(handoff()).toBeUndefined();
  });

  it("#3365: a question whose id is longer than a tool's ids is handed by a short id, and cited and answered by it", async () => {
    const e = await engine();
    const long = `acp:${"a".repeat(253)}`;
    const asked = await e.task(
      "bo",
      "Review it.",
      [
        [
          {
            type: "ask",
            kind: "question",
            id: long,
            prompt: "Ready to review?",
            options: [{ id: "yes", label: "Yes" }],
          },
        ],
      ],
      opened,
    );
    const run = await e.brief([{ kind: "questions" }]);
    const source = run.listed.questions?.find(
      (entry) => entry.prompt === "Ready to review?",
    )?.source;
    expect(source).toBeDefined();
    expect(String(source!.id).length).toBeLessThanOrEqual(256);
    const answer = await run.call({
      title: "Brief",
      ...EMPTY,
      needs_you: [
        {
          text: "Bo asks to review.",
          sources: [source!],
          answers: [{ turn_id: source!.turn_id, id: source!.id }],
        },
      ],
    });
    expect(answer.error).toBe(false);
    const [item] = e.briefs(run.taskId)[0]!.brief!.sections.needsYou;
    const turnId = e.record.snapshot(asked).turns[0]!.id;
    expect(item!.sources).toEqual([
      { kind: "request", turnId, requestId: long, taskId: asked, botId: "bo" },
    ]);
    expect(item!.actions).toEqual([{ kind: "answer", turnId, requestId: long, taskId: asked }]);
  });

  it("#3365: a call made for a run that has ended is refused, even while a later run of the same routine goes on", async () => {
    const e = await engine();
    const id = e.routine([{ kind: "overnight" }], "one-task");
    const first = await e.run(id, [HOLD, HOLD]);
    const ticket = first.session.toolServer?.ticket?.(first.turnId, "late-call");
    expect(ticket).toBeDefined();
    const done = until(e.record, (event) => ended(event) && event.payload.turnId === first.turnId);
    e.held.shift()!();
    await done;
    const given = e.contexts.length;
    const began = until(
      e.record,
      (event) => event.kind === "turn.began" && event.taskId === first.taskId,
    );
    e.commit("checkin.run", { checkInId: id });
    await began;
    await vi.waitFor(() => expect(e.contexts).toHaveLength(given + 1));
    expect(await first.call({ title: "Late", ...EMPTY }, ticket)).toEqual({
      text: "That run is over: a brief is published only from the run it was handed to.",
      error: true,
    });
    expect(e.briefs(first.taskId)).toEqual([]);
    expect((await first.call({ title: "Now", ...EMPTY })).error).toBe(false);
  });
});

describe("#3537: a brief scheduled in a chat with a pending retry", () => {
  const waiting = (queued: boolean) => {
    const e = desk();
    const taskId = e.work();
    const { turnId, botId } = e.begin(e.ok("message.send", { taskId, text: "Continue." }));
    const slot = e.now() + 60_000;
    const resetsAt = slot + (queued ? -1000 : 1000);
    e.ok("turn.end", {
      turnId,
      status: "failed",
      failureKind: "usage-limit",
      failureMessage: "Later.",
      resetsAt,
    });
    e.ok("turn.retry.schedule", { turnId });
    const checkInId = e.ok("checkin.create", {
      botId,
      taskId,
      target: "one-task",
      name: "Morning",
      text: "Today",
      purpose: "brief",
      reads: ALL_READS,
      deliver: { chat: true, phone: false },
      schedule: { kind: "cron", expression: "1 0 * * *", timeZone: "UTC" },
    }).receipt.made[0]!;
    e.advance(slot - e.now());
    if (queued) e.ok("turn.retry", { turnId });
    return { e, taskId, turnId, checkInId, slot };
  };

  it.each(["scheduled", "queued"])(
    "#3537: the brief skips as busy and the person's %s retry still runs",
    (state) => {
      const { e, taskId, turnId, checkInId, slot } = waiting(state === "queued");
      const retry = () => e.record().view((view) => view.retryOf(turnId));
      expect(retry()?.state).toBe(state);
      const fired = e.ok("checkin.fire", { checkInId, slot });
      expect(fired.events.map((event) => event.kind)).toEqual(["checkin.ran"]);
      expect(fired.events[0]?.payload.run).toMatchObject({
        taskId,
        turnId: null,
        status: "skipped-busy",
        reason: "A retry is waiting in this chat.",
      });
      expect(e.record().view((view) => view.checkIn(checkInId)?.nextRunAt)).toBe(slot + DAY);
      expect(retry()?.state).toBe(state);
      if (state === "scheduled") {
        e.advance(1000);
        e.ok("turn.retry", { turnId });
      }
      const retryTurnId = retry()!.retryTurnId!;
      e.ok("turn.begin", { turnId: retryTurnId, subscriptionId: "codex", folder: "/work" });
      expect(e.record().view((view) => view.runningTurn(taskId)?.id)).toBe(retryTurnId);
    },
  );

  it.each(["manual brief", "scheduled plain routine"])(
    "#3537: a %s still sends its message in place of the retry",
    (kind) => {
      const { e, turnId, checkInId, slot } = waiting(false);
      if (kind === "scheduled plain routine") e.ok("checkin.update", { checkInId, purpose: null });
      const sent =
        kind === "manual brief"
          ? e.ok("checkin.run", { checkInId })
          : e.ok("checkin.fire", { checkInId, slot });
      expect(sent.events.find((event) => event.kind === "message.sent")?.payload.checkInId).toBe(
        checkInId,
      );
      expect(e.record().view((view) => view.retryOf(turnId)?.state)).toBe("cancelled");
    },
  );
});

describe("#3537: a brief's run and the phone", () => {
  type Change =
    | "unchanged"
    | "deleted"
    | "purged"
    | "plain"
    | "failed"
    | "phone on"
    | "phone on, then deleted"
    | "phone on, then off";
  /**
   * The notification the end of a brief routine's run in its own chat is, after `change` made while
   * the run was going: the routine made with the phone off, the run handed its brief, then it
   * published one, or only replied in words.
   */
  const ending = (change: Change, published: boolean) => {
    const e = desk();
    const checkInId = e.routine("one-task");
    if (change.startsWith("phone on")) {
      e.ok("checkin.update", { checkInId, deliver: { chat: true, phone: true } });
    }
    const run = e.run(checkInId);
    if (published) expect(e.publish(run).brief).toBeDefined();
    else e.ok("turn.message", { turnId: run.turnId, messageId: randomUUID(), text: "Done." });
    if (change === "deleted" || change === "purged" || change === "phone on, then deleted") {
      e.ok("checkin.remove", { checkInId });
    }
    if (change === "purged") {
      e.advance(60 * 60 * 1000 + 1000);
      e.ok("checkin.purge", { checkInId });
      e.reopen();
    }
    if (change === "plain") e.ok("checkin.update", { checkInId, purpose: null });
    if (change === "phone on, then off") {
      e.ok("checkin.update", { checkInId, deliver: { chat: true, phone: false } });
    }
    const ended = e
      .end(run, change === "failed" ? "failed" : "finished")
      .events.find((event) => event.kind === "turn.ended")!;
    expect(e.record().view((state) => state.briefHandoff(run.turnId))).toBeDefined();
    return e.record().view((state) => pushKindOf(ended, state)) ?? "nothing";
  };
  const CASES: [Change, "nothing" | "routine" | "failed"][] = [
    ["unchanged", "nothing"],
    ["deleted", "nothing"],
    ["purged", "nothing"],
    ["plain", "nothing"],
    ["failed", "failed"],
    ["phone on", "routine"],
    ["phone on, then deleted", "nothing"],
    ["phone on, then off", "nothing"],
  ];

  it.each(CASES)(
    "#3537: one that published its brief, its routine %s while it ran, sends %s",
    (change, kind) => expect(ending(change, true)).toBe(kind),
  );

  it.each(CASES)(
    "#3537: one that ended without publishing, only replying, its routine %s while it ran, sends %s",
    (change, kind) => expect(ending(change, false)).toBe(kind),
  );

  it.each(["kept", "deleted", "made a brief with phone off"])(
    "#3537: an ordinary routine's run, its routine %s while it ran, is handed no brief and notifies as before",
    (change) => {
      const e = desk();
      const checkInId = e.plain("Review", "30 7 * * *");
      const run = e.run(checkInId);
      e.ok("turn.message", { turnId: run.turnId, messageId: randomUUID(), text: "Done." });
      if (change === "deleted") e.ok("checkin.remove", { checkInId });
      if (change === "made a brief with phone off") {
        e.ok("checkin.update", {
          checkInId,
          purpose: "brief",
          reads: ALL_READS,
          deliver: { chat: true, phone: false },
        });
      }
      const ended = e.end(run).events.find((event) => event.kind === "turn.ended")!;
      expect(e.record().view((state) => state.briefHandoff(run.turnId))).toBeUndefined();
      expect(e.record().view((state) => pushKindOf(ended, state))).toBe("routine");
    },
  );

  it.each(["question", "approval"] as const)(
    "#3537: a %s a brief's run asks still notifies, the phone off and its routine deleted",
    (kind) => {
      const e = desk();
      const checkInId = e.routine("one-task");
      const run = e.run(checkInId);
      e.ok("checkin.remove", { checkInId });
      const asked = e.ok("turn.request", {
        turnId: run.turnId,
        requestId: "r1",
        kind,
        prompt: "Go on?",
        options: [],
        status: "open",
      });
      const changed = asked.events.find((event) => event.kind === "request.changed")!;
      expect(e.record().view((state) => pushKindOf(changed, state))).toBe(kind);
    },
  );
});

describe("routines due today, as a brief's source", () => {
  /** A routine as a brief's run lists it, by its id and when it runs. */
  const due = (material: { routines?: { checkInId: string; at: number }[] } | undefined) =>
    material?.routines?.map((entry) => [entry.checkInId, entry.at]);
  const at = (iso: string) => Date.parse(iso);

  it("#3365: lists the routines due later today by their next run; leaves out one due tomorrow, a paused one, the brief's own and one of a bot closed to it, and refuses each as it refuses a missing one", () => {
    const e = desk();
    e.bot("bot-2", "Bo");
    e.bot("bot-3", "Cy", ["bot-1"]);
    const brief = e.briefOn([{ kind: "routines" }]);
    const standup = e.plain("Standup", "0 9 * * *", "UTC", "bot-2");
    const water = e.plain("Water the plants", "0 15 * * *");
    const tomorrow = e.plain("Pay rent", "0 9 5 * *", "UTC", "bot-2");
    const paused = e.plain("Stretch", "0 10 * * *", "UTC", "bot-2");
    e.ok("checkin.disable", { checkInId: paused });
    const closed = e.plain("Party", "0 11 * * *", "UTC", "bot-3");
    const run = e.run(brief);
    expect(due(run.material)).toEqual([
      [standup, at("2024-10-04T09:00:00Z")],
      [water, at("2024-10-04T15:00:00Z")],
    ]);
    expect(run.material?.routines?.[0]).toEqual({
      checkInId: standup,
      name: "Standup",
      botId: "bot-2",
      bot: "Bo",
      at: at("2024-10-04T09:00:00Z"),
    });
    expect(run.material?.read).toEqual({
      since: e.now() - DAY,
      bots: 2,
      routines: { handed: 2, total: 2 },
    });
    for (const id of [tomorrow, paused, brief, closed, "nope"]) {
      expect(e.cite(run, [{ kind: "routine", id }]).error).toBe(
        `The routine ${id} was not handed to this run.`,
      );
    }
    expect(e.cite(run, [{ kind: "routine", id: standup }]).error).toBeNull();
    const [published] = e
      .record()
      .snapshot(run.taskId)
      .messages.filter((each) => each.brief !== undefined);
    expect(published!.brief!.sections.today).toEqual([
      {
        text: "Due.",
        sources: [
          { kind: "routine", checkInId: standup, botId: "bot-2", at: at("2024-10-04T09:00:00Z") },
        ],
      },
    ]);
    expect(published!.text).toBe(
      [
        "# Brief",
        "## Needs you",
        "Nothing needs you.",
        "## Today",
        "- Due. [1]",
        "Read 2 routines due today.",
        "**Sources**",
        "1. Bo's routine “Standup”, due 2024-10-04 09:00 (UTC)",
      ].join("\n\n"),
    );
  });

  it("#3365: today ends at midnight in the brief's own time zone, not the computer's or UTC's", () => {
    const e = desk();
    // 05:30 in Kolkata as the run begins; midnight there is 18:30 UTC.
    const brief = e.briefOn([{ kind: "routines" }], "30 7 * * *", "Asia/Kolkata");
    const late = e.plain("Late", "30 23 * * *", "Asia/Kolkata");
    const early = e.plain("Early", "30 0 * * *", "Asia/Kolkata");
    const evening = e.plain("Evening in UTC", "30 20 * * *", "UTC");
    const run = e.run(brief);
    expect(due(run.material)).toEqual([[late, at("2024-10-04T18:00:00Z")]]);
    for (const id of [early, evening]) {
      expect(e.cite(run, [{ kind: "routine", id }]).error).toBe(
        `The routine ${id} was not handed to this run.`,
      );
    }
    expect(e.cite(run, [{ kind: "routine", id: late }]).error).toBeNull();
    const published = e
      .record()
      .snapshot(run.taskId)
      .messages.find((each) => each.brief !== undefined)!;
    expect(published.text).toContain(
      "1. Bot's routine “Late”, due 2024-10-04 23:30 (Asia/Kolkata)",
    );
  });

  it("#3365: 21 routines due today: 20 handed, the 21st refused, and the line says 20 of 21", () => {
    const e = desk();
    const brief = e.briefOn([{ kind: "routines" }]);
    const ids = Array.from({ length: 21 }, (_, n) => e.plain(`R${n + 1}`, `${n + 1} 9 * * *`));
    const run = e.run(brief);
    expect(run.material?.routines?.map((entry) => entry.checkInId)).toEqual(ids.slice(0, 20));
    expect(run.material?.read.routines).toEqual({ handed: 20, total: 21 });
    expect(e.cite(run, [{ kind: "routine", id: ids[20]! }]).error).toBe(
      `The routine ${ids[20]} was not handed to this run.`,
    );
    expect(e.cite(run, [{ kind: "routine", id: ids[0]! }]).error).toBeNull();
    const published = e
      .record()
      .snapshot(run.taskId)
      .messages.find((each) => each.brief !== undefined)!;
    expect(published.text).toContain("\n\nRead 20 of 21 routines due today.\n\n");
  });

  it("#3365: a routine narrowed mid-run to overnight is told no routines and refuses one, its summary as handed", () => {
    const e = desk();
    const brief = e.briefOn([{ kind: "overnight" }, { kind: "routines" }]);
    const job = e.work();
    const standup = e.plain("Standup", "0 9 * * *");
    e.advance(100);
    const run = e.run(brief);
    expect(due(run.material)).toEqual([[standup, at("2024-10-04T09:00:00Z")]]);
    e.ok("checkin.update", { checkInId: brief, reads: [{ kind: "overnight" }] });
    expect(e.hand(run)?.routines).toBeUndefined();
    expect(e.cite(run, [{ kind: "routine", id: standup }]).error).toBe(
      "This brief reads no routines.",
    );
    const published = e.publish(run, [job]);
    expect(published.brief?.read).toEqual({
      since: expect.any(Number),
      bots: 1,
      overnight: { handed: 1, total: 1 },
      routines: { handed: 1, total: 1 },
    });
    expect(published.text).toContain(
      "Read 1 bot's work since the last brief: 1 task and 1 routine due today.",
    );
  });

  it("#3365: rechecks at publish what it was handed: a routine paused, deleted, of a bot closed since or no longer due today is refused", () => {
    const e = desk();
    e.bot("bot-2", "Bo");
    const brief = e.briefOn([{ kind: "routines" }]);
    const paused = e.plain("Stretch", "0 9 * * *", "UTC", "bot-2");
    const deleted = e.plain("Standup", "0 10 * * *", "UTC", "bot-2");
    const moved = e.plain("Review", "0 11 * * *", "UTC", "bot-2");
    const closed = e.plain("Plan", "0 12 * * *", "UTC", "bot-2");
    const own = e.plain("Water the plants", "0 13 * * *");
    const run = e.run(brief);
    expect(run.material?.routines?.map((entry) => entry.checkInId)).toEqual([
      paused,
      deleted,
      moved,
      closed,
      own,
    ]);
    e.ok("checkin.disable", { checkInId: paused });
    expect(e.cite(run, [{ kind: "routine", id: paused }]).error).toBe(
      `The routine ${paused} is paused.`,
    );
    e.ok("checkin.remove", { checkInId: deleted });
    expect(e.cite(run, [{ kind: "routine", id: deleted }]).error).toBe(
      `No routine ${deleted} is one this brief may read.`,
    );
    e.ok("checkin.update", {
      checkInId: moved,
      schedule: { kind: "cron", expression: "0 11 5 * *", timeZone: "UTC" },
    });
    expect(e.cite(run, [{ kind: "routine", id: moved }]).error).toBe(
      `The routine ${moved} is no longer due today.`,
    );
    e.ok("bot.update", { botId: "bot-2", closedTo: ["bot-1"] });
    // The same words as a routine deleted: which it was is not told.
    expect(e.cite(run, [{ kind: "routine", id: closed }]).error).toBe(
      `No routine ${closed} is one this brief may read.`,
    );
    expect(e.cite(run, [{ kind: "routine", id: own }]).error).toBeNull();
  });

  it("#3365: a routine due when the run was handed its list that runs before the brief publishes is cited at the time it was due", () => {
    const e = desk();
    e.bot("bot-2", "Bo");
    const brief = e.briefOn([{ kind: "routines" }]);
    const standup = e.plain("Standup", "0 9 * * *", "UTC", "bot-2");
    const run = e.run(brief);
    const nine = at("2024-10-04T09:00:00Z");
    e.advance(nine + 60_000 - e.now());
    e.ok("checkin.fire", { checkInId: standup, slot: nine });
    expect(e.record().view((state) => state.checkIn(standup)?.nextRunAt)).toBe(
      at("2024-10-05T09:00:00Z"),
    );
    expect(e.cite(run, [{ kind: "routine", id: standup }]).error).toBeNull();
    const published = e
      .record()
      .snapshot(run.taskId)
      .messages.find((each) => each.brief !== undefined)!;
    expect(published.brief!.sections.today[0]!.sources).toEqual([
      { kind: "routine", checkInId: standup, botId: "bot-2", at: nine },
    ]);
    expect(published.text).toContain("1. Bo's routine “Standup”, due 2024-10-04 09:00 (UTC)");
  });

  it("#3365: one moved to tomorrow before its time is refused, after its old time too; one paused or deleted after it ran is refused", () => {
    const e = desk();
    e.bot("bot-2", "Bo");
    const brief = e.briefOn([{ kind: "routines" }]);
    const nine = at("2024-10-04T09:00:00Z");
    const moved = e.plain("Review", "0 9 * * *", "UTC", "bot-2");
    const paused = e.plain("Stretch", "0 9 * * *", "UTC", "bot-2");
    const deleted = e.plain("Standup", "0 9 * * *", "UTC", "bot-2");
    const run = e.run(brief);
    expect(run.material?.routines).toHaveLength(3);
    e.ok("checkin.update", {
      checkInId: moved,
      schedule: { kind: "cron", expression: "0 9 5 * *", timeZone: "UTC" },
    });
    expect(e.cite(run, [{ kind: "routine", id: moved }]).error).toBe(
      `The routine ${moved} is no longer due today.`,
    );
    e.advance(nine + 60_000 - e.now());
    for (const id of [paused, deleted]) e.ok("checkin.fire", { checkInId: id, slot: nine });
    // Its old time has passed, and it never ran then.
    expect(e.cite(run, [{ kind: "routine", id: moved }]).error).toBe(
      `The routine ${moved} is no longer due today.`,
    );
    e.ok("checkin.disable", { checkInId: paused });
    expect(e.cite(run, [{ kind: "routine", id: paused }]).error).toBe(
      `The routine ${paused} is paused.`,
    );
    e.ok("checkin.remove", { checkInId: deleted });
    expect(e.cite(run, [{ kind: "routine", id: deleted }]).error).toBe(
      `No routine ${deleted} is one this brief may read.`,
    );
  });

  it("#3365: a one-time routine due when the run got its list that runs before the brief publishes is off with no reason, and cited at the time it was due", () => {
    const e = desk();
    e.bot("bot-2", "Bo");
    const brief = e.briefOn([{ kind: "routines" }]);
    const nine = at("2024-10-04T09:00:00Z");
    const call = e.once("Call", nine, "bot-2");
    const run = e.run(brief);
    e.advance(nine + 60_000 - e.now());
    e.ok("checkin.fire", { checkInId: call, slot: nine });
    const off = e.record().view((state) => state.checkIn(call));
    expect([off?.enabled, off?.pausedReason, off?.nextRunAt]).toEqual([false, null, null]);
    expect(e.cite(run, [{ kind: "routine", id: call }]).error).toBeNull();
    const published = e
      .record()
      .snapshot(run.taskId)
      .messages.find((each) => each.brief !== undefined)!;
    expect(published.brief!.sections.today[0]!.sources).toEqual([
      { kind: "routine", checkInId: call, botId: "bot-2", at: nine },
    ]);
    expect(published.text).toContain("1. Bo's routine “Call”, due 2024-10-04 09:00 (UTC)");
  });

  it("#3365: a one-time routine the person turned off or deleted before its time is refused, and one put back after its time, never run then, is refused", () => {
    const e = desk();
    e.bot("bot-2", "Bo");
    const brief = e.briefOn([{ kind: "routines" }]);
    const nine = at("2024-10-04T09:00:00Z");
    const off = e.once("Call", nine, "bot-2");
    const deleted = e.once("Visit", nine, "bot-2");
    const restored = e.once("Pick up", nine, "bot-2");
    const run = e.run(brief);
    expect(run.material?.routines).toHaveLength(3);
    // Half an hour before its time, so it can still be put back after it.
    e.advance(nine - 30 * 60_000 - e.now());
    e.ok("checkin.disable", { checkInId: off });
    e.ok("checkin.remove", { checkInId: deleted });
    e.ok("checkin.remove", { checkInId: restored });
    e.advance(nine + 60_000 - e.now());
    e.ok("checkin.restore", { checkInId: restored });
    const back = e.record().view((state) => state.checkIn(restored));
    expect([back?.enabled, back?.pausedReason]).toEqual([false, null]);
    expect(e.cite(run, [{ kind: "routine", id: off }]).error).toBe(`The routine ${off} is paused.`);
    expect(e.cite(run, [{ kind: "routine", id: deleted }]).error).toBe(
      `No routine ${deleted} is one this brief may read.`,
    );
    expect(e.cite(run, [{ kind: "routine", id: restored }]).error).toBe(
      `The routine ${restored} is no longer due today.`,
    );
  });

  it("#3365: a routine run since and of a bot closed since is refused as one deleted is", () => {
    const e = desk();
    e.bot("bot-2", "Bo");
    const brief = e.briefOn([{ kind: "routines" }]);
    const nine = at("2024-10-04T09:00:00Z");
    const standup = e.plain("Standup", "0 9 * * *", "UTC", "bot-2");
    const run = e.run(brief);
    e.advance(nine + 60_000 - e.now());
    e.ok("checkin.fire", { checkInId: standup, slot: nine });
    e.ok("bot.update", { botId: "bot-2", closedTo: ["bot-1"] });
    expect(e.cite(run, [{ kind: "routine", id: standup }]).error).toBe(
      `No routine ${standup} is one this brief may read.`,
    );
  });

  it("#3365: a hand-off stored with no due time for a routine is held to its next run, as before", () => {
    const e = desk();
    e.bot("bot-2", "Bo");
    const brief = e.briefOn([{ kind: "routines" }]);
    const nine = at("2024-10-04T09:00:00Z");
    const standup = e.plain("Standup", "0 9 * * *", "UTC", "bot-2");
    const water = e.plain("Water", "0 15 * * *", "UTC", "bot-2");
    const run = e.run(brief);
    const handed = e.record().view((state) => state.briefHandoff(run.turnId))!;
    expect(handed.sources).toEqual([
      { kind: "routine", id: standup, at: nine },
      { kind: "routine", id: water, at: at("2024-10-04T15:00:00Z") },
    ]);
    const db = new DatabaseSync(e.path);
    try {
      db.prepare("UPDATE brief_handoffs SET sources_json = ? WHERE turn_id = ?").run(
        JSON.stringify(handed.sources.map(({ at: _at, ...source }) => source)),
        run.turnId,
      );
    } finally {
      db.close();
    }
    e.advance(nine + 60_000 - e.now());
    e.ok("checkin.fire", { checkInId: standup, slot: nine });
    expect(e.cite(run, [{ kind: "routine", id: standup }]).error).toBe(
      `The routine ${standup} is no longer due today.`,
    );
    expect(e.cite(run, [{ kind: "routine", id: water }]).error).toBeNull();
  });

  it("#3365: a hand-off whose routine due time is not a finite number is not a hand-off", () => {
    const e = desk();
    const brief = e.briefOn([{ kind: "routines" }]);
    const standup = e.plain("Standup", "0 9 * * *");
    const ids = e.begin(e.ok("checkin.run", { checkInId: brief }));
    const hand = (due: unknown) =>
      e.record().commit({
        id: randomUUID(),
        kind: "brief.hand",
        payload: {
          turnId: ids.turnId,
          checkInId: brief,
          sources: [{ kind: "routine", id: standup, at: due }],
          read: { since: 0, bots: 1, routines: { handed: 1, total: 1 } },
        },
        at: e.now(),
      }).receipt;
    for (const due of ["9", Number.NaN, Number.POSITIVE_INFINITY, null]) {
      expect(hand(due).error).toBe("Bad hand-off.");
    }
    expect(e.record().view((state) => state.briefHandoff(ids.turnId))).toBeUndefined();
    expect(hand(at("2024-10-04T09:00:00Z")).error).toBeNull();
  });
});

describe("routines in a brief's read line", () => {
  const line = (read: Omit<BriefSummary, "since">) => readLine({ since: 0, ...read });
  const all = (handed: number, total = handed) => ({ handed, total });

  it("#3365: puts routines due today last, in the singular, the plural and as N of M, with the bots of every part", () => {
    expect(line({ bots: 3, overnight: all(12), questions: all(2), routines: all(2) })).toBe(
      "Read 3 bots' work since the last brief: 12 tasks, 2 questions waiting and 2 routines due today.",
    );
    expect(line({ bots: 1, overnight: all(1), routines: all(1) })).toBe(
      "Read 1 bot's work since the last brief: 1 task and 1 routine due today.",
    );
    expect(line({ bots: 2, failed: all(1), routines: all(3, 5) })).toBe(
      "Read 2 bots' work since the last brief: 1 failed task and 3 of 5 routines due today.",
    );
    expect(line({ bots: 1, overnight: all(1), routines: all(0) })).toBe(
      "Read 1 bot's work since the last brief: 1 task.",
    );
  });

  it("#3365: a brief that read only routines says how many are due today, with no bots", () => {
    expect(line({ bots: 1, routines: all(1) })).toBe("Read 1 routine due today.");
    expect(line({ bots: 2, routines: all(2) })).toBe("Read 2 routines due today.");
    expect(line({ bots: 4, routines: all(3, 5) })).toBe("Read 3 of 5 routines due today.");
    expect(line({ bots: 2, overnight: all(0), questions: all(0), routines: all(2) })).toBe(
      "Read 2 routines due today.",
    );
  });

  it("#3365: says Read nothing when every count is zero, routines included", () => {
    expect(line({ bots: 0, routines: all(0) })).toBe("Read nothing.");
    expect(line({ bots: 0, overnight: all(0), approvals: all(0), routines: all(0) })).toBe(
      "Read nothing.",
    );
  });
});

describe("a brief asked for in an ordinary turn", () => {
  const handoffOf = (record: EngineRecord, turnId: string) =>
    record.view((state) => state.briefHandoff(turnId));
  const startOf = (record: EngineRecord, turnId: string) =>
    record.view((state) => state.turn(turnId)?.startedAt);
  /** A tool's call that the tool server refused, or that failed outright, as one refusal. */
  const settle = async (call: Promise<{ text: string; error: boolean }>) => {
    try {
      return await call;
    } catch (error) {
      return { text: String(error), error: true };
    }
  };

  it("#3539: start_brief hands an ordinary turn every kind, from bots open to it only, and publish_brief stores a brief with no routine", async () => {
    const e = await engine();
    const { build, reply, fileId, question, approving, failed, secret } = e.ids;
    // Leave room for the next half hour even in a zone just short of midnight.
    if (new Date(e.clock.now()).getHours() === 23) e.clock.jump(3_600_000);
    const standup = e.commit("checkin.create", {
      botId: "bo",
      name: "Standup",
      text: "Standup notes.",
      schedule: { kind: "cron", expression: "30 * * * *", timeZone: "UTC" },
    }).receipt.made[0]!;
    const asked = await e.askFor();
    expect(handoffOf(e.record, asked.turnId)).toBeUndefined();
    const started = await asked.client.start();
    expect(started.error).toBe(false);
    expect(started.text).toContain(
      "This turn is handed the person's brief. Write it from the list below and nothing else, " +
        "then publish it with publish_brief, once.",
    );
    expect(started.text).toContain("Every row needs at least one source from the list");
    expect(started.listed).toMatchObject({
      overnight: [
        {
          bot: "Bo",
          source: { kind: "task", id: build },
          reply: { source: { kind: "message", id: reply }, text: "Fixed it." },
          files: [{ source: { kind: "file", id: fileId }, name: "notes.md" }],
        },
      ],
      overnight_total: 1,
      questions: [{ source: { kind: "request", id: "deploy", turn_id: question.turnId } }],
      questions_total: 1,
      tasks: expect.arrayContaining([
        expect.objectContaining({ source: { kind: "task", id: approving }, why: "approval" }),
        expect.objectContaining({ source: { kind: "task", id: failed }, why: "failed" }),
      ]),
      tasks_total: 2,
      routines: [{ bot: "Bo", name: "Standup", source: { kind: "routine", id: standup } }],
      routines_total: 1,
    });
    // Cy is closed to Ada: nothing of Cy's is listed.
    expect(started.text).not.toContain(secret);
    expect(started.text).not.toContain('"bot": "Cy"');
    // Kept for the turn with no routine, and the zone its day is told in.
    expect(handoffOf(e.record, asked.turnId)).toMatchObject({
      turnId: asked.turnId,
      taskId: asked.taskId,
      checkInId: null,
      timeZone: expect.any(String),
    });
    const answer = await asked.client.call({
      title: "Your evening",
      needs_you: [
        {
          text: "Bo asks whether to deploy now.",
          sources: [{ kind: "request", id: question.id, turn_id: question.turnId }],
          answers: [{ turn_id: question.turnId, id: question.id }],
        },
      ],
      today: [{ text: "Standup at half past.", sources: [{ kind: "routine", id: standup }] }],
      overnight: [{ text: "Bo fixed the build.", sources: [{ kind: "message", id: reply }] }],
    });
    expect(answer).toEqual({
      text: "Published the brief as your reply in this task. End your turn without repeating it.",
      error: false,
    });
    const [message] = e.briefs(asked.taskId);
    expect(message).toMatchObject({ role: "bot", turnId: asked.turnId });
    expect(message!.brief).toMatchObject({
      checkInId: null,
      title: "Your evening",
      read: {
        since: startOf(e.record, asked.turnId)! - DAY,
        bots: 1,
        overnight: { handed: 1, total: 1 },
        questions: { handed: 1, total: 1 },
        approvals: { handed: 1, total: 1 },
        failed: { handed: 1, total: 1 },
        routines: { handed: 1, total: 1 },
      },
    });
    expect(message!.brief?.sections.needsYou[0]?.actions).toEqual([
      { kind: "answer", turnId: question.turnId, requestId: "deploy", taskId: e.ids.asking },
    ]);
    expect(message!.text).toContain(
      "Read 1 bot's work since the last brief: 1 task, 1 question waiting, 1 approval waiting, " +
        "1 failed task and 1 routine due today.",
    );
    // Once a turn.
    expect(await asked.client.call({ title: "Again", ...EMPTY })).toEqual({
      text: "This run has already published its brief.",
      error: true,
    });
  });

  it("#3539: a source kind must be one the brief knows, even for names an object inherits", async () => {
    const e = await engine();
    const asked = await e.askFor();
    expect((await asked.client.start()).error).toBe(false);
    for (const kind of ["constructor", "toString", "__proto__"]) {
      const source = { kind, id: e.ids.build };
      expect((await asked.client.call(row(source))).error).toBe(true);
      const result = e.commit("brief.publish", {
        botId: "ada",
        taskId: asked.taskId,
        turnId: asked.turnId,
        title: "This morning",
        sections: { overnight: [{ text: "Work", sources: [source] }] },
      });
      expect(result.receipt.error).toBe("Unknown brief source.");
    }
    expect(e.briefs(asked.taskId)).toEqual([]);
  });

  it("#3539: a brief asked for in chat notifies the phone as a finished reply", async () => {
    const e = await engine();
    const asked = await e.askFor();
    expect((await asked.client.start()).error).toBe(false);
    expect((await asked.client.call({ title: "This morning", ...EMPTY })).error).toBe(false);
    const done = until(e.record, (event) => ended(event) && event.taskId === asked.taskId);
    e.held.shift()!();
    const event = await done;
    expect(event.payload).toMatchObject({ turnId: asked.turnId, status: "finished" });
    expect(handoffOf(e.record, asked.turnId)?.checkInId).toBeNull();
    expect(e.briefs(asked.taskId)[0]?.brief?.checkInId).toBeNull();
    expect(e.record.view((state) => pushKindOf(event, state))).toBe("finished");
  });

  it.each(["unchanged", "removed", "made a brief"])(
    "#3539: a plain routine that calls start_brief keeps its routine notification when %s",
    async (change) => {
      const e = await engine();
      const run = await e.run(e.routine("plain"));
      expect((await run.start()).error).toBe(false);
      expect((await run.call({ title: "This morning", ...EMPTY })).error).toBe(false);
      expect(handoffOf(e.record, run.turnId)?.checkInId).toBeNull();
      if (change === "removed") e.commit("checkin.remove", { checkInId: run.checkInId });
      if (change === "made a brief") {
        e.commit("checkin.update", {
          checkInId: run.checkInId,
          purpose: "brief",
          reads: ALL_READS,
          deliver: { chat: true, phone: false },
        });
      }
      const done = until(e.record, (event) => ended(event) && event.taskId === run.taskId);
      e.held.shift()!();
      const event = await done;
      expect(event.payload.status).toBe("finished");
      expect(e.record.view((state) => pushKindOf(event, state))).toBe("routine");
    },
  );

  it("#3539: tells the bot in its rules to call start_brief, then publish_brief, when the person asks for a brief", () => {
    expect(TOOLS_RULES).toContain(
      "when the person asks you for a brief, call start_brief, then publish_brief.",
    );
  });

  it("#3539: overnight reads one day back with no earlier brief in the task, then from the last brief published in it, not one in another task", async () => {
    const e = await engine();
    const first = await e.askFor("ada", undefined, [HOLD, HOLD, HOLD]);
    await first.client.start();
    expect((await first.client.call({ title: "First", ...EMPTY })).error).toBe(false);
    expect(e.briefs(first.taskId)[0]?.brief?.read.since).toBe(
      startOf(e.record, first.turnId)! - DAY,
    );
    const done = until(e.record, (event) => ended(event) && event.taskId === first.taskId);
    e.held.shift()!();
    await done;
    // A hand-off in the same task without a publication leaves the window alone.
    e.clock.advance(30_000);
    await e.send(first.taskId, "Start another brief.", (event) => event.kind === "turn.began");
    expect((await first.client.start()).error).toBe(false);
    const unpublished = until(e.record, (event) => ended(event) && event.taskId === first.taskId);
    e.held.shift()!();
    await unpublished;
    // A brief routine's run publishes later, in its own task: it moves nothing here.
    e.clock.advance(60_000);
    const run = await e.brief([{ kind: "overnight" }]);
    expect((await run.call({ title: "Routine's", ...EMPTY })).error).toBe(false);
    e.clock.advance(60_000);
    const began = until(
      e.record,
      (event) => event.kind === "turn.began" && event.taskId === first.taskId,
    );
    e.commit("message.send", { taskId: first.taskId, text: "Another brief, please." });
    await began;
    const second = e.record.snapshot(first.taskId).turns.at(-1)!.id;
    expect(second).not.toBe(first.turnId);
    await first.client.start();
    expect(handoffOf(e.record, second)?.read.since).toBe(startOf(e.record, first.turnId));
    expect((await first.client.call({ title: "Second", ...EMPTY })).error).toBe(false);
    expect(e.briefs(first.taskId).map((each) => each.brief?.title)).toEqual(["First", "Second"]);
  });

  it("#3539: called twice in one turn, start_brief keeps the first list and returns it again, and work finished between is not added", async () => {
    const e = await engine();
    const asked = await e.askFor();
    const first = await asked.client.start();
    const handed = handoffOf(e.record, asked.turnId);
    const swept = await e.task(
      "bo",
      "Sweep the yard.",
      [[{ type: "say", pieces: ["Swept."] }]],
      ended,
    );
    const again = await asked.client.start();
    expect(again).toEqual(first);
    expect(again.text).not.toContain(swept);
    expect(handoffOf(e.record, asked.turnId)).toEqual(handed);
    const handings = e.record
      .eventsAfter(0)
      .filter((event) => event.kind === "brief.handed" && event.payload.turnId === asked.turnId);
    expect(handings).toHaveLength(1);
    expect(await asked.client.call(row({ kind: "task", id: swept }))).toEqual({
      text: `The task ${swept} was not handed to this run.`,
      error: true,
    });
  });

  it("#3539: new work cannot crowd the original tasks and files out of a second start_brief", async () => {
    const e = await engine();
    const asked = await e.askFor();
    const first = await asked.client.start();
    expect(first.text).toContain(e.ids.reply);
    expect(first.text).toContain(e.ids.fileId);
    e.clock.advance(1000);
    for (let i = 0; i < 3; i++) {
      e.commit("file.send", {
        taskId: e.ids.build,
        name: `later-${i}.md`,
        type: "text/plain",
        size: 3,
        hash: "a".repeat(64),
      });
    }
    const withFiles = await asked.client.start();
    expect.soft(withFiles.text).toContain(e.ids.fileId);
    expect(withFiles.text).not.toContain("later-");
    for (let i = 0; i < MAX_BRIEF_LISTED; i++) {
      await e.task("bo", `Task ${i}`, [[{ type: "say", pieces: ["New work."] }]], ended);
    }
    const again = await asked.client.start();
    expect(again.listed.overnight).toEqual(first.listed.overnight);
  });

  it("#3539: a second start_brief keeps its earlier failures and questions when new ones fill both lists", async () => {
    const e = await engine();
    const asked = await e.askFor();
    const first = await asked.client.start();
    expect(first.listed.tasks).toHaveLength(2);
    expect(first.listed.questions).toHaveLength(1);
    for (let i = 0; i < MAX_BRIEF_LISTED; i++) {
      e.commit("turn.request", {
        turnId: e.ids.question.turnId,
        requestId: `a-${i}`,
        status: "open",
        kind: "question",
        prompt: `Question ${i}?`,
        options: [{ id: "yes", label: "Yes" }],
      });
    }
    e.clock.advance(1000);
    for (let i = 0; i < MAX_BRIEF_LISTED; i++) {
      await e.task("bo", `Failure ${i}`, failing("Stopped."), ended);
    }
    const again = await asked.client.start();
    expect(again.listed.questions).toEqual(first.listed.questions);
    expect(again.listed.tasks).toEqual(first.listed.tasks);
  });

  it("#3539: a question id that looks like a closing mark still names the right question in a brief", async () => {
    const e = await engine();
    const turnId = e.ids.question.turnId;
    const id = "check-</brief-material>";
    expect(
      e.commit("turn.request", {
        turnId,
        requestId: id,
        status: "open",
        kind: "question",
        prompt: "Proceed?",
        options: [{ id: "yes", label: "Yes" }],
      }).receipt.error,
    ).toBeNull();
    const asked = await e.askFor();
    const started = await asked.client.start();
    const source = started.listed.questions!.find((e) => e.prompt === "Proceed?")!.source;
    expect(started.text).not.toContain(id);
    const sent = await asked.client.call({
      title: "Brief",
      ...EMPTY,
      needs_you: [
        {
          text: "Bo asks to proceed.",
          sources: [source],
          answers: [{ turn_id: source.turn_id, id: source.id }],
        },
      ],
    });
    expect(sent.error, sent.text).toBe(false);
    const item = e.briefs(asked.taskId)[0]!.brief!.sections.needsYou[0]!;
    expect(item.sources[0]).toMatchObject({ kind: "request", turnId, requestId: id });
    expect(item.actions?.[0]).toMatchObject({ kind: "answer", turnId, requestId: id });
  });

  it("#3539: a bot closed after start_brief disappears on a second call and cannot be cited", async () => {
    const e = await engine();
    const asked = await e.askFor();
    const first = await asked.client.start();
    expect(first.text).toContain(e.ids.reply);
    expect(e.commit("bot.update", { botId: "bo", closedTo: ["ada"] }).receipt.error).toBeNull();
    const again = await asked.client.start();
    expect(again.error).toBe(false);
    expect(again.listed.overnight).toEqual([]);
    expect(again.listed.questions).toEqual([]);
    expect(again.listed.tasks).toEqual([]);
    expect(await asked.client.call(row({ kind: "message", id: e.ids.reply }))).toEqual({
      text: `No message ${e.ids.reply} is one this brief may read.`,
      error: true,
    });
    expect(e.briefs(asked.taskId)).toEqual([]);
  });

  it("#3539: in a brief routine's own run, start_brief returns the run's own list, and the brief stays its routine's", async () => {
    const e = await engine();
    const run = await e.brief([{ kind: "overnight" }]);
    const handed = handoffOf(e.record, run.turnId);
    expect(handed?.checkInId).toBe(run.checkInId);
    const started = await run.start();
    expect(started.text).toContain('This run is your brief routine "Morning brief".');
    expect(started.listed).toEqual(run.listed);
    expect(handoffOf(e.record, run.turnId)).toEqual(handed);
    expect((await run.call(row({ kind: "message", id: e.ids.reply }))).error).toBe(false);
    expect(e.briefs(run.taskId)[0]?.brief?.checkInId).toBe(run.checkInId);
  });

  it("#3539: a turn that calls start_brief and never publishes stores no brief, and its words are never another brief's overnight work", async () => {
    const e = await engine();
    // Bo is asked, starts a brief, then ends its turn with "Done" and no brief.
    const asked = await e.askFor("bo");
    expect((await asked.client.start()).error).toBe(false);
    const done = until(e.record, (event) => ended(event) && event.taskId === asked.taskId);
    e.held.shift()!();
    await done;
    expect(e.record.snapshot(asked.taskId).messages.at(-1)).toMatchObject({
      role: "bot",
      text: "Done",
    });
    expect(e.briefs(asked.taskId)).toEqual([]);
    // Ada's brief lists Bo's build, never the turn that started a brief.
    const run = await e.brief([{ kind: "overnight" }]);
    expect((run.listed.overnight ?? []).map((entry) => entry.source.id)).toEqual([e.ids.build]);
    expect(await run.call(row({ kind: "task", id: asked.taskId }))).toEqual({
      text: `The task ${asked.taskId} was not handed to this run.`,
      error: true,
    });
  });

  it("#3539: two tasks of one bot each ask for a brief: each is handed its own list and publishes in its own task", async () => {
    const e = await engine();
    const one = await e.askFor();
    const two = await e.askFor();
    const listOne = await one.client.start();
    const listTwo = await two.client.start();
    expect(listOne.listed.overnight).toEqual(listTwo.listed.overnight);
    expect(handoffOf(e.record, one.turnId)?.taskId).toBe(one.taskId);
    expect(handoffOf(e.record, two.turnId)?.taskId).toBe(two.taskId);
    expect((await two.client.call({ title: "Two", ...EMPTY })).error).toBe(false);
    expect((await one.client.call({ title: "One", ...EMPTY })).error).toBe(false);
    expect(e.briefs(one.taskId).map((each) => each.brief?.title)).toEqual(["One"]);
    expect(e.briefs(two.taskId).map((each) => each.brief?.title)).toEqual(["Two"]);
    // Each leaves out its own task: one finished since is still not the other's to cite.
    const done = until(e.record, (event) => ended(event) && event.taskId === one.taskId);
    e.held.shift()!();
    await done;
    const three = await e.askFor();
    const listThree = await three.client.start();
    expect(JSON.stringify(listThree.listed)).not.toContain(three.taskId);
    // The finished turn that published a brief is a brief's own run: never overnight work.
    expect(JSON.stringify(listThree.listed)).not.toContain(one.taskId);
  });

  it("#3539: the task deleted before publish stores nothing, and its hand-off goes with it", async () => {
    const e = await engine();
    const asked = await e.askFor();
    await asked.client.start();
    expect(handoffOf(e.record, asked.turnId)).toBeDefined();
    expect(e.commit("task.delete", { taskId: asked.taskId }).receipt.error).toBeNull();
    await vi.waitFor(() => expect(handoffOf(e.record, asked.turnId)).toBeUndefined());
    const late = await settle(asked.client.call({ title: "Late", ...EMPTY }));
    expect(late.error).toBe(true);
    const published = e.record
      .eventsAfter(0)
      .filter((event) => event.kind === "bot.message" && event.payload.brief !== undefined);
    expect(published).toEqual([]);
  });

  it("#3539: the turn stopped between start_brief and publish_brief publishes nothing, and a late start_brief starts nothing", async () => {
    const e = await engine();
    const asked = await e.askFor("ada", undefined, [HOLD, HOLD]);
    // A ticket is taken once: one for each late call of the stopped turn's.
    const ticket = (id: string) => asked.session.toolServer?.ticket?.(asked.turnId, id);
    const [stopped, later, laterStart] = ["late-1", "late-2", "late-3"].map(ticket);
    expect(laterStart).toBeDefined();
    await asked.client.start();
    const done = until(e.record, (event) => ended(event) && event.taskId === asked.taskId);
    expect(e.commit("turn.stop", { turnId: asked.turnId }).receipt.error).toBeNull();
    await done;
    expect(await settle(asked.client.call({ title: "Late", ...EMPTY }, stopped))).toEqual({
      text: "This task has no turn running.",
      error: true,
    });
    expect(e.briefs(asked.taskId)).toEqual([]);
    // A later turn of the task: the stopped turn's call publishes nothing there, nor starts.
    const began = until(
      e.record,
      (event) => event.kind === "turn.began" && event.taskId === asked.taskId,
    );
    e.commit("message.send", { taskId: asked.taskId, text: "Try again." });
    await began;
    expect(await settle(asked.client.call({ title: "Late", ...EMPTY }, later))).toEqual({
      text: "That run is over: a brief is published only from the run it was handed to.",
      error: true,
    });
    const late = await settle(asked.client.start(laterStart));
    expect(late).toMatchObject({
      text: "That turn is over: a brief is started only in the turn running now.",
      error: true,
    });
    expect(e.briefs(asked.taskId)).toEqual([]);
    const now = e.record.snapshot(asked.taskId).turns.at(-1)!.id;
    expect(handoffOf(e.record, now)).toBeUndefined();
  });

  it("#3539: a first-ever brief with nothing to report and no earlier brief in its task says so, and reads one day back", async () => {
    const e = await engine();
    expect(
      e.commit("bot.create", { name: "Dee", job: "", agent: "codex" }).receipt.error,
    ).toBeNull();
    await vi.waitFor(() =>
      expect(e.record.view((state) => state.bot("dee")?.status)).toBe("ready"),
    );
    // Every other bot closed to Dee: nothing of theirs is Dee's to read.
    for (const [botId, closedTo] of [
      ["ada", ["dee"]],
      ["bo", ["dee"]],
      ["cy", ["ada", "dee"]],
    ] as const) {
      expect(e.commit("bot.update", { botId, closedTo }).receipt.error).toBeNull();
    }
    const asked = await e.askFor("dee");
    const started = await asked.client.start();
    expect(started.listed).toMatchObject({
      overnight: [],
      overnight_total: 0,
      questions: [],
      questions_total: 0,
      tasks: [],
      tasks_total: 0,
      routines: [],
      routines_total: 0,
    });
    expect(await asked.client.call(row({ kind: "task", id: e.ids.build }))).toEqual({
      text: `The task ${e.ids.build} was not handed to this run.`,
      error: true,
    });
    expect((await asked.client.call({ title: "Quiet", ...EMPTY })).error).toBe(false);
    const [message] = e.briefs(asked.taskId);
    expect(message!.brief).toEqual({
      checkInId: null,
      title: "Quiet",
      sections: { needsYou: [], today: [], overnight: [] },
      read: {
        since: startOf(e.record, asked.turnId)! - DAY,
        bots: 0,
        overnight: { handed: 0, total: 0 },
        questions: { handed: 0, total: 0 },
        approvals: { handed: 0, total: 0 },
        failed: { handed: 0, total: 0 },
        routines: { handed: 0, total: 0 },
      },
    });
    expect(message!.text).toBe("# Quiet\n\n## Needs you\n\nNothing needs you.\n\nRead nothing.");
  });

  it("#3539: holds a brief with no routine to every bound a routine's brief has", async () => {
    const e = await engine();
    const asked = await e.askFor();
    await asked.client.start();
    const source = { kind: "task", id: e.ids.failed };
    const one = { text: "Something.", sources: [source] };
    const over = [
      { title: "x".repeat(MAX_BRIEF_TITLE_CHARS + 1), ...EMPTY },
      { title: "Brief", ...EMPTY, today: Array(MAX_BRIEF_SECTION_ITEMS + 1).fill(one) },
      { title: "Brief", ...EMPTY, today: [{ ...one, text: "x".repeat(MAX_BRIEF_ITEM_CHARS + 1) }] },
      {
        title: "Brief",
        ...EMPTY,
        today: [{ ...one, sources: Array(MAX_BRIEF_ITEM_SOURCES + 1).fill(source) }],
      },
      {
        title: "Brief",
        ...EMPTY,
        needs_you: [
          {
            ...one,
            answers: Array(MAX_BRIEF_ITEM_ACTIONS + 1).fill({ turn_id: "t", id: "q" }),
          },
        ],
      },
    ];
    for (const args of over) expect((await asked.client.call(args)).error).toBe(true);
    expect(e.briefs(asked.taskId)).toEqual([]);
    const most = {
      title: "x".repeat(MAX_BRIEF_TITLE_CHARS),
      ...EMPTY,
      today: Array(MAX_BRIEF_SECTION_ITEMS).fill({
        text: "x".repeat(MAX_BRIEF_ITEM_CHARS),
        sources: Array(MAX_BRIEF_ITEM_SOURCES).fill(source),
      }),
    };
    expect((await asked.client.call(most)).error).toBe(false);
    expect(e.briefs(asked.taskId)[0]?.brief?.sections.today).toHaveLength(MAX_BRIEF_SECTION_ITEMS);
  });

  it("#3539: start_brief returns complete lists even when long questions would exceed the tool result limit", async () => {
    const e = await engine();
    // A full list of tasks needing the person, then a full list of questions.
    for (let i = 2; i < MAX_BRIEF_LISTED; i++) {
      await e.task("bo", `Failed job ${i}`, failing("x".repeat(300)), ended);
    }
    // Quotation marks in the prompt and options take twice the space in JSON.
    for (let i = 1; i < MAX_BRIEF_LISTED; i++) {
      e.commit("turn.request", {
        turnId: e.ids.question.turnId,
        requestId: `question-${i}`,
        status: "open",
        kind: "question",
        prompt: '"'.repeat(300),
        options: Array.from({ length: 6 }, (_, id) => ({ id: String(id), label: '"'.repeat(200) })),
      });
    }
    const asked = await e.askFor();
    const { text, error, listed } = await asked.client.start();
    expect(error).toBe(false);
    expect(text.length).toBeLessThanOrEqual(MAX_TOOL_RESULT_CHARS);
    expect(listed.questions).toHaveLength(MAX_BRIEF_LISTED);
    expect(listed.tasks).toHaveLength(MAX_BRIEF_LISTED);
    expect(listed.routines).toEqual([]);
  });

  it("#3539: one bot with 21 finished tasks: 20 handed, the 21st refused, and the summary says 20 of 21", async () => {
    const e = await engine();
    e.clock.advance(2 * DAY);
    const done: string[] = [];
    for (let i = 1; i <= MAX_BRIEF_LISTED + 1; i++) {
      done.push(
        await e.task("bo", `Chore ${i}.`, [[{ type: "say", pieces: [`Chore ${i} done.`] }]], ended),
      );
      e.clock.advance(1000);
    }
    const asked = await e.askFor();
    const { listed } = await asked.client.start();
    const handed = (listed.overnight ?? []).map((entry) => entry.source.id);
    expect(handed).toHaveLength(MAX_BRIEF_LISTED);
    expect(listed.overnight_total).toBe(MAX_BRIEF_LISTED + 1);
    const left = done.filter((id) => !handed.includes(id));
    expect(left).toEqual([done[0]]);
    expect(await asked.client.call(row({ kind: "task", id: left[0] }))).toEqual({
      text: `The task ${left[0]} was not handed to this run.`,
      error: true,
    });
    expect((await asked.client.call({ title: "Chores", ...EMPTY })).error).toBe(false);
    expect(e.briefs(asked.taskId)[0]!.text).toContain(
      "Read 1 bot's work since the last brief: 20 of 21 tasks,",
    );
  });

  it("#3539: a hand-off with no routine is refused for a turn not running, of another bot's task, or with no usable time zone", () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    expect(sendMessage(record, taskId, "send-1").receipt.error).toBeNull();
    const turnId = record.snapshot(taskId).turns[0]!.id;
    const hand = (payload: Frame, at = 3000) =>
      record.commit({ id: randomUUID(), kind: "brief.hand", payload, at }).receipt;
    const base = {
      turnId,
      checkInId: null,
      botId: "bot-1",
      timeZone: "UTC",
      sources: [],
      read: { since: 0, bots: 0 },
    };
    // Queued, not yet running.
    expect(hand(base).error).toBe(
      "That turn is over: a brief is started only in the turn running now.",
    );
    expect(
      record.commit({
        id: "begin",
        kind: "turn.begin",
        payload: { turnId, subscriptionId: "codex" },
        at: 3000,
      }).receipt.error,
    ).toBeNull();
    expect(hand({ ...base, botId: "bot-2" }).error).toBe(
      "That turn is over: a brief is started only in the turn running now.",
    );
    expect(hand({ ...base, timeZone: "Nowhere/Else" }).error).toBe("Bad hand-off.");
    expect(hand({ ...base, timeZone: undefined }).error).toBe("Bad hand-off.");
    expect(hand(base).status).toBe("accepted");
    expect(handoffOf(record, turnId)).toEqual({
      turnId,
      taskId,
      checkInId: null,
      timeZone: "UTC",
      sources: [],
      read: { since: 0, bots: 0 },
    });
  });

  it("#3539: a record from the release before keeps each routine's hand-off as it was, with no time zone", () => {
    const path = recordPath();
    testRecord(path).close();
    const db = new DatabaseSync(path);
    db.exec(
      `${BEFORE_HANDOFFS_WITHOUT_ROUTINE} UPDATE meta SET value = '62' WHERE key = 'schema_version';
       INSERT INTO brief_handoffs (turn_id, task_id, check_in_id, sources_json, read_json, created_at)
       VALUES ('turn-old', 'task-old', 'routine-old', '[{"kind":"task","id":"t1","from":["overnight"]}]',
         '{"since":5,"bots":1}', 7);`,
    );
    db.close();
    const again = testRecord(path);
    expect(handoffOf(again, "turn-old")).toEqual({
      turnId: "turn-old",
      taskId: "task-old",
      checkInId: "routine-old",
      sources: [{ kind: "task", id: "t1", from: ["overnight"] }],
      read: { since: 5, bots: 1 },
    });
  });
});
