// The Main Bot makes a bot with the person (#1444, F-628) in the fixture mode: its conversation
// after the request, "Made Wren" with Open and Undo; Open lands on Wren's conversation, which
// hasn't been asked to set itself up yet; Undo removes Wren; Undo isn't offered once Wren was
// written to; and the line when no bot was made.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;
const JUNIPER =
  "scene=main&access=admin&bot=clawtrate-main-bot&task=agent:clawtrate-main-bot:main&panel=closed";
const line = (page: Page) => page.getByTestId("new-bot-line");

for (const size of [WIDE, PHONE]) {
  test.describe(`the Main Bot makes a bot, ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-628: Made Wren, with Open and Undo", async ({ page }) => {
      await openFixture(page, `${JUNIPER}&newbot=made`, "dark");
      await expect(line(page)).toContainText("Made Wren");
      await expect(line(page).getByRole("button", { name: "Open" })).toBeVisible();
      await expect(line(page).getByRole("button", { name: "Undo" })).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`main-bot-made-dark-${size.name}.png`);
      await line(page).getByRole("button", { name: "Open" }).click();
      await expect(
        page.getByRole("heading", { name: "Wren hasn't been asked to set itself up yet." }),
      ).toBeVisible();
      await expect(page.getByRole("button", { name: "Ask Wren to set up" })).toBeVisible();
    });

    test("F-628: Undo removes Wren, and isn't offered once Wren was written to", async ({
      page,
    }) => {
      await openFixture(page, `${JUNIPER}&newbot=made`, "dark");
      await line(page).getByRole("button", { name: "Undo" }).click();
      await expect(line(page)).toContainText("Wren was removed.");
      await expect(line(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
      await openFixture(page, `${JUNIPER}&newbot=written`, "dark");
      await expect(line(page)).toContainText("Made Wren");
      await expect(line(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
      await expect(line(page).getByRole("button", { name: "Open" })).toBeVisible();
    });

    test("F-628: a request from a run the person didn't start makes nothing, and says so", async ({
      page,
    }) => {
      await openFixture(page, `${JUNIPER}&newbot=refused`, "dark");
      await expect(line(page)).toContainText(
        "No bot was made: only a message you send here can ask for one.",
      );
      await expect(line(page).getByRole("button")).toHaveCount(1);
      await settle(page);
      await expect(page).toHaveScreenshot(`main-bot-refused-dark-${size.name}.png`);
    });
  });
}
