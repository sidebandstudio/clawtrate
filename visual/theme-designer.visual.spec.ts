// The theme designer at the top of Settings › Appearance, on an engine whose Claude Code and Codex
// can be asked (`designer=on`): the card at rest, its agent and model picker, a question out with
// Stop, a theme applied with Undo, New and View in chat, New and Refine each keeping their own
// words, a refused answer's line, and the Quality scale of a model that lists levels, by pointer
// and by keyboard, gone for a model that lists none. Its header: the wait for a new theme and for
// a refinement, the answer's name and swatches, a stop, reduced motion, the timer across leaving
// Appearance, and the moving light's frame loop, which runs only while it is seen and never after
// the answer. A scene without `designer=on` answers none of its commands,
// so its Appearance offers only the local wallpaper picker.
import { interfaceDesign } from "../packages/ui/test/studio-design.ts";
import { test, type Locator, type Page } from "@playwright/test";
import {
  contextFor,
  escapeSettings,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  picture,
  repeatsAlone,
  settingsPage,
  settle,
  SIZES,
} from "./fixture.ts";
import { endThemeQuestion, MIDNIGHT, THEME_ENDINGS, themeInUse } from "./theme-helpers.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;
const SCENE = `scene=main&${OTTO_DISK}&panel=closed&engine=on&designer=on`;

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
  const card = page.getByRole("region", { name: "Studio", exact: true });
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
        // The header's reveal is over: it rests on the theme's name.
        await expect(card.locator(".td-header")).toHaveAttribute("data-phase", "rest");
        await picture(card, `theme-designer-applied-${theme}-${size.name}.png`);
      });
    });
  }
}

test.describe("theme designer, with a key held", () => {
  test.use(contextFor(WIDE));

  test("#5578: a held Enter asks Studio for no theme, and a new one does", async ({ page }) => {
    await openFixture(page, SCENE);
    const card = await designer(page);
    const box = card.getByRole("textbox", { name: "Describe a theme" });
    const asking = card.getByRole("button", { name: "Stop creating theme" });
    await box.fill("midnight blue with soft gold accents");
    await repeatsAlone(page, "Enter");
    await settle(page);
    await expect(asking).toHaveCount(0);
    await expect(box).toHaveValue("midnight blue with soft gold accents");
    await box.press("Enter");
    await expect(asking).toBeVisible();
  });
});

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
        await expect(scale).toHaveAttribute("aria-valuetext", "High effort");
        await expect(card.getByText(COSTS, { exact: true })).toBeVisible();
        await expect(tip).toBeHidden();

        await card.getByRole("button", { name: "More detail", includeHidden: true }).click();
        await expect(scale).toHaveAttribute("aria-valuetext", "Max effort");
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
          await expect(scale).toHaveAttribute("aria-valuetext", name + " effort");
        }
        await page.keyboard.press("ArrowLeft");
        await expect(scale).toHaveAttribute("aria-valuetext", "Low effort");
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
        // The header's reveal is over before anything else is pictured: it rests on the name.
        await expect(card.locator(".td-header")).toHaveAttribute("data-phase", "rest");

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
        await expect(box).toHaveAttribute("placeholder", "Describe a theme…");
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
        await page.getByRole("button", { name: "Use Ocean", exact: true }).click();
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

  test("a late refinement is saved separately and leaves the newly selected theme in use", async ({
    page,
  }) => {
    await openFixture(page, SCENE);
    const card = await designer(page);
    await ask(card, "midnight blue");
    await answer(page, MIDNIGHT);
    await expect(card.getByText("Created and saved Midnight Gold.")).toBeVisible();

    const box = await ask(card, "a darker sidebar");
    const ocean = page.getByRole("button", { name: "Use Ocean", exact: true });
    await ocean.click();
    await expect(ocean).toHaveAttribute("aria-pressed", "true");
    const chosen = await themeInUse(page);
    await answer(page, {
      ...MIDNIGHT,
      ...interfaceDesign,
      art: undefined,
      dark: { ...MIDNIGHT.dark, sidebar: "#05080f" },
    });
    await expect(card.getByText("The selection changed. I kept your latest theme.")).toBeVisible();
    await expect(box).toHaveValue("");
    await expect(box).toBeEditable();
    expect(await themeInUse(page)).toEqual(chosen);
    await expect(page.getByRole("button", { name: "Saved themes" })).toHaveText("2 saved");
  });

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
        await expect(card.getByRole("button", { name: "Attach image" })).toBeVisible();
        await picture(card, `theme-designer-${kind}-${theme}-${size.name}.png`);
      });
    }
  });
}

