// The permanent deletions that didn't finish: what the engine lists, to whom, and what Delete and
// Dismiss do with one. A stand-in holds the files, and the jobs of an earlier version are played on
// the closed record, as its worker settled them.
import { reviewOf, type UnfinishedDeletion } from "@clawtrate/core";
import { botEffectHandlers, openRecord, type EffectHandler } from "@clawtrate/engine";
import type * as Fs from "node:fs";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished, vi } from "vitest";
import { addDevice, addPerson } from "../../engine/test/helpers.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { ACTIVATION_LOOK_MS, DECIDES_MS } from "../../engine/src/activation.ts";
import type { TrashPlace } from "../../engine/src/bots/trash.ts";
import { retireSwitch, writeSwitch } from "../../engine/src/record-switch.ts";
import { SCHEMA_VERSION } from "../../engine/src/schema.ts";
import { processStartedAt, UPDATE_LOCK } from "../../engine/src/update.ts";
import { bot, connected, engine, peer, type Peer } from "./engine.ts";

const disk = vi.hoisted(() => ({ held: "", code: "EBUSY" }));
vi.mock("node:fs", async (load) => {
  const fs = await load<typeof Fs>();
  const rmSync: typeof fs.rmSync = (path, options) => {
    if (disk.held && path === disk.held)
      throw Object.assign(new Error(disk.code), { code: disk.code });
    fs.rmSync(path, options);
  };
  return { ...fs, rmSync };
});

const UNLISTED = "It isn't on this list any more, and nothing was deleted.";
const list = (me: Peer) => me.apply({ type: "listUnfinishedDeletions" });
const finish = (me: Peer, id: string) => me.apply({ type: "finishDeletion", id });

async function remove(me: Peer, botId: string, name: string, deleteFiles: boolean) {
  const read = await me.apply({ type: "readBotDelete", botId });
  const { stamp } = read;
  const typed = { botId, stamp, reviewed: reviewOf(read), typed: name, deleteFiles };
  return me.apply({ type: "deleteBot", ...typed });
}

async function setup() {
  const first = await engine([[{ type: "say", pieces: ["Done."] }]]);
  const { home } = first;
  const me = await peer(first.address);
  const botId = await bot(me, "Notes");
  const bots = join(home, "bots");
  writeFileSync(join(bots, botId, "sheet.csv"), "Mine");
  const folder = join(bots, ".removed", `${botId}-${first.clock.now()}`);
  onTestFinished(() => void Object.assign(disk, { held: "", code: "EBUSY" }));
  const again = async (trash?: TrashPlace) => {
    const next = await engine([], { home, ...(trash && { trash }) });
    const them = await peer(next.address);
    await connected(them.client);
    return { next, me: them };
  };
  return { first, home, me, botId, bots, folder, again };
}

/** Everything the record holds under `meta`, to look for a name in. */
function meta(home: string): string {
  const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
  try {
    return JSON.stringify(db.prepare("SELECT key, value FROM meta").all());
  } finally {
    db.close();
  }
}

function counted(home: string, table: "bots" | "tasks"): number {
  const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
  try {
    return Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n);
  } finally {
    db.close();
  }
}

function mainTask(home: string): string {
  const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
  try {
    return String(db.prepare("SELECT id FROM tasks").get()!.id);
  } finally {
    db.close();
  }
}

let played = 2_000_000;
/** Work an engine from before did on the closed record: `kinds` in turn, those of `fails` in vain. */
async function before(
  home: string,
  jobs: readonly { kind: string; botId: string; payload?: object }[],
  fails: readonly string[] = ["bot.purge", "bot.restore"],
  handlers?: (own: Record<string, EffectHandler>) => Record<string, EffectHandler>,
) {
  const bots = join(home, "bots");
  const record = openRecord(join(home, "record.sqlite"), { botsRoot: bots });
  try {
    const fail: EffectHandler = async ({ kind, payload }) => ({
      kind: "bot.settle",
      payload: {
        botId: String(payload.botId),
        work: kind.slice("bot.".length),
        ok: false,
        failure: "unavailable",
      },
    });
    const own = botEffectHandlers(record, bots);
    const worker = record.startWorker({
      now: () => played,
      handlers: {
        ...own,
        ...Object.fromEntries(fails.map((kind) => [kind, fail])),
        ...handlers?.(own),
      },
    });
    for (const { kind, botId, payload } of jobs) {
      // No two removals at one time, which alone would leave a deletion untold.
      const at = ++played;
      const id = `${kind}:${botId}:${Math.random()}`;
      const { receipt } = record.commit({ id, kind, payload: { botId, ...payload }, at });
      expect(receipt.error).toBeNull();
      if (handlers === undefined) await worker.drain();
    }
    await worker.drain();
  } finally {
    record.close();
  }
}

