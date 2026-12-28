import { reviewOf } from "@clawtrate/core";
import { botEffectHandlers, openRecord } from "@clawtrate/engine";
import type * as Fs from "node:fs";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { claim, laneHeads } from "../../engine/src/effects.ts";
import { addPerson } from "../../engine/test/helpers.ts";
import { bot, connected, engine, peer, until } from "./engine.ts";

// Stand in for a program holding a file open, sometimes after the settings have gone.
const disk = vi.hoisted(() => ({
  folder: "",
  attempts: 0,
  blocked: 0,
  renumber: false,
  unknownBirth: "",
  noNumber: false,
  reused: 0n,
  birthChanged: false,
  holdEmpty: false,
  holdSettings: false,
  code: "EBUSY",
  held: 0,
  partial: false,
  replace: false,
}));
vi.mock("node:fs", async (load) => {
  const fs = await load<typeof Fs>();
  const rmSync: typeof fs.rmSync = (path, options) => {
    const held = path === disk.folder || path === join(disk.folder, "sheet.csv");
    if (held && ++disk.attempts <= disk.held) {
      if (disk.replace) {
        fs.renameSync(disk.folder, disk.folder + "-old");
        fs.mkdirSync(disk.folder);
        fs.writeFileSync(join(disk.folder, "keep"), "New");
      }
      if (disk.partial) fs.rmSync(join(disk.folder, "bot.json"), { force: true });
      throw Object.assign(new Error(disk.code), { code: disk.code });
    }
    fs.rmSync(path, options);
  };
  const lstatSync = ((path: Fs.PathLike, ...args: unknown[]) => {
    if (path === disk.folder && disk.blocked > 0) {
      disk.blocked--;
      throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
    }
    const found = (fs.lstatSync as (...args: unknown[]) => Fs.Stats | Fs.BigIntStats)(
      path,
      ...args,
    );
    if (found && "birthtimeNs" in found) {
      if (path === disk.folder && disk.renumber) found.dev++;
      if (disk.unknownBirth && (path === disk.unknownBirth || path === disk.folder)) {
        found.birthtimeNs = 0n;
        if (disk.reused) found.ino = disk.reused;
        if (disk.noNumber) found.ino = 0n;
      }
      if (path === disk.folder && disk.birthChanged) found.birthtimeNs++;
    }
    return found;
  }) as typeof fs.lstatSync;
  const rmdirSync: typeof fs.rmdirSync = (path) => {
    if (path === disk.folder && disk.holdEmpty)
      throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
    fs.rmdirSync(path);
  };
  const openSync: typeof fs.openSync = (path, flags, mode) => {
    if (disk.holdSettings && path === join(disk.folder, "bot.json"))
      throw Object.assign(new Error(disk.code), { code: disk.code });
    return fs.openSync(path, flags, mode);
  };
  return { ...fs, rmSync, lstatSync, rmdirSync, openSync };
});

async function setup(held: number, partial = false) {
  const first = await engine([[{ type: "say", pieces: ["Done."] }]]);
  const { home } = first;
  const me = await peer(first.address);
  const botId = await bot(me, "Notes");
  const read = await me.apply({ type: "readBotDelete", botId });
  const bots = join(home, "bots");
  const folder = join(bots, ".removed", `${botId}-${first.clock.now()}`);
  writeFileSync(join(bots, botId, "sheet.csv"), "Mine");
  Object.assign(disk, { folder, held, attempts: 0, partial, replace: false });
  onTestFinished(() => {
    disk.folder = "";
    disk.blocked = 0;
    disk.renumber = false;
    disk.unknownBirth = "";
    disk.noNumber = false;
    disk.reused = 0n;
    disk.birthChanged = false;
    disk.holdEmpty = false;
    disk.holdSettings = false;
    disk.code = "EBUSY";
  });
  const purge = (deleteFiles = true) =>
    me.apply({
      type: "deleteBot",
      botId,
      stamp: read.stamp,
      reviewed: reviewOf(read),
      typed: "Notes",
      deleteFiles,
    });
  return { first, home, me, botId, bots, folder, purge, stamp: read.stamp };
}

