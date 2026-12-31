// Changing routines on the engine, through the screens as they are. The page is a viewer of a web
// host on an engine of this file's own (own-engine.ts), and the engine's owner: every control that
// writes is there from the start. Another viewer of the host plays the other devices, changing and
// removing routines through the bridge as their screens would. What a check did is read back from
// the engine through the bridge's own reads, never only from the screen. A check that needs a
// write's answer lost holds it in the page's own bridge socket, as a connection that drops it would.

import { expect, test, type Page } from "@playwright/test";
import type {
  ClawtrateState,
  Routine,
  RoutineRuns,
  RoutineSchedule,
} from "../packages/core/src/index.ts";
import { fieldsOf, MAX_ROUTINE_TEXT_CHARS } from "../packages/core/src/index.ts";
import { schedule, seedBot, seedCommand, seedRoutine } from "./seed.ts";
import { ownEngine } from "./own-engine.ts";
import { pickFrom } from "../e2e/pick-from.ts";

const url = ownEngine();
const NY = "America/New_York";

test.use({ timezoneId: NY, locale: "en-US" });

const HOURLY: RoutineSchedule = schedule({ kind: "every", everyMs: 3_600_000 });

const view = (page: Page) => page.getByTestId("routines-view");
const editor = (page: Page) => page.getByTestId("routine-editor");
const row = (page: Page, name: string) =>
  view(page).getByTestId("routine-row").filter({ hasText: name });
const save = (page: Page) =>
  editor(page).getByRole("button", { name: /^(Save changes|Create routine)$/ });

async function openRoutines(page: Page): Promise<void> {
  await page.goto(url());
  await page.getByRole("button", { name: "Routines", exact: true }).click();
  await expect(view(page)).toBeVisible();
}

async function openPage(page: Page, name: string): Promise<void> {
  await openRoutines(page);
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
const runsOf = (id: string) =>
  seedCommand<RoutineRuns>(url(), () => ({ type: "readRoutineRuns", id, offset: 0 }));
/** Every routine of a bot named `name`, as the engine has them. */
async function named(botId: string, name: string): Promise<Routine[]> {
  const { routines } = await seedCommand<{ routines: Routine[] }>(url(), () => ({
    type: "readBotRoutines",
    botId,
  }));
  return routines.filter((each) => each.name === name);
}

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

const remove = (id: string) =>
  seedCommand<{ status: string }>(url(), (stamp, state) => ({
    type: "removeRoutine",
    id,
    listedOn: state.connection.hello,
    stamp,
  }));

type Reply = (value?: unknown, error?: string) => void;
const UNANSWERED = { status: "unknown", error: "The engine didn't answer." };

/**
 * The page's bridge, with one command held at a time. `holdLate` answers a command as unanswered
 * without sending it; `land` sends it on later, as a write whose answer was lost might arrive,
 * and drops its answer. `holdCommand` holds one command: sent on (`forward`) with its answer held,
 * or not sent at all; either way the test gives the answer, or an error for one not sent. `omit`
 * leaves a routine out of the host's list, as a list past its cap of 200 would. `freeze` keeps the
 * list as the page last drew it, as a page whose next list hasn't come yet.
 */
async function intercept(page: Page) {
  let reads = 0;
  let late: { type: string; land?: () => void } | null = null;
  let held: { type: string; forward: boolean; ready: (reply: Reply) => void } | null = null;
  let omitted: string | null = null;
  let older = false;
  let frozen = false;
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    let hold: { id: string; ready: (reply: Reply) => void } | null = null;
    const dropped = new Set<string>();
    ws.onMessage((message) => {
      const request = JSON.parse(String(message)) as { id: string; command?: { type: string } };
      const type = request.command?.type;
      if (type === "readRoutineRuns") reads++;
      if (late && type === late.type) {
        const it = late;
        late = null;
        it.land = () => {
          dropped.add(request.id);
          server.send(message);
        };
        ws.send(JSON.stringify({ type: "result", id: request.id, ok: true, value: UNANSWERED }));
        return;
      }
      if (held && type === held.type) {
        const it = held;
        held = null;
        if (it.forward) hold = { id: request.id, ready: it.ready };
        else
          return it.ready((value, error) =>
            ws.send(
              JSON.stringify(
                error === undefined
                  ? { type: "result", id: request.id, ok: true, value }
                  : { type: "result", id: request.id, ok: false, error },
              ),
            ),
          );
      }
      server.send(message);
    });
    server.onMessage((message) => {
      const response = JSON.parse(String(message)) as {
        type: string;
        id?: string;
        value?: unknown;
        state?: ClawtrateState;
        patch?: { set?: Partial<ClawtrateState> };
      };
      // As an engine from before would show itself: no routine kept to put back, so Delete asks.
      if (older) {
        const connection = response.state?.connection ?? response.patch?.set?.connection;
        if (connection) delete connection.routineRestore;
        if (response.type === "result" && response.value && typeof response.value === "object")
          delete (response.value as { restorable?: true }).restorable;
        message = JSON.stringify(response);
      }
      if (frozen && response.patch?.set?.routines) {
        delete response.patch.set.routines;
        message = JSON.stringify(response);
      }
      // A full state, or a patch's new routines when the list changed since the last one sent.
      const routines = response.state?.routines ?? response.patch?.set?.routines;
      if (routines && omitted !== null) {
        // The host's list, as one past its cap would be: this routine left out of it.
        routines.routines = routines.routines.filter((routine) => routine.name !== omitted);
        routines.omitted = 1;
        return ws.send(JSON.stringify(response));
      }
      if (response.type === "result" && response.id && dropped.delete(response.id)) return;
      if (hold && response.type === "result" && response.id === hold.id) {
        hold.ready((value = response.value) => ws.send(JSON.stringify({ ...response, value })));
        hold = null;
      } else ws.send(message);
    });
  });
  return {
    runReads: () => reads,
    holdLate(type: string) {
      const it: { type: string; land?: () => void } = { type };
      late = it;
      return { land: () => it.land?.() };
    },
    /** The host's list leaves out the routine `name` from now on, or none again with null. */
    omit(name: string | null) {
      omitted = name;
    },
    /** The engine shows itself as one from before it kept deleted routines: Delete asks first. */
    asOlderEngine() {
      older = true;
    },
    /** The page's list stays as it is drawn, or follows the host's again with false. */
    freeze(on: boolean) {
      frozen = on;
    },
    holdCommand(type: string, forward: boolean): Promise<Reply> {
      const ready = Promise.withResolvers<Reply>();
      held = { type, forward, ready: ready.resolve };
      return ready.promise;
    },
  };
}

test("the engine's owner is offered every write from the start: no read tier, and no admin to ask for", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Aspen");
  const made = await seedRoutine(url(), { botId, name: "Aspen owner", schedule: HOURLY });
  await openRoutines(page);
  await expect(row(page, made.name).getByRole("switch")).toBeVisible();
  await expect(view(page).getByTestId("new-routine")).toBeVisible();
  await expect(view(page).getByRole("button", { name: "Request admin access" })).toHaveCount(0);
});

