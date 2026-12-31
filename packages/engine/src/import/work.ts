// Bringing bots over from another product's home on this computer: the homes found, what one
// holds, and the effect that copies the chosen bots in. Only what the import package's readers
// return is read, and nothing is ever written into the other product's home.
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, readdirSync } from "node:fs";
import { basename, join, sep } from "node:path";
import { cleanText } from "@clawtrate/agents";
import {
  chosenHomeKind,
  findHermesHomes,
  findOpenClawHomes,
  readHermesHome,
  readOpenClawHome,
  storeKey,
  summarize,
  withoutGatewayGuides,
  whyCantReadHermesHome,
  whyCantReadOpenClawHome,
  type OpenClawBot,
  type OpenClawChat,
  type OpenClawHome,
  type OpenClawMessage,
  type OpenClawSchedule,
  type UnreadableHome,
} from "@clawtrate/import";
import { checkLabel, checkPicture, PICTURE_MAX_BYTES } from "../bots/bot.ts";
import { BotError, hashText, isNewPlainName, PLAIN_NAME, seeFolder } from "../bots/files.ts";
import {
  addSkillFile,
  BOT_FILE_MAX_BYTES,
  folderIdentity,
  readBotFileBytes,
  skillFileFits,
  SKILL_MAX_BYTES,
  writeBotFile,
  type OwnFolder,
} from "../bots/index.ts";
import type { BotRow } from "../bots/record.ts";
import { CHECKIN_TEXT_MAX_BYTES, nameFrom } from "../checkins/commands.ts";
import { MIN_EVERY_MS, parseSchedule, type Schedule } from "../checkins/schedule.ts";
import { keyKindOf, workTogether } from "../key-files/index.ts";
import { writtenIn } from "../moved-writer.ts";
import { titleFrom } from "../tasks/commands.ts";
import { recheckFolder, type DirectRequest } from "../bots/work.ts";
import { holdsCorrection, takeIn, withoutCorrected, type MemoryPlace } from "../memory/index.ts";
import type { EngineRecord } from "../record.ts";
import { isOffered, MODEL_TEXT_MAX_CHARS, type ReviewedStart } from "../wire/frames.ts";
import type { CommitResult, Decider, Payload } from "../types.ts";
import { EngineClosingError, type EffectHandler, type EffectReport } from "../worker.ts";
import {
  CHOSEN_LINK,
  CHOSEN_MISSING,
  CHOSEN_REFUSED,
  importBotKey,
  importCommandId,
  isChosenPath,
  labelBesideNamesake,
  newEntries,
  notReached,
  type Carry,
  type ChatEntry,
  type Counts,
  type ImportedBot,
  type ImportProgress,
  type LeftItem,
  type Product,
} from "./record.ts";
import { sourcesOf, type Sources } from "./known-homes.ts";
import { isSkillsOwn, readSource, skillFiles, type Read } from "./source.ts";

/** Where the engine looks for other products' homes: the home folder and environment it started with. */
export interface ImportFrom {
  home: string;
  env: Readonly<Record<string, string | undefined>>;
}

/** Bots in one page of a home's preview. */
export const PREVIEW_PAGE = 50;
/** A page of a chat is written in one commit once it holds this many messages... */
export const CHAT_BATCH_MESSAGES = 200;
/** ...or this many bytes of text. */
export const CHAT_BATCH_BYTES = 1024 * 1024;
/** One run's steps are kept on one page, up to this many times either. */
const LONGEST_PAGE = 5;
/** A skill folder larger than this, all its files together, is left behind. */
export { SKILL_MAX_BYTES };
/** A tool call's result is cut to this many characters. */
export const RESULT_MAX_CHARS = 2000;
/** A work item's title and a task's title are cut to this many characters. */
const TITLE_MAX_CHARS = 80;
/** What stayed behind is listed item by item up to this many in a run; past it, only counted. */
export const LEFT_ITEMS_MAX = 500;
/** An item's place is cut to this many characters. */
const WHERE_MAX_CHARS = 300;
/** The running import's counts are written at most this often. */
export const PROGRESS_EVERY_MS = 1000;
/** A name an import writes into a bot's folder: a plain one short enough to be made. */
const SEGMENT = { test: isNewPlainName };

interface FoundHome {
  id: string;
  product: Product;
  dir: string;
  /** Other paths that gave this folder. */
  names: string[];
  /** The Hermes profile `HERMES_HOME` names. */
  profile?: string;
  /** In a folder the person chose, not where the engine looks. */
  chosen?: true;
}

const hash = (text: string): string => createHash("sha256").update(text).digest("hex");
const idOf = (product: Product, dir: string) => `${product}-${hash(dir).slice(0, 16)}`;

function findHomes(from: ImportFrom): FoundHome[] {
  const env = { ...from.env };
  return [
    ...findOpenClawHomes({ home: from.home, env }).map(({ dir, names = [] }) => ({
      id: idOf("openclaw", dir),
      product: "openclaw" as const,
      dir,
      names,
    })),
    ...findHermesHomes({ home: from.home, env, platform: process.platform }).map(
      ({ dir, names = [], profile }) => ({
        id: idOf("hermes", dir),
        product: "hermes" as const,
        dir,
        names,
        ...(profile === undefined ? {} : { profile }),
      }),
    ),
  ];
}

/**
 * `path` with each `\ ` a terminal's completion wrote turned back into a space; undefined when it
 * has none, or where `separator` (this system's) is `\`: there `\ ` ends one folder's name and
 * starts a name that begins with a space, and undoing it would choose a folder in another parent.
 */
export const unescapedSpaces = (path: string, separator = sep): string | undefined =>
  separator === "/" && path.includes("\\ ") ? path.replaceAll("\\ ", " ") : undefined;

/**
 * The home in the folder the person chose, or the refusal when its path or the folder fails a
 * check (`isChosenPath`, `chosenHomeKind`), or it is the engine's own folder or inside it
 * (`keepOut`: the engine's home and its bots' folders, where a bot could write a home's settings).
 * Nothing in it is read, and it is not kept.
 */
function chosenHome(path: unknown, keepOut: readonly string[]): FoundHome | { refused: string } {
  if (!isChosenPath(path)) return { refused: CHOSEN_REFUSED };
  let dir = path;
  let kind = chosenHomeKind(dir, keepOut);
  // A backslash may be part of a name, so the path as given comes first, and the other is looked
  // at only when nothing is there: a link or any other refusal is the answer.
  const unescaped = kind === "missing" ? unescapedSpaces(dir) : undefined;
  if (unescaped !== undefined) {
    dir = unescaped;
    kind = chosenHomeKind(dir, keepOut);
  }
  if (kind === "link") return { refused: CHOSEN_LINK };
  if (kind === "missing") return { refused: CHOSEN_MISSING };
  if (kind === undefined) return { refused: CHOSEN_REFUSED };
  return { id: idOf(kind, dir), product: kind, dir, names: [], chosen: true };
}

