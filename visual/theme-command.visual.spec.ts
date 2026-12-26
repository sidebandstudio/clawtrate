// `/theme` in a chat, on an engine whose Claude Code and Codex can be asked (`designer=on`): the
// box while the question is out, its words held with Stop, and the exchange once the
// theme is saved, with Undo. No message goes to the bot. And where the
// subscription the designer last used can't be asked now: Appearance opens with the words in the
// designer's box and a line saying why, the chat's box is cleared, and nothing is asked.
import { fullDesign } from "../packages/ui/test/studio-design.ts";
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  enableExtended,
  escapeSettings,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  settle,
  SIZES,
} from "./fixture.ts";
import { endThemeQuestion, THEME_ENDINGS, themeInUse } from "./theme-helpers.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;
const SCENE = `scene=main&${OTTO_DISK}&access=admin&panel=closed&engine=on&designer=on`;

const SIX = {
  background: "#101828",
  sidebar: "#0b1220",
  accent: "#d4a84b",
  messages: "#26334d",
  text: "#f2ede1",
  secondary: "#7d93c7",
};
const MIDNIGHT = {
  ...fullDesign,
  name: "Midnight Gold",
  light: { ...SIX, background: "#f7f3ea" },
  dark: SIX,
};

const answer = (page: Page, value: unknown) =>
  page.evaluate(
    (given) =>
      (
        window as unknown as { clawtrateDesigner: { answer(value: unknown): void } }
      ).clawtrateDesigner.answer(given),
    value,
  );

for (const [size, theme] of [
  [WIDE, "dark"],
  [PHONE, "dark"],
  [WIDE, "light"],
] as const) {
  test.describe(`F-776: theme command ${size.name} ${theme}`, () => {
    test.use(contextFor(size, theme));

    test("the question and the Studio reply appear in the chat", async ({ page }) => {
      await openFixture(page, SCENE, theme);
      const composer = page.getByTestId("composer");
      const field = page.getByTestId("composer-input");
      const rows = await page.getByTestId("transcript-turn").count();
      await field.fill("/theme midnight blue with soft gold accents");
      await field.press("Enter");
      await expect(composer.getByRole("button", { name: "Stop creating theme" })).toBeVisible();
      await expect(field).toHaveAttribute("readonly", "");
      await expect(composer.getByRole("img", { name: "Clawtrate" })).toHaveCount(0);
      await picture(composer, `theme-command-asking-${theme}-${size.name}.png`);
      await answer(page, MIDNIGHT);
      const exchange = page.getByTestId("theme-exchange");
      await expect(exchange.getByRole("group", { name: "You" })).toHaveText(
        "/theme midnight blue with soft gold accents",
      );
      await expect(exchange.getByRole("group", { name: "Studio" })).toContainText(
        "Created and saved Midnight Gold. Find it in Settings → Appearance.",
      );
      await expect(field).toHaveValue("");
      await expect(page.getByTestId("transcript-turn")).toHaveCount(rows + 2);
      await picture(exchange, `theme-command-saved-${theme}-${size.name}.png`);
    });
  });
}

