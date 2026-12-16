// A bringing over's writes as they cross from a window: each keeps the connection it was asked on,
// which the engine's side checks, and a stamp that isn't one is refused on the way.
import { describe, expect, it } from "vitest";
import { parseBridgeCommand } from "../src/bridge.ts";

const stamp = { gatewayId: "engine-1", target: 2, connectedAt: 30 };

describe("a bringing over's start, stop and undo from a window", () => {
  it.each([
    {
      type: "importStart",
      home: "openclaw-0123456789abcdef",
      bots: ["openclaw:home:pebble"],
      agent: "codex",
    },
    {
      type: "importStart",
      home: "openclaw-0123456789abcdef",
      bots: ["openclaw:home:pebble", "openclaw:home:scout"],
      agent: { "openclaw:home:pebble": "claude", "openclaw:home:scout": "codex" },
    },
    { type: "importStop", importId: "import-1" },
    { type: "importUndo", importId: "import-1", sources: ["openclaw:home:pebble"] },
  ])("keeps the connection $type was asked on, and goes without one", (command) => {
    expect(parseBridgeCommand({ ...command, stamp })).toEqual({ ...command, stamp });
    expect(parseBridgeCommand(command)).not.toHaveProperty("stamp");
  });

  it.each([{ gatewayId: 3, target: 2, connectedAt: 30 }, "engine-1", { target: -1 }])(
    "refuses a stamp that isn't one: %j",
    (bad) => {
      expect(() =>
        parseBridgeCommand({ type: "importStop", importId: "import-1", stamp: bad }),
      ).toThrow();
    },
  );
});
