import { readFileSync } from "node:fs";
import { test } from "@playwright/test";
import { expect } from "./fixture.ts";

for (const width of [390, 1440]) {
  test(`#3632: choose a job, copy a prompt and find the matching bot download at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.route("https://**/*", (route) => route.abort());
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: async (text: string) => {
            document.body.dataset.copied = text;
          },
        },
      });
    });
    await page.goto(new URL("../site/index.html", import.meta.url).href);
    await page.evaluate(() => document.fonts.ready);
    await expect(page.locator(".cover")).toHaveScreenshot(`home-intro-${width}.png`);
    await page.getByRole("link", { name: "Starter bots" }).click();
    const section = page.locator("#jobs");
    await expect(section).toBeInViewport();
    const tabs = section.getByRole("tab");
    await expect(tabs).toHaveCount(4);
    await tabs.first().focus();
    await expect(section).toHaveScreenshot(`home-jobs-${width}.png`);
    for (const [index, slug] of [
      "inbox-triage",
      "meeting-prep",
      "research",
      "daily-brief",
    ].entries()) {
      if (index) await page.keyboard.press("ArrowRight");
      await expect(tabs.nth(index)).toBeFocused();
      const panel = section.getByRole("tabpanel");
      await expect(panel).toHaveId(`job-${slug}`);
      const prompt = await panel.locator("code").innerText();
      const copy = panel.getByRole("button", { name: "Copy prompt" });
      await copy.click();
      await expect(page.locator("body")).toHaveAttribute("data-copied", prompt);
      const download = panel.getByRole("link", { name: /^Download/ });
      const path = `bots/${slug}.clawtrate-bot.json`;
      await expect(download).toHaveAttribute("href", path);
      await expect(download).toHaveAttribute("download", "");
      const file = JSON.parse(readFileSync(new URL(`../site/${path}`, import.meta.url), "utf8"));
      await expect(tabs.nth(index)).toHaveAccessibleName(file.bot.name);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await tabs.nth(index).focus();
    }
    await page.keyboard.press("Home");
    await expect(tabs.first()).toBeFocused();
    await expect(page.locator("#tour").getByRole("tab", { name: "Monday" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    const help = section.getByRole("link", { name: "How to import a bot" });
    await expect(help).toHaveAttribute("href", "docs/#import-bot-file");
    // file: URLs need the directory's index file spelled out.
    await page.goto(new URL("../site/docs/index.html#import-bot-file", import.meta.url).href);
    const guide = page.locator("#local-engine #import-bot-file");
    await expect(guide.getByRole("heading")).toBeInViewport();
    await expect(guide).toContainText("Import a bot file…");
    await expect(guide).toContainText("Add Bot");
    await expect(guide.getByRole("link", { name: "download a starter bot" })).toHaveAttribute(
      "href",
      "../#jobs",
    );
  });
}

for (const width of [390, 1440]) {
  test(`#3664: the Mac setup guide leads from the job menu to sample prompts at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.route("https://**/*", (route) => route.abort());
    await page.goto(new URL("../site/docs/index.html#make-a-bot", import.meta.url).href);
    await page.evaluate(() => document.fonts.ready);
    const guide = page.locator("#local-engine #make-a-bot");
    await expect(guide.getByRole("heading")).toBeInViewport();
    await expect(guide.getByRole("link", { name: "sample prompt" })).toHaveAttribute(
      "href",
      "../#jobs",
    );
    await expect(guide).toHaveScreenshot(`site-guide-jobs-${width}.png`);
  });
}
