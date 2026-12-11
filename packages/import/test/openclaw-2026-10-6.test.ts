// A home OpenClaw 2026.10.6 wrote: agent schema 25, state schema 20. Its chats come over.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { readOpenClawHome } from "../src/index.ts";
import {
  all,
  database,
  makeStateDatabase,
  message,
  write,
  writeArchive,
  writeChat,
  type Row,
} from "./make-home.ts";
import { AGENT_TABLES_2026_10_6 } from "./openclaw-tables.ts";

function home2026106(): string {
  const dir = tempDir("oc-2026-10-6-");
  write(join(dir, "openclaw.json"), JSON.stringify({ meta: { lastTouchedVersion: "2026.10.6" } }));
  write(join(dir, "workspace/SOUL.md"), "# Soul\n");
  makeStateDatabase(join(dir, "state/openclaw.sqlite"), 20);
  const path = join(dir, "agents/main/agent/openclaw-agent.sqlite");
  const db = database(path, AGENT_TABLES_2026_10_6, 25);
  writeChat(
    db,
    "agent:main:main",
    { label: "Morning plans" },
    [
      {
        id: "s-a",
        rows: [
          { seq: 1, event: message("m1", "user", "What's on today?") },
          { seq: 2, compressed: true, event: message("m2", "assistant", "Two meetings.") },
        ],
      },
    ],
    3,
  );
  // An archived window: 2026.10.6 keeps no row of an archived event, and has no chunks table.
  const older: Row[] = [
    { seq: 1, cold: true, event: message("o1", "user", "Old hello") },
    { seq: 2, cold: true, event: message("o2", "assistant", "Archived reply") },
  ];
  writeChat(
    db,
    "agent:main:telegram:direct:42",
    { displayName: "Telegram" },
    [
      { id: "s-b1", rows: [] },
      { id: "s-b2", rows: [{ seq: 1, event: message("n1", "user", "New hello") }] },
    ],
    1,
  );
  writeArchive(db, path, "s-b1", older, { navigation: false });
  db.close();
  return dir;
}

describe("a home OpenClaw 2026.10.6 wrote", () => {
  it("brings back its chats in order, dated by their other columns, archived windows included", async () => {
    const home = readOpenClawHome(home2026106());
    // Only the schedule kinds the made-up state database holds on purpose are left.
    expect(home.skipped.filter((each) => each.what !== "schedule")).toEqual([]);
    const [telegram, plans] = home.bots[0]?.chats ?? [];
    expect(home.bots[0]?.chats).toHaveLength(2);
    expect(plans).toMatchObject({
      key: "agent:main:main",
      title: "Morning plans",
      startedAt: 3,
      updatedAt: 7,
    });
    const morning = await all(plans?.messages() ?? []);
    expect(morning.map(({ source, role, text }) => [source.seq, role, text])).toEqual([
      [1, "user", "What's on today?"],
      [2, "assistant", "Two meetings."],
    ]);
    expect(telegram).toMatchObject({
      key: "agent:main:telegram:direct:42",
      title: "Telegram",
      startedAt: 1,
    });
    const later = (await all(telegram?.messages() ?? [])).map(({ source, text }) => [
      source.session,
      source.seq,
      text,
    ]);
    expect(later).toEqual([
      ["s-b1", 1, "Old hello"],
      ["s-b1", 2, "Archived reply"],
      ["s-b2", 1, "New hello"],
    ]);
    expect(telegram?.skipped).toEqual([]);
    expect(home.schedules.length).toBeGreaterThan(0);
  });
});
