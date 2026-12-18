// A document a bot hands over in several formats in one turn, on the engine: the web host's
// scripted agent calls the engine's `send_file` once a format, each with the same document name
// and a line of its own, and the engine keeps each as a message of its own. The conversation
// draws the formats as one card where the first came, each line kept; a picture format draws as
// a picture, never in the card, and a document left with one other format is that file's card.
// Live, and after a reload.

import { expect, test, type Locator, type Page } from "@playwright/test";
import { annotatedDocx } from "../packages/ui/test/docx-fixtures.ts";
import {
  HANDED_OVER,
  handedList,
  madeByBot,
  MEADOW,
  NOTE,
  openTask,
  twoPagePdf,
} from "./handed.ts";
import { SEND_THE_REST } from "../apps/desktop/src/engine/scripted-agents.ts";
import { seedBot, seedTask } from "./seed.ts";

const HOST = process.env.CLAWTRATE_E2E_URL!;
const PICTURE = "A picture the bot handed over";

const transcript = (page: Page) => page.getByTestId("transcript");
const cards = (page: Page) => transcript(page).getByTestId("bot-document");
const files = (page: Page) => transcript(page).getByTestId("bot-file");
const pictures = (page: Page) => transcript(page).getByTestId("picture");

/** Asks the bot to hand `paths` over as formats of the document `name`, and waits for its end. */
async function handOverDocument(page: Page, name: string, paths: readonly string[]) {
  const field = page.getByTestId("composer-input");
  await field.fill(`Please hand over the document "${name}": ${paths.join(" ")}`);
  await field.press("Enter");
  await expect(transcript(page).getByText(HANDED_OVER)).toBeVisible({ timeout: 30_000 });
}

/** Whether `first` comes before `then` in the page. */
async function before(first: Locator, then: Locator): Promise<boolean> {
  const other = await then.elementHandle();
  return first.evaluate(
    (a, b) => Boolean(b && a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING),
    other,
  );
}

/** A bot of its own with one task, the files its agent made, and the task open. */
async function seeded(page: Page, bot: string, task: string, made: Record<string, Buffer>) {
  const botId = await seedBot(HOST, bot);
  const key = await seedTask(HOST, botId, task);
  madeByBot(botId, made);
  await openTask(page, HOST, bot, task);
  return key;
}

test("a document handed over as a PDF and a Word file in one turn is one card where the first came, its lines kept, live and after a reload", async ({
  page,
}) => {
  const key = await seeded(page, "Lungwort", "Trail report", {
    "out/trail-report.pdf": twoPagePdf(),
    "out/trail-report.docx": Buffer.from(annotatedDocx()),
  });
  await handOverDocument(page, "Trail report", ["out/trail-report.pdf", "out/trail-report.docx"]);

  // The engine keeps one document id for both formats.
  const listed = await handedList(HOST, key);
  const ids = listed.files.map((file) => file.document?.id);
  expect(ids).toHaveLength(2);
  expect(ids[0]).toBeTruthy();
  expect(ids[1]).toBe(ids[0]);

  for (const pass of ["live", "after a reload"]) {
    if (pass === "after a reload") {
      await page.reload();
      await openTask(page, HOST, "Lungwort", "Trail report");
      await expect(transcript(page).getByText(HANDED_OVER)).toBeVisible();
    }
    await expect(cards(page)).toHaveCount(1);
    await expect(files(page)).toHaveCount(0);
    const card = cards(page);
    await expect(card.locator(".bot-document-name")).toHaveText("Trail report");
    await expect(card.locator(".file-format-word")).toHaveText(["PDF", "Word"]);
    // Each send's own line stays; the card sits under the first, ahead of the second.
    const first = transcript(page).getByText("Here is out/trail-report.pdf.");
    const second = transcript(page).getByText("Here is out/trail-report.docx.");
    await expect(first).toBeVisible();
    await expect(second).toBeVisible();
    expect(await before(first, card)).toBe(true);
    expect(await before(card, second)).toBe(true);
  }

  // Each chip opens its own file, and Show in chat from the second comes back to the card.
  const chip = (name: string) =>
    cards(page).getByRole("button", { name: `Preview ${name} from chat`, exact: true });
  const reader = page.getByTestId("artifact-reader");
  await chip("trail-report.pdf").click();
  await expect(reader.getByRole("heading", { name: "trail-report.pdf" })).toBeVisible();
  await chip("trail-report.docx").click();
  await expect(reader.getByRole("heading", { name: "trail-report.docx" })).toBeVisible();
  await reader.getByRole("button", { name: "Show in chat" }).click();
  await expect(cards(page)).toBeFocused();
});