test("F-189 F-354: a routine made in the form is on the engine as written, and waits for its slot", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Cedar");
  await seedBot(url(), "Holly");
  const name = "Cedar made here";
  await openRoutines(page);
  await view(page).getByTestId("new-routine").click();
  await pickFrom(editor(page).getByLabel("Bot"), "Holly");
  await editor(page).getByText("More", { exact: true }).click();
  await expect(editor(page).getByLabel("Runs in")).toHaveAccessibleName(
    "Runs in: A new task each run",
  );
  await expect(editor(page)).toContainText("Creating it doesn't run it.");
  await pickFrom(editor(page).getByLabel("Bot"), "Cedar");
  await editor(page).getByLabel("Name").fill(name);
  await editor(page).getByLabel("Instruction").fill("Say hello");
  await pickFrom(editor(page).getByLabel("Repeats"), "Every few hours or minutes");
  await editor(page).getByLabel("Every", { exact: true }).fill("5");
  const before = Date.now();
  await save(page).click();
  await expect(view(page).getByRole("heading", { name })).toBeVisible();
  await expect(view(page).getByTestId("no-runs")).toContainText("No runs yet. The first is due");
  const [made] = await named(botId, name);
  expect(made).toMatchObject({
    botId,
    text: "Say hello",
    schedule: { kind: "every", everyMs: 300_000 },
    target: "isolated",
    delivery: "none",
    enabled: true,
  });
  // Making it did not run it: it waits for its slot, a whole interval on.
  expect((await runsOf(made!.id)).runs).toEqual([]);
  expect(made!.lastRunAt).toBeNull();
  expect(made!.nextRunAt!).toBeGreaterThanOrEqual(before + 300_000);
});

test("#6567: the schedule is visible on opening and stays visible when switching bots", async ({
  page,
}) => {
  const names = ["Thistle", "Sunflower", "Snapdragon"];
  for (const name of names) await seedBot(url(), name);
  await openRoutines(page);
  await view(page).getByTestId("new-routine").click();
  const form = editor(page);
  const expectSchedule = async () => {
    await expect(form.getByLabel("Time zone")).toBeVisible();
    await expect(form.getByLabel("Repeats")).toBeVisible();
  };
  await expectSchedule();
  for (const name of [...names, ...names]) {
    await pickFrom(form.getByLabel("Bot"), name);
    await expectSchedule();
  }
  await pickFrom(form.getByLabel("Repeats"), "Every few hours or minutes");
  await expect(form.getByLabel("Every", { exact: true })).toBeVisible();
});

test("F-196: a new routine for a bot whose routines run on London time is saved and reopens in London", async ({
  page,
}) => {
  // This device is in New York; the bot's routines run on London time.
  const botId = await seedBot(url(), "Hawthorn");
  const london = schedule({ kind: "cron", expr: "0 9 * * 1-5", tz: "Europe/London" });
  await seedRoutine(url(), { botId, name: "Hawthorn first", schedule: london });
  await seedRoutine(url(), { botId, name: "Hawthorn second", schedule: london });
  const name = "Hawthorn made here";
  await openRoutines(page);
  await view(page).getByTestId("new-routine").click();
  await pickFrom(editor(page).getByLabel("Bot"), "Hawthorn");
  await expect(editor(page).getByLabel("Time zone")).toHaveAccessibleName("Time zone: London");
  await editor(page).getByLabel("Name").fill(name);
  await editor(page).getByLabel("Instruction").fill("Say hello");
  await save(page).click();
  await expect(view(page).getByRole("heading", { name })).toBeVisible();
  const [made] = await named(botId, name);
  expect(made?.schedule).toMatchObject({ kind: "cron", expr: "0 8 * * 1-5", tz: "Europe/London" });
  await view(page).getByRole("button", { name: "Edit", exact: true }).click();
  await expect(editor(page).getByLabel("Time zone")).toHaveAccessibleName("Time zone: London");
});

test("F-196: a cron expression typed in the form is saved in the zone chosen for it", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Wisteria");
  const name = "Wisteria typed";
  await openRoutines(page);
  await view(page).getByTestId("new-routine").click();
  await pickFrom(editor(page).getByLabel("Bot"), "Wisteria");
  await editor(page).getByLabel("Name").fill(name);
  await editor(page).getByLabel("Instruction").fill("Say hello");
  await pickFrom(editor(page).getByLabel("Repeats"), "Once");
  await editor(page).getByText("More", { exact: true }).click();
  await editor(page).getByLabel("Cron expression").fill("0 8 15 * *");
  await pickFrom(editor(page).getByLabel("Time zone"), "Paris");
  await expect(editor(page).getByLabel("Time zone")).toHaveAccessibleName("Time zone: Paris");
  await expect(editor(page).getByTestId("preview")).toContainText(" at 8:00 AM");
  await save(page).click();
  await expect(view(page).getByRole("heading", { name })).toBeVisible();
  const [made] = await named(botId, name);
  expect(made?.schedule).toMatchObject({ kind: "cron", expr: "0 8 15 * *", tz: "Europe/Paris" });
});

test("F-189: a create whose answer never came is checked, and saving again never overwrites the one that landed late and was changed", async ({
  page,
}) => {
  const bridge = await intercept(page);
  const botId = await seedBot(url(), "Laurel");
  const name = "Laurel landed late";
  await openRoutines(page);
  await view(page).getByTestId("new-routine").click();
  await pickFrom(editor(page).getByLabel("Bot"), "Laurel");
  await editor(page).getByLabel("Name").fill(name);
  await editor(page).getByLabel("Instruction").fill("Say hello");
  const late = bridge.holdLate("createRoutine");
  await save(page).click();
  const unknown = editor(page).getByTestId("editor-unknown");
  await unknown.getByRole("button", { name: "Check now" }).click();
  await expect(unknown).toContainText("Saving again won’t make a second routine");
  expect(await named(botId, name)).toEqual([]);
  // The first create arrives after all, and another viewer changes it.
  late.land();
  await expect.poll(async () => (await named(botId, name)).length).toBe(1);
  const [first] = await named(botId, name);
  await change(first!, { text: "Please wait" });
  await unknown.getByRole("button", { name: "Save again" }).click();
  await expect(editor(page)).toHaveCount(0);
  // The same create reached the engine twice. The other viewer's change stands.
  expect((await readBack(first!.id))?.text).toBe("Please wait");
  expect(await named(botId, name)).toHaveLength(1);
});

