import type { RequestAnswer, UsageCount } from "@clawtrate/agents";
import type { DatabaseSync } from "node:sqlite";
import type { KeptModel } from "./agents/models.ts";
import type { widgetView } from "./widgets.ts";
import type { AppView } from "./apps/apps.ts";
import type { ChangesView } from "./bots/changes.ts";
import type { DeletedView } from "./bots/deleted.ts";
import type { MakeView } from "./bots/make.ts";
import type { BotView } from "./bots/record.ts";
import type { BotTeamChatView } from "./bots/team-chat.ts";
import type { BotTeamView } from "./bots/teams.ts";
import type { BriefView } from "./briefs/state.ts";
import type { Outside } from "./chat/tables.ts";
import type { AwakeTime } from "./turns/awake.ts";
import type { RunLimitView } from "./turns/run-limit.ts";
import type { WeekLimitView } from "./turns/week-limit.ts";
import type { CallView } from "./calls/record.ts";
import type { CheckInView } from "./checkins/state.ts";
import type { ConnectionView } from "./connections/record.ts";
import type { Role } from "./devices/roles.ts";
import type { ImportView } from "./import/record.ts";
import type { KeptWriter } from "./moved-writer.ts";
import type { SettingChangeView } from "./setting-changes.ts";
import type { AskedUpdateView } from "./asked-update.ts";
import type { SettingsView } from "./settings.ts";
import type { T3View } from "./t3code/record.ts";
import type { SubscriptionView } from "./subscriptions/record.ts";
import type { StoredFile } from "./tools/put.ts";
import type { KeptReaction } from "./tasks/marks.ts";
import type { SaidIn } from "./tasks/said-after.ts";
import type { Retry } from "./turns/retry.ts";
import type { From, SaidThere, Speaker } from "./turns/speaker.ts";
import type {
  AgentRequest,
  Call,
  ChatGiven,
  ChatService,
  HandoffStop,
  LinkState,
  Message,
  Payload,
  RefusalKind,
  ShellAsking,
  StoredEvent,
  TargetEnd,
  Task,
  Turn,
  WorkItem,
} from "./wire/frames.ts";

export type {
  AgentRequest,
  AskedFile,
  FailureKind,
  HandoffOutcome,
  HandoffStop,
  Message,
  RetryWhy,
  TurnRetry,
  Payload,
  Shell,
  ShellTask,
  StoredEvent,
  Task,
  TaskFile,
  TaskLine,
  TaskLink,
  LinkState,
  Turn,
  TurnStatus,
  WorkItem,
} from "./wire/frames.ts";

/** Something someone asked for. The caller gives the id and the time; the same id is decided once. */
export interface Command {
  /** Authenticated device, supplied by the server outside the client payload. */
  deviceId?: string;
  /**
   * What the connection that sent it was allowed, and whether it was the original owner's own
   * (the owner's credential, or a device the owner marked as theirs), supplied by the server.
   * Absent for the engine's own commands.
   */
  from?: From;
  /**
   * Whether a device (null for the owner's own app) is of the person who sent it, supplied by the
   * server. Absent for the engine's own commands.
   */
  isTheirs?: (device: string | null) => boolean;
  /** The device is an iPhone as far as the engine can tell (`Devices.phone`), said by the server. */
  iPhone?: boolean;
  id: string;
  kind: string;
  payload: Payload;
  /** The last sequence its app had as the person pressed, on a press sent again (`changed-since.ts`). */
  since?: number;
  /** The turn whose tool call made it, supplied by the engine (`bots/own-changes.ts`). */
  turnId?: string;
  /** Milliseconds since the epoch. */
  at: number;
}

export interface NewEvent {
  kind: string;
  taskId?: string;
  payload: Payload;
  /** What only its projector is given: private words, or a size, the log must not keep. */
  beside?: Payload;
}

export interface NewEffect {
  /** An answer for the running turn alone, handed to it once this is written: never in `payload`. */
  privateAnswer?: RequestAnswer;
  kind: string;
  taskId?: string;
  payload: Payload;
  /** Set for work that runs inside the agent process, so it cannot outlive that process. */
  diesWithAgent?: boolean;
  /** Held until this time; due at once without it. */
  availableAt?: number;
}

export type EffectStatus = "pending" | "running" | "succeeded" | "failed" | "cancelled";

export interface Effect {
  effectId: string;
  commandId: string;
  taskId: string | null;
  kind: string;
  payload: Payload;
  status: EffectStatus;
  attemptCount: number;
  availableAt: number;
  diesWithAgent: boolean;
  lastError: string | null;
}

export interface Receipt {
  commandId: string;
  kind: string;
  acceptedAt: number;
  resultSequence: number;
  status: "accepted" | "refused";
  error: string | null;
  /** The ids the command's decider made, in order (a new task's id, a message's); empty when refused. */
  made: string[];
  /** For a refusal of one of the ids the command sent, that id; null otherwise. */
  refusedFor: string | null;
  /** For a refusal a client acts on, what it is about (`RefusalKind`); null otherwise. */
  refusedKind: RefusalKind | null;
  /** What such a refusal carries beside its words, as `week-limit`'s; null for none. */
  refusedDetail: Payload | null;
}

