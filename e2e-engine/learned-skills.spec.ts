// A bot writes a skill in its folder while its turn runs, as an agent program's own Write would, and
// the turn's task gets one row for it. Undo archives the skill: it leaves `skills/` and the places
// the agents' programs load skills from, and stays in the bot's `archive/`. No page: a viewer of
// the web host sends what a screen sends, on an engine of this file's own (recording-engine.ts).
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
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

test("#4491: a turn that changes, adds and removes files of a skill and leaves SKILL.md alone shows, and Undo brings every file back", async () => {
  const bot = await seedBot(own.url, "Pilot");
  const skill = join(own.home, "bots", bot, "skills", "depths");
  const script = join(skill, "scripts", "read.sh");
  mkdirSync(join(skill, "scripts"), { recursive: true });
  writeFileSync(join(skill, "SKILL.md"), "Run scripts/read.sh.\n");
  writeFileSync(join(skill, "places.md"), "North channel.\n");
  writeFileSync(script, "echo old\n");
  chmodSync(script, 0o755);
  const task = await openMain(viewer, bot);
  const turnsBefore = own.turns.length;
  await sendFrom(viewer, task, "wait");
  await expect.poll(() => own.turns.length).toBe(turnsBefore + 1);
  writeFileSync(script, "echo new\n");
  chmodSync(script, 0o644);
  writeFileSync(join(skill, "scripts", "more.sh"), "echo more\n");
  rmSync(join(skill, "places.md"));
  own.release();

  await expect
    .poll(() => learnedIn(task))
    .toMatchObject({ botId: bot, name: "depths", change: "changed", undone: false });
  const { changeId } = learnedIn(task)!;
  await viewer.call({ type: "undoLearnedSkill", botId: bot, changeId, stamp: stampOf(viewer) });
  await expect.poll(() => learnedIn(task)?.undone).toBe(true);
  expect(readdirSync(skill).sort()).toEqual(["SKILL.md", "places.md", "scripts"]);
  expect(readdirSync(join(skill, "scripts"))).toEqual(["read.sh"]);
  expect(readFileSync(join(skill, "SKILL.md"), "utf8")).toBe("Run scripts/read.sh.\n");
  expect(readFileSync(join(skill, "places.md"), "utf8")).toBe("North channel.\n");
  expect(readFileSync(script, "utf8")).toBe("echo old\n");
  expect(statSync(script).mode & 0o777).toBe(0o755);
});

test("#4490: a skill a bot changes in one run, or a person changes after it, opens the next run a new session on the same conversation, and with none changed the session goes on", async () => {
  const engine = await startRecordingEngine({ resumes: true });
  let watching: Viewer | undefined;
  try {
    watching = await openViewer(engine.url);
    const bot = await seedBot(engine.url, "Beacon");
    const skill = join(engine.home, "bots", bot, "skills", "lights", "SKILL.md");
    mkdirSync(join(skill, ".."), { recursive: true });
    writeFileSync(skill, "Count the lights.\n");
    const task = await openMain(watching, bot);
    const runs = () => watching!.state().transcripts[task]?.runs.map(({ state }) => state);
    let count = 0;
    /** Runs one turn to its end, with `during` while it goes; what each session so far carries on. */
    const run = async (during: () => void = () => {}) => {
      count += 1;
      await sendFrom(watching!, task, "wait");
      await expect.poll(() => engine.waiting()).toBe(1);
      during();
      engine.release();
      await expect.poll(runs).toEqual(Array(count).fill("completed"));
      return engine.resumed;
    };
    const first = "conversation-1";
    expect(await run()).toEqual([undefined]);
    expect(await run()).toEqual([undefined]);
    expect(await run(() => writeFileSync(skill, "Count them twice.\n"))).toEqual([undefined]);
    expect(await run()).toEqual([undefined, first]);
    writeFileSync(skill, "Count them once.\n");
    expect(await run()).toEqual([undefined, first, first]);
    expect(await run()).toEqual([undefined, first, first]);
  } finally {
    watching?.close();
    await engine.stop();
  }
});
