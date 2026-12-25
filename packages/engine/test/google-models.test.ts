// Only bots on some models can use a Google account: who may, the mark a bot keeps once it has read
// one, and where that holds, at the engine's own doors. The agents are scripted and Google is a
// stand-in; what must not reach a program is looked for in what the scripted agent was given.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ScriptedAgent,
  type AgentAdapter,
  type LookInput,
  type NameTaskInput,
  type ScriptStep,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { signInGoogle } from "../../../apps/desktop/src/host/google.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  mayUseGoogle,
  MODELS_EMPTY_KEEP_MS,
  MODELS_KEEP_MS,
  shownModels,
  type KeptModel,
} from "../src/agents/models.ts";
import { createAgentWork } from "../src/agents/setup.ts";
import { botEffectHandlers } from "../src/bots/work.ts";
import { addReferenceFile } from "../src/bots/references.ts";
import { googleAccounts } from "../src/connections/accounts.ts";
import { isGoogleReads } from "../src/connections/google-models.ts";
import {
  createNamer,
  createTurnRunner,
  ENGINE_PROTOCOL,
  Live,
  type BotSetup,
} from "../src/index.ts";
import { MOVE_CHANGED } from "../src/move.ts";
import { googleTools } from "../src/tools/google.ts";
import { ToolRefusal, type ToolContext } from "../src/tools/tool.ts";
import { retryEffectHandlers } from "../src/turns/retry.ts";
import type { From } from "../src/turns/speaker.ts";
import type { Payload } from "../src/types.ts";
import { KNOWN_AGENTS } from "../src/wire/frames.ts";
import { REPORT_ID_PREFIX } from "../src/worker.ts";
import { googleServer } from "./google-server.ts";
import { addDevice, addPerson, recordPath, testRecord } from "./helpers.ts";
import { moveTo, otherComputer } from "./moved.ts";
import { connect, manualClock, owner, serve, type Frame, type Peer } from "./socket.ts";

const DESK = "desk@example.com";
const PAID = "opencode/paid";
const FREE = "opencode/free";
const model = (id: string, free?: boolean, name = id): KeptModel => ({
  ...{ id, name, isDefault: false, efforts: ["low", "high"], defaultEffort: null, fast: false },
  ...(free !== undefined && { free }),
});
/** What OpenCode's look lists here: one that costs something, one that doesn't, two that don't say. */
const LIST = [
  model(PAID, false, "Paid"),
  model(FREE, true, "Free One"),
  model("opencode/unsaid"),
  model("other/large", false),
];

const HAS_READ =
  "Otto has read your calendar, and this model's maker may use chats to improve its AI.";
const HELD = `${HAS_READ} Make a new bot for it.`;
const TURN_OFF =
  "Turn off Otto's Google access first. This model's maker may use chats to improve its AI.";
const CANT =
  "Otto can't use your Google account on this model. Its maker may use chats to improve its AI.";
const TOOL_CANT =
  "You can't use a Google account on this model. Its maker may use chats to improve its AI.";
/** Of an agent no model of which may, by its name. */
const heldFrom = (agent: string) =>
  `Otto has read your calendar, and ${agent} may use chats to improve its AI. To use ${agent}, make a new bot.`;
const turnOffFor = (agent: string) =>
  `Turn off Otto's Google access first. ${agent} may use chats to improve its AI.`;
const wontRun = (on: string, change = "model") =>
  `Otto has read your calendar, so it can't run on ${on}. Choose another ${change}.`;

/**
 * Otto, on OpenCode's paid model unless changed; an account of the owner's; and the engine's own
 * runner, scheduler and tools over one scripted agent, whichever program the bot runs on.
 */
