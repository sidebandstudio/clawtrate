// This computer as a bot's computer (computer-node.ts): the rules over what a bot may see and do
// here, each against a double of the native helper that records what it was asked, refuses an
// event the way the helper's own checks would, and captures, clicks and types nothing.

import { afterEach, describe, expect, it, vi } from "vitest";
import { toBase64, utf8Bytes } from "../src/bytes.ts";
import {
  capturedSize,
  ComputerRefusal,
  frameId,
  MAX_STOPPED_USES,
  setupCodeToken,
  ThisComputer,
  toGlobal,
  type ComputerUse,
  type Display,
  type HandEvent,
  type HandRefusal,
  type Hands,
  type MissingPermission,
} from "../src/computer-node.ts";

const OWN = 501;
const DISPLAY: Display = {
  id: 1,
  x: 0,
  y: 0,
  width: 1440,
  height: 900,
  sourceWidth: 2880,
  sourceHeight: 1800,
};
const OTHER_DISPLAY: Display = { ...DISPLAY, id: 2, x: 1440 };
const REF = 1200;
const FRAME = frameId(DISPLAY, REF);
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";

type Status = Awaited<ReturnType<Hands["status"]>>;
type Post = { event: HandEvent; use: string; exclude: number[]; at: number };

function hands(overrides: { status?: Partial<Status>; cursor?: { x: number; y: number } } = {}) {
  const posts: Post[] = [];
  const releases: HandEvent[][] = [];
  const calls: string[] = [];
  const captures: Parameters<Hands["capture"]>[0][] = [];
  /** What the helper's own check says about the post with this index, or a death. */
  let verdict: (index: number, event: HandEvent) => HandRefusal | "die" | null = () => null;
  let gate: { index: number; open: Promise<void> } | null = null;
  let releaseFailures = 0;
  const double = {
    status: vi.fn(async () => ({
      screen: true,
      accessibility: true,
      postEvent: true,
      desktop: "unlocked" as const,
      ...overrides.status,
    })),
    displays: vi.fn(async () => [DISPLAY, OTHER_DISPLAY]),
    capture: vi.fn(async (request: Parameters<Hands["capture"]>[0]) => {
      captures.push(request);
      return { base64: "AAAA" };
    }),
    cursor: vi.fn(async () => overrides.cursor ?? { x: 1000, y: 400 }),
    post: vi.fn(async (event: HandEvent, guard: { use: string; exclude: number[] }) => {
      const index = posts.length;
      calls.push("post");
      posts.push({ event, ...guard, at: Date.now() });
      if (gate?.index === index) await gate.open;
      const said = verdict(index, event);
      if (said === "die") throw new Error("the computer helper ended");
      return { refused: said };
    }),
    release: vi.fn(async (events: HandEvent[]) => {
      calls.push("release");
      if (releaseFailures-- > 0) throw new Error("the computer helper ended");
      releases.push(events);
    }),
    stop: vi.fn(async () => {
      calls.push("stop");
    }),
  } satisfies Hands;
  return {
    double,
    posts,
    releases,
    calls,
    captures,
    judge(next: typeof verdict) {
      verdict = next;
    },
    /** The post with this index waits until the returned function is called. */
    hold(index: number) {
      let open!: () => void;
      gate = { index, open: new Promise((resolve) => (open = resolve)) };
      return () => open();
    },
    failReleases(count: number) {
      releaseFailures = count;
    },
  };
}

const computers: ThisComputer[] = [];
afterEach(async () => {
  for (const computer of computers.splice(0)) await computer.close();
});

function computer(
  h: ReturnType<typeof hands>,
  seen: { uses?: (ComputerUse | null)[]; missing?: MissingPermission[] } = {},
) {
  const made = new ThisComputer({
    hands: h.double,
    ownPids: () => [OWN],
    onUse: (use) => void seen.uses?.push(use),
    onPermission: (missing) => seen.missing?.push(missing),
  });
  computers.push(made);
  return made;
}

const act = (params: Record<string, unknown>) => JSON.stringify(params);
const at = (x: number, y: number) => ({ x, y, refWidth: REF, displayFrameId: FRAME });
const click = (use = A) => act({ action: "left_click", executionId: use, ...at(800, 300) });
const drag = (use = A) =>
  act({ action: "left_click_drag", executionId: use, fromX: 100, fromY: 100, ...at(700, 400) });

