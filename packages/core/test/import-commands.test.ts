// A bringing over's writes as they cross from a window: each keeps the connection it was asked on,
// which the engine's side checks, and a stamp that isn't one is refused on the way.
import { describe, expect, it } from "vitest";
import { parseBridgeCommand } from "../src/bridge.ts";

const stamp = { gatewayId: "engine-1", target: 2, connectedAt: 30 };

describe("#312: choosing a folder to bring bots over", () => {
  const home = "openclaw-0123456789abcdef";
  const commands = [
    { type: "importHomes" },
    { type: "importPreview", home },
    { type: "importStart", home, bots: ["openclaw:home:pebble"], agent: "codex" },
  ];

  describe.each(commands)("$type", (command) => {
    it.each([
      ["C:/", "C:\\"],
      ["D:\\Bot Archive\\", "D:\\Bot Archive"],
      ["D:/backup/", "D:\\backup"],
      ["C:\\Bot Archive\\.openclaw", "C:\\Bot Archive\\.openclaw"],
      ["c:/Bot Archive/.openclaw", "c:\\Bot Archive\\.openclaw"],
      ["D:/Bots\\ old", "D:\\Bots\\ old"],
      ["/", "/"],
      ["/srv/Bot\\ Archive/.openclaw", "/srv/Bot\\ Archive/.openclaw"],
    ])("sends %s with the engine's separators", (path, expected) => {
      expect(parseBridgeCommand({ ...command, path })).toEqual({ ...command, path: expected });
    });

    it("leaves out the folder when none was chosen", () => {
      expect(parseBridgeCommand(command)).toEqual(command);
    });

    it("refuses relative, network, device and malformed paths", () => {
      for (const path of [
        "backup",
        "C:",
        "C:backup",
        "\\backup",
        "1:\\backup",
        "\\\\server\\share\\backup",
        "//server/share/backup",
        "/\\server\\share",
        "\\\\?\\C:\\backup",
        "\\\\.\\pipe\\backup",
        "//?/C:/backup",
        "C:/backup/../home",
        "C:\\backup\\.\\home",
        "C://backup",
        "C:\\backup:stream",
        "C:/NUL.txt",
        "D:/COM1/home",
        "D:/backup /home",
        "D:/backup//",
        "C://",
        "C:\\backup.",
        "C:\\bad*name",
        "C:\\bad\0name",
        "C:\\bad\nname",
        "C:\\bad\u202ename",
        "C:\\" + "a".repeat(4094),
      ]) {
        expect(() => parseBridgeCommand({ ...command, path }), path).toThrow("invalid folder");
      }
    });
  });
});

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

  it("#7363: the window names only chosen bots as already here", () => {
    const start = {
      type: "importStart",
      home: "openclaw-0123456789abcdef",
      agent: "codex",
      bots: ["openclaw:home:pebble", "openclaw:home:scout"],
      existing: ["openclaw:home:pebble"],
    };
    expect(parseBridgeCommand(start)).toEqual(start);
    expect(() => parseBridgeCommand({ ...start, existing: ["openclaw:home:other"] })).toThrow();
  });

  it("#6462: takes any agent the engine knows, for all the bots or by bot, and no other name", () => {
    const start = {
      type: "importStart",
      home: "openclaw-0123456789abcdef",
      bots: ["openclaw:home:pebble", "openclaw:home:scout"],
    };
    const by = (scout: unknown) => ({
      "openclaw:home:pebble": "claude",
      "openclaw:home:scout": scout,
    });
    for (const agent of ["claude", "codex", "opencode", "kiro", "copilot"]) {
      expect(parseBridgeCommand({ ...start, agent })).toEqual({ ...start, agent });
      expect(parseBridgeCommand({ ...start, agent: by(agent) })).toEqual({
        ...start,
        agent: by(agent),
      });
    }
    for (const bad of ["OpenCode", "opencode:free", "", null, 7]) {
      expect(() => parseBridgeCommand({ ...start, agent: bad })).toThrow();
      expect(() => parseBridgeCommand({ ...start, agent: by(bad) })).toThrow("invalid agent");
    }
  });

  it("#6462: carries what an OpenCode bot was seen to start on, and refuses it in any other shape", () => {
    const start = (scout: unknown) => ({
      type: "importStart",
      home: "openclaw-0123456789abcdef",
      bots: ["openclaw:home:pebble", "openclaw:home:scout"],
      agent: { "openclaw:home:pebble": "claude", "openclaw:home:scout": scout },
    });
    const rest = {
      ...{ engine: "engine-1", subscription: "opencode", effort: null, permissions: "full" },
    };
    const whole = { ...rest, agent: "opencode", model: "opencode/demo-free", note: "Free." };
    for (const seen of [
      whole,
      { ...rest, agent: "opencode", model: "studio/standard", effort: "high" },
      { ...rest, agent: "opencode", model: "opencode/typed", unlisted: true },
      { ...rest, agent: "claude", subscription: "w1", model: null, permissions: "ask" },
    ])
      expect(parseBridgeCommand(start(seen))).toEqual(start(seen));
    // Any part of it missing, or not what it is, is no choice.
    for (const part of ["engine", "agent", "subscription", "model", "effort", "permissions"]) {
      const { [part]: _gone, ...less } = whole as Record<string, unknown>;
      expect(() => parseBridgeCommand(start(less)), part).toThrow("invalid agent");
      expect(() => parseBridgeCommand(start({ ...whole, [part]: 7 })), part).toThrow(
        "invalid agent",
      );
    }
    for (const bad of [{ note: 1 }, { model: "" }, { model: "x".repeat(2_000) }])
      expect(() => parseBridgeCommand(start({ ...whole, ...bad }))).toThrow("invalid agent");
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
