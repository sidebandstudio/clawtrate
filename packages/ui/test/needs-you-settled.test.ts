// The rail's Needs you as requests are answered: a settled one leaves at once, and what still waits
// stays, opening its own task. Made-up bots.
import type { Bot, Task, TaskAsking } from "@clawtrate/core";
import { createElement } from "react";
import { expect, it, onTestFinished, vi } from "vitest";
import { ABOVE_WAITS_MS } from "../src/held-order.ts";
import { needsYouRows } from "../src/needs-you/fold.ts";
import { NeedsYou } from "../src/needs-you/NeedsYou.tsx";
import type { NeedsYouRow } from "../src/needs-you/words.ts";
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

/** The page's focus, which goes with a button that leaves it, as in a browser. */
const page = () => globalThis.document as unknown as { activeElement: unknown };

async function list() {
  const went: string[] = [];
  let left = 0;
  const at = { pointing: false, dragging: false };
  const drawn = (moss: Task[], lark: Task[]) =>
    createElement(NeedsYou, {
      open: needsYouRows(BOTS, { moss, lark }),
      ...{ on: undefined, asked: false, ...at },
      onOpen: ({ botId, taskKey }: NeedsYouRow) => went.push(`${botId}/${taskKey}`),
      onLeft: () => void (left += 1),
    });
  let tree!: ReturnType<typeof create>;
  const lark = [task("lark", "waiting", OTHER)];
  const rows = () => tree.root.findAllByProps({ "data-testid": "rail-need" });
  type Button = { label: unknown; isConnected: boolean; focus: () => void };
  const buttons: Button[] = [];
  const shown = () => {
    const labels = rows().map((row) => row.props["aria-label"]);
    return labels.map((label) => buttons.findLast((each) => each.label === label)!);
  };
  const createNodeMock = ({ type, props }: { type: unknown; props: Record<string, unknown> }) => {
    if (type !== "button") return { querySelectorAll: shown, querySelector: () => null };
    const button: Button = {
      label: props["aria-label"],
      get isConnected() {
        return shown().includes(button);
      },
      focus: () => void (page().activeElement = button),
    };
    buttons.push(button);
    return button;
  };
  await act(
    () => void (tree = create(drawn([task("moss", "waiting", HANDOFF)], lark), { createNodeMock })),
  );
  const focused = () => {
    const at = page().activeElement as Partial<Button> | null;
    return at && String(at.label).split("?")[0];
  };
  return {
    ...{ at, went, rows, focused, shown, left: () => left },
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

it("#7423: a request that comes or goes waits while the person points at the list, a second at most", async () => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
  const { at, says, show } = await list();
  const both = ["Approval: Send the shelf list to Lark", "Question: Which crate"];
  at.pointing = true;
  await show([task("moss", "done")]);
  expect(says()).toEqual(both);
  await wait(ABOVE_WAITS_MS - 1);
  expect(says()).toEqual(both);
  await wait(1);
  expect(says()).toEqual(["Question: Which crate"]);
  // One that comes waits as well, and shows at once when the pointer leaves.
  await show([task("moss", "waiting", HANDOFF)]);
  expect(says()).toEqual(["Question: Which crate"]);
  at.pointing = false;
  await show([task("moss", "waiting", HANDOFF)]);
  expect(says()).toEqual(both);
  // The very first one too: nothing stands above the bots until then.
  await show([], []);
  expect(says()).toEqual([]);
  at.pointing = true;
  await show([task("moss", "waiting", HANDOFF)], []);
  expect(says()).toEqual([]);
  await wait(ABOVE_WAITS_MS);
  expect(says()).toEqual(both.slice(0, 1));
});

it("#7423: while a bot is dragged nothing comes or goes above the bots, however long it takes", async () => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  const { at, says, show } = await list();
  at.dragging = true;
  await show([]);
  await act(() => void vi.advanceTimersByTime(ABOVE_WAITS_MS * 10));
  expect(says()).toHaveLength(2);
  at.dragging = false;
  await show([]);
  expect(says()).toEqual(["Question: Which crate"]);
});

it("#6763: when the request under the keyboard is answered elsewhere, the keyboard is on the one in its place", async () => {
  const { shown, show, focused, left } = await list();
  shown()[0]!.focus();
  await show([task("moss", "done")]);
  expect(focused()).toBe("Question: Which crate");
  // The last in the list leaves the keyboard on the one before it.
  await show([task("moss", "waiting", HANDOFF)]);
  shown()[1]!.focus();
  await show([task("moss", "waiting", HANDOFF)], [task("lark", "done")]);
  expect(focused()).toBe("Approval: Send the shelf list to Lark");
  expect(left()).toBe(0);
});

it("#6763: with no request left the rail takes the keyboard, and one that is elsewhere is never moved", async () => {
  const { shown, show, focused, left } = await list();
  shown()[1]!.focus();
  await show([task("moss", "done")]);
  expect(focused()).toBe("Question: Which crate");
  await show([], [task("lark", "done")]);
  expect(left()).toBe(1);

  await show([task("moss", "waiting", HANDOFF)]);
  const field = { label: "Message Moss", isConnected: true };
  page().activeElement = field;
  await show([task("moss", "done")]);
  await show([], []);
  expect(page().activeElement).toBe(field);
  expect(left()).toBe(1);
});
