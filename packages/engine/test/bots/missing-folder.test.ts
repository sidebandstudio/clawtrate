import { randomUUID } from "node:crypto";
import type * as fs from "node:fs";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { folderHeldNow } from "../../src/bots/look-at-folder.ts";
import * as skills from "../../src/bots/skills.ts";
import { claim, laneHeads, MAX_ATTEMPTS, recoverRunning, settle } from "../../src/effects.ts";
import { reportCommandId } from "../../src/worker.ts";
import {
  botEffectHandlers,
  botReaders,
  checkBots,
  createBot,
  createBotResolver,
  createCheckInScheduler,
  listBots,
  recheckFolder,
  type EngineRecord,
} from "../../src/index.ts";
import { recordPath, testConnection, testRecord } from "../helpers.ts";

/** Runs once, just after the file at `file` is read and closed: a folder swapped in mid-read. */
const afterRead = vi.hoisted(() => ({ file: "", fd: -1, run: () => {} }));
const unavailable = vi.hoisted(() => ({ file: "" }));
/** The next look at the folder at `path` fails, as Windows can for a moment. */
const unseen = vi.hoisted(() => ({ path: "" }));
vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof fs>();
  const openSync = ((path: fs.PathLike, ...rest: unknown[]) => {
    if (unavailable.file === String(path))
      throw Object.assign(new Error("Cannot open file"), { code: "EACCES" });
    const fd = (original.openSync as (...args: unknown[]) => number)(path, ...rest);
    if (afterRead.file !== "" && String(path) === afterRead.file) afterRead.fd = fd;
    return fd;
  }) as typeof fs.openSync;
  const closeSync = ((fd: number) => {
    original.closeSync(fd);
    if (afterRead.fd !== fd) return;
    afterRead.file = "";
    afterRead.fd = -1;
    afterRead.run();
  }) as typeof fs.closeSync;
  const lstatSync = ((path: fs.PathLike, ...rest: unknown[]) => {
    if (unseen.path !== "" && unseen.path === String(path)) {
      unseen.path = "";
      throw Object.assign(new Error("Cannot look at it"), { code: "EPERM" });
    }
    return (original.lstatSync as (...args: unknown[]) => unknown)(path, ...rest);
  }) as typeof fs.lstatSync;
  return {
    ...original,
    openSync,
    closeSync,
    lstatSync,
    default: { ...original, openSync, closeSync, lstatSync },
  };
});

const BOT_ID = "bot-1";
const T0 = Date.UTC(2026, 11, 7, 9, 0);
const HOUR = 3_600_000;

const commit = (record: EngineRecord, kind: string, payload: Record<string, unknown>, id: string) =>
  record.commit({ id, kind, payload, at: T0 });

/**
 * A record whose bot-1, made at 0, is marked missing its folder under `botsRoot`, after `first`
 * has run while it was ready.
 */
function missingBot(first: (record: EngineRecord) => void = () => {}) {
  const botsRoot = tempDir("bots-");
  const record = testRecord(recordPath(), { botsRoot });
  first(record);
  commit(record, "bot.folder", { botId: BOT_ID, missing: true }, "folder-1");
  expect(record.view((state) => state.bot(BOT_ID))).toMatchObject({ failure: "missing" });
  return { botsRoot, record };
}

/** The bot's own folder, as the record has it, or another bot's under the same name. */
const putBack = (root: string, own: boolean) =>
  createBot(root, {
    id: BOT_ID,
    name: own ? "Bot" : "Other",
    job: own ? "Its own." : "Someone else's.",
    agent: "codex",
    at: own ? 0 : 5,
  });

/** Losing a folder during a queued write leaves the bot ready but marked missing. */
async function markMissingDuringWrite(record: EngineRecord) {
  commit(record, "bot.update", { botId: BOT_ID, model: "newer" }, "update");
  commit(record, "bot.folder", { botId: BOT_ID, missing: true }, "missing");
  const payload = { botId: BOT_ID, work: "change", ok: false, failure: "unavailable" };
  const worker = record.startWorker({
    handlers: { "bot.change": async () => ({ kind: "bot.settle", payload }) },
  });
  await worker.drain();
  await worker.stop();
  expect(record.view((state) => state.bot(BOT_ID))).toMatchObject({
    status: "ready",
    failure: "missing",
    pending: 0,
  });
}

