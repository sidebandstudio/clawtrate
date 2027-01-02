// The one owner of the connection to an engine: it says hello, follows the shell and the open
// tasks, folds what comes into the state, and after a drop reconnects and follows again from the
// sequences it holds. Every command carries an id, so one whose answer was lost is sent again once.
import {
  activeRun,
  createStore,
  initialState,
  isAdministratorCommand,
  MAX_HISTORY_ITEMS,
  newSendId,
  randomId,
  unansweredSend,
  UPDATE_TO_TRY_AGAIN,
  type ClawtrateState,
  type ConnectionSettings,
  type ConnectOptions,
  type JoinWait,
  type OutgoingAttachmentInfo,
  type OutgoingMessage,
  type SendLimits,
  type Store,
  type Run,
  type Transcript,
} from "@clawtrate/core";
import { shownComputer as nameBeside } from "@clawtrate/engine/computer-name";
import { PEOPLE } from "@clawtrate/engine/people";
import {
  ANSWER_TOO_LARGE,
  ENGINE_PROTOCOL,
  isDeviceName,
  isMessageSendId,
  isOffered,
  messageSettleIdOf,
  offeredBy,
  KNOWN_AGENTS,
  type BotAgent,
  type BotPurged,
  type AppSettingsRequest,
  type ClientFrame,
  type ComputersRequest,
  type DevicePaired,
  type MachineModels,
  type Message,
  type Payload,
  type ServerFrame,
  type ServiceLink,
  type ShellBot,
  type ShellSubscription,
  type ShellTask,
  type TaskLink,
} from "@clawtrate/engine/wire";
import {
  monotonic,
  ASK_MS,
  BESIDE_MS,
  PING_AFTER_MS,
  RESTART_RETRY_MS,
  RESUME_MS,
  RETRY_FIRST_MS,
  retryWait,
  SILENT_MS,
  STALL_MS,
  SYSTEM_CLOCK,
  type EngineClock,
} from "./clock.ts";
import {
  computerOf,
  DEVICE_NAME_ERROR,
  DEVICE_SESSION_ENDED,
  refusal,
  welcomed,
  type Welcome,
} from "./fold/connection.ts";
import {
  applyEvents,
  applyLive,
  applyTrying,
  earlierFrom,
  fromSnapshot,
  excerptWithoutOwn,
  hiddenIn,
  runningTurn,
  shownQuotes,
  shownRecord,
  newestPart,
  newestRun,
  olderAgain,
  olderPart,
  onlyNewest,
  PART,
  passedBelow,
  withEarlier,
  withPageAbove,
  withPageBelow,
  withSkipped,
  withoutOwn,
  withoutTrying,
  type EarlierPage,
  type PageBelow,
  type TaskRecord,
  type Way,
} from "./fold/record.ts";
import { accountsOn, foldAccounts } from "./fold/accounts.ts";
import { foldShell } from "./fold/shell.ts";
import { holdsOf, listAfter, type Listed } from "./fold/shell-changes.ts";
import { foldUsage, toldLimits } from "./fold/usage.ts";
import { askedBotOf, isGoing, loadingTranscript, transcriptOf } from "./fold/transcript.ts";
import type { HostClient } from "./host.ts";
import { CameBack, GivenBack, NotAvailable, OutcomeUnknownError, Withdrawn } from "./errors.ts";
import { createModelsThere } from "./machine-models.ts";
import { createBotPictures, type PictureRead } from "./pictures.ts";
import { createEngineUpdates, type EngineUpdates } from "./engine-update.ts";
import { PIN_PATTERN } from "./link.ts";
import { finishSignInStops, forgetSignIns } from "./commands/agents.ts";
import { keepRoutines } from "./commands/routines.ts";
import {
  canRepeat,
  createRequests,
  EngineRefusal,
  NOT_CONNECTED,
  type Committed,
} from "./requests.ts";
import { decodeServerFrame, OPEN, type EngineSocket, type MarkEnd } from "./socket.ts";

/**
 * A message on its way, as it shows until the engine's own is in its task: its words, its files,
 * and where each file's bytes are meanwhile, in the same order: this host's own copy, or the
 * engine's file a take-back left there.
 */
export type Shown = {
  text: string;
  attachments: OutgoingAttachmentInfo[];
  files: readonly ({ content: string } | { fileId: string })[];
  /** The message it replies to, so its thread shows it while it goes. */
  replyToId?: string;
  quotes?: OutgoingMessage["quotes"];
  app?: string;
  /** The call it is said in, so its row shows in that call while it goes. */
  callId?: string;
  /**
   * Sent to wait for the running turn: it shows as waiting, never as a steer. With `holdsQueued`,
   * it goes after this client's messages to the task still on their way, and only if they go.
   */
  queue?: true;
  /** The tasks it links, so taking it back while it waits here gives them back. */
  links?: readonly string[];
  /** The bot it goes straight to (`task.handTo`): it neither steers nor waits for a turn here. */
  handTo?: string;
};

/**
 * The row a message on its way shows in, which the command that sends it names (`command`); `now`
 * when Tell it now ended its wait here, so it goes without `queue`. `over` rejects once it is taken
 * back or given up on, for what it still waits for.
 */
export type Outgoing = {
  readonly id: string;
  readonly now?: true;
  readonly over: Promise<never>;
};

/**
 * How long after its press, by the clock on the wall, a message whose answer a lost connection cut
 * off may still go again by itself. After it, it comes back to the composer.
 */
export const SENDS_ITSELF_MS = 10 * 60_000;
/**
 * One whose connection ended later than that is still looked for in its task this long. An engine
 * asked what became of a message has as long to answer.
 */
const LAST_LOOK_MS = 30_000;
/** How long Take back waits for the engine to say whether the message can still come. */
const TAKE_BACK_MS = 5_000;
/** How many messages that ended here this client remembers the end of (`ended`). */
const MAX_ENDS = 64;

/** Why a message came back to the composer, in the words its person reads (`GivenBack`). */
export const BACK = {
  old: "The connection was gone for more than 10 minutes. Your message is back here.",
  unsure: "It may have arrived. Look in the chat before you send it again.",
  newer: "The connection was lost, and there's a newer message in this chat. Yours is back here.",
  lost: "The connection was lost. Your message is back here.",
  // Its title says it all: only one that can't arrive any more ends so.
  taken: "",
  chatGone: "This chat was deleted.",
  botGone: "This bot was deleted.",
} as const;
const unsure = () => new GivenBack(BACK.unsure, "send-unsure");

/** A person's message from its press until its end here: `over` rejects once `end` gives up on it. */
type Sent = {
  went: { id: string; sends: number };
  /** Settles once its command went out for the first time. */
  out: Promise<void>;
  /** When its time began: its press, or when it first went out, its files up. */
  at: number;
  /** Its files were cut off by a pause: it waits to go again (`goesAgain`). */
  resuming?: true;
  over: Promise<never>;
  ended: boolean;
  end(why: Error): void;
  /** Its answer or its end came: nothing waits for its time any more. */
  settled(): void;
  /** Its connection ended before its answer came. */
  lost(): void;
};

/**
 * A message on its way, in this client only: its row; its command's id and how many times it went
 * out; the message its answer made; and whether the record holds that message now.
 */
type Going = Sent & {
  taskId: string;
  /** The task's bot at the press, to say which of the two was deleted since. */
  botId: string | undefined;
  shown: Shown;
  row: OutgoingMessage;
  /**
   * Whether this client had read its task at the press, the newest message it held then that didn't
   * wait, and the ones that did: each of those stands lower once it goes to its bot (#6307).
   */
  read: boolean;
  after: string | undefined;
  waits: ReadonlySet<string>;
  /** This client's messages to the task pressed before it and still on their way then. */
  before: readonly Going[];
  messageId: string | null;
  arrived: boolean;
  /** The person took it back: it holds back none behind it, whatever its engine can say of it. */
  byPerson?: true;
  /** Settles once it went or its answer was lost, or with why it came back. */
  done: Promise<unknown>;
  /** While it waits here behind the ones before it: it goes now, or never, with why. */
  wait?: (how: "now" | Error) => void;
};

/** A device session's id and the token it says hello with: the app keeps them in its own safe store. */
export interface PairedDevice {
  id: string;
  token: string;
}

/**
 * Another device marked as the owner's own: its id and name as the engine told them, whether the
 * owner's app is on that computer (`app`), and whether it was marked while this device was away,
 * which the engine can tell more than once.
 */
export type DeviceMarked = { deviceId: string; name: string; app: boolean; missed: boolean };

/**
 * Another device that joined as the person this one is of: its id and name, who made its code (no
 * name: the engine's owner, who gave none), and whether it joined while this device was away, which
 * the engine can tell more than once.
 */
export type DeviceJoined = {
  deviceId: string;
  name: string;
  by: { name?: string; you?: true };
  missed: boolean;
};

/** The most marks, and the most devices joined, kept while nothing listens yet. */
const MAX_MARKED_UNHEARD = 16;
/**
 * A frame that comes in pieces is at most this long, counted in characters, not bytes: past it the
 * socket is closed, so an engine can't make the app keep pieces without end.
 */
export const MAX_LONG_FRAME_CHARS = 100 * 1024 * 1024;
/** Do not cache tasks that loaded extra history pages (`loadEarlier`) past a single follow page. */
const MAX_CACHED_MESSAGES = 100;
/** How many runs keep why a Stop of theirs didn't go through; past it, the oldest is let go. */
export const MAX_STOP_ERRORS = 16;

export type EngineClientOptions = {
  /** A socket with the browser's shape, open on `url`. */
  open(url: string): EngineSocket;
  clock?: EngineClock;
  /**
   * False when the host reconnects it: after a drop nothing is dialled until the host calls
   * `connect` or `retry`, and `connect` keeps a command that went and waits for its answer, and
   * sends it again once on the next welcome to the same engine, as a reconnect of the client's own
   * does. A write that never went is never kept: it is refused at once.
   */
  reconnect?: boolean;
  /**
   * What one message may carry, which the screens check before sending (`ENGINE_SEND_LIMITS`): a
   * host whose attachment store holds files to the engine's limits says so. Without it the
   * connection's `sendLimits` stays null, and the screens check the app's own ceilings.
   */
  fileLimits?: SendLimits;
  /**
   * How this app shows the name of another computer it is paired with (`ConnectionState.computer`),
   * until it is told of others beside it (`computersBeside`). Without it the name is the engine's
   * own, in full.
   */
  shownComputer?(name: string): string;
  /**
   * The app's approval card lists the files a bot asks to send another bot (`plugin.files`). An app
   * says so for itself: without it the engine names them in the request's words instead, and offers
   * no yes when they don't fit there.
   */
  showsFiles?: boolean;
  /**
   * The app's email card lists the files that go with an email (`ApprovalMail.files`), and opens
   * each. An app says so for itself: without it the engine sends an email with files as to an app
   * that doesn't read emails, and takes no Send of it from here.
   */
  showsMailFiles?: boolean;
  /**
   * The app's cards for T3 Code show the whole message a yes sends (`ApprovalCard.byOwner`). An app
   * says so for itself: without it the engine offers no yes to one here, and takes none.
   */
  showsT3Code?: boolean;
  /**
   * The app's card shows a draft a bot asks to save (`ApprovalCard.draft`). An app says so for
   * itself: without it the engine sends the request without the draft.
   */
  showsDrafts?: boolean;
  /** Setup can show a signed-in program that needs a paid plan. */
  showsNeedsPlan?: boolean;
  /** Its app draws the widgets bots make: on the iPhone, only then can a bot make one. */
  showsWidgets?: boolean;
  /**
   * The app reads which of a bot's words were on the way to its answer (`TranscriptItem.progress`),
   * as a call does to leave them out of what it reads aloud. An app says so for itself: without it
   * the engine marks none.
   */
  readsProgress?: boolean;
  /**
   * The app shows the minutes before a run's time limit (`Task.limitIn`). An app says so for itself:
   * without it the engine sends none.
   */
  showsLimit?: boolean;
  /**
   * The app shows what waits for its person from Slack and Discord in the chat it is about, and
   * lets them answer it. An app says so for itself: without it nothing says that anything waits.
   */
  showsServiceWaits?: boolean;
  /**
   * With `showsServiceWaits`: the app says which Slack workspace a channel is in. An app says so for
   * itself: without it what waits names the channel alone.
   */
  showsWorkspaces?: boolean;
  /**
   * It shows the newest chats while the others are still to come (`DiscoveryState.partial`), so a
   * long list comes a part at a time. Without it the list comes whole.
   */
  showsPartList?: boolean;
  /**
   * The app reads a routine's files as its page or editor opens (`readRoutine`), so its state holds
   * only their ids (`Routine.fileIds`). An app says so for itself: without it the state holds the
   * files (`Routine.files`).
   */
  readsRoutineFiles?: boolean;
  /** Whether the app has the people of a shared engine: `PEOPLE`, and only a test says otherwise. */
  people?: boolean;
  /**
   * The app shows the code that marks this device as the owner's own (`device.owner.ask`). An app
   * says so for itself, as `markCode`.
   */
  showsMarkCode?: boolean;
  /**
   * A message asked to wait (`Shown.queue`) is held here until this client's messages to the task
   * still on their way have gone, and shows at once as waiting. Off, it goes to the engine at once,
   * which keeps it even if the app quits.
   */
  holdsQueued?: boolean;
  /**
   * The app draws a chat in two parts, an older one and the newest messages, with what is between
   * them let go (`Transcript.gapBefore`). An app says so for itself: without it a chat ends at the
   * most it keeps, as with an engine that can't read a chat downwards.
   */
  readsBack?: boolean;
  /**
   * For the local owner's client (#2576): an engine that sends nothing on an open connection is
   * asked with a `ping` after `PING_AFTER_MS`, and again as long after while it stays silent; one
   * that sends no frame at all for `SILENT_MS`, or doesn't welcome a dial made after the first
   * welcome within it, is let go as a drop is, except that no command or call that went is sent
   * again (`silenced`). Off, nothing is watched, as before.
   *
   * Where the socket says how much came in (`EngineSocket.received`), any byte counts and not only a
   * whole frame, so a slow connection in the middle of a big one stays. A dial that ends by itself
   * (`timed`) is watched only once it is open.
   */
  liveness?: boolean;
  /**
   * With `liveness`: opens a second connection to the engine at `url`, only to learn whether it
   * answers there (`askNow`). Nothing is ever said on it, and it is closed at once. Without it
   * nothing is asked ahead of `PING_AFTER_MS`.
   */
  beside?(url: string): EngineSocket;
  /**
   * Whether this device runs on the engine's own computer, as its host knows it, never by the
   * address: said in the hello it gives a code in, else with `device.here` after each welcome. A
   * function is asked with the engine's id after each welcome, for a host that knows it only by
   * that id; undefined is that it can't tell now. Then, and without this, nothing is said, and the
   * engine keeps what it knew of the device.
   */
  here?: boolean | ((engineId: string) => Promise<boolean | undefined>);
  /**
   * This app can show the wait for a yes (`ConnectionState.join`): said in the hello it gives a code
   * in. Without it nothing is said, and an engine that would have it wait refuses it as a version
   * that has to be updated.
   */
  waits?: true;
  /**
   * Keep up to this many recently closed tasks in memory so reopening one renders immediately and
   * catches up with an incremental `after` follow instead of a full snapshot. Off (`0`) by default.
   */
  cacheClosedTasks?: number;
} & (
  | { credential: string }
  /**
   * A one-time code the owner made and this device's name, exchanged for a device session at the
   * first hello; `onPaired` is handed its id and token once, and later hellos say the token.
   */
  | { pair: { code: string; name: string }; onPaired(device: PairedDevice): void }
  /** A device session paired before, as `onPaired` handed it over. */
  | { device: PairedDevice }
);

