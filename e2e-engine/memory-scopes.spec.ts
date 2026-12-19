// A bot saves something about the person to their profile with the engine's `remember`. Each other
// bot that uses the profile is given it at the start of its next turn, one the person turned it off
// for is not, and the app lists it with the bot and task that saved it and removes it. No page: a
// viewer of the web host sends what a screen sends, on an engine of this file's own whose scripted
// agents keep what each session was opened with (recording-engine.ts).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { MemoryEntry } from "../packages/core/src/index.ts";
import { startRecordingEngine, type RecordingEngine } from "./recording-engine.ts";
import { seedBot } from "./seed.ts";
import { openMain, openViewer, sendFrom, stampOf, type Viewer } from "./viewer.ts";

const FACT = "I accepted an internship.";

let own: RecordingEngine;
let viewer: Viewer;
let planner: string;
let plannerTask: string;
let tutor: string;
let tutorTask: string;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  own = await startRecordingEngine();
  viewer = await openViewer(own.url);
});

test.afterAll(async () => {
  viewer?.close();
  await own?.stop();
});

const memoryOf = async (botId: string) =>
  (await viewer.call<{ items: MemoryEntry[] }>({ type: "listMemoryItems", botId })).items;

/** What each session opened after `text` is sent in the task `key` was given, together. */
async function openedWith(key: string, text: string): Promise<string> {
  const before = own.instructions.length;
  await sendFrom(viewer, key, text);
  await expect.poll(() => own.instructions.length).toBeGreaterThan(before);
  return own.instructions.slice(before).join("\n");
}

test("#3546: a bot saves something about the person, and each bot that uses their profile has it at its next turn", async () => {
  planner = await seedBot(own.url, "Planner");
  tutor = await seedBot(own.url, "Tutor");
  const scout = await seedBot(own.url, "Scout");
  await viewer.call({ type: "setBotUsesProfile", botId: scout, on: false, stamp: stampOf(viewer) });
  await expect
    .poll(() => viewer.state().bots.find((bot) => bot.id === scout)?.usesProfile)
    .toBe(false);

  plannerTask = await openMain(viewer, planner);
  await sendFrom(viewer, plannerTask, `remember about me: ${FACT}`);
  await expect
    .poll(async () => (await memoryOf(tutor)).some((item) => item.text === FACT))
    .toBe(true);

  tutorTask = await openMain(viewer, tutor);
  const given = await openedWith(tutorTask, "What should I plan for this summer?");
  expect(given).toContain("From the person's profile");
  expect(given).toContain(FACT);

  const scoutTask = await openMain(viewer, scout);
  expect(await openedWith(scoutTask, "What should I plan for this summer?")).not.toContain(FACT);
});

test("#3546: the app lists who saved a memory and when, and a removal is gone from the next turn", async () => {
  const saved = (await memoryOf(tutor)).find((item) => item.text === FACT);
  expect(saved).toMatchObject({
    scope: "personal",
    source: { by: "bot", botId: planner, taskId: plannerTask },
  });
  expect(saved!.updatedAt).toBeGreaterThan(Date.now() - 10 * 60_000);
  expect(saved!.updatedAt).toBeLessThanOrEqual(Date.now());

  await viewer.call({
    type: "changeMemoryItem",
    botId: tutor,
    id: saved!.id,
    text: null,
    stamp: stampOf(viewer),
  });
  expect((await memoryOf(tutor)).some((item) => item.text === FACT)).toBe(false);
  expect(await openedWith(tutorTask, "And for the autumn?")).not.toContain(FACT);
});

test("#3563: a bot forgets something, which moves to the archive and out of its next turn, and Undo puts it back", async () => {
  const fact = "I run on Fridays.";
  const listed = async () => (await memoryOf(planner)).find((item) => item.text === fact);
  await sendFrom(viewer, plannerTask, `remember about me: ${fact}`);
  await expect.poll(listed).toBeDefined();
  const saved = await listed();

  await sendFrom(viewer, plannerTask, `forget about me: ${fact}`);
  await expect.poll(listed).toBeUndefined();
  const archive = () => readFileSync(join(own.home, "profile", "archive.md"), "utf8");
  expect(archive()).toContain(`- ${fact} <!-- archived `);
  expect(await openedWith(plannerTask, "What's on this week?")).not.toContain(fact);

  // Undo names the forget call's turn and its row's title, as the app's row has them.
  const runs = viewer.state().transcripts[plannerTask]?.runs ?? [];
  const run = runs.find((each) => each.steps.some((step) => step.engineTool === "forget"));
  const step = run?.steps.find((each) => each.engineTool === "forget");
  expect(step?.engineTitle).toBe(fact);
  const undo = () =>
    viewer.call({
      type: "undoForgottenMemory",
      botId: planner,
      turnId: run!.id,
      text: step!.engineTitle,
      stamp: stampOf(viewer),
    });
  await undo();
  expect(await listed()).toEqual(saved);
  expect(archive()).not.toContain(fact);
  expect(await openedWith(plannerTask, "And next week?")).toContain(fact);
  await expect(undo()).rejects.toThrow("That memory is no longer in the archive.");
});