it("#6116: a file released on the second try goes with the bot", async () => {
  const { purge, folder } = await setup(1);
  expect(await purge()).toMatchObject({ kind: "answered", purgeFailed: false, folder: "deleted" });
  expect(disk.attempts).toBe(2);
  expect(existsSync(folder)).toBe(false);
});

async function olderRemoval() {
  const { first, home, botId, folder, purge } = await setup(0);
  await purge(false);
  await first.close();
  const db = new DatabaseSync(join(home, "record.sqlite"));
  try {
    db.prepare("DELETE FROM meta WHERE key = ?").run("removed-folder:" + botId);
  } finally {
    db.close();
  }
  const next = await engine([], { home });
  const { client } = await peer(next.address);
  await connected(client);
  const reports: unknown[] = [];
  client.onBotPurged((report) => reports.push(report));
  const remove = async () => {
    await client.command("bot.purge", { botId });
    await until(client, () => !client.bot(botId));
    await next.close();
    expectNoRemoval(home);
    return reports;
  };
  return { folder, home, botId, remove };
}

it("#6116: a temporary lookup failure retries verification for an older removal", async () => {
  const { folder, botId, remove } = await olderRemoval();
  disk.blocked = 1;
  expect(await remove()).toEqual([{ botId, folder: "deleted" }]);
  expect(existsSync(folder)).toBe(false);
});

it("#6116: an older removal never schedules an unverified folder for deletion", async () => {
  const { folder, home, botId, remove } = await olderRemoval();
  disk.blocked = 4;
  expect(await remove()).toEqual([{ botId, filesLeft: "changed" }]);
  expect(disk.blocked).toBe(0);
  await engine([], { home });
  expect(readFileSync(join(folder, "sheet.csv"), "utf8")).toBe("Mine");
});

it("#6116: an older removal needs its own settings before it can delete anything", async () => {
  const { folder, home, botId, remove } = await olderRemoval();
  renameSync(join(folder, "bot.json"), join(folder, "old.json"));
  expect(await remove()).toEqual([{ botId, filesLeft: "changed" }]);
  await engine([], { home });
  expect(readFileSync(join(folder, "sheet.csv"), "utf8")).toBe("Mine");
});

it("#6116: a bot can use the same name while the old folder waits for cleanup", async () => {
  const { first, folder, me, purge } = await setup(Infinity);
  expect(await purge()).toMatchObject({ filesLeft: "busy" });
  const newId = await bot(me, "Notes");
  expect(newId).toBe("notes-2");
  const file = join(first.home, "bots", newId, "sheet.csv");
  writeFileSync(file, "New");
  await first.close();
  expect(readFileSync(join(folder, "sheet.csv"), "utf8")).toBe("Mine");
  disk.held = 0;
  const last = await engine([], { home: first.home });
  expect(readFileSync(file, "utf8")).toBe("New");
  expect(existsSync(folder)).toBe(false);
  const { client } = await peer(last.address);
  await until(client, () => client.bot(newId));
  expect(client.bot(newId)).toMatchObject({ name: "Notes", status: "ready" });
});

it("#6116: restart recognizes the original folder after the disk is renumbered", async () => {
  const { first, home, folder, purge } = await setup(Infinity, true);
  expect(await purge()).toMatchObject({ filesLeft: "busy" });
  await first.close();
  disk.renumber = true;
  disk.held = 0;
  const next = await engine([], { home });
  expect(existsSync(folder)).toBe(false);
  await next.close();
  expectNoRemoval(home);
});

it("#6116: a disk without birth times can delete the same folder with matching settings", async () => {
  const { first, home, folder, bots, botId, purge } = await setup(0);
  disk.unknownBirth = join(bots, botId);
  const outside = tempDir("outside-");
  writeFileSync(join(outside, "keep"), "Safe");
  symlinkSync(outside, join(bots, botId, "other"), "junction");
  expect(await purge()).toMatchObject({ folder: "deleted" });
  expect(existsSync(folder)).toBe(false);
  expect(readFileSync(join(outside, "keep"), "utf8")).toBe("Safe");
  await first.close();
  expectNoRemoval(home);
});

