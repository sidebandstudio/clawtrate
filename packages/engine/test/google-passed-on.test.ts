// What was read of a Google account goes to no bot on a model that may not use one: out of a chat an
// account was read in, a bot on one that may is given it and is held to that too, and any other is
// given nothing. The bots run on scripted agents, through the engine's own runner and tools; what
// must not reach a bot is looked for in everything its program was given.
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent, type AgentAdapter, type ScriptStep } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { BOT_TEAM_PROPOSAL_OLD } from "../src/bots/team-proposal.ts";
import {
  botEffectHandlers,
  createBotResolver,
  createToolEndpoint,
  createTurnRunner,
  Live,
  TOOLS_RULES,
} from "../src/index.ts";
import { MOVE_CHANGED, MOVE_NOT_TAKEN } from "../src/move.ts";
import { viewEvent } from "../src/older-view.ts";
import { T3_CODE_TOOLS } from "../src/tools/t3code.ts";
import type { ToolContext } from "../src/tools/tool.ts";
import type { Payload } from "../src/types.ts";
import { REPORT_ID_PREFIX } from "../src/worker.ts";
import { connected, FREE, LIST, PAID } from "./google-models-setup.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { moveTo, otherComputer } from "./moved.ts";
import { manualClock, serve } from "./socket.ts";

/** What was read, which no bot on a model that may not is ever given. */
const SECRET = "Harbour lunch at noon";

const NOT_SENT =
  "This chat has read a Google account, and Otto runs on a model that can't use one. Nothing was sent.";
const NO_ANSWER =
  "Maple can't pass on its answer: it has read a Google account, and you run on a model that can't use one.";
const NO_ANSWER_LATER =
  "Maple can't pass on its answer to Otto: it has read a Google account, and Otto runs on a model that can't use one.";
const NOT_GIVEN =
  "Maple wrote something you can't be given: it has read a Google account, and you run on a model that can't use one.";
const NOT_MADE =
  "This chat has read a Google account, so a bot made from it needs a model that can use one.";
const NOT_PROFILE =
  "This chat has read a Google account, so nothing from it goes into what every bot is told about the person.";
const NOT_JOB =
  "This chat has read a Google account, so nothing from it goes into what other bots are told about you.";
const NOT_T3 =
  "This chat has read a Google account, so nothing from it can be written in T3 Code, whose threads can run on any model.";

const say = (text: string): ScriptStep => ({ type: "say", pieces: [text] });
const use = (tool: string, input: Record<string, unknown> = {}): ScriptStep => ({
  ...{ type: "tool", id: `call-${tool}`, tool, input, tell: true },
});
/** Where the script stops for what the test does there (`meanwhile`). */
const HERE: ScriptStep = { type: "pause", ms: 1 };

/**
 * Maple and Zoe on a model that may use a Google account and Otto on one that may not, each with a
 * scripted agent of its own that plays what `plays` gives it, a turn each, and else says "Done.".
 * With `at`, the same engine opened again.
 */
