// A bot and the person at the Mac share one keyboard and one mouse (#4626). The Mac, its driver and
// what macOS counts are stand-ins, and only the test moves the clock.
import { once } from "node:events";
import { duplexPair } from "node:stream";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  macTime,
  type ComputerAction,
  type ComputerActivity,
  type ComputerHost,
} from "../src/computer.ts";
import { acceptComputer } from "../src/mac/accept.ts";
import { linkedComputer } from "../src/mac/linked.ts";
import { inputUse, personWatch } from "../src/mac/person.ts";
import type { macPipe } from "../src/mac/preview.ts";
import { request, response } from "./mac-link-v1.ts";
import { standInMac } from "./stand-in-mac.ts";

const signal = new AbortController().signal;
type Sending = Parameters<ReturnType<typeof personWatch>["sending"]>[0];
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

describe("#4626: a bot using the Mac waits for the person", () => {
  it.each([
    ["key", "key"],
    ["click", "left"],
    ["right click", "right"],
    ["press of another button", "other"],
    ["scroll", "scroll"],
    ["pointer move", undefined],
  ] as const)("#4626: the person's %s holds the bot until 15 quiet seconds", async (_, kind) => {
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
    now += 14_000;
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
    // Quiet again, but what they typed isn't in the bot's picture (#7296).
    now += 15_000;
    expect(await does(type(line.slice(32)))).toEqual({ status: "stale" });
    expect(await does(shot)).toMatchObject({ status: "picture" });
    // In the last piece all of the text went in. Only what comes next waits.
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
      // The host's look at the keyboard while a piece is typed (#7296): each piece is in before it.
      if (ms === 20) return 0;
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

  /**
   * A busy Mac: the last `short` keys of each piece are counted `late` ms after the driver answered.
   * `meanwhile` runs in each wait of the host's.
   */
  async function busyMac(late: number, short = 1, meanwhile: () => void = () => {}) {
    const at = await looked();
    let owed = 0;
    let due = 0;
    const count = () => {
      if (now < due) return;
      if (owed > 0) at.use("key", owed);
      owed = 0;
    };
    at.mac.typing = () => {
      now += 250;
      at.use("key", -short);
      owed += short;
      due = now + late;
    };
    at.mac.checking = () => {
      now += 10;
      count();
    };
    const waits = waiting(() => {
      meanwhile();
      count();
    });
    return { ...at, waits };
  }

  it.each([
    [20, 1],
    [199, 2],
    [201, 1],
    // Every key of the last piece, which has 12.
    [300, 12],
    [900, 2],
    [1900, 1],
  ])(
    "#4856: the bot's own keys, counted %i ms after the driver answered, never stop its text or what comes next",
    async (late, short) => {
      for (const later of [30, 5000]) {
        const { does, landed } = await busyMac(late, short);
        expect(await does(type(LINE))).toEqual(sent);
        expect(landed.map(([, text]) => text).join("")).toBe(LINE);
        now += later;
        expect(await does(key)).toEqual(sent);
        expect(await does(click)).toEqual(sent);
        vi.mocked(globalThis.setTimeout).mockRestore();
      }
    },
  );

  it("#4856: keys of the bot's own that come in one by one never stop its text either", async () => {
    const { mac, does, use, landed } = await looked();
    let left = 0;
    const waits = waiting(() => {
      if (left === 0 || waits.length % 6 !== 0) return;
      left--;
      use("key");
    });
    mac.typing = () => use("key", -(left = 5));
    expect(await does(type(LINE))).toEqual(sent);
    expect(landed).toHaveLength(4);
    expect(await does(key)).toEqual(sent);
  });

  it.each<[Sending, "key" | "left" | "right", number]>([
    [{ action: "key", key: "s", modifiers: ["cmd"] }, "key", 1],
    [{ action: "click", ...at }, "left", 1],
    [{ action: "double_click", ...at }, "left", 2],
    [{ action: "right_click", ...at }, "right", 1],
    [{ action: "drag", ...at, to: at }, "left", 1],
  ])(
    "#4856: %o counted late is the bot's own, and one more is the person's",
    async (action, kind, times) => {
      for (const more of [0, 1]) {
        const counts = { key: 0, left: 0, right: 0, other: 0, scroll: 0, move: 0 };
        let usedAt = now - 60_000;
        const watch = personWatch(async () => ({ ...counts, idle: now - usedAt }));
        expect(await watch.busy(signal)).toBe(false);
        watch.sending(action);
        const waits = waiting(() => {
          if (waits.length !== 12) return;
          counts[kind] += times + more;
          usedAt = now;
        });
        expect(await watch.sent(signal)).toBe(more ? "used" : undefined);
        now += 1000;
        expect(await watch.busy(signal)).toBe(more === 1);
        vi.mocked(globalThis.setTimeout).mockRestore();
      }
    },
  );

  it.each([
    ["key", "key", 1],
    ["click", "left", 1],
    ["press of another button", "other", 1],
    ["scroll", "scroll", 1],
    ["pointer move", "move", 1],
    ["swipe", "move", 0],
  ] as const)(
    "#4856: the person's %s while the bot's own key isn't counted yet stops the text at that piece",
    async (_, kind, times) => {
      const { does, use, landed, waits } = await busyMac(400, 1, () => {
        if (waits.length === 6) use(kind, times);
      });
      expect(await does(type(LINE))).toEqual({ ...person, typed: { count: 16 } });
      expect(landed).toHaveLength(1);
      // At the next look. A key is told from the bot's once that one is counted too.
      expect(waits).toHaveLength(kind === "key" ? 9 : 6);
      expect(await does(key)).toEqual(person);
    },
  );

  it("#4856: keys that are never counted hold each piece for two seconds, and a person who types is seen", async () => {
    const { does, landed, waits } = await busyMac(Infinity);
    expect(await does(type(LINE))).toEqual(sent);
    expect(waits).toEqual(Array.from({ length: landed.length * 40 }, () => 50));
    vi.mocked(globalThis.setTimeout).mockRestore();
    const typing = await busyMac(Infinity, 1, () => {
      if ([20, 22].includes(typing.waits.length)) typing.use("key");
    });
    expect(await typing.does(type(LINE))).toEqual({ ...person, typed: { count: 16 } });
    expect(typing.landed).toHaveLength(1);
  });

  it("#4856: on a Mac that counts at once nothing waits, with one look after each input", async () => {
    const { does } = await looked();
    const waits = waiting();
    for (const action of [type(LINE), key, click]) expect(await does(action)).toEqual(sent);
    const counts = { key: 0, left: 0, right: 0, other: 0, scroll: 0, move: 0, idle: 0 };
    const read = vi.fn(async () => ({ ...counts }));
    const watch = personWatch(read);
    await watch.busy(signal);
    for (const [action, kind, times] of [
      [{ action: "type", text: "The garden opens" }, "key", 16],
      [{ action: "key", key: "enter", modifiers: [] }, "key", 1],
      [{ action: "click", ...at }, "left", 1],
    ] as [Sending, "key" | "left", number][]) {
      watch.sending(action);
      counts[kind] += times;
      read.mockClear();
      expect(await watch.sent(signal)).toBeUndefined();
      expect(read).toHaveBeenCalledOnce();
    }
    expect(waits).toEqual([]);
  });

  it.each(["Stop", "Take control"])(
    "#4856: %s ends the wait for the bot's own keys at once, with no further letter",
    async (how) => {
      const { host, landed } = await busyMac(900);
      const run = new AbortController();
      const waits = Promise.withResolvers<void>();
      // This wait never ends by itself.
      vi.mocked(globalThis.setTimeout).mockImplementation(((_: () => void, ms: number) => {
        if (ms === 50) waits.resolve();
        return 0;
      }) as unknown as typeof setTimeout);
      const text = host.perform(type(LINE), run.signal);
      await waits.promise;
      if (how === "Stop") run.abort();
      else host.close();
      expect(await text).toMatchObject({ status: "failed" });
      expect(landed).toHaveLength(1);
    },
  );

  it("#4856: a screen sharing session that opens ends that wait too", async () => {
    const { mac, does, landed, waits } = await busyMac(900, 1, () => {
      if (waits.length === 2) mac.sessions = 1;
    });
    mac.sessions = 0;
    expect(await does(type(LINE))).toEqual({ ...person, typed: { count: 0, unsure: true } });
    expect([landed.length, waits.length]).toEqual([1, 2]);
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
      // The bot waits for them before it goes on (#4856).
      waiting(() => {
        if (late > 0) use("key", late);
        late = 0;
      });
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
      now += 15_000;
      expect(await at.does(quiet)).toEqual({ status: "stale" });
    });
  });

  it.each([
    ["just over 15 seconds", 15_001],
    ["ten minutes", 600_000],
  ])(
    "#7341: a bot that hasn't looked since the person used the Mac has to look first, also after %s",
    async (_, later) => {
      const { does, use, landed } = await looked();
      use("key");
      now += later;
      for (const action of [key, click, type("hello"), { action: "move", ...at }] as const)
        expect(await does(action)).toEqual({ status: "stale" });
      expect(landed).toEqual([]);
      // Nothing to wait for: it is told at once to look.
      expect(await does(quiet)).toEqual({ status: "stale" });
      expect(await does(shot)).toMatchObject({ status: "picture" });
      for (const action of [key, click, type("hello")]) {
        expect(await does(action)).toEqual(sent);
        now += 5000;
      }
    },
  );

  it("#7341: a picture taken before the 15 seconds are over doesn't count", async () => {
    const { does, use } = await looked();
    use("left");
    now += 400;
    await does(shot);
    now += 400;
    expect(await does(click)).toEqual(person);
    now += 14_200;
    expect(await does(quiet)).toEqual({ status: "stale" });
    expect(await does(click)).toEqual({ status: "stale" });
    await does(shot);
    expect(await does(click)).toEqual(sent);
    // The same again after the next thing the person does.
    now += 400;
    use();
    now += 100;
    expect(await does(click)).toEqual(person);
    now += 15_000;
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

  it("#4830: a person who uses the keyboard during that wait holds the bot for their 15 seconds as ever", async () => {
    const { mac, use, does } = await sharing(0);
    mac.sessions = 1;
    expect(await does(key)).toEqual(person);
    now += 9000;
    use("key");
    now += 1000;
    expect(await does(quiet)).toEqual(person);
    now += 13_999;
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
    // What was known before that isn't forgotten: the bot looks once (#7296).
    for (const action of every) expect(await does(action)).toEqual({ status: "stale" });
    expect(await does(shot)).toMatchObject({ status: "picture" });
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
  onTestFinished(
    acceptComputer(
      near,
      () => {
        const stand = standInMac("cG5n");
        stand.mac.focus = "TextEdit";
        use = stand.use;
        return stand.host;
      },
      menu,
      ended,
    ),
  );
  return { far, menu, ended, use: (kind?: Parameters<typeof use>[0]) => use(kind) };
}

describe("#4626: an app and an added Mac's engine of different ages", () => {
  it("#4626: with an older engine a newer app never waits and says only what that engine knows", async () => {
    const { far, ended, use } = await app();
    const read = lines(far);
    const next = async () => response.parse((await read.next()).value);
    const say = (message: unknown) => far.write(JSON.stringify(request.parse(message)) + "\n");
    expect(await next()).toEqual({ version: 1 });
    say({ op: "show", actor: { kind: "bot", name: "Ada" } });
    say({ op: "bot", id: 1, action: shot });
    expect(await next()).toMatchObject({ id: 1, result: { status: "picture" } });
    let id = 1;
    const says = async (action: ComputerAction) => {
      say({ op: "bot", id: ++id, action });
      return next();
    };
    const again = () => ({ id, result: { status: "stale" } });
    for (const action of [key, click, type("a text of two pieces"), key]) {
      use("key");
      // It is told to look again, however long the person goes on (#7296).
      expect(await says(action)).toEqual(again());
      now += 1;
      expect(await says(shot)).toMatchObject({ result: { status: "picture" } });
      expect(await says(action)).toEqual(again());
      now += 15_000;
      expect(await says(action)).toEqual(again());
      expect(await says(shot)).toMatchObject({ result: { status: "picture" } });
      expect(await says(action)).toEqual({ id, result: sent });
      now += 20_000;
    }
    expect(ended).not.toHaveBeenCalled();
  });

  it.each([
    [7, "person", "stale"],
    [7, "old", "failed"],
    [1_000_007, "person", "person"],
    [1_000_007, "old", "failed"],
    [2_000_007, "person", "person"],
    [2_000_007, "old", "old"],
  ] as const)(
    "#7296: an engine that numbers its question %i and is answered %s hears %s, and how much of a text is in",
    async (id, status, heard) => {
      const [far, near] = duplexPair();
      const ended = vi.fn();
      const perform = vi.fn<ComputerHost["perform"]>(async () => ({ status, typed: { count: 3 } }));
      onTestFinished(acceptComputer(near, () => ({ perform, close() {} }), vi.fn(), ended));
      const read = lines(far);
      await read.next();
      for (const message of [
        { op: "show", actor: { kind: "bot", name: "Ada" } },
        { op: "bot", id, action: key },
      ])
        far.write(JSON.stringify(request.parse(message)) + "\n");
      const { value } = await read.next();
      expect(value).toMatchObject({ id, result: { status: heard } });
      // The strict rule of the engine that asked.
      if (id < 1_000_000) response.parse(value);
      if (heard === "stale") expect(value).toMatchObject({ result: { typed: { count: 3 } } });
      expect(ended).not.toHaveBeenCalled();
    },
  );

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
    now += 15_000;
    expect(await engine.perform(quiet, signal)).toEqual({ status: "stale" });
    expect(menu.mock.lastCall?.[0]).not.toHaveProperty("waiting");
    expect(ended).not.toHaveBeenCalled();
    expect(actor.stop).not.toHaveBeenCalled();
  });
});
