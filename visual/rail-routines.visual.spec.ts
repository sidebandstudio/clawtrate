// A routine's runs under one row of the sidebar (#3011), closed and open, and what holds the list
// while someone is at it: a pointer over it, or the keyboard in it.
import type { ClawtrateBridge, ClawtrateState, Task } from "../packages/core/src/index.ts";
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  settle,
  showList,
  SIZES,
  THEMES,
} from "./fixture.ts";
import { railOnEngine } from "./rail-engine.ts";

const MINUTE = 60_000;

const run = (id: string, routine: Task["routine"] & object, more: Partial<Task> = {}): Task => ({
  key: `agent:otto:${id}`,
  botId: "otto",
  sessionId: id,
  preview: null,
  unread: false,
  title: routine.name,
  updatedAt: routine.at,
  status: "done",
  activityAt: null,
  routine,
  ...more,
});
const at = (name: string, minutes: number) => ({
  id: name,
  name,
  at: NOW.getTime() - minutes * MINUTE,
});
const RUNS: Task[] = [
  run("brief-0", at("Morning brief", 9 * 60 + 40), { unread: true }),
  run("brief-1", at("Morning brief", 9 * 60 + 40 + 1440), { status: "failed" }),
  run("brief-2", at("Morning brief", 9 * 60 + 40 + 2 * 1440)),
  run("disk-0", at("Check disk space", 12), { status: "waiting", waitingFor: "approval" }),
  run("disk-1", at("Check disk space", 12 + 1440)),
  run("photos-0", { ...at("Sort the new photos", 5 * 1440), deleted: true }),
];

/** Adds `runs` to the bot's tasks; with `updatedAt`, its first task has a new reply from then. */
const setTasks = (page: Page, bot: string, runs: Task[], updatedAt?: number) =>
  page.evaluate(
    ({ bot, runs, updatedAt }) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: ClawtrateBridge & {
          setState(change: (state: ClawtrateState) => ClawtrateState): void;
        };
      };
      clawtrateFixture.setState((state) => ({
        ...state,
        tasksByBot: {
          ...state.tasksByBot,
          [bot]: [
            ...(state.tasksByBot[bot] ?? []).map((task, index) =>
              updatedAt !== undefined && index === 0 ? { ...task, updatedAt, unread: true } : task,
            ),
            ...runs,
          ],
        },
      }));
    },
    { bot, runs, updatedAt },
  );

async function open(page: Page, theme: "light" | "dark" = "dark") {
  await openFixture(page, `scene=rail-write&${OTTO_DISK}`, theme);
  await railOnEngine(page);
  await setTasks(page, "otto", RUNS);
  await showList(page);
}

const list = (page: Page) => page.getByRole("list", { name: "Otto's tasks" });
const row = (page: Page, name: string) =>
  list(page).getByTestId("routine-runs").filter({ hasText: name });
const botOrder = (page: Page) =>
  page.locator(".rail-roster > .bot-group > .bot-head > .bot .bot-name").allTextContents();

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  for (const theme of THEMES) {
    test.describe(`${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));
      test("#3011: a routine's runs stand in one row, and a press lists them under it", async ({
        page,
      }) => {
        await open(page, theme);
        await expect(list(page).getByTestId("routine-runs")).toHaveCount(3);
        await settle(page);
        await expect(page).toHaveScreenshot(`rail-routines-closed-${theme}-${size.name}.png`);
        await row(page, "Morning brief").click();
        await expect(list(page).locator("li[data-run]")).toHaveCount(3);
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(`rail-routines-open-${theme}-${size.name}.png`);
        // A run opens its own conversation.
        await list(page).locator("li[data-run]").getByTestId("task").first().click();
        await expect(page.locator("h1.task-line")).toContainText("Morning brief");
      });
    });
  }
}

test.describe("1440", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));

  test("#3011: the arrows walk a routine's row and its open runs, and Enter opens and closes it", async ({
    page,
  }) => {
    await open(page);
    const brief = row(page, "Morning brief");
    const runs = list(page).locator("li[data-run]").getByTestId("task");
    await brief.focus();
    await page.keyboard.press("Enter");
    await expect(brief).toHaveAttribute("aria-expanded", "true");
    await expect(brief).toBeFocused();
    for (const index of [0, 1, 2]) {
      await page.keyboard.press("ArrowDown");
      await expect(runs.nth(index)).toBeFocused();
    }
    for (const _ of [1, 2, 3]) await page.keyboard.press("ArrowUp");
    await expect(brief).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(brief).toHaveAttribute("aria-expanded", "false");
    await expect(runs).toHaveCount(0);
  });

  test("#3011: the bots keep their places while the pointer is over the list, and take the new order once it leaves", async ({
    page,
  }) => {
    await open(page);
    const before = await botOrder(page);
    const last = before.at(-1)!;
    expect(last).toMatch(/^Quartermaster/);
    await page.getByTestId("bot").first().hover();
    await setTasks(page, "quartermaster", [], NOW.getTime());
    await expect(page.getByTestId("bot").filter({ hasText: last })).toHaveAccessibleName(/unread/);
    expect(await botOrder(page)).toEqual(before);
    await page.mouse.move(900, 400);
    await expect
      .poll(() => botOrder(page).then((names) => names.indexOf(last)))
      .toBeLessThan(before.length - 1);
  });

  test("#3011: a routine that ran moves no bot up; a bot waiting for the person comes first", async ({
    page,
  }) => {
    await openFixture(page, `scene=rail-write&${OTTO_DISK}`);
    await railOnEngine(page);
    const before = await botOrder(page);
    const last = before.at(-1)!;
    const ran = {
      ...run("round-0", at("Errands", 0)),
      key: "agent:quartermaster:round-0",
      botId: "quartermaster",
    };
    await setTasks(page, "quartermaster", [ran]);
    await expect(page.getByTestId("bot").filter({ hasText: last })).toHaveCount(1);
    expect(await botOrder(page)).toEqual(before);
    const waits = { ...ran, key: "agent:quartermaster:round-1", status: "waiting" as const };
    await setTasks(page, "quartermaster", [{ ...waits, waitingFor: "question" }]);
    await expect.poll(() => botOrder(page).then((names) => names[0])).toBe(last);
  });
});
