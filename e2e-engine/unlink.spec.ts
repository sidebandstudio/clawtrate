// Unlink on a sent thread link's chip, on the engine: its ✕ beside the chip, the chip then saying
// it is no longer linked and keeping focus, and a refusal said in the task's notices.

import { expect, test, type Page } from "@playwright/test";
import { THREAD_STATE_WORDS } from "../packages/ui/src/thread-links.ts";
import { seedBot, seedTask } from "./seed.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;
const field = (page: Page) => page.getByTestId("composer-input");
const sentChip = (page: Page, title: string) =>
  page.getByTestId("transcript").locator(".thread-link", { hasText: title });

/** A message sent in `bot`'s main task with a chip for its task `title`, once it is answered. */
async function sentWithChip(page: Page, bot: string, title: string): Promise<void> {
  const botId = await seedBot(URL, bot);
  await seedTask(URL, botId, title);
  await page.goto(URL);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${bot}\\b`) })
    .click();
  await field(page).fill(`@${title.split(" ")[0]}`);
  await page.getByRole("option", { name: new RegExp(title) }).click();
  await expect(page.locator(".composer").getByTestId("thread-chip")).toContainText(title);
  await field(page).fill("Look at this");
  await field(page).press("Enter");
  await expect(
    page.getByTestId("transcript").getByText("Hello from the scripted bot."),
  ).toBeVisible();
  await expect(sentChip(page, title)).toBeVisible();
}

test("Unlink on a sent chip says it is no longer linked, and focus stays on the chip", async ({
  page,
}) => {
  await sentWithChip(page, "Quince", "Pea rows");
  const unlink = page.getByRole("button", { name: "Unlink Pea rows" });
  await unlink.click();
  const chip = sentChip(page, "Pea rows");
  await expect(chip).toHaveAttribute("data-state", "unlinked");
  await expect(chip.locator(".thread-link-state")).toHaveText(THREAD_STATE_WORDS.unlinked);
  await expect(unlink).toHaveCount(0);
  await expect(chip).toBeFocused();
});

test("a refused Unlink is said in the task's notices, and the chip stays", async ({ page }) => {
  // The host's answer to the press, refused in the engine's words.
  await page.routeWebSocket(/\/bridge$/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const frame = JSON.parse(String(message)) as { id?: string; command?: { type?: string } };
      if (frame.command?.type !== "unlinkThread") return server.send(message);
      const error = "That message doesn't link that thread.";
      ws.send(JSON.stringify({ type: "result", id: frame.id, ok: false, error }));
    });
    server.onMessage((message) => ws.send(message));
  });
  await sentWithChip(page, "Sorrel", "Leek bed");
  await page.getByRole("button", { name: "Unlink Leek bed" }).click();
  const notice = page.locator(".composer").getByRole("alert");
  await expect(notice).toContainText("Couldn't unlink this thread.");
  await expect(notice).toContainText("That message doesn't link that thread.");
  await expect(sentChip(page, "Leek bed")).not.toHaveAttribute("data-state");
  await expect(page.getByRole("button", { name: "Unlink Leek bed" })).toBeVisible();
});
