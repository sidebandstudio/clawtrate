import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import type * as Fs from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { hashText } from "../../src/bots/files.ts";
import { addSkillFile, createBot } from "../../src/bots/index.ts";
import { botCallers, botReaders } from "../../src/bots/work.ts";
import { listMemory, listProfile, watchMemory } from "../../src/memory/index.ts";
import { createTask, recordPath, testAccess, testRecord } from "../helpers.ts";
import { manualClock, owner, serve } from "../socket.ts";

const disk = vi.hoisted(() => ({
  replacing: undefined as ((path: string) => void) | undefined,
  held: undefined as string | undefined,
  /** Held for one opening alone. */
  heldOnce: undefined as string | undefined,
  /** What nothing can be looked up at. */
  closed: undefined as string | undefined,
  /** Where no new file can be made. */
  noNew: undefined as string | undefined,
  /** What a link to a new file's name fails with. */
  linking: undefined as string | undefined,
  /** What can't be removed. */
  stuck: undefined as ((path: string) => boolean) | undefined,
}));
vi.mock("node:fs", async (load) => {
  const fs = await load<typeof Fs>();
  return {
    ...fs,
    lstatSync(...args: Parameters<typeof fs.lstatSync>) {
      if (args[0] === disk.closed) throw Object.assign(new Error("closed"), { code: "EACCES" });
      return fs.lstatSync(...args);
    },
    openSync(...args: Parameters<typeof fs.openSync>) {
      if (dirname(String(args[0])) === disk.noNew && Number(args[1]) & fs.constants.O_CREAT)
        throw Object.assign(new Error("not allowed"), { code: "EACCES" });
      const once = args[0] === disk.heldOnce;
      if (once) disk.heldOnce = undefined;
      if (once || args[0] === disk.held) throw Object.assign(new Error("held"), { code: "EBUSY" });
      return fs.openSync(...args);
    },
    rmSync(...args: Parameters<typeof fs.rmSync>) {
      if (args[0] === disk.held) throw Object.assign(new Error("held"), { code: "EBUSY" });
      fs.rmSync(...args);
    },
    linkSync(from: Fs.PathLike, to: Fs.PathLike) {
      if (disk.linking) throw Object.assign(new Error("no link"), { code: disk.linking });
      fs.linkSync(from, to);
    },
    rmdirSync(path: Fs.PathLike) {
      if (disk.stuck?.(String(path))) throw Object.assign(new Error("held"), { code: "EBUSY" });
      fs.rmdirSync(path);
    },
    unlinkSync(path: Fs.PathLike) {
      if (disk.stuck?.(String(path))) throw Object.assign(new Error("held"), { code: "EBUSY" });
      fs.unlinkSync(path);
    },
    renameSync(from: Fs.PathLike, to: Fs.PathLike) {
      disk.replacing?.(String(to));
      fs.renameSync(from, to);
    },
  };
});
afterEach(() => {
  disk.replacing = undefined;
  disk.held = undefined;
  disk.heldOnce = undefined;
  disk.closed = undefined;
  disk.noNew = undefined;
  disk.linking = undefined;
  disk.stuck = undefined;
});

const botId = "bot-1";
const before = "Keep this.\n";
const text = "Keep that.\n";

async function setUp(name: string, ...failures: string[]) {
  const db = recordPath();
  const record = testRecord(db);
  const botsRoot = tempDir("held-saves-");
  createBot(botsRoot, { id: botId, name: "Bot", agent: "codex", at: 0 });
  const profile = tempDir("held-profile-");
  const path = name === "profile/USER.md" ? join(profile, "USER.md") : join(botsRoot, botId, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, before);
  const files = () => readdirSync(dirname(path)).sort();
  const original = files();
  const clock = manualClock();
  const server = await serve(record, {
    clock,
    callers: botCallers({ record, botsRoot, profile }),
    readers: botReaders({ record, botsRoot, profile }),
  });
  const peer = await owner(server.port);
  const attempts: number[] = [];
  disk.replacing = (target) => {
    if (target !== path) return;
    attempts.push(clock.now());
    const code = failures.shift();
    if (code) throw Object.assign(new Error(`${code}: rename to ${path}`), { code });
  };
  const save = () => peer.call("bot.file.write", { botId, name, text, hash: hashText(before) });
  const ping = async (who = peer) => {
    who.send({ t: "ping" });
    expect(await who.next()).toEqual({ t: "pong" });
  };
  // Calls that should have finished must answer before the next pong, without another timer.
  const answered = async <T>(call: Promise<T>, who = peer) => {
    await ping(who);
    const result = await Promise.race([call, Promise.resolve(undefined)]);
    expect(result, "The save was still waiting after the next pong.").toBeDefined();
    return result!;
  };
  const read = () => readFileSync(path, "utf8");
  const memory = () =>
    name === "profile/USER.md"
      ? listProfile({ record, botsRoot, profile }).items
      : listMemory({ record, botsRoot }, botId).items;
  return {
    answered,
    attempts,
    botsRoot,
    clock,
    db,
    files,
    memory,
    original,
    path,
    peer,
    profile,
    record,
    ping,
    read,
    save,
    server,
  };
}

