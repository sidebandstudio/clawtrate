import { readFileSync } from "node:fs";
import { test, type Page } from "@playwright/test";
import { expect } from "./fixture.ts";

const GUIDE = new URL("../site/docs/index.html", import.meta.url);

/**
 * The guide as deployed with a Windows version, or without one: this repeats in short what
 * fillWindowsPage does (site-windows.visual.spec.ts).
 */
async function openGuide(page: Page, windows: boolean, width: number) {
  const html = readFileSync(GUIDE, "utf8").replace(
    windows
      ? /<!-- \/?windows-installer -->/g
      : /<!-- windows-installer -->[\s\S]*?<!-- \/windows-installer -->/g,
    "",
  );
  await page.setViewportSize({ width, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route(/^https?:/, (route) => route.abort());
  // Opened from its own folder, so its styles and pictures load.
  await page.goto(GUIDE.href);
  await page.evaluate((filled) => {
    document.open();
    document.write(filled);
    document.close();
  }, html);
  await page.evaluate(() => document.fonts.ready);
}

for (const width of [390, 1440]) {
  test(`#8991: the guide starts, updates and fixes a bot's program on Windows at ${width}`, async ({
    page,
  }) => {
    await openGuide(page, true, width);
    for (const id of ["start-windows", "update-agents", "connection-and-sign-in-errors"])
      await expect(page.locator(`#${id}`)).toHaveScreenshot(`site-guide-${id}-${width}.png`);
    // The commands are long: they stay inside the page.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  });
}

test("#8991: Search and the chapters list find the Windows part only with a Windows version", async ({
  page,
}) => {
  for (const windows of [true, false]) {
    await openGuide(page, windows, 1440);
    const chapters = page.getByRole("navigation", { name: "Chapters" });
    await expect(chapters.getByRole("link", { name: "Start on a Mac" })).toBeVisible();
    await expect(chapters.getByRole("link", { name: "Start on Windows" })).toHaveCount(
      windows ? 1 : 0,
    );
    await chapters.getByRole("button", { name: "Search" }).click();
    const search = page.getByRole("dialog", { name: "Search" });
    await search.getByRole("combobox").fill("PowerShell");
    const found = search.getByRole("option").filter({ hasText: "Start on Windows" });
    if (windows) await expect(found.first()).toBeVisible();
    else await expect(search.getByRole("option")).toHaveCount(0);
  }
});
