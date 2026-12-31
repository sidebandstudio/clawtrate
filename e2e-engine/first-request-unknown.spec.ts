// A new bot's first request whose sending couldn't be confirmed (#6638), through the app on an engine
// of its own with scripted agents: it is neither in the message field nor sent by itself. It stands in
// its chat until the engine can say, also after a restart, and a press sends it again under the id it
// had, so an engine that took it has it once. Every name is made up.
import { expect, test, type Page } from "@playwright/test";
import type { BridgeServerMessage } from "../packages/core/src/index.ts";
import { startAccountsEngine } from "./accounts-engine.ts";

const ASKED = "Count the seed trays by the north window.";
const LATER = "And water the ferns.";
const UNKNOWN = "We couldn't confirm this was sent.";
const TWICE = "Send again. It may arrive twice.";

/**
 * The page's line to its host. The first request reaches the engine, and its answer is that nobody
 * can say (`unsure`), or never comes. `says`: what the engine is taken to say of it when asked.
 */
async function line(page: Page, at: { says: "unsure" | "repeats" | null; answers: boolean }) {
  const ids: string[] = [];
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    const lost = new Set<string>();
    ws.onMessage((message) => {
      const { id, command } = JSON.parse(String(message));
      if (command?.type === "sendSetupMessage") {
        ids.push(command.id);
        if (ids.length === 1) lost.add(id);
      }
      if (command?.type === "findSent" && at.says !== null) {
        const value = { found: "unsure", ...(at.says === "repeats" && { repeats: true }) };
        return ws.send(JSON.stringify({ type: "result", id, ok: true, value }));
      }
      server.send(message);
    });
    server.onMessage((message) => {
      const said = JSON.parse(String(message)) as BridgeServerMessage;
      if (said.type !== "result" || !lost.has(said.id)) {
        // An engine that can't say doesn't name what sent a message in its chat either.
        return ws.send(at.says === null ? message : JSON.stringify(said, unnamed));
      }
      if (at.answers)
        ws.send(
          JSON.stringify({
            ...{ type: "result", id: said.id, ok: false, kind: "send-unsure" },
            error: "It may have arrived. Look in the chat before you send it again.",
          }),
        );
    });
  });
  return ids;
}

const unnamed = (key: string, value: unknown) => (key === "idempotencyKey" ? undefined : value);

async function askFirst(page: Page) {
  await page
    .getByTestId("first-run")
    .getByRole("button", { name: "Set up your first bot" })
    .click();
  const dialog = page.getByTestId("new-bot");
  await dialog.getByRole("textbox", { name: "Name" }).fill("Wrenna");
  await dialog.getByRole("textbox", { name: "What is it for?" }).fill("Keeps the trays in order.");
  await dialog.locator('[data-value="claude:claude"]').click();
  await dialog.getByRole("textbox", { name: "First request" }).fill(ASKED);
  await dialog.getByTestId("create").click();
}
const field = (page: Page) => page.getByTestId("composer-input");
const row = (page: Page) => page.getByTestId("waiting-send");
const sent = (engine: Awaited<ReturnType<typeof startAccountsEngine>>) =>
  engine.record("SELECT text FROM messages WHERE role = 'person'").map(({ text }) => text);

test("#6638: a first request that nobody can confirm stands in its chat, and Try again sends it under the same id, once", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    const at = { says: "repeats" as "unsure" | "repeats" | null, answers: true };
    const ids = await line(page, at);
    await engine.openAsOwner(page);
    await askFirst(page);
    await expect.poll(() => engine.turns.length).toBe(1);
    await expect(row(page)).toContainText(UNKNOWN);
    await expect(row(page)).toContainText(ASKED);
    await expect(page.getByRole("button", { name: "Ask Wrenna", exact: true })).toHaveCount(0);
    await expect(field(page)).toHaveValue("");
    await row(page).getByRole("button", { name: "Try again" }).click();
    await expect(row(page)).toHaveCount(0);
    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(ids[0]);
    await engine.close();
    expect(sent(engine)).toEqual([ASKED]);
  } finally {
    await engine.remove();
  }
});

test("#6638: on an engine that can't say, a first request stays apart from a later draft after a restart, and goes again only by a press that warns", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    const at = { says: "unsure" as "unsure" | "repeats" | null, answers: false };
    const ids = await line(page, at);
    const url = await engine.openAsOwner(page);
    await askFirst(page);
    await expect.poll(() => engine.turns.length).toBe(1);
    await field(page).fill(LATER);
    await page.goto(url);
    await expect(row(page)).toContainText(UNKNOWN);
    await expect(field(page)).toHaveValue(LATER);
    // Another restart changes nothing, and nothing goes by itself.
    await page.reload();
    await expect(row(page)).toContainText(UNKNOWN);
    await expect(field(page)).toHaveValue(LATER);
    expect(ids).toHaveLength(1);
    await expect(row(page).getByRole("button", { name: "Try again" })).toHaveCount(0);
    await row(page).getByRole("button", { name: TWICE }).click();
    await expect(row(page)).toHaveCount(0);
    expect(ids[1]).toBe(ids[0]);
    await expect(field(page)).toHaveValue(LATER);
    await engine.close();
    expect(sent(engine)).toEqual([ASKED]);
  } finally {
    await engine.remove();
  }
});

