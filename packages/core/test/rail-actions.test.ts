// The rail's task actions and arrangement through the client and the bridge:
// what reaches the gateway, at which tier, and what the state shows.

import { describe, expect, it } from "vitest";
import { parseBridgeCommand } from "../src/bridge.ts";

describe("the rail's actions through the client", () => {
  it("F-016: the bridge keeps a section choice's write conditions and accepts legacy moves", () => {
    const command = (fields: Record<string, unknown>) => ({
      type: "changeSidebar",
      base: null,
      change: { op: "section", botId: "pip", ...fields },
    });
    for (const fields of [
      { section: "Planning" },
      { section: null },
      { section: "Planning", requireExisting: true },
      { section: null, fromSection: "Planning" },
    ])
      expect(parseBridgeCommand(command(fields))).toEqual(command(fields));
    expect(parseBridgeCommand(command({ section: null, fromSection: "  Planning  " }))).toEqual(
      command({ section: null, fromSection: "Planning" }),
    );
    for (const fields of [
      { section: "Planning", requireExisting: "yes" },
      { section: null, requireExisting: true },
      { section: null, fromSection: 5 },
      { section: null, fromSection: "  " },
    ])
      expect(() => parseBridgeCommand(command(fields))).toThrow();
  });

  it("#4227: the bridge keeps a settle's stop, and the cancel of a Connect again", () => {
    const stamp = { gatewayId: "g-1", target: 1 };
    for (const command of [
      { type: "archiveTask", key: "agent:pip:main", stop: true, stamp },
      { type: "archiveTask", key: "agent:pip:main", stop: false, stamp },
      { type: "machineConnectAgain", homeId: "home-1", cancel: true },
      { type: "machineConnectAgain", homeId: "home-1" },
    ])
      expect(parseBridgeCommand(command)).toEqual(command);
  });
});
