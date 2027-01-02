// A bot looks again before it types or clicks once anybody has used the Mac, or another window is in
// front, since its last look (#7296). The Mac, its driver and what macOS counts are stand-ins, and
// only the test moves the clock.
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { macTime, type ComputerAction } from "../src/computer.ts";
import { askLast, frontWindows, sameReceiver, seenIn } from "../src/mac/own-window.ts";
import type { macPipe } from "../src/mac/preview.ts";
import { standInMac } from "./stand-in-mac.ts";

const signal = new AbortController().signal;
const shot = { action: "screenshot" } as const;
const key: ComputerAction = { action: "key", key: "enter", modifiers: [] };
const at = { x: 120, y: 40 };
const click: ComputerAction = { action: "click", ...at };
const type = (text: string): ComputerAction => ({ action: "type", text });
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
const sent = { status: "sent" };
const stale = { status: "stale" };
const gaveUp = { status: "capture-failed" };
/** 60 characters. The driver gets 16, 16, 16 and 12. */
const LINE = "The garden opens at nine, and the gate stays open until six.";

let now: number;
beforeEach(() => {
  now = macTime();
  const clock = vi.spyOn(process.hrtime, "bigint");
  clock.mockImplementation(() => BigInt(now) * 1_000_000n);
  onTestFinished(() => clock.mockRestore());
});

/** A bot that has looked at a Mac nobody has used for a minute, with TextEdit in front. */
async function looked() {
  const stand = standInMac("cG5n");
  stand.mac.focus = "TextEdit";
  stand.use();
  now += 60_000;
  const does = (action: ComputerAction) => stand.host.perform(action, signal);
  const looks = async () => expect(await does(shot)).toMatchObject({ status: "picture" });
  await looks();
  now += 2000;
  return { ...stand, does, looks };
}

