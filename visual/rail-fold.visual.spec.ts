// The rail folding to its pictures and back, moved: the width changes once, so the conversation
// wraps its text once; the rail's edge slides, each bot's picture travels to its place, and the
// rest of the rail fades, by transform and opacity alone. Pressed again mid-way it turns round from
// where it is drawn. Under reduced motion it changes at once. With 100 bots it stays quick.
import { expect, test, type Page } from "@playwright/test";
import { contextFor, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const rail = (page: Page) => page.locator(".shell > .rail");
const foldButton = (page: Page) =>
  page.getByRole("button", { name: /^(Collapse|Expand) sidebar$/ });

type Seen = {
  properties: string[];
  timings: { duration: number; delay: number; easing: string }[];
  most: number;
  /** How many times a paragraph of the conversation changed its size. */
  wraps: number;
  /** How many times the shell's column widths were written. */
  widths: number;
};

/**
 * Watch, every frame, the fold's own animations (scripted ones, and transitions, in the shell), a
 * paragraph of the conversation's size, and the shell's widths, until `seen` is read.
 */
async function watchFold(page: Page): Promise<void> {
  await page.evaluate(() => {
    const seen = {
      properties: new Set<string>(),
      timings: new Map<string, { duration: number; delay: number; easing: string }>(),
      most: 0,
      wraps: 0,
      widths: 0,
    };
    (window as unknown as { foldSeen: typeof seen }).foldSeen = seen;
    const shell = document.querySelector(".shell")!;
    const paragraph = document.querySelector(".conversation p")!;
    let first = true;
    new ResizeObserver(() => {
      if (first) first = false;
      else seen.wraps++;
    }).observe(paragraph);
    new MutationObserver(() => seen.widths++).observe(shell, { attributeFilter: ["style"] });
    const look = () => {
      const running = document.getAnimations().filter((animation) => {
        // Only scripted animations and transitions: a picture's own loops are CSS animations.
        if (animation instanceof CSSAnimation) return false;
        const target = (animation.effect as KeyframeEffect | null)?.target;
        return target instanceof Element && target.closest(".shell");
      });
      seen.most = Math.max(seen.most, running.length);
      for (const animation of running) {
        const effect = animation.effect as KeyframeEffect;
        if (animation instanceof CSSTransition) {
          seen.properties.add(animation.transitionProperty);
          continue;
        }
        for (const frame of effect.getKeyframes())
          for (const key of Object.keys(frame))
            if (!["offset", "computedOffset", "easing", "composite"].includes(key))
              seen.properties.add(key);
        const timing = effect.getComputedTiming();
        const each = {
          duration: Math.round(Number(timing.duration)),
          delay: Math.round(Number(timing.delay)),
          easing: String(effect.getTiming().easing),
        };
        seen.timings.set(`${each.duration}|${each.delay}|${each.easing}`, each);
      }
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
}

async function seenFold(page: Page): Promise<Seen> {
  return page.evaluate(() => {
    const seen = (
      window as unknown as {
        foldSeen: {
          properties: Set<string>;
          timings: Map<string, Seen["timings"][number]>;
          most: number;
          wraps: number;
          widths: number;
        };
      }
    ).foldSeen;
    const result = {
      properties: [...seen.properties].sort(),
      timings: [...seen.timings.values()],
      most: seen.most,
      wraps: seen.wraps,
      widths: seen.widths,
    };
    seen.properties.clear();
    seen.timings.clear();
    seen.most = 0;
    seen.wraps = 0;
    seen.widths = 0;
    return result;
  }) as Promise<Seen>;
}

/** The fold has ended: nothing drawn over the shell, nothing moved, the rail as it rests. */
async function atRest(page: Page): Promise<void> {
  await expect(page.locator(".rail-fold-stage, [data-folding]")).toHaveCount(0);
  const moved = await page.evaluate(() =>
    [
      document.querySelector(".shell > .rail")!,
      ...document.querySelector(".shell > .rail")!.children,
      document.querySelector(".shell > .rail-edge"),
      document.querySelector(".main-pane > .conversation"),
    ]
      .filter((element): element is Element => element !== null)
      .filter(
        (element) =>
          element.getAnimations().length > 0 ||
          getComputedStyle(element).transform !== "none" ||
          getComputedStyle(element).opacity !== "1",
      )
      .map((element) => element.className),
  );
  expect(moved).toEqual([]);
}

/** The rail's edge as drawn, from the window's left. */
const drawnEdge = (page: Page) =>
  rail(page).evaluate((element) => Math.round(element.getBoundingClientRect().right));

/** Hold every fold animation at `at` ms. */
const holdAt = (page: Page, at: number) =>
  page.evaluate((ms) => {
    for (const animation of document.getAnimations()) {
      if (animation instanceof CSSAnimation || animation instanceof CSSTransition) continue;
      animation.pause();
      animation.currentTime = ms;
    }
  }, at);
const letGo = (page: Page) =>
  page.evaluate(() => {
    for (const animation of document.getAnimations())
      if (!(animation instanceof CSSAnimation) && animation.playState === "paused")
        animation.play();
  });

/** The pictures' copies, by bot, where they are drawn. */
const flying = (page: Page) =>
  page.locator(".rail-fold-picture").evaluateAll((copies) =>
    copies.map((copy) => {
      const at = copy.getBoundingClientRect();
      return [Math.round(at.left), Math.round(at.top), Math.round(at.width)];
    }),
  );

test.describe("the rail folding to its pictures", () => {
  test.use(contextFor(WIDE, "dark"));

  test("folding and unfolding move only transform and opacity, on the design's timing; the width is written once and the conversation's text wraps at most once each way; it ends as the rail rests", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    const wide = await drawnEdge(page);
    const pictures = (await page.locator(".rail-roster [data-bot] .presence").count()) as number;
    await watchFold(page);
    await foldButton(page).click();
    await expect(rail(page)).toHaveAttribute("data-width", "pictures");
    // The pictures travel on copies drawn over the rail, one a bot.
    await expect(page.locator(".rail-fold-picture")).toHaveCount(pictures);
    await atRest(page);
    expect(await drawnEdge(page)).toBe(72);
    const folding = await seenFold(page);
    expect(folding.properties).toEqual(["opacity", "transform"]);
    expect(folding.widths).toBe(1);
    expect(folding.wraps).toBeLessThanOrEqual(1);
    // The edge, the conversation and the rail's parts: 375 ms on the edge's curve.
    expect(folding.timings).toContainEqual({
      duration: 375,
      delay: 0,
      easing: "cubic-bezier(0.32, 0.74, 0.2, 1)",
    });
    // The rail as it was fades in a third of that; what it holds now fades in after the edge.
    expect(folding.timings).toContainEqual({
      duration: 128,
      delay: 0,
      easing: "cubic-bezier(0.2, 0.44, 0.34, 1)",
    });
    expect(folding.timings).toContainEqual({ duration: 158, delay: 180, easing: "ease-out" });
    // Each picture a little after the one above, on its own curve.
    const travels = folding.timings.filter(
      (each) => each.easing === "cubic-bezier(0.16, 0.85, 0.23, 1.015)",
    );
    expect(new Set(travels.map((each) => each.delay))).toEqual(new Set([0, 6, 12, 18, 24]));

    await foldButton(page).click();
    await expect(rail(page)).not.toHaveAttribute("data-width", "pictures");
    await atRest(page);
    expect(await drawnEdge(page)).toBe(wide);
    const unfolding = await seenFold(page);
    expect(unfolding.properties).toEqual(["opacity", "transform"]);
    expect(unfolding.widths).toBe(1);
    expect(unfolding.wraps).toBeLessThanOrEqual(1);
    expect(unfolding.timings).toContainEqual({ duration: 180, delay: 146, easing: "ease-out" });
  });

  test("pressed again halfway, it turns round from where the edge and each picture are drawn, and ends unfolded and still", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    const wide = await drawnEdge(page);
    await foldButton(page).click();
    await holdAt(page, 187);
    const edgeHalfway = await drawnEdge(page);
    expect(edgeHalfway).toBeGreaterThan(80);
    expect(edgeHalfway).toBeLessThan(wide - 8);
    const picturesHalfway = await flying(page);
    // Pressed again: the turn starts where the first move was, not at either end.
    await foldButton(page).click();
    await holdAt(page, 0);
    expect(Math.abs((await drawnEdge(page)) - edgeHalfway)).toBeLessThanOrEqual(1);
    const picturesTurning = await flying(page);
    expect(picturesTurning.length).toBe(picturesHalfway.length);
    for (const [index, [x, y]] of picturesTurning.entries()) {
      expect(Math.abs(x! - picturesHalfway[index]![0]!)).toBeLessThanOrEqual(1);
      expect(Math.abs(y! - picturesHalfway[index]![1]!)).toBeLessThanOrEqual(1);
    }
    await letGo(page);
    await expect(rail(page)).not.toHaveAttribute("data-width", "pictures");
    await atRest(page);
    expect(await drawnEdge(page)).toBe(wide);
    // And again mid-way through the turn: it folds, and rests folded.
    await foldButton(page).click();
    await foldButton(page).click();
    await foldButton(page).click();
    await atRest(page);
    expect(await drawnEdge(page)).toBe(72);
  });

  test("the edge taken in hand mid-way ends the fold where it was going", async ({ page }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await foldButton(page).click();
    await holdAt(page, 120);
    await page.locator(".rail-edge").dispatchEvent("pointerdown", { pointerId: 1, button: 0 });
    await page.locator(".rail-edge").dispatchEvent("pointerup", { pointerId: 1, button: 0 });
    await atRest(page);
    expect(await drawnEdge(page)).toBe(72);
  });

  test.describe("under reduced motion", () => {
    test.use({ reducedMotion: "reduce" });

    test("it folds and unfolds at once, with nothing moving", async ({ page }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}`);
      const wide = await drawnEdge(page);
      await watchFold(page);
      await foldButton(page).click();
      await expect(rail(page)).toHaveAttribute("data-width", "pictures");
      await expect(page.locator(".rail-fold-stage")).toHaveCount(0);
      expect(await drawnEdge(page)).toBe(72);
      await page.keyboard.press("ControlOrMeta+b");
      expect(await drawnEdge(page)).toBe(wide);
      await atRest(page);
      expect((await seenFold(page)).most).toBe(0);
    });
  });

  test("the app's own Reduce motion setting holds it as still", async ({ page }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&motion=reduce`);
    await watchFold(page);
    await foldButton(page).click();
    await expect(rail(page)).toHaveAttribute("data-width", "pictures");
    await expect(page.locator(".rail-fold-stage")).toHaveCount(0);
    await foldButton(page).click();
    await atRest(page);
    expect((await seenFold(page)).most).toBe(0);
  });
});

/** Bring the list to `total` bots, each made from one of the scene's own. */
async function crowd(page: Page, total: number): Promise<void> {
  const label = await page.locator(".rail-all-bots").getAttribute("aria-label");
  const shown = Number(/\d+/.exec(label ?? "")?.[0] ?? 0);
  await page.evaluate((count) => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: {
          setState(change: (state: { bots: { id: string }[] }) => unknown): void;
        };
      }
    ).clawtrateFixture;
    fixture.setState((state) => {
      const like = state.bots.find((each) => each.id === "otto")!;
      const extra = Array.from({ length: count }, (_, index) => ({
        ...like,
        id: `crowd-${index + 1}`,
        name: `Helper ${String(index + 1).padStart(3, "0")}`,
        isDefault: false,
      }));
      return { ...state, bots: [...state.bots, ...extra] };
    });
  }, total - shown);
  await expect(page.getByRole("button", { name: `Show all ${total} bots` })).toBeVisible();
}

