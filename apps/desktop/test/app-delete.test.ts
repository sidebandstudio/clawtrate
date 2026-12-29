import { gatewayStamp, initialState, type AppOp } from "@clawtrate/core";
import { expect, it } from "vitest";
import { appsCommand, appsScene } from "../src/fixture/apps.ts";

it("#7139: the fixture refuses a stale Delete and a Delete from another collection", async () => {
  let state = appsScene(
    "empty",
    {
      ...initialState,
      connection: {
        ...initialState.connection,
        status: "connected",
        gatewayId: "app-test",
        target: 1,
      },
    },
    Date.now(),
  );
  const write = (op: AppOp) =>
    appsCommand(
      {
        type: "writeApp",
        appId: "app-workouts",
        stamp: gatewayStamp(state.connection),
        writeId: "write",
        ops: [op],
      },
      () => state,
      (next) => {
        state = next;
      },
    );
  await write({ op: "add", id: "a", collection: "sets", values: { reps: 1 } });
  await write({ op: "update", id: "a", set: { reps: 2 }, was: { reps: 1 } });
  const del = { op: "remove", id: "a", collection: "sets", revision: 2 } as const;
  expect(await write({ ...del, revision: 1 })).toMatchObject({ outcome: "refused" });
  expect(await write({ ...del, collection: "notes" })).toMatchObject({ outcome: "refused" });
  expect(await write(del)).toMatchObject({ outcome: "taken" });
  await appsCommand(
    {
      type: "undoAppChange",
      appId: "app-workouts",
      stamp: gatewayStamp(state.connection),
      change: 3,
    },
    () => state,
    (next) => {
      state = next;
    },
  );
  expect(await write({ ...del, revision: 1 })).toMatchObject({ outcome: "refused" });
  await write({ op: "update", id: "a", set: { reps: 2 }, was: { reps: 2 } });
  expect(await write({ ...del, revision: 3 })).toMatchObject({ outcome: "taken" });
});
