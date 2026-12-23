import { describe, expect, it } from "vitest";
import { taskLabel } from "../src/task-actions.ts";

describe("the rail's task actions", () => {
  it("names a task with one trimmed line, and refuses an empty or overlong name", () => {
    expect(taskLabel("  Weekly \n plan ")).toBe("Weekly plan");
    expect(() => taskLabel("   ")).toThrow("A task needs a name.");
    expect(() => taskLabel("x".repeat(513))).toThrow("at most 512");
  });
});