describe("a bot missing its folder", () => {
  it.each(["linux", "win32"])(
    "#2112: startup on %s waits for queued writes and checks the bot's own folder before repair",
    async (platform) => {
      const { botsRoot, record } = missingBot((ready) => {
        commit(ready, "bot.update", { botId: BOT_ID, model: "newer" }, "update");
      });
      const row = () => record.view((state) => state.bot(BOT_ID));
      const missing = { status: "ready", failure: "missing", model: "newer" };
      const folder = join(botsRoot, BOT_ID);
      const file = join(folder, "CLAUDE.md");
      putBack(botsRoot, true);
      unlinkSync(file);
      const scan = vi.spyOn(skills, "skillLinkCheck").mockResolvedValue("unsafe");
      onTestFinished(() => void scan.mockRestore());
      vi.stubGlobal("process", Object.create(process, { platform: { value: platform } }));
      onTestFinished(() => void vi.unstubAllGlobals());
      await checkBots({ record, botsRoot });
      expect(row()).toMatchObject({ ...missing, pending: 1 });
      expect(existsSync(file)).toBe(false);
      expect(scan).not.toHaveBeenCalled();

      // A write that could not finish leaves the newer model in the record.
      const payload = { botId: BOT_ID, work: "change", ok: false, failure: "unavailable" };
      const handlers = { "bot.change": async () => ({ kind: "bot.settle", payload }) };
      await record.startWorker({ handlers }).drain();
      expect(row()).toMatchObject({ ...missing, pending: 0 });
      const aside = join(botsRoot, ".aside");
      renameSync(folder, aside);
      putBack(botsRoot, false);
      unlinkSync(file);
      await checkBots({ record, botsRoot });
      expect(row()?.failure).toBe("missing");
      expect(existsSync(file)).toBe(false);
      renameSync(folder, join(botsRoot, ".other"));
      renameSync(aside, folder);
      if (platform === "win32") {
        await checkBots({ record, botsRoot });
        expect(row()).toMatchObject(missing);
        expect(existsSync(file)).toBe(false);
        expect(scan).toHaveBeenCalledOnce();
        scan.mockResolvedValue("safe");
      }
      await checkBots({ record, botsRoot });
      expect(row()).toMatchObject({ status: "ready", failure: null, model: "newer" });
      expect(existsSync(file)).toBe(true);
      expect(scan).toHaveBeenCalledTimes(platform === "win32" ? 2 : 0);
    },
  );

  it("#2112: startup and each late folder check leave other ready and waiting bots alone", async () => {
    const botsRoot = tempDir("bots-");
    const record = testRecord(recordPath(), { botsRoot });
    const ready = ["notes", "plans"];
    const found = [putBack(botsRoot, true)];
    for (const id of [...ready, "back"]) {
      found.push(createBot(botsRoot, { id, name: id, agent: "codex", at: 1 }));
    }
    commit(record, "bot.check", { found, present: found.map((bot) => bot.id) }, "adopt");
    commit(record, "bot.folder", { botId: "back", missing: true }, "missing-back");
    await markMissingDuringWrite(record);

    const row = (id: string) => record.view((state) => state.bot(id));
    const waiting = row(BOT_ID);
    const others = ready.map(row);
    for (const bot of others) expect(bot).toMatchObject({ status: "ready", failure: null });
    // An unverified event can revoke access even when the row still says ready.
    const settled: unknown[] = [];
    record.subscribe(({ kind, payload }) => {
      if (kind === "bot.settled") settled.push(payload);
    });
    const last = Promise.withResolvers<"safe">();
    const scan = vi
      .spyOn(skills, "skillLinkCheck")
      .mockImplementation(async (folder) =>
        folder === join(botsRoot, BOT_ID) ? last.promise : "safe",
      );
    onTestFinished(() => void scan.mockRestore());
    vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
    onTestFinished(() => void vi.unstubAllGlobals());
    const checked = checkBots({ record, botsRoot });
    expect(scan).toHaveBeenCalledTimes(2);
    expect(settled).toEqual([]);
    expect(row("back")).toMatchObject({ status: "failed", failure: "missing" });
    expect(row(BOT_ID)).toEqual(waiting);
    expect(ready.map(row)).toEqual(others);

    await record.view((state) => state.folderChecks.get("back")!.done);
    expect(settled).toMatchObject([{ botId: "back", status: "ready", failure: null }]);
    expect(row(BOT_ID)).toEqual(waiting);
    expect(ready.map(row)).toEqual(others);
    const back = row("back");
    expect(back).toMatchObject({ status: "ready", failure: null });

    last.resolve("safe");
    await checked;
    expect(settled).toMatchObject([{ botId: "back" }, { botId: BOT_ID, failure: null }]);
    expect(row(BOT_ID)).toMatchObject({ status: "ready", failure: null, model: "newer" });
    expect(row("back")).toEqual(back);
    expect(ready.map(row)).toEqual(others);
  });

  it.each(["folder", "status"])(
    "#2112: a late startup scan cannot repair a bot after its %s changes",
    async (change) => {
      const botsRoot = tempDir("bots-");
      const record = testRecord(recordPath(), { botsRoot });
      await markMissingDuringWrite(record);
      putBack(botsRoot, true);
      const folder = join(botsRoot, BOT_ID);
      const file = join(folder, "CLAUDE.md");
      const answer = Promise.withResolvers<"safe">();
      const scan = vi.spyOn(skills, "skillLinkCheck").mockReturnValue(answer.promise);
      onTestFinished(() => void scan.mockRestore());
      vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
      onTestFinished(() => void vi.unstubAllGlobals());
      const checked = checkBots({ record, botsRoot });
      expect(scan).toHaveBeenCalledOnce();
      if (change === "folder") {
        renameSync(folder, join(botsRoot, ".aside"));
        // Same id and creation time, but the scan saw the previous folder.
        putBack(botsRoot, true);
      } else {
        commit(record, "bot.folder", { botId: BOT_ID, missing: true }, "missing-again");
      }
      unlinkSync(file);
      const before = record.view((state) => state.bot(BOT_ID));
      expect(before).toMatchObject({
        status: change === "folder" ? "ready" : "failed",
        failure: "missing",
      });
      answer.resolve("safe");
      await checked;
      expect(existsSync(file)).toBe(false);
      expect(record.view((state) => state.bot(BOT_ID))).toEqual(before);
    },
  );

  it("#3149: a queued change never writes into another bot's folder put at its path, and stays missing", async () => {
    const botsRoot = tempDir("bots-");
    const record = testRecord(recordPath(), { botsRoot });
    commit(record, "bot.update", { botId: BOT_ID, model: "m-1" }, "update-1");
    commit(record, "bot.update", { botId: BOT_ID, model: "m-2" }, "update-2");
    const handlers = botEffectHandlers(record, botsRoot);
    const change = handlers["bot.change"]!;
    let runs = 0;
    handlers["bot.change"] = async (effect) => {
      // After the first has found the folder gone and marked the bot missing.
      if (++runs === 2) putBack(botsRoot, false);
      return change(effect);
    };
    await record.startWorker({ handlers }).drain();
    expect(runs).toBe(2);
    expect(record.view((state) => state.bot(BOT_ID))).toMatchObject({
      status: "failed",
      failure: "missing",
    });
    const written = JSON.parse(readFileSync(join(botsRoot, BOT_ID, "bot.json"), "utf8"));
    expect(written).toMatchObject({ name: "Other", createdAt: 5 });
  });

  it("#3149: a read never clears the missing state from a folder swapped in after its own was checked", async () => {
    const { botsRoot, record } = missingBot();
    putBack(botsRoot, true);
    const elsewhere = tempDir("other-");
    putBack(elsewhere, false);
    const aside = tempDir("aside-");
    afterRead.file = join(botsRoot, BOT_ID, "bot.json");
    afterRead.run = () => {
      renameSync(join(botsRoot, BOT_ID), join(aside, BOT_ID));
      renameSync(join(elsewhere, BOT_ID), join(botsRoot, BOT_ID));
    };
    const read = botReaders({ record, botsRoot })["bot.file"]!;
    const answer = await read({ botId: BOT_ID, name: "SOUL.md" }, new AbortController().signal);
    expect(afterRead.file).toBe("");
    expect(answer).not.toHaveProperty("value");
    expect(record.view((state) => state.bot(BOT_ID))).toMatchObject({ failure: "missing" });
  });

  it.each([
    ["its own folder put back runs a one-time routine", true, 1, { status: "ready" }],
    ["another bot's folder at its path leaves it missing", false, 0, { failure: "missing" }],
  ] as const)("#3149: before a routine fires, %s", async (_, own, sent, row) => {
    const { botsRoot, record } = missingBot((ready) => {
      const schedule = { kind: "once", at: T0 + HOUR };
      const created = commit(
        ready,
        "checkin.create",
        { botId: BOT_ID, name: "Morning", text: "Plan the day.", schedule },
        "checkin-1",
      );
      expect(created.receipt.error).toBeNull();
    });
    putBack(botsRoot, own);
    let checked: ReturnType<typeof recheckFolder> = undefined;
    const scheduler = createCheckInScheduler({
      record,
      clock: { now: () => T0 + HOUR, after: () => () => {} },
      recheckBot: (botId, signal) => (checked = recheckFolder(record, botsRoot, botId, signal)),
    });
    expect(scheduler.tick()).toBe(process.platform === "win32" ? 0 : sent);
    await checked;
    expect(scheduler.lastError).toBeUndefined();
    const due = record.readers()["checkins.due"]!({ now: T0 + HOUR });
    expect(due).toMatchObject({ value: sent ? [] : [{ botId: BOT_ID }] });
    expect(record.view((state) => state.bot(BOT_ID))).toMatchObject(row);
  });

  it.each(["file", "junction", "denied lookup"])(
    "#2112: a %s at a missing bot's path fails one recurring run and leaves a one-time run due",
    (kind) => {
      const at = T0 + HOUR;
      let recurring = "";
      let once = "";
      const { botsRoot, record } = missingBot((ready) => {
        const create = (name: string, schedule: Record<string, unknown>) => {
          const payload = { botId: BOT_ID, name, text: "Plan the day.", schedule };
          return commit(ready, "checkin.create", payload, name).receipt.made[0]!;
        };
        recurring = create("Hourly", { kind: "every", ms: HOUR, anchor: at });
        once = create("Once", { kind: "once", at });
      });
      const path = join(botsRoot, BOT_ID);
      if (kind === "file") writeFileSync(path, "not a folder");
      else if (kind === "junction") symlinkSync(tempDir("other-bot-"), path, "junction");
      else {
        const lookup = vi.spyOn(skills, "folderSeen").mockImplementation(() => {
          throw Object.assign(new Error("Access denied"), { code: "EACCES" });
        });
        onTestFinished(() => void lookup.mockRestore());
      }
      vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
      onTestFinished(() => void vi.unstubAllGlobals());
      const scheduler = createCheckInScheduler({
        record,
        clock: { now: () => at, after: () => () => {} },
        recheckBot: (id, signal) => recheckFolder(record, botsRoot, id, signal),
      });
      expect(scheduler.tick()).toBe(0);
      expect(scheduler.tick()).toBe(0);
      expect(scheduler.lastError).toBeUndefined();
      expect(record.view((s) => s.bot(BOT_ID))).toMatchObject({ failure: "missing" });
      expect(record.view((s) => s.checkIn(once)?.nextRunAt)).toBe(at);
      expect(record.view((s) => s.checkIn(recurring)?.nextRunAt)).toBe(at + HOUR);
      const runs = record.readers()["checkin.runs"]!({ checkInId: recurring, limit: 10 });
      expect(runs).toMatchObject({
        value: {
          runs: [
            {
              status: "failed",
              reason: "Bot's folder is missing. Put it back, or remove Bot.",
            },
          ],
        },
      });
    },
  );

  it("#2112: due routines share a pending folder check and none fires after shutdown", async () => {
    const { botsRoot, record } = missingBot((ready) => {
      for (const name of ["First", "Second"]) {
        const schedule = { kind: "once", at: T0 + HOUR };
        const payload = { botId: BOT_ID, name, text: "Plan the day.", schedule };
        expect(commit(ready, "checkin.create", payload, name).receipt.error).toBeNull();
      }
    });
    putBack(botsRoot, true);
    const checks: AbortSignal[] = [];
    const waiting = Promise.withResolvers<void>();
    const scheduler = createCheckInScheduler({
      record,
      clock: { now: () => T0 + HOUR, after: () => () => {} },
      recheckBot: async (botId, signal) => {
        checks.push(signal);
        await waiting.promise;
        if (!signal.aborted) await recheckFolder(record, botsRoot, botId, signal);
      },
    });
    expect(scheduler.tick()).toBe(0);
    expect(scheduler.tick()).toBe(0);
    expect(checks).toHaveLength(1);
    expect(record.view((state) => state.bot(BOT_ID)?.failure)).toBe("missing");
    // Another reader finds the folder before the scheduler's check finishes.
    await recheckFolder(record, botsRoot, BOT_ID);
    expect(record.view((state) => state.bot(BOT_ID)?.status)).toBe("ready");
    scheduler.stop();
    expect(checks[0]?.aborted).toBe(true);
    waiting.resolve();
    await new Promise<void>((resolve) => setImmediate(resolve));
    const due = () => record.readers()["checkins.due"]?.({ now: T0 + HOUR });
    expect(due()).toMatchObject({ value: [{ botId: BOT_ID }, { botId: BOT_ID }] });
    scheduler.start();
    expect(scheduler.tick()).toBe(0);
    await vi.waitFor(() => expect(due()).toMatchObject({ value: [] }), { timeout: 10_000 });
    expect(checks).toHaveLength(2);
    expect(scheduler.lastError).toBeUndefined();
    scheduler.stop();
  });

  it.each([
    ["change", "bot.update", { model: "m-2" }],
    ["picture", "bot.picture", { picture: null }],
  ] as const)(
    "#3035: a queued %s never writes the bot's settings into a folder at its path that lacks them",
    async (_, kind, payload) => {
      const botsRoot = tempDir("bots-");
      const record = testRecord(recordPath(), { botsRoot });
      commit(record, "bot.update", { botId: BOT_ID, model: "m-1" }, "update-1");
      commit(record, kind, { botId: BOT_ID, ...payload }, "second");
      const handlers = botEffectHandlers(record, botsRoot);
      let runs = 0;
      for (const name of ["bot.change", "bot.picture"]) {
        const handler = handlers[name]!;
        handlers[name] = async (effect) => {
          // As when it waits for a free lane: once the first has found the folder gone and marked
          // the bot missing, an empty folder is made at its path.
          if (++runs === 2) {
            await vi.waitFor(
              () => expect(record.view((s) => s.bot(BOT_ID)?.failure)).toBe("missing"),
              { timeout: 5_000, interval: 5 },
            );
            mkdirSync(join(botsRoot, BOT_ID));
          }
          return handler(effect);
        };
      }
      await record.startWorker({ handlers }).drain();
      expect(runs).toBe(2);
      expect(existsSync(join(botsRoot, BOT_ID, "bot.json"))).toBe(false);
      const read = botReaders({ record, botsRoot })["bot.file"]!;
      const answer = await read({ botId: BOT_ID, name: "SOUL.md" }, new AbortController().signal);
      expect(answer).not.toHaveProperty("value");
      expect(record.view((state) => state.bot(BOT_ID))).toMatchObject({
        status: "failed",
        failure: "missing",
      });
    },
  );

  it.each([
    ["is already marked missing", true],
    ["is ready and the routine is the first to find its folder gone", false],
  ] as const)(
    "#3035: a one-time routine whose bot %s waits across a restart and runs exactly once when the folder is back",
    async (_, marked) => {
      const path = recordPath();
      const botsRoot = tempDir("bots-");
      let record = testRecord(path, { botsRoot });
      const schedule = { kind: "once", at: T0 + HOUR };
      const created = commit(
        record,
        "checkin.create",
        { botId: BOT_ID, name: "Morning", text: "Plan the day.", schedule },
        "checkin-1",
      );
      const checkInId = created.receipt.made[0]!;
      if (marked) commit(record, "bot.folder", { botId: BOT_ID, missing: true }, "folder-1");
      expect(record.view((state) => state.bot(BOT_ID)?.status)).toBe(marked ? "failed" : "ready");
      let now = T0 + HOUR;
      let checked: ReturnType<typeof recheckFolder> = undefined;
      const scheduler = () =>
        createCheckInScheduler({
          record,
          clock: { now: () => now, after: () => () => {} },
          recheckBot: (botId, signal) => (checked = recheckFolder(record, botsRoot, botId, signal)),
        });
      const waiting = { enabled: true, nextRunAt: T0 + HOUR };
      expect(scheduler().tick()).toBe(0);
      expect(record.view((state) => state.bot(BOT_ID))).toMatchObject({ failure: "missing" });
      expect(record.view((state) => state.checkIn(checkInId))).toMatchObject(waiting);
      record.close();
      record = testRecord(path, { botsRoot });
      await checkBots({ record, botsRoot });
      now += HOUR;
      expect(scheduler().tick()).toBe(0);
      expect(record.view((state) => state.checkIn(checkInId))).toMatchObject(waiting);
      putBack(botsRoot, true);
      now += HOUR;
      const after = scheduler();
      expect(after.tick()).toBe(process.platform === "win32" ? 0 : 1);
      await checked;
      expect(after.lastError).toBeUndefined();
      expect(record.view((state) => state.checkIn(checkInId))).toMatchObject({ enabled: false });
      now += HOUR;
      expect(after.tick()).toBe(0);
      expect(record.view((state) => state.checkIn(checkInId))).toMatchObject({ enabled: false });
      const runs = record.readers()["checkin.runs"]!({ checkInId, limit: 200 });
      expect(runs).toMatchObject({ value: { runs: [{ status: "sent" }] } });
      expect((runs as { value: { runs: unknown[] } }).value.runs).toHaveLength(1);
    },
  );
});

