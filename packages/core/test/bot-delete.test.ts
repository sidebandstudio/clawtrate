import { describe, expect, it } from "vitest";
import { partialCleanup, type BotDeleteOutcome } from "../src/bot-delete.ts";

const ANSWERED: BotDeleteOutcome = {
  kind: "answered",
  deleteFiles: true,
  removedBindings: 1,
  removed: [{ path: "/srv/claw/workspaces/pip", method: "trash" }],
  removedOmitted: 0,
  missingOmitted: 0,
  failed: [],
  failedOmitted: 0,
  purgeFailed: false,
  listed: false,
};

describe("deleting a bot: the delete", () => {
  it("F-050: an ok answer with paths not moved, or task records not cleared, is partial and keeps every path", () => {
    expect(partialCleanup(ANSWERED)).toBe(false);
    expect(
      partialCleanup({
        ...ANSWERED,
        failed: [{ path: "/srv/claw/agents/pip", reason: "permission denied" }],
      }),
    ).toBe(true);
    expect(partialCleanup({ ...ANSWERED, failedOmitted: 1 })).toBe(true);
    expect(partialCleanup({ ...ANSWERED, purgeFailed: true })).toBe(true);
    expect(partialCleanup({ kind: "finished", nothingLeft: true })).toBe(false);
  });
});
