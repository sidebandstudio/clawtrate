// A bot's own changes to its routines, in its task on the engine (#4118), against approved records,
// dark then light, at 1440 and at phone width: Otto paused one, resumed one, changed when one runs
// and another's message, and removed one, each line with Undo; then each undone, as the record says
// it; and Undo refused, in the engine's words, with Undo kept beside a refusal that says what to
// delete first (#4168), beside a change of kind said in its line. The items are the engine client's
// (packages/engine-client/src/fold/transcript.ts); Undo's answer is the fixture's.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, EngineLine } from "../packages/core/src/index.ts";
import { contextFor, expect, NOW, openFixture, settle, SIZES, type Theme } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

type Change = Extract<EngineLine, { kind: "routine-changed" }>["change"];
const CHANGES: [Change, string][] = [
  ["paused", "Disk report"],
  ["resumed", "Morning backup check"],
  ["schedule", "Weekly log cleanup"],
  ["message", "Certificate expiry watch"],
  ["removed", "Old snapshot sweep"],
];

const lines = (undone: boolean): EngineLine[] =>
  CHANGES.map(([change, name], n) => ({
    kind: "routine-changed",
    checkInId: `routine-${n}`,
    messageId: `line-${n}`,
    name,
    change,
    ...(change === "removed" ? { until: NOW.getTime() + 30 * 60_000 } : {}),
    undone,
  }));

