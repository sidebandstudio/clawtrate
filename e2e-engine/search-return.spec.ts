// Search lands on the right line and keeps the words searched for (#3852), on an engine of this
// file's own with one bot: a chat with an older and a newer message holding the same word, a long
// answer after each, and a draft typed before searching. The exact message comes first; the older
// one is landed on, ringed, with room above and below it; Search opens again with the word typed;
// and a result opened changes nothing in any chat's draft, character for character. With
// CLAWTRATE_SEARCH_PICTURES set to a folder, the results and the message landed on are also saved
// there as pictures: at 1440 wide and at phone width, dark and then light. A message taller than
// the chat is landed on at the words searched for (#3972), its ring going when its chat is left; a message hit on a file
// delivery lands on the delivery; a hit only in a sent quote rings the whole message; a hit in a
// bot-started task's brief lands on the brief; and a hit in a progress note inside a folded run opens
// the fold and lands on the note, whether the run has ended or goes on, and stays there when the run
// is far taller than the chat and the last thing in it (#4046).
import { expect, test, type Locator, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { HEDGE, SAID, startScriptEngine, WALK, type ScriptEngine } from "./script-engine.ts";
import { seedBot, seedTask } from "./seed.ts";

/** A word only this run's messages hold. */
const TERM = `beacon${randomBytes(3).toString("hex")}`;
const OLDER = `Name the garden list ${TERM}`;
const NEWER = `${TERM} now starts at nine`;
/** A word only in the Notes task's one message. */
const OTHER = `wren${randomBytes(3).toString("hex")}`;
const OTHER_SAID = `The ${OTHER} lives in the notes`;
/** Another word, in one message and in part of a task's title. */
const MOON = `moon${randomBytes(3).toString("hex")}`;
const MOON_SAID = `Plan the ${MOON} walk`;
/** A message far taller than the chat, its own word deep in it. */
const TALL = `heron${randomBytes(3).toString("hex")}`;
const TALL_SAID = Array.from({ length: 140 }, (_, n) =>
  n === 44 ? `Row 45: the ${TALL} goes in the blue box.` : `Row ${n + 1} of the packing list.`,
).join("\n");
const HELLO = "Hello from the scripted bot.";
/** A draft with what an edit could lose: spaces at its end, a second line and a character in two parts. */
const DRAFT = "Water the ferns — twice?  \nThen the 🌙 list  ";
const NOTES_DRAFT = "Notes to keep: one, two,   three ";

const PICTURES = process.env.CLAWTRATE_SEARCH_PICTURES;

let own: ScriptEngine;
let botId: string;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  own = await startScriptEngine();
  botId = await seedBot(own.url, "Pip");
  // A task whose title holds the other word only inside a longer one: the message ranks above it.
  await seedTask(own.url, botId, `${MOON}lit ideas`);
  await seedTask(own.url, botId, "Notes");
});

test.afterAll(async () => own?.stop());

const palette = (page: Page) => page.getByTestId("search-palette");
const field = (page: Page) => palette(page).getByRole("combobox", { name: "Search" });
const composer = (page: Page) => page.getByTestId("composer-input");
const transcript = (page: Page) => page.getByTestId("transcript");
const unit = (page: Page, text: string) =>
  page.locator(".transcript .msg-unit").filter({ hasText: text });
/** What a landing marks: the item found and the box ringed in it. */
const marks = (page: Page) => page.locator(".transcript :is([data-found], [data-found-ring])");
/** A message's row, by the words it ends with. */
const row = (page: Page, text: string) =>
  palette(page)
    .getByTestId("search-group-messages")
    .getByRole("option", { name: new RegExp(`: ${text}$`) });

async function openChat(page: Page, task: string) {
  await page.goto(own.url);
  const tasks = page.getByRole("list", { name: "Pip's tasks" });
  if (!(await tasks.isVisible()))
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Pip(,|$)/ })
      .click();
  await tasks.getByRole("button", { name: task, exact: true }).click();
  await expect(composer(page)).toBeVisible();
}

async function say(page: Page, text: string, wait: () => Promise<void>) {
  await composer(page).fill(text);
  await composer(page).press("Enter");
  await wait();
}

