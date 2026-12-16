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
      await expect(pane.getByRole("tab")).toHaveText(["Library", "Instructions", "Details"]);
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
      await expect(filesPanel(page).locator(".file-row").last()).toHaveAccessibleName(
        "Otto's workspace, all files, by folder",
      );
      await expect(filesPanel(page)).not.toContainText("available yet");
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-files-dark-${size.name}.png`);
    });

    test("the bot's folder opens from the Files tab", async ({ page }) => {
      await openFixture(page, `${FILES}&files=loaded&access=admin`);
      await onEngine(page);
      await listed(page);
      await filesPanel(page)
        .getByRole("button", { name: "Otto's workspace, all files, by folder" })
        .click();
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

    test("a task's Details: its model and effort, by the names its agent gives", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=open&tab=details`);
      await onEngine(page);
      // The engine's client folds Codex's list into the accounts, and a task's row names its bot's.
      await page.evaluate(() => {
        const fixture = (
          window as unknown as {
            clawtrateFixture: {
              setState(change: (state: ClawtrateState) => ClawtrateState): void;
              invoke(command: { type: string }): Promise<unknown>;
            };
          }
        ).clawtrateFixture;
        const efforts = ["low", "medium", "high"];
        const models = [
          ["default", "Codex's default", efforts],
          ["gpt-5.5", "GPT-5.5", efforts],
          ["gpt-5.5-mini", "GPT-5.5 mini", []],
        ].map(([id, name, levels]) => ({
          provider: "codex",
          id: id as string,
          name: name as string,
          available: true,
          levels: levels as string[],
          defaultLevel: (levels as string[]).length > 0 ? "medium" : null,
          supportsFast: (levels as string[]).length > 0,
          ...(id === "default" ? { today: "GPT-5.5" } : {}),
        }));
        const invoke = fixture.invoke.bind(fixture);
        fixture.invoke = (command) =>
          command.type === "listTaskModels"
            ? Promise.resolve({ status: "ready", models })
            : invoke(command);
        fixture.setState((state) => ({
          ...state,
          accounts: { ...state.accounts, models },
          tasksByBot: Object.fromEntries(
            Object.entries(state.tasksByBot).map(([botId, tasks]) => [
              botId,
              tasks.map(({ modelOverride: _, effort: __, ...task }) => ({
                ...task,
                inheritedModel: "codex/default",
                fast: { mode: false, from: "none" as const },
              })),
            ]),
          ),
        }));
      });
      const pane = page.getByTestId("work-panel");
      await expect(pane.getByTestId("task-model-select")).toHaveAccessibleName(
        "Model: Codex's default",
      );
      await expect(pane.getByTestId("task-model-select")).toBeEnabled();
      await expect(pane.getByTestId("task-effort-select")).toBeEnabled();
      await expect(pane.getByRole("switch", { name: "Fast mode" })).not.toBeChecked();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-task-model-dark-${size.name}.png`);
      // Open, the agent's default names the model it runs today; its own row has no mark.
      await expect(pane.getByTestId("task-model-select")).not.toContainText("today");
      await pane.getByTestId("task-model-select").click();
      const menu = page.getByRole("menu", { name: "Model" });
      await expect(menu.getByRole("menuitemradio")).toHaveText([
        "Codex's defaultGPT-5.5 today",
        "GPT-5.5",
        "GPT-5.5 mini",
      ]);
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
      const menu = page.getByRole("menu", { name: "Machine and settings" });
      await expect(menu.getByRole("menuitem", { name: "Settings" })).toBeVisible();
      for (const said of ["This Mac", "Running"])
        await expect(menu.getByText(said, { exact: true })).toBeVisible();
      for (const gone of [/gateway/, /^Disconnect$/, /^Get help/])
        await expect(menu.getByRole("menuitem", { name: gone })).toHaveCount(0);
      await expect(menu).not.toContainText(/OpenClaw|127\.0\.0\.1/);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-connection-menu-dark-${size.name}.png`);
    });

    test("a file over the engine's 32 MB reads as refused beside one it takes", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin`);
      await onEngine(page);
      // The engine's own limits, as its client folds them (fold/connection.ts).
      await page.evaluate((mib) => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        const limits = { imageBytes: 32 * mib, fileBytes: 32 * mib, payloadBytes: 2 ** 53 - 1 };
        clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, sendLimits: { ...limits, files: 10 } },
        }));
      }, MIB);
      await page.locator('.composer input[type="file"]').setInputFiles([
        { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.alloc(2048) },
        { name: "logs.txt", mimeType: "text/plain", buffer: Buffer.alloc(33 * MIB) },
      ]);
      const chips = page.locator(".attachments .chip");
      await expect(chips).toHaveCount(2);
      await expect(chips.nth(0)).not.toHaveAttribute("data-tone");
      await expect(chips.nth(1)).toHaveAttribute("data-tone", "danger");
      await expect(chips.nth(1).locator("span")).toHaveText("33.0 MB. Files can be up to 32 MB.");
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page.locator(".composer")).toHaveScreenshot(
        `engine-refused-file-chip-dark-${size.name}.png`,
      );
    });
  });
}

const MIB = 1024 * 1024;
