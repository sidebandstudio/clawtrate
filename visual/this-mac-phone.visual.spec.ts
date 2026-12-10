// Connect a phone on this Mac's own engine, over the same Wi-Fi, each panel dark and light at 1440
// and at phone width: the Wi-Fi as panel 4, Turning on…, the code for the Wi-Fi, the code expired,
// the phone that joined (panel 2) and Remove's question, Sharing with the Wi-Fi's line, and Turn off
// sharing's question; and each failure dark at 1440. The host is the desktop app as this Mac's
// engine's owner (`?wifi=`, the fixture's `phone-wifi.ts`); every address, code and pin is made up.
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  hold,
  openFixture,
  OTTO_DISK,
  picture,
  release,
  SIZES,
  THEMES,
  type Theme,
} from "./fixture.ts";

async function computer(page: Page, wifi: string, theme: Theme) {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed&wifi=${wifi}`, theme);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings).toBeVisible();
  await settings
    .getByRole("button", { name: /^Computer/ })
    .first()
    .click();
  return settings;
}

/** Make a code in Settings › Computer: the sheet it opens. */
async function sheet(page: Page, wifi: string, theme: Theme) {
  const settings = await computer(page, wifi, theme);
  await settings.getByTestId("this-mac-phone").getByRole("button", { name: "Make a code" }).click();
  const shown = page.getByTestId("this-mac-phone-sheet");
  await expect(shown.getByRole("heading", { name: "Connect a phone" })).toBeVisible();
  return shown;
}

const LEADS = /^It leads to homelab on your Wi-Fi\. Expires at .+\.$/;

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
  for (const theme of THEMES) {
    const name = (scene: string) => `this-mac-phone-${scene}-${theme}-${size.name}.png`;
    test.describe(`A phone on the same Wi-Fi, ${theme}, at ${size.name}`, () => {
      test.use(contextFor(size, theme));

      test("panel 4: the same Wi-Fi, its line, Turn on and its i", async ({ page }) => {
        const shown = await sheet(page, "off", theme);
        await expect(shown.getByText("A phone needs a way to reach this Mac.")).toBeVisible();
        const row = shown.getByTestId("wifi-row");
        await expect(row.getByText("On the same Wi-Fi", { exact: true })).toBeVisible();
        await expect(
          row.getByText("Your phone connects when it's on the same Wi-Fi as this Mac."),
        ).toBeVisible();
        await expect(row.getByRole("button", { name: "About On the same Wi-Fi" })).toBeVisible();
        await expect(row.getByRole("button", { name: "Turn on" })).toBeVisible();
        await picture(page, name("wifi"));
      });

      test("Turning on… on the row's button while it turns on", async ({ page }) => {
        const shown = await sheet(page, "off", theme);
        await hold(page);
        await shown.getByRole("button", { name: "Turn on" }).click();
        await expect(shown.getByRole("button", { name: "Turning on…" })).toBeVisible();
        await picture(page, name("turning-on"));
        await release(page);
        await expect(shown.getByTestId("phone-leads")).toHaveText(LEADS);
      });

      test("panel 1: the code for the Wi-Fi, where it leads and when it ends", async ({ page }) => {
        const shown = await sheet(page, "off", theme);
        await shown.getByRole("button", { name: "Turn on" }).click();
        await expect(shown.getByText("Scan this with Clawtrate on your iPhone")).toBeVisible();
        await expect(shown.getByTestId("phone-leads")).toHaveText(LEADS);
        await expect(shown.getByRole("button", { name: "Copy code" })).toBeVisible();
        await expect(shown.getByRole("button", { name: "Make a new code" })).toBeVisible();
        // The pin is in the code alone: never in a word on the sheet.
        await expect(shown).not.toContainText("PICTURESONLY");
        await picture(page, name("wifi-code"));
      });

      test("the code expired, with Make a new code", async ({ page }) => {
        const shown = await sheet(page, "expiring", theme);
        await shown.getByRole("button", { name: "Turn on" }).click();
        await expect(shown.getByText("This code has expired.")).toBeVisible();
        await expect(shown.getByRole("button", { name: "Make a new code" })).toBeVisible();
        await picture(page, name("expired"));
      });

      test("panel 2: the phone joined, by itself, and Remove asks first", async ({ page }) => {
        const shown = await sheet(page, "joined", theme);
        await shown.getByRole("button", { name: "Turn on" }).click();
        await expect(shown.getByText("iPhone is connected")).toBeVisible();
        await expect(
          shown.getByText("It can do everything in Clawtrate on this computer."),
        ).toBeVisible();
        await expect(shown.getByText("If that wasn't your phone, remove it.")).toBeVisible();
        await expect(shown.getByRole("button", { name: "Done" })).toBeVisible();
        await picture(page, name("joined"));
        await shown.getByRole("button", { name: "Remove" }).click();
        const ask = page.getByTestId("phone-remove");
        await expect(ask.getByRole("heading", { name: "Remove iPhone?" })).toBeVisible();
        await expect(
          ask.getByText("It stops working at once and needs a new setup code to connect again."),
        ).toBeVisible();
        await picture(page, name("remove"));
        await ask.getByRole("button", { name: "Remove" }).click();
        await expect(shown).toHaveCount(0);
      });

      test("Sharing: the Wi-Fi as its own line, with Turn off sharing…", async ({ page }) => {
        const settings = await computer(page, "on", theme);
        const card = settings.getByTestId("this-mac-sharing");
        await expect(card.getByText("Reachable on your Wi-Fi")).toBeVisible();
        await expect(card.getByText("Phones on the same Wi-Fi as this Mac.")).toBeVisible();
        await picture(page, name("sharing"));
      });

      test("Turn off sharing asks first, in the table's words, and takes the Wi-Fi down", async ({
        page,
      }) => {
        const settings = await computer(page, "on", theme);
        await settings.getByRole("button", { name: "Turn off sharing…" }).click();
        const ask = page.getByTestId("sharing-off");
        await expect(ask.getByRole("heading", { name: "Turn off sharing?" })).toBeVisible();
        await expect(
          ask.getByText(
            "Every phone and other app is removed, and this Mac can no longer be reached from them. Each needs a new setup code afterwards.",
          ),
        ).toBeVisible();
        await picture(page, name("sharing-off"));
        await ask.getByRole("button", { name: "Turn off sharing" }).click();
        await expect(settings.getByTestId("this-mac-sharing")).toHaveCount(0);
      });
    });
  }

test.describe("A phone on the same Wi-Fi, when it can't turn on", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));
  const failures = [
    [
      "port-taken",
      "Another program on this Mac is using port 4791. Close it, then press Try again.",
    ],
    [
      "no-network",
      "This Mac isn't on a Wi-Fi or local network right now. Join one, then press Try again.",
    ],
    ["failed", "Clawtrate couldn't turn this on. Press Try again."],
  ] as const;
  for (const [wifi, line] of failures)
    test(`${wifi}: its words, with Try again`, async ({ page }) => {
      const shown = await sheet(page, wifi, "dark");
      await shown.getByRole("button", { name: "Turn on" }).click();
      await expect(shown.getByTestId("wifi-problem")).toHaveText(line);
      await expect(shown.getByRole("button", { name: "Try again" })).toBeVisible();
      await picture(page, `this-mac-phone-${wifi}-dark-1440.png`);
    });
});
