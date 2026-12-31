// "Compare with…" in the reader of a handed-over text file (#1370, F-638): the files to choose
// from, the same name first; a comparison with a changed line, its changed words and a folded
// stretch; two files that are the same; and two too long to compare. Dark, at 1440 and phone
// width. The notes, the list and the log are made up (apps/desktop/src/fixture/bot-compare.ts).
import type { BridgeCommand, ClawtrateBridge, ClawtrateState } from "../packages/core/src/index.ts";
import { pickFrom } from "../e2e/pick-from.ts";
import { test, type Page } from "@playwright/test";
import type { Fixture } from "./link-chips-helpers.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const NOTES = "trail-notes.md";

const reader = (page: Page) => page.getByTestId("artifact-reader");

/** The scene, with the second of the three notes open in the reader. */
async function openNotes(page: Page, sameTime: boolean | "same-size" = false) {
  await openFixture(page, `scene=artifact-compare&${OTTO_DISK}&panel=closed`, "dark");
  if (sameTime) {
    await page.evaluate(
      ({ name, sameSize }) => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        const key = "agent:otto:disk-space";
        clawtrateFixture.setState((state) => {
          const task = state.transcripts[key]!;
          const items = task.items.map((item) => {
            if (!item.files?.some((file) => file.name === name)) return item;
            const files = sameSize
              ? item.files.map((file) => (file.name === name ? { ...file, sizeBytes: 1440 } : file))
              : item.files;
            return { ...item, timestamp: Date.UTC(2026, 11, 1, 9, 30, 5), files };
          });
          return { ...state, transcripts: { ...state.transcripts, [key]: { ...task, items } } };
        });
      },
      { name: NOTES, sameSize: sameTime === "same-size" },
    );
    await settle(page);
  }
  const opener = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(NOTES, { exact: true }) })
    .nth(1)
    .locator(".bot-file-open");
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  await expect(reader(page)).toHaveAttribute("data-body", "markdown");
  await expect(reader(page).locator(".reader-body")).toBeVisible({ timeout: 20_000 });
}

/** "Compare with…": in the head when it has room, else in More. */
async function compareWith(page: Page) {
  const button = reader(page).getByTestId("reader-compare");
  if (await button.isVisible()) await button.click();
  else {
    await reader(page).getByTestId("reader-more").click();
    await page.getByRole("menuitem", { name: "Compare with…" }).click();
  }
  await expect(reader(page).getByTestId("compare-choose")).toBeVisible();
}

/** One of the files offered, by its place in the list. */
const choice = (page: Page, at: number) => reader(page).locator(".compare-choice").nth(at);

type Sample = { name: string; mimeType: string; text: string };

async function openPair(page: Page, before: Sample, after: Sample, extra?: Sample) {
  await openFixture(
    page,
    `scene=artifact-tsv&${OTTO_DISK}&panel=open&tab=files&files=loaded`,
    "dark",
  );
  await page.evaluate(
    ({ before, after, extra }) => {
      const { clawtrateFixture: fixture } = window as unknown as {
        clawtrateFixture: ClawtrateBridge & {
          setState(change: (state: ClawtrateState) => ClawtrateState): void;
        };
      };
      const samples = new Map<string, Sample>();
      fixture.setState((state) => {
        const key = "agent:otto:disk-space";
        const chat = structuredClone(state.transcripts[key]!);
        if (extra) {
          const files = chat.items.find((item) =>
            item.files?.some((file) => file.name === "route.csv"),
          )!.files!;
          files.push({
            ...files.find((file) => file.name === "route.csv")!,
            name: "extra.csv",
            artifactId: "extra",
          });
        }
        for (const file of chat.items.flatMap((item) => item.files ?? [])) {
          const sample =
            file.name === "extra.csv"
              ? extra
              : file.name === "route.csv"
                ? before
                : file.name === "water-log.tsv"
                  ? after
                  : null;
          if (!sample) continue;
          samples.set(file.artifactId!, sample);
          file.name = sample.name;
          file.mimeType = sample.mimeType;
          file.sizeBytes = new TextEncoder().encode(sample.text).length;
        }
        return { ...state, transcripts: { ...state.transcripts, [key]: chat } };
      });
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = (async (command: BridgeCommand) => {
        const sample = command.type === "readChatFile" && samples.get(command.artifactId);
        if (!sample) return invoke(command as never);
        const bytes = new TextEncoder().encode(sample.text);
        return {
          status: "content",
          mimeType: sample.mimeType,
          bytes: bytes.length,
          transfer: { id: null, chunks: 1, data: btoa(String.fromCharCode(...bytes)) },
        };
      }) as ClawtrateBridge["invoke"];
    },
    { before, after, extra },
  );
  await page.getByTestId("sent-in-chat").getByText(after.name, { exact: true }).first().click();
  await expect(reader(page).locator(".reader-body")).toBeVisible();
}

