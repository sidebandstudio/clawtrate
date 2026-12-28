// The transcript follows its end through the ordering that left it short in
// F-068, F-456 and F-471's failing frames (#219), driven step by step rather
// than left to the machine's timing. The end is followed: the resize observer
// puts the scroll at the end, which queues a scroll event for the next frame.
// Before that frame, the end moves up (the content shrinks, or the view grows),
// a layout runs, and the content grows. Had the browser clamped the scroll to
// the smaller end, the queued event would report the clamped place against the
// grown content, ahead of the resize observer, and read as the reader moving up.
import { test, expect, type Page } from "@playwright/test";
import { contextFor, openFixture, OTTO_DISK, settle, SIZES, THEMES } from "./fixture.ts";

const PHONE = SIZES.find((size) => size.phone)!;

const SCENES = [
  { rows: "F-068", scene: "composer" },
  { rows: "F-471", scene: "queued-refused" },
];

/**
 * The recorded steps: the content 24 px shorter, then 167 px taller (F-068's
 * 2058, 2034, 2201), or the view 30 px taller and the content 177 px taller,
 * as when a composer note leaves while a card arrives.
 */
const ORDERINGS = {
  "the content shrinks, then grows": { shrink: 24, view: 0, grow: 167 },
  "the view grows, then the content grows": { shrink: 0, view: 30, grow: 177 },
};
type Ordering = (typeof ORDERINGS)[keyof typeof ORDERINGS];

/** The growth that the resize observer follows, queueing the scroll event. */
const PIN = 24;

/**
 * Runs the ordering and returns each following frame's scroll position and how
 * far it sits above the end. The view starts shorter by the ordering's growth,
 * and a spacer at the end of the content grows by PIN. The resize observer
 * follows that; a second observer, created after the transcript's so it runs
 * after it in the same frame, then takes the steps. Its changes reach the
 * transcript's observer only in the next frame, after the queued scroll event.
 */
async function drive(page: Page, ordering: Ordering) {
  const transcript = page.getByTestId("transcript");
  await transcript.evaluate((element, view) => {
    const spacer = document.createElement("div");
    spacer.dataset.followSpacer = "";
    element.firstElementChild!.append(spacer);
    element.style.marginBottom = `${view}px`;
  }, ordering.view);
  await settle(page);
  return afterGrowth(page, PIN, ordering);
}

type Frame = { top: number; short: number };

/** Sample throughout the change and for ten frames after the observer receives the final size. */
const afterGrowth = (
  page: Page,
  px: number,
  ordering: Ordering | { shortBy: number } | null = null,
) =>
  page.getByTestId("transcript").evaluate(
    (element, { px, ordering }) =>
      new Promise<{ frames: Frame[]; afterResize: Frame[] }>((resolve) => {
        const inner = element.firstElementChild!;
        let spacer = inner.querySelector<HTMLElement>("[data-follow-spacer]");
        if (!spacer) {
          spacer = document.createElement("div");
          spacer.dataset.followSpacer = "";
          inner.append(spacer);
        }
        const height = (Number.parseFloat(spacer.style.height) || 0) + px;
        const frames: Frame[] = [];
        let resizedAt: number | null = null;
        const observer = new ResizeObserver(() => {
          if (ordering && "shrink" in ordering) {
            spacer.style.height = `${height - ordering.shrink}px`;
            element.style.marginBottom = "";
            void element.scrollHeight;
            spacer.style.height = `${height - ordering.shrink + ordering.grow}px`;
            ordering = null;
            return;
          }
          // The transcript's observer was registered first and has now seen the final size.
          observer.disconnect();
          resizedAt = frames.length;
        });
        observer.observe(inner);
        // Scroll and grow in one task, before the browser reports the scroll.
        if (ordering && "shortBy" in ordering)
          element.scrollTop = element.scrollHeight - element.clientHeight - ordering.shortBy;
        spacer.style.height = `${height}px`;
        const frame = () => {
          const top = element.scrollTop;
          frames.push({ top, short: element.scrollHeight - top - element.clientHeight });
          if (resizedAt !== null && frames.length - resizedAt === 10) {
            resolve({ frames, afterResize: frames.slice(resizedAt) });
          } else {
            requestAnimationFrame(frame);
          }
        };
        requestAnimationFrame(frame);
      }),
    { px, ordering },
  );

const atEnd = (page: Page) =>
  expect
    .poll(() =>
      page
        .getByTestId("transcript")
        .evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight),
    )
    .toBeLessThanOrEqual(1);

