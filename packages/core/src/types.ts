// View models the interface renders. Gateway payloads are mapped into these in
// mapping.ts and runs.ts; nothing outside core needs to know the wire shapes.

import type { ChatServiceName } from "./chat-service.ts";
import type {
  BotTeam,
  BotTeamReceipt,
  ProposedBotTeam,
  TeamChat,
  TeamStopped,
} from "./bot-teams.ts";
import type { UpdateRoom } from "./desktop-updates.ts";
import type { ShownWidget } from "./widgets.ts";
import type { AppSummary } from "./apps.ts";
import type { ReplyQuote } from "./quotes.ts";
import type { HelpState } from "./diagnostics.ts";
import type { NewBotLine } from "./bot-requests.ts";
import type { OpenClawUpdate } from "./gateway-update.ts";
import type { OpenClawUpdateState } from "./openclaw-update.ts";
import type { DeviceRequestsState } from "./device-approval.ts";
import { initialAccountsState, type AccountsState, type CatalogModel } from "./accounts.ts";
import {
  initialRoutinesState,
  type MissedWhy,
  type RoutineSchedule,
  type RoutinesState,
} from "./routines.ts";
import type { ApprovalAction, ApprovalCard } from "./approvals.ts";
import type { InterSessionMessage, LinkedRun, McpToolIdentity } from "./cards.ts";
import type { TaskActivity } from "./runs.ts";
import type { SkillNote } from "./skill-notes.ts";
import type { StartTasks } from "./start-tasks.ts";
import type { ComputerUseUndo } from "./not-run.ts";
import type { SidebarState } from "./sidebar.ts";
import type { OpenQuestion } from "./open-questions.ts";
import type { TaskFast } from "./fast-mode.ts";
import { initialUsage, type UsageState } from "./usage.ts";
import type { BackgroundEngine, OtherComputer } from "./other-computer.ts";
import type { MachineResult, MachineState } from "./ssh-machines.ts";
import type { LanState, PhoneJoined, TunnelState } from "./phone-wifi.ts";
import type { AlreadyNotice, JoinedNotice, MarkedNotice } from "./paired-devices.ts";
import type { EngineWork } from "./move-bots.ts";
import type { ComputerAsks } from "./computer-asks.ts";
import type { Joining, JoinWait } from "./joining.ts";

export type ConnectionStatus =
  /** No gateway configured yet. */
  | "idle"
  | "connecting"
  /** The gateway knows this device but an operator has not approved it yet. */
  | "pairing"
  | "connected"
  /** Was connected, lost the socket, and is retrying with backoff. */
  | "reconnecting"
  /** Stopped retrying; needs the user to act. */
  | "error"
  /** The user disconnected; the gateway and the pairing are kept until they reconnect. */
  | "disconnected";

export type PairingRequest = {
  requestId: string;
  deviceId: string;
  message: string;
  /** What the person approving runs. The host chooses it, because it knows which gateway this is. */
  approveCommand: string;
  /** Where and by whom the command is run, when that is not obvious. */
  approveNote: string | null;
  requestedScopes: string[];
  /** This device's pairing code (`pairCode`), shown while it waits; null without its key. */
  code?: string | null;
};

export type ConnectionError = {
  code: string;
  message: string;
  hint: string | null;
  /** For `PROTOCOL_MISMATCH`: the protocol the gateway speaks, and the one this client speaks. */
  protocol?: { gateway: number | null; client: number };
  /** For `DEVICE_SESSION_ENDED`: the person this device is was removed there. */
  removed?: boolean;
};

export type ConnectionState = {
  status: ConnectionStatus;
  gatewayUrl: string | null;
  /**
   * The gateway's own identity (`gateway.identity.get` `deviceId`), stable
   * across addresses and restarts. Null until it is read, or when the gateway
   * does not give it.
   */
  gatewayId: string | null;
  /**
   * The name the person gave this address on this device (`gateway-names.ts`),
   * or null. Local only: never sent to the gateway.
   */
  gatewayName: string | null;
  /**
   * The host's target: raised whenever the host is pointed at a gateway anew (a Connect, a
   * Disconnect, a switch of saved gateway, a new pairing), kept across a reconnect to the same
   * one. With `gatewayId` it is what a screen read is stamped with (`GatewayStamp`).
   */
  target: number;
  serverVersion: string | null;
  /**
   * A newer OpenClaw, when the gateway's own update check reports one
   * (`hello-ok` `snapshot.updateAvailable`, the `update.available` event).
   */
  openclawUpdate: OpenClawUpdate | null;
  protocol: number | null;
  /**
   * Scopes this connection holds: what the engine's welcome granted of `read`, `operate`, `manage`
   * and `owner` (`packages/engine/src/wire/scopes.ts`), or a gateway's `hello-ok.auth.scopes`.
   */
  scopes: string[];
  /**
   * The gateway's: scopes this client asks for on every connect, never more than it means to
   * hold. An engine client asks for none.
   */
  gatewayRequestedScopes: string[];
  /**
   * True while the connection holds `operate`, so sending and stopping work. On a gateway it is
   * `operator.write`.
   */
  canOperate: boolean;
  replyQuotes?: boolean;
  /** A quote's place may count the tags its reply shows (its welcome's `quoteTags`). */
  quoteTags?: boolean;
  /** An away sign-in can be stopped by the attempt its starter named. */
  signInAttempts?: boolean;
  /** The engine's `device.push.set` takes `offKinds` (its welcome's `pushKinds`). */
  pushKinds?: boolean;
  pushOffUntil?: boolean;
  /** And `botCode`, a code for the bot in a notification (its welcome's `pushBotCode`). */
  pushBotCode?: boolean;
  pushWidgets?: boolean;
  pushActivities?: boolean;
  /**
   * The engine keeps a deleted routine to put back (its welcome's `routineRestore`): Delete goes at
   * once with Undo. False on a gateway and on an engine from before: Delete asks first.
   */
  routineRestore?: boolean;
  /** The engine can send a message again at its plan's reset (its welcome's `sendsAtReset`). */
  sendsAtReset?: boolean;
  /** Try again takes along all the person said into a run (its welcome's `sendsRunAgain`). */
  sendsRunAgain?: boolean;
  /** The engine proves creates by receipt and guards edits and removals against later changes. */
  routineGuards?: boolean;
  /**
   * The engine keeps the files a routine's runs are given (its welcome's `routineFiles`). False on an
   * engine from before, which would ignore them: none is offered or sent there.
   */
  routineFiles?: boolean;
  /** The engine can schedule a message in a bot team's own chat (its welcome's `teamRoutines`). */
  teamRoutines?: boolean;
  routineSkip?: boolean;
  /** A bot here can find out why another can't answer (its welcome's `checksBots`). */
  checksBots?: boolean;
  /**
   * The engine lets this device see and change Google accounts (its welcome's `connections`). False
   * once it said hello without that; absent before.
   */
  googleAccounts?: boolean;
  /** Refresh saved chats through this event after an answer changed (`wordsRemoved`). */
  wordsRemoved?: number;
  /** This device can have codes made that a phone can use (its welcome's `phoneCodes`). */
  phoneCodes?: boolean;
  /** This engine lets paired managers use its Mac. Reset on every welcome. */
  macComputer?: boolean;
  /** A paired manager can grant bot access without a viewer. */
  macAccessOnly?: boolean;
  /** The engine says which tasks have a yes of their own to its Mac, and can end one's. */
  macTaskAccess?: boolean;
  /** A read-only virtual display, available to a paired manager. */
  virtualScreen?: boolean;
  /**
   * The engine takes calls (its welcome's `calls`): one can be started and said in. False on a
   * gateway, on an engine from before calls and on one with calls off. No screen offers one there.
   */
  calls?: boolean;
  /**
   * The engine keeps brief routines and the briefs they publish (its welcome's `briefs`): a brief
   * routine can be made and edited. False on a gateway and on an engine from before briefs, which
   * is sent nothing of one.
   */
  briefs?: boolean;
  /**
   * The engine's brief routines can name the chat their runs go to and honour `deliver.phone`, and
   * a brief can be written with no routine behind it (its welcome's `briefRoutines`). False on a
   * gateway and on an engine from before, which is sent no chat for a brief routine and ignores a
   * brief's phone setting: nothing may rely on turning the phone off there.
   */
  briefRoutines?: boolean;
  /**
   * The engine writes a proposed brief's receipt with the press on its card, or refuses the press
   * (its welcome's `proposalReceipts`). False on an engine from before, which would make the routine
   * and leave the card without one: the card offers no press there.
   */
  proposalReceipts?: boolean;
  /**
   * What the engine offers its owner on this computer (its welcome's `google`), even with no
   * account: the groups a new Google sign-in may ask for, none when sign-in is off, and whether a
   * saved account can be disconnected. A bot can be set to ask before sending only when `groups`
   * has `mail`. Absent for anyone else and on an engine from before.
   */
  google?: GoogleOffer;
  /**
   * The engine lists bots' tries on an account that isn't connected to its owner (its welcome's
   * `unknownAccounts`). False on an engine from before, which is never asked for them.
   */
  unknownAccounts?: boolean;
  /**
   * The engine gives a bot the id of the page a person's message replies to, and keeps which page a
   * new one revises (its welcome's `pageRevisions`). False on an engine from before, where edits
   * marked on a page would come back as a separate page: marking isn't offered there.
   */
  pageRevisions?: boolean;
  /**
   * The engine takes what was added to or taken off a bot's list alone (its welcome's `botEdits`).
   * False on an engine from before, which is sent the whole list.
   */
  botEdits?: boolean;
  /** A bot imported from a file can receive its files by creation receipt. */
  importFileTarget?: boolean;
  /** A file given to a bot keeps its name in any language. False on an engine from before. */
  givenNames?: boolean;
  /**
   * What bots can be made to ask about before each use (its welcome's `askFirst`): its own `tools`,
   * by name, and on each agent program its own (`own`), connected ones (`connected`), running
   * commands (`shell`) and going online (`web`). Absent from an engine that can't.
   */
  askFirst?: { tools: string[]; on: Record<string, string[]> };
  /** The engine keeps apps (its welcome's `apps`). False on an engine from before. */
  apps?: boolean;
  /** Deleting a bot keeps its saved apps on this engine. */
  appsStay?: boolean;
  /** A deleted bot whose folder was kept can be put back in Settings on this engine. */
  putsBack?: boolean;
  widgets?: boolean;
  /** Saved pages compare edits with the values they started from. */
  pageEdits?: boolean;
  engineStartId?: string;
  /** The engine keeps bot teams (its welcome's `botTeams`). False on an engine from before. */
  botTeams?: boolean;
  /**
   * The engine takes the proposal a bot team was saved from, and writes its receipt with the save
   * (its welcome's `botTeams.proposals`). False on an engine from before, which would make the team
   * and leave the card without one: the card offers no Review there.
   */
  botTeamProposals?: boolean;
  /**
   * A bot team's bots can all read its chat, and the app can read what each said and asked there
   * (its welcome's `botTeams.open`). False on an engine from before: the choice isn't offered.
   */
  botTeamOpen?: boolean;
  /** A helper can be paused in just one team. */
  botTeamPause?: boolean;
  /**
   * A message can be sent to wait for the running turn even when that turn would take it (its
   * welcome's `queueSends`). False on an engine from before, which steers such a message.
   */
  queueSends?: boolean;
  /**
   * The engine can hold a message sent again to the plan and computer its failed run had (its
   * welcome's `sendsAsRun`). False on an engine from before, which runs it wherever the bot is now.
   */
  sendsAsRun?: boolean;
  /** Duplicate and Export can name the original bot even after its id is reused. */
  copySource?: boolean;
  /** The engine checks the destination named by a retry before accepting it and at turn start. */
  retryTargets?: boolean;
  /** This engine accepts protected skill questions from this viewer. */
  skillSamples?: boolean;
  /**
   * A message that waits for a run goes on what its bot ran on as it was sent, or asks (its
   * welcome's `waitsAsSent`). False on an engine from before, which runs it on whatever the bot has
   * by then: nothing is promised of it there.
   */
  waitsAsSent?: boolean;
  /**
   * The engine sends a person's message straight to another bot (its welcome's `handTo`), to a
   * connection that may operate. False on a gateway and on an engine from before: "@" only names a
   * bot in the message.
   */
  handTo?: boolean;
  branchTask?: boolean;
  /**
   * The engine keeps skills bots share and lets this connection read them (its welcome's
   * `library`). False on an engine from before, where Settings has no Skills page.
   */
  library?: boolean;
  /**
   * There a bot's own skill can step aside for the shared one, what a bot changed can be read and
   * shared, and both can be undone (its welcome's `libraryOwn`). False on an engine from before.
   */
  libraryOwn?: boolean;
  /**
   * True while the connection holds `operate`, so questions can be answered. On a gateway it is
   * `operator.questions`.
   */
  canAnswer: boolean;
  /**
   * True while the connection holds `operate`, so approvals can be resolved. On a gateway it is
   * `operator.approvals`, which seeing them needs too.
   */
  canApprove: boolean;
  /**
   * True while the connection holds `manage`, so bots and accounts can be changed. On a gateway it
   * is `operator.admin`.
   */
  canManage: boolean;
  deviceId: string | null;
  /** Engine device id that keeps local drafts and app data separate by pairing, even offline. */
  pairingId?: string;
  pairing: PairingRequest | null;
  error: ConnectionError | null;
  /** Epoch ms of the next reconnect attempt, when one is scheduled. */
  retryAt: number | null;
  /** Epoch ms of the latest hello: what was loaded before it is not yet in sync. */
  connectedAt: number | null;
  /** The target and hello counters start over when the host replaces its engine client. */
  clientId?: string;
  /** Hellos this client has had. 0 before the first. */
  hello: number;
  /**
   * How many times the engine told this device of a mark: how its own request ended, or another
   * device marked. Its own mark is read again at each (`ownMark`). Absent before the first.
   */
  marksTold?: number;
  /**
   * The gateway said it is restarting (its `shutdown` event with `restartExpectedMs`):
   * "restarting" until the next hello, "late" once `RESTART_WAIT_MS` has passed without one.
   */
  restart: "restarting" | "late" | null;
  /** True once this device holds a device token for the current gateway. */
  paired: boolean;
  /**
   * The ceilings a message and its files must fit, from the latest `hello-ok.policy`: each
   * image within the smaller of 6 MiB and the gateway's image ceiling, each other file within
   * the smaller of 20 MiB and its file ceiling, the encoded request within `maxPayload`. Null
   * before the first hello.
   */
  sendLimits: SendLimits | null;
  /** The connection is to Clawtrate's own engine rather than a gateway. Present and true only then. */
  engine?: true;
  /** The host started this engine from its own build. A separately installed service has no mark. */
  bundledEngine?: true;
  /**
   * That engine ended and a full disk keeps it closed. Its host looks again every few minutes, and
   * at once for a Try again.
   */
  diskFull?: true;
  /**
   * On the engine, the computer its bots run on, as the app says it: "this Mac" or "this PC" to
   * the engine's owner there, the computer's name to a paired app or to an owner's on another
   * device (the iPhone), "this computer" when not told. The desktop app on this Mac's background
   * engine is paired, and says "this Mac" too, or the person's own name for it.
   */
  computer?: string;
  /** The desktop app on its engine: the other computer it remembers, when there is one. */
  otherComputer?: OtherComputer;
  /** The desktop app on its engine: the machine reached over SSH it keeps, and its latest run. */
  machine?: MachineState;
  /**
   * The desktop app on another machine's engine, while it isn't connected: when this wait for it
   * began (it was chosen, the app started on it, or its connection dropped) and how many tries
   * failed since. A new wait starts on each; absent once it is connected.
   */
  wait?: MachineWait;
  /**
   * The desktop app on another machine's engine, while the window shows the copy it kept of that
   * machine's last view: when the engine last confirmed it, the tasks whose chat shown is that copy,
   * and the address its drafts are kept under. Absent once everything shown is live.
   */
  saved?: SavedMark;
  /** On the engine, to its owner: the engine on the local network; absent where it can't listen. */
  lan?: LanState;
  /**
   * On the engine: whether Tailscale serves it, and whether it could. Absent from one that can't.
   * To its owner, there from the engine's first look on, with the rest of `TunnelState`; to anyone
   * else, only once the engine has looked.
   */
  tunnel?: TunnelState;
  /** On the engine: its owner marked this device as theirs. Never on their own app (`scopes`). */
  ownersDevice?: true;
  /**
   * On the engine, to a device that isn't marked as its owner's: what could be linked from here once
   * it is. Never with `serviceLinks`.
   */
  servicesOnceMarked?: readonly ChatServiceName[];
  /** For viewers who can save answers: the last task deletion sequence since startup, or zero. */
  savedAnswers?: number;
  /** `Bot.filesRev` for the person's profile, for whoever may see it. */
  profileRev?: number;
  /** On an engine with a team: this person's role may not change the turn limit. */
  cantSetTurnLimit?: true;
  /** The engine will compare the new reply limit with the number the device reviewed. */
  checksTurnLimit?: true;
  /**
   * On an engine with a team: its computer is an Owner's to run, with its subscriptions, programs,
   * updates, codes, devices and other computers, and this person is none.
   */
  cantRunComputer?: true;
  /** On an engine with a team: this isn't the original owner's, who alone does some things there. */
  ownersAlone?: true;
  /**
   * On an engine with a team, while this device isn't marked as anyone's: it reads and stops runs, and
   * changes nothing else. `canManage` is false with it.
   */
  onlyReads?: true;
  /** An older engine counts a chat held out of sight as read. The window marks new replies there. */
  needsUnreadMark?: true;
  /** On the engine, to its owner: the latest phone or app that joined with a code. */
  joined?: PhoneJoined;
  /** On the engine, this device's wait for a yes after it gave its code, and how it ended. */
  join?: JoinWait;
  /** The desktop app on a Mac: the engine that runs in the background there, when there is one. */
  backgroundEngine?: BackgroundEngine;
};