/** What a decider may read. */
/** An attempt to start a turn's work: see the `turn_attempts` table. */
export interface TurnAttempt {
  turnId: string;
  generation: number;
  phase: "queued" | "claimed" | "sending" | "accepted" | "ended";
  recoveredAt: number | null;
  startedAt: number | null;
  subscriptionId: string | null;
  model: string | null;
  folder: string | null;
}

/** A task above another in its chain of starts, with its bot (#3871). */
export type ChainLink = { taskId: string; botId: string };
/**
 * The tasks above one in its chain of starts, nearest first. `unknown`: the record can no longer
 * tell what is above the last of them, so none above may be taken for one not asked.
 */
export type TaskChain = { links: ChainLink[]; unknown: boolean };

/** A yes to the engine's Mac: 1 for control, 2 for looking alone; the bot's own, 0 for none. */
export interface MacYes {
  bot: number;
  /** Those of its tasks ("Allow for this task"), each by its id. */
  chats: Record<string, number>;
}

/** The models `agent`'s program lists on another computer, as it last said; undefined until then. */
export type ModelsThere = (machineId: string, agent: string) => readonly KeptModel[] | undefined;

/**
 * What a bot ran on as the engine took a person's message: its turn runs on that, whatever the bot
 * was changed to before it starts, or waits for the person (`turn.held`). `model`, `effort` and `fast`
 * are the task's over the bot's. What the bot may do is never part of it: that is as it is now.
 */
export interface SentFor {
  agent: string;
  subscription: string;
  /** The name the person had given that subscription; null for an agent's own. */
  name: string | null;
  /** The machine it was sent for; null for this engine's computer. */
  worksOn: string | null;
  model: string | null;
  effort: string | null;
  fast: boolean;
  /** The bot asked before changes then. */
  asks: boolean;
}

