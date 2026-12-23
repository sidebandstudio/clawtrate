// Settings › General on the engine: the Conversation group with the reply limit, at 1440 (dark and
// light) and at phone width.
import { test, type Locator, type Page } from "@playwright/test";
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

async function openGeneral(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "General", exact: true }).click();
  await expect(settings.locator("#b-section-title")).toHaveText("General");
  return settings;
}

for (const [size, theme] of [
  [WIDE, "dark"],
  [WIDE, "light"],
  [PHONE, "dark"],
] as const) {
  test.describe(`settings page general ${size.name} ${theme}`, () => {
    test.use(contextFor(size, theme));

    test("#4658: General shows the reply limit under Conversation, with its mark", async ({
      page,
    }) => {
      await openFixture(page, ENGINE, theme);
      const settings = await openGeneral(page);
      const body = settings.locator(".b-section-body");
      const conversation = body.getByRole("group", { name: "Conversation" });
      await expect(conversation).toBeVisible();
      const row = conversation.getByTestId("turn-limit-row");
      await expect(row.locator(".sp-icon svg")).toBeVisible();
      await expect(
        row.getByRole("spinbutton", { name: "Stop a reply that runs longer than minutes" }),
      ).toBeVisible();
      await expect(row.locator(".sp-line")).toHaveText(
        "For every bot, whichever device started the reply.",
      );
      await picture(page, `settings-page-general-${theme}-${size.name}.png`);
    });
  });
}

test.describe("settings page general, opened", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#4658: General's opened \"i\" and its field's error stand clear of the card's edges", async ({
    page,
  }) => {
    await openFixture(page, ENGINE, "dark");
    const settings = await openGeneral(page);
    const card = settings.locator(".sp-card").first();
    const clear = async (inside: Locator) => {
      await expect(inside).toBeVisible();
      await expect(inside).toHaveCSS("border-top-width", "0px");
      const [outer, inner] = [(await card.boundingBox())!, (await inside.boundingBox())!];
      expect(inner.x - outer.x).toBeGreaterThanOrEqual(16);
      expect(outer.x + outer.width - inner.x - inner.width).toBeGreaterThanOrEqual(16);
      expect(outer.y + outer.height - inner.y - inner.height).toBeGreaterThanOrEqual(12);
    };
    await card.getByRole("button", { name: "About stopping a long reply" }).click();
    await clear(settings.locator("#turn-limit-note"));
    await picture(page, "settings-page-general-info-dark-1440.png");
    await page.keyboard.press("Escape");
    const field = settings.getByTestId("turn-limit");
    await field.fill("0");
    await field.press("Enter");
    await clear(card.getByRole("alert"));
  });
});
