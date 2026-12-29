// A bot asks to send an email from a Google account (#4108), through the app on an engine of its
// own (accounts-engine.ts) with a stand-in Google: its sign-in and its Gmail are the engine's test
// server (packages/engine/test/google-server.ts), and every address is at example.com. The bot is
// scripted: "#send" has it call the engine's send_gmail tool, and "#send-files" the same with a
// file of its folder. What happened is read from the app,
// from what the stand-in Gmail took, and from the engine's record once it has stopped.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { googleHost } from "../apps/desktop/src/host/google.ts";
import { googleServer } from "../packages/engine/test/google-server.ts";
import { COMPUTER, startAccountsEngine } from "./accounts-engine.ts";

type AccountsEngine = Awaited<ReturnType<typeof startAccountsEngine>>;

const DESK = "desk@example.com";
const SEND = "#send";
const SEND_FILES = "#send-files";
const ASKED = "I asked to send it.";
const CSV = Buffer.from("rack,used\nOne,61%\nTwo,48%\n");
const EMAIL = {
  account: DESK,
  to: ["ferry@example.com"],
  bcc: ["keeper@example.com"],
  subject: "Ferry times",
  body: "The ferry leaves at six.",
};

const botRow = (page: Page, name: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}(,|$)`) });
const transcript = (page: Page) => page.getByTestId("transcript");
const raw = (text: string) => Buffer.from(text, "base64url").toString("utf8");

async function say(page: Page, text: string) {
  const field = page.getByTestId("composer-input");
  await field.fill(text);
  await field.press("Enter");
}

/** An engine with the stand-in Google, its account connected by the owner, and a bot, Wren. */
async function withAccount() {
  const google = await googleServer();
  const engine = await startAccountsEngine(
    { claude: true, codex: true },
    { google: { ...google.google, groups: ["mail"] } },
  );
  // "#send": the bot asks to send `EMAIL`, then says so.
  let asks = 0;
  engine.plays.push((text) =>
    text === SEND || text === SEND_FILES
      ? [
          {
            type: "tool",
            id: `send-${++asks}`,
            tool: "send_gmail",
            input: text === SEND ? EMAIL : { ...EMAIL, files: ["Disk use.csv"] },
          },
          { type: "say", pieces: [ASKED] },
        ]
      : undefined,
  );
  google.fake.address = DESK;
  const accounts = googleHost(engine.owner, google.browser);
  const account = await accounts.signIn(
    { kind: "connection.connect", groups: ["mail"] },
    { remote: false },
    new AbortController().signal,
  );
  if (account.kind !== "connected") throw new Error(`sign-in ended ${account.kind}`);
  const { made } = await engine.owner.command("bot.create", {
    name: "Wren",
    job: "",
    agent: "codex",
  });
  const botId = made[0]!;
  await expect.poll(() => engine.owner.bot(botId)?.status).toBe("ready");
  /** The same account under another address, connected again by the owner: its grants are kept. */
  const rename = async (address: string) => {
    google.fake.address = address;
    const again = await accounts.signIn(
      { kind: "connection.reconnect", connectionId: account.connectionId, groups: ["mail"] },
      { remote: false },
      new AbortController().signal,
    );
    if (again.kind !== "connected") throw new Error(`sign-in ended ${again.kind}`);
  };
  const send = (mode: "ask" | "off") =>
    engine.owner.command("grant.set", {
      connectionId: account.connectionId,
      botId,
      capability: "send",
      mode,
      reviewed: engine.shellSequence(),
    });
  /** Writes `bytes` at `name` in Wren's folder. */
  const write = (name: string, bytes: Buffer) =>
    writeFileSync(join(engine.home, "bots", botId, name), bytes);
  return { google, engine, rename, send, write };
}

/** The email states the engine recorded, oldest first. */
const recorded = (engine: AccountsEngine) =>
  engine
    .record("SELECT action_json FROM requests WHERE id LIKE 'mail-%' ORDER BY created_at")
    .map((row) => (JSON.parse(String(row.action_json)) as { mail: { state: string } }).mail.state);

test("#4108: the bot asks, the email shows whole, Send sends it once and Sent follows Gmail's receipt; a paired app has no Send, and Send Off refuses", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const { google, engine, send } = await withAccount();
  const second = await browser.newPage();
  try {
    await engine.openAsOwner(page);
    await botRow(page, "Wren").click();

    // A new bot's Send is Off: the bot is refused, with no card, and nothing reaches Gmail.
    await say(page, SEND);
    await expect(transcript(page).getByText(ASKED, { exact: true })).toBeVisible();
    await expect(transcript(page).getByTestId("mail-card")).toHaveCount(0);
    expect(google.fake.api).toEqual([]);

    await send("ask");
    await engine.openPaired(second);
    await botRow(second, "Wren").click();
    await say(page, SEND);

    // One card with the whole email: account, recipients, Bcc, subject and text.
    const card = transcript(page).getByTestId("mail-card");
    await expect(card.getByRole("heading", { level: 2 })).toHaveText("Send this email?");
    const letter = card.getByRole("article", { name: "The email" });
    for (const words of [DESK, "ferry@example.com", "keeper@example.com", EMAIL.body])
      await expect(letter).toContainText(words);
    await expect(letter.getByRole("heading", { level: 3 })).toHaveText(EMAIL.subject);

    // The paired app, on a computer nobody said is theirs, shows the same email, says who can send
    // it, and offers no Send: only Don't send.
    const away = transcript(second).getByTestId("mail-card");
    await expect(away.getByRole("heading", { level: 2 })).toHaveText("Waiting for approval");
    await expect(away).toContainText(
      `Only the person who connected ${DESK} can send this email. If that's you, use Clawtrate on ${COMPUTER}, or mark this device as yours there.`,
    );
    await expect(away.getByRole("button")).toHaveText(["Don’t send"]);
    expect(google.fake.sent).toEqual([]);

    // The owner sends it: once, exactly as shown, and both apps read Sent from the record.
    await card.getByRole("button", { name: "Send", exact: true }).click();
    await expect(card.getByRole("heading", { level: 2 })).toHaveText("Sent");
    await expect(card).toContainText(`Gmail confirmed it went from ${DESK}.`);
    await expect(away.getByRole("heading", { level: 2 })).toHaveText("Sent");
    await expect(transcript(page).getByText(ASKED, { exact: true })).toHaveCount(2);
    expect(google.fake.sent).toHaveLength(1);
    const message = raw(google.fake.sent[0]!);
    expect(message).toContain(
      `From: ${DESK}\r\nTo: ferry@example.com\r\nBcc: keeper@example.com\r\nSubject: Ferry times\r\n`,
    );

    await engine.close();
    expect(recorded(engine)).toEqual(["sent"]);
    // Every attempt, the refused one too, and nothing of the email.
    const log = engine.record(
      "SELECT capability, outcome, item_count FROM connection_log ORDER BY id",
    );
    expect(log).toEqual([
      { capability: "send", outcome: "blocked", item_count: 0 },
      { capability: "send", outcome: "ok", item_count: 1 },
    ]);
    const kept = JSON.stringify(engine.record("SELECT * FROM connection_log"));
    for (const words of ["ferry@example.com", "Ferry times", EMAIL.body])
      expect(kept).not.toContain(words);
  } finally {
    await second.close();
    await engine.remove();
    await google.close();
  }
});

