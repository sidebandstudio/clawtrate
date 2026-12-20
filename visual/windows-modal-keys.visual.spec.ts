import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

test.use(contextFor(SIZES.find((size) => size.name === "1440")!));

const writes = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { clawtrateFixture: { sent: { type: string }[] } }).clawtrateFixture.sent
      .map(({ type }) => type)
      .filter((type) => ["sendMessage", "newTask", "createTask"].includes(type)),
  );

for (const platform of ["Win32", "MacIntel"]) {
  test(`#312: New bot keeps the draft unsent and blocks new tasks on ${platform}`, async ({
    page,
  }) => {
    const mac = platform === "MacIntel";
    const command = mac ? "Meta" : "Control";
    await page.addInitScript((value) => {
      Object.defineProperty(navigator, "platform", { value });
    }, platform);
    await openFixture(page, `scene=rail-write&${OTTO_DISK}&panel=closed&engine=on`);

    const field = page.getByTestId("composer-input");
    const plus = page.getByTestId("plus");
    const dialog = page.getByTestId("new-bot");
    const close = dialog.getByRole("button", { name: "Close", exact: true });
    const draft = "Save this for later";
    await field.fill(draft);
    await plus.click();
    await close.focus();
    await expect(close).toBeFocused();

    await page.keyboard.press(`${command}+KeyT`);
    await expect(close).toBeFocused();
    // Send just the keydown so Enter's native button activation waits for the next press.
    await close.dispatchEvent("keydown", {
      key: "Enter",
      code: "Enter",
      metaKey: mac,
      ctrlKey: !mac,
    });
    await expect(field).toHaveValue(draft);
    expect(await writes(page)).toEqual([]);

    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(plus).toBeFocused();
    await expect(field).toHaveValue(draft);
    await page.keyboard.press(`${command}+Enter`);
    await expect(field).toHaveValue("");
    expect(await writes(page)).toEqual(["sendMessage"]);

    await page.keyboard.press(`${command}+KeyT`);
    await expect(page.locator(".title-pill-task")).toHaveText("New task");
    await expect(field).toBeFocused();
    expect(await writes(page)).toEqual(["sendMessage", "newTask"]);
  });
}