it("#6133: an engine from before the list has nothing left, and one that can't be asked isn't read", async () => {
  const { address } = await engine([]);
  const me = await peer(address, {
    // Asked under a kind it doesn't know, as an engine from before is.
    rewrite: (frame) => {
      if (frame.kind === "bots.unfinished") frame.kind = "bots.unfinished.later";
    },
  });
  expect(await list(me)).toEqual([]);
  me.client.stop();
  await expect(list(me)).rejects.toThrow();
});

it("#6133: a deletion that left files is listed with the bot's folder, and Delete finishes it", async () => {
  const { first, me, botId, folder } = await setup();
  expect(await list(me)).toEqual([]);
  disk.held = folder;
  expect(await remove(me, botId, "Notes", true)).toMatchObject({ filesLeft: "busy" });
  const [left, ...rest] = await list(me);
  expect(rest).toEqual([]);
  const triedAt = first.clock.now();
  expect(left).toEqual({
    ...{ id: expect.any(String), name: "Notes", path: folder, filesLeft: "busy", triedAt },
  });
  // Still held: it says why again, and when it was last tried.
  first.clock.advance(60_000);
  disk.code = "EACCES";
  expect(await finish(me, left!.id)).toEqual({ filesLeft: "unavailable" });
  expect(await list(me)).toEqual([
    { ...left, filesLeft: "unavailable", triedAt: triedAt + 60_000 },
  ]);
  expect(readFileSync(join(folder, "sheet.csv"), "utf8")).toBe("Mine");
  disk.held = "";
  expect(await finish(me, left!.id)).toEqual({ folder: "deleted" });
  expect(existsSync(folder)).toBe(false);
  expect(await list(me)).toEqual([]);
  // Pressed in another window too: it is done.
  expect(await finish(me, left!.id)).toEqual({});
});

it("#6133: Delete leaves another folder in its place alone, and says so from then on", async () => {
  const { me, botId, folder } = await setup();
  disk.held = folder;
  await remove(me, botId, "Notes", true);
  disk.held = "";
  renameSync(folder, `${folder}-old`);
  mkdirSync(folder);
  writeFileSync(join(folder, "keep"), "New");
  const [left] = await list(me);
  expect(await finish(me, left!.id)).toEqual({ filesLeft: "changed" });
  expect(await finish(me, left!.id)).toEqual({ filesLeft: "changed" });
  expect(readFileSync(join(folder, "keep"), "utf8")).toBe("New");
  expect(await list(me)).toMatchObject([{ id: left!.id, name: "Notes", filesLeft: "changed" }]);
});

it("#6133: Dismiss takes the bot's name from the record, and a later start still finishes quietly", async () => {
  const { first, home, me, botId, folder, again } = await setup();
  disk.held = folder;
  await remove(me, botId, "Notes", true);
  const [left] = await list(me);
  await me.apply({ type: "dismissDeletion", id: left!.id });
  expect(await list(me)).toEqual([]);
  await first.close();
  expect(meta(home)).not.toContain("Notes");
  const { next, me: them } = await again();
  expect(await list(them)).toEqual([]);
  expect(existsSync(folder)).toBe(true);
  await next.close();
  expect(meta(home)).not.toContain("Notes");
  disk.held = "";
  const last = await again();
  expect(existsSync(folder)).toBe(false);
  expect(await list(last.me)).toEqual([]);
});

for (const gone of ["bots", ".removed"]) {
  it(`#6133: a ${gone} folder that isn't there at one start is tried again at the next`, async () => {
    const { first, me, botId, bots, folder, again } = await setup();
    disk.held = folder;
    await remove(me, botId, "Notes", true);
    await first.close();
    disk.held = "";
    const place = gone === "bots" ? bots : join(bots, gone);
    renameSync(place, `${place}-away`);
    const without = await again();
    expect(await list(without.me)).toMatchObject([{ name: "Notes", filesLeft: "unavailable" }]);
    await without.next.close();
    // The engine made an empty bots folder meanwhile.
    rmSync(place, { recursive: true, force: true });
    renameSync(`${place}-away`, place);
    const back = await again();
    expect(existsSync(folder)).toBe(false);
    expect(await list(back.me)).toEqual([]);
  });
}

