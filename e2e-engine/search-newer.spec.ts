// Under a message a result opens, one line when a newer message in the same chat says the same
// words, with Show it, which lands on the newest and marks it (#3972). On an engine of this file's
// own. The chat's own controls and a link's address are not a message's words. With
// CLAWTRATE_SEARCH_PICTURES set to a folder, the line is saved there as pictures.
import { expect, test, type Page } from "@playwright/test";
import { BIRD_PAGE, QUIET, startScriptEngine, TIDES, type ScriptEngine } from "./script-engine.ts";
import {
  composer,
  found,
  inView,
  longEnds,
  marked,
  openBot,
  palette,
  picture,
  rows,
  say,
  search,
  SIZES,
  transcript,
} from "./searching.ts";
import { seedBot, seedTask } from "./seed.ts";

let own: ScriptEngine;
let botId: string;

test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  own = await startScriptEngine();
  botId = await seedBot(own.url, "Wren");
});
test.afterAll(async () => own?.stop());

const note = (page: Page) => transcript(page).getByTestId("newer-note");
const hellos = (page: Page) => transcript(page).getByText("Hello from the scripted bot.");

/** A task of Wren's opened, with its messages said in order, each answered before the next. */
async function chat(page: Page, name: string, said: readonly string[]) {
  await seedTask(own.url, botId, name);
  await openBot(page, own.url, "Wren", name);
  let answered = 0;
  let long = 0;
  for (const text of said) {
    await say(page, text);
    if (text.includes("long answer")) await expect(longEnds(page)).toHaveCount((long += 1));
    else if (text === QUIET.ask) await expect(transcript(page).getByText(QUIET.end)).toHaveCount(1);
    else await expect(hellos(page)).toHaveCount((answered += 1));
  }
}

/** The result that reads `text`, opened from a search of `term`. */
async function open(page: Page, term: string, text: string) {
  await search(page, term);
  await rows(page).filter({ hasText: text }).click();
  await expect(palette(page)).toHaveCount(0);
  await expect(page.locator(".transcript [data-found-ring]")).toHaveCount(1);
  await expect(found(page)).toContainText(text);
}

test("#3972: under a found message, one line says a newer one has the words, and Show it lands on the newest, marked", async ({
  page,
}) => {
  await chat(page, "Studio accounts", [
    "Please draft the March invoice for the studio.",
    "Is the invoice for March paid?",
    "Give me the long answer",
    "The studio changed the invoice date to the ninth.",
    "Give me the long answer again",
  ]);
  await composer(page).fill("Unsent words  ");
  for (const { width, height } of SIZES) {
    await page.setViewportSize({ width, height });
    await open(page, "invoice", "Please draft the March invoice");
    await expect(note(page)).toHaveText("A newer message below also says “invoice”. Show it");
    await expect(note(page)).toBeInViewport({ ratio: 1 });
    if (width === 1440) {
      await picture(page, "newer");
      await page.setViewportSize({ width, height });
    }
    await note(page).getByRole("button", { name: "Show it" }).click();
    await expect(found(page)).toContainText("changed the invoice date to the ninth");
    await expect(page.locator(".transcript [data-found-ring]")).toHaveCount(1);
    await expect(note(page)).toHaveCount(0);
    await expect.poll(() => marked(page)).toEqual(["text: invoice"]);
    expect(await inView(page, 0)).toBe(true);
    // Focus is given in the press, to the chat; the words not sent stay.
    await expect(transcript(page)).toBeFocused();
    await expect(composer(page)).toHaveValue("Unsent words  ");
  }
  // Left with its chat, and not there on coming back.
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, "invoice", "Please draft the March invoice");
  await expect(note(page)).toHaveCount(1);
  const tasks = page.getByRole("list", { name: "Wren's tasks" });
  await tasks.getByRole("button", { name: "Main", exact: true }).click();
  await expect(note(page)).toHaveCount(0);
  await tasks.getByRole("button", { name: "Studio accounts", exact: true }).click();
  await expect(longEnds(page)).toHaveCount(2);
  await expect(found(page)).toHaveCount(0);
  await expect(note(page)).toHaveCount(0);
});