it.each([
  ["running", "another id"],
  ["ready", "another id"],
  ["running", "another creation time"],
  ["ready", "another creation time"],
  ["missing", "another creation time"],
  ["mid-read", "another creation time"],
] as const)(
  "#3616: a replacement folder never runs with the original bot's grants (%s, %s)",
  async (when, difference) => {
    const path = recordPath();
    const botsRoot = tempDir("bots-");
    const options = { botsRoot, newId: randomUUID };
    let record = testRecord(path, options);
    putBack(botsRoot, true);
    const { connectionId } = testConnection(record, BOT_ID);
    const grant = {
      botId: BOT_ID,
      connectionId,
      capability: "read",
      mode: "allow",
      reviewed: record.shell().sequence,
    };
    const aside = join(tempDir("aside-"), BOT_ID);
    const replace = () => {
      renameSync(join(botsRoot, BOT_ID), aside);
      if (difference === "another id") {
        const other = createBot(botsRoot, {
          id: "bot-2",
          name: "Other",
          job: "Someone else's.",
          agent: "codex",
          at: 0,
        });
        renameSync(join(botsRoot, other.id), join(botsRoot, BOT_ID));
      } else putBack(botsRoot, false);
    };
    if (when === "mid-read") {
      afterRead.file = join(botsRoot, BOT_ID, "bot.json");
      afterRead.run = replace;
    } else if (when === "running") replace();
    else {
      if (when === "missing")
        commit(record, "bot.folder", { botId: BOT_ID, missing: true }, "gone");
      record.close();
      replace();
      record = testRecord(path, options);
      await checkBots({ record, botsRoot });
      expect(record.view((s) => s.bot(BOT_ID)?.failure)).toBe("missing");
      expect(record.shell().connections?.[0]?.grants).toEqual([]);
    }
    const resolve = createBotResolver({ record, botsRoot, rules: "" });
    expect.soft(await resolve(BOT_ID)).toBeUndefined();
    expect.soft(record.view((s) => s.bot(BOT_ID))).toMatchObject({ failure: "missing" });
    expect.soft(record.shell().connections?.[0]?.grants).toEqual([]);
    expect.soft(commit(record, "grant.set", grant, "late").receipt.status).toBe("refused");
    renameSync(join(botsRoot, BOT_ID), join(tempDir("other-"), BOT_ID));
    renameSync(aside, join(botsRoot, BOT_ID));
    await checkBots({ record, botsRoot });
    expect(record.view((s) => s.bot(BOT_ID)?.status)).toBe("ready");
    expect(commit(record, "grant.set", grant, "later").receipt.status).toBe("refused");
    expect(record.shell().connections?.[0]?.grants).toEqual([]);
  },
);

