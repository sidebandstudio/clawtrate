// What a person copies from rendered Markdown pastes with its form (#1370, F-641), read off the clipboard
// as a pasting app reads it: the reader head's Copy of a Markdown file in Preview, a selection
// in the pane and in a bot's message, and cells of a table, each giving its plain text as ever
// and beside it a clean HTML form, never the app's colours, fonts or classes. The scenes are
// apps/desktop/src/fixture/bot-files.ts and the gateway's own; every file is made up.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;

const reader = (page: Page) => page.getByTestId("artifact-reader");
const opener = (page: Page, name: string) =>
  page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator(".bot-file-open");

/** Both forms on the clipboard, as a pasting app reads them. */
const clipboard = (page: Page) =>
  page.evaluate(async () => {
    const out: Record<string, string> = {};
    for (const item of await navigator.clipboard.read())
      for (const type of item.types) out[type] = await (await item.getType(type)).text();
    return out;
  });
/** The clean form as written: the clipboard adds only its own character set. */
const html = (copied: Record<string, string>) =>
  (copied["text/html"] ?? "").replace(/^<meta charset=['"]utf-8['"]>/i, "");

/** Select an element's contents, as a press and a drag over it does. */
const selectAll = (target: ReturnType<Page["locator"]>) =>
  target.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  });

/** The browser's own plain text for the selection, from a copy the app leaves alone. */
async function browsersPlain(page: Page) {
  await page.evaluate(() => {
    const leave = (event: Event) => event.stopImmediatePropagation();
    window.addEventListener("copy", leave, { capture: true, once: true });
  });
  await page.keyboard.press("ControlOrMeta+C");
  return (await clipboard(page))["text/plain"];
}

