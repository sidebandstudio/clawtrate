// Deleting a bot (docs/parity.md F-050, F-276, F-464): what the dialog reads
// before it lists what goes and what stays, and the delete itself. The
// gateway's `agents.delete {agentId, deleteFiles}` needs `operator.admin`. It
// always removes the bot's settings, channel routes, routines, saved command
// approvals and task records; with `deleteFiles` it also tries to move the
// bot's folders to the Trash on its own machine, keeping any folder another
// bot still uses. An `ok` answer can still list paths it couldn't move
// (`failed`) or say it couldn't clear the task records (`purgeFailed`). The
// gateway journals the delete, but neither its answer nor the journal gives an
// id a second request could name, and the list proves no absence (OpenClaw
// 2026.10.6): so a delete is not sent again on its own. From 2026.11 the gateway
// answers a cleanup it couldn't finish as a refusal, the bot already gone from
// its settings (#1648): that is the person's to finish, once, with a second
// `agents.delete` the gateway takes for a bot whose removal is unfinished.
// Before the delete is sent, what the bot is doing is stopped (`settleWork`).
//
// Every read and the delete go through one connection to one gateway, named
// by its identity: the host binds the context before anything here runs.
// Nothing here is kept in the state: each read and each delete answers the
// dialog that asked.

import { sha256Hex, utf8Bytes } from "./bytes.ts";
import type { Routine } from "./routines.ts";
import type { ClawtrateState, GatewayStamp } from "./types.ts";
/** Other bots named as using the same workspace folder; past it, counted. */
export const MAX_SHARED_NAMES = 8;
/** A name shown in the dialog; a longer one is cut for display, and confirmed by the bot's id. */
export const MAX_SHOWN_NAME_CHARS = 256;

/**
 * Whether the bot's workspace folder may be offered for removal. `shared`: another bot the
 * gateway lists has the same folder, one inside it, or one around it. `unknown`: the bot's
 * folder, or another bot's, isn't reported.
 */
export type FolderStatus = "own" | "shared" | "unknown";

/** What the dialog showed of the bot. A delete is sent only while all of it is unchanged. */
export type BotDeleteReview = {
  /** How many apps the dialog said would go with the bot. */
  reviewedApps?: number;
  /** Which ones, on an engine that says so. */
  reviewedAppIds?: string[];
  /** SHA-256 of the bot's whole name as the gateway gives it, however long; null when unlisted. */
  nameDigest: string | null;
  /** The gateway's creation record; null when it keeps none for this bot. */
  createdAt: number | null;
  /** The bot's workspace folder as the gateway reports it. */
  workspace: string | null;
  folder: FolderStatus;
  /** Other bots whose folder is the same, inside or around it, by name. */
  sharedWith: string[];
  sharedOmitted: number;
};

/**
 * What the person types to confirm a delete: the bot's name, or its id when the gateway gives it
 * no name (`unnamed`) or a name that can't be typed in one line (`untypable`: a line break or
 * another control character, a lone surrogate, or longer than `MAX_SHOWN_NAME_CHARS`).
 */
export type ConfirmTarget = { text: string; by: "name" | "unnamed" | "untypable" };

/** What the dialog shows before anything is removed, from one `agents.list` read. */
export type BotDeleteRead = BotDeleteReview & {
  /** Where it was read: the delete is sent only to this gateway, on this target. */
  stamp: GatewayStamp;
  botId: string;
  /** The bot's name for display, cut at `MAX_SHOWN_NAME_CHARS`; its id when the gateway gives none. */
  name: string | null;
  confirm: ConfirmTarget;
  /** The gateway lists the bot now. */
  listed: boolean;
  /**
   * On an engine: how far in its record this read goes, to send back with the delete, which then
   * takes no message that came later.
   */
  seen?: number;
  /** The gateway's default bot, Clawtrate's Main Bot: never deleted from Clawtrate. */
  main: boolean;
  /**
   * On an engine that keeps bot teams, those the bot leads now, and how many of each one's chats
   * are its tasks and leave the app with it. Shown only: a delete isn't held to them.
   */
  leads?: { team: string; chats: number }[];
  /**
   * Who waits for the bot's answer as this was read, each named by its id's bot now, on an engine
   * that says so. `chat`: a person's message went on to the bot from that bot's chat, which waits.
   * `team`: whose chat it was asked in. Shown only, as `leads` is.
   */
  waiting?: { bot: string; by: "bot" | "chat"; team: string | null }[];
  /**
   * The saved apps this bot made. Older engines take them with the bot.
   */
  apps?: { count: number; names: string[]; stay?: boolean };
  /** The engine counts unsaved apps separately, including ones outside the list. */
  unsavedApps?: number;
  /** Which ones, from an engine that says so. */
  unsavedAppIds?: string[];
  /** The bot's own routines, on an engine. Shown only, as `leads` is. */
  routines?: BotRoutinesNow;
  /** Deleted with its folder kept, `restoreBot` can put the bot back. Absent when it can't. */
  restorable?: true;
  /** Its move here from another computer hasn't ended, so the other copy may be gone. */
  arriving?: true;
  /** With `restorable`: what Undo doesn't bring back, beside the bot's work. Absent: not known. */
  ends?: BotEnds;
};