it("#7246: Undo counts an ordinary removal that finished first, also on a repeated receipt", async () => {
  const path = recordPath();
  const botsRoot = tempDir("bots-");
  const record = testRecord(path, { botsRoot });
  putBack(botsRoot, true);
  const db = new DatabaseSync(path);
  try {
    const botId = BOT_ID;
    const sequence = record.view((s) => s.bot(botId)!.botSequence);
    commit(record, "bot.remove", { botId }, "ordinary");
    commit(record, "bot.remove", { botId }, "undo");
    // Give the second move the generation checked by import.undo.bot.
    db.prepare(
      "UPDATE effects SET payload_json = json_set(payload_json, '$.removalSequence', ?) WHERE command_id = 'undo'",
    ).run(sequence);
    const answers: boolean[] = [];
    const wait = () =>
      record.afterImportRemoval("undo", new AbortController().signal, (removed) =>
        answers.push(removed),
      );
    wait();
    for (const queued of laneHeads(db)) {
      const move = claim(db, queued.effectId, T0)!;
      const report = await botEffectHandlers(record, botsRoot)["bot.remove"]!(move);
      commit(record, "bot.settle", report!.payload, reportCommandId(move.effectId));
      settle(db, move.effectId, "succeeded", T0);
    }
    wait();
    expect(answers).toEqual([true, true]);
    expect(record.view((s) => s.bot(botId))).toMatchObject({
      status: "removed",
      removedEntry: `${botId}-${T0}`,
      pending: 0,
      failure: null,
    });
  } finally {
    db.close();
  }
});

