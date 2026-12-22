import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { openTestRecord, recordPath, testRecord } from "./helpers.ts";

it("#2761: fresh test records reuse the schema but keep separate identities and data", () => {
  const path = recordPath();
  const first = testRecord(path);
  const id = first.engineId;
  first.rememberPort(4567);
  first.close();

  const exec = vi.spyOn(DatabaseSync.prototype, "exec");
  try {
    const next = testRecord();
    expect(next.engineId).toBeTruthy();
    expect(next.engineId).not.toBe(id);
    expect(next.rememberedPort()).toBeUndefined();
    expect(exec.mock.calls.some(([sql]) => /\bALTER TABLE\b/i.test(sql))).toBe(false);
  } finally {
    exec.mockRestore();
  }

  const reopened = testRecord(path);
  expect(reopened.engineId).toBe(id);
  expect(reopened.rememberedPort()).toBe(4567);
});

it("#2761: an import starts with no bots and reopens its own record", () => {
  testRecord();
  const path = recordPath();
  const record = openTestRecord(path);
  expect(record.shell().bots).toEqual([]);
  record.rememberPort(4567);
  record.close();
  expect(openTestRecord(path).rememberedPort()).toBe(4567);
  expect(openTestRecord(recordPath()).rememberedPort()).toBeUndefined();
});
