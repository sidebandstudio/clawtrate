// What joins the bots' folders to the record: the file work the bot commands queue, the check at
// start, what a turn needs to know of a bot, and the direct requests an app makes of a bot's own
// files, which are answered at once and never stored in the record.
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { agentCommands, fromHome, leftToAsk, ownSettingsOnly } from "@clawtrate/agents";
import type { EngineRecord } from "../record.ts";
import { isFull } from "../record-copy.ts";
import type { Caller } from "../devices/devices.ts";
import type { From } from "../turns/speaker.ts";
import type { DirectCall } from "../server.ts";
import type { BotSetup, TurnRunner } from "../turns/runner.ts";
import { memoryPart } from "../turns/made-on.ts";
import { turnGetsProfile } from "../turns/speaker.ts";
import { typeOf } from "../tools/send-file.ts";
import type { Payload, SentFor, StateView } from "../types.ts";
import { TASK_FILES_PAGE } from "../turns/changes.ts";
import {
  isOffered,
  missingFolderWords,
  NOT_OFFERED_LINE,
  NOT_ONE_LINE,
  BOT_REPLACED,
  FILE_GONE,
  FILE_UNREADABLE,
  SETTING_UNDO_UNFINISHED,
  type BotCommand,
  type BotCommands,
  type BotCreated,
  type BotReferences,
  type ContextPart,
  type ReferenceOrigin,
  type FolderFilePiece,
  type MemoryScope,
  type RefusalKind,
  type TaskChangedFile,
  type TurnContext,
} from "../wire/frames.ts";
import {
  EngineClosingError,
  MAX_TASKLESS_LANES,
  type EffectHandler,
  type EffectReport,
} from "../worker.ts";
import { folderChanged, lookAtFolder } from "./look-at-folder.ts";
import type { Bot, BotFileEntry, FoundBot, NewBot, OwnFolder, PathFacts } from "./index.ts";
import {
  clearUnfinishedCreate,
  copyBot,
  createBot,
  FOLDER_FILE_MAX_BYTES,
  FOLDER_PAGE,
  FOLDER_PIECE_BYTES,
  botPathFacts,
  folderIdentity,
  findBots,
  listBotFiles,
  listBotFolder,
  moveBot,
  ownSkillFiles,
  skillMade,
  ownSkills,
  ownSkillsSince,
  pictureBefore,
  purgeRemovedBot,
  readBot,
  readBotFile,
  readBotPicture,
  readBotPiece,
  removeBot,
  repairBot,
  restoreBot,
  searchBotFolder,
  setPicture,
  shownName,
  joinParts,
  turnParts,
  WORKSPACE_SEARCH_HITS,
  WORKSPACE_SEARCH_QUERY_MAX_CHARS,
  writeBot,
  writeBotFile,
} from "./index.ts";
import { worksElsewhere } from "./bot.ts";
import { removedBots } from "./deleted.ts";
import { asMessage, BotError, inTurns } from "./files.ts";
import { afterFolderRequests, onceHelperAnswers } from "./hold-windows.ts";
import { SKILL_NOTHING_TO_UNDO, undoLearned, type LearnedSkill } from "./learned.ts";
import { keepChanges, lookOutside } from "./changes.ts";
import { KEPT_ALWAYS_FILE, isKeptAlwaysFile, keptAlways, removeKeptAlways } from "./kept-always.ts";
import { SETTING_FILES, undoSetting, UndoUnfinished } from "./own-settings.ts";
import {
  addSkill,
  archiveKeys,
  removalId,
  removalResult,
  removeSkill,
  restoreSkill,
} from "./skill-edits.ts";
import { splitSkill } from "./skill-file.ts";
import type { LibraryCopies } from "../library/copies.ts";
import {
  addReferenceFile,
  copiedFiles,
  foldedName,
  readReferenceFile,
  REFERENCE_FILES_MAX,
  referenceFiles,
  referenceOrigin,
  referencesNow,
  removeReferenceFile,
  skillFrom,
  type ListedReference,
} from "./references.ts";
import {
  addItem,
  addProfileItem,
  importNotes,
  undoNoteImport,
  changeItem,
  changeProfileItem,
  type ChangeRef,
  editItem,
  editProfileItem,
  itemSource,
  memoryWithTeams,
  teamNotes,
  shareableItem,
  type Listed,
  listMemory,
  listProfile,
  memoryChange,
  rememberedEntry,
  type MemoryPlace,
  profileHidden,
  profileItemSource,
  putItemBack,
  putProfileItemBack,
  removeItem,
  removeProfileItem,
  profileShut,
  restore,
  revert,
  saveBotMatches,
  seeMemory,
  writeItem,
  writeProfileItem,
  writtenByPerson,
} from "../memory/index.ts";
import { broughtAt } from "../import/record.ts";
import {
  heldBot,
  pictureInput,
  sameCopySource,
  sentence,
  type BotWork,
  type PictureAsked,
} from "./record.ts";
import { checkFolder, type CheckedFolder } from "./own-folder.ts";
import { carriesLinksOut, folderSeen, isSkillName, skillLinkCheck } from "./skills.ts";
import type { TrashPlace } from "./trash.ts";
import { OWNER_DOES } from "../devices/roles.ts";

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
    const { requestId, makeId, copyOf, deletedBy, asked } = effect.payload;
    const before = settingsBefore(effect.payload);
    const told = {
      ...(work === "remove" && { removedBy: effect.payload.removedBy }),
      ...(effect.payload.removalSequence !== undefined && {
        removalSequence: effect.payload.removalSequence,
      }),
      ...((work === "remove" || work === "purge") && { by: effect.payload.by }),
      ...(typeof requestId === "string" ? { requestId } : {}),
      // An undo's removal: its report marks the make's line undone.
      ...(typeof makeId === "string" ? { makeId } : {}),
      // A bot's own delete: its report says so in that bot's chat.
      ...(deletedBy === undefined ? {} : { deletedBy }),
      // One put back later, and by which bot when it was asked to.
      ...(work === "restore" && {
        later: effect.payload.later,
        putBackBy: effect.payload.putBackBy,
      }),
      // A bot's own change of its picture, or that change's Undo: its report says so in the chat.
      ...(asked === undefined ? {} : { asked }),
      ...(before === undefined ? {} : { set: before }),
    };
    try {
      const done = await run(effect.payload);
      return { kind: "bot.settle", payload: { botId, work, ok: true, ...told, ...done } };
    } catch (error) {
      if (error instanceof EngineClosingError) throw error;
      const failure =
        error instanceof BotError ? error.code : isFull(error) ? "disk-full" : "unavailable";
      // A copy that fails leaves no bot, and says which file stopped it.
      const file = error instanceof BotError ? error.file : undefined;
      const copy =
        work === "create" && typeof copyOf === "string"
          ? { copy: { failure, ...(file !== undefined && { file }) } }
          : {};
      return {
        kind: "bot.settle",
        payload: { botId, work, ok: false, failure, ...told, ...copy },
      };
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
  /** The bot as the record holds it when its file is written: what `bot.json` gets. */
  const heldNow = (botId: string): Bot => {
    const row = record.view((state) => state.bot(botId));
    if (row === undefined) throw new BotError("not-found", "no such bot");
    return heldBot(row);
  };
  // The worker starts a batch of writes together, before it commits any of their reports. A
  // change that finds a folder missing must tell the other writes in that batch too.
  const missing = new Set<string>();
  const change = (
    write: (
      payload: Payload,
      bot: Bot,
      back: boolean,
      seen: ReturnType<typeof folderSeen>,
    ) => Payload,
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
        const written = write(payload, heldBot(row), back, seen);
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
    "bot.create": report("create", async (payload) => {
      const copyOf = typeof payload.copyOf === "string" ? payload.copyOf : undefined;
      const before = madeBefore(botsRoot, payload);
      const input: NewBot = {
        id: text(payload, "botId"),
        name: text(payload, "name"),
        ...(typeof payload.label === "string" && { label: payload.label }),
        ...(typeof payload.job === "string" && { job: payload.job }),
        ...(typeof payload.instructions === "string" && { instructions: payload.instructions }),
        ...(typeof payload.instructionsFrom === "string" && {
          instructionsFrom: payload.instructionsFrom,
        }),
        ...(typeof payload.soul === "string" && { soul: payload.soul }),
        agent: payload.agent as Bot["agent"],
        // A copy's picture is its source's, read with its files.
        picture: copyOf === undefined ? pictureInput(payload.picture) : null,
        model: payload.model as string | null,
        effort: payload.effort as string | null,
        fast: payload.fast === true,
        permissions: payload.permissions as Bot["permissions"],
        at: payload.createdAt as number,
        closedTo: (payload.closedTo ?? null) as NonNullable<Bot["closedTo"]> | null,
      };
      if (copyOf === undefined) {
        const filesFrom = payload.instructionsFrom;
        const bot = before ?? createBot(botsRoot, input);
        return { bot, ...(typeof filesFrom === "string" && { filesFrom }) };
      }
      // A queued copy can start after another bot took the source's id.
      const checkSource = () => {
        if (
          "copySource" in payload &&
          !sameCopySource(
            record.view((state) => state.bot(copyOf)),
            payload.copySource,
          )
        )
          throw new BotError("not-found", asMessage(BOT_REPLACED));
      };
      if (before === undefined) checkSource();
      // Read in the same step as the source's skills are, so each row is of the files copied.
      const library = record.libraryRows();
      const owns = library.owns(copyOf);
      const shared = library
        .copyIds(copyOf)
        .map((skillId) => ({ ...library.copy(skillId, copyOf), own: owns[skillId] }));
      // A copy gets the files the person gave the source, as the record has them, that the source
      // still has. They are given from when the copy was made: what its own folder holds, so its
      // list and its files always match, also for one made before the engine stopped, or whose
      // folder is in place when the copy fails: that one is made.
      const whole = async (made: Bot) => {
        const files = await inTurns(copiedFiles(join(botsRoot, made.id)));
        // Its folder can't say that one came with an import: the source's row still does.
        const references = files.map((file) =>
          record.cameWithImport(copyOf, file.name, file.hash)
            ? { ...file, imported: true as const }
            : file,
        );
        return { bot: made, references };
      };
      const { bot, references } =
        before === undefined
          ? await copyBot(botsRoot, {
              ...input,
              copyOf,
              ...(payload.copySource !== undefined && {
                sourceCreatedAt: (payload.copySource as Bot).createdAt,
              }),
              checkSource,
              references: () => record.referencesGiven(copyOf),
            }).catch((error: unknown) => {
              const made = madeBefore(botsRoot, payload);
              if (made === undefined) throw error;
              return whole(made);
            })
          : await whole(before);
      library.duplicated(bot.id, shared, payload.from as From | undefined, bot.createdAt);
      const given = references.map((file) => ({ ...file, addedAt: bot.createdAt }));
      return { bot, filesFrom: copyOf, ...(given.length > 0 && { references: given }) };
    }),
    "bot.move": report("create", async (payload) => {
      const from = text(payload, "from");
      // On Windows the folder moved is checked again as it is now, and only that one moves.
      const checked = process.platform === "win32" ? await movable(botsRoot, from) : undefined;
      return { bot: moveBot(botsRoot, from, text(payload, "botId"), {}, checked) };
    }),
    "bot.change": change((payload, bot, back, seen) => {
      // A rename's new name, which the row takes once it is written; one queued before names it in
      // its change, with the settings it carried.
      const { name = payload.name, ...set } = (payload.change ?? {}) as Payload;
      const next: Payload = { ...bot, ...set };
      if (typeof name === "string") next.name = name;
      if (next.label === null) delete next.label;
      return {
        ...writeBot(botsRoot, bot.id, next as unknown as Bot, back, seen),
        ...(payload.rename === undefined ? {} : { rename: payload.rename }),
      };
    }),
    "bot.picture": change((payload, kept, back, seen) => {
      const { before, asked, requestId } = payload;
      const input =
        typeof before === "string"
          ? pictureBefore(botsRoot, kept.id, before, seen)
          : pictureInput(payload.picture);
      // The picture a change replaced isn't there any more: the bot keeps the one it has.
      if (input === undefined) return { skipped: true };
      // The file a bot's own change replaces is kept for its Undo.
      const own = asked as PictureAsked | undefined;
      const keep = own && "taskId" in own ? String(requestId) : undefined;
      const written = setPicture(botsRoot, kept.id, input, kept, back, seen, keep);
      return { ...written, pictureSet: true };
    }),
    "bot.remove": report("remove", async (payload) => {
      const botId = text(payload, "botId");
      const check = () => {
        if (
          payload.removalSequence !== undefined &&
          record.view((state) => state.bot(botId)?.botSequence) !== payload.removalSequence
        )
          throw new BotError("not-found", "no such bot");
      };
      check();
      await closeBot(botId);
      // Outside the failed-create cleanup: nothing of a replacement may be touched.
      check();
      try {
        const { createdAt } = heldNow(botId);
        return { entry: removeBot(botsRoot, botId, payload.at as number, createdAt) };
      } catch (error) {
        // A failed bot is always removed: what its create left is cleared, anything else stays.
        if (payload.failed !== true) throw error;
        clearUnfinishedCreate(botsRoot, botId);
        return { entry: null };
      }
    }),
    "bot.restore": report("restore", (payload) => ({
      bot: restoreBot(botsRoot, entryOf(payload) ?? "", heldNow(text(payload, "botId")).createdAt),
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
 * a folder Windows must check first stays out of use until its own scan finishes.
 */
export function checkBots(options: {
  record: EngineRecord;
  botsRoot: string;
  at?: number;
  signal?: AbortSignal;
}): void | Promise<void> {
  const { record, botsRoot, at = Date.now(), signal } = options;
  record.recoverRemovals(botsRoot, at);
  const { bots, notBots } = findBots(botsRoot);
  const present = bots.map(({ bot }) => bot.id);
  // Whose settings file is there and can't be opened now (`folder-held.ts`).
  const held: string[] = [];
  for (const { folder, reason } of notBots) {
    if (reason === "unavailable") held.push(folder);
    // The listing rejects a valid bot under another id just as it rejects broken settings.
    if (reason === "invalid") {
      const row = record.view((state) => state.bot(folder));
      if (row && isOffered(row.agent) && folderIdentity(botsRoot, row) === "missing") continue;
    }
    present.push(folder);
  }
  const settle = (found: Bot[], scope: Payload) => {
    record.commit({
      id: `bots-check:${randomUUID()}`,
      kind: "bot.check",
      payload: { found, present, held, ...scope },
      at,
    });
  };
  const repair = ({ bot, seen }: FoundBot): Bot[] => {
    try {
      return [repairBot(botsRoot, bot.id, seen)];
    } catch {
      // Its id stays taken. The next start tries again. A bot that is ready is still its own while
      // its settings file says so, or can't be opened to say.
      const row = record.view((state) => state.bot(bot.id));
      if (row?.status !== "ready" || row.failure === "missing") return [];
      const identity = folderIdentity(botsRoot, row, bot.id, seen);
      if (identity === "held") held.push(bot.id);
      return identity === "own" ? [bot] : [];
    }
  };
  const found: Bot[] = [];
  const pending = record.view((state) => state.folderChecks);
  const deferred = new Map<string, () => Promise<void>>();
  for (const entry of bots) {
    const { bot, seen } = entry;
    const { id } = bot;
    const row = record.view((state) => state.bot(id));
    if (row && row.status !== "removed" && row.createdAt !== bot.createdAt) {
      // Report the mismatch without repairing a different bot's files.
      if (row.failure !== "missing") found.push(bot);
      continue;
    }
    if (row?.failure === "missing" && record.view((state) => state.botWorkWaiting(id))) continue;
    if (process.platform !== "win32" || (row?.status === "ready" && row.failure !== "missing")) {
      found.push(...repair(entry));
      continue;
    }
    // A removed bot's id means a move. Its absolute junctions would point at the old folder.
    const check = async (): Promise<void | "unchecked"> => {
      const result = await skillLinkCheck(
        join(botsRoot, id),
        row?.status === "removed",
        seen,
        signal,
      );
      if (signal?.aborted) return;
      const current = record.view((state) => state.bot(id));
      if (
        current?.botSequence !== row?.botSequence ||
        current?.createdAt !== row?.createdAt ||
        current?.status !== row?.status ||
        current?.failure !== row?.failure ||
        record.view((state) => state.botWorkWaiting(id))
      )
        return;
      // A replacement folder or a new bot.json invalidates the scan, even under the same name.
      const own = folderIdentity(botsRoot, bot, id, seen) === "own";
      settle(own && result === "safe" ? repair(entry) : [], { checked: id });
      if (own && result === "unchecked") return "unchecked";
    };
    // Reserve even folders still in line. A routine waits only for its own bot's repair.
    const { promise, resolve } = Promise.withResolvers<void | "unchecked">();
    pending.set(id, { id, name: bot.name, done: promise });
    deferred.set(id, async () => {
      let result: void | "unchecked" = undefined;
      try {
        if (!signal?.aborted) result = await check();
      } finally {
        pending.delete(id);
        resolve(result);
      }
    });
  }
  settle(found, deferred.size ? { deferred: [...deferred.keys()] } : {});
  if (!deferred.size) return;
  // Bound the number of Windows processes, even on a first start with many folders.
  const checks = deferred.values();
  // A failed write must not strand the folders behind it. Report once both workers finish.
  let failure: { error: unknown } | undefined;
  const next = async () => {
    for (const check of checks) {
      try {
        await check();
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  return Promise.all([next(), next()]).then(() => {
    if (failure) throw failure.error;
  });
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

export const FOLDER_UNCHECKED = "The folder is back. Clawtrate couldn't check its skill links yet.";

/** A missing folder can come back in place only with the same skill links allowed at startup. */
async function returningFolder(
  botsRoot: string,
  botId: string,
  checking?: Pick<Bot, "id" | "createdAt">,
) {
  if (process.platform !== "win32") return undefined;
  const folder = join(botsRoot, botId);
  const seen = folderSeen(folder);
  if (seen === undefined) throw new BotError("not-found", "no such bot");
  const result = await skillLinkCheck(folder, false, seen);
  if (result === "safe") return seen;
  // A queued write must still report the folder as missing until it passes the check.
  if (
    result === "unchecked" &&
    checking &&
    folderIdentity(botsRoot, checking, botId, seen) === "own"
  ) {
    throw new BotError("unavailable", asMessage(FOLDER_UNCHECKED));
  }
  throw new BotError("not-found", "no such bot");
}

/**
 * Marks a ready bot whose folder is gone missing, and a bot that was missing its folder ready again
 * once its own folder is back at its path. Only that bot waits for its Windows scan.
 */
export function recheckFolder(
  record: EngineRecord,
  botsRoot: string,
  botId: string,
  signal?: AbortSignal,
): void | Promise<void | "unchecked"> {
  const { pending, row } = record.view((state) => ({
    pending: state.folderChecks.get(botId),
    row: state.bot(botId),
  }));
  if (pending) return pending.done;
  if (row?.status !== "ready" && row?.failure !== "missing") return;
  const back = row.failure === "missing" && process.platform === "win32";
  const folder = join(botsRoot, botId);
  let seen: ReturnType<typeof folderSeen>;
  if (back) {
    try {
      seen = folderSeen(folder);
    } catch {
      // Without a confirmed folder the bot stays missing. Let the scheduler decide the slot.
      return;
    }
    if (seen === undefined) return;
    return skillLinkCheck(folder, false, seen, signal).then((result) => {
      if (result === "unsafe" || signal?.aborted) return;
      const current = record.view((state) => state.bot(botId));
      if (current?.failure !== "missing" || current.createdAt !== row.createdAt) return;
      if (folderIdentity(botsRoot, current, botId, seen) !== "own") return;
      if (result === "unchecked") return "unchecked" as const;
      folderChanged(record, botId, "own", true);
    });
  }
  const identity = folderIdentity(botsRoot, row, botId, seen);
  if (identity === (row.failure === "missing" ? "own" : "missing"))
    folderChanged(record, botId, identity, true);
}

/** What a bot runs on, as the record has it: everything of `BotSetup` but its folder and text. */
export type BotSettings = Pick<
  BotSetup,
  | "agent"
  | "subscription"
  | "home"
  | "model"
  | "effort"
  | "fast"
  | "permissions"
  | "botRules"
  | "askFirst"
>;

/**
 * How a ready bot runs, from the record alone; undefined when it is not ready. It runs on its
 * subscription, or on its agent's default when that subscription is not of its agent. The one
 * source of these settings: a resolved setup is built from it and checked against it. A tool its
 * rules turn off is refused, so it isn't among those the bot asks about. `sent`: for a message that
 * waited, what it was sent for, in place of what the bot runs on now.
 */
export function botSettingsOf(
  state: StateView,
  botId: string,
  sent?: SentFor,
): BotSettings | undefined {
  const bot = state.bot(botId);
  if (bot?.status !== "ready" || bot.failure === "missing") return undefined;
  const on = sent ?? bot;
  const named = state.subscription(on.subscription);
  const subscription = named?.agent === on.agent ? named : undefined;
  const askFirst = leftToAsk(bot.askFirst, bot.rules?.deny ?? []);
  return {
    agent: on.agent,
    subscription: subscription?.id ?? on.agent,
    ...(subscription?.home == null ? {} : { home: subscription.home }),
    ...(on.model === null ? {} : { model: on.model }),
    ...(on.effort === null ? {} : { effort: on.effort }),
    fast: on.fast,
    permissions: bot.permissions === "full" ? "full-access" : "ask",
    ...(bot.rules === null ? {} : { botRules: bot.rules }),
    ...(askFirst.length > 0 && { askFirst }),
  };
}

/**
 * The agents whose program reads the bot's `AGENTS.md` from its folder itself: Claude Code through
 * the engine's `CLAUDE.md`, which imports it, and Codex, Kiro, GitHub Copilot and Antigravity in the
 * folder they work in. OpenCode reads no setup from its folder, so the engine hands it the file with
 * the bot's instructions, and hands it to Codex for a bot with rules or that asks first (`loadsOf`).
 * pi reads only the first of `AGENTS.override.md`, `AGENTS.md` and `CLAUDE.md` in a folder, so an
 * override would leave the bot's out: it is started reading none of them (`--no-context-files`), and
 * handed the file too.
 */
const READS_OWN_INSTRUCTIONS: readonly string[] = [
  "claude",
  "codex",
  "kiro",
  "copilot",
  "antigravity",
];

/** The files of a bot's folder each of those programs loads itself, in the order it loads them. */
const PROGRAM_LOADS: Readonly<Record<string, readonly string[]>> = Object.fromEntries(
  READS_OWN_INSTRUCTIONS.map((agent) => [
    agent,
    agent === "claude"
      ? ["CLAUDE.md", "AGENTS.md"]
      : agent === "antigravity"
        ? ["AGENTS.md", "GEMINI.md"]
        : ["AGENTS.md"],
  ]),
);

/** Those its program loads for this bot: none when it runs with the person's own settings alone. */
const loadsOf = ({
  agent,
  botRules,
  permissions,
}: Pick<BotSettings, "agent" | "botRules" | "permissions">) =>
  ownSettingsOnly(agent, botRules, permissions === "ask") ? [] : (PROGRAM_LOADS[agent] ?? []);

/**
 * A bot resolver, for a turn of the task `taskId` when given; with `current`, the record's settings
 * for a bot now, which a setup is held to.
 */
export interface BotResolver {
  (botId: string, taskId?: string, sent?: SentFor): Promise<BotSetup | undefined>;
  current?(botId: string, sent?: SentFor): BotSettings | undefined;
  /** The missing-folder line for a ready bot whose folder is gone, which queued work can keep ready. */
  missing?(botId: string): string | undefined;
  /** As it resolves for a turn of the task, with nothing recorded: no memory taken in. */
  preview?(botId: string, taskId: string): BotSetup | undefined;
}

/**
 * Answers how a ready bot runs, or undefined when the bot is not ready. Its instructions are the
 * text of its own files, with its memory: the person's profile in the folder `profile` too, when
 * this engine keeps one and the turn is given it (`turnGetsProfile`), and the
 * notes of the task it runs for. `rules`, the engine's own, go with them; for a bot on another
 * machine, what `elsewhereRules` answers for it when given, which name only the tools it has there. Its settings are
 * `botSettingsOf`'s, which `current` answers again for the runner to hold a setup to.
 */
export function createBotResolver(options: {
  record: EngineRecord;
  botsRoot: string;
  rules: string;
  elsewhereRules?: (machine: string) => string;
  profile?: string;
}): BotResolver & Required<Pick<BotResolver, "current" | "missing" | "preview">> {
  const { record, botsRoot, profile } = options;
  const current = (botId: string, sent?: SentFor) =>
    record.view((state) => botSettingsOf(state, botId, sent));
  /** A preview (`look` false) changes nothing: it takes no memory in and marks no folder gone. */
  const setupOf = (botId: string, taskId: string | undefined, look: boolean, sent?: SentFor) => {
    const settings = current(botId, sent);
    if (settings === undefined) return undefined;
    const row = record.view((state) => state.bot(botId));
    if (!row) return undefined;
    const identity = look ? lookAtFolder(record, botsRoot, row) : folderIdentity(botsRoot, row);
    if (identity === "missing") return undefined;
    const { worksOn } = sent ?? row;
    const elsewhere = worksElsewhere(worksOn);
    const shared = !elsewhere && profile !== undefined ? { profile } : {};
    const rules = (elsewhere && options.elsewhereRules?.(worksOn!)) || options.rules;
    let parts: ContextPart[];
    let remoteReferences: BotSetup["remoteReferences"];
    let loaded: string | undefined;
    // What a conversation is told nothing of, since it is not known (`givenText`).
    const unread = new Set<string>();
    try {
      // What changed in its memory since the engine last looked is not this turn's.
      if (look) {
        seeMemory({ record, botsRoot, ...shared }, botId, taskId);
      }
      // Only the computer where the session opens can check the files in its folder.
      const given = record.referencesGiven(botId);
      const ever = record.everGivenReferences(botId);
      if (elsewhere && ever) remoteReferences = given;
      // A folder on another machine has no copy of it yet (#2531), so its program is given it.
      const agentsMd = elsewhere || !loadsOf(settings).includes("AGENTS.md");
      const chat =
        taskId === undefined ? undefined : record.view((state) => state.botTeamChat(taskId));
      parts = turnParts(botsRoot, botId, {
        ...(chat && { teamNotes: teamNotes({ record, botsRoot }, chat.teamId, botId, look) }),
        agentsMd,
        ...(!elsewhere && {
          references: { files: referenceFiles(join(botsRoot, botId), given), ever },
        }),
        unread: (name, scope) =>
          unread.add(
            scope !== undefined
              ? memoryPart(name, scope)
              : name === "AGENTS.md"
                ? "instructions"
                : "job",
          ),
        ...(taskId !== undefined && { taskId }),
        ...(record.view((state) => turnGetsProfile(state, botId, taskId)) && shared),
      });
      // Its program loads the file itself, but only as it starts: a change opens its session anew.
      // Read as `bot.file` reads it: from the very folder whose `bot.json` is this bot's, or not
      // at all.
      if (!agentsMd) {
        try {
          loaded = readBotFile(botsRoot, botId, "AGENTS.md", row.createdAt).text.trim();
        } catch {
          unread.add("instructions");
        }
      }
    } catch (error) {
      if (look && error instanceof BotError && error.code === "not-found")
        folderChanged(record, botId, "missing");
      return undefined;
    }
    return {
      folder: join(botsRoot, botId),
      ...settings,
      instructions: joinParts(parts),
      ...(remoteReferences !== undefined && { remoteReferences }),
      parts,
      ...(loaded !== undefined && { loadedInstructions: loaded }),
      ...(unread.size > 0 && { unread: [...unread] }),
      ...(rules === "" ? {} : { rules }),
      ...(identity === "held" && { withoutAccounts: true as const }),
    };
  };
  const resolve: BotResolver = async (botId, taskId, sent) => setupOf(botId, taskId, true, sent);
  const preview = (botId: string, taskId: string) => setupOf(botId, taskId, false);
  const missing = (botId: string) => {
    const row = record.view((state) => state.bot(botId));
    const folder = join(botsRoot, botId);
    if (row?.status !== "ready" || existsSync(folder)) return undefined;
    // One that can't be looked at now isn't known to be gone.
    if (folderIdentity(botsRoot, row) === "held") return undefined;
    const { title, reason } = missingFolderWords(row.name, fromHome(folder, homedir()));
    return `${title} ${reason}`;
  };
  return Object.assign(resolve, { current, missing, preview });
}

export const isReady = (record: EngineRecord, botId: string): boolean =>
  record.view((state) => {
    const bot = state.bot(botId);
    return bot?.status === "ready" && bot.failure !== "missing";
  });

/** Answers one direct request, a read or a call, at once: its value, or why it was refused. */
export type DirectRequest = (
  payload: Payload,
) => { value: unknown } | { refused: string; kind?: RefusalKind };

/** The one reason given for a bot that cannot be read or written, whatever is on disk. */
const NO_SUCH_BOT = "No such bot.";

const payloadText = (payload: Payload, key: string): string => {
  const value = payload[key];
  if (typeof value !== "string") throw new BotError("invalid", `the request names its ${key}`);
  return value;
};

/** Which memory change a request is about: its turn, its call's work item, and its text. */
const changeRef = (payload: Payload): ChangeRef => {
  const { itemId } = payload;
  if (itemId !== undefined && typeof itemId !== "string") {
    throw new BotError("invalid", "the request names its itemId");
  }
  return {
    turnId: payloadText(payload, "turnId"),
    ...(itemId === undefined ? {} : { itemId }),
    title: payloadText(payload, "text"),
  };
};

/** A request about one ready bot; any other bot is refused the same, whatever its folder holds. */
function aboutReadyBot(
  record: EngineRecord,
  answer: (botId: string, payload: Payload, caller: Caller | undefined) => unknown,
  checkCreation = false,
): DirectRequest {
  return (payload: Payload, _signal?: AbortSignal, caller?: Caller) => {
    try {
      const botId = payloadText(payload, "botId");
      if (checkCreation && "createdBy" in payload) {
        const read = record.readers()["bot.created"]?.({ commandId: payload.createdBy });
        const made = read && "value" in read ? (read.value as BotCreated) : undefined;
        if (made?.state !== "made" || made.botId !== botId) return { refused: BOT_REPLACED };
      }
      if (!isReady(record, botId)) return { refused: NO_SUCH_BOT };
      if (
        "copySource" in payload &&
        !sameCopySource(
          record.view((state) => state.bot(botId)),
          payload.copySource,
        )
      )
        return { refused: BOT_REPLACED };
      return { value: answer(botId, payload, caller) };
    } catch (error) {
      return refusalOf(error);
    }
  };
}

/**
 * The bot's files, each note an import brought over with the app it came from (#6692), and when
 * while it is as it came. Who wrote it there isn't known.
 */
function withOrigin(record: EngineRecord, botId: string, files: BotFileEntry[]) {
  const [copied, imports] = record.view((state) => [
    state.importedFiles(botId),
    state.broughtFiles(botId),
  ]);
  const last = imports.at(-1);
  return files.map((file) => {
    if (last === undefined || !copied[file.name] || !file.name.startsWith("memory/")) return file;
    const came = broughtAt(imports, file.changedAt);
    return {
      ...file,
      broughtFrom: (came ?? last).product,
      ...(came !== undefined && { broughtAt: file.changedAt }),
    };
  });
}

/** Check the creation receipt in the same synchronous operation that lists or gives files. */
function aboutFileTarget(record: EngineRecord, answer: Parameters<typeof aboutReadyBot>[1]) {
  return aboutReadyBot(record, answer, true);
}

/** Whether the bot may have an "Always allow" its program keeps, in its folder on this computer. */
const keepsAlwaysHere = (record: EngineRecord, botId: string): boolean => {
  const bot = record.view((state) => state.bot(botId));
  return bot !== undefined && bot.keptAlways.length > 0 && bot.worksOn === null;
};

/** How the person saw the file listed that a removal names, or undefined when it doesn't say. */
function listedOf({ listed }: Payload): ListedReference | undefined {
  if (listed === undefined) return undefined;
  const { addedAt, missing } = (listed ?? {}) as Partial<Record<string, unknown>>;
  if (typeof addedAt !== "number" || typeof missing !== "boolean")
    throw new BotError("invalid", asMessage(LISTED_REFUSED));
  return { addedAt, missing };
}

/**
 * Whether `caller` may see and change the person's profile, and read what Claude Code kept of
 * "Always allow" and the file it is in: with a team, only its owner may.
 */
const seesProfile = (record: EngineRecord, caller: Caller | undefined): boolean =>
  caller === undefined || caller.owner === true || !record.view((state) => state.team());

/**
 * Where the bot's memory is for `caller`: shut from the profile for one who may not see it, and with
 * a chat's notes changed only by the person whose chat it is.
 */
function placeFor(
  { record, botsRoot, profile }: { record: EngineRecord; botsRoot: string; profile?: string },
  caller: Caller | undefined,
  own?: OwnFolder,
): MemoryPlace {
  const place = { record, botsRoot, own, ...(caller?.cantWrite && { cantNote: caller.cantWrite }) };
  if (profile === undefined) return place;
  return seesProfile(record, caller) ? { ...place, profile } : { ...place, shutProfile: profile };
}

/** A request about the person's profile alone; whoever may not see it is refused with `shut`. */
function aboutProfile(
  options: { record: EngineRecord; botsRoot: string; profile?: string },
  shut: () => BotError,
  answer: (place: MemoryPlace, payload: Payload) => unknown,
): DirectRequest {
  return (payload: Payload, _signal?: AbortSignal, caller?: Caller) => {
    try {
      if (!seesProfile(options.record, caller)) throw shut();
      return { value: answer(options, payload) };
    } catch (error) {
      return refusalOf(error);
    }
  };
}

/** A memory item's new text, or null to remove it. */
function itemTextOf({ text }: Payload): string | null {
  if (text !== null && typeof text !== "string") {
    throw new BotError("invalid", "the text is the item's new text, or null to remove it");
  }
  return text;
}

/** Why the file work refused, as a request's answer; any other failure is thrown again. */
function refusalOf(error: unknown): { refused: string; kind?: RefusalKind } {
  if (error instanceof UndoUnfinished) {
    return { refused: SETTING_UNDO_UNFINISHED, kind: "undo-unfinished" };
  }
  if (!(error instanceof BotError)) throw error;
  return { refused: error.code === "changed" ? "stale" : sentence(error.message) };
}

/** Why a second folder listing or search on the same connection has to try again. */
export const STILL_READING = "Another folder is still being read.";
/** Why a search's query is refused. */
const NOT_A_QUERY = `a search is one line of 1 to ${WORKSPACE_SEARCH_QUERY_MAX_CHARS} characters`;
export const SEARCH_QUERY_REFUSED = sentence(NOT_A_QUERY);

const BAD_READ = "Bad read.";
const LISTED_REFUSED = "The file's listing is when it was given and whether it is missing.";
const NO_SUCH_TASK = "No such task.";
/**
 * What stands where an untitled task's name goes in its preview: its next message names it, and
 * the bot is told that name, which no preview can know yet.
 */
export const NAME_PLACEHOLDER = "[task name]";
/**
 * The most of one part's text `task.context` answers. Only the bot's own files can be longer: with
 * the memory's limit and the situation's, the answer stays under the web host's result limit.
 */
export const CONTEXT_PART_MAX_CHARS = 32 * 1024;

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
 * and no bytes. `task.files.file` and `bot.workspace.file` both answer with it. With a team, the
 * file `bot.kept-always` lists from is the original owner's alone here too.
 */
export function folderFile(
  record: EngineRecord,
  botsRoot: string,
  botId: string,
  payload: Payload,
  caller: Caller | undefined,
): { value: FolderFilePiece } | { refused: string } {
  const read = aboutReadyBot(record, (id, asked): FolderFilePiece => {
    const path = payloadText(asked, "path");
    const offset = wholeNumber(asked, "offset", 0, 0);
    const length = Math.min(
      wholeNumber(asked, "length", 1, FOLDER_PIECE_BYTES),
      FOLDER_PIECE_BYTES,
    );
    const piece = readBotPiece(botsRoot, id, path, offset, length, FOLDER_FILE_MAX_BYTES);
    if (!seesProfile(record, caller) && isKeptAlwaysFile(join(botsRoot, id), path))
      throw new BotError("invalid", asMessage(OWNER_DOES));
    const name = basename(path);
    const from = Math.min(offset, piece.size);
    return {
      name,
      type: typeOf(piece.head, name),
      size: piece.size,
      changedAt: piece.changedAt,
      version: piece.version,
      offset: from,
      bytes: piece.bytes === undefined ? null : Buffer.from(piece.bytes).toString("base64"),
      done: piece.bytes === undefined || from + piece.bytes.byteLength >= piece.size,
    };
  });
  return read({ ...payload, botId }) as { value: FolderFilePiece } | { refused: string };
}

/** Check the task and bot only once the helper can take the read, on a live connection. */
const fileReader =
  (read: (payload: Payload, caller?: Caller) => ReturnType<DirectRequest>): DirectCall =>
  (payload, signal, caller) =>
    afterFolderRequests(() => (signal.aborted ? { refused: BAD_READ } : read(payload, caller)));

/** Why `bot.skill` refuses a skill whose file is not in the bot's own folder, or a command. */
const AGENTS_OWN_SKILL = "that skill is the agent's own; its text stays with the agent";

/** How long `bot.skills.unused` waits for its look at a bot's folder. */
export const UNUSED_LOOK_MS = 5000;

/**
 * A read never writes in a bot's folder. A file read can change the record of whether it is there,
 * and a memory read who saved what. `profile`: the person's profile's folder, when kept.
 */
export function botReaders(options: {
  record: EngineRecord;
  botsRoot: string;
  profile?: string;
  /** The turn runner's preview of a task's next turn; without it `task.context` is refused. */
  preview?: TurnRunner["preview"];
  /** `unusedSkills` of a bot's folder; without it no skill is said to be unused. */
  unusedSkills?: (folder: string) => Promise<readonly string[]>;
  folderReads?: Map<AbortSignal, Promise<unknown>>;
}): Record<string, DirectRequest | DirectCall> {
  const { record, botsRoot } = options;
  /** The looks for unused skills under way, by bot. */
  const looks = new Map<string, Promise<readonly string[]>>();
  /** Only Claude Code takes a skill by "/", and a bot on another computer has its folder there. */
  const unlistedSkills = (botId: string, at: number | null) => {
    const bot = record.view((state) => state.bot(botId));
    if (bot?.status !== "ready" || bot.agent !== "claude" || bot.worksOn !== null) return [];
    const library = record.libraryRows();
    // Off, a shared skill's copy stays in the folder until the bot's next run removes it.
    const leaving = library
      .copyIds(botId)
      .map((skillId) => library.copy(skillId, botId))
      .flatMap(({ on, has }) => (on || has === null ? [] : [has.name]));
    try {
      return ownSkillsSince(botsRoot, botId, at).filter(({ name }) => !leaving.includes(name));
    } catch {
      return [];
    }
  };
  /**
   * The list the record keeps, each entry with where it lives, worked out from the bot's folder
   * as it is now: `bot` for a skill of the folder's own `skills/`, `agent` for anything else.
   */
  const commands = (payload: Payload, unlisted = false) => {
    const kept = record.readers()["bot.commands"]?.(payload) ?? { refused: BAD_READ };
    if (!("value" in kept)) return kept;
    const { commands: reported, at } = kept.value as { commands: BotCommand[]; at: number | null };
    const listed = unlisted
      ? agentCommands([...reported, ...unlistedSkills(String(payload.botId), at)])
      : reported;
    const skills = listed.map((entry) => (entry.kind === "skill" ? entry.name : ""));
    const own = ownSkills(botsRoot, String(payload.botId), skills);
    const sourced = listed.map((entry, index): BotCommand => ({
      ...entry,
      source: own[index] ? "bot" : "agent",
    }));
    return { value: { commands: sourced, at } };
  };
  /** One folder read per connection, including a read finishing after its socket closed. */
  const reading = options.folderReads ?? new Map<AbortSignal, Promise<unknown>>();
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
    "bot.files": aboutReadyBot(record, (botId) => ({
      files: withOrigin(record, botId, listBotFiles(botsRoot, botId)),
    })),
    // None for a bot that doesn't ask first, works on another computer or has another agent, and none
    // when the look fails or takes too long: the list of skills stands without it.
    async "bot.skills.unused"({ botId }: Payload) {
      if (typeof botId !== "string") return { refused: BAD_READ };
      const bot = record.view((state) => state.bot(botId));
      if (bot?.status !== "ready") return { refused: NO_SUCH_BOT };
      const { agent, permissions, worksOn } = bot;
      if (agent !== "claude" || permissions !== "ask" || worksOn !== null)
        return { value: { names: [] } };
      // One look at a time for a bot: one that takes too long is waited for again, not begun again.
      const look =
        looks.get(botId) ??
        (options.unusedSkills?.(join(botsRoot, botId)) ?? Promise.resolve([]))
          .catch(() => [])
          .finally(() => looks.delete(botId));
      looks.set(botId, look);
      const late = new Promise<[]>((done) => setTimeout(done, UNUSED_LOOK_MS, []).unref());
      return { value: { names: await Promise.race([look, late]) } };
    },
    async "bot.file"(payload: Payload, signal: AbortSignal) {
      const { botId } = payload;
      if (typeof botId !== "string") return { refused: BAD_READ };
      const { before, pending } = record.view((state) => ({
        before: state.bot(botId),
        pending: state.folderChecks.get(botId),
      }));
      if (before?.status !== "ready" && before?.failure !== "missing")
        return { refused: NO_SUCH_BOT };
      // Check again must not clear the missing status while startup still owes the bot a repair.
      const checked = pending ? await pending.done : undefined;
      if (signal?.aborted) return { refused: BAD_READ };
      const row = pending ? record.view((state) => state.bot(botId)) : before;
      if ("copySource" in payload && !sameCopySource(row, payload.copySource))
        return { refused: BOT_REPLACED };
      if (
        row?.createdAt !== before.createdAt ||
        (row.status !== "ready" && row.failure !== "missing")
      )
        return { refused: NO_SUCH_BOT };
      // Queued file work can defer the change to the record, but the read already knows the path.
      const missing = () => {
        const folder = fromHome(join(botsRoot, botId), homedir());
        const { title, reason } = missingFolderWords(row.name, folder);
        return { refused: `${title} ${reason}` };
      };
      if (pending && row.failure === "missing")
        return checked === "unchecked" ? { refused: FOLDER_UNCHECKED } : missing();
      try {
        if (!saveBotMatches(options, botId)) return { refused: NO_SUCH_BOT };
        // A folder put back under the same name must still belong to this bot.
        const seen =
          row.failure === "missing" ? await returningFolder(botsRoot, botId, row) : undefined;
        const own =
          before.failure === "missing" || row.failure === "missing" ? row.createdAt : undefined;
        if (
          row.failure === "missing" &&
          "copySource" in payload &&
          !sameCopySource(
            record.view((state) => state.bot(botId)),
            payload.copySource,
          )
        )
          return { refused: BOT_REPLACED };
        const value = readBotFile(botsRoot, botId, payloadText(payload, "name"), own, seen);
        if (row.failure === "missing") folderChanged(record, botId, "own", true);
        return { value };
      } catch (error) {
        if (error instanceof BotError && error.code === "not-found") {
          if (row.status === "ready") folderChanged(record, botId, "missing");
          return missing();
        }
        return refusalOf(error);
      }
    },
    "bot.memory": aboutReadyBot(record, (botId, payload, caller) => ({
      ...memoryWithTeams(
        placeFor(options, caller),
        botId,
        caller?.canManage ?? caller === undefined,
      ),
      ...(payload.importNotes === true &&
        isOffered(record.view((state) => state.bot(botId))?.agent) && { importNotes: true }),
    })),
    // The person's profile alone, for the page about them in Settings (#4658).
    "profile.memory": aboutProfile(options, profileHidden, listProfile),
    // One item as its file holds it, for an edit to start from (#6382).
    "bot.memory.source": aboutReadyBot(record, (botId, payload, caller) =>
      itemSource(placeFor(options, caller), botId, payloadText(payload, "id"), listedItem(payload)),
    ),
    "profile.memory.source": aboutProfile(options, profileHidden, (place, payload) =>
      profileItemSource(place, payloadText(payload, "id"), listedItem(payload)),
    ),
    // What the bot has of what a person gave it (#3857).
    "bot.references": aboutFileTarget(record, (botId, _payload, caller) =>
      botReferences(placeFor(options, caller), botId),
    ),
    // How the files an answer read stand now, for the ones on screen alone (#3867).
    "bot.references.check": aboutReadyBot(record, (botId, { names, copySource }) => {
      if (
        !Array.isArray(names) ||
        names.length > REFERENCE_FILES_MAX ||
        names.some((name) => typeof name !== "string")
      )
        throw new BotError("invalid", asMessage("Name the files to check."));
      if (names.length === 0 && copySource !== undefined) return { files: [] };
      readBot(botsRoot, botId);
      return {
        files: referencesNow(join(botsRoot, botId), record.referencesGiven(botId), names),
      };
    }),
    // The text of one file the bot was given, as it is now: refused, saying so, once it is gone.
    "bot.reference": aboutReadyBot(record, (botId, payload) => {
      readBot(botsRoot, botId);
      const name = payloadText(payload, "name");
      return {
        name,
        text: readReferenceFile(join(botsRoot, botId), name, record.referencesGiven(botId)),
      };
    }),
    // One item the bot replaced in a turn, by its call's work item (`itemId`), or else the text it
    // replaced it with while that tells it apart.
    "bot.memory.change": aboutReadyBot(record, (botId, payload, caller) =>
      memoryChange(placeFor(options, caller), botId, changeRef(payload)),
    ),
    // The item one of the bot's calls of `remember` saved, by the call's work item (#6687).
    "bot.memory.remembered": aboutReadyBot(record, (botId, payload, caller) =>
      rememberedEntry(
        placeFor(options, caller),
        botId,
        payloadText(payload, "turnId"),
        payloadText(payload, "itemId"),
      ),
    ),
    // What the bot gets when its next turn starts in the task, its main one when none is named.
    async "task.context"(payload: Payload, _signal: AbortSignal, caller?: Caller) {
      const { botId, taskId: asked } = payload;
      if (typeof botId !== "string" || (asked !== undefined && typeof asked !== "string")) {
        return { refused: BAD_READ };
      }
      if (!isReady(record, botId)) return { refused: NO_SUCH_BOT };
      const task = record.view((state) =>
        asked === undefined ? state.mainTask(botId) : state.task(asked),
      );
      if (task?.botId !== botId) return { refused: NO_SUCH_TASK };
      const unnamed = task.titleSource === null;
      const sees = seesProfile(record, caller);
      const placeholder = unnamed ? NAME_PLACEHOLDER : undefined;
      const seen = await options.preview?.(task.id, placeholder, sees);
      if (seen === undefined) return { refused: NO_SUCH_BOT };
      const folder = join(botsRoot, botId);
      const loads = loadsOf(seen.bot).flatMap((name) => {
        const stat = lstatSync(join(folder, name), { throwIfNoEntry: false });
        return stat?.isFile() === true ? [{ name, size: stat.size }] : [];
      });
      const listed = commands({ botId });
      const reported = "value" in listed ? (listed.value as BotCommands) : undefined;
      const skills =
        reported?.at == null
          ? null
          : reported.commands
              .filter((entry) => entry.kind === "skill")
              .map(({ name, source }) => ({ name, source }));
      // The line naming what was left out to fit can name the profile, so goes with it (`givenText`).
      const shown = sees
        ? seen.parts
        : seen.parts.filter(
            (part) =>
              part.kind !== "left-out" && (part.kind !== "memory" || part.scope !== "personal"),
          );
      const value: TurnContext = {
        taskId: task.id,
        // A part past `CONTEXT_PART_MAX_CHARS` is shortened, so the answer fits a viewer's.
        parts: shown.map((part) =>
          part.text.length <= CONTEXT_PART_MAX_CHARS
            ? part
            : {
                ...part,
                text: part.text.slice(0, CONTEXT_PART_MAX_CHARS),
                fullSize: Buffer.byteLength(part.text),
              },
        ),
        // Longer only with changed instructions in it.
        note:
          seen.note.length <= CONTEXT_PART_MAX_CHARS
            ? seen.note
            : `${seen.note.slice(0, CONTEXT_PART_MAX_CHARS)}…`,
        loads,
        skills,
        ...(unnamed && { placeholder: NAME_PLACEHOLDER }),
      };
      return { value };
    },
    // With the skills it got since its agent last listed any: the menu has them at once.
    "bot.commands": (payload: Payload) => commands(payload, true),
    // Only a skill of the bot's own folder: the engine reads nothing inside the agent's home.
    "bot.skill": aboutReadyBot(record, (botId, payload) => {
      const name = payloadText(payload, "name");
      const listed = commands({ botId });
      const entry =
        "value" in listed
          ? (listed.value.commands as BotCommand[]).find((each) => each.name === name)
          : undefined;
      // A skill of the bot's own is read whether or not its agent has reported it yet.
      const [file] = ownSkillFiles(botsRoot, botId, [name]);
      if (file === undefined && entry === undefined) {
        throw new BotError("not-found", "that bot has no such skill");
      }
      const read = file === undefined ? undefined : readBotFile(botsRoot, botId, file);
      if (read?.hash == null) throw new BotError("invalid", AGENTS_OWN_SKILL);
      const description = splitSkill(read.text).description || (entry?.description ?? "");
      const made = skillMade(botsRoot, botId, file!);
      return {
        ...{ name, description, text: read.text, hash: read.hash, file },
        ...(made !== undefined && { made }),
      };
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
      try {
        const page = listBotFolder(botsRoot, botId, path, mark, limit);
        reading.set(signal, page);
        const { entries, next } = await page;
        const after = next === null ? null : Buffer.from(next).toString("base64url");
        return { value: { entries, next: after } };
      } catch (error) {
        return refusalOf(error);
      } finally {
        reading.delete(signal);
      }
    },
    /**
     * The files in the bot's folder whose names or paths hold the query, case aside, walked as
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
        const mention = given.mention === true;
        return { botId, query, limit: Math.min(limit, WORKSPACE_SEARCH_HITS), mention };
      })(payload);
      if ("refused" in asked) return asked;
      const { botId, query, limit, mention } = asked.value as {
        botId: string;
        query: string;
        limit: number;
        mention: boolean;
      };
      try {
        const search = searchBotFolder(botsRoot, botId, query, limit, { signal, mention });
        reading.set(signal, search);
        return { value: await search };
      } catch (error) {
        return refusalOf(error);
      } finally {
        reading.delete(signal);
      }
    },
    "bot.workspace.file": fileReader((payload, caller) =>
      typeof payload.botId === "string"
        ? folderFile(record, botsRoot, payload.botId, payload, caller)
        : { refused: BAD_READ },
    ),
    // With a team, null to everyone but the original owner: the page then says as it does wherever
    // it can't be told that there may be some.
    "bot.kept-always": aboutReadyBot(record, (botId, _payload, caller) =>
      seesProfile(record, caller) && keepsAlwaysHere(record, botId)
        ? keptAlways(join(botsRoot, botId))
        : null,
    ),
    "bots.removed": (_payload: Payload, _signal?: AbortSignal, caller?: Caller) => ({
      value: record.view((state) =>
        removedBots(state, botsRoot, Date.now(), caller?.owner === true),
      ),
    }),
    "bot.picture": aboutReadyBot(record, (botId) => {
      const picture = readBotPicture(botsRoot, botId);
      if (picture === undefined) return null;
      return { file: picture.file, bytes: Buffer.from(picture.bytes).toString("base64") };
    }),
  };
}

/** A call's `from`: where what it saves came from, if it says; refused when it is no origin. */
function originOf(payload: Payload): ReferenceOrigin | undefined {
  if (payload.from === undefined) return undefined;
  const from = referenceOrigin(payload.from);
  if (from === undefined) {
    throw new BotError(
      "invalid",
      "the origin is a file of the person's, by its name, or a passage",
    );
  }
  return from;
}

/** The version and, from an app that knows it, the lasting id a request names an item by (#6687). */
const listedItem = (payload: Payload): Listed => ({
  revision: payloadText(payload, "revision"),
  ...(payload.entryId !== undefined && { entryId: payloadText(payload, "entryId") }),
});

/**
 * What the bot has of what a person gave it (`bot.references`): each file the person gave and
 * hasn't taken back, `missing` once it is gone, can't be read or isn't what they gave; the memory
 * items the person saved from a reference; and its own skills made from one. A `skills/` folder or
 * a skill file that can't be read, such as one too large, is left out on its own.
 */
function botReferences(
  options: { record: EngineRecord; botsRoot: string; profile?: string },
  botId: string,
): BotReferences {
  const { record, botsRoot } = options;
  readBot(botsRoot, botId);
  const folder = join(botsRoot, botId);
  const files = referenceFiles(folder, record.referencesGiven(botId)).map(
    ({ missing, ...file }) => ({ ...file, ...(missing ? { missing: true as const } : {}) }),
  );
  const memory = listMemory(options, botId).items.flatMap((item) => {
    const { source } = item;
    if (source.by !== "person" || source.from === undefined) return [];
    return [
      {
        id: item.id,
        ...(item.revision === undefined ? {} : { revision: item.revision }),
        ...(item.entryId === undefined ? {} : { entryId: item.entryId }),
        scope: item.scope,
        ...(item.taskId === undefined ? {} : { taskId: item.taskId }),
        ...(item.cantChange && { cantChange: item.cantChange }),
        text: item.text,
        from: source.from,
        updatedAt: item.updatedAt,
      },
    ];
  });
  let skills: string[];
  try {
    skills = readdirSync(join(folder, "skills"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && isSkillName(entry.name))
      .map((entry) => entry.name)
      .sort();
  } catch {
    skills = [];
  }
  const steps = skills.flatMap((name) => {
    const path = `skills/${name}/SKILL.md`;
    try {
      const { text, hash } = readBotFile(botsRoot, botId, path);
      const from = skillFrom(text);
      if (from === undefined || hash === null) return [];
      const made = skillMade(botsRoot, botId, path);
      const addedAt = Math.floor(
        lstatSync(join(folder, path), { throwIfNoEntry: false })?.mtimeMs ?? 0,
      );
      return [
        {
          name,
          description: splitSkill(text).description,
          from,
          addedAt,
          hash,
          ...(made !== undefined && { made }),
        },
      ];
    } catch {
      return [];
    }
  });
  return { files, memory, steps };
}

/**
 * The calls on a ready bot's own files. `bot.file.write` is held to the hash the caller read:
 * when the file changed since, it is refused with `stale` and nothing is written. Its memory
 * items, and those `bot.memory.item` changes and `bot.memory.add` items, are the person's, as are
 * those of their profile that `profile.memory.item` and `profile.memory.add` change.
 */
export function botCallers(options: {
  record: EngineRecord;
  botsRoot: string;
  profile?: string;
  /** The shared skills in the bots' folders: one removed here is off for the bot. */
  shared?: LibraryCopies;
  /** Has each of the bot's next turns open a new session of its program. */
  reopen?: (botId: string) => void;
  /** Tells running turns what the person changed, so none takes that skill change as its own. */
  skillMoved?: (botId: string, name: string, main?: string) => void;
}): Record<string, DirectRequest> {
  const { record, botsRoot, shared } = options;
  /** The folder checked for the call being answered: nothing else runs until it has written. */
  let checked: CheckedFolder = {};
  /** Where the engine puts no link: a skill of the bot's own comes back there. */
  const noLinkAt = (botId: string) => () => shared?.waiting(botId) ?? [];
  /** Where a new item of a request goes, for who may put it there. */
  const itemScope = (
    botId: string,
    payload: Payload,
    caller: Caller | undefined,
  ): { scope: MemoryScope; taskId: string | undefined } => {
    if (!isOffered(record.view((state) => state.bot(botId))?.agent)) {
      throw new BotError("invalid", asMessage(NOT_OFFERED_LINE));
    }
    const { scope, taskId } = payload;
    if (scope !== "personal" && scope !== "bot" && scope !== "task") {
      throw new BotError("invalid", "the scope is personal, bot or task");
    }
    if (taskId !== undefined && typeof taskId !== "string") {
      throw new BotError("invalid", "the task is the id of one of the bot's tasks");
    }
    if (scope === "personal" && !seesProfile(record, caller)) {
      throw profileShut();
    }
    return { scope, taskId };
  };
  /** As `bot.file.write`: a bot a bot made can no longer be undone once the person changed it. */
  const itemWritten = (botId: string) => {
    const id = `bot-file-written:${randomUUID()}`;
    record.commit({ id, kind: "bot.file.written", payload: { botId }, at: Date.now() });
  };
  // Archives one of the bot's own skills, never deleting it; `bot.skill.undo` puts it back.
  const archiveSkill = (checked: boolean) =>
    aboutReadyBot(record, (botId, payload, caller) => {
      if (!isOffered(record.view((state) => state.bot(botId))?.agent)) {
        throw new BotError("invalid", asMessage(NOT_OFFERED_LINE));
      }
      const name = payloadText(payload, "name");
      const listed =
        checked || payload.hash !== undefined || payload.made !== undefined
          ? {
              hash: payloadText(payload, "hash"),
              ...(payload.made !== undefined && { made: payloadText(payload, "made") }),
            }
          : undefined;
      const at = Date.now();
      const archived =
        shared?.remove(botId, name, at, caller?.from, listed) ??
        removeSkill(botsRoot, botId, name, at, listed, (key) => {
          if (archiveKeys(key).length !== 2) return;
          const id = removalId(botId, key);
          record.commit({ id, kind: "skill.removing", payload: { botId, name }, at });
        });
      const result = removalResult(archived);
      options.skillMoved?.(botId, name);
      record.commit({
        id: removalId(botId, archived) + (archiveKeys(archived).length === 2 ? ":done" : ""),
        kind: "bot.skill.removed",
        payload: { botId, name, ...(result.keptOther && { keptOther: true }) },
        at,
      });
      return result;
    });
  const callers: Record<string, DirectRequest> = {
    "bot.file.write": aboutReadyBot(record, (botId, payload, caller) => {
      // Never in the folder of a bot a newer build made on an agent this one doesn't offer.
      if (!isOffered(record.view((state) => state.bot(botId))?.agent)) {
        throw new BotError("invalid", asMessage(NOT_OFFERED_LINE));
      }
      const { hash } = payload;
      if (hash !== null && typeof hash !== "string") {
        throw new BotError("invalid", "the hash is the one the file was read with, or null");
      }
      const name = payloadText(payload, "name");
      const text = payloadText(payload, "text");
      const skill = /^skills\/([^/]+)\/SKILL\.md$/u.exec(name)?.[1];
      const place = placeFor(options, caller, checked.own);
      const written = writtenByPerson(place, botId, name, text, Date.now(), () =>
        writeBotFile(
          botsRoot,
          botId,
          name,
          text,
          hash,
          () => {
            // Even an identical SKILL.md may belong to a replacement folder.
            if (
              skill !== undefined &&
              payload.skillMade !== undefined &&
              skillMade(botsRoot, botId, name) !== payload.skillMade
            )
              throw new BotError("changed", "the file changed since it was read");
          },
          checked.own,
        ),
      );
      // A bot a bot made can no longer be undone once a client has written to it.
      const id = `bot-file-written:${randomUUID()}`;
      if (skill !== undefined) options.skillMoved?.(botId, skill, text);
      const instructions = name === SETTING_FILES.job || name === SETTING_FILES.instructions;
      const about = {
        ...{ botId, ...(skill !== undefined && { skill }) },
        ...(instructions && { instructions }),
      };
      record.commit({ id, kind: "bot.file.written", payload: about, at: Date.now() });
      return { hash: written };
    }),
    "bot.kept-always.remove": aboutReadyBot(record, (botId, payload) => {
      if (!isOffered(record.view((state) => state.bot(botId))?.agent)) {
        throw new BotError("invalid", asMessage(NOT_OFFERED_LINE));
      }
      if (!keepsAlwaysHere(record, botId)) throw new BotError("changed", "nothing is kept there");
      // One that names none is refused: -1 is no entry.
      const index = wholeNumber(payload, "index", 0, -1);
      const left = removeKeptAlways(join(botsRoot, botId), index, payloadText(payload, "hash"));
      // Its program read the file as its session opened.
      options.reopen?.(botId);
      const id = `bot-file-written:${randomUUID()}`;
      record.commit({ id, kind: "bot.file.written", payload: { botId }, at: Date.now() });
      return left;
    }),
    "bot.memory.share": aboutReadyBot(record, (botId, payload, caller) => {
      const teamId = payloadText(payload, "teamId");
      const entryId = payloadText(payload, "entryId");
      shareableItem(
        placeFor(options, caller),
        botId,
        payloadText(payload, "id"),
        listedItem(payload),
      );
      const { receipt } = record.commit({
        id: randomUUID(),
        kind: "teamNote.share",
        payload: { botId, teamId, entryId },
        at: Date.now(),
      });
      if (receipt.status !== "accepted")
        throw new BotError("invalid", receipt.error ?? "That note could not be shared.");
      return {};
    }),
    "bot.memory.unshare": ({ teamId, entryId }: Payload) => {
      if (typeof teamId !== "string" || typeof entryId !== "string")
        return { refused: "Choose a note and team." };
      const { receipt } = record.commit({
        id: randomUUID(),
        kind: "teamNote.unshare",
        payload: { teamId, entryId },
        at: Date.now(),
      });
      return receipt.status === "accepted"
        ? { value: {} }
        : { refused: receipt.error ?? "Could not stop sharing." };
    },
    "bot.memory.item": aboutReadyBot(record, (botId, payload, caller) => {
      if (!isOffered(record.view((state) => state.bot(botId))?.agent)) {
        throw new BotError("invalid", asMessage(NOT_OFFERED_LINE));
      }
      const place = placeFor(options, caller, checked.own);
      const text = itemTextOf(payload);
      if (changeItem(place, botId, payloadText(payload, "id"), text, Date.now())) {
        itemWritten(botId);
      }
      return {};
    }),
    // One item's source, changed only while the file is as the app listed it (#6382).
    "bot.memory.edit": aboutReadyBot(record, (botId, payload, caller) => {
      if (!isOffered(record.view((state) => state.bot(botId))?.agent)) {
        throw new BotError("invalid", asMessage(NOT_OFFERED_LINE));
      }
      const place = placeFor(options, caller, checked.own);
      const listed = listedItem(payload);
      const text = payloadText(payload, "text");
      if (editItem(place, botId, payloadText(payload, "id"), text, Date.now(), listed)) {
        itemWritten(botId);
      }
      return {};
    }),
    // One item removed as it was listed, with what its Undo sends back (#6390).
    "bot.memory.remove": aboutReadyBot(record, (botId, payload, caller) => {
      if (!isOffered(record.view((state) => state.bot(botId))?.agent)) {
        throw new BotError("invalid", asMessage(NOT_OFFERED_LINE));
      }
      const place = placeFor(options, caller, checked.own);
      const listed = listedItem(payload);
      const cut = removeItem(place, botId, payloadText(payload, "id"), listed, Date.now());
      itemWritten(botId);
      return cut;
    }),
    "bot.memory.put-back": aboutReadyBot(record, (botId, payload, caller) => {
      if (!isOffered(record.view((state) => state.bot(botId))?.agent)) {
        throw new BotError("invalid", asMessage(NOT_OFFERED_LINE));
      }
      const place = placeFor(options, caller, checked.own);
      if (putItemBack(place, botId, payloadText(payload, "undo"), payloadText(payload, "text"))) {
        itemWritten(botId);
      }
      return {};
    }),
    "bot.memory.restore": aboutReadyBot(record, (botId, payload, caller) => {
      if (!isOffered(record.view((state) => state.bot(botId))?.agent)) {
        throw new BotError("invalid", asMessage(NOT_OFFERED_LINE));
      }
      const place = placeFor(options, caller, checked.own);
      const { turnId, title, itemId } = changeRef(payload);
      restore(place, botId, turnId, title, itemId);
      return {};
    }),
    // Undo of a bot's `replace_memory`: refused, with what it reads now, once it changed since.
    "bot.memory.revert": aboutReadyBot(record, (botId, payload, caller) => {
      if (!isOffered(record.view((state) => state.bot(botId))?.agent)) {
        throw new BotError("invalid", asMessage(NOT_OFFERED_LINE));
      }
      revert(placeFor(options, caller, checked.own), botId, changeRef(payload), Date.now());
      return {};
    }),
    // An item as the person typed it, line breaks and all (#6451).
    "bot.memory.write": aboutReadyBot(record, (botId, payload, caller) => {
      const { scope, taskId } = itemScope(botId, payload, caller);
      const place = placeFor(options, caller, checked.own);
      if (writeItem(place, botId, scope, payloadText(payload, "text"), taskId, Date.now())) {
        itemWritten(botId);
      }
      return {};
    }),
    "bot.memory.import": aboutReadyBot(record, (botId, payload, caller) => {
      itemScope(botId, { scope: "bot" }, caller);
      const place = placeFor(options, caller, checked.own);
      const saved = importNotes(place, botId, payload.notes, Date.now());
      itemWritten(botId);
      return saved;
    }),
    "bot.memory.undo-import": aboutReadyBot(record, (botId, payload, caller) => {
      itemScope(botId, { scope: "bot" }, caller);
      const place = placeFor(options, caller, checked.own);
      const result = undoNoteImport(place, botId, payloadText(payload, "undo"), Date.now());
      if (result.removed) itemWritten(botId);
      return result;
    }),
    "bot.memory.add": aboutReadyBot(record, (botId, payload, caller) => {
      const { scope, taskId } = itemScope(botId, payload, caller);
      const from = originOf(payload);
      const place = placeFor(options, caller, checked.own);
      addItem(place, botId, scope, payloadText(payload, "text"), taskId, Date.now(), from);
      const id = `bot-file-written:${randomUUID()}`;
      record.commit({ id, kind: "bot.file.written", payload: { botId }, at: Date.now() });
      return {};
    }),
    // An item of the person's profile changed, removed or added, with no bot named (#4658).
    "profile.memory.item": aboutProfile(options, profileShut, (place, payload) => {
      changeProfileItem(place, payloadText(payload, "id"), itemTextOf(payload), Date.now());
      return {};
    }),
    "profile.memory.edit": aboutProfile(options, profileShut, (place, payload) => {
      const text = payloadText(payload, "text");
      editProfileItem(place, payloadText(payload, "id"), text, Date.now(), listedItem(payload));
      return {};
    }),
    "profile.memory.remove": aboutProfile(options, profileShut, (place, payload) =>
      removeProfileItem(place, payloadText(payload, "id"), listedItem(payload), Date.now()),
    ),
    "profile.memory.put-back": aboutProfile(options, profileShut, (place, payload) => {
      putProfileItemBack(place, payloadText(payload, "undo"), payloadText(payload, "text"));
      return {};
    }),
    "profile.memory.add": aboutProfile(options, profileShut, (place, payload) => {
      addProfileItem(place, payloadText(payload, "text"), Date.now());
      return {};
    }),
    "profile.memory.write": aboutProfile(options, profileShut, (place, payload) => {
      writeProfileItem(place, payloadText(payload, "text"), Date.now());
      return {};
    }),
    // A new skill of the bot's own, from its settings: refused for a name it or its agent has.
    "bot.skill.add": aboutReadyBot(record, (botId, payload) => {
      if (!isOffered(record.view((state) => state.bot(botId))?.agent)) {
        throw new BotError("invalid", asMessage(NOT_OFFERED_LINE));
      }
      const listed = record.readers()["bot.commands"]?.({ botId });
      const reported =
        listed !== undefined && "value" in listed
          ? (listed.value as { commands: BotCommand[] }).commands.map((each) => each.name)
          : [];
      const skill = {
        name: payloadText(payload, "name"),
        description: payloadText(payload, "description"),
        text: payloadText(payload, "text"),
      };
      addSkill(botsRoot, botId, skill, reported, originOf(payload), noLinkAt(botId));
      const id = `bot-file-written:${randomUUID()}`;
      options.skillMoved?.(botId, skill.name);
      const written = { botId, skill: skill.name };
      record.commit({ id, kind: "bot.file.written", payload: written, at: Date.now() });
      return {};
    }),
    // A file of the person's, put in the bot's `references/` for it to read when it helps.
    "bot.reference.add": aboutFileTarget(record, (botId, payload) => {
      if (!isOffered(record.view((state) => state.bot(botId))?.agent)) {
        throw new BotError("invalid", asMessage(NOT_OFFERED_LINE));
      }
      readBot(botsRoot, botId);
      const name = payloadText(payload, "name").normalize("NFC");
      const files = referenceFiles(join(botsRoot, botId), record.referencesGiven(botId));
      const text = payloadText(payload, "text");
      const onlyNew = payload.onlyNew === true;
      const { hash, size } = addReferenceFile(join(botsRoot, botId), name, text, files, onlyNew);
      // Rows the new one takes the place of leave the record for good: those of a name the folder
      // takes as the same, and, with the bot at its limit, the oldest missing one, whose file is the
      // bot's own if it comes back.
      const alike = files.filter(
        (file) => file.name !== name && foldedName(file.name) === foldedName(name),
      );
      const left = files.filter((file) => !alike.includes(file) && file.name !== name);
      const slot =
        left.length >= REFERENCE_FILES_MAX ? left.filter((file) => file.missing).slice(0, 1) : [];
      const dropped = [...alike, ...slot].map((file) => file.name);
      // Given once it is there, as written: a file of that name put there before was no reference.
      const imported = payload.imported === true;
      record.giveReference(botId, name, Date.now(), hash, size, dropped, imported);
      const id = `bot-file-written:${randomUUID()}`;
      record.commit({ id, kind: "bot.file.written", payload: { botId }, at: Date.now() });
      return {};
    }),
    // Takes a file out of the bot's `references/`: what it remembered from it stays. With `listed`,
    // how the person saw it listed, one that isn't so any more is refused and stays.
    "bot.reference.remove": aboutReadyBot(record, (botId, payload) => {
      readBot(botsRoot, botId);
      const name = payloadText(payload, "name");
      const listed = listedOf(payload);
      const given = record.referencesGiven(botId);
      // One that isn't what the person gave any more is left there: only the record lets it go.
      record.takeReference(botId, name, listed?.addedAt, Date.now(), () =>
        removeReferenceFile(join(botsRoot, botId), name, given, listed),
      );
      const id = `bot-file-written:${randomUUID()}`;
      record.commit({ id, kind: "bot.file.written", payload: { botId }, at: Date.now() });
      return {};
    }),
    "bot.skill.remove": archiveSkill(false),
    "bot.skill.remove-checked": archiveSkill(true),
    // Archives a skill the bot made or changed in a turn, or puts back one Remove archived (by the
    // `archived` it answered): nothing outside the bot's folder changes.
    "bot.skill.undo": aboutReadyBot(record, (botId, payload, caller) => {
      if (!isOffered(record.view((state) => state.bot(botId))?.agent)) {
        throw new BotError("invalid", asMessage(NOT_OFFERED_LINE));
      }
      if (payload.archived !== undefined) {
        const archived = payloadText(payload, "archived");
        const name =
          shared?.restore(botId, archived, Date.now(), caller?.from) ??
          restoreSkill(botsRoot, botId, archived, noLinkAt(botId));
        options.skillMoved?.(botId, name);
        const id = `bot-file-written:${randomUUID()}`;
        const written = { botId, skill: name };
        record.commit({ id, kind: "bot.file.written", payload: written, at: Date.now() });
        return { name };
      }
      const changeId = payloadText(payload, "changeId");
      const kept = record.readers()["skill.change"]?.({ changeId });
      if (kept === undefined || !("value" in kept)) {
        throw new BotError("invalid", asMessage(SKILL_NOTHING_TO_UNDO));
      }
      const { value } = kept as {
        value: { botId: string; messageId: string; change: LearnedSkill };
      };
      if (value.botId !== botId) throw new BotError("invalid", asMessage(SKILL_NOTHING_TO_UNDO));
      const at = Date.now();
      undoLearned(botsRoot, botId, value.change, at);
      const { name, path, change } = value.change;
      options.skillMoved?.(botId, name);
      if (change === "made" && path === `skills/${name}/SKILL.md`) {
        shared?.undone(botId, name, `${name}-${at}`, at, caller?.from);
        // The whole skill is in the archive now, for the bot to put back when asked.
        const id = removalId(botId, `${name}-${at}`);
        record.commit({ id, kind: "skill.removing", payload: { botId, name }, at });
      }
      record.commit({
        id: `skill-undo:${changeId}`,
        kind: "skill.undo",
        payload: { changeId, messageId: value.messageId },
        at,
      });
      return {};
    }),
    // A change the bot made to its own job, instructions or Ask before changes, put back.
    "bot.setting.undo": aboutReadyBot(record, (botId, payload, caller) => {
      if (!isOffered(record.view((state) => state.bot(botId))?.agent)) {
        throw new BotError("invalid", asMessage(NOT_OFFERED_LINE));
      }
      const changeId = payloadText(payload, "changeId");
      undoSetting(record, botsRoot, botId, changeId, Date.now(), caller?.from, checked.own);
      return {};
    }),
    // The owner's app told them of these deleted bots.
    "bots.deleted.said": ({ ids }: Payload, _signal?: AbortSignal, caller?: Caller) => {
      if (caller?.owner && Array.isArray(ids)) record.deletedSaid(ids.filter(Number.isSafeInteger));
      return { value: null };
    },
  };
  /** The skill an add, a removal or an Undo is about, and its file as the bot's folder has it. */
  const skillOf = (kind: string, payload: Payload): { name: string; path: string } | undefined => {
    if (!kind.startsWith("bot.skill.")) return undefined;
    const kept = record.readers()["skill.change"]?.({ changeId: payload.changeId });
    if (kept !== undefined && "value" in kept)
      return (kept.value as { change: LearnedSkill }).change;
    const { name } = payload;
    return typeof name === "string" ? { name, path: `skills/${name}` } : undefined;
  };
  /** The path in the bot's folder that a save writes to, where its call names one or has but one. */
  const wroteTo = (kind: string, { name }: Payload): string | undefined => {
    if (kind === "bot.kept-always.remove") return KEPT_ALWAYS_FILE;
    if (typeof name !== "string") return undefined;
    if (kind === "bot.file.write") return name;
    return kind.startsWith("bot.reference.") ? `references/${name}` : undefined;
  };
  // Each only in the bot's own folder, and with a team, what it changed is kept with who sent it.
  return Object.fromEntries(
    Object.entries(callers).map(([kind, answer]) => [
      kind,
      (payload: Payload, ...rest: [signal?: AbortSignal, caller?: Caller]) => {
        const { botId } = payload;
        // Nothing waits from this look to the write.
        checked = typeof botId === "string" ? checkFolder(record, botsRoot, botId) : {};
        if (checked.missing) folderChanged(record, String(botId), "missing");
        if (checked.refused !== undefined) return { refused: checked.refused };
        const ready = typeof botId === "string" && isReady(record, botId);
        const before = lookOutside(record, botsRoot, ready ? botId : undefined);
        const about = before && skillOf(kind, payload);
        const answered = (answer as (...given: unknown[]) => ReturnType<DirectRequest>)(
          payload,
          ...rest,
        );
        const { value } = answered as { value?: { name?: unknown } };
        if (value && typeof botId === "string") record.filesChanged(botId);
        // Put back by Undo, it may stand under another name: the answer says which.
        const put = value?.name;
        const skill = typeof put === "string" ? { name: put, path: `skills/${put}` } : about;
        const sure = value &&
          skill && {
            name: skill.name,
            // Put back, it may only come to the folder later, as the bot's next run starts.
            removed:
              typeof put !== "string" && !existsSync(join(botsRoot, String(botId), skill.path)),
          };
        const from = { from: rest[1]?.from };
        // Only a save that went through is that person's change.
        const wrote = "refused" in answered ? undefined : wroteTo(kind, payload);
        keepChanges(record, botsRoot, before, from, Date.now(), sure, wrote);
        return answered;
      },
    ]),
  );
}

const valueOf = <T>(
  answer: { value: unknown } | { refused: string } | undefined,
): T | { refused: string } =>
  answer === undefined ? { refused: BAD_READ } : "refused" in answer ? answer : (answer.value as T);

const NOT_CHANGED = "That file is not one the task changed.";

/**
 * What is at the path of each row of a task's changes; undefined for one that can't be told to be
 * the file reported. A row whose file is found to be that one is settled.
 */
function factsAt(
  record: EngineRecord,
  botsRoot: string,
  botId: string,
  rows: readonly Payload[],
): (PathFacts | undefined)[] {
  const paths = rows.map((row) => String(row.path));
  const facts: PathFacts[] = isReady(record, botId)
    ? botPathFacts(botsRoot, botId, paths)
    : paths.map(() => ({ size: null, linked: false }));
  const found: number[] = [];
  const told = rows.map(({ id, unchecked }, at) => {
    const fact = facts[at] as PathFacts;
    if (unchecked === null || fact.unsure) return fact;
    // Nothing there can't be taken for the file reported, so it is gone. Another may still come.
    if (!fact.linked && fact.id === undefined) return fact;
    if (fact.id !== unchecked) return undefined;
    found.push(Number(id));
    return fact;
  });
  try {
    if (found.length > 0) record.changesChecked(found);
  } catch {
    // As on a full disk: settled at a later look.
  }
  return told;
}

/** How many files `checkReportedFiles` checks before other work of the engine goes on. */
const CHECKED_AT_ONCE = 20;

/**
 * As a run ends, checks its task's files whose check had no answer, by the rule of `task.files`, so
 * one saved anew later stays the bot's. Each run's end looks once: what gets no answer then waits
 * for the next, or for a list or a read.
 */
export function checkReportedFiles(record: EngineRecord, botsRoot: string): void {
  const ended = new Set<string>();
  let looking = false;
  const look = async (taskId: string): Promise<void> => {
    let before = Number.MAX_SAFE_INTEGER;
    let rows: Payload[];
    while ((rows = record.uncheckedChanges(taskId, before, CHECKED_AT_ONCE)).length > 0) {
      const { id, bot_id } = rows.at(-1)!;
      const answered = await onceHelperAnswers(
        () => !factsAt(record, botsRoot, String(bot_id), rows).some((fact) => fact?.unchecked),
      );
      if (!answered) return;
      before = Number(id);
    }
  };
  record.subscribe(async ({ kind, taskId }) => {
    if (kind !== "turn.ended" || taskId === null) return;
    ended.add(taskId);
    if (looking) return;
    looking = true;
    for (const each of ended) {
      ended.delete(each);
      // The record may have closed meanwhile: then a later look finds the same rows.
      await look(each).catch(() => {});
    }
    looking = false;
  });
}

/**
 * `task.files`: a page of what the task's agent made, changed or removed, newest change first,
 * each with whether a plain file is at its path in its ready bot's folder now and its size.
 * `task.files.file`: a piece of one of them inside the bot's folder, read as `bot.workspace.file`.
 * One whose report's check had no answer is neither listed nor read until a check finds the very
 * file the report saw at its path; from then on it is as any other, whatever takes its place. With
 * nothing at its path it is listed as gone, and one put there later is still another.
 */
export function taskFileReaders(options: {
  record: EngineRecord;
  botsRoot: string;
}): Record<string, DirectCall> {
  const { record, botsRoot } = options;
  return {
    "task.files": fileReader((payload) => {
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
      const inside = page.rows.filter((row) => row.outside === 0);
      const facts = factsAt(record, botsRoot, page.botId, inside);
      // Keep the original cursor even on a page with no checked files. The app says a
      // missing file isn't there, so never turn a failed check into a missing file or give its name
      // to the caller.
      let unchecked = 0;
      const factsOf = new Map(inside.map((row, index) => [row, facts[index]]));
      const files: TaskChangedFile[] = [];
      for (const row of page.rows) {
        const fact = factsOf.get(row);
        if (fact ? fact.unsure : row.outside === 0) {
          unchecked++;
          continue;
        }
        const outside = fact === undefined || fact.linked;
        const path = outside ? (String(row.path).split("/").at(-1) as string) : String(row.path);
        const size = outside ? null : fact.size;
        files.push({
          path,
          name: shownName(path),
          outside,
          change: String(row.change) as TaskChangedFile["change"],
          at: Number(row.changed_at),
          turnId: String(row.turn_id),
          ...(row.works_on != null && { worksOn: String(row.works_on) }),
          present: size !== null,
          size,
        });
      }
      return {
        value: {
          files,
          next: page.next,
          complete: page.complete,
          ...(unchecked > 0 && { unchecked }),
        },
      };
    }),
    "task.files.file": fileReader((payload, caller) => {
      const { taskId, path } = payload;
      if (typeof taskId !== "string" || typeof path !== "string") return { refused: BAD_READ };
      const found = valueOf<{ botId: string; row: Payload | null }>(
        record.readers()["task.change"]?.({ taskId, path }),
      );
      if ("refused" in found) return found;
      const { botId, row } = found;
      if (row === null) return { refused: NOT_CHANGED };
      if (row.unchecked !== null && isReady(record, botId)) {
        const [fact] = factsAt(record, botsRoot, botId, [row]);
        if (fact === undefined) return { refused: NOT_CHANGED };
        if (fact.unsure) return { refused: FILE_UNREADABLE };
        if (fact.id === undefined) return { refused: FILE_GONE };
      }
      return folderFile(record, botsRoot, botId, payload, caller);
    }),
  };
}
