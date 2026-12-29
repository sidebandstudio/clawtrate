// What the next message runs on, in the message field (#6723): Fast and its cost while it is on, one
// press that turns it off, and the subscription where there are several. The real composer on a real
// engine, each held against what the scripted agent was given.
import { realpathSync } from "node:fs";
import type { AgentLook, AgentModel, LookInput } from "@clawtrate/agents";
import type { BridgeCommand, ClawtrateBridge } from "@clawtrate/core";
import { createElement, useState } from "react";
import { afterEach, expect, it } from "vitest";
import { accountIdOf } from "../../engine-client/src/index.ts";
import { bot, engine, peer, stamp, until } from "../../engine-client/test/engine.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { Composer } from "../src/Composer.tsx";
import { writeDraftHandTo } from "../src/hand-to.ts";
import { nextRun } from "../src/NextRun.tsx";
import { keptModelChanges } from "../src/task-model.ts";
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
  { id: "gpt-b", name: "GPT B", isDefault: false, efforts: [], fast: false },
];
const FAST = "Fast, costs more";
const OFF = "Turn off fast mode in this task from the next message";

/** Finch, with two tasks that each ran once, and the message field of the one shown. */
async function chat({ refuses = null as Promise<void> | null } = {}) {
  const says = Array.from({ length: 6 }, () => [{ type: "say", pieces: ["Done"] }] as const);
  const { address, agent } = await engine(says, {
    look: async (_: LookInput): Promise<AgentLook> => ({
      ...{ found: true, signedIn: true, models: LISTED },
    }),
  });
  const me = await peer(address);
  await until(me.client, (state) => state.accounts.models.some((each) => each.id === "gpt-b"));
  const finch = await bot(me, "Finch");
  const task = async (label: string) => {
    const { key } = await me.apply({ type: "createTask", botId: finch, text: "Hi", label });
    await me.apply({ type: "openSession", key });
    await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
    return key;
  };
  const [beds, roses] = [await task("Beds"), await task("Roses")];
  const [notices, said]: [string[], string[]] = [[], []];
  const real = bridgeFor(me);
  const bridge = {
    ...real,
    invoke: async (command: BridgeCommand) => {
      if (refuses && command.type === "setTaskModel") {
        await refuses;
        throw new Error("The engine is busy.");
      }
      return real.invoke(command);
    },
  } as ClawtrateBridge;
  const { gatewayId } = me.client.state.connection;
  let show!: (key: string) => void;
  let shown = beds;
  const Here = () => {
    const state = useClawtrateState();
    const [key, setKey] = useState(beds);
    show = setKey;
    shown = key;
    return createElement(Composer, {
      ...{ key, taskKey: key, bot: state.bots.find((each) => each.id === finch)! },
      ...{ gateway: `engine:${gatewayId}`, gatewayId, transcript: state.transcripts[key] },
      ...{ connected: true, canAnswer: true, limits: null, notices: [], needsYou: null },
      ...{ notesHost: {} as HTMLElement, focusRef: { current: null } },
      onNotice: ({ title, reason }) => notices.push(`${title} ${reason}`),
      onAnnounce: (words) => said.push(words),
      ...{ onReview() {}, onDismissNotice() {}, onClearNotices() {} },
    });
  };
  let tree!: Renderer;
  await act(() => {
    tree = create(createElement(BridgeProvider, { bridge, children: onEngine(Here, gatewayId) }));
  });
  const button = (name: string) =>
    tree.root.findAll(({ type, props }) => type === "button" && props["aria-label"] === name)[0];
  const line = () =>
    tree.root.findAll(
      ({ type, props }) => typeof type === "string" && props["data-testid"] === "next-run",
    )[0];
  const row = (key: string) =>
    me.client.state.tasksByBot[finch]!.find((each) => each.key === key)!.fast?.mode;
  return {
    ...{ me, agent, finch, beds, roses, notices, said, button },
    home: (key: string) => `engine:${gatewayId}|${key}`,
    /** The line's words, "" where there is none. */
    line: () => (line() === undefined ? "" : textOf(line()!)),
    open: (key: string) => act(() => show(key)),
    draw: () => act(() => {}),
    async setBot(on: boolean) {
      await me.apply({ type: "setBotFastMode", botId: finch, on, stamp: stamp(me.client) });
      await act(() => until(me.client, () => me.client.bot(finch)?.fast === on).then(() => {}));
    },
    async setTask(key: string, on: boolean) {
      const target = { key, botId: finch, sessionId: key };
      const patch = { fastMode: on };
      await me.apply({ type: "setTaskModel", task: target, stamp: stamp(me.client), patch });
      await act(() => until(me.client, () => row(key) === on).then(() => {}));
    },
    press: (name: string) =>
      act(async () => {
        const { onClick } = button(name)!.props as { onClick(event: object): void };
        // Twice, as a double click: it is turned off once.
        onClick({ detail: 1 });
        onClick({ detail: 2 });
      }),
    /** Sends from the field, and gives the choice the agent got with it. */
    async send() {
      const before = agent.started.length;
      const field = tree.root.findAllByProps({ "data-testid": "composer-input" })[0]!;
      await act(() =>
        (field.props.onChange as (event: object) => void)({
          target: { value: "Water them", selectionStart: 10 },
        }),
      );
      const send = tree.root.findAllByProps({ "data-testid": "send" })[0]!;
      await act(async () => (send.props.onClick as (event: object) => void)({ detail: 0 }));
      await waitUntil(() => agent.started.length > before, "the turn");
      await act(() =>
        until(me.client, (state) =>
          state.transcripts[shown]!.runs.every((run) => run.state === "completed"),
        ).then(() => {}),
      );
      return agent.started.at(-1)!.choice?.fast === true;
    },
  };
}

