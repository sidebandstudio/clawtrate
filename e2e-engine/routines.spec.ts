// Routines on the engine, through the screens as they are: the engine's check-ins, each shown as a
// routine. The page is a viewer of a web host on an engine of this file's own (own-engine.ts):
// these checks make many bots, tasks and runs. Another viewer of the host (the phone, another
// window) makes, changes, runs and removes routines through the bridge, as its screens would. What
// landed is read back from the engine through the bridge's own reads. The engine's scheduler runs
// on its own clock: a check-in made due a moment from now is fired by its next tick, a few seconds
// later, and waited for by the page's own assertions.

import { expect, test, type Page } from "@playwright/test";
import type { Routine, RoutineRuns, RoutineSchedule } from "../packages/core/src/index.ts";
import { fieldsOf } from "../packages/core/src/index.ts";
import { zonedTime } from "../packages/ui/src/routines/schedule.ts";
import { schedule, seedBot, seedCommand, seedRoutine, seedTask } from "./seed.ts";
import { ownEngine } from "./own-engine.ts";
import { pickFrom } from "../e2e/pick-from.ts";

const url = ownEngine();
const NY = "America/New_York";

test.use({ timezoneId: NY, locale: "en-US" });

/** Weekdays at 8:00 in New York. */
const WEEKDAYS: RoutineSchedule = schedule({ kind: "cron", expr: "0 8 * * 1-5", tz: NY });
const HOURLY: RoutineSchedule = schedule({ kind: "every", everyMs: 3_600_000 });
/** Every five minutes, its first run `inMs` from now: the engine's next tick fires it. */
const dueIn = (inMs: number): RoutineSchedule =>
  schedule({ kind: "every", everyMs: 300_000, anchorMs: Date.now() - 300_000 + inMs });

/** "Tue Nov 17, 8:00 AM", with "Today, " or "Tomorrow, " before it when it is: the page's words. */
function spelled(ms: number, tz: string): string {
  const day = (at: number) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(at);
  const date = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    weekday: "short",
    month: "short",
    day: "numeric",
  })
    .formatToParts(ms)
    .filter((part) => part.type !== "literal")
    .map((part) => part.value)
    .join(" ");
  const time = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hour: "numeric",
    minute: "2-digit",
  }).format(ms);
  const now = Date.now();
  const relative =
    day(ms) === day(now) ? "Today, " : day(ms) === day(now + 86_400_000) ? "Tomorrow, " : "";
  // The year is said only where it isn't the one now, as in "Fri Jan 1, 2027" read in December.
  const yearOf = (at: number) => day(at).slice(0, 4);
  const year = yearOf(ms) === yearOf(now) ? "" : `, ${yearOf(ms)}`;
  return `${relative}${date}${year}, ${time}`;
}

const view = (page: Page) => page.getByTestId("routines-view");
const row = (page: Page, name: string) =>
  view(page).getByTestId("routine-row").filter({ hasText: name });
const botRow = (page: Page, name: string) =>
  page.getByTestId("bot-list").getByTestId("bot").filter({ hasText: name });
/** A routine's message where its run went, as the task shows it. */
const routineMessages = (page: Page, text: string) =>
  page.getByTestId("transcript").getByLabel(new RegExp(`^Routine: ${text}\\b`));
const tasksOf = (page: Page, bot: string) => page.getByRole("list", { name: `${bot}'s tasks` });
/** Opens a routine's newest run from the sidebar: its row, then the run under it. */
async function openRun(page: Page, bot: string, routine: string): Promise<void> {
  const row = tasksOf(page, bot).getByTestId("routine-runs").filter({ hasText: routine });
  await row.click();
  await expect(row).toHaveAttribute("aria-expanded", "true");
  await tasksOf(page, bot).locator("li[data-run]").getByTestId("task").first().click();
}

async function openRoutines(page: Page): Promise<void> {
  await page.goto(url());
  await page.getByRole("button", { name: "Routines", exact: true }).click();
  await expect(view(page)).toBeVisible();
}