/** The six swatches the header shows for Midnight Gold, in its order, on each appearance. */
const SWATCHES = {
  dark: "Studio palette #101828, #0b1220, #7d93c7, #d4a84b, #26334d, #f2ede1",
  light: "Studio palette #f7f3ea, #ece4d3, #53689c, #9a6b12, #e8dcc0, #1d2433",
};

const headerOf = (card: Locator) => card.locator(".td-header");

/**
 * Counts the animation frames the page has asked for and not yet had: from now on, every
 * `requestAnimationFrame` (the page clock's, where it has one) is noted until it runs or is
 * cancelled. Nothing else on Settings › Appearance asks for frames.
 */
const trackFrames = (page: Page) =>
  page.evaluate(() => {
    const pending = new Set<number>();
    const ask = window.requestAnimationFrame.bind(window);
    const cancel = window.cancelAnimationFrame.bind(window);
    window.requestAnimationFrame = (run) => {
      const id = ask((at) => {
        pending.delete(id);
        run(at);
      });
      pending.add(id);
      return id;
    };
    window.cancelAnimationFrame = (id) => {
      pending.delete(id);
      cancel(id);
    };
    (window as unknown as { framesPending(): number }).framesPending = () => pending.size;
  });
const framesPending = (page: Page) =>
  page.evaluate(() => (window as unknown as { framesPending(): number }).framesPending());

/** The CPU six times slower, so nothing here holds only on a fast machine. */
async function throttle(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
}

/** The page as the system shows it when its window is hidden (`true`) or shown again. */
const setHidden = (page: Page, hidden: boolean) =>
  page.evaluate((hidden) => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => (hidden ? "hidden" : "visible"),
    });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);

async function ask(card: Locator, words: string) {
  const box = card.getByRole("textbox", { name: "Describe a theme" });
  await box.fill(words);
  await box.press("Enter");
  await expect(card.getByRole("button", { name: "Stop creating theme" })).toBeVisible();
  return box;
}

for (const [size, theme] of [
  [WIDE, "dark"],
  [WIDE, "light"],
  [PHONE, "dark"],
] as const) {
  test.describe(`theme designer header ${size.name} ${theme}`, () => {
    test.use(contextFor(size, theme));

    test("waits for a new theme and a refinement, shows the answer's name and swatches, and stops", async ({
      page,
    }) => {
      await openFixture(page, SCENE, theme);
      const card = await designer(page);
      const top = headerOf(card);
      await expect(top.getByRole("status")).toHaveText("Current theme");
      await expect(top.locator("strong")).toHaveText("Clawtrate");
      await picture(card, `theme-designer-header-rest-${theme}-${size.name}.png`);

      // The page clock stands still from here, so the reveal waits for the check.
      await page.clock.pauseAt(new Date(NOW.getTime() + 60_000));
      await ask(card, "midnight blue with soft gold accents");
      await expect(top.getByRole("status")).toHaveText("Designing colors");
      await expect(top.getByRole("timer")).toHaveText("0:00");
      await expect(top.locator("strong")).toHaveText("New theme");
      await expect(card.getByText("Designing…")).toHaveCount(0);
      await expect(top).toHaveAttribute("data-motion", "moving");
      // A second of the light, frame by frame, so it is drawn the same way every run.
      await page.clock.runFor(1_000);
      // The page's date stays where the fixture fixed it: the count reads the same in every run.
      await expect(top.getByRole("timer")).toHaveText("0:00");
      await picture(card, `theme-designer-header-new-${theme}-${size.name}.png`);

      await answer(page, MIDNIGHT);
      await expect(top).toHaveAttribute("data-phase", "arrived");
      await expect(top.getByRole("status")).toHaveText("Current theme");
      await expect(top.locator("strong")).toHaveText("Midnight Gold");
      await expect(top.getByRole("img")).toHaveAccessibleName(SWATCHES[theme]);
      await page.clock.runFor(500);
      // The clock holds the reveal; the swatches' rise, which the clock doesn't hold, has ended.
      await expect
        .poll(() =>
          top
            .locator(".td-swatches")
            .evaluate((strip) =>
              strip.getAnimations({ subtree: true }).every((each) => each.playState === "finished"),
            ),
        )
        .toBe(true);
      await expect(top).toHaveAttribute("data-phase", "arrived");
      await picture(card, `theme-designer-header-arrived-${theme}-${size.name}.png`);

      // Once the reveal has run, the header rests on the name with no swatches.
      await page.clock.resume();
      await expect(top).toHaveAttribute("data-phase", "rest");
      await expect(top.getByRole("img")).toHaveCount(0);
      await expect(top.locator("strong")).toHaveText("Midnight Gold");
      await expect(top.locator("canvas.td-moving")).toHaveCount(0);

      // The page's date stands still again, so the timer reads the same in every run.
      await page.clock.setFixedTime(new Date(NOW.getTime() + 120_000));
      const box = await ask(card, "a warmer sidebar");
      await expect(top.getByRole("status")).toHaveText("Refining theme");
      await expect(top.locator("strong")).toHaveText("Midnight Gold");
      await expect(top.getByRole("timer")).toHaveText("0:00");
      await expect(top.locator("canvas.td-moving")).toHaveAttribute("data-frames", "running");
      // New is off while the question is out: only Stop ends it.
      await expect(card.getByRole("button", { name: "New", exact: true })).toBeDisabled();
      await picture(card, `theme-designer-header-refine-${theme}-${size.name}.png`);

      await card.getByRole("button", { name: "Stop creating theme" }).click();
      await expect(card.getByText("Stopped designing the theme")).toBeVisible();
      await expect(
        card.getByRole("status").filter({ hasText: "Stopped designing the theme" }),
      ).toHaveCount(1);
      await expect(card.getByRole("alert")).toHaveCount(0);
      await expect(box).toHaveValue("a warmer sidebar");
      await expect(card.getByRole("button", { name: "Stop creating theme" })).toHaveCount(0);
      await expect(top.getByRole("status")).toHaveText("Current theme");
      await expect(top.locator("canvas.td-moving")).toHaveCount(0);
      await picture(card, `theme-designer-header-stopped-${theme}-${size.name}.png`);
    });
  });
}

