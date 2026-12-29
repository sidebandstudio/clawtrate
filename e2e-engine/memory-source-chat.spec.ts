// From a memory back to the exchange a bot saved it in (#6696), in the app on an engine of this
// file's own with scripted agents. Two chats have one name, and the bot saved it in the first.
import { expect, test } from "@playwright/test";
import { startScriptEngine } from "./script-engine.ts";
import { found, openBot, SIZES } from "./searching.ts";
import { seedArchive, seedBot, seedReadMemory, seedTask } from "./seed.ts";
import { openViewer, sendFrom } from "./viewer.ts";

const FACT = "The well is deep.";
const TITLE = "Garden plans";

test("#6696: a memory's source opens the exact chat at the exchange by mouse and keyboard, and says so once that chat is settled", async ({
  page,
}) => {
  const engine = await startScriptEngine();
  try {
    const bot = await seedBot(engine.url, "Bayberry");
    const key = await seedTask(engine.url, bot, TITLE);
    const viewer = await openViewer(engine.url);
    let asked = "";
    try {
      await viewer.call({ type: "openSession", key });
      ({ messageId: asked } = await sendFrom(viewer, key, `remember for you: ${FACT}`));
      for (let n = 1; n <= 12; n++) await sendFrom(viewer, key, `Entry ${n}`);
      await expect
        .poll(() => viewer.state().transcripts[key]?.runs.at(-1)?.state)
        .toBe("completed");
      await expect
        .poll(async () => (await seedReadMemory(engine.url, bot, "MEMORY.md")).content)
        .toContain(FACT);
    } finally {
      viewer.close();
    }
    const kept = (await seedReadMemory(engine.url, bot, "MEMORY.md")).content;
    // Newer, with the same name.
    await seedTask(engine.url, bot, TITLE);
    const other = "Tool shed";
    await seedTask(engine.url, bot, other);

    const item = page.getByTestId("memory-page").getByRole("listitem").filter({ hasText: FACT });
    const source = item.getByRole("button", { name: `Open chat ${TITLE}`, exact: true });
    const openMemory = async () => {
      const toggle = page.getByRole("button", { name: /^(Show|Hide) work panel$/ });
      if ((await toggle.getAttribute("aria-label")) === "Show work panel") await toggle.click();
      // The pane opens on the page it was left on: Memory, the settings or another tab.
      const row = page.getByTestId("bot-settings").getByRole("button", {
        ...{ name: "Memory", exact: true },
      });
      const gear = page.getByTestId("work-panel").getByRole("button", { name: "Bot settings" });
      await expect(item.or(row).or(gear).first()).toBeVisible();
      if (await item.isVisible()) return;
      if (await gear.isVisible()) await gear.click();
      await row.click();
      await expect(item).toBeVisible();
    };
    await openBot(page, engine.url, "Bayberry", other);
    for (const press of ["mouse", "keyboard"] as const) {
      await openMemory();
      if (press === "mouse") await source.click();
      else {
        await source.focus();
        await page.keyboard.press("Enter");
      }
      await expect(found(page)).toHaveAttribute("data-message", asked);
      await expect(found(page)).toBeInViewport();
      await expect(found(page)).toContainText(FACT);
      // The keyboard is in the chat, not left on the page beside it.
      await expect(page.getByTestId("transcript")).toBeFocused();
      await page
        .getByRole("list", { name: "Bayberry's tasks" })
        .getByRole("button", { name: other, exact: true })
        .click();
      await expect(found(page)).toHaveCount(0);
    }
    await page.setViewportSize(SIZES[1]);
    await openMemory();
    await expect(source).toBeVisible();
    await source.click();
    await expect(found(page)).toHaveAttribute("data-message", asked);
    await expect(found(page)).toBeInViewport();
    await page.setViewportSize(SIZES[0]);

    await seedArchive(engine.url, key);
    await openMemory();
    await expect(item.locator("small")).toHaveText(/ · Its chat is settled or deleted$/);
    await expect(source).toHaveCount(0);
    expect((await seedReadMemory(engine.url, bot, "MEMORY.md")).content).toBe(kept);
  } finally {
    await engine.stop();
  }
});
