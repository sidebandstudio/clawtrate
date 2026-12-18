// Dictate in the composer, on the fixture's scripted speech source (`speech=` in the address):
// the microphone between the field and Send, the dictation bar with the words arriving and the
// level, Done putting the words where the caret was, Discard and Esc keeping the draft as it was,
// and the line after a refusal or a stop. With no source there is no microphone. Everything that
// moves is driven by the page clock, in steps, never waited for by the wall clock.
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  NOW,
  OTTO_DISK,
  pictureOnly,
  settle,
  SIZES,
  THEMES,
  type Size,
  type Theme,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
/** A narrow window with a pointer, for the hovered and focused button at phone width. */
const NARROW: Size = { name: "390", width: 390, height: 844 };

const SCENE = `scene=composer&${OTTO_DISK}&panel=closed`;
const SAID = "Clear the transcode cache and keep the old copy for a week.";

/** The scripted source as the check reads it back. */
type Scripted = {
  listens: number;
  releases: number;
  listening: boolean;
  settingsOpened: string[];
};

/**
 * Open the composer with the page clock held, so nothing moves until the check runs it. `speech`
 * names the fixture's scripted source, or none.
 */
async function open(page: Page, theme: Theme, speech: string | null = "words") {
  await page.clock.install({ time: NOW });
  await page.goto(`/?${SCENE}${speech ? `&speech=${speech}` : ""}&theme=${theme}`);
  await page.locator(".app").waitFor();
  await page.evaluate(() => document.fonts.ready);
  await expect
    .poll(() => page.evaluate(() => document.fonts.check('15px "Figtree Variable"')))
    .toBe(true);
  await page.clock.pauseAt(NOW.getTime() + 1_000);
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
const scripted = (page: Page) =>
  page.evaluate(() => {
    const source = (window as unknown as { clawtrateSpeech: Scripted }).clawtrateSpeech;
    return {
      listens: source.listens,
      releases: source.releases,
      listening: source.listening,
      settingsOpened: [...source.settingsOpened],
    };
  });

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
  await expect(words(page)).toHaveText("Clear the transcode cache and keep the old copy");
  await expect(time(page)).toHaveText("0:02");
}

/** The microphone pressed after the caret is put at `at` in `draft`. */
async function pressAt(page: Page, draft: string, at: number) {
  await field(page).fill(draft);
  await field(page).evaluate((el: HTMLTextAreaElement, at) => el.setSelectionRange(at, at), at);
  await mic(page).click();
  await expect(bar(page)).toBeVisible();
}

test("with no speech source the composer has no microphone", async ({ page }) => {
  await open(page, "dark", null);
  await expect(composer(page).getByTestId("send")).toHaveCount(1);
  await expect(mic(page)).toHaveCount(0);
});

