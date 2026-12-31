// Moving this computer's own bots to the engine it joined as a machine, its home (#2535,
// `docs/design/machines.md` §6.4). The move goes on the machine's own link (`work.ts`), pushed from
// here: this side reads only the bots the person chose and sends them a part at a time, and the
// home lands each part through the import's own commits (`import/record.ts`). A bot keeps working on
// this computer afterwards, in its own folder, on its agent's own sign-in here.
//
// The order keeps both sides whole at every step. The home holds a landing bot with no subscription
// chosen, so it starts nothing, and its routines land off. Only once the home has confirmed every
// part, and the bot here is still as the move read it, does this engine drop the bot: its folder
// goes to where `work` runs the home's bots, less the files the home now keeps, and its row is
// removed with no folder to put back, and kept as dropped until the home confirms it arrived. Then
// the home makes it work on this computer and turns on the routines that were on here, and this
// engine keeps that it did. A move stopped part way is moved again from the start: every part lands
// once, and a drop a stop cut short is finished, after a restart too. One whose bot a person at
// home removed meanwhile ends there.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { checkAskFirst, checkRules } from "@clawtrate/agents";
import { APPS_OFF } from "./apps/on.ts";
import { ANOTHER_COMPUTER, botMovedLine, type CantAskYet } from "./bots/ask-words.ts";
import { BOT_FOLDER } from "./bots/bot.ts";
import { BotError, hashText, isDeviceName, isOwnName, PLAIN_NAME } from "./bots/files.ts";
import {
  BOT_ENGINE_FILES,
  BOT_FILE_MAX_BYTES,
  BOT_OWN_FILES,
  folderIdentity,
  listBotFiles,
  readBotFileBytes,
  readBotPicture,
  writeBotFile,
  type DiskNames,
} from "./bots/index.ts";
import { checkFolder, type CheckedFolder } from "./bots/own-folder.ts";
import { line, MACHINE_SOURCE, WORKING, type BotRow } from "./bots/record.ts";
import { RECEIVED_FOLDER } from "./bots/received.ts";
import {
  addReferenceFile,
  readReferenceFile,
  referenceFiles,
  REFERENCES_FOLDER,
} from "./bots/references.ts";
import { FOLDER_UNCHECKED, recheckFolder } from "./bots/work.ts";
import {
  endRoutineLanding,
  skippedThrough,
  type CheckIn,
  type ListedCheckIn,
} from "./checkins/state.ts";
import { isOfTeam } from "./checkins/team-target.ts";
import { isGoogleReads, markGoogleReadIn, type GoogleRead } from "./connections/google-models.ts";
import { IMPORT_WORK_DECIDERS, newEntries, type Carry, type ChatEntry } from "./import/record.ts";
import { staysAside } from "./library/rows.ts";
import { landedNotes } from "./memory/index.ts";
import { writersLeaving } from "./moved-writer.ts";
import type { EngineRecord } from "./record.ts";
import type { Decider, NewEvent, Payload, Projector } from "./types.ts";
import { compareVersions, VERSION_PATTERN } from "./version.ts";
import { isRunsADay } from "./turns/run-limit.ts";
import { isWeekLimitAsked, weekLimitKept, type KeptWeekLimit } from "./turns/week-limit.ts";
import { AGENT_NAMES, isOffered, PERMISSIONS, type RoutineFile } from "./wire/frames.ts";
import { REPORT_ID_PREFIX } from "./worker.ts";

// These words stay as they are: the home's go on the wire, where a machine of any version matches
// on them. The app is shown them as `moveWords` (`keep-work.ts`) says them, naming each computer.

/** Why a move can't start: this computer has joined no engine, or is leaving it. */
export const MOVE_NOT_JOINED = "This computer hasn't joined an engine to move its bots to.";
/** Why a move can't start: joined, but its link to that engine isn't up now. */
export const MOVE_NOT_LINKED = "This computer isn't connected to the engine it joined.";
/** Why a move stopped: the link ended, or the home didn't answer, part way. */
export const MOVE_LOST =
  "The engine this computer joined stopped answering part way. Move the bots again to finish.";
/** The home's refusal of a part while no person there has allowed this machine to bring bots. */
export const MOVE_NOT_ALLOWED = "The engine this computer joined hasn't allowed it to bring bots.";
/** A bot this engine can't send: not one of its own, ready, on an agent it offers. */
export const NOT_OURS = "That bot isn't one this engine can move.";
/** Until a subscription on a machine is recorded, a machine runs only its agent's own sign-in. */
export const OTHER_SIGN_IN =
  "That bot runs on another sign-in of its agent, and a bot moved to another engine can only run on its agent's own sign-in here.";
/**
 * Its apps' records are in this engine's record alone, and a move would leave them behind. With apps
 * off (`apps/on.ts`) the person can't see or delete one, so it names none.
 */
export const HAS_APPS =
  APPS_OFF === undefined
    ? "Apps can't move with this bot. To move it, delete all its apps for good, including those in chats and those you recently removed."
    : "This bot can't move. It keeps something that this version of Clawtrate doesn't show, and a move would leave that behind.";
/** Its folder is neither here nor where `work` runs it. */
export const FOLDER_GONE = "That bot's folder isn't on this computer.";
/** Its folder couldn't go where `work` runs the home's bots, such as to another disk. */
export const FOLDER_STAYED =
  "That bot's folder couldn't be moved to where it works for that engine.";
/** Why a move stops at once: the home's engine is from before moves. */
export const MOVE_TOO_OLD =
  "The engine this computer joined is too old to take its bots. Update it, then move them again.";
/** Why a bot with a weekly limit stays here: a home from before the limits would drop its limit. */
export const MOVE_NO_WEEK_LIMIT =
  "The engine this computer joined is too old for weekly limits, so that bot's limit can't go along. Update it, or remove the limit, then move the bot again.";
/** The same for a bot that asks before each use of a tool: that home would not ask. */
export const MOVE_NO_ASK_FIRST =
  "The engine this computer joined is too old to ask before each use of a tool, as that bot does. Update it, then move the bot again.";
/** The same for anything else that limits a bot (`MOVED_LIMITS`), and the home's refusal of one it can't take. */
export const MOVE_NO_LIMITS =
  "The engine this computer joined can't take that bot's permissions and rules, so the bot stays here. Update Clawtrate there, then move the bot again.";
/** The home's refusal of a bot whose computer, `name`, doesn't name all of `MOVED_LIMITS`. */
export const updateFirst = (name?: string): string =>
  name === undefined
    ? "Update Clawtrate on the computer that bot is on, then move it again."
    : `Update Clawtrate on ${name}, then move the bot again.`;
/** The home's refusal of one more bot than a person there allowed. */
export const MOVE_TOO_MANY =
  "The engine this computer joined allowed fewer bots than that. Allow more there, then move them again.";
/** The most one allowing takes in all, each part counted by its size as JSON, refused or not. */
export const MOVE_BYTES_MAX = 1024 * 1024 * 1024;
/** The home's refusal of a part past `MOVE_BYTES_MAX`. */
export const MOVE_TOO_LARGE =
  "The engine this computer joined takes at most 1 GB in one move, so the move stopped. If you moved several bots, move fewer at once.";
/** Why a bot stayed here: it changed after the move read it, so the home lacks the change. */
export const MOVE_CHANGED =
  "That bot changed while it moved, so it stayed here. Move it again to finish.";
/** A folder renames only within its disk. */
export const OTHER_DISK =
  "That bot's folder is on another disk than this computer's bots for that engine, so it can't move.";
/** Its own skill waits in its archive, where nothing would put it back once the bot has moved. */
export const skillAside = (name: string): string =>
  `That bot's own skill named ${name} is set aside for a shared one. Turn the shared one off for that bot and send it a message, then move it.`;
/** The same, once nothing keeps it aside: it is back with the bot's next run, or its name is taken. */
export const skillWaits = (name: string): string =>
  `That bot's own skill named ${name} is still in its archive. If the bot has a newer skill named ${name}, rename or remove that one. Then send the bot a message, and move it.`;
export const UNREADABLE = "Some of that bot couldn't be read, so it can't move.";
/** A sentence is at most this long, so the app shows it whole (`MAX_MOVE_REASON_CHARS` in the core). */
const SENTENCE_CHARS = 500;
/** A file's name in a sentence is at most this long, and shorter beside a bot's long name. */
const NAME_IN_WORDS_CHARS = 100;
/** What a sentence of two files has besides their names and the bot's, its computer's among it. */
const WORDS_CHARS = 200;
/**
 * A file's name in a sentence about `bot`, with no character that breaks its line or turns it round.
 * A long one is cut in its middle, so the app shows the sentence to its end.
 */
const inWords = (name: string, bot = ""): string => {
  const shown = name.replace(/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu, "?");
  const room = Math.floor((SENTENCE_CHARS - WORDS_CHARS - 3 * bot.length) / 2);
  const most = Math.min(NAME_IN_WORDS_CHARS, room);
  if (shown.length <= most) return shown;
  return `${shown.slice(0, most - 13)}\u2026${shown.slice(-12)}`.replace(/\p{Cs}/gu, "");
};
export const fileTooLarge = (name: string): string =>
  `That bot's file ${inWords(name)} is larger than 1 MB, so it can't move.`;
