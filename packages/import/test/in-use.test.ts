import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { readOpenClawHome } from "../src/index.ts";
import { makeAgentDatabase, makeStateDatabase, message, write, writeEvents } from "./make-home.ts";

const AGENT = "agents/main/agent/openclaw-agent.sqlite";
const STATE = "state/openclaw.sqlite";

function home(): string {
  const dir = tempDir("oc-live-");
  write(join(dir, "workspace/SOUL.md"), "# Soul\n");
  makeStateDatabase(join(dir, STATE));
  makeAgentDatabase(join(dir, AGENT));
  return dir;
}

/** The database file and its `-wal`, the two a reader must never change. */
const bytes = (dir: string) =>
  [AGENT, `${AGENT}-wal`, STATE, `${STATE}-wal`].map((rel) =>
    createHash("sha256")
      .update(readFileSync(join(dir, rel)))
      .digest("hex"),
  );

describe("a home OpenClaw has open", () => {
  it("gives the chats and schedules committed so far, and leaves the database and its -wal as they were", async () => {
    const dir = home();
    // OpenClaw running: each database open in WAL mode, with writes not yet checkpointed.
    const agent = new DatabaseSync(join(dir, AGENT), { enableForeignKeyConstraints: false });
    const state = new DatabaseSync(join(dir, STATE));
    try {
      writeEvents(agent, "s-a", [
        { seq: 6, event: { ...message("m6", "user", "One more thing"), parentId: "m5" } },
      ]);
      state
        .prepare(
          `INSERT INTO cron_jobs (store_key, job_id, name, enabled, payload_kind, job_json, updated_at)
           VALUES ('default', 'j-new', 'New', 1, 'agentTurn', ?, 2)`,
        )
        .run(
          JSON.stringify({
            schedule: { kind: "at", at: "2027-01-01T00:00:00Z" },
            payload: { kind: "agentTurn", message: "New year" },
          }),
        );
      // The -shm is OpenClaw's own shared-memory scratch file; a reader marks it, so it is left out here.
      const before = bytes(dir);
      const result = readOpenClawHome(dir);
      const texts = (await Array.fromAsync(result.bots[0]?.chats[0]?.messages() ?? [])).map(
        (each) => each.text,
      );
      expect(texts.at(-1)).toBe("One more thing");
      expect(result.schedules.map((each) => each.source.job)).toContain("j-new");
      expect(bytes(dir)).toEqual(before);
    } finally {
      agent.close();
      state.close();
    }
  });

  it("skips a database left with a -wal and no -shm", async () => {
    const dir = home();
    write(join(dir, `${AGENT}-wal`), "frames");
    expect(readOpenClawHome(dir).skipped).toContainEqual({
      what: "database",
      where: join(dir, AGENT),
      why: "OpenClaw was not closed cleanly; open and close it once",
      left: "unreadableStores",
      count: 1,
      bot: "main",
    });
  });
});
