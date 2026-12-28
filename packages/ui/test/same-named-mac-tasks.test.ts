// Settings › Computer use with tasks of the same title that each have a yes to the Mac (#6661): which
// is which, a look at the chat first, and Remove for that one alone. On a real engine with a scripted
// agent. The Mac is a stand-in.
import type { BridgeCommand, ClawtrateBridge } from "@clawtrate/core";
import { createElement } from "react";
import { expect, it } from "vitest";
import { bot, engine, peer, stamp, until } from "../../engine-client/test/engine.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { ComputerUsePage } from "../src/settings/ComputerUsePage.tsx";
import { act, bridgeFor, create, setUpRailWorld, waitUntil } from "./rail-harness.ts";

setUpRailWorld();

/** One look at the Mac a turn. No task here has more turns. */
const LOOKS = ["first", "second", "third"].map(
  (id) =>
    [{ type: "tool", id, tool: "computer", tell: true, input: { action: "screenshot" } }] as const,
);
const SHELF = "Check my screen for the green shelf";

it("#6661: of two tasks with one title, access goes from the one picked, which alone asks again, also after their order changed", async () => {
  let pictures = 0;
  const { address, clock } = await engine(LOOKS, {
    computerHost: {
      async perform({ action }) {
        if (action !== "screenshot") return { status: "ready" };
        pictures += 1;
        return { status: "picture", width: 160, height: 90, png: "AAAA" };
      },
      close() {},
    },
  });
  const me = await peer(address);
  const finch = await bot(me, "Finch");
  const lark = await bot(me, "Lark");
  const tasks = () => Object.values(me.client.state.tasksByBot).flat();
  const task = (key: string) => tasks().find((each) => each.key === key)!;
  const make = async () => {
    const { key } = await me.apply({ type: "newTask", botId: finch, label: SHELF });
    return key;
  };
  const older = await make();
  clock.step(3_600_000);
  const newer = await make();
  const mains = await until(me.client, (state) => {
    const found = [finch, lark].map((id) => state.tasksByBot[id]?.find((each) => each.isMain));
    return found.every((each) => each !== undefined) && found.map((each) => each!.key);
  });
  /** The bot looks at the Mac there; whether it asked first. `yes` answers with the task's own yes. */
  const look = async (key: string, yes = false) => {
    const before = pictures;
    clock.step(60_000);
    await me.apply({ type: "openSession", key });
    await me.apply({ type: "sendMessage", key, mode: "auto", attachmentIds: [], text: "Look." });
    await until(
      me.client,
      () => pictures > before || task(key).asking?.action?.computer === "consent",
    );
    const asked = task(key).asking;
    if (!asked) {
      await until(me.client, () => task(key).status !== "running");
      return false;
    }
    if (yes) {
      await me.apply({
        ...{ type: "resolveApproval", key, approvalId: asked.requestId },
        ...{ decision: "allow-once", expiresInDays: null },
      } as BridgeCommand & { type: "resolveApproval" });
      await until(me.client, () => pictures > before && task(key).mayUseMac === true);
      await until(me.client, () => task(key).status !== "running");
    }
    return true;
  };
  for (const key of [older, newer, ...mains]) expect(await look(key, true)).toBe(true);
  expect([task(older).title, task(newer).title]).toEqual([SHELF, SHELF]);

  const pressed: BridgeCommand[] = [];
  const opened: string[][] = [];
  const real = bridgeFor(me);
  const bridge = {
    ...real,
    invoke: (command: BridgeCommand) => {
      pressed.push(command);
      return real.invoke(command);
    },
  } as ClawtrateBridge;
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(ComputerUsePage, {
          announce() {},
          openTask: (botId: string, key: string) => opened.push([botId, key]),
        }),
      }),
    );
  });
  const button = (key: string, words: string) =>
    tree.root
      .findAllByProps({ "data-testid": `computer-use-task-${key}` })[0]!
      .findAll((node) => node.type === "button" && node.props.children === words)[0]!;
  const removes = (key: string) => String(button(key, "Remove").props["aria-label"]);
  const all = () => [older, newer, ...mains].map(removes);
  const press = (node: ReturnType<typeof button>) =>
    act(async () => (node.props.onClick as () => void)());
  const names = all();
  expect(new Set(names).size).toBe(4);
  expect(names[2]).toBe("Remove access from Main, Finch");
  expect(names[3]).toBe("Remove access from Main, Lark");

  // A look at the chat first opens that one, and writes nothing.
  const allowed = () =>
    tasks()
      .filter((each) => each.mayUseMac)
      .map((each) => each.key)
      .sort();
  await press(button(older, "Open task"));
  expect(opened).toEqual([[finch, older]]);
  expect(pressed).toEqual([]);
  expect(allowed()).toEqual([older, newer, ...mains].sort());

  // The older one writes last, so that it comes first now. Each keeps the name it had.
  const order = () =>
    me.client.state.tasksByBot[finch]!.filter((each) => !each.isMain).map((each) => each.key);
  expect(order()).toEqual([newer, older]);
  expect(await acted(() => look(older))).toBe(false);
  expect(order()).toEqual([older, newer]);
  expect(all()).toEqual(names);

  await press(button(older, "Remove"));
  await waitUntil(() => task(older).mayUseMac !== true, "the access to go");
  expect(pressed).toMatchObject([{ type: "endTaskMac", key: older }]);
  expect(allowed()).toEqual([newer, ...mains].sort());
  await acted(async () => {
    for (const key of [newer, ...mains]) expect(await look(key)).toBe(false);
    expect(await look(older)).toBe(true);
  });
});

