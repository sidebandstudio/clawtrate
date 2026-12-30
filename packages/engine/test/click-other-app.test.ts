// What a bot hears of a click the Mac refused, and of one that may have missed its window (#7296). The
// Mac and its driver are stand-ins, and only the test moves the clock.
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { macTime, type ComputerAction, type ComputerResult } from "../src/computer.ts";
import { standInMac } from "./stand-in-mac.ts";

const signal = new AbortController().signal;
const shot = { action: "screenshot" } as const;
const at = { x: 120, y: 40 };
const click: ComputerAction = { action: "click", ...at };
const drag: ComputerAction = { action: "drag", ...at, to: { x: 130, y: 50 } };
const presses: ComputerAction[] = [
  click,
  { action: "double_click", ...at },
  { action: "right_click", ...at },
  drag,
  { action: "scroll", ...at, direction: "down", amount: 3 },
];
const move: ComputerAction = { action: "move", ...at };
const key: ComputerAction = { action: "key", key: "enter", modifiers: [] };
const sent = { status: "sent" };
const behind = { status: "behind" };

let now: number;
beforeEach(() => {
  now = macTime();
  const clock = vi.spyOn(process.hrtime, "bigint");
  clock.mockImplementation(() => BigInt(now) * 1_000_000n);
  onTestFinished(() => clock.mockRestore());
});

/** A bot that has looked at a Mac nobody has used for a minute, with `front` in front of it. */
async function looked(front = "TextEdit") {
  const stand = standInMac("cG5n");
  stand.mac.focus = front;
  stand.use();
  now += 60_000;
  const does = (action: ComputerAction) => stand.host.perform(action, signal);
  const looks = async () => expect(await does(shot)).toMatchObject({ status: "picture" });
  await looks();
  now += 2000;
  return { ...stand, does, looks };
}

describe("#7296: a click the Mac refuses, or that may have missed", () => {
  it.each(["Notes", "Clawtrate"])(
    "#7296: the bot hears that the app there isn't in front, with %s in front, and goes on",
    async (front) => {
      const { mac, does, landed, asked } = await looked(front);
      for (const action of [...presses, move])
        expect(await does(action), action.action).toEqual(behind);
      expect(asked).toHaveLength(presses.length + 1);
      expect(landed).toEqual([]);
      expect(mac.focus).toBe(front);
      // The same driver goes on, so cmd+tab gets the bot there.
      expect(await does({ action: "key", key: "tab", modifiers: ["cmd"] })).toEqual(sent);
    },
  );

  it("#7296: after a refusal the look still counts, and the person's next move is still theirs", async () => {
    const { does, use, landed } = await looked();
    // Clawtrate's own window, where the pointer only moves to.
    expect(await does({ action: "move", x: 40, y: 40 })).toEqual(behind);
    expect(await does(click)).toEqual(sent);
    now += 5000;
    expect(await does({ action: "move", x: 40, y: 40 })).toEqual(behind);
    now += 1000;
    use("move");
    expect(await does(click)).toEqual({ status: "person" });
    expect(landed).toHaveLength(1);
  });

  it("#7296: two windows in the same place: a press as the one on top closes isn't said to have gone in, and the bot looks first", async () => {
    for (const action of presses) {
      // TextEdit keeps the keyboard, so nothing but the press itself makes the bot look.
      const { mac, does, looks, landed } = await looked();
      mac.over = { id: 9, x: 80 };
      await looks();
      mac.pressing = () => delete mac.over;
      expect(await does(action), action.action).toEqual({ status: "elsewhere" });
      expect(landed).toHaveLength(1);
      delete mac.pressing;
      for (const next of [click, move, key, { action: "type", text: "hello" } as const])
        expect(await does(next)).toEqual({ status: "stale" });
      expect(landed).toHaveLength(1);
      await looks();
      expect(await does(click)).toEqual(sent);
    }
  });

  it("#7296: nor a drag when the window it began in closes in that moment", async () => {
    const { mac, does, looks } = await looked();
    mac.over = { id: 9, x: 125 };
    await looks();
    mac.pressing = () => delete mac.over;
    const from: ComputerAction = { action: "drag", x: 130, y: 50, to: at };
    expect(await does(from)).toEqual({ status: "elsewhere" });
  });

  it.each(["Mail", "Clawtrate"])(
    "#7296: a window of %s covers only the start of a drag during the press, so the bot must look again",
    async (app) => {
      const { mac, does, landed } = await looked();
      mac.pressing = () => (mac.over = { id: 9, x: 125, app });
      expect(await does({ action: "drag", x: 130, y: 50, to: at })).toEqual({
        status: "elsewhere",
      });
      delete mac.pressing;
      expect(await does(click)).toEqual({ status: "stale" });
      expect(landed).toEqual([[app, "drag"]]);
    },
  );

  it("#7296: dragging a window away may uncover one that was already underneath", async () => {
    const { mac, does, looks } = await looked();
    mac.over = { id: 9, x: 125 };
    await looks();
    mac.pressing = () => (mac.over = { id: 9, x: 140 });
    expect(await does({ action: "drag", x: 130, y: 50, to: at })).toEqual(sent);
  });

  it.each([
    ["another app's window", { id: 9, x: 100, app: "Mail" }],
    ["Clawtrate's own window", { id: 9, x: 100, app: "Clawtrate" }],
  ])("#7296: nor when %s comes over it in that moment", async (_, over) => {
    for (const action of presses) {
      const { mac, does } = await looked();
      mac.pressing = () => (mac.over = over);
      expect(await does(action), action.action).toEqual({ status: "elsewhere" });
    }
  });

  it("#7296: the same window moved under the point during a click or scroll, so the bot looks again", async () => {
    for (const action of presses) {
      if (action.action === "drag") continue;
      const { mac, does, looks } = await looked();
      mac.over = { id: 9, x: 95 };
      await looks();
      mac.pressing = () => (mac.over = { id: 9, x: 110 });
      expect(await does(action), action.action).toEqual({ status: "elsewhere" });
      delete mac.pressing;
      expect(await does(key)).toEqual({ status: "stale" });
    }
  });

  it("#7296: nor when nobody can say afterwards what is there", async () => {
    for (const blind of [true, "moving"] as const) {
      const { mac, does } = await looked();
      mac.pressing = () => (mac.blind = blind);
      expect(await does(click)).toEqual({ status: "elsewhere" });
    }
  });

  it("#7296: a press that opens a menu, picks from one or needs a moment to bring its window forward has gone in", async () => {
    const { mac, does, looks } = await looked();
    mac.pressing = () => (mac.over = { id: 11, x: 100, high: true });
    expect(await does({ action: "right_click", ...at })).toEqual(sent);
    await looks();
    mac.pressing = () => delete mac.over;
    expect(await does(click)).toEqual(sent);
    await looks();
    mac.pressing = () => {
      mac.blind = "moving";
      setTimeout(() => (mac.blind = undefined), 60);
    };
    expect(await does(click)).toEqual(sent);
  });

  it("#7296: a device in control gets the same answer, and its driver goes on", async () => {
    const { host, does, landed } = await looked("Notes");
    const lease = host.controller!();
    expect(await lease.perform(shot, signal)).toMatchObject({ status: "picture" });
    const result: ComputerResult = await lease.perform(click, signal, now + 1000);
    expect(result).toEqual(behind);
    expect(landed).toEqual([]);
    expect(await lease.perform(key, signal, now + 1000)).toEqual(sent);
    expect(await does(shot)).toMatchObject({ status: "picture" });
  });
});
