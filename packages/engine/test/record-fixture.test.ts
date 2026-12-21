import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { recordPath, testRecord } from "./helpers.ts";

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
