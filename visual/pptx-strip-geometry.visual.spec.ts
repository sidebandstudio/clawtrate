// A presentation's strip of slides on a long deck (F-652, #1591): with End and then the arrows,
// the thumbnail focused is the slide asked for, wholly inside the strip's view, and drawn, as is
// every thumbnail the view shows. A4 slides (10.83 × 7.5 in) make a column's thumbnail 66.46 px
// tall, a fraction off any whole step; 16:9 ones make it a whole 54. Checked down the whole
// window's column, in a taller window's (where the twelve drawn only just cover the view), and in
// the row over the slides of a narrow pane and a phone. The 200-slide decks are made up here in
// plain code (packages/ui/test/pptx-fixtures.ts)
// and handed over as the bytes of the `artifact-deck` scene's long deck, gauge-readings.pptx.
import { test, type Page } from "@playwright/test";
import { zip } from "../packages/ui/test/docx-fixtures.ts";
import { deckFiles, p, ph, r } from "../packages/ui/test/pptx-fixtures.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES, type Size } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const TALL: Size = { name: "1440x1300", width: 1440, height: 1300 };

const SLIDES = 200;
/** The most thumbnails drawn at once (MAX_PPTX_THUMBS). */
const MOST = 12;
const SHAPES = { a4: [9_906_000, 6_858_000], "16:9": [12_192_000, 6_858_000] } as const;

/** A deck of 200 short slides, at `shape`'s size. */
function longDeck(shape: keyof typeof SHAPES): Uint8Array {
  const [cx, cy] = SHAPES[shape];
  return zip(
    deckFiles({
      slides: Array.from({ length: SLIDES }, (_, n) => ({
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

/** What the strip shows with focus on a thumbnail, as drawn. */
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
    const focused = document.activeElement as HTMLElement;
    const at = focused.getBoundingClientRect();
    const style = getComputedStyle(focused);
    return {
      // How far inside the view each edge is: left, top, right, bottom. Below 0 is cut off.
      inside: Math.min(
        at.left - view.left,
        at.top - view.top,
        view.right - at.right,
        view.bottom - at.bottom,
      ),
      // How far its focus ring reaches past it.
      ring: parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset),
      drawn: focused.querySelector(".pptx-card") !== null,
      // A thumbnail the view shows any of, as a numbered box only.
      undrawn: thumbs
        .filter((thumb) => {
          const edge = thumb.getBoundingClientRect();
          return (
            edge.bottom > view.top &&
            edge.top < view.bottom &&
            edge.right > view.left &&
            edge.left < view.right &&
            thumb.querySelector(".pptx-card") === null
          );
        })
        .map((thumb) => Number(thumb.dataset.thumb) + 1),
      cards: scroll.querySelectorAll(".pptx-card").length,
    };
  });

const LAYOUTS = [
  { name: "the whole window's column", size: WIDE, whole: true, back: "ArrowUp", on: "ArrowDown" },
  { name: "a taller window's column", size: TALL, whole: true, back: "ArrowUp", on: "ArrowDown" },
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
        await openFixture(page, `scene=artifact-deck&${OTTO_DISK}&panel=closed`, "dark");
        await handOver(page, longDeck(shape));
        const reader = page.getByTestId("artifact-reader");
        const opener = page
          .getByTestId("bot-file")
          .filter({ has: page.getByText("gauge-readings.pptx", { exact: true }) })
          .locator(".bot-file-open");
        await opener.scrollIntoViewIfNeeded();
        await opener.click();
        await expect(reader).toHaveAttribute("data-body", "pptx");
        await expect(reader.locator(".pptx-slide")).toHaveCount(SLIDES);
        if (layout.whole)
          await reader.getByRole("button", { name: "Show in the whole window" }).click();
        await reader.getByRole("button", { name: "Slides" }).click();
        const strip = reader.getByRole("navigation", { name: "Slides" });
        if (layout.whole) await expect(strip).not.toHaveAttribute("data-across");
        else await expect(strip).toHaveAttribute("data-across", "true");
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
          expect(now.drawn, `${where}: drawn`).toBe(true);
          expect(now.undrawn, `${where}: shown undrawn`).toEqual([]);
          expect(now.cards, `${where}: thumbnails drawn`).toBeLessThanOrEqual(MOST);
        };
        await press("End", SLIDES);
        for (let n = SLIDES - 1; n >= SLIDES - 24; n -= 1) await press(layout.back, n);
        await press("Home", 1);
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
      });
  });