test.describe("a hundred bots", () => {
  test.use(contextFor(WIDE, "dark"));

  test("with 100 bots, the fold and the unfold draw their first frames at once and keep every frame on time", async ({
    page,
  }) => {
    // The page's own clock: frames are measured as the browser draws them.
    await page.goto(`/?scene=main&${OTTO_DISK}&theme=dark`);
    await page.locator(".app").waitFor();
    await crowd(page, 100);
    const measure = () =>
      page.evaluate(async () => {
        const frame = () => new Promise<number>((done) => requestAnimationFrame(done));
        await frame();
        const start = performance.now();
        document.querySelector<HTMLButtonElement>(".rail-fold")!.click();
        await frame();
        const second = (await frame()) - start;
        // Once it moves, nothing in the window is written again until it rests: not the width, not
        // the rail. The list's own marks are left out: a picture coming into view
        // (`data-onscreen`), and a label that no longer fits the width it settled at (`data-out`),
        // each written once, not once a frame.
        let written = 0;
        const writes = new MutationObserver((records) => {
          if (!document.querySelector(".rail-fold-stage")) return;
          written += records.filter(
            (record) => !["data-onscreen", "data-out"].includes(record.attributeName ?? ""),
          ).length;
        });
        writes.observe(document.querySelector(".shell")!, {
          subtree: true,
          childList: true,
          attributes: true,
        });
        const gaps: number[] = [];
        let last = performance.now();
        while (document.querySelector(".rail-fold-stage")) {
          const now = await frame();
          gaps.push(now - last);
          last = now;
        }
        writes.disconnect();
        gaps.sort((a, b) => a - b);
        return {
          written,
          second: Math.round(second),
          frames: gaps.length,
          longest: Math.round(gaps.at(-1) ?? 0),
          p95: Math.round(gaps[Math.floor(gaps.length * 0.95)] ?? 0),
        };
      });
    const fold = await measure();
    await atRest(page);
    const unfold = await measure();
    await atRest(page);
    test
      .info()
      .annotations.push({ type: "measured", description: JSON.stringify({ fold, unfold }) });
    // What holds at any speed: the move is drawn over many frames, and in all of them nothing is
    // written again: the width is set once, before it starts, and the rail is not rendered.
    // And times: strict here; four times as long on CI, whose Linux runners draw in software on
    // shared cores. A frame of 160 ms, or a first frame after 600 ms, still fails there.
    const slower = process.env.CI ? 4 : 1;
    for (const each of [fold, unfold]) {
      expect(each.frames).toBeGreaterThan(5);
      expect(each.written).toBe(0);
      expect(each.second).toBeLessThan(150 * slower);
      expect(each.p95).toBeLessThan(40 * slower);
    }
  });
});
