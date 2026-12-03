// Get help on a bot's failure (#1649, docs/parity.md F-654), in the fixture mode: the panel the
// failed message's Get help opens, for a provider refusing the account's sign-in (the owner's
// case: the card says to choose another model) and for one refusing it for billing. Each check is
// one line with its reason behind its "i"; a repair opens the bot's own settings. Dark first, at
// 1440 and phone width. Every name here is made up.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES, THEMES } from "./fixture.ts";

const SHOWN = SIZES.filter((size) => size.name === "1440" || size.phone === true);

const STATES = [
  {
    name: "sign-in",
    scene: "not-run-sign-in",
    signIn: "This account needs you to sign in again.",
    attempt: "The provider refused the last attempt's sign-in.",
  },
  {
    name: "billing",
    scene: "not-run-billing",
    signIn: "The gateway confirmed the sign-in.",
    attempt: "The provider refused the last attempt for billing.",
  },
] as const;

/** The failed message's Get help, and its panel. */
async function openHelp(page: Page, scene: string, theme: (typeof THEMES)[number]) {
  await openFixture(page, `scene=${scene}&${OTTO_DISK}&panel=closed&access=admin`, theme);
  await page.getByTestId("turn-error").getByRole("button", { name: "Get help" }).click();
  const panel = page.getByTestId("get-help-panel");
  await expect(panel.getByRole("heading", { name: "Get help" })).toBeVisible();
  await expect(panel.getByTestId("help-attempt")).toBeVisible();
  return panel;
}

for (const theme of [...THEMES].reverse()) {
  for (const size of SHOWN) {
    test.describe(`${theme} ${size.name}`, () => {
      test.use(contextFor(size, theme));

      for (const state of STATES) {
        test(`F-654: Get help on a message refused for ${state.name}`, async ({ page }) => {
          const panel = await openHelp(page, state.scene, theme);
          await expect(panel.getByTestId("help-sign-in")).toContainText(state.signIn);
          await expect(panel.getByTestId("help-attempt")).toContainText(state.attempt);
          await settle(page);
          await expect(page).toHaveScreenshot(
            `get-help-bot-${state.name}-${theme}-${size.name}.png`,
          );
        });
      }
    });
  }
}

test.describe("behaviour", () => {
  test.use(contextFor(SIZES[0]!, "dark"));

  test("F-654: Sign in again closes Help and opens the bot's Connect page, and nothing else is sent", async ({
    page,
  }) => {
    const panel = await openHelp(page, "not-run-sign-in", "dark");
    await panel.getByTestId("help-sign-in-fix").click();
    await expect(page.getByTestId("get-help-panel")).toHaveCount(0);
    await expect(page.getByTestId("work-panel")).toBeVisible();
    const sent = await page.evaluate(() =>
      (
        window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
      ).clawtrateFixture.sent.map((command) => command.type),
    );
    expect(sent.filter((type) => type.startsWith("help"))).toEqual(["helpCheck", "helpClose"]);
  });
});
