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
    .getByRole("button", { name: new RegExp(`^${bot}(,|$)`) })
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

/**
 * How far the ✕'s press reaches, by points the page gives to it: from its centre outward along
 * each axis until a point is no longer it.
 */
const hitArea = (page: Page, name: string) =>
  page.getByRole("button", { name }).evaluate((button) => {
    const box = button.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    const hits = (px: number, py: number) => {
      const at = document.elementFromPoint(px, py);
      return at === button || button.contains(at);
    };
    const reach = (dx: number, dy: number) => {
      let d = 0;
      while (d < 40 && hits(x + dx * (d + 0.5), y + dy * (d + 0.5))) d += 0.5;
      return d;
    };
    return { width: reach(-1, 0) + reach(1, 0), height: reach(0, -1) + reach(0, 1) };
  });

test("Unlink on a sent chip says it is no longer linked, and focus stays on the chip", async ({
  page,
}) => {
  await sentWithChip(page, "Anise", "Pea rows");
  const chip = sentChip(page, "Pea rows");
  // The ✕ is the chip's own, at its end, and its press is at least 24 by 24.
  await expect(chip.getByRole("button", { name: "Unlink Pea rows" })).toBeVisible();
  const area = await hitArea(page, "Unlink Pea rows");
  expect(area.width).toBeGreaterThanOrEqual(24);
  expect(area.height).toBeGreaterThanOrEqual(24);
  // At phone width, at least 44 by 44.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(chip.getByRole("button", { name: "Unlink Pea rows" })).toBeVisible();
  const phone = await hitArea(page, "Unlink Pea rows");
  expect(phone.width).toBeGreaterThanOrEqual(44);
  expect(phone.height).toBeGreaterThanOrEqual(44);
  await page.setViewportSize({ width: 1440, height: 900 });
  const tall = (await chip.boundingBox())!.height;
  const unlink = page.getByRole("button", { name: "Unlink Pea rows" });
  await unlink.click();
  await expect(chip).toHaveAttribute("data-state", "unlinked");
  await expect(chip.locator(".thread-link-state")).toHaveText(THREAD_STATE_WORDS.unlinked);
  await expect(unlink).toHaveCount(0);
  await expect(chip).toBeFocused();
  // The ✕ made the chip no taller.
  expect((await chip.boundingBox())!.height).toBe(tall);
});

test("a refused Unlink is said in the task's notices, and the chip stays", async ({ page }) => {
  // The host's answer to the press, refused in the engine's words.
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const frame = JSON.parse(String(message)) as { id?: string; command?: { type?: string } };
      if (frame.command?.type !== "unlinkThread") return server.send(message);
      const error = "That message doesn't link that thread.";
      ws.send(JSON.stringify({ type: "result", id: frame.id, ok: false, error }));
    });
    server.onMessage((message) => ws.send(message));
  });
  await sentWithChip(page, "Cardamom", "Leek bed");
  await page.getByRole("button", { name: "Unlink Leek bed" }).click();
  const notice = page.locator(".composer").getByRole("alert");
  await expect(notice).toContainText("Couldn't unlink this thread.");
  await expect(notice).toContainText("That message doesn't link that thread.");
  await expect(sentChip(page, "Leek bed")).not.toHaveAttribute("data-state");
  await expect(page.getByRole("button", { name: "Unlink Leek bed" })).toBeVisible();
});
