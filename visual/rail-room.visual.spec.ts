// The bot list takes the room there is. Every bot shows while they fit over the open bot's tasks,
// which keep the same reserve for every bot; past that the list scrolls in its room, keeps the open
// bot in view, ends just past a row's top with a fade, and offers "All N bots". Opening and closing
// that view leaves the rows on screen where they are. Settled, closed, sits at the task block's
// foot. Every check reads structure and held states, never time.
import { expect, test, type Page } from "@playwright/test";
import { contextFor, openFixture, OTTO_DISK, type Size } from "./fixture.ts";

const WIDE: Size = { name: "1440", width: 1440, height: 900 };
const TALL: Size = { name: "1440-tall", width: 1440, height: 1300 };
const PHONE: Size = { name: "phone", width: 390, height: 844, phone: true };

// The rail's own list, not the copy a fold draws while it moves.
const roster = (page: Page) => page.locator("nav.rail:not([aria-hidden]) .rail-roster");
const allRow = (page: Page) => page.getByRole("button", { name: /^Show all \d+ bots$/ });
const back = (page: Page) => page.getByRole("button", { name: "Back to tasks" });

/** Bring the list to `total` bots, each made from Otto, past the scene's own. */
async function crowd(page: Page, total: number): Promise<void> {
  await page.evaluate((total) => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: {
          setState(change: (state: { bots: { id: string }[] }) => unknown): void;
        };
      }
    ).clawtrateFixture;
    fixture.setState((state) => {
      const listed = state.bots.filter((each) => each.id !== "main").length;
      const like = state.bots.find((each) => each.id === "otto")!;
      const extra = Array.from({ length: Math.max(0, total - listed) }, (_, index) => ({
        ...like,
        id: `crowd-${index + 1}`,
        name: `Helper ${String(index + 1).padStart(3, "0")}`,
        avatarUrl: null,
        emoji: null,
        isDefault: false,
      }));
      return { ...state, bots: [...state.bots, ...extra] };
    });
  }, total);
  await expect(page.locator(".rail-roster > .bot-group")).toHaveCount(total);
  await settled(page);
}

/** Two frames drawn: whatever the last change measured is laid out. Structure, not time. */
async function settled(page: Page): Promise<void> {
  await page.evaluate(async () => {
    for (const _ of [1, 2]) await new Promise((done) => requestAnimationFrame(done));
  });
}

type Cut = {
  /** The list scrolls: not every bot is in it at once. */
  scrolls: boolean;
  /** It says more bots are below, and its foot is faded. */
  faded: boolean;
  /** The words of a row the list's edges cut through. */
  cutWords: string[];
  /** Each bot whose row shows whole, clear of the fade. */
  whole: string[];
  /** The open bot's row shows whole, clear of the fade. */
  openWhole: boolean;
};

/** How the list's edges fall across its rows' words. */
async function cutOf(page: Page): Promise<Cut> {
  return roster(page).evaluate((list) => {
    const box = list.getBoundingClientRect();
    const more = list.hasAttribute("data-more-below");
    const fade = more
      ? parseFloat(getComputedStyle(list).getPropertyValue("--rail-roster-fade"))
      : 0;
    const style = getComputedStyle(list);
    const mask = style.maskImage || style.getPropertyValue("-webkit-mask-image");
    const cutWords: string[] = [];
    for (const words of list.querySelectorAll(
      ".bot-name, .bot-label, .rail-section, .hidden-toggle",
    )) {
      const range = document.createRange();
      range.selectNodeContents(words);
      const at = range.getBoundingClientRect();
      if (!at.height) continue;
      const out = at.bottom <= box.top + 0.5 || at.top >= box.bottom - 0.5;
      const inside = at.top >= box.top - 0.5 && at.bottom <= box.bottom - fade + 0.5;
      if (!out && !inside) cutWords.push(words.textContent ?? "");
    }
    const wholeRow = (row: Element) => {
      const at = row.getBoundingClientRect();
      return at.top >= box.top - 0.5 && at.bottom <= box.bottom - fade + 0.5;
    };
    const open = list.querySelector('[data-bot][aria-current="true"]');
    return {
      scrolls: list.scrollHeight > list.clientHeight + 1,
      faded: more && mask !== "none" && mask !== "",
      cutWords,
      whole: [...list.querySelectorAll<HTMLElement>(".bot-group")]
        .filter(wholeRow)
        .map((row) => row.dataset.dragId ?? ""),
      openWhole: open !== null && wholeRow(open),
    };
  });
}

