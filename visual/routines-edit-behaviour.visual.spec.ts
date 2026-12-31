// Changing routines in the fixture on the engine (docs/design/automation.md sections 9 to
// 13): the editor and every way a save ends, the switch, Run now, delete, the row's menu, a
// bot's routines' time zone, and what a connection without admin access sees. The same writes
// are checked against a real engine in e2e-engine/routines-edit.spec.ts. The fixture's routines
// are made up (apps/desktop/src/fixture/routines.ts).
import type { ClawtrateState, ConnectionState } from "../packages/core/src/index.ts";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { contextFor, moveTarget, NOW, openFixture, sentStamp, SIZES } from "./fixture.ts";
import { framesAtOnce, timesSaid, watchLiveRegions } from "./live-regions.ts";
import { onEngine } from "./routines-helpers.ts";
import { pickFrom } from "../e2e/pick-from.ts";

const ADMIN = "scene=main&routines=on&access=admin";
const READ = "scene=main&routines=on&access=read";
const size = (name: string) => SIZES.find((each) => each.name === name)!;
const view = (page: Page) => page.getByTestId("routines-view");
const editor = (page: Page) => page.getByTestId("routine-editor");
const row = (page: Page, name: string) =>
  view(page).getByTestId("routine-row").filter({ hasText: name });

async function open(page: Page, query = ADMIN) {
  await openFixture(page, query, "light");
  await onEngine(page);
  const back = page.getByRole("button", { name: "Back to bots" });
  if (await back.isVisible().catch(() => false)) await back.click();
  await page.getByRole("button", { name: "Routines", exact: true }).click();
  await expect(view(page)).toBeVisible();
}

async function openPage(page: Page, name: string, query = ADMIN) {
  await open(page, query);
  await row(page, name).locator(".r-row-main").click();
  await page
    .getByTestId("routine-editor")
    .getByRole("button", { name: "Runs and details" })
    .click();
  await expect(view(page).getByRole("heading", { name })).toBeVisible();
}

const save = (page: Page) =>
  editor(page).getByRole("button", { name: /^(Save changes|Create routine)$/ });
/** The kind of schedule, from the Repeats picker. */
const repeats = (page: Page, label: string) => pickFrom(editor(page).getByLabel("Repeats"), label);

/** Every routine write the app can ask of the host. */
const ROUTINE_WRITES = [
  "createRoutine",
  "updateRoutine",
  "setRoutineEnabled",
  "runRoutineNow",
  "removeRoutine",
];

/** The commands of `types` the window has sent, in order. */
const sentTypes = (page: Page, types: string[]) =>
  page.evaluate(
    (types) =>
      (
        window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
      ).clawtrateFixture.sent
        .map((each) => each.type)
        .filter((type) => types.includes(type)),
    types,
  );

async function fillNew(page: Page, name = "Weekly reading list") {
  await view(page).getByTestId("new-routine").click();
  await expect(editor(page).getByRole("heading", { name: "New routine" })).toBeVisible();
  await pickFrom(editor(page).getByLabel("Bot"), "Pip");
  await editor(page).getByLabel("Name").fill(name);
  await editor(page).getByLabel("Instruction").fill("List the three articles worth reading first.");
}

/** A value from the fixture's connection state, read by a no-op set. */
async function connectionValue(page: Page, field: "gatewayId") {
  return page.evaluate((field) => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
      }
    ).clawtrateFixture;
    let value: string | null = null;
    fixture.setState((state) => {
      value = state.connection[field];
      return state;
    });
    return value;
  }, field);
}

/** Change the fixture's connection, as the host's next snapshot would. */
async function connectionTarget(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      (
        window as unknown as { clawtrateFixture: { getState: () => ClawtrateState } }
      ).clawtrateFixture.getState().connection.target,
  );
}

async function setConnection(page: Page, change: Partial<ConnectionState>) {
  await page.evaluate((change) => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
      }
    ).clawtrateFixture;
    fixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, ...change },
    }));
  }, change);
}

/** Pip's routines both in London: Inbox tidy-up moved there from New York. */
async function londonPip(page: Page) {
  await page.evaluate(() => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
      }
    ).clawtrateFixture;
    fixture.setState((state) => ({
      ...state,
      routines: {
        ...state.routines,
        routines: state.routines.routines.map((each) =>
          each.id === "routine-inbox"
            ? { ...each, schedule: { ...each.schedule, tz: "Europe/London" } }
            : each,
        ),
      },
    }));
  });
}

/** The schedule the last new routine was sent with. */
const created = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as {
          clawtrateFixture: { sent: Array<{ type: string; input?: { schedule: unknown } }> };
        }
      ).clawtrateFixture.sent
        .filter((each) => each.type === "createRoutine")
        .at(-1)?.input?.schedule,
  );

async function setAdmin(page: Page, admin: boolean) {
  await setConnection(page, { canManage: admin });
}

