// A chat whose own model is another program's, left there by a version whose move of the bot didn't
// take it back (#7474). The bot is moved in the record as that version moved it, and both programs
// are stand-ins.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent, type AgentAdapter } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createTurnRunner, Live } from "../src/index.ts";
import { createMachineHub } from "../src/remote.ts";
import { REPORT_ID_PREFIX } from "../src/worker.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

const SAID =
  "Claude Code doesn't offer GPT Y, this chat's own model. The chat now uses Pip's model.";

/** Pip on Codex, with a chat that ran once on its own model, `gpt-y`. */
function left(there?: readonly string[], afterReconnect?: readonly string[] | null) {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  db.exec("UPDATE bots SET name = 'Pip', subscription = 'codex', model = 'gpt-x'");
  let at = 5000;
  const commit = (kind: string, payload: Record<string, unknown>, id: string = randomUUID()) => {
    const result = record.commit({ id, kind, payload, at: ++at });
    expect(result.receipt.error, kind).toBeNull();
    return result;
  };
  const listOf = (ids: readonly string[]) =>
    ids.map((id) => ({
      ...{ id, name: id === "gpt-y" ? "GPT Y" : id, isDefault: false },
      ...{ efforts: [], defaultEffort: null, fast: false },
    }));
  const lists = (subscriptionId: string, ...ids: string[]) =>
    commit(
      "subscription.models",
      { subscriptionId, models: listOf(ids) },
      `${REPORT_ID_PREFIX}models-${randomUUID()}`,
    );
  const taskId = commit("task.create", { botId: "bot-1", title: "Plan" }).receipt.made[0]!;
  const send = (text = "Hello") => commit("message.send", { taskId, text });
  const lastTurn = () => record.snapshot(taskId).turns.at(-1)!;
  /** A run of the chat on `model`, ended well. */
  const ranOn = (subscriptionId: string, model: string) => {
    send();
    const turnId = lastTurn().id;
    commit("turn.begin", { turnId, subscriptionId, model });
    commit("turn.end", { turnId, status: "finished" });
  };
  const namedRun = (agent: string) => {
    const [id] = commit("subscription.add", { agent, name: "Work", home: tempDir("named-run-") })
      .receipt.made;
    db.prepare("UPDATE bots SET subscription = ?, model_subscription = ?").run(id!, id!);
    lists(id!, "gpt-y");
    ranOn(id!, "gpt-y");
    return () => commit("subscription.remove", { subscriptionId: id, moveBotsTo: agent });
  };
  const interrupted = () => {
    send();
    const turnId = lastTurn().id;
    commit("turn.begin", { turnId, subscriptionId: "codex", model: "gpt-y" });
    commit("turn.requeue", { turnId });
    commit("turn.begin", { turnId, subscriptionId: "codex", model: "gpt-x" });
    commit("turn.end", { turnId, status: "finished" });
  };
  const own = (model: string | null, effort: string | null = null) =>
    commit("task.model.set", { taskId, model, effort });
  /** As a version before #5918 left it: the bot is on Claude Code, the chat's own model stays. */
  const moves = (to: Record<string, string | null> = {}) => {
    const { agent, model, works_on } = {
      ...{ agent: "claude", model: "sonnet", works_on: null },
      ...to,
    };
    db.prepare(
      `UPDATE bots SET agent = ?1, subscription = ?1, model = ?2, model_subscription = ?1,
         works_on = ?3`,
    ).run(agent, model, works_on);
  };
  const scripted = new ScriptedAgent({ turns: [[], [], [], []], sessionId: "s-1" });
  const adapter = (kind: string): AgentAdapter => ({
    kind,
    capabilities: () => scripted.capabilities(),
    openSession: (input) => scripted.openSession(input),
  });
  const folder = tempDir("own-model-left-");
  // The link says its programs first. A new list comes only after that, as on a real reconnect.
  const hub = createMachineHub({ names: () => [] });
  const agents = { claude: scripted.capabilities() };
  const connect = () => {
    const link = hub.link("machine-1", () => {});
    const report = (ids?: readonly string[]) =>
      link.receive({
        kind: "agents",
        agents,
        signIns: { claude: ids ? "ready" : "unchecked" },
        ...(ids && { models: { claude: listOf(ids) } }),
      });
    link.receive({ kind: "agents", agents });
    return { link, report };
  };
  const first = connect();
  first.report(there);
  if (afterReconnect !== undefined) first.link.close();
  const current = afterReconnect === undefined ? first : connect();
  onTestFinished(() => current.link.close());
  const runner = createTurnRunner({
    record,
    agents: new Map(["codex", "claude", "opencode"].map((kind) => [kind, adapter(kind)])),
    resolveBot: async (_botId, _taskId, sent) => {
      const bot = { ...record.view((state) => state.bot("bot-1"))!, ...sent };
      return {
        ...{ folder, agent: bot.agent, instructions: "", subscription: bot.subscription },
        ...(bot.model !== null && { model: bot.model }),
        ...(bot.effort !== null && { effort: bot.effort }),
      };
    },
    live: new Live(),
    clock: manualClock(),
    env: {},
    machines: {
      ...hub,
      // A computer looks by itself as it links. That look ends while the message waits for it.
      look: (machineId, wait) => {
        const said = hub.look(machineId, wait);
        current.report(afterReconnect ?? undefined);
        return said;
      },
      adapter: () => adapter("claude"),
    },
  });
  onTestFinished(() => runner.close());
  let worker: ReturnType<typeof record.startWorker> | undefined;
  /** Runs what waits, and gives the model of every run so far. */
  const run = async () => {
    worker ??= record.startWorker({ handlers: runner.handlers });
    await worker.drain();
    expect(lastTurn().status).toBe("finished");
    return scripted.started.map(({ choice }) => choice?.model);
  };
  const said = () =>
    record.snapshot(taskId).messages.flatMap(({ role, text }) => (role === "system" ? [text] : []));
  const task = () => {
    const { model, effort } = record.view((state) => state.task(taskId))!;
    return { model, effort };
  };
  lists("codex", "gpt-x", "gpt-y");
  return { send, ranOn, namedRun, interrupted, own, moves, lists, run, said, task };
}