/** The bot's own routines and those of a lead that depend on this bot. Next to run first.
 * Only the bot's own paused routines count towards `paused`. */
export type BotRoutinesNow = {
  on: (Pick<Routine, "id" | "name" | "schedule" | "nextRunAt"> & {
    /** Present for a team routine of another bot that depends on this helper. */
    lead?: string;
  })[];
  paused: number;
};

/** What a delete ends for good; null when this device isn't told whether the bot has it. */
export type BotEnds = {
  /** Its access to the person's connected accounts. */
  accounts: boolean | null;
  /** Its links to Slack and Discord, whoever made them. */
  links: boolean | null;
};

/**
 * What the bot has now that its delete ends. Its accounts are the engine owner's alone to see. An
 * engine that sent them and no links offers none, since whoever sees the accounts may link a bot.
 */
export function endsWithBot(
  { connections, serviceLinks }: Pick<ClawtrateState, "connections" | "serviceLinks">,
  botId: string,
): BotEnds {
  return {
    accounts:
      connections?.accounts.some(({ bots }) =>
        bots.some((bot) => bot.botId === botId && bot.stored),
      ) ?? null,
    // One in any other trouble is over already.
    links:
      serviceLinks?.links.some(
        (link) =>
          link.botId === botId && (link.trouble === null || link.trouble === "permission-missing"),
      ) ?? (connections === undefined ? null : false),
  };
}

export type DeletedPath = { path: string; method: "trash" | "missing" };
export type FailedPath = { path: string; reason: string };

export type ChangedReason =
  | "gone"
  | "main"
  /** Another creation record: possibly another bot with the same id. */
  | "replaced"
  /** The workspace folder the gateway reports isn't the one the dialog showed. */
  | "moved"
  /** Another bot now uses the folder, or other bots than the dialog named. */
  | "shared"
  /** Another number of apps would go with it. */
  | "apps"
  /** Anything else the dialog showed. */
  | "changed"
  /** Someone wrote to the bot, or it did, after the dialog read it (`BotDeleteRead.seen`). */
  | "messages"
  /** Removing files was asked for a bot whose folder can't be offered for removal. */
  | "files";

/**
 * How a delete went. `listed` is what an `agents.list` read after it says: the bot is still
 * listed, it isn't, or nothing can be said (null: the read failed, wasn't whole, or a newer list
 * had been read since). Only the gateway's own answer names paths.
 */
export type BotDeleteOutcome =
  /** Nothing was sent: what the dialog showed is no longer what the gateway has. */
  | { kind: "changed"; reason: ChangedReason; read: BotDeleteRead }
  /**
   * Nothing was sent, for a reason before the delete: access, another delete under way, another
   * gateway or connection, or a bot list that couldn't be read. The only refusal that proves it.
   */
  | { kind: "not-sent"; message: string }
  /**
   * Nothing was sent: the bot list read just before wasn't whole, or a newer one had been shown
   * since. It decides nothing and hands back no facts; the dialog reads again.
   */
  | { kind: "unread"; message: string }
  /**
   * The request left the host, and no `ok: true` for the bot came back: no answer, an error of
   * any kind, or another answer. Only reading the list follows.
   */
  | {
      kind: "unconfirmed";
      message: string;
      deleteFiles: boolean;
      listed: boolean | null;
      listedAs?: string;
    }
  /**
   * The gateway removed the bot from its settings and refused the rest: its cleanup is unfinished
   * (OpenClaw 2026.11 and later, "deletion cleanup is still pending"). `again` after Finish
   * removing; `conversations` when its stored conversations are what is left; `detail` is the
   * gateway's message, the home folder shortened.
   */
  | {
      kind: "unfinished";
      deleteFiles: boolean;
      again: boolean;
      conversations: boolean;
      failed: FailedPath[];
      failedOmitted: number;
      detail: string;
      listed: boolean | null;
      listedAs?: string;
    }
  /** Finish removing ended it: what was left is gone, or nothing was left to remove. */
  | { kind: "finished"; nothingLeft: boolean }
  /** The gateway answered `ok: true` for the bot asked about: the one evidence of a delete. */
  | {
      kind: "answered";
      deleteFiles: boolean;
      removedBindings: number;
      removed: DeletedPath[];
      /** Paths past `MAX_DELETE_PATHS`: moved to the Trash, and already gone. */
      removedOmitted: number;
      missingOmitted: number;
      failed: FailedPath[];
      failedOmitted: number;
      purgeFailed: boolean;
      /**
       * On the engine, where a bot deleted for good left its folder: the person's Trash on the
       * engine's computer, or deleted. Absent when the engine didn't say.
       */
      folder?: "trash" | "deleted";
      listed: boolean | null;
      /**
       * With `listed`, the name the gateway gives the bot it lists under this id: a list read
       * establishes only that some bot has the id, not that it is the one deleted.
       */
      listedAs?: string;
    };

