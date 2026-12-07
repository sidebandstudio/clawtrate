// What joins the bots' folders to the record: the file work the bot commands queue, the check at
// start, what a turn needs to know of a bot, and the reads an app makes of a bot's files.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { EngineRecord } from "../record.ts";
import type { Payload } from "../types.ts";
import type { EffectHandler, EffectReport } from "../worker.ts";
import type { Bot, BotChange } from "./index.ts";
import {
  createBot,
  listBotFiles,
  listBots,
  purgeRemovedBot,
  readBot,
  readBotFile,
  readBotPicture,
  removeBot,
  restoreBot,
  setPicture,
  turnText,
  updateBot,
  writeBotFile,
} from "./index.ts";
import { BotError } from "./files.ts";
import { pictureInput, sentence, type BotWork } from "./record.ts";

const text = (payload: Payload, key: string): string => String(payload[key]);
const entryOf = (payload: Payload): string | null =>
  typeof payload.entry === "string" ? payload.entry : null;

/** The report of a bot's file work: what it left, or why it failed. It is never retried. */
function report(work: BotWork, run: (payload: Payload) => Payload): EffectHandler {
  return async (effect): Promise<EffectReport> => {
    const botId = text(effect.payload, "botId");
    try {
      return { kind: "bot.settle", payload: { botId, work, ok: true, ...run(effect.payload) } };
    } catch (error) {
      const reason =
        error instanceof BotError
          ? sentence(error.message)
          : "The bot's files could not be changed.";
      return { kind: "bot.settle", payload: { botId, work, ok: false, reason } };
    }
  };
}

/** The bot a create left, when the folder already holds it (the engine stopped after making it). */
function madeBefore(root: string, payload: Payload): Bot | undefined {
  try {
    const bot = readBot(root, text(payload, "botId"));
    return bot.createdAt === payload.createdAt && bot.name === payload.name ? bot : undefined;
  } catch {
    return undefined;
  }
}

/** The worker's handlers for the bots' effects, over the folders under `botsRoot`. */
export function botEffectHandlers(botsRoot: string): Record<string, EffectHandler> {
  return {
    "bot.create": report("create", (payload) => {
      const bot =
        madeBefore(botsRoot, payload) ??
        createBot(botsRoot, {
          id: text(payload, "botId"),
          name: text(payload, "name"),
          job: text(payload, "job"),
          agent: payload.agent as Bot["agent"],
          picture: pictureInput(payload.picture),
          model: payload.model as string | null,
          effort: payload.effort as string | null,
          permissions: payload.permissions as Bot["permissions"],
          at: payload.createdAt as number,
        });
      return { bot };
    }),
    "bot.change": report("change", (payload) => ({
      bot: updateBot(botsRoot, text(payload, "botId"), payload.change as BotChange),
    })),
    "bot.picture": report("change", (payload) => ({
      bot: setPicture(botsRoot, text(payload, "botId"), pictureInput(payload.picture)),
    })),
    "bot.file.write": report("change", (payload) => {
      const {
        botId,
        name,
        text: body,
        hash,
      } = payload as {
        botId: string;
        name: string;
        text: string;
        hash: string | null;
      };
      writeBotFile(botsRoot, botId, name, body, hash);
      return {};
    }),
    "bot.remove": report("remove", (payload) => {
      try {
        return { entry: removeBot(botsRoot, text(payload, "botId"), payload.at as number) };
      } catch (error) {
        // A bot whose folder is not there (a create that failed) has nothing to move.
        if (error instanceof BotError && error.code === "not-found") return { entry: null };
        throw error;
      }
    }),
    "bot.restore": report("restore", (payload) => ({
      bot: restoreBot(botsRoot, entryOf(payload) ?? ""),
    })),
    "bot.purge": report("purge", (payload) => {
      const entry = entryOf(payload);
      if (entry !== null) purgeRemovedBot(botsRoot, entry);
      return {};
    }),
  };
}

/**
 * Compares the bots root with the record, before the worker starts: a valid bot folder with no
 * row is adopted, a ready bot whose folder is gone is failed, and a bot a crash left `creating`
 * is finished or failed. Nothing is deleted.
 */
export function checkBots(options: { record: EngineRecord; botsRoot: string; at?: number }): void {
  const { record, botsRoot, at = Date.now() } = options;
  const { bots, notBots } = listBots(botsRoot);
  const present = [...bots.map((bot) => bot.id), ...notBots.map((entry) => entry.folder)];
  record.commit({
    id: `bots-check:${randomUUID()}`,
    kind: "bot.check",
    payload: { found: bots, present },
    at,
  });
}

/** How a turn runs a bot. `permissions` uses the agent adapters' names. */
export interface BotSetup {
  folder: string;
  agent: string;
  model?: string;
  effort?: string;
  permissions: "full-access" | "ask";
  instructions: string;
}

/**
 * Answers how a ready bot runs, or undefined when the bot is not ready. Its instructions are the
 * bot's start-of-turn text followed by `rules`, the engine's own.
 */
export function createBotResolver(options: {
  record: EngineRecord;
  botsRoot: string;
  rules: string;
}): (botId: string) => Promise<BotSetup | undefined> {
  const { record, botsRoot, rules } = options;
  return async (botId) => {
    const row = record.shell().bots.find((bot) => bot.id === botId);
    if (row?.status !== "ready") return undefined;
    let bot: Bot;
    let instructions: string;
    try {
      bot = readBot(botsRoot, botId);
      instructions = turnText(botsRoot, botId);
    } catch {
      return undefined;
    }
    return {
      folder: join(botsRoot, botId),
      agent: bot.agent,
      ...(bot.model === null ? {} : { model: bot.model }),
      ...(bot.effort === null ? {} : { effort: bot.effort }),
      permissions: bot.permissions === "full" ? "full-access" : "ask",
      instructions: rules === "" ? instructions : `${instructions}\n${rules}`,
    };
  };
}

/** Answers one read: its value, or why it was refused. */
export type Reader = (payload: Payload) => { value: unknown } | { refused: string };

const payloadText = (payload: Payload, key: string): string => {
  const value = payload[key];
  if (typeof value !== "string") throw new BotError("invalid", `a read names its ${key}`);
  return value;
};

function reader(read: (payload: Payload) => unknown): Reader {
  return (payload) => {
    try {
      return { value: read(payload) };
    } catch (error) {
      if (error instanceof BotError) return { refused: sentence(error.message) };
      throw error;
    }
  };
}

/** The reads of a bot's own files. None changes the record. */
export function botReaders(botsRoot: string): Record<string, Reader> {
  return {
    "bot.files": reader((payload) => ({
      files: listBotFiles(botsRoot, payloadText(payload, "botId")),
    })),
    "bot.file": reader((payload) =>
      readBotFile(botsRoot, payloadText(payload, "botId"), payloadText(payload, "name")),
    ),
    "bot.picture": reader((payload) => {
      const picture = readBotPicture(botsRoot, payloadText(payload, "botId"));
      if (picture === undefined) return null;
      return { file: picture.file, bytes: Buffer.from(picture.bytes).toString("base64") };
    }),
  };
}
