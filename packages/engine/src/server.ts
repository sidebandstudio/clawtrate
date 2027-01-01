import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { ASK_FIRST_TOOLS, asksHeld, ASKS_HELD, DECLINES } from "@clawtrate/agents";
import { ENGINE_UNCONFIRMED } from "@clawtrate/core";
import { FOLLOW_LOOK_MS, type AgentWork, type SubscriptionLook } from "./agents/setup.ts";
import {
  appSettingChange,
  isAppSettingKey,
  putAppSettingBack,
  type AppCarrier,
  type AppRequests,
} from "./app-settings.ts";
import {
  type ComputerCarrier,
  type ComputerRequests,
  THIS_COMPUTER,
  UNNAMED_ACTIONS,
} from "./computer-requests.ts";
import { computerNames } from "./computer-names.ts";
import { COPIED_CALLS, COPIED_OWNER_CALLS, copiedRefusal } from "./copied.ts";
import type { DirectRequest } from "./bots/work.ts";
import { CHANGED, reviewGuard } from "./checkins/commands.ts";
import type { CheckFiles } from "./checkins/scheduler.ts";
import { reviewTeam } from "./checkins/team-create.ts";
import type { ListedCheckIn, ShownCheckIn } from "./checkins/state.ts";
import {
  createDevices,
  deviceCalls,
  type Caller,
  type Redeemed,
  type WaitForYes,
} from "./devices/devices.ts";
import { widgetPushes, type WidgetsFor } from "./devices/widget-pushes.ts";
import { briefOf } from "./devices/brief.ts";
import { type CantAskYet, forOthers, notYetLine } from "./bots/ask-words.ts";
import { askedOnce } from "./bots/can-ask.ts";
import { botChangers, botChanges, isOwnersLine } from "./bots/changes.ts";
import { deletedBots } from "./bots/deleted.ts";
import {
  asMessage,
  BotError,
  FILE_HELD,
  FILE_MAY_BE_HELD,
  SETTINGS_UNVERIFIED,
} from "./bots/files.ts";
import { sameSaveBot, type SaveCheck, withSaveCheck } from "./memory/index.ts";
import type { DiskNames } from "./bots/index.ts";
import { nameInLine } from "./bots/make.ts";
import type { OwnSkills } from "./bots/own-skills.ts";
import { isOwnSkillKey, putSkillBack } from "./bots/skill-changes.ts";
import {
  markFromTerminal,
  markRequests,
  type MarkEnd,
  type MarkTalk,
  type MarkWays,
  type TerminalWay,
} from "./devices/mark.ts";
import { cancelInvite, deviceFor, inviteFrom, mayInvite, peopleList } from "./devices/invites.ts";
import { PEOPLE, PEOPLE_OFF, PEOPLE_REQUESTS } from "./devices/people-on.ts";
import { isTheirMark, marksFor, reactionsFor } from "./devices/own-marks.ts";
import type { KeptReaction } from "./tasks/marks.ts";
import { sharedCheck, toldWay } from "./devices/sudo-check.ts";
import {
  MAIL_UNSEEN,
  mailRefused,
  peopleOn,
  seesMail,
  shown as personShown,
  viewerShown,
  type Viewer,
} from "./devices/people.ts";
import {
  chatFor,
  archivable,
  unreadFor,
  answersFor,
  hitsFor,
  movedFor,
  isAccountsOff,
  isToldApart,
  lineFor,
  failureFor,
  movedLineFor,
  namesComputer,
  sentLineFor,
  cantWrite,
  notTheirs,
  notWritten,
  routineFor,
  putFor,
  waitsElsewhere,
  whoseMessages,
  whoseRoutine,
} from "./devices/whose.ts";
import { RUN_TAKES_NO_ANSWER, unmarkedChanges, writesIn, type Writer } from "./devices/writes.ts";
import { tells } from "./devices/waits.ts";
import type { ListedRun } from "./checkins/state.ts";
import { heldOfRead } from "./checkins/reads.ts";
import { teamCheck } from "./checkins/team-check.ts";
import type { UnreadRoutine } from "./checkins/unread.ts";
import {
  answerableApproval,
  createPushNotifier,
  pushAllowed,
  pushKindOf,
  type PushKind,
  type PushMoment,
} from "./devices/push.ts";
import {
  ALLOW_REFUSED,
  ANSWER_REFUSED,
  CANT_ASK_REFUSED,
  doesOwners,
  mayAllow,
  OWNER_ALLOWS,
  OWNER_DOES,
  roleRefusal,
  runsComputer,
  scopesFor,
  standingOf,
  UNCLAIMED_KINDS,
  type Standing,
} from "./devices/roles.ts";
import {
  accountsClosedTo,
  cardAsked,
  closedEvent,
  closedHeld,
  closedItem,
  saysAccounts,
  settlesAccounts,
} from "./devices/accounts.ts";
import { createKeyWay, KEY_PATH } from "./key-way.ts";
import { noKeyOf, type EngineKey } from "./lan/key.ts";
import { LAN_HOST, type Lan } from "./lan/lan.ts";
import { readHelp, type HelpThere } from "./help.ts";
import { unsavedOf } from "./apps/apps.ts";
import { APPS_OFF } from "./apps/on.ts";
import { compiledSources } from "./apps/source.ts";
import type { KeptAppSource } from "./apps/reads.ts";
import type { HelpReach } from "./tools/check-bot.ts";
import { FOLLOW_PAGE } from "./log.ts";
import { MOVED_LIMITS } from "./move.ts";
import type { EngineRecord } from "./record.ts";
import { NOT_IN_TASK } from "./tools/files.ts";
import { answersReply } from "./tools/record.ts";
import { MCP_PATH, type ToolEndpoint } from "./tools/server.ts";
import type { Live, LivePiece } from "./turns/live.ts";
import type { LimitNear } from "./turns/limit-near.ts";
import type { LoadingTasks } from "./turns/loading.ts";
import { mayBeSettled, MESSAGE_NOT_SETTLEABLE } from "./turns/settle.ts";
import type { KeptWork } from "./keep-work.ts";
import {
  allowedBy,
  heldAsMembers,
  startedAsMember,
  takenInWork,
  type From,
} from "./turns/speaker.ts";
import type { Tunnel } from "./tunnel/tunnel.ts";
import type { EngineUpdates } from "./update-calls.ts";
import { answerForKinds, listsByKind, shellForKinds } from "./kinds-view.ts";
import {
  cardFile,
  sentTo,
  T3_CARD_ELSEWHERE,
  viewCheckIns,
  viewEvent,
  viewHeld,
} from "./older-view.ts";
import { withCommands } from "./turns/command-does.ts";
import { isRefusedWrite } from "./schema.ts";
import type {
  Command,
  CommitResult,
  FollowResult,
  Payload,
  Snapshot,
  StateView,
  StoredEvent,
} from "./types.ts";
import {
  AGENT_NAMES,
  AGENTS,
  ANSWER_TOO_LARGE,
  CALL_DROP_MS,
  callSettleIdOf,
  isCallSettleId,
  isCallStartId,
  isKnown,
  isMessageSendId,
  isMessageSettleId,
  isOffered,
  isSettleId,
  isStartId,
  KINDS_READ_UNNAMED,
  KNOWN_AGENTS,
  LINK_NOT_YOURS,
  SETTING_UNDO_UNFINISHED,
  settleIdOf,
} from "./wire/frames.ts";
import { CALLS, CALLS_OFF } from "./calls/on.ts";
import { CALL_NOT_SETTLEABLE, CALL_NOT_YOURS, callNamed } from "./calls/record.ts";
import { shownGoogle } from "./connections/google-models.ts";
import { connectedAccounts } from "./connections/record.ts";
import {
  answersInWords,
  arrivingAwayLine,
  arrivingFromTwoLine,
  DECLINE,
  MAIL_SEND,
  STILL_ARRIVING,
  waitsForWords,
} from "./turns/commands.ts";
import { isOfImport } from "./import/record.ts";
import { NOT_SETTLEABLE } from "./import/started.ts";
import { ENGINE_VERSION } from "./version.ts";
import {
  decodeClientFrame,
  ENGINE_PROTOCOL,
  MAX_ANSWER_BYTES,
  MAX_CLIENT_FRAME_BYTES,
  type ClientFrame,
  type RefusedReason,
  type RequestAction,
  type SettingChange,
  type BotTeamAskedList,
  type BotTeamEntries,
  type WeekLimitRefused,
  type Scope,
  type ServerFrame,
} from "./wire/protocol.ts";
import type {
  AgentRequest,
  AgentState,
  HelpAnswer,
  ShellAgent,
  AskEndKind,
  RefusalKind,
  BotAgent,
  BotPurged,
  Call,
  CanAsk,
  CopiedState,
  DevicePaired,
  AppRecord,
  GoogleOffer,
  Message,
  Sharing,
  ShellLan,
  ShellBot,
  ShellMachine,
  ShellServiceLinks,
  ShellTask,
  ShellTunnel,
  Task,
  Turn,
  WorkItem,
} from "./wire/frames.ts";
import {
  callScope,
  commandScope,
  credentialScopes,
  FOLLOW_SCOPE,
  readScope,
} from "./wire/scopes.ts";
import { markOf, marksIn, sinceHeld } from "./shell-marks.ts";
import type { MachineHub, MachineLink } from "./remote.ts";
import { isComputerName, type NotPutBack, putNameBack, renameOf } from "./computer-renames.ts";
import { cardSetting, settingCommand } from "./setting-changes.ts";
import {
  DEVICE_NAME,
  isDeviceNameKey,
  type PairedDevices,
  putDeviceNameBack,
} from "./device-changes.ts";
import { settingKey } from "./setting-written.ts";
import { EngineClosingError, REPORT_ID_PREFIX } from "./worker.ts";
import { faultLog, faultWords } from "./fault.ts";
import { NothingKept } from "./nothing-kept.ts";

/** A socket with more than this waiting behind the frame going out is closed. */
export const MAX_BUFFERED_BYTES = 8 * 1024 * 1024;
/** Above the stream's high water mark, so a blocked follow always gets a drain (#5913). */
const FOLLOW_BELOW_BYTES = 1024 * 1024;
const MAX_PENDING_PER_TASK = 3;
/** Why a yes to an email or a draft isn't taken while the bot's settings file can't be opened. */
const cardHeld = (email: boolean): string =>
  `Clawtrate couldn't open this bot's settings file, so ${email ? "the email was not sent" : "no draft was saved"}. Close any program using it, then try again.`;
/** Events that change only the message or run they name. */
const CHANGES_ONE: ReadonlySet<string> = new Set([
  "bot.message",
  "message.reacted",
  "request.answered",
  "request.changed",
  "request.closed",
  "request.skipped",
  "turn.ended",
]);
/**
 * A frame longer than this goes in pieces of as many characters to an app that joins them
 * (`connection.understands` with `parts`): each is a sign that the engine is still there.
 */
export const PART_CHARS = 64 * 1024;
/**
 * A list taken in parts (`follow` with `pages`) comes about this many characters of its rows at a
 * time: under two seconds at 200 kbit/s, and with the rest of the shell still one frame.
 */
export const SHELL_PART_CHARS = 40 * 1024;
/**
 * The next part is twice as long when the app had the last one and asked on in this time, so a long
 * list takes few parts on a fast connection. Any slower, and it is `SHELL_PART_CHARS` again.
 */
const QUICK_PART_MS = 300;
/**
 * A reply's pieces go to a window at most this often (#7204), each the whole text so far. The Mac's
 * chat shows only that it is being written; the iPhone's draws the words, in these steps.
 */
export const LIVE_EVERY_MS = 100;
/** How often at most the apps are told to read a bot's memory, skills and given files again. */
const FILES_EVERY_MS = 1000;
/** A `task.live` piece for a socket with more than this waiting is dropped; the stored text follows. */
export const MAX_LIVE_BUFFERED_BYTES = 64 * 1024;
/** Until `hello` is accepted, `ws` closes the socket (1009) on a frame longer than this. */
export const MAX_HELLO_BYTES = 4096;
/** After `hello`, past this `ws` closes the socket (1009) unread; between the two it is refused. */
export const HARD_FRAME_BYTES = 4 * MAX_CLIENT_FRAME_BYTES;
/** The owner's secret is at least this long. */
export const MIN_SECRET_CHARS = 32;
/** And has at least this many different characters. */
export const MIN_SECRET_DISTINCT_CHARS = 16;
/** A device that waits for a yes is told so by then, also when the system is slow about its account. */
export const WAIT_TOLD_MS = 2_000;
/** A socket that has not said `hello` by then is closed. */
export const HELLO_DEADLINE_MS = 10_000;
/**
 * Sockets that have not said `hello` yet, for each way in (loopback and the tunnel, then the local
 * network's listener); past this, an upgrade by that way is answered 503.
 */
export const MAX_PENDING_SOCKETS = 16;
export { MAX_ANSWER_BYTES };
/** `close()` waits this long for a peer to answer its close before cutting the socket. */
export const CLOSE_GRACE_MS = 1000;
/**
 * Every socket is sent the protocol's own ping this often. One that has sent nothing since the last,
 * neither the answer nor any frame, is cut at the next, so a device frozen in the background stops
 * counting as connected; one still taking a large frame of ours (what waits to go out to it has gone
 * down) is given another interval.
 */
export const PING_INTERVAL_MS = 30_000;

/** Bound the number of request bodies kept while another program holds a file. */
const MAX_WAITING_SAVES = 32;
const SAVE_WAITING = "Another save is still waiting for this file. Try again.";
/**
 * An answer while an installer is about to end this engine. Question and ordinary approval cards show
 * these words, in older apps too. A Mac or PC's email, draft and blocked-Mac cards show a general line
 * of their own. An approval's notification on an iPhone says that it still waits, or in older apps,
 * wrongly, that it was answered or is no longer waiting.
 */
export const ANSWER_AFTER_UPDATE = "Clawtrate is updating. Try again in a moment.";
interface FileSave {
  connection: Connection;
  keys?: Set<string>;
  archive?: string;
  sameBot?: () => boolean;
  notesFor?: { id: string; createdAt: number };
  retries: number;
  cancel?: () => void;
}

/** Recheck a delayed save and reserve all files it will change before writing any of them. */
function checkSave(save: FileSave, saves: Set<FileSave>): SaveCheck {
  return {
    bot(place, botId) {
      if (save.retries > 0) return save.sameBot?.() === true;
      save.sameBot = sameSaveBot(place, botId);
      return true;
    },
    notes(task) {
      // A retry must not turn a deleted chat's edit into a new personal file.
      if (!save.retries) {
        if (task) save.notesFor = { id: task.id, createdAt: task.createdAt };
      } else if (save.notesFor?.id !== task?.id || save.notesFor?.createdAt !== task?.createdAt) {
        if (save.notesFor)
          throw new BotError("not-found", "this chat was deleted. Your changes weren't saved");
        throw new BotError("changed", "this file now belongs to a chat");
      }
    },
    candidates(keys, archive) {
      if (!save.keys) {
        save.keys = new Set(keys);
        if (archive) save.archive = archive;
      }
      return save.keys;
    },
    reserve(key, archive) {
      save.keys = new Set([key]);
      if (archive) save.archive = archive;
      else delete save.archive;
      for (const earlier of saves) {
        if (earlier === save) break;
        const blocks = (file: string) => earlier.keys?.has(file) || earlier.archive === file;
        if (blocks(key) || (archive && blocks(archive)))
          throw new BotError("unavailable", asMessage(SAVE_WAITING));
      }
    },
  };
}

/** Saving a skill first reads its file to keep the rest of the front matter. */
function savesFile(frame: ClientFrame & { t: "read" | "call" }): boolean {
  if (frame.t === "read") {
    const { name } = frame.payload;
    return frame.kind === "bot.file" && typeof name === "string" && name.startsWith("skills/");
  }
  return (
    frame.kind === "bot.file.write" ||
    frame.kind === "bot.memory.item" ||
    frame.kind === "bot.memory.edit" ||
    frame.kind === "bot.memory.remove" ||
    frame.kind === "bot.memory.put-back" ||
    frame.kind === "bot.memory.import" ||
    frame.kind === "bot.memory.undo-import" ||
    frame.kind === "bot.memory.add" ||
    frame.kind === "bot.memory.write" ||
    frame.kind === "profile.memory.item" ||
    frame.kind === "profile.memory.edit" ||
    frame.kind === "profile.memory.remove" ||
    frame.kind === "profile.memory.put-back" ||
    frame.kind === "profile.memory.add" ||
    frame.kind === "profile.memory.write"
  );
}

/** The time and the timers the server uses; tests pass one they move by hand. */
export interface ServerClock {
  now(): number;
  /** Calls `fn` after `ms`; what it returns cancels that. */
  after(ms: number, fn: () => void): () => void;
}

const SYSTEM_CLOCK: ServerClock = {
  now: Date.now,
  after(ms, fn) {
    const timer = setTimeout(fn, ms);
    timer.unref();
    return () => clearTimeout(timer);
  },
};

/** A bot's agent, and the machine it works on, if it isn't this one. */
interface WhereItRuns {
  readonly id: string;
  readonly agent: string;
  readonly worksOn?: string | null | undefined;
}

export interface EngineServerOptions {
  skillSamples?: boolean;
  record: EngineRecord;
  /** Takes a Stop the record refused (`TurnRunner.stopUnsaved`): whether it stopped anything. */
  stopUnsaved?: (command: Command) => boolean;
  /** Gives every scope; at least `MIN_SECRET_CHARS` long. Never logged, never sent. */
  ownerSecret: string;
  host?: string;
  /** The ids of a routine's files whose bytes are gone, of those not known to be; none without it. */
  lostFiles?: CheckFiles;
  /** The engine's own key: `/key` answers with it, and every `welcome` names it. */
  key?: EngineKey;
  /** 0, the default, lets the system pick. */
  port?: number;
  /** The computer the engine runs on, said in every `welcome`; left out when unknown. */
  computer?: { host: string; os: string; arch: string };
  /** The desktop app runs this engine, so it stops as Clawtrate closes; said with `computer`. */
  withApp?: boolean;
  /** An installed app can accept a bot grant without sharing a viewer. */
  macComputer?: true | "access";
  virtualScreen?: true;
  /** Whether calls can be started here: `CALLS`, and only a test says otherwise. */
  calls?: boolean;
  /** Whether the people of a shared engine are managed here: `PEOPLE`, and only a test says otherwise. */
  people?: boolean;
  /** How far apart a growing reply's pieces go: `LIVE_EVERY_MS`, and only a test says otherwise. */
  liveEveryMs?: number;
  /** Said in the local owner's `welcome` alone, with or without an account. */
  google?: GoogleOffer;
  /** Origins let in besides the server's own. A socket from a browser page sends one. */
  allowedOrigins?: readonly string[];
  /**
   * The `Host` headers answered; any other upgrade is refused first. By default the loopback
   * names with the server's port.
   */
  allowedHosts?: readonly string[];
  /** One a read kind, besides the record's own; a kind with none is refused. */
  readers?: Readonly<Record<string, DirectRequest | DirectCall>>;
  /** One a call kind; a kind with none is refused. One that returns a promise answers when it settles. */
  callers?: Readonly<Record<string, DirectRequest | DirectCall>>;
  clock?: ServerClock;
  /** What a socket has waiting to go out; tests pass their own. */
  bufferedAmount?: (socket: WebSocket) => number;
  /** What streams but is not stored, sent as `task.live` to the followers of its task. */
  live?: Live;
  /** The tasks the shell shows as waiting for the person's tools to load. */
  loading?: LoadingTasks;
  /** The minutes the shell shows before a run's time limit, to an app that asks (`limitIn`). */
  near?: LimitNear;
  /** The tools for agents, answered at `/mcp`; told the address once the server listens. */
  tools?: ToolEndpoint;
  /**
   * The agents' programs as last looked at, sent in the shell, which is sent again on a change; told
   * when a client follows the shell, which is when they are first looked at.
   */
  programs?: Pick<AgentWork, "list" | "signInOf" | "subscribe" | "followed" | "endSignInsBy">;
  /**
   * Whether a bot on the agent can be held to it, undefined while that isn't known
   * (`knownToAskEveryTime` in `agents/setup.ts`); absent, any can.
   */
  canAskEveryTime?(agent: string): boolean | "needs-update" | undefined;
  /** Whether a bot's agent can't ask before changes where it works yet. */
  cantAskYet?: CantAskYet;
  /** The same of its program as it is now in the bot's folder, asked again unless it was a yes. */
  canAskEveryTimeNow?(agent: string, botId: string): Promise<boolean>;
  /** What each bot can be made to ask about first, for one shell (`bots/can-ask.ts`). */
  canAsk?(): (bot: ShellBot) => CanAsk;
  /** How well what is on each bot's list holds, the same way. */
  askStatus?(): (bot: ShellBot) => ShellBot["askStatus"];
  /** Told in the shell: the engine runs under its own service, whether or not Clawtrate is open. */
  runsOnItsOwn?: boolean;
  /**
   * Tailscale as last looked at, sent in the shell as `programs` is. While its entry serves the
   * engine, its host lets in device sessions as a code's host does, and a code the owner makes
   * without a host carries it.
   */
  tunnel?: Pick<Tunnel, "shell" | "deviceShell" | "subscribe" | "followed" | "host" | "freshHost">;
  /**
   * The engine's listener on the local network, sent in the shell. What comes in by it passes this
   * server's checks as a device only; a code the owner makes without a host while it listens is for
   * it, and `sharing.off` turns it off.
   */
  lan?: Pick<Lan, "attach" | "hosts" | "shown" | "shell" | "subscribe" | "off" | "retry">;
  /** Slack and Discord, sent in the shell as each person may see them (`chat/service.ts`). */
  serviceLinks?: {
    shown(from: From | undefined): ShellServiceLinks | undefined;
    subscribe(changed: () => void): () => void;
  };
  /** Whether this computer joined another engine, and its move there, sent in the shell. */
  ownWork?: Pick<KeptWork, "shell" | "subscribe">;
  /** Whether the engine's own update waits for turns before its restart, sent in the shell. */
  updates?: Pick<EngineUpdates, "waits" | "subscribe">;
  /** Whether an installer is about to end this engine, so no answer is taken (`Engine.pauseRuns`). */
  answersHeld?(): boolean;
  /** While this engine is a copy whose bots don't work here: sent in the shell, and it changes nothing. */
  copied?: {
    state(): CopiedState | undefined;
    from(): string | undefined;
    phones(): boolean;
    subscribe(changed: () => void): () => void;
  };
  /** The bots' own skills, for the Undo of a bot's change to one. */
  skills?: OwnSkills;
  /** A device session has been made or has ended. */
  sessionsChanged?: () => void;
  /**
   * The sender that notifies a device with a push address and no socket open of a question, an
   * approval, or a turn's end; none sends nothing. `log` is told a fixed line when one fails.
   */
  push?: { url: string; log?: (line: string) => void; widgets?: WidgetsFor };
  /** Told a line when the engine itself fails at a request (`faultLog`). */
  log?: (line: string) => void;
  /** Runs turns on the machines bots work on, over each one's socket; without it none runs. */
  machines?: MachineHub;
  /** Which names of files the disk its bots are on holds. */
  diskNames?: () => DiskNames;
  /** When a device that joins with a code from the control socket waits for a yes (`WaitForYes`). */
  waitForYes?: WaitForYes;
  /**
   * Sent with `join.waiting`: what the administrator types to let a device in with no yes. Not from
   * an account known not to be an administrator (`markAdministrator`), whose `sudo` runs nothing.
   */
  administratorCommand?: string;
  /** Where no app holds the owner's credential: what the person types there to turn sharing off. */
  sharingOffCommand?: string;
  /** The standalone engine's platform. On Linux there is no desktop app to open. */
  platform?: NodeJS.Platform;
  /**
   * Whether the administrator's Terminal can confirm a device as the owner's own here, asked anew
   * each time (`pair --mine`); with none, it can't. `markProgram` is the program they run then, by
   * its absolute path.
   */
  markTerminal?: () => Promise<TerminalWay>;
  /** Whether the bots' account is an administrator here; undefined where that can't be told. */
  markAdministrator?: () => Promise<boolean | undefined>;
  markProgram?: string;
  /** Get help's: whether the engine's computer is almost out of space (`help.ts`). */
  lowOnSpace?: () => boolean | undefined;
  /**
   * The owner's apps that carry out a change to their computers (#3873): a connection joins with
   * `connection.understands { computers: true }` and answers with `computers.answer`.
   */
  computers?: ComputerRequests;
  /**
   * The settings the app keeps on its own device, for a bot the person asked from it (#3873): a
   * connection joins with `connection.understands { appSettings }` and answers with
   * `app-settings.answer`.
   */
  appSettings?: AppRequests;
}

type Answered =
  | { value: unknown }
  | {
      refused: string;
      kind?: AskEndKind | RefusalKind;
      connectionId?: string;
      botIds?: string[];
      oldest?: string;
      through?: number;
    };
/** A call answered once its work ends; `signal` aborts when its socket closes first. */
export type DirectCall = (
  payload: Payload,
  signal: AbortSignal,
  /** Who asked: a device session, or the owner (none, or no `deviceId`). */
  caller?: Caller,
) => Promise<Answered>;

export interface EngineServer {
  port: number;
  /** Stops accepting and closes every socket; the record stays open. */
  close(): Promise<void>;
  /** Notifies the devices of one person that have no socket open, of a moment of their own. */
  notifyPerson(personId: string, taskId: string, kind: PushKind, brief?: string): void;
  /** Whether this start runs nothing yet, for the shell to say (`runsHeld`). */
  holdRuns(on: boolean): void;
  /** The devices paired with the engine and its sharing, for the tools that change them. */
  readonly pairedDevices: PairedDevices;
  /** What a bot's `check_bot` looks at besides the programs, as `help.check` does. */
  readonly help: HelpReach;
  /** The last error a command threw or a socket was closed for; a client is told only that it failed. */
  readonly lastError: unknown;
  /** The calls the owner makes on devices and the tunnel, and what the shell says of both. */
  readonly owner: ServerOwner;
}

/** What the person at this computer may do without a socket of the server's own. */
export interface ServerOwner {
  /**
   * Answered when its work ends; `signal` aborts when whoever asked has gone. A code is for the
   * control socket, unless `byAdministrator` says the computer's administrator asked for it.
   */
  call(
    kind: OwnerCall,
    payload: Payload,
    signal: AbortSignal,
    byAdministrator?: boolean,
  ): Promise<Answered>;
  sharing(): Sharing;
  /** The tunnel as last looked at; undefined for an engine without one. */
  tunnel(): ShellTunnel | undefined;
  /** The host the tunnel serves the engine at, after a look when the last one is old. */
  tunnelHost(): Promise<string | undefined>;
  /** The engine on the local network; undefined for an engine that cannot listen there. */
  lan(): ShellLan | undefined;
  /**
   * Whether a device that gives a code made now for the control socket will wait for a yes that a
   * device already connected may give.
   */
  codeWaits(): boolean;
  /**
   * What to use in place of a code made now for the control socket, where the device that gives it
   * would wait and none may say yes: `app`, when `byApp` and a connected app on this computer may
   * make one, as those never wait; `account`, where the bots' account is known not to be an
   * administrator's; else the administrator's command. With no command to give, `administrator`
   * where the account is known to be one, and `nobody` where that isn't known. Undefined while a
   * code from there is as good.
   */
  codeInstead(byApp: boolean): Promise<string | undefined>;
  /** Why the engine has no key for a device to check; undefined while it has one. */
  noKey(): string | undefined;
  /** Talks with `pair --mine` on the administrator's own socket until it ends (`devices/mark.ts`). */
  markFromTerminal(talk: MarkTalk): void;
}

export type OwnerCall =
  | "device.code.create"
  | "sharing.off"
  | "tunnel.on"
  | "tunnel.off"
  | "lan.on"
  | "lan.off"
  | "key.renew"
  | "copied.answer";

/** The call by which a connection says what its app understands, before a task is sent to it. */
const UNDERSTANDS = "connection.understands";
/** The Undo calls, whose sentence for an Undo that didn't finish every app knows. */
const UNDO_CALLS: ReadonlySet<string> = new Set([
  "bot.skill.undo",
  "bot.setting.undo",
  "computer.level.undo",
]);

// Earlier apps know "unknown" means the program is there but its readiness is unclear.
// Keep the subscription's separate plan evidence. Never report a missing sign-in.
function earlierSignIn<T extends { state: AgentState } | undefined>(row: T): T {
  return row?.state === "needs-plan" ? { ...row, state: "unknown" } : row;
}

function earlierPlanAnswer(kind: string, value: unknown): unknown {
  if (kind === "agents.look") {
    const look = value as SubscriptionLook | { agents: ShellAgent[] };
    return "agents" in look
      ? { ...look, agents: look.agents.map(earlierSignIn) }
      : earlierSignIn(look);
  }
  if (kind === "help.check") {
    const help = value as HelpAnswer;
    const computer = help.bot?.computer;
    return {
      ...help,
      agents: help.agents.map(earlierSignIn),
      ...(computer?.program === "needs-plan" && {
        bot: { ...help.bot, computer: { ...computer, program: "unknown" } },
      }),
    };
  }
  return value;
}

/** The call by which a connection says no one reads a task it follows, or reads it again. */
const UNSEEN = "task.unseen";
const PRESENT = "task.present";
/** Whether `kind` is a command or a read of apps, which a build without them refuses (`apps/on.ts`). */
const isOfApps = (kind: string): boolean => kind.startsWith("app.") || kind === "apps.removed";
/** How long somebody counts as at a chat after the connection last said so (`task.present`). */
const PRESENT_MS = 45_000;
/** The call by which a carrier says what it did with a request the engine sent it (#3873). */
const COMPUTERS_ANSWER = "computers.answer";
/** The same, for a request about the app's own settings. */
const APP_SETTINGS_ANSWER = "app-settings.answer";
/** The most an app may name with `computerActions` or `appSettings`, and the longest name of one. */
const MAX_ACTIONS_NAMED = 32;
const MAX_ACTION_CHARS = 64;

/** `own`: the engine's, for an app that didn't ask. */
type TaskFollow = Extract<ClientFrame, { t: "follow"; stream: "task" }> & { own?: true };
type PendingReply =
  | TaskFollow
  | Extract<ClientFrame, { t: "read" }>
  | { pieces: string[]; out?: () => void; eventsFor?: string };

