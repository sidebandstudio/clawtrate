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

  // As the driver types: each letter's key goes up, and 8 ms later the next goes down or it answers.
  const LONG = "The garden opens at nine, and the gate stays open until six.";
  describe.each([10, 60, 150])("#4626: %i ms between two pieces of a text", (gap) => {
    async function typing(between: (piece: number) => void = () => (now += gap)) {
      const at = await looked();
      let piece = 0;
      at.mac.typing = (count) => {
        piece = count;
        now += 240;
        at.use();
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

  it.each(["ready", "failed", "", "1 2 3 4 5", "1 2 3 4 5 x", "-1 2 3 4 5 0.100"])(
    "#4626: the helper's answer %j is no count",
    async (answer) => {
      const helper = { read: vi.fn(async () => answer), close: vi.fn() };
      const read = inputUse(helper as ReturnType<typeof macPipe>);
      expect(await read(signal)).toBeUndefined();
      helper.read.mockResolvedValue("7 1 0 0 12 0.250");
      expect(await read(signal)).toEqual({
        key: 7,
        left: 1,
        right: 0,
        other: 0,
        scroll: 12,
        idle: 250,
      });
      expect(helper.read.mock.calls).toEqual([["u"], ["u"]]);
      expect(helper.close).toHaveBeenCalledOnce();
    },
  );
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
      (_, waits) => {
        const stand = standInMac("cG5n", undefined, waits);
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