it("#6133: a removed bot whose folder was deleted by hand goes with nothing left to say", async () => {
  const { first, home, me, botId, folder, again } = await setup();
  await remove(me, botId, "Notes", false);
  await first.close();
  rmSync(folder, { recursive: true });
  await before(home, [{ kind: "bot.purge", botId }], []);
  const { next, me: them } = await again();
  expect(await list(them)).toEqual([]);
  await next.close();
  expect(counted(home, "bots")).toBe(0);
});

it("#6133: a deletion that failed before is listed with its bot, whose chats and files go at Delete alone", async () => {
  const { first, home, me, botId, folder, again } = await setup();
  await remove(me, botId, "Notes", false);
  // Removed alone, it isn't listed.
  expect(await list(me)).toEqual([]);
  await first.close();
  await before(home, [{ kind: "bot.purge", botId }]);
  expect(counted(home, "tasks")).toBe(1);
  const taskId = mainTask(home);
  const { next, me: them } = await again();
  const listed = [{ id: basename(folder), name: "Notes", botId, path: folder }];
  expect(await list(them)).toEqual(listed);
  // It is no bot to talk to meanwhile, and a start deletes nothing.
  expect(them.client.state.bots).toEqual([]);
  const text = "Hello?";
  await expect(them.client.command("message.send", { taskId, text })).rejects.toThrow(
    "That bot is not ready.",
  );
  await expect(them.client.command("task.create", { botId })).rejects.toThrow(
    "That bot is not ready.",
  );
  expect(readFileSync(join(folder, "sheet.csv"), "utf8")).toBe("Mine");
  // One file held: the chats go, and what stays is listed as any other.
  disk.held = folder;
  expect(await finish(them, listed[0]!.id)).toEqual({ filesLeft: "busy" });
  const [left] = await list(them);
  expect(left).toMatchObject({ name: "Notes", path: folder, filesLeft: "busy" });
  expect(left).not.toHaveProperty("botId");
  disk.held = "";
  expect(await finish(them, left!.id)).toEqual({ folder: "deleted" });
  expect(readdirSync(join(home, "bots", ".removed"))).toEqual([]);
  await next.close();
  expect(counted(home, "tasks")).toBe(0);
});

it("#6133: dismissed, a deletion that failed before stays as it is and is listed no more", async () => {
  const { first, home, me, botId, folder, again } = await setup();
  await remove(me, botId, "Notes", false);
  await first.close();
  await before(home, [{ kind: "bot.purge", botId }]);
  const { next, me: them } = await again();
  await them.apply({ type: "dismissDeletion", id: basename(folder) });
  expect(await list(them)).toEqual([]);
  await next.close();
  const last = await again();
  expect(await list(last.me)).toEqual([]);
  await last.next.close();
  expect(existsSync(join(folder, "sheet.csv"))).toBe(true);
  expect(counted(home, "tasks")).toBe(1);
});

it("#6133: Delete on a row that another window dismissed is refused, and the bot isn't said to be gone", async () => {
  const { first, home, me, botId, folder, again } = await setup();
  await remove(me, botId, "Notes", false);
  await first.close();
  await before(home, [{ kind: "bot.purge", botId }]);
  const { next, me: them } = await again();
  const id = basename(folder);
  expect(await list(them)).toMatchObject([{ id }]);
  await them.apply({ type: "dismissDeletion", id });
  await expect(finish(them, id)).rejects.toThrow(UNLISTED);
  await next.close();
  expect(existsSync(join(folder, "sheet.csv"))).toBe(true);
  expect([counted(home, "bots"), counted(home, "tasks")]).toEqual([1, 1]);
});

