// How a message goes while a turn runs, on the engine: queued after the turn, held behind a
// question, sent as a steer, or started as a task of its own, through the screens as they are. The
// web host's scripted agent plays the script its message picks
// (apps/desktop/src/engine/scripted-agents.ts), and it cannot steer: the engine gives a message sent
// into its running turn a turn of its own, after it (packages/engine/src/turns/commands.ts,
// "message.send"). Each check makes a bot of its own.

import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { devRunDir } from "../apps/desktop/src/host/runtime.ts";
import { stopChild } from "../e2e/global-setup.ts";
import { answerRow } from "./answers.ts";
import { cleanUpEngine, engineRecord, startEngineHost } from "./global-setup.ts";
import { seedBot } from "./seed.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;
const ROOT = join(import.meta.dirname, "..");
const transcript = (page: Page) => page.getByTestId("transcript");
const field = (page: Page) => page.getByTestId("composer-input");
const shelf = (page: Page) => page.getByTestId("shelf-row");
const tasksOf = (page: Page, bot: string) => page.getByRole("list", { name: `${bot}'s tasks` });
const botRow = (page: Page, bot: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${bot}(,|$)`) });
const said = (page: Page, text: string) => transcript(page).getByText(text, { exact: true });
/** Scrolls to a choice and presses it once it takes a press: one that just moved waits (#7286). */
async function pressStill(choice: Locator) {
  await choice.scrollIntoViewIfNeeded();
  await choice.focus();
  await choice.click({ scroll: "none" });
}

/** The scripted replies: to a message that asks for nothing, to an approval, to a question. */
const HELLO = "Hello from the scripted bot.";
const HOSE = "The hose is on.";
const WATERED = "Watered the bed you chose.";

/** A new bot's page, open on its main conversation, once its transcript has loaded. */
async function newBot(page: Page, bot: string, url = URL): Promise<void> {
  await seedBot(url, bot);
  await page.goto(url);
  await botRow(page, bot).click();
  await expect(
    transcript(page).getByRole("heading", {
      level: 2,
      name: /^(Send a message to start|Nothing here yet)$/,
    }),
  ).toBeVisible();
}

/** Words typed and sent with `keys`, once the composer has taken them. */
async function send(page: Page, text: string, keys = "Enter"): Promise<void> {
  await field(page).fill(text);
  await field(page).press(keys);
  await expect(field(page)).toHaveValue("");
}

/**
 * Enter on the words in the composer until it takes them. The field empties as a send starts,
 * before the host has taken it; an Enter in that moment is not taken and the words stay, and the
 * person sends them again, as this does.
 */
async function enterUntilTaken(page: Page): Promise<void> {
  await expect(async () => {
    if ((await field(page).inputValue()) !== "") await field(page).press("Enter");
    await expect(field(page)).toHaveValue("", { timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
}

/** A file in the composer, once it is attached: words with it are a message, never an answer. */
async function attachNotes(page: Page): Promise<void> {
  await page
    .locator('.composer input[type="file"]')
    .setInputFiles([{ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("notes") }]);
  await expect(page.locator(".composer .attachments .chip:not([aria-busy=true])")).toHaveCount(1);
}

/** A turn that waits on an approval card until it is answered; the card. */
async function approvalTurn(page: Page): Promise<Locator> {
  await send(page, "Ask for approval");
  const card = page.getByTestId("approval-card");
  await expect(card).toContainText("Turn on the hose?");
  return card;
}

const allow = (card: Locator) => card.getByRole("button", { name: "Allow", exact: true }).click();

type Row = { text: string; turn: string | null; status: string | null };

/**
 * From the record an engine of `run` left once it stopped: the person's messages of the task that
 * holds `first`, in the engine's order, each with its own turn's id and status.
 */
function recorded(run: string, first: string): Row[] {
  const path = join(devRunDir(ROOT, `e2e-${run}-engine`), "engine", "record.sqlite");
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const { task_id } = db
      .prepare("SELECT task_id FROM messages WHERE role = 'person' AND text = ?")
      .get(first) as { task_id: string };
    return db
      .prepare(
        `SELECT m.text AS text, t.id AS turn, t.status AS status
           FROM messages m LEFT JOIN turns t ON t.message_id = m.id
          WHERE m.task_id = ? AND m.role = 'person' ORDER BY m.ordinal`,
      )
      .all(task_id)
      .map((row) => ({ ...(row as Row) }));
  } finally {
    db.close();
  }
}

/** Each turn's `turn.began` and `turn.ended`, by the engine's own order of events. */
function turnSpans(run: string): Map<string, { began: number; ended: number }> {
  const path = join(devRunDir(ROOT, `e2e-${run}-engine`), "engine", "record.sqlite");
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const spans = new Map<string, { began: number; ended: number }>();
    const rows = db
      .prepare(
        `SELECT sequence, kind, json_extract(payload_json, '$.turnId') AS turn FROM events
          WHERE kind IN ('turn.began', 'turn.ended') ORDER BY sequence`,
      )
      .all() as { sequence: number; kind: string; turn: string }[];
    for (const row of rows) {
      const span = spans.get(row.turn) ?? { began: -1, ended: -1 };
      if (row.kind === "turn.began") span.began = row.sequence;
      else span.ended = row.sequence;
      spans.set(row.turn, span);
    }
    return spans;
  } finally {
    db.close();
  }
}

test("F-061: Send when it's done holds a message on the shelf and runs it once the turn ends", async ({
  page,
}) => {
  await newBot(page, "Lovage");
  const card = await approvalTurn(page);
  await send(page, "And then the roses", "Alt+Enter");
  await expect(page.getByTestId("announcer")).toHaveText("Waiting for your approval");
  const row = shelf(page).filter({ hasText: "And then the roses" });
  await expect(row).toContainText("Waiting for your approval");
  await expect(row.getByRole("button")).toHaveText(["Edit", "Cancel"]);
  // Not sent while the turn goes on: it is not in the conversation.
  await expect(said(page, "And then the roses")).toHaveCount(0);

  await allow(card);
  await expect(row).toHaveCount(0);
  await expect(said(page, HOSE)).toHaveCount(1);
  await expect(said(page, "And then the roses")).toHaveCount(1);
  await expect(said(page, HELLO)).toHaveCount(1);
  await expect(page.getByTestId("status-line")).toHaveCount(0);
});

test("F-106: under After, three quick messages each start a turn of their own, in order, each with its own reply; again after a reload", async ({
  page,
}) => {
  // A host of its own: the engine's record is read once it has stopped.
  const record = engineRecord();
  const quick = ["Also the photos folder.", "And the music folder.", "Then send me a summary."];
  try {
    const host = await startEngineHost(record, process.env.CLAWTRATE_E2E_STATIC!);
    await newBot(page, "Chervil", host.url);
    const card = await approvalTurn(page);
    // The agent can't steer, so the engine queues: the mode is Queue, and Enter queues.
    await field(page).fill(quick[0]!);
    await expect(page.getByRole("button", { name: "How to send: After" })).toBeVisible();
    for (const text of quick) {
      await field(page).fill(text);
      await enterUntilTaken(page);
    }
    await expect(shelf(page)).toHaveCount(3);
    for (const text of quick) await expect(shelf(page).filter({ hasText: text })).toHaveCount(1);

    await allow(card);
    await expect(shelf(page)).toHaveCount(0);
    const shown = async () => {
      for (const text of quick) await expect(said(page, text)).toHaveCount(1);
      await expect(said(page, HELLO)).toHaveCount(3);
      await expect(said(page, HOSE)).toHaveCount(1);
    };
    await shown();
    await expect(botRow(page, "Chervil")).not.toHaveAccessibleName(/working/);
    await page.reload();
    await botRow(page, "Chervil").click();
    await shown();

    // By the engine's record: each message is a finished turn of its own, in the order sent, and
    // each turn begins only after the one before it has ended (the engine's own event order).
    await page.goto("about:blank");
    await stopChild(host.child);
    const rows = recorded(record.run, "Ask for approval");
    expect(rows.map((row) => [row.text, row.status])).toEqual(
      ["Ask for approval", ...quick].map((text) => [text, "finished"]),
    );
    expect(new Set(rows.map((row) => row.turn)).size).toBe(4);
    const spans = turnSpans(record.run);
    const order = rows.map((row) => spans.get(row.turn!)!);
    for (const span of order) expect(span.began).toBeLessThan(span.ended);
    for (let i = 1; i < order.length; i++)
      expect(order[i]!.began).toBeGreaterThan(order[i - 1]!.ended);
  } finally {
    cleanUpEngine(record);
  }
});

test("F-106: Enter while the turn runs, on an agent that cannot steer, queues a turn of its own after it, never a steer", async ({
  page,
}) => {
  await newBot(page, "Borage");
  const card = await approvalTurn(page);
  await field(page).fill("Only the north bed.");
  await field(page).press("Enter");
  await expect(field(page)).toHaveValue("");
  const row = shelf(page).filter({ hasText: "Only the north bed." });
  await expect(row).toContainText("Waiting for your approval");
  // The approval it was sent beside is still waiting: the message closed nothing.
  await expect(card.getByRole("button", { name: "Allow", exact: true })).toBeVisible();
  await expect(said(page, "Only the north bed.")).toHaveCount(0);

  await allow(card);
  await expect(row).toHaveCount(0);
  await expect(said(page, "Only the north bed.")).toHaveCount(1);
  await expect(said(page, HELLO)).toHaveCount(1);
  // Nothing says it joined the turn.
  await expect(
    transcript(page)
      .locator(".msg-caption")
      .filter({ hasText: /^Steer/ }),
  ).toHaveCount(0);
});

test("F-468: a question holds a message typed while it is pending, and answering releases it", async ({
  page,
}) => {
  await newBot(page, "Mugwort");
  await send(page, "Ask me a question");
  const card = page.getByTestId("question-card");
  await expect(card).toHaveAttribute("data-state", "pending");
  await attachNotes(page);
  await field(page).fill("Also keep the seedlings warm.");
  await expect(page.getByRole("button", { name: "How to send: Wait" })).toBeVisible();
  await field(page).press("Enter");
  await expect(field(page)).toHaveValue("");
  await expect(page.getByTestId("announcer")).toHaveText("Message accepted");
  // On the engine it waits as a turn queued behind the question's, which can't be sent now.
  const row = shelf(page).filter({ hasText: "Also keep the seedlings warm." });
  await expect(row).toBeVisible();
  await expect(row.getByRole("button", { name: "Tell it now" })).toHaveCount(0);
  // Edit and Cancel come once the engine's own message replaces the row drawn on its way.
  await expect(row.getByRole("button")).toHaveText(["Edit", "Cancel"]);
  await expect(said(page, "Also keep the seedlings warm.")).toHaveCount(0);

  await card.getByRole("button", { name: "North bed" }).click();
  await expect(row).toHaveCount(0);
  await expect(said(page, WATERED)).toHaveCount(1);
  await expect(said(page, "Also keep the seedlings warm.")).toHaveCount(1);
  await expect(said(page, HELLO)).toHaveCount(1);
});

/** Another device opens the bot's chat, and its message there makes the bot ask. */
async function askedElsewhere(browser: Browser, bot: string): Promise<void> {
  const context = await browser.newContext();
  const other = await context.newPage();
  await other.goto(URL);
  await botRow(other, bot).click();
  await expect(field(other)).toBeEnabled();
  await send(other, "Ask me a question");
  await expect(other.getByTestId("question-card")).toHaveAttribute("data-state", "pending");
  await context.close();
}

test("#6328: words in the box as a question comes wait behind it as a message, after a reload too, and the question stays open", async ({
  page,
  browser,
}) => {
  await newBot(page, "Cicelywort");
  await field(page).fill("Also keep the seedlings warm.");
  await askedElsewhere(browser, "Cicelywort");
  const card = page.getByTestId("question-card");
  await expect(card).toHaveAttribute("data-state", "pending");
  const line = page.getByTestId("as-message");
  await expect(line).toContainText("This goes as a message, not as the answer.");

  await page.goto(URL);
  await botRow(page, "Cicelywort").click();
  await expect(card).toHaveAttribute("data-state", "pending");
  await expect(field(page)).toHaveValue("Also keep the seedlings warm.");
  await expect(line).toBeVisible();
  await field(page).press("Enter");
  await expect(field(page)).toHaveValue("");
  await expect(line).toHaveCount(0);
  const row = shelf(page).filter({ hasText: "Also keep the seedlings warm." });
  await expect(row).toContainText("Sends when it's done");
  await expect(card).toHaveAttribute("data-state", "pending");
  await expect(said(page, "Also keep the seedlings warm.")).toHaveCount(0);

  await card.getByRole("button", { name: "North bed" }).click();
  await expect(said(page, WATERED)).toHaveCount(1);
  await expect(row).toHaveCount(0);
  await expect(said(page, "Also keep the seedlings warm.")).toHaveCount(1);
  await expect(said(page, HELLO)).toHaveCount(1);
});

test("#6328: a file and words in the box as a question comes wait behind it as one message, and the question stays open", async ({
  page,
  browser,
}) => {
  await newBot(page, "Sorrelwort");
  await field(page).fill("Read these notes too.");
  await attachNotes(page);
  await askedElsewhere(browser, "Sorrelwort");
  const card = page.getByTestId("question-card");
  await expect(card).toHaveAttribute("data-state", "pending");
  // With a file they can't be the answer, so that isn't offered.
  await expect(page.getByTestId("as-message")).toHaveCount(0);
  await field(page).press("Enter");
  await expect(field(page)).toHaveValue("");
  await expect(page.locator(".composer .attachments .chip")).toHaveCount(0);
  const row = shelf(page).filter({ hasText: "Read these notes too." });
  await expect(row).toContainText("notes.txt");
  await expect(card).toHaveAttribute("data-state", "pending");

  await card.getByRole("button", { name: "North bed" }).click();
  await expect(said(page, WATERED)).toHaveCount(1);
  await expect(row).toHaveCount(0);
  await expect(said(page, "Read these notes too.")).toHaveCount(1);
});

test("#6328: Send as the answer sends the words in the box as the answer, and nothing waits", async ({
  page,
  browser,
}) => {
  await newBot(page, "Meadowrue");
  await field(page).fill("The herb bed");
  await askedElsewhere(browser, "Meadowrue");
  const card = page.getByTestId("question-card");
  await expect(card).toHaveAttribute("data-state", "pending");
  await page.getByRole("button", { name: "Send as the answer" }).click();
  await expect(page.getByTestId("as-message")).toHaveCount(0);
  await expect(field(page)).toHaveValue("");
  await expect(card).toHaveCount(0);
  await expect(said(page, "The herb bed")).toHaveCount(1);
  await expect(said(page, WATERED)).toHaveCount(1);
  await expect(shelf(page)).toHaveCount(0);
});

test("#6328: a message typed on in one window while another begins the answer waits as a message after a reload, and the other one answers", async ({
  page,
  browser,
}) => {
  await newBot(page, "Toadflaxwort");
  const second = await page.context().newPage();
  await second.goto(URL);
  await botRow(second, "Toadflaxwort").click();
  await expect(field(second)).toBeEnabled();
  await field(page).fill("Also keep the seedlings");
  await askedElsewhere(browser, "Toadflaxwort");
  const card = page.getByTestId("question-card");
  await expect(card).toHaveAttribute("data-state", "pending");
  await expect(second.getByTestId("question-card")).toHaveAttribute("data-state", "pending");
  await expect(field(second)).toHaveValue("");
  await field(second).fill("The herb bed");
  await field(page).fill("Also keep the seedlings warm.");

  await page.goto(URL);
  await botRow(page, "Toadflaxwort").click();
  await expect(card).toHaveAttribute("data-state", "pending");
  // Opened again, the box has the words of both windows (#5866). Together they are a message.
  await expect(field(page)).toHaveValue("Also keep the seedlings warm.\nThe herb bed");
  await expect(page.getByTestId("as-message")).toBeVisible();
  await field(page).press("Enter");
  await expect(field(page)).toHaveValue("");
  await expect(shelf(page).filter({ hasText: "Also keep the seedlings warm." })).toHaveCount(1);
  await expect(card).toHaveAttribute("data-state", "pending");

  await expect(second.getByTestId("as-message")).toHaveCount(0);
  await field(second).press("Enter");
  await expect(said(page, "The herb bed")).toHaveCount(1);
  await expect(said(page, WATERED)).toHaveCount(1);
  await expect(said(page, "Also keep the seedlings warm. The herb bed")).toHaveCount(1);
});

test("F-468: Send works at once after Stop and the question still takes an answer", async ({
  page,
}) => {
  await newBot(page, "Thyme");
  await send(page, "question");
  const card = page.getByTestId("question-card");
  await expect(card).toHaveAttribute("data-state", "pending");
  await page.getByRole("button", { name: "Stop Thyme" }).click();
  await expect(transcript(page).getByText(/^Stopped after/)).toBeVisible();
  await field(page).fill("Send the plan");
  await page.getByRole("button", { name: "How to send: Answer" }).click();
  await page.getByRole("menuitemradio", { name: "Send as message" }).click();
  await expect(page.getByRole("button", { name: "How to send: Message" })).toBeVisible();
  await expect(page.getByTestId("needs-you").locator(".shelf-text")).toHaveText(
    "Thyme asked you a question",
  );
  await expect(page.getByTestId("send")).toHaveAccessibleName("Send");
  await page.getByTestId("send").click();
  await expect(said(page, "Send the plan")).toHaveCount(1);
  await expect(said(page, HELLO)).toBeVisible();
  await card.getByRole("radio", { name: "North bed" }).click();
  await card.getByRole("button", { name: "Send as new message" }).click();
  await expect(card).toHaveCount(0);
  await expect(said(page, "North bed")).toBeVisible();
});

test("#6447: after Stop, Review and the shortcut go to the question the next run asks, and its answer leaves the earlier one open", async ({
  page,
}) => {
  await newBot(page, "Buckthorn");
  const cards = page.getByTestId("question-card");
  await send(page, "Ask me a question");
  await expect(cards).toHaveCount(1);
  // The message that waits asks the same question, with the same choices.
  await send(page, "Ask me a question again", "Alt+Enter");
  await expect(shelf(page).getByRole("button", { name: "Cancel" })).toBeVisible();
  await page.getByRole("button", { name: "Stop Buckthorn" }).click();
  await expect(cards).toHaveCount(2);
  const [earlier, live] = [cards.first(), cards.last()];
  await expect(earlier).toContainText(
    "This run ended. Your answer goes as a new message and waits until the current run is done.",
  );
  await expect(live).not.toContainText("This run ended.");
  await field(page).fill("Order more seeds");
  const north = live.getByRole("button", { name: "North bed" });
  await page.getByTestId("needs-you").getByRole("button", { name: "Review" }).click();
  await expect(north).toBeFocused();
  await expect(north).toBeInViewport({ ratio: 1 });
  // Opened again, and at phone width.
  await page.goto(URL);
  await botRow(page, "Buckthorn").click();
  await expect(cards).toHaveCount(2);
  await page.setViewportSize({ width: 390, height: 650 });
  await field(page).focus();
  await page.keyboard.press("ControlOrMeta+j");
  await expect(north).toBeFocused();
  await expect(north).toBeInViewport({ ratio: 1 });
  // A choice on the earlier one sends nothing by itself.
  await pressStill(earlier.getByRole("radio", { name: "South bed" }));
  await expect(earlier.getByRole("button", { name: "Send as new message" })).toBeEnabled();
  await expect(shelf(page).filter({ hasText: "South bed" })).toHaveCount(0);
  await pressStill(north);
  await expect(said(page, WATERED)).toHaveCount(1);
  // Said once. The earlier question still offers a choice of the same name.
  await expect(answerRow(page, "North bed")).toHaveCount(1);
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText("This run ended. Your answer goes as a new message.");
  await expect(field(page)).toHaveValue("Order more seeds");
});

test("#5356: words typed after Stop answer the open question, as while the bot waited for them", async ({
  page,
}) => {
  await newBot(page, "Fenugreek");
  await send(page, "question");
  const card = page.getByTestId("question-card");
  await expect(card).toHaveAttribute("data-state", "pending");
  await page.getByRole("button", { name: "Stop Fenugreek" }).click();
  await expect(transcript(page).getByText(/^Stopped after/)).toBeVisible();
  await expect(field(page)).toHaveAttribute("placeholder", "Type your answer, or pick one above");
  await field(page).fill("The herb bed");
  await expect(page.getByTestId("needs-you").locator(".shelf-text")).toHaveText(
    "Fenugreek asked a question. What you type here answers it.",
  );
  await field(page).press("Enter");
  await expect(card).toHaveCount(0);
  await expect(said(page, "The herb bed")).toHaveCount(1);
  await expect(said(page, HELLO)).toBeVisible();
  // Something follows the question now, so the next words are a message again.
  await expect(field(page)).toHaveAttribute("placeholder", "Message Fenugreek");
});

test("F-468: Wait explains that a queued message runs even if you stop before answering", async ({
  page,
}) => {
  await newBot(page, "Sage");
  await send(page, "question");
  const card = page.getByTestId("question-card");
  await expect(card).toHaveAttribute("data-state", "pending");
  await attachNotes(page);
  await field(page).fill("Send the plan");
  const notice = page.getByTestId("needs-you");
  await expect(notice).toContainText("Queued messages still run if you stop.");
  await page.getByRole("button", { name: "Wait", exact: true }).click();
  const queued = shelf(page).filter({ hasText: "Send the plan" });
  await expect(queued).toContainText("Sends when it's done");
  await expect(notice).toContainText("Queued messages still run if you stop.");
  await expect(said(page, "Send the plan")).toHaveCount(0);
  await page.getByRole("button", { name: "Stop Sage" }).click();
  await expect(queued).toHaveCount(0);
  await expect(said(page, "Send the plan")).toHaveCount(1);
  await expect(said(page, HELLO)).toBeVisible();
  await expect(card.getByRole("radio", { name: "North bed" })).toBeEnabled();
  await expect(page.getByTestId("send")).toHaveAccessibleName("Send");
});

test("F-468 F-097: a message queued behind a turn that is stopped runs once the stop lands", async ({
  page,
}) => {
  await newBot(page, "Bergamot");
  await send(page, "Please wait");
  await expect(said(page, "Working on it.")).toBeVisible();
  await send(page, "Then send me a summary.", "Alt+Enter");
  const row = shelf(page).filter({ hasText: "Then send me a summary." });
  await expect(row).toContainText("Sends when it's done");
  await page.getByRole("button", { name: "Stop Bergamot" }).click();
  // The engine's way: the stopped turn ends with its note, and the queued one then runs. (The
  // gateway left it on the shelf as Not sent.)
  await expect(transcript(page).getByText(/^Stopped after/)).toHaveCount(1);
  await expect(row).toHaveCount(0);
  await expect(said(page, "Then send me a summary.")).toHaveCount(1);
  await expect(said(page, HELLO)).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Stop Bergamot" })).toHaveCount(0);
});

test("#7429: holding Stop leaves the next run alone when the queued message starts", async ({
  page,
}) => {
  await newBot(page, "Salvia");
  await send(page, "Please wait");
  await expect(said(page, "Working on it.")).toBeVisible();
  await send(page, "Ask for approval", "Alt+Enter");
  await expect(shelf(page)).toContainText("Ask for approval");

  await page.keyboard.down("ControlOrMeta");
  await page.keyboard.down(".");
  const card = page.getByTestId("approval-card");
  await expect(card).toContainText("Turn on the hose?");
  await expect(page.getByTestId("stop")).toBeVisible();
  // The key is still down when the second run asks.
  await page.keyboard.down(".");
  await page.keyboard.up(".");
  await page.keyboard.up("ControlOrMeta");
  await allow(card);
  await expect(said(page, HOSE)).toHaveCount(1);
  await expect(transcript(page).getByText(/^Stopped after/)).toHaveCount(1);
});

test("F-468: a queued message cancelled never runs", async ({ page }) => {
  await newBot(page, "Calendula");
  const card = await approvalTurn(page);
  await send(page, "Water the tomatoes too.", "Alt+Enter");
  const row = shelf(page).filter({ hasText: "Water the tomatoes too." });
  await expect(row).toContainText("Waiting for your approval");
  await row.getByRole("button", { name: "Cancel" }).click();
  await expect(row).toHaveCount(0);
  await allow(card);
  await expect(said(page, HOSE)).toHaveCount(1);
  await expect(page.getByTestId("status-line")).toHaveCount(0);
  await expect(said(page, "Water the tomatoes too.")).toHaveCount(0);
  await expect(said(page, HELLO)).toHaveCount(0);
});

test("F-282: Start as new task runs the message in a new task under the same bot", async ({
  page,
}) => {
  await newBot(page, "Woundwort");
  await field(page).fill("Plan the next restore test.");
  await field(page).press("ControlOrMeta+Shift+Enter");
  await expect(page.getByTestId("announcer")).toHaveText("Started as a new task");
  await expect(field(page)).toHaveValue("");
  // The conversation it was typed in stays open, and holds nothing of it.
  await expect(page.getByRole("button", { name: "Woundwort. Show details." })).toBeVisible();
  await expect(said(page, "Plan the next restore test.")).toHaveCount(0);
  // The new task is the bot's one listed task: it holds the message, and the bot ran it there.
  const made = tasksOf(page, "Woundwort").getByTestId("task");
  await expect(made).toHaveCount(1);
  await made.click();
  await expect(made).toHaveAttribute("aria-current", "true");
  await expect(said(page, HELLO)).toHaveCount(1);
  // The task is named from its message, so its heading has the same words as the message.
  await expect(transcript(page).getByRole("heading", { level: 1 })).toHaveText(
    "Plan the next restore test.",
  );
  await expect(transcript(page).locator('.msg[data-role="user"]')).toHaveText([
    "Plan the next restore test.",
  ]);
});

test("#5888: a new task opened before Start as new task is answered stays open, and takes the next message", async ({
  page,
}) => {
  // The host's answer to the new task waits; everything else it says to the page comes.
  let asked: string | undefined;
  let release: (() => void) | undefined;
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const request = JSON.parse(String(message)) as { id: string; command?: { type: string } };
      if (request.command?.type === "createTask") asked = request.id;
      server.send(message);
    });
    server.onMessage((message) => {
      const { id } = JSON.parse(String(message)) as { id?: string };
      if (asked !== undefined && id === asked) release = () => ws.send(message);
      else ws.send(message);
    });
  });
  await newBot(page, "Dittander");
  await field(page).fill("Check the greenhouse door.");
  await field(page).press("ControlOrMeta+Shift+Enter");
  const made = tasksOf(page, "Dittander").getByTestId("task");
  await expect(made).toHaveCount(1);
  await made.click();
  await expect(made).toHaveAttribute("aria-current", "true");
  const mine = transcript(page).locator('.msg[data-role="user"]');
  await expect(mine).toHaveText(["Check the greenhouse door."]);
  await expect.poll(() => release !== undefined).toBe(true);
  release!();
  await expect(page.getByTestId("announcer")).toHaveText("Started as a new task");
  // A chat this window no longer holds would refuse it.
  await send(page, "And the window.");
  await expect(mine).toHaveText(["Check the greenhouse door.", "And the window."]);
  await expect(said(page, HELLO)).toHaveCount(2);
});

test("F-058: two tasks of one bot run at the same time", async ({ page }) => {
  await newBot(page, "Sedum");
  await send(page, "Please wait");
  await expect(said(page, "Working on it.")).toBeVisible();
  await page.getByRole("button", { name: "New task with Sedum", exact: true }).click();
  await expect(said(page, "Working on it.")).toHaveCount(0);
  await send(page, "Second of two at once.");
  // The second is answered and done while the first still runs.
  await expect(said(page, HELLO)).toHaveCount(1);
  await expect(
    tasksOf(page, "Sedum").getByTestId("task").filter({ hasText: "Second of two" }),
  ).toHaveAttribute("data-status", "done");
  await expect(botRow(page, "Sedum")).toHaveAccessibleName(/^Sedum, working/);
  // The first, in the main conversation, is stopped, so no other check waits on it.
  await tasksOf(page, "Sedum").getByTestId("main-task").click();
  await page.getByRole("button", { name: "Stop Sedum" }).click();
  await expect(page.getByRole("button", { name: "Stop Sedum" })).toHaveCount(0);
});
