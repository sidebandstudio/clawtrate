// A slow frame in Routines must leave focus where the person put it in the meantime.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { holdFrames, releaseFrames } from "./bots-helpers.ts";
import { contextFor, openFixture, SIZES } from "./fixture.ts";
import { onEngine } from "./routines-helpers.ts";

test.use(contextFor(SIZES[0]!));

const routines = (page: Page) => page.getByRole("button", { name: "Routines", exact: true });

test.beforeEach(async ({ page }) => {
  await openFixture(page, "scene=main&routines=on&access=admin");
  await onEngine(page);
  await routines(page).click();
  await expect(page.getByTestId("routines-view")).toBeVisible();
});

async function moveBeforeFrame(page: Page, button: Locator, key: string, next: Locator) {
  await holdFrames(page);
  await button.press(key);
  await next.focus();
  await expect(next).toBeFocused();
  await releaseFrames(page);
  await expect(next).toBeFocused();
}

test("#531: a routine error focuses the first invalid field unless focus moved to Instructions", async ({
  page,
}) => {
  await page.getByTestId("new-routine").click();
  const editor = page.getByTestId("routine-editor");
  const create = editor.getByRole("button", { name: "Create routine" });
  await create.press("Enter");
  await expect(editor.getByLabel("Routine name")).toBeFocused();
  await moveBeforeFrame(page, create, "Enter", editor.getByLabel("Instructions"));
});

test("#531: switching to the schedule picker focuses Repeats unless focus moved to the name", async ({
  page,
}) => {
  await page.getByTestId("new-routine").click();
  const editor = page.getByTestId("routine-editor");
  const more = editor.getByText("More", { exact: true });
  await more.click();
  const cron = editor.getByLabel("Cron expression");
  const picker = editor.getByRole("button", { name: "Use schedule picker" });
  await cron.fill("0 9 * * 1");
  await picker.press("Enter");
  await expect(editor.getByLabel("Repeats")).toBeFocused();
  await more.click();
  await cron.fill("0 9 * * 1");
  await moveBeforeFrame(page, picker, "Enter", editor.getByLabel("Routine name"));
  await expect(cron).toHaveValue("");
});

test("#531: calendar arrows focus the selected span unless focus left the group", async ({
  page,
}) => {
  const calendar = page.getByRole("button", { name: "Calendar", exact: true });
  await calendar.click();
  const week = page.getByRole("radio", { name: "Week", exact: true });
  const day = page.getByRole("radio", { name: "Day", exact: true });
  await week.press("ArrowRight");
  await expect(day).toBeFocused();
  await moveBeforeFrame(page, day, "ArrowLeft", calendar);
  await expect(week).toBeChecked();
});

test("#531: closing Routines returns focus to its opener unless focus moved elsewhere in the sidebar", async ({
  page,
}) => {
  const back = page.getByRole("button", { name: "Back to conversation" });
  await back.press("Enter");
  await expect(routines(page)).toBeFocused();
  await routines(page).press("Enter");
  await moveBeforeFrame(
    page,
    back,
    "Enter",
    page.getByRole("button", { name: "Collapse sidebar" }),
  );
  await expect(page.getByTestId("routines-view")).toHaveCount(0);
});
