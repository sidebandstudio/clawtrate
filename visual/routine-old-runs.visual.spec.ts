// "Settle runs older than 30 days" on a routine's page, in the fixture on the engine (#5365): under
// its runs, with how many that is; pressed, it is said in the view's notice with Undo. The
// fixture's routines are made up (apps/desktop/src/fixture/routines.ts).
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, settle, SIZES } from "./fixture.ts";
import { onEngine } from "./routines-helpers.ts";

/** The page of a routine with `old` chats left by its old runs. */
async function openRoutine(page: Page, theme: "dark" | "light", old: number) {
  await openFixture(page, `scene=main&routines=on&access=admin&old=${old}`, theme);
  await onEngine(page);
  const back = page.getByRole("button", { name: "Back to bots" });
  if (await back.isVisible().catch(() => false)) await back.click();
  await page.getByRole("button", { name: "Routines", exact: true }).click();
  const view = page.getByTestId("routines-view");
  await view
    .getByTestId("routine-row")
    .filter({ hasText: "Morning digest" })
    .locator(".r-row-main")
    .click();
  await page
    .getByTestId("routine-editor")
    .getByRole("button", { name: "Runs and details" })
    .click();
  const offer = view.getByRole("button", { name: "Settle runs older than 30 days" });
  return { view, offer, runs: view.getByRole("heading", { name: "Runs", exact: true }) };
}

for (const [size, theme] of [
  [SIZES.find(({ name }) => name === "1440")!, "dark"],
  [SIZES.find(({ name }) => name === "phone")!, "light"],
] as const)
  test.describe(`A routine's old runs at ${size.name} in ${theme}`, () => {
    test.use(contextFor(size, theme));

    test("#5365: the page says how many old runs it has, settles them at once with the keyboard, and Undo brings them back", async ({
      page,
    }: {
      page: Page;
    }) => {
      const { view, offer, runs } = await openRoutine(page, theme, 212);
      await expect(offer).toHaveAccessibleDescription("212 runs");
      await offer.scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`routine-old-runs-${theme}-${size.name}.png`);
      await offer.focus();
      await page.keyboard.press("Enter");
      const notice = view.getByTestId("rail-notice");
      await expect(notice).toContainText("Settled 212 runs");
      await expect(offer).toHaveCount(0);
      // Focus stays among the runs as the button leaves.
      await expect(runs).toBeFocused();
      await settle(page);
      await expect(page).toHaveScreenshot(`routine-old-runs-settled-${theme}-${size.name}.png`);
      await notice.getByRole("button", { name: "Undo" }).click();
      await expect(page.getByTestId("b-announcer")).toHaveText("Reopened 212 runs");
      await expect(offer).toHaveAccessibleDescription("212 runs");
    });

    test("#5365: a routine with no old runs offers nothing", async ({ page }) => {
      const { view, offer, runs } = await openRoutine(page, theme, 0);
      await expect(runs).toBeVisible();
      await expect(view.getByText("Loading runs…")).toHaveCount(0);
      await expect(offer).toHaveCount(0);
      await runs.scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`routine-old-runs-none-${theme}-${size.name}.png`);
    });
  });
