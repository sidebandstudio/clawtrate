// The engine's wire: JSON text frames, each an object with a string `t`.
//
//   client -> server  hello (first, once), command, read, call, follow, unfollow, ping, leave, work
//   server -> client  welcome or refused (then the socket closes), result, answer, shell,
//                     task.events, task.snapshot, task.live, task.trying-again, pong, part, work
//
// `task.live` carries a reply's text so far while it streams, to sockets following its task; it is
// never stored and a piece may be dropped. A client drops what it holds from `task.live` for a
// message when the stored message arrives whole (by `task.events` or `task.snapshot`).
//
// `task.trying-again` says that a turn's model is asked again, never stored either. Only a client
// that said it reads it (`connection.understands` with `tryingAgain`) is sent it: when it begins,
// when it is over (null), and after each answer to a follow while it goes on. So a client drops
// what it holds of it when its follow is answered.
//
// The decoder takes only what a client may send: a missing field, an extra field or a wrong type
// is malformed.
//
// This file and `service-call.ts` import only from the agents' text and the agents' rules, and
// neither of those imports anything: an app can take the frames and what they carry without Node.

import { NOT_ONE_LINE } from "@clawtrate/agents/text";
import type {
  AllowedAction,
  AskKind,
  AskStatuses,
  BotRules,
  NamedAllowed,
  ReadScope,
  RuleStatuses,
} from "@clawtrate/agents/rules";
import type { WidgetSummary } from "@clawtrate/core";
import type { AppRecord, AppSummary } from "./apps.ts";
import type { ServiceCall } from "./service-call.ts";
import { AGENT_NAMES } from "./subscription-name.ts";

export * from "./apps.ts";
export {
  MAX_SERVICE_ADDRESS_CHARS,
  MAX_SERVICE_NAME_CHARS,
  serviceOfCall,
  type ServiceCall,
} from "./service-call.ts";

// The app offers a saved answer only where the engine can use it.
export { allowedOf, ruledOut } from "@clawtrate/agents/rules";
export type {
  AllowedAction,
  AskKind,
  AskStatuses,
  BotRules,
  RuleStatus,
  RuleStatuses,
} from "@clawtrate/agents/rules";

export type Payload = Record<string, unknown>;

export interface StoredEvent {
  sequence: number;
  eventId: string;
  commandId: string;
  taskId: string | null;
  kind: string;
  occurredAt: number;
  payload: Payload;
}

export interface Task {
  id: string;
  botId: string;
  title: string;
  /** As a person sees it: idle, queued, running, waiting, done, failed or stopped. */
  status: string;
  /** While waiting: what for, a question or an approval. */
  waitingFor: string | null;
  /** The agent's own id of the conversation, so the next turn resumes it. */
  agentSessionId: string | null;
  /** The subscription that conversation was made under: it resumes only under that one. */
  agentSubscription: string | null;
  /** Where the title came from: first-message, person, agent or routine; null until it has one. */
  titleSource: string | null;
  pinned: boolean;
  unread: boolean;
  /**
   * While it stays unread, when a person marked it so: a device that has it open leaves it unread.
   * Not there when the engine marked it, for a reply nobody saw, or it is read.
   */
  markedUnreadAt?: number;
  /** When it was archived; null while it is in the list. */
  archivedAt: number | null;
  /**
   * The bot and task whose agent started it with a tool, and how many messages from one bot to
   * another led to it; null when a person started it.
   */
  startedBy: { botId: string; taskId: string; depth: number } | null;
  /** The bot's main conversation: each bot has exactly one. */
  isMain: boolean;
  /** What its turns run on, from its next turn; null is the bot's. */
  model: string | null;
  effort: string | null;
  fast: boolean | null;
  /** Its last turn was asked to run fast on a model the agent's last list does not say can. */
  fastUnavailable: boolean;
  createdAt: number;
  updatedAt: number;
  lastSequence: number;
  /**
   * With a team, to a Member: the chat isn't theirs to rename, pin, archive, bring back or give
   * another model. As it was when this was sent.
   */
  cantChange?: true;
  /** With a team, to everyone but the person whose chat it is: they read it and write nothing. */
  cantWrite?: true;
  /** Whose chat it is, with `cantWrite`; none on a device that is nobody's, which writes nowhere. */
  whose?: PersonShown;
  /** With a team, to a Member: they can't delete the chat, their own either. */
  cantDelete?: true;
}

/**
 * On the line of what a bot changed of itself: the turn it did that in, and `setup` when that turn
 * was asked to set the bot up (`message.send`'s `setup`). Absent on one made outside a turn, and from
 * an engine before it: an app then draws the line by itself, and never guesses its turn.
 */
export interface MadeInTurn {
  turnId?: string;
  setup?: true;
}

/** A bot's change to one of Clawtrate's settings, as its line keeps it (`Message.change`). */
export interface SettingChange {
  /** The change's own command: `setting.undo` names it. */
  changeId: string;
  /** Which setting, and of what: "new-bots-start:codex". */
  setting: string;
  /** The bot that made it. */
  botId: string;
  /** What the setting was, and what the change set, as the setting's own command takes them. */
  from: unknown;
  to: unknown;
  undone: boolean;
  /** Once it is undone, the line's sentence, with the names as they were at the Undo. */
  undoneText?: string;
  /** The command of a newer write of the same setting, by anyone: the line's Undo is gone. */
  replacedBy?: string;
  /**
   * Only on a change of a setting an app keeps on its own device (`app-settings.ts`): whether that
   * device is the person's this is sent to, who alone may undo it, whatever else they may change.
   */
  yours?: boolean;
}

export interface Message {
  id: string;
  taskId: string;
  /** person, bot or system. */
  role: string;
  text: string;
  /** A person's: sent, or steered (given to the running turn). A bot's: streaming or whole. */
  status: string;
  /** A bot's reply's turn, or the running turn a person's message steered. */
  turnId: string | null;
  /**
   * On a steered message: whether the agent's program has been given it in that turn, its handover
   * mark (`message.handed`). Until then it is not part of the reply, and a turn that ends first
   * gives it a turn of its own. Absent on every other message, and from an engine before it said
   * so, which a client takes as given.
   */
  handed?: boolean;
  /**
   * With `handed`, when that was: what came before it stands above the message, though it was
   * written earlier when it waited first (#6307). Absent from an engine before it said so.
   */
  handedAt?: number;
  /**
   * The bot whose agent sent it with `message_bot`, or the task's own bot for one it sent with
   * `message_task`; null for anyone else's.
   */
  fromBot: string | null;
  /**
   * The task where a returned reply or file was written, for both another bot's reply and
   * a result this bot handed to a task of its own; and the task of its own a bot sent a message
   * from with `message_task`.
   */
  fromTask?: string;
  /**
   * On the answer to a person's message handed to another bot (`handedTo`): the message of
   * `fromTask` its words begin at, for an app to open there. Absent on every other message, on the
   * engine's own word in place of an answer, once that message is gone, and from an engine before
   * it: nothing then says which message it was.
   */
  fromMessage?: string;
  /**
   * On a person's message handed from this task straight to another bot (`task.handTo`): that bot,
   * the task it started there, and, as the record has it when served, what has become of that task
   * (`gone`, `archived` or `open`, as a link's) and how its run ended when no answer came back:
   * `failed` (once no retry after a plan's limit can still come), `stopped`, or `no-reply` for one
   * that finished saying nothing, or only sending files. The answer comes back as a message of its
   * own (`fromTask`). This task's bot ran for none of it. Absent on every other message, and from
   * an engine before it.
   */
  handedTo?: HandedTo;
  /** A file a bot's agent handed over with it, read with `task.file`. */
  file: TaskFile | null;
  /** The files a person sent with it, read with `task.file` as a bot's is; empty for none. */
  files: TaskFile[];
  /** The tasks a person linked in it, each named as it was when sent and as it is now; empty for none. */
  links: TaskLink[];
  /** The check-in that sent it, or whose missed run it tells of. */
  checkInId: string | null;
  /** A system line's kind and fields, which the app draws it from; its text is a plain fallback. */
  line: TaskLine | null;
  /** A missed run of `checkInId`. Separate from `line` so apps that hide unknown lines show `text`. */
  missedRun?: {
    /** `routine-plan-out`: its bot's plan was used up; an app that doesn't know it shows `text`. */
    kind: "routine-missed" | "routine-plan-out";
    name: string;
    dueAt: number;
    timeZone: string;
    /** Scheduled local calendar and clock fields encoded with Date.UTC, for readers missing this zone. */
    wallAt: number;
    /**
     * With several missed since the routine was last due (#6703): the first's local time, as
     * `wallAt` is the last's, and on how many days they were. Both absent for one alone.
     */
    sinceWallAt?: number;
    days?: number;
    /** Why nothing ran, where the engine knows one reason for all of them. */
    why?: MissedWhy;
    /** With `routine-plan-out`: the plan by its id, what it was called then, and when it resets. */
    plan?: { id: string; name: string; until: number };
  };
  /**
   * On the line that says its bot scheduled a routine for itself: that routine by its id, and what
   * was saved then, whatever has become of it since. `turnId`: the run that did. Separate from
   * `line`, as `missedRun` is.
   */
  routineMade?: RoutineMade;
  /**
   * On the line that says its bot has used its runs for the day: how many those were. Separate from
   * `line`, as `missedRun` is.
   */
  runsUsed?: number;
  /**
   * On the line that says its bot lowered its own daily run limit with `set_run_limit`, or set a
   * first one (`from` null), in the one `bot.update` the bot's settings send. Separate from `line`,
   * as `missedRun` is. `bot.run-setting.undo` naming `changeId` puts `from` back while no newer
   * change of the limit stands; `undone` once it has. `replacedBy` is as on `run-setting-changed`.
   */
  limitLowered?: {
    kind: "run-limit-lowered";
    botId: string;
    changeId: string;
    from: number | null;
    to: number;
    undone: boolean;
    replacedBy?: string;
  } & MadeInTurn;
  /**
   * On the line that says its bot lowered its own weekly limit to `to` tokens with
   * `set_week_limit`, or set a first one (`from` null): as `limitLowered` is for its daily run
   * limit, and undone the same way. `from` is the whole limit that was there.
   */
  weekLowered?: {
    kind: "week-limit-lowered";
    botId: string;
    changeId: string;
    from: { tokens: number; pause: boolean; until: number | null } | null;
    to: number;
    undone: boolean;
    replacedBy?: string;
  } & MadeInTurn;
  /**
   * On a message the engine wrote in a bot team's chat, or a task under it: the run it asked
   * `fromBot` for, in `fromTask`, ended without finishing. Its text says so in plain words; it is
   * none of that bot's. Separate from `line`, as `missedRun` is. The bot's answer can still come,
   * as a message of its own, from a retry after its plan's limit.
   */
  unfinished?: { kind: "run-unfinished" };
  /**
   * On a message the engine wrote when a T3 Code thread this bot wrote to, or started, ended or
   * waits for the person (`waiting`): its text says which, with the thread's last message. None of
   * it is the bot's or the person's, though `fromBot` is the task's own bot, as an app from before
   * needs it to be somebody's but the person's. Separate from `line`, as `missedRun` is.
   */
  t3Code?: { kind: "t3-thread"; threadId: string; heard: Exclude<T3Watch, "working" | "expired"> };
  /**
   * On a line in a bot's main chat about its weekly limit (`turns/week-limit.ts`): `reached`, a
   * run's end took it to `tokens` (`pause` as the limit had it); `uncounted`, a run of it ended
   * saying nothing of what it used; `skipped`, a routine's run that came due there didn't run
   * (`name` as it was then; `once`: a one-time one, which `checkin.run` still runs). Separate from
   * `line`, as `missedRun` is, so an app from before shows the text.
   */
  weekLine?:
    | { kind: "week-limit-reached"; botId: string; tokens: number; pause: boolean }
    | { kind: "week-uncounted"; botId: string }
    | {
        kind: "week-routine-skipped";
        botId: string;
        tokens: number;
        checkInId: string;
        name: string;
        once: boolean;
      };
  /**
   * On the line in a task a bot team's open chat started (`fromTask`): its bot is given, with the
   * message before the line, what was said in that chat. Its text says so in plain words. Separate
   * from `line`, as `missedRun` is.
   */
  chatGiven?: ChatGiven;
  /** On the line a Stop of a bot team's open chat leaves there: what it found of each bot. */
  chatStopped?: ChatStopped;
  /**
   * On the line that says a bot changed one of Clawtrate's settings from its chat
   * (`setting-changes.ts`): the change, for its Undo. Separate from `line`, as `missedRun` is, so an
   * app from before shows `text`, the whole sentence, without Undo.
   */
  change?: SettingChange;
  /**
   * The emoji a person put on it, in the order they were added; empty for none. Never the bot's. With
   * a team, only this connection's own person's.
   */
  reactions: string[];
  /** With a team, everyone's, each emoji once with who gave it; absent when it has none. */
  reactedBy?: MessageReactions[];
  /** The message of its task a person's message replies to, as it was when sent; absent for none. */
  replyTo?: MessageReply;
  /**
   * On the bot's first words after its program took a message a person sent into the running turn
   * as a reply: what that message replies to, so these words belong in the same thread.
   */
  thread?: MessageReply;
  /** On a person's message written from an app (`message.send`'s `app`): that app, by its id. */
  app?: string;
  quotes?: MessageQuote[];
  /**
   * On a person's answer to a bot's question (`request.answer`): that question, by its turn and its
   * id. An answer while its turn runs is kept in the turn, `sent`, at the time it was given, and
   * the agent takes it as the answer; one after its turn ended starts a turn of its own. Absent on
   * every other message, and on an answer from before the engine kept it (schema 48).
   */
  answers?: AnsweredRequest;
  /**
   * The id of the command whose `message.sent` event wrote it, for a message a client sent; null
   * for every other message: a bot's, a system line, a check-in's, an imported one, one the engine
   * wrote by itself and one a bot's agent sent with `message_bot`.
   */
  commandId: string | null;
  /**
   * Only for the known writer, when an accepted `message.send` or `task.create` made this message.
   * Includes steers and calls. An older engine or an incomplete record leaves it out.
   */
  directInstruction?: true;
  createdAt: number;
  ordinal: number;
  /**
   * On a message in a turn, a bot's or a person's steer: how many of its turn's calls (its items
   * but its thinking, in their ordinal order) there were when it came into the turn, so those calls
   * came before it. Absent on any other message, and on one from before the engine kept it
   * (schema 42).
   */
  callsBefore?: number;
  /**
   * The call it was said in: a person's words sent during a call, and a bot's reply in a turn a
   * call's words began or steered. Absent on every other message. An app from before calls reads
   * such a message as any other.
   */
  call?: MessageCall;
  /**
   * On a bot's reply spoken on a call whose playback was cut (`call.heard`): how much of its text
   * the person heard, in UTF-16 units. The reply is kept whole; past this it was cut off. Absent on
   * every other message.
   */
  heardUpTo?: number;
  /**
   * On a bot's whole message in a turn: words on the way to its answer, the program's commentary
   * or words a later action of the turn followed (`TaskAnswer`). A call leaves them out of what it
   * reads aloud; a chat draws them like any other message. Absent on the answer, on every other
   * message, on every message from before the engine marked them (schema 67), and for an app that
   * doesn't ask for it (`connection.understands` with `progress`).
   */
  progress?: true;
  /** Imported bot messages have no original run outcome or progress marks. */
  importedReply?: true;
  /**
   * On a bot's reply that `publish_brief` wrote, in a brief routine's run or a turn that called
   * `start_brief`: its sections, rows, checked sources and read summary. Absent on every other
   * message. An app from before briefs reads only `text`.
   */
  brief?: Brief;
  /**
   * With a team, on a message a person sent: who. One from a device nobody marked is nobody known
   * (`unknown`) to everyone, while others use the engine too. Only its own sender is offered to try
   * it again.
   */
  from?: PersonShown;
  /**
   * With a team, on a message a person sent: it doesn't name this app's person as its sender, so the
   * engine refuses them to have it sent again at a plan's reset (`message.at-reset`), and no other
   * message goes with it (`saidInto`). Absent from an engine before it.
   */
  notAtReset?: true;
  /**
   * On a message brought over in the person's place: it isn't known who wrote it, so no app calls it
   * the person's own. Also on one with no `from`, where the label over the message before it stands
   * for it too. An app from before this leaves it alone.
   */
  writerUnknown?: true;
  /**
   * On a message in the person's place of a chat brought over from another app: how its run ended
   * wasn't kept.
   */
  broughtOver?: true;
  /** With a team, to a Member: it isn't theirs to cancel, take back, send now, delete or unlink. */
  cantChange?: true;
  /**
   * The service a person's message came through, from a place linked to the bot. Its turn only
   * answers: it has no tools. Absent on every other message, also of the same task.
   */
  via?: ChatService;
}

/** A chat service a bot can be linked to. */
export type ChatService = "slack" | "discord";

/** Where a link answers, by the service's own ids and as it names the place. */
export interface ServiceLinkPlace {
  service: ChatService;
  workspaceId: string;
  /** As the service verified it; null when it gave none. */
  workspace: string | null;
  placeId: string;
  /** Null for the person's own conversation with the app, or when the service gave none. */
  place: string | null;
  /** The person's own conversation with the app, with nobody else in it. */
  direct: boolean;
  audience: "private" | "shared";
}