export interface StateView
  extends
    BotView,
    BriefView,
    RunLimitView,
    WeekLimitView,
    MakeView,
    BotTeamView,
    BotTeamChatView,
    AppView,
    ReturnType<typeof widgetView>,
    CheckInView,
    ChangesView,
    DeletedView,
    CallView,
    ConnectionView,
    ImportView,
    SubscriptionView,
    SettingsView,
    T3View,
    SettingChangeView,
    AskedUpdateView {
  readonly engineId: string;
  modelsThere: ModelsThere;
  movingBots: ReadonlySet<string>;
  /** How long this computer was awake, once the engine runs turns. */
  awake?: AwakeTime | undefined;
  firstSuggestions(): { taskId: string; messageId: string } | undefined;
  task(id: string): Task | undefined;
  /**
   * The tasks above `taskId` in its chain of starts, each with its bot, nearest first, as its own
   * row kept them when it started: none for a task nobody's task started (#3871).
   */
  chain(taskId: string): TaskChain;
  /** The bot's main task, if it has one. */
  mainTask(botId: string): Task | undefined;
  /** The bot's tasks with a model or an effort of their own, archived ones too. */
  tasksOnTheirOwn(botId: string): string[];
  messages(taskId: string): Message[];
  /** The task's messages of this turn alone (`Message.turnId`), oldest first. */
  saidIn(turn: Pick<Turn, "id" | "taskId">): Message[];
  /**
   * What was said in the task's last `most` finished turns, `except` left out, oldest first, and
   * whether more finished before them.
   */
  lastSaid(taskId: string, except: string, most: number): { messages: Message[]; earlier: boolean };
  branchMessages(
    taskId: string,
    through: number,
    reset: number,
    limit: number,
  ): { message: Message; speaker: Speaker }[];
  /**
   * Whether the message is a person's own and something below it in its task is part of a turn
   * already: a reply, or a message that has begun a turn or gone into one. As its own turn begins, or
   * as it is told to the running one, it takes the task's next place. Never when another message
   * would then stand first that says something else of what the task is, such as a routine's.
   */
  overtaken(messageId: string): boolean;
  /**
   * The task's messages from here on: in one holding a conversation brought over, only what came
   * after the last line saying so.
   */
  ownMessages(taskId: string): Message[];
  /** How many of `ownMessages` the person wrote but for `except`, counted up to `most`. */
  ownAsked(taskId: string, except: string, most: number): number;
  /** Whether a message of the task came from Slack or Discord. */
  heardIn(taskId: string): boolean;
  /**
   * Only the first turn's own words, or a retry's of it, in answer to a message from sourceTaskId;
   * for a person's message handed from it, with no file's caption.
   */
  messageBotReply(sourceTaskId: string, taskId: string): Message[];
  message(id: string): Message | undefined;
  /** The lines that say an add or a removal of a computer goes on (`computer-adds.ts`), in no order. */
  computersGoingOn(): { id: string; taskId: string; text: string }[];
  /** The receipt kept for the command `commandId`, if one came. */
  receipt(
    commandId: string,
  ): Pick<Receipt, "kind" | "status" | "made" | "acceptedAt" | "resultSequence"> | undefined;
  /**
   * The ids an accepted `task.start` made, `[task, message, first turn]`, for the message it sent:
   * the one record of a started task's brief from before handoffs were kept.
   */
  startOf(messageId: string): readonly string[] | undefined;
  /**
   * Whether a client sent the message with `message.send`: what the person wrote, never a
   * bot's, a check-in's, an import's or the first message of a task a bot started.
   */
  sentByClient(id: string): boolean;
  /** Whether the task is its bot's main one or began with a person's words: no routine's, no other bot's. */
  begunByPerson(taskId: string): boolean;
  /** The routine whose message the task began with; null for a task that began with anything else. */
  beganWith(taskId: string): string | null;
  /** What the bot works without while it asks first, as its program said last (`turn.asks-without`). */
  saidWithout(botId: string): string | undefined;
  /**
   * The first message (`turns/first-message.ts`) of the newest message the person sent into the
   * turns `turnIds` that was given, else of the turn's own message.
   */
  firstMessage(turn: Pick<Turn, "taskId" | "messageId">, turnIds: readonly string[]): string;
  /** How many tasks the first message `id` has led to, those deleted since included. */
  tasksStarted(id: string): number;
  /** Who a message is from and what they were allowed, as recorded; nulls where nothing was. */
  speakerOf(id: string): Speaker;
  /**
   * Who a turn's words are from, one for each: its own message, every person's message in the turns
   * `turnIds`, given or still waiting, and all its bot was given late there: with its message
   * (`lateReplies`), to a call that waited, or to a retry's call. Those are `late`. Oldest first,
   * each with its message's id (the giving task's for one a call waited for) and whether an app
   * sent it. Reads only who each is from, never the task's messages themselves. `pressed`: an
   * answer that only chose one of the question's options. `unknown`: said since the team began, by
   * no person the engine knows; one with no person and without it reads as the original owner's.
   * What was said in a bot team's open chat is one of them, from everyone who spoke there.
   */
  wordsOf(
    turn: Pick<Turn, "taskId" | "messageId">,
    turnIds: readonly string[],
  ): (Speaker & {
    id: string;
    byClient: boolean;
    late: boolean;
    pressed: boolean;
    unknown: boolean;
    /** Only on what was said in a bot team's open chat (`turns/chat-note.ts`). */
    said?: SaidThere;
  })[];
  /** The original owner's reference (`local_person`), or null before anything made it. */
  ownerPerson(): string | null;
  /** Whether this engine has a team: it does from the first person added, also once they are gone. */
  team(): boolean;
  /** When its first person was added; undefined with no team. */
  teamSince(): number | undefined;
  /** Whether anyone beside the original owner uses it now: they joined, and weren't removed. */
  severalPeople(): boolean;
  /** A person of the team besides the original owner, as they are now; one removed stays known. */
  person(id: string): { name: string; role: Role; removed: boolean } | undefined;
  /** The people in the team now besides the original owner, in the order they were added. */
  people(): { id: string; name: string; role: Role }[];
  /**
   * Where the words in a chat that aren't known to be anyone's came from, each once: a device by its
   * id, null for any others.
   */
  unknownFrom(taskId: string): (string | null)[];
  /** The device a chat's `accounts-ended` line names, by its id; undefined with none. */
  endedByDevice(taskId: string): string | undefined;
  /** Messages and turns whose wording, link, queue or answer controls change with the person's role. */
  saidByRole(taskId: string): string[];
  /** Whether the person was given another role after the event `sequence`. */
  roleChangedSince(person: string, sequence: number): boolean;
  /** The name of a paired device; undefined for one that isn't paired now. */
  deviceName(id: string): string | undefined;
  /** The name the original owner gave themselves; undefined until they do. */
  ownerName(): string | undefined;
  /**
   * Each person whose words the task holds, once: of its messages, of the replies and
   * results that came back to it, and of the replies its waiting calls were given. With a team, null
   * among them when words came since it began from no person the engine knows, a routine's among
   * them. `SEVERAL` among them for a message from Slack or Discord, but not with `forWork`, and for a
   * chat that read someone else's words (`outside`).
   * An answer that only chose one of a question's options isn't among them.
   */
  peopleIn(taskId: string, forWork?: boolean): (string | null)[];
  /**
   * Whether every word the task holds, and all its runs were given of other chats, is known to be
   * from `person`: with no person, or carried from where others spoke, it isn't. Stricter than
   * `peopleIn`: an answer that only chose an option counts, and so do words from before a team.
   */
  allFrom(taskId: string, person: string): boolean;
  /**
   * Whether the task's name is known to be `person`'s: they gave it, or the engine made it of the
   * task's words, all theirs. One a person typed before that was kept is nobody's known.
   */
  namedFrom(taskId: string, person: string): boolean;
  /** Whether a message ever came to this engine through Slack or Discord (`chat/`), also once deleted. */
  heardService(): boolean;
  /** Whether a file a bot was given, or another bot sent it, may be someone else's (`chat/tables.ts`). */
  othersFiles(): boolean;
  /** The service a message in the task came through, if any did. */
  chatService(taskId: string): ChatService | undefined;
  /** Whether the turn was given words from Slack or Discord of another chat, by a tool or a brief's list. */
  readService(turnId: string): boolean;
  /**
   * With a team, the lowest right someone else's words were said with that the turn was given from
   * another chat, by a tool or a brief's list; undefined when it was given none.
   */
  readOthers(turnId: string): "manage" | "operate" | undefined;
  /** Whether the turn used one of the owner's connected accounts, one under way among them. */
  usedAccount(turnId: string): boolean;
  /**
   * Whose real work the message `messageId` started from their private chat (`chat/work.ts`), and
   * whether it still may go on; undefined for every other message.
   */
  workOf(messageId: string): { service: ChatService; person: string; holds: boolean } | undefined;
  /**
   * What first brought someone else's words into a chat a message came to through Slack or Discord,
   * other than a message there; undefined while nothing did, and for any other chat.
   */
  outside(taskId: string): Outside | undefined;
  /**
   * Whether the task's first run was begun by the words of a person of the team other than the
   * original owner, as the record knows them now. Not where it was several people's words, nobody's
   * known, or a message from Slack or Discord, nor in a chat anything was brought into from
   * elsewhere. The connected accounts are never used in a chat that holds such words, so none is in
   * one that began with them.
   */
  begunByOther(taskId: string): boolean;
  /** Who started the chat; null for the original owner, and for one several people's words did. */
  chatFrom(taskId: string): string | null;
  /**
   * With a team, the chats unread for a person besides the original owner, by id, each with when they
   * marked it so themselves, else null.
   */
  unreadOf(person: string): ReadonlyMap<string, number | null>;
  failedRoutineRun(turnId: string): boolean;
  /** A new message, request or routine failure can leave an unread chat's manual mark unchanged. */
  newsAfter(taskId: string, sequence: number): boolean;
  /** Oldest live Slack or Discord choice by task, when the engine offers those services. */
  serviceChoices?: () => ReadonlyMap<string, "start" | "post">;
  /** Whether messages of the task are still on their way here in a move (`MachineHub`). */
  chatArriving?: (taskId: string) => boolean;
  /** Those of these tasks that may be archived many at once at `now` (`tasks/at-rest.ts`), in order. */
  atRest(taskIds: readonly string[], now: number): string[];
  /** Whether a person or a bot said something there after `sequence` (`tasks/said-after.ts`). */
  saidAfter(sequence: number, where: SaidIn): boolean;
  /** Everyone's reactions on each of these messages that has any, by its id, in the order given. */
  reactionsOn(messageIds: readonly string[]): ReadonlyMap<string, readonly KeptReaction[]>;
  /** Who started each chat, by its id, of those that keep someone (`chatFrom`). */
  chatsFrom(): ReadonlyMap<string, string>;
  /** The first open request of the task that `takes` says yes to, as the list carries it. */
  askingFrom(
    taskId: string,
    takes: (turnId: string, requestId: string) => boolean,
  ): ShellAsking | undefined;
  /**
   * Of each of these messages, by its id, whose words it holds (`speakerOf`) and who sent it: null
   * for nobody's device, undefined for a message no person sent. One from Slack or Discord holds
   * several people's words, and who linked the bot there sent it. One with no person from before
   * the team began is the original owner's, as in `wordsOf`. `owners`: its words are the original
   * owner's. `moved`: who wrote it in a chat moved here, as its computer said.
   */
  writersOf(messageIds: readonly string[]): ReadonlyMap<
    string,
    {
      person: string | null;
      sender: string | null | undefined;
      owners: boolean;
      directInstruction: boolean;
      moved?: KeptWriter;
    }
  >;
  /** The message that sent `messageId` again, while it is there. */
  sentAgain(messageId: string): string | undefined;
  /** Whether the message asked the bot to set itself up, as the app that sent it said. */
  asksSetup(messageId: string): boolean;
  /** The message a command that names none sends again, by its own id (`turns/again-kept.ts`). */
  againById(taskId: string, commandId: string): string | undefined;
  /** Those of these messages that a person sent again and that repeat an answer (`turns/repeats-answer.ts`). */
  repeatsAnswer(messageIds: readonly string[]): ReadonlySet<string>;
  /**
   * The product a chat was brought over from, and whether its bot goes on from what came over: it
   * does where the person is known to have written in it, but for a line that says otherwise.
   * Undefined for any other task.
   */
  broughtFrom(taskId: string): { product: "openclaw" | "hermes"; goesOn: boolean } | undefined;
  /** The place of the last message before the new conversation a chat brought over began (`import/anew.ts`). */
  anewFrom(taskId: string): number | undefined;
  /**
   * What the line of a new conversation that begins with this message goes by (`Held`): `noLine`,
   * that it gets none, and `anew`, that it is the first since its chat began anew.
   */
  lineFor(taskId: string, messageId: string): { noLine: boolean; anew: boolean };
  /**
   * The people of `peopleIn` whose words there were said with less than `manage`, a Member's.
   * `butStopped`: but for messages stopped before any bot had them (`stoppedUngiven`).
   */
  membersIn(taskId: string, butStopped?: boolean): (string | null)[];
  /**
   * Who allowed or declined an approval in these turns, once each; null for nobody's device, but for
   * an answer from before the team began.
   */
  decidedBy(turnIds: readonly string[]): (string | null)[];
  /**
   * Set while the bot's settings file can't be opened (`bots/folder-held.ts`), and then the same for
   * as long as that lasts: its accounts and its Slack and Discord links give it nothing meanwhile.
   */
  folderHeld(botId: string): string | undefined;
  /** Whether the bot may use an account the original owner connected, in some way, as it is now. */
  usesOwnersAccounts(botId: string): boolean;
  /**
   * What a person's message in the bot's task `taskId` that links the task `linkedId` lets its bot
   * read now, by the rule `linkStateOf` holds: unlinked only when every such message's link is;
   * undefined when none links it, or the task is archived or its bot removed.
   */
  linkReach(botId: string, taskId: string, linkedId: string): LinkState | undefined;
  /** What has become of a task a message links, by the rule `linkStates` holds. */
  linkState(taskId: string): LinkState;
  /** The links the person unlinked in the task's messages that no turn's note has told yet. */
  untoldUnlinks(taskId: string): UntoldUnlink[];
  /**
   * The lines under what was brought over into the task after something was said in it here, that
   * no turn's bot was told of yet, by their messages' ids.
   */
  untoldLines(taskId: string): string[];
  turn(id: string): Turn | undefined;
  /** Which of these finished turns received a routine brief but posted none. */
  noBriefTurns(ids: string[]): Set<string>;
  /** The task's running turn, if it has one. */
  runningTurn(taskId: string): Turn | undefined;
  /** The running turns of the bot's tasks. */
  runningTurnsOf(botId: string): Turn[];
  /** The task's turns running or queued, oldest first. */
  activeTurns(taskId: string): Turn[];
  /** The tasks with a turn running or queued, or a retry that hasn't run. */
  tasksAtWork(): string[];
  /**
   * The bot's tasks not archived, newest first by their last message, else by when each was made,
   * at most `limit` from those after `before`: each with that time and its row, which order them,
   * and how many more there are. With `from`, a task of the bot's, only that task, those it
   * started and those a message in it links, counted alone.
   */
  ownTasks(
    botId: string,
    before: { at: number; row: number } | undefined,
    limit: number,
    from?: string,
  ): {
    tasks: { id: string; lastMessageAt: number | null; at: number; row: number }[];
    more: number;
  };
  /** The task's turns queued at or before `at` that had not ended before it, newest first. */
  turnsAt(taskId: string, at: number): Turn[];
  /** The message's own turn: never a retry of it, which is kept apart from the message's actions. */
  turnOfMessage(messageId: string): Turn | undefined;
  /** Whether a retry without a destination would move a failed message to another plan or computer. */
  retriesAfterMove(taskId: string, commandId: string, again: string | undefined): boolean;
  /** Whether a message of the task was sent for another machine. */
  sentElsewhere(taskId: string): boolean;
  /** The task's latest turn, of any status, a retry included. */
  lastTurn(taskId: string): Turn | undefined;
  /** The turn before this one in its task. */
  turnBefore(turnId: string): Turn | undefined;
  /** A failed turn's retry, if a person asked for one. */
  retryOf(turnId: string): Retry | undefined;
  /** The retries not yet run, of a task, of a bot's tasks or of one message, oldest first. */
  pendingRetries(
    of: { taskId: string } | { botId: string } | { messageId: string } | { subscriptionId: string },
  ): Retry[];
  /**
   * The subscription a turn may run on, never another: that of the failed turn its message was sent
   * again as (`message.send`'s `asRun`). It starts only while its bot still works on that turn's
   * computer too. One that ended before its agent had its message keeps it. Undefined for any other.
   */
  heldTo(turnId: string): string | undefined;
  /** Whether the turn began while its bot's settings file couldn't be opened: it gets no accounts. */
  beganHeld(turnId: string): boolean;
  /** What a person's message was sent for, on a turn that waits or runs (`SentFor`). */
  sentFor(turnId: string): SentFor | undefined;
  /** What a message a person sends to the task now is sent for; `botId`: to a new task of that bot. */
  sendsFor(taskId: string, botId?: string): SentFor | undefined;
  /** What a message sent into a run, or an answer it was given, was sent for, until that is over. */
  steerSentFor(messageId: string): SentFor | undefined;
  /** What a running turn began on; undefined for one begun before that was kept. */
  beganOn(turnId: string): SentFor | undefined;
  /** The same as it begins, by its `turn.begin`'s payload. */
  startsOn(turnId: string, begins: Payload): SentFor | undefined;
  /** Such an ended turn of the task, when the command `commandId` sends its message again. */
  heldRun(taskId: string, commandId: string): string | undefined;
  /** The folder a named subscription was confirmed on when the turn began; null with none kept. */
  turnHome(turnId: string): string | null;
  /**
   * The folder the task's saved conversation was made in: its named subscription's confirmed one
   * when its session was opened; null on a default, and for a conversation kept before this was.
   */
  agentHome(taskId: string): string | null;
  /**
   * The hashes of the bot's own text as the task's saved conversation on Codex or Claude Code
   * was last given it (`givenText`); null for any other.
   */
  agentGiven(taskId: string): string | null;
  /**
   * The running total the task's agent conversation was left at, `{}` for one that only began;
   * undefined when none is known (`turns/usage.ts`).
   */
  conversationUsage(taskId: string, conversation: string): UsageCount | undefined;
  /** Every attempt of a message: its own turn, then each retry of it, in order. */
  turnsOfMessage(messageId: string): Turn[];
  /** How many calls the turn holds: its work items but its thinking. */
  callCount(turnId: string): number;
  /** The tasks the turn's tools started, as each was bound when made, in the order made. */
  handoffsOf(turnId: string): Handoff[];
  /** A whole job handed to a task, and which call still needs a receipt, if any. */
  delegation(
    turnId: string,
  ): { taskId: string; firstTurnId: string; missingItemId: string | null } | undefined;
  /** The started task whose first turn this is, if a tool started one with it. */
  handoffTo(turnId: string): Handoff | undefined;
  /** The bot's started tasks whose first turn a Stop asked to stop and has not ended yet. */
  pendingHandoffsTo(botId: string): Handoff[];
  /** The task's own binding, if a tool started it. */
  handoffOf(taskId: string): Handoff | undefined;
  /** The team routine behind a message_task message after its sender was deleted. */
  detachedWrite(messageId: string): { id: string | null; taskId: string } | undefined;
  /** The team routine behind a helper's first message after its handoff was deleted. */
  detachedTeam(
    taskId: string,
    messageId: string,
  ): { id: string | null; taskId: string } | undefined;
  /** How the run a `message_bot` call started in `taskId` ended, as the call's item says it. */
  targetEnd(taskId: string): TargetEnd | undefined;
  /** The step `itemId` of the turn, as kept. */
  item(turnId: string, itemId: string): WorkItem | undefined;
  /**
   * The call an item's agent program gave, as kept: undefined when none was kept, null when it did
   * not fit.
   */
  itemInput(turnId: string, itemId: string): unknown;
  /** Those of the commands of these turns, each by its turn's id, a NUL and its own. */
  commandInputs(turnIds: readonly string[]): ReadonlyMap<string, unknown>;
  /** The turn's commands and file reads that failed: each one's words, call and error as one text. */
  failedCalls(turnId: string): string[];
  /**
   * The turn's calls that name a task they started, and its calls of `message_bot`, as the engine
   * proved them, that name none and were never done: in the order made, one that failed last.
   */
  startingCalls(turnId: string): {
    id: string;
    title: string;
    detail: unknown;
    startedTaskId: string | null;
  }[];
  /** The task an item's call started, as its row keeps it: undefined for none. */
  itemStartedTask(turnId: string, itemId: string): string | undefined;
  /**
   * Whether the message is a person's own: not a bot's, not a check-in's, not an imported one.
   * The same condition the reach of its links goes by.
   */
  personWrote(id: string): boolean;
  /** Ordinary waiting messages in send order, newest first, across all history pages. */
  queuedForSettle(taskId: string): string[];
  /** Whether the message was given to the agent's program: it has the handover mark. */
  given(id: string): boolean;
  /**
   * The replies the turn gives the agent's program with its message, oldest first: those that came
   * back to its task with no turn of their own, before its message, and that no turn gave yet. A
   * retry is given every one there by now, and again those the attempt before it was given. The
   * person's answers an archive set aside (`setAside`) go the same way.
   */
  lateReplies(turnId: string): Message[];
  request(turnId: string, id: string): AgentRequest | undefined;
  /**
   * Whether the person spoke in the turn since it began: a message of theirs its agent was given
   * while it ran, or an answer to its question. With `after`, only what came later than that time.
   */
  personSpokeIn(turnId: string, after?: number): boolean;
  /**
   * The bot's run that failed last, or that Clawtrate stopped at its time limit, across its tasks,
   * and whether one that began later finished.
   * `same`: one begun later on that run's own model and subscription finished or is still going.
   */
  newestFailed(botId: string): { id: string; since: boolean; same: boolean } | undefined;
  /** The bot's open card asking to turn its Ask before changes off, in any of its tasks. */
  stopAskingCard(botId: string): AgentRequest | undefined;
  /** Whether the person said no to such a card in the task and hasn't written there since. */
  stopAskingRefused(taskId: string): boolean;
  /** The bot's open card asking for control of this Mac, in any of its tasks (`macControl`). */
  macControlCard(botId: string): AgentRequest | undefined;
  /** Whether the person said no to such a card in the task and hasn't written there since. */
  macControlRefused(taskId: string): boolean;
  /** Who answered the request, as recorded; null for nobody known. */
  answeredBy(turnId: string, id: string): string | null;
  /** The task's requests still open, oldest first. */
  openRequests(taskId: string): AgentRequest[];
  /**
   * Every chat's open requests that still take an answer (`STILL_ASKS`), one of a running turn
   * before others, then oldest first.
   */
  everyOpenRequest(): AgentRequest[];
  /**
   * The questions still open that other runs of the turn's routine asked and no longer wait on: each
   * has ended or gave way to a planned one. None for any other turn.
   */
  routineQuestions(turnId: string): AgentRequest[];
  /** Every request of the turn, in the order they came. */
  requestsOf(turnId: string): AgentRequest[];
  /** The cards of the emails the turn's calls asked to send, oldest first. */
  mailAsked(turnId: string): AgentRequest[];
  /** Every email a bot asked to send that the record holds as sending, oldest first. */
  sendingMail(): AgentRequest[];
  /** Every email card a live call has open on the account, still waiting for the person. */
  waitingMail(connectionId: string): AgentRequest[];
  /**
   * Every open card of a draft whose bot can't save one on its account any more: the access was
   * turned off, removed or set before the bot changed, or went with the account.
   */
  draftsWithoutAccess(): AgentRequest[];
  /**
   * Every email card still open for the person, oldest first. At start, before any call can open
   * one, these are the cards a process that ended left waiting, which nothing can send any more.
   */
  unansweredMail(): AgentRequest[];
  /** The tasks with an open card only the owner may allow (`AgentRequest.byOwner`). */
  ownersCards(): string[];
  /** Turns left running, or queued with their start no longer waiting, by a process that ended. */
  unfinishedTurns(): Turn[];
  /** The turn's latest attempt to start its work; undefined before its first began. */
  attempt(turnId: string): TurnAttempt | undefined;
  /** The subscriptions the task's finished turns ran on with `model`, each once. */
  finishedOn(taskId: string, model: string): string[];
  /**
   * What the worker had taken to give a turn's agent here, a message or an answer, and has no
   * outcome of: read at a start, before the worker runs, what the last process was giving as it
   * ended. One still waiting to be taken, or put back as not given, is not among them.
   */
  givingAtStop(): {
    turnId: string;
    messageId?: string;
    requestId?: string;
  }[];
  /**
   * The private answers the last process took and never wrote the end of, read at a start, before the
   * worker runs. `maybe`: their handoff had begun, so the program may have them.
   */
  privateAtStop(): { taskId: string; turnId: string; requestId: string; maybe: boolean }[];
  /** The turn's first attempt that began: its time limit counts from then, on what it began on. */
  firstAttempt(turnId: string): TurnAttempt | undefined;
  /** How long this computer had been awake since it started as the running turn first began. */
  awakeAt(turnId: string): number | undefined;
  /**
   * The attempts a restart put back for the turn at `since` or later, counted after its last one
   * the agent answered on: restarts with nothing to show between them.
   */
  recoveriesSince(turnId: string, since: number): number;
  /**
   * What the turn put out so far: its last item's ordinal among its items, its last action still
   * running (not its thinking), and its last reply's ordinal in the task; each undefined for none.
   */
  turnOutput(turnId: string): {
    lastItem: number | undefined;
    unfinishedItem: number | undefined;
    lastMessage: number | undefined;
  };
  /**
   * Whether the turn did anything, as the record has it: a work item of any kind, its thinking
   * included, a message of its own, a request, a task it started, or a message its agent was given
   * while it ran.
   */
  didAnything(turnId: string): boolean;
  /**
   * The task's messages whose own run is still to come: queued, or sent into a turn that has not
   * said it took them, which gives them a run of their own when it doesn't.
   */
  waitingMessages(taskId: string): Set<string>;
  /**
   * The task's messages, but for the replies of other bots, whose every run was stopped before a
   * program was given them. They stay in the chat, and no bot has them.
   */
  stoppedUngiven(taskId: string): Set<string>;
  /**
   * Messages waiting behind a remote turn, with no turn of their own yet for unhanded steers. `now`:
   * sent with Send now.
   */
  waitingBehind(
    turn: Turn,
  ): { messageId: string; turnId: string | null; given: boolean; now: boolean }[];
  /**
   * The turns waiting in the task of `message`, for the computer its run was on, in the order they
   * go, but for one being started already. `later`: that turn's message was accepted after `message`. `now`: it came back from a run
   * the person sent it into with Send now, and goes ahead of the rest.
   */
  waitingTurns(
    message: Pick<Message, "id" | "taskId" | "turnId">,
  ): { id: string; messageId: string; later: boolean; now: boolean }[];
  /** Whether the turn's `turn.start` is waiting, or was taken by a process that ended. */
  turnStart(turnId: string): "pending" | "running" | undefined;
  canUseMac(botId: string, taskId: string): boolean;
  /** Every yes of the bot's to its engine's Mac that stands. */
  macYes(botId: string): MacYes;
  /** The bytes of the files handed over or put in the task so far. */
  taskFileBytes(taskId: string): number;
  /** The file last handed over in the task from this path with these bytes, by their hash. */
  handedFile(taskId: string, path: string, hash: string): string | undefined;
  /** The files the task's bot handed over in the turn, in order, each with its time and the hash of its bytes. */
  filesHandedIn(taskId: string, turnId: string): (HandedFile & { hash: string; at: number })[];
  /** The delivery of the file at this path most recently handed or linked in the task. */
  handedAtPath(taskId: string, path: string): string | undefined;
  /** A file of a task by its id: handed over, put, or sent with a person's message. */
  storedFile(id: string): StoredFile | undefined;
  /** The SHA-256 of that file's bytes, by which the engine keeps them. */
  fileHash(id: string): string | undefined;
  /**
   * A file of the task `taskId` that a message of that task carries, where the message is a
   * person's own that a client sent; undefined for any other id.
   */
  heldFile(taskId: string, id: string): StoredFile | undefined;
  /**
   * The files not sent with a message, oldest first: those put before `before`, and of those kept
   * for a message taken back or refused, the ones kept from before `keptBefore`.
   */
  unsentFiles(before: number, keptBefore: number): StoredFile[];
  /** The bytes of every file put and not sent, across the engine, those kept for a message aside. */
  unsentFileBytes(): number;
  /** The bytes of the files kept for the task's email cards still waiting for an answer. */
  waitingCardBytes(taskId: string): number;
}

