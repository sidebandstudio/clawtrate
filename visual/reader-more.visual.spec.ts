import { test } from "@playwright/test";
import {
  contextFor,
  expect,
  keepWidth,
  openFixture,
  OTTO_DISK,
  pressFileRow,
  SIZES,
} from "./fixture.ts";

const PHONE = { name: "360", width: 360, height: 740, phone: true };
const DESKTOP = SIZES.find((size) => size.name === "1440")!;

for (const size of [PHONE, DESKTOP]) {
  test.describe(`reader More at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#1530: More stays below the file controls and stays closed after its actions fit", async ({
      page,
    }) => {
      if (size === DESKTOP) await keepWidth(page, "readingWidth", "392");
      await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed`);
      const file = "disk-report.md";
      const row = page
        .getByTestId("bot-file")
        .filter({ has: page.getByText(file, { exact: true }) });
      await pressFileRow(page, row.locator(".bot-file-open"));
      const reader = page.getByTestId("artifact-reader");
      const more = reader.getByRole("button", { name: "More actions" });
      const menu = reader.getByRole("menu", { name: "More actions" });
      const chat = reader.getByRole("button", { name: "Show in chat" });
      await more.press("Enter");
      await expect(menu.getByRole("menuitem").first()).toBeFocused();
      for (const name of ["Show in chat", "Previous file", "Next file"]) {
        await reader.getByRole("button", { name }).click({ trial: true });
      }
      await page.keyboard.press("End");
      await expect(menu.getByRole("menuitem", { name: "Copy text" })).toBeFocused();

      // With the pane filling the window, all actions fit in the row.
      await page.setViewportSize({ width: 620, height: size.height });
      await expect(more).toHaveCount(0);
      await expect(reader.getByRole("button", { name: `Copy the text of ${file}` })).toBeFocused();
      await chat.focus();
      await page.setViewportSize({ width: size.width, height: size.height });
      await expect(more).toHaveAttribute("aria-expanded", "false");
      await expect(chat).toBeFocused();
      await expect(reader).toHaveScreenshot(`reader-more-closed-dark-${size.name}.png`);
    });
  });
}

test.describe("PDF actions at 320", () => {
  test.use(contextFor({ name: "320", width: 320, height: 568, phone: true }));

  test("#1530: choosing Find by keyboard and closing it returns focus to More", async ({
    page,
  }) => {
    await openFixture(page, `scene=artifact-guide&${OTTO_DISK}&panel=closed`);
    const row = page.getByTestId("bot-file").filter({
      has: page.getByText("lake-and-ridge-field-guide.pdf", { exact: true }),
    });
    await pressFileRow(page, row.locator(".bot-file-open"));
    const reader = page.getByTestId("artifact-reader");
    await expect(reader.getByTestId("pdf-viewer")).toBeVisible();
    const more = reader.getByRole("button", { name: "More actions" });
    await more.press("Enter");
    await expect(reader.getByRole("menuitem", { name: "Find in this file" })).toBeFocused();
    await page.keyboard.press("Enter");
    const field = reader.getByRole("textbox", { name: "Find in this file" });
    await expect(field).toBeFocused();
    await field.press("Escape");
    await expect(more).toBeFocused();

    await page.setViewportSize({ width: 360, height: 568 });
    await expect(reader.getByRole("button", { name: "Find in this file" })).toBeFocused();
    await page.setViewportSize({ width: 320, height: 568 });
    await expect(more).toBeFocused();
    await expect(more).toHaveAttribute("aria-expanded", "false");
  });
});
