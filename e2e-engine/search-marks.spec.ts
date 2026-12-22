// The words searched for, marked in the message a result opens (#3972), on an engine of this file's
// own, at 1440 wide and at phone width: in prose, bold, a link, a table, a code block and a
// footnote, and never in what the chat writes itself, such as "Show all 20 lines". The first is
// brought into view, sideways too. They are marked again when the message is drawn anew, and the
// marks go when the ring goes. A sent quote, a draft card, a task's brief and a folded progress note
// are marked as well. The result's snippet reads as the chat does, with code as it was written.
// With CLAWTRATE_SEARCH_PICTURES set to a folder, the marked messages are saved there as pictures.
import { expect, test } from "@playwright/test";
import { HEDGE, KESTREL, SAID, startScriptEngine, type ScriptEngine } from "./script-engine.ts";
import {
  composer,
  found,
  inView,
  land,
  longEnds,
  marked,
  openBot,
  picture,
  rows,
  say,
  search,
  SIZES,
  transcript,
} from "./searching.ts";
import { seedBot, seedTask } from "./seed.ts";

let own: ScriptEngine;

test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  own = await startScriptEngine();
});
test.afterAll(async () => own?.stop());

test("#3972: the words searched for are marked in prose, a link, a table, code and a footnote, and the marks go with the ring", async ({
  page,
}) => {
  const bot = await seedBot(own.url, "Moss");
  await seedTask(own.url, bot, "Elsewhere");
  await openBot(page, own.url, "Moss");
  await say(page, KESTREL.ask);
  await expect(transcript(page).getByText(KESTREL.end)).toHaveCount(1);
  await say(page, "Give me the long answer");
  await expect(longEnds(page)).toHaveCount(1);
  for (const { width, height } of SIZES) {
    await page.setViewportSize({ width, height });
    await land(page, "KESTREL");
    // The address of the map's link says it too, and is not drawn.
    const before = ["text: kestrel", "a: kestrel", "td: Kestrel", "pre: kestrel"];
    await expect.poll(() => marked(page)).toEqual([...before, "section: kestrel"]);
    expect(await inView(page, 0)).toBe(true);
    if (width === 1440) await picture(page, "search-marks");
    await page.setViewportSize({ width, height });
    // The line under "Show all 20 lines" is marked once it is drawn.
    await found(page).getByRole("button", { name: "Show all 20 lines" }).click();
    await expect.poll(() => marked(page)).toEqual([...before, "pre: kestrel", "section: kestrel"]);
    await expect(found(page)).toHaveAttribute("data-found", "ring");
    await page.setViewportSize({ width: 1440, height: 900 });
    const tasks = page.getByRole("list", { name: "Moss's tasks" });
    await tasks.getByRole("button", { name: "Elsewhere", exact: true }).click();
    await expect(found(page)).toHaveCount(0);
    expect(await marked(page)).toEqual([]);
    await tasks.getByRole("button", { name: "Main", exact: true }).click();
    await expect(transcript(page).getByText(KESTREL.end)).toHaveCount(1);
    expect(await marked(page)).toEqual([]);
  }
});

test("#3972: what the chat writes in a message is not marked, only the message's own words", async ({
  page,
}) => {
  await openBot(page, own.url, "Moss");
  await land(page, "20 lines");
  await expect(found(page).getByRole("button", { name: "Show all 20 lines" })).toHaveCount(1);
  await expect.poll(() => marked(page)).toEqual(["text: 20 lines"]);
  expect(await inView(page, 0)).toBe(true);
  // A footnote's number is no word of the message, and a phrase does not run on across it.
  await land(page, "here.");
  await expect.poll(() => marked(page)).toEqual(["text: here."]);
});

test("#3972: a word far along a code line is brought into view sideways", async ({ page }) => {
  await openBot(page, own.url, "Moss");
  for (const { width, height } of SIZES) {
    await page.setViewportSize({ width, height });
    await land(page, "wide kestrel");
    await expect.poll(() => marked(page)).toEqual(["pre: wide kestrel"]);
    await expect.poll(() => inView(page, 0)).toBe(true);
  }
});

test("#3972: a second result in the same chat takes the ring and the marks from the first", async ({
  page,
}) => {
  await openBot(page, own.url, "Moss");
  await land(page, "kestrel");
  await expect(found(page)).toContainText(KESTREL.end);
  await land(page, "Line 120 of the long");
  await expect(found(page)).toHaveCount(1);
  await expect(found(page)).toContainText("Line 120 of the long answer");
  await expect.poll(() => marked(page)).toEqual(["text: Line 120 of the long"]);
  expect(await inView(page, 0)).toBe(true);
});

test("#3972 #4453: a sent quote, a draft card and a task's brief are marked; a hit in a note that isn't drawn lands on its reply with nothing marked", async ({
  page,
}) => {
  const bot = await seedBot(own.url, "Tansy");
  await seedTask(own.url, bot, "Garden plans");
  await openBot(page, own.url, "Tansy");
  await say(
    page,
    '> Quoting "reviews.txt", line 2:\n> The ridge holds a wagtail.\n\nWhat is there?',
  );
  await expect(transcript(page).getByText("Hello from the scripted bot.")).toHaveCount(1);
  await say(page, "Please draft one");
  await expect(transcript(page).getByText(SAID.draftAfter)).toHaveCount(1);
  await composer(page).fill("Narrate only");
  await composer(page).press("Enter");
  await expect(page.getByTestId("status-line")).toContainText(SAID.narrationFirst);
  own.release();
  await expect(transcript(page).getByText(SAID.narrationLast, { exact: true })).toHaveCount(1);
  await say(page, "Give me the long answer");
  await expect(longEnds(page)).toHaveCount(1);

  await land(page, "a wagtail");
  await expect(found(page).getByTestId("sent-quote")).toContainText("a wagtail");
  await expect.poll(() => marked(page)).toEqual(["text: a wagtail"]);
  await land(page, "two open projects");
  await expect.poll(() => marked(page)).toEqual(["text: two open projects"]);
  // With Show commands off, a finished run's notes aren't drawn (#3888): the hit lands on the run's
  // reply, which doesn't say the words, so nothing is marked.
  await land(page, "files in my folder");
  await expect(found(page)).toContainText(SAID.narrationLast);
  await expect.poll(() => marked(page)).toEqual([]);

  await openBot(page, own.url, "Tansy", "Garden plans");
  await say(page, "Please start a task for the hedge");
  const card = transcript(page).getByTestId("started-task-card");
  await expect(card.locator(".state")).toHaveText("Done");
  await card.getByRole("button", { name: `Open ${HEDGE.title}` }).click();
  await expect(transcript(page).getByTestId("task-brief")).toContainText(HEDGE.brief);
  await land(page, "hedge along the lane");
  await expect(transcript(page).locator(".brief[data-found]")).toBeVisible();
  await expect.poll(() => marked(page)).toEqual(["text: hedge along the lane"]);
});

test("#3972: a result's snippet reads as the chat does, with code as it was written", async ({
  page,
}) => {
  await seedBot(own.url, "Sorrel");
  await openBot(page, own.url, "Sorrel");
  await say(
    page,
    '## Setup\n\n~~~~linenums\ndef __init__(*args): return "~~~plover"\n~~~~\n\n**Done** now',
  );
  await expect(transcript(page).getByText("Hello from the scripted bot.")).toHaveCount(1);
  await search(page, "plover");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText('Setup def __init__(*args): return "~~~plover" Done now');
});
