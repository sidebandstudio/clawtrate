// The record of the skills bots share: what `library.*` keeps, refuses and cleans, and that none of
// it writes in a bot's folder: `library-copies.test.ts` has what does.
import { chmodSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createBot } from "../src/bots/index.ts";
import type * as Files from "../src/bots/files.ts";
import { SKILL_NAME_REFUSED } from "../src/bots/skill-edits.ts";
import type { Caller } from "../src/devices/devices.ts";
import {
  inShort,
  LIBRARY_COPY_DISK_FULL,
  LIBRARY_COPY_TAKEN,
  libraryCopyBlocked,
  libraryCopyUnchecked,
  libraryOwnUnchecked,
  libraryOwnWaits,
} from "../src/library/copies.ts";
import {
  createLibrary,
  LIBRARY_BOT_ELSEWHERE,
  LIBRARY_CLEAN_EVERY_MS,
  LIBRARY_CONTROL_CHARACTER,
  LIBRARY_DISK_FULL,
  LIBRARY_MAIN_TOO_LARGE,
  LIBRARY_SKILL_TOO_LARGE,
  LIBRARY_UNREADABLE,
  libraryOwnSkill,
} from "../src/library/library.ts";
import {
  LIBRARY_BYTES_MAX,
  LIBRARY_FULL,
  LIBRARY_KEEP_MS,
  LIBRARY_NO_ROOM,
  LIBRARY_SKILLS_MAX,
  LIBRARY_STALE,
  LIBRARY_TEXT_GONE,
  libraryNameBack,
  libraryNameTaken,
  SKILL_DELETED,
} from "../src/library/rows.ts";
import { openForStart } from "../src/record-switch.ts";
import { LIBRARY_MIGRATION, migrateTo, openDatabase, RecordTooNewError } from "../src/schema.ts";
import { PROJECTORS } from "../src/state.ts";
import { createFileStore, type FileStore } from "../src/tools/files.ts";
import type { StoredEvent } from "../src/types.ts";
import { ENGINE_PROTOCOL, type Scope } from "../src/wire/frames.ts";
import { callScope, readScope } from "../src/wire/scopes.ts";
import { addDevice, addPerson, testRecord } from "./helpers.ts";
import { connect, owner, SECRET, serve, type Peer } from "./socket.ts";

/** A file the next steady read of a skill's file finds changed, and a folder that can't be opened. */
const reading = vi.hoisted(() => ({
  changes: undefined as string | undefined,
  shut: undefined as string | undefined,
}));
vi.mock("../src/bots/files.ts", async (original) => {
  const real = await original<typeof Files>();
  const readSteadyBytes: typeof real.readSteadyBytes = (folders, name, max) => {
    if (name === reading.changes) throw new real.BotError("changed", "changed", name);
    return real.readSteadyBytes(folders, name, max);
  };
  const walk: typeof real.walk = (...args) => {
    if (args[1].join("/") === reading.shut)
      throw Object.assign(new Error("Not allowed."), { code: "EACCES" });
    return real.walk(...args);
  };
  return { ...real, readSteadyBytes, walk };
});

const OWNER: Caller = { deviceId: undefined, host: "", from: { allowed: "owner", owner: true } };
const DAY = 24 * 60 * 60 * 1000;
const SKILL = "---\nname: tide\ndescription: Reads the tide table.\n---\n\nRead it.\n";

type Answer = { value: unknown } | { refused: string };
const valueOf = <T = Record<string, unknown>>(answer: Answer): T => {
  if ("refused" in answer) throw new Error(`refused: ${answer.refused}`);
  return answer.value as T;
};

/** Every file under `folder`, by path, each with its size. */
function listing(folder: string): Record<string, number> {
  const seen: Record<string, number> = {};
  const visit = (path: string, below: string) => {
    for (const name of readdirSync(path)) {
      const at = join(path, name);
      const stat = statSync(at);
      if (stat.isDirectory()) visit(at, `${below}${name}/`);
      else seen[`${below}${name}`] = stat.size;
    }
  };
  visit(folder, "");
  return seen;
}

