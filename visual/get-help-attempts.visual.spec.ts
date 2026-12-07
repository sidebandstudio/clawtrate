// How the last attempt to connect failed, and the recent attempts (#1756, docs/parity.md F-688), in
// the fixture mode: Get help over a gateway whose address nothing listens at, with the recent
// attempts unfolded. Dark, at 1440 and phone width. Every name and address here is made up.
import { test } from "@playwright/test";
import { contextFor, expect, openFixture, settle, showList, SIZES } from "./fixture.ts";

const SHOWN = SIZES.filter((size) => size.name === "1440" || size.phone === true);

for (const size of SHOWN) {
  test.describe(`dark ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-688: Get help says nothing is listening, with the recent attempts unfolded", async ({
      page,
    }) => {
      await openFixture(page, "scene=help-attempts", "dark");
      await showList(page);
      await page
        .getByRole("button", { name: /Open the gateway menu\.$/ })
        .last()
        .click();
      await page.getByRole("menuitem", { name: "Get help…" }).click();
      const panel = page.getByTestId("get-help-panel");
      await expect(panel.getByTestId("help-connection")).toContainText(
        "Nothing is listening at your gateway's address.",
      );
      const attempts = panel.getByTestId("help-attempts");
      await attempts.getByText("Recent attempts to connect").click();
      await expect(attempts).toContainText("Opening the connection · ECONNREFUSED · close 1006");
      await expect(
        attempts.getByRole("listitem").filter({ hasText: "PAIRING_REJECTED" }),
      ).toContainText("Refused by the gateway");
      await expect(attempts).toContainText("Asked to connect · AUTH_DEVICE_TOKEN_MISMATCH");
      await attempts.scrollIntoViewIfNeeded();
      await settle(page);
      await expect(page).toHaveScreenshot(`get-help-attempts-dark-${size.name}.png`);
    });
  });
}
