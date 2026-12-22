// Whether a bot can start tasks (#532): the gateway's `sessions_spawn`, as `tools.effective`
// reports it for one of the bot's tasks, kept beside that task's tool map.
import { describe, expect, it } from "vitest";
import { botStartTasks } from "../src/start-tasks.ts";

describe("whether a bot can start tasks", () => {
  it("goes by the bot's main conversation first, then its most recently read task", () => {
    const cannot = { can: false, reason: "Not included in tools.allow" };
    const can = { can: true, reason: null };
    expect(botStartTasks("pip", {})).toBeNull();
    expect(
      botStartTasks("pip", {
        "agent:pip:main": { startTasks: can, loadedAt: 1 },
        "agent:pip:deep": { startTasks: cannot, loadedAt: 9 },
      }),
    ).toEqual(can);
    expect(
      botStartTasks("pip", {
        "agent:pip:old": { startTasks: can, loadedAt: 1 },
        "agent:pip:new": { startTasks: cannot, loadedAt: 9 },
        "agent:pipe:main": { startTasks: can, loadedAt: 20 },
        "agent:marlow:main": { startTasks: can, loadedAt: 30 },
      }),
    ).toEqual(cannot);
  });
});