it("#6133: Delete on a row that another bot's failed Undo took off the list is refused, and the bot isn't said to be gone", async () => {
  const { first, home, me, botId, bots, again } = await setup();
  first.clock.advance(1000);
  const other = await bot(me, "Pens");
  const folder = join(bots, ".removed", `${botId}-${first.clock.now()}`);
  await remove(me, botId, "Notes", false);
  first.clock.advance(1000);
  await remove(me, other, "Pens", false);
  await first.close();
  await before(home, [{ kind: "bot.purge", botId }]);
  const { next, me: them } = await again();
  const id = basename(folder);
  expect(await list(them)).toMatchObject([{ id }]);
  await next.close();
  await before(home, [{ kind: "bot.restore", botId: other }]);
  const last = await again();
  expect(await list(last.me)).toEqual([]);
  await expect(finish(last.me, id)).rejects.toThrow(UNLISTED);
  await last.next.close();
  expect(existsSync(join(folder, "sheet.csv"))).toBe(true);
  expect([counted(home, "bots"), counted(home, "tasks")]).toEqual([2, 2]);
});

it("#6133: Delete on a row while another app's own Delete for good of its bot runs is told so", async () => {
  const { first, home, me, botId, folder, again } = await setup();
  await remove(me, botId, "Notes", false);
  await first.close();
  await before(home, [{ kind: "bot.purge", botId }]);
  const { me: them } = await again();
  const id = basename(folder);
  disk.held = folder;
  await them.client.command("bot.purge", { botId });
  expect(await list(them)).toEqual([]);
  await expect(finish(them, id)).rejects.toThrow("It's being deleted.");
  // It ends with the file still held, which the old row is told too.
  await vi.waitFor(async () =>
    expect(await list(them)).toMatchObject([{ name: "Notes", filesLeft: "busy" }]),
  );
  expect(await finish(them, id)).toEqual({ filesLeft: "busy" });
});

it("#6133: Delete on a row that another window's Delete finished is answered as finished", async () => {
  const { first, home, me, botId, folder, again } = await setup();
  await remove(me, botId, "Notes", false);
  await first.close();
  await before(home, [{ kind: "bot.purge", botId }]);
  const { next, me: them } = await again();
  expect(await finish(them, basename(folder))).toEqual({ folder: "deleted" });
  expect(await finish(them, basename(folder))).toEqual({});
  await next.close();
  expect(existsSync(folder)).toBe(false);
  expect([counted(home, "bots"), counted(home, "tasks")]).toEqual([0, 0]);
});

it("#6133: a failed Undo isn't taken for a deletion, nor one that any bot's Undo followed", async () => {
  const { first, home, me, botId, again } = await setup();
  first.clock.advance(1000);
  const other = await bot(me, "Pens");
  await remove(me, botId, "Notes", false);
  first.clock.advance(1000);
  await remove(me, other, "Pens", false);
  await first.close();
  await before(home, [
    { kind: "bot.restore", botId },
    { kind: "bot.purge", botId },
    { kind: "bot.restore", botId: other },
  ]);
  const { me: them } = await again();
  expect(await list(them)).toEqual([]);
});

it("#6133: a removed bot with no failure of its own isn't listed for another's, nor one with no deletion since", async () => {
  const { first, home, me, botId, bots, again } = await setup();
  first.clock.advance(1000);
  const other = await bot(me, "Pens");
  const folder = join(bots, ".removed", `${botId}-${first.clock.now()}`);
  await remove(me, botId, "Notes", false);
  first.clock.advance(1000);
  await remove(me, other, "Pens", false);
  await first.close();
  const path = join(home, "record.sqlite");
  const failing = (id: string, failure: string | null) => {
    const db = new DatabaseSync(path);
    db.prepare("UPDATE bots SET failure = ? WHERE id = ?").run(failure, id);
    db.close();
  };
  failing(botId, "unavailable");
  const { next, me: them } = await again();
  expect(await list(them)).toEqual([]);
  await next.close();
  failing(botId, null);
  await before(home, [{ kind: "bot.purge", botId: other }]);
  const last = await again();
  expect(await list(last.me)).toMatchObject([{ name: "Pens", botId: other }]);
  expect(existsSync(folder)).toBe(true);
});

