// Settings › Advanced on the engine: Inside a run with Show thinking and Show commands, then About
// Clawtrate with help and credits, at 1440 (dark and light) and at phone width.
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

const WIDE = { ...SIZES.find((size) => size.name === "1440")!, height: 1300 };
const PHONE = SIZES.find((size) => size.name === "phone")!;
const ENGINE = `scene=main&${OTTO_DISK}&access=admin&panel=closed&engine=on`;

async function openAdvanced(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Advanced", exact: true }).click();
  await expect(settings.locator("#b-section-title")).toHaveText("Advanced");
  return settings;
}

for (const [size, theme] of [
  [WIDE, "dark"],
  [WIDE, "light"],
  [PHONE, "dark"],
] as const) {
  test.describe(`settings page advanced ${size.name} ${theme}`, () => {
    test.use(contextFor(size, theme));

    test("#4658: Advanced shows its switches under Inside a run and the credits under About Clawtrate", async ({
      page,
    }) => {
      await openFixture(page, ENGINE, theme);
      const settings = await openAdvanced(page);
      const body = settings.locator(".b-section-body");
      await expect(body.locator("h4")).toHaveText(["Inside a run", "About Clawtrate"]);
      const [run, about] = [body.locator(".sp-card").nth(0), body.locator(".sp-card").nth(1)];
      await expect(run.getByRole("switch")).toHaveCount(2);
      await expect(run.locator(".sp-icon svg")).toHaveCount(2);
      await expect(about.getByTestId("credits-open")).toHaveText("Credits and licenses");
      await expect(about.locator(".sp-icon svg")).toHaveCount(2);
      await picture(page, `settings-page-advanced-${theme}-${size.name}.png`);
      // A press still turns a switch, and only that one.
      const thinking = run.getByRole("switch", { name: "Show thinking" });
      await thinking.click();
      await expect(thinking).toHaveAttribute("aria-checked", "true");
      await expect(run.getByRole("switch", { name: "Show commands" })).toHaveAttribute(
        "aria-checked",
        "false",
      );
    });
  });
}

test.describe("settings page advanced, opened", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#6651: Search and Search settings focus the guide without leaving Clawtrate", async ({
    page,
  }) => {
    await openFixture(page, ENGINE, "dark");
    const here = page.url();
    const settings = settingsPage(page);
    await page.keyboard.press("ControlOrMeta+K");
    for (const term of ["docs", "help"]) {
      if (term === "help") await settings.getByRole("button", { name: "Search settings" }).click();
      await page.getByRole("combobox", { name: "Search", exact: true }).fill(term);
      await page.getByRole("option", { name: "Setting Clawtrate Help", exact: true }).click();
      const guide = settings.getByRole("link", { name: "Read the guide" });
      await expect(guide).toBeFocused();
      await expect(guide).toHaveAttribute("href", "https://clawtrate.dev/docs/");
      expect(page.url()).toBe(here);
      expect(page.context().pages()).toEqual([page]);
    }
  });

  test("#4658: Advanced's opened \"i\" stands clear of its card's edges, with no line above it", async ({
    page,
  }) => {
    await openFixture(page, ENGINE, "dark");
    const settings = await openAdvanced(page);
    const card = settings.locator(".sp-card").first();
    await card.getByRole("button", { name: "About Show commands" }).click();
    const note = settings.locator("#show-commands-note");
    await expect(note).toBeVisible();
    await expect(note).toHaveCSS("border-top-width", "0px");
    const [outer, inner] = [(await card.boundingBox())!, (await note.boundingBox())!];
    expect(inner.x - outer.x).toBeGreaterThanOrEqual(16);
    expect(outer.x + outer.width - inner.x - inner.width).toBeGreaterThanOrEqual(16);
    expect(outer.y + outer.height - inner.y - inner.height).toBeGreaterThanOrEqual(12);
    await picture(page, "settings-page-advanced-info-dark-1440.png");
  });
});