it("#6608: a settled task's access is listed and removed without reopening it or starting work, and reopened it asks again", async () => {
  let pictures = 0;
  const { address, clock } = await engine(LOOKS, {
    computerHost: {
      async perform({ action }) {
        if (action !== "screenshot") return { status: "ready" };
        pictures += 1;
        return { status: "picture", width: 160, height: 90, png: "AAAA" };
      },
      close() {},
    },
  });
  const me = await peer(address);
  const finch = await bot(me, "Finch");
  const task = (key: string) => me.client.state.tasksByBot[finch]?.find((each) => each.key === key);
  const settled = () => me.client.state.bots.find(({ id }) => id === finch)?.settledMac ?? [];
  const keys: string[] = [];
  // Three tasks of one title, each allowed on its own. The first two are then settled.
  for (let n = 0; n < 3; n += 1) {
    const { key } = await me.apply({ type: "newTask", botId: finch, label: SHELF });
    keys.push(key);
    await me.apply({ type: "openSession", key });
    await me.apply({ type: "sendMessage", key, mode: "auto", attachmentIds: [], text: "Look." });
    await until(me.client, () => task(key)?.asking?.action?.computer === "consent");
    await me.apply({
      ...{ type: "resolveApproval", key, approvalId: task(key)!.asking!.requestId },
      ...{ decision: "allow-once", expiresInDays: null },
    } as BridgeCommand & { type: "resolveApproval" });
    await until(me.client, () => task(key)?.mayUseMac === true && task(key)?.status !== "running");
    clock.step(3_600_000);
  }
  const [gone, kept, open] = keys as [string, string, string];
  const archive = (type: "archiveTask" | "restoreTask", key: string) =>
    me.apply({
      ...{ type, key, stamp: stamp(me.client) },
      ...(type === "archiveTask" && { stop: false }),
    } as BridgeCommand & { type: "archiveTask" });
  for (const key of [gone, kept]) await archive("archiveTask", key);
  await until(me.client, () => task(gone) === undefined && task(kept) === undefined);
  const seen = pictures;

  const pressed: BridgeCommand[] = [];
  const real = bridgeFor(me);
  const bridge = {
    ...real,
    invoke: (command: BridgeCommand) => {
      pressed.push(command);
      return real.invoke(command);
    },
  } as ClawtrateBridge;
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(ComputerUsePage, { announce() {}, openTask() {} }),
      }),
    );
  });
  const row = (key: string) =>
    tree.root.findAllByProps({ "data-testid": `computer-use-task-${key}` })[0];
  const buttons = (key: string) => row(key)?.findAll((node) => node.type === "button") ?? [];
  const names = keys.map((key) => String(buttons(key).at(-1)?.props["aria-label"]));
  expect(names.every((name) => name.startsWith(`Remove access from ${SHELF}, Finch, `))).toBe(true);
  expect(new Set(names).size).toBe(3);

  await act(async () => (buttons(gone).at(-1)!.props.onClick as () => void)());
  await waitUntil(() => row(gone) === undefined, "the settled task's access to go");
  // Reviewing and removing it opened, reopened and sent nothing, and the others are as they were.
  expect(pressed).toMatchObject([{ type: "endTaskMac", key: gone }]);
  expect(pressed).toHaveLength(1);
  expect([task(gone), task(kept)]).toEqual([undefined, undefined]);
  expect(pictures).toBe(seen);
  expect(settled().map(({ key }) => key)).toEqual([kept]);
  expect(task(open)?.mayUseMac).toBe(true);

  // Reopened, the other looks as before, and the one asks again before it looks.
  await acted(async () => {
    for (const key of [kept, gone]) {
      await archive("restoreTask", key);
      await until(me.client, () => task(key) !== undefined);
      await me.apply({ type: "openSession", key });
      await me.apply({ type: "sendMessage", key, mode: "auto", attachmentIds: [], text: "Look." });
      if (key === kept)
        await until(me.client, () => pictures > seen && task(key)?.status !== "running");
      else await until(me.client, () => task(key)?.asking?.action?.computer === "consent");
    }
  });
  expect(pictures).toBe(seen + 1);
  expect(task(gone)?.mayUseMac).not.toBe(true);
  expect(task(kept)?.mayUseMac).toBe(true);
  expect(settled()).toEqual([]);
});

/** `act` around work whose answer is wanted. */
async function acted<T>(work: () => Promise<T>): Promise<T> {
  let answer!: T;
  await act(async () => {
    answer = await work();
  });
  return answer;
}