async function setup(options: { path?: string } = {}) {
  const path = options.path ?? recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const db = new DatabaseSync(path);
  onTestFinished(() => {
    if (db.isOpen) db.close();
  });
  db.prepare(
    `INSERT OR IGNORE INTO bots (id, name, picture_json, agent, permissions, created_at, status,
       subscription, model, model_subscription)
     VALUES ('otto', 'Otto', 'null', 'opencode', 'full', 1, 'ready', 'opencode', ?, 'opencode')`,
  ).run(PAID);
  const clock = manualClock();
  clock.advance(10_000);
  const commit = (kind: string, payload: Payload, id: string = randomUUID()) =>
    record.commit({ id, kind, payload, at: clock.now() });
  const ok = (kind: string, payload: Payload, id?: string) => {
    const result = commit(kind, payload, id);
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  const refusal = (kind: string, payload: Payload) => commit(kind, payload).receipt.error;
  /** What a look keeps for the agent's default subscription. */
  const listed = (subscriptionId: string, models: KeptModel[]) =>
    ok("subscription.models", { subscriptionId, models }, `${REPORT_ID_PREFIX}${randomUUID()}`);
  listed("opencode", LIST);

  const say: ScriptStep[] = [{ type: "say", pieces: ["Done."] }];
  const named: NameTaskInput[] = [];
  const agent = new ScriptedAgent({
    turns: Array.from({ length: 9 }, () => say),
    nameTask: async (input) => (named.push(input), "A name"),
  });
  const adapter: AgentAdapter = agent;
  const agents = new Map(
    ["opencode", "kiro", "copilot", "codex", "claude"].map((kind) => [kind, adapter]),
  );
  const folder = tempDir("otto-");
  const resolveBot = async (botId: string): Promise<BotSetup | undefined> => {
    const bot = record.view((state) => state.bot(botId));
    if (bot === undefined) return undefined;
    return {
      ...{ folder, agent: bot.agent, subscription: bot.subscription, instructions: "" },
      ...(bot.model !== null && { model: bot.model }),
      ...(bot.effort !== null && { effort: bot.effort }),
      fast: bot.fast,
    };
  };
  const runner = createTurnRunner({
    ...{ record, agents, resolveBot, clock, env: {} },
    live: new Live(),
  });
  const namer = createNamer({ record, agents, resolveBot, env: {}, now: clock.now });
  onTestFinished(async () => {
    namer.close();
    await runner.close();
  });
  const handlers = {
    ...runner.handlers,
    ...namer.handlers,
    ...retryEffectHandlers(record),
    ...botEffectHandlers(record, tempDir("bots-"), async () => {}),
  };
  let worker: ReturnType<typeof record.startWorker> | undefined;
  /** Everything waiting is done, the engine's worker started with the first. */
  const drained = async () => {
    worker ??= record.startWorker({ handlers, now: clock.now, pools: namer.pools });
    await worker.drain();
  };
  const chat = () => String(ok("task.create", { botId: "otto", title: "Plan" }).events[0]!.taskId);
  /** The chat's last turn, once one from a message there is over. */
  const run = async (taskId: string) => {
    ok("message.send", { taskId, text: "Hello" });
    await drained();
    return record.snapshot(taskId).turns.at(-1)!;
  };
  /** Nothing of the bot went to a program: no conversation opened, no turn begun, no name asked. */
  const nothingSent = () => {
    expect(agent.opened).toEqual([]);
    expect(agent.started).toEqual([]);
    expect(named).toEqual([]);
  };
  const reads = () => record.view((state) => state.googleReads("otto"));
  const row = (id = "otto") => record.view((state) => state.bot(id))!;
  /** Puts the bot on what the engine wouldn't move it to: as it is found, not as it was chosen. */
  const stands = (on: { agent?: string; model: string | null }) => {
    const kind = on.agent ?? "opencode";
    db.prepare(
      "UPDATE bots SET agent = ?, subscription = ?, model_subscription = ?, model = ? WHERE id = 'otto'",
    ).run(kind, kind, kind, on.model);
  };
  return {
    ...{ path, record, db, clock, commit, ok, refusal, listed, agent, named, drained },
    ...{ chat, run, nothingSent, reads, row, stands, namer },
  };
}

/** `setup` with the owner's account, its tools and the bot's access to it. */
async function connected() {
  const s = await setup();
  const { record, clock } = s;
  const remote = await googleServer();
  onTestFinished(remote.close);
  remote.fake.address = DESK;
  const accounts = googleAccounts(record, remote.google);
  onTestFinished(accounts.close);
  const server = await serve(record, { callers: accounts.callers });
  const me = await owner(server.port);
  const engine = {
    async call(kind: string, payload: Frame) {
      const id = randomUUID();
      me.send({ t: "call", kind, payload, id });
      for (;;) {
        const answer = await me.next();
        if (answer.id === id) return answer.value;
      }
    },
  };
  await signInGoogle(
    engine,
    { kind: "connection.connect", groups: ["mail", "calendar"] },
    { remote: false },
    new AbortController().signal,
    remote.browser,
  );
  const connectionId = record.shell().connections!.find((each) => each.address === DESK)!.id;
  const grant = (capability: string, mode = "allow", botId = "otto") =>
    record.commit({
      ...{ id: randomUUID(), kind: "grant.set", at: clock.now() },
      payload: { connectionId, botId, capability, mode, reviewed: record.shell().sequence },
    }).receipt.error;
  const tools = Object.fromEntries(googleTools(accounts.use).map((tool) => [tool.name, tool]));
  /** What the bot is told by the tool, called in the task's running turn, if it has one. */
  const call = async (name: string, input: Frame = {}, taskId = "none", turnId?: string) => {
    const signal = new AbortController().signal;
    const context = { ...{ botId: "otto", taskId, record, signal }, ...(turnId && { turnId }) };
    try {
      const given = { account: DESK, ...input };
      const result = await tools[name]!.run(given as never, context as unknown as ToolContext);
      return { text: typeof result === "string" ? result : result.text, refused: false };
    } catch (error) {
      if (error instanceof ToolRefusal) return { text: error.message, refused: true };
      throw error;
    }
  };
  remote.fake.events = [{ id: "ev1", summary: "Harbour lunch" }];
  remote.fake.messages = [{ id: "m1", snippet: "Harbour lunch", payload: { headers: [] } }];
  remote.fake.api.length = 0;
  return { ...s, ...remote, connectionId, grant, call };
}

/** The bot has read the owner's calendar, as the engine writes it before Google is asked. */
const hasRead = (s: { record: ReturnType<typeof testRecord> }, botId = "otto") =>
  expect(s.record.countCalendarRead("one", botId)).toBe(true);

const RUNS_ELSEWHERE =
  "Another of your chats is running on a model that can't use a Google account. Try again when it has finished.";
const DRAFT = { to: ["ferry@example.com"], subject: "Plans", body: "Hello" };

describe("who may", () => {
  it.each([
    ["claude", null, true],
    ["claude", "any", true],
    ["codex", undefined, true],
    ["codex", "any", true],
    ["opencode", PAID, true],
    ["opencode", FREE, false],
    ["opencode", "opencode/unsaid", false],
    ["opencode", "opencode/not-listed", false],
    ["opencode", "other/large", false],
    ["opencode", null, false],
    ["kiro", PAID, false],
    ["kiro", null, false],
    ["copilot", PAID, false],
    ["an-agent-added-later", PAID, false],
  ])("#5570: a bot on %s and the model %s may use a Google account: %s", (agent, id, may) => {
    expect(mayUseGoogle(agent, id, LIST)).toBe(may);
    // Nothing is known of a model with no list, so only those that may on any still may.
    expect(mayUseGoogle(agent, id, null)).toBe(agent === "claude" || agent === "codex");
  });

  it("#5570: a list shown to the app marks each model a bot with a Google account can't have", () => {
    const marked = (agent?: string) => shownModels(LIST, agent).map((each) => each.noGoogle);
    expect(marked("opencode")).toEqual([undefined, true, true, true]);
    expect(marked("kiro")).toEqual([true, true, true, true]);
    expect(marked("codex")).toEqual([undefined, undefined, undefined, undefined]);
  });
});

describe("the mark a read leaves", () => {
  it("#5570: a calendar read marks the bot before Google has the request, also when no answer comes", async () => {
    const s = await connected();
    expect(s.grant("calendar-read")).toBeNull();
    const seen: unknown[] = [];
    s.fake.beforeApi = () => {
      seen.push(s.reads());
      return new Promise(() => {});
    };
    expect(s.reads()).toEqual([]);
    void s.call("read_calendar").catch(() => {});
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0]).toEqual(["calendar"]);
    expect(s.reads()).toEqual(["calendar"]);
  });

  it("#5570: a Gmail read marks the bot before Google has the request, also when no answer comes", async () => {
    const s = await connected();
    expect(s.grant("read")).toBeNull();
    const seen: unknown[] = [];
    s.fake.beforeApi = () => {
      seen.push(s.reads());
      return new Promise(() => {});
    };
    void s.call("read_gmail").catch(() => {});
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0]).toEqual(["mail"]);
    expect(s.reads()).toEqual(["mail"]);
  });

  it("#5570: a draft marks nothing, and neither does a read refused for want of access", async () => {
    const s = await connected();
    expect(s.grant("draft")).toBeNull();
    expect(await s.call("save_gmail_draft", DRAFT)).toMatchObject({ refused: false });
    expect(await s.call("read_calendar")).toMatchObject({ refused: true });
    expect(s.reads()).toEqual([]);
  });

  it("#5570: the mark stays with access off, the account disconnected and the engine opened again", async () => {
    const s = await connected();
    expect(s.grant("calendar-read")).toBeNull();
    expect(await s.call("read_calendar")).toMatchObject({ refused: false });
    expect(s.grant("calendar-read", "off")).toBeNull();
    expect(s.reads()).toEqual(["calendar"]);
    s.db.exec("DELETE FROM connection_grants; DELETE FROM connection_log; DELETE FROM connections");
    expect(s.reads()).toEqual(["calendar"]);
    const again = testRecord(s.path);
    again.markLoggedReads();
    expect(again.view((state) => state.googleReads("otto"))).toEqual(["calendar"]);
    expect(s.refusal("bot.update", { botId: "otto", model: FREE })).toBe(HELD);
  });

  it("#5570: at a start each bot with a finished read in the access log has its mark, and no other", async () => {
    const s = await connected();
    const { botSequence } = s.row();
    const log = (capability: string, outcome: string, sequence = botSequence) =>
      s.db
        .prepare(
          `INSERT INTO connection_log (connection_id, bot_id, bot_sequence, agent, capability,
             outcome, occurred_at, item_count, item_ids_json)
           VALUES (?, 'otto', ?, 'opencode', ?, ?, 1, 0, '[]')`,
        )
        .run(s.connectionId, sequence, capability, outcome);
    log("read", "blocked");
    log("draft", "ok");
    // One that had the id before it.
    log("read", "ok", botSequence + 7);
    s.record.markLoggedReads();
    expect(s.reads()).toEqual([]);
    log("read", "ok");
    log("calendar-read", "ok");
    s.record.markLoggedReads();
    expect(s.reads()).toEqual(["mail", "calendar"]);
    expect(s.record.view((state) => state.googleReads("bot-1"))).toEqual([]);
  });

  it("#5570: the words say what was read: mail, calendar or both", async () => {
    const s = await setup();
    const why = () => s.refusal("bot.update", { botId: "otto", model: FREE });
    s.record.markGmailRead("otto");
    expect(why()).toBe(HELD.replace("your calendar", "your mail"));
    hasRead(s);
    expect(why()).toBe(HELD.replace("your calendar", "your mail and calendar"));
  });

  it("#5570: a copy of a marked bot is marked, also when its source reads while it is made", async () => {
    const s = await setup();
    const copy = () =>
      String(s.ok("bot.duplicate", { botId: "otto", name: "Twin" }).receipt.made[0]);
    const reads = (id: string) => s.record.view((state) => state.googleReads(id));
    const early = copy();
    expect(reads(early)).toEqual([]);
    hasRead(s);
    const settled = { bot: { ...s.row(early) }, filesFrom: "otto" };
    s.ok("bot.settle", { botId: early, work: "create", ok: true, ...settled });
    expect(reads(early)).toEqual(["calendar"]);
    s.ok("bot.duplicate", { botId: "otto", name: "Later" });
    const later = s.record.shell().bots.find((each) => each.name === "Later")!;
    expect(reads(later.id)).toEqual(["calendar"]);
  });

  it("#5570: a bot the engine copies, and one it makes with another's instructions, is marked by what that one read meanwhile", async () => {
    const s = await setup();
    const make = (kind: string, payload: Payload) => String(s.ok(kind, payload).receipt.made[0]);
    const source = make("bot.create", { name: "Notes", job: "Keeps notes.", agent: "codex" });
    await s.drained();
    const made = [
      make("bot.duplicate", { botId: source, name: "Twin" }),
      make("bot.create", {
        ...{ name: "Heir", job: "Keeps notes.", agent: "codex", instructionsFrom: source },
      }),
    ];
    hasRead(s, source);
    await s.drained();
    for (const id of made) {
      expect(s.row(id)).toMatchObject({ status: "ready" });
      expect(s.record.view((state) => state.googleReads(id))).toEqual(["calendar"]);
    }
  });

  it("#5570: a bot deleted for good takes its mark along, and one made later under its id has none", async () => {
    const s = await setup();
    hasRead(s);
    s.ok("bot.settle", { botId: "otto", work: "remove", ok: true, entry: "otto" });
    expect(s.reads()).toEqual(["calendar"]);
    s.ok("bot.settle", { botId: "otto", work: "purge", ok: true, entry: "otto" });
    expect(s.reads()).toEqual([]);
  });
});

