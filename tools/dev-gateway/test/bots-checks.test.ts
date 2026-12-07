// The bots checks' own helpers that need no gateway.
import { describe, expect, it } from "vitest";
import {
  addedIds,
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
  const gateway = (initial: unknown) => {
    let jobs = [
      { id: "had-same-name", name: KEPT_ROUTINE.name },
      { id: "had-scripted", name: "Morning digest" },
    ];
    const removed: string[] = [];
    let first = true;
    const request = async (method: string, params: { id?: string }) => {
      if (method === "cron.list") {
        const answer = first ? (initial ?? { jobs }) : { jobs };
        first = false;
        return answer;
      }
      if (method === "cron.remove") {
        removed.push(String(params.id));
        jobs = jobs.filter((job) => job.id !== params.id);
        return { ok: true };
      }
      throw new Error(`unexpected ${method}`);
    };
    const ctx = { clients: { admin: { request } } } as unknown as BotsContext;
    return {
      ctx,
      removed,
      jobs: () => jobs,
      add: (job: { id: string; name: string }) => jobs.push(job),
    };
  };

  it("removes only the routines this run kept by id, never one it didn't make, whatever its name", async () => {
    const g = gateway(null);
    const world = await startWorld(g.ctx);
    // In the run: a bot's add the check kept, one the check added itself, and two someone
    // else added, one of them under the check's own name.
    g.add({ id: "bot-made", name: KEPT_ROUTINE.name });
    g.add({ id: "check-added", name: "Bots check x-1" });
    g.add({ id: "someone-else", name: "Evening digest" });
    g.add({ id: "someone-else-same-name", name: KEPT_ROUTINE.name });
    world.jobs.add("bot-made");
    world.jobs.add("check-added");
    await clearRoutines(g.ctx, world);
    expect(g.removed.sort()).toEqual(["bot-made", "check-added"]);
    expect(g.jobs().map((job) => job.id)).toEqual([
      "had-same-name",
      "had-scripted",
      "someone-else",
      "someone-else-same-name",
    ]);
  });

  it("takes a first list without its jobs as unknown, not as an empty instance", async () => {
    expect((await startWorld(gateway({ ok: true }).ctx)).before).toBeNull();
    expect([...((await startWorld(gateway(null).ctx)).before ?? [])]).toEqual([
      "had-same-name",
      "had-scripted",
    ]);
  });

  it("reads the routine a bot's own add made, in either answer's shape", () => {
    const call = (text: string, name = "automations", ok = true) => ({ name, text, ok });
    expect(
      addedIds({
        runId: "r",
        reply: "",
        calls: [
          call(JSON.stringify({ id: "j1", name: KEPT_ROUTINE.name }, null, 2)),
          call(JSON.stringify({ job: { id: "j2" } })),
          call(JSON.stringify({ id: "x" }), "read"),
          call(JSON.stringify({ id: "refused" }), "automations", false),
          call("Not done: ..."),
        ],
      }),
    ).toEqual(["j1", "j2"]);
  });
});
