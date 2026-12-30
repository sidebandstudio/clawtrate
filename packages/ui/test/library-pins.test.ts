// Pins in a bot's Library, kept on this device: what a pin is attached to, what is kept and the
// bound. Every name is made up.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  forgetHeldPins,
  matchingKeys,
  MAX_PIN_KEY_CHARS,
  MAX_PINS,
  parsePins,
  pinRank,
  pinScopes,
  pinsKey,
  readPins,
  sentFilePin,
  taskFilePin,
  togglePin,
  withoutPins,
  withPin,
  type Pin,
} from "../src/work/library-pins.ts";

// Each task's folder as its file list gives it: the bot's workspace, or a checkout of its own.
const ENGINE = { root: null, folder: { kind: "workspace", sameAsWorkspace: true } } as const;
const WORKSPACE = { ...ENGINE, root: "/srv/otto/" };
const CHECKOUT = { root: "/srv/repo", folder: { kind: "own", sameAsWorkspace: false } } as const;

function engineKeys(file: { path: string; workspacePath: string | null }, task: string) {
  return matchingKeys(taskFilePin(file, ENGINE, task)!, task);
}

describe("F-783: what a pin is attached to", () => {
  it("a file a task changed or read: its path in the workspace, the same in every task", () => {
    const file = { path: "notes/plan.md", workspacePath: "notes/plan.md" };
    expect(taskFilePin(file, WORKSPACE, "agent:otto:a")).toBe("path:/srv/otto/notes/plan.md");
    expect(taskFilePin(file, WORKSPACE, "agent:otto:b")).toBe("path:/srv/otto/notes/plan.md");
    // A task that named it from outside the workspace: still the same file.
    expect(
      taskFilePin(
        { path: "/srv/otto/notes/plan.md", workspacePath: "/srv/otto/notes/plan.md" },
        CHECKOUT,
        "agent:otto:c",
      ),
    ).toBe("path:/srv/otto/notes/plan.md");
  });

  it("uses the exact path in the bot's folder even when two names look alike on the engine", () => {
    const file = { path: "notes/a\tb.md", workspacePath: "notes/a\ufffdb.md" };
    expect(taskFilePin(file, ENGINE, "a")).toBe("workspace:notes/a\tb.md");
    expect(taskFilePin(file, ENGINE, "a")).not.toBe(
      taskFilePin({ ...file, path: "notes/a\ufffdb.md" }, ENGINE, "a"),
    );
    expect(matchingKeys(taskFilePin(file, WORKSPACE, "a")!, "a")).toEqual([
      "path:/srv/otto/notes/a\ufffdb.md",
    ]);
  });

  it("a moved or renamed file is another file", () => {
    const before = taskFilePin({ path: "a.md", workspacePath: "a.md" }, WORKSPACE, "t");
    const after = taskFilePin({ path: "b/a.md", workspacePath: "b/a.md" }, WORKSPACE, "t");
    expect(before).not.toBe(after);
  });

  it("a path under another folder is made whole with that folder; one outside it is its own", () => {
    expect(taskFilePin({ path: "src/a.ts", workspacePath: "src/a.ts" }, CHECKOUT, "t")).toBe(
      "path:/srv/repo/src/a.ts",
    );
    expect(taskFilePin({ path: "/etc/hosts", workspacePath: "/etc/hosts" }, CHECKOUT, "t")).toBe(
      "path:/etc/hosts",
    );
  });

  it("with no workspace path, or no folder known, the file in that task only", () => {
    const file = { path: "notes/x.md", workspacePath: null };
    expect(taskFilePin(file, WORKSPACE, "agent:otto:a")).toBe("task:agent:otto:a:notes/x.md");
    expect(taskFilePin(file, WORKSPACE, "agent:otto:a")).not.toBe(
      taskFilePin(file, WORKSPACE, "agent:otto:b"),
    );
    for (const kind of ["workspace", "own", "repository", "unknown"] as const) {
      const list = { root: null, folder: { kind, sameAsWorkspace: false } };
      expect(taskFilePin({ path: "x.md", workspacePath: "x.md" }, list, "t")).toBe("task:t:x.md");
    }
  });

  it("#2531: a file on another computer has a pin of its own, not that of one with its name at home", () => {
    const home = { path: "report.md", workspacePath: "report.md" };
    const there = { path: "report.md", workspacePath: null, worksOn: "m1" };
    const keys = matchingKeys(taskFilePin(there, ENGINE, "t")!, "t");
    expect(keys).toHaveLength(1);
    expect(engineKeys(home, "t")).not.toContain(keys[0]);
    expect(taskFilePin({ ...there, worksOn: "m2" }, ENGINE, "t")).not.toBe(keys[0]);
  });

  it("a file handed over in the chat: that file in that task, never a same-named one elsewhere", () => {
    const file = { artifactId: "artifact-1", messageId: "m1", name: "plan.md" };
    expect(sentFilePin(file, "agent:otto:a")).toBe("sent:agent:otto:a:id:artifact-1");
    expect(sentFilePin(file, "agent:otto:a")).not.toBe(sentFilePin(file, "agent:otto:b"));
    // Its message's place, when the gateway gave it no id.
    expect(sentFilePin({ artifactId: null, messageId: "m1", name: "plan.md" }, "t")).toBe(
      "sent:t:message:m1:plan.md",
    );
  });

  it("a key too long to keep makes no pin", () => {
    const long = "x".repeat(MAX_PIN_KEY_CHARS);
    expect(taskFilePin({ path: long, workspacePath: long }, WORKSPACE, "t")).toBeNull();
    expect(taskFilePin({ path: long, workspacePath: long }, ENGINE, "t")).toBeNull();
    expect(engineKeys({ path: "x", workspacePath: "x" }, long)).toEqual(["workspace:x"]);
  });
});

