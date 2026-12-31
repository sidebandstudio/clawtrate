// A record from before a migration, as the checks make one (`recordAt`): the same as the release
// at that schema wrote, and never one that quietly loses what a newer engine wrote.
//
// `fixtures/waited-handoff-74.json` was written once by main's own engine at 5b24d9b8ec (its last
// migration is 74), from a real run: `waitedHandoff` in `./socket.ts` started that engine
// with scripted agents and the manual clock, Ada's turn asked Bo with `message_bot` and waited,
// Bo answered, and both turns finished. So a shallow checkout can compare with it. To make it
// again, from a checkout that has that commit:
//   git archive 5b24d9b8ec packages/engine/src packages/engine/package.json | tar -x -C <dir>
//   ln -s "$PWD/packages/engine/node_modules" <dir>/packages/engine/node_modules
// then, in node, pass `<dir>/packages/engine/src/start.ts`'s `startEngine` and this checkout's
// `ScriptedAgent` to `waitedHandoff` with a new home, open the record it returns, and write
// `JSON.stringify(recordData(db, home), null, 2)` with a trailing newline.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent } from "@clawtrate/agents";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { startEngine } from "../src/start.ts";
import { recordAt, WITHOUT_FIRST_MESSAGES } from "./helpers.ts";
import { waitedHandoff } from "./socket.ts";
import { recordData } from "./waited-handoff.ts";

/** What main at 5b24d9b8ec, whose last migration is 74, wrote for the same hand-off. */
const RELEASE_74 = JSON.parse(
  readFileSync(new URL("./fixtures/waited-handoff-74.json", import.meta.url), "utf8"),
) as unknown;

/** The hand-off run through this engine, and the record it left, opened alone at `home`. */
async function written() {
  const home = join(tempDir("waited-handoff-"), "home");
  const path = await waitedHandoff(startEngine, ScriptedAgent, home);
  return { db: new DatabaseSync(path), home };
}

/**
 * Takes out what the release at 74 did not tell of a waited call (#3844): that it has started Bo's
 * task while it still runs, and that it was given Bo's reply. What came after moves up in its place,
 * as if neither was ever written. Answers the kinds it took out, in order.
 */
function withoutNews(db: DatabaseSync): string[] {
  const news = db
    .prepare(
      `SELECT sequence, kind, command_id AS command FROM events
       WHERE kind = 'handoff.target' OR (kind = 'item.changed'
         AND json_extract(payload_json, '$.status') = 'running'
         AND json_extract(payload_json, '$.startedTaskId') IS NOT NULL)
       ORDER BY sequence`,
    )
    .all() as { sequence: number; kind: string; command: string }[];
  // A report's receipt and its events are renumbered one table after the other.
  db.exec("PRAGMA foreign_keys = OFF");
  for (const { sequence, kind, command } of news.toReversed()) {
    db.prepare("DELETE FROM events WHERE sequence = ?").run(sequence);
    db.prepare("DELETE FROM receipts WHERE command_id = ?").run(command);
    if (kind === "item.changed") {
      // A report of its own: the turn's later reports are numbered one less.
      const [, turn, number] = /^(.+:)(\d+)$/.exec(command)!;
      const moves = ["events", "effects", "receipts"].map((table) =>
        db.prepare(`UPDATE ${table} SET command_id = ? WHERE command_id = ?`),
      );
      for (let next = Number(number) + 1; ; next += 1) {
        const moved = moves.map((move) => move.run(`${turn}${next - 1}`, `${turn}${next}`).changes);
        if (moved.at(-1) === 0) break;
      }
    }
    for (const [table, column] of [
      ["events", "sequence"],
      ["receipts", "result_sequence"],
      ["tasks", "last_sequence"],
    ])
      db.prepare(`UPDATE ${table} SET ${column} = ${column} - 1 WHERE ${column} >= ?`).run(
        sequence,
      );
  }
  db.exec("UPDATE handoffs SET reply_back = 0 WHERE reply_back = 4");
  return news.map(({ kind }) => kind);
}