describe("a bot moved from another computer", () => {
  it("#5570: brings its mark, and one that has read nothing brings none", async () => {
    for (const read of [true, false]) {
      const from = await otherComputer();
      if (read) from.record.countCalendarRead("one", from.botId);
      const record = testRecord(undefined, { newId: randomUUID });
      let sent: Payload = {};
      const { botId } = await moveTo(
        { record, botsRoot: tempDir("home-") },
        from,
        "Mac",
        (body) => {
          if (body.part === "bot") sent = body.bot as Payload;
        },
      );
      expect("googleRead" in sent).toBe(read);
      expect(record.view((state) => state.googleReads(botId))).toEqual(read ? ["calendar"] : []);
    }
  });

  it.each([
    ["settings", "bot", ["bot"]],
    ["files", "file", ["bot", "file"]],
    ["given files", "reference", ["bot", "file", "reference"]],
    ["first chat", "messages", ["bot", "file", "reference", "messages"]],
  ])(
    "#5510: that reads an account once its %s went stays, sends nothing it has written since, and brings its mark the next time",
    async (_, once, went) => {
      const from = await otherComputer();
      const folder = join(from.botsRoot, from.botId);
      const { hash, size } = addReferenceFile(folder, "rota.md", "Noor rows on Monday.", []);
      from.record.giveReference(from.botId, "rota.md", 1, hash, size, []);
      for (const title of ["Tides", "Rota"]) from.say(from.chat(title));
      const record = testRecord(undefined, { newId: randomUUID });
      const botsRoot = tempDir("home-");
      const parts: unknown[] = [];
      let last = "";
      const moving = moveTo({ record, botsRoot }, from, "Mac", ({ part, task }) => {
        const now = `${String(part)} ${String(task)}`;
        if (now !== last) parts.push(part);
        last = now;
        if (part === once) from.record.countCalendarRead("one", from.botId);
      });
      await expect(moving).rejects.toThrow(MOVE_CHANGED);
      expect(parts).toEqual(went);
      const { botId } = await moveTo({ record, botsRoot, working: true }, from, "Mac");
      expect(record.view((state) => state.googleReads(botId))).toEqual(["calendar"]);
    },
  );

  it("#5510: a list of what was read names mail and the calendar, each at most once, and nothing else", () => {
    for (const reads of [[], ["mail"], ["mail", "calendar"]])
      expect(isGoogleReads(reads)).toBe(true);
    for (const reads of ["mail", ["photos"], ["mail", "mail"], [["mail"]], null]) {
      expect(isGoogleReads(reads)).toBe(false);
    }
  });
});

