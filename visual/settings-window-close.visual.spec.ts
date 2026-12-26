// Settings › General on Windows (#5498): whether closing the window keeps Clawtrate running in the
// notification area. The fixture's stand-in keeps the choice as the Windows app does; only a host
// that offers the choice shows the row.

import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
  type Theme,
  THEMES,
} from "./fixture.ts";

// In the Windows app's frame, on this PC's engine. Keyboard shortcuts read the browser's platform.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { value: "Win32" });
  });
});

type Closing = "keep" | "quit" | null;

/**
 * The chat on the engine, with Windows' choice as `closing` gives it, or none, and with `refused` a
 * host that can't save a change.
 */
async function chat(page: Page, theme: Theme, closing: Closing, refused = false) {
  const choice =
    (closing === null ? "" : `&window-close=${closing}`) +
    (refused ? "&window-close-save=fails" : "");
  const windows = "&host=windows&platform=win32";
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&panel=closed&engine=on${windows}${choice}`,
    theme,
  );
}

/** Settings › General there. */
async function general(page: Page, theme: Theme, closing: Closing, refused = false) {
  await chat(page, theme, closing, refused);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings
    .getByRole("button", { name: /^General/ })
    .first()
    .click();
  await expect(settings.locator("#b-section-title")).toHaveText("General");
  return settings;
}

const keepRunning = (page: Page) =>
  settingsPage(page).getByRole("switch", { name: "Keep running when the window closes" });

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  for (const theme of THEMES) {
    test.describe(`Keep running on Windows at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#5498: General has the switch that keeps Clawtrate running when the window closes, on until it is turned off", async ({
        page,
      }) => {
        const settings = await general(page, theme, "keep");
        await expect(settings.getByRole("heading", { name: "Window" })).toBeVisible();
        await expect(keepRunning(page)).toHaveAttribute("aria-checked", "true");
        await expect(keepRunning(page)).toHaveAccessibleDescription(
          "Clawtrate stays in the notification area, and its notifications still arrive.",
        );
        await picture(page, `settings-window-close-${theme}-${size.name}.png`);
      });
    });
  }
}

test.describe("Keep running on Windows, pressed", () => {
  test.use(contextFor(SIZES[0]!, "dark"));

  test("#5498: the switch turns it off and on, says so, and keeps the keyboard", async ({
    page,
  }) => {
    await general(page, "dark", "keep");
    const toggle = keepRunning(page);
    await toggle.focus();
    await page.keyboard.press("Space");
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await expect(page.getByText("Closing the window quits Clawtrate")).toBeAttached();
    await expect(toggle).toBeFocused();
    await page.keyboard.press("Space");
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await expect(page.getByText("Closing the window keeps Clawtrate running")).toBeAttached();
  });

  test("#5498: a change that couldn't be saved leaves the switch as it was and says so", async ({
    page,
  }) => {
    const settings = await general(page, "dark", "keep", true);
    const toggle = keepRunning(page);
    await toggle.click();
    const said = settings.getByRole("alert");
    await expect(said).toHaveText(
      "Couldn't save this. Closing the window still keeps Clawtrate running.",
    );
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await expect(page.getByText("Closing the window quits Clawtrate")).toHaveCount(0);
    await picture(page, "settings-window-close-not-saved-dark-1440.png");
  });

  test("#5498: a choice to quit shows the switch off", async ({ page }) => {
    await general(page, "dark", "quit");
    await expect(keepRunning(page)).toHaveAttribute("aria-checked", "false");
  });

  test("#5498: only a host with the choice has the Window group in General", async ({ page }) => {
    await general(page, "dark", "keep");
    await expect(keepRunning(page)).toBeVisible();
    const settings = await general(page, "dark", null);
    await expect(settings.getByTestId("turn-limit")).toBeVisible();
    await expect(settings.getByRole("heading", { name: "Window" })).toHaveCount(0);
    await expect(keepRunning(page)).toHaveCount(0);
  });

  test("#5498: search finds General by the switch's name, only where the app has it", async ({
    page,
  }) => {
    // From the chat, so the switch shows only once the result is pressed.
    const search = async (closing: Closing) => {
      await chat(page, "dark", closing);
      await expect(settingsPage(page)).toHaveCount(0);
      await page.keyboard.press("ControlOrMeta+k");
      await page.getByRole("combobox").fill("window closes");
      return page.getByRole("option", { name: "Setting General", exact: true });
    };
    await expect(await search(null)).toHaveCount(0);
    await expect(page.getByTestId("search-status")).toBeVisible();
    await (await search("keep")).click();
    await expect(keepRunning(page)).toBeVisible();
  });
});
