// Opening a file in the Library never focuses its name: focus goes to its preview, which shows no
// ring for that focus after a pointer. From the Library's list (by pointer and by key), from a
// file in the chat and from a step's Open in the Work pane. A name reached by the keyboard (a
// folder opened with a key) has the text fields' rounded ring, measured from its computed style,
// never a square outline. No picture is taken.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { contextFor, openFixture, openRunActions, OTTO_DISK, SIZES } from "./fixture.ts";
import { FILES, filesPanel, listed, openRow, row } from "./files-helpers.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;

/** What the element draws for focus: its outline and its shadow, as computed. */
const ring = (element: Locator) =>
  element.evaluate((node) => {
    const style = getComputedStyle(node);
    return {
      outline: style.outlineStyle,
      shadow: style.boxShadow,
      radius: style.borderTopLeftRadius,
      visible: node.matches(":focus-visible"),
    };
  });

/** The Library with the PDFs a task changed, on the engine (as library-pdf-open has it). */
const COVERS = `scene=main&${OTTO_DISK}&panel=open&tab=files&files=covers&wifi=off`;
const coverRow = (page: Page, name: string) =>
  page.getByRole("button", { name: new RegExp(`^${name.replace(".", "\\.")},`) });

/** The preview of the file open in the Files tab. */
const preview = (page: Page) => filesPanel(page).locator(".reader-body");