/** A wait for another machine's engine (`ConnectionState.wait`). */
export type MachineWait = {
  since: number;
  failed: number;
  /** Try now could not start a fresh connection (saved details gone, or refused for good). */
  stopped?: true;
  /**
   * The host stopped trying by itself: after `GIVE_UP_MS` of failed tries, from when it tries only
   * quietly (`QUIET_RETRY_MS`), or at once on a failure that trying again can't fix. Try now starts
   * a new wait.
   */
  gaveUp?: WaitGaveUp;
};

/** What an engine showed in place of the key this app knows it by: another one, or none. */
export type KeyFound = "other" | "none";

/**
 * On a computer reached on the local network that didn't answer: macOS seems to hold this app back
 * from that network. It does until the person allows it, and says so to nobody but them.
 */
export type HeldBack = { heldBack?: true };

/**
 * Why the host stopped trying another machine: it didn't answer (`unreachable`), or, over SSH, the
 * host isn't among the known ones any more, its key can't be checked or isn't the one known
 * (`other-key`, with what `ssh` found), or it refused the sign-in; or its engine didn't show the key this app knows it by (`key`), so nothing was
 * said to it. That one is still tried quietly, as one that didn't answer.
 */
export type WaitGaveUp =
  | { why: "key"; found: KeyFound }
  | ({ why: "unreachable" } & HeldBack)
  | { why: "host-unknown" }
  | { why: "key-not-kept" }
  | { why: "other-key"; result: MachineResult }
  | { why: "sign-in-failed"; passphrase?: true };

/**
 * How long the host keeps trying an engine whose tries fail before it gives up and says it can't
 * reach it: past a short drop, which comes back by itself. A clock alone never does on another
 * machine: it gives up only on a failed try past this.
 */
export const GIVE_UP_MS = 5 * 60_000;

/**
 * Once it gave up on a machine that didn't answer, how often the host still tries it, quietly:
 * the card stays until a try gets in, and then goes by itself.
 */
export const QUIET_RETRY_MS = 30_000;

/** A kept view of another machine's engine, shown until its live one (`ConnectionState.saved`). */
export type SavedMark = {
  at: number;
  tasks: string[];
  url: string | null;
  /** The engine the view was kept of: the owner of what it shows, drafts included. */
  engineId?: string | null;
  /** The tasks the kept view listed, by key: the ones whose old drafts it can prove are this engine's. */
  covers?: string[];
  /** In the kept chat, where the reader was: the message at the reading line and its offset. */
  place?: ReadingPlace;
};

/** A reader's place in a chat: the message at the reading line, its top `offset` px from it. */
export type ReadingPlace = { item: string; offset: number };

/**
 * Where a screen's values were read: the gateway's identity and the host's target then. A write
 * that must reach that same gateway carries it back, and the host sends nothing unless both
 * still hold.
 */
export type GatewayStamp = { gatewayId: string | null; target: number };

/** Whether two stamps name the same gateway on the same target: an unknown identity never does. */
export const sameStamp = (a: GatewayStamp | null | undefined, b: GatewayStamp | null | undefined) =>
  a != null &&
  b != null &&
  a.gatewayId !== null &&
  a.gatewayId === b.gatewayId &&
  a.target === b.target;

/**
 * Where a list the screen draws was read: its stamp, and the connection (its hello) it was read
 * on. A row's write carries it, so a row read before a reconnect never takes the identity of the
 * gateway that answers it.
 */
export type ReadStamp = GatewayStamp & { connectedAt: number | null };
/** A phone code's connection (F-506): its gateway, target and hello count (`hello`). */
export type PhoneStamp = GatewayStamp & { hello: number };
/**
 * The connection a window asked a read on, as it drew it: its engine, target and hello count. A
 * read whose stamp is no longer the client's connection is refused, before it goes and after each
 * wait, so nothing a window asked of one engine, or of one connection, reaches another.
 */
export type HelloStamp = GatewayStamp & { hello: number };
export const helloStamp = ({ gatewayId, target, hello }: HelloStamp): HelloStamp => ({
  gatewayId,
  target,
  hello,
});

export const sameHello = (a: HelloStamp, b: HelloStamp) => sameStamp(a, b) && a.hello === b.hello;

export type ImportStamp = HelloStamp & { clientId: string };

/**
 * Why a write that had already sent part of itself stopped: the connection changed before its
 * outcome was read back, so what the gateway did is not known (a bot's Rename, a setting, a task).
 */
export const CONNECTION_CHANGED_AFTER_SEND =
  "The connection changed before Clawtrate could confirm the change. Look again, then try again.";

/** The stamp of what is read on the connection as it is now. */
export const gatewayStamp = (
  connection: Pick<ConnectionState, "gatewayId" | "target">,
): GatewayStamp => ({ gatewayId: connection.gatewayId, target: connection.target });

/** What one message may carry (`ConnectionState.sendLimits`). Sizes in bytes. */
export type SendLimits = {
  /** Each image's decoded size. */
  imageBytes: number;
  /** Each other file's decoded size. */
  fileBytes: number;
  /** The whole `chat.send` frame, its files base64-encoded. */
  payloadBytes: number;
  /** Files in one message. */
  files: number;
};

export type ReadScope = { kind: "read_file"; path: string } | { kind: "read_folder"; path: string };

/**
 * One action a bot does without asking, from an approval the person answered "Always allow": a
 * command by its exact text, a change of one file by its exact path, or a tool by its exact name.
 * It counts only where it was given: `on` is that computer (`WorkMachine.id`), left out for the
 * engine's own.
 */
export type AllowedAction = (
  | ReadScope
  | { kind: "command"; command: string }
  | { kind: "file_change"; path: string }
  | { kind: "tool"; tool: string }
) & { on?: string };

/** The other bots a bot takes no new task from, as the engine keeps it: `all`, or their ids. */
export type BotClosedTo = "all" | readonly string[];

/**
 * A subscription that turns of a bot's tasks began on (`GatewayAccount.subscription`), and those
 * tasks (`Task.key`): they finish there though the bot has moved since. A bot can have several, each
 * once. `removed`: that one is gone, and was this agent's, by this name.
 */
export type JobsOn = { id: string; removed?: { agent: string; name: string }; tasks: string[] };

/** A settled task that keeps its own yes to the engine's Mac: what tells it from another. */
export type SettledMacTask = { key: string; title: string; createdAt: number };

export type Bot = {
  /** Where its folder should be on the engine's machine, as shown, only while it is missing. */
  missingFolder?: string;
  id: string;
  name: string;
  emoji: string | null;
  /** A data: or https: URL, safe to render directly. */
  avatarUrl: string | null;
  theme: string | null;
  model: string | null;
  isDefault: boolean;
  /**
   * The gateway names no owner (`agents.list` `selectionRequired`): `isDefault` marks only its
   * first bot, which is the person's like any other, not the gateway's own (F-562).
   */
  ownerless?: boolean;
  /**
   * When the gateway made the bot (`agents.list` `createdAt`), absent where it keeps no record: a
   * bot remade under the same id has another.
   */
  createdAt?: number;
  /** The creation event, distinct even when two bots were made in the same clock tick. */
  botSequence?: number;
  /** On the engine, the id of the bot's last rename while it can be undone (`bot.rename.undo`). */
  renameId?: string;
  /** On the engine, whether the bot asks before it changes anything ("ask") or never ("full"). */
  permissions?: "full" | "ask";
  /** On the engine, how many of its routines are on; absent for none. */
  routinesOn?: number;
  /** On the engine, the other bots that may not message it; absent when every bot may. */
  closedTo?: BotClosedTo;
  canUseMac?: boolean;
  /**
   * Beside `canUseMac`, what the bot may do on that Mac: look at it, click and type (`control`), or
   * only look (`view`). Absent from an engine that has no such choice, which is then not offered.
   */
  macLevel?: MacLevel;
  /** On the engine, whether the person's profile goes into the bot's turns. */
  usesProfile?: boolean;
  /** On the engine, goes up each time its agent reports a new list of skills and commands. */
  commandsRev?: number;
  /**
   * On the engine, goes up each time the bot's job or instructions change, by the bot, a person or an
   * Undo: what shows them reads them again.
   */
  instructionsRev?: number;
  /**
   * On the engine, another number once its memory, its skills or the files it was given changed, by
   * the bot or on any device: an open page of them reads again. Absent until then.
   */
  filesRev?: number;
  /**
   * On the engine, what it stops the bot from doing: tools denied by pattern and the only files it
   * may change, with whether its agent's program holds each one now ("enforced", "bypassable" while
   * the shell is allowed, or "not-enforced", when its turns don't run).
   */
  rules?: {
    deny: string[];
    writeOnly?: string[];
    status: { deny: Record<string, string>; writeOnly?: string };
  };
  /**
   * On the engine, the tools the bot asks about before each use, by pattern (`mcp__mail__send`,
   * `shell`, `web`), beside its rules, which win.
   */
  askFirst?: string[];
  /**
   * With `askFirst`, how well asking before each of them holds, in the words of `rules.status`, and
   * "unknown" while the engine can't tell yet. Absent from an engine that doesn't say.
   */
  askStatus?: Record<string, string>;
  /**
   * What can go on that list now: the engine's own tools (`ConnectionState.askFirst`) but those
   * `without` names, and whether its connected ones, running commands and going online can, or
   * could once its agent's program ("needs-update") or Clawtrate on the computer it works on
   * ("needs-update-there") is updated. `shellAndWeb`: commands and going online can't until
   * Clawtrate is updated there, though connected ones can.
   * Absent for a viewer that can't change it, and from an engine that doesn't say.
   */
  canAsk?: {
    without?: string[];
    connected: boolean | "needs-update" | "needs-update-there";
    shellAndWeb?: "needs-update-there";
  };
  /**
   * Only bots on some models can use a Google account. On the engine, in its words: why the bot can't
   * be given a model or a subscription marked `noGoogle` (`choice`, or for an agent closed as a whole
   * its line in `agents`), and why its access can't be turned on with the model it has (`access`).
   * Absent for a bot neither is about.
   */
  google?: { choice?: string; agents?: Record<string, string>; access?: string };
  /**
   * On the engine, what it works without while it asks before changes, in its words; absent where
   * nothing is left out for that.
   */
  asksWithout?: string;
  /** On the engine, what the bot does without asking, as the person answered "Always allow". */
  allowed?: AllowedAction[];
  /**
   * When each of `allowed` was allowed, in its order; null where the engine's record can't say.
   * Absent from an engine that keeps no times.
   */
  allowedAt?: (number | null)[];
  /**
   * The agent programs (`claude`) that may keep things a person always allowed this bot
   * in an older app, which `allowed` doesn't list. Absent for none, and from an older engine.
   */
  keptAlways?: string[];
  /**
   * On the engine, the tools its agent's program last said a session has, by the program's names
   * (`Bash`, `mcp__mail__send`, `mcp__<server>`): what its rules can name. Absent before any did.
   */
  tools?: string[];
  /**
   * On the engine, how many runs it may have in a day, null for no limit; absent from an engine
   * that can't hold one.
   */
  runsADay?: number | null;
  /**
   * On the engine, how many tokens it may use in a week, null for no limit; absent from an engine
   * that has none to set. `readBotWeek` says what it has used, and whether the limit still holds.
   */
  weekLimit?: WeekLimit | null;
  /** On the engine, when its last counted run ended: `readBotWeek` has more to say from then on. */
  usedAt?: number;
  /** On the engine, where its running tasks run; absent while none runs on the engine's computer. */
  jobsOn?: JobsOn[];
  /**
   * On the engine, how many of its chats have a model or an effort of their own (`effort`: one of
   * them an effort alone), which a move to another agent puts back to the bot's; absent when none,
   * and from an engine that leaves them.
   */
  ownModels?: { chats: number; effort?: true };
  /** On the engine, how many archived tasks this bot has; absent when none or unknown. */
  archivedTasks?: number;
  /**
   * On the engine, its archived tasks whose own yes to the Mac still stands, the last archived
   * first; absent when none, and to a device that may not change that.
   */
  settledMac?: SettledMacTask[];
  /**
   * On the engine, the machine it works on, by `WorkMachine.id`; absent for one that works on the
   * engine's own computer.
   */
  worksOn?: string;
  /**
   * On the engine, back from a machine with no subscription chosen on the engine's computer: it
   * starts nothing until one is. Present and true only then.
   */
  needsSubscription?: true;
  /** On the engine, a model must be chosen for this subscription before the bot can run. */
  needsModel?: true;
  /** On the engine, its move here from another computer hasn't ended. Present and true only then. */
  arriving?: true;
  /** On the engine, with a team, to a Member: it takes no message of theirs. */
  cantChat?: true;
  /** Beside it, where the bot runs for nobody yet: why, and whom to ask, in the engine's words. */
  cantChatWhy?: string;
  /** On the engine, with a team, to a Member: they can't start a new main chat with it. */
  cantStartMain?: true;
  /** Paths of fields cut to their bound (an avatar too large to keep is dropped). */
  cut?: string[];
};

/** The fewest and the most tokens a bot's weekly limit takes, as the engine has them. */
export const WEEK_TOKENS_MIN = 1000;
export const WEEK_TOKENS_MAX = 1_000_000_000_000;

/** A bot's weekly limit, as the engine keeps it. */
export type WeekLimit = {
  tokens: number;
  /** At the limit, new work is refused; false: only its chat is told. */
  pause: boolean;
  /** For one week only: when that week ends, in the engine's time. Absent: every week. */
  until?: number;
  /** False when its agent's program doesn't say what a run used: nothing is counted or refused. */
  held: boolean;
};

/** What a person sets as a bot's weekly limit; `once`: for this week only. */
export type WeekLimitAsked = { tokens: number; pause: boolean; once: boolean };

/** A bot's week, from Monday at midnight on the engine's computer, as the engine counts it now. */
export type BotWeek = {
  /** As it holds now: null for none, and past a one-week limit's end. */
  limit: WeekLimit | null;
  /** Tokens counted for its runs that ended this week. */
  used: number;
  /** Whether `used` is at or past the limit. */
  reached: boolean;
  /** Its runs that ended this week and said what they used, and those that said nothing. */
  counted: number;
  unreported: number;
  /** Runs that said only part of what they used. With one of these two, `used` is "at least". */
  partly: number;
  /** Its runs going now, counted as each ends. */
  going: number;
  /** When this week started and the next starts. */
  from: number;
  resetsAt: number;
  /** When counting began, when that is after `from`. */
  countedFrom: number | null;
  /** Whether its agent's program says what a run used: a limit holds only when it does. */
  reports: boolean;
};

/** What new work refused at a bot's weekly limit says beside its words. */
export type WeekLimitRefused = {
  botId: string;
  botName: string;
  tokens: number;
  /** When its next week starts. */
  resetsAt: number;
  /** Whether this person may change the limit, and send this once anyway. */
  mayChange: boolean;
};

/** A bot's runs today, as the engine counts them. */
export type BotRuns = {
  /** Its limit; null for none. */
  runsADay: number | null;
  used: number;
  /** When its next day starts, by the engine's own clock and time zone. */
  resetsAt: number;
};

export type TaskStatus =
  | "running"
  | "done"
  | "failed"
  | "idle"
  /**
   * The next three come from run events (a pending approval or question, an
   * unreachable machine, a failed step in a finished run) that a read-only
   * connection does not receive yet; the mapping never produces them today.
   */
  | "waiting"
  | "blocked"
  | "done-with-failures"
  /** The latest run was stopped (`interrupted` or `killed`). */
  | "stopped"
  /** A run waits its turn on the gateway (`queued`) and nothing runs yet. */
  | "queued";

/** What a bot may do on the Mac its engine runs on (`Bot.macLevel`). */
export type MacLevel = "control" | "view";

/** What an approval asks to do, as the task list carries it: each part cut, many files as none. */
export type TaskAskingAction = {
  kind: "command" | "file_change" | "tool" | "access";
  computer?: "consent" | "accessibility" | "recording";
  /** With `consent`: allowing lets the bot look at the Mac and nothing more. */
  macLevel?: "view";
  /** The bot asks for control of the Mac it may only look at (`ApprovalAction.macControl`). */
  macControl?: "asked" | "given";
  /** The bot waits for a Mac it couldn't start using (`ApprovalAction.macBlocked`). */
  macBlocked?: NonNullable<ApprovalAction["macBlocked"]>;
  command?: string;
  paths?: string[];
  tool?: string;
  /** The server when the agent supplies it separately from the tool. */
  server?: string;
  /** With `tool`: the one place it reads or searches (`ApprovalAction.place`). */
  place?: Omit<NonNullable<ApprovalAction["place"]>, "asGiven">;
};

/** The request a waiting task waits on: a question or an approval, its words, and when it came. */
export type TaskAsking = {
  /** The request's id as its card in the task's transcript is named: a request's own id is only its turn's. */
  requestId: string;
  kind: "approval" | "question";
  prompt: string;
  createdAt: number;
  action?: TaskAskingAction;
  /** Only the engine's owner may allow it (`ApprovalCard.ownerOnly`). */
  ownerOnly?: true;
  /** Only the engine's owner may allow it, on any device of theirs (`ApprovalCard.byOwner`). */
  byOwner?: true;
  /** The bot asks to change this setting of Clawtrate's own (`ApprovalCard.setting`). */
  setting?: string;
  /** Its run is still going, held by the answer; absent once that run has ended. */
  live?: true;
  /** Only the running bot that asked this question can take the answer. */
  endsWithRun?: true;
  /** The bot asks to turn its own Ask before changes off (`ApprovalCard.stopAsking`). */
  stopAsking?: true;
  /** A question's `prompt` is its words: the engine has read its Markdown. */
  inWords?: true;
  /** What a command changes or only reads (`commandTitle`), read from all of it. */
  title?: string;
};

