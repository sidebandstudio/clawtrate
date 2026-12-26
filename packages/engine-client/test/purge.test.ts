import { reviewOf } from "@clawtrate/core";
import type * as Fs from "node:fs";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { bot, engine, peer, until } from "./engine.ts";

// Stand in for a program holding a file open, sometimes after the settings have gone.
const disk = vi.hoisted(() => ({
  folder: "",
  attempts: 0,
  code: "EBUSY",
  held: 0,
  partial: false,
  replace: false,
}));
vi.mock("node:fs", async (load) => {
  const fs = await load<typeof Fs>();
  const rmSync: typeof fs.rmSync = (path, options) => {
    if (path === disk.folder && ++disk.attempts <= disk.held) {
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
  return { ...fs, rmSync };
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
  await engine([], { home });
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