interface Connection {
  /** A cursor belongs to one socket, including across reconnects of the same device. */
  inventoryKey: string;
  socket: WebSocket;
  /** Set once refused: it no longer holds a pending place. */
  refused: boolean;
  /** Undefined until a `hello` is accepted. */
  scopes: readonly Scope[] | undefined;
  /** The device session it said hello with; undefined for the owner. */
  deviceId: string | undefined;
  /** The `Host` it came in by, and whether only a device session may use it. */
  host: string;
  deviceHost: boolean;
  /** It came in by the listener on the local network (its `host` is then `LAN_HOST`). */
  lan: boolean;
  shell: boolean;
  /** The answer sent in an unclaimed device's empty shell, if it asked for one. */
  unclaimedMark?: boolean;
  /** Its shells carry the bot teams: it asked for them (`follow`). */
  botTeams: boolean;
  /** And the apps, which it asked for too. */
  apps: boolean;
  /** Earlier clients try to open a chat even for an app with no bot. */
  appsStay: boolean;
  widgets: boolean;
  widgetVersion: number | undefined;
  /** After a whole shell it is sent only the tasks that changed: it asked for that (`follow`). */
  changes: boolean;
  /** Each task it holds as text, while it is sent only what changed; none before the first shell. */
  rows: ReadonlyMap<string, string> | undefined;
  /** The marks of the tasks it holds from before, until its first shell; undefined when it takes none. */
  holds: string | undefined;
  /** How many shells it was sent since the whole one (`ShellChanges`). */
  nth: number;
  /** The tasks it was sent of a list it takes in parts; undefined once it has all, or takes it whole. */
  part: Set<string> | undefined;
  /** It asked for the next part. */
  more: boolean;
  /** How many characters of rows that part has, and when the one before was sent. */
  room: number;
  partAt: number;
  /** The record's sequence as it began to follow: a task with a later one is news, not a rest. */
  since: number;
  /** The tasks in which a run ended or a request opened since the last of them. */
  news: Set<string>;
  /** Last sequence sent, or the follows still waiting for their page or replay. */
  tasks: Map<string, number | TaskFollow[]>;
  /** Each followed task's unfollow of `live`. */
  live: Map<string, () => void>;
  /**
   * The tasks it said no one reads (`task.unseen`), such as a chat held open out of sight: its
   * follow of one leaves a reply in it unread.
   */
  unseen: Set<string>;
  /** The task its last frame followed: one it only holds is said to be unseen in the next. */
  opened: string | undefined;
  /** The task whose chat it said somebody is at (`task.present`), and until when that holds. */
  present: { taskId: string; until: number } | undefined;
  /**
   * It asked for the minutes before a run's time limit (`connection.understands` with `limitIn`);
   * no other is sent them. Only the shell carries them, so it may change at any time.
   */
  limitIn: boolean;
  /** It said it joins the pieces of a long frame (`connection.understands` with `parts`). */
  parts: boolean;
  /** Bytes waiting at last look, and how many at the front are still going out. */
  buffered: number;
  inFlight: number;
  /** Follows and replies in arrival order, each with its size in bytes. */
  pending: Map<PendingReply, number>;
  pendingBytes: number;
  refreshes: Map<string, number>;
  /** A shell is on its way out, and whether something changed since: then the newest goes next. */
  shellOut: "no" | "out" | "out, changed since";
  /** Aborts when the socket closes: a call still running for it is ended. */
  gone: AbortController;
  /** Whether the socket has sent anything since the last ping (its answer or a frame), or had none yet. */
  answered: boolean;
  /** What waited to go out to it when it was last pinged. */
  bufferedAtPing: number;
  /**
   * It said it understands retries (`connection.understands`) before anything of a task was sent
   * to it: it is sent tasks as they are kept. Otherwise it is sent the older view
   * (`older-view.ts`). Never changed once a task has been sent, so no stream switches views.
   */
  retries: boolean;
  /**
   * It said it understands what a restart did to a turn (`connection.understands` with
   * `recovery`), before anything of a task was sent to it; otherwise work whose outcome a restart
   * left unknown is sent as an ordinary stop (`older-view.ts`). Fixed as `retries` is.
   */
  recovery: boolean;
  /**
   * It said it understands a message's passages (`connection.understands` with `quotes`), before
   * anything of a task was sent to it; otherwise they are sent as text in the message
   * (`older-view.ts`). Fixed as `retries` is.
   */
  quotes: boolean;
  /**
   * It said it understands an email a bot asks to send (`connection.understands` with `mail`),
   * before anything of a task was sent to it; otherwise such a request is sent without the email,
   * with only Don't send (`older-view.ts`). Fixed as `retries` is.
   */
  mail: boolean;
  /**
   * It said it understands the files a bot asks to send another bot (`connection.understands` with
   * `files`), before anything of a task was sent to it; otherwise such a request is sent with them
   * in its words (`older-view.ts`). Fixed as `retries` is.
   */
  files: boolean;
  /**
   * It asked which of a bot's words were on the way to its answer (`connection.understands` with
   * `progress`), before anything of a task was sent to it; otherwise no message is marked to it
   * (`older-view.ts`). Fixed as `retries` is.
   */
  progress: boolean;
  /**
   * It said it understands the files that go with an email (`connection.understands` with
   * `mailFiles`), before anything of a task was sent to it; otherwise an email with files is sent
   * to it as to an app that doesn't read emails (`older-view.ts`), and no Send of one is taken
   * from it. Fixed as `retries` is.
   */
  mailFiles: boolean;
  /**
   * It said it reads a one-time routine's mark for its bot's daily run limit
   * (`connection.understands` with `dailyNotRun`); otherwise a routine is sent to it without that
   * mark (`older-view.ts`). Only reads carry it, so it may change at any time.
   */
  dailyNotRun: boolean;
  /**
   * It said it reads that a turn's model is asked again (`connection.understands` with
   * `tryingAgain`); no other is sent `task.trying-again`, and it may say so at any time.
   */
  tryingAgain: boolean;
  /** The app distinguishes a missing paid plan from a missing sign-in. */
  needsPlan: boolean;
  /** The app asked for each turn's own noBrief mark before reading any task. */
  briefOutcomes: boolean;
  /**
   * It said it shows the engine's cards for T3 Code whole (`connection.understands` with `t3Code`),
   * before anything of a task was sent to it; otherwise it is offered no yes to one
   * (`older-view.ts`), and none is taken from it. Fixed as `retries` is.
   */
  t3Code: boolean;
  /**
   * It said it shows a draft a bot asks to save (`connection.understands` with `drafts`), before
   * anything of a task was sent to it; otherwise such a request is sent without the draft
   * (`older-view.ts`). Fixed as `retries` is.
   */
  drafts: boolean;
  /**
   * It said it takes a hidden account card's words for after the answer from the card
   * (`connection.understands` with `settledPrompts`), before anything of a task was sent to it.
   * Any other app is never sent the answer without the chat's new words. Fixed as `retries` is.
   */
  settledPrompts: boolean;
  /** Something of a task has been sent to it: what it understands is fixed. */
  delivered: boolean;
  /**
   * The agent kinds its app reads, as it named them (`connection.understands` with `agents`), or
   * `KINDS_READ_UNNAMED`: it is sent nothing of another (`kinds-view.ts`).
   */
  kinds: ReadonlySet<string>;
  allowedReads?: boolean;
  /** A machine's session: its link to the turns it runs. */
  work?: MachineLink | undefined;
  /**
   * It gave a code and waits for a yes: the request's id, or empty while the engine looks whether
   * anybody could let it in. It is sent nothing else meanwhile.
   */
  waiting?: string | undefined;
  /** It said it carries out a change to the person's computers: the engine may ask it one. */
  carrier?: ComputerCarrier;
  /** What of that its app carries, as it named it (`computerActions`); unnamed, the first two. */
  carries: ReadonlySet<string>;
  /** It said its app changes settings of its own for a bot: the engine may ask it one. */
  appCarrier?: AppCarrier;
  /** The settings it named (`appSettings`). */
  appSettings: ReadonlySet<string>;
}

/** Why the engine itself gave a promised try up (`RetryWhy`), as its row says it (`GIVEN_UP`). */
const NOT_TRIED: ReadonlySet<string> = new Set(["missed", "not-runnable", "folder", "moved"]);

/** The most agent kinds a connection may name, and the longest name of one. */
const MAX_KINDS_NAMED = 64;
const MAX_KIND_CHARS = 64;

const STATUS_TEXT: Record<number, string> = {
  400: "Bad Request",
  403: "Forbidden",
  404: "Not Found",
  503: "Service Unavailable",
};