export type Task = {
  key: string;
  botId: string;
  sessionId: string | null;
  title: string;
  preview: string | null;
  /** The missed run described by this preview, when its message carried the fields. */
  missedRun?: MissedRun;
  updatedAt: number | null;
  /** When the person last interacted with this session, if the gateway reported it. */
  lastInteractionAt?: number;
  /** When the gateway says the run named by the session's status began. */
  runStartedAt?: number;
  /** On the engine, the turn that runs, also while it waits on someone. */
  running?: { turnId: string; startedAt: number };
  status: TaskStatus;
  unread: boolean;
  /**
   * Context use after the latest run: tokens used out of the model's context
   * window. Absent when the gateway does not report both.
   */
  context?: TaskContext;
  /**
   * The bot's main session (`isMain`, or its `agent:<bot>:main` key): the gateway
   * refuses to archive or delete it ("Cannot archive an agent's main session.").
   */
  isMain?: boolean;
  /** Pinned on the gateway (`sessions.patch` `pinned`); pinned tasks come first under their bot. */
  pinned?: boolean;
  /** What the task waits on while `status` is `waiting`, and since when. */
  waitingFor?: "approval" | "question";
  waitingSince?: number;
  /**
   * On the engine, while it waits: the request it waits on, as the engine's task list carries it,
   * so the list of what needs the person shows it without opening the task. Gone on every app once
   * the request is answered or closed.
   */
  asking?: TaskAsking;
  /**
   * On the engine, while it waits, runs or is queued: the id of every request of it still open,
   * each as `asking.requestId` names one. Absent at any other time, and from an engine that
   * doesn't list them all: then a request it doesn't name may still be open.
   */
  openRequests?: string[];
  /** One of the running turn's questions needs a hidden answer, which ends with the run. */
  liveHiddenQuestion?: true;
  /** The running turn needs approval, even when a question came first. */
  liveApproval?: true;
  /**
   * On the engine, only for the person who linked the bot in Slack or Discord: what waits for them
   * there, or is going out for them, oldest first (#4187). Whatever the task's status is.
   */
  serviceWaits?: TaskServiceWait[];
  /**
   * The gateway's explicit unread marker (`markedUnreadAt`), or null when it has
   * none: a read made on opening names it, so it never clears a newer "Mark as unread".
   */
  unreadMarker?: number | null;
  /** The last event this viewer saw for the task, before sending its read. */
  readThrough?: number;
  /** The first answer still offering editable examples. */
  suggestionsAfter?: string;
  /** The last reply can grow without changing the time it was first shown. */
  replyInProgress?: true;
  /**
   * The reasoning effort the task asks for (`thinkingLevel` on its session
   * row), as the gateway names it. Absent when the task records none.
   */
  effort?: string;
  /** The session model override, as distinct from the last run's model. */
  modelOverride?: string;
  /** The model the gateway lists for a chat that inherits its model. */
  inheritedModel?: string;
  /** Its speed as its session row reports it (`fast-mode.ts`); absent when the row doesn't. */
  fast?: TaskFast;
  /**
   * Another tool opened this session, not the person (`origins.ts`): an API client, a scheduled
   * run, a plugin. Present and true only then; such a task is listed only with
   * `showOtherToolSessions`, or while it waits for the person.
   */
  otherTool?: true;
  /**
   * The external channel the chat came in through (`discord`, `telegram`, …), as the
   * gateway names it; absent for Clawtrate's own tasks and a bot's main task (`channels.ts`).
   */
  channel?: string;
  /**
   * A bot started this task with the gateway's `sessions_spawn` (`createdVia: "spawn"`): the task
   * it was started from (`spawnedBy`) and that task's bot. Absent for every other task.
   */
  startedBy?: TaskStarter;
  /**
   * The id of the bot the engine says started this task, even if it belongs to another bot
   * or the starter has since been deleted. Absent on a gateway or when the row names no bot.
   */
  startedByBot?: string;
  /**
   * The run (`lastRunId`) of a message the gateway couldn't run because the task was still being
   * set up (`stillSettingUp`, #1314), while the row says that run is its latest and failed.
   */
  stillSettingUp?: string;
  /** On the engine, a number that goes up whenever the task's list of changed files does. */
  filesRev?: number;
  /** On the engine, the task holds no message yet: its chat is empty before its record comes. */
  noMessages?: true;
  /**
   * On the engine, its latest run's machine disconnected before that run's end was known
   * (`machine-away`): present and true only while it, or its `lastRun`, is `failed` so.
   */
  cutOff?: true;
  /**
   * On the engine, how its last run ended, where `status` doesn't say: `time-limit`, the engine
   * stopped it at the time limit; `handed-on`, it only started the task that does the work, whose own
   * end is the news.
   */
  endedAs?: "time-limit" | "handed-on";
  /**
   * On the engine, its last run stopped on a plan's limit and its message waits to go again at the
   * reset: `status` is `idle` meanwhile, and `failed` again when it won't go.
   */
  waitsForReset?: true;
  /**
   * On the engine, that message was to go again at the reset, `at`, and the engine gave it up:
   * `turnId` is the run that stopped, which says why (`Run.atReset`). Gone once anything is sent
   * there; never there when a person ended the wait themselves. `moved`: because its bot had moved,
   * which was said before the move.
   */
  notTriedAgain?: { turnId: string; at: number; moved?: true };
  /**
   * On the engine, while a request of it is open: how its last run ended, by that run's id, which
   * `status` can't say while an earlier run's request keeps it waiting. `asks`: a request of its own is open.
   */
  lastRun?: { id: string; status: "done" | "failed"; asks?: true };
  /** On the engine, the machine its next queued run is bound to (`WorkMachine.id`): it waits there. */
  waitsFor?: string;
  /**
   * On the engine, while a run of it goes on: a message sent from here now waits for a run of its
   * own, as what the task runs on was changed since that began, or it holds someone else's words.
   */
  sendsApart?: true;
  /**
   * On the engine, while a run of it goes on: the waiting messages that run can't be told, by their
   * ids, as it holds someone else's words.
   */
  waitingApart?: string[];
  /**
   * On the engine, the machine its run in progress is on (`WorkMachine.id`), whatever its bot moved
   * to since; null for the engine's own computer. Absent with no run in progress, and from an engine
   * that doesn't say.
   */
  runningOn?: string | null;
  /**
   * On the engine, when a message last came that was no routine's run's; null when none ever did.
   * Absent while it is `updatedAt`, and from a gateway or engine that doesn't tell the two apart.
   */
  activityAt?: number | null;
  /** The first run waits for this bot to resume on its team. */
  teamHeld?: true;
  /** On the engine, it is a chat of a bot team, not of one since removed. */
  teamChat?: TeamChat;
  /** The team chat that asked for this task's latest run. */
  askedFromChat?: string;
  teamPreviewBy?:
    | { botId: string }
    | { messageId: string; from?: PersonShown | undefined }
    | { routine: true };
  /** On the engine, the routine one of whose runs made this task (`routine-runs.ts`). */
  routine?: TaskRoutine;
  /**
   * On the engine, how its routine's last run ended, in the task it ended in while that is unread.
   * Absent once the person wrote there after it.
   */
  routineRun?: TaskRoutineRun;
  /** On the engine, its bot waits because someone uses its Mac: present and true only meanwhile. */
  personAtMac?: true;
  /**
   * On the engine, its run waits while OpenCode loads the tools the person added to it: present and
   * true only meanwhile.
   */
  loadsTools?: true;
  /** Only while the engine checks an app for the task's running turn. */
  checkingApp?: true;
  /**
   * On the engine, how many whole minutes are left before the time limit stops its run, as the
   * engine counts them: present only in the last few, and not while the run waits for the person.
   */
  limitIn?: number;
  /**
   * On the engine, its bot has the engine's Mac: present and true only meanwhile, and only on a
   * connection that may watch it.
   */
  usesMac?: true;
  /**
   * Beside `usesMac`, once its bot was given a picture of that Mac in this run. Absent until then,
   * and from an engine that doesn't say.
   */
  sawMac?: true;
  /** Beside `usesMac`, while the run waits for macOS to give this permission. */
  macNeeds?: "accessibility" | "recording";
  /** Beside `usesMac`, while someone has control of that Mac. */
  macPaused?: true;
  /** Beside `macPaused`, while the bot waits for that Mac. Without it, it is at other work. */
  macWaits?: true;
  /**
   * On the engine, its own yes to the engine's Mac stands (“Allow for this task”): its bot goes
   * ahead there without asking. Present only on a connection that may change Mac access.
   */
  mayUseMac?: true;
  /** On the engine, when it was made. Present only with `mayUseMac`, to tell tasks of one title apart. */
  createdAt?: number;
  /**
   * On the engine, with a team, to a Member: the chat isn't theirs to rename, pin, archive, bring
   * back or give another model.
   */
  cantChange?: true;
  /** On the engine, with a team, to a Member: they can't delete the chat, their own either. */
  cantDelete?: true;
  /** On an engine several people share, it is another person's chat: read here, never written in. */
  cantWrite?: true;
  /** It waits only for someone else, and is listed as running or idle, as for them it is. */
  waitsForOthers?: true;
  /** Whose chat it is, with `cantWrite`; absent on a device that isn't marked as anyone's. */
  whose?: { name?: string; owner?: true };
  /** Paths of fields cut to their bound. */
  cut?: string[];
};

/** The routine a run's task belongs to (`Task.routine`), also once the routine is deleted. */
export type TaskRoutine = {
  id: string;
  name: string;
  /** When the run began. */
  at: number;
  deleted?: true;
  /** The task has a name of its own, not the routine's. */
  named?: true;
};

/** How a routine's run that ended in a task went (`Task.routineRun`): never a skipped or missed one. */
export type TaskRoutineRun = {
  /** The routine's id. */
  id: string;
  endedAt: number;
  /** It failed; absent when it finished. */
  failed?: true;
  /** The routine writes the person a brief. */
  brief?: true;
};

/** Who started a task, as the gateway recorded it (`Task.startedBy`). */
export type TaskStarter = {
  botId: string;
  /** The session key of the task it was started from. */
  fromKey: string;
};

export type TaskContext = {
  used: number;
  window: number;
  /** False when the gateway says the count is from before the latest run. */
  fresh: boolean;
};

export type ToolResult = {
  isError: boolean;
  text: string;
  /**
   * What the reading reads of the few `details` the gateway's history keeps
   * (`exitCode`, `ok`, `changed`, `created`, a diff's line counts, and the MCP
   * App a result names, `mcpApp`), so a
   * call history alone holds reads as its step does. Absent when none was kept.
   */
  facts?: Record<string, unknown>;
  /** The text is not the whole result: the gateway cut what it stored, or this app did. */
  clipped?: boolean;
};

export type TranscriptBlock =
  | {
      kind: "text";
      text: string;
      /**
       * The gateway's id of the row this bubble's text came from (`__openclaw.id`), on a bot's
       * turn: what a reaction, a reply or Copy message ID on this bubble names. A turn of several
       * rows shows several bubbles, each with its own.
       */
      messageId?: string;
      /**
       * The gateway's id of the message this bubble's row answers (`openclawDelivery.replyToId`):
       * its thread. OpenClaw 2026.10.6 keeps one only on a row with no tool call.
       */
      replyToId?: string;
      /**
       * The row is one the gateway wrote itself (`provider: "openclaw"`: a delivery's mirror, an
       * injected note, a command's answer), never streamed as a model's message. Present and true
       * only then.
       */
      gatewayRow?: true;
      /**
       * In its own row this text comes after a tool call (the gateway keeps a message's blocks in
       * order): text the model wrote after that call in the same message, never the first text of a
       * later message. Present and true only then.
       */
      afterCall?: true;
      /**
       * The gateway sent only the start of this text (#1257): its row is flagged
       * `__openclaw.truncated` and the text ends with the gateway's note (`GATEWAY_CUT_NOTE`), or
       * the gateway left the row out as too large and this is its placeholder. Present and true
       * only then; a row cut only in its thinking or a tool's text leaves it off.
       */
      clipped?: true;
    }
  | { kind: "reasoning"; text: string }
  | {
      kind: "tool-call";
      callId: string;
      name: string;
      /** Pretty-printed JSON arguments. */
      argumentsText: string;
      /** The row carried no arguments at all (`argumentsText` is then empty). */
      argumentsAbsent?: boolean;
      result: ToolResult | null;
    };

/**
 * A picture the gateway put on a bot's message (an `image` block with an
 * `artifactId`), read with `readChatPicture` by that id. `alt` is the gateway's
 * text for it, the file name it gave the picture; the sizes are its own.
 * `prompt` is the description an `image_generate` call of this transcript asked
 * for, when the message is the gateway's completion of that call's task.
 */
export type ChatPicture = {
  artifactId: string;
  alt: string | null;
  prompt: string | null;
  mimeType: string | null;
  width: number | null;
  height: number | null;
  sizeBytes: number | null;
  /** When the gateway recorded the message that handed it over. */
  sentAt?: number;
  /**
   * The row that carried it (`__openclaw.id`): a message the bot sent with its
   * message tool is a row of its own, and the picture is drawn with that row's text.
   */
  messageId?: string;
  /**
   * A picture the bot only looked at while it worked, which the gateway put on its reply all
   * the same (F-682): OpenClaw's Codex plugin saves what a Codex tool returns and names its file
   * `codex-tool-output-image-…`, the name the gateway gives the block as `alt`. Read from that
   * label alone (`isLookedAtPicture`); absent for every other picture, drawn as before.
   */
  lookedAt?: true;
  /**
   * The document this picture is one format of, as `ChatFile.document`: only the Library reads it;
   * the conversation draws and opens the picture as any other.
   */
  document?: ChatDocument;
};

/**
 * A file that isn't a picture the gateway put on a bot's message (F-115): an
 * `attachment` block (a document), an `audio` or `video` block, or an
 * `attachment_error` block for one it couldn't hand over. `name` is the
 * gateway's, cleaned (`cleanFileName`); `mimeType` and `sizeBytes` are its
 * words, shown as text. `artifactId` is null when there is nothing to read:
 * an `attachment_error`, or a block that named no id. Read with `readChatFile`.
 */
export type ChatFile = {
  artifactId: string | null;
  /** The earlier file this one updates, when the engine names it. */
  updates?: string;
  /** For a page's revision, the page's first version, when the engine names it. */
  page?: string;
  /** The app this page was made as: it is drawn as that app, whatever version that is at now. */
  app?: string;
  name: string;
  mimeType: string | null;
  sizeBytes: number | null;
  /** When the gateway recorded the message that handed it over. */
  sentAt?: number;
  /** The row that carried it (`__openclaw.id`), as for a picture. */
  messageId?: string;
  /**
   * The document this file is one format of, when the engine recorded that its bot sent it so:
   * the files with the same `id` are one document. Never guessed from a name.
   */
  document?: ChatDocument;
};

/**
 * A file a bot sends another bot with a message, on the engine, as every card lists it. Its
 * `artifactId` is null until it was sent: then it is only its name, and its size once known.
 */
export type MessageFile = Pick<ChatFile, "artifactId" | "name" | "mimeType" | "sizeBytes">;

/** A document a bot sent in several formats: its id in the task and the name the bot gave it. */
export type ChatDocument = { id: string; name: string };

/**
 * A file a person sent with their message, as the gateway's history names it
 * (`__openclaw.media`, OpenClaw 2026.10.6): its name, type and size, never the
 * reference the gateway keeps it under, which stays in the host.
 * A picture shows from the sending app's own copy, or read back from the gateway
 * at a protected address (`readSentPicture`).
 */
export type SentAttachment = {
  fileName: string;
  mimeType: string | null;
  sizeBytes: number | null;
  /** On the engine, the stored copy of a sent document or the original of a reduced picture. */
  fileId?: string;
};

/**
 * A thread a person's message linked with a chip, on the engine: its task's key, its name as
 * sent, and what has become of it as the engine served the message.
 */
export type SentThreadLink = {
  key: string;
  title: string;
  state: "open" | "archived" | "gone" | "unlinked";
};

/** The due time of a routine, alongside the original text for readers that use it. */
export type MissedRun = {
  /** `routine-plan-out`: not run because its bot's plan was used up, which `plan` tells of. */
  kind: "routine-missed" | "routine-plan-out";
  routineId: string;
  name: string;
  dueAt: number | null;
  timeZone: string;
  /** Local calendar and clock fields as UTC milliseconds, independent of the viewer's zone data. */
  wallAt: number | null;
  /** For several missed in one gap, up to this one: the first's `wallAt`, and on how many days. */
  sinceWallAt?: number;
  days?: number;
  /** Why nothing ran, where the engine knows. */
  why?: MissedWhy;
  /** The plan's id, what it was called then, and when it resets. */
  plan?: { id: string; name: string; until: number };
};

/**
 * A routine its bot scheduled, as it was saved then, whatever has become of it since. `routineId` is
 * the one thing that says which it is: another can have its name, its time and its words.
 */
export type RoutineMade = {
  routineId: string;
  /** The run that scheduled it. */
  runId?: string;
  name: string;
  schedule: RoutineSchedule;
  /** Its instructions: whole, or their start with `textCut`. */
  text: string;
  /** Its instructions go on; `readHistoryItem` reads them whole. */
  textCut?: true;
  /** Each run goes to a new task. */
  newTask?: true;
  firstRunAt: number | null;
};