test("a document handed over as a PDF and a picture: the picture draws, and the PDF is a file card of its own", async ({
  page,
}) => {
  await seeded(page, "Bistort", "Ridge chart", {
    "out/ridge-chart.pdf": twoPagePdf(),
    "out/ridge-chart.png": MEADOW,
  });
  await handOverDocument(page, "Ridge chart", ["out/ridge-chart.pdf", "out/ridge-chart.png"]);
  for (const pass of ["live", "after a reload"]) {
    if (pass === "after a reload") {
      await page.reload();
      await openTask(page, HOST, "Bistort", "Ridge chart");
      await expect(transcript(page).getByText(HANDED_OVER)).toBeVisible();
    }
    await expect(pictures(page)).toHaveCount(1);
    await expect(transcript(page).getByRole("img", { name: PICTURE })).toBeVisible();
    await expect(cards(page)).toHaveCount(0);
    await expect(files(page).locator(".bot-file-name")).toHaveText(["ridge-chart.pdf"]);
    await expect(files(page).getByRole("button", { name: "Save ridge-chart.pdf" })).toBeVisible();
  }
});

test("a document handed over as a PDF, a Word file and a picture: the picture draws, and the PDF and Word file are one card", async ({
  page,
}) => {
  await seeded(page, "Skullcap", "Loop guide", {
    "out/loop-guide.pdf": twoPagePdf(),
    "out/loop-guide.docx": Buffer.from(annotatedDocx()),
    "out/loop-guide.png": MEADOW,
  });
  await handOverDocument(page, "Loop guide", [
    "out/loop-guide.pdf",
    "out/loop-guide.docx",
    "out/loop-guide.png",
  ]);
  for (const pass of ["live", "after a reload"]) {
    if (pass === "after a reload") {
      await page.reload();
      await openTask(page, HOST, "Skullcap", "Loop guide");
      await expect(transcript(page).getByText(HANDED_OVER)).toBeVisible();
    }
    await expect(pictures(page)).toHaveCount(1);
    await expect(transcript(page).getByRole("img", { name: PICTURE })).toBeVisible();
    await expect(files(page)).toHaveCount(0);
    await expect(cards(page)).toHaveCount(1);
    await expect(cards(page).locator(".bot-document-name")).toHaveText("Loop guide");
    await expect(cards(page).locator(".file-format-word")).toHaveText(["PDF", "Word"]);
  }
});

test("a file opened before its document's other format came: Show in chat finds the card it joined", async ({
  page,
}) => {
  await seeded(page, "Pellitory", "Trail report in two goes", {
    "out/trail-report.pdf": twoPagePdf(),
    "out/trail-report.md": Buffer.from(NOTE),
  });
  const field = page.getByTestId("composer-input");
  await field.fill(
    'Please hand over the document "Trail report" in two goes: out/trail-report.pdf out/trail-report.md',
  );
  await field.press("Enter");

  // The PDF has come alone: its own card, which opens it in the reader.
  await expect(transcript(page).getByText(SEND_THE_REST)).toBeVisible({ timeout: 30_000 });
  await expect(cards(page)).toHaveCount(0);
  await files(page)
    .getByRole("button", { name: /^trail-report\.pdf, / })
    .click();
  const reader = page.getByTestId("artifact-reader");
  await expect(reader.getByRole("heading", { name: "trail-report.pdf" })).toBeVisible();

  // The other format comes: the PDF joins one card with it, the reader still open on the PDF.
  await page.getByRole("radio", { name: /Send it/ }).click();
  await expect(transcript(page).getByText(HANDED_OVER)).toBeVisible({ timeout: 30_000 });
  await expect(cards(page)).toHaveCount(1);
  await expect(files(page)).toHaveCount(0);
  await expect(reader.getByRole("heading", { name: "trail-report.pdf" })).toBeVisible();

  await reader.getByRole("button", { name: "Show in chat" }).click();
  await expect(cards(page)).toBeFocused();
  await expect(cards(page)).toBeInViewport();
  await expect(page.getByTestId("chat-link-announcer")).toHaveText("Showing the file in the chat");
});