describe("turning access on", () => {
  it("#5570: is refused for a bot whose own model may not, for each ability, and Off never is", async () => {
    const s = await connected();
    const onKiro =
      "Otto can't use your Google account on Kiro. Kiro may use chats to improve its AI.";
    for (const [on, why] of [
      [{ model: FREE }, CANT],
      [{ model: "other/large" }, CANT],
      [{ agent: "kiro", model: "k-1" }, onKiro],
    ] as const) {
      s.stands(on);
      for (const capability of ["read", "calendar-read", "draft"]) {
        expect(s.grant(capability)).toBe(why);
        expect(s.grant(capability, "off")).toBeNull();
      }
      expect(s.grant("send", "ask")).toBe(why);
    }
    s.stands({ model: PAID });
    expect(s.grant("calendar-read")).toBeNull();
  });
});

describe("choosing", () => {
  /** The ways that choose an agent none of whose models may, not one model. */
  const WHOLE = ["agent", "relocate"];

  /** Every way to choose a model or an agent that may not. */
  const choices = (s: Awaited<ReturnType<typeof setup>>, taskId: string) => ({
    model: () => s.refusal("bot.update", { botId: "otto", model: FREE }),
    agent: () =>
      s.refusal("bot.update", { botId: "otto", agent: "kiro", subscription: "kiro", model: "k-1" }),
    byBot: () =>
      s.refusal("bot.update", { botId: "otto", model: FREE, effort: null, by: "bot", taskId }),
    chat: () => s.refusal("task.model.set", { taskId, model: FREE }),
    relocate: () =>
      s.refusal("bot.relocate", {
        ...{ botId: "otto", worksOn: "machine-1", subscription: "kiro" },
        there: { known: true, runs: true, connected: true, reported: true, ready: ["kiro"] },
      }),
  });

  it("#5570: a model or an agent that may not is refused for a bot that has read, wherever it is chosen", async () => {
    const s = await setup();
    const taskId = s.chat();
    hasRead(s);
    const before = s.row();
    for (const [way, choose] of Object.entries(choices(s, taskId))) {
      expect(choose(), way).toBe(WHOLE.includes(way) ? heldFrom("Kiro") : HELD);
    }
    expect(s.row()).toEqual(before);
    expect(s.record.view((state) => state.task(taskId))!.model).toBeNull();
    // One that may is taken.
    expect(s.refusal("bot.update", { botId: "otto", agent: "codex", model: null })).toBeNull();
  });

  it("#5570: the same is refused while the bot's access to an account is on, and taken once it is off", async () => {
    const s = await connected();
    const taskId = s.chat();
    expect(s.grant("draft")).toBeNull();
    for (const [way, choose] of Object.entries(choices(s, taskId))) {
      expect(choose(), way).toBe(WHOLE.includes(way) ? turnOffFor("Kiro") : TURN_OFF);
    }
    expect(s.grant("draft", "off")).toBeNull();
    expect(choices(s, taskId).chat()).toBeNull();
    expect(choices(s, taskId).model()).toBeNull();
  });

  it("#5570: Undo of what a bot runs on doesn't put back a model that may not", async () => {
    const s = await setup();
    s.stands({ model: FREE });
    const taskId = s.chat();
    const change = { botId: "otto", model: PAID, by: "bot", taskId };
    s.ok("bot.update", change, `${REPORT_ID_PREFIX}tool:1`);
    const line = s.record.snapshot(taskId).messages.find((each) => each.line != null)!.line!;
    const { changeId } = line as unknown as { changeId: string };
    hasRead(s);
    expect(s.refusal("bot.runs-on.undo", { botId: "otto", changeId })).toBe(HELD);
    expect(s.row().model).toBe(PAID);
  });

  it("#5570: a bot already on such a model still takes a new effort, a name and its other settings", async () => {
    const s = await setup();
    s.stands({ model: FREE });
    hasRead(s);
    const taskId = s.chat();
    for (const change of [
      { effort: "high" },
      { effort: "low", model: FREE },
      { permissions: "ask" },
      { agent: "opencode", subscription: "opencode", model: FREE, effort: "high" },
    ]) {
      expect(s.refusal("bot.update", { botId: "otto", ...change })).toBeNull();
    }
    expect(s.refusal("task.model.set", { taskId, effort: "high" })).toBeNull();
    expect(s.refusal("bot.rename", { botId: "otto", name: "Otto Two" })).toBeNull();
    expect(s.row()).toMatchObject({ model: FREE, effort: "high" });
  });

  it("#5570: a bot that has read nothing and has no access chooses any", async () => {
    const s = await setup();
    const taskId = s.chat();
    const { relocate: _away, ...here } = choices(s, taskId);
    for (const [way, choose] of Object.entries(here)) expect(choose(), way).toBeNull();
  });
});