it("#7246: a delayed Undo neither moves nor settles a replacement after closing sessions", async () => {
  const path = recordPath();
  const botsRoot = tempDir("bots-");
  const record = testRecord(path, { botsRoot });
  putBack(botsRoot, true);
  const db = new DatabaseSync(path);
  try {
    commit(record, "bot.remove", { botId: BOT_ID }, "remove");
    const effect = laneHeads(db)[0]!;
    const removalSequence = record.view((s) => s.bot(BOT_ID)!.botSequence);
    effect.payload.removalSequence = removalSequence;
    let closes = 0;
    const remove = botEffectHandlers(record, botsRoot, async () => {
      closes++;
      // The other device purged the bot and made another, even at the same clock time.
      db.prepare("UPDATE bots SET bot_sequence = bot_sequence + 1, pending = 0 WHERE id = ?").run(
        BOT_ID,
      );
    })["bot.remove"]!;
    const result = await remove(effect);
    expect(result?.payload).toMatchObject({ ok: false, removalSequence });
    await remove(effect);
    expect(closes).toBe(1);
    expect(existsSync(join(botsRoot, BOT_ID, "bot.json"))).toBe(true);
    commit(
      record,
      "bot.settle",
      { botId: BOT_ID, work: "remove", ok: true, removalSequence },
      "old-result",
    );
    expect(record.view((s) => s.bot(BOT_ID)?.status)).toBe("ready");
  } finally {
    db.close();
  }
});

/** Run the queued move, leaving its report uncommitted as a crash would. */
async function moveWithoutReport(
  path: string,
  record: EngineRecord,
  botsRoot: string,
  botId: string,
  attempts = 1,
) {
  const db = new DatabaseSync(path);
  try {
    const id = laneHeads(db)[0]!.effectId;
    for (let n = 1; n < attempts; n++) {
      claim(db, id, T0);
      recoverRunning(db, T0);
    }
    const effect = claim(db, id, T0)!;
    const moved = await botEffectHandlers(record, botsRoot)["bot.remove"]!(effect);
    expect(moved?.payload).toMatchObject({ ok: true, entry: `${botId}-${T0}` });
  } finally {
    db.close();
  }
}