async function search(page: Page, text: string) {
  await page.keyboard.press("ControlOrMeta+K");
  await expect(field(page)).toBeFocused();
  await field(page).fill(text);
  // Once nothing in view is pending, the live region speaks.
  await expect(palette(page).getByTestId("search-announcer")).not.toHaveText("");
}

/** Search opened again over the result shown: its words kept, and its results. */
async function again(page: Page) {
  await page.keyboard.press("ControlOrMeta+K");
  await expect(field(page)).toBeFocused();
  await expect(palette(page).getByTestId("search-announcer")).not.toHaveText("");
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

/** The place as it is now, saved when pictures are asked for, the window as it was after. */
async function picture(page: Page, name: string) {
  if (!PICTURES) return;
  const size = page.viewportSize()!;
  const theme = (to: string) =>
    page.evaluate((value) => (document.documentElement.dataset.theme = value), to);
  const was = await page.evaluate(() => document.documentElement.dataset.theme ?? "dark");
  for (const shade of ["dark", "light"]) {
    await theme(shade);
    for (const [width, height, called] of [
      [1440, 900, "1440"],
      [390, 844, "phone"],
    ] as const) {
      await page.setViewportSize({ width, height });
      await settled(page);
      await page.screenshot({ path: `${PICTURES}/${name}-${shade}-${called}.png` });
    }
  }
  await theme(was);
  await page.setViewportSize(size);
  await settled(page);
}

/** A tall message landed on: ringed, the row that says the word in view below the header. */
async function landedAtWords(page: Page) {
  const tall = unit(page, `the ${TALL} goes in the blue box`);
  await expect(tall).toHaveAttribute("data-found", "ring");
  const header = (await page.locator(".conversation-header").boundingBox())!;
  const view = (await transcript(page).boundingBox())!;
  expect((await tall.boundingBox())!.height).toBeGreaterThan(view.height);
  const words = await page.evaluate(() => {
    const registry = CSS.highlights as unknown as Map<string, Set<Range>>;
    const boxes = [...(registry.get("clawtrate-found") ?? [])].map((range) => {
      const { top, bottom } = range.getBoundingClientRect();
      return { top, bottom };
    });
    return boxes;
  });
  expect(words).toHaveLength(1);
  expect(words[0]!.top).toBeGreaterThanOrEqual(header.y + header.height);
  expect(words[0]!.bottom).toBeLessThanOrEqual(view.y + view.height);
  await expect(tall).toHaveAttribute("data-found", "ring");
}

/** The room left above and below the marked message, under the header and over the composer. */
async function roomAround(page: Page) {
  const marked = page.locator(".transcript .msg-unit[data-found] .bubble").first();
  await expect(marked).toBeInViewport();
  const header = (await page.locator(".conversation-header").boundingBox())!;
  const view = (await transcript(page).boundingBox())!;
  const box = (await marked.boundingBox())!;
  return {
    above: box.y - (header.y + header.height),
    below: view.y + view.height - (box.y + box.height),
  };
}

test("#3852: the history, typed into the bot's main chat", async ({ page }) => {
  await openChat(page, "Main");
  const hellos = transcript(page).getByText(HELLO, { exact: true });
  const ends = transcript(page).getByText("Line 200 of the long answer, kept whole to the end.");
  await say(page, OLDER, () => expect(hellos).toHaveCount(1));
  await say(page, "Give me the long answer", () => expect(ends).toHaveCount(1));
  await say(page, NEWER, () => expect(hellos).toHaveCount(2));
  await say(page, MOON_SAID, () => expect(hellos).toHaveCount(3));
  await say(page, TALL_SAID, () => expect(hellos).toHaveCount(4));
  await say(page, "Give me the long answer again", () => expect(ends).toHaveCount(2));
  await page
    .getByRole("list", { name: "Pip's tasks" })
    .getByRole("button", { name: "Notes", exact: true })
    .click();
  await expect(page.locator(".title-pill-task")).toHaveText("Notes");
  await say(page, OTHER_SAID, () => expect(hellos).toHaveCount(1));
});

test("#3852: an older result is landed on with room around it, ringed, and the draft stays as typed", async ({
  page,
}) => {
  await openChat(page, "Main");
  await composer(page).fill(DRAFT);

  // A message with the word as typed comes before a task with it inside a longer word, and is the
  // one Enter opens.
  await search(page, MOON);
  const groups = palette(page).locator('[data-testid^="search-group-"]');
  await expect(groups.first()).toHaveAttribute("data-testid", "search-group-messages");
  await expect(groups.nth(1)).toHaveAttribute("data-testid", "search-group-tasks");
  await expect(row(page, MOON_SAID)).toHaveAttribute("aria-selected", "true");
  await field(page).press("Escape");

  // The two messages with the word, newest first.
  await search(page, TERM);
  await expect(groups.first()).toHaveAttribute("data-testid", "search-group-messages");
  const rows = palette(page).getByTestId("search-group-messages").getByRole("option");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toHaveAccessibleName(new RegExp(`: ${NEWER}$`));
  await expect(rows.nth(1)).toHaveAccessibleName(new RegExp(`: ${OLDER}$`));
  await picture(page, "search-results");

  // The older one, landed on and marked, with room above and below it.
  await row(page, OLDER).click();
  await expect(palette(page)).toHaveCount(0);
  const older = unit(page, OLDER);
  await expect(older).toHaveAttribute("data-found", "ring");
  const room = await roomAround(page);
  expect(room.above).toBeGreaterThanOrEqual(48);
  expect(room.below).toBeGreaterThanOrEqual(48);
  await expect(composer(page)).toHaveValue(DRAFT);
  await picture(page, "search-landed");

  // Search opens again with the word as it was typed, selected; closing it leaves the mark.
  await again(page);
  await expect(field(page)).toHaveValue(TERM);
  expect(
    await field(page).evaluate(
      (input: HTMLInputElement) => input.selectionEnd! - input.selectionStart!,
    ),
  ).toBe(TERM.length);
  await field(page).press("Escape");
  await expect(palette(page)).toHaveCount(0);
  await expect(older).toHaveAttribute("data-found", "ring");
  await expect(composer(page)).toHaveValue(DRAFT);

  // A result opened again leaves the draft as it was, character for character.
  await search(page, TERM);
  await palette(page).getByTestId("search-group-messages").getByRole("option").first().click();
  await expect(unit(page, NEWER)).toHaveAttribute("data-found", "ring");
  await expect(composer(page)).toHaveValue(DRAFT);
});

test("#3852: at phone width, a result in another chat leaves both chats' drafts as typed", async ({
  page,
}) => {
  // A draft in each chat: the main one's, then the one in Notes, where the search starts, at
  // phone width.
  await openChat(page, "Main");
  await composer(page).fill(DRAFT);
  await page
    .getByRole("list", { name: "Pip's tasks" })
    .getByRole("button", { name: "Notes", exact: true })
    .click();
  await expect(page.locator(".title-pill-task")).toHaveText("Notes");
  await expect(composer(page)).toHaveValue("");
  await composer(page).fill(NOTES_DRAFT);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("list", { name: "Pip's tasks" })).toBeHidden();
  await expect(composer(page)).toHaveValue(NOTES_DRAFT);

  await search(page, TERM);
  await row(page, OLDER).click();
  await expect(palette(page)).toHaveCount(0);
  const older = unit(page, OLDER);
  await expect(older).toHaveAttribute("data-found", "ring");
  const room = await roomAround(page);
  expect(room.above).toBeGreaterThanOrEqual(48);
  expect(room.below).toBeGreaterThanOrEqual(48);
  // The main chat's own draft, untouched.
  await expect(composer(page)).toHaveValue(DRAFT);

  // Notes, opened again from the sidebar, has its own draft as typed.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page
    .getByRole("list", { name: "Pip's tasks" })
    .getByRole("button", { name: "Notes", exact: true })
    .click();
  await expect(page.locator(".title-pill-task")).toHaveText("Notes");
  await expect(composer(page)).toHaveValue(NOTES_DRAFT);

  // Search opens with the word kept; the result opened again changes nothing in the main chat's
  // draft.
  await again(page);
  await expect(field(page)).toHaveValue(TERM);
  await row(page, OLDER).click();
  await expect(unit(page, OLDER)).toHaveAttribute("data-found", "ring");
  await expect(composer(page)).toHaveValue(DRAFT);
});