/** The home, where a sentence names it part way through: `moveWords` puts its computer there. */
export const HOME = "the engine this computer joined";
/** The home's disk can't hold all its files: `names` are those it takes as another's, side by side. */
export const sameNames = (bot: string, names: readonly string[]): string => {
  const [one, other] = names.slice(0, 2).map((name) => inWords(name, bot));
  const byCapitals = Map.groupBy(names, (name) => name.toLowerCase());
  const which = [...byCapitals.values()].every((alike) => alike.length > 1)
    ? "whose names differ only in capitals"
    : `with names that ${HOME} can't tell apart`;
  return names.length === 2
    ? `${bot} has two files ${which}: ${one} and ${other}. Ask ${bot} to rename one, then move ${bot} again.`
    : `${bot} has files ${which}, such as ${one} and ${other}. Ask ${bot} to rename them, then move ${bot} again.`;
};
/** The home can't hold a file by the name it has: `names` are all such files. */
export const cantHold = (bot: string, names: readonly string[]): string => {
  const [one, other] = names.slice(0, 2).map((name) => inWords(name, bot));
  if (names.length === 1) {
    return `${bot} has a file whose name ${HOME} can't hold: ${one}. Ask ${bot} to rename it, then move ${bot} again.`;
  }
  const more = names.length === 2 ? ` and ${other}` : `, ${other} and ${names.length - 2} more`;
  return `${bot} has files whose names ${HOME} can't hold: ${one}${more}. Ask ${bot} to rename them, then move ${bot} again.`;
};
export const MESSAGE_FILES =
  "That bot's chats have files sent with messages, which can't move yet.";
export const MESSAGE_TOO_LONG = "That bot's chats have a message too long to move.";
export const PICTURE_TOO_LARGE = "That bot's picture is too large to move.";
/** One bot alone is past `MOVE_BYTES_MAX`. */
export const BOT_TOO_LARGE = "That bot has more than 1 GB to move, so it can't move.";
/** The home's line for a part it can't take, whatever the cause. */
export const MOVE_NOT_TAKEN = "The engine this computer joined didn't take that.";
/**
 * The home's refusal of a bot it has already, from when this computer had joined it before, by the
 * name it has there. `alreadyThere` reads that name back.
 */
export const thereAlready = (name: string): string =>
  `The engine this computer joined already has ${name}, so the one here stays here. To move this one instead, delete ${name} there first. Its chats there go with it.`;
const THERE_ALREADY =
  /^The engine this computer joined already has (.+), so the one here stays here\. To move this one instead, delete \1 there first\./su;
export const alreadyThere = (said: string): string | undefined => THERE_ALREADY.exec(said)?.[1];

/**
 * What a bot's chat says here once this computer (`here`) has joined its home (`there`) again,
 * where a move of the bot went before and never ended: one still there counts.
 */
export const countsThereLine = (bot: string, here: unknown, there: unknown): string => {
  const from = typeof here === "string" ? here : "this computer";
  const [to, again, at] =
    typeof there === "string"
      ? [there, there, `on ${there}`]
      : ["another computer", "that one", "there"];
  return (
    `${bot} had started moving to ${to} before ${from} joined ${again} again. ` +
    `If ${bot} is still ${at}, that one counts. ` +
    "This one starts nothing until you choose a subscription for it."
  );
};

/** A move's frame is cut into parts of about this many bytes of entries... */
const PAGE_BYTES = 512 * 1024;
/** ...and one entry is at most this many, which a frame takes whole. */
const ENTRY_BYTES = 2 * 1024 * 1024;
/** An id or a title in an entry: what the home takes. */
const LINE_CHARS = 4096;
/** A picture larger than this, in base64, doesn't fit the bot's part. */
const PICTURE_BASE64_MAX = 1024 * 1024;
/** The most tasks one bot's part may name, entries one part of a chat may hold, and routines on. */
const MAX_TASKS = 10_000;
const MAX_ENTRIES = 20_000;
const MAX_ROUTINES = 1000;

/** Why a dropped bot isn't sent again: this computer left the engine it went to, and joined another. */
export const MOVE_OTHER_JOIN =
  "That bot is already on the computer it moved to, but this computer has left that one. Open Clawtrate there, choose the bot's subscription and turn its routines on.";
export const MOVE_UNKNOWN_JOIN =
  "This computer can't confirm where that bot went. Check the computer it moved to. If the bot is there, choose its subscription and turn its routines on.";
/** A home from before 0.2.190 can't finish the move of a bot dropped before joins were kept. */
export const MOVE_UPDATE_THERE =
  "Update Clawtrate on the computer that bot moved to, then move it again.";

/** A refusal in this file's own words: what the home tells the machine, and the machine its app. */
export class MoveRefused extends Error {}

export class OtherJoin extends MoveRefused {}

/** How a move ends for a bot dropped here that a person at home has removed since. */
export class RemovedThere extends MoveRefused {
  constructor(name: string) {
    super(`${name} was removed on the computer this one joined.`);
  }
}

type Members = Record<string, unknown>;
const isObject = (value: unknown): value is Members =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length <= max;
/** An id the other engine made: a bot's folder name, a task's, a routine's. */
const isKey = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/.test(value);
const isTime = (value: unknown): value is number => Number.isSafeInteger(value);

/** A bot's settings, as they go. */
export interface MovingBot {
  name: string;
  label: string | null;
  picture: Payload | null;
  agent: string;
  model: string | null;
  effort: string | null;
  fast: boolean;
  permissions: string;
  usesProfile: boolean;
  rules: unknown;
  /** The tools it asks about before each use, when it has any (`MOVE_NO_ASK_FIRST`). */
  askFirst?: string[];
  /**
   * No bot may message it, also for one closed only to some: a list names this engine's bots, which
   * mean nothing there.
   */
  closedTo?: "all";
  /** Its runs a day, when it has a limit; an engine from before it has none to set. */
  runsADay?: number;
  /**
   * Its weekly limit, when it has one; `until` for one week only. An engine from before it has none
   * to set, so a bot held to one doesn't go there (`MOVE_NO_WEEK_LIMIT`). It stays set on an agent
   * that can't be held to it.
   */
  weekLimit?: { tokens: number; pause: boolean; until?: number };
  /** It may only look at a Mac it is given (`bots/mac-level.ts`). */
  macViewOnly?: true;
  /**
   * What it has read of a Google account, when anything (`connections/google-models.ts`): it is held
   * to that there too.
   */
  googleRead?: GoogleRead[];
  /** It has files that others may have given it, as they used this engine too (`chat/tables.ts`). */
  othersFiles?: true;
}

/**
 * What limits a bot, all of it landed in the commit that makes the bot. The home's welcome names
 * them, and so does a bot's part, whether the bot has them or not.
 */
export const MOVED_LIMITS = [
  "permissions",
  "rules",
  "askFirst",
  "closedTo",
  "usesProfile",
  "runsADay",
  "weekLimit",
  "macViewOnly",
  "googleRead",
  "othersFiles",
] as const;

/** Whether the bot is limited so: what a new bot has not. A one-week limit that has ended is none. */
const isLimited = (leaving: Leaving, limit: (typeof MOVED_LIMITS)[number]): boolean => {
  if (limit === "weekLimit") return leaving.weekLimited;
  const set = leaving.bot[limit];
  return limit === "usesProfile" ? set === false : set != null && set !== "full";
};

export interface MovingTask {
  from: string;
  title: string;
  createdAt: number;
  main?: true;
  archived?: true;
  /** Others than this engine's owner wrote in it. */
  others?: true;
  /** What was read of a Google account in it, when anything, as the bot's own (`MovingBot`). */
  googleRead?: GoogleRead[];
}

export interface MovingRoutine {
  from: string;
  name: string;
  text: string;
  schedule: unknown;
  skipThrough?: number;
  target: string;
  /**
   * On here: on, or paused only because this engine dropped its bot in an earlier try. Never one of a
   * bot team's chat: the team stays here, so it lands off until a person there turns it on.
   */
  on: boolean;
  /** The task its runs go to, for one whose runs stay in one task. */
  task?: string;
  purpose?: "brief";
  reads?: unknown;
  deliver?: unknown;
  /** As a task's (`MovingTask`). */
  googleRead?: GoogleRead[];
  /** The files it keeps, without their bytes: each is to be chosen again where it arrives. */
  files?: Pick<RoutineFile, "name" | "type" | "size">[];
}

/** One of this engine's bots as a move takes it. */
export interface Leaving {
  /** When it was made here: with its id, which bot it is, as a later bot may take the same id. */
  born: number;
  bot: MovingBot;
  tasks: MovingTask[];
  routines: MovingRoutine[];
  /** Dropped here by an earlier try whose home never confirmed it arrived: nothing more to send. */
  dropped: boolean;
  /** It has a weekly limit, and not one for a week that has ended. */
  weekLimited: boolean;
  /** Some of this engine's bots may not message it, and others may (`Moved.closedToAll`). */
  closedToSome: boolean;
  /** A chat of it holds only replies that must ask before an account is read (`readUnproven`). */
  readUnproven: boolean;
  /** The join it was dropped for, when it was: only that one finishes it. */
  joinKey: string | null;
  /** Its folder here; none once dropped. */
  folder?: string;
  /** All of the bot that goes, which `drop` finds unchanged before it drops the bot. */
  digest: string;
  files(): { name: string; bytes: Uint8Array }[];
  /** The files a person gave it (#3857), as they gave them. */
  references(): { name: string; text: string; addedAt: number; imported?: true }[];
  /** A task's conversation, a part at a time. */
  pages(taskId: string): Iterable<ChatEntry[]>;
}

