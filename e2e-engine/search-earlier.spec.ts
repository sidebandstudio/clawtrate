import { expect, test } from "@playwright/test";
import { startScriptEngine } from "./script-engine.ts";
import {
  found,
  inView,
  land,
  marked,
  openBot,
  palette,
  rows,
  search,
  transcript,
} from "./searching.ts";
import { seedBot, seedTask } from "./seed.ts";
import { openViewer, sendFrom } from "./viewer.ts";

test("#6505: Search reads earlier pages, past what a chat shows at once too, and the latest reply is one press away despite a saved place", async ({
  page,
}) => {
  const engine = await startScriptEngine();
  try {
    const bot = await seedBot(engine.url, "Bayberry");
    const key = await seedTask(engine.url, bot, "Alder log");
    const other = await openViewer(engine.url);
    let middle = "";
    try {
      await other.call({ type: "openSession", key });
      // The host first sends the last 100 messages. Each entry has one scripted reply.
      for (let n = 1; n <= 110; n++) {
        const line =
          n === 40 ? "Six CLOVER leaves" : n === 5 ? "Seven PEBBLE stones" : "Entry " + n;
        const { messageId } = await sendFrom(other, key, line);
        if (n === 40) middle = messageId;
      }
      await expect.poll(() => other.state().transcripts[key]?.items.at(-1)?.role).toBe("assistant");
    } finally {
      other.close();
    }
    await seedTask(engine.url, bot, "Birch log");
    await openBot(page, engine.url, "Bayberry", "Birch log");
    await land(page, "CLOVER");
    await expect(found(page)).toHaveAttribute("data-message", middle);
    await expect.poll(() => marked(page)).toEqual(["text: CLOVER"]);
    await expect.poll(() => inView(page, 0)).toBe(true);
    // Replacing the earlier page's estimated height used to scroll the right hit out of view.
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate(async () => {
        for (let n = 0; n < 4; n++) await new Promise((done) => requestAnimationFrame(done));
      });
      await expect(found(page)).toHaveAttribute("data-message", middle);
      expect(await inView(page, 0)).toBe(true);
    }
    // Leave a place in the most recent page. Ordinary navigation should restore it.
    await page.setViewportSize({ width: 1440, height: 900 });
    const tasks = page.getByRole("list", { name: "Bayberry's tasks" });
    const birch = tasks.getByRole("button", { name: "Birch log", exact: true });
    const entry = transcript(page).getByText("Entry 80", { exact: true });
    await entry.evaluate((row) => row.scrollIntoView({ block: "center" }));
    await expect(entry).toBeInViewport();
    await expect(page.getByTestId("jump-latest")).toBeVisible();
    await birch.click();
    await expect(birch).toHaveAttribute("aria-current", "true");
    await tasks.getByRole("button", { name: "Alder log", exact: true }).click();
    await expect(entry).toBeInViewport();
    await birch.click();
    await expect(birch).toHaveAttribute("aria-current", "true");
    await search(page, "PEBBLE");
    await rows(page).filter({ hasText: "Seven PEBBLE stones" }).click();
    // #5979: older than the 200 messages a chat shows at once, and opened in its place all the same.
    await expect(palette(page)).toHaveCount(0);
    const pebble = transcript(page).getByText("Seven PEBBLE stones", { exact: true });
    await expect(pebble).toBeInViewport();
    await page.getByTestId("jump-latest").click();
    await expect(transcript(page).getByText("Entry 110", { exact: true })).toBeInViewport();
    await expect(transcript(page).locator("[data-message]").last()).toBeInViewport();
    await expect(page.getByTestId("jump-latest")).toHaveCount(0);
  } finally {
    await engine.stop();
  }
});
