import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "@playwright/test";
import { expect } from "./fixture.ts";

const SITE = new URL("../site/", import.meta.url);
const TEMPLATE = new URL("download/linux/index.html", SITE);
/**
 * The page filled for a stand-in Linux beta, or for none. The screenshot tests load nothing from
 * apps/desktop/packaging, so this repeats in short what fillLinuxPage does on deploy;
 * test/site-linux-download.test.ts checks the page that function fills.
 */
const filled = (beta: boolean) => {
  const [keep, drop] = beta ? ["linux-package", "linux-none"] : ["linux-none", "linux-package"];
  let html = readFileSync(TEMPLATE, "utf8")
    .replace(new RegExp(`<!-- ${drop} -->[\\s\\S]*?<!-- /${drop} -->`, "g"), "")
    .replace(new RegExp(`<!-- /?${keep} -->`, "g"), "")
    .replaceAll("__CLAWTRATE_LINUX_VERSION__", "0.3.0")
    .replaceAll(
      "__CLAWTRATE_LINUX_RELEASE_PAGE__",
      "https://github.com/sidebandstudio/clawtrate/releases/tag/v0.3.0",
    );
  for (const [architecture, digit] of [
    ["AMD64", "A"],
    ["ARM64", "B"],
  ] as const) {
    const name = `Clawtrate-0.3.0-linux-${architecture.toLowerCase()}.deb`;
    html = html
      .replaceAll(
        `__CLAWTRATE_LINUX_${architecture}_DEB__`,
        `https://github.com/sidebandstudio/clawtrate/releases/download/v0.3.0/${name}`,
      )
      .replaceAll(`__CLAWTRATE_LINUX_${architecture}_FILE__`, name)
      .replaceAll(`__CLAWTRATE_LINUX_${architecture}_SHA256__`, digit.repeat(64))
      .replaceAll(`__CLAWTRATE_LINUX_${architecture}_SIZE__`, "104");
  }
  return html;
};

/** The stand-in beta's commands, in the page's order. */
const COMMANDS = [
  "gh attestation verify Clawtrate-0.3.0-linux-amd64.deb --repo sidebandstudio/clawtrate",
  "gh attestation verify Clawtrate-0.3.0-linux-arm64.deb --repo sidebandstudio/clawtrate",
  "sudo apt install ./Clawtrate-0.3.0-linux-amd64.deb",
  "sudo apt install ./Clawtrate-0.3.0-linux-arm64.deb",
];

for (const width of [390, 1440]) {
  for (const beta of [true, false]) {
    test(`#6985: the Linux download page ${beta ? "offers both packages, and the check before the apt line" : "with no build says so and how to keep bots on a Linux computer"} at ${width}`, async ({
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
      await expect(main.getByRole("heading", { name: "Clawtrate for Linux" })).toBeVisible();
      const download = main.getByRole("link", { name: "Download for Linux" });
      if (beta) {
        await expect(download).toHaveAttribute("href", /Clawtrate-0\.3\.0-linux-amd64\.deb$/);
        // Each command shows on one line, though the template breaks some over two lines.
        await expect
          .poll(() =>
            main
              .locator(".snippet code")
              .evaluateAll((all) => all.map((code) => (code as HTMLElement).innerText)),
          )
          .toEqual(COMMANDS);
      } else {
        await expect(download).toHaveCount(0);
        await expect(main).toContainText("There's no Linux app yet.");
        await expect(main.getByRole("heading", { name: "Bots on a Linux computer" })).toBeVisible();
      }
      // Nothing is wider than the window.
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await expect(main).toHaveScreenshot(`site-linux-${beta ? "package" : "none"}-${width}.png`);
      // Pressing Copy puts exactly that one line on the clipboard, after the picture so its
      // "Copied" stays out of it.
      if (beta) {
        await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
        const copies = main.locator(".snippet [data-copy]");
        await expect(copies).toHaveCount(COMMANDS.length);
        for (const [index, command] of COMMANDS.entries()) {
          await copies.nth(index).click();
          await expect(copies.nth(index)).toContainText("Copied");
          expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(command);
        }
      }
    });
  }
}

test("#6985: /download/ opens the Linux page in a browser on Linux, and the Mac or Windows page elsewhere", async ({
  browser,
}) => {
  for (const [userAgent, to, heading] of [
    [
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
      "linux",
      "Clawtrate for Linux",
    ],
    [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
      "mac",
      "Clawtrate for Mac",
    ],
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
      "windows",
      "Clawtrate for Windows",
    ],
  ] as const) {
    const context = await browser.newContext({ userAgent });
    // The site as GitHub Pages serves it, where a folder's address answers with its index.html.
    await context.route("https://**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.host !== "clawtrate.test") return route.abort();
      const file = fileURLToPath(new URL(`.${url.pathname.replace(/\/$/, "/index.html")}`, SITE));
      return existsSync(file) ? route.fulfill({ path: file }) : route.fulfill({ status: 404 });
    });
    const page = await context.newPage();
    await page.goto("https://clawtrate.test/download/");
    await expect(page).toHaveURL(`https://clawtrate.test/download/${to}/`);
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    await context.close();
  }
});
