// A taken name on the engine, against approved baselines, dark, at 1440 and at phone width: the
// engine's refusal, in its own words, under the field the name was typed in. The rail's rename,
// New bot's name and Duplicate's. The refusal is the engine's sentence (packages/engine/src/bots/
// record.ts); the fixture is made the engine's by its flag. The live checks are in
// e2e-engine/bot-names.spec.ts.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, OTTO_DISK, picture, SIZES } from "./fixture.ts";

const TAKEN = "Another bot is already called Pip.";

type Fixture = {
  setState(change: (state: ClawtrateState) => ClawtrateState): void;
  invoke(command: { type: string }): Promise<unknown>;
};

/** The engine's connection, its one account, and its refusal of a taken name for `type`. */
async function takenOnEngine(page: Page, type: string) {
  await page.evaluate(
    ({ type, taken }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, engine: true, computer: "this Mac" },
        accounts: {
          ...state.accounts,
          status: "ready",
          modelsStatus: "ready",
          error: null,
          defaultModel: null,
          bindings: [],
          accounts: [
            {
              id: "codex:codex",
              provider: "codex",
              label: "Default",
              title: "Your ChatGPT plan",
              detail: "Through Codex on this Mac.",
              type: null,
              status: "ok",
              expiresAt: null,
              kind: "subscription",
              made: null,
              keptBy: null,
              logoutSupported: false,
            },
          ],
          models: [
            {
              provider: "codex",
              id: "default",
              name: "Codex's default",
              available: true,
              levels: [],
              defaultLevel: null,
              supportsFast: false,
            },
          ],
        },
      }));
      const invoke = clawtrateFixture.invoke.bind(clawtrateFixture);
      clawtrateFixture.invoke = async (command) => {
        if (command.type !== type) return invoke(command);
        // Duplicate's answer says it wasn't made; the others are refused.
        if (type === "duplicateBot") return { kind: "not-sent", message: taken };
        throw new Error(taken);
      };
    },
    { type, taken: TAKEN },
  );
}

/** The refusal under `field`, which keeps what was typed. */
async function refusedUnder(page: Page, field: ReturnType<Page["getByRole"]>, typed: string) {
  await expect(page.getByRole("alert").filter({ hasText: TAKEN })).toHaveText(TAKEN);
  await expect(field).toHaveAccessibleDescription(TAKEN);
  await expect(field).toHaveValue(typed);
  await expect(field).toBeFocused();
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A taken name on the engine at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    // At phone width a click on a row opens the bot's conversation, so the rail's double-click
    // never makes a field there: a name is changed in the Work pane, the same field.
    if (!size.phone)
      test("the rail's rename", async ({ page }) => {
        await openFixture(page, "scene=main&access=admin", "dark");
        await takenOnEngine(page, "renameBot");
        const row = page
          .getByTestId("bot")
          .filter({ has: page.getByText("Otto", { exact: true }) });
        await row.click();
        await expect(row).toHaveAttribute("aria-current", "true");
        await row.locator(".bot-name").dblclick();
        const field = page.getByRole("textbox", { name: "Rename Otto" });
        await field.fill("pip");
        await field.press("Enter");
        await refusedUnder(page, field, "pip");
        await picture(page, `bot-name-taken-rail-engine-dark-${size.name}.png`);
      });
    else
      test("the Work pane's name", async ({ page }) => {
        await openFixture(page, "scene=main&access=admin", "dark");
        await takenOnEngine(page, "renameBot");
        await page.getByRole("button", { name: "Show work panel" }).click();
        await page.getByRole("button", { name: "Otto. Rename" }).click();
        const field = page.getByRole("textbox", { name: "Rename Otto" });
        await field.fill("pip");
        await field.press("Enter");
        await refusedUnder(page, field, "pip");
        await picture(page, `bot-name-taken-work-name-engine-dark-${size.name}.png`);
      });

    test("New bot's name", async ({ page }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin`, "dark");
      await takenOnEngine(page, "createBot");
      await page.keyboard.press("ControlOrMeta+n");
      const dialog = page.getByTestId("new-bot");
      const name = dialog.getByRole("textbox", { name: "Name" });
      await name.fill("pip");
      await dialog.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes.");
      await dialog.getByRole("button", { name: "Next" }).click();
      await dialog
        .getByRole("radiogroup", { name: "Accounts" })
        .getByRole("radio", { name: /^Your ChatGPT plan/ })
        .click();
      await dialog.getByTestId("create").click();
      await refusedUnder(page, name, "pip");
      await picture(page, `bot-name-taken-new-bot-engine-dark-${size.name}.png`);
    });

    test("Duplicate's name", async ({ page }) => {
      await openFixture(page, "scene=main&bot=otto&panel=open&tab=settings&access=admin", "dark");
      await takenOnEngine(page, "duplicateBot");
      await page.getByRole("button", { name: "Duplicate…" }).click();
      const dialog = page.getByTestId("duplicate-bot");
      const name = dialog.getByTestId("copy-name");
      await name.fill("pip");
      await dialog.getByTestId("copy-send").click();
      await refusedUnder(page, name, "pip");
      await expect(dialog.getByTestId("copy-note")).toHaveCount(0);
      await picture(page, `bot-name-taken-duplicate-engine-dark-${size.name}.png`);
    });
  });
}
