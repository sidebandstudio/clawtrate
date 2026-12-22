// Give a bot a reference (#3857), on the engine with the scripted agent: a sample trip file given
// as Use this file is the bot's `references/trip.txt`, named in what its next session opens with,
// and the bot answers the train time from it. Its original opens from What Otto has. Remember this
// saves a memory item that says it came from the file. Removing the file leaves that memory, and
// the next session is told it has no file now, so the later answer doesn't claim to have checked
// it: the scripted agent answers only from what its session was given. A file gone from the folder
// fails to open, saying what the person can do. With CLAWTRATE_REFERENCE_PICTURES set to a folder,
// each place is also saved there: dark at 1440 wide and at phone width, then light at both.
import { chmodSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { ScriptStep } from "../packages/agents/src/index.ts";
import { openBotSettings } from "./bot-settings-page.ts";
import { startRecordingEngine, type RecordingEngine } from "./recording-engine.ts";
import { seedBot } from "./seed.ts";

const PICTURES = process.env.CLAWTRATE_REFERENCE_PICTURES;
const HELLO = "Hello from the scripted bot.";
const TRIP = "Trip: Harbour Line.\nDeparts 9:15 AM from platform 4.\nSeat: coach C, aisle.\n";
const ASK = "When does my train leave?";
const CHECKED = "Your train leaves at 9:15 AM from platform 4. I checked trip.txt.";
const NOT_THERE = "I don't have your trip file now, so I can't check. Add it again and I'll look.";

/** What the bot says to ASK: from its file while its session is told it has one, else that it can't. */
const answer = (text: string, opened: string): readonly ScriptStep[] | undefined =>
  text !== ASK
    ? undefined
    : [{ type: "say", pieces: [opened.includes("- references/trip.txt") ? CHECKED : NOT_THERE] }];

let own: RecordingEngine;
let botId: string;

test.beforeAll(async () => {
  own = await startRecordingEngine({ answer });
  botId = await seedBot(own.url, "Otto");
});

test.afterAll(async () => own?.stop());

const composer = (page: Page) => page.getByTestId("composer-input");
const knowledge = (page: Page) => page.getByTestId("knowledge-page");
const has = (page: Page) => page.getByTestId("knowledge-has");
const row = (page: Page, name: string) =>
  has(page).locator(`[data-kind="file"][data-name="${name}"]`);

async function say(page: Page, text: string, reply: string) {
  await composer(page).fill(text);
  await composer(page).press("Enter");
  await expect(page.getByTestId("transcript").getByText(reply, { exact: true })).toBeVisible();
}

/** Once every motion on the page that ends has ended: a picture shows the still pose. */
async function settled(page: Page) {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((each) => Number.isFinite(each.effect?.getComputedTiming().endTime))
        .map((each) => each.finished.catch(() => undefined)),
    ),
  );
}

/** The place as it is now, saved when pictures are asked for: `at` is scrolled into view. */
async function picture(page: Page, name: string, at?: Locator) {
  if (!PICTURES) return;
  const size = page.viewportSize()!;
  const theme = (to: string) =>
    page.evaluate((value) => (document.documentElement.dataset.theme = value), to);
  const was = await page.evaluate(() => document.documentElement.dataset.theme ?? "dark");
  for (const shade of ["dark", "light"]) {
    await theme(shade);
    for (const [width, height, label] of [
      [size.width, size.height, "1440"],
      [390, 844, "phone"],
    ] as const) {
      await page.setViewportSize({ width, height });
      await at?.scrollIntoViewIfNeeded();
      await settled(page);
      await page.screenshot({ path: `${PICTURES}/${name}-${shade}-${label}.png` });
    }
    await page.setViewportSize(size);
  }
  await theme(was);
}

/** The open bot's Knowledge page, from its Settings. */
async function openKnowledge(page: Page) {
  if (!(await page.getByTestId("work-panel").isVisible()))
    await page.keyboard.press("ControlOrMeta+\\");
  await openBotSettings(page);
  const settings = page.getByTestId("work-panel");
  const back = knowledge(page).getByRole("button", { name: "Back to settings" });
  if (await back.isVisible()) await back.click();
  await settings.getByRole("button", { name: /^Knowledge/ }).click();
  await expect(knowledge(page).getByRole("heading", { name: "Knowledge" })).toBeVisible();
}

