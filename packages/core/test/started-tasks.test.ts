// A task a bot started with the gateway's `sessions_spawn` (F-565): who started it, from which
// task, and which row is the bot's brief. The rows are the shapes OpenClaw 2026.10.6 returns on a
// development gateway for a visible spawn, a forked one, a hidden one and one under another bot,
// and at the end a visible spawn's as 2026.11.10 returns them.

import { describe, expect, it } from "vitest";
import { mapSessionRow } from "../src/mapping.ts";

const PARENT = "agent:pip:main";
const CHILD = "agent:pip:dashboard:0fcf7cc4-7434-467a-bae5-d830db7970f5";
const CREATED = 1_795_561_934_434;

/** The child's row in `sessions.list`, as the gateway lists a visible spawn. */
function spawnRow(extra: Record<string, unknown> = {}) {
  return {
    key: CHILD,
    agentId: "pip",
    createdVia: "spawn",
    createdActor: { type: "agent", id: "pip", identity: { type: "agent", id: "pip" } },
    owner: {
      actor: { type: "human", id: "gateway-owner" },
      assignedBy: { type: "agent", id: "pip" },
    },
    spawnedBy: PARENT,
    parentSessionKey: PARENT,
    controlOwnerSessionKey: PARENT,
    spawnDepth: 1,
    kind: "direct",
    classification: "direct",
    label: "Compare trail maps",
    createdAt: CREATED,
    updatedAt: CREATED + 1_200,
    status: "done",
    ...extra,
  };
}

describe("F-565: a task a bot started, from its session row", () => {
  it("F-565: names the task it came from and that task's bot", () => {
    const task = mapSessionRow(spawnRow());
    expect(task).toMatchObject({ key: CHILD, botId: "pip", title: "Compare trail maps" });
    expect(task!.startedBy).toEqual({ botId: "pip", fromKey: PARENT });
  });

  it("F-565: a task started under another bot is listed under that bot, started by the first", () => {
    const task = mapSessionRow(
      spawnRow({
        key: "agent:marlow:dashboard:2f1525c5-32ee-4c3b-bdd4-91210b11c68b",
        agentId: "marlow",
        label: "Review the route",
      }),
    );
    expect(task).toMatchObject({ botId: "marlow", title: "Review the route" });
    expect(task!.startedBy).toEqual({ botId: "pip", fromKey: PARENT });
  });

  it("F-565: without the task it came from, nobody is named", () => {
    // The gateway's spawnedBy is what names the starter; a creator alone does not.
    expect(mapSessionRow(spawnRow({ spawnedBy: undefined }))!.startedBy).toBeUndefined();
  });

  it("F-565: malformed fields name nobody", () => {
    const task = mapSessionRow(spawnRow({ spawnedBy: 42 }));
    expect(task).not.toBeNull();
    expect(task!.startedBy).toBeUndefined();
    expect(mapSessionRow(spawnRow({ spawnedBy: "" }))!.startedBy).toBeUndefined();
    expect(mapSessionRow(spawnRow({ spawnedBy: "not-a-session-key" }))!.startedBy).toBeUndefined();
    expect(mapSessionRow(spawnRow({ createdVia: ["spawn"] }))!.startedBy).toBeUndefined();
  });

  it("F-565: a task another client started is not marked, whatever it is called", () => {
    // Clawtrate's own New task, or any operator client's: created by the person.
    const made = mapSessionRow({
      key: "agent:pip:dashboard:8b0e4c4e-0000-4000-8000-000000000001",
      agentId: "pip",
      createdVia: "operator",
      createdActor: { type: "human", id: "gateway-owner" },
      label: "Compare trail maps",
    });
    expect(made).not.toBeNull();
    expect(made!.startedBy).toBeUndefined();
    // A bot's label that claims a starter is only a title.
    const claimed = mapSessionRow({
      key: "agent:pip:dashboard:8b0e4c4e-0000-4000-8000-000000000002",
      agentId: "pip",
      label: "Pip started this task from Main",
      spawnedBy: PARENT,
    });
    expect(claimed!.title).toBe("Pip started this task from Main");
    expect(claimed!.startedBy).toBeUndefined();
  });

  it("F-565: a hidden helper a bot started stays out of the task list", () => {
    expect(
      mapSessionRow(
        spawnRow({
          key: "agent:pip:subagent:8d3e3d95-316c-460d-88c6-63b295eed5ba",
          classification: "subagent",
          createdActor: { type: "agent", id: "pip" },
        }),
      ),
    ).toBeNull();
  });
});
