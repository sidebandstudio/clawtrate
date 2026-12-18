// The sidebar's edge dragged under the narrowest width with names: the fold the key and the fold
// button play is held under the pointer, every pixel from 208 px down to the rail of pictures, and
// nothing snaps while the pointer is down. Let go under 140 px it plays the rest of the fold to the
// rail; between 140 and 208 px it turns round to 208 px; out of the rail it unfolds the same way.
// Taken in hand again mid-way it is picked up where it is drawn, and the release decides where it
// lands. Crossing 140 px, where letting go turns, is felt as a step. Under reduced motion it goes
// from one to the other at once, as the key's fold does.
// Nothing here waits for a move to end on its own: each scripted move the drag lets go is held
// where it was let go, and the test ends it, so the runner's speed decides nothing.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, NOW, openFixture, OTTO_DISK, picture, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
type Felt = { clawtrateHaptics: string[] };
/** The steps handed to the host for the trackpad. */
const felt = (page: Page) => page.evaluate(() => [...(window as unknown as Felt).clawtrateHaptics]);
const edge = (page: Page) => page.getByRole("separator", { name: "Sidebar width" });
const rail = (page: Page) => page.locator(".shell > .rail");
const kept = (page: Page) => page.evaluate(() => localStorage.getItem("clawtrate.railWidth"));
/** The rail's edge as drawn, moved or not, from the window's left. */
const drawn = (page: Page) =>
  rail(page).evaluate((element) => element.getBoundingClientRect().right);
/** How much the rail's names are drawn as the fold passes them: the copy it fades, or the rail. */
const names = (page: Page) =>
  page.evaluate(() => {
    const trail = document.querySelector(".rail-fold-mask > .rail");
    return Number(getComputedStyle(trail ?? document.querySelector(".shell > .rail")!).opacity);
  });

/**
 * From here on every scripted move is held: one made is paused where it starts, and one the page
 * plays on from where it was held stays there. The page's clock stands still, so no timer ends a
 * move either; its frames are run by `frames`.
 */
async function holdMoves(page: Page): Promise<void> {
  await page.clock.pauseAt(new Date(NOW.getTime() + 60_000));
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const made = animate.call(this, frames, options);
      made.pause();
      return made;
    };
    const start = Object.getOwnPropertyDescriptor(Animation.prototype, "startTime")!;
    Object.defineProperty(Animation.prototype, "startTime", {
      configurable: true,
      get: start.get!,
      set(this: Animation, value: CSSNumberish | null) {
        if (this.playState !== "paused") start.set!.call(this, value);
      },
    });
  });
}

/** The page's own frames, run on the clock: a drag writes the width it follows once a frame. */
const frames = (page: Page) => page.clock.runFor(64);

/** The moves held now, each set this far through. */
const heldAt = (page: Page, ms: number) =>
  page.evaluate((at) => {
    for (const animation of document.getAnimations())
      if (!(animation instanceof CSSAnimation) && !(animation instanceof CSSTransition))
        animation.currentTime = at;
  }, ms);

/** The moves held now, each ended, and the rail at rest. */
async function ended(page: Page): Promise<void> {
  await page.evaluate(() => {
    for (const animation of document.getAnimations())
      if (!(animation instanceof CSSAnimation) && !(animation instanceof CSSTransition))
        animation.finish();
  });
  await expect(page.locator(".rail-fold-stage, [data-folding]")).toHaveCount(0);
  await expect(page.locator(".shell")).not.toHaveAttribute("data-resizing");
}

/** Press on the edge where it is drawn. */
async function grab(page: Page): Promise<number> {
  const at = Math.round(await drawn(page));
  await page.mouse.move(at, 400);
  await page.mouse.down();
  return at;
}

/** The pointer to `x`, in steps, the edge still held. */
async function to(page: Page, x: number): Promise<void> {
  await page.mouse.move(x, 400, { steps: 8 });
  await frames(page);
}

async function open(page: Page, query = "", theme: "dark" | "light" = "dark"): Promise<void> {
  await page.clock.install({ time: NOW });
  await openFixture(page, `scene=main&${OTTO_DISK}${query}`, theme);
  await holdMoves(page);
}