/** A record with bots `bot-1`, whose folder is made, and `bot-2`, and a library over it. */
function setUp(wrap: (store: FileStore) => FileStore = (store) => store) {
  const home = tempDir("library-");
  const path = join(home, "record.sqlite");
  const record = testRecord(path);
  const db = new DatabaseSync(path);
  onTestFinished(() => {
    if (db.isOpen) db.close();
  });
  db.exec(`INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
    VALUES ('bot-2', 'Two', 'null', 'codex', 'full', 0, 'ready')`);
  const botsRoot = join(home, "bots");
  mkdirSync(botsRoot);
  createBot(botsRoot, { id: "bot-1", name: "Bot", agent: "codex", at: 0 });
  const folder = join(botsRoot, "bot-1");
  const put = (file: string, content: string | Uint8Array, mode = 0o644) => {
    mkdirSync(join(folder, file, ".."), { recursive: true });
    writeFileSync(join(folder, file), content);
    chmodSync(join(folder, file), mode);
  };
  const clock = { now: 1_000_000 };
  const store = wrap(createFileStore(home, { under: "library" }));
  const library = createLibrary({ record, botsRoot, store, now: () => clock.now });
  onTestFinished(() => library.close());
  const call = (kind: string, payload: Record<string, unknown>, caller: Caller = OWNER) =>
    library.callers[kind]!(payload, undefined, caller);
  const read = (
    kind: "library.skill" | "library.files" | "library.history",
    payload: Record<string, unknown>,
    caller: Caller = OWNER,
  ) => library.readers[kind](payload, undefined, caller);
  /** The list, shared or deleted. */
  const listed = (payload: Record<string, unknown> = {}, caller: Caller = OWNER) =>
    library.readers["library.skills"](payload, undefined, caller);
  const list = async (payload: Record<string, unknown> = {}) =>
    valueOf<{ skills: Record<string, unknown>[] }>(await listed(payload)).skills;
  const share = (name: string, botIds: string[] = ["bot-1"], text = "Do it.\n") =>
    valueOf<{ skillId: string; versionId: string }>(
      call("library.share", { name, description: `About ${name}.`, text, botIds }),
    );
  return {
    home,
    path,
    db,
    record,
    botsRoot,
    folder,
    put,
    clock,
    library,
    call,
    read,
    listed,
    list,
    share,
  };
}

