// Search lands on the right line and brings the reader back (#3852), on an engine of this file's
// own with one bot: a chat with an older and a newer message holding the same word, a long answer
// after each, and a draft typed before searching. The exact message comes first; the older one is
// landed on, marked with room above and below it, with the newer one named under it; Search opens
// again with the word typed; and Back to where you were returns to the chat, its reading place and
// its draft, character for character. Dismissing a result changes nothing in the draft. With
// CLAWTRATE_SEARCH_PICTURES set to a folder, the results, the message landed on and the way back
// are also saved there as pictures: at 1440 wide and at phone width, dark and then light. A message
// taller than the chat is landed on where the word is first marked, the marks go with the Found
// line, and a message written in Markdown reads as plain text in its result row. A newer message
// holding the word only in a link's address is not named; a place just above the end comes back
// as it was; and each Found line's Back to results opens Search with its own word.
import { expect, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { startScriptEngine, type ScriptEngine } from "./script-engine.ts";
import { seedBot, seedTask } from "./seed.ts";

/** A word only this run's messages hold. */
const TERM = `beacon${randomBytes(3).toString("hex")}`;
const OLDER = `Name the garden list ${TERM}`;
const NEWER = `${TERM} now starts at nine`;
/** Asks for a reply holding the word only in a link's address (script-engine.ts). */
const LINKED = `Link this backwards: ${[...TERM].reverse().join("")}`;
/** A word only in the Notes task's one message. */
const OTHER = `wren${randomBytes(3).toString("hex")}`;
const OTHER_SAID = `The ${OTHER} lives in the notes`;
/** Another word, in one message and in part of a task's title. */
const MOON = `moon${randomBytes(3).toString("hex")}`;
const MOON_SAID = `Plan the ${MOON} walk`;
/** A message far taller than the chat, its own word deep in it. */
const TALL = `heron${randomBytes(3).toString("hex")}`;
const TALL_SAID = Array.from({ length: 60 }, (_, n) =>
  n === 44 ? `Row 45: the ${TALL} goes in the blue box.` : `Row ${n + 1} of the packing list.`,
).join("\n");
/** A message in Markdown, and its row's words as plain text. */
const MD = `otter${randomBytes(3).toString("hex")}`;
const MD_SAID = `### Notes for ${MD}: **two** \`steps\` and [a link](https://example.com)`;
const MD_PLAIN = `Notes for ${MD}: two steps and a link`;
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
const foundLine = (page: Page) => page.getByTestId("found-line");
/** A message's row, by its words: the chat is named by its first message, which holds the word too. */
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

/** The first place the word is marked in the message found, as drawn now, and how many there are. */
const firstMark = (page: Page) =>
  page.evaluate(() => {
    const registry = (CSS as unknown as { highlights?: Map<string, Set<Range>> }).highlights;
    const marks = registry?.get("clawtrate-found");
    const first = marks ? [...marks][0] : undefined;
    if (!marks || !first) return null;
    const box = first.getBoundingClientRect();
    return { top: box.top, bottom: box.bottom, count: marks.size };
  });

/** A tall message landed on: at its first mark, on screen and below the band under the header. */
async function landedOnMark(page: Page) {
  const tall = unit(page, `the ${TALL} goes in the blue box`);
  await expect(tall).toHaveAttribute("data-found", "");
  const header = (await page.locator(".conversation-header").boundingBox())!;
  const view = (await transcript(page).boundingBox())!;
  // Taller than the chat: its top is out of view above.
  expect((await tall.boundingBox())!.y).toBeLessThan(view.y);
  const mark = (await firstMark(page))!;
  expect(mark.count).toBe(1);
  expect(mark.top).toBeGreaterThanOrEqual(header.y + header.height + 24);
  expect(mark.bottom).toBeLessThanOrEqual(view.y + view.height);
}

/** Where `locator` is drawn from the top of the transcript. */
const topIn = (page: Page, locator: ReturnType<Page["locator"]>) =>
  locator.evaluate((element) => {
    const scroller = element.closest('[data-testid="transcript"]')!;
    return element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  });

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
  await say(page, LINKED, () =>
    expect(transcript(page).getByText("The list", { exact: true })).toHaveCount(1),
  );
  await say(page, MOON_SAID, () => expect(hellos).toHaveCount(3));
  await say(page, TALL_SAID, () => expect(hellos).toHaveCount(4));
  await say(page, MD_SAID, () => expect(hellos).toHaveCount(5));
  await say(page, "Give me the long answer again", () => expect(ends).toHaveCount(2));
  await page
    .getByRole("list", { name: "Pip's tasks" })
    .getByRole("button", { name: "Notes", exact: true })
    .click();
  await expect(page.locator(".title-pill-task")).toHaveText("Notes");
  await say(page, OTHER_SAID, () => expect(hellos).toHaveCount(1));
});

