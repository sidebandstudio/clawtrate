// A bot changes its own routine from the chat (#4118): it lists its routines, pauses and resumes
// one, changes when it runs and its message, and removes it. Each change ends in Clawtrate's line
// with Undo, and the bot says what its tool read back. The agent is this file's own engine's
// (script-engine.ts): a message "Routine tool <tool> <input>" has it call that tool, then say what
// the call found. What the engine keeps is read as the Routines page reads it.
import { expect, test, type Page } from "@playwright/test";
import type { Routine, RoutineWrite } from "../packages/core/src/index.ts";
import { openTask } from "./handed.ts";
import { schedule, seedBot, seedCommand, seedRoutine, seedTask } from "./seed.ts";
import { SAID, startScriptEngine, type ScriptEngine } from "./script-engine.ts";

let own: ScriptEngine;

test.beforeAll(async () => {
  own = await startScriptEngine();
});

test.afterAll(async () => {
  await own?.stop();
});

const transcript = (page: Page) => page.getByTestId("transcript");
const replies = (page: Page) => transcript(page).locator('.msg[data-role="assistant"] .bubble');

/** The routine as the Routines page reads it from the engine; null once it is removed. */
const read = (id: string) =>
  seedCommand<Routine | null>(own.url, (stamp) => ({ type: "readRoutine", id, stamp }));

