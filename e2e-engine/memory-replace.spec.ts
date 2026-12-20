// A correction in a conversation replaces what a bot remembered (#3736): the bot's `replace_memory`
// leaves one receipt under its run, with what the item was and is now, where it applies, the bots
// that get it, and Undo. A newer edit made elsewhere shows first, and Undo is refused over it. The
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

async function openBot(page: Page, name: string) {
  await page.goto(own.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${name}(,|$)`) })
    .click();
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
});

test("#3736: after a newer edit from another device the receipt shows what the item reads now first, and Undo is refused, naming it", async ({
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
  await expect(card.locator(".memory-receipt-values dd").first()).toHaveText(newer);
  await expect(card.locator("s")).toHaveText([now, was]);
  await expect(card.getByRole("status")).toHaveText(
    "It was changed since, so Undo would overwrite that.",
  );
  await expect(card.getByRole("button", { name: /^Undo/ })).toHaveCount(0);
  expect((await items(cy)).map((each) => each.text)).toContain(newer);

  // Opened again, it reads what the item reads now from the start.
  await openBot(page, "Cy");
  await expect(receipt(page, now)).toHaveAttribute("data-state", "changed");
});