test.describe("theme designer header 1440 dark, during the reveal", () => {
  test.use(contextFor(WIDE, "dark"));

  for (const action of ["Undo", "New"] as const) {
    test(`${action} ends the reveal without another frame`, async ({ page }) => {
      await throttle(page);
      await openFixture(page, SCENE, "dark");
      const card = await designer(page);
      const top = headerOf(card);
      await ask(card, "midnight blue with soft gold accents");
      // Hold the answer on screen until the button ends its reveal.
      await page.clock.pauseAt(new Date(NOW.getTime() + 60_000));
      await answer(page, MIDNIGHT);
      await expect(top).toHaveAttribute("data-phase", "arrived");
      await expect(top.getByRole("img")).toHaveAccessibleName(SWATCHES.dark);

      // Undo names the change it takes back, here the new theme.
      await card
        .getByRole("button", { name: action === "Undo" ? "Undo new theme" : action, exact: true })
        .click();
      await expect(top).toHaveAttribute("data-phase", "rest");
      await expect(top.getByRole("img")).toHaveCount(0);
      await expect(top.locator("canvas.td-moving")).toHaveCount(0);
      if (action === "Undo") {
        await expect(top.getByRole("status")).toHaveText("Current theme");
        await expect(top.locator("strong")).toHaveText("Clawtrate");
      } else {
        await expect(top.getByRole("status")).toHaveCount(0);
        await expect(top.locator("strong")).toHaveText("New theme");
        await expect(top.getByText("Start with a prompt or an image.")).toBeVisible();
      }
    });
  }
});

