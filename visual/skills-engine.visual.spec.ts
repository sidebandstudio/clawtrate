// A bot's skills on the engine, against approved baselines, dark, at 1440 and at phone width: the
// lines that say a skill wasn't set up, at the end of Otto's task, and the "/" menu with Otto's own
// skill first and marked. The items and rows are the engine client's (packages/engine-client/src/
// fold/transcript.ts, commands/menus.ts); the fixture answers the menu's read.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, EngineLine, MenuRow } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, settle, SIZES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const LINES: EngineLine[] = [
  { kind: "skill-left", reason: "place", name: null, path: ".agents/skills" },
  {
    kind: "skill-left",
    reason: "in-the-way",
    name: "disk-report",
    path: ".claude/skills/disk-report",
  },
  { kind: "skill-left", reason: "in-the-way", name: null, path: ".claude/skills/Disk-Report" },
  { kind: "skills-left", count: 3 },
];

const ROWS: MenuRow[] = [
  {
    kind: "skill",
    name: "disk-report",
    description: "Write up what is using the disk",
    insert: "/disk-report",
    source: "bot",
  },
  {
    kind: "skill",
    name: "plan",
    description: "Plan the work first",
    insert: "/plan",
    source: "agent",
  },
  {
    kind: "command",
    name: "review",
    description: "Review the changes",
    insert: "/review",
    source: "agent",
  },
];

/** The engine's lines after the task's last message, as the engine client folds them. */
async function withLines(page: Page) {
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
    { task: TASK, lines: LINES },
  );
}

/** The "/" menu open on the engine, its rows the engine client's. */
async function slashMenu(page: Page) {
  await openFixture(page, OPEN);
  await onEngine(page);
  await page.evaluate((rows) => {
    const fixture = (
      window as unknown as { clawtrateFixture: { invoke: (c: unknown) => Promise<unknown> } }
    ).clawtrateFixture;
    const invoke = fixture.invoke.bind(fixture);
    fixture.invoke = async (command: unknown) => {
      const each = command as { type: string; trigger?: string };
      return each.type === "readComposerMenu" && each.trigger === "/" ? rows : invoke(command);
    };
  }, ROWS);
  await page.getByTestId("composer-input").click();
  await page.keyboard.type("/");
  await expect(page.getByTestId("composer-menu-row")).toHaveCount(ROWS.length);
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A bot's skills on the engine at ${size.name}`, () => {
    test.use(contextFor(size));

    test("the lines that say a skill wasn't set up", async ({ page }) => {
      await withLines(page);
      const lines = page.getByTestId("engine-line");
      await expect(lines).toHaveCount(LINES.length);
      await expect(lines.first()).toHaveText("Otto's skills couldn't be set up in .agents/skills.");
      await lines.last().scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-skill-lines-dark-${size.name}.png`);
    });

    test('the "/" menu with the bot\'s own skill first', async ({ page }) => {
      await slashMenu(page);
      const rows = page.getByTestId("composer-menu-row");
      await expect(rows.first().locator(".composer-menu-tag")).toHaveText("Otto's own");
      await expect(rows.nth(1).locator(".composer-menu-tag")).toHaveCount(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-skills-menu-dark-${size.name}.png`);
    });
  });
}
