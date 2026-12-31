// Fast mode: a task's switch in its Details, under Model and Effort, with where its speed comes
// from and the grey line a change leaves; and a bot's switch under its Model and Effort, with the
// one line of what it costs, on the engine (visual/bots-helpers.ts); both left on for a model that
// has no fast mode; and the message field's line of what the next message costs and runs on. Dark, at desktop and phone width. Every name is invented.
import { test, type Page } from "@playwright/test";
import type { CatalogModel, ClawtrateBridge, ClawtrateState } from "../packages/core/src/index.ts";
import { FAST_MODE_COST } from "../packages/core/src/fast-mode.ts";
import { onEngine } from "./bots-helpers.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const DETAILS = `gateway=on&scene=main&${OTTO_DISK}&panel=open&tab=details&access=write&taskmodel=set`;
const SETTINGS = `scene=main&${OTTO_DISK}&panel=open&tab=settings&access=admin`;

/**
 * On the engine, every bot on GPT B, which has no fast mode, with fast mode left on until it is
 * pressed, and every task on its bot's own.
 */
async function leftOn(page: Page) {
  await onEngine(page, { listed: true });
  await page.evaluate(() => {
    const { clawtrateFixture: fixture } = window as unknown as {
      clawtrateFixture: ClawtrateBridge & {
        setState(change: (state: ClawtrateState) => ClawtrateState): void;
      };
    };
    let on = true;
    const shown = new WeakMap<object, ClawtrateState>();
    const left = (state: ClawtrateState): ClawtrateState => {
      const known = shown.get(state);
      if (known) return known;
      const next = {
        ...state,
        accounts: {
          ...state.accounts,
          bindings: state.accounts.bindings.map((each) => ({
            ...{ ...each, model: "gpt-b" },
            fast: on ? true : each.fast,
          })),
        },
        tasksByBot: Object.fromEntries(
          Object.entries(state.tasksByBot).map(([botId, tasks]) => [
            botId,
            tasks.map(({ modelOverride: _, effort: __, ...task }) => ({
              ...{ ...task, inheritedModel: "codex/gpt-b" },
              fast: { mode: on, from: on ? "defaults" : "none" },
            })),
          ]),
        ),
      } as ClawtrateState;
      shown.set(state, next);
      return next;
    };
    const getState = fixture.getState.bind(fixture);
    fixture.getState = () => left(getState());
    const invoke = fixture.invoke.bind(fixture);
    fixture.invoke = ((command: { type: string }) => {
      if (command.type === "setBotFastMode") on = false;
      return command.type === "listTaskModels"
        ? Promise.resolve({
            status: "ready",
            models: getState().accounts.models.filter(
              (each: CatalogModel) => each.provider === "codex",
            ),
          })
        : invoke(command as never);
    }) as ClawtrateBridge["invoke"];
    fixture.setState((state) => ({ ...state }));
  });
}

/** On the engine, Otto on the second of two Codex subscriptions, with Fast on for the open task alone. */
async function fastTask(page: Page) {
  await onEngine(page, { listed: true });
  await page.evaluate(() => {
    const { clawtrateFixture: fixture } = window as unknown as {
      clawtrateFixture: ClawtrateBridge & {
        setState(change: (state: ClawtrateState) => ClawtrateState): void;
      };
    };
    const shown = new WeakMap<object, ClawtrateState>();
    const getState = fixture.getState.bind(fixture);
    const two = (state: ClawtrateState): ClawtrateState => {
      const known = shown.get(state);
      if (known) return known;
      const own = state.accounts.accounts.find((each) => each.id === "codex:codex")!;
      const next = {
        ...state,
        accounts: {
          ...state.accounts,
          accounts: [
            ...state.accounts.accounts,
            {
              ...own,
              id: "codex:work",
              label: "Work",
              title: "Codex · Work",
              subscription: "work",
            },
          ],
          bindings: state.accounts.bindings.map((each) =>
            each.botId === "otto" ? { ...each, account: "codex:work" } : each,
          ),
        },
      } as ClawtrateState;
      shown.set(state, next);
      return next;
    };
    fixture.getState = () => two(getState());
    fixture.setState((state) => ({
      ...state,
      tasksByBot: {
        ...state.tasksByBot,
        otto: state.tasksByBot.otto!.map(({ effort: _, ...task }) =>
          task.key === "agent:otto:disk-space"
            ? {
                ...{ ...task, modelOverride: "codex/gpt-a" },
                fast: { mode: true, from: "task", own: true },
              }
            : task,
        ),
      },
    }));
  });
}

const NO_FAST = "GPT B has no fast mode, so runs go at the usual speed.";

