// What joins the bots' folders to the record: the file work the bot commands queue, the check at
// start, what a turn needs to know of a bot, and the direct requests an app makes of a bot's own
// files, which are answered at once and never stored in the record.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { EngineRecord } from "../record.ts";
import type { BotSetup } from "../turns/runner.ts";
import type { Payload } from "../types.ts";
import type { EffectHandler, EffectReport } from "../worker.ts";
import type { Bot, BotChange } from "./index.ts";
import {
  clearUnfinishedCreate,
  createBot,
  listBotFiles,
  listBots,
  moveBot,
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

/** The report of a bot's file work: what it left, or the code of why it failed. Never retried. */
function report(
  work: BotWork,
  run: (payload: Payload) => Payload | Promise<Payload>,
): EffectHandler {
  return async (effect): Promise<EffectReport> => {
    const botId = text(effect.payload, "botId");
    const { requestId } = effect.payload;
    const asked = typeof requestId === "string" ? { requestId } : {};
    try {
      const done = await run(effect.payload);
      return { kind: "bot.settle", payload: { botId, work, ok: true, ...asked, ...done } };
    } catch (error) {
      const failure = error instanceof BotError ? error.code : "unavailable";
      return { kind: "bot.settle", payload: { botId, work, ok: false, failure, ...asked } };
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

/**
 * The worker's handlers for the bots' effects, over the folders under `botsRoot`. A removal waits
 * for `closeBot` to close the bot's open sessions before it moves the folder.
 */
export function botEffectHandlers(
  botsRoot: string,
  closeBot: (botId: string) => Promise<void> = async () => {},
): Record<string, EffectHandler> {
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
          fast: payload.fast === true,
          permissions: payload.permissions as Bot["permissions"],
          at: payload.createdAt as number,
        });
      return { bot };
    }),
    "bot.move": report("create", (payload) => ({
      bot: moveBot(botsRoot, text(payload, "from"), text(payload, "botId")),
    })),
    "bot.change": report("change", (payload) => ({
      bot: updateBot(botsRoot, text(payload, "botId"), payload.change as BotChange),
      ...(typeof payload.subscription === "string" ? { subscription: payload.subscription } : {}),
      ...(payload.rename === undefined ? {} : { rename: payload.rename }),
    })),
    "bot.picture": report("change", (payload) => ({
      bot: setPicture(botsRoot, text(payload, "botId"), pictureInput(payload.picture)),
    })),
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

/**
 * Answers how a ready bot runs, or undefined when the bot is not ready. Its instructions are the
 * text of its own files; `rules`, the engine's own, go with them. It runs on its subscription,
 * or on its agent's default when that subscription is not of the agent its folder names.
 */
export function createBotResolver(options: {
  record: EngineRecord;
  botsRoot: string;
  rules: string;
}): (botId: string) => Promise<BotSetup | undefined> {
  const { record, botsRoot, rules } = options;
  return async (botId) => {
    const shell = record.shell();
    const row = shell.bots.find((each) => each.id === botId && each.status === "ready");
    if (row === undefined) return undefined;
    let bot: Bot;
    let instructions: string;
    try {
      bot = readBot(botsRoot, botId);
      instructions = turnText(botsRoot, botId);
    } catch {
      return undefined;
    }
    const subscription = shell.subscriptions.find(
      (each) => each.id === row.subscription && each.agent === bot.agent,
    );
    return {
      folder: join(botsRoot, botId),
      agent: bot.agent,
      subscription: subscription?.id ?? bot.agent,
      ...(subscription?.home === undefined ? {} : { home: subscription.home }),
      ...(bot.model === null ? {} : { model: bot.model }),
      ...(bot.effort === null ? {} : { effort: bot.effort }),
      fast: bot.fast,
      permissions: bot.permissions === "full" ? "full-access" : "ask",
      instructions,
      ...(rules === "" ? {} : { rules }),
    };
  };
}

const isReady = (record: EngineRecord, botId: string): boolean =>
  record.shell().bots.some((bot) => bot.id === botId && bot.status === "ready");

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
      if (!(error instanceof BotError)) throw error;
      return { refused: error.code === "changed" ? "stale" : sentence(error.message) };
    }
  };
}

/** The reads of a ready bot's own files. A read writes nothing. */
export function botReaders(options: {
  record: EngineRecord;
  botsRoot: string;
}): Record<string, DirectRequest> {
  const { record, botsRoot } = options;
  return {
    "bot.files": aboutReadyBot(record, (botId) => ({ files: listBotFiles(botsRoot, botId) })),
    "bot.file": aboutReadyBot(record, (botId, payload) =>
      readBotFile(botsRoot, botId, payloadText(payload, "name")),
    ),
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
      const { hash } = payload;
      if (hash !== null && typeof hash !== "string") {
        throw new BotError("invalid", "the hash is the one the file was read with, or null");
      }
      const name = payloadText(payload, "name");
      return { hash: writeBotFile(botsRoot, botId, name, payloadText(payload, "text"), hash) };
    }),
  };
}