it.each([1, 2, MAX_ATTEMPTS])(
  "#3616: after the removal move and %i interrupted attempts, recovery ends grants and logs the remover once",
  async (attempts) => {
    const path = recordPath();
    const botsRoot = tempDir("bots-");
    const options = { botsRoot, newId: randomUUID };
    const first = testRecord(path, options);
    putBack(botsRoot, true);
    const { connectionId } = testConnection(first, BOT_ID);
    const remove = {
      id: "remove",
      kind: "bot.remove",
      deviceId: "phone",
      at: T0,
      payload: { botId: BOT_ID },
    };
    expect(first.commit(remove).receipt.status).toBe("accepted");
    if (attempts === 2) commit(first, "bot.update", { botId: BOT_ID, model: "m-1" }, "edit");
    await moveWithoutReport(path, first, botsRoot, BOT_ID, attempts);
    first.close();
    if (attempts === MAX_ATTEMPTS) {
      const other = tempDir("other-");
      putBack(other, false);
      renameSync(join(other, BOT_ID), join(botsRoot, BOT_ID));
    }
    const record = testRecord(path, options);
    await expect(Promise.resolve(checkBots({ record, botsRoot }))).resolves.toBeUndefined();
    expect(record.view((s) => s.bot(BOT_ID)?.status)).toBe("removed");
    expect(record.shell().connections?.[0]?.grants).toEqual([]);
    const worker = record.startWorker({ handlers: botEffectHandlers(record, botsRoot) });
    await worker.drain();
    expect(record.commit(remove).committed).toBe(false);
    expect.soft(record.view((s) => s.bot(BOT_ID)?.status)).toBe("removed");
    expect.soft(record.shell().connections?.[0]?.grants).toEqual([]);
    expect(record.readers()["connection.log"]!({ connectionId })).toMatchObject({
      value: {
        entries: [{ botId: BOT_ID, capability: "bot.remove", removedBy: "phone", count: 1 }],
      },
    });
    if (attempts === MAX_ATTEMPTS)
      expect(record.shell().bots).toContainEqual(
        expect.objectContaining({ name: "Other", status: "ready" }),
      );
    commit(record, "bot.restore", { botId: BOT_ID }, "restore");
    await worker.drain();
    expect(record.view((s) => s.bot(BOT_ID)?.status)).toBe("ready");
    expect(record.shell().connections?.[0]?.grants).toEqual([]);
  },
);

it.each([
  ["absent", 1],
  ["malformed", 1],
  ["malformed", MAX_ATTEMPTS],
] as const)(
  "#3616: %s settings after a move leave no removal entry and other bots recover (attempt %i)",
  async (settings, attempts) => {
    const path = recordPath();
    const botsRoot = tempDir("bots-");
    const options = { botsRoot, newId: randomUUID };
    const first = testRecord(path, options);
    putBack(botsRoot, true);
    for (const id of ["other", "kept"])
      createBot(botsRoot, { id, name: id, job: id, agent: "codex", at: 1 });
    await checkBots({ record: first, botsRoot });
    const { connectionId } = testConnection(first, BOT_ID);
    for (const botId of [BOT_ID, "other"]) {
      commit(first, "bot.remove", { botId }, `remove-${botId}`);
      await moveWithoutReport(path, first, botsRoot, botId, botId === BOT_ID ? attempts : 1);
    }
    first.close();
    const file = join(botsRoot, ".removed", `${BOT_ID}-${T0}`, "bot.json");
    if (settings === "absent") unlinkSync(file);
    else writeFileSync(file, "{");

    const record = testRecord(path, options);
    await expect(Promise.resolve(checkBots({ record, botsRoot }))).resolves.toBeUndefined();
    expect(record.shell().connections?.[0]?.grants).toEqual([]);
    expect(record.view((s) => s.bot("other")?.status)).toBe("removed");
    await record.startWorker({ handlers: botEffectHandlers(record, botsRoot) }).drain();
    expect(record.view((s) => s.bot(BOT_ID))).toMatchObject({
      status: "failed",
      failure: "missing",
      removedEntry: null,
    });
    expect(record.shell().connections?.[0]?.grants).toEqual([]);
    expect(record.readers()["connection.log"]!({ connectionId })).toMatchObject({
      value: { entries: [] },
    });
    const resolve = createBotResolver({ record, botsRoot, rules: "" });
    expect(await resolve("kept")).toBeDefined();
  },
);

it.each([
  ["absent", "turn"],
  ["malformed", "turn"],
  ["malformed", "repair"],
])(
  "#3616: %s settings permit a %s without keeping grants or accepting an older Allow",
  async (settings, step) => {
    const botsRoot = tempDir("bots-");
    const record = testRecord(recordPath(), { botsRoot });
    putBack(botsRoot, true);
    const { connectionId } = testConnection(record, BOT_ID);
    const grant = {
      connectionId,
      botId: BOT_ID,
      mode: "allow",
      capability: "read",
      reviewed: record.shell().sequence,
    };
    const file = join(botsRoot, BOT_ID, "bot.json");
    if (settings === "absent") unlinkSync(file);
    else writeFileSync(file, "not json");
    if (step === "repair") {
      commit(record, "bot.update", { botId: BOT_ID, model: "small" }, "edit");
      await record.startWorker({ handlers: botEffectHandlers(record, botsRoot) }).drain();
    }
    const resolve = createBotResolver({ record, botsRoot, rules: "" });
    expect((await resolve(BOT_ID))?.instructions).toContain("Its own.");
    expect(record.shell().connections?.[0]?.grants).toEqual([]);
    expect(commit(record, "grant.set", grant, "late").receipt.status).toBe("refused");
  },
);