/** One bot linked to one place, or a link that ended, until its person takes it off the list. */
export interface ServiceLink extends Omit<ServiceLinkPlace, "placeId"> {
  id: string;
  /** Only on this connection's person's own: of a private conversation it is the person's id. */
  placeId?: string;
  botId: string;
  /** Null when it is this connection's person's, else the name of who linked it. */
  by: string | null;
  linkedAt: number;
  /** What its person may change here beyond the bot: `use`, `read` or the channel itself. */
  offers: ("use" | "read" | "place")[];
  /**
   * Whether the bot may use there what it can in Clawtrate (`serviceLinks.use`). `codex`: its agent
   * can't be held to asking yet. Null in a shared place, or for a bot on another computer.
   */
  use: "off" | "on" | "codex" | null;
  /** Its program is too old for `use`: it can't be turned on, and nothing works there, till updated. */
  needsUpdate?: true;
  /**
   * Whether the bot may read the last messages of its linked public Slack channel, or of the thread
   * a message is in, when that needs them (`serviceLinks.read`). `asking`: Slack is open in the
   * browser for its permission. Null in any other place, for a bot on another computer, and where
   * the channel service can't.
   */
  read: "off" | "asking" | "on" | null;
  /**
   * Why turning it on last changed nothing. `other-account`: someone else's account at Slack was
   * used. Only on this connection's person's own, until they turn it on or off again.
   */
  readEnded?: "expired" | "admin" | "refused" | "other-account";
  /**
   * Why it doesn't answer there. `moved`: its person linked the place from another engine.
   * `ended`: the service has it no more and said no reason. `cleanup`: unlinked here, and the
   * service hasn't confirmed it yet. `unrevoked`: unlinked, and Slack never confirmed the end of
   * the app's sign-in there.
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

/** Where the one linking a person has under way stands, or how their last one ended. */
export type ServiceLinking =
  | { step: "browser"; service: ChatService }
  /** Allowed there, and waiting for the person to use the app in the place they choose. */
  | { step: "command"; service: ChatService; person: string | null }
  /**
   * `laterIgnored`: the person used the app somewhere else since, and the place stays the first.
   * `elsewhere`: another engine has that place of theirs. A confirm with `instead` ends it there.
   */
  | ({
      step: "confirm";
      request: string;
      person?: string;
      chosenAt: number | null;
      laterIgnored: boolean;
      elsewhere?: true;
    } & ServiceLinkPlace)
  | { step: "linking"; service: ChatService; botId: string }
  /** `appId`: the app's own id at the service, when the person signed in there for this link. */
  | { step: "linked"; service: ChatService; linkId: string; appId?: string }
  /** `unsure`: after a confirm with `instead`, whether the link on the other engine ended. */
  | {
      step: "ended";
      service: ChatService;
      why: "cancelled" | "expired" | "admin" | "refused" | "outdated" | "unsure";
    };

/** Slack and Discord, to the original owner and an Owner, on an engine whose build offers them. */
export interface ShellServiceLinks {
  offered: ChatService[];
  /** Whether the engine and the channel service reach each other now. */
  reachable: boolean;
  /** The channel service doesn't take this engine before it is updated. Not said: nothing of that. */
  outdated?: true;
  /** Where the app is added to a Discord server. Left out where Discord isn't offered. */
  addToServer?: string;
  links: ServiceLink[];
  /** Each bot that can't be linked. An agent's id: that agent can't be held to only answering. */
  cannotLink: { botId: string; why: BotAgent | "other" }[];
  linking: ServiceLinking | null;
  /** Which linking that is, while it is under way: what `serviceLinks.cancel` ends. */
  linkingId?: string;
  /**
   * What waits for the person this shell is for, or is going out for them, with no word of it:
   * `serviceLinks.waiting` gives those. It changes with each step of one. An engine before this
   * leaves it out.
   */
  waiting?: ServiceWaits[];
}

/** `start`: a late message waits for Start. `post`: a reply others would see waits for a yes. */
export interface ServiceWaits {
  seq: number;
  linkId: string;
  botId: string;
  taskId: string;
  stands: "start" | "post" | "posting";
  /** When its message got here. */
  at: number;
}

/** Why a post surely isn't there, as the channel service says it. */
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
 * A message that waits for Start, or a reply for others to see that waits for its person's yes.
 * Asked with a `taskId`, also what became of each reply they were asked about in that task.
 */
export interface ServiceWaiting {
  seq: number;
  linkId: string;
  service: ChatService;
  /** What the place is called there; null when it has no name to say. */
  place: string | null;
  botId: string;
  taskId: string;
  messageId: string;
  /** The turn whose answer it is about; null before Start. */
  turnId: string | null;
  stands: ServiceWaits["stands"] | "posted" | "failed" | "uncertain" | "ended" | "expired";
  /** When the message was sent, and when it got here. */
  sentAt: number;
  cameAt: number;
  /**
   * The words exactly as they are posted, the files of the answer, the ids of those that stay
   * behind, and what a yes to all of it names.
   */
  reply?: {
    text: string;
    files: TaskFile[];
    stay: string[];
    digest: string;
    /** Some of it is there, though not all. */
    part?: true;
    /** Why what failed isn't there; null when nothing says why, as when it was never sent. */
    why?: ServicePostFailure | null;
    /** What isn't there can go again. */
    again?: true;
    /** For how long from now, where the service then takes nothing more for it. */
    againMs?: number;
  };
  /**
   * It waits because the person asked, for an earlier request in this chat, to read the answers with
   * these accounts first (by address; none where the engine has it no more). `canAllow`: allowing
   * them for a request there ends that. A new chat always does.
   */
  readFirst?: { accounts: string[]; canAllow?: true };
  /** Its bot was given the last messages of the channel, or of the message's thread, to write it. */
  read?: "channel" | "thread";
}

/** A brief's sections, in the order they are read. */
export type BriefSection = "needsYou" | "today" | "overnight";

/**
 * A source as a row of a brief keeps it: something the engine holds, with its task and bot. A
 * routine due today has no task: its routine (`checkInId`, which an app opens in Routines), its bot
 * and `at`, when it is due: its next run as the brief was published, or the time it was due when
 * the run got its list if it has run since. It places the routine in the day.
 */
export type BriefSource =
  | { kind: "task"; taskId: string; botId: string }
  | { kind: "message"; messageId: string; taskId: string; botId: string }
  | { kind: "request"; turnId: string; requestId: string; taskId: string; botId: string }
  | { kind: "file"; fileId: string; taskId: string; botId: string }
  | { kind: "routine"; checkInId: string; botId: string; at: number };

/** What a row of needs you does: answers a question a bot asked, with `request.answer`. */
export interface BriefAction {
  kind: "answer";
  turnId: string;
  requestId: string;
  taskId: string;
}

export interface BriefItem {
  text: string;
  sources: BriefSource[];
  actions?: BriefAction[];
}

/** How many entries of one kind a brief's run was handed, of how many the record held then. */
export interface BriefCount {
  handed: number;
  total: number;
}

/**
 * What the brief read: what the engine handed its run as the run's turn started, counted from the
 * record then, never from the bot's words. Since when, how many bots were behind what it was
 * handed, and for each kind its routine reads, how many entries it was handed of how many.
 */
export interface BriefSummary {
  since: number;
  bots: number;
  /** Tasks with work since the last brief. */
  overnight?: BriefCount;
  /** Questions waiting on the person's answer. */
  questions?: BriefCount;
  /** Tasks waiting on the person's approval; with `failed`, what the routine's `tasks` reads. */
  approvals?: BriefCount;
  /** Tasks whose latest run failed and still shows it. */
  failed?: BriefCount;
  /** Routines due later that day, in the brief's time zone. */
  routines?: BriefCount;
  /**
   * With a team: chats with a Member's words it wasn't handed, as its bot makes changes without
   * asking. Counted in no other number here.
   */
  leftOut?: number;
  /** The same of chats with words from Slack or Discord, with a team or none: in no other number. */
  leftOutService?: number;
}

/**
 * What a brief's run published with `publish_brief`, kept on its reply beside the text (a
 * complete markdown brief, which an app that reads no `brief` shows).
 */
export interface Brief {
  /**
   * The brief routine whose run published it; null for a brief its bot was asked for in an
   * ordinary turn (`start_brief`), which no routine is behind.
   */
  checkInId: string | null;
  title: string;
  sections: Record<BriefSection, BriefItem[]>;
  read: BriefSummary;
}

/** A message's call, by its id. */
export interface MessageCall {
  id: string;
}

/**
 * How a call ended: `hung-up` by a person, or `disconnected` when the device that started it had
 * no connection to the engine for `CALL_DROP_MS`.
 */
export type CallEnd = "hung-up" | "disconnected";

/** Where a call's speech ran. `local`: on the person's device, which sends the engine only text. */
export type CallSpeech = "local";

/** A person's word on a call, once given: Good call or Bad call. */
export type CallFeedback = "good" | "bad";

/**
 * A call with a task's bot: what a person says is turned into text on their device and sent as
 * the task's messages, and the bot's replies are spoken there. No audio reaches the engine, and
 * none is kept.
 */
export interface Call {
  id: string;
  taskId: string;
  botId: string;
  startedAt: number;
  /** Null while the call is on. */
  endedAt: number | null;
  ended: CallEnd | null;
  /** It ended mid-sentence: the person's last words or the bot's reply were cut off. */
  incomplete: boolean;
  /**
   * A few words about the call, asked of its bot's agent once it ends; null until then, and when
   * no answer comes. An app shows `callSubjectFloor` of its first words meanwhile.
   */
  subject: string | null;
  speech: CallSpeech;
  /** The voice its replies were spoken in, by the device's name for it; null for the device's own. */
  voice: string | null;
  /** How fast its replies were spoken, 1 being the voice's own pace. */
  pace: number;
  feedback: CallFeedback | null;
  /**
   * Whether the call is the person's this is sent to, who alone may end or rate it. The server
   * adds it for each connection; absent from an engine before it.
   */
  yours?: boolean;
}

export interface MessageQuote {
  /** The bot reply in this task that the person quoted. */
  messageId: string;
  /** Start in the rendered reply's visible text, in UTF-16 units. */
  at: number;
  /** The selected words, up to `MAX_QUOTE_CHARS`. */
  text: string;
  /** The person's words about this passage, empty if they added none. */
  comment: string;
  /** The bot's name when the person sent the quote. */
  from: string;
  /** The selection continued past the words kept here. */
  cut: boolean;
  /** `at` counts the tags the reply shows as text; without it they are left out of the count. */
  tags?: true;
}

/** A reply's reference to the message it answers, kept with the reply. */
export interface MessageReply {
  messageId: string;
  /** Its words, or its files' names when it has none, cut to `REPLY_PREVIEW_CHARS`. */
  text: string;
  /** The name of the bot that wrote it; null for the person's own and a routine's. */
  from: string | null;
}

/** The question a person's answer answers: a request, by its turn and its id. */
export interface AnsweredRequest {
  turnId: string;
  requestId: string;
  /** The single final message of a finished turn that took this answer. */
  replyId?: string;
}

/** How much of the message it answers a reply keeps. */
export const REPLY_PREVIEW_CHARS = 512;

/**
 * What a person said into the run of their message `first`, that one first and the rest in order:
 * what Try again sends, by the engine's own rule, so that an app can say how many go. `turnIds`: the
 * run and those it retries. A message that got a run of its own is in none of them, and one that
 * `went` again by itself has gone already. One marked `notAtReset` goes with no other.
 */
export function saidInto(
  first: Message,
  turnIds: ReadonlySet<string>,
  messages: readonly Message[],
  went: (messageId: string) => boolean,
): Message[] {
  const more = messages.filter(
    (each) =>
      each.id !== first.id &&
      !first.notAtReset &&
      !each.notAtReset &&
      each.role === "person" &&
      // A client sent it: no routine's, no other bot's and none of the engine's own words.
      each.commandId !== null &&
      each.turnId !== null &&
      turnIds.has(each.turnId) &&
      each.from?.you === first.from?.you &&
      !went(each.id),
  );
  return [first, ...more];
}

/** A message's `commandId` is at most this long, as a command's id is; a client drops a longer one. */
export const MAX_MESSAGE_COMMAND_ID_CHARS = 256;

/**
 * An `import.start` command's own id, as an app makes one for each press: `import-start:` and 128
 * random bits in lowercase hex, never sent with any other kind and never shown to another app. Only
 * a start sent under such an id can be settled (`import.settle`); one under any other id stays
 * readable (`import.started`). Holding one is not proof of having sent it: settling is `manage`'s
 * authority, and the id only names the start.
 */
export const START_ID = /^import-start:[0-9a-f]{32}$/;
export const isStartId = (id: unknown): id is string => typeof id === "string" && START_ID.test(id);
/**
 * The one id `import.settle` is sent under for the start `startId`, made from it, so a settle's id
 * can only ever name that start: a repeat is the same settle, never another one's answer.
 */
export const settleIdOf = (startId: string): string =>
  `import-settle:${startId.slice("import-start:".length)}`;
const SETTLE_ID = /^import-settle:[0-9a-f]{32}$/;
export const isSettleId = (id: unknown): id is string =>
  typeof id === "string" && SETTLE_ID.test(id);

/** Only a call start with its own random id can be settled, under its one matching id. */
export const isCallStartId = (id: unknown): id is string =>
  typeof id === "string" && /^call-start:[0-9a-f]{32}$/.test(id);
export const callSettleIdOf = (startId: string): string =>
  `call-settle:${startId.slice("call-start:".length)}`;
export const isCallSettleId = (id: unknown): id is string =>
  typeof id === "string" && /^call-settle:[0-9a-f]{32}$/.test(id);

/**
 * The same for a person's message: only one sent under such an id (`newSendId` in
 * `@clawtrate/core`) can be settled, under its one matching id. Its `commandId` shows it to every
 * app in the chat, so settling goes by who may write there, not by who knows the id.
 */
export const isMessageSendId = (id: unknown): id is string =>
  typeof id === "string" && /^message-send:[0-9a-f]{32}$/.test(id);
export const messageSettleIdOf = (sendId: string): string =>
  `message-settle:${sendId.slice("message-send:".length)}`;
export const isMessageSettleId = (id: unknown): id is string =>
  typeof id === "string" && /^message-settle:[0-9a-f]{32}$/.test(id);

/** Why a read is refused whose answer is longer than the engine sends: a client asks for less. */
export const ANSWER_TOO_LARGE = "too large";

/** A reaction is at most this many bytes in UTF-8. */
/** The most of a call's input, as JSON, a work item keeps (`WorkItem.input`). */
export const ITEM_INPUT_MAX_BYTES = 64 * 1024;

/**
 * The line earlier engines wrote in a task when a restart stopped its turn. The turn's own
 * `engine-restarted` says it now, so apps leave this line out.
 */
export const RESTARTED_LINE = "Stopped because the engine restarted";

export const MAX_REACTION_BYTES = 64;
/** A message has at most this many different reactions. */
export const MAX_MESSAGE_REACTIONS = 8;
/** Why a reaction is refused that is not one emoji, in the engine's words. */
export const REACTION_NOT_ONE = "A reaction is one emoji.";
/** Why one more reaction than `MAX_MESSAGE_REACTIONS` is refused. */
export const REACTION_TOO_MANY = `A message has at most ${MAX_MESSAGE_REACTIONS} reactions.`;

/**
 * What an emoji is: a pictograph, with variation selector 16 or a skin tone after it, and more
 * pictographs only after a zero-width joiner; or a pair of regional indicators (a country's flag);
 * or a keycap (a digit, `#` or `*`, then the keycap mark); or the black flag with tag characters
 * after it, ended by the cancel tag (a flag of a region). Nothing else, and nothing after it.
 */
const PICTOGRAPH = String.raw`\p{Extended_Pictographic}(?:\p{Emoji_Modifier}|️)?`;
const EMOJI = new RegExp(
  [
    `^${PICTOGRAPH}(?:\\u200d${PICTOGRAPH})*$`,
    String.raw`^\p{Regional_Indicator}{2}$`,
    String.raw`^[0-9#*]️?⃣$`,
    String.raw`^\u{1f3f4}[\u{e0020}-\u{e007e}]+\u{e007f}$`,
  ].join("|"),
  "u",
);
const REACTION_PARTS = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The bytes `text` takes in UTF-8. */
function utf8Bytes(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const point = char.codePointAt(0) ?? 0;
    bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/**
 * A reaction: one emoji, one character as a person sees it made only as `EMOJI` says, of at
 * most `MAX_REACTION_BYTES` in UTF-8. Checked by the engine and by a client before it sends one.
 */
export function isReaction(value: unknown): value is string {
  if (typeof value !== "string" || value === "") return false;
  if (utf8Bytes(value) > MAX_REACTION_BYTES) return false;
  if (!EMOJI.test(value)) return false;
  return [...REACTION_PARTS.segment(value)].length === 1;
}

/**
 * A file a task's bot handed over with `send_file`, as `task.handed` lists it; its bytes are read
 * with `task.file`. `ordinal` is its message's, as `task.history` numbers the task's messages.
 */
export interface HandedFile {
  id: string;
  name: string;
  type: string;
  size: number;
  /** When it was handed over, in milliseconds since the epoch. */
  at: number;
  ordinal: number;
  /** The document it is one format of, as its message records it (`TaskFile.document`). */
  document?: TaskDocument;
}

/** A file a routine keeps, given to each of its runs. */
export interface RoutineFile {
  id: string;
  name: string;
  type: string;
  size: number;
  /** Its bytes are gone: the routine doesn't run until it is chosen again or removed. */
  lost?: true;
  /** The file it was copied from, as `checkin.create` or `checkin.update` named it. */
  from?: string;
}

/** A file of a chat, as `checkin.files` offers it to a routine. The id is of those exact bytes. */
export interface ChatFile {
  id: string;
  name: string;
  type: string;
  size: number;
  /** When it came into the chat, in milliseconds since the epoch. */
  at: number;
  by: "person" | "bot";
}

/** `checkin.files` gives at most this many files of one name, the newest. */
export const SAME_NAME_MAX = 20;
/** `checkin.files` gives at most this many names, and this many files to choose among in all. */
export const NAMED_FILES_MAX = 50;
export const FILES_TO_CHOOSE_MAX = 200;

/**
 * What `checkin.files` answers of a chat and a routine's words: the files the words name, `uses`,
 * and those they can't tell apart, `choose`: the files of one name that differ. What is past the
 * most it gives is counted, never left out in silence: `more` names, and `more` older files of one.
 */
export interface FilesForRoutine {
  uses: ChatFile[];
  choose: { name: string; files: ChatFile[]; more?: number }[];
  more?: number;
  /**
   * Those of these files and the ones the read names that may hold what was read of a Google account,
   * where the bot can't run with that on what it runs on now, and `why`, as a run there would say.
   */
  held?: { why: string; files: string[] };
}

/** `task.exchange` answers at most this many messages a page, and this many when none is asked. */
export const EXCHANGE_PAGE = 50;
/**
 * A page of `task.exchange` ends before the message that would take its messages past this many
 * bytes, as JSON writes them, so it fits every host's answer. A page always has one message: one
 * longer than this alone is cut to it (`cut`).
 */
export const EXCHANGE_PAGE_BYTES = 200_000;

/** A routine as its bot saved it with `schedule_check_in` (`Message.routineMade`). */
export interface RoutineMade {
  checkInId: string;
  turnId?: string;
  name: string;
  /** As the check-in keeps it. */
  schedule:
    | { kind: "once"; at: number }
    | { kind: "every"; ms: number; anchor: number }
    | { kind: "cron"; expression: string; timeZone: string };
  /** What it is sent at each run, whole. */
  text: string;
  /** Each run goes to a new task, not to the one it was scheduled in. */
  newTask?: true;
  firstRunAt: number;
}

/** How much of a bot team's open chat a bot is given with a request made there. */
export interface ChatGiven {
  kind: "team-chat-given";
  /** How many messages it is given, the newest. */
  messages: number;
  /** How many it isn't, for their size. */
  left: number;
  /** There are older ones still, not counted. */
  more?: true;
}

/** How much of the chat a bot's message is sent from would go with it (`AgentRequest.toBot`). */
export interface ChatGoing {
  /** How many messages, the newest. */
  messages: number;
  /**
   * Not all of it: earlier ones stay behind, for their size or number or as that bot was given them
   * before, or a long one goes shortened.
   */
  part?: true;
}

/** Where a message stands in the exchange: when it was sent, then the order they were made in. */
export interface ExchangePlace {
  at: number;
  n: number;
}

/**
 * One message between two bots, whole: what the task's bot asked the other with `message_bot`, or
 * the other bot's reply to it.
 */
export interface ExchangeMessage extends ExchangePlace {
  /** The same on every read. */
  id: string;
  /** The bot that wrote it. */
  botId: string;
  /** The other bot's task it was sent to, or written in. */
  taskId: string;
  text: string;
  /** The files that came with it, each read with `task.file` from `taskId`. */
  files: TaskFile[];
  /** The names of a request's files, once its task was deleted and the files with it. */
  fileNames?: string[];
  /** `text` is only its start: longer than a page, or all that is kept once its task was deleted. */
  cut?: true;
  /** A request that was replied to, whose reply went with the other bot's task. */
  replyGone?: true;
}

/** What `task.exchange` answers: a page of the messages, oldest first, the newest page first. */
export interface Exchange {
  messages: ExchangeMessage[];
  /** How many times the task's bot messaged the other, on every page. */
  asked: number;
  /** Where the page before this one ends (`before`); null when there is none. */
  earlier: ExchangePlace | null;
  /**
   * On the first page alone: the two bots said more before that, from before the engine kept which
   * turn started a task, which isn't in the exchange. It is still in the other bot's tasks.
   */
  older?: true;
}

/** What asked a bot from a bot team's chat: a run of its lead's, or a person's "@" there. */
export interface BotTeamAskedBy {
  at: number;
  /** The lead's run that asked; null for a person's message. */
  turnId: string | null;
  /** The person's message in the chat (`Message.handedTo`); null for the lead's. */
  messageId: string | null;
}

/**
 * One thing another bot said or asked for the chat: its answer to a request made there, whole from
 * the task it was written in, or an approval or a question of its run.
 */
export type BotTeamEntry = ExchangePlace & {
  id: string;
  botId: string;
  /** The task the request started, as the chat's own message of the answer has in `fromTask`. */
  taskId: string;
  asked: BotTeamAskedBy;
} & (
    | {
        kind: "answer";
        text: string;
        files: TaskFile[];
        cut?: true;
        /**
         * It came after the chat had gone on without it: from a run tried again, or once the call
         * that waited for it had stopped waiting. `asked` says for which request.
         */
        late?: true;
      }
    | { kind: "request"; request: AgentRequest }
  );

/** What `botTeam.entries` answers: a page, oldest first, the newest page first. */
export interface BotTeamEntries {
  entries: BotTeamEntry[];
  /** Where the page before this one ends (`before`); null when there is none. */
  earlier: ExchangePlace | null;
}

/**
 * Where a bot asked from the chat stands: its run waits for a place (`queued`), is at work, waits
 * for a person's answer (`waiting`), answered, ended with no words, failed (also one that ran too
 * long), or was stopped, one taken back before it began too; `gone` once its task is.
 */
export type BotTeamAskedState =
  | "queued"
  | "working"
  | "waiting"
  | "answered"
  | "no-reply"
  | "failed"
  | "stopped"
  | "gone";

/** A bot asked from a bot team's chat. */
export interface BotTeamAsked {
  taskId: string;
  botId: string;
  asked: BotTeamAskedBy;
  /** A question this person can still answer after the run ended. Absent on older engines. */
  openQuestion?: boolean;
  state: BotTeamAskedState;
  /** How many things its run did so far, its thinking left out. */
  actions: number;
  /** The run, or the latest that tries it again; null when it was taken back or is gone. */
  run: Turn | null;
}

/** What `botTeam.asked` answers: the newest `BOT_TEAM_ASKED_MAX` requests and any still waiting, oldest first. */
export interface BotTeamAskedList {
  /** The way of talking the chat began with. */
  route: BotTeamRoute;
  asked: BotTeamAsked[];
  /** There are older ones. */
  more?: true;
}

export const BOT_TEAM_ASKED_MAX = 100;

/**
 * What a Stop of an open chat found (`botTeam.stop`), on the line it leaves there: each run asked
 * to stop and each bot that had already answered in that round. The run says how it ended
 * (`BotTeamAsked`, and the lead's in the chat).
 */
export interface ChatStopped {
  kind: "team-chat-stopped";
  runs: {
    botId: string;
    taskId: string;
    turnId: string;
    /**
     * `working` it was asked to stop; `waiting` so too, while waiting for the person; `queued`
     * it was taken back before it began; `answered` it was done.
     */
    was: "working" | "waiting" | "queued" | "answered";
  }[];
}

/** A file in a task: what a message shows of it. Its bytes are read with `task.file`. */
export interface TaskFile {
  id: string;
  /**
   * The previous file handed over from that path, when a reply links a changed version; for a
   * page, the page of this task it revises, when the bot named one.
   */
  updates?: string;
  /**
   * For a page that revises one: the id of that page's first version, which each of its revisions
   * names, so a client finds them one page with the versions between them not loaded.
   */
  page?: string;
  /** The app this page was made as, or was saved as since. */
  app?: string;
  name: string;
  type: string;
  size: number;
  /**
   * The document this file is one format of, as the bot named it when it sent it: the files of one
   * delivery with the same name share its id. Absent on every other file.
   */
  document?: TaskDocument;
}

/** One document a bot sent in several formats: its id in the task and the name the bot gave it. */
export interface TaskDocument {
  id: string;
  name: string;
}

/** Where a person's message handed to another bot went (`Message.handedTo`). */
export interface HandedTo {
  botId: string;
  taskId: string;
  state: Exclude<LinkState, "unlinked">;
  end?: "failed" | "stopped" | "no-reply";
}

/** A task a person linked in a message: its bot may read it with `read_task` from that task. */
export interface TaskLink {
  taskId: string;
  name: string;
  /** What has become of it, as the record has it when the message is served; never stored. */
  state: LinkState;
  /** When the person unlinked it from the message, if they did. */
  unlinkedAt?: number;
}

/**
 * What has become of a linked task: `unlinked` once the person unlinked it from the message,
 * whatever became of the task since; else `gone` once it is deleted or its bot is removed or
 * deleted for good, `archived` while it is archived (of a bot that is not removed), else `open`.
 * The same as `read_task` answers the bot for it at that moment. A `message.sent` event's are as
 * they were when it was sent.
 */
export type LinkState = "open" | "archived" | "gone" | "unlinked";

export const MAX_MESSAGE_QUOTES = 5;
/** Each passage and each comment has its own limit. */
export const MAX_QUOTE_CHARS = 1_000;
export const QUOTE_TOO_MANY = `A message quotes at most ${MAX_MESSAGE_QUOTES} passages.`;
export const QUOTE_COMMENT_TOO_LONG = `Shorten the comment to ${MAX_QUOTE_CHARS.toLocaleString("en-US")} characters.`;

/** A relative target in a bot's reply. Only the task holding the reply supplies the bot. */
export const MAIN_CHAT_LINK = { href: "clawtrate-chat:main", label: "Open main chat" } as const;
export const MAIN_CHAT_MARKDOWN = `[${MAIN_CHAT_LINK.label}](${MAIN_CHAT_LINK.href})`;

/** A message links at most this many tasks. */
export const MAX_MESSAGE_LINKS = 8;

/** How long a call stays on after the device that started it has lost its connection. */
export const CALL_DROP_MS = 30_000;
/** A call's voice is a name of at most this many characters. */
export const MAX_CALL_VOICE_CHARS = 100;
/** The slowest and fastest pace a call's replies are spoken at. */
export const CALL_PACE_MIN = 0.5;
export const CALL_PACE_MAX = 2;
/** A snapshot or a page of history carries at most this many calls, the newest. */
export const MAX_PAGE_CALLS = 200;
/** A call's subject is at most this many characters, as a task's name is. */
export const MAX_CALL_SUBJECT_CHARS = 60;

/**
 * What a call is called until its subject is named, or when none is (`Call.subject` null): the
 * first line of words of what the person first said in it, cut at a word to
 * `MAX_CALL_SUBJECT_CHARS`, as a task is first named. Worked out by whoever shows it and written
 * nowhere. Null when the call has no words yet.
 */
export function callSubjectFloor(said: string | undefined): string | null {
  const line = (said ?? "")
    .split("\n")
    .map((each) => each.trim())
    .find((each) => /[\p{L}\p{N}]/u.test(each));
  if (line === undefined) return null;
  const chars = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(line)].map(
    (each) => each.segment,
  );
  if (chars.length <= MAX_CALL_SUBJECT_CHARS) return line;
  let end = MAX_CALL_SUBJECT_CHARS - 1;
  if (!/^\s+$/u.test(chars[end] ?? "")) {
    let space = end - 1;
    while (space > 0 && !/^\s+$/u.test(chars[space] ?? "")) space--;
    if (space >= MAX_CALL_SUBJECT_CHARS / 2) end = space;
  }
  return `${chars.slice(0, end).join("").trimEnd()}…`;
}

// Why a message's links are refused, in the engine's words: a client that checks a message before
// sending it says what the engine would.
/** The links are not a list of ids. */
export const LINK_NOT_A_LIST = "A message links threads by their ids.";
/** More than `MAX_MESSAGE_LINKS`. */
export const LINK_TOO_MANY = `A message links at most ${MAX_MESSAGE_LINKS} threads.`;
/** The same task twice. */
export const LINK_TWICE = "A thread is linked twice.";
/** The message's own task. */
export const LINK_OWN_TASK = "A message can't link its own thread.";
/** Why nothing ran a routine when it was due, as a missed run's reason says it (`skipped-missed`). */
export const MISSED_REASONS = {
  asleep: "The computer was asleep when it was due.",
  closed: "Clawtrate was closed when it was due.",
} as const;
export type MissedWhy = keyof typeof MISSED_REASONS;
/** Why a routine's run that came due at its bot's weekly limit is skipped (`skipped-run-limit`). */
export const WEEK_SKIPPED = "Its bot had used its tokens for the week.";
/**
 * How the reason ends when a routine's run is skipped because its bot's plan was used up, after the
 * plan's name (`skipped-run-limit` too): "Claude Code was used up."
 */
export const PLAN_SKIPPED = " was used up.";
export const TEAM_UNCONFIRMED =
  "The original team chat couldn't be confirmed, so nothing was sent.";
/** An older engine put advice in the record before the person could review the team. */
export const routineRunReason = (reason: string | null) =>
  reason ===
  "The original team chat couldn't be confirmed. Make a new routine in the team chat you want."
    ? TEAM_UNCONFIRMED
    : reason;
/** Why a task archived since it was linked, or linked as it is, is not read. */
export const LINK_ARCHIVED = "That thread is archived.";
/** Why a task the person linked, deleted since or whose bot is removed, is not read or linked. */
export const LINK_GONE = "That thread is no longer there.";
/** Why a caller that may not read a task cannot link it. */
export const LINK_NOT_YOURS = "You can't link a thread you can't read.";
/** Why a task the person unlinked from the message that linked it is not read. */
export const LINK_UNLINKED = "That thread is no longer linked.";

/** One file, a person's put or a bot's handed over, is at most this many bytes. */
export const MAX_SENT_FILE_BYTES = 32 * 1024 * 1024;
/** The files of one task add up to at most this many bytes. */
export const MAX_TASK_FILE_BYTES = 1024 * 1024 * 1024;
/** One piece of a `file.put.piece` is at most this many bytes (before base64). */
export const MAX_PUT_PIECE_BYTES = 1024 * 1024;
/** A message carries at most this many files. */
export const MAX_MESSAGE_FILES = 10;
/** The files a bot sends with one message, or hands on with one task, add up to at most this many bytes. */
export const MAX_MESSAGE_FILE_BYTES = 256 * 1024 * 1024;
/** A file's name is at most this many bytes in UTF-8. */
export const MAX_FILE_NAME_BYTES = 255;
/** Why a file is refused when the files put and not sent across the engine reach their limit. */
export const TOO_MUCH_WAITING = "Too many files are waiting to be sent. Send or remove some first.";

/**
 * A part of what a bot goes by: `name` is a skill's or a file's, `memory` is all of it, `allowed`
 * what it may do without asking, and `asking` Ask before changes.
 */
export interface ChangedPart {
  what: "instructions" | "job" | "memory" | "skill" | "file" | "rules" | "allowed" | "asking";
  name?: string;
}

/**
 * The last change of a part of what a bot goes by, as `bot.changes` answers the owner, newest
 * first; empty to anyone else. Only changes made with a team are kept. `by` is absent when it isn't
 * known who made it. With `run` it was found as a run ended, and nobody is known to have made it:
 * `run.by` is who started that run, absent when it isn't known. With `outside` it was found to have
 * changed while no run of the bot went, and nobody is known to have made it.
 */
export interface BotChange extends ChangedPart {
  at: number;
  /** It is gone since. */
  removed?: true;
  by?: PersonShown;
  run?: { by?: PersonShown };
  outside?: true;
  /** For nobody known, the device it came from: its name now, or the last one kept once it is gone. */
  device?: string;
}

/**
 * What Claude Code kept of "Always allow" in the bot's own folder (`bot.kept-always`): the texts as
 * its settings file has them, in its order, and the hash a removal is held to. `more`: a repository
 * above the folder may hold others.
 */
export interface KeptAlways {
  rules: string[];
  hash: string;
  more?: true;
}

/** What a `bot-changed` line says of some changes: whose, what, and when the first and last was. */
export interface BotChangesSaid {
  /** Their names then, two at most. */
  people: string[];
  /** How many more people. */
  others?: number;
  /** Some of it is from nobody known. */
  unknown?: true;
  /** All of it is, and came from this one device: its name then. */
  device?: string;
  /** Each kind once: of several skills or files, only how many (`count`). */
  changes: (ChangedPart & { count?: number; removed?: true })[];
  since: number;
  at: number;
}

/** Someone besides the owner who may change a bot, as `bots.changers` answers the owner. */
export interface BotChanger {
  name: string;
  role: "owner" | "manager";
}

/** A bot someone besides the original owner deleted. */
export interface DeletedBot {
  /** For `bots.deleted.said`. One whose folder goes later gets another, and is told anew. */
  id: number;
  botId: string;
  /** The bot's name then. */
  name: string;
  at: number;
  /** Its folder went too. */
  forGood?: true;
  /** Its folder was kept; with neither, it had none any more. */
  folderKept?: true;
  /** Who deleted it, when that is known. */
  by?: string;
  /** Else the device it came from, by its name now, or the one it had then once it is gone. */
  device?: string;
  /** The owner was told of it. */
  told?: true;
}

/** A deleted bot whose folder is still there, so `bot.restore` with `later` puts it back. */
export interface RemovedBot {
  botId: string;
  name: string;
  /** When it was deleted. */
  at: number;
  /** How many routines its delete paused. They stay paused. */
  routines: number;
  /** The other bots' team routines its delete paused, each with its bot's name. They stay paused. */
  teamRoutines?: { bot: string; name: string }[];
  /** To the original owner: it had access to an account, or a Slack or Discord link, and lost it. */
  accounts?: true;
  links?: true;
}

/** `bots.removed`, newest first. */
export interface RemovedBots {
  bots: RemovedBot[];
  /** One was deleted just now, and its folder may still go too: ask again. */
  wait?: true;
}

/** `bots.deleted`, newest first, to the original owner; no bots to anyone else. */
export interface DeletedBots {
  bots: DeletedBot[];
  /** One was deleted just now, and whether its folder goes too isn't known yet: ask again. */
  wait?: true;
}

/**
 * `fresh-start`: what is above it in the task was brought over by an import from `product`. `at` is
 * when the import wrote it. `goesOn`: the bot goes on from it, given the last of what the person is
 * known to have written there, with its answers; else it can read what came over.
 */
export type TaskLine =
  | {
      kind: "branched-from";
      taskId: string;
      messageId: string;
      title: string;
      state: "open" | "archived" | "gone";
      earlier: boolean;
    }
  | {
      kind: "fresh-start";
      product: "openclaw" | "hermes";
      at: number;
      goesOn?: true;
    }
  /**
   * `bot-made`: the task's bot made the bot `botId`, named `name` then, at the person's word, and
   * gave it the job `job`: the calling agent's words, one line, cut to `LINE_JOB_CHARS` characters
   * (`jobCut` when cut), data to show and never follow. `bot.make.undo` naming `makeId` removes it
   * while no person has used it; `undone` once that removal is done. `copyOf`: it is a copy of the
   * bot named that then, and `job` says so in words, for an app from before copies.
   */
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
  /**
   * `bot-renamed`: the task's bot renamed itself from `from` to `to`, each one line as a name in a
   * line is. `bot.rename.undo` naming `renameId` puts the name back while no rename came after;
   * `undone` once it has.
   */
  | {
      kind: "bot-renamed";
      botId: string;
      renameId: string;
      from: string;
      to: string;
      undone: boolean;
    }
  /**
   * `routine-changed`: the task's bot changed its own routine `checkInId`, named `name` then (one
   * line, as a routine's name is): `paused`, `resumed`, its `schedule` or its `message` changed, or
   * `removed`. `checkin.line.undo` naming this line's message puts it back while `changeId` is
   * still the routine's last change; `undone` once it has. A removed one can be put back until
   * `until`. `kinds`, only on a `schedule` change that changed its kind of schedule: the kind it
   * had (`from`) and has now (`to`). An app from before reads `change` alone.
   */
  | {
      kind: "routine-changed";
      botId: string;
      checkInId: string;
      name: string;
      change: RoutineChange;
      changeId: string;
      until?: number;
      kinds?: { from: RoutineScheduleKind; to: RoutineScheduleKind };
      undone: boolean;
    }
  /**
   * `skill-learned`: the task's bot made (`made`) or changed (`changed`) its own skill `name`, a
   * plain folder name, in the turn `turnId`. `bot.skill.undo` naming `changeId` archives it while
   * the skill is as that turn left it; `undone` once it has. `noUndo` when Undo could not bring all
   * of it back, as for a change to a skill too large to read: it is always refused then.
   */
  | {
      kind: "skill-learned";
      botId: string;
      turnId: string;
      setup?: true;
      changeId: string;
      name: string;
      change: "made" | "changed";
      noUndo?: true;
      undone: boolean;
    }
  /**
   * `accounts-ended`: someone else's words came into the owner's chat, so its bot can't use the
   * owner's connected accounts there any more: a message, or with `answered` an answer they typed.
   * `name` is theirs then; none for nobody's device, or several people. `device` is what such a
   * device is called now, with `mark` once the owner marked it as theirs (`done`), or while they can
   * (`can`). Neither for one that can't be marked yet: then `works` says where a new chat has the
   * accounts: with the device this is sent to (`here`), or only with one that is marked (`marked`),
   * and without it there is none yet. Only the owner and that device are sent any of it, and no one
   * once the device is removed.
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
   * `bot-changed`: what other people changed of what the bot goes by since the owner was last told,
   * said once, to the owner's devices alone. `runs` are those found in its files as runs ended, by
   * the `people` who started the runs, as who made them isn't known. With those alone, `people` and
   * `changes` are empty, and `since` and `at` are theirs. With `outside`, a line of its own, it all
   * changed while no run of the bot went, and nobody is known to have made it.
   */
  | ({ kind: "bot-changed"; botId: string; runs?: BotChangesSaid; outside?: true } & BotChangesSaid)
  /**
   * `run-stopped`: with a team, who stopped the turn `turnId`: the owner (`owner`), or the person
   * `name` was then. None is kept for a device nobody was given. Sent to that person's own
   * devices, it says so (`you`).
   */
  | {
      kind: "run-stopped";
      turnId: string;
      name?: string;
      owner?: true;
      you?: true;
    }
  /**
   * `main-started`: with a team, who started this main chat, which is somebody else's: the owner
   * (`owner`) or a person, by the `name` they had then; no name while the owner gave none. Sent to
   * that person's own devices, it says so (`you`).
   */
  | {
      kind: "main-started";
      name?: string;
      owner?: true;
      you?: true;
    }
  /**
   * `runs-on-changed`: the task's bot moved the bot `botId` (itself or another, named `bot` then,
   * one line) from what it ran on (`from`) to `to`, with its `set_bot_model` tool, in the one
   * `bot.update` the bot's settings send. `bot.runs-on.undo` naming `changeId` puts `from` back
   * while the bot still runs on `to` and no newer change of it stands; `undone` once it has.
   * `replacedBy` is the engine's own, as on `run-setting-changed`. `chats` is never sent: what each
   * chat of the bot had of its own that went back to the bot's with a change of agent, for Undo.
   */
  | {
      kind: "runs-on-changed";
      botId: string;
      changeId: string;
      bot: string;
      from: RunsOnLine;
      to: RunsOnLine;
      undone: boolean;
      replacedBy?: string;
      chats?: { taskId: string; model: string | null; effort: string | null }[];
    }
  /**
   * `subscription-checked`: the agent `agent`'s subscription was signed in while the task's bot
   * waited, on a page the bot opened or on one already open (`signed-in`, with `sign_in_agent`), or
   * the bot read its models again (`models`, with `refresh_models`), and the look after found it
   * signed in and listing `models` models, 0 when a sign-in's look read no list.
   * `subscription` is the part of its name after its plan's then (`ownPart`), one line: a named
   * one's name, or the agent's own's beside another ("Plus"); null for the agent's own alone.
   * Nothing to undo.
   */
  | {
      kind: "subscription-checked";
      check: "signed-in" | "models";
      agent: BotAgent;
      subscription: string | null;
      models: number;
    }
  /**
   * `subscription-added`: the task's bot added the named subscription `subscriptionId` of `agent`,
   * named `name` then (one line), with its `add_subscription` tool, in the one `subscription.add`
   * Settings sends, in a folder the engine made. `subscription.add.undo` naming `addId` removes it
   * while it is neither signed in nor used; `undone` once it has.
   */
  | {
      kind: "subscription-added";
      subscriptionId: string;
      addId: string;
      agent: BotAgent;
      name: string;
      undone: boolean;
    }
  /**
   * `bot-setting-changed`: one of the task's bot's own settings changed from its chat: its job
   * (`job`, its `SOUL.md`, with the new job as a line shows it, cut to `LINE_JOB_CHARS` characters,
   * `jobCut` when cut), its instructions (`instructions`, its `AGENTS.md`), or Ask before changes
   * turned on (`asking`). `bot.setting.undo` naming `changeId` puts back what was there while the
   * setting is as the change left it; `undone` once it has.
   */
  | ({
      kind: "bot-setting-changed";
      botId: string;
      changeId: string;
      setting: "job" | "instructions" | "asking";
      job?: string;
      jobCut?: boolean;
      undone: boolean;
    } & MadeInTurn)
  /**
   * `mac-view-only`: the task's bot changed itself to View only (`MacLevel`). `computer.level.undo`
   * naming `changeId` puts back what was there, while the level is as the change left it; `undone`
   * once it has.
   */
  | ({ kind: "mac-view-only"; botId: string; changeId: string; undone: boolean } & MadeInTurn)
  /**
   * `asking-turned-off`: the person turned the task's bot's Ask before changes off, on the card it
   * asked with (`AgentRequest.stopAsking`), from its next run. `by`: the owner, or a paired device
   * the owner hasn't marked as theirs, by its name `device` when it has one. Nothing to undo.
   */
  | { kind: "asking-turned-off"; botId: string; by: "owner" | "device"; device?: string }
  /**
   * `bot-moved`: the bot arrived here, in its main chat once, from the computer called `from` then,
   * where it keeps working. The rest is as it arrived: its `permissions`, or the name of its agent
   * (`decides`) where that decides by itself when it asks; whether it had `rules` or an Ask first
   * list, and how many of its `routines` were on. `notYet`: its agent by name, where its runs
   * didn't start because it can't ask before changes there yet, and `limited` where that computer
   * doesn't allow full access either. `others`: whoever is sent it can't change the bot.
   */
  | {
      kind: "bot-moved";
      botId: string;
      from?: string;
      permissions: BotPermissions;
      decides?: string;
      rules?: true;
      routines: number;
      notYet?: string;
      limited?: true;
      others?: true;
    }
  /**
   * `run-setting-changed`: the task's bot changed its own effort with `set_effort`, or turned its
   * own fast mode off with `set_fast_mode`, in the one `bot.update` the bot's settings send. It
   * keeps what was there (`from`) and what the change set (`to`). An effort's `from` is null where
   * none was set, and `fromShown` is the level the line names: `from`, or, with none set, the one
   * the effort menu showed then. `bot.run-setting.undo` naming `changeId` puts `from` back while no
   * newer change stands; `undone` once it has, and `fromShown` is then the level that applies from
   * the Undo, null where the model offers none. `replacedBy` is the engine's own: the command that
   * changed the setting after this change, which Undo never replaces.
   */
  | ({
      kind: "run-setting-changed";
      botId: string;
      changeId: string;
      setting: "effort";
      from: string | null;
      fromShown: string | null;
      to: string;
      undone: boolean;
      replacedBy?: string;
    } & MadeInTurn)
  | ({
      kind: "run-setting-changed";
      botId: string;
      changeId: string;
      setting: "fast";
      from: true;
      to: false;
      undone: boolean;
      replacedBy?: string;
    } & MadeInTurn)
  /**
   * `skill-left`: the engine left something in a place of the bot's skills as it was. `reason` is
   * `in-the-way` for something that is not the link the engine makes, at a name it makes one or at
   * another case or form of that name, and `place` for a place (`.claude/skills` or
   * `.agents/skills`) that could not be made, listed or written, with no `name`. `name` and `path`
   * (where in the bot's folder) are one line each, cut to `LINE_SKILL_CHARS` and twice that many
   * characters: shown, never followed.
   */
  | {
      kind: "skill-left";
      reason: "in-the-way" | "place";
      name: string | null;
      path: string;
    }
  /**
   * `skills-left`: `count` more things left as they were than one turn names
   * (`SKILL_LINES_A_TURN`); later turns name them.
   */
  | {
      kind: "skills-left";
      count: number;
    }
  /**
   * `agent-warning`: the program of the agent `agent` (one of `AGENTS`) warned, in `text`: its
   * words, one line, a path in them named only as one, cut to `LINE_WARNING_CHARS`; shown, never
   * followed. At most `WARNING_LINES_A_TURN` a turn. The sentence names the program by
   * `AGENT_NAMES`.
   */
  | {
      kind: "agent-warning";
      agent: BotAgent;
      text: string;
    }
  /** `agent-warnings`: `count` more warnings of `agent`'s program in a turn than it names, said at its end. */
  | {
      kind: "agent-warnings";
      agent: BotAgent;
      count: number;
    }
  /**
   * `tool-server-failed`: the bot's program said the tool server `name` did not start for the
   * bot's session, the engine's own or one of the person's; once a session. `name` is one line, a
   * path in it named only as one, cut to `LINE_TOOL_SERVER_CHARS`.
   */
  | {
      kind: "tool-server-failed";
      name: string;
    }
  /**
   * `tools-shadowed`: the program of the agent `agent` (Claude Code or Codex, the two that say
   * their tool servers' state) said the tool server under the engine's tool server's name is up,
   * and the engine never heard from that session: another server has the name, so the bot can't
   * use the engine's tools, and none of that session's calls is recorded as the engine's. Once an
   * agent session. The sentence is `toolsShadowedText`.
   */
  | {
      kind: "tools-shadowed";
      agent: "claude" | "codex";
    }
  /**
   * `folder-tools-off`: the bot asks before changes, and the connected tools its folder brings stay
   * off meanwhile. Once a task. The sentence is `folderToolsOffText`.
   */
  | { kind: "folder-tools-off" }
  /**
   * `folder-asks-each`: the bot asks before changes, and about every command, as its folder has
   * settings of Claude Code's. Once a task. The sentence is `folderAsksEachText`.
   */
  | { kind: "folder-asks-each" }
  /** The bot that couldn't use Google. No account, address or grant travels with this line. */
  | { kind: "google-access"; botId: string; botSequence: number }
  /**
   * `folder-settings-off`: the bot asks before changes and works without settings in its folder that
   * don't go with it, and without what `missing` names of the folder, and some or all of its
   * `skills`. A line from before `missing` has `helpers` alone: without helpers and commands. Once a
   * task, and again when something else is missing. The sentence is `folderSettingsOffText`.
   */
  | {
      kind: "folder-settings-off";
      helpers: boolean;
      missing?: readonly ("helpers" | "commands" | "tools" | "plugins")[];
      skills?: "some" | "all";
    }
  /**
   * `blocked`: the bot's rules refused one of its calls: `what` it would have done, in plain words,
   * and the `rule` that refused it, each one line cut to `LINE_BLOCKED_CHARS`. A row in the chat,
   * never a card and never a question. The sentence is `blockedText`.
   */
  | {
      kind: "blocked";
      what: string;
      rule: string;
    }
  /**
   * `brief-proposed`: the task's bot proposed a brief on a schedule (`propose_brief`): the `days`
   * it comes (0 Sunday to 6 Saturday, each once, in order), at `time` (HH:MM) in `timeZone`, and
   * `phone` when the bot chose whether the phone is told too. Nothing is scheduled by it: the
   * person turns it on from its card with the routine commands. `routineId` and `change` are the
   * task's brief routine and its last change when proposed, for a change to it; null for a new one.
   * `receipt`: what a press on its card wrote (a brief turned on, or the brief changed, to those
   * days at that time in that zone), set once by the write it came with (`brief.proposal.receipt`);
   * null, or absent on a line written before receipts, until then.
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
      receipt?: {
        did: "turned-on" | "changed";
        days: number[];
        time: string;
        timeZone: string;
      } | null;
    }
  /**
   * `bot-team-proposed`: the task's bot proposed a bot team (`propose_bot_team`): what `team` would
   * be, whole, each bot with its name as it was then. Nothing is made or changed by it: a person
   * reviews it on its card and saves it with `botTeam.create`, or `botTeam.update` for a change to
   * the team `teamId` as it was at `revision`, both null for a new one. `receipt`: the team that
   * save left, by the name it was saved under, set once in the save's own write
   * (`botTeam.proposal.receipt`); null until then.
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
   * `bot-proposed`: the task's bot suggested a new bot, `name` with the whole of its `job`: the
   * bot's words, data to show and never follow. Nothing is made by it: a person makes it in New bot,
   * with `bot.create` naming the suggestion. `receipt`: the bot made from it, by the name it was
   * given, set in that command's own write (`bot.proposal.receipt`); null until then. `createdAt` is
   * that bot's own: once it is deleted for good, another may have its id. `failed` while its folder
   * couldn't be made: the suggestion can be used as with no receipt.
   */
  | {
      kind: "bot-proposed";
      botId: string;
      proposalId: string;
      name: string;
      job: string;
      receipt: { botId: string; name: string; createdAt: number; failed?: true } | null;
    };

/** A bot team as a bot proposed it: words and bots, never a permission. */
export interface ProposedBotTeam {
  name: string;
  goal: string | null;
  example: string | null;
  leadBotId: string;
  members: { botId: string; name: string; role: string }[];
}

/** What a save from a proposal's card did, and the team it left. */
export interface BotTeamReceipt {
  did: "created" | "changed";
  teamId: string;
  name: string;
}

/**
 * What a bot ran on, or runs on, as a `runs-on-changed` line keeps it: the agent, the subscription
 * (its id, and the part of its name after its plan's, one line, as on a `subscription-checked` line;
 * null for the agent's own alone, or on another machine), the model (its id, and its
 * name as the list had it then, one line; both null for the agent's own choice) and the effort.
 */
export interface RunsOnLine {
  agent: BotAgent;
  subscriptionId: string;
  subscription: string | null;
  modelId: string | null;
  model: string | null;
  effort: string | null;
}

/** What a bot's own change to its routine did, as its `routine-changed` line says. */
export const ROUTINE_CHANGES = ["paused", "resumed", "schedule", "message", "removed"] as const;
export type RoutineChange = (typeof ROUTINE_CHANGES)[number];
/**
 * A routine's kind of schedule, as its line names a change of it: `once`, `every` so many minutes,
 * `days`, one time of day on set days of the week (as the Routines page writes one), or `cron`,
 * any other cron expression.
 */
export const ROUTINE_SCHEDULE_KINDS = ["once", "every", "days", "cron"] as const;
export type RoutineScheduleKind = (typeof ROUTINE_SCHEDULE_KINDS)[number];

/** The most characters of a skill's name a `skill-left` line shows; its path, twice that. */
export const LINE_SKILL_CHARS = 100;
/** At most this many `skill-left` lines a turn; one `skills-left` line counts the rest. */
export const SKILL_LINES_A_TURN = 5;
/** The most characters of a warning an `agent-warning` line shows. */
export const LINE_WARNING_CHARS = 300;
/** At most this many `agent-warning` lines a turn; one `agent-warnings` line counts the rest. */
export const WARNING_LINES_A_TURN = 1;
/** The most characters of a tool server's name a `tool-server-failed` line shows. */
export const LINE_TOOL_SERVER_CHARS = 100;
/** The most characters of what was blocked, and of the rule, a `blocked` line shows. */
export const LINE_BLOCKED_CHARS = 200;
/** A `blocked` line's sentence. */
export const blockedText = (what: string, rule: string): string =>
  `Blocked: ${what} — rule: ${rule}`;

/**
 * A file a task's agent made, changed or removed, with what happened to it last: what `task.files`
 * lists, newest change first. Its bytes are read with `task.files.file`.
 */
export interface TaskChangedFile {
  /** Its exact path in the bot's folder, its parts joined by `/`, as the read takes it; never shown. Its name alone when `outside`. */
  path: string;
  /** What is shown of `path`: each control or format character as U+FFFD, cut when long. */
  name: string;
  /** Outside the bot's folder, or reached through a link: only its name is given and its bytes are never read. */
  outside: boolean;
  change: "made" | "changed" | "removed";
  /** When, in milliseconds since the epoch, and in which turn. */
  at: number;
  turnId: string;
  /**
   * The machine that turn ran on (`Turn.worksOn`), where the file is; always `outside`, as nothing
   * here reads it. Not there for one changed on the engine's own computer, and from older engines.
   */
  worksOn?: string;
  /** Whether a plain file is at its path now, and then its size; never for one outside. */
  present: boolean;
  size: number | null;
}

/** A change as the record keeps it: by its path in the bot's folder, as `task.files` names it. */
export interface TaskChange {
  path: string;
  kind: TaskChangedFile["change"];
  outside?: true;
  /** False when it did not happen: only its file is named. */
  applied?: false;
  /**
   * On Windows, the check that its file is really in the bot's folder had no answer: which file was
   * at its path then, by its numbers on the disk, or `none`. `task.files` names it only once a check
   * finds that very file there. Not there when the check had an answer, nor from older engines.
   */
  unchecked?: string;
}

/** One entry of a folder in a bot's folder, as `bot.workspace` lists it. A link is never followed. */
export interface FolderEntry {
  /** What is shown of its name: each control or format character as U+FFFD, cut when long. */
  name: string;
  /** Its exact path in the bot's folder, as `bot.workspace` and `bot.workspace.file` take it; never shown. */
  path: string;
  kind: "file" | "folder" | "link" | "other";
  size: number;
  /** When it last changed, in milliseconds since the epoch. */
  changedAt: number;
  /**
   * One of the engine's own, which a person does not edit: `bot.json` and `CLAUDE.md`, and in
   * `.claude/skills` and `.agents/skills` each link the engine made to one of the bot's skills.
   */
  engine: boolean;
}

/**
 * A piece of a plain file in a bot's folder, as `task.files.file` and `bot.workspace.file` answer:
 * `bytes` in base64 from `offset`, or null for a file past the whole-file limit.
 */
export interface FolderFilePiece {
  /** Opaque identity of this write. Absent from older engines. */
  version?: string;
  name: string;
  type: string;
  size: number;
  changedAt: number;
  offset: number;
  bytes: string | null;
  done: boolean;
}

/** Why reading a file in a bot's folder was refused: plain words, no bot id or error code. */
export const FILE_NOT_ALLOWED = "The bot isn't allowed to read this file.";
export const FILE_CHANGED_DURING_READ = "The file changed while it was read. Try again.";
export const FILE_GONE = "This file is gone.";
export const FILE_UNREADABLE = "The bot can't read this file.";
/** Why `bot.reference.add` with `onlyNew` left the file that is there as it is; no screen says it. */
export const REFERENCE_THERE = "A file of that name is there already.";

export type TurnStatus = "queued" | "running" | "finished" | "stopped" | "failed";
/** A turn's `failureChoice` when a rule of its bot's that its agent can't be held to stopped it. */
export const RULES_CHOICE = "rules";
/** A turn's `failureChoice` when what is used up is its agent's own free models, not the agent. */
export const FREE_MODELS_CHOICE = "free-models";
/** A usage limit confirmed for one Claude Code model family alone. */
export const isModelLimitChoice = (
  choice: unknown,
): choice is "seven_day_opus" | "seven_day_sonnet" =>
  choice === "seven_day_opus" || choice === "seven_day_sonnet";
/** `not-found`: the bot's agent program is not on the engine's computer. */
/** `model-refused`: the agent's program would not run the turn's model, effort or speed. */
/**
 * `home-changed`: the folder of the subscription the turn was to run on has moved or changed since
 * it was added, so the program was not started (`homeChangedLine`).
 */
/**
 * `choice-needed`: the bot's agent needs a model the person chose for the subscription it runs on,
 * and the turn had none (`CHOICE_NEEDED_LINE`); its program was not started.
 */
/**
 * `auth-required`: the agent said the model choice the turn tried needs signing in to its
 * provider (`failureChoice`). It is about that choice alone: no subscription or agent is taken to be
 * signed out by it.
 */
/**
 * `machine-away`: the machine the turn ran on disconnected after it was given its input, so how it
 * ended there isn't known (`cutOffLine`). It never runs again by itself.
 */
export type FailureKind =
  | "busy"
  | "usage-limit"
  | "not-found"
  | "not-signed-in"
  | "process-ended"
  | "engine-restarted"
  | "model-refused"
  | "home-changed"
  | "auth-required"
  | "choice-needed"
  | "machine-away"
  | "other";

/**
 * Why a turn a restart found was not carried on, each a reason of its own: its bot's `model`, its
 * `account` (another subscription, or its subscription's sign-in folder changed) or its working
 * `folder` changed while the engine was off; its `time-limit` passed; or the engine `restarts`
 * restarted three times in five minutes with nothing answered between.
 */
export type RecoveryReason = "model" | "account" | "folder" | "time-limit" | "restarts";
export const RECOVERY_REASONS: readonly RecoveryReason[] = [
  "model",
  "account",
  "folder",
  "time-limit",
  "restarts",
];

/**
 * What a restart did to a turn that was at work when the engine stopped, kept on the turn:
 * - `resumed`: its input had never gone to its agent; it went again, and the agent took it;
 * - `not-resumed`: its input had never gone, but a limit (`reasons`) kept it from going again;
 * - `unknown`: its input went, or may have gone: what the agent did with it is not known;
 * - `waiting`: it was asking a question, which stays open for an answer.
 */
export type RecoveryOutcome = "resumed" | "not-resumed" | "unknown" | "waiting";
export const RECOVERY_OUTCOMES: readonly RecoveryOutcome[] = [
  "resumed",
  "not-resumed",
  "unknown",
  "waiting",
];

export interface TurnRecovery {
  /** The attempt it is about: 1 for the turn's first, one more for each a restart put back. */
  generation: number;
  outcome: RecoveryOutcome;
  /** When the engine decided it. */
  at: number;
  /** Why it was not carried on, in this order; none when nothing else kept it back. */
  reasons?: RecoveryReason[];
  /** An action of it had started and had no result when the engine stopped. */
  action?: true;
  /**
   * Where its work stood: the last action it started, by its `ordinal` among the turn's items, or
   * else the last of its replies, by the message's `ordinal` in the task. Not there for none.
   */
  boundary?: { item: number } | { message: number };
}

/**
 * A recovery summary read from anywhere (the record, an event, a frame): only its known shape, each
 * reason once and in the known order; undefined for anything else.
 */
export function recoveryOf(value: unknown): TurnRecovery | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const { generation, outcome, at, reasons, action, boundary } = value as Record<string, unknown>;
  if (!Number.isSafeInteger(generation) || (generation as number) < 1) return undefined;
  if (!RECOVERY_OUTCOMES.includes(outcome as RecoveryOutcome)) return undefined;
  if (typeof at !== "number" || !Number.isFinite(at)) return undefined;
  const given = Array.isArray(reasons) ? reasons : [];
  const kept = RECOVERY_REASONS.filter((reason) => given.includes(reason));
  const where = (() => {
    if (typeof boundary !== "object" || boundary === null) return undefined;
    const { item, message } = boundary as Record<string, unknown>;
    if (Number.isSafeInteger(item)) return { item: item as number };
    if (Number.isSafeInteger(message)) return { message: message as number };
    return undefined;
  })();
  return {
    generation: generation as number,
    outcome: outcome as RecoveryOutcome,
    at,
    ...(kept.length > 0 && { reasons: kept }),
    ...(action === true && { action: true as const }),
    ...(where !== undefined && { boundary: where }),
  };
}