/** Two frames on: what the line reads is read by then. */
const frames = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );

test("#3972: words only in a newer message's control or link address get no line, until one says them", async ({
  page,
}) => {
  await chat(page, "Field log", [
    "Keep it to 20 lines, please.",
    "Where was the kestrel?",
    QUIET.ask,
  ]);
  for (const [term, text] of [
    ["kestrel", "Where was the kestrel?"],
    ["20 lines", "Keep it to 20 lines"],
  ] as const) {
    await open(page, term, text);
    await expect(transcript(page).getByRole("button", { name: "Show all 20 lines" })).toHaveCount(
      1,
    );
    await expect.poll(async () => (await marked(page)).length).toBe(1);
    await frames(page);
    await expect(note(page)).toHaveCount(0);
  }
  // Still shown, the message gets the line as soon as a newer one says it.
  await say(page, "Then 20 lines more.");
  await expect(note(page)).toHaveText("A newer message below also says “20 lines”. Show it");
});

test("#3972: a reply still arriving is not read again on each of its words", async ({ page }) => {
  await openBot(page, own.url, "Wren", "Field log");
  await open(page, "20 lines", "Keep it to 20 lines");
  await expect(note(page)).toHaveCount(1);
  await page.evaluate(() => {
    const query = Element.prototype.querySelectorAll;
    const counted = window as unknown as { reads: number };
    counted.reads = 0;
    Element.prototype.querySelectorAll = function (this: Element, selector: string) {
      if (selector.startsWith("[data-message]:not(.skill-note")) counted.reads += 1;
      return query.call(this, selector);
    } as typeof Element.prototype.querySelectorAll;
  });
  // It arrives in more than twenty pieces.
  await say(page, "Give me the long answer");
  await expect(longEnds(page)).toHaveCount(1);
  await frames(page);
  const reads = await page.evaluate(() => (window as unknown as { reads: number }).reads);
  // As the question is kept, as the reply starts, and as it is kept and ends.
  expect(reads).toBeGreaterThan(0);
  expect(reads).toBeLessThanOrEqual(4);
});

test("#3972: the line quotes at most 40 characters of the words searched for", async ({ page }) => {
  const words = "the long path beside the old canal near the mill";
  await chat(page, "Walks", [`Take ${words} today.`, `Take ${words} tomorrow.`]);
  await open(page, words, "today");
  await expect(note(page)).toHaveText(
    "A newer message below also says “the long path beside the old canal near…”. Show it",
  );
});

test("#4271: a newer message with the words only behind its Show all gets the line, and they are marked once shown", async ({
  page,
}) => {
  await chat(page, "Shore watch", ["Was there a cormorant?", TIDES.ask]);
  await open(page, "cormorant", "Was there a cormorant?");
  await expect(note(page)).toHaveText("A newer message below also says “cormorant”. Show it");
  await note(page).getByRole("button", { name: "Show it" }).click();
  await expect(found(page)).toContainText(TIDES.intro);
  await found(page).getByRole("button", { name: "Show all 120 lines" }).click();
  await expect.poll(() => marked(page)).toEqual(["pre: cormorant"]);
});

test("#4271: a newer page with the words in its name gets the line, and Show it marks them there", async ({
  page,
}) => {
  await chat(page, "Bird watch", ["Where do we count each cormorant?"]);
  await say(page, BIRD_PAGE.ask);
  await expect(transcript(page).getByText(BIRD_PAGE.end)).toHaveCount(1);
  await open(page, "cormorant", "Where do we count each cormorant?");
  await expect(note(page)).toHaveText("A newer message below also says “cormorant”. Show it");
  await note(page).getByRole("button", { name: "Show it" }).click();
  await expect(found(page).locator(".interactive-title")).toHaveText(BIRD_PAGE.title);
  await expect.poll(() => marked(page)).toEqual(["text: Cormorant"]);
});
