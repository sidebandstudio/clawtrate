// Dictate in the composer, on the fixture's scripted speech source (`speech=` in the address):
// the microphone between the field and Send, the dictation bar with the words arriving and the
// level, Done putting the words where the caret was, Discard and Esc keeping the draft as it was,
// and the line after a refusal or a stop. With no source there is no microphone. Everything that
// moves is driven by the page clock, in steps, never waited for by the wall clock.
import { test, type Page } from "@playwright/test";
import type { BridgeCommand, TranscriptItem } from "../packages/core/src/index.ts";
import {
  contextFor,
  escapeSettings,
  expect,
  NOW,
  OTTO_DISK,
  pictureOnly,
  settle,
  settingsPage,
  SIZES,
  THEMES,
  type Size,
  type Theme,
} from "./fixture.ts";
import { onEngine, TASK, type Fixture } from "./link-chips-helpers.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
/** A narrow window with a pointer, for the hovered and focused button at phone width. */
const NARROW: Size = { name: "390", width: 390, height: 844 };

const SCENE = `scene=composer&${OTTO_DISK}&panel=closed`;
const SAID = "Clear the transcode cache and keep the old copy for a week.";
/** The words heard 2.3 s in: the third piece. */
const HEARD = "Clear the transcode cache and keep the old copy";
/** How long Done waits for the settled words (FINAL_WAIT_MS), and how soon they come here. */
const WAIT_MS = 1_000;
const SETTLE_MS = 300;

/** The scripted source as the check reads it back. */
type Scripted = {
  listens: number;
  finishes: number;
  cancels: number;
  listening: boolean;
  microphoneOn: boolean;
  settingsOpened: string | null;
};

// Hold the clock before navigation. Loading the app and its fonts can take more than a second.
async function holdClock(page: Page) {
  await page.clock.install({ time: new Date(NOW.getTime() - 60_000) });
  await page.clock.pauseAt(NOW);
}

/**
 * Open the composer with the page clock held, so nothing moves until the check runs it. `speech`
 * names the fixture's scripted source, or none; `extra` adds to the address.
 */
async function open(page: Page, theme: Theme, speech: string | null = "words", extra = "") {
  await holdClock(page);
  await page.goto(`/?${SCENE}${speech ? `&speech=${speech}` : ""}${extra}&theme=${theme}`);
  await page.locator(".app").waitFor();
  await page.evaluate(() => document.fonts.ready);
  await expect
    .poll(() => page.evaluate(() => document.fonts.check('15px "Figtree Variable"')))
    .toBe(true);
  await expect(field(page)).toBeVisible();
}

const composer = (page: Page) => page.getByTestId("composer");
const field = (page: Page) => page.getByTestId("composer-input");
const mic = (page: Page) => composer(page).getByRole("button", { name: "Dictate", exact: true });
const bar = (page: Page) => composer(page).getByRole("group", { name: "Dictation" });
const done = (page: Page) => bar(page).getByRole("button", { name: "Done", exact: true });
const discard = (page: Page) => bar(page).getByRole("button", { name: "Discard", exact: true });
const words = (page: Page) => page.getByTestId("dictation-words");
const time = (page: Page) => page.getByTestId("dictation-time");
const line = (page: Page) => page.getByTestId("dictation-line");
const title = (page: Page) => page.locator(".title-pill");
const scripted = (page: Page) =>
  page.evaluate(() => {
    const source = (window as unknown as { clawtrateSpeech: Scripted }).clawtrateSpeech;
    return {
      listens: source.listens,
      finishes: source.finishes,
      cancels: source.cancels,
      listening: source.listening,
      microphoneOn: source.microphoneOn,
      settingsOpened: source.settingsOpened,
    };
  });
/** Finished or cancelled, in all. */
const ends = async (page: Page) => {
  const source = await scripted(page);
  return source.finishes + source.cancels;
};

/** Run the page clock `ms` forward in steps of 50 ms, so every frame and step between runs. */
async function run(page: Page, ms: number) {
  for (let left = ms; left > 0; left -= 50) await page.clock.runFor(Math.min(50, left));
}

/** The scale of each bar of the level, as drawn. */
const levels = (page: Page) =>
  page
    .getByTestId("dictation-level")
    .locator("span")
    .evaluateAll((bars) =>
      bars.map((bar) =>
        Number(/scaleY\(([\d.]+)\)/.exec((bar as HTMLElement).style.transform)![1]),
      ),
    );

/** Press the microphone and run the clock until the third piece of words is in the bar. */
async function dictating(page: Page) {
  await mic(page).click();
  await expect(bar(page)).toBeVisible();
  await expect(done(page)).toBeFocused();
  await run(page, 120 + 3 * 700 + 100);
  await expect(words(page)).toHaveText(HEARD);
  await expect(time(page)).toHaveText("0:02");
}

/** The microphone pressed after the caret is put at `at` in `draft`. */
async function pressAt(page: Page, draft: string, at: number) {
  await field(page).fill(draft);
  await field(page).evaluate((el: HTMLTextAreaElement, at) => el.setSelectionRange(at, at), at);
  await mic(page).click();
  await expect(bar(page)).toBeVisible();
}

/** Open another of Otto's tasks from the rail, and wait for it. */
async function openTask(page: Page, name: RegExp, heading: string) {
  await page.getByTestId("bot-list").getByRole("button", { name }).click();
  await run(page, 200);
  await expect(title(page)).toContainText(heading);
  await expect(field(page)).toBeVisible();
}
const toBackup = (page: Page) => openTask(page, /^Weekly backup check/, "Weekly backup check");
const toDisk = (page: Page) => openTask(page, /^Disk almost full/, "Disk almost full");

/** The window hidden `times` times in a row, as the system says it, without a real hide. */
const hide = (page: Page, times = 1) =>
  page.evaluate((times) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    for (let each = 0; each < times; each += 1) {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("pagehide"));
    }
  }, times);

test("#3471: with no speech source the composer has no microphone", async ({ page }) => {
  await open(page, "dark", null);
  await expect(composer(page).getByTestId("send")).toHaveCount(1);
  await expect(mic(page)).toHaveCount(0);
});

test("#3471: the microphone sits between the field and Send, with its own name and tooltip", async ({
  page,
}) => {
  await open(page, "dark");
  await expect(mic(page)).toHaveAttribute("title", "Dictate");
  const order = await composer(page)
    .locator(".composer-row > :is(textarea, button)")
    .evaluateAll((all) =>
      all
        .filter((el) => (el as HTMLElement).offsetParent !== null)
        .map((el) => el.getAttribute("data-testid") ?? el.getAttribute("aria-label")),
    );
  expect(order.slice(-3)).toEqual(["composer-input", "dictate", "send"]);
  // It is a stop on the keyboard's way from the field to Send.
  await field(page).focus();
  await page.keyboard.press("Tab");
  await expect(mic(page)).toBeFocused();
});

