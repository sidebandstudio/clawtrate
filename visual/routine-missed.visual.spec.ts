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
          routines: { ...state.routines, listedOn: state.connection.hello },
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
        "“Weekly report” didn't run Dec 11: this computer was asleep or Clawtrate was closed at 7:30 AM New York time.",
        "“Last week” didn't run Saturday: this computer was asleep or Clawtrate was closed at 7:30 AM New York time.",
        "“Garden” didn't run Wednesday: this computer was asleep or Clawtrate was closed at 7:30 AM New York time.",
        "“A_B” didn't run Dec 17: this computer was asleep or Clawtrate was closed at 7:30 AM.",
        "“Morning brief” didn't run yesterday: this computer was asleep or Clawtrate was closed at 7:30 AM New York time.",
        "“Backups” didn't run today: this computer was asleep or Clawtrate was closed at 7:30 AM New York time.",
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
          `“${longName}” didn't run yesterday: Garden studio was away at 7:30 AM New York time.`,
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

async function backupReview(page: Page, name: string) {
  const chat = page.getByTestId("transcript");
  const review = chat.getByTestId("run-review");
  await expect(review).toHaveCount(1);
  await expect(review).toHaveAccessibleName(`What Run now runs: ${name}`);
  await expect(review.getByTestId("run-review-name")).toHaveText(name);
  await expect(review.getByTestId("run-review-text")).toHaveText(
    "Check last night's backup finished and that its size is in line with the week before.",
  );
  await expect(review.getByTestId("run-review-where")).toHaveText("Runs in a new chat with Otto");
  await expect(review).toContainText(
    "Runs the saved routine once and leaves its schedule as it is.",
  );
  const run = review.getByRole("button", { name: `Run now: ${name}`, exact: true });
  await expect(review.getByRole("button")).toHaveCount(1);
  await expect(run).toBeVisible();
  return run;
}

// Otto's own backup check, missed twice: only the newest line runs it, and only until it runs.
for (const size of [SIZES.find((each) => each.name === "1440")!, SIZES.find((each) => each.phone)!])
  test.describe(`#5255: a missed routine run from its line, ${size.name}`, () => {
    test.use({ ...contextFor(size, "dark"), timezoneId: "UTC" });
    test("#5255 #6501: only the newest notice shows the review, which goes when the run starts", async ({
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
      const run = await backupReview(page, name);
      const notice = (day: string) =>
        `“${name}” didn't run ${day}: this Mac was asleep or Clawtrate was closed at 7:30 AM New York time.`;
      const notices = [notice("Wednesday"), notice("today")];
      await expect(lines.or(run)).toHaveText([...notices, "Run now"]);
      const buttons = page.getByRole("button", { name: `Run now: ${name}`, exact: true });
      await expect(buttons).toHaveCount(1);
      await expect(page.getByTestId("transcript")).toHaveScreenshot(
        `routine-missed-run-dark-${size.name}.png`,
      );
      await run.click();
      await expect(run).toBeDisabled();
      await expect(page.getByTestId("run-note")).toHaveText("Starting…");
      await page.clock.runFor(400);
      await expect(buttons).toHaveCount(0);
      await expect(page.getByTestId("run-review")).toHaveCount(0);
      await expect(lines).toHaveText(notices);
      // The chat says that it runs, where the press was.
      await expect(page.getByTestId("missed-run-started")).toHaveText(`Running ${name}`);
      await expect(page.getByTestId("missed-run-note")).toBeFocused();
      await expect(page.getByTestId("transcript")).toHaveScreenshot(
        `routine-missed-started-dark-${size.name}.png`,
      );
      const sent = await page.evaluate(() =>
        (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.filter(
          (each) => each.type === "runRoutineNow",
        ),
      );
      expect(sent).toMatchObject([
        { id: "routine-backup", runGuard: expect.stringMatching(/^[0-9a-f]{64}$/u) },
      ]);
    });
  });

// The same check with files: a name far wider than the phone, and one of the two gone.
for (const size of [SIZES.find((each) => each.name === "1440")!, SIZES.find((each) => each.phone)!])
  test.describe(`#6698: the files of a missed routine's review, ${size.name}`, () => {
    test.use({ ...contextFor(size, "dark"), timezoneId: "UTC" });
    const name = "Nightly backup check";
    const long = `${"Overnight-backup-checklist-for-the-media-box-and-the-two-drives-in-the-garden-studio-".repeat(2)}final.xlsx`;
    const openWith = async (page: Page, files: string) => {
      const items = [missed(19, name, "routine-backup")];
      await open(page, "dark", "this Mac", items, `&routines=on&routinefiles=${files}`);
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
    };

    test("#6698: the review names the files its run is given, and a long name wraps inside it", async ({
      page,
    }) => {
      await openWith(page, "backup");
      await backupReview(page, name);
      const review = page.getByTestId("run-review");
      await expect(review.getByTestId("run-review-files")).toHaveText(`Files: ${long}, Sizes.csv`);
      expect(
        await review.evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth,
        ),
      ).toBe(true);
      await expect(page.getByTestId("transcript")).toHaveScreenshot(
        `routine-missed-files-dark-${size.name}.png`,
      );
    });

    test("#6698: with a file missing the review names it and offers no Run now", async ({
      page,
    }) => {
      await openWith(page, "backup-lost");
      const review = page.getByTestId("run-review");
      await expect(review.getByRole("status")).toHaveText(
        "Sizes.csv is missing. This routine won't run until you choose it again.",
      );
      await expect(review.getByRole("button")).toHaveText(["Check again"]);
      await expect(page.getByRole("button", { name: `Run now: ${name}` })).toHaveCount(0);
      await expect(page.getByTestId("transcript")).toHaveScreenshot(
        `routine-missed-file-gone-dark-${size.name}.png`,
      );
    });
  });

// A file of the check is gone, and a one-time run found its bot's computer away.
for (const size of [SIZES.find((each) => each.name === "1440")!, SIZES.find((each) => each.phone)!])
  test.describe(`#9532: a routine that couldn't run, ${size.name}`, () => {
    test.use({ ...contextFor(size, "dark"), timezoneId: "UTC" });
    test("#9532: the chat says why in the engine's words, and runs the one-time one on a press", async ({
      page,
    }) => {
      const gone =
        "“Shelf count” didn't run: Delivery.xlsx is missing. Choose it again in Routines.";
      const name = "Nightly backup check";
      const text = `“${name}” didn't run: Studio wasn't connected.`;
      const item = missed(20, name, "routine-backup");
      item.blocks = [{ kind: "text", text }];
      item.missedRun = { ...item.missedRun!, kind: "routine-away" };
      const lost: TranscriptItem = { ...earlier, blocks: [{ kind: "text", text: gone }] };
      await open(page, "dark", "this Mac", [lost, item], "&routines=on");
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => ({
          ...state,
          routines: {
            ...state.routines,
            routines: state.routines.routines.map((each) =>
              each.id === "routine-backup"
                ? {
                    ...each,
                    ...{ enabled: true, lastStatus: "skipped", lastSkip: "away" },
                    lastError: "Studio wasn't connected.",
                  }
                : each,
            ),
          },
        }));
      });
      await expect(page.getByText(gone, { exact: true })).toBeVisible();
      const run = await backupReview(page, name);
      await expect(page.getByTestId("engine-line").or(run)).toHaveText([text, "Run now"]);
      await expect(page.getByTestId("transcript")).toHaveScreenshot(
        `routine-not-started-dark-${size.name}.png`,
      );
    });
  });