describe("shared skills", () => {
  it("#4321: one call shares a bot's own skill, every file and its run mark, and switches it on for the bots named", () => {
    const { folder, put, call, read, db } = setUp();
    put("skills/tide/SKILL.md", SKILL);
    put("skills/tide/check.py", "print(1)\n", 0o755);
    put("skills/tide/data/table.txt", "high 06:00\n");
    const before = listing(folder);

    const { skillId, versionId } = valueOf<{ skillId: string; versionId: string }>(
      call("library.share", { botId: "bot-1", name: "tide", botIds: ["bot-2"] }),
    );
    const shared = valueOf(read("library.skill", { skillId }));
    expect(shared).toMatchObject({ name: "tide", versionId, current: true, deleted: false });
    expect(shared.on).toEqual(["bot-1", "bot-2"]);
    expect(shared.text).toBe(SKILL);
    expect(shared.files).toEqual([
      { path: "SKILL.md", size: SKILL.length, executable: false },
      { path: "check.py", size: 9, executable: true },
      { path: "data/table.txt", size: 11, executable: false },
    ]);
    // Nothing reaches a bot's folder: the one it came from is as it was.
    expect(listing(folder)).toEqual(before);
    // It holds that version already, and says so.
    expect(db.prepare("SELECT bot_id, version_id FROM library_copies").all()).toEqual([
      { bot_id: "bot-1", version_id: versionId },
    ]);
    const { entries } = valueOf<{ entries: Record<string, unknown>[] }>(
      read("library.history", { skillId }),
    );
    expect(entries).toEqual([
      expect.objectContaining({ change: "on", botId: "bot-2", owner: true, allowed: "owner" }),
      expect.objectContaining({ change: "on", botId: "bot-1", owner: true, allowed: "owner" }),
      expect.objectContaining({ change: "shared", fromBotId: "bot-1", textKept: true }),
    ]);
  });

  it("#4321: a skill written for the library is shared and switched on in the same call", async () => {
    const { share, list } = setUp();
    const { skillId } = share("notes", ["bot-1", "bot-2"]);
    const skills = await list();
    expect(skills).toEqual([
      expect.objectContaining({ id: skillId, name: "notes", description: "About notes." }),
    ]);
    expect(skills[0]!.on).toEqual(["bot-1", "bot-2"]);
  });

  it("#4321: an edit makes a new version, and a second edit from the same version is refused", () => {
    const { share, call, read } = setUp();
    const { skillId, versionId } = share("notes");
    const first = valueOf<{ versionId: string }>(
      call("library.edit", { skillId, versionId, text: "First.\n" }),
    );
    expect(call("library.edit", { skillId, versionId, text: "Second.\n" })).toEqual({
      refused: LIBRARY_STALE,
    });
    const now = valueOf(read("library.skill", { skillId }));
    expect(now).toMatchObject({ versionId: first.versionId, text: "First.\n" });
    // The version before keeps its text.
    expect(valueOf(read("library.skill", { skillId, versionId }))).toMatchObject({
      current: false,
      text: expect.stringContaining("Do it."),
    });
  });

  it("#4321: a name another skill has in any case is refused, and a rename sets SKILL.md's name", () => {
    const { share, call, read } = setUp();
    const { skillId, versionId } = share("tide");
    expect(call("library.share", { name: "Tide", description: "x", text: "x" })).toEqual({
      refused: libraryNameTaken("Tide"),
    });
    expect(call("library.share", { name: "../tide", description: "x", text: "x" })).toEqual({
      refused: SKILL_NAME_REFUSED,
    });
    const { skillId: other } = share("notes");
    const { versionId: notes } = valueOf<{ versionId: string }>(
      read("library.skill", { skillId: other }),
    );
    expect(call("library.rename", { skillId: other, versionId: notes, name: "TIDE" })).toEqual({
      refused: libraryNameTaken("TIDE"),
    });
    valueOf(call("library.rename", { skillId, versionId, name: "tides" }));
    expect(valueOf(read("library.skill", { skillId }))).toMatchObject({
      name: "tides",
      text: expect.stringMatching(/^---\nname: tides\n/),
    });
  });

  it("#4321: switching a skill off for one bot leaves it on for the other, each switch kept with who and when", () => {
    const { share, call, read, clock } = setUp();
    const { skillId } = share("notes", ["bot-1", "bot-2"]);
    clock.now += 5;
    const manager: Caller = { ...OWNER, from: { allowed: "manage", owner: false } };
    valueOf(call("library.switch", { skillId, botId: "bot-1", on: false }, manager));
    expect(valueOf(read("library.skill", { skillId })).on).toEqual(["bot-2"]);
    const { entries } = valueOf<{ entries: Record<string, unknown>[] }>(
      read("library.history", { skillId }),
    );
    expect(entries[0]).toEqual({
      sequence: 4,
      change: "off",
      botId: "bot-1",
      allowed: "manage",
      at: clock.now,
    });
  });

  it("#4321: a bot on another computer or one not ready can't be switched on", () => {
    const { share, call, db } = setUp();
    const { skillId } = share("notes", []);
    db.exec("UPDATE bots SET works_on = 'machine-1' WHERE id = 'bot-2'");
    expect(call("library.switch", { skillId, botId: "bot-2", on: true })).toEqual({
      refused: LIBRARY_BOT_ELSEWHERE,
    });
    expect(call("library.switch", { skillId, botId: "bot-9", on: true })).toEqual({
      refused: "No such bot.",
    });
  });

  it("#4321: delete takes a skill off every bot into a list of its own, and restore brings it back with its switches", async () => {
    const { share, call, list } = setUp();
    const { skillId } = share("notes", ["bot-1", "bot-2"]);
    valueOf(call("library.delete", { skillId }));
    const listed = (deleted: boolean) => list({ deleted });
    expect(await listed(false)).toEqual([]);
    expect(await listed(true)).toEqual([
      expect.objectContaining({ id: skillId, on: [], wasOn: ["bot-1", "bot-2"] }),
    ]);
    expect(call("library.switch", { skillId, botId: "bot-1", on: true })).toEqual({
      refused: SKILL_DELETED,
    });
    // Its name is free while it is deleted; bringing it back then waits for that one to go.
    const { skillId: other } = share("notes");
    expect(call("library.restore", { skillId })).toEqual({ refused: libraryNameBack("notes") });
    valueOf(call("library.delete", { skillId: other }));
    valueOf(call("library.restore", { skillId }));
    expect(await listed(false)).toEqual([
      expect.objectContaining({ id: skillId, on: ["bot-1", "bot-2"] }),
    ]);
  });

  it("#4321: a skill past 100 files or 8 MB is refused in words, and so is the 201st skill", () => {
    const { put, call, share } = setUp();
    put("skills/many/SKILL.md", SKILL);
    for (let n = 1; n <= 100; n++) put(`skills/many/f${n}.txt`, "x");
    expect(call("library.share", { botId: "bot-1", name: "many" })).toEqual({
      refused: LIBRARY_SKILL_TOO_LARGE,
    });
    put("skills/large/SKILL.md", SKILL);
    put("skills/large/big.bin", new Uint8Array(8 * 1024 * 1024));
    expect(call("library.share", { botId: "bot-1", name: "large" })).toEqual({
      refused: LIBRARY_SKILL_TOO_LARGE,
    });
    for (let n = 1; n <= LIBRARY_SKILLS_MAX; n++) share(`s${n}`, []);
    expect(call("library.share", { name: "one-more", description: "x", text: "x" })).toEqual({
      refused: LIBRARY_FULL,
    });
  });

  it("#4321: a SKILL.md past 1 MB is refused in words of its own, shared from a bot or edited", () => {
    const { put, call, share, home } = setUp();
    put("skills/long/SKILL.md", SKILL + "x".repeat(1024 * 1024));
    expect(call("library.share", { botId: "bot-1", name: "long" })).toEqual({
      refused: LIBRARY_MAIN_TOO_LARGE,
    });
    expect(existsSync(join(home, "library"))).toBe(false);
    const { skillId, versionId } = share("notes");
    const text = "x".repeat(1024 * 1024 + 1);
    expect(call("library.edit", { skillId, versionId, text })).toEqual({
      refused: LIBRARY_MAIN_TOO_LARGE,
    });
  });

  it("#4321: a bot's skill with a control character in it can be shared and renamed; what a person writes has none", () => {
    const { put, call, read } = setUp();
    put("skills/tide/SKILL.md", `${SKILL}\u0007`);
    const { skillId, versionId } = valueOf<{ skillId: string; versionId: string }>(
      call("library.share", { botId: "bot-1", name: "tide" }),
    );
    const next = valueOf<{ versionId: string }>(
      call("library.rename", { skillId, versionId, name: "tides" }),
    );
    expect(valueOf(read("library.skill", { skillId })).text).toBe(
      `${SKILL.replace("name: tide", "name: tides")}\u0007`,
    );
    const { versionId: now } = next;
    expect(call("library.edit", { skillId, versionId: now, text: "a\u0007" })).toEqual({
      refused: LIBRARY_CONTROL_CHARACTER,
    });
  });

  it("#4321: a cleaning that fails stops neither the start, a change nor the next hour", () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    let swept = 0;
    const { record, botsRoot, home, share } = setUp((store) => ({
      ...store,
      sweep() {
        swept++;
        throw new Error("busy");
      },
    }));
    expect(share("notes").skillId).toBeTypeOf("string");
    expect(swept).toBe(2);
    let cleaned = 0;
    const rows = record.libraryRows();
    const busy = Object.create(record, {
      isOpen: { get: () => record.isOpen },
      libraryRows: {
        value: () => ({
          ...rows,
          clean() {
            cleaned++;
            throw new Error("busy");
          },
        }),
      },
    }) as typeof record;
    const store = createFileStore(home, { under: "library" });
    const library = createLibrary({ record: busy, botsRoot, store, now: () => 0 });
    onTestFinished(() => library.close());
    expect(cleaned).toBe(1);
    vi.advanceTimersByTime(LIBRARY_CLEAN_EVERY_MS);
    expect(cleaned).toBe(2);
  });

  it("#4321: the text of a version nothing uses goes 30 days on, a deleted skill's too; name, who and when stay", async () => {
    const { share, call, read, clock, library, home, list } = setUp();
    const { skillId, versionId } = share("notes", [], "Old.\n");
    clock.now += DAY;
    valueOf(call("library.edit", { skillId, versionId, text: "New.\n" }));
    const old = () => valueOf(read("library.skill", { skillId, versionId }));
    const before = readdirSync(join(home, "library")).length;
    clock.now += LIBRARY_KEEP_MS - 1;
    library.clean();
    expect(old().text).toContain("Old.");
    clock.now += 1;
    library.clean();
    expect(old()).toMatchObject({ name: "notes", files: [], text: null });
    expect(readdirSync(join(home, "library"))).toHaveLength(before - 1);
    const kept = valueOf<{ entries: Record<string, unknown>[] }>(
      read("library.history", { skillId }),
    );
    expect(kept.entries.at(-1)).toMatchObject({ change: "made", textKept: false, owner: true });

    // Deleted, its text goes 30 days on, and it can't be brought back; its name stays listed.
    valueOf(call("library.delete", { skillId }));
    clock.now += LIBRARY_KEEP_MS;
    library.clean();
    expect(call("library.restore", { skillId })).toEqual({ refused: LIBRARY_TEXT_GONE });
    expect(await list({ deleted: true })).toEqual([
      expect.objectContaining({ name: "notes", files: [] }),
    ]);
    expect(readdirSync(join(home, "library"))).toEqual([]);
  });

  it("#4321: a version still in a bot's folder keeps its text past 30 days", () => {
    const { put, call, read, clock, library } = setUp();
    put("skills/tide/SKILL.md", SKILL);
    const { skillId, versionId } = valueOf<{ skillId: string; versionId: string }>(
      call("library.share", { botId: "bot-1", name: "tide" }),
    );
    valueOf(call("library.edit", { skillId, versionId, text: "New.\n" }));
    clock.now += 2 * LIBRARY_KEEP_MS;
    library.clean();
    expect(valueOf(read("library.skill", { skillId, versionId })).text).toBe(SKILL);
  });

  it("#4321: at 1 GB the oldest unused text goes first, and a skill that still doesn't fit isn't shared", async () => {
    const { share, call, read, db, clock, list } = setUp();
    const { skillId: a, versionId: a1 } = share("a", [], "A one.\n");
    const { skillId: b, versionId: b1 } = share("b", [], "B one.\n");
    const a2 = valueOf<{ versionId: string }>(
      call("library.edit", { skillId: a, versionId: a1, text: "A two.\n" }),
    ).versionId;
    clock.now += 1;
    valueOf(call("library.edit", { skillId: b, versionId: b1, text: "B two.\n" }));
    // The old versions stand for most of the 1 GB, the older one for most of it.
    const big = (version: string, size: number, hash: string) =>
      db
        .prepare("UPDATE library_files SET size = ?, hash = ? WHERE version_id = ?")
        .run(size, hash, version);
    big(a1, LIBRARY_BYTES_MAX / 2, "a".repeat(64));
    big(b1, LIBRARY_BYTES_MAX / 2 - 20, "b".repeat(64));
    share("c", [], "C.\n");
    const kept = (skillId: string, versionId: string) =>
      (valueOf(read("library.skill", { skillId, versionId })).files as unknown[]).length > 0;
    expect(kept(a, a1)).toBe(false);
    expect(kept(b, b1)).toBe(true);
    // Only what is current is left once that goes too, and a skill past that isn't shared.
    big(a2, LIBRARY_BYTES_MAX - 10, "c".repeat(64));
    expect(call("library.share", { name: "d", description: "x", text: "D.\n" })).toEqual({
      refused: LIBRARY_NO_ROOM,
    });
    // What was cleaned for it stays, as the refused share does not.
    expect(kept(b, b1)).toBe(true);
    expect(await list()).toHaveLength(3);
  });

  it("#4321: a bot whose id is used again gets none of the earlier bot's switches or history", () => {
    const { put, call, read, db } = setUp();
    put("skills/tide/SKILL.md", SKILL);
    const { skillId } = valueOf<{ skillId: string }>(
      call("library.share", { botId: "bot-1", name: "tide", botIds: ["bot-2"] }),
    );
    const event = { kind: "bot.purged", payload: { botId: "bot-1" }, occurredAt: 5 };
    db.exec("BEGIN");
    PROJECTORS["bot.purged"]!(db, event as unknown as StoredEvent, {});
    db.exec("COMMIT");
    db.exec(`INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
      VALUES ('bot-1', 'New', 'null', 'codex', 'full', 9, 'ready')`);
    expect(valueOf(read("library.skill", { skillId })).on).toEqual(["bot-2"]);
    const { entries } = valueOf<{ entries: Record<string, unknown>[] }>(
      read("library.history", { skillId }),
    );
    expect(entries.map((entry) => entry.botId ?? entry.fromBotId ?? null)).toEqual([
      "bot-2",
      null,
      null,
    ]);
    expect(db.prepare("SELECT * FROM library_copies").all()).toEqual([]);
  });

  it("#4321: a crash between the bytes and the record leaves nothing to see, and the next cleaning takes the bytes", async () => {
    const { home, record, botsRoot, list } = setUp();
    // What a share stopped after its bytes left: one stored file, one half written.
    mkdirSync(join(home, "library"));
    writeFileSync(join(home, "library", "f".repeat(64)), "left\n");
    writeFileSync(join(home, "library", `.${"e".repeat(64)}.tmp`), "half");
    expect(await list()).toEqual([]);
    const next = createLibrary({
      record,
      botsRoot,
      store: createFileStore(home, { under: "library" }),
      now: () => 1,
    });
    next.close();
    expect(readdirSync(join(home, "library"))).toEqual([]);
  });

  it("#4321: a cleaning while a share or an edit stores its bytes leaves them, and the change is kept whole", () => {
    const ref: { clean?: () => void } = {};
    const { put, call, read, library, home } = setUp((store) => ({
      ...store,
      hold(bytes) {
        const hash = store.hold(bytes);
        ref.clean?.();
        return hash;
      },
    }));
    ref.clean = () => library.clean();
    // The second file's bytes are stored after the first's: a cleaning then leaves the first.
    put("skills/tide/SKILL.md", SKILL);
    put("skills/tide/check.py", "print(1)\n", 0o755);
    const { skillId, versionId } = valueOf<{ skillId: string; versionId: string }>(
      call("library.share", { botId: "bot-1", name: "tide" }),
    );
    expect(valueOf(read("library.skill", { skillId })).text).toBe(SKILL);
    const { versionId: next } = valueOf<{ versionId: string }>(
      call("library.edit", { skillId, versionId, text: "Edited.\n" }),
    );
    expect(valueOf(read("library.skill", { skillId }))).toMatchObject({
      versionId: next,
      text: "Edited.\n",
    });
    expect(readdirSync(join(home, "library"))).toHaveLength(3);
  });

  it("#4321: a full disk refuses the change in words and records nothing", async () => {
    const full = { on: false };
    const { share, call, read, list } = setUp((store) => ({
      ...store,
      hold(bytes) {
        if (full.on) throw Object.assign(new Error("no space"), { code: "ENOSPC" });
        return store.hold(bytes);
      },
    }));
    const { skillId, versionId } = share("notes");
    full.on = true;
    expect(call("library.edit", { skillId, versionId, text: "Edited.\n" })).toEqual({
      refused: LIBRARY_DISK_FULL,
    });
    expect(call("library.share", { name: "more", description: "x", text: "x" })).toEqual({
      refused: LIBRARY_DISK_FULL,
    });
    expect(valueOf(read("library.skill", { skillId })).versionId).toBe(versionId);
    expect(await list()).toHaveLength(1);
  });

  it("#4321: a file that changed as it was read refuses the share, and nothing is kept", async () => {
    const { put, call, home, list } = setUp();
    put("skills/tide/SKILL.md", SKILL);
    put("skills/tide/check.py", "print(1)\n");
    reading.changes = "check.py";
    onTestFinished(() => (reading.changes = undefined));
    expect(call("library.share", { botId: "bot-1", name: "tide" })).toEqual({
      refused: LIBRARY_UNREADABLE,
    });
    expect(await list()).toEqual([]);
    expect(existsSync(join(home, "library"))).toBe(false);
  });

  it("#3617: a deleted skill, its text and its history are for whoever may bring it back, one still there for whoever may read it", async () => {
    const { share, call, read, listed } = setUp();
    const { skillId } = share("notes");
    const manager: Caller = { ...OWNER, from: { allowed: "manage", owner: false } };
    const operates: Caller = { ...OWNER, from: { allowed: "operate", owner: false } };
    const reads: Caller = { deviceId: "device-1", host: "" };
    const changes = (caller: Caller) =>
      valueOf<{ entries: { change: string }[] }>(
        read("library.history", { skillId }, caller),
      ).entries.map(({ change }) => change);
    const asked = [
      ["library.history", { skillId }],
      ["library.skill", { skillId }],
      ["library.files", { skillId }],
    ] as const;
    for (const caller of [operates, reads]) {
      expect(changes(caller)).toContain("made");
      expect(read("library.skill", { skillId }, caller)).toHaveProperty("value.name", "notes");
      expect(await listed({}, caller)).toHaveProperty("value.skills.length", 1);
    }

    valueOf(call("library.delete", { skillId }));
    for (const [kind, payload] of asked) {
      for (const caller of [operates, reads])
        expect(read(kind, payload, caller), kind).toEqual({ refused: "not allowed" });
      for (const caller of [manager, OWNER])
        expect(read(kind, payload, caller), kind).toHaveProperty("value");
    }
    for (const caller of [operates, reads])
      expect(await listed({ deleted: true }, caller)).toEqual({ value: { skills: [] } });
    for (const caller of [manager, OWNER])
      expect(await listed({ deleted: true }, caller)).toHaveProperty("value.skills.length", 1);
    expect(await listed({}, operates)).toEqual({ value: { skills: [] } });

    valueOf(call("library.restore", { skillId }));
    expect(changes(operates)).toContain("deleted");
  });

  it("#4321: the library's calls need what changing a bot's own skill needs, and its reads what reading one needs", async () => {
    for (const kind of ["share", "edit", "rename", "switch", "delete", "restore", "undo"]) {
      expect(callScope(`library.${kind}`)).toBe(callScope("bot.skill.add"));
    }
    for (const kind of ["skills", "skill", "history", "own"]) {
      expect(readScope(`library.${kind}`)).toBe(readScope("bot.skill"));
    }
    // Who asks is the connection's, whatever the payload says.
    const { record, library } = setUp();
    const server = await serve(record, { readers: library.readers, callers: library.callers });
    const peer = await owner(server.port);
    const payload = { name: "notes", description: "x", text: "x", from: { allowed: "operate" } };
    peer.send({ t: "call", id: "share", kind: "library.share", payload });
    const shared = (await peer.next()) as { value: { skillId: string } };
    peer.send({ t: "read", id: "history", kind: "library.history", payload: shared.value });
    expect(await peer.next()).toMatchObject({
      ok: true,
      value: { entries: [{ change: "made", owner: true, allowed: "owner" }] },
    });
  });

  /** A shared skill, one of a bot's own, and what a device that says hello gets of each. */
  const filesAskedBy = () => {
    const at = setUp();
    const { skillId, versionId } = at.share("notes");
    at.put("skills/tide/SKILL.md", SKILL);
    at.put("skills/tide/check.py", "print(1)\n");
    const ask = async (peer: Peer, kind: string, payload: Record<string, unknown> = {}) => {
      peer.send({ t: "read", id: "asked", kind, payload });
      for (;;) {
        const frame = await peer.next();
        if (frame.t === "answer") return frame;
      }
    };
    const hello = async (port: number, how: Record<string, unknown>) => {
      const peer = await connect(port);
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, ...how });
      const { t, scopes } = await peer.next();
      expect(t).toBe("welcome");
      return { peer, scopes };
    };
    const notes = [{ path: "SKILL.md", text: expect.stringContaining("Do it.") }];
    const tide = [
      { path: "SKILL.md", text: SKILL },
      { path: "check.py", text: "print(1)\n" },
    ];
    /** What it is answered for the shared skill, a version of it and the bot's own. */
    const files = async (peer: Peer) => [
      await ask(peer, "library.files", { skillId }),
      await ask(peer, "library.files", { skillId, versionId }),
      await ask(peer, "library.files", { botId: "bot-1", name: "tide" }),
    ];
    const given = [notes, notes, tide].map((each) => ({ ok: true, value: { files: each } }));
    const start = () =>
      serve(at.record, { readers: at.library.readers, callers: at.library.callers });
    return { ...at, skillId, ask, hello, files, given, start };
  };
  const EVERY: Scope[] = ["read", "operate", "manage"];

  it("#2112: a skill's files are for a device that may open a bot's files: one paired now and one paired before get them", async () => {
    expect(readScope("library.files")).toBe(readScope("bot.workspace.file"));
    const { record, db, hello, files, given, start } = filesAskedBy();
    // The rights every engine has written for a device that gave a code, a phone or a computer.
    const before = addDevice(record, db, null, EVERY);
    const { port } = await start();
    const made = await (await owner(port)).call("device.code.create");
    const { code } = made.value as { code: string };
    const phone = await hello(port, { pair: { code, name: "Phone" } });
    const earlier = await hello(port, { credential: before });
    for (const { peer, scopes } of [phone, earlier]) {
      expect(scopes).toEqual(EVERY);
      expect(await files(peer)).toMatchObject(given);
    }
  });

  it("#2112: in a team a Member, a Manager and a device nobody marked yet get a skill's files", async () => {
    const { record, db, hello, files, given, start } = filesAskedBy();
    addPerson(db, "sam", "member");
    addPerson(db, "max", "manager");
    const devices = [
      { token: addDevice(record, db, "sam", EVERY), has: ["read", "operate"] },
      { token: addDevice(record, db, "max", EVERY), has: EVERY },
      { token: addDevice(record, db, null, EVERY), has: EVERY },
    ];
    const { port } = await start();
    for (const { token, has } of devices) {
      const { peer, scopes } = await hello(port, { credential: token });
      expect(scopes).toEqual(has);
      expect(await files(peer)).toMatchObject(given);
    }
  });

  it("#2112: in a team a Member is told that a shared skill isn't up to date for a bot", async () => {
    const { record, db, ask, hello, library, start } = filesAskedBy();
    addPerson(db, "sam", "member");
    addPerson(db, "max", "manager");
    const [sam, max] = ["sam", "max"].map((person) => addDevice(record, db, person, EVERY));
    onTestFinished(() => void (reading.shut = undefined));
    reading.shut = ".agents/skills";
    await library.copies.place("bot-1", "turn-1", false);
    reading.shut = undefined;
    const { port } = await start();
    const told = async (credential: string) => {
      const { peer } = await hello(port, { credential });
      const { value } = await ask(peer, "library.skills");
      return (value as { skills: { bots: { left?: string }[] }[] }).skills[0]!.bots[0]!.left;
    };
    expect(await told(max!)).toBe(libraryCopyUnchecked(".agents/skills"));
    expect(await told(sam!)).toBe("This skill isn't up to date for this bot.");
  });

  it("#2112: each reason a shared skill waits has a short form", () => {
    const own = "The bot's own skill is still in its archive.";
    expect(inShort(libraryOwnWaits("skills/tide"))).toBe(own);
    expect(inShort(libraryOwnUnchecked("skills"))).toBe(own);
    expect(inShort(libraryCopyUnchecked("skills"))).toBe(
      "This skill isn't up to date for this bot.",
    );
    expect(inShort(libraryCopyBlocked("skills/tide"))).toBe("This skill couldn't be removed.");
    expect(inShort(LIBRARY_COPY_DISK_FULL)).toBe(LIBRARY_COPY_DISK_FULL);
    expect(inShort(LIBRARY_COPY_TAKEN)).toBe("This bot has its own skill with this name.");
  });

  it("#2112: a device that may only read is told it isn't allowed a skill's files, and still reads the list and a skill's text", async () => {
    const { record, db, skillId, ask, hello, files, start } = filesAskedBy();
    const token = addDevice(record, db, null, ["read"]);
    const { port } = await start();
    const { peer, scopes } = await hello(port, { credential: token });
    expect(scopes).toEqual(["read"]);
    const refused = { ok: false, reason: "not allowed" };
    expect(await files(peer)).toMatchObject([refused, refused, refused]);
    expect(await ask(peer, "library.skills")).toMatchObject({ ok: true });
    expect(await ask(peer, "library.own")).toMatchObject({ ok: true });
    expect(await ask(peer, "library.history", { skillId })).toMatchObject({ ok: true });
    expect(await ask(peer, "library.skill", { skillId })).toMatchObject({
      ok: true,
      value: { text: expect.stringContaining("Do it.") },
    });
  });

  it("#2112: another computer bots work on is given no skill: its session is for work alone", async () => {
    const { record, db, skillId, ask, hello, files, start } = filesAskedBy();
    const token = addDevice(record, db, null, ["work"]);
    const { port } = await start();
    const { peer, scopes } = await hello(port, { credential: token });
    expect(scopes).toEqual(["work"]);
    const refused = { ok: false, reason: "not allowed" };
    expect(await files(peer)).toMatchObject([refused, refused, refused]);
    for (const kind of ["library.skills", "library.own", "library.skill", "library.history"])
      expect(await ask(peer, kind, { skillId }), kind).toMatchObject(refused);
  });

  it("#4321: an engine says it has the library, and a refusal over a bot's own skill reaches the app with the bot", async () => {
    const { record, library, put } = setUp();
    put("skills/notes/SKILL.md", SKILL);
    const hello = { t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET };
    const bare = await connect((await serve(record)).port);
    bare.send(hello);
    expect((await bare.next()).library).toBeUndefined();
    const server = await serve(record, { readers: library.readers, callers: library.callers });
    const peer = await connect(server.port);
    peer.send(hello);
    expect(await peer.next()).toMatchObject({ library: true, libraryOwn: true });
    const payload = { name: "notes", description: "x", text: "x", botIds: ["bot-1"] };
    peer.send({ t: "call", id: "share", kind: "library.share", payload });
    expect(await peer.next()).toEqual({
      ...{ t: "answer", id: "share", ok: false, kind: "own-skill", botIds: ["bot-1"] },
      reason: libraryOwnSkill(["Bot"], "notes"),
    });
    peer.send({ t: "read", id: "own", kind: "library.own", payload: {} });
    expect(await peer.next()).toMatchObject({ ok: true, value: { skills: [{ name: "notes" }] } });
  });
});

