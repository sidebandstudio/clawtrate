// This Mac for the bot (this-mac.ts): when the node starts, what the Computer row says, and what
// the pill's Stop ends. The helper and the node are doubles: nothing captures, posts or connects.

import { describe, expect, it, vi } from "vitest";
import type { ComputerNodeOptions, HandEvent, Hands } from "../src/computer-node.ts";
import type { KeyValueStore } from "../src/host.ts";
import {
  noThisMac,
  THIS_MAC_SET_UP_KEY,
  ThisMac,
  type ThisMacContext,
  type ThisMacPane,
} from "../src/this-mac.ts";

const URL = "ws://127.0.0.1:18789";
const USE = "44444444-4444-4444-8444-444444444444";

function memory(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    get: async (key) => data.get(key) ?? null,
    set: async (key, value) => void data.set(key, value),
    delete: async (key) => void data.delete(key),
  };
}

function world(
  options: { here?: boolean; screen?: boolean; accessibility?: boolean; setUp?: boolean } = {},
) {
  const status = {
    screen: options.screen ?? true,
    accessibility: true,
    postEvent: true,
    desktop: "unlocked" as const,
  };
  let accessibility = options.accessibility ?? true;
  const stops: string[] = [];
  const posts: HandEvent[] = [];
  const releases: HandEvent[][] = [];
  let nodeStops = 0;
  const hands = {
    status: vi.fn(async () => ({ ...status })),
    displays: async () => [
      { id: 1, x: 0, y: 0, width: 1440, height: 900, sourceWidth: 1440, sourceHeight: 900 },
    ],
    capture: async () => ({ base64: "AAAA" }),
    cursor: async () => ({ x: 10, y: 10 }),
    post: async (event: HandEvent) => {
      posts.push(event);
      return { refused: null };
    },
    release: vi.fn(async (events: HandEvent[]) => void releases.push(events)),
    stop: vi.fn(async (use: string) => void stops.push(use)),
    ask: vi.fn(async () => {
      status.screen = true;
      return { screen: true };
    }),
    close: vi.fn(),
  } satisfies Hands & { ask(): Promise<{ screen: boolean }>; close(): void };
  const storage = memory();
  if (options.setUp) storage.data.set(THIS_MAC_SET_UP_KEY, "1");
  let pane: ThisMacPane = noThisMac;
  const nodes: ComputerNodeOptions[] = [];
  const pills: ({ bot: string | null } | null)[] = [];
  const tasks: { key: string; bot: string | null }[] = [];
  const stoppedTasks: string[] = [];
  const ctx: ThisMacContext = {
    host: {
      hands: () => hands,
      ownPids: () => [501],
      accessibility: (prompt) => {
        if (prompt) accessibility = true;
        return accessibility;
      },
      openSettings: vi.fn(),
      signer: {
        loadIdentity: async () => ({ deviceId: "node", publicKey: "k" }),
        sign: async () => "s",
        reset: vi.fn(async () => {}),
      },
      onUse: (use) => pills.push(use),
      version: "0.0.0",
    },
    storage,
    gatewayHere: () => (options.here === false ? null : URL),
    createSocket: () => () => {
      throw new Error("no socket in a test");
    },
    canAdmin: () => true,
    pairingWaits: () => false,
    nodeCode: vi.fn(async () => "code"),
    computerTasks: () => tasks,
    stopTask: async (key) => void stoppedTasks.push(key),
    get: () => pane,
    set: (next) => (pane = next),
    startNode: (node) => {
      nodes.push(node);
      return { stop: () => void nodeStops++ };
    },
  };
  return {
    ctx,
    hands,
    storage,
    nodes,
    pills,
    tasks,
    stoppedTasks,
    stops,
    posts,
    releases,
    nodeStops: () => nodeStops,
    status,
    pane: () => pane,
    connect: () => nodes.at(-1)!.onState?.("connected"),
    denyAccessibility: () => (accessibility = false),
  };
}

describe("the node starts", () => {
  it("only on the gateway's own computer", async () => {
    const w = world({ here: false, setUp: true });
    await new ThisMac(w.ctx).refresh();
    expect(w.nodes).toEqual([]);
    expect(w.pane().status).toBe("unavailable");
  });

  it("only once set up, with no setup code then", async () => {
    const off = world();
    await new ThisMac(off.ctx).refresh();
    expect(off.nodes).toEqual([]);
    expect(off.pane().status).toBe("off");
    const on = world({ setUp: true });
    await new ThisMac(on.ctx).refresh();
    expect(on.nodes).toHaveLength(1);
    expect(on.nodes[0]!.setupCode).toBeUndefined();
    expect(on.nodes[0]!.url).toBe(URL);
  });

  it("never for a helper that won't serve this app", async () => {
    const w = world({ setUp: true });
    w.hands.status.mockRejectedValue(new Error("caller-refused"));
    await new ThisMac(w.ctx).refresh();
    expect(w.nodes).toEqual([]);
    expect(w.pane().status).toBe("unavailable");
  });

  it("pairs from the row's press with a node-only code, never while this app's own pairing waits", async () => {
    const w = world();
    const mac = new ThisMac(w.ctx);
    await mac.refresh();
    let waits = true;
    w.ctx.pairingWaits = () => waits;
    await mac.press();
    expect(w.ctx.nodeCode).not.toHaveBeenCalled();
    expect(w.nodes).toEqual([]);
    waits = false;
    await mac.refresh();
    expect(w.ctx.nodeCode).toHaveBeenCalledWith(URL);
    expect(w.nodes[0]!.setupCode).toBe("code");
    w.connect();
    expect(w.pane().status).toBe("awake");
    expect(w.storage.data.get(THIS_MAC_SET_UP_KEY)).toBe("1");
  });
});