test("#3471: Done stops the microphone, waits for the settled words, and puts them in the box; nothing is sent", async ({
  page,
}) => {
  await open(page, "dark");
  const before = await page.getByTestId("transcript").ariaSnapshot();
  await dictating(page);
  await done(page).click();
  // The microphone is off at once; the bar holds while the recognizer settles.
  expect(await scripted(page)).toMatchObject({ finishes: 1, cancels: 0, microphoneOn: false });
  await expect(bar(page)).toHaveAttribute("data-phase", "finishing");
  await expect(done(page)).toHaveAttribute("aria-busy", "true");
  await expect(field(page)).toHaveValue("");
  // The settled words have one more piece than the last heard: they are what goes in.
  await run(page, SETTLE_MS);
  await expect(bar(page)).toHaveCount(0);
  await expect(field(page)).toHaveValue(SAID);
  await expect(field(page)).toBeFocused();
  expect(await field(page).evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(
    SAID.length,
  );
  await run(page, WAIT_MS * 2);
  await expect(field(page)).toHaveValue(SAID);
  expect(await ends(page)).toBe(1);
  expect(await page.getByTestId("transcript").ariaSnapshot()).toBe(before);
});

test("#3471: Done with no settled words puts the last words heard in the box once, when the wait ends", async ({
  page,
}) => {
  await open(page, "dark", "words", "&speechfinal=never");
  await dictating(page);
  await done(page).click();
  await run(page, WAIT_MS - 50);
  await expect(bar(page)).toHaveAttribute("data-phase", "finishing");
  await expect(field(page)).toHaveValue("");
  await run(page, 50);
  await expect(bar(page)).toHaveCount(0);
  await expect(field(page)).toHaveValue(HEARD);
  await run(page, WAIT_MS * 3);
  await expect(field(page)).toHaveValue(HEARD);
  expect(await ends(page)).toBe(1);
});

test("#3471: settled words that come after Done stopped waiting are not inserted", async ({
  page,
}) => {
  await open(page, "dark", "words", "&speechfinal=late");
  await dictating(page);
  await done(page).click();
  await run(page, WAIT_MS);
  await expect(field(page)).toHaveValue(HEARD);
  // The late words come at 2 s; the box keeps what it took.
  await run(page, 2_000);
  await expect(field(page)).toHaveValue(HEARD);
  expect(await scripted(page)).toMatchObject({ finishes: 1, cancels: 0, listening: false });
});

test("#3471: Done puts the words at the caret of a draft already there", async ({ page }) => {
  await open(page, "dark");
  await pressAt(page, "Thanks. then tell me", 8);
  await run(page, 120 + 3 * 700 + 100);
  await done(page).click();
  await run(page, SETTLE_MS);
  await expect(field(page)).toHaveValue(`Thanks. ${SAID} then tell me`);
  expect(await field(page).evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(
    `Thanks. ${SAID}`.length,
  );
});

test("#6740: Undo takes back dictated words in one step and restores what they replaced", async ({
  page,
}) => {
  await open(page, "dark");
  const draft = "Wrap them in grey paper.";
  const said = `Wrap them in ${SAID} paper.`;
  await field(page).fill(draft);
  await field(page).evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(13, 17));
  await mic(page).click();
  await run(page, 120 + 3 * 700 + 100);
  await done(page).click();
  await run(page, SETTLE_MS);
  await expect(field(page)).toHaveValue(said);
  await expect(field(page)).toBeFocused();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(field(page)).toHaveValue(draft);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(field(page)).toHaveValue(said);
  // One more character is a step of its own.
  await page.keyboard.type("!");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(field(page)).toHaveValue(said);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(field(page)).toHaveValue(draft);
  expect(await sentMessages(page)).toEqual([]);
});

for (const [how, end, heard] of [
  [
    "Done",
    async (page: Page) => {
      await done(page).click();
      await run(page, SETTLE_MS);
    },
    "Clear the transcode cache",
  ],
  ["the window is hidden", (page: Page) => hide(page), "Clear the"],
] as const)
  test(`#6740: what is typed right after ${how} follows the dictated words, and Undo takes back each`, async ({
    page,
  }) => {
    await open(page, "dark");
    await pressAt(page, "Tonight:", 8);
    await run(page, 120 + 700);
    await expect(words(page)).toHaveText("Clear the");
    await end(page);
    // Nothing moves the page's clock before the keys: a later drawing would hide a caret left behind.
    await page.keyboard.type(" now");
    const said = `Tonight: ${heard}`;
    // Each is looked at whatever the one before showed.
    await expect.soft(field(page)).toHaveValue(`${said} now`);
    const caret = await field(page).evaluate((el: HTMLTextAreaElement) => el.selectionStart);
    expect.soft(caret).toBe(`${said} now`.length);
    // How many letters one Undo takes back is the browser's own. The dictated words are one step.
    for (let left = " now".length; left > 0 && (await field(page).inputValue()) !== said; left -= 1)
      await page.keyboard.press("ControlOrMeta+z");
    await expect.soft(field(page)).toHaveValue(said);
    await page.keyboard.press("ControlOrMeta+z");
    await expect.soft(field(page)).toHaveValue("Tonight:");
    expect(await sentMessages(page)).toEqual([]);
  });

test("#3471: Discard drops the words and brings back the draft as it was; nothing comes later", async ({
  page,
}) => {
  await open(page, "dark");
  await pressAt(page, "A draft already here", 7);
  await run(page, 120 + 2 * 700);
  await expect(words(page)).toHaveText("Clear the transcode cache");
  await discard(page).click();
  await expect(bar(page)).toHaveCount(0);
  await expect(field(page)).toHaveValue("A draft already here");
  await expect(field(page)).toBeFocused();
  await run(page, 5_000);
  await expect(field(page)).toHaveValue("A draft already here");
  expect(await scripted(page)).toMatchObject({ finishes: 0, cancels: 1, microphoneOn: false });
});

test("#3471: Esc part-way drops the words, and a second press listens again", async ({ page }) => {
  await open(page, "dark");
  await pressAt(page, "Draft", 5);
  await run(page, 120 + 700);
  await expect(words(page)).toHaveText("Clear the");
  await page.keyboard.press("Escape");
  await expect(bar(page)).toHaveCount(0);
  await expect(field(page)).toHaveValue("Draft");
  expect(await scripted(page)).toMatchObject({ listens: 1, cancels: 1, listening: false });
  // The scripted words of the first dictation are not carried into the next.
  await mic(page).click();
  await expect(bar(page)).toBeVisible();
  await expect(words(page)).toHaveText("");
  expect(await scripted(page)).toMatchObject({ listens: 2, cancels: 1, listening: true });
});

test("#3471: Done before the system answers puts nothing in the box, and the later yes starts nothing", async ({
  page,
}) => {
  await open(page, "dark");
  await mic(page).click();
  await expect(bar(page)).toHaveAttribute("data-phase", "starting");
  await expect(bar(page)).toContainText("Starting…");
  await done(page).click();
  await expect(bar(page)).toHaveCount(0);
  await run(page, 3_000);
  await expect(bar(page)).toHaveCount(0);
  await expect(field(page)).toHaveValue("");
  expect(await scripted(page)).toMatchObject({ cancels: 1, listening: false, microphoneOn: false });
});

test("#3471: Esc while the system is still asking: when the yes was due, no recording starts", async ({
  page,
}) => {
  await open(page, "dark");
  await mic(page).click();
  await run(page, 50);
  await page.keyboard.press("Escape");
  await expect(bar(page)).toHaveCount(0);
  // The scripted yes was due at 120 ms.
  await run(page, 1_000);
  await expect(bar(page)).toHaveCount(0);
  expect(await scripted(page)).toMatchObject({
    finishes: 0,
    cancels: 1,
    listening: false,
    microphoneOn: false,
  });
});

test("#3471: leaving for another task puts the words heard so far in this task's draft, and none in the other", async ({
  page,
}) => {
  await open(page, "dark");
  await pressAt(page, "Draft", 5);
  await run(page, 120 + 2 * 700 + 100);
  await expect(words(page)).toHaveText("Clear the transcode cache");
  await toBackup(page);
  expect(await scripted(page)).toMatchObject({ cancels: 1, finishes: 0, microphoneOn: false });
  await expect(bar(page)).toHaveCount(0);
  await expect(field(page)).toHaveValue("");
  // What the source would have said next goes nowhere.
  await run(page, 5_000);
  await expect(field(page)).toHaveValue("");
  await toDisk(page);
  await expect(field(page)).toHaveValue("Draft Clear the transcode cache");
  expect(await ends(page)).toBe(1);
});

test("#3471: leaving while Done waits: this task's draft gets the words once, the other none, and the settled words change nothing", async ({
  page,
}) => {
  await open(page, "dark");
  await dictating(page);
  await done(page).click();
  await expect(bar(page)).toHaveAttribute("data-phase", "finishing");
  await toBackup(page);
  await expect(field(page)).toHaveValue("");
  // The settled words were due 300 ms after Done, and the wait ends at 1 s.
  await run(page, WAIT_MS * 2);
  await expect(field(page)).toHaveValue("");
  await toDisk(page);
  await expect(field(page)).toHaveValue(HEARD);
  expect(await scripted(page)).toMatchObject({ finishes: 1, cancels: 0 });
});

test("#3471: a hidden window ends the dictation like Done, at once: the words heard so far, in the box", async ({
  page,
}) => {
  await open(page, "dark");
  await pressAt(page, "Draft", 5);
  await run(page, 120 + 700);
  await hide(page);
  await expect(bar(page)).toHaveCount(0);
  await expect(field(page)).toHaveValue("Draft Clear the");
  await run(page, 5_000);
  await expect(field(page)).toHaveValue("Draft Clear the");
  expect(await scripted(page)).toMatchObject({ cancels: 1, finishes: 0, microphoneOn: false });
});

test("#3471: several hide and close notices in a row put the words in once", async ({ page }) => {
  await open(page, "dark");
  await pressAt(page, "Draft", 5);
  await run(page, 120 + 700);
  await hide(page, 4);
  await expect(field(page)).toHaveValue("Draft Clear the");
  await run(page, 1_000);
  await expect(field(page)).toHaveValue("Draft Clear the");
  expect(await ends(page)).toBe(1);
});

test("#3471: a refused microphone leaves one line that opens System Settings", async ({ page }) => {
  await open(page, "dark", "refused");
  await mic(page).click();
  await run(page, 200);
  await expect(bar(page)).toHaveCount(0);
  await expect(line(page)).toHaveText(
    "Clawtrate can’t use the microphone. Turn it on in System Settings",
  );
  await expect(field(page)).toBeFocused();
  await line(page).getByRole("button", { name: "Turn it on in System Settings" }).click();
  expect(await scripted(page)).toMatchObject({
    cancels: 1,
    listening: false,
    settingsOpened: "microphone",
  });
  // The next press asks again, and the line goes.
  await mic(page).click();
  await expect(line(page)).toHaveCount(0);
});

test("#3471: a refused speech recognition says so, and opens its own settings", async ({
  page,
}) => {
  await open(page, "dark", "speech-refused");
  await mic(page).click();
  await run(page, 200);
  await expect(line(page)).toHaveText(
    "Clawtrate can’t use speech recognition. Turn it on in System Settings",
  );
  await line(page).getByRole("button", { name: "Turn it on in System Settings" }).click();
  expect(await scripted(page)).toMatchObject({ settingsOpened: "speech" });
});

test("#3471: a dictation that stops on its own puts the words heard in once and says why", async ({
  page,
}) => {
  await open(page, "dark", "failed");
  await pressAt(page, "Draft", 5);
  await run(page, 120 + 2 * 700 + 200);
  await expect(bar(page)).toHaveCount(0);
  await expect(line(page)).toHaveText("Dictation stopped. The microphone was disconnected.");
  await expect(field(page)).toHaveValue("Draft Clear the transcode cache");
  await expect(field(page)).toBeFocused();
  await run(page, 3_000);
  await expect(field(page)).toHaveValue("Draft Clear the transcode cache");
  expect(await scripted(page)).toMatchObject({ finishes: 0, cancels: 1, listening: false });
});

const OWN = "&services=openai";
/** Dictate for two seconds with a service of the person's own, then Done. */
async function recorded(page: Page) {
  await mic(page).click();
  await run(page, 120 + 2_000);
  await done(page).click();
}

test("#4658: with a speech service the bar says where the recording goes, and its words come after Done", async ({
  page,
}) => {
  await open(page, "dark", "words", OWN);
  await pressAt(page, "Draft", 5);
  await expect(page.getByTestId("dictation-local")).toHaveText(
    "Your recording goes to OpenAI when you press Done. The text stays here until you send it.",
  );
  await run(page, 2_000);
  await expect(words(page)).toHaveText("");
  await done(page).click();
  await run(page, 100);
  await expect(bar(page)).toContainText("Transcribing…");
  await run(page, 300);
  await expect(bar(page)).toHaveCount(0);
  await expect(field(page)).toHaveValue(`Draft ${SAID}`);
  expect(await sentMessages(page)).toEqual([]);
});

test("#4658: in the last minute the bar says the recording is about to stop and where it then goes, once", async ({
  page,
}) => {
  await open(page, "dark", "words", OWN);
  await mic(page).click();
  await run(page, 200);
  const local = page.getByTestId("dictation-local");
  await page.clock.fastForward(538_000);
  await run(page, 500);
  await expect(local).toContainText("when you press Done");
  await page.clock.fastForward(2_000);
  await run(page, 500);
  const near = "Less than a minute left. At 10 minutes the recording stops and goes to OpenAI.";
  await expect(local).toHaveText(near);
  await expect(local).toHaveAttribute("role", "status");
  // The words stand still while the time goes on, so a screen reader says them once.
  await page.clock.fastForward(30_000);
  await run(page, 500);
  await expect(local).toHaveText(near);
  await expect(time(page)).toHaveText("9:31");
});

test("#4658: a refused key says so, leads to the key, and Try again brings the words where the caret was", async ({
  page,
}) => {
  await open(page, "dark", "words", `${OWN}&sent=refused`);
  await field(page).fill("Draft");
  await recorded(page);
  await run(page, 400);
  await expect(line(page)).toHaveText(
    "Dictation stopped. OpenAI refused the key. Your recording is still here until you quit Clawtrate. Change key Try again Discard",
  );
  await expect(field(page)).toHaveValue("Draft");
  await line(page).getByRole("button", { name: "Try again" }).click();
  await run(page, 400);
  await expect(line(page)).toHaveCount(0);
  await expect(field(page)).toHaveValue(`Draft ${SAID}`);
});

test("#8542: Change key opens the recording’s own key field and leaves the recording unsent", async ({
  page,
}) => {
  await open(page, "dark", "words", `${OWN}&speechchoice=on&sent=refused`);
  await recorded(page);
  await run(page, 400);
  await page.clock.resume();
  await line(page).getByRole("button", { name: "Change key" }).click();
  const sheet = page.getByTestId("speech-sheet");
  await expect(sheet.getByLabel("OpenAI API key")).toHaveValue("");
  await expect(sheet.getByRole("button", { name: "Use OpenAI" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await escapeSettings(page);
  await expect(line(page).getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(field(page)).toHaveValue("");
});

test("#4658: with the account out of credit the line says so and leads to the service, and a second press of Dictate keeps the recording", async ({
  page,
}) => {
  await open(page, "dark", "words", `${OWN}&sent=nocredit`);
  await recorded(page);
  await run(page, 400);
  const said =
    "Dictation stopped. Your OpenAI account is out of credit or over its limit. Check it with OpenAI. Your recording is still here until you quit Clawtrate. Try again Discard";
  await expect(line(page)).toHaveText(said);
  await mic(page).click();
  await run(page, 400);
  await expect(bar(page)).toHaveCount(0);
  await expect(line(page)).toHaveText(said);
  await expect(line(page).getByRole("button", { name: "Try again" })).toBeFocused();
  await page.keyboard.press("Enter");
  await run(page, 400);
  await expect(line(page)).toHaveCount(0);
  await expect(field(page)).toHaveValue(SAID);
});

test("#7245: Settings stops a service recording and leaves it unsent until Transcribe", async ({
  page,
}) => {
  await open(page, "dark", "words", OWN);
  await mic(page).click();
  await run(page, 2_000);
  expect((await scripted(page)).microphoneOn).toBe(true);
  await page.clock.resume();
  await page.keyboard.press("ControlOrMeta+,");
  await expect(settingsPage(page).first()).toBeVisible();
  await expect.poll(async () => (await scripted(page)).microphoneOn).toBe(false);
  await escapeSettings(page);
  expect((await scripted(page)).finishes).toBe(0);
  await expect(field(page)).toHaveValue("");
  await expect(line(page)).toContainText("Transcribe Discard");
  await line(page).getByRole("button", { name: "Transcribe" }).click();
  await expect(field(page)).toHaveValue(SAID);
});

test("#4658: a recording left for another task waits in its own, unsent, until it is asked for", async ({
  page,
}) => {
  await open(page, "dark", "words", OWN);
  await mic(page).click();
  await run(page, 2_000);
  await toBackup(page);
  await expect(line(page)).toHaveCount(0);
  await toDisk(page);
  await expect(line(page)).toHaveText(
    "Dictation stopped. Your recording is still here until you quit Clawtrate. Transcribe Discard",
  );
  await expect(field(page)).toHaveValue("");
  await line(page).getByRole("button", { name: "Transcribe" }).click();
  await run(page, 400);
  await expect(field(page)).toHaveValue(SAID);
});

test("#4658: Discard gives up words still on their way, and the draft stays as it was", async ({
  page,
}) => {
  await open(page, "dark", "words", `${OWN}&sent=late`);
  const step = () =>
    page.evaluate(() =>
      (window as unknown as { clawtrateSpeech: { step(): boolean } }).clawtrateSpeech.step(),
    );
  await field(page).fill("Draft");
  await mic(page).click();
  await step();
  await done(page).click();
  await step();
  await expect(bar(page)).toContainText("Transcribing…");
  await discard(page).click();
  await expect(bar(page)).toHaveCount(0);
  await expect(line(page)).toHaveCount(0);
  await expect(field(page)).toHaveValue("Draft");
});

/** The messages the fixture was asked to send, by their words. */
const sentMessages = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent
      .filter((command) => command.type === "sendMessage")
      .map((command) => (command as Extract<BridgeCommand, { type: "sendMessage" }>).text),
  );

for (const size of [WIDE, NARROW]) {
  test.describe(`finishing dictation with a pointer at ${size.name}`, () => {
    test.use(contextFor(size));
    test("#6475: double-clicking Done leaves the typed and spoken words ready to edit", async ({
      page,
    }) => {
      await open(page, "dark");
      await pressAt(page, "Draft", 5);
      await run(page, 120 + 2 * 700 + 100);
      await expect(words(page)).toHaveText("Clear the transcode cache");
      const box = await done(page).boundingBox();
      if (!box) throw new Error("Missing Done");
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.click(x, y);
      await expect(bar(page)).toHaveAttribute("data-phase", "finishing");
      await run(page, SETTLE_MS);
      const draft = `Draft ${HEARD}`;
      await expect(field(page)).toHaveValue(draft);
      const send = composer(page).getByTestId("send");
      await expect(send).toBeEnabled();
      // The final words arrived between the two clicks. Send now occupies the same spot.
      expect(
        await send.evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), {
          x,
          y,
        }),
      ).toBe(true);
      await page.mouse.down({ clickCount: 2 });
      await page.mouse.up({ clickCount: 2 });
      await run(page, WAIT_MS * 2);
      expect(await sentMessages(page)).toEqual([]);
      await expect(field(page)).toHaveValue(draft);
      expect(await scripted(page)).toMatchObject({ finishes: 1, cancels: 0, microphoneOn: false });
      if (size === WIDE) await send.click();
      else await send.press("Space");
      await expect.poll(() => sentMessages(page)).toEqual([draft]);
    });
  });
}

const UNCONFIRMED = "Dictation may have missed your last words. Check what it added.";
const UNHEARD = "Dictation didn’t catch any words. Press Dictate to try again.";
const LATE = "&speechfinal=late";
const NEVER = "&speechfinal=never";
/** Dictate, then Done, and run the clock until Done stops waiting for the settled words. */
async function unconfirmed(page: Page) {
  await dictating(page);
  await done(page).click();
  await run(page, WAIT_MS);
  await expect(bar(page)).toHaveCount(0);
  await expect(line(page)).toHaveText(UNCONFIRMED);
}

for (const size of [WIDE, NARROW]) {
  test.describe(`words the recognizer never confirmed at ${size.name}`, () => {
    test.use(contextFor(size));
    test("#6486: words put in the middle of a draft before they were settled come with a hint to check them", async ({
      page,
    }) => {
      await open(page, "dark", "words", NEVER);
      await pressAt(page, "Thanks. then tell me", 8);
      await run(page, 120 + 3 * 700 + 100);
      await done(page).click();
      await run(page, WAIT_MS - 50);
      await expect(bar(page)).toHaveAttribute("data-phase", "finishing");
      await expect(line(page)).toHaveCount(0);
      await run(page, 50);
      await expect(field(page)).toHaveValue(`Thanks. ${HEARD} then tell me`);
      await expect(field(page)).toBeFocused();
      expect(await selection(page)).toEqual(Array(2).fill(`Thanks. ${HEARD}`.length));
      await expect(composer(page).getByRole("status")).toHaveText(UNCONFIRMED);
      expect(await sentMessages(page)).toEqual([]);
    });

    test("#6486: late words never go over a correction, and the hint goes with the first change", async ({
      page,
    }) => {
      await open(page, "dark", "words", LATE);
      await field(page).fill("Draft");
      await unconfirmed(page);
      await page.keyboard.type(" for good");
      const draft = `Draft ${HEARD} for good`;
      await expect(line(page)).toHaveCount(0);
      // The settled words come 2 s after Done.
      await run(page, 3_000);
      await expect(field(page)).toHaveValue(draft);
      await expect(line(page)).toHaveCount(0);
      expect(await sentMessages(page)).toEqual([]);
      expect(await scripted(page)).toMatchObject({ listens: 1, finishes: 1, cancels: 0 });
    });

    test("#6486: Done with nothing heard says so, and Dictate tries again", async ({ page }) => {
      await open(page, "dark", "words", NEVER);
      await field(page).fill("Draft");
      await mic(page).click();
      await run(page, 200);
      await expect(bar(page)).toHaveAttribute("data-phase", "listening");
      await done(page).click();
      await run(page, WAIT_MS);
      await expect(composer(page).getByRole("status")).toHaveText(UNHEARD);
      await expect(field(page)).toHaveValue("Draft");
      await mic(page).click();
      await expect(line(page)).toHaveCount(0);
      await expect(bar(page)).toHaveAttribute("data-phase", "starting");
      expect(await sentMessages(page)).toEqual([]);
    });
  });
}

for (const [how, act, left] of [
  ["clearing the draft", (page: Page) => field(page).fill(""), ""],
  ["sending it", (page: Page) => composer(page).getByTestId("send").click(), ""],
  ["dictating again", (page: Page) => mic(page).click(), HEARD],
] as const)
  test(`#6486: ${how} takes the hint away`, async ({ page }) => {
    await open(page, "dark", "words", LATE);
    await unconfirmed(page);
    await act(page);
    await expect(line(page)).toHaveCount(0);
    if (how === "dictating again") await page.keyboard.press("Escape");
    await run(page, 3_000);
    await expect(field(page)).toHaveValue(left);
    await expect(line(page)).toHaveCount(0);
    expect(await sentMessages(page)).toEqual(how === "sending it" ? [HEARD] : []);
  });

test("#6486: the hint stays with its draft: not in another task, nor on the way back", async ({
  page,
}) => {
  await open(page, "dark", "words", LATE);
  await unconfirmed(page);
  await toBackup(page);
  await expect(line(page)).toHaveCount(0);
  await run(page, 3_000);
  await expect(field(page)).toHaveValue("");
  await expect(line(page)).toHaveCount(0);
  await toDisk(page);
  await expect(field(page)).toHaveValue(HEARD);
  await expect(line(page)).toHaveCount(0);
  expect(await sentMessages(page)).toEqual([]);
});

test("#6486: words settled in time leave no hint", async ({ page }) => {
  await open(page, "dark");
  await dictating(page);
  await done(page).click();
  await run(page, SETTLE_MS);
  await expect(field(page)).toHaveValue(SAID);
  await run(page, WAIT_MS * 2);
  await expect(line(page)).toHaveCount(0);
});

test("#6486: sending a skill alone takes away the line about nothing heard", async ({ page }) => {
  await open(page, "dark", "words", NEVER);
  await field(page).fill("/");
  await page.getByRole("option", { name: /\/weather/ }).click();
  await mic(page).click();
  await run(page, 200);
  await done(page).click();
  await run(page, WAIT_MS);
  await expect(line(page)).toHaveText(UNHEARD);
  await composer(page).getByTestId("send").click();
  await expect.poll(async () => (await sentMessages(page)).length).toBe(1);
  await expect(line(page)).toHaveCount(0);
});

test("#6486: hiding the microphone in Settings takes the hint away and leaves the words", async ({
  page,
}) => {
  await open(page, "dark", "words", `${NEVER}&speechchoice=on`);
  await unconfirmed(page);
  await page.clock.resume();
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Voice", exact: true }).click();
  await settings.getByRole("switch", { name: "Show microphone", exact: true }).click();
  await escapeSettings(page);
  await expect(mic(page)).toHaveCount(0);
  await expect(line(page)).toHaveCount(0);
  await expect(field(page)).toHaveValue(HEARD);
});

const NOTE = "Ask about the disk";

/** A note left unsent, then its task opened again: by the rail, or in a page opened anew. */
async function reopened(page: Page, anew = false) {
  await open(page, "dark");
  await field(page).fill(NOTE);
  if (anew) await page.reload();
  else {
    await toBackup(page);
    await toDisk(page);
  }
  await expect(field(page)).toHaveValue(NOTE);
  await expect(field(page)).not.toBeFocused();
}
const selection = (page: Page) =>
  field(page).evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd]);

