// The theme designer at the top of Settings › Appearance, on an engine whose Claude Code and Codex
// can be asked (`designer=on`): the card at rest, its agent and model picker, a question out with
// Stop, a theme applied with Undo, New and View in chat, New and Refine each keeping their own
// words, a refused answer's line, and the Quality scale of a model that lists levels, by pointer
// and by keyboard, gone for a model that lists none. A scene without `designer=on` answers none of its commands,
// so its Appearance shows no card.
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
import { endThemeQuestion, THEME_ENDINGS, themeInUse } from "./theme-helpers.ts";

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

type Designer = {
  answer(value: unknown): void;
  refuse(line: string): void;
  effort(): string | undefined;
};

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
        await expect(card.getByText(COSTS, { exact: true })).toBeVisible();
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

/** Under the box while a scale shows: the plan line and what a higher level costs. */
const COSTS = "Uses your plan, like any message. Higher effort can take longer and cost more.";

const sentLevel = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { clawtrateDesigner: Designer }).clawtrateDesigner.effort(),
  );

for (const size of [WIDE, PHONE]) {
  for (const theme of ["dark", "light"] as const) {
    test.describe(`theme designer ${size.name} ${theme}, the Quality scale`, () => {
      test.use(contextFor(size, theme));

      test("the scale by pointer and by keyboard, the level sent, and none for a model without levels", async ({
        page,
      }) => {
        await openFixture(page, SCENE, theme);
        const card = await designer(page);
        const scale = card.getByRole("slider", { name: "Quality", exact: true });
        const tip = card.getByRole("tooltip");
        // Sonnet lists five levels and starts at its own default. What the level does is a tip,
        // shut at rest; what more costs is said under the box.
        await expect(scale).toHaveAttribute("aria-valuetext", "High");
        await expect(card.getByText(COSTS, { exact: true })).toBeVisible();
        await expect(tip).toBeHidden();

        await card.getByRole("button", { name: "More detail", includeHidden: true }).click();
        await expect(scale).toHaveAttribute("aria-valuetext", "Max");
        await expect(card.getByText("Max", { exact: true })).toBeVisible();
        // A pointer resting on the scale opens the tip after a moment.
        await scale.hover();
        await expect(tip).toBeVisible();
        await expect(tip).toHaveText("Take extra time to review the whole design.");
        // The pointer leaves and the tip shuts; the picture waits for that, never catching it
        // on the way.
        await page.mouse.move(0, 0);
        await expect(tip).toBeHidden();
        await picture(card, `theme-designer-quality-max-${theme}-${size.name}.png`);

        // From the box, Tab reaches the scale, which opens the tip; each arrow moves one stop.
        const box = card.getByRole("textbox", { name: "Describe a theme" });
        await box.focus();
        for (let presses = 0; presses < 4; presses += 1) {
          await page.keyboard.press("Tab");
          if (await scale.evaluate((slider) => slider === document.activeElement)) break;
        }
        await expect(scale).toBeFocused();
        await expect(tip).toBeVisible();
        for (const name of ["Extra high", "High", "Medium", "Low"]) {
          await page.keyboard.press("ArrowLeft");
          await expect(scale).toHaveAttribute("aria-valuetext", name);
        }
        await page.keyboard.press("ArrowLeft");
        await expect(scale).toHaveAttribute("aria-valuetext", "Low");
        await expect(tip).toHaveText("Make a quick first pass.");
        // The tip hugs its line: its box is its words and its padding and border, no wider.
        const slack = await tip.evaluate((element) => {
          const words = document.createRange();
          words.selectNodeContents(element);
          const style = getComputedStyle(element);
          const around = ["paddingLeft", "paddingRight", "borderLeftWidth", "borderRightWidth"]
            .map((side) => parseFloat(style[side as keyof CSSStyleDeclaration] as string))
            .reduce((sum, each) => sum + each, 0);
          return (
            element.getBoundingClientRect().width - words.getBoundingClientRect().width - around
          );
        });
        expect(Math.abs(slack)).toBeLessThan(2);
        // Open by keyboard focus, which the picture's own move of the pointer leaves alone.
        await picture(card, `theme-designer-quality-low-${theme}-${size.name}.png`);

        // A question carries the level on the scale as it is sent.
        await box.fill("midnight blue with soft gold accents");
        await box.press("Enter");
        await expect(scale).toBeDisabled();
        expect(await sentLevel(page)).toBe("low");
        await answer(page, MIDNIGHT);
        await expect(card.getByText("Created and saved Midnight Gold.")).toBeVisible();

        // Luna lists no levels: no scale, the plan line alone under the box, and nothing sent.
        await card.getByRole("button", { name: /^Choose theme model/ }).click();
        await page.getByRole("menuitemradio", { name: "Luna" }).click();
        await page.keyboard.press("Escape");
        await expect(page.getByRole("menu", { name: "Choose theme model" })).toHaveCount(0);
        await expect(scale).toHaveCount(0);
        await expect(
          card.getByText("Uses your plan, like any message.", { exact: true }),
        ).toBeVisible();
        await expect(card.getByText("Higher effort can take longer and cost more.")).toHaveCount(0);
        await picture(card, `theme-designer-quality-none-${theme}-${size.name}.png`);
        await box.fill("a warmer sidebar");
        await box.press("Enter");
        await expect.poll(() => sentLevel(page)).toBeUndefined();
      });
    });
  }
}

