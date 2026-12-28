// Settings › Computer use's setup card, opened while a task waits for the Mac (#6669): the way back is
// to that task. On a real engine with a scripted agent. The Mac and macOS's answers are stand-ins.
import type { BridgeCommand, ClawtrateBridge, MacPermissions } from "@clawtrate/core";
import type { ComputerAction } from "@clawtrate/engine";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { bot, engine, peer, stamp, until } from "../../engine-client/test/engine.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { takeLinkWords } from "../src/link-words.ts";
import { ComputerUsePage } from "../src/settings/ComputerUsePage.tsx";
import {
  act,
  bridgeFor,
  create,
  setUpRailWorld,
  textOf,
  waitUntil,
  type Renderer,
} from "./rail-harness.ts";

setUpRailWorld();
afterEach(() => void vi.unstubAllGlobals());

const PICTURE = { status: "picture", width: 160, height: 90, png: "AAAA" } as const;
const LOOK = {
  type: "tool",
  id: "look",
  tool: "computer",
  tell: true,
  input: { action: "screenshot" },
} as const;
const INVOICE = "Check the screen for the blue invoice";

/**
 * Finch's invoice task, allowed this Mac for its run, waits for Screen Recording, with Settings ›
 * Computer use and its setup card open. Finch's main chat has a yes to this Mac of its own.
 */
async function waiting() {
  let given: MacPermissions = { recording: false, accessibility: true };
  let pictures = 0;
  const perform = async ({ action }: ComputerAction) => {
    if (!given.recording) return { status: "recording" } as const;
    if (action !== "screenshot") return { status: "ready" } as const;
    pictures += 1;
    return PICTURE;
  };
  const { address } = await engine([[LOOK]], { computerHost: { perform, close() {} } });
  const me = await peer(address);
  const finch = await bot(me, "Finch");
  const main = await until(me.client, (state) =>
    state.tasksByBot[finch]?.find((task) => task.isMain),
  );
  const { key } = await me.apply({ type: "newTask", botId: finch, label: INVOICE });
  await me.apply({ type: "openSession", key });
  const task = () => me.client.state.tasksByBot[finch]?.find((each) => each.key === key);
  await me.apply({ type: "sendMessage", key, mode: "auto", attachmentIds: [], text: INVOICE });
  const consent = await until(me.client, () => {
    const asking = task()?.asking;
    return asking?.action?.computer === "consent" && asking;
  });
  await me.apply({
    ...{ type: "resolveApproval", key, approvalId: consent.requestId },
    ...{ decision: "allow-run", expiresInDays: null },
  } as BridgeCommand & { type: "resolveApproval" });
  await until(me.client, () => task()?.asking?.action?.computer === "recording");

  const focused = new Set<() => void>();
  vi.stubGlobal("window", {
    ...globalThis.window,
    addEventListener: (kind: string, hear: () => void) => kind === "focus" && focused.add(hear),
    removeEventListener: (_kind: string, hear: () => void) => focused.delete(hear),
  });
  const opened: string[][] = [];
  const pressed: BridgeCommand["type"][] = [];
  const real = bridgeFor(me);
  const bridge = {
    ...real,
    invoke: (command: BridgeCommand) => {
      pressed.push(command.type);
      return real.invoke(command);
    },
    macPermissions: { read: async () => given, open() {} },
  } as ClawtrateBridge;
  let tree!: Renderer;
  await act(async () => {
    tree = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(ComputerUsePage, {
          announce() {},
          openBot: (botId: string) => opened.push([botId]),
          openTask: (botId: string, taskKey: string) => opened.push([botId, taskKey]),
        }),
      }),
    );
  });
  const find = (testId: string) => tree.root.findAllByProps({ "data-testid": testId })[0]!;
  const press = (node: ReturnType<typeof find>) =>
    act(async () => (node.props.onClick as () => void)());
  await press(find("computer-use-set-up"));
  const step = () => find("computer-use-setup-try");
  return {
    ...{ me, finch, key, main, task, opened, pressed },
    pictures: () => pictures,
    said: () => tree.root.findAll((node) => typeof node.type === "string").map(textOf),
    /** The person turns Screen Recording on, and comes back to the window. */
    async give() {
      given = { recording: true, accessibility: true };
      await act(async () => {
        for (const hear of focused) hear();
      });
    },
    /** The one button of the card's second step. */
    async goOn() {
      const [button, ...more] = step().findAll((node) => node.type === "button");
      expect(more).toEqual([]);
      expect(button!.props.disabled).not.toBe(true);
      await press(button!);
    },
    messages: () =>
      Object.values(me.client.state.transcripts).flatMap((each) =>
        (each?.items ?? []).filter((item) => item.role === "user"),
      ).length,
  };
}
type Waiting = Awaited<ReturnType<typeof waiting>>;

/** It opened the invoice's task, put no words in either chat, and asked the engine for nothing. */
const wentBack = ({ me, finch, key, main, opened, pressed }: Waiting) => {
  expect(opened).toEqual([[finch, key]]);
  const { gatewayId } = me.client.state.connection;
  for (const each of [key, main.key]) expect(takeLinkWords(gatewayId, each)).toBeNull();
  expect(pressed).toEqual([]);
};

it("#6669: with its picture already back, the setup card returns to the task that waited, not to Main", async () => {
  const here = await waiting();
  await here.give();
  await waitUntil(() => here.pictures() === 1 && here.task()?.status !== "waiting", "the picture");
  await until(here.me.client, () => here.task()?.status !== "running");
  const named = here.said().some((words) => words.includes(INVOICE));
  await here.goOn();
  wentBack(here);
  expect(named).toBe(true);
  expect([here.pictures(), here.messages()]).toEqual([1, 1]);
  expect(here.task()?.mayUseMac).toBeUndefined();
});

it("#6669: while the task still waits, the setup card returns to it", async () => {
  const here = await waiting();
  await here.goOn();
  wentBack(here);
  expect(here.pictures()).toBe(0);
});

it("#6669: stopped while it waited, the task is still the way back, and no picture is taken later", async () => {
  const here = await waiting();
  await here.me.apply({ type: "stopMac", key: here.key, stamp: stamp(here.me.client) });
  await until(here.me.client, () => here.task()?.asking === undefined);
  await here.give();
  await here.goOn();
  wentBack(here);
  expect([here.pictures(), here.messages()]).toEqual([0, 1]);
});

it("#6669: once that task is deleted, the card offers the example in Main", async () => {
  const here = await waiting();
  await here.me.apply({ type: "stopMac", key: here.key, stamp: stamp(here.me.client) });
  await until(here.me.client, () => here.task()?.asking === undefined);
  await here.me.apply({
    ...{ type: "deleteTask", key: here.key, stamp: stamp(here.me.client) },
  } as never);
  await until(here.me.client, () => here.task() === undefined);
  await here.give();
  await here.goOn();
  expect(here.opened).toEqual([[here.finch]]);
  const { gatewayId } = here.me.client.state.connection;
  expect(takeLinkWords(gatewayId, here.main.key)?.onlyEmpty).toBe(true);
});
