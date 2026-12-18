// The theme panel (#3384): Add theme, Edit theme and Customize a copy in a panel over the app,
// opened from Appearance and from ⇧⌘E. It repaints the app as a color changes, is dragged by its
// header, resized from its corner and minimized to a pill; at phone width it is a sheet. Escape in
// it does nothing; Cancel and × put the saved theme back and say so in the rail with Undo, which
// brings the edit back. While an edit is open, Studio waits to send, and a changed edit blocks
// picking another theme. Pictures: dark and light at 1440, dark at phone width, each taken with the
// panel's motion run to its end. Every behaviour check waits on a settled state, never on a time.
import { test, type Locator, type Page } from "@playwright/test";
import {
  contextFor,
  escapeSettings,
  expect,
  openFixture,
  OTTO_DISK,
  settingsPage,
  SIZES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const SCENE = `scene=main&${OTTO_DISK}&panel=closed&access=admin&engine=on&designer=on`;

const panel = (page: Page) => page.getByTestId("theme-panel");
const pill = (page: Page) => page.getByTestId("theme-panel-pill");
const palette = (page: Page) => page.evaluate(() => document.documentElement.dataset.palette);
const notice = (page: Page) =>
  page.getByTestId("rail-notice").filter({ hasText: /^Discarded your changes/ });

/** Every animation and transition on `target` and below run to its end: the state it settles in. */
const still = (target: Locator) =>
  target.evaluate((element) => {
    for (const animation of element.getAnimations({ subtree: true })) animation.finish();
  });

/** The panel's motion run to its end, and the page drawn. */
async function settled(page: Page) {
  for (const each of [panel(page), pill(page)]) if ((await each.count()) > 0) await still(each);
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
}

async function appearance(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await expect(settings.getByRole("button", { name: "Add theme" })).toBeVisible();
  return settings;
}

/** ⇧⌘E: the panel on the theme in use, which is a gallery theme here, so a copy of it. */
async function shortcut(page: Page) {
  await page.keyboard.press("ControlOrMeta+Shift+E");
  await expect(panel(page)).toBeVisible();
  await settled(page);
}

/** The pointer away, the panel settled: a picture of exactly what it shows. */
async function picture(page: Page, name: string) {
  await page.mouse.move(0, 0);
  await settled(page);
  await expect(page).toHaveScreenshot(name);
}

for (const [size, theme] of [
  [WIDE, "dark"],
  [WIDE, "light"],
  [PHONE, "dark"],
] as const) {
  test.describe(`theme panel ${theme} ${size.name}`, () => {
    test.use(contextFor(size, theme));

    test(`#3384: the panel over the chat, in ${theme}, matches its baseline`, async ({ page }) => {
      await openFixture(page, SCENE, theme);
      await shortcut(page);
      await expect(panel(page).getByRole("heading", { name: "Customize a copy" })).toBeVisible();
      if (size.phone) await expect(panel(page)).toHaveAttribute("data-sheet", "");
      else await expect(panel(page)).not.toHaveAttribute("data-sheet");
      await picture(page, `theme-panel-chat-${theme}-${size.name}.png`);
    });

    test(`#3384: the panel over Settings, in ${theme}, matches its baseline`, async ({ page }) => {
      await openFixture(page, SCENE, theme);
      const settings = await appearance(page);
      await settings.getByRole("button", { name: "Add theme" }).click();
      await expect(panel(page).getByRole("textbox", { name: "Theme name" })).toBeFocused();
      await picture(page, `theme-panel-settings-${theme}-${size.name}.png`);
    });

    test(`#3384: the panel minimized to its pill, in ${theme}, matches its baseline`, async ({
      page,
    }) => {
      await openFixture(page, SCENE, theme);
      await shortcut(page);
      await panel(page).getByRole("button", { name: "Minimize" }).click();
      await expect(pill(page)).toBeVisible();
      await settled(page);
      await expect(panel(page)).toBeHidden();
      await expect(pill(page)).toBeFocused();
      await picture(page, `theme-panel-pill-${theme}-${size.name}.png`);
    });

    test(`#3384: a color repaints the app as it changes, in ${theme}, and matches its baseline`, async ({
      page,
    }) => {
      await openFixture(page, SCENE, theme);
      await shortcut(page);
      await panel(page).getByLabel("Accent color").fill("#e0b040");
      await expect.poll(() => palette(page)).toBe("preview");
      await expect
        .poll(() =>
          page.evaluate(() =>
            getComputedStyle(document.documentElement).getPropertyValue("--accent").trim(),
          ),
        )
        .not.toBe("");
      await picture(page, `theme-panel-live-${theme}-${size.name}.png`);
    });

    test(`#3384: a discarded edit says so in the rail with Undo, in ${theme}, and matches its baseline`, async ({
      page,
    }) => {
      await openFixture(page, SCENE, theme);
      await shortcut(page);
      await panel(page).getByLabel("Background color").fill("#203040");
      await expect.poll(() => palette(page)).toBe("preview");
      await panel(page).getByRole("button", { name: "Close" }).click();
      await expect(panel(page)).toHaveCount(0);
      await expect.poll(() => palette(page)).toBe("clawtrate");
      await expect(notice(page)).toHaveText(/^Discarded your changes to Clawtrate copy\./);
      await expect(notice(page).getByRole("button", { name: "Undo" })).toBeVisible();
      // Held under the pointer, the notice stays while it is pictured, whatever the pace.
      await notice(page).locator("span").first().hover();
      await expect(page).toHaveScreenshot(`theme-panel-discarded-${theme}-${size.name}.png`);
    });

    test(`#3384: Studio waits to send while an edit is open, in ${theme}, and matches its baseline`, async ({
      page,
    }) => {
      await openFixture(page, SCENE, theme);
      await shortcut(page);
      // Minimized, the edit is still open: Studio still waits for it.
      await panel(page).getByRole("button", { name: "Minimize" }).click();
      await expect(pill(page)).toBeVisible();
      await appearance(page);
      await expect(page.getByText("Finish editing Clawtrate copy first.")).toBeVisible();
      await page.getByRole("textbox", { name: /theme/i }).first().fill("A calm sea at dusk");
      await expect(page.getByRole("button", { name: /Apply and save theme/ })).toBeDisabled();
      await picture(page, `theme-panel-studio-${theme}-${size.name}.png`);
    });
  });
}

test.describe("theme panel behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#3384: opens from Add theme, Edit theme, Customize a copy and ⇧⌘E", async ({ page }) => {
    await openFixture(page, SCENE);
    const settings = await appearance(page);
    await settings.getByRole("button", { name: "Add theme" }).click();
    await expect(panel(page).getByRole("heading", { name: "Add theme" })).toBeVisible();
    await panel(page).getByRole("textbox", { name: "Theme name" }).fill("Harbour");
    await panel(page).getByRole("button", { name: "Save theme" }).click();
    await expect(panel(page)).toHaveCount(0);
    await expect(settings.getByRole("status").filter({ hasText: "Saved Harbour" })).toBeVisible();
    // A saved theme is edited in place; a gallery theme as a copy.
    const card = settings.getByRole("listitem").filter({ hasText: "Harbour" });
    await card.getByRole("button", { name: "Options for Harbour" }).click();
    await page.getByRole("menuitem", { name: "Edit theme" }).click();
    await expect(panel(page).getByRole("heading", { name: "Edit theme" })).toBeVisible();
    await expect(panel(page).getByRole("textbox", { name: "Theme name" })).toHaveValue("Harbour");
    await panel(page).getByRole("button", { name: "Cancel" }).click();
    await expect(panel(page)).toHaveCount(0);
    const ocean = settings.getByRole("listitem").filter({ hasText: /^Ocean$/ });
    await ocean.getByRole("button", { name: "Options for Ocean" }).click();
    await page.getByRole("menuitem", { name: "Customize a copy" }).click();
    await expect(panel(page).getByRole("textbox", { name: "Theme name" })).toHaveValue(
      "Ocean copy",
    );
    await panel(page).getByRole("button", { name: "Close" }).click();
    await escapeSettings(page);
    // The shortcut, on the theme in use: Harbour, saved, so in place.
    await page.keyboard.press("ControlOrMeta+Shift+E");
    await expect(panel(page).getByRole("heading", { name: "Edit theme" })).toBeVisible();
    await expect(panel(page).getByRole("textbox", { name: "Theme name" })).toHaveValue("Harbour");
  });

  test("#3384: Escape in the panel does nothing: the edit, the panel and Settings all stay", async ({
    page,
  }) => {
    await openFixture(page, SCENE);
    const settings = await appearance(page);
    await settings.getByRole("button", { name: "Add theme" }).click();
    await panel(page).getByLabel("Background color").fill("#203040");
    await panel(page).getByLabel("Background color").focus();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(panel(page)).toBeVisible();
    await expect(settings.locator("#b-section-title")).toHaveText("Appearance");
    expect(await palette(page)).toBe("preview");
  });

  test("#3384: Undo brings a discarded edit back as it was, and Cancel with no change says nothing", async ({
    page,
  }) => {
    await openFixture(page, SCENE);
    await shortcut(page);
    await panel(page).getByRole("button", { name: "Cancel" }).click();
    await expect(panel(page)).toHaveCount(0);
    await expect(notice(page)).toHaveCount(0);

    await shortcut(page);
    await panel(page).getByRole("textbox", { name: "Theme name" }).fill("Tide");
    await panel(page).getByLabel("Accent color").fill("#e0b040");
    await panel(page).getByRole("button", { name: "Cancel" }).click();
    await expect.poll(() => palette(page)).toBe("clawtrate");
    await notice(page).getByRole("button", { name: "Undo" }).click();
    await expect(panel(page).getByRole("textbox", { name: "Theme name" })).toHaveValue("Tide");
    await expect(panel(page).getByLabel("Accent color")).toHaveValue("#e0b040");
    await expect.poll(() => palette(page)).toBe("preview");
  });

  test("#3384: the edit survives moving between screens and painting stays while minimized", async ({
    page,
  }) => {
    await openFixture(page, SCENE);
    const settings = await appearance(page);
    await settings.getByRole("button", { name: "Add theme" }).click();
    await panel(page).getByLabel("Background color").fill("#203040");
    // Escape in the panel is the panel's: Settings is left from outside it.
    await settings.locator("#b-section-title").click();
    await escapeSettings(page);
    await expect(panel(page)).toBeVisible();
    await expect(panel(page).getByLabel("Background color")).toHaveValue("#203040");
    await panel(page).getByRole("button", { name: "Minimize" }).click();
    await expect(pill(page)).toBeVisible();
    expect(await palette(page)).toBe("preview");
    await pill(page).click();
    await expect(pill(page)).toHaveCount(0);
    await expect(panel(page)).toBeVisible();
    // Back from its pill, an Add theme panel gives the keyboard to its name.
    await expect(panel(page).getByRole("textbox", { name: "Theme name" })).toBeFocused();
  });

  test("#3384: a changed edit blocks picking another theme; a clean one gives way", async ({
    page,
  }) => {
    await openFixture(page, SCENE);
    const settings = await appearance(page);
    await settings.getByRole("button", { name: "Add theme" }).click();
    await panel(page).getByRole("textbox", { name: "Theme name" }).fill("Tide");
    const ocean = settings.getByRole("listitem").filter({ hasText: /^Ocean$/ });
    await ocean.getByRole("button", { name: "Use Ocean", exact: true }).click();
    await expect(panel(page).getByRole("status")).toHaveText("Finish editing Tide first.");
    await expect(ocean.getByRole("button", { name: "Use Ocean", exact: true })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await panel(page).getByRole("button", { name: "Cancel" }).click();
    await shortcut(page);
    await ocean.getByRole("button", { name: "Use Ocean", exact: true }).click();
    await expect(panel(page)).toHaveCount(0);
    await expect(ocean.getByRole("button", { name: "Use Ocean", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  for (const rate of [6, 30])
    test(`#3384: dragged by its header, resized from its corner within its bounds, and kept, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      await openFixture(page, SCENE);
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate });
      await shortcut(page);
      const box = async () => (await panel(page).boundingBox())!;
      const from = await box();
      expect(from.x + from.width).toBe(WIDE.width - 16);
      expect(from.y).toBe(48);
      // Dragged by its title: it follows the pointer exactly.
      const title = panel(page).getByRole("heading", { name: "Customize a copy" });
      const grabAt = (await title.boundingBox())!;
      await page.mouse.move(grabAt.x + 10, grabAt.y + 5);
      await page.mouse.down();
      await page.mouse.move(grabAt.x - 390, grabAt.y + 105, { steps: 6 });
      await expect(panel(page)).toHaveAttribute("data-moving", "move");
      await page.mouse.up();
      await expect(panel(page)).not.toHaveAttribute("data-moving");
      const moved = await box();
      expect([moved.x - from.x, moved.y - from.y]).toEqual([-400, 100]);
      // Never past the window's edge, nor under the title band.
      await page.mouse.move(grabAt.x - 390, grabAt.y + 105);
      await page.mouse.down();
      await page.mouse.move(-500, -500, { steps: 4 });
      await page.mouse.up();
      const clamped = await box();
      expect([clamped.x, clamped.y]).toEqual([16, 48]);
      // Resized from its corner, never below its least size.
      const grip = (await panel(page).locator(".tp-grip").boundingBox())!;
      await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
      await page.mouse.down();
      await page.mouse.move(clamped.x + 100, clamped.y + 100, { steps: 4 });
      await expect(panel(page)).toHaveAttribute("data-moving", "size");
      await page.mouse.up();
      const least = await box();
      expect([least.width, least.height]).toEqual([320, 260]);
      // Kept for this window: reopened after a reload, where it was left.
      await openFixture(page, SCENE);
      await shortcut(page);
      expect(await box()).toEqual(least);
    });

  for (const rate of [6, 30])
    test(`#3384: minimize and restore, at ${rate}x`, async ({ page }) => {
      if (rate === 30) test.slow();
      await openFixture(page, SCENE);
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate });
      await shortcut(page);
      await panel(page).getByRole("button", { name: "Minimize" }).click();
      await expect(panel(page)).toHaveAttribute("data-minimized", "");
      await expect(pill(page)).toBeVisible();
      await expect(pill(page)).toHaveText("Customize a copy · Clawtrate copy");
      // Minimized, nothing of it takes a press or the keyboard.
      await expect(panel(page)).toHaveAttribute("inert");
      await page.keyboard.press("ControlOrMeta+Shift+E");
      await expect(pill(page)).toHaveCount(0);
      await expect(panel(page)).not.toHaveAttribute("data-minimized");
      // Motion is transform and opacity only.
      const moved = await panel(page).evaluate(() => {
        const sheet = [...document.styleSheets].flatMap((each) => {
          try {
            return [...each.cssRules];
          } catch {
            return [];
          }
        });
        return sheet
          .filter(
            (rule): rule is CSSKeyframesRule =>
              rule instanceof CSSKeyframesRule && rule.name.startsWith("tp-"),
          )
          .flatMap((rule) =>
            [...rule.cssRules].flatMap((frame) =>
              [...(frame as CSSKeyframeRule).style].filter((name) => name !== "visibility"),
            ),
          );
      });
      expect([...new Set(moved)].sort()).toEqual(["opacity", "transform"]);
    });

  test("#3384: under reduced motion it opens and minimizes with nothing moving", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openFixture(page, SCENE);
    await page.keyboard.press("ControlOrMeta+Shift+E");
    await expect(panel(page)).toBeVisible();
    const running = () =>
      page.evaluate(
        () =>
          document
            .getAnimations()
            .filter((each) =>
              (each.effect as KeyframeEffect | null)?.target instanceof Element
                ? ((each.effect as KeyframeEffect).target as Element).closest(
                    ".theme-panel, .tp-pill",
                  ) !== null
                : false,
            ).length,
      );
    expect(await running()).toBe(0);
    await panel(page).getByRole("button", { name: "Minimize" }).click();
    await expect(pill(page)).toBeVisible();
    expect(await running()).toBe(0);
  });

  test("#3384: ⇧⌘E is in the shortcuts list", async ({ page }) => {
    await openFixture(page, SCENE);
    await page.keyboard.press("ControlOrMeta+/");
    const list = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(list.getByText("Edit the theme in use")).toBeVisible();
    await expect(list.locator("kbd", { hasText: "⇧⌘E" })).toBeVisible();
  });
});
