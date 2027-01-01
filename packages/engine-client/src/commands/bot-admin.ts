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
  sameApps,
  sameStamp,
  type BotDeleteOutcome,
  type BotDeleteRead,
  type BotRoutinesNow,
  type ChangedReason,
} from "@clawtrate/core";
import type { BotTeamLeft, BotWaitedFor, ShellBot } from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import { NotAvailable, OutcomeUnknownError } from "../errors.ts";
import { pictureUrl, type PictureRead } from "../pictures.ts";
import { EngineRefusal } from "../requests.ts";
import { scheduleOf } from "../schedule.ts";
import type { Handlers } from "../session.ts";
import { heldTo, pictureOf, untilBot } from "./bots.ts";
import { listAll } from "./routines.ts";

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

/** How many of a bot's apps the delete dialog names; it counts the rest. */
const APPS_NAMED = 3;

/** What the delete dialog shows of a bot, from the engine's latest shell. */
function deleteRead(client: EngineClient, botId: string): BotDeleteRead {
  const bot = client.bot(botId);
  const listed = bot !== undefined && bot.status !== "removed";
  const name = listed ? bot.name : null;
  const apps = client.state.apps?.filter((app) => app.saved && app.botId === botId) ?? [];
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
    ...(listed && { seen: client.seen() }),
    ...(listed && bot.arriving === true && { arriving: true }),
    ...(listed &&
      apps.length > 0 && {
        apps: {
          count: apps.length,
          names: apps.slice(0, APPS_NAMED).map((app) => app.name),
          stay: client.state.connection.appsStay === true,
        },
      }),
    // One that failed may have no folder to put back.
    ...(listed &&
      bot.status === "ready" && { restorable: true, ends: endsWithBot(client.state, botId) }),
  };
}

/** The same, with the bot teams it leads and who waits for it, which the engine is asked for. */
async function withTeams(client: EngineClient, read: BotDeleteRead): Promise<BotDeleteRead> {
  if (!read.listed || client.state.connection.botTeams !== true) return read;
  // Asked also of an engine with apps off, whose record still has them.
  const { teams, waiting, appCount, appIds } = (await client.read("bot.teams", {
    botId: read.botId,
    deleting: true,
  })) as {
    appCount?: number;
    appIds?: string[];
    teams: BotTeamLeft[];
    /** Absent from an engine before it. */
    waiting?: BotWaitedFor[];
  };
  const leads = teams.filter((team) => team.leads);
  return {
    ...read,
    ...(appCount && { unsavedApps: appCount, ...(appIds && { unsavedAppIds: appIds }) }),
    leads: leads.map(({ name, chats }) => ({ team: name, chats })),
    ...(waiting && {
      waiting: waiting.flatMap(({ botId, by, team }) => {
        const bot = client.bot(botId)?.name;
        return bot === undefined ? [] : [{ bot, by, team: team?.name ?? null }];
      }),
    }),
  };
}

/** Ask for dependent team routines too. Older engines list only the bot's own. */
async function routinesNow(client: EngineClient, botId: string): Promise<BotRoutinesNow> {
  const listed = await listAll(client, botId, true);
  return {
    on: listed
      .filter((each) => each.enabled)
      .map(({ id, name, schedule, nextRunAt, botId: owner }) => ({
        ...{ id, name, nextRunAt },
        ...(owner !== botId && { lead: client.bot(owner)?.name ?? owner }),
        schedule: scheduleOf(schedule),
      }))
      .sort(
        (a, b) =>
          (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity) ||
          Number(a.lead !== undefined) - Number(b.lead !== undefined),
      ),
    paused: listed.filter((each) => !each.enabled && each.pausedReason !== null).length,
  };
}

/** All the dialog shows of a bot: the shell's part, its teams and its routines. */
async function wholeRead(client: EngineClient, read: BotDeleteRead): Promise<BotDeleteRead> {
  if (!read.listed) return read;
  const [whole, routines] = await Promise.all([
    withTeams(client, read),
    routinesNow(client, read.botId),
  ]);
  return { ...whole, routines };
}