/** Where each bot row on screen in the list is drawn, by bot, and whether anything moves it. */
async function onScreen(page: Page) {
  return roster(page).evaluate((list) => {
    const box = list.getBoundingClientRect();
    const rows: Record<string, { top: number; left: number; moved: boolean }> = {};
    for (const row of list.querySelectorAll<HTMLElement>(".bot-group")) {
      const at = row.getBoundingClientRect();
      if (at.bottom <= box.top || at.top >= box.bottom) continue;
      const style = getComputedStyle(row);
      rows[row.dataset.dragId ?? ""] = {
        top: Math.round(at.top * 10) / 10,
        left: Math.round(at.left * 10) / 10,
        moved:
          style.transform !== "none" ||
          style.opacity !== "1" ||
          row.getAnimations().some((animation) => animation.playState !== "finished"),
      };
    }
    return rows;
  });
}

/** The rows on screen before, each in the same place after and not moving. */
function samePlaces(
  before: Record<string, { top: number; left: number }>,
  after: Record<string, { top: number; left: number; moved: boolean }>,
) {
  for (const [id, at] of Object.entries(before)) {
    expect(after[id], `row ${id} on screen`).toBeDefined();
    expect({ top: after[id]!.top, left: after[id]!.left, moved: after[id]!.moved }).toEqual({
      top: at.top,
      left: at.left,
      moved: false,
    });
  }
}

/** Nothing of the rail animating: the rows, the tasks and Settled at rest. */
async function railStill(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.getAnimations().filter((animation) => {
            const target = (animation.effect as KeyframeEffect | null)?.target;
            return (
              target instanceof Element &&
              target.matches(".bot-group, .rail-tasks, .archived-group") &&
              animation.playState !== "finished"
            );
          }).length,
      ),
    )
    .toBe(0);
}

/** The task block's place and size, and how far Settled sits from its foot and from Routines. */
async function blockOf(page: Page) {
  return page.evaluate(() => {
    const block = document.querySelector<HTMLElement>(".rail-tasks")!;
    const at = block.getBoundingClientRect();
    const group = block.querySelector<HTMLElement>(".archived-group");
    const rows = [
      ...block.querySelectorAll<HTMLElement>(":scope > .task-list > li:not(.archived-group)"),
    ];
    const last = rows.at(-1)?.getBoundingClientRect();
    const g = group?.getBoundingClientRect();
    const routines = document.querySelector(".rail-routines")!.getBoundingClientRect();
    const pad = parseFloat(getComputedStyle(block).getPropertyValue("--task-block-pad"));
    return {
      top: Math.round(at.top),
      height: Math.round(at.height),
      least: parseFloat(getComputedStyle(block).minHeight),
      overflows: block.scrollHeight > block.clientHeight + 1,
      scrollTop: block.scrollTop,
      /** Settled's bottom from the block's foot: no more than the block's end room and Settled's
          6px, never room for a row. */
      fromFoot: g ? Math.round(at.bottom - g.bottom) : null,
      footRoom: pad + 7,
      /** Settled's top from the last task row's bottom. */
      afterTasks: g && last ? Math.round(g.top - last.bottom) : null,
      aboveRoutines: g ? g.bottom <= routines.top : null,
    };
  });
}