/** Why the engine stopped a turn: `limit`, it ran for the engine's `turnLimitMinutes`. */
export type StopReason = "limit";

export interface Turn {
  id: string;
  taskId: string;
  /** The message that started it. */
  messageId: string;
  status: TurnStatus;
  /** On finished turns and their turn.ended events, only when requested with briefOutcomes. */
  noBrief?: true;
  canSteer: boolean;
  stopRequested: boolean;
  createdAt: number;
  startedAt: number | null;
  endedAt: number | null;
  failureKind: FailureKind | null;
  failureMessage: string | null;
  /**
   * For `model-refused` or `busy`, the program's own words beside `failureMessage`, which is the line a person
   * reads: one line, a path in them named only as one, cut to `FAILURE_TEXT_MAX_CHARS`. Not there
   * when it gave none. For `other` or `process-ended` it is there only when `failureMessage` is such a line, which says
   * what to do instead of sending the same again: a conversation too long to go on, rules of the
   * bot's to change, a model to change (`google`), or to check first what the bot did. An app that doesn't read it there shows that line under its Details.
   */
  failureDetail?: string;
  /**
   * For `auth-required`, the model choice the agent said needs signing in, as the turn named it
   * (an agent's own model id, which may name its provider). For `model-refused`, the model the turn
   * asked for, when it named one. For `other`, `RULES_CHOICE` when a rule of the bot's its agent
   * can't be held to stopped it: what to change is the bot's rules. For `usage-limit`,
   * `FREE_MODELS_CHOICE` for the agent's own free models, or the weekly window for a single
   * Claude Code model family (`isModelLimitChoice`). Not there for any
   * other failure.
   */
  failureChoice?: string;
  /** When a usage limit resets, in milliseconds since the epoch. */
  resetsAt: number | null;
  /**
   * The subscription it ran on, kept from when it began, whatever the bot runs on since; on
   * `turn.began` and `turn.ended` too. Not there for a turn that never began, or one an engine
   * from before kept: which one it ran on is not known.
   */
  subscriptionId?: string;
  /**
   * The model its latest attempt asked the agent's program for, as the bot or task chose it; on
   * `turn.began` too. Not there when it asked for none (the program's own default), or never began.
   */
  model?: string;
  /**
   * What the program reported for this run, independently of the requested model. An id with a
   * slash only as the list of its subscription had it, on the computer it ran on (`runReport`).
   */
  ranModel?: string;
  ranEffort?: string;
  /**
   * Set when the engine stopped it, not a person: kept from its stop being asked for, and on its
   * end when it ended stopped. Null for a person's stop and every other end.
   */
  stopReason: StopReason | null;
  /**
   * What a restart did to it, when one found it at work (`TurnRecovery`); not there otherwise, nor
   * on a turn an engine from before this field stopped at a restart.
   */
  recovery?: TurnRecovery;
  /**
   * Whether the message that started it was given to the agent's program: false until then, and
   * for a turn that ended without it. A person's message whose turn ended with it false can be
   * removed with `message.delete`; with it true it cannot.
   */
  handed: boolean;
  /**
   * What a person's Stop of this turn did to each bot's run that this turn's `message_bot` calls
   * started, in the order they were started; only those a Stop reached. Not there when none.
   */
  handoffs?: HandoffOutcome[];
  /**
   * For a turn that stopped on a usage limit, the retry a person asked for: `at`, when it is
   * queued; `scheduled` until then, `queued` once its own turn is (`retryTurnId`, whose own status
   * says how it went), `cancelled` with `why`. Not there for a turn with none. One that sends the
   * message again as a new one (`message.at-reset`) is `queued`, with no `retryTurnId`, once sent.
   */
  retry?: TurnRetry;
  /** On a retry's own turn: the failed turn it tries again. Its message is that turn's. */
  retryOf?: string;
  /**
   * The machine bots work on it was sent for, by its session's id: it runs there or nowhere, and
   * waits, queued, until it can. Not there for a turn sent for the engine's own computer.
   */
  worksOn?: string;
  /**
   * On a waiting turn that asks the person where to go: what its message was sent for, which it
   * can't run on any more. It stays, its files with it, until the person sends it with what its bot
   * runs on now (`queued.send-with`) or takes it away, or what it was meant for can run it again.
   */
  meantFor?: MeantFor;
  /**
   * On a waiting or running turn: one word for all it runs on, its computer, subscription, model,
   * effort and speed. Not the running turn's, a waiting message can't be told to it
   * (`queued.send-now`). Not there on a turn an earlier version queued or began.
   */
  runsOn?: string;
  /**
   * On a running turn: whether its agent was asked to run fast, whatever its bot or task was changed
   * to since. False too where that was asked for and the model can't. Not there on a turn an earlier
   * version began.
   */
  fast?: boolean;
  /**
   * Its run took steps this page leaves out, as it was read with `steps: false`. Only in such a page
   * of `task.history`, and never on a turn that took none.
   */
  stepsLeftOut?: true;
}

/**
 * What a waiting message was sent for: its agent's subscription, with the name the person had given
 * it (null for the agent's own), and the machine, not there for this engine's computer.
 */
export interface MeantFor {
  agent: string;
  subscriptionId: string;
  name: string | null;
  worksOn?: string;
}

/**
 * Why a retry was cancelled before its turn began: a new message in its task, a Stop, its bot
 * moved to another subscription, cancelled by a person, a later turn in its task, its bot unable to
 * run on its subscription then, its turn, task or bot gone, another folder confirmed in its
 * subscription's place, or the engine not running when its time came (`message.at-reset`).
 */
export type RetryWhy =
  | "message"
  | "stop"
  | "moved"
  | "cancelled"
  | "not-latest"
  | "not-runnable"
  | "gone"
  | "folder"
  | "missed";

export interface TurnRetry {
  at: number;
  subscriptionId: string;
  state: "scheduled" | "queued" | "cancelled";
  why?: RetryWhy;
  /**
   * With `not-runnable`, when it was its bot's weekly limit that refused the message at its time:
   * that limit, and when new work can start. An app from before shows the `why` alone.
   */
  week?: Pick<WeekLimitRefused, "tokens" | "resetsAt">;
  retryTurnId?: string;
  /**
   * On a message sent again (`message.at-reset`), when it went, only where that was later than `at`:
   * the computer was asleep, or the engine not running, at its time. An app from before ignores it.
   */
  triedAt?: number;
}

/**
 * What a person's Stop of a turn did to the first turn of a task its `message_bot` call started,
 * as the engine's record keeps it: `pending` asked to stop and not ended yet; `cancelled` before
 * it started; `finished` it had already ended; `refused` it ran on to its end; `uncertain` not
 * known: its first turn was not in the record at the Stop (nothing was sent to it), or it was asked
 * to stop and then ended failed, or went with its task or bot before it ended; `stopped` it ended
 * stopped. Only `stopped` is a confirmed stop.
 */
export type HandoffStop =
  | "pending"
  | "cancelled"
  | "finished"
  | "refused"
  | "uncertain"
  | "stopped";

export interface HandoffOutcome {
  /** The task the call started. */
  taskId: string;
  /** The bot it went to. */
  botId: string;
  stop: HandoffStop;
}

/** How the run a `message_bot` call's message started ended (`WorkItem.targetEnd`). */
export type TargetEnd = "replied" | "failed" | "stopped" | "no-reply";

/** A work item's started task and turn ids are at most this long; a client drops a longer one. */
export const MAX_STARTED_TASK_ID_CHARS = 128;

/** `WorkItem.asked` is at most this long: what `message_bot` takes as a message. */
export const MAX_ASKED_CHARS = 20_000;
/** `WorkItem.askedBot` is at most this long: what `message_bot` takes as a bot. */
export const MAX_ASKED_BOT_CHARS = 256;

/**
 * An engine call's tool name, as `WorkItem.engineTool` gives it: the engine's own name for one of
 * its tools. A client drops one that is not: an app from before digits were taken drops the T3 Code
 * tools' names, and shows their calls as ordinary actions.
 */
export const ENGINE_TOOL_NAME = /^[a-z][a-z0-9_]{0,63}$/;
/**
 * `WorkItem.engineTitle` is at most this long: the engine cuts a longer one, and a client drops it.
 * The app shortens a title for a row on its own.
 */
export const MAX_ENGINE_TITLE_CHARS = 500;

export interface WorkItem {
  id: string;
  turnId: string;
  taskId: string;
  kind: string;
  /** running, completed, failed, or interrupted when its turn ended first. */
  status: string;
  title: string;
  detail: unknown;
  /**
   * The call as the agent's program gave it, its secrets hidden: only in `task.item`'s answer,
   * and only when the program gave one that fits in `ITEM_INPUT_MAX_BYTES`. A file change has none.
   */
  input?: unknown;
  ordinal: number;
  /** On a call of `message_bot` or `start_task` that started a task: that task's id. */
  startedTaskId?: string;
  /**
   * And that task's first turn, the one the call's message started, when the record bound it:
   * none for a task started before it kept one (schema 37), or from an engine before this field.
   */
  startedTurnId?: string;
  /** The message_bot handoff survives the removal of its destination. */
  messagedBotId?: string;
  targetState?: "open" | "archived" | "gone";
  /**
   * How the message's own run, that task's first turn, ended: `failed`, `stopped`, `replied` when a
   * call that waited was given its reply, or `no-reply` when it finished with no words and no file.
   * None while it runs, for a reply no call was given (one that comes back is a message of its own,
   * `fromTask`), for one that was only a file, once the task is deleted, or from an engine before it
   * said so.
   * A client that doesn't know a word leaves it out.
   */
  targetEnd?: TargetEnd;
  /**
   * On a call of the engine's `message_bot`: what it asked, word for word. Once it started a task,
   * the message that task was given; before that, or when it was refused, the message the call
   * named. At most `MAX_ASKED_CHARS`; a client drops a longer one.
   */
  asked?: string;
  /** With `asked`, on such a call that started no task: the bot as the call named it. */
  askedBot?: string;
  /**
   * With `asked`: the files the call sends with it, in order. Once it started a task, the files of
   * that task's first message, each with its id in the task `startedTaskId`; before that, when it
   * was refused, or once that task is gone, their names as the call gave them. None for no files.
   */
  askedFiles?: AskedFile[];
  /**
   * On a call of the engine's `message_bot`: the engine refused it, so no bot was given the message.
   * A failed call without it may have reached the bot, or is from an engine before it said so.
   */
  refused?: true;
  /**
   * With `refused`, when it was for the files the message carries: why, and the file it was for, when
   * it was for one. `detail` says it to the bot that called; the app says it to the person from this.
   * One it doesn't know is shown by `detail`.
   */
  refusedFiles?: FilesRefused;
  /**
   * When the engine recorded the item's first event, running, by its own clock; none on an item
   * first reported already done, or from an engine before it kept one.
   */
  startedAt?: number;
  /** When the engine recorded the item no longer running; none while it runs, or from before. */
  endedAt?: number;
  /**
   * A file change's files as its last event carried them: while it runs, those it is changing;
   * once done, what it did. None on any other item, or one kept before the engine kept them.
   */
  changes?: TaskChange[];
  /**
   * On a call the engine's own tool handler took: that tool's name, such as `read_task`. Given only
   * where the engine proved the call is this item; never on another server's tool of the same name,
   * nor on an imported item, nor from an engine before it kept them (schema 52). An update that
   * leaves it out leaves it as it was.
   */
  engineTool?: string;
  /**
   * On a call of a connected service's tool, or of what a service offers: which one, and what of it
   * (`serviceOfCall`). None on any other item, on one whose program doesn't say where the service's
   * name ends, or from an engine before it said so.
   */
  service?: ServiceCall;
  /**
   * On a command: what it is known to do, read from all of it as its request's title is. `changes`:
   * what it deletes, moves or writes over, `unclear` where which files or their folder isn't known.
   * `reads`: for one that only reads, its program and file. `said`: the bot's own words for it, given
   * only where all it reads is known to be in the bot's folder. Worked out as the item is sent, so one
   * from before the engine said so has it too. None where nothing is known. An app from before it shows
   * the command.
   */
  does?: { changes?: string; unclear?: true; reads?: string; said?: string };
  /**
   * With `engineTool`, once the call did what it was asked: the title of the record it acted on, as
   * the record had it at the call (a task's name, a page's, a file's, a check-in's, a made bot's).
   * For a saved Gmail draft, who it is to: the first address and how many others. None on a failed
   * call, or a tool without such a record, with three exceptions: a sign-in and an install name their
   * agent from the start, a list of T3 Code's threads with no project names T3 Code from the start,
   * and a failed draft that Gmail may have saved all the same keeps who it is to.
   */
  engineTitle?: string;
  /**
   * With `engineTool`: the call found what it was to make already there and made nothing, as
   * `remember` does for an item the file already holds. Nothing of it is the call's to undo.
   */
  existed?: true;
  /**
   * On a failed `save_gmail_draft`, with a team, to everyone but the person whose account it is:
   * Gmail may have saved the draft all the same. It is in the place of `engineTitle`, which says who
   * the draft is to and goes to its person alone.
   */
  mayBeSaved?: true;
  /**
   * On an item that completed: the files the person gave the bot that it read, where its agent's
   * program said it read them and each was still what they gave. None where the program said nothing
   * of it, on an item kept before the engine kept them, or for a bot on another machine.
   */
  filesRead?: ReferenceRead[];
  /**
   * On a call of `send_to_t3_thread` or `start_t3_thread`: the engine's own record of it, so its card is
   * drawn the same after a reload. An app that doesn't know it shows the call as an ordinary action.
   */
  t3Call?: T3Call;
}