for (const theme of THEMES) {
  test.describe(`following the end, phone ${theme}`, () => {
    test.use(contextFor(PHONE, theme));

    for (const { rows, scene } of SCENES) {
      for (const [name, ordering] of Object.entries(ORDERINGS)) {
        test(`${rows}: ${scene}, ${name}`, async ({ page }) => {
          await openFixture(page, `scene=${scene}&${OTTO_DISK}&panel=closed`, theme);
          await atEnd(page);
          const { afterResize } = await drive(page, ordering);
          const shorts = afterResize.map(({ short }) => short);
          expect(
            shorts.every((short) => short <= 1),
            `px short of the end after the resize, frame by frame: ${shorts}`,
          ).toBe(true);
        });
      }
    }

    for (const [name, ordering] of Object.entries(ORDERINGS)) {
      test(`a reader who scrolls up keeps their place when ${name}`, async ({ page }) => {
        await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`, theme);
        await atEnd(page);
        const transcript = page.getByTestId("transcript");
        const top = await transcript.evaluate((element) => {
          element.scrollTop -= 200;
          return element.scrollTop;
        });
        await settle(page);
        const tops = (await drive(page, ordering)).frames.map((frame) => frame.top);
        expect(tops, "the reader's scroll position, frame by frame").toEqual(tops.map(() => top));
      });
    }

    test("#6787: a reply arriving as the reader reaches the end stays in view", async ({
      page,
    }) => {
      await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`, theme);
      const transcript = page.getByTestId("transcript");
      await atEnd(page);
      await transcript.evaluate((element) => (element.scrollTop -= 180));
      await settle(page);

      // Stop a pixel short. This reply must leave the reader there.
      const short = await afterGrowth(page, 100, { shortBy: 1 });
      expect(short.afterResize.map((frame) => frame.short)).toEqual(Array(10).fill(101));

      // Reach the end just as the next reply arrives, then let it grow again.
      const returned = await afterGrowth(page, 100, { shortBy: 0 });
      const more = await afterGrowth(page, 100);
      for (const { afterResize } of [returned, more])
        expect(afterResize.map((frame) => frame.short)).toEqual(Array(10).fill(0));
    });

    test("#6787: Show all holds the line through a reply during the press", async ({ page }) => {
      await openFixture(page, `scene=message-long&${OTTO_DISK}&panel=closed&gateway=on`, theme);
      const transcript = page.getByTestId("transcript");
      const all = transcript.getByTestId("show-all").last();
      await atEnd(page);
      await all.hover();
      await settle(page);
      const end = await transcript.evaluate((element) => element.scrollTop);
      await page.mouse.down();
      const pressed = await afterGrowth(page, 80);
      expect(pressed.afterResize.map(({ top }) => top)).toEqual(Array(10).fill(end));
      await page.mouse.up();
      await expect(transcript).toContainText("That is the whole plan, box by box.");
      await settle(page);
      const opened = await transcript.evaluate((element) => element.scrollTop);
      expect(opened).toBeCloseTo(end + 80, 0);
      const { afterResize } = await afterGrowth(page, 100);
      expect(afterResize.map(({ top }) => top)).toEqual(Array(10).fill(opened));
    });

    test("#3402: a scroll up of a pixel or more stops following, however near the end", async ({
      page,
    }) => {
      await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`, theme);
      const transcript = page.getByTestId("transcript");
      for (const px of [1, 12, 48, 95, 96, 97]) {
        await transcript.evaluate((element) => (element.scrollTop = element.scrollHeight));
        await atEnd(page);
        const top = await transcript.evaluate((element, px) => {
          element.scrollTop -= px;
          return element.scrollTop;
        }, px);
        await settle(page);
        const tops = (await afterGrowth(page, 109)).frames.map((frame) => frame.top);
        expect(tops, `scrolled up ${px} px, the reader's place frame by frame`).toEqual(
          tops.map(() => top),
        );
      }
      // Rounding at the end is not the reader's: the end is still followed.
      await transcript.evaluate((element) => (element.scrollTop = element.scrollHeight));
      await atEnd(page);
      await transcript.evaluate((element) => (element.scrollTop -= 0.4));
      await settle(page);
      const shorts = (await afterGrowth(page, 109)).afterResize.map(({ short }) => short);
      expect(
        shorts.every((short) => short <= 1),
        `px short of the end, frame by frame: ${shorts}`,
      ).toBe(true);
    });

    // CodeRabbit's case on #222: the held line stops following, the reader comes
    // back to the end, then scrolls up. Nothing left from the earlier following
    // interval may take that scroll for the browser's and pull the reader back.
    test("a reader who scrolls up after a held line and a return to the end stays there", async ({
      page,
    }) => {
      // A gateway's, whose cards stand among the bot's words (#4730): a line to hold there.
      await openFixture(
        page,
        `scene=composer&${OTTO_DISK}&panel=closed&commands=show&gateway=on`,
        theme,
      );
      await atEnd(page);
      const transcript = page.getByTestId("transcript");
      const tops = (frames: Array<{ top: number }>) => frames.map(({ top }) => top);

      // The reader opens a card in view, and the content grows under it: its
      // line is held at the top and following stops (section 18).
      await transcript
        .locator("details.card.action > summary")
        .filter({ hasText: "Edited disk-2026-11-16.md" })
        .click();
      await settle(page);
      const { frames: held } = await afterGrowth(page, 1500);
      const heldTop = held.at(-1)!.top;
      expect(held.at(-1)!.short, "the held line stops following").toBeGreaterThan(96);
      const { frames: grown } = await afterGrowth(page, 300);
      expect(tops(grown), "the held place, while the content grows").toEqual(
        grown.map(() => heldTop),
      );

      // Back at the end, following resumes; the reader then scrolls up past
      // the follow distance, still below where the line was held.
      await transcript.evaluate((element) => (element.scrollTop = element.scrollHeight));
      await atEnd(page);
      const top = await transcript.evaluate((element) => {
        element.scrollTop -= 150;
        return element.scrollTop;
      });
      expect(top).toBeGreaterThan(heldTop);
      const { frames: watched } = await afterGrowth(page, 0);
      expect(tops(watched), "the reader's scroll position, frame by frame").toEqual(
        watched.map(() => top),
      );
      const { frames: growing } = await afterGrowth(page, 100);
      expect(tops(growing), "the reader's place while the content grows").toEqual(
        growing.map(() => top),
      );

      // Only once the reader is back at the end is the end followed again.
      await transcript.evaluate((element) => (element.scrollTop = element.scrollHeight));
      await atEnd(page);
      const followed = (await afterGrowth(page, 100)).afterResize.map(({ short }) => short);
      expect(
        followed.every((short) => short <= 1),
        `px short of the end, frame by frame: ${followed}`,
      ).toBe(true);
    });
  });
}