/**
 * Takes out what the first start of an engine that ends what a deleted bot had asked for keeps
 * (#6496): where nothing had to end, its receipt alone. Answers the rows it took out, whole.
 */
function withoutFirstStart(db: DatabaseSync): unknown[] {
  const its = "command_id = 'effect:orphaned'";
  for (const table of ["events", "effects"])
    expect(db.prepare(`SELECT * FROM ${table} WHERE ${its}`).all(), table).toEqual([]);
  return db.prepare(`DELETE FROM receipts WHERE ${its} RETURNING *`).all();
}

/**
 * Takes out who each message, routine and reply is from, who named a task, and when a reply was
 * given: no record before migration 85 kept them.
 */
function withoutSpeakers(db: DatabaseSync): void {
  db.exec(`
    UPDATE messages SET person_id = NULL, allowed = NULL;
    UPDATE check_ins SET person_id = NULL, allowed = NULL;
    UPDATE handoffs SET person_id = NULL, allowed = NULL, given_at = NULL;
    UPDATE tasks SET title_person = NULL;
    DELETE FROM meta WHERE key = 'local_person';
    UPDATE events SET payload_json = json_remove(payload_json, '$.speaker', '$.titledBy')
      WHERE coalesce(json_extract(payload_json, '$.speaker'),
        json_extract(payload_json, '$.titledBy')) IS NOT NULL;
  `);
}