/** This engine's bots, as a move to the engine its computer joined takes them. */
export interface OwnBots {
  readonly movingBots: Set<string>;
  /**
   * Puts back a bot's folder that an earlier try moved into `parent`, where `work` runs the home's
   * bots, without dropping the bot: a bot is only ever dropped by the try that sent all of it.
   */
  bringBack(botId: string, parent: string, signal?: AbortSignal): void | Promise<void>;
  /**
   * The bot as it goes, or why it can't. `names`: which names of files the home it goes to holds;
   * without it only plain ones, and none that differ only in capitals.
   */
  read(botId: string, names?: DiskNames): Leaving | string;
  /**
   * Ends the bot here once its home holds it, unless it changed since `read` gave `digest`: its
   * folder goes to `to`, where `work` runs it, and it is removed with no folder to put back, kept
   * as left for `joinKey`. Undefined once done, or the refusal; one refused puts the folder back.
   */
  drop(botId: string, to: string, digest: string, joinKey: string): Promise<string | undefined>;
  /** The home may hold some of the bot from now on, for `joinKey`; none, with null. */
  landing(botId: string, joinKey: string | null): void;
  /**
   * This computer has joined a home as `joinKey`: a bot still here that a move took part of to the
   * same home, on an earlier join, starts nothing here until a person chooses a subscription for it.
   */
  joined(joinKey: string, here?: string, there?: string): void;
  /** A retry whose original home is unknown ends without confirming the arrival. */
  finished(botId: string, outcome?: "unverified"): void;
  /** Pending arrivals, limited to those this join could finish when one is given. */
  unconfirmed(joinKey?: string): { id: string; name: string }[];
}

/** One bot's move: its id here and there. */
export interface Moved {
  from: string;
  botId: string;
  /** Closed to some bots here, it takes messages from no bot there, as its home said. */
  closedToAll?: true;
}

/** The entries of a task's conversation as the import writes them, in its order, or why not. */
function entriesOf(record: EngineRecord, taskId: string): ChatEntry[] | string {
  const { messages, turns, items } = record.snapshot(taskId);
  const callsOf = new Map<string, typeof items>();
  for (const item of items) callsOf.set(item.turnId, [...(callsOf.get(item.turnId) ?? []), item]);
  const entries: ChatEntry[] = [];
  const asked = messages.filter((message) => message.role === "person");
  const writers = record.view((state) => writersLeaving(state, taskId, asked));
  for (const message of messages) {
    if (message.files.length > 0) return MESSAGE_FILES;
    const { role, text, createdAt: at } = message;
    // A system line is the engine's own, here as there.
    if ((role !== "person" && role !== "bot") || text.trim() === "") continue;
    const by = writers.get(message.id);
    entries.push({ type: "message", source: message.id, role, text, at, ...(by && { by }) });
    if (role !== "person") continue;
    // The calls of the turns it started go after it: the import puts them in its turn.
    for (const turn of turns.filter((each) => each.messageId === message.id)) {
      for (const item of callsOf.get(turn.id) ?? []) {
        const title = item.title || "Tool";
        entries.push({ type: "call", id: item.id, title, at });
        if (typeof item.detail !== "string" || item.status === "running") continue;
        const failed = item.status === "failed";
        entries.push({ type: "result", id: item.id, title, text: item.detail, failed, at });
      }
    }
  }
  // A branch may hold only replies. No writer travels then, and the source line stays behind.
  const first = entries[0];
  if (first?.type === "message" && !asked.some(({ text }) => text.trim())) {
    const proven = record.view((state) => {
      const owner = state.ownerPerson();
      return owner !== null && state.allFrom(taskId, owner);
    });
    if (!proven) first.readUnproven = true;
  }
  const sizes = entries.map((entry) => Buffer.byteLength(JSON.stringify(entry)));
  return sizes.some((size) => size > ENTRY_BYTES) ? MESSAGE_TOO_LONG : entries;
}

/** Parts of a conversation, each ending before a person's message where it can. */
function* pagesOf(entries: readonly ChatEntry[]): Iterable<ChatEntry[]> {
  let page: ChatEntry[] = [];
  let bytes = 0;
  for (const entry of entries) {
    const size = Buffer.byteLength(JSON.stringify(entry));
    // A part starting with a person's message needs nothing of the part before it.
    const turnStarts = entry.type === "message" && entry.role === "person";
    if (page.length > 0 && (bytes + size > 2 * PAGE_BYTES || (turnStarts && bytes >= PAGE_BYTES))) {
      yield page;
      page = [];
      bytes = 0;
    }
    page.push(entry);
    bytes += size;
  }
  if (page.length > 0) yield page;
}

/** Every item of a paged read here, or undefined when it is refused. */
function allOf<T>(record: EngineRecord, kind: string, payload: Payload, key: string) {
  const read = record.readers()[kind]!;
  const all: T[] = [];
  let after: unknown = null;
  do {
    const answer = read({ ...payload, limit: 100, after });
    if (!("value" in answer)) return undefined;
    const page = answer.value as Members;
    all.push(...(page[key] as T[]));
    after = page.next;
  } while (after !== null);
  return all;
}

const marked = (googleRead: GoogleRead[]) => (googleRead.length > 0 ? { googleRead } : {});

/** The bot's tasks, archived ones too, as they go; undefined when they can't be read. */
function tasksOf(record: EngineRecord, botId: string, at: number): MovingTask[] | undefined {
  type Listed = { id: string; title: string; createdAt: number; isMain?: boolean };
  const archived = allOf<Listed>(record, "tasks.archived", { botId }, "tasks");
  if (archived === undefined) return undefined;
  const open: Listed[] = record.shell(at).tasks.filter((task) => task.botId === botId);
  const moving = ({ id, title, createdAt, isMain }: Listed): MovingTask => ({
    from: id,
    title,
    createdAt,
    ...(isMain === true && { main: true as const }),
    ...(record.view((state) =>
      state.peopleIn(id).some((person) => person !== state.ownerPerson()),
    ) && { others: true as const }),
    ...marked(record.view((state) => state.googleReadIn(id))),
  });
  return [
    ...open.map(moving),
    ...archived.map((task) => ({ ...moving(task), archived: true as const })),
  ];
}

function routineOf(each: CheckIn, googleRead: GoogleRead[], ofTeam: boolean): MovingRoutine {
  const skipThrough = skippedThrough(each);
  return {
    from: each.id,
    name: each.name,
    text: each.text,
    schedule: each.schedule,
    ...(skipThrough !== undefined && { skipThrough }),
    target: each.target,
    on: !ofTeam && (each.enabled || each.pausedReason === "bot-removed"),
    ...(each.taskId !== null && { task: each.taskId }),
    ...(each.purpose === "brief" && {
      purpose: each.purpose,
      reads: each.reads,
      deliver: each.deliver,
    }),
    ...marked(googleRead),
    ...(each.files && { files: each.files.map(({ name, type, size }) => ({ name, type, size })) }),
  };
}

/** The bot's settings as they go, with its picture file as base64 while its folder is here. */
function settingsOf(row: BotRow, botsRoot: string, here: boolean): MovingBot | string {
  let picture: Payload | null = null;
  if (typeof row.picture === "object" && row.picture !== null) picture = { ...row.picture };
  // A folder gone from here went in a try that sent its picture already.
  else if (typeof row.picture === "string" && here) {
    let bytes: Uint8Array | undefined;
    try {
      bytes = readBotPicture(botsRoot, row.id)?.bytes;
    } catch {
      return UNREADABLE;
    }
    const base64 = bytes === undefined ? "" : Buffer.from(bytes).toString("base64");
    if (base64.length > PICTURE_BASE64_MAX) return PICTURE_TOO_LARGE;
    if (base64 !== "") picture = { bytes: base64 };
  }
  return {
    name: row.name,
    label: row.label,
    picture,
    agent: row.agent,
    model: row.model,
    effort: row.effort,
    fast: row.fast,
    permissions: row.permissions,
    usesProfile: row.usesProfile,
    rules: row.rules,
    ...(row.askFirst.length > 0 && { askFirst: row.askFirst }),
    ...(row.closedTo !== null && { closedTo: "all" as const }),
    ...(row.runsADay !== null && { runsADay: row.runsADay }),
    ...(row.weekLimit !== null && {
      weekLimit: {
        tokens: row.weekLimit.tokens,
        pause: row.weekLimit.pause,
        ...(row.weekLimit.until !== null && { until: row.weekLimit.until }),
      },
    }),
    ...(row.macViewOnly && { macViewOnly: true as const }),
  };
}

/**
 * The plain files of a bot's folder that the home has once it has moved: its own files at the top,
 * its memory, and what each of its skills says. A hidden one, or one in a hidden folder, is none.
 */
