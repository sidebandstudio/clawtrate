import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { recordAt, recordPath, testRecord } from "./helpers.ts";

it("#6513: a routine from 0.2.255 keeps its next time and can skip it and undo after restart", () => {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const at = Date.UTC(2026, 11, 28, 10);
  const hour = 3_600_000;
  const schedule = { kind: "every", ms: hour, anchor: at };
  const { receipt } = record.commit({
    id: randomUUID(),
    kind: "checkin.create",
    payload: { botId: "bot-1", name: "Garden", text: "Check the garden.", schedule },
    at,
  });
  expect(receipt.error).toBeNull();
  const checkInId = receipt.made[0]!;
  const before = record.view((state) => state.checkIn(checkInId)!);
  expect(before.nextRunAt).toBe(at + hour);
  record.close();

  const old = new DatabaseSync(path);
  recordAt(old, 128);
  expect(old.prepare("SELECT * FROM check_ins").get()).not.toHaveProperty("skip_at");
  old.close();

  const upgraded = testRecord(path, { newId: randomUUID });
  expect(upgraded.view((state) => state.checkIn(checkInId))).toEqual(before);
  const slot = at + hour;
  const skipped = upgraded.commit({
    id: randomUUID(),
    kind: "checkin.skip",
    payload: { checkInId, slot, ifChange: before.changeId, skip: true },
    at: at + 1,
  });
  expect(skipped.receipt.error).toBeNull();
  upgraded.close();

  const opened = testRecord(path, { newId: randomUUID });
  const read = () => opened.view((state) => state.checkIn(checkInId)!);
  expect(read()).toMatchObject({ skipAt: slot, nextRunAt: slot + hour, schedule });
  const undo = opened.commit({
    id: randomUUID(),
    kind: "checkin.skip",
    payload: { checkInId, slot, ifChange: read().changeId, skip: false },
    at: slot - 1,
  });
  expect(undo.receipt.error).toBeNull();
  expect(read()).toMatchObject({ nextRunAt: slot, schedule });
  expect(read()).not.toHaveProperty("skipAt");
});
