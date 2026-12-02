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

  test("F-641: a Markdown file nested past what the preview draws copies its whole text from the head's Copy", async ({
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
    /** Copy from one text to another, each found by its whole text, at an offset into it. */
    const copy = async (from: string, at: number, to: string, end: number) => {
      await md.evaluate(
        (root, [from, at, to, end]) => {
          const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          const texts: Text[] = [];
          while (walker.nextNode()) texts.push(walker.currentNode as Text);
          const find = (data: unknown) => texts.find((each) => each.data === data)!;
          const range = document.createRange();
          range.setStart(find(from), at as number);
          range.setEnd(find(to), end as number);
          window.getSelection()!.removeAllRanges();
          window.getSelection()!.addRange(range);
        },
        [from, at, to, end] as const,
      );
      await page.keyboard.press("ControlOrMeta+C");
      return html(await clipboard(page));
    };
    expect(await copy("the guide", 0, "the guide", 6)).toBe(
      '<p><a href="https://example.com/guide">the gu</a></p>',
    );
    expect(await copy("cache/", 0, "cache/", 5)).toBe("<p><code>cache</code></p>");
    expect(await copy("zero", 0, "one", 3)).toBe('<ol start="0"><li>zero</li><li>one</li></ol>');
    expect(await copy("four", 1, "five", 4)).toBe('<ol start="4"><li>our</li><li>five</li></ol>');
    expect(await copy("four", 0, "four", 4)).toBe('<ol start="4"><li>four</li></ol>');
    expect(await copy("four", 0, "after", 5)).toBe(
      '<ol start="4"><li>four</li><li>five</li></ol><p>after</p>',
    );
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
    // Each paragraph is two nodes, itself and its text: 4,000 are within MAX_COPY_FORM_NODES
    // (10,000), 6,000 past it.
    for (const [count, form] of [
      [4_000, true],
      [6_000, false],
    ] as const) {
      await md.evaluate((root, count) => {
        root.innerHTML = Array.from({ length: count }, (_, at) => `<p>Line ${at}</p>`).join("");
      }, count);
      await selectAll(md);
      await page.keyboard.press("ControlOrMeta+C");
      const copied = await clipboard(page);
      expect(copied["text/plain"]).toContain(`Line ${count - 1}`);
      if (form)
        expect(html(copied)).toMatch(new RegExp(`^<p>Line 0</p>.*<p>Line ${count - 1}</p>$`));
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
 * The files whose parse takes seconds, or throws, read as the report. What is held to its bound
 * is the press's own work: the page's own around it is older and grows with the machine's speed.
 * On the list file's Preview, a quarter of a million elements, any key press (Shift alone) runs
 * tasks of about 460 ms at a fourfold slower processor here; and after any press the reader
 * draws itself again to say "Copied", which on these files can pass 50 ms on a slower machine.
 */
const SLOW: Array<[string, string]> = [
  ["10,000 quotation markers", "> ".repeat(10_000) + "x"],
  ["5,000 levels of emphasis", "*a ".repeat(5_000) + "x" + " a*".repeat(5_000)],
  [
    "262,019 characters of 32-level list lines",
    Array.from({ length: 3_970 }, () => "- ".repeat(32) + "x").join("\n"),
  ],
];

/**
 * Until the page has run no long task for a whole second, however long that takes: after a file
 * like these opens, the page lays out and draws what it rendered for many seconds more, longer
 * on a slower machine.
 */
const settled = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => {
        let last = performance.now();
        const observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries())
            last = Math.max(last, entry.startTime + entry.duration);
        });
        for (const type of ["longtask", "long-animation-frame"])
          if (PerformanceObserver.supportedEntryTypes.includes(type))
            observer.observe({ type, buffered: true });
        const check = () => {
          if (performance.now() - last < 1_000) return void setTimeout(check, 100);
          observer.disconnect();
          done();
        };
        check();
      }),
  );

/** The processor slowed fourfold, as on a slow computer, and the page's long tasks watched. */
async function slowed(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await page.evaluate(() => {
    const held = window as unknown as { tasks: Array<{ at: number; ms: number }> };
    held.tasks = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        held.tasks.push({ at: entry.startTime + entry.duration, ms: entry.duration });
    }).observe({ type: "longtask" });
  });
}

