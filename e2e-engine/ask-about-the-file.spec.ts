// Asking about a file the bot handed over, on the engine (#3864). A table opens in the Work pane;
// a range of it is quoted, and the person writes about it. The range stays selected and the draft
// stays in the message field, its quote with it, through the whole window, back beside the
// conversation, and closing the file and opening it again; asking from the whole window leaves the
// file there, and the answer comes with the file still beside it. The range is kept by the file's
// rows, so a sorted or filtered table comes back with the same cells. Two files with the same name
// are each quoted. A file whose content the engine no longer keeps says so, with nothing to try
// again. And a file the person chooses goes as its bytes alone: nothing of the folder it was in
// reaches the engine. The bot is the web host's scripted agent.

import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { ROW_ANSWER } from "../apps/desktop/src/engine/scripted-agents.ts";
import { botsRoot } from "./bot-folder.ts";
import { inBotFolder, storedBytes } from "./files-seed.ts";
import { handOver, madeByBot, openTask } from "./handed.ts";
import { seedBot, seedTask } from "./seed.ts";

const HOST = process.env.CLAWTRATE_E2E_URL!;

/** Who brings what to the market stall, and what it costs: a small table with a heading row. */
const STALL =
  "item,brings,cost\nBlanket,Mo,0\nBread,Kit,4\nCheese,Mo,7\nApples,Ren,3\nJuice,Kit,5\n";
const DRAFT = "Which row costs most?";

const transcript = (page: Page) => page.getByTestId("transcript");
const reader = (page: Page) => page.getByTestId("work-panel").getByTestId("artifact-reader");
const cell = (page: Page, row: number, column: number) =>
  reader(page).locator(`[data-cell="${row}:${column}"]`);
const selected = (page: Page) => reader(page).locator('[role="grid"] [aria-selected="true"]');
const places = (page: Page) =>
  selected(page).evaluateAll((cells) => cells.map((each) => each.getAttribute("data-cell")));
const chips = (page: Page) => page.getByTestId("quote-chip");
const field = (page: Page) => page.getByTestId("composer-input");
const wide = (page: Page) => page.locator(".shell");

/** The file opened in the pane from its row in the conversation, as its table. */
async function openStall(page: Page) {
  await transcript(page)
    .getByRole("button", { name: /^stall\.csv, CSV, .* Open in the Work pane\.$/ })
    .last()
    .click();
  await expect(reader(page)).toHaveAttribute("data-body", "table", { timeout: 30_000 });
}

/** The cheese row, whole: the file's row 4, the table's third. */
const CHEESE = ["2:0", "2:1", "2:2"];

/** The range, the one quote and the draft, as they were left. */
async function keptAsLeft(page: Page) {
  await expect.poll(() => places(page)).toEqual(CHEESE);
  await expect(chips(page)).toHaveCount(1);
  await expect(chips(page).first()).toContainText("stall.csvrow 4");
  await expect(field(page)).toHaveValue(DRAFT);
}

test("#3864: a quoted range and its draft are kept through the whole window and closing the file, and the answer comes beside the file", async ({
  page,
}) => {
  const botId = await seedBot(HOST, "Sloe");
  await seedTask(HOST, botId, "Stall list");
  madeByBot(botId, { "stall.csv": STALL });
  await openTask(page, HOST, "Sloe", "Stall list");
  await handOver(page, ["stall.csv"]);
  await openStall(page);

  // A range quoted: its chip in the message field, the range still selected beside it.
  await cell(page, 2, 0).click();
  await cell(page, 2, 2).click({ modifiers: ["Shift"] });
  await reader(page).getByTestId("ask-about-cells").click();
  await expect(chips(page)).toHaveCount(1);
  await expect(reader(page).getByTestId("ask-about-cells")).toBeVisible();
  await field(page).fill(DRAFT);
  await keptAsLeft(page);

  // The whole window: the same range, and the same draft in the composer over the file.
  await reader(page).getByRole("button", { name: "Show in the whole window" }).click();
  await expect(wide(page)).toHaveAttribute("data-wide", "true");
  await expect(page.locator(".reading-composer").getByTestId("composer-input")).toHaveValue(DRAFT);
  await keptAsLeft(page);

  // Back beside the conversation, then the file closed and opened again: still as left.
  await page.getByTestId("reading-bar").getByRole("button", { name: "Close" }).click();
  await expect(wide(page)).not.toHaveAttribute("data-wide", "true");
  await keptAsLeft(page);
  await reader(page).getByRole("button", { name: "Back to this task's files" }).click();
  await expect(reader(page)).toHaveCount(0);
  await openStall(page);
  await keptAsLeft(page);

  // Sent: the answer comes with the file still beside the conversation, the range on it.
  await field(page).press("Enter");
  await expect(transcript(page).getByText(ROW_ANSWER)).toBeVisible({ timeout: 30_000 });
  await expect(reader(page)).toBeVisible();
  await expect.poll(() => places(page)).toEqual(CHEESE);

  // Asking from the whole window leaves the file there, the quote in the composer over it.
  await reader(page).getByRole("button", { name: "Show in the whole window" }).click();
  await cell(page, 4, 0).click();
  await cell(page, 4, 2).click({ modifiers: ["Shift"] });
  await reader(page).getByTestId("ask-about-cells").click();
  await expect(page.locator(".reading-composer").getByTestId("quote-chip")).toContainText(
    "stall.csvrow 6",
  );
  await expect(wide(page)).toHaveAttribute("data-wide", "true");
  await expect(page.getByTestId("reading-bar")).toBeVisible();
  await expect.poll(() => places(page)).toEqual(["4:0", "4:1", "4:2"]);
});

