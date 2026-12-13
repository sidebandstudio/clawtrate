// Deleting a bot, and its picture: what their dialogs read before anything is written, and the write.
import {
  BOT_STOP_SETTLE_MS,
  confirmMatches,
  confirmTargetOf,
  gatewayStamp,
  CHANGED_WHILE_CHOOSING,
  MAX_SHOWN_NAME_CHARS,
  nameDigestOf,
  PICTURE_REFUSED,
  pictureDigest,
  PictureSaveRefused,
  sameStamp,
  type BotDeleteOutcome,
  type BotDeleteRead,
} from "@clawtrate/core";
import type { EngineClient } from "../client.ts";
import { pictureUrl, type PictureRead } from "../pictures.ts";
import { EngineRefusal } from "../requests.ts";
import type { Handlers } from "../session.ts";
import { heldTo, pictureOf, untilBot } from "./bots.ts";

export const NOT_CONFIRMED = "What was typed isn't the bot's name, so nothing was deleted.";

/** The digest of the bot's picture file as the engine has it now, as Edit picture compares it. */
async function pictureNow(client: EngineClient, botId: string): Promise<string | null> {
  const read = (await client.read("bot.picture", { botId })) as PictureRead | null;
  return read === null ? null : pictureDigest(pictureUrl(read));
}

/** What the delete dialog shows of a bot, from the engine's latest shell. */
function deleteRead(client: EngineClient, botId: string): BotDeleteRead {
  const bot = client.bot(botId);
  const listed = bot !== undefined && bot.status !== "removed";
  const name = listed ? bot.name : null;
  return {
    stamp: gatewayStamp(client.state.connection),
    botId,
    listed,
    main: false,
    name: name === null ? null : name.slice(0, MAX_SHOWN_NAME_CHARS),
    nameDigest: listed ? nameDigestOf(name) : null,
    confirm: confirmTargetOf(name, botId),
    createdAt: listed ? bot.createdAt : null,
    // A bot's folder is its own, under the engine's home: no other bot shares it.
    workspace: null,
    folder: "own",
    sharedWith: [],
    sharedOmitted: 0,
  };
}

const answered = (
  deleteFiles: boolean,
  purgeFailed: boolean,
  folder?: "trash" | "deleted",
): BotDeleteOutcome => ({
  kind: "answered",
  deleteFiles,
  removedBindings: 0,
  removed: [],
  removedOmitted: 0,
  missingOmitted: 0,
  failed: [],
  failedOmitted: 0,
  purgeFailed,
  ...(folder !== undefined && { folder }),
  listed: false,
});

/** Sends a removal command; a refusal sent nothing, anything else leaves the outcome open. */
async function removal(
  client: EngineClient,
  kind: "bot.remove" | "bot.purge",
  botId: string,
): Promise<"done" | BotDeleteOutcome> {
  try {
    await client.command(kind, { botId });
    return "done";
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof EngineRefusal) return { kind: "not-sent", message };
    return { kind: "unconfirmed", message, deleteFiles: kind === "bot.purge", listed: null };
  }
}

/**
 * Before a bot is removed, what it is doing stops (#1648): each task of it the shell lists at work
 * is followed, its queued and running turns stopped as Stop stops one, and its record watched until
 * the engine has ended them all, within `BOT_STOP_SETTLE_MS`. Null once none is at work; words when
 * one still is.
 */
async function stopWork(client: EngineClient, botId: string): Promise<string | null> {
  const working = (status: string) => status === "queued" || status === "running";
  // A waiting task may have a turn running, or only a question left open by one that ended.
  const keys = (client.state.tasksByBot[botId] ?? [])
    .filter(({ status }) => working(status) || status === "waiting")
    .map((task) => task.key);
  if (keys.length === 0) return null;
  const on = client.state.connection.hello;
  const deadline = Date.now() + BOT_STOP_SETTLE_MS;
  const atWork = () =>
    keys.flatMap((key) => client.record(key)?.turns.filter((turn) => working(turn.status)) ?? []);
  const until = (done: () => boolean) =>
    new Promise<string | null>((resolve) => {
      const end = (words: string | null) => {
        clearTimeout(timer);
        stop();
        resolve(words);
      };
      const check = () => {
        const { connection } = client.state;
        if (connection.status !== "connected" || connection.hello !== on)
          end("The connection changed while the bot's work was stopping.");
        else if (done()) end(null);
      };
      const timer = setTimeout(
        () => end("What the bot is doing didn't stop in time."),
        deadline - Date.now(),
      );
      const stop = client.store.subscribe(check);
      check();
    });
  for (const key of keys) client.follow(key);
  try {
    const unread = await until(() => keys.every((key) => client.record(key) !== undefined));
    if (unread !== null) return unread;
    for (const turn of atWork()) await client.command("turn.stop", { turnId: turn.id });
    return await until(() => atWork().length === 0);
  } catch (error) {
    const words = error instanceof Error ? error.message : String(error);
    return `Clawtrate couldn't stop what the bot is doing (${words.replace(/\.$/, "")}).`;
  } finally {
    for (const key of keys) client.unfollow(key);
  }
}