/**
 * How a message to T3 Code, or a thread started there, ended: `unknown` until T3 Code answered,
 * and for good when it never did; `answered` when T3 Code took the message as the answer to what
 * it was waiting on there.
 */
export type T3CallOutcome = "unknown" | "sent" | "queued" | "answered" | "refused" | "failed";

/**
 * What T3 Code last said of the thread a call went to: `waiting` is for the person's answer there.
 * The engine asks while it is `working` or `waiting`. `expired` is the engine's own: it stopped
 * asking after a day and never heard an end.
 */
export type T3Watch = "working" | "waiting" | "finished" | "failed" | "stopped" | "expired";

/** A bot's message to a T3 Code thread, or a thread it started there, as the engine kept it. */
export interface T3Call {
  tool: "send" | "start";
  /** The thread: none for a start T3 Code never answered. */
  threadId?: string;
  /** What the thread was called at the send; none for a start. */
  title?: string;
  /** The project, as T3 Code names it, or as the bot named it for a start. */
  project: string;
  /** The engine's computer, as the engine called it at the call. */
  computer?: string;
  /** What the bot sent, word for word: at most `MAX_ASKED_CHARS`. */
  sent: string;
  outcome: T3CallOutcome;
  /** T3 Code's run for the message, when it said which. */
  runId?: string;
  /** Why it was refused or failed: T3 Code's own words without file paths, or the engine's. */
  reason?: string;
  /**
   * What the engine last heard of the thread since. Absent for a call that got nowhere, once the
   * engine asks no more though no day has passed, and from an engine before it asked.
   */
  watch?: T3Watch;
}

/**
 * A file the person gave the bot (`BotReferences.files`), as it was when it was read: by its name
 * and when it was given, so one given since under that name is told apart.
 */
export interface ReferenceRead {
  name: string;
  addedAt: number;
}

/**
 * What `bot.references.check` answers of each file asked about that the person gave and hasn't
 * taken back: when they gave it, and how it stands now. `here`: as they gave it. `gone`: no file of
 * that name is there. `changed`: what is there isn't what they gave. `unread`: it can't be read, so
 * the engine can't tell.
 */
export interface ReferenceNow {
  name: string;
  addedAt: number;
  now: "here" | "gone" | "changed" | "unread";
}

/**
 * What a bot may do on the Mac its engine runs on: `control`, look at it, click and type, or `view`,
 * only look (`bots/mac-level.ts`). It is apart from the yes it has to use that Mac.
 */
export type MacLevel = "control" | "view";

/**
 * Why a bot couldn't start using its engine's Mac, as the engine found it there. With Clawtrate's app:
 * `absent`, `old`, `copies` or `outside` Applications, or `unopened` when it never answered. `unknown`:
 * the look itself failed, which says nothing of why.
 */
export type MacBlock =
  | "locked"
  | "display"
  | "absent"
  | "old"
  | "copies"
  | "outside"
  | "unopened"
  | "unknown";

/**
 * The option of a card for this Mac (`computer: "consent"`) that lasts for its run alone, beside
 * `allow_once`, which lasts for the task. An app from before it offers only the options it knows.
 */
export const ALLOW_RUN = "allow_run";

/**
 * The option that has a Mac that isn't ready looked at once more (`macBlocked`). It is no yes, so it
 * has no yes's id: an app from before it then shows the engine's own labels, never "Allow".
 */
export const CHECK_AGAIN = "check_again";

/**
 * What an approval asks to do, as its agent's call showed it: a command and its text, a change and
 * its files, a tool and its name, or more access.
 */
export interface RequestAction {
  computer?: "consent" | "accessibility" | "recording";
  /** With `consent`: the bot may only look (`MacLevel`), and a yes covers looking alone. */
  macLevel?: "view";
  /** A bot that may only look asks for control: `given` once the level went up with a yes to it. */
  macControl?: "asked" | "given";
  /**
   * The Mac couldn't be used yet, for this reason, and the call waits. `CHECK_AGAIN` looks once
   * more and grants nothing. Its kind is `access`.
   */
  macBlocked?: MacBlock;
  /** An email a bot asks to send from a connected account (`send_gmail`). Its kind is `access`. */
  mail?: MailSend;
  /** A draft a bot asks to save in Gmail (`save_gmail_draft`). Its kind is `access`. */
  draft?: DraftSave;
  /**
   * With `draft`: the bot's access to save drafts on that account ended while this waited, which
   * closed it unanswered. This request saved nothing. An older engine never says so.
   */
  accessEnded?: true;
  /** Only this consent card also asks to install the app on the engine's Mac. */
  installClawtrate?: true;
  /** An answer alone does not establish that access was granted. */
  macAccess?: "checking" | "granted";
  /** A saved grant remains in effect. Only the installation needs approval. */
  reinstallFor?: string;
  kind: "command" | "file_change" | "tool" | "access";
  command?: string;
  paths?: string[];
  tool?: string;
  /** The server when the agent supplies it separately from the tool. */
  server?: string;
  /** Why it asks, when it gave a reason: the agent's own words (`botReason`), or the engine's. */
  reason?: string;
  /** `reason` is the agent's own words. An engine from before it doesn't say whose they are. */
  botReason?: true;
  /**
   * A command that starts in the bot's folder: that folder where the command names it, else ".".
   * Left out where it starts elsewhere, where neither its title nor its paths need it, or by an
   * engine from before it.
   */
  folder?: string;
  /**
   * The one file a tool reads, or with `search` the one folder or file it searches: its name, and
   * the folder it really is in, links followed ("~/Documents"). `asGiven` when the path the call gave
   * is that place's own. Left out where that can't be told, and by an engine from before it. In the
   * list (`ShellAsking`) the name and the folder are cut in the middle, with no `asGiven`.
   */
  place?: { name: string; folder: string; search?: true; asGiven?: true };
  /** Read never carries exact. Only an app that echoes this scope can grant it. */
  readScope?: ReadScope | "once";
  externalDisk?: true;
  readFolders?: readonly string[];
  /** It can be answered with "Always allow": its command, its one file or its tool is exact. */
  exact?: true;
  /** Allowed, it closes the person's connected accounts, which the bot could use, for its chat. */
  closesAccounts?: true;
}

/**
 * What became of an email a bot asked to send, as the engine recorded it: `waiting` for the person,
 * `sending` once approved, then `sent` only when Gmail answered with the sent message, `not-sent`
 * when Gmail refused it, or `unconfirmed` when Gmail's answer never came or could not be read, which
 * is never tried again. Before it went: `voided` when its account was renamed or a newer one
 * replaced it, `declined` by the person, `refused` when the bot's permission to send no longer
 * holds, or `not-sent` when someone stopped it.
 */
export type MailState =
  | "waiting"
  | "sending"
  | "sent"
  | "not-sent"
  | "unconfirmed"
  | "voided"
  | "declined"
  | "refused";

/** One email exactly as it would go: an approval sends this one alone, named by its digest. */
export interface MailSend {
  /** The connected account it goes from. */
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  /** Its plain text, whole. */
  body: string;
  /**
   * The files that go with it, each the engine's own copy, which `task.file` reads by its id while
   * the email waits or is on its way, and once it was sent or may have been (`unconfirmed`). When
   * it ends in any other way the copies are gone, and the names and sizes stay. None on an email
   * with no files. An app that doesn't say it understands `mailFiles` (`connection.understands`)
   * is sent such an email as one that doesn't read emails is.
   */
  files?: (AskedFile &
    Pick<TaskFile, "id" | "size" | "type"> & {
      /** The SHA-256 of its bytes, in hex: another email with a file of the same name is another. */
      hash: string;
    })[];
  /** The SHA-256 of the whole message as it would go, in hex. An approval names it. */
  digest: string;
  state: MailState;
  /** With `sent`: when Gmail said it was sent, by the engine's clock. */
  sentAt?: number;
  /** With `refused`: its account needs to sign in again. An older engine never says so. */
  signInEnded?: true;
}

/**
 * One draft exactly as it would be saved: every field the tool takes, and nothing else. A connection
 * is sent it as an email is (`mail`), and only when its app says it shows one too (`drafts` in
 * `connection.understands`); any other is sent the request without it.
 */
export interface DraftSave {
  /** The connected account it is saved on, as the engine has its address. */
  from: string;
  to: string[];
  cc: string[];
  subject: string;
  /** Its plain text, whole. */
  body: string;
}

export interface AgentRequest {
  id: string;
  turnId: string;
  taskId: string;
  kind: "question" | "approval";
  prompt: string;
  /** `description`: what the bot's program says of a question's choice. */
  options: { id: string; label: string; description?: string }[];
  /** open, answered, skipped, or closed when its turn ended first (an approval; a question stays open). */
  status: string;
  /**
   * `{ optionId }` or `{ text }`. Several options chosen together are `{ text, optionIds }`, the text
   * being their labels. An approval's carries `always: true` when the person answered
   * "Always allow", with `on`, the machine's id, for one given in a turn on a machine bots work on,
   * and `standing: true` when the engine answered it from such an answer before,
   * without asking: no card shows for that one.
   */
  answer: unknown;
  createdAt: number;
  /** None where the agent's call showed no such thing, and on a request kept before the engine kept it. */
  action?: RequestAction;
  /** When the person answered it. None before that, and on one answered before the engine kept it. */
  answeredAt?: number;
  /** An approval open when the engine restarted, which the restart closed. */
  closedByRestart?: true;
  /**
   * The work item an approval is for (`WorkItem.id` in the same turn), when its agent named it:
   * Codex's command or file change, Claude Code's tool call. None on any other request.
   */
  itemId?: string;
  /**
   * The whole of the text an approval's prompt shows only the first words of, exactly as the call
   * gives it, up to `CARD_TEXT_MAX_CHARS`; `textCut` when the call's is longer. None when the
   * prompt shows it all, and on a request kept before the engine kept it.
   */
  text?: string;
  textCut?: true;
  /** Only a connection that holds `owner` may allow it; any that may answer it may decline. */
  ownerOnly?: true;
  /**
   * While it was open, the person's connected accounts were closed for its chat: a yes to it closes
   * none (`closesAccounts` is gone), and the card that asked for one of them is closed.
   */
  accountsClosed?: true;
  /**
   * On the engine's card for a computer to add: where `ssh` goes for it. Never sent as this field:
   * the owner's own devices have it as the last line of `prompt`, and no other connection is sent it.
   */
  address?: string;
  /** It was asked because the bot asks about this tool before each use (`ShellBot.askFirst`). */
  ruleAsked?: true;
  /**
   * A question whose answer the agent's program says is a secret, such as a key: an app keeps what
   * is typed for it nowhere. An older engine never says so, and an app from before it ignores it.
   */
  secret?: true;
  /**
   * A question whose agent's program takes one of `options` alone: an answer in words is refused,
   * and an app offers no field for one. None where the program takes words, where nobody knows, and
   * from an older engine or computer.
   */
  optionsOnly?: true;
  /**
   * A question that takes several of `options`: answered with `{ optionIds }`, or like any other. An
   * older engine or computer never says so, and an app from before it takes one answer.
   */
  several?: true;
  /**
   * What became of the answer to a `secret` question, whose words the record never has: `sending`
   * until its bot's program was handed it (`given`). `unsure` when the engine can't tell, and
   * `not-given` when the program never got it: open again if the engine ended first, else closed.
   * None before an answer, on any other question, and on one answered before the engine kept it.
   */
  delivery?: "sending" | "given" | "unsure" | "not-given";
  /** An approval nobody answered before its run ended, so what it asked for never ran. */
  unanswered?: true;
  /**
   * With a team, on the card of an email to everyone but the person whose account it is, once it no
   * longer waits: what became of the email, and nothing else of it. `not-sent` for every way it
   * didn't go. Never kept: it is read from the email's own state as the card is sent.
   */
  mailState?: Extract<MailState, "sending" | "sent" | "not-sent" | "unconfirmed">;
  /**
   * Only the original owner may allow it, by their credential or on a device they marked as theirs;
   * any that may answer it may decline. The engine's cards for T3 Code (#49). An app that doesn't
   * say it shows them (`t3Code` in `connection.understands`) is offered no yes, and none is taken
   * from it. With a team also an open card about a connected account, for everyone but its person.
   */
  byOwner?: true;
  /** The words to show if an answer arrives before a fresh copy of a hidden account card. */
  settledPrompt?: string;
  /** On the engine's card for a message to T3 Code: whether a yes sends it or starts a thread with it. */
  t3Code?: "send" | "start";
  /**
   * The engine's own card of a bot that asks to turn its Ask before changes off: `asked`, or
   * `changed` once a change to that setting made anywhere else closed it. Its `stop_asking` option
   * turns it off, for a connection that may send `bot.update`; `decline` keeps it on. An app from
   * before it draws a question with those two options.
   */
  stopAsking?: "asked" | "changed";
  /**
   * The files a yes would send, by name and size, as they were when it asked: one that changed
   * since isn't sent. An app that doesn't say it understands `files` (`connection.understands`)
   * finds them in `prompt`, or is offered no yes when they don't fit there.
   */
  files?: AskedFile[];
  /**
   * On the engine's card for a message to another bot: what goes with it besides its text and
   * `files`, as it was when it asked. A yes sends nothing of the chat that isn't said here. Its
   * `prompt` says it too, for an app from before this. None on any other card.
   */
  toBot?: { chat?: ChatGoing };
  /** A routine awaiting approval. One task is this request's own chat. */
  routineTarget?: "one-task" | "new-task";
  /** With a team: who answered it. None for a device nobody was given, or the engine's own answer. */
  answeredBy?: PersonShown;
  /**
   * With a team, on an open one, and without one on an open email or card only the owner may allow
   * (`byOwner`): whether the engine takes an answer to it, or a yes, from this connection, and
   * whether it takes a no or a skip. As it was when this was sent. `team`: with a team, so it may
   * wait for someone else; without it, it waits for the one person, on each of their devices.
   */
  you?: { answer: boolean; decline: boolean; team?: true };
  /**
   * On an open question, when words typed as the answer here would end what its bot may do with
   * this person's connected accounts in this chat, for good. Choosing one of its options doesn't.
   */
  endsAccountsOf?: PersonShown;
  /**
   * With `you.answer` false: who can answer it now, the owner first. None on an email or a
   * card for the owner alone, on a device that is nobody's: that may be the person who can. On a
   * card of real work from Slack or Discord, only the person who sent it, and empty once their link
   * no longer lets it work.
   */
  canAnswer?: PersonShown[];
}

/** Someone of a team as a connection is told of them. */
export interface PersonShown {
  /** None for the original owner until they gave one. */
  name?: string;
  /** The original owner. */
  owner?: true;
  /** The person this connection's device belongs to. */
  you?: true;
  /** Nobody known: a message came from a device nobody marked. It says nothing else then. */
  unknown?: true;
}

/** An emoji on a message and who gave it, in the order they did (`Message.reactedBy`). */
export interface MessageReactions {
  emoji: string;
  by: PersonShown[];
}

/** Someone in `people.list`: the original owner has no `id`, and no name until they gave one. */
export interface PersonListed {
  id?: string;
  name?: string;
  /** The original owner, whose role never changes. */
  owner?: true;
  role: "owner" | "manager" | "member";
  /** The person who asks. */
  you?: true;
  /** The person who asks may add a device for them: the owner's own is a code that names nobody. */
  addsDevice?: true;
  /** Their devices here, by when each joined: the owner's are those they marked. */
  devices: { id: string; name: string }[];
}

/** An open code for a person: another device of someone here, or someone new. */
export interface InviteListed {
  codeId: string;
  expiresAt: number;
  /** Who it is for: someone new is in `people` by this id once they joined. */
  personId: string;
  /** For someone new alone. */
  name?: string;
  role?: PersonListed["role"];
  /** Made by the person who asks. */
  mine?: true;
}

/** What `people.list` answers. */
export interface PeopleList {
  /** The original owner first, then the others in the order they joined. */
  people: PersonListed[];
  /** A Manager is given those they made alone. */
  invites: InviteListed[];
  /** What the one who asks may do: whom they may invite, and whether they change the people here. */
  may: { invites: readonly PersonListed["role"][]; change: boolean };
  /** To the original owner: how many devices from before anyone joined aren't marked as theirs. */
  unmarked?: number;
}

/** Why a message to another bot didn't go, when it was for the files it carries. */
export interface FilesRefused {
  /**
   * `changed`: not the file it was when the person was asked. `given-changed`: the bot's copy isn't
   * the file the person gave any more. `not-there`: no such file in the bot's folder. `not-its-own`:
   * not a file of that folder, nor one the person gave it in this chat. `bad-name`, `named-twice`,
   * `too-big`: that file. `too-many` and `too-big-together`: all of them. `to-elsewhere`,
   * `from-elsewhere`: the other bot, or this one, works on another computer. `no-folder`: they
   * can't be put in the other bot's folder. `own-asks`: this bot's program asks the person itself.
   */
  why:
    | "changed"
    | "given-changed"
    | "not-there"
    | "not-its-own"
    | "bad-name"
    | "named-twice"
    | "too-big"
    | "too-many"
    | "too-big-together"
    | "to-elsewhere"
    | "from-elsewhere"
    | "no-folder"
    | "own-asks";
  /** The file's name as it is, hidden characters included; cut to `MAX_FILE_NAME_BYTES` characters. */
  name?: string;
}

/** A file a bot sends another bot with a message, as a card lists it. */
export interface AskedFile {
  name: string;
  size?: number;
  /** Once it was sent: the file in the other bot's task, which `task.file` reads. */
  id?: string;
  type?: string;
}

/**
 * Every agent kind this engine knows: the ones a released build offers, then those it is built
 * for and offers only where a check or a development build turns them on (`offerUnreleased`). A
 * kind known and not offered has its own install line and sign-in command, so no other program's
 * can stand in for it, and is otherwise refused (`NOT_OFFERED_LINE`): nothing lists, makes or runs
 * it.
 */
export const KNOWN_AGENTS = [
  "codex",
  "claude",
  "opencode",
  "kiro",
  "copilot",
  "pi",
  "antigravity",
] as const;
/** An agent kind this engine knows, offered or not. */
export type KnownAgent = (typeof KNOWN_AGENTS)[number];
/** An agent a bot can run on: one this engine knows. Whether it is offered is `isOffered`'s. */
export type BotAgent = KnownAgent;

/**
 * The agent kinds an app reads when it names none as it connects (`connection.understands` with
 * `agents`): every app released before it. Such an app is sent nothing of any other kind.
 */
export const KINDS_READ_UNNAMED: readonly KnownAgent[] = ["codex", "claude"];

/** The agents a released build offers. Adding a kind here offers it everywhere. */
const RELEASED: readonly BotAgent[] = ["codex", "claude", "opencode", "kiro", "pi", "antigravity"];

/** The agents offered now, in `KNOWN_AGENTS`' order; changed only by `offerUnreleased`. */
const offered: BotAgent[] = [...RELEASED];

/**
 * The agents this engine offers: the only ones it lists, gives a default subscription, makes a
 * bot, a subscription, an install or a sign-in for, and runs. Read when it is needed: an engine
 * reads it as it starts.
 */
export const AGENTS: readonly BotAgent[] = offered;

/**
 * Offers every known agent in this process (`true`), or only the released ones again (`false`).
 * For the checks and a development build alone: a released build never calls it. Called before
 * an engine starts, which reads the offered agents then.
 */
export function offerUnreleased(on: boolean): void {
  offered.splice(0, offered.length, ...(on ? KNOWN_AGENTS : RELEASED));
}

/** Whether `value` names an agent this engine offers. */
export const isOffered = (value: unknown): value is BotAgent =>
  typeof value === "string" && (offered as readonly string[]).includes(value);

/**
 * Whether `value` names an agent the engine that sent `shell` offers: one it lists in `offered`
 * that this build knows; from an engine that lists none, one a released build offers.
 */
export const offeredBy =
  (shell: Pick<Shell, "offered">) =>
  (value: unknown): value is BotAgent =>
    shell.offered === undefined
      ? (RELEASED as readonly unknown[]).includes(value)
      : isKnown(value) && shell.offered.includes(value);

/** Whether `value` names an agent kind this engine knows, offered or not. */
export const isKnown = (value: unknown): value is KnownAgent =>
  typeof value === "string" && (KNOWN_AGENTS as readonly string[]).includes(value);

/** Why a request naming a known agent this engine does not offer yet is refused. */
export const NOT_OFFERED_LINE = "This version of Clawtrate can't run that agent.";

/**
 * What a person saw a bot would run on, sent as one choice: `reviewed` in `bot.create` and in the
 * `bot.update` that moves a bot, and each source's value in `import.start`'s `agent` map. The engine
 * makes or moves the bot on exactly this, or refuses and says what changed (`bots/reviewed.ts`).
 */
export interface ReviewedStart {
  /** The computer, by its engine's id. */
  engine: string;
  agent: BotAgent;
  subscription: string;
  /**
   * The whole id. Null for the agent's own pick where it needs none chosen, and for one that does
   * (`CHOICE_REQUIRED`) only while its list named none.
   */
  model: string | null;
  effort: string | null;
  permissions: "full" | "ask";
  /** The model's `note`, as shown. */
  note?: string;
  /** The person typed the id: the list didn't have it. */
  unlisted?: true;
}

/** Ends each refusal of a choice that is gone or changed: an app then offers to look again. */
export const REVIEW_AGAIN = "Look again before you choose.";

/** Why no new bot is made on OpenCode by its name alone: its own pick can be a free model. */
export const NOT_REVIEWED = `Nobody was shown the model this bot would start on. ${REVIEW_AGAIN}`;

/** Why a bot already here as its import started isn't made anew: it was removed since. */
export const REMOVED_SINCE = `The bot that was here was removed since. ${REVIEW_AGAIN}`;

// What a client goes by, so it takes the engine's own: with it, what was asked for is gone already.
/** Why a change to a bot the engine never had, or no longer keeps, is refused. */
export const NO_SUCH_BOT = "That bot does not exist.";
/** The same of one that was removed, which the engine still keeps. */
export const BOT_REMOVED = "That bot is removed.";
/** Why Undo of an import finds nothing of a chat it added. */
export const NO_SUCH_TASK = "That task does not exist.";
/** Why a change to a device that is no longer let in is refused. */
export const NO_SUCH_DEVICE = "No such device.";

/** Why Undo of an import leaves a chat it added: something was written in it since. */
export const CHAT_WRITTEN_IN = "That chat has new messages since it was brought over.";

/** Why Undo of an import leaves a chat it added: the person changed it, or put a file in it. */
export const CHAT_CHANGED = "That chat changed after it was brought over.";

/**
 * Whether a kind's turns need a model the person chose: one the bot keeps for the subscription it
 * runs on, or the task's own. The agent's own default is never taken for one. Without it, nothing
 * is sent (`CHOICE_NEEDED_LINE`).
 */
export const CHOICE_REQUIRED: Readonly<Record<KnownAgent, boolean>> = {
  codex: false,
  claude: false,
  opencode: true,
  kiro: true,
  copilot: true,
  pi: true,
  antigravity: true,
};

/** Each known kind's own sign-in, as a person runs it on the engine's computer. */
export const SIGN_IN_COMMANDS: Readonly<Record<KnownAgent, string>> = {
  claude: "claude auth login",
  codex: "codex login",
  opencode: "opencode auth login",
  kiro: "kiro-cli login",
  copilot: "copilot login",
  // pi signs in to each provider of models apart: `/login` in its own screen chooses one.
  pi: "pi",
  antigravity: "agy login",
};

/** Why a message to a bot whose agent needs a chosen model, and has none, is not sent. */
export const CHOICE_NEEDED_LINE = "Choose a model for this bot first.";
/**
 * Why a message to a bot is not sent when its first word is a slash command, for each agent whose
 * program runs a command of its own from a message's start, where one could turn its asking off.
 */
export const SLASH_COMMAND_LINES: Readonly<Partial<Record<KnownAgent, string>>> = {
  copilot: "Copilot bots don't take slash commands. Start your message with a word.",
  antigravity: "Antigravity bots don't take slash commands. Start your message with a word.",
};
export { AGENT_NAMES };

/**
 * A `tools-shadowed` line's sentence: `bot` can't use the engine's tools, as the program `program`
 * (by `AGENT_NAMES`) has another tool server under their server's name, and what to change.
 */
export const toolsShadowedText = (bot: string, program: string): string =>
  `${bot} can't use Clawtrate's tools. Rename the other tool server called “clawtrate” in ${program}.`;

/** A `folder-tools-off` line's sentence, of the task's bot. */
export const folderToolsOffText = (bot: string): string =>
  `${bot}'s folder brings connected tools of its own. They stay off while ${bot} asks first.`;

/** A `folder-asks-each` line's sentence, of the task's bot. */
export const folderAsksEachText = (bot: string): string =>
  `${bot} asks about every command, because its folder has Claude Code settings of its own.`;

/** A `folder-settings-off` line's sentence, of the task's bot. */
export function folderSettingsOffText(
  bot: string,
  {
    helpers,
    missing = helpers ? ["helpers", "commands"] : [],
    skills,
  }: Extract<TaskLine, { kind: "folder-settings-off" }>,
): string {
  const parts: string[] = missing.map((part) => (part === "tools" ? "connected tools" : part));
  const some = skills === "some" && parts.length === 0 ? "some of " : "";
  if (skills) parts.push(skills === "all" || some ? "skills" : "some of its skills");
  const all = parts.join(", ").replace(/, (?=[^,]*$)/u, " and ");
  return (
    `${bot}'s folder has Claude Code settings that don't go with Ask before changes. ${bot} works ` +
    `without them${all && `, and without ${some}the folder's ${all}`}.`
  );
}

/** `full`: the bot never asks. `ask`: it asks before acting. */
export const PERMISSIONS = ["full", "ask"] as const;
export type BotPermissions = (typeof PERMISSIONS)[number];
/**
 * The other bots a bot takes no new task from: `all`, or their ids. Absent, everyone may message
 * it. A person sets it with `bot.update`; `closedTo: []` opens the bot to everyone again.
 */
export type BotClosedTo = "all" | readonly string[];
/** The most runs a day a bot's limit can be set to. */
export const RUNS_A_DAY_MAX = 1000;
/**
 * `bot.update`'s `edit`: what a person added to and took off a bot's lists, put on each list as it
 * is when the command commits. Adding what is there, or removing what is gone, changes nothing.
 * `writeOnly` is one setting, given whole, null to take it away. A bot closed to `all` stays so.
 */
export interface BotEdit {
  rules?: { add?: string[]; remove?: string[]; writeOnly?: string[] | null };
  /** Only to an engine whose welcome says `askFirst`: one from before it refuses the edit. */
  askFirst?: { add?: string[]; remove?: string[] };
  closedTo?: { add?: string[]; remove?: string[] };
  allowed?: { remove: NamedAllowed[] };
}
/** A bot's `closedTo` names at most this many bots. */
export const CLOSED_TO_MAX_BOTS = 64;
/**
 * Whether what works on the computer `machine` may start a task of a bot that works on `worksOn`:
 * from home (no `machine`) on any, from another computer only there. The one rule for a bot's own
 * message, a person's from its task (`task.handTo`), and the bots an app's "@" lists in that task.
 */
export const reachesComputer = (
  machine: string | null | undefined,
  worksOn: string | null | undefined,
): boolean => machine == null || machine === worksOn;

export const PICTURE_FILES = ["picture.png", "picture.jpg", "picture.webp"] as const;
export type PictureFile = (typeof PICTURE_FILES)[number];
/** What the app draws a picture from when the bot has no picture file. */
export interface PictureDescription {
  creature: string;
  colour: string;
}
export type BotPicture = PictureFile | PictureDescription;

export type BotErrorCode =
  | "invalid"
  | "not-found"
  | "exists"
  | "changed"
  | "too-large"
  | "disk-full"
  | "unavailable";
