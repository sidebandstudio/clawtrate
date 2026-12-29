// Which failed runs have their subscription's account looked at again (#7464): the app offers a way
// without a paid plan only by a look from after the failure.
import { randomUUID } from "node:crypto";
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createTurnRunner, Live } from "../src/index.ts";
import { createTask, sendMessage, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

/** The subscriptions looked at again after one run of `steps`. */
async function lookedAt(steps: ScriptStep[]) {
  const record = testRecord(undefined, { newId: randomUUID });
  const looked: string[] = [];
  const runner = createTurnRunner({
    record,
    agents: new Map([["codex", new ScriptedAgent({ turns: [steps] })]]),
    resolveBot: async () => ({
      ...{ folder: tempDir("bot-"), agent: "codex", subscription: "codex", fast: false },
      ...{ permissions: "full-access", instructions: "" },
    }),
    live: new Live(),
    clock: manualClock(),
    env: {},
    signIns: {
      isSignedIn: () => true,
      lookAt: async () => {},
      lookAtUnpaid: async (id) => void looked.push(id),
    },
  });
  onTestFinished(() => runner.close());
  const worker = record.startWorker({ handlers: runner.handlers });
  const taskId = taskIdOf(createTask(record));
  sendMessage(record, taskId, "send-1");
  await worker.drain();
  expect(record.snapshot(taskId).turns[0]!.endedAt).not.toBeNull();
  return looked;
}

const fails = (kind: "not_signed_in" | "other" | "usage_limit" | "busy"): ScriptStep[] => [
  { type: "end", outcome: "failed", failure: { kind } },
];

it("#7464: a run that failed for its sign-in, or for a reason nobody knows, has its account looked at again", async () => {
  expect(await lookedAt(fails("not_signed_in"))).toEqual(["codex"]);
  expect(await lookedAt(fails("other"))).toEqual(["codex"]);
});

it("#7464: one that finished, or failed for a reason of its own, has not", async () => {
  expect(await lookedAt([{ type: "say", pieces: ["Hi."] }])).toEqual([]);
  expect(await lookedAt(fails("usage_limit"))).toEqual([]);
  expect(await lookedAt(fails("busy"))).toEqual([]);
});