test.describe("the sidebar's edge dragged under the narrowest width with names", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#3462 F-626: folding a scrolled list copies only the rows in view, in place", async ({
    page,
  }) => {
    await page.clock.install({ time: NOW });
    await openFixture(page, `scene=bots-100&${OTTO_DISK}`, "dark");
    await holdMoves(page);
    const list = rail(page).locator(".rail-roster");
    await list.evaluate((node) => {
      node.scrollTop = node.scrollHeight * 0.7;
    });
    const start = await grab(page);
    await to(page, 211);
    const rows = (list: Element) => {
      const view = list.getBoundingClientRect();
      return [...list.querySelectorAll("[data-bot]")].flatMap((row) => {
        const { top, bottom } = row.getBoundingClientRect();
        return bottom > view.top && top < view.bottom
          ? [{ bot: row.getAttribute("data-bot"), y: Math.round(top) }]
          : [];
      });
    };
    const visible = await list.evaluate(rows);
    expect(visible.length).toBeGreaterThan(1);
    await to(page, 200);
    const copy = page.locator(".rail-fold-mask .rail-roster");
    expect(await copy.evaluate(rows)).toEqual(visible);
    expect(await copy.locator("[data-bot]").count()).toBeLessThanOrEqual(visible.length + 2);
    await to(page, start);
    await page.mouse.up();
    await ended(page);
  });

  test("#3462: rapid reversals use the last position per frame and release keeps the last move", async ({
    page,
  }) => {
    await open(page);
    const start = await grab(page);
    // The clock is paused. Crossing the threshold and coming back between
    // frames should never mount a copy of the sidebar.
    for (const x of [160, 240, 120, 250, 98, 313]) await page.mouse.move(x, 400);
    expect(await drawn(page)).toBe(start);
    await expect(page.locator(".rail-fold-stage")).toHaveCount(0);
    await frames(page);
    expect(await drawn(page)).toBe(313);
    await expect(rail(page)).not.toHaveAttribute("data-folding");
    // The conversation should not inherit the changing width.
    expect(
      await page
        .locator(".conversation")
        .evaluate((el) => getComputedStyle(el).getPropertyValue("--rail-live")),
    ).toBe("");
    await page.mouse.move(277, 400);
    await page.mouse.up();
    await frames(page);
    expect(await drawn(page)).toBe(277);
    expect(await kept(page)).toBe("277");
  });

  test("#3332: the edge stays under the pointer from 280 px down to the rail and back, the fold held as it goes", async ({
    page,
  }) => {
    await open(page);
    await grab(page);
    await to(page, 300);
    await expect.poll(() => drawn(page)).toBe(300);
    await expect(rail(page)).not.toHaveAttribute("data-folding");
    // Under 208 px: the fold, held where the pointer is. Nothing snaps to the rail or to 208.
    for (const x of [200, 180, 141, 139, 100, 80]) {
      await to(page, x);
      expect(Math.abs((await drawn(page)) - x)).toBeLessThanOrEqual(1);
      await expect(rail(page)).toHaveAttribute("data-folding", "in");
    }
    await expect(page.locator(".shell")).toHaveAttribute("data-resizing", "true");
    // Past the rail it stays folded.
    await to(page, 20);
    expect(Math.abs((await drawn(page)) - 72)).toBeLessThanOrEqual(1);
    // The names fade as the edge passes them, the further it goes the more.
    await to(page, 190);
    const near = await names(page);
    await to(page, 120);
    const far = await names(page);
    expect(near).toBeGreaterThan(far);
    // Back above where the fold began: a width with names that follows the pointer.
    await to(page, 320);
    await expect.poll(() => drawn(page)).toBe(320);
    await expect(rail(page)).not.toHaveAttribute("data-folding");
    await expect(rail(page)).not.toHaveAttribute("data-width");
    await page.mouse.up();
    await ended(page);
    expect(await kept(page)).toBe("320");
  });

  for (const theme of ["dark", "light"] as const) {
    test(`#3332: let go under 140 px, it plays the rest of the fold from where it was let go and rests in the rail, ${theme}`, async ({
      page,
    }) => {
      await open(page, "", theme);
      await grab(page);
      await to(page, 110);
      await page.mouse.up();
      // Let go: the fold goes on toward the rail from where the pointer left it.
      await expect(rail(page)).toHaveAttribute("data-folding", "in");
      expect(Math.abs((await drawn(page)) - 110)).toBeLessThanOrEqual(1);
      await expect(page.locator(".shell")).not.toHaveAttribute("data-resizing");
      await ended(page);
      expect(await drawn(page)).toBe(72);
      await expect(rail(page)).toHaveAttribute("data-width", "pictures");
      await expect(edge(page)).toHaveAttribute("aria-valuenow", "72");
      expect(await kept(page)).toBe("72");
      await picture(page, `rail-dragged-folded-${theme}-1440.png`);
    });

    test(`#3332: let go between 140 and 208 px, it turns round from where it was let go and rests at 208 px, ${theme}`, async ({
      page,
    }) => {
      await open(page, "", theme);
      await grab(page);
      await to(page, 170);
      await page.mouse.up();
      await expect(rail(page)).toHaveAttribute("data-folding", "out");
      expect(Math.abs((await drawn(page)) - 170)).toBeLessThanOrEqual(1);
      await ended(page);
      expect(await drawn(page)).toBe(208);
      await expect(rail(page)).not.toHaveAttribute("data-width");
      await expect(edge(page)).toHaveAttribute("aria-valuenow", "208");
      expect(await kept(page)).toBe("208");
      await picture(page, `rail-dragged-narrowest-${theme}-1440.png`);
    });
  }

  test("#3332: let go at 140 px it rests at 208 px; at 139 px, in the rail", async ({ page }) => {
    await open(page);
    await grab(page);
    await to(page, 140);
    await page.mouse.up();
    await ended(page);
    expect(await drawn(page)).toBe(208);
    await grab(page);
    await to(page, 139);
    await page.mouse.up();
    await ended(page);
    expect(await drawn(page)).toBe(72);
  });

  test("#3332: out of the rail, the unfold is held under the pointer; let go past 140 px it unfolds to 208 px, under it back to the rail", async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem("clawtrate.railWidth", "72"));
    await open(page);
    expect(await drawn(page)).toBe(72);
    await grab(page);
    for (const x of [100, 139, 141, 190]) {
      await to(page, x);
      expect(Math.abs((await drawn(page)) - x)).toBeLessThanOrEqual(1);
      await expect(rail(page)).toHaveAttribute("data-folding", "out");
    }
    await page.mouse.up();
    await expect(rail(page)).toHaveAttribute("data-folding", "out");
    expect(Math.abs((await drawn(page)) - 190)).toBeLessThanOrEqual(1);
    await ended(page);
    expect(await drawn(page)).toBe(208);
    await expect(rail(page)).not.toHaveAttribute("data-width");
    expect(await kept(page)).toBe("208");
    // Folded again, then out past 208 px: the width follows the pointer.
    await page.keyboard.press("ControlOrMeta+b");
    await ended(page);
    expect(await drawn(page)).toBe(72);
    await grab(page);
    await to(page, 260);
    await expect.poll(() => drawn(page)).toBe(260);
    await expect(rail(page)).not.toHaveAttribute("data-folding");
    // And back under 140 px, let go: the rail again.
    await to(page, 120);
    expect(Math.abs((await drawn(page)) - 120)).toBeLessThanOrEqual(1);
    await page.mouse.up();
    await ended(page);
    expect(await drawn(page)).toBe(72);
    await expect(rail(page)).toHaveAttribute("data-width", "pictures");
  });

  test("#3332: taken in hand again while it settles, it is picked up where it is drawn, with no jump", async ({
    page,
  }) => {
    await open(page);
    await grab(page);
    await to(page, 170);
    await page.mouse.up();
    // Settling back to 208 px, part of the way.
    await heldAt(page, 90);
    const settling = await drawn(page);
    expect(settling).toBeGreaterThan(171);
    expect(settling).toBeLessThan(207);
    const at = await grab(page);
    expect(Math.abs((await drawn(page)) - settling)).toBeLessThanOrEqual(1);
    await expect(page.locator(".shell")).toHaveAttribute("data-resizing", "true");
    // It goes with the pointer from there, toward the rail and back out.
    for (const x of [at - 20, at - 60, at + 10]) {
      await to(page, x);
      expect(Math.abs((await drawn(page)) - x)).toBeLessThanOrEqual(1);
    }
    await to(page, 110);
    await page.mouse.up();
    await ended(page);
    expect(await drawn(page)).toBe(72);
    expect(await kept(page)).toBe("72");
    // An unfold by the key, on its way back to 280 px, taken in hand part of the way, is picked
    // up the same way; let go between 140 and 208 px, the release decides: 208, not 280.
    await page.keyboard.press("ControlOrMeta+b");
    await expect(rail(page)).toHaveAttribute("data-folding", "out");
    await heldAt(page, 90);
    const unfolding = await drawn(page);
    await grab(page);
    expect(Math.abs((await drawn(page)) - unfolding)).toBeLessThanOrEqual(1);
    await to(page, 180);
    expect(Math.abs((await drawn(page)) - 180)).toBeLessThanOrEqual(1);
    await page.mouse.up();
    // Let go: it turns to 208 from where it was let go, with no jump.
    await expect(rail(page)).toHaveAttribute("data-folding", "out");
    expect(Math.abs((await drawn(page)) - 180)).toBeLessThanOrEqual(1);
    await ended(page);
    expect(await drawn(page)).toBe(208);
    expect(await kept(page)).toBe("208");
    // Nothing measured on the way is left over: Home goes to the rail at once, playing no fold.
    await edge(page).focus();
    await page.keyboard.press("Home");
    await expect(rail(page)).toHaveAttribute("data-width", "pictures");
    await expect(page.locator(".rail-fold-stage, [data-folding]")).toHaveCount(0);
    expect(await drawn(page)).toBe(72);
  });

  test("#3332: a resize mid-hold ends the fold, and letting go still lands where the pointer says", async ({
    page,
  }) => {
    await open(page);
    await grab(page);
    await to(page, 170);
    await expect(rail(page)).toHaveAttribute("data-folding", "in");
    await page.setViewportSize({ width: 1420, height: 900 });
    await expect(page.locator(".rail-fold-stage, [data-folding]")).toHaveCount(0);
    await page.mouse.up();
    // The pointer was at 170: it unfolds to 208 from where the rail is drawn now.
    await expect(rail(page)).toHaveAttribute("data-folding", "out");
    await ended(page);
    expect(await drawn(page)).toBe(208);
    await expect(edge(page)).toHaveAttribute("aria-valuenow", "208");
    expect(await kept(page)).toBe("208");
  });

  test("#3332: less motion asked for mid-hold ends the fold at once, and letting go lands where the pointer says", async ({
    page,
  }) => {
    await open(page);
    await grab(page);
    await to(page, 170);
    await expect(rail(page)).toHaveAttribute("data-folding", "in");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.mouse.up();
    await expect(page.locator(".rail-fold-stage, [data-folding]")).toHaveCount(0);
    await expect(page.locator(".shell")).not.toHaveAttribute("data-resizing");
    expect(await drawn(page)).toBe(208);
    await expect(rail(page)).not.toHaveAttribute("data-width");
    await expect(edge(page)).toHaveAttribute("aria-valuenow", "208");
    expect(await kept(page)).toBe("208");
    const moves = await page.evaluate(
      () =>
        document
          .getAnimations()
          .filter(
            (animation) =>
              !(animation instanceof CSSAnimation) && !(animation instanceof CSSTransition),
          ).length,
    );
    expect(moves).toBe(0);
  });

  test("#3332: the pointer crossing 140 px, where letting go turns, is felt as a step either way; where the fold begins, at 208, it is not", async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(() => void (window as unknown as Felt).clawtrateHaptics.splice(0));
    await grab(page);
    for (const x of [230, 209, 207, 170, 141]) await to(page, x);
    expect(await felt(page)).toEqual([]);
    await to(page, 139);
    expect(await felt(page)).toEqual(["align"]);
    await to(page, 90);
    expect(await felt(page)).toEqual(["align"]);
    await to(page, 160);
    expect(await felt(page)).toEqual(["align", "align"]);
    await page.mouse.up();
    await ended(page);
    expect(await drawn(page)).toBe(208);
    expect(await felt(page)).toEqual(["align", "align"]);
  });

  test("#3332: Escape mid-drag ends the fold held and keeps the width it had", async ({ page }) => {
    await open(page);
    await grab(page);
    await to(page, 150);
    await expect(rail(page)).toHaveAttribute("data-folding", "in");
    await page.keyboard.press("Escape");
    await expect(page.locator(".rail-fold-stage, [data-folding]")).toHaveCount(0);
    await page.mouse.up();
    await frames(page);
    expect(await drawn(page)).toBe(280);
    expect(await kept(page)).toBeNull();
  });

  test.describe("under reduced motion", () => {
    test.use({ reducedMotion: "reduce" });

    test("#3332: it goes between the rail and 208 px at once, halfway between them, with nothing moving", async ({
      page,
    }) => {
      await open(page);
      await grab(page);
      await page.evaluate(() => void (window as unknown as Felt).clawtrateHaptics.splice(0));
      await to(page, 180);
      await expect.poll(() => drawn(page)).toBe(208);
      expect(await felt(page)).toEqual([]);
      await to(page, 120);
      await expect.poll(() => drawn(page)).toBe(72);
      // Felt where it goes over, at 140 px, as with motion.
      expect(await felt(page)).toEqual(["align"]);
      await expect(rail(page)).toHaveAttribute("data-width", "pictures");
      await expect(page.locator(".rail-fold-stage, [data-folding]")).toHaveCount(0);
      await page.mouse.up();
      expect(await kept(page)).toBe("72");
      const moves = await page.evaluate(
        () =>
          document
            .getAnimations()
            .filter(
              (animation) =>
                !(animation instanceof CSSAnimation) && !(animation instanceof CSSTransition),
            ).length,
      );
      expect(moves).toBe(0);
    });
  });
});
