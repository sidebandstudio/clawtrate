// A copy saved for one appearance (#6615): the other one keeps the theme chosen for it, also after
// the app is opened again. Pictures: Appearance opened again in the other appearance, both ways
// round, at 1440 and phone width.
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  pictureOnly,
  settingsPage,
  SIZES,
} from "./fixture.ts";

const SCENE = `scene=main&${OTTO_DISK}&panel=closed`;

async function appearance(page: Page, mode: "light" | "dark") {
  await openFixture(page, SCENE, mode);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await expect(settings.getByRole("button", { name: "Attach image" })).toBeVisible();
  return settings;
}

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  for (const side of ["dark", "light"] as const) {
    const other = side === "dark" ? "light" : "dark";
    test.describe(`${size.name} ${side}`, () => {
      test.use(contextFor(size, side));
      test(`#6615: a copy of Sundown saved in ${side} leaves Ocean in use in ${other}`, async ({
        page,
      }) => {
        await page.addInitScript(
          (chosen) => {
            if (localStorage.getItem("clawtrate.themes") === null)
              localStorage.setItem("clawtrate.themes", JSON.stringify(chosen));
          },
          { [side]: "sundown", [other]: "ocean" },
        );
        const settings = await appearance(page, side);
        await settings.getByRole("button", { name: "Options for Sundown", exact: true }).click();
        await page.getByRole("menuitem", { name: "Customize a copy" }).click();
        const panel = page.getByTestId("theme-panel");
        await panel.getByRole("button", { name: "Save theme", exact: true }).click();
        await expect(panel).toHaveCount(0);
        const inUse = (name: string) =>
          settings.getByRole("button", { name: `Use ${name}`, exact: true });
        await expect(inUse("Sundown copy")).toHaveAttribute("aria-pressed", "true");

        await appearance(page, other);
        await expect(inUse("Ocean")).toHaveAttribute("aria-pressed", "true");
        await expect(inUse("Sundown copy")).toHaveAttribute("aria-pressed", "false");
        await page.mouse.move(0, 0);
        await pictureOnly(page).toHaveScreenshot(
          `copy-keeps-other-theme-${other}-${size.name}.png`,
        );

        await appearance(page, side);
        await expect(inUse("Sundown copy")).toHaveAttribute("aria-pressed", "true");
      });
    });
  }
}
