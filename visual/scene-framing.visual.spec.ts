// Adjust theme's Scene tab and the scene choices on its Interface tab: framing, composition,
// the crop, headings, motif, edges and the message box, in the dialog's preview and in the chat.
import { test, type Locator, type Page } from "@playwright/test";
import { pickFrom } from "../e2e/pick-from.ts";
import {
  contextFor,
  enableExtended,
  expect,
  OTTO_DISK,
  picture,
  escapeSettings,
  SIZES,
  type Size,
  type Theme,
} from "./fixture.ts";
import {
  adjust,
  animationCount,
  appearance,
  atmosphere,
  chat,
  choose,
  group,
  html,
  menuOf,
  opened,
  paintOf,
  press,
  saveScene,
  saved,
  sheet,
  slowed,
  snowHeld,
  snowMoving,
  standing,
  start,
} from "./scene-helpers.ts";

test.beforeEach(async ({ page }) => enableExtended(page));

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
  await expect(atmosphere(page)).toHaveAccessibleName("Atmosphere: None");
  // Escape closes the open list and not the sheet.
  await atmosphere(page).click();
  await expect(page.getByRole("menuitemradio", { name: "None", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(atmosphere(page)).toBeFocused();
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
  await pickFrom(menuOf(page, "Motif"), "Leaf");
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
    const image = await frame
      .locator(".scene-portrait")
      .first()
      .evaluate((element) => getComputedStyle(element).backgroundImage);
    expect(image.startsWith('url("blob:')).toBe(true);
    expect(
      await chat(page)
        .locator(".composer-box")
        .evaluate((el) => getComputedStyle(el, "::before").backgroundImage),
    ).toContain(image);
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
                await pickFrom(atmosphere(page), "Snow");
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
            if (row === "Atmosphere") await pickFrom(atmosphere(page), label);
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
            if (row === "Atmosphere") await pickFrom(atmosphere(page), "None");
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
      await pickFrom(atmosphere(page), "Snow");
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
      await atmosphere(page).click();
      await picture(dialog, `adjust-atmosphere-${theme}-${size.name}.png`);
      await page.keyboard.press("Escape");
      await press(page, "Interface");
      await choose(page, "Edges", "Etched");
      await expect(group(page, "Edges").getByRole("button", { pressed: true })).toHaveText(
        "Etched",
      );
      await expect(menuOf(page, "Motif")).toBeVisible();
      // Back to the top of the list, where the tab opens.
      await dialog.locator(".ap-adjust-scroll").evaluate((el) => el.scrollTo({ top: 0 }));
      await expect(group(page, "Typeface")).toBeInViewport();
      await picture(dialog, `adjust-interface-${theme}-${size.name}.png`);
    });
  });
