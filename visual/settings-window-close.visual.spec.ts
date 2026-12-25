// Settings › General on Windows (#5498): whether closing the window keeps Clawtrate running in the
// notification area. The fixture's stand-in keeps the choice as the Windows app does; only a host
// that offers the choice shows the row. Under it, whether Clawtrate opens as the person signs in to
// Windows (#5665), in each of the states the app answers with.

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
async function chat(page: Page, theme: Theme, closing: Closing, refused = false, signIn = "") {
  const choice =
    (closing === null ? "" : `&window-close=${closing}`) +
    (refused ? "&window-close-save=fails" : "") +
    (signIn ? `&sign-in=${signIn}` : "");
  const windows = "&host=windows&platform=win32";
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&panel=closed&engine=on${windows}${choice}`,
    theme,
  );
}

/** Settings › General there. */
async function general(page: Page, theme: Theme, closing: Closing, refused = false, signIn = "") {
  await chat(page, theme, closing, refused, signIn);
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

const STAYS = "Clawtrate stays in the notification area, and its notifications still arrive.";
const SIGN_IN = {
  on: "Clawtrate also opens when you sign in, and bots on this PC stop when you sign out or shut it down.",
  "off-in-windows":
    "Windows has Clawtrate off in Settings › Apps › Startup, so bots on this PC stay stopped after a sign-out or shutdown until you open it.",
  removed:
    "Clawtrate isn't among Windows' startup apps, so bots on this PC stay stopped after a sign-out or shutdown until you open it.",
  everyone:
    "Clawtrate is installed for everyone on this PC and doesn't open when you sign in, so bots stay stopped after a sign-out or shutdown until you open it.",
};

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
  test.describe(`Opening at sign-in on Windows at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    for (const [state, words] of Object.entries(SIGN_IN))
      test(`#5665: under Keep running, General says how it is at sign-in, with no switch of its own: ${state}`, async ({
        page,
      }) => {
        const settings = await general(page, "dark", "keep", false, state);
        const group = settings.getByRole("group", { name: "Window" });
        await expect(group.getByText(words, { exact: true })).toBeVisible();
        await expect(keepRunning(page)).toHaveAccessibleDescription(`${STAYS} ${words}`);
        await expect(group.getByRole("switch")).toHaveCount(1);
        await picture(page, `settings-sign-in-${state}-dark-${size.name}.png`);
      });
  });

test.describe("Opening at sign-in on Windows, as it changes", () => {
  test.use(contextFor(SIZES[0]!, "dark"));

  test("#5665: the line goes with Keep running off and comes back with it on, and follows a change made in Windows", async ({
    page,
  }) => {
    const settings = await general(page, "dark", "keep", false, "on");
    await expect(settings.getByText(SIGN_IN.on)).toBeVisible();
    await keepRunning(page).click();
    await expect(settings.getByText(SIGN_IN.on)).toHaveCount(0);
    await expect(keepRunning(page)).toHaveAccessibleDescription(STAYS);
    await keepRunning(page).click();
    await expect(settings.getByText(SIGN_IN.on)).toBeVisible();
    // The person turns it off in Windows, and comes back to the window.
    await page.evaluate(() => {
      const url = new URL(location.href);
      url.searchParams.set("sign-in", "off-in-windows");
      history.replaceState(history.state, "", url);
      window.dispatchEvent(new Event("focus"));
    });
    await expect(settings.getByText(SIGN_IN["off-in-windows"])).toBeVisible();
    await expect(settings.getByText(SIGN_IN.on)).toHaveCount(0);
  });

  test("#5665: search finds the line by startup and by sign in, only where the app has it", async ({
    page,
  }) => {
    const search = async (closing: Closing, words: string) => {
      await chat(page, "dark", closing, false, "on");
      await page.keyboard.press("ControlOrMeta+k");
      await page.getByRole("combobox").fill(words);
      return page.getByRole("option", { name: "Setting General", exact: true });
    };
    for (const words of ["startup", "sign in"]) {
      await expect(await search(null, words)).toHaveCount(0);
      await expect(page.getByTestId("search-status")).toBeVisible();
      await (await search("keep", words)).click();
      await expect(settingsPage(page).getByText(SIGN_IN.on)).toBeVisible();
    }
  });

  test("#5665: with nothing known of it, General says nothing of it", async ({ page }) => {
    const settings = await general(page, "dark", "keep");
    await expect(keepRunning(page)).toHaveAccessibleDescription(STAYS);
    await expect(settings.getByText("sign in")).toHaveCount(0);
  });
});