async function bots(at: { path: string; root: string; home: string } | undefined = undefined) {
  const where = at ?? { path: recordPath(), root: tempDir("bots-"), home: tempDir("home-") };
  const { path, root, home } = where;
  const record = testRecord(path, { newId: randomUUID });
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  const clock = manualClock();
  clock.advance(10_000);
  const tried = (kind: string, payload: Payload, id: string = randomUUID()) =>
    record.commit({ id, kind, payload, at: clock.now() });
  const ok = (kind: string, payload: Payload, id?: string) => {
    const result = tried(kind, payload, id);
    expect(result.receipt.error, kind).toBeNull();
    return result;
  };
  const refused = (kind: string, payload: Payload) => tried(kind, payload).receipt.error;

  const scripts = new Map<string, (readonly ScriptStep[])[]>();
  const meanwhile: (() => void)[] = [];
  const agents = new Map<string, ScriptedAgent>();
  const agentOf = (botId: string): ScriptedAgent => {
    const known = agents.get(botId);
    if (known !== undefined) return known;
    const turns = new Proxy([] as (readonly ScriptStep[])[], {
      get: () => scripts.get(botId)?.shift() ?? [say("Done.")],
    });
    const agent = new ScriptedAgent({
      turns,
      clock: { sleep: async () => meanwhile.shift()?.() },
    });
    agents.set(botId, agent);
    return agent;
  };
  const adapter: AgentAdapter = {
    kind: "opencode",
    capabilities: () => agentOf("maple").capabilities(),
    openSession: (input) => agentOf(basename(input.cwd)).openSession(input),
  };
  const endpoint = createToolEndpoint({ record, botsRoot: root, home, clock });
  const runner = createTurnRunner({
    ...{ record, live: new Live(), clock, tools: endpoint },
    agents: new Map([["opencode", adapter]]),
    resolveBot: createBotResolver({ record, botsRoot: root, rules: TOOLS_RULES }),
  });
  onTestFinished(async () => {
    endpoint.close();
    await runner.close();
  });
  await serve(record, { tools: endpoint, clock, readers: endpoint.readers() });
  let worker: ReturnType<typeof record.startWorker> | undefined;
  /** Everything waiting is done, the engine's worker started with the first. */
  const drained = async () => {
    worker ??= record.startWorker({
      handlers: { ...botEffectHandlers(record, root), ...runner.handlers },
      now: clock.now,
    });
    await worker.drain();
  };
  /** This engine does nothing more, for the same one to be opened again. */
  const stop = () => worker?.stop();
  if (at === undefined) {
    ok(
      "subscription.models",
      { subscriptionId: "opencode", models: LIST },
      `${REPORT_ID_PREFIX}${randomUUID()}`,
    );
    for (const [name, model] of [
      ["Maple", PAID],
      ["Zoe", PAID],
      ["Otto", FREE],
    ]) {
      ok("bot.create", { name, job: "Helps.", agent: "opencode", model, permissions: "full" });
    }
    await drained();
  }

  const chat = (botId: string) => String(ok("task.create", { botId }).events[0]!.taskId);
  const main = (botId: string) => record.view((state) => state.mainTask(botId))!.id;
  const plays = (botId: string, ...turns: (readonly ScriptStep[])[]) =>
    scripts.set(botId, [...(scripts.get(botId) ?? []), ...turns]);
  /** The bot reads the calendar in the chat, as the engine writes it before Google is asked. */
  const reads = (botId: string, taskId: string) =>
    expect(record.countCalendarRead("one", botId, taskId)).toBe(true);
  /** The person writes in the chat, and everything that follows is done. */
  const says = async (taskId: string, text = "Hello", more: Payload = {}) => {
    ok("message.send", { taskId, text, ...more });
    await drained();
  };
  /** Everything the bot's program was given. */
  const given = (botId: string) => agentOf(botId).prompts.join("\n---\n");
  const messages = (taskId: string) => record.snapshot(taskId).messages;
  /** What the bot said in the chat last: the tool's own words, for a script that ends with it. */
  const told = (taskId: string) => messages(taskId).findLast(({ role }) => role === "bot")?.text;
  const chatRead = (taskId: string) => record.view((state) => state.googleReadIn(taskId));
  const botRead = (botId: string) => record.view((state) => state.googleReads(botId));
  const tasksOf = (botId: string) =>
    record
      .shell()
      .tasks.filter((task) => task.botId === botId && !task.isMain)
      .map(({ id }) => id);
  const begin = (taskId: string): { taskId: string; turnId: string } => {
    const turnId = record.snapshot(taskId).turns.at(-1)!.id;
    ok("turn.begin", { turnId, canSteer: false, subscriptionId: "opencode" });
    return { taskId, turnId };
  };
  /** Nothing read of the account reached Otto, and neither Otto nor a chat of Otto's has the mark. */
  const nothingToOtto = () => {
    expect(given("otto")).not.toContain(SECRET);
    expect(botRead("otto")).toEqual([]);
    for (const taskId of [...tasksOf("otto"), main("otto")]) expect(chatRead(taskId)).toEqual([]);
  };
  /** A chat of Maple's in which the calendar was read, and Maple said what it holds. */
  const readChat = async (taskId = chat("maple")) => {
    reads("maple", taskId);
    plays("maple", [say(SECRET)]);
    await says(taskId, "What's on?");
    return taskId;
  };
  return {
    ...{ ...where, record, db, clock, tried, ok, refused, drained, chat, main, plays, reads },
    ...{ says, given, messages, told, chatRead, botRead, tasksOf, begin, nothingToOtto, readChat },
    ...{ meanwhile, stop },
  };
}

