// The rail's structure: the bots on top in a list of their own, the open bot's tasks in a block
// under them (a bot never unfolds in place), "All N bots" with its filter, and Routines at the
// foot. Runs the real Rail and useSelection over a real in-process engine.
import { describe, expect, it } from "vitest";
import { bot, engine, peer, until } from "../../engine-client/test/engine.ts";
import { ALL_BOTS_FROM } from "../src/RailParts.tsx";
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
  it("F-767: lists the bots on top and the open bot's tasks below them, its main conversation among them; no bot unfolds in place", async () => {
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

    // The bots' own list holds the bot rows, and no row holds a task list.
    const roster = tree.root.findAllByProps({ "aria-label": "Bot list" })[0]!;
    expect(roster.findAllByProps({ "data-testid": "bot" }).length).toBe(2);
    for (const group of byClass(tree.root, "bot-group"))
      expect(group.findAllByProps({ "data-testid": "task-list" })).toHaveLength(0);
    expect(tree.root.findAll((node) => node.props.className === "icon-button bot-toggle")).toEqual(
      [],
    );

    await pressBot(tree, ottoId);
    const block = taskBlock(tree)!;
    expect(textOf(block.findAll((node) => node.type === "h2")[0]!)).toBe("Tasks");
    const list = block.findAllByProps({ "data-testid": "task-list" })[0]!;
    expect(list.props["aria-label"]).toBe("Otto's tasks");
    expect(list.findAllByProps({ "data-testid": "task", "data-key": key })).toHaveLength(1);
    const main = list.findAll(
      (node) => node.type === "button" && node.props["data-testid"] === "main-task",
    );
    expect(main).toHaveLength(1);
    expect(main[0]!.props["aria-label"]).toBe("Main");
    expect(block.findAllByProps({ "data-testid": "new-task-row" }).length).toBeGreaterThan(0);

    // Another bot's tasks take the block's place.
    await pressBot(tree, pipId);
    expect(
      taskBlock(tree)!.findAllByProps({ "data-testid": "task-list" })[0]!.props["aria-label"],
    ).toBe("Pip's tasks");

    await act(async () => {
      tree.unmount();
    });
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

  it(`F-766: where the list can't be measured, offers "All N bots" from ${ALL_BOTS_FROM} bots; it shows every bot with a filter, and a bot chosen there shows its tasks again`, async () => {
    storage.clear();
    const { address } = await engine([]);
    const me = await peer(address);
    const names = ["Ada", "Bram", "Cleo", "Dov"];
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
    // Every bot, a way back and the filter; the tasks step aside.
    expect(byLabel(tree, "Back to tasks")).toBeDefined();
    expect(taskBlock(tree)).toBeUndefined();
    expect(byClass(tree.root, "rail-all-bots")).toHaveLength(0);
    const filter = tree.root.findAllByProps({ "aria-label": "Filter bots" })[0]!;
    await act(async () => {
      (filter.props.onChange as (event: unknown) => void)({ currentTarget: { value: "ev" } });
    });
    const shown = () =>
      tree.root
        .findAllByProps({ "aria-label": "Bot list" })[0]!
        .findAll((node) => node.type === "button" && node.props["data-testid"] === "bot")
        .map((node) => node.props["data-bot"]);
    expect(shown()).toEqual([eveId]);

    // A bot chosen there opens, and the list is the short one again, its tasks under it.
    await pressBot(tree, eveId);
    expect(byLabel(tree, "Back to tasks")).toBeUndefined();
    expect(
      taskBlock(tree)!.findAllByProps({ "data-testid": "task-list" })[0]!.props["aria-label"],
    ).toBe("Eve's tasks");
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