test("#6638: an unconfirmed first request goes from its chat's end once the engine says that it has it", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    const at = { says: "unsure" as "unsure" | "repeats" | null, answers: false };
    const ids = await line(page, at);
    const url = await engine.openAsOwner(page);
    await askFirst(page);
    await expect.poll(() => engine.turns.length).toBe(1);
    await page.goto(url);
    await expect(row(page)).toContainText(UNKNOWN);
    at.says = null;
    engine.drop();
    await expect(page.locator('.app[data-connection="lost"]')).toHaveCount(1);
    engine.redial();
    await expect(row(page)).toHaveCount(0);
    await expect(page.getByTestId("transcript").locator('.msg[data-role="user"]')).toHaveText([
      ASKED,
    ]);
    await expect(field(page)).toHaveValue("");
    expect(ids).toHaveLength(1);
  } finally {
    await engine.remove();
  }
});

test("#6638: a first request its engine took goes nowhere again, though the storage last heard of its Create alone", async ({
  page,
  browser,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    // What the storage held as the Create was about to go: the last of it that reached the disk.
    await page.addInitScript(() => {
      const { setItem } = Storage.prototype;
      Storage.prototype.setItem = function (key, value) {
        setItem.call(this, key, value);
        if (key.includes("|new-bot|") && value.includes('"create"'))
          Object.assign(window, { disk: { ...localStorage } });
      };
    });
    await engine.openAsOwner(page);
    await askFirst(page);
    await expect.poll(() => engine.turns.length).toBe(1);
    const disk = await page.evaluate(
      () => (window as unknown as { disk: Record<string, string> }).disk,
    );
    expect(JSON.stringify(disk)).toContain(ASKED);
    await page.close();
    // The next start, with a host of its own.
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const next = await context.newPage();
    await next.addInitScript((all) => {
      if (sessionStorage.length > 0) return;
      sessionStorage.setItem("started", "1");
      for (const [key, value] of Object.entries(all)) localStorage.setItem(key, value);
    }, disk);
    await engine.openAsOwner(next);
    await expect(next.getByTestId("transcript").locator('.msg[data-role="user"]')).toHaveText([
      ASKED,
    ]);
    await expect
      .poll(() => next.evaluate(() => JSON.stringify({ ...localStorage })))
      .not.toContain(ASKED);
    await expect(field(next)).toHaveValue("");
    await expect(row(next)).toHaveCount(0);
    await next.keyboard.press("ControlOrMeta+n");
    await expect(next.getByTestId("new-bot").getByRole("textbox", { name: "Name" })).toHaveValue(
      "",
    );
    await context.close();
    await engine.close();
    expect(sent(engine)).toEqual([ASKED]);
  } finally {
    await engine.remove();
  }
});

test("#6638: New bot opened, and the app ending again, while an unanswered Create is asked about keep its request for its bot", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    // Each Create's answer is lost, until the last start.
    let lose = true;
    let creates = 0;
    const url = await (async () => {
      await page.context().routeWebSocket(/\/bridge(\?|$)/, (ws) => {
        const server = ws.connectToServer();
        const lost = new Set<string>();
        ws.onMessage((message) => {
          const { id, command } = JSON.parse(String(message));
          if (command?.type === "createBot") {
            creates += 1;
            if (lose) lost.add(id);
          }
          server.send(message);
        });
        server.onMessage((message) => {
          const said = JSON.parse(String(message)) as BridgeServerMessage;
          if (said.type !== "result" || !lost.has(said.id)) ws.send(message);
        });
      });
      return engine.openAsOwner(page);
    })();
    await askFirst(page);
    await expect.poll(() => engine.owner.state.bots.length).toBe(1);
    await page.goto(url);
    await expect.poll(() => creates).toBe(2);
    await expect(page.locator(".title-pill-name")).toHaveText("Wrenna");
    // New bot, with something else typed in it.
    await page.keyboard.press("ControlOrMeta+n");
    const dialog = page.getByTestId("new-bot");
    await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue("");
    await dialog.getByRole("textbox", { name: "Name" }).fill("Ostrel");
    await page.goto(url);
    await expect.poll(() => creates).toBe(3);
    lose = false;
    await page.goto(url);
    await expect(field(page)).toHaveValue(ASKED);
    await page.keyboard.press("ControlOrMeta+n");
    await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue("Ostrel");
    expect(engine.turns).toEqual([]);
    await engine.close();
    expect(engine.record("SELECT name FROM bots")).toEqual([{ name: "Wrenna" }]);
  } finally {
    await engine.remove();
  }
});
