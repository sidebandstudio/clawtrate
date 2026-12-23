// When the copies of the record an update keeps, and the records a restore sets aside, go: at the
// date in each one's name, 7 days after it was made, never while a switch is unfinished. Only the
// files the update wrote, by the exact names on its list, are ever removed, by the update's own
// runs and by the engine, at its start and once a day.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type * as NodeFs from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  asideName,
  copyName,
  copyRecord,
  copyWith,
  EXPIRED_LOOK_MS,
  isCopyOf,
  isOwnCopy,
  KEPT_MS,
  keptUntil,
  removeCopies,
  recordSchema,
  removeExpired,
  restoreRecord,
  restoreSeam,
  SWITCH_FILE,
  WRITTEN_FILE,
} from "../src/record-copy.ts";
import {
  clearAttempt,
  markOpened,
  MAX_FAILED_STARTS,
  OPENED_KEY,
  openedFor,
  openForStart,
  readAttempt,
} from "../src/record-switch.ts";
import { openDatabase, SCHEMA_VERSION } from "../src/schema.ts";
import { startEngine } from "../src/start.ts";
import { readableDate } from "../src/update.ts";
import { BEFORE_LAST_MIGRATION } from "./helpers.ts";
import { manualClock, SECRET } from "./socket.ts";

const BEFORE = SCHEMA_VERSION - 1;

const DAY = 24 * 60 * 60_000;
/** When the copies in these tests are made. */
const MADE = Date.UTC(2026, 11, 16, 9, 15);

