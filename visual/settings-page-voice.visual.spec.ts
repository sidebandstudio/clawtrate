// Settings › Voice in the fixture mode: the switch that shows Dictate's microphone, on a host where
// Dictate is the person's choice (`speechchoice=`), the voice and speed of a call's replies
// (`callspeech=`), the speech services with a key of the person's own (`services=`), and where
// speech goes, on the scripted sources. No microphone, recognizer, voice or service is used, and
// nothing asks the system for anything.
import { test, type Locator, type Page } from "@playwright/test";
import { pickFrom } from "../e2e/pick-from.ts";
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

/** A choice on the page, which says what it is set to after its name. */
const field = (within: Locator, name: "Language" | "Voice" | "Speed") =>
  within.getByRole("button", { name: new RegExp(`^${name}: `) });

/** Opens a choice's list, looks for these names in it, or for as many, and closes it. */
async function lists(choice: Locator, names: string[] | number) {
  await choice.click();
  const rows = choice.page().getByRole("menuitemradio");
  if (typeof names === "number") await expect(rows).toHaveCount(names);
  else await expect(rows).toHaveText(names);
  await choice.page().keyboard.press("Escape");
  await expect(rows).toHaveCount(0);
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
    const language = field(settings, "Language");
    await lists(language, [
      "This Mac’s language",
      "Deutsch",
      "English (UK)",
      "English (US)",
      "Español",
      "Français",
    ]);
    await expect(language).toHaveAccessibleName("Language: This Mac’s language");
    // Each is read out in its own language in the list, and drawn in it once chosen.
    await language.click();
    const german = settings.getByRole("menuitemradio", { name: "Deutsch", exact: true });
    await expect(german).toHaveAttribute("lang", "de-DE");
    await german.click();
    await expect(language).toHaveAccessibleName("Language: Deutsch");
    await expect(language.getByText("Deutsch")).toHaveAttribute("lang", "de-DE");
    await escapeSettings(page);
    await page.keyboard.press("ControlOrMeta+,");
    await settings.getByRole("button", { name: "Voice", exact: true }).click();
    await expect(language).toHaveAccessibleName("Language: Deutsch");
    expect(await listens(page)).toBe(0);
  });

  test("#4658: there is no Language where this Mac's own is the only one, and none on a host with no choice", async ({
    page,
  }) => {
    for (const more of ["&languages=one", ""]) {
      const settings = await openVoice(page, "off", "dark", more);
      await expect(settings.getByRole("switch", { name: "Show microphone" })).toBeVisible();
      await expect(field(settings, "Language")).toHaveCount(0);
    }
  });

  test("#4658: a chosen language this Mac no longer has says so, and languages that can't be read leave the choice as it is", async ({
    page,
  }) => {
    const settings = await openVoice(page, "off", "dark", "&languages=gone");
    const language = field(settings, "Language");
    await expect(language).toHaveAccessibleName("Language: Nederlands (not on this Mac)");
    await language.click();
    await expect(
      settings.getByRole("menuitemradio", { name: "Nederlands (not on this Mac)" }),
    ).toBeDisabled();
    await page.keyboard.press("Escape");
    await pickFrom(language, "This Mac’s language");
    await lists(language, 6);
    await openVoice(page, "off", "dark", "&languages=unread");
    await expect(settings.getByRole("alert")).toHaveText("Couldn’t read this Mac’s languages.");
    await expect(language).toHaveAccessibleName("Language: Deutsch");
  });

  test("#4658: a list that comes late, before Voice opens, moves nothing under the person, and one that comes while it's open takes the focus only when the row was asked for", async ({
    page,
  }) => {
    const list = () =>
      page.evaluate(() =>
        (window as unknown as { clawtrateSpeech: { list(): void } }).clawtrateSpeech.list(),
      );
    const settings = settingsPage(page);
    const language = field(settings, "Language");
    const choice = settings.getByRole("switch", { name: "Show microphone" });
    const scene = `scene=composer&${OTTO_DISK}&panel=closed&languages=late`;
    await openFixture(page, `${scene}&speech=words&speechchoice=off`, "dark");
    await page.keyboard.press("ControlOrMeta+,");
    await settings.getByRole("button", { name: "Appearance", exact: true }).click();
    await list();
    await settings.getByRole("button", { name: "Voice", exact: true }).click();
    await expect(choice).toBeVisible();
    // The new question isn't answered yet: the row stands from the last answer.
    await lists(language, 6);
    const before = await choice.boundingBox();
    await list();
    await lists(language, 6);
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
    const language = field(settings, "Language");
    await expect(language).toHaveCount(0);
    await page.evaluate(() => (window as unknown as Host).clawtrateSpeech.list());
    await expect(language).toBeVisible();
  });

  test("#4658: going back to this Mac's language keeps the row and its focus until the page closes, also when nothing else is left to pick", async ({
    page,
  }) => {
    const settings = await openVoice(page, "off", "dark", "&languages=alone");
    const language = field(settings, "Language");
    await pickFrom(language, "This Mac’s language");
    await expect(language).toBeFocused();
    await lists(language, ["This Mac’s language", "English"]);
    await expect(language).toBeFocused();
    await settings.getByRole("button", { name: "Appearance", exact: true }).click();
    await settings.getByRole("button", { name: "Voice", exact: true }).click();
    await expect(settings.getByRole("switch", { name: "Show microphone" })).toBeVisible();
    await expect(language).toHaveCount(0);
  });

  test("#4658: a speech service is used once its key is in and the person has said yes, and the page says where speech goes", async ({
    page,
  }) => {
    const settings = await openVoice(page, "on", "dark", "&languages=several&services=none");
    const shown = settings.getByTestId("voice-page");
    const row = shown.getByTestId("voice-transcribe");
    const own = shown.getByTestId("voice-own-api");
    const goes = shown.getByTestId("voice-goes");
    const sheet = page.getByTestId("speech-sheet");
    await expect(row).toHaveAccessibleName("Transcribe with On this Mac");
    await expect(own).toHaveAccessibleName("Use your own API Off");
    await expect(goes).toHaveAccessibleDescription("Speech stays on this device.");

    await row.click();
    await expect(sheet.getByRole("heading", { name: "Dictation" })).toBeFocused();
    await expect(sheet.getByRole("button", { name: "On this Mac" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await sheet.getByRole("button", { name: "OpenAI" }).click();
    await expect(sheet.getByRole("heading", { name: "Use OpenAI for dictation?" })).toBeFocused();
    await expect(sheet.locator(".sp-row")).toHaveText([
      "Sent to OpenAIAudio recorded for dictation.",
      "Paid by youYour OpenAI API account is billed separately.",
      "Key on this deviceKept encrypted on this Mac. Bots and the engine never get it.",
    ]);
    const use = sheet.getByRole("button", { name: "Use OpenAI" });
    await expect(use).toBeDisabled();
    // Going back is no yes.
    await sheet.getByRole("button", { name: "Back" }).click();
    await expect(sheet.getByRole("button", { name: "OpenAI" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await sheet.getByRole("button", { name: "OpenAI" }).click();
    await sheet.getByLabel("OpenAI API key").fill("made-up-key-0123456789");
    await use.click();
    await expect(sheet).toHaveCount(0);
    await expect(row).toBeFocused();
    await expect(settings.getByTestId("b-announcer")).toHaveText("Dictation · OpenAI");
    await expect(row).toHaveAccessibleName("Transcribe with OpenAI");
    await expect(row).toHaveAccessibleDescription("Dictated audio goes to OpenAI.");
    await expect(own).toHaveAccessibleName("Use your own API OpenAI");
    await expect(goes).toHaveAccessibleDescription("Dictated audio goes to OpenAI.");
    const language = field(settings, "Language");
    await expect(language).toHaveAccessibleName("Language: Detect automatically");
    await goes.click();
    const receipt = page.getByTestId("where-speech-goes");
    await expect(receipt.locator(".sp-row")).toHaveText([
      "DictationAudio → OpenAI API",
      "Your botOnly text goes to the bot.",
    ]);
    expect(await page.content()).not.toContain("made-up-key");
  });

  test("#4124: a key being typed is in none of what the page keeps for its next start", async ({
    page,
  }) => {
    const settings = await openVoice(page, "on", "dark", "&languages=several&services=none");
    await settings.getByTestId("voice-transcribe").click();
    const sheet = page.getByTestId("speech-sheet");
    await sheet.getByRole("button", { name: "OpenAI" }).click();
    const field = sheet.getByLabel("OpenAI API key");
    await expect(field).toHaveAttribute("type", "password");
    await field.pressSequentially("made-up-key-0123456789");
    const kept = await page.evaluate(() =>
      JSON.stringify([{ ...localStorage }, { ...sessionStorage }]),
    );
    expect(kept).not.toContain("made-up");
  });

  test("#4658: a key that couldn't be kept says so, empties the field and changes nothing", async ({
    page,
  }) => {
    const settings = await openVoice(page, "on", "dark", "&services=unkept");
    await settings.getByTestId("voice-transcribe").click();
    const sheet = page.getByTestId("speech-sheet");
    await sheet.getByRole("button", { name: "ElevenLabs" }).click();
    const field = sheet.getByLabel("ElevenLabs API key");
    await field.fill("made-up-key-0123456789");
    await field.press("Enter");
    await expect(sheet.getByRole("alert")).toHaveText("Couldn’t keep the key on this Mac.");
    await expect(field).toHaveValue("");
    await expect(field).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(settings.getByTestId("voice-transcribe")).toHaveAccessibleName(
      "Transcribe with On this Mac",
    );
  });

  /** OpenAI's own sheet, with a made-up key pasted in. */
  async function pasteKey(page: Page, more: string) {
    const settings = await openVoice(page, "on", "dark", more);
    const row = settings.getByTestId("voice-transcribe");
    await row.click();
    const sheet = page.getByTestId("speech-sheet");
    await sheet.getByRole("button", { name: "OpenAI" }).click();
    const field = sheet.getByLabel("OpenAI API key");
    await field.fill("made-up-key-0123456789");
    return { row, sheet, field, use: sheet.getByRole("button", { name: "Use OpenAI" }) };
  }
  const TRIES = "Clawtrate tries the key once, with a second of silence.";

  test("#5131: a refused key says so in the open sheet, and the choice stays what it was", async ({
    page,
  }) => {
    const { row, sheet, field, use } = await pasteKey(page, "&services=none&tried=refused");
    await expect(field).toHaveAccessibleDescription(TRIES);
    await use.click();
    await expect(sheet.getByRole("alert")).toHaveText("OpenAI refused the key. Paste another one.");
    await expect(sheet.getByText(TRIES)).toBeHidden();
    await expect(field).toHaveValue("");
    await expect(field).toHaveAttribute("placeholder", "Paste the key");
    await expect(field).toBeFocused();
    await expect(use).toBeDisabled();
    await field.fill("another-made-up-key-0123456789");
    await expect(sheet.getByRole("alert")).toHaveCount(0);
    await expect(sheet.getByText(TRIES)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(row).toHaveAccessibleName("Transcribe with On this Mac");
  });

  for (const [tried, line] of [
    ["nocredit", "Your OpenAI account is out of credit or over its limit. Check it with OpenAI."],
    ["notallowed", "OpenAI didn’t allow this request. Check what this key may do with OpenAI."],
    ["unchecked", "The key is saved, but Clawtrate couldn’t check it with OpenAI."],
  ] as const)
    test(`#5131: a key kept with something to know (${tried}) is in use, and the sheet says it until it is closed`, async ({
      page,
    }) => {
      const { row, sheet, use } = await pasteKey(page, `&services=none&tried=${tried}`);
      await use.click();
      await expect(sheet.getByRole("alert")).toHaveText(line);
      await expect(sheet.getByRole("heading", { name: "Dictation · OpenAI" })).toBeFocused();
      await sheet.getByRole("button", { name: "Done" }).click();
      await expect(sheet).toHaveCount(0);
      await expect(row).toHaveAccessibleName("Transcribe with OpenAI");
      await expect(row).toBeFocused();
    });

  test("#5131: while a key is tried it can't be sent twice, and leaving the sheet lets it go", async ({
    page,
  }) => {
    const tries = () =>
      page.evaluate(
        () =>
          (window as unknown as { clawtrateSpeech: { keyTries: { asked: number; letGo: number } } })
            .clawtrateSpeech.keyTries,
      );
    const { row, sheet, field, use } = await pasteKey(page, "&services=none&tried=late");
    await use.click();
    await expect(use).toBeDisabled();
    await expect(use).toHaveAttribute("aria-busy", "true");
    await expect(field).toHaveAttribute("placeholder", "Trying the key…");
    await expect(field).toBeFocused();
    await page.keyboard.press("Enter");
    expect(await tries()).toEqual({ asked: 1, letGo: 0 });
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    expect(await tries()).toEqual({ asked: 1, letGo: 1 });
    await expect(row).toHaveAccessibleName("Transcribe with On this Mac");
    // Back lets one go too, and the next is a new one.
    await row.click();
    await sheet.getByRole("button", { name: "OpenAI" }).click();
    await field.fill("made-up-key-0123456789");
    await use.click();
    await sheet.getByRole("button", { name: "Back" }).click();
    expect(await tries()).toEqual({ asked: 2, letGo: 2 });
    await sheet.getByRole("button", { name: "OpenAI" }).click();
    await field.fill("made-up-key-0123456789");
    await use.click();
    await page.evaluate(() =>
      (window as unknown as { clawtrateSpeech: { answerKey(): void } }).clawtrateSpeech.answerKey(),
    );
    await expect(sheet).toHaveCount(0);
    await expect(row).toHaveAccessibleName("Transcribe with OpenAI");
  });

  test("#5131: with a key kept already, a new one is said to be tried, not saved, and after a refusal the earlier one is still there and never used in its place", async ({
    page,
  }) => {
    const answerKey = () =>
      page.evaluate(() =>
        (
          window as unknown as { clawtrateSpeech: { answerKey(): void } }
        ).clawtrateSpeech.answerKey(),
      );
    const late = await pasteKey(page, "&services=openai&tried=late");
    await late.use.click();
    await expect(late.field).toHaveAttribute("placeholder", "Trying the key…");
    await expect(late.sheet.getByRole("status")).toHaveText("Trying the key…");
    await expect(late.sheet.getByText(TRIES)).toBeVisible();
    await answerKey();
    await expect(late.sheet).toHaveCount(0);

    const { sheet, field, use } = await pasteKey(page, "&services=openai&tried=refused");
    await use.click();
    await expect(sheet.getByRole("alert")).toHaveText("OpenAI refused the key. Paste another one.");
    await expect(sheet.getByRole("status")).toBeEmpty();
    await expect(field).toHaveAttribute("placeholder", "Saved. Paste another to replace it.");
    await expect(use).toBeDisabled();
    // An emptied field is no way back to the key kept before.
    await field.fill("another-made-up-key-0123456789");
    await expect(use).toBeEnabled();
    await field.fill("");
    await expect(use).toBeDisabled();
    // It is kept all the same, and offered when the sheet is opened anew.
    await sheet.getByRole("button", { name: "Back" }).click();
    await sheet.getByRole("button", { name: "OpenAI" }).click();
    await expect(field).toHaveAttribute("placeholder", "Saved. Paste another to replace it.");
    await expect(use).toBeEnabled();
  });

  test("#7442: an unreadable saved key prompts for a replacement even after clearing the field", async ({
    page,
  }) => {
    const settings = await openVoice(page, "on", "dark", "&services=openai&tried=unread");
    await settings.getByTestId("voice-transcribe").click();
    const sheet = page.getByTestId("speech-sheet");
    await sheet.getByRole("button", { name: "OpenAI" }).click();
    const field = sheet.getByLabel("OpenAI API key");
    const use = sheet.getByRole("button", { name: "Use OpenAI" });
    await use.click();
    await expect(sheet.getByRole("alert")).toHaveText(
      "Couldn’t read the saved key on this Mac. Paste a new API key.",
    );
    await expect(field).toHaveAttribute("placeholder", "Paste the key");
    await field.fill("partial");
    await field.fill("");
    await expect(field).toHaveAttribute("placeholder", "Paste the key");
    await field.fill("made-up-key-0123456789");
    await use.click();
    await expect(sheet).toHaveCount(0);
  });

  test("#5131: a key kept already isn't tried, and the sheet doesn't say it would be", async ({
    page,
  }) => {
    const settings = await openVoice(page, "on", "dark", "&services=openai&tried=refused");
    await settings.getByTestId("voice-transcribe").click();
    const sheet = page.getByTestId("speech-sheet");
    await sheet.getByRole("button", { name: "OpenAI" }).click();
    await expect(sheet.getByText(TRIES)).toBeHidden();
    await sheet.getByRole("button", { name: "Use OpenAI" }).click();
    await expect(sheet).toHaveCount(0);
  });

  test("#4658: Off hides Dictate's rows, and Disconnect goes back to this Mac", async ({
    page,
  }) => {
    const settings = await openVoice(page, "on", "dark", "&languages=several&services=elevenlabs");
    const row = settings.getByTestId("voice-transcribe");
    const sheet = page.getByTestId("speech-sheet");
    await row.click();
    await sheet.getByRole("button", { name: "Off" }).click();
    await expect(row).toHaveAccessibleName("Transcribe with Off");
    await expect(settings.getByRole("switch", { name: "Show microphone" })).toHaveCount(0);
    await expect(field(settings, "Language")).toHaveCount(0);
    await settings.getByTestId("voice-own-api").click();
    await sheet.getByRole("button", { name: "Disconnect all speech APIs" }).click();
    const asked = page.getByTestId("confirm");
    await expect(asked).toContainText(
      "This removes the keys from this Mac. Dictation goes back to “On this Mac”.",
    );
    await asked.getByRole("button", { name: "Disconnect" }).click();
    await expect(row).toHaveAccessibleName("Transcribe with On this Mac");
    await settings.getByTestId("voice-own-api").click();
    await expect(sheet.getByRole("button", { name: "Disconnect all speech APIs" })).toHaveCount(0);
  });

  test("#4658: where calls are offered the Language row stays with Dictation Off, and says whose language it is", async ({
    page,
  }) => {
    const settings = await openVoice(
      page,
      "on",
      "dark",
      `${CALLS}&languages=several&services=openai`,
    );
    const language = field(settings, "Language");
    const row = settings.locator(".sp-row", { has: page.getByTestId("voice-language") });
    await expect(language).toHaveAccessibleName("Language: This Mac’s language");
    await expect(row).toContainText("For calls. OpenAI detects the language you dictate in.");
    await pickFrom(language, "Deutsch");
    await expect(row).toContainText("For Dictate and calls.");
    await settings.getByTestId("voice-transcribe").click();
    await page.getByTestId("speech-sheet").getByRole("button", { name: "Off" }).click();
    await expect(settings.getByRole("switch", { name: "Show microphone" })).toHaveCount(0);
    await expect(row).toContainText("For calls.");
    await expect(language).toHaveAccessibleName("Language: Deutsch");
  });

  test("#4658: where no key can be kept, no service is offered", async ({ page }) => {
    const settings = await openVoice(page, "on", "dark", "&services=unoffered");
    await expect(settings.getByTestId("voice-own-api")).toHaveCount(0);
    await settings.getByTestId("voice-transcribe").click();
    const sheet = page.getByTestId("speech-sheet");
    await expect(sheet.locator("button.sp-row")).toHaveText(["On this Mac", "Off"]);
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
      await expect(field(settingsPage(page), "Language")).toBeFocused();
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
    const voice = field(shown, "Voice");
    const speed = field(shown, "Speed");
    await lists(voice, ["System voice", "Ava", "Samantha", "Tom", "Zoe"]);
    await expect(voice).toHaveAccessibleName("Voice: System voice");
    await expect(speed).toHaveAccessibleName("Speed: 1×");
    await pickFrom(voice, "Samantha");
    await pickFrom(speed, "1.15×");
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
    await expect(voice).toHaveAccessibleName("Voice: Samantha");
    await expect(speed).toHaveAccessibleName("Speed: 1.15×");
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
    const voice = field(settings, "Voice");
    await expect(voice).toHaveAccessibleName("Voice: Nora (not on this Mac)");
    await openVoice(page, "off", "dark", `${CALLS}&voices=unread`);
    await expect(settings.getByRole("alert")).toHaveText(
      "Couldn’t read this Mac’s voices. Replies use the system voice.",
    );
    await expect(voice).toHaveAccessibleName("Voice: System voice");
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

  test("#5506: in a very short window Where speech goes scrolls to its Done", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 260 });
    const settings = await openVoice(page, "off", "dark", CALLS);
    await settings.getByRole("button", { name: "Where speech goes" }).click();
    const done = page
      .getByRole("dialog", { name: "Where speech goes" })
      .getByRole("button", { name: "Done", exact: true });
    await done.scrollIntoViewIfNeeded();
    await expect(done).toBeInViewport({ ratio: 1 });
  });

  test("#5506: Done closes Where speech goes too, and gives focus back", async ({ page }) => {
    const settings = await openVoice(page, "off", "dark", CALLS);
    const row = settings.getByRole("button", { name: "Where speech goes" });
    await row.click();
    const sheet = page.getByRole("dialog", { name: "Where speech goes" });
    await sheet.getByRole("button", { name: "Done", exact: true }).click();
    await expect(sheet).toHaveCount(0);
    await expect(row).toBeFocused();
  });

  test("#4658: where the engine offers no calls the page is about dictation alone, also on a Mac that could hold one", async ({
    page,
  }) => {
    const settings = await openVoice(page, "off", "dark", `${CALLS}&calls=none&languages=several`);
    const shown = settings.getByTestId("voice-page");
    await expect(field(shown, "Language")).toBeVisible();
    await expect(field(shown, "Voice")).toHaveCount(0);
    await expect(field(shown, "Speed")).toHaveCount(0);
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

for (const size of [WIDE, PHONE])
  for (const theme of THEMES)
    test.describe(`The way to a speech service's key, ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));

      test(`#5132: the line stands at the end of the chat that asked, its button opens that service's own page and nothing more, and Close takes it away, ${size.name}, ${theme}`, async ({
        page,
      }) => {
        await openFixture(
          page,
          `scene=main&${OTTO_DISK}&panel=closed&speech=words&speechchoice=on&services=none&asks=openai`,
          theme,
        );
        const line = page.getByTestId("voice-key-line");
        await expect(line.getByRole("status")).toHaveText(
          "In Voice settings, paste your OpenAI API key and press Use OpenAI.",
        );
        await line.scrollIntoViewIfNeeded();
        await settle(page);
        if (theme === "dark") await picture(page, `voice-key-line-${size.name}.png`);
        else await pictureOnly(page).toHaveScreenshot(`voice-key-line-${theme}-${size.name}.png`);

        const onAsked = () =>
          page.evaluate(
            () =>
              (window as unknown as { clawtrateSpeech: { onAsked: (number | null)[] } })
                .clawtrateSpeech.onAsked,
          );
        const open = line.getByRole("button", { name: "Open Voice settings" });
        await open.click();
        const sheet = page.getByTestId("speech-sheet");
        await expect(
          sheet.getByRole("heading", { name: "Use OpenAI for dictation?" }),
        ).toBeVisible();
        await expect(sheet.getByLabel("OpenAI API key")).toHaveValue("");
        expect((await onAsked()).at(-1)).toBe(1);
        // Left with no key: Settings is at its Voice page, and the chat still has the line.
        await page.keyboard.press("Escape");
        await expect(sheet).toHaveCount(0);
        await expect.poll(async () => (await onAsked()).at(-1)).toBeNull();
        await expect(page.getByTestId("voice-transcribe")).toHaveAccessibleName(
          "Transcribe with On this Mac",
        );
        await escapeSettings(page);
        // A key saved while it stands there: the line says what is left to do.
        await expect(page.getByRole("region", { name: "Speech key" })).toBeVisible();
        await page.evaluate(() =>
          (window as unknown as { clawtrateSpeech: { saveKey(): void } }).clawtrateSpeech.saveKey(),
        );
        await expect(line.getByRole("status")).toHaveText(
          "Your OpenAI key is saved. In Voice settings, press Use OpenAI.",
        );
        await line.getByRole("button", { name: "Close" }).click();
        await expect(line).toHaveCount(0);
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
        await field(settings, "Language").click();
        await picture(page, `settings-page-voice-languages-${theme}-${size.name}.png`);
        await page.keyboard.press("Escape");
        // Pictures to look at: the tests above compare their words.
        const language = field(settings, "Language");
        await pickFrom(language, "Deutsch");
        await language.blur();
        await pictureOnly(page).toHaveScreenshot(
          `settings-page-voice-chosen-${theme}-${size.name}.png`,
        );
        const serviced = await openVoice(page, "on", theme, "&languages=several&services=openai");
        await serviced.getByRole("heading", { name: "Dictation" }).scrollIntoViewIfNeeded();
        await picture(page, `settings-page-voice-service-${theme}-${size.name}.png`);
        const sheet = page.getByTestId("speech-sheet");
        await serviced.getByTestId("voice-transcribe").click();
        await picture(page, `settings-page-voice-list-${theme}-${size.name}.png`);
        await sheet.getByRole("button", { name: "ElevenLabs" }).click();
        await picture(page, `settings-page-voice-consent-${theme}-${size.name}.png`);
        await page.keyboard.press("Escape");
        await serviced.getByTestId("voice-own-api").click();
        await picture(page, `settings-page-voice-own-${theme}-${size.name}.png`);
        await openVoice(page, "on", theme, "&languages=several&services=none&tried=refused");
        await serviced.getByTestId("voice-transcribe").click();
        await sheet.getByRole("button", { name: "OpenAI" }).click();
        await sheet.getByLabel("OpenAI API key").fill("made-up-key-0123456789");
        await sheet.getByRole("button", { name: "Use OpenAI" }).click();
        await expect(sheet.getByRole("alert")).toBeVisible();
        await picture(page, `settings-page-voice-refused-${theme}-${size.name}.png`);
        // With a key kept before: the tests above compare its words.
        await openVoice(page, "on", theme, "&languages=several&services=openai&tried=late");
        await serviced.getByTestId("voice-transcribe").click();
        await sheet.getByRole("button", { name: "OpenAI" }).click();
        await sheet.getByLabel("OpenAI API key").fill("made-up-key-0123456789");
        await sheet.getByRole("button", { name: "Use OpenAI" }).click();
        await pictureOnly(page).toHaveScreenshot(
          `settings-page-voice-trying-${theme}-${size.name}.png`,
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
