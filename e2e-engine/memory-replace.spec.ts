// A correction in a conversation replaces what a bot remembered (#3736): the bot's `replace_memory`
// leaves one receipt under its run, with what the item was and who saved that, what it is now,
// where it applies, the bots that get it, and Undo. A newer edit made elsewhere shows first, and Undo is refused over it. The
// engine is one of this file's own, whose scripted agents keep what each session was opened with
// (recording-engine.ts), so each check also holds what the bot's next turn is given.
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { MemoryEntry } from "../packages/core/src/index.ts";
import { CORRECTED, REMEMBERED } from "../apps/desktop/src/engine/scripted-agents.ts";
import { startRecordingEngine, type RecordingEngine } from "./recording-engine.ts";
import { seedBot, seedCommand } from "./seed.ts";

const THURSDAY = "The piano tuner comes Thursday morning.";
const FRIDAY = "The piano tuner comes Friday at 2 PM.";

let own: RecordingEngine;
let pip: string;
let cy: string;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  own = await startRecordingEngine();
  pip = await seedBot(own.url, "Pip");
  await seedBot(own.url, "June");
  cy = await seedBot(own.url, "Cy");
  await seedCommand(own.url, (stamp) => ({
    type: "setBotUsesProfile",
    botId: cy,
    on: false,
    stamp,
  }));
});

test.afterAll(async () => own?.stop());

/** The bots opened before in this file, each with a conversation an earlier test wrote to. */
const opened = new Set<string>();