it("#6723: Fast and its cost stay by the model while they are on, for the bot's default and a task's own, and come back with each task", async () => {
  const here = await chat();
  expect(here.line()).toBe("");
  expect(await here.send()).toBe(false);

  // The bot's default reaches both; a task's own goes over it.
  await here.setBot(true);
  expect(here.line()).toContain("GPT A");
  expect(here.line()).toContain(FAST);
  expect(await here.send()).toBe(true);
  await here.setTask(here.roses, false);
  await here.open(here.roses);
  expect(here.line()).toBe("");
  expect(await here.send()).toBe(false);
  await here.open(here.beds);
  expect(here.line()).toContain(FAST);

  // The other way round.
  await here.setBot(false);
  expect(here.line()).toBe("");
  await here.setTask(here.roses, true);
  await here.open(here.roses);
  expect(here.line()).toContain(FAST);
  expect(await here.send()).toBe(true);
  await here.open(here.beds);
  expect(here.line()).toBe("");
  expect(await here.send()).toBe(false);
  // One subscription needs no name.
  await here.setTask(here.beds, true);
  expect(here.line()).not.toContain("Runs on");
});

it("#6723: one press turns Fast off for this task alone, and its next message runs without it", async () => {
  const here = await chat();
  await here.setBot(true);
  const sent = () =>
    here.me.sockets.flatMap((each) => each.sent).filter((each) => each.kind === "task.model.set");
  await here.press(OFF);
  await waitUntil(() => here.line() === "", "the line to go");
  expect(sent().map((each) => each.payload)).toEqual([{ taskId: here.beds, fast: false }]);
  expect(here.said).toEqual(["Fast mode off in this task from the next message"]);
  expect(await here.send()).toBe(false);
  // The bot's own default, and its other task, are as they were.
  expect(here.me.client.bot(here.finch)?.fast).toBe(true);
  await here.open(here.roses);
  expect(here.line()).toContain(FAST);
  expect(await here.send()).toBe(true);
  await here.open(here.beds);
  expect(here.line()).toBe("");
  expect(here.notices).toEqual([]);
});

it("#6723: where Fast couldn't be turned off the field says so and goes on showing it", async () => {
  const here = await chat({ refuses: Promise.resolve() });
  await here.setTask(here.beds, true);
  await here.press(OFF);
  await waitUntil(() => here.notices.length > 0, "why");
  expect(here.notices).toEqual(["Couldn't turn off fast mode. The engine is busy."]);
  expect(here.line()).toContain(FAST);
  expect(here.button(OFF)!.props["aria-disabled"]).toBeUndefined();
  expect(await here.send()).toBe(true);
});

