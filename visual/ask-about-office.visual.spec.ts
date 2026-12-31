// "Ask about this" in a presentation and in a Word document (#1370): a passage names its slide,
// its slide's notes, the slides it runs across, or, in a Word document, the heading over it and
// whether it is in a table. A slide's chip, a Word document's chips and the sent message, dark at
// 1440 and phone width; a long place at 390 and 320, two lines at most beside a readable name and
// the first words, inside the message field; then where each place
// comes from. The scenes are `artifact-deck` and `artifact-word`
// (apps/desktop/src/fixture/bot-files.ts), their files made up (packages/ui/test/pptx-fixtures.ts,
// docx-fixtures.ts).
import { headingWhere, MAX_QUOTE_HEADING_CHARS } from "../packages/core/src/quotes.ts";
import { test, type Locator, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const NARROW = { name: "320", width: 320, height: 568, phone: true };

const open = (page: Page, scene: "artifact-deck" | "artifact-word") =>
  openFixture(page, `scene=${scene}&${OTTO_DISK}&panel=closed&access=write`, "dark");
const reader = (page: Page) => page.getByTestId("artifact-reader");
const action = (page: Page) => page.getByTestId("ask-about-this");
const chips = (page: Page) => page.getByTestId("quote-chip");
const field = (page: Page) => page.getByTestId("composer-input");

/** Open `name` in the pane, drawn. */
async function show(page: Page, name: string, body: "pptx" | "docx") {
  const opener = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator(".bot-file-open");
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  await expect(reader(page)).toHaveAttribute("data-body", body);
  await expect(reader(page).locator(body === "pptx" ? ".md.pptx" : ".md.docx")).toBeVisible();
}

/** Select from the start of `from` to the end of `to` in the reader, as a drag over them would. */
async function select(page: Page, from: Locator, to: Locator = from) {
  await from.scrollIntoViewIfNeeded();
  const [start, end] = [await from.elementHandle(), await to.elementHandle()];
  await page.evaluate(
    ([start, end]) => {
      const range = document.createRange();
      range.setStart(start!, 0);
      range.setEnd(end!, end!.childNodes.length);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
    },
    [start, end] as const,
  );
}

/** Select, press the action, and wait for the chip it adds. */
async function quote(page: Page, from: Locator, to: Locator = from) {
  const before = await chips(page).count();
  await select(page, from, to);
  await action(page).click();
  await expect(chips(page)).toHaveCount(before + 1);
}

const slide = (page: Page, number: number) =>
  reader(page).locator(`.pptx-slide[data-slide="${number - 1}"]`);
const paragraph = (page: Page, number: number, text: string) =>
  slide(page, number).locator(".pptx-card .pptx-p", { hasText: text });
const doc = (page: Page) => reader(page).locator(".md.docx");

/** Nothing hovered or focused. */
async function still(page: Page) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settle(page);
}

