import { test } from "@playwright/test";
import { expect } from "./fixture.ts";

for (const width of [390, 1440]) {
  test(`#3641: the privacy page explains where work goes and links to waitlist removal at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.route("https://**/*", (route) => route.abort());
    await page.goto(new URL("../site/privacy/index.html", import.meta.url).href);
    await page.evaluate(() => document.fonts.ready);
    const main = page.getByRole("main");
    await expect(main).toHaveScreenshot(`site-privacy-${width}.png`);
    const topics = main.getByRole("navigation", { name: "On this page" });
    await expect(topics.getByRole("link")).toHaveCount(7);
    for (const link of await topics.getByRole("link").all()) {
      const id = await link.getAttribute("href");
      await link.click();
      await expect(main.locator(id!).getByRole("heading")).toBeInViewport();
    }
    await expect(main.getByRole("link", { name: "waitlist form" })).toHaveAttribute(
      "href",
      "../pricing/#waitlist",
    );
    const theme = page.getByRole("button", { name: "Switch to light" });
    await expect(theme).toBeVisible();
    await theme.click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  });
}
