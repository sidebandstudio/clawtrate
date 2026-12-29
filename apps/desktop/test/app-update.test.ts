import { gatewayStamp, initialState, type AppOp, type BridgeCommand } from "@clawtrate/core";
import { expect, it } from "vitest";
import { appsCommand, appsScene } from "../src/fixture/apps.ts";

it("#7317: the fixture keeps the whole app as it was on a wrong-list update", async () => {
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
  const call = (command: BridgeCommand) =>
    appsCommand(
      command,
      () => state,
      (next) => {
        state = next;
      },
    );
  const app = { appId: "app-workouts", stamp: gatewayStamp(state.connection) };
  const write = (...ops: AppOp[]) => call({ type: "writeApp", ...app, writeId: "w", ops });
  const read = () => call({ type: "readAppRecords", ...app });
  const add = { op: "add", id: "a", collection: "sets", values: { reps: 1 } } as const;
  await write(add);
  const before = await read();
  const edit = { op: "update", id: "a", set: { reps: 2 }, was: add.values } as const;
  expect(await write({ ...add, id: "b" }, { ...edit, collection: "other" })).toMatchObject({
    outcome: "refused",
  });
  expect(await read()).toEqual(before);
  expect(await write({ ...edit, collection: "sets" })).toEqual({ outcome: "taken" });
});
