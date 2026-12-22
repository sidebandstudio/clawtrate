// The tasks one view holds open: the chat a search result was opened from is held only while
// there is room (#4069), against a real engine in this process.
import { describe, expect, it } from "vitest";
import { bot, engine, peer } from "./engine.ts";

describe("a view's open tasks", () => {
  it("#4069: a view with no room left closes the chat kept for the way back, so a result still opens", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me);
    const keys: string[] = [];
    for (const label of ["Left", "Second", "Third", "Fourth", "Result", "One more"]) {
      const { key } = await me.apply({ type: "newTask", botId, label });
      keys.push(key);
    }
    const [left, second, third, fourth, result, more] = keys as [
      string,
      string,
      string,
      string,
      string,
      string,
    ];
    const open = (key: string, spare = false) =>
      me.apply(
        spare
          ? { type: "openSession", key, preview: true, spare: true }
          : { type: "openSession", key },
      );
    for (const key of [left, second, third, fourth]) await open(key);
    await open(left, true);
    expect(me.session.openTasks()).toEqual(new Set([left, second, third, fourth]));
    await open(result);
    expect(me.session.openTasks()).toEqual(new Set([second, third, fourth, result]));
    // Nothing kept for a way back is left to close: the limit holds.
    await expect(open(more)).rejects.toThrow("A view can hold 4 tasks open at once.");
    // Gone back to, a chat is the view's own again, and no other takes its room.
    await open(second, true);
    await open(second);
    await expect(open(more)).rejects.toThrow("A view can hold 4 tasks open at once.");
    expect(me.session.openTasks()).toEqual(new Set([second, third, fourth, result]));
  });
});