for (const size of [WIDE, PHONE]) {
  test.describe(`ask about office files ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    for (const [scene, name, body, where] of [
      ["artifact-deck", "crew-talk.pptx", "pptx", "slides 1–3"],
      ["artifact-word", "trail-report.docx", "docx", "under Trail maintenance report"],
    ] as const) {
      test(`#1627: Select All in the reading view keeps the place of a quote from ${name}`, async ({
        page,
      }) => {
        await open(page, scene);
        await show(page, name, body);
        await page.getByTestId("artifact-wide").click();
        await expect(page.getByTestId("reading-bar")).toBeVisible();
        await reader(page).press("ControlOrMeta+a");
        await action(page).click();
        // On a phone the drawer closes and the quote moves back to the conversation.
        if (size.phone) await expect(reader(page)).toBeHidden();
        else await expect(field(page)).toBeFocused();
        await expect(chips(page).locator("span")).toHaveText(where);
        await still(page);
        await expect(page.getByTestId("composer")).toHaveScreenshot(
          `ask-all-${body}-dark-${size.name}.png`,
        );
      });
    }

    test("#1370: a slide's chip names its slide, and matches its baseline", async ({ page }) => {
      await open(page, "artifact-deck");
      await show(page, "crew-talk.pptx", "pptx");
      await quote(page, paragraph(page, 3, "Replace the cracked boards"));
      await expect(chips(page).first()).toContainText(
        "crew-talk.pptxslide 3•Replace the cracked boards",
      );
      await expect(chips(page).first().getByRole("button")).toHaveAccessibleName(
        "Remove the quote of slide 3 from crew-talk.pptx",
      );
      await still(page);
      await expect(page).toHaveScreenshot(`ask-slide-dark-${size.name}.png`);
    });

    test("#1370: a Word document's chips name the heading over each passage, and the sent message, match their baselines", async ({
      page,
    }) => {
      await open(page, "artifact-word");
      await show(page, "trail-report.docx", "docx");
      await quote(page, doc(page).locator("li", { hasText: "Ridge top: the trail sign is gone." }));
      await expect(field(page)).toBeFocused();
      // Only a drawer closed. Reopening the docked document would replace the
      // table while the next selection is starting on its previous copy.
      if (size.phone) await show(page, "trail-report.docx", "docx");
      await quote(page, doc(page).locator("td", { hasText: "Rail screws" }));
      await expect(chips(page).locator("span")).toHaveText([
        "under What we found",
        "in a table under Costs",
      ]);
      await expect(chips(page).nth(1).getByRole("button")).toHaveAccessibleName(
        "Remove the quote of in a table under Costs from trail-report.docx",
      );
      await still(page);
      await expect(page).toHaveScreenshot(`ask-word-dark-${size.name}.png`);

      await field(page).fill("Is the table the whole cost?");
      await page.keyboard.press("Enter");
      await expect(chips(page)).toHaveCount(0);
      const sent = page.getByTestId("outgoing").last();
      await expect(sent.locator(".sent-quote-from")).toHaveText([
        "trail-report.docx · under What we found",
        "trail-report.docx · in a table under Costs",
      ]);
      await expect(sent.locator(".sent-quote-text").nth(1)).toHaveText("Rail screws");
      await sent.scrollIntoViewIfNeeded();
      await still(page);
      await expect(page).toHaveScreenshot(`ask-office-sent-dark-${size.name}.png`);
    });
  });
}

/** The width `text` takes in `element`'s own font. */
const widthOf = (element: Locator, text: string) =>
  element.evaluate((each, text) => {
    const context = document.createElement("canvas").getContext("2d")!;
    context.font = getComputedStyle(each).font;
    return context.measureText(text).width;
  }, text);

