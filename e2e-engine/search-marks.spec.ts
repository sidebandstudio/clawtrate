// The words searched for, marked in the message a result opens (#3972), on an engine of this file's
// own, at 1440 wide and at phone width: in prose, bold, a link, a table, a code block and a
// footnote, and never in what the chat writes itself, such as "Show all 20 lines". The first is
// brought into view, sideways too. They are marked again when the message is drawn anew, and the
// marks go when the ring goes. A sent quote, a draft card, a task's brief, a bot's note on the way and
// the card another bot's message is drawn as are marked as well. The result's snippet reads as the
// chat does, with code as it was written.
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
  palette,
  picture,
  rows,
  say,
  search,
  SIZES,
  transcript,
} from "./searching.ts";
import { seedBot, seedTask } from "./seed.ts";
import { ANSWER, openMain, send, startedTask, startStopEngine } from "./stop-handoffs-engine.ts";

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

test("#3972 #4730: a sent quote, a draft card, a task's brief and a note the bot said on the way are marked", async ({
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
  await expect(transcript(page).getByText(SAID.narrationFirst, { exact: true })).toHaveCount(1);
  own.release();
  await expect(transcript(page).getByText(SAID.narrationLast, { exact: true })).toHaveCount(1);
  await say(page, "Give me the long answer");
  await expect(longEnds(page)).toHaveCount(1);

  await land(page, "a wagtail");
  await expect(found(page).getByTestId("sent-quote")).toContainText("a wagtail");
  await expect.poll(() => marked(page)).toEqual(["text: a wagtail"]);
  await land(page, "two open projects");
  await expect.poll(() => marked(page)).toEqual(["text: two open projects"]);
  await land(page, "files in my folder");
  await expect(found(page)).toContainText(SAID.narrationMiddle);
  await expect.poll(() => marked(page)).toEqual(["text: files in my folder"]);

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

test("#4469: a result for a message one bot sent another, or for a reply that came back, lands on its card, ringed, with the words marked where the card draws them", async ({
  page,
}) => {
  const e = await startStopEngine();
  try {
    const pip = await e.bot("Pip");
    const june = await e.bot("June");
    await openMain(page, e, "Pip");
    const source = e.mainTask(pip);
    const said = (words: string) => transcript(page).getByText(words, { exact: true });
    // June's reply comes back to Pip and starts a run there.
    await send(
      page,
      "Steps: message June about Steps: reply The lantern code is nine.; reply Asked.",
    );
    const asked = await startedTask(e, source, june);
    await expect(said(ANSWER)).toHaveCount(1);
    // Pip stops waiting for June to read what the person writes, so June's reply starts no run.
    await send(page, "Steps: message June and wait about hold the harbour gate; reply Not yet.");
    await expect.poll(() => e.waiting("run")).toBe(1);
    await send(page, "Never mind the gate");
    await expect(said(ANSWER)).toHaveCount(2);
    e.letGo("run");
    await expect(transcript(page).getByTestId("incoming-line")).toHaveCount(1);
    // Enough below each card that the chat opens with it out of view.
    const long = `Steps: reply ${"The tide turns at noon. ".repeat(200)}`;
    for (const taskId of [source, asked]) {
      expect((await e.wire.command("message.send", { taskId, text: long })).ok).toBe(true);
      await expect
        .poll(async () => (await e.wire.read(taskId)).turns.every((each) => each.endedAt !== null))
        .toBe(true);
    }

    const received = transcript(page).getByTestId("received-card");
    const late = transcript(page).getByTestId("incoming-line");
    /** Opens the one result for `words` whose name is `name`. */
    const open = async (words: string, name: RegExp) => {
      await search(page, words);
      const row = rows(page).and(page.getByRole("option", { name }));
      await expect(row).toHaveCount(1);
      await row.click();
      await expect(palette(page)).toHaveCount(0);
    };
    await expect(received).not.toBeInViewport();
    for (const reloaded of [false, true]) {
      await page.setViewportSize({ width: 1440, height: 900 });
      if (reloaded) await openMain(page, e, "Pip");
      for (const { width, height } of SIZES) {
        await page.setViewportSize({ width, height });
        // What June sent back, in Pip's conversation.
        await open("lantern code", /^Message in Main, .*: The lantern code is nine\.$/);
        await expect(found(page)).toHaveCount(1);
        await expect(received.and(found(page))).toHaveAttribute("data-found", "ring");
        await expect(received).toBeInViewport();
        // A phone's line is cut off inside these words, so there the card opens to them.
        if (width === 1440) await expect(received).not.toHaveAttribute("open");
        else await expect(received).toHaveAttribute("open");
        await expect.poll(() => marked(page)).toEqual(["text: lantern code"]);
        await expect(page.getByTestId("chat-link-announcer")).toHaveText(/^Opened /);
        if (!reloaded && width === 1440) await picture(page, "bot-message-back");
        await page.setViewportSize({ width, height });
        // Its reply that started no run: its line draws none of the words, so it opens.
        await open("long job", /^Message in Main, .*: On it\. Finished the long job\.$/);
        await expect(found(page)).toHaveCount(1);
        await expect(late.and(found(page))).toHaveAttribute("data-found", "ring");
        await expect(late).toBeInViewport();
        await expect(late).toHaveAttribute("open");
        await expect.poll(() => marked(page)).toEqual(["text: long job"]);
        if (!reloaded && width === 1440) await picture(page, "bot-message-late");
        await page.setViewportSize({ width, height });
        await late.locator(":scope > summary").click();
        await expect.poll(() => marked(page)).toEqual([]);
        // What Pip sent June, in June's task.
        await open("reply The lantern", /^Message in Steps: reply .*: Steps: reply The lantern/);
        await expect(found(page)).toHaveCount(1);
        await expect(received.and(found(page))).toHaveAttribute("data-found", "ring");
        await expect(received).toBeInViewport();
        await expect.poll(() => marked(page)).toEqual(["text: reply The lantern"]);
        await page.setViewportSize({ width, height });
      }
    }
  } finally {
    await e.remove();
  }
});

test("#4469: a card whose first line doesn't say the words opens as the result lands, never again once the person closes it, and the way back leaves it as they last had it", async ({
  page,
}) => {
  const e = await startStopEngine();
  try {
    const pip = await e.bot("Pip");
    await e.bot("June");
    await openMain(page, e, "Pip");
    // June's reply comes back in two parts: the card's first line is "On it."
    await send(page, "Steps: message June about hold the harbour gate; reply Asked.");
    await expect.poll(() => e.waiting("run")).toBe(1);
    e.letGo("run");
    const answers = transcript(page).getByText(ANSWER, { exact: true });
    await expect(answers).toHaveCount(1);
    const taskId = e.mainTask(pip);
    const write = (text: string) => e.wire.command("message.send", { taskId, text });
    await write(`Steps: reply ${"The tide turns at noon. ".repeat(200)}`);
    await write("Is it noon?");
    await expect(answers).toHaveCount(2);

    const card = transcript(page).getByTestId("received-card");
    const summary = card.locator(":scope > summary");
    const back = page.getByTestId("way-back");
    const goBack = async () => {
      await expect(back).toHaveText("Back to where you were");
      await back.click();
      await expect(found(page)).toHaveCount(0);
      await expect(answers.last()).toBeInViewport();
    };
    const open = async (words: string) => {
      await search(page, words);
      const name = /^Message in Main, .*: On it\. Finished the long job\.$/;
      await rows(page).and(page.getByRole("option", { name })).click();
      await expect(card.and(found(page))).toHaveAttribute("data-found", "ring");
      await expect(card).toBeInViewport();
    };
    await expect(card).not.toBeInViewport();
    // The first line says these: the card stays folded.
    await open("On it");
    await expect.poll(() => marked(page)).toEqual(["text: On it"]);
    await expect(card).not.toHaveAttribute("open");
    await goBack();

    // Everything said from here on.
    await page.getByTestId("chat-link-announcer").evaluate((line) => {
      const said: string[] = ((window as unknown as { said: string[] }).said = []);
      new MutationObserver(() => line.textContent && said.push(line.textContent)).observe(line, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    });
    await open("the long job");
    await expect(card).toHaveAttribute("open");
    await expect.poll(() => marked(page)).toEqual(["text: the long job"]);
    expect(await inView(page, 0)).toBe(true);
    const said = () => page.evaluate(() => (window as unknown as { said: string[] }).said);
    await expect.poll(said).toEqual([expect.stringMatching(/^Opened /)]);
    await goBack();
    await expect(card).not.toHaveAttribute("open");

    // Closed by the person, it stays closed as the chat goes on.
    await open("the long job");
    await expect(card).toHaveAttribute("open");
    await summary.click();
    await write("Is it noon yet?");
    await expect(answers).toHaveCount(3);
    await expect(card).not.toHaveAttribute("open");
    expect(await marked(page)).toEqual([]);
    // Opened by the person, it stays open on the way back.
    await summary.click();
    await expect.poll(() => marked(page)).toEqual(["text: the long job"]);
    await back.click();
    await expect(found(page)).toHaveCount(0);
    await expect(card).toHaveAttribute("open");
  } finally {
    await e.remove();
  }
});

test("#4469: a card stays shut only when its first line shows the words as they are marked: not cut off at its end, nor said apart", async ({
  page,
}) => {
  const e = await startStopEngine();
  try {
    const pip = await e.bot("Pip");
    await e.bot("June");
    await openMain(page, e, "Pip");
    const answers = transcript(page).getByText(ANSWER, { exact: true });
    // A first line too long for its room at any width, then one that says "long" and "job" apart,
    // with "long job" on the line below it.
    const ferry = `${"The ferry is late again. ".repeat(30)}The heron waits.`;
    const jobs = "A long and busy job.\n\nThe long job is done.";
    for (const [n, words] of [ferry, jobs].entries()) {
      await send(page, `Steps: message June about Steps: reply ${words}; reply Asked.`);
      await expect(answers).toHaveCount(n + 1);
    }
    const taskId = e.mainTask(pip);
    const write = (text: string) => e.wire.command("message.send", { taskId, text });
    await write(`Steps: reply ${"The tide turns at noon. ".repeat(200)}`);
    await write("Is it noon?");
    await expect(answers).toHaveCount(3);

    const received = transcript(page).getByTestId("received-card");
    await expect(received).toHaveCount(2);
    // What June sent back: the request to it says the same words, and goes on after them.
    const ends = [/^Message in Main, .*The heron waits\.$/, /^Message in Main, .*job is done\.$/];
    /** Opens the result for `words` in Pip's conversation, on the `nth` card. */
    const open = async (words: string, nth: number) => {
      await search(page, words);
      await rows(page)
        .and(page.getByRole("option", { name: ends[nth]! }))
        .click();
      await expect(palette(page)).toHaveCount(0);
      await expect(received.nth(nth).and(found(page))).toHaveAttribute("data-found", "ring");
    };
    const goBack = async (nth: number) => {
      await page.getByTestId("way-back").click();
      await expect(found(page)).toHaveCount(0);
      await expect(received.nth(nth)).not.toHaveAttribute("open");
    };
    for (const { width, height } of SIZES) {
      await page.setViewportSize({ width, height });
      for (const [words, nth] of [
        ["heron waits", 0],
        ["long job", 1],
      ] as const) {
        await open(words, nth);
        await expect(received.nth(nth)).toHaveAttribute("open");
        await expect.poll(() => marked(page)).toEqual([`text: ${words}`]);
        await expect.poll(() => inView(page, 0)).toBe(true);
        await goBack(nth);
      }
    }
    // Said whole where the first line shows it, the card stays shut.
    await page.setViewportSize({ width: 1440, height: 900 });
    await open("long and busy", 1);
    await expect.poll(() => marked(page)).toEqual(["text: long and busy"]);
    await expect(received.nth(1)).not.toHaveAttribute("open");
    expect(await inView(page, 0)).toBe(true);
  } finally {
    await e.remove();
  }
});

test("#4560: the same result opened twice is said twice, however late the page is drawn", async ({
  page,
}) => {
  await seedBot(own.url, "Rill");
  await openBot(page, own.url, "Rill");
  await say(page, KESTREL.ask);
  await expect(transcript(page).getByText(KESTREL.end)).toHaveCount(1);
  await page.getByTestId("chat-link-announcer").evaluate((line) => {
    const said: string[] = ((window as unknown as { said: string[] }).said = []);
    new MutationObserver(() => line.textContent && said.push(line.textContent)).observe(line, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  });
  const said = () => page.evaluate(() => (window as unknown as { said: string[] }).said);
  const opened = expect.stringMatching(/^Opened /);
  await land(page, "KESTREL");
  await expect.poll(said).toEqual([opened]);
  // From here a frame asked for within a frame comes at once, before anything of the first is drawn:
  // the latest a page can be drawn, on any computer.
  await page.evaluate(() => {
    const next = window.requestAnimationFrame.bind(window);
    let within = false;
    window.requestAnimationFrame = (run) => {
      if (within) {
        queueMicrotask(() => run(performance.now()));
        return 0;
      }
      return next((time) => {
        within = true;
        try {
          run(time);
        } finally {
          within = false;
        }
      });
    };
  });
  await land(page, "KESTREL");
  await expect.poll(said).toEqual([opened, opened]);
});

test("#9332 #9334: words typed without accents, or that stand apart, are found and marked in the message a result opens", async ({
  page,
}) => {
  const bot = await seedBot(own.url, "Bayberry");
  await seedTask(own.url, bot, "Alder log");
  await openBot(page, own.url, "Bayberry", "Alder log");
  await say(page, "The dentist at Café Müller moved my appointment to Friday");
  await expect(transcript(page).getByText("moved my appointment")).toBeVisible();
  for (const { width, height } of SIZES) {
    await page.setViewportSize({ width, height });
    await land(page, "cafe muller");
    await expect.poll(() => marked(page)).toEqual([expect.stringMatching(/: Café Müller$/)]);
    await land(page, "friday dentist");
    await expect
      .poll(() => marked(page))
      .toEqual([expect.stringMatching(/: dentist$/), expect.stringMatching(/: Friday$/)]);
    expect(await inView(page, 0)).toBe(true);
  }
});
