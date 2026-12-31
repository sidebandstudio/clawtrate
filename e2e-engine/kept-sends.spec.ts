// A message on its way as the app ends (#5864), as a page that is loaded again before its host has
// answered: kept with its words, asked for at the next start, and in the chat or back in its box,
// never sent by itself. The engine is this file's own (gaps-engine.ts).

import { expect, test, type Page } from "@playwright/test";
import { startGapsEngine, type GapsEngine } from "./gaps-engine.ts";
import { seedBot } from "./seed.ts";

let own: GapsEngine;
test.beforeAll(async () => {
  own = await startGapsEngine();
});
test.afterAll(async () => own?.stop());

const field = (page: Page) => page.getByTestId("composer-input");
const keptSends = (page: Page) =>
  page.evaluate(
    () =>
      Object.keys(localStorage).filter((name) => name.startsWith("clawtrate.draft-sending."))
        .length,
  );

/** The page's line to its host: what became of each `sendMessage`, and how many were sent. */
async function line(page: Page) {
  const at = { lose: null as "message" | "answer" | null, sent: 0 };
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    const lost = new Set<unknown>();
    ws.onMessage((message) => {
      const { id, command } = JSON.parse(String(message)) as {
        id?: unknown;
        command?: { type: string };
      };
      if (command?.type === "sendMessage") {
        at.sent += 1;
        if (at.lose !== null) lost.add(id);
        if (at.lose === "message") return;
      }
      server.send(message);
    });
    server.onMessage((message) => {
      if (!lost.has((JSON.parse(String(message)) as { id?: unknown }).id)) ws.send(message);
    });
  });
  return at;
}

async function openChat(page: Page, name: string) {
  const row = page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${name}(,|$)`) });
  await row.click();
  await expect(row).toHaveAttribute("aria-current", "true");
  await expect(field(page)).toBeVisible();
}

test("#5864: a message that never left is back in its box at the next start, says so, and isn't sent by itself", async ({
  page,
}) => {
  await seedBot(own.url, "Alder");
  const at = await line(page);
  await page.goto(own.url);
  await openChat(page, "Alder");
  at.lose = "message";
  await field(page).fill("Water the beds");
  await field(page).press("Enter");
  await expect(field(page)).toHaveValue("");
  await expect.poll(() => keptSends(page)).toBe(1);
  await page.reload();
  await openChat(page, "Alder");
  await expect(field(page)).toHaveValue("Water the beds");
  await expect(page.getByText("This message wasn't sent.")).toBeVisible();
  await expect(
    page.getByText("Clawtrate closed before it went out. It's back here."),
  ).toBeVisible();
  expect(await keptSends(page)).toBe(0);
  expect(at.sent).toBe(1);
  // Sent again by the person, it goes, and is kept nowhere.
  at.lose = null;
  await field(page).press("Enter");
  await expect(page.getByTestId("transcript").getByText("Water the beds")).toHaveCount(1);
  await expect.poll(() => keptSends(page)).toBe(0);
});

test("#5864: a message the engine took before the app ended is in the chat once at the next start, and its box is empty", async ({
  page,
}) => {
  await seedBot(own.url, "Birch");
  const at = await line(page);
  await page.goto(own.url);
  await openChat(page, "Birch");
  at.lose = "answer";
  await field(page).fill("Water the ferns");
  await field(page).press("Enter");
  await expect(page.getByTestId("transcript").getByText("Water the ferns")).toHaveCount(1);
  expect(await keptSends(page)).toBe(1);
  await page.reload();
  await openChat(page, "Birch");
  await expect.poll(() => keptSends(page)).toBe(0);
  await expect(page.getByTestId("transcript").getByText("Water the ferns")).toHaveCount(1);
  await expect(field(page)).toHaveValue("");
  expect(at.sent).toBe(1);
});
