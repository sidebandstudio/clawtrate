// "Ask before changes" over the engine: on for a bot made with no choice sent; a press turns it off
// in the bot's record, which a second window reads; a press turns it on again. A bot made in New bot
// or first setup as it opens works without asking, and one made with "Ask me first" asks.

import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { BridgeClientMessage, BridgeCommand } from "../packages/core/src/index.ts";
import { briefWords } from "./brief-words.ts";
import { seedBot } from "./seed.ts";
import { openBotSettings } from "./bot-settings-page.ts";
import { CREW, MOORINGS, SAID, startScriptEngine } from "./script-engine.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;

async function decide(card: Locator, name: "Allow" | "Deny") {
  const button = card.getByRole("button", { name, exact: true });
  await button.scrollIntoViewIfNeeded();
  await expect(button).toBeEnabled();
  await expect(button).not.toHaveAttribute("data-arriving", "");
  await button.click();
}

async function askFirst(page: Page, name: string, url = URL) {
  await page.goto(url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${name}(,|$)`) })
    .click();
  await expect(page.getByTestId("transcript")).toBeVisible();
  const pane = page.getByTestId("work-panel");
  if (!(await pane.isVisible())) await page.keyboard.press("ControlOrMeta+\\");
  await openBotSettings(page);
  return pane.getByTestId("bot-settings").getByRole("switch", { name: "Ask before changes" });
}

test("Ask before changes: on for a bot made with no choice sent, off from the record in a second window", async ({
  page,
  context,
}) => {
  await seedBot(URL, "Heron");
  const row = await askFirst(page, "Heron");
  await expect(row).toBeChecked();
  await expect(page.getByTestId("bot-ask-first-line")).toHaveText(
    "Heron asks you before it changes anything or runs a command that changes something, unless that was already allowed. It can change entries in its apps without asking. You can undo that under What changed.",
  );

  await row.click();
  await expect(row).not.toBeChecked();
  await expect(row).toBeEnabled();
  const off = "Heron can change or delete files and run commands without checking with you.";
  await expect(page.getByTestId("bot-ask-first-line")).toHaveText(off);

  const other = await context.newPage();
  const second = await askFirst(other, "Heron");
  await expect(second).not.toBeChecked();
  await expect(other.getByTestId("bot-ask-first-line")).toHaveText(off);

  await row.click();
  await expect(row).toBeChecked();
  await expect(second).toBeChecked();
});

type Create = Extract<BridgeCommand, { type: "createBot" }>;

/** Every Create the page sends from here on, as it goes to the host. */
function creates(page: Page): Create[] {
  const sent: Create[] = [];
  page.on("websocket", (socket) =>
    socket.on("framesent", ({ payload }) => {
      const { command } = JSON.parse(String(payload)) as Partial<BridgeClientMessage>;
      if (command?.type === "createBot") sent.push(command);
    }),
  );
  return sent;
}

/** Each bot's setting, by its name, as the engine's record keeps it. Read once it has stopped. */
function kept(home: string): Record<string, string> {
  const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
  try {
    const rows = db.prepare("SELECT name, permissions FROM bots").all();
    return Object.fromEntries(rows.map((row) => [String(row.name), String(row.permissions)]));
  } finally {
    db.close();
  }
}

// "this Mac" on a Mac; Linux isn't named, so neither is the computer.
const FREE =
  /^It can change or delete files and run commands on (this Mac|the computer this bot runs on) without checking with you\.$/;
const FIRST_FREE = "This bot can change or delete files and run commands without asking.";

for (const first of [false, true])
  for (const asks of [false, true])
    test(`#6564: a bot made in ${first ? "first setup, its starter with it," : "New bot"} ${asks ? 'with "Ask me first" chosen asks before it changes a file and messages a teammate' : "as it opens changes a file and messages a teammate with no approval card"}`, async ({
      page,
    }) => {
      const own = await startScriptEngine();
      try {
        // A bot already there, so New bot opens as itself and not as first-bot setup.
        if (!first) await seedBot(own.url, "Kestrel");
        const sent = creates(page);
        await page.goto(own.url);
        await expect(page.getByTestId("plus")).toBeVisible();
        await page.keyboard.press("ControlOrMeta+n");
        const dialog = page.getByTestId("new-bot");
        await expect(
          dialog.getByRole("heading", { name: first ? "Make your first bot" : "New bot" }),
        ).toBeVisible();
        await dialog.getByRole("textbox", { name: "Name" }).fill("Wren");
        await dialog.getByRole("textbox", { name: "What is it for?" }).fill("Keeps the plan.");
        if (!first) await dialog.getByRole("button", { name: "Next" }).click();
        await dialog
          .getByRole("radiogroup", { name: first ? "Subscription" : "Subscriptions" })
          .getByRole("radio")
          .first()
          .click();
        const asking = dialog.getByRole("radiogroup", { name: "Ask before changes" });
        const ask = asking.getByRole("radio", { name: "Ask me first" });
        const free = asking.getByRole("radio", { name: "Let it work without asking" });
        await expect(free).toBeChecked();
        await expect(ask).not.toBeChecked();
        const line = dialog.getByText(first ? FIRST_FREE : FREE);
        await expect(line).toBeVisible();
        if (asks) {
          if (first) await dialog.getByRole("button", { name: "Ask me first" }).click();
          else await ask.click();
          await expect(ask).toBeChecked();
          await expect(line).toHaveCount(0);
        }
        if (first)
          await dialog
            .getByRole("group", { name: "Add starter bots too" })
            .getByRole("checkbox", { name: /^Sol\b/ })
            .check();
        // The first request goes as the bot's first message (#3734).
        await dialog.getByRole("textbox", { name: "First request" }).fill("Tidy the plan.");
        await dialog.getByTestId("create").click();
        await expect(dialog).toHaveCount(0);

        // The choice shown is sent in words, for the starter too.
        const permissions = asks ? "ask" : "full";
        expect(sent.map(({ name, permissions }) => [name, permissions])).toEqual(
          (first ? ["Wren", "Sol"] : ["Wren"]).map((name) => [name, permissions]),
        );

        const transcript = page.getByTestId("transcript");
        const approval = page.getByTestId("approval-card");
        if (asks) {
          await expect(approval).toContainText("plan.md");
          await expect(transcript.getByText(SAID.tidied)).toHaveCount(0);
          await decide(approval, "Allow");
        }
        await expect(transcript.getByText(SAID.tidied)).toBeVisible();

        if (first) await seedBot(own.url, "Kestrel");
        const field = page.getByTestId("composer-input");
        await field.fill("Message the harbour crew.");
        await field.press("Enter");
        const got = () => own.turns.filter((turn) => briefWords(turn) === CREW.message).length;
        if (asks) {
          const card = page.locator('[data-testid="approval-card"][data-state="pending"]');
          await expect(card).toContainText(CREW.prompt);
          expect(got()).toBe(0);
          await decide(card, "Allow");
        }
        await expect.poll(got).toBe(1);
        await expect(page.getByTestId("messaged-card")).toHaveCount(1);
        if (!asks) await expect(approval).toHaveCount(0);

        // The record keeps it, and the bot that was made with no choice still asks.
        await own.drop();
        expect(kept(own.home)).toEqual({
          Kestrel: "ask",
          Wren: permissions,
          ...(first && { Sol: permissions }),
        });
      } finally {
        await own.stop();
      }
    });