test("F-195: a schedule that never runs is refused before it is sent, and keeps what was typed", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Myrtle");
  const name = "Myrtle never";
  await openRoutines(page);
  await view(page).getByTestId("new-routine").click();
  await pickFrom(editor(page).getByLabel("Bot"), "Myrtle");
  await editor(page).getByLabel("Name").fill(name);
  await editor(page).getByLabel("Instruction").fill("Say hello");
  await editor(page).locator("summary", { hasText: "More" }).click();
  await editor(page).getByLabel("Cron expression").fill("0 0 30 2 *");
  await save(page).click();
  await expect(editor(page)).toContainText("This never runs in the next eight years.");
  await expect(editor(page).getByTestId("editor-refused")).toHaveCount(0);
  await expect(editor(page).getByLabel("Name")).toHaveValue(name);
  expect(await named(botId, name)).toEqual([]);
  await editor(page).getByRole("button", { name: "Cancel" }).click();
});

test("F-195: the form keeps schedules five minutes apart", async ({ page }) => {
  const botId = await seedBot(url(), "Poppy");
  const name = "Poppy too often";
  await openRoutines(page);
  await view(page).getByTestId("new-routine").click();
  await pickFrom(editor(page).getByLabel("Bot"), "Poppy");
  await editor(page).getByLabel("Name").fill(name);
  await editor(page).getByLabel("Instruction").fill("Say hello");
  await editor(page).locator("summary", { hasText: "More" }).click();
  await editor(page).getByLabel("Cron expression").fill("*/7 * * * *");
  await save(page).click();
  await expect(editor(page)).toContainText("Routines run at least 5 minutes apart.");
  expect(await named(botId, name)).toEqual([]);
  await editor(page).getByRole("button", { name: "Cancel" }).click();
});

test("F-189: a new name leaves a one-time schedule's time and the instruction as the engine has them", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Tansy");
  const at = new Date(Date.now() + 40 * 86_400_000).toISOString().replace(/\.\d+Z$/u, ".000Z");
  const made = await seedRoutine(url(), {
    botId,
    name: "Tansy once",
    text: "Please wait",
    schedule: schedule({ kind: "at", at }),
  });
  await openPage(page, made.name);
  await view(page).getByRole("button", { name: "Edit", exact: true }).click();
  await editor(page).getByLabel("Name").fill("Tansy once renamed");
  await save(page).click();
  await expect(view(page).getByRole("heading", { name: "Tansy once renamed" })).toBeVisible();
  const after = await readBack(made.id);
  expect(after?.name).toBe("Tansy once renamed");
  expect(Date.parse(after!.schedule.at!)).toBe(Date.parse(at));
  expect(after?.text).toBe("Please wait");
});

test("F-189: a new name leaves a routine's own time zone and next run as the engine has them", async ({
  page,
}) => {
  // The viewer is in New York; the routine runs on weekdays at 5:00 PM, London time.
  const botId = await seedBot(url(), "Yarrow");
  const made = await seedRoutine(url(), {
    botId,
    name: "Yarrow in London",
    schedule: schedule({ kind: "cron", expr: "0 17 * * 1-5", tz: "Europe/London" }),
  });
  await openPage(page, made.name);
  await view(page).getByRole("button", { name: "Edit", exact: true }).click();
  await editor(page).getByLabel("Name").fill("Yarrow renamed");
  await save(page).click();
  await expect(view(page).getByRole("heading", { name: "Yarrow renamed" })).toBeVisible();
  const after = await readBack(made.id);
  expect(after?.name).toBe("Yarrow renamed");
  expect(after?.schedule).toMatchObject({
    kind: "cron",
    expr: "0 17 * * 1-5",
    tz: "Europe/London",
  });
  expect(after?.nextRunAt).toBe(made.nextRunAt);
});

// The engine's editor has no time zone of its own: a schedule is in this device's zone
// (packages/ui/src/routines/Editor.tsx, `tzField` and "On the engine a schedule is always in this
// device's zone").
test("F-189: Once writes the chosen time in this device's zone as an instant", async ({ page }) => {
  const botId = await seedBot(url(), "Violet");
  const made = await seedRoutine(url(), { botId, name: "Violet becomes once", schedule: HOURLY });
  await openPage(page, made.name);
  await view(page).getByRole("button", { name: "Edit", exact: true }).click();
  await pickFrom(editor(page).getByLabel("Repeats"), "Once");
  await expect(editor(page).getByLabel("Time zone")).toHaveCount(0);
  await editor(page).getByLabel("Date", { exact: true }).fill("2035-01-01");
  await editor(page).getByLabel("Time", { exact: true }).fill("09:00");
  await save(page).click();
  await expect(editor(page)).toHaveCount(0);
  await expect(view(page).getByTestId("routine-facts")).toContainText(
    "Once, Jan 1, 2035 at 9:00 AM",
  );
  await expect(view(page).getByTestId("no-runs")).toContainText("Jan 1, 2035 9:00 AM");
  expect((await readBack(made.id))?.schedule).toMatchObject({
    kind: "at",
    at: "2035-01-01T14:00:00.000Z",
  });
});

test("F-189: another viewer's change while the editor is open is shown before saving, and nothing of theirs is overwritten", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Heath");
  const made = await seedRoutine(url(), { botId, name: "Heath contested", schedule: HOURLY });
  await openPage(page, made.name);
  await view(page).getByRole("button", { name: "Edit", exact: true }).click();
  await editor(page).getByLabel("Name").fill("Heath contested, mine");
  await change(made, { text: "Please wait, theirs" });
  const note = editor(page).getByTestId("editor-changed");
  await expect(note).toContainText("This routine was changed elsewhere while you were editing.");
  await note.getByRole("button", { name: "Show the new version" }).click();
  await expect(editor(page).getByLabel("Instruction")).toHaveValue("Please wait, theirs");
  await expect(editor(page).getByTestId("your-version")).toBeVisible();
  // Nothing was written while the note was up.
  expect((await readBack(made.id))?.name).toBe(made.name);
  await editor(page).getByLabel("Name").fill("Heath contested, merged");
  await save(page).click();
  await expect(editor(page)).toHaveCount(0);
  expect(await readBack(made.id)).toMatchObject({
    name: "Heath contested, merged",
    text: "Please wait, theirs",
  });
});

test("#6427: what the person typed stays under Your version through two changes made elsewhere, with what they typed on the version shown", async ({
  page,
}) => {
  const at = (minute: number) => schedule({ kind: "cron", expr: `${minute} 8 * * *`, tz: NY });
  const botId = await seedBot(url(), "Sorrel");
  const made = await seedRoutine(url(), { botId, name: "Sorrel twice", schedule: at(25) });
  await openPage(page, made.name);
  await view(page).getByRole("button", { name: "Edit", exact: true }).click();
  const time = editor(page).getByLabel("Time", { exact: true });
  await time.fill("08:40");
  const note = editor(page).getByTestId("editor-changed");
  await change(made, { schedule: at(30) });
  await note.getByRole("button", { name: "Show the new version" }).click();
  await expect(time).toHaveValue("08:30");
  await editor(page).getByLabel("Name").fill("Sorrel twice, mine");

  // Changed again elsewhere, and shown again.
  await change((await readBack(made.id))!, { schedule: at(47) });
  await note.getByRole("button", { name: "Show the new version" }).click();
  await expect(time).toHaveValue("08:47");
  await expect(editor(page).getByLabel("Name")).toHaveValue(made.name);
  const mine = editor(page).getByTestId("your-version");
  await mine.getByText("Your version").click();
  await expect(mine).toContainText("Sorrel twice, mine");
  await expect(mine).toContainText("8:40");
  await mine.getByRole("button", { name: "Use my version" }).click();
  await expect(time).toHaveValue("08:40");
  await expect(editor(page).getByLabel("Name")).toHaveValue("Sorrel twice, mine");
  await save(page).click();
  await expect(editor(page)).toHaveCount(0);
  expect(await readBack(made.id)).toMatchObject({
    name: "Sorrel twice, mine",
    schedule: { kind: "cron", expr: "40 8 * * *" },
  });
});

