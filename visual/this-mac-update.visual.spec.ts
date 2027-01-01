import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, picture, SIZES, THEMES } from "./fixture.ts";

const entry = (page: Page) => page.locator(".update-button:visible");
const panel = (page: Page) => page.locator('[data-testid="this-mac-panel"]:popover-open');
const calls = (page: Page) =>
  page.evaluate(() => (window as { clawtrateThisMacCalls?: number }).clawtrateThisMacCalls ?? 0);

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone))
  for (const theme of THEMES)
    test.describe(`${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test(`#9097: The panel says what is ready, what is new and who it waits for (${theme}, ${size.name})`, async ({
        page,
      }) => {
        await openFixture(page, "scene=main&thisMac=ready&thisMacWork=1", theme);
        await expect(entry(page)).toHaveAccessibleName("Update available");
        await entry(page).click();
        await expect(panel(page)).toBeVisible();
        await expect(panel(page)).toContainText("An update is ready");
        await expect(panel(page)).toContainText("App and engine");
        await expect(panel(page)).toContainText("Clawtrate restarts once Otto and Pip finish.");
        await picture(page, `9097-ready-${theme}-${size.name}.png`);
        await panel(page).getByText("All 6 changes").click();
        await picture(panel(page), `9097-all-changes-${theme}-${size.name}.png`);
      });

      test(`#9097: The panel follows the update and fails plainly (${theme}, ${size.name})`, async ({
        page,
      }) => {
        for (const step of [
          "downloading",
          "waiting",
          "engine",
          "restarting",
          "failed-download",
          "done",
        ]) {
          await openFixture(
            page,
            `scene=main&thisMac=${step}&thisMacWork=1&thisMacEngine=separate`,
            theme,
          );
          await entry(page).click();
          await expect(panel(page)).toBeVisible();
          await picture(page, `9097-${step}-${theme}-${size.name}.png`);
        }
      });
    });

