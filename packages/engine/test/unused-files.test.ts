// The check for stored files nothing holds any more, at each start and after an upload.
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished, vi } from "vitest";
import { createFileStore, sweepUnused } from "../src/tools/files.ts";
import { createTask, recordPath, taskIdOf, testRecord } from "./helpers.ts";

it("#7257: the check for unused files reads the record once, however many files are kept", () => {
  const path = recordPath();
  const record = testRecord(path);
  onTestFinished(() => record.close());
  const taskId = taskIdOf(createTask(record));
  const store = createFileStore(dirname(path));
  const stored = (name: string) => {
    const hash = store.hold(Buffer.from(name));
    store.release(hash);
    return hash;
  };
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  const inChat = Array.from({ length: 20 }, (_, n) => stored(`chat ${n}`));
  for (const hash of inChat)
    db.prepare(
      `INSERT INTO files (id, task_id, name, type, size, hash, created_at)
       VALUES (?, ?, 'plums.txt', 'text/plain', 1, ?, 0)`,
    ).run(hash, taskId, hash);
  const inRoutine = stored("routine");
  db.prepare(
    `INSERT INTO check_in_files (id, check_in_id, ordinal, name, type, size, hash)
     VALUES ('one', 'morning', 0, 'plums.txt', 'text/plain', 1, ?)`,
  ).run(inRoutine);
  const unused = ["a", "b"].map(stored);
  // An upload under way: no chat holds it yet.
  const held = store.hold(Buffer.from("on its way"));

  const prepare = vi.spyOn(DatabaseSync.prototype, "prepare");
  const readers = vi.spyOn(record, "readers");
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  sweepUnused(record, store);
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(readers).not.toHaveBeenCalled();

  for (const hash of [...inChat, inRoutine, held]) expect(existsSync(store.path(hash))).toBe(true);
  for (const hash of unused) expect(existsSync(store.path(hash))).toBe(false);
});
