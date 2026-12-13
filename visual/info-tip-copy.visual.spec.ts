// F-002: a keyboard copy from the card behind an "i", whose clipboard refuses only after Escape
// has put the card away. The copy falls back to a selection in a helper, which takes focus and
// gives it back to the "i"; that is no new arrival, so the card stays away. The test decides when
// the clipboard refuses, so the order is the same on every run. At 1440 px and the phone.
import { test } from "@playwright/test";
import { contextFor, expect, openFixture, SIZES } from "./fixture.ts";

type Refusing = { refuseCopy: () => void; helperFocused: boolean };

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  test.describe(size.name, () => {
    test.use(contextFor(size, "dark"));

    test("F-002: a copy that falls back after Escape leaves the card behind the i put away", async ({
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
      await openFixture(page, "scene=connect-full", "dark");
      await page
        .getByPlaceholder("Gateway address")
        .fill("ws://openclaw-box.tail1234.ts.net:18789");
      const about = page.getByRole("button", { name: "About read access" });
      const way = page.getByTestId("tailscale-way");
      await about.focus();
      await expect(way).toBeVisible();
      await page.keyboard.press("Tab");
      await expect(way.getByRole("button", { name: "Copy command" })).toBeFocused();
      await page.keyboard.press("Enter");
      await page.keyboard.press("Escape");
      await expect(way).toBeHidden();
      await expect(about).toBeFocused();

      // Now the clipboard refuses, and the copy falls back through the helper.
      await page.evaluate(() => (window as unknown as Refusing).refuseCopy());
      await expect(way.getByRole("button", { name: "Copied", includeHidden: true })).toHaveCount(1);
      expect(await page.evaluate(() => (window as unknown as Refusing).helperFocused)).toBe(true);
      await expect(about).toBeFocused();
      await expect(about).toHaveAttribute("aria-expanded", "false");
      await expect(way).toBeHidden();

      // Leaving the "i" and coming back to it by keyboard opens the card again.
      await page.keyboard.press("Shift+Tab");
      await expect(about).not.toBeFocused();
      await page.keyboard.press("Tab");
      await expect(about).toBeFocused();
      await expect(way).toBeVisible();
      await expect(about).toHaveAttribute("aria-expanded", "true");
    });
  });
}
