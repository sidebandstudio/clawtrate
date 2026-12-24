// A bot's rules about the engine's own tools (#4320), held by the engine at each call, whatever
// program the bot runs on: a call they deny does nothing and is a row in the chat. On a stand-in
// for each of the five programs, which calls the tools as its program does, against a test record.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  type AgentAdapter,
  type AgentCapabilities,
  ScriptedAgent,
  type ScriptStep,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  botEffectHandlers,
  createBotResolver,
  createToolEndpoint,
  createTurnRunner,
  Live,
  TOOLS_RULES,
  type EngineRecord,
  type StoredEvent,
} from "../src/index.ts";
import { createSituation } from "../src/situation.ts";
import type * as Frames from "../src/wire/frames.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { manualClock, serve, type Frame } from "./socket.ts";

const PROGRAMS = ["claude", "codex", "opencode", "copilot", "kiro"] as const;

// Copilot is not offered in a build yet; its bots run here all the same.
vi.mock("../src/wire/frames.ts", async (actual) => {
  const real = await actual<typeof Frames>();
  return {
    ...real,
    isOffered: (value: unknown): boolean => value === "copilot" || real.isOffered(value),
  };
});

const PAUSE: ScriptStep = { type: "pause", ms: 1 };
const DONE: ScriptStep = { type: "say", pieces: ["Done."] };
const call = (id: string, tool: string, input: Frame = {}): ScriptStep => ({
  type: "tool",
  id,
  tool,
  input,
});
const tell = (id: string) => call(id, "message_bot", { bot: "Bo", message: "The tide changed." });

const MESSAGE_BOT = "mcp__clawtrate__message_bot";
const BLOCKED = {
  text: "Blocked: using clawtrate's message_bot — rule: no mcp__clawtrate__message_bot",
  line: {
    kind: "blocked",
    what: "using clawtrate's message_bot",
    rule: "no mcp__clawtrate__message_bot",
  },
};

/**
 * Ada, on `program` and never asking first, with the rules `deny`, and Bo; one turn of hers that
 * plays `script`, each pause of it running the next of `between`.
 */
async function ran(
  program: (typeof PROGRAMS)[number],
  deny: string[],
  script: ScriptStep[],
  between: ((rule: (deny: string[]) => void) => void)[] = [],
  askFirst: string[] = [],
  can: Partial<AgentCapabilities> = {},
) {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const root = tempDir("bots-");
  const clock = manualClock();
  const commit = (kind: string, payload: Frame) =>
    record.commit({ id: randomUUID(), kind, payload, at: clock.now() });
  const rule = (denied: string[]) =>
    void commit("bot.update", {
      botId: "ada",
      rules: denied.length === 0 ? null : { deny: denied },
    });
  const scripted = new ScriptedAgent({
    turns: [script],
    capabilities: can,
    clock: { sleep: async () => between.shift()?.(rule) },
  });
  const agent: AgentAdapter = {
    kind: program,
    capabilities: () => scripted.capabilities(),
    openSession: (input) => {
      const { url, bearerToken, ticket } = input.toolServer!;
      // Only Claude Code's calls carry the engine's ticket.
      const toolServer = { url, bearerToken, ...(program === "claude" && ticket && { ticket }) };
      return scripted.openSession({ ...input, toolServer });
    },
  };
  const endpoint = createToolEndpoint({ record, botsRoot: root, home: tempDir("home-"), clock });
  onTestFinished(() => endpoint.close());
  const runner = createTurnRunner({
    record,
    agents: new Map<string, AgentAdapter>([[program, agent]]),
    resolveBot: createBotResolver({ record, botsRoot: root, rules: TOOLS_RULES }),
    situation: createSituation({ record, botsRoot: root, clock }),
    live: new Live(),
    clock,
    tools: endpoint,
  });
  onTestFinished(() => runner.close());
  const worker = record.startWorker({
    handlers: { ...botEffectHandlers(record, root), ...runner.handlers },
    now: clock.now,
  });
  const server = await serve(record, { tools: endpoint, clock });
  endpoint.listening(`http://127.0.0.1:${server.port}/mcp`);
  for (const name of ["Ada", "Bo"])
    commit("bot.create", { name, job: "", agent: "codex", permissions: "full" });
  await worker.drain();
  const db = new DatabaseSync(path);
  // As a bot moved here from a program that can be held to ask about each of `askFirst`.
  db.prepare(
    `UPDATE bots SET agent = ?, subscription = ?, model = 'one', model_subscription = ?,
     ask_first_json = ? WHERE id = 'ada'`,
  ).run(program, program, program, askFirst.length === 0 ? null : JSON.stringify(askFirst));
  db.close();
  if (deny.length > 0) rule(deny);
  const taskId = String(commit("task.create", { botId: "ada" }).events[0]?.taskId);
  const live: StoredEvent[] = [];
  record.subscribe((event) => {
    live.push(event);
    const { turnId, requestId, status } = event.payload;
    if (event.kind === "request.changed" && status === "open")
      setImmediate(commit, "request.answer", {
        turnId,
        requestId,
        answer: { optionId: "decline" },
      });
  });
  commit("message.send", { taskId, text: "Tell Bo about the tide" });
  await worker.drain();
  const said = live.filter((event) => event.kind === "message.sent" && event.taskId === taskId);
  return {
    record,
    path,
    taskId,
    scripted,
    shown: record.snapshot(taskId),
    /** What the task's next turn is shown to start with. */
    preview: (await runner.preview(taskId))?.parts.map((part) => part.text).join(""),
    /** The chat's rows as an app that follows the task hears of them. */
    live: rowsOf(said.map((event) => event.payload as Frame)),
    /** The tasks Bo was given. */
    given: record.shell().tasks.filter((task) => task.botId === "bo" && !task.isMain),
    ada: record.shell().bots.find((bot) => bot.id === "ada")!,
  };
}

