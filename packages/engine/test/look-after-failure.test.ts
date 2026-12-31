// Which failed runs have their subscription's account looked at again (#7464): the app offers a way
// without a paid plan only by a look from after the failure.
import { randomUUID } from "node:crypto";
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createTurnRunner, Live } from "../src/index.ts";
import { createTask, sendMessage, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

/** The subscriptions looked at again after one run of `steps`, and what is said of its sign-in. */
async function lookedAt(steps: ScriptStep[]) {
  const record = testRecord(undefined, { newId: randomUUID });
  const looked: string[] = [];
  const ran: { id: string; refused: boolean }[] = [];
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
      ran: (id, { refused }) => void ran.push({ id, refused }),
    },
  });
  onTestFinished(() => runner.close());
  const worker = record.startWorker({ handlers: runner.handlers });
  const taskId = taskIdOf(createTask(record));
  sendMessage(record, taskId, "send-1");
  await worker.drain();
  expect(record.snapshot(taskId).turns[0]!.endedAt).not.toBeNull();
  return { looked, ran };
}

const fails = (kind: "not_signed_in" | "other" | "usage_limit" | "busy"): ScriptStep[] => [
  { type: "end", outcome: "failed", failure: { kind } },
];

it("#7464: a run that failed for its sign-in, or for a reason nobody knows, has its account looked at again", async () => {
  expect((await lookedAt(fails("not_signed_in"))).looked).toEqual(["codex"]);
  expect((await lookedAt(fails("other"))).looked).toEqual(["codex"]);
});

it("#7464: one that finished, or failed for a reason of its own, has not", async () => {
  expect((await lookedAt([{ type: "say", pieces: ["Hi."] }])).looked).toEqual([]);
  expect((await lookedAt(fails("usage_limit"))).looked).toEqual([]);
  expect((await lookedAt(fails("busy"))).looked).toEqual([]);
});

it("#8848: only a run refused for its sign-in, or answered, says anything of that sign-in", async () => {
  expect((await lookedAt(fails("not_signed_in"))).ran).toEqual([{ id: "codex", refused: true }]);
  expect((await lookedAt([{ type: "say", pieces: ["Hi."] }])).ran).toEqual([
    { id: "codex", refused: false },
  ]);
  expect((await lookedAt(fails("other"))).ran).toEqual([]);
});