test.describe("the bot list fills the room there is", () => {
  for (const theme of ["dark", "light"] as const) {
    test.describe(`${theme}`, () => {
      test.use(contextFor(TALL, theme));

      test(`every bot shows while they fit, with no All N bots row: 5 bots and 9 in a tall window, ${theme}`, async ({
        page,
      }) => {
        for (const scene of ["rail-write", "rail-bots-9"]) {
          await openFixture(page, `scene=${scene}&bot=pip`, theme);
          await settled(page);
          await expect(page.locator(".rail-roster > .bot-group")).toHaveCount(
            scene === "rail-write" ? 5 : 9,
          );
          const cut = await cutOf(page);
          expect(cut.scrolls).toBe(false);
          expect(cut.faded).toBe(false);
          expect(cut.cutWords).toEqual([]);
          expect(cut.whole).toHaveLength(scene === "rail-write" ? 5 : 9);
          await expect(page.locator(".rail-all-bots")).toHaveCount(0);
        }
      });

      test(`past what fits, the list scrolls in its room under All N bots, the open bot in view, its foot faded and no row cut through its words: 16 bots and 100, ${theme}`, async ({
        page,
      }) => {
        // Window heights a row's height apart and between, so the room ends anywhere in a row.
        for (const [scene, total, heights] of [
          ["bots-16", 16, [900, 916, 932, 948, 964, 980, 1300]],
          ["bots-100", 100, [900, 1300]],
        ] as const) {
          for (const height of heights) {
            await page.setViewportSize({ width: 1440, height });
            // A bot far down the list is the open one.
            await openFixture(page, `scene=${scene}&bot=crowd-9`, theme);
            await settled(page);
            await expect(allRow(page)).toHaveAccessibleName(`Show all ${total} bots`);
            const cut = await cutOf(page);
            expect(cut.scrolls).toBe(true);
            expect(cut.faded).toBe(true);
            expect(cut.openWhole).toBe(true);
            expect(cut.cutWords).toEqual([]);
            // At the top of the list too.
            await roster(page).evaluate((list) => (list.scrollTop = 0));
            await settled(page);
            expect((await cutOf(page)).cutWords).toEqual([]);
          }
        }
      });
    });
  }

  test.describe("1440 by 900", () => {
    test.use(contextFor(WIDE, "dark"));

    test("the open bot's tasks keep the same reserve whatever they hold, and the list takes the rest: a bot with no tasks, 5 and 15", async ({
      page,
    }) => {
      for (const height of [900, 1300]) {
        await page.setViewportSize({ width: 1440, height });
        await openFixture(page, `scene=rail-write&${OTTO_DISK}`);
        await crowd(page, 16);
        const seen: { list: number; block: number; blockHeight: number }[] = [];
        for (const name of ["Helper 001", "Pip", "Otto"]) {
          const row = page
            .getByTestId("bot-list")
            .getByRole("button", { name: new RegExp(`^${name}\\b`) });
          await row.scrollIntoViewIfNeeded();
          await row.click();
          await settled(page);
          const list = await roster(page).evaluate((element) => element.clientHeight);
          const block = await blockOf(page);
          seen.push({ list, block: block.top, blockHeight: block.height });
          // The reserve is the block's least height, and the list leaves it no more than part of a
          // bot row over that.
          expect(block.height).toBeGreaterThanOrEqual(block.least - 0.5);
          expect(block.height).toBeLessThan(block.least + 48);
        }
        expect(new Set(seen.map((each) => JSON.stringify(each))).size).toBe(1);
      }
    });

    test("switching bots leaves every bot row where it was; a bot opens where it was left", async ({
      page,
    }) => {
      await openFixture(page, `scene=rail-write&${OTTO_DISK}`);
      await crowd(page, 16);
      await roster(page).evaluate((list) => (list.scrollTop = 48));
      await settled(page);
      const before = await onScreen(page);
      // Bots on screen: a press on one scrolled away would bring it into view first.
      for (const name of ["Pip", "Marlow", "Juniper"]) {
        await page
          .getByTestId("bot-list")
          .getByRole("button", { name: new RegExp(`^${name}\\b`) })
          .click();
        await settled(page);
        samePlaces(before, await onScreen(page));
      }
      // Otto opens on the task it had open.
      await page
        .getByTestId("bot-list")
        .getByRole("button", { name: /^Otto\b/ })
        .click();
      await expect(page.locator('.rail-tasks .task[aria-current="true"]')).toHaveAttribute(
        "data-key",
        "agent:otto:disk-space",
      );
    });

    for (const [height, where] of [
      [900, "scrolled two rows"],
      [1300, "scrolled to its end"],
    ] as const) {
      test(`opening and closing All N bots leaves the rows on screen in place and moving nothing; only the rows it brings in fade in, on opacity: ${height}, ${where}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: 1440, height });
        await openFixture(page, `scene=bots-16&${OTTO_DISK}`);
        await settled(page);
        // At its end, showing every bot brings nothing in, and must not pull the list back.
        await roster(page).evaluate(
          (list, end) => (list.scrollTop = end ? list.scrollHeight : 96),
          height === 1300,
        );
        await settled(page);
        const before = await onScreen(page);
        const shownTo = await roster(page).evaluate((list) => list.getBoundingClientRect().bottom);
        // Each easing held where it starts as it is made, however slow the runner is.
        await page.evaluate(() => {
          const animate = Element.prototype.animate;
          Element.prototype.animate = function (frames, options) {
            const animation = animate.call(this, frames, options);
            if (animation.id === "rail-reveal") {
              animation.pause();
              animation.currentTime = 0;
            }
            return animation;
          };
          (window as unknown as { animateAgain: () => void }).animateAgain = () =>
            (Element.prototype.animate = animate);
        });
        await allRow(page).click();
        await expect(page.getByRole("searchbox", { name: "Filter bots" })).toBeVisible();
        samePlaces(before, await onScreen(page));
        // The easings made: rows that start past where the list ended, on opacity and transform
        // alone. The row whose top showed, faded, is among those on screen, which stay.
        const made = await page.evaluate(() =>
          document
            .getAnimations()
            .filter((animation) => animation.id === "rail-reveal")
            .map((animation) => {
              const effect = animation.effect as KeyframeEffect;
              const target = effect.target as HTMLElement;
              return {
                top: target.getBoundingClientRect().top,
                properties: [
                  ...new Set(
                    effect
                      .getKeyframes()
                      .flatMap((frame) =>
                        Object.keys(frame).filter(
                          (key) =>
                            !["offset", "computedOffset", "easing", "composite"].includes(key),
                        ),
                      ),
                  ),
                ],
              };
            }),
        );
        for (const each of made) {
          expect(each.top).toBeGreaterThanOrEqual(shownTo - 0.5);
          expect(
            each.properties.every((property) => ["opacity", "transform"].includes(property)),
          ).toBe(true);
        }
        if (height === 900) expect(made.length).toBeGreaterThan(0);
        else expect(made).toEqual([]);
        await page.evaluate(() => {
          (window as unknown as { animateAgain: () => void }).animateAgain();
          for (const animation of document.getAnimations())
            if (animation.id === "rail-reveal") animation.finish();
        });
        await railStill(page);
        samePlaces(before, await onScreen(page));

        await back(page).click();
        await expect(page.locator(".rail-tasks")).toBeVisible();
        samePlaces(before, await onScreen(page));
        await railStill(page);
        samePlaces(before, await onScreen(page));
        await expect(allRow(page)).toBeVisible();
      });
    }

    test("All N bots pressed again mid-way, either way, ends where the last press says with the rows on screen in place", async ({
      page,
    }) => {
      await openFixture(page, `scene=bots-16&${OTTO_DISK}`);
      await settled(page);
      await roster(page).evaluate((list) => (list.scrollTop = 96));
      await settled(page);
      const before = await onScreen(page);
      // Open, then closed at once.
      await allRow(page).click();
      await back(page).click();
      await expect(page.locator(".rail-tasks")).toBeVisible();
      samePlaces(before, await onScreen(page));
      await railStill(page);
      samePlaces(before, await onScreen(page));
      // Closed, then open at once.
      await allRow(page).click();
      await settled(page);
      await back(page).click();
      await allRow(page).click();
      await expect(page.getByRole("searchbox", { name: "Filter bots" })).toBeVisible();
      samePlaces(before, await onScreen(page));
      await railStill(page);
      samePlaces(before, await onScreen(page));
      // Every row whole and still.
      expect(
        await roster(page).evaluate((list) =>
          [...list.querySelectorAll(".bot-group")].every((row) => {
            const style = getComputedStyle(row);
            return style.opacity === "1" && style.transform === "none";
          }),
        ),
      ).toBe(true);
    });

    test("the arrow keys keep the focused bot in view, clear of the fade", async ({ page }) => {
      await openFixture(page, `scene=bots-16&${OTTO_DISK}`);
      await settled(page);
      const first = roster(page).locator("button[data-bot]").first();
      await first.focus();
      for (let step = 0; step < 12; step += 1) {
        await page.keyboard.press("ArrowDown");
        const shown = await page.evaluate(() => {
          const row = document.activeElement as HTMLElement;
          const list = row.closest<HTMLElement>(".rail-roster");
          if (!list) return true;
          const box = list.getBoundingClientRect();
          const at = row.getBoundingClientRect();
          const fade = list.hasAttribute("data-more-below")
            ? parseFloat(getComputedStyle(list).getPropertyValue("--rail-roster-fade"))
            : 0;
          return at.top >= box.top - 0.5 && at.bottom <= box.bottom - fade + 0.5;
        });
        expect(shown, `step ${step + 1}`).toBe(true);
      }
      expect(await roster(page).evaluate((list) => list.scrollTop)).toBeGreaterThan(0);
    });

    test("a bot row dragged to the list's foot scrolls the list", async ({ page }) => {
      await openFixture(page, `scene=rail-write&${OTTO_DISK}`);
      await crowd(page, 16);
      const row = roster(page).locator(".bot-group").first();
      const at = (await row.boundingBox())!;
      const box = (await roster(page).boundingBox())!;
      await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
      await page.mouse.down();
      await page.mouse.move(at.x + at.width / 2, box.y + box.height - 3, { steps: 8 });
      await expect.poll(() => roster(page).evaluate((list) => list.scrollTop)).toBeGreaterThan(0);
      await page.keyboard.press("Escape");
      await page.mouse.up();
    });

    test("Settled, closed, sits at the block's foot just above Routines, for a short list and a long one; open, it sits after the tasks, and over a short list it rises there on transform alone", async ({
      page,
    }) => {
      for (const height of [900, 1300]) {
        await page.setViewportSize({ width: 1440, height });
        // A short list: 5 rows.
        await openFixture(page, "scene=rail-bots-9&bot=pip");
        await settled(page);
        let block = await blockOf(page);
        expect(block.overflows).toBe(false);
        expect(block.fromFoot!).toBeGreaterThanOrEqual(0);
        expect(block.fromFoot!).toBeLessThanOrEqual(block.footRoom);
        expect(block.aboveRoutines).toBe(true);
        expect(block.afterTasks!).toBeGreaterThan(6);
        // The rise held where it starts as it is made, read, and let go, however slow the runner.
        await page.evaluate(() => {
          const made: string[][] = [];
          (window as unknown as { settledMade: string[][] }).settledMade = made;
          const animate = Element.prototype.animate;
          Element.prototype.animate = function (frames, options) {
            const animation = animate.call(this, frames, options);
            if (animation.id === "settled-rise") {
              animation.pause();
              const keys = (animation.effect as KeyframeEffect)
                .getKeyframes()
                .flatMap((frame) => Object.keys(frame))
                .filter(
                  (key) => !["offset", "computedOffset", "easing", "composite"].includes(key),
                );
              made.push([...new Set(keys)]);
              animation.finish();
            }
            return animation;
          };
        });
        await page.getByRole("button", { name: /^Settled/ }).click();
        const made = () =>
          page.evaluate(() => (window as unknown as { settledMade: string[][] }).settledMade);
        await expect.poll(made).toEqual([["transform"]]);
        await railStill(page);
        block = await blockOf(page);
        expect(block.afterTasks).toBe(6);

        // A long list: Settled held at the foot while the tasks scroll above it.
        await openFixture(page, `scene=rail-write&${OTTO_DISK}`);
        await crowd(page, 9);
        await page.getByTestId("task-list").getByRole("button", { name: "Show all 15" }).click();
        // At the top of the list, the tasks going on under Settled.
        await page.locator(".rail-tasks").evaluate((block) => (block.scrollTop = 0));
        await settled(page);
        block = await blockOf(page);
        expect(block.overflows).toBe(true);
        expect(block.fromFoot!).toBeGreaterThanOrEqual(0);
        expect(block.fromFoot!).toBeLessThanOrEqual(block.footRoom);
        expect(block.aboveRoutines).toBe(true);
        // Open, as before: the block brings its first rows into view.
        await page.getByRole("button", { name: /^Settled/ }).click();
        await expect(page.getByTestId("archived-task").first()).toBeInViewport();
        block = await blockOf(page);
        expect(block.scrollTop).toBeGreaterThan(0);
        expect(block.afterTasks).toBe(6);
      }
    });

    test("folded, the list is every bot's picture and offers nothing more; unfolded, it fills its room again", async ({
      page,
    }) => {
      await openFixture(page, `scene=bots-16&${OTTO_DISK}`);
      await settled(page);
      const fit = () =>
        roster(page).evaluate((list) => list.style.getPropertyValue("--rail-roster-fit"));
      expect(await fit()).not.toBe("");
      await page.getByRole("button", { name: "Collapse sidebar" }).click();
      const rail = page.getByRole("navigation", { name: "Bots" });
      await expect(rail).toHaveAttribute("data-width", "pictures");
      await railStill(page);
      await settled(page);
      expect(await fit()).toBe("");
      await expect(roster(page)).not.toHaveAttribute("data-more-below", "");
      await expect(page.locator(".rail-all-bots")).toHaveCount(0);
      await page.getByRole("button", { name: "Expand sidebar" }).click();
      await expect(rail).not.toHaveAttribute("data-width", "pictures");
      await expect(allRow(page)).toBeVisible();
      await settled(page);
      expect(await fit()).not.toBe("");
      const cut = await cutOf(page);
      expect(cut.openWhole).toBe(true);
      expect(cut.cutWords).toEqual([]);
    });
  });

  test.describe("under reduced motion", () => {
    test.use({ ...contextFor(WIDE, "dark"), reducedMotion: "reduce" });

    test("All N bots and Settled move nothing", async ({ page }) => {
      await openFixture(page, "scene=rail-bots-9&bot=pip");
      await settled(page);
      await page.evaluate(() => {
        const seen: string[] = [];
        (window as unknown as { seen: string[] }).seen = seen;
        const animate = Element.prototype.animate;
        Element.prototype.animate = function (frames, options) {
          const animation = animate.call(this, frames, options);
          seen.push(animation.id);
          return animation;
        };
      });
      await allRow(page).click();
      await back(page).click();
      await allRow(page).click();
      await back(page).click();
      await page.setViewportSize({ width: 1440, height: 1300 });
      await expect(page.locator(".rail-all-bots")).toHaveCount(0);
      await page.getByRole("button", { name: /^Settled/ }).click();
      await expect(page.getByRole("button", { name: /^Settled/ })).toHaveAttribute(
        "aria-expanded",
        "true",
      );
      expect(await blockOf(page).then((block) => block.afterTasks)).toBe(6);
      const seen = await page.evaluate(() =>
        (window as unknown as { seen: string[] }).seen.filter((id) =>
          ["rail-reveal", "settled-rise"].includes(id),
        ),
      );
      expect(seen).toEqual([]);
    });
  });

  test.describe("phone width", () => {
    test.use(contextFor(PHONE, "dark"));

    test("the same rules at phone width, for 5 bots and 16: the tasks keep their reserve, All N bots only while the list scrolls, the open bot in view", async ({
      page,
    }) => {
      for (const [scene, total] of [
        ["rail-write", 5],
        ["bots-16", 16],
      ] as const) {
        await openFixture(page, `scene=${scene}&bot=pip`);
        const toBots = page.getByRole("button", { name: "Back to bots" });
        if (await toBots.isVisible()) await toBots.click();
        await expect(roster(page)).toBeVisible();
        await settled(page);
        const cut = await cutOf(page);
        expect(cut.cutWords).toEqual([]);
        expect(cut.openWhole).toBe(true);
        expect(cut.faded).toBe(cut.scrolls);
        await expect(page.locator(".rail-all-bots")).toHaveCount(cut.scrolls ? 1 : 0);
        if (total === 16) {
          expect(cut.scrolls).toBe(true);
          await expect(allRow(page)).toHaveAccessibleName("Show all 16 bots");
        }
        const block = await blockOf(page);
        expect(block.height).toBeGreaterThanOrEqual(block.least - 0.5);
      }
    });
  });
});