export type BotStatus = "creating" | "ready" | "failed" | "removed";

/**
 * Why the last work on a bot's folder or `bot.json` failed: the file work's own code, `missing`
 * when its folder was gone, or `interrupted` when the engine stopped before a create made
 * the folder.
 */
export type BotFailure = BotErrorCode | "missing" | "interrupted";

/** That the disk of the engine's computer is full, said of a chat (`chat`) or of anything else. */
export const fullDiskLine = (chat: boolean): string =>
  chat ? "The computer that keeps this chat is full." : "The computer your bots live on is full.";
/** After `fullDiskLine`, where nothing was kept. */
export const ROOM_THEN_AGAIN = "Make some room there, then try again.";
/** Why a request the engine itself failed at was not done. An engine from before says "failed". */
export const FAULT_LINE = "Clawtrate couldn't do this. Try again.";
/** The same where the engine can't tell whether it was done. */
export const FAULT_UNKNOWN = "It isn't known whether this was done. Check before you try again.";
/** Why an engine that is about to stop did none of a request. */
export const ENGINE_CLOSING = "The engine is closing.";
/** Why a bot was not made: its folder could not be. Its name is free for the next try. */
export const botNotMadeLine = (failure: unknown): string =>
  [
    failure === "disk-full" ? `${fullDiskLine(false)} Make some room there.` : "",
    "Its folder couldn't be made. Try again.",
  ]
    .filter(Boolean)
    .join(" ");

/** The line under a bot's name is at most this many characters, as a person sees them. */
export const BOT_LABEL_MAX_CHARS = 40;
/** Why `bot.rename` with `was` is refused: the bot's name is no longer the one the field opened on. */
export const BOT_NAME_CHANGED = "That bot was renamed since its name was read.";
/**
 * Why Undo of a bot's change to its own settings didn't finish, when pressing it again may: said
 * after "Undo didn't go through:", with the kind `undo-unfinished`.
 */
export const SETTING_UNDO_UNFINISHED = "the change couldn't be saved. Try again.";
/** Why `bot.update` with `labelWas` is refused: the label is no longer the one the field opened on. */
export const BOT_LABEL_CHANGED = "That bot's label changed since it was read.";
/** Why `bot.update` with `effortWas` is refused: the effort is no longer the one the menu showed. */
export const BOT_EFFORT_CHANGED = "That bot's effort changed since it was read.";
/** Why `bot.update` with `madeAt` is refused: the bot with that id now was made at another time. */
export const BOT_REPLACED = "That bot was replaced since it was read.";
/** Why `computer.input` that would land in Clawtrate is refused. The device keeps control. */
export const MAC_OWN_WINDOW = "Clawtrate can't be used through the screen. Use it on this device.";

/** The largest of the bot's own files that is read or written. */
export const BOT_FILE_MAX_BYTES = 1024 * 1024;
/** The longest `AGENTS.md` a new bot starts with, given or copied: as long as any file of its own. */
export const INSTRUCTIONS_MAX_BYTES = BOT_FILE_MAX_BYTES;
/** The longest `SOUL.md` a new bot starts with, given or copied: as long as its `AGENTS.md`. */
export const SOUL_MAX_BYTES = INSTRUCTIONS_MAX_BYTES;
/**
 * The most one `bot.create` carries in its picture, job, instructions and soul together, counted
 * as they go on the wire: the picture's base64, and the texts as JSON writes them. The largest
 * picture fits with room for a job and some instructions, and a command this lets through fits a
 * frame.
 */
export const BOT_CREATE_CONTENT_MAX_BYTES = 3 * 1024 * 1024;
/** Why a `bot.create` is refused past `BOT_CREATE_CONTENT_MAX_BYTES`. */
export const BOT_CONTENT_TOO_LARGE =
  "The picture, job, instructions and soul are too large together.";

// A control character other than a tab or a line break, which has no place in an instructions file
// and would be six bytes on the wire: the largest text taken then fits a frame.
// eslint-disable-next-line no-control-regex
const NOT_IN_INSTRUCTIONS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;
/** Whether `text` holds a control character other than a tab or a line break. */
export const hasForbiddenControlCharacter = (text: string): boolean =>
  NOT_IN_INSTRUCTIONS.test(text);
/** Why a bot's instructions or soul holding such a character is refused. */
export const INSTRUCTIONS_CONTROL_REFUSED =
  "A bot's instructions cannot hold a control character other than a tab or a line break.";
export const SOUL_CONTROL_REFUSED =
  "A bot's soul cannot hold a control character other than a tab or a line break.";

/** `path` as it is shown (`fromHome`). */
export function missingFolderWords(name: string, path: string) {
  const title = `${name}'s folder is missing.`;
  const reason = `Put it back at ${path}, or remove ${name}.`;
  return { title, reason };
}

/** Where a memory is kept: the person's profile, the bot's own files, or one task's notes. */
export type MemoryScope = "personal" | "bot" | "task";

/**
 * Where a reference a person gave a bot came from (#3857): a file of theirs, by its name, or text
 * they pasted.
 */
export type ReferenceOrigin = { kind: "file"; name: string } | { kind: "passage" };

/**
 * Who saved a memory item: the person, a bot in one of its turns, or nobody recorded ("earlier").
 * `from` names a Knowledge reference. `importedFile` names a local file the person picked
 * for its notes without giving the bot the file.
 */
export type MemorySource =
  | { by: "person"; from?: ReferenceOrigin; importedFile?: string }
  | { by: "bot"; botId: string; taskId: string; turnId: string | null }
  | { by: "earlier" };

/**
 * What `bot.memory.remove` answers (#6390): the item as its file held it, and `undo`, with which
 * `bot.memory.put-back` puts exactly that back.
 */
export interface MemoryCut {
  undo: string;
  text: string;
}

/** One memory item, as `bot.memory` lists it. */
export interface MemoryEntry {
  /** The bot teams this note is shared with. */
  sharedWith?: string[];
  /** The same while it stays the same item with the same text: what `bot.memory.item` names. */
  id: string;
  /** This item in this version of its file: what `bot.memory.source` and `.edit` name with `id`. */
  revision?: string;
  scope: MemoryScope;
  /** The task whose notes hold it, for scope `task`. */
  taskId?: string;
  /** With a team, in the notes of a chat that isn't theirs who asks: they can't change it. */
  cantChange?: true;
  /** The size limit cuts it, or leaves it out, when the bot's next turn starts (#5363). */
  leftOut?: true;
  /** `bot.memory.remove` refuses it: it is too large to come back with Undo (#6390). */
  tooLarge?: true;
  /** Its file: `USER.md` of the profile, or a path in the bot's folder. */
  file: string;
  text: string;
  source: MemorySource;
  /** When it was last saved, or, from "earlier", when its file last changed. */
  updatedAt: number;
  /**
   * The app it was brought over from, on an item "earlier" that came with an import (#6692):
   * `updatedAt` is then when it was brought over. Who wrote it there, and when, isn't known.
   */
  broughtFrom?: "openclaw" | "hermes";
  /**
   * The item's own for as long as it lives, whatever it reads, and never another's (#6687): what an
   * edit and a removal hold it to. Missing only on one the engine hasn't taken in yet.
   */
  entryId?: string;
}

/**
 * What `bot.memory.remembered` answers (#6687): the item one call of `remember` saved, as it is now,
 * `changed` when it reads otherwise than when it was saved; `gone` once it was removed; `unknown`
 * where the engine can't tell which it is, as for a call from before it kept that.
 */
export type RememberedEntry =
  | { state: "here"; entry: MemoryEntry; changed?: true }
  | { state: "gone" | "unknown" };

/**
 * One labelled piece of the text a bot's session opens with: the pieces, in order, are that text.
 * `instructions` is its `AGENTS.md`, for a program that doesn't load it itself; `job` its
 * `SOUL.md`; `memory` one memory file, `cut` when the size limit left its rest out; `left-out` the
 * line that says what was; `frame` Clawtrate's words around the memory; `situation` where the bot
 * is, with the engine's rules.
 */
export interface ContextPart {
  kind: "instructions" | "job" | "frame" | "memory" | "team-notes" | "left-out" | "situation";
  text: string;
  scope?: MemoryScope;
  /** A memory part's file: `USER.md` of the profile, or a path in the bot's folder. */
  file?: string;
  cut?: boolean;
  /** Its size in bytes when `text` was shortened to fit the answer; the bot gets all of it. */
  fullSize?: number;
}

/** What `task.context` answers: what a bot gets when its next turn starts in the task. */
export interface TurnContext {
  taskId: string;
  /** The text its session opens with, in parts. */
  parts: ContextPart[];
  /** The note ahead of the turn's message, with the date and time as it was read. */
  note: string;
  /** The files in its folder its agent program loads itself, not in `parts`, with their bytes. */
  loads: { name: string; size: number }[];
  /** The skills the program said it loads at the bot's last turn; null before it said. */
  skills: { name: string; source: "bot" | "agent" }[] | null;
  /** For a task with no name yet: the text standing where its name goes, in `parts` and `note`. */
  placeholder?: string;
}

/**
 * What `bot.references` answers (#3857): what a bot has of the references a person gave it.
 * Each file the person gave and hasn't taken back, with `missing` once it is gone from its
 * `references/`, can't be read, or isn't what they gave; its memory items saved from a reference;
 * and its own skills made from one, each from what is there now.
 */
export interface BotReferences {
  files: { name: string; size: number; addedAt: number; missing?: true; imported?: true }[];
  memory: {
    id: string;
    /** As listed with it (`MemoryEntry`): Remove takes this very item, and no other. */
    revision?: string;
    entryId?: string;
    scope: MemoryScope;
    taskId?: string;
    cantChange?: true;
    text: string;
    from: ReferenceOrigin;
    updatedAt: number;
  }[];
  steps: {
    name: string;
    description: string;
    from: ReferenceOrigin;
    addedAt: number;
    hash?: string;
    made?: string;
  }[];
}

/** A memory file `bot.memory` could not read, beside the items of those it could. */
export interface MemoryUnread {
  scope: MemoryScope;
  /** The task whose notes it holds, for scope `task`. */
  taskId?: string;
  file: string;
  /** Why, as a sentence: "The file is too large." */
  reason: string;
}

/** What `bot.memory.change` answers: one item a bot's `replace_memory` replaced in place. */
export interface MemoryChange {
  scope: MemoryScope;
  /** The task whose notes hold it, for scope `task`. */
  taskId?: string;
  /** Its file: `USER.md` of the profile, or a path in the bot's folder. */
  file: string;
  /** What it was, with who saved that and when. */
  was: { text: string; source: MemorySource; updatedAt: number };
  /** What the bot replaced it with, in its turn (`source`), and when. */
  text: string;
  source: MemorySource;
  at: number;
  /**
   * Where the bot's change stands: `done` while the very item it wrote is there, `undone`, `changed`
   * by a newer edit since, or `gone`. The item is followed by who saved it and when, so one removed
   * and saved again with the same words is `gone`, and one edited away and back is `changed`.
   */
  state: "done" | "undone" | "changed" | "gone";
  /**
   * What the item reads now: `text` while it holds it, `was.text` once undone, another text when it
   * was changed since, null when it is gone.
   */
  current: string | null;
  /**
   * Whether the next turn of the task it was replaced in is given `current`, as the turn builds its
   * start text: false when the size limit leaves it out, or the bot no longer uses the profile.
   */
  reaches: boolean;
  /**
   * For a change that kept the item's words: what it changed in how the file holds the item, its
   * link addresses, its other marks, or both. Left out for a change of words.
   */
  differs?: "link" | "formatting" | "both";
}

/** What `bot.update` takes into a bot's `askFirst` now, by its program and where it works. */
export interface CanAsk {
  /**
   * Those of the welcome's `askFirst.tools` that can't, by name; absent when they all can. A bot
   * isn't given some where it works, and a program that can't be held to any has them all here.
   */
  without?: string[];
  /**
   * Whether its connected tools can, such as those `ShellBot.tools` names, and with them `shell`
   * and `web`, which its agent's program asks about too. "needs-update": once that program is
   * updated where it works. "needs-update-there": once Clawtrate is, there.
   */
  connected: boolean | "needs-update" | "needs-update-there";
  /**
   * Where its connected tools can, but `shell` and `web` can't until Clawtrate is updated on the
   * computer it works on. Absent: they go with `connected`.
   */
  shellAndWeb?: "needs-update-there";
}

/** What the shell carries of a bot. */
export interface ShellBot {
  /** Creation sequence, zero for bots predating account history. */
  botSequence?: number;
  /**
   * Where the bot's folder should be on the engine's machine, only while it is missing, as a person
   * is shown it: in short from their own folder (`~`, `%USERPROFILE%`). Never a path to open.
   */
  missingFolder?: string;
  canUseMac?: boolean;
  /** Beside `canUseMac`, from an engine that keeps it: what the bot may do on that Mac. */
  macLevel?: MacLevel;
  /** Whether the person's profile goes into its turns; absent from an engine before it. */
  usesProfile?: boolean;
  id: string;
  name: string;
  /** The line under its name, kept beside the name in `bot.json`; null when it has none. */
  label: string | null;
  picture: BotPicture | null;
  agent: BotAgent;
  /** With a team, to a Member: the engine takes no message of theirs for this bot. */
  cantChat?: true;
  /** Beside `cantChat`: why, where the bot runs for nobody yet, and whom to ask. */
  cantChatWhy?: string;
  /**
   * With a team, to the owner and Managers: no Member can use this bot, and an update of its agent's
   * program where the bot works is all that is missing. None where that wouldn't open it.
   */
  membersCantChat?: "needs-update";
  /** With a team, to a Member: they can't start a new main chat. An ordinary new chat they can. */
  cantStartMain?: true;
  /**
   * Of the rule that only bots on some models can use a Google account, for a viewer that manages
   * bots, in the engine's words. `choice`: why it can't be given a model or a subscription marked
   * `noGoogle`, which it can't as it may have seen an account or its access to one is on; `agents`,
   * the same of each agent none of whose models it can have. `access`, for the owner alone: why
   * its access can't be turned on, on the model it has now. With a team, only the person whose
   * accounts these are is told why; anyone else, that it can't. Absent where neither holds, and
   * from an older engine.
   */
  google?: { choice?: string; agents?: Partial<Record<BotAgent, string>>; access?: string };
  /** Null is the agent's own default. */
  model: string | null;
  /**
   * The subscription `model` was chosen under, kept with it; not there when none is kept (no model,
   * or one chosen before this was kept). A choice is the bot's on this subscription only: moved to
   * another, an agent that needs one chosen (`CHOICE_REQUIRED`) asks again.
   */
  modelSubscription?: string;
  effort: string | null;
  /** Its turns run in the agent's faster, costlier mode only when true. */
  fast: boolean;
  permissions: BotPermissions;
  /**
   * What it works without while it asks before changes, as a sentence for its settings; there only
   * where its agent's program leaves something out for that.
   */
  asksWithout?: string;
  /** The other bots it takes no new task from; there only when set (see `BotClosedTo`). */
  closedTo?: BotClosedTo;
  /**
   * How many runs it may have in a day, 1 to `RUNS_A_DAY_MAX`, as a person set it with
   * `bot.update` or the bot did when asked (`limitLowered`); null for no limit. Absent from an
   * engine that has none to set. `bot.runs` says how many it has had.
   */
  runsADay?: number | null;
  /**
   * How many tokens it may use in a week, as a person set it with `bot.update` or the bot did when
   * asked (`weekLowered`); null for no limit.
   * Absent from an engine that has none to set. Past a one-week limit's `until` it holds nothing,
   * and `bot.week` answers null. `bot.week` says how many it has used.
   */
  weekLimit?: WeekLimit | null;
  /**
   * When the last run that counts in its use ended: what `bot.week` answers is newer from then on.
   * Absent before any did, and from an engine before it.
   */
  usedAt?: number;
  /**
   * What the engine stops it from doing, as a person set it with `bot.update` (`rules: null`
   * clears them); there only when set. Its own agent can't change them.
   */
  rules?: BotRules;
  /**
   * With `rules`: whether its agent's program holds each one now (`RULES_ENFORCED`, and what a
   * session of it last said of its tool servers). A turn of a bot with a rule it can't hold does
   * not run.
   */
  ruleStatus?: RuleStatuses;
  /**
   * The tools it asks about before each use, as a person set them with `bot.update` (null for
   * none); there only when it has any. They never let it do more than its other settings.
   */
  askFirst?: string[];
  /**
   * With `askFirst`: how well asking before each of them holds now, by the measure of `ruleStatus`,
   * and "unknown" while its program hasn't been looked at or the computer it works on isn't
   * connected. What its rules turn off isn't in it. Absent from an older engine.
   */
  askStatus?: AskStatuses;
  /** What can go on that list now, to a connection with `manage`; absent from an older engine. */
  canAsk?: CanAsk;
  /**
   * What it does without asking, each as a person answered "Always allow" for it; there only when
   * it has any. `bot.update` with `allowed` only takes some away. Never sent to a Member.
   */
  allowed?: AllowedAction[];
  /** Kept apart so an older app never handles a file read as a generic tool. */
  allowedReads?: (ReadScope & { on?: string; at: number | null })[];
  /**
   * With `allowed`: when each was allowed, in the same order; null where the record can't say. Beside
   * them, not in them, as an app sends an action back whole to take it away.
   */
  allowedAt?: (number | null)[];
  /**
   * With `allowed`, while any was given on a machine bots work on: that machine's id, in the same
   * order, null for one given on the engine's own computer. Each counts only where it was given. An
   * app sends it back as the action's `on`, null too, to take that one away. Only to a connection
   * with `manage`, as `worksOn` is.
   */
  allowedOn?: (string | null)[];
  /**
   * The agent programs (`claude`) told "always" themselves for this bot, by an app from
   * before the engine kept the list. They may still go by it; `allowed` doesn't say what. Absent
   * for none, and from an older engine.
   */
  keptAlways?: string[];
  /**
   * The tools a session of its agent's program last said it has, by the program's names (`Bash`,
   * `mcp__mail__send`, `mcp__<server>` for a tool server), sorted; only names `deny` takes and a
   * rule can hold. There only once a session of its agent now said them.
   */
  tools?: string[];
  /** The subscription it runs on; its agent's default (whose id is the agent) unless one is named. */
  subscription: string;
  /** When it was made, from its `bot.json`: a bot made again under the same id has another. */
  createdAt: number;
  status: BotStatus;
  /** Null once a piece of work succeeds. */
  failure: BotFailure | null;
  /** Who gave the bot its name by its last rename: a person, or the bot itself; null before one. */
  nameBy: "person" | "bot" | null;
  /** The name before the last rename, while `bot.rename.undo` can put it back. */
  previousName: string | null;
  /** The command id of the last rename: what `bot.rename.undo` names. */
  renameId: string | null;
  /** Goes up each time the list `bot.commands` answers changes: a client then reads it again. */
  commandsRev: number;
  /**
   * Goes up each time the bot's picture changes, its file replaced by one of the same name
   * included: a client then reads `bot.picture` again. 1 for a bot made with a picture, 0 without;
   * never down, and never a count an earlier bot of the same id had.
   */
  pictureRev: number;
  /**
   * Goes up each time the bot's job or instructions change, by the bot from its chat, by a person
   * who saves them or by an Undo: a client then reads them again. There once it has gone up.
   */
  instructionsRev?: number;
  /**
   * Another number once the bot's memory, its skills or the files a person gave it changed, by anyone:
   * a client with a page of them open reads it again. Kept in memory alone: absent until one changes
   * after the engine starts, and from an older engine.
   */
  filesRev?: number;
  /**
   * How many of its tasks, archived ones too, have a model or an effort of their own (`effort`: one
   * of them an effort alone); present only when at least one. A move to another agent puts them all
   * back to the bot's. An engine from before it leaves them, and says none.
   */
  ownModels?: { chats: number; effort?: true };
  /** How many archived tasks this bot has; present only when at least one. */
  archivedTasks?: number;
  /**
   * Its archived tasks whose own yes to the engine's Mac still stands (`ShellTask.mayUseMac`), to a
   * connection that may change Mac access (`computer.set`) alone; present only when at least one.
   * `computer.task.end` ends each, archived as it is. An app from before it ignores it.
   */
  settledMac?: { id: string; title: string; createdAt: number }[];
  /**
   * The machine bots work on it works on, by its session's id (`Shell.machines`), to a connection
   * with `manage` alone; not there for one that works on the engine's own computer.
   */
  worksOn?: string;
  /**
   * There only for a bot back from a machine with no subscription chosen here: it starts nothing
   * until a `bot.update` or `bot.relocate` names one.
   */
  needsSubscription?: true;
  /** There only for a bot whose move here from a machine hasn't ended, beside `needsSubscription`. */
  arriving?: true;
}

/**
 * Something the bot's agent runs when a message starts with "/" and its name, in the program's
 * own words: data to show, never instructions. The name is one word; each text is one line.
 */
export interface BotCommand {
  name: string;
  /** A skill is one the program says is a skill; every other entry is a command. */
  kind: "command" | "skill";
  description?: string;
  /** What the program says it takes after its name. */
  hint?: string;
  /**
   * `bot` for a skill whose file is in the bot's own folder, which `bot.skill` reads; `agent` for
   * the program's own (its home, a plugin, anything else) and for a command.
   */
  source: "bot" | "agent";
}

/** What `bot.commands` answers: the last list its agent reported, and when; null before any. */
export interface BotCommands {
  commands: BotCommand[];
  /** When the list last changed: a report of the same list again leaves it as it was. */
  at: number | null;
}

/** One file or report for one bot. A name alone never identifies a shared skill. */
export interface InventorySkill {
  id: string;
  botId: string;
  name: string;
  description: string | null;
  place: "skills" | ".claude/skills" | ".agents/skills" | null;
  source: "reported" | "local" | "both" | "unreadable" | "conflict";
  /** In the last report, absent from it, or unknown without enough evidence to match. */
  reported: boolean | null;
  /** Metadata token only. An edit still needs the text hash from `bot.file`. */
  fileVersion: string | null;
  editable: boolean;
}

export interface InventoryBot {
  botId: string;
  /** When the kept report changed. Null before any report for this setup. */
  reportedAt: number | null;
  scan: "complete" | "partial" | "missing" | "unavailable";
  machine:
    | { kind: "home" }
    | { kind: "hidden" }
    | { kind: "worker"; id: string; connected: boolean };
}

/** One page of `skills.inventory`. Bot summaries and skills share the page limit. */
export interface SkillInventory {
  engineId: string;
  sequence: number;
  revision: string;
  offset: number;
  next: string | null;
  /** Even after the last page, some evidence is missing. */
  partial: boolean;
  bots: InventoryBot[];
  skills: InventorySkill[];
}

/** What the shell carries beside a bot: how many check-ins it has on, and when the next one is. */
export interface BotCheckIns {
  checkIns: number;
  nextCheckInAt: number | null;
}

/** How far an import has come. */
export interface ImportProgress {
  bots: { done: number; total: number };
  chats: { done: number; total: number };
  /** The number of messages in a chat is not known until it has been read through. */
  messages: { done: number };
}

/** What the shell carries of the running import. */
export type ShellImport = ImportProgress & { id: string; product: "openclaw" | "hermes" };
/** One window of a limit, as the agent's program gave it. */
export interface LimitWindow {
  /** Stable for the window, such as the five-hour or the weekly one. */
  id: string;
  usedPercent?: number;
  /** An ISO 8601 time. */
  resetsAt?: string;
  windowMinutes?: number;
  /** What the program calls it, for a window of one model. */
  name?: string;
  /**
   * Engine time in milliseconds of this window's last change, or of the program's last answer that
   * had it when the engine asked. Absent on older records.
   */
  recordedAt?: number;
  /** Only when a value was reported. Older apps read the same percentage from usedPercent. */
  reading?: { value: number; unit: "percent"; denominator?: number };
}

/** The windows of a whole plan, by the ids its program gives them; any other is a part's own. */
export const WHOLE_PLAN: readonly string[] = ["five_hour", "seven_day", "primary", "secondary"];

/** The latest limits a program reported for a subscription, and when they were seen. */
export interface SubscriptionLimits {
  windows: LimitWindow[];
  plan?: string;
  /**
   * The program gives no plan limits for this sign-in: an API key, or one that may not read the
   * limits its plan has.
   */
  none?: true;
  /** There were windows, and every one has reset since: `seenAt` is of a reading too old to go by. */
  ended?: true;
  seenAt: number;
}

/** The longest name a subscription takes, one line. */
export const SUBSCRIPTION_NAME_MAX_CHARS = 60;

/** Why `subscription.rename` with `was` is refused: its name is no longer the one the screen read. */
export const renamedMeanwhile = (name: string): string =>
  `It was renamed to ${name} in the meantime.`;

/**
 * A subscription's own sign-in, as its program's last finished look of it found it: a default
 * one's from its agent's looks, a named one's from looks on its own home, never another's. `state`
 * is `unchecked` until one of its own looks has finished, so nothing is taken from another;
 * `plan` only when its program reports one. `signingIn` and `lastSignIn` are of the sign-ins the
 * engine started for it alone.
 */
export interface SubscriptionSignIn {
  state: Exclude<AgentState, "looking">;
  plan?: string;
  /**
   * Its program is signed in and named no paid plan, and nothing here says otherwise: it never named
   * one for this subscription before, and no run on it ever finished. Not there where any of that
   * isn't known, as when the look failed or the program says nothing of plans.
   */
  namesNoPaidPlan?: true;
  /** As on an agent's row. */
  signedOutBecause?: "unreachable";
  signingIn: boolean;
  lastSignIn: SignInEnd | null;
  /** With `lastSignIn`, that sign-in's own mark, as its start gave it (#4119). */
  lastSignInId?: string | null;
  /** As on an agent's row (#6713). */
  signingInId?: string | null;
  /** As on an agent's row (#8994). */
  signInSlow?: true;
  /**
   * On a named one only: when the look that found `state` ended, by the engine's clock. Absent until
   * one of its own has finished; a default one's is on its agent's row. It moving alone sends no
   * shell, as there.
   */
  lookedAt?: number;
}

/**
 * What the shell carries of a subscription: an agent's program with a home of its own, or, with
 * `isDefault`, on its own default home; and its own sign-in (`SubscriptionSignIn`), which is not
 * there when the engine looks at no agents.
 */
export interface ShellSubscription extends Partial<SubscriptionSignIn> {
  /** The agent kind for a default one. */
  id: string;
  agent: BotAgent;
  name: string;
  /** None for a default one. */
  home?: string;
  isDefault: boolean;
  /**
   * Its home failed the last check, so nothing starts on it: cleared by a check that passes or by
   * `subscription.home.confirm`. Always false for a default one.
   */
  homeChanged: boolean;
  /**
   * On a named one whose folder the engine made, until a look finds it signed in or a session on it
   * reports limits. Absent once either has, and wherever the engine doesn't know.
   */
  neverSignedIn?: true;
  /**
   * On the one subscription of each agent that a new bot made naming none starts on: the one set
   * with `subscription.default.set`, or the agent's default while none is. Absent on the others.
   */
  startsHere?: true;
  /** Null until a session on it has reported them, and with a team always to a Member. */
  limits: SubscriptionLimits | null;
  /**
   * Set while a turn on it last stopped on a usage limit; `until` when that limit resets. `skips`
   * while a routine that comes due on it is skipped for that.
   */
  out: { until: number | null; skips?: true } | null;
  /**
   * A named one's own models, as an agent's row has them: those its program gave at the last look
   * that listed them, which a bot on it runs on ahead of its agent's; empty when it gave none,
   * which `modelsListed` false says. A default one's are its agent's, on that agent's row: here
   * they are empty, so the shell carries each list once.
   */
  models: ShellModel[];
  modelsListed: boolean;
  /** When that list was read; null while there is no list. */
  modelsAt: number | null;
  /** None of the models a bot on it can run on may be used with a Google account (`ShellBot.google`). */
  noGoogle?: true;
}

/**
 * An agent's program on the engine's computer, for its default subscription. `looking` until its
 * first look ends, and again while a look runs that a client asked for (a shell follow or
 * `agents.look`). The looks the engine makes for its own work (while a sign-in is under way, and
 * at the end of an install or a sign-in) never show `looking`: the row keeps its state, with
 * `installing` or `signingIn` true, and changes once, when the result differs. A shell frame goes
 * out only when something shown changes; `lookedAt` moving alone sends none. A look that does not
 * finish (cut by its deadline, or failed in a way that says nothing of the sign-in) keeps the state
 * the last finished look gave; with none, or with `not-found` once the program is there but could
 * not be looked at, or once an install of it ended well, the row is `unchecked`, and offers neither
 * an install nor a sign-in: `agents.look` is what a person asks next, and `checkFailed` says why it
 * did not finish.
 * `unknown`: the program is there and the look finished, but nothing it gave says whether it is
 * signed in. A listed sign-in method, a model list, an answer to a handshake or a model that runs
 * without one never counts as signed in; `not-found` says only that the program was not found.
 */
export type AgentState =
  | "looking"
  | "ready"
  /** Signed in, but this subscription needs a paid plan to run bots. */
  | "needs-plan"
  | "not-signed-in"
  | "not-found"
  | "unchecked"
  | "unknown";

/**
 * How the last sign-in the engine started ended: signed in, or not by its end (stopped, or
 * today's sign-in's time or program ended). An away sign-in also ends `code-refused` (a code was
 * written and its program ended without signing in), `expired` (the engine's limit ended it, or
 * the program said its code ran out) or `failed` (it ended any other way before signing in).
 */
export type SignInEnd = "finished" | "not-finished" | "code-refused" | "expired" | "failed";

