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

// First-run setup's last step, once the first bot exists: where it works, this Mac preselected.
const FIRST_BOT =
  "scene=first-bot&access=admin&accounts=none&gatewayName=New%20gateway&signin=connected&thismac=off";
for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  test.describe(`first-run setup ${size.name} dark`, () => {
    test.use(contextFor(size, "dark"));
    test("after the first bot, offers this Mac with one press and a way to skip", async ({
      page,
    }) => {
      await openFixture(page, FIRST_BOT, "dark");
      // The first bot, as first-bot.visual.spec.ts makes it: a device-code sign-in, then Create.
      const made = page.getByTestId("new-bot");
      await made.getByRole("button", { name: /^OpenAI$/ }).click();
      await made.getByRole("button", { name: "Use a device code", exact: false }).click();
      await made.getByRole("button", { name: "Create bot" }).click();
      const step = page.getByTestId("bot-computer");
      await expect(step.getByRole("radio", { name: /This Mac/ })).toHaveAttribute(
        "aria-checked",
        "true",
      );
      // It opens on the chosen place: a key held from Create bot never lands on Set up.
      await expect(step.getByRole("radio", { name: /This Mac/ })).toBeFocused();
      await expect(step.getByRole("button", { name: "Set up" })).not.toBeFocused();
      await settle(page);
      await expect(page).toHaveScreenshot(`this-mac-setup-step-dark-${size.name}.png`);
      await step.getByRole("button", { name: "Skip" }).click();
      await expect(step).toHaveCount(0);
    });
  });
}
