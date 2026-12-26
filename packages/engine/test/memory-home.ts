import {
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { ScriptedAgent } from "@clawtrate/agents";
import { expect, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createBot } from "../src/bots/index.ts";
import { startEngine } from "../src/index.ts";
import { forget, remember } from "../src/memory/index.ts";
import { createTask, testRecord } from "./helpers.ts";
import { manualClock, owner, SECRET } from "./socket.ts";

export const ORIGINAL = "- Original.";

/** A chat with notes written outside the app, on a scripted engine we can restart. */
export async function notesHome(withArchive = false) {
  const home = realpathSync.native(tempDir("engine-notes-"));
  const botsRoot = join(home, "bots");
  mkdirSync(botsRoot);
  const record = testRecord(join(home, "record.sqlite"));
  const botId = "bot-1";
  createBot(botsRoot, { id: botId, name: "Bot", agent: "codex", permissions: "full", at: 0 });
  const taskId = createTask(record).receipt.made[0]!;
  if (withArchive) {
    const place = { record, botsRoot };
    const source = { by: "bot", botId, taskId, turnId: "turn-1" } as const;
    remember(place, botId, taskId, "task", "Old notes.", source, 1000);
    remember(place, botId, taskId, "bot", "Keep this.", source, 1000);
    forget(place, botId, taskId, "task", "Old notes.", source, 2000);
    forget(place, botId, taskId, "bot", "Keep this.", source, 2000);
  }
  record.close();

  const start = async (clock = manualClock()) => {
    const engine = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map([["codex", new ScriptedAgent({ turns: [] })]]),
      env: {},
      clock,
    });
    onTestFinished(() => engine.close());
    expect(engine.held).toBeUndefined();
    return engine;
  };
  const clock = manualClock();
  let engine = await start(clock);
  const peer = await owner(engine.port);
  const folder = join(botsRoot, botId);
  const tasks = join(folder, "memory", "tasks");
  mkdirSync(tasks, { recursive: true });
  const notes = join(tasks, `${taskId}.md`);
  writeFileSync(notes, ORIGINAL);
  return {
    botId,
    taskId,
    clock,
    peer,
    folder,
    notes,
    async deleteTask() {
      peer.send({ t: "command", id: "delete", kind: "task.delete", payload: { taskId } });
      expect(await peer.next()).toMatchObject({ t: "result", id: "delete", ok: true });
    },
    async restart(whileStopped?: () => void) {
      await engine.close();
      whileStopped?.();
      engine = await start();
    },
  };
}

/** Even the same file, length and modification time can belong to new text. */
export async function checkEditedNotes(
  hold: (path: string, remove: () => Promise<void>) => Promise<void>,
) {
  const { notes, deleteTask, restart } = await notesHome();
  const time = 1_700_000_000;
  utimesSync(notes, time, time);
  const { ino, size, mtimeNs } = statSync(notes, { bigint: true });
  await hold(notes, deleteTask);
  expect(readFileSync(notes, "utf8")).toBe(ORIGINAL);
  await restart(() => {
    writeFileSync(notes, "- Personal.");
    utimesSync(notes, time, time);
    expect(statSync(notes, { bigint: true })).toMatchObject({ ino, size, mtimeNs });
  });
  expect(readFileSync(notes, "utf8")).toBe("- Personal.");
}
