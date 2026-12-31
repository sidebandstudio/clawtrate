// Undo of a change to a bot's weekly limit, on the notice after it (#7191): a limit for one week only
// comes back with the end it had, and not once that week is over. The real dialog and notice over a
// stand-in for the engine. Every number is made up.
import {
  initialState,
  type BotWeek,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type WeekLimit,
} from "@clawtrate/core";
import { createElement, type ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { useWeekLimit } from "../src/usage/WeekLimit.tsx";
import { act, create, setUpRailWorld, textOf } from "./rail-harness.ts";

vi.mock("../src/bots/Dialog.tsx", async (actual) => ({
  ...(await actual<object>()),
  Dialog: ({ children }: { children: ReactNode }) => createElement("dialog", {}, children),
}));
setUpRailWorld();

const DAY = 24 * 60 * 60_000;
const OVER = "That limit was for one week only, and that week is over.";
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 5))));

/** Otto with the limit `was`, on an engine whose week began at `from`; null where that can't be read. */
async function otto(was: WeekLimit, from: number) {
  const week = { from: from as number | null };
  const connection = {
    ...{ ...initialState.connection, gatewayId: "e1", target: 1, connectedAt: 9 },
    ...{ status: "connected", engine: true, canOperate: true, canManage: true },
  };
  let state = {
    ...initialState,
    connection,
    bots: [{ id: "otto", name: "Otto", weekLimit: was }],
  } as unknown as ClawtrateState;
  const listeners = new Set<() => void>();
  const writes: Omit<Extract<BridgeCommand, { type: "setBotWeekLimit" }>, "stamp">[] = [];
  const bridge = {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    info: { kind: "desktop" },
    send: async () => {},
    async invoke(command: BridgeCommand) {
      if (command.type === "readBotWeek") {
        if (week.from === null) throw new Error("Not now.");
        const { from } = week;
        const read = { used: 0, reached: false, counted: 0, unreported: 0, partly: 0, going: 0 };
        const ends = { from, resetsAt: from + 7 * DAY, countedFrom: null, reports: true };
        return { limit: null, ...read, ...ends } satisfies BotWeek;
      }
      if (command.type !== "setBotWeekLimit") return null;
      const { stamp: _, ...write } = command;
      writes.push(write);
      const weekLimit = write.limit && {
        ...{ tokens: write.limit.tokens, pause: write.limit.pause, held: true },
        ...(write.limit.once && { until: week.from! + 7 * DAY }),
      };
      const bots = state.bots.map((bot) => ({ ...bot, weekLimit }));
      state = { ...state, bots } as ClawtrateState;
      for (const listener of listeners) listener();
      return undefined;
    },
  } as unknown as ClawtrateBridge;
  let open = (_: string) => {};
  function Page() {
    const limit = useWeekLimit(() => {});
    ({ open } = limit);
    return createElement("main", {}, limit.dialog, limit.notice);
  }
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge, children: createElement(Page) }));
  });
  const press = async (words: string) => {
    const [button] = tree.root.findAll(
      (node) => node.type === "button" && textOf(node).trim() === words,
    );
    await act(async () => (button!.props.onClick as (event: object) => void)({ detail: 1 }));
    await settle();
  };
  await act(async () => open("otto"));
  await settle();
  return {
    ...{ week, writes, press },
    limit: () => state.bots[0]!.weekLimit,
    /** The notice, as the person reads it. */
    says: () => textOf(tree.root.findAllByProps({ className: "rail-notice" })[0]!),
    notices: () => tree.root.findAllByProps({ className: "rail-notice" }).length,
    end: () => act(async () => tree.unmount()),
  };
}

it("#7191: Undo puts a limit for this week back with the end it had, by the engine's week and not this device's clock", async () => {
  for (const ahead of [false, true]) {
    // With this device's clock ahead, it has the week over already.
    const from = Date.now() - (ahead ? 8 : 3) * DAY;
    const until = from + 7 * DAY;
    const on = await otto({ tokens: 5000, pause: true, held: true, until }, from);
    await on.press("Remove limit");
    expect(on.limit()).toBeNull();
    await on.press("Undo");
    expect(on.writes).toEqual([
      { type: "setBotWeekLimit", botId: "otto", limit: null },
      {
        ...{ type: "setBotWeekLimit", botId: "otto", until },
        limit: { tokens: 5000, pause: true, once: true },
      },
    ]);
    expect(on.limit()).toMatchObject({ tokens: 5000, until });
    expect(on.notices()).toBe(0);
    await on.end();
  }
});

it("#7191: once that week is over Undo says so and changes nothing, also where only this device's clock can tell", async () => {
  for (const reads of [true, false]) {
    const from = Date.now() - 7 * DAY + 60_000;
    const until = from + 7 * DAY;
    const on = await otto({ tokens: 5000, pause: true, held: true, until }, from);
    await on.press("Remove limit");
    expect(on.says()).toContain("Otto's limit removed");
    on.week.from = reads ? until : null;
    const clock = vi.spyOn(Date, "now").mockReturnValue(until + (reads ? -30_000 : 30_000));
    await on.press("Undo");
    clock.mockRestore();
    expect(on.writes).toHaveLength(1);
    expect(on.limit()).toBeNull();
    expect(on.says()).toContain(OVER);
    await on.end();
  }
});

it("#7191: a limit for every week comes back whenever Undo is pressed", async () => {
  const from = Date.now() - 3 * DAY;
  const on = await otto({ tokens: 5000, pause: false, held: true }, from);
  await on.press("Remove limit");
  on.week.from = from + 7 * DAY;
  await on.press("Undo");
  expect(on.writes.at(-1)).toEqual({
    ...{ type: "setBotWeekLimit", botId: "otto" },
    limit: { tokens: 5000, pause: false, once: false },
  });
  await on.end();
});
