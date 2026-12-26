// An Undo of a bot's own setting that failed and may work next time, said by the error's own field
// and never by its words: as the engine-client throws it, as it crosses a host (`refusalFields`),
// and as a window's bridge throws it again (`bridgeError`).
import { describe, expect, it } from "vitest";
import {
  bridgeError,
  refusalFields,
  refusedUndoBlocked,
  refusedUndoUnfinished,
  refusedUndoUnknown,
} from "../src/index.ts";

const WORDS = "the change couldn't be saved. Try again.";

describe("refusedUndoUnfinished", () => {
  it("#4239: is true only for the field, never for the words, and crosses a host as that field", () => {
    const refused = Object.assign(new Error(WORDS), { kind: "undo-unfinished" });
    expect(refusedUndoUnfinished(refused)).toBe(true);
    for (const error of [
      new Error(WORDS),
      Object.assign(new Error(WORDS), { kind: "undo-blocked" }),
      null,
      "undo-unfinished",
    ])
      expect(refusedUndoUnfinished(error), String(error)).toBe(false);

    expect(refusalFields(refused)).toEqual({ kind: "undo-unfinished" });
    const again = bridgeError(WORDS, undefined, undefined, undefined, undefined, "undo-unfinished");
    expect(again.message).toBe(WORDS);
    expect(refusedUndoUnfinished(again)).toBe(true);
    expect(refusedUndoBlocked(again)).toBe(false);
  });

  it("#3873: one that may have gone through crosses as a kind of its own, and can be pressed again too", () => {
    const refused = Object.assign(new Error(WORDS), { kind: "undo-unknown" });
    expect(refusalFields(refused)).toEqual({ kind: "undo-unknown" });
    expect([refusedUndoUnknown(refused), refusedUndoUnfinished(refused)]).toEqual([true, true]);
    const unfinished = Object.assign(new Error(WORDS), { kind: "undo-unfinished" });
    expect(refusedUndoUnknown(unfinished)).toBe(false);
  });
});