it("#6116: without a birth time settings alone cannot prove an older removal's file number", async () => {
  const { folder, botId, remove } = await olderRemoval();
  disk.unknownBirth = folder;
  expect(await remove()).toEqual([{ botId, filesLeft: "changed" }]);
  expect(readFileSync(join(folder, "sheet.csv"), "utf8")).toBe("Mine");
});

async function heldWithoutBirth() {
  const { first, home, folder, bots, botId, purge } = await setup(Infinity);
  disk.unknownBirth = join(bots, botId);
  expect(await purge()).toMatchObject({ filesLeft: "busy" });
  await first.close();
  const settings = join(folder, "bot.json");
  expect(existsSync(settings)).toBe(true);
  disk.held = 0;
  return { home, folder, botId, settings };
}

it("#6116: a disk without birth times keeps the settings until the held file can go", async () => {
  const { home, folder } = await heldWithoutBirth();
  const next = await engine([], { home });
  expect(existsSync(folder)).toBe(false);
  await next.close();
  expectNoRemoval(home);
});

it("#6116: without birth times an empty folder stays after the final unlink", async () => {
  const { first, home, bots, botId, folder, purge } = await setup(0);
  disk.unknownBirth = join(bots, botId);
  disk.holdEmpty = true;
  const outcome = await purge();
  expect(outcome).toMatchObject({ kind: "answered", purgeFailed: false });
  expect(outcome).not.toHaveProperty("folder");
  expect(outcome).not.toHaveProperty("filesLeft");
  await first.close();
  expect(readdirSync(folder)).toEqual([]);
  disk.holdEmpty = false;
  const place = tempDir("trash-");
  const trash = join(place, ".Trash");
  mkdirSync(trash);
  const next = await engine([], { home, trash: { platform: "darwin", home: place, env: {} } });
  await next.close();
  expect(readdirSync(folder)).toEqual([]);
  expect(readdirSync(trash)).toEqual([]);
  expect(unfinished(home)).toEqual([]);
  expectNoRemoval(home);
});

it("#6116: without birth times an empty replacement stays even if bot.json is gone", async () => {
  const { home, folder } = await heldWithoutBirth();
  renameSync(folder, folder + "-old");
  mkdirSync(folder);
  const next = await engine([], { home });
  await next.close();
  expect(readdirSync(folder)).toEqual([]);
  expect(unfinished(home)).toMatchObject([{ notice: { filesLeft: "changed" } }]);
  expectNoRemoval(home);
});

it("#6116: a disk without birth times still sends the whole folder to Trash first", async () => {
  const { home, folder, botId } = await heldWithoutBirth();
  const place = tempDir("trash-");
  const trash = join(place, ".Trash");
  mkdirSync(trash);
  await engine([], { home, trash: { platform: "darwin", home: place, env: {} } });
  expect(existsSync(folder)).toBe(false);
  expect(readFileSync(join(trash, botId, "sheet.csv"), "utf8")).toBe("Mine");
  expect(existsSync(join(trash, botId, "bot.json"))).toBe(true);
});

for (const change of [
  "missing settings",
  "different id",
  "different creation time",
  "different folder",
  "new birth time",
]) {
  it(`#6116: without birth times cleanup stops for ${change}`, async () => {
    const { home, folder, settings } = await heldWithoutBirth();
    const saved = readFileSync(settings, "utf8");
    const bot = JSON.parse(saved);
    if (change === "missing settings") renameSync(settings, settings + ".old");
    if (change === "different id") writeFileSync(settings, JSON.stringify({ ...bot, id: "new" }));
    if (change === "different creation time")
      writeFileSync(settings, JSON.stringify({ ...bot, createdAt: bot.createdAt + 1 }));
    if (change === "different folder") {
      renameSync(folder, folder + "-old");
      mkdirSync(folder);
      writeFileSync(settings, saved);
      writeFileSync(join(folder, "sheet.csv"), "New");
    }
    if (change === "new birth time") disk.unknownBirth = "";
    const next = await engine([], { home });
    expect(readFileSync(join(folder, "sheet.csv"), "utf8")).toBe(
      change === "different folder" ? "New" : "Mine",
    );
    await next.close();
    expectNoRemoval(home);
  });
}

