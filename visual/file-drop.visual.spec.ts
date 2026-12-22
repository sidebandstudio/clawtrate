// A file dragged over an open conversation, in the fixture mode (parity F-074, #2955): one target
// over the whole conversation while it is held there, that stays as it moves between the
// transcript's own elements and goes when it leaves, on Escape or on a drop; a drop attaches it
// to the message through the composer's own checks and sends nothing; dragged words or a link are
// left to the page as before.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const TRANSCRIPT = "[data-testid=transcript]";
const target = (page: Page) => page.getByTestId("file-drop");
const chips = (page: Page) => page.locator(".attachments .chip");

const open = async (page: Page) => {
  await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`);
  // Every message the composer asks to send, counted.
  await page.evaluate(() => {
    const w = window as unknown as {
      clawtrateFixture: { invoke: (command: unknown) => Promise<unknown> };
      sends: number;
    };
    w.sends = 0;
    const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
    w.clawtrateFixture.invoke = (command) => {
      if ((command as { type: string }).type === "sendMessage") w.sends++;
      return invoke(command);
    };
  });
};
const sends = (page: Page) => page.evaluate(() => (window as unknown as { sends: number }).sends);

/** Files made here, of nothing real, held as a drag from the desktop holds them. */
const holdFiles = (page: Page, files: { name: string; type: string; bytes: number }[]) =>
  page.evaluate((files) => {
    const transfer = new DataTransfer();
    for (const file of files)
      transfer.items.add(new File([new Uint8Array(file.bytes)], file.name, { type: file.type }));
    (window as unknown as { held: DataTransfer }).held = transfer;
  }, files);
/** A link held as a drag from a browser holds it: words, no file. */
const holdLink = (page: Page) =>
  page.evaluate(() => {
    const transfer = new DataTransfer();
    transfer.setData("text/uri-list", "https://example.invalid/notes");
    transfer.setData("text/plain", "https://example.invalid/notes");
    (window as unknown as { held: DataTransfer }).held = transfer;
  });
/** One drag event on the first element `at` matches; true when the page left it to the browser. */
const fire = (page: Page, name: string, at: string, to: string | null = null) =>
  page.evaluate(
    ([name, at, to]) =>
      document.querySelector(at)!.dispatchEvent(
        new DragEvent(name, {
          bubbles: true,
          cancelable: true,
          dataTransfer: (window as unknown as { held: DataTransfer }).held,
          relatedTarget: to ? document.querySelector(to) : null,
        }),
      ),
    [name, at, to] as const,
  );
const hover = async (page: Page, at = TRANSCRIPT) => {
  await fire(page, "dragenter", at);
  return fire(page, "dragover", at);
};

test.describe("a file dragged over the conversation", () => {
  test.use(contextFor(WIDE));

  test("F-074: a file held over the transcript shows one target that names the bot, and a drop attaches it without sending", async ({
    page,
  }) => {
    await open(page);
    await holdFiles(page, [{ name: "notes.txt", type: "text/plain", bytes: 2048 }]);
    expect(await hover(page), "the conversation takes the file").toBe(false);
    await expect(target(page)).toHaveCount(1);
    await expect(target(page)).toHaveText("Drop to attach to your message to Otto");
    expect(await fire(page, "drop", TRANSCRIPT)).toBe(false);
    await expect(target(page)).toHaveCount(0);
    await expect(chips(page)).toHaveCount(1);
    await expect(chips(page).locator("b")).toHaveText("notes.txt");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    expect(await sends(page)).toBe(0);
  });

  test("F-074: moving between the transcript's own elements keeps the target; leaving the conversation or Escape ends it", async ({
    page,
  }) => {
    await open(page);
    await holdFiles(page, [{ name: "notes.txt", type: "text/plain", bytes: 2048 }]);
    const inside = `${TRANSCRIPT} p`;
    await hover(page);
    // Into a child: the child's enter comes first, then the transcript's leave, to the child.
    await fire(page, "dragenter", inside);
    await fire(page, "dragleave", TRANSCRIPT, inside);
    await fire(page, "dragover", inside);
    await expect(target(page)).toBeVisible();
    // Out to the page around the conversation.
    await fire(page, "dragleave", inside, "body");
    await expect(target(page)).toHaveCount(0);
    // Out of the window: a leave to nowhere.
    await hover(page);
    await fire(page, "dragleave", TRANSCRIPT, null);
    await expect(target(page)).toHaveCount(0);
    await hover(page);
    // Escape is heard only once the target is drawn, as a person sees it before pressing.
    await expect(target(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(target(page)).toHaveCount(0);
    await expect(chips(page)).toHaveCount(0);
  });

  test("F-074: a file dropped on the field is attached once, as before", async ({ page }) => {
    await open(page);
    await holdFiles(page, [{ name: "notes.txt", type: "text/plain", bytes: 2048 }]);
    await hover(page, ".composer-box");
    await fire(page, "drop", ".composer-box");
    await expect(chips(page)).toHaveCount(1);
    expect(await sends(page)).toBe(0);
  });

  test("F-074: a file too large to send says so on its chip, in the same words as one chosen with +", async ({
    page,
  }) => {
    await open(page);
    const large = { name: "large.bin", type: "application/octet-stream", bytes: 33 * 1024 * 1024 };
    await holdFiles(page, [large]);
    await hover(page);
    await fire(page, "drop", TRANSCRIPT);
    const dropped = chips(page).filter({ hasText: "large.bin" });
    await expect(dropped).toHaveAttribute("data-tone", "danger");
    const said = await dropped.locator("span").textContent();
    expect(said).toContain("can be up to");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
    await dropped.getByRole("button").click();
    await expect(chips(page)).toHaveCount(0);
    await page.locator('.composer input[type="file"]').setInputFiles({
      name: large.name,
      mimeType: large.type,
      buffer: Buffer.alloc(large.bytes),
    });
    await expect(chips(page).locator("span")).toHaveText(said!);
    expect(await sends(page)).toBe(0);
  });

  test("F-074: a dragged link shows no target, and its drop is left to the page", async ({
    page,
  }) => {
    await open(page);
    await holdLink(page);
    expect(await hover(page), "the conversation leaves words to the page").toBe(true);
    await expect(target(page)).toHaveCount(0);
    expect(await fire(page, "drop", TRANSCRIPT)).toBe(true);
    await expect(chips(page)).toHaveCount(0);
  });
});

for (const size of [WIDE, PHONE]) {
  test.describe(`a file held over the conversation ${size.name}`, () => {
    test.use(contextFor(size));

    test("F-074: matches its baseline", async ({ page }) => {
      await open(page);
      await holdFiles(page, [{ name: "notes.txt", type: "text/plain", bytes: 2048 }]);
      await hover(page);
      await expect(target(page)).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`file-drop-dark-${size.name}.png`);
    });
  });
}
