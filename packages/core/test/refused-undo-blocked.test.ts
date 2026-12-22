// An Undo on a bot's routine line refused while something made since is in its way, said by the
// error's own field and never by its words: as the engine-client throws it, as it crosses a host
// (`refusalFields`), and as a window's bridge throws it again (`bridgeError`).
import { describe, expect, it } from "vitest";
import { bridgeError, refusalFields, refusedActiveRun, refusedUndoBlocked } from "../src/index.ts";

const WORDS =
  "Ada has already set up 10 routines, the most it can. Delete one of them, and Undo works again. " +
  "A removed routine can be put back for an hour.";

describe("refusedUndoBlocked", () => {
  it("#4168: is true only for the field, never for the words", () => {
    const refused = Object.assign(new Error(WORDS), { kind: "undo-blocked" });
    expect(refusedUndoBlocked(refused)).toBe(true);
    for (const error of [
      new Error(WORDS),
      Object.assign(new Error(WORDS), { kind: "active-run" }),
      Object.assign(new Error(WORDS), { kind: "undo-blocked " }),
      null,
      "undo-blocked",
    ])
      expect(refusedUndoBlocked(error), String(error)).toBe(false);
  });

  it("#4168: crosses a host as its own field and is thrown again with it", () => {
    const refused = Object.assign(new Error(WORDS), { kind: "undo-blocked" });
    expect(refusalFields(refused)).toEqual({ kind: "undo-blocked" });
    expect(refusalFields(new Error(WORDS))).toEqual({});
    const again = bridgeError(WORDS, undefined, undefined, undefined, undefined, "undo-blocked");
    expect(again.message).toBe(WORDS);
    expect(refusedUndoBlocked(again)).toBe(true);
    expect(refusedActiveRun(again)).toBe(false);
  });
});