function ownNames(folder: string): string[] {
  const own: readonly string[] = BOT_OWN_FILES;
  const names: string[] = [];
  const walk = (parts: string[]): void => {
    for (const entry of readdirSync(join(folder, ...parts), { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const path = [...parts, entry.name];
      const [top] = path;
      const depth = parts.length;
      if (entry.isDirectory()) {
        if (top === "memory" || (top === "skills" && depth < 2)) walk(path);
      } else if (!entry.isFile()) continue;
      else if (depth === 0 ? own.includes(entry.name) : isNote(path)) names.push(path.join("/"));
    }
  };
  walk([]);
  return names;
}

/** Whether this file, by its parts below the bot's folder, is one of its memory or tells a skill. */
const isNote = (path: readonly string[]): boolean =>
  path[0] === "memory"
    ? path.at(-1)!.endsWith(".md")
    : path[0] === "skills" && path.length === 3 && path[2] === "SKILL.md";

/**
 * Whether the bot's folder has a file that a person or another bot gave it. A folder for them that
 * can't be looked into counts as having one.
 */
const hasGivenFiles = (folder: string): boolean =>
  [REFERENCES_FOLDER, RECEIVED_FOLDER].some((each) => {
    const at = join(folder, each);
    try {
      return lstatSync(at, { throwIfNoEntry: false }) !== undefined && readdirSync(at).length > 0;
    } catch {
      return true;
    }
  });

/** The longest name of a file or a folder: it is first made under one 42 bytes longer. */
const NAME_BYTES_MAX = 255 - 42;

/**
 * Whether the home can hold the file `name` of a bot's folder. Unless it said it takes every name,
 * none goes there that Windows doesn't hold.
 */
const isHeld = (name: string, { takesNames, takesWindowsNames }: DiskNames): boolean =>
  name
    .split("/")
    .every(
      (part) =>
        isOwnName(part) &&
        (takesNames ||
          (isOwnName(part, "win32") && (takesWindowsNames || PLAIN_NAME.test(part)))) &&
        Buffer.byteLength(part) <= NAME_BYTES_MAX,
    );

/** What a path is found by on the home's disk: two with one key are one there. */
function keyOn({ tellsCaseApart, tellsAccentsApart }: DiskNames, path: string): string {
  const spelled = (text: string) => (tellsAccentsApart ? text : text.normalize("NFD"));
  if (tellsCaseApart) return spelled(path);
  // As a disk folds letters: a sharp s is ss there, and an i without its dot stays apart from i.
  const folded = spelled(path)
    .split("\u0131")
    .map((part) => part.toLowerCase().toUpperCase());
  return spelled(folded.join("\u0131"));
}

/** Those of `names` the home's disk takes as another of them, or as a folder of one, side by side. */
export function namedAlike(names: readonly string[], home: DiskNames): string[] {
  /** For each folder on the way to a file, the first file in it. */
  const folders = new Map<string, string>();
  for (const name of names) {
    for (let at = name.indexOf("/"); at !== -1; at = name.indexOf("/", at + 1)) {
      const key = keyOn(home, name.slice(0, at));
      if (!folders.has(key)) folders.set(key, name);
    }
  }
  return [...Map.groupBy(names, (name) => keyOn(home, name))].flatMap(([key, alike]) => {
    const within = folders.get(key);
    const group = within === undefined ? alike : [...alike, within];
    return group.length > 1 ? group : [];
  });
}

/**
 * Whether a move took part of a bot still here, or deleted here and not yet gone for good, to the
 * home of `joinKey`, on an earlier join.
 */
const movedBefore = (row: BotRow, joinKey: string): boolean =>
  (row.status !== "removed" || row.removedEntry !== null) &&
  !!row.arrivalJoin &&
  row.arrivalJoin !== joinKey &&
  row.arrivalJoin.split("/")[0] === joinKey.split("/")[0];

/** What a home that doesn't say which names it holds can hold for certain. */
const PLAIN_NAMES: DiskNames = {
  takesNames: false,
  tellsCaseApart: false,
  tellsAccentsApart: false,
};

/** This engine's side: what a move reads of a bot, and its drop once the home holds it. */
export function ownBots(options: {
  record: EngineRecord;
  botsRoot: string;
  /** Closes the bot's open sessions before its folder moves. */
  closeBot(botId: string): Promise<void>;
  now?: () => number;
}): OwnBots {
  const { record, botsRoot, closeBot, now = Date.now } = options;

  /** With null for `home`, the names of its files aren't checked again. */
  const look = (botId: string, home: DiskNames | null = PLAIN_NAMES): Leaving | string => {
    const row = record.view((state) => state.bot(botId));
    const dropped = row?.status === "removed" && row.arrivalUnconfirmed;
    if (row?.failure === "missing") return FOLDER_GONE;
    if (row === undefined || !(row.status === "ready" || dropped) || !isOffered(row.agent)) {
      return NOT_OURS;
    }
    if (row.subscription !== row.agent) return OTHER_SIGN_IN;
    if (!dropped && record.view((state) => state.hasApps(botId))) return HAS_APPS;
    if (record.view((state) => state.botTurnRunning(botId))) return WORKING;
    const here = !dropped;
    const shared = record.libraryRows();
    for (const [skillId, own] of here ? Object.entries(shared.owns(botId)) : []) {
      const aside = own.entries.find((entry) => entry.copy === undefined);
      if (aside === undefined) continue;
      const stays = staysAside(own, aside, shared.copy(skillId, botId));
      return (stays ? skillAside : skillWaits)(basename(aside.at));
    }
    const settings = settingsOf(row, botsRoot, here);
    if (typeof settings === "string") return settings;
    const folder = join(botsRoot, botId);
    const { googleRead, others } = record.view((state) => ({
      googleRead: state.googleReads(botId),
      others: state.othersFiles(),
    }));
    const bot: MovingBot = {
      ...settings,
      ...marked(googleRead),
      ...(others && hasGivenFiles(folder) && { othersFiles: true }),
    };
    const tasks = dropped ? [] : tasksOf(record, botId, now());
    const listed = allOf<ListedCheckIn>(record, "checkins.list", { botId }, "checkIns");
    if (tasks === undefined || listed === undefined) return UNREADABLE;
    // Leave Undo on this computer until the skipped time passes.
    if (listed.some(({ skipAt }) => skipAt !== undefined && skipAt > now()))
      return "A routine is set to skip a run. Undo the skip or wait until that time passes, then move the bot.";
    /**
     * What is read of the bot, or of its chat `taskId`, after its own part went: refused once more
     * of a Google account was read there than that part says, as the home would hold it with too
     * little of its mark.
     */
    const asMarked = <T>(read: T, taskId?: string): T => {
      const sent = tasks.find(({ from }) => from === taskId)?.googleRead ?? [];
      const more = record.view(
        (state) =>
          state.googleReads(botId).length > googleRead.length ||
          (taskId !== undefined && state.googleReadIn(taskId).length > sent.length),
      );
      if (more) throw new MoveRefused(MOVE_CHANGED);
      return read;
    };
    const routines = listed.flatMap(({ id }) =>
      record.view((state) => {
        const each = state.checkIn(id);
        if (each === undefined) return [];
        const routine = routineOf(each, state.googleReadIn(id), isOfTeam(state, each));
        // The other computer receives one cutoff, so it cannot see a gap after a clock change.
        if (
          routine.skipThrough !== undefined &&
          (each.nextRunAt ?? state.nextCheckInRun(each, now()) ?? Infinity) <= routine.skipThrough
        )
          throw new MoveRefused(
            "The clock went back. Wait until the next routine run time to move this bot.",
          );
        return [routine];
      }),
    );
    const digest = createHash("sha256");
    /** What goes, without the little each part has around it. */
    let bytes = 0;
    const goes = (text: string): void => {
      bytes += Buffer.byteLength(text);
      digest.update(text);
    };
    goes(JSON.stringify({ bot, tasks, routines }));
    let readUnproven = false;
    for (const task of tasks) {
      const entries = entriesOf(record, task.from);
      if (typeof entries === "string") return entries;
      if (entries[0]?.type === "message" && entries[0].readUnproven) readUnproven = true;
      for (const entry of entries) {
        goes(JSON.stringify(entry));
        if (bytes > MOVE_BYTES_MAX) return BOT_TOO_LARGE;
      }
      // Where one chat ends and the next begins.
      digest.update("\n");
    }
    const given = here ? record.referencesGiven(botId) : [];
    // A file given that is gone or changed since is one the bot no longer has, here as there.
    const has = new Set(
      referenceFiles(folder, given).flatMap((file) => (file.missing ? [] : [file.name])),
    );
    const references = given.filter((each) => has.has(each.name));
    let files: { name: string; size: number; hash: string | null }[] = [];
    if (here) {
      try {
        // Its own files, never one its agent's program keeps in a folder of its own.
        files = listBotFiles(botsRoot, botId).filter((file) => !file.name.startsWith("."));
        const named = ownNames(folder);
        const goes = [...named, ...references.map(({ name }) => `${REFERENCES_FOLDER}/${name}`)];
        const stuck = home === null ? [] : goes.filter((name) => !isHeld(name, home));
        if (stuck.length > 0) return cantHold(row.name, stuck);
        // What the drop takes out of its folder is only ever what went.
        const listedNames = new Set(files.map((file) => file.name));
        if (!named.every((name) => listedNames.has(name))) return UNREADABLE;
      } catch {
        return UNREADABLE;
      }
      const large = files.find((file) => file.hash === null);
      if (large !== undefined) return fileTooLarge(large.name);
      const names = files.map((file) => file.name);
      const alike = home === null ? [] : namedAlike(names, home);
      if (alike.length > 0) return sameNames(row.name, alike);
    }
    // A file goes as base64, and one a person gave as its text.
    for (const { size } of files) bytes += 4 * Math.ceil(size / 3);
    for (const { size } of references) bytes += size;
    if (bytes > MOVE_BYTES_MAX) return BOT_TOO_LARGE;
    digest.update(
      JSON.stringify([files, references.map(({ name, hash, imported }) => [name, hash, imported])]),
    );
    return {
      born: row.createdAt,
      bot,
      tasks,
      routines,
      dropped,
      weekLimited: row.weekLimit !== null && now() < (row.weekLimit.until ?? Infinity),
      closedToSome: Array.isArray(row.closedTo),
      readUnproven,
      joinKey: row.arrivalJoin,
      ...(here && { folder }),
      digest: digest.digest("hex"),
      files: () =>
        asMarked(
          files.map(({ name }) => {
            try {
              const { bytes } = readBotFileBytes(botsRoot, botId, name);
              if (bytes !== null) return { name, bytes };
            } catch (error) {
              if (!(error instanceof BotError)) throw error;
            }
            throw new MoveRefused(UNREADABLE);
          }),
        ),
      references: () =>
        asMarked(
          references.map(({ name, addedAt, imported }) => {
            try {
              const text = readReferenceFile(folder, name, given);
              return { name, text, addedAt, ...(imported && { imported }) };
            } catch (error) {
              if (error instanceof BotError) throw new MoveRefused(MOVE_CHANGED);
              throw error;
            }
          }),
        ),
      pages: (taskId) => {
        const entries = asMarked(entriesOf(record, taskId), taskId);
        if (typeof entries === "string") throw new MoveRefused(entries);
        return pagesOf(entries);
      },
    };
  };

  /**
   * Whether the home gives a moved bot this file itself, in the start text of its turns: one at the
   * top but `IDENTITY.md`, or the notes of one of its own tasks. Its other files stay where it works.
   */
  const givenFromHome = (botId: string, name: string): boolean => {
    if (!name.includes("/")) return name !== "IDENTITY.md";
    const taskId = /^memory\/tasks\/([^/]+)\.md$/.exec(name)?.[1];
    return taskId !== undefined && record.view((state) => state.task(taskId)?.botId === botId);
  };

  /** Takes out of a moved folder what the home gives the bot, so its program never reads it stale. */
  const forget = (botId: string, folder: string): void => {
    const given = ownNames(folder).filter((name) => givenFromHome(botId, name));
    for (const name of [...BOT_ENGINE_FILES, ...given]) {
      rmSync(join(folder, name), { force: true });
    }
  };

  return {
    movingBots: record.movingBots,

    async bringBack(botId, parent, signal) {
      const row = record.view((state) => state.bot(botId));
      if (row === undefined || row.status === "removed") return;
      const here = join(botsRoot, botId);
      if (!existsSync(here)) {
        const left = readdirSync(parent).find(
          (name) => folderIdentity(parent, row, name) === "own",
        );
        if (left === undefined) return;
        try {
          renameSync(join(parent, left), here);
        } catch {
          return;
        }
      }
      const checked = await recheckFolder(record, botsRoot, botId, signal);
      signal?.throwIfAborted();
      if (checked === "unchecked") {
        throw new MoveRefused(FOLDER_UNCHECKED);
      }
    },

    read: look,

    async drop(botId, to, digest, joinKey) {
      const from = join(botsRoot, botId);
      if (record.view((state) => state.bot(botId))?.status === "removed") {
        if (!existsSync(to)) return FOLDER_GONE;
        return void forget(botId, to);
      }
      if (!existsSync(from)) return FOLDER_GONE;
      if (existsSync(to)) return FOLDER_STAYED;
      await closeBot(botId);
      // Nothing waits from this look to the drop's commit: what the home has is all there is.
      // Its names were checked as it was read, and are part of the digest.
      const found = look(botId, null);
      if (typeof found === "string") return found;
      if (found.digest !== digest) return MOVE_CHANGED;
      try {
        renameSync(from, to);
      } catch {
        return FOLDER_STAYED;
      }
      const { receipt } = record.commit({
        id: `move-drop:${randomUUID()}`,
        kind: "move.dropped",
        payload: { botId, joinKey },
        at: now(),
      });
      if (receipt.status !== "accepted") {
        try {
          renameSync(to, from);
        } catch {
          // Left where `work` runs it: moving the bot again brings it back first.
        }
        return receipt.error ?? NOT_OURS;
      }
      forget(botId, to);
      return undefined;
    },

    landing(botId, joinKey) {
      record.commit({
        id: `move-landing:${randomUUID()}`,
        kind: "move.landing",
        payload: { botId, joinKey },
        at: now(),
      });
    },

    joined(joinKey, here, there) {
      const waits = record.view((state) => state.bots().some((row) => movedBefore(row, joinKey)));
      if (!waits) return;
      record.commit({
        id: `move-joined:${randomUUID()}`,
        kind: "move.joined",
        payload: { joinKey, here, there },
        at: now(),
      });
    },

    finished(botId, outcome) {
      record.commit({
        id: `move-finished:${randomUUID()}`,
        kind: "move.finished",
        payload: { botId, outcome },
        at: now(),
      });
    },

    unconfirmed: (joinKey) =>
      record
        .view((state) => state.bots())
        .filter(
          (row) =>
            row.status === "removed" &&
            row.arrivalUnconfirmed &&
            (joinKey === undefined || row.arrivalJoin === null || row.arrivalJoin === joinKey),
        )
        .map(({ id, name }) => ({ id, name })),
  };
}

export type Ask = (body: Payload) => Promise<unknown>;

/** One bot as it goes to its home, told as in `moveOut`; refused before anything of it goes. */
export async function leavingFor(
  own: OwnBots,
  parent: string,
  joinKey: string,
  from: string,
  weekLimits = false,
  askFirst = false,
  limits: readonly unknown[] = [],
  names?: DiskNames,
  signal?: AbortSignal,
  routineFiles = false,
): Promise<Leaving> {
  signal?.throwIfAborted();
  await own.bringBack(from, parent, signal);
  signal?.throwIfAborted();
  const leaving = own.read(from, names);
  if (typeof leaving === "string") throw new MoveRefused(leaving);
  // Only the engine it was dropped for holds what came of it: another would take it as removed.
  if (leaving.dropped && leaving.joinKey !== null && leaving.joinKey !== joinKey)
    throw new OtherJoin(leaving.joinKey ? MOVE_OTHER_JOIN : MOVE_UNKNOWN_JOIN);
  // Refused before anything goes: the person updates that engine. Only one whose weekly limit
  // alone keeps it here is told that removing the limit helps too.
  if (!leaving.dropped) {
    // An older home ignores the file names and starts the routine without them.
    if (!routineFiles && leaving.routines.some((routine) => routine.files?.length))
      throw new MoveRefused(
        `A routine needs a file. Update Clawtrate on ${HOME} before moving this bot.`,
      );
    const missing = MOVED_LIMITS.filter(
      (limit) => isLimited(leaving, limit) && !limits.includes(limit),
    );
    // The home's clock may still be before a skipped time that has passed here.
    if (
      !limits.includes("routineSkip") &&
      leaving.routines.some((each) => each.skipThrough !== undefined)
    )
      throw new MoveRefused("Update Clawtrate on the other computer to keep the skipped run.");
    // An older home would read an account from that chat without asking.
    if (leaving.readUnproven && !limits.includes("readUnproven"))
      throw new MoveRefused(MOVE_NO_LIMITS);
    if (leaving.bot.askFirst !== undefined && !askFirst) throw new MoveRefused(MOVE_NO_ASK_FIRST);
    if (missing.some((limit) => limit !== "weekLimit")) throw new MoveRefused(MOVE_NO_LIMITS);
    if (leaving.weekLimited && !weekLimits) throw new MoveRefused(MOVE_NO_WEEK_LIMIT);
    if (missing.length > 0) throw new MoveRefused(MOVE_NO_LIMITS);
  }
  // A folder renames only within its disk: refused before anything goes.
  if (leaving.folder !== undefined && statSync(leaving.folder).dev !== statSync(parent).dev) {
    throw new MoveRefused(OTHER_DISK);
  }
  return leaving;
}

/**
 * The machine's side of a move, for each bot in turn: its parts to the home, each confirmed before
 * the next; its drop here; then its arrival there. `parent` is the folder `work` runs the home's
 * bots in, `joinKey` names this computer's join of that home, and `homeVersion` is that home's
 * version, as its welcome said it, and `weekLimits` whether it said a bot moved there keeps its
 * weekly limit, `askFirst` whether it goes on asking before each use of a tool, and `limits` which of
 * `MOVED_LIMITS` it arrives with, and `names` which names of files it holds.
 */
export async function moveOut(
  own: OwnBots,
  ask: Ask,
  parent: string,
  joinKey: string,
  botIds: readonly string[],
  homeVersion?: string,
  weekLimits = false,
  askFirst = false,
  limits: readonly unknown[] = [],
  names?: DiskNames,
  signal?: AbortSignal,
  routineFiles = false,
): Promise<Moved[]> {
  const older =
    homeVersion !== undefined &&
    VERSION_PATTERN.test(homeVersion) &&
    compareVersions(homeVersion, "0.2.190") < 0;
  const move = async (from: string): Promise<Moved> => {
    const leaving = await leavingFor(
      own,
      parent,
      joinKey,
      from,
      weekLimits,
      askFirst,
      limits,
      names,
      signal,
      routineFiles,
    );
    signal?.throwIfAborted();
    const key = { from, born: leaving.born };
    const { bot, tasks, dropped } = leaving;
    // Earlier builds kept no join. Ask for the landing by source without giving this home the bot's settings.
    const unknown = dropped && leaving.joinKey === null;
    // The first try kept this before anything went. A retry on that join writes nothing here.
    if (!dropped && leaving.joinKey !== joinKey) own.landing(from, joinKey);
    const landed = await ask({
      part: "bot",
      ...key,
      bot: unknown ? { agent: bot.agent } : bot,
      tasks,
      ...(dropped ? { dropped } : { limits: MOVED_LIMITS, fresh: true }),
    }).catch((error: unknown) => {
      // It has another one, and took nothing of this.
      if (!dropped && error instanceof Error && alreadyThere(error.message) !== undefined)
        own.landing(from, leaving.joinKey);
      // A home from before 0.2.190 refuses a bot's part without its settings, in words of its
      // own, such as MOVE_NOT_TAKEN. A lost link and the home's allowing keep theirs.
      const kept = [MOVE_LOST, MOVE_NOT_ALLOWED, MOVE_TOO_MANY];
      if (unknown && older && error instanceof Error && !kept.includes(error.message))
        throw new MoveRefused(MOVE_UPDATE_THERE);
      throw error;
    });
    // A person at home removed it after it was dropped here: it stays in neither place.
    if (dropped && isObject(landed) && landed.removed === true) {
      if (unknown) {
        own.finished(from, "unverified");
        throw new OtherJoin(MOVE_UNKNOWN_JOIN);
      }
      own.finished(from);
      throw new RemovedThere(bot.name);
    }
    const botId = isObject(landed) ? landed.botId : undefined;
    if (typeof botId !== "string" || !BOT_FOLDER.test(botId) || isDeviceName(botId)) {
      throw new MoveRefused(MOVE_NOT_TAKEN);
    }
    const arrived = isObject(landed) && landed.arrived === true;
    // One that arrived there without having been dropped here takes nothing of what is here now, so
    // the bot here stays as it is.
    if (arrived && !dropped) throw new MoveRefused(MOVE_NOT_TAKEN);
    if (!dropped) {
      for (const { name, bytes } of leaving.files()) {
        await ask({ part: "file", ...key, name, bytes: Buffer.from(bytes).toString("base64") });
      }
      for (const reference of leaving.references()) {
        await ask({ part: "reference", ...key, ...reference });
      }
      for (const task of leaving.tasks) {
        let first = true;
        const others = task.others === true;
        for (const entries of leaving.pages(task.from)) {
          await ask({ part: "messages", ...key, task: task.from, entries, first, others });
          first = false;
        }
      }
      for (const routine of leaving.routines) await ask({ part: "routine", ...key, routine });
    }
    // Arrived after a drop that finished here, in a try whose answer never came: its folder has
    // been the bot's own there since, and nothing of it is taken out again.
    if (!arrived) {
      const refused = await own.drop(from, join(parent, botId), leaving.digest, joinKey);
      if (refused !== undefined) throw new MoveRefused(refused);
    }
    const on = leaving.routines.filter((routine) => routine.on).map((routine) => routine.from);
    const there = await ask({ part: "arrived", ...key, on, ...(dropped && { dropped }) });
    own.finished(from);
    const closed = leaving.closedToSome && isObject(there) && there.closedTo === "all";
    return { from, botId, ...(closed && { closedToAll: true as const }) };
  };
  const moved: Moved[] = [];
  for (const from of botIds) {
    own.movingBots.add(from);
    try {
      moved.push(await move(from));
    } finally {
      own.movingBots.delete(from);
    }
  }
  return moved;
}

/** Whether a reader's entry has the shape the import writes: anything else is refused whole. */
const isEntry = (entry: unknown): entry is ChatEntry => {
  if (!isObject(entry) || !isTime(entry.at)) return false;
  switch (entry.type) {
    case "message":
      return (
        isText(entry.source, LINE_CHARS) &&
        entry.source !== "" &&
        (entry.role === "person" || entry.role === "bot") &&
        isText(entry.text, ENTRY_BYTES)
      );
    case "call":
      return isText(entry.id, LINE_CHARS) && isText(entry.title, LINE_CHARS);
    case "result":
      return (
        isText(entry.id, LINE_CHARS) &&
        isText(entry.title, LINE_CHARS) &&
        isText(entry.text, ENTRY_BYTES) &&
        typeof entry.failed === "boolean"
      );
    default:
      return false;
  }
};

/** Resolves with the bot's row once its make and its file work have settled. */
const settled = (record: EngineRecord, botId: string) =>
  new Promise<BotRow | undefined>((resolve) => {
    const look = (): boolean => {
      const row = record.view((state) => state.bot(botId));
      if (row?.status === "creating" || record.view((state) => state.botWorkWaiting(botId))) {
        return false;
      }
      resolve(row);
      return true;
    };
    const stop = record.subscribe(() => {
      if (look()) stop();
    });
    if (look()) stop();
  });

/** What stays with a moved bot for good: a try after a stopped one takes none of it off. */
interface Marks {
  googleRead: GoogleRead[];
  othersFiles: boolean;
}

/** What else limits a moved bot, as its row here keeps it. */
type Limits = Pick<BotRow, Exclude<(typeof MOVED_LIMITS)[number], keyof Marks>>;

/** What a bot brought over has before any of it: `import.bot` makes it so, but for its permissions. */
const NO_LIMITS: Omit<Limits, "permissions"> = {
  usesProfile: true,
  rules: null,
  askFirst: [],
  closedTo: null,
  runsADay: null,
  weekLimit: null,
  macViewOnly: false,
};

/**
 * What limits a bot, as it was sent: undefined when any of it can't be taken as it is. A weekly
 * limit comes on any agent, as one stays through a change of agent; none once a one-week limit has
 * ended, and one that still holds ends with this engine's week.
 */
function landedLimits(sent: Members, at: number): (Limits & Marks) | undefined {
  const { permissions, usesProfile, closedTo = null, runsADay = null, macViewOnly = false } = sent;
  const { googleRead = [], othersFiles = false } = sent;
  const known = PERMISSIONS.find((each) => each === permissions);
  const rules = checkRules(sent.rules ?? null);
  const askFirst = checkAskFirst(sent.askFirst ?? null);
  const weekLimit = landedWeekLimit(sent.weekLimit ?? null, at);
  if (
    known === undefined ||
    typeof usesProfile !== "boolean" ||
    (closedTo !== null && closedTo !== "all") ||
    (runsADay !== null && !isRunsADay(runsADay)) ||
    typeof macViewOnly !== "boolean" ||
    !isGoogleReads(googleRead) ||
    typeof othersFiles !== "boolean" ||
    (rules !== null && "refused" in rules) ||
    "refused" in askFirst ||
    weekLimit === undefined
  ) {
    return undefined;
  }
  return {
    ...{ permissions: known, usesProfile, rules, askFirst },
    ...{ closedTo, runsADay, weekLimit, macViewOnly, googleRead, othersFiles },
  };
}

function landedWeekLimit(limit: unknown, at: number): KeptWeekLimit | null | undefined {
  if (limit === null) return null;
  if (!isObject(limit)) return undefined;
  const { until, ...rest } = limit;
  if (until !== undefined && !isTime(until)) return undefined;
  const asked = { ...rest, once: until !== undefined };
  if (!isWeekLimitAsked(asked)) return undefined;
  return until !== undefined && at >= until ? null : weekLimitKept(asked, at);
}

/** The events that make what limits the bot `botId` as `now` has it, where `was` differs. */
function limitedTo(botId: string, was: Limits, now: Limits): NewEvent[] {
  const { permissions, usesProfile, macViewOnly } = now;
  const set = { permissions, uses_profile: usesProfile };
  const level = macViewOnly ? "view" : "control";
  const events: [(keyof Limits)[], string, Payload][] = [
    [["permissions", "usesProfile"], "bot.set", { set }],
    [["rules"], "bot.ruled", { rules: now.rules }],
    [["askFirst"], "bot.asks-first", { askFirst: now.askFirst }],
    [["closedTo"], "bot.closed", { closedTo: now.closedTo }],
    [["runsADay"], "bot.limited", { runsADay: now.runsADay }],
    [["weekLimit"], "bot.week-limited", { weekLimit: now.weekLimit }],
    [["macViewOnly"], "computer.level.changed", { level }],
  ];
  return events
    .filter(([keys]) => !keys.every((key) => isDeepStrictEqual(was[key], now[key])))
    .map(([, kind, payload]) => ({ kind, payload: { botId, ...payload } }));
}

/**
 * The chats a link still brings messages of, in the order those come: of each bot by its source,
 * each chat's id at its machine and its task here.
 */
export type ArrivingChats = Map<string, Map<string, string>>;

/**
 * The home's side: each part a machine sends, landed for the bot of that machine's own source
 * alone. A bot lands with no subscription chosen and its routines off, so it starts nothing here
 * until it arrives; once it has, nothing more of it is taken from the machine, wherever it works
 * since. `mayBring` takes one of the bots a person here allowed for each bot that lands, and `once`
 * says whether a part comes for the first time in that allowing: each lands once.
 */
export function moveLander(options: {
  record: EngineRecord;
  botsRoot: string;
  /** What a sentence calls a machine (`computerNames`). */
  machineName?: (machineId: string) => string | undefined;
  now?: () => number;
  /**
   * Where each landing chat's next part goes on from, by its task here, as the import carries it.
   * Kept only until its bot arrives; given by tests.
   */
  carries?: Map<string, Carry>;
}): (
  machineId: string,
  body: Members,
  agents: readonly string[],
  mayBring: (source: string) => boolean,
  once: (part: string) => boolean,
  /** The link's own, so it ends with the link, and which link it is. A test's parts share one. */
  arriving?: ArrivingChats,
) => Promise<Payload> {
  const { record, botsRoot, machineName, now = Date.now, carries = new Map() } = options;
  const commit = (kind: string, payload: Payload) =>
    record.commit({ id: `${REPORT_ID_PREFIX}move:${randomUUID()}`, kind, payload, at: now() });
  const taken = (kind: string, payload: Payload) => {
    const written = commit(kind, payload);
    const { receipt } = written;
    if (receipt.status === "refused") throw new MoveRefused(receipt.error ?? MOVE_NOT_TAKEN);
    return written;
  };
  /**
   * By source, the links that brought the copy here now, the latest last. Only that one goes on with
   * it (#8772): a part an earlier link still sends may be for a copy removed since, or be older than
   * what came after it. Refused, its machine keeps its bot.
   */
  const broughtBy = new Map<string, ArrivingChats[]>();
  const noLink: ArrivingChats = new Map();

  return async (machineId, body, agents, mayBring, once, arriving = noLink) => {
    const { from, born } = body;
    if (typeof from !== "string" || !BOT_FOLDER.test(from) || from.length > 64 || !isTime(born)) {
      throw new MoveRefused(MOVE_NOT_TAKEN);
    }
    // When it was made with its id: a later bot there with the same id is another bot.
    const source = `${MACHINE_SOURCE}${machineId}:${from}:${born}`;
    const taskSource = (task: string) => `${source}:${task}`;
    const taskOf = (task: string) => record.view((state) => state.taskOfSource(taskSource(task)));
    // Keep a fixed-size key even for a chat or a file name the home will refuse.
    const onlyOnce = (...named: (string | ChatEntry[])[]) => {
      if (!once(hashText(JSON.stringify([source, body.part, ...named])))) {
        throw new MoveRefused(MOVE_NOT_TAKEN);
      }
    };
    let checked: CheckedFolder = {};
    const held = () => {
      const botId = record.view((state) => state.botOfSource(source));
      const row = botId === undefined ? undefined : record.view((state) => state.bot(botId));
      if (row) checked = checkFolder(record, botsRoot, row.id);
      if (row?.status !== "ready" || checked.refused !== undefined)
        throw new MoveRefused(MOVE_NOT_TAKEN);
      if (!broughtBy.get(source)?.includes(arriving)) throw new MoveRefused(MOVE_NOT_TAKEN);
      return row;
    };
    /** Arrived and works on that machine: a try whose answer never reached it is told so again. */
    const back = (row: BotRow) => row.arrived && row.worksOn === machineId;
    /** The bot still landing: one that has arrived takes nothing more from the machine. */
    const landing = (row = held()) => {
      if (!row.arriving || broughtBy.get(source)?.at(-1) !== arriving)
        throw new MoveRefused(MOVE_NOT_TAKEN);
      if (!mayBring(source)) throw new MoveRefused(MOVE_TOO_MANY);
      return row.id;
    };

    switch (body.part) {
      case "bot": {
        const { bot, tasks } = body;
        if (!isObject(bot) || !Array.isArray(tasks) || tasks.length > MAX_TASKS) break;
        const fits = tasks.every(
          (task) =>
            isObject(task) &&
            isKey(task.from) &&
            isText(task.title, 1000) &&
            isTime(task.createdAt) &&
            (task.main === undefined || task.main === true) &&
            (task.archived === undefined || task.archived === true) &&
            (task.googleRead === undefined || isGoogleReads(task.googleRead)),
        );
        // Only an agent both engines offer: the bot runs on the machine's own program of it.
        const { name, label, picture, agent } = bot;
        if (!fits || typeof agent !== "string" || !isOffered(agent) || !agents.includes(agent)) {
          break;
        }
        const found = record.view((state) => state.botOfSource(source));
        const before = found === undefined ? undefined : record.view((state) => state.bot(found));
        const lands = before === undefined || before.arriving;
        const dropped = body.dropped === true;
        // Its computer says which limits it knows: a bot is made only from a part that names all.
        const { limits: named } = body;
        const all = Array.isArray(named) && MOVED_LIMITS.every((limit) => named.includes(limit));
        if (lands && !dropped && !all) throw new MoveRefused(updateFirst(machineName?.(machineId)));
        // Both copies may have changed. Stop before the import can touch even the settings.
        // Earlier senders omit fresh. After a drop this may be the only copy left.
        if (body.fresh === true && !dropped && before?.arriving) {
          if (!mayBring(source)) throw new MoveRefused(MOVE_TOO_MANY);
          const original = inWords(typeof name === "string" ? name : before.name);
          const copy = inWords(before.name);
          const where =
            copy === original
              ? `An unfinished copy of ${original} from the last try is on ${HOME}.`
              : `The unfinished copy of ${original} is called ${copy} on ${HOME}.`;
          const again = copy === original ? original : "the original";
          throw new MoveRefused(
            `${where} Save anything you need from it. Remove it there, then move ${again} again. ${original} is still complete here.`,
          );
        }
        onlyOnce();
        // Dropped there once all of it landed here, so a person here removed it since: never made
        // again, empty.
        if (found === undefined && dropped) return { removed: true };
        // The one here counts: it came when that computer had joined before.
        const same = record.view((state) => {
          const id = state.botWithSourceEnd(`:${from}:${born}`);
          return id === undefined ? undefined : state.bot(id);
        });
        if (found === undefined && same !== undefined) {
          throw new MoveRefused(thereAlready(same.name));
        }
        // Before anything of it is made or changed here.
        if (lands && !mayBring(source)) throw new MoveRefused(MOVE_TOO_MANY);
        const links = found === undefined ? [] : (broughtBy.get(source) ?? []);
        broughtBy.set(source, [...links, arriving]);
        // Dropped there, it has its settings already: those set here since stay.
        const limits = Object.fromEntries(MOVED_LIMITS.map((limit) => [limit, bot[limit]]));
        const made = {
          ...{ source, name, label, picture, agent },
          ...(!dropped && { limits }),
        };
        const [botId] = taken("move.bot", made).receipt.made;
        const row = await settled(record, botId!);
        if (row?.status !== "ready") break;
        // Arrived, and moved on here by its owner since: a dropped try is only told it arrived, so
        // its machine can finish.
        if (back(row) || (dropped && row.arrived)) {
          return { botId: row.id, arrived: true };
        }
        landing(row);
        // The machine drops the bot only once its settings, chats and routines are all here.
        if (dropped) return { botId: row.id };
        const { model, effort, fast } = bot;
        taken("bot.update", { botId: row.id, model, effort, fast });
        for (const task of tasks as unknown as MovingTask[]) {
          taken("import.task", {
            botId: row.id,
            source: taskSource(task.from),
            title: task.title,
            createdAt: task.createdAt,
            ...(task.main === true && { main: true, moving: true }),
          });
          if (task.googleRead !== undefined) {
            taken("move.google-read", { id: taskOf(task.from), read: task.googleRead });
          }
          if (task.archived === true) taken("task.archive", { taskId: taskOf(task.from) });
        }
        const chats = (tasks as unknown as MovingTask[]).map((task) => task.from);
        arriving.set(source, new Map(chats.map((chat) => [chat, taskOf(chat)!])));
        return { botId: row.id, arrived: false };
      }

      case "file": {
        const botId = landing();
        const { name: sent, bytes } = body;
        if (typeof sent !== "string" || typeof bytes !== "string") break;
        onlyOnce(sent);
        // A task's notes are named by its task, which has another id here; others keep their name.
        const note = /^memory\/tasks\/([^/]+)\.md$/.exec(sent)?.[1];
        const taskId = note === undefined ? undefined : taskOf(note);
        // Deleted here once the time had run out, before a person allowed more.
        if (taskId === undefined && arriving.get(source)?.has(note!)) break;
        const name = taskId === undefined ? sent : `memory/tasks/${taskId}.md`;
        const read = Buffer.from(bytes, "base64");
        if (read.length > BOT_FILE_MAX_BYTES) break;
        try {
          const here = readBotFileBytes(botsRoot, botId, name, checked.own);
          writeBotFile(botsRoot, botId, name, read, here.hash, undefined, checked.own);
          record.keepLastLook(botId, null);
          if (taskId !== undefined) {
            const text = new TextDecoder().decode(read);
            landedNotes({ record, botsRoot }, botId, taskId, text, now());
          }
        } catch (error) {
          if (error instanceof BotError) break;
          throw error;
        }
        return {};
      }

      case "reference": {
        const botId = landing();
        const { name, text, addedAt } = body;
        // Left out by an engine from before it was kept: the file then reads as the owner's.
        const imported = body.imported === true;
        if (typeof name !== "string" || typeof text !== "string" || !isTime(addedAt)) break;
        onlyOnce(name);
        const folder = join(botsRoot, botId);
        const given = record.referencesGiven(botId);
        const hashed = hashText(text);
        const same = given.find((each) => each.name === name && each.hash === hashed);
        if (same !== undefined && (same.imported === true) === imported) return {};
        try {
          // One of that name an earlier try gave is replaced.
          const files = referenceFiles(folder, given).filter((file) => file.name !== name);
          const { hash, size } = addReferenceFile(folder, name, text, files);
          record.giveReference(botId, name, addedAt, hash, size, [], imported);
        } catch (error) {
          if (error instanceof BotError) break;
          throw error;
        }
        return {};
      }

      case "messages": {
        const botId = landing();
        const { task, entries, first } = body;
        if (!isKey(task) || !Array.isArray(entries) || entries.length > MAX_ENTRIES) break;
        if (!entries.every(isEntry)) break;
        // Known by what it holds: a chat's parts have no names.
        onlyOnce(task, entries);
        // A machine sends one chat after another, as it listed them: those before it are all here.
        const missing = arriving.get(source);
        for (const chat of missing?.has(task) ? missing.keys() : []) {
          if (chat === task) break;
          missing!.delete(chat);
        }
        const taskId = taskOf(task);
        if (taskId === undefined || record.view((state) => state.task(taskId)?.botId) !== botId) {
          break;
        }
        // Entries before any message of the chat belong to its first turn, as the import has it.
        const firstTurn = record.view((state) => state.firstTurn(taskId));
        const carry =
          first === true
            ? firstTurn === undefined
              ? {}
              : { known: firstTurn }
            : carries.get(taskId);
        if (carry === undefined) break;
        const { placed, end } = record.view((state) => newEntries(state, taskId, entries, carry));
        if (placed.length === 0) {
          carries.set(taskId, end);
          return {};
        }
        const from = { computer: machineName?.(machineId), others: body.others === true };
        const written = taken("import.messages", { taskId, entries, carry, from });
        carries.set(taskId, (written.events[0]?.payload.carry as Carry | undefined) ?? end);
        return {};
      }

      case "routine": {
        const botId = landing();
        const { routine } = body;
        if (!isObject(routine) || !isKey(routine.from)) break;
        onlyOnce(routine.from);
        // Routines come after every chat.
        arriving.delete(source);
        const { name, text, schedule, target, task, purpose, reads, deliver } = routine;
        const { googleRead, files } = routine;
        if (googleRead !== undefined && !isGoogleReads(googleRead)) break;
        // The task its runs go to, while it is one of the bot's open ones here.
        const taskId = isKey(task) ? taskOf(task) : undefined;
        const open =
          taskId !== undefined && record.view((state) => state.task(taskId))?.archivedAt === null;
        // Made off, as an import makes one; turned on once the bot arrives.
        const from = `${source}:routine:${routine.from}`;
        taken("checkin.create", {
          botId,
          name,
          text,
          schedule,
          target,
          source: from,
          ...(routine.skipThrough !== undefined && { movedThrough: routine.skipThrough }),
          ...(open && { taskId }),
          ...(purpose === "brief" && { purpose, reads, deliver }),
          ...(files !== undefined && { lostFiles: files }),
        });
        const made = record.view((state) => state.checkInOfSource(from));
        if (googleRead !== undefined && made !== undefined)
          taken("move.google-read", { id: made.id, read: googleRead });
        return {};
      }

      case "arrived": {
        const row = held();
        const { on } = body;
        if (!Array.isArray(on) || on.length > MAX_ROUTINES || !on.every(isKey)) break;
        onlyOnce();
        // Whether it takes messages from no bot, as it is set here now.
        const said = row.closedTo === "all" ? { closedTo: row.closedTo } : {};
        // Again, after a try whose answer never reached the machine, or a dropped try's for a bot
        // moved on here by its owner since: nothing changes.
        if (back(row) || (body.dropped === true && row.arrived)) return said;
        taken("move.arrived", { botId: landing(row), machineId });
        // No more of its chats comes, nor of one deleted before its bot arrived.
        record.view((state) => {
          for (const taskId of carries.keys()) {
            const botId = state.task(taskId)?.botId;
            if (botId === undefined || botId === row.id) carries.delete(taskId);
          }
        });
        for (const id of on) {
          const made = record.view((state) => state.checkInOfSource(`${source}:routine:${id}`));
          // On as it was on the machine; one a person here changed since is theirs.
          if (made !== undefined && !made.enabled && made.pausedReason === "imported") {
            commit("checkin.enable", { checkInId: made.id });
          }
        }
        commit("move.said", { botId: row.id, from: machineName?.(machineId) });
        return said;
      }
    }
    throw new MoveRefused(MOVE_NOT_TAKEN);
  };
}

/**
 * `move.said`: said once in the bot's main chat, as the bot stands with its routines turned on
 * again. On an agent that decides by itself when it asks (`asksFirst`, `canAskFirst` in
 * `agents/setup.ts`) it says that, whatever the bot is set to. Where its runs don't start yet
 * (`cantAskYet`), it says so and why. Its text goes to every reader, so only the line names the
 * computer and says what to do, by who reads it (`movedLineFor`).
 */
export const moveSaid =
  (asksFirst: (agent: unknown) => boolean, cantAskYet: CantAskYet = () => false): Decider =>
  (state, command, newId) => {
    const { botId, from } = command.payload;
    const row = state.bot(String(botId));
    const main = row && state.mainTask(row.id);
    if (row === undefined || main === undefined) return { events: [], effects: [] };
    const cant = cantAskYet(row.agent, row.worksOn);
    const shown = {
      ...(typeof from === "string" && { from }),
      permissions: row.permissions,
      ...(!asksFirst(row.agent) && { decides: AGENT_NAMES[row.agent] }),
      ...((row.rules !== null || row.askFirst.length > 0) && { rules: true as const }),
      routines: state.checkInsOn(row.id),
      ...((cant === "limited" || (cant && row.permissions === "ask")) && {
        notYet: AGENT_NAMES[row.agent],
        ...(cant === "limited" && { limited: true as const }),
      }),
    };
    const text = botMovedLine(row.name, {
      ...shown,
      ...(shown.from && { from: ANOTHER_COMPUTER }),
      everybody: true,
    });
    const kind = "bot-moved";
    return {
      events: [line(state, main.id, text, newId, { kind, botId: row.id, ...shown })],
      effects: [],
    };
  };

/** The move's own commits, which no client may send. */
export const MOVE_DECIDERS: Record<string, Decider> = {
  /**
   * The import's bot, made with no subscription chosen: it starts nothing until it arrives. What
   * limits it comes with it, all of it or no bot is made: a tool it asks about, or a weekly limit,
   * its agent can't be held to stays set, as after a change of agent. A try after a stopped one
   * brings them as they are by then; with no `limits`, the bot's settings stay as they are.
   */
  "move.bot"(state, command, newId) {
    const { limits } = command.payload;
    const now = isObject(limits) ? landedLimits(limits, command.at) : undefined;
    if (limits !== undefined && now === undefined) return { refused: MOVE_NO_LIMITS };
    const payload = { ...command.payload, permissions: now?.permissions };
    const decided = IMPORT_WORK_DECIDERS["import.bot"]!(state, { ...command, payload }, newId);
    if ("refused" in decided || now === undefined) return decided;
    const botId = decided.made![0]!;
    const marks: NewEvent[] = [
      ...(now.googleRead.length > 0
        ? [{ kind: "bot.google-read", payload: { botId, read: now.googleRead } }]
        : []),
      ...(now.othersFiles ? [{ kind: "bot.others-files", payload: { botId } }] : []),
    ];
    if (decided.events.length === 0) {
      const row = state.bot(botId);
      if (row === undefined || !row.arriving) return decided;
      return { ...decided, events: [...limitedTo(botId, row, now), ...marks] };
    }
    const unchosen = { kind: "bot.set", payload: { botId, set: {}, chosen: false } };
    const was = { ...NO_LIMITS, permissions: now.permissions };
    const events = [...decided.events, unchosen, ...limitedTo(botId, was, now), ...marks];
    return { ...decided, events };
  },

  /**
   * What was read of a Google account in a chat of the bot, before anything of the chat lands, or
   * where one of its routines has its words from.
   */
  "move.google-read": (_state, { payload: { id, read } }) => ({
    events: [{ kind: "bot.google-read-in", payload: { id, read } }],
    effects: [],
  }),

  /** The bot works on the machine it came from, on that machine's own sign-in of its agent. */
  "move.arrived"(state, command) {
    const { botId, machineId } = command.payload;
    if (typeof botId !== "string" || state.bot(botId)?.status !== "ready") {
      return { refused: MOVE_NOT_TAKEN };
    }
    return { events: [{ kind: "bot.arrived", payload: { botId, machineId } }], effects: [] };
  },

  // A record with no agents to ask, such as a test's: every bot can be held to ask first.
  "move.said": moveSaid(() => true),

  /**
   * On the machine's own engine: the bot is removed with no folder to put back, once its folder has
   * gone to `work`, and kept as left until its home confirms it arrived. Never while it works; done
   * already, nothing more.
   */
  "move.dropped"(state, command) {
    const botId = String(command.payload.botId);
    const row = state.bot(botId);
    if (row?.status === "removed") return { events: [], effects: [] };
    if (row?.status !== "ready" && row?.status !== "failed") return { refused: NOT_OURS };
    if (state.botTurnRunning(botId) || state.botWorkWaiting(botId)) return { refused: WORKING };
    if (state.hasApps(botId)) return { refused: HAS_APPS };
    const removed = { kind: "bot.settled", payload: { botId, status: "removed", entry: null } };
    const joinKey = command.payload.joinKey ?? null;
    const left = { kind: "bot.left", payload: { botId, joinKey } };
    return { events: [removed, left], effects: [] };
  },

  /** On the machine's own engine: its home may hold some of the bot, for the join named. */
  "move.landing"(state, command) {
    const { botId, joinKey } = command.payload;
    const row = state.bot(String(botId));
    if (row === undefined || row.status === "removed" || row.arrivalJoin === joinKey)
      return { events: [], effects: [] };
    return { events: [{ kind: "bot.landing", payload: { botId, joinKey } }], effects: [] };
  },

  /**
   * On the machine's own engine, once it has joined a home again (`OwnBots.joined`). The join kept
   * goes with it, so a later one leaves the bot as the person has it by then.
   */
  "move.joined"(state, command, newId) {
    const { joinKey, here, there } = command.payload;
    const events = state
      .bots()
      .filter((row) => movedBefore(row, String(joinKey)))
      .flatMap((row): NewEvent[] => {
        const main = state.mainTask(row.id);
        const text = countsThereLine(row.name, here, there);
        return [
          { kind: "bot.set", payload: { botId: row.id, set: {}, chosen: false } },
          { kind: "bot.landing", payload: { botId: row.id, joinKey: null } },
          ...(main === undefined ? [] : [line(state, main.id, text, newId)]),
        ];
      });
    return { events, effects: [] };
  },

  /** A retry can end without confirmation when the original join is unknown. */
  "move.finished"(state, command) {
    const botId = String(command.payload.botId);
    const bot = state.bot(botId);
    if (bot?.arrivalUnconfirmed !== true) return { events: [], effects: [] };
    // No join can confirm this old drop. Keep it unconfirmed without offering a retry on restart.
    if (command.payload.outcome === "unverified") {
      if (bot.arrivalJoin !== null) return { events: [], effects: [] };
      return { events: [{ kind: "bot.left", payload: { botId, joinKey: "" } }], effects: [] };
    }
    return { events: [{ kind: "bot.move.finished", payload: { botId } }], effects: [] };
  },
};

export const MOVE_PROJECTORS: Record<string, Projector> = {
  "bot.google-read-in": (db, { payload }) =>
    markGoogleReadIn(db, String(payload.id), payload.read as unknown[]),
  // A sign-in chosen on the machine is never chosen here, as with `bot.relocated`: once that
  // machine goes, the bot needs one chosen here.
  "bot.arrived"(db, event) {
    endRoutineLanding(db, String(event.payload.botId));
    db.prepare(
      `UPDATE bots SET works_on = ?, subscription = agent, subscription_chosen = 0, arrived = 1
       WHERE id = ?`,
    ).run(String(event.payload.machineId), String(event.payload.botId));
  },
  "bot.landing"(db, event) {
    const { botId, joinKey } = event.payload;
    db.prepare("UPDATE bots SET arrival_join = ? WHERE id = ?").run(
      typeof joinKey === "string" ? joinKey : null,
      String(botId),
    );
  },
  "bot.left"(db, event) {
    const { botId, joinKey } = event.payload;
    db.prepare("UPDATE bots SET arrival_unconfirmed = 1, arrival_join = ? WHERE id = ?").run(
      typeof joinKey === "string" ? joinKey : null,
      String(botId),
    );
  },
  "bot.move.finished"(db, event) {
    db.prepare("UPDATE bots SET arrival_unconfirmed = 0 WHERE id = ?").run(
      String(event.payload.botId),
    );
  },
};