for (const size of [WIDE, NARROW]) {
  test.describe(`a reopened note at ${size.name}`, () => {
    test.use(contextFor(size));
    test("#6477: words dictated into a reopened note go after what was written", async ({
      page,
    }) => {
      await reopened(page, size === NARROW);
      await dictating(page);
      await done(page).click();
      await run(page, SETTLE_MS);
      const draft = `${NOTE} ${SAID}`;
      await expect(field(page)).toHaveValue(draft);
      expect(await selection(page)).toEqual([draft.length, draft.length]);
      expect(await sentMessages(page)).toEqual([]);
    });
  });
}

test("#6477: Dictate reached with the keyboard adds to the end of a reopened note", async ({
  page,
}) => {
  await reopened(page);
  await field(page).focus();
  await page.keyboard.press("Tab");
  await expect(mic(page)).toBeFocused();
  await page.keyboard.press("Space");
  await run(page, 120 + 3 * 700 + 100);
  await page.keyboard.press("Space");
  await run(page, SETTLE_MS);
  await expect(field(page)).toHaveValue(`${NOTE} ${SAID}`);
  expect(await sentMessages(page)).toEqual([]);
});

test("#6477: leaving a reopened note mid-dictation adds the words heard to its end, and none to the other task", async ({
  page,
}) => {
  await reopened(page);
  await dictating(page);
  await toBackup(page);
  await expect(field(page)).toHaveValue("");
  await toDisk(page);
  await expect(field(page)).toHaveValue(`${NOTE} ${HEARD}`);
  expect(await sentMessages(page)).toEqual([]);
});

