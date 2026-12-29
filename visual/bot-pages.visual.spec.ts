// Pages and code a bot handed over (#1370, slice 2): a page drawn in its frame under its
// message, code highlighted with Copy and "Show all", a fenced block in a reply highlighted,
// each state a page or code can be in, and the page open in the Work pane with Source beside
// it. Dark, at 1440 and phone width. The scenes are the engine's record
// (apps/desktop/src/fixture/bot-pages.ts); the fence itself is visual/page-fence.visual.spec.ts.
import { test, type Page } from "@playwright/test";
import { ARTIFACT_WORDS } from "../packages/ui/src/work/artifact.ts";
import { LONG_CODE, ROUTE_SCRIPT } from "../apps/desktop/src/fixture/bot-pages.ts";
import {
  contextFor,
  expect,
  holdFromStart,
  openFixture,
  OTTO_DISK,
  pictureOnly,
  release,
  settle,
  SIZES,
  THEMES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const open = (page: Page, scene = "bot-pages") =>
  openFixture(page, `scene=${scene}&${OTTO_DISK}&panel=closed`, "dark");
/** The scene's ridge-loop page: its first page, under its first answer's row. */
const ridgeLoop = (page: Page) => page.getByTestId("handed-page").first();
const ridgeRow = (page: Page) =>
  page.getByRole("button", { name: /^ridge-loop\.html, HTML, .* Open in the Work pane\.$/ });
const note = (page: Page, state: string) =>
  page.getByTestId("handed-note").and(page.locator(`[data-state="${state}"]`));
const reader = (page: Page) => page.getByTestId("artifact-reader");
type Fixture = { clawtrateFixture: { sent: Array<{ type: string; artifactId?: string }> } };
const reads = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as Fixture).clawtrateFixture.sent.filter(
        (command) => command.type === "readChatFile",
      ).length,
  );

/** Nothing hovered or focused, and what is drawn has settled. */
async function still(page: Page) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settle(page);
}

