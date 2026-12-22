// Moving this computer's own bots to the engine it joined as a machine, its home (#2535,
// `docs/design/machines.md` §6.4). The move goes on the machine's own link (`work.ts`), pushed from
// here: this side reads only the bots the person chose and sends them a part at a time, and the
// home lands each part through the import's own commits (`import/record.ts`). A bot keeps working on
// this computer afterwards, in its own folder, on its agent's own sign-in here.
//
// The order keeps both sides whole at every step. The home holds a landing bot with no subscription
// chosen, so it starts nothing. Only once the home has confirmed every part does this engine drop
// the bot: its folder goes to where `work` runs the home's bots, and its row is removed with no
// folder to put back. Then the home makes it work on this computer, and only then are its routines
// made there, each on as it was here. A move stopped part way is moved again from the start: every
// part lands once.
import { randomUUID } from "node:crypto";
import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import { BOT_FOLDER } from "./bots/bot.ts";
import { BotError } from "./bots/files.ts";
import {
  BOT_FILE_MAX_BYTES,
  listBotFiles,
  readBotFileBytes,
  readBotPicture,
  writeBotFile,
} from "./bots/index.ts";
import { WORKING, type BotRow } from "./bots/record.ts";
import type { CheckIn } from "./checkins/state.ts";
import { IMPORT_WORK_DECIDERS, type ChatEntry } from "./import/record.ts";
import type { EngineRecord } from "./record.ts";
import type { Decider, Payload, Projector } from "./types.ts";
import { isOffered } from "./wire/frames.ts";
import { REPORT_ID_PREFIX } from "./worker.ts";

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
/** Its folder is neither here nor where `work` runs it. */
export const FOLDER_GONE = "That bot's folder isn't on this computer.";
/** Its folder couldn't go where `work` runs the home's bots, such as to another disk. */
export const FOLDER_STAYED =
  "That bot's folder couldn't be moved to where it works for that engine.";
/** The home's line for a part it can't take, whatever the cause. */
export const MOVE_NOT_TAKEN = "The engine this computer joined didn't take that.";

/** A move's frame is cut into parts of about this many bytes of entries... */
const PAGE_BYTES = 512 * 1024;
/** ...and one message's text is cut to this many characters, so a part fits in a frame. */
const ENTRY_CHARS = 128 * 1024;
/** A work item's title and a result's text, as the import cuts them. */
const TITLE_CHARS = 80;
const RESULT_CHARS = 2000;
/** A picture larger than this, in base64, stays behind: the bot's part must fit in one frame. */
const PICTURE_BASE64_MAX = 1024 * 1024;
/** The most tasks one bot's part may name, and entries one part of a chat may hold. */
const MAX_TASKS = 10_000;
const MAX_ENTRIES = 20_000;

/** A refusal in this file's own words: what the home tells the machine, and the machine its app. */
export class MoveRefused extends Error {}

