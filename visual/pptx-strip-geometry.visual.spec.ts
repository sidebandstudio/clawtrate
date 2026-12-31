// A presentation's strip of slides on a long deck (F-652, #1591): with End and then the arrows,
// the thumbnail focused is the slide asked for, wholly inside the strip's view with its ring, and
// drawn, with exactly twelve drawn (MAX_PPTX_THUMBS). Every thumbnail the view shows is drawn,
// unless the view shows more than twelve; then all twelve drawn are in view. Scrolled by hand
// away from the slide you are on, the view alone decides what is drawn. A4 slides (10.83 × 7.5
// in) make a column's thumbnail 66.46 px tall, a fraction off any whole step; 16:9 ones make it a
// whole 54. Checked down the whole window's column, in a taller window's, in one 1000 px tall
// (which shows 13 16:9 thumbnails at the end), and in the row over the slides of a narrow pane
// and a phone. The 200-slide decks are made up here in plain code
// (packages/ui/test/pptx-fixtures.ts) and handed over as the bytes of the `artifact-deck` scene's
// long deck, gauge-readings.pptx.
import { test, type Page } from "@playwright/test";
import { zip } from "../packages/ui/test/docx-fixtures.ts";
import { deckFiles, p, ph, r } from "../packages/ui/test/pptx-fixtures.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES, type Size } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const TALL: Size = { name: "1440x1300", width: 1440, height: 1300 };
/** A window whose strip's view, in the whole window, is 1000 px tall: 13 16:9 slides at the end. */
const TALLER: Size = { name: "1440x1129", width: 1440, height: 1129 };

const SLIDES = 200;
/** The most thumbnails drawn at once (MAX_PPTX_THUMBS). */
const MOST = 12;
const SHAPES = {
  a4: [9_906_000, 6_858_000],
  "16:9": [12_192_000, 6_858_000],
  "9:16": [6_858_000, 12_192_000],
} as const;

/** A deck of short slides, at `shape`'s size. */
function makeDeck(shape: keyof typeof SHAPES, count: number): Uint8Array {
  const [cx, cy] = SHAPES[shape];
  return zip(
    deckFiles({
      slides: Array.from({ length: count }, (_, n) => ({
        layout: 1 as const,
        shapes:
          ph("title", null, p(r(`Reading ${n + 1}`))) +
          ph(null, 1, p(r(`The gauge read ${(n % 9) + 1} cm.`))),
      })),
    }).map((file) =>
      file.name === "ppt/presentation.xml" && typeof file.data === "string"
        ? {
            ...file,
            data: file.data.replace(/<p:sldSz [^>]*\/>/, `<p:sldSz cx="${cx}" cy="${cy}"/>`),
          }
        : file,
    ),
  );
}

/** The scene's long deck reads as `bytes` from now on: the host's own answer, other bytes. */
async function handOver(page: Page, bytes: Uint8Array) {
  await page.evaluate((data) => {
    type Bridge = {
      invoke: (command: { type: string; artifactId?: string }) => Promise<unknown>;
      getState: () => {
        transcripts: Record<
          string,
          { items: Array<{ files?: Array<{ name: string; artifactId: string | null }> }> }
        >;
      };
    };
    const bridge = (window as unknown as { clawtrateFixture: Bridge }).clawtrateFixture;
    const id = Object.values(bridge.getState().transcripts)
      .flatMap((transcript) => transcript.items)
      .flatMap((item) => item.files ?? [])
      .find((file) => file.name === "gauge-readings.pptx")?.artifactId;
    const invoke = bridge.invoke.bind(bridge);
    bridge.invoke = (command) =>
      command.type === "readChatFile" && command.artifactId === id
        ? Promise.resolve({
            status: "content",
            mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            bytes: atob(data).length,
            transfer: { id: null, chunks: 1, data },
          })
        : invoke(command);
  }, Buffer.from(bytes).toString("base64"));
}

async function openStrip(page: Page, shape: keyof typeof SHAPES, count: number, whole: boolean) {
  await openFixture(page, `scene=artifact-deck&${OTTO_DISK}&panel=closed`, "dark");
  await handOver(page, makeDeck(shape, count));
  const reader = page.getByTestId("artifact-reader");
  const opener = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText("gauge-readings.pptx", { exact: true }) })
    .locator(".bot-file-open");
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  await expect(reader).toHaveAttribute("data-body", "pptx");
  await expect(reader.locator(".pptx-slide")).toHaveCount(count);
  if (whole) await reader.getByRole("button", { name: "Show in the whole window" }).click();
  await reader.getByRole("button", { name: "Slides" }).click();
  return reader;
}

