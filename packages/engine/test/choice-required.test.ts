// An offered agent that needs a model the person chose: simulated here by taking OpenCode as
// offered, which no build does yet. A write that would start a turn is refused until the bot has a
// model chosen for the subscription it runs on, or the task has its own; a choice made on another
// subscription is no choice here.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { EngineRecord, Payload } from "../src/index.ts";
import { CHOICE_NEEDED_LINE } from "../src/wire/frames.ts";
import type * as Frames from "../src/wire/frames.ts";
import { recordPath, testRecord } from "./helpers.ts";

vi.mock("../src/wire/frames.ts", async (actual) => {
  const real = await actual<typeof Frames>();
  return {
    ...real,
    isOffered: (value: unknown): boolean => value === "opencode" || real.isOffered(value),
  };
});

const commit = (record: EngineRecord, kind: string, payload: Payload) =>
  record.commit({ id: randomUUID(), kind, payload, at: 5000 });
const refusal = (result: ReturnType<typeof commit>) => result.receipt.error;
const madeId = (result: ReturnType<typeof commit>) => result.receipt.made[0] as string;

function record() {
  const path = recordPath();
  const made = testRecord(path, { newId: randomUUID });
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  db.prepare(
    `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
     VALUES ('oc', 'Otto', 'null', 'opencode', 'full', 1, 'ready', 'opencode')`,
  ).run();
  const taskId = madeId(commit(made, "task.create", { botId: "oc", title: "Plan" }));
  const choose = (model: string | null, under: string | null) =>
    db
      .prepare("UPDATE bots SET model = ?, model_subscription = ? WHERE id = 'oc'")
      .run(model, under);
  const send = () => commit(made, "message.send", { taskId, text: "Hello" });
  const create = () => commit(made, "task.create", { botId: "oc", title: "", text: "Hello" });
  return { record: made, db, taskId, choose, send, create };
}

describe("an agent that needs a chosen model", () => {
  it("is sent nothing with none chosen, or one chosen on another subscription", () => {
    const { choose, send, create } = record();
    expect(refusal(send())).toBe(CHOICE_NEEDED_LINE);
    expect(refusal(create())).toBe(CHOICE_NEEDED_LINE);
    choose("small", "elsewhere");
    expect(refusal(send())).toBe(CHOICE_NEEDED_LINE);
    expect(refusal(create())).toBe(CHOICE_NEEDED_LINE);
  });

  it("runs once a model is chosen for its subscription, or the task has its own", () => {
    const { db, taskId, choose, send, create } = record();
    db.prepare("UPDATE tasks SET model = 'large' WHERE id = ?").run(taskId);
    expect(refusal(send())).toBeNull();
    choose("small", "opencode");
    expect(refusal(create())).toBeNull();
  });
});
