// A record from before a migration, as the checks make one (`recordAt`): the same as the release
// at that schema wrote, and never one that quietly loses what a newer engine wrote.
//
// `fixtures/waited-handoff-73.json` was written once by main's own engine at d85ef111f5 (its last
// migration is 73), so a shallow checkout can compare with it. To make it again, from a checkout
// that has that commit:
//   git archive d85ef111f5 packages/engine/src packages/engine/package.json | tar -x -C <dir>
//   ln -s "$PWD/packages/engine/node_modules" <dir>/packages/engine/node_modules
// then, in node, open `<dir>/packages/engine/src/record.ts`'s `openRecord(path, { newId:
// countingIds() })`, run `waitedHandoff(record, path)` from `./waited-handoff.ts`, close it, and
// write `JSON.stringify(JSON.parse(JSON.stringify(recordData(db))), null, 2)` of the record opened
// alone, with a trailing newline.
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { openRecord } from "../src/index.ts";
import { recordAt, recordPath } from "./helpers.ts";
import { countingIds, recordData, waitedHandoff } from "./waited-handoff.ts";

/** What main at d85ef111f5, whose last migration is 73, wrote for the same hand-off. */
const RELEASE_73 = JSON.parse(
  readFileSync(new URL("./fixtures/waited-handoff-73.json", import.meta.url), "utf8"),
) as unknown;

/** The hand-off written by this engine, closed, and the record opened alone. */
function written() {
  const path = recordPath();
  const record = openRecord(path, { newId: countingIds() });
  waitedHandoff(record, path);
  record.close();
  return new DatabaseSync(path);
}

describe("a record taken back to an earlier schema (#3871)", () => {
  it("a waited hand-off taken back to 73 is the record the release at 73 wrote, schema and rows", () => {
    const db = written();
    try {
      // The release at 73 kept no chains, nor what a call asked on its item's event: this check
      // says so itself, so nothing this engine wrote reaches the comparison unseen.
      db.exec(`
        UPDATE tasks SET chain_json = NULL;
        UPDATE check_ins SET chain_json = NULL;
        UPDATE events SET payload_json = json_remove(payload_json, '$.asked', '$.askedBot')
          WHERE kind = 'item.changed';
      `);
      recordAt(db, 73);
      expect(JSON.parse(JSON.stringify(recordData(db)))).toEqual(RELEASE_73);
    } finally {
      db.close();
    }
  });

  it("refuses to drop a value a newer engine wrote, and changes nothing", () => {
    const db = written();
    try {
      const chains = () => db.prepare("SELECT chain_json FROM tasks ORDER BY rowid").all();
      const before = chains();
      expect(before.some((row) => row.chain_json !== null)).toBe(true);
      expect(() => recordAt(db, 73)).toThrow("tasks.chain_json holds a value");
      expect(chains()).toEqual(before);
    } finally {
      db.close();
    }
  });
});