async function openPage(page: Page, name: string): Promise<void> {
  await row(page, name).locator(".r-row-main").click();
  await page
    .getByTestId("routine-editor")
    .getByRole("button", { name: "Runs and details" })
    .click();
  await expect(view(page).getByRole("heading", { name })).toBeVisible();
}

/** A routine as the engine has it now; null once it is gone. */
const readBack = (id: string) =>
  seedCommand<Routine | null>(url(), () => ({ type: "readRoutine", id }));
/** A routine's newest runs, as the engine pages them. */
const runsOf = (id: string, offset = 0) =>
  seedCommand<RoutineRuns>(url(), () => ({ type: "readRoutineRuns", id, offset }));

/** Another viewer's change of a routine's fields, as its editor saves it. */
async function change(routine: Routine, edit: Partial<ReturnType<typeof fieldsOf>>) {
  const original = fieldsOf(routine);
  const answer = await seedCommand<{ status: string }>(url(), (stamp) => ({
    type: "updateRoutine",
    id: routine.id,
    original,
    edit: { ...original, ...edit },
    expected: { ...original, updatedAt: null },
    stamp,
  }));
  expect(answer.status).toBe("saved");
}

/** Another viewer's switch, Run now or Delete: each names the list it was read from. */
const act = (type: "setRoutineEnabled" | "runRoutineNow" | "removeRoutine", more: object) =>
  seedCommand<{ status: string }>(url(), (stamp, state) => ({
    type,
    ...more,
    listedOn: state.connection.hello,
    stamp,
  }));
const runNow = async (id: string) =>
  expect((await act("runRoutineNow", { id })).status).toBe("started");

test("F-191: the list shows each routine by its next run with its schedule in words, its last run to a screen reader, or Paused", async ({
  page,
}) => {
  const tally = await seedBot(url(), "Tally");
  const quill = await seedBot(url(), "Quill");
  const digest = await seedRoutine(url(), {
    botId: tally,
    name: "Tally digest",
    schedule: WEEKDAYS,
  });
  const paused = await seedRoutine(url(), { botId: quill, name: "Quill hourly", schedule: HOURLY });
  expect((await act("setRoutineEnabled", { id: paused.id, enabled: false })).status).toBe("saved");
  await openRoutines(page);
  await expect(row(page, digest.name)).toContainText("8:00 AM");
  await expect(row(page, digest.name)).toContainText("Tally · Weekdays");
  await expect(row(page, digest.name).locator(".r-row-main")).toHaveAccessibleName(
    /, Weekdays, next run (tomorrow|Mon|Tue|Wed|Thu|Fri|today) 8:00 AM, no runs yet$/,
  );
  await expect(view(page).getByRole("region", { name: "Paused" })).toContainText(paused.name);
  await expect(row(page, paused.name)).toContainText("Quill · Every hour");
  // The engine's scheduler is always on; it runs while the app is open, and the view says so.
  await expect(view(page).getByTestId("scheduler-off")).toHaveCount(0);
  await expect(view(page).getByTestId("routines-local")).toContainText(
    "run only while Clawtrate is open and ",
  );
  // One bot's routines only.
  const bots = view(page).getByRole("button", { name: /^Bots: / });
  await pickFrom(bots, "Quill");
  await expect(row(page, paused.name)).toBeVisible();
  await expect(row(page, digest.name)).toHaveCount(0);
  await pickFrom(bots, "All bots");
  await expect(row(page, digest.name)).toBeVisible();
});

test("#6513: skip the time shown and undo after reopening, even if the device clock jumps", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Sage");
  const { id, name, nextRunAt } = await seedRoutine(url(), {
    botId,
    name: "Water the herbs",
    schedule: HOURLY,
  });
  const facts = view(page).getByTestId("routine-facts");
  const skip = facts.getByRole("button", { name: "Skip next run" });
  await openRoutines(page);
  await openPage(page, name);
  await expect(skip).toBeVisible();

  // The clock on the device jumps after the engine offered the time.
  await page.clock.setFixedTime(nextRunAt! + 1);
  await skip.focus();
  await skip.press("Enter");
  await expect
    .poll(() => readBack(id))
    .toMatchObject({
      skipAt: nextRunAt,
      nextRunAt: nextRunAt! + 3_600_000,
      enabled: true,
    });
  const undo = facts.getByRole("button", { name: "Undo skip", exact: true });
  await expect.soft(undo).toBeFocused();
  await openRoutines(page);
  await openPage(page, name);
  await expect(undo).toBeVisible();
  await undo.press("Space");
  await expect(skip).toBeFocused();
  await page.clock.setFixedTime(Date.now());
  expect(await readBack(id)).toMatchObject({ nextRunAt, enabled: true });
  expect((await runsOf(id)).runs).toHaveLength(0);
});

