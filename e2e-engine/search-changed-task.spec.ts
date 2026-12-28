import { expect, test } from "@playwright/test";
import { startScriptEngine } from "./script-engine.ts";
import {
  composer,
  found,
  openBot,
  palette,
  picture,
  rows,
  search,
  transcript,
} from "./searching.ts";
import { seedArchive, seedBot, seedDelete, seedTask } from "./seed.ts";
import { openViewer, sendFrom } from "./viewer.ts";

for (const operation of ["deleted", "settled"] as const) {
  test(`#6505: Search checks a matching chat ${operation} in another window before offering Reopen`, async ({
    page,
  }) => {
    const engine = await startScriptEngine();
    try {
      const bot = await seedBot(engine.url, "Finch");
      const key = await seedTask(engine.url, bot, "Dune survey");
      const other = await openViewer(engine.url);
      let id: string;
      try {
        await other.call({ type: "openSession", key });
        id = (await sendFrom(other, key, "Cedar DRIFTWOOD log.")).messageId;
        await expect
          .poll(() => other.state().transcripts[key]?.items.at(-1)?.role)
          .toBe("assistant");
      } finally {
        other.close();
      }
      await seedTask(engine.url, bot, "River survey");
      await openBot(page, engine.url, "Finch", "River survey");
      await composer(page).fill("Remember the river samples.");
      await search(page, "DRIFTWOOD");
      await expect(rows(page)).toHaveCount(1);
      await expect(rows(page)).not.toContainText("Settled");
      if (operation === "deleted") {
        await seedDelete(engine.url, key);
        await expect(palette(page)).toContainText(/No results|Settled/);
        await picture(page, "removed-result");
        await expect(palette(page)).toContainText("No results for “DRIFTWOOD”.");
        await expect(rows(page)).toHaveCount(0);
        await expect(palette(page)).not.toContainText("Reopen");
        await page.keyboard.press("Escape");
        await expect(composer(page)).toHaveValue("Remember the river samples.");
        await expect(transcript(page)).not.toContainText("Cedar DRIFTWOOD");
      } else {
        await seedArchive(engine.url, key);
        await expect(rows(page)).toContainText("Settled");
        await rows(page).click();
        await expect(palette(page)).toHaveCount(0);
        await expect(found(page)).toHaveAttribute("data-message", id);
      }
    } finally {
      await engine.stop();
    }
  });
}