describe("a chat's mark", () => {
  it("#5570: a read marks its chat with its bot, before Google has the request, and no other chat", async () => {
    const s = await connected();
    expect(s.grant("calendar-read")).toBeNull();
    expect(s.grant("read")).toBeNull();
    const [taskId, other] = [s.chat(), s.chat()];
    const marked = () => s.record.view((state) => state.googleReadIn(taskId));
    const seen: unknown[] = [];
    s.fake.beforeApi = async () => void seen.push(marked());
    await s.call("read_calendar", {}, taskId);
    expect(seen[0]).toEqual(["calendar"]);
    await s.call("read_gmail", { query: "lunch" }, taskId);
    expect(marked()).toEqual(["mail", "calendar"]);
    expect(s.record.view((state) => state.googleReadIn(other))).toEqual([]);
    expect(s.reads()).toEqual(["mail", "calendar"]);
  });

  it("#5570: it goes with its chat, deleted alone or with its bot, and the bot's stays", async () => {
    const s = await bots();
    const [one, two] = [s.chat("maple"), s.chat("maple")];
    for (const taskId of [one, two]) s.reads("maple", taskId);
    const kept = () =>
      s.db.prepare("SELECT key FROM meta WHERE key LIKE 'google-read-chat:%'").all();
    s.ok("task.archive", { taskId: one });
    s.ok("task.delete", { taskId: one });
    expect(s.record.view((state) => state.googleReadChats())).toEqual([two]);
    expect(s.botRead("maple")).toEqual(["calendar"]);
    s.ok("bot.remove", { botId: "maple" });
    await s.drained();
    s.ok("bot.purge", { botId: "maple" });
    await s.drained();
    expect(kept()).toEqual([]);
  });

  it("#5570: reads from before chats were marked mark the chats whose runs used an account, once", async () => {
    const s = await bots();
    const [used, other] = [s.chat("maple"), s.chat("maple")];
    await s.says(used);
    await s.says(other);
    s.db.prepare("UPDATE turns SET used_account = 1 WHERE task_id = ?").run(used);
    s.db.exec(`INSERT INTO connections (id, provider, address, connected_by, state, scopes_json,
        connected_at, revision, reported)
      VALUES ('one', 'google', 'desk@example.com', 'me', 'connected', '[]', 0, 1, 1)`);
    s.db.exec(`INSERT INTO connection_log (connection_id, bot_id, bot_sequence, agent, capability,
        outcome, occurred_at, item_count, item_ids_json)
      SELECT 'one', id, bot_sequence, agent, 'calendar-read', 'ok', 1, 0, '[]' FROM bots WHERE id = 'maple'`);
    s.record.markLoggedReads();
    expect([s.chatRead(used), s.chatRead(other)]).toEqual([["calendar"], []]);
    s.db.prepare("UPDATE turns SET used_account = 1 WHERE task_id = ?").run(other);
    s.record.markLoggedReads();
    expect(s.chatRead(other)).toEqual([]);
  });

  it("#5570: a bot moved from another computer brings its chats' marks", async () => {
    const from = await otherComputer();
    const [read, plain] = [from.chat("Read"), from.chat("Plain")];
    for (const taskId of [read, plain]) from.say(taskId);
    from.record.countCalendarRead("one", from.botId, read);
    const record = testRecord(undefined, { newId: randomUUID });
    const { chatOf } = await moveTo({ record, botsRoot: tempDir("home-") }, from);
    const marks = ["Read", "Plain"].map((title) =>
      record.view((state) => state.googleReadIn(chatOf(title))),
    );
    expect(marks).toEqual([["calendar"], []]);
  });

  it("#5570: a chat that reads one first while its bot moves keeps the bot here, and brings its mark the next time", async () => {
    const from = await otherComputer();
    const read = from.chat("Read");
    from.say(read);
    // The bot has its own mark already, from a chat since deleted.
    from.record.countCalendarRead("one", from.botId);
    const record = testRecord(undefined, { newId: randomUUID });
    const botsRoot = tempDir("home-");
    const parts: unknown[] = [];
    const moving = moveTo({ record, botsRoot }, from, "Mac", ({ part }) => {
      parts.push(part);
      if (part === "bot") from.record.countCalendarRead("one", from.botId, read);
    });
    await expect(moving).rejects.toThrow(MOVE_CHANGED);
    expect(parts).toContain("file");
    expect(parts).not.toContain("messages");
    const { chatOf } = await moveTo({ record, botsRoot, working: true }, from, "Mac");
    expect(record.view((state) => state.googleReadIn(chatOf("Read")))).toEqual(["calendar"]);
  });

  it("#5570: a chat that comes with a mark the home doesn't know makes no bot there", async () => {
    const from = await otherComputer();
    const record = testRecord(undefined, { newId: randomUUID });
    const moving = moveTo({ record, botsRoot: tempDir("home-") }, from, "Mac", ({ tasks }) => {
      if (Array.isArray(tasks)) (tasks[0] as Payload).googleRead = ["photos"];
    });
    await expect(moving).rejects.toThrow(MOVE_NOT_TAKEN);
    // Only the one every home of these checks has.
    expect(record.shell().bots.map(({ name }) => name)).toEqual(["Bot"]);
  });
});