test("#4177: after a press on Send or Don't send, by keyboard or mouse, focus is on the card's result, and a card answered elsewhere takes none", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const { google, engine, send } = await withAccount();
  const second = await browser.newPage();
  try {
    await send("ask");
    await engine.openAsOwner(page);
    await botRow(page, "Wren").click();
    await engine.openPaired(second);
    await botRow(second, "Wren").click();
    const cards = transcript(page).getByTestId("mail-card");
    const asked = (count: number) =>
      expect(transcript(page).getByText(ASKED, { exact: true })).toHaveCount(count);

    // Send by keyboard: focus goes to the result.
    await say(page, SEND);
    const first = cards.nth(0);
    const sendButton = first.getByRole("button", { name: "Send", exact: true });
    await expect(sendButton).toBeEnabled();
    await sendButton.focus();
    await page.keyboard.press("Enter");
    await expect(first.getByRole("heading", { level: 2 })).toHaveText("Sent");
    await expect(first.locator(".mail-line")).toBeFocused();
    await asked(1);

    // Don't send by keyboard on the paired app: focus goes to its result there. The owner's app,
    // with focus on Send and no press, gives its result none.
    await say(page, SEND);
    const next = cards.nth(1);
    await next.getByRole("button", { name: "Send", exact: true }).focus();
    const away = transcript(second).getByTestId("mail-card").nth(1);
    const decline = away.getByRole("button", { name: "Don’t send" });
    await expect(decline).toBeEnabled();
    await decline.focus();
    await second.keyboard.press("Space");
    await expect(away.getByRole("heading", { level: 2 })).toHaveText("Not sent");
    await expect(away.locator(".mail-line")).toBeFocused();
    await expect(next.getByRole("heading", { level: 2 })).toHaveText("Not sent");
    await expect(next.getByRole("button")).toHaveCount(0);
    await expect(next.locator(".mail-line")).not.toBeFocused();
    await asked(2);

    // Don't send by mouse: focus goes to the result.
    await say(page, SEND);
    const last = cards.nth(2);
    const byMouse = last.getByRole("button", { name: "Don’t send" });
    await expect(byMouse).toBeEnabled();
    await expect(byMouse).not.toHaveAttribute("data-arriving", "");
    await byMouse.click();
    await expect(last.getByRole("heading", { level: 2 })).toHaveText("Not sent");
    await expect(last).toContainText("It was declined.");
    await expect(last.locator(".mail-line")).toBeFocused();
    expect(google.fake.sent).toHaveLength(1);
  } finally {
    await second.close();
    await engine.remove();
    await google.close();
  }
});

