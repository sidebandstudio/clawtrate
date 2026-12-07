import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import {
  botEffectHandlers,
  botReaders,
  checkBots,
  createBot,
  createBotResolver,
  ENGINE_PROTOCOL,
  type BotRow,
  type EffectHandler,
  type EngineRecord,
  type Shell,
} from "../../src/index.ts";
import type * as Scopes from "../../src/wire/scopes.ts";
import { recordPath, testRecord } from "../helpers.ts";
import { connect, owner, SECRET, serve, type Frame } from "../socket.ts";

// A caller with less than the owner's scopes, for the one test that needs one.
const scopes = vi.hoisted(() => ({ withoutManage: false }));
vi.mock("../../src/wire/scopes.ts", async (importOriginal) => {
  const original = await importOriginal<typeof Scopes>();
  return {
    ...original,
    credentialScopes(credential: string, ownerSecret: string) {
      const given = original.credentialScopes(credential, ownerSecret);
      return scopes.withoutManage ? given?.filter((scope) => scope !== "manage") : given;
    },
  };
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const NOTES = { name: "Notes", job: "Keeps notes.", agent: "codex" };

/** A record, its worker over a bots folder, a server and an owner following the shell. */
async function engine(extraHandlers: Record<string, EffectHandler> = {}) {
  const record = testRecord();
  const root = tempDir("bots-");
  const calls: string[] = [];
  const handlers = Object.fromEntries(
    Object.entries(botEffectHandlers(root)).map(([kind, handle]): [string, EffectHandler] => [
      kind,
      (effect) => {
        calls.push(kind);
        return handle(effect);
      },
    ]),
  );
  const worker = record.startWorker({ handlers: { ...handlers, ...extraHandlers } });
  const server = await serve(record, { readers: botReaders(root) });
  const peer = await owner(server.port);
  peer.send({ t: "follow", stream: "shell" });
  const shells = [(await peer.next()) as unknown as Shell];
  let n = 0;
  /** Sends `frame` and returns what answers it, keeping the shells sent on the way. */
  const ask = async (frame: Frame): Promise<Frame> => {
    peer.send(frame);
    for (;;) {
      const next = await peer.next();
      if (next.t !== "shell") return next;
      shells.push(next as unknown as Shell);
    }
  };
  const bot = (id: string): BotRow | undefined =>
    shells.at(-1)?.bots.find((each) => each.id === id);
  return {
    record,
    root,
    calls,
    shells,
    command: (kind: string, payload: Frame) => ask({ t: "command", id: `c-${++n}`, kind, payload }),
    read: (kind: string, payload: Frame) => ask({ t: "read", id: `r-${++n}`, kind, payload }),
    /** Waits for the file work and the shells it sent, then gives the bot as the shell shows it. */
    async settle(id: string) {
      await worker.drain();
      await ask({ t: "ping" });
      return bot(id);
    },
    /** What the shells said of the bot, in order. */
    history: (id: string) => shells.flatMap((shell) => shell.bots.filter((each) => each.id === id)),
  };
}

const commit = (record: EngineRecord, kind: string, payload: Frame, id = `${kind}-1`) =>
  record.commit({ id, kind, payload, at: 1000 });

describe("bots in the record", () => {
  it("creates a bot through the socket: creating, then ready with its folder", async () => {
    const e = await engine();
    expect(await e.command("bot.create", NOTES)).toMatchObject({ ok: true, made: ["notes"] });
    expect(await e.settle("notes")).toMatchObject({ status: "ready", name: "Notes", pending: 0 });
    expect(e.history("notes").map((bot) => bot.status)).toEqual(["creating", "ready"]);
    expect(readFileSync(join(e.root, "notes", "SOUL.md"), "utf8")).toBe("Keeps notes.\n");
  });

  it("gives two creates of one name two ids", async () => {
    const e = await engine();
    expect(await e.command("bot.create", NOTES)).toMatchObject({ made: ["notes"] });
    expect(await e.command("bot.create", NOTES)).toMatchObject({ made: ["notes-2"] });
    await e.settle("notes");
    expect([e.history("notes").at(-1)?.status, e.history("notes-2").at(-1)?.status]).toEqual([
      "ready",
      "ready",
    ]);
    expect(readdirSync(e.root).sort()).toEqual(["notes", "notes-2"]);
  });

  it("fails a create whose folder work fails, with its reason, and leaves no half folder", async () => {
    const e = await engine();
    writeFileSync(join(e.root, "notes"), "not a bot");
    await e.command("bot.create", NOTES);
    expect(await e.settle("notes")).toMatchObject({
      status: "failed",
      failure: "Another folder has the bot's name.",
    });
    expect(readdirSync(e.root)).toEqual(["notes"]);
    expect(readFileSync(join(e.root, "notes"), "utf8")).toBe("not a bot");
    expect(await e.command("task.create", { botId: "notes" })).toMatchObject({
      ok: false,
      reason: "That bot is not ready.",
    });
  });

  it("renames, updates and gives a picture, each with one write, shown in the shell", async () => {
    const e = await engine();
    await e.command("bot.create", NOTES);
    await e.settle("notes");
    e.calls.length = 0;

    await e.command("bot.rename", { botId: "notes", name: "Journal" });
    expect(await e.settle("notes")).toMatchObject({ name: "Journal", pending: 0, failure: null });
    // Until it was written, the shell kept the old name and counted the change as pending.
    expect(e.history("notes").at(-2)).toMatchObject({ name: "Notes", pending: 1 });

    await e.command("bot.update", {
      botId: "notes",
      model: "m-1",
      effort: "high",
      permissions: "ask",
    });
    expect(await e.settle("notes")).toMatchObject({
      model: "m-1",
      effort: "high",
      permissions: "ask",
    });

    const bytes = Buffer.from(PNG).toString("base64");
    await e.command("bot.picture", { botId: "notes", picture: { bytes } });
    expect(await e.settle("notes")).toMatchObject({ picture: "picture.png" });
    expect(await e.read("bot.picture", { botId: "notes" })).toMatchObject({
      ok: true,
      value: { file: "picture.png", bytes },
    });

    expect(e.calls).toEqual(["bot.change", "bot.change", "bot.picture"]);
    const written = JSON.parse(readFileSync(join(e.root, "notes", "bot.json"), "utf8"));
    expect(written).toMatchObject({ name: "Journal", model: "m-1", picture: "picture.png" });
  });

  it("checks a picture's size before anything is stored", () => {
    const record = testRecord();
    commit(record, "bot.create", NOTES);
    const bytes = "A".repeat(4 * 1024 * 1024);
    const result = commit(record, "bot.picture", { botId: "notes", picture: { bytes } });
    expect(result.receipt).toMatchObject({ status: "refused", error: "The picture is too large." });
    expect(result.events).toEqual([]);
  });

  it("removes, restores and purges a bot, and the purge takes its tasks", async () => {
    const e = await engine();
    await e.command("bot.create", NOTES);
    await e.settle("notes");
    expect(await e.command("task.create", { botId: "notes", title: "Plan" })).toMatchObject({
      ok: true,
    });

    await e.command("bot.remove", { botId: "notes" });
    const removed = await e.settle("notes");
    expect(removed).toMatchObject({
      status: "removed",
      removedEntry: expect.stringMatching(/^notes-\d+$/),
    });
    expect(existsSync(join(e.root, "notes"))).toBe(false);
    expect(existsSync(join(e.root, ".removed", removed?.removedEntry as string))).toBe(true);
    expect(await e.command("task.create", { botId: "notes" })).toMatchObject({ ok: false });

    await e.command("bot.restore", { botId: "notes" });
    expect(await e.settle("notes")).toMatchObject({ status: "ready", removedEntry: null });
    expect(existsSync(join(e.root, "notes", "bot.json"))).toBe(true);

    await e.command("bot.remove", { botId: "notes" });
    await e.settle("notes");
    await e.command("bot.purge", { botId: "notes" });
    expect(await e.settle("notes")).toBeUndefined();
    expect(readdirSync(join(e.root, ".removed"))).toEqual([]);
    expect(e.shells.at(-1)?.tasks.filter((task) => task.botId === "notes")).toEqual([]);
    expect(e.record.shell().tasks.filter((task) => task.botId === "notes")).toEqual([]);
  });

  it("does not remove a bot with a running turn until the turn ends", async () => {
    let endTurn!: () => void;
    const e = await engine({
      "turn.start": () => new Promise((resolve) => (endTurn = () => resolve(undefined))),
    });
    await e.command("bot.create", NOTES);
    await e.settle("notes");
    const task = await e.command("task.create", { botId: "notes" });
    const taskId = (task.made as string[])[0];
    await e.command("message.send", { taskId, text: "Hello" });
    expect(await e.command("bot.remove", { botId: "notes" })).toMatchObject({
      ok: false,
      reason: "That bot is working on a task. Stop it first.",
    });
    endTurn();
    await e.settle("notes");
    expect(await e.command("bot.remove", { botId: "notes" })).toMatchObject({ ok: true });
    expect(await e.settle("notes")).toMatchObject({ status: "removed" });
  });

  it("reads a bot's file and refuses a write held to a stale hash", async () => {
    const e = await engine();
    await e.command("bot.create", NOTES);
    await e.settle("notes");
    const first = await e.read("bot.file", { botId: "notes", name: "SOUL.md" });
    expect(first).toMatchObject({ ok: true, value: { text: "Keeps notes.\n" } });
    const { hash } = first.value as { hash: string };

    await e.command("bot.file.write", { botId: "notes", name: "SOUL.md", text: "One", hash });
    expect(await e.settle("notes")).toMatchObject({ failure: null, pending: 0 });
    await e.command("bot.file.write", { botId: "notes", name: "SOUL.md", text: "Two", hash });
    expect(await e.settle("notes")).toMatchObject({
      status: "ready",
      failure: "The file changed since it was read.",
      pending: 0,
    });
    expect(readFileSync(join(e.root, "notes", "SOUL.md"), "utf8")).toBe("One");
    const files = await e.read("bot.files", { botId: "notes" });
    expect((files.value as { files: Frame[] }).files).toContainEqual({
      name: "SOUL.md",
      size: 3,
      hash: expect.any(String),
    });
  });

  it("refuses a read kind its table does not name", async () => {
    const e = await engine();
    expect(await e.read("bot.secrets", { botId: "notes" })).toEqual({
      t: "answer",
      id: "r-1",
      ok: false,
      reason: "unknown read",
    });
  });

  it("refuses a create from a caller without manage", async () => {
    const record = testRecord();
    const { port } = await serve(record);
    scopes.withoutManage = true;
    try {
      const peer = await connect(port);
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
      expect(await peer.next()).toMatchObject({ t: "welcome", scopes: ["read", "operate"] });
      peer.send({ t: "command", id: "c-1", kind: "bot.create", payload: NOTES });
      expect(await peer.next()).toEqual({
        t: "result",
        id: "c-1",
        ok: false,
        reason: "not allowed",
      });
    } finally {
      scopes.withoutManage = false;
    }
    expect(record.shell().bots.map((bot) => bot.id)).toEqual(["bot-1"]);
  });

  it("at start adopts a bot folder it has no row for, fails one whose folder is gone, and leaves queued work to finish", async () => {
    const path = recordPath();
    const root = tempDir("bots-");
    const first = testRecord(path);
    const worker = first.startWorker({ handlers: botEffectHandlers(root) });
    commit(first, "bot.create", { ...NOTES, name: "Gone" }, "create-gone");
    await worker.drain();
    await worker.stop();
    rmSync(join(root, "gone"), { recursive: true });
    commit(first, "bot.create", { ...NOTES, name: "Half" }, "create-half");
    createBot(root, { name: "Found", job: "", agent: "claude" });

    checkBots({ record: first, botsRoot: root });
    const status = (record: EngineRecord) =>
      Object.fromEntries(record.shell().bots.map((bot) => [bot.id, [bot.status, bot.failure]]));
    expect(status(first)).toEqual({
      "bot-1": ["failed", "The bot's folder is missing."],
      gone: ["failed", "The bot's folder is missing."],
      half: ["creating", null],
      found: ["ready", null],
    });
    expect(readdirSync(root).sort()).toEqual(["found"]);
    first.close();

    const second = testRecord(path, { newId: randomUUID });
    await second.startWorker({ handlers: botEffectHandlers(root) }).drain();
    expect(status(second).half).toEqual(["ready", null]);
  });

  it("tells a turn how a ready bot runs, and nothing for one that is not", async () => {
    const root = tempDir("bots-");
    const record = testRecord();
    const worker = record.startWorker({ handlers: botEffectHandlers(root) });
    commit(record, "bot.create", NOTES);
    commit(record, "bot.create", { ...NOTES, name: "Later" }, "create-later");
    await worker.drain();
    commit(record, "bot.remove", { botId: "later" });
    await worker.drain();
    const resolve = createBotResolver({ record, botsRoot: root, rules: "The engine's rules." });
    expect(await resolve("notes")).toEqual({
      folder: join(root, "notes"),
      agent: "codex",
      permissions: "full-access",
      instructions: "Your name is Notes.\n\nKeeps notes.\n\nThe engine's rules.",
    });
    expect(await resolve("nobody")).toBeUndefined();
    expect(await resolve("later")).toBeUndefined();
  });
});
