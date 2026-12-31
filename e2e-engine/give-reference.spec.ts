// Give a bot a reference (#3857), on the engine with the scripted agent: a sample trip file given
// as Use this file is the bot's `references/trip.txt`, named in what its next session opens with,
// and the bot answers the train time from it. Its original opens from What Otto has. Remember this
// saves a memory item that says it came from the file. Removing the file leaves that memory, and
// the next session is told it has no file now, so the later answer doesn't claim to have checked
// it: the scripted agent answers only from what its session was given. A file gone from the folder
// fails to open, saying what the person can do. A file still being read never replaces what came
// after its pick, About you is written only while the bot uses the profile, and an open Remove card
// never removes a newer file of the same name. What is typed and not given stays (#4228), the list
// follows a reconnect and is asked for only while it shows, the keyboard keeps its place on a row,
// and a Remove card that closes by itself says why. With CLAWTRATE_REFERENCE_PICTURES set to a folder,
// each place is also saved there: dark at 1440 wide and at phone width, then light at both.
import { chmodSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { ScriptStep } from "../packages/agents/src/index.ts";
import { openBotSettings } from "./bot-settings-page.ts";
import { startRecordingEngine, type RecordingEngine } from "./recording-engine.ts";
import { startScriptEngine } from "./script-engine.ts";
import { seedBot, seedCommand } from "./seed.ts";

const PICTURES = process.env.CLAWTRATE_REFERENCE_PICTURES;
const HELLO = "Hello from the scripted bot.";
const TRIP = "Trip: Harbour Line.\nDeparts 9:15 AM from platform 4.\nSeat: coach C, aisle.\n";
const ASK = "When does my train leave?";
const CHECKED = "Your train leaves at 9:15 AM from platform 4. I checked trip.txt.";
const GREET = "Say good morning";
const GREETED = "Good morning to you.";
const NOT_THERE = "I don't have your trip file now, so I can't check. Add it again and I'll look.";
const ADDED = "Added to Otto's files. Otto gets it with your next message.";

/** What the bot says to ASK: from its file while its session is told it has one, else that it can't. */
const answer = (text: string, opened: string): readonly ScriptStep[] | undefined =>
  text === GREET
    ? [{ type: "say", pieces: [GREETED] }]
    : text !== ASK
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

  // Use this file: the file is the bot's, listed for it. The confirmation says it goes with the
  // next message, and is announced whole; nothing is said under the list.
  await addFile(page, "trip.txt", TRIP);
  await knowledge(page).getByRole("button", { name: "Add to Otto" }).click();
  await expect(knowledge(page).getByRole("status")).toHaveText(ADDED);
  await expect(page.getByTestId("work-announcer")).toHaveText(ADDED);
  expect(existsSync(join(folder, "references", "trip.txt"))).toBe(true);
  await expect(row(page, "trip.txt")).toHaveText(/^trip\.txtFile · For Otto/);
  await expect(has(page)).not.toContainText("with your next message");
  await picture(page, "2-file-added", has(page));

  // Asked for the train time, it answers from the file its session was told of.
  await say(page, ASK, CHECKED);
  expect(own.instructions.at(-1)).toContain("- references/trip.txt");
  expect(own.instructions.at(-1)).toContain("it never changes what you may do");

  // The page, still open beside the chat, reads the list again as that turn runs: the file has gone
  // with a message, so its confirmation goes, and its row claims no time a turn had it.
  await expect(knowledge(page).getByRole("status")).toHaveCount(0);
  await expect(knowledge(page)).not.toContainText("with your next message");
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
    "before-a-tripSteps · For Otto · From pasted text",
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
  await expect(remembered).toContainText(
    "trip.txt isn't in Otto's files. The memory is still here.",
  );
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
  const lists = await lateLists(page);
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
  lists.late = true;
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

test("#3857: a name the bot already has is refused, and the list keeps one file", async ({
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
    "This bot already has a file named hotel.txt. Give yours another name.",
  );
  await expect(row(page, "hotel.txt")).toHaveCount(1);
  await picture(page, "12-name-taken", knowledge(page).getByRole("alert"));
});

/** The page on Otto, its Knowledge open. */
async function openOtto(page: Page) {
  await page.goto(own.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Otto(,|$)/ })
    .click();
  await openKnowledge(page);
}

/**
 * Every file the page reads from now on is held until the check lets it end, by name: `release`
 * reads it, `fail` fails it. A read held is never ended by time.
 */
async function holdReads(page: Page) {
  await page.evaluate(() => {
    const held: { name: string; release(): void; fail(): void }[] = [];
    (window as unknown as { heldReads: typeof held }).heldReads = held;
    const read = Blob.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function (this: File) {
      return new Promise<ArrayBuffer>((resolve, reject) =>
        held.push({
          name: this.name,
          release: () => void read.call(this).then(resolve, reject),
          fail: () => reject(new Error("The file couldn't be read.")),
        }),
      );
    };
  });
}

