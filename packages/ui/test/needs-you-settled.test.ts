// The rail's Needs you as requests are answered: a settled one leaves at once, and what still waits
// stays, opening its own task. Made-up bots.
import type { Bot, Task, TaskAsking } from "@clawtrate/core";
import { createElement } from "react";
import { expect, it } from "vitest";
import { NeedsYou } from "../src/needs-you/NeedsYou.tsx";
import { act, create, setUpRailWorld } from "./rail-harness.ts";

setUpRailWorld();

const BOTS = [
  { id: "moss", name: "Moss" },
  { id: "lark", name: "Lark" },
] as Bot[];
const ask = (requestId: string, kind: TaskAsking["kind"], prompt: string, createdAt: number) =>
  ({ requestId, kind, prompt, createdAt }) as TaskAsking;
const HANDOFF = ask("a1", "approval", "Send the shelf list to Lark?", 1);
const SECOND = ask("q1", "question", "Which shelf next?", 2);
const OTHER = ask("q2", "question", "Which crate?", 3);
const task = (botId: string, status: Task["status"], asking?: TaskAsking) =>
  ({
    ...{ key: `${botId}-task`, botId, title: "Count shelves", status },
    ...(asking && { asking }),
  }) as Task;

async function list() {
  const went: string[] = [];
  const drawn = (moss: Task[], lark: Task[]) =>
    createElement(NeedsYou, {
      ...{ bots: BOTS, tasksByBot: { moss, lark }, on: undefined, asked: false },
      onOpen: (botId: string, key: string) => went.push(`${botId}/${key}`),
    });
  let tree!: ReturnType<typeof create>;
  const lark = [task("lark", "waiting", OTHER)];
  await act(() => void (tree = create(drawn([task("moss", "waiting", HANDOFF)], lark))));
  const rows = () => tree.root.findAllByProps({ "data-testid": "rail-need" });
  return {
    went,
    rows,
    show: (moss: Task[], others = lark) => act(() => tree.update(drawn(moss, others))),
    says: () => rows().map((row) => String(row.props["aria-label"]).split("?")[0]),
    waiting: () =>
      tree.root
        .findAll(({ props }) => props.className === "rail-needs-count")
        .map(({ props }) => props["aria-label"]),
  };
}

for (const [name, moss] of [
  ["its task runs on", [task("moss", "running")]],
  ["its task is done", [task("moss", "done")]],
  ["its task is gone", []],
] as [string, Task[]][])
  it(`#6763: an answered request leaves Needs you at once when ${name}, and only the unanswered one stays`, async () => {
    const { rows, says, show, waiting, went } = await list();
    expect(says()).toEqual(["Approval: Send the shelf list to Lark", "Question: Which crate"]);
    expect(waiting()).toEqual(["2 waiting"]);
    await show(moss);
    expect(says()).toEqual(["Question: Which crate"]);
    expect(waiting()).toEqual(["1 waiting"]);
    (rows()[0]!.props.onClick as () => void)();
    expect(went).toEqual(["lark/lark-task"]);
  });

it("#6763: the next request of the same task takes the answered one's place, and with none left the list goes", async () => {
  const { says, show, waiting } = await list();
  await show([task("moss", "waiting", SECOND)]);
  expect(says()).toEqual(["Question: Which shelf next", "Question: Which crate"]);
  await show([task("moss", "done")], [task("lark", "done")]);
  expect(says()).toEqual([]);
  expect(waiting()).toEqual([]);
});