describe("a message to another bot", () => {
  it("#5570: from a chat that read an account, nothing goes to a bot on a model that may not", async () => {
    const s = await bots();
    const taskId = await s.readChat();
    writeFileSync(join(s.root, "maple", "plan.txt"), SECRET);
    for (const files of [{}, { files: ["plan.txt"] }]) {
      s.plays("maple", [use("message_bot", { bot: "Otto", message: SECRET, ...files })]);
      await s.says(taskId, "Tell Otto");
      expect(s.told(taskId)).toBe(NOT_SENT);
    }
    expect(s.tasksOf("otto")).toEqual([]);
    s.nothingToOtto();
  });

  it("#5570: to a bot on a model that may it goes, and counts as read there", async () => {
    const s = await bots();
    const taskId = await s.readChat();
    s.plays("maple", [use("message_bot", { bot: "Zoe", message: SECRET })]);
    await s.says(taskId, "Tell Zoe");
    expect(s.given("zoe")).toContain(SECRET);
    const [there] = s.tasksOf("zoe");
    expect([s.chatRead(there!), s.botRead("zoe")]).toEqual([["calendar"], ["calendar"]]);
    expect(s.chatRead(s.main("zoe"))).toEqual([]);
    // Held from then on as a bot that read one itself, and so is what Zoe sends on from there.
    expect(s.refused("bot.update", { botId: "zoe", model: FREE })).toContain("Zoe has read");
    s.plays("zoe", [use("message_bot", { bot: "Otto", message: SECRET })]);
    await s.says(there!, "Tell Otto");
    expect(s.told(there!)).toBe(NOT_SENT);
    s.nothingToOtto();
  });

  it("#5570: it counts as read once it is taken in, though its bot has not been given it yet", async () => {
    const s = await bots();
    const taskId = await s.readChat();
    s.ok("message.send", { taskId, text: "Tell Zoe" });
    const run = s.begin(taskId);
    const startedBy = { botId: "maple", ...run, tool: "message_bot" };
    s.ok("task.start", { botId: "zoe", text: SECRET, replyBack: true, startedBy });
    expect(s.given("zoe")).toBe("");
    expect(s.botRead("zoe")).toEqual(["calendar"]);
    expect(s.refused("bot.update", { botId: "zoe", model: FREE })).toContain("Zoe has read");
  });

  it("#5570: not to one that may but is at work on a model that may not", async () => {
    const s = await bots();
    const taskId = await s.readChat();
    const at = s.chat("zoe");
    s.ok("task.model.set", { taskId: at, model: FREE });
    s.ok("message.send", { taskId: at, text: "Hello" });
    const { id: turnId } = s.record.snapshot(at).turns[0]!;
    s.ok("turn.begin", {
      ...{ turnId, canSteer: false, subscriptionId: "opencode", model: FREE },
    });
    s.ok("message.send", { taskId, text: "Tell Zoe" });
    const startedBy = { botId: "maple", ...s.begin(taskId), tool: "message_bot" };
    expect(s.refused("task.start", { botId: "zoe", text: SECRET, startedBy })).toBe(
      NOT_SENT.replace("Otto", "Zoe"),
    );
  });

  it("#5570: from another chat of that bot, everything goes as before", async () => {
    const s = await bots();
    await s.readChat();
    const taskId = s.chat("maple");
    s.plays("maple", [use("message_bot", { bot: "Otto", message: "Plain words", wait: true })]);
    s.plays("otto", [say("Plain answer")]);
    await s.says(taskId, "Ask Otto");
    expect(s.given("otto")).toContain("Plain words");
    expect(s.told(taskId)).toBe("Plain answer");
    expect([s.chatRead(taskId), s.botRead("otto")]).toEqual([[], []]);
  });

  it("#5570: what a person sends or hands on themselves is never held, and marks nothing", async () => {
    const s = await bots();
    const taskId = await s.readChat();
    s.ok("task.handTo", { taskId, botId: "otto", text: "Lunch is at the harbour" });
    await s.drained();
    await s.says(s.main("otto"), "Lunch is at the harbour, again");
    expect(s.given("otto")).toContain("Lunch is at the harbour");
    expect(s.given("otto")).toContain("Lunch is at the harbour, again");
    s.nothingToOtto();
  });
});

