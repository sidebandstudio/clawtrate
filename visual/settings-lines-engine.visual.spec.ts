// A bot's own changes to Settings in its task on the engine, against approved records, at 1440 and
// at phone width, dark and light: "Otto added Claude Code", "Otto moved itself to Opus 4.6 on
// Claude Code." with Undo naming what it puts back, and Otto's read of a named subscription's
// models; then the move undone, as the record says it, and an Undo the engine refused. The items
// are the engine client's (packages/engine-client/src/fold/transcript.ts); Undo's answer is the
// fixture's.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, EngineLine } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, settle, SIZES, THEMES, type Theme } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const FROM = {
  agent: "codex",
  subscriptionId: "codex",
  subscription: null,
  modelId: null,
  model: null,
  effort: null,
} as const;
const TO = {
  agent: "claude",
  subscriptionId: "claude",
  subscription: null,
  modelId: "opus",
  model: "Opus 4.6",
  effort: "high",
} as const;

const lines = (undone: boolean): EngineLine[] => [
  {
    kind: "subscription-checked",
    check: "signed-in",
    agent: "claude",
    subscription: null,
    models: 3,
  },
  {
    kind: "runs-on-changed",
    botId: "otto",
    changeId: "c1",
    bot: "Otto",
    from: FROM,
    to: TO,
    undone,
  },
  {
    kind: "subscription-checked",
    check: "models",
    agent: "codex",
    subscription: "Work",
    models: 1,
  },
];

/** The lines after the task's last message. */
async function withLines(page: Page, undone: boolean, theme: Theme = "dark") {
  await openFixture(page, OPEN, theme);
  await onEngine(page);
  await page.evaluate(
    ({ task, lines }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => {
        const transcript = state.transcripts[task]!;
        const at = (transcript.items.at(-1)?.timestamp ?? 0) + 60_000;
        const items = lines.map((engineLine, n) => ({
          id: `line-${n}`,
          role: "system" as const,
          timestamp: at,
          blocks: [],
          model: null,
          messageId: `line-${n}`,
          engineLine,
        }));
        return {
          ...state,
          transcripts: {
            ...state.transcripts,
            [task]: { ...transcript, items: [...transcript.items, ...items] },
          },
        };
      });
    },
    { task: TASK, lines: lines(undone) },
  );
  const shown = page.getByTestId("engine-line");
  await expect(shown).toHaveCount(3);
  return shown;
}

/**
 * Undo's answer from the fixture: a refusal with these words, or one that never comes. Each undo
 * sent is kept, without its stamp, in `undos`.
 */
async function undoAnswers(page: Page, refusal: string | null) {
  await page.evaluate((refusal) => {
    const fixture = (
      window as unknown as { clawtrateFixture: { invoke: (c: unknown) => Promise<unknown> } }
    ).clawtrateFixture;
    const undos: unknown[] = [];
    Object.assign(window, { undos });
    const invoke = fixture.invoke.bind(fixture);
    fixture.invoke = async (command: unknown) => {
      const { type, botId, changeId } = command as Record<string, unknown>;
      if (type !== "undoRunsOn") return invoke(command);
      undos.push({ type, botId, changeId });
      if (refusal === null) return new Promise(() => {});
      throw new Error(refusal);
    };
  }, refusal);
}

const SAID = [
  "Otto added Claude Code: signed in, 3 models listed.",
  "Otto moved itself to Opus 4.6 on Claude Code.",
  "Otto read Codex (Work)'s models again: 1 model listed.",
];

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  for (const theme of [...THEMES].reverse()) {
    test.describe(`A bot's changes to Settings on the engine at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#4093: the sign-in, the move with Undo, and the models read again", async ({
        page,
      }) => {
        const shown = await withLines(page, false, theme);
        await expect(shown.getByRole("status")).toHaveText(SAID);
        await expect(shown.getByRole("button")).toHaveText([
          "Undo: back to Codex, its own choice of model",
        ]);
        await expect(shown.nth(1)).toHaveAccessibleName("Otto's model");
        await shown.last().scrollIntoViewIfNeeded();
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(`engine-settings-lines-${theme}-${size.name}.png`);
      });

      test("#4093: the move undone, as the record says", async ({ page }) => {
        const shown = await withLines(page, true, theme);
        await expect(shown.nth(1).getByRole("status")).toHaveText(
          "Back to Codex, its own choice of model.",
        );
        await expect(shown.getByRole("button")).toHaveCount(0);
        await shown.last().scrollIntoViewIfNeeded();
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(
          `engine-settings-lines-undone-${theme}-${size.name}.png`,
        );
      });
    });
  }
}

test.describe("Undo on the move line", () => {
  test.use(contextFor(SIZES[0]!));

  test("#4093: says it is putting back, sends one undo, and says a refusal after the line", async ({
    page,
  }) => {
    const shown = (await withLines(page, false)).nth(1);
    await undoAnswers(page, null);
    await shown
      .getByRole("button", { name: "Undo: back to Codex, its own choice of model" })
      .click();
    await expect(shown.getByRole("status")).toHaveText(
      "Putting back Codex, its own choice of model…",
    );
    await expect(shown.getByRole("button")).toHaveCount(0);
    const sent = await page.evaluate(() => (window as unknown as { undos: unknown[] }).undos);
    expect(sent).toEqual([{ type: "undoRunsOn", botId: "otto", changeId: "c1" }]);

    const again = (await withLines(page, false)).nth(1);
    await undoAnswers(page, "That bot's model changed again after this, so it was left as it is.");
    await again.getByRole("button", { name: /^Undo/ }).click();
    await expect(again.getByRole("status")).toHaveText(
      "Otto moved itself to Opus 4.6 on Claude Code. Undo didn't go through: That bot's model changed again after this, so it was left as it is.",
    );
    await expect(again.getByRole("button")).toHaveCount(0);
  });
});