test.describe("theme designer header 1440 dark, under reduced motion at 6x CPU throttle", () => {
  test.use(contextFor(WIDE, "dark"));

  test("says everything with nothing moving, and takes a change of the setting at once", async ({
    page,
  }) => {
    await throttle(page);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openFixture(page, SCENE, "dark");
    const card = await designer(page);
    const top = headerOf(card);
    await trackFrames(page);
    await ask(card, "midnight blue with soft gold accents");
    await expect(top.getByRole("status")).toHaveText("Designing colors");
    await expect(top.getByRole("timer")).toHaveText("0:00");
    await expect(top).toHaveAttribute("data-motion", "still");
    await expect(top.locator("canvas.td-moving")).toHaveCount(0);
    await expect(top.locator("canvas.td-still")).toHaveCount(1);
    expect(await framesPending(page)).toBe(0);
    await picture(card, "theme-designer-header-reduced-motion-dark-1440.png");

    await answer(page, MIDNIGHT);
    await expect(top).toHaveAttribute("data-phase", "arrived");
    await expect(top.getByRole("img")).toHaveAccessibleName(SWATCHES.dark);
    await expect(top.locator("canvas.td-moving")).toHaveCount(0);
    expect(await framesPending(page)).toBe(0);
    // The same stretch as the moving reveal, then the name alone.
    await expect(top).toHaveAttribute("data-phase", "rest");
    await expect(top.getByRole("img")).toHaveCount(0);

    // Motion allowed while a question is out, then reduced again: the light stops at once.
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await ask(card, "a warmer sidebar");
    await expect(top.locator("canvas.td-moving")).toHaveAttribute("data-frames", "running");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(top.locator("canvas.td-moving")).toHaveCount(0);
    await expect(top).toHaveAttribute("data-motion", "still");
    expect(await framesPending(page)).toBe(0);
    await expect(top.getByRole("status")).toHaveText("Refining theme");
    await card.getByRole("button", { name: "Stop creating theme" }).click();
    await expect(card.getByText("Stopped designing the theme")).toBeVisible();
  });
});

test.describe("theme designer header 1440 dark, leaving Appearance", () => {
  test.use(contextFor(WIDE, "dark"));

  test("keeps counting from the send when the person leaves and comes back", async ({ page }) => {
    await openFixture(page, SCENE, "dark");
    let card = await designer(page);
    await ask(card, "midnight blue with soft gold accents");
    await expect(headerOf(card).getByRole("timer")).toHaveText("0:00");
    await page.clock.setFixedTime(new Date(NOW.getTime() + 75_000));
    await expect(headerOf(card).getByRole("timer")).toHaveText("1:15");

    // Another section, then back.
    const settings = settingsPage(page);
    await settings.getByRole("button", { name: "General", exact: true }).click();
    await expect(settings.locator("#b-section-title")).toHaveText("General");
    await page.clock.setFixedTime(new Date(NOW.getTime() + 80_000));
    await settings.getByRole("button", { name: "Appearance", exact: true }).click();
    card = page.getByRole("region", { name: "Studio", exact: true });
    await expect(headerOf(card).getByRole("status")).toHaveText("Designing colors");
    await expect(headerOf(card).getByRole("timer")).toHaveText("1:20");

    // Settings closed and opened again.
    await escapeSettings(page);
    await page.clock.setFixedTime(new Date(NOW.getTime() + 95_000));
    card = await designer(page);
    await expect(headerOf(card).getByRole("timer")).toHaveText("1:35");
    await answer(page, MIDNIGHT);
    await expect(headerOf(card).locator("strong")).toHaveText("Midnight Gold");
    await expect(headerOf(card).getByRole("timer")).toHaveCount(0);
  });
});

test.describe("theme designer header 1440 dark, its light at 6x CPU throttle", () => {
  test.use(contextFor(WIDE, "dark"));

  test("draws only while seen, and asks for no frame once the answer's reveal is over", async ({
    page,
  }) => {
    await throttle(page);
    await openFixture(page, SCENE, "dark");
    const card = await designer(page);
    const top = headerOf(card);
    const light = top.locator("canvas.td-moving");
    await trackFrames(page);
    expect(await framesPending(page)).toBe(0);
    await ask(card, "midnight blue with soft gold accents");
    await expect(light).toHaveAttribute("data-frames", "running");

    // Hidden: the loop's frame is cancelled; shown again, it goes on.
    await setHidden(page, true);
    await expect(light).toHaveAttribute("data-frames", "paused");
    expect(await framesPending(page)).toBe(0);
    await setHidden(page, false);
    await expect(light).toHaveAttribute("data-frames", "running");

    // Off screen: scrolled out of view, the same.
    await page.setViewportSize({ width: WIDE.width, height: 560 });
    await top.evaluate((header) => {
      for (let box = header.parentElement; box; box = box.parentElement)
        if (
          box.scrollHeight > box.clientHeight + 400 &&
          getComputedStyle(box).overflowY !== "visible"
        ) {
          box.scrollTop = box.scrollHeight;
          return;
        }
    });
    await expect(light).toHaveAttribute("data-frames", "paused");
    expect(await framesPending(page)).toBe(0);
    await top.scrollIntoViewIfNeeded();
    await expect(light).toHaveAttribute("data-frames", "running");

    // The answer: the light turns to its colours, then ends, and asks for nothing more.
    await answer(page, MIDNIGHT);
    await expect(top.getByRole("img")).toHaveAccessibleName(SWATCHES.dark);
    // The reveal runs on the page's frames, and a frame moves it on by 80 ms at most, so on a slow
    // machine it outlasts any wait by the wall clock. The page clock carries it through instead,
    // frame after frame, however long each one takes to draw.
    for (let steps = 0; steps < 60 && (await top.getAttribute("data-phase")) !== "rest"; steps += 1)
      await page.clock.runFor(250);
    await expect(top).toHaveAttribute("data-phase", "rest");
    await expect(light).toHaveCount(0);
    expect(await framesPending(page)).toBe(0);
  });
});