/** Why `agent.ask` ended without an answer. Released clients still read the sentence. */
export const ASK_END_KINDS = [
  "stopped",
  "busy",
  "engine-busy",
  "closing",
  "timed-out",
  "timed-out-first-reply",
  "answer-too-long",
  "wrong-shape",
  "declined",
  "incomplete",
  "program-limit",
  "no-answer",
  "failed",
  "signed-out",
  "usage-limit",
  "model-not-offered",
  "effort-not-offered",
  "unsupported",
  "no-models",
  "no-subscription",
  "cannot-answer",
  "home-changed",
  "image-access",
  "image-setup",
  "image-limit",
  "image-empty",
  "question-too-long",
  "bad-request",
] as const;
export type AskEndKind = (typeof ASK_END_KINDS)[number];

/**
 * `agent.ask`'s answer: one question's reply from a subscription's agent, outside any bot or task.
 * Text, or, when a shape was asked for, the JSON value that fits it. Data for the app alone, never
 * an instruction to it. Asked only by an app that calls it: nothing of it goes to any other.
 */
export interface AgentAskAnswer {
  answer: unknown;
}

/** `agent.ask.stop`'s answer: this connection's question was stopped, or there was none. */
export interface AgentAskStop {
  result: "stopped" | "none";
}

/** `agent.ask.subscriptions`'s answer: the subscriptions whose agent can answer a question. */
export interface AgentAskSubscriptions {
  subscriptions: string[];
  /** By agent, shared by all of its subscriptions. Older engines give only the ids. */
  asks?: Record<
    string,
    {
      effort: true;
      images?: true;
      illustration?: true;
      long?: { firstReplyMs: number; totalMs: number };
    }
  >;
}

/**
 * A model an agent's program offers, as the program named it: text to show, never instructions.
 * Each text is one line of at most `MODEL_TEXT_MAX_CHARS` characters.
 */
export interface ShellModel {
  /** What the program takes, and what a bot or task names. */
  id: string;
  /** What the program calls it; the id when it gives none. */
  name: string;
  /** What the program says of it, one line of at most `MODEL_DESCRIPTION_MAX_CHARS`, when it says anything. */
  description?: string;
  isDefault: boolean;
  /** What the program takes for each effort, in its order; empty when the model takes none. */
  efforts: string[];
  /** Which of them is the model's own, when the program says. */
  defaultEffort: string | null;
  /** The program says this model can run in its faster, costlier mode. */
  fast: boolean;
  /** What to know before choosing it, a line in Clawtrate's own words: one of OpenCode's free models. */
  note?: string;
  /** The same beside the agent's own pick while that is this model: which one it picks can change. */
  pickNote?: string;
  /** OpenCode's reported price on this list. An older engine leaves it out. */
  price?: "free" | "paid" | "unknown";
  /** A bot on it can't use a Google account (`ShellBot.google`). */
  noGoogle?: true;
}

/** The most models an agent's list holds; the rest are cut. */
export const MODELS_MAX = 50;
/** The most efforts a model holds; the rest are cut. */
export const MODEL_EFFORTS_MAX = 10;
/** The longest text of a model; a longer name is cut, a longer id or effort left out. */
export const MODEL_TEXT_MAX_CHARS = 100;

/** A plain model id: a dot only before a digit, so no file or address. */
const isPlainId = (id: string): boolean =>
  /^[a-z0-9_-]+(?:\.\d[a-z0-9_-]*)*$/i.test(id) && !/^\d+\.\d+\.\d+\.\d+$/.test(id);

/** An id with its maker before a slash, as OpenCode lists them. A folder can look the same. */
function isMakersId(id: string): boolean {
  const [maker, ...rest] = id.split("/");
  const isPart = (part: string) =>
    /^@?[\w.:+~-]+(?:@\w+)?$/.test(part) && !/^(?:\.+|\d+\.\d+\.\d+\.\d+(?::\d+)?)$/.test(part);
  return isPlainId(maker!) && rest.length > 0 && rest.every(isPart);
}

/**
 * Only model ids and effort levels belong in a run's details. No addresses or paths. One with a
 * slash counts only with `listed`: to the engine, that the list of the run's own subscription has
 * it; to what reads the record, that the run names its subscription, as the engine kept no other.
 */
export function runReport(
  model: unknown,
  effort: unknown,
  listed: boolean,
): Pick<Turn, "ranModel" | "ranEffort"> {
  return {
    ...(typeof model === "string" &&
    model.length <= MODEL_TEXT_MAX_CHARS &&
    (isPlainId(model) || (listed && isMakersId(model)))
      ? { ranModel: model }
      : {}),
    ...(typeof effort === "string" &&
    /^(off|none|minimal|low|medium|high|xhigh|max|ultra)$/i.test(effort)
      ? { ranEffort: effort }
      : {}),
  };
}

/** The longest description of a model; a longer one is cut. */
export const MODEL_DESCRIPTION_MAX_CHARS = 200;

/** What the shell carries of an agent's program, and what the engine can do to get it ready. */
export interface ShellAgent {
  agent: BotAgent;
  state: AgentState;
  /** The plan's short name, with `ready`, when the program reports one. */
  plan?: string;
  /**
   * With `not-signed-in` only: `unreachable` when the program answered signed out and this
   * session cannot reach where it keeps its sign-in on this Mac, so the person may be signed in
   * at the screen.
   */
  signedOutBecause?: "unreachable";
  /**
   * With `not-found`, and while a look after it runs: on Windows, a launcher of the program's name
   * (`.cmd`) is on the PATH and is none the engine starts. Never where it is: that is a path of the
   * person's.
   */
  launcherRefused?: true;
  /**
   * With `unchecked` only: the program is there and doesn't start, not even to say its version.
   * One that Windows doesn't start at all is `launcherRefused`.
   */
  doesntStart?: true;
  /**
   * With `unknown` only: the program isn't signed in, and all it can run are its own models.
   * `chosen` once the person said to use them (`settings.freeModels`); until then `offered`.
   */
  freeModels?: "offered" | "chosen";
  /**
   * The program's version as the last finished look learned it (Claude Code's `--version`), one
   * line; not there when the look learns none, as Codex's does not.
   */
  version?: string;
  /**
   * What the program is too old for: any bot (`runs`), or one that asks before changes (`asks`).
   * Not there for one that runs both, or whose version isn't known.
   */
  programNeeds?: "runs" | "asks";
  /** With `programNeeds`: `agent.update` can update the program where it is. */
  canUpdate?: true;
  /** With `canUpdate`: chats the person had in the program itself won't show there after it. */
  updateLosesChats?: true;
  /** With `programNeeds`: what a person runs to update it, where that is known; on Windows, in PowerShell. */
  updateCommand?: string;
  /**
   * With `programNeeds`: Homebrew's own formula put it there, and that one now has only a version
   * no bot runs on, so there is no command.
   */
  homebrewAhead?: true;
  /**
   * With `programNeeds` and none of those three: only the person can update the copy, the way they
   * installed it, and this is the version it needs. An engine from before this field says nothing
   * then.
   */
  updateTo?: string;
  /** The same, where any later version within its first number will do too. */
  updateFrom?: string;
  /**
   * With `programNeeds`, on Windows: the last look found the very copy the one before it found, the
   * same file saying the same version. Never where it is: that is a path of the person's. With one
   * that doesn't start, on any system: the same file, not changed since.
   */
  sameCopy?: true;
  /** Update was pressed, and waits for the bots at work on the program here to finish. */
  updateWaits?: true;
  /** While that update runs, with `installing`, which an app from before this field goes by. */
  updating?: true;
  /** An update failed, and since then the program doesn't start. */
  updateBroke?: true;
  /**
   * The first number of the program's version, when it is a later one than any tried: no bot runs
   * on it yet, and nothing else of the program was looked at. Not there for any other.
   */
  programUntried?: number;
  /**
   * The models the program gave at the last look that listed them, kept in the record; empty
   * when it gave none, which `modelsListed` false says.
   */
  models: ShellModel[];
  modelsListed: boolean;
  /** When that list was read; null while there is no list. */
  modelsAt: number | null;
  /** When the last look at it ended; null before the first. */
  lookedAt: number | null;
  /**
   * Whether a bot on it can be held to ask first: false for an agent that asks only as its own
   * settings say (its adapter's `ownPermissions`), whose bots the app shows no asks-first setting.
   * Absent from an engine from before it.
   */
  canAskFirst?: boolean;
  /** On this computer its bots can't ask before changes yet: one that is to doesn't run. */
  asksNotYet?: true;
  /** Whether this engine may run `installCommand` and start the sign-in here. */
  canInstall: boolean;
  canSignIn: boolean;
  /**
   * How this engine starts the sign-in of an agent for which `canSignIn` stays false, so that an app
   * that doesn't know this field goes on showing `signInCommand`: `page` with `agent.sign-in`, whose
   * page opens on this computer, or by a code from another one; `code` with `agent.sign-in.away`
   * alone, on this computer too. Not there for Claude Code and Codex, or where it can't start one.
   */
  signsInBy?: "page" | "code";
  /**
   * The kinds of account the person chooses one of first, which `agent.sign-in.away` then has to
   * name as `account`; not there for an agent that isn't told.
   */
  signInAccounts?: ("google" | "github" | "builder-id")[];
  /** The one line an install runs on this computer, as text to show; null with none for it. */
  installCommand: string | null;
  /** The one command a person runs to sign in on this computer, as text to show. */
  signInCommand: string | null;
  /**
   * While an installer runs that the engine started, not while it fetches or looks first; on Linux
   * also one from before the engine started again.
   */
  installing: boolean;
  /**
   * What an install by this engine does now, from its fetch to the look after it: never a guess, so
   * not there while its installer hasn't named a step. Absent from an engine from before it.
   */
  installStep?: InstallStep;
  /** The size of the download, in the installer's own words, or how much of it is there (`45%`). */
  installSize?: string;
  /** That install has gone on for `INSTALL_SLOW_MS`. */
  installSlow?: true;
  /**
   * A start of an install is on record, no installer runs any more (on macOS: it is older than the
   * engine's hold), and no program is found. The person can run `installCommand` by hand.
   */
  installUnfinished: boolean;
  /** While the sign-in program the engine started runs. */
  signingIn: boolean;
  /**
   * That sign-in, whose page opens on the engine's computer, has waited for `SIGN_IN_SLOW_MS`, and
   * its program still runs: the page may not have opened. Only Claude Code's and Codex's own, and
   * only told to an app that starts them.
   */
  signInSlow?: true;
  /** How the last sign-in the engine started for it ended; null before one has. */
  lastSignIn: SignInEnd | null;
  /**
   * That sign-in's own mark, as its start gave it (`agent.sign-in`); null before one has ended.
   * Absent from an engine from before it.
   */
  lastSignInId?: string | null;
  /**
   * The mark of the sign-in `signingIn` shows; null while none runs. An engine that sends it stops a
   * sign-in by its mark alone (`agent.sign-in.stop` `{ attempt }`).
   */
  signingInId?: string | null;
  /**
   * Why the last look did not finish, while it is the last one: cut by its deadline or the
   * engine's close (`timed-out`), it failed (`failed`), or the program was there but could not be
   * looked at (`could-not-look`). None of them says anything of the sign-in or the program; the
   * row keeps the last finished look's state. Not there once a look finishes.
   */
  checkFailed?: CheckFailure;
}

/**
 * A step of an install: the engine fetches its maker's installer, that downloads the program and
 * puts it in place, and the engine looks whether it is there.
 */
export type InstallStep = "fetch" | "download" | "place" | "check";

/** Why a look at an agent's program did not finish: see `ShellAgent.checkFailed`. */
export type CheckFailure = "timed-out" | "failed" | "could-not-look";

/** A turn runs at most this many minutes, as `settings.set` takes it: whole minutes, 1 to 1,440. */
export const TURN_LIMIT_MIN_MINUTES = 1;
export const TURN_LIMIT_MAX_MINUTES = 1440;
/** The turn limit the engine has before one is set. */
export const TURN_LIMIT_DEFAULT_MINUTES = 50;

/** The engine's own settings, which are no bot's. */
export interface EngineSettings {
  /**
   * A turn that has run this long, from its start, waiting on a person included, is stopped as a
   * person's Stop stops it, with `stopReason` `limit`.
   */
  turnLimitMinutes: number;
  /**
   * The owner let the bots on this computer use T3 Code with the engine's own tools. Absent while
   * off, as it starts.
   */
  t3Code?: true;
  /**
   * The person agreed to use OpenCode's own models on this computer, once told what may happen to
   * their chats there. Absent until then.
   */
  freeModels?: true;
  /** The engine accepts settings.set with resetFreeModels for this saved choice. */
  canResetFreeModels?: true;
}

/** What `t3code.look` answers: nothing else about T3 Code, such as where it is. */
export interface T3CodeHere {
  /** T3 Code's command is on the engine's computer now. */
  found: boolean;
  /** Why the engine doesn't take the switch (`settings.t3Code`) from this connection, in its words. */
  why?: string;
}

/** A task as the list shows it. */
export interface ShellTask extends Task {
  /** The answer under which to offer editable examples, while they are still available. */
  suggestionsAfter?: string;
  /** When its last message was stored; null when it has none. */
  lastMessageAt: number | null;
  replyInProgress?: true;
  /**
   * The last thing the person, the bot or another bot said, on one line and cut; empty when nobody
   * said anything. No line of Clawtrate's own, except a routine's missed run, which is whole.
   */
  preview: string;
  /** The complete literal line, including punctuation in the routine's name and zone. */
  previewPlain?: true;
  /** When the preview is a missed run, the same facts the chat uses. */
  missedRun?: NonNullable<Message["missedRun"]> & { routineId: string };
  /** How many files `task.files` lists; absent from an engine before that read. */
  changedFiles?: number;
  /** Goes up whenever that list changes, a file changed again or removed included: read it again. */
  filesRev?: number;
  /**
   * While it waits: the open request it waits on, the one its `waitingFor` names. Absent while it
   * doesn't wait, and from an engine before it.
   */
  asking?: ShellAsking;
  /**
   * With a team, while it waits only for someone other than this connection's person. Its `status`
   * is then `running` while its run goes on, else `idle`, with no `asking` and no `waitingFor`: an
   * app from before this counts it as nothing that waits for them either.
   */
  waitsForOthers?: true;
  /**
   * While it is `failed`, or its `lastRun` is, because that run's machine disconnected before its
   * end was known (`machine-away`): a notification says only that.
   */
  cutOff?: true;
  /**
   * How its last run ended, where its `status` doesn't say: `time-limit`, the engine stopped it at
   * the turn limit, while it is `stopped`, or its `lastRun` is `failed`; `handed-on`, it only
   * started the task that does the work (`start_task`), while it is `done`, or its `lastRun` is
   * `finished`. An app from before it ignores it.
   */
  endedAs?: "time-limit" | "handed-on";
  /**
   * While it is `failed` on a plan's limit and that run's message waits to go again at the reset
   * (the turn's `retry` is `scheduled`). An app from before it shows the task as failed.
   */
  waitsForReset?: true;
  /**
   * While that message was to go again at the reset, `at`, and the engine gave that up: it wasn't
   * running then, or its bot couldn't run or had moved. `turnId`: the failed run, whose `retry` says
   * why. `moved`: its bot had moved, which the app said before the move, so it is no news to tell.
   * Gone once anything is sent there; never there when a person ended the wait themselves. An app
   * from before it ignores it.
   */
  notTriedAgain?: { turnId: string; at: number; moved?: true };
  /**
   * With `openRequests` in it: how its last run ended, which its `status` can't say while an earlier
   * run's request keeps it waiting. Absent for a run a person stopped; one the turn limit stopped is
   * `failed`, with `endedAs`. `asks`: a request of its own is open. An app from before it ignores
   * it.
   */
  lastRun?: { turnId: string; status: "finished" | "failed"; asks?: true };
  /**
   * The machine bots work on its next queued run is bound to, by its session's id, to a connection
   * with `manage` alone (`Shell.machines`): that run waits for it there, and runs nowhere else.
   */
  waitsFor?: string;
  /**
   * While a turn of it runs on the engine's own computer: the subscription that turn began on, where
   * it finishes though its bot has moved since. `removed`: that one is gone, and was this agent's,
   * by this name. Absent while none runs, and from an engine before it.
   */
  runsOn?: { id: string; removed?: { agent: BotAgent; name: string } };
  /** The turn of it that runs, also while it waits on someone. Absent from an engine before it. */
  running?: { turnId: string; startedAt: number };
  /**
   * While a turn of it runs: a message this connection sends now waits for a run of its own
   * (`message.send`). Its bot's or its own computer, subscription, model, effort or speed was changed
   * since that turn began, or the turn holds words that aren't this person's alone, which is said
   * only to who may write in the task. Absent while one can join, and from an engine before it.
   */
  sendsApart?: true;
  /**
   * While a turn of it runs: the messages waiting in it that `queued.send-now` would not tell to that
   * turn, by their ids, as the turn holds words that aren't their person's alone. Said only to who
   * may write in the task. Absent while there are none, and from an engine before it.
   */
  waitingApart?: string[];
  /**
   * While a run of it is in progress, one a request holds included: the machine bots work on it runs
   * on, by its session's id, whatever its bot moved to since; null for this engine's own computer.
   * To a connection with `manage` alone, as `waitsFor` is. An app from before it ignores it.
   */
  runningOn?: string | null;
  /**
   * While it waits, runs or is queued: every request of it still open, oldest first, empty when
   * none is. Absent at any other time, from an engine before it, and when it has more open than
   * `OPEN_REQUESTS_MAX`: a request it doesn't list may still be open.
   */
  openRequests?: ShellOpenRequest[];
  /** A running turn has an open question that takes a hidden answer, even if it isn't first. */
  liveHiddenQuestion?: true;
  /** A running turn has an open approval, even when a question came first. */
  liveApproval?: true;
  /**
   * When its last message came that is no routine's run's, neither the routine's message nor what
   * its bot wrote in that run; null for a task that holds nothing else. Absent from an engine
   * before it.
   */
  activityAt?: number | null;
  /** The first run waits for this helper to resume on its team. */
  teamHeld?: true;
  /**
   * It is a chat of a bot team that is not removed, to a connection that follows with `botTeams`.
   * Its own bot leads in it, whoever leads the team now.
   */
  teamChat?: ShellTeamChat;
  /** The team chat that asked for this task's latest run. */
  askedFromChat?: string;
  teamPreviewBy?:
    | { botId: string }
    | { messageId: string; from?: PersonShown | undefined }
    | { routine: true };
  /** The routine one of whose runs made it. Absent on a task a routine keeps all its runs in. */
  routine?: ShellRoutine;
  /**
   * How its routine's last run ended, whatever lines came since, in the task it ended in while that
   * is unread to someone. Absent once the person wrote there after it, when it was stopped or how
   * it ended isn't known (`cutOff`), and from an engine before it.
   */
  routineRun?: ShellRoutineRun;
  /**
   * While its bot waits because someone uses the keyboard or mouse of the engine's Mac. Never in
   * the record, so a restart ends it. An app from before it ignores it.
   */
  personAtMac?: true;
  /**
   * While its bot's message waits because OpenCode still loads the tools the person added to it.
   * Never in the record, so a restart ends it. An app from before it ignores it.
   */
  loadsTools?: true;
  /** Only while the engine checks an app for the task's running turn. */
  checkingApp?: true;
  /**
   * In the last minutes before the time limit stops its run: how many whole minutes are left, as the
   * engine counts them. Absent while the run waits for the person. To an app that asks alone
   * (`connection.understands` with `limitIn`). Never in the record, so a restart ends it.
   */
  limitIn?: number;
  /**
   * While its bot has the engine's Mac, to a connection that may watch it (`computer.view`) alone.
   * Never in the record, so a restart ends it. An app from before it ignores it.
   */
  usesMac?: true;
  /**
   * Beside `usesMac`, once its bot was given a picture of that Mac in this run. Absent until then,
   * and from an engine before it, so an app never takes `usesMac` alone for a bot that sees the Mac.
   */
  sawMac?: true;
  /** Beside `usesMac`, while the run waits for macOS to give Clawtrate this permission. */
  macNeeds?: "accessibility" | "recording";
  /** Beside `usesMac`, while someone has control of that Mac (`computer.control`). */
  macPaused?: true;
  /** Beside `macPaused`, while the bot waits for that Mac. Without it, it is at other work. */
  macWaits?: true;
  /**
   * While its own yes to the engine's Mac stands (“Allow for this task”), whatever its bot has, to
   * a connection that may change Mac access (`computer.set`) alone. `computer.task.end` ends it.
   * What the bot may do there is its `macLevel`. An app from before it ignores it.
   */
  mayUseMac?: true;
}

/** What the shell says of a bot team's chat, beside the team itself (`Shell.botTeams`). */
export interface ShellTeamChat {
  teamId: string;
  /** The way it began with, which it keeps: who reads what is said in it. */
  route: BotTeamRoute;
  /** The bots it began with, its lead first. */
  botIds: string[];
  /** A bot is at work in it: `botTeam.stop` would end a run now. */
  atWork: boolean;
}

/** The routine a run's task belongs to, also once the routine is deleted. */
export interface ShellRoutine {
  /** Its check-in's id. */
  id: string;
  /** Its name now; the task's own title once a deleted one is gone for good. */
  name: string;
  /** When the run began. */
  at: number;
  deleted?: true;
}

/** A routine's run that ended: a skipped or missed one never began. */
export interface ShellRoutineRun {
  /** Its check-in's id. */
  id: string;
  endedAt: number;
  /** It failed, or the engine stopped it at the turn limit; absent when it finished. */
  failed?: true;
  /** The routine writes the person a brief. */
  brief?: true;
}

/** The most open requests a task's `openRequests` lists; past it the list is left out. */
export const OPEN_REQUESTS_MAX = 16;

/** An open request of a task, by its id and its turn's, as `request.answer` names it. */
export interface ShellOpenRequest {
  requestId: string;
  turnId: string;
}

/**
 * The prefix of the id of a card on which a bot asks to change one of Clawtrate's own settings. Its
 * words are the engine's: what is asked, then in some what a yes allows, on a line of its own.
 */
export const SETTING_CARD = "tool-setting:";

/**
 * The longest request words a waiting task's `asking` carries, one line, cut at a word. A question
 * to the owner alone (`byOwner`, or an `ownerOnly` one in lines) and a setting's card in lines
 * (`SETTING_CARD`) keep two: what is asked, then what a yes allows. A web
 * address a bot asks to open is cut in its middle, never in its site.
 */
export const ASKING_PROMPT_MAX_CHARS = 240;
/** The longest command, path or tool name an `asking` carries, one line, cut at a word. */
export const ASKING_CALL_MAX_CHARS = 200;
/** An approval to change more files than this carries none of their paths: it changes files. */
export const ASKING_MAX_PATHS = 4;

/**
 * The open request a waiting task waits on, as the list shows it, without opening the task: its id
 * and its turn, which `request.answer` names; its words on one line; and what an approval asks to
 * do, its command, its files or its tool, each cut. Every client gets it with the shell, so a
 * request answered on one is no longer here on any.
 */
export interface ShellAsking {
  requestId: string;
  turnId: string;
  kind: "question" | "approval";
  prompt: string;
  createdAt: number;
  action?: RequestAction;
  /** As on the request (`AgentRequest.ownerOnly`). An app from before it ignores it. */
  ownerOnly?: true;
  /** As on the request (`AgentRequest.byOwner`). An app from before it ignores it. */
  byOwner?: true;
  /**
   * Its turn still runs, held by the answer. Absent once that turn has ended: a question it left
   * open then outlives a restart of the engine.
   */
  live?: true;
  /** Only the running bot that asked this question can take the answer. */
  endsWithRun?: true;
  /** It asks to turn the bot's Ask before changes off. An app from before it ignores it. */
  stopAsking?: true;
  /**
   * On a question: `prompt` is its words, its Markdown read already. An engine from before it sends
   * the Markdown, and an app from before it shows the words.
   */
  inWords?: true;
  /**
   * On a command that deletes, moves or writes over files, or only reads them: what it does, read
   * from all of it, as `action.command` is cut and on one line. An app from before it ignores it.
   */
  title?: string;
}

/**
 * The runs the engine started since a time, counted from its record, never estimated: one row for
 * each bot, routine and source that had any. `source` is what sent the message a run answered:
 * `person`, a person's message sent from an app; `routine`, a routine's; `bot`, another bot's;
 * `other`, anything else (a bot's own task, a message the engine wrote). `checkInId` is the
 * routine's, else null. A client sums the rows for each grouping, so the groupings always agree.
 */
export interface WorkCountRow {
  botId: string;
  checkInId: string | null;
  source: "person" | "routine" | "bot" | "other";
  runs: number;
}

/**
 * A row of `work.counts` asked with `use`: also by task, by the subscription its runs ran on, by
 * the machine bots work on they ran on, and by what a cost is counted in.
 */
export interface WorkUseRow extends WorkCountRow {
  taskId: string;
  /** The task's title, empty while it has none: an archived task is in no client's list. */
  taskTitle: string;
  /** Null for a run kept before the engine kept which. */
  subscriptionId: string | null;
  /** The machine's id; not there for the engine's own computer. */
  worksOn?: string;
  /** Of `runs`, those whose program said what they used: `used` sums these alone. */
  counted: number;
  /** Of `counted`, those known to have used more than their program said. */
  partly: number;
  /** Of `runs`, those given to their program since counting began that ended with nothing said. */
  unreported: number;
  /** Tokens where the program counts them, and its own reckoning of the cost where it gives one. */
  used: {
    tokens?: { read: number; reread: number; written: number };
    cost?: { amount: number; unit: string };
  };
}

/** What `work.counts` answers: the rows since `since`, an engine time in milliseconds. */
export interface WorkCounts<Row extends WorkCountRow = WorkCountRow> {
  since: number;
  rows: Row[];
  /**
   * Asked with `use`: when the engine began to keep what runs use, an engine time. Only there when
   * a run since `since` ended before it.
   */
  countedFrom?: number;
}

/** A span `usage.buckets` reads: the last 24 hours by hour, or the last 7, 30 or 90 days by day. */
export type UsageRange = "24h" | "7d" | "30d" | "90d";

/** What the runs of one bucket, bot, subscription and model used, as their programs reported it. */
export interface UsageBucketRow {
  /** Its bucket, by its place in `starts`. */
  bucket: number;
  /** Null for bots deleted for good since: their numbers stay, with nothing of them. */
  botId: string | null;
  /** The bot's agent program. */
  agent: string;
  /** Null for a run kept before the engine kept which. */
  subscriptionId: string | null;
  /** Only for a subscription removed since: its last name. */
  subscriptionName?: string;
  /**
   * The model the runs asked for, else the one their program said it ran on; null when neither is
   * known, as for a run on its agent's default whose program didn't say.
   */
  model: string | null;
  /** Runs given to their program, or that reported something. */
  runs: number;
  /** Of `runs`, those whose program said what they used: `tokens` sums these alone. */
  counted: number;
  /**
   * Of `counted`, those whose program gave a cost and no tokens: what they used in tokens is not
   * known, and `tokens` has nothing of them. Not there when none did, nor from an older engine.
   */
  costOnly?: number;
  /** Of `counted`, those known to have used more than their program said. */
  partly: number;
  /**
   * Of `runs`, those that ended with nothing said by themselves. A run a restart cut is not among
   * them: what it used is in the next report on its conversation. A run stopped by a person just
   * before a restart can't be told apart from one, and is.
   */
  unreported: number;
  /** New input (cache writes among it), input read again from the cache, and output: each once. */
  tokens: { read: number; reread: number; written: number };
  /**
   * Of the counted runs, those whose program gave its own cost in US dollars, as Claude Code does:
   * the sum of their costs, each the run's own share, and their tokens. Not there when none did.
   */
  costed?: { usd: number; tokens: { read: number; reread: number; written: number } };
}

/** What `usage.buckets` answers. */
export interface UsageBuckets {
  range: UsageRange;
  /** The time zone its hours and days are of. */
  zone: string;
  /** Where each bucket starts, oldest first, then where the last ends: engine times in ms. */
  starts: number[];
  /** When the engine began to keep what runs use: before it, use is not known. */
  countedFrom: number | null;
  /** Whether anything ever ran here, also before `countedFrom`: false before a bot's first run. */
  ran: boolean;
  /** Newest bucket first. */
  rows: UsageBucketRow[];
  /**
   * There were more rows than one answer holds: only the buckets from this time on are in it, each
   * whole. Those before it are unknown, never empty.
   */
  cut?: number;
}

/** The fewest and the most tokens a bot's weekly limit can be set to. */
export const WEEK_TOKENS_MIN = 1000;
export const WEEK_TOKENS_MAX = 1_000_000_000_000;

/** A bot's weekly limit in tokens (`turns/week-limit.ts`). */
export interface WeekLimit {
  /** From `WEEK_TOKENS_MIN` to `WEEK_TOKENS_MAX`. */
  tokens: number;
  /** True: at the limit new work is refused, a routine skipped. False: only its chat is told. */
  pause: boolean;
  /** For one week only: when that week ends, an engine time in milliseconds. Absent: every week. */
  until?: number;
  /**
   * False when its agent's program doesn't say what a run used, so it can't be held to it there:
   * a bot moved to such a program keeps its number, and nothing is counted or refused.
   */
  held: boolean;
}

/** What `bot.update` takes as `weekLimit`; null removes it. `once`: for this week only. */
export interface WeekLimitAsked {
  tokens: number;
  pause: boolean;
  once: boolean;
}

/** What `bot.week` answers: the week as the engine's computer has it, from Monday at midnight. */
export interface BotWeek {
  /** As it holds now: null for none, and past a one-week limit's end. */
  limit: WeekLimit | null;
  /** Tokens counted for the runs of this bot that ended this week. */
  used: number;
  /** Whether `used` is at or past the limit's tokens; false with no limit. */
  reached: boolean;
  /** Runs that ended this week and said what they used. */
  counted: number;
  /** Runs that ended this week and said nothing: `used` is at least what it says. */
  unreported: number;
  /** Runs that said part of what they used: `used` is at least what it says. */
  partly: number;
  /** Runs of the bot going now: what they use is counted when each ends. */
  going: number;
  /** When this week started and when the next starts: engine times in milliseconds. */
  from: number;
  resetsAt: number;
  /** When counting began, when that is after `from`: nothing earlier is counted. */
  countedFrom: number | null;
  /** Whether its agent's program says what a run used; a limit holds only when it does. */
  reports: boolean;
}

