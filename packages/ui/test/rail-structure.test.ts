import { gatewayStamp } from "@clawtrate/core";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { bot, engine, peer, until } from "../../engine-client/test/engine.ts";
import { rosterScope } from "../src/roster.ts";
import { ALL_BOTS_FROM } from "../src/RailParts.tsx";
import { Menu, type MenuEntry } from "../src/Menu.tsx";
import { OWN_ORDER } from "../src/row-drag.ts";
import {
  act,
  botRow,
  byClass,
  drawRail,
  pressBot,
  storage,
  taskBlock,
  textOf,
  setUpRailWorld,
  type Instance,
  type Renderer,
} from "./rail-harness.ts";

setUpRailWorld();

const press = (node: Instance, event: Record<string, unknown> = {}) =>
  act(async () => {
    (node.props.onClick as (event: unknown) => void)({
      detail: 1,
      preventDefault: () => {},
      currentTarget: {
        isConnected: false,
        getBoundingClientRect: () => ({ left: 0, right: 200, top: 0, bottom: 30 }),
      },
      ...event,
    });
  });

const byLabel = (tree: Renderer, label: string) =>
  tree.root.findAll((node) => node.props["aria-label"] === label && node.type === "button")[0];

describe("the rail's structure", () => {
  it("F-796: a bot's tasks open under it and only manually unfolded bots stay open", async () => {
    storage.clear();
    const { address } = await engine([[{ type: "say", pieces: ["Checked."] }]]);
    const me = await peer(address);
    const ottoId = await bot(me, "Otto");
    const pipId = await bot(me, "Pip");
    const { key } = await me.apply({
      type: "createTask",
      botId: ottoId,
      text: "Check the logs",
      label: "Check the logs",
    });
    await until(me.client, (state) =>
      state.tasksByBot[ottoId]?.some((t) => t.key === key && t.status === "done"),
    );
    const tree = await drawRail(me);

    await pressBot(tree, ottoId);
    const group = byClass(tree.root, "bot-group").find(
      (node) => node.findAllByProps({ "data-bot": ottoId }).length > 0,
    )!;
    const list = group.findAllByProps({ "data-testid": "task-list" })[0]!;
    expect(list.props["aria-label"]).toBe("Otto's tasks");
    expect(list.findAllByProps({ "data-testid": "task", "data-key": key })).toHaveLength(1);
    expect(list.findAllByProps({ "data-testid": "main-task" })).toHaveLength(1);
    expect(group.findAllByProps({ "aria-label": "New task with Otto" })).toHaveLength(1);

    await pressBot(tree, pipId);
    expect(taskBlock(tree)!.props["aria-label"]).toBe("Pip's tasks");
    expect(tree.root.findAllByProps({ "data-testid": "task-list" })).toHaveLength(1);
    await press(byLabel(tree, "Otto's chats")!);
    expect(byLabel(tree, "Otto's chats")!.props["aria-expanded"]).toBe(true);
    expect(botRow(tree, pipId)!.props["aria-current"]).toBe("true");
    expect(
      JSON.parse(storage.get(`clawtrate.unfolded:${rosterScope(me.client.state.connection)}`)!),
    ).toEqual([ottoId]);
    await pressBot(tree, ottoId);
    await pressBot(tree, pipId);
    expect(tree.root.findAllByProps({ "data-testid": "task-list" })).toHaveLength(2);
    await press(byLabel(tree, "Fold all bots")!);
    expect(taskBlock(tree)!.props["aria-label"]).toBe("Pip's tasks");
    await press(byLabel(tree, "Show all chats")!);
    expect(tree.root.findAllByProps({ "data-testid": "task-list" })).toHaveLength(2);

    await act(async () => {
      tree.unmount();
    });
  });

  it("keeps explicit unfolds when another computer loads its own bots", async () => {
    storage.clear();
    const first = await peer((await engine([])).address);
    const other = await peer((await engine([])).address);
    const otto = await bot(first, "Otto");
    const pip = await bot(first, "Pip");
    await bot(other, "Ada");
    storage.set("clawtrate.bot", otto);
    storage.set("clawtrate.unfolded", JSON.stringify([pip, "removed"]));
    let tree = await drawRail(first);
    const key = `clawtrate.unfolded:${rosterScope(first.client.state.connection)}`;
    expect(JSON.parse(storage.get(key)!)).toEqual([pip]);
    await act(async () => tree.unmount());
    tree = await drawRail(other);
    await press(byLabel(tree, "Fold all bots")!);
    await act(async () => tree.unmount());
    tree = await drawRail(first);
    expect(byLabel(tree, "Pip's chats")!.props["aria-expanded"]).toBe(true);
    expect(JSON.parse(storage.get(key)!)).toEqual([pip]);
    await act(async () => tree.unmount());
  });

  it("migrates the old folded flag to the saved bot and keeps its id on restart", async () => {
    storage.clear();
    const me = await peer((await engine([])).address);
    const id = await bot(me, "Otto");
    storage.set("clawtrate.bot", id);
    storage.set("clawtrate.folded", "true");
    for (let start = 0; start < 2; start++) {
      const tree = await drawRail(me);
      expect(byLabel(tree, "Otto's chats")!.props["aria-expanded"]).toBe(false);
      expect(storage.get("clawtrate.folded")).toBe(id);
      await act(async () => tree.unmount());
    }
  });

  it("keeps only the active hidden task and folds only the visible bots", async () => {
    storage.clear();
    const me = await peer((await engine([])).address);
    const otto = await bot(me, "Otto");
    const pip = await bot(me, "Pip");
    storage.set("clawtrate.bot", otto);
    storage.set("clawtrate.unfolded", JSON.stringify([otto]));
    const tree = await drawRail(me, {
      sidebar: { status: "ok", prefs: { pins: [], hidden: [otto], order: [], sections: [] } },
    });
    const toggle = byClass(tree.root, "hidden-toggle")[0]!;
    expect(botRow(tree, otto)).toBeUndefined();
    expect(taskBlock(tree)!.props["aria-label"]).toBe("Otto's tasks");
    expect(taskBlock(tree)!.findAllByProps({ "aria-current": "true" })).toHaveLength(1);
    await press(byLabel(tree, "Show all chats")!);
    expect(byLabel(tree, "Pip's chats")!.props["aria-expanded"]).toBe(true);
    await pressBot(tree, pip);
    await press(byLabel(tree, "Fold all bots")!);
    expect(byLabel(tree, "Show all chats")).toBeDefined();
    await press(toggle);
    expect(byLabel(tree, "Otto's chats")!.props["aria-expanded"]).toBe(true);
    await act(async () => tree.unmount());
  });

  it("#7160: filtering shows matching hidden bots and clearing restores the fold", async () => {
    storage.clear();
    const me = await peer((await engine([])).address);
    await bot(me, "Ada");
    await bot(me, "Cleo");
    const otto = await bot(me, "Otto");
    const pip = await bot(me, "Pip");
    await until(me.client, (state) => state.bots.length === 4);
    const tree = await drawRail(me, {
      sidebar: { status: "ok", prefs: { pins: [], hidden: [otto, pip], order: [], sections: [] } },
    });
    await press(byClass(tree.root, "rail-all-bots")[0]!);
    const filter = tree.root.findAllByProps({ "aria-label": "Filter bots" })[0]!;
    const type = (value: string) =>
      act(async () => {
        (filter.props.onChange as (event: unknown) => void)({ currentTarget: { value } });
      });
    expect(botRow(tree, otto)).toBeUndefined();
    await type("ott");
    expect(botRow(tree, otto)).toBeDefined();
    expect(botRow(tree, pip)).toBeUndefined();
    expect(byClass(tree.root, "rail-empty")).toHaveLength(0);
    await type("missing");
    expect(textOf(byClass(tree.root, "rail-empty")[0]!)).toBe("No bots match");
    await type("");
    expect(botRow(tree, otto)).toBeUndefined();
    await press(byClass(tree.root, "hidden-toggle")[0]!);
    await type("ott");
    await type("");
    expect(botRow(tree, pip)).toBeDefined();
    await act(async () => tree.unmount());
  });

  it("#7424: a bot moved while another sort shows says the list is in your order now, and Undo brings the sort and the earlier order back", async () => {
    storage.clear();
    vi.stubGlobal("CSS", { escape: (text: string) => text });
    onTestFinished(() => void vi.unstubAllGlobals());
    const me = await peer((await engine([])).address);
    const [ada, ben, cleo] = [await bot(me, "Ada"), await bot(me, "Ben"), await bot(me, "Cleo")];
    const key = `clawtrate.roster:${rosterScope(me.client.state.connection)}`;
    const own = { pinned: [], hidden: [], sections: [], sort: "name", manual: [cleo, ada, ben] };
    storage.set(key, JSON.stringify(own));
    const tree = await drawRail(me);
    const order = () =>
      tree.root.findAllByProps({ "data-testid": "bot" }).map((row) => row.props["data-bot"]);
    const kept = () => JSON.parse(storage.get(key)!) as typeof own;
    const notice = () => tree.root.findAllByProps({ "data-testid": "rail-notice" })[0];
    const move = async (id: string, label: string) => {
      const [row] = tree.root.findAllByProps({ "data-testid": "bot", "data-bot": id });
      await act(async () =>
        (row!.props.onContextMenu as (event: object) => void)({
          ...{ preventDefault() {}, currentTarget: {}, clientX: 0, clientY: 0 },
        }),
      );
      const menu = tree.root.findAll(({ type }) => type === Menu)[0]!;
      const entry = (menu.props.entries as MenuEntry[]).find(
        (each) => each.kind === "item" && each.label === label,
      ) as Extract<MenuEntry, { kind: "item" }>;
      await act(async () => entry.onSelect());
    };
    expect(order()).toEqual([ada, ben, cleo]);
    await move(ada, "Move down");
    expect(order()).toEqual([ben, ada, cleo]);
    expect(kept()).toMatchObject({ sort: "manual", manual: [ben, ada, cleo] });
    expect(textOf(notice()!)).toContain(OWN_ORDER);

    await press(notice()!.findAllByProps({ children: "Undo" })[0]!);
    expect(notice()).toBeUndefined();
    expect(order()).toEqual([ada, ben, cleo]);
    expect(kept()).toMatchObject({ sort: "name", manual: [cleo, ada, ben] });
    await act(async () => tree.unmount());
  });

  it("#7426: Show more and folded Hidden bots say that a reply waits behind them", async () => {
    storage.clear();
    const labels = ["One", "Two", "Three", "Four", "Five"];
    const { address } = await engine(
      [...labels, "Hidden"].map(() => [{ type: "say", pieces: ["Done."] }]),
    );
    const me = await peer(address);
    const otto = await bot(me, "Otto");
    const pip = await bot(me, "Pip");
    const chat = async (botId: string, label: string) => {
      const { key } = await me.apply({ type: "createTask", botId, text: label, label });
      const of = () => me.client.state.tasksByBot[botId]?.find((task) => task.key === key);
      await until(me.client, () => of()?.status === "done");
      await me.apply({ type: "closeSession", key });
      return { key, unread: () => of()?.unread === true };
    };
    const chats: Awaited<ReturnType<typeof chat>>[] = [];
    for (const label of labels) chats.push(await chat(otto, label));
    const away = await chat(pip, "Hidden");
    const stamp = gatewayStamp(me.client.state.connection);
    const mark = async ({ key, unread: is }: (typeof chats)[number], unread: boolean) => {
      await me.apply({ type: "markTask", key, unread, opened: false, stamp });
      await until(me.client, () => is() === unread);
    };
    // Main and three pinned chats fill what is shown.
    for (const each of chats) await mark(each, false);
    await mark(away, false);
    for (const { key } of chats.slice(0, 3))
      await me.apply({ type: "pinTask", key, pinned: true, stamp });
    await until(
      me.client,
      (state) => state.tasksByBot[otto]!.filter((task) => task.pinned).length === 3,
    );
    const tree = await drawRail(me, {
      sidebar: { status: "ok", prefs: { pins: [], hidden: [pip], order: [], sections: [] } },
    });
    await pressBot(tree, otto);
    const more = () => byClass(tree.root, "task task-more show-all")[0]!;
    const folded = () => byClass(tree.root, "hidden-toggle")[0]!;
    const marked = (row: Instance) => byClass(row, "unread-dot").length;
    expect(textOf(more())).toBe("Show 2 more");
    expect([more().props["aria-label"], marked(more())]).toEqual([undefined, 0]);
    expect([folded().props["aria-label"], marked(folded())]).toEqual([undefined, 0]);

    await act(async () => {
      await mark(chats[4]!, true);
      await mark(away, true);
    });
    expect([more().props["aria-label"], marked(more())]).toEqual(["Show 2 more, unread", 1]);
    expect([folded().props["aria-label"], marked(folded())]).toEqual(["Hidden bots, 1, unread", 1]);

    // Open, each row has its own mark.
    await press(more());
    await press(folded());
    expect([textOf(more()), more().props["aria-label"], marked(more())]).toEqual([
      ...["Show less", undefined, 0],
    ]);
    expect([folded().props["aria-label"], marked(folded())]).toEqual([undefined, 0]);
    await act(async () => tree.unmount());
  });

  it("F-767: opens a bot where it was left: the task it had open, else its main conversation", async () => {
    storage.clear();
    const { address } = await engine([[{ type: "say", pieces: ["Checked."] }]]);
    const me = await peer(address);
    const ottoId = await bot(me, "Otto");
    const pipId = await bot(me, "Pip");
    const { key } = await me.apply({
      type: "createTask",
      botId: ottoId,
      text: "Check the logs",
      label: "Check the logs",
    });
    await until(me.client, (state) =>
      state.tasksByBot[ottoId]?.some((t) => t.key === key && t.status === "done"),
    );
    const tree = await drawRail(me);
    const current = () =>
      taskBlock(tree)!.findAll(
        (node) => node.type === "button" && node.props["aria-current"] === "true",
      )[0];

    await pressBot(tree, ottoId);
    expect(current()!.props["data-testid"]).toBe("main-task");
    await press(taskBlock(tree)!.findAllByProps({ "data-testid": "task", "data-key": key })[0]!);
    expect(current()!.props["data-key"]).toBe(key);

    await pressBot(tree, pipId);
    await pressBot(tree, ottoId);
    expect(current()!.props["data-key"]).toBe(key);
    expect(botRow(tree, ottoId)!.props["aria-current"]).toBe("true");
    expect(botRow(tree, ottoId)!.props["aria-expanded"]).toBeUndefined();

    // Main opens the bot's own conversation.
    await press(
      taskBlock(tree)!.findAll(
        (node) => node.type === "button" && node.props["data-testid"] === "main-task",
      )[0]!,
    );
    expect(current()!.props["data-testid"]).toBe("main-task");

    await act(async () => {
      tree.unmount();
    });
  });

  it(`F-766: offers "All N bots" from ${ALL_BOTS_FROM} bots; it shows every bot with a filter, and a bot chosen there shows its tasks again`, async () => {
    storage.clear();
    const { address } = await engine([]);
    const me = await peer(address);
    const names = ["Ada", "Bram", "Cléo", "Dov’s helper"];
    const ids: string[] = [];
    for (const name of names) ids.push(await bot(me, name));
    await until(me.client, (state) => state.bots.length === names.length);
    let tree = await drawRail(me);
    expect(byClass(tree.root, "rail-all-bots")).toHaveLength(0);
    await act(async () => {
      tree.unmount();
    });

    const eveId = await bot(me, "Eve");
    await until(me.client, (state) => state.bots.length === names.length + 1);
    tree = await drawRail(me);
    await pressBot(tree, ids[0]!);
    expect(taskBlock(tree)).toBeDefined();
    const all = byLabel(tree, `Show all ${ALL_BOTS_FROM} bots`)!;
    expect(textOf(all)).toContain(`All ${ALL_BOTS_FROM} bots`);

    await press(all);
    // Opening the filter leaves the list in place until the person types.
    expect(byLabel(tree, "Back to tasks")).toBeDefined();
    expect(taskBlock(tree)).toBeDefined();
    expect(byClass(tree.root, "rail-all-bots")).toHaveLength(0);
    const filter = tree.root.findAllByProps({ "aria-label": "Filter bots" })[0]!;
    const shown = () =>
      tree.root
        .findAllByProps({ "aria-label": "Bot list" })[0]!
        .findAll((node) => node.type === "button" && node.props["data-testid"] === "bot")
        .map((node) => node.props["data-bot"]);
    // Either kind of apostrophe (#9396).
    await act(async () => {
      (filter.props.onChange as (event: unknown) => void)({ currentTarget: { value: "dov's" } });
    });
    expect(shown()).toEqual([ids[3]]);
    await act(async () => {
      (filter.props.onChange as (event: unknown) => void)({ currentTarget: { value: "cleo" } });
    });
    expect(shown()).toEqual([ids[2]]);
    await act(async () => {
      (filter.props.onChange as (event: unknown) => void)({ currentTarget: { value: "ev" } });
    });
    expect(taskBlock(tree)).toBeUndefined();
    expect(shown()).toEqual([eveId]);

    // A bot chosen there opens, and the list is the short one again, its tasks under it.
    await pressBot(tree, eveId);
    expect(byLabel(tree, "Back to tasks")).toBeUndefined();
    expect(taskBlock(tree)!.props["aria-label"]).toBe("Eve's tasks");
    expect(shown()).toHaveLength(names.length + 1);

    await act(async () => {
      tree.unmount();
    });
  });

  it("F-767: keeps Routines at the rail's foot, and the machine menu has no theme or message controls", async () => {
    storage.clear();
    const { address } = await engine([]);
    const me = await peer(address);
    await bot(me, "Otto");
    await until(me.client, (state) => state.bots.length === 1);
    const tree = await drawRail(me, { onOpenRoutines: () => {} });

    const foot = byClass(tree.root, "rail-routines")[0]!;
    expect(foot.findAllByProps({ "aria-label": "Routines" }).length).toBeGreaterThan(0);
    const top = byClass(tree.root, "rail-top")[0]!;
    expect(top.findAllByProps({ "aria-label": "Routines" })).toHaveLength(0);

    await act(async () => {
      const pill = byClass(tree.root, "gateway-pill")[0]!;
      (pill.props.onClick as (event: unknown) => void)({ currentTarget: { isConnected: false } });
    });
    const menu = tree.root.findAll((node) => node.props.role === "menu")[0]!;
    const words = textOf(menu);
    expect(words).toContain("Settings");
    expect(words).not.toContain("Theme");
    expect(words).not.toContain("Your messages");

    await act(async () => {
      tree.unmount();
    });
  });
});