test("#5578: Enter held since the message was sent sends no email when the keyboard gets to Send, and a new Enter sends it once", async ({
  page,
}) => {
  const { google, engine, send } = await withAccount();
  try {
    await send("ask");
    await engine.openAsOwner(page);
    await botRow(page, "Wren").click();
    await page.getByTestId("composer-input").fill(SEND);
    await page.keyboard.down("Enter");
    const card = transcript(page).getByTestId("mail-card");
    const button = card.getByRole("button", { name: "Send", exact: true });
    await button.focus();
    for (let count = 0; count < 5; count++) await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    // No press is on its way: the card still takes one.
    await expect(button).toBeEnabled();
    await expect(button).not.toHaveAttribute("aria-disabled", "true");
    expect(google.fake.sent).toEqual([]);
    await page.keyboard.press("Enter");
    await expect(card.getByRole("heading", { level: 2 })).toHaveText("Sent");
    expect(google.fake.sent).toHaveLength(1);
  } finally {
    await engine.remove();
    await google.close();
  }
});

test("#4146: once the owner says another computer is theirs, Send turns off and the card open there closes; with Send on again it sends the next email once", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const { google, engine, send } = await withAccount();
  const second = await browser.newPage();
  try {
    await send("ask");
    await engine.openAsOwner(page);
    await botRow(page, "Wren").click();
    const paired = await engine.openPaired(second);
    await botRow(second, "Wren").click();
    await say(page, SEND);
    const here = transcript(page).getByTestId("mail-card");
    const there = transcript(second).getByTestId("mail-card");
    await expect(there.first().getByRole("button")).toHaveText(["Don’t send"]);

    const devices = (await engine.owner.read("devices.list", {})) as { id: string }[];
    expect(devices).toHaveLength(1);
    const { code } = (await paired.call("device.owner.ask")) as { code: string };
    await engine.owner.call("device.owner.set", {
      deviceId: devices[0]!.id,
      ownerDevice: true,
      code,
    });
    // Marking it turns every bot's Send off: the email that waited closes, and nothing is sent.
    for (const card of [there.first(), here.first()])
      await expect(card.getByRole("heading", { level: 2 })).toHaveText("Not sent");
    expect(google.fake.sent).toEqual([]);

    await send("ask");
    await say(page, SEND);
    await expect(there).toHaveCount(2);
    await expect(there.last().getByRole("heading", { level: 2 })).toHaveText("Send this email?");
    await expect(there.last().getByRole("button")).toHaveText(["Send", "Don’t send"]);
    await there.last().getByRole("button", { name: "Send", exact: true }).click();
    for (const card of [there.last(), here.last()])
      await expect(card.getByRole("heading", { level: 2 })).toHaveText("Sent");
    expect(google.fake.sent).toHaveLength(1);
    const letter = await there.last().getByRole("article", { name: "The email" }).innerText();
    const [head, body] = raw(google.fake.sent[0]!).split("\r\n\r\n");
    for (const words of [DESK, "ferry@example.com", "keeper@example.com", EMAIL.subject]) {
      expect(letter).toContain(words);
      expect(head).toContain(words);
    }
    expect(letter).toContain(EMAIL.body);
    expect(Buffer.from(body!, "base64").toString("utf8")).toBe(EMAIL.body);

    await engine.close();
    expect(recorded(engine)).toEqual(["refused", "sent"]);
    const log = engine.record(
      "SELECT capability, outcome, item_count FROM connection_log ORDER BY id",
    );
    expect(log).toContainEqual({ capability: "device.mark", outcome: "ok", item_count: 0 });
    expect(log.filter((row) => row.capability === "send" && row.outcome === "ok")).toEqual([
      { capability: "send", outcome: "ok", item_count: 1 },
    ]);
  } finally {
    await second.close();
    await engine.remove();
    await google.close();
  }
});