/** Nothing of the page's own in a clean form: no attribute but a link's address, no picture. */
function clean(form: string) {
  expect(
    [...form.matchAll(/<[a-z0-9]+(\s[^>]*)?>/g)].filter(
      (each) => each[1] && !/^ href="/.test(each[1]),
    ),
  ).toEqual([]);
  expect(form).not.toMatch(/rgb\(|font-family|class=|style=|<img|<span|<div|<button/);
}

async function openFile(page: Page, scene: string, name: string, body: string) {
  await openFixture(page, `scene=${scene}&${OTTO_DISK}&panel=closed`, "dark");
  await opener(page, name).scrollIntoViewIfNeeded();
  await opener(page, name).click();
  await expect(reader(page)).toHaveAttribute("data-body", body);
  await settle(page);
}

test.describe("copy keeps its form", () => {
  test.use({ ...contextFor(WIDE, "dark"), permissions: ["clipboard-read", "clipboard-write"] });

  test("F-641: the head's Copy of a Markdown file in Preview gives its text as ever and its clean form; in Source, its text alone", async ({
    page,
  }) => {
    await openFile(page, "artifact-pane", "disk-report.md", "markdown");
    const source =
      "# Disk report\n\nThe volume is **82% full**. The largest folders:\n\n- `cache/` 41 GB\n- `logs/` 12 GB\n\nClearing the cache frees most of it.\n";
    await reader(page).getByRole("button", { name: "Copy the text of disk-report.md" }).click();
    const copied = await clipboard(page);
    expect(Object.keys(copied).sort()).toEqual(["text/html", "text/plain"]);
    expect(copied["text/plain"]).toBe(source);
    expect(html(copied)).toBe(
      "<h1>Disk report</h1><p>The volume is <strong>82% full</strong>. The largest folders:</p><ul><li><code>cache/</code> 41 GB</li><li><code>logs/</code> 12 GB</li></ul><p>Clearing the cache frees most of it.</p>",
    );
    // Source view copies its source as ever: the text alone.
    await reader(page).getByRole("tab", { name: "Source" }).click();
    await reader(page).getByRole("button", { name: "Copy the text of disk-report.md" }).click();
    expect(await clipboard(page)).toEqual({ "text/plain": source });
  });

  test("F-641: a selection of rendered Markdown in the pane gives the browser's own text and the selected part's clean form", async ({
    page,
  }) => {
    await openFile(page, "artifact-pane", "disk-report.md", "markdown");
    await selectAll(reader(page).locator(".reader-preview .md"));
    const theBrowsers = await browsersPlain(page);
    await page.keyboard.press("ControlOrMeta+C");
    const copied = await clipboard(page);
    expect(copied["text/plain"]).toBe(theBrowsers);
    expect(html(copied)).toBe(
      "<h1>Disk report</h1><p>The volume is <strong>82% full</strong>. The largest folders:</p><ul><li><code>cache/</code> 41 GB</li><li><code>logs/</code> 12 GB</li></ul><p>Clearing the cache frees most of it.</p>",
    );
    clean(html(copied));
    // Part of a paragraph: that part, in its kinds.
    await reader(page)
      .locator(".reader-preview strong")
      .evaluate((strong) => {
        const range = document.createRange();
        range.setStart(strong.previousSibling!, 4);
        range.setEnd(strong.firstChild!, 3);
        window.getSelection()!.removeAllRanges();
        window.getSelection()!.addRange(range);
      });
    await page.keyboard.press("ControlOrMeta+C");
    const part = await clipboard(page);
    expect(part["text/plain"]).toBe("volume is 82%");
    expect(html(part)).toBe("<p>volume is <strong>82%</strong></p>");
  });

  test("F-641: a selection in a bot's message gives its clean form, a diagram as its source and a code block without its line numbers", async ({
    page,
  }) => {
    await openFixture(page, `scene=artifact-diagram&${OTTO_DISK}&panel=closed`, "dark");
    const message = page.locator(".msg-unit .md").filter({ hasText: "Like this:" });
    await expect(message.locator(".md-diagram img")).toBeVisible();
    await selectAll(message);
    const theBrowsers = await browsersPlain(page);
    await page.keyboard.press("ControlOrMeta+C");
    const copied = await clipboard(page);
    expect(copied["text/plain"]).toBe(theBrowsers);
    const form = html(copied);
    clean(form);
    expect(form).toMatch(/^<p>Like this:<\/p><pre><code>sequenceDiagram\n {4}actor P as Person\n/);
    expect(form).toContain("<p>And the report:</p>");
    expect(form).not.toMatch(/Source|Open larger|Sequence diagram between/);
  });

  test("F-641: what isn't a plain kind never reaches the clean form: a script, a style, a handler, pictures, a frame, a bad address, a nested table, a direction control", async ({
    page,
  }) => {
    await openFixture(page, `scene=artifact-diagram&${OTTO_DISK}&panel=closed`, "dark");
    const drawn = page.locator(".msg-unit .md").filter({ hasText: "Like this:" });
    await expect(drawn).toBeVisible();
    await drawn.evaluate((md) => md.setAttribute("data-hostile", ""));
    const message = page.locator(".md[data-hostile]");
    // Markup the reader never draws, put into a drawn message, as a stand-in for any that might.
    await message.evaluate((md) => {
      md.innerHTML = [
        '<h2 class="x" style="color: red" id="h" onclick="alert(1)">Title</h2>',
        "<script>alert(1)</script><style>p { color: red }</style>",
        '<p>A <img src="data:image/png;base64,AAAA" alt="chart" onerror="alert(1)"> and <img src="https://elsewhere.example.com/x.png" alt="remote"> picture.</p>',
        '<iframe src="https://elsewhere.example.com/"></iframe>',
        '<p><a href="javascript:alert(1)">run</a> <a href="https://example.com/a">site</a> <a href="data:text/html,x">data</a></p>',
        "<table><tbody><tr><td>outer <table><tbody><tr><td>inner</td></tr></tbody></table></td></tr></tbody></table>",
        "<p>Paid \u202e321\u202c in full</p>",
        '<p>kept<span aria-hidden="true"> decor</span><span class="visually-hidden"> unseen</span></p>',
      ].join("");
    });
    await selectAll(message);
    await page.keyboard.press("ControlOrMeta+C");
    expect(html(await clipboard(page))).toBe(
      [
        "<h2>Title</h2>",
        "<p>A chart and remote picture.</p>",
        '<p>run <a href="https://example.com/a">site</a> data</p>',
        "<table><tbody><tr><td>outer inner</td></tr></tbody></table>",
        "<p>Paid ⟨U+202E⟩321⟨U+202C⟩ in full</p>",
        "<p>kept</p>",
      ].join(""),
    );
  });

  test("F-636 F-641: cells copied are their tab-separated text as ever and a table beside it", async ({
    page,
  }) => {
    await openFile(page, "artifact-table", "trail-log.csv", "table");
    const cell = (row: number, column: number) =>
      reader(page).locator(`[data-cell="${row}:${column}"]`);
    const a = (await cell(0, 0).boundingBox())!;
    const b = (await cell(1, 1).boundingBox())!;
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 6 });
    await page.mouse.up();
    await reader(page)
      .getByTestId("table-selection")
      .getByRole("button", { name: "Copy cells" })
      .click();
    await expect(reader(page).locator(".table-reader > .visually-hidden")).toHaveText(
      "Copied 2 rows, 2 columns",
    );
    const copied = await clipboard(page);
    const rows = copied["text/plain"]!.split("\n").map((line) => line.split("\t"));
    expect(rows).toHaveLength(2);
    expect(html(copied)).toBe(
      `<table><tbody>${rows.map((row) => `<tr>${row.map((each) => `<td>${each}</td>`).join("")}</tr>`).join("")}</tbody></table>`,
    );
  });
});

/**
 * What a copy puts on the clipboard, and that it is exactly what the browser itself puts there
 * for the same copy, with no listener of the app's own hearing it.
 */
