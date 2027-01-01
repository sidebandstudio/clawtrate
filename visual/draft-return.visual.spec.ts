import { test } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, reloadFixture, SIZES } from "./fixture.ts";

test.use(contextFor(SIZES.find((size) => size.name === "1440")!));

test("#8165: Draft and selection return after restart, crash and refusal", async ({ page }) => {
  await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed&draftReturn=on`);
  const box = page.getByTestId("composer-input");
  const text = "مرحبا بالعالم";
  const read = () =>
    box.evaluate((field: HTMLTextAreaElement) => [
      field.value,
      field.selectionStart,
      field.selectionEnd,
      field.selectionDirection,
      document.activeElement === field,
    ]);
  await box.fill(text);
  await box.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(1, 8, "backward"));
  const saved = () =>
    page.evaluate(
      () => JSON.parse(sessionStorage.getItem("draft-place") ?? "null") as { end: number } | null,
    );
  await expect.poll(saved).toMatchObject({ start: 1, end: 8, direction: "backward", typing: true });
  expect(JSON.stringify(await saved())).not.toContain(text);
  // Reload with a different default chat and only the saved draft and note.
  await page.evaluate(() =>
    history.replaceState(
      null,
      "",
      "?scene=composer&bot=otto&task=agent:otto:backup-check&panel=closed&draftReturn=on&updates=ready&restart=busy",
    ),
  );
  await reloadFixture(page);
  await expect.poll(read).toEqual([text, 1, 8, "backward", true]);
  await expect.poll(saved).toBeNull();
  await page.keyboard.press("ArrowLeft");
  const caret = await read();
  await expect.poll(saved).toMatchObject({ start: caret[1], end: caret[2] });
  await reloadFixture(page);
  await expect.poll(read).toEqual(caret);
  // Refusing a quit leaves this very page alive. Returning from Settings must preserve the range.
  await box.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(2, 7, "forward"));
  await page.getByRole("button", { name: /^Restart to Update/ }).click();
  await page.locator(":popover-open").getByRole("button", { name: "Restart", exact: true }).click();
  await expect(page.getByTestId("settings")).toContainText("Another update action is in progress.");
  await expect(page.getByTestId("settings").locator("#b-section-title")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect.poll(read).toEqual([text, 2, 7, "forward", true]);
  await expect.poll(saved).toBeNull();
});