it("#3616: restarting with a damaged settings file keeps a ready bot working without its grants", async () => {
  const path = recordPath();
  const botsRoot = tempDir("bots-");
  const options = { botsRoot, newId: randomUUID };
  const first = testRecord(path, options);
  putBack(botsRoot, true);
  const { connectionId } = testConnection(first, BOT_ID);
  const grant = {
    connectionId,
    botId: BOT_ID,
    mode: "allow",
    capability: "read",
    reviewed: first.shell().sequence,
  };
  first.close();
  const file = join(botsRoot, BOT_ID, "bot.json");
  writeFileSync(file, "not json");
  expect(listBots(botsRoot).notBots).toEqual([{ folder: BOT_ID, reason: "invalid" }]);
  const record = testRecord(path, options);
  await checkBots({ record, botsRoot });
  expect.soft(record.view((s) => s.bot(BOT_ID))).toMatchObject({ status: "ready", failure: null });
  expect(record.shell().connections?.[0]?.grants).toEqual([]);
  expect(commit(record, "grant.set", grant, "late").receipt.status).toBe("refused");
  const resolve = createBotResolver({ record, botsRoot, rules: "" });
  expect(await resolve(BOT_ID)).toMatchObject({ agent: "codex", instructions: "Its own.\n" });
});

/** bot-1 in its own folder, with an account it may read, and what the record says of that. */
function granted() {
  const path = recordPath();
  const botsRoot = tempDir("bots-");
  const record = testRecord(path, { botsRoot, newId: randomUUID });
  putBack(botsRoot, true);
  const { connectionId } = testConnection(record, BOT_ID);
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  db.exec("UPDATE connections SET subject_key = 'known'");
  const file = join(botsRoot, BOT_ID, "bot.json");
  onTestFinished(() => {
    unavailable.file = "";
  });
  return {
    ...{ db, botsRoot, record, file },
    resolve: createBotResolver({ record, botsRoot, rules: "" }),
    grants: () => record.shell().connections![0]!.grants,
    use: () => record.view((state) => state.grantUse(connectionId, BOT_ID, "read")),
  };
}
const LINK = `INSERT INTO chat_links (id, service, installation_id, workspace_id, place_id,
  sender_id, person_id, bot_id, audience, name, linked_at)
  VALUES ('link-1', 'slack', 'slack:W1', 'W1', 'U1', 'U1', 'me', '${BOT_ID}', 'private', '', 1)`;
const MAY_READ = [{ botId: BOT_ID, capability: "read", mode: "allow" }];

it("#8612: a start of the engine that can't open bot.json keeps what the bot was allowed, for no use until it can", async () => {
  const f = granted();
  unavailable.file = f.file;
  const since = new Set<string | undefined>();
  for (let start = 0; start < 2; start += 1) {
    await checkBots(f);
    since.add(f.record.view((state) => state.folderHeld(BOT_ID)));
    expect(f.record.view((state) => state.bot(BOT_ID))).toMatchObject({
      status: "ready",
      failure: null,
    });
    expect([f.grants(), f.use()]).toEqual([MAY_READ, "held"]);
  }
  // All of it is one time, so a chat is told once.
  expect(since.size).toBe(1);
  expect(await f.resolve(BOT_ID)).toMatchObject({
    instructions: "Its own.\n",
    withoutAccounts: true,
  });
  unavailable.file = "";
  await checkBots(f);
  expect([f.grants(), f.use()]).toEqual([MAY_READ, "allow"]);
  expect((await f.resolve(BOT_ID))!.withoutAccounts).toBeUndefined();
});

it("#8612: a start that can't open bot.json keeps the bot from its accounts also while a change of it waits", async () => {
  const f = granted();
  commit(f.record, "bot.update", { botId: BOT_ID, model: "newer" }, "update");
  unavailable.file = f.file;
  await checkBots(f);
  expect([f.grants(), f.use()]).toEqual([MAY_READ, "held"]);
  unavailable.file = "";
  await checkBots(f);
  expect([f.grants(), f.use()]).toEqual([MAY_READ, "allow"]);
});

for (const platform of ["linux", "win32"])
  for (const by of ["Check again", "a read of its file"])
    it(`#8612: ${by} on ${platform} finds a bot back that had lost its folder and then couldn't have bot.json opened`, async () => {
      const f = granted();
      const is = () =>
        f.record.view((s) => [s.bot(BOT_ID)?.failure, s.folderHeld(BOT_ID) !== undefined]);
      await markMissingDuringWrite(f.record);
      const scan = vi.spyOn(skills, "skillLinkCheck").mockResolvedValue("safe");
      onTestFinished(() => void scan.mockRestore());
      vi.stubGlobal("process", Object.create(process, { platform: { value: platform } }));
      onTestFinished(() => void vi.unstubAllGlobals());
      unavailable.file = f.file;
      await checkBots(f);
      expect(is()).toEqual(["missing", true]);
      unavailable.file = "";
      if (by === "Check again") await recheckFolder(f.record, f.botsRoot, BOT_ID);
      else {
        const read = botReaders(f)["bot.file"]!;
        const answer = await read({ botId: BOT_ID, name: "SOUL.md" }, new AbortController().signal);
        expect(answer).toMatchObject({ value: { text: "Its own.\n" } });
      }
      expect(is()).toEqual([null, false]);
      // What it was allowed ended when its folder was gone.
      expect([f.grants(), f.use()]).toEqual([[], "off"]);
    });

it("#8612: on Windows only a full look finds a bot back that was missing its folder when bot.json opens again", async () => {
  const f = granted();
  const is = () =>
    f.record.view((s) => [s.bot(BOT_ID)?.failure, s.folderHeld(BOT_ID) !== undefined]);
  await markMissingDuringWrite(f.record);
  const scan = vi.spyOn(skills, "skillLinkCheck").mockResolvedValue("unchecked");
  onTestFinished(() => void scan.mockRestore());
  vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
  onTestFinished(() => void vi.unstubAllGlobals());
  unavailable.file = f.file;
  await checkBots(f);
  expect(is()).toEqual(["missing", true]);
  unavailable.file = "";
  expect(folderHeldNow(f.record, f.botsRoot, BOT_ID)).toBe(false);
  expect(is()).toEqual(["missing", false]);
  expect(await f.resolve(BOT_ID)).toBeUndefined();
  await recheckFolder(f.record, f.botsRoot, BOT_ID);
  expect(is()).toEqual(["missing", false]);
  scan.mockResolvedValue("safe");
  await recheckFolder(f.record, f.botsRoot, BOT_ID);
  expect(is()).toEqual([null, false]);
});