test("Studio accepts a picked, pasted or dropped reference and names the recipient before sharing", async ({
  page,
}) => {
  await openFixture(page, SCENE, "dark");
  const card = await designer(page);
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  const pick = async (buffer: Buffer) => {
    const chooser = page.waitForEvent("filechooser");
    await card.getByRole("button", { name: /Attach image|Add another image/ }).click();
    await (await chooser).setFiles({ name: "sky.png", mimeType: "image/png", buffer });
  };
  await pick(Buffer.from("not a picture"));
  await expect(card.getByRole("alert")).toHaveText("Choose a readable PNG or JPEG image.");
  await pick(png);
  await expect(
    card.getByText("Sending shares a preview with the model Claude Code uses."),
  ).toBeVisible();
  await card.getByRole("textbox").press("Enter");
  await expect(card.getByText("Sharing a preview with the model Claude Code uses.")).toBeVisible();
  await card.getByRole("button", { name: "Stop creating theme" }).click();
  await expect(
    card.getByText("Sending shares a preview with the model Claude Code uses."),
  ).toBeVisible();
  await expect(card.getByRole("button", { name: "Surprise me" })).toBeDisabled();
  const sendFiles = (kind: string, count: number) =>
    page.evaluate(
      ({ kind, count, data }) => {
        const transfer = new DataTransfer();
        for (let i = 0; i < count; i++)
          transfer.items.add(
            new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], "sky.png", {
              type: "image/png",
            }),
          );
        window.dispatchEvent(
          kind === "paste"
            ? new ClipboardEvent(kind, { clipboardData: transfer })
            : new DragEvent(kind, { dataTransfer: transfer }),
        );
      },
      { kind, count, data: png.toString("base64") },
    );
  await sendFiles("paste", 1);
  await expect(card.getByText("2 references")).toBeVisible();
  await sendFiles("dragover", 2);
  await expect(page.getByText("Drop a picture or a short video")).toBeVisible();
  await sendFiles("drop", 2);
  await expect(page.getByText("Drop a picture or a short video")).toHaveCount(0);
  await expect(card.getByText("4 references")).toBeVisible();
  await expect(card.getByRole("button", { name: "Add another image" })).toHaveCount(0);
  await sendFiles("paste", 1);
  await expect(card.getByRole("alert")).toHaveText(
    "Use up to four pictures. Remove one to add another.",
  );
  await card.getByRole("button", { name: "Remove image 2" }).click();
  await expect(card.getByText("3 references")).toBeVisible();
  await expect(card.getByRole("alert")).toHaveCount(0);
  await card.getByRole("button", { name: /Choose theme model/ }).click();
  await page.getByRole("menuitemradio", { name: "Luna" }).click();
  await expect(card.getByText("Sending shares previews with the model Codex uses.")).toBeVisible();
  await card.getByRole("textbox").press("Enter");
  await expect(card.getByText("Sharing previews with the model Codex uses.")).toBeVisible();
  await expect(card.getByRole("button", { name: "Remove image 1" })).toBeDisabled();
  await card.getByRole("button", { name: "Stop creating theme" }).click();
  await expect(card.getByText("Sending shares previews with the model Codex uses.")).toBeVisible();
});

