// A file's Changes, one row per change, from its step's raw record: the engine's change with no
// patch is its row alone, and a gateway result with none says so; a patch, a change too large to
// send, a step gone and a read refused stay as they were.

import type { FileSource, StepRaw, StepRead } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { stepChange } from "../src/work/Reader.tsx";

const SOURCE: FileSource = {
  stepId: "tool:item-1",
  toolCallId: "item-1",
  runId: "turn-1",
  action: "edit",
  at: 1,
  status: "done",
  created: null,
};
const NO_PATCH = "The tool's result carries no patch.";
const raw = (details: Record<string, unknown> | null): StepRaw => ({
  source: "history",
  runId: "turn-1",
  call: { kind: "file_change", title: "plan.md" },
  result: details === null ? "plan.md" : { details },
});
const available = (details: Record<string, unknown> | null): StepRead => ({
  status: "available",
  raw: raw(details),
});
const cut = (details: Record<string, unknown> | null): StepRead => ({
  status: "cut-by-gateway",
  raw: raw(details),
  receivedChars: 10,
  reason: "The gateway cut this step.",
});
const PATCH = "@@ -1 +1 @@\n-peas\n+peas by the gate\n";

describe("F-152: a file's Changes, from each change's step", () => {
  it("F-152: on the engine a change with no patch is its row alone; on the gateway it says the result carries none, cut or not", () => {
    expect(stepChange(SOURCE, available(null), true)).toEqual({
      source: SOURCE,
      hunks: null,
      state: "ready",
    });
    expect(stepChange(SOURCE, available(null), false)).toEqual({
      source: SOURCE,
      hunks: null,
      state: "unavailable",
      reason: NO_PATCH,
    });
    for (const engine of [true, false])
      expect(stepChange(SOURCE, cut({ changed: true }), engine)).toMatchObject({
        state: "unavailable",
        reason: NO_PATCH,
      });
  });

  it("F-152: a patch or the history's numbered diff shows on either; one too large, a step gone and a read refused say so", () => {
    for (const engine of [true, false]) {
      const patched = stepChange(SOURCE, available({ patch: PATCH }), engine);
      expect(patched.state).toBe("ready");
      expect(patched.hunks?.length).toBe(1);
      expect(stepChange(SOURCE, cut({ diff: "+1 peas by the gate" }), engine).hunks).not.toBeNull();
      expect(stepChange(SOURCE, available({ truncated: true }), engine)).toMatchObject({
        state: "too-large",
        hunks: null,
      });
      expect(stepChange(SOURCE, null, engine)).toMatchObject({
        state: "unavailable",
        reason: "This step is not in this task any more.",
      });
      expect(
        stepChange(SOURCE, { status: "not-established", reason: "Not this step." }, engine),
      ).toMatchObject({ state: "unavailable", reason: "Not this step." });
    }
  });
});
