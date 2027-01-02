// What a turn runs on: the task's choice over the bot's, fast only where the agent's last list says
// the model can, a refused model told plainly; and the list itself, as the engine keeps it.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  AsksNotYetError,
  FolderSettingsError,
  ProgramNeedsError,
  RulesNotTakenError,
  ScriptedAgent,
  UntriedVersionError,
  type AgentModel,
  type ScriptStep,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  shellModels,
  shownList,
  shownModels,
  withKnownPrices,
  type KeptModel,
} from "../src/agents/models.ts";
import {
  createTurnRunner,
  FAILURE_TEXT_MAX_CHARS,
  Live,
  MODEL_REFUSED_LINE,
  SCHEMA_VERSION,
  type BotSetup,
  type EngineRecord,
  type StoredEvent,
} from "../src/index.ts";
import { REPORT_ID_PREFIX } from "../src/worker.ts";
import {
  MODEL_EFFORTS_MAX,
  MODEL_TEXT_MAX_CHARS,
  MODELS_MAX,
  type ShellModel,
} from "../src/wire/frames.ts";
import { BEFORE_MESSAGE_FILES, createTask, recordPath, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

const BOT: BotSetup = {
  folder: "/bots/ada",
  agent: "codex",
  instructions: "Be brief.",
  model: "bot-model",
  effort: "low",
  fast: false,
};

const model = (id: string, more: Partial<ShellModel> = {}): ShellModel => ({
  id,
  name: id,
  isDefault: false,
  efforts: ["low", "high"],
  defaultEffort: null,
  fast: false,
  ...more,
});

/** A record and a turn runner over `agent`, standing in for Codex, its bot `BOT` unless given. */
function engine(agent: ScriptedAgent, bot: () => BotSetup = () => BOT) {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const clock = manualClock();
  clock.advance(10_000);
  const runner = createTurnRunner({
    record,
    agents: new Map([["codex", agent]]),
    resolveBot: async () => bot(),
    live: new Live(),
    clock,
  });
  record.startWorker({ handlers: runner.handlers, now: clock.now });
  onTestFinished(() => runner.close());
  let commands = 0;
  const command = (kind: string, payload: Record<string, unknown>) =>
    record.commit({ id: `person-${++commands}`, kind, payload, at: 5000 });
  /** What a look would keep for Codex's default subscription. */
  const listed = (models: KeptModel[] | null) =>
    record.commit({
      id: `${REPORT_ID_PREFIX}models-${++commands}`,
      kind: "subscription.models",
      payload: { subscriptionId: "codex", models },
      at: 5000,
    });
  const taskId = taskIdOf(createTask(record));
  /** Sends a message and resolves once its turn has ended. */
  const turn = async (text = "Hello") => {
    const ended = until(record, (event) => event.kind === "turn.ended");
    command("message.send", { taskId, text });
    return ended;
  };
  /** A second ready bot, put in as the helper puts `bot-1`. */
  const addBot = (botId: string) => {
    const db = new DatabaseSync(path);
    db.prepare(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
       VALUES (?, 'Other', 'null', 'codex', 'full', 0, 'ready')`,
    ).run(botId);
    db.close();
  };
  return { record, command, listed, taskId, turn, addBot };
}

const until = (record: EngineRecord, match: (event: StoredEvent) => boolean) =>
  new Promise<StoredEvent>((resolve) => {
    const stop = record.subscribe((event) => {
      if (!match(event)) return;
      stop();
      resolve(event);
    });
  });

const say = (text: string): ScriptStep[] => [{ type: "say", pieces: [text] }];

describe("what a turn runs on", () => {
  it("is the task's choice over the bot's, field by field, fast only where the list says it can", async () => {
    const agent = new ScriptedAgent({ turns: [say("1"), say("2"), say("3"), say("4")] });
    const e = engine(agent);
    e.listed([
      model("bot-model"),
      { ...model("task-model", { fast: true }), fastTier: "priority" },
    ]);

    await e.turn();
    expect(agent.started[0]?.choice).toEqual({ model: "bot-model", effort: "low", fast: false });

    e.command("task.model.set", { taskId: e.taskId, model: "task-model", fast: true });
    await e.turn();
    // Fast goes with the model's own name for it, from the list.
    expect(agent.started[1]?.choice).toEqual({
      model: "task-model",
      effort: "low",
      fast: true,
      fastTier: "priority",
    });
    expect(e.record.snapshot(e.taskId).task?.fastUnavailable).toBe(false);

    // The bot's model offers no fast mode: the turn runs at standard, and the task says so.
    e.command("task.model.set", { taskId: e.taskId, model: null });
    await e.turn();
    expect(agent.started[2]?.choice).toEqual({ model: "bot-model", effort: "low", fast: false });
    expect(e.record.shell().tasks[0]).toMatchObject({ fast: true, fastUnavailable: true });

    // A model the list does not name cannot be said to run fast either; nothing refuses it.
    e.command("task.model.set", { taskId: e.taskId, model: "unlisted" });
    await e.turn();
    expect(agent.started[3]?.choice).toEqual({ model: "unlisted", effort: "low", fast: false });
    // Each change went with its turn: one session throughout.
    expect(agent.opened).toHaveLength(1);
  });

  it("is standard for a check-in's run and another bot's message as for a person's message", async () => {
    const agent = new ScriptedAgent({ turns: [say("1"), say("2"), say("3")] });
    const { model: _model, effort: _effort, ...plain } = BOT;
    const e = engine(agent, () => plain);
    await e.turn();
    const ran = until(e.record, (event) => event.kind === "turn.ended");
    const made = e.command("checkin.create", {
      botId: "bot-1",
      name: "Morning",
      text: "Plan the day.",
      schedule: { kind: "every", ms: 3_600_000, anchor: 0 },
    });
    e.command("checkin.run", { checkInId: made.receipt.made[0] });
    await ran;
    const answered = until(e.record, (event) => event.kind === "turn.ended");
    e.addBot("bot-2");
    e.command("task.start", {
      botId: "bot-1",
      text: "From the other bot.",
      startedBy: { botId: "bot-2", taskId: e.taskId },
    });
    await answered;
    expect(agent.started.map((each) => each.choice)).toEqual([
      { fast: false },
      { fast: false },
      { fast: false },
    ]);
  });

  it("opens the session again, resuming its conversation, only when a choice is dropped", async () => {
    const agent = new ScriptedAgent({
      turns: [say("1"), say("2"), say("3")],
      capabilities: { canResumeAfterRestart: true },
      sessionId: "conversation-1",
    });
    const { model: _model, effort: _effort, ...plain } = BOT;
    const e = engine(agent, () => plain);
    e.command("task.model.set", { taskId: e.taskId, model: "task-model", effort: "high" });
    await e.turn();
    e.command("task.model.set", { taskId: e.taskId, effort: null });
    await e.turn();
    e.command("task.model.set", { taskId: e.taskId, model: null });
    await e.turn();
    expect(
      agent.opened.map(({ model, effort, resumeSessionId }) => [model, effort, resumeSessionId]),
    ).toEqual([
      ["task-model", "high", undefined],
      ["task-model", undefined, "conversation-1"],
      [undefined, undefined, "conversation-1"],
    ]);
  });

  it("leaves a running turn as it began; the next one takes the change", async () => {
    const agent = new ScriptedAgent({
      turns: [
        [{ type: "ask", id: "q1", kind: "question", prompt: "Go on?" }, ...say("1")],
        say("2"),
      ],
    });
    const e = engine(agent);
    const asked = until(e.record, (event) => event.kind === "request.changed");
    const first = e.turn();
    const { payload } = await asked;
    e.command("task.model.set", { taskId: e.taskId, model: "task-model" });
    e.command("request.answer", {
      turnId: payload.turnId,
      requestId: "q1",
      answer: { text: "Yes" },
    });
    await first;
    await e.turn();
    expect(agent.started.map((each) => each.choice?.model)).toEqual(["bot-model", "task-model"]);
  });

  it("#3828: a busy turn keeps its agent and the program's detail in the event and record", async () => {
    const failure = { kind: "busy" as const, message: "Service unavailable" };
    const e = engine(new ScriptedAgent({ turns: [[{ type: "end", outcome: "failed", failure }]] }));
    const ended = await e.turn();
    const busy = {
      status: "failed",
      failureKind: "busy",
      failureMessage: "Codex is busy right now",
      failureDetail: failure.message,
      resetsAt: null,
    };
    expect(ended.payload).toMatchObject(busy);
    expect(e.record.snapshot(e.taskId).turns[0]).toMatchObject(busy);
  });

  it.each([
    [
      "rulesNotTaken",
      "Codex didn't take the rules for Ask before changes, so nothing was sent.",
      " Its hooks may be switched off. Try again, or let Bot run on something else.",
    ],
    [
      "rulesOverruled",
      "An administrator's settings let Codex use a tool without asking, so Ask before changes doesn't work here.",
      " Let Bot run on something else.",
    ],
  ] as const)(
    "#5080: a program that doesn't start by the rules of asking first (%s) gets no message, and the chat says what to do, a routine only what was",
    async (why, what, next) => {
      const agent = new ScriptedAgent({ turns: [[{ type: "say", pieces: ["Hi."] }]] });
      const open = agent.openSession.bind(agent);
      agent.openSession = () => Promise.reject(new RulesNotTakenError(why, "Not taken."));
      const e = engine(agent);
      const { payload } = await e.turn();
      expect(payload).toMatchObject({ status: "failed", failureMessage: what + next });
      const { events } = e.command("checkin.create", {
        ...{ botId: "bot-1", name: "Morning", text: "Plan the day." },
        schedule: { kind: "once", at: 1e12 },
      });
      const ended = until(e.record, (event) => event.kind === "turn.ended");
      const { id } = events[0]!.payload.checkIn as { id: string };
      e.command("checkin.run", { checkInId: id });
      expect((await ended).payload).toMatchObject({ status: "failed", failureMessage: what });
      expect(agent.started).toEqual([]);
      // The next message starts it anew.
      agent.openSession = open;
      expect((await e.turn()).payload).toMatchObject({ status: "finished" });
    },
  );

  it("#5080: a run whose program didn't check first says so, and in a routine leaves out what to do", async () => {
    const failure = { kind: "other" as const, notChecked: true as const, message: "Stopped." };
    const stopped: ScriptStep[] = [{ type: "end", outcome: "failed", failure }];
    const e = engine(new ScriptedAgent({ turns: [stopped, stopped] }));
    const what =
      "Codex took a step without checking with Clawtrate first, so this run was stopped.";
    const line = `${what} Send your message again. If it happens again, update Codex.`;
    expect((await e.turn()).payload).toMatchObject({ status: "failed", failureMessage: line });
    const made = e.command("checkin.create", {
      botId: "bot-1",
      name: "Morning",
      text: "Plan the day.",
      schedule: { kind: "once", at: 1e12 },
    });
    const { id } = made.events[0]!.payload.checkIn as { id: string };
    const ended = until(e.record, (event) => event.kind === "turn.ended");
    e.command("checkin.run", { checkInId: id });
    expect((await ended).payload).toMatchObject({ status: "failed", failureMessage: what });
  });

  it.each<[string, Error, string]>([
    [
      "its folder takes its settings from another computer",
      new FolderSettingsError("elsewhere"),
      "Bot's folder takes its settings from another computer, so Clawtrate can't check them. Put them in the bot's own folder, then try again.",
    ],
    [
      "its folder has its git data on another computer",
      new FolderSettingsError("git-elsewhere"),
      "Bot's folder keeps its git data on another computer, so Clawtrate can't check the settings there. Use a folder with its git data on this computer, then try again.",
    ],
    [
      "an administrator's settings are stronger",
      new RulesNotTakenError("rulesOverruled", "Not taken."),
      "An administrator's settings let Codex use a tool without asking, so Ask before changes doesn't work here. Let Bot run on something else.",
    ],
    [
      "it can neither ask nor have full access there",
      new AsksNotYetError("Not there.", true),
      "Asking before changes doesn't work with Codex on Windows yet. This computer doesn't allow full access, so choose another agent for Bot.",
    ],
    [
      "its program's version can't ask yet",
      new UntriedVersionError("Not tried.", { major: 1, asks: true }),
      "Ask before changes doesn't work with Codex 1 yet. Turn it off for Bot, or let Bot run on something else.",
    ],
  ])(
    "#9542: a run that didn't start because %s is marked as said in the engine's own words",
    async (_, error, line) => {
      const agent = new ScriptedAgent({ turns: [] });
      agent.openSession = () => Promise.reject(error);
      const e = engine(agent);
      const own = { failureKind: "other", failureMessage: line, failureDetail: line };
      expect((await e.turn()).payload).toMatchObject({ status: "failed", ...own });
      expect(e.record.snapshot(e.taskId).turns[0]).toMatchObject(own);
    },
  );

  it("#9542: a run a tool of the person's kept from its rules is marked so too, and no routine's", async () => {
    const failure = {
      ...{ kind: "other" as const, message: "Not taken." },
      ...{ rulesNotTaken: true as const, toolTwice: "bash" },
    };
    const kept: ScriptStep[] = [{ type: "end", outcome: "failed", failure }];
    const e = engine(new ScriptedAgent({ turns: [kept, kept] }));
    const what =
      "You added a tool named bash to Codex, in place of its own. Bot can't leave it out while it asks before changes, so nothing was sent.";
    const line = `${what} Rename that tool, or let Bot run on something else.`;
    expect((await e.turn()).payload).toMatchObject({ failureMessage: line, failureDetail: line });
    const { events } = e.command("checkin.create", {
      ...{ botId: "bot-1", name: "Morning", text: "Plan the day." },
      schedule: { kind: "once", at: 1e12 },
    });
    const ended = until(e.record, (event) => event.kind === "turn.ended");
    e.command("checkin.run", { checkInId: (events[0]!.payload.checkIn as { id: string }).id });
    const { payload } = await ended;
    // Nobody is told there what to change.
    expect(payload).toMatchObject({ status: "failed", failureMessage: what });
    expect(payload).not.toHaveProperty("failureDetail");
  });

  const ends = (failure: object) => [{ type: "end", outcome: "failed", failure } as ScriptStep];
  /** As a program may say it of itself: the same words as the engine's. */
  const COPIED =
    "Bot's folder takes its settings from another computer, so Clawtrate can't check them. Put them in the bot's own folder, then try again.";
  it.each<[string, { ends: ScriptStep[] } | { opens: Error }, string]>([
    ["words of its program", { ends: ends({ kind: "other", message: COPIED }) }, COPIED],
    ["words of its program before it started", { opens: new Error(COPIED) }, COPIED],
    [
      "a program that didn't take its rules",
      { opens: new RulesNotTakenError("rulesNotTaken", "Not taken.") },
      "Codex didn't take the rules for Ask before changes, so nothing was sent. Its hooks may be switched off. Try again, or let Bot run on something else.",
    ],
    [
      "a program that stopped following its rules",
      { ends: ends({ kind: "other", rulesLeft: true, toolTwice: "bash", message: "Left." }) },
      "Codex stopped following the rules for Ask before changes, so this run ended. Send your message again, or let Bot run on something else.",
    ],
    [
      "a folder that can't be checked now",
      { opens: new FolderSettingsError("unchecked") },
      "Bot's folder can't be checked right now. Try again.",
    ],
    [
      "a version that can't be read",
      { opens: new ProgramNeedsError("Not read.", "version") },
      "Couldn't check Codex's version on this computer. Try again.",
    ],
  ])(
    "#9542: a run that failed with %s isn't marked as said in the engine's own words",
    async (_, how, line) => {
      const agent = new ScriptedAgent({ turns: "ends" in how ? [how.ends] : [] });
      if ("opens" in how) agent.openSession = () => Promise.reject(how.opens);
      const { payload } = await engine(agent).turn();
      expect(payload).toMatchObject({ failureKind: "other", failureMessage: line });
      expect(payload).not.toHaveProperty("failureDetail");
    },
  );

  it("tells a refused model in one plain sentence an app can act on", async () => {
    const refused: ScriptStep[] = [
      { type: "end", outcome: "failed", failure: { kind: "model_refused" } },
    ];
    const e = engine(new ScriptedAgent({ turns: [refused] }));
    e.command("task.model.set", { taskId: e.taskId, model: "nope" });
    const ended = await e.turn();
    expect(ended.payload).toMatchObject({
      status: "failed",
      failureKind: "model-refused",
      failureMessage: MODEL_REFUSED_LINE,
      failureChoice: "nope",
    });
    // The model the turn asked for is kept, so an app can name it.
    expect(e.record.snapshot(e.taskId).turns[0]).toMatchObject({
      failureKind: "model-refused",
      failureMessage: MODEL_REFUSED_LINE,
      failureChoice: "nope",
    });
    expect(e.record.snapshot(e.taskId).turns[0]).not.toHaveProperty("failureDetail");
  });

  it("keeps a refused model's own words beside its line, one line, bounded, with no path", async () => {
    const said = `model 'nope' is not supported; see /srv/person/codex/config.toml\n${"x".repeat(900)}`;
    const refused: ScriptStep[] = [
      { type: "end", outcome: "failed", failure: { kind: "model_refused", message: said } },
    ];
    const other: ScriptStep[] = [
      { type: "end", outcome: "failed", failure: { kind: "other", message: said } },
    ];
    const e = engine(new ScriptedAgent({ turns: [refused, other] }));
    const ended = await e.turn();
    const detail = String(ended.payload.failureDetail);
    expect(ended.payload.failureMessage).toBe(MODEL_REFUSED_LINE);
    expect(detail.startsWith("model 'nope' is not supported; see [a path] xxx")).toBe(true);
    expect(detail).not.toMatch(/[\n\r]|srv|person/);
    expect([...detail].length).toBeLessThanOrEqual(FAILURE_TEXT_MAX_CHARS);
    expect(e.record.snapshot(e.taskId).turns[0]?.failureDetail).toBe(detail);
    // Only a refused model keeps them there: another failure's words are its message.
    const next = await e.turn();
    expect(next.payload).not.toHaveProperty("failureDetail");
    expect(e.record.snapshot(e.taskId).turns[1]).not.toHaveProperty("failureDetail");
  });
});

describe("what the record says a session ran on", () => {
  const session = async (agent: ScriptedAgent) => {
    const e = engine(agent);
    const said = until(e.record, (event) => event.kind === "agent.session");
    await e.turn();
    return (await said).payload;
  };

  it("is the model, effort and tier the program said, each as an id is kept", async () => {
    const ran = { model: "gpt-6-luna", effort: "low", tier: "default" };
    await expect(
      session(new ScriptedAgent({ turns: [say("1")], sessionId: "s-1", ran })),
    ).resolves.toEqual({
      agentSessionId: "s-1",
      subscription: "codex",
      givenHash: expect.any(String),
      inFolder: true,
      begun: true,
      ...ran,
    });
    // One that cleaning would change is not kept at all.
    const odd = { model: "gpt-6\nluna", effort: "", tier: "default" };
    await expect(
      session(new ScriptedAgent({ turns: [say("1")], sessionId: "s-2", ran: odd })),
    ).resolves.toEqual({
      agentSessionId: "s-2",
      subscription: "codex",
      givenHash: expect.any(String),
      inFolder: true,
      begun: true,
      tier: "default",
    });
  });

  it("is nothing more than the session's id when the program said none of them", async () => {
    // With that it was checked against the folder its session was opened in: never the folder.
    await expect(
      session(new ScriptedAgent({ turns: [say("1")], sessionId: "s-1" })),
    ).resolves.toEqual({
      agentSessionId: "s-1",
      subscription: "codex",
      givenHash: expect.any(String),
      inFolder: true,
      begun: true,
    });
  });
});

describe("what a failed turn keeps of the program's words", () => {
  it("is one line, bounded, with no path in it, whatever the kind", async () => {
    const said = [
      "Unknown option at /srv/person/codex/config.toml, see C:\\Data\\person\\cfg.json",
      "and ~/notes/x.md",
      `${"word ".repeat(2_000)}a${"\u0301".repeat(5_000)}`,
    ].join("\n");
    const failing: ScriptStep[] = [
      { type: "end", outcome: "failed", failure: { kind: "other", message: said } },
    ];
    const e = engine(new ScriptedAgent({ turns: [failing] }));
    const ended = await e.turn();
    const kept = String(ended.payload.failureMessage);
    expect(kept.startsWith("Unknown option at [a path], see [a path] and [a path]")).toBe(true);
    expect(kept).not.toMatch(/[\n\r]|srv|person|Data|notes/);
    expect([...kept].length).toBeLessThanOrEqual(FAILURE_TEXT_MAX_CHARS);
    expect(e.record.snapshot(e.taskId).turns[0]?.failureMessage).toBe(kept);
  });
});

describe("a record from before models", () => {
  it("opens with its bots and tasks on no choice and fast off, and takes a refused model's kind", () => {
    const path = recordPath();
    const record = testRecord(path);
    const taskId = taskIdOf(createTask(record));
    record.close();
    const db = new DatabaseSync(path);
    db.exec(`${BEFORE_MESSAGE_FILES} UPDATE meta SET value = '13' WHERE key = 'schema_version';`);
    db.close();

    const opened = testRecord(path);
    expect(opened.shell().bots[0]).toMatchObject({ id: "bot-1", fast: false });
    expect(opened.shell().tasks[0]).toMatchObject({
      id: taskId,
      model: null,
      effort: null,
      fast: null,
      fastUnavailable: false,
    });
    opened.close();
    const after = new DatabaseSync(path);
    onTestFinished(() => after.close());
    after
      .prepare(
        `INSERT INTO turns (id, task_id, message_id, status, created_at, failure_kind)
         VALUES ('t-1', ?, 'm-1', 'failed', 1, 'model-refused')`,
      )
      .run(taskId);
    expect(after.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()).toEqual({
      value: String(SCHEMA_VERSION),
    });
  });
});

describe("the models the engine keeps of a look", () => {
  const given = (id: string, more: Partial<AgentModel> = {}): AgentModel => ({
    id,
    name: id,
    isDefault: false,
    efforts: [],
    fast: false,
    ...more,
  });

  it("is null when the program gave no list, and empty when it gave an empty one", () => {
    expect(shellModels(undefined)).toBeNull();
    expect(shellModels([])).toEqual([]);
  });

  it("#7125: an older record with a failed price check cannot prove that all models are free", () => {
    const list = JSON.stringify(shellModels([given("opencode/demo", { free: true })]));
    const seen = JSON.stringify({ unpriced: true });
    expect(shownList(list, 1, "opencode", seen).models[0]?.price).toBe("unknown");
    expect(shownList(list, 1, "opencode", null).models[0]?.price).toBe("free");
  });

  it("#7125: setup prices use the latest look, even when a model kept its earlier Free line", () => {
    const kept = shellModels([
      given("opencode/new-one", { free: true }),
      given("opencode/paid", { free: false }),
      given("opencode/demo-free"),
    ])!;
    expect(shownModels(kept, "opencode").map((model) => model.price)).toEqual([
      "free",
      "paid",
      "unknown",
    ]);
    const before = [kept[0]!];
    const again = withKnownPrices(shellModels([given("opencode/new-one")])!, before);
    expect(shownModels(again, "opencode")[0]).toMatchObject({
      price: "unknown",
      note: "Free. Its maker may use your chats.",
    });
  });

  it("#5402: shows what to know of a free model before it is chosen, and keeps only that it is free", () => {
    const kept = shellModels([
      given("opencode/new-one", { free: true }),
      given("opencode/paid", { free: false }),
      given("bravo/large"),
    ])!;
    expect(kept.map((each) => each.free)).toEqual([true, false, undefined]);
    expect(kept.some((each) => "note" in each)).toBe(false);
    const shown = shownModels(kept);
    expect(shown.map((each) => each.note)).toEqual([
      "Free. Its maker may use your chats.",
      undefined,
      undefined,
    ]);
    expect(shown.map((each) => each.pickNote)).toEqual([
      "Free. The model's maker may use your chats.",
      undefined,
      undefined,
    ]);
    expect(shown.some((each) => "free" in each)).toBe(false);
  });

  it("cuts a list past its limits, and never refuses one", () => {
    const many = Array.from({ length: MODELS_MAX + 10 }, (_, index) => given(`m-${index}`));
    expect(shellModels(many)).toHaveLength(MODELS_MAX);
    const efforts = Array.from({ length: MODEL_EFFORTS_MAX + 5 }, (_, index) => `e-${index}`);
    const [kept] = shellModels([given("m", { efforts, defaultEffort: "e-14" })])!;
    expect(kept?.efforts).toEqual(efforts.slice(0, MODEL_EFFORTS_MAX));
    // A default the cut list no longer has is none.
    expect(kept?.defaultEffort).toBeNull();
  });

  it("bounds every text by code points, a character of many marks included", () => {
    const heavy = `a${"\u0301".repeat(200_000)}`;
    const [kept] = shellModels([
      given("m", { name: heavy, efforts: [heavy, "low"], defaultEffort: heavy }),
      given(heavy),
    ])!;
    expect([...kept!.name].length).toBeLessThanOrEqual(MODEL_TEXT_MAX_CHARS);
    expect(kept).toMatchObject({ efforts: ["low"], defaultEffort: null });
    expect(shellModels([given(heavy)])).toEqual([]);
    expect(Buffer.byteLength(JSON.stringify(kept))).toBeLessThan(2_000);
  });

  it("makes a hostile name one line and cuts it, and leaves out an id it cannot name", () => {
    const long = "Ünïcode ".repeat(40);
    const models = shellModels([
      given("ok", { name: "Bad\u0000\nname‮ here", efforts: ["low", "lo\nw", "low"] }),
      given("long", { name: long }),
      given("two\nlines"),
      given(" padded"),
      given("x".repeat(MODEL_TEXT_MAX_CHARS + 1)),
      given("ok", { name: "the same id again" }),
      given("blank", { name: "\u0007\u0007" }),
      { id: 7 } as unknown as AgentModel,
      given("first", { isDefault: true }),
      given("second", { isDefault: true }),
    ])!;
    expect(models.map((each) => each.id)).toEqual(["ok", "long", "blank", "first", "second"]);
    expect(models[0]).toMatchObject({ name: "Bad name here", efforts: ["low"] });
    expect([...models[1]!.name].length).toBeLessThanOrEqual(MODEL_TEXT_MAX_CHARS);
    expect(models[2]!.name).toBe("blank");
    expect(models.filter((each) => each.isDefault).map((each) => each.id)).toEqual(["first"]);
  });
});
