// This Mac for the bot (packages/core/src/this-mac.ts) against approved baselines, dark, at
// desktop and phone width: the Computer row on the gateway's own computer in each of its states,
// the few words its press shows before set-up, and the pill that says a bot is using this computer.
import { test, type Page } from "@playwright/test";
import { pillHtml } from "../apps/desktop/src/main/computer.ts";
import { COMPUTER, computerPanel } from "./computer-helpers.ts";
import { contextFor, expect, openFixture, settle, SIZES } from "./fixture.ts";

const ROW = `${COMPUTER}&computer=nopluginempty`;
const WORDS = [
  ["off", "Not set up"],
  ["settingup", "Setting up"],
  ["needsscreen", "Needs Screen Recording"],
  ["needsaccessibility", "Needs Accessibility"],
  ["failed", "Couldn't set up"],
  ["needsadmin", "Needs full control"],
  ["awake", "Awake"],
  ["working", "Working"],
] as const;
const row = (page: Page) => computerPanel(page).getByTestId("desktop-row");

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  test.describe(`this Mac ${size.name} dark`, () => {
    test.use(contextFor(size, "dark"));
    for (const [state, word] of WORDS)
      test(`the row on the gateway's own computer, ${state}`, async ({ page }) => {
        await openFixture(page, `${ROW}&thismac=${state}`, "dark");
        await expect(row(page).getByTestId("desktop-word")).toHaveText(word);
        // Every state that needs the person has its one action.
        if (state === "needsadmin")
          await expect(
            row(page).getByRole("button", { name: "Give this device full control" }),
          ).toBeVisible();
        await settle(page);
        await expect(page).toHaveScreenshot(`this-mac-${state}-dark-${size.name}.png`);
      });

    test("its press shows a few words before macOS's prompts", async ({ page }) => {
      await openFixture(page, `${ROW}&thismac=off`, "dark");
      await row(page)
        .getByRole("button", { name: /not set up/ })
        .click();
      await expect(row(page).getByRole("button", { name: "Continue" })).toBeFocused();
      await settle(page);
      await expect(page).toHaveScreenshot(`this-mac-ask-dark-${size.name}.png`);
    });
  });
}

test.describe("the pill", () => {
  test.use({ viewport: { width: 320, height: 60 }, deviceScaleFactor: 1, colorScheme: "dark" });
  test("says which bot is using this computer, with Stop", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setContent(pillHtml("Juniper"));
    await expect(page.getByRole("link", { name: "Stop" })).toBeVisible();
    await expect(page).toHaveScreenshot("this-mac-pill-dark.png");
  });
});
