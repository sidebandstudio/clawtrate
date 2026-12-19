// Adjust theme's Scene tab and the scene choices on its Interface tab: framing, composition,
// the crop, headings, motif, edges and the message box, in the dialog's preview and in the chat.
import { test, type Locator, type Page } from "@playwright/test";
import {
  contextFor,
  enableExtended,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  picture,
  escapeSettings,
  settingsPage,
  SIZES,
  type Size,
  type Theme,
} from "./fixture.ts";

test.beforeEach(async ({ page }) => enableExtended(page));

const scene = `scene=main&${OTTO_DISK}&panel=closed&access=admin&engine=on&designer=on`;
const adjust = (page: Page) => page.getByRole("button", { name: "Adjust", exact: true });
const sheet = (page: Page) => page.getByRole("dialog", { name: "Adjust theme" });
const group = (page: Page, name: string) => sheet(page).getByRole("group", { name, exact: true });
const choose = (page: Page, row: string, value: string) =>
  group(page, row).getByRole("button", { name: value, exact: true }).click();
const press = (page: Page, name: string) =>
  sheet(page).getByRole("button", { name, exact: true }).click();
const saved = (page: Page) => page.evaluate(() => localStorage.getItem("clawtrate.saved-themes"));
const html = (page: Page) => page.locator("html");
const chat = (page: Page) => page.locator(".conversation");

async function appearance(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  await settingsPage(page).getByRole("button", { name: "Appearance", exact: true }).click();
  await expect(adjust(page)).toBeVisible();
}
async function start(page: Page, theme: Theme = "dark") {
  await openFixture(page, scene, theme);
  await expect(chat(page).locator(".chat-landscape canvas")).toBeAttached();
  await appearance(page);
  await adjust(page).click();
  await expect(sheet(page)).toBeVisible();
}
/** The dialog's entrance, run to its end rather than waited for. */
async function opened(dialog: Locator) {
  await dialog.evaluate((el) => {
    for (const animation of el.getAnimations({ subtree: true })) animation.finish();
  });
  expect(await dialog.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
}
const rowNames = (page: Page) =>
  sheet(page).locator(".ap-adjust-options .ap-adjust-row > span").allTextContents();

test("a theme without a layout opens on Interface; Scene alone sets strength, frames the preview, and Cancel writes nothing", async ({
  page,
}) => {
  await start(page);
  const tabs = group(page, "Adjust");
  await expect(tabs.getByRole("button")).toHaveText(["Scene", "Interface"]);
  await expect(tabs.getByRole("button", { pressed: true })).toHaveText("Interface");
  expect(await rowNames(page)).toEqual([
    "Typeface",
    "Bubbles",
    "Spacing",
    "Surface",
    "Composer",
    "Sidebar",
  ]);
  await press(page, "Scene");
  await expect(tabs.getByRole("button", { pressed: true })).toHaveText("Scene");
  expect(await rowNames(page)).toEqual([
    "Framing",
    "Composition",
    "Atmosphere",
    "Motion",
    "Light",
    "Wallpaper",
  ]);
  await expect(sheet(page).getByRole("combobox", { name: "Atmosphere" })).toHaveValue("none");
  await expect(group(page, "Motion").getByRole("button")).toHaveText(["Off", "Gentle", "Lively"]);
  await expect(group(page, "Motion").getByRole("button", { pressed: true })).toHaveText("Gentle");
  await expect(group(page, "Light").getByRole("button")).toHaveText([
    "None",
    "Warm",
    "Aurora",
    "Glints",
  ]);
  // The default theme's own glints, on this dark side, are where its Light starts.
  await expect(group(page, "Light").getByRole("button", { pressed: true })).toHaveText("Glints");
  await expect(group(page, "Framing").getByRole("button")).toHaveText([
    "Sides",
    "Left",
    "Right",
    "Full",
  ]);
  await expect(group(page, "Framing").getByRole("button", { pressed: true })).toHaveText("Sides");
  await expect(group(page, "Composition").getByRole("button")).toHaveText(["Close-up", "Wide"]);
  await expect(group(page, "Composition").getByRole("button", { pressed: true })).toHaveText(
    "Close-up",
  );
  const sample = sheet(page).locator(".ap-sample");
  await expect(sample).not.toHaveAttribute("data-stage");
  await expect(sheet(page).getByRole("button", { name: "Done" })).toBeVisible();

  await choose(page, "Framing", "Left");
  await expect(sample).toHaveAttribute("data-stage", "");
  await expect(sample.locator(".scene-frame")).toBeVisible();
  await expect(sample).toContainText("Morning notes");
  await expect(html(page)).toHaveAttribute("data-scene-frame", "left");
  await expect(sheet(page).getByRole("button", { name: "Save copy" })).toBeVisible();

  await sheet(page).getByText("Fine-tune the crop").click();
  const sliders = sheet(page).getByRole("slider");
  await expect(sliders).toHaveCount(3);
  // Each value shows beside its slider, which already reads it out; the readout stays silent.
  await expect(sheet(page).locator(".ap-adjust-crop output")).toHaveText(["16%", "84%", "40%"]);
  await expect(sheet(page).getByRole("status")).toHaveCount(0);
  for (const [name, value] of [
    ["Left subject", "16"],
    ["Right subject", "84"],
    ["Vertical focus", "40"],
  ] as const) {
    const slider = sheet(page).getByRole("slider", { name });
    await expect(slider).toHaveValue(value);
    await expect(slider).toHaveAttribute("aria-valuetext", `${value}%`);
  }
  await choose(page, "Framing", "Full");
  await expect(sliders).toHaveCount(1);
  await expect(sliders).toHaveAccessibleName("Vertical focus");
  await expect(html(page)).toHaveAttribute("data-scene-frame", "full");

  await press(page, "Interface");
  expect(await rowNames(page)).toEqual([
    "Typeface",
    "Bubbles",
    "Spacing",
    "Surface",
    "Composer",
    "Sidebar",
    "Headings",
    "Motif",
    "Edges",
    "Message box",
  ]);
  await press(page, "Cancel");
  await expect(adjust(page)).toBeFocused();
  await expect(html(page)).not.toHaveAttribute("data-scene-frame", /.*/);
  expect(await saved(page)).toBeNull();
});

test("the crop follows each slider, Reset crop puts the starting crop back, and a crop alone is a change", async ({
  page,
}) => {
  await start(page);
  await press(page, "Scene");
  await sheet(page).getByText("Fine-tune the crop").click();
  const height = sheet(page).getByRole("slider", { name: "Vertical focus" });
  await height.fill("70");
  await expect(sheet(page).locator(".ap-adjust-crop output").last()).toHaveText("70%");
  await expect(html(page)).toHaveCSS("--scene-height", "70%");
  await sheet(page).getByRole("slider", { name: "Left subject" }).fill("50");
  await expect(html(page)).toHaveCSS("--scene-left-wide", "25%");
  await expect(sheet(page).locator(".ap-sample")).toHaveAttribute("data-stage", "");
  await press(page, "Reset crop");
  await expect(height).toHaveValue("40");
  await expect(sheet(page).getByRole("slider", { name: "Left subject" })).toHaveValue("16");
  // Back where it started, the theme has nothing new to save.
  await expect(sheet(page).locator(".ap-sample")).not.toHaveAttribute("data-stage");
  await expect(sheet(page).getByRole("button", { name: "Done" })).toBeVisible();
  await height.fill("55");
  await press(page, "Save copy");
  await expect(sheet(page)).toHaveCount(0);
  expect(JSON.parse((await saved(page))!)[0].layout).toMatchObject({
    frame: "wings",
    leftFocus: 16,
    rightFocus: 84,
    heightFocus: 55,
  });
});

test("a saved layout frames the chat with the scene choices, survives reload, and Undo takes it away", async ({
  page,
}) => {
  await start(page);
  await press(page, "Scene");
  await choose(page, "Framing", "Right");
  await choose(page, "Composition", "Wide");
  await press(page, "Interface");
  await choose(page, "Headings", "Serif");
  await sheet(page).getByRole("combobox", { name: "Motif" }).selectOption({ label: "Leaf" });
  await choose(page, "Edges", "Etched");
  await choose(page, "Message box", "Artwork");
  const strong = sheet(page).locator(".ap-sample strong");
  await expect(strong).toHaveCSS("font-family", /ui-serif/);
  expect(await strong.evaluate((el) => getComputedStyle(el, "::before").maskImage)).toContain(
    "data:image/svg+xml",
  );
  await press(page, "Save copy");
  await expect(sheet(page)).toHaveCount(0);
  // The framing keeps the theme's own glints, which Light started from.
  expect(JSON.parse((await saved(page))!)[0].layout).toEqual({
    frame: "right",
    shot: "wide",
    effect: "none",
    aura: "glints",
    motion: "slow",
    emblem: "leaf",
    heading: "serif",
    trim: "etched",
    composer: "art",
    leftFocus: 16,
    rightFocus: 84,
    heightFocus: 40,
  });

  await escapeSettings(page);
  const frame = chat(page).locator(".chat-landscape > .scene-frame");
  const check = async () => {
    await expect(frame).toBeVisible();
    await expect(chat(page).locator(".chat-landscape > canvas")).toBeHidden();
    await expect(frame.locator(".scene-side")).toHaveCount(2);
    // The wide crop draws light on water out along the water, more than the close-up does.
    await expect(frame.locator(".scene-left .scene-ground")).toHaveCSS(
      "filter",
      /url\("#scene-water[^"]*-wide"\)/,
    );
    await expect(html(page)).toHaveAttribute("data-scene-frame", "right");
    await expect(html(page)).toHaveAttribute("data-scene-shot", "wide");
    expect(
      await chat(page)
        .locator(".composer-box")
        .evaluate((el) => getComputedStyle(el, "::before").backgroundImage),
    ).toContain('url("data:image/jpeg;base64,');
    await expect(chat(page).locator('.msg[data-role="assistant"] .bubble').last()).toHaveCSS(
      "box-shadow",
      /0px 1px 0px 0px inset/,
    );
    await expect(chat(page).locator(".title-pill-name")).toHaveCSS("font-family", /ui-serif/);
  };
  await check();
  await page.reload();
  await check();

  await appearance(page);
  await adjust(page).click();
  await expect(group(page, "Adjust").getByRole("button", { pressed: true })).toHaveText("Scene");
  await expect(group(page, "Framing").getByRole("button", { pressed: true })).toHaveText("Right");
  await press(page, "Interface");
  expect(await rowNames(page)).not.toContain("Wallpaper");
  await press(page, "Scene");
  await choose(page, "Framing", "Full");
  await press(page, "Save");
  await expect(html(page)).toHaveAttribute("data-scene-frame", "full");
  await page.getByTitle("Undo theme edit").click();
  await expect(html(page)).toHaveAttribute("data-scene-frame", "right");
  expect(JSON.parse((await saved(page))!)[0].layout.frame).toBe("right");
});

test("a message box approved as solid shows no artwork or glow, in the preview and the chat", async ({
  page,
}) => {
  await start(page);
  await press(page, "Scene");
  await choose(page, "Framing", "Left");
  await press(page, "Interface");
  await choose(page, "Message box", "Artwork");
  const before = (locator: Locator, pseudo = "::before") =>
    locator.evaluate((el, which) => getComputedStyle(el, which).content, pseudo);
  const sampleBox = sheet(page).locator(".ap-sample-box");
  await expect(sheet(page).locator(".ap-sample")).not.toHaveAttribute("data-solid");
  expect(await before(sampleBox)).toBe('""');
  // The Solid surface is checked as a solid message box, so it stays one.
  await choose(page, "Surface", "Solid");
  await expect(sheet(page).locator(".ap-sample")).toHaveAttribute("data-solid");
  expect(await before(sampleBox)).toBe("none");
  await press(page, "Save copy");
  await escapeSettings(page);
  const box = chat(page).locator(".composer-box");
  await expect(chat(page).locator(".chat-landscape > .scene-frame")).toBeVisible();
  expect(await before(box)).toBe("none");
  expect(await before(box, "::after")).toBe("none");
  // Back on Glass the artwork shows, until a picture too bright for it makes the box opaque.
  await appearance(page);
  await adjust(page).click();
  await press(page, "Interface");
  await choose(page, "Surface", "Glass");
  await press(page, "Save");
  await escapeSettings(page);
  await expect(chat(page).locator(".chat-landscape")).not.toHaveAttribute("data-solid");
  expect(await before(box)).toBe('""');
  await chat(page)
    .locator(".chat-landscape")
    .evaluate((layer) => layer.setAttribute("data-contrast", "opaque"));
  expect(await before(box)).toBe("none");
  expect(await before(box, "::after")).toBe("none");
});

test.describe("the column beside a framed scene", () => {
  // A 900 px conversation beside the 280 px sidebar.
  test.use(contextFor({ name: "1180", width: 1180, height: 800 }));
  test("narrows for side crops and keeps the full 760 px under Full", async ({ page }) => {
    await start(page);
    await press(page, "Scene");
    await choose(page, "Framing", "Left");
    await press(page, "Save copy");
    await escapeSettings(page);
    const inner = chat(page).locator(".transcript-inner");
    await expect(chat(page).locator(".chat-landscape > .scene-frame")).toBeVisible();
    const measure = () =>
      chat(page).evaluate((conversation) => ({
        width: conversation.clientWidth,
        max: parseFloat(
          getComputedStyle(conversation.querySelector(".transcript-inner")!).maxWidth,
        ),
      }));
    const left = await measure();
    expect(left.width).toBe(900);
    expect(left.max).toBeCloseTo(0.74 * left.width, 0);
    await appearance(page);
    await adjust(page).click();
    await choose(page, "Framing", "Full");
    await press(page, "Save");
    await escapeSettings(page);
    await expect(page.locator("html")).toHaveAttribute("data-scene-frame", "full");
    await expect(inner).toHaveCSS("max-width", "760px");
  });
});

test("the focused message box keeps its ring under Etched and Luminous edges", async ({ page }) => {
  await start(page);
  await press(page, "Scene");
  await choose(page, "Framing", "Left");
  await press(page, "Interface");
  await choose(page, "Edges", "Luminous");
  await press(page, "Save copy");
  await escapeSettings(page);
  const box = chat(page).locator(".composer-box");
  const input = chat(page).locator(".composer-input");
  // Settings, opened with nothing focused, gives focus to the message field as it closes (#3249).
  await expect(input).toBeFocused();
  await expect(box).toHaveCSS("box-shadow", /0px 0px 0px 2px inset/);
  await input.blur();
  await expect(box).toHaveCSS("box-shadow", /0px 2px 23px/);
  await input.focus();
  await expect(box).toHaveCSS("box-shadow", /0px 0px 0px 2px inset/);
});

const PHONE = SIZES.find((size) => size.name === "phone")!;

/** The glow's own fade, run to its end rather than waited for. */
const finishGlow = (page: Page) =>
  page.evaluate(() => {
    for (const animation of document.getAnimations()) {
      const effect = animation.effect as KeyframeEffect | null;
      if (effect?.pseudoElement === "::after" && effect.target?.classList.contains("composer-box"))
        animation.finish();
    }
  });

/** The scene is drawn and encoded once per theme; under heavy throttle that alone takes seconds. */
const DRAWN = { timeout: 30_000 };
/**
 * Save a layout from Scene; `rows` are [row, value] presses, a value for a menu row by its label.
 * A new copy's Light starts at the theme's own (the default theme's Glints in dark): None unless a
 * row names it.
 */
async function saveScene(page: Page, rows: [string, string][], save = "Save copy") {
  await press(page, "Scene");
  if (save === "Save copy" && !rows.some(([row]) => row === "Light"))
    rows = [["Light", "None"], ...rows];
  for (const [row, value] of rows)
    if (row === "Atmosphere")
      await sheet(page).getByRole("combobox", { name: row }).selectOption({ label: value });
    else await choose(page, row, value);
  await press(page, save);
  await expect(sheet(page)).toHaveCount(0);
}
/** What the chat's frame animates: each animation's name, duration and keyframe properties. */
const moving = (page: Page) =>
  chat(page)
    .locator(".scene-frame")
    .evaluate((frame) =>
      frame.getAnimations({ subtree: true }).map((animation) => {
        const effect = animation.effect as KeyframeEffect;
        const target = effect.target as HTMLElement;
        return {
          name: (animation as CSSAnimation).animationName,
          part: target.className || target.parentElement!.className,
          duration: Math.round(Number(effect.getComputedTiming().duration)),
          properties: [
            ...new Set(
              effect
                .getKeyframes()
                .flatMap((frame) =>
                  Object.keys(frame).filter(
                    (key) => !["offset", "computedOffset", "easing", "composite"].includes(key),
                  ),
                ),
            ),
          ].sort(),
        };
      }),
    );
const summary = (list: Awaited<ReturnType<typeof moving>>) => ({
  count: list.length,
  names: [...new Set(list.map((each) => each.name))].sort(),
  properties: [...new Set(list.flatMap((each) => each.properties))].sort(),
});

/** Count in the frame without reading every keyframe while the CPU is slowed. */
const animationCount = (frame: Locator) =>
  frame.evaluate((element) => element.getAnimations({ subtree: true }).length);

/**
 * The CPU slowed `rate` times while `step` runs, and back to full speed after: only the holds and
 * moves a check proves are slowed, never a save, the scene's first draw, Settings or a navigation.
 */
async function slowed<T>(page: Page, rate: number, step: () => Promise<T>): Promise<T> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate });
  try {
    return await step();
  } finally {
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    await cdp.detach();
  }
}