it("#6133: a change that failed after the removal isn't taken for a deletion", async () => {
  const { first, home, me, botId, again } = await setup();
  first.clock.advance(1000);
  const other = await bot(me, "Pens");
  await first.close();
  const { promise: removed, resolve } = Promise.withResolvers<void>();
  await before(
    home,
    [
      { kind: "bot.picture", botId, payload: { picture: null } },
      { kind: "bot.remove", botId },
      { kind: "bot.remove", botId: other },
    ],
    [],
    (own) => ({
      "bot.picture": async () => {
        await removed;
        const report = { botId, work: "change", ok: false, failure: "unavailable" };
        return { kind: "bot.settle", payload: report };
      },
      "bot.remove": async (effect) => {
        const report = await own["bot.remove"]!(effect);
        // Once both removals are settled.
        if (effect.payload.botId === other) setTimeout(resolve, 50);
        return report;
      },
    }),
  );
  // Another bot's deletion settled since, so only the order of the jobs tells.
  await before(home, [{ kind: "bot.purge", botId: other }], []);
  const { next, me: them } = await again();
  expect(await list(them)).toEqual([]);
  await next.close();
  const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
  try {
    const rows = db.prepare("SELECT status, failure FROM bots").all();
    expect(rows).toEqual([{ status: "removed", failure: "unavailable" }]);
  } finally {
    db.close();
  }
});

const LATE: Record<string, { kind: string; payload?: object }> = {
  "removed twice, as by two people at once": { kind: "bot.remove" },
  "with a new picture asked for meanwhile": { kind: "bot.picture", payload: { picture: null } },
  "with a new model asked for meanwhile": { kind: "bot.update", payload: { model: "other-model" } },
};
for (const [name, late] of Object.entries(LATE)) {
  it(`#6133: a bot only removed, ${name}, isn't listed and keeps its chats and files`, async () => {
    const { first, home, me, botId, folder, bots, again } = await setup();
    first.clock.advance(1000);
    const other = await bot(me, "Pens");
    await first.close();
    // Both wait together, as while the bot's session still ends, and the removal is done first.
    const { promise: removed, resolve } = Promise.withResolvers<void>();
    const after = (own: EffectHandler | undefined): EffectHandler =>
      async function late(effect, ...rest) {
        await removed;
        return own!(effect, ...rest);
      };
    let removals = 0;
    await before(
      home,
      [
        { kind: "bot.remove", botId },
        { ...late, botId },
      ],
      [],
      (own) => ({
        "bot.picture": after(own["bot.picture"]),
        "bot.change": after(own["bot.change"]),
        "bot.remove": async (effect, ...rest) => {
          if (removals++ > 0) return after(own["bot.remove"])(effect, ...rest);
          setTimeout(resolve, 50);
          return own["bot.remove"]!(effect, ...rest);
        },
      }),
    );
    const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
    const row = db.prepare("SELECT status, failure, removed_entry FROM bots WHERE id = ?");
    const { status, failure, removed_entry: entry } = row.get(botId)!;
    db.close();
    // It has a failure that isn't a deletion's, and another bot is deleted for good since.
    expect({ status, failure }).toEqual({ status: "removed", failure: "not-found" });
    await before(home, [{ kind: "bot.remove", botId: other }], []);
    await before(home, [{ kind: "bot.purge", botId: other }], []);
    const { next, me: them } = await again();
    expect(await list(them)).toEqual([]);
    await expect(finish(them, String(entry))).rejects.toThrow(UNLISTED);
    await next.close();
    expect(existsSync(folder)).toBe(false);
    expect(readFileSync(join(bots, ".removed", String(entry), "sheet.csv"), "utf8")).toBe("Mine");
    expect(counted(home, "bots")).toBe(1);
    expect(counted(home, "tasks")).toBe(1);
  });
}

it("#6133: a second press while a bot is deleted is told so, and the list says it until that ends", async () => {
  const { first, home, me, botId, folder, again } = await setup();
  await remove(me, botId, "Notes", false);
  await first.close();
  await before(home, [{ kind: "bot.purge", botId }]);
  const { me: them } = await again();
  const id = basename(folder);
  disk.held = folder;
  const pressed = finish(them, id);
  await expect(finish(them, id)).rejects.toThrow("It's being deleted.");
  await expect(them.apply({ type: "dismissDeletion", id })).rejects.toThrow("It's being deleted.");
  expect(await list(them)).toEqual([{ id, name: "Notes", botId, path: folder, deleting: true }]);
  expect(await pressed).toEqual({ filesLeft: "busy" });
  const [left, ...rest] = await list(them);
  expect(rest).toEqual([]);
  expect(left).toMatchObject({ name: "Notes", filesLeft: "busy" });
  expect(left).not.toHaveProperty("deleting");
});

