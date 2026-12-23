// Deleting a bot, and its picture: what their dialogs read before anything is written, and the write.
import {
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
  type ChangedReason,
} from "@clawtrate/core";
import type { BotTeamLeft } from "@clawtrate/engine/wire";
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

/** The same, with the bot teams it leads, which the engine is asked for. */
async function withTeams(client: EngineClient, read: BotDeleteRead): Promise<BotDeleteRead> {
  if (!read.listed || client.state.connection.botTeams !== true) return read;
  const { teams } = (await client.read("bot.teams", { botId: read.botId })) as {
    teams: BotTeamLeft[];
  };
  const leads = teams.filter((team) => team.leads);
  return { ...read, leads: leads.map(({ name, chats }) => ({ team: name, chats })) };
}

/** Nothing was sent: the bot isn't as the dialog showed it, which shows it again. */
async function changed(
  client: EngineClient,
  reason: ChangedReason,
  read: BotDeleteRead,
): Promise<BotDeleteOutcome> {
  try {
    return { kind: "changed", reason, read: await withTeams(client, read) };
  } catch (error) {
    return { kind: "unread", message: error instanceof Error ? error.message : String(error) };
  }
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
    // The engine stops the bot's own turns, then removes it; one before `stopWork` refuses a bot
    // at work instead, so nothing of another bot's is ever stopped.
    await client.command(kind, kind === "bot.remove" ? { botId, stopWork: true } : { botId });
    return "done";
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof EngineRefusal) return { kind: "not-sent", message };
    return { kind: "unconfirmed", message, deleteFiles: kind === "bot.purge", listed: null };
  }
}

export const BOT_ADMIN_COMMANDS = {
  async readBotDelete(command, { client }) {
    return withTeams(client, deleteRead(client, command.botId));
  },
  async deleteBot(command, { client }) {
    const { botId, deleteFiles, reviewed } = command;
    if (!sameStamp(command.stamp, gatewayStamp(client.state.connection))) {
      return { kind: "not-sent", message: CHANGED_WHILE_CHOOSING };
    }
    const read = deleteRead(client, botId);
    if (!read.listed) return changed(client, "gone", read);
    if (read.createdAt !== reviewed.createdAt) return changed(client, "replaced", read);
    if (read.nameDigest !== reviewed.nameDigest) return changed(client, "changed", read);
    if (!confirmMatches(command.typed, read.confirm))
      return { kind: "not-sent", message: NOT_CONFIRMED };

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
