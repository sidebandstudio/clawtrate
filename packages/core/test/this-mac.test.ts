// This Mac for the bot (this-mac.ts): when the node starts, what the Computer row says, and what
// the pill's Stop ends. The helper and the node are doubles: nothing captures, posts or connects.

import { describe, expect, it, vi } from "vitest";
import { projectDetails } from "../src/actions.ts";
import {
  ComputerRefusal,
  refusalOf,
  REFUSALS,
  type ComputerNodeOptions,
  type HandEvent,
  type Hands,
} from "../src/computer-node.ts";
import type { KeyValueStore } from "../src/host.ts";
import {
  noThisMac,
  isThisMacNote,
  thisMacSetUpKey,
  ThisMac,
  tiedTaskOf,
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
  const goneListeners = new Set<() => void>();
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
    release: vi.fn(async (events: HandEvent[]): Promise<void> => {
      releases.push(events);
    }),
    stop: vi.fn(async (use: string) => void stops.push(use)),
    ask: vi.fn(async () => {
      status.screen = true;
      return { screen: true };
    }),
    close: vi.fn(),
    onGone: (gone: () => void) => {
      goneListeners.add(gone);
      return () => goneListeners.delete(gone);
    },
  } satisfies Hands & { ask(): Promise<{ screen: boolean }>; close(): void };
  const storage = memory();
  if (options.setUp) storage.data.set(thisMacSetUpKey(URL), "1");
  let pane: ThisMacPane = noThisMac;
  const nodes: ComputerNodeOptions[] = [];
  const pills: ({ bot: string | null } | null)[] = [];
  /** Running tasks, each with the node its latest `computer` call was sent to. */
  const tasks: { key: string; bot: string; node: string; endedAt?: number }[] = [];
  const stoppedTasks: string[] = [];
  const notes: string[] = [];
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
      onUse: (use) => void pills.push(use),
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
    tiedTask: (tie) =>
      tiedTaskOf(
        {
          transcripts: Object.fromEntries(
            tasks.map((t) => [
              t.key,
              {
                runs: [
                  {
                    state: "running",
                    steps: [
                      {
                        toolName: "computer",
                        details: { node: t.node },
                        endedAt: t.endedAt ?? Number.MAX_SAFE_INTEGER,
                      },
                    ],
                  },
                ],
              },
            ]),
          ),
          bots: tasks.map((t) => ({ id: t.key.split(":")[1], name: t.bot })),
        } as never,
        tie,
      ),
    stopTask: async (key) => void stoppedTasks.push(key),
    get: () => pane,
    set: (next) => (pane = next),
    startNode: (node) => {
      nodes.push(node);
      return { stop: () => void nodeStops++ };
    },
    note: (words) => void notes.push(words),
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
    notes,
    helperDies: () => goneListeners.forEach((gone) => gone()),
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
    expect(w.storage.data.get(thisMacSetUpKey(URL))).toBe("1");
  });
});