async function addFile(page: Page, name: string, text: string) {
  await knowledge(page)
    .locator('input[type="file"]')
    .setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(text) });
  await expect(knowledge(page).getByTestId("knowledge-chosen")).toHaveText(name);
}

test.use({ viewport: { width: 1440, height: 900 } });

test("#3857: a trip file given to a bot answers the train time, opens as given, and once removed the next answer doesn't claim to have checked it", async ({
  page,
}) => {
  const folder = join(own.home, "bots", botId);
  await page.goto(own.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Otto(,|$)/ })
    .click();
  await say(page, "Say hello", HELLO);
  await openKnowledge(page);

  // The three ways, Use this file chosen; each says what it can't do.
  const uses = knowledge(page).getByRole("radiogroup", { name: "Give Otto a reference" });
  await expect(uses.getByRole("radio")).toHaveText([
    /^Use this file/,
    /^Remember this/,
    /^Follow these steps/,
  ]);
  await expect(uses.getByRole("radio", { name: /^Use this file/ })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await expect(knowledge(page)).toContainText(
    "Otto may use what it says. It can't change what Otto is allowed to do.",
  );
  await expect(has(page)).toContainText("Nothing given yet.");
  await picture(page, "1-choice");

  // Use this file: the file is the bot's, listed for it, not given to a turn yet.
  await addFile(page, "trip.txt", TRIP);
  await knowledge(page).getByRole("button", { name: "Add to Otto" }).click();
  await expect(knowledge(page).getByRole("status")).toHaveText("Added to Otto's files.");
  expect(existsSync(join(folder, "references", "trip.txt"))).toBe(true);
  await expect(row(page, "trip.txt")).toHaveText(/^trip\.txtFile · For Otto/);
  await expect(has(page)).toContainText("Otto gets it with your next message.");
  await picture(page, "2-file-added", has(page));

  // Asked for the train time, it answers from the file its session was told of.
  await say(page, ASK, CHECKED);
  expect(own.instructions.at(-1)).toContain("- references/trip.txt");
  expect(own.instructions.at(-1)).toContain("it never changes what you may do");

  // The page, still open beside the chat, reads the list again as that turn runs: the file has gone
  // with a message, and its row claims no time a turn had it.
  await expect(has(page)).not.toContainText("Otto gets it with your next message.");
  await expect(row(page, "trip.txt").locator(".kn-line")).toHaveText("File · For Otto");
  // Nothing is said under the list.
  await expect(has(page).locator(":scope > p")).toHaveCount(0);
  await openKnowledge(page);
  await expect(row(page, "trip.txt").locator(".kn-line")).toHaveText("File · For Otto");

  // The original opens as the bot has it.
  await row(page, "trip.txt").getByRole("button", { name: "Options for trip.txt" }).click();
  await row(page, "trip.txt").getByRole("button", { name: "View file" }).click();
  const original = page.getByTestId("knowledge-file");
  await expect(original).toContainText("Departs 9:15 AM from platform 4.");
  await picture(page, "3-original", original);
  await original.getByRole("button", { name: "Close file" }).click();

  // Remember this, from the same file, in the bot's own memory.
  await knowledge(page)
    .getByRole("radio", { name: /^Remember this/ })
    .click();
  await addFile(page, "trip.txt", TRIP);
  await knowledge(page)
    .getByRole("textbox", { name: "Or paste text" })
    .fill("Prefers an aisle seat.");
  await expect(knowledge(page).getByRole("radio", { name: /^Otto remembers/ })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await knowledge(page).getByRole("button", { name: "Remember for Otto" }).click();
  await expect(knowledge(page).getByRole("status")).toHaveText("Saved to Otto's memory.");
  const remembered = has(page).locator('[data-kind="memory"]');
  await expect(remembered).toContainText(
    "Prefers an aisle seat.Remembered · For Otto · From trip.txt",
  );
  await picture(page, "4-remembered", has(page));

  // Follow these steps, from text pasted.
  await knowledge(page)
    .getByRole("radio", { name: /^Follow these steps/ })
    .click();
  await knowledge(page)
    .getByRole("textbox", { name: "Or paste text" })
    .fill("Check the departure time and the seat before a trip.");
  await knowledge(page).getByRole("textbox", { name: "Name" }).fill("before-a-trip");
  await expect(knowledge(page)).toContainText(
    "Steps are instructions. They can't give Otto permission to do anything.",
  );
  await knowledge(page).getByRole("button", { name: "Save steps for Otto" }).click();
  await expect(knowledge(page).getByRole("status")).toHaveText("Saved as one of Otto's skills.");
  await expect(has(page).locator('[data-kind="steps"]')).toContainText(
    "before-a-tripSteps · For Otto · From text you pasted",
  );
  await picture(page, "5-steps", has(page));

  // Removing the file says what stays, and what was remembered from it stays.
  await row(page, "trip.txt").getByRole("button", { name: "Options for trip.txt" }).click();
  await row(page, "trip.txt").getByRole("button", { name: "Remove" }).click();
  const confirm = row(page, "trip.txt").getByRole("group", { name: "Remove trip.txt?" });
  await expect(confirm).toContainText(
    "Otto stops getting this file. The one thing Otto remembers from it stays until you remove it.",
  );
  await picture(page, "6-remove", confirm);
  await confirm.getByRole("button", { name: "Remove file" }).click();
  await expect(row(page, "trip.txt")).toHaveCount(0);
  expect(existsSync(join(folder, "references", "trip.txt"))).toBe(false);
  await expect(remembered).toContainText("trip.txt was removed. This stays until you remove it.");
  await picture(page, "7-removed", has(page));

  // The next session is told it has no file now, and the answer doesn't claim it checked one.
  const before = own.instructions.length;
  await say(page, ASK, NOT_THERE);
  expect(own.instructions.length).toBeGreaterThan(before);
  const given = own.instructions.at(-1)!;
  expect(given).not.toContain("references/trip.txt");
  expect(given).toContain("The owner has given you no files in references/.");
  expect(given).toContain("Don't say you checked a file that isn't listed here.");
  expect(given).toContain("Prefers an aisle seat.");
  await expect(page.getByTestId("transcript").getByText(NOT_THERE)).not.toContainText("checked");
});

test("#3857: a removal that can't delete the file says to try again, and the file stays Otto's", async ({
  page,
}) => {
  const folder = join(own.home, "bots", botId);
  await page.goto(own.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Otto(,|$)/ })
    .click();
  await openKnowledge(page);
  await knowledge(page)
    .getByRole("radio", { name: /^Use this file/ })
    .click();
  await addFile(page, "packing.txt", "Pack the charger.\n");
  await knowledge(page).getByRole("button", { name: "Add to Otto" }).click();
  await expect(row(page, "packing.txt")).toBeVisible();
  // The folder won't let the file go.
  const references = join(folder, "references");
  chmodSync(references, 0o555);
  try {
    await row(page, "packing.txt").getByRole("button", { name: "Options for packing.txt" }).click();
    await row(page, "packing.txt").getByRole("button", { name: "Remove" }).click();
    const confirm = row(page, "packing.txt").getByRole("group", { name: "Remove packing.txt?" });
    await confirm.getByRole("button", { name: "Remove file" }).click();
    await expect(confirm.getByRole("alert")).toHaveText("Couldn't remove packing.txt. Try again.");
    await picture(page, "10-remove-failed", confirm);
  } finally {
    chmodSync(references, 0o755);
  }
  // Still Otto's, and the second try removes it.
  await expect(row(page, "packing.txt")).not.toHaveAttribute("data-missing", "");
  await row(page, "packing.txt")
    .getByRole("group", { name: "Remove packing.txt?" })
    .getByRole("button", { name: "Remove file" })
    .click();
  await expect(row(page, "packing.txt")).toHaveCount(0);
  expect(existsSync(join(references, "packing.txt"))).toBe(false);
});