/**
 * How Undo of a delete went. `refused`: the bot stays deleted as it was, or, when the answer was
 * lost, nothing says yet. `again`: it may be tried again. `answered`: it may, although the engine
 * itself said that the bot isn't back; without it, it was never sent or never answered.
 */
export type BotRestoreOutcome =
  /** `name`: what it is called now, where another bot took its name meanwhile. */
  | { kind: "restored"; name?: string }
  | { kind: "refused"; message: string; again: boolean; answered?: true };

/** Whether an answer leaves something to clean up: a path not moved or task records not cleared. */
export const partialCleanup = (outcome: BotDeleteOutcome): boolean =>
  outcome.kind === "answered" &&
  (outcome.failed.length > 0 || outcome.failedOmitted > 0 || outcome.purgeFailed);

/** Whether the folder can be offered for removal: off for a bot with no creation record. */
export const canRemoveFolder = (read: Pick<BotDeleteRead, "folder" | "createdAt">): boolean =>
  read.folder === "own" && read.createdAt !== null;

/** What confirms deleting a bot with this name; `name` whole, null when the gateway gives none. */
export function confirmTargetOf(name: string | null, botId: string): ConfirmTarget {
  if (name === null) return { text: botId, by: "unnamed" };
  if (
    name.length > MAX_SHOWN_NAME_CHARS ||
    /[\p{Cc}\u2028\u2029]/u.test(name) ||
    // A lone surrogate draws as a replacement character that nothing typed can match.
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(name)
  )
    return { text: botId, by: "untypable" };
  return { text: name.trim(), by: "name" };
}

/**
 * The digest of a bot's whole name, null for none. Its JSON form is hashed, so no two names share
 * one: a lone surrogate, which UTF-8 can't carry, is kept as its escape.
 */
export const nameDigestOf = (name: string | null): string =>
  sha256Hex(utf8Bytes(JSON.stringify(name)));

/** Whether what was typed confirms: exact, case and all, with spaces around it ignored. */
export const confirmMatches = (typed: string, target: ConfirmTarget): boolean =>
  typed.trim() === target.text;

/** The apps that go with a bot or a chat because nobody saved them, as the engine said it. */
export type UnsavedApps = { unsavedApps?: number; unsavedAppIds?: string[] };

/** What a question said of the apps that go, to send back with the delete. */
export const reviewedAppsOf = ({ unsavedApps, unsavedAppIds }: UnsavedApps) => ({
  ...(unsavedApps && { reviewedApps: unsavedApps }),
  ...(unsavedApps && unsavedAppIds && { reviewedAppIds: [...unsavedAppIds] }),
});

/** Whether the same apps go now as a question said: by their number where one names none. */
export const sameApps = (said: UnsavedApps, now: UnsavedApps): boolean =>
  (said.unsavedApps ?? 0) === (now.unsavedApps ?? 0) &&
  (now.unsavedAppIds ?? []).every((id) => said.unsavedAppIds?.includes(id) ?? true);

/** What of a read the dialog showed, to send back with the delete. */
export const reviewOf = (read: BotDeleteRead): BotDeleteReview => ({
  ...reviewedAppsOf(read),
  nameDigest: read.nameDigest,
  createdAt: read.createdAt,
  workspace: read.workspace,
  folder: read.folder,
  sharedWith: [...read.sharedWith],
  sharedOmitted: read.sharedOmitted,
});