test("Surprise me from empty Refine leaves New's words and picture intact after Stop", async ({
  page,
}) => {
  await openFixture(page, SCENE, "dark");
  const card = await designer(page);
  const box = await ask(card, "midnight blue");
  await answer(page, MIDNIGHT);
  await expect(card.getByText("Created and saved Midnight Gold.")).toBeVisible();
  const fresh = card.getByRole("button", { name: "New", exact: true });
  const refine = card.getByRole("button", { name: "Refine", exact: true });
  const surprise = card.getByRole("button", { name: "Surprise me" });
  await fresh.click();
  await box.fill("a foggy morning");
  const chooser = page.waitForEvent("filechooser");
  await card.getByRole("button", { name: "Attach image" }).click();
  await (
    await chooser
  ).setFiles({
    name: "sky.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    ),
  });
  const picture = card.getByRole("img", { name: "Attached reference" });
  await expect(picture).toBeVisible();
  const src = await picture.getAttribute("src");
  await refine.click();
  await expect(box).toHaveValue("");
  await expect(picture).toHaveCount(0);
  await surprise.click();
  await card.getByRole("button", { name: "Stop creating theme" }).click();
  await refine.click();
  await fresh.click();
  await expect(box).toHaveValue("a foggy morning");
  await expect(picture).toHaveAttribute("src", src!);
  await card.getByRole("button", { name: "Remove image" }).click();
  await expect(picture).toHaveCount(0);
  await expect(surprise).toBeDisabled();
  await box.fill("");
  await expect(surprise).toBeEnabled();
});

