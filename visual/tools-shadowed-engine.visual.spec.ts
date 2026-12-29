// The line that says a bot can't use Clawtrate's tools, on the engine, against approved
// baselines: at the end of Otto's task, for each program that says its tool servers' state, dark
// and light at 1440 and dark at phone width. The item is the engine client's
// (packages/engine-client/src/fold/transcript.ts). And the line that says what a bot does by itself
// while it asks before changes, which the engine writes in words.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, EngineLine } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, settle, SIZES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const PROGRAMS = [
  ["claude", "Claude Code"],
  ["codex", "Codex"],
] as const;

/** The line after the task's last message, as the engine client folds it. */
async function withLine(page: Page, theme: "dark" | "light", line: EngineLine | string) {
  await openFixture(page, OPEN, theme);
  await onEngine(page);
  await page.evaluate(
    ({ task, line }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => {
        const transcript = state.transcripts[task]!;
        const at = (transcript.items.at(-1)?.timestamp ?? 0) + 60_000;
        const item = {
          id: "tools-shadowed",
          role: "system" as const,
          timestamp: at,
          blocks: typeof line === "string" ? [{ kind: "text" as const, text: line }] : [],
          model: null,
          messageId: "tools-shadowed",
          ...(typeof line === "string" ? {} : { engineLine: line }),
        };
        return {
          ...state,
          transcripts: {
            ...state.transcripts,
            [task]: { ...transcript, items: [...transcript.items, item] },
          },
        };
      });
    },
    { task: TASK, line },
  );
}

const scenes = [
  [SIZES.find(({ name }) => name === "1440")!, "dark"],
  [SIZES.find(({ name }) => name === "1440")!, "light"],
  [SIZES.find(({ name }) => name === "phone")!, "dark"],
] as const;

for (const [size, theme] of scenes) {
  for (const [agent, program] of PROGRAMS) {
    test.describe(`The tools line for ${program} at ${size.name} in ${theme}`, () => {
      test.use(contextFor(size, theme));
      test(`#3190: says Otto can't use Clawtrate's tools and what to change in ${program}`, async ({
        page,
      }) => {
        await withLine(page, theme, { kind: "tools-shadowed", agent });
        const line = page.getByTestId("engine-line");
        await expect(line).toHaveText(
          `Otto can't use Clawtrate's tools: ${program} has another tool server named “clawtrate”. ` +
            `Rename or remove that server in ${program}'s settings.`,
        );
        // At the end of the conversation, in view: the transcript has settled on it.
        await expect(line).toBeInViewport();
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(
          `engine-tools-shadowed-${agent}-${theme}-${size.name}.png`,
        );
      });
    });
  }
  test.describe(`The line for a bot that asks first at ${size.name} in ${theme}`, () => {
    test.use(contextFor(size, theme));
    test("#6641: says what Otto does by itself and when it asks", async ({ page }) => {
      const words =
        "With Ask before changes on, Otto can answer by itself and read most files on the " +
        "computer it runs on, and asks before it changes files or runs a command.";
      await withLine(page, theme, words);
      await expect(page.getByText(words)).toBeInViewport();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-asks-without-${theme}-${size.name}.png`);
    });
  });
}
