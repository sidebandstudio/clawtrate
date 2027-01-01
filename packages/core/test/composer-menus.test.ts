import { describe, expect, it } from "vitest";
import {
  atMenuRows,
  MAX_MENU_ROWS,
  MAX_SHOWN,
  mentionRows,
  threadMentionRows,
} from "../src/composer-menus.ts";

describe("the composer's menus", () => {
  it("F-070: @ lists the bots, then the routines the gateway keeps, never its own heartbeat", () => {
    const cron = {
      jobs: [
        { displayName: "Heartbeat (main)", payload: { kind: "heartbeat" }, enabled: true },
        { displayName: "Morning disk check", payload: { kind: "agentTurn" }, enabled: false },
      ],
    };
    expect(mentionRows([{ id: "otto", name: "Otto" }], cron)).toEqual([
      { kind: "bot", name: "Otto", description: null, insert: "@Otto", botId: "otto" },
      {
        kind: "routine",
        name: "Morning disk check",
        description: "Paused",
        insert: "@Morning disk check",
      },
    ]);
  });

  it("#9396: @ finds a bot with either kind of apostrophe in its name", () => {
    const bots = [{ id: "m", name: "Mom’s helper" }];
    expect(mentionRows(bots, {}, undefined, "mom's")).toMatchObject([{ name: "Mom’s helper" }]);
  });

  it("#9465: @ finds a bot without the accents in its name", () => {
    const bots = [{ id: "j", name: "José" }];
    expect(mentionRows(bots, {}, undefined, "jose")).toMatchObject([{ name: "José" }]);
  });

  it("F-070: @ filters before cutting to MAX_MENU_ROWS, so a routine past the first 200 is found", () => {
    const cron = {
      jobs: [
        ...Array.from({ length: 249 }, (_, n) => ({
          displayName: `Routine ${String(n).padStart(3, "0")}`,
          payload: { kind: "agentTurn" },
          enabled: true,
        })),
        { displayName: "Zebra audit", payload: { kind: "agentTurn" }, enabled: true },
      ],
    };
    expect(mentionRows([{ id: "otto", name: "Otto" }], cron)).toHaveLength(MAX_MENU_ROWS);
    expect(mentionRows([{ id: "otto", name: "Otto" }], cron, undefined, "zebra audit")).toEqual([
      { kind: "routine", name: "Zebra audit", description: null, insert: "@Zebra audit" },
    ]);
  });
});

describe('the "@" menu with tasks', () => {
  const GW = "a".repeat(64);
  const bots = (count: number) => [
    { id: "ada", name: "Ada" },
    ...Array.from({ length: count - 1 }, (_, n) => ({ id: `bot-${n}`, name: `Bot ${n}` })),
  ];
  const tasksOf = (botId: string, count: number, from = 0) =>
    Array.from({ length: count }, (_, n) => ({
      key: `agent:${botId}:${n}`,
      botId,
      title: `${botId} task ${n}`,
      updatedAt: from + n,
    }));
  const menu = (botCount: number, tasks: ReturnType<typeof tasksOf>) =>
    atMenuRows(mentionRows(bots(botCount), null), "ada", tasks, GW, "agent:ada:main", () => null);
  const names = (rows: { name: string }[]) => rows.map((row) => row.name);
  const allBots = (rows: { kind: string }[]) => rows.every((row) => row.kind === "bot");

  it("F-070: a bare @ that fits in the rows shown lists the bots, then every task newest first", () => {
    const tasks = [...tasksOf("ada", 13), ...tasksOf("bot-0", 1, 6.5)];
    expect(menu(5, tasks)).toEqual([
      ...mentionRows(bots(5), null),
      ...threadMentionRows(tasks, GW, "agent:ada:main", () => null),
    ]);
  });

  it("F-070: a bare @ with 60 bots shows the bot's 3 tasks at rows 48 to 50, the other bots' tasks last", () => {
    const rows = menu(60, [...tasksOf("ada", 3), ...tasksOf("bot-0", 2, 10)]);
    expect(allBots(rows.slice(0, 47))).toBe(true);
    expect(names(rows.slice(47, MAX_SHOWN))).toEqual(["ada task 2", "ada task 1", "ada task 0"]);
    expect(allBots(rows.slice(MAX_SHOWN, 63))).toBe(true);
    expect(names(rows.slice(63))).toEqual(["bot-0 task 1", "bot-0 task 0"]);
  });

  it("F-070: a bare @ with 60 bots and 25 of the bot's tasks shows 40 bots, then its 10 newest", () => {
    const rows = menu(60, tasksOf("ada", 25)).slice(0, MAX_SHOWN);
    expect(allBots(rows.slice(0, 40))).toBe(true);
    expect(names(rows.slice(40))).toEqual(
      Array.from({ length: 10 }, (_, n) => `ada task ${24 - n}`),
    );
  });
});