/** Nothing was sent: the bot isn't as the dialog showed it, which shows it again. */
async function changed(
  client: EngineClient,
  reason: ChangedReason,
  read: BotDeleteRead,
): Promise<BotDeleteOutcome> {
  try {
    return { kind: "changed", reason, read: await wholeRead(client, read) };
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

/** A refused purge whose bot the engine puts back on the list. */
type Kept = { kind: "not-sent"; message: string; kept: true };
/** How long the app waits for that. */
const KEPT_WAIT_MS = 5_000;

/**
 * Sends a removal command; a refusal sent nothing, anything else leaves the outcome open. With
 * `seen`, the engine removes no bot with messages after it; one from before that ignores it.
 * `reviewed`: the apps the dialog said go with the bot, where its folder goes too.
 */
async function removal(
  client: EngineClient,
  kind: "bot.remove" | "bot.purge",
  botId: string,
  seen?: number,
  reviewed?: { reviewedApps: number; reviewedAppIds?: string[] },
): Promise<"done" | "new-messages" | BotDeleteOutcome | Kept> {
  try {
    // The engine stops the bot's own turns, then removes it; one before `stopWork` refuses a bot
    // at work instead, so nothing of another bot's is ever stopped.
    const upTo = seen !== undefined && { seen };
    await client.command(
      kind,
      kind === "bot.remove"
        ? { botId, stopWork: true, ...upTo, ...reviewed }
        : { botId, ...(reviewed?.reviewedApps && reviewed) },
    );
    return "done";
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof EngineRefusal) {
      if (error.kind === "new-messages") return error.kind;
      return {
        kind: "not-sent",
        message,
        ...(error.kind === "bot-kept" && { kept: true as const }),
      };
    }
    return { kind: "unconfirmed", message, deleteFiles: kind === "bot.purge", listed: null };
  }
}

export const BOT_ADMIN_COMMANDS = {
  async readBotDelete(command, { client }) {
    return wholeRead(client, deleteRead(client, command.botId));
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
    // The engine holds the apps to these before anything of the bot goes.
    const { reviewedApps = 0, reviewedAppIds } = reviewed;
    const apps = { reviewedApps, ...(reviewedAppIds && { reviewedAppIds }) };
    // Refused for other apps than these, the question comes again with those that go now.
    const othersNow = async () => {
      const now = await changed(client, "apps", deleteRead(client, botId));
      const said = {
        unsavedApps: reviewedApps,
        ...(reviewedAppIds && { unsavedAppIds: reviewedAppIds }),
      };
      return now.kind === "changed" && now.read.listed && !sameApps(said, now.read) ? now : null;
    };
    const removed = await removal(
      client,
      "bot.remove",
      botId,
      command.seen,
      deleteFiles ? apps : undefined,
    );
    if (removed === "new-messages") return changed(client, "messages", deleteRead(client, botId));
    if (removed !== "done") {
      if (!deleteFiles || removed.kind !== "not-sent") return removed;
      return (await othersNow()) ?? removed;
    }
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
      const purged = await removal(client, "bot.purge", botId, undefined, apps);
      if (purged !== "done" && purged !== "new-messages") {
        if (!("kept" in purged)) return purged;
        // One whose folder couldn't be put back stays removed, and says why.
        const back = (bot?: ShellBot) => bot?.status !== "removed" || bot.failure !== null;
        await untilBot(client, botId, back, true, KEPT_WAIT_MS).catch(() => undefined);
        if (!deleteRead(client, botId).listed) {
          const message = "Its unsaved apps have changed, and it isn't back on the list.";
          return { kind: "unconfirmed", message, deleteFiles, listed: false };
        }
        return (await othersNow()) ?? { kind: "not-sent", message: purged.message };
      }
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

  async restoreBot({ botId, stamp, later }, { client }) {
    const refused = (message: string, again = false) =>
      ({ kind: "refused", message, again }) as const;
    // The engine alone: a reconnect to the same one, as after its restart, changes nothing here.
    if (stamp.gatewayId === null || stamp.gatewayId !== client.state.connection.gatewayId)
      return refused(RESTORE_REFUSED.elsewhere);
    // Back already, from another window or device.
    if (client.bot(botId)?.status === "ready") return { kind: "restored" };
    const called = client.bot(botId)?.name;
    // A drop ends every wait below, and is said at once instead of after a reconnect.
    const over = new AbortController();
    const unwatch = client.store.subscribe(() => {
      if (!client.sendsNow()) over.abort();
    });
    // The list can stay identical after a refusal. Ask once and wait for the engine's
    // answer before the window lets go of drafts. Another device may have restored it.
    const finalRefusal = async (message: string) => {
      try {
        await client.refreshShell(over.signal);
      } catch {
        // The refusal itself arrived. A drop leaves the window waiting for the
        // complete list on reconnect, without offering a second restore.
        return refused(message);
      }
      return client.bot(botId)?.status === "ready"
        ? { kind: "restored" as const }
        : refused(message);
    };
    try {
      // Sent once: held for a later connection, it would bring the bot back long after the press.
      // The engine clears the reason of an earlier try as it takes this one.
      const payload = { botId, ...(later && { later }) };
      await client.commandOnce("bot.restore", payload, `restore:${randomId()}`, over.signal);
      const bot = await untilBot(
        client,
        botId,
        (now) => now?.status !== "removed" || now.failure !== null || !client.sendsNow(),
      );
      if (bot?.status === "ready")
        return { kind: "restored", ...(bot.name !== called && { name: bot.name }) };
      const { message, again } = whyNotBack(bot);
      if (!again) return await finalRefusal(message);
      // With no reason there, the connection dropped before the engine gave one.
      return bot?.failure ? { ...refused(message, true), answered: true } : refused(message, true);
    } catch (error) {
      if (error instanceof OutcomeUnknownError) return refused(RESTORE_REFUSED.unconfirmed, true);
      if (error instanceof NotAvailable) return await finalRefusal(RESTORE_REFUSED.unsupported);
      const message = error instanceof Error ? error.message : String(error);
      if (!(error instanceof EngineRefusal)) return refused(message, true);
      // Another window came first, with its Undo or by deleting the bot for good.
      const now = client.bot(botId);
      if (now?.status === "ready") return { kind: "restored" };
      return await finalRefusal(now === undefined ? RESTORE_REFUSED.folderGone : message);
    } finally {
      unwatch();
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
      // Take the revision before the read: a newer shell can arrive while its answer is on the way.
      const was = command.read === undefined ? undefined : client.bot(botId)?.pictureRev;
      if (
        command.read !== undefined &&
        (command.read !== command.expected || (await pictureNow(client, botId)) !== command.read)
      ) {
        throw new Error(PICTURE_REFUSED["picture-changed"]);
      }
      const sent = pictureDigest(command.avatar);
      await client.command("bot.picture", { botId, picture, was });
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
