// A PDF the task changed or read, opened from the Library on this Mac's engine, which sends it
// whole: drawn by the same PDF viewer a handed-over PDF is, with its zoom and Find. One that won't
// parse, or is past the engine's limit, says so in the words the reader already has; on a
// gateway, which sends no PDF, nothing changes. Every file is the fixture's own.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const ENGINE = `scene=main&${OTTO_DISK}&panel=open&tab=files&files=covers&wifi=off`;
const GATEWAY = ENGINE.replace("&wifi=off", "");

test.use(contextFor(WIDE, "dark"));

const row = (page: Page, name: string) =>
  page.getByRole("button", { name: new RegExp(`^${name.replace(".", "\\.")},`) });
const reader = (page: Page) => page.getByTestId("file-reader");

test("a PDF the task changed opens in the PDF viewer with its pages drawn", async ({ page }) => {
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

test("a PDF that won't parse has no preview, with Save, as a handed-over one", async ({ page }) => {
  await openFixture(page, ENGINE);
  for (const name of ["draft.pdf", "scan.pdf"]) {
    await row(page, name).click();
    const cannot = reader(page).getByTestId("reader-cannot");
    await expect(cannot).toContainText("There's no preview for this kind of file.");
    await expect(cannot.getByRole("button", { name: "Save", exact: true })).toBeVisible();
    await expect(reader(page).locator(".pdf-viewer")).toHaveCount(0);
    await reader(page).getByRole("button", { name: /^Back/ }).click();
  }
});

test("a PDF past the engine's limit names it, and nothing of it is drawn", async ({ page }) => {
  await openFixture(page, ENGINE);
  await row(page, "archive.pdf").click();
  const cannot = reader(page).getByTestId("reader-cannot");
  await expect(cannot).toContainText("Files up to 5 MB are shown here.");
  await expect(reader(page).locator(".pdf-viewer")).toHaveCount(0);
});

test("another kind opens as before", async ({ page }) => {
  await openFixture(page, ENGINE);
  await row(page, "disk-2026-11-16.md").click();
  await expect(reader(page).getByRole("tab", { name: "Preview" })).toBeVisible();
  await expect(reader(page).getByRole("tab", { name: "Source" })).toBeVisible();
  await expect(reader(page).locator(".reader-preview")).toContainText("Disk on the media box");
  await expect(reader(page).locator(".pdf-viewer")).toHaveCount(0);
});

test("on a gateway, which sends no PDF, it opens as before", async ({ page }) => {
  await openFixture(page, GATEWAY);
  await row(page, "quarterly.pdf").click();
  const cannot = reader(page).getByTestId("reader-cannot");
  await expect(cannot).toContainText(
    "quarterly.pdf isn't text or media. None of the gateway's file readers sends files like this, so it can't be shown or saved here.",
  );
  await expect(reader(page).locator(".pdf-viewer")).toHaveCount(0);
});
