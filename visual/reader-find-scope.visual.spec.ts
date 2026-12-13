// Find in a workspace file across its views (work-pane.md, sections 6 to 9; F-629; #1506): a
// view with nothing to find, the Changes view, closes Find, so coming back to Source shows no
// bar and leaves focus where the person put it. Find opens again when asked, and stays open, with
// its words, between Preview and Source, which both have text to find in. The scene is
// apps/desktop/src/fixture/files-tools.ts, all made up.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, NOW, openFixture, settle, SIZES } from "./fixture.ts";
import { FILES, listed, openRow } from "./files-helpers.ts";

const NOTE = "disk-2026-11-16.md";

const reader = (page: Page) => page.getByTestId("file-reader");
const head = (page: Page) => reader(page).locator(".files-head");
const findButton = (page: Page) => head(page).getByRole("button", { name: "Find in this file" });
const bar = (page: Page) => reader(page).getByTestId("reader-find");
const field = (page: Page) => reader(page).getByRole("textbox", { name: "Find in this file" });
const count = (page: Page) => bar(page).getByRole("status");
const tab = (page: Page, name: "Preview" | "Source" | "Changes") =>
  reader(page).getByRole("tab", { name });

/** The note open from the task's list, in Source, with focus in its text. */
async function inSource(page: Page) {
  await openFixture(page, `${FILES}&files=tools`, "dark");
  await listed(page);
  await openRow(page, NOTE);
  await tab(page, "Source").click();
  await expect(reader(page).locator(".code-view")).toBeVisible();
  await reader(page).locator(".reader-body").focus();
}

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  test.describe(`reader find scope ${size.name}`, () => {
    test.use({ ...contextFor(size, "dark"), reducedMotion: "reduce" });

    test("F-629: Find left open in Source closes in Changes and stays closed back in Source, by the keys", async ({
      page,
    }) => {
      await inSource(page);
      await page.keyboard.press("ControlOrMeta+f");
      await expect(field(page)).toBeFocused();
      await field(page).fill("disk");
      await expect(count(page)).not.toHaveText("");
      // From the field back to the views: Wrap lines, then the Source tab.
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Shift+Tab");
      await expect(tab(page, "Source")).toBeFocused();
      await page.keyboard.press("ArrowRight");
      await expect(tab(page, "Changes")).toBeFocused();
      await expect(reader(page).locator(".diff, .reader-changes").first()).toBeVisible();
      await expect(bar(page)).toHaveCount(0);
      await page.keyboard.press("ArrowLeft");
      await expect(reader(page).locator(".code-view")).toBeVisible();
      await expect(tab(page, "Source")).toBeFocused();
      await expect(bar(page)).toHaveCount(0);
      // Still so two frames later: nothing opens Find, or takes focus, after the view is drawn.
      await settle(page);
      await expect(bar(page)).toHaveCount(0);
      await expect(tab(page, "Source")).toBeFocused();
    });

    test("F-629: Find left open in Source stays closed back in Source, by the tabs", async ({
      page,
    }) => {
      await inSource(page);
      await findButton(page).click();
      await expect(field(page)).toBeFocused();
      await tab(page, "Changes").click();
      await expect(bar(page)).toHaveCount(0);
      await expect(findButton(page)).toHaveCount(0);
      await tab(page, "Source").click();
      await expect(findButton(page)).toBeVisible();
      await expect(bar(page)).toHaveCount(0);
      await expect(tab(page, "Source")).toBeFocused();
    });

    test("F-629: back in Source after Changes, Find opens again from the key and the button, into its field", async ({
      page,
    }) => {
      await inSource(page);
      await page.keyboard.press("ControlOrMeta+f");
      await expect(field(page)).toBeFocused();
      await tab(page, "Changes").click();
      await tab(page, "Source").click();
      await expect(bar(page)).toHaveCount(0);
      await reader(page).locator(".reader-body").focus();
      await page.keyboard.press("ControlOrMeta+f");
      await expect(field(page)).toBeFocused();
      await expect(field(page)).toHaveValue("");
      await field(page).fill("disk");
      await expect(count(page)).toHaveText(/^1 of \d+$/);
      // Escape gives focus back to where Find was asked for: the text.
      await page.keyboard.press("Escape");
      await expect(bar(page)).toHaveCount(0);
      await expect(reader(page).locator(".reader-body")).toBeFocused();
      await findButton(page).click();
      await expect(field(page)).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(findButton(page)).toBeFocused();
    });

    test("F-629: Find stays open with its words from Preview to Source, and the tabs keep focus", async ({
      page,
    }) => {
      await page.clock.install({ time: NOW });
      await inSource(page);
      await tab(page, "Preview").click();
      await expect(reader(page).locator(".reader-preview")).toBeVisible();
      await reader(page).locator(".reader-body").focus();
      // A person can reach the tab before the next paint. Opening Find must not
      // pull focus back into the field once they have moved on.
      await page.clock.pauseAt(new Date(NOW.getTime() + 60_000));
      await page.keyboard.press("ControlOrMeta+f");
      await expect(field(page)).toBeFocused();
      await field(page).fill("disk");
      await expect(count(page)).toHaveText(/^1 of \d+$/);
      await page.keyboard.press("Shift+Tab");
      await expect(tab(page, "Preview")).toBeFocused();
      await page.keyboard.press("ArrowRight");
      await expect(tab(page, "Source")).toBeFocused();
      await page.clock.runFor(32);
      await page.clock.resume();
      await expect(reader(page).locator(".code-view")).toBeVisible();
      await expect(field(page)).toHaveValue("disk");
      await expect(count(page)).toHaveText(/^1 of \d+$/);
      await expect(tab(page, "Source")).toBeFocused();
      await field(page).click();
      await page.keyboard.press("Enter");
      await expect(count(page)).toHaveText(/^2 of \d+$/);
    });
  });
}
