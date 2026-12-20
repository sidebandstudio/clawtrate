// Asking about a file the bot handed over, on the engine (#3864). A table opens in the Work pane;
// a range of it is quoted, and the person writes about it. The range stays selected and the draft
// stays in the message field, its quote with it, through the whole window, back beside the
// conversation, and closing the file and opening it again; asking from the whole window leaves the
// file there. The answer names a row, and offers to open the file at it. A file whose content the
// engine no longer keeps says so, and is never offered again; one the conversation doesn't have is
// never offered at all. And a file the person chooses goes as its bytes alone: nothing of the
// folder it was in reaches the engine. The bot is the web host's scripted agent.

import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { CITED_ROW } from "../apps/desktop/src/engine/scripted-agents.ts";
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

test("#3864: a quoted range and its draft are kept through the whole window and closing the file; the answer opens the file at the row it names", async ({
  page,
}) => {
  const botId = await seedBot(HOST, "Lupin");
  await seedTask(HOST, botId, "Stall list");
  madeByBot(botId, { "stall.csv": STALL });
  await openTask(page, HOST, "Lupin", "Stall list");
  await handOver(page, ["stall.csv"]);
  await openStall(page);

  // A range quoted: its chip in the message field, the range still selected beside it.
  await cell(page, 2, 0).click();
  await cell(page, 2, 2).click({ modifiers: ["Shift"] });
  await reader(page).getByTestId("ask-about-cells").click();
  await expect(chips(page)).toHaveCount(1);
  await expect(reader(page).getByTestId("cells-quoted")).toHaveText("Quoted");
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

  // Sent: the file stays beside the conversation, and the answer offers the row it names.
  await field(page).press("Enter");
  await expect(transcript(page).getByText(CITED_ROW)).toBeVisible({ timeout: 30_000 });
  await expect(reader(page)).toBeVisible();
  const open = transcript(page).getByTestId("cited-open");
  await expect(open).toHaveText("Open at row 4");
  await expect(open).toHaveAccessibleName("Open stall.csv at row 4");

  // Another range in the meantime; the answer's row opens with that row selected, whole.
  await cell(page, 0, 0).click();
  await expect.poll(() => places(page)).toEqual(["0:0"]);
  await open.click();
  await expect(reader(page)).toHaveAttribute("data-body", "table", { timeout: 30_000 });
  await expect.poll(() => places(page)).toEqual(CHEESE);
  await expect(cell(page, 2, 0)).toBeInViewport();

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

test("#3864: a file whose content is gone says so and is not offered again; one the conversation doesn't have is never offered", async ({
  page,
}) => {
  const botId = await seedBot(HOST, "Sorrel");
  await seedTask(HOST, botId, "Stall costs");
  // Its own bytes, so the stored copy removed is this file's alone.
  const own = `${STALL}Plums,Ren,2\n`;
  madeByBot(botId, { "stall.csv": own });
  await openTask(page, HOST, "Sorrel", "Stall costs");
  await handOver(page, ["stall.csv"]);
  await openStall(page);
  await cell(page, 2, 0).click();
  await cell(page, 2, 2).click({ modifiers: ["Shift"] });
  await reader(page).getByTestId("ask-about-cells").click();
  await field(page).fill(DRAFT);
  await field(page).press("Enter");
  await expect(transcript(page).getByText(CITED_ROW)).toBeVisible({ timeout: 30_000 });
  await expect(transcript(page).getByTestId("cited-open")).toHaveText("Open at row 4");

  // The engine no longer keeps its content: the file says it's gone, with nothing to try again.
  const hash = createHash("sha256").update(own).digest("hex");
  const kept = join(dirname(botsRoot()), "files", hash);
  expect(storedBytes(Buffer.from(own))).not.toBeNull();
  rmSync(kept);
  await reader(page).getByRole("button", { name: "Back to this task's files" }).click();
  await transcript(page).getByTestId("cited-open").click();
  const failed = reader(page).getByTestId("artifact-failed");
  await expect(failed).toHaveText("Couldn't open stall.csv. This file is gone.");
  await expect(failed.getByRole("button", { name: "Try again" })).toHaveCount(0);
  // Never offered as current again: the answer's line says so instead.
  await expect(transcript(page).getByTestId("cited-open")).toHaveCount(0);
  await expect(transcript(page).getByTestId("cited-gone")).toHaveText("stall.csv is gone.");

  // A question quoting a file this conversation never had: its answer offers nothing to open.
  await field(page).fill('> Quoting "last-year.csv", row 3:\n> Bread\tKit\t4\n\nWhich row was it?');
  await field(page).press("Enter");
  await expect(transcript(page).getByText(CITED_ROW)).toHaveCount(2, { timeout: 30_000 });
  await expect(transcript(page).getByTestId("cited-gone").last()).toHaveText(
    "last-year.csv is no longer in this conversation.",
  );
});

test("#3864: a file the person chooses goes as its bytes; its folder is never reachable through it", async ({
  page,
}) => {
  const botId = await seedBot(HOST, "Yarrow");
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
    // Every frame the page sends its host, from here on.
    const frames: string[] = [];
    page.on("websocket", (socket) =>
      socket.on("framesent", ({ payload }) => {
        frames.push(typeof payload === "string" ? payload : payload.toString("utf8"));
      }),
    );
    await openTask(page, HOST, "Yarrow", "Shared list");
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
    expect(frames.length).toBeGreaterThan(0);
    for (const frame of frames) {
      expect(frame).not.toContain(folder);
      expect(frame).not.toContain("private.txt");
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
