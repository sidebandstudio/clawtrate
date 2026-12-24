// What iPhone says of its access and whose unread a task shows, apart from a connection: the access
// line's words (`presentation/access.ts`), and the unread that is the gateway's while the
// connection writes and the phone's own reads otherwise (`lists.ts`). Opening a task reads it on
// the engine in engine-task-read.test.ts.

import {
  initialConnectionState,
  initialState,
  INTERACTIVE_SCOPES,
  READ_SCOPES,
  type ClawtrateState,
  type ConnectionState,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { homeModel, unreadSeenOnPhone } from "../src/lists.ts";
import { accessWords, phoneAccess } from "../src/presentation/access.ts";

const PROTECTED = "wss://gateway.example";
const INTERACTIVE = [...INTERACTIVE_SCOPES];

describe("the access line's states", () => {
  const at = (change: Partial<ConnectionState> = {}): ConnectionState => ({
    ...initialConnectionState,
    status: "connected",
    paired: true,
    scopes: [...READ_SCOPES],
    gatewayRequestedScopes: [...READ_SCOPES],
    ...change,
  });

  it("reads without write: Read-only.", () => {
    expect(phoneAccess(at())).toBe("reads");
    expect(accessWords(at(), "Otto")).toEqual({
      lead: "Read-only.",
      rest: " You can follow Otto's work here.",
      action: "Request access",
    });
    // Asking needs the gateway: offline, the line only explains.
    expect(accessWords(at({ status: "reconnecting" }), "Otto")?.action).toBeNull();
  });

  it("writes once the connection holds write, offline too while it means to hold it", () => {
    const writes = { scopes: INTERACTIVE, gatewayRequestedScopes: INTERACTIVE, canOperate: true };
    expect(phoneAccess(at(writes))).toBe("writes");
    expect(phoneAccess(at({ ...writes, status: "reconnecting", canOperate: false }))).toBe(
      "writes",
    );
  });
});

describe("unread on iPhone", () => {
  const otto = {
    id: "otto",
    name: "Otto",
    emoji: null,
    avatarUrl: null,
    theme: null,
    model: null,
    isDefault: true,
  };
  const task = {
    key: "agent:otto:main",
    botId: "otto",
    sessionId: null,
    title: "main",
    preview: null,
    updatedAt: 10,
    status: "idle" as const,
    unread: true,
  };
  const state = (scopes: string[]): ClawtrateState => ({
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      gatewayUrl: PROTECTED,
      scopes,
      gatewayRequestedScopes: scopes,
      canOperate: scopes.includes("operator.write"),
    },
    discovery: { status: "ready", error: null, detail: null, partial: false, tasksRead: null },
    bots: [otto],
    tasksByBot: { otto: [task] },
  });
  // The phone has read the task as it now is.
  const seen = { [task.key]: 10 };

  it("is the gateway's while the connection writes: a task it marks unread shows so, whatever the phone read", () => {
    const writes = state(INTERACTIVE);
    expect(unreadSeenOnPhone(writes, seen)).toEqual({});
    expect(homeModel(writes, seen, 20).rows[0]!.unread).toBe(true);
  });

  it("is the phone's own reads while it reads, which the gateway never hears", () => {
    const reads = state([...READ_SCOPES]);
    expect(unreadSeenOnPhone(reads, seen)).toBe(seen);
    expect(homeModel(reads, seen, 20).rows[0]!.unread).toBe(false);
  });

  it("is the phone's own reads offline too, whatever it means to hold: the gateway's count only as granted", () => {
    const offline = state(INTERACTIVE);
    offline.connection = { ...offline.connection, status: "reconnecting", canOperate: false };
    expect(unreadSeenOnPhone(offline, seen)).toBe(seen);
  });
});
