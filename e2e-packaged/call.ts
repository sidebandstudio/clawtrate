import { expect, type Page } from "@playwright/test";
import { openBot } from "./dictate.ts";

const callButton = (page: Page) => page.getByTestId("composer").getByTestId("call");
const offered = (page: Page) =>
  page.evaluate(() => "call" in (window as unknown as { clawtrateHost: object }).clawtrateHost);

/** A launch while calls are off, or with no speech helper: nothing of a call on any screen. */
export async function checkNoCall(page: Page) {
  await openBot(page);
  await expect(page.getByTestId("composer-input")).toBeVisible();
  await expect(callButton(page)).toHaveCount(0);
  expect(await offered(page)).toBe(false);
}

/**
 * Only for a setup sandbox started with the in-memory helper, with no other switch, in a build with
 * calls (`CALLS`): Call comes once the launch's check has passed.
 */
export async function checkCall(page: Page) {
  await openBot(page);
  const call = callButton(page);
  const strip = page.getByTestId("call-strip");
  const line = page.getByTestId("call-line");
  expect(await offered(page)).toBe(true);
  await expect(call).toBeVisible();
  // Dictate keeps its own switch.
  await expect(page.getByTestId("dictate")).toHaveCount(0);
  // A scripted click opens nothing.
  await call.evaluate((button) => (button as HTMLButtonElement).click());
  await expect(line).toHaveText("Call ended. The microphone didn’t start.");
  await call.click();
  await expect(strip).toHaveAttribute("data-phase", "listening");
  await expect(page.getByTestId("call-hears")).toHaveText("Mic on · only Fern hears you");
  await strip.getByRole("button", { name: "Transcript" }).click();
  await expect(page.getByTestId("call-hearing")).toContainText("A question");
  // Unmute brings the microphone back in the same call.
  const mute = strip.getByRole("button", { name: "Mute" });
  await mute.click();
  await expect(strip).toHaveAttribute("data-muted", "true");
  await mute.click();
  await expect(page.getByTestId("call-hearing")).toContainText("A question");
  await strip.getByRole("button", { name: "Hang up" }).click();
  await expect(line).toHaveText("Call ended. The microphone is off.");
  await page.getByTestId("call-row").getByRole("button", { expanded: false }).click();
  await page.getByTestId("call-again").press("Enter");
  await expect(strip).toHaveAttribute("data-phase", "listening");
  // Quit with this call still on.
}
