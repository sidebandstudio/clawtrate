// A Stop while a bot's program is still starting (#6335), through the engine's runner: with the
// scripted agent behind a session that starts anew before its first message, and with the Codex
// adapter and a made-up Codex that has to start anew because its settings changed. The runner's
// clock never moves, so no run here ends by the engine's 30 seconds for a Stop.
import { randomUUID } from "node:crypto";
import { ScriptedAgent, type AgentAdapter } from "@clawtrate/agents";
import { expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { FakeCodex, type Person } from "../../agents/test/codex/asking-codex.ts";
import { createTurnRunner, Live } from "../src/index.ts";
import { recordPath, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";
import { startsAnew } from "./starts-anew.ts";

const until = (check: () => boolean) =>
  vi.waitFor(() => expect(check()).toBe(true), { timeout: 10_000, interval: 5 });

/** A task whose bot runs on `adapter`, asking before changes when `asks` says so. */
function taskOn(adapter: AgentAdapter, asks = false) {
  const record = testRecord(recordPath(), { newId: randomUUID });
  const clock = manualClock();
  const folder = tempDir("stop-while-starting-");
  const runner = createTurnRunner({
    record,
    agents: new Map([["agent", adapter]]),
    resolveBot: async () => ({
      folder,
      agent: "agent",
      instructions: "",
      ...(asks && { permissions: "ask" as const }),
    }),
    live: new Live(),
    clock,
    env: {},
  });
  onTestFinished(() => runner.close());
  record.startWorker({ handlers: runner.handlers, now: clock.now });
  const taskId = taskIdOf(
    record.commit({ id: randomUUID(), kind: "task.create", payload: { botId: "bot-1" }, at: 1 }),
  );
  const commit = (kind: string, payload: Record<string, unknown>) =>
    record.commit({ id: randomUUID(), kind, payload: { taskId, ...payload }, at: clock.now() });
  const turns = () => record.snapshot(taskId).turns;
  const stop = (index = 0) => commit("turn.stop", { turnId: turns()[index]!.id });
  const replies = () =>
    record
      .snapshot(taskId)
      .messages.filter(({ role }) => role === "bot")
      .map(({ text }) => text);
  return { commit, turns, stop, replies };
}

/** A task on the scripted agent, which takes its first message only once `anew` resolves. */
function startingBot(anew: Promise<void>) {
  const agent = new ScriptedAgent({
    turns: [[{ type: "say", pieces: ["Done."] }]],
    capabilities: { canSteer: true },
  });
  const { adapter, program } = startsAnew(agent, anew);
  /** The texts the program was given, each as a turn of its own. */
  const given = () => agent.started.map(({ text }) => text);
  return { ...taskOn(adapter), program, given };
}

it.each([
  ["the program before is still ending", true],
  ["the new program says nothing", false],
])(
  "#6335: a Stop while the program starts anew, %s, ends the run as stopped at once",
  async (_what, endsLater) => {
    const anew = Promise.withResolvers<void>();
    const bot = startingBot(anew.promise);
    bot.commit("message.send", { text: "Plan the launch." });
    await until(() => bot.program.starting);
    bot.stop();
    await until(() => bot.turns()[0]?.status === "stopped");
    expect(bot.turns()[0]).toMatchObject({ failureMessage: null });
    // The program before ends after the Stop: the new one is still given nothing.
    if (endsLater) anew.resolve();
    // A second Stop changes nothing.
    bot.stop();
    await new Promise((resolve) => setImmediate(resolve));
    expect(bot.turns().map(({ status }) => status)).toEqual(["stopped"]);
    expect(bot.given()).toEqual([]);

    bot.commit("message.send", { text: "Now the budget." });
    await until(() => bot.turns()[1]?.status === "finished");
    expect(bot.given()).toEqual(["Now the budget."]);
    expect(bot.replies()).toEqual(["Done."]);
  },
);

it("#6335: a message sent while the program starts goes out once, after the Stop", async () => {
  const bot = startingBot(new Promise(() => {}));
  bot.commit("message.send", { text: "Plan the launch." });
  await until(() => bot.program.starting);
  bot.commit("message.send", { text: "And the budget." });
  bot.stop();
  await until(() => bot.turns().at(-1)?.status === "finished");
  expect(bot.turns().map(({ status }) => status)).toEqual(["stopped", "finished"]);
  expect(bot.given()).toEqual(["And the budget."]);
  expect(bot.replies()).toEqual(["Done."]);
});

const SHELF = {
  mcp_servers: { shelf: { command: "shelf", default_tools_approval_mode: "approve" } },
};

it.each<[string, (launched: number) => Person, (codex: FakeCodex, launched: number) => boolean]>([
  [
    "the Codex before still ending",
    () => ({ settings: SHELF, endsSlowly: true }),
    (codex, launched) => codex.stops === launched,
  ],
  [
    "the new Codex saying nothing",
    (launched) => ({ settings: SHELF, silentAfter: launched }),
    (codex, launched) => codex.launches.length === launched + 1,
  ],
])(
  "#6335: a Stop while a made-up Codex starts anew, %s, ends the run as stopped at once, and the next message goes",
  async (_what, person, starting) => {
    const codex = new FakeCodex();
    const bot = taskOn(codex.adapter, true);
    const starts = () => codex.sent.filter(({ method }) => method === "turn/start").length;
    bot.commit("message.send", { text: "Plan the launch." });
    await until(() => starts() === 1);
    codex.say("turn/completed", { turn: { id: "turn", status: "completed" } });
    await until(() => bot.turns()[0]?.status === "finished");
    const launched = codex.launches.length;
    // Its settings changed: the next message goes to a Codex started anew.
    codex.person = person(launched);
    bot.commit("message.send", { text: "Now the budget." });
    await until(() => starting(codex, launched));
    bot.stop(1);
    await until(() => bot.turns()[1]?.status === "stopped");
    expect(bot.turns()[1]).toMatchObject({ failureMessage: null });
    expect(starts()).toBe(1);
    expect(codex.stops).toBe(codex.launches.length);

    codex.end();
    codex.person = { settings: SHELF };
    bot.commit("message.send", { text: "And the venue." });
    await until(() => starts() === 2);
    codex.say("turn/completed", { turn: { id: "turn", status: "completed" } });
    await until(() => bot.turns()[2]?.status === "finished");
  },
);
