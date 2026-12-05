// Settings' frame (bots.md section 7): six sections in their order, the pages one level down
// with the section whose row opens them, what search finds, and how the pane moves between them.
import { initialState, type CheckInsState, type ConnectionState } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { checkInsCount } from "../src/check-ins/words.ts";
import { findIn } from "../src/search/match.ts";
import { gatewayRowName } from "../src/format.ts";
import { gatewayRow, SETTINGS_PAGES, SETTINGS_SECTIONS, viewMove } from "../src/Settings.tsx";

describe("Settings' sections", () => {
  it("are six, Accounts first, named as the iPhone app names Gateway and Usage", () => {
    expect(SETTINGS_SECTIONS.map(([id, name]) => [id, name])).toEqual([
      ["accounts", "Accounts"],
      ["general", "General"],
      ["computer", "Computer"],
      ["usage", "Usage"],
      ["gateway", "Gateway"],
      ["updates", "Updates"],
    ]);
  });

  it("open their pages from a row of their own: the default model, other chats, bot voice, check-ins, skills, the gateway's, credits and licenses", () => {
    expect(SETTINGS_PAGES).toEqual({
      models: ["accounts", "Default model"],
      otherchats: ["general", "Other chats"],
      voice: ["general", "Bot voice"],
      checkins: ["general", "Check-ins"],
      skills: ["general", "Skills"],
      details: ["gateway", "Details"],
      t3: ["gateway", "T3 Code"],
      openclaw: ["gateway", "OpenClaw settings"],
      credits: ["updates", "Credits and licenses"],
    });
  });

  it("are found by what they hold, where it moved", () => {
    const found = (query: string) =>
      SETTINGS_SECTIONS.filter(([, name, line]) => findIn(name, query) ?? findIn(line, query)).map(
        ([id]) => id,
      );
    expect(found("model")).toContain("accounts");
    expect(found("openclaw")).toContain("gateway");
    expect(found("thinking")).toEqual(["general"]);
    expect(found("check-ins")).toEqual(["general"]);
    expect(found("machines")).toEqual(["computer"]);
    expect(found("quiet")).toEqual(["general"]);
  });

  it("move a page in and back, and cross-fade between sections", () => {
    expect(viewMove({ section: "gateway", depth: 0 }, { section: "gateway", depth: 1 })).toBe("in");
    expect(viewMove({ section: "gateway", depth: 1 }, { section: "gateway", depth: 0 })).toBe(
      "back",
    );
    expect(viewMove({ section: "gateway", depth: 1 }, { section: "accounts", depth: 0 })).toBe(
      "cross",
    );
  });

  it("name the gateway on its first row, never by its address", () => {
    const row = (gatewayUrl: string | null, gatewayName: string | null = null) =>
      gatewayRowName({ gatewayUrl, gatewayName });
    expect(row("ws://127.0.0.1:18789", "Studio")).toBe("Studio");
    expect(row("ws://127.0.0.1:18789")).toBe("This computer");
    expect(row("ws://localhost:18789")).toBe("This computer");
    expect(row("ws://[::1]:18789")).toBe("This computer");
    expect(row("wss://gateway.example.com:18789")).toBe("gateway.example.com");
  });
});

describe("the Gateway's first row", () => {
  const at = (change: Partial<ConnectionState>): ConnectionState => ({
    ...initialState.connection,
    gatewayUrl: "wss://gateway.example:18789",
    ...change,
  });

  it("offers Disconnect while connected or trying again by itself, and says it is trying", () => {
    expect(gatewayRow(at({ status: "connected" }))).toEqual({
      words: "Connected",
      action: "suspend",
    });
    // Offline between two attempts: Disconnect stops the retries.
    expect(gatewayRow(at({ status: "reconnecting", retryAt: 1 }))).toEqual({
      words: "Offline, trying again",
      action: "suspend",
    });
    expect(gatewayRow(at({ status: "connecting", retryAt: null }))).toEqual({
      words: "Connecting",
      action: "suspend",
    });
  });

  it("offers Reconnect once it is stopped or failed and not retrying, and nothing before a gateway", () => {
    expect(gatewayRow(at({ status: "error" }))).toEqual({ words: "Offline", action: "retry" });
    expect(gatewayRow(at({ status: "disconnected" }))).toEqual({
      words: "Disconnected",
      action: "retry",
    });
    expect(gatewayRow(at({ status: "idle" })).action).toBeNull();
  });

  it("is named by the gateway's name or where it runs, never by its address", () => {
    expect(gatewayRowName({ gatewayName: "Home", gatewayUrl: "wss://gateway.example:18789" })).toBe(
      "Home",
    );
    // A host that is a name is the name it was given; an IP address (below) is not one.
    expect(gatewayRowName({ gatewayName: null, gatewayUrl: "wss://gateway.example:18789" })).toBe(
      "gateway.example",
    );
    expect(gatewayRowName({ gatewayName: null, gatewayUrl: "wss://[2001:db8::1]:18789" })).toBe(
      "Another computer",
    );
    expect(gatewayRowName({ gatewayName: null, gatewayUrl: "ws://127.0.0.1:18789" })).toBe(
      "This computer",
    );
  });
});

describe("General's Check-ins row", () => {
  const read: CheckInsState = {
    status: "ready",
    error: null,
    stamp: null,
    model: "heartbeat",
    scheduler: true,
    readBotIds: ["otto", "pip"],
    jobs: [{ botId: "otto", enabled: true, everyMs: 1_800_000, nextRunAtMs: null }],
    settings: [],
    defaults: null,
    save: null,
  };
  const bots = [{ id: "otto" }, { id: "pip" }];

  it("counts the bots that check in once a read has landed, and says None only when it says none", () => {
    expect(checkInsCount(read, bots)).toBe("1 bot");
    expect(checkInsCount({ ...read, jobs: [] }, bots)).toBe("None");
  });

  it("has no value while a bot in the list is one the read didn't cover", () => {
    const later = [...bots, { id: "juniper" }];
    expect(checkInsCount(read, later)).toBeNull();
    expect(checkInsCount({ ...read, jobs: [] }, later)).toBeNull();
  });

  it("has no value before a read has landed, after one failed, or where check-ins are routines", () => {
    expect(checkInsCount(undefined, bots)).toBeNull();
    expect(
      checkInsCount({ ...read, status: "loading", model: null, readBotIds: [] }, bots),
    ).toBeNull();
    expect(checkInsCount({ ...read, status: "error", error: "no answer" }, bots)).toBeNull();
    expect(checkInsCount({ ...read, model: "routines" }, bots)).toBeNull();
  });
});