/**
 * A bot's own change to its daily run limit, or to its weekly limit in tokens, as its line says it:
 * lowered from `from` to `to`, or a first one, with no `from`. `undoRunSetting` naming `changeId`
 * puts back what was there.
 */
export type LimitLowered = {
  kind: "run-limit-lowered" | "week-limit-lowered";
  botId: string;
  changeId: string;
  from?: number;
  to: number;
  undone: boolean;
} & MadeInRun;

/**
 * On the line of what a bot changed of itself: the run it did that in, and `setup` when that run was
 * asked to set the bot up. Neither when the engine didn't say.
 */
export type MadeInRun = { turnId?: string; setup?: true };

/** On the engine, someone of a team, as this connection is told of them. */
export type PersonShown = {
  /** None for the original owner until they gave one. */
  name?: string;
  /** The original owner. */
  owner?: true;
  /** The person this connection's device belongs to. */
  you?: true;
  /** Nobody known: a message came from a device nobody marked. */
  unknown?: true;
};

export type TranscriptItem = {
  /** Stable display key. */
  id: string;
  role: "user" | "assistant" | "system";
  timestamp: number | null;
  /**
   * When the bot was given a person's message, later than it was written (`timestamp`): it stands
   * among the rows by this (`standsAt`). Absent when the engine doesn't say.
   */
  wentAt?: number;
  blocks: TranscriptBlock[];
  model: string | null;
  /** The pictures the bot's messages of this item hand over, in their order. Absent when none. */
  pictures?: ChatPicture[];
  /** The other files the bot's messages of this item hand over, in their order. Absent when none. */
  files?: ChatFile[];
  /** The engine's message ordinal for a file or picture, also listed as `HandedFileEntry.seq`. */
  handedOrdinal?: number;
  /** The files a person's message carried, in the order sent. Absent when none. */
  attachments?: SentAttachment[];
  /**
   * The threads a person's message linked with its chips, in the order sent; never read from its
   * text. Only the engine sets it, and only when there are any.
   */
  links?: SentThreadLink[];
  /**
   * The gateway cut a row of this item to its display length
   * (`__openclaw.truncated`): present and true only then. Its text, here or
   * read whole, is a prefix of what the gateway stored.
   */
  truncated?: boolean;
  /**
   * The gateway's id of the row whose text this item shows (`__openclaw.id`; for a bot's turn,
   * its last row with text): what a reaction or a reply to it names. Absent when the row has none.
   */
  messageId?: string;
  /**
   * The message this user row replies to, as the gateway's history says (`__openclaw.replyToId`),
   * with its preview of it. A bot's turn carries none here: each of its bubbles has its own.
   */
  replyTo?: ReplyReference;
  quotes?: ReplyQuote[];
  app?: string;
  /**
   * The key the gateway stored this user row under (`__openclaw.idempotencyKey`): what ties it to a
   * message this client sent (`namesOutgoing`).
   */
  idempotencyKey?: string;
  /**
   * The gateway stored this user row as the owner's (`__openclaw.senderIsOwner`, both versions:
   * a connection with admin, or the owner in a chat app). Present and true only then.
   */
  owner?: true;
  /**
   * An assistant item whose first row names no run (neither `__openclaw.runId` nor
   * `openclawAbort.runId`), such as a row the gateway appends after a turn: not a run's reply,
   * so never a stopped or failed run's last text. Present and true only then. It goes by the run
   * alone, never by the row's other fields.
   */
  runless?: true;
  /** The run id the gateway stored on this assistant turn. */
  runId?: string;
  /**
   * The gateway's note that a background skill review saved or changed a skill (`skillNoteOf`):
   * folded into the line of the run it follows, never drawn as the bot's message. Absent on any
   * other item.
   */
  skillNote?: SkillNote;
  /**
   * In a task a bot started, the brief it wrote: the first user row stored in that task, which the
   * gateway attributes to the person but the bot wrote (`mapHistory`'s `startedAt`). Present and
   * true only then; a message the person sends there later is theirs as always.
   */
  brief?: true;
  /**
   * The gateway's run id of a bot's turn that reports on a task it started, or on a follow-up it
   * sent there (`announce:v1:<task key>:<that task's run id>`, `REPORT_RUN_PREFIX`). Present only
   * on such a turn: the "Started a task" card ties its report to it by the exact id.
   */
  reportRunId?: string;
  /**
   * The update run a bot's row names as the gateway's finished notice (`updateNoticeRunId`): the
   * first row of the conversation with that key and the gateway's fields. It is drawn as the
   * line "OpenClaw updated to <version>" only when this device saw that run succeed
   * (`updateNoticeLine`); otherwise it is the message it is.
   */
  updateRunId?: string;
  /**
   * On an item with `updateRunId`: the latest time of any row stored before it, every row of a
   * merged turn included. Absent when no earlier row has a time.
   */
  updateNoticeAfter?: number;
  /**
   * On an item with `updateRunId`: the row's own `timestamp`, as the gateway stamped it when it
   * wrote the row, without the store's record time `timestamp` may fall back on. Absent when the
   * row has none; then it is never the line.
   */
  updateNoticeWrittenAt?: number;
  /**
   * History places this user row inside a run that began before it: the gateway took it into
   * that run as a steer (docs/research/steer-stop.md). Present and true only then.
   */
  steered?: boolean;
  /**
   * On the engine, a person's steer of a running turn that its agent's program has not been given
   * yet (`Message.handed` false): it is not part of the reply until it is. Present and true only
   * then.
   */
  steerWaiting?: true;
  /** The engine recorded this steer before the turn's first call (`callsBefore` was zero). */
  beforeFirstCall?: true;
  /**
   * On the engine, the run a person's message was sent into: a steer, or their answer to a question
   * of a run still going (`Message.turnId`). An answer given after that run has its own here. Absent
   * on a message that is neither.
   */
  intoRun?: string;
  /**
   * A system item for the gateway's own user row whose text is the event it woke the task with
   * (`mapHistory`'s `gatewayEvents`): its first block is the line, its second the event's text,
   * cleaned and bounded (`eventText`). Present and true only then.
   */
  gatewayEvent?: true;
  /**
   * A system item for the gateway's notice that a task the bot watches changed
   * (`session-notices.ts`): its event text is the notice. Never a task's preview, and never what
   * makes it unread. Present and true only then.
   */
  sessionNotice?: true;
  /**
   * On an item with `sessionNotice`: the latest time of any row stored before it, every row of a
   * merged turn included. Absent when an earlier row had none.
   */
  sessionNoticeAfter?: number;
  /** Paths of fields cut to their bound; `readHistoryItem` reads the item whole, keeping nothing. */
  cut?: string[];
  /**
   * On the engine, a row in the person's place that a bot sent: another bot's message (`bot`) or a
   * check-in's (`check-in`). Present only then; a machine's kept view never takes it as theirs.
   */
  sender?: "bot" | "check-in";
  /** With `sender` a check-in's: the routine whose message it is. */
  routineId?: string;
  /** On the engine, a person's message that came from Slack or Discord, and which of them. */
  via?: ChatServiceName;
  /** On the engine, with a team, on a message a person sent: who. None when nobody is known to. */
  from?: PersonShown;
  /** On the engine, on a message brought over in the person's place: it isn't known who wrote it. */
  writerUnknown?: true;
  /** On the engine, a message in the person's place of a chat brought over from another app. */
  broughtOver?: true;
  /**
   * On the engine, with a team: it refuses this person to have the message sent again at a plan's
   * reset. An engine from before says nothing, and refuses the press.
   */
  notAtReset?: true;
  /**
   * On the engine, with a team, to a Member: the message isn't theirs to cancel, take back, send
   * now, delete or unlink.
   */
  cantChange?: true;
  /**
   * On the engine, to its writer alone: a message an accepted send of theirs made
   * (`directInstruction`). Make routine can start from its words (#5961).
   */
  directInstruction?: true;
  /**
   * On the engine, a system line the screen draws from these fields, in its own words; the item
   * has no blocks. Only the engine sets it, and only for a kind this build draws.
   */
  engineLine?: EngineLine;
  /** On the line a person's Stop left in a bot team's open chat: what it found of each bot. */
  teamStopped?: TeamStopped[];
  /**
   * The task of a bot a team's chat asked, on the engine's own word there that its run didn't
   * finish (`unfinished`): none of that bot's words.
   */
  unfinishedIn?: string;
  /** A missed run keeps its system text in blocks for readers that don't format it. */
  missedRun?: MissedRun;
  /** On the engine, the line of a routine the bot scheduled; its text stays in blocks too. */
  routineMade?: RoutineMade;
  /** On the engine, a line that says the bot has used this many runs, its limit for the day. */
  runsUsed?: number;
  /** On the engine, a line that says the bot lowered one of its own limits; its text is in blocks. */
  limitLowered?: LimitLowered;
  /**
   * On the engine, a line that says a bot changed one of the person's settings: its words are in
   * blocks, what Undo put back once `undone`. `undoSetting` naming `changeId` puts back what was
   * there, until a newer change of the setting (`replaced`). `setting`: its id.
   */
  settingChange?: {
    changeId: string;
    /** The bot whose own Always allow list this Ask again line changed. */
    rulesBotId?: string;
    /** The program on an install line. Its result can arrive after the bot stopped. */
    installAgent?: string;
    setting?: string;
    undone: boolean;
    replaced: boolean;
    /**
     * Only on a change of a setting Clawtrate keeps on one device (#3873): whether that device is
     * this person's. Then it alone decides whether Undo is offered, not what else they may change.
     */
    yours?: boolean;
  };
  /**
   * On the engine, a bot's message, a person's answer to its question, or a person's steer, that
   * came after some of its turn's calls: the last of them, by its call id. History draws the calls
   * up to it before the message, where the engine's record places them. Absent when no call came
   * first, or where the message came is not known.
   */
  followsCall?: string;
  /**
   * On the engine, the person's answer to a bot's question: that question, whose card the answer
   * takes the place of. The item's words are the answer alone, as the engine kept it.
   */
  answers?: AnsweredQuestion;
  /**
   * On the engine, the call it was said in (`TaskCall.id`): a person's words spoken on a call, or
   * a bot's reply to them. Absent on every other message.
   */
  callId?: string;
  /**
   * On the engine, a bot's reply spoken on a call whose playback was cut: how much of its words
   * the person heard, in UTF-16 units. The words stay whole; past this they were cut off.
   */
  heardUpTo?: number;
  /**
   * On the engine, a bot's words on the way to its answer: the conversation draws them with the
   * run's actions, not as its reply. Absent on the answer and on every message before the engine
   * marked them.
   */
  progress?: true;
  /** For a reply with a run, Save answer must still wait for the run to finish. */
  answerToSave?: true;
  branchable?: true;
  /**
   * On the engine, a brief a brief routine's run published, kept on its bot's reply beside the
   * reply's words (a whole markdown brief, which is what an app that reads no brief shows). Absent
   * on every other message, and on an engine from before briefs.
   */
  routineBrief?: RoutineBrief;
  /**
   * On the engine, a person's message this task sent straight to another bot (`task.handTo`): that
   * bot, the task the message opened, what has become of that task, how the run of the message
   * ended when no answer came back, and which message is the answer that did. The item is the
   * person's, and this task's bot ran for none of it.
   */
  handedTo?: HandedTo;
};

/** Where a person's message went from this task, and what came of it (`TranscriptItem.handedTo`). */
export type HandedTo = {
  botId: string;
  taskKey: string;
  state: "open" | "archived" | "gone";
  end?: "failed" | "stopped" | "no-reply";
  /**
   * The first answer that came back to this task: a message from that bot, an item of its own here
   * (`interSession`), so an app that draws no card for the hand-off still shows it. `theirId`: the
   * message it begins at in that bot's own task (`taskKey`), absent where the engine doesn't say.
   */
  answer?: { messageId: string; at: number; theirId?: string };
};

/**
 * A call with a task's bot, as the engine keeps it: what the person said was turned into text on
 * their device and sent as the task's messages (`TranscriptItem.callId`). No sound is kept. Its bot
 * is the task's.
 */
export type TaskCall = {
  id: string;
  startedAt: number;
  /** Null while the call is on. */
  endedAt: number | null;
  /** How it ended: hung up by a person, or its device's connection dropped. Null while on. */
  ended: "hung-up" | "disconnected" | null;
  /** It ended mid-sentence: the person's last words or the bot's last reply were cut off. */
  incomplete: boolean;
  /**
   * A few words about the call, from its bot once it ends; null until then, and when none came.
   * Whoever shows it shows the call's first words meanwhile (`callSubjectFloor`).
   */
  subject: string | null;
  /** Where its speech ran: on the person's device. */
  speech: "local";
  /** The voice its replies were spoken in, by the device's name for it; null for the device's own. */
  voice: string | null;
  /** How fast its replies were spoken, 1 being the voice's own pace. */
  pace: number;
  /** Good call or Bad call, once given. */
  feedback: "good" | "bad" | null;
  /** False for someone else's call, which this device can't rate; absent when the engine doesn't say. */
  yours?: boolean;
};

/**
 * A brief's source, something the engine holds and checked when the brief was published: a task,
 * message, question or file with the task it is in and that task's bot, or a routine due that day,
 * which has no task. `unknown` stands in for a source this app can't read, of a kind added after
 * it: it keeps its place in its row, so the row still says how many sources it rests on, and opens
 * nothing.
 */
export type BriefSource =
  | { kind: "task"; taskId: string; botId: string }
  | { kind: "message"; messageId: string; taskId: string; botId: string }
  /** A bot's question, by its turn and its id. */
  | { kind: "request"; turnId: string; requestId: string; taskId: string; botId: string }
  | { kind: "file"; fileId: string; taskId: string; botId: string }
  /**
   * A routine due that day (`Routine.id`), opened in Routines: its bot, and `at`, when it is due,
   * which places it in the day.
   */
  | { kind: "routine"; routineId: string; botId: string; at: number }
  | { kind: "unknown" };

/**
 * A question a row of needs you lets the person answer there: answered with `answerQuestion` on
 * that question (the engine's `request.answer`), one write, as from its own task.
 */
export type BriefAnswer = { turnId: string; requestId: string; taskId: string };

/** A row of a brief: one line, every source it rests on and, in needs you only, its answers. */
export type BriefRow = { text: string; sources: BriefSource[]; answers: BriefAnswer[] };

/** How many entries of one kind a brief's run was handed, of how many the record held then. */
export type BriefCount = { handed: number; total: number };

/**
 * What a brief read, as the engine counted it when its run began, never from the bot's words:
 * since when, how many bots were behind what it was handed, and each kind its routine read.
 */
export type BriefSummary = {
  since: number;
  bots: number;
  /** Tasks with work since the last brief. */
  overnight?: BriefCount;
  /** Questions waiting on the person's answer. */
  questions?: BriefCount;
  /** Tasks waiting on the person's approval. */
  approvals?: BriefCount;
  /** Tasks whose latest run failed and still shows it. */
  failed?: BriefCount;
  /** Routines due later that day, in the brief's time zone. */
  routines?: BriefCount;
};

/** A published brief: its routine, title, three sections in the order they are read, and summary. */
export type RoutineBrief = {
  /**
   * The brief routine whose run published it (`Routine.id`); null for a brief its bot was asked for
   * in an ordinary turn, which no routine is behind.
   */
  routineId: string | null;
  title: string;
  needsYou: BriefRow[];
  today: BriefRow[];
  overnight: BriefRow[];
  read: BriefSummary;
};

/** The question a person's answer answers: its card's id and its words. */
export type AnsweredQuestion = {
  /** The question card's id (`QuestionCard.id`). */
  id: string;
  question: string;
  /** Only when the engine identified one final reply to this answer. */
  replyId?: string;
};

/**
 * An agent a bot can run on, as the engine names it: every kind the engine knows. Only the ones
 * the engine offers are listed, offered or run; a record that names another shows its bot as
 * unavailable.
 */
export type EngineAgentKind = "claude" | "codex" | "opencode" | "kiro" | "copilot";

/**
 * What the person saw a bot would run on, as one choice: made, moved or brought over on exactly
 * this, or not at all, and the engine then says what changed. `engine` is the computer's, by its id.
 * `model` is the whole id; null for an agent's own pick that needs none chosen, or whose list named
 * none. `note`: what was shown of its cost. `unlisted`: typed, where the list didn't have it.
 */
export type ReviewedStart = {
  engine: string;
  agent: EngineAgentKind;
  subscription: string;
  model: string | null;
  effort: string | null;
  permissions: "full" | "ask";
  note?: string;
  unlisted?: true;
};

/** A kind of account an agent's sign-in can be for. */
export type SignInAccount = "google" | "github" | "builder-id";

/**
 * An agent's program on the engine's computer, as the engine last looked at it: `looking` until a
 * look ends, `unchecked` when none finished, `unknown` when it is there and nothing says whether it
 * is signed in. What it can do there, and what it is doing.
 */
