import { test } from "@playwright/test";
import { contextFor, expect, openFixture, pictureOnly, showList, SIZES } from "./fixture.ts";

// The inspection record describes the app that was checked. Copy uses the local keyboard.
for (const size of SIZES.filter((s) => s.name === "1440" || s.phone)) {
  test.describe(size.name, () => {
    test.use(contextFor(size));

    for (const [platform, shortcut] of [
      ["Win32", "Ctrl+C"],
      ["MacIntel", "Command-C"],
    ] as const) {
      test(`#312: when Copy details fails on ${platform}, Updates selects the record and suggests ${shortcut}`, async ({
        page,
      }) => {
        await page.addInitScript((value) => {
          Object.defineProperty(navigator, "platform", { value });
          Object.defineProperty(navigator, "clipboard", {
            value: { writeText: () => Promise.reject(new Error("denied")) },
          });
          document.execCommand = () => false;
        }, platform);
        await openFixture(page, "scene=main&updates=inspection-failed");
        await showList(page);
        await page.getByRole("button", { name: "Open Updates" }).click();
        const settings = page.getByTestId("settings");
        await settings.getByRole("button", { name: "Copy details" }).click();
        const failure = settings.locator(".update-failure");
        await expect(failure.getByRole("status")).toHaveText(
          `Couldn't copy. The details are selected: press ${shortcut} to copy them.`,
        );
        const record = failure.locator("pre");
        await expect(record).toContainText("Clawtrate update inspection failed");
        await expect
          .poll(() => page.evaluate(() => window.getSelection()?.toString()))
          .toBe(await record.textContent());
        await pictureOnly(settings).toHaveScreenshot(
          `update-copy-${platform}-dark-${size.name}.png`,
        );
      });
    }
  });
}
