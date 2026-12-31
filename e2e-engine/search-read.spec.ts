// A reply in the chat left for a search result can reach the window before the window's
// next commands reach the host. Keep those commands in order, including the read on Back.
import { expect, test } from "@playwright/test";
import type { BridgeClientMessage } from "../packages/core/src/index.ts";
import { SAID, startScriptEngine } from "./script-engine.ts";
import { land, openBot, say, transcript } from "./searching.ts";
import { seedBot, seedTask } from "./seed.ts";

test("#6646: Back reads a reply even when the window's commands reach the host late", async ({
  page,
}) => {
  const engine = await startScriptEngine();
  try {
    const bot = await seedBot(engine.url, "Sandpiper Cove");
    await seedTask(engine.url, bot, "Footpath");
    await openBot(page, engine.url, "Sandpiper Cove", "Footpath");
    await say(page, "Look for the towpath.");
    await expect(transcript(page).getByText("Hello from the scripted bot.")).toHaveCount(1);

    const key = await seedTask(engine.url, bot, "Bird count");
    const pending: (() => void)[] = [];
    const read = Promise.withResolvers<void>();
    let hold = false;
    await page.routeWebSocket(/\/bridge(\?|$)/, (socket) => {
      const server = socket.connectToServer();
      socket.onMessage((message) => {
        if (!hold) return server.send(message);
        pending.push(() => server.send(message));
        const { command } = JSON.parse(String(message)) as BridgeClientMessage;
        if (command?.type === "markTask" && command.key === key && !command.unread) read.resolve();
      });
    });
    await openBot(page, engine.url, "Sandpiper Cove", "Bird count");
    const tasks = page.getByRole("list", { name: "Sandpiper Cove's tasks" });
    const count = tasks.getByTestId("task").filter({ hasText: "Bird count" });
    await say(page, "Please check this task slowly");
    await expect(transcript(page).getByText(SAID.readOwnFirst, { exact: true })).toHaveCount(1);
    await land(page, "towpath");
    const back = page.getByTestId("way-back");
    await expect(back).toHaveText("Back to Bird count");

    hold = true;
    engine.release();
    await expect(count).toHaveAttribute("data-status", "done");
    await expect(count).toHaveAttribute("data-unread", "true");
    await back.click();
    await expect(transcript(page).getByText(SAID.readOwn, { exact: true })).toHaveCount(1);
    await read.promise;
    hold = false;
    for (const send of pending) send();

    await tasks.getByRole("button", { name: "Footpath", exact: true }).click();
    await expect(page.locator(".title-pill-task")).toHaveText("Footpath");
    await expect(count).toHaveAttribute("data-unread", "false");
  } finally {
    await engine.stop();
  }
});