for (const [where, right, select, expected] of [
  ["the start", 0, 0, `${SAID} ${NOTE}`],
  ["the middle", 9, 0, `Ask about ${SAID} the disk`],
  ["a selected word", 4, 5, `Ask ${SAID} the disk`],
] as const)
  test(`#6477: words dictated at ${where} of a reopened note stay where the person put the caret`, async ({
    page,
  }) => {
    await reopened(page);
    await field(page).click({ position: { x: 1, y: 12 } });
    for (let step = 0; step < right; step += 1) await page.keyboard.press("ArrowRight");
    for (let step = 0; step < select; step += 1) await page.keyboard.press("Shift+ArrowRight");
    expect(await selection(page)).toEqual([right, right + select]);
    await dictating(page);
    await done(page).click();
    await run(page, SETTLE_MS);
    await expect(field(page)).toHaveValue(expected);
  });

for (const [where, extra] of [
  ["on this Mac", ""],
  ["with a speech service", "&services=openai&sent=late"],
] as const)
  test(`#6477: after Done the bar ${where} no longer says it is listening`, async ({ page }) => {
    await open(page, "dark", "words", extra);
    const step = () =>
      page.evaluate(() =>
        (window as unknown as { clawtrateSpeech: { step(): boolean } }).clawtrateSpeech.step(),
      );
    const dot = () =>
      bar(page)
        .locator(".dictation-dot")
        .evaluate((el) => getComputedStyle(el).backgroundColor);
    const edge = () =>
      composer(page)
        .locator(".composer-box")
        .evaluate((el) => getComputedStyle(el).boxShadow);
    await mic(page).click();
    if (extra) await step();
    else await run(page, 120 + 3 * 700 + 100);
    await expect(bar(page)).toContainText("Dictating");
    const [on, edgeOn] = [await dot(), await edge()];
    await done(page).click();
    if (extra) await step();
    await expect(bar(page)).toHaveAttribute("data-phase", "finishing");
    expect(await scripted(page)).toMatchObject({ finishes: 1, microphoneOn: false });
    await expect(bar(page)).toContainText("Transcribing…");
    await expect(bar(page)).not.toContainText("Dictating");
    expect(await dot()).not.toBe(on);
    expect(await edge()).not.toBe(edgeOn);
    if (!extra)
      await expect(page.getByTestId("dictation-local")).toHaveText(
        "Speech becomes text on this Mac. Nothing is sent until you send it.",
      );
  });

