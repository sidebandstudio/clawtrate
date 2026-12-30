// The note over the message box once a bot has reached its weekly limit (#6473), drawn from the
// limit in the bot list and the week the engine answers, with a stand-in for its answers and a clock
// the test moves. Every name is made up.
import {
  initialState,
  type Bot,
  type BotWeek,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type WeekLimit,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { limitReachedNote, weekEnds } from "../src/usage/week-limit-words.ts";
import { WeekLimitNote } from "../src/usage/WeekLimitNote.tsx";
import { WeekLimitRefusal } from "../src/usage/WeekLimitRefusal.tsx";
import { useWeekOutlasts } from "../src/usage/WeekRetry.tsx";

type Drawn = { root: { findAll(test: (node: Node) => boolean): Node[] }; unmount(): void };
type Node = { type: unknown; props: Record<string, unknown>; children: (Node | string)[] };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Drawn;
  act(work: () => void | Promise<void>): Promise<void>;
};

const TICK = 30_000;
/** A Monday to the next, on this device's clock. */
const FROM = new Date(2026, 11, 21).getTime();
const NEXT = new Date(2026, 11, 28).getTime();
const NOON = new Date(2026, 11, 27, 12).getTime();

const limit = (more: Partial<WeekLimit> = {}): WeekLimit => ({
  tokens: 1000,
  pause: true,
  held: true,
  ...more,
});
const week = (more: Partial<BotWeek> = {}): BotWeek => ({
  limit: null,
  used: 1226,
  reached: true,
  counted: 3,
  unreported: 0,
  partly: 0,
  going: 0,
  from: FROM,
  resetsAt: NEXT,
  countedFrom: null,
  reports: true,
  ...more,
});
const USED = "Moss has used its 1,000 tokens this week across all its subscriptions.";
const PAUSED = `${USED} New work is paused until ${weekEnds(NEXT)}.`;
const WARNED = `${USED} It can go on: this is only a warning.`;
const MANAGERS = "Only an Owner or a Manager can change a bot's limit.";

describe("#6473: what a task says at its bot's weekly limit", () => {
  const said = (at: WeekLimit | null | undefined, of: BotWeek | null = week(), now = NOON) =>
    limitReachedNote({ name: "Moss", ...(at !== undefined && { weekLimit: at }) }, of, now);

  it("#6473: a pause says until when new work waits, and a warning that the bot can go on", () => {
    expect(said(limit())).toBe(PAUSED);
    expect(said(limit({ pause: false }))).toBe(WARNED);
    expect(said(limit({ tokens: 1226, pause: false }))).toContain("its 1,226 tokens");
  });

  it("#6473: nothing is said below the limit, with none, unread, or where it can't be held", () => {
    expect(said(limit({ tokens: 1227 }))).toBeNull();
    expect(said(null)).toBeNull();
    expect(said(undefined)).toBeNull();
    expect(said(limit(), null)).toBeNull();
    expect(said(limit({ held: false }))).toBeNull();
  });

  it("#6473: it ends as the week turns, though the new week isn't read yet", () => {
    expect(said(limit(), week(), NEXT - 1)).toBe(PAUSED);
    expect(said(limit(), week(), NEXT)).toBeNull();
    expect(said(limit({ until: NEXT }), week({ from: NEXT, resetsAt: NEXT + 7 * 864e5 }))).toBe(
      null,
    );
  });
});

let opened: Drawn | undefined;
let engine = 0;
beforeEach(() => {
  engine += 1;
  vi.useFakeTimers({ now: NOON });
});
afterEach(async () => {
  await act(() => opened?.unmount());
  opened = undefined;
  vi.useRealTimers();
});

/** The card of a run to go again at its plan's reset, in an hour (#6472): what it says of the week. */
function Card() {
  const { words } = useWeekOutlasts({
    ...{ botId: "moss", at: NOON + 3_600_000, now: Date.now() },
    announce: () => {},
    fallbackFocus: { current: null },
  });
  return words;
}

const text = (node: Node | string): string =>
  typeof node === "string" ? node : node.children.map(text).join("");