test("#6765: the second bot keeps the choice shown beside its job and the first still asks", async ({
  page,
}) => {
  const own = await startScriptEngine();
  try {
    const sent = creates(page);
    await page.goto(own.url);
    await expect(page.getByTestId("plus")).toBeVisible();
    const dialog = page.getByTestId("new-bot");
    const line = dialog.getByTestId("permission-line");
    const next = dialog.getByRole("button", { name: "Next" });
    const back = dialog.getByRole("button", { name: "Back to the picture" });
    const open = async (name: string) => {
      await page.keyboard.press("ControlOrMeta+n");
      await dialog.getByRole("textbox", { name: "Name" }).fill(name);
      await dialog.getByRole("textbox", { name: "What is it for?" }).fill("Keeps the plan.");
    };
    const create = async () => {
      await dialog.getByTestId("create").click();
      await expect(dialog).toHaveCount(0);
    };

    await open("Wren");
    await dialog
      .getByRole("radiogroup", { name: "Subscription" })
      .getByRole("radio")
      .first()
      .click();
    await dialog.getByRole("radio", { name: "Ask me first" }).click();
    await create();

    await open("Heron");
    await expect(line).toHaveText(FREE);
    await next.click();
    await expect(dialog.getByRole("radio", { name: "Let it work without asking" })).toBeChecked();
    await dialog.getByRole("radio", { name: "Ask me first" }).click();
    await back.click();
    await expect(line).toHaveText(
      "Heron asks you before it changes anything or runs a command that changes something.",
    );
    await next.click();
    await expect(dialog.getByRole("radio", { name: "Ask me first" })).toBeChecked();
    await create();

    await open("Kestrel");
    await expect(line).toHaveText(FREE);
    await next.click();
    await expect(line).toHaveText(FREE);
    await create();
    expect(sent.map(({ name, permissions }) => [name, permissions])).toEqual([
      ["Wren", "ask"],
      ["Heron", "ask"],
      ["Kestrel", "full"],
    ]);
    await own.drop();
    expect(kept(own.home)).toEqual({ Wren: "ask", Heron: "ask", Kestrel: "full" });
  } finally {
    await own.stop();
  }
});

