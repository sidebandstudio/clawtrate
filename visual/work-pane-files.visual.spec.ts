// The Work pane's files with no dead end (F-731): a file in the bot's folder that no view draws
// shows its type in words and saves with Save; the Computer tab of a bot that can use this Mac says
// why it is empty while the connection is away; the whole window reads text in a column under its title, and is not offered for
// a file with nothing to show; a folder past 12 items has a filter. Dark, at 1440 and phone width.
import { readFileSync } from "node:fs";
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";
import { FILES, filesPanel, listed } from "./files-helpers.ts";
import { OPEN, onEngine, type Fixture } from "./link-chips-helpers.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const folderRow = (page: Page, name: string) =>
  filesPanel(page).locator(".file-row", { hasText: name }).first();

/** Rested: no pointer over anything, nothing focused. */
async function rest(page: Page) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settle(page);
}

/** A folder of Otto's workspace, from the task's Files; `engine`: on the engine. */
async function inFolder(page: Page, query: string, folder: string, engine = false) {
  await openFixture(page, query, "dark");
  if (engine) await onEngine(page);
  await listed(page);
  await folderRow(page, "Otto's workspace").click();
  await folderRow(page, folder).click();
  await expect(page.getByRole("heading", { name: folder })).toBeVisible();
}

/** The Computer tab of Otto, who can use this Mac, on the engine with the owner's access. */
async function macTab(page: Page) {
  await openFixture(page, `${OPEN}&panel=open`, "dark");
  await onEngine(page, "reconnecting");
  await page.evaluate(() => {
    const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
    fixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, scopes: ["read", "manage", "operate", "owner"] },
      bots: state.bots.map((bot) => (bot.id === "otto" ? { ...bot, canUseMac: true } : bot)),
    }));
  });
  await page.getByRole("tab", { name: "Computer" }).click();
}

/** A file Otto handed over, open in the Work pane. */
async function handed(page: Page, name: string) {
  await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed`, "dark");
  const row = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator(".bot-file-open");
  await row.scrollIntoViewIfNeeded();
  await row.click();
}

for (const size of [WIDE, PHONE])
  test.describe(`the Work pane's files, ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-731: a file in the bot's folder that no view draws shows its type in words, and Save keeps its bytes", async ({
      page,
    }) => {
      await inFolder(page, `${FILES}&files=save`, "out", true);
      await folderRow(page, "archive.bin").click();
      const reader = page.getByTestId("file-reader");
      const cannot = reader.getByTestId("reader-cannot");
      await expect(cannot).toContainText("TypeBIN file");
      await expect(cannot).toContainText("Folderout");
      await expect(cannot).not.toContainText("application/octet-stream");
      await expect(cannot).toContainText("There's no preview for this kind of file.");
      await rest(page);
      await expect(page).toHaveScreenshot(`work-pane-save-dark-${size.name}.png`);
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        cannot.getByRole("button", { name: "Save", exact: true }).click(),
      ]);
      expect(download.suggestedFilename()).toBe("archive.bin");
      expect([...readFileSync((await download.path())!)]).toEqual([
        0x50, 0x4b, 0x03, 0x04, 0x00, 0x01, 0xfe, 0xff, 0x00, 0x2a,
      ]);
      await expect(reader.getByRole("button", { name: "Save archive.bin" })).toBeVisible();
    });

    test("F-731: the Computer tab says it is reconnecting while the connection is away", async ({
      page,
    }) => {
      await macTab(page);
      const panel = page.locator("#work-tabpanel-computer");
      await expect(panel).toHaveText("Reconnecting… This Mac shows here once Clawtrate is back.");
      await rest(page);
      await expect(page).toHaveScreenshot(`work-pane-mac-reconnecting-dark-${size.name}.png`);
    });

    test("F-731: a folder past 12 items has a filter by name, with how many match", async ({
      page,
    }) => {
      await inFolder(page, `${FILES}&files=loaded`, "logs");
      const filter = filesPanel(page).getByRole("searchbox", {
        name: "Filter this folder by name",
      });
      await filter.fill("transcode");
      await expect(filesPanel(page).locator(".file-list .file-row")).toHaveText([
        /transcode\.log/,
        /Show 50 more/,
      ]);
      await expect(filesPanel(page).getByRole("status")).toHaveText("1 of 250 loaded items");
      await rest(page);
      await expect(page).toHaveScreenshot(`work-pane-folder-filter-dark-${size.name}.png`);
      await filter.press("Escape");
      await expect(filter).toHaveValue("");
    });

    test("F-731: a file with nothing to show is not offered the whole window", async ({ page }) => {
      await handed(page, "voice-note.wav");
      const reader = page.getByTestId("artifact-reader");
      await expect(reader.getByTestId("artifact-cannot")).toBeVisible();
      await expect(reader.getByRole("button", { name: "Save", exact: true })).toBeVisible();
      await expect(reader.getByTestId("artifact-wide")).toHaveCount(0);
    });

    test("F-731: a Markdown file reads in a column centred under its title, as wide as the composer", async ({
      page,
    }) => {
      await handed(page, "disk-report.md");
      const reader = page.getByTestId("artifact-reader");
      await expect(reader.locator(".reader-preview")).toBeVisible();
      await reader.getByTestId("artifact-wide").click();
      await expect(page.getByTestId("reading-bar")).toBeVisible();
      // Where the window is wider than the column; a phone's page keeps its own 32 px sides.
      if (size === WIDE) {
        const body = (await reader.locator(".reader-body").boundingBox())!;
        const composer = (await page.locator(".reading-composer").boundingBox())!;
        expect(body.x).toBe(composer.x);
        expect(body.width).toBe(composer.width);
        // Its views start the column with it.
        expect((await reader.locator(".reader-views").boundingBox())!.x).toBe(body.x);
      }
      await rest(page);
      await expect(page).toHaveScreenshot(`work-pane-whole-markdown-dark-${size.name}.png`);
    });
  });
