// A bot and the person at the Mac share one keyboard and one mouse (#4626). The Mac, its driver and
// what macOS counts are stand-ins, and only the test moves the clock.
import { once } from "node:events";
import { duplexPair } from "node:stream";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { macTime, type ComputerAction, type ComputerActivity } from "../src/computer.ts";
import { acceptComputer } from "../src/mac/accept.ts";
import { linkedComputer } from "../src/mac/linked.ts";
import { inputUse } from "../src/mac/person.ts";
import type { macPipe } from "../src/mac/preview.ts";
import { request, response } from "./mac-link-v1.ts";
import { standInMac } from "./stand-in-mac.ts";

const signal = new AbortController().signal;
const shot = { action: "screenshot" } as const;
const quiet = { action: "quiet" } as const;
const key: ComputerAction = { action: "key", key: "enter", modifiers: [] };
const at = { x: 120, y: 40 };
const click: ComputerAction = { action: "click", ...at };
const type = (text: string): ComputerAction => ({ action: "type", text });
const person = { status: "person" };
const sent = { status: "sent" };

let now: number;
beforeEach(() => {
  now = macTime();
  const clock = vi.spyOn(process.hrtime, "bigint");
  clock.mockImplementation(() => BigInt(now) * 1_000_000n);
  onTestFinished(() => clock.mockRestore());
});

/** A bot that has looked at a Mac nobody has used for a minute, with the keyboard in TextEdit. */
async function looked() {
  const stand = standInMac("cG5n");
  stand.mac.focus = "TextEdit";
  stand.use();
  now += 60_000;
  const does = (action: ComputerAction) => stand.host.perform(action, signal);
  expect(await does(shot)).toMatchObject({ status: "picture" });
  now += 5000;
  return { ...stand, does };
}

it("#7039: the menu holds a click without claiming the person is using the Mac", async () => {
  const { menu, use, does, landed } = await looked();
  use("left");
  menu.show();
  const reading = { ...person, menu: "open" };
  expect(await does(click)).toEqual(reading);
  now += 125_000;
  use();
  expect(await does(quiet)).toEqual(reading);
  expect(landed).toEqual([]);
  menu.close();
  now += 2999;
  expect(await does(quiet)).toEqual(reading);
  now++;
  expect(await does(quiet)).toEqual({ status: "ready" });
  expect(await does(click)).toEqual(sent);
  expect(landed).toEqual([["TextEdit", "click"]]);
});

it("#7039: even a short look between calls leaves three quiet seconds after closing", async () => {
  const { menu, use, does } = await looked();
  use("left");
  menu.show();
  now += 100;
  use();
  now += 500;
  menu.close();
  expect(await does(quiet)).toEqual({ ...person, menu: "open" });
  now += 2999;
  expect(await does(key)).toEqual({ ...person, menu: "open" });
  now++;
  expect(await does(key)).toEqual(sent);
});

it.each(["left", "right", "move"] as const)(
  "#7039: a %s at dismissal counts even in the same millisecond as closing",
  async (kind) => {
    const { menu, use, does } = await looked();
    use("left");
    menu.show();
    now += 500;
    if (kind !== "move") use(kind);
    menu.close();
    if (kind === "move") use();
    expect(await does(key)).toEqual(person);
    now += 3000;
    expect(await does(quiet)).toEqual({ status: "stale" });
  },
);

it("#7039: a move after closing is the person's even just after a driver click", async () => {
  const { menu, use, does } = await looked();
  expect(await does(click)).toEqual(sent);
  use("left");
  menu.show();
  expect(await does(quiet)).toEqual({ ...person, menu: "open" });
  menu.close();
  use();
  expect(await does(key)).toEqual(person);
  now += 3000;
  expect(await does(quiet)).toEqual({ status: "stale" });
});

it("#7039: a menu opened without a click cannot discount a later click elsewhere", async () => {
  const { menu, use, does } = await looked();
  menu.show();
  now += 500;
  use("left");
  menu.close();
  expect(await does(key)).toEqual(person);
  now += 3000;
  expect(await does(quiet)).toEqual({ status: "stale" });
});

