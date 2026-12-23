// A link in a bot's reply also shows as a small card naming its site (#4314), on the engine. A
// stand-in server plays the site and counts every request it gets: drawing the card, hovering it
// and focusing it ask nothing of it, and only opening the link or its card does. The card is one
// link, named by its site, with its link's own address, and opens as the link does, by a press
// and by the keyboard. The person's own message, a routine's message, another bot's message and
// the brief a bot starts a task with show none; the bot's reply does. Copying the reply with its
// card gives what copying the reply alone gives. The agent is this file's own engine's
// (script-engine.ts), which says the words it is asked to say and calls the tool it is told to.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { schedule, seedBot, seedCommand, seedRoutine } from "./seed.ts";
import { startScriptEngine, type ScriptEngine } from "./script-engine.ts";

let own: ScriptEngine;

test.beforeAll(async () => {
  own = await startScriptEngine();
});

test.afterAll(async () => {
  await own?.stop();
});

/** A site on this machine that answers every request with a page and keeps what it was asked. */
async function standIn() {
  const seen: string[] = [];
  const server = createServer((request, response) => {
    seen.push(`${request.method} ${request.url}`);
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    // An icon of its own, so a tab opened on it asks for nothing more.
    response.end('<!doctype html><link rel="icon" href="data:,"><title>Tides</title><p>Tides</p>');
  });
  await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
  const { port } = server.address() as AddressInfo;
  return {
    seen,
    host: `127.0.0.1:${port}`,
    origin: `http://127.0.0.1:${port}`,
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((closed) => server.close(() => closed()));
    },
  };
}

type Site = Awaited<ReturnType<typeof standIn>>;
let site: Site;

test.beforeEach(async () => {
  site = await standIn();
});

test.afterEach(async () => {
  await site?.close();
});