it("#6116: a missing birth time and matching settings cannot replace a missing file number", async () => {
  const { first, home, folder, bots, botId, purge } = await setup(0);
  disk.unknownBirth = join(bots, botId);
  disk.noNumber = true;
  expect(await purge()).toMatchObject({ filesLeft: "changed" });
  await first.close();
  expectNoRemoval(home);
  await engine([], { home });
  expect(readFileSync(join(folder, "sheet.csv"), "utf8")).toBe("Mine");
});

it("#6116: matching settings and file number cannot override a changed birth time", async () => {
  const { folder, purge } = await setup(0);
  disk.birthChanged = true;
  expect(await purge()).toMatchObject({ filesLeft: "changed" });
  expect(readFileSync(join(folder, "sheet.csv"), "utf8")).toBe("Mine");
});

/** Inspect the owner notice independently of the engine's private retry details. */
function unfinished(home: string) {
  const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
  try {
    return db
      .prepare("SELECT key, value FROM meta WHERE key GLOB 'purge-left:*'")
      .all()
      .map(({ key, value }) => ({
        key: String(key),
        notice: JSON.parse(String(value)),
      }));
  } finally {
    db.close();
  }
}

/** A stand-in for the saved history of a purge requested by a manager. */
async function pendingHistory(withoutBirth = false) {
  const { first, home, folder, bots, botId, purge } = await setup(Infinity);
  if (withoutBirth) disk.unknownBirth = join(bots, botId);
  expect(await purge()).toMatchObject({ filesLeft: "busy" });
  await first.close();
  disk.held = 0;
  const db = new DatabaseSync(join(home, "record.sqlite"));
  try {
    const deletion = {
      sequence: 101,
      occurredAt: 5010,
      payload: {
        botId: "notes",
        botSequence: 8,
        name: "Original",
        by: { person: "kit" },
        folder: "gone",
      },
    };
    db.prepare(
      "UPDATE meta SET value = json_set(value, '$.deletion', json(?)) WHERE key GLOB 'purge-folder:*'",
    ).run(JSON.stringify(deletion));
  } finally {
    db.close();
  }
  return { home, folder, bots };
}

function history(home: string) {
  const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
  try {
    return db
      .prepare("SELECT sequence, deleted_at, name, person_id, folder FROM deleted_bots")
      .all();
  } finally {
    db.close();
  }
}

function purgeEvents(home: string) {
  const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
  try {
    return db
      .prepare("SELECT payload_json FROM events WHERE kind = 'bot.purged'")
      .all()
      .map(({ payload_json }) => JSON.parse(String(payload_json)));
  } finally {
    db.close();
  }
}