/** The lines after the task's last message. */
async function withLines(page: Page, shown: EngineLine[], theme: Theme = "dark") {
  await openFixture(page, OPEN, theme);
  await onEngine(page);
  await page.evaluate(
    ({ task, lines }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => {
        const transcript = state.transcripts[task]!;
        const at = (transcript.items.at(-1)?.timestamp ?? 0) + 60_000;
        const items = lines.map((engineLine) => ({
          id: (engineLine as { messageId: string }).messageId,
          role: "system" as const,
          timestamp: at,
          blocks: [],
          model: null,
          messageId: (engineLine as { messageId: string }).messageId,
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
    { task: TASK, lines: shown },
  );
  const found = page.getByTestId("engine-line");
  await expect(found).toHaveCount(shown.length);
  return found;
}

/** Undo's answer from the fixture: never, or this refusal, with the engine's kind when given. */
async function undoAnswers(page: Page, refusal: string | null, kind?: string) {
  await page.evaluate(
    ({ refusal, kind }) => {
      const fixture = (
        window as unknown as { clawtrateFixture: { invoke: (c: unknown) => Promise<unknown> } }
      ).clawtrateFixture;
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = async (command: unknown) => {
        if ((command as { type: string }).type !== "undoRoutineChange") return invoke(command);
        if (refusal === null) return new Promise(() => {});
        throw Object.assign(new Error(refusal), kind === undefined ? {} : { kind });
      };
    },
    { refusal, kind },
  );
}

const shoot = async (page: Page, found: ReturnType<Page["getByTestId"]>, name: string) => {
  await found.last().scrollIntoViewIfNeeded();
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(page).toHaveScreenshot(name);
};

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  for (const theme of ["dark", "light"] as const) {
    test.describe(`A bot's routine lines on the engine at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));

      if (!size.phone || theme === "dark") {
        test("#6711: the scheduled row keeps the original time and opens the renamed routine", async ({
          page,
        }) => {
          await openFixture(page, OPEN + "&routines=on", theme);
          await onEngine(page);
          await page.evaluate((key) => {
            const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
            clawtrateFixture.setState((state) => {
              const chat = state.transcripts[key]!;
              const routine = state.routines.routines.find((each) => each.id === "routine-backup")!;
              const made = {
                id: "saved-routine",
                messageId: "saved-routine",
                role: "system" as const,
                model: null,
                timestamp: (chat.items.at(-1)?.timestamp ?? 0) + 60_000,
                blocks: [],
                routineMade: {
                  routineId: routine.id,
                  name: "Report",
                  schedule: { ...routine.schedule, expr: "15 8 * * *", tz: "America/New_York" },
                  firstRunAt: Date.UTC(2027, 0, 1, 13, 15),
                  text: "Check that the backup finished and compare its size with last week.",
                },
              };
              return {
                ...state,
                transcripts: {
                  ...state.transcripts,
                  [key]: { ...chat, items: [...chat.items, made] },
                },
              };
            });
          }, TASK);
          const line = page.getByTestId("routine-made-line");
          const summary = line.locator("summary");
          await expect(summary).toHaveText("Scheduled “Report” · Every day at 8:15 AM, New York");
          await summary.click();
          await expect(line).toContainText("First run: Jan 1, 2027 at 8:15 AM");
          await expect(line).toContainText(
            "Now “Nightly backup check”: Every day at 3:30 AM, New York",
          );
          const open = line.getByRole("button", { name: "Open routine" });
          await expect(open).toBeVisible();
          await shoot(page, line, `engine-routine-made-${theme}-${size.name}.png`);
          await open.click();
          await expect(
            page
              .getByTestId("routines-view")
              .getByRole("heading", { name: "Nightly backup check", exact: true }),
          ).toBeVisible();
        });
      }

      test("#4118: each change of a bot's own routine is Clawtrate's line with Undo", async ({
        page,
      }) => {
        const found = await withLines(page, lines(false), theme);
        await expect(found.getByRole("status")).toHaveText([
          "Otto paused the routine “Disk report”.",
          "Otto resumed the routine “Morning backup check”.",
          "Otto changed when the routine “Weekly log cleanup” runs.",
          "Otto changed the message of the routine “Certificate expiry watch”.",
          "Otto removed the routine “Old snapshot sweep”.",
        ]);
        for (const n of [0, 1, 2, 3, 4]) {
          await expect(found.nth(n).getByRole("button")).toHaveText(["Undo"]);
        }
        await expect(found.first().getByRole("button")).toHaveAccessibleName(
          "Undo: Otto paused the routine “Disk report”.",
        );
        await shoot(page, found, `engine-routine-lines-${theme}-${size.name}.png`);
      });

      test("#4118: each undone, as the record says, with no Undo left", async ({ page }) => {
        const found = await withLines(page, lines(true), theme);
        await expect(found.getByRole("status")).toHaveText([
          "“Disk report” is on again.",
          "“Morning backup check” is paused again.",
          "“Weekly log cleanup” runs as it did before.",
          "“Certificate expiry watch” has its earlier message again.",
          "“Old snapshot sweep” is back.",
        ]);
        await expect(found.getByRole("button")).toHaveCount(0);
        await shoot(page, found, `engine-routine-lines-undone-${theme}-${size.name}.png`);
      });

      test("#4118: Undo refused, in the engine's words, after the line", async ({ page }) => {
        const refusal = "The routine has changed since, so there is nothing to undo.";
        const found = await withLines(page, lines(false).slice(2, 3), theme);
        await undoAnswers(page, refusal);
        await found.getByRole("button", { name: /^Undo/ }).click();
        await expect(found.getByRole("status")).toHaveText(
          `Otto changed when the routine “Weekly log cleanup” runs. Undo didn't go through: ${refusal}`,
        );
        await expect(found.getByRole("button")).toHaveCount(0);
        await shoot(page, found, `engine-routine-lines-refused-${theme}-${size.name}.png`);
      });

      test("#4168: a change of kind said in its line, and a refused Undo that says what to delete first beside its Undo", async ({
        page,
      }) => {
        const [, , schedule, , removed] = lines(false);
        const changed = { ...schedule!, kinds: { from: "once", to: "days" } } as EngineLine;
        const found = await withLines(page, [changed, removed!], theme);
        const refusal =
          "The chat its briefs go to has another brief routine now, “Evening brief”. Delete that one, " +
          "and Undo works again. A removed routine can be put back for an hour.";
        await undoAnswers(page, refusal, "undo-blocked");
        await found.nth(1).getByRole("button", { name: /^Undo/ }).click();
        await expect(found.getByRole("status")).toHaveText([
          "Otto changed when the routine “Weekly log cleanup” runs: now on set days each week, " +
            "instead of once.",
          `Otto removed the routine “Old snapshot sweep”. Undo didn't go through: ${refusal}`,
        ]);
        await expect(found.nth(1).getByRole("button")).toHaveText(["Undo"]);
        await shoot(page, found, `engine-routine-lines-blocked-${theme}-${size.name}.png`);
      });
    });
  }
}

test.describe("Undo on a bot's routine line", () => {
  test.use(contextFor(SIZES[0]!));

  test("#4118: says it is putting the routine back while it runs, and sends the line's message", async ({
    page,
  }) => {
    const found = (await withLines(page, lines(false))).first();
    await undoAnswers(page, null);
    await found.getByRole("button", { name: /^Undo/ }).click();
    await expect(found.getByRole("status")).toHaveText("Putting back “Disk report”…");
    await expect(found.getByRole("button")).toHaveCount(0);
  });

  test("#4118: only a routine's last line offers Undo, and a removed one's only while it is kept", async ({
    page,
  }) => {
    const [paused] = lines(false);
    const again: EngineLine = {
      ...(paused as Extract<EngineLine, { kind: "routine-changed" }>),
      messageId: "line-again",
      change: "resumed",
    };
    const gone: EngineLine = {
      ...(lines(false)[4] as Extract<EngineLine, { kind: "routine-changed" }>),
      until: NOW.getTime() - 60_000,
    };
    const found = await withLines(page, [paused!, again, gone]);
    await expect(found.nth(0).getByRole("button")).toHaveCount(0);
    await expect(found.nth(1).getByRole("button")).toHaveText(["Undo"]);
    await expect(found.nth(2).getByRole("button")).toHaveCount(0);
  });
});