test.describe("1440", () => {
  test.use(contextFor(size("1440"), "light"));

  test("F-191: with admin each routine has its switch, New routine is in the header, and with none the templates lead", async ({
    page,
  }) => {
    await open(page);
    await expect(view(page).getByRole("switch")).toHaveCount(8);
    await expect(row(page, "Inbox tidy-up").getByRole("switch")).toHaveAttribute(
      "aria-checked",
      "false",
    );
    await expect(view(page).getByTestId("new-routine")).toHaveText("New routine");
    await pickFrom(view(page).getByRole("button", { name: /^Bots: / }), "Pip");
    await expect(view(page).getByRole("button", { name: "New routine for Pip" })).toBeVisible();
    await open(page, "scene=main&routines=empty&access=admin");
    await expect(view(page).locator('button[data-variant="primary"]')).toHaveCount(1);
    const templates = view(page).getByTestId("routine-templates");
    await expect(templates.getByRole("heading")).toHaveText("Create your first routine");
    await expect(templates.getByRole("button")).toHaveCount(2);
  });

  test("F-191: the bot filter's arrow sits inside it", async ({ page }) => {
    await open(page);
    const filter = (await view(page).locator(".r-filter").boundingBox())!;
    const arrow = (await view(page).locator(".r-filter .icon").boundingBox())!;
    expect(arrow.x).toBeGreaterThanOrEqual(filter.x);
    expect(arrow.x + arrow.width).toBeLessThanOrEqual(filter.x + filter.width);
  });

  test("F-191: routine and run rows leave space only for visible marks", async ({ page }) => {
    await open(page);
    await expect(row(page, "Morning digest").locator(".glyph")).toHaveCount(0);
    await expect(row(page, "Nightly backup check").locator(".glyph")).toBeVisible();
    await row(page, "Morning digest").locator(".r-row-main").click();
    await page
      .getByTestId("routine-editor")
      .getByRole("button", { name: "Runs and details" })
      .click();
    const runs = view(page).getByTestId("run-row");
    await expect(runs.first()).toBeVisible();
    await expect(runs.first().locator(".r-row-mark")).toHaveCSS("display", "none");
    await expect(runs.filter({ hasText: "Failed" }).first().locator(".glyph")).toBeVisible();
  });

  test("F-195: an unreadable cron explains how to fix it and lets you return to the picker", async ({
    page,
  }) => {
    await open(page);
    await fillNew(page);
    await repeats(page, "Once");
    await editor(page).getByText("More", { exact: true }).click();
    await editor(page).getByLabel("Cron expression").fill("not a cron");
    await save(page).click();
    await expect(editor(page).getByLabel("Cron expression")).toHaveAccessibleDescription(
      "This schedule can't be read. Try five parts, like 0 9 * * 1.",
    );
    expect(await sentTypes(page, ROUTINE_WRITES)).toEqual([]);
    await editor(page).getByRole("button", { name: "Use schedule picker" }).click();
    await expect(editor(page).getByLabel("Repeats")).toBeFocused();
    await expect(editor(page).getByLabel("Repeats")).toHaveAccessibleName("Repeats: Once");
    await expect(editor(page).getByTestId("preview")).toHaveText(
      "Next run · Tue Nov 17 at 8:00 AM",
    );
    await expect(editor(page).getByLabel("Cron expression")).toHaveValue("");
  });

  test("F-759: New routine starts on the bot that is open, with All bots shown", async ({
    page,
  }) => {
    await openFixture(page, ADMIN, "light");
    await onEngine(page);
    const bot = (name: string) =>
      page.getByTestId("bot").and(page.getByRole("button", { name: new RegExp(`^${name}\\b`) }));
    for (const name of ["Marlow", "Pip"]) {
      await bot(name).click();
      await page.getByRole("button", { name: "Routines", exact: true }).click();
      await expect(view(page)).toBeVisible();
      await view(page).getByTestId("new-routine").click();
      await expect(editor(page).getByLabel("Bot")).toHaveAccessibleName(`Bot: ${name}`);
      await editor(page).getByRole("button", { name: "Cancel" }).click();
      await expect(editor(page)).toHaveCount(0);
      await page.getByRole("button", { name: "Back to conversation" }).click();
    }
  });

  test("F-196: the editor names the place and explains auto-detect in one sentence", async ({
    page,
  }) => {
    await open(page);
    await fillNew(page);
    await expect(editor(page)).toContainText("This routine stays on New York time if you travel.");
    const zone = editor(page).getByLabel("Time zone");
    await pickFrom(zone, "Paris");
    await expect(zone).toHaveAccessibleName("Time zone: Paris");
  });

  test("F-353: Once uses the device's time in the preview, list and saved routine", async ({
    page,
  }) => {
    await open(page);
    await fillNew(page);
    await repeats(page, "Once");
    // On this device's own clock: no other time beside it.
    await expect(editor(page).getByTestId("preview")).toHaveText(
      "Next run · Tue Nov 17 at 8:00 AM",
    );
    // What was typed is never dropped without asking.
    await editor(page).getByRole("button", { name: "Cancel" }).click();
    await expect(editor(page).getByRole("heading", { name: "Discard changes?" })).toBeVisible();
    await editor(page).getByRole("button", { name: "Discard" }).click();
    await expect(editor(page)).toHaveCount(0);
    const once = row(page, "Send the draft to Sam");
    await expect(once).toContainText("9:00 AM");
    await expect(once).toContainText("Marlow · Once, Nov 18, 2026");
    await once.locator(".r-row-main").click();
    await page
      .getByTestId("routine-editor")
      .getByRole("button", { name: "Runs and details" })
      .click();
    await expect(view(page).getByTestId("routine-next")).toHaveText("Wed Nov 18, 9:00 AM");
    await expect(view(page).getByTestId("no-runs")).toContainText("The first is due Wed 9:00 AM.");
    await expect(view(page)).not.toContainText("UTC");
    expect((await view(page).innerText()).match(/New York/g)).toHaveLength(1);
  });

  test("F-189 F-354: a new routine takes the time set on the slider and waits for its first run", async ({
    page,
  }) => {
    await open(page);
    await fillNew(page);
    const slider = editor(page).getByRole("slider", { name: "Time of day" });
    const time = editor(page).getByLabel("Time", { exact: true });
    await slider.click();
    await expect(time).toHaveValue("12:00");
    await time.fill("08:17");
    await expect(slider).toHaveAttribute("aria-valuetext", "8:17 AM");
    await slider.press("ArrowLeft");
    await expect(time).toHaveValue("08:15");
    // From Weekdays, Choose days starts on the five; Monday and Friday stay.
    await repeats(page, "Choose days");
    for (const day of ["Tuesday", "Wednesday", "Thursday"])
      await editor(page).getByRole("button", { name: day }).click();
    // Pip has one routine in London and one in New York: a tie starts in this device's zone, so
    // no other time is shown beside it.
    await expect(editor(page).getByTestId("preview")).toHaveText(
      "Next run · Fri Nov 20 at 8:15 AM",
    );
    await save(page).click();
    await expect(editor(page)).toHaveCount(0);
    await expect(view(page).getByRole("heading", { name: "Weekly reading list" })).toBeVisible();
    await expect(view(page).getByTestId("no-runs")).toContainText("No runs yet. The first is due");
    await expect(page.getByTestId("b-announcer")).toHaveText("Routine created");
  });

  test("F-195: schedules are at least five minutes apart, from the choices and in a cron expression", async ({
    page,
  }) => {
    await open(page);
    await fillNew(page);
    await repeats(page, "Every few hours or minutes");
    await editor(page).getByLabel("Every", { exact: true }).fill("4");
    await save(page).click();
    await expect(editor(page)).toContainText("Routines run at least 5 minutes apart.");
    // Save makes no request while the form says no.
    await expect(editor(page)).toBeVisible();
    await editor(page).getByLabel("Every", { exact: true }).fill("5");
    await expect(editor(page)).not.toContainText("Routines run at least 5 minutes apart.");
    await editor(page).getByText("More").click();
    await editor(page).getByLabel("Cron expression").fill("*/7 * * * *");
    await expect(editor(page).getByTestId("routine-editor").or(editor(page))).toContainText(
      "Routines run at least 5 minutes apart.",
    );
    await editor(page).getByLabel("Cron expression").fill("*/5 * * * *");
    await expect(editor(page)).not.toContainText("at least 5 minutes apart");
    await editor(page).getByLabel("Cron expression").fill("99 * * * *");
    await expect(editor(page)).toContainText("This schedule can't be read.");
  });

  test("F-195: Save explains a one-shot time that passed while the editor was open", async ({
    page,
  }) => {
    await open(page);
    await fillNew(page);
    await repeats(page, "Once");
    const date = editor(page).getByLabel("Date", { exact: true });
    await date.fill("2026-11-18");
    await editor(page).getByLabel("Time", { exact: true }).fill("12:00");
    await page.clock.setFixedTime(new Date("2026-11-20T12:00:00Z"));
    await save(page).click();
    await expect(editor(page).getByText("Pick a time in the future.")).toBeVisible();
    const sent = await page.evaluate(
      () =>
        (window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } })
          .clawtrateFixture.sent,
    );
    expect(sent.some((command) => command.type === "createRoutine")).toBe(false);
    await date.fill("2026-11-22");
    await expect(editor(page).getByText("Pick a time in the future.")).toHaveCount(0);
  });

  test("F-195: a cron expression that never runs in the next eight years is refused at Save, and nothing is sent", async ({
    page,
  }) => {
    await open(page);
    await fillNew(page);
    await editor(page).getByText("More", { exact: true }).click();
    await editor(page).getByLabel("Cron expression").fill("0 0 8 1 1 * 2036");
    await save(page).click();
    await expect(editor(page).getByLabel("Cron expression")).toBeFocused();
    await expect(editor(page)).toContainText("This never runs in the next eight years.");
    const sent = await page.evaluate(() =>
      (
        window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
      ).clawtrateFixture.sent.map((each) => each.type),
    );
    expect(sent).not.toContain("createRoutine");
    await editor(page).getByLabel("Cron expression").fill("0 0 8 1 1 * 2030");
    await expect(editor(page)).not.toContainText("This never runs");
  });

  test("F-189: a refused save says why and keeps what was typed", async ({ page }) => {
    await open(page, `${ADMIN}&save=refused`);
    await fillNew(page, "Kept name");
    await save(page).click();
    await expect(editor(page).getByTestId("editor-refused")).toContainText(
      "This Mac didn't save this. That cron schedule cannot be read.",
    );
    await expect(editor(page).getByLabel("Name")).toHaveValue("Kept name");
    await expect(save(page)).toBeEnabled();
    await save(page).click();
    await expect(view(page).getByRole("heading", { name: "Kept name" })).toBeVisible();
  });

  test("F-189: a save with no answer is not called saved: Save goes, Check now only reads, and finds it", async ({
    page,
  }) => {
    await open(page, `${ADMIN}&save=noanswer`);
    await fillNew(page, "In doubt");
    await save(page).click();
    const note = editor(page).getByTestId("editor-unknown");
    await expect(note).toContainText("Not confirmed. This may or may not have saved.");
    await expect(save(page)).toHaveCount(0);
    await expect(editor(page).getByLabel("Name")).toBeDisabled();
    await note.getByRole("button", { name: "Check now" }).click();
    await expect(view(page).getByRole("heading", { name: "In doubt" })).toBeVisible();
  });

  test("F-189: a new routine that landed and was changed elsewhere is edited from what this save sent", async ({
    page,
  }) => {
    await open(page, `${ADMIN}&save=changed`);
    await fillNew(page, "Landed, then changed");
    await save(page).click();
    const unknown = editor(page).getByTestId("editor-unknown");
    await unknown.getByRole("button", { name: "Check now" }).click();
    const conflict = editor(page).getByTestId("editor-changed");
    await conflict.getByRole("button", { name: "Save mine anyway" }).click();
    await expect(editor(page)).toHaveCount(0);
    const update = await page.evaluate(() =>
      (
        window as unknown as { clawtrateFixture: { sent: Array<Record<string, unknown>> } }
      ).clawtrateFixture.sent.find((each) => each.type === "updateRoutine"),
    );
    // Edited from what was sent, so the change made elsewhere is not an edit of this draft's.
    expect((update?.original as { text: string }).text).toBe(
      "List the three articles worth reading first.",
    );
    expect((update?.edit as { text: string }).text).toBe(
      "List the three articles worth reading first.",
    );
  });

  test("F-189: Check now while another gateway connects says it couldn't check, never found or missing", async ({
    page,
  }) => {
    for (const edit of [false, true]) {
      await open(page, `${ADMIN}&save=noanswer`);
      const gatewayId = await connectionValue(page, "gatewayId");
      if (edit) {
        await row(page, "Morning digest").locator(".r-row-main").click();
        await page
          .getByTestId("routine-editor")
          .getByRole("button", { name: "Runs and details" })
          .click();
        await view(page).getByRole("button", { name: "Edit", exact: true }).click();
        await editor(page).getByLabel("Name").fill("Morning digest, short");
      } else await fillNew(page, "In doubt");
      await save(page).click();
      // Each check is held until released, so its answer can't come before the connection changes.
      await page.evaluate(() => {
        const w = window as unknown as {
          releaseCheck: () => void;
          clawtrateFixture: { invoke: (command: { type: string }) => Promise<unknown> };
        };
        const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
        w.clawtrateFixture.invoke = (command) =>
          command.type === "checkRoutineCreate" || command.type === "checkRoutineUpdate"
            ? new Promise((resolve) => (w.releaseCheck = () => resolve(invoke(command))))
            : invoke(command);
      });
      const releaseCheck = () =>
        page.evaluate(() => (window as unknown as { releaseCheck(): void }).releaseCheck());
      const note = editor(page).getByTestId("editor-unknown");
      await note.getByRole("button", { name: "Check now" }).click();
      // A new connection's hello arrives while the check is out; who it is isn't read yet.
      await setConnection(page, { connectedAt: Date.now() + 5_000, gatewayId: null });
      await releaseCheck();
      await expect(note).toContainText("Couldn't check: Another gateway is connected now.");
      await expect(note).not.toContainText("now reads as you typed it");
      await expect(note).not.toContainText("no routine from this form");
      // The gateway the save went to is back: the same check now confirms it.
      await setConnection(page, { gatewayId });
      await note.getByRole("button", { name: "Check again" }).click();
      await releaseCheck();
      if (edit)
        await expect(note).toContainText("Morning digest, short now reads as you typed it.");
      else await expect(editor(page)).toHaveCount(0);
    }
  });

  test("F-189: a check that reads the old version keeps the save in doubt, and its late answer saves it", async ({
    page,
  }) => {
    await page.clock.install({ time: NOW });
    await openPage(page, "Morning digest");
    await view(page).getByRole("button", { name: "Edit", exact: true }).click();
    await editor(page).getByLabel("Name").fill("Morning digest, short");
    // The save is held: the gateway hasn't applied it or answered.
    await page.evaluate(() => {
      const w = window as unknown as {
        releaseSave: () => void;
        clawtrateFixture: { invoke: (command: { type: string }) => Promise<unknown> };
      };
      const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
      w.clawtrateFixture.invoke = (command) =>
        command.type === "updateRoutine"
          ? new Promise((resolve) => (w.releaseSave = () => resolve(invoke(command))))
          : invoke(command);
    });
    await save(page).click();
    await page.clock.fastForward("00:31");
    const note = editor(page).getByTestId("editor-unknown");
    await expect(note).toContainText("No answer in 30 seconds.");
    await note.getByRole("button", { name: "Check now" }).click();
    await expect(note).toContainText("This Mac still has this routine as it was.");
    await expect(editor(page).getByTestId("editor-changed")).toHaveCount(0);
    await page.evaluate(() => (window as unknown as { releaseSave(): void }).releaseSave());
    await expect(editor(page)).toHaveCount(0);
    await expect(view(page).getByRole("heading", { name: "Morning digest, short" })).toBeVisible();
  });

  test("F-189: after Save mine anyway, a check that reads the version it saved over keeps it in doubt, and its late answer saves it", async ({
    page,
  }) => {
    await page.clock.install({ time: NOW });
    await openPage(page, "Morning digest", `${ADMIN}&save=conflict`);
    await view(page).getByRole("button", { name: "Edit", exact: true }).click();
    await editor(page).getByLabel("Name").fill("Morning digest, short");
    await save(page).click();
    // Someone else changed the instruction first; this save is now held to their version.
    const conflict = editor(page).getByTestId("editor-changed");
    await expect(conflict).toBeVisible();
    await page.evaluate(() => {
      const w = window as unknown as {
        releaseSave: () => void;
        clawtrateFixture: { invoke: (command: { type: string }) => Promise<unknown> };
      };
      const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
      w.clawtrateFixture.invoke = (command) =>
        command.type === "updateRoutine"
          ? new Promise((resolve) => (w.releaseSave = () => resolve(invoke(command))))
          : invoke(command);
    });
    await conflict.getByRole("button", { name: "Save mine anyway" }).click();
    await page.clock.fastForward("00:31");
    const note = editor(page).getByTestId("editor-unknown");
    await expect(note).toContainText("No answer in 30 seconds.");
    await note.getByRole("button", { name: "Check now" }).click();
    await expect(note).toContainText("This Mac still has this routine as it was.");
    await expect(conflict).toHaveCount(0);
    await page.evaluate(() => (window as unknown as { releaseSave(): void }).releaseSave());
    await expect(editor(page)).toHaveCount(0);
    await expect(view(page).getByRole("heading", { name: "Morning digest, short" })).toBeVisible();
  });

  test("F-189: while a save is out, Use my version can't swap the draft it sent", async ({
    page,
  }) => {
    await openPage(page, "Morning digest", `${ADMIN}&save=conflict`);
    await view(page).getByRole("button", { name: "Edit", exact: true }).click();
    await editor(page).getByLabel("Name").fill("Morning digest, short");
    await save(page).click();
    await editor(page)
      .getByTestId("editor-changed")
      .getByRole("button", { name: "Show the new version" })
      .click();
    const mine = editor(page).getByTestId("your-version");
    await mine.getByText("Your version").click();
    const use = mine.getByRole("button", { name: "Use my version" });
    await expect(use).toBeEnabled();
    // The next save is held: it is out, and its answer hasn't come.
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: { invoke: (command: { type: string }) => Promise<unknown> };
      };
      const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
      w.clawtrateFixture.invoke = (command) =>
        command.type === "updateRoutine" ? new Promise(() => {}) : invoke(command);
    });
    await save(page).click();
    await expect(use).toBeDisabled();
  });

  test("F-189: a change made elsewhere while the editor is open is shown, and the person's version kept", async ({
    page,
  }) => {
    await openPage(page, "Morning digest", `${ADMIN}&save=conflict`);
    await view(page).getByRole("button", { name: "Edit", exact: true }).click();
    await editor(page).getByLabel("Name").fill("Morning digest, short");
    await save(page).click();
    const note = editor(page).getByTestId("editor-changed");
    await expect(note).toContainText("This routine was changed elsewhere while you were editing.");
    await note.getByRole("button", { name: "Show the new version" }).click();
    await expect(editor(page).getByLabel("Instruction")).toHaveValue(/Keep it to three lines\.$/u);
    await expect(editor(page).getByLabel("Name")).toHaveValue("Morning digest");
    const mine = editor(page).getByTestId("your-version");
    await mine.getByText("Your version").click();
    await expect(mine).toContainText("Morning digest, short");
    await mine.getByRole("button", { name: "Use my version" }).click();
    await expect(editor(page).getByLabel("Name")).toHaveValue("Morning digest, short");
    // Only the rename comes back: the instruction the other client wrote stays.
    await expect(editor(page).getByLabel("Instruction")).toHaveValue(/Keep it to three lines\.$/u);
    // Through the ordinary save, now compared with the new version.
    await save(page).click();
    await expect(editor(page)).toHaveCount(0);
    await expect(view(page).getByRole("heading", { name: "Morning digest, short" })).toBeVisible();
  });

  test("F-189: a schedule the form doesn't write is shown as written", async ({ page }) => {
    await openPage(page, "Certificate renewal");
    await view(page).getByRole("button", { name: "Edit", exact: true }).click();
    await expect(editor(page).getByTestId("locked")).toContainText(
      "This schedule can't be changed in this editor.",
    );
  });

  test("F-196: a new routine starts in its bot's usual zone, shown before Save, and saves and reopens in it", async ({
    page,
  }) => {
    await open(page);
    // Both of Pip's routines run on London time; this device is in New York.
    await londonPip(page);
    await fillNew(page);
    const zone = editor(page).getByLabel("Time zone");
    await expect(zone).toHaveAccessibleName("Time zone: London");
    await expect(editor(page).getByTestId("preview")).toHaveText(
      "Next run · Tue Nov 17 at 8:00 AM (3:00 AM your time)",
    );
    // While the zone is untouched it follows the bot: Marlow's New York, Juniper's none.
    const bot = editor(page).getByLabel("Bot");
    await pickFrom(bot, "Marlow");
    await expect(zone).toHaveAccessibleName("Time zone: New York");
    await pickFrom(bot, "Juniper");
    await expect(zone).toHaveAccessibleName(/^Time zone: Auto-detect /);
    await pickFrom(bot, "Pip");
    await expect(zone).toHaveAccessibleName("Time zone: London");
    // Once is read in this device's zone, and Every has none: neither shows one.
    await repeats(page, "Once");
    await expect(zone).toHaveCount(0);
    await expect(editor(page).getByTestId("preview")).toHaveText(
      "Next run · Tue Nov 17 at 8:00 AM",
    );
    await repeats(page, "Every few hours or minutes");
    await expect(zone).toHaveCount(0);
    await repeats(page, "Weekdays");
    await expect(zone).toHaveAccessibleName("Time zone: London");
    await save(page).click();
    await expect(editor(page)).toHaveCount(0);
    await expect(view(page).getByRole("heading", { name: "Weekly reading list" })).toBeVisible();
    expect(await created(page)).toMatchObject({ expr: "0 8 * * 1-5", tz: "Europe/London" });
    await expect(
      view(page).getByTestId("routine-facts").getByText("London", { exact: true }),
    ).toBeVisible();
    await view(page).getByRole("button", { name: "Edit", exact: true }).click();
    await expect(editor(page).getByLabel("Time zone")).toHaveAccessibleName("Time zone: London");
  });

  test("#5148: a routine's choices open the app's own menu, which letters, Escape and the window's size leave in its place", async ({
    page,
  }) => {
    await open(page);
    await londonPip(page);
    await fillNew(page);
    const menu = page.getByRole("menu");
    const zone = editor(page).getByLabel("Time zone");
    // A press on its label puts the keyboard in it, and opens nothing.
    await editor(page).getByText("Time zone", { exact: true }).click();
    await expect(zone).toBeFocused();
    await expect(menu).toHaveCount(0);
    await page.keyboard.type("berl");
    const berlin = menu.getByRole("menuitemradio", { name: "Berlin", exact: true });
    await expect(berlin).toBeFocused();
    // The bot's own zones first, then every zone.
    await expect(menu.locator(".menu-label")).toHaveText(["Pip's routines", "Every zone"]);
    await page.keyboard.press("Enter");
    await expect(zone).toHaveAccessibleName("Time zone: Berlin");
    await expect(zone).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(berlin).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(editor(page)).toBeVisible();
    await expect(zone).toBeFocused();
    // The menu stays by its field when the window's size changes.
    const kind = editor(page).getByRole("button", { name: /^Repeats: / });
    await kind.click();
    const apart = async () =>
      Math.round((await menu.boundingBox())!.x - (await kind.boundingBox())!.x);
    const before = (await kind.boundingBox())!.x;
    expect(await apart()).toBe(0);
    await page.setViewportSize({ width: 1240, height: page.viewportSize()!.height });
    await expect.poll(async () => (await kind.boundingBox())!.x).not.toBe(before);
    await expect.poll(apart).toBe(0);
    await page.keyboard.press("Escape");
    // Save goes to the choice that is wrong, which says why.
    await repeats(page, "Every few hours or minutes");
    await editor(page).getByLabel("Every", { exact: true }).fill("2");
    await pickFrom(editor(page).getByLabel("Unit"), "minutes");
    await save(page).click();
    await expect(kind).toBeFocused();
    await expect(kind).toHaveAttribute("aria-invalid", "true");
    await expect(kind).toHaveAccessibleDescription(/Routines run at least 5 minutes apart/);
    // Its rows are in the text's own colour in every field.
    const colour = async (field: Locator) => {
      await field.click();
      return menu
        .getByRole("menuitemradio")
        .first()
        .evaluate((row) => getComputedStyle(row).color);
    };
    const usual = await colour(kind);
    await page.keyboard.press("Escape");
    expect(await colour(editor(page).getByRole("button", { name: /^Unit: / }))).toBe(usual);
  });

  test("#5148: an open list closes when its form becomes one only to read", async ({ page }) => {
    await open(page);
    await row(page, "Plan the week").locator(".r-row-main").click();
    const kind = editor(page).getByRole("button", { name: /^Repeats: / });
    await kind.click();
    await expect(page.getByRole("menu")).toBeVisible();
    // It turns out to be another person's, on a device that is nobody's yet.
    await page.evaluate(() => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
        }
      ).clawtrateFixture;
      fixture.setState((state) => ({
        ...state,
        routines: {
          ...state.routines,
          routines: state.routines.routines.map((each) =>
            each.id === "routine-week" ? { ...each, cantReword: true } : each,
          ),
        },
      }));
    });
    await expect(kind).toBeDisabled();
    await expect(page.getByRole("menu")).toHaveCount(0);
  });

  test("#5148: the time zone chosen again changes nothing: the routine still follows its bot's, and closes without asking", async ({
    page,
  }) => {
    await open(page);
    await londonPip(page);
    const zone = editor(page).getByRole("button", { name: /^Time zone: / });
    const again = async () => {
      await view(page).getByTestId("new-routine").click();
      await expect(zone).not.toHaveAccessibleName("Time zone: London");
      await zone.press("ArrowDown");
      await expect(page.getByRole("menuitemradio", { checked: true })).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("menu")).toHaveCount(0);
    };
    await again();
    await editor(page).getByRole("button", { name: "Cancel" }).click();
    await expect(editor(page)).toHaveCount(0);
    await again();
    await pickFrom(editor(page).getByRole("button", { name: /^Bot: / }), "Pip");
    await expect(zone).toHaveAccessibleName("Time zone: London");
  });

  test("F-196: a zone the person chose stays through a bot switch, and is saved", async ({
    page,
  }) => {
    await open(page);
    await londonPip(page);
    await fillNew(page);
    const zone = editor(page).getByLabel("Time zone");
    await pickFrom(zone, "Paris");
    await pickFrom(editor(page).getByLabel("Bot"), "Marlow");
    await expect(zone).toHaveAccessibleName("Time zone: Paris");
    await pickFrom(editor(page).getByLabel("Bot"), "Pip");
    await expect(zone).toHaveAccessibleName("Time zone: Paris");
    await save(page).click();
    await expect(editor(page)).toHaveCount(0);
    expect(await created(page)).toMatchObject({ tz: "Europe/Paris" });
  });

  for (const kind of ["Once", "Every few hours or minutes"]) {
    test(`F-196: a cron expression typed on ${kind} shows its zone, its next run with the time here, and saves a changed one; cleared, the kind is back`, async ({
      page,
    }) => {
      await open(page);
      await londonPip(page);
      await fillNew(page);
      const zone = editor(page).getByLabel("Time zone");
      const preview = editor(page).getByTestId("preview");
      await repeats(page, kind);
      await expect(zone).toHaveCount(0);
      const cron = editor(page).getByLabel("Cron expression");
      // More closes once the expression is blank: open it again to type.
      const type = async (text: string) => {
        if (!(await cron.isVisible()))
          await editor(page).getByText("More", { exact: true }).click();
        await cron.fill(text);
      };
      await type("0 8 15 * *");
      await expect(zone).toHaveAccessibleName("Time zone: London");
      await expect(preview).toHaveText("Next run · Tue Dec 15 at 8:00 AM (3:00 AM your time)");
      // Cleared, or left as spaces: the kind it was, with no zone of its own.
      for (const blank of ["", "   "]) {
        await type(blank);
        await expect(zone).toHaveCount(0);
        await expect(editor(page).getByLabel("Repeats")).toHaveAccessibleName(`Repeats: ${kind}`);
      }
      await expect(preview).toContainText("Next run · ");
      await expect(preview).not.toContainText("your time");
      await type("0 8 15 * *");
      await pickFrom(zone, "Paris");
      await expect(preview).toHaveText("Next run · Tue Dec 15 at 8:00 AM (2:00 AM your time)");
      await save(page).click();
      await expect(editor(page)).toHaveCount(0);
      expect(await created(page)).toMatchObject({
        kind: "cron",
        expr: "0 8 15 * *",
        tz: "Europe/Paris",
      });
    });
  }

  test("F-196: when its bot goes, a new routine's untouched zone follows the bot it moves to, and a chosen one stays", async ({
    page,
  }) => {
    const dropPip = () =>
      page.evaluate(() => {
        const fixture = (
          window as unknown as {
            clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
          }
        ).clawtrateFixture;
        fixture.setState((state) => ({
          ...state,
          bots: state.bots.filter((each) => each.id !== "pip"),
        }));
      });
    const zone = editor(page).getByLabel("Time zone");
    const bot = editor(page).getByLabel("Bot");
    await open(page);
    await londonPip(page);
    await fillNew(page);
    await expect(zone).toHaveAccessibleName("Time zone: London");
    await dropPip();
    // The draft moves to the bot the rail lists first, whose routines have no zone.
    await expect(bot).not.toHaveAccessibleName("Bot: Pip");
    await expect(zone).toHaveAccessibleName(/^Time zone: Auto-detect /);

    await open(page);
    await londonPip(page);
    await fillNew(page);
    await pickFrom(zone, "Paris");
    await dropPip();
    await expect(bot).not.toHaveAccessibleName("Bot: Pip");
    await expect(zone).toHaveAccessibleName("Time zone: Paris");
  });

  test("F-189: renaming a routine in another zone sends only its name, and its zone and next run stay", async ({
    page,
  }) => {
    // The viewer is in New York; Plan the week runs on Sundays at 5:00 PM, London time.
    await openPage(page, "Plan the week");
    const facts = view(page).getByTestId("routine-facts");
    await expect(facts.getByText("London", { exact: true })).toBeVisible();
    const next = await view(page).getByTestId("routine-next").textContent();
    await view(page).getByRole("button", { name: "Edit", exact: true }).click();
    await expect(editor(page).getByTestId("preview")).toContainText("(12:00 PM your time)");
    await editor(page).getByLabel("Name").fill("Plan the week ahead");
    await save(page).click();
    await expect(editor(page)).toHaveCount(0);
    await expect(view(page).getByRole("heading", { name: "Plan the week ahead" })).toBeVisible();
    // The one write: only the name differs from what the editor opened with.
    const write = await page.evaluate(() => {
      const sent = (
        window as unknown as {
          clawtrateFixture: {
            sent: Array<{
              type: string;
              original?: Record<string, unknown>;
              edit?: Record<string, unknown>;
            }>;
          };
        }
      ).clawtrateFixture.sent.filter((each) => each.type === "updateRoutine");
      const last = sent.at(-1)!;
      const changed = Object.keys(last.edit!).filter(
        (key) => JSON.stringify(last.edit![key]) !== JSON.stringify(last.original![key]),
      );
      return { count: sent.length, changed, schedule: last.edit!.schedule };
    });
    expect(write).toEqual({
      count: 1,
      changed: ["name"],
      schedule: expect.objectContaining({ expr: "0 17 * * 0", tz: "Europe/London" }),
    });
    await expect(facts.getByText("London", { exact: true })).toBeVisible();
    await expect(view(page).getByTestId("routine-next")).toHaveText(next!);
  });

  test("F-189: losing admin while editing keeps what was typed, and the next save after it is granted works", async ({
    page,
  }) => {
    await open(page);
    await fillNew(page, "Survives");
    await setAdmin(page, false);
    await expect(save(page)).toHaveCount(0);
    await expect(editor(page).getByLabel("Name")).toHaveValue("Survives");
    await setAdmin(page, true);
    await save(page).click();
    await expect(view(page).getByRole("heading", { name: "Survives" })).toBeVisible();
  });

  test("F-189: a save before the engine confirms its identity is refused, and the same draft saves once it is", async ({
    page,
  }) => {
    await open(page);
    const gatewayId = await connectionValue(page, "gatewayId");
    await setConnection(page, { gatewayId: null });
    await fillNew(page);
    await save(page).click();
    await expect(editor(page)).toContainText(
      "This changed while you were editing, so nothing was sent.",
    );
    // The engine this draft belongs to confirms: the editor binds to it and saves.
    await setConnection(page, { gatewayId });
    await save(page).click();
    await expect(editor(page)).toHaveCount(0);
    await expect(view(page).getByRole("heading", { name: "Weekly reading list" })).toBeVisible();
  });

  test("F-189: an editor that opened while the identity was loading closes when another engine confirms", async ({
    page,
  }) => {
    await open(page);
    const gatewayId = await connectionValue(page, "gatewayId");
    await setConnection(page, { gatewayId: null });
    await fillNew(page);
    // The gateway the draft was made on confirms while the editor is open.
    await setConnection(page, { gatewayId });
    // A replacement gateway connects: its hello, then its identity read.
    await setConnection(page, { connectedAt: Date.now() + 5_000 });
    await setConnection(page, { gatewayId: null });
    // Bound to the first gateway, the draft waits while the newcomer's identity is unknown
    // (an unbound one would have closed at the new hello, before this click is handled),
    // and its save is refused rather than sent.
    await save(page).click();
    await expect(editor(page)).toContainText(
      "This changed while you were editing, so nothing was sent.",
    );
    await setConnection(page, { gatewayId: "another gateway" });
    await expect(editor(page)).toHaveCount(0);
  });

  test("F-350: the switch and the page pause and resume, shown as Paused in the list", async ({
    page,
  }) => {
    await open(page);
    await row(page, "Morning digest").getByRole("switch").click();
    await expect(view(page).getByRole("region", { name: "Paused" })).toContainText(
      "Morning digest",
    );
    await expect(page.getByTestId("b-announcer")).toHaveText("Paused “Morning digest” for Marlow");
    await row(page, "Morning digest").locator(".r-row-main").click();
    await page
      .getByTestId("routine-editor")
      .getByRole("button", { name: "Runs and details" })
      .click();
    await expect(view(page).getByTestId("routine-state")).toHaveText(
      "Paused. It won't run until resumed.",
    );
    await view(page).getByRole("button", { name: "Resume" }).click();
    await expect(view(page).getByTestId("routine-state")).toHaveText(
      "Runs weekdays at 8:00 AM, New York.",
    );
    await open(page, `${ADMIN}&pause=fail`);
    await row(page, "Morning digest").getByRole("switch").click();
    await expect(row(page, "Morning digest").locator("..").getByTestId("row-note")).toHaveText(
      "Couldn't pause: missing scope: operator.admin",
    );
    await expect(row(page, "Morning digest").getByRole("switch")).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  test("#4560: a routine queued twice is said twice, however late the page is drawn", async ({
    page,
  }) => {
    await openPage(page, "Morning digest");
    await watchLiveRegions(page);
    for (const times of [1, 2]) {
      if (times === 2) await framesAtOnce(page);
      await view(page).getByRole("button", { name: "Run now" }).click();
      await expect.poll(() => timesSaid(page, "Queued Morning digest for Marlow")).toBe(times);
    }
  });

  test("F-351: Run now runs it; one in progress or refused says so", async ({ page }) => {
    await openPage(page, "Morning digest");
    await view(page).getByRole("button", { name: "Run now" }).click();
    // The engine takes the request; the run is its own turn, in its task.
    await expect(page.getByTestId("b-announcer")).toHaveText("Queued Morning digest for Marlow");
    await expect(view(page).getByTestId("run-note")).toHaveCount(0);
    await openPage(page, "Morning digest", `${ADMIN}&run=already`);
    await view(page).getByRole("button", { name: "Run now" }).click();
    await expect(view(page).getByTestId("run-note")).toHaveText("Already running");
    await openPage(page, "Morning digest", `${ADMIN}&run=fail`);
    await view(page).getByRole("button", { name: "Run now" }).click();
    await expect(view(page).getByTestId("run-note")).toContainText(
      "Couldn't start a run: Automation not found",
    );
    await openPage(page, "Inbox tidy-up");
    await expect(view(page).getByRole("button", { name: "Run once now" })).toBeVisible();
  });

  test("#450: a delete confirmation sends the stamp it opened with", async ({ page }) => {
    await openPage(page, "Plan the week");
    await view(page).getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Delete…" }).click();
    const dialog = page.getByTestId("routine-delete");
    const before = {
      gatewayId: await connectionValue(page, "gatewayId"),
      target: await connectionTarget(page),
    };
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    await expect.poll(() => sentStamp(page, "removeRoutine")).toEqual(before);
  });

  test("#450: another identity on the same target closes a delete confirmation, with nothing sent", async ({
    page,
  }) => {
    await openPage(page, "Plan the week");
    const gatewayId = await connectionValue(page, "gatewayId");
    await view(page).getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Delete…" }).click();
    await expect(page.getByTestId("routine-delete")).toBeVisible();
    // Another engine names itself on the same target, with the list's number kept: its own
    // Routines home, the confirmation gone.
    await setConnection(page, { gatewayId: "another-gateway" });
    await expect(page.getByTestId("routine-delete")).toHaveCount(0);
    await expect(view(page).getByRole("heading", { name: "Plan the week" })).toHaveCount(0);
    await expect(view(page).getByTestId("new-routine")).toBeVisible();
    // Back on the first: nothing comes back, and nothing was written.
    await setConnection(page, { gatewayId });
    await expect(page.getByTestId("routine-delete")).toHaveCount(0);
    expect(await sentTypes(page, ROUTINE_WRITES)).toEqual([]);
  });

  test("#450: a delete's reply that comes back after another identity confirms changes nothing there", async ({
    page,
  }) => {
    await openPage(page, "Plan the week");
    const before = {
      gatewayId: await connectionValue(page, "gatewayId"),
      target: await connectionTarget(page),
    };
    // The host takes the delete at once; its reply to this window is held.
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: { invoke: (command: { type: string }) => Promise<unknown> };
        releaseDelete?: () => void;
      };
      const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
      w.clawtrateFixture.invoke = (command) => {
        if (command.type !== "removeRoutine") return invoke(command);
        const answer = invoke(command);
        return new Promise((resolve, reject) => {
          w.releaseDelete = () => void answer.then(resolve, reject);
        });
      };
    });
    await view(page).getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Delete…" }).click();
    await page
      .getByTestId("routine-delete")
      .getByRole("button", { name: "Delete", exact: true })
      .click();
    await expect.poll(() => sentStamp(page, "removeRoutine")).toEqual(before);
    // Another engine confirms, and a routine of its own is opened there.
    await setConnection(page, { gatewayId: "another-gateway" });
    await expect(view(page).getByTestId("new-routine")).toBeVisible();
    await row(page, "Morning digest").locator(".r-row-main").click();
    await page
      .getByTestId("routine-editor")
      .getByRole("button", { name: "Runs and details" })
      .click();
    await expect(view(page).getByRole("heading", { name: "Morning digest" })).toBeVisible();
    // The first engine's reply comes back now.
    await page.evaluate(() => (window as unknown as { releaseDelete(): void }).releaseDelete());
    await page.waitForTimeout(300);
    await expect(view(page).getByRole("heading", { name: "Morning digest" })).toBeVisible();
    await expect(page.getByTestId("b-announcer")).not.toHaveText("Deleted Plan the week for Pip");
    expect(await sentTypes(page, ROUTINE_WRITES)).toEqual(["removeRoutine"]);
  });

  test("F-352: delete asks first, says what it loses, and the routine leaves the list; a failure keeps the dialog", async ({
    page,
  }) => {
    await openPage(page, "Plan the week", `${ADMIN}&delete=fail`);
    await view(page).getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Delete…" }).click();
    const dialog = page.getByTestId("routine-delete");
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(dialog.getByTestId("delete-error")).toContainText("missing scope: operator.admin");
    await openPage(page, "Plan the week");
    await view(page).getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Delete…" }).click();
    await expect(page.getByTestId("routine-delete")).toContainText(
      "Delete Plan the week for Pip?It won't run again, and Clawtrate can't show its runs afterwards. Its last run was Nov 13 at 5:40 PM.",
    );
    await page
      .getByTestId("routine-delete")
      .getByRole("button", { name: "Delete", exact: true })
      .click();
    await expect(page.getByTestId("routine-delete")).toHaveCount(0);
    await expect(row(page, "Plan the week")).toHaveCount(0);
    await expect(page.getByTestId("b-announcer")).toHaveText("Deleted Plan the week for Pip");
  });

  test("F-192 F-352: a row's menu and a delete confirmation close when another connection's list arrives", async ({
    page,
  }) => {
    await open(page);
    const listed = (on: number) =>
      page.evaluate((on) => {
        const fixture = (
          window as unknown as {
            clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
          }
        ).clawtrateFixture;
        fixture.setState((state) => ({ ...state, routines: { ...state.routines, listedOn: on } }));
      }, on);
    // Another hello at the address: the rows shown are still the last connection's, and a
    // menu opened from them now still says so in what it sends.
    await setConnection(page, { connectedAt: Date.now() + 5_000 });
    await row(page, "Morning digest").locator(".r-row-main").click({ button: "right" });
    await expect(page.getByRole("menu")).toBeVisible();
    // This connection's list arrives: the menu from the old rows goes with them.
    await listed(1);
    await expect(page.getByRole("menu")).toHaveCount(0);
    await row(page, "Morning digest").locator(".r-row-main").click({ button: "right" });
    await page.getByRole("menu").getByRole("menuitem", { name: "Delete routine" }).click();
    await expect(page.getByTestId("routine-delete")).toBeVisible();
    await listed(2);
    await expect(page.getByTestId("routine-delete")).toHaveCount(0);
    // The host's target moves with the list's number kept, as after a host restart: both close.
    await row(page, "Morning digest").locator(".r-row-main").click({ button: "right" });
    await expect(page.getByRole("menu")).toBeVisible();
    await moveTarget(page);
    await expect(page.getByRole("menu")).toHaveCount(0);
    await row(page, "Morning digest").locator(".r-row-main").click({ button: "right" });
    await page.getByRole("menu").getByRole("menuitem", { name: "Delete routine" }).click();
    await expect(page.getByTestId("routine-delete")).toBeVisible();
    await moveTarget(page);
    await expect(page.getByTestId("routine-delete")).toHaveCount(0);
  });

  test("F-350: a row's action sends the list it was shown from", async ({ page }) => {
    await open(page);
    await row(page, "Morning digest").getByRole("switch").click();
    const sent = await page.evaluate(() =>
      (
        window as unknown as { clawtrateFixture: { sent: Array<Record<string, unknown>> } }
      ).clawtrateFixture.sent.find((each) => each.type === "setRoutineEnabled"),
    );
    expect(sent).toMatchObject({ type: "setRoutineEnabled", listedOn: 0 });
  });

  test("F-192: right-click, Shift+F10, the Menu key or More on a routine offers Edit, Run now, Duplicate and Delete", async ({
    page,
  }) => {
    await open(page);
    await row(page, "Morning digest").locator(".r-row-main").click({ button: "right" });
    await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText([
      "Edit routine",
      /^Run now/,
      "Duplicate",
      "Delete routine",
    ]);
    // Run now says it runs for real.
    await expect(page.getByRole("menuitem", { name: /^Run now/ })).toHaveAccessibleDescription(
      "Sends its instruction to the bot now, for real.",
    );
    await page.keyboard.press("Escape");
    await row(page, "Inbox tidy-up").locator(".r-row-main").focus();
    await page.keyboard.press("Shift+F10");
    await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText([
      "Edit routine",
      /^Run once now/,
      "Duplicate",
      "Delete routine",
    ]);
    await page.getByRole("menuitem", { name: "Edit routine" }).click();
    await expect(editor(page).getByLabel("Name")).toHaveValue("Inbox tidy-up");
    await editor(page).getByRole("button", { name: "Cancel" }).click();
    // More opens the same menu, and Escape gives focus back to it.
    const more = row(page, "Morning digest").getByRole("button", {
      name: "More for Morning digest",
    });
    await more.click();
    await expect(page.getByRole("menu").getByRole("menuitem")).toHaveCount(4);
    await page.keyboard.press("Escape");
    await expect(more).toBeFocused();
    // Duplicate opens a filled copy, and sends nothing until Create.
    await more.click();
    await page.getByRole("menuitem", { name: "Duplicate" }).click();
    await expect(editor(page).getByRole("heading", { name: "New routine" })).toBeVisible();
    await expect(editor(page).getByLabel("Name")).toHaveValue("Morning digest copy");
    expect(await sentTypes(page, ROUTINE_WRITES)).toEqual([]);
  });

  test("F-761: a routine's row opens its editor by press, Enter or Space; focus comes back to the row; Runs and details opens its page", async ({
    page,
  }) => {
    await open(page);
    const main = row(page, "Morning digest").locator(".r-row-main");
    await main.click();
    await expect(editor(page).getByRole("heading", { name: "Edit routine" })).toBeVisible();
    await expect(editor(page).getByLabel("Name")).toHaveValue("Morning digest");
    await page.keyboard.press("Escape");
    await expect(editor(page)).toHaveCount(0);
    await expect(main).toBeFocused();
    for (const key of ["Enter", " "]) {
      await main.focus();
      await page.keyboard.press(key);
      await expect(editor(page).getByRole("heading", { name: "Edit routine" })).toBeVisible();
      await editor(page).getByRole("button", { name: "Cancel" }).click();
      await expect(main).toBeFocused();
    }
    // The menu is still there from the row.
    await page.keyboard.press("Shift+F10");
    await expect(page.getByRole("menu").getByRole("menuitem")).toHaveCount(4);
    await page.keyboard.press("Escape");
    // With a change, Runs and details asks first; Discard goes on to the routine's page.
    await main.click();
    await editor(page).getByLabel("Name").fill("Morning digest, short");
    await editor(page).getByRole("button", { name: "Runs and details" }).click();
    await expect(editor(page).getByRole("heading", { name: "Discard changes?" })).toBeVisible();
    await editor(page).getByRole("button", { name: "Discard" }).click();
    await expect(view(page).getByRole("heading", { name: "Morning digest" })).toBeVisible();
    await expect(view(page).getByTestId("run-row").first()).toBeVisible();
    await expect(view(page).getByTestId("routine-actions")).toBeVisible();
    expect(await sentTypes(page, ROUTINE_WRITES)).toEqual([]);
    // A day's entry in Calendar opens the editor too.
    await view(page).getByRole("button", { name: "Back to routines" }).click();
    await view(page).getByRole("button", { name: "Calendar", exact: true }).click();
    await page.getByRole("button", { name: /^Morning digest, Marlow, Tue Nov 17 8:00 AM/ }).click();
    await expect(editor(page).getByLabel("Name")).toHaveValue("Morning digest");
  });

  test("F-196: the zone change waits for the gateway to confirm who it is before it can save", async ({
    page,
  }) => {
    await open(page);
    await pickFrom(view(page).getByRole("button", { name: /^Bots: / }), "Otto");
    const gatewayId = await connectionValue(page, "gatewayId");
    await view(page).getByTestId("routines-zone").getByRole("button", { name: "Change…" }).click();
    const dialog = page.getByTestId("routines-zone-dialog");
    await pickFrom(dialog.getByLabel("Time zone"), "Berlin (Europe/Berlin)");
    await setConnection(page, { gatewayId: null });
    await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
    await setConnection(page, { gatewayId });
    await expect(dialog.getByRole("button", { name: "Save" })).toBeEnabled();
  });

  test("F-196: a bot's routines' time zone is said over them, and Change rewrites each routine's zone the form can write", async ({
    page,
  }) => {
    await open(page);
    await pickFrom(view(page).getByRole("button", { name: /^Bots: / }), "Otto");
    const line = view(page).getByTestId("routines-zone");
    await expect(line).toContainText("Routines' time zone: New York");
    await line.getByRole("button", { name: "Change…" }).click();
    const dialog = page.getByTestId("routines-zone-dialog");
    await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
    await expect(dialog).toContainText("Leaves Disk space watch, Certificate renewal as they are");
    await pickFrom(dialog.getByLabel("Time zone"), "Berlin (Europe/Berlin)");
    await expect(dialog).toContainText("Changes Nightly backup check.");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toHaveCount(0);
    // Certificate renewal keeps its own zone: its schedule is one the form doesn't write.
    await expect(line).toContainText("Routines' time zone: Mixed: Berlin, New York");
    await row(page, "Nightly backup check").locator(".r-row-main").click();
    await page
      .getByTestId("routine-editor")
      .getByRole("button", { name: "Runs and details" })
      .click();
    await expect(view(page).getByTestId("routine-facts")).toContainText("Berlin");
  });

  test("#450: a new routine's reply that comes back after A to B to A opens nothing", async ({
    page,
  }) => {
    await open(page);
    // The host takes the new routine at once; its reply to this window is held.
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: { invoke: (command: { type: string }) => Promise<unknown> };
        releaseCreate?: () => void;
      };
      const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
      w.clawtrateFixture.invoke = (command) => {
        if (command.type !== "createRoutine") return invoke(command);
        const answer = invoke(command);
        return new Promise((resolve, reject) => {
          w.releaseCreate = () => void answer.then(resolve, reject);
        });
      };
    });
    const gatewayId = await connectionValue(page, "gatewayId");
    await fillNew(page);
    await save(page).click();
    await expect.poll(() => sentTypes(page, ROUTINE_WRITES)).toEqual(["createRoutine"]);
    await setConnection(page, { gatewayId: "another-gateway" });
    await expect(editor(page)).toHaveCount(0);
    // Back on the first before the reply. A control: the editor itself drops a save still out
    // when it closes (Editor.tsx), so this passes with or without the shell's own guard, which
    // the delete case above proves.
    await setConnection(page, { gatewayId });
    await row(page, "Morning digest").locator(".r-row-main").click();
    await page
      .getByTestId("routine-editor")
      .getByRole("button", { name: "Runs and details" })
      .click();
    await expect(view(page).getByRole("heading", { name: "Morning digest" })).toBeVisible();
    await page.evaluate(() => (window as unknown as { releaseCreate(): void }).releaseCreate());
    await page.waitForTimeout(300);
    await expect(view(page).getByRole("heading", { name: "Morning digest" })).toBeVisible();
    await expect(view(page).getByRole("heading", { name: "Weekly reading list" })).toHaveCount(0);
    expect(await sentTypes(page, ROUTINE_WRITES)).toEqual(["createRoutine"]);
  });

  test("F-196: a zone change written to one identity: another confirming closes it, with no second write or success", async ({
    page,
  }) => {
    await open(page, `${ADMIN}&save=noanswer&routinehold=routine-backup`);
    const before = {
      gatewayId: await connectionValue(page, "gatewayId"),
      target: await connectionTarget(page),
    };
    await pickFrom(view(page).getByRole("button", { name: /^Bots: / }), "Otto");
    await view(page).getByTestId("routines-zone").getByRole("button", { name: "Change…" }).click();
    const dialog = page.getByTestId("routines-zone-dialog");
    await pickFrom(dialog.getByLabel("Time zone"), "Berlin (Europe/Berlin)");
    await dialog.getByRole("button", { name: "Save" }).click();
    // The one write, sent to this identity with its stamp; another confirms before it is read back.
    await expect.poll(() => sentTypes(page, ROUTINE_WRITES)).toEqual(["updateRoutine"]);
    expect(await sentStamp(page, "updateRoutine")).toEqual(before);
    // Its answer is unknown, so the dialog reads it back from A; that read is held.
    await expect.poll(async () => (await sentTypes(page, ["readRoutine"])).length).toBe(1);
    expect(await sentStamp(page, "readRoutine")).toEqual(before);
    await setConnection(page, { gatewayId: "another-gateway" });
    // Its own Routines home: the dialog and the Otto filter gone.
    await expect(dialog).toHaveCount(0);
    await expect(view(page).getByTestId("new-routine")).toBeVisible();
    await expect(view(page).getByRole("button", { name: /^Bots: / })).toHaveAccessibleName(
      "Bots: All bots",
    );
    // The first identity's held reads answer now: nothing of them shows or is written here.
    await page.evaluate(() =>
      (window as unknown as { releaseRoutineReads(): void }).releaseRoutineReads(),
    );
    await page.waitForTimeout(300);
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("b-announcer")).not.toHaveText(/Changed the time zone/);
    // Back on the first: nothing comes back, and still the one write.
    await setConnection(page, { gatewayId: before.gatewayId });
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("b-announcer")).not.toHaveText(/Changed the time zone/);
    expect(await sentTypes(page, ROUTINE_WRITES)).toEqual(["updateRoutine"]);
  });

  /**
   * Every command the window invokes is logged by type and stamp, and the first reply of `type`
   * is held until `releaseHeld()`: the host has answered, the window hasn't heard yet.
   */
  const holdFirstReply = (page: Page, type: string) =>
    page.evaluate((type) => {
      const w = window as unknown as {
        clawtrateFixture: { invoke: (command: { type: string }) => Promise<unknown> };
        invoked: { type: string; stamp?: unknown }[];
        releaseHeld?: () => void;
      };
      w.invoked = [];
      const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
      let held = false;
      w.clawtrateFixture.invoke = (command) => {
        w.invoked.push({ type: command.type, stamp: (command as { stamp?: unknown }).stamp });
        const answer = invoke(command);
        if (command.type !== type || held) return answer;
        held = true;
        return new Promise((resolve, reject) => {
          w.releaseHeld = () => void answer.then(resolve, reject);
        });
      };
    }, type);
  const invoked = (page: Page, type: string) =>
    page.evaluate(
      (type) =>
        (window as unknown as { invoked: { type: string; stamp?: unknown }[] }).invoked.filter(
          (each) => each.type === type,
        ),
      type,
    );
  /** The held reply answers, and what waited on it runs to its end. */
  const releaseAndDrain = async (page: Page) => {
    await page.evaluate(() => (window as unknown as { releaseHeld(): void }).releaseHeld());
    await page.waitForTimeout(500);
  };
  const zoneOf = (page: Page, id: string) =>
    page.evaluate(
      (id) =>
        (window as unknown as { clawtrateFixture: { getState(): ClawtrateState } }).clawtrateFixture
          .getState()
          .routines.routines.find((each) => each.id === id)?.schedule.tz ?? null,
      id,
    );

  test("#8427: a new routine takes focus when its page arrives unless the keyboard moved on", async ({
    page,
  }) => {
    for (const move of [false, true]) {
      await open(page);
      await fillNew(page);
      await page.evaluate(() => {
        const w = window as unknown as {
          clawtrateFixture: {
            getState(): ClawtrateState;
            setState(change: (state: ClawtrateState) => ClawtrateState): void;
          };
          releaseList(): void;
        };
        const fixture = w.clawtrateFixture;
        const read = fixture.getState;
        const before = read();
        fixture.getState = () => before;
        w.releaseList = () => {
          fixture.getState = read;
          fixture.setState((state) => ({ ...state }));
        };
      });
      await save(page).press("Enter");
      await expect(editor(page)).toHaveCount(0);
      const other = page.getByRole("button", { name: "Collapse sidebar" });
      if (move) await other.focus();
      await page.evaluate(() => (window as unknown as { releaseList(): void }).releaseList());
      const heading = view(page).getByRole("heading", { name: "Weekly reading list" });
      await expect(heading).toBeVisible();
      await expect(move ? other : heading).toBeFocused();
    }
  });

  test("#8427: Run now, Pause and Resume keep focus and ignore another press while waiting", async ({
    page,
  }) => {
    await openPage(page, "Morning digest");
    const actions = view(page).getByTestId("routine-actions");
    for (const name of ["Run now", "Pause", "Resume"]) {
      const type = name === "Run now" ? "runRoutineNow" : "setRoutineEnabled";
      await holdFirstReply(page, type);
      await actions.getByRole("button", { name }).press("Enter");
      const busy = actions.getByRole("button", { disabled: true });
      await expect(busy).toBeFocused();
      await page.keyboard.press("Enter");
      await releaseAndDrain(page);
      await expect(busy).toHaveCount(0);
    }
    expect(await sentTypes(page, ROUTINE_WRITES)).toEqual([
      "runRoutineNow",
      "setRoutineEnabled",
      "setRoutineEnabled",
    ]);
  });

  for (const back of [false, true]) {
    test(`F-196: a zone Save whose first read answers after another identity confirmed${back ? ", and the first again," : ""} writes nothing`, async ({
      page,
    }) => {
      await open(page);
      const gatewayId = await connectionValue(page, "gatewayId");
      await pickFrom(view(page).getByRole("button", { name: /^Bots: / }), "Otto");
      await view(page)
        .getByTestId("routines-zone")
        .getByRole("button", { name: "Change…" })
        .click();
      const dialog = page.getByTestId("routines-zone-dialog");
      await pickFrom(dialog.getByLabel("Time zone"), "Berlin (Europe/Berlin)");
      await holdFirstReply(page, "readBotRoutines");
      await dialog.getByRole("button", { name: "Save" }).click();
      await expect.poll(async () => (await invoked(page, "readBotRoutines")).length).toBe(1);
      await setConnection(page, { gatewayId: "another-gateway" });
      await expect(dialog).toHaveCount(0);
      if (back) await setConnection(page, { gatewayId });
      await releaseAndDrain(page);
      // Not one write from the closed dialog, sent or refused; the zone as it was; nothing said.
      expect(await invoked(page, "updateRoutine")).toEqual([]);
      expect(await zoneOf(page, "routine-backup")).toBe("America/New_York");
      await expect(dialog).toHaveCount(0);
      await expect(page.getByText(/Changed the time zone/)).toHaveCount(0);
    });
  }

  test("F-196: a zone Save left when its first write is out: that one write, with its stamp, and no next", async ({
    page,
  }) => {
    await open(page);
    const before = {
      gatewayId: await connectionValue(page, "gatewayId"),
      target: await connectionTarget(page),
    };
    // Pip has two routines a zone change rewrites.
    await pickFrom(view(page).getByRole("button", { name: /^Bots: / }), "Pip");
    await view(page).getByTestId("routines-zone").getByRole("button", { name: "Change…" }).click();
    const dialog = page.getByTestId("routines-zone-dialog");
    await pickFrom(dialog.getByLabel("Time zone"), "Berlin (Europe/Berlin)");
    await holdFirstReply(page, "updateRoutine");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect.poll(async () => (await invoked(page, "updateRoutine")).length).toBe(1);
    await setConnection(page, { gatewayId: "another-gateway" });
    await expect(dialog).toHaveCount(0);
    await releaseAndDrain(page);
    const writes = await invoked(page, "updateRoutine");
    expect(writes).toHaveLength(1);
    expect(writes[0]!.stamp).toEqual(before);
    await expect(page.getByText(/Changed the time zone/)).toHaveCount(0);
  });

  test("F-196: another identity on the same target closes an unsaved zone dialog, with nothing sent", async ({
    page,
  }) => {
    await open(page);
    await pickFrom(view(page).getByRole("button", { name: /^Bots: / }), "Otto");
    const gatewayId = await connectionValue(page, "gatewayId");
    await view(page).getByTestId("routines-zone").getByRole("button", { name: "Change…" }).click();
    const dialog = page.getByTestId("routines-zone-dialog");
    await pickFrom(dialog.getByLabel("Time zone"), "Berlin (Europe/Berlin)");
    await expect(dialog.getByRole("button", { name: "Save" })).toBeEnabled();
    await setConnection(page, { gatewayId: "another-gateway" });
    await expect(dialog).toHaveCount(0);
    await expect(view(page).getByTestId("new-routine")).toBeVisible();
    await setConnection(page, { gatewayId });
    await expect(dialog).toHaveCount(0);
    expect(await sentTypes(page, ROUTINE_WRITES)).toEqual([]);
  });

  test("F-196: after the Disconnect that keeps the gateway, then Reconnect, a zone dialog opened before can't save", async ({
    page,
  }) => {
    await open(page);
    await pickFrom(view(page).getByRole("button", { name: /^Bots: / }), "Otto");
    await view(page).getByTestId("routines-zone").getByRole("button", { name: "Change…" }).click();
    const dialog = page.getByTestId("routines-zone-dialog");
    await pickFrom(dialog.getByLabel("Time zone"), "Berlin (Europe/Berlin)");
    await expect(dialog.getByRole("button", { name: "Save" })).toBeEnabled();
    type Fixture = {
      clawtrateFixture: {
        invoke: (command: { type: string }) => Promise<unknown>;
        getState: () => ClawtrateState;
      };
    };
    const connection = () =>
      page.evaluate(() => {
        const { status, target } = (window as unknown as Fixture).clawtrateFixture.getState()
          .connection;
        return { status, target };
      });
    const before = (await connection()).target;
    // The host's own commands, as Settings sends them: the target moves on, and stays there.
    await page.evaluate(async () => {
      const fixture = (window as unknown as Fixture).clawtrateFixture;
      await fixture.invoke({ type: "suspend" });
      await fixture.invoke({ type: "retry" });
    });
    await expect.poll(async () => (await connection()).status).toBe("connected");
    expect((await connection()).target).toBeGreaterThan(before);
    await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  test("F-196: a zone change whose result can't be read back any more says it is unknown and can be closed", async ({
    page,
  }) => {
    await open(page, `${ADMIN}&save=noanswer&routinehold=routine-backup`);
    await pickFrom(view(page).getByRole("button", { name: /^Bots: / }), "Otto");
    await view(page).getByTestId("routines-zone").getByRole("button", { name: "Change…" }).click();
    const dialog = page.getByTestId("routines-zone-dialog");
    await pickFrom(dialog.getByLabel("Time zone"), "Berlin (Europe/Berlin)");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect
      .poll(() =>
        page.evaluate(() =>
          (
            window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
          ).clawtrateFixture.sent.some((each) => each.type === "updateRoutine"),
        ),
      )
      .toBe(true);
    // The person connects again before the write's result is read back: a new target.
    await page.evaluate(() =>
      (
        window as unknown as {
          clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
        }
      ).clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, target: state.connection.target + 1 },
      })),
    );
    const release = () =>
      page.evaluate(() =>
        (window as unknown as { releaseRoutineReads(): void }).releaseRoutineReads(),
      );
    await expect(async () => {
      await release();
      await expect(dialog).toContainText("whether it took effect is unknown", { timeout: 500 });
    }).toPass();
    await expect(dialog).not.toContainText("Changed Nightly backup check");
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toHaveCount(0);
  });

  test("F-196: a zone change changes nothing when it can't list all of a bot's routines, and says so", async ({
    page,
  }) => {
    await open(page, `${ADMIN}&botomitted=3`);
    await pickFrom(view(page).getByRole("button", { name: /^Bots: / }), "Otto");
    await view(page).getByTestId("routines-zone").getByRole("button", { name: "Change…" }).click();
    const dialog = page.getByTestId("routines-zone-dialog");
    await pickFrom(dialog.getByLabel("Time zone"), "Berlin (Europe/Berlin)");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog.getByTestId("zone-failed")).toHaveText(
      "This Mac has 3 more of Otto's routines than Clawtrate can list, so nothing was changed.",
    );
    await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
    await expect(page.getByTestId("b-announcer")).not.toHaveText(/Changed the time zone/u);
    const sent = await page.evaluate(() =>
      (
        window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
      ).clawtrateFixture.sent.map((each) => each.type),
    );
    expect(sent).not.toContain("updateRoutine");
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(view(page).getByTestId("routines-zone")).toContainText(
      "Routines' time zone: New York",
    );
  });

  test("without admin nothing that writes is offered anywhere", async ({ page }) => {
    await open(page, READ);
    await expect(view(page).getByRole("switch")).toHaveCount(0);
    await expect(view(page).getByTestId("new-routine")).toHaveCount(0);
    await row(page, "Morning digest").locator(".r-row-main").click({ button: "right" });
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(view(page).getByRole("button", { name: /^More for / })).toHaveCount(0);
    await expect(view(page).getByTestId("routine-templates")).toHaveCount(0);
    await row(page, "Morning digest").locator(".r-row-main").click();
    await expect(view(page).getByTestId("routine-actions")).toHaveCount(0);
    await expect(page.getByTestId("routine-editor")).toHaveCount(0);
    await view(page).getByRole("button", { name: "Back to routines" }).click();
    await pickFrom(view(page).getByRole("button", { name: /^Bots: / }), "Otto");
    await expect(view(page).getByTestId("routines-zone")).not.toContainText("Change");
  });

  test("deleting a routine elsewhere while its page is open leaves no controls that change it", async ({
    page,
  }) => {
    await openPage(page, "Plan the week");
    await expect(view(page).getByTestId("routine-actions")).toBeVisible();
    await page.evaluate(() => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
        }
      ).clawtrateFixture;
      fixture.setState((state) => ({
        ...state,
        routines: {
          ...state.routines,
          routines: state.routines.routines.filter((each) => each.name !== "Plan the week"),
        },
      }));
    });
    await expect(view(page).getByTestId("routine-deleted")).toBeVisible();
    await expect(view(page).getByTestId("routine-actions")).toHaveCount(0);
  });
});

test.describe("phone", () => {
  test.use(contextFor(size("phone"), "light"));

  test("F-191: on the phone New routine is a round button named for what it makes", async ({
    page,
  }) => {
    await open(page);
    await expect(view(page).getByRole("button", { name: "New routine" })).toBeVisible();
    await pickFrom(view(page).getByRole("button", { name: /^Bots: / }), "Otto");
    await expect(
      view(page).getByRole("button", { name: "New routine for Otto" }).first(),
    ).toBeVisible();
  });
});