for (const size of [PHONE, NARROW]) {
  test.describe(`ask about office files long place ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#1370: a long heading's chip keeps the name readable, shows the first words, and gives the place at most two lines, Remove inside the message field", async ({
      page,
    }) => {
      await open(page, "artifact-word");
      await show(page, "site-notes.docx", "docx");
      await quote(
        page,
        doc(page).locator("td", { hasText: "Boards" }),
        doc(page).locator("td", { hasText: "Two cracked" }),
      );
      const chip = chips(page).first();
      const [name, place, words, remove] = [
        chip.locator("b"),
        chip.locator("span"),
        chip.locator("q"),
        chip.getByRole("button"),
      ];
      const heading =
        "Bridge \u202eB2\u202c at the fern gully: its boards, rail and footings as found after the storm in May";
      const where = headingWhere(heading, true)!;
      // The whole place stays in the chip's text, its title and Remove's name.
      await expect(place).toHaveText(where);
      await expect(place).toContainText("⟨U+202E⟩B2⟨U+202C⟩");
      await expect(place).toHaveAttribute("title", where);
      await expect(remove).toHaveAccessibleName(
        `Remove the quote of ${where} from site-notes.docx`,
      );
      // The place: at most two lines high.
      const lines = await place.evaluate((span) => {
        const probe = span.cloneNode() as HTMLElement;
        probe.textContent = "x";
        span.after(probe);
        const one = probe.getBoundingClientRect().height;
        probe.remove();
        return span.getBoundingClientRect().height / one;
      });
      expect(lines, "the place's lines").toBeLessThanOrEqual(2.05);
      // The name: at least its first eight characters shown.
      expect((await name.boundingBox())!.width, "the name's room").toBeGreaterThanOrEqual(
        (await widthOf(name, "site-not…")) - 0.5,
      );
      // The first words: shown, at least their first few characters.
      await expect(words).toBeInViewport({ ratio: 1 });
      expect((await words.boundingBox())!.width, "the first words' room").toBeGreaterThanOrEqual(
        await widthOf(words, "“Boar…"),
      );
      const box = async (each: Locator) => (await each.boundingBox())!;
      const [inChip, inField, field] = [
        await box(chip),
        await box(remove),
        await box(page.getByTestId("composer")),
      ];
      for (const [inner, outer, what] of [
        [inField, inChip, "Remove in its chip"],
        [inChip, field, "the chip in the message field"],
        [inField, field, "Remove in the message field"],
      ] as const) {
        expect(inner.x, `${what}: left`).toBeGreaterThanOrEqual(outer.x - 0.5);
        expect(inner.x + inner.width, `${what}: right`).toBeLessThanOrEqual(
          outer.x + outer.width + 0.5,
        );
        expect(inner.y, `${what}: top`).toBeGreaterThanOrEqual(outer.y - 0.5);
        expect(inner.y + inner.height, `${what}: foot`).toBeLessThanOrEqual(
          outer.y + outer.height + 0.5,
        );
      }
      await expect(remove).toBeInViewport({ ratio: 1 });
      if (size === NARROW) {
        await still(page);
        await expect(page).toHaveScreenshot("ask-word-long-dark-320.png");
      }
    });

    test("#1370: an unbroken word in the place, the name or the quoted words stays inside its box and ends in “…”", async ({
      page,
    }) => {
      await open(page, "artifact-word");
      await show(page, "site-notes.docx", "docx");
      // Under a heading of 92 Ws, a cell of one long identifier.
      await quote(page, doc(page).locator("td", { hasText: "handle_quote_selection_bounds" }));
      const chip = chips(page).first();
      const [name, place, words, remove] = [
        chip.locator("b"),
        chip.locator("span"),
        chip.locator("q"),
        chip.getByRole("button"),
      ];
      await expect(place).toHaveText(
        `in a table under ${"W".repeat(MAX_QUOTE_HEADING_CHARS - 1)}…`,
      );
      // The name, one unbroken word too, as a long file name is.
      await name.evaluate((each) => {
        each.textContent = `site_notes_${"x".repeat(80)}.docx`;
      });
      const fit = (each: Locator) =>
        each.evaluate((element) => {
          const style = getComputedStyle(element);
          return {
            wide: element.scrollWidth <= element.clientWidth + 1,
            cut:
              element.scrollWidth > element.clientWidth + 1 ||
              element.scrollHeight > element.clientHeight + 1,
            ellipsis:
              style.textOverflow === "ellipsis" ||
              (style.webkitLineClamp === "2" && style.overflowY === "hidden"),
            hidden: style.overflowX === "hidden",
          };
        });
      // The place breaks the word over its two lines, which end in "…".
      expect(await fit(place), "the place").toEqual({
        wide: true,
        cut: true,
        ellipsis: true,
        hidden: true,
      });
      // The name and the words stay on their line, cut with "…".
      for (const [each, what] of [
        [name, "the name"],
        [words, "the words"],
      ] as const) {
        const got = await fit(each);
        expect(got.cut && got.ellipsis && got.hidden, `${what}: cut with “…”`).toBe(true);
      }
      const box = async (each: Locator) => (await each.boundingBox())!;
      const outer = await box(chip);
      for (const [each, what] of [
        [name, "the name"],
        [place, "the place"],
        [words, "the words"],
        [remove, "Remove"],
      ] as const) {
        const inner = await box(each);
        expect(inner.x, `${what}: left`).toBeGreaterThanOrEqual(outer.x - 0.5);
        expect(inner.x + inner.width, `${what}: right`).toBeLessThanOrEqual(
          outer.x + outer.width + 0.5,
        );
      }
      const field = await box(page.getByTestId("composer"));
      expect(outer.x + outer.width, "the chip in the message field").toBeLessThanOrEqual(
        field.x + field.width + 0.5,
      );
    });
  });
}

test.describe("ask about office files behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#1627: a selection from the preview edge names only the selected slide by its own number", async ({
    page,
  }) => {
    await open(page, "artifact-deck");
    await show(page, "crew-talk.pptx", "pptx");
    // Make slide 2 the first one drawn so its position cannot stand in for its number.
    await slide(page, 1).evaluate((element) => element.remove());
    await quote(page, reader(page).locator(".reader-preview"), paragraph(page, 2, "Old mill"));
    await expect(chips(page).locator("span")).toHaveText("slide 2");
  });

  test("#1370: a presentation names the slide, its notes, the slides a passage runs across, and a cut deck's own number", async ({
    page,
  }) => {
    await open(page, "artifact-deck");
    await show(page, "crew-talk.pptx", "pptx");
    // A slide's notes, opened.
    await slide(page, 2).locator(".pptx-notes summary").click();
    await quote(page, slide(page, 2).locator(".pptx-notes p", { hasText: "north crew" }));
    // From slide 2's bullets into slide 3's title: both.
    await quote(page, paragraph(page, 2, "Old mill"), paragraph(page, 3, "Work, in order"));
    // From slide 2's bullets into its own notes: the slide, not its notes.
    await quote(
      page,
      paragraph(page, 2, "Old mill"),
      slide(page, 2).locator(".pptx-notes p", { hasText: "Photos" }),
    );
    // From slide 2's last bullet to the very start of slide 3's title, nothing of it selected:
    // slide 2 alone.
    const [start, end] = [
      await paragraph(page, 2, "Old mill").elementHandle(),
      await paragraph(page, 3, "Work, in order").elementHandle(),
    ];
    await page.evaluate(
      ([start, end]) => {
        const range = document.createRange();
        range.setStart(start!, 0);
        const walk = document.createTreeWalker(end!, NodeFilter.SHOW_TEXT);
        range.setEnd(walk.nextNode()!, 0);
        getSelection()!.removeAllRanges();
        getSelection()!.addRange(range);
      },
      [start, end] as const,
    );
    await action(page).click();
    await expect(chips(page).locator("span")).toHaveText([
      "notes of slide 2",
      "slides 2–3",
      "slide 2",
      "slide 2",
    ]);
    // A deck of 210 slides drawn to its 200th: the last drawn is the deck's slide 200.
    await show(page, "gauge-readings.pptx", "pptx");
    await quote(page, paragraph(page, 200, "Reading 200"));
    await expect(chips(page).nth(4).locator("span")).toHaveText("slide 200");
    await expect(chips(page).nth(4)).toContainText("Reading 200");
  });

  test("#1370: a Word document names the heading over a passage and a table it is in; none without a heading above, or in its notes", async ({
    page,
  }) => {
    await open(page, "artifact-word");
    await show(page, "trail-report.docx", "docx");
    // In a heading: that heading.
    await quote(page, doc(page).getByRole("heading", { name: "Work, in order" }));
    // Under the document's title, before its first section.
    await quote(page, doc(page).locator("p", { hasText: "Prepared for the volunteer crew" }));
    // From the table out into the paragraph after it: not in a table.
    await quote(
      page,
      doc(page).locator("td", { hasText: "Sign" }),
      doc(page).locator("p", { hasText: "The bridge after the storm" }),
    );
    // A note at the end: no place.
    await quote(page, doc(page).locator(".docx-notes li").first());
    await expect(chips(page).nth(0).locator("span")).toHaveText("under Work, in order");
    await expect(chips(page).nth(1).locator("span")).toHaveText("under Trail maintenance report");
    await expect(chips(page).nth(2).locator("span")).toHaveText("under Costs");
    await expect(chips(page).nth(3).locator("span")).toHaveCount(0);
    // A first paragraph with no heading over it: no place.
    await show(page, "site-notes.docx", "docx");
    await quote(page, doc(page).locator("p", { hasText: "Notes from the site visit" }));
    await expect(chips(page).nth(4).locator("span")).toHaveCount(0);
    await expect(chips(page).nth(4).getByRole("button")).toHaveAccessibleName(
      "Remove the quote “Notes from the site visit, written before the…” from site-notes.docx",
    );
  });
});
