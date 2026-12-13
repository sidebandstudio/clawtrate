// First-bot setup's starter bots (F-676) on the engine, dark, at 1440 and phone width: ticked
// starters count in Create and are made after the first bot, each with its job and no first
// message; each shows its progress, and one that fails offers Try again without stopping the next;
// a connection that can't manage bots is offered none. The fixture is made the engine's as its
// client folds it (visual/bots-helpers.ts); the fixture answers each Create, and the starters it
// holds or fails are named in the address (`starter=`).
import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState } from "../packages/core/src/index.ts";
import { onEngine } from "./bots-helpers.ts";
import { contextFor, expect, openFixture, settle, SIZES } from "./fixture.ts";

const FIRST = "scene=first-bot&access=admin&accounts=none";

/** First-bot setup on the engine, with Codex's plan chosen as the first bot's account. */
async function setup(page: Page, query = "") {
  await openFixture(page, `${FIRST}${query}`);
  await onEngine(page);
  const dialog = page.getByTestId("new-bot");
  await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible();
  await dialog.getByRole("radio", { name: /^Your ChatGPT plan/ }).click();
  return dialog;
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`first bot at ${size.name}`, () => {
    test.use(contextFor(size));

    test("F-676: two starter bots ticked count in Create, and are made after the first bot, with their jobs and no first message", async ({
      page,
    }) => {
      const dialog = await setup(page);
      const starters = dialog.getByRole("group", { name: "Add starter bots too" });
      await expect(starters.getByRole("checkbox")).toHaveCount(4);
      for (const box of await starters.getByRole("checkbox").all())
        await expect(box).not.toBeChecked();
      await starters.getByRole("checkbox", { name: /^Sol/ }).check();
      await expect(dialog.getByRole("button", { name: "Create 2 bots" })).toBeEnabled();
      await starters.getByRole("checkbox", { name: /^Keeper/ }).check();
      await starters.getByRole("checkbox", { name: /^Scout/ }).check();
      await starters.getByRole("checkbox", { name: /^Scout/ }).uncheck();
      await expect(dialog.getByRole("button", { name: "Create 3 bots" })).toBeEnabled();
      await settle(page);
      await expect(page).toHaveScreenshot(`first-bot-starters-dark-${size.name}.png`);
      await dialog.getByRole("button", { name: "Create 3 bots" }).click();
      await expect(page.getByTestId("composer-input")).toBeFocused();
      await expect(dialog).toHaveCount(0);
      const sent = await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { sent: BridgeCommand[] };
        };
        return clawtrateFixture.sent.flatMap((command) =>
          command.type === "createBot"
            ? [{ name: command.name, job: command.job ?? null }]
            : command.type === "sendSetupMessage"
              ? [{ name: "setup message", job: null }]
              : [],
        );
      });
      expect(sent.map((each) => each.name)).toEqual(["Juniper", "Sol", "Keeper"]);
      expect(sent[1]!.job).toMatch(/^Run my routines\./);
      expect(sent[2]!.job).toMatch(/^Look after the health of the machine you run on/);
    });

    test("F-676: each starter shows its progress, and one that fails offers Try again without stopping the next", async ({
      page,
    }) => {
      let dialog = await setup(page, "&starter=hold:Keeper");
      let starters = dialog.getByRole("group", { name: "Add starter bots too" });
      await starters.getByRole("checkbox", { name: /^Sol/ }).check();
      await starters.getByRole("checkbox", { name: /^Keeper/ }).check();
      await dialog.getByRole("button", { name: "Create 3 bots" }).click();
      starters = dialog.getByRole("group", { name: "Starter bots" });
      await expect(dialog.getByText("Juniper is ready.")).toBeVisible();
      await expect(starters.locator('[data-starter="sol"]')).toContainText("Added");
      await expect(starters.locator('[data-starter="keeper"]')).toContainText("Adding…");
      await expect(dialog.getByRole("button", { name: "Adding starter bots…" })).toBeDisabled();
      await settle(page);
      await expect(page).toHaveScreenshot(`first-bot-starters-adding-dark-${size.name}.png`);

      dialog = await setup(page, "&starter=fail:Sol");
      starters = dialog.getByRole("group", { name: "Add starter bots too" });
      await starters.getByRole("checkbox", { name: /^Sol/ }).check();
      await starters.getByRole("checkbox", { name: /^Keeper/ }).check();
      await dialog.getByRole("button", { name: "Create 3 bots" }).click();
      starters = dialog.getByRole("group", { name: "Starter bots" });
      await expect(starters.locator('[data-starter="keeper"]')).toContainText("Added");
      await expect(starters.getByRole("alert")).toHaveText(
        "Couldn’t add Sol. The engine didn't confirm it.Try again",
      );
      await expect(dialog.getByRole("button", { name: "Try again to add Sol" })).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Open Juniper" })).toBeEnabled();
      await settle(page);
      await expect(page).toHaveScreenshot(`first-bot-starters-failed-dark-${size.name}.png`);
      await dialog.getByRole("button", { name: "Open Juniper" }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId("composer-input")).toBeFocused();
    });

    test("F-676: a connection without admin access is offered no starter bots", async ({
      page,
    }) => {
      const dialog = await setup(page);
      await expect(dialog.getByRole("group", { name: "Add starter bots too" })).toBeVisible();
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, canAdmin: false },
        }));
      });
      await expect(dialog.getByRole("group", { name: "Add starter bots too" })).toHaveCount(0);
    });
  });
}
