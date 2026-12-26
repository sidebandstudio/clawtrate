// Light and weather after duplicating, customising or importing a theme.
import { test, type Locator, type Page } from "@playwright/test";
import { pickFrom } from "../e2e/pick-from.ts";
import {
  enableExtended,
  expect,
  NOW,
  escapeSettings,
  settingsPage,
  type Theme,
} from "./fixture.ts";
import {
  adjust,
  adjustPaused,
  appearance,
  atmosphere,
  chat,
  choose,
  framesUntilDrawn,
  html,
  oceanCopy,
  opened,
  ownMoving,
  press,
  saved,
  scene,
  sheet,
  slowed,
  snowHeld,
  snowMoving,
  useTheme,
  wholeAndSnowing,
  wholeAndStill,
  windowPaused,
} from "./scene-helpers.ts";

test.beforeEach(async ({ page }) => enableExtended(page));

test.describe("light and weather", () => {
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
      // The page's clock: set where the test first opened it.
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
        await pickFrom(atmosphere(page), "Rain");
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
      await expect(atmosphere(page)).toHaveAccessibleName("Atmosphere: None");
      const sample = sheet(page).locator(".ap-sample");
      await slowed(page, rate, async () => {
        await pickFrom(atmosphere(page), "Snow");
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
});
