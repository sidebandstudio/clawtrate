import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createBot } from "../src/bots/index.ts";
import { createFileStore } from "../src/tools/files.ts";
import { createTaskFiles } from "../src/turns/files.ts";
import { HANDOFF_MAX_CHARS } from "../src/turns/handoff.ts";
import { Live } from "../src/turns/live.ts";
import { retryEffectHandlers } from "../src/turns/retry.ts";
import { createTurnRunner } from "../src/turns/runner.ts";
import { MAX_ASKED_CHARS } from "../src/wire/frames.ts";
import { recordPath, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

it("#6522: a helper gets the whole brief once per attempt and keeps all ten files with long quoted names on retry", async () => {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      UPDATE bots SET name = 'Ada' WHERE id = 'bot-1';
      INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
      VALUES ('bo', 'Bo', 'null', 'codex', 'full', 0, 'ready', 'codex');
    `);
  } finally {
    db.close();
  }
  const root = tempDir("bots-");
  createBot(root, { id: "bo", name: "Bo", agent: "codex", permissions: "full", at: 0 });
  const home = tempDir("brief-");
  const store = createFileStore(home);
  const files = createTaskFiles(home, record, store, root);
  onTestFinished(() => files.close());
  const clock = manualClock();
  clock.advance(1000);
  const commit = (kind: string, payload: Record<string, unknown>) => {
    const result = record.commit({ id: randomUUID(), kind, payload, at: clock.now() });
    expect(result.receipt.status, result.receipt.error ?? kind).toBe("accepted");
    return result;
  };

  const teamId = commit("botTeam.create", {
    name: "Travel",
    leadBotId: "bot-1",
    route: "lead",
    members: ["bot-1", "bo"].map((botId) => ({ botId, role: "" })),
  }).receipt.made[0]!;
  const taskId = commit("botTeam.chat", { teamId }).receipt.made[0]!;
  commit("message.send", { taskId, text: "Only for the lead" });
  const turnId = record.snapshot(taskId).turns[0]!.id;
  commit("turn.begin", { turnId, subscriptionId: "codex" });
  const tail = " Include parking.";
  const text = "Plan the trip.".padEnd(MAX_ASKED_CHARS - tail.length, "x") + tail;
  const bytes = Buffer.from("Timetable");
  const hash = store.hold(bytes);
  // Their quoted names alone take almost 4,000 characters in the handoff.
  const names = Array.from({ length: 10 }, (_, i) => `${i}${'"'.repeat(195)}.txt`);
  const placed = names.map((name) => name.replaceAll('"', "_"));
  const helper = taskIdOf(
    commit("task.start", {
      botId: "bo",
      text,
      startedBy: { botId: "bot-1", taskId, turnId, tool: "message_bot" },
      files: names.map((name) => ({ name, type: "text/plain", size: bytes.length, hash })),
    }),
  );
  store.release(hash);
  commit("turn.end", { turnId, status: "finished" });

  const resetsAt = new Date(clock.now() + 60_000).toISOString();
  const failure = { kind: "usage_limit", resetsAt } as const;
  const turns: ScriptStep[][] = [[{ type: "end", outcome: "failed", failure }], []];
  const agent = new ScriptedAgent({ turns });
  const runner = createTurnRunner({
    record,
    files,
    agents: new Map([["codex", agent]]),
    resolveBot: async (id) => ({ agent: "codex", folder: join(root, id), instructions: "" }),
    live: new Live(),
    clock,
  });
  onTestFinished(() => runner.close());
  const worker = record.startWorker({
    handlers: { ...runner.handlers, ...retryEffectHandlers(record) },
    now: clock.now,
  });
  await worker.drain();
  const first = record.snapshot(helper).turns[0]!;
  expect(first.failureKind).toBe("usage-limit");
  commit("turn.retry.schedule", { turnId: first.id });
  // A fresh session starts its script at the first turn again.
  turns[0] = [];
  clock.advance(60_000);
  await worker.drain();

  const attempts = record.snapshot(helper).turns;
  expect(attempts.map((turn) => turn.status)).toEqual(["failed", "finished"]);
  expect(attempts[1]!.retryOf).toBe(first.id);
  expect(agent.started.map((turn) => turn.turnId)).toEqual(attempts.map((turn) => turn.id));
  expect(agent.prompts).toHaveLength(2);
  for (const prompt of agent.prompts) {
    expect(prompt).toContain("The bot Ada started this task");
    expect(prompt).not.toContain("Only for the lead");
    expect(prompt.split("Plan the trip.")).toHaveLength(2);
    expect(prompt.split(text)).toHaveLength(2);
  }
  const received = join(root, "bo", "received");
  expect(readdirSync(received).sort()).toEqual(placed);
  for (const name of placed) expect(readFileSync(join(received, name))).toEqual(bytes);
  for (const turn of agent.started) {
    expect(turn.context!.length).toBeLessThanOrEqual(HANDOFF_MAX_CHARS);
    expect(turn.files).toMatchObject(
      names.map((name, i) => ({ name, path: join(received, placed[i]!), fromBot: true })),
    );
  }
});