test("#4118: a bot lists, pauses, resumes, reschedules, rewords and removes its own routine from the chat, each with Clawtrate's line, Undo and what it found", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const botId = await seedBot(own.url, "Tern");
  const routine = await seedRoutine(own.url, {
    botId,
    name: "Harbour tide",
    text: "Check the tide tables.",
    schedule: schedule({ kind: "cron", expr: "0 8 * * *", tz: "Europe/Berlin" }),
  });
  await page.goto(own.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Tern(,|$)/ })
    .click();
  const field = page.getByTestId("composer-input");
  let said = 0;
  /** Asks the bot to call `tool`, and waits for what it says it found. */
  const ask = async (tool: string, input: Record<string, unknown>) => {
    await field.fill(`Routine tool ${tool} ${JSON.stringify(input)}`);
    await field.press("Enter");
    said += 1;
    await expect(replies(page)).toHaveCount(said);
    return replies(page).nth(said - 1);
  };
  const lines = transcript(page).getByTestId("engine-line");
  const id = { routine_id: routine.id };

  // Listed with its id and schedule; a read leaves no line.
  const listed = await ask("list_routines", {});
  await expect(listed).toContainText(SAID.routineFound);
  await expect(listed).toContainText(`"id":"${routine.id}"`);
  await expect(listed).toContainText('"name":"Harbour tide","state":"on"');
  await expect(lines).toHaveCount(0);

  // Paused: the line with Undo, and the bot says it read back paused.
  await expect(await ask("pause_routine", id)).toHaveText(
    `${SAID.routineFound} Paused the routine "Harbour tide". Read back: it is paused.`,
  );
  await expect(lines.nth(0).getByRole("status")).toHaveText(
    "Tern paused the routine “Harbour tide”.",
  );
  expect(await read(routine.id)).toMatchObject({ enabled: false });
  await lines.nth(0).getByRole("button", { name: "Undo" }).click();
  await expect(lines.nth(0).getByRole("status")).toHaveText("“Harbour tide” is on again.");
  await expect(lines.nth(0).getByRole("button")).toHaveCount(0);
  expect(await read(routine.id)).toMatchObject({ enabled: true });

  // Paused again, then resumed: its next run, read back; Undo pauses it again.
  await ask("pause_routine", id);
  await expect(await ask("resume_routine", id)).toHaveText(
    new RegExp(
      `^${SAID.routineFound} Resumed the routine "Harbour tide"\\. Read back: it is on, and its ` +
        "next run is \\d{4}-\\d{2}-\\d{2} 08:00 \\(Europe/Berlin\\)\\.$",
    ),
  );
  await expect(lines.nth(2).getByRole("status")).toHaveText(
    "Tern resumed the routine “Harbour tide”.",
  );
  // The pause it followed is superseded: only the routine's last line offers Undo.
  await expect(lines.nth(1).getByRole("button")).toHaveCount(0);
  await lines.nth(2).getByRole("button", { name: "Undo" }).click();
  await expect(lines.nth(2).getByRole("status")).toHaveText("“Harbour tide” is paused again.");
  expect(await read(routine.id)).toMatchObject({ enabled: false });

  // Its schedule: days, a time and a zone, read back; Undo puts the old one back.
  const weekdays = ["monday", "tuesday", "wednesday", "thursday", "friday"];
  await expect(
    await ask("change_routine_schedule", {
      ...id,
      days: weekdays,
      time: "07:30",
      time_zone: "Europe/Berlin",
    }),
  ).toHaveText(
    `${SAID.routineFound} Changed when the routine "Harbour tide" runs. Read back: it runs on ` +
      "weekdays at 07:30 (Europe/Berlin), and it is paused.",
  );
  await expect(lines.nth(3).getByRole("status")).toHaveText(
    "Tern changed when the routine “Harbour tide” runs.",
  );
  expect((await read(routine.id))?.schedule).toMatchObject({ expr: "30 7 * * 1-5" });
  await lines.nth(3).getByRole("button", { name: "Undo" }).click();
  await expect(lines.nth(3).getByRole("status")).toHaveText(
    "“Harbour tide” runs as it did before.",
  );
  expect((await read(routine.id))?.schedule).toMatchObject({ expr: "0 8 * * *" });

  // Its message, as free text, read back; Undo puts the old text back.
  await expect(
    await ask("change_routine_message", { ...id, message: "Check the tide and the wind." }),
  ).toHaveText(
    `${SAID.routineFound} Changed the message of the routine "Harbour tide". Read back: its ` +
      "message is the one you gave, and it is paused.",
  );
  await expect(lines.nth(4).getByRole("status")).toHaveText(
    "Tern changed the message of the routine “Harbour tide”.",
  );
  expect(await read(routine.id)).toMatchObject({ text: "Check the tide and the wind." });
  await lines.nth(4).getByRole("button", { name: "Undo" }).click();
  await expect(lines.nth(4).getByRole("status")).toHaveText(
    "“Harbour tide” has its earlier message again.",
  );
  expect(await read(routine.id)).toMatchObject({ text: "Check the tide tables." });

  // Removed at once, with Undo; Undo puts it back as it was.
  await expect(await ask("remove_routine", id)).toHaveText(
    new RegExp(
      `^${SAID.routineFound} Removed the routine "Harbour tide"\\. Read back: it is no longer ` +
        "listed\\. The person can put it back with Undo on the line in this task until .+ \\(UTC\\)\\.$",
    ),
  );
  await expect(lines.nth(5).getByRole("status")).toHaveText(
    "Tern removed the routine “Harbour tide”.",
  );
  expect(await read(routine.id)).toBeNull();
  await lines.nth(5).getByRole("button", { name: "Undo" }).click();
  await expect(lines.nth(5).getByRole("status")).toHaveText("“Harbour tide” is back.");
  expect(await read(routine.id)).toMatchObject({
    id: routine.id,
    name: "Harbour tide",
    text: "Check the tide tables.",
    enabled: false,
  });
  // Six lines, one a change; only the last of them could offer Undo, and it is undone.
  await expect(lines).toHaveCount(6);
  await expect(lines.getByRole("button", { name: "Undo" })).toHaveCount(0);
});

/** Asks the bot to call `tool` from the open task, and waits for what it says it found. */
function asker(page: Page) {
  const field = page.getByTestId("composer-input");
  let said = 0;
  return async (tool: string, input: Record<string, unknown>) => {
    await field.fill(`Routine tool ${tool} ${JSON.stringify(input)}`);
    await field.press("Enter");
    said += 1;
    await expect(replies(page)).toHaveCount(said);
    return replies(page).nth(said - 1);
  };
}

