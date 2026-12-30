// What a run began on, as the engine says it while the run goes on (#6723): a real engine in this
// process with a scripted agent.
import { realpathSync } from "node:fs";
import { ScriptedAgent, type AgentModel, type ScriptStep } from "@clawtrate/agents";
import { expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

const LISTED: AgentModel[] = [
  { id: "gpt-a", name: "GPT A", isDefault: true, efforts: [], fast: true },
  { id: "gpt-b", name: "GPT B", isDefault: false, efforts: [], fast: false },
];
const ASKS: ScriptStep[] = [{ type: "ask", id: "q", kind: "question", prompt: "Which bed?" }];

/** Finch's task, its Fast and model as given, with a run of it that waits on a question. */
async function run(fast: boolean, model = "gpt-a") {
  const agent = new ScriptedAgent({ turns: [ASKS, ASKS] });
  Object.assign(agent, { look: async () => ({ found: true, signedIn: true, models: LISTED }) });
  const { address } = await engine([], { agents: new Map([["codex", agent]]) });
  const me = await peer(address);
  await until(me.client, (state) => state.accounts.models.some((each) => each.id === "gpt-b"));
  const finch = await bot(me, "Finch");
  const { key } = await me.apply({ type: "newTask", botId: finch, label: "Beds" });
  await me.apply({ type: "openSession", key });
  const task = { key, botId: finch, sessionId: key };
  const row = (of: Peer = me) =>
    of.client.state.tasksByBot[finch]?.find((each) => each.key === key);
  const patch = { fastMode: fast, model: `codex/${model}` };
  await me.apply({ type: "setTaskModel", task, stamp: stamp(me.client), patch });
  await me.apply({ type: "sendMessage", key, text: "Start", mode: "auto", attachmentIds: [] });
  const began = (of: Peer = me) =>
    until(of.client, (state) => {
      const first = state.transcripts[key]?.runs[0];
      return first?.pendingCards.length ? state.transcripts[key]?.running : undefined;
    });
  await began();
  return { address, agent, me, key, finch, row, began };
}

it.each([
  ["asked for and offered", true, "gpt-a", true],
  ["asked for on a model that can't", true, "gpt-b", false],
  ["not asked for", false, "gpt-a", false],
])(
  "#6723: a run says it runs fast only where its agent was asked to: %s",
  async (_, asks, model, fast) => {
    const at = await run(asks, model);
    expect(at.agent.started[0]!.choice?.fast).toBe(fast);
    const on = await at.began();
    expect(on).toMatchObject({ subscription: "codex", fast });
    // The same read afresh, by a device that wasn't there as it began.
    const later = await peer(at.address);
    await until(later.client, () => at.row(later));
    await later.apply({ type: "openSession", key: at.key });
    expect(await at.began(later)).toEqual(on);
  },
);

it("#6723: a run that ended says none of it", async () => {
  const at = await run(true);
  const transcript = () => at.me.client.state.transcripts[at.key]!;
  const question = transcript().questions[0]!;
  const answers = { [question.questions[0]!.id]: ["North"] };
  await at.me.apply({ type: "answerQuestion", key: at.key, questionId: question.id, answers });
  await until(at.me.client, () => transcript().runs[0]?.state === "completed");
  expect(transcript()).not.toHaveProperty("running");
});

it("#6723: a routine's run says what it began on itself, also once its bot was moved and changed", async () => {
  const at = await run(false);
  const { client } = at.me;
  const home = realpathSync(tempDir("run-started-"));
  const added = await client.command("subscription.add", { agent: "codex", name: "Work", home });
  await client.call("agents.look", { subscription: added.made[0]! });
  const change = (to: { subscription: string; fast: boolean }) =>
    client.command("bot.update", { botId: at.finch, ...to });
  await change({ subscription: added.made[0]!, fast: true });
  const before = new Set(at.me.client.state.tasksByBot[at.finch]!.map(({ key }) => key));
  const { made } = await client.command("checkin.create", {
    ...{ botId: at.finch, name: "Rounds", text: "Walk round the beds.", target: "one-task" },
    schedule: { kind: "every", ms: 86_400_000, anchor: 86_400_000 },
  });
  await client.command("checkin.run", { checkInId: made[0] });
  const chat = await until(client, (state) =>
    state.tasksByBot[at.finch]!.find(({ key }) => !before.has(key)),
  );
  await at.me.apply({ type: "openSession", key: chat.key });
  const began = () =>
    until(client, (state) => {
      const first = state.transcripts[chat.key]?.runs[0];
      return first?.pendingCards.length ? state.transcripts[chat.key]?.running : undefined;
    });
  const on = await began();
  expect(on).toMatchObject({ subscription: added.made[0], fast: true });
  expect(at.agent.opened.at(-1)!.home).toBe(home);
  expect(at.agent.started.at(-1)!.choice?.fast).toBe(true);
  await change({ subscription: "codex", fast: false });
  await until(client, () => client.bot(at.finch)?.fast === false);
  expect(await began()).toEqual(on);
});