it.each(["free", "held", "saved again"])(
  "#6130: a late notes save after chat deletion is refused when the file is %s",
  async (state) => {
    const e = await setUp("memory/tasks/id-1.md", "EBUSY");
    const place = { record: e.record, botsRoot: e.botsRoot };
    const [taskId] = createTask(e.record).receipt.made;
    expect(taskId).toBe("id-1");
    const stop = watchMemory(place, e.clock.now);
    const saved = e.save();
    await e.ping();
    expect(e.attempts).toEqual([0]);
    if (state !== "free") disk.held = e.path;
    e.record.commit({ id: "delete", kind: "task.delete", payload: { taskId }, at: 2000 });
    disk.held = undefined;
    // A new chat with the same title does not take over the old save.
    expect(createTask(e.record, "again", 3000).receipt.made[0]).not.toBe(taskId);
    if (state === "free") expect(e.files()).toEqual([]);
    else expect(e.read()).toBe(before);
    e.clock.advance(100);
    expect(await saved).toMatchObject({
      ok: false,
      reason: "This chat was deleted. Your changes weren't saved.",
    });
    expect(e.attempts).toEqual([0]);
    if (state === "saved again") expect(await e.answered(e.save())).toMatchObject({ ok: true });
    stop();
    watchMemory({ ...place, record: testRecord(e.db) }, e.clock.now)();
    if (state === "saved again") expect(e.read()).toBe(text);
    else expect(e.files()).toEqual([]);
  },
);

it("#6130: a waiting notes save finishes while the same chat exists", async () => {
  const e = await setUp("memory/tasks/id-1.md", "EBUSY");
  expect(createTask(e.record).receipt.made[0]).toBe("id-1");
  const saved = e.save();
  await e.ping();
  expect(e.attempts).toEqual([0]);
  e.clock.advance(100);
  expect(await saved).toMatchObject({ ok: true });
  expect(e.read()).toBe(text);
});

it("#6377: a chat's notes save that waited behind another one goes through once its turn comes", async () => {
  const e = await setUp("memory/tasks/id-1.md", "EBUSY");
  expect(createTask(e.record).receipt.made[0]).toBe("id-1");
  const first = e.save();
  await e.ping();
  const next = "Keep both.\n";
  const name = "memory/tasks/id-1.md";
  const second = e.peer.call("bot.file.write", { botId, name, text: next, hash: hashText(text) });
  await e.ping();
  // It waits for the first one, and was not tried on the file yet.
  expect(e.attempts).toEqual([0]);
  e.clock.advance(100);
  expect(await first).toMatchObject({ ok: true });
  e.clock.advance(100);
  expect(await second).toMatchObject({ ok: true });
  expect(e.read()).toBe(next);
});

it.each(["MEMORY.md", "AGENTS.md", "skills/notes/SKILL.md"])(
  "#6117: saving %s waits for another program to let go while the engine still answers",
  async (name) => {
    const e = await setUp(name, "EBUSY", "EPERM", "EACCES");
    const saved = e.save();
    await e.ping();
    for (let n = 0; n < 3; n++) {
      expect(e.read()).toBe(before);
      expect(e.files()).toEqual(e.original);
      e.clock.advance(99);
      expect(e.attempts).toHaveLength(n + 1);
      e.clock.advance(1);
      expect(e.attempts).toHaveLength(n + 2);
    }
    expect(await saved).toMatchObject({ ok: true, value: { hash: hashText(text) } });
    expect(e.attempts).toEqual([0, 100, 200, 300]);
    expect(e.read()).toBe(text);
  },
);

/** Names a held file: another program surely has it, or may have it. */
const HELD = "Another program has this file open. Close it and try again.";
const MAY_BE_HELD =
  "Another program may have this file open. Close it and try again, or check your permission to edit it.";

const NOT_KNOWN = "It isn't known whether this was done. Check before you try again.";

/** `path` isn't there, and taking its place fails with each of `codes` in turn. When that was tried. */
function newFile(e: Awaited<ReturnType<typeof setUp>>, path: string, ...codes: string[]) {
  const attempts: number[] = [];
  disk.replacing = (target) => {
    if (target !== path) return;
    expect(existsSync(path)).toBe(false);
    attempts.push(e.clock.now());
    const code = codes.shift();
    if (code) throw Object.assign(new Error(`${code}: rename to ${path}`), { code });
  };
  return attempts;
}

it.each(["USER.md", "skills/tide/SKILL.md", "profile/USER.md"])(
  "#6117: a new %s waits for another program to let go, and is saved once",
  async (name) => {
    const e = await setUp("MEMORY.md");
    const inProfile = name === "profile/USER.md";
    const path = inProfile ? join(e.profile, "USER.md") : join(e.botsRoot, botId, name);
    const attempts = newFile(e, path, "EBUSY", "EPERM", "EACCES");
    const saved = inProfile
      ? e.peer.call("profile.memory.add", { text: "Likes tea." })
      : e.peer.call("bot.file.write", { botId, name, text, hash: null });
    await e.ping();
    for (let n = 0; n < 3; n++) {
      // Nothing half made stays beside it.
      expect(readdirSync(dirname(path)).filter((each) => each.includes("USER.md."))).toEqual([]);
      e.clock.advance(100);
    }
    expect(await saved).toMatchObject({ ok: true });
    expect(attempts).toEqual([0, 100, 200, 300]);
    expect(readFileSync(path, "utf8")).toBe(inProfile ? "- Likes tea.\n" : text);
  },
);