describe("a record taken back to an earlier schema (#3871)", () => {
  it("the release's record is a wait that ended: Bo's turn finished, then Ada's call completed", () => {
    const { rows } = RELEASE_74 as { rows: Record<string, Record<string, unknown>[]> };
    const handoff = rows.handoffs![0]!;
    const call = rows.items!.find((item) => item.started_task_id === handoff.task_id);
    const first = rows.turns!.find((turn) => turn.id === handoff.turn_id);
    expect({
      call: call?.status,
      tool: call?.engine_tool,
      first: first?.status,
      stop: handoff.stop,
      replyBack: handoff.reply_back,
    }).toEqual({
      call: "completed",
      tool: "message_bot",
      first: "finished",
      stop: null,
      replyBack: 0,
    });
    // In that order: Bo's first turn ended, and only then did Ada's call complete.
    const payload = (event: Record<string, unknown>) =>
      JSON.parse(String(event.payload_json)) as Record<string, unknown>;
    const ended = rows.events!.find(
      (event) => event.kind === "turn.ended" && payload(event).turnId === handoff.turn_id,
    );
    const completed = rows.events!.find(
      (event) =>
        event.kind === "item.changed" &&
        payload(event).itemId === call?.id &&
        payload(event).status === "completed",
    );
    expect(Number(ended?.sequence)).toBeLessThan(Number(completed?.sequence));
  });

  it("a waited hand-off taken back to 74 is the record the release at 74 wrote, schema and rows", async () => {
    const { db, home } = await written();
    try {
      // What a turn runs on (#6726) is one word on the person's message and on each of the two
      // runs' starts, and nothing else of it is left in the record.
      const runsOn = db
        .prepare(
          `SELECT kind, json_extract(payload_json, '$.runsOn') AS word
           FROM events WHERE json_type(payload_json, '$.runsOn') IS NOT NULL ORDER BY sequence`,
        )
        .all();
      expect(runsOn.map(({ kind, word }) => [kind, /^[0-9a-f]{16}$/.test(String(word))])).toEqual([
        ["message.sent", true],
        ["turn.began", true],
        ["turn.began", true],
      ]);
      // Nor is whether a run is fast (#6723), on the same two starts: neither was asked to be.
      const speeds = db
        .prepare(
          `SELECT json_extract(payload_json, '$.fast') AS fast FROM events
           WHERE kind = 'turn.began' ORDER BY sequence`,
        )
        .all();
      expect(speeds.map(({ fast }) => fast)).toEqual([0, 0]);
      // Release 74 kept nothing about suggestions (#8110). Ada was the first bot.
      // The person sent one message to Ada. Ada asked Bo herself.
      const first = db
        .prepare(
          `UPDATE events SET payload_json = json_remove(payload_json, '$.firstBot')
           WHERE kind = 'bot.reserved' AND json_type(payload_json, '$.firstBot') = 'true'
           RETURNING sequence`,
        )
        .all();
      expect(first).toEqual([{ sequence: 1 }]);
      const offers = db
        .prepare("DELETE FROM meta WHERE key = 'first-suggestions' RETURNING value")
        .all();
      expect(offers.map(({ value }) => JSON.parse(String(value)))).toEqual([{ bot: 1, sent: 1 }]);
      // The release at 74 kept no chains, nor what a call asked on its item's event, nor what a
      // turn runs on, nor its own key's pin, nor that a start looked at the chats from OpenClaw, at the lines under them or at
      // those a Google account was read in: this check says so itself, so nothing this engine wrote
      // reaches the comparison unseen.
      db.exec(`
        UPDATE tasks SET chain_json = NULL;
        UPDATE check_ins SET chain_json = NULL;
        UPDATE events
          SET payload_json = json_remove(payload_json, '$.asked', '$.askedBot', '$.targetEnd')
          WHERE kind = 'item.changed';
        UPDATE events SET payload_json = json_remove(payload_json, '$.runsOn')
          WHERE json_extract(payload_json, '$.runsOn') IS NOT NULL;
        UPDATE events SET payload_json = json_remove(payload_json, '$.fast')
          WHERE kind = 'turn.began';
        DELETE FROM meta
          WHERE key IN ('key_pin', 'openclaw_writers', 'import_lines_go_on', 'begun_anew',
            'google-read-chats-marked');
      `);
      withoutSpeakers(db);
      db.exec(WITHOUT_FIRST_MESSAGES);
      expect(withoutNews(db)).toEqual(["item.changed", "handoff.target"]);
      recordAt(db, 74);
      expect(withoutFirstStart(db)).toEqual([
        {
          command_id: "effect:orphaned",
          kind: "turns.orphaned",
          accepted_at: 0,
          result_sequence: 0,
          status: "accepted",
          error: null,
          connection_hash: null,
          made_json: "[]",
          refused_for: null,
          refused_kind: null,
        },
      ]);
      expect(recordData(db, home)).toEqual(RELEASE_74);
    } finally {
      db.close();
    }
  });

  it("refuses to drop a value a newer engine wrote, and changes nothing", async () => {
    const { db } = await written();
    try {
      const chains = () => db.prepare("SELECT chain_json FROM tasks ORDER BY rowid").all();
      const before = chains();
      expect(before.some((row) => row.chain_json !== null)).toBe(true);
      expect(() => recordAt(db, 74)).toThrow("tasks.chain_json holds a value");
      expect(chains()).toEqual(before);
    } finally {
      db.close();
    }
  });

  it("#4094: a count still at its start is no value to lose, and one that went up is", async () => {
    const { db } = await written();
    try {
      withoutSpeakers(db);
      db.exec(WITHOUT_FIRST_MESSAGES);
      const counts = () => db.prepare("SELECT instructions_rev FROM bots ORDER BY rowid").all();
      expect(counts().every((row) => row.instructions_rev === 0)).toBe(true);
      db.exec("UPDATE bots SET instructions_rev = 1 WHERE rowid = (SELECT min(rowid) FROM bots)");
      const before = counts();
      expect(() => recordAt(db, 76)).toThrow("bots.instructions_rev holds a value");
      expect(counts()).toEqual(before);
      db.exec("UPDATE bots SET instructions_rev = 0");
      expect(() => recordAt(db, 76)).not.toThrow();
    } finally {
      db.close();
    }
  });
});
