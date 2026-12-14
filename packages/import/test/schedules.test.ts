import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { readOpenClawHome } from "../src/index.ts";
import { database, write } from "./make-home.ts";
import { STATE_TABLES } from "./openclaw-tables.ts";

type Job = { store?: string; id: string; schedule: unknown; payload: unknown };

/** A home whose shared database binds the store `default` and holds `jobs`. */
function home(jobs: Job[]): string {
  const dir = tempDir("oc-jobs-");
  const db = database(join(dir, "state/openclaw.sqlite"), STATE_TABLES, 42);
  db.prepare(
    "INSERT INTO config_machine_state VALUES ('cron.defaultStoreKey', '\"default\"', 1)",
  ).run();
  const insert = db.prepare(
    `INSERT INTO cron_jobs (store_key, job_id, name, enabled, payload_kind, job_json, updated_at)
     VALUES (?, ?, ?, 1, 'agentTurn', ?, 1)`,
  );
  for (const { store = "default", id, schedule, payload } of jobs) {
    insert.run(store, id, id, JSON.stringify({ schedule, payload }));
  }
  db.close();
  write(join(dir, "workspace/SOUL.md"), "# Soul\n");
  return dir;
}

const turn = { kind: "agentTurn", message: "Go" };

describe("schedules", () => {
  it("infers an older job's kind, accepts a number in a string, keeps the stagger", () => {
    const result = readOpenClawHome(
      home([
        { id: "a", schedule: { at: "2027-01-01T00:00:00Z" }, payload: turn },
        { id: "b", schedule: { everyMs: "60000" }, payload: turn },
        { id: "c", schedule: { expr: "0 9 * * *", staggerMs: 30_000 }, payload: turn },
        { id: "d", schedule: { kind: "CRON", expr: "0 7 * * *", tz: "UTC" }, payload: turn },
      ]),
    );
    expect(result.schedules.map((each) => each.when)).toEqual([
      { kind: "at", at: "2027-01-01T00:00:00Z" },
      { kind: "every", everyMs: 60_000 },
      { kind: "cron", expr: "0 9 * * *", staggerMs: 30_000 },
      { kind: "cron", expr: "0 7 * * *", tz: "UTC" },
    ]);
  });

  it("returns only the live store's jobs, and says what it left in another", () => {
    const result = readOpenClawHome(
      home([
        { id: "same", schedule: { kind: "at", at: "2027-01-01T00:00:00Z" }, payload: turn },
        {
          store: "/old/jobs.json",
          id: "same",
          schedule: { kind: "at", at: "2026-01-01T00:00:00Z" },
          payload: turn,
        },
      ]),
    );
    expect(result.schedules.map((each) => [each.source.job, each.when])).toEqual([
      ["same", { kind: "at", at: "2027-01-01T00:00:00Z" }],
    ]);
    expect(result.skipped).toContainEqual(
      expect.objectContaining({ what: "schedule", why: "in a store OpenClaw no longer runs" }),
    );
  });

  it("names a kind only when OpenClaw defines it", () => {
    const result = readOpenClawHome(
      home([
        { id: "x", schedule: { kind: "every", everyMs: 1000 }, payload: { kind: "<made up>" } },
        { id: "y", schedule: { kind: "<made up>" }, payload: turn },
        {
          id: "z",
          schedule: { kind: "every", everyMs: 1000 },
          payload: { kind: "command", argv: ["a"] },
        },
      ]),
    );
    expect(
      result.skipped.filter((each) => each.what === "schedule").map((each) => each.why),
    ).toEqual(["unknown kind", "unknown kind", "job kind command"]);
  });
});