/** The cells selected, by their text, row by row. */
const selectedText = (page: Page) =>
  selected(page).evaluateAll((cells) => cells.map((each) => each.textContent));
const tab = (page: Page, name: "Preview" | "Source") => reader(page).getByRole("tab", { name });

test("#3864: a quoted range in a sorted or filtered table comes back on the same file rows, through Source and Preview and opening the file again", async ({
  page,
}) => {
  const botId = await seedBot(HOST, "Damson");
  await seedTask(HOST, botId, "Stall order");
  madeByBot(botId, { "stall.csv": STALL });
  await openTask(page, HOST, "Damson", "Stall order");
  await handOver(page, ["stall.csv"]);
  await openStall(page);

  // Sorted by item, Apples first: its row quoted, the file's row 5.
  await reader(page).getByRole("button", { name: "item", exact: true }).click();
  await expect(cell(page, 0, 0)).toHaveText("Apples");
  await cell(page, 0, 0).click();
  await cell(page, 0, 2).click({ modifiers: ["Shift"] });
  await reader(page).getByTestId("ask-about-cells").click();
  await expect(chips(page).first()).toContainText("stall.csv1 row as shown, sorted");
  const apples = ["Apples", "Ren", "3"];
  await expect.poll(() => selectedText(page)).toEqual(apples);

  // The same cells, quoted, after Source and Preview, and after the file is closed and opened.
  await tab(page, "Source").click();
  await tab(page, "Preview").click();
  await expect(reader(page).getByTestId("ask-about-cells")).toBeVisible();
  await expect.poll(() => selectedText(page)).toEqual(apples);
  await reader(page).getByRole("button", { name: "Back to this task's files" }).click();
  await openStall(page);
  await expect(reader(page).getByTestId("ask-about-cells")).toBeVisible();
  await expect.poll(() => selectedText(page)).toEqual(apples);
  await expect(cell(page, 0, 0)).toHaveText("Apples");

  // Filtered to what Kit brings: Juice quoted, and the same after Source and Preview.
  await reader(page).getByRole("textbox", { name: "Filter rows" }).fill("Kit");
  await expect(cell(page, 1, 0)).toHaveText("Juice");
  await cell(page, 1, 0).click();
  await cell(page, 1, 2).click({ modifiers: ["Shift"] });
  await reader(page).getByTestId("ask-about-cells").click();
  await expect(chips(page)).toHaveCount(2);
  await tab(page, "Source").click();
  await tab(page, "Preview").click();
  await expect(reader(page).getByTestId("ask-about-cells")).toBeVisible();
  await expect.poll(() => selectedText(page)).toEqual(["Juice", "Kit", "5"]);
});

