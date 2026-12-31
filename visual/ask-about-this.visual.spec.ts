// "Ask about this" (#1370): text selected in a file a bot handed over, open in the Work pane,
// becomes a passage above the message field with one press; several are collected, and the sent
// message shows them as quiet blocks above the words. Dark, at 1440 and phone width, on a
// connection that can send. The scene is the Work pane's (apps/desktop/src/fixture/bot-files.ts).
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";
import { onEngine, type Fixture } from "./link-chips-helpers.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const open = (page: Page) =>
  openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed&access=write`, "dark");
const reader = (page: Page) => page.getByTestId("artifact-reader");
const action = (page: Page) => page.getByTestId("ask-about-this");
const chips = (page: Page) => page.getByTestId("quote-chip");

/** Open `name` in the pane, as its body. */
async function show(page: Page, name: string, body: string) {
  const opener = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator(".bot-file-open");
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  await expect(reader(page)).toHaveAttribute("data-body", body);
  await expect(reader(page).locator(".code-view, .reader-preview").first()).toBeVisible();
}

/** Select the rendered Markdown's first paragraph, as a drag over it would. */
const selectParagraph = (page: Page) =>
  page.evaluate(() => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector(".reader-preview p")!);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  });

/** Select the code view's lines `first` to `last`, numbers and all, as a drag over them would. */
const selectLines = (page: Page, first: number, last: number) =>
  page.evaluate(
    ([first, last]) => {
      const lines = document.querySelectorAll(".artifact-reader .code-line");
      const range = document.createRange();
      range.setStart(lines[first - 1]!, 0);
      const end = lines[last - 1]!.querySelector(".lc")!;
      range.setEnd(end, end.childNodes.length);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
    },
    [first, last] as const,
  );

/** The field has focus, as it should; nothing is hovered. */
async function still(page: Page) {
  await page.mouse.move(0, 0);
  await settle(page);
}

for (const size of [WIDE, PHONE]) {
  test.describe(`ask about this ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#1370: the action by a selection, one quote, three quotes and the sent message match their baselines", async ({
      page,
    }) => {
      await open(page);
      await show(page, "disk-report.md", "markdown");
      await selectParagraph(page);
      await expect(action(page)).toHaveText("Ask about this");
      await still(page);
      await expect(page).toHaveScreenshot(`ask-action-dark-${size.name}.png`);

      await action(page).click();
      await expect(chips(page)).toHaveCount(1);
      await expect(chips(page).first()).toHaveText(
        "disk-report.mdThe volume is 82% full. The largest folders:",
      );
      await expect(page.getByTestId("composer-input")).toBeFocused();
      await expect(action(page)).toHaveCount(0);
      await still(page);
      await expect(page).toHaveScreenshot(`ask-one-dark-${size.name}.png`);

      // Two more from the script: its lines, never its line numbers.
      await show(page, "disk_sizes.py", "code");
      await selectLines(page, 6, 8);
      await action(page).click();
      await expect(chips(page)).toHaveCount(2);
      // Focus returns after the chip is drawn. The next selection belongs after that move.
      await expect(page.getByTestId("composer-input")).toBeFocused();
      // A drawer closes on Ask. The docked reader stays on the same file. Opening
      // it again would select across the old reader and its replacement while it loads.
      if (size.phone) await show(page, "disk_sizes.py", "code");
      await expect(reader(page).locator(".code-line").nth(14)).toBeVisible();
      await selectLines(page, 15, 15);
      await action(page).click();
      await expect(chips(page)).toHaveCount(3);
      await expect(chips(page).nth(1)).toContainText("disk_sizes.pylines 6–8def sizes(root");
      await expect(chips(page).nth(2)).toContainText("disk_sizes.pyline 15print(");
      await expect(page.getByTestId("composer-input")).toBeFocused();
      await still(page);
      await expect(page).toHaveScreenshot(`ask-three-dark-${size.name}.png`);

      await page.getByTestId("composer-input").fill("Which of these frees the most space?");
      await page.keyboard.press("Enter");
      await expect(chips(page)).toHaveCount(0);
      const sent = page.getByTestId("outgoing").last();
      await expect(sent.getByTestId("sent-quote")).toHaveCount(3);
      await expect(sent.locator(".sent-quote-from")).toHaveText([
        "disk-report.md",
        "disk_sizes.py · lines 6–8",
        "disk_sizes.py · line 15",
      ]);
      await expect(sent.locator(".sent-quote-text").nth(1)).toHaveText(
        'def sizes(root: Path) -> list[tuple[str, int]]:\n    """Each folder under root and its size in bytes."""\n    out = []',
      );
      await expect(sent.locator(".bubble")).toHaveText("Which of these frees the most space?");
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await sent.scrollIntoViewIfNeeded();
      await still(page);
      await expect(page).toHaveScreenshot(`ask-sent-dark-${size.name}.png`);
    });
  });
}