test("#3852: an older result is landed on with room around it, names the newer one, and Back returns to the place and the draft", async ({
  page,
}) => {
  await openChat(page, "Main");
  // Reading the last long answer, part way up it.
  const reading = transcript(page)
    .getByText("Line 120 of the long answer, kept whole to the end.")
    .last();
  await reading.evaluate((line) => line.scrollIntoView({ block: "center" }));
  await expect(reading).toBeInViewport();
  const readAt = await topIn(page, reading);
  await composer(page).fill(DRAFT);

  // A message with the word as typed comes before a task with it inside a longer word, and is the
  // one Enter opens.
  await search(page, MOON);
  const groups = palette(page).locator('[data-testid^="search-group-"]');
  await expect(groups.first()).toHaveAttribute("data-testid", "search-group-messages");
  await expect(groups.nth(1)).toHaveAttribute("data-testid", "search-group-tasks");
  await expect(row(page, MOON_SAID)).toHaveAttribute("aria-selected", "true");
  await field(page).press("Escape");

  // The chat named by the first message holds the word too, and comes first; under it, the two
  // messages with the word, newest first, then the reply that holds it only in a link.
  await search(page, TERM);
  await expect(groups.first()).toHaveAttribute("data-testid", "search-group-tasks");
  const rows = palette(page).getByTestId("search-group-messages").getByRole("option");
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toHaveAccessibleName(new RegExp(`: ${NEWER}$`));
  await expect(rows.nth(1)).toHaveAccessibleName(new RegExp(`: ${OLDER}$`));
  await expect(rows.nth(2)).toHaveAccessibleName(/: The list$/);
  await picture(page, "search-results");

  // The older one, landed on and marked, with room above and below it.
  await row(page, OLDER).click();
  await expect(palette(page)).toHaveCount(0);
  const older = unit(page, OLDER);
  await expect(older).toHaveAttribute("data-found", "");
  const room = await roomAround(page);
  expect(room.above).toBeGreaterThanOrEqual(48);
  expect(room.below).toBeGreaterThanOrEqual(48);
  await expect(foundLine(page)).toContainText(`Found “${TERM}”`);
  // The newer message with the same words, named at the one found.
  const note = older.getByTestId("found-note");
  await expect(note).toContainText(`There's a newer message about “${TERM}” below.`);
  await expect(composer(page)).toHaveValue(DRAFT);
  await picture(page, "search-landed");

  // Shown, it is the one marked, and the older one is no longer: the newest message the word shows
  // in, not the later reply that holds it only in a link's address.
  await note.getByRole("button", { name: "Show it" }).click();
  const newer = unit(page, NEWER);
  await expect(newer).toHaveAttribute("data-found", "");
  await expect(newer).toBeInViewport();
  await expect(older).not.toHaveAttribute("data-found");
  await expect(newer.getByTestId("found-note")).toHaveCount(0);

  // Search opens again with the word as it was typed, selected; closing it leaves the mark.
  await foundLine(page).getByRole("button", { name: "Back to results" }).click();
  await expect(field(page)).toHaveValue(TERM);
  expect(
    await field(page).evaluate(
      (input: HTMLInputElement) => input.selectionEnd! - input.selectionStart!,
    ),
  ).toBe(TERM.length);
  await field(page).press("Escape");
  await expect(palette(page)).toHaveCount(0);
  await expect(newer).toHaveAttribute("data-found", "");

  // Back: the place read before searching, and the draft, character for character.
  await foundLine(page).getByRole("button", { name: "Back to where you were" }).click();
  await expect(foundLine(page)).toHaveCount(0);
  await expect(page.locator(".msg-unit[data-found]")).toHaveCount(0);
  await expect(reading).toBeInViewport();
  await expect.poll(() => topIn(page, reading)).toBeCloseTo(readAt, -1);
  await expect(composer(page)).toBeFocused();
  await expect(composer(page)).toHaveValue(DRAFT);
  await picture(page, "search-back");

  // A result opened and dismissed leaves the draft as it was.
  await search(page, TERM);
  await palette(page).getByTestId("search-group-messages").getByRole("option").first().click();
  await expect(foundLine(page)).toBeVisible();
  await foundLine(page).getByRole("button", { name: "Dismiss" }).click();
  await expect(foundLine(page)).toHaveCount(0);
  await expect(page.locator(".msg-unit[data-found]")).toHaveCount(0);
  await expect(composer(page)).toBeFocused();
  await expect(composer(page)).toHaveValue(DRAFT);
});