test.describe("following with an open card", () => {
  test.use(contextFor(SIZES.find((size) => size.name === "1440")!));

  test("#6787: returning as a tall reply arrives keeps an opened card in view", async ({
    page,
  }) => {
    await openFixture(
      page,
      `scene=composer&${OTTO_DISK}&panel=closed&commands=show&gateway=on`,
      "dark",
    );
    const transcript = page.getByTestId("transcript");
    const line = transcript
      .locator("details.card.action > summary")
      .filter({ hasText: "Edited disk-2026-11-16.md" });
    await line.click();
    await settle(page);
    await transcript.evaluate((element) => (element.scrollTop -= 100));
    await settle(page);
    // The heading is still visible at the old end. Keep it when following
    // the new reply would put it above the reading line.
    await afterGrowth(page, 1200, { shortBy: 0 });
    await expect(line).toBeInViewport();
    const opened = (await line.boundingBox())!.y;
    await afterGrowth(page, 100);
    expect((await line.boundingBox())!.y).toBeCloseTo(opened, 0);
  });
});

// Content above a reader reading back grows in the same turn as their scroll: the place holds the
// growth and the scroll moves it, each once (#269).
test.describe("growth above and a scroll together", () => {
  test.use(contextFor(PHONE));

  const CASES = [
    { name: "content above grows 120 px and the reader scrolls up 32 px", grow: 120, scroll: -32 },
    { name: "content above grows 120 px", grow: 120, scroll: 0 },
    { name: "the reader scrolls up 32 px", grow: 0, scroll: -32 },
  ];
  for (const { name, grow, scroll } of CASES) {
    test(`#3399: ${name}: the offset changes by ${grow + scroll} px`, async ({ page }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&long=100&panel=closed`);
      await expect(page.getByTestId("transcript-turn")).toHaveCount(100, { timeout: 20_000 });
      const transcript = page.getByTestId("transcript");
      await transcript.evaluate((element) => (element.scrollTop -= 1500));
      await settle(page);
      const moved = await transcript.evaluate(
        (element, { grow, scroll }) =>
          new Promise<number>((resolve) => {
            const before = element.scrollTop;
            const first = element.querySelector<HTMLElement>("[data-item]")!;
            first.style.paddingBottom = `${grow}px`;
            element.scrollTop += scroll;
            let frames = 0;
            requestAnimationFrame(function wait() {
              if (++frames < 8) requestAnimationFrame(wait);
              else resolve(element.scrollTop - before);
            });
          }),
        { grow, scroll },
      );
      expect(Math.abs(moved - (grow + scroll))).toBeLessThanOrEqual(1);
    });
  }
});
