// What was read of a Google account goes to no bot on a model that may not use one: out of a chat an
// account was read in, a bot on one that may is given it and is held to that too, and any other is
// given nothing. The bots run on scripted agents, through the engine's own runner and tools; what
// must not reach a bot is looked for in everything its program was given.
import { createHash, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent, type AgentAdapter, type ScriptStep } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  botEffectHandlers,
  createBotResolver,
  createToolEndpoint,
  createTurnRunner,
  Live,
  TOOLS_RULES,
} from "../src/index.ts";
import { ONE_SUGGESTED } from "../src/bots/make.ts";
import { MOVE_CHANGED, MOVE_NOT_TAKEN } from "../src/move.ts";
import { viewEvent } from "../src/older-view.ts";
import { T3_CODE_TOOLS, T3_WORDS } from "../src/tools/t3code.ts";
import type { ToolContext } from "../src/tools/tool.ts";
import type { Payload } from "../src/types.ts";
import { REPORT_ID_PREFIX } from "../src/worker.ts";
import { connected, FREE, LIST, PAID } from "./google-models-setup.ts";
import { addPerson, recordPath, testRecord } from "./helpers.ts";
import { moveTo, otherComputer, removeUnfinished } from "./moved.ts";
import { manualClock, serve } from "./socket.ts";

const T3_STAND_IN = join(import.meta.dirname, "t3-stand-in.mjs");

/** What was read, which no bot on a model that may not is ever given. */
const SECRET = "Harbour lunch at noon";

const NOT_SENT =
  "This chat may have seen a Google account, and Otto runs on a model that can't use one. Nothing was sent.";
const NO_ANSWER =
  "Maple can't pass on its answer: it may have seen a Google account, and you run on a model that can't use one.";
const NO_ANSWER_LATER =
  "Maple can't pass on its answer to Otto: it may have seen a Google account, and Otto runs on a model that can't use one.";
const NOT_GIVEN =
  "Maple wrote something you can't be given: it may have seen a Google account, and you run on a model that can't use one.";
const NOT_MADE =
  "This chat may have seen a Google account, so a bot made from it needs a model that can use one.";
const NOT_PROFILE =
  "This chat may have seen a Google account, so nothing from it goes into what every bot is told about the person.";
const NOT_JOB =
  "This chat may have seen a Google account, so nothing from it goes into what other bots are told about you.";
const SUGGESTED =
  "The person sees a card with this name and job. They make the bot there, or change it first. Nothing is made yet. Don't say it's ready. The iPhone app shows only the name, so say in a few words what the bot is for.";
const NOT_IN_TEAM =
  "This chat may have seen a Google account, so nothing from it goes into a bot team. Propose the team in a new chat.";
