// An interactive page keeps what the person set on it (#3865): a budget page with one switch, made
// by a scripted bot as HTML and as React, turned on and then expanded, closed, opened in the work
// panel and met again after another conversation, the switch and the totals checked each time. A
// reload of the app starts it over, as a new window does, and the same page made again is a result
// of its own that starts clean. A write past what a page may keep throws, and leaves what was set. The engine is one of this file's own, whose bot answers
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

test("#3918 a reload of the app starts a page over, as a new window does", async ({
  page,
  browser,
}) => {
  kind = { jsx: JSX_PAGE };
  await budgetOn(page, "Mossgrove");
  await page.reload();
  await showTask(page, "Mossgrove", "Club budget");
  await expectSet(page, false);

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

/** A page with two values of its own, and a button that writes more keys than a page may keep. */
const FILL_PAGE = `<label><input type="checkbox" role="switch" id="seeds"> Order seeds</label>
<input id="plot" aria-label="Plot name"><button id="fill">Fill storage</button><output id="out"></output>
<script>
  const seeds = document.getElementById("seeds"), plot = document.getElementById("plot");
  const out = document.getElementById("out");
  seeds.checked = localStorage.getItem("seeds") === "on";
  plot.value = localStorage.getItem("plot") ?? "";
  seeds.addEventListener("change", () => localStorage.setItem("seeds", seeds.checked ? "on" : "off"));
  plot.addEventListener("input", () => localStorage.setItem("plot", plot.value));
  document.getElementById("fill").addEventListener("click", () => {
    try {
      for (let n = 0; n < 2001; n++) localStorage.setItem("row" + n, "x");
      out.textContent = "kept all";
    } catch (error) {
      out.textContent = error.name;
    }
  });
</script>`;

test("#3918 a write past the most keys a page keeps throws, and the values set before it stay", async ({
  page,
}) => {
  kind = { html: FILL_PAGE };
  const botId = await seedBot(own.url, "Quillmere");
  await seedTask(own.url, botId, "Club budget");
  await seedTask(own.url, botId, "Plant swap");
  await openBot(page, "Quillmere");
  await showTask(page, "Quillmere", "Club budget");
  await ask(page);
  const surface = sheets(page).first().frameLocator("iframe");
  const seeds = surface.getByRole("switch", { name: "Order seeds" });
  const plot = surface.getByRole("textbox", { name: "Plot name" });
  await expect(seeds).not.toBeChecked({ timeout: 30_000 });
  await seeds.click();
  await plot.fill("North bed");
  await surface.getByRole("button", { name: "Fill storage" }).click();
  await expect(surface.locator("#out")).toHaveText("QuotaExceededError");
  await showTask(page, "Quillmere", "Plant swap");
  await expect(sheets(page)).toHaveCount(0);
  await showTask(page, "Quillmere", "Club budget");
  await expect(seeds).toBeChecked({ timeout: 30_000 });
  await expect(plot).toHaveValue("North bed");
});