export type EngineAgent = {
  agent: EngineAgentKind;
  state:
    | "looking"
    | "ready"
    | "needs-plan"
    | "not-signed-in"
    | "not-found"
    | "unchecked"
    | "unknown";
  /** Why the last look didn't finish, while it is the last; it says nothing of the sign-in. */
  checkFailed?: "timed-out" | "failed" | "could-not-look";
  /**
   * False for an agent that can't be held to ask first: a bot on it shows no asks-first setting.
   * Absent from an engine from before it.
   */
  canAskFirst?: boolean;
  /** Its bots can't ask before changes on this computer yet: one that is to doesn't run. */
  asksNotYet?: true;
  canInstall: boolean;
  canSignIn: boolean;
  /**
   * How the engine starts the sign-in of an agent whose `canSignIn` stays false (Kiro, GitHub
   * Copilot): `page` as `canSignIn` means it; `code` by a code alone, on the engine's own computer
   * too. Absent for the others, and from an engine that can't start it.
   */
  signsInBy?: "page" | "code";
  /** The kinds of account the person chooses one of before that code (`signInAgent`'s `account`). */
  signInAccounts?: SignInAccount[];
  /** The one line an install runs, as text to show. */
  installCommand: string | null;
  /**
   * The command a person runs to sign in, as text to show, only where `canSignIn` is false: the
   * person can run it in a terminal of their own.
   */
  signInCommand?: string;
  installing: boolean;
  /** What an install does now, while the engine knows it. */
  installStep?: InstallStep;
  /** The size of its download, in the installer's own words, or how much of it is there (`45%`). */
  installSize?: string;
  /** It has gone on for half a minute. */
  installSlow?: true;
  /** An install started earlier that never finished: the person runs `installCommand`. */
  installUnfinished: boolean;
  /** Signed out where this session can't reach the program's sign-in: it goes by code. */
  signedOutBecause?: "unreachable";
  /**
   * With `not-found`: a launcher of its name is on that Windows computer, and Clawtrate can't start
   * it. Absent from an engine from before it.
   */
  launcherRefused?: true;
  /**
   * With `unchecked`: it is there and doesn't start, and `installCommand` installs that copy again.
   * Absent from an engine from before it.
   */
  doesntStart?: true;
  /**
   * With `unknown`: not signed in, and all it can run are its own models, which the person has
   * `chosen` to use here or not yet (`offered`).
   */
  freeModels?: "offered" | "chosen";
  /** The program's version, when the look learned it. */
  version?: string;
  /** What the program is too old for: any bot (`runs`), or one that asks before changes. */
  programNeeds?: "runs" | "asks";
  /**
   * Then: the engine can update it where it is (`updateAgent`), that waits for the bots at work on
   * it to finish, or that runs now.
   */
  canUpdate?: true;
  updateWaits?: true;
  updating?: true;
  /** Chats the person had in the program itself won't show there after that update. */
  updateLosesChats?: true;
  /** An update failed, and since then the program doesn't start. */
  updateBroke?: true;
  /** What a person runs to update it themselves. */
  updateCommand?: string;
  /** Homebrew put it there and now has only a version no bot runs on, so there is no command. */
  homebrewAhead?: true;
  /** Only the person can update it, the way they installed it: the version it needs. */
  updateTo?: string;
  /** The same, where any later one will do too. */
  updateFrom?: string;
  /** Too old, or not starting: the last look found the same copy as the one before, not changed since. */
  sameCopy?: true;
  /** The first number of the program's version, when that is a later one no bot runs on yet. */
  programUntried?: number;
  signingIn: boolean;
  /** That sign-in has waited a while on its own page here, which may not have opened. */
  signInSlow?: true;
  /** How the last sign-in the engine started ended. */
  lastSignIn: "finished" | "not-finished" | "code-refused" | "expired" | "failed" | null;
  /**
   * That sign-in's own mark, as its start gave it (`AgentSignInStart`'s `id`): which attempt
   * `lastSignIn` is of. Null before one has ended; absent from an engine that gives no marks.
   */
  lastSignInId?: string | null;
  /**
   * The mark of the sign-in `signingIn` shows; null while none runs. Absent from an engine that
   * can't stop a sign-in by its mark alone.
   */
  signingInId?: string | null;
  /**
   * When the engine's last look at it ended, by the engine's clock; null before the first, absent
   * from an engine that gives none. A failed turn's card trusts only a look after the turn ended.
   */
  lookedAt?: number | null;
};

/** Where bots are brought over from. */
export type ImportProduct = "openclaw" | "hermes";

/** How far the engine's running import has come, as its shell carries it. */
export type EngineImport = {
  id: string;
  product: ImportProduct;
  bots: { done: number; total: number };
  chats: { done: number; total: number };
  messages: { done: number };
};

/**
 * Why the engine's update was not made: one of the words of the engine's `update` (docs/engine-v2.md,
 * "Brought up to date"); `not-supported`, its computer can't run an update outside the engine's
 * service; `not-available`, an engine from before updates from the app; `not-allowed`, a connection
 * without `manage`; `not-connected`, the press never reached the engine; `not-running`, the engine
 * did not come back after the restart its update made.
 */
export type EngineUpdateFailure =
  | "not-packaged"
  | "no-feed"
  | "bad-signature"
  | "bad-feed"
  | "no-file"
  | "not-newer"
  | "bad-download"
  | "bad-package"
  | "busy"
  | "root"
  | "not-supported"
  | "not-available"
  | "not-allowed"
  | "not-connected"
  | "not-running"
  | "failed";

/**
 * What was the matter where `EngineUpdateFailure` doesn't tell: `no-room`, no free space to back the
 * record up first; `disk-full`, none to download or unpack the new version; `unfinished`, on
 * `not-running`, the engine runs, and an earlier update of it is neither finished nor undone;
 * `unexpected`, on `failed`, no file was the matter; `in-app`, on `not-packaged`, the desktop app
 * there runs the engine and updates it with itself.
 */
export type EngineUpdateDetail = "no-room" | "disk-full" | "unfinished" | "unexpected" | "in-app";

/**
 * On an end of an update that went over SSH (`machineUpdateEngine`), as one tried again does too:
 * `ran`; `down`, neither version came up; or nothing was run, for `sign-in`, signing in there
 * failed, `no-answer`, it gave no proper answer, or `other`, another engine answers there than the
 * one known.
 */
export type EngineUpdateSsh = "ran" | "down" | "sign-in" | "no-answer" | "other";

/**
 * The engine's own update from the app (`engine.update`), kept by the engine's client across the
 * restart the update makes; absent until a check or an update, and once dismissed.
 * - `checking`: the check is out; `available` or `current` is its answer.
 * - `waiting`: the person chose to update once the bots finish: it goes once no task is running,
 *   queued or waiting on the person.
 * - `updating`: the update is out; with `waitsForBots`, the engine said it waits for its bots to
 *   finish before it restarts (`updateWaits` in its shell). A drop then may be this device's alone,
 *   so it stays as it was. `restarting`: that wait ended, or the connection dropped while the
 *   update was out, as the engine's restart drops it; the apps show "Engine restarting…" in place
 *   of their lost connection. With `long`, it has gone on for `LONG_RESTART_MS`.
 * - `updated`: the engine came back on a newer version. With `atNextStart` it was not restarted, as
 *   no service runs it, and runs `to` once it next starts. `rolled-back`: it came back on `version`,
 *   the one it ran, as the new one did not come up.
 * - `failed`: the update was not made, for `reason`. With `cutOff`, on `failed`, its program ended
 *   before it was done, and an update asked for again finishes it. `detail` says more than `reason`
 *   does, which stays what an app without the detail's words says.
 * `current` and `failed` with `asked` answer an update the person asked for, not a check.
 */
export type EngineUpdateState =
  | { phase: "checking" }
  | { phase: "available"; current: string; newest: string }
  | { phase: "current"; current: string; asked?: true }
  | { phase: "waiting" }
  // `stopsBots`, over SSH: its restart waits for no bot, not for one that starts meanwhile either.
  | { phase: "updating"; waitsForBots?: true; stopsBots?: true }
  | { phase: "restarting"; long?: true }
  | { phase: "updated"; from: string; to: string; atNextStart?: true }
  | { phase: "rolled-back"; version: string; ssh?: EngineUpdateSsh }
  | {
      phase: "failed";
      reason: EngineUpdateFailure;
      asked?: true;
      cutOff?: true;
      detail?: EngineUpdateDetail;
      /** With `no-room`: how many bytes more have to be free, where the engine said it. */
      missing?: number;
      /** With `no-room`: how many have to be free and how many are, where the engine said both. */
      room?: UpdateRoom;
      ssh?: EngineUpdateSsh;
    };

/**
 * A home of another product the engine found on its computer (`import.homes`), `name` its folder's;
 * one it can't read says `why`: its folder can't be listed, or its settings can't be read.
 */
export type ImportHome = {
  id: string;
  product: ImportProduct;
  name: string;
  readable: boolean;
  why?: "folder" | "settings";
};

/** How many of something, by the engine's code: what came over, or what stayed behind and why. */
export type ImportCounts = Record<string, number>;

/**
 * One bot of a home, as `import.preview` gives it: what it holds, what would stay behind, and
 * whether it was brought over before (`before`), with what is `new` since.
 */
export type ImportBotPreview = {
  source: string;
  name: string;
  /**
   * For one not here yet, while another bot here has its name: the label it comes over with, which
   * tells them apart. Absent from an older engine, which gives it none.
   */
  namesakeLabel?: string;
  /** Limits left behind by a new bot. Absent on older engines. */
  limits?: string[];
  /** The model it ran on there, when the engine names it. */
  model?: string;
  skills: number;
  schedules: number;
  chats: number;
  left: ImportCounts;
  before: boolean;
  /** The bot here that holds it, for one brought over before; absent from an older engine. */
  botId?: string;
  new?: { files: number; skills: number; chats: number; schedules: number };
  /** Its last import ended before it finished this bot; absent from an older engine. */
  unfinished?: true;
};

/** Once per home, absent on older engines and when there is nothing to report. */
export type ImportRoutineWarning = "unchecked" | { withoutBot: number };

/** A home's bots, every page of its preview. */
export type ImportPreview = {
  product: ImportProduct;
  bots: ImportBotPreview[];
  routineWarning?: ImportRoutineWarning;
};

/**
 * How an import ended (`import.result`), each bot with what came and what stayed, `paused`: how
 * many of its routines are paused because they came over (`pausedReason: "imported"`), left out
 * when it wasn't read (a run still running, or one that brought no routine over), and for a bot
 * already here, `added`: how many chats the run made for it, which its Undo removes, `addedKeys`:
 * which they are. `unfinished`: the run ended before it finished the bot, which may be missing
 * something, or, with no `botId`, before it began it. An older engine may leave out a bot a restart
 * made it lose count of.
 */
export type ImportResult = {
  routineWarning?: ImportRoutineWarning;
  id: string;
  status: "running" | "done" | "failed" | "stopped";
  /** The engine never makes a bot again that `importStart` calls `existing`; an older one may. */
  leavesRemoved?: true;
  bots: {
    source: string;
    botId: string | null;
    came: ImportCounts;
    left: ImportCounts;
    /** What stayed behind, item by item, as the engine lists it; absent from an older engine. */
    items?: ImportLeftItem[];
    paused?: number;
    added?: number;
    addedKeys?: string[];
    /** The engine confirms this run made the bot, even if the preview said it was here. */
    made?: true;
    /** Why no bot was made for it, in the engine's words. */
    refused?: string;
    unfinished?: true;
  }[];
};

/** One thing that stayed behind: its code in `left`, where it was, and how many it counts for. */
export type ImportLeftItem = { code: string; where: string; count?: number };

/**
 * A step of an install: the engine fetches its maker's installer, that downloads the program and
 * puts it in place, and the engine looks whether it is there.
 */
export type InstallStep = "fetch" | "download" | "place" | "check";

/** How `installAgent` or `updateAgent` ended: the engine's own answer. */
export type AgentInstallEnd =
  | { result: "already" | "installed" }
  | {
      result: "failed";
      reason:
        | "timed-out"
        | "installer-failed"
        | "still-not-found"
        | "busy"
        | "unfinished"
        | "not-supported"
        | "download-failed"
        | "cannot-start";
      /** With `timed-out` and `installer-failed`: the last step the installer named, if any. */
      during?: InstallStep;
    };

/** The longest question `askAgent` takes, as the engine bounds it. */
export const ASK_AGENT_PROMPT_MAX_CHARS = 32_000;
/** The longest answer shape `askAgent` takes, as JSON. */
export const ASK_AGENT_SCHEMA_MAX_CHARS = 16_000;

/** One to four PNG previews. Leave room for the list and the image headers. */
export const ASK_IMAGE_CHARS = 960 * 1024 - 512;
export const ASK_IMAGE_COUNT = 4;
export type LongWait = { firstReplyMs: number; totalMs: number };
export type AskCapabilities = Record<
  string,
  { effort: true; images?: true; illustration?: true; long?: LongWait }
>;

/** A bad entry is as good as absent for that agent alone. Check both the wire and the bridge. */
export function readAskCapabilities(value: unknown): AskCapabilities | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const valid = (ms: unknown): ms is number =>
    typeof ms === "number" && Number.isInteger(ms) && ms >= 60_000 && ms <= 7_200_000;
  const entries: [string, AskCapabilities[string]][] = [];
  for (const [agent, offer] of Object.entries(value)) {
    if (!offer || typeof offer !== "object" || Array.isArray(offer) || offer.effort !== true)
      continue;
    const { long } = offer;
    const images =
      offer.images === true
        ? {
            images: true as const,
            ...(agent === "codex" && long !== undefined && offer.illustration === true
              ? { illustration: true as const }
              : {}),
          }
        : {};
    if (long === undefined) entries.push([agent, { effort: true, ...images }]);
    else if (long && typeof long === "object" && !Array.isArray(long)) {
      const { firstReplyMs, totalMs } = long;
      if (valid(firstReplyMs) && valid(totalMs) && firstReplyMs <= totalMs)
        entries.push([agent, { effort: true, ...images, long: { firstReplyMs, totalMs } }]);
    }
  }
  return entries.length ? Object.fromEntries(entries) : undefined;
}

/** The subscriptions that can answer questions, with any lists specific to them from the shell. */
export type AskableSubscriptions = {
  subscriptions: string[];
  ownModels?: Record<string, CatalogModel[]>;
  asks?: AskCapabilities;
};

/** A reason the engine can give alongside its sentence when a question has no answer. */
export type AskEndKind =
  | "stopped"
  | "busy"
  | "engine-busy"
  | "closing"
  | "timed-out"
  | "timed-out-first-reply"
  | "answer-too-long"
  | "wrong-shape"
  | "declined"
  | "incomplete"
  | "program-limit"
  | "no-answer"
  | "failed"
  | "signed-out"
  | "usage-limit"
  | "model-not-offered"
  | "effort-not-offered"
  | "unsupported"
  | "no-models"
  | "no-subscription"
  | "cannot-answer"
  | "home-changed"
  | "image-access"
  | "image-setup"
  | "image-limit"
  | "image-empty"
  | "question-too-long"
  | "bad-request";

/**
 * How `askAgent` ended: the agent's one answer (text, or with a shape asked for, the JSON value
 * that fits it), which is data to show or check and never an instruction; or the engine's plain
 * words for why there is none.
 */
export type AgentAskEnd =
  | { answer: unknown }
  | { refused: string; kind?: AskEndKind | "connection-lost" };

/**
 * How `signInAgent` started: the engine's own answer. An address, and the device way's code, are for
 * the screen that asked alone: never kept in the state, a log or an error.
 */
/**
 * `id`, on a start: that sign-in's own mark, which its end carries as the agent's `lastSignInId`;
 * absent from an engine that doesn't give one. `link`, on one whose page opens on this computer: that
 * page's address, where its program printed one, and with `takesCode` the page can end on a code for
 * `sendAgentSignInCode`.
 */
export type AgentSignInStart =
  | { result: "started" | "already"; id?: string; link?: string; takesCode?: true }
  | { result: "started"; id?: string; way: "paste"; url: string; expiresAt: number }
  | { result: "started"; id?: string; way: "device"; url: string; code: string; expiresAt: number }
  /**
   * `line`: the engine's sentence for why, where it gives one, shown as it is. `subscription`,
   * with `signing-in`: the id of the subscription whose sign-in is under way, for the app to name.
   */
  | { result: "failed"; reason: string; line?: string; subscription?: string };

/**
 * A routine's kind of schedule, as its line names a change of it: `once`, `every` so many minutes,
 * `days`, one time of day on set days of the week, or `cron`, any other cron expression.
 */
export type RoutineScheduleKind = "once" | "every" | "days" | "cron";

/**
 * A part of what a bot goes by, as the engine keeps who changed it: `name` for a skill or a file it
 * was given; `rules` its rules, `allowed` what it may do without asking, `asking` Ask before changes.
 */
export type BotChangedPart = {
  what: "instructions" | "job" | "memory" | "skill" | "file" | "rules" | "allowed" | "asking";
  name?: string;
};
/**
 * The last change of a part, for the owner; `by` absent when it isn't known who made it. With `run`
 * only that it came during a run is known, and `run.by` is who started it; with `outside` only that
 * it came while no run went.
 */
export type BotChange = BotChangedPart & {
  at: number;
  /** It is gone since. */
  removed?: boolean;
  by?: { name?: string; owner?: boolean; you?: boolean };
  run?: { by?: { name?: string; owner?: boolean; you?: boolean } };
  outside?: boolean;
  /** For nobody known, the device it came from, when that is known. */
  device?: string;
};
/**
 * What a `bot-changed` line says of some changes: at most two `people` by name and how many `others`,
 * each kind once, with a `count` in place of the names of several, and how many `more` things this
 * app has no name for.
 */
export type BotChangesSaid = {
  people: string[];
  others: number;
  unknown: boolean;
  /** Nobody is known, and all of it came from this one device. */
  device?: string;
  changes: (BotChangedPart & { count?: number; removed?: boolean })[];
  more: number;
  since: number;
  at: number;
};
/** Someone besides the owner who may change a bot. */
export type BotChanger = { name: string; role: "owner" | "manager" };
/** A bot someone else deleted: by whom, or for nobody known from which device, when that is known. */
export type DeletedBot = {
  id: number;
  /** Absent from an engine that can't put a bot back later. */
  botId?: string;
  name: string;
  at: number;
  /** Its folder went too. */
  forGood?: boolean;
  /** Its folder was kept; with neither, it had none any more. */
  folderKept?: boolean;
  by?: string;
  device?: string;
  /** The owner was told of it. */
  told?: boolean;
};
/** Newest first. With `wait`, whether one's folder goes too isn't known yet: read again. */
export type DeletedBots = { bots: DeletedBot[]; wait?: boolean };
/**
 * A deleted bot that can be put back, deleted at `at`: how many routines stay paused then, which
 * team routines of other bots do too, and, to the owner, whether it lost access to their accounts or a Slack or Discord link.
 */