// Otto's plan, used up when the check came due: one line, and Run now once its reset has passed.
for (const size of [SIZES.find((each) => each.name === "1440")!, SIZES.find((each) => each.phone)!])
  test.describe(`#5276: a routine whose bot's plan was used up, ${size.name}`, () => {
    test.use({ ...contextFor(size, "dark"), timezoneId: "UTC" });
    test("#5276 #6501: the line says when the plan resets and shows the review only then", async ({
      page,
    }) => {
      const name = "Nightly backup check";
      const until = now + 20 * 60_000;
      const item = missed(20, name, "routine-backup");
      const due = now - 30 * 60_000;
      item.blocks = [{ kind: "text", text: `“${name}” didn't run: Claude Code was used up.` }];
      item.missedRun = {
        ...item.missedRun!,
        ...{ kind: "routine-plan-out", dueAt: due, wallAt: due, timeZone: "UTC" },
        plan: { id: "claude", name: "Claude Code", until },
      };
      await open(page, "dark", "this Mac", [item], "&routines=on");
      await page.evaluate((until) => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => ({
          ...state,
          accounts: {
            ...state.accounts,
            accounts: [
              {
                ...state.accounts.accounts[0]!,
                ...{ id: "claude:claude", subscription: "claude", provider: "claude", label: null },
                out: { until, skips: true },
              },
            ],
            bindings: state.accounts.bindings.map((each) =>
              each.botId === "otto" ? { ...each, account: "claude:claude" } : each,
            ),
          },
          routines: {
            ...state.routines,
            routines: state.routines.routines.map((each) =>
              each.id === "routine-backup"
                ? { ...each, lastStatus: "skipped", lastSkip: "plan-out", lastError: null }
                : each,
            ),
          },
        }));
      }, until);
      const line = page.getByTestId("engine-line");
      await expect(line).toHaveText(
        `“${name}” didn't run today: Claude Code is used up until 2:20 AM.`,
      );
      await expect(page.getByTestId("run-review")).toHaveCount(0);
      await expect(line.getByRole("button")).toHaveCount(0);
      await expect(page.getByRole("button", { name: `Run now: ${name}` })).toHaveCount(0);
      await expect(page.getByTestId("transcript")).toHaveScreenshot(
        `routine-plan-out-dark-${size.name}.png`,
      );
      await page.clock.runFor(20 * 60_000);
      const run = await backupReview(page, name);
      await expect(line.or(run)).toHaveText([
        `“${name}” didn't run today: Claude Code was used up until 2:20 AM.`,
        "Run now",
      ]);
      await expect(page.getByTestId("transcript")).toHaveScreenshot(
        `routine-plan-out-reset-dark-${size.name}.png`,
      );
    });
  });
