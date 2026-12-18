// Pictures larger than the host hands a viewer whole (5 MiB), drawn all the same: your message with
// a 6.1 MiB picture, the same after the page is loaded again, and the bot's reply with a 5.5 MiB
// one. Each is read a piece at a time and drawn from a copy this device makes, no longer than
// 2048 pixels on its long side; none is a file row. The pictures are made byte for byte
// (packages/core/test/big-picture-fixture.ts); the live check, on the engine, is
// e2e-engine/files-pictures.spec.ts.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, picture, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const MINE = "Your picture: hike.png";
const BOTS = "A picture the bot handed over";

const open = (page: Page, theme: "light" | "dark") =>
  openFixture(page, `scene=pictures-big&${OTTO_DISK}&panel=closed`, theme);

/** The picture is drawn, from a copy 2048 pixels on its long side: never the whole. */
async function drawnReduced(page: Page, name: string, height: number) {
  const img = page.getByRole("img", { name }).first();
  await expect
    .poll(() =>
      img.evaluate((each: HTMLImageElement) =>
        each.complete ? [each.naturalWidth, each.naturalHeight] : null,
      ),
    )
    .toEqual([2048, height]);
}

/** Your message's picture is drawn, and no file of the conversation is a file row. */
async function yoursDrawn(page: Page) {
  const mine = page.getByTestId("transcript-turn").filter({ hasText: "view from the hike" });
  await expect(mine.getByTestId("sent-picture")).toHaveAttribute("data-state", "shown");
  // 2600 × 819, made 2048 long.
  await drawnReduced(page, MINE, 645);
  await drawnReduced(page, BOTS, 683);
  await expect(page.getByTestId("sent-file")).toHaveCount(0);
  await mine.scrollIntoViewIfNeeded();
}

for (const [size, theme] of [
  [WIDE, "dark"],
  [WIDE, "light"],
  [PHONE, "dark"],
] as const) {
  test.describe(`big pictures ${size.name} ${theme}`, () => {
    test.use(contextFor(size, theme));

    test("#3358: your message with a 6.1 MiB picture draws the picture", async ({ page }) => {
      await open(page, theme);
      await yoursDrawn(page);
      await picture(page, `big-pictures-sent-${theme}-${size.name}.png`);
    });

    test("#3358: your 6.1 MiB picture is drawn again after the page loads again", async ({
      page,
    }) => {
      await open(page, theme);
      await yoursDrawn(page);
      await page.reload();
      await page.locator(".app").waitFor();
      await yoursDrawn(page);
      await picture(page, `big-pictures-reloaded-${theme}-${size.name}.png`);
    });
  });
}

test.describe("big pictures from the bot", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#3358: the bot's 5.5 MiB picture draws in its reply, never as a file", async ({ page }) => {
    await open(page, "dark");
    const reply = page
      .getByTestId("picture")
      .filter({ has: page.getByRole("img", { name: BOTS }) });
    await expect(reply).toHaveAttribute("data-state", "shown");
    // 2400 × 800, made 2048 long.
    await drawnReduced(page, BOTS, 683);
    await drawnReduced(page, MINE, 645);
    await reply.scrollIntoViewIfNeeded();
    await picture(page, "big-pictures-bot-dark-1440.png");
  });

  test("#3358: each picture is read a piece at a time, and your words stay as written", async ({
    page,
  }) => {
    await open(page, "dark");
    await yoursDrawn(page);
    const reads = await page.evaluate(() =>
      (
        window as unknown as {
          clawtrateFixture: { sent: Array<{ type: string; offset?: number }> };
        }
      ).clawtrateFixture.sent
        .filter((command) => command.type.endsWith("Picture"))
        .map((command) => `${command.type} ${command.offset ?? 0}`),
    );
    // 6.1 MiB in pieces of 512 KiB is 13 reads; 5.5 MiB is 11.
    expect(reads.filter((read) => read.startsWith("readSentPicture"))).toHaveLength(13);
    expect(reads.filter((read) => read.startsWith("readChatPicture"))).toHaveLength(11);
    const mine = page.getByTestId("transcript-turn").filter({ hasText: "view from the hike" });
    await expect(mine.locator(".bubble")).toHaveText(
      "here's the view from the hike, can you make a banner from it?",
    );
  });
});

/**
 * In the page, before it loads: every picture worker's answer is kept from the page until the
 * check lets it through (`window.letPicturesThrough`), so a reduction is under way, its bytes all
 * read and in its worker, for as long as the check says. How many picture workers were made.
 */
