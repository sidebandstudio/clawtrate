// Settings › Voice in the fixture mode: the switch that shows Dictate's microphone, on a host where
// Dictate is the person's choice (`speechchoice=`), the voice and speed of a call's replies
// (`callspeech=`), and where speech goes, on the scripted sources. No microphone, recognizer or
// voice is used, and nothing asks the system for anything.
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  escapeSettings,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
  THEMES,
  type Theme,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;

/** Settings, at the Voice page's entry once the list has one, else at General, which holds it. */
async function openVoice(page: Page, choice: string | null, theme: Theme = "dark", more = "") {
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&panel=closed&speech=words${choice ? `&speechchoice=${choice}` : ""}${more}`,
    theme,
  );
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  const own = settings.getByRole("button", { name: "Voice", exact: true });
  await (
    (await own.count()) > 0 ? own : settings.getByRole("button", { name: "General", exact: true })
  ).click();
  return settings;
}

/** A Mac that can hold a call, on the scripted listening and voice. */
const CALLS = "&callspeech=on";

/** What the scripted voice was asked to read. */
const sampled = (page: Page) =>
  page.evaluate(() => {
    const { spoken, stops, speaking } = (
      window as unknown as {
        clawtrateVoice: { spoken: string[]; stops: number; speaking: boolean };
      }
    ).clawtrateVoice;
    return { spoken, stops, speaking };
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
      stops: 1,
      speaking: false,
    });
    expect(await listens(page)).toBe(0);
    // Read again as Settings opens again.
    await escapeSettings(page);
    await page.keyboard.press("ControlOrMeta+,");
    await settings.getByRole("button", { name: "General", exact: true }).click();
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

  test("#4658: a voice this Mac no longer has says so, and voices that can't be read leave the choice as it was", async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem("clawtrate.voice", "Nora"));
    const settings = await openVoice(page, "off", "dark", CALLS);
    const voice = settings.getByRole("combobox", { name: "Voice" });
    await expect(voice.locator("option:checked")).toHaveText("Nora (not on this Mac)");
    await openVoice(page, "off", "dark", `${CALLS}&voices=unread`);
    await expect(settings.getByRole("alert")).toHaveText("This Mac’s voices couldn’t be read.");
    await expect(voice.locator("option:checked")).toHaveText("Nora");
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

  test("#4658: where Dictate is no choice there is no Voice page body", async ({ page }) => {
    const settings = await openVoice(page, null);
    await expect(settings.getByTestId("voice-page")).toHaveCount(0);
  });
});

// Tall enough for the whole page.
for (const size of [{ ...WIDE, height: 1300 }, PHONE])
  for (const theme of THEMES)
    test.describe(`Settings › Voice at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));

      test(`#4658: the page at ${size.name}, ${theme}`, async ({ page }) => {
        const settings = await openVoice(page, "off", theme, CALLS);
        await settings.getByRole("heading", { name: "Dictation" }).scrollIntoViewIfNeeded();
        await picture(page, `settings-page-voice-${theme}-${size.name}.png`);
      });
    });
