// Bringing bots over from another product's home on this computer: the homes found, what one
// holds, and the effect that copies the chosen bots in. Only what the import package's readers
// return is read, and nothing is ever written into the other product's home.
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, readdirSync, rmdirSync, constants, type BigIntStats } from "node:fs";
import { lstat, open, type FileHandle } from "node:fs/promises";
import { basename, join, relative, sep } from "node:path";
import { cleanText } from "@clawtrate/agents";
import {
  chosenHomeKind,
  findHermesHomes,
  findInside,
  findOpenClawHomes,
  isDir,
  isFile,
  readHermesHome,
  readOpenClawHome,
  stillLeads,
  storeKey,
  summarize,
  whyCantReadHermesHome,
  whyCantReadOpenClawHome,
  WHY,
  type OpenClawBot,
  type OpenClawChat,
  type OpenClawHome,
  type OpenClawMessage,
  type OpenClawSchedule,
  type OpenClawSkill,
  type RootSeen,
  type UnreadableHome,
} from "@clawtrate/import";
import { checkLabel, checkPicture, PICTURE_MAX_BYTES } from "../bots/bot.ts";
import { BotError, codeOf, confirmFolders, hashText, walk } from "../bots/files.ts";
import {
  addSkillFile,
  BOT_FILE_MAX_BYTES,
  readBotFileBytes,
  SKILL_MAX_BYTES,
  writeBotFile,
} from "../bots/index.ts";
import type { BotRow } from "../bots/record.ts";
import { CHECKIN_TEXT_MAX_BYTES, nameFrom } from "../checkins/commands.ts";
import { MIN_EVERY_MS, parseSchedule, type Schedule } from "../checkins/schedule.ts";
import { titleFrom } from "../tasks/commands.ts";
import type { DirectRequest } from "../bots/work.ts";
import type { EngineRecord } from "../record.ts";
import { isOffered, MODEL_TEXT_MAX_CHARS } from "../wire/frames.ts";
import type { CommitResult, Decider, Payload } from "../types.ts";
import {
  EngineClosingError,
  REPORT_ID_PREFIX,
  type EffectHandler,
  type EffectReport,
} from "../worker.ts";
import {
  CHOSEN_LINK,
  CHOSEN_MISSING,
  CHOSEN_REFUSED,
  isChosenPath,
  newEntries,
  type Carry,
  type ChatEntry,
  type Counts,
  type ImportedBot,
  type ImportProgress,
  type LeftItem,
  type Product,
} from "./record.ts";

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
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** A file named like a store of secrets: never copied out of a skill. */
const SECRET_FILE =
  /^(\.env(\..*)?|\.netrc|\.npmrc|\.pypirc|auth\.json|credentials(\..*)?|id_(rsa|dsa|ecdsa|ed25519)(\..*)?|.*\.(pem|key|p12|pfx)|.*token.*\.json)$/i;

interface FoundHome {
  id: string;
  product: Product;
  dir: string;
  /** The Hermes profile `HERMES_HOME` names. */
  profile?: string;
  /** In a folder the person chose, not where the engine looks. */
  chosen?: true;
}

const hash = (text: string): string => createHash("sha256").update(text).digest("hex");
const idOf = (product: Product, dir: string) => `${product}-${hash(dir).slice(0, 16)}`;

/** `env` as the product reads it: on Windows, a variable's name in any letter case is the same one. */
const envOf = (env: ImportFrom["env"]): Record<string, string | undefined> =>
  process.platform === "win32"
    ? Object.fromEntries(Object.entries(env).map(([name, value]) => [name.toUpperCase(), value]))
    : { ...env };

