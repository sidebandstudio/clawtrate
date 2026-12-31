// What a bot's use went to, with many tasks: the work done to draw it grows with their number, not
// with its square. Counted in reads and copies, never in milliseconds.
import type { Task, WorkCounts } from "@clawtrate/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { planCards } from "../src/usage/plan-use.ts";
import { setUpRailWorld } from "./rail-harness.ts";
import { openUsage, subscription, textOf, used } from "./usage-page-harness.ts";

setUpRailWorld();

const ACCOUNT = "codex:codex";
/** One run in each of `count` tasks, which the engine names by the title it kept. */
const workIn = (count: number): WorkCounts["rows"] =>
  Array.from({ length: count }, (_, n) => ({
    ...{ botId: "Wren", routineId: null, source: "person" as const, runs: 1 },
    use: {
      ...{ taskKey: `task-${n}`, taskTitle: `Kept ${n}`, account: ACCOUNT },
      ...{ counted: 1, partly: 0, unreported: 0 },
      tokens: { read: 1_000 - n, reread: 0, written: 0 },
    },
  }));

it("#7259: four times the tasks take four times the looks to name what a bot's use went to", async () => {
  /** What the page says of `count` tasks, and how often it read a task's key to draw them. */
  const drawn = async (count: number) => {
    let reads = 0;
    const tasks = Array.from({ length: count }, (_, n) => ({
      title: `Now ${n}`,
      get key() {
        reads += 1;
        return `task-${n}`;
      },
    })) as unknown as Task[];
    const page = await openUsage({
      accounts: [subscription("codex")],
      bots: { Wren: ACCOUNT },
      rows: [used("Wren", ACCOUNT)],
      work: workIn(count),
      tasks,
    });
    reads = 0;
    await page.press(page.buttons().find((name) => name.endsWith("Open its usage."))!);
    const [card] = page.all((node) => node.props["data-testid"] === "usage-work").map(textOf);
    return { reads, card };
  };
  const few = await drawn(50);
  const many = await drawn(200);
  // Each has the title the sidebar gives it now, the most used first.
  for (const { card } of [few, many]) expect(card).toContain("Now 0");
  expect(few.card).not.toContain("Kept");
  expect(few.reads).toBeGreaterThan(0);
  expect(many.reads).toBeLessThanOrEqual(few.reads * 4);
});

it("#7259: gathering a plan's work never copies what it gathered so far", () => {
  const lists: unknown[][] = [];
  class Watched<K, V> extends Map<K, V> {
    override set(key: K, value: V): this {
      if (Array.isArray(value)) lists.push(value);
      return super.set(key, value);
    }
  }
  onTestFinished(() => void vi.unstubAllGlobals());
  vi.stubGlobal("Map", Watched);
  planCards(
    { since: 0, rows: workIn(200) },
    "task",
    { bot: () => "Wren", routine: () => null, task: () => null, machine: () => null },
    [subscription("codex")],
  );
  vi.unstubAllGlobals();
  // The plan's one list, put away once and then added to.
  expect(lists.map((list) => list.length)).toEqual([200]);
});