it("#6133: a folder deleted by hand after a file was held is said to be missing, and Delete finishes", async () => {
  const { me, botId, folder } = await setup();
  disk.held = folder;
  await remove(me, botId, "Notes", true);
  disk.held = "";
  rmSync(folder, { recursive: true });
  const [left] = await list(me);
  expect(left).toMatchObject({ filesLeft: "busy", missing: "folder" });
  expect(left).not.toHaveProperty("path");
  expect(await finish(me, left!.id)).toEqual({});
  expect(await list(me)).toEqual([]);
});

it("#6133: another folder in its place that was deleted by hand is said to be missing", async () => {
  const { me, botId, folder } = await setup();
  disk.held = folder;
  await remove(me, botId, "Notes", true);
  disk.held = "";
  renameSync(folder, `${folder}-old`);
  mkdirSync(folder);
  const [left] = await list(me);
  await finish(me, left!.id);
  expect(await list(me)).toMatchObject([{ filesLeft: "changed", path: folder }]);
  rmSync(folder, { recursive: true });
  const [gone] = await list(me);
  expect(gone).toMatchObject({ filesLeft: "changed", missing: "folder" });
  expect(gone).not.toHaveProperty("path");
});

it("#6133: with .removed deleted by hand the bots folder is missing, and one made since isn't the bot's", async () => {
  const { first, me, botId, bots, folder } = await setup();
  first.clock.advance(1000);
  const other = await bot(me, "Pens");
  const entry = join(bots, ".removed", `${botId}-${first.clock.now()}`);
  disk.held = entry;
  await remove(me, botId, "Notes", true);
  disk.held = "";
  rmSync(join(bots, ".removed"), { recursive: true });
  const [left] = await list(me);
  expect(left).toMatchObject({ filesLeft: "busy", missing: "bots" });
  expect(await finish(me, left!.id)).toEqual({ filesLeft: "unavailable" });
  expect(await list(me)).toMatchObject([{ filesLeft: "unavailable", missing: "bots" }]);
  // A new `.removed` can't say that the old one's folder is gone.
  await remove(me, other, "Pens", false);
  expect(await finish(me, left!.id)).toEqual({ filesLeft: "changed" });
  expect(await list(me)).toMatchObject([{ filesLeft: "changed", missing: "folder" }]);
  expect(existsSync(folder)).toBe(false);
});

it("#6133: a bot whose deletion failed can't be put back, dismissed or not", async () => {
  const { first, home, me, botId, folder, again } = await setup();
  await remove(me, botId, "Notes", false);
  await first.close();
  await before(home, [{ kind: "bot.purge", botId }]);
  // Some of its files went before that failed.
  rmSync(join(folder, "sheet.csv"));
  const { me: them } = await again();
  const undo = () => them.client.command("bot.restore", { botId });
  const refused = "Deleting that bot didn't finish, so it can't be put back.";
  await expect(undo()).rejects.toThrow(refused);
  expect(await list(them)).toHaveLength(1);
  await them.apply({ type: "dismissDeletion", id: basename(folder) });
  await expect(undo()).rejects.toThrow(refused);
  expect(existsSync(join(folder, "bot.json"))).toBe(true);
});

it("#6133: where there's a Trash the list says so, and Delete that the folder is in it", async () => {
  const { first, home, me, botId, again } = await setup();
  await remove(me, botId, "Notes", false);
  await first.close();
  await before(home, [{ kind: "bot.purge", botId }]);
  const own = tempDir("trash-home-");
  const trash = { platform: "darwin" as const, home: own, env: {} };
  const without = await again(trash);
  const [left] = await list(without.me);
  expect(left).not.toHaveProperty("trash");
  await without.next.close();
  mkdirSync(join(own, ".Trash"));
  const { me: them } = await again(trash);
  expect(await list(them)).toMatchObject([{ id: left!.id, trash: true }]);
  expect(await finish(them, left!.id)).toEqual({ folder: "trash" });
  expect(readFileSync(join(own, ".Trash", botId, "sheet.csv"), "utf8")).toBe("Mine");
  expect(await list(them)).toEqual([]);
});