test("#3471: ⌘↵ during a dictation is Done: nothing is sent, the words land, and a second press sends", async ({
  page,
}) => {
  await open(page, "dark");
  await pressAt(page, "Draft", 5);
  await run(page, 120 + 2 * 700 + 100);
  await expect(words(page)).toHaveText("Clear the transcode cache");
  await expect(done(page)).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Enter");
  expect(await scripted(page)).toMatchObject({ finishes: 1, cancels: 0, microphoneOn: false });
  await expect(bar(page)).toHaveAttribute("data-phase", "finishing");
  await run(page, SETTLE_MS);
  await expect(bar(page)).toHaveCount(0);
  await expect(field(page)).toHaveValue(`Draft ${HEARD}`);
  expect(await sentMessages(page)).toEqual([]);
  // The second press sends the whole draft.
  await expect(field(page)).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect.poll(() => sentMessages(page)).toEqual([`Draft ${HEARD}`]);
});

test("#3471: ⌘. during a dictation stops the bot's run and leaves the dictation as it is", async ({
  page,
}) => {
  await holdClock(page);
  await page.goto(`/?scene=run-working&${OTTO_DISK}&panel=closed&speech=words&theme=dark`);
  await page.locator(".app").waitFor();
  await expect(page.getByRole("button", { name: "Stop Otto" })).toBeVisible();
  const stops = () =>
    page.evaluate(
      () =>
        (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.filter(
          (command) => command.type === "stopRun",
        ).length,
    );
  await mic(page).click();
  await run(page, 120 + 2 * 700 + 100);
  await expect(words(page)).toHaveText("Clear the transcode cache");
  await expect(done(page)).toBeFocused();
  await page.keyboard.press("ControlOrMeta+.");
  await expect.poll(stops).toBe(1);
  // The dictation goes on: the bar, its words and the microphone are as they were.
  await expect(bar(page)).toHaveAttribute("data-phase", "listening");
  await expect(words(page)).toHaveText("Clear the transcode cache");
  expect(await scripted(page)).toMatchObject({ finishes: 0, cancels: 0, microphoneOn: true });
  await run(page, 700);
  await expect(words(page)).toHaveText(HEARD);
  await done(page).click();
  await run(page, SETTLE_MS);
  await expect(field(page)).toHaveValue(SAID);
  expect(await stops()).toBe(1);
});

for (const key of ["Enter", "ControlOrMeta+Enter"])
  test(`#3471: ${key.replace("ControlOrMeta+", "⌘")} while Done waits sends nothing, and the words go in once`, async ({
    page,
  }) => {
    await open(page, "dark");
    await pressAt(page, "Draft", 5);
    await run(page, 120 + 2 * 700 + 100);
    await done(page).click();
    await expect(bar(page)).toHaveAttribute("data-phase", "finishing");
    await expect(done(page)).toBeFocused();
    await page.keyboard.press(key);
    await page.keyboard.press(key);
    await run(page, SETTLE_MS);
    await expect(field(page)).toHaveValue(`Draft ${HEARD}`);
    await run(page, WAIT_MS * 2);
    await expect(field(page)).toHaveValue(`Draft ${HEARD}`);
    expect(await sentMessages(page)).toEqual([]);
    expect(await scripted(page)).toMatchObject({ finishes: 1, cancels: 0 });
  });

for (const how of ["⌘↵", "Send"] as const)
  test(`#3471: ${how} in a quote's comment during a dictation is Done: the quote joins the draft, nothing is sent, and a second press sends`, async ({
    page,
  }) => {
    await open(page, "dark");
    await onEngine(page);
    // A reply that can be quoted.
    await page.evaluate((key) => {
      const host = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
      const reply: TranscriptItem = {
        id: "reply",
        messageId: "reply",
        role: "assistant",
        timestamp: Date.now(),
        model: null,
        blocks: [{ kind: "text", text: "The cache can go to a backup first.", messageId: "reply" }],
      };
      host.setState((state) => ({
        ...state,
        connection: { ...state.connection, replyQuotes: true },
        transcripts: {
          ...state.transcripts,
          [key]: { ...state.transcripts[key]!, items: [reply], runs: [] },
        },
      }));
    }, TASK);
    await run(page, 200);
    await expect(page.getByText("The cache can go to a backup first.")).toBeVisible();
    await mic(page).click();
    await run(page, 120 + 2 * 700 + 100);
    await expect(words(page)).toHaveText("Clear the transcode cache");
    await page.locator('[data-message="reply"] .md p').evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
    });
    await run(page, 200);
    const quote = page.getByRole("button", { name: "Quote", exact: true });
    await expect(quote).toBeVisible();
    await quote.click();
    const comment = page.getByPlaceholder("Add an optional comment…");
    await expect(comment).toBeFocused();
    await comment.fill("Why first?");
    if (how === "Send")
      await page.locator(".quote-box").getByRole("button", { name: "Send", exact: true }).click();
    else await comment.press("Meta+Enter");
    expect(await scripted(page)).toMatchObject({ finishes: 1, cancels: 0 });
    await run(page, SETTLE_MS);
    await expect(page.locator(".composer .quoted-passage")).toHaveCount(1);
    await expect(field(page)).toHaveValue(HEARD);
    await run(page, WAIT_MS * 2);
    expect(await sentMessages(page)).toEqual([]);
    // The second press sends the words with the quote.
    if (how === "Send") await composer(page).getByTestId("send").click();
    else {
      await expect(field(page)).toBeFocused();
      await page.keyboard.press("ControlOrMeta+Enter");
    }
    await expect.poll(() => sentMessages(page)).toEqual([HEARD]);
  });

