// "Needs you" over midnight, mounted: a row that says when its channel was linked. No engine here.
import type { Bot, Task } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Instance = {
  props: Record<string, unknown>;
  findByProps(props: Record<string, unknown>): Instance;
};
type Renderer = { root: Instance; unmount(): void };
// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as { create(element: unknown): Renderer; act(work: () => void): void };
vi.mock("../src/joining/JoinQuestion.tsx", () => ({
  useJoinQuestion: () => ({ requests: [], ask: null }),
}));
vi.mock("../src/joining/ComputerQuestion.tsx", () => ({
  ComputerRow: () => null,
  useComputerQuestion: () => ({ ask: null }),
}));
const { NeedsYou } = await import("../src/needs-you/NeedsYou.tsx");
const { needsYouRows } = await import("../src/needs-you/fold.ts");

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("#5898: a channel with no name is said with its day once that is another one", () => {
  const linkedAt = new Date(2026, 11, 22, 9, 2).getTime();
  vi.setSystemTime(new Date(2026, 11, 22, 23, 59));
  const wait = { seq: 1, stands: "post", service: "slack", place: null, at: linkedAt } as const;
  const task = { key: "t1", title: "Lamps", status: "done" } as Task;
  const waits = [{ ...wait, channel: { linkedAt } }];
  const props = {
    open: needsYouRows([{ id: "otto", name: "Otto" } as Bot], {
      otto: [{ ...task, serviceWaits: waits }],
    }),
    ...{ on: undefined, asked: false, pointing: false, dragging: false },
    ...{ onOpen: () => {}, onLeft: () => {} },
  };
  let tree!: Renderer;
  act(() => (tree = create(createElement(NeedsYou, props))));
  const label = () => tree.root.findByProps({ "data-testid": "rail-need" }).props["aria-label"];
  expect(label()).toContain("Post this in the channel you linked at 9:02 AM?");
  act(() => void vi.advanceTimersByTime(2 * 60_000));
  expect(label()).toContain("Post this in the channel you linked on Dec 22 at 9:02 AM?");
  act(() => tree.unmount());
});
