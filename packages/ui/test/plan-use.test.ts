// What used the plans, from what the engine answers: each card's shares are of one plan, a run that
// reported nothing is never a zero or a share, and nothing is compared across plans.
import type { GatewayAccount, WorkCounts, WorkUse } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  USE_INFO,
  USE_NOTE,
  planCards,
  countedFromLine,
  type UseGrouping,
} from "../src/usage/plan-use.ts";

const account = (id: string, title: string): GatewayAccount => ({
  id,
  provider: id.split(":")[0]!,
  label: "Default",
  type: null,
  status: "ok",
  expiresAt: null,
  kind: "subscription",
  made: null,
  keptBy: null,
  logoutSupported: false,
  title,
});
const ACCOUNTS = [
  account("codex:codex", "Your ChatGPT plan"),
  account("claude:claude", "Your Claude plan"),
];
const NAMES = {
  bot: (id: string) => ({ pip: "Pip", otto: "Otto", fern: "Fern" })[id] ?? null,
  routine: (id: string) => ({ watering: "Watering check" })[id] ?? null,
  task: (key: string) => (key === "main" ? "Main" : null),
  machine: (id: string) => (id === "m-1" ? "Studio" : null),
};

type Row = WorkCounts["rows"][number];
/** A row of `counted` runs that reported what they used, and `use` over it. */
const row = (botId: string, counted: number, use: Partial<WorkUse> = {}, more?: Partial<Row>) => ({
  botId,
  routineId: null,
  source: "person" as const,
  runs: counted + (use.unreported ?? 0),
  ...more,
  use: {
    taskKey: `task-${botId}`,
    taskTitle: `${botId}'s task`,
    account: "codex:codex",
    counted,
    partly: 0,
    unreported: 0,
    ...use,
  },
});
const tokens = (read: number, reread = 0, written = 0) => ({ tokens: { read, reread, written } });
const usd = (amount: number) => ({ cost: { amount, unit: "USD" } });
const cards = (rows: Row[], by: UseGrouping = "bot") =>
  planCards({ since: 0, rows }, by, NAMES, ACCOUNTS);
/** A card's rows as they read: name, line and share. */
const read = (rows: Row[], by: UseGrouping = "bot", card = 0) =>
  cards(rows, by)![card]!.rows.map(({ name, bot, line, share }) => [
    name,
    bot === undefined ? line : `${bot} · ${line}`,
    share,
  ]);

