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
 * The header's picture layers: the print that draws it, and the sky a wide photo spreads behind
 * the print (a stand-in, as no gallery theme has a wide photo).
 */
const pictureFade = (page: Page) =>
  page.locator(".td-header").evaluate((header) => {
    const sky = document.createElement("img");
    sky.className = "td-wide-sky";
    header.prepend(sky);
    const fades = [header.querySelector(":scope > .ap-print")!, sky].map(
      (layer) => getComputedStyle(layer).animationName,
    );
    sky.remove();
    return fades;
  });

async function appearance(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await expect(page.locator(".td-header canvas.ap-print")).toBeVisible();
  return settings;
}

const use = (page: Page, name: string) =>
  page.getByRole("button", { name: `Use ${name}`, exact: true });

/** The page's clock stepped, a frame at a time, until the switch class is gone. */
async function settle(page: Page) {
  let steps = 0;
  while ((await switching(page)) && steps < 200) {
    await page.clock.runFor(STEP);
    steps++;
  }
  expect(await switching(page)).toBe(false);
  return steps;
}

async function throttle(page: Page, rate: number) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate });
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
      expect(await pictureFade(page)).toEqual(["none", "none"]);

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
      expect(await pictureFade(page)).toEqual(["td-print-in", "td-print-in"]);
      expect(await animationOf(page, ".td-header-words strong")).toBe("td-print-in");
      expect(await animationOf(page, ".ap-tick")).toBe("ap-mark-in");

      await settle(page);
      expect(await counts(page)).toEqual({ seen: 1, cleared: 1 });
      expect(await colourFade(page, ".rail")).toBe("0s");
      expect(await pictureFade(page)).toEqual(["none", "none"]);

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
      await settle(page);
      expect(await counts(page)).toEqual({ seen: 2, cleared: 2 });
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
      expect(await pictureFade(page)).toEqual(["none", "none"]);
      expect(await animationOf(page, ".td-header-words strong")).toBe("none");
      expect(await animationOf(page, ".ap-tick")).toBe("none");
      await page.clock.runFor(STEP * 20);
      expect(await counts(page)).toEqual({ seen: 0, cleared: 0 });
    });
  }
});