/**
 * The CPU slowed `rate` times while `step` runs, and back to full speed after (as in
 * moving-wallpaper.visual.spec.ts).
 */
async function slowed(page: Page, rate: number, step: () => Promise<void>) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate });
  try {
    await step();
  } finally {
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    await cdp.detach();
  }
}

for (const rate of [6, 30]) {
  test(`#3471: the words, the level and the time follow the page clock at ${rate}x`, async ({
    page,
  }) => {
    if (rate === 30) test.slow();
    await open(page, "dark");
    await slowed(page, rate, async () => {
      await mic(page).click();
      await expect(bar(page)).toBeVisible();
      // Nothing moves while the clock is held.
      expect(new Set(await levels(page))).toEqual(new Set([0.1]));
      await run(page, 120 + 700 + 100);
      await expect(words(page)).toHaveText("Clear the");
      const first = await levels(page);
      expect(first.filter((level) => level > 0.2).length).toBeGreaterThan(5);
      await run(page, 1_400);
      await expect(words(page)).toHaveText("Clear the transcode cache and keep the old copy");
      await expect(time(page)).toHaveText("0:02");
      expect(await levels(page)).not.toEqual(first);
      await done(page).click();
      await run(page, SETTLE_MS);
      await expect(field(page)).toHaveValue(SAID);
    });
  });
}

/**
 * The line above the bar's animation as declared, read from its style and its keyframes rather
 * than from a running animation, which may already be over: the properties each keyframe sets,
 * or none when it has no animation.
 */
const localMotion = (page: Page) =>
  page.getByTestId("dictation-local").evaluate((el) => {
    const name = getComputedStyle(el).animationName;
    if (name === "none") return [];
    const frames = [...document.styleSheets]
      .flatMap((sheet) => [...sheet.cssRules])
      .find(
        (rule): rule is CSSKeyframesRule => rule instanceof CSSKeyframesRule && rule.name === name,
      );
    return [...(frames?.cssRules ?? [])].map((frame) => [...(frame as CSSKeyframeRule).style]);
  });

test("#3878: the line above the bar says where the words go, fades in by opacity alone, and starts over when Dictate is pressed again", async ({
  page,
}) => {
  await open(page, "dark");
  await mic(page).click();
  const local = page.getByTestId("dictation-local");
  await expect(local).toHaveText(
    "Speech becomes text on this Mac. Nothing is sent until you send it.",
  );
  await expect(bar(page)).toHaveAccessibleDescription(
    "Speech becomes text on this Mac. Nothing is sent until you send it.",
  );
  expect(await localMotion(page)).toEqual([["opacity"]]);
  // Discarded before the fade ends: the line goes with the bar, and the row is back at once.
  await discard(page).click();
  await expect(local).toHaveCount(0);
  await expect(field(page)).toBeVisible();
  await mic(page).click();
  await expect(local).toBeVisible();
  expect(await localMotion(page)).toEqual([["opacity"]]);
  await run(page, 120 + 700);
  await done(page).click();
  await run(page, WAIT_MS);
  await expect(local).toHaveCount(0);
});