it.each(["key", "scroll", "left", "move"] as const)(
  "#7039: a %s after closing the menu still holds the bot",
  async (kind) => {
    const { menu, use, does, landed } = await looked();
    use("left");
    menu.show();
    now += 500;
    menu.close();
    now += 100;
    use(kind);
    expect(await does(click)).toEqual(person);
    now += 2999;
    expect(await does(quiet)).toEqual(person);
    now++;
    expect(await does(quiet)).toEqual({ status: "stale" });
    expect(landed).toEqual([]);
  },
);

it("#7039: opening the menu cannot hide typing or a new sharing session", async () => {
  const { menu, use, does, mac } = await looked();
  mac.sessions = 0;
  expect(await does(shot)).toMatchObject({ status: "picture" });
  now += 100;
  use("key");
  use("left");
  menu.show();
  expect(await does(key)).toEqual(person);
  menu.close();
  now += 3000;
  expect(await does(quiet)).toEqual({ status: "stale" });
  mac.sessions = 1;
  menu.show();
  expect(await does(key)).toEqual(person);
  menu.close();
  expect(await does(quiet)).toEqual(person);
});

it("#7039: a picture with the menu over the target cannot guide a later click", async () => {
  const { menu, does, landed } = await looked();
  menu.show();
  expect(await does(shot)).toMatchObject({ status: "picture" });
  menu.close();
  now += 3000;
  expect(await does(click)).toEqual({ status: "stale" });
  expect(landed).toEqual([]);
  expect(await does(shot)).toMatchObject({ status: "picture" });
  expect(await does(click)).toEqual(sent);
});

