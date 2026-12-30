import type { AppSummary, Task } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { clockWithSeconds, listDay } from "../src/format.ts";
import { appTask, keptApps, railApps } from "../src/apps/nav.ts";
import { activityValue, deleteBody, entryFacts, reviewLines } from "../src/apps/words.ts";

const app = (name: string, rest: Partial<AppSummary> = {}): AppSummary => ({
  id: name,
  botId: "pip",
  name,
  icon: "box",
  tint: "blue",
  saved: true,
  taskId: null,
  pinnedAt: null,
  openedAt: null,
  version: 1,
  proposed: null,
  changed: 0,
  updatedAt: 0,
  ...rest,
});
const names = (apps: AppSummary[]) => apps.map((each) => each.name);

describe("#6634: which apps are listed, and where", () => {
  it("the library has the pinned in the order they were pinned, then the rest by name, and none not kept", () => {
    expect(
      names(
        keptApps([
          app("Trips"),
          app("Budget"),
          app("Later", { pinnedAt: 2 }),
          app("First", { pinnedAt: 1 }),
          app("Draft", { saved: false, pinnedAt: 0 }),
        ]),
      ),
    ).toEqual(["First", "Later", "Budget", "Trips"]);
  });

  it("the sidebar has the pinned and then those opened last, five together, never one not opened", () => {
    const apps = [
      app("P1", { pinnedAt: 1 }),
      app("P2", { pinnedAt: 2, openedAt: 99 }),
      app("A", { openedAt: 10 }),
      app("B", { openedAt: 40 }),
      app("C", { openedAt: 30 }),
      app("D", { openedAt: 20 }),
      app("Never"),
    ];
    expect(names(railApps(apps))).toEqual(["P1", "P2", "B", "C", "D"]);
  });

  it("opening one the sidebar lists moves none of them", () => {
    const apps = [app("A", { openedAt: 1 }), app("B", { openedAt: 2 }), app("C", { openedAt: 3 })];
    const opened = apps.map((each) => (each.id === "A" ? { ...each, openedAt: 9 } : each));
    expect(names(railApps(opened))).toEqual(names(railApps(apps)));
  });

  it("more pinned than fit leave no room for the rest", () => {
    const pinned = [1, 2, 3, 4, 5, 6].map((at) => app(`P${at}`, { pinnedAt: at }));
    expect(names(railApps([...pinned, app("A", { openedAt: 9 })]))).toEqual([
      "P1",
      "P2",
      "P3",
      "P4",
      "P5",
    ]);
  });

  it("an app's chat is the task it was made in while its bot has it, else the bot's own", () => {
    const made = app("Gym", { taskId: "gym-task" });
    expect(appTask(made, { pip: [{ key: "gym-task" } as Task] })).toBe("gym-task");
    expect(appTask(made, { otto: [{ key: "gym-task" } as Task], pip: [] })).toBeNull();
    expect(appTask(app("Page"), { pip: [{ key: "gym-task" } as Task] })).toBeNull();
  });
});

it("#6634: Delete says how many entries go, and says so without a number it couldn't read", () => {
  expect(deleteBody(1214)).toBe("Its 1,214 entries go for good after 30 days.");
  expect(deleteBody(1)).toBe("Its 1 entry goes for good after 30 days.");
  expect(deleteBody(0)).toBe("It holds no entries. It goes for good after 30 days.");
  expect(deleteBody(null)).toBe("What you keep in it goes for good after 30 days.");
});

it("#6634: the activity uses local days, choice words and yes or no for the app’s fields", () => {
  expect(activityValue("date", "2019-01-02")).toBe(listDay(new Date(2019, 0, 2, 12).getTime()));
  expect(activityValue("yesno", false)).toBe("No");
  expect(activityValue("number", null)).toBe("Empty");
  expect(
    entryFacts([
      { label: "Side", type: "choice", value: "Right" },
      { label: "Done", type: "yesno", value: true },
    ]),
  ).toBe("Side Right · Done Yes");
});

it("#6634: changed times show seconds only when the day and minute would look the same", () => {
  const start = new Date(2019, 0, 2, 10, 15, 5).getTime();
  const end = start + 12_000;
  expect(activityValue("time", start, end)).toContain(clockWithSeconds(start));
  expect(activityValue("time", end, start)).toContain(clockWithSeconds(end));
  for (const other of [start + 60_000, start + 86_400_000, null]) {
    expect(activityValue("time", start, other)).toBe(activityValue("time", start));
  }
});

it("#7302: the bar names a filtered entry and shows the current and proposed values", () => {
  expect(
    reviewLines(
      [
        {
          key: "sets",
          label: "Sets",
          one: "set",
          fields: [
            { key: "day", label: "Day", type: "text" },
            { key: "reps", label: "Reps", type: "number" },
          ],
        },
      ],
      {
        items: [
          {
            op: { op: "update", id: "b", was: { reps: 2 }, set: { reps: 4 } },
            now: { collection: "sets", values: { day: "Tuesday", reps: 6 } },
          },
        ],
      },
    ),
  ).toEqual(["Sets · Day Tuesday · Reps 6 → 4"]);
});
