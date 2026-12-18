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
import type { Brief, BriefSummary, Message } from "../src/wire/frames.ts";
import { readLine } from "../src/briefs/commands.ts";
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
};

const listedIn = (context: string | undefined): Listed => {
  const at = context?.indexOf("<brief-material>") ?? -1;
  if (context === undefined || at < 0) return {};
  return JSON.parse(context.slice(at + 16, context.indexOf("</brief-material>"))) as Listed;
};

/**
 * A record with three bots, Ada (the brief's), Bo and Cy, Cy closed to Ada; each session plays the
 * turns queued for it, then turns that finish with no words; `HOLD` holds a turn for good. The tool endpoint is on the
 * engine's server, so a test calls `publish_brief` as the brief run's agent would.
 */
async function engine() {
  const record = testRecord(recordPath(), { newId: randomUUID });
  const root = tempDir("bots-");
  const clock = manualClock();
  clock.advance(10_000);
  const sessions: ScriptStep[][][] = [];
  const held: (() => void)[] = [];
  const opening: OpenSessionInput[] = [];
  const contexts: (string | undefined)[] = [];
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    async openSession(input) {
      opening.push(input);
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
  const run = async (checkInId: string) => {
    const before = opening.length;
    const given = contexts.length;
    const began = until(record, (event) => event.kind === "turn.began");
    sessions.push([HOLD]);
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
      context,
      listed: listedIn(context),
      ...(await client(token)),
    };
  };

  /** A routine of Ada's, a brief reading `reads` unless `plain`. */
  const routine = (reads: Frame[] | "plain") => {
    const made = commit("checkin.create", {
      botId: "ada",
      name: "Morning brief",
      text: "Write my brief.",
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
    const before = opening.length;
    const began = until(record, (event) => event.kind === "turn.began" && event.taskId === taskId);
    sessions.push([HOLD]);
    commit("message.send", { taskId, text: "Hello" });
    await began;
    return client(String(opening[before]?.toolServer?.bearerToken));
  };

  const briefs = (taskId: string): Message[] =>
    record.snapshot(taskId).messages.filter((each) => each.brief !== undefined);

  return {
    record,
    clock,
    commit,
    task,
    send,
    sessions,
    routine,
    run,
    brief,
    ordinary,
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
    expect(message!.brief?.read).toEqual({ since: expect.any(Number), bots: 0 });
    expect(message!.text).toBe("# Routines\n\n## Needs you\n\nNothing needs you.\n\nRead nothing.");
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
      text: "Only a run of a brief routine publishes a brief.",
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
