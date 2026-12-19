import { test } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

test.use(contextFor(SIZES.find((size) => size.name === "1440")!));

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "platform", { value: "Win32" }));
  await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`);
});

test("#312: Ctrl+Tab and Ctrl+Shift+Tab switch bots without completing a command or mention", async ({
  page,
}) => {
  const field = page.getByTestId("composer-input");
  const selected = page.getByRole("option", { selected: true });
  const bot = page.locator(".title-pill-name");

  await field.pressSequentially("/sta");
  await expect(selected).toContainText("/status");
  await field.press("Control+Tab");
  await expect(bot).toHaveText("Juniper");
  await expect(field).toHaveValue("");

  await field.pressSequentially("Ask @marl");
  await expect(selected).toContainText("@Marlow");
  await field.press("Control+Shift+Tab");
  await expect(bot).toHaveText("Otto");
  await expect(field).toHaveValue("/sta");
  await expect(page.getByTestId("token-chip")).toHaveCount(0);

  await field.press("Control+Tab");
  await expect(bot).toHaveText("Juniper");
  await expect(field).toHaveValue("Ask @marl");
});

test("#312: Tab accepts the highlighted command and mention while Shift+Tab moves focus back", async ({
  page,
}) => {
  const field = page.getByTestId("composer-input");
  const selected = page.getByRole("option", { selected: true });
  await field.pressSequentially("/");
  await expect(selected).toBeVisible();
  await field.press("ArrowUp");
  await expect(selected).toContainText("/compact");
  await field.press("Tab");
  await expect(page.getByTestId("token-chip")).toContainText("/compact");
  await expect(field).toHaveValue("");
  await expect(field).toBeFocused();

  await field.pressSequentially("Ask @marl");
  await expect(selected).toContainText("@Marlow");
  await field.press("Tab");
  await expect(field).toHaveValue("Ask @Marlow ");
  await expect(field).toBeFocused();

  await field.pressSequentially("and @jun");
  await expect(selected).toContainText("@Juniper");
  await field.press("Shift+Tab");
  await expect(page.getByRole("button", { name: "Attach files", exact: true })).toBeFocused();
  await expect(field).toHaveValue("Ask @Marlow and @jun");
});

test("#312: AltGr, extra modifiers and input methods keep Tab out of both the picker and bot shortcuts", async ({
  page,
}) => {
  const field = page.getByTestId("composer-input");
  await field.pressSequentially("/sta");
  const selected = page.getByRole("option", { selected: true });
  await expect(selected).toContainText("/status");

  // Dispatch keydowns to include AltGraph and composition flags without OS focus changes.
  const taken = await field.evaluate((input) => {
    const cancelled = [];
    for (const ctrlKey of [false, true]) {
      for (const flags of [
        { altKey: true },
        { metaKey: true },
        { modifierAltGraph: true },
        { isComposing: true },
        { keyCode: 229 },
      ]) {
        const key = new KeyboardEvent("keydown", {
          key: "Tab",
          bubbles: true,
          cancelable: true,
          ctrlKey,
          ...flags,
        });
        if (!input.dispatchEvent(key)) cancelled.push({ ctrlKey, ...flags });
      }
    }
    return cancelled;
  });
  expect(taken).toEqual([]);
  await expect(page.locator(".title-pill-name")).toHaveText("Otto");
  await expect(field).toHaveValue("/sta");
  await expect(selected).toContainText("/status");
});
