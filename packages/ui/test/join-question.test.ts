// When the question about a device that waits opens by itself (`joining/opens.ts`).
import type { Joining } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { minutesLeft, opensItself, QUIET_AFTER_NO_MS } from "../src/joining/opens.ts";

const NOW = 1_000_000_000;
const request = (id: string) => ({
  id,
  codeId: `code-${id}`,
  name: "MacBook",
  askedAt: NOW,
  expiresAt: NOW + 600_000,
});
const joining = (...ids: string[]): Joining => ({ letIn: true, requests: ids.map(request) });
const MOMENT = { now: NOW, inUse: true, busy: false, noAt: null };
const none = new Set<string>();
const opened = (...given: Parameters<typeof opensItself>) => {
  const { noted, open } = opensItself(...given);
  return { noted: noted.map(({ id }) => id), open: open?.id ?? null };
};

describe("the question opening by itself", () => {
  it("#4124: opens once for a device that waits", () => {
    expect(opened(joining("a"), none, MOMENT)).toEqual({ noted: ["a"], open: "a" });
    expect(opened(joining("a"), new Set(["a"]), MOMENT)).toEqual({ noted: [], open: null });
    expect(opened(joining(), none, MOMENT)).toEqual({ noted: [], open: null });
  });

  it("#4124: of several at once, the longest waiting opens and the others are rows", () => {
    expect(opened(joining("a", "b"), none, MOMENT)).toEqual({ noted: ["a", "b"], open: "a" });
  });

  it("#4124: while one is open or waits, another has only its row", () => {
    expect(opened(joining("a", "b"), new Set(["a"]), MOMENT)).toEqual({ noted: ["b"], open: null });
  });

  it("#4124: for ten minutes after a no, another has only its row", () => {
    const after = (ms: number) => opened(joining("b"), none, { ...MOMENT, noAt: NOW - ms });
    expect(after(QUIET_AFTER_NO_MS - 1)).toEqual({ noted: ["b"], open: null });
    expect(after(QUIET_AFTER_NO_MS)).toEqual({ noted: ["b"], open: "b" });
  });

  it("#4124: over typing, a press, a menu or a dialog it has only its row, for good", () => {
    expect(opened(joining("a"), none, { ...MOMENT, busy: true })).toEqual({
      noted: ["a"],
      open: null,
    });
  });

  it("#4124: a window that isn't in use, or a device that can only say no, takes note of nothing yet", () => {
    const nothing = { noted: [], open: null };
    expect(opened(joining("a"), none, { ...MOMENT, inUse: false })).toEqual(nothing);
    expect(opened({ ...joining("a"), letIn: false }, none, MOMENT)).toEqual(nothing);
  });

  it("#4124: the minutes left are whole, from 10 to 1", () => {
    expect(
      [601_000, 600_000, 480_000, 61_000, 60_000, 1, -5_000].map((ms) =>
        minutesLeft(NOW + ms, NOW),
      ),
    ).toEqual([10, 10, 8, 2, 1, 1, 1]);
  });
});