test("#4108: an email whose account was renamed after it was shown is voided and needs a new approval; a send Gmail refuses reads Not sent", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { google, engine, rename, send } = await withAccount();
  try {
    await send("ask");
    await engine.openAsOwner(page);
    await botRow(page, "Wren").click();
    const cards = transcript(page).getByTestId("mail-card");

    // The account is renamed after the card showed the email: Send sends nothing, and says so.
    await say(page, SEND);
    await expect(cards.last().getByRole("heading", { level: 2 })).toHaveText("Send this email?");
    await rename("quay@example.com");
    await cards.last().getByRole("button", { name: "Send", exact: true }).click();
    await expect(cards.first().getByRole("heading", { level: 2 })).toHaveText("Not sent");
    await expect(cards.first()).toContainText("This email can't be sent any more.");
    await expect(cards.first().getByRole("button")).toHaveCount(0);
    expect(google.fake.sent).toEqual([]);

    // Named as before and asked again: a new card, and only its own approval sends it.
    await rename(DESK);
    await say(page, SEND);
    await expect(cards).toHaveCount(2);
    await expect(cards.last().getByRole("heading", { level: 2 })).toHaveText("Send this email?");
    await cards.last().getByRole("button", { name: "Send", exact: true }).click();
    await expect(cards.last().getByRole("heading", { level: 2 })).toHaveText("Sent");
    expect(google.fake.sent).toHaveLength(1);

    // Gmail refuses the next one: the card reads Not sent, from the record, and it is not tried again.
    google.fake.apiStatus = 400;
    await say(page, SEND);
    await expect(cards).toHaveCount(3);
    await cards.last().getByRole("button", { name: "Send", exact: true }).click();
    await expect(cards.last().getByRole("heading", { level: 2 })).toHaveText("Not sent");
    await expect(cards.last()).toContainText(`Nothing went from ${DESK}.`);
    expect(google.fake.api.filter((each) => each.endsWith("/messages/send"))).toHaveLength(2);

    await engine.close();
    expect(recorded(engine)).toEqual(["voided", "sent", "not-sent"]);
    expect(engine.record("SELECT outcome, item_count FROM connection_log ORDER BY id")).toEqual([
      { outcome: "denied", item_count: 0 },
      { outcome: "ok", item_count: 1 },
      { outcome: "failed", item_count: 0 },
    ]);
  } finally {
    await engine.remove();
    await google.close();
  }
});