test("#3852: at phone width, a result in another chat, then back to the draft typed in this one", async ({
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
  await expect(older).toHaveAttribute("data-found", "");
  const room = await roomAround(page);
  expect(room.above).toBeGreaterThanOrEqual(48);
  expect(room.below).toBeGreaterThanOrEqual(48);
  await expect(older.getByTestId("found-note")).toContainText(
    `There's a newer message about “${TERM}” below.`,
  );
  await expect(foundLine(page)).toContainText(`Found “${TERM}”`);
  // The main chat's own draft, untouched.
  await expect(composer(page)).toHaveValue(DRAFT);

  // Back: the chat the result was opened from, its draft as typed, its composer focused.
  await foundLine(page).getByRole("button", { name: "Back to where you were" }).click();
  await expect(foundLine(page)).toHaveCount(0);
  await expect(page.locator(".title-pill-task")).toHaveText("Notes");
  await expect(composer(page)).toBeFocused();
  await expect(composer(page)).toHaveValue(NOTES_DRAFT);

  // Search opens with the word kept; the result opened again and dismissed changes nothing in the
  // main chat's draft.
  await page.keyboard.press("ControlOrMeta+K");
  await expect(field(page)).toHaveValue(TERM);
  await expect(palette(page).getByTestId("search-announcer")).not.toHaveText("");
  await row(page, OLDER).click();
  await expect(foundLine(page)).toBeVisible();
  await foundLine(page).getByRole("button", { name: "Dismiss" }).click();
  await expect(foundLine(page)).toHaveCount(0);
  await expect(page.locator(".msg-unit[data-found]")).toHaveCount(0);
  await expect(composer(page)).toHaveValue(DRAFT);
});

test("#3852: a tall message is landed on at its first mark, the marks go with the Found line, and a Markdown message's row reads as plain text", async ({
  page,
}) => {
  await openChat(page, "Main");
  await search(page, MD);
  await expect(row(page, MD_PLAIN)).toHaveCount(1);
  await expect(row(page, MD_PLAIN).locator(".s-second")).toHaveText(MD_PLAIN);
  await picture(page, "search-results-markdown");
  await field(page).press("Escape");

  await search(page, TALL);
  await page.keyboard.press("Enter");
  await expect(palette(page)).toHaveCount(0);
  await landedOnMark(page);
  await picture(page, "search-tall");
  await foundLine(page).getByRole("button", { name: "Dismiss" }).click();
  await expect.poll(() => firstMark(page)).toBeNull();
  await expect(page.locator(".msg-unit[data-found]")).toHaveCount(0);

  // The same at phone width, the word still in Search.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.keyboard.press("ControlOrMeta+K");
  await expect(field(page)).toHaveValue(TALL);
  await expect(palette(page).getByTestId("search-announcer")).not.toHaveText("");
  await page.keyboard.press("Enter");
  await expect(palette(page)).toHaveCount(0);
  await landedOnMark(page);
});

/** How far the chat is from its end, in pixels. */
const fromEnd = (page: Page) =>
  transcript(page).evaluate((element) =>
    Math.round(element.scrollHeight - element.scrollTop - element.clientHeight),
  );

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  test(`#3852: at ${width}, a place just above the end comes back as it was from a result in another chat`, async ({
    page,
  }) => {
    await openChat(page, "Main");
    await page.setViewportSize({ width, height });
    await composer(page).fill(DRAFT);
    // 70 px above the end: near it, but not following it.
    await transcript(page).evaluate((element) => {
      element.scrollTop = element.scrollHeight - element.clientHeight - 70;
    });
    await expect.poll(() => fromEnd(page)).toBe(70);

    await search(page, OTHER);
    await row(page, OTHER_SAID).click();
    await expect(page.locator(".title-pill-task")).toHaveText("Notes");
    await foundLine(page).getByRole("button", { name: "Back to where you were" }).click();
    await expect(foundLine(page)).toHaveCount(0);
    await expect(composer(page)).toHaveValue(DRAFT);
    await expect.poll(() => fromEnd(page)).toBeGreaterThanOrEqual(68);
    expect(await fromEnd(page)).toBeLessThanOrEqual(72);
  });
}

test("#3852: Back to results opens Search with the Found line's own words, after another search", async ({
  page,
}) => {
  await openChat(page, "Main");
  await search(page, TERM);
  await row(page, OLDER).click();
  await expect(foundLine(page)).toContainText(`Found “${TERM}”`);
  // Another search, and a file opened from it, in the same bot: the Found line stays.
  await search(page, "SOUL");
  await palette(page).getByRole("option", { name: "File SOUL.md, Pip", exact: true }).click();
  await expect(palette(page)).toHaveCount(0);
  await expect(foundLine(page)).toContainText(`Found “${TERM}”`);
  await foundLine(page).getByRole("button", { name: "Back to results" }).click();
  await expect(field(page)).toHaveValue(TERM);
});
