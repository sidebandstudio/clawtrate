// A sequence diagram written in Markdown (F-639), drawn by the app's own reader in a worker: in a
// bot's message and in a report opened in the Work pane, its source behind "Source", a kind the
// app doesn't draw yet and one that doesn't read shown as their source with one sentence, and the
// diagram opened larger. A wide one is drawn whole, with a named Open larger beside its Source
// when that makes its words small. Dark at 1440 and phone width, the pipeline also at 320, the
// report also light. The scene is
// `artifact-diagram` (apps/desktop/src/fixture/bot-files.ts); its diagrams are made up.
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  pressFileRow,
  settle,
  SIZES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const NARROW = { name: "320", width: 320, height: 568, phone: true };
/** A drawn diagram's named control, which says which diagram it opens. */
const larger = (scope: ReturnType<Page["locator"]>) =>
  scope.getByRole("button", { name: /^Open larger: / });

/** That a diagram is whole in its block: none of it off the edge, nothing to scroll sideways. */
async function whole(chart: ReturnType<Page["locator"]>) {
  const fit = await chart.evaluate((figure: HTMLElement) => {
    const img = figure.querySelector("img")!.getBoundingClientRect();
    const box = figure.getBoundingClientRect();
    return {
      inside: img.left >= box.left - 0.5 && img.right <= box.right + 0.5,
      scrolls: figure.scrollWidth > figure.clientWidth + 1,
      onPage: img.right <= document.documentElement.clientWidth + 0.5,
    };
  });
  expect(fit).toEqual({ inside: true, scrolls: false, onPage: true });
}
const REPORT = "deploy-report.md";
const SIGN_IN = "Sequence diagram between Person, App and Gateway";
const DEPLOY = "Sequence diagram between Build server, Registry and Home server";
const DISK = "Pie chart: Disk use";
const FOLDERS = "Pie chart: Where the space goes on the archive server, by folder and year";

/** A report's pie chart, drawn, in the middle of the pane or with its end at the pane's: its figure. */
async function pie(page: Page, name: string, block: ScrollLogicalPosition = "center") {
  await drawn(page, reader(page).locator(".md"), name);
  const figure = reader(page)
    .locator(".md-diagram")
    .filter({ has: page.getByRole("img", { name, exact: true }) });
  await figure.evaluate((each, at) => each.scrollIntoView({ block: at, inline: "nearest" }), block);
  return figure;
}

const open = (page: Page, theme: "dark" | "light" = "dark") =>
  openFixture(page, `scene=artifact-diagram&${OTTO_DISK}&panel=closed`, theme);
const reader = (page: Page) => page.getByTestId("artifact-reader");
const opener = (page: Page, name = REPORT) =>
  page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator(".bot-file-open");
/** A drawn diagram's picture, by its text, once it has decoded. */
async function drawn(page: Page, scope: ReturnType<Page["locator"]>, name: string) {
  const picture = scope.getByRole("img", { name, exact: true });
  await expect(picture).toBeVisible();
  await expect
    .poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0))
    .toBe(true);
  return picture;
}

async function rest(page: Page) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settle(page);
}

/** The report open in the pane, its diagram drawn and its two refusals shown. */
async function report(page: Page) {
  await pressFileRow(page, opener(page));
  await expect(reader(page)).toHaveAttribute("data-body", "markdown");
  const picture = await drawn(page, reader(page).locator(".md"), DEPLOY);
  await expect(reader(page).locator(".md-diagram-why")).toHaveCount(2);
  return picture;
}

/** The flowchart report open in the pane, its three flowcharts drawn. */
async function flowcharts(page: Page) {
  await pressFileRow(page, opener(page, "disk-flowcharts.md"));
  await expect(reader(page)).toHaveAttribute("data-body", "markdown");
  const md = reader(page).locator(".md");
  await expect(md.locator(".md-diagram img")).toHaveCount(3);
  await expect
    .poll(() =>
      md
        .locator(".md-diagram img")
        .evaluateAll((all: HTMLImageElement[]) =>
          all.every((img) => img.complete && img.naturalWidth > 0),
        ),
    )
    .toBe(true);
  return md.locator(".md-diagram");
}

