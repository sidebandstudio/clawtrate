// A person's routine runs with the engine's note to lead with what needs them (#3733), and the
// chat shows everything that run said, each a message of its own (#4730), with no run line (#3888).
// The agent is this file's own engine's (script-engine.ts), which keeps each turn as the agent was
// given it; a routine whose words ask it to narrate says two notes on the way to its last line.
import { expect, test, type Page } from "@playwright/test";
import { ROUTINE_REPLY_NOTE } from "../packages/engine/src/situation.ts";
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
const tasksOf = (page: Page, bot: string) => page.getByRole("list", { name: `${bot}'s tasks` });

test("#3733: a person's routine runs with the note to lead with what needs them, and every message it said shows in order, with no run line", async ({
  page,
}) => {
  const botId = await seedBot(own.url, "Plover");
  const routine = await seedRoutine(own.url, {
    botId,
    name: "Plover folder round",
    text: "Narrate as you go through the folder.",
    schedule: schedule({ kind: "every", everyMs: 3_600_000 }),
  });
  await page.goto(own.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Plover(,|$)/ })
    .click();
  const before = own.turns.length;
  await seedCommand(own.url, (stamp, state) => ({
    type: "runRoutineNow",
    id: routine.id,
    listedOn: state.connection.hello,
    stamp,
  }));

  // The agent was given the routine's words with the note ahead of them, as the person never sees.
  await expect.poll(() => own.turns.length).toBeGreaterThan(before);
  const turn = own.turns[before]!;
  expect(turn.text).toContain("Narrate as you go through the folder.");
  expect(turn.context ?? "").toContain(ROUTINE_REPLY_NOTE);
  own.release();

  // Its run's task, a task of its own, unread once the whole reply has come: what the bot said on
  // the way and its last line, and no run line follows them (#3888).
  const runs = tasksOf(page, "Plover").locator('[data-testid="routine-runs"][data-unread="true"]');
  await expect(runs).toHaveCount(1);
  await runs.click();
  await tasksOf(page, "Plover").locator("li[data-run]").getByTestId("task").click();
  const bubbles = transcript(page).locator('.msg[data-role="assistant"] .bubble');
  await expect(bubbles).toHaveText([SAID.narrationFirst, SAID.narrationMiddle, SAID.narrationLast]);
  await expect(transcript(page).getByTestId("run-line")).toHaveCount(0);
  await expect(transcript(page).getByText(ROUTINE_REPLY_NOTE.split("\n")[1]!)).toHaveCount(0);
});