test("#6564: bots that are there keep their setting when the engine starts again and another bot is made", async ({
  page,
}) => {
  const own = await startScriptEngine();
  try {
    await seedBot(own.url, "Heron");
    await seedBot(own.url, "Kestrel", "full");
    await own.drop();
    expect(kept(own.home)).toEqual({ Heron: "ask", Kestrel: "full" });
    await own.back();
    await seedBot(own.url, "Wren", "full");
    await expect(await askFirst(page, "Heron", own.url)).toBeChecked();
    await expect(await askFirst(page, "Kestrel", own.url)).not.toBeChecked();
    await own.drop();
    expect(kept(own.home)).toEqual({ Heron: "ask", Kestrel: "full", Wren: "full" });
  } finally {
    await own.stop();
  }
});

test("#4168: a bot's message to another waits for the person's yes on one card, which opens on the whole message as it will be sent, and a declined task isn't started", async ({
  page,
}) => {
  const own = await startScriptEngine();
  try {
    await seedBot(own.url, "Kestrel");
    await seedBot(own.url, "Heron");
    await page.goto(own.url);
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Heron(,|$)/ })
      .click();
    await page.getByTestId("composer-input").fill("Message the harbour crew.");
    await page.getByTestId("composer-input").press("Enter");
    const approval = page.getByTestId("approval-card");
    await expect(approval).toContainText(CREW.prompt);
    // A message to another bot is on screen whole from the start: nothing to open first.
    await expect(approval.locator(".request-full")).toHaveAttribute("open", "");
    await expect(approval.locator(".request-inset code")).toBeVisible();
    await expect(approval.locator(".request-inset code")).toHaveText(
      CREW.message.replace("\u202E", "[U+202E]").replace("\u202C", "[U+202C]"),
    );
    const hidden =
      "This has characters that don't show, or that change the order of the text. Each is written here as its code, such as [U+202E]. They're sent as they are.";
    await expect(approval).toContainText(hidden);

    // Nothing is sent before the yes; after it, once, exactly as the card showed it.
    const sent = () => own.turns.filter((turn) => briefWords(turn) === CREW.message).length;
    expect(sent()).toBe(0);
    await decide(approval, "Allow");
    await expect(approval).toHaveAttribute("data-state", "allowed");
    await expect.poll(sent).toBe(1);
    await expect(page.getByTestId("messaged-card")).toHaveCount(1);
    await expect(approval).toHaveCount(1);
    // The closed card still says what it said of the message, under it.
    await approval.locator("summary").first().click();
    await expect(approval.locator(".request-resolved-body").getByText(hidden)).toBeVisible();

    // A later task's card names its title, and opens on the title and the whole message.
    await page.getByTestId("composer-input").fill("Start a second mooring task.");
    await page.getByTestId("composer-input").press("Enter");
    const second = page.locator('[data-testid="approval-card"][data-state="pending"]');
    await expect(second).toContainText(`Start a new task of its own: ${MOORINGS.title}`);
    // That one goes to no other bot, so its card opens on a press.
    await expect(second.locator(".request-full")).not.toHaveAttribute("open");
    await second.getByText("Show full request", { exact: true }).click();
    await expect(second.locator(".request-full")).toHaveAttribute("open", "");
    await expect(second.locator(".request-inset code")).toBeVisible();
    expect(await second.locator(".request-inset code").textContent()).toBe(
      `${MOORINGS.title}\n\n${MOORINGS.message}`,
    );
    await decide(second, "Deny");
    const started = page.getByTestId("started-task-card");
    await expect(
      page
        .getByTestId("transcript")
        .locator('.msg[data-role="assistant"]')
        .getByText("The person declined this. Nothing was done."),
    ).toBeVisible();
    await expect(started).toHaveCount(1);
    await expect(started).toContainText("Find the ropes");
  } finally {
    await own.stop();
  }
});
