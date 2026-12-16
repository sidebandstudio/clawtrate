// The Work pane, under the page's own policy for pictures: a picture the task changed shows as
// its picture in the Library's row, a small copy of it drawn for the row, and Clawtrate's guidance
// under Instructions reads as formatted text, without the markers and notice the file carries.
import { test } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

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

test("F-772: Clawtrate's guidance reads as formatted text, without its markers", async ({
  page,
}) => {
  await openFixture(page, PANE);
  await page.getByRole("tab", { name: "Instructions" }).click();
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