describe("the start of a run of a bot that has read", () => {
  const failed = (on: string, change?: string) => ({
    ...{ status: "failed", failureMessage: wontRun(on, change) },
    // The line says what to do, so the app shows it and no one is told to ask again.
    failureDetail: wontRun(on, change),
  });

  it("#5570: runs on a model that may", async () => {
    const s = await setup();
    hasRead(s);
    expect(await s.run(s.chat())).toMatchObject({ status: "finished" });
    expect(s.agent.opened.map((each) => each.model)).toEqual([PAID]);
  });

  it("#5570: sends nothing on a free model of the chat's own", async () => {
    const s = await setup();
    const taskId = s.chat();
    s.ok("task.model.set", { taskId, model: FREE });
    hasRead(s);
    expect(await s.run(taskId)).toMatchObject(failed("Free One"));
    s.nothingSent();
  });

  it("#5570: sends nothing once OpenCode's list says the bot's own model is free", async () => {
    const s = await setup();
    const taskId = s.chat();
    hasRead(s);
    s.listed("opencode", [model(PAID, true, "Paid"), model("opencode/other", false)]);
    expect(await s.run(taskId)).toMatchObject(failed("Paid"));
    s.nothingSent();
  });

  it("#5570: sends nothing on an agent none of whose models may", async () => {
    const s = await setup();
    s.listed("kiro", [model("k-1")]);
    s.stands({ agent: "kiro", model: "k-1" });
    hasRead(s);
    expect(await s.run(s.chat())).toMatchObject(failed("Kiro", "subscription"));
    s.nothingSent();
  });

  it("#5570: sends nothing of a routine", async () => {
    const s = await setup();
    s.stands({ model: FREE });
    hasRead(s);
    const made = s.ok("checkin.create", {
      ...{ botId: "otto", name: "Morning", text: "Plan the day." },
      schedule: { kind: "cron", expression: "0 9 * * *", timeZone: "UTC" },
    });
    const { id } = made.events[0]!.payload.checkIn as { id: string };
    s.ok("checkin.run", { checkInId: id });
    await s.drained();
    const turns = s.record
      .shell()
      .tasks.flatMap((task) => (task.botId === "otto" ? s.record.snapshot(task.id).turns : []));
    expect(turns).toEqual([expect.objectContaining(failed("Free One"))]);
    s.nothingSent();
  });

  it("#5570: sends nothing of a turn tried again after a usage limit", async () => {
    const s = await setup();
    const taskId = s.chat();
    s.ok("message.send", { taskId, text: "Hello" });
    const turnId = s.record.snapshot(taskId).turns[0]!.id;
    s.ok("turn.begin", { turnId, subscriptionId: "opencode" });
    const stopped = { failureKind: "usage-limit", failureMessage: "The usage limit was reached." };
    const resetsAt = s.clock.now() + 1000;
    s.ok("turn.end", { turnId, status: "failed", ...stopped, resetsAt });
    s.ok("turn.retry.schedule", { turnId });
    hasRead(s);
    s.stands({ model: FREE });
    s.clock.advance(2000);
    s.ok("turn.retry", { turnId });
    await s.drained();
    const turns = s.record.snapshot(taskId).turns;
    expect(turns).toHaveLength(2);
    expect(turns[1]).toMatchObject(failed("Free One"));
    s.nothingSent();
  });

  it("#5570: sends nothing of a turn a restart put back", async () => {
    const s = await setup();
    const taskId = s.chat();
    s.ok("message.send", { taskId, text: "Hello" });
    const turnId = s.record.snapshot(taskId).turns[0]!.id;
    s.ok("turn.begin", { turnId, subscriptionId: "opencode", model: PAID });
    hasRead(s);
    s.listed("opencode", [model(PAID, true, "Paid")]);
    // As a start does with a turn whose words never went out.
    s.ok("turns.recover", {});
    await s.drained();
    expect(s.record.snapshot(taskId).turns).toEqual([
      expect.objectContaining(failed("Paid", "subscription")),
    ]);
    s.nothingSent();
  });

  it("#5570: asks no such model for a chat's name", async () => {
    const s = await setup();
    s.stands({ model: FREE });
    const taskId = String(s.ok("task.create", { botId: "otto" }).events[0]!.taskId);
    hasRead(s);
    await s.run(taskId);
    await s.namer.callers["task.name.again"]!({ taskId });
    s.nothingSent();
  });

  it("#5570: a bot with access and no read still runs on such a model, and can't read there", async () => {
    const s = await connected();
    expect(s.grant("calendar-read")).toBeNull();
    const taskId = s.chat();
    s.db.prepare("UPDATE tasks SET model = ? WHERE id = ?").run(FREE, taskId);
    expect(await s.run(taskId)).toMatchObject({ status: "finished" });
    expect(s.agent.opened.map((each) => each.model)).toEqual([FREE]);
  });
});

