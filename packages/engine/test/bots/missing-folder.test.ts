import type * as fs from "node:fs";
import { readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import {
  botEffectHandlers,
  botReaders,
  createBot,
  createCheckInScheduler,
  recheckFolder,
  type EngineRecord,
} from "../../src/index.ts";
import { recordPath, testRecord } from "../helpers.ts";

/** Runs once, just after the file at `file` is read and closed: a folder swapped in mid-read. */
const afterRead = vi.hoisted(() => ({ file: "", fd: -1, run: () => {} }));
vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof fs>();
  const openSync = ((path: fs.PathLike, ...rest: unknown[]) => {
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
  return {
    ...original,
    openSync,
    closeSync,
    default: { ...original, openSync, closeSync },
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

describe("a bot missing its folder", () => {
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
  ] as const)("#3149: before a routine fires, %s", (_, own, sent, row) => {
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
    const scheduler = createCheckInScheduler({
      record,
      clock: { now: () => T0 + HOUR, after: () => () => {} },
      recheckBot: (botId) => recheckFolder(record, botsRoot, botId),
    });
    expect(scheduler.tick()).toBe(sent);
    expect(record.view((state) => state.bot(BOT_ID))).toMatchObject(row);
  });
});