it.each([
  ["EBUSY", HELD],
  ["EPERM", MAY_BE_HELD],
  ["EACCES", MAY_BE_HELD],
])("#6117: a new file still held with %s after half a second says so", async (code, reason) => {
  const e = await setUp("MEMORY.md");
  const path = join(e.botsRoot, botId, "USER.md");
  const attempts = newFile(e, path, ...Array<string>(6).fill(code));
  const payload = { botId, name: "USER.md", text, hash: null };
  const saved = e.peer.call("bot.file.write", payload);
  await e.ping();
  for (let n = 0; n < 5; n++) e.clock.advance(100);
  expect(await saved).toMatchObject({ ok: false, reason });
  expect(attempts).toEqual([0, 100, 200, 300, 400, 500]);
  expect(existsSync(path)).toBe(false);
  expect(e.files()).toEqual(e.original);
  expect(await e.answered(e.peer.call("bot.file.write", payload))).toMatchObject({ ok: true });
});

/** Add skill, as the app sends it, while its file is held with each of `codes` in turn. */
async function addsSkill(...codes: string[]) {
  const e = await setUp("MEMORY.md");
  const folder = join(e.botsRoot, botId, "skills/tide");
  const file = join(folder, "SKILL.md");
  const attempts = newFile(e, file, ...codes);
  const skill = { botId, name: "tide", description: "Read the tide table", text: "Steps." };
  const add = () => e.peer.call("bot.skill.add", skill);
  /** Another half second, a try each tenth. */
  const wait = async (tries = 5) => {
    await e.ping();
    for (let n = 0; n < tries; n++) e.clock.advance(100);
  };
  return { ...e, folder, file, attempts, add, wait };
}
const TAKEN = "This bot already has a skill named tide. Choose another name.";

it("#6117: Add skill waits for another program to let go, and makes the skill once", async () => {
  const e = await addsSkill("EBUSY", "EPERM", "EACCES");
  const added = e.add();
  await e.ping();
  for (let n = 0; n < 3; n++) {
    expect(existsSync(e.folder)).toBe(false);
    e.clock.advance(100);
  }
  expect(await added).toMatchObject({ ok: true });
  expect(e.attempts).toEqual([0, 100, 200, 300]);
  expect(readdirSync(e.folder)).toEqual(["SKILL.md"]);
  expect(readFileSync(e.file, "utf8")).toContain("Steps.");
});

it.each([
  ["EBUSY", HELD],
  ["EACCES", MAY_BE_HELD],
])(
  "#6117: a skill whose file is still held with %s after half a second can be added again by its name",
  async (code, reason) => {
    const e = await addsSkill(...Array<string>(6).fill(code));
    const added = e.add();
    await e.wait();
    expect(await added).toMatchObject({ ok: false, reason });
    expect(e.attempts).toHaveLength(6);
    expect(existsSync(e.folder)).toBe(false);
    expect(await e.answered(e.add())).toMatchObject({ ok: true });
    expect(readFileSync(e.file, "utf8")).toContain("Steps.");
  },
);

it("#6117: a skill a full disk has no room for is refused at once, and leaves no folder", async () => {
  const e = await addsSkill("ENOSPC");
  expect(await e.answered(e.add())).toMatchObject({ ok: false });
  expect(e.attempts).toEqual([0]);
  expect(existsSync(e.folder)).toBe(false);
  expect(await e.answered(e.add())).toMatchObject({ ok: true });
});

it.each([
  ["empty", []],
  ["with a file", ["notes.md"]],
])("#6117: Add skill leaves a folder of that name alone, %s", async (_, inIt) => {
  const e = await addsSkill();
  const make = () => {
    mkdirSync(e.folder, { recursive: true });
    for (const name of inIt) writeFileSync(join(e.folder, name), before);
  };
  // One that was there before.
  make();
  expect(await e.answered(e.add())).toMatchObject({ ok: false, reason: TAKEN });
  expect(readdirSync(e.folder)).toEqual(inIt);
  expect(e.attempts).toEqual([]);
});

it("#6117: Add skill leaves a folder alone that came while its file was held", async () => {
  const e = await addsSkill("EBUSY");
  const added = e.add();
  await e.ping();
  mkdirSync(e.folder);
  e.clock.advance(100);
  expect(await added).toMatchObject({ ok: false, reason: TAKEN });
  expect(readdirSync(e.folder)).toEqual([]);
  expect(e.attempts).toEqual([0]);
});

it.each([
  ["the folder", (path: string) => path.endsWith("tide")],
  ["the half-made file", (path: string) => path.endsWith(".tmp")],
])("#6117: Add skill goes on in its own folder when %s can't be removed", async (_, stuck) => {
  const e = await addsSkill("EBUSY", "EBUSY");
  disk.stuck = stuck;
  const added = e.add();
  await e.ping();
  expect(existsSync(e.folder)).toBe(true);
  await e.wait(2);
  expect(await added).toMatchObject({ ok: true });
  expect(e.attempts).toEqual([0, 100, 200]);
  expect(readFileSync(e.file, "utf8")).toContain("Steps.");
});

it("#6117: a folder Add skill couldn't remove goes with a later try, but not with a file in it", async () => {
  for (const inIt of [[], ["notes.md"]]) {
    const e = await addsSkill(...Array<string>(6).fill("EBUSY"));
    disk.stuck = (path) => path === e.folder;
    const added = e.add();
    await e.ping();
    for (const name of inIt) writeFileSync(join(e.folder, name), before);
    disk.stuck = undefined;
    await e.wait();
    expect(await added).toMatchObject({ ok: false, reason: HELD });
    expect(existsSync(e.folder)).toBe(inIt.length > 0);
    if (inIt.length > 0) expect(readdirSync(e.folder)).toEqual(inIt);
  }
});