for (const original of ["recorded", "recovered", "empty"]) {
  it(`#6116: replay leaves the destination unknown for the ${original} folder cleared before settlement`, async () => {
    const { first, home, bots, botId, folder, purge } = await setup(0);
    const empty = original === "empty";
    if (empty) {
      disk.unknownBirth = join(bots, botId);
      disk.holdEmpty = true;
    }
    await purge(false);
    await first.close();
    const trash = { platform: "darwin", home: tempDir("trash-"), env: {} } as const;
    const bin = join(trash.home, ".Trash");
    mkdirSync(bin);
    const path = join(home, "record.sqlite");
    const record = openRecord(path, { botsRoot: bots });
    const db = new DatabaseSync(path);
    try {
      if (original === "recovered")
        db.prepare("DELETE FROM meta WHERE key = ?").run("removed-folder:" + botId);
      const at = first.clock.now();
      addPerson(db, "kit", "manager");
      const from = { allowed: "manage", owner: false, person: "kit" } as const;
      record.commit({ id: "purge", kind: "bot.purge", payload: { botId }, at, from });
      const queued = laneHeads(db).find(({ kind }) => kind === "bot.purge")!;
      const effect = claim(db, queued.effectId, at)!;
      // Stop after the move or final unlink, before committing the worker's report.
      const work = botEffectHandlers(record, bots, undefined, empty ? undefined : trash)[
        "bot.purge"
      ]!;
      const report = await work(effect);
      expect(report?.payload).toMatchObject(empty ? { ok: true } : { ok: true, folder: "trash" });
    } finally {
      db.close();
      record.close();
    }
    disk.holdEmpty = false;
    if (empty) expect(readdirSync(folder)).toEqual([]);
    else expect(existsSync(folder)).toBe(false);
    for (let start = 0; start < 2; start++) {
      const next = await engine([], { home, trash });
      const { client } = await peer(next.address);
      await connected(client);
      await until(client, () => !client.bot(botId));
      await next.close();
      expect(purgeEvents(home)).toEqual([{ botId }]);
      expect(unfinished(home)).toEqual([]);
      expectNoRemoval(home);
      expect(history(home)).toMatchObject([{ name: "Notes", person_id: "kit", folder: "gone" }]);
    }
    if (empty) {
      expect(readdirSync(folder)).toEqual([]);
      expect(readdirSync(bin)).toEqual([]);
    } else {
      expect(readdirSync(bin)).toEqual([botId]);
      expect(readFileSync(join(bin, botId, "sheet.csv"), "utf8")).toBe("Mine");
    }
  });
}

for (const entry of ["absent", "empty with a reused number", "nonempty with a reused number"]) {
  it(`#6116: startup checks the pending purge and owner history once when the entry is ${entry}`, async () => {
    const { home, folder } = await pendingHistory(entry !== "absent");
    const changed = entry === "nonempty with a reused number";
    if (entry === "absent") rmSync(folder, { recursive: true });
    else {
      disk.reused = lstatSync(folder, { bigint: true }).ino;
      renameSync(folder, folder + "-old");
      mkdirSync(folder);
      if (changed) writeFileSync(join(folder, "keep"), "New");
    }
    for (let start = 0; start < 2; start++) {
      const next = await engine([], { home });
      await next.close();
      expectNoRemoval(home);
      expect(purgeEvents(home)).toEqual([{ botId: "notes", filesLeft: "busy" }]);
      if (changed) {
        expect(readFileSync(join(folder, "keep"), "utf8")).toBe("New");
        expect(unfinished(home)).toMatchObject([{ notice: { filesLeft: "changed" } }]);
        expect(history(home)).toEqual([]);
      } else {
        if (entry !== "absent") expect(readdirSync(folder)).toEqual([]);
        expect(unfinished(home)).toEqual([]);
        expect(history(home)).toEqual([
          { sequence: 101, deleted_at: 5010, name: "Original", person_id: "kit", folder: "gone" },
        ]);
      }
    }
  });
}

for (const change of [
  "missing parent",
  "replaced parent",
  "replaced root",
  "link",
  "bad name",
  "read error",
]) {
  it(`#6116: cleanup cannot confirm absence with a ${change}`, async () => {
    const { home, folder, bots } = await pendingHistory();
    const removed = join(bots, ".removed");
    if (change === "missing parent" || change === "replaced parent") {
      renameSync(removed, removed + "-old");
      if (change === "replaced parent") mkdirSync(removed);
    } else if (change === "replaced root") {
      renameSync(bots, bots + "-old");
      mkdirSync(removed, { recursive: true });
    } else if (change === "link") {
      renameSync(folder, folder + "-old");
      symlinkSync(folder + "-old", folder, "junction");
    } else if (change === "bad name") {
      const db = new DatabaseSync(join(home, "record.sqlite"));
      try {
        db.exec("UPDATE meta SET key = 'purge-folder:invalid' WHERE key GLOB 'purge-folder:*'");
      } finally {
        db.close();
      }
    } else {
      rmSync(folder, { recursive: true });
      disk.blocked = 1;
    }
    const next = await engine([], { home });
    await next.close();
    // One that isn't there may be back at the next start; one replaced never is.
    const why = { "read error": "busy", "missing parent": "unavailable" }[change] ?? "changed";
    expect(unfinished(home)).toMatchObject([{ notice: { filesLeft: why } }]);
    expect(history(home)).toEqual([]);
  });
}

