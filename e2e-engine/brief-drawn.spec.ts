// A brief a brief routine's run published, drawn as the brief in its bot's chat on the engine: the
// run's reply finds its item and draws the brief, not its stored words. The page is a viewer of a
// web host on an engine of this file's own (own-engine.ts), so what the brief read is only this
// file's. The web host's scripted agent publishes the brief when the routine asks for this
// morning's brief.

import { expect, test, type Page } from "@playwright/test";
import { BRIEF_TITLE } from "../apps/desktop/src/engine/scripted-agents.ts";
import type { Routine } from "../packages/core/src/index.ts";
import { openTask } from "./handed.ts";
import { ownEngine } from "./own-engine.ts";
import { schedule, seedBot, seedCommand } from "./seed.ts";

const url = ownEngine();
const NY = "America/New_York";

test.use({ timezoneId: NY, locale: "en-US" });

/** Nightjar's brief routine reading `reads`, asking for this morning's brief in `text`, run now. */
async function briefRun(name: string, text: string): Promise<string> {
  const botId = await seedBot(url(), name);
  const made = await seedCommand<{ status: string; routine?: Routine }>(url(), (stamp) => ({
    type: "createBriefRoutine",
    stamp,
    input: {
      botId,
      name: `${name} brief`,
      text,
      schedule: schedule({ kind: "cron", expr: "30 7 * * 1-5", tz: NY }),
      target: "other",
      reads: [{ kind: "questions" }],
      deliver: { chat: true, phone: false },
    },
  }));
  expect(made.status).toBe("saved");
  const id = made.routine!.id;
  const ran = await seedCommand<{ status: string }>(url(), (stamp, state) => ({
    type: "runRoutineNow",
    id,
    listedOn: state.connection.hello,
    stamp,
  }));
  expect(ran.status).toBe("started");
  return id;
}

const lastTurn = (id: string) =>
  expect.poll(async () => {
    const routine = await seedCommand<Routine | null>(url(), () => ({ type: "readRoutine", id }));
    return routine?.lastTurn ?? null;
  });

/** The brief as drawn: its head, what it read, and nothing needing the person. */
async function drawn(brief: ReturnType<Page["getByRole"]>, bot: string) {
  await expect(brief).toBeVisible();
  await expect(brief.locator("header")).toContainText(`${bot} · `);
  await expect(brief.getByTestId("brief-read")).toHaveText("Read nothing.");
  await expect(brief.getByRole("region", { name: "Needs you" })).toContainText(
    "Nothing needs you.",
  );
}

test("#3510: a finished run's brief is drawn from history as the brief, not its stored words", async ({
  page,
}) => {
  const id = await briefRun("Nightjar", "Write this morning's brief.");
  // Its run goes to its bot's chat, the routine's one task, made by that run.
  await lastTurn(id).toBe("done");
  await openTask(page, url(), "Nightjar", "Nightjar brief");
  const transcript = page.getByTestId("transcript");
  await drawn(transcript.getByRole("article", { name: BRIEF_TITLE }), "Nightjar");
  await expect(transcript.getByTestId("message").getByTestId("brief")).toHaveCount(1);
  // Its stored words are not drawn beside it: one heading of its title, the brief's own.
  await expect(transcript.getByRole("heading", { name: BRIEF_TITLE })).toHaveCount(1);
  await expect(transcript.getByText("Read nothing.")).toHaveCount(1);
});

test("#3510: a running run's brief is drawn as the brief where its reply shows while the run goes on", async ({
  page,
}) => {
  const id = await briefRun("Bluethroat", "Write this morning's brief and wait.");
  await lastTurn(id).toBe("running");
  await openTask(page, url(), "Bluethroat", "Bluethroat brief");
  const transcript = page.getByTestId("transcript");
  // The run's reply finds its item and draws the brief.
  await drawn(
    transcript.getByTestId("live-turn").getByRole("article", { name: BRIEF_TITLE }),
    "Bluethroat",
  );
  await expect(transcript.getByRole("heading", { name: BRIEF_TITLE })).toHaveCount(1);
  await page.getByRole("button", { name: "Stop" }).click();
  await lastTurn(id).toBe("stopped");
});
