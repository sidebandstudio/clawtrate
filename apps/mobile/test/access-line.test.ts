// What iPhone says of its access and whose unread a task shows, apart from a connection: the access
// line's words for each state of a request for more (`presentation/access.ts`), and the unread
// that is the gateway's while the connection writes and the phone's own reads otherwise
// (`lists.ts`). The requests themselves, through a gateway's client, are in access.test.ts; opening
// a task reads it on the engine in engine-task-read.test.ts.

import {
  ADMIN_SCOPES,
  initialConnectionState,
  initialState,
  INTERACTIVE_SCOPES,
  READ_SCOPES,
  UPGRADE_STOPPED,
  type ClawtrateState,
  type ConnectionState,
  type ScopeUpgradeStatus,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { homeModel, unreadSeenOnPhone } from "../src/lists.ts";
import {
  accessWords,
  phoneAccess,
  shownCommand,
  type PhoneAccess,
} from "../src/presentation/access.ts";

const PROTECTED = "wss://gateway.example";
const INTERACTIVE = [...INTERACTIVE_SCOPES];

describe("the access line's states", () => {
  const at = (
    status: ScopeUpgradeStatus,
    change: Partial<ConnectionState> = {},
  ): ConnectionState => ({
    ...initialConnectionState,
    status: "connected",
    paired: true,
    scopes: [...READ_SCOPES],
    requestedScopes: [...READ_SCOPES],
    upgrade: {
      status,
      scopes: INTERACTIVE,
      requestId: "up-1234567890",
      approveCommand: "openclaw devices approve up-1234567890",
      approveNote: null,
      error: status === "error" ? "The gateway didn't answer." : null,
    },
    ...change,
  });

  it.each<[ScopeUpgradeStatus, PhoneAccess, string, string | null]>([
    ["idle", "reads", "Read-only.", "Request access"],
    ["requesting", "asking", "Asking the gateway…", null],
    ["pending", "waiting", "Waiting for the gateway's owner.", null],
    ["approved", "approved", "Approved.", null],
    ["rejected", "refused", "The request was denied.", "Request again"],
    ["expired", "expired", "The request expired", "Request again"],
    ["error", "failed", "The request didn't go through.", "Try again"],
  ])("%s is %s: %s", (status, access, lead, action) => {
    const connection = at(status);
    expect(phoneAccess(connection)).toBe(access);
    expect(accessWords(connection, "Otto")).toMatchObject({ lead, action });
    // Asking needs the gateway: offline, the line only explains.
    expect(accessWords({ ...connection, status: "reconnecting" }, "Otto")?.action).toBeNull();
  });

  it("says a failure in fixed words, not the gateway's, and the approve command only while waiting", () => {
    expect(accessWords(at("error"))?.rest).toBe(" This device can still read.");
    // Ended by the connection's stop: fixed words, never the stop's reason. Admin's line is the
    // same; its test below reaches it through a client.
    const stopped = (error: string | null) => ({
      ...at("error").upgrade,
      requestId: null,
      approveCommand: null,
      error,
      stopped: true,
    });
    expect(
      accessWords(
        at("error", {
          status: "error",
          paired: false,
          upgrade: stopped("Pair this device again."),
        }),
      ),
    ).toEqual({ lead: UPGRADE_STOPPED, rest: " Pair this device again.", action: null });
    expect(accessWords(at("error", { status: "error", upgrade: stopped(null) }))).toEqual({
      lead: UPGRADE_STOPPED,
      rest: "",
      action: null,
    });
    expect(shownCommand(at("pending"), (text) => text)).toBe(
      "openclaw devices approve up-1234567890",
    );
    expect(shownCommand(at("rejected"), (text) => text)).toBeNull();
  });

  it("offline, a waiting request promises nothing and shows no command: it may be asked again", () => {
    const offline = at("pending", { status: "reconnecting" });
    expect(accessWords(offline)).toEqual({
      lead: "Waiting for the gateway's owner.",
      rest: " The owner approves this request on the gateway's machine.",
      action: null,
    });
    expect(shownCommand(offline, (text) => text)).toBeNull();
  });

  it("approved, says it connects again until the connection that asks for write is in; connected without write, says what was granted and offers Request again", () => {
    expect(phoneAccess(at("approved"))).toBe("approved");
    const less = at("approved", {
      requestedScopes: INTERACTIVE,
      scopes: ["operator.read", "operator.approvals"],
    });
    expect(phoneAccess(less)).toBe("granted-less");
    expect(accessWords(less, "Otto")).toEqual({
      lead: "OpenClaw granted reading and deciding approvals.",
      rest: " You can follow Otto's work here.",
      action: "Request again",
    });
  });

  it("F-034: an admin approval whose reconnect comes back without admin says what was granted and asks again", () => {
    const asked = { status: "approved" as const, scopes: [...ADMIN_SCOPES] };
    const waiting = at("approved", {
      scopes: INTERACTIVE,
      requestedScopes: INTERACTIVE,
      canWrite: true,
      upgrade: { ...at("approved").upgrade, ...asked },
    });
    expect(phoneAccess(waiting, "admin")).toBe("approved");
    const less = { ...waiting, requestedScopes: [...ADMIN_SCOPES] };
    expect(phoneAccess(less, "admin")).toBe("granted-less");
    expect(accessWords(less, undefined, "admin")).toEqual({
      lead: "OpenClaw granted reading, sending and stopping, deciding approvals and answering questions.",
      rest: " Creating a bot needs admin access.",
      action: "Request again",
    });
  });

  it("writes once the connection holds write, offline too while it means to hold it", () => {
    const writes = { scopes: INTERACTIVE, requestedScopes: INTERACTIVE, canWrite: true };
    expect(phoneAccess(at("idle", writes))).toBe("writes");
    expect(phoneAccess(at("idle", { ...writes, status: "reconnecting", canWrite: false }))).toBe(
      "writes",
    );
  });

  it("a first pairing granted less than sending asks for nothing more, says what it got, and that pairing again is the way on", () => {
    const connection = at("idle", { fullPairing: true });
    expect(phoneAccess(connection)).toBe("granted-less");
    expect(accessWords(connection, "Otto")).toEqual({
      lead: "OpenClaw granted reading only.",
      rest: " You can follow Otto's work here. To send from this device, pair it again.",
      action: null,
    });
    const more = at("idle", {
      fullPairing: true,
      scopes: ["operator.read", "operator.questions"],
    });
    expect(accessWords(more)?.lead).toBe("OpenClaw granted reading and answering questions.");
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
      requestedScopes: scopes,
      canWrite: scopes.includes("operator.write"),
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
    offline.connection = { ...offline.connection, status: "reconnecting", canWrite: false };
    expect(unreadSeenOnPhone(offline, seen)).toBe(seen);
  });
});