for (const size of [WIDE, PHONE]) {
  test.describe(`bot pages ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-115 a page lines up with its file row and opens only from Preview", async ({
      page,
    }) => {
      await open(page);
      await ridgeLoop(page).scrollIntoViewIfNeeded();
      await expect(ridgeLoop(page)).toHaveAttribute("data-state", "drawn");
      await expect(
        page.frameLocator('iframe[title="Page: ridge-loop.html"]').getByRole("heading"),
      ).toHaveText("Ridge loop");
      await ridgeLoop(page).evaluate((element) => element.scrollIntoView({ block: "center" }));
      await still(page);
      await expect(ridgeRow(page).getByText("Preview")).toBeVisible();
      const row = page.getByTestId("bot-file").first();
      const edges = (element: Element) => {
        const { left, right } = element.getBoundingClientRect();
        return { left, right };
      };
      expect.soft(await row.evaluate(edges)).toEqual(await ridgeLoop(page).evaluate(edges));
      await expect(ridgeLoop(page).getByText("Open in the pane")).toHaveCount(0);
      await expect(page).toHaveScreenshot(`bot-pages-page-dark-${size.name}.png`);
      const code = page.getByTestId("handed-code");
      await code.evaluate((element) => element.scrollIntoView({ block: "center" }));
      await expect(code.locator(".hljs-attr").first()).toBeVisible();
      await still(page);
      await expect(page).toHaveScreenshot(`bot-pages-code-dark-${size.name}.png`);
    });

    test("F-115 pages that cannot be drawn do not offer Preview", async ({ page }) => {
      await open(page);
      await note(page, "not-text").scrollIntoViewIfNeeded();
      await expect(note(page, "failed")).toBeVisible();
      await expect(note(page, "too-large")).toBeVisible();
      for (const name of ["map-tiles.html", "trail-atlas.html", "ridge-photos.html"]) {
        const row = page.getByTestId("bot-file").filter({ hasText: name });
        await expect(row.getByText("Preview")).toBeHidden();
        await expect(row.getByRole("button", { name: `Save ${name}` })).toBeVisible();
      }
      await note(page, "too-large").evaluate((element) =>
        element.scrollIntoView({ block: "center" }),
      );
      await still(page);
      await expect(page).toHaveScreenshot(`bot-pages-states-dark-${size.name}.png`);
    });

    for (const theme of THEMES)
      test(`#1903: page and code previews show a centred loading message until the file arrives in ${theme}`, async ({
        page,
      }) => {
        await holdFromStart(page);
        await openFixture(page, `scene=bot-pages&${OTTO_DISK}&panel=closed`, theme);
        const previews = [
          { kind: "page", block: ridgeLoop(page), ready: "drawn" },
          { kind: "code", block: page.getByTestId("handed-code"), ready: "shown" },
        ];
        for (const { kind, block } of previews) {
          await block.evaluate((element) => element.scrollIntoView({ block: "center" }));
          await expect(block).toHaveAttribute("data-state", "loading");
          await expect(block).toHaveAttribute("aria-busy", "true");
          await still(page);
          await pictureOnly(page).toHaveScreenshot(
            `bot-pages-wait-${kind}-${theme}-${size.name}.png`,
          );
          const label = block.getByText("Loading preview…", { exact: true });
          await expect(label).toBeInViewport({ ratio: 1 });
          const pane = (await block.boundingBox())!;
          const text = (await label.boundingBox())!;
          expect(text.x + text.width / 2).toBeCloseTo(pane.x + pane.width / 2, 0);
          expect(text.y + text.height / 2).toBeCloseTo(pane.y + pane.height / 2, 0);
        }
        await release(page);
        for (const { block, ready } of previews) {
          await block.scrollIntoViewIfNeeded();
          await expect(block).toHaveAttribute("data-state", ready);
          await expect(block).not.toHaveAttribute("aria-busy", "true");
          await expect(block.getByText("Loading preview…")).toHaveCount(0);
        }
      });

    test("loading matches its baseline", async ({ page }) => {
      // Held from the start: the task opens at its end, where the code's read goes out as it
      // opens, before a hold made after the opening could catch it (#1716, #1991).
      await holdFromStart(page);
      await open(page);
      const first = page.getByTestId("handed-page").first();
      await first.scrollIntoViewIfNeeded();
      await expect(first).toHaveAttribute("data-state", "loading");
      await expect(first).toHaveAttribute("aria-busy", "true");
      await first.evaluate((element) => element.scrollIntoView({ block: "center" }));
      await still(page);
      await expect(page).toHaveScreenshot(`bot-pages-loading-dark-${size.name}.png`);
      await release(page);
    });

    test("a fenced block in a reply, coloured, matches its baseline", async ({ page }) => {
      await open(page);
      const block = page.getByTestId("reply-code");
      await block.scrollIntoViewIfNeeded();
      await expect(block.locator(".hljs-keyword").first()).toHaveText("from");
      await block.evaluate((element) => element.scrollIntoView({ block: "center" }));
      await still(page);
      await expect(page).toHaveScreenshot(`bot-pages-reply-code-dark-${size.name}.png`);
    });

    test("the page in the pane, and its Source, match their baselines", async ({ page }) => {
      await open(page);
      await ridgeLoop(page).scrollIntoViewIfNeeded();
      await ridgeRow(page).press("Enter");
      await expect(reader(page)).toHaveAttribute("data-body", "html");
      const frame = reader(page).getByTitle("Page: ridge-loop.html");
      await expect(frame).toHaveAttribute("sandbox", "");
      await expect(page.frameLocator(".artifact-page iframe").getByRole("heading")).toHaveText(
        "Ridge loop",
      );
      await still(page);
      await expect(page).toHaveScreenshot(`bot-pages-pane-dark-${size.name}.png`);
      await reader(page).getByRole("tab", { name: "Source" }).click();
      await expect(reader(page).locator(".code-view[data-highlighted]")).toBeVisible();
      await still(page);
      await expect(page).toHaveScreenshot(`bot-pages-pane-source-dark-${size.name}.png`);
      await reader(page).getByRole("button", { name: "Show in chat" }).click();
      await expect(ridgeRow(page)).toBeFocused();
    });
  });
}

