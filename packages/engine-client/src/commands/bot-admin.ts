// Deleting a bot, and its picture: what their dialogs read before anything is written, and the write.
import {
  confirmMatches,
  confirmTargetOf,
  endsWithBot,
  gatewayStamp,
  CHANGED_WHILE_CHOOSING,
  MAX_SHOWN_NAME_CHARS,
  nameDigestOf,
  PICTURE_REFUSED,
  pictureDigest,
  PictureSaveRefused,
  randomId,
  sameStamp,
  type BotDeleteOutcome,
  type BotDeleteRead,
  type ChangedReason,
} from "@clawtrate/core";
import type { BotTeamLeft, ShellBot } from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import { NotAvailable, OutcomeUnknownError } from "../errors.ts";
import { pictureUrl, type PictureRead } from "../pictures.ts";
import { EngineRefusal, type Committed } from "../requests.ts";
import type { Handlers } from "../session.ts";
import { heldTo, pictureOf, untilBot } from "./bots.ts";

export const NOT_CONFIRMED = "What was typed isn't the bot's name, so nothing was deleted.";

/** Why Undo of a delete brought nothing back, or why nothing says so yet. */
export const RESTORE_REFUSED = {
  folderGone: "Its folder is gone.",
  folderTaken: "Another folder is in its place.",
  folderFailed: "Its folder couldn't be put back.",
  /** An engine without the command. */
  unsupported: "This engine can't bring it back.",
  elsewhere: "Clawtrate is connected to another computer now.",
  unconfirmed: "The connection dropped before the answer came.",
} as const;

/** Why the engine's restore left the bot as it is, and whether another try may bring it back. */
export function whyNotBack(bot: ShellBot | undefined): { message: string; again: boolean } {
  switch (bot?.failure) {
    case null:
      return { message: RESTORE_REFUSED.unconfirmed, again: true };
    case undefined:
    case "not-found":
      return { message: RESTORE_REFUSED.folderGone, again: false };
    // Either can be over by the next press.
    case "exists":
      return { message: RESTORE_REFUSED.folderTaken, again: true };
    case "unavailable":
      return { message: RESTORE_REFUSED.folderFailed, again: true };
    default:
      return { message: RESTORE_REFUSED.folderFailed, again: false };
  }
}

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
    ...(listed && bot.arriving === true && { arriving: true }),
    // One that failed may have no folder to put back.
    ...(listed &&
      bot.status === "ready" && { restorable: true, ends: endsWithBot(client.state, botId) }),
  };
}

/** The bot's teams and the revision that covers all its chats, from one read. */
async function withTeams(client: EngineClient, read: BotDeleteRead): Promise<BotDeleteRead> {
  if (!read.listed) return read;
  const { botDeleteGuards, botTeams } = client.state.connection;
  const { botId } = read;
  let teams: BotTeamLeft[];
  if (botDeleteGuards) {
    const review = (await client.read("bot.delete.review", { botId })) as {
      teams: BotTeamLeft[];
      revision: string;
      name: string;
      createdAt: number;
    } | null;
    if (
      !review ||
      !review.revision ||
      review.createdAt !== read.createdAt ||
      nameDigestOf(review.name) !== read.nameDigest
    ) {
      throw new Error(CHANGED_WHILE_CHOOSING);
    }
    read = { ...read, revision: review.revision };
    teams = review.teams;
  } else if (botTeams) {
    ({ teams } = (await client.read("bot.teams", { botId })) as { teams: BotTeamLeft[] });
  } else return read;
  heldTo(client, read.stamp);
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
  guard: string | null,
): Promise<Committed | BotDeleteOutcome> {
  try {
    // The engine stops the bot's own turns, then removes it; one before `stopWork` refuses a bot
    // at work instead, so nothing of another bot's is ever stopped.
    // Null is ignored by an older engine. An upgrade in between must refuse that old review.
    return await client.command(
      kind,
      kind === "bot.remove"
        ? { botId, stopWork: true, ifRevision: guard }
        : { botId, ifRemoval: guard },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof EngineRefusal) {
      if (error.kind === "bot-changed") {
        const read = deleteRead(client, botId);
        // Another removal can't confirm this one or clear the drafts of a restored bot.
        if (kind === "bot.purge" && !read.listed) {
          return { kind: "unconfirmed", message, deleteFiles: true, listed: null };
        }
        return changed(client, read.listed ? "messages" : "gone", read);
      }
      if (kind === "bot.remove") return { kind: "not-sent", message };
    }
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

    const revision = reviewed.revision ?? null;
    if (revision !== null && !client.state.connection.botDeleteGuards) {
      return { kind: "not-sent", message: CHANGED_WHILE_CHOOSING };
    }
    if (revision === null && client.state.connection.botDeleteGuards) {
      return changed(client, "messages", read);
    }
    const before = client.bot(botId)?.failure ?? null;
    const removed = await removal(client, "bot.remove", botId, revision);
    if ("kind" in removed) return removed;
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
    const move = revision === null ? null : removed.made[0];
    if (
      !sameStamp(command.stamp, gatewayStamp(client.state.connection)) ||
      (revision !== null && (!move || !client.state.connection.botDeleteGuards)) ||
      (revision === null && client.state.connection.botDeleteGuards)
    ) {
      return { kind: "unconfirmed", message: CHANGED_WHILE_CHOOSING, deleteFiles, listed: null };
    }
    // Where its folder went comes in `bot.purged`, before the shell that drops the bot.
    let folder: "trash" | "deleted" | undefined;
    const unpurged = client.onBotPurged((purged) => {
      if (purged.botId === botId) folder = purged.folder;
    });
    try {
      const purged = await removal(client, "bot.purge", botId, move ?? null);
      if ("kind" in purged) return purged;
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

  async restoreBot({ botId, stamp }, { client }) {
    const refused = (message: string, again = false) =>
      ({ kind: "refused", message, again }) as const;
    // The engine alone: a reconnect to the same one, as after its restart, changes nothing here.
    if (stamp.gatewayId === null || stamp.gatewayId !== client.state.connection.gatewayId)
      return refused(RESTORE_REFUSED.elsewhere);
    // Back already, from another window or device.
    if (client.bot(botId)?.status === "ready") return { kind: "restored" };
    let bot: ShellBot | undefined;
    // A drop ends every wait below, and is said at once instead of after a reconnect.
    const over = new AbortController();
    const unwatch = client.store.subscribe(() => {
      if (!client.sendsNow()) over.abort();
    });
    try {
      // Sent once: held for a later connection, it would bring the bot back long after the press.
      // The engine clears the reason of an earlier try as it takes this one.
      await client.commandOnce("bot.restore", { botId }, `restore:${randomId()}`, over.signal);
      bot = await untilBot(
        client,
        botId,
        (now) => now?.status !== "removed" || now.failure !== null || !client.sendsNow(),
      );
    } catch (error) {
      if (error instanceof OutcomeUnknownError) return refused(RESTORE_REFUSED.unconfirmed, true);
      if (error instanceof NotAvailable) return refused(RESTORE_REFUSED.unsupported);
      const message = error instanceof Error ? error.message : String(error);
      if (!(error instanceof EngineRefusal)) return refused(message, true);
      // Another window came first, with its Undo or by deleting the bot for good.
      const now = client.bot(botId);
      if (now?.status === "ready") return { kind: "restored" };
      return refused(now === undefined ? RESTORE_REFUSED.folderGone : message);
    } finally {
      unwatch();
    }
    if (bot?.status === "ready") return { kind: "restored" };
    const { message, again } = whyNotBack(bot);
    return refused(message, again);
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
