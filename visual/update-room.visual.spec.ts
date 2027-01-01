// An update that waits for room on a nearly full Mac (#8386): the title bar's button and its panel,
// and the row in Settings › Updates, at 1440 and at phone width in both themes. The figures are the
// fixture's (`room=short`, apps/desktop/src/fixture/updates.ts).
import { test } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  picture,
  settle,
  showList,
  SIZES,
  THEMES,
} from "./fixture.ts";

const HELD = "scene=main&updates=ready&room=short";
const LINE = "This update needs 3 GB free. You have 1.8 GB. Clawtrate stays on 0.1.0 until then.";

for (const size of SIZES.filter((s) => s.name === "1440" || s.phone))
  for (const theme of THEMES)
    test.describe(`${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#8386: the title bar says the update needs space, and its panel stays up while Try again looks", async ({
        page,
      }) => {
        await openFixture(page, HELD, theme);
        await showList(page);
        const button = page.locator(".update-button:visible");
        await expect(button).toHaveAccessibleName(/^Update needs space/);
        await button.click();
        const panel = page.locator('[data-testid="update-panel"]:popover-open');
        await expect(panel.getByRole("status")).toHaveText(LINE);
        await settle(page);
        await expect(panel).toHaveScreenshot(`update-room-panel-${size.name}-${theme}.png`);
        await panel.getByRole("button", { name: "Try again", exact: true }).click();
        await settle(page);
        await expect(panel.getByRole("status")).toHaveText(LINE);
        await expect(page.getByTestId("restarting")).toHaveCount(0);
      });

      test("#8386: Settings says what the update needs and what is free, with Try again alone", async ({
        page,
      }) => {
        await openFixture(page, HELD, theme);
        await showList(page);
        await page.keyboard.press("ControlOrMeta+,");
        await page.getByRole("button", { name: "Updates", exact: true }).click();
        const settings = page.getByTestId("settings");
        await expect(settings.getByTestId("update-line")).toHaveText(LINE);
        await expect(
          settings.getByRole("group", { name: "Update status" }).getByRole("button"),
        ).toHaveText(["Try again"]);
        await picture(settings, `update-room-settings-${size.name}-${theme}.png`);
      });
    });
