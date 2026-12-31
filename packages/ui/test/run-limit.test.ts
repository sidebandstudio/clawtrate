// A bot's daily run limit (#4319): its card in the bot's settings, pressed and typed in over a
// stand-in engine, the line in its chat, and how a skipped run reads.
import type { BotRuns, Routine, RoutineRun } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RunLimit, RunsUsedLine } from "../src/bots/RunLimit.tsx";
import { TellInRail } from "../src/newest-change.ts";
import { runsUsedWords } from "../src/bots/run-limit-words.ts";
import { requestBotSettings, settlement } from "../src/bots/settings-request.ts";
import type * as SettingsRequest from "../src/bots/settings-request.ts";
import { runOutcome } from "../src/routines/schedule.ts";
import { rowLabel } from "../src/routines/Schedule.tsx";

type Instance = {
  type: unknown;
  props: Record<string, unknown> & { children?: unknown };
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};

const connection = { status: "connected", canManage: true };
vi.mock("../src/bridge.tsx", () => ({
  useClawtrateState: () => ({ connection }),
}));
vi.mock("../src/bots/settings-request.ts", async (original) => ({
  ...(await original<typeof SettingsRequest>()),
  requestBotSettings: vi.fn(),
}));

/** The midnight that starts Dec 9 here. */
const MIDNIGHT = new Date(2026, 11, 9).getTime();
const HOUR = 3_600_000;

let tree: Renderer | null = null;
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = null;
  connection.canManage = true;
  vi.clearAllMocks();
});

/** The card, over an engine whose record is `runsADay`: each save waits for the test's answer. */
async function card(runsADay: number | null, admin = true) {
  const saves: { to: number | null; answer(): void; refuse(words: string): void }[] = [];
  let used = 7;
  let resetsAt = MIDNIGHT;
  const read = vi.fn<() => Promise<BotRuns>>(() => Promise.resolve({ runsADay, used, resetsAt }));
  const told: string[] = [];
  const props = {
    botId: "otto",
    name: "Otto",
    runsADay,
    admin,
    ranKey: "a",
    now: MIDNIGHT - HOUR,
    read,
    save: (to: number | null) =>
      new Promise<void>((answer, reject) =>
        saves.push({ to, answer, refuse: (words) => reject(new Error(words)) }),
      ),
  };
  const tell = ({ text }: { text: string }) => void told.push(text);
  const drawn = () =>
    createElement(TellInRail.Provider, { value: tell }, createElement(RunLimit, props));
  await act(() => {
    tree = create(drawn());
  });
  const find = (test: (node: Instance) => boolean) => tree!.root.findAll(test)[0];
  const toggle = () => find((node) => node.props.role === "switch")!;
  const field = () => find((node) => node.type === "input");
  const text = (node: Instance | undefined) => [node?.props.children].flat().join("");
  return {
    saves,
    told,
    /** The person goes to another page. */
    away: () => act(() => tree!.update(createElement("div"))),
    read,
    field,
    toggle,
    ran: (runs: number) => (used = runs),
    turnDay: () => {
      used = 0;
      resetsAt += 24 * HOUR;
    },
    draw: (more: Partial<typeof props>) =>
      act(() => {
        Object.assign(props, more);
        tree!.update(drawn());
      }),
    press: () => act(() => (toggle().props.onClick as () => void)()),
    type: (value: string) =>
      act(() => (field()!.props.onChange as (event: unknown) => void)({ target: { value } })),
    leave: () => act(() => (field()!.props.onBlur as () => void)()),
    key: (key: string) => {
      const event = { key, preventDefault: vi.fn() };
      return act(() => (field()!.props.onKeyDown as (event: unknown) => void)(event));
    },
    answer: (change: () => void) => act(async () => change()),
    line: () => text(find((node) => node.props.id === "bot-run-limit-line")),
    used: () => text(find((node) => node.props.id === "bot-runs-used")),
    tone: () => find((node) => node.props.id === "bot-runs-used")!.props["data-tone"],
    error: () => text(find((node) => node.props.role === "alert")),
  };
}