test("#6513: a skipped run is one line in the list, and in Calendar it opens the page with Undo", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Rue");
  const { name, nextRunAt } = await seedRoutine(url(), {
    botId,
    name: "Water the thyme",
    schedule: schedule({ kind: "cron", expr: "45 10 * * *", tz: NY }),
  });
  const undo = view(page)
    .getByTestId("routine-facts")
    .getByRole("button", { name: "Undo skip", exact: true });
  await openRoutines(page);
  await openPage(page, name);
  await view(page).getByRole("button", { name: "Skip next run" }).click();
  await expect(undo).toBeVisible();
  // Before 10:45 the shorter "today" would pass even if the full date wrapped.
  await page.clock.setFixedTime(nextRunAt! - 86_400_000);
  await openRoutines(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const line = row(page, name).getByText(/^Skipping \w{3} \w{3} \d+(?:, \d{4})? at 10:45\sAM$/u);
  const lines = (node: Element) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return new Set([...range.getClientRects()].map(({ top }) => top)).size;
  };
  expect(await line.evaluate(lines)).toBe(1);
  expect(await line.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);

  await view(page).getByRole("button", { name: "Calendar", exact: true }).click();
  await view(page).getByRole("radio", { name: "3 days" }).click();
  const skipped = view(page).getByRole("button", { name: /^Water the thyme, Rue, .*, Skipped$/u });
  await expect(skipped.getByText("Skipped", { exact: true })).toBeVisible();
  await skipped.click();
  await expect(undo).toBeVisible();
});

test("F-188 F-353: a routine's page shows its instruction, when it runs in words with its zone and next run, and where its runs go", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Thistle");
  const name = "Thistle page";
  const made = await seedRoutine(url(), {
    botId,
    name,
    text: "Summarise my notes.",
    schedule: WEEKDAYS,
    target: "other",
  });
  await openRoutines(page);
  await openPage(page, name);
  await expect(view(page)).toContainText("Summarise my notes.");
  const facts = view(page).getByTestId("routine-facts");
  await expect(facts).toContainText("Weekdays at 8:00 AM");
  await expect(facts).toContainText("New York");
  await expect(facts).not.toContainText(NY);
  // The engine's own next run, in the routine's zone, written out here rather than by the product.
  await expect(view(page).getByTestId("routine-next")).toContainText(spelled(made.nextRunAt!, NY));
  // On the engine a run goes to its task and nowhere else: no delivery and no webhooks to name.
  await expect(facts).not.toContainText("Results");
  await expect(facts).not.toContainText("webhooks");
  await expect(view(page).getByTestId("routine-task")).toHaveText(
    "Runs in one task, made at its first run.",
  );
  await expect(view(page).getByTestId("no-runs")).toContainText("No runs yet. The first is due");
});