/** What the strip shows with focus on a thumbnail, as drawn: slides by their numbers. */
const shown = (page: Page) =>
  page.evaluate(() => {
    const scroll = document.querySelector<HTMLElement>(".pptx-strip-scroll")!;
    const box = scroll.getBoundingClientRect();
    // What the strip shows: inside its border and scroll bars.
    const view = {
      top: box.top + scroll.clientTop,
      left: box.left + scroll.clientLeft,
      bottom: box.top + scroll.clientTop + scroll.clientHeight,
      right: box.left + scroll.clientLeft + scroll.clientWidth,
    };
    const thumbs = [...scroll.querySelectorAll<HTMLElement>("[data-thumb]")];
    const number = (thumb: HTMLElement) => Number(thumb.dataset.thumb) + 1;
    const inView = (thumb: HTMLElement) => {
      const edge = thumb.getBoundingClientRect();
      return (
        edge.bottom > view.top &&
        edge.top < view.bottom &&
        edge.right > view.left &&
        edge.left < view.right
      );
    };
    const isDrawn = (thumb: HTMLElement) => thumb.querySelector(".pptx-card") !== null;
    const focused = document.activeElement as HTMLElement;
    const at = focused.getBoundingClientRect();
    const style = getComputedStyle(focused);
    return {
      position: [scroll.scrollLeft, scroll.scrollTop],
      focused: focused.dataset.thumb === undefined ? null : number(focused),
      // How far inside the view each edge is: left, top, right, bottom. Below 0 is cut off.
      inside: Math.min(
        at.left - view.left,
        at.top - view.top,
        view.right - at.right,
        view.bottom - at.bottom,
      ),
      // How far its focus ring reaches past it.
      ring: parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset),
      focusedDrawn: isDrawn(focused),
      inView: thumbs.filter(inView).map(number),
      drawn: thumbs.filter(isDrawn).map(number),
      // A thumbnail the view shows any of, as a numbered box only.
      undrawn: thumbs.filter((thumb) => inView(thumb) && !isDrawn(thumb)).map(number),
    };
  });

type Shown = Awaited<ReturnType<typeof shown>>;

/** Exactly twelve drawn; a box in view only when the view shows more, and none drawn out of it. */
function drawnForTheView(now: Shown, where: string) {
  expect(now.drawn, `${where}: thumbnails drawn`).toHaveLength(MOST);
  if (now.undrawn.length === 0) return;
  expect(now.inView.length, `${where}: shown, with ${now.undrawn} undrawn`).toBeGreaterThan(MOST);
  expect(
    now.drawn.filter((slide) => !now.inView.includes(slide)),
    `${where}: drawn out of view, with ${now.undrawn} undrawn in it`,
  ).toEqual([]);
}

const LAYOUTS = [
  { name: "the whole window's column", size: WIDE, whole: true, back: "ArrowUp", on: "ArrowDown" },
  { name: "a taller window's column", size: TALL, whole: true, back: "ArrowUp", on: "ArrowDown" },
  {
    name: "a column 1000 px tall",
    size: TALLER,
    whole: true,
    back: "ArrowUp",
    on: "ArrowDown",
    over: true,
  },
  { name: "the narrow pane's row", size: WIDE, whole: false, back: "ArrowLeft", on: "ArrowRight" },
  { name: "a phone's row", size: PHONE, whole: false, back: "ArrowLeft", on: "ArrowRight" },
] as const;

