// A Word document's headers and footers are drawn on its sheets: each sheet draws its section's
// header in its top margin and its footer in its bottom margin, at the distances the file gives, in
// either theme. The four-page essay carries a running head with the page's number, each sheet its
// own; with no break of its own, its one tall sheet draws one header at its top and one footer at
// its end. Its copy with "Page n of m" in its footer counts the sheets. A letter's first page draws
// its own, its letterhead a heading the outline leaves out; a booklet's even pages draw theirs. A
// notice draws the picture in its header, and the line under the preview still names its text box.
// The scene is `artifact-word-frames` (apps/desktop/src/fixture/bot-files.ts); its documents are
// made up and built in plain code (packages/ui/test/docx-fixtures.ts).
import { test, type Locator, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const ESSAY = "ravine-essay-headed.docx";
const UNMARKED = "ravine-essay-headed-unmarked.docx";
const COUNTED = "ravine-essay-counted.docx";
const LETTER = "autumn-letter.docx";
const BOOKLET = "ridge-booklet.docx";
const NOTICE = "crew-notice.docx";

const reader = (page: Page) => page.getByTestId("artifact-reader");
const sheet = (page: Page, n: number, of: number) =>
  reader(page).getByRole("group", { name: `Page ${n} of ${of}` });

/** Open `name` in the pane and wait for its sheets and pictures, with nothing hovered or focused. */
async function show(page: Page, name: string, theme: "dark" | "light" = "dark") {
  await openFixture(page, `scene=artifact-word-frames&${OTTO_DISK}&panel=closed`, theme);
  const opener = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator(".bot-file-open");
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  await expect(reader(page)).toHaveAttribute("data-state", "content");
  await expect(reader(page)).toHaveAttribute("data-body", "docx");
  await expect(reader(page).locator(".docx-sheet").first()).toBeVisible();
  await expect
    .poll(() =>
      reader(page)
        .locator("img")
        .evaluateAll((images: HTMLImageElement[]) =>
          images.every((img) => img.complete && img.naturalWidth > 0),
        ),
    )
    .toBe(true);
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settle(page);
}

/** `target` scrolled to the middle of the pane, and drawn there. */
async function centre(page: Page, target: Locator) {
  await target.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await settle(page);
}

for (const theme of ["dark", "light"] as const) {
  test.describe(`word frames ${theme} 1440`, () => {
    test.use(contextFor(WIDE, theme));

    test(`#3333: the essay's running head on its first sheet, in ${theme}, matches its baseline`, async ({
      page,
    }) => {
      await show(page, ESSAY, theme);
      await expect(sheet(page, 1, 4).locator(".docx-header")).toHaveText("Quill 1");
      await expect(page).toHaveScreenshot(`word-frames-essay-${theme}-1440.png`);
    });

    test(`#3333: the essay's first footer and second header, in ${theme}, match their baseline`, async ({
      page,
    }) => {
      await show(page, ESSAY, theme);
      await expect(sheet(page, 2, 4).locator(".docx-header")).toHaveText("Quill 2");
      await centre(page, sheet(page, 1, 4).locator(".docx-footer"));
      await expect(sheet(page, 2, 4).locator(".docx-header")).toBeInViewport();
      await expect(page).toHaveScreenshot(`word-frames-essay-turn-${theme}-1440.png`);
    });
  });
}

test.describe("word frames dark 1440", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#3333: the essay's second sheet counts the sheets in its footer and matches its baseline", async ({
    page,
  }) => {
    await show(page, COUNTED);
    const footer = sheet(page, 2, 4).locator(".docx-footer");
    // The count is the sheets', not the 1 the file stored.
    await expect(footer).toHaveText("Page 2 of 4");
    await expect(sheet(page, 4, 4).locator(".docx-footer")).toHaveText("Page 4 of 4");
    await centre(page, footer);
    await expect(footer).toBeInViewport();
    await expect(page).toHaveScreenshot("word-frames-count-dark-1440.png");
  });

  test("#3333: a letter's first page draws its own header and footer and matches its baseline", async ({
    page,
  }) => {
    await show(page, LETTER);
    await expect(sheet(page, 1, 3).locator(".docx-header")).toContainText("Alder Creek Volunteers");
    await expect(page).toHaveScreenshot("word-frames-letter-first-dark-1440.png");
  });

  test("#3333: the letter's second page draws the default header and footer and matches its baseline", async ({
    page,
  }) => {
    await show(page, LETTER);
    await expect(sheet(page, 2, 3).locator(".docx-header")).toHaveText(
      "Autumn survey letter, page 2",
    );
    await expect(sheet(page, 2, 3).locator(".docx-footer")).toHaveText("Page 2 of 3");
    await centre(page, sheet(page, 1, 3).locator(".docx-footer"));
    await expect(page).toHaveScreenshot("word-frames-letter-turn-dark-1440.png");
  });

  test("#3333: a booklet's odd and even pages draw their own headers and footers and match their baseline", async ({
    page,
  }) => {
    await show(page, BOOKLET);
    await expect(sheet(page, 1, 4).locator(".docx-footer")).toHaveText("1");
    await expect(sheet(page, 2, 4).locator(".docx-header")).toHaveText("Spring 2027 edition");
    await expect(sheet(page, 2, 4).locator(".docx-footer")).toHaveText("2");
    await expect(sheet(page, 3, 4).locator(".docx-header")).toHaveText(
      "Ridge Loop: A Walker's Guide",
    );
    await centre(page, sheet(page, 1, 4).locator(".docx-footer"));
    await expect(page).toHaveScreenshot("word-frames-booklet-dark-1440.png");
  });

  test("#3333: the essay with no breaks draws one header at its tall sheet's top and matches its baseline", async ({
    page,
  }) => {
    await show(page, UNMARKED);
    await expect(reader(page).locator(".docx-header")).toHaveCount(1);
    await expect(reader(page).locator(".docx-footer")).toHaveCount(1);
    // The page number as the file stored it: one sheet may stand for many pages.
    await expect(sheet(page, 1, 1).locator(".docx-header")).toHaveText("Quill 1");
    await expect(page).toHaveScreenshot("word-frames-unmarked-dark-1440.png");
  });

  test("#3333: the essay with no breaks draws one footer at its tall sheet's end and matches its baseline", async ({
    page,
  }) => {
    await show(page, UNMARKED);
    await centre(page, sheet(page, 1, 1).locator(".docx-footer"));
    await expect(sheet(page, 1, 1).locator(".docx-footer")).toBeInViewport();
    await expect(page).toHaveScreenshot("word-frames-unmarked-end-dark-1440.png");
  });

  test("#3333: a notice draws its header's picture and still names its text box, and matches its baseline", async ({
    page,
  }) => {
    await show(page, NOTICE);
    await expect(reader(page).getByTestId("docx-left")).toHaveText(
      "This preview leaves out its text boxes.",
    );
    await expect(
      sheet(page, 1, 1).locator(".docx-header").getByRole("img", { name: "The crew's mark" }),
    ).toBeVisible();
    await expect(page).toHaveScreenshot("word-frames-notice-dark-1440.png");
  });
});