/** A record at schema 50 in `folder`, made when missing. */
function record(folder: string): void {
  const db = new DatabaseSync(join(folder, "record.sqlite"));
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT OR REPLACE INTO meta VALUES ('schema_version', '50');`);
  db.close();
}

/** A home with a record at schema 50 and nothing else. */
function home(): string {
  const folder = join(tempDir("record-copy-"), "home");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  record(folder);
  return folder;
}

/** A copy made at `copied`, and a record set aside by a restore at `restored`, in `folder`. */
function copyAndAside(folder: string, copied: number, restored: number) {
  const first = copyRecord(folder, restored);
  const { aside } = restoreRecord(folder, first.name, 51, restored, () => {});
  const copy = copyRecord(folder, copied);
  return { copy: copy.name, aside };
}

/** The files in the home but the list of the files the update wrote, and copies' private links. */
const files = (folder: string) =>
  readdirSync(folder)
    .filter((name) => name !== WRITTEN_FILE && !name.startsWith(".record-copy-id-"))
    .sort();

/** Copies' private second names in the home. */
const links = (folder: string) =>
  readdirSync(folder).filter((name) => name.startsWith(".record-copy-id-"));

/** The list of the files the update wrote, as it is in `folder`. */
const list = (folder: string) =>
  (
    JSON.parse(readFileSync(join(folder, WRITTEN_FILE), "utf8")) as {
      written: { name: string; kind: string }[];
    }
  ).written;

/** Names like the update's that it never wrote: never removed, whatever their dates. */
const LOOKALIKES = [
  "notes.txt",
  // 30 February.
  "record.before-schema-50.until-20260230T000000.000Z.sqlite",
  "record.before-schema-50.until-2026023T000000.000Z.sqlite",
  "record.before-schema-50.sqlite",
  "record.after-schema-51.until-20261301T000000.000Z.sqlite",
  // Of the form, with a real date, but not on the list.
  copyName(49, MADE - 30 * DAY),
];

describe("the copies kept", () => {
  it("go 7 days after they were made, and not a moment before", () => {
    const folder = home();
    const { copy, aside } = copyAndAside(folder, MADE, MADE);
    expect(copy).toBe("record.before-schema-50.until-20261223T091500.000Z.sqlite");
    expect(keptUntil(copy)).toBe(MADE + 7 * DAY);
    expect(keptUntil(aside)).toBe(MADE + KEPT_MS);
    const all = files(folder);
    expect(all).toEqual([aside, copy, "record.sqlite"].sort());
    // The copy's private second name is kept with it, and goes with it.
    expect(links(folder)).toHaveLength(1);
    removeExpired(folder, MADE + KEPT_MS - 1);
    expect(files(folder)).toEqual(all);
    expect(links(folder)).toHaveLength(1);
    removeExpired(folder, MADE + KEPT_MS);
    expect(files(folder)).toEqual(["record.sqlite"]);
    expect(links(folder)).toEqual([]);
  });

  it("are never removed while a switch is unfinished, whatever their date", () => {
    const folder = home();
    const { copy, aside } = copyAndAside(folder, MADE, MADE);
    writeFileSync(join(folder, SWITCH_FILE), "{}");
    removeExpired(folder, MADE + 365 * DAY);
    expect(files(folder)).toEqual([aside, copy, "record.sqlite", SWITCH_FILE].sort());
    // Once the switch has ended, they go at the next look.
    rmSync(join(folder, SWITCH_FILE));
    removeExpired(folder, MADE + 365 * DAY);
    expect(files(folder)).toEqual(["record.sqlite"]);
  });
});

describe("what is removed", () => {
  it("is only a file on the update's list, by any of the three ways", () => {
    for (const way of ["expiry", "a new copy", "an update without a migration"] as const) {
      const folder = home();
      for (const name of LOOKALIKES) writeFileSync(join(folder, name), "theirs");
      // A folder named as a copy is not one either.
      mkdirSync(join(folder, copyName(48, MADE - 30 * DAY), "inside"), { recursive: true });
      const theirs = files(folder);
      const old = copyRecord(folder, MADE - 30 * DAY);
      if (way === "expiry") removeExpired(folder, MADE);
      else if (way === "a new copy") copyRecord(folder, MADE);
      else removeCopies(folder);
      const left = files(folder).filter((name) => name !== old.name);
      expect(files(folder)).not.toContain(old.name);
      expect(left.filter((name) => !theirs.includes(name))).toEqual(
        way === "a new copy" ? [copyName(50, MADE + KEPT_MS)] : [],
      );
      expect(theirs.every((name) => files(folder).includes(name))).toBe(true);
    }
  });

  it("is nothing when the list is missing or can't be read", () => {
    for (const list of [undefined, "not a list", '{"written":[{"name":3}]}']) {
      const folder = home();
      const { copy } = copyAndAside(folder, MADE, MADE);
      if (list === undefined) rmSync(join(folder, WRITTEN_FILE));
      else writeFileSync(join(folder, WRITTEN_FILE), list);
      const all = files(folder);
      removeExpired(folder, MADE + 365 * DAY);
      removeCopies(folder);
      expect(files(folder)).toEqual(all);
      expect(all).toContain(copy);
    }
  });
});

describe("a copy's private second name", () => {
  it("is the same file as the copy, on the list, and goes with the copy by every way, never left behind", () => {
    for (const way of [
      "expiry",
      "a new copy",
      "an update without a migration",
      "a restore",
    ] as const) {
      const folder = home();
      const copy = copyRecord(folder, MADE);
      expect(copy.link).toMatch(/^\.record-copy-id-[0-9a-f]{12}$/);
      expect(lstatSync(join(folder, copy.link)).ino).toBe(lstatSync(join(folder, copy.name)).ino);
      expect(list(folder)).toContainEqual(
        expect.objectContaining({ name: copy.link, kind: "link" }),
      );
      if (way === "expiry") removeExpired(folder, MADE + KEPT_MS);
      else if (way === "a new copy") copyRecord(folder, MADE + 1);
      else if (way === "an update without a migration") removeCopies(folder);
      else restoreRecord(folder, copy.name, 51, MADE, () => {}, copy.link);
      expect(existsSync(join(folder, copy.link))).toBe(false);
      expect(list(folder).map((entry) => entry.name)).not.toContain(copy.link);
      expect(links(folder)).toHaveLength(way === "a new copy" ? 1 : 0);
    }
  });

  it("keeps a file put in the copy's place, its very bytes, by every way of removing it; only the private name goes", () => {
    for (const way of ["expiry", "a new copy", "an update without a migration"] as const) {
      const folder = home();
      const copy = copyRecord(folder, MADE);
      expect(list(folder)).toContainEqual(
        expect.objectContaining({ name: copy.name, kind: "copy", link: copy.link }),
      );
      // Another file is put under the copy's name: the same bytes, not the file made.
      const bytes = readFileSync(join(folder, copy.name));
      rmSync(join(folder, copy.name));
      writeFileSync(join(folder, copy.name), bytes);
      const theirs = lstatSync(join(folder, copy.name)).ino;
      expect(isCopyOf(folder, copy.name, copy.link)).toBe(false);
      if (way === "expiry") removeExpired(folder, MADE + KEPT_MS + 1);
      else if (way === "a new copy") copyRecord(folder, MADE + 1);
      else removeCopies(folder);
      expect(lstatSync(join(folder, copy.name)).ino).toBe(theirs);
      expect(existsSync(join(folder, copy.link))).toBe(false);
      // Off the list: no later removal takes it either.
      expect(list(folder).map((entry) => entry.name)).not.toContain(copy.name);
      removeExpired(folder, MADE + 365 * DAY);
      removeCopies(folder);
      expect(lstatSync(join(folder, copy.name)).ino).toBe(theirs);
    }
  });
});

/** Puts another file, the same bytes, in the place of `name` in `folder`; gives its inode. */
function replace(folder: string, name: string): bigint {
  const bytes = readFileSync(join(folder, name));
  rmSync(join(folder, name));
  writeFileSync(join(folder, name), bytes);
  return lstatSync(join(folder, name), { bigint: true }).ino;
}
const inoOf = (folder: string, name: string) => lstatSync(join(folder, name), { bigint: true }).ino;

describe("a file put in the place of one the update wrote", () => {
  it("of a copy's private name, is kept by every way of removing it, and the copy still goes", () => {
    for (const way of ["expiry", "a new copy", "an update without a migration"] as const) {
      const folder = home();
      const copy = copyRecord(folder, MADE);
      const theirs = replace(folder, copy.link);
      if (way === "expiry") removeExpired(folder, MADE + KEPT_MS + 1);
      else if (way === "a new copy") copyRecord(folder, MADE + 1);
      else removeCopies(folder);
      expect(inoOf(folder, copy.link)).toBe(theirs);
      expect(existsSync(join(folder, copy.name))).toBe(false);
      expect(list(folder).map((entry) => entry.name)).not.toContain(copy.link);
    }
  });

  it("of a record set aside, is kept when its date comes", () => {
    const folder = home();
    const copy = copyRecord(folder, MADE);
    const { aside, until } = restoreRecord(folder, copy.name, 51, MADE, () => {}, copy.link);
    const theirs = replace(folder, aside);
    removeExpired(folder, until + 1);
    expect(inoOf(folder, aside)).toBe(theirs);
    expect(list(folder).map((entry) => entry.name)).not.toContain(aside);
  });

  it("of the copy, while a restore puts it back, is kept, and the copy made is the record", () => {
    const folder = home();
    const copy = copyRecord(folder, MADE);
    let theirs: bigint | undefined;
    restoreSeam.beforeReplace = () => void (theirs = replace(folder, copy.name));
    onTestFinished(() => (restoreSeam.beforeReplace = undefined));
    restoreRecord(folder, copy.name, 51, MADE, () => {}, copy.link);
    expect(inoOf(folder, copy.name)).toBe(theirs);
    expect(existsSync(join(folder, copy.link))).toBe(false);
    expect(recordSchema(folder)).toBe(50);
    expect(list(folder).map((entry) => entry.name)).not.toContain(copy.name);
  });
});

describe("a name already taken", () => {
  const theirs = (folder: string, name: string) => readFileSync(join(folder, name), "utf8");

  it("is never written over by a copy, and never removed after", () => {
    const folder = home();
    const taken = copyName(50, MADE + KEPT_MS);
    writeFileSync(join(folder, taken), "theirs");
    expect(() => copyRecord(folder, MADE)).toThrow(expect.objectContaining({ code: "EEXIST" }));
    expect(theirs(folder, taken)).toBe("theirs");
    expect(files(folder)).toEqual([taken, "record.sqlite"]);
    removeCopies(folder);
    removeExpired(folder, MADE + 365 * DAY);
    expect(theirs(folder, taken)).toBe("theirs");
  });

  it("is never taken for a record set aside, and never removed after", () => {
    const folder = home();
    const copy = copyRecord(folder, MADE - DAY);
    const taken = asideName(51, MADE + KEPT_MS);
    writeFileSync(join(folder, taken), "theirs");
    // The restore takes the next free name, a millisecond on, and leaves that one as it is.
    const { aside } = restoreRecord(folder, copy.name, 51, MADE, () => {});
    expect(aside).toBe(asideName(51, MADE + KEPT_MS + 1));
    expect(theirs(folder, taken)).toBe("theirs");
    expect(files(folder)).toEqual([aside, taken, "record.sqlite"].sort());
    removeExpired(folder, MADE + 365 * DAY);
    expect(files(folder)).toEqual([taken, "record.sqlite"].sort());
    expect(theirs(folder, taken)).toBe("theirs");
  });

  it("of a write-ahead file the restore never made, made later by another, is kept", () => {
    const folder = home();
    const copy = copyRecord(folder, MADE);
    const { aside } = restoreRecord(folder, copy.name, 51, MADE, () => {});
    writeFileSync(join(folder, `${aside}-wal`), "theirs");
    removeExpired(folder, MADE + KEPT_MS);
    expect(files(folder)).toEqual([`${aside}-wal`, "record.sqlite"]);
    expect(theirs(folder, `${aside}-wal`)).toBe("theirs");
  });
});

describe("putting a copy back", () => {
  it("over a record that had given out no event, still never gives a number out twice", () => {
    const folder = join(tempDir("record-copy-empty-"), "home");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const path = join(folder, "record.sqlite");
    // An engine's record that has given out no event yet: its counter has no row.
    openDatabase(path).close();
    const copy = copyRecord(folder, MADE);
    // The version that failed gave out five.
    const migrated = new DatabaseSync(path);
    migrated.exec("INSERT INTO sqlite_sequence (name, seq) VALUES ('events', 5)");
    migrated.close();
    const { lost } = restoreRecord(folder, copy.name, 52, MADE, () => {});
    expect(lost).toBe(5);
    const back = new DatabaseSync(path);
    expect(back.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'events'").get()).toEqual({
      seq: 5,
    });
    back.close();
  });
});

describe("a copy", () => {
  it.each([
    ["on a Mac with a full flush (fullfsync)", "darwin", 1],
    ["elsewhere as before", "linux", 0],
  ] as const)(
    "#4368: is on the drive before a name points to it: written %s",
    (_, platform, full) => {
      const folder = join(tempDir("record-copy-flush-"), "home");
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      // As the engine runs, without the unit tests' CLAWTRATE_TEST_NO_FULLFSYNC.
      vi.stubGlobal(
        "process",
        Object.create(process, { platform: { value: platform }, env: { value: {} } }),
      );
      const { prepare } = DatabaseSync.prototype;
      const written: unknown[] = [];
      vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (
        this: DatabaseSync,
        sql,
      ) {
        if (sql.startsWith("VACUUM INTO")) {
          written.push(prepare.call(this, "PRAGMA fullfsync").get()?.fullfsync);
        }
        return prepare.call(this, sql);
      });
      onTestFinished(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
      });
      // As an engine copies its record before it migrates it: through its own connection.
      const engine = openDatabase(join(folder, "record.sqlite"), { exclusive: true });
      try {
        copyWith(engine, folder, MADE);
      } finally {
        engine.close();
      }
      expect(written).toEqual([full]);
    },
  );
});

/** `node:fs` as a module object: a function set on it reaches the engine's own imports. */
const fs = createRequire(import.meta.url)("node:fs") as typeof NodeFs;

type DiskStep =
  | { flushed: string; writable: boolean; ok: boolean }
  | { closed: string }
  | { named: string; as: string };

/**
 * Each flush of a file opened by name, each close of one, and each name given a file, by a rename
 * or a second name, in order, until the test ends. Every call goes on to the system's own, so each
 * flush is a real one; one of a file `fails` takes then throws, as a disk that can't write it does.
 */
function diskSteps(fails: (name: string) => boolean = () => false): DiskStep[] {
  const steps: DiskStep[] = [];
  const open = new Map<number, { path: string; writable: boolean }>();
  const { openSync, fsyncSync, closeSync, renameSync, linkSync } = fs;
  fs.openSync = (...args: Parameters<typeof openSync>) => {
    const fd = openSync(...args);
    const [path, flags] = args;
    const writable =
      typeof flags === "number"
        ? (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR)) !== 0
        : /[wa+]/.test(flags ?? "r");
    open.set(fd, { path: String(path), writable });
    return fd;
  };
  fs.fsyncSync = (fd: number) => {
    const file = open.get(fd);
    let ok = false;
    try {
      fsyncSync(fd);
      if (file !== undefined && fails(basename(file.path))) {
        throw Object.assign(new Error("EIO: i/o error, fsync"), { code: "EIO" });
      }
      ok = true;
    } finally {
      if (file !== undefined) steps.push({ flushed: file.path, writable: file.writable, ok });
    }
  };
  fs.closeSync = (fd: number) => {
    const file = open.get(fd);
    closeSync(fd);
    open.delete(fd);
    if (file !== undefined) steps.push({ closed: file.path });
  };
  fs.renameSync = (from: NodeFs.PathLike, to: NodeFs.PathLike) => {
    renameSync(from, to);
    steps.push({ named: String(from), as: String(to) });
  };
  fs.linkSync = (from: NodeFs.PathLike, to: NodeFs.PathLike) => {
    linkSync(from, to);
    steps.push({ named: String(from), as: String(to) });
  };
  syncBuiltinESMExports();
  onTestFinished(() => {
    Object.assign(fs, { openSync, fsyncSync, closeSync, renameSync, linkSync });
    syncBuiltinESMExports();
  });
  return steps;
}

/**
 * How many times a file was given a name `named` takes. Each time, the file must have been flushed
 * first through a descriptor that could write it, the flush done, and that descriptor closed.
 */
function flushedEach(steps: readonly DiskStep[], named: (name: string) => boolean): number {
  const given = steps.flatMap((step, at) =>
    "named" in step && named(basename(step.as)) ? [{ from: step.named, at }] : [],
  );
  for (const { from, at } of given) {
    const flushed = steps
      .slice(0, at)
      .findLastIndex((step) => "flushed" in step && step.flushed === from);
    expect(steps[flushed]).toEqual({ flushed: from, writable: true, ok: true });
    expect(steps.slice(flushed, at)).toContainEqual({ closed: from });
  }
  return given.length;
}

describe("what the update writes", () => {
  it("is on the disk before it takes its name: a copy, the list and a record put back", () => {
    const folder = home();
    const steps = diskSteps();
    const copy = copyRecord(folder, MADE);
    const { aside } = restoreRecord(folder, copy.name, 51, MADE, () => {}, copy.link);
    expect(flushedEach(steps, (name) => name === copy.name)).toBe(1);
    expect(flushedEach(steps, (name) => name === copy.link)).toBe(1);
    expect(flushedEach(steps, (name) => name === "record.sqlite")).toBe(1);
    expect(flushedEach(steps, (name) => name === WRITTEN_FILE)).toBeGreaterThanOrEqual(5);
    // As it was: the copy back as the record, and the record it replaced set aside.
    expect(recordSchema(folder)).toBe(50);
    expect(files(folder)).toEqual([aside, "record.sqlite"]);
    expect(links(folder)).toEqual([]);
    expect(list(folder).map(({ name, kind }) => [name, kind])).toEqual([[aside, "aside"]]);
  });

  it("is not made when its flush fails, and leaves no file of its own", () => {
    const folder = home();
    const kept = copyRecord(folder, MADE);
    const state = () => ({ files: files(folder), links: links(folder), list: list(folder) });
    const before = state();
    const own = /^\.record-copy-[0-9a-f]{12}$/;
    let fails = own;
    const steps = diskSteps((name) => fails.test(name));
    // The copy's own file, then the list's.
    for (const each of [own, /^\.record-copies-[0-9a-f]{12}$/]) {
      fails = each;
      steps.length = 0;
      expect(() => copyRecord(folder, MADE + DAY)).toThrow("EIO");
      expect(steps).toContainEqual(expect.objectContaining({ writable: true, ok: false }));
      expect(state()).toEqual(before);
    }
    // A restore whose own file can't be flushed leaves the record in place, and the copy to put
    // back later.
    const migrated = new DatabaseSync(join(folder, "record.sqlite"));
    migrated.exec("UPDATE meta SET value = '51' WHERE key = 'schema_version'");
    migrated.close();
    fails = own;
    expect(() => restoreRecord(folder, kept.name, 51, MADE, () => {}, kept.link)).toThrow("EIO");
    expect(recordSchema(folder)).toBe(51);
    expect(state()).toEqual(before);
    expect(isCopyOf(folder, kept.name, kept.link)).toBe(true);
  });

  it("keeps the last copy and leaves no file of its own off the list, whichever flush fails, and a retry keeps one copy", () => {
    // Each flush of a file of the copy's own, one at a time: its temporary file and each save of
    // the list, the one that names the copy included.
    const own = /^\.record-cop(?:y|ies)-[0-9a-f]{12}$/;
    let failAt = 0;
    let flushes = 0;
    diskSteps((name) => failAt > 0 && own.test(name) && (flushes += 1) === failAt);
    const unlisted = (folder: string) => {
      const listed = new Set(list(folder).map((entry) => entry.name));
      return readdirSync(folder).filter(
        (name) =>
          !/^record\.sqlite(?:-wal|-shm)?$/.test(name) &&
          name !== WRITTEN_FILE &&
          !listed.has(name),
      );
    };
    let tried = 0;
    for (let n = 1; ; n += 1) {
      const folder = home();
      failAt = 0;
      const kept = copyRecord(folder, MADE);
      flushes = 0;
      failAt = n;
      let threw: unknown;
      try {
        copyRecord(folder, MADE + DAY);
      } catch (error) {
        threw = error;
      }
      failAt = 0;
      // Past its last flush: nothing failed.
      if (flushes < n) break;
      tried += 1;
      if (threw !== undefined) {
        expect(threw).toMatchObject({ code: "EIO" });
        expect(isCopyOf(folder, kept.name, kept.link)).toBe(true);
      }
      expect(recordSchema(folder)).toBe(50);
      expect(unlisted(folder)).toEqual([]);
      // A later start tries again, and nothing fails: one copy, the one it made, on the list.
      const again = copyRecord(folder, MADE + 2 * DAY);
      expect(files(folder)).toEqual([again.name, "record.sqlite"]);
      expect(links(folder)).toEqual([again.link]);
      expect(isCopyOf(folder, again.name, again.link)).toBe(true);
      expect(unlisted(folder)).toEqual([]);
    }
    expect(tried).toBeGreaterThanOrEqual(4);
  });

  it("leaves a file put in the place of its copy when the list that names the copy can't be saved", () => {
    const folder = home();
    const kept = copyRecord(folder, MADE);
    const name = copyName(50, MADE + DAY + KEPT_MS);
    let saves = 0;
    // The third save of the list is the one that names the copy; just before its flush fails,
    // another file takes the copy's name.
    diskSteps((file) => {
      if (!/^\.record-copies-[0-9a-f]{12}$/.test(file) || (saves += 1) !== 3) return false;
      rmSync(join(folder, name));
      writeFileSync(join(folder, name), "theirs");
      return true;
    });
    expect(() => copyRecord(folder, MADE + DAY)).toThrow("EIO");
    expect(readFileSync(join(folder, name), "utf8")).toBe("theirs");
    expect(files(folder)).toEqual([kept.name, name, "record.sqlite"].sort());
    expect(links(folder)).toEqual([kept.link]);
    expect(isCopyOf(folder, kept.name, kept.link)).toBe(true);
    expect(recordSchema(folder)).toBe(50);
  });

  it("keeps a copy whose temporary name can't be removed yet, keeps that name on the list, and the next copy removes it", () => {
    const folder = home();
    const kept = copyRecord(folder, MADE);
    const refused = refuseRemoving(TEMP);
    const copy = copyRecord(folder, MADE + DAY);
    expect(isCopyOf(folder, copy.name, copy.link)).toBe(true);
    expect(existsSync(join(folder, kept.name))).toBe(false);
    const temp = readdirSync(folder).filter((name) => TEMP.test(name));
    expect(temp).toHaveLength(1);
    expect(list(folder)).toContainEqual(expect.objectContaining({ name: temp[0], kind: "temp" }));
    refused.stop();
    const again = copyRecord(folder, MADE + 2 * DAY);
    expect(files(folder)).toEqual([again.name, "record.sqlite"]);
    expect(links(folder)).toEqual([again.link]);
    expect(list(folder).map((entry) => entry.name)).toEqual([again.link, again.name]);
  });

  it("leaves no file of its own off the list when the list that names the copy can't be saved and its temporary name can't be removed then", () => {
    const folder = home();
    const kept = copyRecord(folder, MADE);
    let saves = 0;
    // The third save of the list names the copy.
    diskSteps((file) => /^\.record-copies-[0-9a-f]{12}$/.test(file) && (saves += 1) === 3);
    const refused = refuseRemoving(TEMP);
    expect(() => copyRecord(folder, MADE + DAY)).toThrow("EIO");
    refused.stop();
    expect(isCopyOf(folder, kept.name, kept.link)).toBe(true);
    expect(links(folder)).toEqual([kept.link]);
    const listed = new Set(list(folder).map((entry) => entry.name));
    expect(
      readdirSync(folder)
        .filter((name) => !listed.has(name))
        .sort(),
    ).toEqual([WRITTEN_FILE, "record.sqlite"].sort());
    const again = copyRecord(folder, MADE + 2 * DAY);
    expect(readdirSync(folder).sort()).toEqual(
      [again.link, again.name, WRITTEN_FILE, "record.sqlite"].sort(),
    );
  });
});

/** A copy's temporary file, by its name. */
const TEMP = /^\.record-copy-[0-9a-f]{12}$/;

/** Refuses to remove a file whose name `match`es, as Windows does one another program holds open. */
function refuseRemoving(match: RegExp): { stop(): void } {
  const { rmSync: real } = fs;
  let refusing = true;
  fs.rmSync = (path: NodeFs.PathLike, options?: NodeFs.RmOptions) => {
    if (refusing && match.test(basename(String(path)))) {
      throw Object.assign(new Error("EBUSY: resource busy or locked, unlink"), { code: "EBUSY" });
    }
    real(path, options);
  };
  syncBuiltinESMExports();
  onTestFinished(() => {
    fs.rmSync = real;
    syncBuiltinESMExports();
  });
  return { stop: () => void (refusing = false) };
}

describe("a copy and a record whose file ids round to one Number", () => {
  it("are told apart: the fourth start after three that ended puts the copy back, and a restart migrates again", () => {
    const folder = join(tempDir("record-copy-ids-"), "home");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const path = join(folder, "record.sqlite");
    // A record from the release before the last migration, opened to apps there, with a setting.
    openDatabase(path).close();
    const old = new DatabaseSync(path);
    old.exec(`${BEFORE_LAST_MIGRATION} UPDATE meta SET value = '${BEFORE}' WHERE key = 'schema_version';
      INSERT OR REPLACE INTO meta (key, value) VALUES ('${OPENED_KEY}', '${BEFORE}');
      INSERT OR REPLACE INTO settings (id, turn_limit_minutes) VALUES (1, 7);`);
    old.close();
    const read = () => {
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        return {
          schema: Number(
            db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value,
          ),
          mark: openedFor(db),
          turnLimit: db.prepare("SELECT turn_limit_minutes AS m FROM settings WHERE id = 1").get()
            ?.m,
        };
      } finally {
        db.close();
      }
    };
    const start = (now: number) => {
      const opened = openForStart(folder, { version: "2.0.0", now });
      return { opened, done: () => (opened.db.close(), opened.lock.release()) };
    };
    // Three starts that migrate and end before they commit.
    for (let now = 1; now <= MAX_FAILED_STARTS; now += 1) {
      const { opened, done } = start(now);
      expect(opened.mode).toBe("closed");
      done();
    }
    const copy = readAttempt(folder)!.copy;
    // A file of another's, named like a copy but never listed, whose id rounds to theirs too.
    const theirs = copyName(BEFORE, MADE);
    writeFileSync(join(folder, theirs), "theirs");
    // NTFS ids past 2^53, as Node gives them in its Number form: 2^54 for the copy, 2^54 + 1 for
    // the record and 2^54 + 2 for the other file, one Number. The bigint form is the system's own.
    const rounded = new Map([
      [inoOf(folder, copy), Number(2n ** 54n)],
      [inoOf(folder, "record.sqlite"), Number(2n ** 54n + 1n)],
      [inoOf(folder, theirs), Number(2n ** 54n + 2n)],
    ]);
    const { lstatSync: real } = fs;
    fs.lstatSync = ((at: string, options?: NodeFs.StatSyncOptions) => {
      const found = real(at, options);
      if (!found || options?.bigint === true || dirname(String(at)) !== folder) return found;
      const ino = rounded.get(real(at, { bigint: true }).ino);
      if (ino !== undefined) (found as { ino: number }).ino = ino;
      return found;
    }) as typeof fs.lstatSync;
    syncBuiltinESMExports();
    onTestFinished(() => {
      fs.lstatSync = real;
      syncBuiltinESMExports();
    });
    expect(lstatSync(join(folder, copy)).ino).toBe(lstatSync(path).ino);
    expect(lstatSync(join(folder, theirs)).ino).toBe(lstatSync(path).ino);
    // The fourth puts the copy back and holds the record, as it was before the migration.
    const fourth = start(MAX_FAILED_STARTS + 1);
    expect(fourth.opened.mode).toBe("held");
    fourth.done();
    expect(read()).toEqual({ schema: BEFORE, mark: BEFORE, turnLimit: 7 });
    expect(existsSync(join(folder, copy))).toBe(false);
    expect(readAttempt(folder)).toMatchObject({ failures: MAX_FAILED_STARTS, held: true });
    // A deliberate restart migrates again from a copy of its own, and commits.
    const fifth = start(MAX_FAILED_STARTS + 2);
    expect(fifth.opened.mode).toBe("closed");
    expect(readAttempt(folder)).toMatchObject({ failures: 1, from: BEFORE, to: SCHEMA_VERSION });
    expect(isOwnCopy(folder, readAttempt(folder)!.copy)).toBe(true);
    markOpened(fifth.opened.db, SCHEMA_VERSION);
    clearAttempt(folder);
    fifth.done();
    const sixth = start(MAX_FAILED_STARTS + 3);
    expect(sixth.opened.mode).toBe("open");
    sixth.done();
    expect(read()).toEqual({ schema: SCHEMA_VERSION, mark: SCHEMA_VERSION, turnLimit: 7 });
    expect(readFileSync(join(folder, theirs), "utf8")).toBe("theirs");
  });
});

describe("an engine", () => {
  async function engineIn(folder: string, clock: ReturnType<typeof manualClock>) {
    // Its own record from scratch: the one the copies were made from goes.
    for (const suffix of ["", "-wal", "-shm"])
      rmSync(join(folder, `record.sqlite${suffix}`), { force: true });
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

  it("off across a copy's date removes it when it next starts, and the others once a day at theirs", async () => {
    const folder = home();
    const clock = manualClock();
    clock.jump(10 * DAY);
    // A copy whose date came while the engine was off, and a record set aside due a day and a
    // half after it starts.
    const { copy, aside } = copyAndAside(folder, 3 * DAY - KEPT_MS, 11.5 * DAY - KEPT_MS);
    await engineIn(folder, clock);
    expect(files(folder)).not.toContain(copy);
    expect(files(folder)).toContain(aside);
    clock.advance(EXPIRED_LOOK_MS);
    expect(files(folder)).toContain(aside);
    clock.advance(EXPIRED_LOOK_MS);
    expect(files(folder)).not.toContain(aside);
  });

  it("removes none while a switch is unfinished in its home", async () => {
    const folder = home();
    const clock = manualClock();
    clock.jump(10 * DAY);
    const { copy } = copyAndAside(folder, 3 * DAY - KEPT_MS, 3 * DAY - KEPT_MS);
    writeFileSync(join(folder, SWITCH_FILE), "{}");
    await engineIn(folder, clock);
    clock.advance(EXPIRED_LOOK_MS);
    expect(files(folder)).toContain(copy);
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
