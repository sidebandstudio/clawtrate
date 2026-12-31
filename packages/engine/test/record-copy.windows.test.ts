// When the copies of the record an update keeps, and the records a restore sets aside, go: at the
// date in each one's name, 7 days after it was made, never while a switch is unfinished. Only the
// files the update wrote, by the exact names on its list, are ever removed, by the update's own
// runs and by the engine, at its start and once a day.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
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
  latestCopy,
  removeCopies,
  recordSchema,
  removeExpired,
  restoreRecord,
  restoreSeam,
  SWITCH_FILE,
  WRITTEN_FILE,
  type Copy,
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
      written: { name: string; kind: string; link?: string }[];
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

  it("#312: of a copy already kept, refuses a second made at the same moment, and the first stays listed, whole and removed at its date", () => {
    const folder = home();
    const first = copyRecord(folder, MADE);
    const listed = list(folder);
    expect(() => copyRecord(folder, MADE)).toThrow(expect.objectContaining({ code: "EEXIST" }));
    expect(isCopyOf(folder, first.name, first.link)).toBe(true);
    expect(latestCopy(folder)?.name).toBe(first.name);
    expect(list(folder)).toEqual(listed);
    expect(files(folder)).toEqual([first.name, "record.sqlite"]);
    removeExpired(folder, first.until);
    expect(files(folder)).toEqual(["record.sqlite"]);
    expect(links(folder)).toEqual([]);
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
  | { flushed: string; writable: boolean; ok: boolean; bytes: string | undefined }
  | { closed: string }
  | { named: string; as: string; bytes: string | undefined };

/** The hash of the bytes the file at `path` holds; undefined for a folder. */
const bytesOf = (path: string): string | undefined =>
  lstatSync(path).isFile()
    ? createHash("sha256").update(readFileSync(path)).digest("hex")
    : undefined;

/**
 * Each flush of a file opened by name, each close of one, and each name given a file, by a rename
 * or a second name, in order, until the test ends, with the bytes a file held as it was flushed and
 * as it was named. Every call goes on to the system's own, so each flush is a real one; one of a
 * file `fails` takes then throws, as a disk that can't write it does. A folder's flush the system
 * refuses, as Windows does, by its open or by the flush, is one that is not `ok`.
 */
function diskSteps(fails: (name: string) => boolean = () => false): DiskStep[] {
  const steps: DiskStep[] = [];
  const open = new Map<number, { path: string; writable: boolean }>();
  const { openSync, fsyncSync, closeSync, renameSync, linkSync } = fs;
  fs.openSync = (...args: Parameters<typeof openSync>) => {
    const [path, flags] = args;
    let fd: number;
    try {
      fd = openSync(...args);
    } catch (error) {
      if (lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true)
        steps.push({ flushed: String(path), writable: false, ok: false, bytes: undefined });
      throw error;
    }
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
      if (file !== undefined) {
        const { path, writable } = file;
        steps.push({ flushed: path, writable, ok, bytes: bytesOf(path) });
      }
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
    steps.push({ named: String(from), as: String(to), bytes: bytesOf(String(to)) });
  };
  fs.linkSync = (from: NodeFs.PathLike, to: NodeFs.PathLike) => {
    linkSync(from, to);
    steps.push({ named: String(from), as: String(to), bytes: bytesOf(String(to)) });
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
 * first through a descriptor that could write it, the flush done, and that descriptor closed, with
 * every byte it has as it is named.
 */
function flushedEach(steps: readonly DiskStep[], named: (name: string) => boolean): number {
  const given = steps.flatMap((step, at) =>
    "named" in step && named(basename(step.as))
      ? [{ from: step.named, bytes: step.bytes, at }]
      : [],
  );
  for (const { from, bytes, at } of given) {
    const flushed = steps
      .slice(0, at)
      .findLastIndex((step) => "flushed" in step && step.flushed === from);
    expect(steps[flushed]).toEqual({ flushed: from, writable: true, ok: true, bytes });
    expect(steps.slice(flushed, at)).toContainEqual({ closed: from });
  }
  return given.length;
}

/** Each time a file was given a name `named` takes, the flush of `folder` that came right after. */
const folderFlushes = (
  steps: readonly DiskStep[],
  folder: string,
  named: (name: string) => boolean,
): boolean[] =>
  steps.flatMap((step, at) => {
    if (!("named" in step) || !named(basename(step.as))) return [];
    const next = steps[at + 1];
    return [next !== undefined && "flushed" in next && next.flushed === folder];
  });

/** Whether `file` in `folder` is a draft of the list that names the copy `name`. */
const namesCopy = (folder: string, file: string, name: string): boolean =>
  /^\.record-copies-[0-9a-f]{12}$/.test(file) &&
  readFileSync(join(folder, file), "utf8").includes(`"${name}"`);

describe("what the update writes", () => {
  it("is on the disk before it takes its name: a copy, the list and a record put back", () => {
    const folder = home();
    const change = (sql: string) => {
      const db = new DatabaseSync(join(folder, "record.sqlite"));
      db.exec(sql);
      db.close();
    };
    change(`CREATE TABLE devices (id TEXT PRIMARY KEY);
      CREATE TABLE machines_ended (token_hash TEXT PRIMARY KEY, id TEXT NOT NULL);
      INSERT INTO devices VALUES ('kept'), ('removed');`);
    const steps = diskSteps();
    const copy = copyRecord(folder, MADE);
    // Since the copy: a device removed and a machine ended, which the record put back must hold.
    change(
      "DELETE FROM devices WHERE id = 'removed'; INSERT INTO machines_ended VALUES ('h', 'm');",
    );
    const { aside } = restoreRecord(folder, copy.name, 51, MADE, () => {}, copy.link);
    expect(flushedEach(steps, (name) => name === copy.name)).toBe(1);
    expect(flushedEach(steps, (name) => name === copy.link)).toBe(1);
    expect(flushedEach(steps, (name) => name === "record.sqlite")).toBe(1);
    expect(flushedEach(steps, (name) => name === WRITTEN_FILE)).toBeGreaterThanOrEqual(5);
    // Then the folder that holds the name, before anything counts on it.
    for (const name of [copy.name, "record.sqlite", WRITTEN_FILE]) {
      const flushes = folderFlushes(steps, folder, (each) => each === name);
      expect(flushes.length, name).toBeGreaterThanOrEqual(1);
      expect(flushes, name).not.toContain(false);
    }
    // As it was: the copy back as the record, and the record it replaced set aside.
    expect(recordSchema(folder)).toBe(50);
    const back = new DatabaseSync(join(folder, "record.sqlite"));
    expect(back.prepare("SELECT id FROM devices").all()).toEqual([{ id: "kept" }]);
    expect(back.prepare("SELECT id FROM machines_ended").all()).toEqual([{ id: "m" }]);
    back.close();
    expect(files(folder)).toEqual([aside, "record.sqlite"]);
    expect(links(folder)).toEqual([]);
    expect(list(folder).map(({ name, kind }) => [name, kind])).toEqual([[aside, "aside"]]);
  });

  it("#312: saves its list where another program takes the new file as soon as it is closed, as on Windows", () => {
    const { openSync } = fs;
    fs.openSync = (...args: Parameters<typeof openSync>) => {
      if (/^\.record-copies-/.test(basename(String(args[0]))) && args[1] !== "wx") {
        throw Object.assign(new Error("EBUSY: resource busy or locked, open"), { code: "EBUSY" });
      }
      return openSync(...args);
    };
    syncBuiltinESMExports();
    onTestFinished(() => {
      fs.openSync = openSync;
      syncBuiltinESMExports();
    });
    const folder = home();
    const copy = copyRecord(folder, MADE);
    expect(isCopyOf(folder, copy.name, copy.link)).toBe(true);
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

  it.each(["while the list that names the copy is saved, which fails", "just as it is given"])(
    "leaves a file put in the place of its copy %s",
    (when) => {
      const folder = home();
      const kept = copyRecord(folder, MADE);
      const name = copyName(50, MADE + DAY + KEPT_MS);
      const theirs = () => {
        rmSync(join(folder, name), { force: true });
        writeFileSync(join(folder, name), "theirs");
      };
      if (when.startsWith("while")) {
        // Just before the flush of the list that names the copy fails, another file takes its name.
        diskSteps((file) => {
          if (!namesCopy(folder, file, name)) return false;
          theirs();
          return true;
        });
      } else {
        // Another file takes the name the moment the copy has it.
        const { linkSync } = fs;
        fs.linkSync = (from: NodeFs.PathLike, to: NodeFs.PathLike) => {
          linkSync(from, to);
          if (basename(String(to)) === name) theirs();
        };
        syncBuiltinESMExports();
        onTestFinished(() => {
          fs.linkSync = linkSync;
          syncBuiltinESMExports();
        });
      }
      expect(() => copyRecord(folder, MADE + DAY)).toThrow(
        when.startsWith("while") ? "EIO" : "The copy's file is not the one made.",
      );
      expect(readFileSync(join(folder, name), "utf8")).toBe("theirs");
      expect(files(folder)).toEqual([kept.name, name, "record.sqlite"].sort());
      expect(links(folder)).toEqual([kept.link]);
      expect(isCopyOf(folder, kept.name, kept.link)).toBe(true);
      expect(latestCopy(folder)?.name).toBe(kept.name);
      expect(unlisted(folder)).toEqual([name]);
      expect(recordSchema(folder)).toBe(50);
      // Never taken for a copy, and never removed.
      copyRecord(folder, MADE + 2 * DAY);
      removeExpired(folder, MADE + 365 * DAY);
      expect(files(folder)).toEqual([name, "record.sqlite"].sort());
      expect(readFileSync(join(folder, name), "utf8")).toBe("theirs");
    },
  );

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
    diskSteps((file) => namesCopy(folder, file, copyName(50, MADE + DAY + KEPT_MS)));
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

/** A file's device and inode, as the system gives them: one file by any of its names. */
function fileOf(path: string): string | undefined {
  try {
    const found = lstatSync(path, { bigint: true });
    return `${found.dev}:${found.ino}`;
  } catch {
    return undefined;
  }
}

/** Whether `flags` make a file only where there is none. */
const exclusive = (flags: unknown): boolean =>
  typeof flags === "number" ? (flags & fs.constants.O_EXCL) !== 0 : String(flags).includes("x");

/**
 * Refuses every removal of the file the next copy is written to, from the moment it is made, by
 * any of its names, until `release`: as Windows does while another program, such as a virus
 * scanner, holds that file open. A removal is refused by the file it would remove, not its name.
 */
function holdCopyFile(): { arm(): void; release(): void } {
  const { openSync, rmSync } = fs;
  let armed = false;
  let held: string | undefined;
  fs.openSync = (...args: Parameters<typeof openSync>) => {
    const fd = openSync(...args);
    const [path, flags] = args;
    if (armed && held === undefined && TEMP.test(basename(String(path))) && exclusive(flags)) {
      held = fileOf(String(path));
    }
    return fd;
  };
  fs.rmSync = (path: NodeFs.PathLike, options?: NodeFs.RmOptions) => {
    if (held !== undefined && fileOf(String(path)) === held) {
      throw Object.assign(new Error("EBUSY: resource busy or locked, unlink"), { code: "EBUSY" });
    }
    rmSync(path, options);
  };
  syncBuiltinESMExports();
  onTestFinished(() => {
    Object.assign(fs, { openSync, rmSync });
    syncBuiltinESMExports();
  });
  return {
    arm: () => void ((armed = true), (held = undefined)),
    release: () => void ((armed = false), (held = undefined)),
  };
}

/** A draft of the list, written beside it before it is renamed into place. */
const LIST_DRAFT = /^\.record-copies-[0-9a-f]{12}$/;

/** The names in `folder` that the list does not name, but the record's and the list's own. */
function unlisted(folder: string): string[] {
  const listed = new Set(list(folder).map((entry) => entry.name));
  return readdirSync(folder)
    .filter(
      (name) =>
        !/^record\.sqlite(?:-wal|-shm)?$/.test(name) && name !== WRITTEN_FILE && !listed.has(name),
    )
    .sort();
}

/**
 * Whether `name` in `folder` is a file of a copy's that it could not list, as a run killed or
 * refused just after making it leaves: one made empty and not yet listed, or a draft of the list.
 * Neither holds any of the record. Never removed, as its owner can't be told.
 */
const untracked = (folder: string, name: string): boolean =>
  (TEMP.test(name) && lstatSync(join(folder, name)).size === 0) || LIST_DRAFT.test(name);

/** The copy the list names last, which must be whole: the very file made, by both its names. */
function lastWhole(folder: string): string | undefined {
  const last = latestCopy(folder);
  if (last === undefined) return undefined;
  const { link } = list(folder).find((entry) => entry.name === last.name)!;
  expect(isCopyOf(folder, last.name, link!), last.name).toBe(true);
  return last.name;
}

/**
 * A home with a copy kept, and files of another's beside it, named as the update's own and not.
 * `theirs` are those files' names.
 */
function keptHome(): { folder: string; kept: Copy; theirs: string[] } {
  const folder = home();
  for (const name of LOOKALIKES) writeFileSync(join(folder, name), "theirs");
  const theirs = files(folder).filter((name) => name !== "record.sqlite");
  return { folder, kept: copyRecord(folder, MADE), theirs };
}

/** Each file of another's in `folder` is there, as it was. */
const theirsKept = (folder: string, theirs: readonly string[]) =>
  expect(theirs.map((name) => readFileSync(join(folder, name), "utf8"))).toEqual(
    theirs.map(() => "theirs"),
  );

describe("#312: a copy whose file another program holds open, as on Windows", () => {
  it("leaves no name of that file off the list, whichever save of the list fails, and once it is let go a later copy and the dates leave one copy, then none, and nothing on the list", () => {
    let failAt = 0;
    let saves = 0;
    diskSteps((name) => failAt > 0 && LIST_DRAFT.test(name) && (saves += 1) === failAt);
    const hold = holdCopyFile();
    let tried = 0;
    for (let n = 0; ; n += 1) {
      let past = false;
      for (const way of ["a later copy", "the dates"] as const) {
        const { folder, kept, theirs } = keptHome();
        saves = 0;
        failAt = n;
        hold.arm();
        let made: Copy | undefined;
        let threw: unknown;
        try {
          made = copyRecord(folder, MADE + DAY);
        } catch (error) {
          threw = error;
        }
        failAt = 0;
        // Past the copy's last save: nothing failed.
        past = n > 0 && saves < n;
        if (past) {
          hold.release();
          break;
        }
        tried += 1;
        const at = `save ${n}, ${way}`;
        expect(recordSchema(folder), at).toBe(50);
        if (made === undefined) {
          expect(threw, at).toMatchObject({ code: "EIO" });
          expect(isCopyOf(folder, kept.name, kept.link), at).toBe(true);
        }
        expect(lastWhole(folder), at).toBe(made?.name ?? kept.name);
        // While the file is held: every name of it the run gave is on the list, to go once let go.
        const left = unlisted(folder).filter((name) => !theirs.includes(name));
        expect(
          left.filter((name) => !untracked(folder, name)),
          at,
        ).toEqual([]);
        hold.release();
        if (way === "a later copy") {
          const again = copyRecord(folder, MADE + 2 * DAY);
          expect(isCopyOf(folder, again.name, again.link), at).toBe(true);
          expect(files(folder), at).toEqual(
            [again.name, "record.sqlite", ...theirs, ...left].sort(),
          );
          expect(links(folder), at).toEqual([again.link]);
          expect(
            list(folder).map((entry) => entry.name),
            at,
          ).toEqual([again.link, again.name]);
        }
        // One look once every date has come takes every file of the copies', and the list is empty.
        removeExpired(folder, MADE + 365 * DAY);
        expect(list(folder), at).toEqual([]);
        expect(files(folder), at).toEqual(["record.sqlite", ...theirs, ...left].sort());
        expect(links(folder), at).toEqual([]);
        expect(recordSchema(folder), at).toBe(50);
        theirsKept(folder, theirs);
      }
      if (past) break;
    }
    expect(tried).toBeGreaterThanOrEqual(6);
  });

  it("never takes a name already taken, and once let go leaves nothing of its own", () => {
    const hold = holdCopyFile();
    const { folder, kept, theirs } = keptHome();
    const taken = copyName(50, MADE + DAY + KEPT_MS);
    writeFileSync(join(folder, taken), "theirs");
    hold.arm();
    expect(() => copyRecord(folder, MADE + DAY)).toThrow(
      expect.objectContaining({ code: "EEXIST" }),
    );
    expect(isCopyOf(folder, kept.name, kept.link)).toBe(true);
    expect(lastWhole(folder)).toBe(kept.name);
    expect(unlisted(folder)).toEqual([...theirs, taken].sort());
    hold.release();
    copyRecord(folder, MADE + 2 * DAY);
    removeExpired(folder, MADE + 365 * DAY);
    expect(list(folder)).toEqual([]);
    expect(files(folder)).toEqual(["record.sqlite", ...theirs, taken].sort());
    theirsKept(folder, [...theirs, taken]);
  });
});

/**
 * Has the system say, for when a file was made, when it last changed, as Node does on Linux where
 * `statx` can't be used, and has that time move at every look, as writing a file moves it, with no
 * wait for the clock. Counts the handles open to a copy's temporary file.
 */
function birthIsChange(): { open: () => number } {
  vi.stubGlobal("process", Object.create(process, { platform: { value: "linux" } }));
  const { lstatSync: look, openSync, closeSync } = fs;
  let moved = 0n;
  const held = new Set<number>();
  fs.lstatSync = ((path: NodeFs.PathLike, options?: NodeFs.StatSyncOptions) => {
    const found = look(path, options);
    if (found !== undefined && options?.bigint === true) {
      const changed = (found as NodeFs.BigIntStats).ctimeNs + (moved += 1000n);
      Object.assign(found, { ctimeNs: changed, birthtimeNs: changed });
    }
    return found;
  }) as typeof look;
  fs.openSync = (...args: Parameters<typeof openSync>) => {
    const fd = openSync(...args);
    if (TEMP.test(basename(String(args[0])))) held.add(fd);
    return fd;
  };
  fs.closeSync = (fd: number) => {
    closeSync(fd);
    held.delete(fd);
  };
  syncBuiltinESMExports();
  onTestFinished(() => {
    Object.assign(fs, { lstatSync: look, openSync, closeSync });
    syncBuiltinESMExports();
    vi.unstubAllGlobals();
  });
  return { open: () => held.size };
}

/** The copies' temporary files in `folder`. */
const temps = (folder: string) => readdirSync(folder).filter((name) => TEMP.test(name));

describe("#312: a copy where the system says a file was made when it last changed", () => {
  it("is made each time, and the next leaves one copy and nothing of its own off the list", () => {
    const changes = birthIsChange();
    const { folder, kept, theirs } = keptHome();
    expect(isCopyOf(folder, kept.name, kept.link)).toBe(true);
    const again = copyRecord(folder, MADE + DAY);
    expect(isCopyOf(folder, again.name, again.link)).toBe(true);
    expect(files(folder)).toEqual([again.name, "record.sqlite", ...theirs].sort());
    expect(links(folder)).toEqual([again.link]);
    expect(list(folder).map((entry) => entry.name)).toEqual([again.link, again.name]);
    expect(unlisted(folder)).toEqual(theirs);
    expect(changes.open()).toBe(0);
    removeExpired(folder, MADE + 365 * DAY);
    expect(list(folder)).toEqual([]);
    expect(files(folder)).toEqual(["record.sqlite", ...theirs].sort());
    theirsKept(folder, theirs);
  });

  it.each([
    "its own file can't be flushed",
    "the list that names it can't be saved",
    "a file takes its name just as it is given",
  ])(
    "that fails as %s takes back every name it gave, and never a file put in the place of one",
    (way) => {
      const changes = birthIsChange();
      const { folder, kept, theirs } = keptHome();
      const name = copyName(50, MADE + DAY + KEPT_MS);
      let failing = true;
      if (way.startsWith("its own")) diskSteps((file) => failing && TEMP.test(file));
      else if (way.startsWith("the list")) {
        diskSteps((file) => failing && namesCopy(folder, file, name));
      } else {
        const { linkSync } = fs;
        fs.linkSync = (from: NodeFs.PathLike, to: NodeFs.PathLike) => {
          linkSync(from, to);
          if (failing && basename(String(to)) === name) {
            rmSync(join(folder, name));
            writeFileSync(join(folder, name), "theirs");
          }
        };
        syncBuiltinESMExports();
        onTestFinished(() => {
          fs.linkSync = linkSync;
          syncBuiltinESMExports();
        });
      }
      const foreign = way.startsWith("a file") ? [name] : [];
      expect(() => copyRecord(folder, MADE + DAY)).toThrow(
        foreign.length > 0 ? "The copy's file is not the one made." : "EIO",
      );
      expect(changes.open()).toBe(0);
      expect(temps(folder)).toEqual([]);
      expect(isCopyOf(folder, kept.name, kept.link)).toBe(true);
      expect(links(folder)).toEqual([kept.link]);
      expect(unlisted(folder)).toEqual([...theirs, ...foreign].sort());
      failing = false;
      // A later copy, and the dates, leave the file put in its place and every other of another's.
      const again = copyRecord(folder, MADE + 2 * DAY);
      expect(files(folder)).toEqual([again.name, "record.sqlite", ...theirs, ...foreign].sort());
      removeExpired(folder, MADE + 365 * DAY);
      expect(list(folder)).toEqual([]);
      expect(files(folder)).toEqual(["record.sqlite", ...theirs, ...foreign].sort());
      theirsKept(folder, [...theirs, ...foreign]);
    },
  );

  it("lists a temporary name it can't remove with no identity, so a file put in its place is never removed", () => {
    const changes = birthIsChange();
    const { folder, theirs } = keptHome();
    const refused = refuseRemoving(TEMP);
    const copy = copyRecord(folder, MADE + DAY);
    expect(isCopyOf(folder, copy.name, copy.link)).toBe(true);
    expect(changes.open()).toBe(0);
    const [temp] = temps(folder);
    const listed = (
      JSON.parse(readFileSync(join(folder, WRITTEN_FILE), "utf8")) as {
        written: Record<string, unknown>[];
      }
    ).written.find((entry) => entry.name === temp);
    expect(listed).toMatchObject({ kind: "temp" });
    expect(listed).not.toHaveProperty("id");
    refused.stop();
    rmSync(join(folder, temp!));
    writeFileSync(join(folder, temp!), "theirs");
    copyRecord(folder, MADE + 2 * DAY);
    removeExpired(folder, MADE + 365 * DAY);
    expect(list(folder)).toEqual([]);
    expect(files(folder)).toEqual(["record.sqlite", temp!, ...theirs].sort());
    theirsKept(folder, [...theirs, temp!]);
  });
});

/**
 * A process of its own that copies the record in a home, and kills itself (SIGKILL) just after the
 * `step`th change it makes on the disk: a file made where there was none, a name given, a rename
 * or a removal. It says "killed" just before, or "done" when the copy ends first.
 */
const KILLED_COPY = `
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const [copying, home, at, step] = process.argv.slice(1);
let steps = 0;
const counted = (call) => (...args) => {
  const done = call(...args);
  if ((steps += 1) === Number(step)) {
    fs.writeSync(1, "killed\\n");
    process.kill(process.pid, "SIGKILL");
  }
  return done;
};
for (const name of ["linkSync", "renameSync", "rmSync"]) fs[name] = counted(fs[name]);
const { openSync } = fs;
const exclusive = (flags) =>
  typeof flags === "number" ? (flags & fs.constants.O_EXCL) !== 0 : String(flags).includes("x");
fs.openSync = (path, flags, ...rest) =>
  (exclusive(flags) ? counted(openSync) : openSync)(path, flags, ...rest);
syncBuiltinESMExports();
const { copyRecord } = await import(copying);
copyRecord(home, Number(at));
fs.writeSync(1, "done\\n");
`;

/** Copies the record in `folder` in a process of its own, killed after its `step`th change. */
async function killedCopy(folder: string, at: number, step: number): Promise<"killed" | "done"> {
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      KILLED_COPY,
      new URL("../src/record-copy.ts", import.meta.url).href,
      folder,
      String(at),
      String(step),
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  let said = "";
  child.stdout.on("data", (chunk: Buffer) => void (said += chunk.toString("utf8")));
  await new Promise((resolve) => child.once("close", resolve));
  expect(["killed\n", "done\n"]).toContain(said);
  return said === "done\n" ? "done" : "killed";
}

describe("#312: a copy killed on the way", () => {
  it(
    "after any change it makes on the disk, once or twice in a row, leaves the record and a whole copy, and a later copy and the dates leave nothing of its own but an empty file it never listed",
    async () => {
      /** Whether a copy in a home of its own could still be killed after its `step`th change. */
      const killedAt = async (step: number): Promise<boolean> => {
        const { folder, kept, theirs } = keptHome();
        if ((await killedCopy(folder, MADE + DAY, step)) === "done") return false;
        // And the next start's copy, killed at the same step of its own.
        await killedCopy(folder, MADE + DAY + 1, step);
        const at = `killed after step ${step}`;
        expect(recordSchema(folder), at).toBe(50);
        // The copy kept, or one a killed run made once it was whole.
        const made = [MADE + DAY, MADE + DAY + 1].map((when) => copyName(50, when + KEPT_MS));
        expect([kept.name, ...made], at).toContain(lastWhole(folder));
        const left = unlisted(folder).filter((name) => !theirs.includes(name));
        expect(
          left.filter((name) => !untracked(folder, name)),
          at,
        ).toEqual([]);
        const again = copyRecord(folder, MADE + 2 * DAY);
        expect(files(folder), at).toEqual([again.name, "record.sqlite", ...theirs, ...left].sort());
        expect(links(folder), at).toEqual([again.link]);
        expect(
          list(folder).map((entry) => entry.name),
          at,
        ).toEqual([again.link, again.name]);
        removeExpired(folder, MADE + 365 * DAY);
        expect(list(folder), at).toEqual([]);
        expect(files(folder), at).toEqual(["record.sqlite", ...theirs, ...left].sort());
        expect(links(folder), at).toEqual([]);
        theirsKept(folder, theirs);
        return true;
      };
      // Four at a time, as each step waits for two processes. Each takes the next step in order until
      // one is past the last, so none before it is left out.
      let last = 0;
      let tried = 0;
      const lanes = Array.from({ length: 4 }, async () => {
        while (await killedAt((last += 1))) tried += 1;
      });
      // A step that fails waits for the others, whose processes still use their homes.
      await Promise.allSettled(lanes);
      await Promise.all(lanes);
      expect(tried).toBeGreaterThanOrEqual(8);
    },
    // A process of its own for each step starts slower on a loaded Windows runner.
    120_000,
  );
});

/**
 * A process of its own that puts a copy back in a home, and kills itself (SIGKILL) just after the
 * `step`th thing it does there: a change on the disk, or a statement or the end of a connection. It
 * says "killed" just before; "done" or "refused" when the restore ends first. `folding` is what the
 * record's write-ahead file does: it `folds`, or stays as it is, SQLite saying `busy` or an error
 * (`throws`), also at the end of the connection, which would fold it in too.
 */
const KILLED_RESTORE = `
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { DatabaseSync } from "node:sqlite";
const [copying, home, name, link, at, step, folding] = process.argv.slice(1);
let steps = 0;
const did = () => {
  if ((steps += 1) !== Number(step)) return;
  fs.writeSync(1, "killed\\n");
  process.kill(process.pid, "SIGKILL");
};
const record = home + "/record.sqlite";
const { exec, prepare, close, location } = DatabaseSync.prototype;
const { readFileSync, writeFileSync, existsSync } = fs;
const stays = (db, sql) =>
  folding !== "folds" && sql.includes("wal_checkpoint") && fs.realpathSync(location.call(db)) === fs.realpathSync(record);
const refuse = () => {
  if (folding === "throws") throw Object.assign(new Error("disk I/O error"), { errcode: 10 });
  return { busy: 1, log: 4, checkpointed: 0 };
};
DatabaseSync.prototype.exec = function (sql) {
  if (stays(this, sql)) refuse();
  else exec.call(this, sql);
  did();
};
DatabaseSync.prototype.prepare = function (sql) {
  return stays(this, sql) ? { get: refuse } : prepare.call(this, sql);
};
DatabaseSync.prototype.close = function () {
  const as = [record, record + "-wal"].map((path) => (existsSync(path) ? readFileSync(path) : null));
  close.call(this);
  if (folding !== "folds" && as[1]?.length > 0 && existsSync(record)) {
    writeFileSync(record, as[0]);
    writeFileSync(record + "-wal", as[1]);
  }
  did();
};
for (const call of ["linkSync", "renameSync", "rmSync", "copyFileSync"]) {
  const real = fs[call];
  fs[call] = (...args) => {
    real(...args);
    did();
  };
}
syncBuiltinESMExports();
const { restoreRecord } = await import(copying);
let end = "done";
try {
  restoreRecord(home, name, 51, Number(at), () => {}, link);
} catch {
  end = "refused";
}
fs.writeSync(1, end + "\\n");
`;

/** Puts `copy` back in `folder` in a process of its own, killed after its `step`th step. */
async function killedRestore(
  folder: string,
  copy: Copy,
  step: number,
  folding: "folds" | "busy" | "throws",
): Promise<string> {
  const child = spawn(
    process.execPath,
    [
      ...["--input-type=module", "--eval", KILLED_RESTORE],
      new URL("../src/record-copy.ts", import.meta.url).href,
      ...[folder, copy.name, copy.link, String(MADE), String(step), folding],
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  let said = "";
  child.stdout.on("data", (chunk: Buffer) => void (said += chunk.toString("utf8")));
  await new Promise((resolve) => child.once("close", resolve));
  return said.trim();
}

/**
 * A home whose engine ended with its last message only in the write-ahead file. The next version
 * copied the record, migrated it to schema 51 and was killed: its record's one file is from before
 * that message still.
 */
function unfoldedHome(): { folder: string; copy: Copy } {
  const folder = home();
  const path = join(folder, "record.sqlite");
  const made = new DatabaseSync(path);
  made.exec("CREATE TABLE messages (text TEXT NOT NULL); INSERT INTO messages VALUES ('first')");
  made.close();
  const db = new DatabaseSync(path);
  db.exec("PRAGMA wal_autocheckpoint = 0; INSERT INTO messages VALUES ('last')");
  const copy = copyWith(db, folder, MADE);
  db.exec(`UPDATE meta SET value = '51' WHERE key = 'schema_version';
    INSERT INTO meta VALUES ('migrated', 'yes');`);
  const left = ["", "-wal"].map((end) => [end, readFileSync(path + end)] as const);
  // Its end folds the file in: put back as a kill leaves both.
  db.close();
  for (const [end, bytes] of left) writeFileSync(path + end, bytes);
  return { folder, copy };
}

/** The record in `folder` as the next start reads it, looked at on a second copy of its files. */
function readAside(folder: string): { schema: number; migrated: boolean; messages: unknown[] } {
  const beside = tempDir("record-read-");
  for (const end of ["", "-wal"]) {
    const from = join(folder, `record.sqlite${end}`);
    if (existsSync(from)) writeFileSync(join(beside, `record.sqlite${end}`), readFileSync(from));
  }
  const db = new DatabaseSync(join(beside, "record.sqlite"));
  try {
    return {
      schema: Number(
        db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()!.value,
      ),
      migrated: db.prepare("SELECT 1 FROM meta WHERE key = 'migrated'").get() !== undefined,
      messages: db
        .prepare("SELECT text FROM messages")
        .all()
        .map(({ text }) => text),
    };
  } finally {
    db.close();
  }
}

describe("#7351: a restore killed on the way", () => {
  const MESSAGES = ["first", "last"];
  const MIGRATED = { schema: 51, migrated: true, messages: MESSAGES };
  const BACK = { schema: 50, migrated: false, messages: MESSAGES };

  it("starts from a record whose last message is in its write-ahead file alone", () => {
    const { folder } = unfoldedHome();
    expect(readAside(folder)).toEqual(MIGRATED);
    rmSync(join(folder, "record.sqlite-wal"));
    expect(readAside(folder)).toEqual({ ...BACK, messages: ["first"] });
  });

  it.each([
    ["folds", "done"],
    ["busy", "refused"],
    ["throws", "refused"],
  ] as const)(
    "after any step, leaves the migrated record or the copy with every message, and the next one puts the copy back: its write-ahead file %s",
    async (folding, ends) => {
      const killedAt = async (step: number): Promise<boolean> => {
        const { folder, copy } = unfoldedHome();
        const said = await killedRestore(folder, copy, step, folding);
        const at = `${said} at step ${step}`;
        expect(["killed", ends], at).toContain(said);
        const found = readAside(folder);
        if (said === "done") expect(found, at).toEqual(BACK);
        else if (ends === "refused") {
          // Nothing moved: no second name for the record, and the copy as it was.
          expect(found, at).toEqual(MIGRATED);
          const names = files(folder).filter((name) => !/^record\.sqlite-(?:wal|shm)$/.test(name));
          expect(names, at).toEqual([copy.name, "record.sqlite"]);
          expect(isCopyOf(folder, copy.name, copy.link), at).toBe(true);
        } else expect([MIGRATED, BACK], at).toContainEqual(found);
        if (found.schema === 51)
          restoreRecord(folder, copy.name, 51, MADE + DAY, () => {}, copy.link);
        expect(readAside(folder), at).toEqual(BACK);
        return said === "killed";
      };
      let last = 0;
      let tried = 0;
      const lanes = Array.from({ length: 4 }, async () => {
        while (await killedAt((last += 1))) tried += 1;
      });
      await Promise.allSettled(lanes);
      await Promise.all(lanes);
      expect(tried).toBeGreaterThanOrEqual(ends === "done" ? 12 : 3);
    },
    120_000,
  );
});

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

  it("#6447: after the open mark an unfinished switch still protects the record set aside", async () => {
    const folder = home();
    const clock = manualClock();
    clock.jump(10 * DAY);
    const { copy, aside } = copyAndAside(folder, 3 * DAY - KEPT_MS, 3 * DAY - KEPT_MS);
    writeFileSync(join(folder, SWITCH_FILE), "{}");
    await engineIn(folder, clock);
    expect(files(folder)).not.toContain(copy);
    expect(links(folder)).toEqual([]);
    expect(files(folder)).toContain(aside);
    clock.advance(EXPIRED_LOOK_MS);
    expect(files(folder)).toContain(aside);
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
