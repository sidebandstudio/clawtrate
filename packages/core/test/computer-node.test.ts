// This computer as a bot's computer (computer-node.ts): the rules over what a bot may see and do
// here, each against a double of the native helper that records what it was asked and captures,
// clicks and types nothing.

import { afterEach, describe, expect, it, vi } from "vitest";
import { toBase64, utf8Bytes } from "../src/bytes.ts";
import {
  ComputerRefusal,
  frameId,
  setupCodeToken,
  stillPressed,
  ThisComputer,
  toGlobal,
  type ComputerUse,
  type Display,
  type HandEvent,
  type Hands,
  type MissingPermission,
} from "../src/computer-node.ts";

const OWN = 501;
const OTHER = 777;
const DISPLAY: Display = {
  id: 1,
  x: 0,
  y: 0,
  width: 1440,
  height: 900,
  sourceWidth: 2880,
  sourceHeight: 1800,
};
const REF = 1440;
const FRAME = frameId(DISPLAY, REF);
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

type Status = Awaited<ReturnType<Hands["status"]>>;

function hands(overrides: { status?: Partial<Status>; frontmost?: number } = {}) {
  const posts: HandEvent[][] = [];
  const captures: Parameters<Hands["capture"]>[0][] = [];
  let gate: Promise<void> | null = null;
  let cancelled = false;
  const double = {
    status: vi.fn(async () => ({
      screen: true,
      accessibility: true,
      postEvent: true,
      desktop: "unlocked" as const,
      ...overrides.status,
    })),
    displays: vi.fn(async () => [DISPLAY]),
    capture: vi.fn(async (request: Parameters<Hands["capture"]>[0]) => {
      captures.push(request);
      return { base64: "AAAA" };
    }),
    // Clawtrate's window covers the left half of the screen; another app's the right half.
    windows: vi.fn(async () => ({
      frontmost: overrides.frontmost ?? OTHER,
      windows: [
        { pid: OWN, x: 0, y: 0, width: 720, height: 900 },
        { pid: OTHER, x: 720, y: 0, width: 720, height: 900 },
      ],
    })),
    cursor: vi.fn(async () => ({ x: 1000, y: 400 })),
    post: vi.fn(async (events: HandEvent[]) => {
      posts.push(events);
      if (gate) {
        // The first event goes, then the post waits as a held key does.
        await gate;
        gate = null;
        return { posted: cancelled ? 1 : events.length, cancelled };
      }
      return { posted: events.length, cancelled: false };
    }),
    cancel: vi.fn(async () => {
      cancelled = true;
    }),
  } satisfies Hands;
  return {
    double,
    posts,
    captures,
    /** The next post waits until `open()`; a cancel meanwhile makes it stop after its first event. */
    hold() {
      let open!: () => void;
      gate = new Promise((resolve) => (open = resolve));
      cancelled = false;
      return () => open();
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
    onUse: (use) => seen.uses?.push(use),
    onPermission: (missing) => seen.missing?.push(missing),
  });
  computers.push(made);
  return made;
}

const act = (params: Record<string, unknown>) => JSON.stringify(params);
/** A click at a screenshot pixel on the other app's half (global x 1000 at 1440 wide). */
const clickOther = (executionId = A) =>
  act({ action: "left_click", executionId, x: 1000, y: 400, refWidth: REF, displayFrameId: FRAME });

async function refusal(work: Promise<unknown>): Promise<ComputerRefusal> {
  const error = await work.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(ComputerRefusal);
  return error as ComputerRefusal;
}

describe("nothing is accepted while the screen is locked", () => {
  it("refuses a screenshot and input on a locked screen, and on one whose state is unknown", async () => {
    for (const desktop of ["locked", "unknown"] as const) {
      const h = hands({ status: { desktop } });
      const c = computer(h);
      const shot = await refusal(c.snapshot(act({ executionId: A }), null));
      expect(shot.code).toBe("UNAVAILABLE");
      expect(shot.message).toMatch(
        desktop === "locked" ? /^COMPUTER_DESKTOP_LOCKED:/ : /^COMPUTER_DESKTOP_UNKNOWN:/,
      );
      await refusal(c.act(clickOther(), null));
      expect(h.captures).toEqual([]);
      expect(h.posts).toEqual([]);
    }
  });
});