describe("#4626: a bot using the Mac waits for the person", () => {
  it.each([
    ["key", "key"],
    ["click", "left"],
    ["right click", "right"],
    ["press of another button", "other"],
    ["scroll", "scroll"],
    ["pointer move", undefined],
  ] as const)("#4626: the person's %s holds the bot until 3 quiet seconds", async (_, kind) => {
    const { does, use, landed } = await looked();
    use(kind);
    now += 500;
    for (const action of [
      key,
      click,
      type("hello"),
      { action: "move", ...at },
      { action: "drag", ...at, to: at },
      { action: "scroll", ...at, direction: "down", amount: 3 },
    ] as const)
      expect(await does(action)).toEqual(person);
    now += 2000;
    expect(await does(quiet)).toEqual(person);
    now += 499;
    expect(await does(quiet)).toEqual(person);
    expect(landed).toEqual([]);
    now += 1;
    expect(await does(quiet)).toEqual({ status: "stale" });
  });

  it("#4626: nothing the bot sends holds it, whatever it is and however close together", async () => {
    const { does, landed } = await looked();
    const all: ComputerAction[] = [
      key,
      { action: "key", key: "s", modifiers: ["cmd", "shift"] },
      click,
      { action: "double_click", ...at },
      { action: "right_click", ...at },
      { action: "move", ...at },
      { action: "drag", ...at, to: { x: 130, y: 50 } },
      { action: "scroll", ...at, direction: "up", amount: 7 },
      type("The garden opens at nine, and the gate stays open until six. ".repeat(8)),
      type("a 👨‍👩‍👧‍👦 in the garden, e\u0301 and ✅"),
      type("one\ntwo\r\nthree\n"),
      key,
    ];
    for (const action of all) {
      expect(await does(action)).toEqual(sent);
      now += 30;
    }
    expect(landed.length).toBeGreaterThan(all.length);
  });

  it("#4626: a person who types in the middle of the bot's text stops it at that piece", async () => {
    const { mac, does, use, landed } = await looked();
    const line = "The garden opens at nine, and the gate stays open until six.";
    mac.typing = (count) => {
      if (count === 2) use("key");
    };
    expect(await does(type(line))).toEqual({ ...person, typed: { count: 32 } });
    expect(landed).toHaveLength(2);
    now += 1000;
    expect(await does(type(line.slice(32)))).toEqual(person);
    // In the last piece all of the text went in. Only what comes next waits.
    now += 3000;
    mac.typing = () => use("key");
    expect(await does(type("the rest"))).toEqual(sent);
    expect(await does(key)).toEqual(person);
  });

  it.each([
    ["one pointer move", 1],
    ["a few pointer moves", 3],
  ])(
    "#4829: %s of the person's within one piece stops the text after that piece",
    async (_, times) => {
      const { mac, does, use, landed } = await looked();
      const line = "The garden opens at nine, and the gate stays open until six.";
      mac.typing = (count) => {
        if (count === 2) use("move", times);
      };
      expect(await does(type(line))).toEqual({ ...person, typed: { count: 32 } });
      expect(landed).toHaveLength(2);
    },
  );

  const LINE = "The garden opens at nine, and the gate stays open until six.";
  /** Each wait of the host's is over at once, with the clock moved on by it. `meanwhile` runs in it. */
  function waiting(meanwhile: () => void = () => {}) {
    const waits: number[] = [];
    const timer = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      done: () => void,
      ms: number,
    ) => {
      waits.push(ms);
      meanwhile();
      now += ms;
      queueMicrotask(done);
      return 0;
    }) as unknown as typeof setTimeout);
    onTestFinished(() => timer.mockRestore());
    return waits;
  }

  it.each<[string, ComputerAction]>([
    ["move", { action: "move", ...at }],
    ["click", click],
    ["double click", { action: "double_click", ...at }],
    ["right click", { action: "right_click", ...at }],
    ["drag", { action: "drag", ...at, to: { x: 130, y: 50 } }],
    ["scroll", { action: "scroll", ...at, direction: "down", amount: 3 }],
  ])(
    "#4829: the pointer moves of the bot's own %s, counted late, never stop its next text",
    async (_, before) => {
      const { does, use } = await looked();
      const waits = waiting(() => use("move", 2));
      for (let i = 0; i < 3; i++) {
        expect(await does(before)).toEqual(sent);
        now += 50;
        expect(await does(type(LINE))).toEqual(sent);
        now += 50;
      }
      expect(waits).toEqual([150, 150, 150]);
    },
  );

  it.each([50, 199, 201, 1000])(
    "#4829: a text begun %i ms after the bot's click stops at its first piece once the person moves the pointer in it",
    async (after) => {
      const { mac, does, use, landed } = await looked();
      const waits = waiting();
      expect(await does(click)).toEqual(sent);
      now += after;
      mac.typing = (count) => {
        now += 350;
        if (count === 1) use("move", 3);
        now += 380;
      };
      expect(await does(type(LINE))).toEqual({ ...person, typed: { count: 16 } });
      expect(landed).toHaveLength(2);
      expect(waits).toEqual(after < 200 ? [200 - after] : []);
    },
  );

  it("#4829: a text right after the bot's own key doesn't wait, and a pointer move in it is the person's", async () => {
    const { mac, does, use } = await looked();
    const waits = waiting();
    expect(await does(key)).toEqual(sent);
    mac.typing = (count) => {
      if (count === 1) use("move");
    };
    expect(await does(type(LINE))).toEqual({ ...person, typed: { count: 16 } });
    expect(waits).toEqual([]);
  });

  it("#4829: where the helper can't answer, a text right after the bot's click doesn't wait either", async () => {
    const { mac, does } = await looked();
    const waits = waiting();
    mac.silent = true;
    expect(await does(click)).toEqual(sent);
    expect(await does(type(LINE))).toEqual(sent);
    expect(waits).toEqual([]);
  });

  it("#4829: a person who still moves the pointer as that wait ends holds the text before its first letter", async () => {
    const { does, use, landed } = await looked();
    expect(await does(click)).toEqual(sent);
    waiting(() =>
      queueMicrotask(() => {
        now += 1;
        use("move");
      }),
    );
    expect(await does(type(LINE))).toEqual(person);
    expect(landed).toHaveLength(1);
  });

  it("#4829: a stop, a lock and Clawtrate coming in front during that wait each keep the text back", async () => {
    for (const [change, status] of [
      ["stop", "failed"],
      ["lock", "locked"],
      ["front", "own-window"],
    ] as const) {
      const { mac, host, landed } = await looked();
      const run = new AbortController();
      expect(await host.perform(click, run.signal)).toEqual(sent);
      waiting(() => {
        if (change === "stop") run.abort();
        if (change === "lock") mac.check = "locked";
        if (change === "front") mac.focus = "Clawtrate";
      });
      expect(await host.perform(type(LINE), run.signal)).toEqual({ status });
      expect(landed).toHaveLength(1);
      vi.mocked(globalThis.setTimeout).mockRestore();
    }
  });

  // As the driver types: each letter's key goes up, and 8 ms later the next goes down or it answers.
  const LONG = "The garden opens at nine, and the gate stays open until six.";
  describe.each([10, 60, 150])("#4626: %i ms between two pieces of a text", (gap) => {
    async function typing(between: (piece: number) => void = () => (now += gap)) {
      const at = await looked();
      let piece = 0;
      at.mac.typing = (count) => {
        piece = count;
        now += 240;
        at.use("key", 0);
        now += 8;
      };
      at.mac.checking = () => {
        if (piece > 0) between(piece);
      };
      return at;
    }

    it("#4626: the bot alone is never held, also by keys that are counted late", async () => {
      const { mac, does, use, landed } = await typing();
      expect(await does(type(LONG))).toEqual(sent);
      expect(await does(type("a 👨‍👩‍👧‍👦 in the garden,\nand ✅ at six"))).toEqual(sent);
      expect(await does(key)).toEqual(sent);
      expect(landed.map(([, text]) => text).join("")).toContain(LONG);
      const typed = mac.typing!;
      let late = 0;
      mac.typing = (count) => {
        typed(count);
        use("key", -(late = 2));
      };
      mac.checking = () => {
        now += gap / 2;
        if (late > 0) use("key", late);
        late = 0;
        now += gap / 2;
      };
      expect(await does(type(LONG))).toEqual(sent);
    });

    it("#4626: a pointer that keeps moving stops the text after its first piece", async () => {
      const at = await typing(() => {
        now += gap - 2;
        at.use();
        now += 2;
      });
      const typed = at.mac.typing!;
      at.mac.typing = (count) => {
        typed(count);
        now -= 2;
        at.use();
        now += 2;
      };
      expect(await at.does(type(LONG))).toEqual({ ...person, typed: { count: 16 } });
      expect(at.landed).toHaveLength(1);
      expect(await at.does(quiet)).toEqual(person);
    });

    it("#4626: one short swipe between two pieces stops the text there", async () => {
      let swiped = false;
      const at = await typing((piece) => {
        now += gap / 2;
        if (piece === 2 && !swiped) at.use();
        swiped ||= piece === 2;
        now += gap / 2;
      });
      expect(await at.does(type(LONG))).toEqual({ ...person, typed: { count: 32 } });
      expect(at.landed).toHaveLength(2);
      now += 3000;
      expect(await at.does(quiet)).toEqual({ status: "stale" });
    });
  });

  it("#4626: what the person did before the bot's latest picture only makes it wait", async () => {
    const { does, use } = await looked();
    use("left");
    now += 400;
    await does(shot);
    now += 400;
    expect(await does(click)).toEqual(person);
    now += 2200;
    expect(await does(quiet)).toEqual({ status: "ready" });
    expect(await does(click)).toEqual(sent);
    // Anything after that picture may have changed the screen.
    now += 400;
    use();
    now += 100;
    expect(await does(click)).toEqual(person);
    now += 3000;
    expect(await does(quiet)).toEqual({ status: "stale" });
  });

  it("#4626: a screenshot is never held, and a Mac that locks ends the wait", async () => {
    const { mac, does, use } = await looked();
    use("key");
    expect(await does(shot)).toMatchObject({ status: "picture" });
    expect(await does(key)).toEqual(person);
    mac.check = "locked";
    expect(await does(quiet)).toEqual({ status: "locked" });
  });

  it("#4626: with no answer from the helper the bot goes on as before", async () => {
    const { mac, does, use } = await looked();
    mac.silent = true;
    use("key");
    expect(await does(key)).toEqual(sent);
    expect(await does(type("a text longer than a single piece"))).toEqual(sent);
    expect(await does(quiet)).toEqual({ status: "ready" });
  });

  it("#4626: a device that took control is never held", async () => {
    const { host, use } = await looked();
    const lease = host.controller!();
    expect(await lease.perform(shot, signal)).toMatchObject({ status: "picture" });
    use("key");
    expect(await lease.perform(click, signal, now + 1000)).toEqual(sent);
  });

  it.each([
    "ready",
    "failed",
    "",
    "1 2 3 4 5 6",
    "1 2 3 4 5 6 x",
    "-1 2 3 4 5 6 0.1",
    "1 2 3 4 5 0.1",
    "1 2 3 4 5 6 0.1 x",
    "1 2 3 4 5 6 0.1 1 1",
  ])("#4626: the helper's answer %j is no count", async (answer) => {
    const helper = { read: vi.fn(async () => answer), close: vi.fn() };
    const read = inputUse(helper as ReturnType<typeof macPipe>);
    expect(await read(signal)).toBeUndefined();
    helper.read.mockResolvedValue("7 1 0 0 12 90 0.250");
    expect(await read(signal)).toEqual({
      key: 7,
      left: 1,
      right: 0,
      other: 0,
      scroll: 12,
      move: 90,
      idle: 250,
    });
    expect(helper.read.mock.calls).toEqual([["u"], ["u"]]);
    expect(helper.close).toHaveBeenCalledOnce();
  });
});