describe("#7296: a bot looks again before it goes on", () => {
  it.each([
    ["typed", "key"],
    ["clicked", "left"],
    ["scrolled", "scroll"],
    ["only moved the mouse", "move"],
  ] as const)(
    "#7296: nothing goes in once a person %s after its look, however long they have stopped since",
    async (_, kind) => {
      for (const pause of [15_000, 15_001, 60_000]) {
        const { does, looks, use, landed } = await looked();
        use(kind);
        now += pause;
        // It stays so until the bot has looked, whatever it tries.
        for (const action of [...every, ...every]) expect(await does(action)).toEqual(stale);
        expect(landed).toEqual([]);
        await looks();
        expect(await does(type("hello"))).toEqual(sent);
        expect(landed).toEqual([["TextEdit", "hello"]]);
      }
    },
  );

  it("#7296: a key while the picture is taken counts as after it", async () => {
    const { mac, does, looks, use, landed } = await looked();
    mac.looking = () => {
      now += 40;
      use("key");
      now += 40;
    };
    await looks();
    now += 15_000;
    expect(await does(click)).toEqual(stale);
    expect(landed).toEqual([]);
    delete mac.looking;
    await looks();
    expect(await does(click)).toEqual(sent);
  });

  it("#7296: a look during the quiet period has to be taken again", async () => {
    const { does, looks, use } = await looked();
    use("key");
    now += 500;
    await looks();
    now += 14_499;
    expect(await does(key)).toEqual({ status: "person" });
    now += 1;
    expect(await does(key)).toEqual(stale);
    await looks();
    expect(await does(key)).toEqual(sent);
  });

  it("#7296: its own typing and clicking never count as a person's, however long ago", async () => {
    const { does } = await looked();
    for (const action of [...every, type(LINE), key]) {
      expect(await does(action)).toEqual(sent);
      now += 20_000;
    }
  });

  it("#7296: what a person did stays known when the helper can no longer say it", async () => {
    const { mac, does, looks, use } = await looked();
    use("key");
    now += 15_000;
    expect(await does(key)).toEqual(stale);
    mac.silent = true;
    for (const action of every) expect(await does(action)).toEqual(stale);
    delete mac.silent;
    await looks();
    // In the last piece of a text it all goes in. What comes next waits for a look all the same.
    mac.typing = () => use("key");
    expect(await does(type("hello"))).toEqual(sent);
    mac.silent = true;
    now += 5000;
    expect(await does(key)).toEqual(stale);
  });

  it("#7296: a key of a person's while the bot types is known from then on, also in the millisecond of the look", async () => {
    for (const [text, answer] of [
      [LINE, { status: "person", typed: { count: 16 } }],
      ["hello", sent],
    ] as const) {
      const { mac, does, looks, use, landed } = await looked();
      await looks();
      mac.typing = () => use("key");
      expect(await does(type(text))).toEqual(answer);
      mac.typing = undefined;
      mac.silent = true;
      now += 5000;
      for (const action of every) expect(await does(action)).toEqual(stale);
      expect(landed).toHaveLength(1);
    }
  });

  it("#7296: what the bot does itself in the millisecond of its look never makes it look again", async () => {
    const { does, looks } = await looked();
    // The clock stands still: each look, key and click is in the same one.
    await looks();
    for (const action of [...every, type(LINE)]) {
      expect(await does(action)).toEqual(sent);
      expect(await does(action)).toEqual(sent);
      await looks();
      expect(await does(action)).toEqual(sent);
    }
  });

  it("#7296: an answer that is slow to come never makes the bot's own keys a person's", async () => {
    for (const slow of [1, 40, 150, 900]) {
      const { mac, does, use } = await looked();
      mac.answering = () => void (now += slow);
      expect(await does(type(LINE))).toEqual(sent);
      expect(await does(key)).toEqual(sent);
      expect(await does(type(LINE))).toEqual(sent);
      // A person's key still is one.
      use("key");
      now += 15_000;
      expect(await does(key)).toEqual(stale);
    }
  });

  it.each([
    ["another app", { focus: "Notes" }],
    ["another window of the same app", { window: 2 }],
    ["a dialog", { dialog: 9 }],
  ])("#7296: nothing goes in with %s in front, though nobody used the Mac", async (_, change) => {
    const { mac, does, looks, landed } = await looked();
    Object.assign(mac, change);
    for (const action of every) expect(await does(action)).toEqual(stale);
    expect(landed).toEqual([]);
    await looks();
    expect(await does(key)).toEqual(sent);
  });

  it("#7296: a press waits for a look once another window lies where it goes, also one that took no keyboard", async () => {
    const { mac, does, looks, landed } = await looked();
    const drag: ComputerAction = { action: "drag", ...at, to: { x: 130, y: 50 } };
    // Only over the end of the drag.
    mac.over = { id: 9, x: 125 };
    expect(await does(drag)).toEqual(stale);
    expect(landed).toEqual([]);
    expect(await does(click)).toEqual(sent);
    // And over where the click goes. The keyboard is where it was.
    mac.over = { id: 9, x: 100 };
    expect(await does(click)).toEqual(stale);
    expect(await does(key)).toEqual(sent);
    await looks();
    expect(await does(click)).toEqual(sent);
    expect(await does(drag)).toEqual(sent);
  });

  it("#7296: a window that lets a press through doesn't hide that another one lies under it now", async () => {
    const { mac, does, looks, landed } = await looked();
    mac.over = { id: 9, x: 0, through: true };
    await looks();
    // The same as in the picture, so the press goes through it as before.
    expect(await does(click)).toEqual(sent);
    mac.right = 72;
    expect(await does(click)).toEqual(stale);
    expect(await does({ action: "drag", ...at, to: { x: 130, y: 50 } })).toEqual(stale);
    expect(landed).toEqual([["TextEdit", "click"]]);
    // One under the window that takes the press doesn't matter.
    mac.over = { id: 9, x: 0 };
    await looks();
    mac.right = 73;
    expect(await does(click)).toEqual(sent);
    // The bot saw that window take the press. It is gone, and what lay under it would get it.
    mac.over = undefined;
    await looks();
    mac.over = { id: 9, x: 0 };
    await looks();
    mac.over = undefined;
    expect(await does(click)).toEqual(stale);
    // One that only shows something came over it since: the press still goes where the bot saw it go.
    await looks();
    mac.over = { id: 10, x: 0, through: true };
    expect(await does(click)).toEqual(sent);
  });

  it("#7296: a menu or a banner that would get the press stops it, and one that wouldn't stops nothing", async () => {
    const { mac, does, looks } = await looked();
    const drag: ComputerAction = { action: "drag", ...at, to: { x: 130, y: 50 } };
    mac.over = { id: 9, x: 140, high: true };
    for (const action of every) expect(await does(action)).toEqual(sent);
    mac.over = { id: 9, x: 125, high: true };
    expect(await does(drag)).toEqual(stale);
    expect(await does(click)).toEqual(sent);
    mac.over = { id: 9, x: 100, high: true };
    expect(await does(click)).toEqual(stale);
    expect(await does(key)).toEqual(sent);
    // One the bot has seen it can press.
    await looks();
    expect(await does(click)).toEqual(sent);
    // One that opens as the picture is taken may not be in it. The picture still counts.
    mac.over = undefined;
    let taken = 0;
    mac.looking = () => {
      taken += 1;
      mac.over = { id: 11, x: 100, high: true };
    };
    await looks();
    expect(taken).toBe(1);
    expect(await does(key)).toEqual(sent);
    expect(await does(click)).toEqual(stale);
  });

  it("#7296: no key goes in while an app doesn't say which of its windows has the keyboard, and a click still does", async () => {
    const { mac, does, looks } = await looked();
    mac.mute = true;
    await looks();
    expect(await does(key)).toEqual(stale);
    expect(await does(click)).toEqual(sent);
    expect(await does(type("hello"))).toEqual(stale);
    await looks();
    expect(await does(key)).toEqual(gaveUp);
    mac.mute = false;
    await looks();
    expect(await does(key)).toEqual(sent);
  });

  it("#7296: no key goes into a window on another display, which the picture doesn't show, and a click in the picture still does", async () => {
    const { mac, does, looks, landed } = await looked();
    mac.elsewhere = true;
    await looks();
    expect(await does(key)).toEqual(stale);
    expect(await does(type("hello"))).toEqual(gaveUp);
    // The bot can bring a window it sees forward.
    expect(await does(click)).toEqual(sent);
    expect(landed).toEqual([["TextEdit", "click"]]);
    // Moved into the picture since, it still hasn't been seen.
    mac.elsewhere = false;
    expect(await does(key)).toEqual(stale);
    await looks();
    expect(await does(key)).toEqual(sent);
  });

  it("#7296: nothing goes into Clawtrate when what lay over it goes away between the last two questions", async () => {
    const { mac, does, looks, landed } = await looked();
    const own: ComputerAction = { action: "click", x: 40, y: 40 };
    const drag: ComputerAction = { action: "drag", ...at, to: { x: 40, y: 40 } };
    for (const [action, ends] of [
      [own, 1],
      [drag, 2],
    ] as const) {
      mac.over = { id: 9, x: 0 };
      let asked = 0;
      // Every end was just said to land in that window.
      mac.landing = () => {
        if (++asked === ends) mac.over = undefined;
      };
      expect(await does(action)).toEqual(stale);
    }
    // The same for a key: the picture was taken while Clawtrate had the keyboard.
    mac.landing = undefined;
    mac.focus = "Clawtrate";
    await looks();
    mac.focus = "TextEdit";
    mac.landing = () => (mac.focus = "Clawtrate");
    expect(await does(key)).toEqual(stale);
    expect(landed).toEqual([]);
  });

  it("#7296: windows that change while the helper answers hold the input, and that is no missing answer", async () => {
    const { mac, does, looks, landed } = await looked();
    mac.blind = "moving";
    for (let i = 0; i < 5; i++) expect(await does(key)).toEqual(stale);
    for (let i = 0; i < 5; i++) expect(await does(shot)).toEqual(stale);
    mac.blind = undefined;
    expect(await does(key)).toEqual(stale);
    expect(landed).toEqual([]);
    await looks();
    expect(await does(key)).toEqual(sent);
  });

  it("#7296: what happens between the questions before an input counts, up to the last one", async () => {
    for (const [change, status] of [
      ["window", "stale"],
      ["person", "person"],
    ] as const)
      for (const action of [key, click, type("hello")]) {
        const { mac, does, use, landed } = await looked();
        // It has just been said that this wouldn't land in Clawtrate.
        mac.landing = () => (change === "window" ? void (mac.focus = "Notes") : use("key"));
        expect(await does(action)).toEqual({ status });
        expect(landed).toEqual([]);
      }
  });

  it("#7296: a picture counts only with the same windows before and after it, and is taken once more otherwise", async () => {
    const { mac, does, looks } = await looked();
    let taken = 0;
    mac.looking = () => {
      if (++taken === 1) mac.window = 2;
    };
    await looks();
    expect(taken).toBe(2);
    expect(await does(key)).toEqual(sent);
    // The picture shows the second window. The first one is back before the bot goes on.
    mac.window = 1;
    expect(await does(key)).toEqual(stale);
    // Windows that go on moving give no picture to go by.
    mac.looking = () => void (mac.window += 1);
    expect(await does(shot)).toEqual(stale);
    expect(await does(key)).toEqual(stale);
    delete mac.looking;
    await looks();
    expect(await does(key)).toEqual(sent);
  });

  it.each(["before", "after"])(
    "#7296: a picture taken once more without an answer %s it leaves none to go by, whichever window comes back",
    async (when) => {
      const { mac, does, looks, landed } = await looked();
      let taken = 0;
      let asked = 0;
      mac.looking = () => {
        taken += 1;
        if (taken === 1) mac.window = 2;
        else mac.blind = true;
      };
      // The second answer is the one after the first picture.
      mac.answering = () => {
        if (++asked === 2 && when === "before") mac.blind = true;
      };
      expect(await does(shot)).toEqual(stale);
      expect(taken).toBe(2);
      mac.looking = mac.answering = mac.blind = undefined;
      for (const window of [2, 1]) {
        mac.window = window;
        for (const action of every) expect(await does(action)).toEqual(stale);
      }
      expect(landed).toEqual([]);
      await looks();
      expect(await does(click)).toEqual(sent);
    },
  );

  it("#7296: a window that is back in front before the bot goes on changes nothing", async () => {
    const { mac, does } = await looked();
    mac.window = 2;
    now += 500;
    mac.window = 1;
    expect(await does(key)).toEqual(sent);
  });

  it("#7296: no answer is no permission, and with the second action it holds up the bot stops", async () => {
    const { mac, does, landed } = await looked();
    mac.blind = true;
    expect(await does(key)).toEqual(stale);
    expect(await does(shot)).toEqual(gaveUp);

    // A picture without its windows is none, and counts once though both answers are missing.
    const second = await looked();
    second.mac.blind = true;
    expect(await second.does(shot)).toEqual(stale);
    for (const action of every) expect(await second.does(action)).toEqual(stale);
    expect(await second.does(shot)).toEqual(gaveUp);

    // One that works out in between doesn't start it anew.
    const third = await looked();
    third.mac.blind = true;
    expect(await third.does(shot)).toEqual(stale);
    third.mac.blind = undefined;
    await third.looks();
    third.mac.blind = true;
    expect(await third.does(click)).toEqual(gaveUp);
    expect([...landed, ...second.landed, ...third.landed]).toEqual([]);
  });

  it("#7296: answers that come and go don't keep a bot looking for ever, and one that goes in starts anew", async () => {
    const { mac, does, looks } = await looked();
    for (let i = 0; i < 3; i++) {
      mac.blind = true;
      expect(await does(key)).toEqual(stale);
      delete mac.blind;
      await looks();
      expect(await does(key)).toEqual(sent);
    }
    mac.blind = true;
    expect(await does(key)).toEqual(stale);
    delete mac.blind;
    await looks();
    mac.blind = true;
    expect(await does(key)).toEqual(gaveUp);
  });

  it("#7296: a helper from before the question is said to be too old, and nothing goes in", async () => {
    const { mac, does, landed } = await looked();
    mac.blind = "old";
    expect(await does(key)).toEqual({ status: "old" });
    expect(await does(shot)).toEqual({ status: "old" });
    expect(landed).toEqual([]);
  });

  it("#7296: a window that comes forward between two pieces of a text ends it there, for sure", async () => {
    const { mac, does, looks, landed } = await looked();
    let pieces = 0;
    mac.typing = (count) => (pieces = count);
    mac.checking = () => {
      if (pieces === 2) mac.window = 2;
    };
    expect(await does(type(LINE))).toEqual({ ...stale, typed: { count: 32 } });
    mac.checking = undefined;
    await looks();
    expect(await does(type(LINE.slice(32)))).toEqual(sent);
    expect(landed.map(([, text]) => text).join("")).toBe(LINE);
  });

  it.each([
    [1, 0],
    [2, 16],
    [4, 48],
  ])(
    "#7296: one that comes forward in piece %i leaves that piece unsure: %i characters are typed",
    async (piece, count) => {
      const { mac, does, landed } = await looked();
      mac.typing = (typed) => {
        if (typed === piece) mac.window = 2;
      };
      expect(await does(type(LINE))).toEqual({ ...stale, typed: { count, unsure: true } });
      expect(landed).toHaveLength(piece);
    },
  );

  it("#7299: switching displays during the first keyboard check discards the picture before returning it", async () => {
    const checking = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<boolean>();
    const back = vi.fn();
    const { mac, host, landed, use } = standInMac("cG5n", undefined, {
      held: () => back,
      taken: () => {
        checking.resolve();
        return answer.promise;
      },
    });
    mac.display = 123;
    use();
    now += 60_000;
    const first = host.perform(shot, signal);
    await checking.promise;
    mac.display = 456;
    host.displayChanged();
    answer.resolve(true);
    expect(await first).toEqual(stale);
    expect(back).not.toHaveBeenCalled();
    mac.focus = "TextEdit";
    expect(await host.perform(click, signal)).toEqual(stale);
    expect(await host.perform(key, signal)).toEqual(stale);
    expect(landed).toEqual([]);
    expect(await host.perform(shot, signal)).toMatchObject({ status: "picture" });
    expect(await host.perform(click, signal)).toEqual(sent);
  });

  it("#7299: a different main display stops a piece still being typed and requires another look", async () => {
    const { mac, does, looks, landed } = await looked();
    mac.display = 123;
    await looks();
    const held = Promise.withResolvers<void>();
    const checked = Promise.withResolvers<void>();
    const closed = vi.fn();
    mac.closed = closed;
    mac.typing = (piece) => {
      if (piece !== 2) return;
      mac.display = 456;
      mac.answering = checked.resolve;
      return held.promise;
    };

    const typing = does(type(LINE));
    await checked.promise;
    // Let the monitor act on the answer. The driver still hasn't answered its typing call.
    await new Promise<void>((done) => setImmediate(done));
    try {
      expect(closed).toHaveBeenCalledTimes(1);
    } finally {
      held.reject(new Error("Driver closed"));
    }
    expect(await typing).toEqual({ ...stale, typed: { count: 16, unsure: true } });
    mac.answering = mac.typing = undefined;
    // Even returning to the original display cannot make that picture current again.
    mac.display = 123;
    now += 5000;
    expect(await does(type("more"))).toEqual(stale);
    expect(await does(click)).toEqual(stale);
    expect(landed).toHaveLength(2);
    await looks();
    expect(await does(type("more"))).toEqual(sent);
  });

  it("#7296: a piece isn't sure when the keyboard was elsewhere for a moment while it was typed", async () => {
    const { mac, does, looks, landed } = await looked();
    mac.typing = (count) => {
      if (count !== 2) return undefined;
      mac.window = 2;
      // The driver is done, and the window back, once it has been asked in between.
      return new Promise<void>((done) => {
        mac.answering = () => {
          mac.answering = undefined;
          mac.window = 1;
          done();
        };
      });
    };
    expect(await does(type(LINE))).toEqual({ ...stale, typed: { count: 16, unsure: true } });
    expect(landed).toHaveLength(2);
    mac.typing = undefined;
    await looks();
    expect(await does(type("hello"))).toEqual(sent);
  });

  it("#7296: a Return that itself changes the window isn't sure either, and nothing follows it", async () => {
    const { mac, does, landed } = await looked();
    mac.typing = (count) => {
      if (count === 2) mac.window = 2;
    };
    expect(await does(type("one\ntwo"))).toEqual({ ...stale, typed: { count: 3, unsure: true } });
    expect(landed.map(([, text]) => text)).toEqual(["one", "\n"]);
  });

  it("#7296: of a piece the driver says went in partly, only that part is sure", async () => {
    const { mac, does, looks, landed } = await looked();
    mac.typing = (count) => (mac.partly = count === 2 ? 5 : undefined);
    expect(await does(type(LINE))).toEqual({ ...stale, typed: { count: 21, unsure: true } });
    expect(landed.map(([, text]) => text).join("")).toBe(LINE.slice(0, 21));
    mac.typing = () => (mac.partly = undefined);
    await looks();
    expect(await does(type(LINE.slice(21)))).toEqual(sent);
  });

  it("#7296: a Return in a text isn't pressed in a window that came forward before it", async () => {
    const { mac, does, landed } = await looked();
    let pieces = 0;
    mac.typing = (count) => (pieces = count);
    mac.checking = () => {
      if (pieces === 1) mac.focus = "Notes";
    };
    expect(await does(type("one\ntwo"))).toEqual({ ...stale, typed: { count: 3 } });
    expect(landed).toEqual([["TextEdit", "one"]]);
  });

  it("#7296: a device in control goes by its own picture, as before", async () => {
    const { host, mac, use } = await looked();
    const lease = host.controller!();
    expect(await lease.perform(shot, signal)).toMatchObject({ status: "picture" });
    use("key");
    mac.window = 2;
    expect(await lease.perform(click, signal, now + 1000)).toEqual(sent);
  });

  it("#7296: while a person writes in Clawtrate the bot looks again and goes on, and nothing of its lands there", async () => {
    // A host's wait is over at once, with the clock moved on by it. The look at the keyboard while a
    // piece is typed never comes: each piece is in before it.
    const timer = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      done: () => void,
      ms: number,
    ) => {
      if (ms === 20) return 0;
      now += ms;
      queueMicrotask(done);
      return 0;
    }) as unknown as typeof setTimeout);
    onTestFinished(() => timer.mockRestore());
    const { mac, does, looks, use, landed } = await looked();
    mac.focus = "Clawtrate";
    await looks();
    for (let message = 0; message < 3; message++) {
      // They write, and stop to read. The bot planned its click on a picture from before that.
      use("key", 12);
      now += 1000;
      expect(await does(click)).toEqual({ status: "person" });
      now += 4000;
      expect(await does(click)).toEqual({ status: "person" });
      now += 10_000;
      expect(await does(click)).toEqual(stale);
      await looks();
      // A key would go into their message: that is refused for good, and no look changes it.
      expect(await does(key)).toEqual({ status: "own-window" });
      expect(landed).toEqual([]);
    }
    // Nobody writes: the bot brings TextEdit forward, one look, and the text goes in there.
    expect(await does(click)).toEqual({ status: "behind" });
    mac.focus = "TextEdit";
    expect(await does(click)).toEqual(stale);
    await looks();
    expect(await does(click)).toEqual(sent);
    expect(await does(type("hello"))).toEqual(sent);
    expect(landed).toEqual([
      ["TextEdit", "click"],
      ["TextEdit", "hello"],
    ]);
  });

  /** How often a bot has to look for all of `actions` to go in: after its first look, only when told. */
  async function looksFor(actions: ComputerAction[], before?: (mac: { focus: string }) => void) {
    const { mac, does, looks } = await looked();
    let count = 1;
    if (before) {
      before(mac);
      await looks();
      count += 1;
    }
    for (const action of actions) {
      now += 4000;
      let result = await does(action);
      if (result.status === "behind") mac.focus = "TextEdit";
      if (result.status === "stale" || result.status === "behind") {
        await looks();
        count += 1;
        // Never twice for one action.
        result = await does(action);
      }
      expect(result).toEqual(sent);
    }
    return before ? count - 1 : count;
  }
  const fields = Array.from({ length: 10 }, (_, i) => [click, type(`Field ${i + 1}`)]).flat();

  it("#7296: a form of ten fields takes one look when its window is in front, as before", async () => {
    expect(await looksFor(fields)).toBe(1);
  });

  it("#7296: and one more when the bot has to bring the form's app forward, not one for each field", async () => {
    // The form is in TextEdit's window, which lies behind Notes.
    expect(await looksFor(fields, (mac) => (mac.focus = "Notes"))).toBe(2);
  });
});