test("#3471: under reduced motion the level is still while the words still arrive", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page, "dark");
  await mic(page).click();
  await run(page, 120 + 700 + 100);
  await expect(words(page)).toHaveText("Clear the");
  await expect(page.getByTestId("dictation-level")).toHaveAttribute("data-still", "");
  const held = await levels(page);
  await run(page, 1_400);
  await expect(words(page)).toHaveText("Clear the transcode cache and keep the old copy");
  expect(await levels(page)).toEqual(held);
  // Nothing in the bar animates or transitions, nor the line above it.
  expect(await bar(page).evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
  await expect(page.getByTestId("dictation-local")).toBeVisible();
  expect(await localMotion(page)).toEqual([]);
});

for (const theme of THEMES)
  for (const size of [WIDE, PHONE]) {
    test.describe(`${theme} at ${size.name}`, () => {
      test.use(contextFor(size, theme));
      const name = (what: string) => `dictate-${what}-${theme}-${size.name}.png`;

      test(`#3471: Dictate at rest, ${theme}, ${size.name}`, async ({ page }) => {
        await open(page, theme);
        await expect(mic(page)).toBeVisible();
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(composer(page)).toHaveScreenshot(name("rest"));
      });

      test(`#3471: dictating, ${theme}, ${size.name}`, async ({ page }) => {
        await open(page, theme);
        await dictating(page);
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(composer(page)).toHaveScreenshot(name("dictating"));
      });

      test(`#3471: dictating under reduced motion, ${theme}, ${size.name}`, async ({ page }) => {
        await page.emulateMedia({ reducedMotion: "reduce" });
        await open(page, theme);
        await dictating(page);
        await expect(page.getByTestId("dictation-level")).toHaveAttribute("data-still", "");
        await page.mouse.move(0, 0);
        await settle(page);
        // The same words as without reduced motion: only the level's drawing differs.
        await pictureOnly(composer(page)).toHaveScreenshot(name("dictating-still"));
      });

      test(`#6477: waiting for the last words, ${theme}, ${size.name}`, async ({ page }) => {
        await open(page, theme);
        await dictating(page);
        await done(page).click();
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(bar(page)).toHaveAttribute("data-phase", "finishing");
        await expect(composer(page)).toHaveScreenshot(name("finishing"));
      });

      test(`#3471: after Done, ${theme}, ${size.name}`, async ({ page }) => {
        await open(page, theme);
        await dictating(page);
        await done(page).click();
        await run(page, SETTLE_MS);
        await expect(field(page)).toHaveValue(SAID);
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(composer(page)).toHaveScreenshot(name("done"));
      });

      test(`#6486: words to check after Done, ${theme}, ${size.name}`, async ({ page }) => {
        await open(page, theme, "words", NEVER);
        await unconfirmed(page);
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(composer(page)).toHaveScreenshot(name("unconfirmed"));
      });

      test(`#6486: nothing heard after Done, ${theme}, ${size.name}`, async ({ page }) => {
        await open(page, theme, "words", NEVER);
        await mic(page).click();
        await run(page, 200);
        await done(page).click();
        await run(page, WAIT_MS);
        await expect(line(page)).toHaveText(UNHEARD);
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(composer(page)).toHaveScreenshot(name("unheard"));
      });

      test(`#4658: dictating with a speech service, ${theme}, ${size.name}`, async ({ page }) => {
        await open(page, theme, "words", OWN);
        await mic(page).click();
        await run(page, 120 + 2_000);
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(composer(page)).toHaveScreenshot(name("service"));
      });

      test(`#4658: an account out of credit, ${theme}, ${size.name}`, async ({ page }) => {
        await open(page, theme, "words", `${OWN}&sent=nocredit`);
        await recorded(page);
        await run(page, 400);
        await expect(line(page)).toBeVisible();
        // The two read as two: apart on one line, or each on its own.
        const again = (await line(page).getByRole("button", { name: "Try again" }).boundingBox())!;
        const drop = (await line(page).getByRole("button", { name: "Discard" }).boundingBox())!;
        expect(drop.x - (again.x + again.width) >= 12 || drop.y >= again.y + again.height).toBe(
          true,
        );
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(composer(page)).toHaveScreenshot(name("service-credit"));
      });

      test(`#3471: a refused microphone, ${theme}, ${size.name}`, async ({ page }) => {
        await open(page, theme, "refused");
        await mic(page).click();
        await run(page, 200);
        await expect(line(page)).toBeVisible();
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(composer(page)).toHaveScreenshot(name("refused"));
      });
    });

    // Hovered and focused: the same words as at rest, so pictures only. At phone width in a
    // window with a pointer, since a touch screen has no hover.
    const pointer = size.phone ? NARROW : size;
    test.describe(`${theme} at ${pointer.name} with a pointer`, () => {
      test.use(contextFor(pointer, theme));
      const name = (what: string) => `dictate-${what}-${theme}-${pointer.name}.png`;

      test(`#3471: Dictate hovered, ${theme}, ${pointer.name}`, async ({ page }) => {
        await open(page, theme);
        await mic(page).hover();
        await expect(mic(page)).toHaveAttribute("title", "Dictate");
        await expect
          .poll(() => mic(page).evaluate((el) => getComputedStyle(el).backgroundColor))
          .not.toBe("rgba(0, 0, 0, 0)");
        await settle(page);
        await pictureOnly(composer(page)).toHaveScreenshot(name("hover"));
      });

      test(`#3471: Dictate focused from the keyboard, ${theme}, ${pointer.name}`, async ({
        page,
      }) => {
        await open(page, theme);
        await field(page).focus();
        await page.keyboard.press("Tab");
        await expect(mic(page)).toBeFocused();
        await expect
          .poll(() => mic(page).evaluate((el) => el.matches(":focus-visible")))
          .toBe(true);
        await page.mouse.move(0, 0);
        await settle(page);
        await pictureOnly(composer(page)).toHaveScreenshot(name("focus"));
      });
    });
  }

for (const modifier of [false, true]) {
  test(`#3471: held ${modifier ? "⌘" : ""}Enter after Done needs a fresh press to send`, async ({
    page,
  }) => {
    await open(page, "dark");
    await dictating(page);
    if (modifier) await page.keyboard.down("ControlOrMeta");
    await page.keyboard.down("Enter");
    await run(page, SETTLE_MS);
    await expect(field(page)).toBeFocused();
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    if (modifier) await page.keyboard.up("ControlOrMeta");
    await run(page, 100);
    expect(await sentMessages(page)).toEqual([]);
    await expect(field(page)).toHaveValue(SAID);
    await page.keyboard.press("Enter");
    await expect.poll(() => sentMessages(page)).toEqual([SAID]);
  });
}

test("#3471: inherited names do not select a speech fixture", async ({ page }) => {
  await open(page, "dark", "constructor");
  await expect(mic(page)).toHaveCount(0);
});

test("#3471: inherited names keep the ordinary wait for settled words", async ({ page }) => {
  await open(page, "dark", "words", "&speechfinal=toString");
  await dictating(page);
  await done(page).click();
  await run(page, SETTLE_MS - 1);
  await expect(bar(page)).toHaveAttribute("data-phase", "finishing");
  await run(page, 1);
  await expect(field(page)).toHaveValue(SAID);
});