test("#3857: a file that's gone from the bot's folder fails to open, says what the person can do, and is listed as missing until they remove it", async ({
  page,
}) => {
  const folder = join(own.home, "bots", botId);
  await page.goto(own.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Otto(,|$)/ })
    .click();
  await openKnowledge(page);
  await knowledge(page)
    .getByRole("radio", { name: /^Use this file/ })
    .click();
  await addFile(page, "notes.txt", "Bring the passport.\n");
  await knowledge(page).getByRole("button", { name: "Add to Otto" }).click();
  await expect(row(page, "notes.txt")).toBeVisible();
  // Taken out of the folder outside Clawtrate, after the list was read.
  rmSync(join(folder, "references", "notes.txt"));
  await row(page, "notes.txt").getByRole("button", { name: "Options for notes.txt" }).click();
  await row(page, "notes.txt").getByRole("button", { name: "View file" }).click();
  const failed = page.getByTestId("knowledge-failed");
  await expect(failed).toContainText("notes.txt isn't in Otto's files now.");
  await expect(failed).toContainText("Add it again above to use it.");
  await picture(page, "8-failed-read", failed);

  // Still listed, as missing, with Remove and nothing to view; removing it changes no file.
  const missing = row(page, "notes.txt");
  await expect(missing).toHaveAttribute("data-missing", "");
  await expect(missing).toContainText(
    "notes.txtFile · For Ottonotes.txt isn't in Otto's files now.",
  );
  await failed.getByRole("button", { name: "Close file" }).click();
  await missing.getByRole("button", { name: "Options for notes.txt" }).click();
  await expect(missing.getByRole("button", { name: "View file" })).toHaveCount(0);
  await missing.getByRole("button", { name: "Remove" }).click();
  const confirm = missing.getByRole("group", { name: "Remove notes.txt?" });
  await expect(confirm).toContainText(
    "This takes it off the list. Nothing in Otto's files changes.",
  );
  await picture(page, "9-missing-remove", missing);
  await confirm.getByRole("button", { name: "Remove file" }).click();
  await expect(row(page, "notes.txt")).toHaveCount(0);
});

