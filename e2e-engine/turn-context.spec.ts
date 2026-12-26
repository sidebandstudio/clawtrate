// Preview context: a fact in each memory scope, previewed as a screen asks for it, then a turn.
// The session that turn opens is given exactly the previewed text. No page: a viewer of the web
// host sends what a screen sends, on an engine of this file's own whose scripted agents keep what
// each session was opened with (recording-engine.ts).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { TurnContext } from "../packages/core/src/index.ts";
import { startRecordingEngine, type RecordingEngine } from "./recording-engine.ts";
import { seedBot } from "./seed.ts";
import { openMain, openViewer, sendFrom, type Viewer } from "./viewer.ts";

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

test("#3561: the agent gets exactly the previewed start text, each memory scope in it", async () => {
  const botId = await seedBot(own.url, "Planner");
  const key = await openMain(viewer, botId);
  // A first turn names the main task, which a preview can't know before it.
  const first = own.instructions.length;
  await sendFrom(viewer, key, "Hello");
  await expect.poll(() => own.instructions.length).toBeGreaterThan(first);

  const preview = () => viewer.call<TurnContext>({ type: "readTurnContext", botId });
  const { taskId } = await preview();
  const folder = join(own.home, "bots", botId);
  mkdirSync(join(own.home, "profile"), { recursive: true });
  writeFileSync(join(own.home, "profile", "USER.md"), "- Accepted an internship.\n");
  writeFileSync(join(folder, "USER.md"), "- Prefers mornings.\n");
  writeFileSync(join(folder, "MEMORY.md"), "- Keeps a weekly plan.\n");
  mkdirSync(join(folder, "memory", "tasks"), { recursive: true });
  writeFileSync(join(folder, "memory", "tasks", `${taskId}.md`), "- Draft the cover letter.\n");

  const context = await preview();
  const memory = context.parts.filter((part) => part.kind === "memory");
  expect(memory.map((part) => [part.scope, part.file])).toEqual([
    ["personal", "USER.md"],
    ["bot", "USER.md"],
    ["bot", "MEMORY.md"],
    ["task", `memory/tasks/${taskId}.md`],
  ]);
  // It asks before changes, so its program loads nothing of the folder itself.
  expect(context.loads).toEqual([]);

  // Its memory changed, so the next turn opens a new session with it.
  const before = own.instructions.length;
  await sendFrom(viewer, key, "What should I plan this week?");
  await expect.poll(() => own.instructions.length).toBeGreaterThan(before);
  expect(own.instructions.at(-1)).toBe(context.parts.map((part) => part.text).join(""));
});

test("#3650: a new bot's main task previews with a placeholder for its name, then the agent gets it with the name", async () => {
  const botId = await seedBot(own.url, "Gardener");
  const key = await openMain(viewer, botId);
  const context = await viewer.call<TurnContext>({ type: "readTurnContext", botId });
  expect(context.placeholder).toBe("[task name]");
  const text = context.parts.map((part) => part.text).join("");
  expect(text).toContain('This task is "[task name]"');

  // Its first message names it, and the session it opens is told that name in the placeholder's place.
  const before = own.instructions.length;
  await sendFrom(viewer, key, "Water the tomatoes");
  await expect.poll(() => own.instructions.length).toBeGreaterThan(before);
  expect(own.instructions.at(-1)).toBe(text.replace('"[task name]"', '"Water the tomatoes"'));
});