type Members = Record<string, unknown>;
const isObject = (value: unknown): value is Members =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length <= max;
/** An id the other engine made: a bot's folder name, a task's, a routine's. */
const isKey = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/.test(value);
const isTime = (value: unknown): value is number => Number.isSafeInteger(value);
const cut = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`;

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
  /** Only "no bot may message it": a list names this engine's bots, which mean nothing there. */
  closedTo?: "all";
}

export interface MovingTask {
  from: string;
  title: string;
  createdAt: number;
  main?: true;
}

export interface MovingRoutine {
  from: string;
  name: string;
  text: string;
  schedule: unknown;
  target: string;
  /** On here: on, or paused only because this engine dropped its bot in an earlier try. */
  on: boolean;
  /** The task a one-task routine's runs go to. */
  task?: string;
  purpose?: "brief";
  reads?: unknown;
  deliver?: unknown;
}

/** One of this engine's bots as a move takes it. */
export interface Leaving {
  bot: MovingBot;
  tasks: MovingTask[];
  routines: MovingRoutine[];
  /** Dropped here by an earlier try whose home never confirmed it arrived: nothing more to send. */
  dropped: boolean;
  files(): { name: string; bytes: Uint8Array }[];
  /** A task's conversation, a part at a time. */
  pages(taskId: string): Iterable<ChatEntry[]>;
}

/** This engine's bots, as a move to the engine its computer joined takes them. */
export interface OwnBots {
  /** The bot as it goes, or why it can't. */
  read(botId: string): Leaving | string;
  /**
   * Ends the bot here once its home holds it: its folder goes to `to`, where `work` runs it, and it
   * is removed with no folder to put back. Undefined once done, or the refusal; one refused puts
   * the folder back.
   */
  drop(botId: string, to: string): Promise<string | undefined>;
}

/** What one bot's move ended with: its id here and there, and the routines that stayed behind. */
export interface Moved {
  from: string;
  botId: string;
  left: string[];
}

/** The entries of a task's conversation as the import writes them, in its order. */
function entriesOf(record: EngineRecord, taskId: string): ChatEntry[] {
  const { messages, turns, items } = record.snapshot(taskId);
  const callsOf = new Map<string, typeof items>();
  for (const item of items) callsOf.set(item.turnId, [...(callsOf.get(item.turnId) ?? []), item]);
  const entries: ChatEntry[] = [];
  for (const message of messages) {
    const { role, createdAt: at } = message;
    const text = cut(message.text, ENTRY_CHARS);
    // A system line is the engine's own, here as there.
    if ((role !== "person" && role !== "bot") || text.trim() === "") continue;
    entries.push({ type: "message", source: message.id, role, text, at });
    if (role !== "person") continue;
    // The calls of the turns it started go after it: the import puts them in its turn.
    for (const turn of turns.filter((each) => each.messageId === message.id)) {
      for (const item of callsOf.get(turn.id) ?? []) {
        const title = cut(item.title || "Tool", TITLE_CHARS);
        entries.push({ type: "call", id: item.id, title, at });
        if (typeof item.detail !== "string" || item.status === "running") continue;
        const result = cut(item.detail, RESULT_CHARS);
        const failed = item.status === "failed";
        entries.push({ type: "result", id: item.id, title, text: result, failed, at });
      }
    }
  }
  return entries;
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

/** The routines of a bot here, each as it goes. */
function routinesOf(record: EngineRecord, botId: string): MovingRoutine[] {
  const list = record.readers()["checkins.list"]!;
  const routines: MovingRoutine[] = [];
  let after: Payload | null = null;
  for (;;) {
    const answer = list({ botId, limit: 100, after });
    if (!("value" in answer)) return routines;
    const page = answer.value as { checkIns: { id: string }[]; next: Payload | null };
    for (const { id } of page.checkIns) {
      const each = record.view((state) => state.checkIn(id));
      if (each !== undefined) routines.push(routineOf(each));
    }
    if (page.next === null) return routines;
    after = page.next;
  }
}

const routineOf = (each: CheckIn): MovingRoutine => ({
  from: each.id,
  name: each.name,
  text: each.text,
  schedule: each.schedule,
  target: each.target,
  on: each.enabled || each.pausedReason === "bot-removed",
  ...(each.taskId !== null && { task: each.taskId }),
  ...(each.purpose === "brief" && {
    purpose: each.purpose,
    reads: each.reads,
    deliver: each.deliver,
  }),
});

/** The bot's settings as they go; its picture file as base64 when it fits. */
function settingsOf(row: BotRow, botsRoot: string): MovingBot {
  let picture: Payload | null = null;
  if (typeof row.picture === "object" && row.picture !== null) picture = { ...row.picture };
  else if (typeof row.picture === "string") {
    try {
      const bytes = readBotPicture(botsRoot, row.id)?.bytes;
      const base64 = bytes === undefined ? "" : Buffer.from(bytes).toString("base64");
      if (base64 !== "" && base64.length <= PICTURE_BASE64_MAX) picture = { bytes: base64 };
    } catch {
      // Its folder is already gone: the home has the picture from the try that took it.
    }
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
    ...(row.closedTo === "all" && { closedTo: "all" as const }),
  };
}

/** This engine's side: what a move reads of a bot, and its drop once the home holds it. */
export function ownBots(options: {
  record: EngineRecord;
  botsRoot: string;
  /** Closes the bot's open sessions before its folder moves. */
  closeBot(botId: string): Promise<void>;
  now?: () => number;
}): OwnBots {
  const { record, botsRoot, closeBot, now = Date.now } = options;
  return {
    read(botId) {
      const row = record.view((state) => state.bot(botId));
      const dropped = row?.status === "removed" && row.removedEntry === null;
      if (row === undefined || !(row.status === "ready" || dropped) || !isOffered(row.agent)) {
        return NOT_OURS;
      }
      if (row.subscription !== row.agent) return OTHER_SIGN_IN;
      if (record.view((state) => state.botTurnRunning(botId))) return WORKING;
      const tasks = dropped
        ? []
        : record
            .shell(now())
            .tasks.filter((task) => task.botId === botId)
            .map(({ id, title, createdAt, isMain }) => ({
              from: id,
              title,
              createdAt,
              ...(isMain && { main: true as const }),
            }));
      return {
        bot: settingsOf(row, botsRoot),
        tasks,
        routines: routinesOf(record, botId),
        dropped,
        files() {
          try {
            // Its own files, never one its agent's program keeps in a folder of its own.
            return listBotFiles(botsRoot, botId)
              .filter((file) => file.hash !== null && !file.name.startsWith("."))
              .flatMap(({ name }) => {
                const { bytes } = readBotFileBytes(botsRoot, botId, name);
                return bytes === null ? [] : [{ name, bytes }];
              });
          } catch (error) {
            if (error instanceof BotError) return [];
            throw error;
          }
        },
        pages: (taskId) => pagesOf(entriesOf(record, taskId)),
      };
    },

    async drop(botId, to) {
      const from = join(botsRoot, botId);
      const here = existsSync(from);
      if (here) {
        if (existsSync(to)) return FOLDER_STAYED;
        await closeBot(botId);
        try {
          renameSync(from, to);
        } catch {
          return FOLDER_STAYED;
        }
      } else if (!existsSync(to)) return FOLDER_GONE;
      const { receipt } = record.commit({
        id: `move-drop:${randomUUID()}`,
        kind: "move.dropped",
        payload: { botId },
        at: now(),
      });
      if (receipt.status === "accepted") return undefined;
      if (here) renameSync(to, from);
      return receipt.error ?? NOT_OURS;
    },
  };
}

export type Ask = (body: Payload) => Promise<unknown>;

/**
 * The machine's side of a move, for each bot in turn: its parts to the home, each confirmed before
 * the next; its drop here; then its arrival there and its routines. `folderFor` names the folder
 * `work` runs the home's bot of that id in.
 */
export async function moveOut(
  own: OwnBots,
  ask: Ask,
  folderFor: (botId: string) => string,
  botIds: readonly string[],
): Promise<Moved[]> {
  const moved: Moved[] = [];
  for (const from of botIds) {
    const leaving = own.read(from);
    if (typeof leaving === "string") throw new MoveRefused(leaving);
    const landed = await ask({ part: "bot", from, bot: leaving.bot, tasks: leaving.tasks });
    const botId = isObject(landed) ? landed.botId : undefined;
    if (typeof botId !== "string") throw new MoveRefused(MOVE_NOT_TAKEN);
    const to = folderFor(botId);
    if (!leaving.dropped) {
      for (const { name, bytes } of leaving.files()) {
        await ask({ part: "file", from, name, bytes: Buffer.from(bytes).toString("base64") });
      }
      for (const task of leaving.tasks) {
        for (const entries of leaving.pages(task.from)) {
          await ask({ part: "messages", from, task: task.from, entries });
        }
      }
    }
    const refused = await own.drop(from, to);
    if (refused !== undefined) throw new MoveRefused(refused);
    await ask({ part: "arrived", from });
    const left: string[] = [];
    for (const routine of leaving.routines) {
      const made = await ask({ part: "routine", from, routine });
      if (!isObject(made) || made.made !== true) left.push(routine.name);
    }
    moved.push({ from, botId, left });
  }
  return moved;
}

/** Whether a reader's entry has the shape the import writes: anything else is refused whole. */
const isEntry = (entry: unknown): entry is ChatEntry => {
  if (!isObject(entry) || !isTime(entry.at)) return false;
  switch (entry.type) {
    case "message":
      return (
        isText(entry.source, 256) &&
        entry.source !== "" &&
        (entry.role === "person" || entry.role === "bot") &&
        isText(entry.text, ENTRY_CHARS)
      );
    case "call":
      return isText(entry.id, 256) && isText(entry.title, TITLE_CHARS);
    case "result":
      return (
        isText(entry.id, 256) &&
        isText(entry.title, TITLE_CHARS) &&
        isText(entry.text, RESULT_CHARS) &&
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

/**
 * The home's side: each part a machine sends, landed for the bot of that machine's own source
 * alone. A bot lands with no subscription chosen, so it starts nothing here until it arrives; once
 * it has, nothing more of its files or chats is taken from the machine.
 */
export function moveLander(options: {
  record: EngineRecord;
  botsRoot: string;
  now?: () => number;
}): (machineId: string, body: Members, agents: readonly string[]) => Promise<Payload> {
  const { record, botsRoot, now = Date.now } = options;
  const commit = (kind: string, payload: Payload) =>
    record.commit({ id: `${REPORT_ID_PREFIX}move:${randomUUID()}`, kind, payload, at: now() });
  const taken = (kind: string, payload: Payload) => {
    const { receipt } = commit(kind, payload);
    if (receipt.status === "refused") throw new MoveRefused(receipt.error ?? MOVE_NOT_TAKEN);
    return receipt.made;
  };

  return async (machineId, body, agents) => {
    const { from } = body;
    if (typeof from !== "string" || !BOT_FOLDER.test(from) || from.length > 64) {
      throw new MoveRefused(MOVE_NOT_TAKEN);
    }
    const source = `machine:${machineId}:${from}`;
    const taskSource = (task: string) => `${source}:${task}`;
    const held = () => {
      const botId = record.view((state) => state.botOfSource(source));
      const row = botId === undefined ? undefined : record.view((state) => state.bot(botId));
      if (row?.status !== "ready") throw new MoveRefused(MOVE_NOT_TAKEN);
      return row;
    };
    /** The bot still landing: one that has arrived takes nothing more from the machine. */
    const landing = () => {
      const row = held();
      if (row.worksOn !== null) throw new MoveRefused(MOVE_NOT_TAKEN);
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
            (task.main === undefined || task.main === true),
        );
        // Only an agent both engines offer: the bot runs on the machine's own program of it.
        if (!fits || !isOffered(bot.agent) || !agents.includes(bot.agent)) break;
        const { name, label, picture, agent } = bot;
        const [botId] = taken("move.bot", { source, name, label, picture, agent });
        const row = await settled(record, botId!);
        if (row?.status !== "ready") break;
        if (row.worksOn === null) {
          const { model, effort, fast, permissions, usesProfile, rules, closedTo } = bot;
          taken("bot.update", {
            botId: row.id,
            model,
            effort,
            fast,
            permissions,
            usesProfile,
            rules,
            ...(closedTo === "all" && { closedTo }),
          });
          for (const task of tasks as unknown as MovingTask[]) {
            taken("import.task", {
              botId: row.id,
              source: taskSource(task.from),
              title: cut(task.title, TITLE_CHARS),
              createdAt: task.createdAt,
              ...(task.main === true && { main: true }),
            });
          }
        }
        return { botId: row.id };
      }

      case "file": {
        const botId = landing();
        const { name: sent, bytes } = body;
        if (typeof sent !== "string" || typeof bytes !== "string") break;
        // A task's notes are named by its task, which has another id here.
        const note = /^memory\/tasks\/([^/]+)\.md$/.exec(sent)?.[1];
        const taskId =
          note === undefined
            ? undefined
            : record.view((state) => state.taskOfSource(taskSource(note)));
        if (note !== undefined && taskId === undefined) break;
        const name = taskId === undefined ? sent : `memory/tasks/${taskId}.md`;
        const read = Buffer.from(bytes, "base64");
        if (read.length > BOT_FILE_MAX_BYTES) break;
        try {
          const here = readBotFileBytes(botsRoot, botId, name);
          writeBotFile(botsRoot, botId, name, read, here.hash);
        } catch (error) {
          if (error instanceof BotError) break;
          throw error;
        }
        return {};
      }

      case "messages": {
        const botId = landing();
        const { task, entries } = body;
        if (!isKey(task) || !Array.isArray(entries) || entries.length > MAX_ENTRIES) break;
        if (!entries.every(isEntry)) break;
        const taskId = record.view((state) => state.taskOfSource(taskSource(task)));
        if (taskId === undefined || record.view((state) => state.task(taskId)?.botId) !== botId) {
          break;
        }
        taken("import.messages", { taskId, entries });
        return {};
      }

      case "arrived": {
        const row = held();
        if (row.worksOn === machineId) return {};
        if (row.worksOn !== null) break;
        taken("move.arrived", { botId: row.id, machineId });
        return {};
      }

      case "routine": {
        const row = held();
        const { routine } = body;
        if (row.worksOn !== machineId || !isObject(routine) || !isKey(routine.from)) break;
        const routineSource = `${source}:routine:${routine.from}`;
        const { name, text, schedule, target, on, task, purpose, reads, deliver } = routine;
        const chat = isKey(task) ? taskSource(task) : undefined;
        const taskId = chat && record.view((state) => state.taskOfSource(chat));
        // Made off, as an import makes one, and then turned on as it was on the machine.
        commit("checkin.create", {
          botId: row.id,
          name,
          text,
          schedule,
          target,
          source: routineSource,
          ...(taskId !== undefined && { taskId }),
          ...(purpose === "brief" && { purpose, reads, deliver }),
        });
        const made = record.view((state) => state.checkInOfSource(routineSource));
        if (made === undefined) return { made: false };
        if (on === true && !made.enabled && made.pausedReason === "imported") {
          commit("checkin.enable", { checkInId: made.id });
        }
        return { made: true };
      }
    }
    throw new MoveRefused(MOVE_NOT_TAKEN);
  };
}

/** The move's own commits, which no client may send. */
export const MOVE_DECIDERS: Record<string, Decider> = {
  /** The import's bot, made with no subscription chosen: it starts nothing until it arrives. */
  "move.bot"(state, command, newId) {
    const decided = IMPORT_WORK_DECIDERS["import.bot"]!(state, command, newId);
    if ("refused" in decided || decided.events.length === 0) return decided;
    const botId = decided.made![0]!;
    const unchosen = { kind: "bot.set", payload: { botId, set: {}, chosen: false } };
    return { ...decided, events: [...decided.events, unchosen] };
  },

  /** The bot works on the machine it came from, on that machine's own sign-in of its agent. */
  "move.arrived"(state, command) {
    const { botId, machineId } = command.payload;
    if (typeof botId !== "string" || state.bot(botId)?.status !== "ready") {
      return { refused: MOVE_NOT_TAKEN };
    }
    return { events: [{ kind: "bot.arrived", payload: { botId, machineId } }], effects: [] };
  },

  /**
   * On the machine's own engine: the bot is removed with no folder to put back, once its folder has
   * gone to `work`. Never while it works; done already, nothing more.
   */
  "move.dropped"(state, command) {
    const botId = String(command.payload.botId);
    const row = state.bot(botId);
    if (row?.status === "removed") return { events: [], effects: [] };
    if (row?.status !== "ready" && row?.status !== "failed") return { refused: NOT_OURS };
    if (state.botTurnRunning(botId) || state.botWorkWaiting(botId)) return { refused: WORKING };
    const removed = { kind: "bot.settled", payload: { botId, status: "removed", entry: null } };
    return { events: [removed], effects: [] };
  },
};

export const MOVE_PROJECTORS: Record<string, Projector> = {
  "bot.arrived"(db, event) {
    db.prepare(
      `UPDATE bots SET works_on = ?, subscription = agent, subscription_chosen = 1 WHERE id = ?`,
    ).run(String(event.payload.machineId), String(event.payload.botId));
  },
};