const NOT_T3 =
  "This chat may have seen a Google account, so nothing from it can be written in T3 Code, whose threads can run on any model.";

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
  /** Everything the bot's program was given with its turns. */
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
  /**
   * Nothing read of the account reached Otto, with a turn, as a session starts or from a tool, and
   * neither Otto nor a chat of Otto's has the mark.
   */
  const nothingToOtto = () => {
    expect(given("otto")).not.toContain(SECRET);
    for (const { instructions } of agentOf("otto").opened)
      expect(instructions).not.toContain(SECRET);
    expect(botRead("otto")).toEqual([]);
    for (const taskId of [...tasksOf("otto"), main("otto")]) {
      expect(JSON.stringify(record.snapshot(taskId))).not.toContain(SECRET);
      expect(chatRead(taskId)).toEqual([]);
    }
  };
  /** A routine Maple schedules in the chat, each hour in a new task. */
  const schedules = (taskId: string, text: string, name = "Lunch") => {
    const made = ok("checkin.schedule", {
      ...{ botId: "maple", taskId, name, text, target: "new-task" },
      schedule: { kind: "every", ms: 3_600_000, anchor: 0 },
    });
    const { payload } = made.events.find(({ kind }) => kind === "checkin.created")!;
    return (payload.checkIn as { id: string }).id;
  };
  /** The chat the routine's run went to. */
  const runs = (checkInId: string) => {
    const before = tasksOf("maple");
    ok("checkin.run", { checkInId });
    return tasksOf("maple").find((id) => !before.includes(id))!;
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
    ...{ meanwhile, stop, schedules, runs },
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
    const [gone, routine] = [s.schedules(two, "Plan"), s.schedules(two, "Plan again")];
    const kept = () => s.db.prepare("SELECT key FROM meta WHERE key LIKE 'google-read-in:%'").all();
    const marked = () => new Set(s.record.view((state) => state.googleReadAll()));
    expect(marked()).toEqual(new Set([one, two, gone, routine]));
    s.ok("task.archive", { taskId: one });
    s.ok("task.delete", { taskId: one });
    s.ok("checkin.remove", { checkInId: gone });
    s.ok("checkin.purge", { checkInId: gone });
    expect(marked()).toEqual(new Set([two, routine]));
    expect(s.botRead("maple")).toEqual(["calendar"]);
    s.ok("bot.remove", { botId: "maple" });
    await s.drained();
    s.ok("bot.purge", { botId: "maple" });
    await s.drained();
    expect(kept()).toEqual([]);
  });

  it("#5570: reads from before chats were marked mark the chats whose runs used an account, and their routines, once", async () => {
    const s = await bots();
    const [used, other] = [s.chat("maple"), s.chat("maple")];
    const routines = [s.schedules(used, "Plan"), s.schedules(other, "Plan")];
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
    expect(routines.map((id) => s.chatRead(id))).toEqual([["calendar"], []]);
    s.db.prepare("UPDATE turns SET used_account = 1 WHERE task_id = ?").run(other);
    s.record.markLoggedReads();
    expect(s.chatRead(other)).toEqual([]);
  });

  it("#5570: a bot moved from another computer brings the marks of its chats and its routines", async () => {
    const from = await otherComputer();
    const titles = ["Read", "Plain"];
    for (const title of titles) {
      const taskId = from.chat(title);
      from.say(taskId);
      if (title === "Read") from.record.countCalendarRead("one", from.botId, taskId);
      from.commit("checkin.schedule", {
        ...{ botId: from.botId, taskId, name: title, text: "Plan", target: "new-task" },
        schedule: { kind: "every", ms: 86_400_000, anchor: 0 },
      });
    }
    const path = recordPath();
    const record = testRecord(path, { newId: randomUUID });
    const { chatOf } = await moveTo({ record, botsRoot: tempDir("home-") }, from);
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    const marks = titles.map((title) =>
      [chatOf(title), db.prepare("SELECT id FROM check_ins WHERE name = ?").get(title)!.id].map(
        (id) => record.view((state) => state.googleReadIn(String(id))),
      ),
    );
    expect(marks).toEqual([
      [["calendar"], ["calendar"]],
      [[], []],
    ]);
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
    await removeUnfinished(record);
    const { chatOf } = await moveTo({ record, botsRoot, working: true }, from, "Mac");
    expect(record.view((state) => state.googleReadIn(chatOf("Read")))).toEqual(["calendar"]);
  });

  it("#5570: a chat that comes with a mark the home doesn't know makes no bot there, nor does such a routine arrive", async () => {
    const from = await otherComputer();
    from.commit("checkin.schedule", {
      ...{ botId: from.botId, taskId: from.chat("Plain"), name: "Plan", text: "Plan" },
      ...{ schedule: { kind: "every", ms: 86_400_000, anchor: 0 }, target: "new-task" },
    });
    const record = testRecord(undefined, { newId: randomUUID });
    const home = { record, botsRoot: tempDir("home-") };
    const names = () => record.shell().bots.map(({ name }) => name);
    const chat = moveTo(home, from, "Mac", ({ tasks }) => {
      if (Array.isArray(tasks)) (tasks[0] as Payload).googleRead = ["photos"];
    });
    await expect(chat).rejects.toThrow(MOVE_NOT_TAKEN);
    // Only the one every home of these checks has.
    expect(names()).toEqual(["Bot"]);
    const parts: unknown[] = [];
    const routine = moveTo({ ...home, working: true }, from, "Mac", ({ part, routine: sent }) => {
      parts.push(part);
      if (part === "routine") (sent as Payload).googleRead = ["photos"];
    });
    await expect(routine).rejects.toThrow(MOVE_NOT_TAKEN);
    expect(parts.at(-1)).toBe("routine");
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
    expect(s.refused("bot.update", { botId: "zoe", model: FREE })).toContain("Zoe may have seen");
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
    expect(s.refused("bot.update", { botId: "zoe", model: FREE })).toContain("Zoe may have seen");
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
    // The person sees it in the chat too, once, also when its run is tried again.
    const back = () => s.messages(s.taskId).filter(({ fromBot }) => fromBot === "maple");
    const line = { text: NO_ANSWER_LATER, unfinished: { kind: "run-unfinished" } };
    expect(back()).toMatchObject([line]);
    s.ok("handoff.late", { taskId: s.tasksOf("maple")[0]! });
    expect(back()).toMatchObject([line]);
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

  it("#5570: with a team, that message says nothing of an account to whoever else reads it", async () => {
    const s = await bots();
    const taskId = s.chat("otto");
    s.ok("message.send", { taskId, text: "Ask Maple" });
    const run = s.begin(taskId);
    const startedBy = { botId: "otto", ...run, tool: "message_bot" };
    const there = s.ok("task.start", { botId: "maple", text: "When?", startedBy }).receipt.made[0]!;
    s.plays("maple", [say(SECRET)]);
    s.reads("maple", there);
    await s.drained();
    addPerson(s.db);
    s.ok("handoff.late", { taskId: there });
    const back = s.messages(taskId).find(({ fromBot }) => fromBot === "maple");
    expect(back?.text).toBe("Maple can't pass on its answer to Otto.");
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

  it("#5570: a routine it made there has it too, and each chat that runs in, also once that chat is deleted", async () => {
    const s = await bots();
    const taskId = await s.readChat();
    const checkInId = s.schedules(taskId, SECRET);
    expect(s.chatRead(checkInId)).toEqual(["calendar"]);
    expect(s.chatRead(s.runs(checkInId))).toEqual(["calendar"]);
    await s.drained();
    s.ok("task.archive", { taskId });
    s.ok("task.delete", { taskId });
    const ran = s.runs(checkInId);
    expect(s.chatRead(ran)).toEqual(["calendar"]);
    await s.drained();
    s.plays("maple", [use("message_bot", { bot: "Otto", message: SECRET })]);
    await s.says(ran, "Tell Otto");
    expect(s.told(ran)).toBe(NOT_SENT);
    s.nothingToOtto();
  });

  it("#5570: so has one it gives new words there, in the one chat it keeps too, and not for a new time", async () => {
    const s = await bots();
    const [plain, read] = [s.chat("maple"), await s.readChat()];
    const checkInId = s.schedules(plain, "Plan lunch");
    s.ok("checkin.update", { checkInId, target: "one-task" });
    const kept = s.runs(checkInId);
    await s.drained();
    const change = { botId: "maple", taskId: read, checkInId };
    const schedule = { kind: "every", ms: 172_800_000, anchor: 0 };
    s.ok("checkin.bot.change", { ...change, change: "schedule", schedule });
    expect([s.chatRead(checkInId), s.chatRead(kept)]).toEqual([[], []]);
    s.ok("checkin.bot.change", { ...change, change: "message", text: SECRET });
    expect([s.chatRead(checkInId), s.chatRead(kept)]).toEqual([["calendar"], []]);
    expect(s.runs(checkInId)).toBeUndefined();
    expect(s.chatRead(kept)).toEqual(["calendar"]);
    // The chat it was made in has none, though what it runs with now came from the other.
    expect(s.chatRead(plain)).toEqual([]);
  });
});

describe("a file a routine keeps", () => {
  const HOURLY = { kind: "every", ms: 3_600_000, anchor: 0 };
  const HELD =
    "Maple may have seen your calendar, so it can't run on Free One. Choose another model.";
  /** `bots`, with files in chats and the routines a person gives them to. */
  const kept = async (at?: Parameters<typeof bots>[0]) => {
    const s = await bots(at);
    /** A file put in the chat: sent there, or only for a routine's save. */
    const file = (taskId: string, name = "lunch.txt", forRoutine = false) => {
      const hash = createHash("sha256").update(randomUUID()).digest("hex");
      const put = { taskId, name, type: "text/plain", size: 5, hash, forRoutine };
      const fileId = s.ok("file.put", put).receipt.made[0]!;
      if (!forRoutine) s.ok("message.send", { taskId, text: "Here.", files: [fileId] });
      return fileId;
    };
    const routine = (files: string[], more: Payload = {}) => ({
      ...{ botId: "maple", name: "Lunch", text: "Plan", schedule: HOURLY, target: "new-task" },
      ...{ files, ...more },
    });
    const creates = (files: string[], more: Payload = {}) =>
      s.ok("checkin.create", routine(files, more)).receipt.made[0]!;
    const filesOf = (id: string) => s.record.view((state) => state.keptFiles(id));
    return { ...s, file, routine, creates, filesOf };
  };

  it("#6571: one from a chat that read an account keeps that mark in every run, after a restart and once the chat is deleted", async () => {
    const s = await kept();
    const taskId = await s.readChat();
    const checkInId = s.creates([s.file(taskId)]);
    await s.drained();
    s.ok("task.archive", { taskId });
    s.ok("task.delete", { taskId });
    s.stop();
    const again = await kept({ path: s.path, root: s.root, home: s.home });
    expect(again.refused("bot.update", { botId: "maple", model: FREE })).toBe(
      "Maple may have seen your calendar, and this model's maker may use chats to improve its AI. To use this model, make a new bot.",
    );
    const ran = again.runs(checkInId);
    expect(again.messages(ran)[0]!.files.map(({ name }) => name)).toEqual(["lunch.txt"]);
    await again.drained();
    again.plays("maple", [use("message_bot", { bot: "Otto", message: SECRET })]);
    await again.says(ran, "Tell Otto");
    expect(again.told(ran)).toBe(NOT_SENT);
    again.nothingToOtto();
    expect([again.chatRead(checkInId), again.chatRead(ran)]).toEqual([["calendar"], ["calendar"]]);
  });

  it("#6571: the mark goes with a copy into a duplicate, an edited routine and one put back", async () => {
    const s = await kept();
    const [plain, read] = [s.chat("maple"), await s.readChat()];
    const first = s.creates([s.file(read)]);
    const [copy] = s.filesOf(first);
    s.ok("checkin.remove", { checkInId: first });
    const duplicate = s.creates([copy!.id]);
    const edited = s.creates([s.file(plain, "menu.txt")], { name: "Menu" });
    expect(s.chatRead(edited)).toEqual([]);
    s.ok("checkin.update", { checkInId: edited, files: [s.filesOf(duplicate)[0]!.id] });
    s.ok("checkin.restore", { checkInId: first });
    for (const id of [first, duplicate, edited]) expect(s.chatRead(id), id).toEqual(["calendar"]);
    // What its earlier runs had stays in its one chat, so the file taken out takes no mark along.
    s.ok("checkin.update", { checkInId: edited, files: [] });
    expect(s.chatRead(edited)).toEqual(["calendar"]);
  });

  it("#6571: a file with no known source counts as read only where its chat does", async () => {
    const s = await kept();
    const [plain, read] = [s.chat("maple"), await s.readChat()];
    const marks = [plain, read].map((taskId) => {
      const added = s.file(taskId, "added.txt", true);
      return s.chatRead(s.creates([added]));
    });
    expect(marks).toEqual([[], ["calendar"]]);
    expect(s.chatRead(s.runs(s.creates([s.file(plain)])))).toEqual([]);
  });

  it("#6571: choosing one for a bot that can't run with it is refused in the words its run would fail with", async () => {
    const s = await kept();
    const [plain, read] = [s.chat("maple"), await s.readChat()];
    const [fine, marked] = [s.file(plain, "menu.txt"), s.file(read)];
    const [first, other] = [s.creates([marked]), s.creates([fine], { name: "Menu" })];
    const looks = (taskId: string, text: string, files: string[] = []) =>
      s.record.readers()["checkin.files"]!({ taskId, text, files }) as {
        value: { held?: { why: string; files: string[] } };
      };
    expect(looks(read, "Open lunch.txt").value).not.toHaveProperty("held");
    // As it is found, not as it was chosen: a model that stopped costing something, say.
    s.db.prepare("UPDATE bots SET model = ? WHERE id = 'maple'").run(FREE);
    const [copy] = s.filesOf(first);
    expect(looks(read, "Open lunch.txt").value.held).toEqual({ why: HELD, files: [marked] });
    expect(looks(plain, "Open menu.txt", [copy!.id]).value.held).toEqual({
      ...{ why: HELD, files: [copy!.id] },
    });
    expect(looks(plain, "Open menu.txt").value).not.toHaveProperty("held");
    expect(s.refused("checkin.create", s.routine([marked]))).toBe(HELD);
    expect(s.refused("checkin.create", s.routine([copy!.id]))).toBe(HELD);
    expect(s.refused("checkin.update", { checkInId: other, files: [marked] })).toBe(HELD);
    expect(s.chatRead(other)).toEqual([]);
    // One it has already stands in no other change's way.
    s.ok("checkin.update", { checkInId: first, name: "Lunch plan" });
    // With a team, others can read why: it says nothing of an account.
    addPerson(s.db);
    expect(s.refused("checkin.create", s.routine([marked]))).toBe(
      "Maple can't run on Free One. Choose another model.",
    );
    // Nor is a file of a chat that is someone else's answered for, named by its id.
    const answers = () => looks(plain, "Plan", [marked, copy!.id]).value.held?.files;
    expect(answers()).toEqual([marked, copy!.id]);
    s.db.prepare("UPDATE tasks SET person_id = 'sam' WHERE id = ?").run(read);
    s.db.prepare("UPDATE check_ins SET person_id = 'sam' WHERE id = ?").run(first);
    expect(answers()).toBeUndefined();
    s.db.prepare("UPDATE bots SET model = ? WHERE id = 'maple'").run(PAID);
    s.ok("checkin.create", s.routine([marked]));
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
    // Words of the person's own, with Maple's quoted.
    const { id: messageId } = s.messages(taskId).find(({ text }) => text === SECRET)!;
    await s.says(taskId, "I like that", {
      quotes: [{ messageId, at: 0, text: SECRET, comment: "This" }],
    });
    const events: unknown[] = [];
    s.record.subscribe((event) => events.push(viewEvent(event, {} as never)));
    s.ok("task.handTo", { taskId, botId: "otto", text: "What do you think, Otto?" });
    await s.drained();
    expect(s.given("otto")).toContain("What do you think, Otto?");
    expect(s.given("otto")).toContain("What's on?");
    expect(s.given("otto")).toContain("I like that");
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

  it("#5570: an answer in its open chat stays held once the chat it was written in is deleted", async () => {
    const s = await bots();
    const teamId = s.ok("botTeam.create", {
      ...{ name: "Homes", leadBotId: "zoe", route: "open" },
      members: ["maple", "zoe", "otto"].map((botId) => ({ botId, role: "" })),
    }).receipt.made[0]!;
    const taskId = s.ok("botTeam.chat", { teamId }).receipt.made[0]!;
    s.plays("zoe", [use("message_bot", { bot: "Maple", message: "When?", wait: false })]);
    s.plays("maple", [HERE, say(SECRET)]);
    s.meanwhile.push(() => s.reads("maple", s.tasksOf("maple")[0]!));
    await s.says(taskId, "Ask Maple");
    expect(s.chatRead(taskId)).toEqual(["calendar"]);
    const [there] = s.tasksOf("maple");
    s.ok("task.archive", { taskId: there });
    s.ok("task.delete", { taskId: there });
    s.ok("task.handTo", { taskId, botId: "otto", text: "What do you think, Otto?" });
    await s.drained();
    expect(s.given("otto")).toContain("What do you think, Otto?");
    expect(s.given("otto")).toContain(NOT_GIVEN);
    s.nothingToOtto();
  });

  it("#5570: none is proposed from such a chat, as every bot can read what a team says", async () => {
    const s = await bots();
    const taskId = await s.readChat();
    s.ok("message.send", { taskId, text: "Set up a team" });
    const run = { botId: "maple", ...s.begin(taskId) };
    expect(s.refused("botTeam.propose", { ...run, ...team("maple", "zoe") })).toBe(NOT_IN_TEAM);
  });

  it("#5570: one proposed before the chat read an account is saved, and none of its bots counts as told", async () => {
    const s = await bots();
    const taskId = s.chat("maple");
    s.ok("message.send", { taskId, text: "Set up a team" });
    const run = { botId: "maple", ...s.begin(taskId) };
    s.ok("botTeam.propose", { ...run, ...team("maple", "zoe", "otto") });
    s.reads("maple", taskId);
    const { id: messageId, line } = s.messages(taskId).at(-1)!;
    const proposal = { messageId, proposalId: (line as { proposalId: string }).proposalId };
    s.ok("botTeam.create", { ...team("maple", "zoe", "otto"), route: "open", proposal });
    expect([s.botRead("zoe"), s.botRead("otto")]).toEqual([[], []]);
  });
});

describe("a bot made from a chat", () => {
  it("#5686: that read an account is only suggested to the person, and no other bot is told of it", async () => {
    const s = await bots();
    const taskId = await s.readChat(s.main("maple"));
    s.plays("maple", [use("make_bot", { name: "Fern", job: SECRET })]);
    await s.says(taskId, "Make Fern");
    expect(s.told(taskId)).toBe(SUGGESTED);
    const line = s.messages(taskId).find((each) => each.line?.kind === "bot-proposed")?.line;
    expect(line).toMatchObject({ name: "Fern", job: SECRET, receipt: null });
    expect(s.record.shell().bots.map(({ name }) => name)).not.toContain("Fern");
    const chat = s.chat("otto");
    s.plays("otto", [use("list_bot_teams")]);
    await s.says(chat, "Who is there?");
    expect(s.told(chat)).toContain("Maple");
    expect(s.told(chat)).not.toContain("Fern");
    s.nothingToOtto();
  });

  it("#5686: asked to suggest a second bot in one run, it is told the first one's card is there, not that it failed", async () => {
    const s = await bots();
    const taskId = await s.readChat(s.main("maple"));
    const make = (id: string, name: string): ScriptStep => ({
      ...{ type: "tool", id, tool: "make_bot", input: { name, job: SECRET }, tell: true },
    });
    s.plays("maple", [make("one", "Fern"), make("two", "Willow")]);
    await s.says(taskId, "Make two");
    expect(s.told(taskId)).toBe(ONE_SUGGESTED);
    const calls = s.record.snapshot(taskId).items.map(({ id, status }) => [id, status]);
    expect(calls).toEqual([
      ["one", "completed"],
      ["two", "completed"],
    ]);
    const cards = s.messages(taskId).filter((each) => each.line?.kind === "bot-proposed");
    expect(cards.map(({ line }) => line)).toMatchObject([{ name: "Fern" }]);
  });

  it("#5686: that read an account puts up no card to allow it, whatever its bot asks about, as it makes nothing", async () => {
    const s = await bots();
    const taskId = await s.readChat(s.main("maple"));
    s.ok("bot.update", {
      ...{ botId: "maple", permissions: "ask", askFirst: ["mcp__clawtrate__make_bot"] },
    });
    await s.drained();
    s.plays("maple", [use("make_bot", { name: "Fern", job: SECRET })]);
    await s.says(taskId, "Make Fern");
    expect(s.told(taskId)).toBe(SUGGESTED);
    expect(s.record.snapshot(taskId).requests).toEqual([]);
  });

  it("#5570: as a copy there needs a model that may, and counts as having read it", async () => {
    const s = await bots();
    const taskId = await s.readChat(s.main("maple"));
    s.plays("maple", [use("copy_bot", { bot: "Otto", name: "Otto Two" })]);
    await s.says(taskId, "Copy Otto");
    expect(s.told(taskId)).toBe(NOT_MADE);
    s.plays("maple", [use("copy_bot", { bot: "Zoe", name: "Zoe Two" })]);
    await s.says(taskId, "Copy Zoe");
    const made = s.record.shell().bots.filter(({ name }) => /Two$/.test(name));
    expect(made.map(({ id }) => s.botRead(id))).toEqual([["calendar"]]);
    expect(s.botRead("zoe")).toEqual([]);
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
    // What is there already can still be taken out from there.
    s.plays("maple", [use("remember", { scope: "personal", text: "Likes soup" })]);
    await s.says(plain, "Keep that");
    const other = use("replace_memory", { scope: "personal", item: "Likes soup", text: SECRET });
    const gone = use("forget", { scope: "personal", item: "Likes soup" });
    for (const [step, said] of [
      [other, NOT_PROFILE],
      [gone, "Forgot from the person's profile: Likes soup"],
    ] as const) {
      s.plays("maple", [step]);
      await s.says(taskId, "Change that");
      expect(s.told(taskId)).toBe(said);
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

  it("#9096: in such a chat the bot turns T3 Code on and says what it can't do there, and a send says to stop", async () => {
    const s = await bots();
    const taskId = await s.readChat();
    s.ok("settings.set", { t3Code: true });
    s.ok("message.send", { taskId, text: "enable t3code use" });
    const { turnId } = s.begin(taskId);
    const person = tempDir("t3-person-");
    writeFileSync(
      join(person, "t3-stand-in.json"),
      JSON.stringify({ environment: "env-here", projects: [], threads: [] }),
    );
    const kept = new Map();
    const context = {
      ...{ botId: "maple", taskId, turnId, record: s.record, itemKnown: true },
      ...{ signInsOf: () => kept, ownersWords: () => [], computerName: () => "Studio" },
      signal: new AbortController().signal,
      t3Code: {
        find: async () => ({ kind: "app", executable: process.execPath, entry: T3_STAND_IN }),
        env: { HOME: person, PATH: process.env.PATH },
      },
    } as unknown as ToolContext;
    const tool = (name: string) => T3_CODE_TOOLS.find((each) => each.name === name)!;
    expect(await tool("set_t3_code").run({ on: true } as never, context)).toMatchObject({
      text: `${T3_WORDS.alreadyOn("Studio")} ${T3_WORDS.onlyReads.google}`,
    });
    const send = { thread: "a", message: SECRET } as never;
    await expect(
      (async () => tool("send_to_t3_thread").run(send, context))(),
    ).rejects.toMatchObject({ message: NOT_T3, advice: T3_WORDS.sendNothing });
  });
});

describe("a brief", () => {
  it("#5570: leaves out a routine with words from such a chat the same way, and says so", async () => {
    const s = await bots();
    const read = await s.readChat();
    s.schedules(read, "Plan", SECRET);
    s.schedules(s.chat("maple"), "Plan", "Weekly shop");
    // The chat itself is in no brief then.
    s.ok("task.archive", { taskId: read });
    for (const botId of ["otto", "zoe"]) {
      const taskId = s.chat(botId);
      s.plays(botId, [use("start_brief")]);
      await s.says(taskId, "Brief me");
      expect(s.told(taskId)).toContain("Weekly shop");
      expect(s.told(taskId)!.includes(SECRET)).toBe(botId === "zoe");
      expect(s.told(taskId)!.includes(NOT_GIVEN)).toBe(botId === "otto");
      expect(s.chatRead(taskId)).toEqual(botId === "zoe" ? ["calendar"] : []);
    }
    s.nothingToOtto();
  });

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