test.describe("light and weather", () => {
  test("rain keeps its own quick period and follows both paces", async ({ page }) => {
    await start(page);
    await saveScene(page, [
      ["Framing", "Full"],
      ["Atmosphere", "Rain"],
    ]);
    await escapeSettings(page);
    const frame = chat(page).locator(".scene-frame");
    await expect(frame).toHaveAttribute("data-moving", "", DRAWN);
    // With no light, the rain is all that moves.
    const rain = async () => {
      const list = await moving(page);
      expect(new Set(list.map((each) => each.name))).toEqual(new Set(["scene-rain"]));
      return list.map((each) => each.duration).sort((a, b) => a - b);
    };
    const gentle = await rain();
    expect(gentle).toHaveLength(24);
    expect(gentle[0]).toBe(1550);
    await appearance(page);
    await adjust(page).click();
    await saveScene(page, [["Motion", "Lively"]], "Save");
    await escapeSettings(page);
    await expect(frame).toHaveAttribute("data-moving", "", DRAWN);
    const lively = await rain();
    expect(Math.max(...lively)).toBeLessThan(Math.min(...gentle));
    // Half as long at Lively, to the millisecond each duration is rounded to.
    lively.forEach((duration, i) =>
      expect(Math.abs(duration - gentle[i]! / 2)).toBeLessThanOrEqual(1),
    );
  });

  test("a batched visibility update keeps a visible frame moving", async ({ page }) => {
    // Keep each observer's callback, so one batch of entries can be handed to it as a browser
    // may: the frame moved off screen and back between two deliveries.
    await page.addInitScript(() => {
      const Original = window.IntersectionObserver;
      const kept: { callback: IntersectionObserverCallback; targets: Element[] }[] = [];
      Object.assign(window, { keptObservers: kept });
      window.IntersectionObserver = class extends Original {
        constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
          super(callback, options);
          const record = { callback, targets: [] as Element[] };
          kept.push(record);
          const observe = this.observe.bind(this);
          this.observe = (target: Element) => {
            record.targets.push(target);
            observe(target);
          };
        }
      };
    });
    await start(page);
    await saveScene(page, [
      ["Framing", "Left"],
      ["Atmosphere", "Snow"],
      ["Light", "Warm"],
    ]);
    await escapeSettings(page);
    const frame = chat(page).locator(".scene-frame");
    await expect(frame).toHaveAttribute("data-moving", "", DRAWN);
    expect(await animationCount(frame)).toBe(26);
    await frame.evaluate((target) => {
      const kept = (
        window as unknown as {
          keptObservers: { callback: IntersectionObserverCallback; targets: Element[] }[];
        }
      ).keptObservers.filter((each) => each.targets.includes(target));
      for (const { callback } of kept)
        callback(
          [false, true].map(
            (isIntersecting) =>
              ({ isIntersecting, target }) as unknown as IntersectionObserverEntry,
          ),
          {} as IntersectionObserver,
        );
    });
    await expect(frame).toHaveAttribute("data-moving", "");
    expect(await animationCount(frame)).toBe(26);
  });

  for (const rate of [6, 30])
    test(`move only on transform and opacity at the chosen pace, and Off holds them still, at ${rate}x`, async ({
      page,
    }) => {
      // Drawing the scene itself takes many seconds at 30x.
      if (rate === 30) test.slow();
      const frame = chat(page).locator(".scene-frame");
      /** The saved scene's pace, kept with the rest of what was saved, and on the page. */
      const paced = async (motion: string, mark: string) => {
        expect(JSON.parse((await saved(page))!)[0].layout).toMatchObject({
          frame: "left",
          effect: "snow",
          aura: "lantern",
          motion,
        });
        await expect(html(page)).toHaveAttribute("data-scene-motion", mark);
      };
      /** The two breaths' durations, read under the slowed CPU with the scene drawn and moving. */
      const breaths = (list: Awaited<ReturnType<typeof moving>>) =>
        list.filter((each) => each.name === "scene-breathe").map((each) => each.duration);
      // The saves and Settings run at full speed; only the scene drawn and moving is slowed.
      await start(page);
      await saveScene(page, [
        ["Framing", "Left"],
        ["Atmosphere", "Snow"],
        ["Light", "Warm"],
      ]);
      await escapeSettings(page);
      await paced("slow", "slow");
      await slowed(page, rate, async () => {
        await expect(frame).toHaveAttribute("data-moving", "", DRAWN);
        await expect(frame.locator(".scene-weather i")).toHaveCount(24);
        const gentle = await moving(page);
        expect(summary(gentle)).toEqual({
          count: 26,
          names: ["scene-breathe", "scene-fall"],
          properties: ["opacity", "transform"],
        });
        // Gentle is an eight-second breath; each flake keeps its own pace around it.
        expect(breaths(gentle)).toEqual([8000, 8000]);
        const flakes = gentle
          .filter((each) => each.name === "scene-fall")
          .map((each) => each.duration);
        expect(Math.min(...flakes)).toBe(8000);
        expect(Math.max(...flakes)).toBe(14720);
      });

      await appearance(page);
      await adjust(page).click();
      await saveScene(page, [["Motion", "Lively"]], "Save");
      await escapeSettings(page);
      await paced("lively", "lively");
      await slowed(page, rate, async () => {
        await expect(frame).toHaveAttribute("data-moving", "", DRAWN);
        expect(breaths(await moving(page))).toEqual([4000, 4000]);
      });

      await appearance(page);
      await adjust(page).click();
      await saveScene(page, [["Motion", "Off"]], "Save");
      await escapeSettings(page);
      await paced("still", "still");
      await slowed(page, rate, async () => {
        await expect(frame).toHaveAttribute("data-moving", "", DRAWN);
        expect(await animationCount(frame)).toBe(0);
        await expect(frame.locator(".scene-left .scene-light")).toBeVisible();
      });
    });

  for (const rate of [6, 30])
    test(`pause off screen, in a hidden window and under Reduce Motion, at ${rate}x`, async ({
      page,
    }) => {
      // Drawing the scene itself takes many seconds at 30x.
      if (rate === 30) test.slow();
      // The save and Settings run at full speed; only the holds and moves are slowed.
      await start(page);
      await saveScene(page, [
        ["Framing", "Right"],
        ["Atmosphere", "Embers"],
        ["Light", "Aurora"],
      ]);
      const frame = chat(page).locator(".scene-frame");
      // Settings covers the chat: nothing of the frame moves while it is out of view.
      await slowed(page, rate, () =>
        expect(chat(page).locator(".scene-frame[data-moving]")).toHaveCount(0),
      );
      await escapeSettings(page);
      await slowed(page, rate, async () => {
        await expect(frame).toHaveAttribute("data-moving", "", DRAWN);
        expect(await animationCount(frame)).toBe(26);

        await page.evaluate(() => {
          Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
          document.dispatchEvent(new Event("visibilitychange"));
        });
        await expect(frame).not.toHaveAttribute("data-moving");
        expect(await animationCount(frame)).toBe(0);
        await page.evaluate(() => {
          Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
          document.dispatchEvent(new Event("visibilitychange"));
        });
        await expect(frame).toHaveAttribute("data-moving", "", DRAWN);
        expect(await animationCount(frame)).toBe(26);

        await page.emulateMedia({ reducedMotion: "reduce" });
        await expect(frame).toHaveAttribute("data-moving", "", DRAWN);
        expect(await animationCount(frame)).toBe(0);
        await expect(frame.locator(".scene-right .scene-light")).toBeVisible();
        await page.emulateMedia({ reducedMotion: "no-preference", contrast: "more" });
        await expect(frame).toBeHidden();
      });
    });

  // Read the flag and animations together. A paused flake still counts in the total.
  const snowState = (frame: Locator) =>
    frame.evaluateAll((frames) => {
      if (frames.length !== 1) return { frames: frames.length };
      const element = frames[0]!;
      const animations = element.getAnimations({ subtree: true });
      const runningSnow = animations.filter(
        (animation) =>
          animation instanceof CSSAnimation &&
          animation.animationName === "scene-fall" &&
          animation.playState === "running" &&
          animation.effect instanceof KeyframeEffect &&
          animation.effect.target?.matches('[data-scene-effect="snow"] .scene-weather i'),
      ).length;
      return { moving: element.getAttribute("data-moving"), total: animations.length, runningSnow };
    });

  /**
   * Waits, in the page and with no limit but the test's own, until the chat's one frame is moving
   * with its 24 flakes all running, or held with none: under a slowed CPU one read of it can take
   * longer than an assertion's own limit while the scene stops or starts again. The frame is found
   * afresh at each look, as a locator finds it. Then it is read once, exactly.
   */
  const snowSettles = async (frame: Locator, moving: boolean) => {
    await frame.page().waitForFunction((moving) => {
      const frames = document.querySelectorAll(".conversation .scene-frame");
      if (frames.length !== 1) return false;
      const element = frames[0]!;
      const animations = element.getAnimations({ subtree: true });
      if (!moving) return !element.hasAttribute("data-moving") && animations.length === 0;
      return (
        element.getAttribute("data-moving") === "" &&
        animations.length === 24 &&
        animations.every((animation) => animation.playState === "running")
      );
    }, moving);
    expect(await snowState(frame)).toEqual(
      moving
        ? { moving: "", total: 24, runningSnow: 24 }
        : { moving: null, total: 0, runningSnow: 0 },
    );
  };
  // The flag is part of the state waited for and read: held, it is gone; moving, it is there.
  const snowHeld = (frame: Locator) => snowSettles(frame, false);
  const snowMoving = (frame: Locator) => snowSettles(frame, true);

  /** A saved scene with snow, drawn and moving behind the chat of `scene`. */
  const snowing = async (page: Page, scene = "") => {
    await start(page);
    await saveScene(page, [
      ["Framing", "Left"],
      ["Atmosphere", "Snow"],
    ]);
    await escapeSettings(page);
    if (scene)
      await page.goto(
        `/?scene=${scene}&${OTTO_DISK}&panel=closed&access=admin&engine=on&designer=on&theme=dark`,
      );
    const frame = chat(page).locator(".scene-frame");
    await snowMoving(frame);
    return frame;
  };

  for (const rate of [6, 30]) {
    test(`#3353: hold while a file in the whole window covers the chat, and move again after, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      // Wide enough that the chat keeps room beside its column with the file's pane open beside it:
      // at 1440 that pane leaves a 580 px chat, where nothing has room and the scene holds.
      await page.setViewportSize({ width: 1920, height: 1080 });
      // A file shown in the whole window, over the same chat and its scene.
      const frame = await snowing(page, "artifact-pane");
      await page.locator(".bot-file-open").first().click();
      const reader = page.getByTestId("artifact-reader");
      await reader.getByRole("button", { name: "Show in the whole window" }).click();
      await expect(page.locator(".shell")).toHaveAttribute("data-wide", "true");
      await slowed(page, rate, () => snowHeld(frame));
      await page.keyboard.press("Escape");
      await expect(page.locator(".shell")).not.toHaveAttribute("data-wide", "true");
      await slowed(page, rate, () => snowMoving(frame));
    });

    test(`#3353: hold while Settings covers the chat, and move again after, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      const frame = await snowing(page);
      // Settings over the chat: held while it stands there, moving again once it closes.
      await appearance(page);
      await expect(page.locator(".main-pane")).toHaveAttribute("data-settings", "true");
      await slowed(page, rate, () => snowHeld(frame));
      await escapeSettings(page);
      await slowed(page, rate, () => snowMoving(frame));
    });
  }

  // Light and weather are masked to the room beside the column: none under the column, the message
  // box or the header's controls. Read from the boxes and the mask's own edge, in one evaluation.
  const besideTheColumn = (page: Page) =>
    chat(page).evaluate((conversation) => {
      const box = (selector: string) =>
        conversation.querySelector(selector)!.getBoundingClientRect();
      const frame = box(".scene-frame");
      const sides = [...conversation.querySelectorAll(".scene-motion")].map((motion) =>
        getComputedStyle(motion),
      );
      const clear = parseFloat(sides[0]!.getPropertyValue("--scene-clear"));
      const top = parseFloat(sides[0]!.getPropertyValue("--scene-top"));
      const text = [".transcript-inner", ".composer-inner", ".title-pill"].map(box);
      const controls = [...conversation.querySelectorAll(".conversation-header button")]
        .map((button) => button.getBoundingClientRect())
        .filter((control) => control.width > 0);
      return {
        width: Math.round(frame.width),
        clear: Math.round(clear),
        // Each side's mask ends at that edge, measured from its own side of the chat.
        edges: sides.map((side) => side.maskImage.includes(`rgba(0, 0, 0, 0) ${clear}px`)),
        room: [
          Math.round(Math.min(...text.map((each) => each.left)) - frame.left),
          Math.round(frame.right - Math.max(...text.map((each) => each.right))),
        ],
        textClear: text.every(
          (each) => each.left >= frame.left + clear && each.right <= frame.right - clear,
        ),
        controlsClear:
          controls.length > 0 && controls.every((each) => each.bottom <= frame.top + top),
      };
    });
  /**
   * Snow and Glints saved on side crops, drawn, and moving where they have room. Lively makes them
   * a layout: on the default theme's dark side, which glints already, Atmosphere and Light alone
   * would change only its own.
   */
  const lit = async (page: Page, moving = true) => {
    await start(page);
    await saveScene(page, [
      ["Atmosphere", "Snow"],
      ["Light", "Glints"],
      ["Motion", "Lively"],
    ]);
    await escapeSettings(page);
    const frame = chat(page).locator(".scene-frame");
    if (moving) await expect(frame).toHaveAttribute("data-moving", "", DRAWN);
    else {
      await expect(frame.locator(".scene-left .scene-motion")).toBeAttached(DRAWN);
      await expect(frame).not.toHaveAttribute("data-moving");
      expect(await animationCount(frame)).toBe(0);
    }
    return frame;
  };

  for (const [size, clear, room] of [
    // A 1160 px chat beside the 280 px sidebar: 200 px each side of the 760 px column.
    [SIZES.find((each) => each.name === "1440")!, 175, 200],
    // A 552 px chat around a 500 px column: 26 px each side, too little to show anything, so
    // nothing runs either.
    [SIZES.find((each) => each.name === "800")!, 1, 26],
  ] as const)
    test.describe(`at ${size.name}`, () => {
      test.use(contextFor(size));
      test("#3445: moves only beside the column, the message box and the header's controls", async ({
        page,
      }) => {
        await lit(page, clear > 24);
        const shape = await besideTheColumn(page);
        expect(shape).toMatchObject({
          clear,
          edges: [true, true],
          room: [room, room],
          textClear: true,
          controlsClear: true,
        });
        // Nothing is drawn nearer the column than 25 px (16 beside a classic scrollbar, which
        // moves the column), and with less than the 24 px feather beyond that, nothing at all.
        expect(shape.clear).toBe(room - 25);
      });
    });

  for (const rate of [6, 30])
    test.describe(`following the chat at ${rate}x`, () => {
      test.use(contextFor(SIZES.find((each) => each.name === "1440")!));
      test(`#3445: the mask follows the sidebar, the work pane and the window`, async ({
        page,
      }) => {
        if (rate === 30) test.slow();
        const frame = await lit(page);
        // Each change: wait in the page, with no limit but the test's own, for the chat to reach
        // its new width and keep it for a frame (the sidebar's fold eases), then read the mask
        // against the column's own boxes once, exactly.
        const follows = (least: number, most: number) =>
          slowed(page, rate, async () => {
            await page.waitForFunction(
              ([least, most]) =>
                new Promise<boolean>((resolve) => {
                  const width = () =>
                    document.querySelector(".conversation .scene-frame")?.getBoundingClientRect()
                      .width ?? 0;
                  const before = width();
                  requestAnimationFrame(() =>
                    requestAnimationFrame(() => {
                      const after = width();
                      resolve(after === before && after >= least && after <= most);
                    }),
                  );
                }),
              [least, most] as const,
            );
            const shape = await besideTheColumn(page);
            expect({
              edges: shape.edges,
              textClear: shape.textClear,
              controlsClear: shape.controlsClear,
              even: shape.room[0] === shape.room[1],
              clear: shape.clear,
            }).toEqual({
              edges: [true, true],
              textClear: true,
              controlsClear: true,
              even: true,
              clear: Math.max(0, shape.room[0]! - 25),
            });
          });
        await follows(1160, 1160);
        await page.keyboard.press("ControlOrMeta+B");
        await follows(1161, 1440);
        await page.getByRole("button", { name: "Show work panel" }).click();
        await follows(1, 1159);
        await page.setViewportSize({ width: 1100, height: 800 });
        await follows(1, 999);
        await slowed(page, rate, async () => {
          await page.waitForFunction(() => {
            const element = document.querySelector(".conversation .scene-frame");
            const animations = element?.getAnimations({ subtree: true }) ?? [];
            return (
              element?.getAttribute("data-moving") === "" &&
              animations.length === 26 &&
              animations.every((animation) => animation.playState === "running")
            );
          });
          expect(await animationCount(frame)).toBe(26);
        });
      });
    });

  // What light and weather really paint, from pixels: under reduced motion they stand still, so one
  // capture with the moving layer shown and one with it hidden differ only by what it paints.
  // Counted, as pixels where any channel differs by 10 or more, in the outer 15% of each side
  // (leaving out a 12 px rim) and over each text surface or control, where it must paint nothing.
  // Each side crop's own pieces of the picture are hidden in both captures, and the pixel columns
  // within 3 px of a side crop's edge are left out over the text: the crop's layer is drawn again
  // when the moving layer inside it is hidden, and its first columns with it. The moving layer's
  // mask ends at least 16 px before the text, so anything it painted under text would show across
  // the text between the column's start and the crop's edge, 13 px or more.
  type Area = { x: number; y: number; width: number; height: number };
  const paintOf = async (page: Page, area: Locator, covered: string[]) => {
    const box = (await area.boundingBox())!;
    const plain = await page.addStyleTag({
      content: ".scene-side > :not(.scene-motion) { visibility: hidden }",
    });
    const shown = await area.screenshot();
    const hide = await page.addStyleTag({ content: ".scene-motion { visibility: hidden }" });
    const hidden = await area.screenshot();
    await hide.evaluate((tag) => (tag as HTMLStyleElement).remove());
    await plain.evaluate((tag) => (tag as HTMLStyleElement).remove());
    const split = await area.evaluate((element) =>
      [...element.querySelectorAll(".scene-side")].flatMap((side) => {
        const { left, right } = side.getBoundingClientRect();
        return [left, right];
      }),
    );
    const edgeColumns = split.flatMap((x) => {
      const at = Math.round(x - box.x);
      return [-3, -2, -1, 0, 1, 2, 3].map((step) => at + step);
    });
    const under = await page.evaluate(
      (covered) =>
        covered
          .flatMap((selector) => [...document.querySelectorAll(selector)])
          .map((each) => each.getBoundingClientRect())
          .filter((each) => each.width > 0 && each.height > 0)
          .map((each) => ({ x: each.x, y: each.y, width: each.width, height: each.height })),
      covered,
    );
    const inside = (each: Area): Area => {
      const x = Math.max(0, Math.floor(each.x - box.x));
      const y = Math.max(0, Math.floor(each.y - box.y));
      return {
        x,
        y,
        width: Math.min(Math.ceil(box.width), Math.ceil(each.x - box.x + each.width)) - x,
        height: Math.min(Math.ceil(box.height), Math.ceil(each.y - box.y + each.height)) - y,
      };
    };
    const strip = Math.round(box.width * 0.15);
    const height = Math.floor(box.height) - 24;
    const regions = [
      { x: 12, y: 12, width: strip - 12, height },
      { x: Math.floor(box.width) - strip, y: 12, width: strip - 12, height },
      ...under.map(inside).filter((each) => each.width > 0 && each.height > 0),
    ];
    const counts = await page.evaluate(
      async ([shown, hidden, regions, edgeColumns]) => {
        const read = async (png: string) => {
          const bytes = Uint8Array.from(atob(png), (char) => char.charCodeAt(0));
          const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
          const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
          const context = canvas.getContext("2d")!;
          context.drawImage(bitmap, 0, 0);
          return context.getImageData(0, 0, bitmap.width, bitmap.height);
        };
        const [a, b] = [await read(shown), await read(hidden)];
        return regions.map(({ x, y, width, height }, index) => {
          let count = 0;
          for (let row = y; row < y + height; row++)
            for (let column = x; column < x + width; column++) {
              if (index > 1 && edgeColumns.includes(column)) continue;
              const i = (row * a.width + column) * 4;
              if (
                Math.abs(a.data[i]! - b.data[i]!) >= 10 ||
                Math.abs(a.data[i + 1]! - b.data[i + 1]!) >= 10 ||
                Math.abs(a.data[i + 2]! - b.data[i + 2]!) >= 10
              )
                count++;
            }
          return count;
        });
      },
      [shown.toString("base64"), hidden.toString("base64"), regions, edgeColumns] as const,
    );
    return { left: counts[0]!, right: counts[1]!, under: counts.slice(2) };
  };
  /** Waits in the page for the layer the page is marked with to stand drawn in `frame`. */
  const standing = (page: Page, frame: string, effect: string, aura: string) =>
    page.waitForFunction(
      ([frame, effect, aura]) => {
        const root = document.documentElement.dataset;
        const element = document.querySelector(frame);
        return (
          root.sceneEffect === effect &&
          root.sceneAura === aura &&
          !!element?.querySelector(".scene-motion") &&
          element.getAnimations({ subtree: true }).length === 0
        );
      },
      [frame, effect, aura] as const,
    );
  const SAMPLE_TEXT = [
    ".ap-sample strong",
    ".ap-sample-reply",
    ".ap-sample-sent",
    ".ap-sample-box",
  ];
  const EACH: [row: "Light" | "Atmosphere", label: string, effect: string, aura: string][] = [
    ["Light", "Warm", "none", "lantern"],
    ["Light", "Aurora", "none", "northern"],
    ["Light", "Glints", "none", "glints"],
    ["Atmosphere", "Pollen", "pollen", "none"],
    ["Atmosphere", "Embers", "embers", "none"],
    ["Atmosphere", "Stars", "stars", "none"],
    ["Atmosphere", "Snow", "snow", "none"],
    ["Atmosphere", "Petals", "petals", "none"],
    ["Atmosphere", "Rain", "rain", "none"],
  ];

  for (const size of [SIZES.find((each) => each.name === "1440")!, PHONE])
    for (const rate of [6, 30])
      test.describe(`painted in Adjust's preview at ${size.name}, ${rate}x`, () => {
        test.use({ ...contextFor(size), reducedMotion: "reduce" });
        test("#3522: a side's own light and weather paint beside the preview text over the whole picture", async ({
          page,
        }) => {
          if (rate === 30) test.slow();
          await start(page);
          await press(page, "Scene");
          const sample = sheet(page).locator(".ap-sample");
          await slowed(page, rate, async () => {
            // Try a different light, then weather alone, on a side that starts with Glints.
            await choose(page, "Light", "Warm");
            for (const [effect, aura] of [
              ["none", "lantern"],
              ["snow", "none"],
            ] as const) {
              if (effect === "snow") {
                await choose(page, "Light", "None");
                await atmosphere(page).selectOption({ label: "Snow" });
              }
              await expect(sample.locator(".scene-motion")).toHaveCount(2);
              await standing(page, ".ap-sample .scene-frame", effect, aura);
              await expect(sample.locator(".chat-landscape > canvas")).toBeVisible();
              await expect(html(page)).not.toHaveAttribute("data-scene-frame", /.*/);
              const paint = await paintOf(page, sample, [...SAMPLE_TEXT, ".ap-sample-bot"]);
              expect(paint.left).toBeGreaterThan(0);
              expect(paint.right).toBeGreaterThan(0);
              expect(paint.under).toEqual([0, 0, 0, 0]);
            }
          });
        });

        test(`#3445: each light and each weather paints beside the sample's column, never under its text`, async ({
          page,
        }) => {
          test.slow();
          await start(page);
          await press(page, "Scene");
          // From none: the default theme's Light starts at its own Glints. Lively frames the preview
          // throughout, so a row back at its starting value is still a layout; under reduced
          // motion it changes nothing drawn.
          await choose(page, "Motion", "Lively");
          await choose(page, "Light", "None");
          const sample = sheet(page).locator(".ap-sample");
          for (const [row, label, effect, aura] of EACH) {
            if (row === "Atmosphere")
              await sheet(page).getByRole("combobox", { name: row }).selectOption({ label });
            else await choose(page, row, label);
            const paint = await slowed(page, rate, async () => {
              await standing(page, ".ap-sample .scene-frame", effect, aura);
              return paintOf(page, sample, SAMPLE_TEXT);
            });
            expect({
              label,
              left: paint.left > 0,
              right: paint.right > 0,
              under: paint.under,
            }).toEqual({
              label,
              left: true,
              right: true,
              under: [0, 0, 0, 0],
            });
            if (row === "Atmosphere")
              await sheet(page)
                .getByRole("combobox", { name: row })
                .selectOption({ label: "None" });
            else await choose(page, row, "None");
          }
        });
      });

  for (const rate of [6, 30])
    test.describe(`painted in the chat at 1440, ${rate}x`, () => {
      test.use({
        ...contextFor(SIZES.find((each) => each.name === "1440")!),
        reducedMotion: "reduce",
      });
      test(`#3445: snow and glints paint beside the column, never under its text or the header's controls`, async ({
        page,
      }) => {
        if (rate === 30) test.slow();
        await start(page);
        // Lively makes it a layout on side crops; Atmosphere and Light alone would change only the
        // default theme's own glints.
        await saveScene(page, [
          ["Atmosphere", "Snow"],
          ["Light", "Glints"],
          ["Motion", "Lively"],
        ]);
        await escapeSettings(page);
        const frame = chat(page).locator(".scene-frame");
        const covered = [
          ".transcript-inner .bubble",
          ".transcript-inner .msg",
          ".composer-inner",
          ".conversation-header button",
        ];
        const paint = await slowed(page, rate, async () => {
          await standing(page, ".conversation .scene-frame", "snow", "glints");
          await expect(frame).toHaveAttribute("data-moving", "");
          return paintOf(page, chat(page).locator(".chat-landscape"), covered);
        });
        expect(paint.left).toBeGreaterThan(0);
        expect(paint.right).toBeGreaterThan(0);
        expect(paint.under.length).toBeGreaterThan(3);
        expect(paint.under.every((count) => count === 0)).toBe(true);
      });
    });

  // The gallery's own light and weather: no layout, today's full picture, and only the moving layer
  // drawn beside the column by the same mask. What each theme moves, in dark and in light.
  const GALLERY: [name: string, dark: [string, string] | null, light: [string, string] | null][] = [
    ["Clawtrate", ["none", "glints"], ["none", "glints"]],
    ["Sundown", null, null],
    ["Iris", ["stars", "none"], null],
    ["Ocean", ["snow", "none"], null],
    ["Grove", ["pollen", "none"], ["pollen", "none"]],
    ["Ember", ["embers", "none"], ["embers", "none"]],
    ["Downtown", ["rain", "none"], null],
    ["Blossom", ["petals", "none"], ["petals", "none"]],
    ["Moonrise", ["stars", "none"], null],
    ["Lagoon", ["none", "glints"], ["none", "glints"]],
    ["Solstice", ["snow", "none"], null],
    ["Graphite", null, null],
    ["Orchid", ["petals", "none"], ["petals", "none"]],
    ["Afterglow", ["none", "glints"], ["none", "glints"]],
  ];
  /** A gallery theme in use, chosen in Settings › Appearance, with the chat shown again. */
  const useTheme = async (page: Page, name: string) => {
    await appearance(page);
    const button = page.getByRole("button", { name: `Use ${name}`, exact: true });
    await button.scrollIntoViewIfNeeded();
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await escapeSettings(page);
  };
  /** Ocean's own snow, with no layout, moving beside the chat. */
  const oceanSnowing = async (page: Page) => {
    await openFixture(page, scene, "dark");
    await useTheme(page, "Ocean");
    await expect(html(page)).toHaveAttribute("data-scene-alive", "");
    await expect(html(page)).not.toHaveAttribute("data-scene-frame", /.*/);
    const frame = chat(page).locator(".scene-frame");
    await snowMoving(frame);
    return frame;
  };

  for (const mode of ["dark", "light"] as const)
    for (const rate of [6, 30])
      test.describe(`the gallery's own, painted in the chat at 1440, ${rate}x`, () => {
        test.use({
          ...contextFor(
            SIZES.find((each) => each.name === "1440")!,
            mode,
          ),
          reducedMotion: "reduce",
        });
        test(`#3494: each gallery theme's light or weather paints beside the column over its full picture, never under its text, ${mode}`, async ({
          page,
        }) => {
          test.setTimeout(rate === 30 ? 360_000 : 180_000);
          await openFixture(page, scene, mode);
          const covered = [
            ".transcript-inner .bubble",
            ".transcript-inner .msg",
            ".composer-inner",
            ".conversation-header button",
          ];
          for (const [name, dark, light] of GALLERY) {
            const alive = mode === "dark" ? dark : light;
            await useTheme(page, name);
            await expect(html(page)).toHaveAttribute("data-palette", name.toLowerCase());
            if (!alive) {
              // Still: no mark, no frame drawn, and today's full picture.
              await expect(html(page)).not.toHaveAttribute("data-scene-alive", /.*/);
              await expect(html(page)).not.toHaveAttribute("data-scene-effect", /.*/);
              await expect(chat(page).locator(".chat-landscape > canvas")).toBeVisible();
              await expect(chat(page).locator(".scene-frame")).toBeHidden();
              continue;
            }
            const [effect, aura] = alive;
            const paint = await slowed(page, rate, async () => {
              // The new theme's picture is drawn once its frame stands again over it.
              await standing(
                page,
                ".conversation .chat-landscape:has(> canvas) > .scene-frame",
                effect,
                aura,
              );
              await expect(html(page)).toHaveAttribute("data-scene-alive", "");
              await expect(html(page)).toHaveAttribute("data-scene-motion", "slow");
              await expect(html(page)).not.toHaveAttribute("data-scene-frame", /.*/);
              // Today's full picture stays as it is under it.
              await expect(chat(page).locator(".chat-landscape > canvas")).toBeVisible();
              return paintOf(page, chat(page).locator(".chat-landscape"), covered);
            });
            expect({ name, left: paint.left > 0, right: paint.right > 0 }).toEqual({
              name,
              left: true,
              right: true,
            });
            expect(paint.under.length).toBeGreaterThan(3);
            expect({ name, under: paint.under.every((count) => count === 0) }).toEqual({
              name,
              under: true,
            });
          }
        });
      });

  for (const rate of [6, 30]) {
    test(`#3494: a gallery theme's weather holds with no room beside the column, and moves again with room, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      const frame = await oceanSnowing(page);
      // A 720 px chat: the 760 px column fills it, so nothing has room.
      await page.setViewportSize({ width: 1000, height: 900 });
      await slowed(page, rate, () => snowHeld(frame));
      await page.setViewportSize({ width: 1440, height: 900 });
      await slowed(page, rate, () => snowMoving(frame));
      // An 820 px chat beside the sidebar has none either; with the sidebar folded it has room.
      await page.setViewportSize({ width: 1100, height: 900 });
      await slowed(page, rate, () => snowHeld(frame));
      await page.keyboard.press("ControlOrMeta+B");
      await slowed(page, rate, () => snowMoving(frame));
      await page.keyboard.press("ControlOrMeta+B");
      await slowed(page, rate, () => snowHeld(frame));
    });

    test(`#3494: a saved theme's weather holds with no room beside its narrowed column too, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      await page.setViewportSize({ width: 800, height: 700 });
      await start(page);
      await saveScene(page, [
        ["Framing", "Left"],
        ["Atmosphere", "Snow"],
      ]);
      await escapeSettings(page);
      const frame = chat(page).locator(".scene-frame");
      // A 552 px chat around its 500 px column: the edge's fade alone, so it holds.
      await slowed(page, rate, () => snowHeld(frame));
      // The sidebar folded: a 728 px chat, room beside the column.
      await page.keyboard.press("ControlOrMeta+B");
      await slowed(page, rate, () => snowMoving(frame));
      await page.keyboard.press("ControlOrMeta+B");
      await slowed(page, rate, () => snowHeld(frame));
    });

    test(`#3494: a gallery theme's weather holds in Low Power Mode and when the Mac runs hot, and moves again after, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      const frame = await oceanSnowing(page);
      const host = (name: "clawtrateLowPower" | "clawtrateThermal", value: unknown) =>
        page.evaluate(
          ([name, value]) =>
            (window as unknown as Record<string, (v: unknown) => void>)[name as string]!(value),
          [name, value] as const,
        );
      await slowed(page, rate, async () => {
        await host("clawtrateLowPower", true);
        await snowHeld(frame);
        await host("clawtrateLowPower", false);
        await snowMoving(frame);
        await host("clawtrateThermal", "serious");
        await snowHeld(frame);
        await host("clawtrateThermal", "nominal");
        await snowMoving(frame);
      });
    });

    test(`#3494: a gallery theme's weather holds while Settings covers the chat, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      const frame = await oceanSnowing(page);
      await appearance(page);
      await expect(page.locator(".main-pane")).toHaveAttribute("data-settings", "true");
      await slowed(page, rate, () => snowHeld(frame));
      await escapeSettings(page);
      await slowed(page, rate, () => snowMoving(frame));
    });
  }

  /** Adjust open on `name` in `mode`, on its Scene tab. */
  const adjustOn = async (page: Page, name: string, mode: Theme = "dark") => {
    await openFixture(page, scene, mode);
    await useTheme(page, name);
    await appearance(page);
    await adjust(page).click();
    await expect(sheet(page)).toBeVisible();
    await press(page, "Scene");
  };
  const atmosphere = (page: Page) => sheet(page).getByRole("combobox", { name: "Atmosphere" });
  const light = (page: Page) => group(page, "Light").getByRole("button", { pressed: true });
  const storedLayout = async (page: Page) =>
    (JSON.parse((await saved(page)) ?? "[]") as { layout?: Record<string, unknown> }[])[0]
      ?.layout ?? null;

  test("#3494: Adjust's Scene tab starts from the theme's own weather, and a framing keeps it in the copy", async ({
    page,
  }) => {
    await adjustOn(page, "Ocean");
    await expect(atmosphere(page)).toHaveValue("snow");
    await expect(light(page)).toHaveText("None");
    // Shown, not yet chosen: nothing frames the preview.
    await expect(sheet(page).locator(".ap-sample")).not.toHaveAttribute("data-stage");
    await choose(page, "Framing", "Left");
    const sample = sheet(page).locator(".ap-sample");
    await expect(sample).toHaveAttribute("data-stage", "");
    await expect(html(page)).toHaveAttribute("data-scene-frame", "left");
    await expect(html(page)).toHaveAttribute("data-scene-effect", "snow");
    await expect(sample.locator(".scene-left .scene-weather")).toBeVisible();
    await press(page, "Save copy");
    await expect(sheet(page)).toHaveCount(0);
    expect(await storedLayout(page)).toMatchObject({ frame: "left", effect: "snow", aura: "none" });
    await escapeSettings(page);
    // The copy's own layout snows: no gallery mark any more.
    await expect(html(page)).not.toHaveAttribute("data-scene-alive", /.*/);
    await snowMoving(chat(page).locator(".scene-frame"));
  });

  test("#3494: Adjust's Scene tab starts at the theme's glints, and at None on a side where it is still", async ({
    page,
  }) => {
    await adjustOn(page, "Clawtrate");
    await expect(light(page)).toHaveText("Glints");
    await expect(atmosphere(page)).toHaveValue("none");
    await press(page, "Cancel");
    await escapeSettings(page);
    for (const name of ["Ocean", "Downtown"]) {
      await adjustOn(page, name, "light");
      await expect(atmosphere(page)).toHaveValue("none");
      await expect(light(page)).toHaveText("None");
      await press(page, "Cancel");
      await escapeSettings(page);
    }
  });

  test("#3519: a copy saved without a Scene choice keeps its snow over its full picture, with no layout", async ({
    page,
  }) => {
    await adjustOn(page, "Ocean");
    await expect(atmosphere(page)).toHaveValue("snow");
    // Looked at, nothing chosen: only the typeface changes.
    await press(page, "Interface");
    await choose(page, "Typeface", "Mono");
    await press(page, "Save copy");
    await expect(sheet(page)).toHaveCount(0);
    const record = (JSON.parse((await saved(page))!) as Record<string, unknown>[])[0]!;
    expect(record).not.toHaveProperty("layout");
    expect(record.alive).toEqual({ dark: { effect: "snow", aura: "none" } });
    await escapeSettings(page);
    await expect(html(page)).toHaveAttribute("data-palette", record.id as string);
    await wholeAndSnowing(page);
    await snowMoving(chat(page).locator(".scene-frame"));
  });

  test("#3494: None chosen in Adjust's Scene tab is kept in the copy", async ({ page }) => {
    await adjustOn(page, "Ocean");
    await expect(atmosphere(page)).toHaveValue("snow");
    await atmosphere(page).selectOption({ label: "None" });
    await choose(page, "Framing", "Left");
    await press(page, "Save copy");
    await expect(sheet(page)).toHaveCount(0);
    expect(await storedLayout(page)).toMatchObject({ frame: "left", effect: "none", aura: "none" });
    await escapeSettings(page);
    const frame = chat(page).locator(".scene-frame");
    await expect(html(page)).toHaveAttribute("data-scene-effect", "none");
    await expect(frame.locator(".scene-left .scene-weather")).toBeHidden();
    expect(await animationCount(frame)).toBe(0);
  });

  /**
   * Adjust open on gallery theme `name` in `mode`, on its Scene tab. The page's clock is installed
   * and paused before the page loads, so nothing of the page's own runs on a timer before a check:
   * light and weather are CSS animations and run on their own.
   */
  const adjustPaused = async (page: Page, name: string, mode: Theme = "dark") => {
    await page.clock.install({ time: NOW });
    await page.clock.pauseAt(new Date(NOW.getTime() + 1_000));
    await page.goto(`/?${scene}&theme=${mode}`);
    await page.locator(".app").waitFor();
    await framesUntilDrawn(page);
    await useTheme(page, name);
    await framesUntilDrawn(page);
    await appearance(page);
    await adjust(page).click();
    await expect(sheet(page)).toBeVisible();
    await opened(sheet(page));
    await press(page, "Scene");
  };
  /**
   * The paused clock stepped a frame at a time until the chat's picture is drawn: it draws two
   * frames after the chat is shown.
   */
  const framesUntilDrawn = async (page: Page) => {
    const drawing = chat(page).locator(".chat-landscape > canvas");
    for (let step = 0; step < 60 && (await drawing.count()) === 0; step++)
      await page.clock.runFor(16);
    await expect(drawing).toBeAttached();
  };
  /** Waits until the chat's one frame has its light or weather running. */
  const ownMoving = (page: Page) =>
    page.waitForFunction(() => {
      const frames = document.querySelectorAll(".conversation .scene-frame");
      if (frames.length !== 1) return false;
      const animations = frames[0]!.getAnimations({ subtree: true });
      return (
        frames[0]!.getAttribute("data-moving") === "" &&
        animations.length > 0 &&
        animations.every((animation) => animation.playState === "running")
      );
    });
  /** No layout and no light or weather marked, and nothing running in `where` or the chat. */
  const wholeAndStill = async (page: Page, where: Locator) => {
    for (const mark of ["data-scene-frame", "data-scene-alive", "data-scene-effect"])
      await expect(html(page)).not.toHaveAttribute(mark, /.*/);
    await expect(chat(page).locator(".scene-frame")).toBeHidden();
    expect(await animationCount(where)).toBe(0);
    expect(await animationCount(chat(page).locator(".chat-landscape"))).toBe(0);
  };

  for (const [name, row, own, effect, aura] of [
    ["Ocean", "Atmosphere", "Snow", "snow", "none"],
    ["Clawtrate", "Light", "Glints", "none", "glints"],
  ] as const) {
    /** Turns the row that holds the theme's own to `value`, as a person does. */
    const set = (page: Page, value: string) =>
      row === "Atmosphere"
        ? atmosphere(page).selectOption({ label: value })
        : choose(page, "Light", value);
    const word = own.toLowerCase();

    for (const rate of [6, 30]) {
      test(`#3501: ${row} None alone on ${name} keeps the whole picture, stops its ${word} at once, and saves a copy still on that side with no layout, at ${rate}x`, async ({
        page,
      }) => {
        if (rate === 30) test.slow();
        await adjustPaused(page, name);
        await expect(html(page)).toHaveAttribute("data-scene-alive", "");
        await expect(html(page)).toHaveAttribute("data-scene-effect", effect);
        await expect(html(page)).toHaveAttribute("data-scene-aura", aura);
        const sample = sheet(page).locator(".ap-sample");
        await slowed(page, rate, async () => {
          await set(page, "None");
          // A change, so it can be saved; and the preview isn't framed.
          await expect(sheet(page).getByRole("button", { name: "Save copy" })).toBeVisible();
          await expect(sample).not.toHaveAttribute("data-stage", /.*/);
          await expect(sample.locator(".scene-frame")).toHaveCount(0);
          await expect(sample.locator(".chat-landscape > canvas")).toBeVisible();
          await wholeAndStill(page, sample);
        });
        await press(page, "Save copy");
        await expect(sheet(page)).toHaveCount(0);
        const [record] = JSON.parse((await saved(page))!) as Record<string, unknown>[];
        expect(record).toMatchObject({ name: `${name} copy` });
        expect(record).not.toHaveProperty("layout");
        // Dark's own stopped; light keeps its own where it has one (Clawtrate's glints).
        expect(record!.alive).toEqual(
          name === "Clawtrate" ? { light: { effect: "none", aura: "glints" } } : undefined,
        );
        await escapeSettings(page);
        await expect(html(page)).toHaveAttribute("data-palette", record!.id as string);
        // The chat shown again: its whole picture drawn, and still.
        await framesUntilDrawn(page);
        await slowed(page, rate, () => wholeAndStill(page, chat(page).locator(".chat-landscape")));
      });

      test(`#3501: on ${name}, ${own} chosen again is no change, and Cancel after None brings its ${word} back, moving, at ${rate}x`, async ({
        page,
      }) => {
        if (rate === 30) test.slow();
        await adjustPaused(page, name);
        const sample = sheet(page).locator(".ap-sample");
        await slowed(page, rate, async () => {
          await set(page, "None");
          await wholeAndStill(page, sample);
          await expect(sample).not.toHaveAttribute("data-stage", /.*/);
          await set(page, own);
          // Where it started: nothing to save, its own back, and still no framing.
          await expect(sheet(page).getByRole("button", { name: "Done" })).toBeVisible();
          await expect(html(page)).toHaveAttribute("data-scene-alive", "");
          await expect(html(page)).toHaveAttribute("data-scene-effect", effect);
          await expect(html(page)).toHaveAttribute("data-scene-aura", aura);
          await expect(sample).not.toHaveAttribute("data-stage", /.*/);
          await set(page, "None");
          await wholeAndStill(page, sample);
          await expect(sample).not.toHaveAttribute("data-stage", /.*/);
        });
        await press(page, "Cancel");
        await expect(sheet(page)).toHaveCount(0);
        expect(await saved(page)).toBeNull();
        await expect(html(page)).toHaveAttribute("data-scene-alive", "");
        await expect(html(page)).toHaveAttribute("data-scene-effect", effect);
        await expect(html(page)).toHaveAttribute("data-scene-aura", aura);
        await escapeSettings(page);
        await slowed(page, rate, () => ownMoving(page));
      });
    }
  }

  /** Snow marked over the whole picture: no layout, and the picture drawn and unframed. */
  const wholeAndSnowing = async (page: Page) => {
    await expect(html(page)).toHaveAttribute("data-scene-alive", "");
    await expect(html(page)).toHaveAttribute("data-scene-effect", "snow");
    await expect(html(page)).toHaveAttribute("data-scene-motion", "slow");
    await expect(html(page)).not.toHaveAttribute("data-scene-frame", /.*/);
    await expect(chat(page).locator(".chat-landscape > canvas")).toBeVisible();
  };
  /**
   * Ocean's copy saved by Adjust with only a typeface, in dark, with the chat shown again and its
   * whole picture drawn. The clock is paused before the page loads, and stepped only to draw.
   */
  const oceanCopy = async (page: Page) => {
    await adjustPaused(page, "Ocean");
    await press(page, "Interface");
    await choose(page, "Typeface", "Mono");
    await press(page, "Save copy");
    await expect(sheet(page)).toHaveCount(0);
    await escapeSettings(page);
    await framesUntilDrawn(page);
    const [record] = JSON.parse((await saved(page))!) as Record<string, unknown>[];
    expect(record).toMatchObject({ name: "Ocean copy", scene: "alpine" });
    expect(record).not.toHaveProperty("layout");
    expect(record!.alive).toEqual({ dark: { effect: "snow", aura: "none" } });
    await expect(html(page)).toHaveAttribute("data-palette", record!.id as string);
    await wholeAndSnowing(page);
    return { id: record!.id as string, frame: chat(page).locator(".scene-frame") };
  };
  /** A window of the app opened on what storage holds, its clock paused before it loads. */
  const windowPaused = async (page: Page, mode: Theme = "dark") => {
    await page.clock.install({ time: NOW });
    await page.clock.pauseAt(new Date(NOW.getTime() + 1_000));
    await page.goto(`/?${scene}&theme=${mode}`);
    await page.locator(".app").waitFor();
    await framesUntilDrawn(page);
  };

  for (const rate of [6, 30]) {
    test(`#3519: a copy of Ocean keeps its snow moving beside the chat over its whole picture, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      const { frame } = await oceanCopy(page);
      await slowed(page, rate, () => snowMoving(frame));
    });

    test(`#3519: a copy's snow holds with no room beside the column, and moves again with room, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      const { frame } = await oceanCopy(page);
      await page.setViewportSize({ width: 1000, height: 900 });
      await slowed(page, rate, () => snowHeld(frame));
      await page.setViewportSize({ width: 1440, height: 900 });
      await slowed(page, rate, () => snowMoving(frame));
    });

    test(`#3519: a copy's snow holds in Low Power Mode and when the Mac runs hot, and moves again after, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      const { frame } = await oceanCopy(page);
      const host = (name: "clawtrateLowPower" | "clawtrateThermal", value: unknown) =>
        page.evaluate(
          ([name, value]) =>
            (window as unknown as Record<string, (v: unknown) => void>)[name as string]!(value),
          [name, value] as const,
        );
      await slowed(page, rate, async () => {
        await host("clawtrateLowPower", true);
        await snowHeld(frame);
        await host("clawtrateLowPower", false);
        await snowMoving(frame);
        await host("clawtrateThermal", "serious");
        await snowHeld(frame);
        await host("clawtrateThermal", "nominal");
        await snowMoving(frame);
      });
    });

    test(`#3519: a copy's snow holds while Settings covers the chat, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      const { frame } = await oceanCopy(page);
      await appearance(page);
      await expect(page.locator(".main-pane")).toHaveAttribute("data-settings", "true");
      await slowed(page, rate, () => snowHeld(frame));
      await escapeSettings(page);
      await slowed(page, rate, () => snowMoving(frame));
    });

    test(`#3519: Adjust on a copy starts from its snow, and None alone saves it still over its whole picture, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      const { id } = await oceanCopy(page);
      await appearance(page);
      await adjust(page).click();
      await expect(sheet(page)).toBeVisible();
      await opened(sheet(page));
      await press(page, "Scene");
      await expect(atmosphere(page)).toHaveValue("snow");
      await expect(light(page)).toHaveText("None");
      const sample = sheet(page).locator(".ap-sample");
      await expect(sample).not.toHaveAttribute("data-stage", /.*/);
      await slowed(page, rate, async () => {
        await atmosphere(page).selectOption({ label: "None" });
        await expect(sheet(page).getByRole("button", { name: "Save", exact: true })).toBeVisible();
        await expect(sample).not.toHaveAttribute("data-stage", /.*/);
        await wholeAndStill(page, sample);
      });
      await press(page, "Save");
      await expect(sheet(page)).toHaveCount(0);
      const [record] = JSON.parse((await saved(page))!) as Record<string, unknown>[];
      expect(record).toMatchObject({ id, scene: "alpine" });
      expect(record).not.toHaveProperty("alive");
      expect(record).not.toHaveProperty("layout");
      await escapeSettings(page);
      await framesUntilDrawn(page);
      await slowed(page, rate, () => wholeAndStill(page, chat(page).locator(".chat-landscape")));
    });

    test(`#3519: a copy's snow moves in a second window and after a reload, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      const { id } = await oceanCopy(page);
      // A second window on the same storage opens on the copy, moving.
      const second = await page.context().newPage();
      await windowPaused(second);
      await expect(html(second)).toHaveAttribute("data-palette", id);
      await wholeAndSnowing(second);
      await slowed(second, rate, () => snowMoving(chat(second).locator(".scene-frame")));
      await second.close();
      // This window loaded again.
      await page.reload();
      await page.locator(".app").waitFor();
      await framesUntilDrawn(page);
      await expect(html(page)).toHaveAttribute("data-palette", id);
      await wholeAndSnowing(page);
      await slowed(page, rate, () => snowMoving(chat(page).locator(".scene-frame")));
    });
  }

  /** Adjust open again on the theme in use, on its Scene tab. */
  const adjustAgain = async (page: Page) => {
    await appearance(page);
    await adjust(page).click();
    await expect(sheet(page)).toBeVisible();
    await opened(sheet(page));
    await press(page, "Scene");
  };
  /**
   * The appearance chosen in Settings, and the chat shown again with its picture drawn. The window
   * opens again first without the address's appearance, which would otherwise hold it.
   */
  const useMode = async (page: Page, mode: "Light" | "Dark") => {
    if (new URL(page.url()).searchParams.has("theme")) {
      await page.goto(`/?${scene}`);
      await page.locator(".app").waitFor();
      await framesUntilDrawn(page);
    }
    await appearance(page);
    const modes = page.getByRole("radiogroup", { name: "Appearance" });
    await modes.getByRole("radio", { name: mode }).click();
    await expect(modes.getByRole("radio", { name: mode })).toBeChecked();
    await escapeSettings(page);
    await expect(html(page)).toHaveAttribute("data-theme", mode.toLowerCase());
    await framesUntilDrawn(page);
  };
  /** The theme's own `effect` and `aura` marked over its whole picture, with no layout. */
  const ownMarked = async (page: Page, effect: string, aura: string) => {
    await expect(html(page)).toHaveAttribute("data-scene-alive", "");
    await expect(html(page)).toHaveAttribute("data-scene-effect", effect);
    await expect(html(page)).toHaveAttribute("data-scene-aura", aura);
    await expect(html(page)).not.toHaveAttribute("data-scene-frame", /.*/);
  };
  /** The newest saved record. */
  const newest = async (page: Page) =>
    (JSON.parse((await saved(page))!) as Record<string, unknown>[])[0]!;
  const glints = { effect: "none", aura: "glints" } as const;

  // Duplicate of a gallery theme: a copy that looks as the original does in the chat, its own
  // painting, its interface look and its light or weather on the same sides.
  const LOOK_MARKS = {
    "data-look-font": "rounded",
    "data-look-density": "regular",
    "data-look-shape": "round",
    "data-look-composer": "floating",
    "data-look-rail": "stripe",
    "data-look-finish": "glass",
    "data-look-depth": "balanced",
  };
  const looked = async (page: Page) => {
    for (const [mark, value] of Object.entries(LOOK_MARKS))
      await expect(html(page)).toHaveAttribute(mark, value);
  };
  /** The chat's picture, as a digest of every pixel. */
  const pictureOf = (page: Page) =>
    chat(page)
      .locator(".chat-landscape > canvas")
      .evaluate(async (canvas: HTMLCanvasElement) => {
        const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
        const digest = await crypto.subtle.digest("SHA-256", data);
        return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
      });
  /** Gallery theme `name` in use in `mode`, its picture drawn; the clock paused before it loads. */
  const galleryPaused = async (page: Page, name: string, mode: Theme = "dark") => {
    await windowPaused(page, mode);
    await useTheme(page, name);
    await framesUntilDrawn(page);
  };
  const extendedSwitch = (page: Page) =>
    settingsPage(page).getByRole("switch", { name: "Extended theme" });
  /** Settings › Appearance open, with Extended on or off. */
  const themes = async (page: Page) => {
    await page.keyboard.press("ControlOrMeta+,");
    await settingsPage(page).getByRole("button", { name: "Appearance", exact: true }).click();
    await expect(extendedSwitch(page)).toBeVisible();
  };
  /** Duplicate on `name`'s card, the copy in use and the chat shown again; its record. */
  const duplicate = async (page: Page, name: string, drawn = true) => {
    await themes(page);
    const settings = settingsPage(page);
    await settings.getByRole("button", { name: `Options for ${name}`, exact: true }).click();
    await page.getByRole("menuitem", { name: "Duplicate", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "Duplicate" })).toHaveCount(0);
    const record = await newest(page);
    await expect(
      settings.getByRole("status").filter({ hasText: `Created ${record.name as string}` }),
    ).toBeVisible();
    await escapeSettings(page);
    await expect(html(page)).toHaveAttribute("data-palette", record.id as string);
    if (drawn) await framesUntilDrawn(page);
    return record;
  };

  for (const rate of [6, 30]) {
    test(`#3533: Duplicate of Ocean draws its own painting with its look, snows in dark and is still in light, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      await galleryPaused(page, "Ocean");
      const original = await pictureOf(page);
      const record = await duplicate(page, "Ocean");
      expect(record).toMatchObject({
        name: "Ocean copy",
        scene: "alpine",
        look: { font: "rounded", composer: "floating", finish: "glass" },
        alive: { dark: { effect: "snow", aura: "none" } },
      });
      expect(record).not.toHaveProperty("layout");
      expect(await pictureOf(page)).toBe(original);
      await looked(page);
      await wholeAndSnowing(page);
      await slowed(page, rate, () => snowMoving(chat(page).locator(".scene-frame")));
      await useMode(page, "Light");
      await expect(html(page)).toHaveAttribute("data-palette", record.id as string);
      await looked(page);
      await slowed(page, rate, () => wholeAndStill(page, chat(page).locator(".chat-landscape")));
      await expect(chat(page).locator(".chat-landscape > canvas")).toBeVisible();
    });

    for (const name of ["Lagoon", "Clawtrate"])
      test(`#3533: Duplicate of ${name} glints in dark and in light over its own painting, at ${rate}x`, async ({
        page,
      }) => {
        if (rate === 30) test.slow();
        await galleryPaused(page, name);
        const original = await pictureOf(page);
        const record = await duplicate(page, name);
        expect(record.alive).toEqual({ dark: glints, light: glints });
        expect(await pictureOf(page)).toBe(original);
        await looked(page);
        await ownMarked(page, "none", "glints");
        await slowed(page, rate, () => ownMoving(page));
        await useMode(page, "Light");
        await looked(page);
        await ownMarked(page, "none", "glints");
        await slowed(page, rate, () => ownMoving(page));
      });

    for (const [name, mark] of [
      ["Downtown", "rain"],
      ["Sundown", null],
      ["Graphite", null],
    ] as const)
      test(`#3533: Duplicate of ${name} draws the original's own painting${mark ? ` with its ${mark}` : ", still"}, at ${rate}x`, async ({
        page,
      }) => {
        if (rate === 30) test.slow();
        await galleryPaused(page, name);
        const original = await pictureOf(page);
        const record = await duplicate(page, name);
        expect(await pictureOf(page)).toBe(original);
        await looked(page);
        if (mark) {
          expect(record.alive).toEqual({ dark: { effect: mark, aura: "none" } });
          await ownMarked(page, mark, "none");
          await slowed(page, rate, () => ownMoving(page));
        } else {
          expect(record).not.toHaveProperty("alive");
          await slowed(page, rate, () =>
            wholeAndStill(page, chat(page).locator(".chat-landscape")),
          );
        }
      });

    test(`#3533: a Duplicate of Ocean's snow holds under Settings and with no room, and moves again, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      await galleryPaused(page, "Ocean");
      await duplicate(page, "Ocean");
      const frame = chat(page).locator(".scene-frame");
      await slowed(page, rate, () => snowMoving(frame));
      await appearance(page);
      await expect(page.locator(".main-pane")).toHaveAttribute("data-settings", "true");
      await slowed(page, rate, () => snowHeld(frame));
      await escapeSettings(page);
      await slowed(page, rate, () => snowMoving(frame));
      await page.setViewportSize({ width: 1000, height: 900 });
      await slowed(page, rate, () => snowHeld(frame));
      await page.setViewportSize({ width: 1440, height: 900 });
      await slowed(page, rate, () => snowMoving(frame));
    });

    test(`#3533: two Duplicates and a Duplicate of a Duplicate each snow over Ocean's own painting, in a second window and after a reload, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      await galleryPaused(page, "Ocean");
      const original = await pictureOf(page);
      const first = await duplicate(page, "Ocean");
      const second = await duplicate(page, "Ocean");
      const third = await duplicate(page, "Ocean copy");
      expect([first.name, second.name, third.name]).toEqual([
        "Ocean copy",
        "Ocean copy 2",
        "Ocean copy copy",
      ]);
      expect(new Set([first.id, second.id, third.id]).size).toBe(3);
      expect(await pictureOf(page)).toBe(original);
      await wholeAndSnowing(page);
      await slowed(page, rate, () => snowMoving(chat(page).locator(".scene-frame")));
      // A second window on the same storage opens on the newest copy, moving.
      const other = await page.context().newPage();
      await windowPaused(other);
      await expect(html(other)).toHaveAttribute("data-palette", third.id as string);
      await looked(other);
      await wholeAndSnowing(other);
      expect(await pictureOf(other)).toBe(original);
      await slowed(other, rate, () => snowMoving(chat(other).locator(".scene-frame")));
      await other.close();
      await page.reload();
      await page.locator(".app").waitFor();
      await framesUntilDrawn(page);
      await expect(html(page)).toHaveAttribute("data-palette", third.id as string);
      await looked(page);
      await wholeAndSnowing(page);
      await slowed(page, rate, () => snowMoving(chat(page).locator(".scene-frame")));
    });

    test(`#3533: with Extended off, a Duplicate of Ocean shows its colors only, and snows once Extended is on, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      await page.addInitScript(() => localStorage.setItem("clawtrate.extended", "off"));
      await page.clock.install({ time: NOW });
      await page.clock.pauseAt(new Date(NOW.getTime() + 1_000));
      await page.goto(`/?${scene}&theme=dark`);
      await page.locator(".app").waitFor();
      await themes(page);
      await settingsPage(page).getByRole("button", { name: "Use Ocean", exact: true }).click();
      await escapeSettings(page);
      await expect(html(page)).toHaveAttribute("data-palette", "ocean");
      const record = await duplicate(page, "Ocean", false);
      expect(record).toMatchObject({
        scene: "alpine",
        alive: { dark: { effect: "snow", aura: "none" } },
      });
      await expect(chat(page).locator(".chat-landscape")).toHaveCount(0);
      for (const mark of [...Object.keys(LOOK_MARKS), "data-scene-alive", "data-scene-effect"])
        await expect(html(page)).not.toHaveAttribute(mark, /.*/);
      await themes(page);
      await extendedSwitch(page).click();
      await expect(extendedSwitch(page)).toBeChecked();
      await escapeSettings(page);
      await framesUntilDrawn(page);
      await looked(page);
      await wholeAndSnowing(page);
      await slowed(page, rate, () => snowMoving(chat(page).locator(".scene-frame")));
    });

    test(`#3533: with the Extended switch unset, Duplicate of Clawtrate leaves the chat as it was, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      // The switch left unset, as on a first launch: the app's own theme is plain.
      await page.addInitScript(() => localStorage.removeItem("clawtrate.extended"));
      await page.clock.install({ time: NOW });
      await page.clock.pauseAt(new Date(NOW.getTime() + 1_000));
      await page.goto(`/?${scene}&theme=dark`);
      await page.locator(".app").waitFor();
      await page.clock.runFor(100);
      /** The page's marks but for which theme is in use, whether a picture is drawn, and the chat. */
      const shown = async () => ({
        marks: await page.evaluate(() =>
          Object.fromEntries(
            [...document.documentElement.attributes]
              .filter(
                (each) =>
                  !["data-palette", "data-theme-switch", "style", "class"].includes(each.name),
              )
              .map((each) => [each.name, each.value]),
          ),
        ),
        pictures: await chat(page).locator(".chat-landscape").count(),
        colors: await chat(page).evaluate((element) => {
          const style = getComputedStyle(element);
          return ["--bg", "--text", "--accent"].map((name) => style.getPropertyValue(name).trim());
        }),
        chat: (await chat(page).screenshot({ animations: "disabled" })).toString("base64"),
      });
      const before = await slowed(page, rate, shown);
      expect(before.pictures).toBe(0);
      const record = await duplicate(page, "Clawtrate", false);
      expect(Object.keys(record).sort()).toEqual(["dark", "id", "light", "name"]);
      // Duplicate writes nothing about the switch.
      expect(await page.evaluate(() => localStorage.getItem("clawtrate.extended"))).toBeNull();
      // The switch's colour fade, run to its end a frame at a time.
      for (let step = 0; step < 40; step++) await page.clock.runFor(16);
      await expect(html(page)).not.toHaveClass(/ts-switching/);
      // Closing Settings focuses the message box; the first look had nothing focused.
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      const after = await slowed(page, rate, shown);
      expect(after.marks).toEqual(before.marks);
      expect(after.pictures).toBe(0);
      expect(after.colors).toEqual(before.colors);
      // The same chat: no picture, look or weather. The copy paints the colours its palette
      // derives from Clawtrate's own, which differ from the stylesheet's in muted text, borders and
      // the warning colours, as any colours-only copy of it does; those move only text and lines,
      // where a picture would change nearly every pixel.
      const changed = await page.evaluate(
        async ([a, b]) => {
          const pixels = async (png: string) => {
            const image = new Image();
            image.src = `data:image/png;base64,${png}`;
            await image.decode();
            const canvas = document.createElement("canvas");
            canvas.width = image.width;
            canvas.height = image.height;
            const context = canvas.getContext("2d")!;
            context.drawImage(image, 0, 0);
            return context.getImageData(0, 0, canvas.width, canvas.height).data;
          };
          const [x, y] = await Promise.all([pixels(a), pixels(b)]);
          let count = 0;
          for (let i = 0; i < x.length; i += 4)
            if ([0, 1, 2].some((c) => Math.abs(x[i + c]! - y[i + c]!) > 8)) count++;
          return count / (x.length / 4);
        },
        [before.chat, after.chat] as const,
      );
      expect(changed, "the share of the chat's pixels that changed").toBeLessThan(0.02);
    });

    test(`#3533: a copy Duplicate made before stays plain, with no picture or look, after a reload and in a second window, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      await galleryPaused(page, "Ocean");
      const { id } = await duplicate(page, "Ocean");
      // As Duplicate kept a copy of Ocean before: its name and colours only, in the list and in
      // its settings backup.
      const written = await page.evaluate((id) => {
        const strip = (key: string) => {
          const list = JSON.parse(localStorage.getItem(key) ?? "[]") as Record<string, unknown>[];
          const kept = list.map((each) => {
            if (each.id !== id) return each;
            const { scene: _scene, look: _look, alive: _alive, seed: _seed, ...rest } = each;
            return rest;
          });
          localStorage.setItem(key, JSON.stringify(kept));
        };
        strip("clawtrate.saved-themes");
        strip("clawtrate.theme-settings");
        return localStorage.getItem("clawtrate.saved-themes");
      }, id as string);
      expect(Object.keys(JSON.parse(written!)[0]).sort()).toEqual(["dark", "id", "light", "name"]);
      const plain = async (window: Page) => {
        await expect(html(window)).toHaveAttribute("data-palette", id as string);
        await expect(chat(window).locator(".chat-landscape")).toHaveCount(0);
        for (const mark of [...Object.keys(LOOK_MARKS), "data-scene-alive", "data-scene-effect"])
          await expect(html(window)).not.toHaveAttribute(mark, /.*/);
      };
      await page.reload();
      await page.locator(".app").waitFor();
      await page.clock.runFor(100);
      await plain(page);
      const other = await page.context().newPage();
      await other.clock.install({ time: NOW });
      await other.clock.pauseAt(new Date(NOW.getTime() + 1_000));
      await other.goto(`/?${scene}&theme=light`);
      await other.locator(".app").waitFor();
      await other.clock.runFor(100);
      await slowed(other, rate, () => plain(other));
      await other.close();
      expect(await saved(page)).toBe(written);
    });
  }

  // Customize a copy of a gallery theme: the copy keeps the theme's subject, its interface look
  // and its light or weather. With only a new name it draws the original's own painting; with new
  // colours, the same subject in them. While the panel is open, the chat keeps the original's
  // picture behind the new colours, with the weather stopped, as before.
  const themePanel = (page: Page) => page.getByTestId("theme-panel");
  /** The theme panel open on a copy of `name`, from its card in Settings › Appearance. */
  const customizing = async (page: Page, name: string) => {
    await themes(page);
    const settings = settingsPage(page);
    await settings.getByRole("button", { name: `Options for ${name}`, exact: true }).click();
    await page.getByRole("menuitem", { name: "Customize a copy", exact: true }).click();
    await expect(themePanel(page).getByRole("heading", { name: "Customize a copy" })).toBeVisible();
  };
  /** The panel saved, Settings closed and the copy in use, its picture drawn; its record. */
  const saveCustomized = async (page: Page, drawn = true) => {
    const inSettings = (await settingsPage(page).count()) > 0;
    await themePanel(page).getByRole("button", { name: "Save theme" }).click();
    await expect(themePanel(page)).toHaveCount(0);
    const record = await newest(page);
    const said = `Saved ${record.name as string}`;
    // Said in Appearance when it is open, else in the rail.
    if (inSettings)
      await expect(settingsPage(page).getByRole("status").filter({ hasText: said })).toBeVisible();
    else await expect(page.getByTestId("rail-notice").filter({ hasText: said })).toBeVisible();
    await escapeSettings(page);
    await expect(html(page)).toHaveAttribute("data-palette", record.id as string);
    if (drawn) await framesUntilDrawn(page);
    return record;
  };
  const ACCENT = "#d94f8a";
  /**
   * Settings left with the panel still open on its changed copy: the chat shows the new colours
   * over the original's own picture, with its weather stopped.
   */
  const previewAsBefore = async (page: Page, original: string) => {
    // Escape in the panel is the panel's: Settings is left from outside it.
    await settingsPage(page).locator("#b-section-title").click();
    await escapeSettings(page);
    await expect(themePanel(page)).toBeVisible();
    await expect(html(page)).toHaveAttribute("data-palette", "preview");
    await framesUntilDrawn(page);
    expect(await pictureOf(page)).toBe(original);
    for (const mark of ["data-scene-alive", "data-scene-effect", "data-scene-aura"])
      await expect(html(page)).not.toHaveAttribute(mark, /.*/);
    await expect(chat(page).locator(".scene-frame")).toBeHidden();
  };

  for (const rate of [6, 30]) {
    for (const accent of [null, ACCENT])
      test(`#3568: Customize a copy of Ocean${accent ? " with a new accent" : " with only a new name"} keeps its look and snows in dark, still in light, at ${rate}x`, async ({
        page,
      }) => {
        if (rate === 30) test.slow();
        await galleryPaused(page, "Ocean");
        const original = await pictureOf(page);
        await customizing(page, "Ocean");
        if (accent) {
          await themePanel(page).getByLabel("Accent color").fill(accent);
          await previewAsBefore(page, original);
        }
        const record = await saveCustomized(page);
        expect(record).toMatchObject({
          name: "Ocean copy",
          scene: "alpine",
          look: { font: "rounded", composer: "floating", finish: "glass" },
          alive: { dark: { effect: "snow", aura: "none" } },
        });
        expect(record).not.toHaveProperty("layout");
        if (accent) {
          expect(record.dark).toMatchObject({ accent });
          // The same subject in the copy's own colours.
          expect(await pictureOf(page)).not.toBe(original);
        } else expect(await pictureOf(page)).toBe(original);
        await looked(page);
        await wholeAndSnowing(page);
        const frame = chat(page).locator(".scene-frame");
        await slowed(page, rate, () => snowMoving(frame));
        // Settings over the chat holds it, as for any moving theme.
        await themes(page);
        await expect(page.locator(".main-pane")).toHaveAttribute("data-settings", "true");
        await slowed(page, rate, () => snowHeld(frame));
        await escapeSettings(page);
        await slowed(page, rate, () => snowMoving(frame));
        await useMode(page, "Light");
        await expect(html(page)).toHaveAttribute("data-palette", record.id as string);
        await looked(page);
        await slowed(page, rate, () => wholeAndStill(page, chat(page).locator(".chat-landscape")));
        await expect(chat(page).locator(".chat-landscape > canvas")).toBeVisible();
      });

    test(`#3568: Customize a copy of Lagoon with a new accent glints in dark and in light, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      await galleryPaused(page, "Lagoon");
      const original = await pictureOf(page);
      await customizing(page, "Lagoon");
      await themePanel(page).getByLabel("Accent color").fill(ACCENT);
      await previewAsBefore(page, original);
      const record = await saveCustomized(page);
      expect(record.alive).toEqual({ dark: glints, light: glints });
      await looked(page);
      await ownMarked(page, "none", "glints");
      await slowed(page, rate, () => ownMoving(page));
      await useMode(page, "Light");
      await looked(page);
      await ownMarked(page, "none", "glints");
      await slowed(page, rate, () => ownMoving(page));
    });

    test(`#3568: Customize a copy of Sundown keeps its own painting and look, still, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      await galleryPaused(page, "Sundown");
      const original = await pictureOf(page);
      await customizing(page, "Sundown");
      const record = await saveCustomized(page);
      expect(record).toMatchObject({ scene: "cape" });
      expect(record).not.toHaveProperty("alive");
      expect(await pictureOf(page)).toBe(original);
      await looked(page);
      await slowed(page, rate, () => wholeAndStill(page, chat(page).locator(".chat-landscape")));
    });

    test(`#3568: two Customize copies of Ocean each get their own id and the same picture, and snow after a reload and in a second window, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      await galleryPaused(page, "Ocean");
      const pictures: string[] = [];
      const records: Record<string, unknown>[] = [];
      for (const name of ["Ocean copy", "Ocean copy 2"]) {
        await customizing(page, "Ocean");
        await expect(themePanel(page).getByRole("textbox", { name: "Theme name" })).toHaveValue(
          name,
        );
        await themePanel(page).getByLabel("Accent color").fill(ACCENT);
        records.push(await saveCustomized(page));
        pictures.push(await pictureOf(page));
        await wholeAndSnowing(page);
      }
      expect(records[1]!.id).not.toBe(records[0]!.id);
      // The same colours and the original's details kept by both: the same picture (#3585).
      expect(records[1]!.seed).toBe(records[0]!.seed);
      expect(pictures[1]).toBe(pictures[0]);
      const other = await page.context().newPage();
      await windowPaused(other);
      await expect(html(other)).toHaveAttribute("data-palette", records[1]!.id as string);
      await looked(other);
      await wholeAndSnowing(other);
      expect(await pictureOf(other)).toBe(pictures[1]);
      await slowed(other, rate, () => snowMoving(chat(other).locator(".scene-frame")));
      await other.close();
      await page.reload();
      await page.locator(".app").waitFor();
      await framesUntilDrawn(page);
      await expect(html(page)).toHaveAttribute("data-palette", records[1]!.id as string);
      expect(await pictureOf(page)).toBe(pictures[1]);
      await wholeAndSnowing(page);
      await slowed(page, rate, () => snowMoving(chat(page).locator(".scene-frame")));
    });

    test(`#3568: with Extended off, a Customize copy of Ocean shows its colors only, and snows once Extended is on, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      await page.addInitScript(() => localStorage.setItem("clawtrate.extended", "off"));
      await page.clock.install({ time: NOW });
      await page.clock.pauseAt(new Date(NOW.getTime() + 1_000));
      await page.goto(`/?${scene}&theme=dark`);
      await page.locator(".app").waitFor();
      await customizing(page, "Ocean");
      await themePanel(page).getByLabel("Accent color").fill(ACCENT);
      const record = await saveCustomized(page, false);
      expect(record).toMatchObject({
        scene: "alpine",
        alive: { dark: { effect: "snow", aura: "none" } },
      });
      await expect(chat(page).locator(".chat-landscape")).toHaveCount(0);
      for (const mark of [...Object.keys(LOOK_MARKS), "data-scene-alive", "data-scene-effect"])
        await expect(html(page)).not.toHaveAttribute(mark, /.*/);
      await themes(page);
      await extendedSwitch(page).click();
      await expect(extendedSwitch(page)).toBeChecked();
      await escapeSettings(page);
      await framesUntilDrawn(page);
      await looked(page);
      await wholeAndSnowing(page);
      await slowed(page, rate, () => snowMoving(chat(page).locator(".scene-frame")));
    });

    test(`#3568: with the Extended switch unset, a Customize copy of Clawtrate keeps its colors only, as its Duplicate does, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      await page.addInitScript(() => localStorage.removeItem("clawtrate.extended"));
      await page.clock.install({ time: NOW });
      await page.clock.pauseAt(new Date(NOW.getTime() + 1_000));
      await page.goto(`/?${scene}&theme=dark`);
      await page.locator(".app").waitFor();
      await page.clock.runFor(100);
      await expect(chat(page).locator(".chat-landscape")).toHaveCount(0);
      await customizing(page, "Clawtrate");
      const record = await saveCustomized(page, false);
      expect(Object.keys(record).sort()).toEqual(["dark", "id", "light", "name"]);
      expect(await page.evaluate(() => localStorage.getItem("clawtrate.extended"))).toBeNull();
      for (let step = 0; step < 40; step++) await page.clock.runFor(16);
      await slowed(page, rate, async () => {
        await expect(chat(page).locator(".chat-landscape")).toHaveCount(0);
        for (const mark of [...Object.keys(LOOK_MARKS), "data-scene-alive", "data-scene-effect"])
          await expect(html(page)).not.toHaveAttribute(mark, /.*/);
      });
    });
  }

  for (const rate of [6, 30]) {
    for (const from of ["Save copy", "Save"] as const)
      test(`#3522: None alone on Lagoon's dark, by ${from}, stops dark at once over the whole picture with no layout, and light keeps its glints after a switch, a reload and in a second window, at ${rate}x`, async ({
        page,
      }) => {
        if (rate === 30) test.slow();
        await adjustPaused(page, "Lagoon");
        if (from === "Save") {
          // A copy first, with only a typeface: both sides glint.
          await press(page, "Interface");
          await choose(page, "Typeface", "Mono");
          await press(page, "Save copy");
          await expect(sheet(page)).toHaveCount(0);
          expect((await newest(page)).alive).toEqual({ dark: glints, light: glints });
          await escapeSettings(page);
          await framesUntilDrawn(page);
          await adjustAgain(page);
        }
        await ownMarked(page, "none", "glints");
        const sample = sheet(page).locator(".ap-sample");
        await slowed(page, rate, async () => {
          await choose(page, "Light", "None");
          await expect(sheet(page).getByRole("button", { name: from, exact: true })).toBeVisible();
          await expect(sample).not.toHaveAttribute("data-stage", /.*/);
          await wholeAndStill(page, sample);
        });
        await press(page, from);
        await expect(sheet(page)).toHaveCount(0);
        const record = await newest(page);
        expect(record).toMatchObject({ scene: "isle", alive: { light: glints } });
        expect(record).not.toHaveProperty("layout");
        expect(record.alive).not.toHaveProperty("dark");
        await escapeSettings(page);
        await framesUntilDrawn(page);
        await slowed(page, rate, () => wholeAndStill(page, chat(page).locator(".chat-landscape")));
        // Light, switched to here: its own glints, moving over the whole picture.
        await useMode(page, "Light");
        await ownMarked(page, "none", "glints");
        await slowed(page, rate, () => ownMoving(page));
        // A second window, in each appearance.
        const second = await page.context().newPage();
        await windowPaused(second, "light");
        await expect(html(second)).toHaveAttribute("data-palette", record.id as string);
        await ownMarked(second, "none", "glints");
        await slowed(second, rate, () => ownMoving(second));
        await second.goto(`/?${scene}&theme=dark`);
        await second.locator(".app").waitFor();
        await framesUntilDrawn(second);
        await slowed(second, rate, () =>
          wholeAndStill(second, chat(second).locator(".chat-landscape")),
        );
        await second.close();
        // This window loaded again.
        await page.reload();
        await page.locator(".app").waitFor();
        await framesUntilDrawn(page);
        await ownMarked(page, "none", "glints");
        await slowed(page, rate, () => ownMoving(page));
      });

    test(`#3522: on Clawtrate, None alone on dark and then on light leaves a copy with no light or weather stored, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      await adjustPaused(page, "Clawtrate");
      await choose(page, "Light", "None");
      await press(page, "Save copy");
      await expect(sheet(page)).toHaveCount(0);
      const { id } = await newest(page);
      expect(await newest(page)).toMatchObject({ alive: { light: glints } });
      await escapeSettings(page);
      await useMode(page, "Light");
      await ownMarked(page, "none", "glints");
      await adjustAgain(page);
      const sample = sheet(page).locator(".ap-sample");
      await slowed(page, rate, async () => {
        await choose(page, "Light", "None");
        await expect(sample).not.toHaveAttribute("data-stage", /.*/);
        await wholeAndStill(page, sample);
      });
      await press(page, "Save");
      await expect(sheet(page)).toHaveCount(0);
      const record = await newest(page);
      expect(record).toMatchObject({ id, scene: "harbor" });
      expect(record).not.toHaveProperty("alive");
      expect(record).not.toHaveProperty("layout");
      await escapeSettings(page);
      await framesUntilDrawn(page);
      await slowed(page, rate, () => wholeAndStill(page, chat(page).locator(".chat-landscape")));
      await useMode(page, "Dark");
      await slowed(page, rate, () => wholeAndStill(page, chat(page).locator(".chat-landscape")));
    });

    test(`#3522: Atmosphere changed alone on Ocean's dark is saved for dark only, over the whole picture with no layout, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      await adjustPaused(page, "Ocean");
      const sample = sheet(page).locator(".ap-sample");
      await slowed(page, rate, async () => {
        await atmosphere(page).selectOption({ label: "Rain" });
        // The chat changes at once, and the preview isn't framed.
        await ownMarked(page, "rain", "none");
        await expect(sample).not.toHaveAttribute("data-stage", /.*/);
      });
      await press(page, "Save copy");
      await expect(sheet(page)).toHaveCount(0);
      const record = await newest(page);
      expect(record).toMatchObject({
        scene: "alpine",
        alive: { dark: { effect: "rain", aura: "none" } },
      });
      expect(record).not.toHaveProperty("layout");
      expect(record.alive).not.toHaveProperty("light");
      await escapeSettings(page);
      await framesUntilDrawn(page);
      await ownMarked(page, "rain", "none");
      await slowed(page, rate, () => ownMoving(page));
      await useMode(page, "Light");
      await slowed(page, rate, () => wholeAndStill(page, chat(page).locator(".chat-landscape")));
    });

    test(`#3522: on Ocean's light, where nothing moves, Atmosphere alone still gives a layout, at ${rate}x`, async ({
      page,
    }) => {
      if (rate === 30) test.slow();
      await adjustPaused(page, "Ocean", "light");
      await expect(atmosphere(page)).toHaveValue("none");
      const sample = sheet(page).locator(".ap-sample");
      await slowed(page, rate, async () => {
        await atmosphere(page).selectOption({ label: "Snow" });
        await expect(sample).toHaveAttribute("data-stage", "");
        await expect(html(page)).toHaveAttribute("data-scene-frame", "wings");
      });
      await press(page, "Save copy");
      await expect(sheet(page)).toHaveCount(0);
      const record = await newest(page);
      expect(record).toMatchObject({ layout: { frame: "wings", effect: "snow", aura: "none" } });
      expect(record).not.toHaveProperty("alive");
    });
  }

  /** The theme in use's file, exported from its card's Export JSON, as the download holds it. */
  const exported = async (page: Page, name: string) => {
    await appearance(page);
    const settings = settingsPage(page);
    await settings.getByRole("button", { name: `Options for ${name}` }).click();
    const downloading = page.waitForEvent("download");
    await page.getByRole("menuitem", { name: "Export JSON" }).click();
    const file = await downloading;
    const text = await (await import("node:fs/promises")).readFile(await file.path(), "utf8");
    await escapeSettings(page);
    return text;
  };
  /** Another device: a page in a new browser context, Extended on, its clock paused first. */
  const anotherDevice = async (page: Page) => {
    const { baseURL } = test.info().project.use;
    const context = await page
      .context()
      .browser()!
      .newContext({
        ...(baseURL === undefined ? {} : { baseURL }),
        viewport: { width: 1440, height: 900 },
        colorScheme: "dark",
      });
    const there = await context.newPage();
    await enableExtended(there);
    await windowPaused(there);
    return there;
  };
  /** Import theme's dialog, open in Settings › Appearance. */
  const importDialog = async (page: Page) => {
    await appearance(page);
    await settingsPage(page).getByRole("button", { name: "Import theme" }).click();
    const dialog = page.getByTestId("theme-dialog");
    await expect(dialog.getByTestId("theme-drop")).toBeVisible();
    return dialog;
  };
  /** `text` given to Import theme as a person does: a chosen file, pasted text or a drop. */
  const give = async (dialog: Locator, how: string, texts: string[]) => {
    const files = texts.map((text) => ({ name: "ocean-copy.json", text }));
    if (how === "pasted") await dialog.getByRole("textbox", { name: "Theme JSON" }).fill(texts[0]!);
    else if (how === "chosen")
      await dialog.locator('input[type="file"]').setInputFiles(
        files.map((each) => ({
          name: each.name,
          mimeType: "application/json",
          buffer: Buffer.from(each.text),
        })),
      );
    else {
      const target = dialog.getByTestId("theme-drop");
      const transfer = await target.page().evaluateHandle((list) => {
        const data = new DataTransfer();
        for (const each of list)
          data.items.add(new File([each.text], each.name, { type: "application/json" }));
        return data;
      }, files);
      await target.dispatchEvent("dragenter", { dataTransfer: transfer });
      await target.dispatchEvent("dragover", { dataTransfer: transfer });
      await target.dispatchEvent("drop", { dataTransfer: transfer });
    }
  };

  for (const rate of [6, 30])
    for (const how of ["chosen", "pasted", "dropped"] as const)
      test(`#3528: an Ocean copy's exported file, ${how} on another device, snows in dark over its whole picture and light is still, at ${rate}x`, async ({
        page,
      }) => {
        if (rate === 30) test.slow();
        await oceanCopy(page);
        const text = await exported(page, "Ocean copy");
        expect(JSON.parse(text)).toMatchObject({
          scene: "alpine",
          alive: { dark: { effect: "snow", aura: "none" } },
        });
        const there = await anotherDevice(page);
        const dialog = await importDialog(there);
        await give(dialog, how, [text]);
        await dialog.getByRole("button", { name: "Import and apply" }).click();
        await expect(dialog).toHaveCount(0);
        await expect(settingsPage(there).locator(".ap-notice")).toHaveText("Imported Ocean copy.");
        const [record] = JSON.parse(
          (await there.evaluate(() => localStorage.getItem("clawtrate.saved-themes")))!,
        ) as Record<string, unknown>[];
        expect(record).toMatchObject({
          scene: "alpine",
          alive: { dark: { effect: "snow", aura: "none" } },
        });
        expect(record).not.toHaveProperty("layout");
        await escapeSettings(there);
        await framesUntilDrawn(there);
        await expect(html(there)).toHaveAttribute("data-palette", record!.id as string);
        await wholeAndSnowing(there);
        await slowed(there, rate, () => snowMoving(chat(there).locator(".scene-frame")));
        await useMode(there, "Light");
        await slowed(there, rate, () =>
          wholeAndStill(there, chat(there).locator(".chat-landscape")),
        );
        await there.context().close();
      });

  test("#3528: a file with light or weather is still a Clawtrate file: alone it imports, with a second file it is refused", async ({
    page,
  }) => {
    await oceanCopy(page);
    const text = await exported(page, "Ocean copy");
    expect(JSON.parse(text)).toHaveProperty("alive");
    for (const how of ["chosen", "dropped"]) {
      const dialog = await importDialog(page);
      await give(dialog, how, [text, text]);
      await expect(dialog.getByRole("alert")).toHaveText(
        "Choose one theme file, or the light and dark files of one theme.",
      );
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await escapeSettings(page);
    }
    const dialog = await importDialog(page);
    await give(dialog, "chosen", [text]);
    await expect(dialog.getByRole("button", { name: "Import and apply" })).toBeEnabled();
    await expect(dialog.getByRole("textbox", { name: "Theme JSON" })).toHaveValue(text);
  });

  test.describe("the gallery's own under reduced motion", () => {
    test.use({ reducedMotion: "reduce" });
    test("#3494: a gallery theme's weather stands still, drawn, with nothing running", async ({
      page,
    }) => {
      await openFixture(page, scene, "dark");
      await useTheme(page, "Ocean");
      const frame = chat(page).locator(".scene-frame");
      await standing(
        page,
        ".conversation .chat-landscape:has(> canvas) > .scene-frame",
        "snow",
        "none",
      );
      await expect(frame.locator(".scene-left .scene-weather")).toBeVisible();
      expect(await animationCount(frame)).toBe(0);
    });
  });
});

