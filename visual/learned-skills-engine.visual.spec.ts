// The skills a bot learned in a turn on the engine, against approved baselines, dark, at 1440 and
// at phone width: "Learned a skill: tide-table" and "Updated the skill packing-list" as finished
// Clawtrate tool rows with Undo; both without it, when the engine could not undo them; then both
// undone, as the record says it. The items are the engine
// client's (packages/engine-client/src/fold/transcript.ts); Undo's answer is the fixture's.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, EngineLine } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, settle, SIZES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const lines = (undone: boolean, more: { noUndo?: true } = {}): EngineLine[] => [
  {
    kind: "skill-learned",
    botId: "otto",
    changeId: "c1",
    name: "tide-table",
    change: "made",
    undone,
    ...more,
  },
  {
    kind: "skill-learned",
    botId: "otto",
    changeId: "c2",
    name: "packing-list",
    change: "changed",
    undone,
    ...more,
  },
];

/** The lines after the task's last message. */
async function withLines(page: Page, undone: boolean, more: { noUndo?: true } = {}) {
  await openFixture(page, OPEN);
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
    { task: TASK, lines: lines(undone, more) },
  );
  const shown = page.getByTestId("engine-line");
  await expect(shown).toHaveCount(2);
  return shown;
}

/** Undo's answer from the fixture: never, or this refusal. */
async function undoAnswers(page: Page, refusal: string | null) {
  await page.evaluate((refusal) => {
    const fixture = (
      window as unknown as { clawtrateFixture: { invoke: (c: unknown) => Promise<unknown> } }
    ).clawtrateFixture;
    const invoke = fixture.invoke.bind(fixture);
    fixture.invoke = async (command: unknown) => {
      if ((command as { type: string }).type !== "undoLearnedSkill") return invoke(command);
      if (refusal === null) return new Promise(() => {});
      throw new Error(refusal);
    };
  }, refusal);
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`Skills a bot learned on the engine at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#3559: a new skill and an updated one, each a tool row with Undo", async ({ page }) => {
      const shown = await withLines(page, false);
      await expect(shown).toHaveText([
        "Learned a skill: tide-tableUndo",
        "Updated the skill packing-listUndo",
      ]);
      await shown.last().scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-learned-skills-dark-${size.name}.png`);
    });

    test("#4491: a new skill and an updated one too large to undo, each a row without Undo", async ({
      page,
    }) => {
      const shown = await withLines(page, false, { noUndo: true });
      await expect(shown).toHaveText([
        "Learned a skill: tide-table",
        "Updated the skill packing-list",
      ]);
      await expect(shown.getByRole("button")).toHaveCount(0);
      await shown.last().scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-learned-skills-no-undo-dark-${size.name}.png`);
    });

    test("#3559: both undone, as the record says", async ({ page }) => {
      const shown = await withLines(page, true);
      await expect(shown).toHaveText([
        "Archived the skill tide-table",
        "Put back the earlier skill packing-list",
      ]);
      await expect(shown.getByRole("button")).toHaveCount(0);
      await shown.last().scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-learned-skills-undone-dark-${size.name}.png`);
    });
  });
}

test.describe("Undo on a learned skill", () => {
  test.use(contextFor(SIZES[0]!));

  test("#3559: says it is undoing while it runs", async ({ page }) => {
    const shown = (await withLines(page, false)).first();
    await undoAnswers(page, null);
    await shown.getByRole("button", { name: "Undo: Learned a skill: tide-table" }).click();
    await expect(shown).toHaveText("Undoing the skill tide-table…");
    await expect(shown.getByRole("button")).toHaveCount(0);
  });

  test("#3559: says the engine's refusal after the row, and Undo goes", async ({ page }) => {
    const refusal =
      "That skill changed after this, so Undo would lose the newer text. It was left as it is.";
    const shown = (await withLines(page, false)).first();
    await undoAnswers(page, refusal);
    await shown.getByRole("button").click();
    await expect(shown.getByRole("status")).toHaveText(
      `Learned a skill: tide-table · Undo didn't go through: ${refusal}`,
    );
    await expect(shown.getByRole("button")).toHaveCount(0);
  });
});
