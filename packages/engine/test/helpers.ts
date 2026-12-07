import { join } from "node:path";
import { onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { openRecord, type EngineRecord, type RecordOptions } from "../src/index.ts";

/** A path for a new record in a folder this test owns. */
export const recordPath = (): string => join(tempDir("engine-"), "record.sqlite");

/** A record with counting ids, closed when the test ends. */
export function testRecord(path = recordPath(), options: RecordOptions = {}): EngineRecord {
  let next = 0;
  const record = openRecord(path, { newId: () => `id-${++next}`, ...options });
  onTestFinished(() => record.close());
  return record;
}

export const createTask = (record: EngineRecord, id = "create-1", at = 1000) =>
  record.commit({ id, kind: "task.create", payload: { botId: "bot-1", title: "Plan" }, at });

export const sendMessage = (record: EngineRecord, taskId: string, id: string, at = 2000) =>
  record.commit({ id, kind: "message.send", payload: { taskId, text: "Hello" }, at });

/** The created task's id, from the result of `createTask`. */
export const taskIdOf = (result: ReturnType<typeof createTask>): string => {
  const taskId = result.events[0]?.taskId;
  if (taskId == null) throw new Error("no task was created");
  return taskId;
};