describe("the shared skills' migration", () => {
  it("#4321: a record from before gains the shared skills' tables and keeps its rows", () => {
    const path = join(tempDir("library-migration-"), "record.sqlite");
    const old = new DatabaseSync(path);
    migrateTo(old, LIBRARY_MIGRATION - 1);
    old.exec(`INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
      VALUES ('bot-1', 'Bot', 'null', 'codex', 'full', 0, 'ready')`);
    const before = old.prepare("SELECT * FROM bots").all();
    old.close();
    const db = openDatabase(path);
    onTestFinished(() => db.close());
    // Later migrations add columns of their own to the row.
    expect(db.prepare("SELECT * FROM bots").all()).toEqual(
      before.map((row) => expect.objectContaining(row)),
    );
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'library_%'")
      .all()
      .map((row) => row.name);
    expect(tables.sort()).toEqual([
      "library_copies",
      "library_files",
      "library_skills",
      "library_switches",
      "library_versions",
    ]);
  });

  it("#4321: an engine from before refuses a record with shared skills and leaves it as it was", () => {
    const { home, share, record, db } = setUp();
    share("notes");
    db.close();
    record.close();
    const rows = () => {
      const db = new DatabaseSync(join(home, "record.sqlite"));
      try {
        return db.prepare("SELECT * FROM library_versions").all();
      } finally {
        db.close();
      }
    };
    const kept = rows();
    expect(() =>
      openForStart(home, { version: "1.0.0", now: 1, reads: LIBRARY_MIGRATION - 1 }),
    ).toThrow(RecordTooNewError);
    expect(rows()).toEqual(kept);
  });
});