describe("the answer to a bot that asked", () => {
  /** Otto asks Maple, who reads the calendar only then and says what it holds. */
  const asks = async (wait: boolean, botId = "otto") => {
    const s = await bots();
    const taskId = s.chat(botId);
    s.plays(botId, [use("message_bot", { bot: "Maple", message: "When is lunch?", wait })]);
    s.plays("maple", [HERE, say(SECRET)]);
    s.meanwhile.push(() => s.reads("maple", s.tasksOf("maple")[0]!));
    await s.says(taskId, "Ask Maple");
    return { ...s, taskId };
  };

  it("#5570: isn't given back at once to one on a model that may not, which is told why", async () => {
    const s = await asks(true);
    expect(s.told(s.taskId)).toBe(NO_ANSWER);
    expect(s.told(s.tasksOf("maple")[0]!)).toBe(SECRET);
    await s.says(s.taskId, "And now?");
    s.nothingToOtto();
  });

  it("#5570: nor when it comes back later as a message, whose run is told why", async () => {
    const s = await asks(false);
    expect(s.given("otto")).toContain(NO_ANSWER_LATER);
    const back = s.messages(s.taskId).find(({ fromBot }) => fromBot === "maple");
    // The engine's own word: none of Maple's.
    expect(back).toMatchObject({ text: NO_ANSWER_LATER, unfinished: { kind: "run-unfinished" } });
    s.nothingToOtto();
  });

  it("#5570: nor late, after its call ended, with the engine opened again on the way", async () => {
    const first = await bots();
    const taskId = first.chat("otto");
    first.ok("message.send", { taskId, text: "Ask Maple" });
    const run = first.begin(taskId);
    const startedBy = { botId: "otto", ...run, tool: "message_bot" };
    const made = first.ok("task.start", { botId: "maple", text: "When?", startedBy }).receipt.made;
    const there = made[0]!;
    first.ok("handoff.late", { taskId: there });
    first.ok("turn.end", { turnId: run.turnId, status: "finished" });
    await first.stop();
    const second = await bots(first);
    second.plays("maple", [HERE, say(SECRET)]);
    second.meanwhile.push(() => second.reads("maple", there));
    await second.drained();
    expect(second.told(there)).toBe(SECRET);
    expect(second.given("otto")).toBe("");
    await second.stop();
    const s = await bots(second);
    expect(s.chatRead(there)).toEqual(["calendar"]);
    await s.says(taskId, "Any news?");
    expect(s.given("otto")).toContain("Any news?");
    expect(s.given("otto")).toContain(NO_ANSWER_LATER);
    s.nothingToOtto();
  });

  it("#5570: goes back to one that may, at once or later, and counts as read there", async () => {
    for (const wait of [true, false]) {
      const s = await asks(wait, "zoe");
      if (wait) expect(s.told(s.taskId)).toBe(SECRET);
      else expect(s.given("zoe")).toContain(SECRET);
      expect([s.chatRead(s.taskId), s.botRead("zoe")]).toEqual([["calendar"], ["calendar"]]);
    }
  });
});

