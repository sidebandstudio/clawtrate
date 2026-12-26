// Light and weather in the gallery and in Adjust, on the full picture and beside the chat.
import { test, type Page } from "@playwright/test";
import { pickFrom } from "../e2e/pick-from.ts";
import {
  contextFor,
  enableExtended,
  expect,
  openFixture,
  escapeSettings,
  SIZES,
  type Theme,
} from "./fixture.ts";
import {
  adjust,
  adjustPaused,
  animationCount,
  appearance,
  atmosphere,
  chat,
  choose,
  framesUntilDrawn,
  group,
  html,
  oceanCopy,
  opened,
  ownMoving,
  paintOf,
  press,
  saveScene,
  saved,
  scene,
  sheet,
  slowed,
  snowHeld,
  snowMoving,
  standing,
  start,
  useTheme,
  wholeAndSnowing,
  wholeAndStill,
  windowPaused,
} from "./scene-helpers.ts";

test.beforeEach(async ({ page }) => enableExtended(page));

test.describe("light and weather", () => {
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

  test("#4075: full drawings and weather need no JPEG until the first crop", async ({ page }) => {
    await page.addInitScript(() => {
      const encode = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (done, format, quality) {
        if (format === "image/jpeg" && this.width === 1800 && this.height === 1200) {
          const root = document.documentElement.dataset;
          root.encodes = String(Number(root.encodes ?? 0) + 1);
        }
        return encode.call(this, done, format, quality);
      };
    });
    await openFixture(page, scene);
    await useTheme(page, "Sundown");
    await expect(chat(page).locator(".chat-landscape > canvas")).toBeVisible();
    await useTheme(page, "Ocean");
    await snowMoving(chat(page).locator(".scene-frame"));
    await appearance(page);
    await adjust(page).click();
    await press(page, "Scene");
    const sample = sheet(page).locator(".ap-sample");
    await expect(sample.locator(".chat-landscape > canvas")).toBeVisible();
    await expect(sample.locator(".scene-motion")).toHaveCount(2);
    await expect(html(page)).not.toHaveAttribute("data-encodes", /.*/);
    await choose(page, "Framing", "Left");
    await expect(sample.locator(".scene-portrait").first()).toBeVisible();
    await expect(html(page)).toHaveAttribute("data-encodes", "1");
  });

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
  const light = (page: Page) => group(page, "Light").getByRole("button", { pressed: true });
  const storedLayout = async (page: Page) =>
    (JSON.parse((await saved(page)) ?? "[]") as { layout?: Record<string, unknown> }[])[0]
      ?.layout ?? null;

  test("#3494: Adjust's Scene tab starts from the theme's own weather, and a framing keeps it in the copy", async ({
    page,
  }) => {
    await adjustOn(page, "Ocean");
    await expect(atmosphere(page)).toHaveAccessibleName("Atmosphere: Snow");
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
    await expect(atmosphere(page)).toHaveAccessibleName("Atmosphere: None");
    await press(page, "Cancel");
    await escapeSettings(page);
    for (const name of ["Ocean", "Downtown"]) {
      await adjustOn(page, name, "light");
      await expect(atmosphere(page)).toHaveAccessibleName("Atmosphere: None");
      await expect(light(page)).toHaveText("None");
      await press(page, "Cancel");
      await escapeSettings(page);
    }
  });

  test("#3519: a copy saved without a Scene choice keeps its snow over its full picture, with no layout", async ({
    page,
  }) => {
    await adjustOn(page, "Ocean");
    await expect(atmosphere(page)).toHaveAccessibleName("Atmosphere: Snow");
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
    await expect(atmosphere(page)).toHaveAccessibleName("Atmosphere: Snow");
    await pickFrom(atmosphere(page), "None");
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

  for (const [name, row, own, effect, aura] of [
    ["Ocean", "Atmosphere", "Snow", "snow", "none"],
    ["Clawtrate", "Light", "Glints", "none", "glints"],
  ] as const) {
    /** Turns the row that holds the theme's own to `value`, as a person does. */
    const set = (page: Page, value: string) =>
      row === "Atmosphere" ? pickFrom(atmosphere(page), value) : choose(page, "Light", value);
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
      await expect(atmosphere(page)).toHaveAccessibleName("Atmosphere: Snow");
      await expect(light(page)).toHaveText("None");
      const sample = sheet(page).locator(".ap-sample");
      await expect(sample).not.toHaveAttribute("data-stage", /.*/);
      await slowed(page, rate, async () => {
        await pickFrom(atmosphere(page), "None");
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