describe("#7474: a chat whose own model is the program's its bot left", () => {
  it("#7474: goes on with the bot's model and effort, and says so once", async () => {
    const e = left();
    e.own("gpt-y", "high");
    e.ranOn("codex", "gpt-y");
    e.moves();
    e.lists("claude", "sonnet", "opus");
    e.send();
    expect(await e.run()).toEqual(["sonnet"]);
    expect(e.task()).toEqual({ model: null, effort: null });
    e.send();
    expect(await e.run()).toEqual(["sonnet", "sonnet"]);
    expect(e.said()).toEqual([SAID]);
    // A model chosen there since is the chat's own as any other.
    e.own("opus");
    e.send();
    expect((await e.run()).at(-1)).toBe("opus");
    expect(e.said()).toEqual([SAID]);
  });

  it("#7474: a removed subscription still identifies the program left behind", async () => {
    const e = left();
    e.own("gpt-y", "high");
    const remove = e.namedRun("codex");
    e.moves();
    remove();
    e.lists("claude", "sonnet");
    e.send();
    expect(await e.run()).toEqual(["sonnet"]);
    expect(e.said()).toEqual([SAID.replace("GPT Y", "gpt-y")]);
  });

  it("#7474: removing a subscription preserves a working unlisted model on that program", async () => {
    const e = left();
    e.own("gpt-y", "high");
    e.ranOn("codex", "gpt-y");
    e.moves();
    const remove = e.namedRun("claude");
    remove();
    e.lists("claude", "sonnet");
    e.send();
    expect(await e.run()).toEqual(["gpt-y"]);
    expect(e.task()).toEqual({ model: "gpt-y", effort: "high" });
    expect(e.said()).toEqual([]);
  });

  it("#7474: an attempt requeued before its input went is no proof that its model worked", async () => {
    const e = left();
    e.own("gpt-y");
    e.interrupted();
    e.moves();
    e.lists("claude", "sonnet");
    e.send();
    expect(await e.run()).toEqual(["gpt-y"]);
    expect(e.said()).toEqual([]);
  });

  it.each([
    { was: ["sonnet"], now: ["gpt-y"], expected: "gpt-y" },
    { was: ["sonnet"], now: null, expected: "gpt-y" },
    { was: undefined, now: ["sonnet"], expected: "sonnet" },
  ])(
    "#7474: the first message after reconnect follows this link's list ($now), never the earlier one",
    async ({ was, now, expected }) => {
      const e = left(was, now);
      e.own("gpt-y");
      e.ranOn("codex", "gpt-y");
      e.moves({ works_on: "machine-1" });
      e.send();
      expect(await e.run()).toEqual([expected]);
      expect(e.said()).toEqual(expected === "sonnet" ? [SAID] : []);
    },
  );

  it("#7474: so does every message that already waited in it", async () => {
    const e = left();
    e.own("gpt-y", "high");
    e.ranOn("codex", "gpt-y");
    e.moves();
    e.lists("claude", "sonnet");
    e.send("One");
    e.send("Two");
    const models = await e.run();
    expect(models).toEqual(["sonnet", "sonnet"]);
    expect(e.said()).toEqual([SAID]);
  });

  it("#7474: so does one on another computer, by the list of the program there", async () => {
    const e = left(["sonnet"]);
    e.own("gpt-y");
    e.ranOn("codex", "gpt-y");
    e.moves({ works_on: "machine-1" });
    e.send();
    expect(await e.run()).toEqual(["sonnet"]);
    expect(e.said()).toEqual([SAID]);
  });

  type Left = ReturnType<typeof left>;
  it.each<[string, (e: Left) => void]>([
    ["its bot's program offers", (e) => e.lists("claude", "sonnet", "gpt-y")],
    ["while no list of that program is known", () => {}],
    ["while that list is empty", (e) => void e.lists("claude")],
    [
      "that program has run without listing it",
      (e) => {
        e.lists("claude", "sonnet");
        e.ranOn("claude", "gpt-y");
      },
    ],
    [
      "on another computer whose list isn't known, whatever the one here says",
      (e) => {
        e.lists("claude", "sonnet");
        e.moves({ works_on: "machine-1" });
      },
    ],
    [
      "while its bot has none to go on with",
      (e) => {
        e.moves({ agent: "opencode", model: null });
        e.lists("opencode", "acme/small");
      },
    ],
  ])("#7474: keeps a model %s", async (_, set) => {
    const e = left();
    e.own("gpt-y", "high");
    e.ranOn("codex", "gpt-y");
    e.moves();
    set(e);
    e.send();
    expect(await e.run()).toEqual(["gpt-y"]);
    expect(e.task()).toEqual({ model: "gpt-y", effort: "high" });
    expect(e.said()).toEqual([]);
  });

  it("#7474: keeps one that no list has and that never ran on another program", async () => {
    const e = left();
    e.ranOn("codex", "gpt-x");
    e.moves();
    e.lists("claude", "sonnet");
    e.own("typed-by-hand");
    e.send();
    expect(await e.run()).toEqual(["typed-by-hand"]);
    expect(e.said()).toEqual([]);
  });

  it("#7474: a message sent before the bot moved still runs on the program and model it was sent for", async () => {
    const e = left();
    e.own("gpt-y");
    e.ranOn("codex", "gpt-y");
    e.lists("claude", "sonnet");
    e.send();
    e.moves();
    expect(await e.run()).toEqual(["gpt-y"]);
    expect(e.said()).toEqual([]);
    e.send();
    expect(await e.run()).toEqual(["gpt-y", "sonnet"]);
    expect(e.said()).toEqual([SAID]);
  });
});
