// The files one bot's message to another carries (#4325), on the engine in the real app: the card
// that asks lists each by name and size, a yes sends those, both bots' cards list and open them, and
// a file changed after the card came up isn't sent. The engine and its scripted agents are
// stop-handoffs-engine.ts's.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  openMain,
  send,
  startedTask,
  startStopEngine,
  type StopEngine,
} from "./stop-handoffs-engine.ts";

let e: StopEngine;

test.beforeEach(async () => {
  e = await startStopEngine();
});

test.afterEach(async () => e?.remove());

const REQUEST = "the harbour survey";
const NOTES = "Low water at 6:12, high water at 12:31.";
const PATHS = ["survey/harbour-survey.txt", "tide-table.csv", "photo-log.txt"];
const NAMES = ["harbour-survey.txt", "tide-table.csv", "photo-log.txt"];

const cards = (page: Page) => page.getByTestId("transcript").getByTestId("messaged-card");

/** Pip, who asks first and has the three files, and June; Pip asks to message June with them. */
async function ask(page: Page) {
  const pip = await e.bot("Pip", true);
  const june = await e.bot("June");
  mkdirSync(join(e.folder(pip), "survey"), { recursive: true });
  writeFileSync(join(e.folder(pip), PATHS[0]!), NOTES);
  writeFileSync(join(e.folder(pip), PATHS[1]!), "6:12,low\n".repeat(400));
  writeFileSync(join(e.folder(pip), PATHS[2]!), "One photo.\n");
  await openMain(page, e, "Pip");
  await send(
    page,
    `Steps: message June with ${PATHS.join(", ")} about ${REQUEST}; reply Asked June.`,
  );
  const card = page.getByTestId("transcript").getByTestId("approval-card");
  await expect(card).toContainText(`Message June with 3 files: ${REQUEST}`);
  return { pip, june, card };
}

test("#4325: the card that asks lists every file by name and size; once allowed, June has copies, and both bots' cards and their full exchange list the files and open them, live and after a reload", async ({
  page,
}) => {
  const { pip, june, card } = await ask(page);
  await expect(card.getByRole("list", { name: "Files" }).getByRole("listitem")).toHaveText([
    /^harbour-survey\.txt\s*39 B$/,
    /^tide-table\.csv\s*3\.5 KB$/,
    /^photo-log\.txt\s*11 B$/,
  ]);
  await card.getByRole("button", { name: "Allow" }).click();
  await startedTask(e, e.mainTask(pip), june);

  const sent = cards(page);
  for (const reloaded of [false, true]) {
    if (reloaded) await openMain(page, e, "Pip");
    await expect(sent).toHaveCount(1);
    await expect(sent.locator(":scope > summary")).toHaveAccessibleName(
      `Messaged June: ${REQUEST}. Replied.`,
    );
    if ((await sent.getAttribute("open")) === null) await sent.locator(":scope > summary").click();
    await expect(sent.locator(".bot-file-name")).toHaveText(NAMES);
  }
  await sent.getByRole("button", { name: /^harbour-survey\.txt.*Open in the Work pane/ }).click();
  await expect(page.locator(".artifact-reader")).toContainText(NOTES);

  // With a second message there is more than the card shows: the exchange has the files too.
  await send(page, "Steps: message June about the north pier; reply Asked again.");
  await page.getByTestId("approval-card").last().getByRole("button", { name: "Allow" }).click();
  const more = sent.first().getByRole("button", { name: "Open full exchange" });
  await more.click();
  const exchange = page.getByTestId("exchange");
  await expect(exchange.locator(".bot-file-name")).toHaveText(NAMES);
  const survey = exchange.getByRole("button", { name: /^harbour-survey\.txt.*Open in the/ });
  await survey.click();
  await expect(exchange.locator(".artifact-reader")).toContainText(NOTES);
  await exchange.getByRole("button", { name: "Back to the exchange" }).click();
  await expect(survey).toBeFocused();

  await exchange.getByRole("button", { name: "Open in June" }).click();
  const received = page.getByTestId("received-card");
  await expect(received.locator(".bot-file-name")).toHaveText(NAMES);
  await received.getByRole("button", { name: /^photo-log\.txt.*Open in the Work pane/ }).click();
  await expect(page.locator(".artifact-reader")).toContainText("One photo.");

  // June's own copies, and Pip's files as they were.
  const copies = join(e.folder(june), "received");
  expect(readdirSync(copies).sort()).toEqual([...NAMES].sort());
  expect(readFileSync(join(copies, NAMES[0]!), "utf8")).toBe(NOTES);
  expect(readFileSync(join(e.folder(pip), PATHS[0]!), "utf8")).toBe(NOTES);
});

test("#4325: a file changed after the card came up isn't sent with the yes, nothing goes, and the card says which file", async ({
  page,
}) => {
  const { pip, june, card } = await ask(page);
  writeFileSync(join(e.folder(pip), PATHS[1]!), "6:40,low\n".repeat(400));
  await card.getByRole("button", { name: "Allow" }).click();

  const refused = cards(page);
  for (const reloaded of [false, true]) {
    if (reloaded) await openMain(page, e, "Pip");
    await expect(refused).toHaveCount(1);
    await expect(refused.locator(":scope > summary")).toHaveAccessibleName(
      `Couldn't message June: ${REQUEST}. Not sent.`,
    );
    if ((await refused.getAttribute("open")) === null)
      await refused.locator(":scope > summary").click();
    await expect(refused).toContainText(
      "tide-table.csv changed after you were asked, so nothing was sent.",
    );
    await expect(refused.getByRole("list", { name: "Files" }).getByRole("listitem")).toHaveText(
      NAMES,
    );
  }
  const tasks = e.wire.shell()!.tasks.filter((task) => task.botId === june && !task.isMain);
  expect(tasks).toEqual([]);
  expect(readdirSync(e.folder(june))).not.toContain("received");
});
