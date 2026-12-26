// A task's own model and effort (F-045), in the Work pane's Details, and the grey line a change
// leaves in the conversation: the pair, the line after a change, a change held while a turn runs,
// a change the gateway refused, and the facts a read-only connection sees. Dark, at desktop and
// phone width. Every name is invented.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { onEngine } from "./bots-helpers.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const DETAILS = `scene=main&${OTTO_DISK}&panel=open&tab=details&access=write`;
const RUNNING =
  "scene=main&bot=otto&task=agent:otto:rotate-logs&panel=open&tab=details&access=write";

async function chooseEffort(page: Page, level: string): Promise<void> {
  const effort = page.getByTestId("task-effort-select");
  await expect(effort).toBeEnabled();
  await effort.click();
  await page
    .getByRole("menu", { name: "How hard it thinks" })
    .getByRole("menuitemradio", { name: level })
    .click();
}

for (const size of [SIZES[0]!, SIZES.at(-1)!]) {
  test.describe(`task model ${size.name}`, () => {
    test.use(contextFor(size));

    test(`F-045: a task's model and effort in its Details, ${size.name}`, async ({ page }) => {
      await openFixture(page, `${DETAILS}&taskmodel=set`);
      await expect(page.getByTestId("task-model-select")).toHaveAccessibleName("Model: dev-1");
      await expect(page.getByTestId("task-effort-select")).toHaveAccessibleName(
        "How hard it thinks: Medium",
      );
      await settle(page);
      await expect(page).toHaveScreenshot(`task-model-dark-${size.name}.png`);
    });

    test(`F-045: a change leaves a grey line in the conversation, ${size.name}`, async ({
      page,
    }) => {
      await openFixture(page, `${DETAILS}&taskmodel=set`);
      await chooseEffort(page, "High");
      await expect(page.getByTestId("task-effort-select")).toHaveAccessibleName(
        "How hard it thinks: High",
      );
      // On a phone the pane covers the conversation: close it to see the line.
      if (size.phone) {
        await page.keyboard.press("Escape");
        await expect(page.getByTestId("work-panel")).toBeHidden();
      }
      const line = page.getByTestId("model-change");
      await expect(line).toHaveText("How hard it thinks changed to High · from the next turn");
      // The host was asked, with the hello the pane's row was read on, and recorded it.
      const sent = await page.evaluate(() =>
        (
          window as unknown as {
            clawtrateFixture: { sent: Array<{ type: string; connectedAt?: unknown }> };
          }
        ).clawtrateFixture.sent.filter((each) => each.type === "setTaskModel"),
      );
      expect(sent).toHaveLength(1);
      expect(sent[0]).toHaveProperty("connectedAt");
      await line.scrollIntoViewIfNeeded();
      await settle(page);
      await expect(page).toHaveScreenshot(`task-model-line-dark-${size.name}.png`);
    });

    test(`#5170: the bot's own model, chosen by the keyboard, leaves the keyboard in the choice once it is saved, ${size.name}`, async ({
      page,
    }) => {
      await openFixture(page, `${DETAILS}&taskmodel=set`);
      const model = page.getByTestId("task-model-select");
      await expect(model).toHaveAccessibleName("Model: dev-1");
      // The save waits for `answer`.
      await page.evaluate(() => {
        const shown = window as unknown as {
          clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
          answer: () => void;
        };
        const fixture = shown.clawtrateFixture;
        const invoke = fixture.invoke.bind(fixture);
        fixture.invoke = async (command) => {
          if (command.type === "setTaskModel")
            await new Promise<void>((done) => (shown.answer = done));
          return invoke(command);
        };
      });
      await model.press("ArrowDown");
      const own = page.getByRole("menuitem", { name: "Use Otto's own" });
      await expect(own).toBeVisible();
      await page.keyboard.press("End");
      await expect(own).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("menu")).toHaveCount(0);
      await expect(model).toBeDisabled();
      await page.evaluate(() => (window as unknown as { answer: () => void }).answer());
      await expect(model).toBeEnabled();
      await expect(model).toBeFocused();
    });

    test(`F-045: a change waits for the running turn, ${size.name}`, async ({ page }) => {
      await openFixture(page, `gateway=on&${RUNNING}&taskmodel=held`);
      await chooseEffort(page, "High");
      await expect(page.getByTestId("task-model-line")).toHaveText("Held until Otto's turn ends.");
      await expect(page.getByTestId("task-model-select")).toBeDisabled();
      // What was chosen shows while it waits; the gateway still has Medium.
      await expect(page.getByTestId("task-effort-select")).toHaveAccessibleName(
        "How hard it thinks: High",
      );
      await settle(page);
      // The Work pane's live region, where the control speaks on the next frame.
      await expect(page.getByTestId("work-announcer")).toBeAttached();
      await expect(page.getByTestId("work-announcer")).toHaveText("Held until Otto's turn ends");
      await expect(page).toHaveScreenshot(`task-model-held-dark-${size.name}.png`);
    });

    test(`F-045: on the engine a change during a turn is saved at once, ${size.name}`, async ({
      page,
    }) => {
      await openFixture(page, `${RUNNING}&taskmodel=held`);
      await onEngine(page);
      await chooseEffort(page, "High");
      // The running turn keeps the model it started on; nothing waits for it to end.
      await expect(page.getByTestId("task-model-line")).toHaveText("Saving…");
      await settle(page);
      // The same live region the gateway's "Held until" is spoken in.
      await expect(page.getByTestId("work-announcer")).toBeAttached();
      await expect(page.getByTestId("work-announcer")).not.toContainText("Held until");
      await expect(page).toHaveScreenshot(`task-model-engine-saving-dark-${size.name}.png`);
    });

    test(`F-045: on the engine, one Model heading, its whole name, and Effort a model has none of as words with why, ${size.name}`, async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=open&tab=details`);
      await onEngine(page);
      // The task runs on Claude Code picks, which Claude Code lists with no effort levels.
      await page.evaluate(() => {
        const fixture = (
          window as unknown as {
            clawtrateFixture: {
              setState(change: (state: ClawtrateState) => ClawtrateState): void;
              invoke(command: { type: string }): Promise<unknown>;
            };
          }
        ).clawtrateFixture;
        const models = [
          ["default", "Claude Code picks", []],
          ["sonnet", "Sonnet", ["low", "medium", "high"]],
          ["free", "Free one", [], "Free. Its maker may use your chats."],
        ].map(([id, name, levels, note]) => ({
          provider: "claude",
          id: id as string,
          name: name as string,
          available: true,
          levels: levels as string[],
          defaultLevel: (levels as string[]).length > 0 ? "medium" : null,
          supportsFast: false,
          ...(note === undefined ? {} : { note: note as string }),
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
                inheritedModel: "claude/default",
              })),
            ]),
          ),
        }));
      });
      const pane = page.getByTestId("work-panel");
      const select = pane.getByTestId("task-model-select");
      await expect(select).toHaveAccessibleName("Model: Claude Code picks");
      // The heading names it; the select shows the model alone, never cut.
      await expect(select).toHaveText("Claude Code picks");
      const value = select.locator("span").first();
      expect(await value.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      );
      await expect(pane.getByTestId("task-effort-select")).toHaveCount(0);
      await expect(pane.getByTestId("task-effort")).toHaveText("How hard it thinksOtto's own");
      await expect(pane.getByTestId("task-effort-line")).toHaveText(
        "This model doesn't let you choose how hard it thinks.",
      );
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`task-model-engine-no-effort-dark-${size.name}.png`);
      // What to know of a model before it is chosen stands under its name in the menu.
      await select.click();
      const menu = page.getByRole("menu", { name: "Model" });
      await expect(
        menu.getByRole("menuitemradio", { name: "Free one" }),
      ).toHaveAccessibleDescription("Free. Its maker may use your chats.");
      await expect(menu.getByRole("menuitemradio", { name: "Sonnet" })).toHaveText("Sonnet");
    });

    test(`F-045: a change the gateway refused says why, ${size.name}`, async ({ page }) => {
      await openFixture(page, `gateway=on&${DETAILS}&taskmodel=refused`);
      await chooseEffort(page, "High");
      await expect(page.getByTestId("task-model-line")).toHaveText(
        'Couldn\'t change the model: thinkingLevel "high" is not supported for scripted/dev-1 (use off|low|medium)',
      );
      // Nothing changed, so no line in the conversation and the select shows what the gateway has.
      await expect(page.getByTestId("model-change")).toHaveCount(0);
      await expect(page.getByTestId("task-effort-select")).toHaveAccessibleName(
        "How hard it thinks: Medium",
      );
      await settle(page);
      await expect(page).toHaveScreenshot(`task-model-refused-dark-${size.name}.png`);
    });

    test(`F-045: a read-only connection sees the values and nothing to change, ${size.name}`, async ({
      page,
    }) => {
      await openFixture(
        page,
        `scene=main&${OTTO_DISK}&panel=open&tab=details&taskmodel=set&access=read`,
      );
      const facts = page.getByTestId("task-model");
      // The model's short name, as the menu shows it where it can be changed: no provider prefix.
      await expect(facts.getByRole("definition").first()).toHaveText("dev-1");
      await expect(facts).toContainText("Medium");
      await expect(page.getByTestId("task-model-select")).toHaveCount(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`task-model-read-dark-${size.name}.png`);
    });
  });
}

test.describe("task model keyboard", () => {
  // 1100 px: the pane is a drawer, which keeps Tab inside itself.
  test.use(contextFor(SIZES[1]!));

  test("F-045: the pane's Tab order is its head, its tabs, then the Model group in reading order, and nothing of it takes focus by itself", async ({
    page,
  }) => {
    await openFixture(page, `gateway=on&scene=main&${OTTO_DISK}&access=write&taskmodel=set`);
    await page.getByRole("button", { name: "Show work panel" }).click();
    const work = page.getByTestId("work-panel");
    await work.getByRole("tab", { name: "Details" }).click();
    const model = page.getByTestId("task-model-select");
    // The models have loaded: the select is offered.
    await expect(model).toBeEnabled();
    const inGroup = () =>
      page.evaluate(() => {
        const active = document.activeElement;
        return (
          !!active?.closest(".b-pair") ||
          !!active?.closest(".info-tip, [aria-describedby='task-model-info']")
        );
      });
    expect(await inGroup()).toBe(false);
    // From the pane's first control: Close, then the tabs, then the panel and its controls.
    const close = page.getByRole("button", { name: "Close work panel" }).last();
    await close.focus();
    const order: string[] = [];
    for (let n = 0; n < 8; n += 1) {
      await page.keyboard.press("Tab");
      order.push(
        await page.evaluate(() => {
          const active = document.activeElement as HTMLElement | null;
          return (
            active?.getAttribute("aria-label") ??
            active?.getAttribute("role") ??
            active?.tagName ??
            ""
          );
        }),
      );
    }
    const at = (name: string | RegExp) =>
      order.findIndex((each) => (typeof name === "string" ? each === name : name.test(each)));
    const tab = at("tab");
    const info = at("About this task's model");
    const pick = at(/^Model: /);
    const effort = at(/^How hard it thinks: /);
    expect(tab).toBeGreaterThanOrEqual(0);
    expect(info).toBeGreaterThan(tab);
    expect(pick).toBeGreaterThan(info);
    expect(effort).toBe(pick + 1);
    // Then the task's fast mode switch; from it, the last, Tab goes back to the pane's first
    // control, the bot's settings beside Close: the drawer keeps focus inside itself.
    await page.getByTestId("task-effort-select").focus();
    await page.keyboard.press("Tab");
    await expect(page.getByTestId("task-fast-mode-switch")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(work.getByRole("button", { name: "Bot settings" })).toBeFocused();
  });
});