describe("F-783: what is kept", () => {
  it("reads only pins of a plain key and a time, newest first, each key once", () => {
    const raw = JSON.stringify([
      { key: "path:a.md", at: 1 },
      { key: "path:b.md", at: 3 },
      { key: "path:a.md", at: 2 },
      { key: 7, at: 4 },
      { key: "path:c.md", at: "now" },
      { key: "", at: 5 },
      { key: "x".repeat(MAX_PIN_KEY_CHARS + 1), at: 6 },
      { key: "path:d.md", at: Number.NaN },
      null,
      "path:e.md",
      { key: "path:f.md", at: 9, contents: "never kept" },
    ]);
    expect(parsePins(raw)).toEqual([
      { key: "path:f.md", at: 9 },
      { key: "path:b.md", at: 3 },
      { key: "path:a.md", at: 1 },
    ]);
  });

  it("starts over from a damaged or missing record", () => {
    expect(parsePins(null)).toEqual([]);
    expect(parsePins("{")).toEqual([]);
    expect(parsePins('{"key":"a","at":1}')).toEqual([]);
  });

  it("a pin goes first; pinning again moves it there; unpinning removes only it", () => {
    let pins: Pin[] = [];
    pins = withPin(pins, "a", 1);
    pins = withPin(pins, "b", 2);
    expect(pins.map((pin) => pin.key)).toEqual(["b", "a"]);
    pins = withPin(pins, "a", 3);
    expect(pins).toEqual([
      { key: "a", at: 3 },
      { key: "b", at: 2 },
    ]);
    expect(withoutPins(pins, ["a"])).toEqual([{ key: "b", at: 2 }]);
  });

  it(`keeps at most ${MAX_PINS} pins for a bot, dropping the oldest without a word`, () => {
    let pins: Pin[] = [];
    for (let at = 1; at <= MAX_PINS + 1; at += 1) pins = withPin(pins, `path:${at}.md`, at);
    expect(pins).toHaveLength(MAX_PINS);
    expect(pins[0]).toEqual({ key: `path:${MAX_PINS + 1}.md`, at: MAX_PINS + 1 });
    expect(pins.some((pin) => pin.key === "path:1.md")).toBe(false);
    // A record longer than the bound, written by hand, is read to the bound.
    const raw = JSON.stringify(
      Array.from({ length: MAX_PINS + 5 }, (_, at) => ({ key: `k${at}`, at })),
    );
    expect(parsePins(raw)).toHaveLength(MAX_PINS);
    expect(parsePins(raw)[0]!.key).toBe(`k${MAX_PINS + 4}`);
  });

  it("names the gateway and the bot in the preference's key", () => {
    expect(pinsKey("gateway:g1", "otto")).toBe("libraryPins:gateway:g1:otto");
  });
});