describe("#4830: macOS drops all input as a screen sharing session opens or closes", () => {
  const LINE = "The garden opens at nine, and the gate stays open until six.";
  const every = [
    key,
    click,
    type("hello"),
    { action: "double_click", ...at },
    { action: "right_click", ...at },
    { action: "move", ...at },
    { action: "drag", ...at, to: { x: 130, y: 50 } },
    { action: "scroll", ...at, direction: "down", amount: 3 },
  ] as const satisfies ComputerAction[];
  /** A bot that has looked at a Mac with this many sessions open. */
  async function sharing(sessions: number) {
    const stand = standInMac("cG5n");
    stand.mac.focus = "TextEdit";
    stand.mac.sessions = sessions;
    stand.use();
    now += 60_000;
    const does = (action: ComputerAction) => stand.host.perform(action, signal);
    expect(await does(shot)).toMatchObject({ status: "picture" });
    now += 5000;
    return { ...stand, does };
  }

  it.each([
    ["opens", 0, 1],
    ["closes", 1, 0],
    ["opens beside another", 1, 2],
  ])(
    "#4830: a session that %s holds everything the bot sends for 10 seconds, and never a screenshot",
    async (_, before, after) => {
      const { mac, does, landed } = await sharing(before);
      mac.sessions = after;
      for (const action of every) expect(await does(action)).toEqual(person);
      expect(landed).toEqual([]);
      now += 9999;
      expect(await does(quiet)).toEqual(person);
      expect(await does(shot)).toMatchObject({ status: "picture" });
      expect(await does(key)).toEqual(person);
      now += 1;
      // The plan was made on a picture from after the change, so it still holds.
      expect(await does(quiet)).toEqual({ status: "ready" });
      expect(await does(key)).toEqual(sent);
    },
  );

  it("#4830: with no picture since the change, the bot has to take one before it goes on", async () => {
    const { mac, does } = await sharing(0);
    mac.sessions = 1;
    expect(await does(click)).toEqual(person);
    now += 10_000;
    expect(await does(quiet)).toEqual({ status: "stale" });
  });

  it("#4830: a session that stays open never holds the bot", async () => {
    const { does } = await sharing(1);
    for (let i = 0; i < 3; i++)
      for (const action of every) {
        expect(await does(action)).toEqual(sent);
        now += 7000;
      }
  });

  it.each([
    ["in the middle of a text", 2, 16],
    ["in its first piece", 1, 0],
    ["in its last piece", 4, 48],
  ])(
    "#4830: a session that opens %s ends it there, and that piece isn't said to be typed for sure",
    async (_, piece, count) => {
      const { mac, does, landed } = await sharing(0);
      mac.typing = (typed) => {
        if (typed === piece) mac.sessions = 1;
      };
      expect(await does(type(LINE))).toEqual({ ...person, typed: { count, unsure: true } });
      expect(landed).toHaveLength(piece);
      delete mac.typing;
      now += 10_000;
      expect(await does(quiet)).toEqual({ status: "stale" });
    },
  );

  it("#4830: a session that opens between two pieces ends the text after the one that is in", async () => {
    const { mac, does, landed } = await sharing(0);
    let typed = 0;
    mac.typing = (count) => (typed = count);
    mac.checking = () => {
      if (typed === 2) mac.sessions = 1;
    };
    expect(await does(type(LINE))).toEqual({ ...person, typed: { count: 32 } });
    expect(landed).toHaveLength(2);
  });

  it("#4830: a person who uses the keyboard during that wait holds the bot for their 3 seconds as ever", async () => {
    const { mac, use, does } = await sharing(0);
    mac.sessions = 1;
    expect(await does(key)).toEqual(person);
    now += 9000;
    use("key");
    now += 1000;
    expect(await does(quiet)).toEqual(person);
    now += 1999;
    expect(await does(quiet)).toEqual(person);
    now += 1;
    expect(await does(quiet)).toEqual({ status: "stale" });
  });

  it("#4830: a stop during that wait ends it at once", async () => {
    const { mac, host, landed } = await sharing(0);
    const run = new AbortController();
    mac.sessions = 1;
    expect(await host.perform(key, run.signal)).toEqual(person);
    run.abort();
    expect(await host.perform(quiet, run.signal)).toEqual({ status: "failed" });
    expect(landed).toEqual([]);
  });

  it.each([
    ["the sessions", (mac: { sessions?: number | undefined }) => (mac.sessions = undefined)],
    ["anything", (mac: { silent?: true }) => (mac.silent = true)],
  ])("#4830: where the helper can't tell %s, the bot goes on as before", async (_, lose) => {
    const { mac, does } = await sharing(0);
    mac.sessions = 1;
    expect(await does(key)).toEqual(person);
    lose(mac);
    for (const action of every) expect(await does(action)).toEqual(sent);
    // Known again, with nothing to compare it with: no change was seen.
    Object.assign(mac, { sessions: 0, silent: undefined });
    expect(await does(key)).toEqual(sent);
  });

  it.each([
    [8, "faster than the wait"],
    [20, "slower than the wait"],
  ])(
    "#4830: sessions that come and go every %i seconds, %s, hold the bot until it gives up after two minutes",
    async (every) => {
      const { mac, does } = await sharing(0);
      // From the fourth change on each holds for 30 seconds, so there is no gap to go on in.
      for (let i = 0; i < 4; i++) {
        mac.sessions = mac.sessions === 0 ? 1 : 0;
        expect(await does(key)).toEqual(person);
        now += every * 1000;
      }
      // As the tool asks, once a second. It stops and tells the person once this is over.
      for (let second = 0; second < 120; second++) {
        if (second % every === 0) mac.sessions = mac.sessions === 0 ? 1 : 0;
        expect(await does(quiet)).toEqual(person);
        now += 1000;
      }
      now += 30_000;
      expect(await does(quiet)).toEqual({ status: "stale" });
    },
  );

  it.each([
    ["7 1 0 0 12 90 0.250 2", 2],
    ["7 1 0 0 12 90 0.250 0", 0],
    ["7 1 0 0 12 90 0.250 -", undefined],
    ["7 1 0 0 12 90 0.250", undefined],
  ])("#4830: the helper's answer %j says how many sessions are open", async (answer, sessions) => {
    const helper = { read: async () => answer, close: vi.fn() };
    const said = await inputUse(helper as ReturnType<typeof macPipe>)(signal);
    expect(said).toMatchObject({ key: 7, idle: 250 });
    expect(said?.sessions).toBe(sessions);
    expect(helper.close).not.toHaveBeenCalled();
  });
});

