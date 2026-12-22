// A named subscription added from Settings › Subscriptions, through the app, on an engine of its
// own (accounts-engine.ts) with scripted agents: Add a subscription, Codex, a name, and Add make
// one `subscription.add` with no folder named, so the engine makes a new, empty folder of its own;
// the new one's page opens, no bot moves and new bots still start where they did. A name another of
// that agent's has is refused under the field, with that plan and name. A bot adds one the same way
// with its tool, add_subscription, once the person allows its card; its line's Sign in opens the new one's page, and its Undo removes
// it with its folder. Signed in from that page, on its own folder by a stand-in that opens nothing,
// it reads Signed in, and the line has nothing left to undo.

import { expect, test, type Page } from "@playwright/test";
import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { startAccountsEngine } from "./accounts-engine.ts";
import { command } from "./seed.ts";
import { settingsPage } from "./settings-page.ts";

test("#4119: Settings adds a named subscription in a new, empty folder the engine makes, and opens its page", async ({
  page,
}) => {
  // Its folder is found signed out, as a new one is.
  const engine = await startAccountsEngine({ claude: true, codex: true }, { namedSignedIn: false });
  try {
    const url = await engine.openAsOwner(page);
    const { botId } = await command<{ botId: string }>(url, ({ connection }) => ({
      type: "createBot",
      name: "Tamsin",
      avatar: null,
      account: null,
      provider: "codex",
      model: "default",
      effort: null,
      job: "Keeps the notes in order.",
      stamp: { gatewayId: connection.gatewayId, target: connection.target },
    }));
    // Tamsin on screen first, as a person sees it: the app opens its first bot by itself when it
    // arrives, and a chat shown while Settings is open closes Settings.
    await expect(
      page.getByTestId("bot-list").getByRole("button", { name: "Tamsin", exact: true }),
    ).toBeVisible();

    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await settings
      .getByRole("button", { name: /^Subscriptions/ })
      .first()
      .click();
    await expect(settings.locator("#b-section-title")).toHaveText("Subscriptions");
    // Offered once the engine has looked at both agents and can start their sign-ins here.
    await settings.locator('[data-page="add-subscription"]').click();
    await expect(settings.locator("#b-section-title")).toHaveText("Add a subscription");
    const add = settings.getByTestId("add-subscription");
    await add.getByRole("radio", { name: "Codex" }).click();
    await add.getByRole("textbox", { name: "Name" }).fill("Work");
    await add.locator('[data-bs="add-subscription"]').click();

    await expect(settings.locator("#b-section-title")).toHaveText("Your ChatGPT plan · Work");
    // Its sign-in is the first thing there.
    await expect(settings.getByTestId("subscription-sign-in")).toContainText(
      "Sign in with the account for Work.",
    );
    const added = engine.owner.state.accounts.accounts.find(
      (each) => each.provider === "codex" && each.label === "Work",
    );
    expect(added).toBeDefined();
    const id = added!.id.slice("codex:".length);
    // The engine's own new folder, made for it alone and left empty.
    const folder = join(engine.home, "subscriptions", id);
    expect(statSync(folder).isDirectory()).toBe(true);
    expect(readdirSync(folder)).toEqual([]);
    // No bot moved, and new bots of Codex still start on its own.
    expect(engine.owner.bot(botId)).toMatchObject({ agent: "codex", subscription: "codex" });
    expect(added!.startsHere).toBeUndefined();

    // The same name again, in any case, is refused by the engine and said under the field.
    await settings.getByRole("button", { name: "Back to Subscriptions" }).click();
    await settings.locator('[data-page="add-subscription"]').click();
    await add.getByRole("radio", { name: "Codex" }).click();
    await add.getByRole("textbox", { name: "Name" }).fill("work");
    await add.locator('[data-bs="add-subscription"]').click();
    await expect(add.getByRole("alert")).toHaveText("You already have a ChatGPT plan called Work.");
    await expect(settings.locator("#b-section-title")).toHaveText("Add a subscription");
    expect(
      engine.owner.state.accounts.accounts.filter((each) => each.provider === "codex"),
    ).toHaveLength(2);
  } finally {
    await engine.remove();
  }
});