async function refusal(work: Promise<unknown>): Promise<ComputerRefusal> {
  const error = await work.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(ComputerRefusal);
  return error as ComputerRefusal;
}

describe("every event is checked where it is posted", () => {
  it("carries its use and Clawtrate's processes to the helper with each event, one at a time", async () => {
    const h = hands();
    await computer(h).act(drag(), null);
    expect(h.posts).toHaveLength(26);
    for (const post of h.posts) expect([post.use, post.exclude]).toEqual([A, [OWN]]);
  });

  it("stops a batch at the event the screen locked before, and lets go of what it held", async () => {
    const h = hands();
    h.judge((index) => (index === 5 ? "locked" : null));
    const c = computer(h);
    expect((await refusal(c.act(drag(), null))).message).toMatch(/^COMPUTER_DESKTOP_LOCKED:/);
    expect(h.posts).toHaveLength(6);
    // The button that went down is let go where the pointer last went, a point that passed.
    const last = h.posts[4]!.event as { x: number; y: number };
    expect(h.releases).toEqual([[{ type: "up", button: "left", flags: 0, x: last.x, y: last.y }]]);
  });

  it("refuses a capture the helper finds locked, and one whose state it can't read", async () => {
    for (const words of ["locked", "unknown"]) {
      const h = hands();
      h.double.capture.mockRejectedValueOnce(new Error(words));
      const shot = await refusal(computer(h).snapshot(act({ executionId: A }), null));
      expect(shot.message).toMatch(
        words === "locked" ? /^COMPUTER_DESKTOP_LOCKED:/ : /^COMPUTER_DESKTOP_UNKNOWN:/,
      );
    }
  });

  it("refuses a screenshot and input on a screen already locked, before asking the helper anything", async () => {
    const h = hands({ status: { desktop: "locked" } });
    const c = computer(h);
    await refusal(c.snapshot(act({ executionId: A }), null));
    await refusal(c.act(click(), null));
    expect(h.captures).toEqual([]);
    expect(h.posts).toEqual([]);
  });
});