it("#6133: only the people who may delete a bot see what is left of one, or may finish it", async () => {
  const { first, home, me, botId, folder } = await setup();
  disk.held = folder;
  await remove(me, botId, "Notes", true);
  const [left] = await list(me);
  await first.close();
  const path = join(home, "record.sqlite");
  const record = openRecord(path, { botsRoot: join(home, "bots") });
  const db = new DatabaseSync(path);
  const all = ["read", "operate", "manage"] as const;
  const devices = { manager: "", member: "", nobody: "" };
  addPerson(db, "kit", "manager");
  addPerson(db, "sam", "member");
  devices.manager = addDevice(record, db, "kit", [...all]);
  devices.member = addDevice(record, db, "sam", [...all]);
  devices.nobody = addDevice(record, db, null, [...all]);
  db.close();
  record.close();
  const next = await engine([], { home });
  const as = async (credential: string) => {
    const them = await peer(next.address, { credential });
    await connected(them.client);
    return them;
  };
  disk.held = "";
  const id = left!.id;
  const member = await as(devices.member);
  await expect(member.client.read("bots.unfinished", {})).rejects.toThrow();
  await expect(member.client.call("bots.unfinished.delete", { id })).rejects.toThrow();
  const nobody = await as(devices.nobody);
  expect(await nobody.client.read("bots.unfinished", {})).toEqual([]);
  await expect(nobody.client.call("bots.unfinished.delete", { id })).rejects.toThrow();
  await expect(nobody.client.call("bots.unfinished.dismiss", { id })).rejects.toThrow();
  expect(existsSync(folder)).toBe(true);
  const manager = await as(devices.manager);
  expect(await list(manager)).toMatchObject([{ name: "Notes", path: folder }]);
  expect(await finish(manager, id)).toEqual({ folder: "deleted" });
  expect(existsSync(folder)).toBe(false);
});

/** An engine on `home` that an update still watches, and what the update writes as it decides. */
async function undecided(home: string) {
  const root = join(tempDir("program-"), "program");
  for (const version of ["1.0.0", "2.0.0"]) mkdirSync(join(root, version), { recursive: true });
  symlinkSync("2.0.0", join(root, "current"), "junction");
  const since = processStartedAt(process.pid);
  writeFileSync(join(root, UPDATE_LOCK), `${process.pid}${since ? ` ${since}` : ""}\n`);
  const update = { from: "1.0.0", to: "2.0.0", kept: undefined, home, schema: SCHEMA_VERSION };
  const pending = { ...update, migrates: false as const };
  writeSwitch(pending);
  const next = await engine([], { home, program: { version: "2.0.0", programRoot: root } });
  const them = await peer(next.address);
  await connected(them.client);
  const decide = () => {
    retireSwitch(home, pending);
    next.clock.advance(ACTIVATION_LOOK_MS);
  };
  return { clock: next.clock, me: them, decide };
}

it("#6133: a list asked for while an update is still watched has what that start's own try came to", async () => {
  const { first, home, me, botId, folder } = await setup();
  disk.held = folder;
  await remove(me, botId, "Notes", true);
  await first.close();
  disk.held = "";
  const { me: them, decide } = await undecided(home);
  const asked = list(them);
  // Answered after it was taken.
  await them.apply({ type: "listDeletedBots" });
  expect(existsSync(folder)).toBe(true);
  decide();
  expect(await asked).toEqual([]);
  expect(existsSync(folder)).toBe(false);
});

it("#6133: while an update of the engine isn't decided, Delete and Dismiss wait, and the list still answers", async () => {
  const { first, home, me, botId, folder } = await setup();
  first.clock.advance(1000);
  const other = await bot(me, "Pens");
  const pens = join(home, "bots", ".removed", `${other}-${first.clock.now()}`);
  for (const [id, name, held] of [
    [botId, "Notes", join(home, "bots", ".removed", `${botId}-${first.clock.now()}`)],
    [other, "Pens", pens],
  ] as const) {
    disk.held = held;
    expect(await remove(me, id, name, true)).toMatchObject({ filesLeft: "busy" });
  }
  await first.close();
  disk.held = "";
  expect(existsSync(folder)).toBe(false);
  const { clock, me: them, decide } = await undecided(home);

  let left: UnfinishedDeletion[] = [];
  void list(them).then((read) => void (left = read));
  await them.apply({ type: "listDeletedBots" });
  expect(left).toEqual([]);
  clock.advance(DECIDES_MS);
  await vi.waitFor(() => expect(left.map(({ name }) => name)).toEqual(["Notes", "Pens"]));
  const answers: unknown[] = [];
  const pressed = finish(them, left[0]!.id).then((said) => answers.push(said));
  const dismissed = them
    .apply({ type: "dismissDeletion", id: left[1]!.id })
    .then(() => answers.push("dismissed"));
  // Answered after both were taken.
  expect(await list(them)).toEqual(left);
  expect(answers).toEqual([]);
  for (const { path } of left) expect(readFileSync(join(path!, "bot.json"), "utf8")).toBeTruthy();

  decide();
  await Promise.all([pressed, dismissed]);
  // The start's own try finished it, which the press is told.
  expect(answers).toHaveLength(2);
  expect(answers).toContainEqual({});
  for (const { path } of left) expect(existsSync(path!)).toBe(false);
  expect(await list(them)).toEqual([]);
});

