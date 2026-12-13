// The note a person reads under a turn they stopped (#2619): one line for each run the turn handed
// work to with `message_bot`, in the words the engine's record gives it, and "Completed actions are
// not undone." It arrives with #2619's client and interface PR, so each check here waits on it as a
// fixme. The flows are stop-handoffs.spec.ts's, whose checks prove each outcome on the engine. Once
// the note is in, these checks drop their fixme and take the parity ids of that file.

import { expect, test, type Page } from "@playwright/test";
import {
  aQueuedRecipient,
  aRecipientThatHadEnded,
  handoffStops,
  startStopEngine,
  threeRecipients,
  type StopEngine,
} from "./stop-handoffs-engine.ts";

const WAITING = "the note arrives with #2619's client and interface PR";

let e: StopEngine;

test.afterEach(async () => e?.remove());

/** The note under the stopped turn. */
const noteOf = (page: Page) => page.getByTestId("transcript").getByTestId("stop-note");

/** The note's line, word for word. */
const line = (page: Page, words: string) => noteOf(page).getByText(words, { exact: true });

/** The bot's main conversation opened again, as after a reopen. */
async function reopen(page: Page, bot: string) {
  await page.reload();
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${bot}\\b`) })
    .click();
}

test("the note says each run asked to stop, then what became of each: only the one that stopped is listed as stopped, after a reopen too", async ({
  page,
}) => {
  test.fixme(true, WAITING);
  e = await startStopEngine();
  const { source, sourceTurn, runs } = await threeRecipients(page, e);
  const { saffi } = runs;
  await expect(noteOf(page)).toHaveCount(1);
  await expect(noteOf(page)).toContainText("Completed actions are not undone.");
  // While Rook's and Saffi's runs go on.
  await expect(line(page, "Asked Rook to stop.")).toHaveCount(1);
  await expect(line(page, "Asked Saffi to stop.")).toHaveCount(1);

  await e.wire.command("task.delete", { taskId: saffi.taskId });
  await expect(
    line(page, "Couldn't confirm whether Saffi's run for this message stopped."),
  ).toHaveCount(1);
  e.letGo("stubborn");
  await expect.poll(() => handoffStops(e, source).length).toBe(6);
  await expect(line(page, "Couldn't stop Rook's run for this message.")).toHaveCount(1);
  await expect(line(page, "Asked Rook to stop.")).toHaveCount(0);
  await expect(line(page, "Asked Saffi to stop.")).toHaveCount(0);
  // Only a confirmed stop counts as stopped.
  const stopped = noteOf(page).getByTestId("stopped-with");
  await expect(stopped).toContainText("Hollis");
  await expect(stopped).not.toContainText("Rook");
  await expect(stopped).not.toContainText("Saffi");

  await reopen(page, "Quillon");
  await expect(noteOf(page)).toHaveAttribute("data-run", sourceTurn);
  await expect(noteOf(page)).toContainText("Completed actions are not undone.");
  await expect(line(page, "Couldn't stop Rook's run for this message.")).toHaveCount(1);
  await expect(
    line(page, "Couldn't confirm whether Saffi's run for this message stopped."),
  ).toHaveCount(1);
  await expect(noteOf(page).getByTestId("stopped-with")).toContainText("Hollis");
});

test("the note says a queued run was cancelled before it started, after a reopen too", async ({
  page,
}) => {
  test.fixme(true, WAITING);
  e = await startStopEngine();
  await aQueuedRecipient(page, e);
  const words = "Cancelled Isolde's run for this message before it started.";
  await expect(line(page, words)).toHaveCount(1);
  await expect(noteOf(page)).toContainText("Completed actions are not undone.");
  await reopen(page, "Quillon");
  await expect(line(page, words)).toHaveCount(1);
});

test("the note says a run that had already ended had ended, after a reopen too", async ({
  page,
}) => {
  test.fixme(true, WAITING);
  e = await startStopEngine();
  await aRecipientThatHadEnded(page, e);
  const words = "Bramwell's run for this message had already ended.";
  await expect(line(page, words)).toHaveCount(1);
  await expect(noteOf(page)).toContainText("Completed actions are not undone.");
  await expect(noteOf(page).getByTestId("stopped-with")).toHaveCount(0);
  await reopen(page, "Quillon");
  await expect(line(page, words)).toHaveCount(1);
});