function findHomes(from: ImportFrom): FoundHome[] {
  const env = envOf(from.env);
  return [
    ...findOpenClawHomes({ home: from.home, env }).map(({ dir }) => ({
      id: idOf("openclaw", dir),
      product: "openclaw" as const,
      dir,
    })),
    ...findHermesHomes({ home: from.home, env, platform: process.platform }).map(
      ({ dir, profile }) => ({
        id: idOf("hermes", dir),
        product: "hermes" as const,
        dir,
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
  return { id: idOf(kind, dir), product: kind, dir, chosen: true };
}

/**
 * The home read for a preview or an import. A chat archive is checked against its hash only when
 * its chat is read, so a preview reads no archive.
 */
function readHome(found: FoundHome, from: ImportFrom): OpenClawHome {
  if (found.product === "openclaw") {
    // The environment's workspace is the running OpenClaw's: a chosen home, such as a backup,
    // keeps its own `workspace`.
    const workspaceDir = found.chosen ? undefined : envOf(from.env).OPENCLAW_WORKSPACE_DIR;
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

const botSource = (product: Product, home: OpenClawHome, bot: OpenClawBot): string =>
  `${product}:${home.id}:${bot.id}`;

/**
 * Bind the choice returned by the preview to this bot's folders. Keep botSource for the
 * record so a fresh preview can still find a bot and its chats after a folder moves.
 */
function previewSource(product: Product, home: OpenClawHome, bot: OpenClawBot): string {
  const roots = bot.copyRoots;
  const folders = [
    home.roots[home.dir],
    roots?.workspace?.seen,
    roots?.agent?.seen,
    roots?.defaultAgent?.seen,
    roots?.homeSkills?.seen,
  ].map((seen) => seen && [seen.real, seen.id]);
  const skills = bot.skills.map((skill) => [skill.dir, skill.dirId]);
  // A database is the same one while its file is, whatever its chats now: it can gain chats, or be
  // busy while it is read. A chat file comes only with its chat.
  const files = bot.chats.filter((chat) => chat.from === "file").map((chat) => chat.sourceFile);
  const stores = [...bot.chatStores, ...files].map(({ path, id }) => [path, id]);
  const identity = hash(JSON.stringify([folders, skills, stores])).slice(0, 16);
  return `${product}:${identity}:${bot.id}`;
}

const chatSource = (bot: string, chat: OpenClawChat): string => `${bot}:${chat.key}`;
const messageSource = (message: OpenClawMessage): string =>
  `${message.source.session ?? ""}:${message.source.seq ?? ""}`;

/** The name a skill gets under the bot's `skills/`, or undefined when it has none that fits. */
const skillName = (skill: OpenClawBot["skills"][number]): string | undefined =>
  [skill.name, basename(skill.dir)].find((name) => SEGMENT.test(name));

/** Case rules can differ even between two folders on one volume. Probe the actual destination. */
function skillsIgnoreCase(folder: string): boolean {
  const name = `.case-${randomUUID()}`;
  const folders = walk(folder, ["skills", name], true);
  if (!folders) return true;
  try {
    return (
      lstatSync(join(folder, "skills", name.toUpperCase()), { throwIfNoEntry: false }) !== undefined
    );
  } finally {
    confirmFolders(folders);
    rmdirSync(join(folder, "skills", name));
  }
}

/** Check the entire selection before writing even the first file of either skill. */
function conflictingSkills(folder: string, skills: OpenClawSkill[]): Set<string> {
  const names = skills.map(skillName).filter((name) => name !== undefined);
  // Two skills given one name, as a folder's name when one's own doesn't fit: neither comes over,
  // whatever the destination's case rules.
  const conflicts = new Set(names.filter((name, at) => names.indexOf(name) !== at));
  if (names.length === 0) return conflicts;
  try {
    const folders = walk(folder, ["skills"], false);
    const existing = folders ? readdirSync(join(folder, "skills")) : [];
    if (folders) confirmFolders(folders);
    const groups = Map.groupBy([...names, ...existing], (name) => name.toLowerCase());
    let ignoreCase: boolean | undefined;
    for (const group of groups.values()) {
      if (new Set(group).size < 2) continue;
      ignoreCase ??= skillsIgnoreCase(folder);
      if (ignoreCase) for (const name of group) conflicts.add(name);
    }
    return conflicts;
  } catch {
    // A destination whose names can't be checked isn't safe to merge into.
    return new Set(names);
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

/** A schedule kept by its home and job, whichever bot runs it. */
const scheduleSource = (product: Product, home: OpenClawHome, schedule: OpenClawSchedule): string =>
  `${product}:${home.id}:schedule:${schedule.source.agent ?? ""}:${schedule.source.job ?? ""}`;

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
  product: Product,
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
    else made.push({ source: scheduleSource(product, home, schedule), checkIn });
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
      const counts = summarize(home).each;
      const start = after as number;
      const now = Date.now();
      const page = home.bots.slice(start, start + PREVIEW_PAGE);
      const bots = page.map((bot) => {
        const source = botSource(found.product, home, bot);
        const {
          files,
          skills,
          chats,
          left: read,
        } = counts.find((each) => each.id === bot.id) as (typeof counts)[number];
        // What an import makes of the schedules: check-ins, and the reasons the rest stay.
        const schedules = schedulesOf(found.product, home, bot, now);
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
              files: bot.files.filter((file) => copied[file.name] !== file.sha256).length,
              skills: bot.skills.filter(
                (skill) => copied[`skills/${skillName(skill)}`] === undefined,
              ).length,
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
        return {
          source: previewSource(found.product, home, bot),
          name: bot.name,
          ...(model === undefined ? {} : { model }),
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
      const next = start + PREVIEW_PAGE < home.bots.length ? start + PREVIEW_PAGE : null;
      return { value: { product: found.product, name: basename(found.dir), bots, next } };
    },

    "import.result"(payload) {
      const { importId } = payload;
      const row =
        typeof importId === "string"
          ? record.view((state) => state.importRow(importId))
          : undefined;
      if (row === undefined) return { refused: "No such import." };
      const { id, product, status, failure, startedAt, endedAt, progress, bots } = row;
      return { value: { id, product, status, failure, startedAt, endedAt, progress, bots } };
    },
  };
}

/** At start, before the worker: an import a process that ended left running is marked stopped. */
export function checkImports(options: { record: EngineRecord; at?: number }): void {
  const { record, at = Date.now() } = options;
  record.commit({ id: `imports-check:${randomUUID()}`, kind: "import.check", payload: {}, at });
}

type Read = Uint8Array | "missing" | "too-large" | "unreadable" | "not-plain";

/** Home skills must still belong to the same home as well as the same skills folder. */
type CopyRoot = { path: string; seen: RootSeen; home?: OpenClawHome };

/**
 * Check the source this bot saw, then walk the path without following links. For home skills the
 * walk starts at the home, so a link put in place of its skills folder is still refused.
 */
function again(root: CopyRoot | undefined, path: string) {
  if (!root) return { why: WHY.outside };
  const { home } = root;
  if (home) {
    if (!stillLeads(home.dir, home.roots[home.dir])) return { why: WHY.outside };
    const folder = findInside(home.dir, relative(home.dir, root.path));
    if (!isDir(folder)) return { why: "why" in folder ? folder.why : WHY.notFile };
  }
  if (!stillLeads(root.path, root.seen)) return { why: WHY.outside };
  return findInside(root.path, relative(root.path, path), root.seen);
}

/** What `readSource` makes of an entry `again` found that is not a plain file. */
function refused(found: ReturnType<typeof again>): Exclude<Read, Uint8Array> {
  const why = "why" in found ? found.why : WHY.notFile;
  return why === WHY.missing ? "missing" : why === WHY.outside ? "unreadable" : "not-plain";
}

/**
 * Every file the import copies is read here: found again below `root` (`again`), opened without
 * following a link, refused unless the open descriptor is a plain file with one name and at most
 * `max` bytes, and streamed from it once the root and each part below it are looked at again and
 * end at the file open, by its volume and file id: the open follows a link put in place of the
 * root, or of a folder above or below it, since the first look. Windows has no O_NOFOLLOW and its
 * open follows a link, so there the file opened must also be the one `lstat` found at the path
 * just before, not a link.
 */
async function readSource(root: CopyRoot | undefined, path: string, max: number): Promise<Read> {
  let handle: FileHandle;
  let found: BigIntStats | undefined;
  try {
    const placed = again(root, path);
    if (!isFile(placed)) return refused(placed);
    if (constants.O_NOFOLLOW === undefined) {
      found = await lstat(path, { bigint: true });
      if (found.isSymbolicLink()) return "not-plain";
      // A volume that gives no file id can't show that the file opened is this one.
      if (found.ino === 0n) return "unreadable";
    }
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const code = codeOf(error);
    return code === "ENOENT" ? "missing" : code === "ELOOP" ? "not-plain" : "unreadable";
  }
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n) return "not-plain";
    if (found !== undefined && (stat.ino !== found.ino || stat.dev !== found.dev))
      return "not-plain";
    // A link put in place of the root, or of a folder above or below it, after the first look led
    // the open elsewhere.
    const now = again(root, path);
    if (!isFile(now)) return refused(now);
    const at = lstatSync(now.path, { bigint: true });
    if (at.ino !== stat.ino || at.dev !== stat.dev) return "not-plain";
    if (stat.size > BigInt(max)) return "too-large";
    const parts: Buffer[] = [];
    let size = 0;
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      size += (chunk as Buffer).length;
      if (size > max) return "too-large";
      parts.push(chunk as Buffer);
    }
    return Buffer.concat(parts);
  } catch {
    return "unreadable";
  } finally {
    await handle.close();
  }
}

/** The reason code for a file of `what` that `read` refused. */
const notRead = (what: string, read: Exclude<Read, Uint8Array>): string =>
  read === "missing" || read === "unreadable" ? `${what}Vanished` : `${what}${upper(read)}`;

/** The folder the reader found `skill` in and took as given (`again`). */
function skillRoot(
  home: OpenClawHome,
  bot: OpenClawBot,
  skill: OpenClawSkill,
): CopyRoot | undefined {
  const roots = bot.copyRoots;
  const root =
    skill.from === "agent"
      ? roots?.agent
      : skill.from === "home"
        ? roots?.homeSkills
        : roots?.workspace;
  if (!root) return undefined;
  return {
    ...root,
    seen: { ...root.seen, child: { path: skill.dir, id: skill.dirId } },
    ...(skill.from === "home" ? { home } : {}),
  };
}

/**
 * The volume and file id of the folder at `path` inside `root`, found again there (`again`);
 * throws when it is not a folder there now.
 */
function folderId(root: CopyRoot | undefined, path: string): string {
  const found = again(root, path);
  if (!isDir(found)) throw new Error(`${path} is not a folder there`);
  const stat = lstatSync(found.path, { bigint: true });
  if (!stat.isDirectory() || found.fileId !== `${stat.dev}:${stat.ino}`)
    throw new Error(`${path} is not the folder found there`);
  return found.fileId;
}

/**
 * A skill folder's plain files, by their parts under the folder; what is not copied is counted.
 * Each folder is found again below `root` before it is listed and after (`again`), and must be the
 * same folder by its volume and file id both times: a link put in place of `root`, or of a folder
 * below it, lists another folder. Throws when it is not, or not a folder there. What each entry is,
 * and its size, are taken from it found again below `root` too, never from the listing.
 */
function skillFiles(
  root: CopyRoot | undefined,
  dir: string,
  leave: (code: string, where: string) => void,
): { parts: string[]; path: string; size: number }[] {
  const files: { parts: string[]; path: string; size: number }[] = [];
  const visit = (parts: string[]) => {
    const folder = join(dir, ...parts);
    const before = folderId(root, folder);
    const names = readdirSync(folder);
    if (folderId(root, folder) !== before) throw new Error(`${folder} changed while listed`);
    for (const name of names) {
      const path = join(folder, name);
      if (SECRET_FILE.test(name)) {
        leave("skillSecretFiles", path);
        continue;
      }
      const found = again(root, path);
      // Gone since the listing: as if it had been listed after.
      if ("why" in found && found.why === WHY.missing) continue;
      if ("why" in found && found.why !== WHY.link) throw new Error(`${path} is ${found.why}`);
      if ("why" in found) leave("skillLinks", path);
      else if (!SEGMENT.test(name)) leave("skillOtherFiles", path);
      else if (found.stat.isDirectory()) visit([...parts, name]);
      else if (found.stat.isFile()) {
        files.push({ parts: [...parts, name], path, size: Number(found.stat.size) });
      } else leave("skillOtherFiles", path);
    }
  };
  visit([]);
  return files;
}

/** A reader's message as what it brings to a task; pictures and files in it are left. */
function entriesOf(
  message: OpenClawMessage,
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
    entries.push({ type: "message", source, role, text: message.text, at });
  }
  message.toolCalls.forEach((call, index) => {
    const title = cut(call.name || "Tool", TITLE_MAX_CHARS);
    entries.push({ type: "call", id: call.id || `${source}#${index}`, title, at });
  });
  return entries;
}

/** Thrown at a safe point once a stop has been asked for. */
class Stopped extends Error {}

/** The worker's handler for `import.run`. */
export function importEffectHandlers(options: {
  record: EngineRecord;
  botsRoot: string;
  importFrom: ImportFrom;
  /** The engine's own home, as `importReaders` takes it. */
  engineHome: string;
  now?: () => number;
}): Record<string, EffectHandler> {
  const { record, botsRoot, importFrom, engineHome, now = Date.now } = options;
  const keepOut = [engineHome, botsRoot];

  return {
    async "import.run"(effect): Promise<EffectReport | undefined> {
      const { importId, agent } = effect.payload as {
        importId: string;
        agent: string | Record<string, string>;
      };
      const chosen = new Set(effect.payload.bots as string[]);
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
          id: `${REPORT_ID_PREFIX}import:${importId}:${key}`,
          kind,
          payload,
          at: now(),
        });
      const counted = () => ({ importId, progress, bots: results });
      const report = (): void => {
        if (now() - reported < PROGRESS_EVERY_MS) return;
        reported = now();
        commit("import.progress", `progress:${++commits}`, counted());
      };
      const checkStop = (): void => {
        if (record.view((state) => state.importRow(importId)?.stopRequested)) throw new Stopped();
      };
      const end = (status: string, failure?: string): EffectReport => ({
        kind: "import.end",
        payload: { ...counted(), status, ...(failure === undefined ? {} : { failure }) },
      });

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
        const read = await readSource(bot.copyRoots?.workspace, path, PICTURE_MAX_BYTES);
        if (typeof read === "string")
          return (leave(result, `picture${upper(read)}`, inHome(path)), null);
        try {
          checkPicture({ bytes: read });
        } catch {
          return (leave(result, "pictureNotImage", inHome(path)), null);
        }
        return { bytes: Buffer.from(read).toString("base64") };
      };

      /** The bot's files, under this project's names: new ones copied, untouched ones updated. */
      const copyFiles = async (bot: OpenClawBot, botId: string, result: ImportedBot) => {
        const { came } = result;
        const copied = record.view((state) => state.importedFiles(botId));
        const hashes: Record<string, string> = {};
        for (const file of bot.files) {
          const left = (code: string) => leave(result, code, inHome(file.path));
          if (file.size > BOT_FILE_MAX_BYTES) {
            left("filesTooLarge");
            continue;
          }
          let here: { bytes: Uint8Array | null; hash: string | null };
          try {
            here = readBotFileBytes(botsRoot, botId, file.name);
          } catch (error) {
            left(error instanceof BotError && error.code === "invalid" ? "fileNames" : "filesKept");
            continue;
          }
          const before = copied[file.name];
          // Bytes against bytes: the file here, as copied, and in the source.
          const bytesHere = here.bytes === null ? null : hashText(here.bytes);
          if (bytesHere === file.sha256) {
            if (before !== file.sha256) hashes[file.name] = file.sha256;
            continue;
          }
          // Untouched: the empty file a new bot starts with, or the file as it was copied.
          const untouched =
            before === undefined ? (here.bytes?.length ?? 0) === 0 : bytesHere === before;
          if (!untouched) {
            left("filesKept");
            continue;
          }
          const read = await readSource(bot.copyRoots?.workspace, file.path, BOT_FILE_MAX_BYTES);
          if (typeof read === "string") {
            left(notRead("files", read));
            continue;
          }
          try {
            writeBotFile(botsRoot, botId, file.name, read, here.hash);
          } catch (error) {
            left(
              error instanceof BotError && error.code === "changed"
                ? "filesKept"
                : "filesUnwritten",
            );
            continue;
          }
          hashes[file.name] = hashText(read);
          add(came, before === undefined ? "files" : "filesUpdated");
        }
        if (Object.keys(hashes).length > 0) {
          commit("import.files", `files:${botId}:${hash(JSON.stringify(hashes))}`, {
            botId,
            files: hashes,
          });
        }
      };

      /** Each skill not brought over before, copied whole: plain files only. */
      const copySkills = async (
        home: OpenClawHome,
        bot: OpenClawBot,
        botId: string,
        result: ImportedBot,
      ) => {
        const { came } = result;
        const copied = record.view((state) => state.importedFiles(botId));
        const added: Record<string, string> = {};
        const left = (code: string, path: string) => leave(result, code, inHome(path));
        const conflicts = conflictingSkills(join(botsRoot, botId), bot.skills);
        for (const skill of bot.skills) {
          const name = skillName(skill);
          if (name !== undefined && copied[`skills/${name}`] !== undefined) continue;
          if (name === undefined || conflicts.has(name)) {
            left("skillNames", skill.dir);
            continue;
          }
          const root = skillRoot(home, bot, skill);
          let files: ReturnType<typeof skillFiles>;
          try {
            files = skillFiles(root, skill.dir, left);
          } catch {
            left("skillsUnreadable", skill.dir);
            continue;
          }
          if (files.reduce((total, file) => total + file.size, 0) > SKILL_MAX_BYTES) {
            left("skillsTooLarge", skill.dir);
            continue;
          }
          let whole = true;
          for (const file of files) {
            const read = await readSource(root, file.path, SKILL_MAX_BYTES);
            if (typeof read === "string") {
              left(notRead("skillFiles", read), file.path);
              whole = false;
              continue;
            }
            try {
              addSkillFile(botsRoot, botId, ["skills", name, ...file.parts], read);
            } catch (error) {
              if (!(error instanceof BotError)) throw error;
              left("skillFilesUnwritten", file.path);
              whole = false;
            }
          }
          // A skill with a file not written is not recorded, so the next import tries it again.
          if (!whole) {
            left("skillsIncomplete", skill.dir);
            continue;
          }
          added[`skills/${name}`] = "skill";
          add(came, "skills");
        }
        if (Object.keys(added).length > 0) {
          commit("import.files", `skills:${botId}:${hash(JSON.stringify(added))}`, {
            botId,
            files: added,
          });
        }
      };

      /**
       * One chat as a finished task, or the bot's main chat in its main task: its messages written
       * a page at a time, as the reader gives them. In a task the person talks in, what this import
       * added is closed by a line.
       */
      const copyChat = async (
        chat: OpenClawChat,
        source: string,
        botId: string,
        result: ImportedBot,
        product: Product,
        main: boolean,
      ) => {
        const { came } = result;
        // A chat is named by its title, else by the key it is kept under.
        const named = chat.title?.trim() || chat.key;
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
        // Entries before any message of the chat belong to the task's first turn.
        const firstTurn = record.view((state) => state.firstTurn(taskId));
        let carry: Carry = firstTurn === undefined ? {} : { known: firstTurn };
        let page: ChatEntry[] = [];
        let first = "";
        let bytes = 0;
        /** Writes the page; `ends`, for the last page of a main chat read to its end, its line. */
        const flush = (ends?: Payload) => {
          const entries = page;
          page = [];
          bytes = 0;
          // A page the task already has is not written again.
          const { placed, end } = record.view((state) => newEntries(state, taskId, entries, carry));
          if (placed.length === 0) {
            carry = end;
            if (ends !== undefined) commit("import.line", `line:${taskId}`, { taskId, ...ends });
            return;
          }
          const written = commit("import.messages", hash(`${source}\n${first}`), {
            taskId,
            entries,
            carry,
            ...(ends === undefined ? {} : { line: ends }),
          });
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
        // A chat whose read fails part way is cut short: what was read is kept, and no closing line
        // is written. The next import finds the same task by the chat's source, reads the chat
        // again from its start, and `newEntries` leaves out each message the task already has.
        const messages = chat.messages()[Symbol.asyncIterator]();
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
          if (next.done) break;
          const entries = entriesOf(next.value, (code, by) => leave(result, code, named, by));
          if (entries.length === 0) continue;
          if (page.length === 0) first = messageSource(next.value);
          page.push(...entries);
          bytes += entries.reduce(
            (total, entry) => total + ("text" in entry ? entry.text.length : 0),
            0,
          );
          if (page.length >= CHAT_BATCH_MESSAGES || bytes >= CHAT_BATCH_BYTES) flush();
        }
        // In a task a person talks in, a chat read to its end closes with a line.
        const live = !record.view((state) => state.isImportedTask(taskId));
        flush(whole && live ? { importId, product } : undefined);
      };

      /** Each schedule that comes over, as a check-in of the bot, off until the person turns it on. */
      const copySchedules = (
        made: ReturnType<typeof schedulesOf>["made"],
        botId: string,
        result: ImportedBot,
      ) => {
        for (const { source, checkIn } of made) {
          if (record.view((state) => state.checkInSourceRemoved(source))) {
            leave(result, "schedulesRemoved", checkIn.name);
            continue;
          }
          const payload = { botId, ...checkIn, target: "new-task", source };
          const created = commit("checkin.create", `schedule:${hash(source)}`, payload);
          if (created.receipt.status === "refused") leave(result, "schedulesRefused", checkIn.name);
          else if (created.events.length > 0) add(result.came, "schedules");
        }
      };

      const copyBot = async (
        home: OpenClawHome,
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
          const made = commit("import.bot", `bot:${hash(source)}`, {
            source,
            name: cut(bot.name.trim(), TITLE_MAX_CHARS) || bot.id,
            label: labelOf(bot.theme),
            agent: typeof agent === "string" ? agent : agent[result.source],
            picture:
              (await pictureOf(bot, result)) ??
              (Object.hasOwn(listed, result.source) ? { bytes: listed[result.source] } : null),
          });
          botId = made.receipt.made[0];
          if (botId === undefined) return gone("botsRefused");
          // Made by this run, so its Undo removes it; a bot found here is left out of that.
          if (made.events.some((event) => event.kind === "import.bot")) result.made = true;
        }
        const row = await settled(botId);
        // Given even when it is not ready, so a bot this run made can still be undone.
        result.botId = botId;
        if (row?.status !== "ready") return gone(`bot${upper(row?.status ?? "missing")}`);
        // Checked again as it is now, after the waits: nothing is copied into such a bot.
        if (!offered(botId)) return gone("botNotOffered");
        await copyFiles(bot, botId, result);
        await copySkills(home, bot, botId, result);
        copySchedules(schedules.made, botId, result);
        // An OpenClaw bot's main chat has the key OpenClaw stores "main" under; Hermes has none.
        const mainKey = product === "openclaw" ? storeKey(bot.id, "main") : undefined;
        for (const chat of bot.chats) {
          checkStop();
          const main = mainKey !== undefined && storeKey(bot.id, chat.key) === mainKey;
          await copyChat(chat, chatSource(source, chat), botId, result, product, main);
          progress.chats.done += 1;
          report();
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
      const bots = home.bots
        .map((bot) => ({ bot, selection: previewSource(found.product, home, bot) }))
        .filter(({ selection }) => chosen.has(selection));
      // Refuse the whole selection before creating anything, even if other bots still match.
      if (bots.length !== chosen.size) return end("failed", "homeNotFound");
      progress.bots.total = bots.length;
      progress.chats.total = bots.reduce((total, { bot }) => total + bot.chats.length, 0);
      try {
        for (const { bot, selection } of bots) {
          checkStop();
          const source = botSource(found.product, home, bot);
          const result: ImportedBot = {
            source: selection,
            botId: null,
            came: {},
            left: {},
          };
          results.push(result);
          const schedules = schedulesOf(found.product, home, bot, now());
          try {
            await copyBot(home, bot, source, result, schedules, found.product);
          } catch (error) {
            // A bot that cannot be made or written is counted, and the import goes on.
            if (!(error instanceof BotError)) throw error;
            leave(result, "botsFailed", bot.name);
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
