// "Show … more" at the end of a bot's settled tasks: every one can be reached, also while others
// are settled and reopened. Runs the real Rail and useSelection over a real in-process engine.
import type { BridgeCommand } from "@clawtrate/core";
import { expect, it, onTestFinished } from "vitest";
import { bot, engine, peer, stamp, until, type Peer } from "../../engine-client/test/engine.ts";
import {
  act,
  byClass,
  drawRail,
  pressBot,
  setUpRailWorld,
  storage,
  taskBlock,
  textOf,
  waitUntil,
} from "./rail-harness.ts";

setUpRailWorld();

/** Otto with `count` settled tasks, the rail drawn with them open; `answer` stands in for a read. */
async function settled(count: number, answer?: (read: () => Promise<unknown>) => Promise<unknown>) {
  storage.clear();
  const { address, clock } = await engine([]);
  const me = await peer(address);
  const botId = await bot(me, "Otto");
  const settle = async (name: string) => {
    const made = await me.client.command("task.create", { botId, title: name });
    const taskId = (made.made as string[])[0]!;
    // Two at each moment, as a sweep of several settles them.
    if (Number(name.slice(5)) % 2 === 0) clock.advance(1);
    await me.client.command("task.archive", { taskId, stop: false });
    return taskId;
  };
  const keys: string[] = [];
  for (let n = 0; n < count; n += 1) keys.push(await settle(`Task ${n}`));
  await until(me.client, (state) => state.bots[0]?.archivedTasks === count);
  const reads: BridgeCommand[] = [];
  const seen: Peer = {
    ...me,
    apply: ((command: BridgeCommand) => {
      const go = () => me.apply(command as never) as Promise<unknown>;
      if (command.type !== "listArchived") return go();
      reads.push(command);
      return answer ? answer(go) : go();
    }) as Peer["apply"],
  };
  let opened = 0;
  const tree = await drawRail(seen, {
    onOpen: () => {
      opened += 1;
    },
  });
  onTestFinished(() => act(async () => tree.unmount()));
  await pressBot(tree, botId);
  await act(async () => {
    (byClass(tree.root, "task task-more archived-toggle")[0]!.props.onClick as () => void)();
  });
  const block = () => taskBlock(tree)!;
  const rows = () =>
    block()
      .findAllByProps({ "data-testid": "archived-task" })
      .map((row) => row.props["data-key"] as string);
  const older = () => block().findAllByProps({ "data-testid": "archived-older" })[0];
  return {
    ...{ me, botId, keys, reads, settle, rows, older, clock },
    opened: () => opened,
    reopen: () =>
      act(async () => {
        const [row] = block().findAllByProps({ "data-testid": "archived-task" });
        (row!.props.onClick as () => void)();
      }),
    press: () => act(async () => (older()!.props.onClick as () => void)()),
    shows: (many: number) => waitUntil(() => rows().length === many, `${many} settled tasks`),
    alert: () => block().findAllByProps({ role: "alert" }).map(textOf),
    text: () => textOf(block()),
  };
}

it("#5364: with 120 settled tasks every one can be reached, 50 more at a time", async () => {
  const list = await settled(120);
  await list.shows(50);
  expect(list.text()).not.toContain("Showing the 50 most recent.");
  expect(textOf(list.older()!)).toBe("Show 50 more");
  const first = list.rows();
  await list.press();
  await list.shows(100);
  // As many as are left, by the engine's own count.
  expect(textOf(list.older()!)).toBe("Show 20 more");
  // The new ones stand under the ones that were there.
  expect(list.rows().slice(0, 50)).toEqual(first);
  await list.press();
  await list.shows(120);
  expect(new Set(list.rows())).toEqual(new Set(list.keys));
  expect(list.older()).toBeUndefined();
  // A press reads its page alone.
  expect(list.reads.map((read) => "after" in read)).toEqual([false, true, true]);
});

it("#5364: a task settled or reopened while older ones are shown neither doubles nor goes missing", async () => {
  const list = await settled(120);
  await list.shows(50);
  await list.press();
  await list.shows(100);
  const { me, rows } = list;
  const back = rows()[60]!;
  await act(async () => {
    await me.apply({ type: "restoreTask", key: back, stamp: stamp(me.client) });
  });
  await waitUntil(() => !rows().includes(back), "the reopened task to leave");
  list.clock.advance(1);
  let added = "";
  await act(async () => void (added = await list.settle("Task 121")));
  await waitUntil(() => rows()[0] === added, "the task settled now to come first");
  expect(rows()).toHaveLength(100);
  await list.press();
  await list.shows(120);
  const now = [added, ...list.keys.filter((key) => key !== back)];
  expect(new Set(rows())).toEqual(new Set(now));
});

it("#5364: a press while older tasks load does nothing, and one asked for while the list is read again still comes", async () => {
  let go = () => {};
  let held: Promise<void> | null = null;
  const hold = () => (held = new Promise((resolve) => (go = resolve)));
  const list = await settled(120, async (read) => {
    await held;
    return read();
  });
  await list.shows(50);
  void hold();
  await list.press();
  expect(textOf(list.older()!)).toBe("Loading settled tasks…");
  await list.press();
  expect(list.reads).toHaveLength(2);
  await act(async () => go());
  await list.shows(100);
  expect(textOf(list.older()!)).toBe("Show 20 more");

  // The list is read again, for a task reopened elsewhere, as the button is pressed.
  void hold();
  await act(async () => {
    const key = list.rows()[0]!;
    await list.me.apply({ type: "restoreTask", key, stamp: stamp(list.me.client) });
  });
  await waitUntil(() => list.reads.length === 3, "the list to be read again");
  await list.press();
  await act(async () => go());
  await list.shows(119);
});

