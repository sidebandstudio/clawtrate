// Opening a file at the row or page an answer names, on the engine (#3880). An answer that names a
// row of the table its question quoted offers "Open at row N", which opens the table with that row
// selected and in view; a page of a PDF, "Open at page N". The link belongs to the file the
// question quoted: a file of the same name handed over later never takes it over, and two of one
// name before the question offer none. The place is used once, for that file only, and a place
// the file doesn't have is said plainly, the person's own place kept. The bot is the web host's
// scripted agent, which says "See row 4." when asked to "point at row 4".

import { expect, test, type Page } from "@playwright/test";
import { handOver, HANDED_OVER, madeByBot, openTask, twoPagePdf } from "./handed.ts";
import { settingsPage } from "./settings-page.ts";
import { seedBot, seedTask } from "./seed.ts";

const HOST = process.env.CLAWTRATE_E2E_URL!;

/** Who brings what to the market stall, and what it costs: a small table with a heading row. */
const STALL =
  "item,brings,cost\nBlanket,Mo,0\nBread,Kit,4\nCheese,Mo,7\nApples,Ren,3\nJuice,Kit,5\n";
/** Sixty stalls, one a row under the heading: row 50 is far below the table's first view. */
const LONG = `stall,keeper\n${Array.from({ length: 60 }, (_, at) => `Stall ${at + 1},Keeper ${at + 1}`).join("\n")}\n`;

const transcript = (page: Page) => page.getByTestId("transcript");
const reader = (page: Page) => page.getByTestId("work-panel").getByTestId("artifact-reader");
const cell = (page: Page, row: number, column: number) =>
  reader(page).locator(`[data-cell="${row}:${column}"]`);
const selected = (page: Page) => reader(page).locator('[role="grid"] [aria-selected="true"]');
const selectedText = (page: Page) =>
  selected(page).evaluateAll((cells) => cells.map((each) => each.textContent));
const field = (page: Page) => page.getByTestId("composer-input");
const tab = (page: Page, name: "Preview" | "Source") => reader(page).getByRole("tab", { name });
const offer = (page: Page, name: string, place: string) =>
  transcript(page).getByRole("button", { name: `Open ${name} at ${place}` });
const opener = (page: Page, name: string) =>
  transcript(page).getByRole("button", {
    name: new RegExp(`^${name.replace(".", "\\.")}, .*Open in the Work pane\\.$`),
  });

/** A question quoting `names` as "Ask about this" sends it, asking the bot to point at `place`. */
async function ask(page: Page, names: readonly string[], place: string) {
  const quotes = names.map((name) => `> Quoting "${name}", row 2:\n> Blanket`).join("\n\n");
  await field(page).fill(`${quotes}\n\nPlease point at ${place}`);
  await field(page).press("Enter");
  await expect(transcript(page).getByText(`See ${place}.`).last()).toBeVisible({
    timeout: 30_000,
  });
}

/** A bot with one task whose files are made and handed over. */
async function arrange(page: Page, bot: string, files: Record<string, Buffer | string>) {
  const botId = await seedBot(HOST, bot);
  await seedTask(HOST, botId, "Stall");
  madeByBot(botId, files);
  await openTask(page, HOST, bot, "Stall");
  await handOver(page, Object.keys(files));
  return botId;
}

test("#3880: an answer naming a row opens the table with that row selected and in view, from Source too", async ({
  page,
}) => {
  await arrange(page, "Cited Rowan", { "stalls.csv": LONG });
  await ask(page, ["stalls.csv"], "row 50");
  const open = offer(page, "stalls.csv", "row 50");
  await expect(open).toHaveText("Open at row 50");

  // The file was left in Source: the press opens its table, row 50 the one selected.
  await opener(page, "stalls.csv").click();
  await expect(reader(page)).toHaveAttribute("data-body", "table", { timeout: 30_000 });
  await tab(page, "Source").click();
  await reader(page).getByRole("button", { name: "Back to this task's files" }).click();
  await open.click();
  await expect(tab(page, "Preview")).toHaveAttribute("aria-selected", "true", { timeout: 30_000 });
  await expect.poll(() => selectedText(page)).toEqual(["Stall 49", "Keeper 49"]);
  await expect(cell(page, 48, 0)).toBeInViewport();
  await expect(cell(page, 48, 0)).toHaveAttribute("tabindex", "0");

  // Opened again from the conversation, it is where the person left it, not opened at the row.
  await cell(page, 2, 0).click();
  await reader(page).getByRole("button", { name: "Back to this task's files" }).click();
  await opener(page, "stalls.csv").click();
  await expect.poll(() => selectedText(page)).toEqual(["Stall 3"]);
});

