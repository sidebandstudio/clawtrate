// Asking about a file (#3864): the table open beside the conversation with a range quoted and
// written about, the range still selected; the same range and draft after the whole window and
// back; a sorted table's quoted row coming back on the same file row after Source and Preview;
// the Library's search saying it matches file names; and a file whose content is gone. Dark, then
// light, at 1440 and phone width. The scene is apps/desktop/src/fixture/bot-tables.ts.
import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateBridge } from "../packages/core/src/bridge.ts";
import { contextFor, expect, openFixture, OTTO_DISK, picture, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const DRAFT = "Is the descent after it steep too?";

const reader = (page: Page) => page.getByTestId("artifact-reader");
const cell = (page: Page, row: number, column: number) =>
  reader(page).locator(`[data-cell="${row}:${column}"]`);
const places = (page: Page) =>
  reader(page)
    .locator('[role="grid"] [aria-selected="true"]')
    .evaluateAll((cells) => cells.map((each) => each.getAttribute("data-cell")));
const field = (page: Page) => page.getByTestId("composer-input");
const chips = (page: Page) => page.getByTestId("quote-chip");
/** The log's row in the conversation, which opens it in the pane. */
const opener = (page: Page) =>
  page
    .getByTestId("bot-file")
    .filter({ has: page.getByText("trail-log.csv", { exact: true }) })
    .locator(".bot-file-open");

/** Rows 5 and 6 of the log (the table's fourth and fifth), stop to climb. */
const RIDGE = ["3:1", "3:2", "3:3", "4:1", "4:2", "4:3"];

const open = (page: Page, theme: "dark" | "light") =>
  openFixture(page, `scene=artifact-table&${OTTO_DISK}&panel=closed&access=write`, theme);

/** The log open in the pane from its row in the conversation, as its table. */
async function show(page: Page) {
  await opener(page).scrollIntoViewIfNeeded();
  await opener(page).click();
  await expect(reader(page)).toHaveAttribute("data-body", "table");
}

/**
 * Rows 5 and 6 quoted, and a draft written about them. On a phone the pane is a sheet over the
 * conversation, which gives way to the message field once a passage is quoted: the file opened
 * again there has the same cells selected, quoted.
 */
async function quoteAndWrite(page: Page, phone: boolean) {
  await cell(page, 3, 1).click();
  await cell(page, 4, 3).click({ modifiers: ["Shift"] });
  await reader(page).getByTestId("ask-about-cells").click();
  await expect(chips(page)).toHaveCount(1);
  await field(page).fill(DRAFT);
  if (phone) {
    await expect(page.locator(".shell")).toHaveAttribute("data-panel", "closed");
    await show(page);
  }
  await expect(reader(page).getByTestId("cells-quoted")).toHaveText("Quoted");
  await expect.poll(() => places(page)).toEqual(RIDGE);
}

/** The pane's file closed with its Back; on a phone, the pane's sheet closed after it. */
async function closeFile(page: Page, phone: boolean) {
  await reader(page).getByRole("button", { name: "Back to this task's files" }).click();
  await expect(reader(page)).toHaveCount(0);
  if (!phone) return;
  await page
    .getByRole("dialog", { name: "Work" })
    .getByRole("button", { name: "Close work panel" })
    .click();
  await expect(page.locator(".shell")).toHaveAttribute("data-panel", "closed");
}

for (const theme of ["dark", "light"] as const)
  for (const size of [WIDE, PHONE])
    test.describe(`asking about a file, ${theme}, ${size.name}`, () => {
      test.use(contextFor(size, theme));

      test("#3864: the range quoted stays selected beside the draft, through the whole window, back and opening the file again", async ({
        page,
      }) => {
        await open(page, theme);
        await show(page);
        await quoteAndWrite(page, size.phone === true);
        await picture(page, `ask-file-beside-${theme}-${size.name}.png`);

        await reader(page).getByRole("button", { name: "Show in the whole window" }).click();
        await expect(page.locator(".shell")).toHaveAttribute("data-wide", "true");
        await expect.poll(() => places(page)).toEqual(RIDGE);
        await expect(page.locator(".reading-composer").getByTestId("composer-input")).toHaveValue(
          DRAFT,
        );
        await page.getByTestId("reading-bar").getByRole("button", { name: "Close" }).click();
        await expect(page.locator(".shell")).not.toHaveAttribute("data-wide", "true");
        await closeFile(page, size.phone === true);
        await show(page);
        await expect.poll(() => places(page)).toEqual(RIDGE);
        await expect(reader(page).getByTestId("cells-quoted")).toHaveText("Quoted");
        await expect(chips(page)).toHaveCount(1);
        await expect(field(page)).toHaveValue(DRAFT);
        await settle(page);
        await picture(page, `ask-file-kept-${theme}-${size.name}.png`);
      });

      test("#3864: a sorted table's quoted row comes back on the same file row after Source and Preview", async ({
        page,
      }) => {
        await open(page, theme);
        await show(page);
        // Sorted by its climb, high to low: Ridge top, the file's row 5, first.
        const climb = reader(page).getByRole("button", { name: "climb_m", exact: true });
        await climb.click();
        await climb.click();
        await expect(cell(page, 0, 1)).toHaveText("Ridge top");
        await cell(page, 0, 0).click();
        await cell(page, 0, 3).click({ modifiers: ["Shift"] });
        await reader(page).getByTestId("ask-about-cells").click();
        await expect(chips(page)).toHaveCount(1);
        if (size.phone) await show(page);
        await reader(page).getByRole("tab", { name: "Source" }).click();
        await reader(page).getByRole("tab", { name: "Preview" }).click();
        await expect(reader(page).getByTestId("cells-quoted")).toHaveText("Quoted");
        await expect(cell(page, 0, 1)).toHaveText("Ridge top");
        await expect.poll(() => places(page)).toEqual(["0:0", "0:1", "0:2", "0:3"]);
        await settle(page);
        await picture(page, `ask-file-sorted-${theme}-${size.name}.png`);
      });

      test("#3864: the Library's search says it matches file names and folders, not the text inside", async ({
        page,
      }) => {
        await open(page, theme);
        await page.getByRole("button", { name: "Show work panel" }).first().click();
        await page.getByRole("tab", { name: "Library" }).click();
        const search = page.getByRole("searchbox", { name: "Search file names and folders" });
        await expect(search).toHaveAttribute("placeholder", "Search file names and folders");
        await search.fill("ridge top");
        await expect(page.getByTestId("library-no-match")).toContainText(
          "No matching filesSearch matches file names and folders, not the text inside files.",
        );
        await settle(page);
        await picture(page, `ask-file-search-${theme}-${size.name}.png`);
      });

      test("#3864: a file whose content is gone says so, with nothing to try again", async ({
        page,
      }) => {
        await open(page, theme);
        // The host's answer for the log: its content no longer kept.
        await page.evaluate(() => {
          const w = window as unknown as { clawtrateFixture: ClawtrateBridge };
          const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
          w.clawtrateFixture.invoke = (async (command: BridgeCommand) =>
            command.type === "readChatFile"
              ? { status: "failed", message: "This file is gone.", gone: true }
              : invoke(command as never)) as ClawtrateBridge["invoke"];
        });
        await opener(page).scrollIntoViewIfNeeded();
        await opener(page).click();
        const failed = reader(page).getByTestId("artifact-failed");
        await expect(failed).toHaveText("Couldn't open trail-log.csv. This file is gone.");
        await expect(failed.getByRole("button", { name: "Try again" })).toHaveCount(0);
        await expect(reader(page).getByTestId("artifact-wide")).toHaveCount(0);
        await settle(page);
        await picture(page, `ask-file-gone-${theme}-${size.name}.png`);
      });
    });

test.describe("asking about a file, its rules", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#3864: Quoted shows only while the quote waits in the message field; removed, the cells can be quoted again", async ({
    page,
  }) => {
    await open(page, "dark");
    await show(page);
    await cell(page, 3, 1).click();
    await reader(page).getByTestId("ask-about-cells").click();
    await expect(chips(page)).toHaveCount(1);
    await expect(reader(page).getByTestId("cells-quoted")).toHaveText("Quoted");
    await chips(page).first().getByRole("button").click();
    await expect(chips(page)).toHaveCount(0);
    await expect(reader(page).getByTestId("cells-quoted")).toHaveCount(0);
    await expect(reader(page).getByTestId("ask-about-cells")).toBeVisible();
    await expect.poll(() => places(page)).toEqual(["3:1"]);
    // The same cell, by the key: quoted again.
    await cell(page, 3, 1).focus();
    await page.keyboard.press("ControlOrMeta+l");
    await expect(chips(page)).toHaveCount(1);
    await expect(reader(page).getByTestId("cells-quoted")).toHaveText("Quoted");
  });

  test("#3864: a quote on a workbook's second sheet keeps its cells there, through closing and opening the file", async ({
    page,
  }) => {
    await openFixture(page, `scene=artifact-sheet&${OTTO_DISK}&panel=closed&access=write`, "dark");
    const book = page
      .getByTestId("bot-file")
      .filter({ has: page.getByText("trail-budget.xlsx", { exact: true }) })
      .locator(".bot-file-open");
    const sheet = (name: string) => reader(page).getByRole("tab", { name, exact: true });
    await book.click();
    await expect(reader(page)).toHaveAttribute("data-body", "xlsx");
    await sheet("Hours").click();
    await cell(page, 0, 1).click();
    await reader(page).getByTestId("ask-about-cells").click();
    await expect(chips(page)).toContainText("sheet Hours");
    const words = await cell(page, 0, 1).innerText();
    await reader(page).getByRole("button", { name: "Back to this task's files" }).click();
    await expect(reader(page)).toHaveCount(0);
    await book.click();
    await expect(reader(page)).toHaveAttribute("data-body", "xlsx");
    await sheet("Hours").click();
    await expect.poll(() => places(page)).toEqual(["0:1"]);
    await expect(cell(page, 0, 1)).toHaveText(words);
    await expect(reader(page).getByTestId("cells-quoted")).toHaveText("Quoted");
  });

  test("#3864: the Library's search matches a folder in a file's path, as its words say", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&panel=open&tab=files&files=loaded`, "dark");
    const library = page.locator("#work-tabpanel-files");
    const search = library.getByRole("searchbox", { name: "Search file names and folders" });
    await search.fill("notes/");
    await expect(library.locator(".file-row", { hasText: "media-box.md" }).first()).toBeVisible();
    await search.fill("ridge top");
    await expect(library.getByTestId("library-no-match")).toContainText(
      "Search matches file names and folders, not the text inside files.",
    );
  });
});