function answerAndClose(socket: Duplex, status: number): void {
  socket.once("finish", () => socket.destroy());
  socket.end(
    `HTTP/1.1 ${status} ${STATUS_TEXT[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
  );
}

/**
 * An http or https origin as `scheme://host:port`, lowercase, its port written even when it is
 * the default; undefined for any other scheme or what is not an origin.
 */
function originKey(origin: string): string | undefined {
  try {
    const url = new URL(origin);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    const port = url.port === "" ? (url.protocol === "https:" ? "443" : "80") : url.port;
    return `${url.protocol}//${url.hostname}:${port}`;
  } catch {
    return undefined;
  }
}

/** `ws` takes one payload limit for a server: a socket's own is raised once it has said hello. */
function raisePayloadLimit(socket: WebSocket): void {
  const receiver = (socket as unknown as { _receiver?: { _maxPayload?: unknown } })._receiver;
  if (typeof receiver?._maxPayload !== "number") {
    throw new Error("This version of ws keeps its payload limit elsewhere.");
  }
  receiver._maxPayload = HARD_FRAME_BYTES;
}

/** The pieces of a long frame, for an app that joins them. */
function inParts({ parts }: Connection, text: string): string[] {
  if (!parts || text.length <= PART_CHARS) return [text];
  const pieces: string[] = [];
  for (let at = 0; at < text.length; at += PART_CHARS) {
    const last = at + PART_CHARS >= text.length;
    const part: ServerFrame = {
      t: "part",
      text: text.slice(at, at + PART_CHARS),
      ...(last && { last }),
    };
    pieces.push(JSON.stringify(part));
  }
  return pieces;
}

/**
 * Whether the shell reads otherwise after `event`. A run's step changes only its task's `updatedAt`
 * and `lastSequence` there, which no app shows while a run goes on, unless it changed files. An app
 * holds a command's answer until a shell has its `sequence`, which can be a step's: so a command
 * that made no such event sends one all the same (`command`).
 */
const inShell = ({ kind, payload }: StoredEvent): boolean =>
  kind !== "item.changed" || payload.changes !== undefined;

/** A shell as the connections shown the same are sent it, with its texts once they are needed. */
interface ShellView {
  frame: ShellFrame;
  whole?: string;
  /** Each task's row, by its id. */
  rows?: ReadonlyMap<string, string>;
}
type ShellFrame = Extract<ServerFrame, { t: "shell" }>;

/** Throws unless `secret` is long and varied enough to be the owner's. */
export function checkOwnerSecret(secret: unknown): void {
  if (typeof secret !== "string" || secret.length < MIN_SECRET_CHARS) {
    throw new Error(`The owner's secret must be at least ${MIN_SECRET_CHARS} characters.`);
  }
  // The caller passes random bytes; this only catches a mistake, such as one letter repeated.
  if (new Set(secret).size < MIN_SECRET_DISTINCT_CHARS) {
    throw new Error(
      `The owner's secret must have at least ${MIN_SECRET_DISTINCT_CHARS} different characters.`,
    );
  }
}

/** Puts the record on a WebSocket at `/ws`. */
export async function startEngineServer(options: EngineServerOptions): Promise<EngineServer> {
  const { record, ownerSecret, host = "127.0.0.1", port = 0 } = options;
  const {
    allowedOrigins = [],
    readers = {},
    callers = {},
    clock = SYSTEM_CLOCK,
    live,
    loading,
    near,
  } = options;
  const { tools, programs, tunnel, lan, ownWork, updates, sessionsChanged, push, machines } =
    options;
  const { bufferedAmount = (socket: WebSocket) => socket.bufferedAmount } = options;
  const { calls: callsOn = CALLS, people: peopleManaged = PEOPLE } = options;
  const { liveEveryMs = LIVE_EVERY_MS } = options;
  if (typeof host !== "string" || host === "") throw new Error("The host must be named.");
  checkOwnerSecret(ownerSecret);
  /**
   * A Send refused because the caller is not the person who connected the account: kept in the
   * account's access log as that device's press, never the bot's own try, with nothing of the email,
   * once for each email and device (`logRefusedPress`), so pressing it again pushes no older entry
   * out of the log. The account is the one the email's call names, by
   * its own id, never one found by the address, which another account may have taken since. A card
   * whose call is gone names no account, so nothing is kept for it.
   */
  const refusedSend = (request: AgentRequest, deviceId: string | undefined) => {
    const target = record.view((state) => {
      const connectionId = record.pendingMail.get(request.id)?.connectionId;
      const botId = state.task(request.taskId)?.botId;
      return connectionId && botId ? { connectionId, botId } : undefined;
    });
    if (target === undefined) return;
    const pressedBy = deviceId ?? "owner";
    record.logRefusedPress({ ...target, requestId: request.id, pressedBy });
  };
  // The record's own reads, then the caller's.
  /** The sockets of the sessions given, or of every device, are told and closed after what is being answered. */
  const closeDevices = (which: (deviceId: string) => boolean, removed = false): void =>
    queueMicrotask(() => {
      for (const connection of connections) {
        const { deviceId, refused } = connection;
        if (deviceId === undefined || !which(deviceId) || refused) continue;
        // A machine is told which engine ended which session: only that ends it there.
        if (removed) refuseRemoved(connection);
        else
          refuse(connection, "revoked", connection.scopes?.includes("work") ? deviceId : undefined);
      }
    });
  /** Those connections are closed after what is being answered, and connect again: nothing ended. */
  const connectAgain = (which: (connection: Connection) => boolean): void =>
    queueMicrotask(() => {
      for (const connection of connections)
        if (!connection.refused && which(connection)) connection.socket.close(1001);
    });
  // A page belongs to the old view even if its read is still waiting behind a follow.
  const hasQueuedAnswer = ({ pending }: Connection): boolean => {
    for (const reply of pending.keys()) if ("pieces" in reply || reply.t === "read") return true;
    return false;
  };
  const names = computerNames(record.deviceRows(), options.computer?.host);
  /** Each connection of the device that asked to be marked is told how its request ended. */
  const markEnded = (id: string, end: MarkEnd): void => {
    for (const connection of connections)
      if (connection.deviceId === id && !connection.refused)
        send(connection, { t: "device.mark.ended", end });
  };
  const markTerminal = options.markTerminal ?? (async () => "no" as const);
  const marks: MarkWays = {
    requests: markRequests(clock, markEnded),
    terminal: sharedCheck(
      toldWay(markTerminal, options.markAdministrator ?? (async () => undefined)),
      () => clock.now(),
    ),
    terminalNow: markTerminal,
    sends: () => record.view((state) => state.sendGrants().length > 0),
    ...(options.markProgram !== undefined && { program: options.markProgram }),
    ownerApp: () =>
      [...connections].some(
        (each) =>
          each.scopes !== undefined &&
          !each.refused &&
          isLocalOwner(each, each.scopes, each.deviceId),
      ),
  };
  // device.owner.get uses the same default Terminal answer and local owner connection.
  // A closed Mac or Windows app can be opened again.
  const noDeviceMark = (id?: string): boolean =>
    options.platform === "linux" &&
    !options.markTerminal &&
    !marks.ownerApp() &&
    (id === undefined || devices.markable(id, true) !== undefined);
  const markMissing = (id: string | undefined) => id !== undefined && noDeviceMark(id);
  const devices = createDevices({
    rows: record.deviceRows(),
    clock,
    ended: (ids, gone, removed) => {
      for (const id of ids) {
        marks.requests.end(id, "gone");
        screens?.forget(id);
      }
      closeDevices((id) => ids.includes(id), removed);
      programs?.endSignInsBy(ids);
      sessionsChanged?.();
      peopleRead();
      for (const { id, name } of gone) {
        machines?.forget(id);
        machineGone(id, name);
      }
      for (const each of connections)
        if (each.deviceId !== undefined && !each.refused) tellOthers(each, each.deviceId);
      queueEnded();
    },
    sharingChanged: () => queueShell(),
    joinsChanged: () => queueShell(),
    ...(options.waitForYes && { waitForYes: options.waitForYes }),
    marked: (id, ownerDevice) => {
      peopleRead();
      if (ownerDevice) {
        marks.requests.end(id, "marked");
        // The owner's other marked devices are told; the device's own connections aren't.
        const name = devices.name(id) ?? "";
        for (const connection of connections) {
          const { deviceId, refused } = connection;
          if (refused || deviceId === undefined || deviceId === id) continue;
          if (!devices.ownerApproval(deviceId)()) continue;
          send(connection, { t: "device.marked", deviceId: id, name, app: marks.ownerApp() });
        }
      }
      // A mark changes which instructions an open chat can offer, even without a team.
      for (const connection of connections) {
        if (connection.deviceId !== id || connection.refused) continue;
        if (!ownerDevice && hasQueuedAnswer(connection)) {
          connection.socket.terminate();
          continue;
        }
        if (isUnclaimed(connection)) continue;
        for (const taskId of [...connection.tasks.keys()]) refreshTask(connection, taskId);
      }
      queueEnded();
      // One that joined once there was a team may do more or less now, which its welcome says.
      const since = record.view((state) => state.teamSince());
      if (since !== undefined && (devices.joinedAt(id) ?? since) >= since)
        connectAgain((connection) => connection.deviceId === id);
    },
    renamed: () => {
      queueEnded();
      peopleRead();
    },
    invitesChanged: () => peopleRead(),
  });
  const alertTargets = () =>
    devices
      .pushTargets()
      .filter((phone): phone is typeof phone & { address: string } => phone.address !== null);
  const notifier =
    push === undefined
      ? undefined
      : createPushNotifier({
          url: push.url,
          clock,
          gone: (id, address) => devices.dropPush(id, address),
          kept: (id, address, moment) =>
            alertTargets().find(
              (each) =>
                each.id === id &&
                each.address === address &&
                pushAllowed(each.choices, moment.kind, moment.botId, moment.taskId, clock.now()) &&
                stillWaitsFor(id, each.scopes, moment),
            ),
          ...(push.log === undefined ? {} : { log: push.log }),
        });
  const deviceConnected = (id: string): boolean =>
    [...connections].some((connection) => connection.deviceId === id && !connection.refused);
  const startedAt = clock.now();
  let revision = 0;
  const nextWidgetVersion = () => ({ startedAt, revision: ++revision });
  const screens =
    notifier &&
    widgetPushes({
      version: nextWidgetVersion,
      record,
      devices,
      notifier,
      clock,
      connected: deviceConnected,
      widgets: (state) => state.shellWidgets(),
      standing: (scopes, id) => standing(scopes, id),
      ...push,
    });
  /** Another Owner removes and renames any device but the original owner's own. */
  const isKeptFrom = (role: Standing | undefined, deviceId: string): boolean =>
    role === "owner" && isOwners([], deviceId);
  /** Whether it is another device of the person whose the asking one is; a nobody's device has none. */
  const isAnotherOfTheirs = (asking: string | undefined, deviceId: string): boolean => {
    if (!peopleManaged || asking === undefined || asking === deviceId) return false;
    const person = devices.person(asking);
    return person !== null && devices.person(deviceId) === person;
  };
  /** Who made the code a person's device joined with, as `caller` is told of them. */
  const madeByShown = (deviceId: string, caller: Caller | undefined) => {
    const eyes = { owner: caller?.owner === true, person: caller?.from?.person ?? null };
    const by = record.view((state) => personShown(state, devices.madeBy(deviceId), eyes));
    return by && { by };
  };
  const recordReads = record.readers();
  const readTable: Readonly<Record<string, DirectRequest | DirectCall>> = {
    ...recordReads,
    // The guard is of the very routine the answer gives: both are read before anything else can run.
    "checkin.get": (payload: Payload) => {
      const read = recordReads["checkin.get"]!(payload);
      if ("refused" in read || payload.review !== true) return read;
      const routine = read.value as ShownCheckIn;
      const guard = record.view((state) => reviewGuard(state, routine));
      return guard === undefined ? read : { value: { ...routine, runGuard: guard } };
    },
    "checkin.team": (payload: Payload, _signal?: AbortSignal, caller?: Caller) =>
      record.view((state) => reviewTeam(state, payload, caller?.from)),
    "devices.list": (_payload: Payload, _signal?: AbortSignal, caller?: Caller) => ({
      value: devices
        .list(
          deviceConnected,
          caller?.localOwner ? "owner" : "devices",
          record.view((state) => state.teamSince()),
          // A device nobody was given is told no one's name.
          caller?.from !== undefined && caller.role !== "unassigned"
            ? (id) => {
                const person = record.view((state) => state.person(id));
                return (
                  person && {
                    name: person.name,
                    ...(caller.from?.person === id && { you: true as const }),
                  }
                );
              }
            : undefined,
        )
        .map((each) => ({
          ...each,
          ...(each.person !== undefined && madeByShown(each.id, caller)),
          // Its own mark is asked for and taken back apart from the list.
          ...(caller?.deviceId !== undefined &&
            caller.deviceId !== each.id &&
            roleRefusal(caller.role, "device.owner.unmark") === undefined &&
            isOwners([], each.id) && { mayUnmark: true as const }),
          ...((roleRefusal(caller?.role, "device.rename") !== undefined ||
            isKeptFrom(caller?.role, each.id)) && {
            cantChange: true as const,
            ...(isAnotherOfTheirs(caller?.deviceId, each.id) && { mayRemove: true as const }),
          }),
        })),
    }),
    "people.list": (_payload: Payload, _signal?: AbortSignal, caller?: Caller) =>
      record.view((state) => peopleList(state, devices, caller ?? { deviceId: undefined })),
    "bot.changes": ({ botId }: Payload, _signal?: AbortSignal, caller?: Caller) => ({
      value: caller?.owner ? record.view((state) => botChanges(state, String(botId))) : [],
    }),
    "bots.changers": (_payload: Payload, _signal?: AbortSignal, caller?: Caller) => ({
      value: caller?.owner ? record.view(botChangers) : [],
    }),
    "bots.deleted": (_payload: Payload, _signal?: AbortSignal, caller?: Caller) => ({
      value: caller?.owner ? record.view((state) => deletedBots(state, clock.now())) : { bots: [] },
    }),
    "machines.list": () => ({ value: devices.list(deviceConnected, "machines") }),
    // Today is the engine's clock's, as it is where a run is stopped.
    "bot.runs": (payload: Payload) => recordReads["bot.runs"]!({ ...payload, now: clock.now() }),
    "bot.week": (payload: Payload) => recordReads["bot.week"]!({ ...payload, now: clock.now() }),
    // So are the 30 days after which a run is old, and the 14 of those nobody opened.
    "checkin.runs.old": (payload: Payload) =>
      recordReads["checkin.runs.old"]!({ ...payload, now: clock.now() }),
    "checkins.unread": () => recordReads["checkins.unread"]!({ now: clock.now() }),
    ...readers,
  };
  const startId = randomUUID();
  const connections = new Set<Connection>();
  const ownDeviceCalls = deviceCalls(
    devices,
    record.engineId,
    () => closeDevices(() => true),
    tunnel === undefined ? undefined : () => tunnel.freshHost(),
    lan,
    options.key,
    marks,
    (person) => record.view((state) => state.person(person)?.name),
    {
      invite(payload, caller) {
        const by = asked(caller);
        return record.view((state) => inviteFrom(state, devices, payload, by, randomUUID()));
      },
      device(payload, caller) {
        const by = asked(caller);
        return record.view((state) => deviceFor(state, devices, payload, by));
      },
      cancel: (payload, caller) => cancelInvite(devices, payload, asked(caller)),
      waits: () => record.view((state) => standingOf(state, false, null, Infinity) === "unclaimed"),
    },
  );
  const deviceCallTable: typeof ownDeviceCalls = {
    ...ownDeviceCalls,
    "device.activity.set"(payload, caller) {
      return screens?.set(caller.deviceId, payload)
        ? { value: null }
        : { refused: "That Live Activity can't be updated." };
    },
    "device.push.clear"(payload, caller) {
      const answered = ownDeviceCalls["device.push.clear"]!(payload, caller);
      if ("value" in answered && caller.deviceId) screens?.forgetWidgets(caller.deviceId);
      return answered;
    },
    "device.rename"(payload, caller) {
      const answered = ownDeviceCalls["device.rename"]!(payload, caller);
      if ("value" in answered) renamedByPerson(String(payload.deviceId));
      return answered;
    },
  };
  /** A person named the device: the line of a bot's rename of it, if any, loses its Undo. */
  const renamedByPerson = (deviceId: string): void => {
    const key = settingKey(DEVICE_NAME, deviceId);
    if (record.view((state) => state.settingLinesOpen(key)).length === 0) return;
    record.commit({
      id: `${REPORT_ID_PREFIX}device.renamed:${randomUUID()}`,
      kind: "device.renamed",
      payload: { deviceId },
      at: clock.now(),
    });
  };
  /** Who made a call that was held, as they stand now. */
  const asked = (caller: Caller): Caller => {
    const { deviceId, owner, role: _role, ...rest } = caller;
    if (deviceId === undefined) return caller;
    const role = standing([], deviceId);
    return {
      ...rest,
      deviceId,
      ...(owner && isOwners([], deviceId) && { owner }),
      ...(role !== undefined && { role }),
    };
  };
  let closing: Promise<void> | undefined;
  // In arrival order across all peers. Waiting behind another save uses the same five waits.
  const saves = new Set<FileSave>();
  const cancelSaves = (connection?: Connection) => {
    for (const save of saves) {
      if (connection && save.connection !== connection) continue;
      save.cancel?.();
      saves.delete(save);
    }
  };
  let lastError: unknown;
  const logFault = faultLog(options.log, () => clock.now());
  /** Why a request the engine failed at was not done, as the person reads it; the log gets the rest. */
  const faulted = (kind: string, error: unknown, undone: boolean): string => {
    lastError = error instanceof NothingKept ? error.cause : error;
    logFault(kind, lastError);
    return faultWords(kind, error, undone);
  };

  const overLimit = (connection: Connection, waiting: number): boolean => {
    const drained = Math.max(0, connection.buffered - waiting);
    connection.buffered = waiting;
    connection.inFlight = Math.max(0, connection.inFlight - drained);
    return waiting - connection.inFlight + connection.pendingBytes > MAX_BUFFERED_BYTES;
  };
  const writeText = (
    connection: Connection,
    text: string | string[],
    out?: () => void,
    snapshot = false,
  ): void => {
    const { socket } = connection;
    if (socket.readyState !== WebSocket.OPEN) return;
    const waiting = bufferedAmount(socket);
    if (overLimit(connection, waiting)) return void socket.terminate();
    const pieces = typeof text === "string" ? inParts(connection, text) : text;
    const last = pieces.pop()!;
    for (const piece of pieces) socket.send(piece);
    socket.send(last, out);
    connection.buffered = bufferedAmount(socket);
    if (waiting === 0 || snapshot) connection.inFlight = Math.max(0, connection.buffered - waiting);
    else if (overLimit(connection, connection.buffered)) socket.terminate();
  };
  const holdReply = (connection: Connection, reply: PendingReply): void => {
    const { pending, socket } = connection;
    // The envelope around each piece escapes the message a second time.
    const bytes =
      "pieces" in reply
        ? reply.pieces.reduce((n, piece) => n + Buffer.byteLength(piece), 0)
        : Buffer.byteLength(JSON.stringify(reply));
    connection.pendingBytes += bytes;
    if (overLimit(connection, bufferedAmount(socket))) return void socket.terminate();
    pending.set(reply, bytes);
  };
  const sendText = (
    connection: Connection,
    text: string,
    out?: () => void,
    eventsFor?: string,
  ): void => {
    if (connection.pending.size === 0 || connection.refused) writeText(connection, text, out);
    else
      holdReply(connection, {
        pieces: inParts(connection, text),
        ...(out && { out }),
        ...(eventsFor !== undefined && { eventsFor }),
      });
  };
  const send = (connection: Connection, frame: ServerFrame): void =>
    sendText(connection, JSON.stringify(frame));
  /** A refused socket gives its pending place back at once, and is cut if it does not close. */
  const refuse = (connection: Connection, reason: RefusedReason, machineId?: string): void => {
    const ended =
      machineId === undefined ? {} : { ended: { engineId: record.engineId, machineId } };
    cut(connection, { t: "refused", reason, ...ended });
  };
  /** To a device whose person was removed: no setup code of theirs lets it in again. */
  const refuseRemoved = (connection: Connection): void =>
    cut(connection, { t: "refused", reason: "revoked", removed: true });
  /** Sends `frame` last: the socket holds no place from now, and is cut if it does not close. */
  const cut = (connection: Connection, frame: ServerFrame): void => {
    connection.refused = true;
    checkOwnerApp(connection);
    // Revocation ends control immediately, even when the peer takes time to close its socket.
    connection.gone.abort();
    cancelSaves(connection);
    connection.work?.close();
    // One that waited waits no more: a yes meanwhile would open a session nobody takes.
    if (connection.waiting !== undefined) devices.drop(connection.waiting);
    send(connection, frame);
    connection.socket.close(1008);
    clock.after(CLOSE_GRACE_MS, () => connection.socket.terminate());
  };
  // Keep the list of matching chats beside the shared shell, never in a frame sent to a viewer.
  const readShell = (apps: boolean, widgets: boolean) => {
    const teamChats = new Map<string, string[]>();
    const shell = record.shell(
      clock.now(),
      tools?.computer !== undefined,
      apps,
      widgets,
      teamChats,
      record.taskList,
    );
    return { shell, teamChats };
  };
  const emptyShell = (missing: boolean, sequence = record.sequence): ShellFrame => ({
    t: "shell",
    sequence,
    tasks: [],
    bots: [],
    subscriptions: [],
    // Settings can be opened there too: it offers nothing of the engine's to change.
    cantMakeBots: true,
    cantRunComputer: true,
    ownersAlone: true,
    ...(missing && { noDeviceMark: true }),
  });
  /**
   * Only the owner sees accounts. A device on the local network also sees the network's
   * port and addresses. Each of these choices belongs in the cache key below.
   */
  const shellFrame = (
    connection: Connection,
    apart: readonly string[] = [],
    { shell, teamChats } = readShell(connection.apps, needsWidgets(connection)),
  ): ShellFrame => {
    if (isUnclaimed(connection))
      return emptyShell(markMissing(connection.deviceId), shell.sequence);
    const {
      connections: accounts,
      bots: all,
      tasks,
      botTeams,
      apps,
      removedAppsWithoutBot,
      widgets,
      lastEndedImportId,
      ...shared
    } = shell;
    const managing = seesMachines(connection);
    // Every bot of this shell goes by one answer of each program here, read once.
    const canAsk = managing ? options.canAsk?.() : undefined;
    const here = askedOnce(asksHere);
    const asks = (bot: WhereItRuns) => (bot.worksOn == null ? here(bot.agent) : asksFirst(bot));
    const cant = (bot: WhereItRuns) => cantChat(bot, asks(bot));
    const sees = seesAccounts(connection);
    const closed = accountsClosed(connection);
    const google = (bot: ShellBot) =>
      record.view((state) =>
        shownGoogle(state, { ...bot, worksOn: bot.worksOn ?? null }, { accounts: sees, closed }),
      );
    const joins = devices.joins();
    const viewer = viewerOf(connection);
    const speakers =
      connection.botTeams && botTeams?.length
        ? record.view((state) =>
            whoseMessages(
              state,
              tasks.flatMap(({ teamPreviewBy: by }) => {
                return by && "messageId" in by ? [by.messageId] : [];
              }),
              viewer,
            ),
          )
        : undefined;
    const links = options.serviceLinks?.shown(fromOf(connection.scopes ?? [], connection.deviceId));
    const member = isMember(connection);
    const askStatus = options.askStatus?.();
    const mac = changesMac(connection);
    const listed = (mac ? all : all.map(({ settledMac: _, ...bot }) => bot)).map((bot) => {
      const held = bot.status === "removed" ? undefined : askStatus?.(bot);
      const filesRev = filesRevs.get(bot.id);
      return {
        ...bot,
        ...(held !== undefined && { askStatus: held }),
        ...(filesRev !== undefined && { filesRev }),
      };
    });
    // What bots may do without asking is on no page of a Member's, so none of it is sent there.
    const bots = member
      ? listed.map(({ allowed: _, allowedAt: _at, allowedReads: _reads, ...bot }) => bot)
      : managing && connection.allowedReads
        ? listed
        : listed.map(({ allowedReads: _reads, ...bot }) => bot);
    const onlyReads = viewer.standing === "unassigned";
    const profileRev = filesRevs.get(null);
    const copy = options.copied?.state();
    const copiedFrom = isLocalOwner(connection, connection.scopes ?? [], connection.deviceId)
      ? options.copied?.from()
      : undefined;
    const you = record.view((state) => viewerShown(state, viewer));
    const personAt = tools?.personAtMac?.task();
    const checking = ({ running }: ShellTask) =>
      running !== undefined && tools?.checkingApps?.has(running.turnId);
    const usedIn = watchesMac(connection) ? tools?.macSession?.task() : undefined;
    const limitOf = (id: string) => (connection.limitIn ? near?.minutes(id) : undefined);
    const rows =
      personAt === undefined &&
      usedIn === undefined &&
      !tasks.some(
        (task) => checking(task) || loading?.has(task.id) || limitOf(task.id) !== undefined,
      )
        ? tasks
        : tasks.map((task) => ({
            ...task,
            ...(task.id === personAt && { personAtMac: true as const }),
            ...(task.id === usedIn && { usesMac: true as const, ...tools?.macSession?.seen() }),
            ...(checking(task) && { checkingApp: true as const }),
            ...(loading?.has(task.id) && { loadsTools: true as const }),
            ...(limitOf(task.id) !== undefined && { limitIn: limitOf(task.id)! }),
          }));
    const told = mac ? rows : rows.map(({ mayUseMac: _, ...task }) => task);
    const frame: ShellFrame = shellForKinds(
      {
        t: "shell" as const,
        ...shared,
        ...(connection.widgets && { widgetVersion: nextWidgetVersion() }),
        // Which machine a bot works on, was allowed something on, or a run waits for or is on, goes
        // with the machines alone.
        bots: managing
          ? bots.map((bot) => {
              // Read with no team too: a program that needs an update is then asked again.
              const old = bot.status !== "removed" && cant(bot) && asks(bot) === "needs-update";
              const held = bot.status === "removed" ? undefined : google(bot);
              return {
                ...bot,
                ...(held !== undefined && { google: held }),
                ...(bot.status !== "removed" && canAsk && { canAsk: canAsk(bot) }),
                ...(you !== undefined && old && { membersCantChat: "needs-update" as const }),
              };
            })
          : bots.map(({ worksOn, allowedOn: _, ...bot }) => ({
              ...bot,
              ...(member &&
                cant({ id: bot.id, agent: bot.agent, worksOn }) && {
                  cantChat: true as const,
                  ...cantChatWhy({ ...bot, worksOn }),
                }),
              ...(member && { cantStartMain: true as const }),
            })),
        tasks: chatsFor(
          waitsFor(told, viewer).map(
            ({
              waitsFor: machine,
              runningOn,
              teamChat,
              askedFromChat,
              teamPreviewBy,
              ...task
            }) => ({
              ...task,
              ...(managing && machine !== undefined && { waitsFor: machine }),
              ...(apart.includes(task.id) && { sendsApart: true as const }),
              ...(managing && runningOn !== undefined && { runningOn }),
              ...(connection.botTeams && askedFromChat && { askedFromChat }),
              ...(connection.botTeams && teamChat && { teamChat }),
              ...(connection.botTeams &&
                teamPreviewBy && {
                  teamPreviewBy:
                    "messageId" in teamPreviewBy
                      ? { ...teamPreviewBy, from: speakers?.get(teamPreviewBy.messageId)?.from }
                      : teamPreviewBy,
                }),
            }),
          ),
          viewer,
        ),
        ...(managing && doesOwners(viewer.standing) && lastEndedImportId && { lastEndedImportId }),
        ...(sees && accounts && { connections: accounts }),
        // No account yet to carry readsAsk. A team may have just its owner left.
        ...(sees &&
          accounts?.length === 0 &&
          you && {
            connectionReadsAsk: record.view((state) => state.severalPeople()),
          }),
        ...(connection.apps &&
          apps && {
            apps: connection.appsStay ? apps : apps.filter((app) => app.botId),
            ...(connection.appsStay && removedAppsWithoutBot && { removedAppsWithoutBot }),
          }),
        ...(needsWidgets(connection) && { widgets }),
        // Each subscription with its own sign-in, from the looks of it alone.
        // How much of each is used isn't a Member's to see.
        subscriptions: shell.subscriptions.map(({ home, ...each }) => ({
          ...each,
          ...(member && { limits: null }),
          ...(home !== undefined && seesFolders(connection) && { home }),
          ...(connection.needsPlan
            ? programs?.signInOf(each)
            : earlierSignIn(programs?.signInOf(each))),
        })),
        // An app without the owner's scope signs in by code (`seesAccounts` is that scope).
        ...(programs === undefined
          ? {}
          : {
              agents: programs
                .list(!seesAccounts(connection))
                .map((row) => (connection.needsPlan ? row : earlierSignIn(row))),
            }),
        offered: [...AGENTS],
        runsOnItsOwn: options.runsOnItsOwn === true,
        reviewsStarts: true as const,
        ...(managing &&
          doesOwners(viewer.standing) &&
          Object.hasOwn(readers, "bot.folder.preview") && { projectFolders: true as const }),
        sharing: devices.sharing(),
        ...(you !== undefined && { you }),
        ...((member || onlyReads) && { cantMakeBots: true as const }),
        ...(onlyReads && { onlyReads: true as const }),
        // With remote turns off too: a bot on one can still be brought back here.
        ...(managing && {
          machines: shellMachines(connection),
          ...(machines && { botsElsewhere: true as const }),
          membersCanChat: bots.some((bot) => bot.status !== "removed" && !cant(bot)),
        }),
        ...(tunnel && {
          tunnel: seesTunnel(connection) ? tunnel.shell() : tunnel.deviceShell(),
        }),
        ...(lan === undefined ? {} : { lan: lan.shell(seesLan(connection)) }),
        // The computer this one joined is named only with the machines.
        ...(ownWork && seesWork(connection) && { work: ownWork.shell(managing) }),
        ...(links && { serviceLinks: links }),
        ...(managing &&
          joins &&
          answersJoins(connection) && { joining: { letIn: letsIn(connection), ...joins } }),
        ...(updates?.waits() === true && { updateWaits: true as const }),
        ...(runsHeld && { runsHeld: true as const }),
        ...(copy !== undefined && { copied: copy }),
        ...(copiedFrom !== undefined && {
          copiedFrom,
          ...(options.copied!.phones() && { copiedPhones: true as const }),
        }),
        ...(isOwnersDevice(connection) && { ownersDevice: true as const }),
        ...(viewer.noDeviceMark && { noDeviceMark: true as const }),
        ...((viewer.owner || viewer.person !== null) &&
          viewer.scopes.includes("read") && {
            savedAnswers: lastDeletion,
          }),
        ...(profileRev !== undefined &&
          (viewer.owner || !record.view((state) => state.team())) && { profileRev }),
        ...(!setsTurnLimit(connection) && { cantSetTurnLimit: true as const }),
        checksTurnLimit: true,
        ...(!runsComputer(viewer.standing) && { cantRunComputer: true as const }),
        ...(!doesOwners(viewer.standing) && { ownersAlone: true as const }),
        ...(seesPeople(connection) && { people: peopleVersion }),
      },
      connection.kinds,
    );
    if (!connection.botTeams || !botTeams) return frame;
    // Only a chat the viewer is shown and can write in. Sidebar order follows activity and
    // pins, so take the newest by the order the chats were opened in the record.
    const writable = new Set<string>();
    if (botTeams.some((team) => team.chatId !== null))
      for (const task of frame.tasks) if (task.teamChat && !task.cantWrite) writable.add(task.id);
    frame.botTeams = botTeams.map((team) => {
      // A person alone needs only the record's first match.
      if (team.chatId === null || writable.has(team.chatId)) return team;
      const chatId = teamChats.get(team.id)?.find((id) => writable.has(id)) ?? null;
      return { ...team, chatId };
    });
    return frame;
  };
  /**
   * Who a connection's command or call is from: what it may do, as its role leaves it, and whose
   * device it is.
   */
  const fromOf = (scopes: readonly Scope[], deviceId: string | undefined): From | undefined => {
    const allowed = allowedBy(scopesFor(standing(scopes, deviceId), scopes));
    if (allowed === undefined) return undefined;
    const person = deviceId === undefined ? null : devices.person(deviceId);
    return {
      allowed,
      owner: isOwners(scopes, deviceId),
      ...(deviceId && { device: deviceId }),
      ...(person !== null && { person }),
    };
  };
  let widgetVersion = 0;
  const widgetVersionFor = ({ widgets, scopes = [], deviceId }: Connection): number | undefined =>
    widgets && isOwners(scopes, deviceId) ? widgetVersion : undefined;
  const needsWidgets = (connection: Connection): boolean => {
    const version = widgetVersionFor(connection);
    return (
      version !== undefined &&
      (connection.rows === undefined || connection.widgetVersion !== version)
    );
  };
  /** Whether the connection is of a device marked as the owner's. */
  const isOwnersDevice = ({ scopes = [], deviceId }: Connection): boolean =>
    deviceId !== undefined && isOwners(scopes, deviceId);
  /** As `machines.list` reads them, which `manage` needs: with a team, as the role leaves it. */
  const seesMachines = ({ scopes = [], deviceId }: Connection): boolean =>
    scopesFor(standing(scopes, deviceId), scopes).includes("manage");
  /** Whether it may read `people.list`: whoever may invite someone. */
  const seesPeople = ({ scopes = [], deviceId }: Connection): boolean =>
    peopleManaged &&
    scopes.includes("manage") &&
    mayInvite(standing(scopes, deviceId), isOwners(scopes, deviceId)).length > 0;
  /** Of a device that is nobody's and joined once there was a team: it is shown an empty engine. */
  const isUnclaimed = ({ scopes = [], deviceId }: Connection): boolean =>
    standing(scopes, deviceId) === "unclaimed";
  const isMember = ({ scopes = [], deviceId }: Connection): boolean =>
    standing(scopes, deviceId) === "member";
  /**
   * Whether the connection's role lets it answer a device waiting to join (`devices/roles.ts`): with
   * a team, one that may not isn't shown any.
   */
  const answersJoins = ({ scopes = [], deviceId }: Partial<Connection>): boolean =>
    roleRefusal(standing(scopes, deviceId), "device.join.answer") === undefined;
  /** Whether its role lets it set the turn limit. A device that is nobody's is told why as it asks. */
  const setsTurnLimit = ({ scopes = [], deviceId }: Connection): boolean => {
    const role = standing(scopes, deviceId);
    return role === "unassigned" || roleRefusal(role, "settings.set") === undefined;
  };
  /** Whether the connection's device may say yes to one. */
  const letsIn = (connection: Connection): boolean =>
    connection.deviceId !== undefined &&
    devices.mayLetIn(connection.deviceId) &&
    answersJoins(connection);
  /**
   * Whether no device may say yes to one. One that is away counts, and so does one that hasn't said
   * where it runs: it may once it has.
   */
  const nobodyLetsIn = (): boolean =>
    !devices
      .list(deviceConnected)
      .some(({ id }) => devices.mightLetIn(id) && answersJoins({ deviceId: id }));
  let looking: Promise<boolean | undefined> | undefined;
  /**
   * Whether the bots' account is an administrator, asked anew each time, as an account can become
   * an administrator's; undefined where that can't be told, or not in time (`WAIT_TOLD_MS`). One
   * look runs at a time (`look`): whoever asks meanwhile is given its answer.
   */
  const administratorNow = (
    look: () => Promise<boolean | undefined>,
  ): Promise<boolean | undefined> =>
    new Promise((resolve) => {
      const cancelLate = clock.after(WAIT_TOLD_MS, () => resolve(undefined));
      looking ??= look().finally(() => (looking = undefined));
      void looking.then(resolve, () => resolve(undefined)).finally(cancelLate);
    });
  /** The kinds `agent` asks about before each use that Clawtrate on that machine is too old for. */
  const tooOldToAsk = (machineId: string, agent: string): string[] => {
    const there = machines?.adapter(machineId, { botId: "", agent, subscription: agent });
    if (there === undefined) return [];
    const held = asksHeld(agent, there.capabilities());
    return asksHeld(agent).filter((kind) => !held.includes(kind));
  };
  /**
   * Each machine bots work on, with its agents' own sign-ins while its link says them, whether it
   * brings its own engine's bots here now, whether a bot there can send a file, which agents' bots
   * can't ask before changes there yet, and the mark of the models its programs list.
   */
  const shellMachines = ({ kinds, needsPlan }: Connection): ShellMachine[] =>
    devices.list(deviceConnected, "machines").map((machine) => {
      const sendsFiles = machines?.sendsFiles(machine.id);
      const moveLink = machine.connected && machines?.moveLink(machine.id);
      const modelsMark = machines?.allModels(machine.id)?.mark ?? undefined;
      const cant = machines?.asksNotYet(machine.id);
      const asksNotYet = cant && {
        ...cant,
        agents: cant.agents.filter((agent) => kinds.has(agent)),
      };
      const says = {
        ...(machines && { canDuplicate: true as const }),
        ...(asksNotYet && asksNotYet.agents.length > 0 && { asksNotYet }),
        ...(moveLink && { moveLink }),
        ...(machines?.bringing(machine.id) === true && { bringing: true as const }),
        ...(sendsFiles !== undefined && { sendsFiles }),
        ...(modelsMark !== undefined && { modelsMark }),
      };
      const signIns = machine.connected ? machines?.signIns(machine.id) : undefined;
      if (signIns === undefined) return { ...machine, ...says };
      const agents = Object.entries(signIns)
        .filter(([agent]) => kinds.has(agent) && isOffered(agent))
        .map(([agent, state]) => {
          const cant = tooOldToAsk(machine.id, agent);
          return {
            agent: agent as BotAgent,
            state: !needsPlan && state === "needs-plan" ? ("unknown" as const) : state,
            ...(cant.length > 0 && { tooOldToAsk: cant }),
          };
        });
      return { ...machine, agents, ...says };
    });
  const mayCall = (connection: Connection, kind: string): boolean => {
    const needs = callScope(kind, options.macComputer, options.virtualScreen);
    return (
      needs !== undefined &&
      connection.scopes?.includes(needs) === true &&
      roleRefusal(standing(connection.scopes, connection.deviceId), kind) === undefined
    );
  };
  /** As `computer.view` answers it. */
  const watchesMac = (connection: Connection): boolean => mayCall(connection, "computer.view");
  /** As `computer.set` takes it. */
  const changesMac = (connection: Connection): boolean => mayCall(connection, "computer.set");
  const seesAccounts = (connection: Connection): boolean =>
    connection.scopes?.includes("owner") === true;
  /** Where a subscription's folder is: with a team, only its owner's devices are told. */
  const seesFolders = ({ scopes = [], deviceId }: Connection): boolean =>
    [undefined, "original", "owner"].includes(standing(scopes, deviceId));
  /** This computer's moves to the engine it joined: with a team, only who may ask for one. */
  const seesWork = (connection: Connection): boolean => {
    const role = standing(connection.scopes ?? [], connection.deviceId);
    return (
      role === undefined ||
      (seesMachines(connection) && roleRefusal(role, "bots.move") === undefined)
    );
  };
  // A Host header alone cannot make an externally bound listener local. Neither the device-only
  // listener nor a paired session on loopback can act for the owner.
  const isLocalOwner = (
    connection: Connection,
    scopes: readonly Scope[],
    deviceId: string | undefined,
  ): boolean =>
    deviceId === undefined &&
    scopes.includes("owner") &&
    !connection.deviceHost &&
    loopbackOnly &&
    loopback.includes(connection.host);
  /** Whether a request is the original owner's: by their credential, or a device marked as theirs. */
  const isOwners = (scopes: readonly Scope[], deviceId: string | undefined): boolean =>
    deviceId === undefined ? scopes.includes("owner") : devices.ownerApproval(deviceId)();
  /**
   * Whether a call is of the person who asks: started on the same device or on another of theirs,
   * the owner's or one person's of a team. `startedBy` is the call's: null for the owner's own app.
   * Two devices that are nobody's are never one person's.
   */
  const isTheirCall = (
    startedBy: string | null,
    scopes: readonly Scope[],
    deviceId: string | undefined,
  ): boolean => {
    if (startedBy === (deviceId ?? null)) return true;
    if (isOwners(scopes, deviceId)) return startedBy === null || isOwners([], startedBy);
    if (deviceId === undefined || startedBy === null) return false;
    const person = devices.person(deviceId);
    return person !== null && devices.person(startedBy) === person;
  };
  /**
   * Whose a device is, as the record says it now (`devices/roles.ts`): undefined with no team, and
   * for the owner's own app, which nothing narrows.
   */
  const standing = (scopes: readonly Scope[], deviceId: string | undefined): Standing | undefined =>
    deviceId === undefined
      ? undefined
      : record.view((state) =>
          standingOf(
            state,
            isOwners(scopes, deviceId),
            devices.person(deviceId),
            // One that is gone counts as one that joined last.
            devices.joinedAt(deviceId) ?? Infinity,
          ),
        );
  /** `asksFirst` of an agent's program on this computer. */
  const asksHere = (agent: string): boolean | "needs-update" | undefined =>
    options.canAskEveryTime === undefined || options.canAskEveryTime(agent);
  /**
   * Whether a bot's program, where the bot works, can be held to ask before every change, as one a
   * Member uses has to be, or "needs-update" where only a newer version can; undefined while that
   * isn't known. Reads no view, so it may be called in one.
   */
  const asksFirst = ({ agent, worksOn }: WhereItRuns): boolean | "needs-update" | undefined => {
    if (worksOn != null) return machines?.canAskEveryTime(worksOn, agent);
    return asksHere(agent);
  };
  /** The same, of its program as it is now. A changed answer goes to every shell. */
  const asksFirstNow = async (bot: WhereItRuns): Promise<void> => {
    const { agent, worksOn } = bot;
    const before = asksFirst(bot);
    if (worksOn != null) await machines?.canAskEveryTimeNow(worksOn, agent);
    else await options.canAskEveryTimeNow?.(agent, bot.id);
    if (asksFirst(bot) !== before) queueShell();
  };
  /** When this computer's program of each agent was last asked again for the shell. */
  const askedForShell = new Map<string, number>();
  /**
   * Whether a bot is shown as one a Member can't write to: only where its program is known not to
   * be held to it. Not looked at yet, changed since, or on a computer that isn't connected, it is
   * left to the send, which asks. A no is asked again behind the shell, at most once in
   * `FOLLOW_LOOK_MS`, as the program may be updated with nobody looking. `asks` is its `asksFirst`.
   */
  const cantChat = (bot: WhereItRuns, asks: ReturnType<typeof asksFirst>): boolean => {
    if (asks === true || asks === undefined) return false;
    const now = clock.now();
    // Another computer's are counted by the hub, which knows when it last looked.
    const due = now - (askedForShell.get(bot.agent) ?? Number.NEGATIVE_INFINITY) >= FOLLOW_LOOK_MS;
    if (bot.worksOn != null || due) {
      if (bot.worksOn == null) askedForShell.set(bot.agent, now);
      void asksFirstNow(bot);
    }
    return true;
  };
  /** Why a bot that asks before changes runs for nobody yet, as a Member reads it: undefined for any other. */
  const runsForNobody = ({
    agent,
    worksOn,
    permissions,
    name,
  }: Pick<ShellBot, "agent" | "permissions" | "name"> & WhereItRuns): string | undefined => {
    const cant = options.cantAskYet?.(agent, worksOn ?? null);
    return cant === "limited" || (cant && permissions === "ask")
      ? forOthers(notYetLine(cant, AGENT_NAMES[agent], nameInLine(name)))
      : undefined;
  };
  const cantChatWhy = (bot: Parameters<typeof runsForNobody>[0]) => {
    const why = runsForNobody(bot);
    return why !== undefined && { cantChatWhy: why };
  };
  /** Why their message or answer goes to no bot whose program can't ask (`cantAsk`). */
  const cantAskWhy = (state: StateView, botId: unknown): string => {
    const bot = state.bot(String(botId));
    return (bot && runsForNobody(bot)) ?? CANT_ASK_REFUSED;
  };
  /** Whether a Member's message to the bot is refused: not known is a no, but for one that waits. */
  const cantAsk = (state: StateView, botId: unknown): boolean => {
    const bot = state.bot(String(botId));
    if (bot === undefined || asksFirst(bot) === true) return false;
    // A turn for a computer that isn't connected waits, and is decided once it is back.
    return bot.worksOn === null || machines?.linked(bot.worksOn) === true;
  };
  /** The bot a message is for: in a chat it has, or the one a new chat is with or it is handed to. */
  const messagedBot = (state: StateView, kind: string, payload: Payload): unknown =>
    kind === "message.send" || kind === "message.settle" || kind === "message.at-reset"
      ? state.task(String(payload.taskId))?.botId
      : payload.botId;
  /** Whether a command says something to a bot: a message, or a new chat that begins with one. */
  const saysWords = (kind: string, { text, links }: Payload): boolean =>
    kind === "message.send" ||
    kind === "message.at-reset" ||
    kind === "task.handTo" ||
    (kind === "task.create" && (text !== undefined || links !== undefined));
  /**
   * What a Member's message, or an answer that would start a turn, waits for first: its bot's
   * program, asked its version again where the one last looked at would refuse it. Undefined when
   * there is nothing to ask.
   */
  const askedAgain = (kind: string, payload: Payload): Promise<unknown> | undefined => {
    const late = kind === "request.answer";
    if (!late && !saysWords(kind, payload)) return undefined;
    const bot = record.view((state) => {
      const botId = late
        ? lateBot(state, String(payload.turnId))
        : messagedBot(state, kind, payload);
      return cantAsk(state, botId) ? state.bot(String(botId)) : undefined;
    });
    return bot && asksFirstNow(bot);
  };
  /** Whether they may write in the chat. Without a role it is the owner's own app, or no team. */
  const mayWrite = (
    state: StateView,
    role: Standing | undefined,
    taskId: string,
    person: string | null,
  ): boolean =>
    writesIn(state, { owner: role === undefined || role === "original", person }, taskId);
  /**
   * Whether a person may answer or skip a question, or decline an approval: a question's only the
   * person whose chat it is. While its turn runs, a Member only in one their own words started, or
   * for a question in their chat, one held as a Member's anyway. Never a device that is nobody's.
   */
  const maySettle = (
    state: StateView,
    role: Standing | undefined,
    { kind, turnId, taskId }: Pick<AgentRequest, "kind" | "turnId" | "taskId">,
    person: string | null,
  ): boolean => {
    if (role === "unclaimed") return false;
    const question = kind === "question";
    if (question ? !mayWrite(state, role, taskId, person) : role === "unassigned") return false;
    if (role !== "member" || startedAsMember(state, turnId, person)) return true;
    if (!question) return false;
    return (
      (state.team() && state.turn(turnId)?.status !== "running") || heldAsMembers(state, turnId)
    );
  };
  /** Why an answer, a skip or a no is refused where `maySettle` says so. */
  const whyNotSettled = (
    state: StateView,
    request: Pick<AgentRequest, "kind" | "taskId">,
    viewer: Viewer,
  ): string =>
    request.kind === "question"
      ? (cantWrite(state, viewer, request.taskId, names.own()) ?? RUN_TAKES_NO_ANSWER)
      : viewer.standing === "unassigned"
        ? unmarkedChanges(names.own(), viewer.noDeviceMark)
        : ANSWER_REFUSED;
  /** The bot an answer in the turn would start a turn of: none while that turn runs. */
  const lateBot = (state: StateView, turnId: string): string | undefined => {
    const turn = state.turn(turnId);
    return turn === undefined || turn.status === "running"
      ? undefined
      : state.task(turn.taskId)?.botId;
  };
  /**
   * Whether a Member's answer would start a turn their bot can't run: its turn is over, and its
   * bot's program can't be held to ask first. The question stays open. Not known is a no to the
   * answer itself, which asks first (`askedAgain`); a card is shown as `shown`, by a known no alone.
   */
  const cantAskNow = (
    state: StateView,
    role: Standing | undefined,
    turnId: string,
    shown = false,
  ): boolean => {
    if (role !== "member") return false;
    const botId = lateBot(state, turnId);
    const bot = botId === undefined ? undefined : state.bot(botId);
    return bot !== undefined && cantAsk(state, bot.id) && !(shown && asksFirst(bot) === undefined);
  };
  /** Whether they may answer the request so that its bot goes on: an approval by `mayAllow`. */
  const mayAnswer = (
    state: StateView,
    role: Standing | undefined,
    request: AgentRequest,
    person: string | null,
    shown = false,
  ): boolean => {
    if (request.kind === "approval") return mayAllow(state, role, request);
    return (
      maySettle(state, role, request, person) && !cantAskNow(state, role, request.turnId, shown)
    );
  };
  /** Who a connection's cards are for (`devices/people.ts`). */
  const viewerOf = ({
    scopes: most = [],
    deviceId,
    mail,
    mailFiles,
    t3Code,
  }: Connection): Viewer => {
    const role = standing(most, deviceId);
    const owner = isOwners(most, deviceId);
    const person = deviceId === undefined ? null : devices.person(deviceId);
    return {
      standing: role,
      scopes: scopesFor(role, most),
      owner,
      person,
      ...(deviceId !== undefined && !owner && person === null && { nobodys: deviceId }),
      ...(markMissing(deviceId) && { noDeviceMark: true }),
      mail,
      mailFiles,
      t3Code,
    };
  };
  /** The send waiting on the request, for the email it shows. */
  const pendingOf = ({ id, turnId, action }: AgentRequest) => {
    const call = record.pendingMail.get(id);
    return call?.turnId === turnId && call.digest === action?.mail?.digest ? call : undefined;
  };
  /**
   * Whether a card for the use of this Mac takes a yes from a connection, or its no with
   * `declines`: a Member's no is taken in a turn of their own.
   */
  const mayGrant = (
    scopes: readonly Scope[],
    role: Standing | undefined,
    declines: boolean,
  ): boolean =>
    scopes.includes("owner") ||
    (options.macComputer !== undefined &&
      (scopes.includes("manage") || (role === "member" && declines)));
  /** Whether it may open System Settings for a permission of this Mac's (`computer.settings`). */
  const opensSettings = (scopes: readonly Scope[], role: Standing | undefined): boolean => {
    const needs = callScope("computer.settings", options.macComputer);
    return (
      needs !== undefined &&
      scopes.includes(needs) &&
      roleRefusal(role, "computer.settings") === undefined
    );
  };
  /** Whether a connection may change the setting `key` a bot asks to change: by its own command's right. */
  const maySet = (key: string, scopes: readonly Scope[]): boolean => {
    const command = settingCommand(key);
    const needs =
      command === undefined
        ? undefined
        : (commandScope(command) ??
          // A switch that is a call needs what the call needs here: this Mac's may be a manager's.
          callScope(command, options.macComputer, options.virtualScreen));
    return needs !== undefined && scopes.includes(needs);
  };
  /** What `command` takes from `viewer` for the open request: its answer, or yes, and its no. */
  const takenFrom = (state: StateView, request: AgentRequest, viewer: Viewer) => {
    const { standing: role, scopes, person } = viewer;
    const none = { answer: false, decline: false };
    if (!scopes.includes("operate")) return none;
    const { computer, macControl, macBlocked } = request.action ?? {};
    // Opening System Settings is this card's answer, and skipping it is its no.
    if (computer !== undefined && computer !== "consent")
      return {
        answer: opensSettings(scopes, role),
        decline: maySettle(state, role, request, person),
      };
    // An email's Send is also taken from a device the owner marked, for an account known as theirs;
    // from either only when its app is sent the whole email.
    const mail = request.action?.mail;
    const pending = mail && pendingOf(request);
    const sends =
      mail === undefined ||
      (seesMail(viewer, mail) &&
        (scopes.includes("owner") ||
          (viewer.owner && pending !== undefined && state.connectedHere(pending.connectionId))));
    return {
      answer:
        sends &&
        mayAnswer(state, role, request, person, true) &&
        (request.ownerOnly !== true || scopes.includes("owner")) &&
        (request.byOwner !== true || (viewer.owner && viewer.t3Code)) &&
        ((computer ?? macControl ?? macBlocked) === undefined || mayGrant(scopes, role, false)) &&
        (request.stopAsking === undefined || scopes.includes(commandScope("bot.update")!)) &&
        takenInWork(state, request.turnId, viewer.owner ? state.ownerPerson() : person),
      decline:
        maySettle(state, role, request, person) &&
        (computer === undefined || mayGrant(scopes, role, true)),
    };
  };
  /**
   * With a team, each waiting chat with the request it waits on for `viewer` (`devices/waits.ts`),
   * or, where all of them are for someone else, as it is but for them (`ShellTask.waitsForOthers`).
   */
  const waitsFor = (tasks: ShellTask[], viewer: Viewer): ShellTask[] =>
    record.view((state) => {
      if (!state.team()) return tasks;
      return tasks.map((task) => {
        if (task.asking === undefined) return task;
        const theirs = (turnId: string, requestId: string): boolean => {
          const request = state.request(turnId, requestId);
          return request !== undefined && tells(state, request, viewer);
        };
        if (theirs(task.asking.turnId, task.asking.requestId)) return task;
        const asking = state.askingFrom(task.id, theirs);
        if (asking !== undefined) return { ...task, asking, waitingFor: asking.kind };
        const { asking: others, ...rest } = task;
        const status = others.live ? "running" : "idle";
        return { ...rest, status, waitingFor: null, waitsForOthers: true as const };
      });
    });
  /** Of these runs, which wait on a request, those that wait for the person `to` is sent to. */
  const waitingRuns = (
    turnIds: readonly (string | null | undefined)[],
    to: Connection,
  ): ReadonlySet<string | null | undefined> => {
    if (turnIds.length === 0) return new Set();
    const viewer = viewerOf(to);
    return record.view((state) => {
      if (!state.team()) return new Set(turnIds);
      const theirs = (turnId: string) =>
        state
          .requestsOf(turnId)
          .some((each) => each.status === "open" && tells(state, each, viewer));
      return new Set(turnIds.filter((turnId) => turnId != null && theirs(turnId)));
    });
  };
  /** What a request says of people to `viewer`: who answered it, or who can now (`peopleOn`). */
  const peopleFor = (state: StateView, request: AgentRequest, viewer: Viewer) =>
    peopleOn(state, request, viewer, {
      viewer: () => takenFrom(state, request, viewer),
      owner: () =>
        (request.kind !== "question" || mayWrite(state, "original", request.taskId, null)) &&
        takenInWork(state, request.turnId, state.ownerPerson()),
      other: (role, person) =>
        mayAnswer(state, role, request, person, true) &&
        takenInWork(state, request.turnId, person) &&
        devices.has(person),
    });
  /**
   * Who started each chat as last looked up, kept until one is made: the shell goes out after every
   * event, to each connection. A request itself never goes by it.
   */
  let chatsFrom: ReadonlyMap<string, string> | undefined;
  const whoStarted = (state: StateView) => (chatsFrom ??= state.chatsFrom());
  /** Chats as `viewer` is sent them: with a team, with what they can't do in each. */
  const chatsFor = <T extends Task>(tasks: T[], viewer: Viewer): T[] =>
    record.view((state) => {
      if (!state.team()) return tasks;
      const from = whoStarted(state);
      const marked = marksFor(state, viewer);
      return tasks.map((task) => chatFor(state, task, viewer, from, marked));
    });
  /** Whether a call is of the person this connection is sent to (`Call.yours`). */
  const isYours = (connection: Connection, startedBy: string | null | undefined): boolean =>
    isTheirCall(startedBy ?? null, connection.scopes ?? [], connection.deviceId);
  /**
   * An open card only some may allow, an email's Send or one for the owner alone (`byOwner`): each
   * connection is told whether it may.
   */
  const opensTheirs = (request: { status?: unknown; action?: unknown; byOwner?: unknown }) =>
    request.status === "open" &&
    (request.byOwner === true || (request.action as RequestAction | undefined)?.mail !== undefined);
  /** What of a snapshot or a page of history the connection's app reads, each call said as `yours`. */
  const callsFor = <T extends Parameters<typeof viewHeld>[0] & { calls?: Call[] }>(
    given: T,
    to: Connection,
  ): T => {
    const held = viewHeld(given, to, isOwners(to.scopes ?? [], to.deviceId));
    if (held.calls === undefined || held.calls.length === 0) return held;
    const calls = record.view((state) =>
      held.calls!.map((call) => ({ ...call, yours: isYours(to, state.callStartedBy(call.id)) })),
    );
    return { ...held, calls };
  };
  /** A bot's change as the connection is sent it: of an app's own setting, whether it is `yours`. */
  const changeFor = (change: SettingChange, to: Connection): SettingChange =>
    isAppSettingKey(change.setting) ? { ...change, yours: isTheirApp(to, change) } : change;
  /** Whether the connection is kept from what bots do with the connected accounts. */
  const accountsClosed = (to: Connection): boolean => {
    const viewer = viewerOf(to);
    return record.view((state) => accountsClosedTo(state, viewer));
  };
  /**
   * Whether the connection is sent a message with this line: one for the owner only if it is theirs,
   * and that a run went without its bot's accounts only if those aren't closed to it.
   */
  const readsLine = (line: unknown, to: Connection, viewer = viewerOf(to)): boolean =>
    isAccountsOff(line) ? !accountsClosed(to) : viewer.owner || !isOwnersLine(line);
  /** A snapshot or a page of history as the connection is sent it. */
  const heldFor = <T extends Parameters<typeof callsFor>[0] & { items?: WorkItem[] }>(
    given: T,
    to: Connection,
  ): T => {
    const viewer = viewerOf(to);
    const open = record.view((state) => {
      const taskId = given.items?.[0]?.taskId;
      const items = given.items && taskId && withCommands(state, taskId, given.items);
      const held: T = items ? { ...given, items } : given;
      return viewer.owner ? held : closedHeld(held, state);
    });
    const called = callsFor(open, to);
    const all = called.messages.some(({ change }) => change !== undefined)
      ? {
          ...called,
          messages: called.messages.map((message) =>
            message.change === undefined
              ? message
              : { ...message, change: changeFor(message.change, to) },
          ),
        }
      : called;
    const lines = all.messages.filter(({ line }) => readsLine(line, to, viewer));
    const sees = seesMachines(to);
    const said = lines.filter(({ role }) => role === "person").map(({ id }) => id);
    const finished = to.briefOutcomes
      ? all.turns.filter((turn) => turn.status === "finished").map((turn) => turn.id)
      : [];
    const { labels, missing } = record.view((state) => ({
      labels: whoseMessages(state, said, viewer),
      missing: finished.length ? state.noBriefTurns(finished) : undefined,
    }));
    const held = {
      ...all,
      turns: all.turns.map((turn) => {
        const shown = failureFor(turn, sees);
        return missing?.has(turn.id) ? { ...shown, noBrief: true as const } : shown;
      }),
      messages: lines.map((message) => ({
        ...movedLineFor(sentLineFor(message), sees),
        ...labels.get(message.id),
      })),
    };
    if (!record.view((state) => state.team())) {
      if (!given.requests?.some(opensTheirs)) return held;
      const requests = record.view((state) =>
        given.requests!.map((request, at) => ({
          ...held.requests![at]!,
          ...peopleFor(state, request, viewer),
        })),
      );
      return { ...held, requests };
    }
    const messages = record.view((state) => {
      const kept = state.reactionsOn(held.messages.map(({ id }) => id));
      return held.messages.map((message) => ({
        ...message,
        ...lineFor(state, message.id, message.line, viewer, devices, noDeviceMark),
        ...(kept.has(message.id) && reactionsFor(state, kept.get(message.id)!, viewer)),
      }));
    });
    const { requests } = held;
    if (requests === undefined) return { ...held, messages };
    // By the request as given: an email is left out of `held` for an app that can't show one.
    const named = record.view((state) =>
      requests.map((request, at) => ({
        ...request,
        ...peopleFor(state, given.requests?.[at] ?? request, viewer),
      })),
    );
    return { ...held, messages, requests: named };
  };
  /**
   * A page of a task's history as `heldFor` leaves it. One it leaves no message of names its oldest,
   * as a page too large to send does, so the page before it can still be read.
   */
  const historyFor = (page: { turns: Turn[]; messages: Message[] }, to: Connection) => {
    const held = heldFor(page, to);
    const oldest = held.messages.length === 0 ? page.messages[0]?.id : undefined;
    return oldest === undefined ? held : { ...held, oldest };
  };
  /** What a search of the messages found, with who sent each. */
  const foundFor = <T extends { hits: Parameters<typeof hitsFor>[1] }>(
    found: T,
    to: Connection,
  ) => {
    const viewer = viewerOf(to);
    return record.view((state) => {
      const hits = hitsFor(state, found.hits, viewer, () => whoStarted(state));
      if (!to.botTeams) return { ...found, hits };
      return {
        ...found,
        hits: hits.map((hit) => {
          const teamAnswerIn = state.teamAnswerIn(hit.messageId);
          return teamAnswerIn === undefined ? hit : { ...hit, teamAnswerIn };
        }),
      };
    });
  };
  /** The chats a read offers to archive many at once: those this person may. */
  const oldRunsFor = ({ taskIds }: { taskIds: string[] }, to: Connection) => {
    const viewer = viewerOf(to);
    return { taskIds: record.view((state) => archivable(state, taskIds, viewer)) };
  };
  /** The routines whose runs this person left unread. */
  const unreadRoutinesFor = ({ routines }: { routines: UnreadRoutine[] }, to: Connection) => {
    const viewer = viewerOf(to);
    return { routines: record.view((state) => unreadFor(state, routines, viewer)) };
  };
  /** What a bot team's chat reads of its bots' tasks, their requests and runs as `heldFor` has them. */
  type TeamChat = Partial<BotTeamEntries & BotTeamAskedList>;
  const teamChatFor = (value: TeamChat, connection: Connection): TeamChat => {
    const { entries, asked } = value;
    const waiting = asked?.filter(({ state }) => state === "waiting") ?? [];
    const theirs = waitingRuns(
      waiting.map(({ run }) => run?.id),
      connection,
    );
    const seen = (turns: Turn[], requests: AgentRequest[]) =>
      heldFor({ turns, messages: [], requests }, connection);
    const viewer = viewerOf(connection);
    const canAnswer = (turnId: string) =>
      record.view(
        (state) =>
          !state.team() ||
          state
            .requestsOf(turnId)
            .some(
              (request) =>
                request.status === "open" &&
                request.kind === "question" &&
                !request.secret &&
                takenFrom(state, request, viewer).answer,
            ),
      );
    return {
      ...value,
      ...(entries && {
        entries: entries.map((entry) =>
          entry.kind === "request"
            ? { ...entry, request: seen([], [entry.request]).requests[0]! }
            : entry,
        ),
      }),
      ...(asked && {
        asked: asked.map((each) => ({
          ...each,
          ...(each.openQuestion && each.run && { openQuestion: canAnswer(each.run.id) }),
          ...(each.state === "waiting" &&
            !theirs.has(each.run?.id) && { state: "working" as const }),
          run: each.run && seen([each.run], []).turns[0]!,
        })),
      }),
    };
  };
  /**
   * With a team, the viewer an event of a request, of a person's message, file or reaction, or of a
   * line about the owner's accounts or what one person did is told apart for. Even without a team,
   * a client's message and a card only some may allow depend on the viewer.
   */
  const eventViewer = ({ kind, payload }: StoredEvent, to: Connection): Viewer | undefined =>
    (kind === "request.changed" ||
      kind === "request.answered" ||
      kind === "file.put" ||
      kind === "message.reacted" ||
      (kind === "message.sent" && (payload.role === "person" || isToldApart(payload.line)))) &&
    ((kind === "message.sent" && payload.byClient === true) ||
      (kind === "request.changed" && opensTheirs(payload)) ||
      record.view((state) => state.team()))
      ? viewerOf(to)
      : undefined;
  /**
   * Whether the connection is sent the event at all: a line only some read as `readsLine` says, and
   * with a team a mark only if it is its own person's, and an email's file as the email is.
   */
  const isSent = (event: StoredEvent, to: Connection): boolean =>
    event.kind === "task.marked" && record.view((state) => state.team())
      ? isTheirMark(event.payload, viewerOf(to))
      : cardFile(event)
        ? !accountsClosed(to)
        : readsLine(event.payload.line, to);
  /** A step's event with what its command does, where it is one (`WorkItem.does`). */
  const stepFor = ({ taskId }: StoredEvent, payload: Payload): Payload => {
    const { itemId, turnId, kind, title } = payload;
    if (kind !== "command" || taskId === null) return payload;
    const step = { id: String(itemId), turnId: String(turnId), kind, title: String(title) };
    const [{ does } = {}] = record.view((state): Partial<WorkItem>[] =>
      withCommands(state, taskId, [step]),
    );
    return does === undefined ? payload : { ...payload, does };
  };
  const closesEvent = (event: StoredEvent, to: Connection): boolean =>
    event.kind === "item.changed"
      ? !isOwners(to.scopes ?? [], to.deviceId)
      : saysAccounts(event) && accountsClosed(to);
  /** An event as the connection is sent it: a request's or a message's with its people now. */
  const eventFor = (
    given: StoredEvent,
    to: Connection,
    viewer = eventViewer(given, to),
    closed = closesEvent(given, to),
    labels?: ReturnType<typeof whoseMessages>,
  ) => {
    // What a program says of a command is the engine's alone (`checkins/unread.ts`).
    const { onlyReads: _, ...payload } = given.payload;
    const said =
      given.kind === "item.changed" ? { ...given, payload: stepFor(given, payload) } : given;
    const open = closed ? record.view((state) => closedEvent(said, state)) : said;
    const seen = viewEvent(open, to, isOwners(to.scopes ?? [], to.deviceId));
    const change = seen.kind === "message.sent" ? seen.payload.change : undefined;
    const event =
      seen.kind !== "message.sent"
        ? seen.kind === "turn.ended"
          ? { ...seen, payload: failureFor(seen.payload, seesMachines(to)) }
          : seen
        : {
            ...seen,
            payload: {
              ...movedLineFor(sentLineFor(seen.payload), seesMachines(to)),
              ...(change !== undefined && { change: changeFor(change as SettingChange, to) }),
            },
          };
    if (to.briefOutcomes && event.kind === "turn.ended" && event.payload.status === "finished") {
      const id = String(event.payload.turnId);
      if (record.view((state) => state.noBriefTurns([id]).has(id))) {
        return { ...event, payload: { ...event.payload, noBrief: true } };
      }
    }
    if (event.kind === "call.started") {
      const yours = isYours(to, given.payload.startedBy as string | null);
      return { ...event, payload: { ...event.payload, yours } };
    }
    if (event.kind === "import.messages") {
      // Asked first: the record can't be read again inside a read of it.
      const reader = viewerOf(to);
      return {
        ...event,
        payload: record.view((state) => movedFor(state, event.payload, reader)),
      };
    }
    if (viewer === undefined) return event;
    if (event.kind === "file.put")
      return { ...event, payload: record.view((state) => putFor(state, given, viewer)) };
    if (event.kind === "message.reacted") {
      const kept = given.payload.reactions as KeptReaction[];
      const told = record.view((state) => reactionsFor(state, kept, viewer));
      return { ...event, payload: { ...event.payload, ...told } };
    }
    if (event.kind === "message.sent") {
      const id = String(event.payload.messageId);
      if (event.payload.role !== "person") {
        const line = record.view((state) =>
          lineFor(state, id, event.payload.line, viewer, devices, noDeviceMark),
        );
        return { ...event, payload: { ...event.payload, ...line } };
      }
      const whose = (labels ?? record.view((state) => whoseMessages(state, [id], viewer))).get(id);
      return { ...event, payload: { ...event.payload, ...whose } };
    }
    const { turnId, requestId, status = "answered" } = event.payload;
    const people = record.view((state) => {
      const request = state.request(String(turnId), String(requestId));
      if (request === undefined || request.status !== status) return {};
      return peopleFor(state, request, viewer);
    });
    return { ...event, payload: { ...event.payload, ...people } };
  };
  /**
   * `checkins.list`'s or `checkin.get`'s answer: with a team, each routine that is someone else's
   * says so (`routineFor`). Once people are managed here, also whose each is, to the owner and to
   * those who may change any (`whoseRoutine`).
   */
  const routinesFor = (kind: string, answer: ServerFrame, to: Connection): ServerFrame => {
    if (kind !== "checkins.list" && kind !== "checkin.get") return answer;
    if (answer.t !== "answer" || !answer.ok) return answer;
    const viewer = viewerOf(to);
    const { standing: role, owner } = viewer;
    const named =
      peopleManaged &&
      (owner || (role !== undefined && role !== "member" && role !== "unassigned"));
    return record.view((state) => {
      const team = state.team();
      const now = clock.now();
      const shown = <T extends ShownCheckIn | ListedCheckIn>(routine: T): T => {
        // The clock on the device can be ahead of the one that decides Skip and Undo.
        const { schedule, skipAt, nextRunAt } = routine;
        const skipAction =
          skipAt !== undefined && skipAt > now
            ? "undo"
            : routine.purpose !== "brief" &&
                schedule.kind !== "once" &&
                nextRunAt !== null &&
                nextRunAt > now
              ? "skip"
              : undefined;
        return {
          ...(team ? routineFor(state, routine, viewer) : routine),
          ...(named && whoseRoutine(state, routine, viewer)),
          ...(skipAction && { skipAction }),
        };
      };
      if (kind === "checkin.get") {
        const { runGuard: guard, ...routine } = shown(answer.value as ShownCheckIn);
        const theirs = guard !== undefined && routine.cantReword !== true;
        return { ...answer, value: { ...routine, ...(theirs && { runGuard: guard }) } };
      }
      const page = answer.value as { checkIns: ListedCheckIn[] };
      return { ...answer, value: { ...page, checkIns: page.checkIns.map(shown) } };
    });
  };
  /**
   * The task of the first bot that the running turn `turnId` messaged and still waits for, whose
   * first run there waits on an approval that `viewer` is told of and may give. Not one whose reply
   * comes back by itself, as the turn doesn't wait for it, nor any of a turn that answers a reply:
   * the record can't tell which of its calls wait.
   */
  const helperWaiting = (
    state: StateView,
    turnId: string,
    viewer: Viewer,
    kinds: ReadonlySet<string>,
  ): string | undefined => {
    const lead = state.turn(turnId);
    if (lead?.status !== "running" || lead.stopRequested || answersReply(state, lead))
      return undefined;
    return state.handoffsOf(lead.id).find((handoff) => {
      const { tool, stop, replyBack, replyLate, sourceTaskId, taskId } = handoff;
      if (tool !== "message_bot" || stop !== null || replyBack || replyLate) return false;
      const turn = handoff.turnId === null ? undefined : state.turn(handoff.turnId);
      const task = state.task(taskId);
      const agent = state.bot(handoff.botId)?.agent;
      return (
        sourceTaskId === lead.taskId &&
        turn?.taskId === taskId &&
        turn.status === "running" &&
        !turn.stopRequested &&
        task?.archivedAt === null &&
        agent !== undefined &&
        kinds.has(agent) &&
        state
          .openRequests(taskId)
          .some(
            (request) =>
              request.turnId === turn.id &&
              request.kind === "approval" &&
              tells(state, request, viewer) &&
              takenFrom(state, request, viewer).answer,
          )
      );
    })?.taskId;
  };
  /**
   * `checkin.runs`' or `checkins.runs`' answer: a run waits only for those it tells (`waits.ts`),
   * and one queued behind such a run waits for its work to anyone else. It names the machine it
   * starts on only to whoever is shown the machines. One that doesn't wait for them itself names the
   * task of a bot it waits for that does (`waitingTaskId`).
   */
  const runsFor = (kind: string, answer: ServerFrame, to: Connection): ServerFrame => {
    if (kind !== "checkin.runs" && kind !== "checkins.runs") return answer;
    if (answer.t !== "answer" || !answer.ok) return answer;
    const page = answer.value as { runs: ListedRun[] };
    const waiting = page.runs.filter(({ turn }) => turn?.waiting).map(({ turnId }) => turnId);
    const theirs = waitingRuns(waiting, to);
    const machines = seesMachines(to);
    const viewer = viewerOf(to);
    /** Whether the answer the run's chat waits for ahead of it is this person's to give. */
    const answers = ({ taskId }: ListedRun): boolean => {
      const ahead = taskId === null ? undefined : record.view((state) => state.runningTurn(taskId));
      return waitingRuns([ahead?.id], to).has(ahead?.id);
    };
    const runs = page.runs.map((run) => {
      if (run.turn === null) return run;
      const { waiting: waits, waitsFor, waitsOn, ...turn } = run.turn;
      const direct = waits && theirs.has(run.turnId);
      const { turnId } = run;
      const waitingTaskId =
        direct || turnId === null || turn.state !== "running"
          ? undefined
          : record.view((state) => helperWaiting(state, turnId, viewer, to.kinds));
      const asked = waitsOn === "answer" || waitsOn === "approval";
      return {
        ...run,
        turn: {
          ...failureFor(turn, machines),
          ...(direct && { waiting: waits }),
          ...(waitingTaskId !== undefined && { waitingTaskId }),
          ...(waitsFor !== undefined && machines && { waitsFor }),
          ...(waitsOn && { waitsOn: asked && !answers(run) ? ("work" as const) : waitsOn }),
        },
      };
    });
    return { ...answer, value: { ...page, runs } };
  };
  /** The computer's Tailscale name and the like: the owner's alone, as `tunnel.look` answers it. */
  const seesTunnel = (connection: Connection): boolean => connection.deviceId === undefined;
  const seesLan = (connection: Connection): boolean => seesTunnel(connection) || connection.lan;
  /** Whose Slack and Discord a connection is shown; each person's own differs. */
  const whoseLinks = (connection: Connection): string => {
    if (options.serviceLinks === undefined) return "";
    const from = fromOf(connection.scopes ?? [], connection.deviceId);
    // A linking is shown on the device it began on alone.
    return from === undefined
      ? ""
      : `${from.allowed} ${from.owner} ${from.person ?? ""} ${from.device ?? ""}`;
  };
  /** The chats whose running turn doesn't take the connection's words, by whose it holds. */
  const apartFor = (connection: Connection): string[] => {
    const { scopes = [], deviceId } = connection;
    const from = fromOf(scopes, deviceId);
    if (from === undefined) return [];
    const isTheirs = (device: string | null) => isTheirCall(device, scopes, deviceId);
    return record.view((state) => waitsForWords(state, { from, isTheirs }));
  };
  /** All that decides what of the list of chats a connection is sent, a part on each line. */
  const shellKey = (connection: Connection, apart: readonly string[]): string =>
    [
      seesAccounts(connection),
      seesFolders(connection),
      seesWork(connection),
      connection.allowedReads === true,
      connection.botTeams,
      connection.apps,
      connection.appsStay,
      connection.limitIn,
      connection.widgets,
      needsWidgets(connection),
      seesTunnel(connection),
      lan !== undefined && seesLan(connection),
      seesMachines(connection),
      isMember(connection),
      isOwners(connection.scopes ?? [], connection.deviceId),
      connection.deviceId === undefined ? "" : devices.person(connection.deviceId),
      watchesMac(connection),
      changesMac(connection),
      answersJoins(connection),
      letsIn(connection),
      isOwnersDevice(connection),
      markMissing(connection.deviceId),
      setsTurnLimit(connection),
      standing(connection.scopes ?? [], connection.deviceId),
      seesPeople(connection),
      whoseLinks(connection),
      connection.needsPlan,
      connection.holds !== undefined,
      apart,
      [...connection.kinds].sort(),
    ]
      .map(String)
      .join("|");

  /** Goes up whenever `people.list` may read otherwise (`Shell.people`). */
  let peopleVersion = 0;
  const peopleRead = (): void => {
    peopleVersion += 1;
    queueShell();
    queueMicrotask(devicesChanged);
  };
  /**
   * Every open chat is sent anew, once what changed is done: who may answer in it, and whose each
   * message is, goes by the people.
   */
  let chatsQueued = false;
  const queueChats = (): void => {
    if (chatsQueued) return;
    chatsQueued = true;
    queueMicrotask(() => {
      chatsQueued = false;
      if (closing !== undefined) return;
      try {
        for (const connection of connections) {
          if (connection.refused) continue;
          for (const taskId of [...connection.tasks.keys()]) refreshTask(connection, taskId);
        }
      } catch (error) {
        lastError = error;
      }
    });
  };
  /** Who of the team has a device, as of the last look: only they can answer a card (`canAnswer`). */
  let reached: string | undefined;
  const devicesChanged = (): void => {
    if (closing !== undefined) return;
    const [before, now] = [reached, (reached = devices.withDevice().join(" "))];
    if (before !== undefined && before !== now) queueChats();
  };
  queueMicrotask(devicesChanged);
  let hasTeam = record.view((state) => state.team());
  const ownerKnown = () => record.view((state) => state.ownerPerson()) !== null;
  let hadOwner = ownerKnown();
  /**
   * Someone joined, was given another role or was removed. A removal ends their devices; either
   * ends the codes they made and those for them. A device whose role changed connects again, as its
   * welcome says what it may do. The open chats are sent anew, with a team also as the owner gives
   * themselves another name, which its cards and messages say, and once something first made their
   * reference: from then on a message that names nobody isn't theirs (`isSendersOwn`).
   */
  const peopleChanged = ({ kind, payload }: StoredEvent): void => {
    if (!hadOwner && ownerKnown()) {
      hadOwner = true;
      if (record.view((state) => state.team())) queueChats();
    }
    if (kind === "owner.named") {
      peopleRead();
      if (record.view((state) => state.team())) queueChats();
      return;
    }
    if (!["person.joined", "person.role.changed", "person.removed"].includes(kind)) return;
    if (kind === "person.joined" && !hasTeam) {
      hasTeam = true;
      for (const connection of connections)
        if (!connection.refused && hasQueuedAnswer(connection) && accountsClosed(connection))
          connection.socket.terminate();
    }
    const person = String(payload.personId);
    peopleRead();
    if (kind !== "person.joined") devices.dropCodesOf(person);
    if (kind === "person.removed") devices.endPerson(person);
    if (kind === "person.role.changed")
      connectAgain(({ deviceId }) => deviceId !== undefined && devices.person(deviceId) === person);
    queueChats();
  };

  /**
   * Whether a shell goes to `connection` now. A whole one grows with every chat, so on a slow link
   * they would pile up until the socket is cut (`MAX_BUFFERED_BYTES`): while one is on its way no
   * other is sent, and what changed meanwhile goes in the one after it, as it stands then. On its
   * way until `ws` calls back: the system has taken all of it, not that the app has received it, so
   * what the system's own buffer holds can still be ahead of the next.
   */
  const takesShell = (connection: Connection): boolean => {
    if (!connection.shell) return false;
    if (connection.shellOut !== "no") connection.shellOut = "out, changed since";
    return connection.shellOut === "no";
  };
  /** Each view's shell, until something in it changes: slow connections share it. */
  const shellViews = new Map<string, ShellView>();
  /** The tasks `connection` is sent of `all` while it takes the list in parts, in their order. */
  const sentOf = (
    { holds, more, room: asked, since }: Connection,
    part: Set<string>,
    { tasks: all, botTeams, apps, serviceLinks }: ShellFrame,
    rows: ReadonlyMap<string, string>,
  ): ShellTask[] => {
    if (holds) {
      const held = new Set(marksIn(holds));
      for (const { id } of all) if (held.has(markOf(rows.get(id)!))) part.add(id);
    }
    // What the app opens a bot, a team or an app at, and what it says how it stands now.
    const now = new Set([
      ...(botTeams ?? []).map(({ chatId }) => chatId),
      ...(apps ?? []).map(({ taskId }) => taskId),
      ...(serviceLinks?.waiting ?? []).map(({ taskId }) => taskId),
    ]);
    for (const { id, isMain, running, status, lastSequence, askedFromChat } of all)
      if (isMain || running || ["queued", "waiting"].includes(status) || lastSequence > since)
        now.add(id).add(askedFromChat ?? null);
    let room = more ? asked : 0;
    for (const { id } of all) {
      if (part.has(id) || (room <= 0 && !now.has(id))) continue;
      part.add(id);
      room -= rows.get(id)!.length;
    }
    return all.filter(({ id }) => part.has(id));
  };
  /** The shell `connection` is sent next: whole, or what changed since the one before (`changes`). */
  const nextShell = (connection: Connection, shell?: ReturnType<typeof readShell>): string => {
    const apart = apartFor(connection);
    const key = shellKey(connection, apart);
    const view = shellViews.get(key) ?? { frame: shellFrame(connection, apart, shell) };
    shellViews.set(key, view);
    const { frame } = view;
    const held = connection.rows;
    const version = widgetVersionFor(connection);
    const lostWidgets = connection.widgetVersion !== undefined && version === undefined;
    connection.widgetVersion = version;
    const told = [...connection.news];
    connection.news.clear();
    let listed = frame.tasks;
    let more: boolean | undefined;
    if (connection.changes) {
      const all = (view.rows ??= new Map(
        frame.tasks.map((task) => [task.id, JSON.stringify(task)]),
      ));
      connection.rows = all;
      const { part } = connection;
      if (part) {
        listed = sentOf(connection, part, frame, all);
        connection.rows = new Map(listed.map(({ id }) => [id, all.get(id)!]));
        if (connection.more) {
          more = listed.length < frame.tasks.length;
          connection.partAt = clock.now();
        }
        connection.more = false;
        // Said to be the last one: `more` is only in a shell that was asked for.
        if (more === false) connection.part = undefined;
      }
    }
    const { rows, holds } = connection;
    const marked = (tasks: readonly { id: string }[]) =>
      holds === undefined ? [] : tasks.map(({ id }) => markOf(rows?.get(id) ?? ""));
    const back = held === undefined && holds ? sinceHeld(marked(listed), holds) : undefined;
    if (holds) connection.holds = "";
    const whole = () =>
      JSON.stringify({
        ...{ ...frame, tasks: listed },
        ...(holds !== undefined && { marks: marked(listed).join("") }),
        ...(more !== undefined && { more }),
      });
    if (rows === undefined || (held === undefined && back === undefined))
      return more === undefined ? (view.whole ??= whole()) : whole();
    const nth = (connection.nth += 1);
    const at =
      back?.at ??
      [...listed.keys()].filter(
        (place) => rows.get(listed[place]!.id) !== held?.get(listed[place]!.id),
      );
    const gone = [...(held?.keys() ?? [])].filter((id) => !rows.has(id));
    const tasks = at.map((place) => listed[place]!);
    const news = told.filter((id) => rows.has(id));
    const changed = {
      ...{ nth, at, gone, of: rows.size },
      ...(back && { lost: back.lost }),
      ...(news.length > 0 && { news }),
    };
    return JSON.stringify({
      ...{ ...frame, tasks, changed },
      ...(holds !== undefined && { marks: marked(tasks).join("") }),
      ...(more !== undefined && { more }),
      ...(lostWidgets && { widgets: [] }),
    });
  };
  const sendShell = (connection: Connection, text = nextShell(connection)): void => {
    connection.shellOut = "out";
    sendText(connection, text, () => {
      const changed = connection.shellOut === "out, changed since";
      connection.shellOut = "no";
      if (!changed || !connection.shell || connection.refused || closing !== undefined) return;
      try {
        sendShell(connection);
      } catch (error) {
        lastError = error;
      }
    });
  };
  // One shell frame after a commit's events, however many there were.
  let shellQueued = false;
  let runsHeld = false;
  const queueShell = (): void => {
    shellViews.clear();
    if (shellQueued) return;
    shellQueued = true;
    queueMicrotask(() => {
      shellQueued = false;
      const followers = [...connections].filter(takesShell);
      if (followers.length === 0 || closing !== undefined) return;
      const texts: string[] = [];
      try {
        const shell = readShell(
          followers.some((each) => each.apps),
          followers.some(needsWidgets),
        );
        for (const connection of followers) texts.push(nextShell(connection, shell));
      } catch {
        return; // The record was closed after the commit: there is nothing more to tell.
      }
      followers.forEach((connection, n) => sendShell(connection, texts[n]!));
    });
  };
  /** `ShellBot.filesRev` of each bot, and `Shell.profileRev` under null. */
  const filesRevs = new Map<string | null, number>();
  const filesHeld = new Map<string | null, { again: boolean }>();
  /**
   * Has the apps read again what changed: at once, and once more after `FILES_EVERY_MS` for all that
   * changed meanwhile, so a person or a run that saves many things is no read for each.
   */
  const filesChanged = (botId: string | null): void => {
    const held = filesHeld.get(botId);
    if (held !== undefined) {
      held.again = true;
      return;
    }
    const mine = { again: false };
    filesHeld.set(botId, mine);
    queueMicrotask(() => {
      // One save says it more than once, all before this.
      mine.again = false;
      filesRevs.set(botId, (filesRevs.get(botId) ?? 0) + 1);
      queueShell();
      clock.after(FILES_EVERY_MS, () => {
        filesHeld.delete(botId);
        if (mine.again) filesChanged(botId);
      });
    });
  };
  let endedQueued = false;
  /**
   * An open chat whose `accounts-ended` line names a device is sent anew, on any device, once one
   * was marked, renamed or removed, or its app says whether it can show the code to be marked: the
   * line goes by how the devices stand now.
   */
  const queueEnded = (): void => {
    if (endedQueued) return;
    endedQueued = true;
    queueMicrotask(() => {
      endedQueued = false;
      if (closing !== undefined) return;
      try {
        for (const connection of connections) {
          if (connection.refused) continue;
          for (const taskId of [...connection.tasks.keys()])
            if (record.view((state) => state.endedByDevice(taskId)) !== undefined)
              refreshTask(connection, taskId);
        }
      } catch (error) {
        lastError = error;
      }
    });
  };

  /** The chats a card about a connected account settled in, sent anew once to whom it is closed. */
  const settledIn = new Set<string>();
  const queueClosed = (settled: string): void => {
    settledIn.add(settled);
    if (settledIn.size > 1) return;
    queueMicrotask(() => {
      const tasks = [...settledIn];
      settledIn.clear();
      if (closing !== undefined) return;
      try {
        for (const connection of connections) {
          if (connection.refused || !tasks.some((taskId) => connection.tasks.has(taskId))) continue;
          // An app that doesn't read `settledPrompt` was sent the chat in place of the answer.
          if (!connection.settledPrompts || !accountsClosed(connection)) continue;
          for (const taskId of tasks)
            if (connection.tasks.has(taskId)) refreshTask(connection, taskId);
        }
      } catch (error) {
        lastError = error;
      }
    });
  };

  const compiled = compiledSources();
  /** What `app.save-page` keeps of a page: its file as it is, whole, or undefined. */
  const pageSource = ({ taskId, fileId }: Payload): string | undefined => {
    const read = (readTable["task.file"] as DirectRequest | undefined)?.({ taskId, fileId });
    const file =
      read && "value" in read ? (read.value as { bytes: string; done: boolean }) : undefined;
    return file?.done ? Buffer.from(file.bytes, "base64").toString("utf8") : undefined;
  };

  /** Whether the record keeps a receipt under `id`; true as well when it can't say. */
  const isKept = (id: string): boolean => {
    try {
      return record.decided([id]).has(id);
    } catch {
      return true;
    }
  };
  /**
   * `record.commit`. An error after the record kept the command is no failure of it: sent again
   * under its id, it writes nothing and answers with the receipt.
   */
  const commitKept = (sent: Command): CommitResult => {
    try {
      return record.commit(sent);
    } catch (error) {
      if (!isKept(sent.id)) throw error;
      lastError = error;
      logFault(sent.kind, error);
      return record.commit(sent);
    }
  };
  /** Someone follows the shell: a look at the programs it shows, none of which a copy starts. */
  const lookAround = (): void => {
    if (copyRefuses() !== undefined) return;
    tunnel?.followed();
    programs?.followed();
  };
  /** Why nothing is changed here now: this engine is a copy whose bots don't work here. */
  const copyRefuses = (): string | undefined => {
    const state = options.copied?.state();
    return state === undefined ? undefined : copiedRefusal(state, names.own());
  };

  // A checked Run now goes through receive again for fresh permissions, without a second read.
  const checked = new WeakMap<ClientFrame, string[]>();
  type PutBack = boolean | "keptOther";
  const command = (
    scopes: readonly Scope[],
    frame: ClientFrame & { t: "command" },
    deviceId: string | undefined,
    localOwner: boolean,
    role: Standing | undefined,
    connection: Connection,
    putBack: PutBack = false,
    /** For the Undo of an app's own setting alone: whether it is this person's (`isTheirApp`). */
    theirs?: boolean,
    looked = false,
  ): ServerFrame | undefined => {
    const { id, kind, payload } = frame;
    const viewer = viewerOf(connection);
    if (id.startsWith(REPORT_ID_PREFIX))
      return { t: "result", id, ok: false, reason: "reserved id" };
    // Each start, send and settle id is reserved for its own kind.
    if (
      (isStartId(id) && kind !== "import.start") ||
      (isSettleId(id) && kind !== "import.settle") ||
      (isCallStartId(id) && kind !== "call.start") ||
      (isCallSettleId(id) && kind !== "call.settle") ||
      (isMessageSendId(id) && kind !== "message.send") ||
      (isMessageSettleId(id) && kind !== "message.settle")
    )
      return { t: "result", id, ok: false, reason: "reserved id" };
    const needs = commandScope(kind);
    if (needs === undefined) return { t: "result", id, ok: false, reason: "unknown command" };
    // Only who can see the computers may name one.
    if (kind === "message.send" && payload.retryOn !== undefined && !seesMachines(connection))
      return { t: "result", id, ok: false, reason: "not allowed" };
    if (!(theirs ?? scopes.includes(needs)))
      return { t: "result", id, ok: false, reason: "not allowed" };
    const refused =
      theirs === true
        ? undefined
        : roleRefusal(role, judgedAs(kind, payload), names.own(), viewer.noDeviceMark);
    if (refused !== undefined) return { t: "result", id, ok: false, reason: refused };
    const copy = copyRefuses();
    if (copy !== undefined) return { t: "result", id, ok: false, reason: copy };
    // The rest of a call's commands still work, so one from before calls went off can be ended.
    if (kind === "call.start" && !callsOn) return { t: "result", id, ok: false, reason: CALLS_OFF };
    if (APPS_OFF !== undefined && isOfApps(kind))
      return { t: "result", id, ok: false, reason: APPS_OFF };
    if (!peopleManaged && PEOPLE_REQUESTS.has(kind))
      return { t: "result", id, ok: false, reason: PEOPLE_OFF };
    // With no team yet there is no role to go by, and none of these is anyone's but the owner's.
    if (
      (PEOPLE_REQUESTS.has(kind) || kind === "widget.remove") &&
      role === undefined &&
      !isOwners(scopes, deviceId)
    )
      return { t: "result", id, ok: false, reason: OWNER_DOES };
    const person = deviceId === undefined ? null : devices.person(deviceId);
    // A new grant is the local owner's alone. The owner's credential through another host or a
    // listener on every address can still take access away (Off, Remove), never give it.
    if (kind === "grant.set" && payload.mode !== "off" && !localOwner)
      return { t: "result", id, ok: false, reason: "not allowed" };
    // A settle goes under the one id made from its start's, checked before the record, so no other
    // receipt kept under the id it came with is read out or given back: the same words for all.
    if (
      kind === "import.settle" &&
      !(isStartId(payload.commandId) && id === settleIdOf(payload.commandId))
    ) {
      return { t: "result", id, ok: false, reason: NOT_SETTLEABLE };
    }
    if (
      kind === "call.settle" &&
      !(isCallStartId(payload.commandId) && id === callSettleIdOf(payload.commandId))
    ) {
      return { t: "result", id, ok: false, reason: CALL_NOT_SETTLEABLE };
    }
    // Undo of a chat deletes a task, which takes `operate` besides the import's `manage`.
    if (kind === "import.undo.task" && !scopes.includes("operate"))
      return { t: "result", id, ok: false, reason: "not allowed" };
    // A folder of the person's choosing lets a program run on it, as a confirm does: the owner's
    // alone. With none given, the engine makes the subscription's own, which `manage` may ask for.
    if (kind === "subscription.add" && payload.home != null && !scopes.includes("owner"))
      return { t: "result", id, ok: false, reason: "not allowed" };
    const reason = record.view(
      (state) =>
        notWritten(state, viewer, kind, payload, names.own()) ??
        (role === "member" ? notTheirs(state, person, kind, payload) : undefined),
    );
    if (reason !== undefined) return { t: "result", id, ok: false, reason };
    // Refused before it is kept, so the words stay where they were written.
    if (role === "member" && (kind === "message.settle" || saysWords(kind, payload))) {
      const never = record.view((state) => {
        const botId = messagedBot(state, kind, payload);
        return cantAsk(state, botId) ? cantAskWhy(state, botId) : undefined;
      });
      if (never !== undefined) return { t: "result", id, ok: false, reason: never };
    }
    // Asked of every settle before its receipt is looked for, so a repeat is held to it too.
    if (kind === "message.settle" && !record.view((state) => mayBeSettled(state, id, payload)))
      return { t: "result", id, ok: false, reason: MESSAGE_NOT_SETTLEABLE };
    // A task a message links is one its bot may read from then on: only a caller that may read
    // it links it. The refusal is about every link at once, so it names none.
    const links =
      kind === "message.send" || kind === "task.create" || kind === "task.handTo"
        ? payload.links
        : undefined;
    if (Array.isArray(links) && links.length > 0 && !scopes.includes(FOLLOW_SCOPE)) {
      return { t: "result", id, ok: false, reason: LINK_NOT_YOURS };
    }
    /** The answer to a command the record has kept: what fails after that is no refusal. */
    let took: ServerFrame | undefined;
    try {
      // A call belongs to the person who started it. One that isn't there is refused by its command.
      const named = callNamed(kind, payload);
      if (named !== null) {
        const startedBy = record.view((state) => state.callStartedBy(named));
        if (startedBy !== undefined && !isTheirCall(startedBy, scopes, deviceId))
          return { t: "result", id, ok: false, reason: CALL_NOT_YOURS };
      }
      // The original owner still approves directly. A paired device must belong to the
      // person who connected this particular account. Declining or skipping sends nothing.
      let approved: (() => void) | undefined;
      if (kind === "request.answer") {
        const { turnId, requestId } = payload;
        const request =
          typeof turnId === "string" && typeof requestId === "string"
            ? record.view((state) => state.request(turnId, requestId))
            : undefined;
        const mail = request?.action?.mail;
        const chosen = (payload.answer as { optionId?: unknown } | null)?.optionId;
        if (request?.status === "open" && mail && chosen !== DECLINE) {
          const pending = pendingOf(request);
          const owner = connectedAccounts(scopes, deviceId);
          const paired = deviceId !== undefined && devices.ownerApproval(deviceId);
          const permitted = () =>
            !!paired &&
            paired() &&
            pending !== undefined &&
            record.view((state) => state.connectedHere(pending.connectionId));
          if (!owner && (chosen !== MAIL_SEND || !permitted())) {
            if (chosen === MAIL_SEND) refusedSend(request, deviceId);
            return {
              t: "result",
              id,
              ok: false,
              reason: record.view((state) => mailRefused(state, viewer, mail.from, names.own())),
            };
          }
          // Nobody approves an email, or its files, their app wasn't sent whole, whatever the command
          // names.
          if (chosen === MAIL_SEND && !seesMail(viewer, mail)) {
            refusedSend(request, deviceId);
            return { t: "result", id, ok: false, reason: MAIL_UNSEEN };
          }
          // The normal answer check still requires this card's digest. Only the command
          // that actually moved this request to sending may record who approved it.
          if (pending && chosen === MAIL_SEND) {
            approved = () => {
              pending.approvedBy = owner ? "owner" : permitted;
            };
          }
        }
      }
      // A bot's change of a setting is undone with that setting's own right.
      if (kind === "setting.undo" && !theirs && typeof payload.changeId === "string") {
        const { changeId } = payload;
        const key = record.view((state) => state.settingChange(changeId))?.change.setting;
        if (key !== undefined && !maySet(key, scopes))
          return { t: "result", id, ok: false, reason: "not allowed" };
      }
      if (kind === "request.skip") {
        const turnId = String(payload.turnId);
        const request = record.view((state) => state.request(turnId, String(payload.requestId)));
        const asked = request ?? { kind: "approval" as const, turnId, taskId: "" };
        const why = record.view((state) =>
          maySettle(state, role, asked, person) ? undefined : whyNotSettled(state, asked, viewer),
        );
        if (why !== undefined) return { t: "result", id, ok: false, reason: why };
        // The no to the use of this Mac, decided as an answer that declines it is.
        if (request?.action?.computer === "consent" && !mayGrant(scopes, role, true))
          return { t: "result", id, ok: false, reason: "not allowed" };
      }
      if (kind === "request.answer") {
        const { turnId, requestId } = payload;
        const request =
          typeof turnId === "string" && typeof requestId === "string"
            ? record.view((state) => state.request(turnId, requestId))
            : undefined;
        const chosen = (payload.answer as { optionId?: unknown } | null)?.optionId;
        const declines = typeof chosen === "string" && DECLINES.has(chosen);
        const approval = request?.kind === "approval";
        if (
          request?.status === "open" &&
          !record.view((state) =>
            declines
              ? maySettle(state, role, request, person)
              : mayAnswer(state, role, request, person),
          )
        ) {
          const { turnId: of } = request;
          const unable =
            !approval &&
            record.view(
              (state) => maySettle(state, role, request, person) && cantAskNow(state, role, of),
            );
          if (unable) {
            const reason = record.view((state) => cantAskWhy(state, lateBot(state, of)));
            return { t: "result", id, ok: false, reason };
          }
          if (!approval) {
            const reason = record.view((state) => whyNotSettled(state, request, viewer));
            return { t: "result", id, ok: false, reason };
          }
          if (role === "unassigned")
            return {
              t: "result",
              id,
              ok: false,
              reason: unmarkedChanges(names.own(), viewer.noDeviceMark),
            };
          const why = declines
            ? ANSWER_REFUSED
            : record.view((state) => cardAsked(state, request)) !== undefined
              ? OWNER_ALLOWS
              : ALLOW_REFUSED;
          return { t: "result", id, ok: false, reason: role === "member" ? why : OWNER_ALLOWS };
        }
        // A yes or a no in someone else's chat brings no words into it.
        if (request !== undefined && answersInWords(payload, request)) {
          const reason = record.view((state) =>
            cantWrite(state, viewer, request.taskId, names.own()),
          );
          if (reason !== undefined) return { t: "result", id, ok: false, reason };
        }
        // "Always allow" changes what the bot does from now on, as its settings do.
        const given = payload.answer as { always?: unknown; readScope?: unknown } | null;
        const always = given?.always === true || given?.readScope !== undefined;
        if (always && !scopes.includes("manage"))
          return { t: "result", id, ok: false, reason: "not allowed" };
        // A setting's card: Allow, once, from whoever may make that change; anyone may decline.
        const setting = request && cardSetting(request.id);
        if (setting !== undefined && (always || (!declines && !maySet(setting, scopes))))
          return { t: "result", id, ok: false, reason: "not allowed" };
        if (request !== undefined) {
          // Only the owner may allow this one. Whoever may answer it may still decline it.
          if (request.ownerOnly && !declines && !scopes.includes("owner"))
            return { t: "result", id, ok: false, reason: "not allowed" };
          if (request.byOwner && !declines && !isOwners(scopes, deviceId))
            return { t: "result", id, ok: false, reason: "not allowed" };
          // Nor by an app that may not show the message it sends.
          if (request.byOwner && !declines && !viewer.t3Code)
            return { t: "result", id, ok: false, reason: T3_CARD_ELSEWHERE };
          // Turning a bot's asking off is a change to its settings: whoever may send that may.
          const settings = commandScope("bot.update");
          if (request.stopAsking && !declines && !(settings && scopes.includes(settings)))
            return { t: "result", id, ok: false, reason: "not allowed" };
          const permission = request.action?.computer;
          // Giving a bot control of this Mac is the choice in Settings: whoever may make that may.
          // So may they have a bot that waits for the Mac look at it again.
          const forMac = request.action?.macControl ?? request.action?.macBlocked;
          if (forMac && !declines && !mayGrant(scopes, role, false))
            return { t: "result", id, ok: false, reason: "not allowed" };
          if (permission && (permission !== "consent" || !mayGrant(scopes, role, declines)))
            return { t: "result", id, ok: false, reason: "not allowed" };
          // A press taken while another task has the Mac would end the wait with nothing looked at.
          const inUse =
            request.status === "open" && request.action?.macBlocked !== undefined && !declines
              ? tools?.macInUse?.(request.turnId, watchesMac(connection))
              : undefined;
          if (inUse !== undefined) return { t: "result", id, ok: false, reason: inUse };
          // Its card stays as it is while the bot's settings file can't be opened, to be pressed again.
          const mail = request.action?.mail;
          const waits = mail ? pendingOf(request) : record.pendingDrafts.get(request.id);
          if (request.status === "open" && !declines && waits?.held?.())
            return { t: "result", id, ok: false, reason: cardHeld(mail !== undefined) };
        }
      }
      // A call is started by the device that sends it, or the owner's own app: the server says
      // which, whatever the payload says.
      // A move is judged on what the engine finds there now, whatever the payload says.
      const given =
        kind === "call.start"
          ? { ...payload, startedBy: deviceId ?? null }
          : kind === "bot.relocate" || (kind === "bot.duplicate" && payload.worksOn != null)
            ? { ...payload, there: thereNow(payload.worksOn, kind === "bot.relocate" || looked) }
            : // Only the server can confirm the move and whether a second skill copy remains.
              kind === "setting.undo"
              ? { ...payload, putBack: !!putBack, keptOther: putBack === "keptOther" }
              : kind === "request.answer"
                ? {
                    ...payload,
                    device: deviceId === undefined ? undefined : devices.name(deviceId),
                  }
                : kind === "app.save-page"
                  ? { ...payload, source: pageSource(payload) }
                  : payload;
      // Who sends it, as this connection proves: what it may do, and whether it is the original
      // owner's own, by their credential or a device they marked as theirs. A repeat of an earlier
      // command keeps who sent that one.
      const from = fromOf(scopes, deviceId);
      // Run now never starts without a file of the routine: one gone is found and named first.
      const lost =
        (kind === "checkin.run" || kind === "checkin.run.reviewed") && !record.decided([id]).has(id)
          ? (checked.get(frame) ??
            options.lostFiles?.(String(payload.checkInId), connection.gone.signal) ??
            [])
          : [];
      if (!Array.isArray(lost))
        return void lost.then((ids) => {
          if (closing || connection.gone.signal.aborted) return;
          if (!ids)
            return send(connection, { t: "result", id, ok: false, reason: CHANGED.refused });
          checked.set(frame, ids);
          receive(connection, frame);
        });
      if (lost.length > 0)
        record.commit({
          id: `${REPORT_ID_PREFIX}checkin-lost:${randomUUID()}`,
          kind: "checkin.lost",
          payload: { checkInId: payload.checkInId, lost },
          at: clock.now(),
        });
      // Kept nowhere, so the card stays open. A repeat of one taken before still gets its receipt.
      if (
        (kind === "request.answer" || kind === "request.skip") &&
        options.answersHeld?.() &&
        !isKept(id)
      )
        return { t: "result", id, ok: false, reason: ANSWER_AFTER_UPDATE };
      const sent: Command = {
        isTheirs: (device) => isTheirCall(device, scopes, deviceId),
        id,
        kind,
        payload: given,
        ...(frame.since !== undefined && { since: frame.since }),
        at: clock.now(),
        ...(deviceId && { deviceId, iPhone: devices.phone(deviceId) }),
        ...(from && { from }),
      };
      let done: CommitResult;
      try {
        done = commitKept(sent);
      } catch (error) {
        // A Stop reaches its bot also while nothing can be written, and is written after.
        if (kind !== "turn.stop" || !isRefusedWrite(error) || options.stopUnsaved?.(sent) !== true)
          throw error;
        // Until then it can be lost, so the app never hears that it is done.
        return { t: "result", id, ok: false, reason: ENGINE_UNCONFIRMED, kind: "unconfirmed" };
      }
      const { committed, receipt, events } = done;
      if (committed && receipt.status === "accepted") {
        const { resultSequence: sequence, made, acceptedAt: at } = receipt;
        took = { t: "result", id, ok: true, committed, sequence, made, at };
        approved?.();
      }
      // An app from before the warning takes the bot off the list first, and asks for its folder
      // after. Refused then for the bot's apps, the bot goes back on the list: it says where to
      // delete the bot, and no list has a removed one.
      if (committed && receipt.status === "refused" && kind === "bot.purge") {
        const botId = String(payload.botId);
        const isKept = record.view(
          (state) =>
            state.bot(botId)?.status === "removed" && state.botUnsavedApps(botId).length > 0,
        );
        if (isKept)
          record.commit({
            id: `${REPORT_ID_PREFIX}bot-kept:${randomUUID()}`,
            ...{ kind: "bot.kept", payload: { botId }, at: clock.now() },
          });
      }
      // It changed nothing in the shell, and its answer waits in the app on one with its `sequence`.
      if (receipt.status === "accepted" && !events.some(inShell)) queueShell();
      // A start, under any id, or a settle answers only from its own kind's receipt, or a start
      // from a settle made before it came: one of another kind kept under the id, as a record from
      // before these formats may hold, is never given back, nor any of its words or ids.
      if (
        (kind === "import.settle" && receipt.kind !== "import.settle") ||
        (kind === "import.start" &&
          receipt.kind !== "import.start" &&
          receipt.kind !== "import.settled")
      ) {
        return { t: "result", id, ok: false, reason: NOT_SETTLEABLE };
      }
      if (
        (kind === "call.settle" && receipt.kind !== "call.settle") ||
        (kind === "call.start" &&
          isCallStartId(id) &&
          receipt.kind !== "call.start" &&
          receipt.kind !== "call.settled")
      ) {
        return { t: "result", id, ok: false, reason: CALL_NOT_SETTLEABLE };
      }
      if (
        (kind === "message.settle" && receipt.kind !== "message.settle") ||
        (kind === "message.send" &&
          isMessageSendId(id) &&
          receipt.kind !== "message.send" &&
          receipt.kind !== "message.settled")
      ) {
        return { t: "result", id, ok: false, reason: MESSAGE_NOT_SETTLEABLE };
      }
      if (receipt.status === "refused") {
        const { refusedFor, refusedKind, refusedDetail } = receipt;
        const error = receipt.error ?? "refused";
        const reason = error === STILL_ARRIVING ? stillArriving(payload.botId) : error;
        // A replay can arrive after the brief has moved or been replaced. A receipt
        // never points to the replacement or reveals a routine in a different chat.
        const briefId = refusedDetail?.briefId;
        const showBrief =
          kind === "checkin.create" &&
          receipt.kind === kind &&
          scopes.includes("read") &&
          typeof briefId === "string" &&
          typeof payload.taskId === "string" &&
          payload.purpose === "brief" &&
          record.view((state) => {
            const existing = state.checkIn(briefId);
            return (
              existing?.purpose === "brief" &&
              existing.botId === payload.botId &&
              existing.target === "one-task" &&
              existing.taskId === payload.taskId
            );
          });
        if (refusedKind === "app-record-changed") {
          // As it is now, for the writer to look at: the receipt keeps no value.
          const { appId } = payload;
          const now = scopes.includes("read")
            ? record.readApp(
                "app.record",
                { appId, id: refusedFor },
                { viewer, kinds: connection.kinds, appsStay: connection.appsStay },
              )
            : undefined;
          return {
            ...{ t: "result", id, ok: false, reason, kind: refusedKind },
            ...(now &&
              "value" in now && { recordId: refusedFor!, record: now.value as AppRecord | null }),
          };
        }
        return {
          t: "result",
          id,
          ok: false,
          reason,
          ...(showBrief && { briefId }),
          ...(refusedFor !== null && { taskId: refusedFor }),
          ...(refusedKind !== null && { kind: refusedKind }),
          ...(refusedKind === "week-limit" &&
            refusedDetail !== null && { weekLimit: refusedDetail as unknown as WeekLimitRefused }),
        };
      }
      const { resultSequence: sequence, made, acceptedAt: at } = receipt;
      if (kind === "message.send" && isMessageSendId(id) && !committed) {
        // Sent before under this id: said of the chat it stands in alone, as a settle says it.
        const there = record.view((state) => state.message(made[0]!)?.taskId);
        if (there !== undefined && there !== payload.taskId)
          return { t: "result", id, ok: false, reason: MESSAGE_NOT_SETTLEABLE };
      }
      // A Run now is taken whether it starts a run or is skipped; a repeat answers from the first's
      // events, and says nothing once the record no longer keeps them.
      const ran =
        kind === "checkin.run" || kind === "checkin.run.reviewed"
          ? events.find(
              (event) =>
                event.kind === "checkin.ran" && event.payload.checkInId === payload.checkInId,
            )
          : undefined;
      const runOutcome = (ran?.payload.run as { status?: unknown } | undefined)?.status;
      return {
        t: "result",
        id,
        ok: true,
        committed,
        sequence,
        made,
        at,
        ...((runOutcome === "sent" || runOutcome === "skipped-busy") && { runOutcome }),
      };
    } catch (error) {
      // An app's own setting is back already, whatever became of its line.
      const undone = took === undefined && !putBack && !isKept(id);
      const reason = faulted(kind, error, undone);
      return took ?? { t: "result", id, ok: false, reason };
    }
  };

  /**
   * `checkin.teamRecovery`, and `checkin.nextTeam` with `next`: what each press comes to goes by the
   * rules `command` holds this viewer to.
   */
  const heldTeam = (
    { checkInId }: Payload,
    scopes: readonly Scope[],
    role: Standing | undefined,
    viewer: Viewer,
    from: From | undefined,
    next: boolean,
  ): Answered => {
    if (typeof checkInId !== "string") return { refused: "Bad read." };
    const own = names.own();
    const value = record.view((state) =>
      teamCheck(
        state,
        checkInId,
        clock.now(),
        (kind, payload) =>
          scopes.includes(commandScope(kind)!)
            ? (roleRefusal(role, kind, own, viewer.noDeviceMark) ??
              notWritten(state, viewer, kind, payload, own) ??
              (role === "member" ? notTheirs(state, viewer.person, kind, payload) : undefined))
            : "not allowed",
        from,
        next,
      ),
    );
    return value === undefined ? { refused: "That routine does not exist." } : { value };
  };

  /** A read or a call: answered by the table of its frame's kinds, at once or when a call ends. */
  const direct = (
    scopes: readonly Scope[],
    frame: ClientFrame & { t: "read" | "call" },
    connection: Connection,
    caller: Caller,
    role: Standing | undefined,
  ): ServerFrame | Promise<ServerFrame> => {
    const { id, kind } = frame;
    // Which apps would go with a chat or a bot is told only to who may delete it.
    const deletes =
      kind === "task.waiting" ? "task.delete" : kind === "bot.teams" ? "bot.purge" : undefined;
    let mayDelete = false;
    if (deletes !== undefined) {
      const viewer = viewerOf(connection);
      const own = names.own();
      mayDelete =
        scopes.includes(commandScope(deletes)!) &&
        roleRefusal(role, deletes) === undefined &&
        record.view((state) => notWritten(state, viewer, deletes, frame.payload, own)) ===
          undefined;
    }
    // What runs used isn't a Member's to see: they get the counts alone, as from an engine before it.
    const payload =
      role === "member" && kind === "work.counts"
        ? { ...frame.payload, use: false }
        : deletes !== undefined
          ? { ...frame.payload, mayDelete }
          : frame.payload;
    if (
      kind === "agent.ask" &&
      payload.skillSample !== undefined &&
      (!options.skillSamples || !scopes.includes("manage"))
    )
      return { t: "answer", id, ok: false, reason: "not allowed" };
    const [needs, table] =
      frame.t === "read"
        ? [readScope(kind), readTable]
        : [callScope(kind, options.macComputer, options.virtualScreen), callers];
    // With a team, any device may still end its own session, and anyone that of another device of
    // theirs: that only gives access away. Two devices that are nobody's are never one person's.
    const person = connection.deviceId === undefined ? null : devices.person(connection.deviceId);
    const theirs =
      peopleManaged && person !== null && devices.person(String(payload.deviceId)) === person;
    const leaves =
      role !== undefined &&
      kind === "device.revoke" &&
      (scopes.includes("read") || role === "unclaimed") &&
      (payload.deviceId === connection.deviceId || theirs);
    // A session without the scope must get the same refusal with or without the feature.
    const asksOwn = role === "unclaimed" && UNCLAIMED_KINDS.has(kind);
    // A Member is told who can add a device for them (`deviceFor`).
    const asksDevice = peopleManaged && role === "member" && kind === "person.device.code";
    if (needs !== undefined && !leaves && !asksOwn && !asksDevice && !scopes.includes(needs))
      return { t: "answer", id, ok: false, reason: "not allowed" };
    const refused =
      needs === undefined || leaves
        ? undefined
        : roleRefusal(role, kind, names.own(), markMissing(connection.deviceId));
    if (refused !== undefined) return { t: "answer", id, ok: false, reason: refused };
    const copy =
      frame.t === "call" && needs !== undefined && !COPIED_CALLS.has(kind)
        ? copyRefuses()
        : undefined;
    if (copy !== undefined) return { t: "answer", id, ok: false, reason: copy };
    if (APPS_OFF !== undefined && isOfApps(kind))
      return { t: "answer", id, ok: false, reason: APPS_OFF };
    if (
      (kind === "device.revoke" || kind === "device.rename") &&
      isKeptFrom(role, String(payload.deviceId))
    )
      return { t: "answer", id, ok: false, reason: "not allowed" };
    if (!peopleManaged && PEOPLE_REQUESTS.has(kind))
      return { t: "answer", id, ok: false, reason: PEOPLE_OFF };
    if (
      frame.t === "read" &&
      kind === "task.waiting" &&
      caller.cantWrite?.(String(payload.taskId))
    ) {
      // Nothing of theirs waits there. One who may delete it is still told what goes with it.
      const apps = record.view((state) => state.unsavedApps(String(payload.taskId)));
      const value = { count: 0, last: null, ...unsavedOf(apps, mayDelete) };
      return { t: "answer", id, ok: true, value };
    }
    // A routine takes files only from a chat of its person's (`chosenFiles`): none is offered
    // elsewhere, and it is told only whether its bot can run with those of theirs it was given.
    if (
      frame.t === "read" &&
      kind === "checkin.files" &&
      caller.cantWrite?.(String(payload.taskId))
    ) {
      const viewer = viewerOf(connection);
      const held = record.view((state) => heldOfRead(state, payload, viewer));
      return { t: "answer", id, ok: true, value: { uses: [], choose: [], ...(held && { held }) } };
    }
    // A copy kept for an email's card opens only for its person, in an app that is sent the email
    // whole.
    if (
      frame.t === "read" &&
      kind === "task.file" &&
      (!(connection.mail && connection.mailFiles) || accountsClosed(connection))
    ) {
      const { fileId } = payload;
      const card = record.view(
        (state) =>
          typeof fileId === "string" && (state.storedFile(fileId)?.requestId ?? null) !== null,
      );
      if (card) return { t: "answer", id, ok: false, reason: NOT_IN_TASK };
    }
    if (frame.t === "call") {
      const viewer = viewerOf(connection);
      const reason = record.view(
        (state) =>
          notWritten(state, viewer, kind, payload, names.own()) ??
          (role === "member" ? notTheirs(state, viewer.person, kind, payload) : undefined),
      );
      if (reason !== undefined) return { t: "answer", id, ok: false, reason };
    }
    if (kind === "task.file") {
      const viewer = viewerOf(connection);
      if (record.view((state) => waitsElsewhere(state, payload.fileId, viewer)))
        return { t: "answer", id, ok: false, reason: NOT_IN_TASK };
    }
    const inventory = record.inventory;
    const answer =
      frame.t === "read" && kind === "skills.inventory" && inventory
        ? (given: Payload) =>
            inventory(given, {
              key: connection.inventoryKey,
              kinds: connection.kinds,
              manage: scopes.includes("manage"),
              connected: deviceConnected,
            })
        : frame.t === "read" && kind === "help.check"
          ? (given: Payload) =>
              // A copy answers with what was found before: a fresh look would start the programs.
              readHelp(
                record,
                programs,
                copyRefuses() ? { ...given, fresh: false } : given,
                () => clock.now(),
                {
                  look: callers["agents.look"],
                  signal: connection.gone.signal,
                  ...(options.lowOnSpace && { lowOnSpace: options.lowOnSpace }),
                  ...(seesMachines(connection) && {
                    there: helpThere,
                    ...(machines && { lookThere: (id: string) => machines.look(id) }),
                  }),
                },
              )
          : frame.t === "read" && (kind === "checkin.teamRecovery" || kind === "checkin.nextTeam")
            ? (given: Payload) =>
                heldTeam(
                  given,
                  scopes,
                  role,
                  viewerOf(connection),
                  fromOf(scopes, connection.deviceId),
                  kind === "checkin.nextTeam",
                )
            : frame.t === "call" && Object.hasOwn(deviceCallTable, kind)
              ? (given: Payload) => deviceCallTable[kind]!(given, caller)
              : kind === "messages.saved" || kind === "message.save"
                ? (given: Payload) => {
                    if (!scopes.includes("read") || (!caller.owner && person === null))
                      return { refused: "not allowed" };
                    const who = caller.owner ? null : person;
                    if (frame.t !== "read")
                      return record.saveAnswer(who, connection.kinds, given, clock.now());
                    const read = record.savedAnswers(who, connection.kinds, given);
                    if (read.value === undefined) return read;
                    const { answers, next } = read.value;
                    const viewer = viewerOf(connection);
                    return record.view((state) => ({
                      value: { answers: answersFor(state, answers, viewer), next },
                    }));
                  }
                : isOfApps(kind)
                  ? (given: Payload) => {
                      const who = {
                        viewer: viewerOf(connection),
                        kinds: connection.kinds,
                        appsStay: connection.appsStay,
                      };
                      const read = record.readApp(kind, given, who);
                      return kind === "app.source" && "value" in read
                        ? compiled(String(given.appId), read.value as KeptAppSource)
                        : read;
                    }
                  : Object.hasOwn(table, kind)
                    ? table[kind]
                    : undefined;
    if (needs === undefined || answer === undefined) {
      return { t: "answer", id, ok: false, reason: `unknown ${frame.t}` };
    }
    // A call writes outside the record too, so only a read is known to have changed nothing, and a
    // call that says so itself (`NothingKept`).
    const failed = (error: unknown): ServerFrame => {
      const reason = faulted(kind, error, frame.t === "read");
      return UNDO_CALLS.has(kind) && !(error instanceof EngineClosingError)
        ? { t: "answer", id, ok: false, reason: SETTING_UNDO_UNFINISHED, kind: "undo-unfinished" }
        : { t: "answer", id, ok: false, reason };
    };
    const framed = (answered: Answered): ServerFrame =>
      "refused" in answered
        ? {
            t: "answer",
            id,
            ok: false,
            reason: answered.refused,
            ...(answered.kind !== undefined && { kind: answered.kind }),
            ...(answered.connectionId !== undefined && { connectionId: answered.connectionId }),
            ...(answered.botIds !== undefined && { botIds: answered.botIds }),
            ...(answered.oldest !== undefined && { oldest: answered.oldest }),
            ...(answered.through !== undefined && { through: answered.through }),
          }
        : { t: "answer", id, ok: true, value: answered.value };
    try {
      const answered = (answer as DirectCall)(payload, connection.gone.signal, caller);
      return answered instanceof Promise ? answered.then(framed, failed) : framed(answered);
    } catch (error) {
      return failed(error);
    }
  };

  const computerRequests = options.computers;
  /**
   * Whether the engine may ask `connection` a change to the person's computers now (#3873): only
   * the owner's own app, by their credential on this computer, or on a device they marked as
   * theirs, as each request finds it. An unmarked device, a phone or another person's app is never
   * asked, whatever it says. The one place that decides it.
   */
  const isCarrier = (connection: Connection): boolean => {
    const { scopes, deviceId } = connection;
    if (scopes === undefined || connection.refused || connection.gone.signal.aborted) return false;
    if (isLocalOwner(connection, scopes, deviceId)) return true;
    return deviceId !== undefined && devices.ownerApproval(deviceId)();
  };
  // An app of the owner's on this computer that follows the shell and can't carry requests: an
  // older one, said apart from none open. A device can't be told apart from a phone, so only this one.
  computerRequests?.unavailableApp((from) => {
    if (from !== THIS_COMPUTER) return { mac: devices.name(from) };
    for (const connection of connections) {
      const { scopes, deviceId } = connection;
      if (
        connection.carrier === undefined &&
        connection.shell &&
        scopes !== undefined &&
        !connection.refused &&
        isLocalOwner(connection, scopes, deviceId)
      )
        return { mac: names.own(), older: true };
    }
    return { mac: names.own() };
  });
  /** Makes `connection` one the engine may ask, once, until it closes; asked only while `isCarrier`. */
  const carries = (connection: Connection): void => {
    if (computerRequests === undefined || connection.carrier !== undefined) return;
    const { scopes, deviceId } = connection;
    if (scopes === undefined) return;
    const carrier: ComputerCarrier = {
      local: isLocalOwner(connection, scopes, deviceId),
      from: deviceId ?? THIS_COMPUTER,
      eligible: () => isCarrier(connection),
      carries: (action) => connection.carries.has(action),
      name: () => (deviceId === undefined ? names.own() : devices.name(deviceId)),
      send: (request) => send(connection, { t: "computers.request", ...request }),
    };
    connection.carrier = carrier;
    const leave = computerRequests.join(carrier);
    if (connection.gone.signal.aborted) return leave();
    connection.gone.signal.addEventListener("abort", leave, { once: true });
  };
  /**
   * Has the person's app put back the computer's name that `setting.undo` names a rename of;
   * undefined when it names none that can still be undone, which its own command answers.
   */
  const namePutBack = ({ changeId }: Payload): Promise<NotPutBack | undefined> | undefined => {
    if (computerRequests === undefined || typeof changeId !== "string") return undefined;
    const change = record.view((state) => state.settingChange(changeId))?.change;
    if (change === undefined || !isComputerName(change.setting)) return undefined;
    if (change.undone || change.replacedBy !== undefined) return undefined;
    const { app } = renameOf(change).place;
    const mac = app === THIS_COMPUTER ? names.own() : devices.name(app);
    return putNameBack(computerRequests, change, mac);
  };
  const appRequests = options.appSettings;
  /** Where a connection's messages come from, as `heard` keeps it; undefined where that isn't known. */
  const appOf = (connection: Connection): string | undefined => {
    const { scopes = [], deviceId } = connection;
    return deviceId ?? (isLocalOwner(connection, scopes, deviceId) ? THIS_COMPUTER : undefined);
  };
  /** Whether the connection is one whose app may be asked of its own settings now: any person's. */
  const mayAskApp = (connection: Connection): boolean => {
    const { scopes, deviceId, refused, gone } = connection;
    if (scopes === undefined || refused || gone.signal.aborted) return false;
    return scopesFor(standing(scopes, deviceId), scopes).includes("operate");
  };
  // An app is known by where its messages come from, connected or not, carrying or not.
  appRequests?.knows((from) => {
    const here = from === THIS_COMPUTER;
    const name = here ? names.own() : devices.name(from);
    if (!here && name === undefined) return undefined;
    // A stream of the owner's on this computer that follows no shell is no app.
    const open = [...connections].some(
      (each) => appOf(each) === from && mayAskApp(each) && (!here || each.shell),
    );
    return { name, phone: !here && devices.phone(from), open };
  });
  /** Makes `connection` one whose app the engine may ask, once, until it closes. */
  const carriesAppSettings = (connection: Connection): void => {
    const from = appOf(connection);
    if (appRequests === undefined || connection.appCarrier !== undefined || from === undefined)
      return;
    connection.appCarrier = {
      from,
      eligible: () => mayAskApp(connection),
      carries: (setting) => connection.appSettings.has(setting),
      send: (request) => send(connection, { t: "app-settings.request", ...request }),
    };
    const leave = appRequests.join(connection.appCarrier);
    if (connection.gone.signal.aborted) return leave();
    connection.gone.signal.addEventListener("abort", leave, { once: true });
  };
  /** `app-settings.answer { requestId, answer }`, taken as `computers.answer` is. */
  const appSettingsAnswer = (
    connection: Connection,
    { id, payload }: ClientFrame & { t: "call" },
  ): ServerFrame => {
    const { appCarrier: carrier } = connection;
    const taken =
      carrier !== undefined &&
      appRequests?.answer(carrier, payload.requestId, payload.answer) === true;
    return taken
      ? { t: "answer", id, ok: true, value: null }
      : { t: "answer", id, ok: false, reason: "not allowed" };
  };
  /**
   * What a role is judged by for a command of `kind`: the Undo of what a bot did to its own skill is
   * for whoever may remove and put back that skill in its settings.
   */
  const judgedAs = (kind: string, { changeId, worksOn }: Payload): string => {
    if (kind === "bot.duplicate" && worksOn != null) return "bot.relocate";
    if (kind !== "setting.undo" || typeof changeId !== "string") return kind;
    const change = record.view((state) => state.settingChange(changeId))?.change;
    return change !== undefined && isOwnSkillKey(change.setting) ? "bot.skill.undo" : kind;
  };
  /** The change of an app's own setting that `setting.undo` names; undefined for any other. */
  const appChange = ({ changeId }: Payload): SettingChange | undefined => {
    if (typeof changeId !== "string") return undefined;
    const change = record.view((state) => state.settingChange(changeId))?.change;
    return change !== undefined && isAppSettingKey(change.setting) ? change : undefined;
  };
  /**
   * Whether the app the change was made in is on a device of the same person as the connection, who
   * alone may undo it: any device while one person uses the engine.
   */
  const isTheirApp = (connection: Connection, change: SettingChange): boolean => {
    if (!mayAskApp(connection)) return false;
    if (!record.view((state) => state.team())) return true;
    const { scopes = [], deviceId } = connection;
    const { app } = appSettingChange(change);
    if (appOf(connection) === app) return true;
    const owners = app === THIS_COMPUTER || isOwners([], app);
    if (owners || isOwners(scopes, deviceId)) return owners && isOwners(scopes, deviceId);
    const person = deviceId === undefined ? null : devices.person(deviceId);
    return person !== null && person === devices.person(app);
  };
  /** Has the app put back what `setting.undo` names a change of, as `namePutBack` does. */
  const appPutBack = (change: SettingChange): Promise<NotPutBack | undefined> | undefined =>
    appRequests === undefined || change.undone || change.replacedBy !== undefined
      ? undefined
      : putAppSettingBack(appRequests, change);
  /**
   * `computers.answer { requestId, answer }`: what this connection did with a request the engine
   * sent it. Taken only from the connection it was sent to, and only once.
   */
  const computersAnswer = (
    connection: Connection,
    frame: ClientFrame & { t: "call" },
  ): ServerFrame => {
    const { id, payload } = frame;
    const { carrier } = connection;
    const taken =
      computerRequests !== undefined &&
      carrier !== undefined &&
      computerRequests.answer(carrier, payload.requestId, payload.answer);
    return taken
      ? { t: "answer", id, ok: true, value: null }
      : { t: "answer", id, ok: false, reason: "not allowed" };
  };

  /**
   * `connection.understands`: what this connection's app understands, said once before anything of
   * a task is sent to it. `retries`: it folds a retry's own turn as kept. Answered with what the
   * connection is sent from here on, which, once a task has been sent, stays what it was. `agents`:
   * the agent kinds it reads, which it may name at any time; a shell it follows goes again at once
   * when that changes. It gives no permission; a new connection starts again without it.
   * `markCode`: its app can show the code to be marked as the owner's own, kept for the device
   * until the engine stops, for the owner's list of devices.
   */
  const understands = (
    connection: Connection,
    scopes: readonly Scope[],
    frame: ClientFrame & { t: "call" },
  ): ServerFrame => {
    const { id, payload } = frame;
    if (!scopes.includes(callScope(UNDERSTANDS)!)) {
      return { t: "answer", id, ok: false, reason: "not allowed" };
    }
    if (payload.retries !== undefined && typeof payload.retries !== "boolean") {
      return { t: "answer", id, ok: false, reason: "Bad call." };
    }
    if (payload.recovery !== undefined && typeof payload.recovery !== "boolean") {
      return { t: "answer", id, ok: false, reason: "Bad call." };
    }
    if (payload.quotes !== undefined && typeof payload.quotes !== "boolean") {
      return { t: "answer", id, ok: false, reason: "Bad call." };
    }
    if (payload.mail !== undefined && typeof payload.mail !== "boolean") {
      return { t: "answer", id, ok: false, reason: "Bad call." };
    }
    if (payload.files !== undefined && typeof payload.files !== "boolean") {
      return { t: "answer", id, ok: false, reason: "Bad call." };
    }
    if (payload.progress !== undefined && typeof payload.progress !== "boolean") {
      return { t: "answer", id, ok: false, reason: "Bad call." };
    }
    if (payload.mailFiles !== undefined && typeof payload.mailFiles !== "boolean") {
      return { t: "answer", id, ok: false, reason: "Bad call." };
    }
    if (payload.t3Code !== undefined && typeof payload.t3Code !== "boolean") {
      return { t: "answer", id, ok: false, reason: "Bad call." };
    }
    if (payload.drafts !== undefined && typeof payload.drafts !== "boolean") {
      return { t: "answer", id, ok: false, reason: "Bad call." };
    }
    if (payload.settledPrompts !== undefined && typeof payload.settledPrompts !== "boolean") {
      return { t: "answer", id, ok: false, reason: "Bad call." };
    }
    if (payload.parts !== undefined && typeof payload.parts !== "boolean") {
      return { t: "answer", id, ok: false, reason: "Bad call." };
    }
    if (payload.limitIn !== undefined && typeof payload.limitIn !== "boolean") {
      return { t: "answer", id, ok: false, reason: "Bad call." };
    }
    if (payload.computers !== undefined && typeof payload.computers !== "boolean") {
      return { t: "answer", id, ok: false, reason: "Bad call." };
    }
    const { computerActions: actions, appSettings } = payload;
    const isNames = (value: unknown): value is string[] =>
      Array.isArray(value) &&
      value.length <= MAX_ACTIONS_NAMED &&
      value.every((each) => typeof each === "string" && each.length <= MAX_ACTION_CHARS);
    if (
      (actions !== undefined && !isNames(actions)) ||
      (appSettings !== undefined && !isNames(appSettings))
    ) {
      return { t: "answer", id, ok: false, reason: "Bad call." };
    }
    if (payload.briefOutcomes !== undefined && typeof payload.briefOutcomes !== "boolean") {
      return { t: "answer", id, ok: false, reason: "Bad call." };
    }
    if (payload.needsPlan !== undefined && typeof payload.needsPlan !== "boolean") {
      return { t: "answer", id, ok: false, reason: "Bad call." };
    }
    if (payload.dailyNotRun !== undefined && typeof payload.dailyNotRun !== "boolean") {
      return { t: "answer", id, ok: false, reason: "Bad call." };
    }
    if (payload.tryingAgain !== undefined && typeof payload.tryingAgain !== "boolean") {
      return { t: "answer", id, ok: false, reason: "Bad call." };
    }
    if (payload.markCode !== undefined && typeof payload.markCode !== "boolean") {
      return { t: "answer", id, ok: false, reason: "Bad call." };
    }
    const named = payload.agents;
    if (
      named !== undefined &&
      !(
        Array.isArray(named) &&
        named.length <= MAX_KINDS_NAMED &&
        named.every((each) => typeof each === "string" && each.length <= MAX_KIND_CHARS)
      )
    ) {
      return { t: "answer", id, ok: false, reason: "Bad call." };
    }
    if (!connection.delivered && payload.retries !== undefined) {
      connection.retries = payload.retries;
    }
    if (!connection.delivered && payload.recovery !== undefined) {
      connection.recovery = payload.recovery;
    }
    if (!connection.delivered && payload.quotes !== undefined) {
      connection.quotes = payload.quotes;
    }
    if (!connection.delivered && payload.mail !== undefined) {
      connection.mail = payload.mail;
    }
    if (!connection.delivered && payload.files !== undefined) {
      connection.files = payload.files;
    }
    if (!connection.delivered && payload.progress !== undefined) {
      connection.progress = payload.progress;
    }
    if (!connection.delivered && payload.mailFiles !== undefined) {
      connection.mailFiles = payload.mailFiles;
    }
    if (!connection.delivered && payload.briefOutcomes !== undefined) {
      connection.briefOutcomes = payload.briefOutcomes;
    }
    if (payload.dailyNotRun !== undefined) connection.dailyNotRun = payload.dailyNotRun;
    if (payload.tryingAgain !== undefined) connection.tryingAgain = payload.tryingAgain;
    if (!connection.delivered && payload.t3Code !== undefined) {
      connection.t3Code = payload.t3Code;
    }
    if (!connection.delivered && payload.drafts !== undefined) {
      connection.drafts = payload.drafts;
    }
    if (!connection.delivered && payload.settledPrompts !== undefined) {
      connection.settledPrompts = payload.settledPrompts;
    }
    if (payload.parts !== undefined) connection.parts = payload.parts;
    if (payload.markCode !== undefined && connection.deviceId !== undefined) {
      if (devices.setMarkCode(connection.deviceId, payload.markCode)) queueEnded();
    }
    if (payload.computers === true) {
      // The actions an app of a newer release names that this engine doesn't know are never asked.
      if (actions !== undefined) connection.carries = new Set(actions);
      carries(connection);
    }
    if (appSettings !== undefined) {
      connection.appSettings = new Set(appSettings);
      carriesAppSettings(connection);
    }
    if (payload.allowedReads === true && !connection.allowedReads) {
      connection.allowedReads = true;
      if (takesShell(connection)) sendShell(connection);
    }
    let changed = false;
    if (payload.limitIn !== undefined && connection.limitIn !== payload.limitIn) {
      connection.limitIn = payload.limitIn;
      changed = true;
    }
    if (payload.needsPlan !== undefined && connection.needsPlan !== payload.needsPlan) {
      connection.needsPlan = payload.needsPlan;
      changed = true;
    }
    if (named !== undefined) {
      // Only kinds this engine knows: a newer app's others are never sent anyway.
      const kinds = new Set((named as string[]).filter(isKnown));
      changed ||=
        kinds.size !== connection.kinds.size ||
        [...kinds].some((each) => !connection.kinds.has(each));
      connection.kinds = kinds;
    }
    if (changed && takesShell(connection)) sendShell(connection);
    return {
      t: "answer",
      id,
      ok: true,
      value: {
        retries: connection.retries,
        ...(payload.recovery === undefined ? {} : { recovery: connection.recovery }),
        ...(payload.quotes === undefined ? {} : { quotes: connection.quotes }),
        ...(payload.mail === undefined ? {} : { mail: connection.mail }),
        ...(payload.files === undefined ? {} : { files: connection.files }),
        ...(payload.progress === undefined ? {} : { progress: connection.progress }),
        ...(payload.mailFiles === undefined ? {} : { mailFiles: connection.mailFiles }),
        ...(payload.briefOutcomes === undefined ? {} : { briefOutcomes: connection.briefOutcomes }),
        ...(payload.needsPlan === undefined ? {} : { needsPlan: connection.needsPlan }),
        ...(payload.dailyNotRun === undefined ? {} : { dailyNotRun: connection.dailyNotRun }),
        ...(payload.tryingAgain === undefined ? {} : { tryingAgain: connection.tryingAgain }),
        ...(payload.t3Code === undefined ? {} : { t3Code: connection.t3Code }),
        ...(payload.drafts === undefined ? {} : { drafts: connection.drafts }),
        ...(payload.settledPrompts === undefined
          ? {}
          : { settledPrompts: connection.settledPrompts }),
        ...(payload.parts === undefined ? {} : { parts: connection.parts }),
        ...(payload.limitIn === undefined ? {} : { limitIn: connection.limitIn }),
        ...(payload.computers === undefined || computerRequests === undefined
          ? {}
          : { computers: connection.carrier !== undefined && isCarrier(connection) }),
        ...(appSettings === undefined || appRequests === undefined
          ? {}
          : { appSettings: connection.appCarrier !== undefined }),
        ...(named === undefined ? {} : { agents: [...connection.kinds] }),
      },
    };
  };

  /**
   * `task.unseen { taskId, unseen }`: whether this connection's follow of a task it follows counts
   * as someone reading it. Kept until it unfollows the task.
   */
  const unseen = (
    connection: Connection,
    scopes: readonly Scope[],
    frame: ClientFrame & { t: "call" },
  ): ServerFrame => {
    const { id, payload } = frame;
    if (!scopes.includes(callScope(UNSEEN)!)) {
      return { t: "answer", id, ok: false, reason: "not allowed" };
    }
    const { taskId } = payload;
    if (typeof taskId !== "string" || typeof payload.unseen !== "boolean") {
      return { t: "answer", id, ok: false, reason: "Bad call." };
    }
    if (!connection.tasks.has(taskId))
      return { t: "answer", id, ok: false, reason: "not followed" };
    if (payload.unseen) connection.unseen.add(taskId);
    else {
      connection.unseen.delete(taskId);
      chatRead(taskId, viewerOf(connection));
    }
    return { t: "answer", id, ok: true, value: null };
  };

  /**
   * `task.present { taskId }`: that somebody is at this task's chat on this connection's device, for
   * `PRESENT_MS` unless it is said again; a null `taskId` ends it. In memory only, told to nobody.
   */
  const present = (
    connection: Connection,
    scopes: readonly Scope[],
    frame: ClientFrame & { t: "call" },
  ): ServerFrame => {
    const { id, payload } = frame;
    if (!scopes.includes(callScope(PRESENT)!)) {
      return { t: "answer", id, ok: false, reason: "not allowed" };
    }
    const { taskId } = payload;
    if (taskId === null) connection.present = undefined;
    else if (typeof taskId !== "string") {
      return { t: "answer", id, ok: false, reason: "Bad call." };
    } else if (!connection.tasks.has(taskId)) {
      return { t: "answer", id, ok: false, reason: "not followed" };
    } else {
      connection.present = { taskId, until: clock.now() + PRESENT_MS };
    }
    return { t: "answer", id, ok: true, value: null };
  };
  /**
   * The other devices on which the person whose device this is is at the task's chat now. An engine
   * with no team is one person's, and so is every device of it.
   */
  const atChat = (
    taskId: string,
    scopes: readonly Scope[],
    deviceId: string,
  ): (string | undefined)[] =>
    [...connections]
      .filter(
        (each) =>
          each.present?.taskId === taskId &&
          clock.now() < each.present.until &&
          (standing(scopes, deviceId) === undefined ||
            isTheirCall(each.deviceId ?? null, scopes, deviceId)),
      )
      .map((each) => each.deviceId);

  /**
   * What streams in one followed task, for every connection that follows it: one subscription, each
   * piece made into a frame once. A message's first piece goes at once, and so does any that comes
   * `liveEveryMs` after the last; the ones between wait for the timer, only the newest of each
   * message. An event of the task never overtakes them (`beforeEvent`).
   */
  type LiveChannel = {
    followers: Set<Connection>;
    /**
     * By message, until it is whole: its newest piece the record hasn't got, `held` while it is not
     * sent yet. `aloud`: it is a reply on a call, read out as it is written, so nothing of it waits.
     */
    pieces: Map<string, { piece?: LivePiece; held: boolean; aloud: boolean }>;
    /** Cancels the timer, while a piece went less than `liveEveryMs` ago. */
    timer?: (() => void) | undefined;
    unfollow: () => void;
  };
  const liveChannels = new Map<string, LiveChannel>();
  const sendPiece = (piece: LivePiece, followers: Iterable<Connection>): void => {
    let encoded: string | undefined;
    for (const follower of [...followers]) {
      // A slow socket never holds a turn up: the piece is dropped, the stored message follows.
      if (
        follower.pending.size > 0 ||
        typeof follower.tasks.get(piece.taskId) !== "number" ||
        bufferedAmount(follower.socket) > MAX_LIVE_BUFFERED_BYTES
      )
        continue;
      encoded ??= JSON.stringify({ t: "task.live", ...piece } satisfies ServerFrame);
      sendText(follower, encoded);
    }
  };
  /** Sends every piece held, in the order their messages began. */
  const sendHeld = (channel: LiveChannel): void => {
    for (const each of channel.pieces.values()) {
      if (!each.held) continue;
      each.held = false;
      sendPiece(each.piece!, channel.followers);
    }
  };
  /** From a piece sent on: what comes within `liveEveryMs` waits, and goes when it is over. */
  const pace = (channel: LiveChannel): void => {
    if (liveEveryMs === 0) return;
    channel.timer ??= clock.after(liveEveryMs, () => {
      channel.timer = undefined;
      if (![...channel.pieces.values()].some((each) => each.held)) return;
      sendHeld(channel);
      pace(channel);
    });
  };
  const onPiece = (channel: LiveChannel, piece: LivePiece): void => {
    const { messageId, turnId } = piece;
    let known = channel.pieces.get(messageId);
    const first = known === undefined;
    if (known === undefined) {
      const aloud = record.view((state) => state.turnCall(turnId)) !== undefined;
      channel.pieces.set(messageId, (known = { held: false, aloud }));
    }
    known.piece = piece;
    known.held = true;
    if (!first && !known.aloud && channel.timer !== undefined) return;
    sendHeld(channel);
    pace(channel);
  };
  /**
   * Before an event of the task is sent: what is held goes first, so nothing is told out of order. A
   * reply as the record keeps it carries its newest words itself, so none of it is sent after them.
   */
  const beforeEvent = ({ taskId, kind, payload }: StoredEvent): void => {
    const channel = taskId === null ? undefined : liveChannels.get(taskId);
    if (channel === undefined) return;
    const written = kind === "bot.message" ? String(payload.messageId) : undefined;
    const reply = written === undefined ? undefined : channel.pieces.get(written);
    if (reply !== undefined) {
      delete reply.piece;
      reply.held = false;
      if (payload.status === "whole") channel.pieces.delete(written!);
    }
    sendHeld(channel);
    if (kind === "turn.ended") channel.pieces.clear();
    if (channel.pieces.size === 0) stopPace(channel);
  };
  const stopPace = (channel: LiveChannel): void => {
    channel.timer?.();
    channel.timer = undefined;
  };
  const subscribeLive = (connection: Connection, taskId: string): (() => void) => {
    let channel = liveChannels.get(taskId);
    if (channel === undefined) {
      const made: LiveChannel = { followers: new Set(), pieces: new Map(), unfollow: () => {} };
      made.unfollow = live!.follow(taskId, (piece) => onPiece(made, piece));
      liveChannels.set(taskId, (channel = made));
    }
    channel.followers.add(connection);
    return () => {
      const current = liveChannels.get(taskId);
      if (current === undefined) return;
      current.followers.delete(connection);
      if (current.followers.size === 0) {
        liveChannels.delete(taskId);
        current.unfollow();
        stopPace(current);
      }
    };
  };
  /** To one that begins to follow a task midway: the words the record hasn't got yet, all of them. */
  const catchUpLive = (connection: Connection, taskId: string): void => {
    if (!connection.live.has(taskId)) return;
    for (const { piece } of liveChannels.get(taskId)?.pieces.values() ?? [])
      if (piece !== undefined) sendPiece(piece, [connection]);
  };

  const waitsForRoom = ({ pending, socket }: Connection) =>
    pending.size > 0 || bufferedAmount(socket) >= FOLLOW_BELOW_BYTES;

  const follow = (
    connection: Connection,
    frame: Extract<ClientFrame, { t: "follow"; stream: "shell" }> | TaskFollow,
  ): void => {
    const { socket } = connection;
    // It follows no tasks or regular shells. Only the answer about marking can change here.
    if (isUnclaimed(connection)) {
      if (frame.stream === "task")
        return sendSnapshot(connection, frame.taskId, record.snapshot("", 1));
      connection.unclaimedMark = markMissing(connection.deviceId);
      return send(connection, emptyShell(connection.unclaimedMark));
    }
    if (frame.stream === "shell") {
      connection.shell = true;
      connection.botTeams = frame.botTeams === true;
      connection.widgets = frame.widgets === true;
      if (connection.deviceId) devices.setShowsWidgets(connection.deviceId, connection.widgets);
      connection.apps = APPS_OFF === undefined && frame.apps === true;
      connection.appsStay = frame.appsStay === true;
      connection.changes = frame.changes === true;
      connection.rows = undefined;
      connection.holds = frame.holds;
      connection.nth = 0;
      connection.part = frame.pages && new Set(frame.pages);
      connection.more = frame.pages !== undefined;
      connection.room = SHELL_PART_CHARS;
      connection.since = record.sequence;
      shellViews.clear();
      if (takesShell(connection)) sendShell(connection);
      return lookAround();
    }
    const { taskId } = frame;
    connection.delivered = true;
    const last = connection.tasks.get(taskId);
    const waiting = Array.isArray(last) ? last : [];
    if (waiting[0] !== frame && waitsForRoom(connection)) {
      if (waiting.length >= MAX_PENDING_PER_TASK) return void socket.terminate();
      // A cursor beyond the record now must not skip events committed while it waits. The engine's
      // own follow takes the place of events still queued, so the app loads the chat afresh.
      if (frame.own || (frame.after !== undefined && frame.after > record.sequence))
        delete frame.after;
      // A reload must get its answer before any more events, even if it already had a cursor.
      waiting.push(frame);
      connection.tasks.set(taskId, waiting);
      return holdReply(connection, frame);
    }
    if (live !== undefined && !connection.live.has(taskId)) {
      connection.live.set(taskId, subscribeLive(connection, taskId));
    }
    // A client that holds nothing of the task gets its newest page; a long task is never sent whole.
    const limit = Math.min(frame.limit ?? FOLLOW_PAGE, FOLLOW_PAGE);
    const result: FollowResult =
      frame.after === undefined
        ? { mode: "snapshot", snapshot: record.snapshot(taskId, limit) }
        : record.follow({ taskId, after: frame.after, limit });
    if (result.mode === "events" || result.keepsEarlier) {
      const { deviceId } = connection;
      const person = deviceId === undefined ? null : devices.person(deviceId);
      const byRole = record.view((state) =>
        person !== null && state.team() && state.roleChangedSince(person, frame.after ?? 0)
          ? state.saidByRole(taskId)
          : [],
      );
      const closed = accountsClosed(connection);
      const settled =
        closed &&
        result.mode === "events" &&
        record.view((state) => result.events.some((event) => settlesAccounts(state, event)));
      // Send the new permissions and wording before advancing the cursor past a role change, or past
      // an answer whose new wording the app doesn't have.
      if (
        result.mode === "snapshot" ||
        byRole.length > 0 ||
        (settled && !connection.settledPrompts)
      ) {
        const now = result.mode === "snapshot" ? result.snapshot : record.snapshot(taskId, limit);
        const sent = new Set([...now.messages, ...now.turns].map(({ id }) => id));
        const current =
          (result.mode === "snapshot" ||
            result.events.every(
              ({ kind, payload }) =>
                kind === "task.pinned" ||
                kind === "item.changed" ||
                (CHANGES_ONE.has(kind) && sent.has(String(payload.messageId ?? payload.turnId))),
            )) &&
          byRole.every((id) => sent.has(id));
        return sendSnapshot(connection, taskId, now, current);
      }
      const { events } = result;
      connection.tasks.set(taskId, events.at(-1)?.sequence ?? frame.after ?? 0);
      const visible = events.filter(
        (event) => sentTo(event, connection) && isSent(event, connection),
      );
      const said = (event: StoredEvent) =>
        event.kind === "message.sent" && event.payload.role === "person";
      const ids = visible.filter(said).map((event) => String(event.payload.messageId));
      const reader = viewerOf(connection);
      const labels = record.view((state) => whoseMessages(state, ids, reader));
      const sent = visible.map((event) =>
        said(event)
          ? eventFor(event, connection, reader, undefined, labels)
          : eventFor(event, connection),
      );
      writeText(
        connection,
        JSON.stringify({ t: "task.events", taskId, events: sent } satisfies ServerFrame),
      );
      sendTrying(connection, taskId);
      // A device marked, or no longer, while it was away: no event says so, so its open email
      // or card for the owner alone does, with a team any about a connected account, and to anyone a
      // line that names a device.
      const waits = (state: StateView) =>
        state.endedByDevice(taskId) !== undefined ||
        (connection.deviceId !== undefined &&
          (state.unansweredMail().some((each) => each.taskId === taskId) ||
            state.ownersCards().includes(taskId) ||
            (state.team() &&
              state.openRequests(taskId).some((each) => cardAsked(state, each) !== undefined))));
      if (settled || record.view(waits)) refreshTask(connection, taskId, limit);
      return;
    }
    sendSnapshot(connection, taskId, result.snapshot);
  };

  /**
   * The task as it is now. One that is gone is followed no more, as after its deletion. `upToDate`:
   * nothing the app holds above this page needs replacing.
   */
  const sendSnapshot = (
    connection: Connection,
    taskId: string,
    snapshot: Snapshot,
    upToDate = false,
  ): void => {
    const { sequence, task, waits, ...rest } = snapshot;
    connection.tasks.set(taskId, sequence);
    connection.refreshes.delete(taskId);
    // A device may have changed while the app held the line that names it above this page.
    if (
      upToDate &&
      rest.earlier &&
      !rest.messages.some(({ line }) => line?.kind === "accounts-ended")
    )
      upToDate = record.view((state) => state.endedByDevice(taskId) === undefined);
    const held = heldFor(rest, connection);
    const waiting = waits && heldFor({ messages: waits, turns: [] }, connection).messages;
    const shown = task && chatsFor([task], viewerOf(connection))[0];
    const frame: ServerFrame = {
      t: "task.snapshot",
      taskId,
      sequence,
      task: shown ?? null,
      ...held,
      ...(waiting && { waits: waiting }),
      ...(upToDate && task && { upToDate }),
    };
    writeText(connection, JSON.stringify(frame), undefined, task !== undefined);
    if (task === undefined) unfollowTask(connection, taskId);
    else sendTrying(connection, taskId);
  };

  /** After what answers a follow: that the task's turn has its model asked again, if it does now. */
  const sendTrying = (connection: Connection, taskId: string): void => {
    const now = connection.tryingAgain ? live?.tryingIn(taskId) : undefined;
    if (now !== undefined) send(connection, { t: "task.trying-again", taskId, ...now });
  };

  // Until a refresh can go out the task keeps receiving events, so upToDate stays true.
  const refreshTask = (connection: Connection, taskId: string, limit = FOLLOW_PAGE): void => {
    if (waitsForRoom(connection)) {
      connection.refreshes.set(taskId, limit);
      return;
    }
    sendSnapshot(connection, taskId, record.snapshot(taskId, limit), true);
  };

  const drain = (connection: Connection): void => {
    const { socket, pending, refreshes } = connection;
    for (const [reply, bytes] of pending) {
      if (socket.readyState !== WebSocket.OPEN) return;
      if (!("pieces" in reply) && bufferedAmount(socket) >= FOLLOW_BELOW_BYTES) return;
      connection.pendingBytes -= bytes;
      if ("t" in reply && reply.t === "read") {
        receive(connection, reply);
        pending.delete(reply);
        continue;
      }
      pending.delete(reply);
      if ("pieces" in reply) {
        // A new follow gets its own replay. An old event would count as its answer.
        if (reply.eventsFor !== undefined && Array.isArray(connection.tasks.get(reply.eventsFor)))
          continue;
        writeText(connection, reply.pieces, reply.out);
        continue;
      }
      const { taskId } = reply;
      const waiting = connection.tasks.get(taskId);
      // Even a cancelled follow counts as an answer before a later reopening, but for the engine's own.
      if (!Array.isArray(waiting) || waiting[0] !== reply) {
        if (reply.own) continue;
        writeText(
          connection,
          JSON.stringify({ t: "task.events", taskId, events: [] } satisfies ServerFrame),
        );
        continue;
      }
      // Recheck the device and its access before reading the task.
      receive(connection, reply);
      waiting.shift();
      if (waiting.length && connection.tasks.has(taskId)) connection.tasks.set(taskId, waiting);
    }
    for (const [taskId, limit] of refreshes) {
      if (socket.readyState !== WebSocket.OPEN || bufferedAmount(socket) >= FOLLOW_BELOW_BYTES)
        return;
      sendSnapshot(connection, taskId, record.snapshot(taskId, limit), true);
    }
  };

  /**
   * A bot's purge took its tasks with it, and no event names each one: whoever follows one is sent
   * it as a follow of it is answered now, the task gone.
   */
  const tasksGone = (): void => {
    for (const connection of connections) {
      for (const taskId of [...connection.tasks.keys()]) {
        if (
          typeof connection.tasks.get(taskId) !== "number" ||
          record.view((state) => state.task(taskId)) !== undefined
        )
          continue;
        refreshTask(connection, taskId);
      }
    }
  };

  const unfollowTask = (connection: Connection, taskId: string): void => {
    connection.tasks.delete(taskId);
    connection.refreshes.delete(taskId);
    connection.unseen.delete(taskId);
    if (connection.present?.taskId === taskId) connection.present = undefined;
    connection.live.get(taskId)?.();
    connection.live.delete(taskId);
  };

  /** `looked`: whether the bots' account is an administrator, where that was looked at first. */
  const hello = (
    connection: Connection,
    frame: ClientFrame,
    looked?: { administrator: boolean | undefined },
  ): void => {
    if (frame.t !== "hello") return refuse(connection, "malformed");
    // The credential first, so a caller without it cannot learn what answers here. A wrong code
    // is refused as a wrong credential is, and so is a code of the other kind: a device code never
    // joins a machine, and a work code never pairs a device.
    if ("pair" in frame || "join" in frame) {
      const asked = "join" in frame ? frame.join : frame.pair;
      const via = { host: connection.host, deviceHost: connection.deviceHost };
      const code = devices.findCode(asked.code, via, "join" in frame);
      if (code === undefined) return refuse(connection, "credential");
      if (frame.protocol !== ENGINE_PROTOCOL) return refuse(connection, "protocol");
      const { name } = asked;
      if ("join" in frame) {
        const redeemed = devices.redeem(code, name);
        if (!("session" in redeemed)) return refuse(connection, "credential");
        const { id, token, scopes } = redeemed.session;
        sessionsChanged?.();
        queueShell();
        return welcome(connection, scopes, id, { machine: { id, token } });
      }
      const letIn = ({ id, token, scopes, codeId, createdAt }: Redeemed): void => {
        connection.waiting = undefined;
        sessionsChanged?.();
        welcome(connection, scopes, id, { device: { id, token } });
        paired({ codeId, deviceId: id, name, pairedAt: createdAt });
        for (const each of connections)
          if (each.deviceId !== undefined && each.deviceId !== id && !each.refused)
            if (devices.joinedAfter(each.deviceId, createdAt).includes(id)) tellJoined(each, id);
      };
      const { administratorCommand: command } = options;
      const look = command === undefined ? undefined : options.markAdministrator;
      // With no device that may say yes, whether an administrator could let it in is looked at before
      // a wait starts: the code stays good meanwhile, and what is so then counts. With no command to
      // send, an administrator's account would help nobody, and it waits.
      if (look && !looked && frame.waits && devices.waits(code) && nobodyLetsIn()) {
        connection.waiting = "";
        return void administratorNow(look)
          .then((administrator) => {
            connection.waiting = undefined;
            if (connection.socket.readyState === WebSocket.OPEN)
              hello(connection, frame, { administrator });
          })
          .catch(() => connection.socket.close(1011));
      }
      /** Tells the device that it waits, once: with the command where `typed`. */
      let tell: ((typed: boolean) => void) | undefined;
      const redeemed = devices.redeem(code, name, {
        ...(frame.here !== undefined && { here: frame.here }),
        ...(frame.waits && { waits: true }),
        nobody: () => looked?.administrator === false && nobodyLetsIn(),
        ended: (end) => {
          // It knows how a wait ended only once it knows that it waits.
          tell?.(false);
          cut(connection, { t: "join.ended", end });
        },
        there: () => connection.socket.readyState === WebSocket.OPEN,
        letIn,
      });
      if ("refused" in redeemed)
        return redeemed.refused === "nobody"
          ? cut(connection, { t: "refused", reason: "credential", nobody: true })
          : refuse(connection, redeemed.refused);
      if ("session" in redeemed) return letIn(redeemed.session);
      const { id, expiresAt } = redeemed.waiting;
      connection.waiting = id;
      tell = (typed) => {
        tell = undefined;
        // Let in while the system was asked, or gone.
        if (connection.waiting !== id || connection.socket.readyState !== WebSocket.OPEN) return;
        const shown = typed && command !== undefined;
        send(connection, { t: "join.waiting", expiresAt, ...(shown && { command }) });
      };
      if (looked !== undefined) return tell(looked.administrator !== false);
      if (look === undefined) return tell(true);
      void administratorNow(look).then((administrator) => tell?.(administrator !== false));
      return;
    }
    // The owner comes in only by the hosts it was given.
    const owned = connection.deviceHost
      ? undefined
      : credentialScopes(frame.credential, ownerSecret);
    const via = { host: connection.host, deviceHost: connection.deviceHost };
    const session = owned === undefined ? devices.authenticate(frame.credential, via) : undefined;
    const given = owned ?? session?.scopes;
    if (given === undefined) {
      if (owned === undefined && devices.wasRemoved(frame.credential))
        return refuseRemoved(connection);
      const ended = owned === undefined ? devices.machineEnded(frame.credential) : undefined;
      return ended === undefined
        ? refuse(connection, "credential")
        : refuse(connection, "revoked", ended);
    }
    // Someone no longer in the team is let in no more, as with a session that has ended.
    if (standing(given, session?.id) === "removed") return refuseRemoved(connection);
    if (frame.protocol !== ENGINE_PROTOCOL) return refuse(connection, "protocol");
    welcome(connection, given, session?.id);
    if (session !== undefined) {
      markedMeanwhile(connection, session);
      tellOthers(connection, session.id);
      for (const id of devices.joinedAfter(session.id, session.seenAt)) tellJoined(connection, id);
    }
    // Only a session with `work`, which no other scope comes with, runs turns.
    if (session !== undefined && given.includes("work")) {
      const { socket } = connection;
      connection.work = machines?.link(
        session.id,
        (body) => send(connection, { t: "work", body }),
        (value) => socket.readyState === WebSocket.OPEN && socket.ping(value),
      );
      queueShell();
    }
  };

  /** A device marked as the owner's is told of the others marked since it was last seen. */
  const markedMeanwhile = (
    connection: Connection,
    { id, seenAt }: { id: string; seenAt: number },
  ): void => {
    if (!devices.ownerApproval(id)()) return;
    for (const deviceId of record.devicesMarkedSince(seenAt)) {
      if (deviceId === id || !devices.ownerApproval(deviceId)()) continue;
      const name = devices.name(deviceId) ?? "";
      send(connection, { t: "device.marked", deviceId, name, app: marks.ownerApp() });
    }
  };

  /** Tells a person's device which others of theirs are here. */
  const tellOthers = (connection: Connection, deviceId: string): void => {
    const deviceIds = peopleManaged ? devices.others(deviceId) : undefined;
    if (deviceIds !== undefined) send(connection, { t: "device.others", deviceIds });
  };

  /** Tells a person's device of another that joined as them, and who made its code. */
  const tellJoined = (connection: Connection, deviceId: string): void => {
    const viewer = viewerOf(connection);
    const by = record.view((state) => personShown(state, devices.madeBy(deviceId), viewer));
    if (!peopleManaged || by === undefined) return;
    send(connection, { t: "device.joined", deviceId, name: devices.name(deviceId) ?? "", by });
  };

  /**
   * A code was redeemed: told, as the shell's changes are, to the connections that follow the
   * shell, but only those that hold `manage` (what `devices.list` needs), so never a device that
   * may only read or operate, nor the one that paired, which follows nothing yet.
   */
  const paired = (notice: DevicePaired): void =>
    toManagers({ t: "device.paired", ...notice }, notice.deviceId);

  /**
   * A bot's purge settled, or a copy that failed went: told to the same connections, with where its
   * folder went or why it failed. Sent as its event is announced, so before the shell that drops
   * the bot, which `queueShell` sends a microtask later.
   */
  const purged = (payload: Payload): void => {
    const { botId, folder, copy } = payload as unknown as BotPurged;
    const went: Pick<BotPurged, "folder" | "copy"> = {
      ...((folder === "trash" || folder === "deleted") && { folder }),
      ...(copy !== undefined && { copy }),
    };
    toManagers({ t: "bot.purged", botId: String(botId), ...went });
  };

  /** Sends `frame` to each connection that follows the shell and holds `manage`, but `except`. */
  const toManagers = (frame: ServerFrame, except?: string): void => {
    let text: string | undefined;
    for (const connection of connections) {
      const { shell, refused, scopes, deviceId } = connection;
      if (!shell || refused || scopes?.includes("manage") !== true) continue;
      if (except !== undefined && deviceId === except) continue;
      if (!scopesFor(standing(scopes, deviceId), scopes).includes("manage")) continue;
      text ??= JSON.stringify(frame);
      sendText(connection, text);
    }
  };

  /** The subscriptions signed in on this engine's computer now, also one that needs a paid plan. */
  const readyHere = (): string[] =>
    record
      .shell(clock.now())
      .subscriptions.filter((each) => {
        const state = programs?.signInOf(each)?.state;
        return state === "ready" || state === "needs-plan";
      })
      .map((each) => each.id);
  /**
   * What `bot.relocate` finds where it would move a bot, as the command comes: for a machine bots work
   * on, its name, whether it runs turns and is linked, whether two computers have connected on its
   * join, whether it has said its sign-ins, and the agents signed in there, each by its kind as the
   * one sign-in a machine runs, with what Clawtrate there is too old to ask about (`tooOldToAsk`);
   * for this engine (null), its own signed-in subscriptions.
   */
  const thereNow = (worksOn: unknown, reported = true): Payload => {
    if (worksOn === null) return { known: true, ready: readyHere() };
    const machine = devices.list(deviceConnected, "machines").find(({ id }) => id === worksOn);
    if (machine === undefined) return { known: false };
    const linked = machines?.linked(machine.id) === true;
    const signIns = linked && reported ? machines!.signIns(machine.id) : undefined;
    const ready = Object.entries(signIns ?? {}).flatMap(([agent, state]) =>
      state === "ready" ? [agent] : [],
    );
    return {
      known: true,
      name: names.machine(machine.id) ?? machine.name,
      runs: machines !== undefined,
      two: machine.twoConnected === true,
      connected: machine.connected && linked,
      reported: signIns !== undefined,
      ready,
      tooOldToAsk: Object.fromEntries(
        ready.map((agent) => [agent, tooOldToAsk(machine.id, agent)]),
      ),
    };
  };
  /** Why no subscription is chosen for a bot still arriving, by whether its computer is there now. */
  const stillArriving = (botId: unknown): string => {
    const id = String(botId);
    const from = record.view((state) => state.arrivingFrom(id));
    const name = record.view((state) => state.bot(id)?.name);
    if (from === undefined || name === undefined) return STILL_ARRIVING;
    const there = thereNow(from);
    const machine = typeof there.name === "string" ? there.name : undefined;
    if (there.two === true) return arrivingFromTwoLine(name, machine);
    if (there.connected === true) return STILL_ARRIVING;
    return arrivingAwayLine(name, machine);
  };
  const pairedDevices: PairedDevices = {
    noDeviceMark,
    list: () =>
      devices.list(deviceConnected).map((each) => ({
        ...{ id: each.id, name: each.name, connected: each.connected },
        ...{ createdAt: each.createdAt, lastSeenAt: each.lastSeenAt },
        settingsOnly: devices.person(each.id) !== null,
        ...(devices.showsWidgets(each.id) && {
          widgets: isOwners([], each.id) ? ("shown" as const) : ("unmarked" as const),
        }),
      })),
    computer: () => names.own() ?? "the computer your bots live on",
    machines: () =>
      devices.list(deviceConnected, "machines").map(({ id, name }) => names.machine(id) ?? name),
    sharing: () => devices.sharing().on,
    sharingOffCommand: options.sharingOffCommand,
    // As Paired devices works it out for the app it is open in, where one on the engine's own
    // computer needs a yes from another device to join.
    lastWayBack: (id, app) =>
      app !== undefined &&
      app !== id &&
      devices.name(app) !== undefined &&
      !devices.mightLetIn(app) &&
      devices.joins() !== undefined &&
      devices.list(deviceConnected).length === 2,
    rename: (id, name) => devices.rename(id, name),
    remove: (id) => devices.revoke(id),
    turnSharingOff: () =>
      void deviceCallTable["sharing.off"]!({}, { deviceId: undefined, host: local }),
  };
  /**
   * Gives a paired device the name back that `setting.undo` names a bot's rename of: true once it
   * has it, or why not. Undefined when it names none that can still be undone, which its own command
   * answers.
   */
  const deviceNameBack = ({ changeId }: Payload): NotPutBack | true | undefined => {
    if (typeof changeId !== "string") return undefined;
    const change = record.view((state) => state.settingChange(changeId))?.change;
    if (change === undefined || !isDeviceNameKey(change.setting)) return undefined;
    if (change.undone || change.replacedBy !== undefined) return undefined;
    return putDeviceNameBack(pairedDevices, change) ?? true;
  };
  /** The same for what `setting.undo` names a bot did to one of its own skills. */
  const skillBack = ({ changeId }: Payload, from: From | undefined) => {
    if (typeof changeId !== "string") return undefined;
    const change = record.view((state) => state.settingChange(changeId))?.change;
    if (change === undefined || !isOwnSkillKey(change.setting) || !options.skills) return undefined;
    if (change.undone || change.replacedBy !== undefined) return undefined;
    if (record.view((state) => state.bot(change.botId))?.status !== "ready") return undefined;
    return putSkillBack(options.skills, change, { from }) ?? true;
  };
  /** The other computer a bot works on, for Get help: as a move would find it now. */
  const helpThere: HelpThere = (worksOn, agent) => {
    const found = thereNow(worksOn);
    if (found.known !== true || typeof found.name !== "string") return undefined;
    const program = machines?.signIns(worksOn)?.[agent];
    return {
      name: found.name,
      connected: found.connected === true,
      ...(program !== undefined && { program }),
    };
  };
  /**
   * A machine bots work on has ended, however it ended: its bots are back on this engine, and each
   * needs a subscription chosen here again. Said again of one already gone, it changes nothing but
   * what was allowed there since. `name`, the one it had, isn't known at a start.
   */
  const machineGone = (machineId: string, name?: string): void => {
    try {
      record.commit({
        id: `${REPORT_ID_PREFIX}machine.gone:${machineId}:${randomUUID()}`,
        kind: "machine.gone",
        payload: { machineId, here: names.own(), there: names.gone(name) },
        at: clock.now(),
      });
    } catch (error) {
      lastError = error;
    }
  };
  // Devices of someone removed that the engine stopped too soon to end.
  for (const { personId } of record.deviceRows().all())
    if (personId !== null && record.view((state) => state.person(personId)?.removed))
      devices.endPerson(personId);
  // A machine whose end was not kept, as when the engine stopped first: its bots come back now,
  // and what was allowed there goes.
  const machinesNow = devices.list(() => false, "machines").map(({ id }) => id);
  for (const machineId of record.machinesWorkedOn()) {
    if (!machinesNow.includes(machineId)) machineGone(machineId);
  }

  // Only the first local app and the last one to leave can change the answer.
  let unavailable = noDeviceMark();
  const checkOwnerApp = (connection: Connection): void => {
    if (
      closing !== undefined ||
      options.platform !== "linux" ||
      !isLocalOwner(connection, connection.scopes ?? [], connection.deviceId)
    )
      return;
    const missing = noDeviceMark();
    if (missing === unavailable) return;
    unavailable = missing;
    queueShell();
    queueEnded();
    for (const each of connections) {
      if (each.unclaimedMark === undefined || each.refused || !isUnclaimed(each)) continue;
      const answer = markMissing(each.deviceId);
      if (answer === each.unclaimedMark) continue;
      each.unclaimedMark = answer;
      send(each, emptyShell(answer));
    }
  };

  const welcome = (
    connection: Connection,
    scopes: readonly Scope[],
    deviceId: string | undefined,
    /** A new session's id and token, in the answer to a `pair` or a `join`. */
    session?:
      | { device: { id: string; token: string } }
      | { machine: { id: string; token: string } },
  ): void => {
    raisePayloadLimit(connection.socket);
    // The session's own scopes, the most it may ever do: its role is read again at each request.
    connection.scopes = scopes;
    connection.deviceId = deviceId;
    checkOwnerApp(connection);
    const role = standing(scopes, deviceId);
    const given = scopesFor(role, scopes);
    const usesMac = given.includes("manage") && roleRefusal(role, "computer.view") === undefined;
    const makesCodes =
      given.includes("manage") && roleRefusal(role, "device.code.create") === undefined;
    // Back in time: its calls stay on. With calls off its app may no longer know of one to end it,
    // so the time runs on.
    if (callsOn) cancelDrop(deviceId ?? null);
    const { engineId } = record;
    const welcomed = { protocol: ENGINE_PROTOCOL, engineId, startId, version: ENGINE_VERSION };
    const { computer } = options;
    // Only a device that came in over the local network is told the others.
    const lanShown = connection.lan && deviceId !== undefined ? lan?.shown() : undefined;
    const key = options.key?.now();
    const wordsRemoved = record.wordsRemoved();
    send(connection, {
      t: "welcome",
      ...(wordsRemoved !== undefined && { wordsRemoved }),
      ...(scopes.includes("owner") && {
        connections: true as const,
        unknownAccounts: true as const,
      }),
      // What a new Google sign-in offers here and whether Disconnect works: the owner on this
      // computer alone is told, and nothing of any account.
      ...(options.google &&
        isLocalOwner(connection, scopes, deviceId) && {
          google: { groups: [...options.google.groups], disconnect: options.google.disconnect },
        }),
      replyQuotes: true,
      quoteTags: true,
      ...(Object.hasOwn(callers, "agent.sign-in.away.stop") && { signInAttempts: true as const }),
      pushKinds: true,
      pushOffUntil: true,
      pushBotCode: true,
      ...(screens && { pushWidgets: true as const, pushActivities: true as const }),
      routineRestore: true,
      sendsAtReset: true,
      sendsRunAgain: true,
      ...(callsOn && { calls: true as const }),
      briefs: true,
      briefRoutines: true,
      routineGuards: true,
      routineFiles: true,
      teamRoutines: true,
      routineSkip: true,
      repeatsSince: true,
      checksBots: true,
      proposalReceipts: true,
      pageRevisions: true,
      botEdits: true,
      importFileTarget: true,
      askFirst: { tools: [...ASK_FIRST_TOOLS], on: ASKS_HELD },
      queueSends: true,
      sendsAsRun: true,
      copySource: true,
      ...(options.skillSamples &&
        given.includes("manage") &&
        given.includes("operate") && { skillSamples: true as const }),
      ...(seesMachines(connection) && { retryTargets: true as const }),
      waitsAsSent: true,
      ...(given.includes("operate") && { handTo: {}, branchTask: true }),
      botTeams: { proposals: true, open: true, pause: true },
      ...(APPS_OFF === undefined && {
        apps: true as const,
        appsStay: true as const,
        pageEdits: true as const,
      }),
      widgets: true as const,
      shellChanges: true,
      shellMarks: true,
      historyBelow: true,
      shellPages: true,
      // A machine's own bots may be moved here on its link (`move.ts`), while this takes them.
      // One moved here keeps its weekly limit, and arrives with all that limits it.
      ...(scopes.includes("work") && {
        ...(machines && {
          moves: true as const,
          movesWeekLimit: true as const,
          movesLimits: [...MOVED_LIMITS, "routineSkip", "readUnproven"],
          // Only what its disk holds is said.
          ...Object.fromEntries(Object.entries(options.diskNames?.() ?? {}).filter(([, is]) => is)),
        }),
        // And it takes a file a bot there sends (`offer.ts`).
        takesFiles: true as const,
      }),
      ...(record.inventory && given.includes("read") && { skillInventory: true as const }),
      ...(Object.hasOwn(readTable, "library.own") &&
        given.includes("read") && { library: true as const, libraryOwn: true as const }),
      ...(options.macComputer &&
        usesMac && {
          macComputer: true as const,
          ...(options.macComputer === "access" && { macAccessOnly: true as const }),
        }),
      ...(changesMac(connection) &&
        Object.hasOwn(callers, "computer.task.end") && { macTaskAccess: true as const }),
      ...(options.virtualScreen && usesMac && { virtualScreen: true as const }),
      ...(deviceId !== undefined &&
        !connection.deviceHost &&
        makesCodes && { phoneCodes: true as const }),
      ...welcomed,
      scopes: [...given],
      ...session,
      ...(computer && {
        computer: {
          ...{ host: computer.host, os: computer.os, arch: computer.arch },
          ...(options.withApp && { withApp: true as const }),
        },
      }),
      ...(lanShown && { lan: lanShown }),
      ...(key && !("refused" in key) && { key: key.pin }),
    });
  };

  /** Whether the device (or, for null, the owner's own app) has a connection it said hello on. */
  const partyConnected = (startedBy: string | null): boolean =>
    [...connections].some(
      (connection) =>
        !connection.refused &&
        connection.scopes !== undefined &&
        (connection.deviceId ?? null) === startedBy,
    );
  /** By who started them: the time that ends their calls, running while they have no connection. */
  const drops = new Map<string | null, () => void>();
  const cancelDrop = (startedBy: string | null): void => {
    drops.get(startedBy)?.();
    drops.delete(startedBy);
  };
  /**
   * A device (or the owner's own app) with a call on has no connection: its calls end, as
   * `disconnected`, once `CALL_DROP_MS` passes without one again.
   */
  const watchDrop = (startedBy: string | null): void => {
    if (closing !== undefined || drops.has(startedBy) || partyConnected(startedBy)) return;
    if (record.view((state) => state.liveCallBy(startedBy)) === undefined) return;
    const cancel = clock.after(CALL_DROP_MS, () => {
      drops.delete(startedBy);
      if (closing !== undefined || (callsOn && partyConnected(startedBy))) return;
      try {
        const live = record.view((state) => state.liveCalls());
        for (const call of live.filter((each) => each.startedBy === startedBy)) {
          record.commit({
            id: `${REPORT_ID_PREFIX}call.drop:${call.id}`,
            kind: "call.drop",
            payload: { callId: call.id },
            at: clock.now(),
          });
        }
      } catch (error) {
        lastError = error;
      }
    });
    drops.set(startedBy, cancel);
  };
  // Calls on when the engine stopped: no device has come back to them yet.
  for (const startedBy of new Set(
    record.view((state) => state.liveCalls()).map((each) => each.startedBy),
  ))
    watchDrop(startedBy);

  const receive = (connection: Connection, frame: ClientFrame, pending?: FileSave): void => {
    if (
      closing ||
      connection.socket.readyState !== WebSocket.OPEN ||
      connection.gone.signal.aborted
    ) {
      if (pending) saves.delete(pending);
      return;
    }
    try {
      dispatch(connection, frame, pending);
    } catch (error) {
      if (pending) saves.delete(pending);
      // The record could not answer (it was closed): this socket can do nothing more.
      lastError = error;
      connection.socket.close(1011);
    }
  };

  const dispatch = (connection: Connection, frame: ClientFrame, pending?: FileSave): void => {
    const { scopes: most, deviceId } = connection;
    const readingPage = frame.t === "read" && connection.pending.has(frame);
    // One that waits for a yes can do nothing meanwhile.
    if (connection.waiting !== undefined) return;
    if (most === undefined) return hello(connection, frame);
    // A session that has ended, or is past its time, is served nothing more, nor is one of a person
    // no longer in the team.
    if (deviceId !== undefined) {
      const waiting =
        frame.t === "follow" && frame.stream === "task" && connection.tasks.get(frame.taskId);
      const again = readingPage || (Array.isArray(waiting) && waiting[0] === frame);
      if (!devices.use(deviceId, again ? "recheck" : frame.t !== "ping"))
        return refuse(connection, "revoked");
    }
    const role = standing(most, deviceId);
    if (role === "removed") return refuseRemoved(connection);
    const scopes = scopesFor(role, most);
    switch (frame.t) {
      case "hello":
        return refuse(connection, "malformed");
      case "command": {
        // The Undo of an app's own setting goes by whose device that app is on.
        const own = frame.kind === "setting.undo" ? appChange(frame.payload) : undefined;
        const theirs = own && isTheirApp(connection, own);
        const answer = (
          role: Standing | undefined,
          putBack: PutBack = false,
          looked = false,
        ): void => {
          if (role === "removed") return refuseRemoved(connection);
          const scopes = scopesFor(role, most);
          const local = isLocalOwner(connection, scopes, deviceId);
          const result = command(
            scopes,
            frame,
            deviceId,
            local,
            role,
            connection,
            putBack,
            theirs,
            looked,
          );
          if (!result) return;
          // Which app a message came from, a new task's first one and an answer to a bot's question
          // too, so a bot's list of computers asks that one, and the app's own settings only that
          // one (#3873).
          // A repeat under a command's id, from wherever, changes nothing of where it came from.
          if (
            ["message.send", "task.create", "task.handTo", "request.answer"].includes(frame.kind) &&
            result.t === "result" &&
            result.ok &&
            result.committed
          ) {
            const from = appOf(connection);
            if (from !== undefined) computerRequests?.heard(result.made, from);
          }
          if (frame.kind === "import.undo.bot" && result.t === "result" && result.ok) {
            return record.afterImportRemoval(frame.id, connection.gone.signal, (removed) =>
              send(
                connection,
                removed
                  ? result
                  : {
                      t: "result",
                      id: frame.id,
                      ok: false,
                      reason: "The bot couldn't be removed.",
                    },
              ),
            );
          }
          send(connection, result);
        };
        // A move onto a machine is judged on its sign-ins as it says them now, so it looks first:
        // one signed out there since it last said is seen (#2534). Whose device asks is read again
        // after it, as at each request.
        const { worksOn } = frame.payload;
        const kind = judgedAs(frame.kind, frame.payload);
        const onto = kind === "bot.relocate" && typeof worksOn === "string" ? worksOn : undefined;
        const may =
          scopes.includes("manage") &&
          copyRefuses() === undefined &&
          roleRefusal(role, kind) === undefined;
        // The Undo of a paired device's new name, or of what a bot did to its own skill: the server has
        // the name, or the folder, and puts it back.
        const back =
          may && frame.kind === "setting.undo"
            ? (deviceNameBack(frame.payload) ?? skillBack(frame.payload, fromOf(scopes, deviceId)))
            : undefined;
        if (back === true || back === "keptOther") return answer(role, back);
        if (back !== undefined)
          return send(connection, { t: "result", id: frame.id, ok: false, ...back });
        // The Undo of a computer's new name waits for the app that has the name to put it back.
        // So does the Undo of an app's own setting.
        const puts =
          own !== undefined
            ? theirs === true
              ? appPutBack(own)
              : undefined
            : may && frame.kind === "setting.undo"
              ? namePutBack(frame.payload)
              : undefined;
        if (puts !== undefined)
          return void puts.then((not) => {
            // The name is back, which the press had the right to: the line says so, whoever left.
            if (not === undefined) return answer(role, true);
            if (connection.gone.signal.aborted) return;
            send(connection, { t: "result", id: frame.id, ok: false, ...not });
          });
        const waits =
          onto !== undefined && may
            ? machines?.look(onto, frame.kind === "bot.duplicate" ? "fresh" : undefined)
            : role === "member"
              ? askedAgain(frame.kind, frame.payload)
              : undefined;
        if (waits === undefined) return answer(role);
        return void waits.then((looked) => {
          if (!connection.gone.signal.aborted)
            answer(standing(most, deviceId), false, looked === true);
        });
      }
      case "read":
      case "call": {
        if (frame.t === "call" && frame.kind === UNDERSTANDS) {
          return send(
            connection,
            understands(connection, role === "unclaimed" ? most : scopes, frame),
          );
        }
        if (frame.t === "call" && frame.kind === COMPUTERS_ANSWER) {
          return send(connection, computersAnswer(connection, frame));
        }
        if (frame.t === "call" && frame.kind === APP_SETTINGS_ANSWER) {
          return send(connection, appSettingsAnswer(connection, frame));
        }
        if (frame.t === "call" && frame.kind === UNSEEN) {
          return send(connection, unseen(connection, scopes, frame));
        }
        if (frame.t === "call" && frame.kind === PRESENT) {
          return send(connection, present(connection, scopes, frame));
        }
        // A page of a task's history is a task sent, in the connection's view.
        const history = frame.t === "read" && frame.kind === "task.history";
        // So is what a bot team's chat reads of its bots' tasks.
        const teamChat =
          frame.t === "read" && ["botTeam.entries", "botTeam.asked"].includes(frame.kind);
        if (history || teamChat) connection.delivered = true;
        // Queue the request, since its page can fill the buffer or miss a reaction in a pending replay.
        if (history && !readingPage && waitsForRoom(connection))
          return holdReply(connection, frame);
        // An app that reads every kind this engine knows is sent each answer as it is.
        const listed =
          listsByKind(frame.kind) && !KNOWN_AGENTS.every((kind) => connection.kinds.has(kind));
        // The bots of a kind this connection's app doesn't read, looked up only when needed.
        const left = () =>
          new Set(
            record
              .view((state) => state.bots())
              .filter((bot) => !connection.kinds.has(bot.agent))
              .map((bot) => bot.id),
          );
        // Each subscription's agent, by its id, looked up only when needed.
        const agentOf = () =>
          new Map(
            record.shell(clock.now(), false).subscriptions.map((each) => [each.id, each.agent]),
          );
        const archived = (answer: ServerFrame): ServerFrame => {
          if (frame.kind !== "tasks.archived" || answer.t !== "answer" || !answer.ok) return answer;
          const { tasks, ...page } = answer.value as { tasks: Task[] };
          return { ...answer, value: { ...page, tasks: chatsFor(tasks, viewerOf(connection)) } };
        };
        const viewed = (answer: ServerFrame): ServerFrame => {
          if (answer.t !== "answer" || !answer.ok) return answer;
          const value = history
            ? historyFor(answer.value as Parameters<typeof historyFor>[0], connection)
            : teamChat
              ? teamChatFor(answer.value as TeamChat, connection)
              : frame.kind === "task.item" && !isOwners(scopes, deviceId)
                ? record.view((state) => closedItem(answer.value as { item: WorkItem }, state))
                : frame.kind === "messages.search"
                  ? foundFor(answer.value as Parameters<typeof foundFor>[0], connection)
                  : frame.kind === "checkin.runs.old"
                    ? oldRunsFor(answer.value as { taskIds: string[] }, connection)
                    : frame.kind === "checkins.unread"
                      ? unreadRoutinesFor(answer.value as { routines: UnreadRoutine[] }, connection)
                      : connection.dailyNotRun
                        ? answer.value
                        : viewCheckIns(frame.kind, answer.value);
          const readable = listed
            ? answerForKinds(frame.kind, value, connection.kinds, left, agentOf)
            : value;
          return {
            ...answer,
            value: connection.needsPlan ? readable : earlierPlanAnswer(frame.kind, readable),
          };
        };
        const save: FileSave | undefined =
          pending ?? (savesFile(frame) ? { connection, retries: 0 } : undefined);
        const reply = (answer: ServerFrame): void => {
          // Start the save again so the session, permissions and file are checked anew.
          // No temporary file or open handle survives the wait.
          if (
            save &&
            save.retries < 5 &&
            (pending || saves.size < MAX_WAITING_SAVES) &&
            !closing &&
            !connection.gone.signal.aborted &&
            answer.t === "answer" &&
            !answer.ok &&
            (answer.reason === FILE_HELD ||
              answer.reason === FILE_MAY_BE_HELD ||
              answer.reason === SETTINGS_UNVERIFIED ||
              answer.reason === SAVE_WAITING)
          ) {
            saves.add(save);
            save.retries++;
            save.cancel = clock.after(100, () => receive(connection, frame, save));
            return;
          }
          if (pending) saves.delete(pending);
          const text = JSON.stringify(
            viewed(
              archived(
                runsFor(frame.kind, routinesFor(frame.kind, answer, connection), connection),
              ),
            ),
          );
          const deliver = readingPage ? writeText : sendText;
          if (Buffer.byteLength(text) <= MAX_ANSWER_BYTES) return deliver(connection, text);
          const page =
            history && answer.t === "answer" && answer.ok
              ? (answer.value as { messages: Message[]; through?: number })
              : undefined;
          const messages = page?.messages;
          // Escaping and the viewer's fields can put a page over the limit after its size check.
          if (messages && messages.length > 1) {
            const payload = { ...request.payload, limit: Math.floor(messages.length / 2) };
            const smaller = direct(scopes, { ...request, payload }, connection, caller, role);
            if (smaller instanceof Promise) return void smaller.then(reply);
            return reply(smaller);
          }
          const oldest = messages?.[0]?.id;
          const tooLarge: ServerFrame = {
            t: "answer",
            id: frame.id,
            ok: false,
            reason: ANSWER_TOO_LARGE,
            ...(oldest !== undefined && { oldest }),
            ...(page?.through !== undefined && { through: page.through }),
          };
          deliver(connection, JSON.stringify(tooLarge));
        };
        const deviceName =
          deviceId && frame.kind === "computer.view" ? devices.name(deviceId) : undefined;
        const localOwner = isLocalOwner(connection, scopes, deviceId);
        const from = fromOf(scopes, deviceId);
        const caller: Caller = {
          deviceId,
          canManage: scopes.includes("manage"),
          ...(from && { from }),
          cantWrite: (taskId) => {
            const viewer = viewerOf(connection);
            return record.view((state) => cantWrite(state, viewer, taskId, names.own()));
          },
          host: connection.host,
          ...(localOwner && { localOwner: true }),
          ...(isOwners(scopes, deviceId) && { owner: true }),
          ...(role !== undefined && { role }),
          ...(!connection.deviceHost && { ownHost: true }),
          ...(deviceName && { deviceName }),
          ...(!seesAccounts(connection) && { signsInByCode: true }),
          removed: () => deviceId !== undefined && devices.name(deviceId) === undefined,
        };
        // Only rows the app reads should count toward either usage limit. Take the kinds
        // from this connection even if the request names its own. A page of history is measured
        // before it is read, by what this person is sent of it.
        const request =
          frame.t === "read" && frame.kind === "usage.buckets"
            ? {
                ...frame,
                payload: { ...frame.payload, kinds: listed ? connection.kinds : undefined },
              }
            : history
              ? {
                  ...frame,
                  payload: { ...frame.payload, accountsClosed: accountsClosed(connection) },
                }
              : frame;
        const call = () => direct(scopes, request, connection, caller, role);
        const answer = save ? withSaveCheck(record, checkSave(save, saves), call) : call();
        if (answer instanceof Promise) return void answer.then(reply);
        return reply(answer);
      }
      case "follow":
        if (!scopes.includes(FOLLOW_SCOPE) && role !== "unclaimed")
          return refuse(connection, "credential");
        follow(connection, frame);
        if (frame.stream === "task") {
          connection.opened = frame.taskId;
          catchUpLive(connection, frame.taskId);
        }
        return;
      case "unfollow":
        if (frame.stream === "shell") {
          connection.shell = false;
          delete connection.unclaimedMark;
          connection.rows = undefined;
        } else unfollowTask(connection, frame.taskId);
        return;
      case "ping":
        return send(connection, { t: "pong" });
      case "more":
        if (connection.part === undefined) return;
        connection.more = true;
        connection.room =
          clock.now() - connection.partAt < QUICK_PART_MS ? connection.room * 2 : SHELL_PART_CHARS;
        if (takesShell(connection)) sendShell(connection);
        return;
      case "leave":
        // Only a machine leaves; its socket is told `revoked` and closed, as a removal's is.
        if (deviceId === undefined || !scopes.includes("work")) {
          return refuse(connection, "credential");
        }
        devices.revoke(deviceId, true);
        return;
      case "work": {
        if (!scopes.includes("work")) return refuse(connection, "credential");
        if (frame.body.kind !== "agents") return connection.work?.receive(frame.body);
        // Its agents' sign-ins there are in the shell's machines: sent again only once they change,
        // and the hub takes only so many lists a minute. Nothing with remote turns off.
        // So is whether a bot there can be held to ask first or can't ask yet, whether it can send a file, and the
        // mark of its models.
        const says = () =>
          JSON.stringify([
            machines?.signIns(deviceId!),
            machines?.sendsFiles(deviceId!),
            machines?.allModels(deviceId!)?.mark,
            machines?.asksNotYet(deviceId!),
            AGENTS.map((agent) => machines?.canAskEveryTime(deviceId!, agent)),
          ]);
        const said = says();
        connection.work?.receive(frame.body);
        if (says() !== said) queueShell();
        return;
      }
    }
  };

  const accept = (
    socket: WebSocket,
    stream: Duplex,
    host: string,
    deviceHost: boolean,
    lanDoor: boolean,
  ): void => {
    if (closing !== undefined) return void socket.terminate();
    const connection: Connection = {
      inventoryKey: randomUUID(),
      socket,
      refused: false,
      scopes: undefined,
      deviceId: undefined,
      host,
      deviceHost,
      lan: lanDoor,
      shell: false,
      botTeams: false,
      apps: false,
      appsStay: false,
      widgets: false,
      widgetVersion: undefined,
      changes: false,
      rows: undefined,
      holds: undefined,
      nth: 0,
      part: undefined,
      more: false,
      room: 0,
      partAt: 0,
      since: 0,
      news: new Set(),
      tasks: new Map(),
      live: new Map(),
      unseen: new Set(),
      opened: undefined,
      present: undefined,
      parts: false,
      buffered: 0,
      inFlight: 0,
      pending: new Map(),
      pendingBytes: 0,
      refreshes: new Map(),
      shellOut: "no",
      gone: new AbortController(),
      answered: true,
      bufferedAtPing: 0,
      retries: false,
      recovery: false,
      quotes: false,
      mail: false,
      files: false,
      progress: false,
      mailFiles: false,
      dailyNotRun: false,
      tryingAgain: false,
      needsPlan: false,
      briefOutcomes: false,
      t3Code: false,
      drafts: false,
      limitIn: false,
      settledPrompts: false,
      delivered: false,
      kinds: new Set(KINDS_READ_UNNAMED),
      carries: new Set(UNNAMED_ACTIONS),
      appSettings: new Set(),
    };
    connections.add(connection);
    stream.on("drain", () => {
      if (closing || connection.gone.signal.aborted) return;
      try {
        drain(connection);
      } catch (error) {
        lastError = error;
        socket.close(1011);
      }
    });
    const cancelDeadline = clock.after(HELLO_DEADLINE_MS, () => {
      if (connection.scopes === undefined && connection.waiting === undefined) socket.terminate();
    });
    socket.on("message", (data, isBinary) => {
      if (isBinary || !Buffer.isBuffer(data) || data.length > MAX_CLIENT_FRAME_BYTES) {
        return refuse(connection, "malformed");
      }
      let frame: ClientFrame;
      try {
        frame = decodeClientFrame(data.toString("utf8"));
      } catch {
        return refuse(connection, "malformed");
      }
      heard(connection, frame);
      receive(connection, frame);
    });
    socket.on("close", (code) => {
      // 1006: cut, or gone without a close frame. One that closed properly was still there.
      if (closing === undefined && code !== 1006) heard(connection);
      cancelDeadline();
      connection.pending.clear();
      connection.refreshes.clear();
      connection.gone.abort();
      cancelSaves(connection);
      if (connection.waiting !== undefined) devices.drop(connection.waiting);
      if (connection.scopes?.includes("work") === true) queueShell();
      connection.work?.close();
      for (const taskId of [...connection.live.keys()]) unfollowTask(connection, taskId);
      connections.delete(connection);
      checkOwnerApp(connection);
      const { deviceId } = connection;
      if (connection.scopes !== undefined) {
        try {
          watchDrop(deviceId ?? null);
        } catch {
          // The record was closed first: nothing more is ended.
        }
      }
      if (deviceId === undefined || deviceConnected(deviceId)) return;
      try {
        devices.flush(deviceId);
        screens?.disconnected(deviceId);
      } catch {
        // The record was closed first: what it last wrote stands.
      }
      if (closing === undefined && code === 1006) doOver();
    });
    socket.on("pong", (value) => {
      heard(connection);
      try {
        connection.work?.answered(String(value));
      } catch {
        // The record was closed first: nothing more is kept.
      }
    });
    // `ws` closes the socket after an error of its own (a frame past its limit, bad UTF-8).
    socket.on("error", () => {});
  };

  const origins = allowedOrigins.map((origin) => originKey(origin) ?? origin.toLowerCase());
  const originAllowed = (request: IncomingMessage): boolean => {
    const { origin } = request.headers;
    if (origin === undefined) return true;
    const key = originKey(origin);
    if (origins.includes(key ?? origin.toLowerCase())) return true;
    if (key === undefined) return false;
    // The page's own server: the same scheme's default port made explicit on both sides.
    return key === originKey(`${new URL(origin).protocol}//${request.headers.host ?? ""}`);
  };

  // Node keeps the first of a repeated header, so a second one could hide behind it.
  const named = (request: IncomingMessage, header: string) =>
    request.rawHeaders.filter((value, index) => index % 2 === 0 && value.toLowerCase() === header)
      .length;
  const hostAllowed = (request: IncomingMessage): boolean =>
    named(request, "host") === 1 && hosts.includes(request.headers.host?.toLowerCase() ?? "");
  const pathOf = (request: IncomingMessage): string | undefined => {
    try {
      return new URL(request.url ?? "/", "http://engine").pathname;
    } catch {
      return undefined;
    }
  };

  /** Past the host: the path, the origin, the limit on sockets not yet welcomed, then the socket. */
  const admit = (
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    door: { host: string; deviceHost: boolean; lan: boolean; origin: () => boolean },
  ): void => {
    const path = pathOf(request);
    if (path === undefined) return answerAndClose(socket, 400);
    // The local network's listener shows the engine's key itself.
    const key = path === KEY_PATH && !door.lan ? options.key?.now() : undefined;
    const keyed = key !== undefined && !("refused" in key);
    if (path !== "/ws" && !keyed) return answerAndClose(socket, 404);
    if (!door.origin()) return answerAndClose(socket, 403);
    // Each way in has its own limit: a peer on the local network never fills loopback's or the
    // tunnel's.
    const pending = [...connections].filter(
      (connection) =>
        connection.scopes === undefined && !connection.refused && connection.lan === door.lan,
    );
    const unopened = door.lan ? 0 : keyWay.pending();
    if (pending.length + unopened >= MAX_PENDING_SOCKETS) return answerAndClose(socket, 503);
    const open = (asked: IncomingMessage, on: Duplex, first: Buffer, taken?: () => void): void =>
      sockets.handleUpgrade(asked, on, first, (ws) => {
        taken?.();
        accept(ws, on, door.host, door.deviceHost, door.lan);
      });
    if (!keyed) return open(request, socket, head);
    // Let in as what carried it was: by its host, and never by one named inside.
    keyWay.open(request, socket, head, key, (asked, session, first, taken) => {
      if (pathOf(asked) === "/ws") open(asked, session, first, taken);
      else answerAndClose(session, 404);
    });
  };

  const upgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    const host = request.headers.host?.toLowerCase() ?? "";
    const ownerHost = hostAllowed(request);
    // A host a code or a session was given for lets in device sessions only; the local network's
    // own are let in only by its listener.
    const deviceHost =
      !ownerHost &&
      named(request, "host") === 1 &&
      host !== LAN_HOST.toLowerCase() &&
      (devices.hosts().has(host) || tunnel?.host() === host);
    if (!(ownerHost || deviceHost) || named(request, "origin") > 1) {
      return answerAndClose(socket, 403);
    }
    admit(request, socket, head, {
      host,
      deviceHost,
      lan: false,
      origin: () => originAllowed(request),
    });
  };

  /**
   * An upgrade on the local network's listener: one `Host`, naming one of the computer's private
   * addresses, its own name there or the engine's Bonjour name, with the listener's port; no browser
   * page but one of that very address; and a device only, by a code or a session made for the local network.
   */
  const lanUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    const host = request.headers.host?.toLowerCase() ?? "";
    const known = named(request, "host") === 1 && lan !== undefined && lan.hosts().includes(host);
    if (!known || named(request, "origin") > 1) return answerAndClose(socket, 403);
    const { origin } = request.headers;
    const own = () => origin === undefined || originKey(origin) === originKey(`https://${host}`);
    admit(request, socket, head, { host: LAN_HOST, deviceHost: true, lan: true, origin: own });
  };

  /** The tools' requests: the same host check as an upgrade, and no browser page at all. */
  const plain = (request: IncomingMessage, response: ServerResponse): void => {
    if (tools === undefined || pathOf(request) !== MCP_PATH) {
      return void response.writeHead(404).end();
    }
    const toolHost = named(request, "host") === 1 && request.headers.host?.toLowerCase() === local;
    if (!(hostAllowed(request) || toolHost) || named(request, "origin") > 0) {
      return void response.writeHead(403, { Connection: "close" }).end();
    }
    // After a pause the program could reuse a socket just as its idle timeout closes it.
    response.shouldKeepAlive = false;
    tools.handle(request, response);
  };

  const http = createServer(plain);
  lan?.attach({
    upgrade: lanUpgrade,
    // The listener has stopped: what came in by it goes away, its session kept for the next time.
    closed: () => {
      for (const { socket, lan: lanDoor } of connections) {
        if (!lanDoor) continue;
        socket.close(1001);
        clock.after(CLOSE_GRACE_MS, () => socket.terminate());
      }
    },
  });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_HELLO_BYTES });
  const keyWay = createKeyWay(clock);
  http.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on("error", () => socket.destroy());
    try {
      upgrade(request, socket, head);
    } catch {
      // Nothing a peer sends may throw out of this listener.
      socket.destroy();
    }
  });

  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(port, host, () => {
      http.off("error", reject);
      resolve();
    });
  });
  const address = http.address();
  if (address === null || typeof address === "string") throw new Error("The server has no port.");
  const loopback = ["127.0.0.1", "localhost", "[::1]"].map((name) => `${name}:${address.port}`);
  const loopbackOnly = address.address === "127.0.0.1" || address.address === "::1";
  const hosts = (options.allowedHosts ?? loopback).map((host) => host.toLowerCase());
  // An agent reaches the tools on the loopback name of the address listened on, and `/mcp` answers
  // to that name and port as well as to the allowed hosts.
  const name = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  const local = `${name.includes(":") ? `[${name}]` : name}:${address.port}`.toLowerCase();
  tools?.listening(`http://${local}${MCP_PATH}`);

  /**
   * What was taken to be seen on the devices in `on`, none of which has sent anything since. One
   * that lost its network looks connected until the ping cuts it: once each of them is cut, it is
   * done `again` without them. `untilRead`: seeing the chat on any other device drops it.
   */
  type Unproved = {
    event: StoredEvent;
    on: (string | undefined)[];
    untilRead: boolean;
    again: () => void;
  };
  let unproved: Unproved[] = [];
  /** The owner's own app has no device: it is on this computer, with no network to lose. */
  const unlessProved = (each: Unproved): void => {
    if (!each.on.includes(undefined)) unproved.push(each);
  };
  const isWriter = (writer: Writer, taskId: string): boolean =>
    record.view((state) => writesIn(state, writer, taskId));
  const chatRead = (taskId: string, reader: Writer): void => {
    if (unproved.length > 0 && isWriter(reader, taskId))
      unproved = unproved.filter((each) => !each.untilRead || each.event.taskId !== taskId);
  };
  const heard = (connection: Connection, frame?: ClientFrame): void => {
    const { deviceId, opened } = connection;
    connection.answered = true;
    connection.opened = undefined;
    if (deviceId !== undefined) unproved = unproved.filter(({ on }) => !on.includes(deviceId));
    const holds = frame?.t === "call" && frame.kind === UNSEEN && frame.payload.unseen === true;
    if (opened === undefined || holds || connection.unseen.has(opened)) return;
    try {
      chatRead(opened, viewerOf(connection));
    } catch (error) {
      lastError = error;
    }
  };
  const doOver = (): void => {
    const due = unproved.filter(({ on }) => !on.some((id) => deviceConnected(id!)));
    unproved = unproved.filter((each) => !due.includes(each));
    for (const { event, again } of due) {
      const { turnId, requestId } = event.payload;
      try {
        if (
          event.kind !== "request.changed" ||
          record.view((state) => state.request(String(turnId), String(requestId)))?.status ===
            "open"
        )
          again();
      } catch (error) {
        lastError = error;
      }
    }
  };

  /** The device of each connection on which the person whose chat it is has it in sight. */
  const readersOf = (taskId: string): (string | undefined)[] =>
    [...connections]
      .filter(
        (each) =>
          each.tasks.has(taskId) && !each.unseen.has(taskId) && isWriter(viewerOf(each), taskId),
      )
      .map(({ deviceId }) => deviceId);

  /**
   * A socket holding a task out of sight (`task.unseen`) doesn't count as reading it.
   * With a team only the sockets of the person whose chat it is count.
   */
  const markUnread = (event: StoredEvent): void => {
    const { taskId } = event;
    const arrived =
      (event.kind === "bot.message" && event.payload.status === "whole") ||
      // The files a branch starts with come along without anyone sending them.
      (event.kind === "file.sent" &&
        (event.payload.copiedFromTask === undefined || event.payload.fromTask !== undefined)) ||
      (typeof event.payload.fromTask === "string" &&
        event.kind === "message.sent" &&
        event.payload.role === "bot") ||
      (event.kind === "request.changed" && event.payload.status === "open") ||
      (event.kind === "turn.ended" && event.payload.stopReason === "limit") ||
      (event.kind === "turn.retry.cancelled" && NOT_TRIED.has(String(event.payload.why)));
    const failed = event.kind === "turn.ended" && event.payload.status === "failed";
    if ((!arrived && !failed) || taskId === null) return;
    try {
      if (failed && !record.view((state) => state.failedRoutineRun(String(event.payload.turnId))))
        return;
      const on = readersOf(taskId);
      if (on.length > 0)
        return unlessProved({ event, on, untilRead: true, again: () => markUnread(event) });
      record.commit({
        id: `${REPORT_ID_PREFIX}unread:${event.eventId}`,
        kind: "task.mark",
        payload: { taskId, unread: true },
        at: clock.now(),
      });
    } catch (error) {
      lastError = error;
    }
  };

  /** Whether the request a moment tells of, if any, still waits for the person of the device `id`. */
  const stillWaitsFor = (
    id: string,
    scopes: readonly Scope[],
    { waiting, taskId }: PushMoment,
  ): boolean => {
    if (waiting === undefined) return true;
    const role = standing(scopes, id);
    if (role === "removed" || role === "unclaimed") return false;
    const viewer = { standing: role, owner: isOwners(scopes, id), person: devices.person(id) };
    return record.view((state) => {
      const { turnId, requestId } = waiting;
      const request = state
        .everyOpenRequest()
        .find((each) => each.turnId === turnId && each.id === requestId);
      if (request === undefined || state.task(taskId)?.archivedAt !== null) return false;
      // A stopped run takes no yes. A question can still be answered after it.
      const stopped = state.turn(turnId)?.stopRequested === true;
      return !(stopped && request.kind === "approval") && tells(state, request, viewer);
    });
  };

  /** The requests already notified of, by turn: a card raised once notifies once. */
  const notified = new Map<string, Set<string>>();
  /**
   * The moment `event` is, if it is one, sent to every device that keeps a push address and has no
   * socket open now. Only what is committed while the engine runs is a moment: a restart sends none
   * again.
   */
  const notify = (event: StoredEvent): void => {
    const { payload } = event;
    const raised = event.kind === "request.changed" && payload.status === "open";
    if (event.taskId === null || !(raised || event.kind === "turn.ended")) return;
    const turnId = typeof payload.turnId === "string" ? payload.turnId : "";
    if (raised) {
      const requestId = String(payload.requestId);
      const asked = notified.get(turnId) ?? new Set<string>();
      if (asked.has(requestId)) return;
      notified.set(turnId, asked.add(requestId));
    } else notified.delete(turnId);
    tell(event, event.taskId);
  };

  /** `late` is the one device to tell, once its socket was cut. */
  const tell = (event: StoredEvent, taskId: string, late?: string): void => {
    if (notifier === undefined) return;
    const { payload } = event;
    try {
      const answer = payload.status === "finished";
      const targets = alertTargets().filter(({ id }) => {
        if (late !== undefined && id !== late) return false;
        if (!deviceConnected(id)) return true;
        const on = answer ? [id, ...readersOf(taskId)] : [id];
        unlessProved({ event, on, untilRead: answer, again: () => tell(event, taskId, id) });
        return false;
      });
      if (targets.length === 0) return;
      const moment = record.view((state) => {
        const kind = pushKindOf(event, state);
        const botId = state.task(taskId)?.botId;
        if (kind === undefined || botId === undefined || state.bot(botId) === undefined) {
          return undefined;
        }
        const brief = targets.some(({ key }) => key !== null)
          ? briefOf(event, state, kind)
          : undefined;
        const approval = kind === "approval" ? answerableApproval(event, state) : undefined;
        const request =
          kind === "approval" || kind === "question"
            ? state.request(String(payload.turnId), String(payload.requestId))
            : undefined;
        return { kind, botId, approval, request, ...(brief !== undefined && { brief }) };
      });
      if (moment === undefined) return;
      const { approval, request, ...shared } = moment;
      const now = clock.now();
      const allowed = targets.filter(({ id, scopes, choices }) => {
        // On a team, an approval goes only to those who may allow it, and all else only to the
        // person whose chat it is.
        const role = standing(scopes, id);
        if (role === "removed" || role === "unclaimed") return false;
        const person = devices.person(id);
        const viewer = { standing: role, owner: isOwners(scopes, id), person };
        const theirs = record.view((state) =>
          request ? tells(state, request, viewer) : mayWrite(state, role, taskId, person),
        );
        if (!theirs) return false;
        // An answer they are at in the app isn't also one for their phone.
        const answers = moment.kind === "finished" || moment.kind === "routine";
        const on = answers ? atChat(taskId, scopes, id) : [];
        if (on.length > 0) {
          unlessProved({ event, on, untilRead: true, again: () => tell(event, taskId, id) });
          return false;
        }
        // What came in quiet hours isn't sent once they end either.
        return [now, event.occurredAt].every((at) =>
          pushAllowed(choices, moment.kind, moment.botId, taskId, at),
        );
      });
      const base = {
        ...shared,
        engineId: record.engineId,
        taskId,
        ...(request && { waiting: { turnId: request.turnId, requestId: request.id } }),
      };
      if (approval === undefined) return notifier.notify(allowed, base);
      // Only a device that may answer the card, and is sent the words of what it allows, is told
      // which approval it is, to answer it there.
      const needs = commandScope("request.answer")!;
      const answers = ({ scopes, key }: (typeof allowed)[number]) =>
        key !== null && scopes.includes(needs);
      notifier.notify(allowed.filter(answers), { ...base, approval });
      notifier.notify(
        allowed.filter((target) => !answers(target)),
        base,
      );
    } catch (error) {
      lastError = error;
    }
  };

  const notifyPerson: EngineServer["notifyPerson"] = (personId, taskId, kind, brief) => {
    if (notifier === undefined) return;
    try {
      const { botId, ownerPerson } = record.view((state) => ({
        botId: state.task(taskId)?.botId,
        ownerPerson: state.ownerPerson(),
      }));
      if (botId === undefined) return;
      const now = clock.now();
      const theirs = alertTargets().filter(({ choices, id, scopes }) => {
        const from = fromOf(scopes, id);
        const person = from?.owner === true ? ownerPerson : from?.person;
        const allowed = pushAllowed(choices, kind, botId, taskId, now);
        return person === personId && allowed && !deviceConnected(id);
      });
      notifier.notify(theirs, {
        kind,
        engineId: record.engineId,
        botId,
        taskId,
        ...(brief && { brief }),
      });
    } catch (error) {
      lastError = error;
    }
  };

  // The protocol's own ping, to every socket: one that sent nothing since the last, and took
  // nothing of what waited to go out to it, is cut.
  let cancelPing = (): void => {};
  let deciding: NodeJS.Immediate | undefined;
  const ping = (): void => {
    for (const connection of connections) {
      const { socket } = connection;
      const waiting = bufferedAmount(socket);
      const drained = connection.bufferedAtPing > 0 && waiting < connection.bufferedAtPing;
      if (!connection.answered && !drained) {
        socket.terminate();
        continue;
      }
      connection.answered = false;
      connection.bufferedAtPing = waiting;
      if (socket.readyState === WebSocket.OPEN) socket.ping();
    }
    schedulePing();
  };
  /** After the interval, and once what has come in meanwhile (an answer waiting) has been read. */
  const schedulePing = (): void => {
    cancelPing = clock.after(PING_INTERVAL_MS, () => {
      deciding = setImmediate(() => {
        deciding = undefined;
        if (closing === undefined) ping();
      });
    });
  };
  schedulePing();

  // A settlement can hide a deletion in the same shell's archived count.
  let lastDeletion = 0;
  const unsubscribe = record.subscribe((event) => {
    if (event.kind === "task.deleted") lastDeletion = event.sequence;
    if (event.kind === "task.created") chatsFrom = undefined;
    peopleChanged(event);
    if (event.kind === "bot.purged") {
      purged(event.payload);
      tasksGone();
    }
    // A removal hides the bot's widgets until Undo. By the time it is purged they're already gone.
    if (
      event.kind.startsWith("widget.") ||
      (event.kind === "bot.settled" &&
        event.payload.entry !== undefined &&
        record.view((state) => state.hasWidgetsFor(String(event.payload.botId))))
    )
      widgetVersion = event.sequence;
    // A shell lists every chat, so one for each chat an import brings would take longer than
    // bringing them: they come with its counts, once a second.
    if (event.taskId !== null && isOfImport(event.commandId)) shellViews.clear();
    else if (inShell(event)) queueShell();
    if (
      event.kind === "turn.ended" ||
      (event.kind === "request.changed" && event.payload.status === "open")
    )
      for (const { rows, news } of connections) if (rows) news.add(event.taskId!);
    if (event.kind === "task.marked" && event.payload.unread === false)
      chatRead(event.taskId!, (event.payload.speaker ?? {}) as Writer);
    markUnread(event);
    notify(event);
    screens?.event(event);
    if (event.taskId === null) return;
    beforeEvent(event);
    const { taskId } = event;
    const settles = record.view((state) => state.team() && settlesAccounts(state, event));
    // One text for each view a connection has.
    const texts = new Map<string, string>();
    for (const connection of connections) {
      const last = connection.tasks.get(taskId);
      if (typeof last !== "number" || event.sequence <= last) continue;
      // Its cursor stays before the answer until the new words go out, so a drop loses neither.
      if (settles && !connection.settledPrompts && accountsClosed(connection)) {
        follow(connection, { t: "follow", stream: "task", taskId, after: last, own: true });
        continue;
      }
      connection.tasks.set(taskId, event.sequence);
      if (!sentTo(event, connection) || !isSent(event, connection)) continue;
      const viewer = eventViewer(event, connection);
      const { scopes = [], deviceId } = connection;
      // A card that only the owner may allow has an address or files only they are sent.
      const addressed = event.payload.ownerOnly === true && isOwners(scopes, deviceId);
      const closed = closesEvent(event, connection);
      const key = `${closed}:${addressed}:${connection.retries}:${connection.recovery}:${connection.quotes}:${connection.mail}:${connection.files}:${connection.progress}:${connection.mailFiles}:${connection.t3Code}:${connection.drafts}:${connection.briefOutcomes}:${JSON.stringify(viewer)}`;
      // A call's start, and a change of an app's own setting, say whether it is each person's own. A
      // moved bot's line, a page of a moved chat, and why a run didn't start go by who reads them,
      // which the key hasn't got.
      const change = event.payload.change as SettingChange | undefined;
      const own =
        event.kind === "call.started" ||
        event.kind === "import.messages" ||
        namesComputer(event.payload.line) ||
        failureFor(event.payload, false) !== event.payload ||
        (change !== undefined && isAppSettingKey(change.setting));
      let text = own ? undefined : texts.get(key);
      if (text === undefined) {
        text = JSON.stringify({
          t: "task.events",
          taskId,
          events: [eventFor(event, connection, viewer, closed)],
        });
        texts.set(key, text);
      }
      sendText(connection, text, undefined, taskId);
      // Nothing of a deleted task is sent after its deletion.
      if (event.kind === "task.deleted") unfollowTask(connection, event.taskId);
    }
    if (settles) queueClosed(taskId);
  });

  screens?.restore();
  const unsubscribeFiles = record.onFilesChanged(filesChanged);
  const unsubscribePrograms = programs?.subscribe(queueShell);
  const unsubscribeTunnel = tunnel?.subscribe(queueShell);
  const unsubscribeLan = lan?.subscribe(queueShell);
  const unsubscribeWork = ownWork?.subscribe(queueShell);
  const unsubscribeLinks = options.serviceLinks?.subscribe(queueShell);
  const unsubscribeMachines = machines?.subscribe(queueShell);
  const unsubscribeUpdates = updates?.subscribe(queueShell);
  const unsubscribeNear = near?.subscribe(queueShell);
  const unsubscribeCopied = options.copied?.subscribe(() => {
    queueShell();
    if ([...connections].some((connection) => connection.shell)) lookAround();
  });
  const unsubscribePerson = tools?.personAtMac?.subscribe(queueShell);
  const unsubscribeSession = tools?.macSession?.subscribe(queueShell);
  const unsubscribeChecking = tools?.checkingApps?.subscribe(queueShell);
  const unsubscribeLoading = loading?.subscribe(queueShell);
  const unsubscribeTrying = live?.onTrying((taskId, turnId, trying) => {
    for (const connection of connections)
      if (connection.tryingAgain && connection.tasks.has(taskId))
        send(connection, { t: "task.trying-again", taskId, turnId, trying });
  });

  const shutDown = async (): Promise<void> => {
    cancelSaves();
    unsubscribe();
    cancelPing();
    for (const cancel of drops.values()) cancel();
    drops.clear();
    if (deciding !== undefined) clearImmediate(deciding);
    screens?.close();
    notifier?.close();
    unsubscribeFiles();
    unsubscribePrograms?.();
    unsubscribeTunnel?.();
    unsubscribeLan?.();
    unsubscribeWork?.();
    unsubscribeLinks?.();
    unsubscribeMachines?.();
    unsubscribeUpdates?.();
    unsubscribeNear?.();
    unsubscribeCopied?.();
    unsubscribePerson?.();
    unsubscribeSession?.();
    unsubscribeChecking?.();
    unsubscribeLoading?.();
    unsubscribeTrying?.();
    devices.close();
    marks.requests.close();
    const stopped = new Promise<void>((resolve) => http.close(() => resolve()));
    http.closeAllConnections();
    keyWay.close();
    const open = [...connections].map(({ socket }) => socket);
    const cut = clock.after(CLOSE_GRACE_MS, () => {
      for (const socket of open) socket.terminate();
    });
    await Promise.all(
      open.map(
        (socket) =>
          new Promise<void>((resolve) => {
            if (socket.readyState === WebSocket.CLOSED) return resolve();
            socket.once("close", () => resolve());
            socket.close(1001);
          }),
      ),
    );
    cut();
    await stopped;
  };

  return {
    port: address.port,
    notifyPerson,
    holdRuns(on) {
      runsHeld = on;
      queueShell();
    },
    pairedDevices,
    help: {
      there: helpThere,
      ...(machines && { lookThere: (id: string) => machines.look(id) }),
      ...(options.lowOnSpace && { lowOnSpace: options.lowOnSpace }),
    },
    close: () => (closing ??= shutDown()),
    get lastError() {
      return lastError;
    },
    owner: {
      async call(kind, payload, signal, byAdministrator = false) {
        const copy = COPIED_OWNER_CALLS.has(kind) ? undefined : copyRefuses();
        // A code for this computer itself lets in the app that asks the person, over SSH.
        const isForHere = kind === "device.code.create" && payload.host === null;
        if (copy !== undefined && !isForHere) return { refused: copy };
        if (Object.hasOwn(deviceCallTable, kind)) {
          const door = byAdministrator ? {} : { door: true as const };
          return deviceCallTable[kind]!(payload, { deviceId: undefined, host: local, ...door });
        }
        const caller = Object.hasOwn(callers, kind) ? callers[kind] : undefined;
        return caller === undefined ? { refused: "unknown call" } : caller(payload, signal);
      },
      sharing: () => devices.sharing(),
      tunnel: () => tunnel?.shell(),
      tunnelHost: async () => tunnel?.freshHost(),
      lan: () => lan?.shell(true),
      codeWaits: () => devices.waits({ door: true }) && !nobodyLetsIn(),
      async codeInstead(byApp) {
        if (!devices.waits({ door: true }) || !nobodyLetsIn()) return undefined;
        const makesOne = (connection: Connection) =>
          connection.deviceId !== undefined &&
          !connection.refused &&
          devices.isHere(connection.deviceId) &&
          mayCall(connection, "device.code.create");
        if (byApp && [...connections].some(makesOne)) return "app";
        const { administratorCommand: command, markAdministrator: look } = options;
        const administrator = look && (await administratorNow(look));
        if (administrator === false) return "account";
        return command ?? (administrator === true ? "administrator" : "nobody");
      },
      noKey: () => noKeyOf(options.key)?.refused,
      markFromTerminal: (talk) =>
        void markFromTerminal(talk, marks, devices).catch((error: unknown) => {
          lastError = error;
        }),
    },
  };
}