it("#6723: a press that fails after its chat was left says so in that chat, and never over the next", async () => {
  let refuse = () => {};
  const here = await chat({ refuses: new Promise<void>((resolve) => (refuse = resolve)) });
  await here.setTask(here.beds, true);
  await here.press(OFF);
  expect(here.button(OFF)!.props["aria-disabled"]).toBe(true);
  await here.open(here.roses);
  const line = () => keptModelChanges().filter(({ target }) => target.key === here.beds);
  await act(async () => refuse());
  await waitUntil(() => line().length > 0, "its line");
  expect(line().map(({ text }) => text)).toEqual([
    "Couldn't change fast mode: The engine is busy.",
  ]);
  expect([here.notices, here.said]).toEqual([[], []]);
});

it("#6723: Fast left on for a model that can't run fast says nothing of a cost", async () => {
  const here = await chat();
  await here.setTask(here.beds, true);
  const { me, finch, beds } = here;
  const task = { key: beds, botId: finch, sessionId: beds };
  const patch = { model: "codex/gpt-b" };
  await me.apply({ type: "setTaskModel", task, stamp: stamp(me.client), patch });
  await waitUntil(() => here.line() === "", "the line to go");
  expect(await here.send()).toBe(false);
});

it("#6723: with several subscriptions the field names the one the next message runs on, after a move too", async () => {
  const here = await chat();
  const { me, agent, finch } = here;
  const home = realpathSync(tempDir("next-run-"));
  const { made } = await me.client.command("subscription.add", {
    ...{ agent: "codex", name: "Work", home },
  });
  const work = accountIdOf({ agent: "codex", id: made[0]! });
  await waitUntil(() => here.line() !== "", "the subscription");
  expect(here.line()).toBe("Runs on Codex");
  await here.send();
  expect(agent.opened.at(-1)!.home).not.toBe(home);

  await me.apply({
    ...{ type: "changeBotAccount", botId: finch, account: work, provider: "codex" },
    ...{ model: "", effort: null, stamp: stamp(me.client) },
  });
  await waitUntil(() => here.line().includes("Work"), "the move");
  expect(here.line()).toBe("Runs on Codex\u00a0·\u00a0Work");
  await here.send();
  expect(agent.opened.at(-1)!.home).toBe(home);
  await here.open(here.roses);
  expect(here.line()).toBe("Runs on Codex\u00a0·\u00a0Work");
  await here.setBot(true);
  expect(here.line()).toContain(FAST);
  expect(here.line()).toContain("Runs on Codex\u00a0·\u00a0Work");
});

it("#6723: an account the engine keeps no subscription for is never named", async () => {
  const { me, finch } = await chat();
  await me.client.command("subscription.add", {
    ...{ agent: "codex", name: "Work", home: realpathSync(tempDir("next-run-")) },
  });
  await until(me.client, (state) => state.accounts.accounts.some(({ label }) => label === "Work"));
  const now = me.client.state;
  const its = now.bots.find(({ id }) => id === finch)!;
  expect(nextRun(now, its, undefined).subscription).toBe("Codex");
  const without = now.accounts.accounts.map(({ subscription: _, ...account }) => account);
  const accounts = { ...now.accounts, accounts: without };
  expect(nextRun({ ...now, accounts }, its, undefined).subscription).toBeNull();
});

it("#6723: a message for another bot shows what that bot runs on, with nothing here to turn off", async () => {
  const here = await chat();
  const { me, finch, beds } = here;
  const wren = await bot(me, "Wren");
  await here.setTask(beds, true);
  await here.open(here.roses);
  writeDraftHandTo(here.home(beds), { botId: wren, name: "Wren", insert: "@Wren" });
  await here.open(beds);
  expect(here.line()).toBe("");
  await me.apply({ type: "setBotFastMode", botId: wren, on: true, stamp: stamp(me.client) });
  await waitUntil(() => here.line().includes(FAST), "Wren's own");
  expect(here.button(OFF)).toBeUndefined();
  expect(me.client.bot(finch)?.fast).toBe(false);
});
