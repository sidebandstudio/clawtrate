// This computer's node against OpenClaw's own Computer Use contract (packages/core/src/computer-node.ts):
// what it declares, what it accepts and what it answers are checked with the validators of the
// OpenClaw package set aside for the tests, never with this repository's idea of them. The native
// helper is a double that captures, clicks and types nothing.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import {
  COMPUTER_ACTIONS,
  COMPUTER_COMMANDS,
  computerDescriptor,
  frameId,
  parseAct,
  REFUSALS,
  ThisComputer,
  type Display,
  type HandEvent,
  type Hands,
} from "@clawtrate/core/computer-node";

type Contract = {
  parseComputerUseCapabilityDescriptor: (value: unknown) => unknown;
  parseComputerActParamsJSON: (json: string) => unknown;
  parseScreenSnapshotParamsJSON: (json: string) => unknown;
  parseScreenSnapshotResult: (value: unknown) => { displayFrameId?: string; width?: number };
  parseComputerActResult: (value: unknown) => unknown;
  COMPUTER_USE_V2_ACTION_NAMES: readonly string[];
  COMPUTER_USE_V1_ACTION_NAMES: readonly string[];
};

/** The OpenClaw package set aside for the tests, at `OPENCLAW_PACKAGE_DIR`; never a person's own. */
function openclawDist(): string {
  const dir = process.env.OPENCLAW_PACKAGE_DIR ?? "";
  if (!dir || !existsSync(join(dir, "package.json")))
    throw new Error(
      `OpenClaw is not installed at ${dir || "OPENCLAW_PACKAGE_DIR"}. Set OPENCLAW_PACKAGE_DIR.`,
    );
  const { version } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
    version: string;
  };
  expect(version, "the OpenClaw this contract was read from").toBe("2026.10.6");
  return join(dir, "dist");
}

/** A chunk's exports by their own names; the bundle renames them. */
async function chunk(
  dist: string,
  pattern: RegExp,
): Promise<{ text: string; named: Record<string, unknown> }> {
  const file = readdirSync(dist).find((name) => pattern.test(name));
  expect(file, String(pattern)).toBeTruthy();
  const module = (await import(pathToFileURL(join(dist, file!)).href)) as Record<string, unknown>;
  const named: Record<string, unknown> = {};
  const text = readFileSync(join(dist, file!), "utf8");
  // `export { parseX as _, Y as a }`: map the short names back to the source names.
  for (const [, source, short] of text.matchAll(/(\w+) as (\w+)/g))
    if (short! in module) named[source!] = module[short!];
  return { text, named };
}

let contract: Contract;
let registration: string;
let tool: string;

beforeAll(async () => {
  const dist = openclawDist();
  contract = (await chunk(dist, /^computer-use-contract-.*\.mjs$/)).named as unknown as Contract;
  registration = (await chunk(dist, /^computer-use-[A-Za-z0-9_-]{8}\.mjs$/)).text;
  tool = readFileSync(
    join(
      dist,
      readdirSync(dist).find((n) => /^computer-tool-[A-Za-z0-9_-]{8}\.mjs$/.test(n))!,
    ),
    "utf8",
  );
});

const DISPLAY: Display = {
  id: 7,
  x: 0,
  y: 0,
  width: 1512,
  height: 982,
  sourceWidth: 3024,
  sourceHeight: 1964,
};
const EXECUTION = "33333333-3333-4333-8333-333333333333";

function stillHands(displays: Display[] = [DISPLAY], posts: HandEvent[] = []): Hands {
  return {
    status: async () => ({
      screen: true,
      accessibility: true,
      postEvent: true,
      desktop: "unlocked",
    }),
    displays: async () => displays,
    capture: async () => ({ base64: "/9j/4AAQSkZJRgABAQ==" }),
    cursor: async () => ({ x: 10, y: 10 }),
    post: async (event) => {
      posts.push(event);
      return { refused: null };
    },
    release: async () => {},
    stop: async () => {},
  };
}