test("#4108: an engine that stops while Gmail holds the email reads Not confirmed when it starts again, and never sends it again", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { google, engine, send } = await withAccount();
  try {
    await send("ask");
    await engine.openAsOwner(page);
    await botRow(page, "Wren").click();
    const card = transcript(page).getByTestId("mail-card");
    await say(page, SEND);
    await expect(card.getByRole("heading", { level: 2 })).toHaveText("Send this email?");

    // Gmail takes the email and has not answered when the engine stops.
    google.fake.holdSend = true;
    await card.getByRole("button", { name: "Send", exact: true }).click();
    await expect(card.getByRole("heading", { level: 2 })).toHaveText("Sending…");
    await expect.poll(() => google.fake.sent.length).toBe(1);
    await engine.restart();
    google.fake.holdSend = false;

    // Started again on the same record, the app reads what the engine settled.
    await expect(card.getByRole("heading", { level: 2 })).toHaveText("Not confirmed");
    await expect(card).toContainText(
      "Gmail didn't say whether it went, so check Sent in Gmail before sending it again.",
    );
    await expect(card.getByRole("button")).toHaveCount(0);

    await engine.close();
    expect(recorded(engine)).toEqual(["unconfirmed"]);
    expect(google.fake.api.filter((each) => each.endsWith("/messages/send"))).toHaveLength(1);
    expect(google.fake.sent).toHaveLength(1);
  } finally {
    await engine.remove();
    await google.close();
  }
});

test("#4176: an email's file opens from its card beside the chat, and Send sends it with the same bytes, once", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { google, engine, send, write } = await withAccount();
  try {
    await send("ask");
    write("Disk use.csv", CSV);
    await engine.openAsOwner(page);
    await botRow(page, "Wren").click();
    await say(page, SEND_FILES);

    const card = transcript(page).getByTestId("mail-card");
    await expect(card.getByRole("heading", { level: 2 })).toHaveText("Send this email?");
    const files = card
      .getByRole("article", { name: "The email" })
      .getByRole("group", { name: "Files" });
    await files
      .getByRole("button", { name: /^Disk use\.csv, CSV, .*Open in the Work pane\.$/ })
      .click();
    // The engine's copy, read through the app: the bot's bytes, drawn as a table.
    const work = page.getByRole("complementary", { name: "Work" });
    await expect(work.getByRole("heading", { level: 3 })).toHaveText("Disk use.csv");
    for (const words of ["rack", "One", "61%", "48%"]) await expect(work).toContainText(words);
    expect(google.fake.sent).toEqual([]);

    await card.getByRole("button", { name: "Send", exact: true }).click();
    await expect(card.getByRole("heading", { level: 2 })).toHaveText("Sent");
    await expect(transcript(page).getByText(ASKED, { exact: true })).toBeVisible();
    // Once, to the upload address, with the file's own bytes; and its file still opens.
    expect(google.fake.api.filter((each) => each.endsWith("/messages/send"))).toEqual([
      "POST /upload/gmail/v1/users/me/messages/send",
    ]);
    const message = raw(google.fake.sent[0]!);
    expect(message).toContain('filename="Disk use.csv"');
    const part = message.split('filename="Disk use.csv"\r\n\r\n')[1]!.split("\r\n--")[0]!;
    expect(Buffer.from(part.replaceAll("\r\n", ""), "base64")).toEqual(CSV);
    await expect(files.getByRole("button", { name: /^Disk use\.csv, CSV/ })).toBeVisible();

    await engine.close();
    expect(recorded(engine)).toEqual(["sent"]);
  } finally {
    await engine.remove();
    await google.close();
  }
});
