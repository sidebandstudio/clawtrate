// A presentation a bot hands over, opened in the Work pane (F-652): each of three decks just
// opened (a talk of bullets, a report with a picture, a two-column slide and a table, a briefing
// that leans on its layout and master), a slide with its notes open, and one that can't be read.
// Dark, at 1440 and phone width. The scene is `artifact-deck` (apps/desktop/src/fixture/
// bot-files.ts); its decks are made up and built in plain code (packages/ui/test/pptx-fixtures.ts).
import { test, type Locator, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const open = (page: Page) =>
  openFixture(page, `scene=artifact-deck&${OTTO_DISK}&panel=closed`, "dark");
const reader = (page: Page) => page.getByTestId("artifact-reader");
const slides = (page: Page) => reader(page).locator(".pptx-slide");
/** A slide's card in the pane, by its index. */
const card = (page: Page, index: number) =>
  slides(page)
    .nth(index)
    .getByRole("group", { name: /^Slide \d+ of \d+$/ });
const opener = (page: Page, name: string) =>
  page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator(".bot-file-open");

/** Open `name` in the pane and wait for it, with nothing hovered or focused. */
async function show(page: Page, name: string, body: "pptx" | "none") {
  await opener(page, name).scrollIntoViewIfNeeded();
  await opener(page, name).click();
  await expect(reader(page)).toHaveAttribute("data-state", "content");
  await expect(reader(page)).toHaveAttribute("data-body", body);
  if (body === "pptx")
    await expect
      .poll(() =>
        reader(page)
          .locator("img")
          .evaluateAll((images: HTMLImageElement[]) => images.every((img) => img.complete)),
      )
      .toBe(true);
  await rest(page);
}

async function rest(page: Page) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settle(page);
}

