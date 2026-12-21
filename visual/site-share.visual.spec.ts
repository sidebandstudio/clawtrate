import { test } from "@playwright/test";
import { expect } from "./fixture.ts";

for (const width of [390, 1440]) {
  test(`#3648: the Mac download and use cases pages show the current slogan at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.route("https://**/*", (route) => route.abort());
    for (const path of ["download/mac", "use-cases"]) {
      await page.goto(new URL(`../site/${path}/index.html`, import.meta.url).href);
      await page.evaluate(() => document.fonts.ready);
      const footer = page.getByRole("contentinfo");
      await expect(footer.locator(".lockup")).toHaveText("Clawtrate");
      await expect(footer).toContainText("Your agents, orchestrated.");
      await expect(footer).toHaveScreenshot(`site-footer-${path.replace("/", "-")}-${width}.png`);
    }
  });
}