test("F-189: accepting a conflict saves only fields edited from the original", async ({ page }) => {
  const botId = await seedBot(url(), "Pine");
  const made = await seedRoutine(url(), { botId, name: "Pine overwrite", schedule: HOURLY });
  await openPage(page, made.name);
  await view(page).getByRole("button", { name: "Edit", exact: true }).click();
  await editor(page).getByLabel("Name").fill("Pine, my name");
  await change(made, { text: "Their new instruction." });
  await editor(page).getByRole("button", { name: "Save mine anyway" }).click();
  await expect(editor(page)).toHaveCount(0);
  expect(await readBack(made.id)).toMatchObject({
    name: "Pine, my name",
    text: "Their new instruction.",
  });
});

test("F-189: checking an unanswered edit shows a conflict only when the write differs", async ({
  page,
}) => {
  const bridge = await intercept(page);
  const botId = await seedBot(url(), "Alder");
  for (const lands of [false, true]) {
    const made = await seedRoutine(url(), { botId, name: `Alder ${lands}`, schedule: HOURLY });
    const name = `Alder ${lands}, mine`;
    await openPage(page, made.name);
    await view(page).getByRole("button", { name: "Edit", exact: true }).click();
    await editor(page).getByLabel("Name").fill(name);
    const held = bridge.holdCommand("updateRoutine", lands);
    await save(page).click();
    const reply = await held;
    const liveName = lands ? name : `Alder ${lands}, theirs`;
    if (!lands) await change(made, { name: liveName });
    await expect(view(page).locator("h1")).toHaveText(liveName);
    reply(UNANSWERED);
    const conflict = editor(page).getByTestId("editor-changed");
    const unknown = editor(page).getByTestId("editor-unknown");
    await expect(conflict).toHaveCount(0);
    await unknown.getByRole("button", { name: "Check now" }).click();
    if (lands) {
      await expect(unknown).toContainText(`${name} now reads as you typed it.`);
      await expect(conflict).toHaveCount(0);
      await unknown.getByRole("button", { name: "Close" }).click();
    } else {
      await expect(conflict).toBeVisible();
      await expect(unknown).toHaveCount(0);
      await conflict.getByRole("button", { name: "Save mine anyway" }).click();
      await expect(editor(page)).toHaveCount(0);
    }
    expect((await readBack(made.id))?.name).toBe(name);
  }
});

// Below the engine's own limit an instruction is never cut (packages/engine-client/src/commands/
// routines.ts, `routineOf`), so a long one is checked whole.
test("F-189: checking an unanswered edit that another viewer partly put back shows a conflict, not the old version", async ({
  page,
}) => {
  const bridge = await intercept(page);
  const botId = await seedBot(url(), "Fescue");
  const made = await seedRoutine(url(), { botId, name: "Fescue put back", schedule: HOURLY });
  const name = "Fescue, my partly undone edit";
  await openPage(page, made.name);
  await view(page).getByRole("button", { name: "Edit", exact: true }).click();
  await editor(page).getByLabel("Name").fill(name);
  await editor(page).getByLabel("Instruction").fill("Please wait");
  const held = bridge.holdCommand("updateRoutine", true);
  await save(page).click();
  const reply = await held;
  // The save landed. Another viewer puts the instruction back; the name stays this save's.
  const landed = (await readBack(made.id))!;
  expect(landed).toMatchObject({ name, text: "Please wait" });
  await change(landed, { text: made.text });
  await expect(view(page).locator("h1")).toHaveText(name);
  reply(UNANSWERED);
  const unknown = editor(page).getByTestId("editor-unknown");
  await unknown.getByRole("button", { name: "Check now" }).click();
  await expect(editor(page).getByTestId("editor-changed")).toBeVisible();
  await expect(unknown).toHaveCount(0);
  await editor(page).getByRole("button", { name: "Cancel" }).click();
  expect(await readBack(made.id)).toMatchObject({ name, text: made.text });
});

test("F-189: a save in doubt with a long instruction is found as saved, after a create and after an edit", async ({
  page,
}) => {
  const bridge = await intercept(page);
  const botId = await seedBot(url(), "Sedge");
  const long = "x".repeat(MAX_ROUTINE_TEXT_CHARS - 1);
  const name = "Sedge long";
  await openRoutines(page);
  await view(page).getByTestId("new-routine").click();
  await pickFrom(editor(page).getByLabel("Bot"), "Sedge");
  await editor(page).getByLabel("Name").fill(name);
  await editor(page).getByLabel("Instruction").fill(long);
  const late = bridge.holdLate("createRoutine");
  await save(page).click();
  const unknown = editor(page).getByTestId("editor-unknown");
  await expect(unknown).toBeVisible();
  late.land();
  await expect.poll(async () => (await named(botId, name)).length).toBe(1);
  await unknown.getByRole("button", { name: "Check now" }).click();
  await expect(editor(page)).toHaveCount(0);
  await expect(view(page).getByRole("heading", { name })).toBeVisible();
  expect((await named(botId, name))[0]?.text).toBe(long);

  const made = await seedRoutine(url(), { botId, name: "Sedge long edit", schedule: HOURLY });
  await openPage(page, made.name);
  await view(page).getByRole("button", { name: "Edit", exact: true }).click();
  await editor(page).getByLabel("Instruction").fill(long);
  const held = bridge.holdCommand("updateRoutine", true);
  await save(page).click();
  (await held)(UNANSWERED);
  await unknown.getByRole("button", { name: "Check now" }).click();
  await expect(unknown).toContainText(`${made.name} now reads as you typed it.`);
  await expect(editor(page).getByTestId("editor-changed")).toHaveCount(0);
  await unknown.getByRole("button", { name: "Close" }).click();
  expect((await readBack(made.id))?.text).toBe(long);
});

