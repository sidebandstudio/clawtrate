// A file in a bot's workspace, opened from Files, with the same preview as the same file handed
// over (F-637; work-pane.md, sections 6 and 13): a table, a laid-out JSON tree, a drawing and a
// page, each with Source beside it, drawn by the handed-over reader's own code. JSON that doesn't
// parse is its text; JSON nested too deep, a table past its bounds and a file over the gateway's
// limit say what they say elsewhere; loading and a failed read are as before. Dark at 1440 and
// phone width, one picture in light. The scene is apps/desktop/src/fixture/files-kinds.ts, all
// of it made up.
import { test, type Page } from "@playwright/test";
import { KINDS_DISK_TABLE } from "../apps/desktop/src/fixture/files-kinds.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  pictureOnly,
  settle,
  SIZES,
} from "./fixture.ts";
import { FILES, filesPanel, listed, openRow } from "./files-helpers.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const reader = (page: Page) => page.getByTestId("file-reader");
const views = (page: Page) => reader(page).getByRole("tablist", { name: "View" });
const findButton = (page: Page) =>
  reader(page).locator(".files-head").getByRole("button", { name: "Find in this file" });
const wrapLines = (page: Page) => reader(page).getByRole("button", { name: "Wrap lines" });

/** Files open on Otto's workspace, in its `data` folder. */
async function openData(page: Page, theme: "dark" | "light" = "dark", extra = "") {
  await openFixture(page, `${FILES}&files=kinds${extra}`, theme);
  await listed(page);
  await filesPanel(page)
    .getByRole("button", { name: "Otto's workspace, all files, by folder" })
    .click();
  await filesPanel(page).locator('[data-row="folder:data"]').click();
  await expect(page.getByRole("heading", { name: "data" })).toBeFocused();
}

/** Open a file of the folder and wait for its reader's body. */
async function show(page: Page, name: string, body: string) {
  await filesPanel(page).locator(".file-row", { hasText: name }).first().click();
  await expect(reader(page)).toBeVisible();
  await expect(reader(page).locator(`.reader-body ${body}`).first()).toBeVisible();
}

/** Nothing hovered or focused, and the frame drawn. */
async function rest(page: Page) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settle(page);
}

/** The drawing, once its picture has loaded from the bytes the app holds. */
async function drawing(page: Page) {
  const picture = reader(page).locator(".reader-svg img");
  await expect
    .poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth))
    .toBe(320);
  return picture;
}

