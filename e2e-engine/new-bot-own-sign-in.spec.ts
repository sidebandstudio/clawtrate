// New bot on an engine where Codex and a subscription added for it, Fieldwork, are signed in or out
// each on its own (#6485): what New bot offers is each one's own sign-in, the bot is made on the one
// chosen, by the engine's own record, and its first turn runs in that one's folder. Everything is
// scripted (`accounts-engine.ts`): no real program, account or sign-in.

import { realpathSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { EngineClient } from "../packages/engine-client/src/index.ts";
import { REPLY, startAccountsEngine } from "./accounts-engine.ts";
import { command } from "./seed.ts";
import { settingsPage } from "./settings-page.ts";

const ASK = "Pack for the field trip.";
type Engine = Awaited<ReturnType<typeof startAccountsEngine>>;

/** Adds a subscription of `agent` called Fieldwork, signed in or out in the folder it was given. */
async function addFieldwork(engine: Engine, agent: "claude" | "codex", signedIn: boolean) {
  const has = () =>
    engine.owner.subscriptions()?.find((each) => each.agent === agent && each.name === "Fieldwork");
  await engine.owner.command("subscription.add", { agent, name: "Fieldwork", home: null });
  await expect.poll(() => has()?.id).toBeDefined();
  const { id } = has()!;
  const folder = join(realpathSync(engine.home), "subscriptions", id);
  if (signedIn) engine.namedIn.add(folder);
  return { id, folder, account: `${agent}:${id}` };
}

/** A bot already there, on Codex's own: New bot is then the one with a Runs on step. */
const makeOtto = (url: string) =>
  command(url, ({ connection }) => ({
    ...{ type: "createBot", name: "Otto", avatar: null, account: null, provider: "codex" },
    ...{ model: "default", effort: null, job: "Keeps the notes." },
    stamp: { gatewayId: connection.gatewayId, target: connection.target },
  }));

async function openNewBot(page: Page) {
  await expect(page.getByTestId("composer-input")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+n");
  const dialog = page.getByTestId("new-bot");
  await expect(dialog).toBeVisible();
  return {
    dialog,
    row: (account: string) => dialog.locator(`[data-value="${account}"]`),
    create: dialog.getByTestId("create"),
  };
}

/** New bot at its Runs on step, for Juniper. */
async function runsOn(page: Page) {
  const opened = await openNewBot(page);
  const { dialog } = opened;
  await dialog.getByRole("textbox", { name: "Name" }).fill("Juniper");
  await dialog.getByRole("textbox", { name: "What is it for?" }).fill("Plans field trips.");
  await dialog.getByRole("button", { name: "Next" }).click();
  await expect(dialog.getByRole("heading", { name: "Runs on" })).toBeVisible();
  return opened;
}

const CAN = "aria-disabled";
const CHOSEN = "aria-checked";

/** Juniper on `subscription` in the record, its one turn there, and the folder its agent was given. */
async function madeOn(page: Page, engine: Engine, subscription: string, home: string | undefined) {
  await expect(page.getByTestId("new-bot")).toHaveCount(0);
  await expect(page.getByTestId("transcript").getByText(REPLY, { exact: true })).toHaveCount(1);
  expect(engine.opened).toEqual([{ agent: "codex", home }]);
  await engine.close();
  expect(
    engine.record(
      `SELECT bots.agent, bots.subscription, turns.status, turns.subscription_id AS ran, messages.text
         FROM bots JOIN tasks ON tasks.bot_id = bots.id JOIN turns ON turns.task_id = tasks.id
         JOIN messages ON messages.id = turns.message_id WHERE bots.name = 'Juniper'`,
    ),
  ).toEqual([{ agent: "codex", subscription, status: "finished", ran: subscription, text: ASK }]);
}

/** Sends the first request with Create. */
async function createAndAsk(dialog: Awaited<ReturnType<typeof openNewBot>>["dialog"]) {
  await dialog.getByRole("textbox", { name: "First request" }).fill(ASK);
  await dialog.getByRole("button", { name: "Create and ask" }).click();
}

for (const first of [false, true])
  test(`#6485: with only the added subscription signed in, ${first ? "first setup" : "New bot"} makes the bot on it and its first turn runs there`, async ({
    page,
  }) => {
    const engine = await startAccountsEngine(
      { claude: false, codex: false },
      { namedSignedIn: false },
    );
    try {
      const fieldwork = await addFieldwork(engine, "codex", true);
      const url = await engine.openAsOwner(page);
      if (first) {
        // The welcome lists each agent's own sign-in alone: past it, Add a bot opens first setup.
        await page.getByRole("button", { name: "Skip for now" }).click();
        await page.getByRole("button", { name: "Add a bot" }).click();
        await expect(page.getByRole("heading", { name: "Make your first bot" })).toBeVisible();
        await page.getByTestId("new-bot").getByRole("textbox", { name: "Name" }).fill("Juniper");
      } else {
        await makeOtto(url);
        await runsOn(page);
      }
      const dialog = page.getByTestId("new-bot");
      const row = (account: string) => dialog.locator(`[data-value="${account}"]`);
      await expect(row(fieldwork.account)).not.toHaveAttribute(CAN, "true");
      await expect(row(fieldwork.account)).toHaveAccessibleName(/^Codex\s·\sFieldwork$/);
      await expect(row("codex:codex")).toHaveAttribute(CAN, "true");
      await expect(row("codex:codex")).toHaveAccessibleName("Codex, Not signed in");
      await expect(row(fieldwork.account)).toHaveAttribute(CHOSEN, "true");
      await dialog.getByRole("textbox", { name: "First request" }).fill(ASK);
      await dialog.getByTestId("create").click();
      await madeOn(page, engine, fieldwork.id, fieldwork.folder);
    } finally {
      await engine.remove();
    }
  });

test("#6485: with only Codex's own signed in, the added subscription can't be chosen, and the bot is made on Codex's own", async ({
  page,
}) => {
  const engine = await startAccountsEngine(
    { claude: false, codex: true },
    { namedSignedIn: false },
  );
  try {
    const fieldwork = await addFieldwork(engine, "codex", false);
    await makeOtto(await engine.openAsOwner(page));
    const { dialog, row } = await runsOn(page);
    await expect(row(fieldwork.account)).toHaveAccessibleName(
      /^Codex\s·\sFieldwork, Not signed in$/,
    );
    await expect(row(fieldwork.account)).toHaveAttribute(CAN, "true");
    await row(fieldwork.account).click({ force: true });
    await expect(row("codex:codex")).toHaveAttribute(CHOSEN, "true");
    await createAndAsk(dialog);
    await madeOn(page, engine, "codex", undefined);
  } finally {
    await engine.remove();
  }
});

test("#6485: both signed in and named alike, the choice outlives a restart, and a sign-out holds the same draft until its own sign-in", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const engine = await startAccountsEngine(
    { claude: true, codex: true },
    { namedSignedIn: false, signInHere: true },
  );
  try {
    const fieldwork = await addFieldwork(engine, "codex", true);
    const other = await addFieldwork(engine, "claude", true);
    await makeOtto(await engine.openAsOwner(page));
    const { dialog, row, create } = await runsOn(page);
    for (const account of [fieldwork.account, other.account, "codex:codex", "claude:claude"])
      await expect(row(account)).not.toHaveAttribute(CAN, "true");
    await expect(row(other.account)).toHaveAccessibleName(/^Claude Code\s·\sFieldwork$/);
    // The last bot's is chosen first; the person changes it.
    await expect(row("codex:codex")).toHaveAttribute(CHOSEN, "true");
    await row(fieldwork.account).click();
    await dialog.getByRole("textbox", { name: "First request" }).fill(ASK);

    // The engine starts again and looks again: the same choice, still signed in.
    await engine.restart();
    await expect(create).toBeEnabled();
    await expect(row(fieldwork.account)).toHaveAttribute(CHOSEN, "true");

    // Fieldwork alone is signed out, and the engine looks.
    engine.namedIn.delete(fieldwork.folder);
    const app = engine.ownerHost().client as EngineClient;
    await app.call("agents.look", { subscription: fieldwork.id, fresh: true });
    await expect(row(fieldwork.account)).toHaveAccessibleName(/Not signed in$/);
    await expect(row(fieldwork.account)).toHaveAttribute(CHOSEN, "true");
    await expect(create).toBeDisabled();
    await expect(dialog).toContainText(
      /Codex\s·\sFieldwork isn't signed in on this Mac, so it can't run this bot\./,
    );

    // Its own page signs it in; New bot opens again as it was left.
    await dialog.getByRole("button", { name: "Sign in", exact: true }).click();
    const settings = settingsPage(page);
    const card = settings.getByTestId("subscription-sign-in");
    await expect(card).toContainText("Sign in with the account for Fieldwork.");
    await card.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect.poll(() => engine.here.length).toBe(1);
    expect(engine.asked.at(-1)).toMatchObject({ agent: "codex", home: fieldwork.folder });
    engine.here[0]!.finish("codex");
    await settings.getByRole("button", { name: "Back to Providers" }).click();
    await expect(settings.locator(`li:has([data-account="${fieldwork.account}"])`)).toContainText(
      "Signed in",
    );
    await page.keyboard.press("Escape");

    const again = await openNewBot(page);
    await expect(again.row(fieldwork.account)).toHaveAttribute(CHOSEN, "true");
    await expect(again.dialog.getByRole("textbox", { name: "First request" })).toHaveValue(ASK);
    await expect(again.create).toBeEnabled();
    expect(app.state.bots.map(({ name }) => name)).toEqual(["Otto"]);
    await again.create.click();
    await madeOn(page, engine, fieldwork.id, fieldwork.folder);
  } finally {
    await engine.remove();
  }
});