test("#3880: the offer appears with the whole answer, never while it is still being written", async ({
  page,
}) => {
  await arrange(page, "Cited Sorrel", { "stall.csv": STALL });
  // Each change to the page: the answer's words whenever the offer is there.
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { offered: string[] }).offered = seen;
    new MutationObserver(() => {
      if (!document.querySelector('[data-testid="cited-open"]')) return;
      const bubbles = document.querySelectorAll('.msg[data-role="assistant"] .bubble');
      seen.push(bubbles[bubbles.length - 1]?.textContent ?? "");
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  await ask(page, ["stall.csv"], "row 4");
  await expect(offer(page, "stall.csv", "row 4")).toBeVisible();
  const offered = await page.evaluate(() => (window as unknown as { offered: string[] }).offered);
  expect(offered.length).toBeGreaterThan(0);
  expect(new Set(offered)).toEqual(new Set(["See row 4."]));
});

test("#3880: a later file with the same name never takes over an older answer's citation, and two of one name offer none", async ({
  page,
}) => {
  const botId = await arrange(page, "Cited Medlar", {
    "first/report.csv": "item,qty\nPears,2\nPlums,3\n",
  });
  await ask(page, ["report.csv"], "row 3");
  await expect(offer(page, "report.csv", "row 3")).toHaveCount(1);

  // The bot hands over another report.csv, after the question.
  madeByBot(botId, { "second/report.csv": "item,qty\nPears,2\nApples,4\n" });
  await field(page).fill("Please hand over second/report.csv");
  await field(page).press("Enter");
  await expect(transcript(page).getByText(HANDED_OVER)).toHaveCount(2, { timeout: 30_000 });
  await expect(opener(page, "report.csv")).toHaveCount(2);

  // The older answer still opens the file its question quoted.
  await offer(page, "report.csv", "row 3").click();
  await expect.poll(() => selectedText(page), { timeout: 30_000 }).toEqual(["Plums", "3"]);

  // A question quoting report.csv now can't say which of the two: its answer stays plain text.
  await ask(page, ["report.csv"], "row 2");
  await expect(transcript(page).getByText("See row 2.")).toBeVisible();
  await expect(offer(page, "report.csv", "row 2")).toHaveCount(0);
  await expect(transcript(page).getByTestId("cited-gone")).toHaveCount(0);
  await expect(offer(page, "report.csv", "row 3")).toHaveCount(1);
});

test("#3880: Next file doesn't carry the cited row over to the next file", async ({ page }) => {
  await arrange(page, "Cited Quince", {
    "stall.csv": STALL,
    "other.csv": STALL.replace("Cheese,Mo,7", "Oranges,Pat,6"),
  });
  await ask(page, ["stall.csv"], "row 4");
  await offer(page, "stall.csv", "row 4").click();
  await expect.poll(() => selectedText(page), { timeout: 30_000 }).toEqual(["Cheese", "Mo", "7"]);
  await reader(page).getByRole("button", { name: "Next file" }).click();
  await expect(reader(page).getByRole("heading", { name: "other.csv" })).toBeVisible();
  await expect(cell(page, 2, 0)).toHaveText("Oranges", { timeout: 30_000 });
  await expect(selected(page)).toHaveCount(0);
});

for (const shown of ["Show thinking", "Show commands"] as const)
  test(`#3880: ${shown} doesn't hide citations`, async ({ page }) => {
    await arrange(page, `Cited Sloe ${shown.split(" ")[1]}`, { "stall.csv": STALL });
    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await settings.getByRole("button", { name: "General", exact: true }).click();
    const control = settings.getByRole("switch", { name: shown });
    await control.click();
    await expect(control).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
    await ask(page, ["stall.csv"], "row 4");
    await expect(offer(page, "stall.csv", "row 4")).toBeVisible();
  });

test("#3880: row 1, a row past the end and a page past the end are handled plainly, and the saved place stays right", async ({
  page,
}) => {
  await arrange(page, "Cited Bramble", { "stall.csv": STALL, "notes.pdf": twoPagePdf() });

  // The person's own place: the cheese row selected.
  await opener(page, "stall.csv").click();
  await expect(cell(page, 2, 0)).toHaveText("Cheese", { timeout: 30_000 });
  await cell(page, 2, 0).click();
  await cell(page, 2, 2).click({ modifiers: ["Shift"] });
  const cheese = ["Cheese", "Mo", "7"];

  // Row 99: the file opens as it was left, and says it has no such row.
  await ask(page, ["stall.csv"], "row 99");
  await offer(page, "stall.csv", "row 99").click();
  await expect(reader(page).getByTestId("cited-no-place")).toHaveText("stall.csv has no row 99.");
  await expect.poll(() => selectedText(page)).toEqual(cheese);

  // Row 1, the heading: the table's top, nothing selected, the heading the tab stop; the cheese
  // row is still the place kept, and comes back when the file is opened again.
  await ask(page, ["stall.csv"], "row 1");
  await offer(page, "stall.csv", "row 1").click();
  await expect(reader(page).getByTestId("cited-no-place")).toHaveCount(0);
  await expect(selected(page)).toHaveCount(0);
  await expect(reader(page).locator('[data-head="0"]')).toHaveAttribute("tabindex", "0");
  await reader(page).getByRole("button", { name: "Back to this task's files" }).click();
  await opener(page, "stall.csv").click();
  await expect.poll(() => selectedText(page), { timeout: 30_000 }).toEqual(cheese);

  // A PDF at page 2, then at page 99: it stays at page 2 and says it has no page 99.
  await field(page).fill('> Quoting "notes.pdf", page 1:\n> Notes\n\nPlease point at page 2');
  await field(page).press("Enter");
  await offer(page, "notes.pdf", "page 2").click();
  await expect(reader(page).getByTestId("pdf-page-input")).toHaveValue("2", { timeout: 30_000 });
  await field(page).fill('> Quoting "notes.pdf", page 1:\n> Notes\n\nPlease point at page 99');
  await field(page).press("Enter");
  await offer(page, "notes.pdf", "page 99").click();
  await expect(reader(page).getByTestId("cited-no-place")).toHaveText("notes.pdf has no page 99.", {
    timeout: 30_000,
  });
  await expect(reader(page).getByTestId("pdf-page-input")).toHaveValue("2");
});

test("#3880: with two quoted tables, an explicit citation of one of them is kept", async ({
  page,
}) => {
  await arrange(page, "Cited Greengage", {
    "stall.csv": STALL,
    "other.csv": STALL.replace("Cheese,Mo,7", "Oranges,Pat,6"),
  });
  await ask(page, ["stall.csv", "other.csv"], "row 4 of other.csv");
  await expect(offer(page, "other.csv", "row 4")).toHaveText("Open at row 4");
  await offer(page, "other.csv", "row 4").click();
  await expect.poll(() => selectedText(page), { timeout: 30_000 }).toEqual(["Oranges", "Pat", "6"]);

  // Naming neither of them leaves it unclear: nothing is offered.
  await ask(page, ["stall.csv", "other.csv"], "row 5");
  await expect(transcript(page).locator('[data-testid="cited-open"]')).toHaveCount(1);
});

test("#3880: a file over the viewer's size limit is never called gone", async ({ page }) => {
  // Just over what the reader shows: the engine still has it.
  const row = "Cheese,Mo,7\n";
  const large = `item,brings,cost\n${row.repeat(Math.ceil(5_300_000 / row.length))}`;
  await arrange(page, "Cited Sloeberry", { "stall.csv": large });
  await ask(page, ["stall.csv"], "row 4");
  await expect(offer(page, "stall.csv", "row 4")).toBeVisible();
  await offer(page, "stall.csv", "row 4").click();
  // The reader's own word for a file it can't show: too large, not gone.
  await expect(reader(page)).toHaveAttribute("data-state", "too-large", { timeout: 30_000 });
  await expect(transcript(page).getByText("stall.csv is gone.")).toHaveCount(0);
  await expect(offer(page, "stall.csv", "row 4")).toBeVisible();
});