test.describe("1440", () => {
  test.use(contextFor(SIZES.find((size) => size.name === "1440")!));

  test("#9097: Opening the panel, Escape and a press outside start nothing", async ({ page }) => {
    await openFixture(page, "scene=main&thisMac=ready");
    await entry(page).click();
    await expect(panel(page)).toBeVisible();
    // The panel has the keyboard, not its button: the key that opened it can't start the update.
    await expect(panel(page)).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await expect(panel(page)).toHaveCount(0);
    await expect(entry(page)).toBeFocused();
    await entry(page).click();
    await expect(panel(page)).toBeVisible();
    await page.mouse.click(700, 500);
    await expect(panel(page)).toHaveCount(0);
    expect(await calls(page)).toBe(0);
    await expect(entry(page)).toHaveAccessibleName("Update available");
  });

  test("#9097: A second press starts nothing twice", async ({ page }) => {
    await openFixture(page, "scene=main&thisMac=ready&thisMacPace=60000");
    await entry(page).click();
    const go = panel(page).getByRole("button", { name: "Update", exact: true });
    await go.dblclick();
    await expect(panel(page)).toContainText("Downloading the update…");
    await expect(panel(page).getByRole("button", { name: "Update", exact: true })).toHaveCount(0);
    expect(await calls(page)).toBe(1);
    await expect(entry(page)).toHaveAccessibleName("Updating…");
  });

  test("#9097: A bot at work holds the restart until it finishes, or Update now", async ({
    page,
  }) => {
    await openFixture(page, "scene=main&thisMac=ready&thisMacWork=asks&thisMacPace=4000");
    await entry(page).click();
    await expect(panel(page)).toContainText(
      "Clawtrate restarts once Otto and Pip finish. Pip is waiting for your answer.",
    );
    await panel(page).getByRole("button", { name: "Update", exact: true }).click();
    await expect(panel(page)).toContainText("Waiting for Otto and Pip", { timeout: 10_000 });
    await expect(panel(page)).toContainText("Clawtrate restarts as soon as they're done.");
    await panel(page).getByRole("button", { name: "Update now" }).click();
    await expect(panel(page)).toContainText("Restarting Clawtrate…");
  });

  test("#9097: A screen reader hears each step of the update once, never an update available while it runs", async ({
    page,
  }) => {
    await openFixture(page, "scene=main&thisMac=ready&thisMacWork=1&thisMacPace=2000");
    const said = page.getByTestId("update-announcer");
    await expect(said).toHaveText("Update available: Clawtrate 0.2.0");
    await said.evaluate((node) => {
      const log: string[] = [];
      (window as { saidLog?: string[] }).saidLog = log;
      new MutationObserver(() => log.push(node.textContent ?? "")).observe(node, {
        subtree: true,
        childList: true,
        characterData: true,
      });
    });
    await entry(page).click();
    await panel(page).getByRole("button", { name: "Update", exact: true }).click();
    await expect(said).toHaveText("Restarting Clawtrate…", { timeout: 20_000 });
    // Five megabyte counts went by during the download: each step was said once.
    expect(await page.evaluate(() => (window as { saidLog?: string[] }).saidLog)).toEqual([
      "Downloading the update…",
      "Waiting for Otto and Pip",
      "Restarting Clawtrate…",
    ]);
    await page.waitForURL(/thisMac=done/);
    await expect(said).toHaveText("Updated to 0.2.0");
  });

  test("#9097: Not now ends the wait for the bots and starts nothing else", async ({ page }) => {
    await openFixture(page, "scene=main&thisMac=ready&thisMacWork=1&thisMacPace=4000");
    await entry(page).click();
    await panel(page).getByRole("button", { name: "Update", exact: true }).click();
    await expect(panel(page)).toContainText("Waiting for Otto and Pip", { timeout: 10_000 });
    await panel(page).getByRole("button", { name: "Not now" }).click();
    await expect(panel(page)).toContainText("An update is ready");
    await expect(entry(page)).toHaveAccessibleName("Update available");
    expect(await calls(page)).toBe(1);
  });

  test("#9097: Something unsent is asked about before the update starts", async ({ page }) => {
    await openFixture(page, `gateway=on&scene=stopped-not-sent&${OTTO_DISK}&thisMac=ready`);
    await entry(page).click();
    await panel(page).getByRole("button", { name: "Update", exact: true }).click();
    const ask = page.getByRole("alertdialog", { name: "Restart to update?" });
    await expect(ask).toBeVisible();
    await expect(ask).toContainText("hasn't been sent yet");
    await ask.getByRole("button", { name: "Cancel" }).click();
    expect(await calls(page)).toBe(0);
    await entry(page).click();
    await panel(page).getByRole("button", { name: "Update", exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Restart" }).click();
    expect(await calls(page)).toBe(1);
  });

  test("#9097: A failed update says what is as before, and Try again goes on", async ({ page }) => {
    await openFixture(page, "scene=main&thisMac=ready&thisMacFail=download&thisMacPace=1500");
    await entry(page).click();
    await panel(page).getByRole("button", { name: "Update", exact: true }).click();
    await expect(panel(page)).toContainText("Couldn't update");
    await expect(panel(page)).toContainText(
      "Couldn't download the update. Check your internet connection. Clawtrate 0.1.0 still works as before.",
    );
    await expect(entry(page)).toHaveAccessibleName("Couldn't update");
    await panel(page).getByRole("button", { name: "Try again" }).click();
    await expect(panel(page)).toContainText("Restarting Clawtrate…");
    expect(await calls(page)).toBe(2);
  });

  test("#9097: Without room for the update, the panel says how much it needs, and Try again looks again", async ({
    page,
  }) => {
    await openFixture(page, "scene=main&thisMac=failed-room");
    await entry(page).click();
    await expect(panel(page)).toContainText(
      "This update needs 3 GB free on this Mac. Only 1.8 GB is free. Make some room, then try again. Clawtrate 0.1.0 still works as before.",
    );
    await picture(page, "9097-no-room.png");
    await panel(page).getByRole("button", { name: "Try again" }).click();
    expect(await calls(page)).toBe(1);
  });

  test("#9097: After two restarts without the new version, the panel opens the download page", async ({
    page,
  }) => {
    await openFixture(page, "scene=main&thisMac=failed-by-hand");
    await expect(entry(page)).toHaveAccessibleName("Couldn't update");
    await entry(page).click();
    await expect(panel(page)).toContainText(
      "The update didn't go in after two restarts. Clawtrate 0.1.0 still works as before.",
    );
    await expect(panel(page).getByRole("button", { name: "Try again" })).toHaveCount(0);
    await picture(page, "9097-by-hand.png");
    await panel(page).getByRole("button", { name: "Open the download page" }).click();
    expect(
      await page.evaluate(
        () => (window as { clawtrateDownloadPageCalls?: number }).clawtrateDownloadPageCalls,
      ),
    ).toBe(1);
    expect(await calls(page)).toBe(0);
  });

  test("#9097: After the restart the same chat, draft and selection are back, with one quiet line", async ({
    page,
  }) => {
    await openFixture(
      page,
      `scene=composer&${OTTO_DISK}&panel=closed&draftReturn=on&thisMac=ready&thisMacPace=1500`,
    );
    const box = page.getByTestId("composer-input");
    const text = "Compare it with three nearby sales";
    const read = () =>
      box.evaluate((field: HTMLTextAreaElement) => [
        field.value,
        field.selectionStart,
        field.selectionEnd,
        field.selectionDirection,
      ]);
    await box.fill(text);
    await box.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(8, 10, "forward"));
    await entry(page).click();
    await panel(page).getByRole("button", { name: "Update", exact: true }).click();
    await expect(panel(page)).toContainText("Restarting Clawtrate…");
    // The stand-in opens the page again on the new version, as the app does.
    await page.waitForURL(/thisMac=done/);
    await page.locator(".app").waitFor();
    await expect(entry(page)).toHaveAccessibleName("Updated to 0.2.0");
    await expect.poll(read).toEqual([text, 8, 10, "forward"]);
    await entry(page).click();
    await expect(panel(page)).toContainText("Clawtrate is up to date");
    await page.keyboard.press("Escape");
    await expect(entry(page)).toHaveCount(0);
  });

  test("#9097: If the new panel breaks, today's button is in its place and the rest stays", async ({
    page,
  }) => {
    await openFixture(page, "scene=main&thisMac=broken");
    await expect(entry(page)).toHaveAccessibleName("Update available: Clawtrate 0.2.0");
    await expect(page.getByTestId("composer-input")).toBeVisible();
    await entry(page).click();
    const today = page.getByRole("dialog", { name: "Clawtrate 0.2.0" });
    await expect(today.getByRole("button", { name: "Download", exact: true })).toBeVisible();
  });

  test("#9097: Another computer's update is one line with today's way to it", async ({ page }) => {
    await openFixture(page, "scene=main&thisMac=ready&thisMacOthers=1");
    await entry(page).click();
    await expect(panel(page)).toContainText("Studio Mac has an update too.");
    await expect(panel(page).getByRole("button", { name: "Update this Mac" })).toBeVisible();
    await panel(page).getByRole("button", { name: "Open Updates" }).click();
    await expect(page.getByTestId("settings")).toBeVisible();
    expect(await calls(page)).toBe(0);
  });

  test("#9097: The panel fits from 320 to 1200 wide, by keyboard alone and with reduced motion", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (const width of [320, 390, 800, 1200]) {
      await page.setViewportSize({ width, height: 700 });
      await openFixture(page, "scene=main&thisMac=ready&thisMacWork=1");
      await entry(page).focus();
      await page.keyboard.press("Enter");
      await expect(panel(page)).toBeFocused();
      const box = (await panel(page).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      // What's new opens in place, then the one button.
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      await expect(panel(page).getByRole("button", { name: "Update", exact: true })).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(panel(page)).toHaveCount(0);
      expect(await calls(page)).toBe(0);
    }
  });
});
