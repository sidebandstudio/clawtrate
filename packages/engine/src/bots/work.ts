// What joins the bots' folders to the record: the file work the bot commands queue, the check at
// start, what a turn needs to know of a bot, and the direct requests an app makes of a bot's own
// files, which are answered at once and never stored in the record.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import type { EngineRecord } from "../record.ts";
import type { DirectCall } from "../server.ts";
import type { BotSetup } from "../turns/runner.ts";
import { typeOf } from "../tools/send-file.ts";
import type { Payload, StateView } from "../types.ts";
import { TASK_FILES_PAGE } from "../turns/changes.ts";
import {
  isOffered,
  missingFolderWords,
  NOT_OFFERED_LINE,
  NOT_ONE_LINE,
  type BotCommand,
  type FolderFilePiece,
  type TaskChangedFile,
} from "../wire/frames.ts";
import {
  EngineClosingError,
  MAX_TASKLESS_LANES,
  type EffectHandler,
  type EffectReport,
} from "../worker.ts";
import type { Bot } from "./index.ts";
import {
  clearUnfinishedCreate,
  createBot,
  FOLDER_FILE_MAX_BYTES,
  FOLDER_PAGE,
  FOLDER_PIECE_BYTES,
  botPathFacts,
  findBots,
  listBotFiles,
  listBotFolder,
  moveBot,
  ownSkills,
  purgeRemovedBot,
  readBot,
  readBotFile,
  readBotPicture,
  readBotPiece,
  readBotSkill,
  removeBot,
  repairBot,
  restoreBot,
  searchBotFolder,
  setPicture,
  shownName,
  turnText,
  WORKSPACE_SEARCH_HITS,
  WORKSPACE_SEARCH_QUERY_MAX_CHARS,
  writeBot,
  writeBotFile,
} from "./index.ts";
import { asMessage, BotError } from "./files.ts";
import { heldBot, pictureInput, sentence, type BotWork } from "./record.ts";
import { carriesLinksOut, carriesLinksOutSync, folderSeen } from "./skills.ts";
import type { TrashPlace } from "./trash.ts";

const text = (payload: Payload, key: string): string => String(payload[key]);
const entryOf = (payload: Payload): string | null =>
  typeof payload.entry === "string" ? payload.entry : null;

/**
 * The settings a change queued by the version before this one names: the row takes them when it
 * settles, written or not, once. A change queued now names none: they were set by its command.
 */
function settingsBefore(payload: Payload): Payload | undefined {
  if (payload.change === undefined) return undefined;
  const { name: _name, ...set } = payload.change as Payload;
  if (typeof payload.subscription === "string") set.subscription = payload.subscription;
  return Object.keys(set).length === 0 ? undefined : set;
}

/**
 * The report of a bot's file work: what it left, or the code of why it failed. Never retried, but
 * for work the engine's close stopped, which runs at the next start.
 */
function report(
  work: BotWork,
  run: (payload: Payload) => Payload | Promise<Payload>,
): EffectHandler {
  return async (effect): Promise<EffectReport> => {
    const botId = text(effect.payload, "botId");
    const { requestId, makeId } = effect.payload;
    const before = settingsBefore(effect.payload);
    const asked = {
      ...(typeof requestId === "string" ? { requestId } : {}),
      // An undo's removal: its report marks the make's line undone.
      ...(typeof makeId === "string" ? { makeId } : {}),
      ...(before === undefined ? {} : { set: before }),
    };
    try {
      const done = await run(effect.payload);
      return { kind: "bot.settle", payload: { botId, work, ok: true, ...asked, ...done } };
    } catch (error) {
      if (error instanceof EngineClosingError) throw error;
      const failure = error instanceof BotError ? error.code : "unavailable";
      return { kind: "bot.settle", payload: { botId, work, ok: false, failure, ...asked } };
    }
  };
}

/**
 * The worker's pools for the bots' file work. A removal waits for the bot's sessions and skill steps
 * to end, as long as a step's program runs, so removals wait in a pool of their own, as many at once
 * as before, and never take the lanes a Stop, an answer or steering needs.
 */