test("the microphone sits between the field and Send, with its own name and tooltip", async ({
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

test("Done puts the words in an empty box, and focus with them; nothing is sent", async ({
  page,
}) => {
  await open(page, "dark");
  const before = await page.getByTestId("transcript").ariaSnapshot();
  await dictating(page);
  // On to the settled words.
  await run(page, 700);
  await done(page).click();
  await expect(bar(page)).toHaveCount(0);
  await expect(field(page)).toHaveValue(SAID);
  await expect(field(page)).toBeFocused();
  expect(await field(page).evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(
    SAID.length,
  );
  expect(await scripted(page)).toMatchObject({ listens: 1, releases: 1, listening: false });
  expect(await page.getByTestId("transcript").ariaSnapshot()).toBe(before);
});

test("Done puts the words at the caret of a draft already there", async ({ page }) => {
  await open(page, "dark");
  await pressAt(page, "Thanks. then tell me", 8);
  await run(page, 120 + 4 * 700 + 100);
  await done(page).click();
  await expect(field(page)).toHaveValue(`Thanks. ${SAID} then tell me`);
  expect(await field(page).evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(
    `Thanks. ${SAID}`.length,
  );
});

test("Discard drops the words and brings back the draft as it was", async ({ page }) => {
  await open(page, "dark");
  await pressAt(page, "A draft already here", 7);
  await run(page, 120 + 2 * 700);
  await expect(words(page)).toHaveText("Clear the transcode cache");
  await discard(page).click();
  await expect(bar(page)).toHaveCount(0);
  await expect(field(page)).toHaveValue("A draft already here");
  await expect(field(page)).toBeFocused();
  expect(await scripted(page)).toMatchObject({ listens: 1, releases: 1, listening: false });
});

test("Esc part-way drops the words, and a second press listens again", async ({ page }) => {
  await open(page, "dark");
  await pressAt(page, "Draft", 5);
  await run(page, 120 + 700);
  await expect(words(page)).toHaveText("Clear the");
  await page.keyboard.press("Escape");
  await expect(bar(page)).toHaveCount(0);
  await expect(field(page)).toHaveValue("Draft");
  expect(await scripted(page)).toMatchObject({ listens: 1, releases: 1, listening: false });
  // The scripted words of the first dictation are not carried into the next.
  await mic(page).click();
  await expect(bar(page)).toBeVisible();
  await expect(words(page)).toHaveText("");
  expect(await scripted(page)).toMatchObject({ listens: 2, releases: 1, listening: true });
});

test("Done before the system answers puts nothing in the box and lets go", async ({ page }) => {
  await open(page, "dark");
  await mic(page).click();
  await expect(bar(page)).toHaveAttribute("data-phase", "starting");
  await expect(bar(page)).toContainText("Starting…");
  await done(page).click();
  await expect(field(page)).toHaveValue("");
  expect(await scripted(page)).toMatchObject({ releases: 1, listening: false });
});

test("a refused microphone leaves one line that opens System Settings", async ({ page }) => {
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
    releases: 1,
    listening: false,
    settingsOpened: ["microphone"],
  });
  // The next press asks again, and the line goes.
  await mic(page).click();
  await expect(line(page)).toHaveCount(0);
});

test("a refused speech recognition says so, and opens its own settings", async ({ page }) => {
  await open(page, "dark", "speech-refused");
  await mic(page).click();
  await run(page, 200);
  await expect(line(page)).toHaveText(
    "Clawtrate can’t use speech recognition. Turn it on in System Settings",
  );
  await line(page).getByRole("button", { name: "Turn it on in System Settings" }).click();
  expect(await scripted(page)).toMatchObject({ settingsOpened: ["speech"] });
});

test("a dictation that stops on its own says why and keeps the draft as it was", async ({
  page,
}) => {
  await open(page, "dark", "failed");
  await pressAt(page, "Draft", 5);
  await run(page, 120 + 2 * 700 + 200);
  await expect(bar(page)).toHaveCount(0);
  await expect(line(page)).toHaveText("Dictation stopped. The microphone was disconnected.");
  await expect(field(page)).toHaveValue("Draft");
  expect(await scripted(page)).toMatchObject({ releases: 1, listening: false });
});

test("a hidden window lets go of the microphone and drops the words", async ({ page }) => {
  await open(page, "dark");
  await pressAt(page, "Draft", 5);
  await run(page, 120 + 700);
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(bar(page)).toHaveCount(0);
  await expect(field(page)).toHaveValue("Draft");
  expect(await scripted(page)).toMatchObject({ releases: 1, listening: false });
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
  test(`the words, the level and the time follow the page clock at ${rate}x`, async ({ page }) => {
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
      await expect(field(page)).toHaveValue("Clear the transcode cache and keep the old copy");
    });
  });
}

test("under reduced motion the level is still while the words still arrive", async ({ page }) => {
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
  // Nothing in the bar animates or transitions.
  expect(await bar(page).evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
});

for (const theme of THEMES)
  for (const size of [WIDE, PHONE]) {
    test.describe(`${theme} at ${size.name}`, () => {
      test.use(contextFor(size, theme));
      const name = (what: string) => `dictate-${what}-${theme}-${size.name}.png`;

      test(`Dictate at rest, ${theme}, ${size.name}`, async ({ page }) => {
        await open(page, theme);
        await expect(mic(page)).toBeVisible();
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(composer(page)).toHaveScreenshot(name("rest"));
      });

      test(`dictating, ${theme}, ${size.name}`, async ({ page }) => {
        await open(page, theme);
        await dictating(page);
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(composer(page)).toHaveScreenshot(name("dictating"));
      });

      test(`dictating under reduced motion, ${theme}, ${size.name}`, async ({ page }) => {
        await page.emulateMedia({ reducedMotion: "reduce" });
        await open(page, theme);
        await dictating(page);
        await expect(page.getByTestId("dictation-level")).toHaveAttribute("data-still", "");
        await page.mouse.move(0, 0);
        await settle(page);
        // The same words as without reduced motion: only the level's drawing differs.
        await pictureOnly(composer(page)).toHaveScreenshot(name("dictating-still"));
      });

      test(`after Done, ${theme}, ${size.name}`, async ({ page }) => {
        await open(page, theme);
        await dictating(page);
        await run(page, 900);
        await done(page).click();
        await expect(field(page)).toHaveValue(SAID);
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(composer(page)).toHaveScreenshot(name("done"));
      });

      test(`a refused microphone, ${theme}, ${size.name}`, async ({ page }) => {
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

      test(`Dictate hovered, ${theme}, ${pointer.name}`, async ({ page }) => {
        await open(page, theme);
        await mic(page).hover();
        await expect(mic(page)).toHaveAttribute("title", "Dictate");
        await expect
          .poll(() => mic(page).evaluate((el) => getComputedStyle(el).backgroundColor))
          .not.toBe("rgba(0, 0, 0, 0)");
        await settle(page);
        await pictureOnly(composer(page)).toHaveScreenshot(name("hover"));
      });

      test(`Dictate focused from the keyboard, ${theme}, ${pointer.name}`, async ({ page }) => {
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