/**
 * The home read for a preview or an import. A chat archive is checked against its hash only when
 * its chat is read, so a preview reads no archive.
 */
function readHome(found: FoundHome, from: ImportFrom): OpenClawHome {
  if (found.product === "openclaw") {
    // The environment's workspace is the running OpenClaw's: a chosen home, such as a backup,
    // keeps its own `workspace`.
    const workspaceDir = found.chosen ? undefined : from.env.OPENCLAW_WORKSPACE_DIR;
    return readOpenClawHome(found.dir, {
      home: from.home,
      checkArchives: false,
      ...(workspaceDir === undefined ? {} : { workspaceDir }),
    });
  }
  return readHermesHome(
    found.dir,
    found.profile === undefined ? {} : { activeProfile: found.profile },
  );
}

/** The sources of what `home` holds, also when it was reached by another of its paths before. */
function sourcesIn(
  record: EngineRecord,
  { product, names }: FoundHome,
  home: OpenClawHome,
  from: ImportFrom,
): Sources {
  // One the person chose may be one the engine found before.
  let found: string[] = [];
  try {
    found = findHomes(from).flatMap((each) =>
      each.product === product ? [each.dir, ...each.names] : [],
    );
  } catch {
    // The person's own folder can't be listed, and the chosen home needn't be in it.
  }
  return record.view((state) => sourcesOf(state, product, home, [...names, ...found]));
}

/**
 * Why a home can't be read, for the list of homes, or undefined when it can: its folder listed and
 * its settings read, nothing else.
 */
const whyCantRead = (found: FoundHome): UnreadableHome | undefined =>
  found.product === "openclaw"
    ? whyCantReadOpenClawHome(found.dir)
    : whyCantReadHermesHome(found.dir);

/** A home as `import.homes` lists it. */
function listed(found: FoundHome) {
  const why = whyCantRead(found);
  return {
    id: found.id,
    product: found.product,
    name: basename(found.dir),
    readable: why === undefined,
    ...(why === undefined ? {} : { why }),
  };
}

/** The model a bot's settings name, cleaned as a model's text is; none when nothing is left. */
const modelOf = (bot: OpenClawBot): string | undefined => {
  const model = bot.model === undefined ? "" : cleanText(bot.model, MODEL_TEXT_MAX_CHARS);
  return model === "" ? undefined : model;
};

/** A chat as it is named to the person: by its title, else by the key it is kept under. */
const chatName = (chat: OpenClawChat): string => chat.title?.trim() || chat.key;
const chatSource = (bot: string, chat: OpenClawChat): string => `${bot}:${chat.key}`;
const messageSource = (message: OpenClawMessage): string =>
  `${message.source.session ?? ""}:${message.source.seq ?? ""}`;

/** The name a skill gets under the bot's `skills/`, or undefined when it has none that fits. */
const skillName = (skill: OpenClawBot["skills"][number]): string | undefined =>
  [skill.name, basename(skill.dir)].find((name) => SEGMENT.test(name));

/**
 * Whether the bot has a skill whose name is `name` in other capitals, and its disk can't keep both.
 * The listing gives a folder's own name; a disk that tells capitals apart finds nothing at `name`.
 */
function hasInOtherCapitals(skills: string, name: string): boolean {
  try {
    const there = lstatSync(join(skills, name), { throwIfNoEntry: false }) !== undefined;
    return there && !readdirSync(skills).includes(name);
  } catch {
    return false;
  }
}

const add = (counts: Counts, code: string, by = 1): void => {
  if (by !== 0) counts[code] = (counts[code] ?? 0) + by;
};

/** `too-large` as `TooLarge`, to end a reason code. */
const upper = (word: string): string =>
  word.replace(/(^|-)(.)/g, (_, _dash: string, letter: string) => letter.toUpperCase());

