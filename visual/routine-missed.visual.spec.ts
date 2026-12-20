import { test, type Page } from "@playwright/test";
import type { TranscriptItem } from "../packages/core/src/index.ts";
import { contextFor, expect, SIZES, type Theme } from "./fixture.ts";
import { OPEN, TASK, type Fixture } from "./link-chips-helpers.ts";

// Already Sunday in the viewer's zone, still Saturday in New York.
const now = Date.parse("2026-12-20T02:00:00Z");
const old = 'The routine "Earlier" was missed at 2026-12-18 07:30 (America/New_York).';
const earlier: TranscriptItem = {
  id: "old",
  messageId: "old",
  timestamp: now,
  role: "system",
  model: null,
  blocks: [{ kind: "text", text: old }],
};
const longName = "Check the overnight backups and send the list of files that need another copy";

function missed(day: number, name: string): TranscriptItem {
  return {
    id: `miss-${day}`,
    messageId: `miss-${day}`,
    timestamp: now,
    role: "system",
    model: null,
    blocks: [
      {
        kind: "text",
        text: `The routine "${name}" was missed at 2026-12-${day} 07:30 (America/New_York).`,
      },
    ],
    missedRun: {
      kind: "routine-missed",
      routineId: `routine-${day}`,
      name,
      dueAt: Date.UTC(2026, 11, day, 12, 30),
      wallAt: Date.UTC(2026, 11, day, 7, 30),
      timeZone: "America/New_York",
    },
  };
}

async function open(page: Page, theme: Theme, computer: string, items: TranscriptItem[]) {
  await page.clock.install({ time: now - 60_000 });
  await page.clock.pauseAt(now);
  await page.goto(`/?${OPEN}&theme=${theme}`);
  await page.locator(".app").waitFor();
  await page.evaluate(() => document.fonts.ready);
  await page.clock.runFor(400);
  await expect(page.getByTestId("transcript").locator(".msg").first()).toBeVisible();
  await page.evaluate(
    ({ task, computer, items }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const chat = state.transcripts[task]!;
        return {
          ...state,
          connection: { ...state.connection, engine: true, computer },
          transcripts: {
            ...state.transcripts,
            [task]: { ...chat, items },
          },
        };
      });
    },
    { task: TASK, computer, items },
  );
  await page.clock.runFor(400);
}

for (const theme of ["dark", "light"] as const) {
  test.describe(`#3612: missed routines in ${theme}`, () => {
    test.use({ ...contextFor(SIZES[0]!, theme), timezoneId: "UTC" });
    test("#3612: days and clocks are the routine's, and older messages stay as written", async ({
      page,
    }) => {
      const elsewhere = missed(17, "A_B");
      elsewhere.missedRun!.timeZone = "Unknown/Zone";
      await open(page, theme, "this computer", [
        earlier,
        missed(11, "Weekly report"),
        missed(12, "Last week"),
        missed(16, "Garden"),
        elsewhere,
        missed(18, "Morning brief"),
        missed(19, "Backups"),
      ]);
      await expect(page.getByText(old, { exact: true })).toBeVisible();
      await expect(page.getByText("was missed at")).toHaveCount(1);
      await expect(page.getByTestId("engine-line")).toHaveText([
        "“Weekly report” didn't run Dec 11: This computer was away at 7:30 AM.",
        "“Last week” didn't run Saturday: This computer was away at 7:30 AM.",
        "“Garden” didn't run Wednesday: This computer was away at 7:30 AM.",
        "“A_B” didn't run Dec 17: This computer was away at 7:30 AM.",
        "“Morning brief” didn't run yesterday: This computer was away at 7:30 AM.",
        "“Backups” didn't run today: This computer was away at 7:30 AM.",
      ]);
      await expect(page.getByTestId("transcript")).toHaveScreenshot(
        `routine-missed-${theme}-1440.png`,
      );
    });
    test.describe("phone width", () => {
      test.use(
        contextFor(
          SIZES.find((size) => size.width === 390)!,
          theme,
        ),
      );
      test("#3612: a long routine name wraps with the other computer's name", async ({ page }) => {
        await open(page, theme, "Garden studio", [earlier, missed(18, longName)]);
        const line = page.getByTestId("engine-line");
        await expect(line).toHaveText(
          `“${longName}” didn't run yesterday: Garden studio was away at 7:30 AM.`,
        );
        await expect(line).toBeInViewport();
        expect(
          await line.evaluate(
            (el) =>
              el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth,
          ),
        ).toBe(true);
        await expect(page.getByTestId("transcript")).toHaveScreenshot(
          `routine-missed-${theme}-phone.png`,
        );
      });
    });
  });
}