export const BOT_WORK_POOLS: Readonly<Record<string, number>> = {
  "bot.remove": MAX_TASKLESS_LANES,
};

/** The bot a create left, when the folder already holds it (the engine stopped after making it). */
function madeBefore(root: string, payload: Payload): Bot | undefined {
  try {
    const bot = readBot(root, text(payload, "botId"));
    return bot.createdAt === payload.createdAt && bot.name === payload.name ? bot : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The worker's handlers for the bots' effects, over the folders under `botsRoot`. A removal waits
 * for `closeBot` to close the bot's open sessions before it moves the folder. A bot deleted for
 * good goes to the person's Trash in `trash`; without it, or with no Trash there, it is deleted.
 */
export function botEffectHandlers(
  record: EngineRecord,
  botsRoot: string,
  closeBot: (botId: string) => Promise<void> = async () => {},
  trash?: TrashPlace,
): Record<string, EffectHandler> {
  // The worker starts a batch of writes together, before it commits any of their reports. A
  // change that finds a folder missing must tell the other writes in that batch too.
  const missing = new Set<string>();
  const change = (
    write: (payload: Payload, bot: Bot, seen: ReturnType<typeof folderSeen>) => Payload,
  ) =>
    report("change", async (payload) => {
      const botId = text(payload, "botId");
      let row = record.view((state) => state.bot(botId));
      if (row === undefined) throw new BotError("not-found", "no such bot");
      try {
        const back = row.failure === "missing" || missing.has(botId);
        const seen = back ? await returningFolder(botsRoot, botId) : undefined;
        // Read again after the check: what the record holds now is what is written.
        if (back) row = record.view((state) => state.bot(botId));
        if (row === undefined) throw new BotError("not-found", "no such bot");
        const written = write(payload, heldBot(row), seen);
        // The report can arrive after a read finds the folder gone. Only a write that
        // checked a returning folder can report its recovery.
        return back ? { ...written, returned: true } : written;
      } catch (error) {
        if (error instanceof BotError && error.code === "not-found") {
          missing.add(botId);
          queueMicrotask(() => missing.delete(botId));
        }
        throw error;
      }
    });
  const handlers: Record<string, EffectHandler> = {
    "bot.create": report("create", (payload) => {
      const bot =
        madeBefore(botsRoot, payload) ??
        createBot(botsRoot, {
          id: text(payload, "botId"),
          name: text(payload, "name"),
          ...(typeof payload.label === "string" && { label: payload.label }),
          ...(typeof payload.job === "string" && { job: payload.job }),
          ...(typeof payload.instructions === "string" && { instructions: payload.instructions }),
          ...(typeof payload.instructionsFrom === "string" && {
            instructionsFrom: payload.instructionsFrom,
          }),
          ...(typeof payload.soul === "string" && { soul: payload.soul }),
          ...(typeof payload.copyOf === "string" && { copyOf: payload.copyOf }),
          agent: payload.agent as Bot["agent"],
          // A copy's picture is its source's, read with its files.
          picture: payload.copyOf === undefined ? pictureInput(payload.picture) : null,
          model: payload.model as string | null,
          effort: payload.effort as string | null,
          fast: payload.fast === true,
          permissions: payload.permissions as Bot["permissions"],
          at: payload.createdAt as number,
        });
      return { bot };
    }),
    "bot.move": report("create", async (payload) => {
      const from = text(payload, "from");
      // On Windows the folder moved is checked again as it is now, and only that one moves.
      const checked = process.platform === "win32" ? await movable(botsRoot, from) : undefined;
      return { bot: moveBot(botsRoot, from, text(payload, "botId"), {}, checked) };
    }),
    "bot.change": change((payload, bot, seen) => {
      // A rename's new name, which the row takes once it is written; one queued before names it in
      // its change, with the settings it carried.
      const { name = payload.name, ...set } = (payload.change ?? {}) as Payload;
      const next: Payload = { ...bot, ...set };
      if (typeof name === "string") next.name = name;
      if (next.label === null) delete next.label;
      return {
        bot: writeBot(botsRoot, bot.id, next as unknown as Bot, seen),
        ...(payload.rename === undefined ? {} : { rename: payload.rename }),
      };
    }),
    "bot.picture": change((payload, kept, seen) => {
      const bot = setPicture(botsRoot, kept.id, pictureInput(payload.picture), kept, seen);
      return { bot, pictureSet: true };
    }),
    "bot.remove": report("remove", async (payload) => {
      const botId = text(payload, "botId");
      await closeBot(botId);
      try {
        return { entry: removeBot(botsRoot, botId, payload.at as number) };
      } catch (error) {
        // A failed bot is always removed: what its create left is cleared, anything else stays.
        if (payload.failed !== true) throw error;
        clearUnfinishedCreate(botsRoot, botId);
        return { entry: null };
      }
    }),
    "bot.restore": report("restore", (payload) => ({
      bot: restoreBot(botsRoot, entryOf(payload) ?? ""),
    })),
    "bot.purge": report("purge", (payload) => {
      const entry = entryOf(payload);
      // Where its folder went; a bot whose create left no folder says nothing.
      return entry === null ? {} : { folder: purgeRemovedBot(botsRoot, entry, trash) };
    }),
  };
  // File work queued before the record named an agent this build doesn't offer never runs on that
  // bot's folder: it settles as skipped, and the bot's row keeps what it had.
  return Object.fromEntries(
    Object.entries(handlers).map(([kind, handler]): [string, EffectHandler] => [
      kind,
      async (effect) => {
        const row = record.view((state) => state.bot(text(effect.payload, "botId")));
        if (row === undefined || isOffered(row.agent)) return handler(effect);
        return { kind: "bot.settle", payload: { botId: row.id, ok: false, skipped: true } };
      },
    ]),
  );
}

/**
 * Compares the bots root with the record, before the worker starts: a valid bot folder with no
 * row is adopted, a ready bot whose folder is gone is failed, and a bot a crash left `creating`
 * is finished or failed. Nothing is deleted. The folders are read first, with nothing written;
 * only a bot's folder that is not held back (`heldBack`) has its engine files written again where
 * they differ, in the folder read, and one that cannot be is not adopted.
 */
export function checkBots(options: { record: EngineRecord; botsRoot: string; at?: number }): void {
  const { record, botsRoot, at = Date.now() } = options;
  const { bots, notBots } = findBots(botsRoot);
  const present = [...bots.map(({ bot }) => bot.id), ...notBots.map((entry) => entry.folder)];
  const found: Bot[] = [];
  for (const { bot, seen } of bots) {
    if (heldBack(record, botsRoot, bot.id, seen)) continue;
    try {
      found.push(repairBot(botsRoot, bot.id, seen));
    } catch {
      // Still among the folders present, so no new bot takes its id; the next start tries again.
    }
  }
  record.commit({
    id: `bots-check:${randomUUID()}`,
    kind: "bot.check",
    payload: { found, present },
    at,
  });
}

/**
 * On Windows, whether a folder the check would adopt stays where it is, as it is, not adopted: one
 * whose places may carry a link out of it once adopted (`carriesLinksOut`). A folder with no row,
 * or with the row of a bot being made or failed, is adopted at its own path; one with a removed
 * bot's id is moved to a new id. A link to a skill is a junction there, which holds its target's
 * whole path, so a folder that moves takes along links to where it was, and a bot put back there
 * later would have its skills reached through them. It is still among the folders present, so no
 * new bot takes its id; each start decides it again. The folder checked must be the one `seen`.
 */
function heldBack(
  record: EngineRecord,
  botsRoot: string,
  id: string,
  seen: { dev: bigint; ino: bigint },
): boolean {
  if (process.platform !== "win32") return false;
  const row = record.view((state) => state.bot(id));
  // A queued write checks a missing folder itself. Leave it untouched until then.
  if (row?.status === "ready") return row.failure === "missing";
  return carriesLinksOutSync(join(botsRoot, id), row?.status === "removed", seen);
}

/**
 * On Windows, the ids of the bot folder `from`, a removed bot's that the check would adopt under a
 * new id, as it is now, before it moves: refused, and left as it is, when its places may carry a link
 * out of it once moved (`carriesLinksOut`), as the check found it might not when it queued the move.
 */
async function movable(botsRoot: string, from: string): Promise<{ dev: bigint; ino: bigint }> {
  const path = join(botsRoot, from);
  const seen = folderSeen(path);
  if (seen === undefined || (await carriesLinksOut(path, true, seen))) {
    throw new BotError("unavailable", "the folder's skill links would lead out of it once moved");
  }
  return seen;
}

/** A missing folder can come back in place only with the same skill links allowed at startup. */
async function returningFolder(botsRoot: string, botId: string) {
  if (process.platform !== "win32") return undefined;
  const folder = join(botsRoot, botId);
  const seen = folderSeen(folder);
  if (seen === undefined || (await carriesLinksOut(folder, false, seen))) {
    throw new BotError("not-found", "no such bot");
  }
  return seen;
}

function folderChanged(record: EngineRecord, botId: string, missing: boolean): void {
  record.commit({
    id: `bot-folder:${randomUUID()}`,
    kind: "bot.folder",
    payload: { botId, missing },
    at: Date.now(),
  });
}

/** What a bot runs on, as the record has it: everything of `BotSetup` but its folder and text. */
export type BotSettings = Pick<
  BotSetup,
  "agent" | "subscription" | "home" | "model" | "effort" | "fast" | "permissions"
>;

/**
 * How a ready bot runs, from the record alone; undefined when it is not ready. It runs on its
 * subscription, or on its agent's default when that subscription is not of its agent. The one
 * source of these settings: a resolved setup is built from it and checked against it.
 */
export function botSettingsOf(state: StateView, botId: string): BotSettings | undefined {
  const bot = state.bot(botId);
  if (bot?.status !== "ready" || bot.failure === "missing") return undefined;
  const named = state.subscription(bot.subscription);
  const subscription = named?.agent === bot.agent ? named : undefined;
  return {
    agent: bot.agent,
    subscription: subscription?.id ?? bot.agent,
    ...(subscription?.home == null ? {} : { home: subscription.home }),
    ...(bot.model === null ? {} : { model: bot.model }),
    ...(bot.effort === null ? {} : { effort: bot.effort }),
    fast: bot.fast,
    permissions: bot.permissions === "full" ? "full-access" : "ask",
  };
}

/**
 * The agents whose program reads the bot's `AGENTS.md` from its folder itself: Claude Code through
 * the engine's `CLAUDE.md`, which imports it, and Codex, Kiro and GitHub Copilot in the folder
 * they work in. OpenCode reads no setup from its folder, so the engine hands it the file with the
 * bot's instructions.
 */
const READS_OWN_INSTRUCTIONS: readonly string[] = ["claude", "codex", "kiro", "copilot"];

/** A bot resolver; with `current`, the record's settings for a bot now, which a setup is held to. */
export interface BotResolver {
  (botId: string): Promise<BotSetup | undefined>;
  current?(botId: string): BotSettings | undefined;
  /** The missing-folder line for a ready bot whose folder is gone, which queued work can keep ready. */
  missing?(botId: string): string | undefined;
}

/**
 * Answers how a ready bot runs, or undefined when the bot is not ready. Its instructions are the
 * text of its own files; `rules`, the engine's own, go with them. Its settings are
 * `botSettingsOf`'s, which `current` answers again for the runner to hold a setup to.
 */
export function createBotResolver(options: {
  record: EngineRecord;
  botsRoot: string;
  rules: string;
}): BotResolver & Required<Pick<BotResolver, "current" | "missing">> {
  const { record, botsRoot, rules } = options;
  const current = (botId: string) => record.view((state) => botSettingsOf(state, botId));
  const resolve = async (botId: string): Promise<BotSetup | undefined> => {
    const settings = current(botId);
    if (settings === undefined) return undefined;
    let instructions: string;
    try {
      instructions = turnText(botsRoot, botId, {
        agentsMd: !READS_OWN_INSTRUCTIONS.includes(settings.agent),
      });
    } catch (error) {
      if (error instanceof BotError && error.code === "not-found")
        folderChanged(record, botId, true);
      return undefined;
    }
    return {
      folder: join(botsRoot, botId),
      ...settings,
      instructions,
      ...(rules === "" ? {} : { rules }),
    };
  };
  const missing = (botId: string) => {
    const row = record.view((state) => state.bot(botId));
    const folder = join(botsRoot, botId);
    if (row?.status !== "ready" || existsSync(folder)) return undefined;
    const { title, reason } = missingFolderWords(row.name, folder);
    return `${title} ${reason}`;
  };
  return Object.assign(resolve, { current, missing });
}

export const isReady = (record: EngineRecord, botId: string): boolean =>
  record
    .shell()
    .bots.some((bot) => bot.id === botId && bot.status === "ready" && bot.failure !== "missing");

/** Answers one direct request, a read or a call, at once: its value, or why it was refused. */
export type DirectRequest = (payload: Payload) => { value: unknown } | { refused: string };

/** The one reason given for a bot that cannot be read or written, whatever is on disk. */
const NO_SUCH_BOT = "No such bot.";

const payloadText = (payload: Payload, key: string): string => {
  const value = payload[key];
  if (typeof value !== "string") throw new BotError("invalid", `the request names its ${key}`);
  return value;
};

/** A request about one ready bot; any other bot is refused the same, whatever its folder holds. */
function aboutReadyBot(
  record: EngineRecord,
  answer: (botId: string, payload: Payload) => unknown,
): DirectRequest {
  return (payload) => {
    try {
      const botId = payloadText(payload, "botId");
      if (!isReady(record, botId)) return { refused: NO_SUCH_BOT };
      return { value: answer(botId, payload) };
    } catch (error) {
      return refusalOf(error);
    }
  };
}

/** Why the file work refused, as a request's answer; any other failure is thrown again. */
function refusalOf(error: unknown): { refused: string } {
  if (!(error instanceof BotError)) throw error;
  return { refused: error.code === "changed" ? "stale" : sentence(error.message) };
}

/**
 * Why a second `bot.workspace` or `bot.workspace.search` of one connection is refused while its
 * first still reads.
 */
export const STILL_READING = "Another folder is still being read.";
/** Why a search's query is refused. */
const NOT_A_QUERY = `a search is one line of 1 to ${WORKSPACE_SEARCH_QUERY_MAX_CHARS} characters`;
export const SEARCH_QUERY_REFUSED = sentence(NOT_A_QUERY);

const BAD_READ = "Bad read.";

/** A whole number from `payload[key]`, at least `least`; `fallback` when it is not given. */
function wholeNumber(payload: Payload, key: string, least: number, fallback: number): number {
  const value = payload[key] ?? fallback;
  if (!Number.isSafeInteger(value) || (value as number) < least) {
    throw new BotError("invalid", `the read's ${key} is a whole number`);
  }
  return value as number;
}

/**
 * A piece of the plain file at `payload.path` in the ready bot's folder: at most
 * `FOLDER_PIECE_BYTES` from `payload.offset`, never through a link at any part of the path, with
 * its type decided as `task.file` decides it. A file past `FOLDER_FILE_MAX_BYTES` gives its facts
 * and no bytes. `task.files.file` and `bot.workspace.file` both answer with it.
 */
export function folderFile(
  record: EngineRecord,
  botsRoot: string,
  botId: string,
  payload: Payload,
): { value: FolderFilePiece } | { refused: string } {
  const read = aboutReadyBot(record, (id, asked): FolderFilePiece => {
    const path = payloadText(asked, "path");
    const offset = wholeNumber(asked, "offset", 0, 0);
    const length = Math.min(
      wholeNumber(asked, "length", 1, FOLDER_PIECE_BYTES),
      FOLDER_PIECE_BYTES,
    );
    const piece = readBotPiece(botsRoot, id, path, offset, length, FOLDER_FILE_MAX_BYTES);
    const name = basename(path);
    const from = Math.min(offset, piece.size);
    return {
      name,
      type: typeOf(piece.head, name),
      size: piece.size,
      changedAt: piece.changedAt,
      offset: from,
      bytes: piece.bytes === undefined ? null : Buffer.from(piece.bytes).toString("base64"),
      done: piece.bytes === undefined || from + piece.bytes.byteLength >= piece.size,
    };
  });
  return read({ ...payload, botId }) as { value: FolderFilePiece } | { refused: string };
}

/** Why `bot.skill` refuses a skill whose file is not in the bot's own folder, or a command. */
const AGENTS_OWN_SKILL = "that skill is the agent's own; its text stays with the agent";

/** A read never writes in a bot's folder. A file read can change the record of whether it is there. */
export function botReaders(options: {
  record: EngineRecord;
  botsRoot: string;
}): Record<string, DirectRequest | DirectCall> {
  const { record, botsRoot } = options;
  /**
   * The list the record keeps, each entry with where it lives, worked out from the bot's folder
   * as it is now: `bot` for a skill of the folder's own `skills/`, `agent` for anything else.
   */
  const commands = (payload: Payload) => {
    const kept = record.readers()["bot.commands"]?.(payload) ?? { refused: BAD_READ };
    if (!("value" in kept)) return kept;
    const { commands: listed, at } = kept.value as { commands: BotCommand[]; at: number | null };
    const skills = listed.map((entry) => (entry.kind === "skill" ? entry.name : ""));
    const own = ownSkills(botsRoot, String(payload.botId), skills);
    const sourced = listed.map((entry, index): BotCommand => ({
      ...entry,
      source: own[index] ? "bot" : "agent",
    }));
    return { value: { commands: sourced, at } };
  };
  /** The connections, by their signal, with a folder being read. */
  const reading = new WeakSet<AbortSignal>();
  /** What the folder's page asks for, checked before anything is read. */
  const folderPage = aboutReadyBot(record, (botId, payload) => {
    const { path = "", after = null } = payload;
    if (typeof path !== "string" || (after !== null && typeof after !== "string")) {
      throw new BotError("invalid", "bad read");
    }
    // The mark is the last exact name given, encoded: it is never compared as it is shown.
    const mark = after === null ? null : Buffer.from(after, "base64url").toString();
    if (mark !== null && Buffer.from(mark).toString("base64url") !== after) {
      throw new BotError("invalid", "bad read");
    }
    const limit = Math.min(wholeNumber(payload, "limit", 1, FOLDER_PAGE), FOLDER_PAGE);
    return { botId, path, mark, limit };
  });
  return {
    "bot.files": aboutReadyBot(record, (botId) => ({ files: listBotFiles(botsRoot, botId) })),
    async "bot.file"(payload: Payload) {
      const { botId } = payload;
      if (typeof botId !== "string") return { refused: BAD_READ };
      const row = record.view((state) => state.bot(botId));
      if (row?.status !== "ready" && row?.failure !== "missing") return { refused: NO_SUCH_BOT };
      // Queued file work can defer the change to the record, but the read already knows the path.
      const missing = () => {
        const { title, reason } = missingFolderWords(row.name, join(botsRoot, botId));
        return { refused: `${title} ${reason}` };
      };
      try {
        // A folder put back under the same name must still belong to this bot.
        const seen = row.failure === "missing" ? await returningFolder(botsRoot, botId) : undefined;
        if (
          row.failure === "missing" &&
          readBot(botsRoot, botId, seen).createdAt !== row.createdAt
        ) {
          return missing();
        }
        const value = readBotFile(botsRoot, botId, payloadText(payload, "name"), seen);
        if (row.failure === "missing") folderChanged(record, botId, false);
        return { value };
      } catch (error) {
        if (error instanceof BotError && error.code === "not-found") {
          if (row.status === "ready") folderChanged(record, botId, true);
          return missing();
        }
        return refusalOf(error);
      }
    },
    "bot.commands": commands,
    // Only a skill of the bot's own folder: the engine reads nothing inside the agent's home.
    "bot.skill": aboutReadyBot(record, (botId, payload) => {
      const name = payloadText(payload, "name");
      const listed = commands({ botId });
      const entry =
        "value" in listed
          ? (listed.value.commands as BotCommand[]).find((each) => each.name === name)
          : undefined;
      if (entry === undefined) throw new BotError("not-found", "that bot has no such skill");
      const text = entry.source === "bot" ? readBotSkill(botsRoot, botId, name) : undefined;
      if (text === undefined) throw new BotError("invalid", AGENTS_OWN_SKILL);
      return { name, description: entry.description ?? "", text };
    }),
    // One folder of the bot's folder a level at a time, and a piece of a file in it.
    // One read of a folder at a time a connection: a second is refused while the first reads.
    async "bot.workspace"(payload: Payload, signal: AbortSignal) {
      if (reading.has(signal)) return { refused: STILL_READING };
      const asked = folderPage(payload);
      if ("refused" in asked) return asked;
      const { botId, path, mark, limit } = asked.value as {
        botId: string;
        path: string;
        mark: string | null;
        limit: number;
      };
      reading.add(signal);
      try {
        const { entries, next } = await listBotFolder(botsRoot, botId, path, mark, limit);
        const after = next === null ? null : Buffer.from(next).toString("base64url");
        return { value: { entries, next: after } };
      } catch (error) {
        return refusalOf(error);
      } finally {
        reading.delete(signal);
      }
    },
    /**
     * The files in the bot's folder whose names hold the query, case aside, walked as
     * `bot.workspace` reads and bounded (`searchBotFolder`); one read a connection, as it.
     */
    async "bot.workspace.search"(payload: Payload, signal: AbortSignal) {
      if (reading.has(signal)) return { refused: STILL_READING };
      const asked = aboutReadyBot(record, (botId, given) => {
        const { query } = given;
        const chars = typeof query === "string" ? [...query].length : 0;
        if (typeof query !== "string" || chars < 1 || chars > WORKSPACE_SEARCH_QUERY_MAX_CHARS) {
          throw new BotError("invalid", NOT_A_QUERY);
        }
        if (NOT_ONE_LINE.test(query)) throw new BotError("invalid", NOT_A_QUERY);
        const limit = wholeNumber(given, "limit", 1, WORKSPACE_SEARCH_HITS);
        return { botId, query, limit: Math.min(limit, WORKSPACE_SEARCH_HITS) };
      })(payload);
      if ("refused" in asked) return asked;
      const { botId, query, limit } = asked.value as {
        botId: string;
        query: string;
        limit: number;
      };
      reading.add(signal);
      try {
        return { value: await searchBotFolder(botsRoot, botId, query, limit) };
      } catch (error) {
        return refusalOf(error);
      } finally {
        reading.delete(signal);
      }
    },
    "bot.workspace.file": (payload: Payload) =>
      typeof payload.botId === "string"
        ? folderFile(record, botsRoot, payload.botId, payload)
        : { refused: BAD_READ },
    "bot.picture": aboutReadyBot(record, (botId) => {
      const picture = readBotPicture(botsRoot, botId);
      if (picture === undefined) return null;
      return { file: picture.file, bytes: Buffer.from(picture.bytes).toString("base64") };
    }),
  };
}

/**
 * The calls on a ready bot's own files. `bot.file.write` is held to the hash the caller read:
 * when the file changed since, it is refused with `stale` and nothing is written.
 */
export function botCallers(options: {
  record: EngineRecord;
  botsRoot: string;
}): Record<string, DirectRequest> {
  const { record, botsRoot } = options;
  return {
    "bot.file.write": aboutReadyBot(record, (botId, payload) => {
      // Never in the folder of a bot a newer build made on an agent this one doesn't offer.
      if (!isOffered(record.view((state) => state.bot(botId))?.agent)) {
        throw new BotError("invalid", asMessage(NOT_OFFERED_LINE));
      }
      const { hash } = payload;
      if (hash !== null && typeof hash !== "string") {
        throw new BotError("invalid", "the hash is the one the file was read with, or null");
      }
      const name = payloadText(payload, "name");
      const written = writeBotFile(botsRoot, botId, name, payloadText(payload, "text"), hash);
      // A bot a bot made can no longer be undone once a client has written to it.
      const id = `bot-file-written:${randomUUID()}`;
      record.commit({ id, kind: "bot.file.written", payload: { botId }, at: Date.now() });
      return { hash: written };
    }),
  };
}

const valueOf = <T>(
  answer: { value: unknown } | { refused: string } | undefined,
): T | { refused: string } =>
  answer === undefined ? { refused: BAD_READ } : "refused" in answer ? answer : (answer.value as T);

/**
 * `task.files`: a page of what the task's agent made, changed or removed, newest change first,
 * each with whether a plain file is at its path in its ready bot's folder now and its size.
 * `task.files.file`: a piece of one of them inside the bot's folder, read as `bot.workspace.file`.
 */
export function taskFileReaders(options: {
  record: EngineRecord;
  botsRoot: string;
}): Record<string, DirectRequest> {
  const { record, botsRoot } = options;
  return {
    "task.files"(payload) {
      const { taskId, after = null, limit = TASK_FILES_PAGE } = payload;
      if (typeof taskId !== "string") return { refused: BAD_READ };
      if (after !== null && !Number.isSafeInteger(after)) return { refused: BAD_READ };
      if (!Number.isSafeInteger(limit) || (limit as number) < 1) return { refused: BAD_READ };
      const page = valueOf<{
        botId: string;
        complete: boolean;
        rows: Payload[];
        next: number | null;
      }>(
        record.readers()["task.changes"]?.({
          taskId,
          after,
          limit: Math.min(limit as number, TASK_FILES_PAGE),
        }),
      );
      if ("refused" in page) return page;
      // Each row inside is walked as a file read walks it: one reached through a link is outside.
      const inside = page.rows.filter((row) => row.outside === 0).map((row) => String(row.path));
      const facts = isReady(record, page.botId)
        ? botPathFacts(botsRoot, page.botId, inside)
        : inside.map(() => ({ size: null, linked: false }));
      const factsOf = new Map(inside.map((path, index) => [path, facts[index]]));
      const files = page.rows.map((row): TaskChangedFile => {
        const fact = row.outside === 1 ? undefined : factsOf.get(String(row.path));
        const outside = fact === undefined || fact.linked;
        const path = outside ? (String(row.path).split("/").at(-1) as string) : String(row.path);
        const size = outside ? null : fact.size;
        return {
          path,
          name: shownName(path),
          outside,
          change: String(row.change) as TaskChangedFile["change"],
          at: Number(row.changed_at),
          turnId: String(row.turn_id),
          present: size !== null,
          size,
        };
      });
      return { value: { files, next: page.next, complete: page.complete } };
    },
    "task.files.file"(payload) {
      const { taskId, path } = payload;
      if (typeof taskId !== "string" || typeof path !== "string") return { refused: BAD_READ };
      const found = valueOf<{ botId: string; listed: boolean }>(
        record.readers()["task.change"]?.({ taskId, path }),
      );
      if ("refused" in found) return found;
      if (!found.listed) return { refused: "That file is not one the task changed." };
      return folderFile(record, botsRoot, found.botId, payload);
    },
  };
}