const cut = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`;

/**
 * The label a bot comes over with: the line the other product shows under its name, cleaned as
 * every label is; none when nothing is left.
 */
const labelOf = (theme: string | undefined): string | undefined =>
  checkLabel(theme ?? null) ?? undefined;

/** The name a bot comes over with. */
const nameOf = (bot: OpenClawBot): string => cut(bot.name.trim(), TITLE_MAX_CHARS) || bot.id;

/** A schedule's own time zone, or this computer's: the one the other product ran it in. */
const zoneOf = (tz: string | undefined): string =>
  tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The check-in a schedule comes over as, or the reason code it stays behind under. */
function checkInFrom(
  schedule: OpenClawSchedule,
  now: number,
): { name: string; text: string; schedule: Schedule } | string {
  const { when, message } = schedule;
  const tooLong = Buffer.byteLength(message) > CHECKIN_TEXT_MAX_BYTES;
  if (message.trim() === "" || tooLong || message.includes("\u0000")) {
    return "scheduleTexts";
  }
  let given: Payload;
  switch (when.kind) {
    case "at":
      given = { kind: "once", at: Date.parse(when.at) };
      if (!Number.isSafeInteger(given.at) || (given.at as number) < 0) return "scheduleTimes";
      break;
    case "every":
      if (when.everyMs < MIN_EVERY_MS) return "scheduleIntervals";
      // Counted from its own anchor when it has one, else from now.
      given = { kind: "every", ms: when.everyMs, anchor: Math.max(when.anchorMs ?? now, 0) };
      break;
    case "cron": {
      const timeZone = zoneOf(when.tz);
      try {
        new Intl.DateTimeFormat("en", { timeZone });
      } catch {
        return "scheduleZones";
      }
      given = { kind: "cron", expression: when.expr, timeZone };
      break;
    }
    default:
      return "scheduleKinds";
  }
  const parsed = parseSchedule(given);
  if ("refused" in parsed) return when.kind === "cron" ? "scheduleExpressions" : "scheduleTimes";
  // The source's name made one line, else one made from its text.
  const name = nameFrom(schedule.name) || nameFrom(titleFrom(message)) || "Routine";
  return { name, text: message, schedule: parsed };
}

/**
 * The bot's schedules, as `summarize` gives them to it (one naming no bot is the default bot's):
 * each that comes over as a check-in, by its source, and the reasons the others stay behind.
 */
function schedulesOf(
  sources: Sources,
  home: OpenClawHome,
  bot: OpenClawBot,
  now: number,
): {
  made: { source: string; checkIn: Exclude<ReturnType<typeof checkInFrom>, string> }[];
  left: LeftItem[];
} {
  const made = [];
  const left: LeftItem[] = [];
  for (const schedule of home.schedules) {
    if ((schedule.agentId ?? home.defaultBot) !== bot.id) continue;
    const checkIn = checkInFrom(schedule, now);
    if (typeof checkIn === "string") left.push({ code: checkIn, where: schedule.name });
    else made.push({ source: sources.schedules.get(schedule) as string, checkIn });
  }
  return { made, left };
}

const NOT_AVAILABLE = "Importing is not available.";

/**
 * The home `payload` names by its `home` id: a found one, or with `path` the one in that chosen
 * folder; the refusal when the chosen folder fails a check.
 */
function lookup(
  from: ImportFrom,
  payload: Payload,
  keepOut: readonly string[],
): FoundHome | { refused: string } | undefined {
  if (payload.path === undefined) return findHomes(from).find((found) => found.id === payload.home);
  const chosen = chosenHome(payload.path, keepOut);
  if ("refused" in chosen) return chosen;
  return chosen.id === payload.home ? chosen : undefined;
}

/** For an engine given nowhere to look: the import's reads and commands, each refused. */
export const IMPORT_UNAVAILABLE: {
  readers: Record<string, DirectRequest>;
  deciders: Record<string, Decider>;
} = {
  readers: Object.fromEntries(
    ["import.homes", "import.preview", "import.result"].map((kind) => [
      kind,
      () => ({ refused: NOT_AVAILABLE }),
    ]),
  ),
  deciders: Object.fromEntries(
    ["import.start", "import.stop"].map((kind) => [kind, () => ({ refused: NOT_AVAILABLE })]),
  ),
};

/** The reads of the homes found under `importFrom`. */
export function importReaders(options: {
  record: EngineRecord;
  importFrom: ImportFrom;
  /** The engine's own home, never taken as a chosen home, nor anything inside it. */
  engineHome: string;
  /** The bots' folders, never taken as a chosen home either. */
  botsRoot: string;
}): Record<string, DirectRequest> {
  const { record, importFrom, engineHome, botsRoot } = options;
  const keepOut = [engineHome, botsRoot];
  return {
    /** The homes found; with `path`, only the home in that folder, or the chosen folder's refusal. */
    "import.homes"(payload) {
      if (payload.path !== undefined) {
        const chosen = chosenHome(payload.path, keepOut);
        return "refused" in chosen ? chosen : { value: { homes: [listed(chosen)] } };
      }
      return { value: { homes: findHomes(importFrom).map(listed) } };
    },

    "import.preview"(payload) {
      const found = lookup(importFrom, payload, keepOut);
      if (found !== undefined && "refused" in found) return found;
      if (found === undefined) return { refused: "No such home." };
      const after = payload.after ?? 0;
      if (!Number.isSafeInteger(after) || (after as number) < 0) return { refused: "Bad page." };
      let home: OpenClawHome;
      try {
        home = readHome(found, importFrom);
      } catch {
        return { refused: "That home cannot be read." };
      }
      const sources = sourcesIn(record, found, home, importFrom);
      const counts = summarize(home).each;
      const start = after as number;
      const now = Date.now();
      const page = home.bots.slice(start, start + PREVIEW_PAGE);
      const bots = page.map((bot) => {
        const source = sources.bots.get(bot.id) as string;
        const {
          files,
          skills,
          chats,
          left: read,
        } = counts.find((each) => each.id === bot.id) as (typeof counts)[number];
        // What an import makes of the schedules: check-ins, and the reasons the rest stay.
        const schedules = schedulesOf(sources, home, bot, now);
        const left: Counts = { ...read };
        for (const { code } of schedules.left) add(left, code);
        const removed = record.view(
          (state) =>
            schedules.made.filter((each) => state.checkInSourceRemoved(each.source)).length,
        );
        add(left, "schedulesRemoved", removed);
        const picture =
          bot.picture === undefined ? "none" : bot.picture.kind === "file" ? "file" : "address";
        // The bot here that holds the source, with what a run would bring it that it hasn't yet.
        const since = record.view((state) => {
          const botId = state.botOfSource(source);
          if (botId === undefined) return undefined;
          const copied = state.importedFiles(botId);
          return {
            botId,
            new: {
              files: bot.files.filter(
                (file) => copied[file.name] !== (file.copySha256 ?? file.sha256),
              ).length,
              skills: bot.skills.filter((skill) => {
                const name = skillName(skill);
                return (
                  copied[`skills/${name}`] === undefined &&
                  !(name && hasInOtherCapitals(join(botsRoot, botId, "skills"), name))
                );
              }).length,
              chats: bot.chats.filter(
                (chat) => state.taskOfSource(chatSource(source, chat)) === undefined,
              ).length,
              schedules: schedules.made.filter(
                (each) =>
                  state.checkInOfSource(each.source) === undefined &&
                  !state.checkInSourceRemoved(each.source),
              ).length,
            },
          };
        });
        const model = modelOf(bot);
        const namesakeLabel =
          since === undefined
            ? record.view((state) =>
                labelBesideNamesake(state, found.product, nameOf(bot), labelOf(bot.theme)),
              )
            : undefined;
        return {
          source,
          name: bot.name,
          ...(namesakeLabel === undefined ? {} : { namesakeLabel }),
          ...(model === undefined ? {} : { model }),
          ...(since === undefined && bot.limits && { limits: bot.limits }),
          picture,
          files,
          skills,
          schedules: schedules.made.length - removed,
          chats,
          left,
          before: since !== undefined,
          ...(since === undefined ? {} : { botId: since.botId, new: since.new }),
        };
      });
      // A chat a bot already has may lack messages `new` doesn't count.
      const unfinished = record.view((state) =>
        state.unfinishedBots(
          found.product,
          bots.flatMap((bot) => bot.botId ?? []),
        ),
      );
      const next = start + PREVIEW_PAGE < home.bots.length ? start + PREVIEW_PAGE : null;
      const listedBots = bots.map((bot) =>
        bot.botId && unfinished.has(bot.botId) ? { ...bot, unfinished: true } : bot,
      );
      return {
        value: {
          product: found.product,
          name: basename(found.dir),
          bots: listedBots,
          next,
          ...(home.routineWarning && { routineWarning: home.routineWarning }),
        },
      };
    },

    "import.result"(payload) {
      const { importId } = payload;
      const row =
        typeof importId === "string"
          ? record.view((state) => state.importRow(importId))
          : undefined;
      if (row === undefined) return { refused: "No such import." };
      const { id, product, status, failure, startedAt, endedAt, progress, bots } = row;
      // This engine never makes a bot of `existing` again: an app finishes one already here only then.
      const leavesRemoved = true;
      return {
        value: {
          id,
          product,
          status,
          failure,
          startedAt,
          endedAt,
          progress,
          bots,
          leavesRemoved,
          ...(row.routineWarning && { routineWarning: row.routineWarning }),
        },
      };
    },
  };
}

/** At start, before the worker: an import a process that ended left running is marked stopped. */
export function checkImports(options: { record: EngineRecord; at?: number }): void {
  const { record, at = Date.now() } = options;
  record.commit({ id: `imports-check:${randomUUID()}`, kind: "import.check", payload: {}, at });
}

/**
 * Earlier imports kept the gateway's generated instructions. Only the engine's tracked
 * copies are eligible. A local edit outside the section stays a local edit on the next import.
 */
export function retireGatewayGuides(record: EngineRecord, botsRoot: string, at: number): void {
  const name = "AGENTS.md";
  const imports = record.view((state) =>
    state.bots().flatMap((bot) => {
      if (bot.status !== "ready" || !isOffered(bot.agent)) return [];
      const hash = state.importedFiles(bot.id)[name];
      return hash === undefined ? [] : [{ botId: bot.id, hash }];
    }),
  );
  for (const { botId, hash } of imports) {
    let copied: string;
    try {
      const here = readBotFileBytes(botsRoot, botId, name);
      if (!here.bytes) continue;
      const kept = withoutGatewayGuides(name, here.bytes);
      if (kept === here.bytes) continue;
      copied = writeBotFile(botsRoot, botId, name, kept, here.hash);
      record.keepLastLook(botId, null);
      if (hashText(here.bytes) !== hash) continue;
    } catch (error) {
      // Missing, linked or changed since the read. Leave it for the next start.
      if (error instanceof BotError) continue;
      throw error;
    }
    record.commit({
      id: `import-guides:${randomUUID()}`,
      kind: "import.files",
      at,
      payload: { botId, files: { [name]: copied } },
    });
  }
}

/** The reason code for a file of `what` that `read` refused. */
const notRead = (what: string, read: Exclude<Read, Uint8Array>): string =>
  read === "missing" || (read === "unreadable" && what !== "files")
    ? `${what}Vanished`
    : `${what}${upper(read)}`;

/** A reader's message as what it brings to a task; pictures and files in it are left. */
function entriesOf(
  message: OpenClawMessage,
  product: Product,
  leave: (code: string, count: number) => void,
): ChatEntry[] {
  for (const part of message.skipped) {
    if (part.what === "picture") leave("messagePictures", part.count);
    if (part.what === "file") leave("messageFiles", part.count);
  }
  const source = messageSource(message);
  const { at } = message;
  if (message.role === "toolResult") {
    const result = message.toolResult;
    return [
      {
        type: "result",
        id: result?.toolCallId || source,
        title: cut(result?.toolName || "Tool", TITLE_MAX_CHARS),
        text: cut(message.text, RESULT_MAX_CHARS),
        failed: result?.isError === true,
        at,
      },
    ];
  }
  const entries: ChatEntry[] = [];
  if (message.text.trim() !== "") {
    const role = message.role === "user" ? "person" : "bot";
    const by = message.writer && writtenIn(message.writer, product);
    const key =
      product === "openclaw"
        ? "event-" +
          hash(JSON.stringify([message.source.session, message.eventId ?? message.source.seq]))
        : source;
    entries.push({ type: "message", source: key, role, text: message.text, at, ...(by && { by }) });
  }
  message.toolCalls.forEach((call, index) => {
    const title = cut(call.name || "Tool", TITLE_MAX_CHARS);
    entries.push({ type: "call", id: call.id || `${source}#${index}`, title, at });
  });
  return entries;
}

