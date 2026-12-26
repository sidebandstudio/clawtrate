// Commands arriving while a bot's folder move waits for a file to close.
import { randomUUID } from "node:crypto";
import type * as Fs from "node:fs";
import { cpSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { botEffectHandlers } from "../../src/index.ts";
import { recordPath, testRecord } from "../helpers.ts";

const disk = vi.hoisted(() => ({ folder: "", attempts: 0, held: 0, blocked: () => undefined }));
vi.mock("node:fs", async (load) => {
  const fs = await load<typeof Fs>();
  const renameSync: typeof fs.renameSync = (from, to) => {
    if ((from === disk.folder || to === disk.folder) && ++disk.attempts <= disk.held) {
      disk.blocked();
      throw Object.assign(new Error("held"), { code: "EBUSY" });
    }
    fs.renameSync(from, to);
  };
  return { ...fs, renameSync };
});

async function setup(closeBot?: (id: string) => Promise<void>, failCreate = false) {
  const root = tempDir("move-retries-");
  const record = testRecord(recordPath(), { newId: randomUUID });
  const handlers = botEffectHandlers(record, root, closeBot);
  if (failCreate) {
    // The folder was written but creating the bot didn't finish.
    const create = handlers["bot.create"]!;
    handlers["bot.create"] = async (effect) => {
      await create(effect);
      return {
        kind: "bot.settle",
        payload: { botId: "notes", work: "create", ok: false, failure: "unavailable" },
      };
    };
  }
  const worker = record.startWorker({ handlers });
  const commit = (kind: string, payload: Record<string, unknown>) =>
    record.commit({ id: randomUUID(), kind, payload, at: 1000 });
  const ok = (kind: string, payload: Record<string, unknown>) => {
    const result = commit(kind, payload);
    expect(result.receipt.error, kind).toBeNull();
    return result;
  };
  const hold = (botId: string, held = 1) => {
    const blocked = Promise.withResolvers<void>();
    Object.assign(disk, { folder: join(root, botId), attempts: 0, held, blocked: blocked.resolve });
    return blocked.promise;
  };
  ok("bot.create", { name: "Notes", agent: "codex", job: "Takes notes." });
  await worker.drain();
  return { root, record, commit, ok, hold, drain: worker.drain };
}

for (const when of ["before the first move", "during a retry"]) {
  it(`#6117: a message sent ${when} keeps the new bot and its chat despite Undo`, async () => {
    const { record, ok, commit, hold, drain } = await setup();
    const taskId = record.view((state) => state.mainTask("notes"))!.id;
    ok("message.send", { taskId, text: "Make a bot." });
    const turnId = record.snapshot(taskId).turns[0]!.id;
    ok("turn.begin", { turnId, canSteer: false, subscriptionId: "codex" });
    const made = ok("bot.make", { botId: "notes", taskId, name: "Scout", job: "Looks." });
    const makeId = made.events.find((event) => event.kind === "bot.made")!.payload.makeId;
    await drain();
    const chat = record.view((state) => state.mainTask("scout"))!.id;
    const blocked = hold("scout");
    ok("bot.make.undo", { makeId });
    if (when === "during a retry") await blocked;
    ok("message.send", { taskId: chat, text: "Please stay." });
    await drain();
    expect(record.view((state) => state.bot("scout"))).toMatchObject({
      status: "ready",
      pending: 0,
      failure: "changed",
    });
    expect(disk.attempts).toBe(when === "during a retry" ? 1 : 0);
    expect(existsSync(disk.folder)).toBe(true);
    expect(record.snapshot(chat).messages[0]?.text).toBe("Please stay.");
    expect(
      record.snapshot(taskId).messages.find((m) => m.line?.kind === "bot-made")?.line,
    ).toMatchObject({ undone: false });
    expect(commit("bot.make.undo", { makeId }).receipt.error).toContain("has been used");
  });
}

it("#4726: two windows retrying Undo after a held file both restore the same bot", async () => {
  const { record, ok, hold, drain } = await setup();
  const botId = "notes";
  ok("bot.remove", { botId });
  await drain();
  const failures: unknown[] = [];
  record.subscribe((event) => {
    if (event.kind === "bot.settled") failures.push(event.payload.failure);
  });
  const blocked = hold(botId, 2);
  ok("bot.restore", { botId });
  ok("bot.restore", { botId });
  await blocked;
  await drain();
  expect(disk.attempts).toBe(3);
  expect(failures).toEqual([null, null]);
  expect(record.view((state) => state.bot(botId))).toMatchObject({
    status: "ready",
    failure: null,
    pending: 0,
  });
});

for (const place of ["source", "destination"]) {
  it(`#6117: Undo refuses a replacement at the ${place} even with the same bot.json`, async () => {
    const { root, record, ok, hold, drain } = await setup();
    const botId = "notes";
    ok("bot.remove", { botId });
    await drain();
    const blocked = hold(botId);
    ok("bot.restore", { botId });
    await blocked;
    const source = join(root, ".removed", "notes-1000");
    renameSync(source, source + "-old");
    cpSync(source + "-old", place === "source" ? source : disk.folder, { recursive: true });
    await drain();
    expect(existsSync(source)).toBe(place === "source");
    expect(existsSync(disk.folder)).toBe(place === "destination");
    expect(record.view((state) => state.bot(botId))).toMatchObject({
      status: "removed",
      failure: "invalid",
    });
  });
}

it("#6117: Import Undo can't queue a second move while Delete waits to purge", async () => {
  const { record, ok, commit, hold, drain } = await setup();
  const botId = "notes";
  const blocked = hold(botId);
  ok("bot.remove", { botId, stopWork: true });
  await blocked;
  const second = commit("bot.remove", { botId });
  const repeated = commit("bot.remove", { botId, stopWork: true });
  await drain();
  expect(repeated.receipt.error).toBe("The bot's folder is still in use.");
  expect(second.receipt.error).toBe("The bot's folder is still in use.");
  expect(disk.attempts).toBe(2);
  ok("bot.purge", { botId });
  await drain();
  expect(record.view((state) => state.bot(botId))).toBeUndefined();
});

it("#6117: Import Undo leaves the bot alone when a turn begins during a retry", async () => {
  const { record, ok, hold, drain } = await setup();
  const botId = "notes";
  const blocked = hold(botId);
  ok("bot.remove", { botId });
  await blocked;
  const taskId = record.view((state) => state.mainTask(botId))!.id;
  ok("message.send", { taskId, text: "Stay." });
  const turnId = record.snapshot(taskId).turns[0]!.id;
  ok("turn.begin", { turnId, canSteer: false, subscriptionId: "codex" });
  await drain();
  expect(disk.attempts).toBe(1);
  expect(record.view((state) => state.bot(botId))).toMatchObject({
    status: "ready",
    failure: "unavailable",
  });
  expect(record.snapshot(taskId).turns[0]).toMatchObject({
    status: "running",
    stopRequested: false,
  });
});

it("#6117: a blocked move of a failed bot still leaves its folder and record in place", async () => {
  const { record, ok, hold, drain } = await setup(undefined, true);
  const botId = "notes";
  expect(record.view((state) => state.bot(botId)?.status)).toBe("failed");
  hold(botId, Infinity);
  ok("bot.remove", { botId, stopWork: true });
  await drain();
  expect(record.view((state) => state.bot(botId))).toMatchObject({
    status: "failed",
    failure: "file-busy",
  });
  expect(disk.attempts).toBe(6);
  expect(existsSync(disk.folder)).toBe(true);
});

it("#6117: Undo checks when the bot was made before renaming its folder", async () => {
  const { root, record, ok, hold, drain } = await setup();
  const botId = "notes";
  ok("bot.remove", { botId });
  await drain();
  const path = join(root, ".removed", "notes-1000", "bot.json");
  const bot = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ ...bot, createdAt: bot.createdAt + 1 }));
  hold(botId, 0);
  ok("bot.restore", { botId });
  await drain();
  expect(disk.attempts).toBe(0);
  expect(existsSync(path)).toBe(true);
  expect(record.view((state) => state.bot(botId))).toMatchObject({
    status: "removed",
    failure: "invalid",
  });
});

for (const kind of ["bot.restore", "bot.purge"]) {
  it(`#6117: ${kind} waits for sessions to close before touching the removed folder`, async () => {
    const closing = Promise.withResolvers<void>();
    const ended = Promise.withResolvers<void>();
    const close = vi.fn(async () => {});
    const { root, ok, drain } = await setup(close);
    const botId = "notes";
    ok("bot.remove", { botId });
    await drain();
    close.mockImplementationOnce(async () => {
      closing.resolve();
      await ended.promise;
    });
    ok(kind, { botId });
    await Promise.race([closing.promise, drain()]);
    const path = join(root, ".removed", "notes-1000");
    expect(existsSync(path)).toBe(true);
    expect(close).toHaveBeenLastCalledWith(botId);
    ended.resolve();
    await drain();
    expect(existsSync(path)).toBe(false);
  });
}