async function asTheBrowser(page: Page, act: () => Promise<void>) {
  const before = () => page.evaluate(() => navigator.clipboard.writeText("before the copy"));
  await before();
  await page.evaluate(() => {
    const leave = (event: Event) => event.stopImmediatePropagation();
    window.addEventListener("copy", leave, { capture: true, once: true });
  });
  await act();
  const theBrowsers = await clipboard(page);
  await before();
  await act();
  const copied = await clipboard(page);
  expect(copied).toEqual(theBrowsers);
  return copied;
}

test.describe("the clean copy does nothing anywhere else", () => {
  test.use({ ...contextFor(WIDE, "dark"), permissions: ["clipboard-read", "clipboard-write"] });

  test("F-641: copying in the message field is the browser's own", async ({ page }) => {
    await openFixture(
      page,
      `scene=artifact-diagram&${OTTO_DISK}&panel=closed&access=write`,
      "dark",
    );
    // The message's diagram drawn first, so each copy is of the same page.
    await expect(
      page.locator(".msg-unit .md").filter({ hasText: "Like this:" }).locator(".md-diagram img"),
    ).toBeVisible();
    const field = page.getByTestId("composer-input");
    await field.fill("Make it **bold** and `short`");
    // Rendered Markdown in a message selected too: the field's own copy still wins.
    await selectAll(page.locator(".msg-unit .md").filter({ hasText: "Like this:" }));
    await field.selectText();
    const copied = await asTheBrowser(page, () => page.keyboard.press("ControlOrMeta+C"));
    expect(copied["text/plain"]).toBe("Make it **bold** and `short`");
    // The field keeping focus while a message's Markdown is selected: still the browser's copy.
    await field.focus();
    await selectAll(page.locator(".msg-unit .md").filter({ hasText: "Like this:" }));
    await expect(field).toBeFocused();
    const kept = await asTheBrowser(page, () => page.keyboard.press("ControlOrMeta+C"));
    expect(kept["text/html"] ?? "").not.toMatch(/^<p>Like this:<\/p><pre>/);
  });

  test("F-641: copying in a settings field is the browser's own", async ({ page }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&access=admin`, "dark");
    await page.keyboard.press("ControlOrMeta+,");
    const settings = page.getByRole("dialog", { name: "Settings" });
    await settings.getByRole("button", { name: "OpenClaw", exact: true }).click();
    await settings.getByRole("tab", { name: "All OpenClaw settings" }).click();
    const field = settings.getByRole("textbox").first();
    await expect(field).toBeVisible();
    await field.fill("Otto, home server");
    await field.selectText();
    const copied = await asTheBrowser(page, () => page.keyboard.press("ControlOrMeta+C"));
    expect(copied["text/plain"]).toBe("Otto, home server");
  });

  test("F-641: a selection in Source view and a code block's own Copy are as they were", async ({
    page,
  }) => {
    await openFile(page, "artifact-pane", "disk-report.md", "markdown");
    await reader(page).getByRole("tab", { name: "Source" }).click();
    await selectAll(reader(page).locator(".code-view"));
    const source = await asTheBrowser(page, () => page.keyboard.press("ControlOrMeta+C"));
    expect(source["text/plain"]).toContain("# Disk report");
    // A reply's code block, by its own Copy: the code alone, as ever.
    await openFixture(page, `scene=bot-pages&${OTTO_DISK}&panel=closed`, "dark");
    const block = page.getByTestId("reply-code");
    await block.scrollIntoViewIfNeeded();
    const code = await asTheBrowser(page, async () => {
      await block.getByRole("button", { name: "Copy the code" }).click();
      await expect(page.getByTestId("announcer")).toHaveText("Copied");
    });
    expect(Object.keys(code)).toEqual(["text/plain"]);
    expect(code["text/plain"]).toContain("for leg in legs(STOPS, parts=3):");
  });

  test("F-641: a selection inside Markdown that isn't shown is never read", async ({ page }) => {
    // A file's Preview, hidden behind its comparison while that is open, and still drawn.
    await openFixture(page, `scene=artifact-compare&${OTTO_DISK}&panel=closed`, "dark");
    const opener = page
      .getByTestId("bot-file")
      .filter({ has: page.getByText("trail-notes.md", { exact: true }) })
      .nth(1)
      .locator(".bot-file-open");
    await opener.scrollIntoViewIfNeeded();
    await opener.click();
    await expect(reader(page)).toHaveAttribute("data-body", "markdown");
    const md = reader(page).locator(".reader-body .md");
    await expect(md).toBeVisible();
    const compare = reader(page).getByTestId("reader-compare");
    if (await compare.isVisible()) await compare.click();
    else {
      await reader(page).getByTestId("reader-more").click();
      await page.getByRole("menuitem", { name: "Compare with…" }).click();
    }
    await reader(page).locator(".compare-choice").nth(1).click();
    await expect(reader(page).getByTestId("compare")).toBeVisible();
    await expect(md).toBeHidden();
    await expect(md).toHaveCount(1);
    await selectAll(md);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const copied = await asTheBrowser(page, () => page.keyboard.press("ControlOrMeta+C"));
    expect(copied["text/html"] ?? "").not.toMatch(/^<h1>/);
  });
});