for (const size of [WIDE, PHONE]) {
  test.describe(`workspace kinds ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-637: a workspace table, its first row heading the columns, matches its baseline", async ({
      page,
    }) => {
      await openData(page);
      await show(page, "disk-by-folder.csv", '[data-testid="artifact-table"]');
      await expect(reader(page).locator("thead th")).toHaveText([
        "folder",
        "before_gb",
        "after_gb",
        "note",
      ]);
      await expect(reader(page).locator("tbody tr").nth(2).locator("td").nth(3)).toHaveText(
        'Weekly, "keep 4"',
      );
      await rest(page);
      await expect(page).toHaveScreenshot(`workspace-table-dark-${size.name}.png`);
    });

    test("F-637: a workspace JSON file laid out as a tree matches its baseline", async ({
      page,
    }) => {
      await openData(page);
      await show(page, "cleanup-plan.json", ".code-view[data-highlighted]");
      await expect(reader(page).locator(".code-line").nth(1)).toHaveText(
        /^2\s+"machine": "media-box",\s*$/,
      );
      await rest(page);
      await expect(page).toHaveScreenshot(`workspace-json-dark-${size.name}.png`);
    });

    test("F-637: a workspace drawing matches its baseline", async ({ page }) => {
      await openData(page);
      await show(page, "usage.svg", ".reader-svg img");
      await drawing(page);
      await rest(page);
      await expect(page).toHaveScreenshot(`workspace-svg-dark-${size.name}.png`);
    });

    test("F-637: a workspace page in its fence matches its baseline", async ({ page }) => {
      await openData(page);
      await show(page, "status.html", '[data-testid="page-frame"]');
      await expect(
        page.frameLocator('[data-testid="page-frame"]').getByRole("heading", { name: "Media box" }),
      ).toBeVisible();
      await rest(page);
      await expect(page).toHaveScreenshot(`workspace-page-dark-${size.name}.png`);
    });

    test("F-637: a workspace table in Source, with Find and Wrap lines, matches its baseline", async ({
      page,
    }) => {
      await openData(page);
      await show(page, "disk-by-folder.csv", '[data-testid="artifact-table"]');
      await views(page).getByRole("tab", { name: "Source" }).click();
      await expect(reader(page).locator(".code-view")).toBeVisible();
      await expect(wrapLines(page)).toBeVisible();
      await rest(page);
      await expect(page).toHaveScreenshot(`workspace-table-source-dark-${size.name}.png`);
    });
  });
}

/** The drawing's More: whole and inside the drawing's own box, not placed against the pane. */
async function moreInside(page: Page, scope: ReturnType<Page["getByTestId"]>) {
  const preview = scope.locator(".reader-svg");
  const more = preview.getByRole("button", { name: "More", exact: true });
  await expect(more).toBeVisible();
  const [box, button] = [(await preview.boundingBox())!, (await more.boundingBox())!];
  expect(button.x).toBeGreaterThanOrEqual(box.x);
  expect(button.y).toBeGreaterThanOrEqual(box.y);
  expect(button.x + button.width).toBeLessThanOrEqual(box.x + box.width);
  expect(button.y + button.height).toBeLessThanOrEqual(box.y + box.height);
}

test.describe("workspace kinds drawing's More", () => {
  test.use(contextFor(PHONE, "dark"));

  test("F-637: at phone width a drawing's More sits inside the drawing, from Files and handed over", async ({
    page,
  }) => {
    await openData(page);
    await show(page, "usage.svg", ".reader-svg img");
    await drawing(page);
    await moreInside(page, reader(page));
    // The same view, for a drawing a bot handed over.
    await openFixture(page, `scene=artifact-kinds&${OTTO_DISK}&panel=closed`, "dark");
    const opener = page
      .getByTestId("bot-file")
      .filter({ has: page.getByText("loop-map.svg", { exact: true }) })
      .locator(".bot-file-open");
    await opener.scrollIntoViewIfNeeded();
    await opener.click();
    const handed = page.getByTestId("artifact-reader");
    await expect(handed).toHaveAttribute("data-body", "svg");
    await expect
      .poll(() =>
        handed
          .locator(".reader-svg img")
          .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth),
      )
      .toBe(320);
    await moreInside(page, handed);
  });
});

for (const size of [WIDE, PHONE])
  for (const from of ["workspace", "changed"] as const)
    test.describe(`#6743: compare from ${from} ${size.name}`, () => {
      test.use(contextFor(size, "dark"));

      test(`#6743: two files of one folder are compared from ${from}, and closing goes back to the file`, async ({
        page,
      }) => {
        await openFixture(page, `${FILES}&files=loaded`, "dark");
        await listed(page);
        if (from === "workspace") {
          await filesPanel(page)
            .getByRole("button", { name: "Otto's workspace, all files, by folder" })
            .click();
          await filesPanel(page).locator('[data-row="folder:notes"]').click();
          await expect(page.getByRole("heading", { name: "notes" })).toBeFocused();
        }
        await openRow(page, "disk-2026-11-16.md");
        await reader(page).getByTestId("reader-compare").click();
        const other = reader(page).locator(".compare-choice", { hasText: "media-box.md" });
        await expect(other).toContainText("In the workspace");
        await rest(page);
        await pictureOnly(page).toHaveScreenshot(
          `workspace-compare-choose-${from}-dark-${size.name}.png`,
        );
        await other.click();
        const sides = reader(page).locator(".compare-sides");
        await expect(sides).toContainText("disk-2026-11-16.md, in the workspace, changed ");
        await expect(sides).toContainText("media-box.md, in the workspace, changed ");
        await expect(reader(page).locator(".reader-body")).toBeHidden();
        await rest(page);
        await pictureOnly(page).toHaveScreenshot(`workspace-compare-${from}-dark-${size.name}.png`);
        await reader(page).getByTestId("compare-close").click();
        await expect(reader(page).locator(".reader-body")).toBeFocused();
        await expect(
          reader(page).getByRole("heading", { name: "disk-2026-11-16.md" }),
        ).toBeVisible();
      });
    });

test.describe("workspace kinds light 1440", () => {
  test.use(contextFor(WIDE, "light"));

  test("F-637: a workspace table, in light, matches its baseline", async ({ page }) => {
    await openData(page, "light");
    await show(page, "disk-by-folder.csv", '[data-testid="artifact-table"]');
    await rest(page);
    await expect(page).toHaveScreenshot("workspace-table-light-1440.png");
  });
});

