// A menu that is open while what it is about changes keeps its rows in their places (#7287):
// a chat's, a bot's and a routine's own menu on a real engine.
import { createElement } from "react";
import { expect, it, vi } from "vitest";
import { bot, engine, peer, until, type Peer } from "../../engine-client/test/engine.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { ROUTINES_HOME, RoutinesView } from "../src/routines/RoutinesView.tsx";
import {
  act,
  botRow,
  bridgeFor,
  create,
  drawRail,
  pressBot,
  setUpRailWorld,
  taskBlock,
  textOf,
  waitUntil,
  type Instance,
  type Renderer,
} from "./rail-harness.ts";

setUpRailWorld();

const rect = { left: 0, right: 200, top: 0, bottom: 30, width: 200, height: 30 };
const focus = vi.fn();
const currentTarget = { getBoundingClientRect: () => rect, closest: () => null, focus };
const at = { currentTarget, clientX: 1, clientY: 1, preventDefault() {}, stopPropagation() {} };
const menuRows = (tree: Renderer) =>
  tree.root.findAll(({ type, props }) => type === "button" && props.role === "menuitem");
const over = (row: Instance) => row.props["aria-disabled"] === true;
const names = (tree: Renderer) => menuRows(tree).map(textOf);
const press = (row: Instance) => act(async () => (row.props.onClick as () => void)());
const rightClick = (row: Instance) =>
  act(async () => (row.props.onContextMenu as (event: unknown) => void)(at));
const task = async (me: Peer, botId: string) =>
  (await me.apply({ type: "newTask", botId, label: "Beds" })).key;

/** Ada, and a chat of hers whose run waits on a question, in the rail. */
async function atWork() {
  const asks = { type: "ask", id: "q", kind: "question", prompt: "Which bed?" } as const;
  const { address } = await engine([[asks]]);
  const me = await peer(address);
  const ada = await bot(me, "Ada");
  const key = await task(me, ada);
  await me.apply({ type: "openSession", key });
  await me.apply({ type: "sendMessage", key, mode: "auto", attachmentIds: [], text: "Go." });
  const run = await until(me.client, (state) => {
    const [first] = state.transcripts[key]?.runs ?? [];
    const row = state.tasksByBot[ada]?.find((each) => each.key === key);
    return first?.state === "waiting" && row?.status === "waiting" && first;
  });
  const tree = await drawRail(me);
  await pressBot(tree, ada);
  const row = () => taskBlock(tree)!.findAllByProps({ "data-testid": "task", "data-key": key })[0];
  return { me, ada, key, run, tree, row };
}

it("#7287: a run that ends under a chat's menu never puts Settle where Stop and settle… was", async () => {
  const { me, key, run, tree, row } = await atWork();
  await rightClick(row()!);
  const before = names(tree);
  const index = before.findIndex((name) => name.startsWith("Stop and settle…"));
  expect(index).toBeGreaterThan(-1);
  await me.apply({ type: "stopRun", key, runId: run.id });
  await waitUntil(() => over(menuRows(tree)[index]!), "the row over");
  expect(names(tree)).toEqual(before);
  // The rows that hold for the chat whatever it does still do.
  expect(menuRows(tree).filter(over)).toHaveLength(1);
  await press(menuRows(tree)[index]!);
  expect(menuRows(tree)).toHaveLength(0);
  expect(row()).toBeDefined();
  expect(tree.root.findAllByProps({ "data-testid": "rail-notice" })).toHaveLength(0);
  // Opened again, it says what it does now.
  await rightClick(row()!);
  expect(names(tree)[index]).toMatch(/^Settle/);
  expect(menuRows(tree).filter(over)).toHaveLength(0);
  await act(async () => tree.unmount());
});

it("#7287: a bot's menu keeps each row in its place when its one chat becomes two", async () => {
  const { me, ada, tree } = await atWork();
  await rightClick(botRow(tree, ada)!);
  const before = names(tree);
  // It has one chat, whose rows its menu shows.
  const its = ["Rename task…", "Settle task", "Delete task…"];
  expect(its.filter((name) => !before.some((each) => each.startsWith(name)))).toEqual([]);
  const known = me.client.state.tasksByBot[ada]!.length;
  await act(async () => {
    await task(me, ada);
    await until(me.client, (state) => state.tasksByBot[ada]!.length > known);
  });
  expect(names(tree)).toEqual(before);
  const isOver = (name: string) =>
    over(menuRows(tree)[before.findIndex((each) => each.startsWith(name))]!);
  // What was for its one chat is over, and what is for the bot isn't.
  expect(["Hide from sidebar", "Pin"].map(isOver)).toEqual([false, false]);
  expect(its.map(isOver)).toEqual([true, true, true]);
  await act(async () => tree.unmount());
});

it("#7287: a routine never puts Delete or Resume where Pause was when the menu opened", async () => {
  const { address, clock } = await engine([]);
  clock.step(Date.now() - clock.now());
  const me = await peer(address);
  const ada = await bot(me, "Ada");
  const { made } = await me.client.command("checkin.create", {
    ...{ botId: ada, name: "Beds", text: "Check the beds.", target: "new-task" },
    schedule: { kind: "every", ms: 3_600_000, anchor: clock.now() + 3_600_000 },
  });
  const id = made[0]!;
  const listed = () => me.client.state.routines.routines.find((routine) => routine.id === id);
  await until(me.client, () => listed()?.enabled);
  const Page = ({ narrow }: { narrow: boolean }) =>
    createElement(RoutinesView, {
      state: useClawtrateState(),
      nav: { ...ROUTINES_HOME, routine: id },
      ...{ owner: me.client.state.connection.gatewayId, narrow, phone: false },
      ...{ onNav: () => {}, onClose: () => {}, onOpenTask: () => {} },
      reading: { shown: true, kept: new Set<string>(), read: () => {} },
    });
  const bridge = bridgeFor(me);
  const draw = (narrow: boolean) =>
    createElement(BridgeProvider, { bridge, children: createElement(Page, { narrow }) });
  let tree!: Renderer;
  await act(async () => {
    tree = create(draw(true));
  });
  const more = () =>
    tree.root
      .findAllByProps({ "data-testid": "routine-actions" })
      .flatMap((actions) => actions.findAllByProps({ "aria-label": "More" }))[0];
  await waitUntil(() => more() !== undefined, "its actions");
  await act(async () => (more()!.props.onClick as (event: unknown) => void)(at));
  const before = names(tree);
  expect(before[0]).toBe("Pause");
  // In a wider window only Delete would be left, in the place of Pause.
  await act(async () => tree.update(draw(false)));
  expect(names(tree)).toEqual(before);
  expect(menuRows(tree).map(over)).toEqual([true, true, false]);
  focus.mockClear();
  await press(menuRows(tree)[0]!);
  expect(listed()?.enabled).toBe(true);
  expect(menuRows(tree)).toHaveLength(0);
  expect(focus).toHaveBeenCalledTimes(1);
  await act(async () => tree.update(draw(true)));
  await act(async () => (more()!.props.onClick as (event: unknown) => void)(at));
  // An actual edit closes the whole menu on this version of the page.
  await act(async () => {
    await me.client.command("checkin.disable", { checkInId: id });
    await until(me.client, () => listed()?.enabled === false);
  });
  expect(menuRows(tree)).toHaveLength(0);
  await act(async () => tree.unmount());
});
