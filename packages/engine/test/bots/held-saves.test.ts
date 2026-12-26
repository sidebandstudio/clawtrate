import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import type * as Fs from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { hashText } from "../../src/bots/files.ts";
import { createBot } from "../../src/bots/index.ts";
import { botCallers } from "../../src/bots/work.ts";
import { listMemory, listProfile } from "../../src/memory/index.ts";
import { testRecord } from "../helpers.ts";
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
  const record = testRecord();
  const botsRoot = tempDir("held-saves-");
  createBot(botsRoot, { id: botId, name: "Bot", agent: "codex" });
  const profile = tempDir("held-profile-");
  const path = name === "profile/USER.md" ? join(profile, "USER.md") : join(botsRoot, botId, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, before);
  const files = () => readdirSync(dirname(path)).sort();
  const original = files();
  const clock = manualClock();
  const server = await serve(record, { clock, callers: botCallers({ record, botsRoot, profile }) });
  const peer = await owner(server.port);
  const attempts: number[] = [];
  disk.replacing = (target) => {
    if (target !== path) return;
    attempts.push(clock.now());
    const code = failures.shift();
    if (code) throw Object.assign(new Error(`${code}: rename to ${path}`), { code });
  };
  const save = () => peer.call("bot.file.write", { botId, name, text, hash: hashText(before) });
  const ping = async () => {
    peer.send({ t: "ping" });
    expect(await peer.next()).toEqual({ t: "pong" });
  };
  const read = () => readFileSync(path, "utf8");
  const memory = () =>
    name === "profile/USER.md"
      ? listProfile({ record, botsRoot, profile }).items
      : listMemory({ record, botsRoot }, botId).items;
  return { attempts, clock, files, memory, original, path, peer, ping, read, save };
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
