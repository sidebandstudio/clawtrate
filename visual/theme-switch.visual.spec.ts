// A theme or mode switch: for a moment the root carries .ts-switching, the surfaces fade to their
// new colours, the header's print and title come in and the selected tick scales in. Never at
// launch, never without a visible change, never with less motion. Proven on the page's own clock at
// 6x and 30x CPU throttle: nothing here waits for a fade to end.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, NOW, openFixture, OTTO_DISK, settingsPage, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const SCENE = `scene=main&${OTTO_DISK}&panel=closed&designer=on`;
const SWITCHING = "ts-switching";
/** One step of the page's clock: about a frame. */
const STEP = 16;

type Counts = { seen: number; cleared: number };

/** Counts, from before the app's first script, each time the root's switch class comes and goes. */
async function watchRoot(page: Page) {
  await page.addInitScript((name) => {
    const counts: Counts = { seen: 0, cleared: 0 };
    (globalThis as { switchCounts?: Counts }).switchCounts = counts;
    let on = false;
    // The root may not be there yet: watch the whole document for it.
    new MutationObserver(() => {
      const now = document.documentElement?.classList.contains(name) ?? false;
      if (now && !on) counts.seen++;
      if (!now && on) counts.cleared++;
      on = now;
    }).observe(document, { attributes: true, attributeFilter: ["class"], subtree: true });
  }, SWITCHING);
}

const counts = (page: Page) =>
  page.evaluate(() => ({ ...(globalThis as { switchCounts?: Counts }).switchCounts! }));

const switching = (page: Page) =>
  page.evaluate((name) => document.documentElement.classList.contains(name), SWITCHING);

/** How long `selector`'s background colour fades: "0s" when it changes at once. */
const colourFade = (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const css = getComputedStyle(element);
      const properties = css.transitionProperty.split(",").map((each) => each.trim());
      const durations = css.transitionDuration.split(",").map((each) => each.trim());
      const at = properties.findIndex((each) => each === "background-color" || each === "all");
      return at < 0 ? "0s" : durations[at % durations.length]!;
    });

const animationOf = (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((element) => getComputedStyle(element).animationName);

/**
 * Whether the header's picture layers and title fade in: the print that draws the picture, the sky
 * a wide photo spreads behind it (a stand-in, as no gallery theme has a wide photo), and the title.
 * The fade alternates between two names of the same fade, so a second switch starts it again.
 */
const headerFade = (page: Page) =>
  page.locator(".td-header").evaluate((header) => {
    const sky = document.createElement("img");
    sky.className = "td-wide-sky";
    header.append(sky);
    const layers = [
      header.querySelector(":scope > .ap-print")!,
      sky,
      header.querySelector(".td-header-words strong")!,
    ];
    const fades = layers.map((layer) =>
      getComputedStyle(layer).animationName.startsWith("td-print") ? "fade" : "none",
    );
    sky.remove();
    return fades;
  });
const NO_FADE = ["none", "none", "none"];
const FADE = ["fade", "fade", "fade"];

/** The header's fades running now, on its print and on its title. */
const headerRunning = (page: Page) =>
  page
    .locator(".td-header")
    .evaluate((header) =>
      [
        header.querySelector(":scope > .ap-print")!,
        header.querySelector(".td-header-words strong")!,
      ].map(
        (layer) =>
          layer
            .getAnimations()
            .filter(
              (each) =>
                each.playState === "running" &&
                (each as CSSAnimation).animationName.startsWith("td-print"),
            ).length,
      ),
    );

/** The header's mark for a theme or mode switch, which starts its fade. */
const headerMark = (page: Page) =>
  page.evaluate(() => document.documentElement.dataset.themeSwitch ?? null);

async function appearance(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await expect(page.locator(".td-header canvas.ap-print")).toBeVisible();
  return settings;
}

const use = (page: Page, name: string) =>
  page.getByRole("button", { name: `Use ${name}`, exact: true });

const stillSwitching = async (page: Page) =>
  (await switching(page)) || (await headerMark(page)) !== null;

/** The page's clock stepped, a frame at a time, until the switch class and header mark are gone. */
async function settle(page: Page) {
  let steps = 0;
  while ((await stillSwitching(page)) && steps < 200) {
    await page.clock.runFor(STEP);
    steps++;
  }
  expect(await stillSwitching(page)).toBe(false);
  return steps;
}

async function throttle(page: Page, rate: number) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate });
  return cdp;
}