/** Thrown at a safe point once a stop has been asked for. */
class Stopped extends Error {}

/** Why a bot gets nothing more: no folder is at its path, another is, or it can't be told whose it is. */
type FolderDoubt = "missing" | "replaced" | "unconfirmed";

/** Thrown before a write when the bot's folder is in doubt. */
class FolderInDoubt extends Error {
  readonly why: FolderDoubt;
  /** Whether this import wrote in the bot's own folder before. */
  readonly written: boolean;
  constructor(why: FolderDoubt, written: boolean) {
    super(why);
    this.why = why;
    this.written = written;
  }
}

/**
 * The bot's folder as it is when it is taken, for one import's writes. `confirm` throws unless that
 * very folder is still at the bot's path and still says it is the bot's.
 */
type Held = OwnFolder & { written: boolean; confirm(): void };

function holdFolder(record: EngineRecord, botsRoot: string, botId: string): Held {
  const path = join(botsRoot, botId);
  const isThere = () => lstatSync(path, { throwIfNoEntry: false }) !== undefined;
  let seen: OwnFolder["seen"] | undefined;
  try {
    seen = seeFolder(path)?.whole;
  } catch {
    // Something other than a folder is at its path: `confirm` says so.
  }
  const createdAt = record.view((state) => state.bot(botId))?.createdAt ?? 0;
  const confirm = () => {
    const row = record.view((state) => state.bot(botId));
    // Removed, or being removed: what is written to it is refused by itself.
    if (row === undefined || (row.status !== "ready" && row.failure !== "missing")) return;
    if (!isThere()) throw new FolderInDoubt("missing", held.written);
    const is = seen === undefined ? "missing" : folderIdentity(botsRoot, row, botId, seen);
    // One the engine holds missing gets nothing until its own check shows the folder is back.
    if (is === "own" && row.failure !== "missing") return;
    throw new FolderInDoubt(is === "unverified" ? "unconfirmed" : "replaced", held.written);
  };
  const held = { seen: seen ?? { dev: 0n, ino: 0n }, createdAt, written: false, confirm };
  return held;
}

/** Thrown when a chat's page isn't kept because a step's id is already in its turn. */
class StepIdTaken extends Error {}

/** Whether a write was refused for that alone. Any other error isn't known to be the chat's. */
const isStepIdTaken = (error: unknown): boolean =>
  error instanceof Error &&
  (error as { errcode?: unknown }).errcode === 1555 && // SQLite's code for a primary key
  error.message.includes("items.turn_id, items.id");

/** Whether a bot can be given more: it is ready, or only its folder is missing, which is said apart. */
const isStillHere = (row: BotRow | undefined): boolean =>
  row !== undefined && (row.status === "ready" || row.failure === "missing");