describe("a bot's daily run limit in its settings", () => {
  it("#4319: off, it reads nothing; turned on it is 20 runs a day, and back on it is the number it was", async () => {
    const e = await card(null);
    expect(e.toggle().props["aria-checked"]).toBe(false);
    expect(e.line()).toBe("Otto runs as often as its routines and other bots ask.");
    expect(e.field()).toBeUndefined();
    expect(e.read).not.toHaveBeenCalled();

    await e.press();
    expect(e.saves.map(({ to }) => to)).toEqual([20]);
    // What was chosen shows at once.
    expect(e.toggle().props["aria-checked"]).toBe(true);
    expect(e.field()!.props.value).toBe("20");
    expect(e.line()).toBe(
      "At the limit, its routines are skipped and other bots can't message it.",
    );
    expect(e.used()).toBe("7 of 20 used today. Starts again at midnight.");
    await e.draw({ runsADay: 20 });
    await e.answer(e.saves[0]!.answer);

    await e.draw({ runsADay: 5 });
    await e.press();
    await e.draw({ runsADay: null });
    await e.answer(e.saves[1]!.answer);
    await e.press();
    expect(e.saves.map(({ to }) => to)).toEqual([20, null, 5]);
  });

  it("#4319: a number is saved as its field is left or on Enter, once, and only when it is another", async () => {
    const e = await card(20);
    await e.leave();
    await e.type("20");
    await e.leave();
    expect(e.saves).toEqual([]);
    await e.type("30");
    expect(e.saves).toEqual([]);
    await e.key("Enter");
    await e.leave();
    expect(e.saves.map(({ to }) => to)).toEqual([30]);
    expect(e.field()!.props.value).toBe("30");
    // Typed over before the first is answered: the last one typed stays.
    await e.type("40");
    await e.leave();
    await e.answer(e.saves[0]!.answer);
    expect(e.field()!.props.value).toBe("40");
    await e.type("9");
    await e.key("Escape");
    await e.leave();
    expect(e.saves).toHaveLength(2);
  });

  it("#4319: a number typed and then the switch pressed turns it off, after the number", async () => {
    const e = await card(20);
    await e.type("30");
    await e.leave();
    await e.press();
    expect(e.saves.map(({ to }) => to)).toEqual([30, null]);
    expect(e.toggle().props["aria-checked"]).toBe(false);
  });

  it.each(["0", "1001", "2.5", ""])(
    "#4319: %j is not saved, and the field says what is",
    async (typed) => {
      const e = await card(20);
      await e.type(typed);
      await e.leave();
      expect(e.saves).toEqual([]);
      expect(e.error()).toBe("Use a whole number from 1 to 1,000.");
      expect(e.field()!.props["aria-invalid"]).toBe(true);
      await e.key("Escape");
      expect(e.error()).toBe("");
      expect(e.field()!.props.value).toBe("20");
    },
  );

  it("#4319: a refused change says why and shows what the record has", async () => {
    const e = await card(20);
    await e.press();
    await e.answer(() => e.saves[0]!.refuse("That bot does not exist."));
    expect(e.error()).toBe("That bot does not exist.");
    expect(e.toggle().props["aria-checked"]).toBe(true);
  });

  it("#7306: a number that isn't saved stays in its field with why, and Escape puts the saved one back", async () => {
    const e = await card(20);
    await e.type("30");
    await e.key("Enter");
    expect(e.field()!.props.value).toBe("30");
    await e.answer(() => e.saves[0]!.refuse("No room."));
    expect(e.field()!.props.value).toBe("30");
    expect(e.error()).toBe("No room.");
    // Entered again, it is tried again.
    await e.key("Enter");
    expect(e.saves.map(({ to }) => to)).toEqual([30, 30]);
    expect(e.error()).toBe("");
    await e.answer(() => e.saves[1]!.refuse("No room."));
    await e.key("Escape");
    expect(e.field()!.props.value).toBe("20");
    expect(e.error()).toBe("");
    expect(e.told).toEqual([]);
  });

  it("#7306: a number typed since stays as it is when the one before isn't saved", async () => {
    const e = await card(20);
    await e.type("30");
    await e.key("Enter");
    await e.type("4");
    await e.answer(() => e.saves[0]!.refuse("No room."));
    expect(e.field()!.props.value).toBe("4");
  });

  it.each([
    ["before", [0, 1]],
    ["after", [1, 0]],
  ])(
    "#7306: turned off right after a number, the number's failure %s that is saved says nothing",
    async (_, order) => {
      const e = await card(20);
      await e.type("30");
      await e.leave();
      await e.press();
      for (const at of order) {
        const { answer, refuse } = e.saves[at]!;
        await e.answer(at === 0 ? () => refuse("No room.") : answer);
        if (at === 1) await e.draw({ runsADay: null });
      }
      expect(e.toggle().props["aria-checked"]).toBe(false);
      expect(e.error()).toBe("");
      expect(e.told).toEqual([]);
    },
  );

  it("#7306: a change that fails once the person is on another page is told there, but for one a later change replaced", async () => {
    const e = await card(20);
    await e.type("30");
    await e.leave();
    await e.away();
    await e.answer(() => e.saves[0]!.refuse("No room."));
    expect(e.told).toEqual(["Couldn't change Otto's daily run limit. No room."]);

    await e.draw({});
    await e.type("40");
    await e.leave();
    await e.away();
    // Back on it, another number is typed before the first is answered.
    await e.draw({});
    await e.type("50");
    await e.leave();
    await e.answer(() => e.saves[1]!.refuse("No room."));
    expect(e.error()).toBe("");
    await e.answer(e.saves[2]!.answer);
    expect(e.saves.map(({ to }) => to)).toEqual([30, 40, 50]);
    expect(e.told).toHaveLength(1);
  });

  it("#4319: the count is read again after a run and when the next day starts, and is amber at the limit", async () => {
    const e = await card(20);
    expect(e.tone()).toBeUndefined();
    e.ran(20);
    await e.draw({ now: MIDNIGHT - 1 });
    expect(e.read).toHaveBeenCalledTimes(1);
    await e.draw({ ranKey: "b" });
    expect(e.used()).toBe("All 20 used today. Starts again at midnight.");
    expect(e.tone()).toBe("warn");
    e.ran(0);
    await e.draw({ now: MIDNIGHT });
    expect(e.read).toHaveBeenCalledTimes(3);
    expect(e.used()).toMatch(/^0 of 20 used today\./u);
  });

  it("#4319: the count is read again after midnight until the engine's own day has turned", async () => {
    const e = await card(20);
    e.ran(20);
    // The engine's clock is behind this one: its first answer is still the old day's.
    await e.draw({ now: MIDNIGHT });
    expect(e.used()).toBe("All 20 used today. Starts again at midnight.");
    e.turnDay();
    await e.draw({ now: MIDNIGHT + 15_000 });
    expect(e.used()).toBe("0 of 20 used today. Starts again at midnight.");
    const reads = e.read.mock.calls.length;
    await e.draw({ now: MIDNIGHT + 30_000 });
    expect(e.read).toHaveBeenCalledTimes(reads);
  });

  it("#4319: with no count from the engine, none shows", async () => {
    const e = await card(20);
    e.read.mockRejectedValueOnce(new Error("Gone."));
    await e.draw({ ranKey: "b" });
    expect(e.used().trim()).toBe("");
  });

  it("#4319: a viewer who can't manage the bot sees it and can't change it", async () => {
    const e = await card(20, false);
    expect(e.toggle().props.disabled).toBe(true);
    expect(e.field()!.props.disabled).toBe(true);
  });

  it("#4319: the words for what is used, and when it starts again on this device's clock", () => {
    const words = (used: number, limit: number, resetsAt = MIDNIGHT) =>
      runsUsedWords({ used, resetsAt }, limit);
    expect(words(18, 20)).toEqual({
      text: "18 of 20 used today. Starts again at midnight.",
      full: false,
    });
    expect(words(23, 20, MIDNIGHT + 3 * HOUR)).toEqual({
      text: "23 used today, 3 over the limit. Starts again at 3:00 AM.",
      full: true,
    });
    expect(words(1, 1)).toEqual({
      text: "1 of 1 used today. Starts again at midnight.",
      full: true,
    });
  });
});

