// A copy (#6615) or an edit (#6920) saved for one appearance: the other one keeps the theme chosen for
// it, also after the app is opened again. Pictures: Appearance opened again in the other appearance, both ways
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

      test(`#6920: a saved theme edited in ${side} leaves Ocean in use in ${other}`, async ({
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
        const panel = page.getByTestId("theme-panel");
        const save = async (options: string, action: string, name: string) => {
          await settings
            .getByRole("button", { name: `Options for ${options}`, exact: true })
            .click();
          await page.getByRole("menuitem", { name: action }).click();
          await panel.getByLabel("Theme name").fill(name);
          await panel.getByRole("button", { name: "Save theme", exact: true }).click();
          await expect(panel).toHaveCount(0);
        };
        await save("Sundown", "Customize a copy", "Coast");
        await save("Coast", "Edit theme", "Shore");
        const inUse = (name: string) =>
          settings.getByRole("button", { name: `Use ${name}`, exact: true });
        await expect(inUse("Shore")).toHaveAttribute("aria-pressed", "true");

        await appearance(page, other);
        await expect(inUse("Ocean")).toHaveAttribute("aria-pressed", "true");
        await expect(inUse("Shore")).toHaveAttribute("aria-pressed", "false");
      });
    });
  }
}