describe("Clawtrate's own windows", () => {
  it("refuses a click that lands on one of them, and posts one that lands on another app", async () => {
    const h = hands();
    const c = computer(h);
    const own = await refusal(
      c.act(
        act({
          action: "left_click",
          executionId: A,
          x: 100,
          y: 100,
          refWidth: REF,
          displayFrameId: FRAME,
        }),
        null,
      ),
    );
    expect(own.message).toMatch(/^COMPUTER_REFUSED: that point is on Clawtrate's own window/);
    expect(h.posts).toEqual([]);
    await c.act(clickOther(), null);
    expect(h.posts).toHaveLength(1);
    expect(h.posts[0]!.map((e) => e.type)).toEqual(["down", "up"]);
  });

  it("refuses a drag that would end on one of them, though it starts elsewhere", async () => {
    const h = hands();
    const c = computer(h);
    await refusal(
      c.act(
        act({
          action: "left_click_drag",
          executionId: A,
          fromX: 1000,
          fromY: 400,
          x: 100,
          y: 400,
          refWidth: REF,
          displayFrameId: FRAME,
        }),
        null,
      ),
    );
    expect(h.posts).toEqual([]);
  });

  it("refuses typing and keys while Clawtrate is the app in front", async () => {
    const h = hands({ frontmost: OWN });
    const c = computer(h);
    for (const params of [
      { action: "type", executionId: A, text: "hello" },
      { action: "key", executionId: A, keys: "cmd+q" },
      { action: "hold_key", executionId: A, keys: "shift", durationMs: 100 },
    ]) {
      const refused = await refusal(c.act(act(params), null));
      expect(refused.message).toMatch(/^COMPUTER_REFUSED: Clawtrate is the app in front/);
    }
    expect(h.posts).toEqual([]);
  });

  it("leaves them out of every screenshot", async () => {
    const h = hands();
    const c = computer(h);
    await c.snapshot(act({ executionId: A, maxWidth: REF }), null);
    await c.snapshot(act({}), null).catch(() => {});
    expect(h.captures.length).toBeGreaterThan(0);
    for (const capture of h.captures) expect(capture.exclude).toContain(OWN);
  });
});

describe("one bot uses the computer at a time", () => {
  it("tells a second execution it is busy until the first closes", async () => {
    const h = hands();
    const uses: (ComputerUse | null)[] = [];
    const c = computer(h, { uses });
    await c.snapshot(act({ executionId: A }), "agent:marlow:task-1");
    const busy = await refusal(c.snapshot(act({ executionId: B }), "agent:pip:task-2"));
    expect(busy.message).toMatch(/^COMPUTER_HOST_BUSY:/);
    await refusal(c.act(clickOther(B), "agent:pip:task-2"));
    // A one-off screenshot, with no execution, is busy too.
    await refusal(c.snapshot(act({}), "agent:pip:task-2"));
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

  it("closes an execution that has gone quiet, so an ended run never keeps the computer", async () => {
    vi.useFakeTimers();
    try {
      const h = hands();
      const c = new ThisComputer({ hands: h.double, ownPids: () => [OWN], idleMs: 1000 });
      computers.push(c);
      await c.snapshot(act({ executionId: A }), null);
      await vi.advanceTimersByTimeAsync(1001);
      expect(c.use).toBeNull();
      await c.snapshot(act({ executionId: B }), null);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a missing permission", () => {
  it("is answered with its code and reported to the host", async () => {
    const missing: MissingPermission[] = [];
    const noScreen = computer(hands({ status: { screen: false } }), { missing });
    const shot = await refusal(noScreen.snapshot(act({ executionId: A }), null));
    expect([shot.code, shot.message]).toEqual([
      "UNAVAILABLE",
      expect.stringMatching(/^SCREEN_RECORDING_REQUIRED:/),
    ]);
    await noScreen.close();
    const noHands = computer(hands({ status: { accessibility: false } }), { missing });
    const click = await refusal(noHands.act(clickOther(), null));
    expect(click.message).toMatch(/^ACCESSIBILITY_REQUIRED:/);
    const noPost = computer(hands({ status: { postEvent: false } }), { missing });
    expect((await refusal(noPost.act(clickOther(B), null))).message).toMatch(
      /^POST_EVENT_REQUIRED:/,
    );
    expect(missing).toEqual(["screen", "accessibility", null]);
  });
});

describe("Stop", () => {
  it("ends the use at once: the event under way is the last, a held key is released, and the run is refused after", async () => {
    const h = hands();
    const uses: (ComputerUse | null)[] = [];
    const c = computer(h, { uses });
    const open = h.hold();
    const holding = c.act(
      act({ action: "hold_key", executionId: A, keys: "shift+a", durationMs: 5000 }),
      "agent:marlow:task-1",
    );
    await vi.waitFor(() => expect(h.posts).toHaveLength(1));
    const stopping = c.stop();
    open();
    expect(await stopping).toBe("agent:marlow:task-1");
    expect((await refusal(holding)).message).toMatch(/^COMPUTER_EXECUTION_CLOSED:/);
    expect(h.double.cancel).toHaveBeenCalled();
    // The key that went down is let go.
    expect(h.posts[1]).toEqual([{ type: "keyup", key: 0x00, flags: 0 }]);
    expect(uses.at(-1)).toBeNull();
    const after = h.posts.length;
    expect((await refusal(c.act(clickOther(), "agent:marlow:task-1"))).message).toMatch(
      /^COMPUTER_EXECUTION_CLOSED:/,
    );
    expect((await refusal(c.snapshot(act({ executionId: A }), null))).message).toMatch(
      /^COMPUTER_EXECUTION_CLOSED:/,
    );
    expect(h.posts).toHaveLength(after);
  });

  it("releases a button held across turns", async () => {
    const h = hands();
    const c = computer(h);
    await c.act(
      act({
        action: "left_mouse_down",
        executionId: A,
        x: 1000,
        y: 400,
        refWidth: REF,
        displayFrameId: FRAME,
      }),
      null,
    );
    await c.stop();
    expect(h.posts.at(-1)).toEqual([{ type: "up", x: 1000, y: 400, button: "left", flags: 0 }]);
  });

  it("with no one using the computer, does nothing", async () => {
    const h = hands();
    expect(await computer(h).stop()).toBeNull();
    expect(h.double.cancel).not.toHaveBeenCalled();
  });
});

describe("the frame and geometry checks", () => {
  it("maps screenshot pixels to the display's points and refuses a stale frame or one far outside", async () => {
    expect(toGlobal(DISPLAY, REF, 720, 450)).toEqual({ x: 720, y: 450 });
    expect(toGlobal({ ...DISPLAY, x: -1440 }, 960, 480, 300)).toEqual({ x: -720, y: 450 });
    const h = hands();
    const c = computer(h);
    const stale = await refusal(
      c.act(
        act({
          action: "left_click",
          executionId: A,
          x: 1000,
          y: 400,
          refWidth: 1280,
          displayFrameId: FRAME,
        }),
        null,
      ),
    );
    expect(stale.message).toMatch(/changed since the screenshot/);
    const outside = await refusal(
      c.act(
        act({
          action: "left_click",
          executionId: A,
          x: 1500,
          y: 400,
          refWidth: REF,
          displayFrameId: FRAME,
        }),
        null,
      ),
    );
    expect(outside.message).toMatch(/outside the captured screen/);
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

describe("the events", () => {
  it("let go of exactly what the posted part of a sequence left pressed", () => {
    const events: HandEvent[] = [
      { type: "down", x: 1, y: 1, button: "left" },
      { type: "drag", x: 2, y: 2 },
      { type: "up", x: 3, y: 3, button: "left" },
      { type: "keydown", key: 56, flags: 0 },
    ];
    expect(stillPressed(events, 2)).toEqual([
      { type: "up", x: 1, y: 1, button: "left", delayMs: 0 },
    ]);
    expect(stillPressed(events, 3)).toEqual([]);
    expect(stillPressed(events, 4)).toEqual([{ type: "keyup", key: 56, flags: 0 }]);
  });

  it("read the node's bootstrap token from a setup code, and nothing from a malformed one", () => {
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