for (const size of [WIDE, PHONE]) {
  test.describe(`diagrams ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    for (const [at, name] of [
      [0, "decision"],
      [1, "pipeline"],
      [2, "workers"],
    ] as const)
      test(`F-639: a flowchart, ${name}, drawn in the Work pane`, async ({ page }) => {
        await open(page);
        const drawnCharts = await flowcharts(page);
        // The chart in the middle of the pane, whole where it fits.
        await drawnCharts
          .nth(at)
          .evaluate((chart) => chart.scrollIntoView({ block: "center", inline: "nearest" }));
        await whole(drawnCharts.nth(at));
        await rest(page);
        await expect(page).toHaveScreenshot(`diagram-flow-${name}-dark-${size.name}.png`);
      });

    test("F-639: a sequence diagram in a bot's message is drawn in it", async ({ page }) => {
      await open(page);
      const picture = await drawn(page, page.locator(".msg-unit"), SIGN_IN);
      await picture.scrollIntoViewIfNeeded();
      await rest(page);
      await expect(page).toHaveScreenshot(`diagram-message-dark-${size.name}.png`);
    });

    test("F-639: a report's sequence diagram drawn in the Work pane", async ({ page }) => {
      await open(page);
      await report(page);
      await rest(page);
      await expect(page).toHaveScreenshot(`diagram-report-dark-${size.name}.png`);
    });

    test("F-639: a drawn diagram's source behind Source", async ({ page }) => {
      await open(page);
      await report(page);
      const source = reader(page).locator(".md-diagram-source").first();
      const summary = source.locator("summary");
      const chevron = summary.locator(".chevron");
      await expect(summary).toHaveCSS("list-style-type", "none");
      await expect(chevron).toHaveCSS("transform", "none");
      await summary.click();
      await expect(chevron).toHaveCSS("transform", "matrix(0, 1, -1, 0, 0, 0)");
      await expect(source.locator("code")).toContainText("participant CI as Build server");
      await source.scrollIntoViewIfNeeded();
      await rest(page);
      await expect(page).toHaveScreenshot(`diagram-source-dark-${size.name}.png`);
    });

    test("F-639: a kind not drawn and one that doesn't read show their source with one sentence", async ({
      page,
    }) => {
      await open(page);
      await report(page);
      const why = reader(page).locator(".md-diagram-why");
      await expect(why).toHaveText([
        "This kind of diagram isn't drawn here, so its source is shown.",
        "This diagram couldn't be read at line 3, so its source is shown.",
      ]);
      await why.first().scrollIntoViewIfNeeded();
      await rest(page);
      await expect(page).toHaveScreenshot(`diagram-fallback-dark-${size.name}.png`);
    });

    test("F-639: a diagram opened larger in the picture viewer", async ({ page }) => {
      await open(page);
      const picture = await report(page);
      await picture.click();
      const large = page.getByTestId("picture-viewer");
      await expect(large).toHaveAttribute("aria-label", DEPLOY);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`diagram-large-dark-${size.name}.png`);
    });
  });
}

for (const size of [WIDE, PHONE])
  test.describe(`pie charts ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-639: a report's pie chart of two slices, with its legend's values and shares", async ({
      page,
    }) => {
      await open(page);
      await report(page);
      await pie(page, DISK);
      await rest(page);
      await expect(page).toHaveScreenshot(`diagram-pie-dark-${size.name}.png`);
    });

    test("F-639: a pie chart of eight slices with long labels, a very thin one with its legend line", async ({
      page,
    }) => {
      await open(page);
      await report(page);
      // Taller than a phone's pane: its end in view, its title and pie above.
      const figure = await pie(page, FOLDERS, "end");
      // Every slice is in the table a screen reader is given, the thinnest too.
      await expect(figure.locator("table tbody tr")).toHaveCount(8);
      await expect(figure.locator("table tbody tr").last()).toHaveText("Scratch0.50.1%");
      await rest(page);
      await expect(page).toHaveScreenshot(`diagram-pie-many-dark-${size.name}.png`);
    });
  });

