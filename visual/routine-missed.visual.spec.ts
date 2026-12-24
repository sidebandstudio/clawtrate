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

function missed(day: number, name: string, routineId = `routine-${day}`): TranscriptItem {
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
      routineId,
      name,
      dueAt: Date.UTC(2026, 11, day, 12, 30),
      wallAt: Date.UTC(2026, 11, day, 7, 30),
      timeZone: "America/New_York",
    },
  };
}

async function open(
  page: Page,
  theme: Theme,
  computer: string,
  items: TranscriptItem[],
  more = "",
) {
  await page.clock.install({ time: now - 60_000 });
  await page.clock.pauseAt(now);
  await page.goto(`/?${OPEN}&theme=${theme}${more}`);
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
          connection: {
            ...state.connection,
            engine: true,
            computer,
            // Only this computer's own engine lets the app in as its owner.
            scopes: state.connection.scopes.filter(
              (scope) => scope !== "owner" || computer.startsWith("this "),
            ),
          },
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
        "“Weekly report” didn't run Dec 11: this computer was asleep or Clawtrate was closed at 7:30 AM.",
        "“Last week” didn't run Saturday: this computer was asleep or Clawtrate was closed at 7:30 AM.",
        "“Garden” didn't run Wednesday: this computer was asleep or Clawtrate was closed at 7:30 AM.",
        "“A_B” didn't run Dec 17: this computer was asleep or Clawtrate was closed at 7:30 AM.",
        "“Morning brief” didn't run yesterday: this computer was asleep or Clawtrate was closed at 7:30 AM.",
        "“Backups” didn't run today: this computer was asleep or Clawtrate was closed at 7:30 AM.",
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

// Otto's own backup check, missed twice: only the newest line runs it, and only until it runs.
for (const size of [SIZES.find((each) => each.name === "1440")!, SIZES.find((each) => each.phone)!])
  test.describe(`#5255: a missed routine run from its line, ${size.name}`, () => {
    test.use({ ...contextFor(size, "dark"), timezoneId: "UTC" });
    test("#5255: Run now stands on the newest missed line, and goes once the routine runs", async ({
      page,
    }) => {
      const name = "Nightly backup check";
      await open(
        page,
        "dark",
        "this Mac",
        [missed(16, name, "routine-backup"), missed(19, name, "routine-backup")],
        "&routines=on",
      );
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => ({
          ...state,
          routines: {
            ...state.routines,
            routines: state.routines.routines.map((each) =>
              each.id === "routine-backup"
                ? { ...each, lastStatus: "skipped", lastSkip: "missed", lastError: null }
                : each,
            ),
          },
        }));
      });
      const lines = page.getByTestId("engine-line");
      const run = lines.getByRole("button", { name: `Run now: ${name}` });
      await expect(run).toHaveCount(1);
      await expect(lines.last()).toContainText(`“${name}” didn't run today`);
      await expect(lines.last().getByRole("button")).toHaveCount(1);
      await expect(page.getByTestId("transcript")).toHaveScreenshot(
        `routine-missed-run-dark-${size.name}.png`,
      );
      await run.click();
      await expect(run).toBeDisabled();
      await expect(page.getByTestId("run-note")).toHaveText("Starting…");
      await page.clock.runFor(400);
      await expect(run).toHaveCount(0);
      // The chat says that it runs, where the press was.
      await expect(page.getByTestId("missed-run-started")).toHaveText(`Running ${name}`);
      await expect(page.getByTestId("missed-run-note")).toBeFocused();
      await expect(page.getByTestId("transcript")).toHaveScreenshot(
        `routine-missed-started-dark-${size.name}.png`,
      );
      const sent = await page.evaluate(
        () =>
          (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.filter(
            (each) => each.type === "runRoutineNow",
          ).length,
      );
      expect(sent).toBe(1);
    });
  });
