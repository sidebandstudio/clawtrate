// An archive refused because its task is working, said by the error's own field and never by its
// words: as the engine-client throws it, as it crosses a host (`refusalFields`), and as a window's
// bridge throws it again (`bridgeError`).
import { describe, expect, it } from "vitest";
import {
  ACTIVE_RUN_MESSAGE,
  ActiveRunError,
  bridgeError,
  refusalFields,
  refusedActiveRun,
} from "../src/index.ts";

describe("F-770: refusedActiveRun", () => {
  it("is true only for the field", () => {
    expect(refusedActiveRun(new ActiveRunError())).toBe(true);
    expect(refusedActiveRun(Object.assign(new Error("Any words."), { kind: "active-run" }))).toBe(
      true,
    );
    // Words that match, with no field, are not it.
    for (const error of [
      new Error(ACTIVE_RUN_MESSAGE),
      new Error("That task has a turn running."),
      Object.assign(new Error(ACTIVE_RUN_MESSAGE), { kind: "something-newer" }),
      { kind: "active-run " },
      null,
      "active-run",
    ])
      expect(refusedActiveRun(error), String(error)).toBe(false);
  });

  it("crosses a host as a field of its own, beside the others", () => {
    expect(refusalFields(new ActiveRunError())).toEqual({ kind: "active-run" });
    expect(refusalFields(new Error(ACTIVE_RUN_MESSAGE))).toEqual({});
    const sent = Object.assign(new Error("x"), { kind: "active-run", unanswered: true });
    expect(refusalFields(sent)).toEqual({ kind: "active-run", unanswered: true });
  });

  it("is thrown again with it, and only with a kind it knows", () => {
    const kept = bridgeError(
      ACTIVE_RUN_MESSAGE,
      undefined,
      undefined,
      undefined,
      undefined,
      "active-run",
    );
    expect(refusedActiveRun(kept)).toBe(true);
    expect(kept.message).toBe(ACTIVE_RUN_MESSAGE);
    const other = bridgeError(
      ACTIVE_RUN_MESSAGE,
      undefined,
      undefined,
      undefined,
      undefined,
      "other",
    );
    expect(refusedActiveRun(other)).toBe(false);
    expect({ ...other }).toEqual({});
  });
});
