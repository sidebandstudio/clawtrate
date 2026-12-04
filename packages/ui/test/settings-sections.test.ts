// Settings' frame (bots.md section 7): six sections in their order, the pages one level down
// with the section whose row opens them, what search finds, and how the pane moves between them.
import { describe, expect, it } from "vitest";
import { findIn } from "../src/search/match.ts";
import { gatewayRowName } from "../src/format.ts";
import { SETTINGS_PAGES, SETTINGS_SECTIONS, viewMove } from "../src/Settings.tsx";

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

  it("open their pages from a row of their own: the default model, other chats, bot voice, check-ins, the gateway's", () => {
    expect(SETTINGS_PAGES).toEqual({
      models: ["accounts", "Default model"],
      otherchats: ["general", "Other chats"],
      voice: ["general", "Bot voice"],
      checkins: ["general", "Check-ins"],
      details: ["gateway", "Details"],
      t3: ["gateway", "T3 Code"],
      openclaw: ["gateway", "OpenClaw settings"],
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
    expect(row("wss://studio.example.ts.net:18789")).toBe("studio.example.ts.net");
  });
});
