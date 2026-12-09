import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  botCallers,
  botEffectHandlers,
  botReaders,
  createBotResolver,
  createToolEndpoint,
  createTurnRunner,
  Live,
  MAX_MADE_CHAIN,
  MAX_UNUSED_MADE,
  SCHEMA_VERSION,
  TOOLS_RULES,
  type EngineRecord,
  type StoredEvent,
  type ToolEndpoint,
} from "../src/index.ts";
import { BEFORE_BOT_MAKES, recordPath, testRecord } from "./helpers.ts";
import { manualClock, owner, serve, type Frame } from "./socket.ts";

/** A turn that waits until the test lets it go, then says "Done". */
const HOLD: ScriptStep[] = [
  { type: "pause", ms: 1 },
  { type: "say", pieces: ["Done"] },
];

const NOT_MAIN = "You can make a bot only from your main conversation.";
const NOT_ASKED = "You can make a bot only when the person's own message asks you to.";
const ONE_A_TURN = "You have already made a bot in this turn; one turn makes at most one.";
const NOTHING_TO_UNDO = "That bot has been removed already, so there is nothing to undo.";
const USED =
  "Someone has used that bot since it was made, so it cannot be undone. Remove it instead.";

const refused = (text: string) => ({ text, error: true });

const until = (record: EngineRecord, match: (event: StoredEvent) => boolean) =>
  new Promise<StoredEvent>((resolve) => {
    const stop = record.subscribe((event) => {
      if (!match(event)) return;
      stop();
      resolve(event);
    });
  });

/**
 * A record and bots folder with the bots `bots` names (Ada, made by a person, unless given), a
 * turn runner whose scripted agent holds each turn until `finish`, the tool endpoint on the
 * engine's server, and a worker.
 */