test("#3876: a tall message is landed on at the words searched for, and its ring goes when its chat is left", async ({
  page,
}) => {
  await openChat(page, "Main");
  await search(page, TALL);
  await page.keyboard.press("Enter");
  await expect(palette(page)).toHaveCount(0);
  await landedAtWords(page);
  await picture(page, "search-tall");
  // Another chat and back: no ring, and nothing restores it.
  const tasks = page.getByRole("list", { name: "Pip's tasks" });
  await tasks.getByRole("button", { name: "Notes", exact: true }).click();
  await expect(page.locator(".title-pill-task")).toHaveText("Notes");
  await tasks.getByRole("button", { name: "Main", exact: true }).click();
  await expect(unit(page, `the ${TALL} goes in the blue box`)).toHaveCount(1);
  await expect(marks(page)).toHaveCount(0);

  // The same at phone width, the word still in Search.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.keyboard.press("ControlOrMeta+K");
  await expect(field(page)).toHaveValue(TALL);
  await expect(palette(page).getByTestId("search-announcer")).not.toHaveText("");
  await page.keyboard.press("Enter");
  await expect(palette(page)).toHaveCount(0);
  await landedAtWords(page);
});

test("#3852: after another search, the ring stays and Search opens with the words last opened", async ({
  page,
}) => {
  await openChat(page, "Main");
  await search(page, TERM);
  await row(page, OLDER).click();
  await expect(unit(page, OLDER)).toHaveAttribute("data-found", "ring");
  // Another search, and a file opened from it, in the same bot: the ring stays.
  await search(page, "SOUL");
  await palette(page).getByRole("option", { name: "File SOUL.md, Pip", exact: true }).click();
  await expect(palette(page)).toHaveCount(0);
  await expect(unit(page, OLDER)).toHaveAttribute("data-found", "ring");
  await again(page);
  await expect(field(page)).toHaveValue("SOUL");
});

