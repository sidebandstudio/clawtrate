import { test } from "@playwright/test";
import { expect } from "./fixture.ts";

const home = new URL("../site/index.html", import.meta.url);

for (const width of [390, 1440]) {
  test(
    "#3724: follow a bakery order across devices and open the three work samples at " + width,
    async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.route("https://**/*", (route) => route.abort());
      await page.goto(home.href + "?held=18#demo");
      const demo = page.locator("#demo");
      await expect(demo.locator('[data-count="18"]')).toHaveAttribute("aria-pressed", "true");
      await demo.getByRole("button", { name: "6 prepaid rolls", exact: true }).click();
      await page.locator('[data-see="otto"]').click();
      await page.getByRole("link", { name: "What if they all sell?" }).click();
      await expect(demo).toBeInViewport();
      await expect(demo.locator('[data-count="18"]')).toHaveAttribute("aria-pressed", "true");
      for (const channel of ["mac", "slack", "discord", "iphone"]) {
        await demo.locator("#task-" + channel + "-tab").click();
        const panel = demo.getByRole("tabpanel");
        await expect(panel).toHaveId("task-" + channel);
        await expect(panel.locator('[data-field="answer"]')).toHaveText(
          "All 18 rolls are spoken for.",
        );
        if (channel === "slack" || channel === "discord") {
          await panel.locator("[data-open-mac]").click();
          await expect(demo.getByRole("tabpanel")).toHaveId("task-mac");
        }
      }
      for (const [held, boxes] of [
        [0, "nine"],
        [6, "six"],
        [12, "three"],
      ] as const) {
        await demo.getByRole("button", { name: held + " prepaid rolls", exact: true }).click();
        await expect(demo.getByRole("tabpanel").locator('[data-field="answer"]')).toContainText(
          boxes + " boxes",
        );
      }
      const work = page.locator("#claws");
      await expect(work).toHaveScreenshot("home-stories-" + width + ".png");
      for (const [bot, slug, example] of [
        ["pip", "leasing", "Unit 4B"],
        ["otto", "bakery", "Swing by the bakery"],
        ["kit", "outreach", "dishes between 3 and 5"],
      ] as const) {
        const open = work.locator('[data-see="' + bot + '"]');
        await open.click();
        const result = page.getByRole("dialog");
        await expect(result).toHaveAttribute("data-owner", slug);
        await expect(result).toContainText(example);
        await expect(result.getByRole("textbox").first()).toBeEditable();
        await expect(result.locator("a[download]")).toHaveAttribute(
          "href",
          "bots/" + slug + ".clawtrate-bot.json",
        );
        await page.keyboard.press("Escape");
        await expect(open).toBeFocused();
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    },
  );
}

test("#3724: the employer logos pause on hover and remain readable with reduced motion", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(home.href + "#team");
  const team = page.locator("#team");
  const strip = team.locator(".employer-track");
  await page.mouse.move(20, 800);
  await expect(strip).toHaveCSS("animation-play-state", "running");
  await expect(team.getByRole("img")).toHaveCount(9);
  await expect(team.getByRole("button")).toHaveCount(0);
  await team.hover();
  await expect(strip).toHaveCSS("animation-play-state", "paused");
  await page.mouse.move(20, 800);
  await expect(strip).toHaveCSS("animation-play-state", "running");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(strip.locator("ul")).toHaveCount(1);
  await expect(strip).toHaveCSS("animation-name", "none");
  await expect(team.getByRole("img")).toHaveCount(9);
});
