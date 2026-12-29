// #5659: the copy of the record that a start not finished may still put back stays past its date,
// by both its names, whoever cleans up. Every other copy, and every record set aside, goes at its
// date. Once an engine opens the record, by finishing the update or by going back, the date counts
// again for all of them.
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { copyRecord, EXPIRED_LOOK_MS, isCopyOf, KEPT_MS, restoreSeam } from "../src/record-copy.ts";
import {
  ATTEMPT_FILE,
  backFromNewer,
  cleanUp,
  markOpened,
  openedFor,
  openForStart,
  readAttempt,
  takeHomeLock,
  writeAttempt,
  type Attempt,
} from "../src/record-switch.ts";
import { openDatabase, readMeta, SCHEMA_VERSION, writeMeta } from "../src/schema.ts";
import { startEngine } from "../src/start.ts";
import { BEFORE_LAST_MIGRATION, othersKept } from "./helpers.ts";
import { keepFolderHelper, manualClock, SECRET } from "./socket.ts";

keepFolderHelper();

const BEFORE = SCHEMA_VERSION - 1;
/** Long past the date of a copy made at 0. */
const LONG_PAST = 60 * KEPT_MS;

/** What `read` finds in the record in `home`, closed again. */
function inRecord<T>(home: string, read: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(join(home, "record.sqlite"));
  try {
    return read(db);
  } finally {
    db.close();
  }
}
const schemaIn = (home: string) =>
  inRecord(home, (db) => ({
    schema: Number(readMeta(db, "schema_version")),
    opened: openedFor(db),
  }));

/** A home whose record is at `schema`, opened to apps there. */
function homeAt(schema: number): string {
  const home = join(tempDir("needed-copy-"), "home");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  openDatabase(join(home, "record.sqlite")).close();
  inRecord(home, (db) => {
    if (schema === BEFORE) db.exec(BEFORE_LAST_MIGRATION);
    writeMeta(db, "schema_version", schema);
    markOpened(db, schema);
  });
  return home;
}

/** 2.0.0 copied the record at 0, migrated it, and ended before it opened, as one killed does. */
function unfinished(): { home: string; made: Attempt } {
  const home = homeAt(BEFORE);
  const start = openForStart(home, { version: "2.0.0", now: 0 });
  start.db.close();
  start.lock.release();
  expect(schemaIn(home)).toEqual({ schema: SCHEMA_VERSION, opened: BEFORE });
  return { home, made: readAttempt(home)! };
}

/** Every name in the home of a copy or a record set aside, private ones too. */
const keptIn = (home: string) =>
  readdirSync(home)
    .filter((name) => /^record\.(before|after)-|^\.record-copy-/.test(name))
    .sort();
const both = ({ copy, copyLink }: Attempt) => [copy, copyLink!].sort();

/** The engine of `version`, started `at` on the clock and closed for no time when it migrates. */
async function engineIn(home: string, version: string, at: number) {
  const clock = manualClock();
  clock.jump(at);
  const agents = new Map();
  const start = { home, ownerSecret: SECRET, agents, env: {}, version, closedMs: 0, clock };
  const engine = await startEngine(start);
  onTestFinished(() => engine.close());
  return { engine, clock };
}

