import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type * as Fs from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { hashText } from "../../src/bots/files.ts";
import { createBot } from "../../src/bots/index.ts";
import { botCallers, botReaders } from "../../src/bots/work.ts";
import { listMemory, listProfile } from "../../src/memory/index.ts";
import { recordPath, testRecord } from "../helpers.ts";
import { manualClock, owner, serve } from "../socket.ts";

const disk = vi.hoisted(() => ({
  replacing: undefined as ((path: string) => void) | undefined,
  held: undefined as string | undefined,
}));
vi.mock("node:fs", async (load) => {
  const fs = await load<typeof Fs>();
  return {
    ...fs,
    openSync(...args: Parameters<typeof fs.openSync>) {
      if (args[0] === disk.held) throw Object.assign(new Error("held"), { code: "EBUSY" });
      return fs.openSync(...args);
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
  const read = () => readFileSync(path, "utf8");
  const memory = () =>
    name === "profile/USER.md"
      ? listProfile({ record, botsRoot, profile }).items
      : listMemory({ record, botsRoot }, botId).items;
  return {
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
    ping,
    read,
    save,
    server,
  };
}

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
  expect(await e.save()).toMatchObject({ ok: true });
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
        ? "Bot bot-1: ENOSPC."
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
    const separate = await other.call("bot.file.write", {
      botId,
      name: "AGENTS.md",
      hash: hashText(""),
      text,
    });
    expect(separate.ok).toBe(true);
    e.clock.advance(100);
    expect(await remove).toMatchObject({ ok: true });
    expect(await add).toMatchObject({ ok: true });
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

it.each(["unreadable folder identity", "new record", "new folder with copied settings"])(
  "#6117: a delayed save refuses an unproved bot after a change to its %s",
  async (change) => {
    const e = await setUp("MEMORY.md", "EBUSY");
    const saved = e.save();
    await e.ping();
    if (change === "unreadable folder identity") {
      disk.held = join(e.botsRoot, botId, "bot.json");
    } else if (change === "new record") {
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
    disk.held = undefined;
    for (let n = 0; n < 4; n++) e.clock.advance(100);
    expect(await saved).toMatchObject({ ok: false });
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
  expect(await first).toMatchObject({ ok: true });
  expect(await second).toMatchObject({ ok: false, reason: "stale" });
  expect(await third).toMatchObject({ ok: true });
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
  expect(await first).toMatchObject({ ok: true });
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
  expect(await e.save()).toMatchObject({
    ok: false,
    reason: "Another save is still waiting for this file. Try again.",
  });
  expect(e.attempts).toEqual([0]);
  e.clock.advance(100);
  const replies = await Promise.all(waiting);
  expect(replies.filter((reply) => reply.ok)).toHaveLength(1);
  expect(replies.slice(1).every((reply) => reply.reason === "stale")).toBe(true);
  expect(await e.peer.call("bot.memory.add", { botId, scope: "bot", text: "Last." })).toMatchObject(
    { ok: true },
  );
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
  expect(await profile).toMatchObject({ ok: true });
  expect(await edited).toMatchObject({ ok: true });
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
  expect(await removed).toMatchObject({ ok: true });
  expect(await added).toMatchObject({ ok: true });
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
  expect(await first).toMatchObject({ ok: false });
  expect(await second).toMatchObject({ ok: false });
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
  expect(await archive).toMatchObject({ ok: true });
  expect(await edit).toMatchObject({ ok: true });
  expect(during).toBe(before);
  expect(readFileSync(memory, "utf8")).toBe(text);
  expect(e.read().startsWith(text)).toBe(true);
  expect(e.read().match(/<!-- archived /g)).toHaveLength(1);
});

it("#6117: a held replacement keeps its place ahead of a later archive write", async () => {
  const e = await setUp("MEMORY.md", "EBUSY");
  const name = "archive/memory.md";
  const archive = join(e.botsRoot, botId, name);
  mkdirSync(dirname(archive), { recursive: true });
  writeFileSync(archive, before);
  const edit = e.peer.call("bot.memory.item", { botId, id: e.memory()[0]!.id, text });
  await e.ping();
  const replace = e.peer.call("bot.file.write", { botId, name, hash: hashText(before), text });
  await e.ping();
  e.clock.advance(100);
  expect(await edit).toMatchObject({ ok: true });
  expect(await replace).toMatchObject({ ok: false, reason: "stale" });
  expect(readFileSync(archive, "utf8").startsWith(before)).toBe(true);
});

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
    expect(await edit).toMatchObject({ ok: true });
    expect(await add).toMatchObject({ ok: true });
    expect(during).toContain("New profile item.");
  },
);
