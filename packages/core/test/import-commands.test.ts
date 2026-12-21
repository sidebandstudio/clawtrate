// A bringing over's writes as they cross from a window: each keeps the connection it was asked on,
// which the engine's side checks, and a stamp that isn't one is refused on the way.
import { describe, expect, it } from "vitest";
import { parseBridgeCommand } from "../src/bridge.ts";

const stamp = { gatewayId: "engine-1", target: 2, connectedAt: 30 };

describe("a bringing over's start, stop and undo from a window", () => {
  it.each([
    {
      type: "importStart",
      ref: "a".repeat(32),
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

describe("F-782: a start whose answer never came, read, settled or let go from a window", () => {
  const ref = "0123456789abcdef0123456789abcdef";
  const hello = { gatewayId: "engine-1", target: 2, hello: 4, clientId: "first" };

  it.each(["importStarted", "importSettle"] as const)(
    "%s: only the host's reference and the connection it was asked on cross",
    (type) => {
      expect(parseBridgeCommand({ type, ref, stamp: hello, commandId: "x" })).toEqual({
        type,
        ref,
        stamp: hello,
      });
      // Never without the very connection, and never an id in a reference's place.
      expect(() => parseBridgeCommand({ type, ref })).toThrow();
      expect(() =>
        parseBridgeCommand({ type, ref, stamp: { ...hello, clientId: undefined } }),
      ).toThrow();
      expect(() => parseBridgeCommand({ type, ref, stamp: stamp })).toThrow();
      for (const bad of [`import-start:${ref}`, ref.toUpperCase(), ref.slice(1), 7])
        expect(() => parseBridgeCommand({ type, ref: bad, stamp: hello })).toThrow();
    },
  );

  it("lets go of a reference by itself", () => {
    expect(parseBridgeCommand({ type: "importRelease", ref, stamp: hello })).toEqual({
      type: "importRelease",
      ref,
    });
    expect(() => parseBridgeCommand({ type: "importRelease", ref: "x" })).toThrow();
  });
});
