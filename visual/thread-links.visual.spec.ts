// A thread's link in a message, in the fixture mode: drawn as the thread with its title now,
// opening it on a press as its row does; and, for a thread the list doesn't hold or another
// gateway's, its title as written and why it opens nothing. The rules are in
// packages/core/test/thread-link.test.ts and packages/ui/test/thread-link.test.ts.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
/** The fixture gateway's identity (apps/desktop/src/fixture/bridge-fixture.ts). */
const GATEWAY = "6f3b0d2e9a41c7f58e2d4b1a0c9e7f3d5b8a2c4e6f1d0b9a8c7e5f4d3b2a1c0e";
const link = (title: string, key: string, gateway = GATEWAY) =>
  `[${title}](clawtrate://thread/${gateway}/${key})`;
const TEXT = [
  `What did ${link("Heat pump notes", "agent:clawtrate-main-bot:heat-pump")} decide?`,
  `Also ${link("Old router thread", "agent:otto:router-2025")}`,
  `and ${link("Trip plan", "agent:pip:trip", "e".repeat(64))}.`,
].join(" ");

async function send(page: Page) {
  await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`);
  await page.getByTestId("composer-input").fill(TEXT);
  await page.keyboard.press("Enter");
  const sent = page.getByTestId("outgoing").last();
  await expect(sent.locator(".thread-link")).toHaveCount(3);
  return sent;
}

test.describe("a thread link in a message", () => {
  test.use(contextFor(WIDE));

  test("shows the thread by its title now, and a press opens it as its row does", async ({
    page,
  }) => {
    const sent = await send(page);
    const open = sent.getByRole("button", { name: "Heat pump vs. gas furnace" });
    await expect(open).toBeVisible();
    await expect(sent).not.toContainText("Heat pump notes");
    await expect(sent).not.toContainText("clawtrate://");
    await expect(sent.locator('.thread-link[data-state="gone"]')).toHaveText(
      "Old router threadNo longer available",
    );
    await expect(sent.locator('.thread-link[data-state="elsewhere"]')).toHaveText(
      "Trip planOn another gateway",
    );
    await open.click();
    await expect(page.locator("h1.task-line")).toContainText("Heat pump vs. gas furnace");
  });
});

for (const size of [WIDE, PHONE]) {
  test.describe(`a thread link in a message ${size.name}`, () => {
    test.use(contextFor(size));

    test("matches its baseline", async ({ page }) => {
      const sent = await send(page);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await sent.scrollIntoViewIfNeeded();
      await settle(page);
      await expect(page).toHaveScreenshot(`thread-link-message-dark-${size.name}.png`);
    });
  });
}