describe("Awake", () => {
  it("waits for the gateway to confirm the pairing, though the app comes to the front meanwhile", async () => {
    const w = world({ setUp: true });
    const mac = new ThisMac(w.ctx);
    await mac.refresh();
    expect(w.nodes).toHaveLength(1);
    // Clawtrate brought to the front during the node's first handshake.
    await mac.refresh();
    expect(w.pane().status).toBe("setting-up");
    w.connect();
    expect(w.pane().status).toBe("awake");
    // The connection lost: no longer Awake until it is confirmed again.
    w.nodes[0]!.onState?.("closed");
    await mac.refresh();
    expect(w.pane().status).toBe("setting-up");
  });

  it("needs what the helper reports for Accessibility and for posting events", async () => {
    for (const missing of ["accessibility", "postEvent"] as const) {
      const w = world({ setUp: true });
      w.status[missing] = false;
      await new ThisMac(w.ctx).refresh();
      expect(w.pane().status).toBe("needs-accessibility");
      expect(w.nodes).toEqual([]);
    }
  });

  it("ends a node the gateway never confirms, though the app came to the front meanwhile", async () => {
    vi.useFakeTimers();
    try {
      const w = world({ setUp: true });
      const mac = new ThisMac(w.ctx);
      await mac.refresh();
      // Clawtrate brought to the front while the node waits for the gateway's answer.
      await mac.refresh();
      expect(w.pane().status).toBe("setting-up");
      await vi.advanceTimersByTimeAsync(30_000);
      expect(w.pane().status).toBe("failed");
      expect(w.nodeStops()).toBe(1);
      // A node confirmed in time is never ended by it.
      const ok = world({ setUp: true });
      await new ThisMac(ok.ctx).refresh();
      ok.connect();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(ok.pane().status).toBe("awake");
      expect(ok.nodeStops()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never starts a saved set-up while this app's own pairing or a scope request waits", async () => {
    const w = world({ setUp: true });
    w.ctx.pairingWaits = () => true;
    await new ThisMac(w.ctx).refresh();
    expect(w.nodes).toEqual([]);
    expect(w.pane().status).toBe("setting-up");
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
    w.tasks.push({ key: "agent:marlow:main", bot: "Marlow", node: "node" });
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
    w.tasks.push({ key: "agent:marlow:main", bot: "Marlow", node: "node" });
    await w.nodes[0]!.computer.snapshot(JSON.stringify({ executionId: USE }), null);
    expect(mac.inUse).toBe(true);
    expect(await mac.stop()).toBe("agent:marlow:main");
    expect(w.stops).toEqual([USE]);
    expect(w.stoppedTasks).toEqual(["agent:marlow:main"]);
    expect(mac.inUse).toBe(false);
  });

  it("names no bot and stops no task for a task that used another computer, though it is the only one in view", async () => {
    const w = world({ setUp: true });
    const mac = new ThisMac(w.ctx);
    await mac.refresh();
    w.connect();
    // Task A uses this Mac from another client, out of view; task B, in view, used another node.
    w.tasks.push({ key: "agent:pip:b", bot: "Pip", node: "another-node" });
    await w.nodes[0]!.computer.snapshot(JSON.stringify({ executionId: USE }), null);
    expect(w.pills.at(-1)).toEqual({ bot: null });
    expect(w.pane()).toEqual({ status: "working", bot: null });
    expect(await mac.stop()).toBeNull();
    expect(w.stops).toEqual([USE]);
    expect(w.stoppedTasks).toEqual([]);
  });

  it("names the bot once a later call is tied to its task", async () => {
    const w = world({ setUp: true });
    const mac = new ThisMac(w.ctx);
    await mac.refresh();
    w.connect();
    const shot = JSON.stringify({ executionId: USE });
    await w.nodes[0]!.computer.snapshot(shot, null);
    expect(w.pills.at(-1)).toEqual({ bot: null });
    // The first call's result came back naming this node.
    w.tasks.push({ key: "agent:marlow:main", bot: "Marlow", node: "node" });
    await w.nodes[0]!.computer.snapshot(shot, null);
    expect(w.pills.at(-1)).toEqual({ bot: "Marlow" });
  });

  it("posts the bot's input only once the host's pill is on the screen", async () => {
    const w = world({ setUp: true });
    const mac = new ThisMac(w.ctx);
    await mac.refresh();
    w.connect();
    let up!: (shown: boolean) => void;
    w.ctx.host.onUse = (use) => {
      w.pills.push(use);
      return use ? new Promise<boolean>((resolve) => (up = resolve)) : undefined;
    };
    await w.nodes[0]!.computer.snapshot(JSON.stringify({ executionId: USE }), null);
    const press = w.nodes[0]!.computer.act(
      JSON.stringify({
        action: "left_mouse_down",
        executionId: USE,
        x: 100,
        y: 100,
        refWidth: 1440,
        displayFrameId: "d1:0,0,1440x900:1440x900:r1440",
      }),
      null,
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    expect(w.posts).toEqual([]);
    up(true);
    await press;
    expect(w.posts).toHaveLength(1);
    await w.nodes[0]!.computer.close();
  });

  it("F-680: waits for the pill naming the bot, though the generic one it replaced closes before either shows", async () => {
    const w = world({ setUp: true });
    const mac = new ThisMac(w.ctx);
    await mac.refresh();
    w.connect();
    const ups: ((shown: boolean) => void)[] = [];
    w.ctx.host.onUse = (use) => {
      w.pills.push(use);
      return use ? new Promise<boolean>((resolve) => void ups.push(resolve)) : undefined;
    };
    const shot = JSON.stringify({ executionId: USE });
    await w.nodes[0]!.computer.snapshot(shot, null);
    const press = w.nodes[0]!.computer.act(
      JSON.stringify({
        action: "left_mouse_down",
        executionId: USE,
        x: 100,
        y: 100,
        refWidth: 1440,
        displayFrameId: "d1:0,0,1440x900:1440x900:r1440",
      }),
      null,
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    // A later call of the same use is tied to its task, so a pill naming the bot takes the place
    // of the generic one, and the generic one's window closes while the new one is still loading.
    w.tasks.push({ key: "agent:marlow:main", bot: "Marlow", node: "node" });
    await w.nodes[0]!.computer.snapshot(shot, null);
    expect(w.pills.slice(-2)).toEqual([{ bot: null }, { bot: "Marlow" }]);
    ups[0]!(false);
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    expect(w.posts).toEqual([]);
    ups[1]!(true);
    await press;
    expect(w.posts).toHaveLength(1);
    await w.nodes[0]!.computer.close();
  });

  it.each([true, false])(
    "F-680: a pill put up in place of a shown one while the input reads the permissions is waited for too (shows: %s)",
    async (shows) => {
      const w = world({ setUp: true });
      const mac = new ThisMac(w.ctx);
      await mac.refresh();
      w.connect();
      const ups: ((shown: boolean) => void)[] = [];
      w.ctx.host.onUse = (use) => {
        w.pills.push(use);
        return use ? new Promise<boolean>((resolve) => void ups.push(resolve)) : undefined;
      };
      const shot = JSON.stringify({ executionId: USE });
      await w.nodes[0]!.computer.snapshot(shot, null);
      ups[0]!(true);
      // The input's own read of the permissions is held, after the generic pill showed.
      let answer!: () => void;
      w.hands.status.mockImplementationOnce(
        () =>
          new Promise((resolve) => (answer = () => resolve({ ...w.status, desktop: "unlocked" }))),
      );
      const press = w.nodes[0]!.computer.act(
        JSON.stringify({
          action: "left_mouse_down",
          executionId: USE,
          x: 100,
          y: 100,
          refWidth: 1440,
          displayFrameId: "d1:0,0,1440x900:1440x900:r1440",
        }),
        null,
      );
      await vi.waitFor(() => expect(answer).toBeDefined());
      w.tasks.push({ key: "agent:marlow:main", bot: "Marlow", node: "node" });
      await w.nodes[0]!.computer.snapshot(shot, null);
      expect(w.pills.slice(-2)).toEqual([{ bot: null }, { bot: "Marlow" }]);
      answer();
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
      expect(w.posts).toEqual([]);
      ups[1]!(shows);
      if (shows) await press;
      else
        await expect(press).rejects.toThrow(
          /^COMPUTER_REFUSED: this Mac could not show the person its Stop/,
        );
      expect(w.posts).toHaveLength(shows ? 1 : 0);
      await w.nodes[0]!.computer.close();
    },
  );
});

describe("what ties a use to its task", () => {
  const running = (node: string, endedAt = 200) => ({
    runs: [{ state: "running", steps: [{ toolName: "computer", details: { node }, endedAt }] }],
  });
  const bots = [
    { id: "marlow", name: "Marlow" },
    { id: "pip", name: "Pip" },
  ];
  const state = (transcripts: Record<string, unknown>) => ({ transcripts, bots }) as never;

  it("keeps the node a computer call's result names, which the tie reads", () => {
    expect(projectDetails({ node: "node", action: "screenshot" })).toMatchObject({ node: "node" });
  });

  it("is the task the call named, before anything else", () => {
    const s = state({ "agent:pip:x": running("another"), "agent:marlow:y": running("node") });
    expect(tiedTaskOf(s, { sessionKey: "agent:pip:x", nodeId: "node", since: 100 })).toEqual({
      key: "agent:pip:x",
      bot: "Pip",
    });
  });

  it("is otherwise the one running task whose latest computer call went to this node", () => {
    expect(
      tiedTaskOf(state({ "agent:marlow:y": running("node") }), {
        sessionKey: null,
        nodeId: "node",
        since: 100,
      }),
    ).toEqual({ key: "agent:marlow:y", bot: "Marlow" });
    expect(
      tiedTaskOf(state({ "agent:pip:b": running("another") }), {
        sessionKey: null,
        nodeId: "node",
        since: 100,
      }),
    ).toBeNull();
    expect(
      tiedTaskOf(state({ "agent:marlow:y": running("node"), "agent:pip:z": running("node") }), {
        sessionKey: null,
        nodeId: "node",
        since: 100,
      }),
    ).toBeNull();
  });

  it("is never a task whose computer call was answered before this use began", () => {
    // A task that used this node earlier, still running; a second task's use begins at 100.
    const earlier = state({ "agent:marlow:y": running("node", 50) });
    expect(tiedTaskOf(earlier, { sessionKey: null, nodeId: "node", since: 100 })).toBeNull();
    // Once the second task's own call is answered, it is that task.
    const both = state({
      "agent:marlow:y": running("node", 50),
      "agent:pip:z": running("node", 150),
    });
    expect(tiedTaskOf(both, { sessionKey: null, nodeId: "node", since: 100 })).toEqual({
      key: "agent:pip:z",
      bot: "Pip",
    });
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
    w.hands.release.mockImplementationOnce(
      () => new Promise<void>((resolve) => (letGo = () => resolve())),
    );
    // The row reset by a gateway switch that stalls: the old node still held a button.
    mac.leave();
    expect(mac.hasRun).toBe(true);
    let quit = false;
    const closing = mac.close().then(() => (quit = true));
    await new Promise<void>((resolve) => setTimeout(() => resolve(), 20));
    expect(quit).toBe(false);
    letGo();
    await closing;
    expect(quit).toBe(true);
  });
});

describe("a helper that dies", () => {
  it("ends the use at once: the pill comes down and what was held is let go", async () => {
    const w = world({ setUp: true });
    const mac = new ThisMac(w.ctx);
    await mac.refresh();
    w.connect();
    await w.nodes[0]!.computer.act(
      JSON.stringify({
        action: "left_mouse_down",
        executionId: USE,
        x: 100,
        y: 100,
        refWidth: 1440,
        displayFrameId: "d1:0,0,1440x900:1440x900:r1440",
      }),
      null,
    );
    expect(w.pills.at(-1)).toEqual({ bot: null });
    w.helperDies();
    await vi.waitFor(() => expect(w.pills.at(-1)).toBeNull());
    expect(mac.inUse).toBe(false);
    expect(w.releases).toHaveLength(1);
    expect(w.pane().status).toBe("awake");
  });
});

describe("the set-up's notes", () => {
  it("say each step in fixed words: permissions, the app's own wait, the code, the socket, the answer", async () => {
    const w = world();
    const mac = new ThisMac(w.ctx);
    await mac.refresh();
    await mac.press();
    w.nodes[0]!.onState?.("socket-open");
    w.nodes[0]!.onState?.("connect-unmade");
    w.nodes[0]!.onState?.("closed", { by: "the node", code: 1008, connectSent: false });
    w.nodes[0]!.onState?.("socket-open");
    w.nodes[0]!.onState?.("closed", { by: "the gateway", code: 1013, connectSent: true });
    w.nodes[0]!.onState?.("socket-open");
    w.connect();
    w.nodes[0]!.onState?.("closed", { by: "the gateway", code: 1006, connectSent: true });
    expect(w.notes).toEqual([
      "the row's press starts the set-up",
      "the helper reads Screen Recording as granted",
      "the helper reads Accessibility as granted",
      "the helper reads posting events as granted",
      "the app reads Accessibility as granted",
      "nothing of the app's own pairing waits",
      "the node's setup code was made",
      "the node starts with its setup code",
      "the node's socket opened",
      "the node could not make its connect",
      "the node's socket closed before the gateway answered: by the node, code 1008, its connect not sent",
      "the node's socket opened",
      "the node's socket closed before the gateway answered: by the gateway, code 1013, its connect sent",
      "the node's socket opened",
      "the gateway confirmed the node's pairing",
      "the node's connection closed",
    ]);
    expect(w.notes.every(isThisMacNote)).toBe(true);
    expect(isThisMacNote("the node's socket closed before the gateway answered: by me")).toBe(
      false,
    );
  });

  it("say each call the gateway sent the node, how it was answered, and a bot's use", async () => {
    const w = world({ setUp: true });
    await new ThisMac(w.ctx).refresh();
    w.connect();
    const node = w.nodes[0]!;
    const snapshot = { command: "screen.snapshot", action: null } as const;
    const click = { command: "computer.act", action: "left_click" } as const;
    node.onInvoke?.(snapshot, null);
    w.tasks.push({ key: "agent:marlow:main", bot: "Marlow", node: "node" });
    await node.computer.snapshot(JSON.stringify({ executionId: USE }), null);
    node.onInvoke?.(snapshot, "answered");
    node.onInvoke?.(click, null);
    node.onInvoke?.(click, refusalOf(REFUSALS.ownWindow()));
    node.onInvoke?.({ command: "computer.act", action: "type" }, null);
    node.onInvoke?.({ command: "computer.act", action: "type" }, refusalOf(REFUSALS.ownFocus()));
    await node.computer.close();
    expect(w.notes.slice(-8)).toEqual([
      "the gateway invoked screen.snapshot",
      "a bot took the computer",
      "the node answered screen.snapshot",
      "the gateway invoked computer.act left_click",
      "the node refused computer.act left_click: COMPUTER_REFUSED, the point is on Clawtrate's own window",
      "the gateway invoked computer.act type",
      "the node refused computer.act type: COMPUTER_REFUSED, Clawtrate is in front for typing",
      "the bot's use of the computer ended",
    ]);
    expect(w.notes.every(isThisMacNote)).toBe(true);
    // A refusal's own words never pass for a note.
    expect(
      isThisMacNote("the node refused computer.act left_click: COMPUTER_REFUSED: that point"),
    ).toBe(false);
  });

  it("name each refusal by its fixed kind: the helper's, a bad request, an action that failed", () => {
    expect(refusalOf(REFUSALS.unchecked())).toEqual({
      code: "COMPUTER_REFUSED",
      kind: "the point could not be checked against Clawtrate's windows",
    });
    expect(refusalOf(REFUSALS.locked()).kind).toBe("the desktop is locked");
    expect(
      refusalOf(
        new ComputerRefusal(
          "INVALID_REQUEST",
          "INVALID_REQUEST: coordinate is outside the captured screen",
        ),
      ),
    ).toEqual({ code: "INVALID_REQUEST", kind: "a point off the captured screen" });
    expect(
      refusalOf(new ComputerRefusal("INVALID_REQUEST", "COMPUTER_INVALID_REQUEST: invalid x")),
    ).toEqual({
      code: "COMPUTER_INVALID_REQUEST",
      kind: "an invalid request",
    });
    expect(
      refusalOf(new ComputerRefusal("UNAVAILABLE", "UNAVAILABLE: computer action failed")).kind,
    ).toBe("the action failed");
  });

  it("tell a pairing that waits for an approval from a refused one", async () => {
    for (const [state, said] of [
      ["pairing-waits", "the gateway waits for an approval of the node's pairing"],
      ["pairing-refused", "the gateway refused the node's pairing"],
    ] as const) {
      const w = world({ setUp: true });
      await new ThisMac(w.ctx).refresh();
      w.nodes[0]!.onState?.(state);
      expect(w.notes.at(-1)).toBe(said);
      expect(w.pane().status).toBe("failed");
    }
  });
});

describe("one node, and only while the person is here (review A2)", () => {
  /** Holds every storage read until the test lets it go, in order. */
  const held = (w: ReturnType<typeof world>) => {
    const waiting: (() => void)[] = [];
    const get = w.storage.get;
    w.ctx.storage = {
      ...w.storage,
      get: (key) => new Promise((resolve) => waiting.push(() => resolve(get(key)))),
    };
    return {
      count: () => waiting.length,
      next: async (n: number) => {
        await vi.waitFor(() => expect(waiting.length).toBeGreaterThanOrEqual(n));
        waiting[n - 1]!();
      },
    };
  };

  it("starts nothing when the app leaves the gateway during a saved set-up's read", async () => {
    const w = world({ setUp: true });
    const reads = held(w);
    const mac = new ThisMac(w.ctx);
    const refreshed = mac.refresh();
    await reads.next(1); // refresh's read of the saved set-up
    await vi.waitFor(() => expect(reads.count()).toBe(2)); // pair's read, under way
    mac.leave();
    await reads.next(2);
    await refreshed;
    expect(w.nodes).toEqual([]);
  });

  it("starts one node for two refreshes that overlap, and Stop reaches it", async () => {
    const w = world({ setUp: true });
    const reads = held(w);
    const mac = new ThisMac(w.ctx);
    const first = mac.refresh();
    await reads.next(1);
    await vi.waitFor(() => expect(reads.count()).toBe(2)); // the first is pairing
    const second = mac.refresh(); // the app brought to the front meanwhile
    await reads.next(3);
    await reads.next(2);
    for (let n = 4; n <= 6; n++) if (reads.count() >= n) await reads.next(n);
    await Promise.all([first, second]);
    expect(w.nodes).toHaveLength(1);
    w.connect();
    await w.nodes[0]!.computer.snapshot(JSON.stringify({ executionId: USE }), null);
    await mac.stop();
    expect(w.stops).toContain(USE);
  });
});

describe("one setup code for one set-up (review A2)", () => {
  it("asks the gateway once though the row is read again while the code is on its way", async () => {
    const w = world();
    let give: (code: string) => void = () => {};
    w.ctx.nodeCode = vi.fn(() => new Promise<string | null>((resolve) => (give = resolve)));
    const mac = new ThisMac(w.ctx);
    await mac.refresh();
    const pressed = mac.press();
    await vi.waitFor(() => expect(w.ctx.nodeCode).toHaveBeenCalledTimes(1));
    const again = mac.refresh(); // the app brought to the front meanwhile
    // Long enough for that read to reach its own pairing, were it to start one.
    await new Promise<void>((resolve) => setTimeout(() => resolve(), 20));
    give("code");
    await Promise.all([pressed, again]);
    expect(w.ctx.nodeCode).toHaveBeenCalledTimes(1);
    expect(w.nodes).toHaveLength(1);
  });
});

describe("the person's yes is for one gateway (review A3)", () => {
  const OTHER = "ws://127.0.0.1:18790";

  it("set up on one gateway asks another for nothing, and a refusal asks again only on a press", async () => {
    const w = world();
    let here = URL;
    let id = "gw-a";
    w.ctx.gatewayHere = () => here;
    w.ctx.gatewayId = () => id;
    const mac = new ThisMac(w.ctx);
    await mac.refresh();
    await mac.press();
    w.connect();
    expect(w.pane().status).toBe("awake");
    expect(w.ctx.nodeCode).toHaveBeenCalledTimes(1);
    // Another local gateway: its row is Not set up, and nothing is asked of it.
    mac.leave();
    here = OTHER;
    id = "gw-b";
    await mac.refresh();
    expect(w.pane().status).toBe("off");
    expect(w.nodes).toHaveLength(1);
    expect(w.ctx.nodeCode).toHaveBeenCalledTimes(1);
    // Back on the first, which refuses its saved node: no new code without a press there.
    mac.leave();
    here = URL;
    id = "gw-a";
    await mac.refresh();
    expect(w.nodes).toHaveLength(2);
    w.nodes[1]!.onState?.("pairing-refused");
    expect(w.pane().status).toBe("failed");
    await mac.refresh();
    expect(w.ctx.nodeCode).toHaveBeenCalledTimes(1);
    expect(w.pane().status).toBe("failed");
    expect(w.nodes).toHaveLength(2);
    await mac.press();
    expect(w.ctx.nodeCode).toHaveBeenCalledTimes(2);
  });
});

describe("Stop never aborts another task (review A4)", () => {
  it("a task that used the node before this use began is not this use's task", async () => {
    const w = world({ setUp: true });
    const mac = new ThisMac(w.ctx);
    await mac.refresh();
    w.connect();
    // Marlow's task used this node earlier and is still running; another task takes it now.
    w.tasks.push({ key: "agent:marlow:main", bot: "Marlow", node: "node", endedAt: 0 });
    await w.nodes[0]!.computer.snapshot(JSON.stringify({ executionId: USE }), null);
    expect(w.pills.at(-1)).toEqual({ bot: null });
    expect(await mac.stop()).toBeNull();
    expect(w.stoppedTasks).toEqual([]);
    expect(w.stops).toContain(USE);
  });
});

describe("the row after a use (review B3)", () => {
  it("never says Awake over a permission taken away during the use, and reads it again", async () => {
    const w = world({ setUp: true });
    const mac = new ThisMac(w.ctx);
    await mac.refresh();
    w.connect();
    await w.nodes[0]!.computer.snapshot(JSON.stringify({ executionId: USE }), null);
    expect(w.pane().status).toBe("working");
    // Screen Recording taken away while the bot works: its next picture finds it missing.
    w.status.screen = false;
    await w.nodes[0]!.computer.snapshot(JSON.stringify({ executionId: USE }), null).catch(() => {});
    expect(w.pane().status).toBe("needs-screen");
    const reads = w.hands.status.mock.calls.length;
    await w.nodes[0]!.computer.close();
    expect(w.pane().status).toBe("needs-screen");
    // The end of the use reads the state again: still missing, still said.
    await vi.waitFor(() => expect(w.hands.status.mock.calls.length).toBeGreaterThan(reads));
    await new Promise<void>((resolve) => setTimeout(() => resolve(), 0));
    expect(w.pane().status).toBe("needs-screen");
  });
});