test("F-189: an editor opened from one bot's read checks a routine the whole list left out with a read of its own", async ({
  page,
}) => {
  const bridge = await intercept(page);
  const botId = await seedBot(url(), "Ninebark");
  const name = "Ninebark left out";
  await openRoutines(page);
  bridge.omit(name);
  const made = await seedRoutine(url(), { botId, name, schedule: HOURLY });
  await expect(view(page).getByTestId("routines-omitted")).toBeVisible();
  await expect(row(page, name)).toHaveCount(0);
  await pickFrom(view(page).getByRole("button", { name: /^Bots: / }), "Ninebark");
  await row(page, name).locator(".r-row-main").click();
  await page
    .getByTestId("routine-editor")
    .getByRole("button", { name: "Runs and details" })
    .click();
  const held = bridge.holdCommand("readRoutine", true);
  await view(page).getByRole("button", { name: "Edit", exact: true }).click();
  await expect(editor(page).getByLabel("Name")).toHaveValue(name);
  await expect(editor(page).getByTestId("editor-deleted")).toHaveCount(0);
  (await held)();
  await editor(page).getByLabel("Name").fill("Ninebark renamed");
  await save(page).click();
  await expect(editor(page)).toHaveCount(0);
  expect((await readBack(made.id))?.name).toBe("Ninebark renamed");
});

test("F-189: a save's late answer leaves a routine deleted meanwhile as a draft, saved as a new routine that runs when the original did", async ({
  page,
}) => {
  const bridge = await intercept(page);
  const botId = await seedBot(url(), "Olivine");
  const made = await seedRoutine(url(), { botId, name: "Olivine original", schedule: HOURLY });
  const name = "Olivine kept draft";
  await openPage(page, made.name);
  await view(page).getByRole("button", { name: "Edit", exact: true }).click();
  await editor(page).getByLabel("Name").fill(name);
  // The save reaches the engine; its answer is held while another viewer deletes the routine.
  const held = bridge.holdCommand("updateRoutine", true);
  await save(page).click();
  const reply = await held;
  expect((await remove(made.id)).status).toBe("removed");
  await expect(editor(page).getByTestId("editor-deleted")).toBeVisible();
  // The save's answer arrives late: the editor stays, with the draft and its copy offered.
  reply();
  await expect(editor(page).getByTestId("editor-deleted")).toBeVisible();
  await expect(editor(page).getByLabel("Name")).toHaveValue(name);
  const copy = editor(page).getByRole("button", { name: "Save as a new routine" });
  await expect(copy).toBeVisible();
  await copy.click();
  await expect(editor(page)).toHaveCount(0);
  await expect(view(page).getByRole("heading", { name })).toBeVisible();
  const [made2] = await named(botId, name);
  expect(made2?.id).not.toBe(made.id);
  // The copy runs when the original did: it keeps the original's anchor.
  expect(made2?.schedule).toEqual(made.schedule);
  expect(made2?.nextRunAt).toBe(made.nextRunAt);
  expect(await readBack(made.id)).toBeNull();
});

// A routine that runs in one task can't be copied whole: a copy would run in a task of its own
// (packages/engine-client/src/commands/routines.ts, `canRecreate`).
test("F-189: one that runs in one task, deleted while its editor is open, keeps the draft without offering an incomplete copy", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Sorrelwood");
  const made = await seedRoutine(url(), {
    botId,
    name: "Sorrelwood shared",
    schedule: HOURLY,
    target: "other",
  });
  await openPage(page, made.name);
  await view(page).getByRole("button", { name: "Edit", exact: true }).click();
  await editor(page).getByLabel("Name").fill("Sorrelwood draft");
  expect((await remove(made.id)).status).toBe("removed");
  await expect(editor(page).getByTestId("editor-deleted")).toBeVisible();
  await expect(editor(page).getByLabel("Name")).toHaveValue("Sorrelwood draft");
  await expect(editor(page).getByRole("button", { name: "Save as a new routine" })).toHaveCount(0);
  await editor(page).getByTestId("editor-deleted").getByRole("button", { name: "Close" }).click();
  expect(await named(botId, "Sorrelwood draft")).toEqual([]);
});

test("F-350: the switch pauses and resumes it on the engine, and the list says Paused", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Larkspur");
  const made = await seedRoutine(url(), { botId, name: "Larkspur switch", schedule: HOURLY });
  await openRoutines(page);
  await row(page, made.name).getByRole("switch").click();
  await expect(view(page).getByRole("region", { name: "Paused" })).toContainText(made.name);
  await expect(row(page, made.name)).toContainText("Larkspur · Every hour");
  expect(await readBack(made.id)).toMatchObject({ enabled: false, nextRunAt: null });
  await row(page, made.name).locator(".r-row-main").click();
  await page
    .getByTestId("routine-editor")
    .getByRole("button", { name: "Runs and details" })
    .click();
  await expect(view(page).getByTestId("routine-state")).toHaveText(
    "Paused. It won't run until resumed.",
  );
  await view(page).getByRole("button", { name: "Resume" }).click();
  await expect(view(page).getByTestId("routine-state")).toHaveText("Runs every hour.");
  expect((await readBack(made.id))?.enabled).toBe(true);
});

// On the engine a second Run now while the last run's turn is still going is taken, and the
// engine records it as skipped (packages/engine/src/checkins/commands.ts, `run`).
test("F-351: Run now runs it and reads Running while its turn goes on, and one while it runs is recorded as skipped", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Clematis");
  const made = await seedRoutine(url(), {
    botId,
    name: "Clematis run now",
    text: "Please wait",
    schedule: HOURLY,
  });
  await openPage(page, made.name);
  await view(page).getByRole("button", { name: "Run now" }).click();
  const runs = view(page).getByTestId("run-row");
  await expect(runs).toHaveCount(1);
  await expect(runs.first()).toContainText("Running");
  await view(page).getByRole("button", { name: "Run now" }).click();
  await expect(runs).toHaveCount(2);
  await expect(runs.first()).toContainText("Skipped: Its last run has not finished.");
  expect((await runsOf(made.id)).runs.map(({ status, turn }) => [status, turn ?? null])).toEqual([
    ["skipped", null],
    ["ok", "running"],
  ]);
  // A paused routine runs once and stays paused.
  await view(page).getByRole("button", { name: "Pause" }).click();
  await expect(view(page).getByRole("button", { name: "Run once now" })).toBeVisible();
  // Its turn is stopped, so nothing is left running.
  await page.getByTestId("bot-list").getByTestId("bot").filter({ hasText: "Clematis" }).click();
  const tasks = page.getByRole("list", { name: "Clematis's tasks" });
  await tasks.getByTestId("routine-runs").click();
  await tasks.locator("li[data-run]").getByTestId("task").first().click();
  await page.getByRole("button", { name: "Stop Clematis" }).click();
  await expect.poll(async () => (await runsOf(made.id)).runs.at(-1)?.turn).toBe("stopped");
});

