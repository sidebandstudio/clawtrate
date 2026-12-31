// What a person copies from rendered Markdown pastes with its form (#1370, F-641), read off the clipboard
// as a pasting app reads it: the reader head's Copy of a Markdown file in Preview, a selection
// in the pane and in a bot's message, and cells of a table, each giving its plain text as ever
// and beside it a clean HTML form, never the app's colours, fonts or classes. The scenes are
// apps/desktop/src/fixture/bot-files.ts and the gateway's own; every file is made up.
//
// Nothing here is slowed or timed. That the head's Copy never parses on the page's thread is
// proved without a page in packages/ui/test/rich-copy.test.ts: the hand-off of a file slow to
// parse to its worker takes under 50 ms, and the press only compares the text with the form kept.
// A page that draws such a file is too busy, on a slow machine, to take a press steadily.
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

/** Press until a press gives both forms, then what it gave. */
async function ready(page: Page, press: () => Promise<void>) {
  let copied: Record<string, string> = {};
  await expect
    .poll(
      async () => {
        await press();
        copied = await clipboard(page);
        return Object.keys(copied).sort();
      },
      { timeout: 15_000 },
    )
    .toEqual(["text/html", "text/plain"]);
  return copied;
}

/** The report's bytes read as `text` instead, when it is opened next. */
const readAs = (page: Page, text: string) =>
  page.evaluate((text) => {
    const decode = TextDecoder.prototype.decode;
    TextDecoder.prototype.decode = function (...args) {
      const read = decode.apply(this, args);
      return read.startsWith("# Disk report") ? text : read;
    };
  }, text);

async function openFile(page: Page, scene: string, name: string, body: string) {
  await openFixture(page, `scene=${scene}&${OTTO_DISK}&panel=closed`, "dark");
  await pressFileRow(page, opener(page, name));
  await expect(reader(page)).toHaveAttribute("data-body", body);
  await settle(page);
}

/**
 * The page's clock held still through each copy, so a slow machine never runs a form's build past
 * its time (`MAX_COPY_BUILD_MS`, 25 ms) in the tests that read a form off the clipboard: a
 * selection's form, and the cells'. The bound itself is tested in rich-copy.test.ts.
 */
const holdClock = (page: Page) =>
  page.addInitScript(() => {
    const now = performance.now.bind(performance);
    for (const type of ["copy", "click", "keydown"])
      window.addEventListener(
        type,
        () => {
          const at = now();
          performance.now = () => at;
          setTimeout(() => (performance.now = now), 0);
        },
        { capture: true },
      );
  });