for (const layout of LAYOUTS)
  test.describe(`#1591: a long deck's strip, ${layout.name}`, () => {
    test.use(contextFor(layout.size, "dark"));

    for (const shape of ["a4", "16:9"] as const)
      test(`F-652: ${shape} slides, End then the arrows: the slide focused is in the strip's view and drawn`, async ({
        page,
      }) => {
        const reader = await openStrip(page, shape, SLIDES, layout.whole);
        const strip = reader.getByRole("navigation", { name: "Slides" });
        if (layout.whole) await expect(strip).not.toHaveAttribute("data-across");
        else await expect(strip).toHaveAttribute("data-across", "true");
        const scroll = strip.locator(".pptx-strip-scroll");
        const thumb = (n: number) =>
          strip.getByRole("button", { name: `Slide ${n} of ${SLIDES}`, exact: true });
        await expect(thumb(1)).toBeFocused();

        const press = async (key: string, n: number) => {
          await page.keyboard.press(key);
          await expect(thumb(n)).toBeFocused();
          await expect(thumb(n)).toHaveAttribute("aria-current", "true");
          await settle(page);
          const now = await shown(page);
          const where = `${key} to slide ${n}`;
          expect(now.inside, `${where}: how far inside the strip's view`).toBeGreaterThanOrEqual(0);
          expect(now.ring, `${where}: its ring`).toBeGreaterThan(0);
          expect(now.inside, `${where}: with its ring`).toBeGreaterThanOrEqual(now.ring);
          expect(now.focusedDrawn, `${where}: drawn`).toBe(true);
          drawnForTheView(now, where);
          return now;
        };
        // A turn of the wheel over the strip, along it, and its scroll come to rest.
        const wheel = async (by: number) => {
          const box = (await scroll.boundingBox())!;
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          await page.mouse.wheel(layout.whole ? 0 : by, layout.whole ? by : 0);
          let last = "";
          await expect
            .poll(async () => {
              await settle(page);
              const now = JSON.stringify((await shown(page)).position);
              const still = now === last;
              last = now;
              return still;
            })
            .toBe(true);
          return shown(page);
        };
        const end = await press("End", SLIDES);
        // A 1000 px view of 16:9 thumbnails shows 13 at the end, more than are drawn.
        if ("over" in layout && shape === "16:9") expect(end.inView).toHaveLength(MOST + 1);
        for (let n = SLIDES - 1; n >= SLIDES - 24; n -= 1) await press(layout.back, n);
        await press("Home", 1);
        // Scrolled by hand until 12 px of slide 1 show, focus still on it: it stays drawn.
        const past = await thumb(1).evaluate((button, across) => {
          const scroll = button.closest(".pptx-strip-scroll")!;
          const at = button.getBoundingClientRect();
          const view = scroll.getBoundingClientRect();
          return across
            ? at.right - view.left - scroll.clientLeft
            : at.bottom - view.top - scroll.clientTop;
        }, !layout.whole);
        const edge = await wheel(Math.round(past) - 12);
        expect(edge.focused).toBe(1);
        expect(edge.inView).toContain(1);
        expect(edge.focusedDrawn, "slide 1 at the edge of the view: drawn").toBe(true);
        drawnForTheView(edge, "slide 1 at the edge of the view");
        for (let n = 2; n <= 25; n += 1) await press(layout.on, n);
        // The slides moved with it, and a thumbnail is still the slide's own shape, its card
        // filling it.
        await expect(reader.getByTestId("pdf-page-input")).toHaveValue("25");
        const [width, height] = SHAPES[shape];
        const sizes = await thumb(25).evaluate((button) => {
          const box = button.querySelector(".pptx-thumb-box")!.getBoundingClientRect();
          const card = button.querySelector(".pptx-card")!.getBoundingClientRect();
          return { box: [box.width, box.height], card: [card.width, card.height] };
        });
        expect(sizes.box[0]).toBe(96);
        expect(sizes.box[1]).toBeCloseTo((96 * height) / width, 1);
        expect(sizes.card).toEqual(sizes.box);

        // Scrolled by hand far from slide 25, focus still on it: the view decides what is drawn.
        const away = await wheel(8000);
        expect(away.focused).toBe(25);
        expect(away.inView).not.toContain(25);
        expect(away.focusedDrawn, "slide 25 scrolled away: drawn").toBe(false);
        drawnForTheView(away, "scrolled by hand");
      });
  });

for (const size of [WIDE, PHONE]) {
  test.describe(`presentation resize at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#1591: shrinking the reader keeps the focused thumbnail in view and leaves room for portrait slides", async ({
      page,
    }) => {
      const reader = await openStrip(page, "9:16", 10, !size.phone);
      await page.keyboard.press("End");
      const last = reader.getByRole("button", { name: "Slide 10 of 10" });
      await expect(last).toBeFocused();
      await settle(page);
      await page.setViewportSize(
        size.phone ? { width: 320, height: 568 } : { width: 1440, height: 680 },
      );
      await settle(page);
      await expect(last).toHaveAttribute("aria-current", "true");
      await expect(reader.getByTestId("pdf-page-input")).toHaveValue("10");
      const now = await shown(page);
      expect(now.focused).toBe(10);
      expect(now.inside).toBeGreaterThanOrEqual(now.ring);
      expect(now.focusedDrawn).toBe(true);
      await expect(reader).toHaveScreenshot(`deck-resized-dark-${size.name}.png`);

      if (size.phone) {
        // A short phone viewport with the controls below the slides, as when typing.
        await page.setViewportSize({ width: 375, height: 330 });
        await settle(page);
        await expect(reader.locator(".pdf-where-row")).toBeInViewport();
        const short = await shown(page);
        await expect(last).toBeInViewport({ ratio: 1 });
        expect(short.focused).toBe(10);
        expect(short.ring).toBeGreaterThan(0);
        expect(short.inside).toBeGreaterThanOrEqual(short.ring);
        const available = (await reader.locator(".pptx-body").boundingBox())!;
        const slides = (await reader.locator(".pptx-deck").boundingBox())!;
        expect(slides.height).toBeGreaterThanOrEqual(available.height / 2);
        await expect(reader.getByRole("group", { name: "Slide 10 of 10" })).toBeInViewport();

        await page.setViewportSize({ width: 568, height: 320 });
        await settle(page);
        await expect(last).toHaveAttribute("aria-current", "true");
        const body = (await reader.locator(".pptx-body").boundingBox())!;
        const deck = (await reader.locator(".pptx-deck").boundingBox())!;
        expect(deck.height).toBeGreaterThan(body.height / 3);
        const card = (await last.locator(".pptx-card").boundingBox())!;
        expect(card.width / card.height).toBeCloseTo(9 / 16);
      }

      // Scrolling the slides releases the jump. The strip follows without taking focus.
      const field = reader.getByTestId("pdf-page-input");
      await field.focus();
      await reader.locator(".pptx-deck").evaluate((deck) => deck.scrollTo(0, 0));
      await expect(field).toHaveValue("1");
      await expect(field).toBeFocused();
      await expect(reader.getByRole("button", { name: "Slide 1 of 10" })).toBeInViewport();
    });
  });
}