test.describe("the message box glow", () => {
  test.use(contextFor(PHONE));
  for (const rate of [6, 30])
    test(`fades in on opacity alone at ${rate}x, and holds still under reduced motion`, async ({
      page,
    }) => {
      await start(page);
      await press(page, "Scene");
      await choose(page, "Framing", "Left");
      await press(page, "Interface");
      await choose(page, "Message box", "Glow");
      await expect(sheet(page).getByRole("button", { name: "Save copy" })).toBeInViewport();
      expect(await sheet(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await press(page, "Save copy");
      await escapeSettings(page);
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate });
      const input = chat(page).locator(".composer-input");
      /**
       * The message box's glow animations, as the page has them now; with `focus`, the field is
       * focused in the same step, so no round trip sits between the focus and the sample.
       */
      const glow = (focus = false) =>
        input.evaluate((field, focus) => {
          if (focus) (field as HTMLElement).focus();
          return document.getAnimations().flatMap((animation) => {
            const effect = animation.effect as KeyframeEffect | null;
            if (effect?.pseudoElement !== "::after") return [];
            if (!effect.target?.classList.contains("composer-box")) return [];
            const timing = effect.getComputedTiming();
            return [
              {
                property: (animation as CSSTransition).transitionProperty,
                duration: timing.duration,
                frames: effect.getKeyframes().map((frame) => Object.keys(frame).sort()),
              },
            ];
          });
        }, focus);
      // Leaving Settings already gave the field focus (#3249), and its glow has faded in: start
      // from a blurred field with no glow moving.
      await expect(input).toBeFocused();
      await input.blur();
      await finishGlow(page);
      expect(await glow(true)).toEqual([
        {
          property: "opacity",
          duration: 400,
          frames: [
            ["composite", "computedOffset", "easing", "offset", "opacity"],
            ["composite", "computedOffset", "easing", "offset", "opacity"],
          ],
        },
      ]);
      await finishGlow(page);
      expect(
        await chat(page)
          .locator(".composer-box")
          .evaluate((el) => getComputedStyle(el, "::after").opacity),
      ).toBe("1");
      await input.blur();
      await finishGlow(page);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await input.focus();
      expect(await glow()).toEqual([]);
      expect(
        await chat(page)
          .locator(".composer-box")
          .evaluate((el) => getComputedStyle(el, "::after").opacity),
      ).toBe("1");
    });
});