it("#6117: a held Add skill leaves another folder alone that took the place of its own", async () => {
  const e = await addsSkill("EBUSY");
  disk.stuck = (path) => path === e.folder;
  const added = e.add();
  await e.ping();
  renameSync(e.folder, join(e.botsRoot, "moved"));
  mkdirSync(e.folder);
  disk.stuck = undefined;
  e.clock.advance(100);
  expect(await added).toMatchObject({ ok: false, reason: TAKEN });
  expect(readdirSync(e.folder)).toEqual([]);
});

it("#6117: a failed try leaves an empty folder alone that it didn't make", async () => {
  const e = await addsSkill("EBUSY", "EBUSY");
  const failing = disk.replacing!;
  // Another one took the place of its own as its file got its name.
  disk.replacing = (target) => {
    if (target === e.file) {
      renameSync(e.folder, join(e.botsRoot, "moved"));
      mkdirSync(e.folder);
    }
    failing(target);
  };
  expect(await e.answered(e.add())).toMatchObject({ ok: false });
  expect(readdirSync(e.folder)).toEqual([]);
  // One that was there before.
  disk.replacing = failing;
  const parts = ["skills", "tide", "SKILL.md"];
  const add = () => addSkillFile(e.botsRoot, botId, parts, Buffer.from(text), undefined, false, {});
  expect(add).toThrow();
  expect(readdirSync(e.folder)).toEqual([]);
  expect(e.attempts).toEqual([0, 0]);
});

it("#6117: a held Add skill never writes to a different bot with the same ID", async () => {
  const e = await addsSkill("EBUSY");
  const added = e.add();
  await e.ping();
  renameSync(join(e.botsRoot, botId), join(e.botsRoot, "old"));
  createBot(e.botsRoot, { id: botId, name: "Bot", agent: "codex", at: 1 });
  e.clock.advance(100);
  expect(await added).toMatchObject({ ok: false });
  expect(e.attempts).toEqual([0]);
  expect(existsSync(e.folder)).toBe(false);
});

it("#6117: a new file in a folder that allows none, or on a full disk, is refused at once as before", async () => {
  const e = await setUp("MEMORY.md");
  const path = join(e.botsRoot, botId, "USER.md");
  const save = () => e.peer.call("bot.file.write", { botId, name: "USER.md", text, hash: null });
  const attempts = newFile(e, path, "ENOSPC");
  disk.noNew = dirname(path);
  expect(await e.answered(save())).toMatchObject({ ok: false, reason: "Bot bot-1: EACCES." });
  expect(attempts).toEqual([]);
  disk.noNew = undefined;
  expect(await e.answered(save())).toMatchObject({
    ok: false,
    reason: "The computer your bots live on is full. Make some room there, then try again.",
  });
  expect(attempts).toEqual([0]);
  expect(e.files()).toEqual(e.original);
});

it.each([
  ["EPERM", "This disk doesn't allow the link needed to add a file safely."],
  ["EBUSY", NOT_KNOWN],
  ["EACCES", NOT_KNOWN],
])(
  "#6117: a file added only under a free name is refused with %s as before",
  async (code, reason) => {
    const e = await setUp("MEMORY.md");
    disk.linking = code;
    const file = { botId, name: "trip.txt", text, onlyNew: true };
    expect(await e.answered(e.peer.call("bot.reference.add", file))).toMatchObject({
      ok: false,
      reason,
    });
    disk.linking = undefined;
    expect(await e.answered(e.peer.call("bot.reference.add", file))).toMatchObject({ ok: true });
  },
);

it("#6117: a file still held after half a second stays intact and the same edit can be saved later", async () => {
  const e = await setUp("AGENTS.md", ...Array<string>(6).fill("EBUSY"));
  const saved = e.save();
  await e.ping();
  for (let n = 0; n < 5; n++) e.clock.advance(100);
  expect(await saved).toMatchObject({
    ok: false,
    reason: "Another program has this file open. Close it and try again.",
  });
  expect(e.attempts).toEqual([0, 100, 200, 300, 400, 500]);
  expect(e.read()).toBe(before);
  expect(e.files()).toEqual(e.original);
  expect(await e.answered(e.save())).toMatchObject({ ok: true });
  expect(e.read()).toBe(text);
});

it("#6117: a persistent access denial can also mean the person lacks permission", async () => {
  const e = await setUp("AGENTS.md", ...Array<string>(6).fill("EACCES"));
  const saved = e.save();
  await e.ping();
  for (let n = 0; n < 5; n++) e.clock.advance(100);
  expect(await saved).toMatchObject({
    ok: false,
    reason:
      "Another program may have this file open. Close it and try again, or check your permission to edit it.",
  });
  expect(e.attempts).toHaveLength(6);
  expect(e.read()).toBe(before);
});

it("#6117: an exclusive lock can also block the read before a save", async () => {
  const e = await setUp("AGENTS.md");
  disk.held = e.path;
  const saved = e.save();
  await e.ping();
  expect(e.attempts).toEqual([]);
  disk.held = undefined;
  e.clock.advance(100);
  expect(await saved).toMatchObject({ ok: true });
  expect(e.read()).toBe(text);
});

