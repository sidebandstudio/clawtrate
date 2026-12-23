// Settings › Voice in the fixture mode: the switch that shows Dictate's microphone, on a host where
// Dictate is the person's choice (`speechchoice=`), the voice and speed of a call's replies
// (`callspeech=`), and where speech goes, on the scripted sources. No microphone, recognizer or
// voice is used, and nothing asks the system for anything.
import { test, type Page } from "@playwright/test";
import type { ScriptedVoice } from "../packages/core/src/index.ts";
import {
  contextFor,
  escapeSettings,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  pictureOnly,
  settingsPage,
  settle,
  SIZES,
  THEMES,
  type Theme,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;

/** Settings, at the Voice page. */
async function openVoice(page: Page, choice: string, theme: Theme = "dark", more = "") {
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&panel=closed&speech=words&speechchoice=${choice}${more}`,
    theme,
  );
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Voice", exact: true }).click();
  return settings;
}

/** A Mac that can hold a call, on the scripted listening and voice. */
const CALLS = "&callspeech=on";

/** What the scripted voice was asked to read, and in which voice and speed. */
const sampled = (page: Page) =>
  page.evaluate(() => {
    const { spoken, given, stops, speaking } = (
      window as unknown as { clawtrateVoice: ScriptedVoice }
    ).clawtrateVoice;
    return { spoken, given, stops, speaking };
  });

/** What the scripted source counted. */
const listens = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { clawtrateSpeech: { listens: number } }).clawtrateSpeech.listens,
  );

test.describe("Settings › Voice", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#4658: Show microphone under Dictation, in testing, with where speech stays, and turning it on listens to nothing", async ({
    page,
  }) => {
    const settings = await openVoice(page, "off");
    const shown = settings.getByTestId("voice-page");
    await expect(shown.locator(".sp-group-head h4")).toHaveText(["Dictation", "Privacy"]);
    const choice = shown.getByRole("switch", { name: "Show microphone", exact: true });
    await expect(choice).toHaveAttribute("aria-checked", "false");
    await expect(choice).toHaveAttribute("data-testid", "dictate-switch");
    const row = shown.locator(".sp-row", { has: page.getByTestId("dictate-switch") });
    await expect(row.getByText("Dictated text appears as a draft for review.")).toBeVisible();
    await expect(row.getByText("In testing", { exact: true })).toBeVisible();
    await expect(shown.getByText("Speech stays on this device.", { exact: true })).toBeVisible();
    await choice.focus();
    await page.keyboard.press("Space");
    await expect(choice).toHaveAttribute("aria-checked", "true");
    await expect(settings.getByTestId("b-announcer")).toHaveText("Microphone shown");
    expect(await listens(page)).toBe(0);
  });

  test("#4658: the language Dictate and calls listen for is this Mac's own or one it recognizes, each in its own words, and the choice is kept", async ({
    page,
  }) => {
    const settings = await openVoice(page, "off", "dark", "&languages=several");
    const language = settings.getByRole("combobox", { name: "Language" });
    await expect(language.locator("option")).toHaveText([
      "This Mac’s language",
      "Deutsch",
      "English (UK)",
      "English (US)",
      "Español",
      "Français",
    ]);
    await expect(language).toHaveValue("");
    await language.selectOption("de-DE");
    await expect(language).toHaveValue("de-DE");
    await escapeSettings(page);
    await page.keyboard.press("ControlOrMeta+,");
    await settings.getByRole("button", { name: "Voice", exact: true }).click();
    await expect(language).toHaveValue("de-DE");
    expect(await listens(page)).toBe(0);
  });

  test("#4658: there is no Language where this Mac's own is the only one, and none on a host with no choice", async ({
    page,
  }) => {
    for (const more of ["&languages=one", ""]) {
      const settings = await openVoice(page, "off", "dark", more);
      await expect(settings.getByRole("switch", { name: "Show microphone" })).toBeVisible();
      await expect(settings.getByRole("combobox")).toHaveCount(0);
    }
  });

  test("#4658: a chosen language this Mac no longer has says so, and languages that can't be read leave the choice as it is", async ({
    page,
  }) => {
    const settings = await openVoice(page, "off", "dark", "&languages=gone");
    const language = settings.getByRole("combobox", { name: "Language" });
    await expect(language.locator("option:checked")).toHaveText("Nederlands (not on this Mac)");
    await language.selectOption("");
    await expect(language.locator("option")).toHaveCount(6);
    await openVoice(page, "off", "dark", "&languages=unread");
    await expect(settings.getByRole("alert")).toHaveText("Couldn’t read this Mac’s languages.");
    await expect(language.locator("option:checked")).toHaveText("Deutsch");
  });

  test("#4658: a list that comes late, before Voice opens, moves nothing under the person, and one that comes while it's open takes the focus only when the row was asked for", async ({
    page,
  }) => {
    const list = () =>
      page.evaluate(() =>
        (window as unknown as { clawtrateSpeech: { list(): void } }).clawtrateSpeech.list(),
      );
    const settings = settingsPage(page);
    const language = settings.getByRole("combobox", { name: "Language" });
    const choice = settings.getByRole("switch", { name: "Show microphone" });
    const scene = `scene=composer&${OTTO_DISK}&panel=closed&languages=late`;
    await openFixture(page, `${scene}&speech=words&speechchoice=off`, "dark");
    await page.keyboard.press("ControlOrMeta+,");
    await settings.getByRole("button", { name: "Appearance", exact: true }).click();
    await list();
    await settings.getByRole("button", { name: "Voice", exact: true }).click();
    await expect(choice).toBeVisible();
    // The new question isn't answered yet: the row stands from the last answer.
    await expect(language.locator("option")).toHaveCount(6);
    const before = await choice.boundingBox();
    await list();
    await expect(language.locator("option")).toHaveCount(6);
    expect(await choice.boundingBox()).toEqual(before);

    await openFixture(page, `${scene}&speech=language&speechchoice=on`, "dark");
    await page
      .getByTestId("composer")
      .getByRole("button", { name: "Dictate", exact: true })
      .click();
    await page.getByRole("button", { name: "Change language" }).click();
    await expect(settings.getByRole("heading", { name: "Voice", exact: true })).toBeFocused();
    await expect(language).toHaveCount(0);
    await list();
    await expect(language).toBeFocused();
  });

  test("#4658: when the first question about the languages got no answer, Voice asks again as it opens", async ({
    page,
  }) => {
    type Host = { clawtrateSpeech: { list(): void; unheard(): void } };
    await openFixture(
      page,
      `scene=main&${OTTO_DISK}&panel=closed&speech=words&speechchoice=off&languages=late`,
      "dark",
    );
    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await settings.getByRole("button", { name: "Appearance", exact: true }).click();
    await page.evaluate(() => (window as unknown as Host).clawtrateSpeech.unheard());
    await settings.getByRole("button", { name: "Voice", exact: true }).click();
    await expect(settings.getByRole("switch", { name: "Show microphone" })).toBeVisible();
    const language = settings.getByRole("combobox", { name: "Language" });
    await expect(language).toHaveCount(0);
    await page.evaluate(() => (window as unknown as Host).clawtrateSpeech.list());
    await expect(language).toBeVisible();
  });

  test("#4658: going back to this Mac's language keeps the row and its focus until the page closes, also when nothing else is left to pick", async ({
    page,
  }) => {
    const settings = await openVoice(page, "off", "dark", "&languages=alone");
    const language = settings.getByRole("combobox", { name: "Language" });
    await language.focus();
    await language.selectOption("");
    await expect(language.locator("option")).toHaveText(["This Mac’s language", "English"]);
    await expect(language).toBeFocused();
    await settings.getByRole("button", { name: "Appearance", exact: true }).click();
    await settings.getByRole("button", { name: "Voice", exact: true }).click();
    await expect(settings.getByRole("switch", { name: "Show microphone" })).toBeVisible();
    await expect(language).toHaveCount(0);
  });

  for (const [what, from, line, scene] of [
    ["Dictate", "Dictate", "dictation-line", "scene=composer&speech=language&speechchoice=on"],
    [
      "a call",
      "Call",
      "call-line",
      "scene=main&access=admin&speech=words&speechchoice=off&calls=history&callspeech=language",
    ],
  ] as const)
    test(`#4658: ${what} in a language this Mac no longer has names it and leads to the Language row`, async ({
      page,
    }) => {
      await openFixture(page, `${scene}&${OTTO_DISK}&panel=closed&languages=gone`, "dark");
      await page.getByTestId("composer").getByRole("button", { name: from, exact: true }).click();
      const said = page.getByTestId(line);
      await expect(said).toContainText(
        "This Mac can’t recognize Dutch (Netherlands). Choose another language.",
      );
      await pictureOnly(page).toHaveScreenshot(`settings-page-voice-${line}-gone.png`);
      await said.getByRole("button", { name: "Change language" }).click();
      await expect(settingsPage(page).getByRole("combobox", { name: "Language" })).toBeFocused();
    });

  test("#4658: the voice and the speed of spoken replies are kept, and a sample reads in them and stops", async ({
    page,
  }) => {
    const settings = await openVoice(page, "off", "dark", CALLS);
    const shown = settings.getByTestId("voice-page");
    await expect(shown.locator(".sp-group-head h4")).toHaveText([
      "Dictation",
      "Spoken replies",
      "Privacy",
    ]);
    const voice = shown.getByRole("combobox", { name: "Voice" });
    const speed = shown.getByRole("combobox", { name: "Speed" });
    await expect(voice.locator("option")).toHaveText([
      "System voice",
      "Ava",
      "Samantha",
      "Tom",
      "Zoe",
    ]);
    await expect(voice).toHaveValue("");
    await expect(speed).toHaveValue("1");
    await voice.selectOption("Samantha");
    await speed.selectOption("1.15");
    await shown.getByRole("button", { name: "Play sample" }).click();
    await shown.getByRole("button", { name: "Stop sample" }).click();
    await expect(shown.getByRole("button", { name: "Play sample" })).toBeVisible();
    expect(await sampled(page)).toEqual({
      spoken: ["I found three nearby sales and added them to your report."],
      given: [{ voice: "Samantha", pace: 1.15 }],
      stops: 1,
      speaking: false,
    });
    expect(await listens(page)).toBe(0);
    // Read again as Settings opens again.
    await escapeSettings(page);
    await page.keyboard.press("ControlOrMeta+,");
    await settings.getByRole("button", { name: "Voice", exact: true }).click();
    await expect(voice).toHaveValue("Samantha");
    await expect(speed).toHaveValue("1.15");
  });

  test("#4658: a sample ends by itself, and leaving the page stops one", async ({ page }) => {
    const settings = await openVoice(page, "off", "dark", CALLS);
    const play = settings.getByRole("button", { name: "Play sample" });
    await play.click();
    await expect(settings.getByRole("button", { name: "Stop sample" })).toBeVisible();
    await expect(play).toBeVisible({ timeout: 10_000 });
    expect(await sampled(page)).toMatchObject({ stops: 0, speaking: false });
    await play.click();
    await settings.getByRole("button", { name: "Appearance", exact: true }).click();
    await expect.poll(() => sampled(page)).toMatchObject({ stops: 1, speaking: false });
  });

  test("#4658: a voice this Mac no longer has says so; when its voices can't be read the menu says the system voice, which is what reads, and the choice is kept", async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem("clawtrate.voice", "Nora"));
    const settings = await openVoice(page, "off", "dark", CALLS);
    const voice = settings.getByRole("combobox", { name: "Voice" });
    await expect(voice.locator("option:checked")).toHaveText("Nora (not on this Mac)");
    await openVoice(page, "off", "dark", `${CALLS}&voices=unread`);
    await expect(settings.getByRole("alert")).toHaveText(
      "Couldn’t read this Mac’s voices. Replies use the system voice.",
    );
    await expect(voice.locator("option:checked")).toHaveText("System voice");
    await settings.getByRole("button", { name: "Play sample" }).click();
    expect((await sampled(page)).given).toEqual([{ voice: null, pace: 1 }]);
    expect(await page.evaluate(() => localStorage.getItem("clawtrate.voice"))).toBe("Nora");
  });

  test("#4658: while the person dictates behind Settings no sample plays, and the page says how to", async ({
    page,
  }) => {
    await openFixture(
      page,
      `scene=composer&${OTTO_DISK}&panel=closed&speech=words&speechchoice=on${CALLS}`,
      "dark",
    );
    await page
      .getByTestId("composer")
      .getByRole("button", { name: "Dictate", exact: true })
      .click();
    await expect(page.getByTestId("dictation-line")).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await settings.getByRole("button", { name: "Voice", exact: true }).click();
    const play = settings.getByRole("button", { name: "Play sample" });
    await expect(play).toBeDisabled();
    await expect(play).toHaveAccessibleDescription("Stop dictating to play the sample.");
    await expect(settings.getByText("Stop dictating to play the sample.")).toBeVisible();
    expect((await sampled(page)).spoken).toEqual([]);
    await escapeSettings(page);
    await page.getByTestId("composer").getByRole("button", { name: "Discard" }).click();
    await page.keyboard.press("ControlOrMeta+,");
    await settings.getByRole("button", { name: "Voice", exact: true }).click();
    await expect(play).toBeEnabled();
  });

  test("#4658: a sample that can't be read says why, and can be tried again", async ({ page }) => {
    const settings = await openVoice(page, "off", "dark", "&callspeech=voice-failed");
    await settings.getByRole("button", { name: "Play sample" }).click();
    await expect(settings.getByRole("alert")).toHaveText("The voice stopped working.");
    await expect(settings.getByRole("button", { name: "Play sample" })).toBeVisible();
  });

  test("#4658: Where speech goes says what stays on this Mac and what a bot gets, and gives focus back", async ({
    page,
  }) => {
    const settings = await openVoice(page, "off", "dark", CALLS);
    const row = settings.getByRole("button", { name: "Where speech goes" });
    await row.click();
    const sheet = page.getByRole("dialog", { name: "Where speech goes" });
    await expect(sheet.locator(".sp-row")).toHaveText([
      "DictationOn this Mac",
      "Spoken repliesOn this Mac",
      "Your botOnly text goes to the bot.",
    ]);
    await picture(page, "settings-page-voice-goes-dark-1440.png");
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(row).toBeFocused();
  });

  test("#4658: where the engine offers no calls the page is about dictation alone, also on a Mac that could hold one", async ({
    page,
  }) => {
    const settings = await openVoice(page, "off", "dark", `${CALLS}&calls=none&languages=several`);
    const shown = settings.getByTestId("voice-page");
    await expect(shown.getByRole("combobox")).toHaveCount(1);
    await expect(shown.getByRole("combobox", { name: "Language" })).toBeVisible();
    await expect(shown.locator(".sp-group-head h4")).toHaveText(["Dictation", "Privacy"]);
    await shown.getByRole("button", { name: "Where speech goes" }).click();
    const sheet = page.getByRole("dialog", { name: "Where speech goes" });
    await expect(sheet.locator(".sp-row")).toHaveText([
      "DictationOn this Mac",
      "Your botOnly text goes to the bot.",
    ]);
    await expect(shown.getByText(/\bcalls?\b/i)).toHaveCount(0);
  });

  test("#4658: until this Mac says it can hold a call there are no spoken replies to set", async ({
    page,
  }) => {
    const settings = await openVoice(page, "off", "dark", "&callspeech=later");
    await expect(settings.getByRole("heading", { name: "Dictation" })).toBeVisible();
    await expect(settings.getByRole("heading", { name: "Spoken replies" })).toHaveCount(0);
    await page.evaluate(() =>
      (window as unknown as { clawtrateCallSpeech: { offer(): void } }).clawtrateCallSpeech.offer(),
    );
    await expect(settings.getByRole("heading", { name: "Spoken replies" })).toBeVisible();
  });
});

// Tall enough for the whole page.
for (const size of [{ ...WIDE, height: 1300 }, PHONE])
  for (const theme of THEMES)
    test.describe(`Settings › Voice at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));

      test(`#4658: the page at ${size.name}, ${theme}`, async ({ page }) => {
        const settings = await openVoice(page, "off", theme, `${CALLS}&languages=several`);
        await settings.getByRole("heading", { name: "Dictation" }).scrollIntoViewIfNeeded();
        await picture(page, `settings-page-voice-${theme}-${size.name}.png`);
        // Pictures to look at: the tests above compare their words.
        const language = settings.getByRole("combobox", { name: "Language" });
        await language.selectOption("de-DE");
        await language.blur();
        await pictureOnly(page).toHaveScreenshot(
          `settings-page-voice-chosen-${theme}-${size.name}.png`,
        );
        for (const what of ["gone", "late", "unread"]) {
          await openVoice(page, "off", theme, `${CALLS}&languages=${what}`);
          await settings.getByRole("heading", { name: "Dictation" }).scrollIntoViewIfNeeded();
          await settle(page);
          await pictureOnly(page).toHaveScreenshot(
            `settings-page-voice-${what}-${theme}-${size.name}.png`,
          );
        }
      });
    });
