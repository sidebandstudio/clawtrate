// A bot's message that repeats a token this device holds, in the fixture mode (#1955): the token
// shows as ••• whole and where the gateway shortened it, and Copy text takes the same. The scene
// runs core's own `withoutHeld` over a made-up token; the client's use of it is in
// packages/core/test/held-text.test.ts.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const SHOWN = "I connected with the setup token •••. The gateway's log shows it as •••.";

const turn = (page: Page) =>
  page.getByTestId("transcript-turn").filter({ hasText: "I connected with the setup token" });

async function open(page: Page) {
  await openFixture(page, `scene=message-held-token&${OTTO_DISK}&panel=closed`);
  await turn(page)
    .locator(".bubble")
    .evaluate((el) => el.scrollIntoView({ block: "center" }));
  await settle(page);
}

/** Record what Copy puts on the clipboard: over plain http it copies through a selection. */
const recordCopies = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { copied: string | null };
    w.copied = null;
    document.execCommand = (command: string) => {
      const area = document.body.lastElementChild;
      if (command === "copy" && area instanceof HTMLTextAreaElement) w.copied = area.value;
      return true;
    };
  });

test.describe("a held token in a message", () => {
  test.use(contextFor(WIDE));

  test("F-688: a token this device holds shows as ••• in a bot's message and in what Copy text takes", async ({
    page,
  }) => {
    await open(page);
    await expect(turn(page).locator(".bubble")).toHaveText(SHOWN);
    await recordCopies(page);
    await turn(page).locator(".bubble").hover();
    await turn(page).getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Copy text" }).click();
    await expect(page.getByTestId("announcer")).toHaveText("Copied text");
    expect(
      await page.evaluate(() => (window as unknown as { copied: string | null }).copied),
    ).toBe(SHOWN);
  });
});

for (const size of [WIDE, PHONE]) {
  test.describe(`a held token in a message ${size.name}`, () => {
    test.use(contextFor(size));

    test("F-688: the message with a held token matches its baseline", async ({ page }) => {
      await open(page);
      await expect(page).toHaveScreenshot(`held-token-${size.name}.png`);
    });
  });
}
