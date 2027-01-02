// What the checks of who may use a Google account share (`google-models.test.ts`,
// `google-passed-on.test.ts`): a bot on OpenCode with a list of models, the engine's own runner over
// one scripted agent, and an account of the owner's on a stand-in Google.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  ScriptedAgent,
  type AgentAdapter,
  type NameTaskInput,
  type ScriptStep,
} from "@clawtrate/agents";
import { expect, onTestFinished } from "vitest";
import { signInGoogle } from "../../../apps/desktop/src/host/google.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { type KeptModel } from "../src/agents/models.ts";
import { botEffectHandlers } from "../src/bots/work.ts";
import { googleAccounts } from "../src/connections/accounts.ts";
import { createNamer, createTurnRunner, Live, type BotSetup } from "../src/index.ts";
import { googleTools } from "../src/tools/google.ts";
import { ToolRefusal, type ToolContext } from "../src/tools/tool.ts";
import { retryEffectHandlers } from "../src/turns/retry.ts";
import type { Payload } from "../src/types.ts";
import { REPORT_ID_PREFIX } from "../src/worker.ts";
import { googleServer } from "./google-server.ts";
import { botFolders, recordPath, testRecord } from "./helpers.ts";
import { manualClock, owner, serve, type Frame } from "./socket.ts";

export const DESK = "desk@example.com";
export const PAID = "opencode/paid";
export const FREE = "opencode/free";
export const model = (id: string, free?: boolean, name = id): KeptModel => ({
  ...{ id, name, isDefault: false, efforts: ["low", "high"], defaultEffort: null, fast: false },
  ...(free !== undefined && { free }),
});
/** What OpenCode's look lists here: one that costs something, one that doesn't, two that don't say. */
export const LIST = [
  model(PAID, false, "Paid"),
  model(FREE, true, "Free One"),
  model("opencode/unsaid"),
  model("other/large", false),
];

/**
 * Otto, on OpenCode's paid model unless changed; an account of the owner's; and the engine's own
 * runner, scheduler and tools over one scripted agent, whichever program the bot runs on.
 */
export async function setup(options: { path?: string } = {}) {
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
    ["opencode", "kiro", "copilot", "pi", "antigravity", "codex", "claude"].map((kind) => [
      kind,
      adapter,
    ]),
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
export async function connected() {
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
  const botsRoot = botFolders(["otto"], undefined, 1);
  /** What the bot is told by the tool, called in the task's running turn, if it has one. */
  const call = async (name: string, input: Frame = {}, taskId = "none", turnId?: string) => {
    const signal = new AbortController().signal;
    const context = {
      ...{ botId: "otto", taskId, record, botsRoot, signal },
      ...(turnId && { turnId }),
    };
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
export const hasRead = (s: { record: ReturnType<typeof testRecord> }, botId = "otto") =>
  expect(s.record.countCalendarRead("one", botId)).toBe(true);
