import { readFileSync } from "node:fs";
import { test } from "@playwright/test";
import { expect } from "./fixture.ts";

const TEMPLATE = new URL("../site/download/windows/index.html", import.meta.url);
/**
 * The page filled for a stand-in Windows beta, or for none. The screenshot tests load nothing from
 * apps/desktop/packaging, so this repeats in short what fillWindowsPage does on deploy;
 * test/site-windows-download.test.ts checks the page that function fills.
 */
const filled = (beta: boolean) => {
  const [keep, drop] = beta
    ? ["windows-installer", "windows-none"]
    : ["windows-none", "windows-installer"];
  return readFileSync(TEMPLATE, "utf8")
    .replace(new RegExp(`<!-- ${drop} -->[\\s\\S]*?<!-- /${drop} -->`, "g"), "")
    .replace(new RegExp(`<!-- /?${keep} -->`, "g"), "")
    .replaceAll("__CLAWTRATE_WINDOWS_VERSION__", "0.3.0")
    .replaceAll(
      "__CLAWTRATE_WINDOWS_INSTALLER__",
      "https://github.com/sidebandstudio/clawtrate/releases/download/v0.3.0/Clawtrate-0.3.0-win-x64.exe",
    )
    .replaceAll(
      "__CLAWTRATE_WINDOWS_RELEASE_PAGE__",
      "https://github.com/sidebandstudio/clawtrate/releases/tag/v0.3.0",
    )
    .replaceAll("__CLAWTRATE_WINDOWS_SHA256__", "E".repeat(64))
    .replaceAll("__CLAWTRATE_WINDOWS_SIZE__", "113");
};

for (const width of [390, 1440]) {
  for (const beta of [true, false]) {
    test(`#4005: the Windows download page ${beta ? "offers the installer and" : "with no installer"} says it is an unsigned beta at ${width}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.route("https://**/*", (route) => route.abort());
      // Opened from its own folder, so its styles and pictures load, then filled as on deploy.
      await page.goto(TEMPLATE.href);
      await page.evaluate((html) => {
        document.open();
        document.write(html);
        document.close();
      }, filled(beta));
      await page.evaluate(() => document.fonts.ready);
      const main = page.getByRole("main");
      await expect(main.getByRole("heading", { name: "An unsigned beta" })).toBeVisible();
      await expect(main).toContainText('"Windows protected your PC"');
      const download = main.getByRole("link", { name: "Download for Windows" });
      if (beta) await expect(download).toHaveAttribute("href", /Clawtrate-0\.3\.0-win-x64\.exe$/);
      else await expect(download).toHaveCount(0);
      await expect(main).toHaveScreenshot(
        `site-windows-${beta ? "installer" : "none"}-${width}.png`,
      );
    });
  }
}
