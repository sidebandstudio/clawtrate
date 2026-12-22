// Settings › Voice in the fixture mode: the switch that shows Dictate's microphone, on a host where
// Dictate is the person's choice (`speechchoice=`), on the scripted speech source. No microphone,
// recognizer or voice is used, and nothing asks the system for anything.
import { test, type Page } from "@playwright/test";
import {
  contextFor,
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
async function openVoice(page: Page, choice: string | null, theme: Theme = "dark") {
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&panel=closed&speech=words${choice ? `&speechchoice=${choice}` : ""}`,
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
    await expect(shown.locator(".sp-group-head h4")).toHaveText(["Dictation"]);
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
        const settings = await openVoice(page, "off", theme);
        await settings.getByRole("heading", { name: "Dictation" }).scrollIntoViewIfNeeded();
        await picture(page, `settings-page-voice-${theme}-${size.name}.png`);
      });
    });