async function engine(bots: Frame[] = [{ name: "Ada" }]) {
  const record = testRecord(recordPath(), { newId: randomUUID });
  const root = tempDir("bots-");
  const clock = manualClock();
  clock.advance(10_000);
  const held: (() => void)[] = [];
  const agent = new ScriptedAgent({
    turns: Array.from({ length: 10 }, () => HOLD),
    clock: { sleep: () => new Promise<void>((resolve) => held.push(resolve)) },
  });
  const endpoint = createToolEndpoint({ record, botsRoot: root, home: tempDir("home-"), clock });
  onTestFinished(() => endpoint.close());
  // The token of each task's latest session.
  const tokens = new Map<string, string>();
  const tools: ToolEndpoint = {
    ...endpoint,
    handle: (request, response) => endpoint.handle(request, response),
    grant(botId, taskId) {
      const granted = endpoint.grant(botId, taskId);
      if (granted !== undefined) tokens.set(taskId, granted.toolServer.bearerToken);
      return granted;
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
    handlers: { ...botEffectHandlers(root), ...runner.handlers },
    now: clock.now,
  });
  const server = await serve(record, { tools, clock, readers: endpoint.readers() });
  endpoint.listening(`http://127.0.0.1:${server.port}/mcp`);
  let n = 0;
  const commit = (kind: string, payload: Frame) =>
    record.commit({ id: `test-${++n}`, kind, payload, at: 5000 });
  for (const bot of bots) commit("bot.create", { job: "Helps.", agent: "codex", ...bot });
  await worker.drain();

  const bot = (id: string) => record.shell().bots.find((each) => each.id === id);
  const mainOf = (botId: string): string =>
    String(record.shell().tasks.find((task) => task.botId === botId && task.isMain)?.id);

  /** Waits until a turn of the task runs, after `start`. */
  const running = async (taskId: string, start: () => void) => {
    const began = until(record, (event) => event.kind === "turn.began" && event.taskId === taskId);
    start();
    await began;
  };
  /** A client's message in the task, and its turn running. */
  const say = (taskId: string, text = "Make me a bot that finds flights.") =>
    running(taskId, () => commit("message.send", { taskId, text }));

  /** The task a tool's "Started task <id>" names, once its first turn runs. */
  const runningTask = async (started: string) => {
    const taskId = String(/^Started task (\S+?)\.? /.exec(`${started} `)?.[1]);
    await vi.waitFor(() => expect(record.snapshot(taskId).turns[0]?.status).toBe("running"));
    return taskId;
  };

  /** Calls a tool as the agent of the task's running turn. */
  const call = async (taskId: string, name: string, args: Frame) => {
    const mcp = new Client({ name: "test", version: "1" });
    const url = new URL(`http://127.0.0.1:${server.port}/mcp`);
    const headers = { Authorization: `Bearer ${String(tokens.get(taskId))}` };
    await mcp.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
    try {
      const result = await mcp.callTool({ name, arguments: args });
      const text = (result.content as { text: string }[])[0]?.text ?? "";
      return { text, error: result.isError === true };
    } finally {
      await mcp.close();
    }
  };

  /** Lets every turn end, those that reach their hold later too, and waits for their work. */
  const finish = async () => {
    let drained = false;
    const done = worker.drain().then(() => (drained = true));
    while (!drained) {
      for (const resolve of held.splice(0)) resolve();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await done;
  };

  /** The person's message in the bot's main task asking for a bot, made there; its make's id. */
  const make = async (makerId: string, name: string) => {
    const main = mainOf(makerId);
    await say(main);
    const made = await call(main, "make_bot", { name, job: "Finds flights." });
    expect(made.error).toBe(false);
    await finish();
    const line = record.snapshot(main).messages.findLast((each) => each.line?.kind === "bot-made");
    return { id: String(/id (.+)\.$/.exec(made.text)?.[1]), makeId: lineOf(line).makeId };
  };

  const undo = (makeId: string) => commit("bot.make.undo", { makeId }).receipt;

  return {
    record,
    root,
    server,
    commit,
    bot,
    mainOf,
    running,
    runningTask,
    say,
    call,
    finish,
    make,
    undo,
  };
}

const lineOf = (message: { line: unknown } | undefined) =>
  message?.line as { kind: "bot-made"; botId: string; makeId: string; undone: boolean };

const botIds = (record: EngineRecord) => record.shell().bots.map((each) => each.id);

describe("make_bot", () => {
  it.each(["full", "ask"] as const)(
    "makes a bot from the person's message in its main task, with every setting its maker has (%s permissions)",
    async (permissions) => {
      const e = await engine([]);
      const added = e.commit("subscription.add", {
        agent: "codex",
        name: "Work",
        home: tempDir("work-"),
      });
      const subscription = (added.events[0]?.payload.subscription as { id: string }).id;
      const settings = { agent: "codex", subscription, model: "gpt-x", effort: "high", fast: true };
      e.commit("bot.create", { name: "Ada", job: "Helps.", ...settings, permissions });
      e.commit("bot.create", { name: "Plain", job: "Helps.", agent: "codex" });
      await e.finish();
      const peer = await owner(e.server.port);
      peer.send({ t: "follow", stream: "shell" });
      const main = e.mainOf("ada");
      await e.say(main);

      expect(await e.call(main, "make_bot", { name: "Scout", job: "Finds flights." })).toEqual({
        text: "Made Scout, id scout.",
        error: false,
      });
      // Its picture is a new bot's default, as a person's new bot gets.
      expect(e.bot("scout")).toMatchObject({
        ...settings,
        permissions,
        name: "Scout",
        status: "ready",
        picture: e.bot("plain")?.picture,
      });
      expect(e.bot("ada")).toMatchObject({ ...settings, permissions });
      expect(readFileSync(join(e.root, "scout", "SOUL.md"), "utf8")).toBe("Finds flights.\n");
      expect(e.mainOf("scout")).not.toBe("undefined");
      expect(e.record.snapshot(main).messages.at(-1)).toMatchObject({
        role: "system",
        text: "Ada made Scout.",
        line: { kind: "bot-made", botId: "scout", name: "Scout", undone: false },
      });
      expect(lineOf(e.record.snapshot(main).messages.at(-1)).makeId).toEqual(expect.any(String));
      // The shell shows it as any other bot.
      await expect.poll(() => peer.texts.join("")).toContain('"id":"scout"');
      await e.finish();
    },
  );

  it("is refused from a check-in's turn, another bot's message, a task it started and any task but its main one", async () => {
    const e = await engine([{ name: "Ada" }, { name: "Bo" }]);
    const ask = { name: "Scout", job: "Finds flights." };
    const main = e.mainOf("ada");

    // A task of its own that is not its main one, and a task it started from there.
    const other = String(e.commit("task.create", { botId: "ada" }).events[0]?.taskId);
    await e.say(other);
    expect(await e.call(other, "make_bot", ask)).toEqual(refused(NOT_MAIN));
    const started = await e.call(other, "start_task", { message: "Make me a bot." });
    const own = await e.runningTask(started.text);
    expect(await e.call(own, "make_bot", ask)).toEqual(refused(NOT_MAIN));
    await e.finish();

    // Another bot's message.
    await e.say(e.mainOf("bo"));
    const sent = await e.call(e.mainOf("bo"), "message_bot", {
      bot: "Ada",
      message: "Make a bot.",
    });
    const fromBo = await e.runningTask(sent.text);
    expect(await e.call(fromBo, "make_bot", ask)).toEqual(refused(NOT_MAIN));
    await e.finish();

    // A check-in it scheduled in its main task, run.
    await e.say(main, "Check on the flights every hour.");
    const scheduled = await e.call(main, "schedule_check_in", {
      text: "Make a bot",
      every_minutes: 60,
    });
    const checkInId = String(/check-in (\S+)\./.exec(scheduled.text)?.[1]);
    await e.finish();
    await e.running(main, () => e.commit("checkin.run", { checkInId }));
    expect(await e.call(main, "make_bot", ask)).toEqual(refused(NOT_ASKED));
    await e.finish();

    expect(botIds(e.record)).toEqual(["bot-1", "ada", "bo"]);
  });

  it("is refused a second time in one turn, as the same call made again is, and without a job or a name a bot can have", async () => {
    const e = await engine();
    const main = e.mainOf("ada");
    await e.say(main);
    const ask = { name: "Scout", job: "Finds flights." };
    expect(await e.call(main, "make_bot", { ...ask, job: " " })).toEqual(
      refused("A new bot needs a job: say what it is for."),
    );
    for (const name of ["", "Scout\nAda", "Scout\u2028Ada", "x".repeat(81)]) {
      expect(await e.call(main, "make_bot", { ...ask, name })).toEqual(
        refused("A bot's name is one line of text."),
      );
    }
    expect(botIds(e.record)).toEqual(["bot-1", "ada"]);
    expect((await e.call(main, "make_bot", ask)).error).toBe(false);
    // The tool server keeps no id of a call: the same call again is a second make in the turn.
    expect(await e.call(main, "make_bot", ask)).toEqual(refused(ONE_A_TURN));
    expect(await e.call(main, "make_bot", { ...ask, name: "Other" })).toEqual(refused(ONE_A_TURN));
    await e.finish();
    expect(botIds(e.record)).toEqual(["bot-1", "ada", "scout"]);
  });

  it(`stops a chain of bots made by bots at ${MAX_MADE_CHAIN} deep`, async () => {
    const e = await engine();
    const first = await e.make("ada", "One");
    const second = await e.make(first.id, "Two");
    const main = e.mainOf(second.id);
    await e.say(main);
    expect(await e.call(main, "make_bot", { name: "Three", job: "Finds flights." })).toEqual(
      refused(
        `You were made by a bot, down a chain of ${MAX_MADE_CHAIN} bots each made by the one ` +
          "before, the most there may be: you cannot make another.",
      ),
    );
    await e.finish();
    expect(botIds(e.record)).toEqual(["bot-1", "ada", "one", "two"]);
  });

  it(`holds a bot to ${MAX_UNUSED_MADE} bots it made that no person has used`, async () => {
    const e = await engine();
    const made = [];
    for (let n = 1; n <= MAX_UNUSED_MADE; n++) made.push(await e.make("ada", `Scout ${n}`));
    const main = e.mainOf("ada");
    await e.say(main);
    const ask = { name: "Scout", job: "Finds flights." };
    expect(await e.call(main, "make_bot", ask)).toEqual(
      refused(
        `You have made ${MAX_UNUSED_MADE} bots that the person has not used yet, the most a bot ` +
          "may. The person can remove one or talk to it first.",
      ),
    );
    await e.finish();
    expect(botIds(e.record)).toHaveLength(2 + MAX_UNUSED_MADE);
    // The person talks to one of them: there is room for another.
    await e.say(e.mainOf(String(made[0]?.id)), "Hello");
    await e.finish();
    await e.make("ada", "Scout");
    expect(botIds(e.record)).toHaveLength(3 + MAX_UNUSED_MADE);
  });
});

describe("bot.make.undo", () => {
  it("removes exactly that bot into the removed bots' place and marks its line, once", async () => {
    const e = await engine();
    const { id, makeId } = await e.make("ada", "Scout");
    const main = e.mainOf("ada");
    const peer = await owner(e.server.port);
    peer.send({ t: "command", id: "undo-1", kind: "bot.make.undo", payload: { makeId } });
    expect(await peer.next()).toMatchObject({ t: "result", ok: true });
    await e.finish();

    expect(e.bot(id)?.status).toBe("removed");
    expect(e.bot("ada")?.status).toBe("ready");
    expect(existsSync(join(e.root, id))).toBe(false);
    const [entry] = readdirSync(join(e.root, ".removed"));
    expect(readFileSync(join(e.root, ".removed", String(entry), "SOUL.md"), "utf8")).toBe(
      "Finds flights.\n",
    );
    const line = e.record.snapshot(main).messages.find((each) => each.line?.kind === "bot-made");
    expect(line).toMatchObject({ text: "Ada made Scout.", line: { botId: id, undone: true } });

    const before = e.record.shell();
    expect(e.undo(makeId)).toMatchObject({ status: "refused", error: NOTHING_TO_UNDO });
    expect(e.record.shell()).toEqual(before);
    expect(e.undo("no-such-make")).toMatchObject({ status: "refused", error: NOTHING_TO_UNDO });
  });

  it("is refused once anyone has written to the new bot, or it was removed another way", async () => {
    const e = await engine();

    // A person's message in one of its tasks.
    const told = await e.make("ada", "Told");
    e.commit("message.send", { taskId: e.mainOf(told.id), text: "Hello" });
    expect(e.undo(told.makeId)).toMatchObject({ status: "refused", error: USED });
    await e.finish();

    // A change to its settings by a client.
    const changed = await e.make("ada", "Changed");
    e.commit("bot.update", { botId: changed.id, effort: "low" });
    await e.finish();
    expect(e.undo(changed.makeId)).toMatchObject({ status: "refused", error: USED });

    // A change to its files by a client.
    const written = await e.make("ada", "Written");
    const read = await botReaders({ record: e.record, botsRoot: e.root })["bot.file"]?.(
      { botId: written.id, name: "SOUL.md" },
      new AbortController().signal,
    );
    const { hash } = (read as { value: { hash: string } }).value;
    const write = botCallers({ record: e.record, botsRoot: e.root })["bot.file.write"];
    const wrote = write?.({ botId: written.id, name: "SOUL.md", text: "Other.", hash });
    expect(wrote).toMatchObject({ value: { hash: expect.any(String) } });
    expect(e.undo(written.makeId)).toMatchObject({ status: "refused", error: USED });

    // A turn of it that ran: another bot's message started it.
    const ran = await e.make("ada", "Ran");
    const main = e.mainOf("ada");
    await e.say(main, "Ask Ran how it is.");
    await e.runningTask((await e.call(main, "message_bot", { bot: ran.id, message: "Hi" })).text);
    await e.finish();
    expect(e.undo(ran.makeId)).toMatchObject({ status: "refused", error: USED });

    // Removed by the person.
    const removed = await e.make("ada", "Removed");
    e.commit("bot.remove", { botId: removed.id });
    await e.finish();
    expect(e.undo(removed.makeId)).toMatchObject({ status: "refused", error: NOTHING_TO_UNDO });

    for (const each of [told, changed, written, ran]) expect(e.bot(each.id)?.status).toBe("ready");
  });
});

describe("a record from before bots made bots", () => {
  it("opens, and keeps its bots and lines", () => {
    const path = recordPath();
    testRecord(path).close();
    const db = new DatabaseSync(path);
    db.exec(`${BEFORE_BOT_MAKES} UPDATE meta SET value = '20' WHERE key = 'schema_version';`);
    db.close();

    const opened = testRecord(path);
    expect(opened.shell().bots.map((each) => each.id)).toEqual(["bot-1"]);
    opened.close();
    const after = new DatabaseSync(path);
    onTestFinished(() => after.close());
    expect(after.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()).toEqual({
      value: String(SCHEMA_VERSION),
    });
    expect(after.prepare("SELECT COUNT(*) AS n FROM bot_makes").get()).toEqual({ n: 0 });
  });
});
