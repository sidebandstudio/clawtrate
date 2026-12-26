import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, pressRowSettled, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const partial = "Couldn't copy. Only the preview is selected. Save to get the whole file.";
const reader = (page: Page) => page.getByTestId("artifact-reader");

async function openFile(page: Page, name: string) {
  await page.evaluate(() => {
    Clipboard.prototype.writeText = () =>
      Promise.reject(new DOMException("Denied", "NotAllowedError"));
    const exec = document.execCommand.bind(document);
    document.execCommand = (command, showUI, value) =>
      command !== "copy" && exec(command, showUI, value);
  });
  await pressRowSettled(
    page
      .getByTestId("bot-file")
      .filter({ has: page.getByText(name, { exact: true }) })
      .locator(".bot-file-open"),
  );
  await expect(reader(page).locator(".code-line")).toHaveCount(5_000);
}

async function copy(page: Page, message: string) {
  const button = reader(page).getByRole("button", { name: /^Copy the text of / });
  if (await button.isVisible()) await button.click();
  else {
    await reader(page).getByTestId("reader-more").click();
    await page.getByRole("menuitem", { name: "Copy text" }).click();
  }
  await expect(reader(page).getByRole("status")).toHaveText(message);
  await expect(page.getByTestId("work-announcer")).toHaveText(message);
  expect(await page.evaluate(() => window.getSelection()?.isCollapsed)).toBe(false);
}

for (const size of [WIDE, PHONE]) {
  test.describe(`manual copy at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#1411: when Copy fails on a long file, the reader says only the preview is selected", async ({
      page,
    }) => {
      await openFixture(page, `scene=artifact-limits&${OTTO_DISK}&panel=closed`, "dark");
      await openFile(page, "field-log.txt");
      await copy(page, partial);
      await expect(reader(page).getByRole("status")).toHaveScreenshot(
        `artifact-copy-cut-dark-${size.name}.png`,
      );
    });
  });
}

test.describe("manual copy of JSON", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#1411: Copy warns about a cut formatted preview but selects the complete source", async ({
    page,
  }) => {
    await openFixture(page, `scene=artifact-kinds&${OTTO_DISK}&panel=closed`, "dark");
    // One line in Source, over 5,000 lines when formatted.
    const source = JSON.stringify(Array.from({ length: 5_100 }, (_, index) => index));
    await page.evaluate((text) => {
      type Bridge = { invoke: (command: { type: string }) => Promise<unknown> };
      const bridge = (window as unknown as { clawtrateFixture: Bridge }).clawtrateFixture;
      const invoke = bridge.invoke;
      bridge.invoke = (command) =>
        command.type === "readChatFile"
          ? Promise.resolve({
              status: "content",
              mimeType: "application/json",
              bytes: text.length,
              transfer: { id: null, chunks: 1, data: btoa(text) },
            })
          : invoke(command);
    }, source);
    await openFile(page, "plan.json");
    await copy(page, partial);
    await reader(page).getByRole("tab", { name: "Source" }).click();
    await expect(reader(page).locator(".code-line")).toHaveCount(1);
    await copy(page, "Couldn't copy. The text is selected.");
    expect(await page.evaluate(() => window.getSelection()?.toString())).toContain(source);
  });
});
