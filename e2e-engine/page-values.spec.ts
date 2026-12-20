// An interactive page keeps what the person set on it (#3865): a budget page with one switch, made
// by a scripted bot as HTML and as React, turned on and then expanded, closed, opened in the work
// panel and met again after another conversation, the switch and the totals checked each time. A
// reload of the app keeps it too, a new window starts it over, and the same page made again is a
// result of its own that starts clean. The engine is one of this file's own, whose bot answers
// with the page the check gives it (recording-engine.ts).
import { expect, test, type Page } from "@playwright/test";
import { startRecordingEngine, type RecordingEngine } from "./recording-engine.ts";
import { seedBot, seedTask } from "./seed.ts";
import { BUDGET, budgetHtml, budgetJsx } from "../tools/budget-page.ts";

const HTML_PAGE = budgetHtml();
const JSX_PAGE = budgetJsx();

const ASK = "Show the garden club budget";
const TITLE = BUDGET.title;

let own: RecordingEngine;
let kind: { html: string } | { jsx: string } = { html: HTML_PAGE };

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  own = await startRecordingEngine({
    answer: (text) =>
      text.startsWith(ASK)
        ? [
            {
              type: "tool",
              id: "render-budget",
              tool: "render_page",
              input: { ...kind, title: TITLE },
            },
            { type: "say", pieces: ["Here is the budget."] },
          ]
        : undefined,
  });
});

test.afterAll(async () => own?.stop());

const sheets = (page: Page) => page.getByTestId("transcript").getByTestId("interactive-page");

/** The page in the `n`th sheet of the conversation: its switch, what is left and its summary. */
function budget(page: Page, n = 0) {
  const sheet = sheets(page).nth(n);
  const surface = sheet.frameLocator("iframe");
  return {
    sheet,
    toggle: surface.getByRole("switch", { name: BUDGET.toggle }),
    left: surface.locator("#left"),
    summary: surface.locator("#summary"),
  };
}

/** The switch and the totals as they are with the deposit `on` or not. */
async function expectSet(page: Page, on: boolean, n = 0) {
  const { toggle, left, summary } = budget(page, n);
  if (on) await expect(toggle).toBeChecked({ timeout: 30_000 });
  else await expect(toggle).not.toBeChecked({ timeout: 30_000 });
  await expect(left).toHaveText(on ? BUDGET.left.on : BUDGET.left.off);
  await expect(summary).toHaveText(on ? BUDGET.summary.on : BUDGET.summary.off);
}

async function openBot(page: Page, bot: string) {
  await page.goto(own.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${bot}(,|$)`) })
    .click();
}

/** Goes to `task` from the rail, the app not loaded again. */
async function showTask(page: Page, bot: string, task: string) {
  await page
    .getByRole("list", { name: `${bot}'s tasks` })
    .getByTestId("task")
    .filter({ hasText: task })
    .click();
  await expect(page.getByTestId("composer-input")).toBeVisible();
}

async function ask(page: Page) {
  const field = page.getByTestId("composer-input");
  await field.fill(ASK);
  await field.press("Enter");
}

/** A bot of its own with two tasks, its first open with the budget the bot made, switched on. */
async function budgetOn(page: Page, bot: string) {
  const botId = await seedBot(own.url, bot);
  await seedTask(own.url, botId, "Club budget");
  await seedTask(own.url, botId, "Plant swap");
  await openBot(page, bot);
  await showTask(page, bot, "Club budget");
  await ask(page);
  await expectSet(page, false);
  await budget(page).toggle.click();
  await expectSet(page, true);
}

for (const [name, source] of [
  ["an HTML page", { html: HTML_PAGE }],
  ["a React page", { jsx: JSX_PAGE }],
] as const) {
  test(`#3865 ${name} keeps its switch and totals when expanded, closed, opened in the work panel and met again after another conversation`, async ({
    page,
  }) => {
    kind = source;
    const bot = "html" in source ? "Wrenfield" : "Thistledown";
    await budgetOn(page, bot);
    const { sheet } = budget(page);

    await sheet.getByRole("button", { name: "Expand page" }).click();
    await expect(sheet.locator("dialog:modal")).toBeVisible();
    await expectSet(page, true);
    await sheet.getByRole("button", { name: "Close expanded page" }).click();
    await expect(sheet.locator("dialog:modal")).toHaveCount(0);
    await expectSet(page, true);

    const pane = page.getByTestId("work-panel");
    if (!(await pane.isVisible())) await page.keyboard.press("ControlOrMeta+\\");
    await pane.getByRole("tab", { name: "Library" }).click();
    await pane
      .getByTestId("sent-in-chat")
      .getByRole("button", { name: new RegExp(`^${TITLE}`) })
      .click();
    await expect(pane.getByText(/This page runs in the conversation/)).toBeVisible();
    await expectSet(page, true);

    await showTask(page, bot, "Plant swap");
    await expect(sheets(page)).toHaveCount(0);
    await showTask(page, bot, "Club budget");
    await expectSet(page, true);

    // Turned off again by the person, it stays off.
    await budget(page).toggle.click();
    await expectSet(page, false);
    await showTask(page, bot, "Plant swap");
    await showTask(page, bot, "Club budget");
    await expectSet(page, false);
  });
}

test("#3865 a reload of the app keeps what was set on a page, and a new window starts it over", async ({
  page,
  browser,
}) => {
  kind = { jsx: JSX_PAGE };
  await budgetOn(page, "Mossgrove");
  await page.reload();
  await showTask(page, "Mossgrove", "Club budget");
  await expectSet(page, true);

  const fresh = await browser.newPage();
  try {
    await openBot(fresh, "Mossgrove");
    await showTask(fresh, "Mossgrove", "Club budget");
    await expectSet(fresh, false);
  } finally {
    await fresh.close();
  }
});

test("#3865 the same page made again is a result of its own and starts clean", async ({ page }) => {
  kind = { html: HTML_PAGE };
  await budgetOn(page, "Sorrelby");
  await ask(page);
  await expect(sheets(page)).toHaveCount(2);
  await expectSet(page, false, 1);
  await expectSet(page, true, 0);
  await budget(page, 1).toggle.click();
  await budget(page, 0).toggle.click();
  await expectSet(page, true, 1);
  await expectSet(page, false, 0);
});
