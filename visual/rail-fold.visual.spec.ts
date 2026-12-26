// The rail folding to its pictures and back, moved: the width changes once, so the conversation
// wraps its text once; the rail's edge slides, each bot's picture travels to its place, and the
// rest of the rail fades, by transform and opacity alone. Pressed again mid-way it turns round from
// where it is drawn. Under reduced motion it changes at once. Folded, it shows more pictures than
// the open rail has rows: those fade in. With 100 bots it stays quick.
// Nothing here depends on how fast the runner draws: a move is held where the test puts it, and
// what moves is read from each animation as it is made, not from frames that happen to be drawn.
import { expect, test, type Page } from "@playwright/test";
import { contextFor, NOW, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const rail = (page: Page) => page.locator(".shell > .rail");
const foldButton = (page: Page) =>
  page.getByRole("button", { name: /^(Collapse|Expand) sidebar$/ });

type Seen = {
  properties: string[];
  timings: { duration: number; delay: number; easing: string }[];
  /** How many animations and transitions were started in the shell. */
  most: number;
  /** How many times a paragraph of the conversation changed its size. */
  wraps: number;
  /** How many times the shell's column widths were written. */
  widths: number;
};

/**
 * Watch the fold's own animations (scripted ones, each as it is made, and transitions in the shell,
 * each as it starts), a paragraph of the conversation's size, and the shell's widths, until `seen`
 * is read. Every animation is seen however few frames the runner draws.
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
    // A transition, as it starts. A picture's own loops are CSS animations, and are left out.
    shell.addEventListener("transitionrun", (event) => {
      seen.most++;
      seen.properties.add((event as TransitionEvent).propertyName);
    });
    // A scripted animation in the shell, as it is made.
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const made = animate.call(this, frames, options);
      // What is drawn over the shell is made before it is put there.
      if (this.isConnected && !this.closest(".shell")) return made;
      seen.most++;
      const effect = made.effect as KeyframeEffect;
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
      return made;
    };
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

/** The pages whose clock stands still, from their first hold to the test's end. */
const stopped = new WeakSet<Page>();

/**
 * From the next press on, hold the fold at `at` ms: each scripted animation is held there as it is
 * made, and the page's clock stands still, so the fold's own timer that ends it waits too. Held
 * this way, it is where the test put it however long the runner takes between two steps. The page
 * must have been opened on an installed clock (`page.clock.install` before `openFixture`); it
 * stays still from the first hold on, as each `pauseAt` moves it on, and a fold let go ends as its
 * own move does.
 */
async function holdAt(page: Page, at: number): Promise<void> {
  if (!stopped.has(page)) await page.clock.pauseAt(new Date(NOW.getTime() + 60_000));
  stopped.add(page);
  await page.evaluate((ms) => {
    const held = window as unknown as { foldHeldAt?: number; foldHolds?: boolean };
    held.foldHeldAt = ms;
    if (held.foldHolds) return;
    held.foldHolds = true;
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const made = animate.call(this, frames, options);
      if (held.foldHeldAt !== undefined) {
        made.pause();
        made.currentTime = held.foldHeldAt;
      }
      return made;
    };
  }, at);
}
/** Let the held fold play on from where it is held. */
const letGo = (page: Page) =>
  page.evaluate(() => {
    delete (window as unknown as { foldHeldAt?: number }).foldHeldAt;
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

test.describe("F-626: the rail folding to its pictures", () => {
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
    await page.clock.install({ time: NOW });
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    const wide = await drawnEdge(page);
    await holdAt(page, 187);
    await foldButton(page).click();
    await expect(rail(page)).toHaveAttribute("data-folding", "in");
    const edgeHalfway = await drawnEdge(page);
    expect(edgeHalfway).toBeGreaterThan(80);
    expect(edgeHalfway).toBeLessThan(wide - 8);
    const picturesHalfway = await flying(page);
    // Pressed again: the turn starts where the first move was, not at either end.
    await holdAt(page, 0);
    await foldButton(page).click();
    await expect(rail(page)).toHaveAttribute("data-folding", "out");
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
    // And again mid-way through the turn: it folds, and rests folded. Each press comes while the
    // move before it is held mid-way.
    await holdAt(page, 120);
    for (const way of ["in", "out", "in"]) {
      await foldButton(page).click();
      await expect(rail(page)).toHaveAttribute("data-folding", way);
    }
    await letGo(page);
    await atRest(page);
    expect(await drawnEdge(page)).toBe(72);
  });

  test("the edge taken in hand mid-way ends the fold where it was going", async ({ page }) => {
    await page.clock.install({ time: NOW });
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await holdAt(page, 120);
    await foldButton(page).click();
    // Held mid-way: only the hand can end it.
    await expect(page.locator(".rail-fold-stage")).toHaveCount(1);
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
      await expect(rail(page)).not.toHaveAttribute("data-width", "pictures");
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

/** The bots' pictures the rail's list shows whole now, by bot. */
const shownPictures = (page: Page) =>
  page.locator(".rail-roster").evaluate((roster) => {
    const view = roster.getBoundingClientRect();
    return [...roster.querySelectorAll<HTMLElement>("[data-bot]")]
      .filter((button) => {
        const at = button.querySelector(".presence")?.getBoundingClientRect();
        return at && at.width > 0 && at.bottom > view.top + 2 && at.top < view.bottom - 2;
      })
      .map((button) => button.dataset.bot!);
  });

test.describe("F-626: sixteen bots, folded", () => {
  test.use(contextFor(WIDE, "dark"));

  test("folded, the rail shows as many pictures as fit, after the fold button and Search, with Routines, the machine and Settings under them; the rest scroll into view", async ({
    page,
  }) => {
    await openFixture(page, `scene=bots-16&${OTTO_DISK}`);
    const open = await shownPictures(page);
    await foldButton(page).click();
    await atRest(page);
    const folded = await shownPictures(page);
    const room = await rail(page).evaluate((rail) => {
      const [first, second] = rail.querySelectorAll(".rail-roster [data-bot] .presence");
      const top = first!.getBoundingClientRect().top;
      const step = second!.getBoundingClientRect().top - top;
      const bottom = rail.querySelector(".rail-routines")!.getBoundingClientRect().top;
      return Math.ceil((bottom - top - 2) / step);
    });
    expect(folded).toHaveLength(room);
    const shared = Math.min(folded.length, open.length);
    expect(folded.slice(0, shared)).toEqual(open.slice(0, shared));
    // The rest are in the list, under the ones shown.
    const roster = page.locator(".rail-roster");
    expect(await roster.evaluate((list) => list.scrollHeight > list.clientHeight)).toBe(true);
    await expect(roster.locator("[data-bot]")).toHaveCount(16);
    // In order: the fold button, Search, the pictures, Routines, the machine, Settings.
    const names = await rail(page)
      .locator("button")
      .evaluateAll((buttons) =>
        buttons
          .filter((button) => button.getBoundingClientRect().width > 0)
          .map((button) => button.getAttribute("aria-label") ?? button.textContent ?? ""),
      );
    const at = (name: string) => names.indexOf(name);
    expect(at("Expand sidebar")).toBe(0);
    expect(at("Search")).toBe(1);
    const firstBot = names.findIndex((name) => name.startsWith("Otto"));
    expect(firstBot).toBeGreaterThan(at("Search"));
    expect(at("Routines")).toBeGreaterThan(firstBot);
    expect(names.at(-1)).toBe("Settings");
    expect(names.length - 2).toBeGreaterThan(at("Routines"));
    // A hairline over the machine, as in the open rail.
    const footer = page.locator(".rail-footer");
    expect(await footer.evaluate((element) => getComputedStyle(element).borderTopWidth)).toBe(
      "1px",
    );
    await expect(footer.locator(".gateway-pill > .icon")).toBeVisible();
  });

  test("a picture with no row to travel from fades in with the rest, by opacity alone; the others travel", async ({
    page,
  }) => {
    await page.clock.install({ time: NOW });
    await openFixture(page, `scene=bots-16&${OTTO_DISK}`);
    await page.locator(".show-all").click();
    await page
      .locator(".bot-chats")
      .first()
      .evaluate(async (box) => {
        await Promise.all(box.getAnimations().map((motion) => motion.finished));
      });
    const open = await shownPictures(page);
    // Held at its start: every copy's own animations are there to read, however slow the runner.
    await holdAt(page, 0);
    await foldButton(page).click();
    await expect(rail(page)).toHaveAttribute("data-folding", "in");
    const moves = await page.locator(".rail-fold-picture").evaluateAll((copies) =>
      copies.map((copy) => {
        const properties = new Set<string>();
        const timings: string[] = [];
        for (const animation of copy.getAnimations()) {
          const effect = animation.effect as KeyframeEffect;
          for (const frame of effect.getKeyframes())
            for (const key of Object.keys(frame))
              if (!["offset", "computedOffset", "easing", "composite"].includes(key))
                properties.add(key);
          const timing = effect.getComputedTiming();
          timings.push(
            `${Math.round(Number(timing.duration))}|${Math.round(Number(timing.delay))}|${effect.getTiming().easing}`,
          );
        }
        return { properties: [...properties].sort(), timings };
      }),
    );
    await letGo(page);
    await atRest(page);
    const folded = await shownPictures(page);
    const arriving = moves.filter((each) => !each.properties.includes("transform"));
    expect(arriving.length).toBe(folded.length - open.length);
    for (const each of arriving) {
      expect(each.properties).toEqual(["opacity"]);
      // The rail's own fade as it folds, on the design's timing: after the edge has passed most
      // of the way.
      expect(each.timings).toEqual(["158|180|ease-out"]);
    }
    expect(moves.length - arriving.length).toBe(open.length);
  });

  test.describe("under reduced motion", () => {
    test.use({ reducedMotion: "reduce" });

    test("folded with more pictures than rows, nothing moves", async ({ page }) => {
      await openFixture(page, `scene=bots-16&${OTTO_DISK}`);
      await watchFold(page);
      await foldButton(page).click();
      await expect(rail(page)).toHaveAttribute("data-width", "pictures");
      await expect(page.locator(".rail-fold-stage, .rail-fold-picture")).toHaveCount(0);
      await foldButton(page).click();
      await atRest(page);
      expect((await seenFold(page)).most).toBe(0);
    });
  });

  test("with the app's own Reduce motion setting, nothing moves either", async ({ page }) => {
    await openFixture(page, `scene=bots-16&${OTTO_DISK}&motion=reduce`);
    await watchFold(page);
    await foldButton(page).click();
    await expect(rail(page)).toHaveAttribute("data-width", "pictures");
    await expect(page.locator(".rail-fold-stage, .rail-fold-picture")).toHaveCount(0);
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

test.describe("F-626: a hundred bots", () => {
  test.use(contextFor(WIDE, "dark"));

  test("with 100 bots, the fold and the unfold start in the press's own turn, move only the shell's parts and the pictures in view, and write nothing until they rest", async ({
    page,
  }) => {
    // The page's own clock: the press and its frames are measured as the browser draws them.
    await page.goto(`/?scene=main&${OTTO_DISK}&theme=dark`);
    await page.locator(".app").waitFor();
    await crowd(page, 100);
    const measure = () =>
      page.evaluate(async () => {
        const frame = () => new Promise<number>((done) => requestAnimationFrame(done));
        await frame();
        const rail = document.querySelector<HTMLElement>(".shell > .rail")!;
        /** The pictures in the list's view, as the move measures them. */
        const inView = () => {
          const view = rail.querySelector(".rail-roster")!.getBoundingClientRect();
          return [...rail.querySelectorAll(".rail-roster [data-bot] .presence")].filter((node) => {
            const at = node.getBoundingClientRect();
            return at.width > 0 && at.bottom > view.top + 2 && at.top < view.bottom - 2;
          }).length;
        };
        const before = inView();
        // Every element the press animates, as it is made, held mid-way; and the fold's own timer
        // that ends it, held with it: held, it is still moving however slow the runner is.
        const moved: Element[] = [];
        const animate = Element.prototype.animate;
        Element.prototype.animate = function (frames, options) {
          moved.push(this);
          const made = animate.call(this, frames, options);
          made.pause();
          made.currentTime = 120;
          return made;
        };
        const timers: { run: () => void; ms: number }[] = [];
        const setTimer = window.setTimeout;
        window.setTimeout = ((run: () => void, ms: number) => {
          timers.push({ run, ms });
          return setTimer(() => {}, 2 ** 31 - 1);
        }) as typeof window.setTimeout;
        const start = performance.now();
        document.querySelector<HTMLButtonElement>(".rail-fold")!.click();
        // The press's own turn, its render included, ends before any frame can be drawn.
        await Promise.resolve();
        Element.prototype.animate = animate;
        window.setTimeout = setTimer;
        const atOnce = {
          stage: document.querySelector(".rail-fold-stage") !== null,
          moves: moved.length,
        };
        const copies = document.querySelectorAll(".rail-fold-picture").length;
        const pictures = before + inView();
        // Moved, other than the shell's own parts and what is drawn over it: none.
        const others = moved
          .filter(
            (element) =>
              !element.closest(".rail-fold-stage") &&
              element !== rail &&
              element.parentElement !== rail &&
              !element.matches(".shell > .rail-edge, .main-pane > .conversation"),
          )
          .map((element) => element.className);
        // Once it moves, nothing in the window is written again until it rests: not the width, not
        // the rail. The list's own marks are left out: a picture coming into view
        // (`data-onscreen`), and a label that no longer fits the width it settled at (`data-out`),
        // each written once, not once a frame. The conversation follows its end once, in the
        // frame the width changes; then, held, three frames, and the rest of the move.
        const firstFrame = (await frame()) - start;
        await frame();
        const written: string[] = [];
        const writes = new MutationObserver((records) => {
          if (!document.querySelector(".rail-fold-stage")) return;
          for (const record of records)
            if (!["data-onscreen", "data-out"].includes(record.attributeName ?? ""))
              written.push(
                record.type === "childList"
                  ? `${(record.target as Element).className}: rendered`
                  : `${(record.target as Element).className}: ${record.attributeName}`,
              );
        });
        writes.observe(document.querySelector(".shell")!, {
          subtree: true,
          childList: true,
          attributes: true,
        });
        for (const _ of [1, 2, 3]) await frame();
        const held = document.querySelector(".rail-fold-stage") !== null;
        for (const each of moved.flatMap((element) => element.getAnimations()))
          if (each.playState === "paused") each.play();
        for (const { run, ms } of timers) setTimer(run, ms);
        // Times, for a person to read: the runner's speed, so nothing below holds them.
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
          atOnce,
          copies,
          pictures,
          others,
          held,
          written,
          times: {
            first: Math.round(firstFrame),
            frames: gaps.length,
            longest: Math.round(gaps.at(-1) ?? 0),
            p95: Math.round(gaps[Math.floor(gaps.length * 0.95)] ?? 0),
          },
        };
      });
    const fold = await measure();
    await atRest(page);
    const unfold = await measure();
    await atRest(page);
    test.info().annotations.push({
      type: "measured",
      description: JSON.stringify({ fold: fold.times, unfold: unfold.times }),
    });
    for (const each of [fold, unfold]) {
      // The move is made in the press's own turn, before the next frame: its first frame moves.
      expect(each.atOnce.stage).toBe(true);
      expect(each.atOnce.moves).toBeGreaterThan(0);
      // A copy for each picture in the list's view, before or after, not for each of the 100.
      expect(each.copies).toBeGreaterThan(0);
      expect(each.copies).toBeLessThanOrEqual(each.pictures);
      // No row of the list is moved one by one: only the rail, its parts, its edge and the
      // conversation, and what is drawn over the shell.
      expect(each.others).toEqual([]);
      // And until it rests, nothing in the window is written or rendered again: watched while it
      // is held mid-way, then to its end.
      expect(each.held).toBe(true);
      expect(each.written).toEqual([]);
    }
  });
});