describe("a bot's own chats", () => {
  it("#5570: a chat it starts from one that read an account has the mark too", async () => {
    const s = await bots();
    const taskId = await s.readChat();
    const before = s.tasksOf("maple");
    s.plays("maple", [use("start_task", { handoff: "background", message: SECRET })]);
    await s.says(taskId, "Go on elsewhere");
    const started = s.tasksOf("maple").find((id) => !before.includes(id));
    expect(started, s.told(taskId)).toBeDefined();
    expect(s.chatRead(started!)).toEqual(["calendar"]);
    s.plays("maple", [use("message_bot", { bot: "Otto", message: SECRET })]);
    await s.says(started!, "Tell Otto");
    expect(s.told(started!)).toBe(NOT_SENT);
    s.nothingToOtto();
  });

  it("#5570: so has one it started there before, once it sends a message to it", async () => {
    const s = await bots();
    const taskId = s.chat("maple");
    const before = s.tasksOf("maple");
    s.plays("maple", [use("start_task", { handoff: "background", message: "Plan the day" })]);
    await s.says(taskId, "Go on elsewhere");
    const started = s.tasksOf("maple").find((id) => !before.includes(id))!;
    expect(s.chatRead(started)).toEqual([]);
    s.reads("maple", taskId);
    s.plays("maple", [use("message_task", { task_id: started, message: SECRET })]);
    await s.says(taskId, "Tell the other chat");
    const sent = s.messages(started).map(({ text }) => text);
    expect(sent, s.told(taskId)).toContain(SECRET);
    expect(s.chatRead(started)).toEqual(["calendar"]);
  });

  it("#5570: so has one that a routine it made there runs in", async () => {
    const s = await bots();
    const taskId = await s.readChat();
    s.ok("message.send", { taskId, text: "Every day" });
    const { turnId } = s.begin(taskId);
    const made = s.ok("checkin.schedule", {
      ...{ botId: "maple", taskId, turnId, name: "Lunch", text: SECRET },
      schedule: { kind: "every", ms: 86_400_000, anchor: 0 },
    });
    const checkIn = made.events.find(({ kind }) => kind === "checkin.created")!.payload.checkIn;
    const before = s.tasksOf("maple");
    s.ok("checkin.run", { checkInId: (checkIn as { id: string }).id });
    const ran = s.tasksOf("maple").find((id) => !before.includes(id));
    expect(s.chatRead(ran!)).toEqual(["calendar"]);
  });
});

describe("reading another bot's chat", () => {
  /** The bot reads Maple's chat, which the person linked in its own. */
  const readsIt = async (botId: string) => {
    const s = await bots();
    const from = await s.readChat();
    const taskId = s.chat(botId);
    s.plays(botId, [use("read_task", { task_id: from })]);
    await s.says(taskId, "Read this", { links: [from] });
    return { ...s, taskId };
  };

  it("#5570: one that read an account isn't read by a bot on a model that may not", async () => {
    const s = await readsIt("otto");
    expect(s.told(s.taskId)).toBe(NOT_GIVEN);
    await s.says(s.taskId, "And now?");
    s.nothingToOtto();
  });

  it("#5570: one that may reads it, and it counts as read there", async () => {
    const s = await readsIt("zoe");
    expect(s.told(s.taskId)).toContain(SECRET);
    expect([s.chatRead(s.taskId), s.botRead("zoe")]).toEqual([["calendar"], ["calendar"]]);
  });
});

