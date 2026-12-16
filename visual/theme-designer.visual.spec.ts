// The theme designer at the top of Settings › Appearance, on an engine whose Claude Code and Codex
// can be asked (`designer=on`): the card at rest, its agent and model picker, a question out with
// Stop, a theme applied with Undo, New and View in chat, and a refused answer's line. A scene
// without `designer=on` answers none of its commands, so its Appearance shows no card.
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
const SCENE = `scene=main&${OTTO_DISK}&panel=closed&engine=on&designer=on`;

const MIDNIGHT = {
  name: "Midnight Gold",
  light: {
    background: "#f7f3ea",
    sidebar: "#ece4d3",
    accent: "#9a6b12",
    messages: "#e8dcc0",
    text: "#1d2433",
    secondary: "#53689c",
  },
  dark: {
    background: "#101828",
    sidebar: "#0b1220",
    accent: "#d4a84b",
    messages: "#26334d",
    text: "#f2ede1",
    secondary: "#7d93c7",
  },
};

type Designer = { answer(value: unknown): void; refuse(line: string): void };

async function designer(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await expect(settings.locator("#b-section-title")).toHaveText("Appearance");
  const card = page.getByRole("region", { name: "Theme designer" });
  await expect(card).toBeVisible();
  return card;
}

const answer = (page: Page, value: unknown) =>
  page.evaluate(
    (given) =>
      (window as unknown as { clawtrateDesigner: Designer }).clawtrateDesigner.answer(given),
    value,
  );

for (const size of [WIDE, PHONE]) {
  for (const theme of ["dark", "light"] as const) {
    test.describe(`F-775: theme designer ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("the card at rest, and a theme applied", async ({ page }) => {
        await openFixture(page, SCENE, theme);
        const card = await designer(page);
        await expect(card.getByText("Uses your plan, like any message.")).toBeVisible({
          visible: !size.phone,
        });
        await picture(card, `theme-designer-rest-${theme}-${size.name}.png`);
        const box = card.getByRole("textbox", { name: "Describe a theme" });
        await box.fill("midnight blue with soft gold accents");
        await box.press("Enter");
        await expect(card.getByRole("button", { name: "Stop creating theme" })).toBeVisible();
        await answer(page, MIDNIGHT);
        await expect(card.getByText("Created and saved Midnight Gold.")).toBeVisible();
        await expect(card.getByRole("button", { name: "Undo" })).toBeVisible();
        await picture(card, `theme-designer-applied-${theme}-${size.name}.png`);
      });
    });
  }
}

test.describe("F-775: theme designer 1440 dark, its other states", () => {
  test.use(contextFor(WIDE, "dark"));

  test("the picker, a question out, and a refused answer", async ({ page }) => {
    await openFixture(page, SCENE, "dark");
    const card = await designer(page);
    await card.getByRole("button", { name: /^Choose theme model/ }).click();
    const menu = page.getByRole("menu", { name: "Choose theme model" });
    await expect(menu.getByRole("menuitemradio")).toHaveText(["Sonnet", "Luna"]);
    await picture(page, "theme-designer-picker-dark-1440.png");
    await page.keyboard.press("Escape");
    const box = card.getByRole("textbox", { name: "Describe a theme" });
    await box.fill("make it neon");
    await box.press("Enter");
    await expect(card.getByRole("button", { name: "Stop creating theme" })).toBeVisible();
    await picture(card, "theme-designer-asking-dark-1440.png");
    await answer(page, "Neon looks great with a dark ground.");
    await expect(card.getByRole("alert")).toHaveText("No theme came back. Try again.");
    await expect(box).toHaveValue("make it neon");
    await picture(card, "theme-designer-refused-dark-1440.png");
  });
});