describe("the line that a bot's runs are used", () => {
  const said =
    "Otto has used its 20 runs for today. Routines and other bots can start it again tomorrow.";
  const buttons = () => tree!.root.findAll((node) => node.type === "button");
  const show = () =>
    act(() => {
      tree = create(createElement(RunsUsedLine, { botId: "otto", text: said }));
    });

  it("#4319: says the engine's words, and Change limit opens the bot's settings on it", async () => {
    await show();
    expect(tree!.root.findAll((node) => node.props.role === "status")[0]!.props.children).toBe(
      said,
    );
    await act(() => (buttons()[0]!.props.onClick as () => void)());
    expect(requestBotSettings).toHaveBeenCalledExactlyOnceWith("otto", "run-limit");
  });

  it("#4319: offers no Change limit to someone who can't change the bot", async () => {
    connection.canManage = false;
    await show();
    expect(buttons()).toEqual([]);
  });

  it("#4319: lands on the number, or on the switch once the limit is off, and waits for the page", () => {
    const request = { botId: "otto", part: "run-limit" as const, seq: 1 };
    const NUMBER = "[data-bs='runs-a-day']";
    const SWITCH = "[data-bs='run-limit']";
    expect(settlement(request, "otto", () => null)).toBeNull();
    expect(settlement(request, "otto", () => "usable")).toEqual({ focus: NUMBER, press: false });
    expect(settlement(request, "otto", (s) => (s === SWITCH ? "usable" : null))).toEqual({
      focus: SWITCH,
      press: false,
    });
    expect(settlement(request, "otto", () => "disabled")).toEqual({ focus: null, press: false });
  });
});

