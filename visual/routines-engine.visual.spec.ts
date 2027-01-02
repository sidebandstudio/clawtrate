// The Routines page on the engine against approved baselines, dark, at 1440 and at phone width:
// the list with one routine on and one brought over paused, and a routine's page. The fixture's
// state is made the engine's by its one flag, its routines as the engine's client folds its
// check-ins (packages/engine-client/src/commands/routines.ts): each run a task of its own, nothing
// delivered elsewhere. The routines are the fixture's, made up.
import { test, type Page } from "@playwright/test";
import type { ClawtrateBridge, ClawtrateState, RoutineRuns } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, picture, pictureOnly, settle, SIZES } from "./fixture.ts";
import type { Fixture } from "./link-chips-helpers.ts";

const view = (page: Page) => page.getByTestId("routines-view");

type RunScene =
  | "spring"
  | "no-brief"
  | "time-limit"
  | "confirm"
  | "unread"
  | "helper"
  | "held"
  | "waiting"
  | "file"
  | "failed"
  | "skipped"
  | "limited"
  | "folder"
  | "waits";

async function onEngine(page: Page, scene?: RunScene) {
  await page.evaluate((scene) => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: ClawtrateBridge & {
        setState(change: (state: ClawtrateState) => ClawtrateState): void;
      };
    };
    // A run as the engine's client gives it: when, how it went and why, and nothing more.
    const invoke = clawtrateFixture.invoke.bind(clawtrateFixture);
    let unread = scene === "unread";
    clawtrateFixture.invoke = (async (command: { type: string }) => {
      if (command.type === "readRoutineTeam" && unread) {
        unread = false;
        throw new Error("The engine didn't answer in time.");
      }
      if (command.type === "readRoutineTeam" && (scene === "confirm" || scene === "unread"))
        return {
          status: "read",
          hold: {
            kind: "team-lost",
            reason: "The original team chat couldn't be confirmed, so nothing was sent.",
          },
          changes: [],
          chat: null,
          mayRun: false,
          resume: { refused: "Check the team again." },
          confirmation: { chat: "Garden plans", lead: "Pip", proof: "reviewed" },
        };
      const answer = await invoke(command as never);
      if (command.type === "readRunConversation" && scene === "helper") {
        return {
          status: "kept",
          message: "Check the orders with Pip.",
          messageCut: false,
          waiting: false,
          items: [],
          omitted: 0,
        };
      }
      if (command.type === "readRunConversation" && (scene === "waiting" || scene === "file")) {
        const waiting = scene === "waiting";
        const item = { role: "assistant", timestamp: null, model: null };
        return {
          status: "kept",
          message: waiting ? "Ask which notes to include." : "Send me yesterday's notes.",
          messageCut: false,
          waiting,
          items: waiting
            ? []
            : [
                {
                  ...item,
                  id: "file",
                  blocks: [{ kind: "text", text: "" }],
                  files: [
                    {
                      artifactId: "notes",
                      name: "Notes.md",
                      mimeType: "text/markdown",
                      sizeBytes: 832,
                    },
                  ],
                },
                {
                  ...item,
                  id: "reply",
                  blocks: [{ kind: "text", text: "Here are **yesterday's notes**." }],
                },
              ],
          ...(!waiting && { readThrough: 12 }),
          omitted: 0,
        };
      }
      if (command.type !== "readRoutineRuns") return answer;
      if (scene === "folder") return { nextOffset: null, runs: [] };
      const { runs, nextOffset } = answer as RoutineRuns;
      if (scene === "held") {
        const [latest, previous] = runs;
        return {
          nextOffset: null,
          runs: [
            {
              ...latest,
              status: "skipped",
              sessionKey: null,
              error: "the last run is waiting for you.",
            },
            { ...previous, manual: false, turn: "running", waiting: true, sessionKey: "notes" },
          ],
        };
      }
      if (scene === "limited")
        return {
          nextOffset: null,
          runs: [
            {
              ...runs[0],
              status: "skipped",
              skip: "run-limit",
              sessionKey: null,
              error: "Its bot had used its 20 runs for the day.",
              summary: null,
            },
          ],
        };
      const reasons = {
        error: "That bot is not ready.",
        skipped: "Its last run has not finished.",
      };
      return {
        nextOffset,
        runs: runs.map((run, index) => ({
          ...run,
          ...(scene && run.status === "ok"
            ? scene === "waiting" && index === 0
              ? { turn: "running", waiting: true }
              : { turn: "done" }
            : {}),
          ...(scene === "helper" &&
            index === 0 && {
              turn: "running",
              waiting: true,
              waitingSessionKey: "agent:pip:birthday",
            }),
          completion: null,
          error: run.status === "error" || run.status === "skipped" ? reasons[run.status] : null,
          summary: null,
          durationMs: null,
          model: null,
          provider: null,
          inputTokens: null,
          outputTokens: null,
          totalTokens: null,
          manual: false,
        })),
      };
    }) as ClawtrateBridge["invoke"];
    clawtrateFixture.setState((state) => ({
      ...state,
      ...(scene === "waits" && {
        workMachines: [
          { id: "laptop", name: "Spare laptop", connected: false, lastSeenAt: Date.now() },
        ],
      }),
      bots: state.bots.map((bot) =>
        scene === "folder" && bot.id === "pip"
          ? { ...bot, missingFolder: "/Volumes/Work/Clawtrate/bots/pip" }
          : bot,
      ),
      // The engine inside this app: its owner, on this Mac.
      connection: {
        ...state.connection,
        engine: true,
        computer: "this Mac",
        scopes: [...state.connection.scopes, "owner"],
      },
      routines: {
        ...state.routines,
        routines: state.routines.routines
          .filter((each) => each.name === "Morning digest" || each.name === "Plan the week")
          .filter((each) => scene !== "spring" || each.name === "Morning digest")
          .map((each) => {
            const paused = each.name === "Plan the week";
            const { sharedSessionKey: _, ...rest } = each;
            return {
              ...rest,
              payload: "agentTurn" as const,
              target: "isolated" as const,
              delivery: "none" as const,
              deliveryChannel: null,
              canRecreate: true,
              gated: false,
              runningAt: null,
              updatedAt: null,
              enabled: !paused,
              ...(!paused && scene === "no-brief"
                ? {
                    purpose: "brief" as const,
                    target: "other" as const,
                    sharedSessionKey: "garden",
                    lastStatus: "ok" as const,
                    lastTurn: "no-brief" as const,
                  }
                : {}),
              ...(!paused && scene === "time-limit"
                ? { lastStatus: "ok" as const, lastTurn: "time-limit" as const }
                : {}),
              ...(!paused && scene === "held" ? { lastStatus: "skipped" as const } : {}),
              ...(!paused &&
                scene === "helper" && {
                  lastTurn: "running" as const,
                  waitingSessionKey: "agent:pip:birthday",
                  waitingOnHelper: true as const,
                }),
              ...(!paused && (scene === "waiting" || scene === "held")
                ? { lastTurn: "running" as const, waitingSessionKey: "notes" }
                : {}),
              // Sent for their bots' computer, which isn't connected; the one-time one is off since.
              ...(scene === "waits" ? { lastTurn: "running" as const, waitsFor: "laptop" } : {}),
              nextRunAt: paused ? null : each.nextRunAt,
              ...(scene === "spring" && {
                schedule: { ...each.schedule, expr: "30 2 * * *", tz: "America/New_York" },
                nextRunAt: Date.parse("2027-03-14T07:30:00Z"),
                lastRunAt: null,
                lastStatus: null,
              }),
              ...(paused &&
                (scene === "confirm" || scene === "unread") && {
                  pausedReason: "team-lost" as const,
                  lastStatus: "error" as const,
                  lastFailure: "not-started" as const,
                  target: "other" as const,
                  sharedSessionKey: "garden",
                }),
              // A one-time routine its bot's daily limit skipped: off, with no run made, and marked
              // as not run.
              ...(paused && (scene === "limited" || scene === "waits")
                ? {
                    schedule: {
                      kind: "at" as const,
                      at: new Date(Date.now() - 3_600_000).toISOString(),
                      expr: null,
                      tz: null,
                      everyMs: null,
                      name: null,
                    },
                  }
                : {}),
              ...(paused && scene === "limited"
                ? {
                    lastStatus: "skipped" as const,
                    lastSkip: "run-limit" as const,
                    notRun: "run-limit" as const,
                  }
                : {}),
              // A one-time routine due an hour ago, its bot's folder missing since.
              ...(paused && scene === "folder"
                ? {
                    enabled: true,
                    nextRunAt: Date.now() - 3_600_000,
                    schedule: {
                      kind: "at" as const,
                      at: new Date(Date.now() - 3_600_000).toISOString(),
                      expr: null,
                      tz: null,
                      everyMs: null,
                      name: null,
                    },
                    lastRunAt: null,
                    lastStatus: null,
                  }
                : {}),
            };
          }),
      },
    }));
  }, scene);
}