it("#6116: a busy retry from before parent identities were kept can confirm absence next time", async () => {
  const { home, folder } = await pendingHistory();
  const db = new DatabaseSync(join(home, "record.sqlite"));
  try {
    db.exec(
      "UPDATE meta SET value = json_remove(value, '$.parents') WHERE key GLOB 'purge-folder:*'",
    );
  } finally {
    db.close();
  }
  disk.held = Infinity;
  const busy = await engine([], { home });
  await busy.close();
  expect(unfinished(home)).toMatchObject([{ notice: { filesLeft: "busy" } }]);
  disk.held = 0;
  rmSync(folder, { recursive: true });
  const next = await engine([], { home });
  await next.close();
  expect(unfinished(home)).toEqual([]);
  expectNoRemoval(home);
  expect(history(home)).toMatchObject([{ name: "Original", folder: "gone" }]);
});

it("#6116: an older retry keeps the recorded name and purge date despite replacement settings", async () => {
  const { home, folder } = await pendingHistory();
  const db = new DatabaseSync(join(home, "record.sqlite"));
  try {
    db.exec(`DELETE FROM meta WHERE key GLOB 'purge-left:*';
      UPDATE meta SET value = json_remove(value, '$.ref', '$.parents') WHERE key GLOB 'purge-folder:*'`);
  } finally {
    db.close();
  }
  renameSync(folder, folder + "-old");
  mkdirSync(folder);
  const settings = JSON.parse(readFileSync(join(folder + "-old", "bot.json"), "utf8"));
  writeFileSync(join(folder, "bot.json"), JSON.stringify({ ...settings, name: "Replacement" }));
  const next = await engine([], { home });
  await next.close();
  expect(unfinished(home)).toMatchObject([
    { notice: { name: "Original", at: 5010, filesLeft: "changed" } },
  ]);
  expect(history(home)).toEqual([]);
});

it("#6116: a file left behind keeps one reference and the latest reason until cleanup succeeds", async () => {
  const { first, home, folder, purge } = await setup(Infinity);
  const at = first.clock.now();
  expect(await purge()).toMatchObject({ filesLeft: "busy" });
  await first.close();
  const pending = unfinished(home);
  expect(pending).toEqual([
    {
      key: expect.stringMatching(/^purge-left:[0-9]+$/),
      notice: { name: "Notes", at, triedAt: at, entry: basename(folder), filesLeft: "busy" },
    },
  ]);
  disk.code = "EACCES";
  const again = await engine([], { home });
  await again.close();
  expect(unfinished(home)).toEqual([
    {
      key: pending[0]!.key,
      notice: {
        name: "Notes",
        at,
        triedAt: again.clock.now(),
        entry: basename(folder),
        filesLeft: "unavailable",
      },
    },
  ]);
  disk.held = 0;
  const last = await engine([], { home });
  await last.close();
  expect(unfinished(home)).toEqual([]);
  expectNoRemoval(home);
});