for (const size of [WIDE, PHONE]) {
  for (const theme of ["dark", "light"] as const) {
    test.describe(`F-775: theme designer ${size.name} ${theme}, New and Refine drafts`, () => {
      test.use(contextFor(size, theme));

      test("New and Refine each keep their own words, by keyboard, until the theme in use changes", async ({
        page,
      }) => {
        await openFixture(page, SCENE, theme);
        const card = await designer(page);
        const box = card.getByRole("textbox", { name: "Describe a theme" });
        const link = (name: string) => card.getByRole("button", { name, exact: true });
        /** From the box, Shift+Tab reaches New or Refine (past View in chat), and Enter goes there. */
        const go = async (name: string) => {
          for (let presses = 0; presses < 3; presses += 1) {
            await page.keyboard.press("Shift+Tab");
            if (await link(name).evaluate((button) => button === document.activeElement)) break;
          }
          await expect(link(name)).toBeFocused();
          await page.keyboard.press("Enter");
          await expect(box).toBeFocused();
        };
        await box.fill("midnight blue with soft gold accents");
        await box.press("Enter");
        await answer(page, MIDNIGHT);
        await expect(card.getByText("Created and saved Midnight Gold.")).toBeVisible();
        await box.focus();
        await page.keyboard.type("a warmer sidebar");
        const background = await page.evaluate(() => getComputedStyle(document.body).background);

        await go("New");
        await expect(box).toHaveValue("");
        await expect(box).toHaveAttribute("placeholder", "Describe a new theme…");
        await expect(card.getByText("Created and saved Midnight Gold.")).toHaveCount(0);
        expect(await page.evaluate(() => getComputedStyle(document.body).background)).toBe(
          background,
        );
        await page.keyboard.type("a foggy morning");

        await go("Refine");
        await expect(box).toHaveValue("a warmer sidebar");
        await expect(box).toHaveAttribute("placeholder", "Refine Midnight Gold…");
        await go("New");
        await expect(box).toHaveValue("a foggy morning");
        await go("Refine");
        await expect(box).toHaveValue("a warmer sidebar");

        // Another theme picked while on New: Refine opens empty, for the theme now in use.
        await go("New");
        await page.getByRole("button", { name: "Ocean", exact: true }).click();
        await link("Refine").click();
        await expect(box).toHaveValue("");
        await expect(box).toHaveAttribute("placeholder", "Refine Ocean…");
        await expect(card.getByRole("alert")).toHaveCount(0);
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

for (const [size, theme] of [
  [WIDE, "dark"],
  [PHONE, "dark"],
  [WIDE, "light"],
] as const) {
  test.describe(`theme designer endings ${size.name} ${theme}`, () => {
    test.use(contextFor(size, theme));

    for (const [kind, line] of Object.entries(THEME_ENDINGS)) {
      test(`${kind} keeps the prompt and theme`, async ({ page }) => {
        await openFixture(page, SCENE, theme);
        await endThemeQuestion(page, kind);
        const card = await designer(page);
        const box = card.getByRole("textbox", { name: "Describe a theme" });
        const before = await themeInUse(page);
        const words = "midnight blue with soft gold accents";
        await box.fill(words);
        await box.press("Enter");
        await expect(card.getByRole("alert")).toHaveText(line);
        await expect(box).toHaveValue(words);
        expect(await themeInUse(page)).toEqual(before);
        await picture(card, `theme-designer-${kind}-${theme}-${size.name}.png`);
      });
    }
  });
}