describe("a call of the Google tools", () => {
  /** A turn of the bot running on `on`, whatever the bot is set to. */
  async function running(on: string, subscriptionId = "opencode") {
    const s = await connected();
    for (const capability of ["read", "calendar-read", "draft"])
      expect(s.grant(capability)).toBeNull();
    expect(s.grant("send", "ask")).toBeNull();
    const taskId = s.chat();
    s.ok("message.send", { taskId, text: "Hello" });
    const turnId = s.record.snapshot(taskId).turns[0]!.id;
    s.ok("turn.begin", { turnId, subscriptionId, model: on });
    const call = (name: string, input?: Frame) => s.call(name, input, taskId, turnId);
    return { ...s, call, outside: s.call };
  }

  it("#5570: is refused by the running turn's model, whatever the bot is set to, and names no account", async () => {
    const s = await running(FREE);
    expect(s.row().model).toBe(PAID);
    for (const [name, input] of [
      ["read_calendar", {}],
      ["read_gmail", {}],
      ["save_gmail_draft", DRAFT],
      ["send_gmail", DRAFT],
    ] as const) {
      expect(await s.call(name, input), name).toEqual({ text: TOOL_CANT, refused: true });
    }
    expect(s.fake.api).toEqual([]);
    expect(s.reads()).toEqual([]);
  });

  it("#5570: in a turn on an agent closed as a whole, the bot is told so by the agent's name", async () => {
    const s = await running("k-1", "kiro");
    expect(await s.call("read_calendar")).toEqual({
      text: "You can't use a Google account on Kiro. Kiro may use chats to improve its AI.",
      refused: true,
    });
  });

  it("#5570: reads nothing while another chat of the bot runs on a model that may not, and reads once that run is over", async () => {
    const s = await running(PAID);
    const other = s.chat();
    s.ok("message.send", { taskId: other, text: "Hello" });
    const turnId = s.record.snapshot(other).turns[0]!.id;
    s.ok("turn.begin", { turnId, subscriptionId: "opencode", model: FREE });
    s.fake.api.length = 0;
    for (const name of ["read_calendar", "read_gmail"]) {
      expect(await s.call(name), name).toEqual({ text: RUNS_ELSEWHERE, refused: true });
    }
    expect(s.fake.api).toEqual([]);
    expect(s.reads()).toEqual([]);
    // Nothing is read for a draft.
    expect(await s.outside("save_gmail_draft", DRAFT)).toMatchObject({ refused: false });
    s.ok("turn.end", { turnId, status: "finished" });
    expect(await s.call("read_calendar")).toMatchObject({ refused: false });
    expect(s.reads()).toEqual(["calendar"]);
  });

  it("#5570: goes on in a turn on a model that may, also when the bot's setting has changed since", async () => {
    const s = await running(PAID);
    expect(await s.call("read_calendar")).toMatchObject({ refused: false });
    s.db.prepare("UPDATE bots SET model = ? WHERE id = 'otto'").run(FREE);
    expect(await s.call("read_calendar")).toMatchObject({ refused: false });
  });
});