it("#6116: a changed folder keeps only the notice even when the original later returns", async () => {
  const { first, home, folder, purge } = await setup(Infinity);
  const at = first.clock.now();
  expect(await purge()).toMatchObject({ filesLeft: "busy" });
  await first.close();
  const [pending] = unfinished(home);
  renameSync(folder, folder + "-old");
  mkdirSync(folder);
  writeFileSync(join(folder, "keep"), "New");
  disk.held = 0;
  const changed = await engine([], { home });
  await changed.close();
  expectNoRemoval(home);
  const triedAt = changed.clock.now();
  const entry = basename(folder);
  const stopped = [
    { key: pending!.key, notice: { name: "Notes", at, triedAt, entry, filesLeft: "changed" } },
  ];
  expect(unfinished(home)).toEqual(stopped);
  renameSync(folder, folder + "-new");
  renameSync(folder + "-old", folder);
  const last = await engine([], { home });
  await last.close();
  expect(unfinished(home)).toEqual(stopped);
  expect(readFileSync(join(folder, "sheet.csv"), "utf8")).toBe("Mine");
  expect(readFileSync(join(folder + "-new", "keep"), "utf8")).toBe("New");
});

it("#6116: a held file waits across starts without keeping the chat or needing bot.json", async () => {
  const { first, home, me, botId, bots, folder, purge } = await setup(Infinity, true);
  const { key } = await me.apply({ type: "createTask", botId, text: "Plan", label: "Plan" });
  await me.apply({ type: "openSession", key });
  await until(me.client, () => me.client.record(key)?.turns[0]?.status === "finished");
  const outside = tempDir("outside-");
  writeFileSync(join(outside, "keep"), "Safe");
  symlinkSync(outside, join(bots, botId, "other"), "junction");
  expect(me.client.record(key)?.messages.length).toBeGreaterThan(0);
  const reports: unknown[] = [];
  me.client.onBotPurged((report) => reports.push(report));
  const outcome = await purge();
  expect(reports).toEqual([{ botId, filesLeft: "busy" }]);
  await first.close();
  const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
  try {
    expect(db.prepare("SELECT id FROM messages").all()).toEqual([]);
    expect(db.prepare("SELECT id FROM tasks WHERE bot_id = ?").all(botId)).toEqual([]);
  } finally {
    db.close();
  }
  expect(outcome).toMatchObject({ kind: "answered", purgeFailed: false, filesLeft: "busy" });
  expect(existsSync(join(folder, "bot.json"))).toBe(false);
  expect(readFileSync(join(folder, "sheet.csv"), "utf8")).toBe("Mine");
  expect(disk.attempts).toBeGreaterThan(1);
  const before = disk.attempts;
  const again = await engine([], { home });
  expect(disk.attempts).toBe(before + 1);
  await again.close();
  disk.held = 0;
  const last = await engine([], { home });
  expect(existsSync(folder)).toBe(false);
  await last.close();
  expectNoRemoval(home);
  expect(readFileSync(join(outside, "keep"), "utf8")).toBe("Safe");
});

it("#6116: restart leaves a replacement folder and its files alone", async () => {
  const { first, home, folder, purge } = await setup(Infinity);
  expect(await purge()).toMatchObject({ filesLeft: "busy" });
  await first.close();
  renameSync(folder, folder + "-old");
  mkdirSync(folder);
  writeFileSync(join(folder, "bot.json"), readFileSync(join(folder + "-old", "bot.json")));
  writeFileSync(join(folder, "keep"), "New");
  disk.held = 0;
  const next = await engine([], { home });
  expect(await bot(await peer(next.address), "Notes")).toBe("notes-2");
  expect(readFileSync(join(folder, "keep"), "utf8")).toBe("New");
});

function expectNoRemoval(home: string) {
  const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
  try {
    expect(
      db
        .prepare(
          "SELECT key FROM meta WHERE key GLOB 'removed-folder:*' OR key GLOB 'purge-folder:*'",
        )
        .all(),
    ).toEqual([]);
  } finally {
    db.close();
  }
}

it("#6116: Undo forgets the saved folder identity and leaves the files in place", async () => {
  const { first, home, me, botId, bots, purge, stamp } = await setup(0);
  await purge(false);
  expect(await me.apply({ type: "restoreBot", botId, stamp })).toEqual({ kind: "restored" });
  await first.close();
  expectNoRemoval(home);
  await engine([], { home });
  expect(readFileSync(join(bots, botId, "sheet.csv"), "utf8")).toBe("Mine");
});

