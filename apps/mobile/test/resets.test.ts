// The iPhone checks' resets in `finally` (#2240). A Simulator that stops answering fails a reset
// only by chance, so the rule is proven here.

import { describe, expect, it, onTestFinished } from "vitest";
import { reset } from "../simulator/resets.ts";

describe("a check's resets in finally", () => {
  it("#2240: run each in order, after one fails, and throw nothing in the check's place", async () => {
    const ran: string[] = [];
    // Added first, so it runs after the hooks `reset` adds. It clears the failures they report, which
    // these checks expect, and fails on any other.
    onTestFinished(({ task }) => {
      const reported = (task.result?.errors ?? []).map((error) => error.message);
      task.result!.errors = [];
      task.result!.state = "pass";
      expect(reported).toEqual(["text size stopped", "appearance stopped"]);
    });
    await expect(
      reset(
        () => {
          ran.push("text size");
          throw new Error("text size stopped");
        },
        async () => {
          ran.push("posture");
        },
        () => {
          ran.push("appearance");
          throw new Error("appearance stopped");
        },
      ),
    ).resolves.toBeUndefined();
    expect(ran).toEqual(["text size", "posture", "appearance"]);
  });

  it("#2240: report a failed reset after the check's own failure, not in its place", async () => {
    onTestFinished(({ task }) => {
      const reported = (task.result?.errors ?? []).map((error) => error.message);
      task.result!.errors = [];
      task.result!.state = "pass";
      expect(reported).toEqual(["Maestro flow failed", "simctl ui content_size stopped"]);
    });
    try {
      throw new Error("Maestro flow failed");
    } finally {
      await reset(() => {
        throw new Error("simctl ui content_size stopped");
      });
    }
  });

  it("#2240: report nothing when every reset works", async () => {
    let calls = 0;
    onTestFinished(({ task }) => {
      expect(task.result?.errors ?? []).toEqual([]);
    });
    await reset(
      () => (calls += 1),
      async () => (calls += 1),
    );
    expect(calls).toBe(2);
  });
});