const rowsOf = (messages: readonly object[]) =>
  (messages as Frame[])
    .filter((each) => each.role === "system")
    .map(({ text, line }) => ({ text, line }));
const statusesOf = ({ shown }: { shown: ReturnType<EngineRecord["snapshot"]> }) =>
  shown.items.map(({ id, status }) => [id, status]);

describe("#4320: rules about Clawtrate's own tools", () => {
  it.each(PROGRAMS)(
    "#4320: a bot on %s can't message other bots when a rule says so, and each try is a row in the chat",
    async (program) => {
      const script = [tell("one"), tell("two"), call("list", "list_tasks"), DONE];
      const e = await ran(program, [MESSAGE_BOT], script);
      expect(e.shown.turns).toMatchObject([{ status: "finished" }]);
      expect(e.given).toEqual([]);
      expect(statusesOf(e)).toEqual([
        ["one", "failed"],
        ["two", "failed"],
        ["list", "completed"],
      ]);
      expect(e.shown.items[0]?.detail).toBe(
        "Not allowed for this bot: using clawtrate's message_bot.",
      );
      expect(e.live).toEqual([BLOCKED, BLOCKED]);
      expect(rowsOf(e.shown.messages)).toEqual([BLOCKED, BLOCKED]);
      expect(e.shown.messages.at(-1)).toMatchObject({ role: "bot", text: "Done." });
      expect(e.shown.requests).toEqual([]);
      expect(e.ada.ruleStatus).toEqual({ deny: { [MESSAGE_BOT]: "bypassable" } });
      e.record.close();
      expect(rowsOf(testRecord(e.path).snapshot(e.taskId).messages)).toEqual([BLOCKED, BLOCKED]);
    },
  );

  it.each(PROGRAMS)(
    "#4320: a bot on %s with a rule against all of Clawtrate's tools can use none, and still answers",
    async (program) => {
      const e = await ran(
        program,
        ["mcp__clawtrate"],
        [
          tell("tell"),
          call("name", "rename_bot", { name: "Otto" }),
          call("task", "start_task", { handoff: "background", message: "Water the beds." }),
          call("list", "list_tasks"),
          DONE,
        ],
      );
      expect(e.shown.turns).toMatchObject([{ status: "finished" }]);
      expect(e.shown.items.map((item) => item.status)).toEqual(Array(4).fill("failed"));
      expect(rowsOf(e.shown.messages)).toEqual(
        Array(4).fill({
          text: "Blocked: using clawtrate — rule: no mcp__clawtrate",
          line: { kind: "blocked", what: "using clawtrate", rule: "no mcp__clawtrate" },
        }),
      );
      expect(e.shown.messages.at(-1)).toMatchObject({ role: "bot", text: "Done." });
      expect(e.given).toEqual([]);
      expect(e.ada).toMatchObject({
        name: "Ada",
        ruleStatus: { deny: { mcp__clawtrate: "bypassable" } },
      });
    },
  );

  it("#4320: a rule turned on during a run holds from the next call, and one turned off no longer does", async () => {
    // Bo has no program here, so only Ada plays the script.
    const e = await ran(
      "opencode",
      [],
      [tell("before"), PAUSE, tell("ruled"), PAUSE, tell("after"), DONE],
      [(rule) => rule([MESSAGE_BOT]), (rule) => rule([])],
    );
    expect(statusesOf(e)).toEqual([
      ["before", "completed"],
      ["ruled", "failed"],
      ["after", "completed"],
    ]);
    expect(e.given).toHaveLength(2);
    expect(rowsOf(e.shown.messages)).toEqual([BLOCKED]);
  });

  it("#4320: a rule that spells Clawtrate's tools another way holds them too", async () => {
    const spelled = [
      "mcp__Clawtrate",
      "mcp__CLAWTRATE__message_bot",
      "mcp__clawtrate__Message-Bot",
    ];
    const e = await ran(
      "kiro",
      [],
      [...spelled.flatMap((each) => [PAUSE, tell(each)]), DONE],
      spelled.map((each) => (rule) => rule([each])),
    );
    expect(statusesOf(e)).toEqual(spelled.map((each) => [each, "failed"]));
    expect(rowsOf(e.shown.messages).map(({ line }) => (line as Frame).rule)).toEqual(
      spelled.map((each) => `no ${each}`),
    );
    expect(e.given).toEqual([]);
  });

  it.each(["opencode", "copilot", "kiro"] as const)(
    "#4320: a bot on %s doesn't run with a rule beside it that no one can hold",
    async (program) => {
      const e = await ran(program, [MESSAGE_BOT, "mcp__mail__send", "shell"], [DONE]);
      expect(e.scripted.opened).toEqual([]);
      expect(e.shown.turns).toMatchObject([
        {
          status: "failed",
          failureMessage: expect.stringMatching(
            /: using mail's send, running commands\. Change its rules or what it runs on\.$/,
          ),
        },
      ]);
      expect(e.ada.ruleStatus).toEqual({
        deny: {
          [MESSAGE_BOT]: "bypassable",
          mcp__mail__send: "not-enforced",
          shell: "not-enforced",
        },
      });
    },
  );

  it.each(["claude", "codex", "opencode"] as const)(
    "#4320: a bot on %s asks before each use of one it is set to ask about, and is told so",
    async (program) => {
      const e = await ran(program, [], [tell("one"), tell("two"), DONE], [], [MESSAGE_BOT]);
      expect(e.shown.turns).toMatchObject([{ status: "finished" }]);
      expect(e.shown.requests).toMatchObject(
        Array(2).fill({ prompt: "Message Bo: The tide changed.", ruleAsked: true }),
      );
      expect(e.given).toEqual([]);
      expect(e.scripted.opened[0]?.instructions).toContain(
        "The person is asked before each use of message_bot: if they say no, " +
          "that is their answer, so don't look for another way to do the same.",
      );
    },
  );

  const SEND = "mcp__mail__send";
  it.each([
    ["claude", SEND, {}, "using mail's send"],
    ["codex", SEND, { askFirst: true }, "using mail's send"],
    ["opencode", SEND, { askFirst: true }, "using mail's send"],
    ["copilot", MESSAGE_BOT, {}, "using clawtrate's message_bot"],
    ["kiro", MESSAGE_BOT, {}, "using clawtrate's message_bot"],
  ] as const)(
    "#4320: a bot on %s that can't be held to ask before %s doesn't run, and says so",
    async (program, tool, can, words) => {
      const e = await ran(program, [], [DONE], [], [tool], can);
      expect(e.scripted.opened).toEqual([]);
      expect(e.shown.turns).toMatchObject([
        {
          status: "failed",
          failureChoice: "rules",
          failureMessage: expect.stringContaining(`: asking before ${words}. Change its rules`),
        },
      ]);
    },
  );

  it.each(["codex", "opencode"] as const)(
    "#5080: a bot on %s with running commands and going online on its Ask first list doesn't run, and says so",
    async (program) => {
      const e = await ran(program, [], [DONE], [], ["shell", "web"], { askFirst: true });
      expect(e.scripted.opened).toEqual([]);
      expect(e.shown.turns).toMatchObject([
        {
          status: "failed",
          failureChoice: "rules",
          failureMessage: expect.stringContaining(
            ": asking before running commands, asking before using the web. Change its rules",
          ),
        },
      ]);
    },
  );

  it("#5080: a bot on Claude Code with running commands on its Ask first list runs, is told so, and leaves off what its rules turn off", async () => {
    const can = { askFirst: true, asksShellAndWeb: true } as const;
    const e = await ran("claude", ["web"], [DONE], [], ["shell", "web"], can);
    expect(e.shown.turns).toMatchObject([{ status: "finished" }]);
    expect(e.scripted.opened[0]?.askFirst).toEqual(["shell"]);
    expect(e.scripted.opened[0]?.instructions).toContain(
      "The person is asked before each use of a command: if they say no",
    );
  });

  it.each([
    ["claude", "the tool", [SEND]],
    ["claude", "its whole server", ["mcp__mail"]],
    ["codex", "the tool", [SEND]],
    ["codex", "its whole server, spelled another way", ["mcp__Mail"]],
  ] as const)(
    "#4320: a bot on %s that can't be held to ask before a tool runs while a rule turns off %s",
    async (program, _what, deny) => {
      const e = await ran(program, [...deny], [DONE], [], [SEND, MESSAGE_BOT]);
      expect(e.shown.turns).toMatchObject([{ status: "finished" }]);
      expect(e.scripted.opened[0]?.askFirst).toEqual([MESSAGE_BOT]);
      expect(e.scripted.opened[0]?.rules?.deny).toEqual([...deny]);
    },
  );

  it("#4320: what a bot's next turn is shown to start with names the tools the run is told it asks about, and none its rules turn off", async () => {
    const e = await ran("claude", [SEND], [DONE], [], [SEND, MESSAGE_BOT], { askFirst: true });
    expect(e.scripted.opened).toHaveLength(1);
    const asks = "The person is asked before each use of message_bot:";
    expect(e.scripted.opened[0]?.instructions).toContain(asks);
    expect(e.preview).toContain(asks);
    const none = await ran("claude", [SEND], [DONE], [], [SEND], { askFirst: true });
    expect(none.scripted.opened).toHaveLength(1);
    for (const text of [none.scripted.opened[0]?.instructions, none.preview]) {
      expect(text).toContain("message_bot");
      expect(text).not.toContain("The person is asked before each use of");
    }
  });

  it.each(["claude", "codex"] as const)(
    "#4320: a whole server a bot on %s can't be held to ask about counts with one of its tools turned off, and not with all of it",
    async (program) => {
      const one = await ran(program, [SEND], [DONE], [], ["mcp__mail"]);
      expect(one.scripted.opened).toEqual([]);
      expect(one.shown.turns).toMatchObject([
        {
          status: "failed",
          failureMessage: expect.stringContaining(": asking before using mail. Change its rules"),
        },
      ]);
      const all = await ran(program, ["mcp__mail"], [DONE], [], ["mcp__mail"]);
      expect(all.shown.turns).toMatchObject([{ status: "finished" }]);
      expect(all.scripted.opened[0]?.askFirst).toBeUndefined();
    },
  );

  it.each([
    ["a tool", "a server", ["mcp__my__docs"], ["mcp__my--docs"], ["mcp__my__docs"]],
    ["a server", "a tool", ["mcp__my--docs"], ["mcp__my__docs"], ["mcp__my--docs"]],
    ["a server", "itself", ["mcp__my--docs"], ["mcp__My--Docs"], undefined],
  ] as const)(
    "#4320: a bot still asks about %s while a rule turns off %s of the same spelling, but for its own",
    async (_what, _rule, askFirst, deny, given) => {
      const e = await ran("claude", [...deny], [DONE], [], [...askFirst], { askFirst: true });
      expect(e.shown.turns).toMatchObject([{ status: "finished" }]);
      expect(e.scripted.opened[0]?.askFirst).toEqual(given);
      expect(e.scripted.opened[0]?.rules?.deny).toEqual([...deny]);
    },
  );

  it("#4320: a rule its program can't be held to still stops a bot that has the same tool on its list", async () => {
    const e = await ran("opencode", [SEND], [DONE], [], [SEND]);
    expect(e.scripted.opened).toEqual([]);
    expect(e.shown.turns).toMatchObject([
      { status: "failed", failureMessage: expect.stringContaining(": using mail's send. Change") },
    ]);
  });

  it("#4320: a bot on Claude Code gives its program the connected tools it asks about", async () => {
    const e = await ran("claude", [], [DONE], [], [SEND, "mcp__files"], { askFirst: true });
    expect(e.shown.turns).toMatchObject([{ status: "finished" }]);
    expect(e.scripted.opened[0]?.askFirst).toEqual([SEND, "mcp__files"]);
    expect(e.scripted.opened[0]?.instructions).toContain(
      "before each use of mcp__mail__send and every tool of mcp__files:",
    );
  });
});