it("#6117: a retry refuses to replace an edit made while the file was held", async () => {
  const e = await setUp("MEMORY.md", "EBUSY");
  const saved = e.save();
  await e.ping();
  writeFileSync(e.path, "A newer edit.");
  e.clock.advance(100);
  expect(await saved).toMatchObject({ ok: false, reason: "stale" });
  expect(e.attempts).toEqual([0]);
  expect(e.read()).toBe("A newer edit.");
});

it("#6117: adding a memory retries the held file and saves the new item once", async () => {
  const e = await setUp("MEMORY.md", "EBUSY");
  const saved = e.peer.call("bot.memory.add", { botId, scope: "bot", text: "Another item." });
  await e.ping();
  e.clock.advance(100);
  expect(await saved).toMatchObject({ ok: true });
  expect(e.read().match(/Another item\./g)).toHaveLength(1);
  expect(e.attempts).toEqual([0, 100]);
});

it("#6117: editing a memory retries without losing another item saved in the meantime", async () => {
  const e = await setUp("MEMORY.md", "EBUSY");
  const id = e.memory()[0]!.id;
  const saved = e.peer.call("bot.memory.item", { botId, id, text });
  await e.ping();
  writeFileSync(e.path, `${before}\n- Another item.\n`);
  e.clock.advance(100);
  expect(await saved).toMatchObject({ ok: true });
  expect(e.read()).toBe(`${text}\n- Another item.\n`);
  expect(e.attempts).toEqual([0, 100]);
});

it.each(["bot", "profile"])(
  "#6382: an edit of a note's source in a held %s file is tried again, and saved once",
  async (whose) => {
    const e = await setUp(whose === "bot" ? "MEMORY.md" : "profile/USER.md", "EBUSY");
    const { id, revision } = e.memory()[0]!;
    const saved = e.peer.call(`${whose}.memory.edit`, { botId, id, revision, text });
    await e.ping();
    e.clock.advance(100);
    expect(await saved).toMatchObject({ ok: true });
    expect(e.attempts).toEqual([0, 100]);
    expect(e.read()).toBe(text);
  },
);

it.each(["bot", "profile"])(
  "#6390: a Forget of a note in a held %s file is tried again, and its Undo still puts it back",
  async (whose) => {
    const e = await setUp(whose === "bot" ? "MEMORY.md" : "profile/USER.md", "EBUSY");
    const { id, revision } = e.memory()[0]!;
    const removed = e.peer.call(`${whose}.memory.remove`, { botId, id, revision });
    await e.ping();
    e.clock.advance(100);
    const answer = await removed;
    expect(answer).toMatchObject({ ok: true });
    expect(e.attempts).toEqual([0, 100]);
    expect(e.read()).toBe("");
    const cut = (answer as unknown as { value: { undo: string; text: string } }).value;
    const back = await e.peer.call(`${whose}.memory.put-back`, { botId, ...cut });
    expect(back).toMatchObject({ ok: true });
    expect(e.read()).toBe(before);
  },
);

it.each(["add", "item"])("#6117: profile.memory.%s retries the same held profile", async (kind) => {
  const e = await setUp("profile/USER.md", "EBUSY");
  const payload = kind === "add" ? { text } : { id: e.memory()[0]!.id, text };
  const saved = e.peer.call(`profile.memory.${kind}`, payload);
  await e.ping();
  e.clock.advance(100);
  expect(await saved).toMatchObject({ ok: true });
  expect(e.attempts).toEqual([0, 100]);
  expect(e.read()).toBe(kind === "add" ? `${before}\n- ${text}` : text);
});

it.each(["EBUSY", "EACCES", "ENOSPC"])(
  "#6117: after %s and a failed archive rollback, the memory edit stops with the right reason",
  async (code) => {
    const e = await setUp("MEMORY.md", code);
    const archive = join(dirname(e.path), "archive", "memory.md");
    let writes = 0;
    const replacing = disk.replacing!;
    disk.replacing = (target) => {
      if (target === archive && ++writes === 2) {
        throw Object.assign(new Error("held"), { code: "EBUSY" });
      }
      replacing(target);
    };
    const saved = e.peer.call("bot.memory.item", { botId, id: e.memory()[0]!.id, text });
    await e.ping();
    for (let n = 0; n < 5; n++) e.clock.advance(100);
    expect(readFileSync(archive, "utf8").match(/<!-- archived /g)).toHaveLength(1);
    expect(e.attempts).toEqual([0]);
    expect(e.read()).toBe(before);
    const reason =
      code === "ENOSPC"
        ? "The computer your bots live on is full. Make some room there, then try again."
        : "The memory didn't change, but its archive still has a copy. Close any program using either file and try again.";
    expect(await saved).toMatchObject({ ok: false, reason });
  },
);

it("#6117: a held save ends when its connection closes", async () => {
  const e = await setUp("AGENTS.md", "EBUSY");
  const closed = expect(e.save()).rejects.toThrow("connection closed");
  await e.ping();
  e.peer.socket.close();
  await closed;
  e.clock.advance(100);
  expect(e.attempts).toEqual([0]);
  expect(e.read()).toBe(before);
});

it("#6117: a disk error leaves the original alone without waiting for a lock", async () => {
  const e = await setUp("AGENTS.md", "ENOSPC");
  expect(await e.save()).toMatchObject({ ok: false });
  expect(e.attempts).toEqual([0]);
  expect(e.read()).toBe(before);
  expect(e.files()).toEqual(e.original);
});