describe("what the app is told", () => {
  /** What the owner's app gets of Otto and of OpenCode. */
  async function shown(s: Awaited<ReturnType<typeof setup>>) {
    const me = await owner((await serve(s.record)).port);
    me.send({ t: "follow", stream: "shell" });
    for (;;) {
      const frame = await me.next();
      if (frame.t !== "shell") continue;
      const bots = frame.bots as (Frame & { id: string })[];
      const plans = frame.subscriptions as (Frame & { id: string; models: Frame[] })[];
      const of = (id: string) => plans.find((each) => each.id === id)!;
      return { otto: bots.find((each) => each.id === "otto")!, of };
    }
  }

  it("#5570: nothing of a bot this isn't about, and the reason of one it is", async () => {
    const s = await setup();
    s.db.exec(`INSERT INTO subscriptions (id, agent, name, home, created_at)
      VALUES ('work', 'opencode', 'Work', '/nowhere/work', 1)`);
    s.listed("work", LIST);
    const before = await shown(s);
    expect(before.otto).not.toHaveProperty("google");
    expect(before.of("work").models.map((each) => each.noGoogle)).toEqual([
      undefined,
      true,
      true,
      true,
    ]);
    expect(before.of("opencode")).not.toHaveProperty("noGoogle");
    expect(before.of("codex")).not.toHaveProperty("noGoogle");
    expect(before.of("kiro").noGoogle).toBe(true);
    hasRead(s);
    const agents = { kiro: heldFrom("Kiro") };
    expect((await shown(s)).otto.google).toEqual({ choice: HELD, agents });
    s.stands({ model: FREE });
    expect((await shown(s)).otto.google).toEqual({ choice: HELD, agents, access: CANT });
  });
});

