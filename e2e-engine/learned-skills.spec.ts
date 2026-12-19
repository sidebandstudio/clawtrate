// A bot writes a skill in its folder while its turn runs, as an agent program's own Write would, and
// the turn's task gets one row for it. Undo archives the skill: it leaves `skills/` and the places
// the agents' programs load skills from, and stays in the bot's `archive/`. No page: a viewer of
// the web host sends what a screen sends, on an engine of this file's own (recording-engine.ts).
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { EngineLine } from "../packages/core/src/index.ts";
import { startRecordingEngine, type RecordingEngine } from "./recording-engine.ts";
import { seedBot } from "./seed.ts";
import { openMain, openViewer, sendFrom, stampOf, type Viewer } from "./viewer.ts";

let own: RecordingEngine;
let viewer: Viewer;

test.beforeAll(async () => {
  own = await startRecordingEngine();
  viewer = await openViewer(own.url);
});

test.afterAll(async () => {
  viewer?.close();
  await own?.stop();
});

/** The learned-skill line in the task `key`, as this viewer has it. */
const learnedIn = (key: string) =>
  viewer
    .state()
    .transcripts[key]?.items.map((item) => item.engineLine)
    .find((line): line is Extract<EngineLine, { kind: "skill-learned" }> => {
      return line?.kind === "skill-learned";
    });

test("#3559: a skill a bot writes in a turn shows in that turn with Undo, which archives it out of where its agent loads skills", async () => {
  const bot = await seedBot(own.url, "Harbour");
  const folder = join(own.home, "bots", bot);
  const task = await openMain(viewer, bot);
  const turnsBefore = own.turns.length;
  await sendFrom(viewer, task, "wait");
  await expect.poll(() => own.turns.length).toBe(turnsBefore + 1);
  mkdirSync(join(folder, "skills", "tide-table"), { recursive: true });
  writeFileSync(
    join(folder, "skills", "tide-table", "SKILL.md"),
    "Read the harbour's tide table.\n",
  );
  own.release();

  await expect
    .poll(() => learnedIn(task))
    .toMatchObject({
      kind: "skill-learned",
      botId: bot,
      name: "tide-table",
      change: "made",
      undone: false,
    });
  // Linked where each agent program loads skills, as every skill of the bot's is after a turn.
  expect(existsSync(join(folder, ".claude", "skills", "tide-table", "SKILL.md"))).toBe(true);

  const { changeId } = learnedIn(task)!;
  await viewer.call({ type: "undoLearnedSkill", botId: bot, changeId, stamp: stampOf(viewer) });
  await expect.poll(() => learnedIn(task)?.undone).toBe(true);
  for (const place of ["skills", ".claude/skills", ".agents/skills"]) {
    expect(existsSync(join(folder, place, "tide-table")), place).toBe(false);
  }
  const archived = readdirSync(join(folder, "archive", "skills"));
  expect(archived).toHaveLength(1);
  expect(archived[0]).toMatch(/^tide-table-\d+$/);
  expect(existsSync(join(folder, "archive", "skills", archived[0]!, "SKILL.md"))).toBe(true);

  // A second Undo of the same row is refused, in plain words.
  await expect(
    viewer.call({ type: "undoLearnedSkill", botId: bot, changeId, stamp: stampOf(viewer) }),
  ).rejects.toThrow("There is nothing to undo.");
});