test("#3876: a message hit on a file delivery lands on the delivery, ringed whole", async ({
  page,
}) => {
  await openChat(page, "Main");
  own.write(botId, { "out/report.docx": "Example file bytes" });
  const hellos = transcript(page).getByText("Both bridges are closed.", { exact: true });
  await say(page, "Show the trail report", () => expect(hellos).toHaveCount(1));
  const delivery = transcript(page).getByTestId("bot-file").filter({ hasText: "report.docx" });
  await expect(delivery).toHaveCount(1);
  // A long answer after it takes it out of view.
  const ends = transcript(page).getByText("Line 200 of the long answer, kept whole to the end.");
  await say(page, "Give me the long answer once more", () => expect(ends).toHaveCount(3));
  await expect(delivery).not.toBeInViewport();

  await search(page, "report.docx");
  await palette(page)
    .getByTestId("search-group-messages")
    .getByRole("option", { name: /: report\.docx$/ })
    .click();
  await expect(palette(page)).toHaveCount(0);
  await expect(delivery).toBeInViewport();
  // The delivery's own row is the item, ringed whole.
  await expect(page.locator(".transcript .turn[data-found]")).toHaveAttribute("data-found", "ring");
  await expect(page.locator(".transcript .turn[data-found]")).toContainText("report.docx");
  await picture(page, "search-delivery");
});

