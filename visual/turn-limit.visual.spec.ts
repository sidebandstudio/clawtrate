// The "Turn time limit" setting in the fixture mode (parity F-100): where it is,
// its default, and that a change reaches the host. The engine's half is
// packages/core/test/turn-limit.test.ts; the card it leads to is checked in
// live.behaviour.visual.spec.ts.
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
  THEMES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;

async function openPane(
  page: Page,
  theme: "light" | "dark" = "light",
  section: "General" = "General",
) {
  await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`, theme);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: section, exact: true }).click();
  await expect(settings.getByRole("heading", { name: section, level: 3 })).toBeVisible();
  return settings;
}

test.describe("the turn time limit", () => {
  test.use(contextFor(WIDE, "light"));

  test("F-100: Settings has a Turn time limit, 50 minutes by default, and a change reaches the host", async ({
    page,
  }) => {
    const settings = await openPane(page);
    const limit = settings.getByRole("spinbutton", { name: "Stop a reply that runs longer than" });
    // 50 by default: the field shows it, and its explanation (behind its "i", #798) doesn't repeat it.
    await expect(limit).toHaveValue("50");
    // A stop at the limit is asked of the gateway, and the turn ends with a note naming the limit.
    await expect(limit).toHaveAccessibleDescription(
      "At the limit Clawtrate asks the gateway to stop the turn, so it doesn't hang. Once the gateway confirms, the turn ends with a note naming the limit. Send a message to pick up where it left off. It applies to turns this device starts.",
    );
    await expect(limit).not.toHaveAccessibleDescription(/is stopped so it does not hang/);
    await limit.fill("0");
    await page.keyboard.press("Enter");
    await expect(settings.getByRole("alert")).toHaveText(
      "A turn time limit is a whole number of minutes from 1 to 1440.",
    );
    await limit.fill("20");
    await page.keyboard.press("Enter");
    await expect(settings.getByRole("alert")).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (
              window as unknown as {
                clawtrateFixture: { getState(): { turnLimitMinutes?: number } };
              }
            ).clawtrateFixture.getState().turnLimitMinutes,
        ),
      )
      .toBe(20);
    await expect(limit).toHaveValue("20");
    // Kept on reopening (Settings opens on Providers: General is chosen again).
    await page.keyboard.press("Escape");
    await page.keyboard.press("ControlOrMeta+,");
    await settingsPage(page).getByRole("button", { name: "General", exact: true }).click();
    await expect(
      settingsPage(page).getByRole("spinbutton", { name: "Stop a reply that runs longer than" }),
    ).toHaveValue("20");
  });
});

test.describe("the turn time limit, edited and let go", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-100: Escape in an edited Turn time limit puts the saved value back, Settings stays, and leaving the field keeps nothing (#2921)", async ({
    page,
  }) => {
    const settings = await openPane(page, "dark");
    const limit = settings.getByRole("spinbutton", { name: "Stop a reply that runs longer than" });
    const kept = () =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              clawtrateFixture: { getState(): { turnLimitMinutes?: number } };
            }
          ).clawtrateFixture.getState().turnLimitMinutes ?? 50,
      );
    // An error showing too: Escape takes it away with the draft.
    await limit.fill("0");
    await page.keyboard.press("Enter");
    await expect(settings.getByRole("alert")).toBeVisible();
    await limit.fill("20");
    await page.keyboard.press("Escape");
    await expect(limit).toHaveValue("50");
    await expect(settings.getByRole("alert")).toHaveCount(0);
    await expect(settings.getByRole("heading", { name: "General", level: 3 })).toBeVisible();
    await expect(limit).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(limit).not.toBeFocused();
    expect(await kept()).toBe(50);
    await expect(limit).toHaveValue("50");
    // Not edited, Escape is Settings' own again.
    await limit.focus();
    await page.keyboard.press("Escape");
    await expect(settingsPage(page)).toHaveCount(0);
  });
});

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
  test.describe(`turn limit error ${size.name} dark`, () => {
    test.use(contextFor(size, "dark"));
    test("F-100: a turn time limit out of range says so inside its card, inset as a note is (#2921)", async ({
      page,
    }) => {
      const settings = await openPane(page, "dark");
      await settings
        .getByRole("spinbutton", { name: "Stop a reply that runs longer than" })
        .fill("0");
      await page.keyboard.press("Enter");
      const error = settings.getByRole("alert");
      await expect(error).toHaveText(
        "A turn time limit is a whole number of minutes from 1 to 1440.",
      );
      expect(
        await error.evaluate((node) => {
          const style = getComputedStyle(node);
          return [style.paddingTop, style.paddingLeft];
        }),
      ).toEqual(["10px", "12px"]);
      await picture(page, `settings-turn-limit-error-dark-${size.name}.png`);
    });
  });

for (const size of SIZES) {
  for (const theme of THEMES) {
    test.describe(`turn limit ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));
      test("F-100: the General settings", async ({ page }) => {
        await openPane(page, theme);
        await picture(page, `settings-turn-limit-${theme}-${size.name}.png`);
      });
    });
  }
}