export interface EngineClient extends HostClient {
  readonly store: Store<ClawtrateState>;
  /** `EngineClientOptions.readsRoutineFiles`. */
  readonly readsRoutineFiles: boolean;
  /**
   * Whether the state published now is news as it happens, which may notify, rather than what a
   * read on connecting, on connecting again or to catch up brought.
   */
  handlingEvent(): boolean;
  /**
   * This computer woke: a connection that is `liveness`-watched and welcomed is asked at once and has
   * `RESUME_MS` from now to bring anything, however long the sleep and whatever the clock says of it.
   */
  afterWake(): void;
  suspend(): void;
  /**
   * Lets go of the socket as a drop does, but dials nothing until `retry`: a command that went
   * once is sent again once on the next welcome to the same engine, under its own id. Nothing
   * that never went is kept: a write asked while paused is refused at once.
   */
  pause(): void;
  /**
   * Resolves once no command, read or call waits for its answer, nor a command for the shell to
   * reach it, and none started after the last one ended.
   */
  idle(): Promise<void>;
  retry(): void;
  /**
   * Asks the engine now whether it is still there (#5870): for a host whose computer woke or changed
   * its network, and with each message sent. With no answer in `ASK_MS` a second connection is
   * opened beside the first (`beside`). Only when the engine answers there, and still not on the
   * first within `BESIDE_MS`, is the first gone and made again. One that answers on neither may be
   * busy, or there is no network: the first is kept, for as long as `liveness` or `afterWake` keeps
   * it. So is one that may only be slow: nothing is judged while something large sent on it has no
   * answer, or while anything still comes in. One question at a time: asked again before the second
   * connection is opened it changes nothing, and after that it starts anew. Nothing without a
   * welcomed connection.
   */
  askNow(): void;
  disconnect(): void;
  /** Settles once this client is stopped. */
  readonly stopped: Promise<null>;
  /** `outgoing`, for a `message.send`: the row it sends, which the engine's message replaces. */
  command(kind: string, payload: Payload, outgoing?: Outgoing): Promise<Committed>;
  /**
   * A person's Stop of a turn. One that didn't go through is told on its run (`Run.stopError`), in
   * the refusal's own words, until the next Stop of it is pressed, a Stop takes, or the run ends;
   * one no answer came to, or that isn't saved yet, is marked so (`Run.stopUnconfirmed`).
   */
  stopTurn(taskId: string, turnId: string): Promise<void>;
  /**
   * Shows a person's message in its task's outbox at once, while `send` sends it with `command`.
   * The engine's own message replaces it; a send that is refused, or never went, takes it away. One
   * whose answer a lost connection cut off stays (`OutgoingMessage.carried`), and on the next
   * connection to the same engine goes again by itself under the same id, once its task was read;
   * `SENDS_ITSELF_MS` after its press, or when something newer of the person's stands in the task,
   * it comes back to the composer with why (`GivenBack`). `id`, when given, is the row's and the
   * command's.
   */
  sending<T>(
    taskId: string,
    shown: Shown,
    send: (outgoing: Outgoing) => Promise<T>,
    id?: string,
  ): Promise<T>;
  /**
   * A command that makes a task with a person's first message in it, which no task's outbox can
   * show on its way. One whose answer a lost connection cut off goes again by itself, as `sending`'s
   * does, but with no task to read first; one that never went, or can't go again, comes back to the
   * composer with why (`GivenBack`).
   */
  sendingNew(kind: string, payload: Payload): Promise<Committed>;
  /**
   * Another session takes this one's place with the same engine. From now on a send (`sending`)
   * that went and whose answer never came ends by what `took` finds for its task and command:
   * `true`, the engine holds it, so it is in the chat; `false`, the engine never took it and never
   * will, so it says it was not connected and the composer gives it back; `null`, it can't be
   * known, so it stays `unanswered`.
   */
  replacedBy(took: Took): void;
  /**
   * The person takes back a message on its way: nothing of it goes any more. One that went out ends
   * once the engine has closed its id (`settleSend`): as given back (`BACK.taken`), or as sent when
   * the engine has it already. With no connection, or no answer in 5 seconds, it is given back as
   * one that may have arrived, and its id is closed on the next connection. Its row says so while the
   * engine is asked (`OutgoingMessage.takingBack`). False when no such row is on its way here.
   */
  takeBack(taskId: string, rowId: string): boolean;
  /**
   * How the message this client sent (`sending`) as `id` ended, once it has: null when the engine
   * took it, else why it came back. Undefined for one it didn't send, or has forgotten.
   */
  ended(id: string): Promise<Error | null | undefined>;
  /**
   * Closes the id a message was sent under, so it can't come any more once its words are back: the
   * id of the message its engine had taken already, or false once it is closed. Null when that
   * can't be known: an engine from before it could say, or an id it can't close. Throws when its
   * connection ends first, when there is none, or when the engine doesn't answer in 30 seconds.
   */
  settleSend(taskId: string, id: string): Promise<string | false | null>;
  /**
   * Whether a task holds the message the command `id` sent, read from the engine again. `after`:
   * the newest message it held before that send. Null when what the engine sends can't say: it
   * names no commands, or its newest messages don't reach back to `after`; or when this client
   * stops first. Throws when it isn't read within 30 seconds.
   */
  holds(taskId: string, id: string, after?: string): Promise<boolean | null>;
  /**
   * Whether this engine has shown that it goes by the ids of a person's messages: it named one's
   * command, or answered a settle. False until then, as an engine from before either says nothing.
   */
  knowsIds(): boolean;
  /**
   * Shows this client's computer by the name the app's own rule gives it beside `names`, the other
   * computers a screen shows, each in full: in the connection, and where the accounts and the
   * tasks say it.
   */
  computersBeside(names: readonly string[]): void;
  /**
   * For a message whose files `pause` cut off before it went: resolves once it may go again, by the
   * rules of one whose answer was lost (`sending`), its time running from the pause, or rejects with
   * why it comes back. Null when no pause cut it off: then it comes back as after any drop.
   */
  goesAgain(id: string): Promise<unknown> | null;
  /** A message of the task still on its way, by its row's id, as it shows. */
  going(taskId: string, rowId: string): Shown | undefined;
  /**
   * A message of the task waiting here behind the ones before it (`Shown.queue`), by its row's id:
   * it goes now, or never, refused with `how`. False when none waits under that id.
   */
  endWait(taskId: string, rowId: string, how: "now" | Error): boolean;
  /**
   * A message of the task still on its way, by its row's id, that the engine says is in it though
   * not among what is held: its row goes.
   */
  landed(taskId: string, rowId: string): void;
  /**
   * The id of the message `is` takes among those let go between the two parts of a task, read from
   * the engine; null when there is none. Throws when one of them is too large to look at.
   */
  findLetGo(taskId: string, is: (message: Message) => boolean): Promise<string | null>;
  read(kind: string, payload: Payload): Promise<unknown>;
  /**
   * Whether a socket takes a frame now: open, not closing, and its engine's welcome folded into
   * the state (connected, to the engine that welcomed it).
   */
  sendsNow(): boolean;
  /**
   * A read that goes now or not at all, and goes once: null when no socket takes it now (nothing
   * is sent or kept). It is never sent again: when its connection ends before the answer, on a
   * drop, the end of the connection or another engine, it fails with `ReadCutOff`.
   */
  readNow(kind: string, payload: Payload): Promise<unknown> | null;
  /**
   * A command that goes now, once, under its own `id`, or not at all: refused, not connected, when
   * no socket takes it now or a command under that id still waits. It is never sent again: when
   * its connection ends before the answer, on a drop, a silence, another engine or the end of the
   * client, it fails with `OutcomeUnknownError`, with the ids it made when only the shell was
   * lost. Used for import starts and settles, and to avoid starting a call again on reconnect.
   * Once `signal` aborts it never goes, and one that went ends the same way, whether it waited for
   * its answer or for the shell: neither, coming later, does anything for it.
   */
  commandOnce(kind: string, payload: Payload, id: string, signal?: AbortSignal): Promise<Committed>;
  call(kind: string, payload: Payload): Promise<unknown>;
  /**
   * Follows a task for one more opener; the first one asks the engine for it. An `unseen` opener
   * only holds it: while every opener is one, a reply there is left unread (#4268).
   */
  follow(taskId: string, unseen?: boolean): void;
  /**
   * One opener less, `unseen` as it followed; the last one stops following it and drops its
   * transcript.
   */
  unfollow(taskId: string, unseen?: boolean): void;
  /**
   * Tells the engine that somebody is at the chat of a followed task, or, with null, no more: the
   * same person's phones aren't told of its answer meanwhile. It holds for less than a minute, so
   * the host says it again. An engine that doesn't know it changes nothing.
   */
  present(taskId: string | null): void;
  /** Reads a followed task again, whole. */
  reload(taskId: string): void;
  /**
   * Joins the page before a followed task's oldest message to what it holds, when there is one.
   * With `way`, on a client that `readsBack`, also once no more fits: `up`, above all it holds;
   * `down`, below the older part; `newest`, above the newest one. What is farthest is let go.
   */
  loadEarlier(taskId: string, way?: Way): Promise<void>;
  /** What the client holds of a followed task. */
  record(taskId: string): TaskRecord | undefined;
  /**
   * `text` with this device's own credential for the engine shown as `HELD_MARK`, should a bot
   * print it. The credential stays here: only the text, hidden, goes on to a screen.
   */
  hideOwn(text: string): string;
  /** `hideOwn` for an excerpt the engine cut, a piece of the credential at its edges too. */
  hideOwnExcerpt(text: string): string;
  /** Last event covered by the complete list of bots on this connection. */
  readonly shellSequence: number;
  /** A bot as the engine's latest shell has it, whatever its status. */
  bot(botId: string): ShellBot | undefined;
  /** How far in the engine's record its latest shell goes: what a person who looks now has seen. */
  seen(): number;
  /** Only this connection's shell can confirm the source and support for its computer. */
  canDuplicateOn(machineId: string | undefined): boolean;
  /** The subscriptions as the engine's latest shell has them; null before its first. */
  subscriptions(): readonly ShellSubscription[] | null;
  /**
   * The links to Slack and Discord as the engine's latest shell has them, also past those the state
   * holds (`MAX_SERVICE_LINKS`). They go with the connection, as the state's do.
   */
  serviceLinks(): readonly ServiceLink[];
  /** The engine's own key, as its welcome on this connection named it; null when it named none. */
  readonly engineKey: string | null;
  /** The local network as the welcome on this connection said it; undefined when it said none. */
  readonly lan: Welcome["lan"];
  /** Whether that welcome said that the engine runs only while Clawtrate is open on its computer. */
  readonly withApp: boolean;
  /** Whether that shell tells this person how much of each subscription is used (`toldLimits`). */
  toldLimits(): boolean;
  /**
   * Whether the engine offers the agent `value` names, as its latest shell says: only an agent it
   * offers is listed, made a bot or set up here. Before its first shell, the released ones.
   */
  offers(value: unknown): value is BotAgent;
  widgetVersion(): { startedAt: number; revision: number } | undefined;
  /** Ask for a fresh shell and wait for it, even when the list hasn't changed. */
  refreshShell(signal: AbortSignal): Promise<void>;
  /** Called after each shell is folded in; what it returns stops that. */
  onShell(listener: () => void): () => void;
  /**
   * Called with each `device.paired` the engine sends: a code was redeemed, named by the `codeId`
   * its `device.code.create` answer carried. Sent only to a client that holds `manage`, while it is
   * connected; what it returns stops that.
   */
  onDevicePaired(listener: (paired: DevicePaired) => void): () => void;
  /**
   * Called when a socket is let go because nothing came in on it (`liveness`), before the state says
   * so: whatever it goes through may be dead too. What it returns stops that.
   */
  onSilent(listener: () => void): () => void;
  /**
   * Called with each `bot.purged` the engine sends: a bot deleted for good has gone, with where
   * its folder went, or a copy of a bot that failed has, with why. It comes before the shell that
   * no longer lists the bot, and only to a client that holds `manage`, while it is connected; what
   * it returns stops that.
   */
  onBotPurged(listener: (purged: BotPurged) => void): () => void;
  /**
   * Called when this device's request to be marked as the owner's own ends (`device.owner.ask`),
   * while it is connected; what it returns stops that.
   */
  onMarkEnded(listener: (end: MarkEnd) => void): () => void;
  /**
   * Called with each other device marked as the owner's own, told only to a device that is theirs
   * itself. One told before anything listens is kept for the first that does; what it returns stops
   * that.
   */
  onDeviceMarked(listener: (marked: DeviceMarked) => void): () => void;
  /**
   * The same for each other device that joined as the person this one is of. `others` is given the
   * ids of all their others that are still there, each time the engine tells them.
   */
  onDeviceJoined(
    listener: (joined: DeviceJoined) => void,
    others?: (deviceIds: ReadonlySet<string>) => void,
  ): () => void;
  /**
   * Tells the engine, on this connection and each later one, that this app carries out a change to
   * the person's computers (#3873), and hands `listener` each request it sends, with what answers
   * it: an answer goes only on the connection the request came on. `actions`: those the app carries,
   * so the engine asks it no other; one from before they are named ignores them. Where this app is
   * another person's than the engine's owner it says nothing, and refuses. What it returns stops it;
   * a request that comes after is refused.
   */
  carryComputers(
    listener: (request: ComputersRequest, answer: (value: unknown) => void) => void,
    actions: readonly string[],
  ): () => void;
  /**
   * The same for the settings this app keeps on its own device (#3873), named in `settings`: the
   * engine asks only the app a person's own message came from. Said whoever's app this is.
   */
  carryAppSettings(
    listener: (request: AppSettingsRequest, answer: (value: unknown) => void) => void,
    settings: readonly string[],
  ): () => void;
  /** The engine's own update from the app, as `engineUpdate` in the state shows it. */
  readonly engineUpdate: EngineUpdates;
}

/** Sent, in the chat or still on its way: never given back (`unansweredSend`). */
/** The id of the call that names the agent kinds this app reads; its answer is not waited for. */
const KINDS_CALL_ID = "kinds-read";
/** The ids of the calls that carry a change to the person's computers; their answers aren't waited for. */
const CARRY_CALL_ID = "computers-carry";
const ANSWER_CALL_ID = "computers-answer";
/** The ids of the calls that carry a change to the app's own settings, the same way. */
const APP_CARRY_CALL_ID = "app-settings-carry";
const APP_ANSWER_CALL_ID = "app-settings-answer";
/** A refusal of `task.unseen` tells us when an older engine needs the window's help. */
const UNSEEN_CALL_ID = "task-unseen";
/** The id of each `task.present` call; its answer is not waited for. */
const PRESENT_CALL_ID = "task-present";
/** The id of each `device.here` call; its answer is not waited for. */
const HERE_CALL_ID = "device-here";