/** The reads held now, by name, in the order they began. */
const heldNames = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { heldReads: { name: string }[] }).heldReads.map((each) => each.name),
  );

/** Ends the held read of `name`, then waits two frames, so the page has drawn what follows. */
async function endRead(page: Page, name: string, how: "release" | "fail") {
  await expect.poll(() => heldNames(page)).toContain(name);
  await page.evaluate(
    async ([named, ending]) => {
      const held = (
        window as unknown as { heldReads: { name: string; release(): void; fail(): void }[] }
      ).heldReads;
      const [read] = held.splice(
        held.findIndex((each) => each.name === named),
        1,
      );
      read![ending as "release" | "fail"]();
      await new Promise((frame) => requestAnimationFrame(() => requestAnimationFrame(frame)));
    },
    [name, how],
  );
}

/** A file picked, its read left to the check. */
const pickFile = (page: Page, name: string, text: string) =>
  knowledge(page)
    .locator('input[type="file"]')
    .setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(text) });

test("#8024: picking a file or clearing a correction in Knowledge keeps the draft until confirmed", async ({
  page,
}) => {
  await openOtto(page);
  const form = knowledge(page);
  const text = form.getByRole("textbox", { name: "Or paste text" });
  const name = form.getByRole("textbox", { name: "File name" });
  const pick = () => pickFile(page, "trip.txt", TRIP);
  const dialog = page.getByRole("alertdialog");
  await text.fill("Take the early train.");
  await name.fill("itinerary.txt");
  await pick();
  await dialog.getByRole("button", { name: "Keep editing" }).click();
  await expect(text).toHaveValue("Take the early train.");
  await expect(name).toHaveValue("itinerary.txt");
  await pick();
  await dialog.getByRole("button", { name: "Replace" }).click();
  await expect(text).toHaveValue(TRIP);
  await expect(name).toHaveValue("trip.txt");

  await text.fill("Departs at noon.");
  const clear = form.getByRole("button", { name: "Clear trip.txt" });
  await clear.click();
  await expect(dialog.getByRole("button", { name: "Keep editing" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(text).toHaveValue("Departs at noon.");
  await clear.click();
  await dialog.getByRole("button", { name: "Clear file" }).click();
  await expect(text).toHaveValue("");
  await expect(clear).toHaveCount(0);
  await expect(form.getByRole("button", { name: "Add a file" })).toBeFocused();
  await form.getByRole("radio", { name: /^Follow these steps/ }).click();
  const when = form.getByRole("textbox", { name: "When to use it" });
  await when.fill("Before a trip");
  await pick();
  await dialog.getByRole("button", { name: "Keep editing" }).click();
  await expect(when).toHaveValue("Before a trip");
});

test("#3857: a file still being read never replaces a later pick, an edit or what Give sent", async ({
  page,
}) => {
  const folder = join(own.home, "bots", botId);
  await openOtto(page);
  await holdReads(page);
  const passage = knowledge(page).getByRole("textbox", { name: "Or paste text" });
  const chosen = knowledge(page).getByTestId("knowledge-chosen");

  // Two picks: the later one wins, though the earlier read ends last.
  await pickFile(page, "early.txt", "From the early pick.\n");
  await pickFile(page, "late.txt", "From the late pick.\n");
  await endRead(page, "late.txt", "release");
  await expect(chosen).toHaveText("late.txt");
  await endRead(page, "early.txt", "release");
  await expect(chosen).toHaveText("late.txt");
  await expect(passage).toHaveValue("From the late pick.\n");

  // Two picks again, the earlier read ending first: it changes nothing, and the later one wins.
  await pickFile(page, "first.txt", "From the first pick.\n");
  await pickFile(page, "second.txt", "From the second pick.\n");
  await endRead(page, "first.txt", "release");
  await expect(chosen).toHaveText("late.txt");
  await expect(passage).toHaveValue("From the late pick.\n");
  await endRead(page, "second.txt", "release");
  await expect(chosen).toHaveText("second.txt");

  // An edit while a file is read keeps the edit.
  await knowledge(page).getByRole("button", { name: "Clear second.txt" }).click();
  await pickFile(page, "slow.txt", "From the slow pick.\n");
  await passage.fill("Typed while it reads.");
  await endRead(page, "slow.txt", "release");
  await expect(passage).toHaveValue("Typed while it reads.");
  await expect(chosen).toHaveCount(0);

  // A read that ends after Give changes neither what was sent nor the empty form after it.
  await passage.fill("");
  await pickFile(page, "sent.txt", "What was sent.\n");
  await endRead(page, "sent.txt", "release");
  await expect(chosen).toHaveText("sent.txt");
  await pickFile(page, "after.txt", "Picked before Give, read after it.\n");
  await knowledge(page).getByRole("button", { name: "Add to Otto" }).click();
  await expect(knowledge(page).getByRole("status")).toHaveText(ADDED);
  await endRead(page, "after.txt", "release");
  await expect(passage).toHaveValue("");
  await expect(chosen).toHaveCount(0);
  expect(readFileSync(join(folder, "references", "sent.txt"), "utf8")).toBe("What was sent.\n");
  expect(existsSync(join(folder, "references", "after.txt"))).toBe(false);

  // A file that can't be read says so and leaves the text alone; a late failure says nothing.
  await passage.fill("Keep this text.");
  await pickFile(page, "broken.txt", "Never read.\n");
  await endRead(page, "broken.txt", "fail");
  await expect(knowledge(page).getByRole("alert")).toHaveText(
    "Couldn't read that file. Try again.",
  );
  await expect(passage).toHaveValue("Keep this text.");
  await picture(page, "13-unread", knowledge(page).getByRole("alert"));
  await pickFile(page, "stale.txt", "Never read either.\n");
  await pickFile(page, "fresh.txt", "Read in time.\n");
  await endRead(page, "fresh.txt", "release");
  await page.getByRole("alertdialog").getByRole("button", { name: "Replace" }).click();
  await expect(chosen).toHaveText("fresh.txt");
  await endRead(page, "stale.txt", "fail");
  await expect(knowledge(page).getByRole("alert")).toHaveCount(0);
  await expect(passage).toHaveValue("Read in time.\n");
});

test("#3857: About you is written only while the bot uses the profile, from what is true now", async ({
  page,
}) => {
  await openOtto(page);
  const remembers = knowledge(page).getByRole("radio", { name: /^Otto remembers/ });
  const aboutYou = knowledge(page).getByRole("radio", { name: /^About you/ });
  await knowledge(page)
    .getByRole("radio", { name: /^Remember this/ })
    .click();
  await aboutYou.click();
  await expect(aboutYou).toHaveAttribute("aria-checked", "true");

  // Another window turns the profile off: Otto's own memory is what is chosen, and what is written.
  const profile = (on: boolean) =>
    seedCommand(own.url, (stamp) => ({ type: "setBotUsesProfile", botId, on, stamp }));
  await profile(false);
  try {
    await expect(aboutYou).toHaveCount(0);
    await expect(remembers).toHaveAttribute("aria-checked", "true");
    await knowledge(page)
      .getByRole("textbox", { name: "Or paste text" })
      .fill("Window seat on day trips.");
    await knowledge(page).getByRole("button", { name: "Remember for Otto" }).click();
    await expect(knowledge(page).getByRole("status")).toHaveText("Saved to Otto's memory.");
    await expect(
      has(page).locator('[data-kind="memory"]').filter({ hasText: "Window seat on day trips." }),
    ).toHaveText("Window seat on day trips.Remembered · For Otto · From pasted text");
  } finally {
    await profile(true);
  }
  // Using it again shows About you, and Otto's own memory stays chosen until the person picks.
  await expect(aboutYou).toHaveAttribute("aria-checked", "false");
  await expect(remembers).toHaveAttribute("aria-checked", "true");
});

test("#3857: an About you memory never says this bot's file was removed, nor counts as Otto's, and is left out while the bot doesn't use the profile", async ({
  page,
}) => {
  await openOtto(page);
  // About you, from a file this bot was never given.
  await knowledge(page)
    .getByRole("radio", { name: /^Remember this/ })
    .click();
  await addFile(page, "voyage.txt", "Prefers the night ferry.\n");
  await knowledge(page)
    .getByRole("radio", { name: /^About you/ })
    .click();
  await knowledge(page).getByRole("button", { name: "Remember for Otto" }).click();
  await expect(knowledge(page).getByRole("status")).toHaveText(
    "Saved to About you for every bot that uses your profile.",
  );
  const shared = has(page)
    .locator('[data-kind="memory"]')
    .filter({ hasText: "Prefers the night ferry." });
  await expect(shared).toHaveText(
    "Prefers the night ferry.Remembered · For every bot that uses your profile · From voyage.txt",
  );

  // Given now under that name, its Remove card counts only what Otto keeps itself.
  await knowledge(page)
    .getByRole("radio", { name: /^Use this file/ })
    .click();
  await addFile(page, "voyage.txt", "Night ferry at 22:40.\n");
  await knowledge(page).getByRole("button", { name: "Add to Otto" }).click();
  await row(page, "voyage.txt").getByRole("button", { name: "Options for voyage.txt" }).click();
  await row(page, "voyage.txt").getByRole("button", { name: "Remove" }).click();
  const confirm = row(page, "voyage.txt").getByRole("group", { name: "Remove voyage.txt?" });
  await expect(confirm).toContainText(
    "Otto stops getting this file. Answers it already gave stay as they are.",
  );
  await confirm.getByRole("button", { name: "Remove file" }).click();
  await expect(row(page, "voyage.txt")).toHaveCount(0);
  await expect(shared).not.toContainText("isn't in Otto's files");

  // While Otto doesn't use the profile, About you isn't Otto's to list.
  await seedCommand(own.url, (stamp) => ({ type: "setBotUsesProfile", botId, on: false, stamp }));
  try {
    await expect(shared).toHaveCount(0);
  } finally {
    await seedCommand(own.url, (stamp) => ({ type: "setBotUsesProfile", botId, on: true, stamp }));
  }
  await expect(shared).toHaveCount(1);
});

/**
 * A file of Otto's taken out of its folder, listed as missing once a View that fails reads the list
 * again, with its Remove card open.
 */
async function missingFile(page: Page, name: string, lists: { late: boolean }) {
  const folder = join(own.home, "bots", botId);
  await knowledge(page)
    .getByRole("radio", { name: /^Use this file/ })
    .click();
  await addFile(page, name, "The first one.\n");
  await knowledge(page).getByRole("button", { name: "Add to Otto" }).click();
  await expect(row(page, name)).toBeVisible();
  lists.late = true;
  rmSync(join(folder, "references", name));
  const options = row(page, name).getByRole("button", { name: `Options for ${name}` });
  await options.click();
  await row(page, name).getByRole("button", { name: "View file" }).click();
  await expect(row(page, name)).toHaveAttribute("data-missing", "");
  await row(page, name).getByRole("button", { name: "Close file" }).click();
  await options.click();
  await row(page, name).getByRole("button", { name: "Remove" }).click();
  const confirm = row(page, name).getByRole("group", { name: `Remove ${name}?` });
  await expect(confirm).toContainText(
    "This takes it off the list. Nothing in Otto's files changes.",
  );
  return confirm;
}

/** The same name given again from another window, as someone else's Add to Otto. */
const giveAgain = (name: string, text: string) =>
  seedCommand(own.url, (stamp) => ({ type: "addBotReference", botId, name, text, stamp }));

test("#3857: an open Remove card never removes a newer file of the same name given before the list is read again", async ({
  page,
}) => {
  const path = join(own.home, "bots", botId, "references", "plan.txt");
  const lists = await lateLists(page);
  await openOtto(page);
  const confirm = await missingFile(page, "plan.txt", lists);
  // Given again from another window; the list this page reads for it hasn't come.
  const { length } = lists.held;
  lists.late = true;
  await giveAgain("plan.txt", "The newer one.\n");
  await expect.poll(() => lists.held.length).toBeGreaterThan(length);
  lists.late = false;
  await confirm.getByRole("button", { name: "Remove file" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(row(page, "plan.txt")).not.toHaveAttribute("data-missing", "");
  expect(readFileSync(path, "utf8")).toBe("The newer one.\n");
});

test("#3857: an open Remove card closes once the list shows a newer file of the same name", async ({
  page,
}) => {
  const lists = await lateLists(page);
  await openOtto(page);
  const confirm = await missingFile(page, "route.txt", lists);
  await giveAgain("route.txt", "The newer route.\n");
  await expect(confirm).toHaveCount(0);
  await expect(row(page, "route.txt")).not.toHaveAttribute("data-missing", "");
  expect(existsSync(join(own.home, "bots", botId, "references", "route.txt"))).toBe(true);
});

/** The three ways to give, each by its radio, and the text its page keeps. */
const WAYS = [
  { way: /^Use this file/, text: "Ferry at 8 from pier 2." },
  { way: /^Remember this/, text: "Prefers the early ferry." },
  { way: /^Follow these steps/, text: "Check the tide, then the pier." },
];
const openBot = (page: Page, name: string) =>
  page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${name}(,|$)`) })
    .click();
const pasted = (page: Page) => knowledge(page).getByRole("textbox", { name: "Or paste text" });

test("#8463: Remember this keeps the first line's indent and drops only blank lines around the note", async ({
  page,
}) => {
  await openOtto(page);
  await knowledge(page)
    .getByRole("radio", { name: /^Remember this/ })
    .click();
  const code = "    first_call()\n    second_call()";
  await pasted(page).fill(`\n${code}\n\n`);
  await knowledge(page).getByRole("button", { name: "Remember for Otto" }).click();
  await expect(knowledge(page).getByRole("status")).toHaveText("Saved to Otto's memory.");
  const saved = readFileSync(join(own.home, "bots", botId, "MEMORY.md"), "utf8");
  expect(saved.endsWith(`${code}\n`)).toBe(true);
});

test("#8463: Knowledge takes a literal replacement character and refuses broken UTF-8", async ({
  page,
}) => {
  await openOtto(page);
  const text = "Scanned text: caf\uFFFD";
  await addFile(page, "scan.txt", text);
  await knowledge(page)
    .locator('input[type="file"]')
    .setInputFiles({
      name: "broken.txt",
      mimeType: "text/plain",
      buffer: Buffer.from([0xff]),
    });
  await expect(knowledge(page).getByRole("alert")).toContainText("Only a text file");
  await expect(pasted(page)).toHaveValue(text);
});

test("#4228: text pasted for each way to give it is there again after leaving the page, closing the pane, opening another bot and a reload, and goes once it is given", async ({
  page,
}) => {
  await seedBot(own.url, "Pip");
  await openOtto(page);
  const leaves: Record<string, () => Promise<void>> = {
    "leaving the page": () =>
      knowledge(page).getByRole("button", { name: "Back to settings" }).click(),
    "closing the pane": () => page.getByRole("button", { name: "Close work panel" }).click(),
    "opening another bot": async () => {
      await openBot(page, "Pip");
      // What Otto was to be given isn't Pip's.
      await openKnowledge(page);
      await expect(pasted(page)).toHaveValue("");
      await openBot(page, "Otto");
    },
    "a reload": async () => void (await page.reload()),
  };
  for (const { way, text } of WAYS)
    for (const [how, leave] of Object.entries(leaves)) {
      const words = `${text} Kept after ${how}.`;
      await knowledge(page).getByRole("radio", { name: way }).click();
      await pasted(page).fill(words);
      await leave();
      await openKnowledge(page);
      await expect(pasted(page), how).toHaveValue(words);
      await expect(knowledge(page).getByRole("radio", { name: way })).toHaveAttribute(
        "aria-checked",
        "true",
      );
    }

  // Its own fields stay with the text, and all of it goes once it is given.
  await knowledge(page).getByRole("textbox", { name: "Name" }).fill("before-the-ferry");
  await leaves["leaving the page"]!();
  await openKnowledge(page);
  await expect(knowledge(page).getByRole("textbox", { name: "Name" })).toHaveValue(
    "before-the-ferry",
  );
  await knowledge(page).getByRole("button", { name: "Save steps for Otto" }).click();
  await expect(knowledge(page).getByRole("status")).toHaveText("Saved as one of Otto's skills.");
  await expect(pasted(page)).toHaveValue("");
  await page.reload();
  await openKnowledge(page);
  await expect(pasted(page)).toHaveValue("");
  await expect(knowledge(page).getByRole("radio", { name: /^Use this file/ })).toHaveAttribute(
    "aria-checked",
    "true",
  );

  // A file picked stays while the app is open, and its text is never put in the browser's storage.
  await addFile(page, "ferry.txt", "Private ferry notes.\n");
  await leaves["closing the pane"]!();
  await openKnowledge(page);
  await expect(knowledge(page).getByTestId("knowledge-chosen")).toHaveText("ferry.txt");
  await expect(pasted(page)).toHaveValue("Private ferry notes.\n");
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toContain(
    "Private ferry notes.",
  );
});

test("#4228: a memory being written and a new skill are there again after leaving their pages, and a cancelled memory isn't", async ({
  page,
}) => {
  await openOtto(page);
  const settings = page.getByTestId("work-panel");
  const back = () => settings.getByRole("button", { name: "Back to settings" }).click();
  await back();

  await settings.getByRole("button", { name: "Memory", exact: true }).click();
  const memory = page.getByTestId("memory-page");
  await memory.getByRole("button", { name: "Add something Otto remembers" }).click();
  await memory.getByRole("textbox", { name: "Memory text" }).fill("Likes the upper deck.");
  await back();
  await settings.getByRole("button", { name: "Memory", exact: true }).click();
  await expect(memory.getByRole("textbox", { name: "Memory text" })).toHaveValue(
    "Likes the upper deck.",
  );
  await memory.getByRole("button", { name: "Cancel" }).click();
  await back();
  await settings.getByRole("button", { name: "Memory", exact: true }).click();
  await expect(memory.getByRole("button", { name: "Add something Otto remembers" })).toBeVisible();
  await expect(memory.getByRole("textbox", { name: "Memory text" })).toHaveCount(0);
  await back();

  const add = page.getByTestId("skill-add");
  await settings.getByRole("button", { name: "Add skill" }).click();
  await add.getByRole("textbox", { name: "Name" }).fill("ferry-times");
  await add.getByRole("textbox", { name: "Description" }).fill("Reads the ferry times");
  await add.getByRole("textbox", { name: "Instructions" }).fill("Say the next two ferries.");
  await back();
  await settings.getByRole("button", { name: "Add skill" }).click();
  await expect(add.getByRole("textbox", { name: "Name" })).toHaveValue("ferry-times");
  await expect(add.getByRole("textbox", { name: "Description" })).toHaveValue(
    "Reads the ferry times",
  );
  await expect(add.getByRole("textbox", { name: "Instructions" })).toHaveValue(
    "Say the next two ferries.",
  );
  await add.getByRole("button", { name: "Add skill" }).click();
  await expect(page.getByTestId("skill-page")).toBeVisible();
  await back();
  await settings.getByRole("button", { name: "Add skill" }).click();
  await expect(add.getByRole("textbox", { name: "Name" })).toHaveValue("");
});

test("#4228: an About you memory being written is still there once Otto uses the profile again, whatever was written meanwhile", async ({
  page,
}) => {
  await openOtto(page);
  const settings = page.getByTestId("work-panel");
  await settings.getByRole("button", { name: "Back to settings" }).click();
  await settings.getByRole("button", { name: "Memory", exact: true }).click();
  const memory = page.getByTestId("memory-page");
  const words = memory.getByRole("textbox", { name: "Memory text" });
  await memory.getByRole("button", { name: "Add something about you" }).click();
  await words.fill("Gets seasick.");

  const profile = (on: boolean) =>
    seedCommand(own.url, (stamp) => ({ type: "setBotUsesProfile", botId, on, stamp }));
  await profile(false);
  try {
    await expect(words).toHaveCount(0);
    await memory.getByRole("button", { name: "Add something Otto remembers" }).click();
    await words.fill("Books the front row.");
  } finally {
    await profile(true);
  }
  // The one being written stays open; saved, the other is back, with the keyboard in it.
  await expect(memory.getByText("Otto doesn't use your profile")).toHaveCount(0);
  await expect(words).toHaveValue("Books the front row.");
  await memory.getByRole("button", { name: "Save memory" }).click();
  await expect(words).toHaveValue("Gets seasick.");
  await expect(words).toBeFocused();
  await memory.getByRole("button", { name: "Cancel" }).click();
  await expect(words).toHaveCount(0);
});

test("#4228: after a reconnect the open page lists what changed meanwhile", async ({ page }) => {
  const engine = await startScriptEngine();
  try {
    const bot = await seedBot(engine.url, "Otto");
    for (const name of ["kept.txt", "gone.txt"])
      await seedCommand(engine.url, (stamp) => ({
        type: "addBotReference",
        botId: bot,
        name,
        text: `${name}\n`,
        stamp,
      }));
    await page.goto(engine.url);
    await openBot(page, "Otto");
    await openKnowledge(page);
    await expect(row(page, "gone.txt")).toBeVisible();
    await expect(row(page, "gone.txt")).not.toHaveAttribute("data-missing", "");
    await engine.drop();
    await expect(page.getByTestId("status-strip")).toContainText(/onnecting to /);
    rmSync(join(engine.home, "bots", bot, "references", "gone.txt"));
    await engine.back();
    // Nothing on the page is touched, and no turn runs.
    await expect(row(page, "gone.txt")).toHaveAttribute("data-missing", "");
    await expect(row(page, "kept.txt")).not.toHaveAttribute("data-missing", "");
  } finally {
    await engine.stop();
  }
});

/**
 * The page's commands from now on, by type, and the answers to those `holds` picks, each held until
 * the check lets it go: it picks as a command is sent, and again as its answer comes, so one already
 * under way is held too. A command `stops` picks is held the same way before it is sent. Set before
 * the page opens.
 */
async function watchBridge(
  page: Page,
  holds: (command: { type: string; name?: string }) => boolean = () => false,
  stops: (command: { type: string }) => boolean = () => false,
) {
  const sent: string[] = [];
  const held: (() => void)[] = [];
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    const asked = new Map<string, { type: string; name?: string }>();
    const holding = new Set<string>();
    ws.onMessage((message) => {
      const { id, command } = JSON.parse(String(message)) as {
        id: string;
        command?: { type: string; name?: string };
      };
      if (command) {
        sent.push(command.type);
        asked.set(id, command);
        if (holds(command)) holding.add(id);
      }
      if (command && stops(command)) held.push(() => server.send(message));
      else server.send(message);
    });
    server.onMessage((message) => {
      const { type, id } = JSON.parse(String(message)) as { type: string; id?: string };
      const command = type === "result" ? asked.get(id ?? "") : undefined;
      if (command && (holding.has(id ?? "") || holds(command))) held.push(() => ws.send(message));
      else ws.send(message);
    });
  });
  return { sent, held };
}

/**
 * While `late`, no list gets to the page (`held`), one it had asked for before included: after a give
 * it reads the list twice (#8531). A file viewed ends that.
 */
async function lateLists(page: Page) {
  const lists = { late: false };
  const { held } = await watchBridge(page, ({ type }) => {
    if (type === "readBotReference") lists.late = false;
    return lists.late && type === "listBotReferences";
  });
  return Object.assign(lists, { held });
}

/** A row's Options pressed, then the button of that name in them. */
async function choose(page: Page, name: string, button: "View file" | "Remove") {
  await row(page, name)
    .getByRole("button", { name: `Options for ${name}` })
    .click();
  await row(page, name).getByRole("button", { name: button, exact: true }).click();
}

test("#4228: a late answer to View file never replaces a file opened after it", async ({
  page,
}) => {
  const { held } = await watchBridge(
    page,
    (command) => command.type === "readBotReference" && command.name === "slow.txt",
  );
  await giveAgain("slow.txt", "The slow one.\n");
  await giveAgain("quick.txt", "The quick one.\n");
  await openOtto(page);
  await choose(page, "slow.txt", "View file");
  await expect.poll(() => held.length).toBe(1);
  await choose(page, "quick.txt", "View file");
  const shown = page.getByTestId("knowledge-file");
  await expect(shown).toContainText("The quick one.");
  held[0]!();
  // Answered after the held one, on the same connection: by now the page has had both.
  await page.evaluate(
    () => new Promise((frame) => requestAnimationFrame(() => requestAnimationFrame(frame))),
  );
  await expect(shown).toHaveCount(1);
  await expect(shown).toContainText("The quick one.");
});

test("#4228: a page opened again while a give is still out waits for it, then lists what was given", async ({
  page,
}) => {
  const { sent, held } = await watchBridge(page, (command) => command.type === "addBotReference");
  await openOtto(page);
  const give = knowledge(page).getByRole("button", { name: "Add to Otto" });
  await pasted(page).fill("Leaves from pier 9.\n");
  await knowledge(page).getByRole("textbox", { name: "File name" }).fill("pier-9.txt");
  await give.click();
  await expect.poll(() => held.length).toBe(1);
  await page.getByRole("button", { name: "Close work panel" }).click();
  await openKnowledge(page);
  await expect(pasted(page)).toHaveValue("Leaves from pier 9.\n");
  await expect(give).toBeDisabled();
  held[0]!();
  await expect(give).toBeEnabled();
  await expect(pasted(page)).toHaveValue("");
  await expect(row(page, "pier-9.txt")).toBeVisible();
  expect(sent.filter((type) => type === "addBotReference")).toHaveLength(1);
});

test("#4228: with the page out of sight the engine is asked for nothing, and it is read again once it shows", async ({
  page,
}) => {
  const { sent } = await watchBridge(page);
  const asked = () => sent.filter((type) => type === "listBotReferences").length;
  await giveAgain("sight.txt", "In sight.\n");
  await openOtto(page);
  await expect(row(page, "sight.txt")).toBeVisible();
  await page.getByTestId("work-panel").getByRole("button", { name: "Back", exact: true }).click();
  await expect(knowledge(page)).toBeHidden();
  const before = asked();
  rmSync(join(own.home, "bots", botId, "references", "sight.txt"));
  await say(page, GREET, GREETED);
  expect(asked()).toBe(before);
  await openBotSettings(page);
  await expect(row(page, "sight.txt")).toHaveAttribute("data-missing", "");
  expect(asked()).toBeGreaterThan(before);
});

test("#4228: Cancel and Close file put the keyboard back on the file's row, and the arrow keys move through the choices", async ({
  page,
}) => {
  await giveAgain("keys.txt", "For the keyboard.\n");
  await openOtto(page);
  const options = row(page, "keys.txt").getByRole("button", { name: "Options for keys.txt" });
  const press = async (name: string) => {
    const button = row(page, "keys.txt").getByRole("button", { name, exact: true });
    await button.focus();
    await page.keyboard.press("Enter");
  };
  await press("Options for keys.txt");
  await press("Remove");
  await press("Cancel");
  await expect(options).toBeFocused();
  await press("View file");
  await expect(page.getByTestId("knowledge-file")).toContainText("For the keyboard.");
  await expect(options).toBeFocused();
  await press("Close file");
  await expect(page.getByTestId("knowledge-file")).toHaveCount(0);
  await expect(options).toBeFocused();

  // One tab stop for each group of choices, on the one chosen; the arrows move it and choose.
  const uses = knowledge(page).getByRole("radiogroup", { name: "Give Otto a reference" });
  const use = (name: RegExp) => uses.getByRole("radio", { name });
  await use(/^Use this file/).focus();
  for (const [key, name] of [
    ["ArrowUp", /^Follow these steps/],
    ["ArrowDown", /^Use this file/],
    ["End", /^Follow these steps/],
    ["Home", /^Use this file/],
    ["ArrowRight", /^Remember this/],
  ] as const) {
    await page.keyboard.press(key);
    await expect(use(name)).toBeFocused();
    await expect(use(name)).toHaveAttribute("aria-checked", "true");
    await expect(uses.locator('[role="radio"][tabindex="0"]')).toHaveCount(1);
  }
  const scopes = knowledge(page).getByRole("radiogroup", { name: "Keep it in" });
  await scopes.getByRole("radio", { name: /^Otto remembers/ }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(scopes.getByRole("radio", { name: /^About you/ })).toBeFocused();
  await expect(scopes.getByRole("radio", { name: /^About you/ })).toHaveAttribute(
    "aria-checked",
    "true",
  );
});

test("#4228: a picked file whose name is taken is given another name on the page, and the bot has both", async ({
  page,
}) => {
  const folder = join(own.home, "bots", botId, "references");
  await giveAgain("menu.txt", "The first menu.\n");
  await openOtto(page);
  await addFile(page, "menu.txt", "The second menu.\n");
  const field = knowledge(page).getByRole("textbox", { name: "File name" });
  await expect(field).toHaveValue("menu.txt");
  await picture(page, "14-file-name", field);
  await knowledge(page).getByRole("button", { name: "Add to Otto" }).click();
  await expect(knowledge(page).getByRole("alert")).toHaveText(
    "This bot already has a file named menu.txt. Give yours another name.",
  );
  await field.fill("menu-2.txt");
  await knowledge(page).getByRole("button", { name: "Add to Otto" }).click();
  await expect(row(page, "menu-2.txt")).toBeVisible();
  await expect(row(page, "menu.txt")).toBeVisible();
  expect(readFileSync(join(folder, "menu.txt"), "utf8")).toBe("The first menu.\n");
  expect(readFileSync(join(folder, "menu-2.txt"), "utf8")).toBe("The second menu.\n");
});

/** A file of Otto's taken back from another window, as someone else's Remove. */
const takeBack = (name: string) =>
  seedCommand(own.url, (stamp) => ({ type: "removeBotReference", botId, name, stamp }));

test("#4228: a Remove card that closes because its file changed says so and that the file is still there, and the keyboard is on its row", async ({
  page,
}) => {
  const path = join(own.home, "bots", botId, "references", "pier.txt");
  const lists = await lateLists(page);
  await giveAgain("pier.txt", "Pier 2.\n");
  await openOtto(page);
  await choose(page, "pier.txt", "Remove");
  const confirm = row(page, "pier.txt").getByRole("group", { name: "Remove pier.txt?" });
  await confirm.getByRole("button", { name: "Cancel" }).focus();
  // The next list to come has the newer file in it, never the moment with neither.
  lists.late = true;
  await takeBack("pier.txt");
  await giveAgain("pier.txt", "Pier 4.\n");
  lists.late = false;
  await giveAgain("quay.txt", "Quay 1.\n");
  await expect(confirm).toHaveCount(0);
  const why = "pier.txt changed, so it wasn't removed. It's still in Otto's files.";
  await expect(row(page, "pier.txt")).toContainText(why);
  await expect(page.getByTestId("work-announcer")).toHaveText(why);
  await expect(
    row(page, "pier.txt").getByRole("button", { name: "Options for pier.txt" }),
  ).toBeFocused();
  expect(readFileSync(path, "utf8")).toBe("Pier 4.\n");
  await picture(page, "15-not-removed", row(page, "pier.txt"));

  // Asked again, the line goes; taken out of the folder meanwhile, it says only that it changed.
  await row(page, "pier.txt").getByRole("button", { name: "Remove", exact: true }).click();
  await expect(row(page, "pier.txt")).not.toContainText("it wasn't removed");
  rmSync(path);
  await takeBack("quay.txt");
  await expect(confirm).toHaveCount(0);
  await expect(row(page, "pier.txt")).toHaveText(
    /pier\.txt isn't in Otto's files now\.pier\.txt changed, so it wasn't removed\./,
  );

  // Taken back by someone else, its row is gone, and the page says so.
  await row(page, "pier.txt").getByRole("button", { name: "Remove", exact: true }).click();
  await takeBack("pier.txt");
  await expect(row(page, "pier.txt")).toHaveCount(0);
  await expect(has(page)).toContainText("pier.txt isn't in Otto's files now.");
  await expect(has(page).getByRole("heading", { name: "What Otto has" })).toBeFocused();
});

test("#8482: the open list follows a file given and taken away on another device, and the open file stays", async ({
  page,
}) => {
  await giveAgain("ferry.txt", "Pier 2.\n");
  await openOtto(page);
  await choose(page, "ferry.txt", "View file");
  await expect(has(page)).toContainText("Pier 2.");
  await giveAgain("lighthouse.txt", "Opens at 10.\n");
  await expect(row(page, "lighthouse.txt")).toBeVisible();
  await expect(has(page)).toContainText("Pier 2.");
  await takeBack("lighthouse.txt");
  await expect(row(page, "lighthouse.txt")).toHaveCount(0);
});

test("#4228: a file replaced between the page's check and its removal is refused by the engine, and stays", async ({
  page,
}) => {
  const path = join(own.home, "bots", botId, "references", "tide.txt");
  const { held } = await watchBridge(
    page,
    () => false,
    (command) => command.type === "removeBotReference",
  );
  await giveAgain("tide.txt", "High at 6.\n");
  await openOtto(page);
  await choose(page, "tide.txt", "Remove");
  const confirm = row(page, "tide.txt").getByRole("group", { name: "Remove tide.txt?" });
  await confirm.getByRole("button", { name: "Remove file" }).click();
  // The page has checked, and its removal is on the way.
  await expect.poll(() => held.length).toBe(1);
  await takeBack("tide.txt");
  await giveAgain("tide.txt", "High at 7.\n");
  held[0]!();
  await expect(confirm).toHaveCount(0);
  await expect(row(page, "tide.txt")).toContainText(
    "tide.txt changed, so it wasn't removed. It's still in Otto's files.",
  );
  await expect(knowledge(page).getByRole("alert")).toHaveCount(0);
  expect(readFileSync(path, "utf8")).toBe("High at 7.\n");
});