const csv = { name: "before.csv", mimeType: "text/csv", text: "SKU,Note\nA,old\nB,same\nC,gone" };
const tsv = {
  name: "after.tsv",
  mimeType: "text/tab-separated-values",
  text: "Note\tSKU\nsame\tB\nold\ufe0f\tA\nnew\tD",
};

for (const size of [WIDE, PHONE]) {
  test.describe(`reader compare ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#6555: same-size copies delivered in the same second are numbered before choosing", async ({
      page,
    }) => {
      await openNotes(page, "same-size");
      await compareWith(page);
      const picker = reader(page).getByTestId("compare-choose");
      for (const number of [1, 2]) {
        await expect(
          picker.getByRole("button", { name: new RegExp(`^trail-notes[.]md · ${number} of 2`) }),
        ).toBeVisible();
      }
      await expect(picker).toHaveScreenshot(`compare-matching-copies-dark-${size.name}.png`);
    });

    test("#1370: files delivered together keep their labels and changes when swapped", async ({
      page,
    }) => {
      await openNotes(page, true);
      await compareWith(page);
      const compare = reader(page).getByTestId("compare");
      // Equal timestamps change list order. The original is smaller than either revision.
      await reader(page)
        .getByRole("button", { name: /^trail-notes\.md .*1\.4 KB$/ })
        .click();
      const sides = compare.locator(".compare-sides p");
      const removed = compare.locator('.diff-line[data-kind="del"]', { hasText: "Start before" });
      const added = compare.locator('.diff-line[data-kind="add"]', { hasText: "Start before" });
      await expect(sides).toHaveText([
        /^− trail-notes.*Chosen file$/,
        /^\+ trail-notes.*Open file$/,
      ]);
      await expect(removed).toContainText("7:00");
      await expect(added).toContainText("6:30");
      await compare.getByRole("button", { name: "Swap" }).click();
      await expect(sides).toHaveText([
        /^− trail-notes.*Open file$/,
        /^\+ trail-notes.*Chosen file$/,
      ]);
      await expect(removed).toContainText("6:30");
      await expect(added).toContainText("7:00");
      expect(
        await sides.evaluateAll((lines) =>
          lines.every((line) => line.scrollWidth <= line.clientWidth + 1),
        ),
      ).toBe(true);
    });

    test("#6367: compare reordered tables from Files without carrying over Source tools", async ({
      page,
    }) => {
      await openPair(page, csv, tsv);
      const file = reader(page);
      await file.getByRole("tab", { name: "Source" }).click();
      await page.keyboard.press("ControlOrMeta+f");
      await file.getByRole("textbox", { name: /^Find/ }).fill("same");
      await expect(file.locator(".find-count")).toHaveText("1 of 1");
      await compareWith(page);
      await expect(file.locator(".compare-choice-name")).toHaveText([csv.name]);
      await choice(page, 0).click();
      const comparison = file.getByTestId("compare");
      const column = comparison.getByRole("button", { name: /^Match rows by/ });
      await pickFrom(column, "Note");
      await expect(comparison.getByRole("status")).toContainText("Row 3 in the second file");
      await expect(comparison.getByRole("table")).toHaveCount(0);
      await pickFrom(column, "SKU");
      const rows = comparison.getByRole("table", { name: "Row changes" });
      await expect(rows).toBeVisible();
      await expect(file.locator(".find-count, .reader-wrap")).toHaveCount(0);
      await expect(file.getByRole("button", { name: "Find in this file" })).toHaveCount(0);
      await expect(comparison.locator(".compare-count")).toHaveText("1 added, 1 removed, 1 edited");
      await expect(rows.locator("tbody tr")).toHaveText([
        'AEdited · row 2 → 3Note "old" → "old\\uFE0F"',
        'CRemoved · row 4Note "gone"',
        'DAdded · row 4Note "new"',
      ]);
      await comparison.getByRole("button", { name: "Swap" }).click();
      await expect(rows.locator("tbody tr").first()).toContainText(
        'row 3 → 2Note "old\\uFE0F" → "old"',
      );
      await file.getByTestId("compare-close").click();
      await expect(file.getByRole("tab", { name: "Source" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(file.getByRole("button", { name: "Wrap lines" })).toBeVisible();
    });

    test("#6367: keep the chosen report distinct and show the first edits after switching columns", async ({
      page,
    }) => {
      const rows = Array.from({ length: 50 }, (_, i) => i + 1);
      const report = (price: number) =>
        ["SKU,Code,Price", ...rows.map((id) => [id, id + 100, price].join(","))].join("\n");
      const first = { ...csv, text: report(1) };
      await openPair(
        page,
        first,
        { ...csv, name: "after.csv", text: report(2) },
        { ...first, text: report(2) },
      );
      await compareWith(page);
      const file = reader(page);
      await expect(file.locator(".compare-choice-name")).toHaveText([
        "before.csv · 1 of 2",
        "before.csv · 2 of 2",
      ]);
      await choice(page, 0).click();
      const comparison = file.getByTestId("compare");
      await expect(comparison.locator(".compare-sides")).toContainText("before.csv · 1 of 2");
      const column = comparison.getByRole("button", { name: /^Match rows by/ });
      await pickFrom(column, "SKU");
      const table = comparison.locator(".artifact-table");
      await expect(comparison.locator(".compare-count")).toHaveText(
        "0 added, 0 removed, 50 edited",
      );
      expect(
        await table.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
          return el.scrollTop;
        }),
      ).toBeGreaterThan(0);
      await pickFrom(column, "Code");
      await expect(table).toHaveJSProperty("scrollTop", 0);
      await expect(table.locator("tbody tr").first()).toContainText("101Edited");
      await comparison.getByRole("button", { name: "Next", exact: true }).click();
      await expect(table.locator("tbody tr").first()).toContainText("126Edited");
      await comparison.getByRole("button", { name: "Swap" }).click();
      await expect(table.locator("tbody tr").first()).toContainText('Price "2" → "1"');
    });

    test("#6367: a very long column heading leaves the changed rows in view", async ({ page }) => {
      const heading = `SKU ${"of the spring price list ".repeat(200)}end`;
      const text = csv.text.replace("SKU", heading);
      await openPair(page, { ...csv, text }, { ...csv, name: "after.csv", text: `${text}\nD,new` });
      await compareWith(page);
      await choice(page, 0).click();
      const comparison = reader(page).getByTestId("compare");
      await pickFrom(comparison.getByRole("button", { name: /^Match rows by/ }), heading);
      const table = comparison.locator(".artifact-table");
      await expect(table.getByRole("columnheader", { name: heading, exact: true })).toBeVisible();
      await expect(table.getByText("Added · row 5")).toBeInViewport({ ratio: 1 });
    });

    test("#6367: paging by keyboard keeps focus on a control that still works", async ({
      page,
    }) => {
      const report = (price: number) =>
        ["SKU,Price", ...Array.from({ length: 26 }, (_, i) => `${i + 1},${price}`)].join("\n");
      await openPair(
        page,
        { ...csv, text: report(1) },
        { ...csv, name: "after.csv", text: report(2) },
      );
      await compareWith(page);
      await choice(page, 0).click();
      const comparison = reader(page).getByTestId("compare");
      await pickFrom(comparison.getByRole("button", { name: /^Match rows by/ }), "SKU");
      const previous = comparison.getByRole("button", { name: "Previous", exact: true });
      const next = comparison.getByRole("button", { name: "Next", exact: true });
      await next.press("Enter");
      await expect(next).toBeDisabled();
      await expect(previous).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(previous).toBeDisabled();
      await expect(next).toBeFocused();
    });

    test("#6367: the open file is identifiable after swapping reports with the same name", async ({
      page,
    }) => {
      await openPair(page, csv, { ...csv, text: csv.text.replace("old", "new") });
      await compareWith(page);
      await choice(page, 0).click();
      const comparison = reader(page).getByTestId("compare");
      const sides = comparison.locator(".compare-sides p");
      await expect(sides.nth(1)).toContainText("before.csv · open file");
      await comparison.getByRole("button", { name: "Swap" }).click();
      await expect(sides.first()).toContainText("before.csv · open file");
    });

    test("#6367: two empty tables cannot be compared as identical text", async ({ page }) => {
      await openPair(page, { ...csv, text: "" }, { ...tsv, text: "" });
      await compareWith(page);
      await choice(page, 0).click();
      await expect(reader(page).locator(".reader-compare")).toContainText("has no readable table");
    });

    test("#6367: an open untyped UTF-8 file can compare with a named text file", async ({
      page,
    }) => {
      await openPair(
        page,
        { name: "notes.txt", mimeType: "text/plain", text: "cafe" },
        {
          name: size.phone ? "notes.data" : "README",
          mimeType: "application/octet-stream",
          text: "café",
        },
      );
      await compareWith(page);
      await reader(page).locator(".compare-choice").filter({ hasText: "notes.txt" }).click();
      await expect(reader(page).getByTestId("compare-lines")).toContainText("café");
    });

    test("F-638: the files to choose from, the same name first, match their baseline", async ({
      page,
    }) => {
      await openNotes(page);
      await compareWith(page);
      // The other two of the same name, newest first, then the rest; none chosen for the person.
      await expect(reader(page).locator(".compare-choice-name")).toHaveText([
        NOTES,
        NOTES,
        "camp-log.txt",
        "packing-list.txt",
        "reviews.txt",
      ]);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`compare-choose-dark-${size.name}.png`);
    });

    test("F-638: a comparison with a changed line and a folded stretch matches its baseline", async ({
      page,
    }) => {
      await openNotes(page);
      await compareWith(page);
      await choice(page, 1).click();
      await expect(reader(page).getByTestId("compare")).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`compare-lines-dark-${size.name}.png`);
      // Unwrapped: one sideways scroll, the numbers kept, a fade at the right edge.
      await reader(page).getByTestId("compare-wrap").click();
      await expect(reader(page).locator(".compare-scroll")).toHaveAttribute(
        "data-more-right",
        "true",
      );
      // Scrolled fully right: the short rows' numbers and signs stay pinned at the left.
      await reader(page)
        .getByTestId("compare-lines")
        .evaluate((list) => (list.scrollLeft = list.scrollWidth));
      await expect(reader(page).locator(".compare-scroll")).toHaveAttribute(
        "data-more-left",
        "true",
      );
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`compare-lines-unwrapped-dark-${size.name}.png`);
    });

    test("#1583: closing Compare with Find open keeps the reading place until Next", async ({
      page,
    }) => {
      await page.setViewportSize({ width: size.width, height: 560 });
      await openNotes(page);
      await page.keyboard.press("ControlOrMeta+f");
      const field = reader(page).getByRole("textbox", { name: /^Find/ });
      const count = reader(page).locator(".find-count");
      await field.fill("yourselves");
      await expect(count).toHaveText("1 of 1");
      const pane = page.locator(".work-sections");
      await pane.evaluate((element) => (element.scrollTop = element.scrollHeight));
      await settle(page);
      const read = await pane.evaluate((element) => element.scrollTop);
      expect(read).toBeGreaterThan(300);

      await compareWith(page);
      await choice(page, 1).click();
      await expect(count).toHaveText("1 of 2");
      await reader(page).getByTestId("compare-close").click();
      await expect(count).toHaveText("1 of 1");
      await settle(page);
      expect(
        Math.abs((await pane.evaluate((element) => element.scrollTop)) - read),
      ).toBeLessThanOrEqual(1);
      const match = reader(page).getByText(/Start before 6:30/);
      await expect(match).not.toBeInViewport();
      await expect(pane).toHaveScreenshot(`compare-return-dark-${size.name}.png`);

      // Next still brings the only match back into view.
      await field.press("Enter");
      await expect(match).toBeInViewport();
    });

    test("#1903: the matching files message and Close comparison are centred below the file names", async ({
      page,
    }) => {
      await openNotes(page);
      await compareWith(page);
      await choice(page, 0).click();
      const message = reader(page).getByTestId("compare-sentence");
      await expect(message).toHaveText("These two files are the same.");
      await settle(page);
      const pane = await page.locator(".work-sections").evaluate((el) => {
        const box = el.getBoundingClientRect();
        return {
          middle: box.left + box.width / 2,
          bottom: box.bottom - parseFloat(getComputedStyle(el).paddingBottom),
        };
      });
      const sides = (await reader(page).locator(".compare-sides").boundingBox())!;
      const text = await message.evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const words = range.getBoundingClientRect();
        return { x: words.x, width: words.width, y: el.getBoundingClientRect().top };
      });
      const close = (await reader(page).getByTestId("compare-close").boundingBox())!;
      for (const box of [text, close])
        expect(Math.abs(box.x + box.width / 2 - pane.middle)).toBeLessThanOrEqual(1);
      const above = text.y - (sides.y + sides.height);
      const below = pane.bottom - (close.y + close.height);
      expect(Math.abs(above - below)).toBeLessThanOrEqual(1);
    });

    test("F-638: two files that are the same, and two too long to compare, say so and match their baselines", async ({
      page,
    }) => {
      await openNotes(page);
      await compareWith(page);
      await choice(page, 0).click();
      await expect(reader(page).getByTestId("compare-sentence")).toHaveText(
        "These two files are the same.",
      );
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`compare-same-dark-${size.name}.png`);
      await reader(page).getByTestId("compare-close").click();
      await compareWith(page);
      await choice(page, 2).click();
      await expect(reader(page).getByTestId("compare-sentence")).toHaveText(
        "These files are too long to compare line by line.",
      );
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`compare-too-long-dark-${size.name}.png`);
    });
  });
}

test.describe("reader compare behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#7383: Select All in a whole-window comparison takes both versions without the controls", async ({
    page,
  }) => {
    await openNotes(page);
    await compareWith(page);
    await choice(page, 1).click();
    const file = reader(page);
    const compare = file.getByTestId("compare");
    await expect(compare.getByTestId("compare-lines")).toContainText("Start before 7:00");
    await file.getByTestId("artifact-wide").click();
    await expect(compare).toBeFocused();
    await page.keyboard.press("ControlOrMeta+a");
    const selected = await page.evaluate(() => window.getSelection()?.toString() ?? "");
    expect(selected).toContain("Start before 7:00");
    expect(selected).toContain("Start before 6:30");
    expect(selected).not.toContain(NOTES);
    expect(selected).not.toContain("Swap");
  });

  test("#7383: Select All in a whole-window table comparison takes the changed rows", async ({
    page,
  }) => {
    await openPair(page, csv, tsv);
    await compareWith(page);
    await choice(page, 0).click();
    const file = reader(page);
    const compare = file.getByTestId("compare");
    await pickFrom(compare.getByRole("button", { name: /^Match rows by/ }), "SKU");
    await expect(compare.getByRole("table", { name: "Row changes" })).toBeVisible();
    await file.getByTestId("artifact-wide").click();
    await expect(compare).toBeFocused();
    await page.keyboard.press("ControlOrMeta+a");
    const selected = await page.evaluate(() => window.getSelection()?.toString() ?? "");
    expect(selected).toContain("gone");
    expect(selected).toContain("new");
    expect(selected).not.toContain("same");
    expect(selected).not.toContain("Swap");
  });

  test("#1583: changing the view, wrap or query after Compare brings the match into view", async ({
    page,
  }) => {
    await page.setViewportSize({ width: WIDE.width, height: 560 });
    await openNotes(page);
    await page.keyboard.press("ControlOrMeta+f");
    const file = reader(page);
    const field = file.getByRole("textbox", { name: /^Find/ });
    const count = file.locator(".find-count");
    const times = file.locator(".code-line", { hasText: "## Times" });
    await field.fill("## Times");
    await expect(count).toHaveText("No matches");
    await compareWith(page);
    await choice(page, 1).click();
    await expect(file.getByTestId("compare")).toBeVisible();
    await file.getByTestId("compare-close").click();
    await expect(count).toHaveText("No matches");

    // Only Source has the heading's Markdown.
    await file.getByRole("tab", { name: "Source" }).click();
    await expect(count).toHaveText("1 of 1");
    await expect(times).toBeInViewport();

    const returnToTop = async () => {
      await page.locator(".work-sections").evaluate((pane) => (pane.scrollTop = 0));
      await compareWith(page);
      await expect(count).toHaveText("No matches");
      await file.getByTestId("compare-close").click();
      await expect(count).toHaveText("1 of 1");
      await expect(times).not.toBeInViewport();
    };
    await returnToTop();
    await file.getByRole("button", { name: "Wrap lines" }).click();
    await expect(times).toBeInViewport();
    await returnToTop();
    await field.fill("Allow an hour");
    await expect(file.locator(".code-line", { hasText: "Allow an hour" })).toBeInViewport();
  });

  test("F-638: a file of the same name compared shows its changed line and words marked, Find finds in it, and Close goes back to the place read", async ({
    page,
  }) => {
    // A shorter window, so the notes scroll well into their text.
    await page.setViewportSize({ width: WIDE.width, height: 560 });
    await openNotes(page);
    const pane = page.locator(".work-sections");
    await pane.evaluate((element) => (element.scrollTop = 420));
    await page.waitForTimeout(300);
    const read = await pane.evaluate((element) => element.scrollTop);
    expect(read).toBeGreaterThan(300);
    await compareWith(page);
    await choice(page, 1).click();
    const compare = reader(page).getByTestId("compare");
    await expect(compare).toBeVisible();
    // Which file is which, in words, with each one's time; the count in words.
    await expect(compare.locator(".compare-sides p")).toHaveText([
      /^− trail-notes\.md, sent /,
      /^\+ trail-notes\.md, sent /,
    ]);
    await expect(compare.locator(".compare-count")).toContainText(/^\d+ added, \d+ removed/);
    // The changed line: removed and added, its changed words struck and underlined.
    const removed = compare.locator('.diff-line[data-kind="del"]', { hasText: "Start before" });
    const added = compare.locator('.diff-line[data-kind="add"]', { hasText: "Start before" });
    await expect(removed.locator("del")).toHaveText(["7", "00"]);
    await expect(added.locator("ins")).toHaveText(["6", "30"]);
    await expect(removed.locator(".sign")).toHaveText("−");
    // A long unchanged stretch folded, and opened.
    const fold = compare.getByRole("button", { name: /^\d+ unchanged lines$/ });
    await expect(fold).toHaveCount(1);
    await fold.click();
    await expect(compare.locator(".diff-line", { hasText: "trig point" })).toBeVisible();
    // Swap puts the other file on the − side.
    await compare.getByRole("button", { name: "Swap" }).click();
    await expect(compare.locator('.diff-line[data-kind="del"]', { hasText: "6:30" })).toHaveCount(
      1,
    );
    // Find finds in the comparison.
    await page.keyboard.press("ControlOrMeta+f");
    const field = reader(page).getByRole("textbox", { name: /^Find/ });
    await field.fill("ford");
    await expect(reader(page).locator(".find-count")).toHaveText("1 of 1");
    await field.press("Escape");
    // Close goes back to the file, where it was read.
    await reader(page).getByTestId("compare-close").click();
    await expect(compare).toHaveCount(0);
    await expect(reader(page).locator(".reader-body")).toBeVisible();
    await expect
      .poll(async () => Math.abs((await pane.evaluate((element) => element.scrollTop)) - read))
      .toBeLessThanOrEqual(1);
    await page.waitForTimeout(300);
    expect(
      Math.abs((await pane.evaluate((element) => element.scrollTop)) - read),
    ).toBeLessThanOrEqual(1);
  });

  test("F-638: Find left open finds again in what shows: the comparison as it opens, the file as it closes", async ({
    page,
  }) => {
    await openNotes(page);
    await page.keyboard.press("ControlOrMeta+f");
    const field = reader(page).getByRole("textbox", { name: /^Find/ });
    const count = reader(page).locator(".find-count");
    await field.fill("yourselves");
    await expect(count).toHaveText("1 of 1");
    await compareWith(page);
    await choice(page, 1).click();
    await expect(reader(page).getByTestId("compare")).toBeVisible();
    // The removed line and the added one both hold the word.
    await expect(count).toHaveText("1 of 2");
    await reader(page).getByTestId("compare-close").click();
    await expect(reader(page).getByTestId("compare")).toHaveCount(0);
    await expect(count).toHaveText("1 of 1");
  });

  test("F-638: a long changed line wraps inside its row by default, its number and sign at its first line and its marked words on their words; unwrapped, the comparison scrolls sideways as one with the numbers kept and a fade at the edge; the choice is kept", async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem("clawtrate.readingWidth", "392"));
    await openNotes(page);
    await compareWith(page);
    await choice(page, 1).click();
    const lines = reader(page).getByTestId("compare-lines");
    const wrap = reader(page).getByTestId("compare-wrap");
    await expect(wrap).toHaveAttribute("aria-pressed", "true");
    const long = lines.locator('.diff-line[data-kind="add"]', { hasText: "farmer's tractor" });
    // Wrapped: nothing past the rows' right edge, the row taller than one line.
    const geometry = () =>
      long.evaluate((row) => {
        const box = row.getBoundingClientRect();
        const list = row.closest(".compare-lines")!;
        const number = row.querySelector(".ln")!.getBoundingClientRect();
        const sign = row.querySelector(".sign")!.getBoundingClientRect();
        const text = row.querySelector(".lc")!.getBoundingClientRect();
        const marks = [...row.querySelectorAll("ins")];
        return {
          rowTop: box.top,
          rowHeight: box.height,
          numberTop: number.top,
          signTop: sign.top,
          textRight: text.right,
          listRight: list.getBoundingClientRect().right,
          scrolls: list.scrollWidth > list.clientWidth + 1,
          marks: marks.map((mark) => mark.textContent),
          markInside: marks.every((mark) =>
            [...mark.getClientRects()].every(
              (rect) => rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1,
            ),
          ),
        };
      });
    const wrapped = await geometry();
    expect(wrapped.scrolls).toBe(false);
    expect(wrapped.textRight).toBeLessThanOrEqual(wrapped.listRight + 1);
    expect(wrapped.rowHeight).toBeGreaterThan(40);
    expect(Math.abs(wrapped.numberTop - wrapped.rowTop)).toBeLessThanOrEqual(2);
    expect(Math.abs(wrapped.signTop - wrapped.rowTop)).toBeLessThanOrEqual(2);
    expect(wrapped.marks).toEqual(["farmer", "tractor"]);
    expect(wrapped.markInside).toBe(true);
    // Find still finds in it, across the wrap.
    await page.keyboard.press("ControlOrMeta+f");
    const field = reader(page).getByRole("textbox", { name: /^Find/ });
    await field.fill("farmer's tractor");
    await expect(reader(page).locator(".find-count")).toHaveText("1 of 1");
    await field.press("Escape");
    // Unwrapped: one sideways scroll for the whole comparison, a fade saying there is more.
    await wrap.click();
    await expect(wrap).toHaveAttribute("aria-pressed", "false");
    const unwrapped = await geometry();
    expect(unwrapped.scrolls).toBe(true);
    expect(await lines.evaluate((list) => getComputedStyle(list).overflowX)).toBe("auto");
    expect(await long.evaluate((row) => getComputedStyle(row).overflowX)).toBe("visible");
    const scroll = reader(page).locator(".compare-scroll");
    await expect(scroll).toHaveAttribute("data-more-right", "true");
    await lines.evaluate((list) => (list.scrollLeft = 400));
    await expect(scroll).toHaveAttribute("data-more-left", "true");
    // The choice is kept: closed and compared again, and after a reload.
    await reader(page).getByTestId("compare-close").click();
    await compareWith(page);
    await choice(page, 1).click();
    await expect(reader(page).getByTestId("compare-wrap")).toHaveAttribute("aria-pressed", "false");
    await page.reload();
    await openNotes(page);
    await compareWith(page);
    await choice(page, 1).click();
    await expect(reader(page).getByTestId("compare-wrap")).toHaveAttribute("aria-pressed", "false");
  });

  test("#1608: Compare and Source keep separate Wrap lines choices", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("clawtrate.wrapLines.code", "on");
      localStorage.setItem("clawtrate.wrapLines.compare", "off");
    });
    await openNotes(page);
    await compareWith(page);
    await choice(page, 1).click();
    await expect(reader(page).getByTestId("compare-wrap")).toHaveAttribute("aria-pressed", "false");
    await reader(page).getByTestId("compare-close").click();
    await reader(page).getByRole("tab", { name: "Source" }).click();
    await expect(reader(page).locator(".code-view")).toHaveAttribute("data-wrap", "true");
  });

  test("F-638: the longest line a comparison takes, wrapped, draws with no long task", async ({
    page,
  }) => {
    await openFixture(page, `scene=artifact-compare-long&${OTTO_DISK}&panel=closed`, "dark");
    const opener = page
      .getByTestId("bot-file")
      .filter({ has: page.getByText("route-log.txt", { exact: true }) })
      .nth(1)
      .locator(".bot-file-open");
    await opener.scrollIntoViewIfNeeded();
    await opener.click();
    await expect(reader(page).locator(".reader-body")).toBeVisible({ timeout: 20_000 });
    await compareWith(page);
    await page.evaluate(() => {
      const w = window as unknown as { tasks: number[] };
      w.tasks = [];
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) w.tasks.push(Math.round(entry.duration));
      }).observe({ type: "longtask" });
    });
    await choice(page, 0).click();
    const lines = reader(page).getByTestId("compare-lines");
    await expect(lines.locator('.diff-line[data-kind="add"]')).toHaveCount(1, { timeout: 20_000 });
    await expect(reader(page).getByTestId("compare-wrap")).toHaveAttribute("aria-pressed", "true");
    // Scrolled through, so every part of it is laid out and drawn.
    await page.locator(".work-sections").evaluate((pane) => pane.scrollTo(0, pane.scrollHeight));
    await page.waitForTimeout(800);
    const tasks = await page.evaluate(() => (window as unknown as { tasks: number[] }).tasks);
    console.log("LONGEST-LINE TASKS", JSON.stringify(tasks));
    expect(Math.max(0, ...tasks)).toBeLessThan(200);
  });

  // Turning Wrap lines on or off costs the rows near the view, not all 2,400 (`.compare-chunk` in
  // `files.css`). The bound is the same toggle with every row laid out, timed a moment later in
  // the same page: the runner's speed and the tests it runs alongside move both alike, where a
  // fixed number of milliseconds failed whenever the runner was busy (#2582).
  test("F-638: the longest lines inside the bounds wrap and unwrap at the cost of the rows in view, not every row", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 340, height: 740 });
    await openFixture(page, `scene=artifact-compare-long&${OTTO_DISK}&panel=closed`, "dark");
    const opener = page
      .getByTestId("bot-file")
      .filter({ has: page.getByText("gauge-log.txt", { exact: true }) })
      .nth(1)
      .locator(".bot-file-open");
    await opener.scrollIntoViewIfNeeded();
    await opener.click();
    await expect(reader(page).locator(".reader-body")).toBeVisible({ timeout: 20_000 });
    await compareWith(page);
    await choice(page, 0).click();
    const lines = reader(page).getByTestId("compare-lines");
    await expect(lines.locator(".diff-line")).toHaveCount(2_400, { timeout: 20_000 });
    await page.locator(".work-sections").evaluate((pane) => pane.scrollTo(0, pane.scrollHeight));
    await page.waitForTimeout(500);
    await page.evaluate(() => {
      const w = window as unknown as { tasks: number[] };
      w.tasks = [];
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) w.tasks.push(Math.round(entry.duration));
      }).observe({ type: "longtask" });
    });
    // Turning Wrap lines off, then on: the long tasks of the two.
    const toggle = async () => {
      await page.evaluate(() => ((window as unknown as { tasks: number[] }).tasks = []));
      const wrap = reader(page).getByTestId("compare-wrap");
      await wrap.click();
      await expect(wrap).toHaveAttribute("aria-pressed", "false");
      await page.waitForTimeout(500);
      await wrap.click();
      await expect(wrap).toHaveAttribute("aria-pressed", "true");
      await page.waitForTimeout(500);
      return page.evaluate(() => (window as unknown as { tasks: number[] }).tasks);
    };
    const inView = await toggle();
    await page.addStyleTag({ content: ".compare-chunk { content-visibility: visible; }" });
    await page.waitForTimeout(500);
    const everyRow = await toggle();
    console.log("TOGGLE TASKS", JSON.stringify({ inView, everyRow }));
    // Under half the cost of every row, or no long task at all (none is reported under 50 ms).
    expect(Math.max(0, ...inView)).toBeLessThan(Math.max(50, Math.max(0, ...everyRow) / 2));
  });
});

for (const size of [WIDE, PHONE])
  test.describe(`reader compare pinned ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#1608: Find brings the next match out from under the pinned number and sign", async ({
      page,
    }) => {
      await openNotes(page);
      await compareWith(page);
      await choice(page, 1).click();
      await reader(page).getByTestId("compare-wrap").click();
      await page.keyboard.press("ControlOrMeta+f");
      const field = reader(page).getByRole("textbox", { name: /^Find/ });
      await field.fill("lane");
      await expect(reader(page).locator(".find-count")).toHaveText("1 of 2");

      // Both lines have "lane" in the same column. Scroll it behind the pinned gutter.
      const lines = reader(page).getByTestId("compare-lines");
      const position = () =>
        lines.evaluate((list) => {
          const matches = CSS.highlights.get("clawtrate-reader-find-current")!;
          const match = matches.values().next().value as Range;
          const row = match.startContainer.parentElement!.closest(".diff-line")!;
          const at = match.getBoundingClientRect();
          const box = list.getBoundingClientRect();
          return {
            offset: at.left - box.left,
            clear: at.left >= row.querySelector(".sign")!.getBoundingClientRect().right,
            inside: at.right <= box.right,
          };
        });
      const shift = (await position()).offset - 8;
      await lines.evaluate((list, dx) => (list.scrollLeft += dx), shift);
      expect((await position()).clear).toBe(false);
      await field.press("Enter");
      await expect(reader(page).locator(".find-count")).toHaveText("2 of 2");
      expect(await position()).toMatchObject({ clear: true, inside: true });
      await page.mouse.move(0, 0);
      await settle(page);
      const pane = page.locator(".work-sections");
      await expect(pane).toHaveScreenshot(`compare-find-next-dark-${size.name}.png`);
    });

    test("F-638: unwrapped and scrolled fully right, a short row keeps its number and sign in view", async ({
      page,
    }) => {
      if (size === WIDE)
        await page.addInitScript(() => localStorage.setItem("clawtrate.readingWidth", "392"));
      await openNotes(page);
      await compareWith(page);
      await choice(page, 1).click();
      await reader(page).getByTestId("compare-wrap").click();
      const lines = reader(page).getByTestId("compare-lines");
      await lines.evaluate((list) => (list.scrollLeft = list.scrollWidth));
      const short = lines.locator('.diff-line[data-kind="add"]', { hasText: "Start before 6:30" });
      const gutter = await short.evaluate((row) => {
        const list = row.closest(".compare-lines")!.getBoundingClientRect();
        const number = row.querySelector(".ln")!.getBoundingClientRect();
        const sign = row.querySelector(".sign")!.getBoundingClientRect();
        return { number: number.left - list.left, sign: sign.left - list.left };
      });
      expect(Math.abs(gutter.number)).toBeLessThanOrEqual(2);
      expect(Math.abs(gutter.sign - 30)).toBeLessThanOrEqual(2);
      // And a folded stretch's words.
      const fold = await lines
        .locator(".compare-fold-words")
        .first()
        .evaluate((words) => {
          const list = words.closest(".compare-lines")!.getBoundingClientRect();
          return words.getBoundingClientRect().left - list.left;
        });
      expect(fold).toBeGreaterThanOrEqual(0);
      expect(fold).toBeLessThanOrEqual(24);
      await expect(short.locator(".ln")).toHaveText("5");
      await expect(short.locator(".sign")).toHaveText("+");
    });
  });