/** A task's note, on an engine of its own so that nothing closed before is closed here. */
async function mount({
  weekLimit = limit(),
  answer = week(),
  connection = {},
}: {
  weekLimit?: WeekLimit | null;
  answer?: BotWeek | Error;
  connection?: Partial<ClawtrateState["connection"]>;
} = {}) {
  let state: ClawtrateState = {
    ...initialState,
    bots: [{ id: "moss", name: "Moss", weekLimit, usedAt: 1 } as Bot],
    connection: {
      ...initialState.connection,
      status: "connected",
      engine: true,
      canManage: true,
      gatewayId: `engine-${engine}`,
      connectedAt: 1,
      ...connection,
    },
  };
  const reads: BridgeCommand[] = [];
  const watching = new Set<() => void>();
  const bridge = {
    info: { kind: "desktop", version: "1.0.0" },
    getState: () => state,
    subscribe: (watch: () => void) => {
      watching.add(watch);
      return () => watching.delete(watch);
    },
    invoke: async (command: BridgeCommand) => {
      expect(command.type).toBe("readBotWeek");
      reads.push(command);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  } as unknown as ClawtrateBridge;
  let refused = false;
  let card = false;
  const settle = (work: () => void) =>
    act(async () => {
      work();
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    });
  function Task() {
    const [bot] = useClawtrateState().bots;
    return [
      createElement(WeekLimitNote, {
        key: "note",
        bot: bot!,
        announce: () => {},
        fallbackFocus: { current: null },
      }),
      card && createElement(Card, { key: "card" }),
      refused &&
        createElement(WeekLimitRefusal, {
          key: "refusal",
          at: {
            reason: "Refused.",
            refused: {
              botId: "moss",
              botName: "Moss",
              tokens: 1000,
              resetsAt: NEXT,
              mayChange: true,
            },
          },
          onSend: () => {},
          onOver: () => {},
        }),
    ];
  }
  const draw = () => createElement(BridgeProvider, { bridge, children: createElement(Task) });
  const show = () => settle(() => void (opened = create(draw())));
  await show();
  const note = () =>
    opened!.root.findAll((node) => node.props["data-testid"] === "week-limit-note")[0];
  const buttons = () =>
    opened!.root.findAll(
      (node) => node.type === "button" && node.props["data-variant"] !== "primary",
    );
  const redraw = () => settle(() => watching.forEach((watch) => watch()));
  return {
    reads,
    says: () => {
      const at = note();
      return at === undefined
        ? null
        : text(at.children.find((each) => typeof each !== "string" && each.type === "p")!);
    },
    button: (name: string) =>
      buttons().find((each) => (each.props["aria-label"] ?? text(each)) === name),
    press: (name: string) =>
      settle(() => {
        const found = buttons().find((each) => (each.props["aria-label"] ?? text(each)) === name);
        (found!.props.onClick as () => void)();
      }),
    pass: (ms: number) => settle(() => void vi.advanceTimersByTime(ms)),
    answers: (next: BotWeek | Error) => void (answer = next),
    change: (next: Partial<Bot>, on: Partial<ClawtrateState["connection"]> = {}) => {
      state = {
        ...state,
        bots: [{ ...state.bots[0]!, ...next }],
        connection: { ...state.connection, ...on },
      };
      return redraw();
    },
    /** Another task of the bot is opened: this one's view goes and that one's comes. */
    reopen: async () => {
      await settle(() => opened!.unmount());
      await show();
    },
    /** Another task is opened, whose last run waits for its plan's reset. */
    waits: async () => {
      card = true;
      await settle(() => opened!.unmount());
      await show();
    },
    refuse: async (on: boolean) => {
      refused = on;
      await settle(() => opened!.unmount());
      await show();
    },
  };
}

describe("#6473: the note over a task's message box", () => {
  it("#6473: it comes when the run that reached the limit ends, with nothing sent", async () => {
    const task = await mount({ weekLimit: limit({ pause: false }), answer: week({ used: 225 }) });
    expect(task.says()).toBeNull();
    task.answers(week());
    await task.change({ usedAt: 2 });
    expect(task.says()).toBe(WARNED);
    expect(task.reads).toHaveLength(2);
    expect(task.button("Change limit")?.props.disabled).toBe(false);
  });

  it("#6473: closed, it stays closed in the bot's other tasks, and says a changed limit anew", async () => {
    const task = await mount();
    expect(task.says()).toBe(PAUSED);
    await task.press("Dismiss");
    expect(task.says()).toBeNull();
    await task.reopen();
    expect(task.says()).toBeNull();
    await task.change({ usedAt: 2 });
    expect(task.says()).toBeNull();
    await task.change({ weekLimit: limit({ pause: false }) });
    expect(task.says()).toBe(WARNED);
  });

  it("#6473: a raised or removed limit takes it away at once", async () => {
    const task = await mount();
    task.answers(new Error("Can't read it."));
    await task.change({ weekLimit: limit({ tokens: 5000 }) });
    expect(task.says()).toBeNull();
    await task.change({ weekLimit: limit() });
    expect(task.says()).toBe(PAUSED);
    await task.change({ weekLimit: null });
    expect(task.says()).toBeNull();
  });

  it("#6473: it goes the moment the week turns, and one closed last week is said again in the next", async () => {
    const task = await mount();
    await task.press("Dismiss");
    await task.pass(NEXT - NOON);
    const next = { from: NEXT, resetsAt: NEXT + 7 * 864e5 };
    task.answers(week({ ...next, used: 0 }));
    await task.pass(TICK);
    expect(task.says()).toBeNull();
    task.answers(week({ ...next, used: 1000 }));
    await task.change({ usedAt: 2 });
    expect(task.says()).toContain(`paused until ${weekEnds(next.resetsAt)}`);
    await task.pass(next.resetsAt - Date.now() - 1);
    expect(task.says()).not.toBeNull();
    await task.pass(1);
    expect(task.says()).toBeNull();
  });

  it("#6473: a send refused at the limit has said it, so the note doesn't say it again", async () => {
    const task = await mount();
    expect(task.says()).toBe(PAUSED);
    await task.refuse(true);
    expect(task.says()).toBeNull();
    await task.refuse(false);
    expect(task.says()).toBeNull();
  });

  it("#6473: a card that says the pause outlasts its plan's reset has said it too; a warning it doesn't", async () => {
    const task = await mount();
    expect(task.says()).toBe(PAUSED);
    await task.waits();
    expect(task.says()).toBeNull();
    await task.change({ weekLimit: limit({ pause: false }) });
    expect(task.says()).toBe(WARNED);
  });

  it("#6473: someone who can't change it reads who can, and has only Dismiss", async () => {
    const task = await mount({ connection: { canManage: false } });
    expect(task.says()).toBe(`${PAUSED} ${MANAGERS}`);
    expect(task.button("Change limit")).toBeUndefined();
    expect(task.button("Dismiss")).toBeDefined();
  });

  it("#6473: changing to Member hides the previous owner's weekly usage without a new read", async () => {
    const task = await mount();
    expect(task.says()).toBe(PAUSED);
    const reads = task.reads.length;
    await task.change({}, { canManage: false, cantRunComputer: true, connectedAt: 2 });
    await task.pass(3 * TICK);
    expect(task.says()).toBeNull();
    expect(task.reads).toHaveLength(reads);
    task.answers(week({ used: 0 }));
    await task.change({}, { canManage: true, connectedAt: 3 });
    expect(task.says()).toBeNull();
    expect(task.reads).toHaveLength(reads + 1);
  });

  it("#6473: a Member's app never asks for the use the engine keeps from them", async () => {
    const task = await mount({
      answer: new Error("Only a Manager or the owner can see this."),
      connection: { canManage: false, cantRunComputer: true },
    });
    await task.pass(3 * TICK);
    expect(task.reads).toEqual([]);
    expect(task.says()).toBeNull();
  });

  it("#6473: a dropped connection leaves it where it is, with nothing to press but Dismiss", async () => {
    const task = await mount();
    await task.change({}, { status: "reconnecting" });
    expect(task.says()).toBe(PAUSED);
    expect(task.button("Change limit")?.props.disabled).toBe(true);
    // Back, and the week not read yet: the note doesn't go and come again.
    task.answers(new Error("Not yet."));
    await task.change({}, { status: "connected", connectedAt: 2 });
    expect(task.says()).toBe(PAUSED);
    task.answers(week({ used: 0 }));
    await task.pass(TICK);
    expect(task.says()).toBeNull();
  });

  it("#6473: a week that passed while the app was away is never warned of, also before the new one is read", async () => {
    const task = await mount();
    await task.change({}, { status: "reconnecting" });
    await task.pass(NEXT + 2 * 864e5 - NOON);
    expect(task.says()).toBeNull();
    task.answers(new Error("Not yet."));
    await task.change({}, { status: "connected", connectedAt: 2 });
    expect(task.says()).toBeNull();
    // Nor is the new week, until the bot has reached its limit in it.
    task.answers(week({ from: NEXT, resetsAt: NEXT + 7 * 864e5, used: 999 }));
    await task.pass(TICK);
    expect(task.says()).toBeNull();
  });

  it("#6473: with no limit, nothing is read", async () => {
    const task = await mount({ weekLimit: null });
    await task.pass(TICK);
    expect(task.reads).toEqual([]);
    expect(task.says()).toBeNull();
  });
});
