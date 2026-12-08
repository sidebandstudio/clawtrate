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