const transcript = (page: Page) => page.getByTestId("transcript");
const field = (page: Page) => page.getByTestId("composer-input");
const botRow = (page: Page, bot: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${bot}(,|$)`) });
const tasksOf = (page: Page, bot: string) => page.getByRole("list", { name: `${bot}'s tasks` });
/** The bot's message holding these words. */
const reply = (page: Page, words: string) =>
  transcript(page)
    .getByTestId("message")
    .filter({ has: page.locator('.msg[data-role="assistant"]') })
    .filter({ hasText: words });
/** The person's message holding these words. */
const mine = (page: Page, words: string) =>
  transcript(page)
    .locator('[data-testid="transcript-turn"][data-role="user"]')
    .filter({ hasText: words });
const cards = (scope: Page | Locator) => scope.getByTestId("link-site");

/** A new bot's main conversation, open once it has loaded. */
async function newBot(page: Page, bot: string): Promise<void> {
  await seedBot(own.url, bot);
  await page.goto(own.url);
  await botRow(page, bot).click();
  await expect(
    transcript(page).getByRole("heading", {
      level: 2,
      name: /^(Send a message to start|Nothing here yet)$/,
    }),
  ).toBeVisible();
}

/** The person asks the bot to say `words`, and its reply is drawn. */
async function botSays(page: Page, words: string, end: string): Promise<Locator> {
  await field(page).fill(`Say these words: ${words}`);
  await field(page).press("Enter");
  await expect(field(page)).toHaveValue("");
  const message = reply(page, end);
  await expect(message).toBeVisible();
  return message;
}

/** The tab a press opens, once its page has loaded: its address. */
async function opens(page: Page, press: () => Promise<void>): Promise<string> {
  const opened = page.context().waitForEvent("page");
  await press();
  const tab = await opened;
  await tab.waitForLoadState();
  const address = tab.url();
  await tab.close();
  return address;
}

test("#4314: drawing a reply's link card, hovering it and focusing it ask nothing of its site; only opening the link reaches it", async ({
  page,
}) => {
  await newBot(page, "Siskin");
  const message = await botSays(
    page,
    `Read [the tide guide](${site.origin}/guide) before you go out.`,
    "before you go out.",
  );
  const card = cards(message);
  await expect(card).toHaveCount(1);
  await expect(card).toHaveAccessibleName(site.host);
  await card.hover();
  await card.focus();
  await expect(card).toBeFocused();
  // The first request the site sees is the one the opened link makes: nothing came before it.
  const link = message.locator(".bubble").getByRole("link", { name: "the tide guide" });
  expect(await opens(page, () => link.click())).toBe(`${site.origin}/guide`);
  expect(site.seen).toEqual(["GET /guide"]);
});

test("#4314: the card is one link named by its site, with its link's address, and opens as the link does by a press and by the keyboard", async ({
  page,
}) => {
  await newBot(page, "Linnet");
  const message = await botSays(
    page,
    `The [harbour times](${site.origin}/times?day=1) are up.`,
    "are up.",
  );
  const card = cards(message);
  await expect(card).toHaveCount(1);
  // One link with the site's name, nothing inside it to stop on, and its icon unheard.
  await expect(message.getByRole("link", { name: site.host, exact: true })).toHaveCount(1);
  await expect(card).toHaveText(site.host);
  await expect(card.locator("a, button, input, [tabindex]")).toHaveCount(0);
  await expect(card.locator("svg")).toHaveAttribute("aria-hidden", "true");
  // The same address, and the same way out of the app, as the link in its words.
  const link = message.locator(".bubble").getByRole("link", { name: "harbour times" });
  for (const name of ["href", "target", "rel"])
    expect(await card.getAttribute(name)).toBe(await link.getAttribute(name));
  // A right-click is left to the browser's own menu for a link on both: the app takes neither.
  for (const each of [link, card])
    expect(
      await each.evaluate((el) =>
        el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
      ),
    ).toBe(true);
  const address = `${site.origin}/times?day=1`;
  expect(await opens(page, () => link.click())).toBe(address);
  expect(await opens(page, () => card.click())).toBe(address);
  expect(
    await opens(page, async () => {
      await card.focus();
      await page.keyboard.press("Enter");
    }),
  ).toBe(address);
  expect(site.seen).toEqual(["GET /times?day=1", "GET /times?day=1", "GET /times?day=1"]);
});

test("#4314: the person's own message and a routine's message show no card; the bot's reply to each does", async ({
  page,
}) => {
  await newBot(page, "Dunlin");
  // The person's words hold the link as well: only the bot's reply shows its card.
  const message = await botSays(page, `Check [the tides](${site.origin}/tides) today.`, "today.");
  await expect(cards(message)).toHaveCount(1);
  await expect(mine(page, "Say these words:").getByRole("link", { name: "the tides" })).toHaveCount(
    1,
  );
  await expect(cards(mine(page, "Say these words:"))).toHaveCount(0);
  await expect(cards(transcript(page))).toHaveCount(1);

  // A routine's message, in a task of its own, and the bot's reply to it.
  const botId = await seedBot(own.url, "Godwit");
  const routine = await seedRoutine(own.url, {
    botId,
    name: "Godwit tides",
    text: `Say these words: The [morning tides](${site.origin}/morning) are in.`,
    schedule: schedule({ kind: "every", everyMs: 3_600_000 }),
  });
  await botRow(page, "Godwit").click();
  await seedCommand(own.url, (stamp, state) => ({
    type: "runRoutineNow",
    id: routine.id,
    listedOn: state.connection.hello,
    stamp,
  }));
  const runs = tasksOf(page, "Godwit").locator('[data-testid="routine-runs"][data-unread="true"]');
  await expect(runs).toHaveCount(1);
  await runs.click();
  await tasksOf(page, "Godwit").locator("li[data-run]").getByTestId("task").click();
  const answer = reply(page, "are in.");
  await expect(answer).toBeVisible();
  await expect(transcript(page).locator(".exchange-text")).toContainText("morning tides");
  await expect(cards(answer)).toHaveCount(1);
  await expect(cards(transcript(page))).toHaveCount(1);
  expect(site.seen).toEqual([]);
});

test("#4314: another bot's message and the brief a bot starts a task with show no card; the reply to the brief does", async ({
  page,
}) => {
  await newBot(page, "Ruff");
  const link = `[lock times](${site.origin}/locks)`;
  const call = async (tool: string, input: Record<string, string>) => {
    await field(page).fill(`Routine tool ${tool} ${JSON.stringify(input)}`);
    await field(page).press("Enter");
    await expect(field(page)).toHaveValue("");
  };

  // The brief of a task the bot starts, and its reply there.
  const words = `Say these words: The ${link} changed.`;
  await call("start_task", { handoff: "task", title: "Lock times", message: words });
  const started = transcript(page).getByTestId("started-task-card");
  await expect(started.locator(".state")).toHaveText("Done");
  await started.getByRole("button", { name: "Open Lock times" }).click();
  const brief = transcript(page).getByTestId("task-brief");
  await expect(brief.getByRole("link", { name: "lock times" })).toHaveCount(1);
  await expect(cards(reply(page, "changed."))).toHaveText([site.host]);
  await expect(cards(transcript(page))).toHaveCount(1);

  // Another bot's message, drawn as a reply once its card is open: its link, and no card.
  await seedBot(own.url, "Knot");
  await newBot(page, "Dotterel");
  await call("message_bot", { bot: "Knot", message: `The ${link} changed.` });
  // The bot asks before changes, as New bot makes one: its message goes once the person allows it.
  const approval = transcript(page).getByTestId("approval-card");
  await approval.getByRole("button", { name: "Allow", exact: true }).click();
  await expect(approval).toHaveAttribute("data-state", "allowed");
  const messaged = transcript(page).getByTestId("messaged-card");
  const summary = messaged.locator(":scope > summary");
  await expect(summary).toHaveAccessibleName("Messaged Knot: The lock times changed. Replied.");
  await summary.click();
  await messaged.getByRole("button", { name: "Open this message in Knot's task" }).click();
  const received = transcript(page).getByTestId("received-card");
  await expect(received).toContainText("changed.");
  await expect(received.getByRole("link", { name: "lock times" })).toHaveCount(1);
  await expect(cards(transcript(page))).toHaveCount(0);
  expect(site.seen).toEqual([]);
});

test("#4314: copying a reply with its card gives what copying the reply alone gives, and Copy text its words", async ({
  page,
}) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await newBot(page, "Whimbrel");
  const words = `The [lock keeper's notes](${site.origin}/notes) say high water is at noon.`;
  const message = await botSays(page, words, "at noon.");
  const card = cards(message);
  await expect(card).toHaveCount(1);
  const clipboard = () =>
    page.evaluate(async () => {
      const out: Record<string, string> = {};
      for (const item of await navigator.clipboard.read())
        for (const type of item.types) out[type] = await (await item.getType(type)).text();
      return out;
    });
  const md = message.locator(".bubble > [data-markdown]");
  // Out of the message box, whose own copy is the browser's.
  await message.locator(".msg").focus();
  /** Select from the start of the reply's words to the end of `last`, and copy it. */
  const copyTo = async (last: Locator) => {
    await page.evaluate(() => navigator.clipboard.writeText("Nothing copied yet."));
    const end = await last.elementHandle();
    await md.evaluate((start, end) => {
      getSelection()!.setBaseAndExtent(start, 0, end!, end!.childNodes.length);
    }, end);
    await page.keyboard.press("ControlOrMeta+C");
    await expect
      .poll(async () => (await clipboard())["text/plain"])
      .not.toBe("Nothing copied yet.");
    return clipboard();
  };
  const alone = await copyTo(md);
  expect(alone["text/plain"]).toContain("The lock keeper's notes say high water is at noon.");
  const withCard = await copyTo(card);
  expect(withCard).toEqual(alone);
  expect(withCard["text/plain"]).not.toContain(site.host);
  // Copy text, under More, copies the reply's words as the engine keeps them.
  await message.locator(".msg > .bubble").hover();
  await message.getByTestId("message-actions").getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Copy text" }).click();
  await expect.poll(async () => (await clipboard())["text/plain"]).toBe(words);
  expect(site.seen).toEqual([]);
});