test("#3864: two handed-over files with the same name are each quoted, the same cells of each included", async ({
  page,
}) => {
  const botId = await seedBot(HOST, "Bullace");
  await seedTask(HOST, botId, "Two lists");
  madeByBot(botId, {
    "first/report.csv": "item,qty\nPears,2\nPlums,3\n",
    "second/report.csv": "item,qty\nPears,2\nApples,4\n",
  });
  await openTask(page, HOST, "Bullace", "Two lists");
  await handOver(page, ["first/report.csv", "second/report.csv"]);
  const report = transcript(page).getByRole("button", {
    name: /^report\.csv, CSV, .* Open in the Work pane\.$/,
  });
  await expect(report).toHaveCount(2);

  // Pears quoted from the first file.
  await report.first().click();
  await expect(cell(page, 1, 0)).toHaveText("Plums", { timeout: 30_000 });
  await cell(page, 0, 0).click();
  await reader(page).getByTestId("ask-about-cells").click();
  await expect(chips(page)).toHaveCount(1);

  // The same words in the same place of the second file are offered and quoted on their own.
  await report.last().click();
  await expect(cell(page, 1, 0)).toHaveText("Apples", { timeout: 30_000 });
  await cell(page, 0, 0).click();
  await reader(page).getByTestId("ask-about-cells").click();
  await expect(chips(page)).toHaveCount(2);
  await expect(chips(page).last()).toContainText("report.csvrow 2");
});

test("#3864: a file whose content is gone says so, with nothing to try again", async ({ page }) => {
  const botId = await seedBot(HOST, "Bilberry");
  await seedTask(HOST, botId, "Stall costs");
  // Its own bytes, so the stored copy removed is this file's alone.
  const own = `${STALL}Plums,Ren,2\n`;
  madeByBot(botId, { "stall.csv": own });
  await openTask(page, HOST, "Bilberry", "Stall costs");
  await handOver(page, ["stall.csv"]);

  // The engine no longer keeps its content.
  const hash = createHash("sha256").update(own).digest("hex");
  expect(storedBytes(Buffer.from(own))).not.toBeNull();
  rmSync(join(dirname(botsRoot()), "files", hash));
  await transcript(page)
    .getByRole("button", { name: /^stall\.csv, CSV, .* Open in the Work pane\.$/ })
    .click();
  const failed = reader(page).getByTestId("artifact-failed");
  await expect(failed).toHaveText("Couldn't open stall.csv. This file is gone.");
  await expect(failed.getByRole("button", { name: "Try again" })).toHaveCount(0);
  await expect(reader(page).getByTestId("artifact-wide")).toHaveCount(0);
});

test("#3864: a file the person chooses goes as its bytes; its folder is never reachable through it", async ({
  page,
}) => {
  const botId = await seedBot(HOST, "Cobnut");
  await seedTask(HOST, botId, "Shared list");
  const folder = mkdtempSync(join(tmpdir(), "clawtrate-chosen-"));
  try {
    mkdirSync(join(folder, "stall"));
    const chosen = join(folder, "stall", "list.csv");
    const sibling = join(folder, "stall", "private.txt");
    const chosenBytes = Buffer.from("item,cost\nPears,3\n");
    const siblingBytes = Buffer.from("Not for the bot.\n");
    writeFileSync(chosen, chosenBytes);
    writeFileSync(sibling, siblingBytes);
    // Every frame the page sends its host, and every upload, from here on.
    const frames: string[] = [];
    page.on("websocket", (socket) =>
      socket.on("framesent", ({ payload }) => {
        frames.push(typeof payload === "string" ? payload : payload.toString("utf8"));
      }),
    );
    const uploads: { name: string | null; body: Buffer | null; url: string }[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (request.method() === "POST" && url.pathname === "/attachments")
        uploads.push({
          name: url.searchParams.get("name"),
          body: request.postDataBuffer(),
          url: request.url(),
        });
    });
    await openTask(page, HOST, "Cobnut", "Shared list");
    await page.locator('input[type="file"]').first().setInputFiles(chosen);
    await expect(page.getByTestId("composer").getByText("list.csv")).toBeVisible();
    await field(page).fill("Here is the list.");
    await field(page).press("Enter");
    await expect(transcript(page).getByText("Hello from the scripted bot.")).toBeVisible({
      timeout: 30_000,
    });

    // The chosen file's bytes are kept; nothing else of its folder is, and no path went out.
    expect(storedBytes(chosenBytes)).not.toBeNull();
    expect(storedBytes(siblingBytes)).toBeNull();
    expect(inBotFolder(botId, "private.txt")).toBe(false);
    expect(inBotFolder(botId, "stall")).toBe(false);
    // One upload: the file's own name and exactly its bytes, with no folder in it.
    expect(uploads).toHaveLength(1);
    expect(uploads[0]!.name).toBe("list.csv");
    expect(uploads[0]!.body).toEqual(chosenBytes);
    expect(uploads[0]!.url).not.toContain("clawtrate-chosen-");
    expect(frames.length).toBeGreaterThan(0);
    for (const frame of frames) {
      expect(frame).not.toContain(folder);
      expect(frame).not.toContain("private.txt");
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