type Press = { from: number; to?: number; wrote?: { at: number; text: string } };

/**
 * Copy pressed from the keyboard, as a person does: how long the press's own handling took on
 * the page's thread (everything Copy does there before its write), whether the text alone was
 * written within it, and the longest task from the press until now.
 */
async function pressCopy(page: Page) {
  const copy = reader(page).getByRole("button", { name: "Copy the text of disk-report.md" });
  await copy.focus();
  await page.evaluate(() => {
    const held = window as unknown as { press: Press; watched?: boolean };
    held.press = { from: Infinity };
    if (held.watched) return;
    held.watched = true;
    window.addEventListener("click", () => (held.press.from = performance.now()), {
      capture: true,
    });
    window.addEventListener("click", () => (held.press.to = performance.now()));
    const clipboard = navigator.clipboard;
    const writeText = clipboard.writeText.bind(clipboard);
    clipboard.writeText = (text) => {
      held.press.wrote = { at: performance.now(), text };
      return writeText(text);
    };
  });
  await page.keyboard.press("Enter");
  // Each reading waits behind the page's own handling of the key, seconds on a big Preview on a
  // slow machine; the press's own time is taken inside the page, whatever the wait.
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { press: Press }).press.to), {
      timeout: 120_000,
    })
    .toBeDefined();
  // A task still running holds this evaluation until it ends, and is then reported.
  await page.evaluate(() => new Promise((done) => setTimeout(done, 500)));
  return page.evaluate(() => {
    const held = window as unknown as { press: Press; tasks: Array<{ at: number; ms: number }> };
    const { from, to, wrote } = held.press;
    return {
      handled: to! - from,
      wroteText: wrote && wrote.at <= to! ? wrote.text : null,
      longest: Math.max(0, ...held.tasks.filter((task) => task.at > from).map((task) => task.ms)),
    };
  });
}

test.describe("the head's Copy never parses on the page's thread", () => {
  test.use({ ...contextFor(WIDE, "dark"), permissions: ["clipboard-read", "clipboard-write"] });

  for (const [what, text] of SLOW)
    test(`F-641: a press of Copy on a file of ${what} takes under 50 ms and writes its text at once`, async ({
      page,
    }) => {
      // Drawing the Preview of such a file is the page's own older cost, paid before the press.
      test.setTimeout(300_000);
      await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed`, "dark");
      await readAs(page, text);
      await opener(page, "disk-report.md").scrollIntoViewIfNeeded();
      await opener(page, "disk-report.md").click();
      await expect(reader(page)).toHaveAttribute("data-state", "content", { timeout: 200_000 });
      await settled(page);
      await page.evaluate(() => navigator.clipboard.writeText("before the copy"));
      await slowed(page);
      await settled(page);
      const press = await pressCopy(page);
      expect(press.handled, "the press's own handling, in ms").toBeLessThanOrEqual(50);
      expect(press.wroteText === text, "the text alone, written within the press").toBe(true);
      await expect.poll(() => clipboard(page), { timeout: 60_000 }).toEqual({ "text/plain": text });
    });

  test("F-641: on an ordinary report, a press of Copy takes under 50 ms, runs no task over 50 ms, and gives both forms", async ({
    page,
  }) => {
    await openFile(page, "artifact-pane", "disk-report.md", "markdown");
    await slowed(page);
    let longest = 0;
    const copied = await ready(page, async () => {
      const press = await pressCopy(page);
      expect(press.handled, "the press's own handling, in ms").toBeLessThanOrEqual(50);
      longest = Math.max(longest, press.longest);
    });
    expect(html(copied)).toBe(
      "<h1>Disk report</h1><p>The volume is <strong>82% full</strong>. The largest folders:</p><ul><li><code>cache/</code> 41 GB</li><li><code>logs/</code> 12 GB</li></ul><p>Clearing the cache frees most of it.</p>",
    );
    expect(longest, "the longest task from a press, in ms").toBeLessThanOrEqual(50);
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