const botRow = (page: Page, name: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}(,|$)`) });

/** Ostrel, a bot on Codex, on screen, once it added a subscription named Side when asked. */
async function addedByBot(page: Page, engine: Awaited<ReturnType<typeof startAccountsEngine>>) {
  // "#call <tool> <json>": the bot calls that engine tool, then says what it answered.
  engine.plays.push((text) => {
    const called = /^#call (\S+) (.+)$/.exec(text);
    if (called === null) return undefined;
    const input = JSON.parse(called[2]!) as Record<string, unknown>;
    return [{ type: "tool", id: `call-${called[1]}`, tool: called[1]!, input, tell: true }];
  });
  const url = await engine.openAsOwner(page);
  const { botId } = await command<{ botId: string }>(url, ({ connection }) => ({
    type: "createBot",
    name: "Ostrel",
    avatar: null,
    account: null,
    provider: "codex",
    model: "default",
    effort: null,
    job: "Keeps the notes.",
    stamp: { gatewayId: connection.gatewayId, target: connection.target },
  }));
  await botRow(page, "Ostrel").click();
  const field = page.getByTestId("composer-input");
  const line = page.getByTestId("engine-line");
  await field.fill('#call add_subscription {"agent":"codex","name":"Side"}');
  await field.press("Enter");

  // The bot asks before changes: its card says what it would add, and nothing is before the yes.
  const card = page.locator('[data-testid="approval-card"][data-state="pending"]');
  await expect(card).toContainText('Add a subscription of Codex named "Side"');
  const { accounts } = engine.owner.state.accounts;
  expect(accounts.filter((each) => each.provider === "codex")).toHaveLength(1);
  expect(existsSync(join(engine.home, "subscriptions"))).toBe(false);
  await expect(line).toHaveCount(0);
  await card.getByRole("button", { name: "Allow", exact: true }).click();

  await expect(line.getByRole("status")).toHaveText("Ostrel added your ChatGPT plan · Side.");
  const answer = page
    .getByTestId("transcript")
    .locator('.msg[data-role="assistant"]')
    .getByText(
      /^Added your ChatGPT plan\s·\sSide, id \S+, in a new, empty folder Clawtrate made for it\./,
    );
  await expect(answer).toBeVisible();
  const id = String(/, id (\S+), /.exec(String(await answer.textContent()))?.[1]);
  return { botId, id, line, folder: join(engine.home, "subscriptions", id) };
}

test("#4119: a bot adds a named subscription with its tool, and its line's Undo removes it with its folder", async ({
  page,
}) => {
  test.setTimeout(120_000);
  // Its folder is found signed out, as a new one is until the person signs it in.
  const engine = await startAccountsEngine({ claude: true, codex: true }, { namedSignedIn: false });
  try {
    const { botId, id, line, folder } = await addedByBot(page, engine);
    expect(statSync(folder).isDirectory()).toBe(true);
    expect(readdirSync(folder)).toEqual([]);
    expect(engine.owner.bot(botId)).toMatchObject({ agent: "codex", subscription: "codex" });

    // Sign in opens its page in Settings, and starts nothing by itself.
    await line.getByRole("button", { name: /^Sign in: / }).click();
    const settings = settingsPage(page);
    await expect(settings.locator("#b-section-title")).toHaveText("Your ChatGPT plan · Side");
    expect(readdirSync(folder)).toEqual([]);
    // Never signed in, as its row in the list says.
    await settings.getByRole("button", { name: "Back to Subscriptions" }).click();
    await expect(settings.locator(`[data-account="codex:${id}"] .b-choice-sub`)).toHaveText(
      "Not signed in yet.",
    );
    await page.keyboard.press("Escape");
    await expect(settings.locator("#b-section-title")).toHaveCount(0);

    // Undo removes it, and its empty folder with it; the line says so, on every device.
    await line.getByRole("button", { name: /^Undo: / }).click();
    await expect(line.getByRole("status")).toHaveText("Your ChatGPT plan · Side was removed.");
    await expect(line.getByRole("button", { name: /^Undo/ })).toHaveCount(0);
    await expect.poll(() => existsSync(folder)).toBe(false);
    expect(engine.owner.bot(botId)).toMatchObject({ agent: "codex", subscription: "codex" });
  } finally {
    await engine.remove();
  }
});

test("#4119: one a bot added is signed in from its page: its row says Not signed in yet until then, and its line's Undo goes", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const engine = await startAccountsEngine(
    { claude: true, codex: true },
    { namedSignedIn: false, signInHere: true },
  );
  try {
    const { id, line, folder } = await addedByBot(page, engine);
    await expect(line.getByRole("button", { name: /^Undo: / })).toBeVisible();
    await line.getByRole("button", { name: /^Sign in: / }).click();
    const settings = settingsPage(page);
    const card = settings.getByTestId("subscription-sign-in");
    await expect(card).toContainText("Sign in with the account for Side.");
    await card.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(card).toContainText("Codex is signing you in");
    await expect.poll(() => engine.here.length).toBe(1);
    const home = realpathSync(folder);
    expect(engine.asked.at(-1)).toEqual({ agent: "codex", home, away: false });

    // While its sign-in runs it has still never been signed in.
    await settings.getByRole("button", { name: "Back to Subscriptions" }).click();
    const row = settings.locator(`li:has([data-account="codex:${id}"])`);
    await expect(row).toContainText("Not signed in yet.");
    engine.here[0]!.finish("codex");
    await expect(row).toContainText("Signed in");
    await expect(row).not.toContainText("Not signed in yet");
    await page.keyboard.press("Escape");
    await expect(settings.locator("#b-section-title")).toHaveCount(0);

    // Signed in, the add stays: nothing left to undo or to sign in on its line.
    await expect(line.getByRole("status")).toHaveText("Ostrel added your ChatGPT plan · Side.");
    await expect(line.getByRole("button")).toHaveCount(0);
  } finally {
    await engine.remove();
  }
});