/** What became of a send whose answer never came (`EngineClient.replacedBy`). */
export type Took = (taskId: string, id: string, after?: string) => Promise<boolean | null>;

const markUnanswered = (error: unknown) => Object.assign(error as Error, { unanswered: true });

/**
 * A send whose answer never came, though its task's record holds the engine's own message for it,
 * by the command that sent it or the id its answer made (`sending`): it is confirmed. This
 * client's own fact; it never crosses a bridge.
 */
export const arrivedSend = (error: unknown) =>
  unansweredSend(error) && (error as { arrived?: unknown }).arrived === true;

/** Whether a socket opens on `url`: an address whose scheme is ws: or wss:. */
function dialable(url: string): boolean {
  try {
    return /^wss?:$/.test(new URL(url).protocol);
  } catch {
    return false;
  }
}

export function createEngineClient(options: EngineClientOptions): EngineClient {
  const {
    open,
    clock = SYSTEM_CLOCK,
    reconnect = true,
    fileLimits = null,
    shownComputer,
    showsFiles = false,
    showsMailFiles = false,
    showsT3Code = false,
    showsDrafts = false,
    showsNeedsPlan = false,
    showsWidgets = false,
    readsProgress = false,
    showsLimit = false,
    showsServiceWaits = false,
    showsWorkspaces = false,
    showsPartList = false,
    readsRoutineFiles = false,
    people = PEOPLE,
    showsMarkCode = false,
    holdsQueued = false,
    readsBack = false,
    liveness = false,
    beside,
    here,
    waits,
    cacheClosedTasks = 0,
  } = options;
  let credential =
    "credential" in options
      ? options.credential
      : "device" in options
        ? options.device.token
        : null;
  let pair = "pair" in options ? options.pair : null;
  let pairing = "device" in options ? { pairingId: options.device.id } : {};
  /** An engine from before the wait refused `waits` or `here` in a hello: a code is given without. */
  let plainHello = false;
  /** Whether the socket in use said `waits`, and `here`, in its hello. */
  let saidWaits = false;
  let saidHere = false;
  /** The code went to a wait for a yes: it is used up, and never sent again. */
  let codeSpent = false;
  let joinWaiting = false;
  /** Whether this client speaks for a device session, not the owner. */
  const device = !("credential" in options);
  const initialConnection = () => ({ ...initialState.connection, ...pairing });
  const store = createStore<ClawtrateState>({ ...initialState, connection: initialConnection() });
  const makeHide = (secret: string | null) =>
    secret ? (text: string) => withoutOwn(text, secret) : (text: string) => text;
  let hideOwn = makeHide(credential);
  const hideOwnExcerpt = (text: string) => excerptWithoutOwn(text, credential);
  const shownPreview = (task: ShellTask) => {
    const preview = hideOwnExcerpt(task.preview);
    return preview === task.preview ? task : { ...task, preview };
  };
  /** What a bot may do without asking, as a card shows the same command. */
  const shownAllowed = <B extends ShellBot>(bot: B): B => {
    const allowed = hiddenIn(bot.allowed, hideOwn);
    const allowedReads = hiddenIn(bot.allowedReads, hideOwn);
    return allowed === bot.allowed && allowedReads === bot.allowedReads
      ? bot
      : {
          ...bot,
          ...(allowed && { allowed }),
          ...(allowedReads && { allowedReads }),
        };
  };
  const clientId = randomId();
  const requests = createRequests(
    randomId(),
    () => store.get().connection,
    () => shellSequence,
  );
  const follows = new Map<string, number>();
  /** Of each followed task's openers, how many only hold it (`follow`'s `unseen`). */
  const unseenFollows = new Map<string, number>();
  /** The followed tasks this connection told the engine no one reads. */
  const toldUnseen = new Set<string>();
  const records = new Map<string, TaskRecord>();
  const cachedRecords = new Map<string, TaskRecord>();
  // Reads share a page size for as long as we keep this task. A reload or a new follow can
  // start at the same message, even with the very same cached record.
  const earlierPages = new Map<string, { limit: number | undefined }>();
  /** Whether messages may be let go here: only where the engine reads them again from any place. */
  let letsGo = false;
  /** The older parts being read again after a snapshot, by their task. */
  const readingAgain = new Map<string, Promise<void>>();
  const clearRecords = () => {
    records.clear();
    readingAgain.clear();
    cachedRecords.clear();
    earlierPages.clear();
  };
  const cacheRecord = (taskId: string, record: TaskRecord) => {
    if (cacheClosedTasks <= 0 || record.task === null) return;
    // Empty chats already render without a loading view (#3220); tasks with extra loaded pages or
    // thread links reload fresh.
    if (
      record.messages.length === 0 ||
      record.messages.length > MAX_CACHED_MESSAGES ||
      record.gap !== undefined ||
      record.messages.some(
        (message) => message.links.length > 0 || message.line?.kind === "branched-from",
      )
    )
      return;
    // Live pieces are ephemeral to an active follow; drop them before caching.
    const kept = withoutTrying(
      Object.keys(record.live).length > 0 ? { ...record, live: {} } : record,
    );
    cachedRecords.delete(taskId);
    cachedRecords.set(taskId, kept);
    if (cachedRecords.size > cacheClosedTasks) {
      const oldest = cachedRecords.keys().next().value;
      if (oldest !== undefined) cachedRecords.delete(oldest);
    }
  };
  let bots: readonly ShellBot[] = [];
  let subscriptions: readonly ShellSubscription[] | null = null;
  let offered: (value: unknown) => value is BotAgent = isOffered;
  let serviceLinks: readonly ServiceLink[] = [];
  /** The sequence of the latest shell, and commands waiting for the shell to reach theirs. */
  let shellSequence = 0;
  let widgetVersion: { startedAt: number; revision: number } | undefined;
  const shellListeners = new Set<() => void>();
  const pairedListeners = new Set<(paired: DevicePaired) => void>();
  const silentListeners = new Set<() => void>();
  const purgedListeners = new Set<(purged: BotPurged) => void>();
  const markEndListeners = new Set<(end: MarkEnd) => void>();
  const markedListeners = new Set<(marked: DeviceMarked) => void>();
  /** The marks told while nothing listened, the latest few. */
  let markedUnheard: DeviceMarked[] = [];
  const joinedListeners = new Set<(joined: DeviceJoined) => void>();
  let joinedUnheard: DeviceJoined[] = [];
  const othersListeners = new Set<(deviceIds: ReadonlySet<string>) => void>();
  /** Who carries a change to the person's computers, while one does (`carryComputers`). */
  let carrier: {
    listener: (request: ComputersRequest, answer: (value: unknown) => void) => void;
    actions: readonly string[];
  } | null = null;
  /** Who changes this app's own settings for a bot, while one does (`carryAppSettings`). */
  let appCarrier: {
    listener: (request: AppSettingsRequest, answer: (value: unknown) => void) => void;
    settings: readonly string[];
  } | null = null;
  const sayCarriesApp = () => {
    if (appCarrier === null || socket === null || !ready) return;
    const payload = { appSettings: [...appCarrier.settings] };
    send({ t: "call", id: APP_CARRY_CALL_ID, kind: "connection.understands", payload });
  };
  /**
   * Whether the engine knows this app as another person's than its original owner: it says nothing
   * of the person's computers there. For a device, unknown until the connection's first shell.
   */
  let anothers: boolean | undefined;
  /** Says on the connection open now that this app carries. */
  const sayCarries = () => {
    if (carrier === null || socket === null || !ready || anothers !== false) return;
    const payload = { computers: true, computerActions: [...carrier.actions] };
    send({ t: "call", id: CARRY_CALL_ID, kind: "connection.understands", payload });
  };
  const reaching = new Set<{ sequence: number; done(): void; fail(error: Error): void }>();
  let address: string | null = null;
  /** The engine this client last spoke to: what it holds is that engine's. */
  let engineId: string | null = null;
  /** What that engine last said of its computer, and how its name is shown (`computersBeside`). */
  let said: Pick<Welcome, "scopes" | "computer" | "key" | "lan"> | null = null;
  let shown = shownComputer;
  let socket: EngineSocket | null = null;
  let ready = false;
  /** `pause` ended the last connection, and no engine has welcomed this client since. */
  let paused = false;
  let attempt = 0;
  let cancelRetry: (() => void) | null = null;
  /** Whether an engine has welcomed this client since it was first connected: dials are bounded after it. */
  let verified = false;
  /** Stops the silence watch on the socket in use (`liveness`). */
  let unwatch: (() => void) | null = null;
  /** Tells that watch a frame came after the welcome, which starts its count of silence again. */
  let heard: ((kind: ServerFrame["t"]) => void) | null = null;
  /** Tells it a piece of a long frame came: the engine is there, the frame isn't whole yet. */
  let arriving: (() => void) | null = null;
  /** Has it ask the engine now (`askNow`). */
  let ask: ((anew: boolean) => void) | null = null;
  /** Tells it that the engine sends long frames in pieces on this connection. */
  let sendsPieces: (() => void) | null = null;
  /** Tells it this computer woke, which has it ask at once (`afterWake`). */
  let woke: (() => void) | null = null;
  /**
   * Asks that watch, as a frame arrives, whether the socket is still its own: a look already due
   * is taken first, as if its timer had fired, so a frame never revives a socket that look lets go.
   */
  let stillWatched: (() => boolean) | null = null;
  /** Whether a frame that reports something as it happens is being folded (`handlingEvent`). */
  let live = false;
  /** The shell the engine sends for the follow after a welcome: what it holds, not news. */
  let shellRead = false;
  /**
   * The engine's list as this connection has it, which each shell with only the changes is put
   * into; undefined before a whole one came, also while one is asked for again. After a drop it
   * stays what the last connection left, for the next to say what it holds (`holdsOf`).
   */
  let listed: Listed | undefined;
  let shellFollow: ClientFrame = { t: "follow", stream: "shell" };
  /** Each task's follows still to be answered: an answer holds what was, not news. */
  const unanswered = new Map<string, number>();
  /**
   * The messages on their way, by their rows' ids, each until its task's record holds the engine's
   * own: the one whose `message.sent` names the command that sent it, or the one its answer made.
   * Never matched by words or time. In memory, and only of the engine this client speaks to.
   */
  const sendings = new Map<string, Going>();
  /** How each message of `sending` ends, also for a page that is loaded again meanwhile. */
  const ends = new Map<string, Promise<Error | null>>();
  const over: string[] = [];
  /** `sendingNew`'s commands while their answers are out, kept as `sendings` are. */
  const sendingsNew = new Set<Sent>();
  /** Why the last Stop of a turn didn't go through, by the turn, while it runs on (`stopTurn`). */
  let stopErrors = new Map<
    string,
    { taskId: string } & Pick<Run, "stopError" | "stopErrorAt" | "stopUnconfirmed">
  >();
  /** The messages taken back whose ids the engine hasn't closed yet, each with its task. */
  const takenBack = new Map<string, string>();
  /** `settleSend` for the message `id` that was taken back, kept to be asked for until it is said. */
  const closeTaken = async (taskId: string, id: string) => {
    takenBack.set(id, taskId);
    const made = await client.settleSend(taskId, id);
    takenBack.delete(id);
    return made;
  };
  const giveUp = (sent: Sent, why: Error) => {
    if (sent.went.sends > 0) sent.end(why);
    else if (sent.resuming) sent.end(new GivenBack(BACK.lost));
  };
  /** Nothing on its way is kept: its engine was left, changed or forgotten. */
  const forgetSendings = () => {
    takenBack.clear();
    const were = [...sendings.values(), ...sendingsNew];
    sendings.clear();
    sendingsNew.clear();
    // One that went may have been taken there, and that engine can't be asked any more. One that
    // didn't ends with what stopped it, or here where it only waits.
    for (const sent of were) giveUp(sent, unsure());
    stopErrors = new Map();
  };
  /** Set once another session took this one's place (`replacedBy`). */
  let took: Took | null = null;
  /** Settles once this client stops: nothing more is read (`holds`). */
  let ended = () => {};
  const stopped = new Promise<null>((resolve) => (ended = () => resolve(null)));
  /** Whether each snapshot so far said which command sent a message (`holds`). */
  let namesCommands = true;
  /** The engine sends one large chat at a time, as one that echoes `settledPrompts` does. */
  let sendsInTurn = false;
  /** Whether it has shown that it goes by a message's id (`knowsIds`). */
  let showedIds = false;

  /** Requests still waiting for their answer, and what waits for none of them (`idle`). */
  let waiting = 0;
  const idleWaiters = new Set<() => void>();
  // A step that follows an answer starts its next request in that answer's continuation: the
  // client is idle only once a turn of the event loop has passed with none started.
  const wake = () => {
    if (waiting > 0) return;
    for (const resolve of idleWaiters) resolve();
    idleWaiters.clear();
  };
  const tracked = <T>(work: Promise<T>): Promise<T> => {
    waiting += 1;
    return work.finally(() => {
      waiting -= 1;
      if (waiting === 0) clock.after(0, wake);
    });
  };

  // The Google accounts and the links to Slack and Discord belong to one connection: any change
  // that takes the client out of `connected` (a drop and its redial, a reattach, another engine)
  // takes them too, so none is drawn, or guards a write, before the next connection's own first
  // shell says them.
  const update = (change: (state: ClawtrateState) => ClawtrateState) =>
    store.update((state) => {
      const next = change(state);
      if (state.connection.status !== "connected" || next.connection.status === "connected")
        return next;
      serviceLinks = [];
      if (next.connections === undefined && next.serviceLinks === undefined) return next;
      const { connections: _leftAccounts, serviceLinks: _leftLinks, ...rest } = next;
      return rest;
    });
  const connection = (change: Partial<ClawtrateState["connection"]>) =>
    update((state) => ({ ...state, connection: { ...state.connection, ...change } }));
  const toldOfMark = () => connection({ marksTold: (store.get().connection.marksTold ?? 0) + 1 });
  const send = (frame: ClientFrame) => socket?.send(JSON.stringify(frame));
  // A picture read changes only its bot.
  const pictures = createBotPictures(
    (botId) => client.read("bot.picture", { botId }) as Promise<PictureRead | null>,
    (botId, avatarUrl) =>
      update((state) => {
        const at = state.bots.findIndex((bot) => bot.id === botId);
        if (at < 0 || state.bots[at]!.avatarUrl === avatarUrl) return state;
        const bots = [...state.bots];
        bots[at] = { ...bots[at]!, avatarUrl };
        return { ...state, bots };
      }),
  );

  /** Folds the engine's latest shell again, with what was read since. */
  let foldAgain = () => {};
  const modelsOn = createModelsThere(
    (machineId) => client.call("machine.models", { machineId }) as Promise<MachineModels>,
    () => foldAgain(),
  );

  const updates = createEngineUpdates({
    store,
    call: (kind, payload) => client.call(kind, payload),
    clock,
  });

  const setTranscript = (taskId: string, transcript: Transcript | undefined) =>
    update((state) => {
      const transcripts = { ...state.transcripts };
      if (transcript === undefined) delete transcripts[taskId];
      else transcripts[taskId] = transcript;
      return { ...state, transcripts };
    });
  /** The task's runs with why a Stop didn't go through; of one that ended or stops, it is over. */
  const withStopErrors = (taskId: string, runs: Run[]): Run[] => {
    let told = runs;
    for (const [turnId, { taskId: of, ...error }] of stopErrors) {
      if (of !== taskId) continue;
      const run = runs.find((each) => each.id === turnId);
      if (run === undefined || run.endedAt !== null || run.stopRequestedAt !== null)
        stopErrors.delete(turnId);
      else told = told.map((each) => (each === run ? { ...run, ...error } : each));
    }
    return told;
  };
  /**
   * The task's transcript from its record, with the messages on their way after its outbox; before
   * its record comes, a followed task's loading one with them.
   */
  const show = (taskId: string) => {
    const record = records.get(taskId);
    const going = [...sendings.values()].filter((each) => each.taskId === taskId);
    if (record === undefined) {
      if (!follows.has(taskId)) return;
      const outbox = going.map((each) => each.row);
      return setTranscript(taskId, { ...loadingTranscript(taskId), outbox });
    }
    const { turnLimitMinutes: limit, connection, bots, tasksByBot, transcripts } = store.get();
    const shown = shownRecord(record, hideOwn);
    const transcript = transcriptOf(
      taskId,
      shown,
      clock.now(),
      limit,
      bots,
      tasksByBot,
      transcripts[taskId],
    );
    const outbox = [...transcript.outbox, ...going.map((each) => each.row)];
    const runs = withStopErrors(taskId, transcript.runs);
    setTranscript(taskId, {
      ...transcript,
      runs,
      ...(going.length > 0 && { outbox }),
      // A command an agent's program ran names no host: it ran on the engine's computer.
      ...(connection.computer && { runsOn: connection.computer }),
      // Followed on this connection and not yet answered: what it holds is from before.
      ...(unanswered.has(taskId) && { behind: true as const }),
      ...(letsGo &&
        transcript.earlierLimit &&
        record.earlier &&
        typeof earlierFrom(record) === "string" && { readsBack: true as const }),
    });
  };
  /**
   * Messages on their way that the record now holds, gone; whether there were any. The record's
   * message is theirs by the command that sent it, however it came (an event, a snapshot, a
   * page read), or by the id their answer made.
   */
  const arrived = (taskId: string, record: TaskRecord) => {
    let any = false;
    for (const [id, each] of sendings) {
      if (each.taskId !== taskId) continue;
      const { went, messageId } = each;
      const made = record.messages.some(
        (message) =>
          message.id === messageId || (went.id !== null && message.commandId === went.id),
      );
      if (!made) continue;
      sendings.delete(id);
      each.arrived = true;
      any = true;
    }
    return any;
  };
  /**
   * The task's record, shown when it changed or a message on its way arrived in it. `caughtUp`, the
   * answer to a follow on this connection, is shown even when it changed nothing: it is what says
   * the task is in sync again (`behind`).
   */
  const setRecord = (taskId: string, record: TaskRecord, caughtUp = false) => {
    const came = arrived(taskId, record);
    if (!caughtUp && !came && records.get(taskId) === record) return;
    if (record.task === null) earlierPages.delete(taskId);
    records.set(taskId, record);
    show(taskId);
  };

  // Deleting another task leaves no event in this chat. An archived task and a deleted one
  // are both absent from the shell, even after a restore and delete while we were away.
  const checkArchivedLinks = async (on: EngineSocket) => {
    const ids = new Set<string>();
    for (const { messages } of records.values()) {
      for (const { line, links } of messages) {
        if (line?.kind === "branched-from" && line.state === "archived") ids.add(line.taskId);
        for (const link of links) if (link.state === "archived") ids.add(link.taskId);
      }
    }
    const keys = [...ids];
    const gone = new Set<string>();
    for (let i = 0; i < keys.length; i += 100) {
      const taskIds = keys.slice(i, i + 100);
      const asked = client.readNow("tasks.missing", { taskIds });
      if (asked === null) return;
      const answer = (await asked.catch(() => null)) as { missing: unknown } | null;
      if (socket !== on || !Array.isArray(answer?.missing)) return;
      for (const id of taskIds) if (answer.missing.includes(id)) gone.add(id);
    }
    if (gone.size === 0) return;
    const deleted = (link: Pick<TaskLink, "state" | "taskId">) =>
      link.state === "archived" && gone.has(link.taskId);
    for (const [taskId, record] of records) {
      const messages = record.messages.map((message) => {
        const { line, links } = message;
        if (line?.kind === "branched-from" && deleted(line))
          return { ...message, line: { ...line, state: "gone" as const } };
        if (!links.some(deleted)) return message;
        return {
          ...message,
          links: links.map((link) => (deleted(link) ? { ...link, state: "gone" as const } : link)),
        };
      });
      if (messages.some((message, i) => message !== record.messages[i]))
        setRecord(taskId, { ...record, messages });
    }
  };

  /** A frame's change, folded as news. */
  const asNews = (fold: () => void) => {
    live = true;
    try {
      fold();
    } finally {
      live = false;
    }
  };

  /** Tells the engine, after the task's follow, when whether anyone reads it changed. */
  const tellUnseen = (taskId: string) => {
    const unseen = follows.has(taskId) && unseenFollows.get(taskId) === follows.get(taskId);
    if (!ready || unseen === toldUnseen.has(taskId)) return;
    if (unseen) toldUnseen.add(taskId);
    else toldUnseen.delete(taskId);
    send({ t: "call", id: UNSEEN_CALL_ID, kind: "task.unseen", payload: { taskId, unseen } });
  };

  const followFrame = (taskId: string): ClientFrame => {
    unanswered.set(taskId, (unanswered.get(taskId) ?? 0) + 1);
    const held = records.get(taskId);
    return held === undefined
      ? { t: "follow", stream: "task", taskId }
      : { t: "follow", stream: "task", taskId, after: held.sequence };
  };

  /** `long`: what the socket has brought so far of a frame that comes in pieces. */
  const receive = (data: unknown, on: EngineSocket, long: { text: string }) => {
    const frame = decodeServerFrame(data);
    if (frame === undefined) return;
    // Weighed as the watch's look due by now would weigh it first, whichever ran first: a frame,
    // the welcome too, that comes once the socket's time is up never takes it back.
    if (stillWatched?.() === false) return;
    if (frame.t === "part") {
      // Asked for only after the welcome: one before it is none of this app's, and keeps no socket.
      if (!ready) return;
      arriving?.();
      long.text += frame.text;
      if (long.text.length > MAX_LONG_FRAME_CHARS) {
        long.text = "";
        dropped(on);
        return on.close();
      }
      if (frame.last !== true) return;
      const whole = long.text;
      long.text = "";
      return receive(whole, on, long);
    }
    // Only once welcomed does a frame count as the engine answering: the welcome starts that.
    if (ready) heard?.(frame.t);
    switch (frame.t) {
      case "welcome": {
        if (pair !== null && frame.device !== undefined && "pair" in options) {
          pair = null;
          pairing = { pairingId: frame.device.id };
          credential = frame.device.token;
          hideOwn = makeHide(credential);
          options.onPaired({ ...frame.device });
        }
        ready = true;
        paused = false;
        attempt = 0;
        verified = true;
        watch(socket!);
        if (engineId !== null && frame.engineId !== engineId) forgetEngine();
        engineId = frame.engineId;
        letsGo = readsBack && frame.historyBelow === true;
        if (!letsGo) for (const [taskId, held] of records) records.set(taskId, onlyNewest(held));
        shellRead = true;
        unanswered.clear();
        sendsInTurn = false;
        // The agent kinds this app reads, before the shell: an engine sends nothing of another.
        // And that it reads what a restart did to a turn (`Turn.recovery`), before any task: an
        // engine sends work a restart left unknown as an ordinary stop to an app that doesn't.
        // And that it reads a message's quotes: an app that doesn't is sent them as text.
        // And that it shows an email a bot asks to send: an app that doesn't is never offered Send.
        // And whether it lists the files a yes would send: an app that doesn't is sent them as text.
        // And whether it reads the mark on words on the way to an answer: no other app is sent it.
        // And whether its email card shows an email's files: no other app is sent them.
        // And that it reads a routine's mark for its bot's daily run limit: no other app is sent it.
        // And whether its cards for T3 Code show the whole message: no other app is offered a yes.
        // And whether its card shows a draft a bot asks to save: no other app is sent its words.
        // And that it reads that a run's model is asked again: no other app is sent it.
        // And whether it shows a code to be marked as the owner's own.
        // And that it joins the pieces of a long frame: any other app is sent it whole.
        // And whether it shows the minutes before a run's time limit: no other app is sent them.
        // And that it reads `settledPrompt`: any other app gets the chat again in place of the answer.
        // Its answer is not waited for; an engine from before it answers that it doesn't know it.
        // It comes before the first shell, which needs to know `sendsInTurn`.
        send({
          t: "call",
          id: KINDS_CALL_ID,
          kind: "connection.understands",
          payload: {
            agents: [...KNOWN_AGENTS],
            allowedReads: true,
            recovery: true,
            quotes: true,
            mail: true,
            files: showsFiles,
            progress: readsProgress,
            mailFiles: showsMailFiles,
            dailyNotRun: true,
            tryingAgain: true,
            briefOutcomes: true,
            t3Code: showsT3Code,
            markCode: showsMarkCode,
            drafts: showsDrafts,
            ...(showsNeedsPlan && { needsPlan: true }),
            parts: true,
            limitIn: showsLimit,
            settledPrompts: true,
          },
        });
        if (device && !saidHere) sayHere(frame.engineId);
        joinWaiting = false;
        anothers = device ? undefined : false;
        sayCarries();
        sayCarriesApp();
        const marks = frame.shellChanges && frame.shellMarks;
        shellFollow = {
          ...{ t: "follow", stream: "shell" },
          ...(frame.botTeams && { botTeams: true as const }),
          ...(frame.apps && { apps: true as const }),
          ...(frame.appsStay && { appsStay: true as const }),
          ...(frame.widgets && showsWidgets && { widgets: true as const }),
          ...(frame.shellChanges && { changes: true as const }),
          ...(marks && { holds: "" }),
        };
        // What changed in a list it had all of comes at once.
        const pages = marks && frame.shellPages && showsPartList && (!listed || listed.more);
        send({
          ...shellFollow,
          ...(marks && { holds: holdsOf(listed) }),
          ...(pages && { pages: [...follows.keys()] }),
        });
        // Not asked for in parts, all of it comes now.
        listed &&= { tasks: listed.tasks, nth: 0, ...(pages && { more: true }) };
        toldUnseen.clear();
        for (const taskId of follows.keys()) {
          send(followFrame(taskId));
          tellUnseen(taskId);
        }
        // What waits goes again before anything sees the connection, so a request a listener of
        // the connected state makes is sent once, never again with it.
        requests.resend(send, frame);
        updates.welcomed(frame.startId, frame.version);
        said = frame;
        // Connected, and in the same state each task followed behind until its follow on this
        // connection is answered: nothing reads it as in sync in between.
        update((state) => {
          const transcripts = { ...state.transcripts };
          for (const taskId of follows.keys()) {
            const held = transcripts[taskId];
            if (held !== undefined) transcripts[taskId] = { ...held, behind: true };
          }
          const { join: _waited, needsUnreadMark: _older, ...was } = state.connection;
          return {
            ...state,
            connection: {
              ...welcomed(was, frame, clock.now(), fileLimits, shown, here === false),
              ...pairing,
            },
            transcripts,
          };
        });
        finishSignInStops(client);
        // Ahead of anything the person sends on this connection.
        for (const [id, taskId] of [...takenBack]) void closeTaken(taskId, id).catch(() => {});
        pictures.restart();
        return;
      }
      case "refused": {
        // An engine from before the wait reads no `waits` or `here` in a hello with a code: it is
        // said once more the old way, with the same code, on a socket of its own.
        if (frame.reason === "malformed" && (saidWaits || saidHere) && !ready) {
          plainHello = true;
          const refusedBy = socket;
          socket = null;
          refusedBy?.close();
          return openSocket();
        }
        address = null;
        const as = pair !== null ? "pairing" : device ? "device" : "owner";
        // Its code is right, and it said why no wait for a yes starts.
        const nobody = pair !== null && frame.nobody === true;
        update(({ widgets: _widgets, ...state }) => ({
          ...state,
          connection: {
            ...state.connection,
            status: "error",
            error: refusal(frame.reason, as, frame.removed === true),
            retryAt: null,
            ...(nobody && { join: { expiresAt: clock.now(), ended: "nobody" as const } }),
          },
        }));
        // A message that makes its own chat is in none that a later session could be asked about.
        if (store.get().connection.error?.code === DEVICE_SESSION_ENDED)
          for (const sent of sendingsNew) giveUp(sent, new OutcomeUnknownError());
        return failAll();
      }
      case "result":
      case "answer":
        if (frame.t === "answer" && frame.id === KINDS_CALL_ID && frame.ok)
          sendsInTurn =
            (frame.value as { settledPrompts?: unknown } | null)?.settledPrompts === true;
        if (frame.t === "answer" && frame.id === UNSEEN_CALL_ID) {
          if (!frame.ok && frame.reason === "unknown call") connection({ needsUnreadMark: true });
          return;
        }
        if (frame.t === "answer" && frame.id === KINDS_CALL_ID && frame.ok) {
          if ((frame.value as { parts?: unknown } | null)?.parts === true) sendsPieces?.();
          return;
        }
        // A refusal can quote what it was sent, this device's own credential too.
        return requests.settle(frame.ok ? frame : { ...frame, reason: hideOwn(frame.reason) });
      case "shell": {
        const next = listAfter(listed, frame);
        // Never shown half: asked for whole again, once, and what changed until then is in it.
        if (next === undefined) {
          if (listed !== undefined) send(shellFollow);
          listed = undefined;
          return;
        }
        listed = next;
        // One part at a time, so what the person does meanwhile never waits behind the whole list.
        if (frame.more) send({ t: "more" });
        bots = frame.bots;
        const previousSubscriptions = subscriptions;
        subscriptions = frame.subscriptions;
        offered = offeredBy(frame);
        serviceLinks = frame.serviceLinks?.links ?? [];
        shellSequence = frame.sequence;
        widgetVersion = frame.widgetVersion;
        for (const wait of reaching) {
          if (wait.sequence > frame.sequence) continue;
          reaching.delete(wait);
          wait.done();
        }
        const before = store.get();
        // A team can hide or reveal past steps without moving the chat's cursor. An older engine
        // sends every chat asked for at once, and would drop a slow connection again and again.
        if (sendsInTurn && frame.ownersAlone !== before.connection.ownersAlone) {
          cachedRecords.clear();
          for (const taskId of records.keys()) client.reload(taskId);
        } else if (sendsInTurn && frame.ownersDevice !== before.connection.ownersDevice) {
          cachedRecords.clear();
          for (const [taskId, held] of records) {
            // An owner-only card can include the address of a computer.
            if (held.requests.some((request) => request.ownerOnly)) {
              client.reload(taskId);
              continue;
            }
            if (frame.ownersDevice || !held.messages.some((message) => message.directInstruction))
              continue;
            const messages = held.messages.map(({ directInstruction: _, ...message }) => message);
            setRecord(taskId, { ...held, messages });
          }
        }
        const { gatewayId, target, connectedAt } = before.connection;
        const read = { gatewayId, target, connectedAt };
        // Before the fold, which shows no list whose machine carries no mark now.
        modelsOn.follow(frame.machines);
        const { changed, ...shell } = frame;
        const fold = () =>
          update((state) =>
            foldUsage(
              foldAccounts(
                foldShell(
                  state,
                  {
                    ...shell,
                    // Back after a break all of it is read anew, as from a whole one.
                    ...(changed && !changed.lost && { changed }),
                    bots: frame.bots.map(shownAllowed),
                    tasks: next.tasks.map(shownPreview),
                    more: next.more === true,
                  },
                  read,
                  pictures.urlOf,
                  showsServiceWaits,
                  people,
                  modelsOn.of,
                  showsWorkspaces,
                ),
                frame,
                read,
                clock.now(),
                previousSubscriptions,
              ),
              frame.subscriptions,
              offered,
              toldLimits(frame.bots),
            ),
          );
        foldAgain = fold;
        if (shellRead) {
          shellRead = false;
          fold();
          void checkArchivedLinks(on);
        } else asNews(fold);
        if (device) {
          const known = anothers;
          anothers = frame.you !== undefined && frame.you.owner !== true;
          if (known !== false) sayCarries();
        }
        const after = store.get();
        if (before.bots !== after.bots || before.tasksByBot !== after.tasksByBot) {
          // From each started task, card or not: an older engine names no recipient, so only
          // the bot that lists the task makes it a Messaged card.
          for (const [taskId, record] of records) {
            const source = record.messages.find(
              (message) => message.line?.kind === "branched-from",
            )?.line;
            if (source?.kind === "branched-from" && record.task) {
              const { botId } = record.task;
              const title = (state: ClawtrateState) =>
                state.tasksByBot[botId]?.find((task) => task.key === source.taskId)?.title;
              if (title(before) !== title(after)) {
                // Only a fresh snapshot distinguishes a deleted source from an archived one.
                if (title(after) === undefined) client.reload(taskId);
                else show(taskId);
                continue;
              }
            }
            const changed = record.items.some((item) => {
              const { startedTaskId: targetId, messagedBotId, askedBot } = item;
              if (targetId === undefined) {
                // One that started none names the bot as the list holds it.
                if (askedBot === undefined) return false;
                const asked = (state: ClawtrateState) =>
                  askedBotOf(new Map(state.bots.map(({ id, name }) => [id, name])), askedBot);
                const [was, is] = [asked(before), asked(after)];
                return was?.id !== is?.id || was?.name !== is?.name;
              }
              const lister = (state: ClawtrateState) =>
                Object.keys(state.tasksByBot).find((id) =>
                  state.tasksByBot[id]!.some((task) => task.key === targetId),
                );
              const going = (state: ClawtrateState) =>
                isGoing(
                  state.tasksByBot[lister(state) ?? ""]?.find(({ key }) => key === targetId)
                    ?.status,
                );
              const botId = messagedBotId ?? lister(after);
              const name = (state: ClawtrateState) =>
                state.bots.find((bot) => bot.id === botId)?.name;
              return (
                name(before) !== name(after) ||
                lister(before) !== lister(after) ||
                going(before) !== going(after)
              );
            });
            // A rule changed elsewhere can put a saved answer on hold while the card is open.
            const rules = (state: ClawtrateState) =>
              state.bots.find((bot) => bot.id === record.task?.botId)?.rules;
            if (
              changed ||
              (before.bots !== after.bots &&
                record.requests.some(
                  (request) => request.status === "open" && request.action?.exact,
                ) &&
                rules(before) !== rules(after))
            )
              show(taskId);
          }
        }
        pictures.follow(frame.bots);
        updates.waits(frame.updateWaits === true);
        for (const listener of [...shellListeners]) listener();
        return;
      }
      case "task.snapshot": {
        const caughtUp = answered(frame.taskId);
        // An engine before that field sends none; one that has it says null for a bot's message.
        if (frame.messages.some((message) => message.commandId === undefined))
          namesCommands = false;
        else if (frame.messages.length > 0) showedIds = true;
        if (follows.has(frame.taskId)) {
          const held = records.get(frame.taskId);
          // A long disconnect can replace the whole newest page before the reader
          // has gone far enough to let anything go. Refresh that earlier page too.
          const first = frame.messages[0]?.ordinal;
          const last = held?.messages.at(-1)?.ordinal;
          const refresh =
            letsGo &&
            held?.paged &&
            !held.gap &&
            !frame.upToDate &&
            frame.earlier &&
            first !== undefined &&
            last !== undefined &&
            held.messages.some(({ id, ordinal }) => ordinal < first && !held.apart?.includes(id))
              ? { ...held, gap: { after: Math.min(last, first - 1), before: first } }
              : held;
          const next = fromSnapshot(frame, refresh);
          setRecord(frame.taskId, next, caughtUp);
          if (refresh?.gap && next.task && !frame.upToDate) readAgain(frame.taskId, refresh);
        }
        return;
      }
      case "task.events":
      case "task.live": {
        // A follow's answer is the catch-up; every other is news.
        const catchUp = frame.t === "task.events" && answered(frame.taskId);
        const held = records.get(frame.taskId);
        if (held === undefined || !follows.has(frame.taskId)) return;
        const fold = () =>
          setRecord(
            frame.taskId,
            frame.t === "task.live"
              ? applyLive(held, frame)
              : applyEvents(catchUp ? withoutTrying(held) : held, frame.events),
            catchUp,
          );
        if (catchUp) fold();
        else asNews(fold);
        return;
      }
      case "task.trying-again": {
        const held = records.get(frame.taskId);
        if (held !== undefined && follows.has(frame.taskId))
          setRecord(frame.taskId, applyTrying(held, frame.turnId, frame.trying));
        return;
      }
      case "join.waiting": {
        if (pair === null || ready) return;
        // Nothing comes until a yes or the end of the wait, so nothing watches for silence.
        codeSpent = true;
        joinWaiting = true;
        stopWatching();
        const { expiresAt, command } = frame;
        const kept = command !== undefined && isAdministratorCommand(command);
        return connection({ join: { expiresAt, ...(kept && { command }) } });
      }
      case "join.ended":
        if (joinWaiting) endJoin(frame.end);
        return;
      case "device.paired": {
        const { codeId, deviceId, name, pairedAt } = frame;
        for (const listener of [...pairedListeners]) listener({ codeId, deviceId, name, pairedAt });
        return;
      }
      case "computers.request": {
        // All of it, so the app refuses a request with a field it doesn't expect.
        const { t: _, ...request } = frame;
        const answer = answerTo(request.requestId, ANSWER_CALL_ID, "computers.answer");
        if (carrier === null || anothers !== false) return answer({ refused: "not-allowed" });
        carrier.listener(request, answer);
        return;
      }
      case "app-settings.request": {
        const { t: _, ...request } = frame;
        const answer = answerTo(request.requestId, APP_ANSWER_CALL_ID, "app-settings.answer");
        if (appCarrier === null) return answer({ refused: "not-allowed" });
        appCarrier.listener(request, answer);
        return;
      }
      case "device.mark.ended":
        toldOfMark();
        for (const listener of [...markEndListeners]) listener(frame.end);
        return;
      case "device.marked": {
        const { deviceId, name } = frame;
        const app = frame.app === true;
        toldOfMark();
        // Sent before this connection's first shell: one from while this device was away.
        const marked = { deviceId, name, app, missed: shellRead };
        if (markedListeners.size === 0)
          markedUnheard = [...markedUnheard, marked].slice(-MAX_MARKED_UNHEARD);
        for (const listener of [...markedListeners]) listener(marked);
        return;
      }
      case "device.joined": {
        if (!people) return;
        const { deviceId, name, by } = frame;
        const joined = {
          ...{ deviceId, name, missed: shellRead },
          by: {
            ...(by.name !== undefined && { name: by.name }),
            ...(by.you === true && { you: true as const }),
          },
        };
        if (joinedListeners.size === 0)
          joinedUnheard = [...joinedUnheard, joined].slice(-MAX_MARKED_UNHEARD);
        for (const listener of [...joinedListeners]) listener(joined);
        return;
      }
      case "device.others": {
        if (!people) return;
        const here = new Set(frame.deviceIds);
        joinedUnheard = joinedUnheard.filter(({ deviceId }) => here.has(deviceId));
        for (const listener of [...othersListeners]) listener(here);
        return;
      }
      case "bot.purged": {
        const { botId, folder, copy } = frame;
        for (const [taskId, cached] of cachedRecords) {
          if (cached.task?.botId === botId) cachedRecords.delete(taskId);
        }
        const purged = {
          botId,
          ...(folder !== undefined && { folder }),
          ...(copy !== undefined && { copy }),
        };
        for (const listener of [...purgedListeners]) listener(purged);
        return;
      }
    }
  };

  /** One follow of the task answered; false when none was waiting. */
  function answered(taskId: string): boolean {
    const waiting = unanswered.get(taskId) ?? 0;
    if (waiting === 0) return false;
    if (waiting === 1) unanswered.delete(taskId);
    else unanswered.set(taskId, waiting - 1);
    return true;
  }

  /**
   * The socket `from` went: it closed, or its engine went silent (`liveness`), when it is let go at
   * once without waiting for its close. Either way what waits on the shell (`reaching`) stays.
   * Only silence on a welcomed socket retires what went (`silenced`); anything else is a drop.
   */
  const dropped = (from: EngineSocket, how: "closed" | "silent" = "closed") => {
    if (from !== socket) return;
    // A socket never welcomed took no command: its end, silent or not, neither spends nor revokes
    // the one resend a command cut off before it still has (#2578).
    const wasWelcomed = ready;
    stopWatching();
    socket = null;
    ready = false;
    if (how === "silent") {
      from.close();
      for (const listener of [...silentListeners]) listener();
    }
    if (joinWaiting) return endJoin("closed");
    if (address === null) return;
    if (how === "silent" && wasWelcomed) requests.silenced();
    else requests.dropped();
    if (!reconnect) return connection({ status: "reconnecting", retryAt: null });
    // The engine's own update restarts it: tried again on an even, short wait until its welcome or
    // the restart's wait ends. The count starts again there, so the backoff after starts afresh.
    const restarting = store.get().engineUpdate?.phase === "restarting";
    const wait = restarting ? RESTART_RETRY_MS : retryWait(attempt);
    attempt = restarting ? 0 : attempt + 1;
    connection({ status: "reconnecting", retryAt: clock.now() + wait });
    cancelRetry = clock.after(wait, () => {
      cancelRetry = null;
      openSocket();
    });
  };

  /**
   * Watches `on` for silence (`liveness`), by the clock's monotonic `elapsed`, never the wall clock:
   * the socket is let go `SILENT_MS` after the dial, or once welcomed after the last valid frame it
   * brought (a frame before the welcome counts for nothing). Once welcomed, a `ping` goes after
   * `PING_AFTER_MS` of silence and every as long again, one at a time. Each look waits no longer
   * than the time left. A look that comes strictly more than `STALL_MS` late means this process
   * stalled: the engine is asked once (once welcomed) and has until `RESUME_MS` from then, when that
   * is later than its deadline, once in a silence. A frame that arrives once a look is due has that
   * look taken first (`stillWatched`), so the order of the two never changes the outcome. A look that
   * finds more bytes than the last one takes them as heard just then. A short sleep makes no look that
   * late, and a clock that stands still in a sleep none at all: there the host says it (`woke`).
   */
  function watch(on: EngineSocket) {
    stopWatching();
    if (!liveness) return;
    const elapsed = clock.elapsed ?? monotonic;
    let deadline = elapsed() + SILENT_MS;
    let nextPing = elapsed() + PING_AFTER_MS;
    let extended = false;
    /** The bytes that had come in at the last look. */
    let had = 0;
    let cancel = () => {};
    /** When the look waited for now is due. */
    let due = 0;
    /** The look at `at`: whether the socket is still kept. */
    const look = (at: number): boolean => {
      let probe = false;
      const late = at - due > STALL_MS;
      const has = on.received?.() ?? 0;
      const opens = on.timed === true && on.readyState !== OPEN;
      // What came in over a stall may be from before it, and says nothing of now.
      if (opens || (has > had && !late)) {
        deadline = at + SILENT_MS;
        extended = false;
      }
      had = has;
      if (late && !extended && at + RESUME_MS > deadline) {
        deadline = at + RESUME_MS;
        extended = true;
        probe = true;
      }
      if (at >= deadline) {
        dropped(on, "silent");
        return false;
      }
      if (probe || at >= nextPing) {
        if (ready) send({ t: "ping" });
        nextPing = at + PING_AFTER_MS;
      }
      return true;
    };
    const next = () => {
      const now = elapsed();
      // It looks as often before a welcome as after, so a stall is seen as soon: it only pings after.
      // The look keeps its real due time, so a pause before this registers is measured like one
      // after: only the wait is clamped.
      due = Math.min(nextPing, deadline);
      cancel = clock.after(Math.max(0, due - now), () => {
        if (on === socket && look(elapsed())) next();
      });
    };
    next();
    stillWatched = () => {
      const at = elapsed();
      if (at < due) return true;
      cancel();
      if (!look(at)) return false;
      next();
      return true;
    };
    /** Ends the question under way (`askNow`), and closes what was opened for it. */
    let endAsk: (() => void) | null = null;
    /** The second connection is being opened, or is open. */
    let looking = false;
    let pieces = false;
    sendsPieces = () => (pieces = true);
    /** The bytes that had come in as the wait for the answer began. */
    let hadAsking = 0;
    /**
     * Whether the answer may only be behind something long on a slow connection: what this app sent,
     * what is still coming in, or, from an engine that sends no pieces, a chat or a read that comes
     * whole.
     */
    const mayBeSlow = () =>
      requests.carriesLarge() ||
      (on.received?.() ?? 0) > hadAsking ||
      (!pieces && (unanswered.size > 0 || requests.reads()));
    /** Waits for the answer from now, and with none looks whether the engine answers `beside`. */
    const awaitAnswer = (): void => {
      endAsk?.();
      hadAsking = on.received?.() ?? 0;
      const cancelWait = clock.after(ASK_MS, () => {
        endAsk = null;
        if (on !== socket || address === null) return;
        if (mayBeSlow()) return awaitAnswer();
        const other = beside!(address);
        looking = true;
        let cancelLast = () => {};
        endAsk = () => {
          endAsk = null;
          looking = false;
          cancelLast();
          other.onopen = other.onclose = null;
          other.close();
        };
        // A socket that fails says so before it closes, also once nothing waits for it.
        other.onerror = () => {};
        other.onopen = () => {
          cancelLast = clock.after(BESIDE_MS, () => {
            if (on !== socket) return;
            if (mayBeSlow()) awaitAnswer();
            else dropped(on, "silent");
          });
        };
        // It says nothing of the first one: with no network, neither gets anywhere.
        other.onclose = () => endAsk?.();
      });
      endAsk = () => {
        endAsk = null;
        cancelWait();
      };
    };
    ask = (anew) => {
      if (beside === undefined || !ready) return;
      // One dialled before the network changed may never get anywhere: it is dialled again.
      if (endAsk !== null && !(anew && looking)) return;
      send({ t: "ping" });
      awaitAnswer();
    };
    heard = (kind) => {
      const at = elapsed();
      had = on.received?.() ?? 0;
      deadline = at + SILENT_MS;
      nextPing = at + PING_AFTER_MS;
      extended = false;
      // Anything else may have been on its way before the connection died: its time runs again.
      if (kind === "pong") endAsk?.();
      else if (endAsk !== null) awaitAnswer();
    };
    // A piece keeps the socket and takes no ping back: the engine hears from this app meanwhile too.
    arriving = () => {
      had = on.received?.() ?? 0;
      deadline = elapsed() + SILENT_MS;
      extended = false;
      if (endAsk !== null) awaitAnswer();
    };
    unwatch = () => {
      cancel();
      endAsk?.();
    };
    woke = () => {
      // A dial has its own time, as one that waits for Tailscale's check does.
      if (!ready) return;
      cancel();
      const at = elapsed();
      // What came in until now may be from before the sleep, and says nothing of now.
      had = on.received?.() ?? 0;
      deadline = at + RESUME_MS;
      nextPing = at + PING_AFTER_MS;
      extended = true;
      send({ t: "ping" });
      next();
    };
  }
  function stopWatching() {
    unwatch?.();
    unwatch = null;
    heard = null;
    arriving = null;
    ask = null;
    sendsPieces = null;
    woke = null;
    stillWatched = null;
  }

  /** The wait ended with no yes: its code is used up, and it shows as a refused code does. */
  const endJoin = (end: NonNullable<JoinWait["ended"]>) => {
    leaveJoin(end);
    address = null;
    connection({ status: "error", error: refusal("credential", "pairing"), retryAt: null });
    failAll();
  };
  /** The state says how a wait ended, when one was under way. */
  const leaveJoin = (end: NonNullable<JoinWait["ended"]>) => {
    if (!joinWaiting) return;
    joinWaiting = false;
    const { join } = store.get().connection;
    if (join !== undefined) connection({ join: { ...join, ended: end } });
  };

  /**
   * Where this device runs, said on the socket that was welcomed, unless its hello said it. An engine
   * from before the call answers that it doesn't know it, and nothing more is done about it.
   */
  const sayHere = (engineId: string) => {
    const welcomedOn = socket;
    const say = (runsHere: boolean | undefined) => {
      if (runsHere === undefined || socket !== welcomedOn || !ready) return;
      send({ t: "call", id: HERE_CALL_ID, kind: "device.here", payload: { here: runsHere } });
    };
    if (typeof here === "function") void here(engineId).then(say, () => {});
    else say(here);
  };

  const openSocket = () => {
    if (address === null) return;
    saidWaits = false;
    saidHere = false;
    // A code that went to a wait is never sent again, whatever dials next.
    if (pair !== null && codeSpent) {
      address = null;
      return connection({
        status: "error",
        error: refusal("credential", "pairing"),
        retryAt: null,
      });
    }
    const opened = open(address);
    const long = { text: "" };
    socket = opened;
    // A dial after the first welcome waits for its own welcome no longer than silence is allowed.
    if (verified) watch(opened);
    else stopWatching();
    opened.onopen = () => {
      if (opened !== socket) return;
      const protocol = ENGINE_PROTOCOL;
      if (pair === null) return send({ t: "hello", protocol, credential: credential ?? "" });
      if (plainHello) return send({ t: "hello", protocol, pair });
      // That it can wait for a yes, and where it runs when its host knows that without the engine.
      saidWaits = waits === true;
      saidHere = typeof here === "boolean";
      send({
        t: "hello",
        protocol,
        pair,
        ...(waits && { waits }),
        ...(typeof here === "boolean" && { here }),
      });
    };
    opened.onmessage = (event: { data: unknown }) => {
      if (opened === socket) receive(event.data, opened, long);
    };
    opened.onclose = () => dropped(opened);
    opened.onerror = () => {};
  };

  /** Closes the socket this client chose to close: nothing reconnects by itself. */
  const close = () => {
    leaveJoin("closed");
    stopWatching();
    cancelRetry?.();
    cancelRetry = null;
    const closing = socket;
    socket = null;
    ready = false;
    closing?.close();
    failAll();
  };

  /** The socket goes, as in a drop: what waits is sent again once on the next welcome. */
  const drop = () => {
    leaveJoin("closed");
    stopWatching();
    cancelRetry?.();
    cancelRetry = null;
    const closing = socket;
    socket = null;
    ready = false;
    closing?.close();
    requests.dropped();
  };

  /** The connection ended for good: what waits on an answer, or on the shell, will never know. */
  const failAll = () => {
    requests.fail();
    for (const wait of reaching) wait.fail(new OutcomeUnknownError());
    reaching.clear();
  };

  /** Another engine at the same address: nothing held of the old one stays, or is sent to it. */
  const forgetEngine = () => {
    showedIds = false;
    updates.forget();
    requests.forget();
    for (const wait of reaching) wait.fail(new OutcomeUnknownError());
    reaching.clear();
    clearRecords();
    forgetSendings();
    listed = undefined;
    bots = [];
    pictures.forget();
    modelsOn.forget();
    subscriptions = null;
    shellSequence = 0;
    widgetVersion = undefined;
    update((state) => ({
      ...initialState,
      transcripts: openTranscripts(),
      connection: state.connection,
    }));
  };

  /** A command's answer once the shell shows what it did: a stream's frame comes on its own. */
  // An answer the shell never caught up to is unknown, but the ids it made are kept with it.
  const reached = (committed: Committed, signal?: AbortSignal): Promise<Committed> =>
    committed.sequence <= shellSequence
      ? Promise.resolve(committed)
      : new Promise((resolve, reject) => {
          const done = () => {
            signal?.removeEventListener("abort", giveUp);
            resolve(committed);
          };
          const fail = (error: unknown) => {
            signal?.removeEventListener("abort", giveUp);
            reject(
              error instanceof OutcomeUnknownError
                ? new OutcomeUnknownError(error.message, committed.made, committed.at)
                : error,
            );
          };
          const wait = { sequence: committed.sequence, done, fail };
          reaching.add(wait);
          const giveUp = () => {
            if (reaching.delete(wait)) fail(new OutcomeUnknownError());
          };
          if (signal?.aborted) giveUp();
          else signal?.addEventListener("abort", giveUp, { once: true });
        });

  /** The socket a request goes out on now, or null when there is no engine to send it to. */
  const sender = () =>
    address === null
      ? null
      : (frame: ClientFrame) => {
          if (!ready || socket?.readyState !== OPEN) return false;
          send(frame);
          return true;
        };

  /** A message pressed now, until it settles: once it goes it has `SENDS_ITSELF_MS`. */
  const startSend = (id: string): Sent => {
    let reject = (_why: Error) => {};
    const over = new Promise<never>((_resolve, fail) => (reject = fail));
    over.catch(() => {});
    let isOut = () => {};
    const out = new Promise<void>((resolve) => (isOut = resolve));
    const went = {
      id,
      times: 0,
      get sends() {
        return went.times;
      },
      set sends(times: number) {
        const first = went.times === 0 && times > 0;
        went.times = times;
        if (!first) return;
        // Its files may have taken longer than all the time it has.
        sent.at = clock.now();
        arm(SENDS_ITSELF_MS);
        isOut();
      },
    };
    let cancel = () => {};
    let lastLook = false;
    let cancelCheck: (() => void) | undefined;
    const stop = () => {
      cancel();
      cancelCheck?.();
    };
    const arm = (ms: number) => {
      cancel();
      cancel = clock.after(ms, () => sent.end(unsure()));
    };
    // A connection lost before sleep may still be down on wake. Check the wall clock
    // while waiting too, keeping the original timer for ten minutes spent awake.
    const check = () => {
      cancelCheck = undefined;
      sent.lost();
    };
    const sent: Sent = {
      went,
      out,
      at: clock.now(),
      over,
      ended: false,
      end(why) {
        stop();
        sent.ended = true;
        reject(why);
      },
      settled: stop,
      lost() {
        if (went.times === 0 || lastLook) return;
        if (clock.now() - sent.at < SENDS_ITSELF_MS) {
          cancelCheck ??= clock.after(5_000, check);
          return;
        }
        // Once, however often the connection ends from then on.
        lastLook = true;
        cancelCheck?.();
        arm(LAST_LOOK_MS);
      },
    };
    return sent;
  };

  const settleSend: EngineClient["settleSend"] = async (taskId, id) => {
    if (!isMessageSendId(id)) return null;
    const late = new AbortController();
    const cancel = clock.after(LAST_LOOK_MS, () => late.abort());
    try {
      const [payload, settleId] = [{ taskId, commandId: id }, messageSettleIdOf(id)];
      const { made } = await client.commandOnce("message.settle", payload, settleId, late.signal);
      showedIds = true;
      return made[0] ?? false;
    } catch (error) {
      if (error instanceof OutcomeUnknownError || !client.sendsNow()) throw error;
      return null;
    } finally {
      cancel();
    }
  };

  /**
   * On the next connection to its engine, whether a message whose answer never came may go again:
   * undefined when it may, else its answer, read in its task, or a throw with why it comes back.
   * Its task is read first, so nothing goes behind something newer, or twice. It isn't there yet,
   * but may still be on its way there: it only comes back with its id closed. `refused`: the engine
   * refused it when it went again, which doesn't say that it never took it, or never will. One that
   * never went, its files cut off by a pause, has nothing to be looked for: it only waits its turn.
   */
  const lookAgain = async (
    kind: string,
    payload: Payload,
    sent: Sent,
    going: Going | null,
    refused: unknown,
  ): Promise<Committed | undefined> => {
    const never = sent.went.sends === 0;
    const since = never ? clock.now() : sent.at;
    const cancelOld = never
      ? clock.after(SENDS_ITSELF_MS, () => sent.end(new GivenBack(BACK.old)))
      : () => {};
    if (going !== null && going.row.carried === undefined) {
      going.row = { ...going.row, carried: "waiting" };
      show(going.taskId);
    }
    // In the order they were pressed: one behind another that came back comes back too.
    const cameBack = (await Promise.all(going?.before.map(({ done }) => done) ?? [])).some(
      (why) => why !== undefined,
    );
    const taskId = going?.taskId;
    if (taskId !== undefined) client.follow(taskId, true);
    let stop = () => {};
    const record = await Promise.race([
      new Promise<TaskRecord | null>((resolve) => {
        const check = () => {
          const now = client.sendsNow();
          const carried = now ? "again" : "waiting";
          if (going !== null && going.row.carried !== carried) {
            going.row = { ...going.row, carried };
            show(going.taskId);
          }
          if (!now) return;
          if (taskId === undefined) return resolve(null);
          const held = records.get(taskId);
          // Only as this connection has it: what was held may be from before.
          if (held !== undefined && !unanswered.has(taskId)) resolve(held);
        };
        stop = store.subscribe(check);
        check();
      }),
      sent.over,
    ]).finally(() => {
      stop();
      cancelOld();
      if (taskId !== undefined) client.unfollow(taskId, true);
    });
    const old = clock.now() - since >= SENDS_ITSELF_MS;
    const repeats = canRepeat({ frame: { kind, payload } }, store.get().connection);
    if (record === null || going === null) {
      if (refused !== undefined || old || !repeats) throw unsure();
      return undefined;
    }
    if (record.task === null)
      throw new GivenBack(
        store.get().bots.some((bot) => bot.id === going.botId) ? BACK.chatGone : BACK.botGone,
      );
    const { messages } = record;
    const there = messages.find(
      (message) => message.commandId === sent.went.id || message.id === going.messageId,
    );
    if (there !== undefined) return { sequence: 0, made: [there.id] };
    // Only the newest part says what came since: above it, messages may have been let go.
    const newest = newestPart(record);
    const more = record.earlier || record.gap !== undefined;
    const from = newest.findIndex((message) => message.id === going.after);
    const before = new Set(going.before.map(({ went }) => went.id));
    const newer = newest
      .slice(from + 1)
      .some(
        (message) =>
          message.role === "person" &&
          message.checkInId === null &&
          message.fromBot === null &&
          !going.waits.has(message.id) &&
          !before.has(message.commandId ?? ""),
      );
    // Where it was pressed isn't in what was read: never told by the time, as two clocks may differ.
    const placed = going.read && (going.after === undefined ? !more : from >= 0);
    if (!namesCommands && !never) throw unsure();
    // Then it may be further up, or something newer be there: it never goes again.
    const inPart = !placed && (more || newer);
    const lost = inPart || cameBack || !repeats;
    const why = old ? BACK.old : lost ? BACK.lost : newer ? BACK.newer : null;
    if (why === null && refused === undefined) return undefined;
    if (never) throw new GivenBack(why ?? BACK.lost);
    let taken: string | false | null;
    try {
      taken = await Promise.race([settleSend(going.taskId, sent.went.id), sent.over]);
    } catch (error) {
      if (sent.ended) throw error;
      sent.lost();
      return lookAgain(kind, payload, sent, going, refused);
    }
    if (taken === null) throw unsure();
    if (taken === false) throw refused ?? new GivenBack(why ?? BACK.lost);
    return { sequence: 0, made: [taken] };
  };

  /**
   * Sends a person's message until the engine answers it, always the same command under the same
   * id, which the engine runs once however often it comes (its receipt).
   */
  const carry = async (
    kind: string,
    payload: Payload,
    sent: Sent,
    going: Going | null,
  ): Promise<Committed> => {
    for (;;) {
      let refused: unknown;
      try {
        const asked = requests.addMessage(kind, payload, sent.went, sender());
        // A connection that died is noticed by its message, not only by the next silence.
        ask?.(false);
        return (await Promise.race([asked, sent.over])) as Committed;
      } catch (error) {
        // Given up on meanwhile: it ends with why, not with the lost answer.
        if (sent.ended) return sent.over;
        if (sent.went.sends === 0) throw error;
        if (error instanceof EngineRefusal || error instanceof NotAvailable) {
          if (sent.went.sends === 1) throw error;
          refused = error;
        } else {
          sent.lost();
          // It didn't go, though there is a connection: tried again a little later.
          if (!(error instanceof OutcomeUnknownError)) {
            const pause = new Promise<void>((resolve) => void clock.after(RETRY_FIRST_MS, resolve));
            await Promise.race([pause, sent.over]);
          }
        }
      }
      const answer = await lookAgain(kind, payload, sent, going, refused);
      if (answer !== undefined) return answer;
    }
  };

  const client: EngineClient = {
    store,
    readsRoutineFiles,
    get state() {
      return store.get();
    },
    handlingEvent: () => live,
    afterWake: () => woke?.(),
    get engineKey() {
      const key: unknown = ready ? said?.key : undefined;
      return typeof key === "string" && PIN_PATTERN.test(key) ? key : null;
    },
    get lan() {
      return ready ? said?.lan : undefined;
    },
    get withApp() {
      return ready && said?.computer?.withApp === true;
    },
    async start() {},
    async savedSettings(): Promise<ConnectionSettings | null> {
      return address === null ? null : { url: address, token: null };
    },
    async connect({ url, token, engineId: expected }: ConnectOptions) {
      // Refused before anything changes: no status says an address it won't dial is being dialled.
      if (!dialable(url)) throw new Error("The engine's address must start with ws:// or wss://.");
      if (reconnect) close();
      else drop();
      if (token) {
        if (token !== credential) forgetSignIns(client);
        credential = token;
        hideOwn = makeHide(credential);
      }
      const target = store.get().connection.target + 1;
      // A new address is another engine unless the host says it is the same one this client last
      // let in (its port changed): then what is held stays, until a welcome says otherwise.
      const same = expected !== undefined && expected === engineId;
      const fresh = url !== store.get().connection.gatewayUrl && !same;
      if (fresh) {
        clearRecords();
        listed = undefined;
        // What waits for its answer keeps its row while it may still go to the same engine.
        if (reconnect) forgetSendings();
        bots = [];
        pictures.forget();
        modelsOn.forget();
        subscriptions = null;
        shellSequence = 0;
        widgetVersion = undefined;
        // What waits is sent only to the engine it was meant for: another one forgets it.
        if (reconnect) engineId = null;
      }
      address = url;
      attempt = 0;
      // A wait for a yes belongs to the dial it came on.
      const { join: _waited, ...was } = fresh ? initialConnection() : store.get().connection;
      update((state) => ({
        ...(fresh ? { ...initialState, transcripts: openTranscripts() } : state),
        connection: {
          ...was,
          status: "connecting",
          clientId,
          gatewayUrl: url,
          target,
          error: null,
          retryAt: null,
        },
      }));
      // A name the engine would refuse is never dialled with: the person changes it.
      if (pair !== null && !isDeviceName(pair.name)) {
        address = null;
        return connection({ status: "error", error: DEVICE_NAME_ERROR, retryAt: null });
      }
      openSocket();
    },
    suspend() {
      close();
      connection({ status: "disconnected", retryAt: null });
    },
    pause() {
      paused = true;
      drop();
      connection({ status: "disconnected", retryAt: null });
    },
    stopped,
    idle: () =>
      new Promise((resolve) => {
        idleWaiters.add(resolve);
        if (waiting === 0) clock.after(0, wake);
      }),
    retry() {
      if (address === null || socket !== null) return;
      cancelRetry?.();
      cancelRetry = null;
      // A try the person asked for starts the waits again from the first.
      attempt = 0;
      connection({ status: "connecting", retryAt: null });
      openSocket();
    },
    askNow: () => ask?.(true),
    disconnect() {
      forgetSignIns(client);
      updates.forget();
      close();
      verified = false;
      address = null;
      clearRecords();
      forgetSendings();
      listed = undefined;
      bots = [];
      pictures.forget();
      modelsOn.forget();
      subscriptions = null;
      shellSequence = 0;
      widgetVersion = undefined;
      engineId = null;
      const { target } = store.get().connection;
      update(() => ({
        ...initialState,
        transcripts: openTranscripts(),
        connection: { ...initialConnection(), status: "disconnected", target: target + 1 },
      }));
    },
    stop() {
      close();
      verified = false;
      address = null;
      for (const sent of [...sendings.values(), ...sendingsNew])
        giveUp(sent, new OutcomeUnknownError());
      ended();
    },
    command(kind, payload, outgoing) {
      if (kind === "message.send" && Array.isArray(payload.quotes)) {
        if (!payload.quotes.length) {
          payload = { ...payload };
          delete payload.quotes;
        } else if (!store.get().connection.replyQuotes)
          return Promise.reject(new Error("Update the engine to send quotes from replies."));
      }
      if (
        kind === "message.send" &&
        ((payload.asRun !== undefined && !store.get().connection.sendsAsRun) ||
          (payload.retryOn !== undefined && !store.get().connection.retryTargets))
      )
        return Promise.reject(new Error(UPDATE_TO_TRY_AGAIN));
      const going = outgoing === undefined ? undefined : sendings.get(outgoing.id);
      // Taken back, or its engine left, while its files went up: nothing of it goes.
      if (outgoing !== undefined && going === undefined)
        return Promise.reject(new Error(NOT_CONNECTED));
      const asked =
        going === undefined
          ? (requests.add("command", kind, payload, sender()) as Promise<Committed>)
          : carry(kind, payload, going, going);
      // Its answer names the message it made: the row goes once the record holds that one.
      if (going !== undefined) {
        asked.then(
          ({ made, sequence }) => {
            going.messageId = made[0] ?? null;
            const held = records.get(going.taskId);
            // Found there, not answered (`lookAgain`): it may stand further up than is read here.
            const found = sequence === 0 && sendings.delete(going.went.id);
            if (found) going.arrived = true;
            if (found || (held !== undefined && arrived(going.taskId, held))) show(going.taskId);
          },
          () => {},
        );
      }
      return tracked(asked.then(reached));
    },
    async stopTurn(taskId, turnId) {
      // Asked again: what the last one was refused with is over.
      if (stopErrors.delete(turnId)) show(taskId);
      const kept = stopErrors;
      try {
        const { committed, sequence } = await client.command("turn.stop", { turnId });
        // An older engine's word for one it hasn't saved: it is nowhere in the record.
        if (committed === false && sequence === 0) throw new OutcomeUnknownError();
      } catch (error) {
        const unknown = error instanceof OutcomeUnknownError;
        // Once taken it went through, though the shell never caught up to it. And nothing is kept
        // of one whose engine was left meanwhile.
        if (!(unknown && error.made !== undefined) && kept === stopErrors) {
          stopErrors.set(turnId, {
            ...{ taskId, stopError: (error as Error).message, stopErrorAt: clock.now() },
            ...(unknown && { stopUnconfirmed: true as const }),
          });
          if (stopErrors.size > MAX_STOP_ERRORS) stopErrors.delete(stopErrors.keys().next().value!);
          show(taskId);
        }
        throw error;
      }
    },
    // The recorded message that replaces the outgoing row keeps this id, for what follows the row.
    // One handed to another bot is another command, which can't be settled.
    sending(taskId, shown, send, id = shown.handTo ? randomId() : newSendId()) {
      // Where the engine will put it, by what the record holds now: into the running turn, after
      // the turns waiting, or a turn of its own.
      const turns = records.get(taskId)?.turns ?? [];
      const waits = new Set(
        turns.flatMap(({ status, messageId }) => (status === "queued" ? [messageId] : [])),
      );
      const after = records.get(taskId)?.messages.findLast(({ id }) => !waits.has(id))?.id;
      const running = runningTurn(records.get(taskId));
      const steer = running?.steers && !shown.queue && !shown.handTo ? running.turn : undefined;
      const busy =
        !shown.handTo &&
        turns.some((turn) => turn.status === "running" || turn.status === "queued");
      // Questions can stay open after their turn ends. Only this turn can hold a send.
      const drawn = store.get().transcripts[taskId];
      const held =
        !shown.handTo &&
        drawn &&
        activeRun(drawn)?.pendingCards.some((card) => card.kind === "question");
      const row: OutgoingMessage = {
        id,
        text: shown.text,
        mode: steer ? "steer" : busy ? "queue" : "new",
        status: held ? "held" : "sending",
        runId: steer?.id ?? null,
        messageSeq: null,
        leftAt: null,
        createdAt: clock.now(),
        error: null,
        attachments: shown.attachments,
        ...(shown.app && { app: shown.app }),
        ...(shown.quotes?.length && { quotes: shownQuotes(shown.quotes, hideOwn) }),
        ...(shown.replyToId && { replyToId: shown.replyToId }),
        ...(shown.callId && { callId: shown.callId }),
        ...(shown.handTo && { handTo: shown.handTo }),
        onItsWay: true,
      };
      const sent = startSend(id);
      const { went } = sent;
      const before = [...sendings.values()].filter((each) => each.taskId === taskId);
      // Asked to wait on a client that holds, it goes after this client's messages to the task still
      // on their way, never ahead of one, and only if they all go; meanwhile it shows as waiting.
      // Any goes so after one that goes again after a lost connection, and never overtakes one
      // whose files are still going up. Pressed with no connection it is refused at once, as ever.
      const queues = shown.queue === true && holdsQueued;
      const behind = !queues && client.sendsNow() && before.some(({ row }) => row.carried);
      const ahead =
        queues || behind
          ? before.map(({ done }) => done)
          : before
              .filter(({ went }) => went.sends === 0)
              .map((each) => Promise.race([each.out, each.done]));
      const waiting: OutgoingMessage = queues
        ? { ...row, mode: "queue", status: "queued" }
        : { ...row, carried: "again" };
      let settle = (_why?: unknown) => {};
      const done = new Promise<unknown>((resolve) => (settle = resolve));
      const going: Going = Object.assign(sent, {
        taskId,
        botId: records.get(taskId)?.task?.botId,
        shown,
        read: records.has(taskId),
        after,
        waits,
        before,
        row: behind || (queues && ahead.length > 0) ? waiting : row,
        messageId: null,
        arrived: false,
        done,
      });
      sendings.set(id, going);
      show(taskId);
      const waited =
        ahead.length === 0
          ? Promise.resolve(undefined)
          : new Promise<"now" | undefined>((resolve, reject) => {
              const end = (how: "now" | Error | undefined) => {
                if (!going.wait) return;
                delete going.wait;
                if (how instanceof Error) return reject(how);
                going.row = row;
                show(taskId);
                resolve(how);
              };
              going.wait = end;
              void Promise.all(ahead).then((whys) => {
                const why = whys.find((each) => each !== undefined);
                end(
                  why === undefined
                    ? undefined
                    : new CameBack(
                        why instanceof GivenBack
                          ? BACK.lost
                          : why instanceof Error
                            ? why.message
                            : String(why),
                      ),
                );
              });
            });
      const sending = waited.then((how) => {
        // An engine from before `queue`, met on a reconnect while it waited, would steer it.
        if (queues && ahead.length > 0 && !how && store.get().connection.queueSends !== true)
          throw new NotAvailable();
        // Taken back, or its engine left, while it waited.
        if (going.ended) return going.over;
        return send({ id, over: going.over, ...(how && { now: true as const }) });
      });
      const answer = Promise.race([sending, going.over]).then(
        (made) => {
          going.settled();
          settle();
          return made;
        },
        async (error: unknown) => {
          going.settled();
          const lost = went.sends > 0 && error instanceof OutcomeUnknownError;
          // Its answer came, and only the shell's catching up to it was lost: the engine took it.
          const answered = lost && error.made !== undefined;
          // An answer that doesn't come in time leaves it unknown too.
          const found =
            lost && took !== null && !going.arrived
              ? await took(taskId, id, after).catch(() => null)
              : null;
          if (found === true) {
            going.arrived = true;
            sendings.delete(id);
          }
          const kept = sendings.get(id) === going;
          // Gone on its way, or taken away by the person, it holds back none behind it.
          const gone = going.arrived || (kept && answered);
          const byPerson = error instanceof Withdrawn || going.byPerson === true;
          settle(gone || byPerson ? undefined : error);
          // The engine's own message is in the chat: nothing is given back.
          if (going.arrived) throw Object.assign(markUnanswered(error), { arrived: true });
          // The engine took it: it stays, and the engine's own message replaces it.
          if (gone) {
            going.row = { ...row, unanswered: true };
            show(taskId);
            throw markUnanswered(error);
          }
          if (kept) {
            sendings.delete(id);
            show(taskId);
          }
          // It never went or never came, or its engine was forgotten, left or changed with it: the
          // composer gives it back, and the person sends it again or not.
          if (lost) throw found === false ? new GivenBack(BACK.lost) : unsure();
          throw error instanceof OutcomeUnknownError ? new Error(NOT_CONNECTED) : error;
        },
      );
      const end = answer.then(
        () => null,
        (error: Error) => (unansweredSend(error) ? null : error),
      );
      ends.set(id, end);
      void end.then(() => {
        if (over.push(id) > MAX_ENDS) ends.delete(over.shift()!);
      });
      return answer;
    },
    sendingNew(kind, payload) {
      const sent = startSend(randomId());
      sendingsNew.add(sent);
      return tracked(
        carry(kind, payload, sent, null)
          .then(reached)
          .then(
            (committed) => {
              sent.settled();
              sendingsNew.delete(sent);
              return committed;
            },
            (error: unknown) => {
              sent.settled();
              sendingsNew.delete(sent);
              if (!(error instanceof OutcomeUnknownError)) throw error;
              // As `sending`: the engine made it, or it can't be known.
              throw error.made === undefined ? unsure() : markUnanswered(error);
            },
          ),
      );
    },
    takeBack(taskId, rowId) {
      const going = sendings.get(rowId);
      if (going?.taskId !== taskId || (going.wait && going.shown.queue)) return false;
      const { id, sends } = going.went;
      let cancel = () => {};
      const end = (made: string | false | null) => {
        cancel();
        if (going.ended) return;
        if (typeof made === "string") {
          // It is in the chat, so nothing of it is given back.
          going.arrived = true;
          sendings.delete(rowId);
          show(taskId);
          going.end(new OutcomeUnknownError());
        } else if (!going.arrived) {
          going.byPerson = true;
          going.end(made === null ? unsure() : new GivenBack(BACK.taken, "send-taken-back"));
        }
      };
      if (sends === 0) end(false);
      else if (!client.sendsNow()) {
        takenBack.set(id, taskId);
        end(null);
      } else if (!takenBack.has(id)) {
        going.row = { ...going.row, takingBack: true };
        show(taskId);
        cancel = clock.after(TAKE_BACK_MS, () => end(null));
        void closeTaken(taskId, id).then(end, () => end(null));
      }
      return true;
    },
    ended: async (id) => ends.get(id),
    settleSend,
    replacedBy(by) {
      took = by;
    },
    computersBeside(names) {
      shown = (name) => nameBeside(name, names);
      const was = store.get().connection.computer;
      if (said === null || !was) return;
      const computer = computerOf(said, shown, here === false);
      if (computer === was) return;
      update((state) => ({
        ...state,
        connection: { ...state.connection, computer },
        accounts: accountsOn(state.accounts, was, computer),
        transcripts: Object.fromEntries(
          Object.entries(state.transcripts).map(([taskId, transcript]) => [
            taskId,
            transcript.runsOn ? { ...transcript, runsOn: computer } : transcript,
          ]),
        ),
      }));
    },
    knowsIds: () => showedIds && namesCommands,
    async holds(taskId, id, after) {
      const open = follows.has(taskId);
      // Never satisfy a send confirmation from a stale cached record.
      cachedRecords.delete(taskId);
      client.follow(taskId, true);
      // One already open may have been read before: it is read again.
      if (open) client.reload(taskId);
      let stop = () => {};
      const read = new Promise<TaskRecord>((resolve) => {
        const check = () => {
          const held = records.get(taskId);
          if (held !== undefined) resolve(held);
        };
        stop = store.subscribe(check);
        check();
      });
      let cancel = () => {};
      const late = new Promise<never>((_resolve, fail) => {
        cancel = clock.after(LAST_LOOK_MS, () => fail(new OutcomeUnknownError()));
      });
      const record = await Promise.race([read, stopped, late]).finally(() => {
        cancel();
        stop();
        client.unfollow(taskId, true);
      });
      if (record === null) return null;
      const { messages, earlier, gap } = record;
      if (messages.some((message) => message.commandId === id)) return true;
      const whole =
        (!earlier && gap === undefined) || newestPart(record).some(({ id }) => id === after);
      // No task: it is gone, or this device may not see it, which looks the same.
      return namesCommands && whole && record.task !== null ? false : null;
    },
    goesAgain(id) {
      const going = sendings.get(id);
      if (!paused || !going) return null;
      going.resuming = true;
      return lookAgain("message.send", {}, going, going, undefined).finally(() => {
        delete going.resuming;
      });
    },
    going(taskId, rowId) {
      const going = sendings.get(rowId);
      return going?.taskId === taskId ? going.shown : undefined;
    },
    endWait(taskId, rowId, how) {
      const going = sendings.get(rowId);
      if (going?.taskId !== taskId || !going.wait) return false;
      going.wait(how);
      return true;
    },
    landed(taskId, rowId) {
      const going = sendings.get(rowId);
      if (going?.taskId !== taskId) return;
      going.arrived = true;
      sendings.delete(rowId);
      show(taskId);
    },
    async findLetGo(taskId, is) {
      const { gap } = records.get(taskId) ?? {};
      for (let after = gap?.after; gap && after! < gap.before - 1;) {
        const read = await readBelow(taskId, after!, MAX_HISTORY_ITEMS, false);
        if ("passed" in read) throw new OutcomeUnknownError();
        const found = read.page.messages.find(is);
        if (found) return found.id;
        if (!read.page.later) break;
        after = read.page.through;
      }
      return null;
    },
    read: (kind, payload) => tracked(requests.add("read", kind, payload, sender())),
    // Ready means this engine has welcomed this connection, as the state shows it now: not while a
    // welcome is still being folded in, and never for another engine's work.
    sendsNow: () =>
      address !== null &&
      ready &&
      socket?.readyState === OPEN &&
      store.get().connection.status === "connected" &&
      store.get().connection.gatewayId === engineId,
    readNow(kind, payload) {
      if (!client.sendsNow()) return null;
      return tracked(requests.add("read", kind, payload, sender(), undefined, true));
    },
    commandOnce(kind, payload, id, signal) {
      if (signal?.aborted) return Promise.reject(new OutcomeUnknownError());
      if (!client.sendsNow()) return Promise.reject(new Error(NOT_CONNECTED));
      const asked = requests.addOnce(kind, payload, id, sender(), signal) as Promise<Committed>;
      return tracked(asked.then((committed) => reached(committed, signal)));
    },
    call: (kind, payload) => tracked(requests.add("call", kind, payload, sender())),
    follow(taskId, unseen = false) {
      const openers = follows.get(taskId) ?? 0;
      follows.set(taskId, openers + 1);
      if (unseen) unseenFollows.set(taskId, (unseenFollows.get(taskId) ?? 0) + 1);
      if (openers > 0) return tellUnseen(taskId);
      const cached = cachedRecords.get(taskId);
      if (cached !== undefined) {
        cachedRecords.delete(taskId);
        records.set(taskId, cached);
      }
      if (!ready) {
        show(taskId);
        return;
      }
      // Increment `unanswered` before `show` so a restored cached record publishes `behind: true`
      // until the incremental follow answers.
      const frame = followFrame(taskId);
      show(taskId);
      send(frame);
      tellUnseen(taskId);
    },
    unfollow(taskId, unseen = false) {
      const openers = follows.get(taskId) ?? 0;
      if (openers === 0) return;
      const held = unseenFollows.get(taskId) ?? 0;
      if (unseen && held > 1) unseenFollows.set(taskId, held - 1);
      else if (unseen) unseenFollows.delete(taskId);
      if (openers > 1) {
        follows.set(taskId, openers - 1);
        return tellUnseen(taskId);
      }
      follows.delete(taskId);
      unseenFollows.delete(taskId);
      toldUnseen.delete(taskId);
      const kept = records.get(taskId);
      if (kept !== undefined) cacheRecord(taskId, kept);
      records.delete(taskId);
      earlierPages.delete(taskId);
      // What is on its way stays on its way: a send whose answer is lost after its task is closed
      // is still never given back, or its Try again freed, to be sent twice.
      if (ready) send({ t: "unfollow", stream: "task", taskId });
      setTranscript(taskId, undefined);
    },
    present(taskId) {
      if (!ready) return;
      send({ t: "call", id: PRESENT_CALL_ID, kind: "task.present", payload: { taskId } });
    },
    reload(taskId) {
      if (!follows.has(taskId)) return;
      cachedRecords.delete(taskId);
      records.delete(taskId);
      earlierPages.delete(taskId);
      // Loading again, with what is on its way still shown.
      show(taskId);
      if (ready) send(followFrame(taskId));
    },
    async loadEarlier(taskId, way) {
      const back = letsGo ? way : undefined;
      if (back !== undefined) {
        await readingAgain.get(taskId);
        // Every message of the older part was deleted meanwhile: there is only the newest.
        const held = records.get(taskId);
        if (held?.gap && olderPart(held).length === 0) setRecord(taskId, onlyNewest(held));
        if (back === "down") return readDown(taskId);
      }
      const held = records.get(taskId);
      if (held === undefined || (held.gap !== undefined && back === undefined)) return;
      const above = back === "newest" && held.gap !== undefined ? "newest" : "up";
      if (above === "up" && !held.earlier) return;
      /** The message the page is read from. */
      const edge = (record: TaskRecord) =>
        above === "up"
          ? earlierFrom(record)
          : record.gap && earlierFrom(record, newestPart(record)[0]?.id);
      const pages = earlierPages.get(taskId) ?? { limit: undefined };
      earlierPages.set(taskId, pages);
      const current = () => (earlierPages.get(taskId) === pages ? records.get(taskId) : undefined);
      let refused = false;
      // Once one message alone is too large: how many to ask for without their runs' steps.
      let bare: number | undefined;
      // Each try reads what the task shows now: it can be closed or loaded again meanwhile.
      for (;;) {
        const shown = current();
        const before = shown && edge(shown);
        // A transcript keeps at most `MAX_HISTORY_ITEMS` messages: past them nothing is read, or
        // what is read takes the place of others.
        const free = MAX_HISTORY_ITEMS - (shown?.messages.length ?? 0);
        const room = back === undefined ? free : Math.max(free, PART);
        const more = above === "newest" || shown?.earlier === true;
        if (!ready || !more || typeof before !== "string" || room <= 0) return;
        const limit = Math.min(room, bare ?? pages.limit ?? room);
        const steps = bare === undefined ? {} : { steps: false };
        let page: EarlierPage;
        try {
          const payload = { taskId, before, limit, ...steps };
          page = (await client.read("task.history", payload)) as EarlierPage;
        } catch (error) {
          if (!(error instanceof EngineRefusal) || error.reason !== ANSWER_TOO_LARGE) throw error;
          refused = true;
          const held = current();
          if (held === undefined || edge(held) !== before) return;
          const below = above === "up" ? undefined : newestPart(held)[0]?.id;
          if (limit > 1) {
            if (bare === undefined) pages.limit = Math.floor(limit / 2);
            else bare = Math.floor(limit / 2);
          } else if (bare === undefined && error.oldest !== undefined) bare = room;
          else {
            // Too large without its steps too, or from an engine that can't leave them out, which
            // names no message to go on from either.
            setRecord(taskId, withSkipped(held, error.oldest, true, below));
            bare = undefined;
          }
          continue;
        }
        // Joined once, and only to the record it was read before.
        const held = current();
        if (held === undefined || edge(held) !== before) return;
        // A size that fit at once is doubled for the next page; one just found is kept for it, so
        // a stretch of large messages isn't refused at every page.
        if (!refused && pages.limit !== undefined) {
          const next = pages.limit * 2;
          pages.limit = next < MAX_HISTORY_ITEMS ? next : undefined;
        }
        if (page.messages.length > 0 || !page.earlier) {
          const { oldest: _, ...rows } = bare === undefined ? page : newestRun(page);
          const joined =
            back === undefined ? withEarlier(held, rows) : withPageAbove(held, rows, above);
          return setRecord(taskId, letsGo ? { ...joined, paged: true } : joined);
        }
        // Only lines this person isn't sent: what is above them is read at once.
        const below = above === "up" ? undefined : newestPart(held)[0]?.id;
        setRecord(taskId, withSkipped(held, page.oldest, false, below));
        bare = undefined;
      }
    },
    record: (taskId) => records.get(taskId),
    get hideOwn() {
      return hideOwn;
    },
    hideOwnExcerpt,
    get shellSequence() {
      return shellSequence;
    },
    bot: (botId) => bots.find((bot) => bot.id === botId),
    seen: () => shellSequence,
    canDuplicateOn: (machineId) =>
      ready &&
      !shellRead &&
      (machineId === undefined ||
        store.get().workMachines?.some((each) => each.id === machineId && each.canDuplicate) ===
          true),
    subscriptions: () => subscriptions,
    serviceLinks: () => serviceLinks,
    toldLimits: () => toldLimits(bots),
    offers: (value): value is BotAgent => offered(value),
    widgetVersion: () => widgetVersion,
    async refreshShell(signal) {
      if (signal.aborted || !client.sendsNow()) throw new OutcomeUnknownError();
      const answer = Promise.withResolvers<void>();
      const stop = client.onShell(() => answer.resolve());
      const dropped = () => answer.reject(new OutcomeUnknownError());
      signal.addEventListener("abort", dropped);
      try {
        send(shellFollow);
        await answer.promise;
      } finally {
        signal.removeEventListener("abort", dropped);
        stop();
      }
    },
    onShell(listener) {
      shellListeners.add(listener);
      return () => shellListeners.delete(listener);
    },
    onDevicePaired(listener) {
      pairedListeners.add(listener);
      return () => pairedListeners.delete(listener);
    },
    onSilent(listener) {
      silentListeners.add(listener);
      return () => silentListeners.delete(listener);
    },
    onBotPurged(listener) {
      purgedListeners.add(listener);
      return () => purgedListeners.delete(listener);
    },
    onMarkEnded(listener) {
      markEndListeners.add(listener);
      return () => markEndListeners.delete(listener);
    },
    onDeviceMarked(listener) {
      markedListeners.add(listener);
      const unheard = markedUnheard;
      markedUnheard = [];
      for (const marked of unheard) listener(marked);
      return () => markedListeners.delete(listener);
    },
    onDeviceJoined(listener, others) {
      joinedListeners.add(listener);
      if (others) othersListeners.add(others);
      const unheard = joinedUnheard;
      joinedUnheard = [];
      for (const joined of unheard) listener(joined);
      return () => {
        joinedListeners.delete(listener);
        if (others) othersListeners.delete(others);
      };
    },
    carryComputers(listener, actions) {
      const own = { listener, actions };
      carrier = own;
      sayCarries();
      return () => {
        if (carrier === own) carrier = null;
      };
    },
    carryAppSettings(listener, settings) {
      const own = { listener, settings };
      appCarrier = own;
      sayCarriesApp();
      return () => {
        if (appCarrier === own) appCarrier = null;
      };
    },
    engineUpdate: updates,
  };

  /**
   * The messages of a task after the ordinal `below`, at most `limit`: fewer when they are too large
   * together, and one alone without its run's steps. `passed`: one too large even so.
   */
  async function readBelow(
    taskId: string,
    below: number,
    limit: number,
    steps = true,
  ): Promise<{ page: PageBelow } | { passed: string; through: number }> {
    for (;;) {
      try {
        const payload = { taskId, below, limit, ...(steps ? {} : { steps }) };
        const page = (await client.read("task.history", payload)) as PageBelow;
        // Only lines this person isn't sent: what is below them is read at once.
        if (page.messages.length > 0 || !page.later) return { page };
        below = page.through;
      } catch (error) {
        if (!(error instanceof EngineRefusal) || error.reason !== ANSWER_TOO_LARGE) throw error;
        const { oldest, through } = error;
        if (limit > 1) limit = Math.floor(limit / 2);
        else if (steps) steps = false;
        else if (oldest !== undefined && through !== undefined) return { passed: oldest, through };
        else throw error;
      }
    }
  }

  /** Reads the page below a task's older part, past any message too large to send. */
  async function readDown(taskId: string): Promise<void> {
    for (;;) {
      const after = records.get(taskId)?.gap?.after;
      if (!ready || after === undefined) return;
      const read = await readBelow(taskId, after, PART);
      // Joined only to the part it was read after.
      const held = records.get(taskId);
      if (held?.gap?.after !== after) return;
      if ("page" in read) return setRecord(taskId, withPageBelow(held, read.page));
      setRecord(taskId, passedBelow(held, read.through, read.passed));
    }
  }

  /**
   * Reads the older part `held` had again, where a snapshot can't say what became of it. Its places
   * are read, not its messages: one that is gone leaves the others next to it.
   */
  function readAgain(taskId: string, held: TaskRecord): void {
    const older = olderPart(held);
    const range = { from: older[0]?.ordinal ?? 0, through: held.gap!.after };
    const read = async () => {
      const pages: PageBelow[] = [];
      try {
        for (let below = range.from - 1; below < range.through;) {
          const part = await readBelow(taskId, below, PART);
          if ("page" in part) pages.push(part.page);
          below = "page" in part ? part.page.through : part.through;
          if ("page" in part && !part.page.later) break;
        }
      } catch (error) {
        // Refused: this person may not read it any more. Any other end leaves it to the next follow.
        if (!(error instanceof EngineRefusal)) return;
        pages.length = 0;
      }
      const now = records.get(taskId);
      if (now === undefined || readingAgain.get(taskId) !== reading) return;
      setRecord(taskId, olderAgain(now, range, pages));
    };
    const reading: Promise<void> = Promise.resolve()
      .then(read)
      .finally(() => {
        if (readingAgain.get(taskId) === reading) readingAgain.delete(taskId);
      });
    readingAgain.set(taskId, reading);
  }

  /** What answers the engine's request `requestId`, only on the connection it came on. */
  function answerTo(requestId: string, id: string, kind: string): (value: unknown) => void {
    const on = socket;
    return (value) => {
      // The engine takes it from no other.
      if (socket !== on || !ready) return;
      send({ t: "call", id, kind, payload: { requestId, answer: value as Payload } });
    };
  }

  /** Each followed task starts again as loading, as on another engine. */
  function openTranscripts(): Record<string, Transcript> {
    return Object.fromEntries([...follows.keys()].map((key) => [key, loadingTranscript(key)]));
  }

  keepRoutines(client);
  return client;
}
