// Settings › Appearance: light, dark or the system's beside the title, the gallery of themes, and
// your messages. A theme repaints the whole window at once, and its colours are drawn before the
// app's bundle runs the next time. Pictures: Appearance in dark and light at both widths, and a
// chat under a dark theme and a light one.
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;
const SCENE = `scene=main&${OTTO_DISK}&panel=closed`;

async function appearance(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await expect(settings.locator("#b-section-title")).toHaveText("Appearance");
  return settings;
}

const root = (page: Page) =>
  page.evaluate(() => ({
    palette: document.documentElement.dataset.palette,
    ground: getComputedStyle(document.documentElement).getPropertyValue("--bg").trim(),
  }));

for (const size of [WIDE, PHONE]) {
  for (const theme of ["dark", "light"] as const) {
    test.describe(`appearance ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("Appearance: the mode beside the title, the themes, your messages", async ({ page }) => {
        await openFixture(page, SCENE, theme);
        const settings = await appearance(page);
        const modes = settings.getByRole("radiogroup", { name: "Appearance" });
        await expect(modes.getByRole("radio", { checked: true })).toHaveAccessibleName(
          theme === "dark" ? "Dark" : "Light",
        );
        const cards = settings.getByRole("list", { name: "Themes" }).getByRole("listitem");
        await expect(cards).toHaveCount(12);
        await expect(
          settings.getByRole("button", { name: "Clawtrate", exact: true }),
        ).toHaveAttribute("aria-pressed", "true");
        await expect(
          settings
            .getByRole("radiogroup", { name: "Your messages" })
            .getByRole("radio", { checked: true }),
        ).toHaveAccessibleName("Accent");
        await picture(page, `appearance-${theme}-${size.name}.png`);
      });

      test("a theme repaints the chats at once", async ({ page }) => {
        await openFixture(page, SCENE, theme);
        const settings = await appearance(page);
        const name = theme === "dark" ? "Ocean" : "Solstice";
        const before = await root(page);
        await settings.getByRole("button", { name, exact: true }).click();
        await expect(settings.getByRole("button", { name, exact: true })).toHaveAttribute(
          "aria-pressed",
          "true",
        );
        const after = await root(page);
        expect(after.palette).toBe(name.toLowerCase());
        expect(after.ground).not.toBe(before.ground);
        // Escape goes back a level at a time: on a phone the section's list comes first.
        await page.keyboard.press("Escape");
        if (size.phone) await page.keyboard.press("Escape");
        await expect(settings).toHaveCount(0);
        await expect(page.getByTestId("transcript")).toBeVisible();
        await picture(page, `appearance-chat-${name.toLowerCase()}-${theme}-${size.name}.png`);
      });
    });
  }
}

test.describe("appearance before the app draws", () => {
  test.use(contextFor(WIDE, "dark"));

  test("draws a chosen theme's colours before the bundle runs, and a circle shows its appearance", async ({
    page,
  }) => {
    await openFixture(page, SCENE, "dark");
    const settings = await appearance(page);
    // Lagoon's light circle: the light appearance, in Lagoon.
    await settings.getByRole("button", { name: "Lagoon, light" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expect(settings.getByRole("button", { name: "Lagoon, light" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const chosen = await root(page);
    expect(chosen.palette).toBe("lagoon");

    // Hold the app's bundle: until it runs, only the page's head and stylesheet draw.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(/\/assets\/index-[^/]*\.js$/, async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(`/?${SCENE}`, { waitUntil: "commit" });
    const early = () =>
      page.evaluate(() => ({
        theme: document.documentElement.dataset.theme,
        ground: getComputedStyle(document.documentElement).getPropertyValue("--bg").trim(),
        rendered: (document.getElementById("root")?.childElementCount ?? 0) > 0,
      }));
    await expect.poll(async () => (await early()).ground, { timeout: 5_000 }).toBe(chosen.ground);
    expect(await early()).toEqual({ theme: "light", ground: chosen.ground, rendered: false });
    release();
    await page.locator(".app").waitFor();
    expect(await root(page)).toEqual(chosen);
  });
});
