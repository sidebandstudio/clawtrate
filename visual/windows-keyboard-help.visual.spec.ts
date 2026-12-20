import { test, type Locator } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, pictureOnly, SIZES } from "./fixture.ts";

const wide = SIZES.find((size) => size.name === "1440")!;

const keysFor = (sheet: Locator, action: string) =>
  sheet.locator("dl > div").filter({ hasText: action }).locator("kbd");

async function checkLayout(sheet: Locator) {
  await expect(sheet).toBeInViewport({ ratio: 1 });
  const clipped = await sheet.evaluate((root) =>
    [root, ...Array.from(root.querySelectorAll("dt, dd"))]
      .filter((box) => box.scrollWidth > box.clientWidth + 1)
      .map((box) => box.textContent),
  );
  expect(clipped).toEqual([]);
  await sheet.press("End");
  await expect(sheet.getByText("Show these shortcuts")).toBeInViewport({ ratio: 1 });
}

for (const platform of ["Win32", "MacIntel"] as const) {
  const mac = platform === "MacIntel";
  const command = mac ? "Meta" : "Control";
  const help = `${command}+Slash`;
  const newBot = mac ? "⌘N" : "Ctrl+N";
  const desktopTask = mac ? "⌘T" : "Ctrl+T";
  const browserTask = mac ? "⌥T" : "Alt+T";

  test.describe(platform, () => {
    test.use(contextFor(wide));

    test.beforeEach(async ({ page }) => {
      await page.addInitScript((value) => {
        Object.defineProperty(navigator, "platform", { value });
      }, platform);
    });

    test("#312: desktop help names the local keys for sending, switching bots and retracing visits", async ({
      page,
    }) => {
      await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed&engine=on`);
      const field = page.getByTestId("composer-input");
      await field.press(help);
      const sheet = page.getByRole("dialog", { name: "Keyboard shortcuts" });
      await expect(sheet).toBeFocused();
      await expect(sheet).not.toContainText(mac ? /Ctrl\+|Alt\+/ : /[⌘⌥⌃⇧↵]/);
      for (const [action, keys] of [
        ["Send, steer, queue or hold", mac ? "↵" : "Enter"],
        ["New line", mac ? "⇧↵" : "Shift+Enter"],
        ["Queue after this turn", mac ? "⌥↵" : "Alt+Enter"],
        ["Start as new task", mac ? "⇧⌘↵" : "Ctrl+Shift+Enter"],
        ["Send from anywhere", mac ? "⌘↵" : "Ctrl+Enter"],
        ["Switch bots", mac ? "⌥↑ ⌥↓" : "Alt+Up Alt+Down"],
        ["Next bot", mac ? "⌃Tab" : "Ctrl+Tab"],
        ["Previous bot", mac ? "⇧⌃Tab" : "Ctrl+Shift+Tab"],
        ["Back and forward", mac ? "⌘[ ⌘]" : "Alt+Left Alt+Right"],
        ["New task for the open bot", desktopTask],
        ["New bot", newBot],
        ["Show these shortcuts", mac ? "⌘/" : "Ctrl+/"],
      ] as const) {
        await expect(keysFor(sheet, action)).toHaveText(keys);
      }
      await pictureOnly(page).toHaveScreenshot(`keyboard-help-${platform}-dark-1440.png`);
      await checkLayout(sheet);
      await page.keyboard.press("Escape");
      await expect(field).toBeFocused();

      const bot = page.locator(".title-pill-name");
      await page.keyboard.press("Control+Tab");
      await expect(bot).toHaveText("Juniper");
      await page.keyboard.press(mac ? "Meta+BracketLeft" : "Alt+ArrowLeft");
      await expect(bot).toHaveText("Otto");
      await page.keyboard.press(mac ? "Meta+BracketRight" : "Alt+ArrowRight");
      await expect(bot).toHaveText("Juniper");
      await page.keyboard.press("Control+Shift+Tab");
      await expect(bot).toHaveText("Otto");
    });

    test("#312: narrow browser help keeps each description under its keys and scrolls to the last row", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 240, height: 420 });
      await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`);
      const field = page.getByTestId("composer-input");
      await field.press(help);
      const sheet = page.getByRole("dialog", { name: "Keyboard shortcuts" });
      await expect(sheet).toBeFocused();
      await expect(keysFor(sheet, "New task for the open bot")).toHaveText(browserTask);
      const stacked = await sheet.locator("dt").evaluateAll((terms) =>
        terms.every((term) => {
          const keys = term.getBoundingClientRect();
          const action = term.nextElementSibling!.getBoundingClientRect();
          return action.top >= keys.bottom && action.left === keys.left;
        }),
      );
      expect(stacked).toBe(true);
      await pictureOnly(page).toHaveScreenshot(`keyboard-help-${platform}-dark-narrow.png`);
      await checkLayout(sheet);
      await page.keyboard.press(help);
      await expect(sheet).toHaveCount(0);
      await expect(field).toBeFocused();
    });

    for (const host of ["desktop", "browser"]) {
      test(`#312: ${host} sidebar hints open New bot and start a task with the sidebar folded`, async ({
        page,
      }) => {
        const desktop = host === "desktop";
        await openFixture(
          page,
          `scene=rail-write&${OTTO_DISK}&panel=closed${desktop ? "&engine=on" : ""}`,
        );
        await expect(page.getByTestId("plus")).toHaveAttribute("title", `Add a bot (${newBot})`);
        await page.keyboard.press(`${command}+n`);
        await expect(page.getByTestId("new-bot")).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(page.getByTestId("new-bot")).toHaveCount(0);

        await page.keyboard.press(`${command}+b`);
        const task = page.getByRole("button", { name: "New task", exact: true });
        await expect(task).toHaveAttribute(
          "title",
          `New task for Otto (${desktop ? desktopTask : browserTask})`,
        );
        await page.keyboard.press(desktop ? `${command}+KeyT` : "Alt+KeyT");
        await expect(page.locator(".title-pill-task")).toHaveText("New task");
        await expect(page.getByTestId("composer-input")).toBeFocused();
      });
    }
  });
}
