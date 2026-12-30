// A Word document and a presentation in a bot's workspace, opened from Files on the engine (#6502):
// drawn as the same file handed over is, from the bytes the engine already sends for Save. One that
// can't be read says so, a file left for another never comes back over it, and what is typed in the
// message field stays. Dark, at 1440 and phone width. Every document is made up
// (packages/ui/test/docx-fixtures.ts, pptx-fixtures.ts).
import { readFileSync } from "node:fs";
import { test, type Page } from "@playwright/test";
import type { BridgeCommand } from "../packages/core/src/index.ts";
import { layoutReportDocx } from "../packages/ui/test/docx-fixtures.ts";
import { talkPptx } from "../packages/ui/test/pptx-fixtures.ts";
import { contextFor, expect, openFixture, settle, SIZES } from "./fixture.ts";
import { FILES, filesPanel, listed } from "./files-helpers.ts";
import { onEngine } from "./link-chips-helpers.ts";
import { MANIFEST, NAME, readNightTransfer, WINDOWS } from "./office-place.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const SURVEY = layoutReportDocx();
const OFFICE: Record<string, Uint8Array> = {
  "survey.docx": SURVEY,
  "crew-talk.pptx": talkPptx(),
  // A zip's start and nothing more.
  "cut-off.docx": new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00]),
};

const reader = (page: Page) => page.getByTestId("file-reader");
const row = (page: Page, name: string) =>
  filesPanel(page).locator(".file-row", { hasText: name }).first();
const back = (page: Page) => reader(page).getByRole("button", { name: /^Back/ });

/** Otto's workspace open in Files, on the engine, with the Office files in it. */
async function workspace(page: Page, files = OFFICE) {
  await openFixture(page, `${FILES}&files=loaded`, "dark");
  await onEngine(page);
  await listed(page);
  await page.evaluate(
    (files) => {
      type Listing = { path: string; entries: unknown[]; totalEntries: number; nextOffset: number };
      type Fixture = { invoke(command: BridgeCommand): Promise<unknown> };
      const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
      const invoke = fixture.invoke.bind(fixture);
      const updatedAt = Date.now() - 60_000;
      fixture.invoke = async (command) => {
        const file =
          command.type === "readWorkspaceFile"
            ? files.find(({ name }) => name === command.path)
            : undefined;
        if (file)
          return {
            status: "cannot-show",
            facts: {
              ...{ name: file.name, path: file.name, size: file.size, updatedAt },
              mimeType: "application/octet-stream",
            },
            limit: { code: "not-text-or-media", mimeType: null },
            file: { bytes: file.size, transfer: { id: null, chunks: 1, data: file.data } },
          };
        const answer = await invoke(command);
        if (command.type !== "listWorkspace" || command.path !== "") return answer;
        const listing = answer as Listing;
        const entries = files.map(({ name, size }) => ({
          ...{ path: name, name, kind: "file", size, updatedAt },
        }));
        return {
          ...listing,
          entries: [...entries, ...listing.entries],
          totalEntries: listing.totalEntries + entries.length,
          nextOffset: listing.nextOffset + entries.length,
        };
      };
    },
    Object.entries(files).map(([name, bytes]) => ({
      ...{ name, size: bytes.length, data: Buffer.from(bytes).toString("base64") },
    })),
  );
  await filesPanel(page)
    .getByRole("button", { name: "Otto's workspace, all files, by folder" })
    .click();
  await expect(row(page, "survey.docx")).toBeVisible();
}

/** Nothing hovered or focused, and the frame drawn. */
async function rest(page: Page) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settle(page);
}

for (const size of [WIDE, PHONE])
  test.describe(`workspace office files, ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#6502: a Word document in the workspace opens with its pages and its Outline", async ({
      page,
    }) => {
      await workspace(page);
      await row(page, "survey.docx").click();
      await expect(reader(page).locator(".docx-sheet").first()).toContainText(
        "Alder Creek water survey",
      );
      await expect(reader(page).getByTestId("reader-cannot")).toHaveCount(0);
      await expect(reader(page).getByRole("button", { name: "Outline" })).toBeVisible();
      await rest(page);
      await expect(page).toHaveScreenshot(`workspace-word-dark-${size.name}.png`);
    });

    test("#6502: a presentation in the workspace opens with its slides", async ({ page }) => {
      await workspace(page);
      await row(page, "crew-talk.pptx").click();
      await expect(reader(page).locator(".pptx-slide")).toHaveCount(3);
      await expect(reader(page).getByTestId("reader-cannot")).toHaveCount(0);
      await expect(reader(page).getByRole("textbox", { name: "Go to slide" })).toBeVisible();
      await rest(page);
      await expect(page).toHaveScreenshot(`workspace-deck-dark-${size.name}.png`);
    });
  });

for (const size of WINDOWS)
  test.describe(`Word from the workspace at ${size.width}`, () => {
    test.use({ ...contextFor(size), reducedMotion: "reduce" });

    test("#6508: enlarging a workspace file and returning keeps Night transfer and its ticket in view", async ({
      page,
    }) => {
      await workspace(page, { ...OFFICE, [NAME]: MANIFEST });
      await row(page, NAME).click();
      await readNightTransfer(reader(page), size);
    });
  });

test.describe("workspace office files", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#6502: Save gives a drawn document's bytes, and one that can't be read says so", async ({
    page,
  }) => {
    await workspace(page);
    await row(page, "survey.docx").click();
    await expect(reader(page).locator(".docx-sheet").first()).toBeVisible();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      reader(page).getByRole("button", { name: "Save survey.docx" }).click(),
    ]);
    expect(readFileSync((await download.path())!).equals(SURVEY)).toBe(true);
    await back(page).click();
    await row(page, "cut-off.docx").click();
    const cannot = reader(page).getByTestId("reader-cannot");
    await expect(cannot).toContainText(
      "This Word document can't be shown here. Save gives the file as it is.",
    );
    await expect(cannot.getByRole("button", { name: "Save", exact: true })).toBeVisible();
  });

  test("#6502: moving quickly between files shows only the one open, and the message being typed stays and sends", async ({
    page,
  }) => {
    await workspace(page);
    const field = page.getByTestId("composer-input");
    await field.fill("Check the creek readings");
    await row(page, "survey.docx").click();
    await back(page).click();
    await row(page, "crew-talk.pptx").click();
    await expect(reader(page).locator(".pptx-slide")).toHaveCount(3);
    await expect(reader(page).locator(".docx-sheet")).toHaveCount(0);
    // Left on its second slide, the deck opens there again.
    const slide = reader(page).getByRole("textbox", { name: "Go to slide" });
    await slide.fill("2");
    await slide.press("Enter");
    await back(page).click();
    await row(page, "survey.docx").click();
    await expect(reader(page).locator(".docx-sheet").first()).toBeVisible();
    await expect(reader(page).locator(".pptx-slide")).toHaveCount(0);
    await back(page).click();
    await row(page, "crew-talk.pptx").click();
    await expect(slide).toHaveValue("2");
    await expect(field).toHaveValue("Check the creek readings");
    await field.press("Enter");
    await expect(field).toHaveValue("");
    await expect(reader(page).locator(".pptx-slide")).toHaveCount(3);
  });
});
