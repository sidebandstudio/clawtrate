// Choosing Edit > Find from the desktop menu should do what the shortcut does
// in the pane where the person opened the menu.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

test.use(contextFor(SIZES.find((size) => size.name === "1440")!));

async function chooseFind(page: Page, pointer: boolean) {
  // The brand opens the Windows menu.
  if (pointer)
    await page
      .getByTestId("titlebar")
      .getByRole("button", { name: /^Clawtrate\b/ })
      .click();
  else await page.keyboard.press("F10");
  await page.evaluate(() => {
    const host = window as unknown as {
      windowMenus: { keyboard: boolean }[];
      windowMenuShortcut: (shortcut: KeyboardEventInit) => void;
    };
    if (!host.windowMenus.pop()) throw new Error("Menu did not open");
    host.windowMenuShortcut({ key: "f", code: "KeyF", ctrlKey: true, metaKey: false });
  });
}

for (const whole of [false, true]) {
  for (const pointer of [false, true]) {
    test(`#312: Windows Edit Find from ${pointer ? "a click" : "F10"} searches the file in ${whole ? "the whole window" : "Work"}`, async ({
      page,
    }) => {
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "platform", { value: "Win32" });
      });
      await openFixture(page, `scene=artifact-read&${OTTO_DISK}&panel=closed&host=windows`, "dark");
      await page
        .getByTestId("bot-file")
        .filter({ has: page.getByText("trail_stats.py", { exact: true }) })
        .locator(".bot-file-open")
        .click();
      const reader = page.getByTestId("artifact-reader");
      await expect(reader).toHaveAttribute("data-state", "content");
      if (whole) {
        await reader.getByRole("button", { name: "Show in the whole window" }).click();
        await expect(page.locator(".shell")).toHaveAttribute("data-wide", "true");
      }
      const body = reader.locator(".reader-body");
      const conversation = page.getByRole("textbox", { name: "Find in conversation" });
      await body.focus();
      await chooseFind(page, pointer);
      const field = reader.getByRole("textbox", { name: "Find in this file" });
      await expect(field).toBeFocused();
      await expect(conversation).toHaveCount(0);
      await field.fill("legs");
      await expect(reader.getByTestId("reader-find").getByRole("status")).toHaveText(/^1 of \d+$/);
      await page.keyboard.press("Escape");
      await expect(body).toBeFocused();
      if (!whole) {
        await page.locator(".transcript").focus();
        await chooseFind(page, pointer);
        await expect(conversation).toBeFocused();
        await expect(field).toHaveCount(0);
      }
    });
  }
}