/** The bot `name`'s chat, or its task `task`, opened from the sidebar. */
async function openBot(page: Page, name: string, task?: string) {
  await page.goto(own.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${name}(,|$)`) })
    .click();
  if (task)
    await page
      .getByRole("list", { name: `${name}'s tasks` })
      .getByRole("button", { name: task, exact: true })
      .click();
  await expect(composer(page)).toBeVisible();
}

const longEnds = (page: Page) =>
  transcript(page).getByText("Line 200 of the long answer, kept whole to the end.");
const messageRows = (page: Page) =>
  palette(page).getByTestId("search-group-messages").getByRole("option");

test("#3876: a hit only in a sent quote rings the whole message, the quote and its question", async ({
  page,
}) => {
  await seedBot(own.url, "Quill");
  await openBot(page, "Quill");
  const word = `ridge${randomBytes(3).toString("hex")}`;
  const hellos = transcript(page).getByText(HELLO, { exact: true });
  await say(
    page,
    `> Quoting "reviews.txt", line 2:\n> The ridge holds ${word}.\n\nWhat is there?`,
    () => expect(hellos).toHaveCount(1),
  );
  await say(page, "Give me the long answer", () => expect(longEnds(page)).toHaveCount(1));
  await search(page, word);
  await expect(messageRows(page)).toHaveCount(1);
  await messageRows(page).click();
  await expect(palette(page)).toHaveCount(0);
  await expect(page.locator(".transcript [data-found-ring]")).toHaveCount(1);
  const landed = transcript(page).locator("[data-found]");
  const quote = landed.getByTestId("sent-quote");
  await expect(quote).toContainText(word);
  await expect(quote).toBeInViewport();
  const ringed = (locator: ReturnType<Page["locator"]>) =>
    locator.evaluate((element) => element.closest("[data-found-ring]") !== null);
  expect(await ringed(quote)).toBe(true);
  expect(await ringed(landed.getByText("What is there?", { exact: true }))).toBe(true);
});

/** The item landed on, whole between the header and the composer, and the one thing ringed. */
async function landedWhole(page: Page, item: Locator) {
  await expect(palette(page)).toHaveCount(0);
  await expect(item).toHaveAttribute("data-found", "ring");
  await expect(page.locator(".transcript [data-found-ring]")).toHaveCount(1);
  expect(await item.evaluate((element) => element.matches("[data-found-ring]"))).toBe(true);
  const header = (await page.locator(".conversation-header").boundingBox())!;
  const view = (await transcript(page).boundingBox())!;
  const box = (await item.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(header.y + header.height);
  expect(box.y + box.height).toBeLessThanOrEqual(view.y + view.height);
}

/** At phone width, from the chat's end, the same result opened again from the words Search kept. */
async function landsAtPhoneWidth(page: Page, item: Locator) {
  await page.setViewportSize({ width: 390, height: 844 });
  await transcript(page).evaluate((view) => view.scrollTo({ top: view.scrollHeight }));
  await expect(item).not.toBeInViewport();
  await again(page);
  await messageRows(page).click();
  await landedWhole(page, item);
}

test("#4046: a hit in a bot-started task's brief lands on the brief, ringed", async ({ page }) => {
  const bot = await seedBot(own.url, "Briar");
  await seedTask(own.url, bot, "Garden plans");
  await openBot(page, "Briar", "Garden plans");
  const started = transcript(page).getByText(SAID.started, { exact: true });
  await say(page, "Please start a task for the hedge", () => expect(started).toHaveCount(1));
  const card = transcript(page).getByTestId("started-task-card");
  await expect(card.locator(".state")).toHaveText("Done");
  await card.getByRole("button", { name: `Open ${HEDGE.title}` }).click();
  const brief = transcript(page).getByTestId("task-brief");
  await expect(brief).toContainText(HEDGE.brief);
  await say(page, "Give me the long answer", () => expect(longEnds(page)).toHaveCount(1));
  await say(page, "Give me the long answer again", () => expect(longEnds(page)).toHaveCount(2));
  await expect(brief).not.toBeInViewport();
  await composer(page).fill(DRAFT);
  await search(page, "hedge along the lane");
  await expect(messageRows(page)).toHaveCount(1);
  await messageRows(page).click();
  await landedWhole(page, brief);
  await expect(page.locator(".title-pill-task")).toHaveText(HEDGE.title);
  await expect(composer(page)).toHaveValue(DRAFT);
  await picture(page, "search-brief");
  await landsAtPhoneWidth(page, brief);
});

/** A run's reply landed on for a hit on one of its notes the chat doesn't draw, ringed (#4453). */
async function landedOnReply(page: Page, text: string) {
  const reply = unit(page, text);
  await expect(palette(page)).toHaveCount(0);
  await expect(reply).toHaveAttribute("data-found", "ring");
  await expect(page.locator(".transcript [data-found-ring]")).toHaveCount(1);
  expect(
    await reply.evaluate(
      (element) =>
        element.matches("[data-found-ring]") || element.querySelector("[data-found-ring]") !== null,
    ),
  ).toBe(true);
  await expect(reply).toBeInViewport();
}

test("#4453: with Show commands off, a hit in a finished run's progress note lands on its reply, and the way back returns", async ({
  page,
}) => {
  await seedBot(own.url, "Fern");
  await openBot(page, "Fern");
  await composer(page).fill("Narrate only");
  await composer(page).press("Enter");
  await expect(page.getByTestId("status-line")).toContainText(SAID.narrationFirst);
  own.release();
  await expect(unit(page, SAID.narrationLast)).toHaveCount(1);
  await say(page, "Give me the long answer", () => expect(longEnds(page)).toHaveCount(1));
  // The note isn't drawn: its run has no line with Show commands off (#3888).
  await expect(transcript(page).getByText(SAID.narrationMiddle, { exact: true })).toHaveCount(0);
  await expect(unit(page, SAID.narrationLast)).not.toBeInViewport();
  await search(page, SAID.narrationMiddle);
  await expect(messageRows(page)).toHaveCount(1);
  await messageRows(page).click();
  await landedOnReply(page, SAID.narrationLast);
  await picture(page, "search-note");
  const back = transcript(page).locator("..").getByTestId("way-back");
  await expect(back).toHaveText("Back to where you were");
  await back.click();
  await expect(longEnds(page)).toBeInViewport();
  await expect(page.locator(".transcript [data-found]")).toHaveCount(0);
});

test("#4046 #4453: a hit in a progress note folded under a run still going opens its live row, then its reply once it ends", async ({
  page,
}) => {
  await seedBot(own.url, "Sorrel");
  await openBot(page, "Sorrel");
  await say(page, "Give me the long answer", () => expect(longEnds(page)).toHaveCount(1));
  await composer(page).fill("Please check this task slowly");
  await composer(page).press("Enter");
  const panel = page.getByTestId("status-panel");
  const live = panel.locator(".run-note").filter({ hasText: SAID.readOwnFirst });
  await expect(live).toHaveCount(1);
  await expect(live).toBeHidden();
  await search(page, SAID.readOwnFirst);
  await expect(messageRows(page)).toHaveCount(1);
  await messageRows(page).click();
  await landedWhole(page, live);
  await expect(page.getByTestId("status-line")).toHaveAttribute("aria-expanded", "true");
  // Once it ends, its notes go with its run line, which shows only with Show commands on (#3888):
  // the same hit lands on its reply.
  own.release();
  await expect(transcript(page).getByText(SAID.readOwn, { exact: true })).toHaveCount(1);
  await expect(panel).toHaveCount(0);
  await again(page);
  await messageRows(page).click();
  await landedOnReply(page, SAID.readOwn);
});

/** Landed on, and still there once the landing's scroll has been seen and answered. */
async function staysLanded(page: Page, item: Locator) {
  await expect(palette(page)).toHaveCount(0);
  await expect(item).toHaveAttribute("data-found", "ring");
  await page.evaluate(async () => {
    for (let n = 0; n < 3; n++) await new Promise((done) => requestAnimationFrame(done));
  });
  await landedWhole(page, item);
}

test("#4046 #4453: a hit in an early note of a long run lands on the note while it goes, then on its reply", async ({
  page,
}) => {
  await seedBot(own.url, "Yarrow");
  await openBot(page, "Yarrow");
  await say(page, "Give me the long answer", () => expect(longEnds(page)).toHaveCount(1));
  await composer(page).fill("Please walk the garden");
  await composer(page).press("Enter");
  const panel = page.getByTestId("status-panel");
  await expect(panel.locator(".run-note")).toHaveCount(WALK.notes.length + 1);
  const live = panel.locator(".run-note").filter({ hasText: WALK.first });
  await expect(live).toBeHidden();
  /** The rows below the note reach far past the view: the chat's end is not where it landed. */
  const below = () =>
    transcript(page).evaluate(
      (view) => (view.scrollHeight - view.scrollTop - view.clientHeight) / view.clientHeight,
    );
  await search(page, WALK.first);
  await expect(messageRows(page)).toHaveCount(1);
  await messageRows(page).click();
  await staysLanded(page, live);
  expect(await below()).toBeGreaterThan(0.25);
  own.release();
  await expect(transcript(page).getByText(WALK.end, { exact: true })).toHaveCount(1);
  // Ended, with Show commands off: the note isn't drawn, and the hit lands on the run's reply.
  await openBot(page, "Yarrow");
  await expect(transcript(page).getByText(WALK.first, { exact: true })).toHaveCount(0);
  await search(page, WALK.first);
  await messageRows(page).click();
  await landedOnReply(page, WALK.end);
});