describe("Clawtrate's own windows", () => {
  it("refuses the drop when a Clawtrate window has come under it, and lets go short of it", async () => {
    const h = hands();
    h.judge((_index, event) => (event.type === "up" ? "own-window" : null));
    const c = computer(h);
    const refused = await refusal(c.act(drag(), null));
    expect(refused.message).toMatch(/^COMPUTER_REFUSED: that point is on Clawtrate's own window/);
    const lastDrag = h.posts.at(-2)!.event as { x: number; y: number };
    expect(h.releases).toEqual([
      [{ type: "up", button: "left", flags: 0, x: lastDrag.x, y: lastDrag.y }],
    ]);
  });

  it("stops keys at the one Clawtrate came forward for, and nothing after it is posted", async () => {
    const h = hands();
    h.judge((index) => (index === 2 ? "own-focus" : null));
    const c = computer(h);
    const refused = await refusal(
      c.act(act({ action: "key", executionId: A, keys: "a b c" }), null),
    );
    expect(refused.message).toMatch(/^COMPUTER_REFUSED: Clawtrate is the app in front/);
    expect(h.posts).toHaveLength(3);
  });

  it("refuses a key whose recipient became Clawtrate while it was being sent, and stops there", async () => {
    // The second key is under way in the helper when Clawtrate comes forward: its own check,
    // made as it is posted, answers that, and nothing after it goes.
    const h = hands();
    let forward = false;
    h.judge((index) => (forward && index >= 2 ? "own-focus" : null));
    const open = h.hold(2);
    const c = computer(h);
    const typing = c.act(act({ action: "key", executionId: A, keys: "a b c" }), null);
    await vi.waitFor(() => expect(h.posts).toHaveLength(3));
    forward = true;
    open();
    const refused = await refusal(typing);
    expect(refused.message).toMatch(/^COMPUTER_REFUSED: Clawtrate is the app in front/);
    expect(h.posts).toHaveLength(3);
  });

  it("refuses an event the helper could not check, and posts nothing after it", async () => {
    const h = hands();
    h.judge((index) => (index === 1 ? "unchecked" : null));
    const c = computer(h);
    const refused = await refusal(
      c.act(act({ action: "key", executionId: A, keys: "a b c" }), null),
    );
    expect(refused.message).toMatch(/^COMPUTER_REFUSED: this Mac could not check/);
    expect(h.posts).toHaveLength(2);
  });

  it("leaves them out of every screenshot", async () => {
    const h = hands();
    await computer(h).snapshot(act({ executionId: A, maxWidth: REF }), null);
    expect(h.captures.map((c) => c.exclude)).toEqual([[OWN]]);
  });
});

describe("Stop", () => {
  it("tells the helper first, so nothing queued behind the event under way is posted", async () => {
    const h = hands();
    const uses: (ComputerUse | null)[] = [];
    const c = computer(h, { uses });
    const open = h.hold(1);
    const first = c.act(drag(), "agent:marlow:task-1");
    const queued = c.act(click(), "agent:marlow:task-1");
    await vi.waitFor(() => expect(h.posts).toHaveLength(2));
    const stopping = c.stop();
    await vi.waitFor(() => expect(h.double.stop).toHaveBeenCalledWith(A));
    open();
    expect(await stopping).toBe("agent:marlow:task-1");
    expect((await refusal(first)).message).toMatch(/^COMPUTER_EXECUTION_CLOSED:/);
    expect((await refusal(queued)).message).toMatch(/^COMPUTER_EXECUTION_CLOSED:/);
    // The in-flight event was the last post; the button it pressed was let go.
    expect(h.calls.slice(h.calls.indexOf("stop"))).toEqual(["stop", "release"]);
    expect(h.posts).toHaveLength(2);
    expect(uses.at(-1)).toBeNull();
  });

  it("Stop and quit while a native request is under way: nothing more is posted, and all is let go", async () => {
    const h = hands();
    const c = computer(h);
    const open = h.hold(1);
    const dragging = c.act(drag(), "agent:marlow:task-1");
    await vi.waitFor(() => expect(h.posts).toHaveLength(2));
    // The person's Stop and the app's quit both come while the press is still with the helper.
    const stopping = c.stop();
    const closing = c.close();
    await vi.waitFor(() => expect(h.double.stop).toHaveBeenCalledWith(A));
    open();
    await Promise.all([stopping, closing]);
    expect((await refusal(dragging)).message).toMatch(/^COMPUTER_EXECUTION_CLOSED:/);
    expect(h.posts).toHaveLength(2);
    expect(h.calls.indexOf("stop")).toBeLessThan(h.calls.indexOf("release"));
    expect(h.releases.flat().some((event) => event.type === "up")).toBe(true);
  });

  it("lets go of a press whose post was under way when Stop came", async () => {
    const h = hands();
    const c = computer(h);
    const open = h.hold(0);
    const down = c.act(act({ action: "left_mouse_down", executionId: A, ...at(800, 300) }), null);
    await vi.waitFor(() => expect(h.posts).toHaveLength(1));
    const stopping = c.stop();
    open();
    await stopping;
    await down.catch(() => {});
    expect(h.releases).toEqual([[{ type: "up", button: "left", flags: 0, x: 960, y: 360 }]]);
  });

  it("remembers every stopped use, so an older one can't come back after a newer Stop", async () => {
    const h = hands();
    const c = computer(h);
    await c.snapshot(act({ executionId: A }), null);
    await c.stop();
    await c.snapshot(act({ executionId: B }), null);
    await c.stop();
    expect((await refusal(c.act(click(A), null))).message).toMatch(/^COMPUTER_EXECUTION_CLOSED:/);
    expect((await refusal(c.snapshot(act({ executionId: B }), null))).message).toMatch(
      /^COMPUTER_EXECUTION_CLOSED:/,
    );
    expect(MAX_STOPPED_USES).toBeGreaterThanOrEqual(16);
  });

  it("keeps the computer busy until the stopped use has let go", async () => {
    const h = hands();
    const c = computer(h);
    await c.act(act({ action: "left_mouse_down", executionId: A, ...at(800, 300) }), null);
    let letGo!: () => void;
    h.double.release.mockImplementationOnce(
      () => new Promise<void>((resolve) => (letGo = resolve)),
    );
    const stopping = c.stop();
    await vi.waitFor(() => expect(h.double.release).toHaveBeenCalled());
    expect((await refusal(c.snapshot(act({ executionId: B }), null))).message).toMatch(
      /^COMPUTER_HOST_BUSY:/,
    );
    letGo();
    await stopping;
    await c.snapshot(act({ executionId: B }), null);
  });
});

describe("the pill", () => {
  /** A computer whose host puts up a pill for each use: `up(true)` shows it, `up(false)` closes it first. */
  function withPill(h: ReturnType<typeof hands>) {
    const pill = { up: (_shown: boolean) => {} };
    const made = new ThisComputer({
      hands: h.double,
      ownPids: () => [OWN],
      onUse: (use) => (use ? new Promise<boolean>((resolve) => (pill.up = resolve)) : undefined),
    });
    computers.push(made);
    return { computer: made, pill };
  }

  it("is on the screen before any input of its use is posted", async () => {
    const h = hands();
    const { computer: c, pill } = withPill(h);
    const press = c.act(click(), null);
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    expect(h.posts).toEqual([]);
    pill.up(true);
    await press;
    expect(h.posts).toHaveLength(2);
  });

  it("F-680: a pill that closes before it shows fails the input with a reason, and nothing is posted", async () => {
    const h = hands();
    const { computer: c, pill } = withPill(h);
    const press = c.act(click(), null);
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    pill.up(false);
    expect((await refusal(press)).message).toMatch(
      /^COMPUTER_REFUSED: this Mac could not show the person its Stop/,
    );
    expect(h.posts).toEqual([]);
  });

  it("is not waited for past a Stop: the use ends with nothing posted", async () => {
    const h = hands();
    const { computer: c } = withPill(h);
    const press = c.act(click(), null);
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    await c.stop();
    expect((await refusal(press)).message).toMatch(/^COMPUTER_EXECUTION_CLOSED:/);
    expect(h.posts).toEqual([]);
  });
});

describe("what is held is let go however a use ends", () => {
  it("when the helper dies part way, on a fresh helper if the first release fails too", async () => {
    const h = hands();
    h.judge((index) => (index === 3 ? "die" : null));
    h.failReleases(1);
    const c = computer(h);
    expect((await refusal(c.act(drag(), null))).message).toMatch(/^UNAVAILABLE:/);
    expect(h.double.release).toHaveBeenCalledTimes(2);
    expect(h.releases).toHaveLength(1);
  });

  it("when the gateway's connection drops (close), with a button held across turns", async () => {
    const h = hands();
    const c = computer(h);
    await c.act(act({ action: "left_mouse_down", executionId: A, ...at(800, 300) }), null);
    await c.act(act({ action: "mouse_move", executionId: A, ...at(900, 300) }), null);
    await c.close();
    expect(h.releases).toEqual([[{ type: "up", button: "left", flags: 0, x: 1080, y: 360 }]]);
    expect(c.use).toBeNull();
  });

  it("when its execution goes quiet", async () => {
    vi.useFakeTimers();
    try {
      const h = hands();
      const c = new ThisComputer({ hands: h.double, ownPids: () => [OWN], idleMs: 1000 });
      computers.push(c);
      await c.act(act({ action: "left_mouse_down", executionId: A, ...at(800, 300) }), null);
      await vi.advanceTimersByTimeAsync(1001);
      expect(c.use).toBeNull();
      expect(h.releases).toHaveLength(1);
      await c.snapshot(act({ executionId: B }), null);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("one bot uses the computer at a time", () => {
  it("tells a second execution it is busy until the first closes", async () => {
    const h = hands();
    const uses: (ComputerUse | null)[] = [];
    const c = computer(h, { uses });
    await c.snapshot(act({ executionId: A }), "agent:marlow:task-1");
    expect(
      (await refusal(c.snapshot(act({ executionId: B }), "agent:pip:task-2"))).message,
    ).toMatch(/^COMPUTER_HOST_BUSY:/);
    await refusal(c.act(click(B), null));
    await refusal(c.snapshot(act({}), null));
    expect(await c.act(act({ action: "__close_execution", executionId: A }), null)).toEqual({
      ok: true,
    });
    await c.snapshot(act({ executionId: B }), "agent:pip:task-2");
    expect(uses).toEqual([
      { executionId: A, sessionKey: "agent:marlow:task-1" },
      null,
      { executionId: B, sessionKey: "agent:pip:task-2" },
    ]);
  });
});

describe("a missing permission", () => {
  it("is answered with its code and reported to the host", async () => {
    const missing: MissingPermission[] = [];
    const noScreen = computer(hands({ status: { screen: false } }), { missing });
    expect((await refusal(noScreen.snapshot(act({ executionId: A }), null))).message).toMatch(
      /^SCREEN_RECORDING_REQUIRED:/,
    );
    await noScreen.close();
    const noHands = computer(hands({ status: { accessibility: false } }), { missing });
    expect((await refusal(noHands.act(click(B), null))).message).toMatch(
      /^ACCESSIBILITY_REQUIRED:/,
    );
    const noPost = computer(hands({ status: { postEvent: false } }), { missing });
    expect((await refusal(noPost.act(click(C), null))).message).toMatch(/^POST_EVENT_REQUIRED:/);
    expect(missing).toEqual(["screen", "accessibility", null]);
  });
});

describe("the frame and geometry checks", () => {
  it("fits the picture's longest edge to the reference width, so a tall display maps true", () => {
    const tall: Display = {
      id: 3,
      x: 0,
      y: 0,
      width: 1080,
      height: 1920,
      sourceWidth: 1080,
      sourceHeight: 1920,
    };
    expect(capturedSize(tall, 1200)).toEqual({ width: 675, height: 1200 });
    expect(capturedSize(DISPLAY, 1200)).toEqual({ width: 1200, height: 750 });
    // The bottom-right pixel of the delivered tall picture is the display's bottom-right corner.
    expect(toGlobal(tall, 1200, 674, 1199)).toEqual({ x: 1078.4, y: 1918.4 });
    expect(toGlobal(DISPLAY, REF, 600, 375)).toEqual({ x: 720, y: 450 });
  });

  it("refuses a stale frame and a point far outside", async () => {
    const h = hands();
    const c = computer(h);
    const stale = await refusal(
      c.act(
        act({
          action: "left_click",
          executionId: A,
          x: 10,
          y: 10,
          refWidth: 1000,
          displayFrameId: FRAME,
        }),
        null,
      ),
    );
    expect(stale.message).toMatch(/changed since the screenshot/);
    const outside = await refusal(
      c.act(act({ action: "left_click", executionId: A, ...at(1300, 10) }), null),
    );
    expect(outside.message).toMatch(/outside the captured screen/);
    expect(h.posts).toEqual([]);
  });

  it("refuses a press or a scroll without a point while the pointer is on another display", async () => {
    const h = hands({ cursor: { x: 2000, y: 400 } });
    const c = computer(h);
    for (const params of [
      { action: "left_mouse_down", executionId: A },
      { action: "scroll", executionId: A, scrollDirection: "down" },
    ]) {
      const refused = await refusal(c.act(act(params), null));
      expect([refused.code, refused.message]).toEqual([
        "INVALID_REQUEST",
        "INVALID_REQUEST: the pointer is not on the selected screen",
      ]);
    }
    expect(h.posts).toEqual([]);
  });

  it("refuses what it doesn't do with the contract's codes, never guessing", async () => {
    const c = computer(hands());
    expect((await refusal(c.act(act({ action: "zoom", executionId: A }), null))).message).toBe(
      "COMPUTER_UNSUPPORTED_ACTION: zoom",
    );
    expect(
      (
        await refusal(
          c.act(act({ action: "left_click", executionId: A, windowRef: "w1", x: 1, y: 1 }), null),
        )
      ).code,
    ).toBe("INVALID_REQUEST");
    expect((await refusal(c.act(act({ action: "left_click", x: 1, y: 1 }), null))).message).toMatch(
      /executionId is required/,
    );
    expect(
      (await refusal(c.act(act({ action: "key", executionId: A, keys: "hyper+k" }), null))).message,
    ).toMatch(/unsupported/);
    expect(
      (await refusal(c.act(act({ action: "left_mouse_up", executionId: A }), null))).message,
    ).toMatch(/left button is not held by computer control/);
  });
});

describe("the node's setup code", () => {
  it("gives the bootstrap token, and nothing from a malformed code", () => {
    const token = "a".repeat(43);
    const code = toBase64(
      utf8Bytes(
        JSON.stringify({ url: "ws://127.0.0.1:18789", bootstrapToken: token, expiresAtMs: 1 }),
      ),
    )
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    expect(setupCodeToken(code)).toBe(token);
    expect(setupCodeToken("not a code")).toBeNull();
  });
});
