// The runs a run's messages to other bots started, each as the engine's record says what a person's
// Stop did to it (#2619), dark at desktop and phone width. Under a stopped run's note: two stopped
// with it, one cancelled before it started and one that had already ended. Beside a run that
// completed or failed instead: each run's own line, the reply or the failed card as ever, which on
// the engine says why from the failure's kind (#3031). Two runs of one bot as each settles, a bot
// with no name, and runs with none recorded as before.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, paintedFinal, SIZES } from "./fixture.ts";

const KEY = "agent:otto:disk-space";
type Handoff = { taskId: string; botId: string; stop: string };
type Change = { state?: string; error?: { message: string; kind: string | null } | null };

/** The fixture's stopped run, changed: its handoffs (null for none), and how it ended. */
async function change(page: Page, handoffs: Handoff[] | null, ended: Change = {}) {
  await page.evaluate(
    ({ key, handoffs, ended }) => {
      type Held = { runs: Record<string, unknown>[] };
      type State = { transcripts: Record<string, Held> };
      type Fixture = { clawtrateFixture: { setState(change: (state: State) => State): void } };
      (window as unknown as Fixture).clawtrateFixture.setState((state) => {
        const held = state.transcripts[key]!;
        // The scene's run is its last.
        const runs = held.runs.map((run, n) => {
          if (n !== held.runs.length - 1) return run;
          const { handoffs: _, ...rest } = run;
          return { ...rest, ...ended, ...(handoffs === null ? {} : { handoffs }) };
        });
        return { ...state, transcripts: { ...state.transcripts, [key]: { ...held, runs } } };
      });
    },
    { key: KEY, handoffs, ended },
  );
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
}

/** The connection put on the engine: the scene's own is a gateway's. */
async function onEngine(page: Page) {
  await page.evaluate(() => {
    type State = { connection: Record<string, unknown> };
    type Fixture = { clawtrateFixture: { setState(change: (state: State) => State): void } };
    (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, engine: true, computer: "this Mac" },
    }));
  });
}

const open = (page: Page) =>
  openFixture(page, `scene=run-stopped-handoffs&${OTTO_DISK}&panel=closed`, "dark");