for (const size of [WIDE, PHONE]) {
  test.describe("Studio history " + size.name, () => {
    test.use(contextFor(size, "dark"));
    test("#3355: Cmd/Ctrl+Z restores a replaced New draft before undoing the theme", async ({
      page,
    }) => {
      await openFixture(page, SCENE, "dark");
      const card = await designer(page);
      const box = await ask(card, "midnight blue");
      await answer(page, MIDNIGHT);
      await expect(card.getByText("Created and saved Midnight Gold.")).toBeVisible();
      const applied = await themeInUse(page);
      await card.getByRole("button", { name: "New", exact: true }).click();
      await box.fill("save this draft");
      await card.getByRole("button", { name: "Refine", exact: true }).click();
      await card.getByTitle("Inspect the generated palette").press("Enter");
      await card.getByRole("button", { name: "Reuse prompt" }).click();
      await expect(box).toHaveValue("midnight blue");
      const undo = card.getByRole("button", { name: "Undo replacing your draft" });
      await undo.press("ControlOrMeta+z");
      await expect(box).toHaveValue("save this draft");
      await expect(box).toBeFocused();
      await expect(undo).toHaveCount(0);
      expect(await themeInUse(page)).toEqual(applied);
    });

    test("inspects earlier colors and reuses a prompt in an unsent New draft", async ({ page }) => {
      await openFixture(page, SCENE, "dark");
      const card = await designer(page);
      const box = await ask(card, "midnight blue");
      const history = card.getByRole("button", { name: "Conversation history" });
      const log = card.getByRole("log", { name: "Theme conversation" });
      const inspect = log.getByTitle("Inspect the generated palette");
      await answer(page, MIDNIGHT);
      await expect(inspect).toHaveText("Sonnet · High effort");
      await expect(history).toHaveCount(0);
      await card.getByRole("slider", { name: "Quality" }).press("Home");
      await ask(card, "warmer accents");
      await answer(page, {
        ...MIDNIGHT,
        ...interfaceDesign,
        art: undefined,
        dark: { ...MIDNIGHT.dark, accent: "#ffaa00" },
      });
      await expect(history).toHaveAttribute("aria-pressed", "false");
      await expect(inspect).toHaveText("Sonnet · Low effort");
      await expect(log.getByText("midnight blue")).toHaveCount(0);
      await history.click();
      await expect(history).toHaveAttribute("aria-pressed", "true");
      await expect(inspect).toHaveText(["Sonnet · High effort", "Sonnet · Low effort"]);
      // Check the turn's entrance even if its animation has already finished.
      const earlier = log.locator(".td-turn").first();
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await expect(earlier).toHaveCSS("animation-name", "td-in");
      await expect(earlier).toHaveCSS("animation-duration", "0.18s");
      await page.emulateMedia({ reducedMotion: "reduce" });
      await expect(earlier).toHaveCSS("animation-name", "none");
      await inspect.first().press("Enter");
      await expect(
        log.getByText("Contrast checked in light and dark modes.").first(),
      ).toBeVisible();
      await expect(log.locator("pre").first()).toContainText("Primary: #d4a84b");
      await expect(log.locator("pre").last()).toBeHidden();
      await expect(log.getByRole("button", { name: "View in chat" })).toHaveCount(1);
      expect(await card.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      await box.fill("keep these words");
      await log.getByRole("button", { name: "Reuse prompt" }).click();
      await expect(box).toBeFocused();
      await expect(box).toHaveValue("midnight blue");
      await expect(log).toHaveCount(0);
      await expect(card.getByRole("button", { name: "New", exact: true })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(card.getByRole("button", { name: "Stop creating theme" })).toHaveCount(0);
      await card.getByRole("button", { name: "Refine", exact: true }).click();
      await expect(box).toHaveValue("keep these words");
      await expect(history).toHaveAttribute("aria-pressed", "false");
      await page.getByRole("button", { name: "Use Ocean", exact: true }).click();
      await expect(log).toHaveCount(0);
      // Each Undo names the change it takes back: the pick, then the refinement.
      await card.getByRole("button", { name: "Undo theme switch", exact: true }).click();
      await expect(history).toHaveAttribute("aria-pressed", "false");
      await card.getByRole("button", { name: "Undo theme edit", exact: true }).click();
      await expect(history).toHaveCount(0);
      await expect(inspect).toHaveText("Sonnet · High effort");
      // New still holds the earlier copy. A second copy can be undone separately.
      const fresh = card.getByRole("button", { name: "New", exact: true });
      await fresh.click();
      await box.fill("save this draft");
      await card.getByRole("button", { name: "Refine", exact: true }).click();
      await inspect.press("Enter");
      await log.getByRole("button", { name: "Reuse prompt" }).click();
      const notice = log
        .getByRole("status")
        .filter({ hasText: "Copied the prompt into New, replacing your draft." });
      await expect(notice).toBeVisible();
      await expect(card.getByRole("button", { name: "Undo new theme", exact: true })).toHaveCount(
        1,
      );
      const undoDraft = notice.getByRole("button");
      await expect(undoDraft).toHaveAccessibleName("Undo replacing your draft");
      await expect(undoDraft).toHaveText("Undo");
      await undoDraft.click();
      await expect(box).toHaveValue("save this draft");
      await expect(box).toBeFocused();
      await expect(notice).toHaveCount(0);
      await expect(card.getByRole("button", { name: "Undo new theme", exact: true })).toHaveCount(
        1,
      );
    });
  });
}

for (const [size, theme] of [
  [WIDE, "dark"],
  [WIDE, "light"],
  [PHONE, "dark"],
] as const) {
  test.describe(`Studio away from Appearance ${size.name} ${theme}`, () => {
    test.use(contextFor(size, theme));
    test("Escape leaves the question running, chat is editable and Open shows the saved turn", async ({
      page,
    }) => {
      await openFixture(page, SCENE + "&access=admin", theme);
      const card = await designer(page);
      await ask(card, "midnight blue");
      await page.keyboard.press("Escape");
      await expect(card).toBeHidden();
      await escapeSettings(page);
      await expect(page.getByTestId("composer-input")).toBeEditable();
      const composer = page.getByTestId("composer");
      const before = await composer.boundingBox();
      await answer(page, MIDNIGHT);
      const notice = page.getByTestId("rail-notice");
      await expect(notice).toContainText("Studio finished “Midnight Gold”.");
      await expect(notice.getByRole("button", { name: "Undo" })).toBeVisible();
      if (size.phone) {
        const box = await notice.boundingBox();
        expect(box!.y + box!.height).toBeLessThanOrEqual(before!.y);
        expect(await composer.boundingBox()).toEqual(before);
      }
      await page.getByTestId("composer-input").click();
      await expect(page.getByTestId("composer-input")).toBeFocused();
      await notice.getByRole("button", { name: "Open" }).click();
      await expect(card.getByText("Created and saved Midnight Gold.")).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Use Midnight Gold", exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
      await expect(notice).toHaveCount(0);
    });

    test("a failure away opens the same draft and Stop still works after returning", async ({
      page,
    }) => {
      await openFixture(page, SCENE + "&access=admin", theme);
      let card = await designer(page);
      const field = await ask(card, "midnight blue");
      await escapeSettings(page);
      await page.clock.setFixedTime(new Date(NOW.getTime() + 75000));
      card = await designer(page);
      await expect(headerOf(card).getByRole("timer")).toHaveText("1:15");
      const stop = card.getByRole("button", { name: "Stop creating theme" });
      await expect(stop).toBeVisible();
      await stop.click();
      await expect(card.getByText("Stopped designing the theme")).toBeVisible();
      await expect(page.getByTestId("rail-notice")).toHaveCount(0);
      await ask(card, "midnight blue");
      await escapeSettings(page);
      await answer(page, "Incomplete");
      const notice = page.getByTestId("rail-notice");
      await expect(notice).toContainText(
        "Studio couldn't finish “New theme”. Your theme is unchanged.",
      );
      await expect(notice.getByRole("button", { name: "Undo" })).toHaveCount(0);
      await notice.getByRole("button", { name: "Open" }).click();
      await expect(field).toHaveValue("midnight blue");
      await expect(card.getByRole("alert")).toBeVisible();
    });

    test("a newer choice wins, even when Open finds the separate gallery result", async ({
      page,
    }) => {
      await openFixture(page, SCENE + "&access=admin", theme);
      const card = await designer(page);
      await ask(card, "midnight blue");
      await escapeSettings(page);
      const other = await page.context().newPage();
      await openFixture(other, SCENE, theme);
      await designer(other);
      await other.getByRole("button", { name: "Use Ocean", exact: true }).click();
      const chosen = await themeInUse(other);
      expect(chosen.palette).toBe("ocean");
      await expect.poll(() => themeInUse(page)).toEqual(chosen);
      await other.close();
      const ocean = page.getByRole("button", { name: "Use Ocean", exact: true });
      await answer(page, MIDNIGHT);
      const notice = page.getByTestId("rail-notice");
      await expect(notice).toContainText("Studio finished “Midnight Gold”.");
      await expect(notice.getByRole("button", { name: "Undo" })).toHaveCount(0);
      // The gallery opens before Studio knows which subscriptions can answer.
      await page.evaluate(() => {
        const { clawtrateFixture: fixture } = window as unknown as {
          clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
        };
        const invoke = fixture.invoke.bind(fixture);
        const waiting = new Promise<void>((resolve) => {
          window.addEventListener("release-subscriptions", () => resolve(), { once: true });
        });
        fixture.invoke = async (command) => {
          if (command.type === "listAskableSubscriptions") await waiting;
          return invoke(command);
        };
      });
      await notice.getByRole("button", { name: "Open" }).click();
      const result = page.getByRole("button", { name: "Use Midnight Gold", exact: true });
      await expect(result).toBeFocused();
      await expect(card).toHaveCount(0);
      await ocean.focus();
      await page.evaluate(() => window.dispatchEvent(new Event("release-subscriptions")));
      await expect(card).toBeVisible();
      await expect(ocean).toBeFocused();
      await expect(result).toHaveAttribute("aria-pressed", "false");
      await expect(ocean).toHaveAttribute("aria-pressed", "true");
      expect(await themeInUse(page)).toEqual(chosen);
      await result.click();
      await expect(card.getByText("Created and saved Midnight Gold.")).toBeVisible();
    });
  });
}

test.describe("Studio after closing the window", () => {
  test.use(contextFor(WIDE, "dark"));
  test("another section gets the notice and its Undo restores the earlier theme", async ({
    page,
  }) => {
    await openFixture(page, SCENE);
    const initial = await themeInUse(page);
    await ask(await designer(page), "midnight blue");
    await settingsPage(page).getByRole("button", { name: "General", exact: true }).click();
    await expect(page.locator("#b-section-title")).toHaveText("General");
    await answer(page, MIDNIGHT);
    const notice = page.getByTestId("rail-notice");
    await expect(notice).toContainText("Studio finished “Midnight Gold”.");
    await notice.getByRole("button", { name: "Undo" }).click();
    await expect(notice).toHaveCount(0);
    expect((await themeInUse(page)).palette).toBe(initial.palette);
    await settingsPage(page).getByRole("button", { name: "Appearance", exact: true }).click();
    await expect(page.getByText("Midnight Gold")).toHaveCount(0);
  });

  test("shows an interrupted design as stopped on the next launch without restoring the prompt", async ({
    page,
  }) => {
    await openFixture(page, SCENE);
    const card = await designer(page);
    await ask(card, "midnight blue");
    await escapeSettings(page);
    await page.reload();
    // Reload can finish before the app has mounted its keyboard shortcuts.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await settingsPage(page).getByRole("button", { name: "Appearance", exact: true }).click();
    await expect(card.getByText("Stopped designing the theme")).toBeVisible();
    await expect(card.getByRole("textbox", { name: "Describe a theme" })).toHaveValue("");
  });
});