/**
 * A task a bot's tool started, bound when it was made: the turn whose call made it and the tool,
 * the bot it went to and that bot's first turn for it; and what a Stop of that turn did to that
 * first turn, null until a Stop reached it.
 */
export interface Handoff {
  taskId: string;
  sourceTaskId: string;
  /** The turn whose call started it; null for a person's message handed to another bot. */
  sourceTurnId: string | null;
  /** `person`: a person's message handed from the source task (`task.handTo`), with no turn. */
  tool: "message_bot" | "start_task" | "person";
  botId: string;
  turnId: string | null;
  stop: HandoffStop | null;
  /** Return the first turn's answer. A same-bot task delivers it without starting another turn. */
  replyBack: boolean;
  /**
   * The call waited and its program gave it up: the reply goes back as `replyBack` says while the
   * call's run goes on, and late once that run ends without finishing.
   */
  gaveUp: boolean;
  /**
   * Its first turn's reply goes back to the source task with no turn of its own: the call waited,
   * and its wait ended before the reply came.
   */
  replyLate: boolean;
  /** A `start_task` that kept the work and its result in the task it started (`handoff: "task"`). */
  taskOnly: boolean;
}

/**
 * What the line of `Message.chatGiven` keeps besides: the messages of a bot team's open chat its
 * bot is given, as `StateView.saidInChat` names them, oldest first. No client is sent it.
 */