test.describe("ask about this behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  const passage = "disk-report.mdThe volume is 82% full. The largest folders:";
  async function quoteDuringRun(page: Page) {
    const field = page.getByTestId("composer-input");
    await field.fill("Check the disk report");
    await field.press("Enter");
    await expect(page.getByTestId("stop")).toBeVisible();
    await show(page, "disk-report.md", "markdown");
    await selectParagraph(page);
    await action(page).click();
    await expect(chips(page)).toHaveText(passage);
    await expect(field).toBeFocused();
    return field;
  }

  test("#1513: Stop now stops the run without sending the words or the passage held for the next message", async ({
    page,
  }) => {
    await open(page);
    const field = await quoteDuringRun(page);
    await field.fill("Stop now");
    await field.press("Enter");
    await expect(field).toHaveValue("");
    const commands = await page.evaluate(() => {
      const { sent } = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
      return sent.filter(({ type }) => type === "sendMessage" || type === "stopRun");
    });
    expect(commands).toMatchObject([
      { type: "sendMessage", text: "Check the disk report" },
      { type: "stopRun" },
    ]);
    await expect(page.getByTestId("stop-note")).toBeVisible();
    await expect(chips(page)).toHaveText(passage);
  });

  test("#1513: Stop now with a passage and a missing task leaves the draft for correction", async ({
    page,
  }) => {
    await open(page);
    await onEngine(page);
    const field = await quoteDuringRun(page);
    await page.keyboard.type("@weekly");
    const title = "Weekly backup check";
    await page.getByRole("option").filter({ hasText: title }).click();
    const linked = page.getByTestId("thread-chip");
    await expect(linked).toHaveText(title);
    await page.evaluate((title) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        tasksByBot: {
          ...state.tasksByBot,
          otto: state.tasksByBot.otto!.filter((task) => task.title !== title),
        },
      }));
    }, title);
    await expect(linked).toContainText("No longer available");
    await field.fill("Stop now");
    await field.press("Enter");
    await expect(linked).toContainText("No longer there");
    await expect(field).toHaveValue("Stop now");
    await expect(chips(page)).toHaveText(passage);
    await expect(page.getByTestId("stop")).toBeVisible();
  });

  test("#1370: ⌘L with the selection in the reader quotes it; read-only, nothing is offered", async ({
    page,
  }) => {
    await open(page);
    await show(page, "disk_sizes.py", "code");
    await reader(page).locator(".reader-body").focus();
    await selectLines(page, 2, 3);
    await expect(action(page)).toBeVisible();
    await page.keyboard.press("ControlOrMeta+l");
    await expect(chips(page)).toHaveCount(1);
    await expect(chips(page).first()).toContainText("lines 2–3import shutil from pathlib");
    // The window's ⌘L, which pastes a selection into the field, did nothing more.
    await expect(page.getByTestId("composer-input")).toHaveValue("");

    // Where the connection only reads there is no message field, and no action.
    await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed&access=read`, "dark");
    await show(page, "disk_sizes.py", "code");
    await selectLines(page, 2, 3);
    await settle(page);
    await expect(action(page)).toHaveCount(0);
  });

  test("#1370: a quote names lines only where the rows are the file's own: not from formatted JSON, yes from its Source and from Markdown's", async ({
    page,
  }) => {
    const where = (index: number) => chips(page).nth(index).locator(":scope > span");
    // Formatted JSON: its rows are the layout's; the file is one line.
    await openFixture(page, `scene=artifact-kinds&${OTTO_DISK}&panel=closed&access=write`, "dark");
    await show(page, "plan.json", "json");
    await selectLines(page, 2, 3);
    await action(page).click();
    await expect(chips(page)).toHaveCount(1);
    await expect(chips(page).first()).toContainText("plan.json");
    await expect(where(0)).toHaveCount(0);
    // Its Source: the file's own line.
    await reader(page).getByRole("tab", { name: "Source" }).click();
    await selectLines(page, 1, 1);
    await action(page).click();
    await expect(where(1)).toHaveText("line 1");
    // Quotes stay over the page opened again: these two go first.
    for (const left of [1, 0]) {
      await chips(page).first().getByRole("button").click();
      await expect(chips(page)).toHaveCount(left);
    }

    // A Markdown report's Source numbers the file's own lines too.
    await open(page);
    await show(page, "disk-report.md", "markdown");
    await reader(page).getByRole("tab", { name: "Source" }).click();
    await expect(reader(page).locator(".code-view")).toBeVisible();
    await selectLines(page, 3, 3);
    await action(page).click();
    await expect(where(0)).toHaveText("line 3");
  });

  test("#1370: a selection made before a file's colouring arrives survives it", async ({
    page,
  }) => {
    // The colouring's code is held back until the selection is made, as on a slow machine.
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(/\/assets\/highlight[^/]*\.js$/, async (route) => {
      await held;
      await route.continue();
    });
    await open(page);
    await show(page, "disk_sizes.py", "code");
    const view = reader(page).locator(".code-view");
    await expect(view).not.toHaveAttribute("data-highlighted");
    // One line: written again under it, the selection would keep only the line's number.
    await selectLines(page, 2, 2);
    await expect(action(page)).toBeVisible();
    // The colouring arrives: it waits while the selection is live, and the passage is still offered.
    const loaded = page.waitForEvent("requestfinished", (request) =>
      /\/assets\/highlight[^/]*\.js$/.test(request.url()),
    );
    release();
    await loaded;
    await settle(page);
    await expect(action(page)).toBeVisible();
    expect(await page.evaluate(() => getSelection()?.toString() ?? "")).toContain("import shutil");
    await action(page).click();
    await expect(chips(page).first()).toContainText("line 2import shutil");
    // The selection has ended: the lines are coloured now.
    await expect(view).toHaveAttribute("data-highlighted", "true");
  });
});
