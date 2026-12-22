// The top of a long conversation whose latest page of history begins inside a run of many actions
// (#1670), at desktop and phone width, dark first, with commands hidden, as by default, so no run
// line is drawn (#3888). Read on to the run's start, the person's message heads the conversation.
// A page that begins inside the run with no
// way to read before it shows the run's rows alone, as every such page did before; one whose
// earlier pages couldn't be read says so in one line above it. Reaching the top of a conversation
// with more before it reads the page before, the reader's place kept, and no time is drawn over an
// item that draws nothing.
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  holdFromStart,
  openFixture,
  OTTO_DISK,
  release,
  settle,
  SIZES,
  THEMES,
} from "./fixture.ts";

const SHOWN = SIZES.filter((size) => size.name === "1440" || size.phone);
const SCENES = [
  {
    scene: "history-run-start",
    ready: async (page: Page) => {
      await expect(
        page.getByTestId("transcript").locator('.msg[data-role="user"]').first(),
      ).toContainText("Please look through all the trail notes");
      await expect(page.getByTestId("earlier-not-shown")).toHaveCount(0);
    },
  },
  {
    scene: "history-earlier-not-shown",
    ready: (page: Page) =>
      expect(page.getByTestId("earlier-not-shown")).toHaveText(
        "Earlier messages aren't shown here.",
      ),
  },
  {
    scene: "history-actions-first",
    ready: (page: Page) =>
      expect(page.getByTestId("earlier-not-shown")).toHaveText(
        "Earlier messages aren't shown here.",
      ),
  },
  {
    scene: "history-load-earlier",
    // Its top is reached, by the scroll below or with the top in view: the page before is read.
    ready: async (page: Page) => {
      await page.getByTestId("transcript").evaluate((element) => (element.scrollTop = 0));
      await expect(
        page.getByTestId("transcript").locator('.msg[data-role="user"]').first(),
      ).toContainText("Please look through all the trail notes");
    },
  },
  {
    scene: "history-cut-in-run",
    ready: async (page: Page) => {
      await expect(
        page.getByTestId("transcript").locator('.msg[data-role="assistant"]').first(),
      ).toBeVisible();
      await expect(page.getByTestId("earlier-not-shown")).toHaveCount(0);
    },
  },
];

for (const theme of [...THEMES].reverse()) {
  for (const size of SHOWN) {
    test.describe(`earlier history ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));
      for (const { scene, ready } of SCENES) {
        test(`#1670: the top of ${scene}`, async ({ page }) => {
          await openFixture(page, `scene=${scene}&${OTTO_DISK}&panel=closed`, theme);
          await ready(page);
          const transcript = page.getByTestId("transcript");
          await expect(transcript.locator('.msg[data-role="assistant"]').first()).toBeVisible();
          await expect(transcript.getByTestId("run-line")).toHaveCount(0);
          // The top of the conversation: where the reader scrolls up to.
          await expect
            .poll(async () => {
              await transcript.evaluate((element) => (element.scrollTop = 0));
              await settle(page);
              return transcript.evaluate((element) => element.scrollTop);
            })
            .toBe(0);
          await expect(page.getByTestId("earlier-loading")).toHaveCount(0);
          await page.evaluate(() => document.fonts.ready);
          await expect(page).toHaveScreenshot(`${scene}-${theme}-${size.name}.png`);
        });
      }
    });
  }
}

test.describe("reaching the top (#1670)", () => {
  const phone = SIZES.find((size) => size.phone)!;
  // A short view, so what is shown is taller than it and the reader is not at the end.
  test.use({ ...contextFor(phone), viewport: { width: phone.width, height: 560 } });

  test("#1670: reaching the top reads the messages before, the reader's place kept", async ({
    page,
  }) => {
    // The read of the page before is held from the start. The view opens at the end, and where
    // that is within reach of its top it asks by itself as it opens, before a hold made after
    // the opening could catch the answer (#1716). Asked then or at the scroll below, the answer
    // waits for the release.
    await holdFromStart(page);
    await openFixture(page, `scene=history-load-earlier&${OTTO_DISK}&panel=closed`);
    const transcript = page.getByTestId("transcript");
    const second = transcript.locator(".msg .bubble", { hasText: "Which of the six are shaded?" });
    await expect(second).toBeVisible();
    expect(
      await transcript.evaluate((element) => element.scrollHeight > element.clientHeight + 100),
    ).toBe(true);
    await transcript.evaluate((element) => (element.scrollTop = 0));
    await expect(page.getByTestId("earlier-loading")).toHaveText("Loading earlier messages…");
    await settle(page);
    const before = (await second.boundingBox())!.y;
    await release(page);
    await expect(
      transcript.locator(".msg .bubble", { hasText: "Please look through all the trail notes" }),
    ).toHaveCount(1);
    await expect(page.getByTestId("earlier-loading")).toHaveCount(0);
    await settle(page);
    // What the reader was looking at is where it was; what came before is above it.
    expect(Math.abs((await second.boundingBox())!.y - before)).toBeLessThanOrEqual(4);
    expect(await transcript.evaluate((element) => element.scrollTop)).toBeGreaterThan(100);
  });

  test("#3399: earlier messages read while the last message grows keep the reader's place", async ({
    page,
  }) => {
    await holdFromStart(page);
    await openFixture(page, `scene=history-load-earlier&${OTTO_DISK}&panel=closed`);
    const transcript = page.getByTestId("transcript");
    const second = transcript.locator(".msg .bubble", { hasText: "Which of the six are shaded?" });
    await expect(second).toBeVisible();
    await transcript.evaluate((element) => (element.scrollTop = 0));
    await expect(page.getByTestId("earlier-loading")).toHaveText("Loading earlier messages…");
    await settle(page);
    // The drawing that brings the page before also makes the last message 186 px taller: every
    // row's id names its place on the page, so the first row's id changing marks that drawing.
    await transcript.evaluate((element) => {
      const ids = [...element.querySelectorAll<HTMLElement>("[data-item]")].map(
        (each) => each.dataset.item!,
      );
      const last = ids.at(-1)!.replace(/:\d+$/, ":");
      const style = document.createElement("style");
      style.textContent = `.transcript:not(:has([data-item="${ids[0]}"])) [data-item^="${last}"] { padding-bottom: 186px; }`;
      document.head.append(style);
    });
    const before = (await second.boundingBox())!.y;
    await release(page);
    await expect(
      transcript.locator(".msg .bubble", { hasText: "Please look through all the trail notes" }),
    ).toHaveCount(1);
    await expect(page.getByTestId("earlier-loading")).toHaveCount(0);
    await settle(page);
    expect(Math.abs((await second.boundingBox())!.y - before)).toBeLessThanOrEqual(1);
  });

  test("#1670: no time is drawn over an item that draws nothing", async ({ page }) => {
    await openFixture(page, `scene=history-actions-first&${OTTO_DISK}&panel=closed`);
    const transcript = page.getByTestId("transcript");
    await expect(transcript.locator('.msg[data-role="assistant"]').first()).toBeVisible();
    const stamps = await transcript.locator(".stamp").evaluateAll((all) =>
      all.map((stamp) => ({
        shown: stamp.checkVisibility(),
        overNothing: stamp.nextElementSibling?.matches(".turn:empty, .stamp") === true,
      })),
    );
    // The scene has a time over an item that draws nothing, and it isn't drawn.
    expect(stamps.filter((stamp) => stamp.overNothing)).not.toHaveLength(0);
    expect(stamps.filter((stamp) => stamp.overNothing && stamp.shown)).toEqual([]);
  });
});