test.describe("word frames dark phone", () => {
  test.use(contextFor(PHONE, "dark"));

  test("#3333: the essay's running head at phone width matches its baseline", async ({ page }) => {
    await show(page, ESSAY);
    await expect(sheet(page, 1, 4).locator(".docx-header")).toHaveText("Quill 1");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(PHONE.width);
    await expect(page).toHaveScreenshot("word-frames-essay-dark-phone.png");
  });
});

test.describe("word frames behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#3333: Find reads a paragraph a page splits as one past the footer and header between, marks only its words, and finds each frame's words on their own", async ({
    page,
  }) => {
    /** Each of Find's marks, all and current: its words, and whether it lies in a header or footer. */
    const marks = () =>
      page.evaluate(() =>
        ["clawtrate-reader-find", "clawtrate-reader-find-current"].map((name) =>
          [...((CSS.highlights.get(name) ?? []) as Iterable<Range>)].map((range) => ({
            words: range.toString(),
            framed: range.commonAncestorContainer.parentElement?.closest(
              ".docx-header, .docx-footer",
            )
              ? true
              : range.cloneContents().querySelector(".docx-header, .docx-footer") !== null,
          })),
        ),
      );
    const findBar = () => reader(page).locator(".reader-find");
    const find = (words: string) => findBar().locator("input").fill(words);
    for (const name of [ESSAY, COUNTED]) {
      await show(page, name);
      await reader(page).getByRole("button", { name: "Find in this file" }).click();
      await expect(findBar().locator("input")).toBeFocused();
      for (const [words, parts] of [
        ["next morning, before the sun", ["next morning, ", "before the sun"]],
        ["begun to return, the upper plots", ["begun to return, ", "the upper plots"]],
      ] as const) {
        await find(words);
        // One match, marked as its two parts on the body's sheets, none of the frames between.
        const expected = parts.map((part) => ({ words: part, framed: false }));
        await expect.poll(marks).toEqual([expected, expected]);
        await expect(findBar()).toContainText("1 of 1");
      }
      // No match joins the body's words to a footer's or a header's.
      for (const words of ["next morning, Field", "Draft for review Quill", "Page 1 of 4 Quill"]) {
        await find(words);
        await expect(findBar()).toContainText("No matches");
      }
    }
    // Each frame's words are found on their own, on every sheet that draws them.
    await show(page, ESSAY);
    await reader(page).getByRole("button", { name: "Find in this file" }).click();
    await find("Quill 2");
    await expect(findBar()).toContainText("1 of 1");
    await find("Field Ecology 204 · Draft for review");
    await expect(findBar()).toContainText("1 of 4");
    await expect
      .poll(async () => (await marks())[0])
      .toEqual(
        Array.from({ length: 4 }, () => ({
          words: "Field Ecology 204 · Draft for review",
          framed: true,
        })),
      );
    await show(page, COUNTED);
    await reader(page).getByRole("button", { name: "Find in this file" }).click();
    await find("Page 2 of 4");
    await expect(findBar()).toContainText("1 of 1");
  });

  test("#3333: the outline lists the body's headings, not the letterhead's heading in the header", async ({
    page,
  }) => {
    await show(page, LETTER);
    await expect(sheet(page, 1, 3).locator(".docx-header")).toContainText("Alder Creek Volunteers");
    await expect(sheet(page, 1, 3).locator(".docx-header").getByRole("heading")).toHaveCount(0);
    await reader(page).getByRole("button", { name: "Outline" }).click();
    await expect(page.getByRole("menuitem")).toHaveText([
      "When it runs",
      "What to bring",
      "After the survey",
    ]);
  });

  test("#3333: each header sits at its distance from the sheet's top and each footer from its bottom, the body at the margins", async ({
    page,
  }) => {
    await show(page, ESSAY);
    const places = await reader(page)
      .locator(".docx-sheet")
      .evaluateAll((sheets) =>
        sheets.map((each) => {
          const box = each.getBoundingClientRect();
          // A point at the sheet's scale: Letter is 612 points wide.
          const point = box.width / 612;
          const header = each.querySelector(".docx-header")!.getBoundingClientRect();
          const footer = each.querySelector(".docx-footer")!.getBoundingClientRect();
          const body = each.querySelector(".docx-body")!.getBoundingClientRect();
          const round = (n: number) => Math.round(n / point);
          return {
            header: round(header.top - box.top),
            body: round(body.top - box.top),
            bodyEnd: round(box.bottom - body.bottom),
            footer: round(box.bottom - footer.bottom),
          };
        }),
      );
    // In points: the header half an inch down, the body an inch, the footer half an inch up; the
    // body ends at the bottom margin or below it, where a sheet holds more than a page.
    expect(places).toHaveLength(4);
    for (const place of places) {
      expect(place.header).toBe(35);
      expect(place.body).toBe(72);
      expect(place.footer).toBe(35);
      expect(place.bodyEnd).toBe(72);
    }
  });
});