it.each(["bot", "profile", "personal"])(
  "#6117: a later add from another peer follows an earlier held removal in %s memory",
  async (scope) => {
    const e = await setUp(scope === "bot" ? "MEMORY.md" : "profile/USER.md", "EBUSY");
    const other = await owner(e.server.port);
    const id = e.memory()[0]!.id;
    const remove = e.peer.call(scope === "profile" ? "profile.memory.item" : "bot.memory.item", {
      botId,
      id,
      text: null,
    });
    await e.ping();
    const add =
      scope === "bot"
        ? other.call("bot.memory.add", { botId, scope, text: before })
        : other.call("profile.memory.add", { text: before });
    await e.ping(other);
    const separate = other.call("bot.file.write", {
      botId,
      name: "AGENTS.md",
      hash: hashText(""),
      text,
    });
    expect(await e.answered(separate, other)).toMatchObject({ ok: true });
    e.clock.advance(100);
    expect(await e.answered(remove)).toMatchObject({ ok: true });
    expect(await e.answered(add, other)).toMatchObject({ ok: true });
    expect(e.memory().map((entry) => entry.text)).toEqual([before.trim()]);
  },
);

it.each(["bot.file.write", "bot.memory.add", "bot.memory.item"])(
  "#6117: a held %s never writes to a different bot with the same ID",
  async (kind) => {
    const e = await setUp("MEMORY.md", "EBUSY");
    const saved = e.peer.call(kind, {
      botId,
      name: "MEMORY.md",
      hash: hashText(before),
      scope: "bot",
      id: e.memory()[0]!.id,
      text,
    });
    await e.ping();
    renameSync(join(e.botsRoot, botId), join(e.botsRoot, "old"));
    createBot(e.botsRoot, { id: botId, name: "Bot", agent: "codex", at: 1 });
    writeFileSync(e.path, before);
    e.clock.advance(100);
    expect(await saved).toMatchObject({ ok: false });
    expect(e.read()).toBe(before);
    expect(e.attempts).toEqual([0]);
  },
);

it("#6117: a delayed save waits for the original bot's settings to become readable", async () => {
  const e = await setUp("MEMORY.md", "EBUSY");
  const saved = e.save();
  await e.ping();
  disk.held = join(e.botsRoot, botId, "bot.json");
  e.clock.advance(100);
  expect(e.attempts).toEqual([0]);
  disk.held = undefined;
  e.clock.advance(100);
  expect(await e.answered(saved)).toMatchObject({ ok: true });
  expect(e.attempts).toEqual([0, 200]);
  expect(e.read()).toBe(text);
});

it("#6117: a skill read still waits when the settings file is held on its retry", async () => {
  const name = "skills/notes/SKILL.md";
  const e = await setUp(name);
  disk.held = e.path;
  e.peer.send({ t: "read", id: "skill", kind: "bot.file", payload: { botId, name } });
  await e.ping();
  disk.held = join(e.botsRoot, botId, "bot.json");
  e.clock.advance(100);
  await e.ping();
  disk.held = undefined;
  e.clock.advance(100);
  e.peer.send({ t: "ping" });
  expect(await e.peer.next()).toMatchObject({ id: "skill", ok: true, value: { text: before } });
  expect(await e.peer.next()).toEqual({ t: "pong" });
});

it("#6117: unreadable bot settings stop a save after its original half second", async () => {
  const e = await setUp("MEMORY.md", "EBUSY");
  e.peer.send({
    t: "call",
    id: "edit",
    kind: "bot.file.write",
    payload: { botId, name: "MEMORY.md", hash: hashText(before), text },
  });
  await e.ping();
  disk.held = join(e.botsRoot, botId, "bot.json");
  for (let n = 0; n < 4; n++) e.clock.advance(100);
  await e.ping();
  e.clock.advance(100);
  e.peer.send({ t: "ping" });
  expect(await e.peer.next()).toMatchObject({
    ok: false,
    id: "edit",
    reason:
      "Clawtrate couldn't verify this bot's settings. Close any program using them and try again.",
  });
  expect(await e.peer.next()).toEqual({ t: "pong" });
  expect(e.attempts).toEqual([0]);
  expect(e.read()).toBe(before);
  disk.held = undefined;
  expect(await e.answered(e.save())).toMatchObject({ ok: true });
});

const NOT_VERIFIED =
  "Clawtrate couldn't verify this bot's settings. Close any program using them and try again.";

it.each([
  ["settings can't be read", "held", "bot.json"],
  ["folder can't be looked at", "closed", "."],
] as const)("#8610: a save while the bot's %s changes nothing", async (_what, how, name) => {
  const e = await setUp("MEMORY.md");
  const access = testAccess(e.record, e.db, botId);
  disk[how] = join(e.botsRoot, botId, name);
  const saved = e.save();
  for (let n = 0; n < 6; n++) {
    await e.ping();
    e.clock.advance(100);
  }
  expect(await e.answered(saved)).toMatchObject({ ok: false, reason: NOT_VERIFIED });
  expect(e.read()).toBe(before);
  // Neither would come back with the folder.
  expect(access()).toEqual({ connection_grants: 1, chat_links: 1 });
  expect(e.record.view((state) => state.bot(botId)?.status)).toBe("ready");
  disk[how] = undefined;
  expect(await e.answered(e.save())).toMatchObject({ ok: true });
  expect(access()).toEqual({ connection_grants: 1, chat_links: 1 });
});