describe("a bot team", () => {
  const team = (...ids: string[]) => ({
    ...{ name: "Homes", goal: SECRET, leadBotId: "maple" },
    members: ids.map((botId) => ({ botId, role: SECRET })),
  });

  it("#5570: its open chat gives a bot on a model that may not the person's words and no bot's", async () => {
    const s = await bots();
    const teamId = s.ok("botTeam.create", {
      ...{ name: "Homes", leadBotId: "maple", route: "open" },
      members: ["maple", "zoe", "otto"].map((botId) => ({ botId, role: "" })),
    }).receipt.made[0]!;
    const taskId = s.ok("botTeam.chat", { teamId }).receipt.made[0]!;
    await s.readChat(taskId);
    const events: unknown[] = [];
    s.record.subscribe((event) => events.push(viewEvent(event, {} as never)));
    s.ok("task.handTo", { taskId, botId: "otto", text: "What do you think, Otto?" });
    await s.drained();
    expect(s.given("otto")).toContain("What do you think, Otto?");
    expect(s.given("otto")).toContain("What's on?");
    expect(s.given("otto")).toContain(NOT_GIVEN);
    s.nothingToOtto();

    s.plays("zoe", [say(`Zoe says ${SECRET}`)]);
    s.ok("task.handTo", { taskId, botId: "zoe", text: "And you, Zoe?" });
    await s.drained();
    expect(s.given("zoe")).toContain(SECRET);
    expect(s.chatRead(s.tasksOf("zoe")[0]!)).toEqual(["calendar"]);
    expect(s.botRead("zoe")).toEqual(["calendar"]);
    // Which chats it came from is the engine's own record.
    expect(JSON.stringify(events)).not.toContain("googleFrom");
  });

  it("#5570: one that moved to such a model since the request is given none of it either", async () => {
    const s = await bots();
    const teamId = s.ok("botTeam.create", {
      ...{ name: "Homes", leadBotId: "maple", route: "open" },
      members: ["maple", "zoe"].map((botId) => ({ botId, role: "" })),
    }).receipt.made[0]!;
    const taskId = s.ok("botTeam.chat", { teamId }).receipt.made[0]!;
    s.plays("maple", [say(SECRET)]);
    await s.says(taskId, "What's on?");
    s.ok("task.handTo", { taskId, botId: "zoe", text: "And you, Zoe?" });
    s.ok("bot.update", { botId: "zoe", model: FREE });
    s.reads("maple", taskId);
    await s.drained();
    expect(s.given("zoe")).toContain("And you, Zoe?");
    expect(s.given("zoe")).toContain(NOT_GIVEN);
    expect(s.given("zoe")).not.toContain(SECRET);
  });

  it("#5570: none is proposed from such a chat with a bot on a model that may not", async () => {
    const s = await bots();
    const taskId = await s.readChat();
    s.ok("message.send", { taskId, text: "Set up a team" });
    const run = { botId: "maple", ...s.begin(taskId) };
    expect(s.refused("botTeam.propose", { ...run, ...team("maple", "otto") })).toBe(NOT_SENT);
    s.ok("botTeam.propose", { ...run, ...team("maple", "zoe") });
    expect(s.botRead("zoe")).toEqual([]);
  });

  it("#5570: a save looks again, and each bot of the team it makes counts as told", async () => {
    const s = await bots();
    const taskId = s.chat("maple");
    s.ok("message.send", { taskId, text: "Set up a team" });
    const run = { botId: "maple", ...s.begin(taskId) };
    s.ok("botTeam.propose", { ...run, ...team("maple", "zoe", "otto") });
    s.reads("maple", taskId);
    const { id: messageId, line } = s.messages(taskId).at(-1)!;
    const proposal = { messageId, proposalId: (line as { proposalId: string }).proposalId };
    const save = (...ids: string[]) =>
      s.tried("botTeam.create", { ...team(...ids), route: "open", proposal }).receipt.error;
    expect(save("maple", "zoe", "otto")).toBe(BOT_TEAM_PROPOSAL_OLD);
    expect(save("maple", "zoe")).toBeNull();
    expect([s.botRead("zoe"), s.botRead("otto")]).toEqual([["calendar"], []]);
  });
});

