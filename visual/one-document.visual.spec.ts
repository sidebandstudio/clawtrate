// A document a bot sent in several formats, as the engine recorded it, shows in the Library as one
// row: its cover, its name and time, a chip for each format and one pin. Files the record doesn't
// group stay rows of their own. Pictures dark at 1440 and phone width, and light at 1440: the
// Library, a chip focused by keyboard, the document pinned, the PDF filter, and an earlier document
// folded. Then the behaviour. The scene is apps/desktop/src/fixture/bot-files.ts
// (`artifact-document`), all of it made up.
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  settle,
  SIZES,
  type Theme,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const TASK = "agent:otto:disk-space";
const SCENE = `scene=artifact-document&${OTTO_DISK}&panel=open&tab=files&files=loaded`;
/** The report's Word file, as the fixture names it. */
const REPORT_WORD = "artifact_managed_media_d0c0a002-1b2c-4d3e-8f40-5a6b7c8d9e42";
const ROTA = "artifact_managed_media_d0c0a003-1b2c-4d3e-8f40-5a6b7c8d9e43";

const library = (page: Page) => page.locator("#work-tabpanel-files");
const report = (page: Page) =>
  library(page).locator('[data-document="d0c0e001-1b2c-4d3e-8f40-5a6b7c8d9e51"]');
const guide = (page: Page) =>
  library(page).locator('[data-document="d0c0e002-1b2c-4d3e-8f40-5a6b7c8d9e52"]');
const pinned = (page: Page) => page.getByTestId("library-pinned");
const chip = (page: Page, name: string) =>
  library(page).getByRole("button", { name: `Open ${name}`, exact: true });

/** The scene with the report's cover drawn from its PDF's first page. */
async function open(page: Page, theme: Theme = "dark") {
  await openFixture(page, SCENE, theme);
  await expect(
    page.getByRole("searchbox", { name: "Search file names and folders" }),
  ).toBeVisible();
  await expect(report(page).locator(".file-jacket img.file-thumb")).toBeVisible();
  await expect
    .poll(() =>
      report(page)
        .locator(".file-jacket img")
        .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0),
    )
    .toBe(true);
}

/** Nothing hovered or focused, the pane drawn. */
async function rest(page: Page) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settle(page);
}

async function filterBy(page: Page, kind: string) {
  await library(page).getByRole("button", { name: "Filter and sort" }).click();
  await page.getByRole("button", { name: kind, exact: true }).click();
}

const stored = (page: Page) =>
  page.evaluate(() =>
    Object.fromEntries(
      Object.keys(localStorage)
        .filter((key) => key.startsWith("clawtrate.libraryPins:"))
        .map((key) => [key, JSON.parse(localStorage.getItem(key)!) as { key: string }[]]),
    ),
  );

for (const [size, theme] of [
  [WIDE, "dark"],
  [WIDE, "light"],
  [PHONE, "dark"],
] as const) {
  test.describe(`one document ${theme} ${size.name}`, () => {
    test.use(contextFor(size, theme));

    test("a document in PDF and Word is one row beside a file of its own; matches its baseline", async ({
      page,
    }) => {
      await open(page, theme);
      await expect(report(page).locator(".file-document-name")).toHaveText("Trail report");
      await expect(report(page).locator(".file-format-word")).toHaveText(["PDF", "Word"]);
      await expect(
        library(page).getByRole("list", { name: "Today" }).locator(":scope > li"),
      ).toHaveCount(2);
      await expect(
        library(page).getByRole("button", { name: /^crew-rota\.docx, sent/ }),
      ).toBeVisible();
      await rest(page);
      await expect(page).toHaveScreenshot(`one-document-${theme}-${size.name}.png`);
    });
  });
}