/** What a refusal of the kind `week-limit` carries, beside its words, for an app's box. */
export interface WeekLimitRefused {
  botId: string;
  /** The bot's name as it was refused. */
  botName: string;
  tokens: number;
  /** When new work can start: the next week's start, an engine time in milliseconds. */
  resetsAt: number;
  /**
   * Whether this connection may change the limit and send once anyway (`pastWeekLimit`). When it
   * may not, only an Owner or a Manager can, and the words say so.
   */
  mayChange: boolean;
}

/** What `bot.runs` answers. */
export interface BotRuns {
  /** The bot's limit, null for none. */
  runsADay: number | null;
  /** Its runs today, those that wait to start among them: counted whether or not it has a limit. */
  used: number;
  /** When the next day starts, by the engine's computer: an engine time in milliseconds. */
  resetsAt: number;
}

/** A bot team has at least two bots, its lead among them, and at most this many. */
export const BOT_TEAM_MIN_BOTS = 2;
/** One run can start five tasks, so a lead can ask at most five others at once. */
export const BOT_TEAM_MAX_BOTS = 6;
export const BOT_TEAM_NAME_MAX_CHARS = 80;
/** The most characters of a bot team's goal, and of its example task. */
export const BOT_TEAM_GOAL_MAX_CHARS = 300;
/** The most characters of what a bot does in a team. */
export const BOT_TEAM_ROLE_MAX_CHARS = 128;
/** The most bot teams an engine keeps: an app shows no more. */
export const BOT_TEAMS_MAX = 100;

/**
 * How a bot team talks: `lead`, through its lead, or `open`, where a bot asked from the team's chat
 * is given what was said there. An engine takes `open` when its welcome says so (`botTeams.open`).
 */
export type BotTeamRoute = "lead" | "open";

/** Several of a person's bots that work together, one of them the lead, as `botTeams.list` gives it. */
export interface BotTeam {
  id: string;
  name: string;
  /** What the team is for, in the person's words; null for none. */
  goal: string | null;
  /** Null once its lead was deleted for good, until a person chooses another. */
  leadBotId: string | null;
  route: BotTeamRoute;
  /** A task a person wrote to try the team with; null for none. */
  example: string | null;
  /** Goes up with each change. `botTeam.update` names the one it was made from. */
  revision: number;
  members: BotTeamMember[];
}

export interface BotTeamMember {
  /** New work from this team waits until resumed. */
  paused?: true;
  botId: string;
  /** What it does in the team, in the person's words: it allows the bot nothing. Empty for none. */
  role: string;
  /** The bot is removed. It is back in the team when it is restored. */
  removed?: true;
  /**
   * Why the lead can't message it now: it is `closed` to the lead, or works on another computer
   * than the lead reaches. Absent when the lead can, and while there is no lead to ask.
   */
  unreachable?: "closed" | "computer";
}

/** A bot team as the shell carries it to a client that follows it with `botTeams`. */
export interface ShellBotTeam extends BotTeam {
  /**
   * The newest chat this person can write in with the team's current lead, bots and route.
   * Null when there is none and `botTeam.chat` opens one.
   */
  chatId: string | null;
  /** A removed bot with its name, as the shell lists none that is removed. */
  members: (BotTeamMember & { removedName?: string })[];
}

/** A team that deleting one bot for good would change, as `bot.teams` gives it. */
export interface BotTeamLeft {
  id: string;
  name: string;
  /** The bot leads it now, so it would have no lead. */
  leads: boolean;
  /** How many of the team's chats would be deleted with the bot, whose tasks they are. */
  chats: number;
}

/**
 * Who waits for a bot's answer, as `bot.teams` gives it beside the teams (`waiting`); absent from an
 * engine before it.
 */
export interface BotWaitedFor {
  /** Whose chat the answer is to come to. */
  botId: string;
  /** `bot`: that bot asked. `chat`: a person's message went on from its chat, which waits. */
  by: "bot" | "chat";
  /** The team in whose chat it was asked, by its name now. */
  team?: { id: string; name: string };
}

/** An agent program as `help.check` tells it: as last looked at, never looked at again for it. */
export interface HelpProgram {
  agent: BotAgent;
  /** For a bot, its subscription's own sign-in; `unknown` where the engine looks at no programs. */
  state: AgentState;
  /** With `not-found` (`ShellAgent.launcherRefused`); absent from an engine before it. */
  launcherRefused?: true;
  /** The program is there and doesn't start (`ShellAgent.doesntStart`), whatever `state` a bot's own is in. */
  doesntStart?: true;
  version?: string;
  /** The command a person runs to sign in, where it is the program's own; null otherwise. */
  signInCommand: string | null;
}

/**
 * What `help.check` answers: every agent program, or, asked about a bot, its program, its folder
 * and its subscription, and the run asked about with it. With `fresh`, after a new look at those
 * programs, a program whose look didn't finish being `unknown`.
 */
export interface HelpAnswer {
  agents: HelpProgram[];
  /**
   * Whether the engine's computer is almost out of space (`LOW_SPACE_BYTES`, or less than a copy
   * of the record needs); absent from an engine before it, or where it couldn't tell.
   */
  lowOnSpace?: boolean;
  bot?: {
    id: string;
    folderMissing: boolean;
    /** Null when the subscription it names is gone. */
    subscription: Pick<ShellSubscription, "id" | "name" | "homeChanged" | "out"> | null;
    /**
     * The other computer the bot works on, to a connection with `manage` alone, as `bot.relocate`
     * finds it now; absent from an engine before it. Its program there is not this engine's to look
     * at, so the bot's program is then `unknown`; `program` is the sign-in there of the bot's
     * agent, as that computer last said it, absent while it hasn't said or isn't linked.
     */
    computer?: { name: string; connected: boolean; program?: Exclude<AgentState, "looking"> };
    /**
     * The bot works on another computer, to every connection, without which one (`computer`):
     * neither this computer's program nor its subscription is the bot's then. Absent otherwise,
     * and from an engine before it.
     */
    elsewhere?: true;
  };
  turn?: Pick<Turn, "id" | "status" | "failureKind" | "resetsAt"> & {
    /**
     * The run was sent for another computer than the engine's, wherever its bot works now. Absent
     * from an engine before it.
     */
    elsewhere?: boolean;
    /** That computer's name, to a connection with `manage` alone, while the engine still has it. */
    computer?: string;
  };
}

export const googleScopes = [
  "gmail.readonly",
  "gmail.compose",
  "calendar.events.readonly",
] as const;
export type GoogleScope = (typeof googleScopes)[number];
export const scopeUrl = (scope: GoogleScope) => "https://www.googleapis.com/auth/" + scope;
export const isGoogleScope = (value: unknown): value is GoogleScope =>
  googleScopes.some((scope) => scope === value);

export type GoogleGroup = "mail" | "calendar";
export const isGoogleGroup = (value: unknown): value is GoogleGroup =>
  value === "mail" || value === "calendar";
export const googleGroup = (scope: GoogleScope): GoogleGroup =>
  scope === "calendar.events.readonly" ? "calendar" : "mail";

/** What a new Google sign-in may ask for on this engine, and whether it can disconnect an account. */
export interface GoogleOffer {
  groups: GoogleGroup[];
  disconnect: boolean;
}

export type ConnectionScope = GoogleScope | "calendar.events";
export type ConnectionCapability = "read" | "draft" | "send" | "calendar-read" | "calendar-change";

export interface ConnectionGrant {
  botId: string;
  capability: ConnectionCapability;
  mode: "ask" | "allow";
  /** Set before the bot last changed agent or was set up again: refused at use until set again. */
  stale?: true;
}

export interface ShellConnection {
  id: string;
  provider: "google";
  address: string;
  state: "connected" | "disconnected" | "needs-reconnect";
  scopes: ConnectionScope[];
  scopeLoss?: { scope: ConnectionScope; reason: "not-granted" | "removed" }[];
  connectedAt: number;
  /**
   * Whether the engine has verified the account's Google identity; until then no bot can use it.
   * Sent either way. An engine from before sends none, which says nothing of it.
   */
  confirmed?: boolean;
  /**
   * Local access has ended. Google may have confirmed revocation before the keychain item could
   * be deleted. The owner can retry or remove the sign-in here. No bot can use it.
   */
  revokePending?: true;
  /** A read on it asks each time, whatever its switch says: several people use this engine. */
  readsAsk?: true;
  /** A missing bot or capability has no access. */
  grants: ConnectionGrant[];
  /**
   * The bots with a grant here whose settings file couldn't be opened when the engine last looked:
   * they can use none of it until the engine can open the file, and each grant stays as it was set.
   */
  heldBots?: string[];
}

export type ConnectionAccess = BotAccess | DeviceMarkAccess;

/** A line of an account's access log about one of its bots. */
export interface BotAccess {
  id: number;
  at: number;
  /** With botId, identifies the original bot even when a later bot takes its id. */
  botSequence: number;
  agent: BotAgent;
  connectionId: string;
  botId: string;
  capability: ConnectionCapability | "bot.remove";
  /** Only for a removal. The owner's own app or the id of the paired device. */
  removedBy?: string;
  /**
   * Only for a `send`: this was no try of the bot's but someone's press on its email's Send, which
   * was refused. The owner's own app (`owner`) or the id of the paired device. Absent from an engine
   * from before, which gave such a press as the bot's.
   */
  pressedBy?: string;
  outcome: "pending" | "ok" | "blocked" | "asked" | "denied" | "failed";
  /** Only with `failed`, for a `send`: Gmail never confirmed it, so the email may have gone. */
  unconfirmed?: true;
  count: number;
  itemIds: readonly string[];
}

/** A bot's try on an account that isn't connected: refused, and never what the bot called it. */
export type UnknownAccess = Pick<BotAccess, "id" | "at" | "botId" | "botSequence" | "agent"> & {
  capability: ConnectionCapability;
  outcome: "blocked";
};

/**
 * A line of each account's access log: a device was marked as the owner's own, or no longer is. It
 * names no bot, and an app that doesn't know the capability leaves it out.
 */
export interface DeviceMarkAccess {
  id: number;
  at: number;
  connectionId: string;
  capability: "device.mark" | "device.unmark";
  deviceId: string;
  outcome: "ok";
  count: 0;
  itemIds: readonly string[];
}

/**
 * The agents whose bots can't ask before changes on a machine yet (`ShellAgent.asksNotYet`).
 * `limited`: that machine doesn't let a bot have full access either, so none of theirs runs there.
 */
export interface AsksNotYetThere {
  agents: BotAgent[];
  limited?: true;
}

/**
 * A machine bots work on, as the shell carries it to a connection with `manage`: as
 * `machines.list` gives it, and while it is linked, each agent its build offers with the state of
 * that agent's own sign-in there, once it has said them: absent before, and always from a machine
 * on an older build. Only one signed in there runs a bot there.
 */
export interface ShellMachine extends DeviceSummary {
  agents?: {
    agent: BotAgent;
    state: Exclude<AgentState, "looking">;
    /**
     * What that agent asks about before each use on a newer Clawtrate, by kind (`AskKind`), and not
     * on the one there; absent for none, and from older engines.
     */
    tooOldToAsk?: string[];
  }[];
  /** As it last said, also while it is away; absent for none, and from older engines. */
  asksNotYet?: AsksNotYetThere;
  /** This connection and the most bots it may bring now. Older engines omit this. */
  moveLink?: { id: string; bots?: number };
  /** It brings its own engine's bots here now (`MachineHub.bringing`); absent from older engines. */
  bringing?: true;
  /**
   * Whether a bot there can send a file from there (`MachineHub.sendsFiles`), as it last said, also
   * while it is away. Absent until it has said since this engine started, and from older engines.
   */
  sendsFiles?: boolean;
  /** This engine can duplicate a bot where it works, including on this machine. */
  canDuplicate?: true;
  /**
   * The mark of the models its programs last said they list, also while it is away: another once
   * they change, when a client asks for them again (`machine.models`). They are not in the shell,
   * which goes out with every change. Absent while it has said none, and from older engines.
   */
  modelsMark?: string;
}

/**
 * The models each program on a machine lists, as `machine.models` answers, with their mark: null,
 * and no agents, while it has said none.
 */
export interface MachineModels {
  mark: string | null;
  agents: { agent: BotAgent; models: ShellModel[] }[];
}

/** How long the mark of one task of the shell is. */
export const MARK_CHARS = 8;

/**
 * How a shell's `tasks`, only those made or changed since the shell before it on the same
 * connection, go into the list the client holds: without `gone` and what `tasks` has anew, the held
 * ones keep their order, and each of `tasks` stands at its place of `at`, the first being 0.
 */
export interface ShellChanges {
  /** How many shells came since the whole one, this one with it: a client that missed one sees it. */
  nth: number;
  /** The place of each of `tasks` in the new list, rising. */
  at: number[];
  /** The tasks no longer listed. */
  gone: string[];
  /**
   * Only in the first shell of a client that said what it `holds`: the places there of the tasks
   * that are gone or changed since. The engine never knew which tasks they were.
   */
  lost?: number[];
  /**
   * The listed tasks in which a run ended or a request opened since the shell before, when there
   * are any: one can stand there as it did, or be new, and the person is told of it all the same.
   */
  news?: string[];
  /** How many tasks the new list has. A client that comes to another number, or missed one, follows again. */
  of: number;
}

/**
 * The small state a client keeps whole: the tasks not archived, pinned first, then the latest
 * message first, without their messages; and the bots. A run's step that changed no file sends none,
 * so a task's `updatedAt` and `lastSequence` can be behind it.
 */
export interface Shell {
  /** The last event sequence this state reflects. */
  sequence: number;
  tasks: ShellTask[];
  /** Each with how many check-ins it has on and when the next one is. */
  bots: (ShellBot & BotCheckIns)[];
  /** The bot teams, in the order they were made, to a client that follows the shell with `botTeams`. */
  botTeams?: ShellBotTeam[];
  /** The apps, in the order they were made, to a client that follows the shell with `apps`. */
  apps?: AppSummary[];
  removedAppsWithoutBot?: true;
  /** In a changed shell, omitted when unchanged and empty when the device loses access. */
  widgets?: WidgetSummary[];
  widgetVersion?: { startedAt: number; revision: number };
  /** The running import's counts, while one runs. */
  import?: ShellImport;
  /** Wakes a window that missed progress. Only import.result says what arrived. */
  lastEndedImportId?: string;
  /** Every subscription, the defaults first, with the limits each last reported. */
  subscriptions: ShellSubscription[];
  /** Account metadata and bot grants, for the owner alone. */
  connections?: ShellConnection[];
  /** To the owner with a team and no account yet: would each read need approval? */
  connectionReadsAsk?: boolean;
  /** Slack and Discord; absent for anyone who can't link a bot, and from an engine that offers neither. */
  serviceLinks?: ShellServiceLinks;
  /** The engine's own settings; absent from an engine before them. */
  settings?: EngineSettings;
  /** Each agent program a bot can run on, as last looked at; absent from an engine that cannot look. */
  agents?: ShellAgent[];
  /**
   * The agents this engine offers, in its order: the only ones a client lists, makes a bot or a
   * subscription on, or offers to set up. Absent from an engine before it, which offers the agents
   * a released build does (`offeredBy`).
   */
  offered?: BotAgent[];
  /** Whether other devices may connect, and how many hold a session; the server adds it. */
  sharing?: Sharing;
  /**
   * The machines bots work on, to a connection with `manage` alone, even with remote turns off, so
   * a bot on one can still be brought back; the server adds it, and sends the shell again when one
   * connects, leaves or says something new of its agents.
   */
  machines?: ShellMachine[];
  /**
   * Bots here can work on such a machine: with remote turns on, to a connection with `manage`. An app
   * offers another computer for them only after this; absent from an engine that runs none there, and
   * from one before it.
   */
  botsElsewhere?: true;
  /**
   * Whether a Member could chat with any bot here, to a connection with `manage`, with a team or
   * without; absent from an engine before it. A Member's own bots go by `cantChat`.
   */
  membersCanChat?: boolean;
  /** With a team, whose device this connection's is; none for nobody's. */
  you?: PersonShown;
  /** With a team, to a Member and any device that is nobody's: no bot is made from here. */
  cantMakeBots?: true;
  /** It holds a bot to what the person saw (`ReviewedStart`); absent from an engine before that. */
  reviewsStarts?: true;
  /** This connection may preview a project on this engine for New bot. */
  projectFolders?: true;
  /**
   * With a team, to a device that is nobody's until it is marked: it reads and stops runs, and is
   * refused every other change. Its app offers none.
   */
  onlyReads?: true;
  /**
   * This connection may read `people.list`; absent from an engine that has the people of a shared
   * engine off, and to anyone who may not. Another number says that the list may read otherwise now.
   */
  people?: number;
  /** Tailscale on the engine's computer, as last looked at; absent from an engine that cannot look. */
  tunnel?: ShellTunnel | DeviceTunnel;
  /** The engine on the local network; absent from an engine that cannot listen there. */
  lan?: ShellLan;
  /**
   * True only when the engine knows it runs under its own service, so it goes on whether or not
   * Clawtrate is open; false whenever that is not certain. Absent from an engine before it.
   */
  runsOnItsOwn?: boolean;
  /**
   * This computer's moves to the engine it joined, for the app; absent from an engine without them,
   * and for a connection that may not ask for one.
   */
  work?: ShellWork;
  /** The devices waiting for a yes, to a connection with `manage`; absent while none would wait. */
  joining?: ShellJoining;
  /**
   * While this engine is a copy of one from another computer whose bots don't work here
   * (`copied.answer`): it is open to read, runs nothing and refuses what would change it.
   */
  copied?: CopiedState;
  /**
   * To the app that started this engine alone, once it is such a copy, whatever the answer: the id of
   * the engine it was copied from. That app was copied with it and kept what was typed under that id.
   */
  copiedFrom?: string;
  /** With it: a phone was connected to the first engine, and still is. */
  copiedPhones?: true;
  /**
   * While an update an app asked for waits for turns to end before it restarts the engine
   * (`engine.update`); absent otherwise, and from an engine from before it. It goes once the wait
   * ends, the restart next, or once the update ends.
   */
  updateWaits?: true;
  /**
   * While this start was made by an update that still watches it, and runs nothing until that ends
   * (`activation.ts`): a message sent meanwhile waits in the record. Absent otherwise, and from an
   * engine from before it.
   */
  runsHeld?: true;
  /**
   * To a device its owner marked as theirs, while it is marked: what only the owner may do, the
   * engine takes from it. Absent on their own app, which holds `owner`.
   */
  ownersDevice?: true;
  /** For viewers who can save answers: the last task deletion sequence since startup, or zero. */
  savedAnswers?: number;
  /**
   * `ShellBot.filesRev` for the person's profile, to whoever may see it alone: with a team, its owner.
   */
  profileRev?: number;
  /**
   * With a team, to a connection whose role may not set the turn limit (`settings.set`): its app
   * shows the limit and who may change it. Absent for everyone else, and from an older engine.
   */
  cantSetTurnLimit?: true;
  /** The engine will compare the new reply limit with the number the device reviewed. */
  checksTurnLimit?: true;
  /**
   * With a team, to a connection whose role leaves the engine's computer to an Owner: its programs,
   * subscriptions and updates, where a bot works, and the codes, devices and other computers. Its app
   * offers none of them. A device that is nobody's is told `onlyReads` instead, and one that waits to
   * be marked this.
   */
  cantRunComputer?: true;
  /**
   * With a team, to every connection but the original owner's: bringing bots over from another
   * program, the Undo of what a bot added or changed for the owner, and a code for a phone, are
   * theirs alone.
   */
  ownersAlone?: true;
}

/**
 * A copied engine whose bots don't work on its computer: `asking` until the person has said whether
 * they do, and `not-here` once they said no, which `copied.answer` can still change.
 */
export type CopiedState = "asking" | "not-here";

/** The devices waiting for a yes, as connected devices are shown them. Any of them may say no. */
export interface ShellJoining {
  /** Whether this connection may say yes. */
  letIn: boolean;
  /** The longest waiting first; empty while a device that joins would wait and none does. */
  requests: JoinRequest[];
  /** The last request answered, on any device, since the engine started. */
  answered?: { id: string; yes: boolean };
}

/** A device that gave a code and waits for a yes, as connected devices are shown it. */
export interface JoinRequest {
  id: string;
  /** The code it gave: the app that asked for that code knows it. */
  codeId: string;
  /** What it calls itself. */
  name: string;
  askedAt: number;
  expiresAt: number;
}

/**
 * Whether this computer has joined an engine as a machine, as its work home says, and the last move
 * of this engine's bots there since the engine started, or, as it starts, the bots that left here
 * with no word yet that they arrived (`keep-work.ts`).
 */
export interface ShellWork {
  /** It has joined an engine, and isn't leaving it. */
  joined: boolean;
  /**
   * The computer it joined, in full as that engine named it as it joined; absent from an engine
   * not told its name, a join kept before it, and an engine before it.
   */
  computer?: string;
  move?: ShellMove;
}

/**
 * A move of this engine's bots to the engine this computer joined. They go one at a time in the
 * order given, each still here checked before the first of those leaves, and a move stops at the
 * first that can't: `moved` counts those whose move ended, having gone, been removed there or been left for the original computer to finish.
 */
export interface ShellMove {
  /** Made for each `bots.move`, which answers it. */
  id: string;
  /**
   * Each bot asked for, with its name as the move began. `removedThere`: it had left here, and a
   * person on the engine this computer joined removed it since, so it is in neither place.
   * `otherJoin`: this join cannot confirm the arrival. Check on the original computer.
   * `closedToAll`: it moved, and was closed to some of this engine's bots; there it takes messages
   * from no other bot.
   */
  bots: {
    id: string;
    name: string;
    removedThere?: true;
    otherJoin?: string;
    closedToAll?: true;
  }[];
  moved: number;
  state: "moving" | "moved" | "stopped";
  /** The engine this computer joined has yet to allow the bot moving now: the move waits for it. */
  waitsForAllow?: true;
  /** Why it stopped, in the engine's words. */
  reason?: string;
  /**
   * The bot of several that can't go, which stopped it before any still here had left: the others
   * go once it is taken out.
   */
  cantGo?: string;
  /** Where the unfinished copy is, for someone who can manage this move. */
  unfinished?: { engineId: string; botId: string; createdAt: number };
}

/**
 * Why the engine is on the local network but does not listen there: its port is taken by another
 * program, its key is gone (by the word from when only a certificate could be) or can't be read
 * (`key.renew` makes a new one), or listening failed.
 */
export type LanReason = "port-taken" | "no-certificate" | "key-unreadable" | "failed";

/**
 * Why `lan.on` is refused when another program holds the local network's port: it does not move,
 * since a device points at it. Here, so a client tells this refusal from the others by its words.
 */
export const lanPortTaken = (port: number): string =>
  `Port ${port} is in use by another program; the engine keeps its local network port for its devices.`;

/** Why no code for the local network is made while the engine doesn't listen there; told as above. */
export const LAN_NO_ADDRESS = "This computer has no address on the local network now.";

/** Why no phone's code is made while neither Tailscale nor the local network has an address; told as above. */
export const NO_PHONE_HOST = "No phone can reach this computer yet.";

/**
 * The engine on the local network. `on` as a person last set it, kept across restarts; `listening`
 * while its TLS listener is open. Only to the owner and to a device on the local network: `port`,
 * the one it keeps there once it had one; `addresses`, the computer's private IPv4 addresses while it
 * listens; `reason`, while it is on and does not listen. Any other device gets `on` and `listening`.
 */
export interface ShellLan {
  on: boolean;
  listening: boolean;
  port?: number;
  addresses?: string[];
  reason?: LanReason;
}

/**
 * Why the engine cannot add its entry: Tailscale is not there, not signed in, not running, has no
 * HTTPS name, is of a version whose commands the engine does not know, is on a system the engine
 * does not look on, or answered what the engine did not understand or in time.
 */
export type TunnelReason =
  | "not-found"
  | "not-signed-in"
  | "not-running"
  | "no-https"
  | "version"
  | "not-supported"
  | "failed";

/**
 * Tailscale on the engine's computer, as last looked at. `looking` until the first look ends (then
 * `available` is false with no reason) and while a look a client asked for runs; `working` while
 * `tunnel.on` or `tunnel.off` runs. `on` while an entry serves this engine, with the host a device
 * dials (the name, with the port unless it is 443) and whether the engine added it (`ours`; one it
 * did not is removed only by hand). `command`: what a person runs by hand to add the entry, as text
 * to show. `leftover`: an entry the engine added for another of its ports, which it never removes,
 * with the command that removes it by hand. `offPending` while an add the engine made was turned
 * off before it was seen: not on yet, and not certainly off, until the engine removes it once it
 * shows or forgets it once its wait is over. Only to the owner, who alone may turn it on and off;
 * a device gets `DeviceTunnel`.
 */
export interface ShellTunnel {
  looking: boolean;
  working: boolean;
  offPending?: true;
  available: boolean;
  reason?: TunnelReason;
  on: boolean;
  host?: string;
  ours?: boolean;
  command: string;
  leftover?: { httpsPort: number; command: string };
}

/**
 * What a device is sent of Tailscale on the engine's computer: whether it is on and available.
 * `reason` is one word for every reason, there only once a look found it not available: apps tell
 * that by it from a look that failed or hasn't ended.
 */
export interface DeviceTunnel {
  on: boolean;
  available: boolean;
  reason?: "unavailable";
}

export interface Sharing {
  on: boolean;
  devices: number;
}

/**
 * A device session as `devices.list` gives it, or a machine bots work on as `machines.list` does:
 * never its token or the token's hash.
 */
export interface DeviceSummary {
  id: string;
  name: string;
  createdAt: number;
  lastSeenAt: number;
  /** Whether a socket of it is open now. */
  connected: boolean;
  /**
   * A machine's alone: two computers have connected on its join, so nothing new starts there until
   * it is removed. Absent otherwise.
   */
  twoConnected?: true;
  /**
   * A device's alone: when it last sent the engine anything but the keep-alive `ping`, since the
   * engine started; absent before then.
   */
  activeAt?: number;
  /** Only the owner on the engine's own computer sees which pairings they marked. */
  ownerDevice?: true;
  /**
   * To a device of the owner's that manages the others: this other one is marked as the owner's, and
   * the one asking may take that back (`device.owner.unmark`).
   */
  mayUnmark?: true;
  /**
   * With a team, whose it is, for someone else's than the owner's: by name, and `you` for the
   * person who asks.
   */
  person?: PersonShown;
  /** Beside `person`: who made the code it joined with, as the person who asks is told of them. */
  by?: PersonShown;
  /**
   * With a team: the engine refuses this connection the device's new name and, unless `mayRemove`
   * stands beside it, its removal.
   */
  cantChange?: true;
  /** Beside `cantChange`: another device of the person who asks, which they may remove. */
  mayRemove?: true;
  /**
   * To that owner alone: they may say the device is theirs, as it is nobody's yet. `team` with a
   * team, where that lets it do more than approve their emails.
   */
  mayMark?: "alone" | "team";
  /** Beside `mayMark`: it joined once there was a team, and is shown nothing until they say so. */
  waits?: true;
  /**
   * To that owner alone, of any device: it is an iPhone, by its address for notifications or by the
   * name its app gave it (#7085). Only beside `mayMark` from an engine before that. Its app can't
   * send an email yet.
   */
  iphone?: true;
  /**
   * Beside `iphone` and `mayMark`: whether its app has said, since the engine started, that it can show the code
   * to be marked (`connection.understands` with `markCode`).
   */
  markCode?: boolean;
}

/**
 * A code `device.code.create` made, as it answers it. `codeId` is a fresh random id, not made from
 * the code, which `device.paired` names when the code is redeemed. `host` is null for a code for
 * the engine's computer itself; `pin` is there for a code for the local network. `key` is the pin of
 * the engine's own key, for a device to check however it reaches it; an older engine gives none.
 * `waitsForMark` is there when a device that joins with it now is shown nothing until the owner
 * marks it as theirs.
 */
export interface DeviceCode {
  code: string;
  codeId: string;
  expiresAt: number;
  host: string | null;
  pin?: string;
  key?: string;
  waitsForMark?: true;
}

/**
 * A code was redeemed: its `codeId`, and the new device's id and name as `devices.list` gives them,
 * with when it paired (its `createdAt` there). Never the code.
 */
export interface DevicePaired {
  codeId: string;
  deviceId: string;
  name: string;
  pairedAt: number;
}

/**
 * A bot deleted for good has gone: its id, and where its folder went, the person's Trash or
 * deleted, as its `bot.purged` event says (none for a bot that had no folder). A copy that failed
 * goes the same way, with why, and the name of the file that stopped it when one did.
 */
export interface BotPurged {
  botId: string;
  folder?: "trash" | "deleted";
  copy?: { failure: BotFailure; file?: string };
}

/**
 * What became of one `bot.create` or `bot.duplicate`, by its command's own id (`bot.created`): made,
 * still being made, refused or failed with why (`copy` as in `BotPurged`), made and removed since,
 * or none yet. None yet is never final: the command may still arrive.
 */
export type BotCreated =
  | { state: "made"; botId: string; botSequence?: number }
  | { state: "making" }
  | { state: "refused"; refused: string; copy?: undefined }
  | { state: "refused"; copy: NonNullable<BotPurged["copy"]> }
  | { state: "removed" }
  | { state: "none" };

/**
 * A change to the person's computers a bot asked for, sent to one app of the owner's that said it
 * carries them (#3873): an action, and for one about a computer that app's own id for it. A rename
 * has the name, null for the computer's own, and its Undo the name that must still stand, `was`. An
 * add has the name the app's own list gave of a computer it finds, `found`, and where the person was
 * asked first, the `address` the app gave of it for the card. A removal has the `kind` of computer
 * it is, which says what a removal does. An app on another computer is sent `ask-add` or
 * `ask-remove` with the name the bot gave, `found`, for a removal of a computer it listed also with
 * its own id for it, `computer`, and `withdraw` with that request's own id once
 * nobody waits for it. The app decides what it does, and answers with `computers.answer`.
 */