export type RemovedBot = {
  botId: string;
  name: string;
  at: number;
  routines: number;
  teamRoutines?: { bot: string; name: string }[];
  accounts?: boolean;
  links?: boolean;
};
/** Newest first. With `wait`, one may still be going for good: read again. */
export type RemovedBots = { bots: RemovedBot[]; wait?: boolean };

/**
 * A line the engine wrote in a task: `skill-left`, something in a place of the bot's skills left as
 * it was (`in-the-way` at a skill's name, or the `place` itself), with the path in the bot's
 * folder; `skills-left`, how many more a turn left than it named; `bot-made`, the task's bot made
 * the bot `botId`, given the job `job` (cut, `jobCut`), or as a copy of the bot then named
 * `copyOf`, which `makeId` undoes; `bot-renamed`, the
 * task's bot renamed itself, which `renameId` undoes. `undone` once the record says so.
 */
export type EngineLine =
  | {
      kind: "branched-from";
      taskId: string;
      messageId: string;
      title: string;
      state: "open" | "archived" | "gone" | "unlisted";
      earlier: boolean;
    }
  /**
   * `fresh-start`: what is above it was brought over from `product`; `at` is when. `goesOn`: the bot
   * is given the last of it; else it can read it.
   */
  | { kind: "fresh-start"; product: ImportProduct; at: number; goesOn?: true }
  | { kind: "skill-left"; reason: "in-the-way" | "place"; name: string | null; path: string }
  | { kind: "skills-left"; count: number }
  /**
   * `tools-shadowed`: the bot's program `agent` has another tool server under the engine's own
   * tool server's name, so the bot can't use the engine's tools. Once an agent session.
   */
  | { kind: "tools-shadowed"; agent: "claude" | "codex" }
  /** `folder-tools-off`: the connected tools the bot's folder brings stay off while it asks first. */
  | { kind: "folder-tools-off" }
  /** `folder-asks-each`: it asks about every command, for its folder's own settings. */
  | { kind: "folder-asks-each" }
  /** The bot that couldn't use Google. No account, address or grant travels with this line. */
  | { kind: "google-access"; botId: string; botSequence: number }
  /** `folder-settings-off`: it works without those, and `missing` and `skills` of its folder. */
  | {
      kind: "folder-settings-off";
      missing: readonly ("helpers" | "commands" | "tools" | "plugins")[];
      skills?: "some" | "all";
    }
  /**
   * `blocked`: the bot's rules refused one of its calls: `what` it would have done, in plain words,
   * and the `rule` that refused it as the engine names it (`no mcp__mail__send`, `only habits.md`).
   */
  | { kind: "blocked"; what: string; rule: string }
  | {
      kind: "bot-made";
      botId: string;
      name: string;
      makeId: string;
      job: string;
      jobCut: boolean;
      copyOf?: string;
      undone: boolean;
    }
  | {
      kind: "bot-renamed";
      botId: string;
      renameId: string;
      from: string;
      to: string;
      undone: boolean;
    }
  /**
   * `routine-changed`: the task's bot changed its own routine `checkInId`, named `name` then: it
   * `paused` or `resumed` it, changed its `schedule` or its `message`, or `removed` it.
   * `undoRoutineChange` naming the line's message, `messageId`, puts it back while the change is
   * still the routine's last; a removed one only until `until`. `undone` once the record says so.
   * `kinds`, on a change of its schedule that changed its kind: the kind it had and has now.
   */
  | {
      kind: "routine-changed";
      checkInId: string;
      changeId?: string;
      messageId: string;
      name: string;
      change: "paused" | "resumed" | "schedule" | "message" | "removed";
      until?: number;
      kinds?: { from: RoutineScheduleKind; to: RoutineScheduleKind };
      undone: boolean;
    }
  /**
   * `bot-changed`: what others changed of what the bot `botId` goes by, said once, to the owner's
   * devices alone. `people` by name; `unknown` when some of it is from nobody known. `runs` are
   * those of which only that they came during runs is known, by the `people` who started the runs;
   * with those alone, `people` and `changes` are empty. With `outside`, all of it came while no run
   * went. The first change was at `since`, the last at `at`.
   */
  | ({
      kind: "bot-changed";
      botId: string;
      runs?: BotChangesSaid;
      outside?: boolean;
    } & BotChangesSaid)
  /**
   * `skill-learned`: the task's bot made (`made`) or changed (`changed`) its own skill `name` in a
   * turn; `undoLearnedSkill` naming `changeId` archives it. `undone` once the record says so.
   * `noUndo` when there is none: Undo could not bring all of it back.
   */
  | ({
      kind: "skill-learned";
      botId: string;
      changeId: string;
      name: string;
      change: "made" | "changed";
      noUndo?: true;
      undone: boolean;
    } & MadeInRun)
  /**
   * `brief-proposed`: the task's bot proposed a brief on a schedule: its `days` (0 Sunday to 6
   * Saturday, in order), `time` (HH:MM) in `timeZone`, and `phone` when the bot chose. It schedules
   * nothing; the person turns it on from its card. `routineId` and `change`: the task's brief
   * routine and its last change when proposed, for a change to it; null for a new one. `receipt`:
   * what a press on this card wrote, kept by the engine once it took that write; null until then.
   */
  | {
      kind: "brief-proposed";
      botId: string;
      proposalId: string;
      routineId: string | null;
      change: string | null;
      days: number[];
      time: string;
      timeZone: string;
      phone: boolean | null;
      receipt: ProposalReceipt | null;
    }
  /**
   * `bot-team-proposed`: the task's bot proposed the bot team `team`, or with `teamId` that change
   * to the one it read at `revision`. No team changed; a person saves it from its card. `receipt`:
   * what that save wrote, kept by the engine in the same write; null until then.
   */
  | {
      kind: "bot-team-proposed";
      botId: string;
      proposalId: string;
      teamId: string | null;
      revision: number | null;
      team: ProposedBotTeam;
      receipt: BotTeamReceipt | null;
    }
  /**
   * `bot-proposed`: the task's bot suggested a new bot, its `name` and the whole of its `job`. No bot
   * was made; a person makes it in New bot, opened from its card. `receipt`: the bot that Create
   * made, kept by the engine in the same write; null until then. Its creation time distinguishes
   * it from a later bot with the same id. Older clients kept only the name and id.
   */
  | {
      kind: "bot-proposed";
      botId: string;
      proposalId: string;
      name: string;
      job: string;
      receipt: { botId: string; name: string; createdAt?: number } | null;
    }
  /**
   * `runs-on-changed`: the task's bot moved the bot `botId` (named `bot` then) from `from` to `to`
   * with its Clawtrate tool; `undoRunsOn` naming `changeId` puts `from` back while the bot still
   * runs on `to`. `undone` once the record says so.
   */
  | {
      kind: "runs-on-changed";
      botId: string;
      changeId: string;
      bot: string;
      from: RunsOnSide;
      to: RunsOnSide;
      undone: boolean;
    }
  /**
   * `subscription-added`: the task's bot added the named subscription `subscriptionId`, `name`, of
   * `agent` with its Clawtrate tool. `undoSubscriptionAdd` naming `addId` removes it while it is
   * neither signed in nor used. `undone` once the record says so.
   */
  | {
      kind: "subscription-added";
      subscriptionId: string;
      addId: string;
      agent: string;
      name: string;
      undone: boolean;
    }
  /**
   * `subscription-checked`: an agent's subscription was signed in while the task's bot waited, on a
   * page the bot opened or on one already open (`signed-in`), or the bot read its models again
   * (`models`), and the look after found it signed in, listing `models` models.
   * `subscription` is the part of its name after its plan's then: a named one's name, or the
   * agent's own's beside another ("Plus"); null for the agent's own alone.
   */
  | {
      kind: "subscription-checked";
      check: "signed-in" | "models";
      agent: string;
      subscription: string | null;
      models: number;
    }
  /**
   * `bot-setting-changed`: the task's bot changed its own job (`job`, the new job as a line shows
   * it, cut when `jobCut`) or its instructions, or turned Ask before changes on (`asking`);
   * `undoBotSetting` naming `changeId` puts back what was there. `undone` once the record says so.
   */
  | ({
      kind: "bot-setting-changed";
      botId: string;
      changeId: string;
      setting: "job" | "instructions" | "asking";
      job?: string;
      jobCut?: boolean;
      undone: boolean;
    } & MadeInRun)
  /**
   * `mac-view-only`: the task's bot changed itself to View only in Computer use (`Bot.macLevel`);
   * `undoMacLevel` naming `changeId` puts back what was there. `undone` once the record says so.
   */
  | ({ kind: "mac-view-only"; botId: string; changeId: string; undone: boolean } & MadeInRun)
  /**
   * `asking-turned-off`: a person turned the task's bot's Ask before changes off on the card it
   * asked with: the engine's owner, or a device not marked as theirs, by its name `device`.
   */
  | { kind: "asking-turned-off"; botId: string; by: "owner" | "device"; device?: string }
  /**
   * `bot-moved`: the bot moved here from the computer called `from` then, where it keeps working,
   * with these `permissions`, or on the agent named `decides`, which decides by itself when it asks;
   * with `rules` or an Ask first list of its own, and so many `routines` on.
   */
  | {
      kind: "bot-moved";
      botId: string;
      from?: string;
      permissions: "full" | "ask";
      decides?: string;
      rules?: true;
      routines: number;
      /** Its agent, where its runs don't start yet: it can't ask before changes there. */
      notYet?: string;
      /** Beside it: that computer doesn't allow full access either. */
      limited?: true;
      /** Beside it: whoever reads this can't change the bot. */
      others?: true;
    }
  /**
   * `run-setting-changed`: the task's bot changed how hard it thinks (`effort`), from the level
   * it had or the effort menu showed then (`from`) to `to`, or turned its own fast mode off
   * (`fast`, with neither); `undoRunSetting` naming `changeId` puts back what was there. `undone`
   * once the record says so: `from` is then the level that applies since, left out where its model
   * offers none. `back` is the level Undo sets, left out where none was set: the engine refuses one
   * the bot's model doesn't offer (`BotBinding`'s `levels`).
   */
  | ({
      kind: "run-setting-changed";
      botId: string;
      changeId: string;
      setting: "effort" | "fast";
      from?: string;
      to?: string;
      back?: string;
      undone: boolean;
    } & MadeInRun)
  /**
   * `accounts-ended`: with a team, words that aren't known to be the owner's came into their chat,
   * so its bot can't use their connected accounts there any more: a message, or with `answered` an
   * answer typed to a question. `name` is who wrote them, as they were called then; `device`, for a
   * paired device that wasn't marked as the owner's, what it is called, with `mark` once it is
   * (`done`) or while they can mark it (`can`). Neither for several people, or when the engine
   * doesn't say. While it can't be marked, `works` says where a new chat has the accounts: with
   * this device (`here`), or only with one that is marked (`marked`); without it, with none yet.
   */
  | {
      kind: "accounts-ended";
      name?: string;
      device?: string;
      mark?: "can" | "done";
      works?: "here" | "marked";
      answered?: true;
    }
  /**
   * `run-stopped`: with a team, who stopped the run `turnId`: the owner (`owner`), or the person
   * `name` was then, with `you` when it was this person. Its item has no time: it belongs to the
   * run.
   */
  | { kind: "run-stopped"; turnId: string; name?: string; owner?: true; you?: true };

/**
 * What a press on a proposal's card wrote (`brief-proposed` `receipt`): a brief turned on, or the
 * chat's brief changed, to these days (0 Sunday to 6 Saturday, in order) at `time` (HH:MM) in
 * `timeZone`. The engine writes it once, in the same write as the routine's, and never again.
 */
export type ProposalReceipt = {
  did: "turned-on" | "changed";
  days: number[];
  time: string;
  timeZone: string;
};

/**
 * What a bot ran on or runs on, as a `runs-on-changed` line says it: the agent, the subscription
 * (the part of its name after its plan's, as on a `subscription-checked` line), the model (its name; null for the agent's own
 * choice) and the effort, each with the id the engine names it by.
 */
export type RunsOnSide = {
  agent: string;
  subscriptionId: string;
  subscription: string | null;
  modelId: string | null;
  model: string | null;
  effort: string | null;
};

/** A reply's reference to the message it answers, as the gateway stores it (F-067). */
export type ReplyReference = {
  /** The gateway's id of the message replied to. */
  id: string;
  /**
   * The gateway's preview of its text (`replyToPreview.text`, or else the message history
   * attached, `replyToMessage.message`), or null.
   */
  text: string | null;
  /** Who wrote it, as the gateway labels them (`replyToPreview.senderLabel`), or null. */
  sender: string | null;
};

/** One emoji's reactions on a message, as the gateway counts them (F-283). */
export type MessageReaction = {
  emoji: string;
  count: number;
  /** True when this connection's own person is among those who reacted with it. */
  mine: boolean;
  /**
   * On the engine, with a team: the first few others who gave it, by name
   * (`MAX_REACTION_NAMES`). Absent when nobody else did.
   */
  others?: PersonShown[];
};

/** One open task: its durable transcript plus its live runs and outgoing messages. */
export type Transcript = TaskActivity & {
  sessionKey: string;
  status: "loading" | "ready" | "error";
  items: TranscriptItem[];
  error: string | null;
  hasMore: boolean;
  /**
   * The history shown begins inside a run whose start, the message that began it, was not read
   * (#1670): the earlier pages it took were more than a read reads, one failed, or what they held
   * would not fit what a transcript keeps. Present and true only then.
   */
  startsInRun?: true;
  /**
   * The task has history before what is shown that this conversation keeps no more of (#1670):
   * the page before it, with the start of the run it begins in, would pass what a transcript keeps
   * or what a read reads. Present and true only then.
   */
  earlierLimit?: true;
  /**
   * With `earlierLimit`: the page before what is shown can be read all the same (`loadEarlier` with
   * a `way`), and what is farthest from it is let go.
   */
  readsBack?: true;
  /**
   * Messages between two parts shown were let go: the first item below them, empty when none below
   * is drawn. Above it is what the reader reads, from it on the newest messages, which always stay.
   */
  gapBefore?: string;
  /**
   * Text of the task's active run, before it lands in history. Derived from
   * `runs`; kept for views that only draw one streaming bubble.
   */
  live: { runId: string; text: string } | null;
  /**
   * On the engine, while a run of the task goes on: what that run began on, whatever its bot or task was
   * changed to since. Its subscription by the engine's id for it (an account's `subscription`), the
   * computer it runs on when that isn't the engine's own, by the engine's id for it (`Bot.worksOn`),
   * and whether it runs fast. Each is not there where the engine doesn't say.
   */
  running?: {
    runId: string;
    subscription?: string;
    worksOn?: string;
    fast?: boolean;
  };
  /** Recipient runs that this task's bot-to-bot sends name, where this connection saw them. */
  linkedRuns: Record<string, LinkedRun>;
  /** Messages from other sessions in this task's history (inter-session provenance). */
  interSession: InterSessionMessage[];
  /**
   * The gateway's current map from a tool-server tool's effective name to its
   * server and tool, as `tools.effective` reports it for this task. Evidence
   * of a call's tool before its result only: the gateway rebuilds it from the
   * current catalog, which need not be the one a running attempt captured, and
   * a result's own `details` overrule it.
   */
  mcpTools: Record<string, McpToolIdentity>;
  /**
   * The built-in and plugin tools `tools.effective` lists for this task, by
   * effective name: a general card of one of these folds by its name (8.3).
   * Absent until the inventory is read.
   */
  builtinTools?: string[];
  /**
   * Whether this task's bot has the gateway's tool for starting a task (`sessions_spawn`), from
   * the same `tools.effective` read, with the gateway's reason when it hasn't. Absent until read.
   */
  startTasks?: StartTasks;
  /**
   * The bot's workspace root, as the gateway names it (`agents.files.list`
   * `workspace`): an absolute path is a memory note only inside it (8.2).
   * Absent or null when the gateway has not said; nothing is inferred then.
   */
  workspaceRoot?: string | null;
  /**
   * On the engine, the computer its bots run on (`ConnectionState.computer`): where a command that
   * names no host ran. Absent on a gateway, where that is the gateway's host.
   */
  runsOn?: string;
  /**
   * The reactions on the messages this transcript shows, by the gateway's message id
   * (`session.reactions.list`, then `session.reaction` events). Absent until read.
   */
  reactions?: Record<string, MessageReaction[]>;
  /** Paths of fields cut to their bound that no item beneath records itself. */
  cut?: string[];
  /** Epoch ms of the latest successful history load. */
  loadedAt: number | null;
  /**
   * On the engine, the task's calls its messages were said in, any started among them and the one
   * on, oldest first, at most `MAX_TASK_CALLS`, the newest. Absent when there are none, and on an
   * engine from before calls.
   */
  calls?: TaskCall[];
  /**
   * On the engine, followed on this connection and its follow not answered yet: what it holds is
   * from before the connection came back. Absent once answered, and on a gateway.
   */
  behind?: true;
  /**
   * The task's row as the list held it when this history was asked for: the history holds
   * whatever made that row (`historyHoldsRow`). Absent until the first read.
   */
  listedAs?: ListedRow;
};

/** A task's list row, as far as a read of its history is checked against it. */
export type ListedRow = { updatedAt: number | null; preview: string | null };