describe("a routine skipped for its bot's limit", () => {
  it("#4319: its run says why in History", () => {
    const run = { status: "skipped", error: "Its bot had used its 20 runs for the day." };
    expect(runOutcome({ ...run, skip: "run-limit" } as RoutineRun, true)).toEqual({
      text: "Skipped: its bot had used its 20 runs for the day.",
      mark: "stopped",
    });
  });

  it("#4319: a one-time one stays in the list as skipped, one a person paused doesn't say so", () => {
    const once = {
      name: "Remind me",
      enabled: false,
      schedule: { kind: "at", at: "2026-12-08T15:00:00Z", expr: null, tz: null, everyMs: null },
      runningAt: null,
      nextRunAt: null,
      lastStatus: "skipped",
      lastSkip: "run-limit",
    } as unknown as Routine;
    expect(rowLabel(once, "Otto", MIDNIGHT)).toMatch(/, skipped$/u);
    const daily = {
      ...once,
      schedule: { ...once.schedule, kind: "every", everyMs: HOUR },
    } as Routine;
    expect(rowLabel(daily, "Otto", MIDNIGHT)).not.toContain("skipped");
  });

  it("#4808: a one-time one the engine marks as not run says which limit it came at", () => {
    const once = {
      name: "Remind me",
      enabled: false,
      schedule: { kind: "at", at: "2026-12-08T15:00:00Z", expr: null, tz: null, everyMs: null },
      runningAt: null,
      nextRunAt: null,
      lastStatus: "skipped",
      lastSkip: "run-limit",
      notRun: "run-limit",
    } as unknown as Routine;
    expect(rowLabel(once, "Otto", MIDNIGHT)).toMatch(/, didn't run at its bot's daily run limit$/u);
    const week = { ...once, lastSkip: "week-limit", notRun: "week-limit" } as Routine;
    expect(rowLabel(week, "Otto", MIDNIGHT)).toMatch(/, didn't run at its bot's weekly limit$/u);
  });
});