export interface ComputersRequest {
  requestId: string;
  action: string;
  computer?: string;
  name?: string | null;
  was?: string | null;
  found?: string;
  address?: string;
  kind?: string;
}

/**
 * What a bot asked of the settings the app keeps on its own device, sent to the one app the
 * person's message came from, when it said it carries them (`appSettings`, #3873): to `read` them,
 * to `set` one to the value the bot gave, or for an Undo to `put-back` its `value` while `was`, as
 * that app keeps both, still stands. Or to `check` for an update of the app itself, or `download`
 * it. Or to `open`: to offer the person, in the chat `of`, the page where they add their key for the
 * speech service `value`, and to say what came of it. The app decides what it does, and answers with
 * `app-settings.answer`.
 */
export interface AppSettingsRequest {
  requestId: string;
  do: "read" | "set" | "put-back" | "check" | "download" | "open";
  setting?: string;
  value?: string;
  was?: string;
  /** The bot or chat whose setting it is, by its id; the chat a read is asked in. */
  of?: string;
}

/** The most characters of a device's name. */
export const DEVICE_NAME_MAX_CHARS = 60;

export { NOT_ONE_LINE };

/** A character that shows: not a space, a mark on another, or a control or format character. */
const VISIBLE = /[^\s\p{M}\p{C}\p{Z}]/u;

/**
 * A device's name: at most `DEVICE_NAME_MAX_CHARS` characters on one line (as a bot's name), with
 * at least one that shows.
 */
export function isDeviceName(value: unknown): value is string {
  if (typeof value !== "string" || [...value].length > DEVICE_NAME_MAX_CHARS) return false;
  return !NOT_ONE_LINE.test(value) && VISIBLE.test(value);
}

/** A reply while it streams: its whole text so far. It is not stored; the whole message follows. */
export interface LivePiece {
  taskId: string;
  turnId: string;
  messageId: string;
  text: string;
}

/** A turn's model didn't answer and is asked again: which attempt this is, and of how many. */
export interface TryingAgain {
  attempt: number;
  of: number;
  /** Why, in the engine's own words; absent when it is none of them. */
  reason?: "rate_limit" | "busy" | "connection";
}

export const ENGINE_PROTOCOL = 1;
export const MAX_NAME_CHARS = 256;
/** An answer to a read longer than this is not sent; the client is told it is too large. */
export const MAX_ANSWER_BYTES = 4 * 1024 * 1024;

/**
 * `owner`: only the owner's secret gives it; a device session never has it. `work`: only a work
 * code gives it, alone, to a machine bots work on; no scope table names it.
 */
export type Scope = "read" | "operate" | "manage" | "owner" | "work";

export type StreamName = { stream: "shell" } | { stream: "task"; taskId: string };

/**
 * What an app says of itself in the hello it gives a code in: `here`, whether it runs on the
 * engine's own computer, which the engine keeps for its device; and `waits`, that it can show a
 * wait for a yes. An engine without them refuses a hello with either as malformed, before it looks
 * at the code, so the app says it again without them. On a later connection a device says `here`
 * with the call `device.here`, after its welcome.
 */
export interface PairSays {
  here?: boolean;
  waits?: true;
}

export type ClientFrame =
  | { t: "hello"; protocol: number; credential: string }
  /** A one-time code the owner made, exchanged for a device session; `name` is the device's own. */
  | ({ t: "hello"; protocol: number; pair: { code: string; name: string } } & PairSays)
  /** A work code, exchanged for a session with `work` alone; `name` is the machine's own. */
  | { t: "hello"; protocol: number; join: { code: string; name: string } }
  /**
   * `since`, after a welcome that has `repeatsSince`, on a command sent again after its connection
   * ended: the last sequence the app's shell had as the person pressed. One the engine never had is
   * refused once what it sets was changed after that.
   */
  | { t: "command"; id: string; kind: string; payload: Payload; since?: number }
  /** Answered by `answer`; it never changes anything. */
  | { t: "read"; id: string; kind: string; payload: Payload }
  /** Answered by `answer`, at once; it changes something outside the record. */
  | { t: "call"; id: string; kind: string; payload: Payload }
  /**
   * `after` is a sequence the client already holds, of a task stream; the shell is sent whole. A
   * task's snapshot has up to `limit` newest messages (`FOLLOW_PAGE` by default and at most),
   * and always its turns at work and its open requests.
   */
  /**
   * With `botTeams`, after a welcome that has it, each shell carries the bot teams too, and with
   * `apps` the apps. Echo `appsStay` to include saved apps without a bot.
   * With `changes`, after a welcome that has `shellChanges`, the first shell is
   * whole and each later one has only the tasks that changed (`ShellChanges`). A follow sent again
   * starts with a whole one.
   * With `holds` too, after a welcome that has `shellMarks`, each shell carries `marks`. `holds` is
   * the marks of the tasks the client holds from an earlier connection, in their order, empty for
   * none: the first shell then has only what changed since.
   * With `pages` too, after a welcome that has `shellPages`, the first shell lists the newest tasks
   * and those that can't wait, and `more` asks for the next ones (`more` of the shell). `pages` is
   * the tasks the client has open: one of these the first shell doesn't list is gone.
   */
  | {
      t: "follow";
      stream: "shell";
      botTeams?: true;
      apps?: true;
      appsStay?: true;
      widgets?: true;
      changes?: true;
      holds?: string;
      pages?: string[];
    }
  | { t: "follow"; stream: "task"; taskId: string; after?: number; limit?: number }
  | ({ t: "unfollow" } & StreamName)
  | { t: "ping" }
  /** Asks for the next tasks of a list followed with `pages`. */
  | { t: "more" }
  /** A machine bots work on leaves: its session ends, as `machine.remove` ends it. */
  | { t: "leave" }
  /** Only on a machine's session: what it says of the turns it runs (`remote.ts` reads `body`). */
  | { t: "work"; body: Payload };

/** `revoked`: sent to a device's open socket when its session is revoked, then it closes. */
export type RefusedReason = "protocol" | "credential" | "malformed" | "revoked";

/**
 * What a refusal is about, beside its sentence, for a client to act on: `active-run`, a task that
 * has a turn running or a question open, which `task.archive` without `stop` leaves alone;
 * `undo-blocked`, an Undo on a bot's routine line that something made since is in the way of, which
 * works again once that is deleted, so the line keeps its Undo; `undo-unfinished`, an Undo of a
 * bot's own setting whose file or record failed, which may work when pressed again, so its line
 * keeps Undo too; `undo-unknown`, an Undo whose answer never came, so it may have gone through: its
 * sentence stands by itself, and pressing again is safe. A client reads this, never the sentence; one that knows no kind reads the
 * sentence as before.
 */
export type ConnectionRefusal =
  | "group-unavailable"
  | "account-mismatch"
  | "identity-unavailable"
  // A fresh Connect verified the subject of an account already kept.
  | "already-connected"
  // Consent came back with no permission a bot could use. Both keep an older client's sentence.
  | "nothing-granted";
export type RefusalKind =
  | "active-run"
  // A delete whose `seen` is older than a message there: nothing was deleted, and its app asks again.
  | "new-messages"
  // A removed bot whose purge would take apps its question didn't tell of: it goes back on the list.
  | "bot-kept"
  | "undo-blocked"
  // Restoring an action removed by ask_again would exceed this bot's Always allow limit.
  | "undo-rules-full"
  | "undo-unfinished"
  | "undo-unknown"
  // A bot has its own skill of a shared one's name: asked again with `archiveOwn`, it gives way.
  | "own-skill"
  // A record of an app is not as the write has it: the result carries `recordId` and `record`.
  | "app-record-changed"
  // A bot's weekly limit is reached: the result carries `weekLimit` (`WeekLimitRefused`).
  | "week-limit"
  // A Stop that reached its bot and isn't in the record yet, so a restart can lose it.
  | "unconfirmed"
  | ConnectionRefusal;
export function isConnectionRefusal(kind: unknown): kind is ConnectionRefusal {
  return (
    kind === "group-unavailable" ||
    kind === "account-mismatch" ||
    kind === "identity-unavailable" ||
    kind === "already-connected" ||
    kind === "nothing-granted"
  );
}

export type ServerFrame =
  | {
      t: "welcome";
      /** This owner can see account grants and change them with grant.set. */
      connections?: true;
      /**
       * `connection.log` with no account gives that owner bots' tries on one that isn't connected
       * (`UnknownAccess`): an engine without it refuses the read, and an app doesn't ask.
       */
      unknownAccounts?: true;
      /**
       * Only to the owner on the engine's own computer, even with no account: the groups a new
       * sign-in may ask for (none when sign-in is off) and whether a saved account can be
       * disconnected (`connection.disconnect.ask`). Absent from an engine from before it.
       */
      google?: GoogleOffer;
      /**
       * The last event this record had when private answers were changed to "Answered". Absent
       * where none were. An app that keeps chats of an engine lets go of them once this is
       * another number than it was.
       */
      wordsRemoved?: number;
      replyQuotes?: true;
      /** A quote may say `tags`: an app counts the old way for an engine without it. */
      quoteTags?: true;
      /** `agent.sign-in.away` accepts an app's `attempt`, which alone names it for its starter's stop. */
      signInAttempts?: true;
      /** `device.push.set` takes `offKinds`: an engine without it refuses the whole set. */
      pushKinds?: true;
      pushOffUntil?: true;
      /** And `botCode`: an engine without it refuses the whole set too. */
      pushBotCode?: true;
      /** Can read and push the device's widgets. */
      pushWidgets?: true;
      /** Accepts activityStart on device.push.set, and device.activity.set. */
      pushActivities?: true;
      /**
       * A deleted routine is kept for an hour and `checkin.restore` puts it back: an app deletes at
       * once with Undo. An engine without it deletes for good, and an app confirms first.
       */
      routineRestore?: true;
      /** A message a used-up plan stopped can go again at the reset (`message.at-reset`). */
      sendsAtReset?: true;
      /**
       * A message sent again (`message.send`'s `again`, `message.at-reset`) takes along all the
       * person said into its run (`saidInto`). An engine without this sends the first one alone.
       */
      sendsRunAgain?: true;
      /** Create receipts can be read and updates and removals honour ifChange. */
      routineGuards?: true;
      /** A person can schedule a message in a bot team's own chat (`checkin.team.create`). */
      teamRoutines?: true;
      routineSkip?: true;
      /** A `command` sent again takes `since`. An engine without it refuses the whole frame. */
      repeatsSince?: true;
      /** A bot here has `check_bot`, so one can be asked to fix what Get help found. */
      checksBots?: true;
      /**
       * A call can be started here (`call.start`) and said in (`call` on `message.send`). An app
       * offers a call only after this welcome. An engine with calls off leaves it out, refuses a
       * start, and still takes `call.end`, `call.heard` and `call.feedback` for one from before.
       */
      calls?: true;
      /**
       * `checkin.create` and `checkin.update` take a brief's `purpose`, `reads` and `deliver`, and
       * routines carry them. An engine without it ignores them and makes a plain routine, so an app
       * offers a brief only after this.
       */
      briefs?: true;
      /** Brief routines can stay in a chosen chat and respect `deliver.phone: false`. */
      briefRoutines?: true;
      /**
       * `checkin.create` and `checkin.update` take `files`, the ids of the files each run is given,
       * and `checkin.files` says which a chat has. An engine without it ignores them, so an app
       * offers a routine's files only after this.
       */
      routineFiles?: true;
      /**
       * `checkin.create` and `checkin.update` take a `proposal`, the card of a proposed brief they
       * were pressed on, and write its receipt on its line or refuse whole. An engine without it
       * ignores one, so an app offers a proposal's Turn on and Save change only after this.
       */
      proposalReceipts?: true;
      /**
       * A person's reply to a page gives the bot that page's id, and the bot's next page can name
       * the one it revises. Without it a bot can't answer edits marked on a page with a revision of
       * it, so an app offers marking them only after this.
       */
      pageRevisions?: true;
      /**
       * `bot.update` takes an `edit` (`BotEdit`). An engine without it ignores one, so an app sends
       * it a changed list whole.
       */
      botEdits?: true;
      /** bot.reference.add and bot.references check an import's creation receipt. */
      importFileTarget?: true;
      /**
       * bot.reference.add takes a name in any language, with spaces and signs. An engine without it
       * refuses all but a plain one, so an app gives it that.
       */
      givenNames?: true;
      /**
       * `bot.update` takes `askFirst`. `tools` are the engine's own a bot can ask about, by name;
       * `on` says for a bot on each agent program whether it can ask about those (`own`), the
       * connected ones its `tools` list (`connected`), running commands (`shell`) and going online
       * (`web`). A program not there can't, and an engine from before lists neither of the last two.
       */
      askFirst?: { tools: string[]; on: Readonly<Record<string, readonly AskKind[]>> };
      /**
       * `message.send` takes `queue: true`: the message waits for a turn of its own even beside a
       * running turn that takes one. An engine without it ignores `queue` and steers, so an app
       * offers to queue beside such a turn only after this.
       */
      queueSends?: true;
      /**
       * `message.send` takes `asRun`, a failed turn of the task: sent only while the bot works where
       * that turn ran, on its subscription. An engine without it ignores `asRun` and runs the message
       * wherever the bot is now, so an app that needs that held sends it nothing.
       */
      sendsAsRun?: true;
      /** Checks the original bot on Duplicate and each Export read. */
      copySource?: true;
      /** A message sent with retryOn runs only on the named computer and subscription. */
      retryTargets?: true;
      /** Protected, individually cancellable skill questions on agent.ask. */
      skillSamples?: true;
      /**
       * A person's message that waits for a run goes on the computer, subscription and model its bot
       * had as it was sent, or asks (`Turn.meantFor`, answered with `queued.send-with`). An engine
       * without it runs it on whatever the bot has by then, so an app says nothing of it there.
       */
      waitsAsSent?: true;
      /**
       * It takes `task.handTo`: a person's message sent from a task straight to another bot, with
       * words and links. An app offers that only after this; an engine without it refuses the
       * command. What else such a message may carry is told inside, as `files: true` will be:
       * an app sends nothing the engine has not said it takes.
       */
      handTo?: { files?: true };
      branchTask?: true;
      /**
       * It keeps bot teams: the `botTeam.*` commands, and a shell that carries them to a client that
       * asks (`follow`). An app lists its Bot teams page only after this. What else a team can do is
       * told inside: `proposals`, that a bot can propose one, and `botTeam.create` and
       * `botTeam.update` take the `proposal` they were reviewed from and write its receipt or refuse
       * whole; `open`, that a team can talk in the open (`BotTeamRoute`), and `pause`, that a
       * helper can wait without changing who is on the team.
       */
      botTeams?: { proposals?: true; open?: true; pause?: true };
      /** It lists the deleted bots that can come back (`bots.removed`), for Put back in Settings. */
      putsBack?: true;
      /** It keeps apps: the `app.*` commands and reads, and a shell that carries them (`follow`). */
      apps?: true;
      /** Deleting a bot keeps its saved apps. */
      appsStay?: true;
      widgets?: true;
      pageEdits?: true;
      /** It sends a client that asks (`follow` with `changes`) only the tasks that changed. */
      shellChanges?: true;
      /** It marks each task for a client that says what it `holds`, and sends it only the others. */
      shellMarks?: true;
      /**
       * `task.history` takes `below`, a message's ordinal, in place of `before`: the page after it,
       * with `later` and `through`. An engine without it refuses that read.
       */
      historyBelow?: true;
      /** It sends the list a part at a time to a client that asks (`follow` with `pages`). */
      shellPages?: true;
      /** This connection may ask for `skills.inventory`. */
      skillInventory?: true;
      /** This connection may read the skills bots share (`library.*`), and change them with `manage`. */
      library?: true;
      /**
       * It also takes `archiveOwn`, `library.undo`, `library.files` and an edit from a bot's copy.
       * An app offers what needs them only after this.
       */
      libraryOwn?: true;
      /** A paired manager can approve and revoke this Mac's computer use. */
      macComputer?: true;
      /** The Mac accepts grants but has no remote screen or input. */
      macAccessOnly?: true;
      /**
       * To a connection that may change Mac access: each task with a yes of its own says so
       * (`mayUseMac`), and `computer.task.end` ends one.
       */
      macTaskAccess?: true;
      /** A paired manager can watch the engine's virtual display without sending input. */
      virtualScreen?: true;
      /**
       * To a device on the engine's own computer, which has no host a phone could use:
       * `device.code.create` takes `phone: true`, and makes a code for a host that a phone can.
       */
      phoneCodes?: true;
      protocol: number;
      engineId: string;
      startId: string;
      version: string;
      scopes: Scope[];
      /** Only in the answer to a `pair` hello: the session's token, which the engine keeps only hashed. */
      device?: { id: string; token: string };
      /** Only in the answer to a `join` hello, as `device` is to a `pair`. */
      machine?: { id: string; token: string };
      /**
       * The computer the engine runs on: its name, its operating system with the version, and its
       * processor architecture. For an app to say which computer it is connected to; absent when
       * the engine was not told. `withApp` on the desktop app's own engine, which runs only while
       * Clawtrate is open there: the same computer may have another that runs in the background.
       */
      computer?: { host: string; os: string; arch: string; withApp?: true };
      /**
       * Only to a device that came in over the local network: the port the engine listens on there,
       * the pin of its key, and every private address of the computer now, the first the one a link
       * names; and `name`, the computer's own name there (`studio.local`), where it has one. A device
       * dials another address, or that name, when one stops answering.
       */
      lan?: { port: number; pin: string; addresses: string[]; name?: string };
      /**
       * The pin of the engine's own key, whatever way the device came in: one paired before links
       * carried it may keep it now, and reach the engine by `/key` from then on. Absent from an
       * engine that has none.
       */
      key?: string;
    }
  /**
   * The only frame to a device that gave a code from the control socket while it waits for a yes
   * from a device already connected; then `welcome`, or `join.ended` and the socket closes.
   */
  /**
   * With `command`, what the computer's administrator types there to let it in with no yes
   * (`servedCommand`), from `~`; absent when the engine isn't packaged, or its home, or both its
   * program and a launcher that leads to it, are outside the person's home, and on a Mac when its
   * account isn't an administrator.
   */
  | { t: "join.waiting"; expiresAt: number; command?: string }
  /** `declined`: a no, or sharing turned off; `expired`: no answer came in time. */
  | { t: "join.ended"; end: "declined" | "expired" }
  | {
      t: "refused";
      reason: RefusedReason;
      /** To a machine whose session has ended: this engine, and that session. */
      ended?: { engineId: string; machineId: string };
      /** With `revoked`, to a device whose person was removed: only a new invite lets them back in. */
      removed?: true;
      /**
       * With `credential`, to a device whose code is right and still good: it needs a yes, no device
       * may give one, and the bots' account isn't an administrator, who could let it in with the
       * command of `join.waiting`. Never from an engine that has none.
       */
      nobody?: true;
    }
  | {
      t: "result";
      id: string;
      ok: true;
      committed: boolean;
      sequence: number;
      made: string[];
      /**
       * When the engine took the command; a repeat under its id is answered with the first one's.
       * A bot `bot.create` made has it as its `createdAt`, which a bot made later under the same
       * id never has. Absent from an engine before it.
       */
      at?: number;
      /**
       * For `checkin.run`: whether it sent the routine's message or was skipped as its last run
       * hadn't finished. Absent for any other run's status, once a repeat's events are no longer
       * kept, and from an engine before it.
       */
      runOutcome?: "sent" | "skipped-busy";
    }
  /**
   * A refused command. `taskId`, when it was refused for one task it named (a link of
   * `message.send` that cannot be made), is that task's id as the command sent it. `kind`, when the
   * refusal is one a client acts on (`RefusalKind`).
   */
  | {
      t: "result";
      id: string;
      ok: false;
      reason: string;
      taskId?: string;
      kind?: RefusalKind;
      /** With `week-limit`: what the box needs. */
      weekLimit?: WeekLimitRefused;
      /** The brief that prevented a second create in this chat, if still there. */
      briefId?: string;
      /** For readers with `app-record-changed`: the record's id, and what it is now, null for one removed. */
      recordId?: string;
      record?: AppRecord | null;
    }
  | { t: "answer"; id: string; ok: true; value: unknown }
  /**
   * `connectionId`: with `already-connected`, the id of the account row already kept. `botIds`: with
   * `own-skill`, the bots that have one. `oldest`: with `ANSWER_TOO_LARGE` for a page of
   * `task.history`, the id of its newest message, too large alone: the page before is read from it.
   * For a page read with `below`, `through` is the ordinal to continue from.
   */
  | {
      t: "answer";
      id: string;
      ok: false;
      reason: string;
      kind?: string;
      connectionId?: string;
      botIds?: string[];
      oldest?: string;
      through?: number;
    }
  /**
   * With `changed`, `tasks` holds only the tasks that changed since the shell before it. `marks`
   * has `MARK_CHARS` characters for each of `tasks`, to a client that follows with `holds`. `more`,
   * to one that follows with `pages`, is in the first shell and in each that answers a `more`: true
   * while there are tasks it was not sent. Until then `changed` is about those it was sent.
   */
  | ({ t: "shell"; changed?: ShellChanges; marks?: string; more?: boolean } & Shell)
  | { t: "task.events"; taskId: string; events: StoredEvent[] }
  | {
      t: "task.snapshot";
      taskId: string;
      sequence: number;
      task: Task | null;
      messages: Message[];
      turns: Turn[];
      items: WorkItem[];
      requests: AgentRequest[];
      earlier: boolean;
      /**
       * The person's own messages older than `messages` that still wait for their turn, in their
       * order. Absent with none, and from an engine from before them.
       */
      waits?: Message[];
      /** The calls of the messages it carries, and any call on; absent from an engine before calls. */
      calls?: Call[];
      /** The older messages the app holds are still current. */
      upToDate?: true;
    }
  | ({ t: "task.live" } & LivePiece)
  | { t: "task.trying-again"; taskId: string; turnId: string; trying: TryingAgain | null }
  /**
   * A code was redeemed, sent as it happens to every connection that follows the shell and holds
   * `manage` (the owner's among them), never to the device that paired. Not kept: a client not
   * connected then reads `devices.list`.
   */
  | ({ t: "device.paired" } & DevicePaired)
  /**
   * A bot's purge has settled, sent to the connections `device.paired` goes to, before the shell
   * that no longer lists the bot. Not kept: a client not connected then learns only that it went.
   */
  | ({ t: "bot.purged" } & BotPurged)
  /**
   * To the device that asked to be marked as the owner's own (`device.owner.ask`), on each of its
   * connections: how its request ended. Never with its code.
   */
  | {
      t: "device.mark.ended";
      end: "marked" | "declined" | "failed" | "gone" | "expired" | "wrong" | "replaced";
    }
  /**
   * A device was marked as the owner's own: to the connections of each other device marked as
   * theirs. One not connected then is sent it after its next `welcome`, for each device still
   * marked, as far as the accounts' access log says; so it can come twice. `app`: the owner's app
   * is connected on the engine's own computer, where a mark is taken back.
   */
  | { t: "device.marked"; deviceId: string; name: string; app: boolean }
  /**
   * With a team, a device joined as someone here, by a code `by` made: to the connections of each
   * other device of theirs. One not connected then is sent it after its next `welcome`, for each
   * that joined since it was last seen and is still here; so it can come twice.
   */
  | { t: "device.joined"; deviceId: string; name: string; by: PersonShown }
  /**
   * With a team, the other devices here of the person whose device this is, by id: after its
   * `welcome`, and once any device has ended. What an app says of one that isn't among them goes.
   */
  | { t: "device.others"; deviceIds: string[] }
  /** Only to the one connection asked: never kept, never sent again (`computer-requests.ts`). */
  | ({ t: "computers.request" } & ComputersRequest)
  /** The same way, to the one app the person's message came from (`app-settings.ts`). */
  | ({ t: "app-settings.request" } & AppSettingsRequest)
  | { t: "pong" }
  /**
   * A piece of the text of a long frame, only to an app that joins them (`connection.understands`
   * with `parts`): they come in order with nothing between them, and the one with `last` ends it.
   */
  | { t: "part"; text: string; last?: true }
  /** Only to a machine's session: what the home asks of the turns it runs there (`work.ts`). */
  | { t: "work"; body: Payload };

export class MalformedFrameError extends Error {
  override readonly name = "MalformedFrameError";
}

type Members = Record<string, unknown>;

const marks = (value: unknown): string =>
  typeof value === "string" && value.length % MARK_CHARS === 0 && /^[\w-]*$/.test(value)
    ? value
    : bad("Bad holds.");

export function decodeClientFrame(text: string): ClientFrame {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return bad("The frame is not JSON.");
  }
  if (!isObject(parsed)) return bad("A frame is an object.");
  const frame = parsed;
  switch (frame.t) {
    case "hello": {
      const way = "pair" in frame ? "pair" : "join" in frame ? "join" : undefined;
      const says = way === "pair" ? pairSays(frame) : {};
      if (way === undefined) {
        exactKeys(frame, ["t", "protocol", "credential"]);
        if (typeof frame.protocol !== "number") return bad("Bad protocol.");
        return { t: "hello", protocol: frame.protocol, credential: string(frame.credential) };
      }
      exactKeys(frame, ["t", "protocol", way, ...Object.keys(says)]);
      if (typeof frame.protocol !== "number") return bad("Bad protocol.");
      const given = frame[way];
      if (!isObject(given)) return bad(`Bad ${way}.`);
      exactKeys(given, ["code", "name"]);
      if (!isDeviceName(given.name)) return bad("Bad device name.");
      const code = { code: name(given.code), name: given.name };
      return way === "pair"
        ? { t: "hello", protocol: frame.protocol, pair: code, ...says }
        : { t: "hello", protocol: frame.protocol, join: code };
    }
    case "command":
    case "read":
    case "call": {
      const again = frame.t === "command" && "since" in frame;
      exactKeys(frame, ["t", "id", "kind", "payload", ...(again ? ["since"] : [])]);
      if (!isObject(frame.payload)) return bad("A payload is an object.");
      return {
        ...{ t: frame.t, id: name(frame.id), kind: name(frame.kind), payload: frame.payload },
        ...(again && { since: count(frame.since, 0, "Bad since.") }),
      };
    }
    case "follow": {
      if (frame.stream === "shell") {
        const asks = {
          ...(frame.botTeams === true && { botTeams: true as const }),
          ...(frame.apps === true && { apps: true as const }),
          ...(frame.appsStay === true && { appsStay: true as const }),
          ...(frame.widgets === true && { widgets: true as const }),
          ...(frame.changes === true && { changes: true as const }),
          ...(frame.changes === true && "holds" in frame && { holds: marks(frame.holds) }),
          ...(frame.changes === true && "pages" in frame && { pages: names(frame.pages) }),
        };
        exactKeys(frame, ["t", "stream", ...Object.keys(asks)]);
        return { t: "follow", stream: "shell", ...asks };
      }
      const optional = ["after", "limit"].filter((key) => key in frame);
      exactKeys(frame, ["t", "stream", "taskId", ...optional]);
      const followed: ClientFrame = {
        t: "follow",
        stream: taskStream(frame),
        taskId: name(frame.taskId),
      };
      if ("after" in frame) followed.after = count(frame.after, 0, "Bad after.");
      if ("limit" in frame) followed.limit = count(frame.limit, 1, "Bad limit.");
      return followed;
    }
    case "unfollow":
      if (frame.stream === "shell") {
        exactKeys(frame, ["t", "stream"]);
        return { t: "unfollow", stream: "shell" };
      }
      exactKeys(frame, ["t", "stream", "taskId"]);
      return { t: "unfollow", stream: taskStream(frame), taskId: name(frame.taskId) };
    case "ping":
    case "more":
    case "leave":
      exactKeys(frame, ["t"]);
      return { t: frame.t };
    case "work":
      exactKeys(frame, ["t", "body"]);
      if (!isObject(frame.body)) return bad("A body is an object.");
      return { t: "work", body: frame.body };
    default:
      return bad("Unknown frame.");
  }
}

function isObject(value: unknown): value is Members {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The keys of `PairSays` a hello with a code carries, as given. */
function pairSays(frame: Members): PairSays {
  const says: PairSays = {};
  if (Object.hasOwn(frame, "here")) {
    if (typeof frame.here !== "boolean") return bad("Bad here.");
    says.here = frame.here;
  }
  if (Object.hasOwn(frame, "waits")) {
    if (frame.waits !== true) return bad("Bad waits.");
    says.waits = true;
  }
  return says;
}

function exactKeys(frame: Members, keys: readonly string[]): void {
  const present = Object.keys(frame);
  if (present.length !== keys.length || !keys.every((key) => Object.hasOwn(frame, key))) {
    bad("The frame has missing or extra fields.");
  }
}

function taskStream(frame: Members): "task" {
  return frame.stream === "task" ? "task" : bad("Unknown stream.");
}

function count(value: unknown, min: number, message: string): number {
  return Number.isSafeInteger(value) && (value as number) >= min ? (value as number) : bad(message);
}

function string(value: unknown): string {
  return typeof value === "string" ? value : bad("Expected text.");
}

/** An id or a kind: text, not empty, not long. */
function name(value: unknown): string {
  const text = string(value);
  return text !== "" && text.length <= MAX_NAME_CHARS ? text : bad("Bad id or kind.");
}

function names(value: unknown): string[] {
  return Array.isArray(value) ? value.map(name) : bad("Bad list of ids.");
}

function bad(message: string): never {
  throw new MalformedFrameError(message);
}

export {
  PLACE_LABELS,
  placeAddress,
  parsePlaceAddress,
  type PlaceLink,
  type PlaceTarget,
  parseSettingAddress,
  settingAddress,
  SETTING_LABELS,
  type SettingLink,
} from "./setting-link.ts";
