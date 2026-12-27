// How a message goes while a turn runs, on the engine: queued after the turn, held behind a
// question, sent as a steer, or started as a task of its own, through the screens as they are. The
// web host's scripted agent plays the script its message picks
// (apps/desktop/src/engine/scripted-agents.ts), and it cannot steer: the engine gives a message sent
// into its running turn a turn of its own, after it (packages/engine/src/turns/commands.ts,
// "message.send"). Each check makes a bot of its own.

import { expect, test, type Locator, type Page } from "@playwright/test";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { devRunDir } from "../apps/desktop/src/host/runtime.ts";
import { stopChild } from "../e2e/global-setup.ts";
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
  await expect(page.getByTestId("announcer")).toHaveText("Sends when it's done");
  const row = shelf(page).filter({ hasText: "And then the roses" });
  await expect(row).toContainText("Sends when it's done");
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
  await expect(row).toContainText("Sends when it's done");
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

  await card.getByRole("radio", { name: "North bed" }).click();
  await expect(row).toHaveCount(0);
  await expect(said(page, WATERED)).toHaveCount(1);
  await expect(said(page, "Also keep the seedlings warm.")).toHaveCount(1);
  await expect(said(page, HELLO)).toHaveCount(1);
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
  await card.getByRole("button", { name: "Reply as a new message" }).click();
  await card.getByRole("radio", { name: "North bed" }).click();
  await expect(
    transcript(page).locator('[data-role="user"]').filter({ hasText: "North bed" }),
  ).toHaveCount(0);
  await card.getByRole("button", { name: "Send as new message" }).click();
  await expect(card).toHaveCount(0);
  await expect(said(page, "North bed")).toBeVisible();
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
  await expect(field(page)).toHaveAttribute("placeholder", "Reply as a new message");
  await field(page).fill("The herb bed");
  await expect(page.getByTestId("needs-you").locator(".shelf-text")).toHaveText(
    "This run ended. Your answer starts a new run.",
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
  await expect(card.getByRole("button", { name: "Reply as a new message" })).toBeEnabled();
  await expect(card.getByRole("radio")).toHaveCount(0);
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

test("F-468: a queued message cancelled never runs", async ({ page }) => {
  await newBot(page, "Calendula");
  const card = await approvalTurn(page);
  await send(page, "Water the tomatoes too.", "Alt+Enter");
  const row = shelf(page).filter({ hasText: "Water the tomatoes too." });
  await expect(row).toContainText("Sends when it's done");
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

test("#6447: after Stop, Needs you, Review and the keyboard reach the new question and leave the draft alone", async ({
  page,
}) => {
  await seedBot(URL, "Maple");
  await newBot(page, "Aster");
  const cards = page.getByTestId("question-card");
  const paint = cards.filter({ hasText: "Choose a paint color." });
  const tape = cards.filter({ hasText: "Choose a tape color." });
  const blue = tape.getByRole("radio", { name: "Blue" });
  const review = page.getByTestId("needs-you").getByRole("button", { name: "Review" });
  await send(page, "Ask a paint question");
  await expect(paint).toBeVisible();
  await send(page, "Ask a tape question", "Alt+Enter");
  await expect(shelf(page).getByRole("button", { name: "Cancel" })).toBeVisible();
  await page.getByRole("button", { name: "Stop Aster" }).click();
  await expect(tape).toBeVisible();
  await field(page).fill("Order more brushes");
  await botRow(page, "Maple").click();
  await expect(tape).toHaveCount(0);
  await botRow(page, "Aster").click();
  await review.click();
  await expect(blue).toBeFocused();
  await expect(blue).toBeInViewport({ ratio: 1 });
  await expect(paint.getByRole("radio")).toHaveCount(0);
  await expect(paint.getByRole("button", { name: "Reply as a new message" })).toBeVisible();
  await page.reload();
  const row = page.getByTestId("rail-need").filter({ hasText: "Aster" });
  await expect(row).toHaveCount(1);
  await row.click();
  await expect(blue).toBeFocused();
  await expect(blue).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 390, height: 650 });
  await field(page).focus();
  await page.keyboard.press("ControlOrMeta+j");
  await expect(blue).toBeFocused();
  await expect(blue).toBeInViewport({ ratio: 1 });
  await expect(tape.getByRole("radio", { name: "Green" })).toBeInViewport({ ratio: 1 });
  await expect(tape.getByRole("textbox")).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Enter");
  await expect(said(page, "I marked the tape color.")).toHaveCount(1);
  await expect(said(page, "Blue")).toHaveCount(1);
  await expect(tape).toHaveCount(0);
  await expect(shelf(page)).toHaveCount(0);
  await expect(field(page)).toHaveValue("Order more brushes");
  await field(page).press("Enter");
  await expect(field(page)).toHaveValue("Order more brushes");
  await expect(said(page, "Order more brushes")).toHaveCount(0);
});

test("#6447: only a deliberate late reply queues and cancelling it leaves the typed answer for the live run", async ({
  page,
}) => {
  await newBot(page, "Pansy");
  await send(page, "Ask a paint question");
  const cards = page.getByTestId("question-card");
  const earlier = cards.filter({ hasText: "Choose a paint color." });
  const live = cards.filter({ hasText: "Choose a tape color." });
  await expect(earlier).toBeVisible();
  await send(page, "Ask a tape question", "Alt+Enter");
  await expect(shelf(page).getByRole("button", { name: "Cancel" })).toBeVisible();
  await page.getByRole("button", { name: "Stop Pansy" }).click();
  await expect(live).toBeVisible();
  await expect(earlier).toContainText("A reply waits until the current run ends.");
  await earlier.getByRole("button", { name: "Reply as a new message" }).click();
  await earlier.getByRole("radio", { name: "Blue" }).click();
  await expect(shelf(page)).toHaveCount(0);
  await earlier.getByRole("button", { name: "Send as new message" }).click();
  await expect(shelf(page)).toContainText("Blue");
  await shelf(page).getByRole("button", { name: "Cancel" }).click();
  await expect(earlier.getByRole("button", { name: "Reply as a new message" })).toBeVisible();
  await expect(earlier.getByRole("radio")).toHaveCount(0);
  await send(page, "Blue");
  await expect(said(page, "I marked the tape color.")).toHaveCount(1);
  await expect(said(page, "Blue")).toHaveCount(1);
  await expect(earlier).toBeVisible();
  await expect(live).toHaveCount(0);
  await expect(shelf(page)).toHaveCount(0);
});
