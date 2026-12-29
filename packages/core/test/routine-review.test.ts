import { assert, it } from "vitest";
import { parseBridgeCommand } from "../src/bridge.ts";

const stamp = { gatewayId: "engine", target: 1 };
const read = { type: "readRoutine", id: "daily" } as const;
const run = { type: "runRoutineNow", id: read.id, listedOn: 2, stamp } as const;
const runGuard = "abcdef01".repeat(8);

it("#6501: review needs a known machine and keeps only the requested routine", () => {
  const review = { ...read, review: true, stamp } as const;
  assert.deepEqual(parseBridgeCommand({ ...review, runGuard, text: "old" }), review);
  assert.deepEqual(parseBridgeCommand(read), read);
  assert.throws(() => parseBridgeCommand({ ...read, review: true }));
  assert.throws(() => parseBridgeCommand({ ...review, stamp: { ...stamp, gatewayId: null } }));
  assert.throws(() => parseBridgeCommand({ ...review, review: "true" }));
});

it("#6501: Run now carries the exact guard even past a weekly limit and rejects malformed guards", () => {
  assert.deepEqual(parseBridgeCommand(run), run);
  const reviewed = { ...run, runGuard };
  assert.deepEqual(parseBridgeCommand({ ...reviewed, pastWeekLimit: 1 }), reviewed);
  const override = { ...reviewed, pastWeekLimit: true } as const;
  assert.deepEqual(parseBridgeCommand(override), override);
  for (const bad of [
    undefined,
    null,
    true,
    1,
    {},
    [runGuard],
    "",
    runGuard.slice(1),
    runGuard + "\n",
    runGuard.toUpperCase(),
    "z".repeat(64),
  ])
    assert.throws(() => parseBridgeCommand({ ...override, runGuard: bad }));
});