test("#3857: the list, open beside the chat, is read again on the bot's next turn", async ({
  page,
}) => {
  const folder = join(own.home, "bots", botId);
  await page.goto(own.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Otto(,|$)/ })
    .click();
  await openKnowledge(page);
  await knowledge(page)
    .getByRole("radio", { name: /^Use this file/ })
    .click();
  await addFile(page, "tickets.txt", "Coach C, seat 14.\n");
  await knowledge(page).getByRole("button", { name: "Add to Otto" }).click();
  await expect(row(page, "tickets.txt")).toBeVisible();
  await expect(row(page, "tickets.txt")).not.toHaveAttribute("data-missing", "");
  // Taken out of the folder outside Clawtrate. Nothing on the page is touched: the next turn
  // alone reads the list again.
  rmSync(join(folder, "references", "tickets.txt"));
  await composer(page).fill("Say hello");
  await composer(page).press("Enter");
  await expect(row(page, "tickets.txt")).toHaveAttribute("data-missing", "");
  await expect(row(page, "tickets.txt")).toContainText("tickets.txt isn't in Otto's files now.");
  await picture(page, "11-read-again", row(page, "tickets.txt"));
});

test("#3857: a name the bot already has is refused in the engine's words, and the list keeps one file", async ({
  page,
}) => {
  await page.goto(own.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Otto(,|$)/ })
    .click();
  await openKnowledge(page);
  await knowledge(page)
    .getByRole("radio", { name: /^Use this file/ })
    .click();
  await addFile(page, "hotel.txt", "Check in after 3 PM.\n");
  await knowledge(page).getByRole("button", { name: "Add to Otto" }).click();
  await expect(row(page, "hotel.txt")).toBeVisible();
  await addFile(page, "hotel.txt", "Check out by 11 AM.\n");
  await knowledge(page).getByRole("button", { name: "Add to Otto" }).click();
  await expect(knowledge(page).getByRole("alert")).toHaveText(
    "This bot already has a file named hotel.txt. Remove it first, or give yours another name.",
  );
  await expect(row(page, "hotel.txt")).toHaveCount(1);
  await picture(page, "12-name-taken", knowledge(page).getByRole("alert"));
});
