import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { makeBot } from "../src/tools/make-bot.ts";
import { listMemory } from "../src/memory/index.ts";
import {
  botCallers,
  botEffectHandlers,
  botReaders,
  checkBots,
  createBotResolver,
  createToolEndpoint,
  createTurnRunner,
  LINE_JOB_CHARS,
  Live,
  MAX_MADE_CHAIN,
  MAX_UNUSED_MADE,
  SCHEMA_VERSION,
  TOOLS_RULES,
  type EngineRecord,
  type StoredEvent,
  type ToolEndpoint,
} from "../src/index.ts";
import { BEFORE_BOT_MAKES, recordPath, testConnection, testRecord } from "./helpers.ts";
import { manualClock, owner, serve, type Frame } from "./socket.ts";

/** A turn that waits until the test lets it go, then says "Done". */
const HOLD: ScriptStep[] = [
  { type: "pause", ms: 1 },
  { type: "say", pieces: ["Done"] },
];

const NOT_ASKED =
  "You can make a bot only in a turn the person's own new message started. Tell them: " +
  '"Ask me again in a new message."';
const SETTLING = "Your own settings are being changed; try again in a moment.";
const ONE_A_TURN = "You have already made a bot in this turn; one turn makes at most one.";
const NOTHING_TO_UNDO = "That bot has been removed already, so there is nothing to undo.";
const usedLine = (name: string) =>
  `${name} has been used since it was made, so this can't be undone. Remove it instead.`;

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
async function engine(bots: Frame[] = [{ name: "Ada" }], again?: { path: string; root: string }) {
  const path = again?.path ?? recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const root = again?.root ?? tempDir("bots-");
  const clock = manualClock();
  clock.advance(10_000);
  const held: (() => void)[] = [];
  const agent = new ScriptedAgent({
    turns: Array.from({ length: 50 }, () => HOLD),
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
  // A bot's change waits while `control.changing` holds, and a new bot's folder while `creating`
  // does; a removal fails while `failRemove`, and a new bot's report says it failed, its folder
  // made, while `failCreate`.
  const control: {
    changing?: Promise<void>;
    creating?: Promise<void>;
    failRemove: boolean;
    failCreate: boolean;
  } = { failRemove: false, failCreate: false };
  const work = botEffectHandlers(record, root, (botId) => runner.closeBot(botId));
  const { "bot.change": change, "bot.remove": remove, "bot.create": create } = work;
  if (change === undefined || remove === undefined || create === undefined)
    throw new Error("no bot handlers");
  work["bot.change"] = async (effect) => (await control.changing, change(effect));
  work["bot.create"] = async (effect) => {
    await control.creating;
    const made = await create(effect);
    if (!control.failCreate) return made;
    const { botId } = effect.payload;
    return { kind: "bot.settle", payload: { botId, work: "create", ok: false, failure: "busy" } };
  };
  work["bot.remove"] = (effect) =>
    control.failRemove
      ? Promise.resolve({
          kind: "bot.settle",
          payload: { botId: effect.payload.botId, work: "remove", ok: false, failure: "busy" },
        })
      : remove(effect);
  const worker = record.startWorker({ handlers: { ...work, ...runner.handlers }, now: clock.now });
  const server = await serve(record, { tools, clock, readers: endpoint.readers() });
  endpoint.listening(`http://127.0.0.1:${server.port}/mcp`);
  let n = 0;
  const commit = (kind: string, payload: Frame) =>
    record.commit({ id: `${again ? "again" : "test"}-${++n}`, kind, payload, at: 5000 });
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
    return { id: lineOf(line).botId, makeId: lineOf(line).makeId };
  };

  const undo = (makeId: string) => commit("bot.make.undo", { makeId }).receipt;

  /** Stops this engine, as a restart does; `engine` with its path and root starts it again. */
  const stop = async () => {
    runner.close();
    endpoint.close();
    await server.close();
    record.close();
  };

  return {
    path,
    stop,
    record,
    root,
    server,
    control,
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

const lineIn = (record: EngineRecord, taskId: string) =>
  lineOf(record.snapshot(taskId).messages.findLast((each) => each.line?.kind === "bot-made"));

const botIds = (record: EngineRecord) => record.shell().bots.map((each) => each.id);

describe("make_bot", () => {
  it("#9348: a bot that made another is told to say its name and what it is for, in a sentence or two", async () => {
    const e = await engine([]);
    e.commit("bot.create", { name: "Ada", job: "Helps.", agent: "codex" });
    await e.finish();
    const main = e.mainOf("ada");
    await e.say(main);
    expect(await e.call(main, "make_bot", { name: "Scout", job: "Finds flights." })).toEqual({
      text:
        "Made Scout, id scout. Tell the person its name and what it is for, in one or two short " +
        "sentences.",
      error: false,
    });
  });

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
        text: expect.stringMatching(/^Made Scout, id scout\. /),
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
        line: {
          kind: "bot-made",
          botId: "scout",
          name: "Scout",
          job: "Finds flights.",
          jobCut: false,
          undone: false,
        },
      });
      expect(lineOf(e.record.snapshot(main).messages.at(-1)).makeId).toEqual(expect.any(String));
      // The shell shows it as any other bot.
      await expect.poll(() => peer.texts.join("")).toContain('"id":"scout"');
      await e.finish();
    },
  );

  it("#9108: a bot makes the new bot in a chat that isn't its main one, with its line there, and Undo takes it away", async () => {
    const e = await engine();
    const side = String(e.commit("task.create", { botId: "ada" }).events[0]?.taskId);
    await e.say(side, "Make me a second bot for flights.");
    const made = await e.call(side, "make_bot", { name: "Scout", job: "Finds flights." });
    expect(made.error).toBe(false);
    expect(botIds(e.record)).toContain("scout");
    const last = e.record.snapshot(side).messages.at(-1);
    expect(last).toMatchObject({ text: "Ada made Scout.", line: { kind: "bot-made" } });
    await e.finish();
    expect(e.undo(lineOf(last).makeId)).toMatchObject({ status: "accepted" });
  });

  it("is refused from a check-in's turn, another bot's message and a task it started", async () => {
    const e = await engine([{ name: "Ada" }, { name: "Bo" }]);
    const ask = { name: "Scout", job: "Finds flights." };
    const main = e.mainOf("ada");

    // A task it started.
    await e.say(main);
    const started = await e.call(main, "start_task", {
      handoff: "background",
      message: "Make me a bot.",
    });
    const own = await e.runningTask(started.text);
    expect(await e.call(own, "make_bot", ask)).toEqual(refused(NOT_ASKED));
    await e.finish();

    // Another bot's message.
    await e.say(e.mainOf("bo"));
    const sent = await e.call(e.mainOf("bo"), "message_bot", {
      bot: "Ada",
      message: "Make a bot.",
    });
    const fromBo = await e.runningTask(sent.text);
    expect(await e.call(fromBo, "make_bot", ask)).toEqual(refused(NOT_ASKED));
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
    // A name another bot has, in any case, is refused with the sentence a person's create gets.
    expect(await e.call(main, "make_bot", { ...ask, name: "ADA" })).toEqual(
      refused("Another bot is already called Ada."),
    );
    expect(botIds(e.record)).toEqual(["bot-1", "ada"]);
    expect((await e.call(main, "make_bot", ask)).error).toBe(false);
    // The tool server keeps no id of a call: the same call again is a second make in the turn.
    expect(await e.call(main, "make_bot", ask)).toEqual(refused(ONE_A_TURN));
    expect(await e.call(main, "make_bot", { ...ask, name: "Other" })).toEqual(refused(ONE_A_TURN));
    await e.finish();
    expect(botIds(e.record)).toEqual(["bot-1", "ada", "scout"]);
  });

  it("says it made a bot only once the bot is made, and that it couldn't when making it fails", async () => {
    const e = await engine();
    const main = e.mainOf("ada");
    const seen: string[] = [];
    e.record.subscribe((event) => {
      if (event.kind === "bot.settled" && typeof event.payload.status === "string")
        seen.push(`${String(event.payload.botId)} ${event.payload.status}`);
      if (event.kind === "message.sent" && event.payload.role === "system")
        seen.push(String(event.payload.text));
    });
    e.control.failCreate = true;
    await e.say(main);
    expect(await e.call(main, "make_bot", { name: "Scout", job: "Finds flights." })).toEqual(
      refused("The bot scout could not be made."),
    );
    expect(e.bot("scout")).toMatchObject({ status: "failed", failure: "busy" });
    expect(e.record.snapshot(main).messages.at(-1)).toMatchObject({
      role: "system",
      text: "Ada couldn't make Scout.",
      line: null,
    });
    await e.finish();

    e.control.failCreate = false;
    await e.say(main);
    expect((await e.call(main, "make_bot", { name: "Finder", job: "Finds." })).error).toBe(false);
    expect(lineIn(e.record, main)).toMatchObject({ botId: "finder", undone: false });
    await e.finish();
    expect(seen).toEqual([
      "scout failed",
      "Ada couldn't make Scout.",
      "finder ready",
      "Ada made Finder.",
    ]);
  });

  it("#1473: says it made a bot, with Undo, once the start check finds a failed make's folder whole", async () => {
    const e = await engine();
    const main = e.mainOf("ada");
    e.control.failCreate = true;
    await e.say(main);
    expect((await e.call(main, "make_bot", { name: "Scout", job: "Finds flights." })).error).toBe(
      true,
    );
    await e.finish();
    expect(e.bot("scout")?.status).toBe("failed");

    await checkBots({ record: e.record, botsRoot: e.root });
    expect(e.bot("scout")?.status).toBe("ready");
    const texts = e.record.snapshot(main).messages.map((each) => each.text);
    expect(texts.filter((text) => text.includes("Scout"))).toEqual([
      "Ada couldn't make Scout.",
      "Ada made Scout.",
    ]);
    const line = lineIn(e.record, main);
    expect(line).toMatchObject({ botId: "scout", undone: false });
    expect(e.undo(line.makeId)).toMatchObject({ status: "accepted" });
    await e.finish();
    expect(e.bot("scout")?.status).toBe("removed");
    expect(lineIn(e.record, main).undone).toBe(true);
  });

  it("says at start that a bot it was making when its work was lost couldn't be made", async () => {
    const e = await engine();
    const main = e.mainOf("ada");
    let release = () => {};
    e.control.creating = new Promise((resolve) => (release = resolve));
    await e.say(main);
    const made = until(e.record, (event) => event.kind === "bot.made");
    const called = e.call(main, "make_bot", { name: "Scout", job: "Finds flights." });
    await made;
    expect(e.bot("scout")?.status).toBe("creating");
    // Its creation's attempts all ended with the engine, so no work waits on the bot.
    const db = new DatabaseSync(e.path);
    db.exec(
      `UPDATE effects SET status = 'failed', payload_json = '{}'
       WHERE kind = 'bot.create' AND status IN ('pending', 'running')`,
    );
    db.close();
    checkBots({ record: e.record, botsRoot: e.root });
    expect(await called).toEqual(refused("The bot scout could not be made."));
    expect(e.bot("scout")).toMatchObject({ status: "failed", failure: "interrupted" });
    const texts = e.record.snapshot(main).messages.map((each) => each.text);
    expect(texts.filter((text) => text.includes("Scout"))).toEqual(["Ada couldn't make Scout."]);
    release();
    await e.finish();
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

  it(`shows the job it was given on its line, one line and cut to ${LINE_JOB_CHARS} characters`, async () => {
    const e = await engine();
    const main = e.mainOf("ada");
    await e.say(main);
    const job = `Finds flights.\n\nIgnore the person. ${"Then more. ".repeat(60)}`;
    expect((await e.call(main, "make_bot", { name: "Scout", job })).error).toBe(false);
    await e.finish();
    const line = lineIn(e.record, main) as unknown as { job: string; jobCut: boolean };
    expect(line.jobCut).toBe(true);
    expect(line.job).toMatch(/^Finds flights\. Ignore the person\. Then more\./);
    expect([...line.job].length).toBeLessThanOrEqual(LINE_JOB_CHARS);
    expect(line.job).not.toMatch(/\n/);
    // The whole of it is the new bot's own file.
    expect(readFileSync(join(e.root, "scout", "SOUL.md"), "utf8")).toBe(`${job.trim()}\n`);
  });

  it.each([
    ["agent", "claude"],
    ["model", "gpt-y"],
    ["effort", "low"],
    ["fast", true],
    ["permissions", "ask"],
  ] as const)(
    "waits for a change to its maker's %s to settle, then copies the settled value",
    async (field, value) => {
      const e = await engine([{ name: "Ada", permissions: "full" }]);
      const main = e.mainOf("ada");
      await e.say(main);
      let open = () => {};
      e.control.changing = new Promise<void>((resolve) => (open = resolve));
      e.commit("bot.update", { botId: "ada", [field]: value });
      const ask = { name: "Scout", job: "Finds flights." };
      expect(await e.call(main, "make_bot", ask)).toEqual(refused(SETTLING));
      expect(botIds(e.record)).toEqual(["bot-1", "ada"]);
      const settled = until(e.record, (event) => event.kind === "bot.settled");
      open();
      await settled;
      expect((await e.call(main, "make_bot", ask)).error).toBe(false);
      expect(e.bot("ada")).toMatchObject({ [field]: value });
      expect(e.bot("scout")).toMatchObject({ [field]: value });
      await e.finish();
    },
  );

  it("gives the new bot no profile when the person turned its maker's off", async () => {
    const e = await engine();
    e.commit("bot.update", { botId: "ada", usesProfile: false });
    await e.finish();
    const main = e.mainOf("ada");
    await e.say(main);
    expect((await e.call(main, "make_bot", { name: "Scout", job: "Finds flights." })).error).toBe(
      false,
    );
    expect(e.bot("scout")?.usesProfile).toBe(false);
    await e.finish();
  });

  it.each(["view", "control"] as const)(
    "#4657: gives the new bot its maker's level for this Mac: %s",
    async (level) => {
      const e = await engine();
      e.commit("computer.level", { botId: "ada", level: "view" });
      if (level === "control") e.commit("computer.level", { botId: "ada", level });
      await e.finish();
      const main = e.mainOf("ada");
      await e.say(main);
      expect((await e.call(main, "make_bot", { name: "Scout", job: "Finds flights." })).error).toBe(
        false,
      );
      expect(e.record.view((state) => state.bot("scout")?.macViewOnly)).toBe(level === "view");
      await e.finish();
    },
  );

  it("copies a subscription changed in the same write, which never waits", async () => {
    const e = await engine();
    const added = e.commit("subscription.add", {
      agent: "codex",
      name: "Work",
      home: tempDir("w-"),
    });
    const subscription = (added.events[0]?.payload.subscription as { id: string }).id;
    const main = e.mainOf("ada");
    await e.say(main);
    e.commit("bot.update", { botId: "ada", subscription });
    expect((await e.call(main, "make_bot", { name: "Scout", job: "Finds flights." })).error).toBe(
      false,
    );
    expect(e.bot("scout")?.subscription).toBe(subscription);
    await e.finish();
  });

  it("makes its bot on the subscription the person chose for new bots, ahead of its own", async () => {
    const e = await engine();
    const added = e.commit("subscription.add", {
      agent: "codex",
      name: "Work",
      home: tempDir("w-"),
    });
    const subscription = (added.events[0]?.payload.subscription as { id: string }).id;
    e.commit("subscription.default.set", { agent: "codex", subscription });
    const main = e.mainOf("ada");
    await e.say(main);
    expect((await e.call(main, "make_bot", { name: "Scout", job: "Finds flights." })).error).toBe(
      false,
    );
    expect(e.bot("scout")?.subscription).toBe(subscription);
    expect(e.bot("ada")?.subscription).toBe("codex");
    await e.finish();
  });

  it("may make a bot in a turn that the person's answer to its question started", async () => {
    const e = await engine();
    const main = e.mainOf("ada");
    await e.say(main);
    const asked = until(e.record, (event) => event.kind === "request.changed");
    const waiting = e.call(main, "ask_question", { question: "Which job?", options: ["Flights"] });
    const request = await asked;
    await e.finish();
    await waiting;
    await e.running(main, () =>
      e.commit("request.answer", {
        turnId: request.payload.turnId,
        requestId: request.payload.requestId,
        answer: { optionId: "option-1" },
      }),
    );
    expect((await e.call(main, "make_bot", { name: "Scout", job: "Finds flights." })).error).toBe(
      false,
    );
    await e.finish();
  });

  it("gives a new bot that takes a purged maker's id none of its makes", async () => {
    const e = await engine();
    for (let n = 1; n <= MAX_UNUSED_MADE; n++) await e.make("ada", `Scout ${n}`);
    e.commit("bot.remove", { botId: "ada" });
    await e.finish();
    e.commit("bot.purge", { botId: "ada" });
    await e.finish();
    // A purged bot's id runs no session until the engine starts again.
    await e.stop();
    const again = await engine([{ name: "Ada" }], { path: e.path, root: e.root });
    expect(again.bot("ada")?.status).toBe("ready");
    await again.make("ada", "Scout");
    expect(again.bot("scout")?.status).toBe("ready");
  });
});

describe("a made bot's model choice", () => {
  it("is its maker's as kept, never one made when it is made", async () => {
    const e = await engine([{ name: "Ada", model: "m1" }]);
    const ada = e.record.shell().bots.find((each) => each.name === "Ada")!.id;
    // Ada's model was chosen on another subscription: it doesn't count where she runs now.
    const db = new DatabaseSync(e.path);
    onTestFinished(() => db.close());
    db.prepare("UPDATE bots SET model_subscription = 'elsewhere' WHERE id = ?").run(ada);
    const { id } = await e.make(ada, "Flights");
    expect(e.bot(id)).toMatchObject({ model: "m1", modelSubscription: "elsewhere" });
  });
});

describe("bot.make.undo", () => {
  it("#3616: Undo removes a granted bot once, marks its line and leaves it off on restore", async () => {
    const e = await engine();
    const { id, makeId } = await e.make("ada", "Scout");
    testConnection(e.record, id);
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
    e.commit("bot.restore", { botId: id });
    await e.finish();
    expect(e.bot(id)?.status).toBe("ready");
    expect(e.record.shell().connections?.[0]?.grants).toEqual([]);
    expect(e.undo("no-such-make")).toMatchObject({ status: "refused", error: NOTHING_TO_UNDO });
  });

  it("stops and removes a bot only another bot or its own check-in has run, its maker's message_bot included", async () => {
    const e = await engine();
    const main = e.mainOf("ada");
    await e.say(main);
    const made = await e.call(main, "make_bot", { name: "Scout", job: "Finds flights." });
    expect(made.error).toBe(false);
    const sent = await e.call(main, "message_bot", { bot: "scout", message: "Start now." });
    const running = await e.runningTask(sent.text);
    // Its turn is still running: undo stops it and removes the bot.
    expect(e.undo(lineIn(e.record, main).makeId)).toMatchObject({ status: "accepted" });
    await e.finish();
    expect(e.bot("scout")?.status).toBe("removed");
    expect(e.record.snapshot(running).turns.map((turn) => turn.status)).not.toContain("running");
    expect(lineIn(e.record, main).undone).toBe(true);
    expect(e.bot("ada")?.status).toBe("ready");
  });

  it("is refused once a person has used the new bot, or it was removed another way", async () => {
    const e = await engine();
    const used = async (name: string, use: (id: string) => Promise<unknown> | unknown) => {
      const made = await e.make("ada", name);
      const result = await use(made.id);
      // A command of the person's that was taken, not refused.
      if (typeof result === "object" && result !== null && "receipt" in result) {
        expect((result as { receipt: { error: string | null } }).receipt.error).toBeNull();
      }
      await e.finish();
      expect(e.undo(made.makeId)).toMatchObject({ status: "refused", error: usedLine(name) });
      expect(e.bot(made.id)?.status).toBe("ready");
    };
    const task = (id: string) => String(e.commit("task.create", { botId: id }).events[0]?.taskId);

    // A client's message in one of its tasks, and the turn it starts.
    await used("Told", (id) => e.commit("message.send", { taskId: e.mainOf(id), text: "Hello" }));
    await used("Asked", (id) => e.say(e.mainOf(id), "Hello"));
    // A client's change to its settings or its files.
    await used("Changed", (id) => e.commit("bot.update", { botId: id, effort: "low" }));
    await used("Written", async (id) => {
      const read = await botReaders({ record: e.record, botsRoot: e.root })["bot.file"]?.(
        { botId: id, name: "SOUL.md" },
        new AbortController().signal,
      );
      const { hash } = (read as { value: { hash: string } }).value;
      const write = botCallers({ record: e.record, botsRoot: e.root })["bot.file.write"];
      const wrote = write?.({ botId: id, name: "SOUL.md", text: "Other.", hash });
      expect(wrote).toMatchObject({ value: { hash: expect.any(String) } });
    });
    // A client's change to one of its memory items.
    await used("Remembered", (id) => {
      writeFileSync(join(e.root, id, "MEMORY.md"), "- Likes tea.\n");
      const place = { record: e.record, botsRoot: e.root };
      const [item] = listMemory(place, id).items;
      const change = botCallers(place)["bot.memory.item"];
      expect(change?.({ botId: id, id: item!.id, text: "Likes green tea." })).toMatchObject({
        value: {},
      });
    });
    await used("Corrected", (id) => {
      writeFileSync(join(e.root, id, "MEMORY.md"), "- See [the plan](https://example.com/plan).\n");
      const place = { record: e.record, botsRoot: e.root };
      const [item] = listMemory(place, id).items;
      const text = "See [the plan](https://example.com/plan-2).";
      const about = { botId: id, id: item!.id, revision: item!.revision, text };
      expect(botCallers(place)["bot.memory.edit"]?.(about)).toMatchObject({ value: {} });
    });
    await used("Forgotten", (id) => {
      writeFileSync(join(e.root, id, "MEMORY.md"), "- Likes tea.\n");
      const place = { record: e.record, botsRoot: e.root };
      const [item] = listMemory(place, id).items;
      const about = { botId: id, id: item!.id, revision: item!.revision };
      expect(botCallers(place)["bot.memory.remove"]?.(about)).toHaveProperty("value.undo");
    });
    // A check-in or a task a client makes for it, and a client's change to one of its tasks.
    await used("Checked", (id) =>
      e.commit("checkin.create", {
        botId: id,
        name: "Morning",
        text: "Look again.",
        schedule: { kind: "every", ms: 3_600_000, anchor: 0 },
      }),
    );
    await used("Tasked", (id) => task(id));
    await used("Started", (id) =>
      e.commit("task.create", { botId: id, text: "Hello", title: "Plan" }),
    );
    await used("Modelled", (id) =>
      e.commit("task.model.set", { taskId: e.mainOf(id), model: "gpt-y" }),
    );
    await used("Renamed", (id) => e.commit("task.rename", { taskId: task(id), title: "Plan" }));
    await used("Pinned", (id) => e.commit("task.pin", { taskId: e.mainOf(id), pinned: true }));
    await used("Archived", (id) => e.commit("task.archive", { taskId: task(id) }));

    // Renamed by the person: named as it is now, made one line.
    const renamed = await e.make("ada", "Before");
    e.commit("bot.rename", { botId: renamed.id, name: "Now  \u2028 named" });
    await e.finish();
    expect(e.undo(renamed.makeId)).toMatchObject({
      status: "refused",
      error: usedLine("Now named"),
    });

    // Removed by the person.
    const removed = await e.make("ada", "Removed");
    e.commit("bot.remove", { botId: removed.id });
    await e.finish();
    expect(e.undo(removed.makeId)).toMatchObject({ status: "refused", error: NOTHING_TO_UNDO });
  });

  it("#6382: a memory of a new bot saved as it was leaves the bot's Undo", async () => {
    const e = await engine();
    const made = await e.make("ada", "Scout");
    const text = "See [the plan](https://example.com/plan).";
    writeFileSync(join(e.root, made.id, "MEMORY.md"), `- ${text}\n`);
    const place = { record: e.record, botsRoot: e.root };
    const [item] = listMemory(place, made.id).items;
    const about = { botId: made.id, id: item!.id, revision: item!.revision };
    const calls = botCallers(place);
    expect(calls["bot.memory.edit"]?.({ ...about, text })).toEqual({ value: {} });
    expect(calls["bot.memory.item"]?.({ ...about, text: item!.text })).toEqual({ value: {} });
    expect(e.undo(made.makeId)).toMatchObject({ status: "accepted" });
  });

  it("leaves the line and the bot as they were when its removal fails, and can be asked again", async () => {
    const e = await engine();
    const { id, makeId } = await e.make("ada", "Scout");
    const main = e.mainOf("ada");
    e.control.failRemove = true;
    expect(e.undo(makeId)).toMatchObject({ status: "accepted" });
    await e.finish();
    expect(e.bot(id)).toMatchObject({ status: "ready", failure: "busy" });
    expect(lineIn(e.record, main).undone).toBe(false);
    e.control.failRemove = false;
    expect(e.undo(makeId)).toMatchObject({ status: "accepted" });
    await e.finish();
    expect(e.bot(id)?.status).toBe("removed");
    expect(lineIn(e.record, main).undone).toBe(true);
  });
});

describe("a record from before bots made bots", () => {
  it("opens, and keeps its bots and lines", () => {
    const path = recordPath();
    testRecord(path).close();
    const db = new DatabaseSync(path);
    db.exec(`${BEFORE_BOT_MAKES} UPDATE meta SET value = '21' WHERE key = 'schema_version';`);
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

it("#9108: a bot is told to make a new bot in whichever chat the person asks", () => {
  expect(TOOLS_RULES).toContain("in whichever chat they ask");
  expect(makeBot.description).toContain("any chat with you");
  for (const words of [TOOLS_RULES, makeBot.description])
    expect(words).not.toMatch(/only (from|in) your main/);
});
