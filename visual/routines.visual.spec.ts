// The Routines view on the engine (docs/design/automation.md) against approved baselines, in
// light and dark at 1440, 1100 and 800 px and at phone width: the schedule, one bot's routines, a
// routine's page with its runs, a run with its conversation and one without, the calendar, every
// routine's runs, and a template opened in the editor.
// The fixture's routines are made up (apps/desktop/src/fixture/routines.ts).
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, settle, SIZES, THEMES } from "./fixture.ts";
import type { BridgeCommand, ClawtrateBridge } from "../packages/core/src/bridge.ts";
import type { RoutineHistory } from "../packages/core/src/index.ts";
import type { Fixture } from "./link-chips-helpers.ts";
import { onEngine } from "./routines-helpers.ts";
import { pickFrom } from "../e2e/pick-from.ts";

type Scene = { name: string; query: string; ready: (page: Page, phone: boolean) => Promise<void> };

const view = (page: Page) => page.getByTestId("routines-view");

async function routines(page: Page, phone: boolean) {
  if (phone) await page.getByRole("button", { name: "Back to bots" }).click();
  await page.getByRole("button", { name: "Routines", exact: true }).click();
  await expect(view(page).getByTestId("routine-row").first()).toBeVisible();
}

const routinePage = (name: string) => async (page: Page, phone: boolean) => {
  await routines(page, phone);
  await view(page).getByTestId("routine-row").filter({ hasText: name }).click();
  await expect(view(page).getByTestId("run-row").first()).toBeVisible();
};

// "Show sessions from other tools" on, so a routine's latest run is a row under its bot (F-193).
// A device that reads, as these scenes were drawn: a routine pressed opens its page.
const ROUTINES = "scene=main&routines=on&others=show";
const ON = `${ROUTINES}&access=read`;

const SCENES: Scene[] = [
  { name: "list", query: ON, ready: routines },
  {
    name: "one-bot",
    query: ON,
    ready: async (page, phone) => {
      await routines(page, phone);
      await pickFrom(view(page).getByRole("button", { name: /^Bots: / }), "Otto");
    },
  },
  { name: "page", query: ON, ready: routinePage("Morning digest") },
  {
    name: "run",
    query: ON,
    ready: async (page, phone) => {
      await routinePage("Morning digest")(page, phone);
      await view(page).getByTestId("run-row").first().click();
      await expect(view(page).getByTestId("scheduled-message")).toBeVisible();
    },
  },
  {
    name: "run-not-kept",
    query: ON,
    ready: async (page, phone) => {
      await routinePage("Nightly backup check")(page, phone);
      await view(page).getByTestId("run-row").nth(1).click();
      await expect(view(page).getByTestId("run-not-kept")).toBeVisible();
    },
  },
  {
    name: "calendar",
    query: ON,
    ready: async (page, phone) => {
      await routines(page, phone);
      await view(page).getByRole("button", { name: "Calendar", exact: true }).click();
      await expect(page.getByTestId("calendar")).toBeVisible();
    },
  },
  {
    name: "history",
    query: ON,
    ready: async (page, phone) => {
      await routines(page, phone);
      await view(page).getByRole("button", { name: "History", exact: true }).click();
      await expect(view(page).getByTestId("history-row").first()).toBeVisible();
    },
  },
  {
    name: "template",
    query: ROUTINES,
    ready: async (page, phone) => {
      await routines(page, phone);
      await view(page).getByRole("button", { name: "Use the Reading roundup template" }).click();
      await expect(page.getByTestId("routine-editor")).toBeVisible();
    },
  },
];

for (const size of SIZES) {
  for (const theme of THEMES) {
    test.describe(`${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));
      for (const scene of SCENES) {
        test(`routines: ${scene.name}`, async ({ page }) => {
          await openFixture(page, scene.query, theme);
          await onEngine(page);
          await scene.ready(page, size.phone === true);
          await settle(page);
          await expect(page).toHaveScreenshot(`routines-${scene.name}-${theme}-${size.name}.png`);
        });
      }
    });
  }
}

test.describe("routine rows", () => {
  test.use(
    contextFor(
      SIZES.find((size) => size.name === "1440")!,
      "dark",
    ),
  );
  test("a row ends in its switch and its menu, and a schedule with no plain form reads Custom schedule", async ({
    page,
  }) => {
    await openFixture(page, ROUTINES, "dark");
    await onEngine(page);
    await routines(page, false);
    const rows = view(page).getByTestId("routine-row");
    await expect(rows.first().getByRole("switch")).toHaveCount(1);
    await expect(rows.first().getByRole("button", { name: /^More for / })).toHaveCount(1);
    // No expression on the first level: it is on the routine's page.
    await expect(view(page).locator(".r-rows .r-mono")).toHaveCount(0);
    await expect(rows.filter({ hasText: "Certificate renewal" })).toContainText("Custom schedule");
  });
});

test.describe("a skipped brief in History at phone width", () => {
  test.use(contextFor(SIZES.find((size) => size.phone)!));
  test("#5962: a bot's name comes first and whole, and the reason wraps under it", async ({
    page,
  }) => {
    await openFixture(page, ON, "dark");
    await onEngine(page);
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: ClawtrateBridge & Fixture;
      };
      clawtrateFixture.setState((state) => ({
        ...state,
        bots: state.bots.map((bot) => ({ ...bot, name: "Otto of the upstairs media room" })),
      }));
      const invoke = clawtrateFixture.invoke.bind(clawtrateFixture);
      clawtrateFixture.invoke = (async (command: BridgeCommand) => {
        const answer = await invoke(command as never);
        if (command.type !== "readRoutineHistory") return answer;
        const history = answer as RoutineHistory;
        return {
          ...history,
          runs: history.runs.map((run) => ({
            ...run,
            status: "skipped",
            skip: "empty",
            error: "nothing new.",
          })),
        };
      }) as ClawtrateBridge["invoke"];
    });
    await routines(page, true);
    await view(page).getByRole("button", { name: "History", exact: true }).click();
    const line = view(page).getByTestId("history-row").first().locator(".r-row-line");
    await expect(line).toHaveText("Otto of the upstairs media room · Skipped: nothing new.");
    expect(await line.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  });
});
