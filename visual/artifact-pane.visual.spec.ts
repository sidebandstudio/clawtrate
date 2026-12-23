// A file a bot handed over, open in the Work pane (work-pane.md, section 13; F-115, F-307):
// a PDF's pages, a script coloured by language, a Markdown report rendered and as its source,
// the whole window, and each state that can't show a preview (loading, couldn't load, no
// content at the gateway, at an address elsewhere, too large, not handed over, and a recording
// this device can't play). Dark, at 1440 and phone width. The scene is the engine's record
// (apps/desktop/src/fixture/bot-files.ts); no content, elsewhere and not handed over are only a
// gateway's, so they open on one (`gateway=on`). The live check, on the engine, is
// e2e-engine/handed-files.spec.ts.
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  hold,
  openFixture,
  openRunActions,
  OTTO_DISK,
  pressRowSettled,
  release,
  settle,
  settleRow,
  SIZES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const open = (page: Page, gateway = false) =>
  openFixture(
    page,
    `${gateway ? "gateway=on&" : ""}scene=artifact-pane&${OTTO_DISK}&panel=closed`,
    "dark",
  );
const opener = (page: Page, name: string) =>
  page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator(".bot-file-open");
const reader = (page: Page) => page.getByTestId("artifact-reader");

/** Open `name` in the pane and wait for its body or state, with nothing hovered or focused. */
async function show(page: Page, name: string, state: string, body?: string) {
  await pressRowSettled(opener(page, name));
  await expect(reader(page)).toHaveAttribute("data-state", state);
  if (body) await expect(reader(page)).toHaveAttribute("data-body", body);
  if (body === "code" || (body === "markdown" && state === "content"))
    await expect(reader(page).locator(".code-view, .reader-preview").first()).toBeVisible();
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settle(page);
}

