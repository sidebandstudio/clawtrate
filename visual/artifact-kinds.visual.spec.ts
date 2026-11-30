// More kinds of file a bot hands over, open in the Work pane (work-pane.md, section 13; #1370,
// F-307): a table with its header held at the top, JSON laid out, JSON that doesn't parse and
// JSON nested too deep, and an SVG drawn as a picture that runs and loads nothing. Dark, at 1440
// and phone width.
// The scene is apps/desktop/src/fixture/bot-kinds.ts, all of it made up.
import { expect as pictureOnly, test, type Page } from "@playwright/test";
import { KINDS_SVG } from "../apps/desktop/src/fixture/bot-kinds.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const open = (page: Page) =>
  openFixture(page, `scene=artifact-kinds&${OTTO_DISK}&panel=closed`, "dark");
const opener = (page: Page, name: string) =>
  page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator(".bot-file-open");
const reader = (page: Page) => page.getByTestId("artifact-reader");

/** Open `name` in the pane and wait for its body, with nothing hovered or focused. */
async function show(page: Page, name: string, body: string) {
  await opener(page, name).scrollIntoViewIfNeeded();
  await opener(page, name).click();
  await expect(reader(page)).toHaveAttribute("data-state", "content");
  await expect(reader(page)).toHaveAttribute("data-body", body);
  await rest(page);
}

async function rest(page: Page) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settle(page);
}

for (const size of [WIDE, PHONE]) {
  test.describe(`artifact kinds ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#1370: a table file, its first row heading the columns, matches its baseline", async ({
      page,
    }) => {
      await open(page);
      await show(page, "loop-stops.csv", "table");
      await expect(reader(page).locator("thead th")).toHaveText(["stop", "km", "climb_m", "note"]);
      // A quote inside a quoted field, and a line break inside one, read as the file wrote them.
      await expect(reader(page).locator("tbody tr").nth(2).locator("td").nth(3)).toHaveText(
        'Best view, "windy"',
      );
      await expect(page).toHaveScreenshot(`artifact-table-dark-${size.name}.png`);
    });

    test("#1370: JSON laid out and coloured matches its baseline", async ({ page }) => {
      await open(page);
      await show(page, "plan.json", "json");
      await expect(reader(page).locator(".code-view[data-highlighted]")).toBeVisible();
      await expect(reader(page).locator(".code-line").nth(1)).toHaveText(
        /^2\s+"route": "Ridge loop",\s*$/,
      );
      await rest(page);
      await expect(page).toHaveScreenshot(`artifact-json-dark-${size.name}.png`);
    });

    test("#1370: an SVG drawn as a picture matches its baseline", async ({ page }) => {
      await open(page);
      await show(page, "loop-map.svg", "svg");
      const picture = reader(page).locator(".reader-svg img");
      await expect
        .poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth))
        .toBe(320);
      await rest(page);
      await expect(page).toHaveScreenshot(`artifact-svg-dark-${size.name}.png`);
    });
  });
}

test.describe("artifact kinds states 1440", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#1370: a table past its bounds says how many of how many, and matches its baseline", async ({
    page,
  }) => {
    await open(page);
    await show(page, "readings.csv", "table");
    await expect(reader(page).getByTestId("artifact-cut")).toHaveText(
      "This preview shows the first 500 of 600 rows and 50 of 56 columns, the most it shows; Download and Copy give the whole file.",
    );
    await expect(reader(page).locator("tr")).toHaveCount(500);
    await expect(reader(page).locator("thead th")).toHaveCount(50);
    await expect(reader(page).locator("thead th").first()).toHaveText("reading 1");
    await expect(reader(page).locator("thead th").last()).toHaveText("reading 50");
    await expect(reader(page).locator("tbody tr").first().locator("td")).toHaveCount(50);
    // The picture alone: the text of 500 rows of 50 cells would be a snapshot of 25,000 lines.
    // What it says is held above, by the sentence and the counts.
    await pictureOnly(page).toHaveScreenshot("artifact-table-cut-dark-1440.png");
  });

  test("#1370: JSON that doesn't parse shows as text with no word about it, and matches its baseline", async ({
    page,
  }) => {
    await open(page);
    await show(page, "draft-plan.json", "code");
    await expect(reader(page).getByRole("tablist")).toHaveCount(0);
    await expect(reader(page).getByTestId("artifact-cut")).toHaveCount(0);
    await expect(reader(page).locator(".code-view")).toBeVisible();
    await rest(page);
    await expect(page).toHaveScreenshot("artifact-json-unparsed-dark-1440.png");
  });

  test("#1370: JSON nested too deep shows its source under its sentence, and matches its baseline", async ({
    page,
  }) => {
    await open(page);
    await show(page, "nested.json", "json");
    await expect(reader(page).getByTestId("artifact-source-only")).toHaveText(
      "This file is shown as its source: it nests deeper than 64 levels, more than the preview lays out.",
    );
    await rest(page);
    await expect(page).toHaveScreenshot("artifact-json-deep-dark-1440.png");
  });
});

test.describe("artifact kinds behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#1370: an SVG with a script, an outside picture and an outside stylesheet runs nothing and fetches nothing; inline, the same file would", async ({
    page,
    browser,
  }) => {
    const requests: string[] = [];
    await page.context().route("**/*", (route) => {
      const url = route.request().url();
      if (url.startsWith("http://127.0.0.1:")) return route.continue();
      requests.push(url);
      return route.fulfill({ contentType: "text/plain", body: "reached" });
    });
    await open(page);
    await show(page, "loop-map.svg", "svg");
    const picture = reader(page).locator(".reader-svg img");
    await expect
      .poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth))
      .toBe(320);
    // Drawn only through an <img> whose address is the bytes the app holds.
    expect(await picture.getAttribute("src")).toMatch(/^data:image\/svg\+xml;base64,/);
    // Its elements are never in the app's document. (Under its message the conversation shows
    // its source as code: text, never elements.)
    await expect(page.locator("svg text, svg image, svg script")).toHaveCount(0);
    expect(await reader(page).innerHTML()).not.toContain("pictures.example");
    // Opened large in the viewer, it is still only an <img>.
    await picture.click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(requests).toEqual([]);
    expect(await page.title()).not.toBe("ran");

    // The control: the same file in a document of its own runs its script and fetches.
    const control = await browser.newContext();
    const seen: string[] = [];
    await control.route("**/*", (route) => {
      seen.push(route.request().url());
      return route.fulfill({ contentType: "text/plain", body: "reached" });
    });
    const plain = await control.newPage();
    await plain.setContent(KINDS_SVG.replace(/^<\?xml[^>]*\?>\n/, ""));
    await expect.poll(() => plain.title()).toBe("ran");
    await expect.poll(() => seen.some((url) => url.includes("pictures.example"))).toBe(true);
    await control.close();
  });

  test("#1370: the table's header row stays in view while its body scrolls", async ({ page }) => {
    await open(page);
    await show(page, "readings.csv", "table");
    const box = reader(page).getByTestId("artifact-table");
    const head = box.locator("thead th").first();
    const before = (await head.boundingBox())!;
    await box.evaluate((element) => element.scrollTo(0, 4_000));
    await expect.poll(() => box.evaluate((element) => element.scrollTop)).toBeGreaterThan(1_000);
    const after = (await head.boundingBox())!;
    expect(after.y).toBe(before.y);
    await expect(head).toBeInViewport();
  });
});
