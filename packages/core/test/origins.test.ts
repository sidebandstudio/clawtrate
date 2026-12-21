// Sessions another tool opened with a bot (F-563): told apart by what the gateway records on
// the row (`origins.ts`), and kept out of the task list, its preview, unread, order, search and
// the Archived group unless "Show sessions from other tools" is on. The row shapes are the ones
// OpenClaw 2026.10.6 reported on a development gateway (docs/research/session-origins.md).

import { describe, expect, it } from "vitest";
import { parseBridgeCommand } from "../src/bridge.ts";
import { groupTasks, mapSessionRow } from "../src/mapping.ts";
import { isOtherToolSession } from "../src/origins.ts";
import { listArchived, type TaskActionContext } from "../src/task-actions.ts";

const OWNER = { type: "human", id: "gateway-owner" };
/** A task made in Clawtrate: `sessions.create` with no key, by an operator. */
const CLAWTRATE = "agent:pip:dashboard:ac860166-3144-4c7f-8eb0-b6ad6caeca92";
/** An API client's session through the gateway's HTTP API, with a `user`: no `createdVia`. */
const API = "agent:pip:openai-user:probe-client";
/** A scheduled routine's custom session (`sessionTarget: "session:nightly-sync"`). */
const SCHEDULED = "agent:pip:nightly-sync";
const MAIN = "agent:pip:main";
/** A row with no provenance and no class of another surface: not placed, so listed. */
const LEGACY = "agent:pip:notes";

const rows = () => [
  {
    key: API,
    agentId: "pip",
    classification: "custom",
    lastMessagePreview: "Here is a plain reply.",
    updatedAt: 500,
    unread: true,
  },
  {
    key: SCHEDULED,
    agentId: "pip",
    createdVia: "cron",
    createdActor: { type: "system" },
    classification: "custom",
    lastMessagePreview: "Nightly sync done.",
    updatedAt: 400,
    unread: true,
  },
  {
    key: CLAWTRATE,
    agentId: "pip",
    createdVia: "operator",
    createdActor: OWNER,
    classification: "dashboard",
    label: "Trail plan",
    lastMessagePreview: "The trail is open.",
    updatedAt: 300,
  },
  {
    key: LEGACY,
    agentId: "pip",
    classification: "custom",
    lastMessagePreview: "Notes",
    updatedAt: 200,
  },
  {
    key: MAIN,
    agentId: "pip",
    createdVia: "operator",
    classification: "main",
    isMain: true,
    updatedAt: 100,
  },
];

describe("F-563: which sessions another tool opened, from the row alone", () => {
  it("is another tool's when the gateway records a run, a routine, a plugin, a voice session or its own work", () => {
    for (const via of ["run", "cron", "plugin", "talk", "internal"]) {
      expect(isOtherToolSession({ key: "agent:pip:x", createdVia: via }), via).toBe(true);
    }
  });

  it("is the person's, the bot's or a channel's when the gateway records that, whatever the key", () => {
    for (const via of ["operator", "spawn", "channel"]) {
      expect(
        isOtherToolSession({
          key: "agent:pip:openai-user:x",
          createdVia: via,
          classification: "explicit",
        }),
        via,
      ).toBe(false);
    }
  });

  it("reads the gateway's route class or an HTTP API key only when no provenance is recorded", () => {
    for (const classification of [
      "explicit",
      "tui",
      "hook",
      "node",
      "harness",
      "voice",
      "dreaming",
      "system",
      "heartbeat",
      "acp",
      "cron",
    ]) {
      expect(isOtherToolSession({ key: "agent:pip:x", classification }), classification).toBe(true);
    }
    for (const key of [
      "agent:pip:openai-user:client-1",
      "agent:pip:openai:5f1c6a0e-0000-4000-8000-000000000000",
      "agent:pip:openresponses-user:c",
      "agent:pip:openresponses:5f1c",
    ]) {
      expect(isOtherToolSession({ key }), key).toBe(true);
    }
    expect(isOtherToolSession({ sessionKey: "agent:pip:openai-user:c" })).toBe(true);
    // A blank key gives way to the session key, as the list reads a row's key.
    const blank = { key: " ", sessionKey: "agent:pip:openai-user:c", agentId: "pip" };
    expect(isOtherToolSession(blank)).toBe(true);
    expect(groupTasks([blank], {}).pip ?? []).toEqual([]);
  });

  it("never the bot's main session, nor a row Clawtrate can't place", () => {
    // A main session the gateway names main: what started its latest turn does not matter.
    expect(isOtherToolSession({ key: MAIN, classification: "main", createdVia: "cron" })).toBe(
      false,
    );
    expect(isOtherToolSession({ key: MAIN, createdVia: "run" })).toBe(false);
    expect(isOtherToolSession({ key: "agent:pip:x", isMain: true, createdVia: "run" })).toBe(false);
    for (const row of [
      { key: LEGACY, classification: "custom" },
      { key: "agent:pip:direct:u1", classification: "direct" },
      { key: CLAWTRATE, classification: "dashboard" },
      { key: "agent:pip:x", createdVia: "a-newer-kind" },
      { key: "agent:pip:openaiish:x" },
      { key: "agent:pip:notes:openai-user:x" },
      { key: "openai-user:x" },
      {},
    ]) {
      expect(isOtherToolSession(row), JSON.stringify(row)).toBe(false);
    }
  });

  it("marks the task, and groupTasks leaves it out unless asked", () => {
    expect(mapSessionRow(rows()[0]!)).toMatchObject({ key: API, otherTool: true });
    expect(mapSessionRow(rows()[2]!)).not.toHaveProperty("otherTool");
    const keys = (options: Parameters<typeof groupTasks>[1]) =>
      (groupTasks(rows(), options).pip ?? []).map((task) => task.key);
    expect(keys({})).toEqual([CLAWTRATE, LEGACY, MAIN]);
    expect(keys({ showOtherToolSessions: true })).toEqual([
      API,
      SCHEDULED,
      CLAWTRATE,
      LEGACY,
      MAIN,
    ]);
  });
});

describe("F-563: Show sessions from other tools", () => {
  it("F-563: the Archived group leaves other tools' sessions out unless they are shown", async () => {
    const archived = rows().map((row) => ({ ...row, archived: true, archivedAt: row.updatedAt }));
    const ctx = {
      request: () => Promise.resolve({ sessions: archived, hasMore: false }),
    } as unknown as TaskActionContext;
    const listed = async (showOtherToolSessions: boolean) =>
      (await listArchived(ctx, "pip", { showOtherToolSessions })).tasks.map((task) => task.key);
    expect(await listed(false)).not.toContain(API);
    expect(await listed(false)).not.toContain(SCHEDULED);
    expect(await listed(false)).toContain(CLAWTRATE);
    expect(await listed(true)).toEqual(expect.arrayContaining([API, SCHEDULED, CLAWTRATE]));
  });

  it("F-563: the bridge takes the setting only as true or false", () => {
    expect(parseBridgeCommand({ type: "setShowOtherToolSessions", on: true })).toEqual({
      type: "setShowOtherToolSessions",
      on: true,
    });
    expect(() => parseBridgeCommand({ type: "setShowOtherToolSessions", on: "yes" })).toThrow(
      "invalid other tools setting",
    );
  });
});