test.describe("pie charts by keyboard", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-639: with a pie focused, the arrow keys go through its slices, each said and outlined; Escape lets go; Enter opens it larger", async ({
    page,
  }) => {
    await open(page);
    await report(page);
    const figure = await pie(page, DISK);
    const button = figure.getByRole("button", { name: DISK, exact: true });
    const said = figure.getByRole("status");
    const mark = figure.getByTestId("pie-mark");
    await button.focus();
    await expect(button).toHaveAccessibleDescription(/Arrow keys go through its slices\./);
    await expect(mark).toHaveCount(0);
    await page.keyboard.press("ArrowRight");
    await expect(said).toHaveText("Slice 1 of 2: Logs, 40, 53.3%");
    await expect(mark).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await expect(said).toHaveText("Slice 2 of 2: Images, 35, 46.7%");
    await page.keyboard.press("ArrowRight");
    await expect(said).toHaveText("Slice 2 of 2: Images, 35, 46.7%");
    await page.keyboard.press("Home");
    await expect(said).toHaveText("Slice 1 of 2: Logs, 40, 53.3%");
    await page.keyboard.press("End");
    await expect(said).toHaveText("Slice 2 of 2: Images, 35, 46.7%");
    await page.keyboard.press("ArrowLeft");
    await expect(said).toHaveText("Slice 1 of 2: Logs, 40, 53.3%");
    // Escape lets go of the slice, and the file stays open.
    await page.keyboard.press("Escape");
    await expect(mark).toHaveCount(0);
    await expect(said).toHaveText("");
    await expect(reader(page)).toHaveAttribute("data-body", "markdown");
    await expect(button).toBeFocused();
    // Enter still opens it larger; Escape closes that and focus comes back.
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("picture-viewer")).toHaveAttribute("aria-label", DISK);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("picture-viewer")).toHaveCount(0);
    await expect(button).toBeFocused();
    // Tab moves on, and the slice being read goes with the focus.
    await page.keyboard.press("End");
    await expect(mark).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(mark).toHaveCount(0);
  });

  test("F-639: the thinnest slice is reached by keyboard too, outlined with its legend line", async ({
    page,
  }) => {
    await open(page);
    await report(page);
    // The chart's end in view, its last legend line, the thinnest slice's, whole.
    const figure = await pie(page, FOLDERS, "end");
    await figure.getByRole("button", { name: FOLDERS, exact: true }).focus();
    await page.keyboard.press("End");
    await expect(figure.getByRole("status")).toHaveText("Slice 8 of 8: Scratch, 0.5, 0.1%");
    await page.mouse.move(0, 0);
    await settle(page);
    await expect(page).toHaveScreenshot("diagram-pie-keys-dark-1440.png");
  });
});

test.describe("diagrams 320", () => {
  test.use(contextFor(NARROW, "dark"));

  test("F-639: a pie drawn small at 320 offers Open larger; its picture keeps its keys: the arrows go through its slices, Escape lets go, Enter opens it larger", async ({
    page,
  }) => {
    await open(page);
    await report(page);
    const figure = await pie(page, FOLDERS, "end");
    await whole(figure);
    const control = larger(figure);
    await expect(control).toBeVisible();
    await expect(control).toHaveText("Open larger");
    const button = figure.getByRole("button", { name: FOLDERS, exact: true });
    const said = figure.getByRole("status");
    const view = page.getByTestId("picture-viewer");
    // The picture: the arrows say each slice, Escape lets go and the file stays open.
    await button.focus();
    await page.keyboard.press("ArrowRight");
    await expect(said).toHaveText(
      /^Slice 1 of 8: Photos from the family archive, sorted by year, 212, 38\.\d%$/,
    );
    await page.keyboard.press("End");
    await expect(said).toHaveText("Slice 8 of 8: Scratch, 0.5, 0.1%");
    await page.keyboard.press("Escape");
    await expect(said).toHaveText("");
    await expect(view).toHaveCount(0);
    await expect(reader(page)).toHaveAttribute("data-body", "markdown");
    // Enter on the picture opens it larger; closing gives focus back to the picture.
    await page.keyboard.press("Enter");
    await expect(view).toHaveAttribute("aria-label", FOLDERS);
    await page.keyboard.press("Escape");
    await expect(view).toHaveCount(0);
    await expect(button).toBeFocused();
    // The named control opens it too, and closing gives focus back to the control; the arrows
    // there are the page's own, not the slices'.
    await control.focus();
    await page.keyboard.press("ArrowRight");
    await expect(said).toHaveText("");
    await page.keyboard.press("Enter");
    await expect(view).toHaveAttribute("aria-label", FOLDERS);
    await page.keyboard.press("Escape");
    await expect(view).toHaveCount(0);
    await expect(control).toBeFocused();
    await page.mouse.move(0, 0);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await settle(page);
    await expect(page).toHaveScreenshot("diagram-pie-many-dark-320.png");
  });

  test("#1592: in a very narrow column Open larger is under Source, never over it", async ({
    page,
  }) => {
    await open(page);
    const pipeline = (await flowcharts(page)).nth(1);
    const source = pipeline.locator(".md-diagram-source summary");
    await expect(larger(pipeline)).toBeVisible();
    const places = async () =>
      Promise.all([source, larger(pipeline)].map(async (each) => (await each.boundingBox())!));
    const [wideSource, wideLarger] = await places();
    expect(Math.abs(wideSource!.y - wideLarger!.y)).toBeLessThan(wideSource!.height);
    await pipeline.evaluate((figure) => ((figure as HTMLElement).style.width = "130px"));
    await expect
      .poll(async () => {
        const [one, two] = await places();
        return two!.y >= one!.y + one!.height;
      })
      .toBe(true);
  });

  test("F-639: a wide flowchart is whole at 320, with its Open larger named beside Source", async ({
    page,
  }) => {
    await open(page);
    const charts = await flowcharts(page);
    const pipeline = charts.nth(1);
    await pipeline.evaluate((chart) =>
      chart.scrollIntoView({ block: "center", inline: "nearest" }),
    );
    await whole(pipeline);
    await expect(larger(pipeline)).toBeVisible();
    await expect(larger(pipeline)).toHaveText("Open larger");
    await rest(page);
    await expect(page).toHaveScreenshot("diagram-flow-pipeline-dark-320.png");
  });
});