test.describe("workspace kinds behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-637: a workspace CSV opens on its table, with Source beside it holding the whole text; Find and Wrap lines only on Source", async ({
    page,
  }) => {
    await openData(page);
    await show(page, "disk-by-folder.csv", '[data-testid="artifact-table"]');
    await expect(views(page).getByRole("tab")).toHaveText(["Preview", "Source"]);
    await expect(views(page).getByRole("tab", { name: "Preview" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(findButton(page)).toHaveCount(0);
    await expect(wrapLines(page)).toHaveCount(0);
    await views(page).getByRole("tab", { name: "Source" }).click();
    await expect(reader(page).getByTestId("artifact-table")).toHaveCount(0);
    const lines = reader(page).locator(".code-view .lc");
    await expect(lines).toHaveText(KINDS_DISK_TABLE.replace(/\r\n$/, "").split("\r\n"));
    await expect(findButton(page)).toBeVisible();
    await expect(wrapLines(page)).toBeVisible();
    // Back to the table: the tools go with the text.
    await views(page).getByRole("tab", { name: "Preview" }).click();
    await expect(reader(page).getByTestId("artifact-table")).toBeVisible();
    await expect(findButton(page)).toHaveCount(0);
    await expect(wrapLines(page)).toHaveCount(0);
  });

  test("F-631 F-637: a workspace table sorts by a column and filters its rows as a handed-over one does", async ({
    page,
  }) => {
    await openData(page);
    await show(page, "disk-by-folder.csv", '[data-testid="artifact-table"]');
    const table = reader(page).getByTestId("artifact-table");
    const folders = table.locator("tbody tr td:first-child");
    await expect(folders).toHaveText([
      "transcode cache",
      "container images",
      "rotated logs",
      "media library",
      "backups",
    ]);
    const before = table.getByRole("columnheader", { name: "before_gb", exact: true });
    await before.getByRole("button").click();
    await expect(before).toHaveAttribute("aria-sort", "ascending");
    await expect(folders).toHaveText([
      "rotated logs",
      "backups",
      "container images",
      "transcode cache",
      "media library",
    ]);
    const filter = reader(page).getByRole("textbox", { name: "Filter rows" });
    await filter.fill("cache");
    await expect(folders).toHaveText(["transcode cache"]);
    await expect(reader(page).locator(".table-filter").getByRole("status")).toHaveText(
      "1 of 5 rows",
    );
    // Source is the file as it came, whatever the table shows.
    await views(page).getByRole("tab", { name: "Source" }).click();
    await expect(reader(page).locator(".code-view .lc")).toHaveText(
      KINDS_DISK_TABLE.replace(/\r\n$/, "").split("\r\n"),
    );
  });

  test("F-637: workspace JSON opens on its tree with Source beside it; JSON that doesn't parse is its text with nothing said; JSON nested too deep is its source under its sentence", async ({
    page,
  }) => {
    await openData(page);
    await show(page, "cleanup-plan.json", ".code-view[data-highlighted]");
    await expect(views(page).getByRole("tab")).toHaveText(["Preview", "Source"]);
    await views(page).getByRole("tab", { name: "Source" }).click();
    // Source is the file's one line, as it came.
    await expect(reader(page).locator(".code-view .code-line")).toHaveCount(1);

    await page.getByRole("button", { name: "Back to data" }).click();
    await show(page, "draft-plan.json", ".code-view");
    await expect(views(page)).toHaveCount(0);
    await expect(reader(page).getByTestId("artifact-source-only")).toHaveCount(0);
    await expect(reader(page).getByTestId("artifact-cut")).toHaveCount(0);

    await page.getByRole("button", { name: "Back to data" }).click();
    await show(page, "nested.json", ".code-view");
    await expect(views(page)).toHaveCount(0);
    await expect(reader(page).getByTestId("artifact-source-only")).toHaveText(
      "This file is shown as its source: it nests deeper than 64 levels, more than the preview lays out.",
    );
  });

  test("F-637: a workspace SVG with a script, a handler, an outside picture and an outside stylesheet runs nothing and loads nothing", async ({
    page,
  }) => {
    const requests: string[] = [];
    await page.context().route("**/*", (route) => {
      const url = route.request().url();
      if (url.startsWith("http://127.0.0.1:")) return route.continue();
      requests.push(url);
      return route.fulfill({ contentType: "text/plain", body: "reached" });
    });
    await openData(page);
    await show(page, "usage.svg", ".reader-svg img");
    const picture = await drawing(page);
    // Drawn only through an <img> whose address is the bytes the app holds.
    expect(await picture.getAttribute("src")).toMatch(/^data:image\/svg\+xml;base64,/);
    await expect(page.locator("svg text, svg image, svg script")).toHaveCount(0);
    expect(await reader(page).innerHTML()).not.toContain("pictures.example");
    await expect(findButton(page)).toHaveCount(0);
    // Opened large in the viewer, it is still only an <img>.
    await picture.click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(requests).toEqual([]);
    expect(await page.title()).not.toBe("ran");
    await page.keyboard.press("Escape");
    // Its Source is its text, as it came.
    await views(page).getByRole("tab", { name: "Source" }).click();
    await expect(reader(page).locator(".code-view")).toContainText("<script>");
  });

  test("#1459: a workspace drawing this device can't draw is its text under a line that says so, with Find", async ({
    page,
  }) => {
    await openData(page);
    await show(page, "usage.svg", ".reader-svg img");
    const picture = await drawing(page);
    await expect(findButton(page)).toHaveCount(0);
    await picture.evaluate((img) => img.dispatchEvent(new Event("error")));
    await expect(reader(page).getByTestId("artifact-source-only")).toHaveText(
      "This picture couldn't be drawn.",
    );
    await expect(reader(page).locator(".code-view")).toContainText("<svg");
    await expect(reader(page).locator(".reader-svg")).toHaveCount(0);
    await expect(views(page)).toHaveCount(0);
    await expect(findButton(page)).toBeVisible();
  });

  test("F-637: a workspace page is drawn in the handed-over fence: an empty sandbox, nothing run, nothing loaded", async ({
    page,
  }) => {
    const requests: string[] = [];
    await page.context().route("**/*", (route) => {
      const url = route.request().url();
      if (url.startsWith("http://127.0.0.1:")) return route.continue();
      requests.push(url);
      return route.fulfill({ contentType: "text/plain", body: "reached" });
    });
    await openData(page);
    await show(page, "status.html", '[data-testid="page-frame"]');
    const frame = reader(page).getByTestId("page-frame");
    await expect(frame).toHaveAttribute("sandbox", "");
    expect(await frame.getAttribute("srcdoc")).not.toContain("<script");
    await expect(
      page.frameLocator('[data-testid="page-frame"]').getByRole("heading", { name: "Media box" }),
    ).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(requests).toEqual([]);
    expect(await page.title()).not.toBe("ran");
    await expect(findButton(page)).toHaveCount(0);
    await expect(views(page).getByRole("tab")).toHaveText(["Preview", "Source"]);
  });

  test("F-637: a table past the preview's bounds says how many of how many and offers Source", async ({
    page,
  }) => {
    await openData(page);
    await show(page, "readings.csv", '[data-testid="artifact-table"]');
    await expect(reader(page).getByTestId("artifact-cut")).toHaveText(
      "This preview shows the first 499 of 599 rows and 50 of 56 columns, the most it shows; Save and Copy give the whole file.",
    );
    await expect(reader(page).locator("tr")).toHaveCount(500);
    await views(page).getByRole("tab", { name: "Source" }).click();
    await expect(reader(page).locator(".code-view .code-line")).toHaveCount(600);
  });

  test("F-637: loading, a failed read and the gateway's limit are as for any file opened from Files", async ({
    page,
  }) => {
    await openData(page, "dark", "&gateway=on&fileload=failed");
    // The first opening fails; Try again draws the table.
    await filesPanel(page).locator(".file-row", { hasText: "disk-by-folder.csv" }).click();
    await expect(reader(page).getByTestId("reader-failed")).toContainText(
      "Couldn't open disk-by-folder.csv. The gateway did not answer in time.",
    );
    await reader(page).getByRole("button", { name: "Try again" }).click();
    await expect(reader(page).getByTestId("artifact-table")).toBeVisible();

    // While the read is held, the loading rows, and nothing else.
    await page.getByRole("button", { name: "Back to data" }).click();
    await page.evaluate(() => ((globalThis as { fileReadsHeld?: boolean }).fileReadsHeld = true));
    await filesPanel(page).locator(".file-row", { hasText: "cleanup-plan.json" }).click();
    await expect(reader(page).getByLabel("Opening cleanup-plan.json")).toHaveAttribute(
      "aria-busy",
      "true",
    );
    await expect(views(page)).toHaveCount(0);
    await page.evaluate(() => ((globalThis as { fileReadsHeld?: boolean }).fileReadsHeld = false));
    await expect(reader(page).locator(".code-view[data-highlighted]")).toBeVisible();

    // Over what the workspace reader sends: its limit, with no preview and no Source.
    await page.getByRole("button", { name: "Back to data" }).click();
    await filesPanel(page).locator(".file-row", { hasText: "export.csv" }).click();
    await expect(reader(page).getByTestId("reader-cannot")).toContainText(
      "export.csv is 3.4 MB. The gateway's file readers send text up to 256 KB, so it can't be shown or saved here.",
    );
    await expect(views(page)).toHaveCount(0);
    await expect(reader(page).locator(".reader-body")).toHaveCount(0);
  });
});