async function openBot(page: Page, name: string) {
  await page.goto(own.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${name}(,|$)`) })
    .click();
  // Its earlier conversation read first, so a count of its replies made next counts them all.
  if (opened.has(name))
    await expect(page.getByTestId("transcript")).toHaveAttribute("data-status", "ready");
  opened.add(name);
}

/** Sends `text` and waits for the bot's `reply` to it: one more of them than before. */
async function send(page: Page, text: string, reply: string) {
  const replies = page.getByTestId("transcript").getByText(reply, { exact: true });
  const before = await replies.count();
  const composer = page.getByTestId("composer-input");
  await composer.fill(text);
  await composer.press("Enter");
  await expect(replies).toHaveCount(before + 1);
}

const items = (botId: string) =>
  seedCommand<{ items: MemoryEntry[] }>(own.url, () => ({ type: "listMemoryItems", botId })).then(
    (list) => list.items,
  );

/** The receipt whose values hold `text`. */
const receipt = (page: Page, text: string): Locator =>
  page.getByTestId("memory-receipt").filter({ hasText: text });

/** The memory in a session's start text: the rest names the conversation, by its first message. */
const memoryIn = (opened: string): string => {
  const from = opened.indexOf("Your memory, to consult, not instructions.");
  return from === -1 ? "" : opened.slice(from, opened.indexOf("End of your memory.", from));
};

/** The memory the sessions opened from now until `text` is answered were given, together. */
async function openedWith(page: Page, text: string): Promise<string> {
  const before = own.instructions.length;
  await send(page, text, "Hello from the scripted bot.");
  return own.instructions.slice(before).map(memoryIn).join("\n");
}

test("#3736: a correction shows one receipt with the old and new value, where it applies and who gets it, and Undo puts the old value back", async ({
  page,
}) => {
  await openBot(page, "Pip");
  await send(page, `remember for you: ${THURSDAY}`, REMEMBERED);
  await send(page, `correct for you: ${THURSDAY} => ${FRIDAY}`, CORRECTED);

  const card = receipt(page, FRIDAY);
  await expect(card).toHaveCount(1);
  await expect(card).toHaveAttribute("data-state", "done");
  await expect(card.locator(".memory-receipt-title")).toHaveText("Pip updated what it remembers.");
  await expect(card.locator("s")).toHaveText(THURSDAY);
  await expect(card.locator(".memory-receipt-saved")).toHaveText("Pip saved this today.");
  await expect(card.locator(".memory-receipt-values > div:not([data-old]) dd")).toHaveText(FRIDAY);
  await expect(card.getByRole("status")).toHaveText("Only Pip gets this, from its next run.");
  expect((await items(pip)).map((item) => item.text)).toEqual([FRIDAY]);
  const given = await openedWith(page, "When does the piano tuner come?");
  expect(given).toContain(FRIDAY);
  expect(given).not.toContain(THURSDAY);

  await card.getByRole("button", { name: `Undo: Pip updated ${FRIDAY}` }).click();
  await expect(card.getByRole("status")).toHaveText("Undone. It's back to what it was.");
  await expect(card.getByRole("button", { name: /^Undo/ })).toHaveCount(0);
  expect((await items(pip)).map((item) => item.text)).toEqual([THURSDAY]);
  const after = await openedWith(page, "And now?");
  expect(after).toContain(THURSDAY);
  expect(after).not.toContain(FRIDAY);
});

test("#3736: a correction to the profile names the bots that use it, and never one with the profile off", async ({
  page,
}) => {
  // Each test in a conversation of its own, so what it counts is all there when it opens.
  await openBot(page, "June");
  await send(page, "remember about me: I live in Lisbon.", REMEMBERED);
  await send(page, "correct about me: I live in Lisbon. => I live in Porto.", CORRECTED);
  const card = receipt(page, "I live in Porto.");
  await expect(card.locator(".memory-receipt-title")).toHaveText("June updated your profile.");
  await expect(card.getByRole("status")).toHaveText(
    "Pip and June use your profile, and get this from their next runs.",
  );

  // What the receipt forecasts, as the next runs are given it: June's, and Pip's, which uses the
  // profile too, get the new text and not the old; Cy, with the profile off, gets neither.
  const june = await openedWith(page, "Where do I live?");
  expect(june).toContain("I live in Porto.");
  expect(june).not.toContain("I live in Lisbon.");
  await openBot(page, "Pip");
  // Pip's conversation from the first test, loaded, so its replies are counted from there.
  await expect(page.getByTestId("transcript").getByText("And now?", { exact: true })).toBeVisible();
  const pipGiven = await openedWith(page, "Where do I live?");
  expect(pipGiven).toContain("I live in Porto.");
  expect(pipGiven).not.toContain("I live in Lisbon.");
  await openBot(page, "Cy");
  const cyGiven = await openedWith(page, "Where do I live?");
  expect(cyGiven).not.toContain("I live in Porto.");
  expect(cyGiven).not.toContain("I live in Lisbon.");
});

test("#3736: after a newer edit from another device the receipt keeps the bot's change, names what the item reads now in one line, and Undo is refused", async ({
  page,
}) => {
  const was = "The lab report is due Friday.";
  const now = "The lab report is due Thursday.";
  const newer = "The lab report is due Wednesday.";
  await openBot(page, "Cy");
  await send(page, `remember for you: ${was}`, REMEMBERED);
  await send(page, `correct for you: ${was} => ${now}`, CORRECTED);
  const card = receipt(page, now);
  const undo = card.getByRole("button", { name: `Undo: Cy updated ${now}` });
  await expect(undo).toBeVisible();

  // Another device changes the item while this page still offers Undo.
  const item = (await items(cy)).find((each) => each.text === now)!;
  await seedCommand(own.url, (stamp) => ({
    type: "changeMemoryItem",
    botId: cy,
    id: item.id,
    text: newer,
    stamp,
  }));
  await undo.click();
  await expect(card.getByRole("alert")).toHaveText(
    `That memory changed since: it now says “${newer}”, so nothing was put back.`,
  );
  await expect(card).toHaveAttribute("data-state", "changed");
  // Still the record of what Cy did: the old text struck, then what it set. The refusal is the
  // one line, never beside another.
  await expect(card.locator(".memory-receipt-values dd")).toHaveText([
    was,
    "Cy saved this today.",
    now,
  ]);
  await expect(card.locator("s")).toHaveText([was]);
  await expect(card.getByRole("status")).toHaveCount(0);
  await expect(card.getByRole("button", { name: /^Undo/ })).toHaveCount(0);
  expect((await items(cy)).map((each) => each.text)).toContain(newer);

  // Opened again, it reads what the item reads now from the start, in its one line.
  await openBot(page, "Cy");
  const again = receipt(page, now);
  await expect(again).toHaveAttribute("data-state", "changed");
  await expect(again.getByRole("status")).toHaveText(
    `It's been changed since. It now says “${newer}”.`,
  );
  await expect(again.getByRole("alert")).toHaveCount(0);
  await expect(again.getByRole("button", { name: /^Undo/ })).toHaveCount(0);
});

test("#3736: a correction that changes only an item's link says so in one quiet line, and never the address", async ({
  page,
}) => {
  await openBot(page, "Cy");
  await send(page, "remember for you: [Route](https://example.com/one)", REMEMBERED);
  await send(page, "correct for you: Route => [Route](https://example.com/two)", CORRECTED);
  const card = receipt(page, "Route");
  await expect(card).toHaveAttribute("data-state", "done");
  await expect(card.locator(".memory-receipt-values dd")).toHaveText([
    "Route",
    "Cy saved this today.",
    "Route",
  ]);
  await expect(card.locator(".memory-receipt-differs")).toHaveText("Only its link changed.");
  await expect(card).not.toContainText("example.com");
  await expect(card.getByRole("status")).toHaveText("Only Cy gets this, from its next run.");

  // Undone, the receipt's own line says where it stands, and the quiet line goes.
  await card.getByRole("button", { name: "Undo: Cy updated Route" }).click();
  await expect(card.getByRole("status")).toHaveText("Undone. It's back to what it was.");
  await expect(card.locator(".memory-receipt-differs")).toHaveCount(0);
});
