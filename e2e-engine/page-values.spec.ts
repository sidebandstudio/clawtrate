// An interactive page keeps what the person set on it (#3865): a budget page with one switch, made
// by a scripted bot as HTML and as React, turned on and then expanded, closed, opened in the work
// panel and met again after another conversation, the switch and the totals checked each time. A
// reload of the app starts it over, as a new window does, and the same page made again is a result
// of its own that starts clean. A write past what a page may keep throws, and leaves what was set.
// A write is kept from the moment it is made, even while the page is still busy. The engine is one
// of this file's own, whose bot answers with the page the check gives it (recording-engine.ts).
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

/** A page that saves a plot name, then keeps calculating for a while before it says so. */
const SLOW_SAVE_PAGE = `<input id="plot" aria-label="Plot name"><button id="save">Save</button>
<output id="status" aria-label="Saved value"></output>
<script>
  const plot = document.querySelector("#plot");
  const status = document.querySelector("#status");
  const saved = localStorage.getItem("plot") ?? "";
  plot.value = saved;
  status.textContent = saved || "No saved value";
  document.querySelector("#save").onclick = () => {
    localStorage.setItem("plot", plot.value);
    console.log("Saved plot");
    const finish = performance.now() + 700;
    while (performance.now() < finish) {}
    status.textContent = plot.value;
  };
</script>`;

/** A page that writes one setting every few milliseconds, 1,600 times. */
const TIMER_PAGE = `<button id="start">Run timer</button><output id="status">Ready</output>
<script>
  const status = document.querySelector("#status");
  const saved = localStorage.getItem("time");
  if (saved !== null) status.textContent = "Restored " + saved;
  document.querySelector("#start").onclick = () => {
    let time = 0;
    const timer = setInterval(() => {
      localStorage.setItem("time", String(++time));
      if (time === 1600) {
        clearInterval(timer);
        status.textContent = "Complete";
      }
    }, 5);
  };
</script>`;

/** A page that fills its storage to the byte and the key, clears it and fills it again. */
const QUOTA_PAGE = `<button id="run">Check storage</button><output id="status">Ready</output>
<script>
  if (localStorage.length === 1000 && localStorage.getItem("k1") === "3" &&
      localStorage.getItem("k999") === null && localStorage.getItem("k1000") === "2" &&
      sessionStorage.length === 0) document.querySelector("#status").textContent = "Restored";
  document.querySelector("#run").onclick = () => {
    const storage = localStorage;
    const rejects = (write) => {
      try { write(); return false; }
      catch (error) { return error.name === "QuotaExceededError"; }
    };
    storage.setItem("a", "界".repeat(10922) + "a");
    const wider = rejects(() => storage.setItem("a", "界".repeat(10922) + "ab"));
    const unchanged = storage.getItem("a") === "界".repeat(10922) + "a";
    const zeroDelta = rejects(() => storage.setItem("b", ""));
    storage.clear();
    for (let n = 0; n < 1000; ++n) storage.setItem("k" + n, "1");
    const keyLimit = rejects(() => storage.setItem("k1000", "2"));
    const full = storage.length === 1000 && storage.getItem("k1000") === null;
    storage.removeItem("k999");
    storage.setItem("k1000", "2");
    storage.setItem("k1", "3");
    sessionStorage.setItem("test", "z".repeat(40000));
    document.querySelector("#status").textContent = [wider, unchanged, zeroDelta, keyLimit, full,
      storage.length === 1000 && storage.getItem("k1") === "3",
      sessionStorage.getItem("test").length === 40000].every(Boolean) ? "Passed" : "Failed";
  };
</script>`;

/** A bot of its own with two tasks, its first open with `html`, the page the bot made. */
async function pageOpen(page: Page, bot: string, html: string) {
  kind = { html };
  const botId = await seedBot(own.url, bot);
  await seedTask(own.url, botId, "Club budget");
  await seedTask(own.url, botId, "Plant swap");
  await openBot(page, bot);
  await showTask(page, bot, "Club budget");
  await ask(page);
  return sheets(page).first().frameLocator("iframe");
}

