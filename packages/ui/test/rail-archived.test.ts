// Archiving a bot's only task besides its main conversation keeps Archived reachable in that bot's
// tasks before and after a reload, while a bot with no open or archived tasks shows nothing new
// (#2907). Runs the real Rail and useSelection over a real in-process engine.
import { describe, expect, it } from "vitest";
import { bot, engine, peer, until } from "../../engine-client/test/engine.ts";
import {
  act,
  byClass,
  drawRail,
  pressBot,
  storage,
  taskBlock,
  textOf,
  setUpRailWorld,
  waitUntil,
} from "./rail-harness.ts";

setUpRailWorld();

const ARCHIVED_TOGGLE = "task task-more archived-toggle";

describe("Rail Archived row after archiving a bot's only task (#2907)", () => {
  it("keeps Archived in the bot's tasks before and after a reload and restores the task, while a bot with none stays plain", async () => {
    storage.clear();
    const { address } = await engine([[{ type: "say", pieces: ["Checked."] }]]);
    const first = await peer(address);
    const ottoId = await bot(first, "Otto");
    const pipId = await bot(first, "Pip");
    const { key } = await first.apply({
      type: "createTask",
      botId: ottoId,
      text: "Check the logs",
      label: "Check the logs",
    });
    await until(
      first.client,
      (state) =>
        (state.tasksByBot[ottoId]?.some((t) => t.key === key && t.status === "done") ?? false) &&
        state.bots.some((b) => b.id === pipId),
    );

    let tree = await drawRail(first);
    // Pip has no open tasks and no archived tasks: its main conversation and nothing else.
    await pressBot(tree, pipId);
    expect(taskBlock(tree)!.findAllByProps({ "data-testid": "task" })).toHaveLength(0);
    expect(taskBlock(tree)!.findAllByProps({ "data-testid": "main-task" })).toHaveLength(1);
    expect(taskBlock(tree)!.findAllByProps({ "data-testid": "archived-group" })).toHaveLength(0);

    // Otto has one task row and Archived (closed).
    await pressBot(tree, ottoId);
    expect(
      taskBlock(tree)!.findAllByProps({ "data-testid": "task", "data-key": key }),
    ).toHaveLength(1);
    expect(byClass(taskBlock(tree)!, ARCHIVED_TOGGLE)[0]!.props["aria-expanded"]).toBe(false);

    // Archive Otto's only task besides its main chat.
    await act(async () => {
      await first.apply({
        type: "archiveTask",
        key,
        stop: false,
        stamp: {
          gatewayId: first.client.state.connection.gatewayId,
          target: first.client.state.connection.target,
          connectedAt: first.client.state.connection.connectedAt,
        },
      });
    });
    await waitUntil(
      () => taskBlock(tree)!.findAllByProps({ "data-testid": "task" }).length === 0,
      "archived task to leave Otto's open rows",
    );

    // Before reload: Otto still shows Archived, closed.
    const archivedAfterArchive = byClass(taskBlock(tree)!, ARCHIVED_TOGGLE);
    expect(archivedAfterArchive).toHaveLength(1);
    expect(archivedAfterArchive[0]!.props["aria-expanded"]).toBe(false);

    // Simulate a reload: unmount, clear local state, open a brand-new engine session, remount.
    await act(async () => {
      tree.unmount();
    });
    storage.clear();
    const reloaded = await peer(address);
    await until(
      reloaded.client,
      (state) => state.bots.some((b) => b.id === ottoId) && state.bots.some((b) => b.id === pipId),
    );
    tree = await drawRail(reloaded);

    // Pip still shows nothing new.
    await pressBot(tree, pipId);
    expect(taskBlock(tree)!.findAllByProps({ "data-testid": "archived-group" })).toHaveLength(0);

    // Otto shows Archived (closed by default) with no open task rows.
    await pressBot(tree, ottoId);
    expect(taskBlock(tree)!.findAllByProps({ "data-testid": "task" })).toHaveLength(0);
    const archivedToggle = byClass(taskBlock(tree)!, ARCHIVED_TOGGLE);
    expect(archivedToggle).toHaveLength(1);
    expect(archivedToggle[0]!.props["aria-expanded"]).toBe(false);

    // Open Archived and restore the task.
    await act(async () => {
      (archivedToggle[0]!.props.onClick as () => void)();
    });
    await waitUntil(
      () =>
        taskBlock(tree)!.findAllByProps({ "data-testid": "archived-task", "data-key": key })
          .length === 1,
      "archived task row to load under Otto",
    );

    const archivedRow = taskBlock(tree)!.findAllByProps({
      "data-testid": "archived-task",
      "data-key": key,
    })[0]!;
    expect(textOf(archivedRow)).toContain("Check the logs");

    await act(async () => {
      (archivedRow.props.onClick as (event: unknown) => void)({
        preventDefault: () => {},
        detail: 1,
        clientX: 100,
        clientY: 100,
        currentTarget: {
          isConnected: false,
          getBoundingClientRect: () => ({ left: 0, right: 200, top: 0, bottom: 30 }),
        },
      });
    });

    const restoreItem = tree.root
      .findAllByProps({ role: "menuitem" })
      .find((item) => textOf(item).includes("Restore"));
    expect(restoreItem).toBeDefined();
    await act(async () => {
      (restoreItem!.props.onClick as () => void)();
    });

    await waitUntil(
      () =>
        taskBlock(tree)!.findAllByProps({ "data-testid": "task", "data-key": key }).length === 1,
      "restored task to return under Otto",
    );
    expect(reloaded.client.state.bots.find((b) => b.id === ottoId)?.archivedTasks).toBeUndefined();

    await act(async () => {
      tree.unmount();
    });
  });
});