describe("#7296: the helper's one answer right before an input", () => {
  const asked = (answer: string, points: { x: number; y: number }[] = []) => {
    const helper = { read: vi.fn(async () => answer), close: vi.fn() };
    const said = askLast(helper as ReturnType<typeof macPipe>)(points, signal);
    return { helper, said };
  };
  const USE = "7 1 0 0 12 90 0.250 0";

  it("#7296: says the windows, who gets a press at each point and how much the Mac was used", async () => {
    const { helper, said } = asked(`501 77 77 0;77 -20 40 300 200 1||${USE}`);
    const answer = await said;
    if (typeof answer !== "object") throw new Error("no answer");
    expect(answer.windows).toMatchObject({ keys: "501 77 77 0", told: true });
    expect(answer.use).toMatchObject({ key: 7, idle: 250, sessions: 0 });
    expect(answer.hits).toEqual([]);
    // The window with the keyboard isn't in the picture, and an app without any has none to see.
    expect(await asked(`501 78 77 0;77 0 0 300 200 1||${USE}`).said).toMatchObject({
      windows: { told: false },
    });
    expect(await asked(`501 0 77 0||${USE}`).said).toMatchObject({ windows: { told: true } });
    expect(helper.read.mock.calls).toEqual([["w0\n"]]);
    expect(helper.close).not.toHaveBeenCalled();
    const drag = asked(`501 -1 77 0|77 78|${USE}`, [
      { x: 1.5, y: 2 },
      { x: 3, y: 4 },
    ]);
    expect(await drag.said).toMatchObject({ hits: [77, 78], windows: { told: false } });
    expect(drag.helper.read.mock.calls).toEqual([["w2 1.5 2 3 4\n"]]);
  });

  it.each([
    ["the windows can't be told", `-||${USE}`, undefined, false],
    ["they changed meanwhile", `~||${USE}`, "moving", false],
    ["it is no answer", "failed", undefined, true],
    ["it is empty", "", undefined, true],
    ["the use is missing", "501 77 77 0|", undefined, true],
    ["the use is no count", "501 77 77 0||1 2 3", undefined, true],
    ["a window is no number", `501 77 77 0;Notes 0 0 1 1 1||${USE}`, undefined, true],
    ["it speaks of a point nobody asked about", `501 77 77 0|77|${USE}`, undefined, true],
    ["there is more", `501 77 77 0||${USE}|1`, undefined, true],
  ])("#7296: names no window when %s", async (_, answer, said, stray) => {
    const { helper, said: is } = asked(answer);
    expect(await is).toBe(said);
    // A stray line never answers the next question.
    expect(helper.close).toHaveBeenCalledTimes(stray ? 1 : 0);
  });

  it.each(["ready", "recording", "accessibility", "locked", "display"])(
    "#7296: a helper from before the question answers it as a check of the Mac: %s",
    async (answer) => {
      expect(await asked(answer).said).toBe("old");
    },
  );

  const front = (...windows: string[]) => frontWindows(["501 77 77 0", ...windows].join(";"))!;
  const PANEL = "9 100 0 50 50 1";
  const FORM = "77 0 0 300 200 1";
  const MENU = "30 100 0 80 90 0";

  it("#7296: a press goes where the bot saw it go only with the same window under it and all that lay over it", () => {
    const point = { x: 120, y: 40 };
    const same = (seen: string[], now: string[], hit: number) =>
      sameReceiver(front(...seen), front(...now), point, hit);
    expect(same([PANEL, FORM], [PANEL, FORM], 9)).toBe(true);
    expect(same([PANEL, FORM], [PANEL, FORM], 77)).toBe(true);
    // Another one gets it: a new one, one macOS doesn't name, and one the list doesn't have.
    expect(same([FORM], [PANEL, FORM], 9)).toBe(false);
    expect(same([FORM], [FORM], 0)).toBe(false);
    expect(same([FORM], [FORM], 500)).toBe(false);
    // The one that lay over it is gone, or elsewhere.
    expect(same([PANEL, FORM], [FORM], 77)).toBe(false);
    expect(same([PANEL, FORM], ["9 110 0 50 50 1", FORM], 77)).toBe(false);
    // The window itself has moved.
    expect(same([FORM], ["77 5 0 300 200 1"], 77)).toBe(false);
    // One that lets the press through came over it, and one elsewhere is gone.
    expect(same(["8 200 0 50 50 1", FORM], [MENU, FORM], 77)).toBe(true);
  });

  it("#7299: the same windows on a different main display invalidate the picture", () => {
    const before = frontWindows(`501 77 77 0 123;${FORM}`)!;
    const after = frontWindows(`501 77 77 0 456;${FORM}`)!;
    expect(seenIn(before, before)).toEqual(before);
    expect(seenIn(before, after)).toBeUndefined();
    expect(before.keys).not.toBe(after.keys);
  });

  it("#7296: a picture shows for sure what was there before and after it", () => {
    expect(seenIn(front(PANEL, FORM), front(PANEL, FORM))?.windows).toHaveLength(2);
    expect(seenIn(front(PANEL, FORM), front(FORM))).toBeUndefined();
    expect(seenIn(front(PANEL, FORM), front(FORM, PANEL))).toBeUndefined();
    expect(seenIn(front(FORM), frontWindows(`501 78 77 0;${FORM}`)!)).toBeUndefined();
    for (const [before, after] of [
      [[MENU, FORM], [FORM]],
      [[FORM], [MENU, FORM]],
    ] as const)
      expect(seenIn(front(...before), front(...after))?.windows.map(({ id }) => id)).toEqual([77]);
  });
});