async function holdPictureWorkers(page: Page) {
  await page.addInitScript(() => {
    const Real = window.Worker;
    const held: (() => void)[] = [];
    let through = false;
    const seen = window as unknown as {
      pictureWorkers: number;
      letPicturesThrough: () => void;
    };
    seen.pictureWorkers = 0;
    seen.letPicturesThrough = () => {
      through = true;
      for (const each of held.splice(0)) each();
    };
    window.Worker = class extends Real {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        if (options?.name !== "picture") return;
        seen.pictureWorkers += 1;
        let listener: ((event: MessageEvent) => void) | null = null;
        Object.defineProperty(this, "onmessage", {
          get: () => listener,
          set: (given: ((event: MessageEvent) => void) | null) => {
            listener = given;
            super.onmessage = (event: MessageEvent) => {
              if (through) listener?.call(this, event);
              else held.push(() => listener?.call(this, event));
            };
          },
        });
      }
    } as typeof Worker;
  });
}

test.describe("#3358: a conversation with three 30 MiB pictures", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#3358: it scrolls and answers keys while each picture is reduced in a worker of its own, then shows each once", async ({
    page,
  }) => {
    // Three 30 MiB pictures, made in the fixture's page and read 180 pieces in all.
    test.slow();
    await holdPictureWorkers(page);
    await openFixture(page, `scene=pictures-huge&${OTTO_DISK}&panel=closed`, "dark");
    const pictures = page.getByTestId("sent-picture");
    await expect(pictures).toHaveCount(3);
    const reads = () =>
      page.evaluate(() =>
        (
          window as unknown as {
            clawtrateFixture: {
              sent: Array<{ type: string; messageKey?: string; offset?: number }>;
            };
          }
        ).clawtrateFixture.sent.filter((command) => command.type === "readSentPicture"),
      );
    // Scroll from the first message to the last: each picture is asked for once it is on screen.
    const transcript = page.getByTestId("transcript");
    await transcript.evaluate((element) => {
      const scroller = element.closest(".transcript-scroll") ?? element.parentElement ?? element;
      scroller.scrollTop = 0;
    });
    for (const n of [1, 2, 3]) {
      const turn = page.getByTestId("transcript-turn").filter({ hasText: `photo ${n} of 3` });
      await turn.scrollIntoViewIfNeeded();
      await expect
        .poll(async () => (await reads()).some((read) => read.messageKey === `huge-${n}:user`), {
          timeout: 30_000,
        })
        .toBe(true);
    }
    // Every piece of all three is read, 60 a picture, and each is in its worker, held there.
    await expect.poll(async () => (await reads()).length, { timeout: 60_000 }).toBe(180);
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as { pictureWorkers: number }).pictureWorkers),
      )
      .toBe(3);
    await expect(pictures.and(page.locator('[data-state="loading"]'))).toHaveCount(3);
    // While all three are being reduced, the conversation answers a key: Search opens, and closes.
    await page.keyboard.press("ControlOrMeta+K");
    await expect(page.getByTestId("search-palette")).toBeVisible();
    await expect(pictures.and(page.locator('[data-state="loading"]'))).toHaveCount(3);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("search-palette")).toBeHidden();
    // Let the reductions through: each picture is shown from its copy, 2048 long.
    await page.evaluate(() =>
      (window as unknown as { letPicturesThrough: () => void }).letPicturesThrough(),
    );
    await expect(pictures.and(page.locator('[data-state="shown"]'))).toHaveCount(3, {
      timeout: 60_000,
    });
    for (const n of [1, 2, 3]) {
      const img = page.getByRole("img", { name: `Your picture: ridge-${n}.png` });
      await expect
        .poll(() =>
          img.evaluate((each: HTMLImageElement) => (each.complete ? each.naturalWidth : 0)),
        )
        .toBe(2048);
    }
    // Scrolled back to, each is drawn from the copy kept: nothing is read or reduced again.
    const before = (await reads()).length;
    await page
      .getByTestId("transcript-turn")
      .filter({ hasText: "photo 1 of 3" })
      .scrollIntoViewIfNeeded();
    await expect(pictures.and(page.locator('[data-state="shown"]'))).toHaveCount(3);
    expect((await reads()).length).toBe(before);
    await picture(page, "big-pictures-huge-dark-1440.png");
  });
});