it("#5364: older tasks that can't be read say so under the list, which stays, and can be asked for again", async () => {
  let fails = false;
  const list = await settled(60, (read) =>
    fails ? Promise.reject(new Error("Clawtrate isn't connected.")) : read(),
  );
  await list.shows(50);
  fails = true;
  await list.press();
  await waitUntil(() => list.alert().length === 1, "the refusal");
  expect(list.alert()).toEqual(["Couldn't read the settled tasks. Clawtrate isn't connected."]);
  expect(list.rows()).toHaveLength(50);
  // Read again, for a task reopened elsewhere, the list is as long as it was, and nothing failed.
  fails = false;
  const back = list.rows()[0]!;
  await act(async () => {
    const reopen = { type: "restoreTask", key: back, stamp: stamp(list.me.client) } as const;
    await list.me.apply(reopen);
  });
  await waitUntil(() => !list.rows().includes(back), "the reopened task to leave");
  expect(list.rows()).toHaveLength(50);
  expect(list.alert()).toEqual([]);
  await list.press();
  await list.shows(59);
});

it("#5364: a press while the list is read again, which then fails, keeps the tasks and the button, and the next press reads them all", async () => {
  let go = () => {};
  let held: Promise<void> | null = null;
  let fails = false;
  const list = await settled(120, async (read) => {
    await held;
    if (fails) throw new Error("Clawtrate isn't connected.");
    return read();
  });
  await list.shows(50);
  const first = list.rows();
  held = new Promise((resolve) => (go = resolve));
  fails = true;
  const back = first[0]!;
  await act(async () => {
    const reopen = { type: "restoreTask", key: back, stamp: stamp(list.me.client) } as const;
    await list.me.apply(reopen);
  });
  await waitUntil(() => list.reads.length === 2, "the list to be read again");
  await list.press();
  await act(async () => go());
  await waitUntil(() => list.alert().length === 1, "the refusal");
  expect(list.alert()).toEqual(["Couldn't read the settled tasks. Clawtrate isn't connected."]);
  expect(list.rows()).toEqual(first);
  expect(textOf(list.older()!)).toBe("Show 50 more");
  fails = false;
  await list.press();
  await list.shows(100);
  expect(list.rows()).not.toContain(back);
  expect(list.alert()).toEqual([]);
});

it("#5364: a new message, which moves its task up, doesn't read the settled ones again", async () => {
  const list = await settled(3);
  await list.shows(3);
  const { client } = list.me;
  const made = async (title: string) => {
    list.clock.advance(1);
    const { made } = await client.command("task.create", { botId: list.botId, title });
    return (made as string[])[0]!;
  };
  const order = () => client.state.tasksByBot[list.botId]!.map((task) => task.key);
  let low = "";
  await act(async () => void (low = await made("Below")));
  await act(async () => void (await made("Above")));
  await until(client, () => order().length > 1 && order().includes(low));
  await act(async () => new Promise((resolve) => setImmediate(resolve)));
  const [were, reads] = [order(), list.reads.length];
  list.clock.advance(1);
  await act(async () => {
    await client.command("message.send", { taskId: low, text: "Hello" });
    await until(client, () => order().indexOf(low) < were.indexOf(low));
  });
  expect(list.reads).toHaveLength(reads);
});

it("#5364: an answer that comes after a newer one is left out", async () => {
  let go = () => {};
  let held: Promise<void> | null = null;
  const list = await settled(3, async (read) => {
    const until = held;
    const answer = await read();
    await until;
    return answer;
  });
  await list.shows(3);
  const reopen = (key: string) =>
    act(async () => {
      await list.me.apply({ type: "restoreTask", key, stamp: stamp(list.me.client) });
    });
  const [first, second] = list.rows();
  held = new Promise((resolve) => (go = resolve));
  await reopen(first!);
  await waitUntil(() => list.reads.length === 2, "the list to be read again");
  held = null;
  await reopen(second!);
  await list.shows(1);
  await act(async () => go());
  await act(async () => new Promise((resolve) => setImmediate(resolve)));
  expect(list.rows()).toHaveLength(1);
});

it("#7558: a late Reopen leaves the other computer's conversation in front", async () => {
  const list = await settled(1);
  await list.shows(1);
  const { me } = list;
  const answer = Promise.withResolvers<void>();
  const sent = Promise.withResolvers<void>();
  const apply = me.apply.bind(me);
  me.apply = (async (command: BridgeCommand) => {
    const result = await apply(command as never);
    if (command.type === "restoreTask") {
      sent.resolve();
      await answer.promise;
    }
    return result;
  }) as Peer["apply"];
  const before = list.opened();
  await list.reopen();
  await act(async () => {
    await sent.promise;
    me.client.store.update((state) => ({ ...state, botHomeId: "studio" }));
    answer.resolve();
  });
  expect(list.opened()).toBe(before);
});
