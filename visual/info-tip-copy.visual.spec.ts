// F-613: a keyboard copy refused only after Escape put away the card behind an "i" falls back to
// a selection in a helper, which takes focus from the "i" and gives it back; that is no new
// arrival, so the card stays away. On the engine, in the reader's head: the file's Copy, then its
// "i". The test decides when the clipboard refuses, so the order is the same on every run. At
// 1440 px and the phone, where Copy is under More actions.
import { test } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

type Refusing = { refuseCopy: () => void; helperFocused: boolean };

const FILE = "water_beds.py";

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  test.describe(size.name, () => {
    test.use(contextFor(size, "dark"));

    test("F-613: a copy that falls back after Escape leaves the card behind the i put away", async ({
      page,
    }) => {
      await page.addInitScript(() => {
        const self = window as unknown as Refusing;
        self.helperFocused = false;
        navigator.clipboard.writeText = () =>
          new Promise((_, reject) => {
            self.refuseCopy = () => reject(new DOMException("Refused", "NotAllowedError"));
          });
        document.addEventListener("focusin", (event) => {
          if (event.target instanceof HTMLTextAreaElement && event.target.readOnly)
            self.helperFocused = true;
        });
      });
      await openFixture(page, `scene=artifact-outline&${OTTO_DISK}&panel=closed&engine=on`, "dark");
      const opener = page
        .getByTestId("bot-file")
        .filter({ has: page.getByText(FILE, { exact: true }) })
        .locator(".bot-file-open");
      await opener.scrollIntoViewIfNeeded();
      await opener.click();
      const reader = page.getByTestId("artifact-reader");
      await expect(reader).toHaveAttribute("data-body", "code");

      // Copy by keyboard: its button at 1440 px, its item under More actions on the phone.
      if (size.phone) {
        await reader.getByRole("button", { name: "More actions" }).focus();
        await page.keyboard.press("Enter");
        await page.getByRole("menuitem", { name: "Copy text" }).focus();
      } else {
        await reader.getByRole("button", { name: `Copy the text of ${FILE}` }).focus();
      }
      await page.keyboard.press("Enter");

      // Then the "i": its card opens on focus, and Escape puts it away.
      const about = reader.getByRole("button", { name: `About ${FILE}` });
      const card = page.locator(`[id="${await about.getAttribute("aria-controls")}"]`);
      await about.focus();
      await expect(card).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(card).toBeHidden();
      await expect(about).toBeFocused();

      // Now the clipboard refuses, and the copy falls back through the helper.
      expect(await page.evaluate(() => (window as unknown as Refusing).helperFocused)).toBe(false);
      await page.evaluate(() => (window as unknown as Refusing).refuseCopy());
      await expect
        .poll(() => page.evaluate(() => (window as unknown as Refusing).helperFocused))
        .toBe(true);
      await expect(about).toBeFocused();
      await expect(about).toHaveAttribute("aria-expanded", "false");
      await expect(card).toBeHidden();

      // Leaving the "i" and coming back to it by keyboard opens the card again.
      await page.keyboard.press("Shift+Tab");
      await expect(about).not.toBeFocused();
      await page.keyboard.press("Tab");
      await expect(about).toBeFocused();
      await expect(card).toBeVisible();
      await expect(about).toHaveAttribute("aria-expanded", "true");
    });
  });
}
