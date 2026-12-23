// Settings -> Advanced -> Credits and licenses: upstream credits and searchable
// third-party license notices on desktop and phone, in dark and light themes.
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  settle,
  SIZES,
  THEMES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;

async function openCredits(page: Page, theme: "light" | "dark") {
  await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed`, theme);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Advanced", exact: true }).click();
  await settings.getByTestId("credits-open").click();
  await expect(
    settings.getByRole("heading", { name: "Credits and licenses", level: 3 }),
  ).toBeVisible();
  await expect(settings.getByTestId("credits-notice-list")).toBeVisible();
  await settle(page);
  return settings;
}

test.describe("credits and licenses behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#3888: opens from Settings -> Advanced, filters shipped notices, and returns to Advanced", async ({
    page,
  }) => {
    const settings = await openCredits(page, "dark");
    await expect(settings.getByRole("link", { name: "OpenClaw" })).toBeVisible();
    await expect(settings.getByRole("link", { name: "T3 Code" })).toBeVisible();
    await expect(settings.getByRole("link", { name: "noVNC" })).toBeVisible();
    await expect(settings.getByRole("link", { name: "pdf.js" })).toBeVisible();

    const filter = settings.getByTestId("credits-filter");
    await filter.fill("Figtree");
    const figtreeSummary = settings
      .getByTestId("credits-notice-list")
      .locator("summary", { hasText: "Figtree" });
    await expect(figtreeSummary).toHaveCount(1);
    await figtreeSummary.click();
    await expect(settings.getByTestId("credits-notice-list")).toContainText(
      "SIL OPEN FONT LICENSE Version 1.1",
    );

    await filter.fill("noVNC");
    const noVncSummary = settings
      .getByTestId("credits-notice-list")
      .locator("summary", { hasText: "noVNC" });
    await expect(noVncSummary).toHaveCount(1);
    await noVncSummary.click();
    await expect(settings.getByTestId("credits-notice-list")).toContainText(
      "Mozilla Public License Version 2.0",
    );

    await filter.fill("zzzz-not-a-package");
    await expect(settings.getByTestId("credits-pane")).toContainText(
      'No notices match "zzzz-not-a-package".',
    );

    await settings.getByRole("button", { name: "Back to Advanced" }).click();
    await expect(settings.getByRole("heading", { name: "Advanced", level: 3 })).toBeVisible();
    await expect(settings.getByTestId("credits-open")).toBeFocused();
  });
});

for (const size of [WIDE, PHONE]) {
  for (const theme of THEMES) {
    test.describe(`credits and licenses ${theme} ${size.name}`, () => {
      test.use(contextFor(size, theme));

      test("matches its baseline", async ({ page }) => {
        await openCredits(page, theme);
        await picture(page, `credits-open-${theme}-${size.name}.png`);
      });
    });
  }
}