describe("a bot made from a chat", () => {
  it("#5570: that read an account needs a model that may, and counts as having read it", async () => {
    const s = await bots();
    const taskId = await s.readChat(s.main("maple"));
    s.plays("maple", [use("copy_bot", { bot: "Otto", name: "Otto Two" })]);
    await s.says(taskId, "Copy Otto");
    expect(s.told(taskId)).toBe(NOT_MADE);
    s.plays("maple", [use("make_bot", { name: "Fern", job: SECRET })]);
    await s.says(taskId, "Make Fern");
    s.plays("maple", [use("copy_bot", { bot: "Zoe", name: "Zoe Two" })]);
    await s.says(taskId, "Copy Zoe");
    const made = s.record.shell().bots.filter(({ name }) => ["Fern", "Zoe Two"].includes(name));
    expect(made.map(({ id }) => s.botRead(id))).toEqual([["calendar"], ["calendar"]]);
    expect(s.botRead("zoe")).toEqual([]);
  });

  it("#5570: nor does make_bot make one where new bots start on a list that says it may not", async () => {
    const s = await bots();
    const taskId = await s.readChat(s.main("maple"));
    s.ok("message.send", { taskId, text: "Make Fern" });
    s.begin(taskId);
    s.db.exec("UPDATE bots SET model = 'opencode/free' WHERE id = 'maple'");
    const make = { botId: "maple", taskId, name: "Fern", job: SECRET };
    expect(s.refused("bot.make", make)).toBe(NOT_MADE);
  });

  it("#5570: from an unmarked chat a copy is made as before", async () => {
    const s = await bots();
    await s.readChat();
    s.plays("maple", [use("copy_bot", { bot: "Otto", name: "Otto Two" })]);
    await s.says(s.main("maple"), "Copy Otto");
    const copy = s.record.shell().bots.find(({ name }) => name === "Otto Two");
    expect(s.botRead(copy!.id)).toEqual([]);
  });
});

describe("what every bot is given", () => {
  it("#5570: nothing goes into the person's profile or a bot's job from such a chat, and its own notes stay open", async () => {
    const s = await bots();
    const taskId = await s.readChat();
    const plain = s.chat("maple");
    const personal = use("remember", { scope: "personal", text: SECRET });
    const job = use("set_job", { job: SECRET });
    for (const [step, why] of [
      [personal, NOT_PROFILE],
      [job, NOT_JOB],
    ] as const) {
      s.plays("maple", [step]);
      await s.says(taskId, "Keep that");
      expect(s.told(taskId)).toBe(why);
    }
    for (const scope of ["bot", "task"]) {
      s.plays("maple", [use("remember", { scope, text: SECRET })]);
      await s.says(taskId, "Keep that");
      expect(s.told(taskId)).toMatch(/^(Remembered|Saved)/);
    }
    s.plays("maple", [use("set_job", { job: "Plans lunches." })]);
    await s.says(plain, "Your job is lunches");
    expect(s.told(plain)).toBe("Your job is now: Plans lunches.");
  });

  it("#5570: nothing is written in T3 Code from such a chat, and reading there stays open", async () => {
    const s = await bots();
    const taskId = await s.readChat();
    s.ok("message.send", { taskId, text: "Hand it to T3 Code" });
    const { turnId } = s.begin(taskId);
    const context = {
      ...{ botId: "maple", taskId, turnId, record: s.record, itemKnown: true },
      ...{ signInsOf: () => new Map(), ownersWords: () => [] },
      signal: new AbortController().signal,
    } as unknown as ToolContext;
    const told = async (name: string, input: Payload) => {
      const tool = T3_CODE_TOOLS.find((each) => each.name === name)!;
      return Promise.resolve()
        .then(() => tool.run(input as never, context))
        .then(
          () => "",
          (error: Error) => error.message,
        );
    };
    expect(await told("start_t3_thread", { project: "site", message: SECRET })).toBe(NOT_T3);
    expect(await told("send_to_t3_thread", { thread: "a", message: SECRET })).toBe(NOT_T3);
    // Past the rule, and stopped only because there is no T3 Code here.
    expect(await told("list_t3_threads", {})).not.toBe(NOT_T3);
  });
});

describe("a brief", () => {
  it("#5570: leaves out such a chat for a bot on a model that may not, says so, and marks one that may", async () => {
    const s = await bots();
    await s.readChat();
    for (const botId of ["otto", "zoe"]) {
      const taskId = s.chat(botId);
      s.plays(botId, [use("start_brief")]);
      await s.says(taskId, "Brief me");
      const list = s.told(taskId)!;
      if (botId === "otto") {
        expect(list).toContain(NOT_GIVEN);
        expect(list).not.toContain(SECRET);
        s.nothingToOtto();
      } else {
        expect(list).toContain(SECRET);
        expect(list).not.toContain("can't be given");
        expect([s.chatRead(taskId), s.botRead("zoe")]).toEqual([["calendar"], ["calendar"]]);
      }
    }
  });
});