test("#3918 a value saved while the page is still busy is kept when the person leaves the chat at once", async ({
  page,
}) => {
  const surface = await pageOpen(page, "Birchwick", SLOW_SAVE_PAGE);
  await expect(surface.locator("#status")).toHaveText("No saved value", { timeout: 30_000 });
  await page.evaluate(() => {
    window.addEventListener("message", (event) => {
      if (event.data?.clawtratePage && event.data.log === "Saved plot")
        document.body.dataset.pageSaved = "true";
    });
  });
  await surface.getByRole("textbox", { name: "Plot name" }).fill("North bed");
  await surface.getByRole("button", { name: "Save" }).click();
  // The page has made its write and is still calculating: leave before it finishes.
  await expect(page.locator("body")).toHaveAttribute("data-page-saved", "true");
  await showTask(page, "Birchwick", "Plant swap");
  await expect(sheets(page)).toHaveCount(0);
  await showTask(page, "Birchwick", "Club budget");
  await expect(surface.locator("#status")).toHaveText("North bed", { timeout: 30_000 });
});

test("#3918 a setting written over and over keeps the page running, and its last value is kept", async ({
  page,
}) => {
  const surface = await pageOpen(page, "Larchmont", TIMER_PAGE);
  await surface.getByRole("button", { name: "Run timer" }).click({ timeout: 30_000 });
  await expect(surface.locator("#status")).toHaveText("Complete", { timeout: 30_000 });
  await showTask(page, "Larchmont", "Plant swap");
  await showTask(page, "Larchmont", "Club budget");
  await expect(surface.locator("#status")).toHaveText("Restored 1600", { timeout: 30_000 });
});

test("#3918 a page filled to the byte and the key, cleared and filled again, keeps what it holds", async ({
  page,
}) => {
  const surface = await pageOpen(page, "Alderholt", QUOTA_PAGE);
  await surface.getByRole("button", { name: "Check storage" }).click({ timeout: 30_000 });
  await expect(surface.locator("#status")).toHaveText("Passed");
  await showTask(page, "Alderholt", "Plant swap");
  await showTask(page, "Alderholt", "Club budget");
  await expect(surface.locator("#status")).toHaveText("Restored", { timeout: 30_000 });
});

test("#3918 a tab opened from this one and Restart page both start with no values", async ({
  page,
}) => {
  const surface = await pageOpen(page, "Rowanby", SLOW_SAVE_PAGE);
  await surface.getByRole("textbox", { name: "Plot name" }).fill("North bed");
  await surface.getByRole("button", { name: "Save" }).click({ timeout: 30_000 });
  await expect(surface.locator("#status")).toHaveText("North bed");
  await page.evaluate(() => sessionStorage.setItem("copied-tab", "copied"));
  const opened = page.waitForEvent("popup");
  await page.evaluate(() => void window.open(location.href));
  const popup = await opened;
  try {
    await popup
      .getByRole("list", { name: "Rowanby's tasks" })
      .getByTestId("task")
      .filter({ hasText: "Club budget" })
      .click();
    // The new tab has a copy of this one's session storage, and still none of its page values.
    expect(await popup.evaluate(() => sessionStorage.getItem("copied-tab"))).toBe("copied");
    await expect(sheets(popup).first().frameLocator("iframe").locator("#status")).toHaveText(
      "No saved value",
      { timeout: 30_000 },
    );
  } finally {
    await popup.close();
  }
  await expect(surface.locator("#status")).toHaveText("North bed");
  await sheets(page).first().getByRole("button", { name: "Restart page" }).click();
  await expect(surface.locator("#status")).toHaveText("No saved value", { timeout: 30_000 });
  await showTask(page, "Rowanby", "Plant swap");
  await showTask(page, "Rowanby", "Club budget");
  await expect(surface.locator("#status")).toHaveText("No saved value", { timeout: 30_000 });
});