it("#8610: settings held for one look don't let a save into another bot's folder", async () => {
  const e = await setUp("references/list.md");
  const settings = join(e.botsRoot, botId, "bot.json");
  const other = { ...JSON.parse(readFileSync(settings, "utf8")), createdAt: 5 };
  writeFileSync(settings, JSON.stringify(other));
  const add = () => botCallers(e)["bot.reference.add"]!({ botId, name: "list.md", text: "Eggs." });
  disk.heldOnce = settings;
  expect(add()).toEqual({ refused: NOT_VERIFIED });
  expect(disk.heldOnce).toBeUndefined();
  expect(e.read()).toBe(before);
  expect(add()).toEqual({ refused: expect.stringContaining("folder is missing") });
  expect(e.read()).toBe(before);
});

it.each(["new record", "new folder with copied settings"])(
  "#6117: a delayed save refuses an unproved bot after a change to its %s",
  async (change) => {
    const e = await setUp("MEMORY.md", "EBUSY");
    const saved = e.save();
    await e.ping();
    if (change === "new record") {
      const db = new DatabaseSync(e.db);
      try {
        db.exec("UPDATE bots SET bot_sequence = bot_sequence + 1");
      } finally {
        db.close();
      }
    } else {
      renameSync(join(e.botsRoot, botId), join(e.botsRoot, "old"));
      createBot(e.botsRoot, { id: botId, name: "Bot", agent: "codex", at: 0 });
      writeFileSync(e.path, before);
    }
    e.clock.advance(100);
    expect(await e.answered(saved)).toMatchObject({ ok: false, reason: "No such bot." });
    expect(e.read()).toBe(before);
  },
);

it("#6117: reading instructions outside a save answers once even while held", async () => {
  const e = await setUp("AGENTS.md");
  disk.held = e.path;
  e.peer.send({ t: "read", id: "read", kind: "bot.file", payload: { botId, name: "AGENTS.md" } });
  expect(await e.peer.next()).toMatchObject({ id: "read", ok: false });
  disk.held = undefined;
  e.clock.advance(500);
  await e.ping();
});

it("#6117: a synchronous refusal frees the next save in line", async () => {
  const e = await setUp("MEMORY.md", "EBUSY");
  const first = e.save();
  const second = e.save();
  const third = e.peer.call("bot.memory.add", { botId, scope: "bot", text: "Last." });
  await e.ping();
  expect(e.read()).toBe(before);
  e.clock.advance(100);
  expect(await e.answered(Promise.all([first, second, third]))).toMatchObject([
    { ok: true },
    { ok: false, reason: "stale" },
    { ok: true },
  ]);
  expect(e.read()).toBe(`${text}\n- Last.\n`);
});

it("#6117: closing the waiting peer discards its queued save", async () => {
  const e = await setUp("MEMORY.md", "EBUSY");
  const other = await owner(e.server.port);
  const first = e.save();
  await e.ping();
  const queued = other.call("bot.memory.add", { botId, scope: "bot", text: "Later." });
  const closed = expect(queued).rejects.toThrow("connection closed");
  await e.ping(other);
  other.socket.close();
  await closed;
  e.clock.advance(100);
  expect(await e.answered(first)).toMatchObject({ ok: true });
  expect(e.read()).toBe(text);
});

it("#6117: shutdown cancels the held save and its queue", async () => {
  const e = await setUp("MEMORY.md", "EBUSY");
  const first = expect(e.save()).rejects.toThrow("connection closed");
  const second = expect(e.save()).rejects.toThrow("connection closed");
  await e.ping();
  const closed = e.server.close();
  e.clock.advance(100);
  await Promise.all([first, second, closed]);
  expect(e.read()).toBe(before);
  expect(e.attempts).toEqual([0]);
});

it("#6117: a full queue refuses another save and frees its places when the lock clears", async () => {
  const e = await setUp("MEMORY.md", "EBUSY");
  const waiting = Array.from({ length: 32 }, () => e.save());
  expect(await e.answered(e.save())).toMatchObject({
    ok: false,
    reason: "Another save is still waiting for this file. Try again.",
  });
  expect(e.attempts).toEqual([0]);
  e.clock.advance(100);
  const replies = await e.answered(Promise.all(waiting));
  expect(replies.filter((reply) => reply.ok)).toHaveLength(1);
  expect(replies.slice(1).every((reply) => reply.reason === "stale")).toBe(true);
  expect(
    await e.answered(e.peer.call("bot.memory.add", { botId, scope: "bot", text: "Last." })),
  ).toMatchObject({ ok: true });
  expect(e.read()).toBe(`${text}\n- Last.\n`);
});

it("#6117: a pending profile edit leaves a bot's own memory item free to change", async () => {
  const e = await setUp("profile/USER.md", "EBUSY");
  const memory = join(e.botsRoot, botId, "MEMORY.md");
  writeFileSync(memory, before);
  e.peer.send({ t: "read", id: "list", kind: "bot.memory", payload: { botId } });
  const list = await e.peer.next();
  const item = (list.value as { items: { scope: string; id: string }[] }).items.find(
    (entry) => entry.scope === "bot",
  );
  expect(item).toBeDefined();
  const profile = e.peer.call("profile.memory.add", { text: "Add this." });
  await e.ping();
  const edited = e.peer.call("bot.memory.item", { botId, id: item!.id, text });
  await e.ping();
  const during = readFileSync(memory, "utf8");
  e.clock.advance(100);
  expect(await e.answered(profile)).toMatchObject({ ok: true });
  expect(await e.answered(edited)).toMatchObject({ ok: true });
  expect(during).toBe(text);
});

