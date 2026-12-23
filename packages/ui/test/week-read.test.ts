// When Settings › Usage reads each bot's week again, with a stand-in for the engine's answers and a
// clock the test moves. Every name is made up.
import {
  initialState,
  type Bot,
  type BotWeek,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type Task,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { useBotWeeks } from "../src/usage/WeekLimit.tsx";

const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): { unmount(): void };
  act(work: () => void | Promise<void>): Promise<void>;
};

/** How often what a view judges by the clock is judged again (`useNow`). */
const TICK = 30_000;

let opened: { unmount(): void } | undefined;
beforeEach(() => void vi.useFakeTimers({ now: Date.UTC(2026, 11, 9, 12) }));
afterEach(async () => {
  await act(() => opened?.unmount());
  opened = undefined;
  vi.useRealTimers();
});

const stateOf = (usedAt: number): ClawtrateState => ({
  ...initialState,
  bots: [{ id: "wren", name: "Wren", weekLimit: null, usedAt } as Bot],
  tasksByBot: { wren: [{ key: "a", botId: "wren", status: "running" } as Task] },
  connection: { ...initialState.connection, status: "connected", engine: true },
});

/** The weeks as a page has them; `answers`: what each read is answered, in order. */
async function mount(...answers: (number | "failed")[]) {
  let state = stateOf(1);
  let reads = 0;
  let used: number | undefined;
  const watching = new Set<() => void>();
  const bridge = {
    info: { kind: "desktop", version: "1.0.0" },
    getState: () => state,
    subscribe: (watch: () => void) => {
      watching.add(watch);
      return () => watching.delete(watch);
    },
    invoke: async (command: BridgeCommand) => {
      expect(command).toMatchObject({ type: "readBotWeek", botId: "wren" });
      const answer = answers[reads++];
      if (typeof answer !== "number") throw new Error("Can't read it.");
      return { used: answer, resetsAt: Date.now() + 1e9 } as BotWeek;
    },
  } as unknown as ClawtrateBridge;
  function Page() {
    used = useBotWeeks(state.bots, true).get("wren")?.used;
    return null;
  }
  const settle = (work: () => void) =>
    act(async () => {
      work();
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    });
  await settle(() => {
    opened = create(createElement(BridgeProvider, { bridge, children: createElement(Page) }));
  });
  return {
    now: () => ({ reads, used }),
    tick: () => settle(() => void vi.advanceTimersByTime(TICK)),
    change: (next: ClawtrateState) =>
      settle(() => {
        state = next;
        watching.forEach((watch) => watch());
      }),
  };
}

it("#4832: a bot's week is read again as each run ends, though the next queued one follows at once", async () => {
  const page = await mount(100, 250);
  expect(page.now()).toEqual({ reads: 1, used: 100 });
  // The same task goes on running: only when its last run ended has changed.
  await page.change(stateOf(2));
  expect(page.now()).toEqual({ reads: 2, used: 250 });
  // Nothing new, nothing read.
  await page.change(stateOf(2));
  await page.tick();
  expect(page.now().reads).toBe(2);
});

it("#4832: a week that couldn't be read is asked for again at each tick until it is, and what was read before stays", async () => {
  const page = await mount("failed", "failed", 100, "failed", 250);
  expect(page.now()).toEqual({ reads: 1, used: undefined });
  await page.tick();
  expect(page.now()).toEqual({ reads: 2, used: undefined });
  await page.tick();
  expect(page.now()).toEqual({ reads: 3, used: 100 });
  await page.tick();
  expect(page.now().reads).toBe(3);
  await page.change(stateOf(2));
  expect(page.now()).toEqual({ reads: 4, used: 100 });
  await page.tick();
  expect(page.now()).toEqual({ reads: 5, used: 250 });
});