/**
 * The quiet lines a task's history ends with (`quietEnd`, F-560, F-590). `readFrom`: the time a
 * viewer must have read the task at to have read it through, 0 for any read, null for none.
 * `shown`: the latest text before them, its preview in a list; null when none was read.
 */
export type QuietEnd = { readFrom: number | null; shown: string | null };

/**
 * A read of a task's last rows on the gateway `gatewayId`, asked for while the
 * list held this row, and the quiet lines it ended with, or null when it didn't end with any or the
 * read failed.
 */
export type QuietTail = ListedRow & { gatewayId: string; end: QuietEnd | null };

/** Loading bots and tasks after each connect, separate from the socket's own state. */
export type DiscoveryState = {
  status: "idle" | "loading" | "ready" | "error";
  /** Set when a read failed; data from earlier successful reads is kept. */
  error: string | null;
  /** The gateway's own words for the failure, when `error` says it plainly; null otherwise. */
  detail: string | null;
  /**
   * True when the gateway reported more tasks than the client loaded. On an engine the others are on
   * their way then: `status` is `loading` and `tasksRead` null until they came.
   */
  partial: boolean;
  /** Where the task list shown was read (`ReadStamp`); null before the first list. */
  tasksRead: ReadStamp | null;
  /** Where the bot list shown was read; null or absent before the first list. */
  botsRead?: ReadStamp | null;
};

/**
 * A machine bots work on, as the engine says it: when it was last heard from, and, while it is
 * connected, each agent there with the state of its own sign-in there. A bot works there only on
 * one signed in there, never on a sign-in of the engine's computer that shares its name.
 */
export type WorkMachine = {
  id: string;
  name: string;
  connected: boolean;
  lastSeenAt: number;
  agents?: {
    agent: string;
    state: EngineAgent["state"];
    /**
     * What of a bot's Ask first list Clawtrate there is too old for, though that agent asks about it
     * on a newer one: "connected" tools, "shell" or "web".
     */
    tooOldToAsk?: string[];
  }[];
  /**
   * The agents whose bots can't ask before changes there yet (`EngineAgent.asksNotYet`), as it last
   * said, also while it is away. `limited`: it doesn't let a bot have full access either.
   */
  asksNotYet?: { agents: string[]; limited?: true };
  /** This connection and the most bots it may bring now. Older engines omit this. */
  moveLink?: { id: string; bots?: number };
  /** It brings its own engine's bots to this one now; an older engine never says so. */
  bringing?: true;
  /**
   * Whether a bot there can send a file from there: false while its Clawtrate is too old. Absent
   * until it has said, and from an older engine.
   */
  sendsFiles?: boolean;
  /** This engine can duplicate a bot on its work computer. */
  canDuplicate?: true;
  /**
   * Each computer joins with a code of its own: two have connected as this one, `connected` or not,
   * so its bots' runs wait until it is removed.
   */
  twoConnected?: true;
  /**
   * The models its programs last said they list, each agent's own default first: what a bot there
   * chooses from (`modelsThere`), also while it is away. Absent until they are read.
   */
  models?: CatalogModel[];
};

/** A machine's sidebar. Only the focused engine supplies the rest of the window's state. */
export type BotHome = {
  id: string;
  /** What it is called here: `called`, else its own name, with a short code when two share one. */
  name: string;
  /** Another computer's own name in full: the one `ssh` reaches it by, or its engine says. */
  ownName?: string;
  /** `ownName` as a screen says it: without `.local`, unless another computer reads the same. */
  ownShown?: string;
  /** The name the person gave it here, while they have one for it. */
  called?: string;
  kind?: "here" | "code" | "ssh";
  /** This connection by code is still only in memory. */
  unsavedPairing?: true;
  /** This Mac's background engine, listed beside the app's own (#4124). */
  thisMac?: true;
  current: boolean;
  connected: boolean;
  /**
   * Its engine ended this device's session, or its removal there didn't finish. It is listed as
   * not connected, with no bots and no retry, until it is connected again: over SSH, or by a new
   * setup code.
   */
  ended?: true;
  /** That session ended because another engine answers there now: the app saw that engine's id. */
  replaced?: true;
  /** Not `connected`: its engine didn't show its key (`WaitGaveUp`). Its bots stay listed. */
  keyFound?: KeyFound;
  /** SSH couldn't open this computer's key without its passphrase. */
  passphrase?: true;
  /**
   * Not `connected` yet, and nothing for the person to do: a setup code just made its session, and
   * the host still tries that session's first connection; or its engine is connected, and its bots,
   * shown as they were last read, are still being read.
   */
  connecting?: true;
  gatewayId?: string | null;
  /** The engine it was last let in to, by its id, where `gatewayId` says none: ended, or offline. */
  engineId?: string;
  /** `tasksByBot` is its engine's own list, read since it connected. */
  tasksRead?: true;
  /** False when the window alone knows which replies were read on this computer. */
  canOperate?: boolean;
  /** Its engine's version, as that engine says it, while it is connected. */
  engineVersion?: string;
  /** Where that engine's own update stands, as `engineUpdate` says it where the bots live. */
  engineUpdate?: EngineUpdateState;
  bots: Bot[];
  /** This person makes no bot there (`ClawtrateState.cantMakeBots`). */
  cantMakeBots?: true;
  tasksByBot: Record<string, Task[]>;
  sidebar?: SidebarState;
};

/**
 * What the engine says of T3 Code on its computer: whether it is there, and why this connection may
 * not turn it on or off for the bots, in the engine's words. Null from an engine that has none of it.
 */
export type T3CodeLook = { found: boolean; why?: string } | null;

export interface WidgetSummary {
  id: string;
  botId: string;
  taskId: string;
  appId?: string;
  widget: ShownWidget;
  madeAt: number;
}

export type ClawtrateState = {
  connection: ConnectionState;
  /** Stable across reconnects, including when this is the only home. */
  botHomeId?: string;
  /** Includes the focused home when there is more than one. */
  botHomes?: BotHome[];
  /** Another device was marked as the owner's own: said once, then dismissed. */
  deviceMarked?: MarkedNotice;
  /** A press paired anew with that computer's engine, as its key was another: said once. */
  newEngine?: { id: string; name: string };
  /** The computer in use was added just now, with devices marked already: said once, then dismissed. */
  markedAlready?: AlreadyNotice;
  /** Another device joined as this person: said until they close it or the device is gone. */
  deviceJoined?: JoinedNotice;
  /** Only this desktop's cancelled joins. An unlisted computer may have no known name. */
  pendingRemovals?: { homeId?: string; computer?: string }[];
  computerUseUndo?: ComputerUseUndo;
  discovery: DiscoveryState;
  bots: Bot[];
  tasksByBot: Record<string, Task[]>;
  /**
   * The tasks in which a run ended or a request opened before the engine's newest list that named
   * any, and since the one before it: another array each time. Their rows alone can look as before.
   */
  taskNews?: readonly string[];
  transcripts: Record<string, Transcript>;
  /**
   * Pending approvals no followed task can show yet: the asking session is not
   * open, and no open task is known to have spawned or messaged it. Kept, with
   * their origin, until a task they belong to is known or the gateway settles
   * them; at most `MAX_UNROUTED_APPROVALS`.
   */
  unroutedApprovals: ApprovalCard[];
  /** Pending approvals not kept because `unroutedApprovals` was full; a list read brings them back. */
  unroutedApprovalsOmitted: number;
  /** Task creations this client has asked for and not yet seen settled (`TaskCreation`). */
  creations: TaskCreation[];
  /**
   * The gateway's provider accounts as each bot sees them, the sign-ins it
   * can start, each bot's binding and lock evidence, and the sign-in and bot
   * creation under way (`accounts.ts`). Read when a screen asks
   * (`refreshAccounts`). Holds no credential and nothing the person typed.
   */
  accounts: AccountsState;
  /**
   * The gateway's scheduled jobs, check-in jobs left out (`routines.ts`): read
   * on every connect from `cron.list` and kept current by the `cron` event.
   */
  routines: RoutinesState;
  /**
   * A secondary alarm: roughly what the state takes, against the arithmetic
   * bound of `state-bounds.ts`. The bound holds by construction; `near` only
   * says it is being approached.
   */
  retention: { estimated: number; bound: number; near: boolean };
  /**
   * The "Turn time limit" in minutes: a run this client started fails at it, and the client
   * aborts it (F-100). Clawtrate's own wall-clock limit, kept by the host; 50 by default.
   */
  turnLimitMinutes?: number;
  /** Saved for this computer, including when no bot was created. Older engines can only set it. */
  freeModelChoice?: "chosen" | "legacy";
  /** On the engine, whether its owner lets its bots use T3 Code; absent while never on here. */
  t3Code?: boolean;
  /** On the engine, each agent's program on its computer, as the engine last looked at it. */
  engineAgents?: EngineAgent[];
  /** On the engine, to a connection that manages it: the machines bots work on. */
  workMachines?: WorkMachine[];
  /** On such an engine, only once it says its bots can work on one: nothing offers that before. */
  botsElsewhere?: true;
  /** With a team, this person makes no bot on this engine, also where it has none yet. */
  cantMakeBots?: true;
  /**
   * On an engine an update just started, which runs nothing until that update has seen it stay up:
   * a message sent meanwhile waits there.
   */
  runsHeld?: true;
  /** The engine holds a bot to what the person saw (`ReviewedStart`); absent from one before that. */
  reviewsStarts?: true;
  /** This connection may preview a project on this engine for New bot. */
  projectFolders?: true;
  /** On the engine, the import running there, while one runs. */
  engineImport?: EngineImport;
  /** A hint to read the result when no progress reached this window. */
  lastEndedImportId?: string;
  /** On an engine that moves this computer's bots to another it joined: whether it has, and the move. */
  engineWork?: EngineWork;
  /**
   * On an engine that was copied from another computer (#7319). `state` while its bots don't work
   * there: `asking` until the person has said whether they do, or `not-here` after a no; it is read
   * only then. `from`, to this computer's own app: the id of the engine it was copied from, and
   * whether `phones` were connected to that one.
   */
  engineCopied?: { state?: "asking" | "not-here"; from?: string; phones?: true };
  /** To a connection that may change settings, on an engine where a device waits: those waiting. */
  joining?: Joining;
  /**
   * On an engine whose people this device may read (`listPeople`): another number says the list may
   * read otherwise now. Absent anywhere else, and Settings then has no People.
   */
  people?: number;
  /** Whether the engine had a team when it sent the current bot list. Unknown before that read. */
  hasTeam?: boolean;
  /** On the desktop app: a bot on another computer asks for a change to its computers. */
  computerAsks?: ComputerAsks;
  /** On the engine, to its owner alone: the Google accounts and what each bot may do on them. */
  connections?: ConnectionsState;
  /** On the engine, to an Owner: Slack and Discord, where the engine offers them (`ServiceLinksState`). */
  serviceLinks?: ServiceLinksState;
  /** On an engine that keeps them, the bot teams, in the order they were made. */
  botTeams?: BotTeam[];
  /** On an engine that keeps them, the apps this person may see (`apps.ts`), in the order they were made. */
  apps?: AppSummary[];
  removedAppsWithoutBot?: true;
  widgets?: WidgetSummary[];
  /** On the engine, its own update from the app (`EngineUpdateState`). */
  engineUpdate?: EngineUpdateState;
  /**
   * "Show external channel chats": whether `tasksByBot` lists chats that came in
   * through Discord, Telegram and other channels. Off by default, kept by the host.
   */
  showChannelChats?: boolean;
  /**
   * "Show sessions from other tools": whether `tasksByBot` lists sessions an API client, a
   * scheduled run or another tool opened with a bot (`Task.otherTool`). Off by default, kept by
   * the host.
   */
  showOtherToolSessions?: boolean;
  /**
   * "Show the gateway's own bot": whether the gateway's default bot is listed beside the
   * others (`gateway-bot.ts`). Off by default, kept by the host.
   */
  showGatewayBot?: boolean;
  /**
   * The rail's arrangement as the gateway keeps it for this user (`sidebar.ts`):
   * pinned bots, sections, hidden bots and the manual order. Absent where a host
   * does not read it.
   */
  sidebar?: SidebarState;
  /**
   * Tasks with a `needs_` question still open after the gateway's wait (`open-questions.ts`): a
   * hint for the list, kept with the gateway (`kept: "gateway"`) or on this device; null until read.
   */
  openQuestions?: { kept: "gateway" | "device" | null; open: OpenQuestion[] };
  /**
   * Get help with no model (`diagnostics.ts`, #1649): the checks of the connection, the gateway
   * and this computer, and the one repair, while the panel is open; absent or null otherwise.
   */
  help?: HelpState | null;
  /**
   * Warning budgets as the gateway keeps them for this person, each one's count
   * for its current period, and the limits providers report (`usage.ts`).
   * Absent where a host does not read them.
   */
  usage?: UsageState;
  /**
   * Names bots wrote for themselves (`bot-names.ts`): one line each in that bot's conversation,
   * what happened and Undo. Absent until the first.
   */
  botNames?: NameLine[];
  /**
   * The record of changes as last read from the gateway, for Undo in a bot's settings; absent
   * when this connection has none to read.
   */
  botNameRecord?: { stamp: GatewayStamp; changes: NameRecordChange[] } | null;
  /**
   * Bots the Main Bot made with the person (`bot-requests.ts`): one line each in its conversation,
   * "Made <Bot>" with Open and Undo, or why none was made. Absent until the first.
   */
  botRequests?: NewBotLine[];
  /**
   * The runs whose request for a new bot was judged, by gateway (`bot-requests.ts`): each is acted
   * on once, ever, whatever became of its line. The latest `MAX_JUDGED_RUNS`.
   */
  botRequestRuns?: { gatewayId: string | null; run: string }[];
  /**
   * Updating OpenClaw from Clawtrate (`openclaw-update.ts`): the run followed, the press being
   * sent, and why the gateway can't update itself. Absent until the first.
   */
  openclawUpdating?: OpenClawUpdateState;
  /**
   * On a connection that doesn't write, the reads of the last rows of tasks whose preview may be a
   * quiet line and whose history isn't held, by task: each for the row it was
   * read for. Gone with the rest of the state when the host is pointed at another gateway.
   */
  quietTails?: Record<string, QuietTail>;
  /**
   * Devices waiting for approval, as an admin connection lists them, or a notice of them on a
   * connection without admin (`device-approval.ts`). Absent until the first hello.
   */
  deviceRequests?: DeviceRequestsState;
  /** Paths of fields cut to their bound that nothing beneath records itself. */
  cut?: string[];
};

/**
 * What a run read before it wrote a bot's name, when its steps say: a web page, a file (the bot's
 * own IDENTITY.md included), another conversation's history or results, a tool's output, or the
 * files the person's message carried.
 */
export type NameSource = "web" | "file" | "conversation" | "tool" | "attachment" | null;

/**
 * Whose a rename was, as the device that applied it judged it (`judgeRename`), and as every device
 * shows it: shown to be the person's own ask (`person`); written by the run, but not shown to be
 * the person's (`bot`); or picked up from the file with no write by the run seen (`file`).
 */
export type NameWhose = "person" | "bot" | "file";

/**
 * A bot's IDENTITY.md named it otherwise than the gateway's config did (F-552): one line in that
 * bot's conversation, saying what happened, with Undo (`bot-names.ts`).
 */
export type NameLine = {
  botId: string;
  /** The name before and the name the bot wrote, made plain (`plainName`). */
  from: string;
  to: string;
  /** Where the file was read (`gatewayStamp`): Undo sends only there. */
  stamp: GatewayStamp;
  /** The record's tag for the run (`runTag`), naming its change in the record of changes. */
  run: string;
  whose: NameWhose;
  source: NameSource;
  /**
   * `found`: after a run the bot's identity file names it `to`, but nothing shows the run wrote
   * it; the line offers the rename by hand (`renameBot`).
   */
  status: "renaming" | "renamed" | "undoing" | "undone" | "not-done" | "failed" | "found";
  /**
   * Why a rename wasn't made: a name another bot has, a name before that another bot has too (so
   * Undo couldn't put it back), the day's limit, no room, no admin, no record.
   */
  reason: "taken" | "claimed" | "shared" | "limit" | "full" | "no-admin" | "no-record" | null;
  /** After Undo: the bot's name as the gateway's bot list gave it back, or null before. */
  after: string | null;
  error: string | null;
};

/** One change in the record of changes on the gateway (`users.prefs`): a bot's name only. */
export type NameRecordChange = {
  bot: string;
  field: "name";
  from: string;
  to: string;
  at: number;
  run: string;
  whose: NameWhose;
  source: NameSource;
  /** The record's tag for IDENTITY.md as it was read (`runTag` of its text): what Undo declines. */
  file: string;
  /** When the bot list confirmed the rename; a claim without it never landed, as far as known. */
  done?: number;
  /**
   * How far a rename that writes its file and its settings apart got:
   * `file` until its file is known to name it, `settings` from then on. Absent in a change an
   * earlier build made with one request, whose bot list alone says whether it landed.
   */
  step?: "file" | "settings";
  /** When Undo put the name back, from any device. */
  undone?: number;
};

/**
 * A task creation the user asked for. Kept from before `sessions.create` is
 * sent until the gateway's answer is known, so a request that times out is
 * neither lost nor sent twice: it is checked again with the same idempotency
 * key, which the gateway answers with the original outcome.
 */