describe("OpenCode's prices", () => {
  const unpriced = LIST.map(({ free: _, ...each }) => each);

  /** Its looks here: each reads `list.now` when the engine lets it read the models. */
  function looks(s: Awaited<ReturnType<typeof setup>>, list: { now: KeptModel[] }) {
    let reads = 0;
    const adapter = {
      kind: "opencode",
      async look(input: LookInput) {
        const found = { found: true, signedIn: true };
        if (input.readModels?.({ signedIn: true }) === false) return found;
        reads += 1;
        return { ...found, models: list.now };
      },
    } as unknown as AgentAdapter;
    const work = createAgentWork({
      ...{ record: s.record, agents: new Map([["opencode", adapter]]), env: {}, clock: s.clock },
      cwd: tempDir("engine-home-"),
    });
    onTestFinished(() => work.close());
    /** How many looks have read the models, once one more has been made after `ms`. */
    return async (ms: number) => {
      s.clock.advance(ms);
      await work.lookAll();
      return reads;
    };
  }

  it("#5570: that don't come leave those known before, so a bot that has read runs on, and are asked for again within the hour", async () => {
    const s = await setup();
    hasRead(s);
    const list = { now: LIST.filter(({ id }) => id !== "opencode/unsaid") };
    const readsAfter = looks(s, list);
    expect(await readsAfter(0)).toBe(1);
    // Without them, all as they were known, and asked for again.
    list.now = unpriced.filter(({ id }) => id !== "opencode/unsaid");
    expect(await readsAfter(MODELS_KEEP_MS)).toBe(2);
    expect(await s.run(s.chat())).toMatchObject({ status: "finished" });
    expect(await readsAfter(MODELS_EMPTY_KEEP_MS - 1)).toBe(2);
    // One whose price was never known stays closed.
    list.now = unpriced;
    expect(await readsAfter(1)).toBe(3);
    expect(s.refusal("bot.update", { botId: "otto", model: "opencode/unsaid" })).toBe(HELD);
    // The next that come count, and a list with all of them stands for the day.
    list.now = [model(PAID, true, "Paid"), model("opencode/other", false)];
    expect(await readsAfter(MODELS_EMPTY_KEEP_MS)).toBe(4);
    expect(await s.run(s.chat())).toMatchObject({ failureMessage: wontRun("Paid") });
    expect(await readsAfter(MODELS_EMPTY_KEEP_MS)).toBe(4);
  });

  it("#5570: missing from a list kept before there were any are asked for within the hour too", async () => {
    const s = await setup();
    const seen = { version: null, signedIn: true, plan: null };
    s.ok(
      "subscription.models",
      { subscriptionId: "opencode", models: unpriced, seen },
      `${REPORT_ID_PREFIX}${randomUUID()}`,
    );
    const readsAfter = looks(s, { now: LIST });
    expect(await readsAfter(MODELS_EMPTY_KEEP_MS - 1)).toBe(0);
    expect(await readsAfter(1)).toBe(1);
  });
});

describe("with a team", () => {
  const CANT_HAVE = "Otto can't run on this model. The owner can see why.";
  const KIRO_CANT = "Otto can't run on Kiro. The owner can see why.";

  it("#5570: only the owner is told why a choice is refused, and nobody else learns of the account", async () => {
    const s = await setup();
    const taskId = s.chat();
    addPerson(s.db, "kit", "manager");
    addPerson(s.db);
    const chosen = (kind: string, payload: Payload, from?: From) =>
      s.record.commit({ ...{ id: randomUUID(), kind, payload, at: 1 }, ...(from && { from }) })
        .receipt.error;
    const there = { known: true, runs: true, connected: true, reported: true, ready: ["kiro"] };
    const moved = { botId: "otto", worksOn: "machine-1", subscription: "kiro", there };
    const mine: From = { allowed: "owner", owner: true };
    const kits: From = { allowed: "manage", owner: false, person: "kit" };
    const sams: From = { allowed: "operate", owner: false, person: "sam" };
    hasRead(s);
    expect(chosen("task.model.set", { taskId, model: FREE }, mine)).toBe(HELD);
    expect(chosen("task.model.set", { taskId, model: FREE }, sams)).toBe(CANT_HAVE);
    expect(chosen("bot.update", { botId: "otto", model: FREE }, kits)).toBe(CANT_HAVE);
    expect(chosen("bot.relocate", moved, mine)).toBe(heldFrom("Kiro"));
    expect(chosen("bot.relocate", moved, kits)).toBe(KIRO_CANT);
    // What the bot chooses for itself is read in its chat.
    const own = { botId: "otto", model: FREE, effort: null, by: "bot", taskId };
    expect(chosen("bot.update", own)).toBe(CANT_HAVE);
  });

  it("#5570: a run that doesn't start says so to everyone in the chat, and nothing of the account", async () => {
    const s = await setup();
    const taskId = s.chat();
    s.ok("task.model.set", { taskId, model: FREE });
    hasRead(s);
    addPerson(s.db);
    const line = "Otto can't run on Free One. Choose another model.";
    expect(await s.run(taskId)).toMatchObject({ failureMessage: line, failureDetail: line });
    s.nothingSent();
  });

  it("#5570: a Manager's app has which choices are closed and nothing of the account, a Member's neither", async () => {
    const s = await setup();
    hasRead(s);
    addPerson(s.db, "kit", "manager");
    addPerson(s.db);
    const scopes = ["read", "operate", "manage"] as const;
    const kit = addDevice(s.record, s.db, "kit", [...scopes]);
    const sam = addDevice(s.record, s.db, "sam", [...scopes]);
    const server = await serve(s.record);
    const enter = async (credential: string) => {
      const peer = await connect(server.port);
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
      expect(await peer.next()).toMatchObject({ t: "welcome" });
      await peer.call("connection.understands", { agents: [...KNOWN_AGENTS] });
      return peer;
    };
    const apps = { mine: await owner(server.port), kits: await enter(kit), sams: await enter(sam) };
    const google = async (peer: Peer) => {
      peer.send({ t: "follow", stream: "shell" });
      for (;;) {
        const frame = await peer.next();
        if (frame.t !== "shell") continue;
        return (frame.bots as (Frame & { id: string })[]).find((each) => each.id === "otto")!
          .google;
      }
    };
    expect(await google(apps.mine)).toEqual({ choice: HELD, agents: { kiro: heldFrom("Kiro") } });
    expect(await google(apps.kits)).toEqual({ choice: CANT_HAVE, agents: { kiro: KIRO_CANT } });
    expect(await google(apps.sams)).toBeUndefined();
  });
});
