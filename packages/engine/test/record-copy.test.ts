// When the copies of the record an update keeps, and the records a restore sets aside, go: at the
// date in each one's name, 7 days after it was made, never while a switch is unfinished, and nothing
// else in the home. The update's own runs and the engine, at its start and once a day, remove them.
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  asideName,
  copyName,
  copyRecord,
  EXPIRED_LOOK_MS,
  KEPT_MS,
  keptUntil,
  removeExpired,
  SWITCH_FILE,
} from "../src/record-copy.ts";
import { startEngine } from "../src/start.ts";
import { readableDate } from "../src/update.ts";
import { manualClock, SECRET } from "./socket.ts";

const DAY = 24 * 60 * 60_000;
/** When the copies in these tests are made. */
const MADE = Date.UTC(2026, 11, 16, 9, 15);

/** A home with a record at schema 50 and nothing else. */
function home(): string {
  const folder = join(tempDir("record-copy-"), "home");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(folder, "record.sqlite"));
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO meta VALUES ('schema_version', '50');`);
  db.close();
  return folder;
}

/** A record set aside at `at` with the write-ahead and shared-memory files that went with it. */
function setAside(folder: string, at: number): string[] {
  const name = asideName(51, at + KEPT_MS);
  const names = [name, `${name}-wal`, `${name}-shm`];
  for (const each of names) writeFileSync(join(folder, each), "set aside");
  return names;
}

const files = (folder: string) => readdirSync(folder).sort();

describe("the copies kept", () => {
  it("go 7 days after they were made, and not a moment before", () => {
    const folder = home();
    const copy = copyRecord(folder, MADE);
    expect(copy.until).toBe(MADE + KEPT_MS);
    expect(copy.name).toBe("record.before-schema-50.until-20261223T091500.000Z.sqlite");
    expect(keptUntil(copy.name)).toBe(MADE + 7 * DAY);
    const aside = setAside(folder, MADE);
    const all = files(folder);
    expect(all).toEqual([...aside, copy.name, "record.sqlite"].sort());
    removeExpired(folder, MADE + KEPT_MS - 1);
    expect(files(folder)).toEqual(all);
    removeExpired(folder, MADE + KEPT_MS);
    expect(files(folder)).toEqual(["record.sqlite"]);
  });

  it("are never removed while a switch is unfinished, whatever their date", () => {
    const folder = home();
    const copy = copyRecord(folder, MADE);
    const aside = setAside(folder, MADE);
    writeFileSync(join(folder, SWITCH_FILE), "{}");
    removeExpired(folder, MADE + 365 * DAY);
    expect(files(folder)).toEqual([...aside, copy.name, "record.sqlite", SWITCH_FILE].sort());
    // Once the switch has ended, they go at the next look.
    rmSync(join(folder, SWITCH_FILE));
    removeExpired(folder, MADE + 365 * DAY);
    expect(files(folder)).toEqual(["record.sqlite"]);
  });

  it("are the only things ever removed from the home", () => {
    const folder = home();
    const others = [
      "record.sqlite-wal",
      "notes.txt",
      // Names like a copy's, without a date that is one.
      "record.before-schema-50.sqlite",
      "record.before-schema-50.until-someday.sqlite",
      "record.after-schema-51.until-20261301T000000.000Z.sqlite",
      "record.before-schema-50.until-20261223T091500.000Z.sqlite.txt",
      `x${copyName(50, MADE)}`,
    ];
    for (const name of others) writeFileSync(join(folder, name), "theirs");
    // A folder named as an expired copy is not one.
    mkdirSync(join(folder, copyName(49, MADE), "inside"), { recursive: true });
    mkdirSync(join(folder, "bots"));
    const all = files(folder);
    removeExpired(folder, MADE + 365 * DAY);
    expect(files(folder)).toEqual(all);
  });
});

describe("an engine", () => {
  async function engineIn(folder: string, clock: ReturnType<typeof manualClock>) {
    const engine = await startEngine({
      home: folder,
      ownerSecret: SECRET,
      agents: new Map(),
      env: {},
      clock,
    });
    onTestFinished(() => engine.close());
    return engine;
  }

  /** A home with no record yet: the engine makes its own. */
  const emptyHome = (): string => {
    const folder = join(tempDir("record-copy-engine-"), "home");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    return folder;
  };

  it("off across a copy's date removes it when it next starts, and the others once a day at theirs", async () => {
    const folder = emptyHome();
    const clock = manualClock();
    clock.jump(10 * DAY);
    // One whose date came while the engine was off, one due a day and a half after it starts.
    const past = copyName(50, 3 * DAY);
    const soon = asideName(51, 11.5 * DAY);
    writeFileSync(join(folder, past), "a copy");
    writeFileSync(join(folder, soon), "set aside");
    await engineIn(folder, clock);
    expect(files(folder)).not.toContain(past);
    expect(files(folder)).toContain(soon);
    clock.advance(EXPIRED_LOOK_MS);
    expect(files(folder)).toContain(soon);
    clock.advance(EXPIRED_LOOK_MS);
    expect(files(folder)).not.toContain(soon);
  });

  it("removes none while a switch is unfinished in its home", async () => {
    const folder = emptyHome();
    const clock = manualClock();
    clock.jump(10 * DAY);
    const past = copyName(50, 3 * DAY);
    writeFileSync(join(folder, past), "a copy");
    writeFileSync(join(folder, SWITCH_FILE), "{}");
    await engineIn(folder, clock);
    clock.advance(EXPIRED_LOOK_MS);
    expect(files(folder)).toContain(past);
  });
});

describe("a date a person reads", () => {
  it("names the day, the date and the time on this computer's clock", () => {
    expect(readableDate(new Date(2026, 11, 23, 9, 15).getTime())).toBe(
      "Wednesday 23 December 2026 at 09:15",
    );
    expect(readableDate(new Date(2027, 0, 1, 18, 5).getTime())).toBe(
      "Friday 1 January 2027 at 18:05",
    );
  });
});