// On the engine a cron schedule always has a zone: one given none is kept in this computer's
// (packages/engine-client/src/commands/routines.ts, `engineSchedule`). Its next run is said in that
// zone, and in the viewer's beside it: the page is in a zone other than this computer's, so the two
// differ wherever this runs.
const HERE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const ELSEWHERE = HERE === "Asia/Tokyo" ? "America/New_York" : "Asia/Tokyo";
test.describe(() => {
  test.use({ timezoneId: ELSEWHERE });

  test("F-353: a cron schedule given no zone is kept in this computer's, and its next run is said in that zone and the viewer's", async ({
    page,
  }) => {
    const botId = await seedBot(url(), "Yarrow");
    const made = await seedRoutine(url(), {
      botId,
      name: "Yarrow no zone",
      schedule: schedule({ kind: "cron", expr: "0 9 * * *" }),
    });
    expect(made.schedule).toMatchObject({ kind: "cron", expr: "0 9 * * *", tz: HERE });
    await openRoutines(page);
    await openPage(page, made.name);
    await expect(view(page).getByTestId("routine-facts")).toContainText(
      HERE.split("/").at(-1)!.replaceAll("_", " "),
    );
    await expect(view(page).getByTestId("routine-facts")).not.toContainText(
      "The gateway's own time zone",
    );
    const inZone = (timeZone: string, options: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat("en-US", { timeZone, ...options }).format(made.nextRunAt!);
    // The viewer's day is said only where it isn't the schedule's.
    const day = inZone(ELSEWHERE, { weekday: "short" });
    const yours = `${day === inZone(HERE, { weekday: "short" }) ? "" : `${day} `}${inZone(ELSEWHERE, { hour: "numeric", minute: "2-digit" })}`;
    await expect(view(page).getByTestId("routine-next")).toHaveText(
      `${spelled(made.nextRunAt!, HERE)}${yours} your time`,
    );
  });
});

test("live: a routine another viewer made shows", async ({ page }) => {
  const botId = await seedBot(url(), "Bramble");
  await openRoutines(page);
  await expect(view(page).getByTestId("new-routine")).toBeVisible();
  const made = await seedRoutine(url(), { botId, name: "Bramble elsewhere", schedule: HOURLY });
  await expect(row(page, made.name)).toBeVisible();
});

test("live: another viewer's rename shows, and its pause", async ({ page }) => {
  const botId = await seedBot(url(), "Nettle");
  const made = await seedRoutine(url(), { botId, name: "Nettle before", schedule: HOURLY });
  await openRoutines(page);
  await expect(row(page, made.name)).toBeVisible();
  await change(made, { name: "Nettle after" });
  await expect(row(page, "Nettle after")).toBeVisible();
  await expect(row(page, made.name)).toHaveCount(0);
  expect((await act("setRoutineEnabled", { id: made.id, enabled: false })).status).toBe("saved");
  await expect(view(page).getByRole("region", { name: "Paused" })).toContainText("Nettle after");
});

test("live: another viewer's delete takes the row away, and an open page says it was deleted", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Teasel");
  const listed = await seedRoutine(url(), { botId, name: "Teasel listed", schedule: HOURLY });
  const open = await seedRoutine(url(), { botId, name: "Teasel open", schedule: HOURLY });
  await openRoutines(page);
  await expect(row(page, listed.name)).toBeVisible();
  expect((await act("removeRoutine", { id: listed.id })).status).toBe("removed");
  await expect(row(page, listed.name)).toHaveCount(0);
  await openPage(page, open.name);
  expect((await act("removeRoutine", { id: open.id })).status).toBe("removed");
  await expect(view(page).getByTestId("routine-deleted")).toContainText(
    "This routine was deleted.",
  );
  await expect(view(page).getByRole("heading", { name: open.name })).toBeVisible();
  expect(await readBack(open.id)).toBeNull();
});

test("a pause and a delete are said with Undo, and Undo puts each back: the deleted routine comes back with its runs", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Burnet");
  const made = await seedRoutine(url(), { botId, name: "Burnet log", schedule: HOURLY });
  await runNow(made.id);
  await expect.poll(async () => (await runsOf(made.id)).runs.length).toBe(1);
  await openRoutines(page);
  const notice = view(page).getByTestId("rail-notice");
  // Paused from its switch; Undo turns it on again, on the engine.
  await row(page, made.name).getByRole("switch").click();
  await expect(notice).toContainText("Paused “Burnet log” for Burnet");
  await notice.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("b-announcer")).toHaveText("Put back “Burnet log” for Burnet");
  await expect.poll(async () => (await readBack(made.id))?.enabled).toBe(true);
  // Deleted from its row's menu at once, with no confirmation: the engine keeps it, so Undo is
  // offered and puts it back.
  await row(page, made.name).locator(".r-row-main").click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: "Delete routine" }).click();
  await expect(page.getByTestId("routine-delete")).toHaveCount(0);
  await expect(row(page, made.name)).toHaveCount(0);
  expect(await readBack(made.id)).toBeNull();
  await expect(notice).toContainText("Deleted “Burnet log” for Burnet");
  await notice.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("b-announcer")).toHaveText("Put back “Burnet log” for Burnet");
  await expect(row(page, made.name)).toBeVisible();
  expect(await readBack(made.id)).toMatchObject({ name: made.name, enabled: true });
  expect((await runsOf(made.id)).runs).toHaveLength(1);
});