export const BOT_ADMIN_COMMANDS = {
  async readBotDelete(command, { client }) {
    return deleteRead(client, command.botId);
  },
  async deleteBot(command, { client }) {
    const { botId, deleteFiles, reviewed } = command;
    const check = (): BotDeleteOutcome | null => {
      if (!sameStamp(command.stamp, gatewayStamp(client.state.connection))) {
        return { kind: "not-sent", message: CHANGED_WHILE_CHOOSING };
      }
      const read = deleteRead(client, botId);
      if (!read.listed) return { kind: "changed", reason: "gone", read };
      if (read.createdAt !== reviewed.createdAt)
        return { kind: "changed", reason: "replaced", read };
      if (read.nameDigest !== reviewed.nameDigest)
        return { kind: "changed", reason: "changed", read };
      if (!confirmMatches(command.typed, read.confirm))
        return { kind: "not-sent", message: NOT_CONFIRMED };
      return null;
    };
    // Checked before the bot's work stops, so a delete that won't be sent stops nothing; and again
    // after, since stopping takes time.
    const first = check();
    if (first !== null) return first;
    const unstopped = await stopWork(client, botId);
    if (unstopped !== null)
      return { kind: "not-sent", message: `${unstopped} Nothing was deleted.` };
    const again = check();
    if (again !== null) return again;

    const before = client.bot(botId)?.failure ?? null;
    const removed = await removal(client, "bot.remove", botId);
    if (removed !== "done") return removed;
    const left = await untilBot(
      client,
      botId,
      (bot) => bot === undefined || bot.status === "removed" || bot.failure !== before,
    );
    if (left !== undefined && left.status !== "removed") {
      const message = "The engine couldn't put the bot's folder away.";
      return { kind: "unconfirmed", message, deleteFiles, listed: true };
    }
    if (!deleteFiles) return answered(false, false);
    // Where its folder went comes in `bot.purged`, before the shell that drops the bot.
    let folder: "trash" | "deleted" | undefined;
    const unpurged = client.onBotPurged((purged) => {
      if (purged.botId === botId) folder = purged.folder;
    });
    try {
      const purged = await removal(client, "bot.purge", botId);
      if (purged !== "done") return purged;
      const gone = await untilBot(
        client,
        botId,
        (bot) => bot === undefined || bot.failure !== null,
      );
      return answered(true, gone !== undefined, folder);
    } finally {
      unpurged();
    }
  },

  async readBotPicture(command, { client }) {
    heldTo(client, command.stamp);
    return { read: await pictureNow(client, command.botId) };
  },
  async setBotPicture(command, { client }) {
    const { botId } = command;
    try {
      heldTo(client, command.stamp);
      const picture = pictureOf(command.avatar);
      if (picture === null) throw new Error("That isn't a picture.");
      // Saved only while the engine has the picture Edit picture opened on.
      if (command.read !== undefined && (await pictureNow(client, botId)) !== command.read) {
        throw new Error(PICTURE_REFUSED["picture-changed"]);
      }
      const sent = pictureDigest(command.avatar);
      await client.command("bot.picture", { botId, picture });
      // Read back after each change the shell shows, until the file is the one sent or failed.
      for (;;) {
        if ((await pictureNow(client, botId)) === sent) return { confirmed: true };
        if (client.bot(botId)?.failure != null) return { confirmed: false };
        await new Promise<void>((resolve) => {
          const stop = client.onShell(() => {
            stop();
            resolve();
          });
        });
      }
    } catch (error) {
      if (error instanceof PictureSaveRefused) throw error;
      throw new PictureSaveRefused(error);
    }
  },
} satisfies Handlers;
