import type { Task } from "@clawtrate/core";
import { afterEach, expect, it, vi } from "vitest";
import { railTaskTitles } from "../../../packages/ui/src/rail-task-title.ts";

vi.mock("expo-crypto", () => ({ getRandomValues: vi.fn(), randomUUID: vi.fn() }));

const { toSorted } = Array.prototype;
afterEach(() => {
  Object.defineProperty(Array.prototype, "toSorted", {
    configurable: true,
    writable: true,
    value: toSorted,
  });
});

it("#8175: Home names a team chat on an engine without toSorted, as Hermes is", async () => {
  Reflect.deleteProperty(Array.prototype, "toSorted");
  const chat = (key: string, botIds: string[]) =>
    ({
      key,
      title: "",
      teamChat: { teamId: "garden", route: "open", botIds },
    }) as unknown as Task;
  const tasks = [chat("one", ["fern", "ash", "sage"]), chat("two", ["fern", "ash"])];
  const bots = ["fern", "ash", "sage"].map((id) => ({ id, name: id })) as never;
  const title = () => railTaskTitles(tasks, bots, undefined)(tasks[0]!);
  expect(title).toThrow(TypeError);
  await import("../src/polyfills.ts");
  expect(title()).toBe("fern, sage and ash");
  const given = [3, 1, 2];
  expect([given.toSorted(), given.toSorted((a, b) => b - a), given]).toEqual([
    [1, 2, 3],
    [3, 2, 1],
    [3, 1, 2],
  ]);
  // A loop over an array's keys must not meet it.
  expect(Object.keys(Array.prototype)).toEqual([]);
});
