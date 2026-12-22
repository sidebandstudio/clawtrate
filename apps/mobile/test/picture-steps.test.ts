import { expect, it, vi } from "vitest";
import { shoot, steps } from "../simulator/harness.ts";
import { capture, picturedSteps } from "../simulator/picture-steps.ts";

vi.mock("../simulator/harness.ts", () => ({ shoot: vi.fn(), steps: vi.fn() }));

function record(pictures: boolean) {
  const calls: unknown[] = [];
  vi.mocked(steps).mockImplementation(async (name, commands) => {
    calls.push([name, commands]);
    return "";
  });
  vi.mocked(shoot).mockImplementation(async (name, drawn) => {
    if (name) calls.push([name, drawn]);
    return pictures ? true : undefined;
  });
  return calls;
}

const home = { assertVisible: { id: "home" } };
const open = { tapOn: { id: "task" } };
const reply = { assertVisible: "Done" };
const read = () =>
  picturedSteps("read", [home, capture("home", "dark"), open, capture("task"), reply]);

it("#1479: an iPhone check without pictures starts one driver for all its commands", async () => {
  const calls = record(false);
  await read();
  expect(calls).toEqual([["read", [home, open, reply]]]);
});

it("#1479: requested iPhone pictures capture each screen before the next action", async () => {
  const calls = record(true);
  await read();
  expect(calls).toEqual([
    ["home", [home]],
    ["home", "dark"],
    ["task", [open]],
    ["task", undefined],
    ["read", [reply]],
  ]);
});

it("#1479: a failed iPhone command stops before its picture and later actions", async () => {
  const calls = record(true);
  vi.mocked(steps).mockRejectedValueOnce(new Error("Home did not open"));
  await expect(read()).rejects.toThrow("Home did not open");
  expect(calls).toEqual([]);
});