it("#8612: a start that finds another bot's folder at the bot's path ends its access also while a change of it waits", async () => {
  const f = granted();
  f.db.exec(LINK);
  commit(f.record, "bot.update", { botId: BOT_ID, model: "newer" }, "update");
  const bot = JSON.parse(readFileSync(f.file, "utf8")) as object;
  writeFileSync(f.file, JSON.stringify({ ...bot, createdAt: 7 }));
  await checkBots(f);
  const row = () => f.record.view((state) => state.bot(BOT_ID));
  expect(row()).toMatchObject({ status: "ready", failure: "missing", pending: 1 });
  // The write that waited can't open the file to find out.
  unavailable.file = f.file;
  await f.record.startWorker({ handlers: botEffectHandlers(f.record, f.botsRoot) }).drain();
  expect(row()).toMatchObject({ failure: "missing", pending: 0 });
  expect([f.grants(), f.use()]).toEqual([[], "off"]);
  expect(f.db.prepare("SELECT id FROM chat_links").all()).toEqual([]);
});

it.each(["run", "start"])(
  "#8612: a %s that can't look at the bot's folder for a moment keeps its accounts and links",
  async (kind) => {
    const f = granted();
    f.db.exec(LINK);
    const has = () => [f.grants(), f.db.prepare("SELECT id FROM chat_links").all().length, f.use()];
    const look = async () => {
      if (kind === "start") return void (await checkBots(f));
      return (await f.resolve(BOT_ID))!.withoutAccounts;
    };
    unseen.path = join(f.botsRoot, BOT_ID);
    expect(await look()).toBe(kind === "run" ? true : undefined);
    expect(unseen.path).toBe("");
    expect(has()).toEqual([MAY_READ, 1, "held"]);
    expect(await look()).toBeUndefined();
    expect(has()).toEqual([MAY_READ, 1, "allow"]);
    // Nor does the look before a routine take the folder for gone.
    unseen.path = join(f.botsRoot, BOT_ID);
    recheckFolder(f.record, f.botsRoot, BOT_ID);
    expect(unseen.path).toBe("");
    expect(has()).toEqual([MAY_READ, 1, "allow"]);
  },
);

it("#8612: bot.json closed between two looks of one start is held, not taken as another bot's", async () => {
  const f = granted();
  afterRead.file = f.file;
  afterRead.run = () => {
    unavailable.file = f.file;
  };
  await checkBots(f);
  expect([f.grants(), f.use()]).toEqual([MAY_READ, "held"]);
});

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "#8612: a start that can read bot.json and not write in the folder takes nothing from the bot",
  async () => {
    const f = granted();
    writeFileSync(f.file, readFileSync(f.file, "utf8").replaceAll("\n", ""));
    chmodSync(join(f.botsRoot, BOT_ID), 0o500);
    onTestFinished(() => chmodSync(join(f.botsRoot, BOT_ID), 0o700));
    await checkBots(f);
    expect([f.grants(), f.use()]).toEqual([MAY_READ, "allow"]);
    // One that was missing isn't back yet, as before.
    f.db.exec("UPDATE bots SET failure = 'missing'");
    await checkBots(f);
    expect(f.record.view((state) => state.bot(BOT_ID)?.failure)).toBe("missing");
  },
);

it("#8612: a bot that works on another computer runs without accounts too while bot.json can't be opened", async () => {
  const f = granted();
  f.db.exec("UPDATE bots SET works_on = 'air'");
  expect((await f.resolve(BOT_ID))!.withoutAccounts).toBeUndefined();
  unavailable.file = f.file;
  expect((await f.resolve(BOT_ID))!.withoutAccounts).toBe(true);
  expect(f.use()).toBe("held");
});

it("#8612: a look at the bot that starts no run changes nothing", async () => {
  const f = granted();
  unavailable.file = f.file;
  expect(f.resolve.preview(BOT_ID, "task-1")).toBeDefined();
  recheckFolder(f.record, f.botsRoot, BOT_ID);
  expect([f.grants(), f.use()]).toEqual([MAY_READ, "allow"]);
});

it.each(["damaged", "too large", "gone", "another bot's", "folder gone"])(
  "#8612: a bot whose settings are %s after they couldn't be opened loses its access for good, as before",
  async (settings) => {
    const f = granted();
    unavailable.file = f.file;
    await f.resolve(BOT_ID);
    expect(f.use()).toBe("held");
    unavailable.file = "";
    if (settings === "damaged") writeFileSync(f.file, "not json");
    // All that is read of it is its own settings and spaces. What follows isn't JSON.
    else if (settings === "too large")
      writeFileSync(f.file, `${readFileSync(f.file, "utf8").padEnd(65_536)}x`);
    else if (settings === "gone") unlinkSync(f.file);
    else if (settings === "folder gone")
      renameSync(join(f.botsRoot, BOT_ID), join(tempDir("away-"), BOT_ID));
    else {
      const bot = JSON.parse(readFileSync(f.file, "utf8")) as object;
      writeFileSync(f.file, JSON.stringify({ ...bot, createdAt: 7 }));
    }
    await f.resolve(BOT_ID);
    expect([f.grants(), f.use()]).toEqual([[], "off"]);
    expect(f.record.view((state) => state.folderHeld(BOT_ID))).toBeUndefined();
  },
);
