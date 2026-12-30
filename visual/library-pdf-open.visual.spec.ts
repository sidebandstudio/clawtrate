// A PDF the task changed or read, opened from the Library on this Mac's engine, which sends it
// whole: drawn by the same PDF viewer a handed-over PDF is, with its zoom and Find. One that won't
// parse, or is past the engine's limit, says so in the words the reader already has; on a
// gateway, which sends no PDF, nothing changes. Every file is the fixture's own.
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  pictureOnly,
  settle,
  SIZES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const ENGINE = `scene=main&${OTTO_DISK}&panel=open&tab=files&files=covers&wifi=off`;
const GATEWAY = `gateway=on&${ENGINE.replace("&wifi=off", "")}`;

/** What this host saved, as the fixture records it (`bot-files.ts`). */
type Fixture = { clawtrateFixture: { savedFiles: unknown[] } };

test.use(contextFor(WIDE, "dark"));

const row = (page: Page, name: string) =>
  page.getByRole("button", { name: new RegExp(`^${name.replace(".", "\\.")},`) });
const reader = (page: Page) => page.getByTestId("file-reader");

test("F-784: a PDF the task changed opens in the PDF viewer with its pages drawn", async ({
  page,
}) => {
  await openFixture(page, ENGINE);
  await row(page, "quarterly.pdf").click();
  await expect(reader(page).getByRole("heading", { name: "quarterly.pdf" })).toBeVisible();
  await expect(reader(page).locator(".pdf-page[data-drawn]")).toHaveCount(1, { timeout: 20_000 });
  await expect(reader(page).getByTestId("reader-cannot")).toHaveCount(0);
  // Its zoom, as a handed-over PDF has it: the keys from anywhere in the reader.
  const level = reader(page).getByTestId("pdf-zoom-level");
  await expect(level).toHaveAccessibleName("Zoom: fit width");
  await reader(page).locator(".pdf-scroll").focus();
  await page.keyboard.press("ControlOrMeta+=");
  await expect(level).not.toHaveAccessibleName("Zoom: fit width");
  await page.keyboard.press("ControlOrMeta+0");
  await expect(level).toHaveAccessibleName("Zoom: fit width");
  // Find searches its pages.
  await reader(page).getByRole("button", { name: "Find" }).click();
  await page.keyboard.type("Quarterly");
  await expect(reader(page).locator(".pdf-viewer .reader-find")).toContainText("1 of 1");
  await page.keyboard.press("Escape");
  // Save keeps the file as it is.
  await expect(reader(page).getByRole("button", { name: "Save quarterly.pdf" })).toBeVisible();
  // Back goes to the Library, to the row it was opened from.
  await reader(page).getByRole("button", { name: /^Back/ }).click();
  await expect(row(page, "quarterly.pdf")).toBeFocused();
});

test("#1546: select all in a PDF opened from the Library selects nothing around its pages", async ({
  page,
}) => {
  await openFixture(page, ENGINE);
  await row(page, "quarterly.pdf").click();
  await expect(reader(page).locator(".pdf-text").first()).toContainText("Quarterly", {
    timeout: 20_000,
  });
  await reader(page).getByRole("button", { name: "Zoom in" }).click();
  await page.keyboard.press("ControlOrMeta+a");
  const around = await page.evaluate(() => {
    const inside = getSelection()!.getRangeAt(0).commonAncestorContainer;
    return (inside instanceof Element ? inside : inside.parentElement)!.closest(".pdf-viewer");
  });
  expect(around).not.toBeNull();
  expect(await page.evaluate(() => getSelection()!.toString())).toContain("Quarterly");
});

test("F-784: a PDF that won't parse says it can't be shown, with Save, as a handed-over one", async ({
  page,
}) => {
  await openFixture(page, ENGINE);
  for (const name of ["draft.pdf", "scan.pdf"]) {
    await row(page, name).click();
    const cannot = reader(page).getByTestId("reader-cannot");
    await expect(cannot).toContainText(
      "This PDF can't be shown here. Save it to try in another app, or ask for another copy.",
    );
    await expect(cannot).not.toContainText("There's no preview for this kind of file.");
    await expect(cannot.getByRole("button", { name: "Save", exact: true })).toBeVisible();
    await expect(reader(page).locator(".pdf-viewer")).toHaveCount(0);
    await reader(page).getByRole("button", { name: /^Back/ }).click();
  }
});

