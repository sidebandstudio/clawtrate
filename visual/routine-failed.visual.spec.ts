// Run now on a routine's failed run, in its chat and on its page under Routines.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, NOW, pictureOnly, SIZES } from "./fixture.ts";
import { onEngine, OPEN, TASK, type Fixture } from "./link-chips-helpers.ts";

const NAME = "Nightly backup check";

const ran = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.filter(
        (each) => each.type === "runRoutineNow",
      ).length,
  );

for (const size of [SIZES.find((each) => each.name === "1440")!, SIZES.find((each) => each.phone)!])
  test.describe(`#5276: a routine's failed run, ${size.name}`, () => {
    test.use({ ...contextFor(size, "dark"), timezoneId: "UTC" });
    test.beforeEach(({ page }) => page.clock.setFixedTime(NOW));

    test("#5276: its card in the chat runs the routine, and doesn't offer Try again", async ({
      page,
    }) => {
      await page.goto(`/?${OPEN}&theme=dark&routines=on`);
      await page.locator(".app").waitFor();
      await expect(page.getByTestId("transcript").locator(".msg").first()).toBeVisible();
      await onEngine(page);
      await page.evaluate((key) => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => {
          const chat = state.transcripts[key]!;
          const routine = state.routines.routines.find((each) => each.id === "routine-backup")!;
          const at = routine.lastRunAt!;
          const asked = {
            id: "routine-message",
            messageId: "routine-message",
            role: "user" as const,
            timestamp: at,
            model: null,
            blocks: [{ kind: "text" as const, text: "Check last night's backup finished." }],
            sender: "check-in" as const,
            routineId: routine.id,
          };
          const run = {
            ...chat.runs[0]!,
            id: "routine-run",
            state: "failed" as const,
            outcomeKnown: true,
            anchorItemId: asked.id,
            anchorKeyed: true as const,
            messageId: null,
            startedAt: at,
            endedAt: at + 60_000,
            text: "",
            steps: [],
            error: { message: "The model didn't answer within 120 seconds.", kind: "other" },
          };
          return {
            ...state,
            transcripts: {
              ...state.transcripts,
              [key]: { ...chat, items: [asked], runs: [run], outbox: [] },
            },
          };
        });
      }, TASK);
      const card = page.getByTestId("turn-error");
      await expect(card.getByRole("button", { name: "Try again" })).toHaveCount(0);
      const run = card.getByRole("button", { name: `Run now: ${NAME}` });
      await expect(run).toBeVisible();
      await expect(page.getByTestId("transcript")).toHaveScreenshot(
        `routine-failed-dark-${size.name}.png`,
      );
      await run.click();
      await expect(run).toHaveCount(0);
      await expect(page.getByTestId("missed-run-started")).toContainText(NAME);
      expect(await ran(page)).toBe(1);
    });

    test("#6288: its card offers to send again what the person said into it, after Run now", async ({
      page,
    }) => {
      await page.goto(`/?${OPEN}&theme=dark&routines=on`);
      await page.locator(".app").waitFor();
      await expect(page.getByTestId("transcript").locator(".msg").first()).toBeVisible();
      await onEngine(page);
      await page.evaluate((key) => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => {
          const chat = state.transcripts[key]!;
          const routine = state.routines.routines.find((each) => each.id === "routine-backup")!;
          const at = routine.lastRunAt!;
          const item = (id: string, text: string, timestamp: number) => ({
            ...{ id, messageId: id, role: "user" as const, timestamp, model: null },
            blocks: [{ kind: "text" as const, text }],
          });
          const asked = {
            ...item("routine-message", "Check last night's backup finished.", at),
            ...{ sender: "check-in" as const, routineId: routine.id },
          };
          const said = {
            ...item("said", "Check the photos folder too.", at + 30_000),
            steered: true as const,
          };
          const run = {
            ...chat.runs[0]!,
            ...{ id: "routine-run", state: "failed" as const, outcomeKnown: true },
            ...{ anchorItemId: asked.id, anchorKeyed: true as const, messageId: null },
            ...{ startedAt: at, endedAt: at + 60_000, text: "", steps: [] },
            error: { message: "The model didn't answer within 120 seconds.", kind: "other" },
            said: { messageId: said.id, count: 1 },
          };
          const { accounts, connection } = state;
          const binding = {
            ...{ botId: "otto", provider: "opencode", account: "opencode:opencode" },
            model: "opencode/default",
          };
          return {
            ...state,
            connection: { ...connection, retryTargets: true, sendsSaidAgain: true },
            workMachines: [],
            accounts: {
              ...accounts,
              bindings: [...accounts.bindings.filter(({ botId }) => botId !== "otto"), binding],
            },
            transcripts: {
              ...state.transcripts,
              [key]: { ...chat, items: [asked, said], runs: [run], outbox: [] },
            },
          } as typeof state;
        });
      }, TASK);
      const card = page.getByTestId("turn-error");
      await expect(card.getByRole("button", { name: "Send your message again" })).toBeEnabled();
      await expect(card).toHaveScreenshot(`routine-failed-said-dark-${size.name}.png`);
    });

    test("#5276: its page under Routines runs it again", async ({ page }) => {
      await page.goto(`/?scene=main&theme=dark&access=admin&routines=on`);
      await page.locator(".app").waitFor();
      await onEngine(page);
      if (size.phone) await page.getByRole("button", { name: "Back to bots" }).click();
      await page.getByRole("button", { name: "Routines", exact: true }).click();
      const view = page.getByTestId("routines-view");
      await view.getByRole("button", { name: "History", exact: true }).click();
      await view
        .getByRole("button", { name: new RegExp(NAME) })
        .first()
        .click();
      const note = view.getByTestId("run-not-kept");
      await expect(note).toContainText("Failed");
      const run = note.getByRole("button", { name: `Run now: ${NAME}` });
      await expect(run).toBeVisible();
      await expect(view).toHaveScreenshot(`routine-failed-page-dark-${size.name}.png`);
      await run.click();
      await expect(run).toHaveCount(0);
      expect(await ran(page)).toBe(1);
    });

    test("#6498: after Run now, its page names the failed run's chat and the new run's", async ({
      page,
    }) => {
      await page.goto(`/?scene=main&theme=dark&access=admin&routines=on`);
      await page.locator(".app").waitFor();
      await onEngine(page);
      // The engine's client says which run a press started, and the chat it is in.
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: Fixture & {
            invoke(command: { type: string }): Promise<Record<string, unknown>>;
          };
        };
        const invoke = clawtrateFixture.invoke.bind(clawtrateFixture);
        const key = "agent:otto:retry";
        let runId: unknown;
        clawtrateFixture.invoke = async (command) => {
          const answer = await invoke(command);
          if (command.type === "runRoutineNow") {
            ({ runId } = answer);
            clawtrateFixture.setState((state) => {
              const chats = state.tasksByBot.otto!;
              const chat = { ...chats[0]!, key };
              return { ...state, tasksByBot: { ...state.tasksByBot, otto: [chat, ...chats] } };
            });
            return { ...answer, sessionKey: key };
          }
          if (command.type !== "readRoutineRuns" || runId === undefined) return answer;
          const runs = (answer.runs as { runId: string }[]).map((each) =>
            each.runId === runId ? { ...each, sessionKey: key, turn: "done" } : each,
          );
          return { ...answer, runs };
        };
      });
      if (size.phone) await page.getByRole("button", { name: "Back to bots" }).click();
      await page.getByRole("button", { name: "Routines", exact: true }).click();
      const view = page.getByTestId("routines-view");
      await view.getByRole("button", { name: "History", exact: true }).click();
      await view
        .getByRole("button", { name: new RegExp(NAME) })
        .first()
        .click();
      await view.getByRole("button", { name: `Run now: ${NAME}` }).click();
      await expect(view.getByTestId("missed-run-started")).toContainText("New run: Done");
      await expect(view.getByRole("button", { name: "Open failed run's chat" })).toBeVisible();
      await expect(view.getByRole("button", { name: "Open new run's chat" })).toBeVisible();
      expect(await ran(page)).toBe(1);
      await pictureOnly(view).toHaveScreenshot(`routine-retried-page-dark-${size.name}.png`);
    });
  });
