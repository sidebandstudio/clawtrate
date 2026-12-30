// #6567: whose model a new task, a routine's run and a chat's next turn run on, by what the
// scripted agent was started with, against a real engine in this process.
import type { AgentLook, AgentModel, ScriptStep } from "@clawtrate/agents";
import type { NewRoutine } from "@clawtrate/core";
import { expect, it } from "vitest";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

const LISTED: AgentModel[] = [
  { id: "gpt-a", name: "GPT A", isDefault: true, efforts: [], fast: false },
  { id: "gpt-b", name: "GPT B", isDefault: false, efforts: [], fast: false },
];
const look = async (): Promise<AgentLook> => ({ found: true, signedIn: true, models: LISTED });
const DONE: ScriptStep[] = [{ type: "say", pieces: ["Done."] }];

const routine = (botId: string, target: "isolated" | "other"): NewRoutine => ({
  ...{ botId, name: `Look ${target}`, text: "Look at the garden beds.", target, delivery: "none" },
  schedule: { kind: "every", everyMs: 3_600_000, expr: null, tz: null, at: null, name: null },
});

async function add(me: Peer, botId: string, target: "isolated" | "other") {
  const made = await me.apply({
    ...{ type: "createRoutine", input: routine(botId, target), key: target },
    stamp: stamp(me.client),
  });
  if (made.status !== "saved") throw new Error("not saved");
  return made.routine.id;
}

/** Runs `id` now, and resolves with the task it ran in once that turn has ended. */
async function run(me: Peer, id: string, ended: number) {
  const { listedOn } = me.client.state.routines;
  await me.apply({ type: "runRoutineNow", id, listedOn, stamp: stamp(me.client) });
  return until(me.client, ({ routines }) => {
    const now = routines.routines.find((each) => each.id === id);
    return now?.runningAt === null && now.lastRunAt !== null && now.lastRunAt >= ended && now;
  });
}

const updates = (me: Peer) =>
  me.sockets
    .flatMap((socket) => socket.sent)
    .filter((frame) => frame.kind === "bot.update")
    .map((frame) => frame.payload);

it("#6567: a new task and a routine's new task run on the bot's model, and a model chosen in a chat stays in that chat until it is given to the bot, once", async () => {
  const { address, agent } = await engine([DONE], { look });
  const me = await peer(address);
  const botId = await bot(me);
  const choose = (model: string) =>
    me.apply({ type: "setBotModel", botId, model, effort: null, stamp: stamp(me.client) });
  await choose("gpt-a");
  await until(me.client, () => me.client.bot(botId)?.model === "gpt-a");
  const ran = () => agent.started.map((each) => each.choice?.model);

  const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: "Garden" });
  await until(me.client, () => agent.started.length === 1);
  const id = await add(me, botId, "isolated");
  await run(me, id, 0);
  expect(ran()).toEqual(["gpt-a", "gpt-a"]);

  const before = updates(me).length;
  const task = { key, botId, sessionId: key };
  const patch = { model: "codex/gpt-b" };
  await me.apply({ type: "setTaskModel", task, stamp: stamp(me.client), patch });
  await until(me.client, ({ tasksByBot }) =>
    tasksByBot[botId]?.some((each) => each.modelOverride === "codex/gpt-b"),
  );
  // The chat's alone: neither the bot nor its next task has it.
  expect(me.client.bot(botId)?.model).toBe("gpt-a");
  expect(updates(me)).toHaveLength(before);
  await me.apply({ type: "createTask", botId, text: "Next", label: "Beds" });
  await until(me.client, () => agent.started.length === 3);
  expect(ran()[2]).toBe("gpt-a");

  await choose("gpt-b");
  expect(updates(me).slice(before)).toEqual([{ botId, model: "gpt-b" }]);
  await me.apply({ type: "createTask", botId, text: "After", label: "Shed" });
  await until(me.client, () => agent.started.length === 4);
  await run(me, id, 1);
  expect(ran().slice(3)).toEqual(["gpt-b", "gpt-b"]);
});

it("#6567: a routine that keeps one task runs on that task's own model, also after the engine starts again on the same record", async () => {
  const first = await engine([DONE], { look });
  const me = await peer(first.address);
  const botId = await bot(me);
  const id = await add(me, botId, "other");
  const { sharedSessionKey: key } = await run(me, id, 0);
  if (key === undefined) throw new Error("the routine keeps no task");
  const patch = { model: "codex/gpt-b" };
  const task = { key, botId, sessionId: key };
  await me.apply({ type: "setTaskModel", task, stamp: stamp(me.client), patch });
  await first.close();

  const { address, agent } = await engine([DONE], { look, home: first.home });
  const again = await peer(address);
  await until(again.client, (state) => state.routines.status === "loaded");
  await run(again, id, 1);
  expect(again.client.bot(botId)?.model).not.toBe("gpt-b");
  expect(agent.started.map((each) => each.choice?.model)).toEqual(["gpt-b"]);
});
