// The Work pane, under the page's own policy for pictures: a picture the task changed shows as
// its picture in the Library's row, a small copy of it drawn for the row, and a PDF its first
// page; Clawtrate's guidance under Instructions reads as formatted text, without the markers and
// notice the file carries.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";
import { openInstructions } from "./bots-helpers.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PANE = `scene=main&${OTTO_DISK}&panel=open&tab=files&files=loaded`;

test.use(contextFor(WIDE, "dark"));

test("F-771: a picture the task changed shows as its picture in the Library's row", async ({
  page,
}) => {
  await openFixture(page, PANE);
  const thumb = page.getByRole("button", { name: /^usage\.png,/ }).locator("img.file-thumb");
  await expect(thumb).toBeVisible();
  // Drawn, not the browser's broken picture: the page's policy admits its address.
  await expect
    .poll(() => thumb.evaluate((img: HTMLImageElement) => (img.complete ? img.naturalWidth : 0)))
    .toBeGreaterThan(0);
  await expect(thumb).toHaveAttribute("src", /^data:image\/png;base64,/);
  // A small copy for the row, never the whole file.
  const size = await thumb.evaluate((img: HTMLImageElement) => [
    img.naturalWidth,
    img.naturalHeight,
  ]);
  expect(Math.max(...size)).toBeLessThanOrEqual(96);
});

// On this Mac's engine, PDFs sent whole as it sends them: quarterly.pdf draws, scan.pdf isn't a
// PDF, and archive.pdf is past the rows' cap.
const COVERS = `scene=main&${OTTO_DISK}&panel=open&tab=files&files=covers&wifi=off`;
const pdfRow = (page: Page, name: string) =>
  page.getByRole("button", { name: new RegExp(`^${name.replace(".", "\\.")},`) });

test("F-771: a PDF the task changed shows its first page in the Library's row", async ({
  page,
}) => {
  await openFixture(page, COVERS);
  const cover = pdfRow(page, "quarterly.pdf").locator("img.file-thumb");
  await expect(cover).toBeVisible();
  // Drawn, not the browser's broken picture: the page's policy admits its address.
  await expect
    .poll(() => cover.evaluate((img: HTMLImageElement) => (img.complete ? img.naturalWidth : 0)))
    .toBeGreaterThan(0);
  await expect(cover).toHaveAttribute("src", /^data:image\/png;base64,/);
  const drawn = await cover.evaluate((img: HTMLImageElement) => {
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const context = canvas.getContext("2d")!;
    context.drawImage(img, 0, 0);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let blue = 0;
    for (let at = 0; at < data.length; at += 4) if (data[at + 2]! > data[at]! + 60) blue += 1;
    return { width: canvas.width, height: canvas.height, blue };
  });
  // Its first page, from the top: the page's blue band is in it, so it is no empty square.
  expect(drawn.blue).toBeGreaterThan(50);
  // A small copy for the row, never the whole page.
  expect(Math.max(drawn.width, drawn.height)).toBeLessThanOrEqual(96);
});

test("F-771: a PDF that won't parse, or is past the cap, keeps its icon", async ({ page }) => {
  await openFixture(page, COVERS);
  // Covers are made one at a time, from the top of the list: scan.pdf's is tried before
  // quarterly.pdf's is drawn.
  await expect(pdfRow(page, "quarterly.pdf").locator("img.file-thumb")).toBeVisible();
  for (const name of ["scan.pdf", "archive.pdf"]) {
    const box = pdfRow(page, name).locator(".file-icon");
    await expect(box.locator("svg")).toBeVisible();
    await expect(box.locator("img")).toHaveCount(0);
  }
});

test("F-771: a PDF row's cover never holds up the list", async ({ page }) => {
  // Every read of a file waits until the check lets it go.
  await page.addInitScript(
    () => ((globalThis as { fileReadsHeld?: boolean }).fileReadsHeld = true),
  );
  await openFixture(page, COVERS);
  const row = pdfRow(page, "quarterly.pdf");
  await expect(row).toBeVisible();
  await expect(pdfRow(page, "disk-2026-11-16.md")).toBeVisible();
  await expect(row.locator(".file-icon svg")).toBeVisible();
  await expect(row.locator("img")).toHaveCount(0);
  await page.evaluate(() => ((globalThis as { fileReadsHeld?: boolean }).fileReadsHeld = false));
  await expect(row.locator("img.file-thumb")).toBeVisible();
});

test("F-771: on a gateway connection a PDF row keeps its icon and nothing is read for it", async ({
  page,
}) => {
  await page.addInitScript(() => ((globalThis as { fileReadsSeen?: string[] }).fileReadsSeen = []));
  await openFixture(page, `gateway=on&${COVERS.replace("&wifi=off", "")}`);
  // The picture's row is read and drawn, so reads are being seen.
  await expect(pdfRow(page, "usage.png").locator("img.file-thumb")).toBeVisible();
  await expect(pdfRow(page, "quarterly.pdf").locator(".file-icon svg")).toBeVisible();
  // No PDF row asks for a cover: none has the box one is drawn in, and none was read.
  await expect(page.locator(".file-cover")).toHaveCount(0);
  const seen = await page.evaluate(
    () => (globalThis as { fileReadsSeen?: string[] }).fileReadsSeen,
  );
  expect(seen).toContain("charts/usage.png");
  expect(seen!.filter((path) => path.endsWith(".pdf"))).toEqual([]);
});

test("F-772: Clawtrate's guidance reads as formatted text, without its markers", async ({
  page,
}) => {
  await openFixture(page, PANE);
  await openInstructions(page);
  await page.getByRole("button", { name: /^Clawtrate guidance/ }).click();
  const guidance = page.locator("#instructions-guidance-text");
  await expect(guidance).toContainText(
    "Clawtrate keeps this part of AGENTS.md separate from your edits.",
  );
  await expect(
    guidance.getByRole("heading", { level: 2, name: "How you talk to your person" }),
  ).toBeVisible();
  await expect(guidance).not.toContainText("<!--");
  await expect(guidance).not.toContainText("clawtrate:guides");
  await expect(guidance.getByRole("textbox")).toHaveCount(0);
});