it("#6133: Delete in a window that still shows a deletion another window dismissed isn't said to be done", async () => {
  const { first, me, botId, folder } = await setup();
  disk.held = folder;
  await remove(me, botId, "Notes", true);
  disk.held = "";
  const other = await peer(first.address);
  await connected(other.client);
  const [left] = await list(other);
  renameSync(folder, `${folder}-old`);
  mkdirSync(folder);
  writeFileSync(join(folder, "keep"), "New");
  expect(await finish(me, left!.id)).toEqual({ filesLeft: "changed" });
  await me.apply({ type: "dismissDeletion", id: left!.id });
  await expect(finish(other, left!.id)).rejects.toThrow(UNLISTED);
  // Nor by the folder's own name, or one that never was.
  await expect(finish(other, basename(folder))).rejects.toThrow(UNLISTED);
  await expect(finish(other, "never-1")).rejects.toThrow(UNLISTED);
  expect(readFileSync(join(`${folder}-old`, "sheet.csv"), "utf8")).toBe("Mine");
  expect(readFileSync(join(folder, "keep"), "utf8")).toBe("New");
});

it("#6133: a Delete whose end the record can't take is refused, and can be pressed again", async () => {
  const { first, home, me, botId, folder, again } = await setup();
  await remove(me, botId, "Notes", false);
  await first.close();
  await before(home, [{ kind: "bot.purge", botId }]);
  // It takes no word of a deletion until that press has ended.
  const db = new DatabaseSync(join(home, "record.sqlite"));
  db.exec(`CREATE TRIGGER no_word BEFORE INSERT ON events WHEN NEW.kind = 'bot.purged'
    AND NOT EXISTS (SELECT 1 FROM events WHERE command_id LIKE 'unfinished:%:end')
    BEGIN SELECT RAISE(ABORT, 'no room'); END`);
  db.close();
  const { next, me: them } = await again();
  const id = basename(folder);
  const said = finish(them, id).catch(String);
  const ends = new Promise((resolve) => setTimeout(resolve, 5000, "It doesn't end."));
  expect(await Promise.race([said, ends])).toContain("The bot couldn't be deleted. Try again.");
  const [left, ...rest] = await list(them);
  expect(rest).toEqual([]);
  expect(left).toEqual({ id, name: "Notes", botId, missing: "folder" });
  expect(await finish(them, id)).toEqual({});
  expect(await list(them)).toEqual([]);
  await next.close();
  expect([counted(home, "bots"), counted(home, "tasks")]).toEqual([0, 0]);
});

it("#6133: a bot whose deletion failed can't be put back after another bot's Undo either", async () => {
  const { first, home, me, botId, bots, again } = await setup();
  first.clock.advance(1000);
  const other = await bot(me, "Pens");
  const folder = join(bots, ".removed", `${botId}-${first.clock.now()}`);
  await remove(me, botId, "Notes", false);
  first.clock.advance(1000);
  await remove(me, other, "Pens", false);
  await first.close();
  await before(home, [
    { kind: "bot.purge", botId },
    { kind: "bot.restore", botId: other },
  ]);
  // Some of its files went before that failed.
  rmSync(join(folder, "sheet.csv"));
  const { me: them } = await again();
  await expect(them.client.command("bot.restore", { botId })).rejects.toThrow(
    "Deleting that bot didn't finish, so it can't be put back.",
  );
  expect(existsSync(join(folder, "bot.json"))).toBe(true);
  // One whose Undo alone failed can be, though another's deletion failed.
  await them.client.command("bot.restore", { botId: other });
  await vi.waitFor(() => expect(existsSync(join(bots, other, "bot.json"))).toBe(true));
});