export interface ChatNote {
  read: { id: string; at: number }[];
  /** The team's name then. */
  team: string;
  /** The task of the same bot whose request was last given what was said before. */
  before?: string;
  /** The person was asked first, so it stops at what their card listed. */
  asked?: true;
  said: SaidThere;
  /**
   * The chat's message whose run had begun when the line was written, and whose program hadn't been
   * given it. Once that run is stopped so, the line is from who spoke but for it: `speaker` and
   * `said`, or `alone` when nobody else had.
   */
  ifStopped?: { id: string; speaker?: Payload; alone?: true; said: SaidThere };
}

/** A line that says a bot is given an open chat, with the task it is in and the chat's. */
export type KeptChatNote = ChatNote &
  Pick<ChatGiven, "left" | "more"> & { taskId: string; chatId: string };

/** A file a task's bot handed over; `updates`: the earlier delivery it takes the place of. */
export interface HandedFile {
  id: string;
  app?: string;
  name: string;
  type: string;
  updates?: string;
}

/** A link the person unlinked, by its message and the task it linked, with that task's name. */
export interface UntoldUnlink {
  messageId: string;
  taskId: string;
  name: string;
}

export type Decision =
  /**
   * `made`: ids the decider chose itself, given back before those `newId` made. `seal`: for
   * `import.settle`, `call.settle` and `message.settle`, the id whose receipt is written now as settled.
   * Any other kind that gives one fails its commit, and nothing of it is written.
   */
  | { events: NewEvent[]; effects: NewEffect[]; made?: string[]; seal?: string }
  /**
   * `refusedFor`: when it is refused for one of the ids the command sent, that id. `refusedKind`:
   * when it is a refusal a client acts on, what it is about, and `refusedDetail` what it carries
   * beside its words.
   */
  | { refused: string; refusedFor?: string; refusedKind?: RefusalKind; refusedDetail?: Payload };

