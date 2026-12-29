// The message field's line while a question is open (#6723): words typed there answer it, so they go on
// in the run that asked, on what that run started with, whatever the bot or task was changed to since.
// The real composer on a real engine, held against what the scripted agent was given.
import { realpathSync } from "node:fs";
import { ScriptedAgent, type AgentModel, type ScriptStep } from "@clawtrate/agents";
import { createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { accountIdOf } from "../../engine-client/src/index.ts";
import { bot, engine, peer, stamp, until } from "../../engine-client/test/engine.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { Composer } from "../src/Composer.tsx";
import {
  act,
  bridgeFor,
  create,
  setUpRailWorld,
  storage,
  textOf,
  waitUntil,
  type Renderer,
} from "./rail-harness.ts";
import { onEngine } from "./send-identity.ts";

setUpRailWorld();
afterEach(() => storage.clear());

const LISTED: AgentModel[] = [
  { id: "gpt-a", name: "GPT A", isDefault: true, efforts: [], fast: true },
];
const ANSWER: ScriptStep[] = [{ type: "say", pieces: ["Done"] }];
const ASKS: ScriptStep[] = [
  { type: "ask", id: "q", kind: "question", prompt: "Which bed?" },
  ...ANSWER,
];
type On = { fast: boolean; on: "Codex" | "Work" };
const STANDARD: On = { fast: false, on: "Codex" };
const FAST: On = { fast: true, on: "Codex" };
const WORK: On = { fast: false, on: "Work" };
const WORK_NAME = "Codex\u00a0·\u00a0Work";
const OFF = "Turn off fast mode in this task from the next message";
const COSTS = "GPT A · Fast, costs more";
const CONTINUES = "Your answer continues this run";
const LATER = "Turn off from the next message";

/**
 * Finch's run, begun on `began`, that asked something, and the message field under it. With `several`,
 * a second subscription. With `silent`, an engine from before it said what a run is on.
 */
async function asked(began: On, { several = false, silent = false, models = LISTED } = {}) {
  const scripts = [ASKS, ANSWER, ANSWER];
  const agent = new ScriptedAgent({ turns: scripts });
  Object.assign(agent, { look: async () => ({ found: true, signedIn: true, models }) });
  const { address } = await engine([], { agents: new Map([["codex", agent]]) });
  const forget = (value: unknown): void => {
    if (typeof value !== "object" || value === null) return;
    if ("canSteer" in value || "turnId" in value)
      for (const each of ["subscriptionId", "fast"])
        delete (value as Record<string, unknown>)[each];
    for (const each of Object.values(value)) forget(each);
  };
  const me = await peer(address, silent ? { reshape: forget } : {});
  await until(me.client, (state) =>
    state.accounts.models.some((each) => each.id === models[0]!.id),
  );
  const finch = await bot(me, "Finch");
  let work = "";
  if (several) {
    const home = realpathSync(tempDir("next-run-"));
    const add = { agent: "codex", name: "Work", home };
    work = (await me.client.command("subscription.add", add)).made[0]!;
    await me.client.call("agents.look", { subscription: work });
  }
  const { key } = await me.apply({ type: "newTask", botId: finch, label: "Beds" });
  await me.apply({ type: "openSession", key });
  const row = () => me.client.state.tasksByBot[finch]?.find((each) => each.key === key);
  const bound = () =>
    me.client.state.accounts.bindings.find((each) => each.botId === finch)?.account;
  const { gatewayId } = me.client.state.connection;
  const said: string[] = [];
  const Here = () => {
    const state = useClawtrateState();
    return createElement(Composer, {
      ...{ key, taskKey: key, bot: state.bots.find((each) => each.id === finch)! },
      ...{ gateway: `engine:${gatewayId}`, gatewayId, transcript: state.transcripts[key] },
      ...{ connected: true, canAnswer: true, limits: null, notices: [], needsYou: null },
      ...{ notesHost: {} as HTMLElement, focusRef: { current: null } },
      onAnnounce: (words) => said.push(words),
      ...{ onNotice() {}, onReview() {}, onDismissNotice() {}, onClearNotices() {} },
    });
  };
  let tree!: Renderer;
  await act(() => {
    tree = create(
      createElement(BridgeProvider, { bridge: bridgeFor(me), children: onEngine(Here, gatewayId) }),
    );
  });
  const set = async ({ fast, on }: On) => {
    if ((row()?.fast?.mode ?? false) !== fast) {
      const task = { key, botId: finch, sessionId: key };
      const patch = { fastMode: fast };
      await me.apply({ type: "setTaskModel", task, stamp: stamp(me.client), patch });
    }
    const account = accountIdOf({ agent: "codex", id: on === "Work" ? work : "codex" });
    if (bound() !== account)
      await me.apply({
        ...{ type: "changeBotAccount", botId: finch, account, provider: "codex" },
        ...{ model: "", effort: null, stamp: stamp(me.client) },
      });
    await act(() =>
      until(me.client, () => row()?.fast?.mode === fast && bound() === account).then(() => {}),
    );
  };
  const turns = () => me.client.record(key)?.turns ?? [];
  await set(began);
  await me.apply({ type: "sendMessage", key, text: "Start", mode: "auto", attachmentIds: [] });
  await act(() =>
    until(me.client, (state) => state.transcripts[key]?.runs[0]?.pendingCards.length).then(
      () => {},
    ),
  );
  // Another subscription opens a session of its own, which plays these from the first.
  scripts[0] = ANSWER;
  const found = () =>
    tree.root.findAll(
      ({ type, props }) => typeof type === "string" && props["data-testid"] === "next-run",
    )[0];
  const button = (name: string) =>
    tree.root.findAll(({ type, props }) => type === "button" && props["aria-label"] === name)[0];
  return {
    ...{ me, agent, set, said, button },
    line: () => (found() === undefined ? "" : textOf(found()!)),
    writes: () =>
      me.sockets
        .flatMap((each) => each.sent)
        .filter((each) => /^(task|bot|turn|queued|request)\./.test(String(each.kind)))
        .map((each) => [each.kind, each.payload]),
    /** The run stops, its question still open. */
    async stop() {
      await me.client.stopTurn(key, turns()[0]!.id);
      await act(() => waitUntil(() => turns()[0]!.status === "stopped", "it to stop"));
    },
    /** Sends `text` from the field, and gives what the agent had the turn it went to on. */
    async send(text: string): Promise<On & { runs: number }> {
      const field = tree.root.findAllByProps({ "data-testid": "composer-input" })[0]!;
      await act(() =>
        (field.props.onChange as (event: object) => void)({
          target: { value: text, selectionStart: text.length },
        }),
      );
      const send = tree.root.findAllByProps({ "data-testid": "send" })[0]!;
      const answers = turns().at(-1)!.status === "running";
      const nth = turns().length - (answers ? 1 : 0);
      await act(async () => (send.props.onClick as (event: object) => void)({ detail: 0 }));
      await act(() => waitUntil(() => turns()[nth]?.status === "finished", `${text} to be done`));
      const { runs } = { runs: agent.started.length };
      // Which one it ran on, by the folder its session was opened in: also where the engine says none.
      const on = agent.opened.at(-1)!.home === undefined ? "Codex" : "Work";
      return { fast: agent.started[nth]!.choice?.fast === true, on, runs };
    },
  };
}

it("#6723: Fast turned on while a question is open: the answer costs nothing more, and only the next message does", async () => {
  const at = await asked(STANDARD);
  await at.set(FAST);
  expect(at.line()).toBe(`${CONTINUES}From the next message: ${COSTS}${LATER}`);
  expect(await at.send("The north one")).toEqual({ ...STANDARD, runs: 1 });
  // Answered, the field is for a new message again.
  expect(at.line()).toBe(`${COSTS}Turn off`);
  expect(await at.send("And the pots")).toEqual({ ...FAST, runs: 2 });
});

it("#6723: Fast turned off while a question is open: the answer still costs more, and the next message doesn't", async () => {
  const at = await asked(FAST);
  await at.set(STANDARD);
  expect(at.line()).toBe(`${CONTINUES} · Fast, costs moreFrom the next message: the usual speed`);
  expect(at.button(OFF)).toBeUndefined();
  expect(await at.send("The north one")).toEqual({ ...FAST, runs: 1 });
  expect(at.line()).toBe("");
  expect(await at.send("And the pots")).toEqual({ ...STANDARD, runs: 2 });
});

it.each([
  ["another subscription", STANDARD, WORK, "Codex", WORK_NAME],
  ["the first subscription again", WORK, STANDARD, WORK_NAME, "Codex"],
])(
  "#6723: %s while a question is open: the line names the one the answer goes on with, and the next message's",
  async (_, began, now, on, next) => {
    const at = await asked(began, { several: true });
    await at.set(now);
    expect(at.line()).toBe(`${CONTINUES}Runs on ${on}From the next message:Runs on ${next}`);
    expect(await at.send("The north one")).toEqual({ ...began, runs: 1 });
    expect(await at.send("And the pots")).toEqual({ ...now, runs: 2 });
  },
);

it("#6723: nothing changed while a question is open: what both run on is said once", async () => {
  const on = { fast: true, on: "Work" } as const;
  const at = await asked(on, { several: true });
  expect(at.line()).toBe(`${CONTINUES} · Fast, costs more${LATER}Runs on ${WORK_NAME}`);
  expect(await at.send("The north one")).toEqual({ ...on, runs: 1 });
});

it("#6723: an engine from before it said what a run is on: the line says it isn't known, and claims no cost for the answer", async () => {
  const at = await asked(FAST, { several: true, silent: true });
  await at.set(WORK);
  expect(at.line()).toBe(
    `${CONTINUES} at the speed and on the subscription it started with` +
      `From the next message:Runs on ${WORK_NAME}`,
  );
  expect(await at.send("The north one")).toEqual({ ...FAST, runs: 1 });
});

it("#6723: a standard run on the only subscription needs no line beside its question", async () => {
  const at = await asked(STANDARD);
  expect(at.line()).toBe("");
  expect(await at.send("The north one")).toEqual({ ...STANDARD, runs: 1 });
});

it("#6723: Turn off while a question is open holds from the next message, and the open run goes on fast", async () => {
  const at = await asked(FAST);
  expect(at.line()).toBe(`${CONTINUES} · Fast, costs more${LATER}`);
  const before = at.writes().length;
  await act(async () => (at.button(OFF)!.props.onClick as (event: object) => void)({ detail: 1 }));
  await act(() => waitUntil(() => at.button(OFF) === undefined, "Fast to go"));
  expect(at.writes().slice(before)).toEqual([
    ["task.model.set", { taskId: expect.any(String), fast: false }],
  ]);
  expect(at.said).toEqual(["Fast mode off in this task from the next message"]);
  expect(at.line()).toBe(`${CONTINUES} · Fast, costs moreFrom the next message: the usual speed`);
  expect(await at.send("The north one")).toEqual({ ...FAST, runs: 1 });
  expect(await at.send("And the pots")).toEqual({ ...STANDARD, runs: 2 });
});

it("#6723: once the run that asked was stopped, an answer starts a run of its own, on what the line says of new messages", async () => {
  const at = await asked(STANDARD, { several: true });
  await at.set({ fast: true, on: "Work" });
  await at.stop();
  expect(at.line()).toBe(`${COSTS}Turn offRuns on ${WORK_NAME}`);
  expect(await at.send("The north one")).toEqual({ fast: true, on: "Work", runs: 2 });
});