test("F-784: a PDF past the engine's limit names it, and nothing of it is drawn", async ({
  page,
}) => {
  await openFixture(page, ENGINE);
  await row(page, "archive.pdf").click();
  const cannot = reader(page).getByTestId("reader-cannot");
  await expect(cannot).toContainText("Files up to 5 MB are shown here.");
  await expect(reader(page).locator(".pdf-viewer")).toHaveCount(0);
});

for (const size of [WIDE, SIZES.find((each) => each.phone)!])
  test.describe(`#6742: a file too large to show, ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#6742: Save asks for the whole file by where it is", async ({ page }) => {
      await openFixture(page, `${ENGINE}&handed=desktop`);
      await row(page, "archive.pdf").click();
      const cannot = reader(page).getByTestId("reader-cannot");
      await expect(cannot).toContainText("Files up to 5 MB are shown here.");
      await expect(cannot).not.toContainText("The whole file is in");
      await page.mouse.move(0, 0);
      await settle(page);
      await pictureOnly(page).toHaveScreenshot(`library-too-large-save-dark-${size.name}.png`);
      await cannot.getByRole("button", { name: "Save", exact: true }).click();
      await expect
        .poll(() => page.evaluate(() => (window as unknown as Fixture).clawtrateFixture.savedFiles))
        .toEqual([
          {
            name: "archive.pdf",
            data: "",
            file: { kind: "task", key: "agent:otto:disk-space", path: "report/archive.pdf" },
          },
        ]);
    });

    test("#6742: where the app can't save it, it says where the whole file is", async ({
      page,
    }) => {
      await openFixture(page, ENGINE);
      await row(page, "archive.pdf").click();
      const cannot = reader(page).getByTestId("reader-cannot");
      await expect(cannot).toContainText("The whole file is in Otto's workspace on ");
      await expect(cannot.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
      await page.mouse.move(0, 0);
      await settle(page);
      await pictureOnly(page).toHaveScreenshot(`library-too-large-where-dark-${size.name}.png`);
    });
  });

test("another kind opens as before", async ({ page }) => {
  await openFixture(page, ENGINE);
  await row(page, "disk-2026-11-16.md").click();
  await expect(reader(page).getByRole("tab", { name: "Preview" })).toBeVisible();
  await expect(reader(page).getByRole("tab", { name: "Source" })).toBeVisible();
  await expect(reader(page).locator(".reader-preview")).toContainText("Disk on the media box");
  await expect(reader(page).locator(".pdf-viewer")).toHaveCount(0);
});

test("F-784 F-637: on a gateway, which sends no PDF, it opens as before", async ({ page }) => {
  await openFixture(page, GATEWAY);
  await row(page, "quarterly.pdf").click();
  const cannot = reader(page).getByTestId("reader-cannot");
  await expect(cannot).toContainText(
    "quarterly.pdf isn't text or media. None of the gateway's file readers sends files like this, so it can't be shown or saved here.",
  );
  await expect(reader(page).locator(".pdf-viewer")).toHaveCount(0);
});

// Where a task's PDF was read: kept in this session as a handed-over PDF's is, for its content.
const pageField = (page: Page) => reader(page).getByRole("textbox", { name: "Go to page" });
const zoomLevel = (page: Page) => reader(page).getByTestId("pdf-zoom-level");
/** The zoom's words at one of its steps (`ZOOM_STEPS`). */
const STEP = /^Zoom: (50|67|75|80|90|100|110|125|150|175|200|250|300|400)%\. Fit width$/;
async function openPdf(page: Page, name: string) {
  await row(page, name).click();
  await expect(reader(page).locator(".pdf-page[data-drawn]").first()).toBeVisible({
    timeout: 20_000,
  });
}
/** Read the ledger at page 4, zoomed in once, and go Back: the zoom it was read at. */
async function readLedger(page: Page): Promise<string> {
  await openFixture(page, ENGINE);
  await openPdf(page, "ledger.pdf");
  await reader(page).locator(".pdf-scroll").focus();
  await page.keyboard.press("ControlOrMeta+=");
  // A zoom in lands on a step; the words say the scale drawn, so they show it once it is drawn.
  await expect(zoomLevel(page)).toHaveAccessibleName(STEP);
  const zoom = (await zoomLevel(page).getAttribute("aria-label"))!;
  await pageField(page).fill("4");
  await pageField(page).press("Enter");
  await expect(pageField(page)).toHaveValue("4");
  await reader(page).getByRole("button", { name: /^Back/ }).click();
  await expect(reader(page)).toHaveCount(0);
  return zoom;
}

test("F-784 F-634: a task's PDF reopens at the page and zoom it was read at", async ({ page }) => {
  const zoom = await readLedger(page);
  await openPdf(page, "ledger.pdf");
  await expect(pageField(page)).toHaveValue("4");
  await expect(zoomLevel(page)).toHaveAccessibleName(zoom);
});

test("F-784 F-634: another PDF of the task opens at its first page, at fit width", async ({
  page,
}) => {
  await readLedger(page);
  await openPdf(page, "minutes.pdf");
  await expect(pageField(page)).toHaveValue("1");
  await expect(zoomLevel(page)).toHaveAccessibleName("Zoom: fit width");
});

test("F-784 F-634: a new version of a task's PDF opens at its first page, at fit width", async ({
  page,
}) => {
  await readLedger(page);
  await page.evaluate(() => ((globalThis as { ledgerChanged?: boolean }).ledgerChanged = true));
  await openPdf(page, "ledger.pdf");
  await expect(pageField(page)).toHaveValue("1");
  await expect(zoomLevel(page)).toHaveAccessibleName("Zoom: fit width");
});

test("F-784 F-634: a task's PDF changed while it is open keeps the page it is then read at", async ({
  page,
}) => {
  await openFixture(page, ENGINE);
  await openPdf(page, "ledger.pdf");
  // The bot writes a new version while it is open: the Library's list, fetched again as the tab
  // shows again, says it changed, and the reader reads it again.
  await page.evaluate(() => ((globalThis as { ledgerChanged?: boolean }).ledgerChanged = true));
  await page.getByRole("tab", { name: "Details" }).click();
  await page.getByRole("tab", { name: "Library" }).click();
  await expect(reader(page).locator(".pdf-page").first()).toContainText("Ledger, revised", {
    timeout: 20_000,
  });
  await pageField(page).fill("3");
  await pageField(page).press("Enter");
  await expect(pageField(page)).toHaveValue("3");
  await reader(page).getByRole("button", { name: /^Back/ }).click();
  await expect(reader(page)).toHaveCount(0);
  await openPdf(page, "ledger.pdf");
  await expect(pageField(page)).toHaveValue("3");
  // Page 3 of the new version, the one in view.
  await expect(reader(page).locator(".pdf-page").nth(2)).toContainText("Ledger, revised, page 3", {
    timeout: 20_000,
  });
});

test("F-784 F-634: a task's PDF read again unchanged keeps its viewer, its page and its Find", async ({
  page,
}) => {
  await openFixture(page, ENGINE);
  await openPdf(page, "ledger.pdf");
  await reader(page).getByRole("button", { name: "Find" }).click();
  await page.keyboard.type("page 4");
  await expect(pageField(page)).toHaveValue("4");
  // The viewer marked, to tell whether it is drawn afresh.
  await reader(page)
    .locator(".pdf-viewer")
    .evaluate((viewer) => ((viewer as HTMLElement & { seen?: boolean }).seen = true));
  // The list fetched again as the tab shows again: the file has not changed.
  await page.getByRole("tab", { name: "Details" }).click();
  await page.getByRole("tab", { name: "Library" }).click();
  await expect(pageField(page)).toHaveValue("4");
  await expect(reader(page).getByRole("textbox", { name: "Find in this file" })).toHaveValue(
    "page 4",
  );
  expect(
    await reader(page)
      .locator(".pdf-viewer")
      .evaluate((viewer) => (viewer as HTMLElement & { seen?: boolean }).seen === true),
  ).toBe(true);
});

// A PDF from the Library in the whole window, and a question about it, as for a handed-over one.
const bar = (page: Page) => page.getByTestId("reading-bar");
const ask = (page: Page) => page.getByTestId("ask-about-this");
const chips = (page: Page) => page.getByTestId("quote-chip");
/** The first line of the page's text that reads `text`, selected as a drag over it would. */
const selectLine = (page: Page, text: string) =>
  reader(page)
    .locator(".pdf-text span")
    .filter({ hasText: text })
    .first()
    .evaluate((line) => getSelection()!.selectAllChildren(line));

for (const size of [WIDE, SIZES.find((each) => each.phone)!])
  test.describe(`#3136: a PDF from the Library, ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#3136: it fills the window, and leaving goes back to it at the same page, then to its row", async ({
      page,
    }) => {
      await openFixture(page, ENGINE);
      await openPdf(page, "ledger.pdf");
      await page.getByTestId("artifact-wide").click();
      await expect(bar(page)).toBeVisible();
      await expect(bar(page)).toContainText("ledger.pdf");
      await expect(page.locator(".reading-composer .composer-box")).toBeVisible();
      await page.getByTestId("reading-count").click();
      await expect(page.getByTestId("pdf-strip")).toBeVisible();
      await page.getByTestId("reading-count").click();
      await page.mouse.move(0, 0);
      await settle(page);
      await picture(page, `library-pdf-wide-dark-${size.name}.png`);
      await reader(page).locator(".pdf-scroll").focus();
      const count = page.getByTestId("reading-count");
      await expect(async () => {
        await page.keyboard.press("PageDown");
        await settle(page);
        expect(await count.textContent()).not.toMatch(/^1\b/);
      }).toPass();
      const read = (await count.textContent())!.split(" ")[0]!;
      await page.keyboard.press("Escape");
      await expect(bar(page)).toHaveCount(0);
      await expect(reader(page).getByRole("heading", { name: "ledger.pdf" })).toBeVisible();
      await expect(pageField(page)).toHaveValue(read);
      await reader(page).getByRole("button", { name: /^Back/ }).click();
      await expect(row(page, "ledger.pdf")).toBeFocused();
    });

    test("#3136: a selection in it is quoted in the message field, and nothing is sent", async ({
      page,
    }) => {
      await openFixture(page, ENGINE);
      await openPdf(page, "quarterly.pdf");
      await expect(reader(page).locator(".pdf-text").first()).toContainText("Quarterly", {
        timeout: 20_000,
      });
      await selectLine(page, "Quarterly");
      await expect(ask(page)).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      await picture(page, `library-pdf-ask-dark-${size.name}.png`);
      await ask(page).click();
      await expect(chips(page)).toHaveCount(1);
      await expect(chips(page)).toContainText("Quarterly");
      await expect(page.getByTestId("composer-input")).toBeFocused();
      const sent = await page.evaluate(
        () =>
          (
            window as unknown as { clawtrateFixture: { sent: { type: string }[] } }
          ).clawtrateFixture.sent.filter(({ type }) => type === "sendMessage").length,
      );
      expect(sent).toBe(0);
    });
  });

test("#3136: in a chat this person can't write in, a selection isn't offered as a question", async ({
  page,
}) => {
  await openFixture(page, `${ENGINE}&access=read`);
  await openPdf(page, "quarterly.pdf");
  await expect(reader(page).locator(".pdf-text").first()).toContainText("Quarterly", {
    timeout: 20_000,
  });
  await selectLine(page, "Quarterly");
  await settle(page);
  await expect(ask(page)).toHaveCount(0);
});