describe("what used the plans", () => {
  it("#4318: gives each bot its share of the plan, the most first, and says which runs reported nothing or only part", () => {
    expect(
      read([
        row("fern", 0, { unreported: 5 }),
        row("otto", 9, { ...tokens(380), partly: 2 }),
        row("pip", 38, { ...tokens(600, 90_000, 20), unreported: 3 }),
      ]),
    ).toEqual([
      ["Pip", "41 runs · 3 not reported", "62%"],
      ["Otto", "9 runs · 2 reported only part", "38%"],
      // No zero and no share: what it used isn't known.
      ["Fern", "5 runs", "Not reported"],
    ]);
  });

  it("#4318: says under 1% for a little, and never the whole plan while another used some", () => {
    expect(read([row("pip", 1, tokens(9990)), row("otto", 1, tokens(10))])).toEqual([
      ["Pip", "1 run", "99%"],
      ["Otto", "1 run", "Under 1%"],
    ]);
    expect(read([row("pip", 1, tokens(3))])).toEqual([["Pip", "1 run", "100%"]]);
  });

  it("#4318: a card a plan, in Settings' order, each with shares of its own, by the program's own cost where it gives one", () => {
    const claude = { account: "claude:claude" };
    const rows = [
      // Fewer tokens at more cost: a larger model.
      row("pip", 1, { ...claude, ...tokens(10), ...usd(3) }),
      row("otto", 1, { ...claude, ...tokens(900), ...usd(1) }),
      row("otto", 1, tokens(5)),
    ];
    expect(cards(rows)!.map(({ name, agent }) => [name, agent])).toEqual([
      ["Codex", "codex"],
      ["Claude Code", "claude"],
    ]);
    expect(read(rows, "bot", 0)).toEqual([["Otto", "1 run", "100%"]]);
    expect(read(rows, "bot", 1)).toEqual([
      ["Pip", "1 run", "75%"],
      ["Otto", "1 run", "25%"],
    ]);
  });

  it("#4318: a run that reported in another unit than most of its plan's can't be compared, and is never among those not reported", () => {
    const credits = { cost: { amount: 50, unit: "credits" } };
    expect(
      read([
        row("fern", 0, { unreported: 9 }),
        row("otto", 2, credits),
        row("pip", 8, { ...usd(2), unreported: 1 }),
        row("pip", 3, credits),
      ]),
    ).toEqual([
      ["Pip", "12 runs · 1 not reported · 3 can't be compared", "100%"],
      ["Otto", "2 runs", "Can't be compared"],
      ["Fern", "9 runs", "Not reported"],
    ]);
    // Neither is all of its runs: each is counted, and there is still no share.
    expect(read([row("pip", 8, usd(2)), row("otto", 2, { ...credits, unreported: 1 })])[1]).toEqual(
      ["Otto", "3 runs · 1 not reported · 2 can't be compared", "Can't be compared"],
    );
  });

  it("#4318: a cost of 0 beside runs that cost something says nothing of how much they used, unless it did nothing", () => {
    expect(
      read([
        row("pip", 4, { ...usd(2), ...tokens(50) }),
        row("otto", 2, { ...usd(0), ...tokens(900) }),
        row("fern", 1, { ...usd(0), ...tokens(0) }),
      ]),
    ).toEqual([
      ["Pip", "4 runs", "100%"],
      ["Fern", "1 run", "Under 1%"],
      ["Otto", "2 runs", "Can't be compared"],
    ]);
  });

  it("#4318: each program's plan on another machine, and a removed subscription's, are cards of their own", () => {
    const rows = [
      row("pip", 1, { ...tokens(1), worksOn: "removed", account: null }),
      // No subscription here is of this program: the engine's row has its name.
      row("pip", 1, { ...tokens(1), worksOn: "m-1", account: "kiro" }),
      row("pip", 1, { ...tokens(1), worksOn: "m-1" }),
      row("otto", 1, { ...tokens(1), worksOn: "m-1", account: "claude:claude" }),
      row("pip", 1, { ...tokens(1), account: "gone" }),
      row("pip", 1, tokens(1)),
    ];
    expect(cards(rows)!.map(({ name, agent }) => [name, agent])).toEqual([
      ["Codex", "codex"],
      ["A removed subscription", null],
      ["Codex on Studio", "codex"],
      ["Claude Code on Studio", "claude"],
      ["On another computer", null],
      ["Kiro on Studio", "kiro"],
    ]);
  });

  it("#4656: a card has its subscription's one name: its program's, then the name a person gave it", () => {
    const work = { ...account("codex:sub-1", "Work"), label: "Work" };
    const rows = [row("pip", 1, tokens(1)), row("pip", 1, { ...tokens(1), account: work.id })];
    const made = planCards({ since: 0, rows }, "bot", NAMES, [...ACCOUNTS, work])!;
    expect(made.map(({ name }) => name)).toEqual(["Codex", "Codex\u00a0·\u00a0Work"]);
  });

  it("#4318: sums by task with its bot, by routine and by source, each with the same runs", () => {
    const rows = [
      row("pip", 2, { ...tokens(60), taskKey: "main", taskTitle: "Hello" }),
      row("pip", 1, { ...tokens(10), taskTitle: "Garden plan" }),
      row(
        "pip",
        1,
        { ...tokens(30), taskTitle: "Garden plan" },
        { source: "routine", routineId: "watering" },
      ),
    ];
    expect(read(rows, "task")).toEqual([
      // As the sidebar names it; one the sidebar doesn't list has the title the engine gave.
      ["Main", "Pip · 2 runs", "60%"],
      ["Garden plan", "Pip · 2 runs", "40%"],
    ]);
    expect(read(rows, "routine")).toEqual([
      ["Not from a routine", "3 runs", "70%"],
      ["Watering check", "1 run", "30%"],
    ]);
    expect(read(rows, "source")).toEqual([
      ["Your messages", "3 runs", "70%"],
      ["Routines", "1 run", "30%"],
    ]);
  });

  it("#4318: calls a task with no title that the sidebar doesn't list another task", () => {
    const untitled = { ...tokens(1), taskTitle: "" };
    expect(read([row("pip", 1, untitled)], "task")).toEqual([
      ["Another task", "Pip · 1 run", "100%"],
    ]);
    expect(read([row("pip", 1, { ...untitled, taskKey: "main" })], "task")[0]![0]).toBe("Main");
  });

  it("#4318: lists 20 tasks and sums the others in one last row", () => {
    const rows = Array.from({ length: 23 }, (_, n) =>
      row("pip", 1, { ...tokens(n < 20 ? 40 : 10), taskKey: `t${n}`, taskTitle: `Task ${n}` }),
    );
    expect(read(rows, "task")).toHaveLength(21);
    expect(read(rows, "task").at(-1)).toEqual(["3 other tasks", "3 runs", "4%"]);
    expect(read(rows.slice(0, 21), "task").at(-1)![0]).toBe("1 other task");
    expect(read(rows.slice(0, 20), "task")).toHaveLength(20);
  });

  it("#4318: leaves out runs still going and those from before the engine kept this", () => {
    const uncounted = row("otto", 0, {}, { runs: 4 });
    expect(cards([uncounted])).toEqual([]);
    expect(read([uncounted, row("pip", 1, tokens(1))])).toEqual([["Pip", "1 run", "100%"]]);
  });

  it("#4318: gives no card for an engine that doesn't keep what runs use", () => {
    expect(cards([{ botId: "pip", routineId: null, source: "person", runs: 3 }])).toBeNull();
  });

  it("#4318: says what the shares are of, what they leave out, and from when they count", () => {
    expect(USE_NOTE).toBe("Shares of what your bots used, not of your plan's limit.");
    expect(USE_INFO).toContain("Runs that reported nothing aren't in the shares.");
    expect(USE_INFO).toContain(
      "Runs still going, and tasks or bots you deleted, aren't counted either.",
    );
    expect(countedFromLine(new Date(2026, 11, 22, 12).getTime())).toBe(
      "Counted from Dec 22, when Clawtrate started keeping this.",
    );
  });
});
