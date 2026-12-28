import { test } from "@playwright/test";
import { expect } from "./fixture.ts";

// The Mac download page as its file is, with the names the deploy fills still in its links.
const PAGE = new URL("../site/download/mac/index.html", import.meta.url).href;

for (const width of [390, 1440]) {
  test(`#5714: the Mac download page says which plan a bot needs and offers one download, with the Intel version as a link, at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.route("https://**/*", (route) => route.abort());
    await page.goto(PAGE);
    await page.evaluate(() => document.fonts.ready);
    const top = page.locator(".get-mac");
    await expect(top).toContainText(
      "Your bots run on your own plan: a paid Claude plan, or any ChatGPT plan. OpenCode also has free models that don't need a plan.",
    );
    await expect(top).toContainText(
      "Open the zip, then drag Clawtrate to Applications before you open it. From Downloads it can't update itself.",
    );
    const main = top.getByRole("link", { name: "Download for Mac" });
    await expect(main).toHaveAttribute("href", "__CLAWTRATE_ARM64_ZIP__");
    await expect(top).toContainText("For Macs with an M-series chip, most since late 2020.");
    const intel = top.getByRole("link", { name: "Have an Intel Mac? Download this version." });
    await expect(intel).toHaveAttribute("href", "__CLAWTRATE_X64_ZIP__");
    await expect(top.locator(".build")).toHaveCount(1);
    // Nothing is wider than the window.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await expect(top).toHaveScreenshot(`site-mac-download-${width}.png`);
  });
}

for (const [architecture, main, chip, other, link] of [
  [
    "x86",
    "X64",
    "For Macs with an Intel chip.",
    "ARM64",
    "Have an M-series Mac? Download this version.",
  ],
  [
    "arm",
    "ARM64",
    "For Macs with an M-series chip, most since late 2020.",
    "X64",
    "Have an Intel Mac? Download this version.",
  ],
] as const) {
  test(`#5714: where the browser is sure of the chip, ${architecture}, the big button is the version for it`, async ({
    page,
  }) => {
    await page.route("https://**/*", (route) => route.abort());
    await page.addInitScript((architecture) => {
      const getHighEntropyValues = async () => ({ architecture });
      Object.defineProperty(navigator, "userAgentData", {
        value: { platform: "macOS", getHighEntropyValues },
      });
    }, architecture);
    await page.goto(PAGE);
    const top = page.locator(".get-mac");
    await expect(top.locator(".build-for")).toHaveText(chip);
    await expect(top.getByRole("link", { name: "Download for Mac" })).toHaveAttribute(
      "href",
      new RegExp(`__CLAWTRATE_${main}_ZIP__$`),
    );
    await expect(top.getByRole("link", { name: link })).toHaveAttribute(
      "href",
      new RegExp(`__CLAWTRATE_${other}_ZIP__$`),
    );
  });
}
