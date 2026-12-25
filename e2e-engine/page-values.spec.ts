// An interactive page keeps what the person set on it (#3865): a budget page with one switch, made
// by a scripted bot as HTML and as React, turned on and then expanded, closed and opened in the
// work panel, the switch and the totals checked each time. Met again after another conversation, a
// routine run left or its frame given up to other pages, it is as it was left, but for a change it
// was still handling (#3925). A reload of the window keeps it too, a new window starts it over, and
// the same page made again is a result of its own that starts clean. A write past what a page may
// keep throws, and leaves what was set. The engine is one of this file's own, whose bot answers
// with the page the check gives it (recording-engine.ts).
import { expect, test, type Page } from "@playwright/test";
import { startRecordingEngine, type RecordingEngine } from "./recording-engine.ts";
import { schedule, seedBot, seedCommand, seedRoutine, seedTask } from "./seed.ts";
import { turnEnded } from "./turn-ended.ts";
import { BUDGET, budgetHtml, budgetJsx } from "../tools/budget-page.ts";

const HTML_PAGE = budgetHtml();
const JSX_PAGE = budgetJsx();

const ASK = "Show the garden club budget";
/** Asked for this, the bot makes four, one more than may be alive. */
const ASK_FOUR = "Show four garden club budgets";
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
        : text === ASK_FOUR
          ? [
              ...[1, 2, 3, 4].map((n) => ({
                type: "tool" as const,
                id: `budget-${n}`,
                tool: "render_page",
                input: { ...kind, title: `${TITLE} ${n}` },
              })),
              { type: "say", pieces: ["Here are four."] },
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

async function ask(page: Page, text = ASK) {
  const field = page.getByTestId("composer-input");
  await field.fill(text);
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
  await turnEnded(page, bot);
  await budget(page).toggle.click();
  await expectSet(page, true);
}

for (const [name, source] of [
  ["an HTML page", { html: HTML_PAGE }],
  ["a React page", { jsx: JSX_PAGE }],
] as const) {
  test(`#3865 ${name} keeps its switch and totals when expanded, closed and opened in the work panel, and after another conversation (#3925)`, async ({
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

    // Its frame removed with the conversation: met again, the page is as it was left.
    await showTask(page, bot, "Plant swap");
    await expect(sheets(page)).toHaveCount(0);
    await showTask(page, bot, "Club budget");
    await expectSet(page, true);
  });
}

test("#3925 a page keeps its switch through each reload of its window until it is restarted, and a new window starts it over", async ({
  page,
  browser,
}) => {
  kind = { jsx: JSX_PAGE };
  await budgetOn(page, "Mossgrove");
  for (let reload = 0; reload < 2; reload++) {
    await page.reload();
    await showTask(page, "Mossgrove", "Club budget");
    await expectSet(page, true);
  }

  const fresh = await browser.newPage();
  try {
    await openBot(fresh, "Mossgrove");
    await showTask(fresh, "Mossgrove", "Club budget");
    await expectSet(fresh, false);
  } finally {
    await fresh.close();
  }

  await budget(page).sheet.getByRole("button", { name: "Restart page" }).click();
  await expectSet(page, false);
  await page.reload();
  await showTask(page, "Mossgrove", "Club budget");
  await expectSet(page, false);
});

test("#3865 the same page made again is a result of its own and starts clean", async ({ page }) => {
  kind = { html: HTML_PAGE };
  await budgetOn(page, "Sorrelby");
  await ask(page);
  await expect(sheets(page)).toHaveCount(2);
  await expectSet(page, false, 1);
  await expectSet(page, true, 0);
  await turnEnded(page, "Sorrelby");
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
      out.textContent = [error.name, localStorage.getItem("seeds"), localStorage.getItem("plot")].join(" ");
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
  await turnEnded(page, "Quillmere");
  await seeds.click();
  await plot.fill("North bed");
  await surface.getByRole("button", { name: "Fill storage" }).click();
  // Refused whole, and what was set before it stays in the page's storage.
  await expect(surface.locator("#out")).toHaveText("QuotaExceededError on North bed");
  const sheet = sheets(page).first();
  await sheet.getByRole("button", { name: "Expand page" }).click();
  await expect(sheet.locator("dialog:modal")).toBeVisible();
  await sheet.getByRole("button", { name: "Close expanded page" }).click();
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

/** A page that keeps two values together, with a calculation between them, and one that breaks. */
const PLAN_PAGE = `<button id="quick">Order</button><button id="slow">Cancel, slowly</button>
<button id="break">Cancel, badly</button><output id="status"></output>
<script>
  const status = document.querySelector("#status");
  const show = () => {
    status.textContent = "Deposit " + localStorage.getItem("deposit") + ", total " + localStorage.getItem("total");
  };
  show();
  document.querySelector("#quick").onclick = () => {
    localStorage.setItem("deposit", "on");
    localStorage.setItem("total", "140");
    show();
  };
  document.querySelector("#slow").onclick = () => {
    localStorage.setItem("deposit", "off");
    console.log("Deposit saved");
    const finish = performance.now() + 2000;
    while (performance.now() < finish) {}
    localStorage.setItem("total", "190");
    show();
  };
  document.querySelector("#break").onclick = () => {
    localStorage.setItem("deposit", "off");
    show();
    throw new Error("The total doesn't add up.");
  };
</script>`;

test("#3925 a page left in the middle of a change comes back as it was before it, never between its two values", async ({
  page,
}) => {
  const surface = await pageOpen(page, "Birchwick", PLAN_PAGE);
  const status = surface.locator("#status");
  const back = async () => {
    await expect(sheets(page)).toHaveCount(0);
    await showTask(page, "Birchwick", "Club budget");
  };
  await expect(status).toHaveText("Deposit null, total null", { timeout: 30_000 });
  // One press that keeps both: both are back.
  await surface.getByRole("button", { name: "Order" }).click();
  await expect(status).toHaveText("Deposit on, total 140");
  await showTask(page, "Birchwick", "Plant swap");
  await back();
  await expect(status).toHaveText("Deposit on, total 140", { timeout: 30_000 });
  // Left the moment the first is written, while the page works on the second.
  await page
    .getByRole("list", { name: "Birchwick's tasks" })
    .getByTestId("task")
    .filter({ hasText: "Plant swap" })
    .evaluate((task) =>
      window.addEventListener("message", (event) => {
        if (event.data?.clawtratePage && event.data.log === "Deposit saved")
          (task as HTMLElement).click();
      }),
    );
  await surface.getByRole("button", { name: "Cancel, slowly" }).dispatchEvent("click");
  await back();
  await expect(status).toHaveText("Deposit on, total 140", { timeout: 30_000 });
  // One that breaks after its first write keeps that write, as in a browser.
  await surface.getByRole("button", { name: "Cancel, badly" }).click();
  await expect(status).toHaveText("Deposit off, total 140");
  await showTask(page, "Birchwick", "Plant swap");
  await back();
  await expect(status).toHaveText("Deposit off, total 140", { timeout: 30_000 });
});

test("#3925 a page scrolled away until other pages take its frame is as it was left when scrolled back", async ({
  page,
}) => {
  kind = { html: HTML_PAGE };
  const botId = await seedBot(own.url, "Hawthorn");
  await seedTask(own.url, botId, "Club budget");
  await openBot(page, "Hawthorn");
  await showTask(page, "Hawthorn", "Club budget");
  await ask(page, ASK_FOUR);
  await expect(sheets(page)).toHaveCount(4, { timeout: 30_000 });
  await turnEnded(page, "Hawthorn");
  const { sheet, toggle } = budget(page);
  await sheet.scrollIntoViewIfNeeded();
  await expectSet(page, false);
  await toggle.click();
  await expectSet(page, true);
  for (const n of [1, 2, 3]) {
    await sheets(page).nth(n).scrollIntoViewIfNeeded();
    await expectSet(page, false, n);
  }
  await expect(sheet.locator("iframe")).toHaveCount(0);
  await sheet.scrollIntoViewIfNeeded();
  await expectSet(page, true);
});

test("#3918 a setting written over and over keeps the page running, through expand and close", async ({
  page,
}) => {
  const surface = await pageOpen(page, "Larchmont", TIMER_PAGE);
  await surface.getByRole("button", { name: "Run timer" }).click({ timeout: 30_000 });
  await expect(surface.locator("#status")).toHaveText("Complete", { timeout: 30_000 });
  const sheet = sheets(page).first();
  await sheet.getByRole("button", { name: "Expand page" }).click();
  await expect(sheet.locator("dialog:modal")).toBeVisible();
  await sheet.getByRole("button", { name: "Close expanded page" }).click();
  await expect(surface.locator("#status")).toHaveText(/^(Complete|Restored 1600)$/);
});

test("#3918 a page filled to the byte and the key, cleared and filled again, holds what it may, through expand and close", async ({
  page,
}) => {
  const surface = await pageOpen(page, "Alderholt", QUOTA_PAGE);
  await surface.getByRole("button", { name: "Check storage" }).click({ timeout: 30_000 });
  await expect(surface.locator("#status")).toHaveText("Passed");
  const sheet = sheets(page).first();
  await sheet.getByRole("button", { name: "Expand page" }).click();
  await expect(sheet.locator("dialog:modal")).toBeVisible();
  await sheet.getByRole("button", { name: "Close expanded page" }).click();
  await expect(surface.locator("#status")).toHaveText(/^(Passed|Restored)$/);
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

/**
 * Before the page starts: tells the window the moment the page's worker has sent "North bed" as
 * the plot, so a check can act after the display has the value and before the app has handled it.
 */
async function actWhenSaveSent(page: Page) {
  await page.addInitScript(() => {
    if (window === parent) return;
    const Real = window.Worker;
    window.Worker = class extends Real {
      constructor(...args: ConstructorParameters<typeof Worker>) {
        super(...args);
        this.addEventListener("message", ({ data }) => {
          const kept = (data as { kept?: [string, string][] } | null)?.kept;
          if (kept?.some(([key, value]) => key === "plot" && value === "North bed"))
            parent.postMessage({ saveSent: true }, "*");
        });
      }
    };
  });
}

for (const action of ["expand", "close"] as const)
  test(`#3918 a save sent just before the page is ${action === "expand" ? "expanded" : "closed from the expanded view"} is kept`, async ({
    page,
  }) => {
    await actWhenSaveSent(page);
    const surface = await pageOpen(
      page,
      action === "expand" ? "Hollyhock" : "Pennywort",
      SLOW_SAVE_PAGE,
    );
    await expect(surface.locator("#status")).toHaveText("No saved value", { timeout: 30_000 });
    const sheet = sheets(page).first();
    if (action === "close") {
      await sheet.getByRole("button", { name: "Expand page" }).click();
      await expect(sheet.locator("dialog:modal")).toBeVisible();
    }
    const press = sheet.getByRole("button", {
      name: action === "expand" ? "Expand page" : "Close expanded page",
    });
    await press.evaluate((button) => {
      window.addEventListener("message", function sent(event) {
        if (!(event.data as { saveSent?: boolean } | null)?.saveSent) return;
        document.body.dataset.saveSent = "true";
        window.removeEventListener("message", sent);
        (button as HTMLElement).click();
      });
    });
    await surface.getByRole("textbox", { name: "Plot name" }).fill("North bed");
    await surface.locator("#save").dispatchEvent("click");
    await expect(page.locator("body")).toHaveAttribute("data-save-sent", "true");
    await expect(sheet.locator("dialog:modal")).toHaveCount(action === "expand" ? 1 : 0);
    await expect(surface.locator("#status")).toHaveText("North bed", { timeout: 30_000 });
  });

test("#3925 a save sent just before the window reloads is kept", async ({ page }) => {
  await actWhenSaveSent(page);
  const surface = await pageOpen(page, "Meadowsweet", SLOW_SAVE_PAGE);
  await expect(surface.locator("#status")).toHaveText("No saved value", { timeout: 30_000 });
  await page.evaluate(() =>
    window.addEventListener("message", (event) => {
      if ((event.data as { saveSent?: boolean } | null)?.saveSent) location.reload();
    }),
  );
  await surface.getByRole("textbox", { name: "Plot name" }).fill("North bed");
  const reloaded = page.waitForEvent("load");
  await surface.locator("#save").dispatchEvent("click");
  await reloaded;
  await showTask(page, "Meadowsweet", "Club budget");
  await expect(surface.locator("#status")).toHaveText("North bed", { timeout: 30_000 });
});

test("#3925 a full session store never brings an older value back after a reload", async ({
  page,
}) => {
  const surface = await pageOpen(page, "Harebell", SLOW_SAVE_PAGE);
  const status = surface.locator("#status");
  const save = async (plot: string) => {
    await surface.getByRole("textbox", { name: "Plot name" }).fill(plot, { timeout: 30_000 });
    await surface.getByRole("button", { name: "Save" }).click();
    await expect(status).toHaveText(plot);
  };
  await save("North bed");
  await page.reload();
  await showTask(page, "Harebell", "Club budget");
  await expect(status).toHaveText("North bed", { timeout: 30_000 });
  await save("South bed");
  await page.evaluate(() => {
    let held = "";
    for (let size = 4 * 1024 * 1024; size >= 1; size = Math.floor(size / 2))
      for (;;)
        try {
          sessionStorage.setItem("full", held + "x".repeat(size));
          held += "x".repeat(size);
        } catch {
          break;
        }
  });
  await page.reload();
  await showTask(page, "Harebell", "Club budget");
  await expect(status).toHaveText("No saved value", { timeout: 30_000 });
});

test("#3925 a tab opened from a reloaded one starts with none of its values, also once it is reloaded itself", async ({
  page,
}) => {
  kind = { html: HTML_PAGE };
  await budgetOn(page, "Speedwell");
  await page.reload();
  await showTask(page, "Speedwell", "Club budget");
  await expectSet(page, true);
  const opened = page.waitForEvent("popup");
  await page.evaluate(() => {
    sessionStorage.setItem("copied-tab", "copied");
    window.open(location.href);
  });
  const popup = await opened;
  try {
    for (const reload of [false, true]) {
      if (reload) await popup.reload();
      await showTask(popup, "Speedwell", "Club budget");
      expect(await popup.evaluate(() => sessionStorage.getItem("copied-tab"))).toBe("copied");
      await expectSet(popup, false);
    }
  } finally {
    await popup.close();
  }
  await expectSet(page, true);
});

test("#3925 a routine run's page is as it was left when the person leaves the run and comes back", async ({
  page,
}) => {
  const engine = await startRecordingEngine({
    answer: () => [
      {
        type: "tool",
        id: "render-settings",
        tool: "render_page",
        input: { html: SLOW_SAVE_PAGE, title: "Settings" },
      },
      { type: "say", pieces: ["Settings are ready."] },
    ],
  });
  try {
    const botId = await seedBot(engine.url, "Paper birch");
    const routine = await seedRoutine(engine.url, {
      botId,
      name: "Daily settings",
      schedule: schedule({ kind: "every", everyMs: 3_600_000 }),
    });
    const run = await seedCommand<{ status: string }>(engine.url, (stamp, state) => ({
      type: "runRoutineNow",
      id: routine.id,
      listedOn: state.connection.hello,
      stamp,
    }));
    expect(run.status).toBe("started");
    await page.goto(engine.url);
    await page.getByRole("button", { name: "Routines", exact: true }).click();
    const view = page.getByTestId("routines-view");
    await view
      .getByTestId("routine-row")
      .filter({ hasText: routine.name })
      .locator(".r-row-main")
      .click();
    await page
      .getByTestId("routine-editor")
      .getByRole("button", { name: "Runs and details" })
      .click();
    const row = view.getByTestId("run-row").first();
    await row.click();
    const sheet = view.getByTestId("run-view").getByTestId("interactive-page");
    const surface = sheet.frameLocator("iframe");
    await expect(surface.locator("#status")).toHaveText("No saved value", { timeout: 30_000 });
    await surface.getByRole("textbox", { name: "Plot name" }).fill("North bed");
    await surface.locator("#save").dispatchEvent("click");
    await expect(surface.locator("#status")).toHaveText("North bed");
    await view.getByRole("button", { name: `Back to ${routine.name}, all runs` }).click();
    await expect(sheet).toHaveCount(0);
    await row.click();
    await expect(surface.locator("#status")).toHaveText("North bed", { timeout: 30_000 });
  } finally {
    await engine.stop();
  }
});