it("#6117: an exclusive lock preserves order before the item can even be read", async () => {
  const e = await setUp("MEMORY.md");
  const id = e.memory()[0]!.id;
  disk.held = e.path;
  const removed = e.peer.call("bot.memory.item", { botId, id, text: null });
  await e.ping();
  disk.held = undefined;
  const added = e.peer.call("bot.memory.add", { botId, scope: "bot", text: before });
  await e.ping();
  e.clock.advance(100);
  expect(await e.answered(removed)).toMatchObject({ ok: true });
  expect(await e.answered(added)).toMatchObject({ ok: true });
  expect(e.memory().map((entry) => entry.text)).toEqual([before.trim()]);
});

it("#6117: a queued edit also needs the original bot when its turn comes", async () => {
  const e = await setUp("MEMORY.md", "EBUSY");
  const first = e.save();
  const second = e.peer.call("bot.memory.add", { botId, scope: "bot", text });
  await e.ping();
  renameSync(join(e.botsRoot, botId), join(e.botsRoot, "old"));
  createBot(e.botsRoot, { id: botId, name: "Bot", agent: "codex", at: 1 });
  writeFileSync(e.path, before);
  e.clock.advance(100);
  expect(await e.answered(first)).toMatchObject({ ok: false });
  expect(await e.answered(second)).toMatchObject({ ok: false });
  expect(e.attempts).toEqual([0]);
  expect(e.read()).toBe(before);
});

it("#6117: an item edit follows an earlier held write to its archive", async () => {
  const e = await setUp("archive/memory.md", "EBUSY");
  const memory = join(e.botsRoot, botId, "MEMORY.md");
  writeFileSync(memory, before);
  const id = e.memory()[0]!.id;
  const other = await owner(e.server.port);
  const archive = e.save();
  await e.ping();
  const edit = other.call("bot.memory.item", { botId, id, text });
  await e.ping(other);
  const during = readFileSync(memory, "utf8");
  e.clock.advance(100);
  expect(await e.answered(archive)).toMatchObject({ ok: true });
  expect(await e.answered(edit, other)).toMatchObject({ ok: true });
  expect(during).toBe(before);
  expect(readFileSync(memory, "utf8")).toBe(text);
  expect(e.read().startsWith(text)).toBe(true);
  expect(e.read().match(/<!-- archived /g)).toHaveLength(1);
});

it.each(["read", "rename"])(
  "#6117: a replacement held at the %s keeps its place ahead of a later archive write",
  async (step) => {
    const e = await setUp("MEMORY.md", ...(step === "rename" ? ["EBUSY"] : []));
    const name = "archive/memory.md";
    const archive = join(e.botsRoot, botId, name);
    mkdirSync(dirname(archive), { recursive: true });
    writeFileSync(archive, before);
    const id = e.memory()[0]!.id;
    if (step === "read") disk.held = e.path;
    const edit = e.peer.call("bot.memory.item", { botId, id, text });
    await e.ping();
    disk.held = undefined;
    const replace = e.peer.call("bot.file.write", { botId, name, hash: hashText(before), text });
    await e.ping();
    e.clock.advance(100);
    expect(await e.answered(Promise.all([edit, replace]))).toMatchObject([
      { ok: true },
      { ok: false, reason: "stale" },
    ]);
    expect(readFileSync(archive, "utf8").startsWith(before)).toBe(true);
  },
);

it.each(["initial read", "retry"])(
  "#6117: a blocked item lookup releases the profile ruled out on the %s",
  async (when) => {
    const e = await setUp("MEMORY.md");
    const id = e.memory()[0]!.id;
    const profile = join(e.profile, "USER.md");
    writeFileSync(profile, before);
    disk.held = when === "retry" ? profile : e.path;
    const edit = e.peer.call("bot.memory.item", { botId, id, text });
    await e.ping();
    if (when === "retry") {
      disk.held = e.path;
      e.clock.advance(100);
    }
    const add = e.peer.call("profile.memory.add", { text: "New profile item." });
    await e.ping();
    const during = readFileSync(profile, "utf8");
    disk.held = undefined;
    e.clock.advance(100);
    expect(await e.answered(edit)).toMatchObject({ ok: true });
    expect(await e.answered(add)).toMatchObject({ ok: true });
    expect(during).toContain("New profile item.");
  },
);

it("#6117: a stale removal cannot erase words added back to a profile it ruled out", async () => {
  const e = await setUp("profile/USER.md");
  const other = await owner(e.server.port);
  writeFileSync(e.path, "Said.\n");
  const id = e.memory()[0]!.id;
  expect(
    await e.answered(other.call("profile.memory.item", { id, text: null }), other),
  ).toMatchObject({ ok: true });
  disk.held = join(e.botsRoot, botId, "MEMORY.md");
  const stale = e.peer.call("bot.memory.item", { botId, id, text: null });
  await e.ping();
  expect(
    await e.answered(other.call("profile.memory.add", { text: "Said." }), other),
  ).toMatchObject({ ok: true });
  expect(e.memory().map((item) => item.text)).toEqual(["Said."]);
  disk.held = undefined;
  e.clock.advance(100);
  expect(await e.answered(stale)).toMatchObject({
    ok: false,
    reason: "That memory changed since it was listed.",
  });
  expect(e.memory().map((item) => item.text)).toEqual(["Said."]);
});