for (const size of [WIDE, PHONE]) {
  test.describe(`artifact pane ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-307: a PDF's pages match their baseline", async ({ page }) => {
      await open(page);
      await show(page, "reviews-draft.pdf", "content", "pdf");
      await expect(reader(page).locator(".pdf-page[data-drawn]")).toHaveCount(2, {
        timeout: 20_000,
      });
      await settle(page);
      await expect(page).toHaveScreenshot(`artifact-pdf-dark-${size.name}.png`);
    });

    test("F-307: a script, coloured by language, matches its baseline", async ({ page }) => {
      await open(page);
      await show(page, "disk_sizes.py", "content", "code");
      await expect(reader(page).locator(".code-view[data-highlighted]")).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`artifact-code-dark-${size.name}.png`);
    });

    test("F-307: Markdown rendered, and its Source, match their baselines", async ({ page }) => {
      await open(page);
      await show(page, "disk-report.md", "content", "markdown");
      await expect(page).toHaveScreenshot(`artifact-markdown-dark-${size.name}.png`);
      await reader(page).getByRole("tab", { name: "Source" }).click();
      await expect(reader(page).locator(".code-view[data-highlighted]")).toBeVisible();
      await page.mouse.move(0, 0);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await settle(page);
      await expect(page).toHaveScreenshot(`artifact-markdown-source-dark-${size.name}.png`);
    });

    test("F-307: loading, and couldn't load with Try again, match their baselines", async ({
      page,
    }) => {
      await open(page);
      await settleRow(opener(page, "reviews.txt"));
      await hold(page);
      await show(page, "reviews.txt", "loading");
      await expect(page).toHaveScreenshot(`artifact-loading-dark-${size.name}.png`);
      await release(page);
      await expect(reader(page)).toHaveAttribute("data-state", "failed");
      await settle(page);
      await expect(page).toHaveScreenshot(`artifact-failed-dark-${size.name}.png`);
    });

    for (const [name, state, picture, gateway] of [
      ["cleanup.log", "unsupported", "no-content", true],
      ["lending-faq.pdf", "elsewhere", "elsewhere", true],
      ["trail-photos.zip", "too-large", "too-large", false],
      ["gps-track.bin", "not-handed-over", "not-handed-over", true],
    ] as const) {
      test(`F-307: ${picture} matches its baseline`, async ({ page }) => {
        await open(page, gateway);
        await show(page, name, state);
        await expect(page).toHaveScreenshot(`artifact-${picture}-dark-${size.name}.png`);
      });
    }

    test("F-307: a recording this device can't play says there's no preview, with Save", async ({
      page,
    }) => {
      await open(page);
      await opener(page, "voice-note.wav").click();
      await expect(reader(page).getByTestId("artifact-cannot")).toBeVisible();
      await page.mouse.move(0, 0);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await settle(page);
      await expect(page).toHaveScreenshot(`artifact-cannot-draw-dark-${size.name}.png`);
    });
  });
}

test.describe("artifact pane, the chat behind it", () => {
  test.use(contextFor(PHONE, "dark"));

  test("#4730: a chat opens at its end with no Jump to latest, which shows once a file a screen up is scrolled to, and the file stays in its place as the pane opens and closes", async ({
    page,
  }) => {
    await open(page);
    const chat = page.getByTestId("transcript");
    const jump = page.getByTestId("jump-latest");
    const fromEnd = () =>
      chat.evaluate((each) => each.scrollHeight - each.scrollTop - each.clientHeight);
    await expect.poll(fromEnd).toBeLessThan(1);
    await settle(page);
    expect(await fromEnd()).toBeLessThan(1);
    await expect(jump).toHaveCount(0);

    const file = opener(page, "reviews-draft.pdf");
    await settleRow(file);
    expect(await fromEnd()).toBeGreaterThanOrEqual(
      await chat.evaluate((each) => each.clientHeight),
    );
    await expect(jump).toBeVisible();
    const at = (await file.boundingBox())!.y;
    await file.click();
    await expect(reader(page)).toHaveAttribute("data-state", "content");
    const work = page.getByRole("dialog", { name: "Work" });
    await work.getByRole("button", { name: "Close work panel" }).click();
    await expect(work).toBeHidden();
    await settle(page);
    expect(Math.abs((await file.boundingBox())!.y - at)).toBeLessThan(1);
  });
});

test.describe("artifact pane limits 1440", () => {
  test.use(contextFor(WIDE, "dark"));
  const limits = (page: Page) =>
    openFixture(page, `scene=artifact-limits&${OTTO_DISK}&panel=closed`, "dark");

  test("F-307: a PDF with more pages than the pane draws says how many of how many, and matches its baseline", async ({
    page,
  }) => {
    await limits(page);
    await show(page, "survey-scans.pdf", "content", "pdf");
    await expect(reader(page).getByTestId("artifact-cut")).toHaveText(
      "This preview shows the first 100 of 120 pages, the most it shows; Save gives the whole file.",
    );
    await expect(reader(page).locator(".pdf-page")).toHaveCount(100);
    await expect(reader(page).locator(".pdf-page[data-drawn]").first()).toBeVisible({
      timeout: 20_000,
    });
    await settle(page);
    await expect(page).toHaveScreenshot("artifact-pages-cut-dark-1440.png");
  });

  test("F-307: a text with more lines than the pane draws shows the first part, says so, and matches its baseline", async ({
    page,
  }) => {
    await limits(page);
    await show(page, "field-log.txt", "content", "code");
    await expect(reader(page).getByTestId("artifact-cut")).toHaveText(
      "This preview shows the first 5,000 of 6,000 lines, the most it shows; Save and Copy give the whole file.",
    );
    await expect(reader(page).locator(".code-line")).toHaveCount(5_000);
    await settle(page);
    await expect(page).toHaveScreenshot("artifact-text-cut-dark-1440.png");
  });
});

test.describe("artifact pane behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-307: the whole window matches its baseline, and Escape gives it back with focus kept", async ({
    page,
  }) => {
    await open(page);
    await show(page, "reviews-draft.pdf", "content", "pdf");
    const wide = reader(page).getByRole("button", { name: "Show in the whole window" });
    await wide.click();
    await expect(page.locator(".shell")).toHaveAttribute("data-wide", "true");
    await expect(reader(page).locator(".pdf-page[data-drawn]")).toHaveCount(2, { timeout: 20_000 });
    await page.mouse.move(0, 0);
    await settle(page);
    await expect(page).toHaveScreenshot("artifact-whole-window-dark-1440.png");
    // Nothing behind it takes focus or clicks while it covers them.
    expect(await page.locator(".rail").getAttribute("inert")).not.toBeNull();
    await expect(page.getByRole("separator", { name: "Sidebar width" })).toHaveCount(0);
    // Escape is the reading view's one way out, with Close; there is no shrink button.
    await expect(
      reader(page).getByRole("button", { name: "Show beside the conversation" }),
    ).toHaveCount(0);
    await reader(page).locator(".pdf-scroll").focus();
    await page.keyboard.press("Escape");
    await expect(page.locator(".shell")).not.toHaveAttribute("data-wide", "true");
    await expect(
      reader(page).getByRole("button", { name: "Show in the whole window" }),
    ).toBeFocused();
    // The next Escape goes Back, as anywhere in Files.
    await page.keyboard.press("Escape");
    await expect(reader(page)).toHaveCount(0);
  });

  test("F-307: a workspace file opened after a handed-over file, with Work closed between, is the one the pane shows; a handed-over file opens after it", async ({
    page,
  }) => {
    await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed&commands=show`, "dark");
    await show(page, "disk-report.md", "content", "markdown");
    await page.getByRole("button", { name: "Close work panel" }).click();
    await expect(page.locator(".shell")).toHaveAttribute("data-panel", "closed");
    // The bot's write step names the PDF it wrote in its workspace: Open file opens that.
    await openRunActions(page);
    const step = page.locator('.transcript [data-call="call_write_1"]');
    await step.locator(":scope > summary").click();
    await step.getByRole("button", { name: "Open reviews-draft.pdf in the Work pane" }).click();
    await expect(page.getByTestId("file-reader")).toBeVisible();
    await expect(page.getByRole("heading", { name: "reviews-draft.pdf" })).toBeVisible();
    await expect(reader(page)).toHaveCount(0);
    // A handed-over file asked for next still opens.
    await opener(page, "disk_sizes.py").click();
    await expect(reader(page).getByRole("heading", { name: "disk_sizes.py" })).toBeVisible();
    // With the pane open throughout: the file again, then a handed-over file, which must not reuse
    // a request number this Files tab has already handled.
    await step.getByRole("button", { name: "Open reviews-draft.pdf in the Work pane" }).click();
    await expect(page.getByTestId("file-reader")).toBeVisible();
    await opener(page, "disk-report.md").click();
    await expect(reader(page).getByRole("heading", { name: "disk-report.md" })).toBeVisible();
  });

  test("F-307: a file opened on one gateway shows nothing under another gateway's bot whose task has the same key, nor when the first gateway is back", async ({
    page,
  }) => {
    type Connection = { gatewayId: string | null };
    type Fixture = {
      clawtrateFixture: {
        getState(): { connection: Connection };
        setState(change: (state: { connection: Connection }) => { connection: Connection }): void;
      };
    };
    const gateway = (id: string | null) =>
      page.evaluate((next) => {
        (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, gatewayId: next },
        }));
      }, id);
    await open(page);
    await show(page, "disk-report.md", "content", "markdown");
    const drawn = await page.evaluate(
      () => (window as unknown as Fixture).clawtrateFixture.getState().connection.gatewayId,
    );
    await gateway("another-gateway");
    await expect(reader(page)).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "disk-report.md" })).toHaveCount(0);
    await expect(page.getByTestId("work-panel")).not.toContainText("Sent by Otto");
    // The request was cleared, not hidden: the first gateway back brings nothing of it back.
    await gateway(drawn);
    await expect(reader(page)).toHaveCount(0);
  });

  test("F-307: Show in chat brings the file's row into view, focused, and fills it", async ({
    page,
  }) => {
    await open(page);
    await show(page, "disk-report.md", "content", "markdown");
    await reader(page).getByRole("button", { name: "Show in chat" }).click();
    const row = page
      .getByTestId("bot-file")
      .filter({ has: page.getByText("disk-report.md", { exact: true }) });
    await expect(row).toHaveAttribute("data-flash", "true");
    await expect(row.locator(".bot-file-open")).toBeFocused();
    await expect(page.getByText("Showing the file in the chat")).toBeAttached();
  });

  test('F-307: the head\'s words: the file, Show in chat, its facts behind its "i", Save and Copy', async ({
    page,
  }) => {
    await open(page);
    await show(page, "disk_sizes.py", "content", "code");
    await expect(reader(page).getByRole("heading", { name: "disk_sizes.py" })).toBeVisible();
    await expect(reader(page).locator(".reader-source")).toHaveText("Show in chat");
    // Its facts behind its "i".
    await reader(page).getByRole("button", { name: "About disk_sizes.py" }).click();
    await expect(reader(page).locator(".info-tip-card")).toContainText(/Type\s*Code/);
    await expect(reader(page).locator(".info-tip-card")).toContainText(/Sent\s*By Otto, /);
    await expect(reader(page).getByRole("button", { name: "Save disk_sizes.py" })).toBeVisible();
    await expect(
      reader(page).getByRole("button", { name: "Copy the text of disk_sizes.py" }),
    ).toBeVisible();
    // The colours are only spans: the lines' text is the file's own.
    const first = await reader(page).locator(".code-line .lc").first().textContent();
    expect(first).toBe("# Free space by folder, largest first.");
  });
});