for (const size of [WIDE, PHONE]) {
  test.describe(`presentation ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    for (const [name, picture] of [
      ["crew-talk.pptx", "deck-talk"],
      ["repairs-report.pptx", "deck-pictures"],
      ["rota-briefing.pptx", "deck-inherited"],
    ] as const)
      test(`F-652: ${name} just opened matches its baseline`, async ({ page }) => {
        await open(page);
        await show(page, name, "pptx");
        await expect(slides(page).first()).toBeVisible();
        await expect(page).toHaveScreenshot(`${picture}-dark-${size.name}.png`);
      });

    test("F-652: a slide with its notes open", async ({ page }) => {
      await open(page);
      await show(page, "crew-talk.pptx", "pptx");
      const second = slides(page).nth(1);
      await second.locator("summary").click();
      await second.evaluate((slide) => slide.scrollIntoView({ block: "start" }));
      await rest(page);
      await expect(second.locator(".pptx-notes")).toContainText(
        "Photos of the bridge are on the next slide.",
      );
      await expect(page).toHaveScreenshot(`deck-notes-dark-${size.name}.png`);
    });

    test("#9417: a line break in a slide's table or notes is drawn as one", async ({ page }) => {
      await open(page);
      const drawn = (part: Locator) =>
        part.first().evaluate((each: HTMLElement) => {
          each.textContent = "Monday\nClosed";
          return each.innerText;
        });
      await show(page, "crew-talk.pptx", "pptx");
      const notes = slides(page).nth(1).locator(".pptx-notes");
      await notes.locator("summary").click();
      expect(await drawn(notes.locator("p"))).toBe("Monday\nClosed");
      await open(page);
      await show(page, "repairs-report.pptx", "pptx");
      expect(await drawn(slides(page).locator(".pptx-table td"))).toBe("Monday\nClosed");
    });

    test("F-652: the line over a deck says what it leaves out", async ({ page }) => {
      await open(page);
      await show(page, "volunteers-launch.pptx", "pptx");
      await expect(reader(page).getByTestId("pptx-left")).toHaveText(
        "This preview leaves out its animations and transitions, charts and video and sound.",
      );
      await expect(page).toHaveScreenshot(`deck-left-dark-${size.name}.png`);
    });

    test("F-652: the strip of slides open, a slide chosen in it, matches its baseline", async ({
      page,
    }) => {
      await open(page);
      await show(page, "repairs-report.pptx", "pptx");
      const control = reader(page).getByRole("button", { name: "Slides" });
      await expect(control).toHaveAttribute("aria-expanded", "false");
      await control.click();
      await expect(control).toHaveAttribute("aria-expanded", "true");
      const strip = reader(page).getByRole("navigation", { name: "Slides" });
      await strip.getByRole("button", { name: /^Slide 2 of \d+$/ }).click();
      await expect(reader(page).getByTestId("pdf-page-input")).toHaveValue("2");
      await expect(strip.getByRole("button", { name: /^Slide 2 of \d+$/ })).toHaveAttribute(
        "aria-current",
        "true",
      );
      // The slide field is named as the jump it is.
      await expect(reader(page).getByRole("textbox", { name: "Go to slide" })).toBeVisible();
      await expect
        .poll(() =>
          reader(page)
            .locator("img")
            .evaluateAll((images: HTMLImageElement[]) => images.every((img) => img.complete)),
        )
        .toBe(true);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`deck-strip-dark-${size.name}.png`);
    });

    test("F-652: a deck past its slides shows the first ones and says so", async ({ page }) => {
      await open(page);
      await show(page, "gauge-readings.pptx", "pptx");
      await expect(reader(page).getByTestId("artifact-cut")).toHaveText(
        "This preview shows the first 200 of 210 slides; Save gives the whole file.",
      );
      await expect(page).toHaveScreenshot(`deck-cut-dark-${size.name}.png`);
    });

    test("F-652: a slide opened larger: the report's table slide fits the window, its table read at the window's size", async ({
      page,
    }) => {
      await open(page);
      await show(page, "repairs-report.pptx", "pptx");
      await card(page, 1).click();
      const large = page.getByTestId("picture-viewer");
      await expect(large).toHaveAttribute("aria-label", "Slide 2 of 2");
      // In a wide window it opens fitted whole; on a phone, filling the height, where it reads.
      await expect(large.getByRole("button", { name: "Fit" })).toHaveAttribute(
        "aria-pressed",
        size.phone ? "false" : "true",
      );
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`deck-large-dark-${size.name}.png`);
    });

    test("F-652: a slide opened larger, zoomed to 200% on its table", async ({ page }) => {
      await open(page);
      await show(page, "repairs-report.pptx", "pptx");
      await card(page, 1).click();
      const large = page.getByTestId("picture-viewer");
      const table = large.locator(".pptx-table");
      const box = (await table.boundingBox())!;
      const level = large.locator(".picture-zoom-level");
      if (!size.phone) {
        // A double click on the table goes to actual size there; `+` twice is 200%.
        await page.mouse.dblclick(box.x + box.width * 0.5, box.y + box.height * 0.5);
        await expect(level).toHaveText("100%");
      }
      // On a phone it opened filling the height; `+` steps on from there to 200%.
      for (let press = 0; press < 8 && (await level.textContent()) !== "200%"; press += 1)
        await page.keyboard.press("+");
      await expect(large.locator(".picture-zoom-level")).toHaveText("200%");
      if (size.phone) {
        // A whole cell in view: the arrows pan in steps, the table's "Rail screws" to the left,
        // measured once the zoom has settled.
        await page.waitForTimeout(300);
        const cell = (await large.getByText("Rail screws", { exact: true }).boundingBox())!;
        for (let step = 0; step < Math.round(Math.abs(cell.x - 24) / 64); step += 1)
          await page.keyboard.press(cell.x > 24 ? "ArrowRight" : "ArrowLeft");
      }
      // The double click selected a word; the picture shows none.
      await page.evaluate(() => window.getSelection()?.removeAllRanges());
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`deck-large-200-dark-${size.name}.png`);
    });

    test("F-652: a slide in the pane takes the keyboard's focus, with the app's ring", async ({
      page,
    }) => {
      await open(page);
      await show(page, "crew-talk.pptx", "pptx");
      // From the slides' list, Tab reaches the first slide.
      await reader(page).getByRole("list", { name: "crew-talk.pptx, 3 slides" }).focus();
      await page.keyboard.press("Tab");
      await expect(card(page, 0)).toBeFocused();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`deck-focus-dark-${size.name}.png`);
    });

    test("F-652: a presentation that can't be read falls back to its facts and one sentence", async ({
      page,
    }) => {
      await open(page);
      await show(page, "old-slides.pptx", "none");
      await expect(reader(page).getByTestId("artifact-cannot")).toContainText(
        "This presentation can't be shown here. Save gives the file as it is.",
      );
      await expect(page).toHaveScreenshot(`deck-fallback-dark-${size.name}.png`);
    });
  });
}

test.describe("presentation behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-652: the strip of slides by keyboard: opens on the slide you are on, the arrows and Enter go to a slide, End reaches a cut deck's last shown slide, Escape gives focus back; nothing is fetched and no second deck is drawn", async ({
    page,
  }) => {
    const outside: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (!["127.0.0.1", "localhost"].includes(url.hostname) && !url.protocol.startsWith("data"))
        outside.push(request.url());
    });
    await open(page);
    await show(page, "crew-talk.pptx", "pptx");
    const control = reader(page).getByRole("button", { name: "Slides" });
    await control.focus();
    await page.keyboard.press("Enter");
    const strip = reader(page).getByRole("navigation", { name: "Slides" });
    const thumb = (n: number, of: number) =>
      strip.getByRole("button", { name: `Slide ${n} of ${of}`, exact: true });
    await expect(thumb(1, 3)).toBeFocused();
    await expect(thumb(1, 3)).toHaveAttribute("aria-current", "true");
    await page.keyboard.press("ArrowDown");
    await expect(reader(page).getByTestId("pdf-page-input")).toHaveValue("2");
    await expect(thumb(2, 3)).toBeFocused();
    await expect(thumb(2, 3)).toHaveAttribute("aria-current", "true");
    await thumb(3, 3).focus();
    await page.keyboard.press("Enter");
    await expect(reader(page).getByTestId("pdf-page-input")).toHaveValue("3");
    await page.keyboard.press("Escape");
    await expect(strip).toHaveCount(0);
    await expect(control).toBeFocused();
    await expect(control).toHaveAttribute("aria-expanded", "false");
    // A cut deck: End reaches the last slide shown, named with the deck's count.
    await opener(page, "gauge-readings.pptx").scrollIntoViewIfNeeded();
    await opener(page, "gauge-readings.pptx").click();
    await expect(reader(page)).toHaveAttribute("data-body", "pptx");
    await reader(page).getByRole("button", { name: "Slides" }).click();
    await expect(thumb(1, 210)).toBeFocused();
    await page.keyboard.press("End");
    await expect(thumb(200, 210)).toBeFocused();
    await expect(reader(page).getByTestId("pdf-page-input")).toHaveValue("200");
    await expect(strip.getByRole("button", { name: "Slide 201 of 210" })).toHaveCount(0);
    // Only a window of thumbnails is drawn: never a second deck.
    const drawnCards = await strip.locator(".pptx-card").count();
    expect(drawnCards).toBeGreaterThan(0);
    expect(drawnCards).toBeLessThanOrEqual(12);
    expect(outside).toEqual([]);
  });

  test("F-652: the slide you are on is the PDF viewer's indicator, in the head; Page Down and a typed number move; Find, the picture and reopening at the slide work", async ({
    page,
  }) => {
    await open(page);
    await show(page, "crew-talk.pptx", "pptx");
    const where = reader(page).getByTestId("pdf-page-input");
    await expect(where).toHaveValue("1");
    // At the reading width it is in the head, as a PDF's page field is, never over the slides.
    await expect(reader(page).locator(".files-head").getByTestId("pdf-page-input")).toBeVisible();
    await expect(reader(page).locator(".pdf-of")).toHaveText("of 3");
    // Page Down from the slides moves to the next one.
    await reader(page).getByRole("list", { name: "crew-talk.pptx, 3 slides" }).focus();
    await page.keyboard.press("PageDown");
    await expect(where).toHaveValue("2");
    // A typed number goes to that slide.
    await where.fill("3");
    await where.press("Enter");
    await expect(where).toHaveValue("3");
    // A picture on a slide, from the bytes inside the file, opens larger.
    await opener(page, "repairs-report.pptx").scrollIntoViewIfNeeded();
    await opener(page, "repairs-report.pptx").click();
    const picture = reader(page).getByRole("img", {
      name: "The fern gully bridge, with its two cracked boards",
    });
    expect(await picture.getAttribute("src")).toMatch(/^data:image\/png;base64,/);
    await picture.click();
    await expect(page.getByTestId("picture-viewer")).toBeVisible();
    await page.keyboard.press("Escape");
    // Opened again, the talk is at the slide it was left at.
    await opener(page, "crew-talk.pptx").scrollIntoViewIfNeeded();
    await opener(page, "crew-talk.pptx").click();
    await expect(where).toHaveValue("3");
    // The "i" names its kind; Find marks the slides' text.
    const about = reader(page).getByRole("button", { name: "About crew-talk.pptx" });
    await about.click();
    await expect(reader(page).locator(".info-tip-card")).toContainText(/Type\s*Presentation/);
    await about.click();
    await reader(page).getByRole("button", { name: "Find in this file" }).click();
    await expect(reader(page).locator(".reader-find input")).toBeFocused();
    await page.keyboard.type("bridge");
    // On a slide and in its notes.
    await expect(reader(page).locator(".reader-find")).toContainText("1 of 2");
    await page.keyboard.press("Escape");
    await expect(reader(page).locator("script, iframe, object, embed")).toHaveCount(0);
  });

  test("#1512: the picture's More shows with the pointer on it, inside the picture", async ({
    page,
  }) => {
    await open(page);
    await show(page, "repairs-report.pptx", "pptx");
    const picture = reader(page).locator(".pptx-picture").first();
    await picture.scrollIntoViewIfNeeded();
    const more = picture.locator(".picture-more");
    await expect(more).toHaveCSS("opacity", "0");
    await picture.hover();
    await expect(more).toHaveCSS("opacity", "1");
    const [around, button] = [(await picture.boundingBox())!, (await more.boundingBox())!];
    expect(button.x).toBeGreaterThanOrEqual(around.x);
    expect(button.y).toBeGreaterThanOrEqual(around.y);
    expect(button.x + button.width).toBeLessThanOrEqual(around.x + around.width);
    expect(button.y + button.height).toBeLessThanOrEqual(around.y + around.height);
  });

  test("F-652: Enter or a click on a slide opens it larger, live text in the picture viewer's keys; Escape returns to the slide", async ({
    page,
  }) => {
    await open(page);
    await show(page, "repairs-report.pptx", "pptx");
    const large = page.getByTestId("picture-viewer");
    // Enter on a focused slide opens it, Close focused; Tab reaches the zoom group and stays inside.
    await card(page, 1).focus();
    await page.keyboard.press("Enter");
    await expect(large).toHaveAttribute("aria-label", "Slide 2 of 2");
    const close = large.getByRole("button", { name: "Close" });
    await expect(close).toBeFocused();
    await expect(large.getByRole("button", { name: "Fit" })).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(large.getByRole("button", { name: "Fit" })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(close).toBeFocused();
    // Its text is text: the table's total reads, and can be selected.
    const total = large.getByText("Total 111.60", { exact: true });
    await expect(total).toBeVisible();
    const selected = await total.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      return selection.toString();
    });
    expect(selected).toBe("Total 111.60");
    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    // Its picture is part of the slide here, not another way larger.
    await expect(large.locator(".picture-open, button.picture-more")).toHaveCount(0);
    // Escape closes it and focus goes back to the slide it came from.
    await page.keyboard.press("Escape");
    await expect(large).toHaveCount(0);
    await expect(card(page, 1)).toBeFocused();
    // A click opens it too; a click on the slide's picture opens the picture alone.
    await card(page, 1).click({ position: { x: 4, y: 4 } });
    await expect(large).toHaveAttribute("aria-label", "Slide 2 of 2");
    await page.keyboard.press("Escape");
    await reader(page)
      .getByRole("img", { name: "The fern gully bridge, with its two cracked boards" })
      .click();
    await expect(large).toHaveCount(1);
    await expect(large).toHaveAttribute(
      "aria-label",
      "The fern gully bridge, with its two cracked boards",
    );
    await page.keyboard.press("Escape");
    await expect(large).toHaveCount(0);
  });

  test("F-652: a click inside a picture's view over the app never opens the slide behind it", async ({
    page,
  }) => {
    await open(page);
    await show(page, "repairs-report.pptx", "pptx");
    const views = page.getByTestId("picture-viewer");
    const photo = "The fern gully bridge, with its two cracked boards";
    // A click on the enlarged photo: its view alone stays open.
    await reader(page).getByRole("img", { name: photo }).click();
    await expect(views).toHaveAttribute("aria-label", photo);
    await views.getByRole("img", { name: photo }).click();
    await page.waitForTimeout(400);
    await expect(views).toHaveCount(1);
    await expect(views).toHaveAttribute("aria-label", photo);
    await page.keyboard.press("Escape");
    await expect(views).toHaveCount(0);
    // A click on its backdrop closes it, and opens nothing in its place.
    await reader(page).getByRole("img", { name: photo }).click();
    await expect(views).toHaveAttribute("aria-label", photo);
    const view = page.viewportSize()!;
    await page.mouse.click(view.width - 6, view.height - 6);
    await expect(views).toHaveCount(0);
    await page.waitForTimeout(400);
    await expect(views).toHaveCount(0);
  });

  test("F-652: zoomed in, a drag on a slide's text selects it; a drag on its blank space pans", async ({
    page,
  }) => {
    await open(page);
    await show(page, "repairs-report.pptx", "pptx");
    await card(page, 1).click();
    const large = page.getByTestId("picture-viewer");
    await expect(large.getByRole("button", { name: "Fit" })).toBeVisible();
    for (let press = 0; press < 3; press += 1) await page.keyboard.press("+");
    await expect(large.locator(".picture-zoom-level")).toHaveText("200%");
    await page.waitForTimeout(300);
    const slide = large.locator(".picture-zoom-content");
    const placed = () => slide.evaluate((element) => (element as HTMLElement).style.transform);
    const before = await placed();
    // Across a cost in view, "64.00": its text selected, the slide where it was.
    const words = (await large.getByText("64.00", { exact: true }).boundingBox())!;
    await page.mouse.move(words.x + 2, words.y + words.height / 2);
    await page.mouse.down();
    await page.mouse.move(words.x + words.width - 2, words.y + words.height / 2, { steps: 6 });
    await page.mouse.up();
    expect(await placed()).toBe(before);
    expect(await page.evaluate(() => window.getSelection()?.toString())).toContain("64");
    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    // From the slide's blank space below its table: it pans.
    const table = (await large.locator(".pptx-table").boundingBox())!;
    const blank = { x: table.x + table.width / 2, y: table.y + table.height + 120 };
    await page.mouse.move(blank.x, blank.y);
    await page.mouse.down();
    await page.mouse.move(blank.x - 80, blank.y - 60, { steps: 6 });
    await page.mouse.up();
    expect(await placed()).not.toBe(before);
  });

  test("F-652: a double click on a slide's word selects it and opens nothing", async ({ page }) => {
    await open(page);
    await show(page, "repairs-report.pptx", "pptx");
    await card(page, 1).getByText("Costs", { exact: true }).dblclick();
    expect(await page.evaluate(() => window.getSelection()?.toString().trim())).toBe("Costs");
    await page.waitForTimeout(400);
    await expect(page.getByTestId("picture-viewer")).toHaveCount(0);
  });
});
