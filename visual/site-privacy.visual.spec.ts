import { test } from "@playwright/test";
import { expect } from "./fixture.ts";

test.describe("saved waitlist links", () => {
  test.use({ javaScriptEnabled: false });

  test("#3724: the old homepage link leads to the waitlist form without JavaScript", async ({
    page,
  }) => {
    await page.goto(new URL("../site/index.html#waitlist", import.meta.url).href);
    const link = page.getByRole("link", { name: "Cloud waitlist" });
    await expect(link).toBeInViewport();
    await expect(link).toHaveAttribute("id", "waitlist");
    await expect(link).toHaveAttribute("href", "pricing/#waitlist");
    await page.goto(new URL("../site/pricing/index.html#waitlist", import.meta.url).href);
    await expect(page.locator("#waitlist form")).toBeInViewport();
    await expect(page.locator("#waitlist form")).toHaveAttribute("method", "post");
  });
});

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
    await expect(topics.getByRole("link")).toHaveCount(10);
    await expect(topics.getByRole("link", { name: "iPhone" })).toHaveAttribute("href", "#iphone");
    for (const link of await topics.getByRole("link").all()) {
      const id = await link.getAttribute("href");
      await link.click();
      await expect(main.locator(id!).getByRole("heading", { level: 2 })).toBeInViewport();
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