test("a pause's Undo leaves the routine paused once another viewer resumed and paused it again", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Hollowmere");
  const made = await seedRoutine(url(), { botId, name: "Hollowmere hour", schedule: HOURLY });
  await openRoutines(page);
  const notice = view(page).getByTestId("rail-notice");
  const toggle = row(page, made.name).getByRole("switch");
  await toggle.click();
  await expect(notice).toContainText("Paused “Hollowmere hour” for Hollowmere");
  // Another viewer resumes it, then pauses it again: the same state, but that viewer's pause.
  expect((await act("setRoutineEnabled", { id: made.id, enabled: true })).status).toBe("saved");
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  expect((await act("setRoutineEnabled", { id: made.id, enabled: false })).status).toBe("saved");
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await notice.getByRole("button", { name: "Undo" }).click();
  await expect(
    notice.getByText("Couldn't resume “Hollowmere hour” for Hollowmere: it changed meanwhile.", {
      exact: true,
    }),
  ).toBeVisible();
  expect((await readBack(made.id))?.enabled).toBe(false);
  await expect(toggle).toHaveAttribute("aria-checked", "false");
});

test("a delete's Undo can't put back another viewer's delete, once that viewer put it back and deleted it again", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Bramblefen");
  const made = await seedRoutine(url(), { botId, name: "Bramblefen hour", schedule: HOURLY });
  await openRoutines(page);
  const notice = view(page).getByTestId("rail-notice");
  await row(page, made.name).locator(".r-row-main").click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: "Delete routine" }).click();
  await expect(notice).toContainText("Deleted “Bramblefen hour” for Bramblefen");
  // Another viewer puts it back, then deletes it again.
  const other = await seedCommand<{ status: string }>(url(), (stamp, state) => ({
    type: "restoreRoutine",
    id: made.id,
    listedOn: state.connection.hello,
    stamp,
  }));
  expect(other.status).toBe("restored");
  await expect(row(page, made.name)).toBeVisible();
  expect((await act("removeRoutine", { id: made.id })).status).toBe("removed");
  await expect(row(page, made.name)).toHaveCount(0);
  await notice.getByRole("button", { name: "Undo" }).click();
  await expect(notice).toContainText(
    "Couldn't put back “Bramblefen hour” for Bramblefen: it changed meanwhile.",
  );
  expect(await readBack(made.id)).toBeNull();
  await expect(row(page, made.name)).toHaveCount(0);
});

