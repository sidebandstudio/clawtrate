// A focus move made a frame after its press leaves the keyboard where the person has put it since
// (#531): Settings' Usage page, the sidebar's lists, a bot's instructions and Find in a file. Each
// test first sees the move itself, then holds the page's frames and moves focus before they run.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { holdFrames, openInstructions, releaseFrames } from "./bots-helpers.ts";
import { contextFor, openFixture, OTTO_DISK, pressRowSettled, SIZES } from "./fixture.ts";
import { heading, openUsage } from "./usage-helpers.ts";

test.use(contextFor(SIZES.find((size) => size.name === "1440")!));

const rail = (page: Page) => page.getByRole("navigation", { name: "Bots" });

/** Presses `key` on `from` and moves focus to `next` before the page draws: it stays there. */
async function keeps(page: Page, from: Locator, key: string, next: Locator) {
  await from.focus();
  await holdFrames(page);
  await page.keyboard.press(key);
  await next.focus();
  await releaseFrames(page);
  await expect(next).toBeFocused();
}

test("#531: in Usage, a bot's page and Back focus the title and the bot's row, unless focus has moved", async ({
  page,
}) => {
  const usage = await openUsage(page);
  const otto = usage.locator('.u-bot[data-bot="otto"]');
  const back = page.getByRole("button", { name: "Back to Usage" });
  const aside = page.getByRole("button", { name: "Back to chats" });
  await otto.press("Enter");
  await expect(heading(page)).toHaveText("Otto");
  await expect(heading(page)).toBeFocused();
  await back.press("Enter");
  await expect(otto).toBeFocused();

  await keeps(page, otto, "Enter", aside);
  await expect(heading(page)).toHaveText("Otto");
  await keeps(page, back, "Enter", aside);
  await expect(otto).toBeVisible();
});

test("#531: in Usage, Escape pressed before a bot's page has drawn goes back to the bot's row", async ({
  page,
}) => {
  const usage = await openUsage(page);
  const otto = usage.locator('.u-bot[data-bot="otto"]');
  await otto.focus();
  await holdFrames(page);
  await page.keyboard.press("Enter");
  await expect(heading(page)).toHaveText("Otto");
  await page.keyboard.press("Escape");
  await releaseFrames(page);
  await expect(otto).toBeFocused();
});

test("#531: Show more goes to the first task it adds, unless focus has moved", async ({ page }) => {
  await openFixture(page, "scene=rail-write&bot=otto&task=agent:otto:disk-space");
  const tasks = page.getByRole("list", { name: "Otto's tasks" });
  const more = tasks.locator(".show-all");
  await more.press("Enter");
  await expect(tasks.getByTestId("task").nth(3)).toBeFocused();
  await more.press("Enter");
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await keeps(page, more, "Enter", rail(page).getByRole("button", { name: "Search", exact: true }));
  await expect(more).toHaveAttribute("aria-expanded", "true");
});

test("#531: Escape in the list of every bot goes to its button, unless focus has moved", async ({
  page,
}) => {
  await openFixture(page, `scene=bots-16&${OTTO_DISK}`);
  const all = page.locator(".rail-all-bots");
  const bot = page.getByTestId("bot").first();
  await all.press("Enter");
  await expect(all).toHaveCount(0);
  await bot.press("Escape");
  await expect(all).toBeFocused();
  await all.press("Enter");
  await expect(all).toHaveCount(0);
  await keeps(page, bot, "Escape", rail(page).getByRole("button", { name: "Search", exact: true }));
  await expect(all).toBeVisible();
});

test("#531: a bot's instructions take the keyboard after Edit, Escape in the preview and Cancel, unless focus has moved", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}&panel=open&tab=settings&access=admin`);
  const settings = await openInstructions(page, "Personality");
  const sheet = page.getByTestId("instructions-SOUL.md");
  const text = page.getByRole("textbox", { name: "Edit SOUL.md" });
  const preview = sheet.getByRole("button", { name: "Preview formatting" });
  const edit = sheet.getByRole("button", { name: "Edit", exact: true });
  const cancel = sheet.getByRole("button", { name: "Cancel" });
  const aside = settings.getByRole("button", { name: "Back to settings" });
  for (const key of ["Enter", "Escape"]) {
    await preview.press("Enter");
    await edit.press(key);
    await expect(text).toBeFocused();
    await preview.press("Enter");
    await keeps(page, edit, key, aside);
    await expect(text).toBeVisible();
  }
  await text.fill("Brisk and exact.\n");
  await cancel.press("Enter");
  await expect(text).toBeFocused();
  await text.fill("Brisk and exact.\n");
  await keeps(page, cancel, "Enter", aside);
  await expect(text).toHaveValue("Calm, plain and kind.\n");
});

test("#531: closing Find in a file goes back to its button, unless focus has moved", async ({
  page,
}) => {
  await openFixture(page, `scene=artifact-read&${OTTO_DISK}&panel=closed`);
  await pressRowSettled(
    page
      .getByTestId("bot-file")
      .filter({ has: page.getByText("trail_stats.py", { exact: true }) })
      .locator(".bot-file-open"),
    "center",
  );
  const reader = page.getByTestId("artifact-reader");
  await expect(reader).toHaveAttribute("data-state", "content");
  const find = reader.getByRole("button", { name: "Find in this file" });
  const field = reader.getByRole("textbox", { name: "Find in this file" });
  await find.press("Enter");
  await expect(field).toBeFocused();
  await field.press("Escape");
  await expect(find).toBeFocused();
  await find.press("Enter");
  await expect(field).toBeFocused();
  await keeps(page, field, "Escape", reader.locator(".reader-body"));
  await expect(field).toHaveCount(0);
});