test.describe("copy keeps its form", () => {
  test.use({ ...contextFor(WIDE, "dark"), permissions: ["clipboard-read", "clipboard-write"] });
  test.beforeEach(({ page }) => holdClock(page));

  test("F-641: the head's Copy of a Markdown file in Preview gives its text as ever and its clean form; in Source, its text alone", async ({
    page,
  }) => {
    await openFile(page, "artifact-pane", "disk-report.md", "markdown");
    const source =
      "# Disk report\n\nThe volume is **82% full**. The largest folders:\n\n- `cache/` 41 GB\n- `logs/` 12 GB\n\nClearing the cache frees most of it.\n";
    // The form is built off the page's thread once the file is open; a press before it is ready
    // copies the text alone.
    const copy = reader(page).getByRole("button", { name: "Copy the text of disk-report.md" });
    const copied = await ready(page, () => copy.click());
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

  test("#8741: three clicks on a paragraph copy its form alone, with nothing of the next block, also on a file's last one", async ({
    page,
  }) => {
    await openFile(page, "artifact-pane", "disk-report.md", "markdown");
    const press = async (words: string) => {
      await reader(page).getByText(words).click({ clickCount: 3 });
      await page.keyboard.press("ControlOrMeta+C");
      return html(await clipboard(page));
    };
    expect(await press("The volume is")).toBe(
      "<p>The volume is <strong>82% full</strong>. The largest folders:</p>",
    );
    expect(await press("41 GB")).toBe("<ul><li><code>cache/</code> 41 GB</li></ul>");
    expect(await press("Clearing the cache")).toBe("<p>Clearing the cache frees most of it.</p>");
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

  test("#1633: a selection ending on a diagram keeps its label in both forms", async ({ page }) => {
    await openFixture(page, `scene=artifact-diagram&${OTTO_DISK}&panel=closed`, "dark");
    const message = page.locator(".msg-unit .md").filter({ hasText: "Like this:" });
    const picture = message.locator(".md-diagram img");
    await expect(picture).toBeVisible();
    const { partial, button, whole } = await picture.evaluate((image) => {
      const md = image.closest("[data-markdown]")!;
      const copyThrough = (end: Element, start = md) => {
        const range = document.createRange();
        range.setStart(start, 0);
        range.setEndAfter(end);
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        const data = new DataTransfer();
        md.dispatchEvent(
          new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }),
        );
        return { plain: data.getData("text/plain"), form: data.getData("text/html") };
      };
      return {
        partial: copyThrough(image),
        button: copyThrough(image, image.closest("figure")!),
        whole: copyThrough(md.lastElementChild!),
      };
    });
    const label = "Sequence diagram between Person, App and Gateway";
    expect(partial.plain.trim()).toBe(`Like this:\n\n${label}`);
    expect(partial.form).toBe(`<p>Like this:</p><p>${label}</p>`);
    expect(button.plain.trim()).toBe(label);
    expect(button.form).toBe(`<p>${label}</p>`);
    expect(whole.plain).toBe(`Like this:\n\n${label}\nAnd the report:`);
    expect(whole.form).toContain("<pre><code>sequenceDiagram");
    expect(whole.form).not.toContain(label);
  });

  test("#1633: dragging across just a diagram copies its label and keeps the drag direction", async ({
    page,
  }) => {
    await openFile(page, "artifact-diagram", "deploy-report.md", "markdown");
    const label = "Pie chart: Disk use";
    const picture = reader(page).getByRole("img", { name: label, exact: true });
    await expect(picture).toBeVisible();
    await picture.evaluate((img) => img.scrollIntoView({ block: "center" }));
    await settle(page);
    const { x, y, width, height } = (await picture.boundingBox())!;
    // Drag backwards from the space on the right into the left half of the picture.
    await page.mouse.move(x + width + 12, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width / 4, y + height / 4, { steps: 4 });
    await page.mouse.up();
    const copied = await picture.evaluate((img) => {
      const selection = window.getSelection()!;
      const backwards = () =>
        selection.anchorNode === img.parentNode &&
        selection.anchorOffset === 1 &&
        selection.focusNode === img.parentNode &&
        selection.focusOffset === 0;
      const before = backwards();
      const data = new DataTransfer();
      img.dispatchEvent(
        new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }),
      );
      return {
        before,
        after: backwards(),
        plain: data.getData("text/plain"),
        form: data.getData("text/html"),
      };
    });
    expect(copied).toEqual({ before: true, after: true, plain: label, form: label });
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

  test("F-641: a Markdown file nested past what the preview draws copies its whole text and no form from the head's Copy", async ({
    page,
  }) => {
    await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed`, "dark");
    // The report's bytes read as a text of 10,000 quotation markers: parsed, it throws.
    const deep = "> ".repeat(10_000) + "x";
    await readAs(page, deep);
    await opener(page, "disk-report.md").scrollIntoViewIfNeeded();
    await opener(page, "disk-report.md").click();
    await expect(reader(page)).toHaveAttribute("data-body", "markdown");
    await expect(reader(page).locator(".code-view")).toBeVisible();
    await page.evaluate(() => navigator.clipboard.writeText("before the copy"));
    await reader(page).getByRole("button", { name: "Copy the text of disk-report.md" }).click();
    await expect.poll(() => clipboard(page)).toEqual({ "text/plain": deep });
  });

  test("F-641: a selection wholly inside a link or inline code keeps it, and an ordered list keeps its start and its numbering", async ({
    page,
  }) => {
    await openFixture(page, `scene=artifact-diagram&${OTTO_DISK}&panel=closed`, "dark");
    const drawn = page.locator(".msg-unit .md").filter({ hasText: "Like this:" });
    await expect(drawn).toBeVisible();
    await drawn.evaluate((md) => {
      md.setAttribute("data-lists", "");
      md.innerHTML = [
        '<p>See <a href="https://example.com/guide">the guide</a> and <code>cache/</code> first.</p>',
        '<ol start="0"><li>zero</li><li>one</li></ol>',
        '<ol start="3"><li>three</li><li>four</li><li>five</li></ol>',
        "<p>after</p>",
        "<p>82\u00a0GB free</p>",
      ].join("");
    });
    const md = page.locator(".md[data-lists]");
    // Each part copied from one text to another, each found by its whole text, at an offset into
    // it: the form the page's copy listener gives, read off the copy's own data in one go.
    const parts: Array<[string, number, string, number]> = [
      ["the guide", 0, "the guide", 6],
      ["cache/", 0, "cache/", 5],
      ["zero", 0, "one", 3],
      ["four", 1, "five", 4],
      ["four", 0, "four", 4],
      ["four", 0, "after", 5],
    ];
    const forms = await md.evaluate((root, parts) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const texts: Text[] = [];
      while (walker.nextNode()) texts.push(walker.currentNode as Text);
      const find = (data: string) => texts.find((each) => each.data === data)!;
      return parts.map(([from, at, to, end]) => {
        const range = document.createRange();
        range.setStart(find(from), at);
        range.setEnd(find(to), end);
        window.getSelection()!.removeAllRanges();
        window.getSelection()!.addRange(range);
        const data = new DataTransfer();
        root.dispatchEvent(
          new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }),
        );
        return data.getData("text/html");
      });
    }, parts);
    expect(forms).toEqual([
      '<p><a href="https://example.com/guide">the gu</a></p>',
      "<p><code>cache</code></p>",
      '<ol start="0"><li>zero</li><li>one</li></ol>',
      '<ol start="4"><li>our</li><li>five</li></ol>',
      '<ol start="4"><li>four</li></ol>',
      '<ol start="4"><li>four</li><li>five</li></ol><p>after</p>',
    ]);
    await selectAll(md);
    // The plain text as the browser's own: a no-break space is a space.
    const theBrowsers = await browsersPlain(page);
    expect(theBrowsers).toContain("82 GB free");
    await page.keyboard.press("ControlOrMeta+C");
    const whole = await clipboard(page);
    expect(whole["text/plain"]).toBe(theBrowsers);
    expect(html(whole)).toBe(
      [
        '<p>See <a href="https://example.com/guide">the guide</a> and <code>cache/</code> first.</p>',
        '<ol start="0"><li>zero</li><li>one</li></ol>',
        '<ol start="3"><li>three</li><li>four</li><li>five</li></ol>',
        "<p>after</p>",
        // A no-break space in the form, as the clipboard writes it.
        "<p>82&nbsp;GB free</p>",
      ].join(""),
    );
  });

  test("F-641: a selection of more nodes than a form is built from copies as its text alone, counted before anything is copied", async ({
    page,
  }) => {
    await openFixture(page, `scene=artifact-diagram&${OTTO_DISK}&panel=closed`, "dark");
    const drawn = page.locator(".msg-unit .md").filter({ hasText: "Like this:" });
    await expect(drawn).toBeVisible();
    await drawn.evaluate((md) => md.setAttribute("data-many", ""));
    const md = page.locator(".md[data-many]");
    // Empty inline elements, nodes that draw nothing, between two paragraphs: 9,000 are within
    // MAX_COPY_FORM_NODES (10,000), 11,000 past it.
    for (const [count, form] of [
      [9_000, true],
      [11_000, false],
    ] as const) {
      await md.evaluate((root, count) => {
        root.innerHTML = `<p>first</p><p>${"<i></i>".repeat(count)}</p><p>last</p>`;
      }, count);
      await selectAll(md);
      await page.keyboard.press("ControlOrMeta+C");
      const copied = await clipboard(page);
      expect(copied["text/plain"]).toMatch(/^first\n+last$/);
      if (form)
        expect(html(copied)).toBe(`<p>first</p><p>${"<em></em>".repeat(count)}</p><p>last</p>`);
      else expect(Object.keys(copied)).toEqual(["text/plain"]);
    }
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
    // Copy as Markdown table: the rows shown as a Markdown table, and as a table with its heading row.
    await reader(page).getByRole("button", { name: "Copy table" }).click();
    await page.getByRole("menuitem", { name: /Copy as Markdown table/ }).click();
    await expect.poll(async () => (await clipboard(page))["text/plain"]).toMatch(/^\| leg \|/);
    const table = await clipboard(page);
    const lines = table["text/plain"]!.trim().split("\n");
    expect(html(table)).toMatch(
      /^<table><thead><tr><th>leg<\/th><th>stop<\/th><th>km<\/th><th>climb_m<\/th><th>surface<\/th><th>note<\/th><\/tr><\/thead><tbody><tr><td>L1<\/td><td>Lake car park<\/td>/,
    );
    // Its heading row and one row for each of the Markdown table's, past its separator line.
    expect(html(table).match(/<tr>/g)).toHaveLength(lines.length - 1);
  });
});

/**
 * What a copy puts on the clipboard, and that it is exactly what the browser itself puts there
 * for the same copy, with no listener of the app's own hearing it. `event`: whether the copy is
 * the browser's copy event (a key press), or a button's own write, which has none.
 */
async function asTheBrowser(page: Page, act: () => Promise<void>, event = true) {
  const before = () => page.evaluate(() => navigator.clipboard.writeText("before the copy"));
  await before();
  await page.evaluate(() => {
    const held = window as unknown as { left?: boolean };
    held.left = false;
    const leave = (event: Event) => {
      held.left = true;
      event.stopImmediatePropagation();
    };
    window.addEventListener("copy", leave, { capture: true, once: true });
    (window as unknown as { leave?: typeof leave }).leave = leave;
  });
  await act();
  // The copy kept from the app's listeners did happen, and nothing is kept from the next one.
  const left = await page.evaluate(() => {
    const held = window as unknown as { left?: boolean; leave?: (event: Event) => void };
    window.removeEventListener("copy", held.leave!, { capture: true });
    return held.left;
  });
  expect(left, "the copy event the app's listeners were kept from").toBe(event);
  const theBrowsers = await clipboard(page);
  await before();
  await act();
  const copied = await clipboard(page);
  expect(copied).toEqual(theBrowsers);
  return copied;
}

test.describe("copying a bot's messages keeps their form (#3089)", () => {
  test.use({ ...contextFor(WIDE, "dark"), permissions: ["clipboard-read", "clipboard-write"] });
  test.beforeEach(({ page }) => holdClock(page));

  const words = (page: Page, text: string) =>
    page.locator(".bubble > [data-markdown]").filter({ hasText: text });

  test("#3089: Copy text gives a message's Markdown as ever and its clean form beside it", async ({
    page,
  }) => {
    await openFixture(page, `scene=message-actions&${OTTO_DISK}&panel=closed`, "dark");
    const unit = page.getByTestId("message").filter({ has: words(page, "now at 61%") });
    await unit.locator(".msg > .bubble").hover();
    await unit.getByTestId("message-actions").getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Copy text" }).click();
    await expect(page.getByTestId("announcer")).toHaveText("Copied text");
    const copied = await clipboard(page);
    expect(Object.keys(copied).sort()).toEqual(["text/html", "text/plain"]);
    expect(copied["text/plain"]).toMatch(/^Done\. The disk is now at 61%\.\n\n\| What +\| Before/);
    expect(html(copied)).toMatch(
      /^<p>Done\. The disk is now at 61%\.<\/p><table><thead><tr><th>What<\/th><th>Before<\/th><th>After<\/th><\/tr><\/thead><tbody><tr><td>Disk used<\/td>/,
    );
    clean(html(copied));
  });

  test("#3089: a selection across messages gives each message's words and form, and none of the lines between them", async ({
    page,
  }) => {
    await openFixture(page, `${OTTO_DISK}&panel=closed`, "dark");
    const first = words(page, "slow all evening");
    const last = words(page, "94% full");
    // From the context line above the first message to the end of the fifth: the times, a run's
    // action, an event line and the context line all lie inside it.
    await page.getByTestId("transcript").evaluate((transcript) => {
      const from = transcript.querySelector(".task-context")!;
      const to = [...transcript.querySelectorAll(".bubble > [data-markdown]")].find((md) =>
        md.textContent!.includes("94% full"),
      )!;
      const range = document.createRange();
      range.setStartBefore(from);
      range.setEndAfter(to);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
    });
    expect(await page.evaluate(() => getSelection()!.toString())).toMatch(/Context:.*Today/s);
    await page.keyboard.press("ControlOrMeta+C");
    const copied = await clipboard(page);
    const plain = copied["text/plain"]!;
    expect(plain.startsWith(await first.innerText())).toBe(true);
    expect(plain.endsWith(await last.innerText())).toBe(true);
    expect(plain).toContain(
      "\n\nKeep an eye on it and tell me if the disk fills up.\n\nWill do. I added a note so I check the disk each morning and tell you above 90%.\n\nThe media box says",
    );
    expect(plain).not.toMatch(/Context:|Yesterday|Today|action|Session resumed/);
    expect(html(copied)).toMatch(
      /^<p>The media box has been slow all evening\. Can you check whether something is wrong\?<\/p><p>Nothing alarming/,
    );
    expect(html(copied)).toMatch(
      /<p>Will do\. I added a note so I check the disk each morning and tell you above 90%\.<\/p><p>The media box says the disk is 94% full\. What is eating the space\?<\/p>$/,
    );
    expect(html(copied)).not.toMatch(/Context:|Yesterday|Today|action|Session resumed/);
    clean(html(copied));
  });

  test("#8741: a selection across messages keeps the words of a draft on its card", async ({
    page,
  }) => {
    await openFixture(page, `scene=drafts&${OTTO_DISK}&panel=closed`, "dark");
    await selectAll(page.getByTestId("transcript"));
    await page.keyboard.press("ControlOrMeta+C");
    const copied = await clipboard(page);
    expect(copied["text/plain"]).toContain(
      "moving Thursday's review to 3 PM.\n\nHi Dana,\n\nCould we move Thursday's review to 3 PM?",
    );
    expect(copied["text/plain"]).not.toMatch(/Not sent|Discard|Subject/);
    expect(html(copied)).toContain("<p>Hi Dana,<br><br>Could we move Thursday's review to 3 PM?");
    clean(html(copied));
  });

  test("#8741: the name of a linked chat or setting stays in the words copied around it", async ({
    page,
  }) => {
    await openFixture(page, `scene=message-actions&${OTTO_DISK}&panel=closed`, "dark");
    const message = words(page, "now at 61%");
    // Drawn as `ThreadLinkChip` and `SettingLinkButton` draw them on an engine.
    await message.evaluate((md) => {
      md.innerHTML =
        '<p>See <button class="thread-link"><b>Trail plan</b></button> and <button class="link-button">Open Rules</button> first.</p>';
      md.setAttribute("data-named", "");
    });
    await selectAll(page.locator("[data-named]"));
    await page.keyboard.press("ControlOrMeta+C");
    const copied = await clipboard(page);
    expect(copied["text/plain"]).toBe("See Trail plan and Open Rules first.");
    expect(html(copied)).toBe("<p>See <strong>Trail plan</strong> and Open Rules first.</p>");
  });

  test("#3089: a selection from inside one message into the next copies only what it holds of each, and stays as it was", async ({
    page,
  }) => {
    await openFixture(page, `${OTTO_DISK}&panel=closed`, "dark");
    // Made from the end back to the start, as Shift and the arrow keys make it upward.
    await page.getByTestId("transcript").evaluate((transcript) => {
      const text = (said: string) =>
        [...transcript.querySelectorAll(".bubble > [data-markdown] p")].find((p) =>
          p.textContent!.includes(said),
        )!.firstChild!;
      getSelection()!.setBaseAndExtent(
        text("94% full"),
        "The media box says".length,
        text("Will do."),
        "Will do. ".length,
      );
    });
    const where = () =>
      page.evaluate(() => {
        const { anchorNode, anchorOffset, focusNode, focusOffset } = getSelection()!;
        return [anchorNode!.textContent, anchorOffset, focusNode!.textContent, focusOffset];
      });
    const before = await where();
    await page.keyboard.press("ControlOrMeta+C");
    const copied = await clipboard(page);
    expect(copied["text/plain"]).toBe(
      "I added a note so I check the disk each morning and tell you above 90%.\n\nThe media box says",
    );
    expect(html(copied)).toBe(
      "<p>I added a note so I check the disk each morning and tell you above 90%.</p><p>The media box says</p>",
    );
    // The selection is the person's again, its direction kept, so Shift and an arrow go on from it.
    expect(await where()).toEqual(before);
  });

  test("#3089: a selection from a sent message's quote into its words copies the quoted text, and none of the quote's item", async ({
    page,
  }) => {
    await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed&access=write`, "dark");
    await pressFileRow(page, opener(page, "disk-report.md"));
    await expect(reader(page)).toHaveAttribute("data-body", "markdown");
    await page.evaluate(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector(".reader-preview p")!);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
    });
    await page.getByTestId("ask-about-this").click();
    // The field takes focus two frames after the passage is added: blurred before then, it takes it
    // back over the selections below, and a copy in a focused field is the browser's own.
    await expect(page.getByTestId("composer-input")).toBeFocused();
    await page.getByTestId("composer-input").fill("What is taking the space?");
    await page.keyboard.press("Enter");
    const sent = page.getByTestId("outgoing").last();
    await expect(sent.locator(".bubble")).toHaveText("What is taking the space?");
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    // From the start of the quote's text, or of its item line, to the end of the words or to `end`
    // characters into the quote's text.
    const select = (from: "text" | "item", end: "words" | number) =>
      sent.evaluate(
        (unit, [from, end]) => {
          const quote = unit.querySelector(
            from === "item" ? ".sent-quote-from" : ".sent-quote-text",
          )!;
          const range = document.createRange();
          range.setStart(quote, 0);
          if (end === "words") {
            const words = unit.querySelector(".bubble > [data-markdown]")!;
            range.setEnd(words, words.childNodes.length);
          } else range.setEnd(unit.querySelector(".sent-quote-text")!.firstChild!, end);
          getSelection()!.removeAllRanges();
          getSelection()!.addRange(range);
        },
        [from, end] as const,
      );

    await select("text", "words");
    await page.keyboard.press("ControlOrMeta+C");
    let copied = await clipboard(page);
    expect(copied["text/plain"]).toBe(
      "The volume is 82% full. The largest folders:\n\nWhat is taking the space?",
    );
    expect(html(copied)).toBe(
      "<blockquote><p>The volume is 82% full. The largest folders:</p></blockquote><p>What is taking the space?</p>",
    );
    clean(html(copied));

    // From the quote's item line to inside its text: only the selected part of the text.
    await select("item", "The volume is 82% full.".length);
    await page.keyboard.press("ControlOrMeta+C");
    copied = await clipboard(page);
    expect(copied["text/plain"]).toBe("The volume is 82% full.");
    expect(html(copied)).toBe("<blockquote><p>The volume is 82% full.</p></blockquote>");
  });
});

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
    // The browser's own form of the page, with its styles: a clean form never has one.
    expect(kept["text/html"]).toMatch(/^<p style="/);
  });

  test("#8742: words selected in a brief are copied as text alone, never in the app's colours", async ({
    page,
  }) => {
    await openFixture(
      page,
      "briefs=on&access=admin&routines=on&bot=marlow&task=agent:marlow:main",
      "dark",
    );
    const row = page.locator(".rbrief-row-text").first();
    await selectAll(row);
    await page.keyboard.press("ControlOrMeta+C");
    expect(await clipboard(page)).toEqual({ "text/plain": await row.innerText() });
  });

  test("F-641: a selection in Source view is the source alone, and a code block's own Copy is as it was", async ({
    page,
  }) => {
    await openFile(page, "artifact-pane", "disk-report.md", "markdown");
    await reader(page).getByRole("tab", { name: "Source" }).click();
    await selectAll(reader(page).locator(".code-view"));
    await page.keyboard.press("ControlOrMeta+C");
    // The file's own text (#1490): no number, no colour, and a blank line with nothing on it.
    expect(await clipboard(page)).toEqual({
      "text/plain":
        "# Disk report\n\nThe volume is **82% full**. The largest folders:\n\n- `cache/` 41 GB\n- `logs/` 12 GB\n\nClearing the cache frees most of it.\n",
    });
    // A reply's code block, by its own Copy: the code alone, as ever.
    await openFixture(page, `scene=bot-pages&${OTTO_DISK}&panel=closed`, "dark");
    const block = page.getByTestId("reply-code");
    await block.scrollIntoViewIfNeeded();
    const code = await asTheBrowser(
      page,
      async () => {
        await block.getByRole("button", { name: "Copy the code" }).click();
        await expect(page.getByTestId("announcer")).toHaveText("Copied");
      },
      false,
    );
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
    // The head's Copy gives the file's form once it is ready...
    const headCopy = reader(page).getByRole("button", { name: "Copy the text of trail-notes.md" });
    await ready(page, () => headCopy.click());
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
    expect(JSON.stringify(copied)).not.toMatch(/<h1|Trail notes/i);
    // ...and, while a comparison shows in its place, its text alone.
    await page.evaluate(() => navigator.clipboard.writeText("before the copy"));
    await headCopy.click();
    await expect
      .poll(async () => (await clipboard(page))["text/plain"])
      .not.toBe("before the copy");
    expect(Object.keys(await clipboard(page))).toEqual(["text/plain"]);
  });

  test("F-641: a selection in a Word document's reader is the browser's own", async ({ page }) => {
    // The Word and presentation readers draw with the rendered Markdown's look, not its copy.
    await openFile(page, "artifact-word", "trail-report.docx", "docx");
    await selectAll(reader(page).locator(".docx"));
    const copied = await asTheBrowser(page, () => page.keyboard.press("ControlOrMeta+C"));
    expect(copied["text/html"]).toMatch(/ style="/);
  });
});