test("F-024: a routine fires on the engine's own schedule: its run and its bot show working until the turn ends, and the run stays in its history", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Vetch");
  const name = "Vetch on time";
  const made = await seedRoutine(url(), {
    botId,
    name,
    text: "Please wait",
    schedule: dueIn(10_000),
  });
  const due = made.nextRunAt!;
  await openRoutines(page);
  await openPage(page, name);
  await expect(view(page).getByTestId("no-runs")).toBeVisible();
  // Fired by the engine's scheduler, not by anyone here: the run, and Vetch in the rail.
  const run = view(page).getByTestId("run-row").first();
  await expect(run).toContainText("Running", { timeout: 30_000 });
  await expect(botRow(page, "Vetch")).toHaveAttribute("data-state", "working");
  // The schedule moved on to its next slot, five minutes after the one that fired.
  expect((await readBack(made.id))?.nextRunAt).toBe(due + 300_000);
  // The run's conversation is its task: the message as sent, and the bot at work.
  await run.click();
  await expect(view(page).getByTestId("scheduled-message")).toContainText("Please wait");
  await expect(view(page).getByTestId("run-view")).toContainText("Working on it.");
  // The turn ends: its task's Stop.
  await view(page)
    .getByRole("button", { name: `Back to ${name}, all runs` })
    .click();
  await botRow(page, "Vetch").click();
  await openRun(page, "Vetch", name);
  await page.getByRole("button", { name: "Stop Vetch" }).click();
  await expect(botRow(page, "Vetch")).not.toHaveAttribute("data-state", "working");
  // The routine's history keeps the one run, and says how its turn ended.
  await expect
    .poll(async () => (await runsOf(made.id)).runs.map(({ status, turn }) => [status, turn]))
    .toEqual([["ok", "stopped"]]);
  const [fired] = (await runsOf(made.id)).runs;
  // Its day in the list's words, from the run's own time: near midnight the page may say either.
  const day = (at: number) => new Intl.DateTimeFormat("en-CA", { timeZone: NY }).format(at);
  const now = Date.now();
  const word =
    day(fired!.runAt) === day(now) && day(now - 60_000) === day(now)
      ? "today"
      : "(today|yesterday)";
  await page.getByRole("button", { name: "Routines", exact: true }).click();
  await expect(row(page, name).locator(".r-row-main")).toHaveAccessibleName(
    new RegExp(`last ${word}, stopped$`),
  );
  await openPage(page, name);
  await expect(view(page).getByTestId("run-row")).toHaveCount(1);
  await expect(view(page).getByTestId("run-row").first()).toContainText("Stopped");
});

test("F-193: a routine's runs stand in one row after the bot's tasks, and take no task's place", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Woad");
  const made = await seedRoutine(url(), { botId, name: "Woad recent", schedule: HOURLY });
  for (let index = 0; index < 6; index += 1) await seedTask(url(), botId, `Woad task ${index}`);
  await page.goto(url());
  await botRow(page, "Woad").click();
  // Its main conversation is one of the rows, as Main.
  const tasks = tasksOf(page, "Woad").locator('[data-testid="task"], [data-testid="main-task"]');
  await expect(tasks).toHaveCount(4);
  const before = await tasks.allTextContents();
  const row = tasksOf(page, "Woad").getByTestId("routine-runs");
  await expect(row).toHaveCount(0);
  for (const runs of ["1 run", "2 runs"]) {
    await runNow(made.id);
    await expect(row).toHaveAccessibleName(new RegExp(`^Woad recent, routine, ${runs}(,|$)`));
    await expect
      .poll(async () => (await runsOf(made.id)).runs.every((run) => run.turn === "done"))
      .toBe(true);
  }
  await expect(row).toHaveCount(1);
  expect(await tasks.allTextContents()).toEqual(before);
});

test("F-190 F-193: a run opens its conversation as the run sent it, from the routine's page and from the rail", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Zinnia");
  const name = "Zinnia conversation";
  const made = await seedRoutine(url(), { botId, name, text: "Say hello", schedule: HOURLY });
  await runNow(made.id);
  await expect
    .poll(async () => (await runsOf(made.id)).runs.map((run) => run.turn))
    .toEqual(["done"]);
  // Changed after the run: the run still shows what it was given.
  await change(made, { text: "Something else entirely." });
  await openRoutines(page);
  await openPage(page, name);
  await expect(view(page)).toContainText("Something else entirely.");
  await view(page).getByTestId("run-row").first().click();
  const message = view(page).getByTestId("scheduled-message");
  await expect(message).toContainText("The routine's message, as it was sent");
  await expect(message.locator("> p")).toHaveText("Say hello");
  await expect(view(page).getByTestId("run-view")).toContainText("Hello from the scripted bot.");
  await expect(view(page).getByTestId("run-view")).toContainText("Done");
  // The rail: the run's own task under Zinnia opens the same conversation.
  await botRow(page, "Zinnia").click();
  await openRun(page, "Zinnia", name);
  await expect(routineMessages(page, "Say hello")).toHaveCount(1);
  await expect(
    page.getByTestId("transcript").getByText("Hello from the scripted bot.", { exact: true }),
  ).toHaveCount(1);
});

