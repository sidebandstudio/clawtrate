// F-560 F-590: the reads of a task's last rows for a viewer that keeps its own memory of what it
// read (`quiet-tails.ts`): when, how often, on which connections, and what a failure leaves.

import { describe, expect, it } from "vitest";
import { seenThroughQuietTail } from "../src/index.ts";
import { NOTE_LISTED, PIP_KEY, T } from "./quiet-gateway.ts";

describe("F-560 F-590: reading a task's last rows when its preview may be a quiet line", () => {
  it("what a read found counts only for the row it was read for", () => {
    const task = {
      key: PIP_KEY,
      botId: "pip",
      sessionId: null,
      title: "Trail",
      preview: NOTE_LISTED,
      updatedAt: T + 40_005,
      status: "done" as const,
      unread: true,
    };
    const end = { readFrom: T + 2_000, shown: "The trail is open." };
    const tail = { gatewayId: "gw-a", updatedAt: T + 40_005, preview: NOTE_LISTED, end };
    expect(seenThroughQuietTail(task, T + 2_005, tail, "gw-a")).toBe(T + 40_005);
    // Another gateway's row, or one whose gateway isn't named yet, with the same time and words.
    expect(seenThroughQuietTail(task, T + 2_005, tail, "gw-b")).toBe(T + 2_005);
    expect(seenThroughQuietTail(task, T + 2_005, tail, null)).toBe(T + 2_005);
    // A newer row with the same words, and a change of its words.
    const newer = { ...task, updatedAt: T + 60_005 };
    expect(seenThroughQuietTail(newer, T + 2_005, tail, "gw-a")).toBe(T + 2_005);
    expect(seenThroughQuietTail({ ...task, preview: "Rain" }, T + 2_005, tail, "gw-a")).toBe(
      T + 2_005,
    );
    // Read before the row ahead of the quiet lines, or never: still to read.
    expect(seenThroughQuietTail(task, T + 1_000, tail, "gw-a")).toBe(T + 1_000);
    expect(seenThroughQuietTail(task, undefined, tail, "gw-a")).toBeUndefined();
  });
});
