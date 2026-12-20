// Asking about a file (#3864): the table open beside the conversation with a range quoted and
// written about, the range still selected; the same range and draft after the whole window and
// back; an answer that names a row, opening the file there; the Library's search saying it matches
// file names; and a file whose content is gone, never offered again. Dark, then light, at 1440 and
// phone width. The scene is apps/desktop/src/fixture/bot-tables.ts (`artifact-asked`).
import { test, type Page } from "@playwright/test";
import { ASKED_ROW } from "../apps/desktop/src/fixture/bot-tables.ts";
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
const cited = (page: Page) => page.getByTestId("transcript").getByTestId("cited-open");

/** Rows 5 and 6 of the log (the table's fourth and fifth), stop to climb. */
const RIDGE = ["3:1", "3:2", "3:3", "4:1", "4:2", "4:3"];

const open = (page: Page, theme: "dark" | "light") =>
  openFixture(page, `scene=artifact-asked&${OTTO_DISK}&panel=closed&access=write`, theme);

/** The log open in the pane from its row in the conversation, as its table. */
async function show(page: Page) {
  const opener = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText("trail-log.csv", { exact: true }) })
    .locator(".bot-file-open");
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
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

      test("#3864: an answer that names a row opens the file with that row selected", async ({
        page,
      }) => {
        await open(page, theme);
        const transcript = page.getByTestId("transcript");
        await expect(transcript.getByText(ASKED_ROW)).toBeVisible();
        await expect(cited(page)).toHaveText("Open at row 5");
        await expect(cited(page)).toHaveAccessibleName("Open trail-log.csv at row 5");
        await cited(page).scrollIntoViewIfNeeded();
        await cited(page).click();
        await expect(reader(page)).toHaveAttribute("data-body", "table");
        await expect.poll(() => places(page)).toEqual(["3:0", "3:1", "3:2", "3:3", "3:4", "3:5"]);
        await settle(page);
        await picture(page, `ask-file-cited-${theme}-${size.name}.png`);
      });

      test("#3864: the Library's search says it matches file names, not the text inside", async ({
        page,
      }) => {
        await open(page, theme);
        await page.getByRole("button", { name: "Show work panel" }).first().click();
        await page.getByRole("tab", { name: "Library" }).click();
        const search = page.getByRole("searchbox", { name: "Search file names" });
        await expect(search).toHaveAttribute("placeholder", "Search file names");
        await search.fill("ridge top");
        await expect(page.getByTestId("library-no-match")).toContainText(
          "No matching filesSearch matches file names, not the text inside files.",
        );
        await settle(page);
        await picture(page, `ask-file-search-${theme}-${size.name}.png`);
      });

      test("#3864: a file whose content is gone says so, and the answer no longer offers it", async ({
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
        await cited(page).scrollIntoViewIfNeeded();
        await cited(page).click();
        const failed = reader(page).getByTestId("artifact-failed");
        await expect(failed).toHaveText("Couldn't open trail-log.csv. This file is gone.");
        await expect(failed.getByRole("button", { name: "Try again" })).toHaveCount(0);
        const line = page.getByTestId("transcript").getByTestId("cited-gone");
        await expect(line).toHaveText("trail-log.csv is gone.");
        await expect(cited(page)).toHaveCount(0);
        await expect(reader(page).getByTestId("artifact-wide")).toHaveCount(0);
        await settle(page);
        await picture(page, `ask-file-gone-${theme}-${size.name}.png`);
        // With the pane closed, the answer's line in sight: the file is not offered as current.
        await page.getByRole("button", { name: "Close work panel" }).last().click();
        await expect(page.locator(".shell")).toHaveAttribute("data-panel", "closed");
        await line.scrollIntoViewIfNeeded();
        await settle(page);
        await picture(page, `ask-file-removed-${theme}-${size.name}.png`);
      });
    });
