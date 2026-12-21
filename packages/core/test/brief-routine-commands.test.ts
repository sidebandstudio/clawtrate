// The two brief routine commands at the bridge: each taken only in its own shape, and a gateway,
// which keeps no briefs, answers each "not available" without asking its client anything.
import { describe, expect, it } from "vitest";
import { createBridgeSession, parseBridgeCommand, type BridgeCommand } from "../src/bridge.ts";
import type { ClawtrateClient } from "../src/client.ts";

const stamp = { gatewayId: "engine-1", target: 1 };
const schedule = {
  kind: "cron",
  expr: "30 7 * * 1-5",
  tz: "America/New_York",
  everyMs: null,
  at: null,
  name: null,
};
const input = {
  botId: "wren",
  name: "Morning brief",
  text: "Write my brief.",
  schedule,
  target: "other",
  reads: [{ kind: "overnight" }, { kind: "questions" }],
  deliver: { chat: true, phone: true },
};

describe("#3365: the brief routine commands as the bridge takes them", () => {
  it("#3365: keeps each in its own shape, leaving out anything else", () => {
    const given: [Record<string, unknown>, BridgeCommand][] = [
      [
        { type: "createBriefRoutine", input: { ...input, delivery: "announce" }, stamp, other: 1 },
        { type: "createBriefRoutine", input, stamp } as BridgeCommand,
      ],
      [
        { type: "updateBriefRoutine", id: "routine-1", edit: {}, stamp },
        { type: "updateBriefRoutine", id: "routine-1", edit: {}, stamp },
      ],
      [
        {
          type: "updateBriefRoutine",
          id: "routine-1",
          edit: { schedule, reads: [{ kind: "tasks" }], deliver: { chat: true, phone: false } },
          stamp,
        },
        {
          type: "updateBriefRoutine",
          id: "routine-1",
          edit: { schedule, reads: [{ kind: "tasks" }], deliver: { chat: true, phone: false } },
          stamp,
        } as BridgeCommand,
      ],
      [
        {
          type: "updateBriefRoutine",
          id: "routine-1",
          edit: { name: "Brief", text: "Go." },
          stamp,
        },
        {
          type: "updateBriefRoutine",
          id: "routine-1",
          edit: { name: "Brief", text: "Go." },
          stamp,
        },
      ],
    ];
    for (const [raw, parsed] of given) expect(parseBridgeCommand(raw)).toEqual(parsed);
  });

  it("#3365: refuses a brief routine command of another shape", () => {
    const create = (more: Record<string, unknown>) => ({
      type: "createBriefRoutine",
      input: { ...input, ...more },
      stamp,
    });
    const update = (edit: Record<string, unknown>) => ({
      type: "updateBriefRoutine",
      id: "routine-1",
      edit,
      stamp,
    });
    for (const raw of [
      create({ reads: [] }),
      create({ reads: [{ kind: "mail" }] }),
      create({ reads: [{ kind: "overnight" }, { kind: "overnight" }] }),
      create({ reads: [{ kind: "overnight", account: "a" }] }),
      create({ reads: undefined }),
      create({ deliver: { chat: false, phone: true } }),
      create({ deliver: { chat: true, phone: true, email: true } }),
      create({ deliver: { chat: true } }),
      create({ deliver: undefined }),
      create({ botId: "not a bot id" }),
      create({ target: "everywhere" }),
      { type: "createBriefRoutine", input },
      update({ botId: "otto" }),
      update({ purpose: null }),
      update({ reads: [] }),
      update({ deliver: { chat: true, phone: "yes" } }),
      update({ schedule: { kind: "soon" } }),
      { type: "updateBriefRoutine", edit: {}, stamp },
    ]) {
      expect(() => parseBridgeCommand(raw)).toThrow();
    }
  });

  it("#3558: keeps the chat a new brief routine names, and refuses one that is not an id", () => {
    expect(
      parseBridgeCommand({
        type: "createBriefRoutine",
        input: { ...input, taskId: "task-7" },
        stamp,
      }),
    ).toEqual({ type: "createBriefRoutine", input: { ...input, taskId: "task-7" }, stamp });
    expect(parseBridgeCommand({ type: "createBriefRoutine", input, stamp })).not.toHaveProperty(
      "input.taskId",
    );
    for (const taskId of ["", 7, null, {}, ["task-7"], "a\nb", "t".repeat(1025)]) {
      expect(() =>
        parseBridgeCommand({ type: "createBriefRoutine", input: { ...input, taskId }, stamp }),
      ).toThrow();
    }
    // An edit never names one.
    expect(() =>
      parseBridgeCommand({
        type: "updateBriefRoutine",
        id: "routine-1",
        edit: { taskId: "task-7" },
        stamp,
      }),
    ).toThrow();
  });

  it("#3365: are not available on a gateway, which is asked nothing", async () => {
    const asked: string[] = [];
    const client = new Proxy({} as ClawtrateClient, {
      get: (_, name) => {
        asked.push(String(name));
        return () => {};
      },
    });
    const session = createBridgeSession(client);
    for (const command of [
      parseBridgeCommand({ type: "createBriefRoutine", input, stamp }),
      parseBridgeCommand({ type: "updateBriefRoutine", id: "routine-1", edit: {}, stamp }),
    ]) {
      await expect(session.apply(command)).rejects.toMatchObject({ name: "NotAvailable" });
    }
    expect(asked.filter((name) => /routine/i.test(name))).toEqual([]);
  });
});
