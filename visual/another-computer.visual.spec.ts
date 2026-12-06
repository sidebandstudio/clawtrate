// #1881: until reaching another computer over SSH is built, Another computer opens the address
// form, and the token's info tip says where a shared token is kept. In dark and light, at 1440 px
// and the phone.
import { test } from "@playwright/test";
import { contextFor, expect, openFixture, settle, SIZES, THEMES } from "./fixture.ts";

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  for (const theme of [...THEMES].reverse()) {
    test.describe(`${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("F-493: Another computer opens the address form, with the token's info tip open", async ({
        page,
      }) => {
        await openFixture(page, "setup=first", theme);
        await page.getByRole("button", { name: /Another computer/ }).click();
        await expect(page.getByPlaceholder("Gateway address")).toBeFocused();
        await page.getByRole("button", { name: "About the gateway token" }).click();
        const tip = page.locator("#connect-token-info");
        await expect(tip).toBeVisible();
        await expect(tip).toHaveText(/^If you configured a shared token, /);
        await settle(page);
        await expect(page).toHaveScreenshot(`another-computer-token-${theme}-${size.name}.png`);
      });
    });
  }
}
