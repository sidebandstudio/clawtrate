// A Word file shows its first page as its cover in the Library (#3063), as a PDF does: in its row,
// drawn by the preview's own sheet drawing at the row's size, beside a PDF's; its icon when the
// file can't be read; and as a document's larger cover, from its Word file when it has no PDF and
// from its PDF when it has both. Dark at 1440 and phone width, and light at 1440. The scenes are
// apps/desktop/src/fixture/files.ts (`files=word-covers`, on this Mac's engine) and bot-files.ts
// (`artifact-word-document`), all of it made up.
import { test, type Locator, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const ROWS = `scene=main&${OTTO_DISK}&panel=open&tab=files&files=word-covers&wifi=off`;
const DOCUMENTS = `scene=artifact-word-document&${OTTO_DISK}&panel=open&tab=files&files=loaded`;

const row = (page: Page, name: string) =>
  page.getByRole("button", { name: new RegExp(`^${name.replace(".", "\\.")},`) });
const library = (page: Page) => page.locator("#work-tabpanel-files");
const survey = (page: Page) =>
  library(page).locator('[data-document="d0c0e003-1b2c-4d3e-8f40-5a6b7c8d9e53"]');
const report = (page: Page) =>
  library(page).locator('[data-document="d0c0e001-1b2c-4d3e-8f40-5a6b7c8d9e51"]');

/** Nothing hovered or focused, the pane drawn. */
async function rest(page: Page) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settle(page);
}

/** The cover in `box` settled: drawn as `drawn` says, its pictures decoded. */
async function settled(box: Locator, drawn: "drawn" | "icon") {
  await expect(box.locator(".file-cover")).toHaveAttribute("data-cover", drawn);
  await expect
    .poll(() =>
      box
        .locator("img")
        .evaluateAll((images: HTMLImageElement[]) =>
          images.every((img) => img.complete && img.naturalWidth > 0),
        ),
    )
    .toBe(true);
}

/** The task's rows with every cover in view settled: the survey's page, the quarterly's page. */
async function openRows(page: Page, theme: "dark" | "light") {
  await openFixture(page, ROWS, theme);
  await settled(row(page, "survey.docx"), "drawn");
  await settled(row(page, "quarterly.pdf"), "drawn");
  await settled(row(page, "old-minutes.docx"), "icon");
  await rest(page);
}

for (const [size, theme] of [
  [WIDE, "dark"],
  [WIDE, "light"],
  [PHONE, "dark"],
] as const) {
  test.describe(`library word covers ${theme} ${size.name}`, () => {
    test.use(contextFor(size, theme));

    test(`#3063: a Word file's row shows its first page beside a PDF's, in ${theme}, and matches its baseline`, async ({
      page,
    }) => {
      await openRows(page, theme);
      await expect(row(page, "survey.docx").locator(".file-word-face .docx-sheet")).toBeVisible();
      await expect(row(page, "quarterly.pdf").locator("img.file-thumb")).toBeVisible();
      await expect(page).toHaveScreenshot(`library-word-covers-${theme}-${size.name}.png`);
    });
  });
}

test.describe("library word covers dark 1440 documents", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#3063: a Word file that can't be read keeps its icon and matches its baseline", async ({
    page,
  }) => {
    await openRows(page, "dark");
    const broken = row(page, "old-minutes.docx");
    await expect(broken.locator(".file-icon svg")).toBeVisible();
    await expect(broken.locator(".file-word-face, img")).toHaveCount(0);
    await expect(page).toHaveScreenshot("library-word-cover-fallback-dark-1440.png");
  });

  test("#3063: a document in Word and Markdown takes its larger cover from its Word file and matches its baseline", async ({
    page,
  }) => {
    await openFixture(page, DOCUMENTS);
    await settled(survey(page), "drawn");
    await settled(report(page), "drawn");
    await expect(survey(page).locator(".file-jacket .file-word-face .docx-sheet")).toBeVisible();
    await rest(page);
    await expect(page).toHaveScreenshot("library-word-document-dark-1440.png");
  });

  test("#3063: a document in PDF and Word keeps one cover, from its PDF, and matches its baseline", async ({
    page,
  }) => {
    await openFixture(page, DOCUMENTS);
    await settled(report(page), "drawn");
    await settled(survey(page), "drawn");
    await expect(report(page).locator(".file-jacket img.file-thumb")).toHaveCount(1);
    await expect(report(page).locator(".file-word-face")).toHaveCount(0);
    await report(page).evaluate((element) => element.scrollIntoView({ block: "center" }));
    await rest(page);
    await expect(report(page)).toHaveScreenshot("library-word-grouped-dark-1440.png");
  });
});

test.describe("library word covers behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#3063: a Word row's cover never holds up the list, and takes no focus or press of its own", async ({
    page,
  }) => {
    // Every read of a file waits until the check lets it go.
    await page.addInitScript(
      () => ((globalThis as { fileReadsHeld?: boolean }).fileReadsHeld = true),
    );
    await openFixture(page, ROWS);
    const survey = row(page, "survey.docx");
    await expect(survey).toBeVisible();
    await expect(row(page, "disk-2026-11-16.md")).toBeVisible();
    await expect(survey.locator(".file-icon svg")).toBeVisible();
    await expect(survey.locator(".file-word-face")).toHaveCount(0);
    await page.evaluate(() => ((globalThis as { fileReadsHeld?: boolean }).fileReadsHeld = false));
    await settled(survey, "drawn");
    const face = survey.locator(".file-word-face");
    await expect(face).toHaveAttribute("aria-hidden", "true");
    // A press on the page drawn is the row's: it opens the file.
    await face.click({ force: true });
    await expect(
      page.getByTestId("file-reader").getByRole("heading", { name: "survey.docx" }),
    ).toBeVisible();
  });

  test("#3063: on a gateway connection a Word row keeps its icon and nothing is read for it", async ({
    page,
  }) => {
    await page.addInitScript(
      () => ((globalThis as { fileReadsSeen?: string[] }).fileReadsSeen = []),
    );
    await openFixture(page, `gateway=on&${ROWS.replace("&wifi=off", "")}`);
    await expect(row(page, "usage.png").locator("img.file-thumb")).toBeVisible();
    await expect(row(page, "survey.docx").locator(".file-icon svg")).toBeVisible();
    await expect(page.locator(".file-cover")).toHaveCount(0);
    const seen = await page.evaluate(
      () => (globalThis as { fileReadsSeen?: string[] }).fileReadsSeen,
    );
    expect(seen!.filter((path) => path.endsWith(".docx"))).toEqual([]);
  });
});
