import { existsSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { ScriptedAgent } from "@clawtrate/agents";
import { EngineRecord } from "../../src/record.ts";

/** The record announces events after commit. Read the rows in a fresh transaction on its
 * own connection. A second connection cannot read the record while the engine holds it. */
export function witnessReply(record: EngineRecord, base: string): void {
  const off = record.subscribe(({ kind, taskId }) => {
    if (kind !== "turn.ended" || taskId === null) return;
    off();
    const { task, turns, messages } = record.snapshot(taskId);
    const saved = {
      task: task && { id: task.id, botId: task.botId },
      turns: turns.map(({ id, taskId, messageId, status }) => ({ id, taskId, messageId, status })),
      messages: messages.map(({ id, taskId, turnId, role, status, text }) => ({
        id,
        taskId,
        turnId,
        role,
        status,
        text,
      })),
    };
    const file = join(base, "reply.json");
    writeFileSync(`${file}.tmp`, JSON.stringify(saved), { flag: "wx" });
    renameSync(`${file}.tmp`, file);
  });
}

/** Only the scripted test process needs the record. Observe it at worker startup, leaving
 * the worker, the service and their public interfaces unchanged. */
export async function startScripted<T>(
  base: string,
  start: (agents: Map<string, ScriptedAgent>) => Promise<T>,
): Promise<T> {
  const turn = [
    { type: "say", pieces: ["Working on it."] },
    { type: "pause", ms: 1 },
    { type: "say", pieces: ["Hello from the service."] },
  ] as const;
  const agent = new ScriptedAgent({
    turns: Array.from({ length: 8 }, () => turn),
    clock: {
      sleep: async () => {
        const release = join(base, "release");
        while (!existsSync(release)) await sleep(100);
        rmSync(release);
      },
    },
  });
  const startWorker = EngineRecord.prototype.startWorker;
  EngineRecord.prototype.startWorker = function (options) {
    witnessReply(this, base);
    return startWorker.call(this, options);
  };
  try {
    return await start(new Map([["codex", agent]]));
  } finally {
    EngineRecord.prototype.startWorker = startWorker;
  }
}
