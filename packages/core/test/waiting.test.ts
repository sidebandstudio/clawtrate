import { describe, expect, it } from "vitest";
import { groupTasks } from "../src/mapping.ts";

describe("which tasks wait for the person", () => {
  it("F-057: a row maps the gateway's stopped and queued runs to their own states, and pinned tasks come first", () => {
    const grouped = groupTasks([
      { key: "agent:otto:a", updatedAt: 5, status: "interrupted" },
      { key: "agent:otto:b", updatedAt: 4, status: "killed" },
      { key: "agent:otto:c", updatedAt: 3, status: "queued" },
      { key: "agent:otto:d", updatedAt: 2, status: "queued", hasActiveRun: true },
      { key: "agent:otto:e", updatedAt: 1, status: "timeout" },
      { key: "agent:otto:f", updatedAt: 0, pinned: true },
    ]);
    expect(grouped.otto!.map((task) => [task.key.slice(11), task.status])).toEqual([
      ["f", "idle"],
      ["a", "stopped"],
      ["b", "stopped"],
      ["c", "queued"],
      ["d", "running"],
      ["e", "failed"],
    ]);
    expect(grouped.otto![0]!.pinned).toBe(true);
  });

  it("F-054 F-424: a task with no name is Main for the bot's main key, New task for one made empty", () => {
    const grouped = groupTasks([
      { key: "agent:otto:main" },
      { key: "agent:otto:dashboard:2cc23cbf-30e2-4416-837a-56d92c983588" },
      { key: "agent:otto:dashboard:abc", label: "Named" },
    ]);
    expect(grouped.otto!.map((task) => task.title).sort()).toEqual(["Main", "Named", "New task"]);
    // The main session is marked, from the row's own word when it gives one.
    expect(grouped.otto!.filter((task) => task.isMain).map((task) => task.key)).toEqual([
      "agent:otto:main",
    ]);
    expect(
      groupTasks([{ key: "agent:otto:main", isMain: false }]).otto![0]!.isMain,
    ).toBeUndefined();
  });
});
