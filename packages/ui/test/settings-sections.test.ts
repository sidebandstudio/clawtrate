// Settings' frame (bots.md section 7): nine sections in their order, the pages one level down
// with the section whose row opens them, what search finds, and how the pane moves between them.
import { initialState, type ConnectionState } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { findIn } from "../src/search/match.ts";
import { computerTitle } from "../src/computer-title.ts";
import { gatewayRowName, gatewayTitle, machineName } from "../src/format.ts";
import { gatewayWords, SETTINGS_PAGES, SETTINGS_SECTIONS, viewMove } from "../src/Settings.tsx";

describe("Settings' sections", () => {
  it("#4654: are nine, Notifications and Voice after Appearance, Advanced right after Updates (#3888)", () => {
    expect(SETTINGS_SECTIONS.map(([id, name]) => [id, name])).toEqual([
      ["accounts", "Accounts"],
      ["usage", "Usage"],
      ["gateway", "Gateway"],
      ["general", "General"],
      ["appearance", "Appearance"],
      ["notifications", "Notifications"],
      ["voice", "Voice"],
      ["updates", "Updates"],
      ["advanced", "Advanced"],
    ]);
  });

  it("#3888: Advanced's search line names thinking, commands, credits and licenses, and General's no longer does", () => {
    const line = (id: string) => SETTINGS_SECTIONS.find(([each]) => each === id)?.[2];
    expect(line("advanced")).toBe("Thinking, commands, credits and licenses");
    expect(line("general")).toBe("Long replies");
    expect(line("notifications")).toBe("Notifications on this device, and quiet hours");
  });

  it("open their pages from a row of their own: the default model, credits and licenses, and what is remembered about you", () => {
    expect(SETTINGS_PAGES).toEqual({
      models: ["accounts", "Default model"],
      credits: ["advanced", "Credits and licenses"],
      "about-you": ["general", "About you"],
    });
  });

  it("are found by what they hold, where it moved", () => {
    const found = (query: string) =>
      SETTINGS_SECTIONS.filter(([, name, line]) => findIn(name, query) ?? findIn(line, query)).map(
        ([id]) => id,
      );
    expect(found("model")).toContain("accounts");
    expect(found("openclaw")).toContain("updates");
    expect(found("thinking")).toEqual(["advanced"]);
    expect(found("commands")).toEqual(["advanced"]);
    expect(found("credits")).toEqual(["advanced"]);
    expect(found("quiet")).toEqual(["notifications"]);
    expect(found("theme")).toEqual(["appearance"]);
    expect(found("dark")).toEqual(["appearance"]);
    expect(found("device access")).toEqual(["gateway"]);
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

describe("the gateway's state in words", () => {
  const at = (change: Partial<ConnectionState>): ConnectionState => ({
    ...initialState.connection,
    gatewayUrl: "wss://gateway.example:18789",
    ...change,
  });

  it("says it is trying again while offline between two attempts", () => {
    expect(gatewayWords(at({ status: "connected" }))).toBe("Connected");
    expect(gatewayWords(at({ status: "reconnecting", retryAt: 1 }))).toBe("Offline, trying again");
    expect(gatewayWords(at({ status: "connecting", retryAt: null }))).toBe("Connecting");
    expect(gatewayWords(at({ status: "error" }))).toBe("Offline");
    expect(gatewayWords(at({ status: "disconnected" }))).toBe("Disconnected");
    expect(gatewayWords(at({ status: "idle" }))).toBe("Not connected");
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

it("#4509: the engine's screen is titled by its computer as every other screen calls it", () => {
  const at = { gatewayUrl: "wss://studio.example.net", gatewayName: "studio.local" };
  const engine = { ...at, engine: true as const };
  expect(computerTitle({ ...engine, computer: "this Mac" })).toBe("studio");
  expect(computerTitle({ ...engine, computer: "Desk" })).toBe("Desk");
  // A gateway's name is the person's.
  expect(computerTitle(at)).toBe("studio.local");
  expect(computerTitle({ ...engine, gatewayName: null, computer: "studio" })).toBe(
    "studio.example.net",
  );
});

it("#4509: the words the iPhone app shares keep a computer's name in full", () => {
  const connection = {
    gatewayUrl: "wss://studio.example.net",
    gatewayName: "studio.local",
    engine: true as const,
    computer: "studio.local",
  };
  expect(machineName(connection)).toBe("studio.local");
  expect(gatewayTitle(connection)).toBe("studio.local");
});