/** Pure: no I/O, no clock, no ids of its own. The time is the command's and ids come from `newId`. */
export type Decider = (state: StateView, command: Command, newId: () => string) => Decision;

/** Changes the state rows for one event, inside the command's transaction. */
export type Projector = (db: DatabaseSync, event: StoredEvent, beside: Payload) => void;

export interface CommitResult {
  /** False for an earlier decision or a conflict with an account or grant command id. */
  committed: boolean;
  receipt: Receipt;
  events: StoredEvent[];
}

export interface Snapshot {
  /** The last event sequence this snapshot reflects. */
  sequence: number;
  task: Task | undefined;
  messages: Message[];
  turns: Turn[];
  items: WorkItem[];
  requests: AgentRequest[];
  /** True when older messages were left out: `task.history` reads them. */
  earlier: boolean;
  /** Of those left out, the person's own that still wait for their turn, in their order. */
  waits?: Message[];
  /** The calls of its messages, those started among them, and any call on (`pageCalls`). */
  calls: Call[];
}

export interface FollowCursor {
  taskId: string;
  /** The last sequence the follower has. */
  after: number;
  /** When a snapshot is sent, only the newest this many messages are in it. */
  limit?: number;
}

/** Answers one read kind from the state rows. */
export type Reader = (
  db: DatabaseSync,
  payload: Payload,
  state: StateView,
) => { value: unknown } | { refused: string; oldest?: string; through?: number };

export type FollowResult =
  | { mode: "events"; events: StoredEvent[] }
  | { mode: "snapshot"; snapshot: Snapshot; keepsEarlier?: true };