test.describe("opening a file in the Library", () => {
  test.use(contextFor(WIDE, "dark"));

  test("from the list by pointer: the preview has focus with no ring, never the file's name", async ({
    page,
  }) => {
    await openFixture(page, `${FILES}&files=loaded`);
    await openRow(page, "disk-2026-11-16.md");
    await expect(preview(page)).toBeFocused();
    // A region named by the file's name in the head.
    await expect(preview(page)).toHaveRole("region");
    await expect(preview(page)).toHaveAccessibleName("disk-2026-11-16.md");
    const heading = filesPanel(page).getByRole("heading", { name: "disk-2026-11-16.md" });
    expect(await preview(page).getAttribute("aria-labelledby")).toBe(
      await heading.getAttribute("id"),
    );
    const name = filesPanel(page).getByRole("heading", { name: "disk-2026-11-16.md" });
    await expect(name).not.toBeFocused();
    const drawn = await ring(preview(page));
    expect(drawn).toMatchObject({ visible: false, outline: "none", shadow: "none" });
    expect(await ring(name)).toMatchObject({ outline: "none", shadow: "none" });
    // Closing it still gives focus back to the row it opened from.
    await page.getByRole("button", { name: "Back to this task's files" }).click();
    await expect(row(page, "disk-2026-11-16.md")).toBeFocused();
  });

  /** Opens the file by key with its read held, and the Files pane holding focus while it waits. */
  async function openHeld(page: Page) {
    await openFixture(page, `${FILES}&files=loaded`);
    await listed(page);
    await page.evaluate(() => ((globalThis as { fileReadsHeld?: boolean }).fileReadsHeld = true));
    await row(page, "disk-2026-11-16.md").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("file-reader").locator('[aria-busy="true"]')).toBeVisible();
    await expect(page.getByTestId("files")).toBeFocused();
  }
  const release = (page: Page) =>
    page.evaluate(() => ((globalThis as { fileReadsHeld?: boolean }).fileReadsHeld = false));

  test("a file held loading, with no key pressed: the preview takes focus once it is drawn", async ({
    page,
  }) => {
    await openHeld(page);
    await release(page);
    await expect(preview(page)).toBeFocused();
  });

  test("a file held loading, with Tab pressed to Back: Back keeps focus once the preview is drawn", async ({
    page,
  }) => {
    await openHeld(page);
    await page.keyboard.press("Tab");
    const back = page.getByRole("button", { name: "Back to this task's files" });
    await expect(back).toBeFocused();
    await release(page);
    await expect(preview(page)).toBeVisible();
    await expect(page.getByTestId("file-reader").locator('[aria-busy="true"]')).toHaveCount(0);
    await expect(back).toBeFocused();
  });

  test("a file held loading, with Shift+Tab pressed to the Library tab: the tab keeps focus once the preview is drawn", async ({
    page,
  }) => {
    await openHeld(page);
    await page.keyboard.press("Shift+Tab");
    const tab = page.getByRole("tab", { name: "Library" });
    await expect(tab).toBeFocused();
    await release(page);
    await expect(preview(page)).toBeVisible();
    await expect(page.getByTestId("file-reader").locator('[aria-busy="true"]')).toHaveCount(0);
    await expect(tab).toBeFocused();
  });

  /** Whether the focused preview shows the keyboard ring. */
  const ringShown = (page: Page) =>
    preview(page).evaluate((node) => node.matches(":focus-visible"));

  test("a keyboard open shows the preview's ring", async ({ page }) => {
    await openFixture(page, `${FILES}&files=loaded`);
    await listed(page);
    await row(page, "disk-2026-11-16.md").focus();
    await page.keyboard.press("Enter");
    await expect(preview(page)).toBeFocused();
    expect(await ringShown(page)).toBe(true);
  });

  test("a click after Enter and Escape on the same row opens with no ring", async ({ page }) => {
    await openFixture(page, `${FILES}&files=loaded`);
    await listed(page);
    await row(page, "disk-2026-11-16.md").focus();
    await page.keyboard.press("Enter");
    await expect(preview(page)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(row(page, "disk-2026-11-16.md")).toBeFocused();
    await row(page, "disk-2026-11-16.md").click();
    await expect(preview(page)).toBeFocused();
    expect(await ringShown(page)).toBe(false);
  });

  test("a click after Shift+Tab and Tab back to the row opens with no ring", async ({ page }) => {
    await openFixture(page, `${FILES}&files=loaded`);
    await listed(page);
    await row(page, "disk-2026-11-16.md").focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(row(page, "disk-2026-11-16.md")).toBeFocused();
    await row(page, "disk-2026-11-16.md").click();
    await expect(preview(page)).toBeFocused();
    expect(await ringShown(page)).toBe(false);
  });

  test("from the list by key: the preview has focus, and Escape goes back to the row", async ({
    page,
  }) => {
    await openFixture(page, `${FILES}&files=loaded`);
    await listed(page);
    await row(page, "disk-2026-11-16.md").focus();
    await page.keyboard.press("Enter");
    await expect(preview(page)).toBeFocused();
    await expect(
      filesPanel(page).getByRole("heading", { name: "disk-2026-11-16.md" }),
    ).not.toBeFocused();
    await page.keyboard.press("Escape");
    await expect(row(page, "disk-2026-11-16.md")).toBeFocused();
  });

  test("from a file in the chat: the preview has focus, never the file's name", async ({
    page,
  }) => {
    await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed`);
    const opener = page
      .getByTestId("bot-file")
      .filter({ has: page.getByText("disk-report.md", { exact: true }) })
      .locator(".bot-file-open");
    await opener.scrollIntoViewIfNeeded();
    await opener.click();
    const handed = page.getByTestId("artifact-reader");
    await expect(handed).toHaveAttribute("data-state", "content");
    await expect(handed.locator(".reader-body")).toBeFocused();
    await expect(handed.getByRole("heading", { name: "disk-report.md" })).not.toBeFocused();
    // Its head is tight (2px between Back and the name): Back still takes a press on its edge.
    const back = handed.locator(".files-head > .icon-button").first();
    const edge = (await back.boundingBox())!;
    const over = await page.evaluate(
      ([x, y]) => document.elementFromPoint(x!, y!)?.closest(".files-head > .icon-button") !== null,
      [edge.x + edge.width - 1, edge.y + edge.height / 2],
    );
    expect(over).toBe(true);
  });

  test("from a step's Open in the Work pane: the preview has focus, never the file's name", async ({
    page,
  }) => {
    await openFixture(
      page,
      `scene=main&${OTTO_DISK}&panel=closed&tab=details&files=loaded&commands=show`,
    );
    await openRunActions(page);
    await page.locator('.transcript details[data-fold][data-first="c8"] > summary').click();
    const step = page.locator('.transcript [data-call="c6"]');
    await step.locator(":scope > summary").click();
    await step.getByRole("button", { name: "Open disk-2026-11-16.md in the Work pane" }).click();
    const reader = page.getByTestId("file-reader");
    await expect(reader.locator(".reader-body")).toBeFocused();
    await expect(reader.getByRole("heading", { name: "disk-2026-11-16.md" })).not.toBeFocused();
  });

  test("a file that ends with nothing to show gives focus to Back, never its name", async ({
    page,
  }) => {
    await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed&commands=show`);
    await openRunActions(page);
    const step = page.locator('.transcript [data-call="call_write_1"]');
    await step.locator(":scope > summary").click();
    await step.getByRole("button", { name: "Open reviews-draft.pdf in the Work pane" }).click();
    const reader = page.getByTestId("file-reader");
    await expect(reader.getByRole("button", { name: "Back to this task's files" })).toBeFocused();
    await expect(reader.locator(".reader-body")).toHaveCount(0);
    await expect(reader.getByRole("heading", { name: "reviews-draft.pdf" })).not.toBeFocused();
  });

  test("a name the keyboard reaches has the text fields' rounded ring, never a square outline", async ({
    page,
  }) => {
    await openFixture(page, `${FILES}&files=kinds`);
    await listed(page);
    const workspace = filesPanel(page).getByRole("button", {
      name: "Otto's workspace, all files, by folder",
    });
    await workspace.focus();
    await page.keyboard.press("Enter");
    const folder = filesPanel(page).locator('[data-row="folder:data"]');
    await folder.focus();
    await page.keyboard.press("Enter");
    const name = filesPanel(page).getByRole("heading", { name: "data" });
    await expect(name).toBeFocused();
    const drawn = await ring(name);
    expect(drawn.visible).toBe(true);
    expect(drawn.outline).toBe("none");
    // Two rings: the page's colour, then the accent, as `.input` draws them.
    expect(drawn.shadow).toMatch(/^rgb.*0px 0px 0px 2px, rgb.*0px 0px 0px 4px$/);
    expect(parseFloat(drawn.radius)).toBeGreaterThan(100);
    // The same on a page's field: the text fields' ring is the one it matches.
    const field = await page.evaluate(() => {
      const input = Object.assign(document.createElement("input"), { className: "input" });
      document.body.append(input);
      input.focus();
      const shadow = getComputedStyle(input).boxShadow;
      input.remove();
      return shadow;
    });
    expect(drawn.shadow).toBe(field);
    // Room around the words, the words where they were, and the whole ring inside the head.
    const room = await name.evaluate((node) => {
      const style = getComputedStyle(node);
      const head = node.parentElement!.getBoundingClientRect();
      const box = node.getBoundingClientRect();
      const back = node.parentElement!.querySelector(".icon-button")!.getBoundingClientRect();
      return {
        padding: style.paddingLeft,
        margin: style.marginLeft,
        ringLeft: box.left - 4,
        ringRight: box.right + 4,
        headLeft: head.left,
        headRight: head.right,
        backRight: back.right,
      };
    });
    expect(room).toMatchObject({ padding: "6px", margin: "-6px" });
    expect(room.ringLeft).toBeGreaterThanOrEqual(room.headLeft);
    expect(room.ringRight).toBeLessThanOrEqual(room.headRight);
    expect(room.ringLeft).toBeGreaterThan(room.backRight - 6);
    // Back keeps every press, its edge beside the name included.
    const back = filesPanel(page).locator(".files-head > .icon-button").first();
    const edge = (await back.boundingBox())!;
    const hit = await page.evaluate(
      ([x, y]) => document.elementFromPoint(x!, y!)?.closest(".icon-button") !== null,
      [edge.x + edge.width - 1, edge.y + edge.height / 2],
    );
    expect(hit).toBe(true);
  });

  test("under forced colours, a name the keyboard reaches has a visible outline", async ({
    page,
  }) => {
    await page.emulateMedia({ forcedColors: "active" });
    await openFixture(page, `${FILES}&files=kinds`);
    await listed(page);
    await filesPanel(page)
      .getByRole("button", { name: "Otto's workspace, all files, by folder" })
      .focus();
    await page.keyboard.press("Enter");
    await filesPanel(page).locator('[data-row="folder:data"]').focus();
    await page.keyboard.press("Enter");
    const name = filesPanel(page).getByRole("heading", { name: "data" });
    await expect(name).toBeFocused();
    const drawn = await ring(name);
    expect(drawn.visible).toBe(true);
    expect(drawn.outline).not.toBe("none");
  });

  test("a file that fails after its preview took focus gives focus to Back, and Ctrl+[ closes it", async ({
    page,
  }) => {
    await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed`);
    const opener = page
      .getByTestId("bot-file")
      .filter({ has: page.getByText("voice-note.wav", { exact: true }) })
      .locator(".bot-file-open");
    await opener.click();
    const handed = page.getByTestId("artifact-reader");
    await expect(handed.getByTestId("artifact-cannot")).toBeVisible();
    const back = handed.locator(".files-head > .icon-button").first();
    await expect(back).toBeFocused();
    await page.keyboard.press("Control+BracketLeft");
    await expect(handed).toHaveCount(0);
  });

  test("a file that fails after the person moved focus leaves focus where they put it", async ({
    page,
  }) => {
    await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed`);
    const opener = page
      .getByTestId("bot-file")
      .filter({ has: page.getByText("voice-note.wav", { exact: true }) })
      .locator(".bot-file-open");
    await opener.click();
    const tab = page.getByRole("tab", { name: "Library" });
    await tab.focus();
    const handed = page.getByTestId("artifact-reader");
    await expect(handed.getByTestId("artifact-cannot")).toBeVisible();
    await expect(tab).toBeFocused();
  });

  test("a workspace PDF that fails after its preview took focus gives focus to Back, and Ctrl+[ closes it", async ({
    page,
  }) => {
    await openFixture(page, `${COVERS}`);
    await coverRow(page, "draft.pdf").click();
    const reader = page.getByTestId("file-reader");
    await expect(reader.getByTestId("reader-cannot")).toBeVisible();
    const back = reader.locator(".files-head > .icon-button").first();
    await expect(back).toBeFocused();
    await page.keyboard.press("Control+BracketLeft");
    await expect(reader).toHaveCount(0);
  });

  test("a workspace PDF that fails after the person moved focus leaves it where they put it", async ({
    page,
  }) => {
    await openFixture(page, `${COVERS}`);
    await coverRow(page, "draft.pdf").click();
    const tab = page.getByRole("tab", { name: "Library" });
    await tab.focus();
    await expect(page.getByTestId("file-reader").getByTestId("reader-cannot")).toBeVisible();
    await expect(tab).toBeFocused();
  });

  test("a workspace PDF that draws keeps its preview's focus, and one with nothing to show gives it to Back", async ({
    page,
  }) => {
    await openFixture(page, `${COVERS}`);
    await coverRow(page, "quarterly.pdf").click();
    const reader = page.getByTestId("file-reader");
    await expect(reader.locator(".pdf-page[data-drawn]")).toHaveCount(1, { timeout: 20_000 });
    await expect(reader.locator(".reader-body")).toBeFocused();
    await reader.getByRole("button", { name: /^Back/ }).click();
    await coverRow(page, "scan.pdf").click();
    await expect(reader.getByTestId("reader-cannot")).toBeVisible();
    await expect(reader.locator(".files-head > .icon-button").first()).toBeFocused();
  });

  test("a file in the chat opened with Enter, the Work pane closed, shows the preview's ring", async ({
    page,
  }) => {
    await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed`);
    const opener = page
      .getByTestId("bot-file")
      .filter({ has: page.getByText("disk-report.md", { exact: true }) })
      .locator(".bot-file-open");
    await opener.focus();
    await page.keyboard.press("Enter");
    const body = page.getByTestId("artifact-reader").locator(".reader-body");
    await expect(body).toBeFocused();
    expect(await body.evaluate((node) => node.matches(":focus-visible"))).toBe(true);
  });

  test("a step's Open in the Work pane pressed with Enter, the Work pane closed, shows the preview's ring", async ({
    page,
  }) => {
    await openFixture(
      page,
      `scene=main&${OTTO_DISK}&panel=closed&tab=details&files=loaded&commands=show`,
    );
    await openRunActions(page);
    await page.locator('.transcript details[data-fold][data-first="c8"] > summary').click();
    const step = page.locator('.transcript [data-call="c6"]');
    await step.locator(":scope > summary").click();
    await step.getByRole("button", { name: "Open disk-2026-11-16.md in the Work pane" }).focus();
    await page.keyboard.press("Enter");
    const body = page.getByTestId("file-reader").locator(".reader-body");
    await expect(body).toBeFocused();
    expect(await body.evaluate((node) => node.matches(":focus-visible"))).toBe(true);
  });

  /** Shift+Tab then Tab back to `opener`, with the Work pane still closed and Files not drawn. */
  async function keyboardBackTo(page: Page, opener: Locator) {
    await opener.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(opener).toBeFocused();
    expect(await opener.evaluate((node) => node.matches(":focus-visible"))).toBe(true);
    await expect(page.getByTestId("files")).toHaveCount(0);
  }

  test("a file in the chat clicked after Shift+Tab and Tab back to it, the Work pane closed, opens with no ring", async ({
    page,
  }) => {
    await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed`);
    const opener = page
      .getByTestId("bot-file")
      .filter({ has: page.getByText("disk-report.md", { exact: true }) })
      .locator(".bot-file-open");
    await keyboardBackTo(page, opener);
    await opener.click();
    const body = page.getByTestId("artifact-reader").locator(".reader-body");
    await expect(body).toBeFocused();
    expect(await body.evaluate((node) => node.matches(":focus-visible"))).toBe(false);
  });

  test("a step's Open in the Work pane clicked after Shift+Tab and Tab back to it, the Work pane closed, opens with no ring", async ({
    page,
  }) => {
    await openFixture(
      page,
      `scene=main&${OTTO_DISK}&panel=closed&tab=details&files=loaded&commands=show`,
    );
    await openRunActions(page);
    await page.locator('.transcript details[data-fold][data-first="c8"] > summary').click();
    const step = page.locator('.transcript [data-call="c6"]');
    await step.locator(":scope > summary").click();
    const opener = step.getByRole("button", { name: "Open disk-2026-11-16.md in the Work pane" });
    await keyboardBackTo(page, opener);
    await opener.click();
    const body = page.getByTestId("file-reader").locator(".reader-body");
    await expect(body).toBeFocused();
    expect(await body.evaluate((node) => node.matches(":focus-visible"))).toBe(false);
  });
});