/** A brief routine of `botId` for its chat `taskId`, made as Turn on makes one. */
async function briefIn(botId: string, taskId: string, name: string): Promise<Routine> {
  const made = await seedCommand<RoutineWrite>(own.url, (stamp) => ({
    type: "createBriefRoutine",
    stamp,
    input: {
      botId,
      taskId,
      name,
      text: "Write my brief.",
      schedule: schedule({ kind: "cron", expr: "0 8 * * 1-5", tz: "Europe/Berlin" }),
      target: "other",
      reads: [{ kind: "tasks" }],
      deliver: { chat: true, phone: false },
    },
  }));
  if (made.status !== "saved") throw new Error(`no brief routine: ${JSON.stringify(made)}`);
  return made.routine;
}

for (const [width, height, bot] of [
  [1440, 900, "Petrel"],
  [390, 844, "Fulmar"],
] as const) {
  test(`#4168: a refused Undo says what to delete first and keeps Undo, which puts the routine back once that is deleted, at ${width}`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const botId = await seedBot(own.url, bot);
    const chat = await seedTask(own.url, botId, "Mornings");
    const first = await briefIn(botId, chat, "Weekday brief");
    await openTask(page, own.url, bot, "Mornings");
    await page.setViewportSize({ width, height });
    const ask = asker(page);
    await ask("remove_routine", { routine_id: first.id });
    const line = transcript(page).getByTestId("engine-line");
    await expect(line.getByRole("status")).toHaveText(
      `${bot} removed the routine “Weekday brief”.`,
    );

    // Another brief made for the same chat since: Undo is refused, says what to do, and stays.
    const second = await briefIn(botId, chat, "Second brief");
    await line.getByRole("button", { name: "Undo" }).click();
    await expect(line.getByRole("status")).toHaveText(
      new RegExp(
        `^${bot} removed the routine “Weekday brief”\\. Undo didn't go through: The chat its ` +
          'briefs go to has another brief routine now, "Second brief"\\. Delete that one, and ' +
          "Undo works again until \\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2} \\(Europe/Berlin\\)\\.$",
      ),
    );
    await expect(line.getByRole("button")).toHaveText(["Undo"]);
    expect(await read(first.id)).toBeNull();

    // Deleted, as the person does on Routines: Undo puts the first one back.
    const removed = await seedCommand<{ status: string }>(own.url, (stamp, state) => ({
      type: "removeRoutine",
      id: second.id,
      stamp,
      listedOn: state.connection.hello,
    }));
    expect(removed.status).toBe("removed");
    await line.getByRole("button", { name: "Undo" }).click();
    await expect(line.getByRole("status")).toHaveText("“Weekday brief” is back.");
    await expect(line.getByRole("button")).toHaveCount(0);
    expect(await read(first.id)).toMatchObject({ id: first.id, name: "Weekday brief" });
  });

  test(`#4168: a change of schedule that changes its kind says so in its line, at ${width}`, async ({
    page,
  }) => {
    const name = `${bot} Two`;
    const botId = await seedBot(own.url, name);
    const routine = await seedRoutine(own.url, {
      botId,
      name: "Harbour tide",
      text: "Check the tide tables.",
      schedule: schedule({ kind: "every", everyMs: 30 * 60_000 }),
    });
    await page.goto(own.url);
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: new RegExp(`^${name}(,|$)`) })
      .click();
    await page.setViewportSize({ width, height });
    await asker(page)("change_routine_schedule", {
      routine_id: routine.id,
      days: ["monday", "thursday"],
      time: "07:30",
      time_zone: "Europe/Berlin",
    });
    await expect(transcript(page).getByTestId("engine-line").getByRole("status")).toHaveText(
      `${name} changed when the routine “Harbour tide” runs: now on set days each week, instead ` +
        "of every so often.",
    );
    expect((await read(routine.id))?.schedule).toMatchObject({ expr: "30 7 * * 1,4" });
  });
}