test("#3471: resizing the composer keeps the latest words in view without a new speech event", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, "dark");
  await mic(page).click();
  await run(page, 120 + 2 * 700 + 100);
  const room = words(page);
  await expect(room).not.toHaveAttribute("data-overflow", "");
  await page.setViewportSize({ width: 820, height: 900 });
  await expect(room).toBeVisible();
  await expect.poll(() => room.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await expect(room).toHaveAttribute("data-overflow", "");
  await expect
    .poll(() => room.evaluate((el) => el.scrollWidth - el.clientWidth - el.scrollLeft))
    .toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(room).not.toHaveAttribute("data-overflow", "");
  await expect(room).toHaveText("Clear the transcode cache");
});

test("#3471: unconsumed Escape on a chip discards dictation and leaves the chip", async ({
  page,
}) => {
  await open(page, "dark");
  await field(page).fill("/");
  await page.getByRole("option", { name: /\/weather/ }).click();
  await dictating(page);
  const chip = page.getByTestId("token-chip").getByRole("button");
  await chip.focus();
  await chip.evaluate((el) =>
    el.addEventListener("keydown", (e) => e.preventDefault(), { once: true }),
  );
  await page.keyboard.press("Escape");
  await expect(bar(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(bar(page)).toHaveCount(0);
  await expect(field(page)).toHaveValue("");
  await expect(chip).toBeVisible();
  expect(await scripted(page)).toMatchObject({ cancels: 1, finishes: 0 });
});

for (const how of ["Done", "leaving", "pending Edit"] as const) {
  test(`#6500: Edit on a waiting message leaves a draft being dictated into as it is on ${how}`, async ({
    page,
  }) => {
    await holdClock(page);
    await page.goto(`/?scene=run-queued&${OTTO_DISK}&panel=closed&speech=words&theme=dark`);
    await expect(field(page)).toBeVisible();
    await onEngine(page);
    const edit = page.getByTestId("shelf-row").getByRole("button", { name: "Edit" });
    await expect(edit).toBeVisible();
    await field(page).fill("AAA BBB");
    if (how === "pending Edit") {
      await page.evaluate(() => {
        const w = window as unknown as {
          clawtrateFixture: { invoke(command: BridgeCommand): Promise<unknown> };
          releaseEdit: () => void;
        };
        const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
        w.clawtrateFixture.invoke = async (command) => {
          const result = await invoke(command);
          if (command.type === "takeBackMessage" && command.look)
            await new Promise<void>((resolve) => {
              w.releaseEdit = resolve;
            });
          return result;
        };
      });
      await edit.click();
    }
    await field(page).evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 3));
    await dictating(page);
    if (how === "pending Edit")
      await page.evaluate(() => (window as unknown as { releaseEdit: () => void }).releaseEdit());
    else await edit.click();
    await expect(page.getByTestId("composer")).toContainText(
      "The message box is busy. Try again in a moment.",
    );
    await expect(edit).toBeVisible();
    await expect(field(page)).toHaveValue("AAA BBB");
    if (how === "leaving") {
      await toBackup(page);
      await expect(field(page)).toHaveValue("");
      await toDisk(page);
    } else {
      await done(page).click();
      await run(page, SETTLE_MS);
    }
    await expect(field(page)).toHaveValue((how === "leaving" ? HEARD : SAID) + " BBB");
    expect(await sentMessages(page)).toEqual([]);
  });
}

test("#3471: a refused send returned while Done waits stays ahead of the dictation", async ({
  page,
}) => {
  await open(page, "dark");
  await page.evaluate(() => {
    const w = window as unknown as {
      clawtrateFixture: { invoke(command: BridgeCommand): Promise<unknown> };
      refuseSend: () => void;
    };
    const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
    w.clawtrateFixture.invoke = (command) => {
      if (command.type !== "sendMessage") return invoke(command);
      return new Promise((_, reject) => {
        w.refuseSend = () => reject(new Error("Message refused."));
      });
    };
  });
  await field(page).fill("Keep this");
  await field(page).press("Enter");
  await expect(field(page)).toHaveValue("");
  await pressAt(page, "Next draft", 4);
  await run(page, 120 + 700);
  await done(page).click();
  await page.evaluate(() => (window as unknown as { refuseSend: () => void }).refuseSend());
  await expect(field(page)).toHaveValue("Keep this\nNext draft");
  await page.keyboard.press("Escape");
  await run(page, SETTLE_MS);
  await expect(field(page)).toHaveValue("Keep this\nNext Clear the transcode cache draft");
  expect(await scripted(page)).toMatchObject({ finishes: 1, cancels: 0 });
});

test("#3636: where Dictate is a choice, it is offered only while its switch in Settings is on", async ({
  page,
}) => {
  await open(page, "dark", "words", "&speechchoice=off");
  await page.clock.resume();
  await expect(mic(page)).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Voice", exact: true }).click();
  const choice = settings.getByRole("switch", { name: "Show microphone", exact: true });
  await expect(choice).toHaveAttribute("aria-checked", "false");
  await expect(choice).toHaveAccessibleDescription(
    "Adds Dictate beside Send. Speech becomes text on this Mac, never on a server, and the words stay in your message until you send it. The first time you press Dictate, macOS asks to use the microphone and speech recognition. Its question may say that speech is sent to Apple. Clawtrate only uses recognition that runs on this Mac.",
  );
  await expect(
    settings.getByText("Dictated text appears as a draft for review.", { exact: true }),
  ).toBeVisible();
  await expect(settings.getByText("In testing", { exact: true })).toBeVisible();
  await choice.click();
  await expect(choice).toHaveAttribute("aria-checked", "true");
  await escapeSettings(page);
  await expect(mic(page)).toBeVisible();
  // Nothing listened: turning it on asks for nothing.
  expect(await scripted(page)).toMatchObject({ listens: 0 });
  await page.keyboard.press("ControlOrMeta+,");
  await settings.getByRole("button", { name: "Voice", exact: true }).click();
  await choice.click();
  await expect(choice).toHaveAttribute("aria-checked", "false");
  await escapeSettings(page);
  await expect(mic(page)).toHaveCount(0);
});

for (const [name, choiceIs, said] of [
  [
    "Settings says On and then Off as the Dictate switch turns",
    "off",
    ["Microphone shown", "Microphone hidden"],
  ],
  ["Settings says Off when Dictate couldn’t be turned on", "stuck", ["Microphone hidden"]],
] as const)
  test(`#3636: ${name}`, async ({ page }) => {
    await open(page, "dark", "words", `&speechchoice=${choiceIs}`);
    await page.clock.resume();
    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await settings.getByRole("button", { name: "Voice", exact: true }).click();
    const choice = settings.getByRole("switch", { name: "Show microphone", exact: true });
    for (const text of said) {
      await choice.click();
      await expect(settings.getByTestId("b-announcer")).toHaveText(text);
      await expect(choice).toHaveAttribute("aria-checked", String(text === "Microphone shown"));
    }
  });

test("#3636: Settings has no Dictate switch where Dictate is no choice", async ({ page }) => {
  await open(page, "dark");
  await page.clock.resume();
  await expect(mic(page)).toBeVisible();
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  // Nothing else is under Voice, so it isn't listed.
  await expect(settings.getByRole("button", { name: "General", exact: true })).toBeVisible();
  await expect(settings.getByRole("button", { name: "Voice", exact: true })).toHaveCount(0);
  await expect(settings.getByRole("switch", { name: "Show microphone" })).toHaveCount(0);
});