test.describe("bot pages behaviour", () => {
  test.use({ ...contextFor(WIDE, "dark"), permissions: ["clipboard-read", "clipboard-write"] });

  test("each state says its words, and Try again reads the page again", async ({ page }) => {
    await open(page);
    await note(page, "not-text").scrollIntoViewIfNeeded();
    await expect(note(page, "too-large")).toHaveText(
      "trail-atlas.html is 3.2 MB. Clawtrate draws pages here up to 256 KB.",
    );
    await expect(note(page, "not-text")).toHaveText("There's no preview for this kind of file.");
    const failed = note(page, "failed");
    await expect(failed).toHaveText(
      "Couldn't open ridge-photos.html. The gateway answered 404 for this file.Try again",
    );
    // The too-large page is never read: only the others are.
    const before = await reads(page);
    await failed.getByRole("button", { name: "Try again" }).click();
    await expect.poll(() => reads(page)).toBe(before + 1);
    await expect(note(page, "failed")).toBeVisible();
  });

  test("code is cut at 15 lines with Show all, numbered, and Copy copies it whole", async ({
    page,
  }) => {
    await open(page);
    const code = page.getByTestId("handed-code");
    await code.scrollIntoViewIfNeeded();
    const total = ROUTE_SCRIPT.trimEnd().split("\n").length;
    await expect(code.locator(".code-line")).toHaveCount(15);
    await expect(code.locator(".code-line .ln").first()).toHaveText("1");
    await code.getByRole("button", { name: `Show all ${total} lines` }).click();
    await expect(code.locator(".code-line")).toHaveCount(total);
    await expect(code.locator("pre")).toBeFocused();
    await code.getByRole("button", { name: "Copy the text of legs.json" }).click();
    // Said in the conversation's one polite live region.
    await expect(page.getByTestId("announcer")).toHaveText("Copied legs.json");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(ROUTE_SCRIPT);
  });

  test("when Copy can't reach the clipboard, cut code is shown whole and selected for Ctrl+C", async ({
    page,
  }) => {
    await open(page);
    const code = page.getByTestId("handed-code");
    await code.scrollIntoViewIfNeeded();
    const total = ROUTE_SCRIPT.trimEnd().split("\n").length;
    const copy = code.getByRole("button", { name: "Copy the text of legs.json" });
    // Copied: the block stays cut, and nothing is selected.
    await copy.click();
    await expect(page.getByTestId("announcer")).toHaveText("Copied legs.json");
    await expect(code.locator(".code-line")).toHaveCount(15);
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("");
    // Neither of Copy's ways reaches the clipboard. The person's own Ctrl+C is the browser's.
    await page.evaluate(async () => {
      await navigator.clipboard.writeText("before Ctrl+C");
      Clipboard.prototype.writeText = () =>
        Promise.reject(new DOMException("Denied", "NotAllowedError"));
      const exec = document.execCommand.bind(document);
      document.execCommand = (command, showUI, value) =>
        command !== "copy" && exec(command, showUI, value);
    });
    await copy.click();
    await expect(page.getByTestId("announcer")).toHaveText("Couldn't copy. The text is selected.");
    await expect(code.locator(".code-line")).toHaveCount(total);
    await page.keyboard.press("ControlOrMeta+c");
    // Windows reads the clipboard's line breaks back as \r\n.
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied.replace(/\r\n/g, "\n")).toBe(ROUTE_SCRIPT);
  });

  test("a reply's block is named by its language, never numbered; Copy shows a check", async ({
    page,
  }) => {
    await open(page);
    const block = page.getByTestId("reply-code");
    await block.scrollIntoViewIfNeeded();
    await expect(block.locator(".reply-code-name")).toHaveText("Python");
    await expect(block.locator(".ln")).toHaveCount(0);
    const copy = block.getByRole("button", { name: "Copy the code" });
    await expect(copy).toHaveCSS("opacity", "1");
    await copy.click();
    await expect(page.getByTestId("announcer")).toHaveText("Copied");
    await expect(copy.locator(".copy-face-check")).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
      "for leg in legs(STOPS, parts=3):",
    );
  });

  test("in the pane, the page's i says once that its scripts are not run", async ({ page }) => {
    await open(page);
    await ridgeLoop(page).scrollIntoViewIfNeeded();
    await ridgeRow(page).getByText("Preview").click();
    await expect(reader(page).getByRole("tab", { name: "Preview" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(reader(page).getByRole("note")).toBeHidden();
    await reader(page).getByRole("button", { name: "About this page" }).click();
    await expect(reader(page).getByRole("note")).toHaveText(ARTIFACT_WORDS.html);
    // The page's own script did not run: it would have marked its body.
    const ran = await page
      .frameLocator(".artifact-page iframe")
      .locator("body")
      .getAttribute("data-ran");
    expect(ran).toBeNull();
  });

  test("code longer than the preview is cut at 5,000 lines, says so, and Copy gives it whole", async ({
    page,
  }) => {
    await open(page, "page-heavy");
    const code = page.getByTestId("handed-code");
    await code.scrollIntoViewIfNeeded();
    await expect(code).toHaveAttribute("data-state", "shown", { timeout: 30_000 });
    await expect(code.getByTestId("handed-cut")).toHaveText(
      "This shows the first 5,000 of 6,003 lines, the most it shows; Copy and Save give the whole file.",
    );
    await code.getByRole("button", { name: "Show all 5000 lines" }).click();
    await expect(code.locator(".code-line")).toHaveCount(5_000);
    await code.getByRole("button", { name: "Copy the text of long.json" }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(LONG_CODE);
  });

  test("a page and code under a row are only read from the gateway the row was drawn from", async ({
    page,
  }) => {
    await open(page);
    const block = ridgeLoop(page);
    const code = page.getByTestId("handed-code");
    await block.scrollIntoViewIfNeeded();
    await expect(block).toHaveAttribute("data-state", "drawn");
    type Connection = { gatewayId: string | null; connectedAt: number | null };
    type Handle = {
      clawtrateFixture: {
        getState(): { connection: Connection };
        setState(change: (state: { connection: Connection }) => { connection: Connection }): void;
      };
    };
    const drawnFrom = await page.evaluate(
      () => (window as unknown as Handle).clawtrateFixture.getState().connection.gatewayId,
    );
    const reconnect = (change: Partial<Connection>) =>
      page.evaluate((change) => {
        (window as unknown as Handle).clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, ...change },
        }));
      }, change);
    const before = await reads(page);
    // The gateway's name not known yet: nothing of the earlier read is drawn, and nothing is read.
    await reconnect({ gatewayId: null, connectedAt: 2_000_000_000_000 });
    await expect(block).toHaveAttribute("data-state", "waiting");
    await expect(block.locator("iframe")).toHaveCount(0);
    expect(await reads(page)).toBe(before);
    // Another gateway named on it: the rows stand alone, and nothing is read from it.
    await reconnect({ gatewayId: "gateway-after" });
    await expect(block).toHaveAttribute("data-state", "unreadable");
    await expect(code).toHaveAttribute("data-state", "unreadable");
    await expect(block).toBeHidden();
    await expect(
      page.getByTestId("bot-file").filter({ hasText: "ridge-loop.html" }).first(),
    ).toBeVisible();
    await expect(page.locator("iframe.page-frame")).toHaveCount(0);
    expect(await reads(page)).toBe(before);
    // The rows' own gateway on a new connection: read again from it, and drawn.
    await reconnect({ gatewayId: drawnFrom, connectedAt: 2_000_000_100_000 });
    await expect.poll(() => reads(page)).toBeGreaterThan(before);
    await expect(block).toHaveAttribute("data-state", "drawn");
    await code.scrollIntoViewIfNeeded();
    await expect(code).toHaveAttribute("data-state", "shown");
  });

  test("at most three frames are alive at once; one that leaves gives its room", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 2600 });
    await open(page, "page-frames");
    const blocks = page.getByTestId("handed-page");
    await expect(blocks).toHaveCount(5);
    await expect(blocks.and(page.locator('[data-state="drawn"]'))).toHaveCount(3);
    await expect(blocks.and(page.locator('[data-state="resting"]'))).toHaveCount(2);
    await expect(page.locator("iframe.page-frame")).toHaveCount(3);
    // The screen shrinks: the frames off it go, and the ones still on it are drawn.
    await page.setViewportSize({ width: 1440, height: 700 });
    await blocks.last().scrollIntoViewIfNeeded();
    await expect(blocks.last()).toHaveAttribute("data-state", "drawn");
    await expect(page.locator("iframe.page-frame").count()).resolves.toBeLessThanOrEqual(3);
  });

  test("#1417: pages that can't be shown leave their room to the ones that can", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 2600 });
    // The first three pages can't be read here, so each says so in its frame's place.
    await page.addInitScript(() => {
      const parse = DOMParser.prototype.parseFromString;
      DOMParser.prototype.parseFromString = function (text, type) {
        if (/<title>Leg [123]</.test(text as string)) throw new Error("not read");
        return parse.call(this, text, type);
      };
    });
    await open(page, "page-frames");
    const blocks = page.getByTestId("handed-page");
    await expect(blocks).toHaveCount(5);
    await expect(blocks.and(page.locator('[data-state="not-drawn"]'))).toHaveCount(3);
    await expect(blocks.and(page.locator('[data-state="drawn"]'))).toHaveCount(2);
    await expect(note(page, "not-drawn")).toHaveCount(3);
  });
});