test.describe("Studio Undo after a later save", () => {
  test.use(contextFor(WIDE, "dark"));

  async function send(page: Page, words: string, create?: string) {
    const field = page.getByTestId("composer-input");
    await field.fill("/theme " + words);
    await field.press("Enter");
    if (create) {
      await expect(page.getByRole("button", { name: "Stop creating theme" })).toBeVisible();
      await answer(page, { ...MIDNIGHT, name: create });
    }
    await expect(field).toHaveValue("");
  }

  test("editing a design in Appearance retires its inline and typed Undo", async ({ page }) => {
    await openFixture(page, SCENE, "dark");
    await send(page, "a winter night", "Winter Sky");
    const undo = page.getByRole("button", { name: "Undo creating Winter Sky" });
    await expect(undo).toBeVisible();
    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await settings.getByRole("button", { name: "Appearance", exact: true }).click();
    await settings.getByRole("button", { name: "Options for Winter Sky" }).click();
    await page.getByRole("menuitem", { name: "Edit theme" }).click();
    const dialog = page.getByRole("dialog", { name: "Edit theme" });
    await dialog.getByRole("textbox", { name: "Theme name" }).fill("Winter Sky Edited");
    await dialog.getByLabel("Accent color").fill("#aabbcc");
    await dialog.getByRole("button", { name: "Save theme" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(
      settings.getByRole("button", { name: "Use Winter Sky Edited", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await escapeSettings(page);
    await expect(undo).toHaveCount(0);
    const edited = await themeInUse(page);
    await send(page, "undo");
    await expect(page.getByTestId("theme-exchange").last()).toContainText(
      "There's nothing to undo.",
    );
    expect(await themeInUse(page)).toEqual(edited);
    await send(page, "current");
    await expect(page.getByTestId("theme-exchange").last()).toContainText("Winter Sky Edited uses");
  });

  test("a new design retires the button that would replay a reset", async ({ page }) => {
    await openFixture(page, SCENE, "dark");
    await send(page, "blue with soft gold accents", "Midnight Gold");
    await send(page, "reset");
    await send(page, "undo");
    const back = page.getByRole("button", { name: "Undo going back to Midnight Gold" });
    await expect(back).toBeVisible();
    await send(page, "a winter night", "Winter Sky");
    await expect(page.getByRole("button", { name: "Undo creating Winter Sky" })).toBeVisible();
    await expect(back).toHaveCount(0);
    await send(page, "current");
    await expect(page.getByTestId("theme-exchange").last()).toContainText("Winter Sky uses");
  });
});

/** The designer last used an added subscription, Work, which this engine no longer has. */
const GONE = { subscription: "work", model: "sonnet", name: "Claude Code · Work" };

for (const [size, theme] of [
  [WIDE, "dark"],
  [PHONE, "dark"],
  [WIDE, "light"],
] as const) {
  test.describe(`F-776: theme command where its subscription is gone ${size.name} ${theme}`, () => {
    test.use(contextFor(size, theme));

    test("Appearance opens with the words and why; the chat's box is cleared", async ({ page }) => {
      await openFixture(page, SCENE, theme);
      await page.evaluate(
        (gone) => localStorage.setItem("clawtrate.themeDesigner", JSON.stringify(gone)),
        GONE,
      );
      const composer = page.getByTestId("composer");
      const field = page.getByTestId("composer-input");
      const rows = await page.getByTestId("transcript-turn").count();
      const words = "midnight blue with soft gold accents";
      await field.fill(`/theme ${words}`);
      await picture(composer, `theme-command-gone-typed-${theme}-${size.name}.png`);
      await field.press("Enter");
      const settings = settingsPage(page);
      await expect(settings.locator("#b-section-title")).toHaveText("Appearance");
      const card = page.getByRole("region", { name: "Studio", exact: true });
      const line = "Claude Code · Work isn't available now, so choose where to design this.";
      await expect(card.getByRole("status")).toHaveText(line);
      await expect(card.getByRole("alert")).toHaveCount(0);
      const box = card.getByRole("textbox", { name: "Describe a theme" });
      await expect(box).toHaveValue(words);
      await expect(box).toHaveAttribute("placeholder", "Describe a color palette…");
      // The picker shows what it fell back to; nothing was asked.
      await expect(card.getByRole("button", { name: /^Choose theme model/ })).toHaveAttribute(
        "aria-label",
        "Choose theme model: Claude Code, Sonnet",
      );
      await expect(card.getByRole("button", { name: "Stop creating theme" })).toHaveCount(0);
      await picture(card, `theme-command-gone-card-${theme}-${size.name}.png`);
      // Back in the chat: its box is empty, and the chat shows no new row.
      await page.keyboard.press("Escape");
      if (size.phone) await page.keyboard.press("Escape");
      await expect(settings).toHaveCount(0);
      await expect(field).toHaveValue("");
      await expect(page.getByTestId("transcript-turn")).toHaveCount(rows);
      await picture(composer, `theme-command-gone-cleared-${theme}-${size.name}.png`);
      // Left Appearance: the line is gone, the words wait in the designer's box.
      await page.keyboard.press("ControlOrMeta+,");
      await settings.getByRole("button", { name: "Appearance", exact: true }).click();
      await expect(box).toHaveValue(words);
      await expect(card.getByText(line)).toHaveCount(0);
    });
  });
}

test.describe("F-776: theme command where its subscription is gone and nothing names it 1440 dark", () => {
  test.use(contextFor(WIDE, "dark"));

  test("Appearance still says to choose, with the words in the box", async ({ page }) => {
    await openFixture(page, SCENE, "dark");
    // An old saved choice, kept before names were, of a subscription and model no longer here.
    await page.evaluate(() =>
      localStorage.setItem(
        "clawtrate.themeDesigner",
        JSON.stringify({ subscription: "work", model: "retired" }),
      ),
    );
    const field = page.getByTestId("composer-input");
    await field.fill("/theme midnight blue");
    await field.press("Enter");
    const card = page.getByRole("region", { name: "Studio", exact: true });
    await expect(card.getByRole("status")).toHaveText("Choose where to design this.");
    await expect(card.getByRole("textbox", { name: "Describe a theme" })).toHaveValue(
      "midnight blue",
    );
    await expect(card.getByRole("button", { name: "Stop creating theme" })).toHaveCount(0);
  });
});

for (const [size, theme] of [
  [WIDE, "dark"],
  [PHONE, "dark"],
  [WIDE, "light"],
] as const) {
  test.describe(`theme command endings ${size.name} ${theme}`, () => {
    test.use(contextFor(size, theme));

    for (const [kind, line] of Object.entries(THEME_ENDINGS)) {
      test(`${kind} keeps the prompt and theme`, async ({ page }) => {
        await openFixture(page, SCENE, theme);
        await endThemeQuestion(page, kind);
        const box = page.getByTestId("composer-input");
        const before = await themeInUse(page);
        const words = "/theme midnight blue with soft gold accents";
        await box.fill(words);
        await box.press("Enter");
        await expect(page.getByTestId("theme-exchange").getByRole("alert")).toHaveText(line);
        await expect(box).toHaveValue(words);
        expect(await themeInUse(page)).toEqual(before);
        await picture(
          page.getByTestId("theme-exchange"),
          `theme-command-${kind}-${theme}-${size.name}.png`,
        );
      });
    }
  });
}

for (const rate of [6, 30]) {
  test(`a drawn theme appears without a fade and stays still under Reduce Motion at ${rate}x CPU`, async ({
    page,
  }) => {
    await enableExtended(page);
    await openFixture(page, SCENE);
    const canvas = page.locator(".conversation .chat-landscape canvas");
    await expect(canvas).toBeVisible();
    const field = page.getByTestId("composer-input");
    await field.fill("/theme an inlet with a golden sun");
    await field.press("Enter");
    await expect(page.getByRole("button", { name: "Stop creating theme" })).toBeVisible();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate });
    await answer(page, MIDNIGHT);
    await expect(page.getByTestId("theme-exchange")).toContainText("Midnight Gold");
    // The drawn theme comes with a layout: its scene shows framed, drawn from this canvas. The
    // picture is encoded once for the frame, which takes seconds at 30x.
    await expect(page.locator(".conversation .chat-landscape > .scene-frame")).toBeVisible({
      timeout: 30_000,
    });
    await expect(canvas).toBeAttached();
    const still = () =>
      canvas.evaluate((node: HTMLCanvasElement) => {
        const layer = node.parentElement!;
        return {
          motion: [layer, node].map((element) => {
            const style = getComputedStyle(element);
            return [style.animationName, style.transitionDuration, style.opacity];
          }),
          playing: layer.getAnimations({ subtree: true }).length,
          // The sun in this drawing is at (944, 303) on a 1200 by 800 page.
          sun: Array.from(node.getContext("2d")!.getImageData(1416, 455, 1, 1).data),
        };
      });
    const first = await still();
    expect(first.motion).toEqual([
      ["none", "0s", "1"],
      ["none", "0s", "1"],
    ]);
    expect(first.playing).toBe(0);
    expect(first.sun[0]).toBeGreaterThan(230);
    expect(first.sun[1]).toBeGreaterThan(200);
    expect(first.sun[2]).toBeLessThan(180);
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await still()).toEqual(first);
  });
}

test.describe("theme command and a held key 1440 dark", () => {
  test.use(contextFor(WIDE, "dark"));
  const sentNothing = async (page: Page) =>
    expect(
      await page.evaluate(() =>
        (
          window as unknown as { clawtrateFixture: { sent: { type: string }[] } }
        ).clawtrateFixture.sent.filter((command) => command.type === "sendMessage"),
      ),
    ).toEqual([]);

  test("#103: Enter still held on /theme changes nothing, and a new press opens Appearance", async ({
    page,
  }) => {
    await openFixture(page, SCENE, "dark");
    const field = page.getByTestId("composer-input");
    await field.fill("/theme");
    await expect(page.getByRole("option", { name: /theme/, selected: true })).toBeVisible();
    // Repeats with no first press, as when the key went down before the words were there.
    const cdp = await page.context().newCDPSession(page);
    const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
    for (let count = 0; count < 3; count++)
      await cdp.send("Input.dispatchKeyEvent", {
        ...enter,
        type: "keyDown",
        text: "\r",
        autoRepeat: true,
      });
    await cdp.send("Input.dispatchKeyEvent", { ...enter, type: "keyUp" });
    await settle(page);
    const settings = settingsPage(page);
    await expect(settings).toHaveCount(0);
    await expect(field).toHaveValue("/theme");
    await expect(field).toBeFocused();
    await sentNothing(page);
    await page.keyboard.press("Enter");
    await expect(settings.locator("#b-section-title")).toHaveText("Appearance");
    await expect(field).toHaveValue("");
    await sentNothing(page);
  });

  test("#103: Shift+Enter still held on /theme adds lines", async ({ page }) => {
    await openFixture(page, SCENE, "dark");
    const field = page.getByTestId("composer-input");
    await field.fill("/theme");
    await expect(page.getByRole("option", { name: /theme/, selected: true })).toBeVisible();
    await page.keyboard.down("Shift");
    for (let count = 0; count < 3; count++) await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await page.keyboard.up("Shift");
    await settle(page);
    await expect(field).toHaveValue("/theme\n\n\n");
    await expect(settingsPage(page)).toHaveCount(0);
    await sentNothing(page);
  });
});