it("#6116: a retry stops when another folder takes the removed folder's place", async () => {
  const { first, home, folder, purge } = await setup(1);
  disk.replace = true;
  expect(await purge()).toMatchObject({ filesLeft: "changed", purgeFailed: false });
  expect(disk.attempts).toBe(1);
  await first.close();
  expect(unfinished(home)).toEqual([
    {
      key: expect.stringMatching(/^purge-left:[0-9]+$/),
      notice: {
        name: "Notes",
        at: first.clock.now(),
        triedAt: first.clock.now(),
        entry: basename(folder),
        filesLeft: "changed",
      },
    },
  ]);
  expectNoRemoval(home);
  await engine([], { home });
  expect(readFileSync(join(folder, "keep"), "utf8")).toBe("New");
});

it("#6116: startup never follows a link in place of the removed bots folder", async () => {
  const { first, home, bots, folder, purge } = await setup(Infinity);
  expect(await purge()).toMatchObject({ filesLeft: "busy" });
  await first.close();
  const removed = join(bots, ".removed");
  const outside = join(home, "other");
  renameSync(removed, outside);
  symlinkSync(outside, removed, "junction");
  disk.held = 0;
  await engine([], { home });
  expect(readFileSync(join(folder, "sheet.csv"), "utf8")).toBe("Mine");
});

it("#6116: startup keeps files when the settings now name a different bot", async () => {
  const { first, home, folder, purge } = await setup(Infinity);
  expect(await purge()).toMatchObject({ filesLeft: "busy" });
  await first.close();
  const settings = join(folder, "bot.json");
  const bot = JSON.parse(readFileSync(settings, "utf8"));
  writeFileSync(settings, JSON.stringify({ ...bot, createdAt: bot.createdAt + 1 }));
  disk.held = 0;
  await engine([], { home });
  expect(readFileSync(join(folder, "sheet.csv"), "utf8")).toBe("Mine");
});

for (const code of ["EBUSY", "EPERM", "EACCES"]) {
  it(`#6116: ${code} opening removed settings reports the cause and retries at startup`, async () => {
    const { first, home, folder, purge } = await setup(0);
    disk.code = code;
    disk.holdSettings = true;
    expect(await purge()).toMatchObject({ filesLeft: code === "EBUSY" ? "busy" : "unavailable" });
    expect(existsSync(join(folder, "sheet.csv"))).toBe(true);
    await first.close();
    disk.holdSettings = false;
    const next = await engine([], { home });
    expect(existsSync(folder)).toBe(false);
    await next.close();
    expectNoRemoval(home);
  });
}

for (const code of ["EPERM", "EACCES"]) {
  it(`#6116: ${code} retries without claiming a file is open`, async () => {
    const { purge } = await setup(Infinity);
    disk.code = code;
    expect(await purge()).toMatchObject({ filesLeft: "unavailable", purgeFailed: false });
    expect(disk.attempts).toBe(4);
  });
}

for (const platform of ["darwin", "linux"] as const) {
  it(`#6116: startup tries the configured Trash on ${platform} before deleting files`, async () => {
    const { first, home, botId, folder, purge } = await setup(Infinity, true);
    expect(await purge()).toMatchObject({ filesLeft: "busy" });
    await first.close();
    const place = tempDir("trash-");
    const files = platform === "darwin" ? join(place, ".Trash") : join(place, "Trash", "files");
    mkdirSync(files, { recursive: true });
    if (platform === "linux") mkdirSync(join(place, "Trash", "info"));
    disk.held = 0;
    const next = await engine([], {
      home,
      trash: { platform, home: place, env: { XDG_DATA_HOME: place } },
    });
    expect(existsSync(folder)).toBe(false);
    expect(readFileSync(join(files, botId, "sheet.csv"), "utf8")).toBe("Mine");
    await next.close();
    expectNoRemoval(home);
  });
}
