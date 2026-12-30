import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { retryEffectHandlers } from "../src/turns/retry.ts";
import { recordPath, testRecord } from "./helpers.ts";

it("#8280: a message waiting for a plan's reset still goes after its write failed", async () => {
  const path = recordPath();
  let record = testRecord(path, { newId: randomUUID });
  const db = new DatabaseSync(path);
  onTestFinished(() => {
    db.close();
    record.close();
  });
  db.exec("UPDATE bots SET subscription = 'codex' WHERE id = 'bot-1'");
  const ok = (kind: string, payload: Record<string, unknown>) => {
    const from = { allowed: "owner", owner: true } as const;
    const result = record.commit({ id: randomUUID(), kind, payload, at: 1_000, from });
    expect(result.receipt.error).toBeNull();
    return result;
  };
  const taskId = String(ok("task.create", { botId: "bot-1" }).events[0]?.taskId);
  ok("message.send", { taskId, text: "Read the note" });
  const turnId = record.snapshot(taskId).turns[0]!.id;
  ok("turn.begin", { turnId, subscriptionId: "codex" });
  ok("turn.end", {
    turnId,
    status: "failed",
    failureKind: "usage-limit",
    failureMessage: "Used up.",
    resetsAt: 50_000,
  });
  ok("message.at-reset", { turnId, taskId });
  let clock = 50_001;
  const worker = () =>
    record.startWorker({
      handlers: { ...retryEffectHandlers(record), "turn.start": async () => undefined },
      now: () => clock,
      // Its next try stays ahead until the engine starts again.
      wait: () => new Promise(() => {}),
    });
  const sent = () => record.snapshot(taskId).messages.filter((each) => each.role === "person");

  db.exec(`CREATE TRIGGER refuse BEFORE INSERT ON events WHEN NEW.kind = 'turn.retry.queued'
    BEGIN SELECT RAISE(ABORT, 'write failed'); END`);
  const first = worker();
  await expect
    .poll(
      () => db.prepare("SELECT last_error FROM effects WHERE kind = 'message.at-reset'").get(),
      { interval: 1 },
    )
    .toMatchObject({ last_error: expect.stringContaining("write failed") });
  await first.stop();
  db.exec("DROP TRIGGER refuse");
  expect(sent()).toHaveLength(1);

  record.close();
  record = testRecord(path, { newId: randomUUID });
  clock += 60_000;
  const second = worker();
  await second.drain();
  await second.stop();
  expect(sent()).toHaveLength(2);
});
