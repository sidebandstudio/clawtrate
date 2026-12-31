// What other tools started with a bot stays out of its task list by default
// (docs/parity.md F-563). In the fixture that is a routine's latest run, which
// is a row under its bot only with "Show sessions from other tools" on; the
// routine's page opens it either way. Sessions the gateway lists, an API
// client's or a scheduled custom session, are checked through the client
// (packages/core/test/origins.test.ts).
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { expect, test, type Page } from "@playwright/test";
import { contextFor, openFixture, SIZES } from "./fixture.ts";

/** A bot's routine runs, listed with its tasks while it is the open bot. */
const runRows = (page: Page, bot: string) =>
  page.getByRole("list", { name: `${bot}'s tasks` }).getByTestId("routine-task");
const openBot = (page: Page, bot: string) =>
  page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${bot}(,|$)`) })
    .click();

test.use(contextFor(SIZES[0]!));

type Fixture = { setState(change: (state: ClawtrateState) => ClawtrateState): void };

/** "Show sessions from other tools" turned on or off, as the host keeps it. */
const showOthers = (page: Page, on: boolean) =>
  page.evaluate((on) => {
    const fixture = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
    fixture.setState((state) => ({ ...state, showOtherToolSessions: on }));
  }, on);

test("F-563: a routine's runs are not rows in its bot's tasks until Show sessions from other tools is on, which lists them at once, except a failed one; Routines opens them either way", async ({
  page,
}) => {
  await openFixture(page, "scene=main&routines=on&access=read", "light");
  await expect(page.getByTestId("bot").first()).toBeVisible();
  // Otto's and Marlow's routines ran in the last day. By default the rail lists only a run that
  // failed, which the person needs to know about, and it opens that run.
  await page.getByRole("button", { name: "Show 12 more" }).click();
  await expect(runRows(page, "Otto")).toHaveCount(1);
  await expect(runRows(page, "Otto")).toHaveAttribute("data-state", "failed");
  await expect(runRows(page, "Otto").locator(".task-time")).toHaveText("14h");
  await expect(runRows(page, "Otto")).toHaveAccessibleName(
    "Nightly backup check, routine run, failed",
  );
  await openBot(page, "Marlow");
  await expect(page.getByRole("list", { name: "Marlow's tasks" })).toBeVisible();
  await expect(runRows(page, "Marlow")).toHaveCount(0);
  await openBot(page, "Otto");
  await runRows(page, "Otto").click();
  await expect(
    page.getByTestId("routines-view").getByRole("heading", { name: "Nightly backup check" }),
  ).toBeVisible();
  // Routines still opens a run.
  await page.getByRole("button", { name: "Routines", exact: true }).click();
  const view = page.getByTestId("routines-view");
  await expect(view).toBeVisible();
  await view
    .getByRole("button", { name: /Morning digest/ })
    .first()
    .click();
  await expect(view.getByRole("heading", { name: "Morning digest" })).toBeVisible();
  // The switch lists them at once, with nothing read again.
  await showOthers(page, true);
  await expect(runRows(page, "Otto")).toHaveCount(2);
  await openBot(page, "Marlow");
  await expect(runRows(page, "Marlow")).toHaveCount(1);
});

test("F-563: the Settled group lists another tool's settled session once the switch is on, and leaves it out again when off", async ({
  page,
}) => {
  await openFixture(page, "scene=rail-write&bot=otto", "light");
  await page.getByRole("button", { name: "Settled" }).click();
  const archived = page.getByRole("list", { name: "Otto's settled tasks" });
  await expect(archived.getByTestId("archived-task")).toHaveCount(2);
  // The open group reads the list again when the switch changes.
  await showOthers(page, true);
  await expect(archived.getByTestId("archived-task")).toHaveCount(3);
  await expect(
    archived.getByTestId("archived-task").filter({ hasText: "Backup script report" }),
  ).toBeVisible();
  await showOthers(page, false);
  await expect(archived.getByTestId("archived-task")).toHaveCount(2);
});

const searchHit = async (page: Page, query: string, text: string) => {
  await page.keyboard.press("ControlOrMeta+K");
  const palette = page.getByTestId("search-palette");
  await palette.getByRole("combobox").fill(query);
  const hit = palette
    .getByTestId("search-group-messages")
    .getByRole("option")
    .filter({ hasText: text });
  await expect(hit).toBeVisible();
  return { palette, hit };
};

test("F-563: a message found in a task the list doesn't hold opens in its own conversation", async ({
  page,
}) => {
  await openFixture(
    page,
    "scene=main&bot=otto&task=agent:otto:disk-space&search=on&src=unlisted",
    "light",
  );
  const { palette, hit } = await searchHit(page, "transcode", "Old transcode settings");
  await hit.click();
  await expect(palette).toHaveCount(0);
  await expect(page.locator(".transcript [data-found]")).toContainText(
    "The transcode settings from last year are in the old notes folder.",
  );
});

async function removeFromList(page: Page) {
  await page.evaluate(() => {
    const fixture = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
    fixture.setState((state) => ({
      ...state,
      tasksByBot: {
        ...state.tasksByBot,
        otto: (state.tasksByBot.otto ?? []).filter((task) => task.key !== "agent:otto:disk-space"),
      },
    }));
  });
}

test("F-563: a message found before its task left the list still opens in its own conversation", async ({
  page,
}) => {
  // The gateway can filter an active session out of tasksByBot. On the engine
  // the switch only changes the routine rows drawn in the sidebar.
  await openFixture(page, "gateway=on&scene=main&bot=pip&task=agent:pip:week&search=on", "light");
  const { palette, hit } = await searchHit(
    page,
    "clear the transcode",
    "Yes, clear the transcode cache.",
  );
  // Its task leaves the list, as turning a switch off can make it, while the result is shown.
  await removeFromList(page);
  await hit.click();
  await expect(palette).toHaveCount(0);
  await expect(page.locator(".transcript [data-found]")).toContainText(
    "Yes, clear the transcode cache.",
  );
});

test("#6505: an engine result that leaves the active list and isn't settled is no longer offered", async ({
  page,
}) => {
  await openFixture(page, "scene=main&bot=pip&task=agent:pip:week&search=on", "light");
  const { palette, hit } = await searchHit(
    page,
    "clear the transcode",
    "Yes, clear the transcode cache.",
  );
  await removeFromList(page);
  await expect(hit).toHaveCount(0);
  await expect(palette).toBeVisible();
  await expect(palette.getByRole("option", { name: /Reopen/ })).toHaveCount(0);
});