test.describe("the theme switch", () => {
  test.use(contextFor(WIDE));

  for (const rate of [6, 30]) {
    test(`a switch fades the colours for a moment and clears at ${rate}x CPU`, async ({ page }) => {
      test.slow(rate === 30, "at 30x CPU throttle");
      await watchRoot(page);
      await openFixture(page, SCENE);
      await appearance(page);
      await throttle(page, rate);
      await page.clock.pauseAt(new Date(NOW.getTime() + 60_000));
      // First paint at launch, and opening Appearance, switch nothing.
      expect(await counts(page)).toEqual({ seen: 0, cleared: 0 });
      expect(await colourFade(page, ".rail")).toBe("0s");
      expect(await headerFade(page)).toEqual(NO_FADE);

      await use(page, "Downtown").click();
      await expect(use(page, "Downtown")).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator(".td-header strong")).toHaveText("Downtown");
      expect(await switching(page)).toBe(true);
      for (const surface of [".rail", ".settings-pane", ".ap-choose", ".b-nav-item"])
        expect(await colourFade(page, surface), surface).toBe("0.16s");
      // The picture rises from faint with the title: the print that draws Downtown, and a sky.
      await expect(page.locator(".td-header > canvas.ap-print")).toHaveAttribute(
        "data-scene",
        "city",
      );
      expect(await headerFade(page)).toEqual(FADE);
      expect(await animationOf(page, ".ap-tick")).toBe("ap-mark-in");

      await settle(page);
      expect(await counts(page)).toEqual({ seen: 1, cleared: 1 });
      expect(await colourFade(page, ".rail")).toBe("0s");
      expect(await headerFade(page)).toEqual(NO_FADE);

      // A mode is a switch too.
      await page
        .getByRole("radiogroup", { name: "Appearance" })
        .getByRole("radio", { name: "Light" })
        .click();
      await expect(page.locator(".td-header canvas.ap-print")).toHaveAttribute(
        "data-mode",
        "light",
      );
      expect(await switching(page)).toBe(true);
      expect(await headerFade(page)).toEqual(FADE);
      await settle(page);
      expect(await counts(page)).toEqual({ seen: 2, cleared: 2 });

      // Your messages' colour fades the colours, but the header shows the same theme: it stays.
      const neutral = page
        .getByRole("radiogroup", { name: "Your messages" })
        .getByRole("radio", { name: "Neutral" });
      await neutral.click();
      await expect(neutral).toBeChecked();
      expect(await switching(page)).toBe(true);
      expect(await colourFade(page, ".rail")).toBe("0.16s");
      expect(await headerFade(page)).toEqual(NO_FADE);
      await settle(page);
      expect(await counts(page)).toEqual({ seen: 3, cleared: 3 });
    });

    test(`a quick mode change on the same theme starts the header's fade again at ${rate}x CPU`, async ({
      page,
    }) => {
      test.slow(rate === 30, "at 30x CPU throttle");
      await watchRoot(page);
      await openFixture(page, SCENE);
      await appearance(page);
      const cdp = await throttle(page, rate);
      // Every animation holds its first frame, so what runs can be read without a race.
      await cdp.send("Animation.enable");
      await cdp.send("Animation.setPlaybackRate", { playbackRate: 0 });
      await page.clock.pauseAt(new Date(NOW.getTime() + 60_000));
      const finish = () =>
        page.locator(".td-header").evaluate((header) => {
          for (const each of header.getAnimations({ subtree: true }))
            if ((each as CSSAnimation).animationName?.startsWith("td-print")) each.finish();
        });
      await use(page, "Iris").click();
      await expect(page.locator(".td-header strong")).toHaveText("Iris");
      expect(await headerRunning(page)).toEqual([1, 1]);
      const modes = page.getByRole("radiogroup", { name: "Appearance" });
      for (const mode of ["light", "dark"] as const) {
        await finish();
        expect(await headerRunning(page)).toEqual([0, 0]);
        await modes.getByRole("radio", { name: mode === "light" ? "Light" : "Dark" }).click();
        await expect(page.locator(".td-header canvas.ap-print")).toHaveAttribute("data-mode", mode);
        // Still the one window, and a new fade on the picture and on the title.
        expect(await counts(page)).toEqual({ seen: 1, cleared: 0 });
        expect(await headerRunning(page)).toEqual([1, 1]);
      }
      await cdp.send("Animation.setPlaybackRate", { playbackRate: 1 });
      await settle(page);
      expect(await counts(page)).toEqual({ seen: 1, cleared: 1 });
    });

    test(`a copy of the theme in use fades no colour, and its title comes in at ${rate}x CPU`, async ({
      page,
    }) => {
      test.slow(rate === 30, "at 30x CPU throttle");
      await watchRoot(page);
      await openFixture(page, SCENE);
      await appearance(page);
      await throttle(page, rate);
      await page.clock.pauseAt(new Date(NOW.getTime() + 60_000));
      await use(page, "Ocean").click();
      await expect(use(page, "Ocean")).toHaveAttribute("aria-pressed", "true");
      await settle(page);
      expect(await counts(page)).toEqual({ seen: 1, cleared: 1 });

      await page.getByRole("button", { name: "Options for Ocean" }).click();
      await page.getByRole("menuitem", { name: "Duplicate" }).click();
      await expect(use(page, "Ocean copy")).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator(".td-header strong")).toHaveText("Ocean copy");
      // The same colours: nothing fades but the header, which shows a new theme.
      expect(await switching(page)).toBe(false);
      for (const surface of [".rail", ".settings-pane", ".ap-choose"])
        expect(await colourFade(page, surface), surface).toBe("0s");
      expect(await headerFade(page)).toEqual(FADE);
      await settle(page);
      expect(await headerFade(page)).toEqual(NO_FADE);
      expect(await counts(page)).toEqual({ seen: 1, cleared: 1 });
    });

    test(`a hover, the same theme again or a picture size switches nothing at ${rate}x CPU`, async ({
      page,
    }) => {
      test.slow(rate === 30, "at 30x CPU throttle");
      await watchRoot(page);
      await openFixture(page, SCENE);
      await appearance(page);
      await throttle(page, rate);
      await page.clock.pauseAt(new Date(NOW.getTime() + 60_000));
      const clawtrate = use(page, "Clawtrate");
      await expect(clawtrate).toHaveAttribute("aria-pressed", "true");
      await use(page, "Ocean").hover();
      expect(await colourFade(page, ".ap-choose")).toBe("0s");
      await clawtrate.click();
      await expect(clawtrate).toHaveAttribute("aria-pressed", "true");
      await page
        .getByRole("radiogroup", { name: "Appearance" })
        .getByRole("radio", { name: "Dark" })
        .click();
      // A repaint that changes no colour.
      const small = page
        .getByRole("radiogroup", { name: "Sidebar pictures" })
        .getByRole("radio", { name: "Small" });
      await small.click();
      await expect(small).toBeChecked();
      expect(await switching(page)).toBe(false);
      for (const surface of [".rail", ".settings-pane", ".ap-choose"])
        expect(await colourFade(page, surface), surface).toBe("0s");
      await page.clock.runFor(STEP * 20);
      expect(await counts(page)).toEqual({ seen: 0, cleared: 0 });
    });

    test(`two quick switches leave one class that clears once at ${rate}x CPU`, async ({
      page,
    }) => {
      test.slow(rate === 30, "at 30x CPU throttle");
      await watchRoot(page);
      await openFixture(page, SCENE);
      await appearance(page);
      await throttle(page, rate);
      await page.clock.pauseAt(new Date(NOW.getTime() + 60_000));
      // A lone switch: how many steps of the page's clock its window lasts.
      await use(page, "Downtown").click();
      expect(await switching(page)).toBe(true);
      const lone = await settle(page);
      expect(lone).toBeGreaterThan(1);
      expect(await counts(page)).toEqual({ seen: 1, cleared: 1 });

      // A second switch one step before the first would end starts the window again.
      await use(page, "Ocean").click();
      expect(await switching(page)).toBe(true);
      await page.clock.runFor(STEP * (lone - 1));
      expect(await switching(page)).toBe(true);
      await use(page, "Iris").click();
      await expect(page.locator(".td-header strong")).toHaveText("Iris");
      await page.clock.runFor(STEP * 2);
      expect(await switching(page)).toBe(true);
      expect(await counts(page)).toEqual({ seen: 2, cleared: 1 });
      await settle(page);
      expect(await counts(page)).toEqual({ seen: 2, cleared: 2 });
    });
  }

  for (const how of ["the system", "the app's own setting"] as const) {
    test(`with less motion asked in ${how}, a switch has no class and nothing moves`, async ({
      page,
    }) => {
      if (how === "the system") await page.emulateMedia({ reducedMotion: "reduce" });
      await watchRoot(page);
      await openFixture(page, SCENE + (how === "the system" ? "" : "&motion=reduce"));
      await appearance(page);
      await throttle(page, 6);
      await page.clock.pauseAt(new Date(NOW.getTime() + 60_000));
      await use(page, "Downtown").click();
      await expect(use(page, "Downtown")).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator(".td-header strong")).toHaveText("Downtown");
      expect(await switching(page)).toBe(false);
      expect(await colourFade(page, ".rail")).toBe("0s");
      expect(await headerFade(page)).toEqual(NO_FADE);
      expect(await animationOf(page, ".ap-tick")).toBe("none");
      await page.clock.runFor(STEP * 20);
      expect(await counts(page)).toEqual({ seen: 0, cleared: 0 });
    });
  }
});