for (const kind of ["question", "approval"]) {
  test(`F-190: a run with a pending ${kind} opens the chat where it can be answered`, async ({
    page,
  }) => {
    const botId = await seedBot(url(), kind === "question" ? "Aster" : "Fennel");
    const name = `Garden ${kind}`;
    const text = kind === "question" ? "Ask a question" : "Ask for approval";
    const made = await seedRoutine(url(), { botId, name, text, schedule: HOURLY });
    await runNow(made.id);
    await openRoutines(page);
    await openPage(page, name);
    await view(page).getByTestId("run-row").first().click();
    const run = view(page).getByTestId("run-view");
    await expect(run.getByTestId("scheduled-message")).toContainText(text);
    await expect(run).not.toContainText("can't be answered");
    await expect(run).toContainText("Waiting for you");
    await run.getByRole("button", { name: "Open chat" }).click();
    await expect(page.getByTestId(`${kind}-card`)).toBeVisible();
  });
}

test("F-190: a done run leaves later replies in its chat", async ({ page }) => {
  const botId = await seedBot(url(), "Sorrel");
  const name = "Morning greeting";
  const made = await seedRoutine(url(), { botId, name, schedule: HOURLY });
  await runNow(made.id);
  await page.goto(url());
  await botRow(page, "Sorrel").click();
  await openRun(page, "Sorrel", name);
  const composer = page.getByTestId("composer-input");
  await composer.fill("Ask a question");
  await composer.press("Enter");
  await page.getByRole("button", { name: /North bed/ }).click();
  const later = "Watered the bed you chose.";
  await expect(page.getByTestId("transcript")).toContainText(later);
  await composer.fill("hand over AGENTS.md");
  await composer.press("Enter");
  await expect(page.getByTestId("transcript").getByTestId("bot-file")).toBeVisible();
  await page.getByRole("button", { name: "Routines", exact: true }).click();
  await openPage(page, name);
  await view(page).getByTestId("run-row").first().click();
  const run = view(page).getByTestId("run-view");
  await expect(run).toContainText("Hello from the scripted bot.");
  await expect(run).not.toContainText(later);
  await expect(run.getByTestId("bot-file")).toHaveCount(0);
  await expect(run).toContainText("Done");
});

test("F-190: a run shows the handed file and its reply without an empty bubble", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Clover");
  const name = "Daily file";
  const made = await seedRoutine(url(), {
    botId,
    name,
    text: "hand over AGENTS.md",
    schedule: HOURLY,
  });
  await runNow(made.id);
  await expect.poll(async () => (await runsOf(made.id)).runs[0]?.turn).toBe("done");
  await openRoutines(page);
  await openPage(page, name);
  await view(page).getByTestId("run-row").first().click();
  const run = view(page).getByTestId("run-view");
  await expect(run).toContainText("That's everything I made.");
  await expect(run.locator(".bubble").filter({ hasText: /^\s*$/ })).toHaveCount(0);
  const file = run.getByTestId("bot-file");
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    file.getByRole("button", { name: "Save AGENTS.md" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("AGENTS.md");
  await file.getByText("Preview").click();
  const reader = page.getByTestId("artifact-reader");
  await expect(reader).toContainText("AGENTS.md");
  await expect(reader).toHaveAttribute("data-body", "markdown");
});

test("F-190: a routine that runs in one task keeps each run there, and its page opens that task", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Linden");
  const name = "Linden shared";
  const made = await seedRoutine(url(), { botId, name, schedule: HOURLY, target: "other" });
  for (const _ of [1, 2]) {
    await runNow(made.id);
    await expect
      .poll(async () => (await runsOf(made.id)).runs.every((run) => run.turn === "done"))
      .toBe(true);
  }
  const { runs } = await runsOf(made.id);
  expect(runs).toHaveLength(2);
  expect(new Set(runs.map((run) => run.sessionKey)).size).toBe(1);
  await openRoutines(page);
  await openPage(page, name);
  // Each run reads as its own part of the one task.
  await view(page).getByTestId("run-row").first().click();
  await expect(view(page).getByTestId("scheduled-message").locator("> p")).toHaveText("Say hello");
  await expect(
    view(page).getByTestId("run-view").getByText("Hello from the scripted bot.", { exact: true }),
  ).toHaveCount(1);
  await view(page)
    .getByRole("button", { name: `Back to ${name}, all runs` })
    .click();
  await view(page).getByTestId("routine-task").click();
  await expect(routineMessages(page, "Say hello")).toHaveCount(2);
  await expect(
    page.getByTestId("transcript").getByText("Hello from the scripted bot.", { exact: true }),
  ).toHaveCount(2);
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
});

