import type { Task } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { botPreview, summarize } from "../src/presentation/summary.ts";

const task = (fields: Partial<Task>): Task =>
  ({
    key: "agent:otto:main",
    botId: "otto",
    sessionId: null,
    title: "Otto",
    preview: null,
    updatedAt: 1_000,
    status: "idle",
    unread: false,
    ...fields,
  }) as Task;

const line = (tasks: Task[], loading = false) =>
  botPreview(tasks, summarize(tasks, {}, null), loading);

describe("a bot's line two", () => {
  it("is empty, never the bot's name again, when nothing has been said in its main conversation", () => {
    expect(line([task({ isMain: true })])).toBe("");
    expect(line([task({ isMain: true })], true)).toBe("");
  });

  it("takes the newest other task's line while the main conversation is empty", () => {
    expect(
      line([
        task({ isMain: true, updatedAt: 3_000 }),
        task({
          key: "agent:otto:fix",
          title: "Fix the build",
          preview: "Fixed.",
          updatedAt: 2_000,
        }),
      ]),
    ).toBe("Fixed.");
  });

  it("still says why there is no line when the bot has no task at all", () => {
    expect(line([])).toBe("No tasks yet");
    expect(line([], true)).toBe("Loading tasks");
  });

  it("shows the main conversation's latest message once there is one", () => {
    expect(line([task({ isMain: true, preview: "The beds are watered." })])).toBe(
      "The beds are watered.",
    );
  });

  it("still names a task that has no message yet", () => {
    expect(line([task({ key: "agent:otto:fix", title: "Fix the build", updatedAt: 2_000 })])).toBe(
      "Fix the build",
    );
  });
});

it("#8895: a routine's run that failed before a later one went well doesn't mark its bot", () => {
  const run = (key: string, at: number, status: Task["status"]) =>
    task({ key, status, activityAt: null, routine: { id: "water", name: "Morning watering", at } });
  const failed = run("old", 10, "failed");
  const stateOf = (...tasks: Task[]) => summarize(tasks, {}, null).state;
  expect(stateOf(failed, run("new", 20, "done"))).toBeNull();
  expect(stateOf(failed, run("new", 20, "running"))).toBe("failed");
  expect(stateOf(failed, run("new", 20, "done"), task({ key: "own", status: "failed" }))).toBe(
    "failed",
  );
});
