// #6567: which model a chat or a routine runs on, on the engine. A chat on a model of its own says
// it is that chat's alone, with the button that gives it to the bot; the routine editor names the
// model a routine runs on, and opens the bot's own picker. Dark, at desktop and phone width. The
// models and names are made up.
import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState } from "../packages/core/src/index.ts";
import { pickFrom } from "../e2e/pick-from.ts";
import { onEngine } from "./bots-helpers.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

type Fixture = {
  sent: BridgeCommand[];
  setState(change: (state: ClawtrateState) => ClawtrateState): void;
  invoke(command: { type: string }): Promise<unknown>;
};

/** Every chat on GPT A, its bots on what Codex picks, which is GPT B today. */
const ownModel = (page: Page) =>
  page.evaluate(() => {
    const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
    const models = [
      ["default", "Codex picks"],
      ["gpt-a", "GPT A"],
      ["gpt-b", "GPT B"],
    ].map(([id, name]) => ({
      provider: "codex",
      id: id!,
      name: name!,
      available: true,
      levels: ["low", "medium", "high"],
      defaultLevel: "medium",
      ...(id === "default" ? { today: "GPT B" } : {}),
    }));
    const invoke = fixture.invoke.bind(fixture);
    fixture.invoke = (command) =>
      command.type === "listTaskModels"
        ? Promise.resolve({ status: "ready", models })
        : invoke(command);
    fixture.setState((state) => ({
      ...state,
      tasksByBot: Object.fromEntries(
        Object.entries(state.tasksByBot).map(([botId, tasks]) => [
          botId,
          tasks.map((task) => ({
            ...task,
            inheritedModel: "codex/default",
            modelOverride: "codex/gpt-a",
          })),
        ]),
      ),
    }));
  });

/** What the page wrote to a bot's model. */
const written = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.flatMap((command) =>
      command.type === "setBotModel" ? [[command.botId, command.model]] : [],
    ),
  );

for (const size of [SIZES[0]!, SIZES.at(-1)!]) {
  test.describe(`which model a bot runs on, ${size.name}`, () => {
    test.use(contextFor(size));

    test("#6567: a chat's own model says Only for this chat, with a button that gives it to the bot", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=open&tab=details`);
      await onEngine(page, { listed: true });
      await ownModel(page);
      const only = page.getByTestId("task-model-only");
      await expect(page.getByTestId("task-model-select")).toHaveAccessibleName("Model: GPT A");
      await expect(only).toContainText("Only for this chat.");
      const give = only.getByRole("button", { name: "Use for everything Otto does" });
      await expect(give).toBeEnabled();
      expect(await only.evaluate((each) => each.scrollWidth <= each.clientWidth)).toBe(true);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`bots-model-only-here-dark-${size.name}.png`);
      expect(await written(page)).toEqual([]);
      await give.click();
      await expect.poll(() => written(page)).toEqual([["otto", "gpt-a"]]);
    });

    test("#6567: a new routine names its bot's model, and Change model opens the bot's picker", async ({
      page,
    }) => {
      await openFixture(page, "scene=main&routines=on&access=admin");
      await onEngine(page, { listed: true });
      if (size.phone) await page.getByRole("button", { name: "Back to bots" }).click();
      await page.getByRole("button", { name: "Routines", exact: true }).click();
      await page.getByTestId("routines-view").getByTestId("new-routine").click();
      const editor = page.getByTestId("routine-editor");
      const model = editor.getByTestId("routine-model");
      await expect(model).toContainText("Codex picks");
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`bots-model-routine-dark-${size.name}.png`);
      await model.getByRole("button", { name: "Change model" }).click();
      await expect(model.getByTestId("model-select")).toHaveAccessibleName("Model: Codex picks");
      await expect(model.getByTestId("model-select")).toBeFocused();
      await expect(model).toContainText("A change here is for all of");
      expect(await model.evaluate((each) => each.scrollWidth <= each.clientWidth)).toBe(true);
      await model.scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`bots-model-routine-change-dark-${size.name}.png`);
      // Replacing the open model picker with another bot's model keeps the schedule usable.
      await pickFrom(editor.getByRole("button", { name: /^Bot: / }), "Pip");
      await expect(editor.getByLabel("Time zone")).toBeVisible();
      await pickFrom(editor.getByLabel("Repeats"), "Once");
      await expect(editor.getByLabel("Repeats")).toHaveAccessibleName("Repeats: Once");
      expect(await written(page)).toEqual([]);
    });
  });
}