describe("the row's states", () => {
  it("follow the permissions and the node: Not set up, a missing permission, Awake, Working", async () => {
    const w = world({ screen: false, accessibility: false });
    const mac = new ThisMac(w.ctx);
    await mac.refresh();
    expect(w.pane().status).toBe("off");
    // The press asks macOS's prompts: screen through the helper, Accessibility through the app.
    w.denyAccessibility();
    await mac.press();
    expect(w.hands.ask).toHaveBeenCalled();
    w.denyAccessibility();
    await mac.refresh();
    expect(w.pane().status).toBe("needs-accessibility");
    await mac.press();
    w.connect();
    expect(w.pane().status).toBe("awake");
    // A bot's first call takes the computer: Working, and the pill.
    w.tasks.push({ key: "agent:marlow:main", bot: "Marlow" });
    await w.nodes[0]!.computer.snapshot(JSON.stringify({ executionId: USE }), null);
    expect(w.pane()).toEqual({ status: "working", bot: "Marlow" });
    expect(w.pills.at(-1)).toEqual({ bot: "Marlow" });
    await w.nodes[0]!.computer.close();
    expect(w.pane().status).toBe("awake");
    expect(w.pills.at(-1)).toBeNull();
    // Screen Recording taken away after set-up: said on the row.
    w.status.screen = false;
    await mac.refresh();
    expect(w.pane().status).toBe("needs-screen");
  });
});

describe("Stop", () => {
  it("ends the use and stops the one task running a computer step", async () => {
    const w = world({ setUp: true });
    const mac = new ThisMac(w.ctx);
    await mac.refresh();
    w.connect();
    w.tasks.push({ key: "agent:marlow:main", bot: "Marlow" });
    await w.nodes[0]!.computer.snapshot(JSON.stringify({ executionId: USE }), null);
    expect(mac.inUse).toBe(true);
    expect(await mac.stop()).toBe("agent:marlow:main");
    expect(w.stops).toEqual([USE]);
    expect(w.stoppedTasks).toEqual(["agent:marlow:main"]);
    expect(mac.inUse).toBe(false);
  });

  it("ends the use but guesses no task when two are running computer steps", async () => {
    const w = world({ setUp: true });
    const mac = new ThisMac(w.ctx);
    await mac.refresh();
    w.connect();
    w.tasks.push(
      { key: "agent:marlow:main", bot: "Marlow" },
      { key: "agent:pip:main", bot: "Pip" },
    );
    await w.nodes[0]!.computer.snapshot(JSON.stringify({ executionId: USE }), null);
    expect(w.pills.at(-1)).toEqual({ bot: null });
    expect(await mac.stop()).toBeNull();
    expect(w.stops).toEqual([USE]);
    expect(w.stoppedTasks).toEqual([]);
  });
});

describe("leaving a gateway, and quitting", () => {
  const down = JSON.stringify({
    action: "left_mouse_down",
    executionId: USE,
    x: 100,
    y: 100,
    refWidth: 1440,
    displayFrameId: "d1:0,0,1440x900:1440x900:r1440",
  });

  it("ends that gateway's node first: the use stopped, a held button let go, the pill down", async () => {
    const w = world({ setUp: true });
    const mac = new ThisMac(w.ctx);
    await mac.refresh();
    w.connect();
    await w.nodes[0]!.computer.act(down, null);
    mac.leave();
    await vi.waitFor(() => expect(w.releases).toHaveLength(1));
    expect(w.releases[0]).toEqual([{ type: "up", x: 100, y: 100, button: "left", flags: 0 }]);
    expect(w.stops).toEqual([USE]);
    expect(w.nodeStops()).toBe(1);
    expect(w.pills.at(-1)).toBeNull();
    expect(w.pane().status).toBe("unavailable");
  });

  it("quits only once every node of the run has let go, whatever the row says", async () => {
    const w = world({ setUp: true });
    const mac = new ThisMac(w.ctx);
    await mac.refresh();
    w.connect();
    await w.nodes[0]!.computer.act(down, null);
    let letGo!: () => void;
    w.hands.release.mockImplementationOnce(() => new Promise<void>((resolve) => (letGo = resolve)));
    // The row reset by a gateway switch that stalls: the old node still held a button.
    mac.leave();
    expect(mac.hasRun).toBe(true);
    let quit = false;
    const closing = mac.close().then(() => (quit = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(quit).toBe(false);
    letGo();
    await closing;
    expect(quit).toBe(true);
  });
});