/** Reads one message a line, each as the older side's own strict rule does. */
async function* lines(socket: ReturnType<typeof duplexPair>[number]) {
  let held = "";
  for await (const chunk of socket) {
    held += String(chunk);
    const all = held.split("\n");
    held = all.pop()!;
    for (const line of all) yield JSON.parse(line) as unknown;
  }
}

/** The app of today at one end, with the person typing on its Mac. The other end is the test's. */
async function app() {
  const [far, near] = duplexPair();
  const menu = vi.fn<(actor: ComputerActivity | null) => void>();
  const ended = vi.fn();
  let use!: ReturnType<typeof standInMac>["use"];
  let tracking!: ReturnType<typeof standInMac>["menu"];
  onTestFinished(
    acceptComputer(
      near,
      (_, waits) => {
        const stand = standInMac("cG5n", undefined, waits);
        stand.mac.focus = "TextEdit";
        use = stand.use;
        tracking = stand.menu;
        return stand.host;
      },
      menu,
      ended,
    ),
  );
  return { far, menu, ended, tracking, use: (kind?: Parameters<typeof use>[0]) => use(kind) };
}

describe("#4626: an app and an added Mac's engine of different ages", () => {
  it.each([
    [1, "failed"],
    [1_000_000, "person"],
  ] as const)(
    "#7039: engine generation %i sees no new field and sends no input through the menu",
    async (id, status) => {
      const { far, tracking, ended } = await app();
      const read = lines(far);
      await read.next();
      const say = (message: unknown) => far.write(JSON.stringify(message) + "\n");
      say({ op: "show", actor: { kind: "bot", name: "Ada" } });
      say({ op: "bot", id, action: shot });
      expect((await read.next()).value).toMatchObject({ result: { status: "picture" } });
      tracking.show();
      say({ op: "bot", id: id + 1, action: key });
      expect((await read.next()).value).toEqual({ id: id + 1, result: { status } });
      now += 5 * 60_000;
      say({ op: "bot", id: id + 2, action: key });
      expect((await read.next()).value).toEqual({ id: id + 2, result: { status } });
      expect(ended).not.toHaveBeenCalled();
    },
  );

  it("#4626: with an older engine a newer app never waits and says only what that engine knows", async () => {
    const { far, ended, use } = await app();
    const read = lines(far);
    const next = async () => response.parse((await read.next()).value);
    const say = (message: unknown) => far.write(JSON.stringify(request.parse(message)) + "\n");
    expect(await next()).toEqual({ version: 1 });
    say({ op: "show", actor: { kind: "bot", name: "Ada" } });
    say({ op: "bot", id: 1, action: shot });
    expect(await next()).toMatchObject({ id: 1, result: { status: "picture" } });
    for (const [index, action] of [key, click, type("a text of two pieces"), key].entries()) {
      use("key");
      say({ op: "bot", id: index + 2, action });
      expect(await next()).toEqual({ id: index + 2, result: sent });
    }
    expect(ended).not.toHaveBeenCalled();
  });

  it("#4626: with an older app a newer engine sends only what that app knows", async () => {
    const [near, far] = duplexPair();
    const engine = linkedComputer(vi.fn(), () => near);
    const stop = vi.fn();
    onTestFinished(() => engine.activity!(null));
    engine.activity!({ kind: "bot", name: "Ada", stop });
    far.write('{"version":1}\n');
    const ops: string[] = [];
    let last = 0;
    // As the older app reads it: every message by its own rule, and each number above the last.
    const older = (async () => {
      for await (const line of lines(far)) {
        const message = request.parse(line);
        ops.push(message.op);
        if (!("id" in message)) continue;
        expect(message.id).toBeGreaterThan(last);
        last = message.id;
        const status = message.op === "bot" && message.action.action === "check" ? "ready" : "sent";
        const answer = { id: message.id, result: { status } };
        far.write(JSON.stringify(response.parse(answer)) + "\n");
      }
    })();
    for (const action of [shot, key, click, type("hello")])
      expect(await engine.perform(action, signal)).toEqual(sent);
    expect(await engine.perform({ action: "check" }, signal)).toEqual({ status: "ready" });
    engine.activity!({ kind: "watching", name: undefined, stop });
    engine.activity!({ kind: "bot", name: "Ada", stop });
    await engine.preview!(true);
    engine.close();
    expect(await engine.perform(key, signal)).toEqual(sent);
    expect(ops).toEqual([
      "show",
      "bot",
      "bot",
      "bot",
      "bot",
      "bot",
      "show",
      "show",
      "full",
      "close",
      "bot",
    ]);
    expect(stop).not.toHaveBeenCalled();
    engine.activity!(null);
    await once(near, "close");
    far.destroy();
    await older.catch(() => {});
  });

  it("#4626: with both of today the bot waits, and the Mac's menu says so", async () => {
    const { far, menu, ended, use } = await app();
    const engine = linkedComputer(vi.fn(), () => far);
    const actor = { kind: "bot", name: "Ada", stop: vi.fn() } as const;
    onTestFinished(() => engine.activity!(null));
    engine.activity!(actor);
    expect(await engine.perform(shot, signal)).toMatchObject({ status: "picture" });
    now += 1000;
    use("key");
    expect(await engine.perform(key, signal)).toEqual(person);
    engine.activity!({ ...actor, waiting: true });
    expect(await engine.perform(quiet, signal)).toEqual(person);
    expect(menu.mock.lastCall?.[0]).toMatchObject({ kind: "bot", name: "Ada", waiting: true });
    engine.activity!(actor);
    now += 3000;
    expect(await engine.perform(quiet, signal)).toEqual({ status: "stale" });
    expect(menu.mock.lastCall?.[0]).not.toHaveProperty("waiting");
    expect(ended).not.toHaveBeenCalled();
    expect(actor.stop).not.toHaveBeenCalled();
  });
});
