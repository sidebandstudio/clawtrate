// Settings' frame (bots.md section 7): six sections, Accounts first; a row that holds more opens a
// page one level down, which slides in and back, while a section change cross-fades; the list's
// foot shows the app's version. Where each way into Settings lands. Pictures: the list with
// Accounts open (dark and light), General, the Gateway, its Details, and a page once it is in.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;
const ADMIN = `scene=main&${OTTO_DISK}&access=admin&panel=closed`;

async function open(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings).toBeVisible();
  return settings;
}

const heading = (page: Page) =>
  page.getByRole("dialog", { name: "Settings" }).locator("#b-section-title");

for (const size of [WIDE, PHONE]) {
  for (const theme of ["dark", "light"] as const) {
    test.describe(`settings sections ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("the list, with Accounts open the first time", async ({ page }) => {
        await openFixture(page, ADMIN, theme);
        const settings = await open(page);
        if (size.phone) {
          // A phone shows the list first, with the version at its foot.
          await expect(settings.getByTestId("settings-version")).toHaveText("Clawtrate 0.1.0");
          await settle(page);
          await expect(page).toHaveScreenshot(`settings-sections-list-${theme}-${size.name}.png`);
          await settings.getByRole("button", { name: "Accounts", exact: true }).click();
        }
        await expect(heading(page)).toHaveText("Accounts");
        await settle(page);
        await expect(page).toHaveScreenshot(`settings-sections-accounts-${theme}-${size.name}.png`);
      });

      if (theme === "light") return;

      for (const [name, open_] of [
        ["general", ["General"]],
        ["gateway", ["Gateway"]],
        ["details", ["Gateway", "Details"]],
        ["page", ["Accounts", "Default model"]],
      ] as const) {
        test(`${open_.join(" › ")}`, async ({ page }) => {
          await openFixture(page, ADMIN, theme);
          const settings = await open(page);
          for (const each of open_)
            await settings.getByRole("button", { name: each, exact: true }).click();
          await expect(heading(page)).toHaveText(open_.at(-1)!);
          await settle(page);
          await expect(page).toHaveScreenshot(
            `settings-sections-${name}-${theme}-${size.name}.png`,
          );
        });
      }
    });
  }
}

test.describe("settings sections, how they move and where they open", () => {
  test.use(contextFor(WIDE, "dark"));

  test("a page slides in with focus on its heading, back returns focus to its row, and a section cross-fades", async ({
    page,
  }) => {
    await openFixture(page, ADMIN, "dark");
    const settings = await open(page);
    const view = settings.locator(".b-view");
    await settings.getByRole("button", { name: "Gateway", exact: true }).click();
    await expect(view).toHaveAttribute("data-move", "cross");
    const details = settings.getByRole("button", { name: "Details", exact: true });
    await details.click();
    await expect(view).toHaveAttribute("data-move", "in");
    await expect(heading(page)).toBeFocused();
    await expect(heading(page)).toHaveText("Details");
    await settings.getByRole("button", { name: "Back to Gateway" }).click();
    await expect(view).toHaveAttribute("data-move", "back");
    await expect(details).toBeFocused();
    // Only transform and opacity move, for a fifth of a second at most.
    const motion = await view.evaluate((each) => {
      const style = getComputedStyle(each);
      return { name: style.animationName, duration: parseFloat(style.animationDuration) };
    });
    expect(motion.name).toBe("b-view-back");
    expect(motion.duration).toBeLessThanOrEqual(0.2);
    const frames = await page.evaluate(() =>
      [...document.styleSheets]
        .flatMap((sheet) => [...sheet.cssRules])
        .filter((rule): rule is CSSKeyframesRule => rule instanceof CSSKeyframesRule)
        .filter((rule) => rule.name.startsWith("b-view-"))
        .flatMap((rule) => [...rule.cssRules].map((frame) => (frame as CSSKeyframeRule).style))
        .flatMap((style) => [...style]),
    );
    expect(new Set(frames)).toEqual(new Set(["opacity", "transform"]));
  });

  test("under reduced motion nothing moves", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openFixture(page, ADMIN, "dark");
    const settings = await open(page);
    await settings.getByRole("button", { name: "Gateway", exact: true }).click();
    await settings.getByRole("button", { name: "Details", exact: true }).click();
    await expect(
      settings.locator(".b-view").evaluate((each) => getComputedStyle(each).animationName),
    ).resolves.toBe("none");
  });

  test("Settings opens on Accounts the first time, then on the section shown last, at its first level", async ({
    page,
  }) => {
    await openFixture(page, ADMIN, "dark");
    const settings = await open(page);
    await expect(heading(page)).toHaveText("Accounts");
    await settings.getByRole("button", { name: "Gateway", exact: true }).click();
    await settings.getByRole("button", { name: "Details", exact: true }).click();
    await page.keyboard.press("Escape");
    await open(page);
    await expect(heading(page)).toHaveText("Gateway");
  });

  test("the search palette's rows open their sections", async ({ page }) => {
    await openFixture(page, ADMIN, "dark");
    for (const [query, section] of [
      ["machines", "Computer"],
      ["quiet hours", "General"],
      ["default model", "Accounts"],
    ] as const) {
      await page.keyboard.press("ControlOrMeta+K");
      await page.keyboard.type(query);
      await page.getByRole("option", { name: new RegExp(`^Setting ${section}`) }).click();
      await expect(heading(page)).toHaveText(section);
      await page.keyboard.press("Escape");
    }
  });

  test("a device asking opens the Gateway, where it is", async ({ page }) => {
    await openFixture(page, "scene=devices-asking", "dark");
    await page.getByTestId("devices-asking").getByRole("button", { name: "Review" }).click();
    await expect(heading(page)).toHaveText("Gateway");
    await expect(
      page
        .getByRole("dialog", { name: "Settings" })
        .getByRole("heading", { name: "Devices asking" }),
    ).toBeVisible();
  });
});