test.describe("diagrams whole", () => {
  for (const size of [WIDE, PHONE, NARROW])
    test.describe(size.name, () => {
      test.use(contextFor(size, "dark"));

      test(`F-639: every diagram is whole at ${size.name}, and Open larger is named only where its words are drawn small`, async ({
        page,
      }) => {
        await open(page);
        // In the message, then the three charts in the pane, then the report's.
        const message = page.locator(".msg-unit .md-diagram");
        await expect(message).toHaveCount(1);
        await whole(message);
        const charts = await flowcharts(page);
        for (let at = 0; at < 3; at += 1) await whole(charts.nth(at));
        const scale = (chart: ReturnType<Page["locator"]>) =>
          chart.evaluate((figure: HTMLElement) => {
            const img = figure.querySelector("img") as HTMLImageElement;
            return img.getBoundingClientRect().width / img.naturalWidth;
          });
        for (const chart of [message, charts.nth(0), charts.nth(1), charts.nth(2)])
          await expect(larger(chart)).toHaveCount((await scale(chart)) * 14 < 12 ? 1 : 0);
        // The decision fits at its own size everywhere: no control. The pipeline never does.
        await expect(larger(charts.nth(0))).toHaveCount(0);
        await expect(larger(charts.nth(1))).toHaveCount(1);
        // The report's pies, under the same rule.
        await open(page);
        await report(page);
        for (const name of [DISK, FOLDERS]) {
          const figure = await pie(page, name);
          await whole(figure);
          await expect(larger(figure)).toHaveCount((await scale(figure)) * 14 < 12 ? 1 : 0);
        }
      });
    });
});

test.describe("diagrams light", () => {
  test.use(contextFor(WIDE, "light"));

  test("F-639: a report's diagram in the app's light colours", async ({ page }) => {
    await open(page, "light");
    await report(page);
    await rest(page);
    await expect(page).toHaveScreenshot("diagram-report-light-1440.png");
  });

  test("F-639: a report's pie chart in the app's light colours", async ({ page }) => {
    await open(page, "light");
    await report(page);
    await pie(page, DISK);
    await rest(page);
    await expect(page).toHaveScreenshot("diagram-pie-light-1440.png");
  });
});

test.describe("diagrams on a phone", () => {
  test.use(contextFor(PHONE, "dark"));

  test("F-639: Open larger opens the pipeline by keyboard and by touch, and Close gives focus back to it", async ({
    page,
  }) => {
    await open(page);
    const pipeline = (await flowcharts(page)).nth(1);
    const control = larger(pipeline);
    await control.focus();
    await page.keyboard.press("Enter");
    const view = page.getByTestId("picture-viewer");
    await expect(view).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(view).toHaveCount(0);
    await expect(control).toBeFocused();
    await page.keyboard.press(" ");
    await expect(view).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(control).toBeFocused();
    await control.tap();
    await expect(view).toBeVisible();
    await page.getByRole("button", { name: "Close", exact: true }).tap();
    await expect(view).toHaveCount(0);
    await expect(control).toBeFocused();
  });

  test("F-639: the large view keeps its zoom through a redraw: the same view, still at actual size", async ({
    page,
  }) => {
    await open(page);
    const pipeline = (await flowcharts(page)).nth(1);
    await larger(pipeline).click();
    const view = page.getByTestId("picture-viewer");
    await expect(view).toBeVisible();
    const level = view.locator(".picture-zoom-level");
    const fit = await level.textContent();
    await view.getByRole("button", { name: "Actual size", exact: true }).click();
    await expect(level).toHaveText("100%");
    expect(fit).not.toBe("100%");
    await view.evaluate((node) => ((node as unknown as { kept: boolean }).kept = true));
    // The theme changes while it is open: the block draws again in the new colours.
    await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
    await page.waitForTimeout(800);
    expect(await view.evaluate((node) => (node as unknown as { kept?: boolean }).kept)).toBe(true);
    await expect(level).toHaveText("100%");
    await page.keyboard.press("Escape");
    await expect(view).toHaveCount(0);
    await expect(larger(pipeline)).toBeFocused();
  });
});