for (const size of [WIDE, PHONE]) {
  test.describe(`one document states dark ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("a chip focused by keyboard matches its baseline", async ({ page }) => {
      await open(page);
      await rest(page);
      await report(page).locator(".file-document-name").focus();
      await page.keyboard.press("Tab");
      await expect(chip(page, "trail-report.pdf")).toBeFocused();
      await expect(report(page).locator(".file-pin")).toHaveCSS("opacity", "1");
      await settle(page);
      await expect(page).toHaveScreenshot(`one-document-chip-focus-dark-${size.name}.png`);
    });

    test("the document pinned matches its baseline", async ({ page }) => {
      await open(page);
      await library(page).getByRole("button", { name: "Pin Trail report", exact: true }).click();
      await expect(pinned(page).locator(".file-document-name")).toHaveText(["Trail report"]);
      await expect(
        library(page).getByRole("button", { name: "Unpin Trail report", exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
      await rest(page);
      await expect(page).toHaveScreenshot(`one-document-pinned-dark-${size.name}.png`);
    });

    test("the PDF filter shows only the document's PDF chip; matches its baseline", async ({
      page,
    }) => {
      await open(page);
      await filterBy(page, "PDF");
      await expect(report(page).locator(".file-format-word")).toHaveText(["PDF"]);
      // Saturday's guide too, by its name, with its PDF chip alone.
      await expect(guide(page).locator(".file-document-name")).toHaveText("Ridge loop guide");
      await expect(guide(page).locator(".file-format-word")).toHaveText(["PDF"]);
      await expect(
        library(page).getByRole("button", { name: /^ridge-guide\.pdf, sent/ }),
      ).toHaveCount(0);
      await expect(library(page).getByRole("button", { name: /^crew-rota\.docx/ })).toHaveCount(0);
      await rest(page);
      await expect(page).toHaveScreenshot(`one-document-filter-pdf-dark-${size.name}.png`);
    });

    test("an earlier document folds as one compact row of its name and chips; matches its baseline", async ({
      page,
    }) => {
      await open(page);
      const fold = library(page).getByRole("button", { name: /^\d+ earlier files?$/ });
      // The first files of the task, and the guide counted once.
      await expect(fold).toHaveText("6 earlier files");
      await fold.click();
      const earlier = page.getByTestId("sent-earlier");
      await expect(guide(page)).toHaveAttribute("data-compact", "true");
      await expect(
        guide(page).getByRole("button", { name: "Ridge loop guide", exact: true }),
      ).toBeVisible();
      await expect(guide(page).locator(".file-format-word")).toHaveText(["PDF", "Word"]);
      await expect(guide(page).getByRole("button", { name: /^Pin / })).toHaveAccessibleName(
        "Pin Ridge loop guide",
      );
      await expect(earlier.getByRole("button", { name: /^ridge-guide\./ })).toHaveCount(0);
      await guide(page).scrollIntoViewIfNeeded();
      await rest(page);
      await expect(page).toHaveScreenshot(`one-document-earlier-dark-${size.name}.png`);
    });
  });
}

test.describe("one document behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("an earlier document's Word copy opens from its chip", async ({ page }) => {
    await open(page);
    await library(page)
      .getByRole("button", { name: /^\d+ earlier files?$/ })
      .click();
    await chip(page, "ridge-guide.docx").click();
    await expect(page.getByTestId("artifact-reader")).toContainText("ridge-guide.docx");
    await library(page).getByRole("button", { name: /^Back/ }).first().click();
    await expect(chip(page, "ridge-guide.docx")).toBeFocused();
  });

  test("the row's stops are the name, each chip, then the pin; the cover is none", async ({
    page,
  }) => {
    await open(page);
    const row = report(page);
    await expect(row.locator(".file-jacket")).toHaveAttribute("tabindex", "-1");
    await expect(row.locator(".file-jacket")).toHaveAccessibleName("Preview trail-report.pdf");
    const name = row.getByRole("button", { name: "Trail report", exact: true });
    await name.focus();
    const stops: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      await page.keyboard.press("Tab");
      stops.push(
        await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? ""),
      );
    }
    expect(stops).toEqual(["Open trail-report.pdf", "Open trail-report.docx", "Pin Trail report"]);
    await expect(row).toMatchAriaSnapshot(`
      - listitem:
        - button "Preview trail-report.pdf"
        - button "Trail report"
        - text: /\\d+:\\d+ PM/
        - button "Open trail-report.pdf"
        - button "Open trail-report.docx"
        - button "Pin Trail report"
    `);
  });

  test("the cover and the name open the first format, each chip its own", async ({ page }) => {
    await open(page);
    const reader = page.getByTestId("artifact-reader");
    await report(page).locator(".file-jacket").click();
    await expect(reader).toContainText("trail-report.pdf");
    await library(page).getByRole("button", { name: /^Back/ }).first().click();
    await chip(page, "trail-report.docx").click();
    await expect(reader).toContainText("trail-report.docx");
    await library(page).getByRole("button", { name: /^Back/ }).first().click();
    // Back comes back to the chip that opened it.
    await expect(chip(page, "trail-report.docx")).toBeFocused();
    await report(page).getByRole("button", { name: "Trail report", exact: true }).click();
    await expect(reader).toContainText("trail-report.pdf");
  });

  test("search finds the document by its name and by each format's file name", async ({ page }) => {
    await open(page);
    const search = page.getByRole("searchbox", { name: "Search file names and folders" });
    await search.fill("trail report");
    await expect(report(page).locator(".file-format-word")).toHaveText(["PDF", "Word"]);
    await search.fill("report.docx");
    await expect(report(page).locator(".file-format-word")).toHaveText(["Word"]);
    await search.fill("rota");
    await expect(report(page)).toHaveCount(0);
    await expect(library(page).getByRole("button", { name: /^crew-rota\.docx/ })).toBeVisible();
  });

  test("the Word filter keeps the document with its Word chip and the rota", async ({ page }) => {
    await open(page);
    await filterBy(page, "Word");
    await expect(report(page).locator(".file-format-word")).toHaveText(["Word"]);
    await expect(library(page).getByRole("button", { name: /^crew-rota\.docx/ })).toBeVisible();
  });

  test("a pin kept on one format before shows on the document, and unpinning drops it", async ({
    page,
  }) => {
    await open(page);
    // A pin on the rota names the bot's pins on this gateway.
    await library(page).getByRole("button", { name: "Pin crew-rota.docx", exact: true }).click();
    const [key] = Object.keys(await stored(page));
    // The report's Word file pinned as an app that showed it alone pinned it.
    await page.evaluate(
      ({ key, pin }) => {
        const pins = JSON.parse(localStorage.getItem(key!)!) as { key: string; at: number }[];
        localStorage.setItem(key!, JSON.stringify([...pins, { key: pin, at: 1 }]));
      },
      { key, pin: `sent:${TASK}:id:${REPORT_WORD}` },
    );
    await page.reload();
    await expect(
      page.getByRole("searchbox", { name: "Search file names and folders" }),
    ).toBeVisible();
    await expect(pinned(page).locator(".file-document-name")).toHaveText(["Trail report"]);
    const unpin = library(page).getByRole("button", { name: "Unpin Trail report", exact: true });
    await expect(unpin).toHaveAttribute("aria-pressed", "true");
    await unpin.click();
    await expect(report(page).getByRole("button", { name: "Pin Trail report" })).toBeFocused();
    // The rota's pin alone is left.
    expect(((await stored(page))[key!] ?? []).map((each) => each.key)).toEqual([
      `sent:${TASK}:id:${ROTA}`,
    ]);
  });
});