async function routines(page: Page, phone: boolean, scene?: RunScene) {
  await openFixture(page, "scene=main&routines=on&access=admin");
  await onEngine(page, scene);
  if (phone) await page.getByRole("button", { name: "Back to bots" }).click();
  await page.getByRole("button", { name: "Routines", exact: true }).click();
  await expect(view(page).getByTestId("routine-row")).toHaveCount(2);
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`Routines on the engine at ${size.name}`, () => {
    test.use(contextFor(size));
    const phone = size.phone === true;

    test("#6503: both editors and Calendar show the shifted Sunday run", async ({ page }) => {
      await page.clock.setFixedTime(new Date("2027-03-13T17:00:00Z"));
      await page.goto("/?scene=main&routines=on&access=admin&theme=dark");
      await page.locator(".app").waitFor();
      await page.evaluate(() => document.fonts.ready);
      await onEngine(page, "spring");
      if (phone) await page.getByRole("button", { name: "Back to bots" }).click();
      await page.getByRole("button", { name: "Routines", exact: true }).click();
      const panel = view(page);
      const capture = async (scene: string) => {
        await page.mouse.move(0, 0);
        await settle(page);
        await pictureOnly(page).toHaveScreenshot(`routine-clock-${scene}-dark-${size.name}.png`);
      };
      const editor = page.getByTestId("routine-editor");
      const checkEditor = async (from: "schedule" | "calendar") => {
        const time = editor.getByLabel("Time", { exact: true });
        const preview = editor.getByTestId("preview");
        await expect(time).toHaveValue("02:30");
        await expect(preview).toContainText("Next run · Sun Mar 14 at 3:30 AM");
        await preview.scrollIntoViewIfNeeded();
        await expect(time).toBeInViewport();
        await expect(preview).toBeInViewport();
        await capture(`editor-${from}`);
        await editor.getByRole("button", { name: "Cancel", exact: true }).click();
        await expect(editor).toBeHidden();
      };

      const row = panel.getByTestId("routine-row").filter({ hasText: "Morning digest" });
      await row.locator(".r-row-main").click();
      await checkEditor("schedule");
      await panel.getByRole("button", { name: "Calendar", exact: true }).click();
      await panel.getByRole("radio", { name: "3 days" }).click();
      const event = (when: string) =>
        panel.getByRole("button", { name: `Morning digest, Marlow, ${when}`, exact: true });
      const sunday = event("Sun Mar 14 3:30 AM");
      const monday = event("Mon Mar 15 2:30 AM");
      await expect(panel.getByTestId("occurrence")).toHaveCount(2);
      await expect(sunday.locator("time")).toHaveAttribute("datetime", "2027-03-14T07:30:00.000Z");
      await expect(monday.locator("time")).toHaveAttribute("datetime", "2027-03-15T06:30:00.000Z");
      await expect(sunday.locator("time")).toHaveText("3:30 AM");
      await expect(monday.locator("time")).toHaveText("2:30 AM");
      await expect(sunday).toBeInViewport();
      await expect(monday).toBeInViewport();
      await capture("calendar");
      await sunday.click();
      await checkEditor("calendar");
      const changes = await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        return clawtrateFixture.sent
          .map(({ type }) => type)
          .filter((type) => /^(create|update|set|run|remove|restore)(Brief)?Routine/u.test(type));
      });
      expect(changes).toEqual([]);
    });

    test("#6494: the routine row says when a finished run posted no brief", async ({ page }) => {
      await routines(page, phone, "no-brief");
      const row = view(page).getByTestId("routine-row").filter({ hasText: "Morning digest" });
      await expect(row.getByText(/Last run posted no brief/)).toBeVisible();
      await expect(row).toHaveScreenshot(`routine-no-brief-dark-${size.name}.png`);
    });

    test("#9533: the routine row says when the time limit stopped its last run", async ({
      page,
    }) => {
      await routines(page, phone, "time-limit");
      const row = view(page).getByTestId("routine-row").filter({ hasText: "Morning digest" });
      await expect(row.getByText(/Last run stopped at the time limit/)).toBeVisible();
      await expect(row).toHaveScreenshot(`routine-time-limit-dark-${size.name}.png`);
    });

    test("#6496: a held routine shows the chat and lead before the person keeps using the team", async ({
      page,
    }) => {
      await routines(page, phone, "confirm");
      await view(page).getByRole("button", { name: "Runs and details for Plan the week" }).click();
      const state = view(page).getByTestId("routine-state");
      await expect(state.getByRole("button", { name: "Keep using this team" })).toBeEnabled();
      await expect(state).toContainText(
        "It posts in Garden plans, and Pip leads. The team may have changed since you scheduled it.",
      );
      await picture(page, `routine-confirm-team-dark-${size.name}.png`);
    });

    test("#6658: a held routine whose team couldn't be checked says why, and Try again brings its way back", async ({
      page,
    }) => {
      await routines(page, phone, "unread");
      await view(page).getByRole("button", { name: "Runs and details for Plan the week" }).click();
      const failed = view(page).getByTestId("read-error");
      const keep = view(page).getByRole("button", { name: "Keep using this team" });
      await expect(failed).toContainText(
        "Couldn't check the original team chat. The engine didn't answer in time.",
      );
      await expect(failed.getByRole("button", { name: "Try again" })).toBeInViewport();
      await expect(view(page).getByTestId("routine-state")).toContainText("Paused.");
      await expect(keep).toHaveCount(0);
      await page.mouse.move(0, 0);
      await settle(page);
      await pictureOnly(page).toHaveScreenshot(`routine-team-unread-dark-${size.name}.png`);
      await failed.getByRole("button", { name: "Try again" }).click();
      await expect(keep).toBeEnabled();
      await expect(failed).toHaveCount(0);
    });

    test("the list: one on, one paused, each with its switch", async ({ page }) => {
      await routines(page, phone);
      const switches = view(page).getByRole("switch");
      await expect(switches).toHaveCount(2);
      await expect(view(page).getByRole("switch", { checked: true })).toHaveCount(1);
      await expect(view(page).getByTestId("check-in-summary")).toHaveCount(0);
      await expect(view(page).getByTestId("routines-local")).toBeVisible();
      await picture(page, `routines-engine-list-dark-${size.name}.png`);
    });

    test("#5030: a one-time routine that waits for its bot's folder says so on its row and its page, and leads to the bot's chat", async ({
      page,
    }) => {
      await routines(page, phone, "folder");
      const waits = view(page).getByTestId("routine-folder-wait");
      await expect(waits).toContainText(/^Was due today at .+ It runs once Pip's folder is back\./);
      await picture(page, `routines-engine-folder-dark-${size.name}.png`);
      await view(page)
        .getByTestId("routine-row")
        .filter({ hasText: "Plan the week" })
        .locator(".r-row-main")
        .click();
      await page
        .getByTestId("routine-editor")
        .getByRole("button", { name: "Runs and details" })
        .click();
      const state = view(page).getByTestId("routine-state");
      await expect(state).toContainText("It runs once Pip's folder is back.");
      await picture(page, `routines-engine-folder-page-dark-${size.name}.png`);
      await state.getByRole("button", { name: "Open chat" }).click();
      await expect(page.getByTestId("missing-folder")).toBeVisible();
    });

    test("#5030: the calendar has that routine at the time it was due, and says it hasn't run yet", async ({
      page,
    }) => {
      await routines(page, phone, "folder");
      await view(page).getByRole("button", { name: "Calendar", exact: true }).click();
      const due = view(page).getByTestId("occurrence").filter({ hasText: "Plan the week" });
      await expect(due.getByText("Not run yet")).toBeVisible();
      await picture(page, `routines-engine-folder-calendar-dark-${size.name}.png`);
    });

    test("a routine's page", async ({ page }) => {
      await routines(page, phone);
      await view(page)
        .getByTestId("routine-row")
        .filter({ hasText: "Morning digest" })
        .locator(".r-row-main")
        .click();
      await page
        .getByTestId("routine-editor")
        .getByRole("button", { name: "Runs and details" })
        .click();
      await expect(view(page).getByTestId("run-row").first()).toBeVisible();
      await picture(page, `routines-engine-page-dark-${size.name}.png`);
    });

    test("#6493: a helper's approval opens its own chat from the schedule, runs and run detail", async ({
      page,
    }) => {
      const open = view(page).getByRole("button", { name: "Open Pip's chat" });
      for (const from of ["schedule", "runs", "detail"]) {
        await routines(page, phone, "helper");
        if (from !== "schedule") {
          await view(page)
            .getByRole("button", { name: /^Morning digest,/ })
            .click();
          await page
            .getByTestId("routine-editor")
            .getByRole("button", { name: "Runs and details" })
            .click();
        }
        if (from === "detail") {
          await view(page).getByTestId("run-row").first().click();
          await expect(view(page).getByText("Check the orders with Pip.")).toBeVisible();
        }
        await expect(open).toBeEnabled();
        if (from === "schedule") await picture(page, `routines-helper-dark-${size.name}.png`);
        await open.click();
        await expect(
          page.getByRole("button", { name: "Pip, Birthday dinner. Show details." }),
        ).toBeVisible();
      }
    });

    test("F-190: the routine list shows a run waiting for you", async ({ page }) => {
      await routines(page, phone, "waiting");
      await picture(page, `routines-waiting-list-dark-${size.name}.png`);
    });

    test("F-190: Runs shows the waiting chat and why the next run was skipped", async ({
      page,
    }) => {
      await routines(page, phone, "held");
      await view(page)
        .getByRole("button", { name: /^Morning digest,/ })
        .click();
      await page
        .getByTestId("routine-editor")
        .getByRole("button", { name: "Runs and details" })
        .click();
      await expect(view(page).getByTestId("run-row")).toHaveCount(2);
      await picture(page, `routines-waiting-runs-dark-${size.name}.png`);
    });

    test("#4808: a one-time routine its bot's daily limit skipped says it didn't run, with Run now", async ({
      page,
    }) => {
      await routines(page, phone, "limited");
      const once = view(page).getByTestId("routine-row").filter({ hasText: "Plan the week" });
      await expect(once.getByTestId("routine-not-run")).toContainText(
        "Didn't run: its bot had reached its daily run limit.",
      );
      await expect(once.getByRole("button", { name: "Run Plan the week now" })).toBeEnabled();
      await picture(page, `routines-limited-list-dark-${size.name}.png`);
    });

    test("#2532: with a bot's computer away, a routine's run says that it waits for it, also a one-time one's", async ({
      page,
    }) => {
      await routines(page, phone, "waits");
      for (const name of ["Morning digest", "Plan the week"]) {
        const row = view(page).getByTestId("routine-row").filter({ hasText: name });
        await expect(row).toContainText("Waiting for Spare laptop");
        await expect(row).not.toContainText("Running now");
      }
      await picture(page, `routines-waits-list-dark-${size.name}.png`);
    });

    test("#4319: one its bot's daily limit skipped says so, and a one-time one stays in the list", async ({
      page,
    }) => {
      await routines(page, phone, "limited");
      const once = view(page).getByTestId("routine-row").filter({ hasText: "Plan the week" });
      await once.getByRole("button", { name: "More for Plan the week" }).click();
      await expect(page.getByRole("menuitem", { name: "Run once now" })).toBeEnabled();
      await page.keyboard.press("Escape");
      await view(page)
        .getByRole("button", { name: /^Morning digest,/ })
        .click();
      await page
        .getByTestId("routine-editor")
        .getByRole("button", { name: "Runs and details" })
        .click();
      await expect(view(page).getByTestId("run-row")).toContainText(
        "Skipped: its bot had used its 20 runs for the day.",
      );
      await picture(page, `routines-limited-runs-dark-${size.name}.png`);
    });

    for (const scene of ["waiting", "file", "failed", "skipped"] as const) {
      test(`F-190: a routine run, ${scene}`, async ({ page }) => {
        await routines(page, phone, scene);
        await view(page)
          .getByRole("button", { name: /^Morning digest,/ })
          .click();
        await page
          .getByTestId("routine-editor")
          .getByRole("button", { name: "Runs and details" })
          .click();
        const index = scene === "failed" ? 2 : scene === "skipped" ? 3 : 0;
        await view(page).getByTestId("run-row").nth(index).click();
        await expect(
          view(page).getByTestId(index ? "run-not-kept" : "scheduled-message"),
        ).toBeVisible();
        await picture(page, `routines-run-${scene}-dark-${size.name}.png`);
      });
    }

    test("#5470: a run shown in full reads its chat once; one that waits for you doesn't", async ({
      page,
    }) => {
      const reads = () =>
        page.evaluate(() =>
          (
            window as unknown as {
              clawtrateFixture: { sent: Array<{ type: string; key?: string; opened?: boolean }> };
            }
          ).clawtrateFixture.sent.flatMap((each) =>
            each.type === "markTask" && each.opened && each.key?.includes(":cron:")
              ? [each.key]
              : [],
          ),
        );
      for (const scene of ["waiting", "file"] as const) {
        await routines(page, phone, scene);
        await view(page)
          .getByRole("button", { name: /^Morning digest,/ })
          .click();
        await page
          .getByTestId("routine-editor")
          .getByRole("button", { name: "Runs and details" })
          .click();
        await view(page).getByTestId("run-row").first().click();
        await expect(view(page).getByTestId("scheduled-message")).toBeVisible();
        if (scene === "waiting") expect(await reads()).toEqual([]);
        else await expect.poll(async () => (await reads()).length).toBe(1);
      }
      // Shown while the app's window is hidden, it waits until the window is back.
      const hide = (hidden: boolean) =>
        page.evaluate((hidden) => {
          const { clawtrateFixture } = window as unknown as {
            clawtrateFixture: { info: { kind: string } };
          };
          clawtrateFixture.info.kind = "desktop";
          const value = hidden ? "hidden" : "visible";
          Object.defineProperty(document, "visibilityState", { configurable: true, value });
          document.dispatchEvent(new Event("visibilitychange"));
        }, hidden);
      await view(page)
        .getByRole("button", { name: /^Back to Morning digest/ })
        .click();
      await hide(true);
      await view(page).getByTestId("run-row").nth(1).click();
      await expect(view(page).getByTestId("scheduled-message")).toBeVisible();
      expect(await reads()).toHaveLength(1);
      await hide(false);
      await expect.poll(async () => (await reads()).length).toBe(2);
    });
  });
}