test.describe("diagrams behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-639: a drawn diagram is a picture only; it opens larger and focus comes back; Find reaches its source", async ({
    page,
  }) => {
    await open(page);
    const picture = await report(page);
    // A picture from a `data:` address, its text the diagram's; nothing in the block runs.
    expect(await picture.getAttribute("src")).toMatch(/^data:image\/svg\+xml;base64,/);
    // The picture is an image: nothing of it is in the page as markup.
    await expect(reader(page).locator(".md-diagram-open > :not(img)")).toHaveCount(0);
    await expect(
      reader(page).locator(".md script, .md iframe, .md object, .md foreignObject"),
    ).toHaveCount(0);
    // A click opens it larger; Escape closes it and focus goes back to it.
    const button = reader(page).locator(".md-diagram-open").first();
    await button.click();
    await expect(page.getByTestId("picture-viewer")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("picture-viewer")).toHaveCount(0);
    await expect(button).toBeFocused();
    // Text in the diagram is in the picture: Find reaches the block's source, and opens it to
    // show the match it counts.
    const source = reader(page).locator(".md-diagram-source").first();
    await expect(source).not.toHaveAttribute("open", "");
    await reader(page).getByRole("button", { name: "Find in this file" }).click();
    await page.keyboard.type("Build server");
    await expect(reader(page).locator(".reader-find")).toContainText(/of [1-9]/);
    await expect(source).toHaveAttribute("open", "");
  });

  test("F-639: a diagram whose reader can't load shows its source in its place; the message and panel stay", async ({
    page,
  }) => {
    // The diagram's own chunk is refused, as a failed download would be.
    await page.route(/MermaidBlock/, (route) => route.abort());
    await open(page);
    const message = page.locator(".msg-unit").filter({ hasText: "Like this:" });
    await expect(message).toBeVisible();
    await expect(message.locator(".md-diagram-why")).toHaveText(
      "This diagram couldn't be drawn here, so its source is shown.",
    );
    await expect(message.locator("code").first()).toContainText("sequenceDiagram");
    await expect(message).toContainText("And the report:");
    await expect(page.getByText("How does signing in reach the gateway?")).toBeVisible();
  });

  test("F-639 #1592: the large view stays open through a redraw and shows the new picture, until Close", async ({
    page,
  }) => {
    await open(page);
    const picture = await report(page);
    await picture.click();
    const large = page.getByTestId("picture-viewer");
    await expect(large).toBeVisible();
    const before = await large.locator("img").getAttribute("src");
    // Zoomed in twice past its actual size: where the redraw has to leave it.
    const level = large.locator(".picture-zoom-level");
    await large.getByRole("button", { name: "Actual size", exact: true }).click();
    await expect(level).toHaveText("100%");
    await page.keyboard.press("+");
    await page.keyboard.press("+");
    await expect(level).toHaveText("200%");
    // The theme changes while it is open: the block draws again in the new colours, and the view
    // never leaves the page, even for a moment.
    await page.evaluate(() => {
      const seen = window as unknown as { viewerLeft: boolean };
      seen.viewerLeft = false;
      new MutationObserver(() => {
        if (!document.querySelector('[data-testid="picture-viewer"]')) seen.viewerLeft = true;
      }).observe(document.body, { childList: true, subtree: true });
      document.documentElement.dataset.theme = "light";
    });
    await page.waitForTimeout(800);
    expect(
      await page.evaluate(() => (window as unknown as { viewerLeft: boolean }).viewerLeft),
    ).toBe(false);
    await expect(large).toHaveCount(1);
    await expect(large.locator("img")).not.toHaveAttribute("src", before!);
    await expect(large.locator("img")).toHaveAttribute("src", (await picture.getAttribute("src"))!);
    await expect(level).toHaveText("200%");
    await page.keyboard.press("Escape");
    await expect(large).toHaveCount(0);
    // Closed, it doesn't come back when the next drawing arrives.
    await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
    await page.waitForTimeout(800);
    await expect(large).toHaveCount(0);
  });
});
