// The bots checks' own helpers that need no gateway.
import { describe, expect, it } from "vitest";
import {
  clearRoutines,
  holds,
  restorePatch,
  startWorld,
  type BotsContext,
} from "../src/bots-checks.ts";
import { KEPT_ROUTINE } from "../src/scenarios.ts";

describe("putting a setting back after a check", () => {
  it("removes a key the check added, and an absent setting", () => {
    // tools.codeMode was {} before the check set { enabled: true }.
    expect(restorePatch({}, { enabled: true })).toEqual({ enabled: null });
    expect(restorePatch(null, { enabled: true })).toBeNull();
    expect(restorePatch(undefined, true)).toBeNull();
  });

  it("gives a changed key its old value, deep, and leaves keys the check didn't touch", () => {
    expect(restorePatch({ enabled: false, limit: 3 }, { enabled: true })).toEqual({
      enabled: false,
    });
    expect(restorePatch({ a: { b: 1 } }, { a: { b: 2, c: 3 } })).toEqual({ a: { b: 1, c: null } });
    expect(restorePatch(false, true)).toBe(false);
    expect(restorePatch([1], [2])).toEqual([1]);
  });
});

describe("waiting for a patched config", () => {
  it("takes only a config that holds what the patch set, not a later write's", () => {
    const patch = { tools: { codeMode: { enabled: true } }, plugins: { x: null } };
    expect(holds({ tools: { codeMode: { enabled: true, other: 1 } }, plugins: {} }, patch)).toBe(
      true,
    );
    // Another admin's later write turned it off again, or left the removed key there.
    expect(holds({ tools: { codeMode: { enabled: false } }, plugins: {} }, patch)).toBe(false);
    expect(holds({ tools: { codeMode: { enabled: true } }, plugins: { x: 1 } }, patch)).toBe(false);
  });
});

describe("cleaning up after the checks", () => {
  it("removes only the routines this run made, never one the instance had, whatever its name", async () => {
    let jobs = [
      { id: "had-same-name", name: KEPT_ROUTINE.name },
      { id: "had-scripted", name: "Morning digest" },
    ];
    const removed: string[] = [];
    const request = async (method: string, params: { id?: string }) => {
      if (method === "cron.list") return { jobs };
      if (method === "cron.remove") {
        removed.push(String(params.id));
        jobs = jobs.filter((job) => job.id !== params.id);
        return { ok: true };
      }
      throw new Error(`unexpected ${method}`);
    };
    const ctx = { clients: { admin: { request } } } as unknown as BotsContext;
    const world = await startWorld(ctx);
    // In the run: a bot's routine under the check's name, one the check added by id, and
    // one someone else added under another name.
    jobs.push(
      { id: "bot-made", name: KEPT_ROUTINE.name },
      { id: "check-added", name: "Bots check x-1" },
      { id: "someone-else", name: "Evening digest" },
    );
    world.jobs.add("check-added");
    await clearRoutines(ctx, world);
    expect(removed.sort()).toEqual(["bot-made", "check-added"]);
    expect(jobs.map((job) => job.id)).toEqual(["had-same-name", "had-scripted", "someone-else"]);
  });
});
