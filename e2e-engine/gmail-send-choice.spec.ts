// The owner's choice of Off or Ask for a bot's email (#4244), through Settings on an engine of its
// own (accounts-engine.ts) with a stand-in Google: its sign-in and its Gmail are the engine's test
// server (packages/engine/test/google-server.ts), and every address is at example.com. The bot is
// scripted: "#send" has it call the engine's send_gmail tool. What happened is read from the app,
// from what the stand-in Gmail took, and from the engine's record once it has stopped.

import { expect, test, type Page } from "@playwright/test";
import { googleHost } from "../apps/desktop/src/host/google.ts";
import { googleServer } from "../packages/engine/test/google-server.ts";
import { startAccountsEngine } from "./accounts-engine.ts";
import { settingsPage } from "./settings-page.ts";

const DESK = "desk@example.com";
const SEND = "#send";
const ASKED = "I asked to send it.";
const STOPPED = "Sending was stopped before this email went.";
const EMAIL = {
  account: DESK,
  to: ["ferry@example.com"],
  subject: "Ferry times",
  body: "The ferry leaves at six.",
};

const botRow = (page: Page, name: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}(,|$)`) });
const transcript = (page: Page) => page.getByTestId("transcript");
const cards = (page: Page) => transcript(page).getByTestId("mail-card");
const title = (page: Page) => cards(page).last().getByRole("heading", { level: 2 });

/** The bot's chat, and a message in it that has the bot ask to send. */
async function asks(page: Page, bot: string) {
  await botRow(page, bot).click();
  const field = page.getByTestId("composer-input");
  await field.fill(SEND);
  await field.press("Enter");
}

/** The account's page in Settings, on the bot's tab. */
async function accountPage(page: Page, bot: string) {
  await page.keyboard.press("ControlOrMeta+,");
  await settingsPage(page).getByRole("button", { name: "Connections", exact: true }).click();
  await page.getByTestId("connections").getByRole("button").filter({ hasText: DESK }).click();
  const shown = page.getByTestId("connections-account");
  await shown.getByRole("tab", { name: bot, exact: true }).click();
  return shown;
}

test("#4244: Ask in Settings lets the bot ask for one exact email and nothing leaves before Send; an email still waiting when its sending is stopped says so, for Off, Off and back to Ask, and a disconnect", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const google = await googleServer();
  const engine = await startAccountsEngine(
    { claude: true, codex: true },
    { google: { ...google.google, groups: ["mail"] } },
  );
  try {
    let calls = 0;
    engine.plays.push((text) =>
      text === SEND
        ? [
            { type: "tool", id: `send-${++calls}`, tool: "send_gmail", input: EMAIL },
            { type: "say", pieces: [ASKED] },
          ]
        : undefined,
    );
    google.fake.address = DESK;
    const accounts = googleHost(engine.owner, google.browser);
    const signedIn = await accounts.signIn(
      { kind: "connection.connect", groups: ["mail"] },
      { remote: false },
      new AbortController().signal,
    );
    if (signedIn.kind !== "connected") throw new Error(`sign-in ended ${signedIn.kind}`);
    const { connectionId } = signedIn;
    for (const name of ["Wren", "Moss"]) {
      const { made } = await engine.owner.command("bot.create", { name, job: "", agent: "codex" });
      await expect.poll(() => engine.owner.bot(made[0]!)?.status).toBe("ready");
    }
    // This build's app doesn't offer the choice by itself yet: the check turns it on.
    await page.addInitScript(() => Object.assign(window, { clawtrateTestSendAsk: true }));
    await engine.openAsOwner(page);

    // A new bot's Send is Off. Ask asks nothing, and is this bot's alone.
    let shown = await accountPage(page, "Wren");
    const send = () => shown.getByRole("combobox", { name: "Send email" });
    const drafts = () => shown.getByRole("switch", { name: "Save drafts", exact: true });
    /** One choice at a time: the next waits until the last was answered. */
    const choose = async (mode: "off" | "ask") => {
      await expect(send()).not.toHaveAttribute("aria-busy");
      await send().selectOption(mode);
      await expect(send()).toHaveValue(mode);
    };
    const pressDrafts = async () => {
      await expect(drafts()).not.toHaveAttribute("aria-busy");
      await drafts().click();
    };
    const leaveSettings = async () => {
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("connections")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("composer-input")).toBeVisible();
    };
    await expect(send()).toHaveValue("off");
    await choose("ask");
    await expect(shown.getByText("Requires your approval every time.")).toBeVisible();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    // The draft grant the engine keeps beside it is Ask, which lets it save none.
    await expect(drafts()).toHaveAttribute("aria-checked", "false");
    await shown.getByRole("tab", { name: "Moss", exact: true }).click();
    await expect(send()).toHaveValue("off");
    await leaveSettings();

    // The bot's next call opens a card with the exact email, and nothing leaves before Send.
    await asks(page, "Wren");
    await expect(title(page)).toHaveText("Send this email?");
    const letter = cards(page).last().getByRole("article", { name: "The email" });
    for (const words of [DESK, "ferry@example.com", EMAIL.subject, EMAIL.body])
      await expect(letter).toContainText(words);
    expect(google.fake.api).toEqual([]);
    await cards(page).last().getByRole("button", { name: "Send", exact: true }).click();
    await expect(title(page)).toHaveText("Sent");
    expect(google.fake.sent).toHaveLength(1);

    // Off while one waits closes it, and back to Ask doesn't open it again or change what it says.
    await asks(page, "Wren");
    await expect(title(page)).toHaveText("Send this email?");
    shown = await accountPage(page, "Wren");
    await expect(send()).toHaveValue("ask");
    await choose("off");
    await expect(shown.getByText("Requires your approval every time.")).toBeVisible();
    await choose("ask");
    await leaveSettings();
    await botRow(page, "Wren").click();
    await expect(title(page)).toHaveText("Not sent");
    await expect(cards(page).last()).toContainText(STOPPED);
    await expect(cards(page).last().getByRole("button")).toHaveCount(0);

    // Save drafts Off takes sending with it, asked first; the email that waits closes the same way.
    shown = await accountPage(page, "Wren");
    await pressDrafts();
    await expect(drafts()).toHaveAttribute("aria-checked", "true");
    await expect(send()).toHaveValue("ask");
    await leaveSettings();
    await asks(page, "Wren");
    await expect(title(page)).toHaveText("Send this email?");
    shown = await accountPage(page, "Wren");
    await pressDrafts();
    const question = page.getByRole("alertdialog", { name: "Turn off drafts and sending?" });
    await question.getByRole("button", { name: "Turn off both" }).click();
    await expect(drafts()).toHaveAttribute("aria-checked", "false");
    await expect(send()).toHaveValue("off");
    await choose("ask");
    await leaveSettings();
    await botRow(page, "Wren").click();
    await expect(cards(page).last()).toContainText(STOPPED);

    // The account disconnected while one waits.
    await asks(page, "Wren");
    await expect(title(page)).toHaveText("Send this email?");
    const ended = await accounts.disconnect(connectionId, engine.shellSequence(), async () => true);
    expect(ended.kind).toBe("disconnected");
    await expect(title(page)).toHaveText("Not sent");
    await expect(cards(page).last()).toContainText(STOPPED);
    expect(google.fake.sent).toHaveLength(1);

    await engine.close();
    expect(
      engine
        .record("SELECT action_json FROM requests WHERE id LIKE 'mail-%' ORDER BY created_at")
        .map(
          (row) => (JSON.parse(String(row.action_json)) as { mail: { state: string } }).mail.state,
        ),
    ).toEqual(["sent", "refused", "refused", "refused"]);
  } finally {
    await engine.remove();
    await google.close();
  }
});
