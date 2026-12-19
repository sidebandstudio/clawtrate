// A bot saves something about the person to their profile with the engine's `remember`. Each other
// bot that uses the profile is given it at the start of its next turn, one the person turned it off
// for is not, and the app lists it with the bot and task that saved it and removes it. No page: a
// viewer of the web host sends what a screen sends, on an engine of this file's own whose scripted
// agents keep what each session was opened with (recording-engine.ts).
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