for (const skip of [true, false]) {
  test(`F-190: Run history shows Done after Run now${skip ? " and a skipped second Run now" : ""} with one more read`, async ({
    page,
    context,
  }) => {
    const bridge = await intercept(page);
    const bot = skip ? "Cowslip" : "Harebell";
    const botId = await seedBot(url(), bot);
    const made = await seedRoutine(url(), {
      botId,
      name: `${bot} watering`,
      text: "Ask me a question",
      schedule: HOURLY,
    });
    await openPage(page, made.name);
    const now = view(page).getByRole("button", { name: "Run now" });
    const rows = view(page).getByTestId("run-row");
    await now.click();
    await expect(rows.last()).toContainText("Waiting for you");
    if (skip) {
      await now.click();
      await expect(rows.first()).toContainText("Skipped: the last run is waiting for you.");
      await expect(rows.last()).toContainText("Waiting for you");
    }
    const reads = bridge.runReads();
    // Answer elsewhere so the history stays open throughout the turn.
    const other = await context.newPage();
    await openRoutines(other);
    await expect(row(other, made.name)).toContainText("Waiting for you");
    if (!skip) {
      await row(other, made.name).locator(".r-row-main").click();
      await other
        .getByTestId("routine-editor")
        .getByRole("button", { name: "Runs and details" })
        .click();
    }
    const source = skip ? row(other, made.name) : view(other).getByTestId("run-list");
    await source.getByRole("button", { name: "Open chat" }).click();
    await other.getByTestId("question-card").getByRole("button", { name: "North bed" }).click();
    await expect.poll(async () => (await runsOf(made.id)).runs.at(-1)?.turn).toBe("done");
    await expect(rows.last()).toContainText("Done");
    await expect(view(page).getByRole("button", { name: "Open chat" })).toHaveCount(0);
    expect(bridge.runReads()).toBe(reads + 1);
  });
}

test("F-759 F-760: a routine made from a template, its schedule changed, run now and found in History", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Lupin");
  await openRoutines(page);
  await view(page).getByRole("button", { name: "Use the Reading roundup template" }).click();
  // The template fills the form; nothing is made until Create.
  await expect(editor(page).getByLabel("Name")).toHaveValue("Reading roundup");
  await expect(editor(page).getByLabel("Repeats")).toHaveAccessibleName("Repeats: Weekly");
  expect(await named(botId, "Reading roundup")).toEqual([]);
  await pickFrom(editor(page).getByLabel("Bot"), "Lupin");
  const name = "Lupin reading roundup";
  await editor(page).getByLabel("Name").fill(name);
  await pickFrom(editor(page).getByLabel("Repeats"), "Choose days");
  await editor(page).getByRole("button", { name: "Monday" }).click();
  await expect(editor(page).getByTestId("preview")).toHaveText(
    /^Next run · (Mon|Wed) \w{3} \d{1,2} at 5:00\u202fPM/u,
  );
  await save(page).click();
  await expect(view(page).getByRole("heading", { name })).toBeVisible();
  const [made] = await named(botId, name);
  expect(made?.schedule).toMatchObject({ kind: "cron", expr: "0 17 * * 1,3" });
  // Run now from its row's menu runs it for real.
  await view(page).getByRole("button", { name: "Back to routines" }).click();
  await row(page, name)
    .getByRole("button", { name: `More for ${name}` })
    .click();
  await page.getByRole("menuitem", { name: /^Run now/ }).click();
  await expect.poll(async () => (await runsOf(made!.id)).runs.length).toBe(1);
  // History has the run, with the opening of the bot's reply, and opens it.
  await view(page).getByRole("button", { name: "History", exact: true }).click();
  const ran = view(page).getByTestId("history-row").filter({ hasText: name });
  await expect(ran).toHaveCount(1);
  await expect(ran).toContainText("Lupin · Started by hand · Hello from the scripted bot.");
  await ran.click();
  await expect(view(page).getByTestId("run-view")).toContainText("Hello from the scripted bot.");
});

test("#6762: Morning brief is made and run with nothing connected, and asks for no calendar", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Aniseed");
  await openRoutines(page);
  await view(page).getByRole("button", { name: "Use the Morning brief template" }).click();
  await pickFrom(editor(page).getByLabel("Bot"), "Aniseed");
  await expect(editor(page).getByTestId("routine-calendar")).toHaveCount(0);
  await expect(editor(page).getByLabel("Instructions")).not.toHaveValue(/calendar/);
  const name = "Aniseed morning brief";
  await editor(page).getByLabel("Name").fill(name);
  await save(page).click();
  await expect(view(page).getByRole("heading", { name })).toBeVisible();
  const [made] = await named(botId, name);
  expect(made?.schedule).toMatchObject({ kind: "cron", expr: "0 8 * * 1-5" });
  await view(page).getByRole("button", { name: "Back to routines" }).click();
  await row(page, name)
    .getByRole("button", { name: `More for ${name}` })
    .click();
  await page.getByRole("menuitem", { name: /^Run now/ }).click();
  await expect.poll(async () => (await runsOf(made!.id)).runs.at(-1)?.turn).toBe("done");
});

test("F-352: Delete removes it from the engine, and an unanswered delete checks both a routine still there and one already gone", async ({
  page,
}) => {
  const bridge = await intercept(page);
  // The confirmation is an older engine's: one that keeps deleted routines deletes at once.
  bridge.asOlderEngine();
  const botId = await seedBot(url(), "Foxglove");
  const made = await seedRoutine(url(), { botId, name: "Foxglove delete", schedule: HOURLY });
  await openPage(page, made.name);
  await view(page).getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Delete…" }).click();
  const dialog = page.getByTestId("routine-delete");
  await expect(dialog).toContainText("It won't run again");
  await expect(dialog).toContainText("It hasn't run yet.");
  const missed = bridge.holdCommand("removeRoutine", false);
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  (await missed)(UNANSWERED);
  const check = dialog.getByRole("button", { name: "Check now" });
  await expect(check).toBeFocused();
  await expect(dialog.getByRole("button", { name: "Delete again" })).toHaveCount(0);
  await check.click();
  await expect(dialog).toContainText("still lists this routine. The delete may still arrive.");
  expect((await readBack(made.id))?.id).toBe(made.id);
  const landed = bridge.holdCommand("removeRoutine", true);
  await dialog.getByRole("button", { name: "Delete again" }).click();
  (await landed)(UNANSWERED);
  await expect(check).toBeFocused();
  await check.click();
  await expect(dialog).toHaveCount(0);
  await expect(view(page).getByRole("heading", { name: "Routines" })).toBeVisible();
  await expect(row(page, made.name)).toHaveCount(0);
  expect(await readBack(made.id)).toBeNull();
});

test("F-352: an unanswered delete can be closed without saying it was deleted", async ({
  page,
}) => {
  const bridge = await intercept(page);
  bridge.asOlderEngine();
  const botId = await seedBot(url(), "Gorse");
  const made = await seedRoutine(url(), {
    botId,
    name: "Gorse delete and leave",
    schedule: HOURLY,
  });
  await openPage(page, made.name);
  await view(page).getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Delete…" }).click();
  const dialog = page.getByTestId("routine-delete");
  const missed = bridge.holdCommand("removeRoutine", false);
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  (await missed)(UNANSWERED);
  await expect(dialog.getByRole("button", { name: "Check now" })).toBeFocused();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toHaveCount(0);
  // Nothing claimed it gone: the routine is still the engine's, and still shown.
  await expect(view(page).getByRole("heading", { name: made.name })).toBeVisible();
  expect((await readBack(made.id))?.id).toBe(made.id);
});