for (const size of [SIZES[0]!, SIZES.at(-1)!]) {
  test.describe(`fast mode ${size.name}`, () => {
    test.use(contextFor(size));

    test(`a task's fast mode, turned on for that task alone, ${size.name}`, async ({ page }) => {
      await openFixture(page, DETAILS);
      const toggle = page.getByTestId("task-fast-mode-switch");
      await expect(toggle).toHaveAttribute("aria-checked", "false");
      await expect(page.getByTestId("task-fast-mode-line")).toHaveText(FAST_MODE_COST);
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-checked", "true");
      await expect(page.getByTestId("task-fast-mode-line")).toHaveText(
        `Set for this task. ${FAST_MODE_COST}`,
      );
      const sent = await page.evaluate(() =>
        (
          window as unknown as {
            clawtrateFixture: { sent: Array<{ type: string; patch?: unknown }> };
          }
        ).clawtrateFixture.sent.filter((each) => each.type === "setTaskModel"),
      );
      expect(sent.map((each) => each.patch)).toEqual([{ fastMode: true }]);
      await settle(page);
      await expect(page).toHaveScreenshot(`fast-mode-task-dark-${size.name}.png`);
      if (size.phone) {
        await page.keyboard.press("Escape");
        await expect(page.getByTestId("work-panel")).toBeHidden();
      }
      await expect(page.getByTestId("model-change")).toHaveText(
        "Fast mode on · from the next turn",
      );
    });

    test(`a bot's fast mode, beside its Effort, with what it costs, ${size.name}`, async ({
      page,
    }) => {
      await openFixture(page, SETTINGS);
      await onEngine(page, { listed: true });
      const toggle = page.getByTestId("bot-fast-mode-switch");
      await expect(toggle).toHaveAttribute("aria-checked", "false");
      await expect(page.getByTestId("bot-fast-mode-line")).toHaveText(
        "Quicker and costs more: it uses your limit faster, or you pay extra.",
      );
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-checked", "true");
      await toggle.scrollIntoViewIfNeeded();
      await settle(page);
      await expect(page).toHaveScreenshot(`fast-mode-bot-dark-${size.name}.png`);
    });

    test(`#6723: the message field says Fast costs more and which subscription, and one press turns it off, ${size.name}`, async ({
      page,
    }) => {
      await openFixture(page, `gateway=on&scene=main&${OTTO_DISK}&access=admin&taskmodel=set`);
      await fastTask(page);
      const line = page.getByTestId("next-run");
      await expect(line).toContainText("GPT A · Fast, costs more");
      await expect(line).toContainText("Runs on Codex · Work");
      await page.getByTestId("composer-input").fill("Water the beds");
      const off = line.getByRole("button", {
        name: "Turn off fast mode in this task from the next message",
      });
      await expect(off).toBeEnabled();
      const on = line.locator(".next-run-on");
      expect(await on.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      await settle(page);
      await expect(page).toHaveScreenshot(`fast-mode-field-dark-${size.name}.png`);
      await off.click();
      await expect(line).not.toContainText("Fast");
      await expect(line).toContainText("Runs on Codex · Work");
      await expect(page.getByTestId("composer-input")).toHaveValue("Water the beds");
      await expect(page.getByTestId("composer-input")).toBeFocused();
    });

    test(`#4240: a bot's fast mode left on says its model has none, and goes once it is off, ${size.name}`, async ({
      page,
    }) => {
      await openFixture(page, SETTINGS);
      await leftOn(page);
      const toggle = page.getByTestId("bot-fast-mode-switch");
      await expect(toggle).toHaveAttribute("aria-checked", "true");
      await expect(page.getByTestId("bot-fast-mode-line")).toHaveText(NO_FAST);
      await toggle.scrollIntoViewIfNeeded();
      await settle(page);
      await expect(page).toHaveScreenshot(`fast-mode-bot-left-on-dark-${size.name}.png`);
      await toggle.click();
      await expect(toggle).toHaveCount(0);
      await expect(page.getByTestId("model-select")).toBeFocused();
    });

    test(`#4240: a task's Details says its model has no fast mode, ${size.name}`, async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=open&tab=details`);
      await leftOn(page);
      await expect(page.getByTestId("task-model-select")).toHaveAccessibleName("Model: GPT B");
      await expect(page.getByTestId("task-fast-mode-switch")).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await expect(page.getByTestId("task-fast-mode-line")).toHaveText(NO_FAST);
      await expect(page.getByTestId("task-effort-line")).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`fast-mode-task-left-on-dark-${size.name}.png`);
    });
  });
}