const FAILED = {
  state: "failed",
  error: { message: "claude exited with code 1", kind: "process-ended" },
};
const pip = (taskId: string, stop: string) => ({ taskId, botId: "pip", stop });

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  test.describe(`stop note on the engine ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("names each run's outcome under the note", async ({ page }) => {
      await open(page);
      const lines = page.getByTestId("stop-note").getByTestId("stopped-with");
      await expect(lines.getByRole("listitem")).toHaveText([
        "Stopped with it: Marlow's run for this message and Pip's run for this message.",
        "Cancelled Quartermaster of the Family Calendar and Errands's run for this message before it started.",
        "Juniper's run for this message had already ended.",
      ]);
      const outcomes = lines.getByTestId("stop-handoff");
      await expect(outcomes).toHaveCount(4);
      for (const [n, [bot, outcome]] of [
        ["marlow", "stopped"],
        ["pip", "stopped"],
        ["quartermaster", "cancelled"],
        ["clawtrate-main-bot", "finished"],
      ].entries()) {
        await expect(outcomes.nth(n)).toHaveAttribute("data-bot-id", bot!);
        await expect(outcomes.nth(n)).toHaveAttribute("data-outcome", outcome!);
      }
      await paintedFinal(page);
      await expect(page).toHaveScreenshot(`stop-handoffs-dark-${size.name}.png`);
    });

    test("two runs of one bot each settle on their own, with no line left from before", async ({
      page,
    }) => {
      await open(page);
      const outcomes = page.getByTestId("stop-handoff");
      const steps: [string[], string[]][] = [
        [
          ["pending", "pending"],
          ["Asked Pip to stop.", "Asked Pip to stop."],
        ],
        [
          ["pending", "stopped", "pending"],
          [
            "Stopped with it: Pip's run for this message.",
            "Asked Pip to stop.",
            "Asked Pip to stop.",
          ],
        ],
        [
          ["pending", "stopped", "stopped"],
          [
            "Stopped with it: Pip's run for this message and Pip's run for this message.",
            "Asked Pip to stop.",
          ],
        ],
      ];
      for (const [stops, words] of steps) {
        await change(
          page,
          stops.map((stop, n) => pip(`task-${n + 1}`, stop)),
        );
        await expect(page.getByTestId("stopped-with").getByRole("listitem")).toHaveText(words);
        await expect(outcomes).toHaveCount(stops.length);
      }
      await expect(outcomes.nth(0)).toHaveAttribute("data-outcome", "stopped");
      await expect(outcomes.nth(1)).toHaveAttribute("data-outcome", "stopped");
      await expect(outcomes.nth(2)).toHaveAttribute("data-outcome", "pending");
      await paintedFinal(page);
      await expect(page).toHaveScreenshot(`stop-handoffs-one-bot-dark-${size.name}.png`);

      // Opened anew on the same record: each run once.
      await open(page);
      await change(page, [
        pip("task-1", "pending"),
        pip("task-2", "stopped"),
        pip("task-3", "stopped"),
      ]);
      await expect(page.getByTestId("stopped-with").getByRole("listitem")).toHaveText(steps[2]![1]);
      await expect(outcomes).toHaveCount(3);
    });

    test("beside a failed run: its card as ever, the runs once, nothing says it was stopped", async ({
      page,
    }) => {
      await open(page);
      await onEngine(page);
      await change(page, [pip("task-1", "stopped"), pip("task-2", "uncertain")], FAILED);
      await expect(page.getByTestId("turn-error")).toContainText(
        "The agent program stopped before the turn finished.",
      );
      await expect(page.getByTestId("stop-note")).toHaveCount(0);
      const note = page.getByTestId("handoff-note");
      await expect(note).toHaveCount(1);
      await expect(note.getByRole("listitem")).toHaveText([
        "Pip's run for this message stopped.",
        "Couldn't confirm whether Pip's run for this message stopped.",
      ]);
      await expect(note.locator(".glyph")).toHaveCount(0);
      await expect(note).not.toContainText("Stopped with it");
      await paintedFinal(page);
      await expect(page).toHaveScreenshot(`stop-handoffs-failed-dark-${size.name}.png`);

      // Its card dismissed: the runs stay, once.
      await page.getByRole("button", { name: "Dismiss this error" }).click();
      await expect(page.getByTestId("turn-error-line")).toBeVisible();
      await expect(page.getByTestId("handoff-note")).toHaveCount(1);
      await expect(page.getByTestId("stop-handoff")).toHaveCount(2);
    });

    test("beside a completed run: its reply as ever, the runs once", async ({ page }) => {
      await open(page);
      await change(page, [pip("task-1", "stopped"), pip("task-2", "finished")], {
        state: "completed",
        error: null,
      });
      await expect(page.getByTestId("stop-note")).toHaveCount(0);
      await expect(page.getByTestId("turn-error")).toHaveCount(0);
      await expect(page.getByTestId("handoff-note").getByRole("listitem")).toHaveText([
        "Pip's run for this message stopped.",
        "Pip's run for this message had already ended.",
      ]);
      await paintedFinal(page);
      await expect(page).toHaveScreenshot(`stop-handoffs-completed-dark-${size.name}.png`);
    });

    test("a bot with no name here is another bot, and no id is shown or spoken", async ({
      page,
    }) => {
      await open(page);
      await change(page, [
        { taskId: "task-1", botId: "b_test_gone", stop: "finished" },
        { taskId: "task-2", botId: "b_test_gone", stop: "uncertain" },
      ]);
      await expect(page.getByTestId("stopped-with").getByRole("listitem")).toHaveText([
        "Another bot's run for this message had already ended.",
        "Couldn't confirm whether another bot's run for this message stopped.",
      ]);
      await expect(page.locator("body")).not.toContainText("b_test_gone");
      expect(
        await page.evaluate(() =>
          [...document.querySelectorAll("[aria-label], [title]")].some((each) =>
            `${each.getAttribute("aria-label")} ${each.getAttribute("title")}`.includes(
              "b_test_gone",
            ),
          ),
        ),
      ).toBe(false);
      await paintedFinal(page);
      await expect(page).toHaveScreenshot(`stop-handoffs-no-name-dark-${size.name}.png`);
    });

    test("beside a failure of another kind: its reason is under Details", async ({ page }) => {
      await open(page);
      await onEngine(page);
      await change(page, [pip("task-1", "stopped")], {
        state: "failed",
        error: { message: "Codex ended the turn early (max_tokens)", kind: "other" },
      });
      await expect(page.getByTestId("turn-error")).toContainText("The reason is under Details.");
      await paintedFinal(page);
      await expect(page).toHaveScreenshot(`stop-handoffs-failed-other-dark-${size.name}.png`);
    });

    test("runs with none recorded end as before: stopped, failed, completed", async ({ page }) => {
      await open(page);
      await change(page, null);
      await expect(page.getByTestId("stop-note")).toHaveCount(1);
      await expect(page.getByTestId("stopped-with")).toHaveCount(0);
      await change(page, null, FAILED);
      await expect(page.getByTestId("turn-error")).toBeVisible();
      await expect(page.getByTestId("handoff-note")).toHaveCount(0);
      await expect(page.getByTestId("stop-handoff")).toHaveCount(0);
      await change(page, null, { state: "completed", error: null });
      await expect(page.getByTestId("turn-error")).toHaveCount(0);
      await expect(page.getByTestId("stop-note")).toHaveCount(0);
      await expect(page.getByTestId("handoff-note")).toHaveCount(0);
    });
  });
}