export type TaskCreation = {
  /** Also the `idempotencyKey`. */
  id: string;
  botId: string;
  text: string;
  label: string | null;
  /**
   * `creating` while the request is out; `checking` when the answer did not
   * come and the same gateway start is being asked again with the same key;
   * `failed` when the gateway refused it (retry or dismiss); `unknown` when
   * nothing establishes whether it happened (dismiss, or the user's own retry,
   * which may create a second task: `error` says so); `created` once the task
   * exists.
   */
  status: "creating" | "checking" | "failed" | "unknown" | "created";
  /** When it was last asked of the gateway; its key is asked again only within `CREATION_KEY_WINDOW_MS` of it. */
  createdAt: number;
  error: string | null;
  /** The new task, once created. */
  key: string | null;
  /**
   * The `hello-ok.server.bootId` of the gateway start the request went to;
   * null if the hello carried none. The key is asked again automatically only
   * of that same start, which holds its idempotency record.
   */
  gatewayBootId: string | null;
  /**
   * The identity of the gateway the task was asked of, null until it is sent. Its first message is
   * written for that gateway, also when the task is found created after its answer was lost.
   */
  gatewayId: string | null;
};

export const initialConnectionState: ConnectionState = {
  status: "idle",
  gatewayUrl: null,
  gatewayId: null,
  gatewayName: null,
  target: 0,
  serverVersion: null,
  openclawUpdate: null,
  protocol: null,
  scopes: [],
  gatewayRequestedScopes: [],
  canOperate: false,
  canAnswer: false,
  canApprove: false,
  canManage: false,
  deviceId: null,
  pairing: null,
  error: null,
  retryAt: null,
  connectedAt: null,
  hello: 0,
  restart: null,
  paired: false,
  sendLimits: null,
};

export const initialDiscoveryState: DiscoveryState = {
  status: "idle",
  error: null,
  detail: null,
  partial: false,
  tasksRead: null,
  botsRead: null,
};

export const initialState: ClawtrateState = {
  connection: initialConnectionState,
  discovery: initialDiscoveryState,
  bots: [],
  tasksByBot: {},
  transcripts: {},
  unroutedApprovals: [],
  unroutedApprovalsOmitted: 0,
  creations: [],
  accounts: initialAccountsState,
  routines: initialRoutinesState,
  retention: { estimated: 0, bound: 0, near: false },
  sidebar: { status: "unknown", prefs: null },
  openQuestions: { kept: null, open: [] },
  usage: initialUsage,
};

/** What a bot can be allowed to do on a Google account: read Gmail, save drafts, read Calendar. */
export type GoogleAbility = "read" | "draft" | "calendar-read";
export const GOOGLE_ABILITIES: readonly GoogleAbility[] = ["read", "draft", "calendar-read"];

/** Each kind of access the engine keeps for a bot on a Google account, whatever its value. */
export type GoogleCapability = GoogleAbility | "send" | "calendar-change";

/** A Google account the engine's owner connected, as Settings shows it to the owner. */
export interface GoogleAccount {
  id: string;
  address: string;
  state: "connected" | "needs-reconnect" | "disconnected";
  /** The engine has verified its Google identity: only then is any bot offered access. */
  confirmed: boolean;
  /** The abilities its sign-in holds Google's permission for. */
  offered: GoogleAbility[];
  /**
   * What its kept sign-in has permission for while the account isn't connected, so signing in again
   * can start from it: nothing here can be used. Absent on a connected account, or with none.
   */
  held?: GoogleAbility[];
  /**
   * The engine says whether each grant on it still works. Only then does Settings show each bot's
   * switches, counts and Remove; an engine from before says nothing of it.
   */
  grantsKnown: boolean;
  /**
   * One entry for each listed bot with any grant on it, in the bots' order: what the screen and
   * Remove read. Kept by bot, so one bot's grants never push out another's.
   */
  bots: GoogleBotAccess[];
  /**
   * A disconnect Google hasn't confirmed, a sign-in that couldn't be deleted, or a sign-in kept only
   * so it can be removed: no bot can use the account until the owner removes it or signs in again.
   */
  revokePending?: true;
  /** A read on it asks each time, whatever its switch says: several people use the engine. */
  readsAsk?: true;
  /**
   * Each ability its sign-in doesn't hold, as the engine recorded why: `removed` from the account,
   * or asked for and `not-granted`. Absent when there is none, and from an engine that sends none.
   */
  scopeLoss?: { ability: GoogleAbility; reason: "removed" | "not-granted" }[];
}

/** What a Google sign-in can ask Google for: Gmail, or Calendar. */
export type GoogleGroup = "mail" | "calendar";
export const GOOGLE_GROUPS: readonly GoogleGroup[] = ["mail", "calendar"];

/** What the engine offers its owner on this computer for Google (`ConnectionState.google`). */
export interface GoogleOffer {
  groups: GoogleGroup[];
  disconnect: boolean;
}

/**
 * What one Google sign-in asks for: a new account with `groups`, signing in again on an account
 * with `groups`, or adding one group to an account.
 */
export type GoogleSignInAsk =
  | { kind: "connect"; groups: GoogleGroup[] }
  | { kind: "reconnect"; connectionId: string; groups: GoogleGroup[] }
  | { kind: "add"; connectionId: string; group: GoogleGroup };

/**
 * How a Google sign-in ended, as the desktop host says it (`apps/desktop/src/host/google.ts`):
 * never an address, a Google identity or Google's words. `failed` also answers a press refused
 * before it started: another sign-in under way, a page or a computer other than the one asked on.
 * `moved`: nothing was started, since the engine's connection was replaced under the press; the
 * same press on the one drawn next can be taken.
 * With an account, `reviewed` is the engine's list that has it as the sign-in left it: a window whose
 * `ConnectionsState.reviewed` is lower still draws the account from before.
 */
export type GoogleSignIn =
  | { kind: "connected" | "already-connected"; connectionId: string; reviewed: number }
  | { kind: "moved" }
  | {
      kind:
        | "cancelled"
        | "timed-out"
        | "browser-unavailable"
        | "unknown"
        | "failed"
        | "group-unavailable"
        | "account-mismatch"
        | "identity-unavailable"
        | "nothing-granted";
    };

/**
 * Cancel reached the sign-in under way (`ending`): how it ended is that sign-in's own answer, which
 * may still be its account. `failed`: none was under way for that connection.
 */
export type GoogleSignInCancel = { kind: "ending" } | { kind: "failed" };

/** Taking a Google account away: everywhere, asking Google (`disconnect`), or here alone (`forget`). */
export type GoogleRemovalAction = "disconnect" | "forget";

/**
 * The question to show before a removal, as the engine says it now: how many emails wait on the
 * account across every bot and, with exactly one, its bot's name and its subject. `id` answers it,
 * once, from the page that asked.
 */
export type GoogleRemovalQuestion =
  | { kind: "ask"; id: string; waiting: number; email?: { bot: string; subject: string } }
  | { kind: "failed" };

/**
 * What became of a removal (`docs/engine-v2.md`, "Google sign-in"): `cancelled` for a no;
 * `unknown` when the engine's answer was lost after it went, so read the account again before
 * saying what happened; `failed` for a question no longer good, or anything else.
 */
export type GoogleRemoval = {
  kind:
    | "cancelled"
    | "disconnected"
    | "google-unconfirmed"
    | "removed-here"
    | "credential-kept"
    | "unknown"
    | "failed";
};

/** What one bot holds on a Google account. */
export interface GoogleBotAccess {
  botId: string;
  /** Its abilities set to Allow and in effect. Anything else is off. */
  allowed: GoogleAbility[];
  /** Allowed before the bot last changed: refused at use, off until the owner allows it again. */
  renew: GoogleAbility[];
  /**
   * Sending email, which is never allowed, so never in `allowed`: `ask` when each email waits for
   * the person, `stale` when that was set before the bot last changed, and off until the owner
   * sets it again. None: off.
   */
  send?: "ask" | "stale";
  /**
   * It holds some grant there, whatever its value (Allow, a stale Allow or Ask): Remove takes them
   * all. The Ask on drafts that is left once sending is turned off counts as none: it allows nothing.
   */
  stored: boolean;
  /** It can use none of it until the engine can open its settings file, and all of it stays as set. */
  paused?: true;
}

export interface ConnectionsState {
  /** Even before connecting the first account, a read would ask for approval. */
  readsAsk?: true;
  /** The engine's sequence these were read at: a choice made on them is sent with it. */
  reviewed: number;
  accounts: GoogleAccount[];
}

/** One attempt by a bot on an account: never what it read or wrote. */
export interface GoogleActivity {
  id: number;
  at: number;
  botId: string;
  /** Null for a bot since removed or replaced. */
  botName: string | null;
  ability: GoogleAbility;
  outcome: "pending" | "ok" | "blocked" | "asked" | "denied" | "failed";
}

/**
 * One attempt by a bot to send an email from an account, with the outcome the engine recorded; or
 * with `pressedBy`, someone's press on such an email's Send, which was refused.
 */
export type GoogleSendActivity = Omit<GoogleActivity, "ability"> & {
  ability: "send";
  /** With `failed`: Gmail never confirmed it, so the email may have gone. */
  unconfirmed?: true;
  /** Who pressed: the owner's own app, or a paired device by its name, null once it was removed. */
  pressedBy?: "owner" | { device: string | null };
};

/**
 * Slack and Discord in Settings, as the engine says (#4187): what it offers to link, the links it
 * keeps, and the one linking under way. Absent from an engine that offers neither, and then
 * Settings shows neither.
 */
export interface ServiceLinksState {
  /** The engine's sequence these were read at: a change made on them is sent with it. */
  reviewed: number;
  /** The services the engine offers to link now. Empty: none is shown. */
  offered: ChatServiceName[];
  /** False while the engine and the channel service can't reach each other: no link answers. */
  reachable: boolean;
  /** Not reachable because the engine is too old for the channel service: it has to be updated. */
  outdated?: true;
  /** Where Clawtrate is added to a Discord server, so a mention there is heard. */
  addToServer?: string;
  links: ServiceLink[];
  /**
   * The bots that can't be linked now, and why: the id of its agent, such as `codex`, when that
   * can't be held to only answering; `other`, it isn't ready or works on another computer. Any
   * other bot can be.
   */
  cannotLink: { botId: string; why: string }[];
  /**
   * The one linking under way that this device started, or how it ended; null for none. The engine
   * sends it to that device alone: no other device of the person can finish it.
   */
  linking: ServiceLinking | null;
  /** Which linking that is, while it is under way: a Cancel names the one it stands beside. */
  linkingId?: string;
}

/** Where a link answers, by the service's own stable ids and as it names the place. */
export interface ServiceLinkPlace {
  service: ChatServiceName;
  /** The Slack workspace or Discord server. */
  workspaceId: string;
  /** Its name as the service verified it; null when the service didn't give one. */
  workspace: string | null;
  placeId: string;
  /** The channel's name; null for the person's own conversation, or when the service gave none. */
  place: string | null;
  /** The person's own conversation with the app, with nobody else in it. */
  direct: boolean;
  /** `private` only where the service guarantees that the person alone sees a reply. */
  audience: "private" | "shared";
}

/**
 * What a person may change of a link beyond its bot. `use`: whether the bot may use there what it
 * can use in Clawtrate. `read`: whether it may read the linked channel. `place`: which channel is
 * linked, chosen from the list that `read` gives.
 */
export type ServiceLinkOffer = "use" | "read" | "place";

/** One bot linked to one place at a service, by one person. */
export interface ServiceLink extends Omit<ServiceLinkPlace, "placeId"> {
  id: string;
  /** Only on this person's own links: of a private conversation it is the person's own id. */
  placeId?: string;
  botId: string;
  /** Who linked it: null for the person this device is, else the name of another Owner. */
  by: string | null;
  linkedAt: number;
  /** What the engine lets its person change here. Absent from one that says nothing: none of it. */
  offers?: ServiceLinkOffer[];
  /**
   * Whether the bot may use there what it can use in Clawtrate, asking on the person's own device:
   * `off` until they turn it on. `codex`: off, and its agent can't be held to asking. Null outside
   * the person's own conversation, where it is never offered.
   */
  use: "off" | "on" | "codex" | null;
  /**
   * The agent program on the bot's computer is too old for `use`: it can't be turned on, and while
   * it is on a message there ends with that, until the program is updated.
   */
  needsUpdate?: true;
  /**
   * Whether the bot may read the last messages of this one public Slack channel when a question
   * needs them: `off` until the person turns it on. `asking`: turned on, and Slack is open in the
   * browser for its permission. Null everywhere else, where it is never offered.
   */
  read: "off" | "asking" | "on" | null;
  /**
   * Why the last try to turn that on changed nothing, until the next one. `other-account`: it was
   * another account at Slack than the one that linked it.
   */
  readEnded?: "expired" | "admin" | "refused" | "other-account";
  /**
   * Why the bot no longer answers there. `app-removed`, `sign-in-ended`, `permission-missing` and
   * `place-gone` are the channel service's own answers. `moved`: its person linked the place from
   * another engine. `ended`: the service has the link no more and said no reason. `cleanup`:
   * unlinked, and the service hasn't confirmed that the app is gone yet. `unrevoked`: unlinked, and
   * Slack never confirmed the end of the app's sign-in: only removing the app there ends it.
   */
  trouble:
    | "app-removed"
    | "sign-in-ended"
    | "permission-missing"
    | "place-gone"
    | "moved"
    | "ended"
    | "cleanup"
    | "unrevoked"
    | null;
}

/** A public channel the app was added to, as Slack names it. */
export type ServiceLinkChannel = { placeId: string; place: string };

/**
 * Where a message from Slack or Discord, or its reply, stands for the person who linked the bot.
 * `start`: a late message waits for a start. `post`: a reply others would see waits for a yes.
 * `posting`: it is going out. After that what became of it: `uncertain`, it may be there;
 * `ended`, it wasn't posted; `expired`, the service takes it no more.
 */
export type ServiceWaitStands =
  | "start"
  | "post"
  | "posting"
  | "posted"
  | "failed"
  | "uncertain"
  | "ended"
  | "expired";

/** One thing that waits, as the task list tells of it: with no word of the message or the reply. */
export interface TaskServiceWait {
  seq: number;
  stands: "start" | "post" | "posting";
  service: ChatServiceName;
  /** What the place is called there; null when it has no name to say. */
  place: string | null;
  /** The Slack workspace a channel is in, where the engine gave its name. Never of direct messages. */
  workspace?: string;
  /** What distinguishes the linked channel in Settings, without its address. */
  channel?: { linkedAt: number; sameName?: true; server?: string };
  /** When the message got here. */
  at: number;
}

/** What waits, or what became of it, with its words: read for the open task and kept nowhere. */
export interface ServiceWaitCard extends Omit<TaskServiceWait, "stands"> {
  stands: ServiceWaitStands;
  /** The open channel, for the link to it on the card. */
  link?: ServiceLink;
  /** It came in its person's own direct messages there. */
  direct?: true;
  /** The message it is about, as the task's transcript has it. */
  messageId: string;
  /** The turn whose answer it is about; null before a start. */
  turnId: string | null;
  sentAt: number;
  /** Absent before a start. */
  reply?: {
    /** The words exactly as they are posted, unless some are `hidden`. */
    text: string;
    /** This device's own credential is in them, and is kept off the screen: no yes from here. */
    hidden?: true;
    /** The answer's files. `stays`: it can't be sent there. */
    files: { id: string; name: string; stays: boolean }[];
    /** What a yes to these words, files and place names. */
    digest: string;
    /** Some of it is there, though not all. */
    part: boolean;
    /** Why what failed isn't there; null when nothing says why. */
    why: ServicePostFailure | null;
    /** What isn't there can go again. */
    again: boolean;
    /** For how long after this was read, where that ends by itself. */
    againMs?: number;
  };
  /**
   * It waits because the person asked, for an earlier request in the chat, to read the answers with
   * these accounts first. `canAllow`: allowing them for a request there ends that.
   */
  readFirst?: { accounts: string[]; canAllow: boolean };
  /** The bot was given the last messages of the channel, or of the message's thread, to write it. */
  read?: "channel" | "thread";
}

/** Why a reply isn't there, as the channel service says it. */
export type ServicePostFailure =
  | "not-linked"
  | "app-removed"
  | "sign-in-ended"
  | "permission-missing"
  | "place-gone"
  | "too-long"
  | "too-late"
  | "slow-down"
  | "away"
  | "refused";

/**
 * What a person chose on one: `answer` starts a late message, `post` posts a reply, `again` posts
 * what failed once more, and `dismiss` does neither.
 */
export type ServiceWaitDecision = "answer" | "post" | "again" | "dismiss";

/** Where linking stands, one step at a time, from the press or the mention that starts it. */
export type ServiceLinking =
  /** At the service in the browser, until the person allows the app or cancels. */
  | { step: "browser"; service: ChatServiceName }
  /** Waiting for `/clawtrate link` in Discord, or a mention in Slack, in the place they choose. */
  | { step: "command"; service: ChatServiceName; person: string | null }
  /** The place the service verified, for the person to choose a bot and link. */
  | ({
      step: "confirm";
      request: string;
      person?: string;
      /** When the command or mention that chose the place was used; null where none chose it. */
      chosenAt: number | null;
      /** The person mentioned the app somewhere else since: the place stays the first. */
      laterIgnored: boolean;
      /** A bot on another of their computers answers there, and stops once it is linked here. */
      elsewhere?: true;
    } & ServiceLinkPlace)
  /** Confirmed: the engine is making the link. */
  | { step: "linking"; service: ChatServiceName; botId: string }
  /** Made. `appId`: the app's own id at the service, for the way to the person's conversation. */
  | { step: "linked"; service: ChatServiceName; linkId: string; appId?: string }
  /**
   * Ended with no link and nothing changed. `admin`: the workspace's admin has to approve the app
   * first. `expired`: it took too long. `refused`: the service or the engine refused it. `unsure`:
   * no link either, but the bot on another of their computers may have stopped there (`elsewhere`).
   */
  | {
      step: "ended";
      service: ChatServiceName;
      why: "cancelled" | "expired" | "admin" | "refused" | "outdated" | "unsure";
    };