/** What OpenClaw's computer tool sends for each action (buildComputerActParams), for a 1280-wide frame. */
function toolParams(action: string): Record<string, unknown> {
  const frame = frameId(DISPLAY, 1280);
  const at = { x: 640, y: 400, displayFrameId: frame };
  const base = { action, executionId: EXECUTION, screenIndex: 0, refWidth: 1280 };
  switch (action) {
    case "left_click_drag":
      return { ...base, ...at, fromX: 100, fromY: 100 };
    case "scroll":
      return { ...base, ...at, scrollDirection: "down", scrollAmount: 3 };
    case "type":
      return { ...base, text: "hello" };
    case "key":
      return { ...base, keys: "cmd+shift+t" };
    case "hold_key":
      return { ...base, keys: "shift", durationMs: 1000 };
    case "left_mouse_up":
    case "left_mouse_down":
    case "mouse_move":
      return { ...base, ...at };
    default:
      return { ...base, ...at, modifiers: "shift" };
  }
}

describe("what this computer declares", () => {
  it("is a descriptor OpenClaw accepts, with only version 1 screen actions", () => {
    const descriptor = computerDescriptor("generation-1");
    expect(() => contract.parseComputerUseCapabilityDescriptor(descriptor)).not.toThrow();
    for (const action of COMPUTER_ACTIONS)
      expect(contract.COMPUTER_USE_V1_ACTION_NAMES).toContain(action);
    expect(COMPUTER_COMMANDS).toEqual(["computer.act", "screen.snapshot"]);
  });
});

describe("what it accepts", () => {
  it("takes every params object the tool sends for a declared action, as OpenClaw's schema does", () => {
    for (const action of COMPUTER_ACTIONS.filter((a) => a !== "screenshot" && a !== "wait")) {
      const json = JSON.stringify(toolParams(action));
      expect(() => contract.parseComputerActParamsJSON(json), action).not.toThrow();
      expect(() => parseAct(json), action).not.toThrow();
    }
  });

  it("refuses every other action OpenClaw's schema knows, as unsupported", () => {
    const others = contract.COMPUTER_USE_V2_ACTION_NAMES.filter(
      (a) => !(COMPUTER_ACTIONS as readonly string[]).includes(a),
    );
    expect(others.length).toBeGreaterThan(0);
    for (const action of others)
      expect(() => parseAct(JSON.stringify({ action, executionId: EXECUTION })), action).toThrow(
        `COMPUTER_UNSUPPORTED_ACTION: ${action}`,
      );
  });

  it("takes the screenshot params the tool sends", async () => {
    const params = {
      executionId: EXECUTION,
      screenIndex: 0,
      maxWidth: 1280,
      quality: 0.7,
      format: "jpeg",
    };
    expect(() => contract.parseScreenSnapshotParamsJSON(JSON.stringify(params))).not.toThrow();
    const computer = new ThisComputer({ hands: stillHands(), ownPids: () => [1] });
    try {
      await computer.snapshot(JSON.stringify(params), null);
    } finally {
      await computer.close();
    }
  });
});

describe("what it answers", () => {
  it("answers a screenshot the tool can use for coordinates, and an act result OpenClaw accepts", async () => {
    const computer = new ThisComputer({ hands: stillHands(), ownPids: () => [1] });
    try {
      const shot = await computer.snapshot(
        JSON.stringify({ executionId: EXECUTION, maxWidth: 1280 }),
        null,
      );
      const parsed = contract.parseScreenSnapshotResult(JSON.parse(JSON.stringify(shot)));
      // The tool refuses a screenshot without a frame id ("update the computer provider").
      expect(parsed.displayFrameId).toBe(frameId(DISPLAY, 1280));
      expect(parsed.width).toBe(1280);
      const done = await computer.act(JSON.stringify(toolParams("left_click")), null);
      expect(() => contract.parseComputerActResult(done)).not.toThrow();
      const closed = await computer.act(
        JSON.stringify({ action: "__close_execution", executionId: EXECUTION }),
        null,
      );
      expect(() => contract.parseComputerActResult(closed)).not.toThrow();
    } finally {
      await computer.close();
    }
  });

  it("refuses in the words OpenClaw's own provider and tool use", () => {
    // OpenClaw's node-host registration's own busy words, and the words its tool reads to forgive
    // an up after a release.
    expect(registration).toContain(REFUSALS.busy().message);
    expect(tool).toContain('"left button is not held by computer control"');
  });
});