test("#6427: a delete question opened before another viewer's rename asks again with the new name, and deletes only on a new press", async ({
  page,
}) => {
  const bridge = await intercept(page);
  bridge.asOlderEngine();
  const botId = await seedBot(url(), "Mugwort");
  const made = await seedRoutine(url(), { botId, name: "Mugwort delete", schedule: HOURLY });
  await openPage(page, made.name);
  await view(page).getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Delete…" }).click();
  const dialog = page.getByTestId("routine-delete");
  await expect(dialog.getByRole("heading")).toHaveText("Delete Mugwort delete for Mugwort?");
  await change(made, { name: "Mugwort renamed" });
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(dialog.getByTestId("delete-changed")).toHaveText(
    "This routine changed. Check it before deleting it.",
  );
  await expect(dialog.getByRole("heading")).toHaveText("Delete Mugwort renamed for Mugwort?");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  expect(await readBack(made.id)).toMatchObject({ name: "Mugwort renamed" });
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(await readBack(made.id)).toBeNull();
});

test("#6427: Delete of a routine changed and changed back since its row showed it keeps it and asks first, with no line saying it was deleted", async ({
  page,
}) => {
  const bridge = await intercept(page);
  const botId = await seedBot(url(), "Feverfew");
  const made = await seedRoutine(url(), { botId, name: "Feverfew hour", schedule: HOURLY });
  await openRoutines(page);
  await expect(row(page, made.name)).toBeVisible();
  // Another viewer renames it and names it back before the page's list follows.
  bridge.freeze(true);
  await change(made, { name: "Feverfew renamed" });
  await change((await readBack(made.id))!, { name: made.name });
  await row(page, made.name).locator(".r-row-main").click({ button: "right" });
  await page.getByRole("menu").getByRole("menuitem", { name: "Delete routine" }).click();
  const dialog = page.getByTestId("routine-delete");
  await expect(dialog.getByTestId("delete-changed")).toHaveText(
    "This routine changed. Check it before deleting it.",
  );
  await expect(dialog.getByRole("heading")).toHaveText("Delete Feverfew hour for Feverfew?");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  const notice = view(page).getByTestId("rail-notice");
  await expect(notice).toHaveCount(0);
  expect(await readBack(made.id)).toMatchObject({ name: made.name });
  bridge.freeze(false);
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(notice).toContainText("Deleted “Feverfew hour” for Feverfew");
  await expect(row(page, made.name)).toHaveCount(0);
  expect(await readBack(made.id)).toBeNull();
});

test("F-192: a routine's menu edits, runs, copies and deletes it; its switch pauses it", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Hyssop");
  const made = await seedRoutine(url(), {
    botId,
    name: "Hyssop menu",
    text: "Ask me a question",
    schedule: HOURLY,
  });
  await openRoutines(page);
  const main = row(page, made.name).locator(".r-row-main");
  await main.click({ button: "right" });
  await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText([
    "Edit routine",
    /^Run now/,
    /^Skip next run/,
    "Duplicate",
    "Delete routine",
  ]);
  await page.keyboard.press("Escape");
  await row(page, made.name).getByRole("switch").click();
  await expect(view(page).getByRole("region", { name: "Paused" })).toContainText(made.name);
  await expect.poll(async () => (await readBack(made.id))?.enabled).toBe(false);
  await main.focus();
  await page.keyboard.press("Shift+F10");
  await page.getByRole("menuitem", { name: /^Run once now/ }).click();
  await expect.poll(async () => (await runsOf(made.id)).runs.length).toBe(1);
  expect((await readBack(made.id))?.enabled).toBe(false);
  // The first run changes the row and closes a menu opened on its old version.
  await expect(row(page, made.name)).toContainText("Waiting for you");
  await main.focus();
  await page.keyboard.press("Shift+F10");
  await page.getByRole("menuitem", { name: "Edit routine" }).click();
  await expect(editor(page).getByLabel("Name")).toHaveValue(made.name);
  await editor(page).getByRole("button", { name: "Cancel" }).click();
  // A copy opens filled in, and nothing is made until Create.
  await row(page, made.name)
    .getByRole("button", { name: `More for ${made.name}` })
    .click();
  await page.getByRole("menuitem", { name: "Duplicate" }).click();
  await expect(editor(page).getByLabel("Name")).toHaveValue(`${made.name} copy`);
  expect(await named(botId, `${made.name} copy`)).toEqual([]);
  await editor(page).getByRole("button", { name: "Cancel" }).click();
  await main.focus();
  await page.keyboard.press("Shift+F10");
  // This engine keeps a deleted routine to put back: it goes at once, said with Undo.
  await page.getByRole("menuitem", { name: "Delete routine" }).click();
  await expect(page.getByTestId("routine-delete")).toHaveCount(0);
  await expect(row(page, made.name)).toHaveCount(0);
  await expect(view(page).getByTestId("rail-notice")).toContainText(`Deleted “${made.name}”`);
  expect(await readBack(made.id)).toBeNull();
});

test("F-196: a time-zone change asks again when an unlisted routine would be changed", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Juniperus");
  const cron = (expr: string, tz: string) => schedule({ kind: "cron", expr, tz });
  const one = await seedRoutine(url(), {
    botId,
    name: "Juniperus a",
    schedule: cron("0 9 * * *", NY),
  });
  const two = await seedRoutine(url(), {
    botId,
    name: "Juniperus b",
    schedule: cron("30 17 * * 1-5", "Europe/London"),
  });
  await openRoutines(page);
  await pickFrom(view(page).getByRole("button", { name: /^Bots: / }), "Juniperus");
  const line = view(page).getByTestId("routines-zone");
  await expect(line).toContainText("Mixed:");
  await expect(line).toContainText("New York");
  await expect(line).toContainText("London");
  await line.getByRole("button", { name: "Change…" }).click();
  const dialog = page.getByTestId("routines-zone-dialog");
  await pickFrom(dialog.getByLabel("Time zone"), "Tokyo (Asia/Tokyo)");
  const three = await seedRoutine(url(), {
    botId,
    name: "Juniperus c",
    schedule: cron("0 7 * * *", NY),
  });
  await expect(dialog).not.toContainText(three.name);
  const confirm = dialog.getByRole("button", { name: "Save" });
  await confirm.click();
  await expect(dialog.getByTestId("zone-reconfirm")).toBeVisible();
  await expect(dialog).toContainText(three.name);
  expect((await readBack(one.id))?.schedule.tz).toBe(NY);
  expect((await readBack(two.id))?.schedule.tz).toBe("Europe/London");
  expect((await readBack(three.id))?.schedule.tz).toBe(NY);
  await confirm.click();
  await expect(dialog).toHaveCount(0);
  expect((await readBack(one.id))?.schedule).toMatchObject({
    kind: "cron",
    expr: "0 9 * * *",
    tz: "Asia/Tokyo",
  });
  expect((await readBack(two.id))?.schedule).toMatchObject({
    kind: "cron",
    expr: "30 17 * * 1-5",
    tz: "Asia/Tokyo",
  });
  expect((await readBack(three.id))?.schedule.tz).toBe("Asia/Tokyo");
  await expect(line).toContainText("Routines' time zone: Tokyo");
});