test("F-355: a routine's page lists its 20 newest runs in the engine's order, and loads the older ones on request", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Olive");
  const name = "Olive many runs";
  const made = await seedRoutine(url(), { botId, name, schedule: HOURLY });
  for (let index = 0; index < 22; index += 1) await runNow(made.id);
  // The engine's order, newest first, is the contract; the page does not reorder it.
  const first = await runsOf(made.id);
  expect(first.runs).toHaveLength(20);
  expect(first.nextOffset).toBe(20);
  const rest = await runsOf(made.id, 20);
  expect(rest.runs).toHaveLength(2);
  expect(rest.nextOffset).toBeNull();
  const order = [...first.runs, ...rest.runs].map((run) => String(run.runAt));
  await openRoutines(page);
  await openPage(page, name);
  const rows = view(page).locator('[data-testid="run-row"][data-run-at]');
  const shown = () => rows.evaluateAll((each) => each.map((el) => el.getAttribute("data-run-at")));
  await expect(rows).toHaveCount(20);
  expect(await shown()).toEqual(order.slice(0, 20));
  const older = view(page).getByRole("button", { name: "Load older runs" });
  await older.click();
  await expect(rows).toHaveCount(22);
  expect(await shown()).toEqual(order);
  await expect(older).toHaveCount(0);
});

test("F-197: the week calendar shows today's run and the coming scheduled times, and moves by its arrows and keys", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Briar");
  const digest = await seedRoutine(url(), { botId, name: "Briar calendar", schedule: WEEKDAYS });
  await runNow(digest.id);
  await openRoutines(page);
  await view(page).getByRole("button", { name: "Calendar", exact: true }).click();
  await view(page).getByRole("radio", { name: "Week" }).click();
  const calendar = view(page).getByTestId("calendar");
  // Today's run, from the engine's runs, and each weekday morning still to come this week.
  const ran = calendar.locator('.r-occ[data-past="true"]', { hasText: digest.name });
  await expect(ran).toHaveCount(1);
  const now = Date.now();
  // The week is Monday to Sunday, the week of today.
  const back = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(
    new Intl.DateTimeFormat("en-US", { timeZone: NY, weekday: "short" }).format(now),
  );
  const mornings = Array.from({ length: 7 }, (_, days) => {
    const [month, day, year] = new Intl.DateTimeFormat("en-US", { timeZone: NY })
      .format(now + (days - back) * 86_400_000)
      .split("/")
      .map(Number) as [number, number, number];
    return zonedTime(year, month, day, 8, 0, NY);
  }).filter((at) => {
    const weekday = new Intl.DateTimeFormat("en-US", { timeZone: NY, weekday: "short" }).format(at);
    return at > now && weekday !== "Sat" && weekday !== "Sun";
  });
  await expect(calendar.locator(".r-occ:not([data-past])", { hasText: digest.name })).toHaveCount(
    mornings.length,
  );
  // The first day shown says where the dates are.
  const range = calendar.locator(".r-cal-dayhead").first();
  const before = await range.textContent();
  await calendar.getByRole("button", { name: "Next 7 days" }).click();
  await expect(range).not.toHaveText(before!);
  await calendar.getByRole("button", { name: "Today" }).click();
  await expect(range).toHaveText(before!);
  // Left and Right move between chips on nearby days; the dates stay.
  await ran.focus();
  await page.keyboard.press("ArrowRight");
  if (mornings.length > 0) {
    await expect(ran).not.toBeFocused();
    await expect(calendar.locator(".r-occ:focus")).toHaveCount(1);
  }
  await expect(range).toHaveText(before!);
});
