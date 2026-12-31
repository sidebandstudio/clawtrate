// What refuses a press sent again once what it sets was changed since (#8480), on the record itself.
import { expect, it, onTestFinished } from "vitest";
import { CHANGED_ELSEWHERE } from "../src/changed-since.ts";
import { decodeClientFrame, EVENT_RETENTION_MS } from "../src/index.ts";
import { recordPath, taskIdOf, testRecord } from "./helpers.ts";

function chat() {
  const record = testRecord(recordPath());
  onTestFinished(() => record.close());
  const run = (id: string, kind: string, payload: Record<string, unknown>, since?: number) =>
    record.commit({ id, kind, payload, at: 1000, ...(since !== undefined && { since }) }).receipt;
  const taskId = taskIdOf(
    record.commit({ id: "make", kind: "task.create", payload: { botId: "bot-1" }, at: 1000 }),
  );
  const pin = (id: string, pinned: boolean, since?: number) =>
    run(id, "task.pin", { taskId, pinned }, since);
  const pinned = () => record.shell().tasks.find((task) => task.id === taskId)!.pinned;
  return { record, run, taskId, pin, pinned, end: () => record.shell().sequence };
}

it("#8480: a press the engine has already answers as it did, whatever changed since", () => {
  const { pin, pinned, end } = chat();
  const since = end();
  const first = pin("phone:1", true);
  pin("mac:1", false);
  expect(pin("phone:1", true, since)).toEqual(first);
  expect(pinned()).toBe(false);
});

it("#8480: an app from before says no `since`, and its press counts as it always did", () => {
  const { pin, pinned } = chat();
  pin("mac:1", true);
  pin("mac:2", false);
  expect(pin("phone:1", true).status).toBe("accepted");
  expect(pinned()).toBe(true);
});

it("#8480: a place the record can't answer for counts as changed since", () => {
  const { record, pin, pinned, end } = chat();
  const since = end();
  expect(pin("phone:1", true, since + 1)).toMatchObject({
    ...{ status: "refused", error: CHANGED_ELSEWHERE },
  });
  pin("mac:1", true);
  pin("mac:2", false);
  const later = end();
  expect(record.prune(1000 + EVENT_RETENTION_MS + 1)).toBeGreaterThan(0);
  expect(pin("phone:2", true, since).error).toBe(CHANGED_ELSEWHERE);
  expect(pinned()).toBe(false);
  expect(pin("phone:3", true, later).status).toBe("accepted");
});

it("#8480: only a command takes `since`, and only a place in the record", () => {
  const decoded = (frame: Record<string, unknown>) => () =>
    decodeClientFrame(JSON.stringify({ id: "1", kind: "task.pin", payload: {}, ...frame }));
  expect(decoded({ t: "command", since: 3 })()).toMatchObject({ t: "command", since: 3 });
  for (const since of [-1, 1.5, "3", null])
    expect(decoded({ t: "command", since }), `${since}`).toThrow("Bad since.");
  expect(decoded({ t: "call", since: 3 })).toThrow("missing or extra fields");
});