/** The worker's handler for `import.run`. */
export function importEffectHandlers(options: {
  record: EngineRecord;
  botsRoot: string;
  importFrom: ImportFrom;
  /** The engine's own home, as `importReaders` takes it. */
  engineHome: string;
  /** The person's profile, whose corrections an import into a bot that uses it keeps too. */
  profile?: string;
  now?: () => number;
}): Record<string, EffectHandler> {
  const { record, botsRoot, importFrom, engineHome, profile, now = Date.now } = options;
  const keepOut = [engineHome, botsRoot];
  const place: MemoryPlace = { record, botsRoot, ...(profile === undefined ? {} : { profile }) };

  return {
    async "import.run"(effect): Promise<EffectReport | undefined> {
      const { importId, agent } = effect.payload as {
        importId: string;
        agent: string | Record<string, string | ReviewedStart>;
      };
      const chosen = new Set(effect.payload.bots as string[]);
      const here = new Set((effect.payload.here ?? []) as string[]);
      // The picture the list showed for a bot, for one that brings none of its own.
      const listed = (effect.payload.pictures ?? {}) as Record<string, string>;
      const progress: ImportProgress = {
        bots: { done: 0, total: 0 },
        chats: { done: 0, total: 0 },
        messages: { done: 0 },
      };
      const results: ImportedBot[] = [];
      // The home read, for each item's place under it.
      let homeDir = "";
      let listedItems = 0;
      /**
       * Counts `by` of `code` as left behind, and lists the item while the run has room: `where` is
       * a name as it is, or a path as `inHome` gives it.
       */
      const leave = (result: ImportedBot, code: string, where: string, by = 1): void => {
        if (by === 0) return;
        add(result.left, code, by);
        if (listedItems >= LEFT_ITEMS_MAX) return;
        listedItems += 1;
        const place = cut(where, WHERE_MAX_CHARS);
        (result.items ??= []).push({ code, where: place, ...(by === 1 ? {} : { count: by }) });
      };
      /** A path under the home read, relative to it; any other path as it is. */
      const inHome = (path: string): string =>
        homeDir !== "" && path.startsWith(homeDir + sep) ? path.slice(homeDir.length + 1) : path;
      let commits = 0;
      let reported = now();

      const commit = (kind: string, key: string, payload: Payload): CommitResult =>
        record.commit({
          id: importCommandId(importId, key),
          kind,
          payload,
          at: now(),
        });
      let routineWarning: OpenClawHome["routineWarning"];
      const counted = () => ({
        importId,
        progress,
        bots: results,
        ...(routineWarning && { routineWarning }),
      });
      const report = (always = false): void => {
        if (!always && now() - reported < PROGRESS_EVERY_MS) return;
        reported = now();
        commit("import.progress", `progress:${++commits}`, counted());
      };
      const stopAsked = (): boolean =>
        record.view((state) => state.importRow(importId)?.stopRequested) === true;
      const checkStop = (): void => {
        if (stopAsked()) throw new Stopped();
      };
      const end = (status: string, failure?: string): EffectReport => {
        if (status !== "done") {
          // Those it never began are said too, so none is taken for one it lost count of.
          const reached = new Set(results.map((bot) => bot.source));
          results.push(...notReached([...chosen], reached));
          progress.bots.total = results.length;
        }
        return {
          kind: "import.end",
          payload: { ...counted(), status, ...(failure === undefined ? {} : { failure }) },
        };
      };

      /** Resolves with the bot's row once its create has settled. */
      const settled = (botId: string) =>
        new Promise<BotRow | undefined>((resolve) => {
          const look = () => {
            const row = record.view((state) => state.bot(botId));
            // One being made, or with its file work not settled (a removal or a restore being
            // written), is waited for; one gone is not.
            const waiting = record.view((state) => state.botWorkWaiting(botId));
            if (row !== undefined && (row.status === "creating" || waiting)) return false;
            resolve(row);
            return true;
          };
          const stop = record.subscribe(() => {
            if (look()) stop();
          });
          if (look()) stop();
        });

      const pictureOf = async (bot: OpenClawBot, result: ImportedBot): Promise<Payload | null> => {
        if (bot.picture === undefined) return null;
        if (bot.picture.kind !== "file") return (leave(result, "pictureAddress", bot.name), null);
        const { path } = bot.picture;
        const read = await readSource(path, PICTURE_MAX_BYTES);
        if (typeof read === "string")
          return (leave(result, `picture${upper(read)}`, inHome(path)), null);
        try {
          checkPicture({ bytes: read });
        } catch {
          return (leave(result, "pictureNotImage", inHome(path)), null);
        }
        return { bytes: Buffer.from(read).toString("base64") };
      };

      /** Confirms the bot's folder; in doubt, `keep` first records what was written to it before. */
      const confirmOr = (folder: Held, keep: () => void): void => {
        try {
          folder.confirm();
        } catch (error) {
          keep();
          throw error;
        }
      };

      /** The bot's files, under this project's names: new ones copied, untouched ones updated. */
      const copyFiles = async (
        bot: OpenClawBot,
        botId: string,
        result: ImportedBot,
        folder: Held,
      ) => {
        const { came } = result;
        const copied = record.view((state) => state.importedFiles(botId));
        const hashes: Record<string, string> = {};
        const keep = () => {
          if (Object.keys(hashes).length === 0) return;
          commit("import.files", `files:${botId}:${hash(JSON.stringify(hashes))}`, {
            botId,
            files: hashes,
          });
        };
        const confirm = () => confirmOr(folder, keep);
        for (const file of bot.files) {
          const left = (code: string) => leave(result, code, inHome(file.path));
          if (file.size > BOT_FILE_MAX_BYTES) {
            left("filesTooLarge");
            continue;
          }
          let here: { bytes: Uint8Array | null; hash: string | null };
          if (!file.name.split("/").every((part) => PLAIN_NAME.test(part))) {
            left("fileNames");
            continue;
          }
          try {
            here = readBotFileBytes(botsRoot, botId, file.name, folder);
          } catch (error) {
            confirm();
            left(error instanceof BotError && error.code === "invalid" ? "fileNames" : "filesKept");
            continue;
          }
          const before = copied[file.name];
          // Bytes against bytes: the file here, as copied, and in the source.
          const bytesHere = here.bytes === null ? null : hashText(here.bytes);
          const expected = file.copySha256 ?? file.sha256;
          // A correction that stands here, an Undo among them, is a change here: never taken as
          // copied, even when the file reads as it was copied or as the source reads now.
          const own = holdsCorrection(place, botId, file.name, here.bytes);
          if (bytesHere === expected) {
            if (before !== expected && !own) hashes[file.name] = expected;
            continue;
          }
          // Untouched: the empty file a new bot starts with, or the file as it was copied.
          const untouched =
            !own && (before === undefined ? (here.bytes?.length ?? 0) === 0 : bytesHere === before);
          if (!untouched) {
            left("filesKept");
            continue;
          }
          const read = await readSource(file.path, BOT_FILE_MAX_BYTES, file.id);
          if (typeof read === "string") {
            left(notRead("files", read));
            continue;
          }
          // An older line a correction here replaced stays out, so the correction stands alone.
          const { bytes: kept, left: corrected } = withoutCorrected(
            place,
            botId,
            file.name,
            withoutGatewayGuides(file.name, read),
          );
          leave(result, "memoryCorrected", inHome(file.path), corrected);
          // The same as copied last time, once those lines are out: nothing to write.
          if (before !== undefined && hashText(kept) === before) continue;
          try {
            writeBotFile(botsRoot, botId, file.name, kept, here.hash, undefined, folder);
            folder.written = true;
            // The engine's own work, no change from outside: the next look starts again.
            record.keepLastLook(botId, null);
            // Before anyone else writes in it, so what came over is told from what is added here.
            takeIn(place, botId, file.name);
          } catch (error) {
            confirm();
            left(
              error instanceof BotError && error.code === "changed"
                ? "filesKept"
                : "filesUnwritten",
            );
            continue;
          }
          hashes[file.name] = hashText(kept);
          add(came, before === undefined ? "files" : "filesUpdated");
        }
        keep();
      };

      /**
       * Each skill not brought over before, copied whole: plain files only. A file that looks like a
       * key (`keyKindOf`), or that can't be checked for one, stays behind, named, and the skill comes
       * without it; when that is its `SKILL.md`, none of the skill comes. False when a stop cut it.
       */
      const copySkills = async (
        bot: OpenClawBot,
        botId: string,
        result: ImportedBot,
        folder: Held,
      ) => {
        const { came } = result;
        let finished = true;
        const copied = record.view((state) => state.importedFiles(botId));
        const added: Record<string, string> = {};
        const left = (code: string, path: string) => leave(result, code, inHome(path));
        const keep = () => {
          if (Object.keys(added).length === 0) return;
          commit("import.files", `skills:${botId}:${hash(JSON.stringify(added))}`, {
            botId,
            files: added,
          });
        };
        const confirm = () => confirmOr(folder, keep);
        for (const skill of bot.skills) {
          if (stopAsked()) {
            finished = false;
            break;
          }
          const name = skillName(skill);
          if (name === undefined) {
            left("skillNames", skill.dir);
            continue;
          }
          if (copied[`skills/${name}`] !== undefined) continue;
          if (hasInOtherCapitals(join(botsRoot, botId, "skills"), name)) {
            left("skillNameTaken", skill.dir);
            continue;
          }
          let files: ReturnType<typeof skillFiles>;
          try {
            files = skillFiles({ path: skill.dir, id: skill.id }, left);
          } catch {
            left("skillsUnreadable", skill.dir);
            continue;
          }
          if (files.reduce((total, file) => total + file.size, 0) > SKILL_MAX_BYTES) {
            left("skillsTooLarge", skill.dir);
            continue;
          }
          if (!files.some(isSkillsOwn)) {
            left("skillsIncomplete", skill.dir);
            continue;
          }
          let whole = true;
          let kept = false;
          const work = workTogether();
          const pending: { file: (typeof files)[number]; parts: string[]; read: Uint8Array }[] = [];
          let size = 0;
          for (const file of files) {
            const read = await readSource(file.path, SKILL_MAX_BYTES, file.id, file.folders);
            if (typeof read === "string") {
              left(notRead("skillFiles", read), file.path);
              whole = false;
              if (isSkillsOwn(file)) break;
              continue;
            }
            const kind = await keyKindOf(file.parts, read, work, stopAsked);
            // Not finished: the next import does, and checks each file from its start.
            if (kind === "stopped" || stopAsked()) {
              kept = true;
              finished = false;
            }
            if (kind !== undefined && kind !== "stopped" && isSkillsOwn(file)) {
              // Nothing of the skill comes, and only the person can change that.
              left(kind === "unreadable" ? "skillsUnchecked" : "skillsWithKey", skill.dir);
              kept = true;
            }
            if (kept) break;
            if (kind !== undefined) {
              left(kind === "unreadable" ? "skillFilesUnchecked" : "skillSecretFiles", file.path);
              continue;
            }
            size += read.byteLength;
            if (size > SKILL_MAX_BYTES) {
              left("skillsTooLarge", skill.dir);
              kept = true;
              break;
            }
            pending.push({ file, parts: ["skills", name, ...file.parts], read });
          }
          if (kept) continue;
          // Check all names before writing even the first missing file. The instructions
          // may match while a companion file belongs to another skill.
          const writable: typeof pending = [];
          for (const item of pending) {
            try {
              if (!skillFileFits(botsRoot, botId, item.parts, item.read, folder)) {
                left("skillNameTaken", skill.dir);
                kept = true;
                break;
              }
              writable.push(item);
            } catch (error) {
              if (!(error instanceof BotError)) throw error;
              confirm();
              left("skillFilesUnwritten", item.file.path);
              whole = false;
              if (isSkillsOwn(item.file)) break;
            }
          }
          if (kept) continue;
          for (const { file, parts, read } of writable) {
            try {
              if (addSkillFile(botsRoot, botId, parts, read, folder)) folder.written = true;
              else if (!skillFileFits(botsRoot, botId, parts, read, folder)) {
                left("skillNameTaken", skill.dir);
                kept = true;
                break;
              }
            } catch (error) {
              if (!(error instanceof BotError)) throw error;
              confirm();
              left("skillFilesUnwritten", file.path);
              whole = false;
              if (isSkillsOwn(file)) break;
            }
          }
          if (kept) continue;
          // A skill with a file not written is not recorded, so the next import tries it again.
          if (!whole) {
            left("skillsIncomplete", skill.dir);
            continue;
          }
          added[`skills/${name}`] = "skill";
          add(came, "skills");
        }
        keep();
        return finished;
      };

      /**
       * One chat as a finished task, or the bot's main chat in its main task: its messages written
       * a page at a time, as the reader gives them. What this import added is closed by a line.
       */
      const copyChat = async (
        chat: OpenClawChat,
        messages: AsyncIterator<OpenClawMessage>,
        source: string,
        botId: string,
        result: ImportedBot,
        product: Product,
        main: boolean,
        folder: Held,
      ) => {
        const { came } = result;
        const named = chatName(chat);
        folder.confirm();
        const task = commit("import.task", `task:${hash(source)}`, {
          botId,
          source,
          title: cut(chat.title?.trim() ?? "", TITLE_MAX_CHARS),
          createdAt: chat.startedAt ?? chat.updatedAt ?? now(),
          ...(main ? { main: true } : {}),
        });
        const taskId = task.receipt.made[0];
        if (taskId === undefined) return leave(result, "chatsFailed", named);
        if (task.events.length > 0) add(came, "chats");
        // A task made here for a bot already here is its Undo's, up to the last message it wrote.
        const added =
          result.made !== true && task.events.some((event) => event.kind === "task.created");
        // How it looks as made: nothing the import writes after changes it.
        const look = added ? (record.view((state) => state.taskLook(taskId)) ?? "") : "";
        const wrote = () => {
          if (added)
            (result.added ??= {})[taskId] = {
              ordinal: record.view((state) => state.lastOrdinal(taskId)),
              look,
            };
        };
        wrote();
        // An older file key identified the chat, not the history. After a move into the
        // database even its line number can change. Match equal messages one for one,
        // across page boundaries, keeping just the keys and fingerprints in memory.
        const older = new Map<string, string[]>();
        const fingerprint = (prefix: string, role: string, text: string, at: number) =>
          hash(JSON.stringify([prefix, role, text, at]));
        if (product === "openclaw") {
          record.view((state) =>
            state.oldChatMessages(taskId, (source, role, text, at) => {
              const key = fingerprint(source.slice(0, source.lastIndexOf(":")), role, text, at);
              const rows = older.get(key) ?? [];
              rows.push(source);
              older.set(key, rows);
            }),
          );
        }
        // Entries before any message of the chat belong to the task's first turn.
        const firstTurn = record.view((state) => state.firstTurn(taskId));
        let carry: Carry = firstTurn === undefined ? {} : { known: firstTurn };
        let page: ChatEntry[] = [];
        let first = "";
        let bytes = 0;
        const sizeOf = (entries: readonly ChatEntry[]) =>
          entries.reduce((total, entry) => total + ("text" in entry ? entry.text.length : 0), 0);
        /** Where the page's last message is, and its place in the chat. */
        let last = { at: 0, source: "" };
        /**
         * Writes the page, or its first `count`; `ends`, for the last page of a chat read to its
         * end, its line.
         */
        const flush = (ends?: Payload, count = page.length) => {
          folder.confirm();
          const entries = page.slice(0, count);
          const key = hash(`${source}\n${first}`);
          page = page.slice(count);
          bytes = sizeOf(page);
          first = last.source;
          last = { at: 0, source: "" };
          // A page the task already has is not written again.
          const { placed, end } = record.view((state) => newEntries(state, taskId, entries, carry));
          if (placed.length === 0) {
            carry = end;
            if (ends !== undefined) commit("import.line", `line:${taskId}`, { taskId, ...ends });
            return;
          }
          let written: CommitResult;
          try {
            written = commit("import.messages", key, {
              taskId,
              entries,
              carry,
              ...(ends === undefined ? {} : { line: ends }),
            });
          } catch (error) {
            throw isStepIdTaken(error) ? new StepIdTaken() : error;
          }
          wrote();
          const payload = written.events[0]?.payload ?? {};
          carry = (payload.carry as Carry | undefined) ?? end;
          const messages = (payload.messages as unknown[] | undefined)?.length ?? 0;
          add(came, "messages", messages);
          add(came, "workItems", (payload.items as unknown[] | undefined)?.length ?? 0);
          progress.messages.done += messages;
          report();
          checkStop();
        };
        const isFull = (times: number) =>
          page.length >= times * CHAT_BATCH_MESSAGES || bytes >= times * CHAT_BATCH_BYTES;
        // A chat whose read fails part way is cut short: what was read is kept, and no closing line
        // is written. The next import finds the same task by the chat's source, reads the chat
        // again from its start, and `newEntries` leaves out each message the task already has.
        let whole = true;
        for (;;) {
          let next: IteratorResult<OpenClawMessage>;
          try {
            next = await messages.next();
          } catch {
            leave(result, "chatsCutShort", named);
            whole = false;
            break;
          }
          if (next.done) {
            // Its last full page is a commit like the others: the engine can close before the line.
            if (isFull(1)) {
              flush();
              continue;
            }
            // A rewritten file can end the read early with the exact count already recorded.
            whole = !chat.skipped.some((entry) => entry.interrupted);
            break;
          }
          const entries = entriesOf(next.value, product, (code, by) =>
            leave(result, code, named, by),
          );
          if (entries.length === 0) continue;
          const entry = entries[0];
          const isMessage = entry?.type === "message";
          // A full page ends before a message, so each message's steps stay with it. Steps alone at
          // a page's start aren't known again by the import after the next, which adds them twice.
          const upTo = isMessage || (last.at === 0 && isFull(LONGEST_PAGE)) ? page.length : last.at;
          if (isFull(1) && upTo > 0) flush(undefined, upTo);
          if (older.size && entry?.type === "message") {
            const { role, text, at } = entry;
            const session = next.value.source.session ?? "";
            const match =
              older.get(fingerprint(session, role, text, at)) ??
              older.get(fingerprint(chat.key, role, text, at));
            if (
              match?.length &&
              !record.view((state) => state.knownMessages(taskId, [entry.source]).has(entry.source))
            ) {
              entry.source = match.pop()!;
            }
          }
          if (page.length === 0) first = messageSource(next.value);
          if (isMessage) last = { at: page.length, source: messageSource(next.value) };
          page.push(...entries);
          bytes += sizeOf(entries);
        }
        // A chat read to its end closes with a line.
        flush(whole ? { importId, product } : undefined);
      };

      /** Each schedule that comes over, as a check-in of the bot, off until the person turns it on. */
      const copySchedules = (
        made: ReturnType<typeof schedulesOf>["made"],
        botId: string,
        result: ImportedBot,
        folder: Held,
      ) => {
        for (const { source, checkIn } of made) {
          if (record.view((state) => state.checkInSourceRemoved(source))) {
            leave(result, "schedulesRemoved", checkIn.name);
            continue;
          }
          const payload = { botId, ...checkIn, target: "new-task", source };
          folder.confirm();
          const created = commit("checkin.create", `schedule:${hash(source)}`, payload);
          if (created.receipt.status === "refused") leave(result, "schedulesRefused", checkIn.name);
          else if (created.events.length > 0) add(result.came, "schedules");
        }
      };

      const copyBot = async (
        bot: OpenClawBot,
        source: string,
        result: ImportedBot,
        schedules: ReturnType<typeof schedulesOf>,
        product: Product,
      ) => {
        const holder = () => record.view((state) => state.botOfSource(source));
        let botId = holder();
        // Brought over before by a newer build, on an agent this one doesn't offer: nothing more is
        // written for it, not its files, skills, schedules or chats.
        const offered = (id: string) => record.view((state) => isOffered(state.bot(id)?.agent));
        const gone = (code: string) => leave(result, code, bot.name);
        if (botId !== undefined && !offered(botId)) return gone("botNotOffered");
        // A bot still being removed or put back is waited for: one that left has freed its source.
        if (botId !== undefined && (await settled(botId))?.status !== "ready") botId = holder();
        if (botId === undefined) {
          const made = commit("import.bot", importBotKey(source), {
            source,
            name: nameOf(bot),
            label: labelOf(bot.theme),
            product,
            agent: typeof agent === "string" ? agent : agent[source],
            ...(here.has(source) && { wasHere: true }),
            picture:
              (await pictureOf(bot, result)) ??
              (Object.hasOwn(listed, source) ? { bytes: listed[source] } : null),
          });
          botId = made.receipt.made[0];
          if (botId === undefined) {
            result.refused = made.receipt.error ?? "";
            return gone("botsRefused");
          }
          // Made by this run, so its Undo removes it; a bot found here is left out of that.
          if (made.events.some((event) => event.kind === "import.bot")) result.made = true;
        }
        await settled(botId);
        // Given even when it is not ready, so a bot this run made can still be undone.
        result.botId = botId;
        checkStop();
        // The folder at its path is looked at as it is now. Each write after is done in that one or
        // not at all, and it is confirmed before each routine, chat and page is recorded.
        await recheckFolder(record, botsRoot, botId, new AbortController().signal);
        const row = record.view((state) => state.bot(botId as string));
        if (!isStillHere(row)) return gone(`bot${upper(row?.status ?? "removed")}`);
        // Checked again as it is now, after the waits: nothing is copied into such a bot.
        if (!offered(botId)) return gone("botNotOffered");
        const folder = holdFolder(record, botsRoot, botId);
        folder.confirm();
        await copyFiles(bot, botId, result, folder);
        const skillsFinished = await copySkills(bot, botId, result, folder);
        copySchedules(schedules.made, botId, result, folder);
        // With no chat to stop at, the bot would count as finished without its skills.
        if (!skillsFinished) throw new Stopped();
        // An OpenClaw bot's main chat has the key OpenClaw stores "main" under; Hermes has none.
        const mainKey = product === "openclaw" ? storeKey(bot.id, "main") : undefined;
        const isMain = (chat: OpenClawChat) =>
          mainKey !== undefined && storeKey(bot.id, chat.key) === mainKey;
        // Its main chat first: the bot's main task is there to write in from the first turn given.
        const chats = bot.chats.toSorted((a, b) => Number(isMain(b)) - Number(isMain(a)));
        for (const chat of chats) {
          checkStop();
          // Deleted since the last chat: nothing more is written for it.
          const there = await settled(botId);
          if (!isStillHere(there)) return gone(`bot${upper(there?.status ?? "removed")}`);
          const main = isMain(chat);
          const { came } = result;
          const { chats: before, messages, workItems } = came;
          const from = chatSource(source, chat);
          const read = chat.messages();
          try {
            await copyChat(chat, read, from, botId, result, product, main, folder);
          } catch (error) {
            if (!(error instanceof StepIdTaken)) throw error;
            // It is named, and the others go on. The next import tries it again.
            leave(result, "chatsFailed", chatName(chat));
            // One that nothing came of isn't counted as brought over.
            if (came.messages === messages && came.workItems === workItems) {
              delete came.chats;
              add(came, "chats", before ?? 0);
            }
            // Kept now: a restart right after has nothing else to know it by.
            report(true);
          } finally {
            // Its file is closed before the next chat's is opened. An error of that hides none.
            await read.return(undefined).catch(() => {});
          }
          progress.chats.done += 1;
          report();
          // Everything else of the engine gets a turn between two chats, a Stop among it. Never
          // inside one, so nobody writes in a chat, and no run starts there, before it is whole.
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
      };

      // Work queued for an import that is no longer the running one (a restart stopped it) does nothing.
      const row = record.view((state) => state.runningImport());
      if (row?.id !== importId) return undefined;
      if (row.stopRequested) return end("stopped");
      const found = lookup(importFrom, effect.payload, keepOut);
      if (found === undefined || "refused" in found) return end("failed", "homeNotFound");
      let home: OpenClawHome;
      try {
        home = readHome(found, importFrom);
      } catch {
        return end("failed", "homeUnreadable");
      }
      homeDir = home.dir;
      routineWarning = home.routineWarning;
      // Once for the run, so its own bots change none.
      const sources = sourcesIn(record, found, home, importFrom);
      const bots = home.bots.filter((bot) => chosen.has(sources.bots.get(bot.id) as string));
      progress.bots.total = bots.length;
      progress.chats.total = bots.reduce((total, bot) => total + bot.chats.length, 0);
      try {
        for (const bot of bots) {
          checkStop();
          const source = sources.bots.get(bot.id) as string;
          const result: ImportedBot = { source, botId: null, came: {}, left: {} };
          results.push(result);
          const schedules = schedulesOf(sources, home, bot, now());
          try {
            await copyBot(bot, source, result, schedules, found.product);
          } catch (error) {
            if (error instanceof FolderInDoubt) {
              // It keeps what came before that; `bot…` says that nothing did.
              const some = error.written || result.made || Object.keys(result.came).length > 0;
              leave(result, `${some ? "folder" : "bot"}${upper(error.why)}`, bot.name);
            } else {
              // A bot that cannot be made or written is counted, and the import goes on.
              if (!(error instanceof BotError)) throw error;
              leave(result, "botsFailed", bot.name);
            }
          } finally {
            // What the reader left behind, once its chats have been read: what `summarize` counts.
            const owner = (agent: string | undefined) => (agent ?? home.defaultBot) === bot.id;
            const read = [
              ...home.skipped.filter((entry) => owner(entry.bot)),
              ...bot.chats.flatMap((chat) => chat.skipped),
            ];
            for (const entry of read)
              if (entry.left) leave(result, entry.left, inHome(entry.where), entry.count ?? 1);
            for (const { code, where } of schedules.left) leave(result, code, where);
          }
          progress.bots.done += 1;
          commit("import.land", `land:${hash(source)}`, { importId, bot: result });
          report();
        }
      } catch (error) {
        if (error instanceof Stopped) return end("stopped");
        // The engine closing: the next start marks the import stopped.
        if (error instanceof EngineClosingError) throw error;
        return end("failed", "interrupted");
      }
      return end("done");
    },
  };
}
