// A task's name (#750, #1673): every task gets one. The gateway's frames here are each version's as
// a development gateway sent them (`sessions.title.prepare`'s answer, `sessions.patch {autoLabel}`'s
// `sessions.changed`), and OpenClaw 2026.12.1's own `agents.list`, `models.authStatus` and
// `config.get` answers for a bot on Codex with a ChatGPT sign-in, with made-up keys and names.

import { describe, expect, it } from "vitest";
import { parseBridgeCommand } from "../src/bridge.ts";
import { groupTasks } from "../src/mapping.ts";

const KEY = "agent:main:dashboard:3f2a9c1e-6b7d-4e8f-a0b1-c2d3e4f5a6b7";

/** `sessions.list` rows of a task the app named: OpenClaw 2026.10.6, then 2026.11.10. */
const NAMED_1006 = {
  key: KEY,
  sessionId: "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a",
  label: null,
  autoLabel: "Lisbon trip on a budget",
  displayName: "Four-day Lisbon trip",
  derivedTitle: null,
  updatedAt: 1_700_000_000_000,
};
const NAMED_1110 = { ...NAMED_1006, titlePending: false, derivedTitle: "Four-day Lisbon trip" };

const SESSION = NAMED_1006.sessionId;

describe("the task list", () => {
  it("shows a named task by its name, and a task named by someone by theirs", () => {
    const grouped = groupTasks([
      NAMED_1110,
      { ...NAMED_1006, key: `${KEY}-2`, label: "Our May trip" },
      { key: "agent:main:main" },
    ]);
    expect(grouped.main!.map((task) => task.title).sort()).toEqual([
      "Lisbon trip on a budget",
      "Main",
      "Our May trip",
    ]);
  });
});

describe("the press's command", () => {
  it("carries the session it was pressed on, and is refused without one", () => {
    const stamp = { gatewayId: "gateway-test", target: 1 };
    expect(
      parseBridgeCommand({ type: "regenerateTaskName", key: KEY, sessionId: SESSION, stamp }),
    ).toEqual({ type: "regenerateTaskName", key: KEY, sessionId: SESSION, stamp });
    for (const sessionId of [undefined, "", 42, null])
      expect(() =>
        parseBridgeCommand({ type: "regenerateTaskName", key: KEY, sessionId, stamp }),
      ).toThrow("invalid session");
  });
});