describe("the copy an update not finished still needs", () => {
  it("#5659: stays past its date, others of its age go, and it still puts the record back", () => {
    const { home, made } = unfinished();
    const others = othersKept(home, KEPT_MS);
    cleanUp(home, KEPT_MS - 1);
    expect(keptIn(home)).toEqual([...both(made), ...others].sort());
    for (const at of [KEPT_MS, LONG_PAST]) {
      cleanUp(home, at);
      expect(keptIn(home)).toEqual(both(made));
    }
    expect(isCopyOf(home, made.copy, made.copyLink!)).toBe(true);
    const lock = takeHomeLock(home);
    onTestFinished(() => lock.release());
    expect(backFromNewer(home, { version: "1.0.0", reads: BEFORE, now: LONG_PAST }, lock)).toBe(
      "restored",
    );
    expect(schemaIn(home)).toEqual({ schema: BEFORE, opened: BEFORE });
  });

  it("#5659: goes at its date again once the update has finished", async () => {
    const { home, made } = unfinished();
    cleanUp(home, LONG_PAST);
    expect(keptIn(home)).toEqual(both(made));
    // The next start of 2.0.0 opens, and looks as it does.
    const { engine } = await engineIn(home, "2.0.0", LONG_PAST);
    expect(keptIn(home)).toEqual([]);
    await engine.close();
    expect(schemaIn(home)).toEqual({ schema: SCHEMA_VERSION, opened: SCHEMA_VERSION });
  });

  it("#5659: goes at its date with the open engine's daily look once the update has finished", async () => {
    const { home, made } = unfinished();
    const { clock } = await engineIn(home, "2.0.0", KEPT_MS - EXPIRED_LOOK_MS / 2);
    expect(keptIn(home)).toEqual(both(made));
    clock.advance(EXPIRED_LOOK_MS);
    expect(keptIn(home)).toEqual([]);
  });

  it("#5659: goes at its date again once the person has gone back", async () => {
    // 3.0.0 migrated the record past what this build reads, and ended before it opened.
    const home = homeAt(SCHEMA_VERSION);
    const { name, link } = copyRecord(home, 0);
    const to = SCHEMA_VERSION + 1;
    const from = SCHEMA_VERSION;
    writeAttempt(home, { version: "3.0.0", from, to, failures: 1, copy: name, copyLink: link });
    inRecord(home, (db) => writeMeta(db, "schema_version", to));
    const names = [name, link].sort();
    cleanUp(home, LONG_PAST);
    expect(keptIn(home)).toEqual(names);
    // 2.0.0 puts the copy back and ends right after, before the copy's own names go.
    restoreSeam.afterReplace = () => {
      throw new Error("ended");
    };
    onTestFinished(() => (restoreSeam.afterReplace = undefined));
    await expect(engineIn(home, "2.0.0", LONG_PAST)).rejects.toThrow("ended");
    restoreSeam.afterReplace = undefined;
    expect(schemaIn(home)).toEqual({ schema: from, opened: from });
    expect(keptIn(home)).toEqual(expect.arrayContaining(names));
    await engineIn(home, "2.0.0", LONG_PAST);
    // Only the record that 3.0.0 changed is left, set aside just now, with its own 7 days.
    expect(keptIn(home).filter((each) => !each.startsWith("record.after-"))).toEqual([]);
    expect(keptIn(home)).not.toEqual([]);
  });

  for (const [what, text] of [
    ["cut short", '{"version":"2.0.0","from"'],
    ["empty", ""],
    ["of another form", "{}"],
  ] as const) {
    it(`#5659: is any copy while the start's note is ${what}, until an engine opens`, async () => {
      const { home, made } = unfinished();
      const [copy, aside, link] = othersKept(home, KEPT_MS);
      writeFileSync(join(home, ATTEMPT_FILE), text);
      cleanUp(home, LONG_PAST);
      expect(keptIn(home)).toEqual([...both(made), copy, link].sort());
      expect(keptIn(home)).not.toContain(aside);
      await engineIn(home, "2.0.0", LONG_PAST);
      expect(keptIn(home)).toEqual([]);
    });
  }

  it("#5659: is left to the engine that holds the home, as an update run looks", () => {
    const { home, made } = unfinished();
    const all = [...both(made), ...othersKept(home, KEPT_MS)].sort();
    const lock = takeHomeLock(home);
    onTestFinished(() => lock.release());
    cleanUp(home, LONG_PAST);
    expect(keptIn(home)).toEqual(all);
    lock.release();
    cleanUp(home, LONG_PAST);
    expect(keptIn(home)).toEqual(both(made));
  });
});