test("F-196: an unanswered zone write is read back before reporting its outcome", async ({
  page,
}) => {
  const bridge = await intercept(page);
  const botId = await seedBot(url(), "Rushes");
  const made = await seedRoutine(url(), {
    botId,
    name: "Rushes zone",
    schedule: schedule({ kind: "cron", expr: "0 9 * * *", tz: NY }),
  });
  await openRoutines(page);
  await pickFrom(view(page).getByRole("button", { name: /^Bots: / }), "Rushes");
  const line = view(page).getByTestId("routines-zone");
  await line.getByRole("button", { name: "Change…" }).click();
  const dialog = page.getByTestId("routines-zone-dialog");
  await pickFrom(dialog.getByLabel("Time zone"), "Tokyo (Asia/Tokyo)");
  const write = bridge.holdCommand("updateRoutine", true);
  await dialog.getByRole("button", { name: "Save" }).click();
  const reply = await write;
  expect((await readBack(made.id))?.schedule.tz).toBe("Asia/Tokyo");
  const read = bridge.holdCommand("readRoutine", false);
  reply(UNANSWERED);
  await expect(line).toContainText("Routines' time zone: checking needed");
  await expect(dialog.getByRole("button", { name: "Saving…" })).toBeDisabled();
  // The read-back fails too: nothing is claimed either way.
  (await read)(undefined, "Read unavailable");
  const check = dialog.getByRole("button", { name: "Check now" });
  await expect(check).toBeFocused();
  await expect(dialog).toContainText(`Couldn't confirm the time zone of ${made.name}.`);
  await expect(line).toContainText("Routines' time zone: checking needed");
  await expect(dialog.getByRole("button", { name: "Save" })).toHaveCount(0);
  const retry = bridge.holdCommand("readRoutine", true);
  await check.click();
  (await retry)();
  await expect(dialog).toHaveCount(0);
  await expect(line).toContainText("Routines' time zone: Tokyo");
  await expect(view(page).getByTestId("b-announcer")).toHaveText(
    "Changed the time zone of 1 routine",
  );
});

test("a delete from a routine's page that answers after the person went to Calendar leaves Calendar shown", async ({
  page,
}) => {
  const bridge = await intercept(page);
  const botId = await seedBot(url(), "Lupine");
  const made = await seedRoutine(url(), {
    botId,
    name: "Lupine noon",
    schedule: HOURLY,
  });
  await seedRoutine(url(), { botId, name: "Lupine three", schedule: HOURLY });
  await openPage(page, made.name);
  const held = bridge.holdCommand("removeRoutine", true);
  await view(page).getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  const reply = await held;
  await view(page).getByRole("button", { name: "Back to routines" }).first().click();
  await view(page).getByRole("button", { name: "Calendar", exact: true }).click();
  await expect(view(page)).toHaveAttribute("data-r", "calendar");
  reply();
  await expect(view(page).getByTestId("rail-notice")).toContainText(
    "Deleted “Lupine noon” for Lupine",
  );
  await expect(view(page)).toHaveAttribute("data-r", "calendar");
});

test("an Undo that fails while History is shown says why in the notice", async ({ page }) => {
  const bridge = await intercept(page);
  const botId = await seedBot(url(), "Bryony");
  const made = await seedRoutine(url(), {
    botId,
    name: "Bryony hour",
    schedule: HOURLY,
  });
  await openRoutines(page);
  await row(page, made.name).getByRole("switch").click();
  const notice = view(page).getByTestId("rail-notice");
  await expect(notice).toContainText("Paused “Bryony hour” for Bryony");
  await view(page).getByRole("button", { name: "History", exact: true }).click();
  const held = bridge.holdCommand("setRoutineEnabled", false);
  await notice.getByRole("button", { name: "Undo" }).click();
  (await held)({ status: "refused", error: "Can't switch now." });
  await expect(notice).toContainText("Couldn't resume “Bryony hour” for Bryony: Can't switch now.");
});

test("an Undo of a delete that wasn't sent can be tried again, and then puts the routine back", async ({
  page,
}) => {
  const bridge = await intercept(page);
  const botId = await seedBot(url(), "Parsley");
  const made = await seedRoutine(url(), {
    botId,
    name: "Parsley hour",
    schedule: HOURLY,
  });
  await openRoutines(page);
  await row(page, made.name).locator(".r-row-main").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete routine" }).click();
  const notice = view(page).getByTestId("rail-notice");
  await expect(notice).toContainText("Deleted “Parsley hour” for Parsley");
  const held = bridge.holdCommand("restoreRoutine", false);
  await notice.getByRole("button", { name: "Undo" }).click();
  (await held)({ status: "not-sent", reason: "offline" });
  await expect(notice).toContainText("nothing was sent");
  await expect(notice.getByRole("button", { name: "Undo" })).toHaveCount(1);
  await notice.getByRole("button", { name: "Undo" }).click();
  await expect(row(page, made.name)).toBeVisible();
  expect(await readBack(made.id)).toMatchObject({ name: made.name });
});

test("an Undo of a pause starts nothing once another window changed the routine's words", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Evergreen");
  const made = await seedRoutine(url(), { botId, name: "Old words", schedule: HOURLY });
  await openRoutines(page);
  await row(page, made.name).getByRole("switch").click();
  const notice = view(page).getByTestId("rail-notice");
  await expect(notice).toContainText("Paused “Old words” for Evergreen");
  const paused = (await readBack(made.id))!;
  expect(paused.enabled).toBe(false);
  // Another window renames it and changes its instruction, leaving it paused.
  await change(paused, { text: "Use the newly prepared list.", name: "New words" });
  await expect(row(page, "New words")).toBeVisible();
  await expect(notice).toContainText("Paused “Old words” for Evergreen");
  await notice.getByRole("button", { name: "Undo" }).click();
  await expect(notice.getByRole("button", { name: "Undo" })).toHaveCount(0);
  await expect
    .poll(
      async () =>
        (await readBack(made.id))?.enabled === true ||
        (await notice.innerText()).includes(
          "Couldn't resume “Old words” for Evergreen: it changed meanwhile.",
        ),
    )
    .toBe(true);
  expect(await readBack(made.id)).toMatchObject({
    enabled: false,
    text: "Use the newly prepared list.",
  });
});
