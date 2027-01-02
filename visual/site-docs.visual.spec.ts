import { test } from "@playwright/test";
import { expect } from "./fixture.ts";

const docs = new URL("../site/docs/index.html", import.meta.url).href;

test.use({ reducedMotion: "reduce" });

test.beforeEach(async ({ page }) => {
  await page.route(/^https?:/, (route) => route.abort());
});

test("#1776: search the docs and jump to a result with the keyboard", async ({ page }) => {
  await page.goto(docs);
  const chapters = page.getByRole("navigation", { name: "Chapters" });
  await chapters.getByRole("button", { name: "Search" }).click();
  const search = page.getByRole("dialog", { name: "Search" });
  const field = search.getByRole("combobox");
  await expect(field).toBeFocused();
  await field.fill("zzz-no-match");
  await expect(search.getByText('Nothing in these docs matches "zzz-no-match".')).toBeVisible();
  await expect(search.getByRole("option")).toHaveCount(0);

  await field.fill("report");
  const selected = search.getByRole("option", { selected: true });
  await expect(selected).toContainText("Report a bug");
  await field.press("ArrowDown");
  await expect(selected).toContainText("Report a security issue");
  await field.press("Enter");
  await expect(search).toBeHidden();
  await expect(page).toHaveURL(`${docs}#report-a-security-issue`);
  const heading = page.locator("#report-a-security-issue-title");
  await expect(heading).toBeInViewport();
  await expect(heading).toBeFocused();
  await expect(chapters.getByRole("link", { name: "Report a security issue" })).toHaveAttribute(
    "aria-current",
    "location",
  );
});

test("#9497: a Search result for a smaller heading leads to that heading", async ({ page }) => {
  await page.goto(docs);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const search = page.getByRole("dialog", { name: "Search" });
  await search.getByRole("combobox").fill("codex/install.sh");
  const first = search.getByRole("option").first();
  await expect(first).toContainText("CodexGet started · Update Claude Code or Codex");
  await first.click();
  await expect(search).toBeHidden();
  const heading = page.getByRole("heading", { name: "Codex", exact: true, level: 4 });
  await expect(heading).toBeFocused();
  await expect(page).toHaveURL(`${docs}#update-agents-codex`);
  await expect(heading).toBeInViewport({ ratio: 1 });
  // At the top of the window, clear of the bar.
  expect((await heading.boundingBox())!.y).toBeLessThan(200);
});

test("#9497: a Search result for a smaller heading without an id leads to its section", async ({
  page,
}) => {
  await page.goto(docs);
  await page.evaluate(() =>
    document
      .querySelectorAll("#update-agents h4")
      .forEach((heading) => heading.removeAttribute("id")),
  );
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const search = page.getByRole("dialog", { name: "Search" });
  await search.getByRole("combobox").fill("codex/install.sh");
  await search.getByRole("option").first().click();
  await expect(search).toBeHidden();
  const section = page.getByRole("heading", { name: "Update Claude Code or Codex", level: 3 });
  await expect(section).toBeFocused();
  await expect(page).toHaveURL(`${docs}#update-agents`);
  await expect(section).toBeInViewport({ ratio: 1 });
});

test("#1776: dismiss the chapters sheet or follow a section on a narrow window", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(docs);
  const opener = page.getByRole("button", { name: /^Chapters/ });
  const sheet = page.getByRole("navigation", { name: "Chapters" });
  await expect(sheet).toBeHidden();
  await opener.click();
  await expect(opener).toHaveAttribute("aria-expanded", "true");
  await expect(sheet.getByRole("link", { name: "Get started" })).toBeFocused();
  await expect(page.locator("main")).toHaveJSProperty("inert", true);
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(opener).toBeFocused();

  await opener.click();
  await sheet.getByRole("link", { name: "Make your first bot" }).click();
  await expect(sheet).toBeHidden();
  await expect(opener).toHaveAttribute("aria-expanded", "false");
  await expect(opener).toContainText("Make your first bot");
  await expect(page.getByRole("main").locator("#make-a-bot-title")).toBeInViewport();
});

test("#1776: chapter links still work when the docs script fails to load", async ({ page }) => {
  await page.route("**/docs.js", (route) => route.abort());
  await page.goto(docs);
  const chapters = page.getByRole("navigation", { name: "Chapters" });
  await expect(chapters.getByRole("button", { name: "Search" })).toBeHidden();
  await expect(chapters.getByRole("link", { name: "Start on a Mac" })).toBeVisible();
  const link = chapters.getByRole("link", { name: "Share a skill" });
  await expect(link).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("button", { name: /^Chapters/ })).toBeHidden();
  await link.click();
  await expect(page).toHaveURL(`${docs}#share-a-skill`);
  await expect(page.locator("#share-a-skill-title")).toBeInViewport();
});

test("#1776: the docs bar fits at 320 pixels and opens Search", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(docs);
  await page.evaluate(() => document.fonts.ready);
  const bar = page.getByRole("banner");
  const search = bar.getByRole("button", { name: "Search docs" });
  for (const control of [
    bar.getByRole("link", { name: "Clawtrate home" }),
    search,
    bar.getByRole("button", { name: "Switch to light" }),
    bar.getByRole("button", { name: "Menu" }),
    bar.getByRole("button", { name: /^Chapters/ }),
  ]) {
    await expect(control).toBeInViewport({ ratio: 1 });
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await search.click();
  await expect(page.getByRole("combobox", { name: "Search the docs" })).toBeFocused();
});
