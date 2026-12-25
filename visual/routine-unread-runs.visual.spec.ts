// "You haven't opened the last 23 runs." in the fixture on the engine (#5463): under the routine's
// row and on its page, with Pause, Edit and Keep. The fixture's routines are made up
// (apps/desktop/src/fixture/routines.ts).
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, settle, SIZES } from "./fixture.ts";
import { onEngine } from "./routines-helpers.ts";

async function openList(page: Page, theme: "dark" | "light") {
  await openFixture(page, "scene=main&routines=on&access=admin&unreadruns=23", theme);
  await onEngine(page);
  const back = page.getByRole("button", { name: "Back to bots" });
  if (await back.isVisible().catch(() => false)) await back.click();
  await page.getByRole("button", { name: "Routines", exact: true }).click();
  const view = page.getByTestId("routines-view");
  const row = view.getByTestId("routine-row").filter({ hasText: "Morning digest" });
  return { view, row, line: view.getByTestId("routine-unread") };
}

async function openPage(page: Page, theme: "dark" | "light") {
  const list = await openList(page, theme);
  await list.row.locator(".r-row-main").click();
  const editor = page.getByTestId("routine-editor");
  await editor.getByRole("button", { name: "Runs and details" }).click();
  await expect(list.view.getByRole("heading", { name: "Runs", exact: true })).toBeVisible();
  return list;
}

for (const theme of ["dark", "light"] as const)
  for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
    test.describe(`A routine nobody opens at ${size.name} in ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#5463: only its own row says how many runs weren't opened", async ({ page }) => {
        const { row, line } = await openList(page, theme);
        await expect(line).toHaveCount(1);
        await expect(row.getByTestId("routine-unread")).toContainText(
          "You haven't opened the last 23 runs.",
        );
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(`routine-unread-list-${theme}-${size.name}.png`);
      });

      test("#5463: its page says it too", async ({ page }) => {
        const { line } = await openPage(page, theme);
        await expect(line).toContainText("You haven't opened the last 23 runs.");
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(`routine-unread-page-${theme}-${size.name}.png`);
      });
    });

test.describe("A routine nobody opens, by keyboard", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));

  test("#5463: Keep takes the line away for good, and focus stays on the row", async ({ page }) => {
    const { view, row, line } = await openList(page, "dark");
    await row.getByRole("button", { name: "Keep it running: Morning digest" }).focus();
    await page.keyboard.press("Enter");
    await expect(line).toHaveCount(0);
    await expect(row.locator(".r-row-main")).toBeFocused();
    await view.getByRole("button", { name: "Back to conversation" }).click();
    await page.getByRole("button", { name: "Routines", exact: true }).click();
    await expect(row).toBeVisible();
    await expect(line).toHaveCount(0);
  });

  test("#5463: Pause pauses it, and focus stays on its row; Edit opens it", async ({ page }) => {
    const { row, line } = await openList(page, "dark");
    await row.getByRole("button", { name: "Edit Morning digest" }).click();
    const editor = page.getByTestId("routine-editor");
    await expect(editor).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(editor).toHaveCount(0);
    await row.getByRole("button", { name: "Pause Morning digest" }).focus();
    await page.keyboard.press("Enter");
    await expect(line).toHaveCount(0);
    await expect(row.getByRole("switch")).toHaveAttribute("aria-checked", "false");
    await expect(row.locator(".r-row-main")).toBeFocused();
  });

  test("#5463: a Pause that fails on its page says why there, and the line and the focus stay", async ({
    page,
  }) => {
    const { view, line } = await openPage(page, "dark");
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { invoke(command: { type: string }): Promise<object> };
      };
      const invoke = clawtrateFixture.invoke.bind(clawtrateFixture);
      let tries = 0;
      clawtrateFixture.invoke = async (command) =>
        command.type === "setRoutineEnabled" && ++tries < 3
          ? { status: "refused", error: `No, try ${tries}.` }
          : invoke(command);
    });
    const note = view.getByTestId("switch-note");
    await expect(note).toHaveCount(0);
    const pause = line.getByRole("button", { name: "Pause" });
    await pause.focus();
    await page.keyboard.press("Enter");
    await expect(note).toHaveText("Couldn't pause: No, try 1.");
    await expect(line).toHaveCount(1);
    await expect(pause).toBeFocused();
    // So does the page's own Pause.
    const actions = view.getByTestId("routine-actions");
    await actions.getByRole("button", { name: "Pause" }).click();
    await expect(note).toHaveText("Couldn't pause: No, try 2.");
    await pause.focus();
    await page.keyboard.press("Enter");
    await expect(line).toHaveCount(0);
    await expect(note).toHaveCount(0);
    await expect(view.getByRole("heading", { name: "Morning digest", level: 1 })).toBeFocused();
  });

  test("#5463: a run opened and read on its page takes the line away", async ({ page }) => {
    const { view, line } = await openPage(page, "dark");
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { invoke(command: { type: string }): Promise<object> };
      };
      const invoke = clawtrateFixture.invoke.bind(clawtrateFixture);
      // The newest run is all its chat holds, as the engine's client says it.
      clawtrateFixture.invoke = async (command) => {
        const answer = await invoke(command);
        return command.type === "readRunConversation" ? { ...answer, readsChat: true } : answer;
      };
    });
    await expect(line).toHaveCount(1);
    await view.getByTestId("run-row").first().click();
    await expect(view.getByTestId("scheduled-message")).toBeVisible();
    await view.getByRole("button", { name: /^Back to Morning digest/ }).click();
    await expect(view.getByTestId("run-row").first()).toBeVisible();
    await expect(line).toHaveCount(0);
  });

  test("#5463: on its page Keep hands focus to the page's heading", async ({ page }) => {
    const { view, line } = await openPage(page, "dark");
    await line.getByRole("button", { name: "Keep it running" }).click();
    await expect(line).toHaveCount(0);
    await expect(view.getByRole("heading", { name: "Morning digest", level: 1 })).toBeFocused();
  });
});
