import { expect, type Page } from "@playwright/test";
import { pickFrom } from "../e2e/pick-from.ts";
import type { DesktopHostApi } from "../apps/desktop/src/preload/index.ts";

export async function openBot(page: Page) {
  await page.evaluate(async () => {
    const host = (window as unknown as { clawtrateHost: DesktopHostApi }).clawtrateHost;
    const { gatewayId, target } = (await host.hello()).state.connection;
    await host.send({
      type: "createBot",
      name: "Fern",
      avatar: null,
      account: null,
      provider: "codex",
      model: "gpt-5",
      effort: null,
      job: "Checks drafts.",
      stamp: { gatewayId, target },
    });
  });
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Fern(,|$)/ })
    .click();
}

/** Dictate kept On by an earlier launch: this one offers it with no visit to Settings. */
export async function checkKeptDictate(page: Page) {
  await openBot(page);
  await expect(page.getByTestId("dictate")).toBeVisible();
}

/**
 * Only for a setup sandbox started with the in-memory helper. Never ask for system access. Each
 * press checks the stand-in first, which answers that this Mac can dictate.
 */
export async function checkDictate(page: Page) {
  await openBot(page);
  const field = page.getByTestId("composer-input");
  const mic = page.getByTestId("dictate");
  const words = page.getByTestId("dictation-words");
  const line = page.getByTestId("dictation-line");
  // Off until the person turns it on in Settings, and the press of the switch must be theirs.
  await expect(mic).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+,");
  const choice = page.getByRole("switch", { name: "Show microphone", exact: true });
  await page.getByRole("button", { name: "Voice", exact: true }).click();
  await choice.evaluate((button) => (button as HTMLButtonElement).click());
  await expect(choice).toHaveAttribute("aria-checked", "false");
  await choice.click();
  await expect(choice).toHaveAttribute("aria-checked", "true");
  // A chosen language that is gone by the press: it is named, and the line leads to the choice.
  const language = page.getByRole("button", { name: /^Language: / });
  await pickFrom(language, "Deutsch");
  await expect(language).toHaveAccessibleName("Language: Deutsch");
  await page.keyboard.press("Escape");
  await mic.click();
  await expect(line).toContainText(
    "This Mac can’t recognize German (Germany). Choose another language.",
  );
  await line.getByRole("button", { name: "Change language" }).click();
  await expect(language).toBeFocused();
  await pickFrom(language, "This Mac’s language");
  await expect(language).toHaveAccessibleName("Language: This Mac’s language");
  await page.keyboard.press("Escape");
  await expect(mic).toBeVisible();
  await expect(page.getByTestId("composer").getByTestId("call")).toHaveCount(0);
  // A programmatic click must not consume even the first answer.
  await mic.evaluate((button) => (button as HTMLButtonElement).click());
  await expect(line).toContainText("The microphone didn’t start.");
  await mic.click();
  await expect(line).toContainText("Clawtrate can’t use speech recognition.");
  await expect(line.getByRole("button")).toBeVisible();
  // Bad output, then a crash. Both keep the words received just before the failure.
  for (let press = 0; press < 2; press++) {
    await field.fill("");
    await mic.click();
    await expect(field).toHaveValue("A draft");
    await expect(line).toContainText("Speech recognition ran into a problem.");
  }
  await field.fill("");
  await mic.press("Enter");
  await expect(words).toHaveText("A draft");
  // Chromium also calls a covered Mac window hidden.
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    Reflect.deleteProperty(document, "visibilityState");
  });
  await expect(words).toBeVisible();
  await page.getByTestId("dictation-done").click();
  await expect(field).toHaveValue("A draft.");
  await mic.click();
  await expect(words).toHaveText("A draft");
  await page.keyboard.press("Escape");
  await expect(field).toHaveValue("A draft.");
  await mic.click();
  await expect(words).toHaveText("A draft");
  // Quit with the last listening still open.
}
