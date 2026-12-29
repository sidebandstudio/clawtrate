// The Routines view's behaviour in the fixture on the engine (docs/design/automation.md
// sections 3 to 8, 15), at the widths and themes it is drawn at. The fixture's routines are
// made up (apps/desktop/src/fixture/routines.ts); the same rows are checked against a real
// engine in e2e-engine/routines.spec.ts.
import { expect, test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { contextFor, moveTarget, openFixture, SIZES } from "./fixture.ts";
import { onEngine } from "./routines-helpers.ts";
import { pickFrom } from "../e2e/pick-from.ts";

// "Show sessions from other tools" on, so a routine's latest run is a row under its bot (F-193).
const ROUTINES = "scene=main&routines=on&others=show";
const size = (name: string) => SIZES.find((each) => each.name === name)!;
const view = (page: Page) => page.getByTestId("routines-view");
/** A bot's routine runs, listed with its tasks while it is the open bot. */
const rail = (page: Page, bot: string) =>
  page.getByRole("list", { name: `${bot}'s tasks` }).getByTestId("routine-task");
/** Open a bot from its row, so its tasks and routine runs are listed. */
const openBot = (page: Page, bot: string) =>
  page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${bot}(,|$)`) })
    .click();

async function open(page: Page, query = ROUTINES) {
  await openFixture(page, `${query}&access=read`, "light");
  await onEngine(page);
  // In one pane the rail is its own screen: back to it from the open conversation.
  const back = page.getByRole("button", { name: "Back to bots" });
  if (await back.isVisible().catch(() => false)) await back.click();
  await page.getByRole("button", { name: "Routines", exact: true }).click();
  await expect(view(page)).toBeVisible();
}

// Holds each read of older runs until the test settles it with settleOlder. "repeatOlder" answers
// the first page's runs again as the last page, as when every run on it is already listed.
async function holdOlder(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as {
      clawtrateFixture: { invoke: (command: unknown) => Promise<unknown> };
      passOlder?: () => void;
      repeatOlder?: () => void;
      failOlder?: () => void;
    };
    const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
    w.clawtrateFixture.invoke = (command) => {
      const each = command as { type: string; offset?: number };
      if (each.type === "readRoutineRuns" && (each.offset ?? 0) > 0)
        return new Promise((resolve, reject) => {
          w.passOlder = () => resolve(invoke(command));
          w.repeatOlder = () =>
            resolve(
              invoke({ ...each, offset: 0 }).then((first) => ({
                ...(first as object),
                nextOffset: null,
              })),
            );
          w.failOlder = () => reject(new Error("busy"));
        });
      return invoke(command);
    };
  });
}

const settleOlder = (page: Page, how: "passOlder" | "repeatOlder" | "failOlder") =>
  page.evaluate((name) => (window as unknown as Record<string, () => void>)[name]!(), how);

/** Change the fixture's routines as a `cron` event would: `source` is a function of them. */

async function change(page: Page, source: string) {
  await page.evaluate((source) => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      }
    ).clawtrateFixture;
    const next = new Function(`return ${source}`)() as (
      routines: ClawtrateState["routines"],
    ) => ClawtrateState["routines"];
    fixture.setState((state) => ({ ...state, routines: next(state.routines) }));
  }, source);
}

const sent = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
    ).clawtrateFixture.sent.map((each) => each.type),
  );

/** The Calendar tab, on its Day, 3 days or Week. */
async function calendarOf(page: Page, span: "Day" | "3 days" | "Week") {
  await view(page).getByRole("button", { name: "Calendar", exact: true }).click();
  await view(page).getByRole("radio", { name: span }).click();
}

const dayHeads = (page: Page) =>
  page.locator(".r-cal-dayhead").evaluateAll((heads) => heads.map((head) => head.textContent));

test.describe("1440", () => {
  test.use(contextFor(size("1440"), "light"));

  test("F-191 F-758: lists every bot's routines with schedule, zone, next and last run, and Paused", async ({
    page,
  }) => {
    await open(page);
    const row = (name: string) => view(page).getByTestId("routine-row").filter({ hasText: name });
    await expect(view(page).getByTestId("routine-row")).toHaveCount(8);
    const main = (name: string) => row(name).locator(".r-row-main");
    await expect(row("Morning digest")).toContainText("Marlow · Weekdays");
    await expect(main("Morning digest")).toHaveAccessibleName(
      /, Weekdays, next run tomorrow 8:00 AM, done today at 8:00 AM$/,
    );
    await expect(row("Nightly backup check")).toContainText("Last run failed");
    await expect(main("Nightly backup check")).toHaveAccessibleName(/last today, failed$/);
    await expect(view(page).getByRole("region", { name: "Paused" })).toContainText("Inbox tidy-up");
    await expect(row("Inbox tidy-up")).toContainText("Pip · Fridays");
    await expect(main("Send the draft to Sam")).toHaveAccessibleName(/no runs yet$/);
    await pickFrom(view(page).getByRole("button", { name: /^Bots: / }), "Otto");
    await expect(view(page).getByTestId("routine-row")).toHaveCount(3);
  });

  test("F-191: the Routines button is there with no routines and after a failed read, with Try again", async ({
    page,
  }) => {
    await open(page, "scene=main&routines=empty");
    await expect(view(page).getByTestId("routines-empty")).toContainText("No routines yet");
    await openFixture(page, "scene=main&routines=error", "light");
    await onEngine(page);
    await page.getByRole("button", { name: "Routines", exact: true }).click();
    const error = view(page).getByTestId("routines-error");
    await expect(error).toContainText("Couldn't load routines.");
    await error.getByRole("button", { name: "Try again" }).click();
    expect(await sent(page)).toContain("refreshRoutines");
  });

  test("F-191: more routines than kept are said, a bot the client does not hold still owns its routine, and one bot's are read in full", async ({
    page,
  }) => {
    await open(page, "scene=main&routines=truncated");
    await expect(view(page).getByTestId("routines-omitted")).toContainText(
      "Studio has 12 more routines than Clawtrate keeps.",
    );
    // Its bot, which the client does not hold, is named by its id.
    const ledger = view(page).getByTestId("routine-row").filter({ hasText: "Ledger export" });
    await expect(ledger).toContainText("ledger · ");
    await ledger.locator(".r-row-main").click();
    await expect(view(page).getByRole("heading", { name: "Ledger export" })).toBeVisible();
    await view(page).getByRole("button", { name: "Back to routines" }).click();
    await pickFrom(view(page).getByRole("button", { name: /^Bots: / }), "Otto");
    await expect(view(page).getByTestId("routine-row")).toHaveCount(3);
    expect(await sent(page)).toContain("readBotRoutines");
    // A new host target (as after a host restart, whose list counter starts again): read again.
    const reads = async () =>
      (await sent(page)).filter((type) => type === "readBotRoutines").length;
    const before = await reads();
    await moveTarget(page);
    await expect.poll(reads).toBe(before + 1);
  });

  test("F-558: a filtered bot deleted elsewhere keeps the filter while its own read can still list its routines", async ({
    page,
  }) => {
    // Quartermaster's one routine is beyond the capped list: only its own read lists it.
    await open(page, "scene=main&routines=truncated&routinehold=quartermaster");
    await pickFrom(
      view(page).getByRole("button", { name: /^Bots: / }),
      "Quartermaster of the Family Calendar and Errands",
    );
    await expect(view(page).getByLabel("Loading routines")).toBeVisible();
    await page.evaluate(() =>
      (
        window as unknown as {
          clawtrateFixture: {
            setState(f: (s: { bots: Array<{ id: string }> }) => unknown): void;
          };
        }
      ).clawtrateFixture.setState((state) => ({
        ...state,
        bots: state.bots.filter((bot) => bot.id !== "quartermaster"),
      })),
    );
    const picker = view(page).getByRole("button", { name: /^Bots: / });
    await expect(view(page).getByLabel("Loading routines")).toBeVisible();
    await expect(picker).toHaveAccessibleName("Bots: quartermaster");
    await page.evaluate(() =>
      (window as unknown as { releaseRoutineReads(): void }).releaseRoutineReads(),
    );
    await expect(view(page).getByTestId("routine-row")).toHaveCount(1);
    await expect(view(page).getByTestId("routine-row")).toContainText("Stores count");
    await expect(picker).toHaveAccessibleName("Bots: quartermaster");
    // All bots clears the filter.
    await pickFrom(picker, "All bots");
    await expect(picker).toHaveAccessibleName("Bots: All bots");
    await expect(
      view(page).getByTestId("routine-row").filter({ hasText: "Stores count" }),
    ).toHaveCount(0);
  });

  test("F-191: the bot filter confirms completeness only after a successful complete read", async ({
    page,
  }) => {
    const omitted = view(page).getByTestId("routines-omitted");
    const chooseOtto = () => pickFrom(view(page).getByRole("button", { name: /^Bots: / }), "Otto");
    await open(page, "scene=main&routines=truncated&routinehold=otto");
    await chooseOtto();
    await expect(view(page).getByLabel("Loading routines")).toBeVisible();
    await expect(omitted).not.toContainText("All of this bot's are shown.");
    await page.evaluate(() =>
      (window as unknown as { releaseRoutineReads(): void }).releaseRoutineReads(),
    );
    await expect(omitted).toContainText("All of this bot's are shown.");

    await open(page, "scene=main&routines=truncated&routinefail=otto");
    await chooseOtto();
    await expect(view(page)).toContainText("Couldn't load this bot's routines.");
    await expect(omitted).not.toContainText("All of this bot's are shown.");
  });

  test("F-188 F-353: a routine's page says its instruction, schedule, zone and next run", async ({
    page,
  }) => {
    await open(page);
    await view(page).getByTestId("routine-row").filter({ hasText: "Morning digest" }).click();
    await expect(view(page).getByRole("heading", { name: "Morning digest" })).toBeVisible();
    await expect(view(page)).toContainText(
      "Summarise the notes I added yesterday, and list anything I need to answer today.",
    );
    const facts = view(page).getByTestId("routine-facts");
    await expect(facts).toContainText("ScheduleWeekdays at 8:00 AM");
    await expect(facts.getByText("New York", { exact: true })).toBeVisible();
    await expect(facts).not.toContainText("America/New_York");
    await expect(view(page).getByTestId("routine-next")).toHaveText(
      "Tomorrow, Tue Nov 17, 8:00 AMNew York time",
    );
    await expect(facts).not.toContainText("Runs in");
    await expect(facts).not.toContainText("Triggers");
    // A routine in another zone gives the viewer's time too.
    await view(page).getByRole("button", { name: "Back to routines" }).click();
    await view(page).getByTestId("routine-row").filter({ hasText: "Plan the week" }).click();
    await expect(view(page).getByTestId("routine-next")).toContainText("your time");
    // A cron schedule given no zone is kept in this computer's.
    await view(page).getByRole("button", { name: "Back to routines" }).click();
    await view(page).getByTestId("routine-row").filter({ hasText: "Certificate renewal" }).click();
    await expect(facts.getByText("New York", { exact: true })).toBeVisible();
  });

  test("F-190: runs say how each ended, with usage, and open their conversation or say why there is none", async ({
    page,
  }) => {
    await open(page);
    await view(page).getByTestId("routine-row").filter({ hasText: "Morning digest" }).click();
    const runs = view(page).getByTestId("run-row");
    await expect(runs).toHaveCount(6);
    // A run says how it went and why; the engine keeps no duration, usage or model for it.
    await expect(runs.nth(0)).toHaveText(/Done$/u);
    await expect(runs.nth(2)).toContainText("Failed: That bot is not ready.");
    await expect(runs.nth(3)).toContainText("Skipped: Its last run has not finished.");
    await expect(view(page).getByTestId("run-list")).not.toContainText("tokens");
    await runs.nth(0).click();
    // The routine's message as it was sent, and the bot's answer in its task.
    const message = view(page).getByTestId("scheduled-message");
    await expect(message).toContainText("The routine's message, as it was sent");
    await expect(message).toContainText(
      "Summarise the notes I added yesterday, and list anything I need to answer today.",
    );
    await expect(view(page).getByTestId("run-view")).toContainText("Three notes from yesterday.");
    await expect(view(page).getByTestId("run-view")).not.toContainText("tokens");
    await expect(view(page).getByRole("button", { name: "All runs", exact: true })).toHaveCount(0);
    await view(page).getByRole("button", { name: "Back to Morning digest, all runs" }).click();
    await runs.nth(4).click();
    await expect(view(page).getByTestId("run-not-kept")).toContainText(
      "This run has no conversation to show.",
    );
    // The engine keeps no summary of a run: the run says so.
    await expect(view(page).getByTestId("run-summary")).toHaveText(
      "Studio recorded nothing this run returned.",
    );
  });

  test("F-190: a routine's runs that fail to load say so, with Try again", async ({ page }) => {
    await open(page, `${ROUTINES}&routinefail=routine-digest`);
    await view(page).getByTestId("routine-row").filter({ hasText: "Morning digest" }).click();
    const error = view(page).getByTestId("read-error");
    await expect(error).toContainText("Couldn't load runs.");
    await expect(error.getByRole("button", { name: "Try again" })).toBeVisible();
    await expect(view(page).getByTestId("no-runs")).toHaveCount(0);
  });

  test("F-355: a routine's page shows its 20 most recently finished runs, in the gateway's order", async ({
    page,
  }) => {
    await open(page, "scene=main&routines=many");
    await view(page).getByTestId("routine-row").filter({ hasText: "Morning digest" }).click();
    const rows = view(page).locator("[data-run-at]");
    await expect(rows).toHaveCount(20);
    const times = (await rows.evaluateAll((each) =>
      each.map((row) => Number(row.getAttribute("data-run-at"))),
    )) as number[];
    expect(times).toEqual([...times].sort((a, b) => b - a));
  });

  test("F-355: a host restart reads a routine's runs again, from the first page", async ({
    page,
  }) => {
    await open(page, "scene=main&routines=many");
    await view(page).getByTestId("routine-row").filter({ hasText: "Morning digest" }).click();
    await expect(view(page).locator("[data-run-at]")).toHaveCount(20);
    const reads = async () =>
      (await sent(page)).filter((type) => type === "readRoutineRuns").length;
    const before = await reads();
    await moveTarget(page);
    await expect.poll(reads).toBe(before + 1);
  });

  test("F-355: an older page that fails after the person left that routine is not announced", async ({
    page,
  }) => {
    await open(page, "scene=main&routines=many");
    await holdOlder(page);
    await view(page).getByTestId("routine-row").filter({ hasText: "Morning digest" }).click();
    await view(page).getByRole("button", { name: "Load older runs" }).click();
    await view(page).getByRole("button", { name: "Back to routines" }).click();
    await view(page)
      .getByTestId("routine-row")
      .filter({ hasNotText: "Morning digest" })
      .first()
      .click();
    await settleOlder(page, "failOlder");
    await page.waitForTimeout(300);
    await expect(page.getByTestId("b-announcer")).not.toHaveText("Couldn't load older runs.");
  });

  test("F-355: an older page that fails while the person reads one of the routine's runs is not announced", async ({
    page,
  }) => {
    await open(page, "scene=main&routines=many");
    await holdOlder(page);
    await view(page).getByTestId("routine-row").filter({ hasText: "Morning digest" }).click();
    await view(page).getByRole("button", { name: "Load older runs" }).click();
    await view(page).locator("[data-run-at]").first().click();
    await expect(
      view(page).getByRole("button", { name: "Back to Morning digest, all runs" }),
    ).toBeVisible();
    await settleOlder(page, "failOlder");
    await page.waitForTimeout(300);
    await expect(page.getByTestId("b-announcer")).not.toHaveText("Couldn't load older runs.");
  });

  test("F-355: an older page that finishes leaves focus where the person moved it", async ({
    page,
  }) => {
    await open(page, "scene=main&routines=many");
    await holdOlder(page);
    await view(page).getByTestId("routine-row").filter({ hasText: "Morning digest" }).click();
    const rows = view(page).locator("[data-run-at]");
    await expect(rows).toHaveCount(20);
    await view(page).getByRole("button", { name: "Load older runs" }).click();
    await rows.first().focus();
    await settleOlder(page, "failOlder");
    const retry = view(page).getByTestId("read-error").getByRole("button", { name: "Try again" });
    await expect(retry).toBeVisible();
    await expect(rows.first()).toBeFocused();

    await retry.click();
    await rows.first().focus();
    await settleOlder(page, "passOlder");
    await expect(rows).toHaveCount(27);
    await expect(rows.first()).toBeFocused();
  });

  test("F-355: a last older page with nothing new moves focus from its button to the last run", async ({
    page,
  }) => {
    await open(page, "scene=main&routines=many");
    await holdOlder(page);
    await view(page).getByTestId("routine-row").filter({ hasText: "Morning digest" }).click();
    const rows = view(page).locator("[data-run-at]");
    await expect(rows).toHaveCount(20);
    await view(page).getByRole("button", { name: "Load older runs" }).click();
    await settleOlder(page, "repeatOlder");
    await expect(view(page).getByRole("button", { name: /older runs/u })).toHaveCount(0);
    await expect(rows).toHaveCount(20);
    await expect(rows.last()).toBeFocused();
  });

  test("F-355: an older page leaves focus alone after the person clicks away from its button", async ({
    page,
  }) => {
    await open(page, "scene=main&routines=many");
    await holdOlder(page);
    await view(page).getByTestId("routine-row").filter({ hasText: "Morning digest" }).click();
    const rows = view(page).locator("[data-run-at]");
    await view(page).getByRole("button", { name: "Load older runs" }).click();
    // A click on an empty part of the sidebar: focus goes to the page itself.
    await page.locator("body").evaluate(() => (document.activeElement as HTMLElement).blur());
    await settleOlder(page, "passOlder");
    await expect(rows).toHaveCount(27);
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  });

  test("F-355: an older page that fails as the person opens a run is not announced over it", async ({
    page,
  }) => {
    await open(page, "scene=main&routines=many");
    await holdOlder(page);
    await view(page).getByTestId("routine-row").filter({ hasText: "Morning digest" }).click();
    await view(page).getByRole("button", { name: "Load older runs" }).click();
    // The run opens after the failure is queued and before the frame that would say it.
    await page.evaluate(() => {
      const frame = window.requestAnimationFrame;
      window.requestAnimationFrame = (callback) => {
        window.requestAnimationFrame = frame;
        document.querySelector<HTMLElement>("[data-run-at]")!.click();
        return frame(callback);
      };
      (window as unknown as { failOlder: () => void }).failOlder();
    });
    await expect(
      view(page).getByRole("button", { name: "Back to Morning digest, all runs" }),
    ).toBeVisible();
    await page.waitForTimeout(300);
    await expect(page.getByTestId("b-announcer")).not.toHaveText("Couldn't load older runs.");
  });

  test("F-355: Load older runs shows only while the gateway has another page, puts the older runs under the first 20, and a failed page keeps them with Try again", async ({
    page,
  }) => {
    const older = view(page).getByRole("button", { name: "Load older runs" });
    const rows = view(page).locator("[data-run-at]");
    const times = () =>
      rows.evaluateAll((each) => each.map((row) => Number(row.getAttribute("data-run-at"))));
    // Six runs: one page, nothing older.
    await open(page);
    await view(page).getByTestId("routine-row").filter({ hasText: "Morning digest" }).click();
    await expect(rows).toHaveCount(6);
    await expect(older).toHaveCount(0);

    await open(page, "scene=main&routines=many&olderruns=fail");
    await view(page).getByTestId("routine-row").filter({ hasText: "Morning digest" }).click();
    await expect(rows).toHaveCount(20);
    const first = await times();
    await older.click();
    const error = view(page).getByTestId("read-error");
    await expect(error).toContainText("Couldn't load older runs.");
    await expect(rows).toHaveCount(20);
    // Said aloud, and focus stays where the person can try again.
    await expect(page.getByTestId("b-announcer")).toHaveText("Couldn't load older runs.");
    await expect(error.getByRole("button", { name: "Try again" })).toBeFocused();
    await error.getByRole("button", { name: "Try again" }).click();
    await expect(rows).toHaveCount(27);
    await expect(error).toHaveCount(0);
    await expect(older).toHaveCount(0);
    await expect(rows.nth(20)).toBeFocused();
    const all = await times();
    expect(all.slice(0, 20)).toEqual(first);
    expect(all).toEqual([...all].sort((a, b) => b - a));

    // An older run whose conversation is no longer kept still says what it recorded.
    await rows.last().click();
    await expect(view(page).getByTestId("run-not-kept")).toContainText(
      "This run has no conversation to show.",
    );
    await expect(view(page).getByTestId("run-summary")).toBeVisible();
    await view(page).getByRole("button", { name: "Back to Morning digest, all runs" }).click();
    await expect(rows).toHaveCount(27);
  });

  test("F-193: a routine's latest run in the last day is a row in its bot's tasks that opens that run, and stays on it", async ({
    page,
  }) => {
    await openFixture(page, ROUTINES, "light");
    await onEngine(page);
    await page.getByRole("button", { name: "Show 13 more" }).click();
    // Isolated agent routines whose latest run finished in the last 24 hours.
    await expect(rail(page, "Otto")).toHaveCount(2);
    await expect(rail(page, "Otto").filter({ hasText: "Nightly backup check" })).toHaveAttribute(
      "data-state",
      "failed",
    );
    await openBot(page, "Juniper");
    await expect(page.getByRole("list", { name: "Juniper's tasks" })).toBeVisible();
    await expect(rail(page, "Juniper")).toHaveCount(0);
    await openBot(page, "Marlow");
    await rail(page, "Marlow").click();
    await expect(view(page).getByRole("heading", { name: "Morning digest" })).toBeVisible();
    await expect(view(page).getByTestId("scheduled-message")).toBeVisible();
    const when = view(page).locator(".r-titles p");
    await expect(when).toHaveText("Marlow · Today 8:00 AM");
    // A later run finishes: the run on screen stays the one that was opened.
    await change(
      page,
      `(store) => ({ ...store, routines: store.routines.map((each) =>
        each.id === "routine-digest" ? { ...each, lastRunAt: Date.now() - 60000 } : each) })`,
    );
    await expect(rail(page, "Marlow").locator(".task-time")).toHaveText("1m");
    await expect(when).toHaveText("Marlow · Today 8:00 AM");
  });

  test("F-193: a routine's row stays for a day from when its latest run finished, not from when it started", async ({
    page,
  }) => {
    await openFixture(page, ROUTINES, "light");
    await onEngine(page);
    const hour = 3_600_000;
    const ran = (startedAgo: number, endedAgo: number) =>
      change(
        page,
        `(store) => ({ ...store, routines: store.routines.map((each) =>
          each.id === "routine-digest"
            ? { ...each, lastRunAt: Date.now() - ${startedAgo}, lastEndedAt: Date.now() - ${endedAgo} }
            : each) })`,
      );
    await openBot(page, "Marlow");
    await ran(25 * hour, 23 * hour);
    await expect(rail(page, "Marlow")).toHaveCount(1);
    await ran(26 * hour, 25 * hour);
    await expect(rail(page, "Marlow")).toHaveCount(0);
  });

  test("F-190: a run with no recorded task says its conversation can't be shown", async ({
    page,
  }) => {
    await open(page);
    // Morning digest's latest run fired with no task recorded for it.
    await page.evaluate(() => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: {
            invoke: (command: { type: string; id?: string }) => Promise<unknown>;
          };
        }
      ).clawtrateFixture;
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = async (command) => {
        const answer = await invoke(command);
        if (command.type !== "readRoutineRuns" || command.id !== "routine-digest") return answer;
        const { runs, ...rest } = answer as { runs: Array<Record<string, unknown>> };
        return {
          ...rest,
          runs: runs.map((run, index) => (index === 0 ? { ...run, sessionKey: null } : run)),
        };
      };
    });
    await view(page).getByTestId("routine-row").filter({ hasText: "Morning digest" }).click();
    await view(page).getByTestId("run-row").first().click();
    await expect(view(page).getByTestId("run-not-kept")).toContainText(
      "Studio recorded no task for this run, so its conversation can't be shown.",
    );
    await expect(view(page).getByTestId("run-summary")).toHaveText(
      "Studio recorded nothing this run returned.",
    );
    await expect(view(page).getByTestId("scheduled-message")).toHaveCount(0);
  });
  test("F-022: a task under Routines shows its unread dot, and coming back to it reads it again", async ({
    page,
  }) => {
    const key = "agent:otto:disk-space";
    await openFixture(page, `scene=rail-write&bot=otto&task=${key}&routines=on`, "light");
    await onEngine(page);
    const reads = () =>
      page.evaluate(
        (key) =>
          (
            window as unknown as {
              clawtrateFixture: { sent: Array<{ type: string; key?: string }> };
            }
          ).clawtrateFixture.sent.filter((each) => each.type === "markTask" && each.key === key)
            .length,
        key,
      );
    await expect.poll(reads).toBe(1);
    await page.getByRole("button", { name: "Routines", exact: true }).click();
    // Another device marks it unread while Routines covers it.
    await page.evaluate((key) => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        }
      ).clawtrateFixture;
      fixture.setState((state) => ({
        ...state,
        tasksByBot: {
          ...state.tasksByBot,
          otto: state.tasksByBot.otto!.map((task) =>
            task.key === key
              ? { ...task, unread: true, unreadMarker: Date.now(), updatedAt: Date.now() }
              : task,
          ),
        },
      }));
    }, key);
    const row = page.getByTestId("task").filter({ hasText: "Disk almost full" }).first();
    await expect(row.locator(".unread-dot")).toHaveCount(1);
    await view(page).getByRole("button", { name: "Back to conversation" }).click();
    await expect.poll(reads).toBe(2);
  });

  test("F-193: another routine's run never shows under this one's heading while it loads, or when it fails", async ({
    page,
  }) => {
    await openFixture(page, `${ROUTINES}&routinehold=routine-backup`, "light");
    await onEngine(page);
    await openBot(page, "Marlow");
    await rail(page, "Marlow").click();
    await expect(view(page).getByTestId("scheduled-message")).toContainText("Summarise the notes");
    await openBot(page, "Otto");
    await page.getByRole("button", { name: "Show 13 more" }).click();
    await rail(page, "Otto").filter({ hasText: "Nightly backup check" }).click();
    await expect(view(page).getByRole("heading", { name: "Nightly backup check" })).toBeVisible();
    await expect(view(page)).toContainText("Loading this run…");
    await expect(view(page).getByTestId("scheduled-message")).toHaveCount(0);
    await expect(view(page)).not.toContainText("Three notes from yesterday.");
    // Its runs are answered: its latest failed, so it says why and holds no conversation.
    await expect(async () => {
      await page.evaluate(() =>
        (window as unknown as { releaseRoutineReads(): void }).releaseRoutineReads(),
      );
      await expect(view(page).getByTestId("run-not-kept")).toContainText("Failed", {
        timeout: 500,
      });
    }).toPass();
    await expect(view(page).getByTestId("scheduled-message")).toHaveCount(0);

    await openFixture(page, `${ROUTINES}&routinefail=routine-backup`, "light");

    await onEngine(page);
    await openBot(page, "Marlow");
    await rail(page, "Marlow").click();
    await expect(view(page).getByTestId("scheduled-message")).toBeVisible();
    await openBot(page, "Otto");
    await page.getByRole("button", { name: "Show 13 more" }).click();
    await rail(page, "Otto").filter({ hasText: "Nightly backup check" }).click();
    const error = view(page).getByTestId("read-error");
    await expect(error).toContainText("Couldn't load this run.");
    await expect(view(page)).not.toContainText("No runs yet");
    await expect(view(page).getByTestId("scheduled-message")).toHaveCount(0);
  });

  test("F-190: a one-shot deleted while its page is open says it was deleted", async ({ page }) => {
    await open(page);
    await view(page)
      .getByTestId("routine-row")
      .filter({ hasText: "Send the draft to Sam" })
      .click();
    await change(
      page,
      `(store) => ({ ...store,
        routines: store.routines.filter((each) => each.id !== "routine-draft"),
        removed: { id: "routine-draft", ranOnce: false, runAt: null } })`,
    );
    await expect(view(page).getByTestId("routine-deleted")).toContainText(
      "This routine was deleted.",
    );
  });

  test("F-197: the calendar's dates move with Previous, Next and Today, and focus stays on the button pressed", async ({
    page,
  }) => {
    await open(page);
    await calendarOf(page, "Week");
    const range = page.getByTestId("calendar-range");
    expect(await dayHeads(page)).toHaveLength(7);
    expect((await dayHeads(page))[0]).toBe("Today Nov 16");
    await expect(range).toHaveText("November 2026");
    await expect(range).toHaveRole("status");
    const next = page.getByRole("button", { name: "Next 7 days" });
    await next.click();
    expect((await dayHeads(page))[0]).toBe("Monday Nov 23");
    await expect(next).toBeFocused();
    const previous = page.getByRole("button", { name: "Previous 7 days" });
    await previous.click();
    await previous.click();
    expect((await dayHeads(page))[0]).toBe("Monday Nov 9");
    await expect(previous).toBeFocused();
    const today = page.getByRole("button", { name: "Today" });
    await today.click();
    expect((await dayHeads(page))[0]).toBe("Today Nov 16");
    await expect(today).toBeFocused();
    await view(page).getByRole("radio", { name: "3 days" }).click();
    expect(await dayHeads(page)).toHaveLength(3);
  });

  test("F-197: Left and Right move between chips on the nearest days that have one, and leave the dates alone", async ({
    page,
  }) => {
    await open(page);
    await calendarOf(page, "Week");
    const digest = (day: string) =>
      page.getByRole("button", { name: `Morning digest, Marlow, ${day} 8:00 AM` });
    await digest("Tue Nov 17").focus();
    await page.keyboard.press("ArrowRight");
    await expect(digest("Wed Nov 18")).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(digest("Tue Nov 17")).toBeFocused();
    await expect(page.getByTestId("calendar-range")).toHaveText("November 2026");
  });

  test("F-197: the calendar is a group of lists named by their dates, with past runs of paused and frequent routines kept", async ({
    page,
  }) => {
    await open(page);
    await calendarOf(page, "Week");
    const group = page.getByRole("group", { name: "Routines by day" });
    const days = group.getByRole("list");
    await expect(days).toHaveCount(7);
    await expect(days.first()).toHaveAccessibleName("Today Nov 16");
    // A frequent routine is a band each day, named with its date, and its recorded runs stay chips.
    await expect(page.locator(".r-cal-band", { hasText: "Disk space watch" })).toHaveCount(7);
    await expect(
      page.getByRole("button", { name: "Every 30 minutes · Disk space watch, Tue Nov 17" }),
    ).toBeVisible();
    await expect(
      page.locator('.r-occ[data-past="true"]', { hasText: "Disk space watch" }),
    ).not.toHaveCount(0);
    // Inbox tidy-up is paused: nothing ahead, its last run (Tue Nov 10) still drawn.
    await expect(page.locator(".r-occ", { hasText: "Inbox tidy-up" })).toHaveCount(0);
    await page.getByRole("button", { name: "Previous 7 days" }).click();
    await expect(
      page.locator('.r-occ[data-past="true"]', { hasText: "Inbox tidy-up" }),
    ).toHaveCount(1);
    // A failed run says so as History does; future times follow the schedule.
    await page.getByRole("button", { name: "Today" }).click();
    await expect(
      page.getByRole("button", {
        name: "Nightly backup check, Otto, Mon Nov 16 3:30 AM, Failed: That bot is not ready.",
      }),
    ).toBeVisible();
    await expect(
      page.locator(".r-occ:not([data-past])", { hasText: "Morning digest" }),
    ).toHaveCount(4);
  });

  test("F-197: a frequent routine's band is only on the coming days it runs, and chips under an hour apart sit side by side", async ({
    page,
  }) => {
    await open(page);
    await calendarOf(page, "Week");
    await change(
      page,
      `(routines) => {
          const base = routines.routines.find((each) => each.id === "routine-digest");
          const tue = (hour, minute) => Date.UTC(2026, 10, 17, hour + 5, minute);
          const make = (id, name, expr, next) => ({ ...base, id, name, nextRunAt: next,
            schedule: { ...base.schedule, kind: "cron", expr, tz: "America/New_York" } });
          return { ...routines, routines: [...routines.routines,
            make("sweep", "Inbox sweep", "0 8-12 * * 1-5", tue(8, 0)),
            make("standup", "Standup notes", "0,30 9 * * *", tue(9, 0)),
            make("ten", "Ten o'clock check", "0 10 * * *", tue(10, 0))] };
        }`,
    );
    // Hourly from 8 AM to noon on weekdays: nothing is left of it today at 5:40 PM, and none at the weekend.
    const sweep = page.locator(".r-cal-band", { hasText: "Inbox sweep" });
    await expect(sweep).toHaveCount(4);
    await expect(page.getByRole("button", { name: /Inbox sweep, Sat Nov 21$/ })).toHaveCount(0);
    await page.getByRole("button", { name: "Previous 7 days" }).click();
    await expect(sweep).toHaveCount(0);
    await page.getByRole("button", { name: "Today" }).click();
    const chips = [
      "Standup notes, Marlow, Tue Nov 17 9:00 AM",
      "Standup notes, Marlow, Tue Nov 17 9:30 AM",
      "Ten o'clock check, Marlow, Tue Nov 17 10:00 AM",
    ].map((name) => page.getByRole("button", { name, exact: true }));
    const boxes = await Promise.all(chips.map((chip) => chip.boundingBox()));
    for (const [i, a] of boxes.entries())
      for (const b of boxes.slice(i + 1))
        expect(
          a!.x < b!.x + b!.width &&
            b!.x < a!.x + a!.width &&
            a!.y < b!.y + b!.height &&
            b!.y < a!.y + a!.height,
        ).toBe(false);
    // A day with only a band is not announced as empty; one with nothing is.
    await change(
      page,
      `(routines) => ({ ...routines, routines: routines.routines.filter((each) => each.id === "sweep") })`,
    );
    const days = page.getByRole("group", { name: "Routines by day" }).getByRole("list");
    await expect(days.nth(3)).toHaveAccessibleName("Thursday Nov 19");
    await expect(days.nth(3)).not.toContainText("Nothing scheduled.");
    await expect(days.nth(5)).toContainText("Nothing scheduled.");
  });

  test("F-197: a failed read of the days' runs says so with Try again, and a partial one says so", async ({
    page,
  }) => {
    await open(page, `${ROUTINES}&calendar=fail`);
    await calendarOf(page, "Week");
    const error = page.getByTestId("calendar-error");
    await expect(error).toContainText("Couldn't load the runs on these days.");
    await expect(error.getByRole("button", { name: "Try again" })).toBeVisible();
    await open(page, `${ROUTINES}&calendar=partial`);
    await calendarOf(page, "Week");
    await expect(page.getByTestId("calendar-partial")).toContainText(
      "Some runs on these days aren't shown.",
    );
  });

  test("F-193: the bot shortcut opens the selected bot where it was left from Routines", async ({
    page,
  }) => {
    await openFixture(page, "scene=main&bot=otto&task=agent:otto:disk-space&routines=on", "light");
    await onEngine(page);
    await page.getByRole("button", { name: "Routines", exact: true }).click();
    await expect(view(page)).toBeVisible();
    // The rail's order is recent activity, so ⌘1 targets the selected bot itself.
    await page.keyboard.press("ControlOrMeta+1");
    await expect(view(page)).toHaveCount(0);
    // A bot shortcut opens the bot where it was left: the task it had open.
    await expect(page.locator(".title-pill")).toHaveAccessibleName(
      "Otto, Disk almost full on the media box. Show details.",
    );
  });

  test("the view has Back to the conversation, closes Work, and returns focus to the Routines button", async ({
    page,
  }) => {
    await openFixture(page, "scene=main&panel=open", "light");
    await onEngine(page);
    await expect(page.locator(".shell")).toHaveAttribute("data-panel", "open");
    const button = page.getByRole("button", { name: "Routines", exact: true });
    await button.click();
    await expect(page.locator(".shell")).toHaveAttribute("data-panel", "closed");
    await view(page).getByRole("button", { name: "Back to conversation" }).click();
    await expect(view(page)).toHaveCount(0);
    await expect(button).toBeFocused();
  });
});

test.describe("1100", () => {
  test.use(contextFor(size("1100"), "light"));
  test("F-197: the week keeps all seven days in view", async ({ page }) => {
    await open(page);
    await calendarOf(page, "Week");
    const columns = page.getByTestId("calendar-day");
    await expect(columns).toHaveCount(7);
    const scroll = page.getByRole("group", { name: "Routines by day" });
    expect(await scroll.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
    const box = (await scroll.boundingBox())!;
    for (const column of await columns.all()) {
      const each = (await column.boundingBox())!;
      expect(each.x).toBeGreaterThanOrEqual(box.x - 0.5);
      expect(each.x + each.width).toBeLessThanOrEqual(box.x + box.width + 0.5);
    }
  });
});

test.describe("resizing", () => {
  test.use(contextFor(size("1440"), "light"));
  test("Work docked at 1440 leaves no scrim and no inert rail behind Routines at 800", async ({
    page,
  }) => {
    await openFixture(page, "scene=main&routines=on&panel=open", "light");
    await onEngine(page);
    await page.getByRole("button", { name: "Routines", exact: true }).click();
    await page.setViewportSize({ width: 800, height: 700 });
    await expect(view(page)).toBeVisible();
    await expect(page.locator(".shell")).toHaveAttribute("data-panel", "closed");
    await expect(page.locator(".rail")).not.toHaveAttribute("inert");
    await expect(page.locator(".drawer-scrim")).toBeHidden();
    await calendarOf(page, "Week");
    await expect(view(page).getByRole("radio", { name: "Week" })).toBeChecked();
  });
});

test.describe("phone", () => {
  test.use(contextFor(size("phone"), "light"));
  test("F-193: a run's title and time are both readable at phone width", async ({ page }) => {
    await open(page);
    // The phone has the three tabs, and Back goes to the bots.
    await expect(
      view(page).getByRole("group", { name: "Routine views" }).getByRole("button"),
    ).toHaveCount(3);
    await expect(view(page).getByRole("button", { name: "Back to bots" })).toBeVisible();
    await view(page).getByTestId("routine-row").filter({ hasText: "Nightly backup check" }).click();
    await view(page).getByTestId("run-row").first().click();
    const title = view(page).locator(".r-titles h1");
    const time = view(page).locator(".r-titles p");
    await expect(title).toHaveText("Nightly backup check");
    await expect(time).toHaveText("Otto · Today 3:30 AM");
    for (const element of [title, time]) {
      expect(await element.evaluate((each) => each.scrollWidth <= each.clientWidth)).toBe(true);
    }
  });

  test("Back to bots leaves the view for the rail, with focus on the Routines button", async ({
    page,
  }) => {
    await open(page);
    await view(page).getByRole("button", { name: "Back to bots" }).click();
    await expect(view(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Routines", exact: true })).toBeFocused();
  });
});
