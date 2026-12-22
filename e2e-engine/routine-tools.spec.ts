// A bot changes its own routine from the chat (#4118): it lists its routines, pauses and resumes
// one, changes when it runs and its message, and removes it. Each change ends in Clawtrate's line
// with Undo, and the bot says what its tool read back. The agent is this file's own engine's
// (script-engine.ts): a message "Routine tool <tool> <input>" has it call that tool, then say what
// the call found. What the engine keeps is read as the Routines page reads it.
import { expect, test, type Page } from "@playwright/test";
import type { Routine } from "../packages/core/src/index.ts";
import { schedule, seedBot, seedCommand, seedRoutine } from "./seed.ts";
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