describe("F-783: the store on this device", () => {
  const stored = new Map<string, string>();
  const writes: string[] = [];
  beforeEach(() => {
    stored.clear();
    writes.length = 0;
    forgetHeldPins();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => {
        writes.push(key);
        stored.set(key, value);
      },
      removeItem: (key: string) => {
        writes.push(key);
        stored.delete(key);
      },
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const G1 = pinScopes({ gatewayId: "g1", gatewayUrl: "ws://box:1" });
  const pinned = (scope: string, bot: string, key: string) =>
    readPins(scope, null, bot).some((pin) => pin.key === key);

  it("scopes pins as the rail's arrangement is: the gateway's identity, else its address", () => {
    expect(G1).toEqual({ scope: "gateway:g1", fallback: "address:ws://box:1" });
    expect(pinScopes({ gatewayId: null, gatewayUrl: "ws://box:1" })).toEqual({
      scope: "address:ws://box:1",
      fallback: null,
    });
    expect(pinScopes({ gatewayId: null, gatewayUrl: null }).scope).toBeNull();
  });

  it("shares an engine workspace pin across one bot's tasks only", () => {
    const file = { path: "notes/plan.md", workspacePath: "notes/plan.md" };
    const first = engineKeys(file, "a");
    const second = engineKeys(file, "b");
    togglePin("gateway:g1", null, "otto", first, 1);
    forgetHeldPins();
    const pins = readPins("gateway:g1", null, "otto");
    expect(pins).toEqual([{ key: "workspace:notes/plan.md", at: 1 }]);
    expect(pinRank(pins, second)).toBe(0);
    expect(pinRank(readPins("gateway:g1", null, "marlow"), second)).toBeUndefined();
    expect(pinRank(readPins("gateway:g2", null, "otto"), second)).toBeUndefined();

    const outside = { ...file, workspacePath: null };
    togglePin("gateway:g1", null, "otto", engineKeys(outside, "a"), 2);
    const both = readPins("gateway:g1", null, "otto");
    expect(pinRank(both, engineKeys(outside, "b"))).toBeUndefined();
    expect(pinRank(both, second)).toBe(1);
    expect(writes).toEqual(Array(2).fill("clawtrate.libraryPins:gateway:g1:otto"));
  });

  it("reads an old engine pin in its task without a write and unpins both keys in one write", () => {
    const file = { path: "plan.md", workspacePath: "plan.md" };
    const first = engineKeys(file, "a");
    const second = engineKeys(file, "b");
    const key = "clawtrate.libraryPins:gateway:g1:otto";
    const old = { key: "task:a:plan.md", at: 1 };
    const other = { key: "task:c:plan.md", at: 2 };
    stored.set(key, JSON.stringify([other, old]));
    const read = () => readPins("gateway:g1", null, "otto");
    expect(pinRank(read(), first)).toBe(1);
    expect(pinRank(read(), second)).toBeUndefined();
    expect(writes).toEqual([]);
    togglePin("gateway:g1", null, "otto", first, 3);
    expect(read()).toEqual([other]);
    expect(writes).toEqual([key]);

    togglePin("gateway:g1", null, "otto", first, 4);
    expect(read()).toEqual([{ key: "workspace:plan.md", at: 4 }, other]);
    expect(pinRank(read(), second)).toBe(0);
    stored.set(key, JSON.stringify([...read(), old]));
    forgetHeldPins();
    writes.length = 0;
    togglePin("gateway:g1", null, "otto", first, 5);
    expect(JSON.parse(stored.get(key)!)).toEqual([other]);
    expect(writes).toEqual([key]);
  });

  it("keeps a pin per gateway and bot, read again after a restart; a press is one write", () => {
    togglePin("gateway:g1", null, "otto", ["path:notes/plan.md"], 1000);
    expect(writes).toEqual(["clawtrate.libraryPins:gateway:g1:otto"]);
    expect(JSON.parse(stored.get("clawtrate.libraryPins:gateway:g1:otto")!)).toEqual([
      { key: "path:notes/plan.md", at: 1000 },
    ]);
    forgetHeldPins();
    expect(pinned("gateway:g1", "otto", "path:notes/plan.md")).toBe(true);
    expect(pinned("gateway:g1", "marlow", "path:notes/plan.md")).toBe(false);
    expect(pinned("gateway:g2", "otto", "path:notes/plan.md")).toBe(false);
    // Unpinned: one write, which removes the record with its last pin.
    writes.length = 0;
    togglePin("gateway:g1", null, "otto", ["path:notes/plan.md"], 2000);
    expect(writes).toEqual(["clawtrate.libraryPins:gateway:g1:otto"]);
    expect(stored.size).toBe(0);
  });

  it("#6741: checking an unrelated file writes nothing and unpinning leaves the chat copy alone", () => {
    const sent = sentFilePin({ artifactId: "copy", messageId: "m1", name: "a.md" }, "main")!;
    const read = () => readPins("gateway:g1", null, "otto");
    togglePin("gateway:g1", null, "otto", ["path:a.md"], 1);
    togglePin("gateway:g1", null, "otto", ["path:b.md"], 2);
    togglePin("gateway:g1", null, "otto", [sent], 3);
    writes.length = 0;
    expect(pinRank(read(), ["path:c.md"])).toBeUndefined();
    expect(writes).toEqual([]);
    togglePin("gateway:g1", null, "otto", ["path:a.md"], 4);
    forgetHeldPins();
    expect(read()).toEqual([
      { key: sent, at: 3 },
      { key: "path:b.md", at: 2 },
    ]);
    expect(writes).toEqual(["clawtrate.libraryPins:gateway:g1:otto"]);
  });

  it("moves pins kept under the gateway's address to its identity once it is known", () => {
    stored.set(
      "clawtrate.libraryPins:address:ws://box:1:otto",
      JSON.stringify([{ key: "path:a.md", at: 1 }]),
    );
    expect(readPins(G1.scope!, G1.fallback, "otto")).toEqual([{ key: "path:a.md", at: 1 }]);
    expect(stored.has("clawtrate.libraryPins:address:ws://box:1:otto")).toBe(false);
    expect(stored.has("clawtrate.libraryPins:gateway:g1:otto")).toBe(true);
  });
});