const RECORDS: [Size, Theme][] = [
  [SIZES.find((size) => size.name === "1440")!, "dark"],
  [SIZES.find((size) => size.name === "1440")!, "light"],
  [PHONE, "dark"],
];
for (const [size, theme] of RECORDS)
  test.describe(`Adjust's scene tabs at ${size.name}, ${theme}`, () => {
    // Weather holds still, so nothing moves while a record is taken.
    test.use({ ...contextFor(size, theme), reducedMotion: "reduce" });
    test("#3501: turning off the light keeps the whole preview and its bot name", async ({
      page,
    }) => {
      await start(page, theme);
      const dialog = sheet(page);
      await opened(dialog);
      await press(page, "Scene");
      await choose(page, "Light", "None");
      await expect(dialog.getByRole("button", { name: "Save copy" })).toBeEnabled();
      await dialog.locator(".ap-adjust-scroll").evaluate((el) => el.scrollTo({ top: 0 }));
      await expect(dialog.getByRole("img", { name: "Conversation preview" })).toBeInViewport();
      await picture(dialog, `adjust-none-${theme}-${size.name}.png`);
    });

    test(`the Scene and Interface tabs with a framed preview, ${theme}`, async ({ page }) => {
      await start(page, theme);
      await press(page, "Scene");
      await choose(page, "Framing", "Left");
      await choose(page, "Composition", "Wide");
      await sheet(page)
        .getByRole("combobox", { name: "Atmosphere" })
        .selectOption({ label: "Snow" });
      await choose(page, "Light", "Warm");
      await sheet(page).getByText("Fine-tune the crop").click();
      const dialog = sheet(page);
      await expect(dialog.locator(".ap-sample .scene-weather i")).toHaveCount(24);
      expect(
        await dialog
          .locator(".ap-sample .scene-frame")
          .evaluate((el) => el.getAnimations({ subtree: true }).length),
      ).toBe(0);
      await expect(dialog.locator(".ap-sample .scene-frame")).toBeVisible();
      await expect(dialog.getByRole("slider", { name: "Vertical focus" })).toBeVisible();
      await opened(dialog);
      await picture(dialog, `adjust-scene-${theme}-${size.name}.png`);
      await press(page, "Interface");
      await choose(page, "Edges", "Etched");
      await expect(group(page, "Edges").getByRole("button", { pressed: true })).toHaveText(
        "Etched",
      );
      await expect(dialog.getByRole("combobox", { name: "Motif" })).toBeVisible();
      // Back to the top of the list, where the tab opens.
      await dialog.locator(".ap-adjust-scroll").evaluate((el) => el.scrollTo({ top: 0 }));
      await expect(group(page, "Typeface")).toBeInViewport();
      await picture(dialog, `adjust-interface-${theme}-${size.name}.png`);
    });
  });
