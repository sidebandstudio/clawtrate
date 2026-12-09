// The main window and a task on the engine against approved baselines, dark, at 1440 and at phone
// width: the Work pane with no Computer tab (a pane kept on Computer opens on Details), its Files
// tab with the task's files and the bot's folder, and the rail's connection menu with nothing of
// OpenClaw and no naming of the connection. The fixture's
// connection is made the engine's as its client folds it (packages/engine-client/src/fold/connection.ts).
import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { FILES, filesPanel, listed } from "./files-helpers.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

async function onEngine(page: Page) {
  await page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
    };
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, engine: true, computer: "this Mac" },
    }));
  });
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`The engine's main window at ${size.name}`, () => {
    test.use(contextFor(size));

    test("a task's Work pane has no Computer tab", async ({ page }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=open&tab=computer`);
      await onEngine(page);
      const pane = page.getByTestId("work-panel");
      await expect(pane.getByRole("tab")).toHaveText(["Details", "Files", "Settings"]);
      await expect(pane.getByRole("tab", { name: "Details" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-work-pane-dark-${size.name}.png`);
    });

    test("the Files tab lists the task's files, then the bot's folder", async ({ page }) => {
      await openFixture(page, `${FILES}&files=loaded&access=admin`);
      await onEngine(page);
      await listed(page);
      await expect(filesPanel(page).locator(".file-row").last()).toContainText("Otto's workspace");
      await expect(filesPanel(page)).not.toContainText("available yet");
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-files-dark-${size.name}.png`);
    });

    test("the bot's folder opens from the Files tab", async ({ page }) => {
      await openFixture(page, `${FILES}&files=loaded&access=admin`);
      await onEngine(page);
      await listed(page);
      await filesPanel(page).locator(".file-row", { hasText: "Otto's workspace" }).click();
      await expect(page.getByRole("heading", { name: "Otto's workspace" })).toBeVisible();
      await expect(filesPanel(page).locator(".file-list .file-name")).toHaveText([
        "charts",
        "logs",
        "notes",
        "AGENTS.md",
        "inventory.md",
      ]);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-workspace-dark-${size.name}.png`);
    });

    test("the rail's connection menu names the computer, with nothing of the gateway", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin`);
      await onEngine(page);
      // On a phone the rail is the list of bots, one step back from the task.
      if (size.phone) await page.getByRole("button", { name: "Back to bots" }).click();
      const connection = page.locator(".rail-footer .gateway-pill").last();
      await expect(connection).toHaveAccessibleName("This Mac, running.");
      await connection.click();
      const menu = page.getByRole("menu", { name: "Computer and settings" });
      await expect(menu.getByRole("menuitem", { name: "Settings" })).toBeVisible();
      for (const said of ["This Mac", "Running"])
        await expect(menu.getByText(said, { exact: true })).toBeVisible();
      for (const gone of [/gateway/, /^Disconnect$/, /^Get help/])
        await expect(menu.getByRole("menuitem", { name: gone })).toHaveCount(0);
      await expect(menu).not.toContainText(/OpenClaw|127\.0\.0\.1/);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-connection-menu-dark-${size.name}.png`);
    });
  });
}
