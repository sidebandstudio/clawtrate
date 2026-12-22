// A bot's own change to how hard it thinks, and its fast mode turned off, in its task on the engine
// (#3873), against approved records, dark then light, at 1440 and at phone width: Otto changed how
// hard it thinks from Medium to High and turned off fast mode, each line with Undo and a gap
// between the two; then each undone, as the record says it. Undo says what it is doing while it
// runs, sends the line's change, and says a refusal in the engine's words. The items are the engine
// client's (packages/engine-client/src/fold/transcript.ts); Undo's answer is the fixture's. Then its
// own daily run limit (#4319), lowered and set for the first time, the same way.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, EngineLine, LimitLowered } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, settle, SIZES, type Theme } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const lines = (undone: boolean): EngineLine[] => [
  {
    kind: "run-setting-changed",
    botId: "otto",
    changeId: "c1",
    setting: "effort",
    from: "medium",
    to: "high",
    undone,
  },
  { kind: "run-setting-changed", botId: "otto", changeId: "c2", setting: "fast", undone },
];

/** Otto lowered its limit from 20 to 10; and, in another chat, set a first one of 10. */
const limits = (undone: boolean): LimitLowered[] => {
  const line = { kind: "run-limit-lowered" as const, botId: "otto", to: 10, undone };
  return [
    { ...line, changeId: "c3", from: 20 },
    { ...line, changeId: "c4" },
  ];
};

/** The lines after the task's last message. */
async function withLines(page: Page, shown: (EngineLine | LimitLowered)[], theme: Theme = "dark") {
  await openFixture(page, OPEN, theme);
  await onEngine(page);
  await page.evaluate(
    ({ task, lines }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => {
        const transcript = state.transcripts[task]!;
        const at = (transcript.items.at(-1)?.timestamp ?? 0) + 60_000;
        const items = lines.map((line, n) => ({
          id: `run-setting-${n}`,
          role: "system" as const,
          timestamp: at,
          blocks: [],
          model: null,
          messageId: `run-setting-${n}`,
          ...(line.kind === "run-limit-lowered" ? { limitLowered: line } : { engineLine: line }),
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
    { task: TASK, lines: shown },
  );
  const found = page.getByTestId("engine-line");
  await expect(found).toHaveCount(shown.length);
  return found;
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
      if (type !== "undoRunSetting") return invoke(command);
      undos.push({ type, botId, changeId });
      if (refusal === null) return new Promise(() => {});
      throw new Error(refusal);
    };
  }, refusal);
}

const shoot = async (page: Page, found: ReturnType<Page["getByTestId"]>, name: string) => {
  await found.last().scrollIntoViewIfNeeded();
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(page).toHaveScreenshot(name);
};

const CHANGED = [
  "Otto changed how hard it thinks from Medium to High.",
  "Otto turned off fast mode.",
];

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  for (const theme of ["dark", "light"] as const) {
    test.describe(`A bot's effort and fast mode lines on the engine at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#3873: a change to how hard the bot thinks and fast mode turned off are Clawtrate's lines with Undo", async ({
        page,
      }) => {
        const found = await withLines(page, lines(false), theme);
        await expect(found.getByRole("status")).toHaveText(CHANGED);
        for (const n of [0, 1]) {
          await expect(found.nth(n).getByRole("button")).toHaveText(["Undo"]);
          await expect(found.nth(n).getByRole("button")).toHaveAccessibleName(
            `Undo: ${CHANGED[n]}`,
          );
        }
        const [first, second] = [
          await found.nth(0).boundingBox(),
          await found.nth(1).boundingBox(),
        ];
        expect(second!.y - (first!.y + first!.height)).toBeGreaterThanOrEqual(6);
        await shoot(page, found, `engine-run-setting-lines-${theme}-${size.name}.png`);
      });

      test("#3873: each undone, as the record says, with no Undo left", async ({ page }) => {
        const found = await withLines(page, lines(true), theme);
        await expect(found.getByRole("status")).toHaveText([
          "Otto thinks at Medium again.",
          "Fast mode is on again.",
        ]);
        await expect(found.getByRole("button")).toHaveCount(0);
        await shoot(page, found, `engine-run-setting-lines-undone-${theme}-${size.name}.png`);
      });

      test("#4319: a daily run limit the bot lowered, or set for the first time, is Clawtrate's line with Undo, and says so once undone", async ({
        page,
      }) => {
        const found = await withLines(page, limits(false), theme);
        await expect(found.getByRole("status")).toHaveText([
          "Otto lowered its daily run limit from 20 to 10.",
          "Otto set its daily run limit to 10.",
        ]);
        await expect(found.getByRole("button")).toHaveText(["Undo", "Undo"]);
        await shoot(page, found, `engine-run-limit-lines-${theme}-${size.name}.png`);
        const undone = await withLines(page, limits(true), theme);
        await expect(undone.getByRole("status")).toHaveText([
          "Otto's daily run limit is 20 again.",
          "Otto's daily run limit is off again.",
        ]);
        await expect(undone.getByRole("button")).toHaveCount(0);
        await shoot(page, undone, `engine-run-limit-lines-undone-${theme}-${size.name}.png`);
      });
    });
  }
}

test.describe("Undo on a bot's effort and fast mode lines", () => {
  test.use(contextFor(SIZES[0]!));

  test("#3873: says what it is putting back while it runs, sends the line's change, and says a refusal after the line", async ({
    page,
  }) => {
    const found = await withLines(page, lines(false));
    await undoAnswers(page, null);
    await found.nth(0).getByRole("button", { name: /^Undo/ }).click();
    await expect(found.nth(0).getByRole("status")).toHaveText("Putting back how hard Otto thinks…");
    await found.nth(1).getByRole("button", { name: /^Undo/ }).click();
    await expect(found.nth(1).getByRole("status")).toHaveText("Turning fast mode back on…");
    await expect(found.getByRole("button")).toHaveCount(0);
    const sent = await page.evaluate(() => (window as unknown as { undos: unknown[] }).undos);
    expect(sent).toEqual([
      { type: "undoRunSetting", botId: "otto", changeId: "c1" },
      { type: "undoRunSetting", botId: "otto", changeId: "c2" },
    ]);

    const refusal =
      "That setting changed after this, so Undo would lose the newer change. It was left as it is.";
    const again = (await withLines(page, lines(false))).nth(0);
    await undoAnswers(page, refusal);
    await again.getByRole("button", { name: /^Undo/ }).click();
    await expect(again.getByRole("status")).toHaveText(
      `${CHANGED[0]} Undo didn't go through: ${refusal}`,
    );
    await expect(again.getByRole("button")).toHaveCount(0);
  });
});
