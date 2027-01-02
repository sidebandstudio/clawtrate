import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isDeepStrictEqual } from "node:util";
import { folderHolds } from "./retry.ts";
import {
  atStart,
  mayGoAgain,
  pastLimit,
  PROGRAM_ENDED_WAIT_MS,
  ranFor,
  startsLater,
  waitedToStart,
} from "./recovery.ts";
import { awakeTime } from "./awake.ts";
import { runsFast } from "./runs-fast.ts";
import { isAbsolute, join, sep } from "node:path";
import {
  asksHeld,
  cleanText,
  ProgramEndedError,
  ProgramNotFoundError,
  notHeldLine,
  notAsked,
  ProgramNeedsError,
  programNeedsLine,
  RULES_ENFORCED,
  isAboutServer,
  ruleKind,
  RulesNotHeldError,
  RulesNotTakenError,
  CantAnswerOnlyError,
  AsksNotYetError,
  CantAskEveryTimeError,
  folderChangedLine,
  FolderSettingsError,
  settingsRefusalText,
  serverForm,
  SignInNeededError,
  asksNotYet,
  NotTakenError,
  TOOL_SERVER_NAME,
  unenforced,
  untriedLine,
  UnansweredError,
  UntriedVersionError,
  type AgentAdapter,
  type AgentCapabilities,
  type BotRules,
  type AgentEvent,
  type AgentSession,
  type MessageEvent,
  type NoticeEvent,
  type OpenSessionInput,
  type PermissionMode,
  type RequestAnswer,
  type SessionEvent,
  type ToolServer,
  type TurnChoice,
  type TurnFailure,
  type TurnLink,
} from "@clawtrate/agents";
import { entryFor, type KeptModel } from "../agents/models.ts";
import type { EngineRecord } from "../record.ts";
import {
  checkHome as homeChecked,
  homeChangedLine,
  subscriptionName,
} from "../subscriptions/record.ts";
import {
  guardMark,
  broughtLaterNote,
  lateAnswerNote,
  ownZone,
  ROUTINE_REPLY_NOTE,
  routineRunNote,
  SPOKEN_NOTE,
  type Situation,
  type Told,
} from "../situation.ts";
import type {
  Command,
  CommitResult,
  FailureKind,
  Message,
  Payload,
  SentFor,
  StateView,
  Task,
  TaskLink,
} from "../types.ts";
import { isRefusedWrite } from "../schema.ts";
import {
  EffectDeferredError,
  EngineClosingError,
  REPORT_ID_PREFIX,
  type EffectHandler,
  type WorkerOptions,
} from "../worker.ts";
import { checkInText, fromBotText, fromOwnTaskText } from "../tools/record.ts";
import { ownWritten } from "../tools/written.ts";
import {
  changedText,
  engineGave,
  givenAfter,
  givenSaved,
  memoryFull,
  untoldAfter,
  givenText,
  madeOn,
  type GivenText,
} from "./made-on.ts";
import { refusedAccess } from "../tools/google.ts";
import { hidesPaths } from "../tools/key-review.ts";
import { briefRunText, freezeBrief, handedBrief, type RunIds } from "../briefs/state.ts";
import { worksElsewhere } from "../bots/bot.ts";
import { MISSED_GRACE_MS } from "../checkins/schedule.ts";
import { scheduledTeamOf, teamRunRefusal } from "../checkins/team-target.ts";
import { missingFolderLine, toolsReported } from "../bots/record.ts";
import { shownName, type LeftSkill } from "../bots/index.ts";
import { googleRunRefused } from "../connections/google-models.ts";
import type { lookAt } from "../bots/changes.ts";
import {
  learnedSkills,
  withSavedMain,
  skillMarks,
  skillsChanged,
  type SeenSkill,
  type SkillMarks,
} from "../bots/learned.ts";
import { givenFilesRead, type GivenReference } from "../bots/references.ts";
import {
  AGENT_NAMES,
  CHOICE_NEEDED_LINE,
  isKnown,
  ITEM_INPUT_MAX_BYTES,
  LINE_TOOL_SERVER_CHARS,
  LINE_WARNING_CHARS,
  MODEL_TEXT_MAX_CHARS,
  FREE_MODELS_CHOICE,
  isModelLimitChoice,
  RULES_CHOICE,
  SKILL_LINES_A_TURN,
  WARNING_LINES_A_TURN,
  type BotAgent,
  type ChatService,
  type ContextPart,
  type FilesRefused,
} from "../wire/frames.ts";
import { LIMITS_KEEP_MS, type LimitReads } from "../subscriptions/limit-reads.ts";
import { onlyModelLimited } from "../subscriptions/record.ts";
import { signInNeededLine, signInWithoutPluginsLine } from "../agents/installers.ts";
import { APP_GONE } from "../apps/apps.ts";
import { withQuotes, withRepliedPage } from "./quotes.ts";
import {
  canAskEveryTime,
  canAskEveryTimeNow,
  canAskFirst,
  type AgentWork,
} from "../agents/setup.ts";
import { notYetLine, notYetThere } from "../bots/ask-words.ts";
import { CANT_ASK_REFUSED, updateToAskLine } from "../devices/roles.ts";
import {
  NOT_AS_IT_RAN,
  NOT_SAVED_LINE,
  personCanSendAgain,
  runsWithoutModel,
  saysNo,
  stoppedUnsaidLine,
  stopReaches,
  limitReaches,
  movedSince,
  subscriptionLeft,
  whyNotRunnable,
} from "./commands.ts";
import { accountsLeftOut, missesAccounts, repliesGiven, willAskForWords } from "./speaker.ts";
import { prepareReports } from "../bots/hold-windows.ts";
import { commandsReported, runsCommand } from "../bots/agent-commands.ts";
import {
  changeNamer,
  fileChangeTitle,
  ITEM_CHANGES_MAX,
  parses,
  type ChangeNamer,
  type NamedReport,
} from "./changes.ts";
import type { ReplyFiles } from "../tools/reply-files.ts";
import type { TaskFiles } from "./files.ts";
import type { UsageReading } from "./usage.ts";
import { chatNoteText, taskHistory } from "./chat-note.ts";
import { briefHandoff, fitLateReplies } from "./handoff.ts";
import { requestFilesText } from "./request-files.ts";
import { TaskAnswer } from "./task-result.ts";
import type { ChatReadOf } from "@clawtrate/core/chat-service";
import type { LimitedInput, LimitedTurn } from "../chat/limited.ts";
import { withoutAsks } from "../chat/reading.ts";
import {
  CANT_ONLY_ANSWER,
  CANT_USE_SIGN_IN,
  CANT_WORK,
  noteBlockedFile,
  ONLY_ANSWERS_HERE,
  notOpenedLine,
  WORK_OFF,
} from "../chat/work.ts";
import type { Live } from "./live.ts";
import { LIMIT_SAID_FROM_MS, type LimitNear } from "./limit-near.ts";
import type { LoadingTasks } from "./loading.ts";
import {
  cutOffLine,
  FilesNotSentError,
  KEPT_A_TURN,
  MACHINE_GONE,
  MachineGoneError,
  REMOTE_TURNS_OFF,
  RulesNotHeldThereError,
  SENT_TOO_MUCH,
  type MachineHub,
} from "../remote.ts";

/** A task's agent session is closed after this long without a turn. */
export const SESSION_IDLE_MS = 10 * 60_000;
/**
 * `close()` waits this long for sessions still opening, then gives up on them. One that opens
 * after the close began is closed at once and its turn is not started.
 */
export const SESSION_OPEN_WAIT_MS = 10_000;
/** While a turn runs, how long it has worked is checked against the engine's limit this often. */
export const TURN_LIMIT_CHECK_MS = 5000;
/** A check later than this has the computer asked whether it slept: a busy one is late as well. */
const LATE_CHECK_MS = 1000;
/** While a reply or a thought streams, the record is written at most this often. */
export const STREAM_WRITE_MS = 2000;
/** What the record refused to write is tried again this often. */
export const WRITE_AGAIN_MS = 1000;
/** What waited is written this many reports at a time, so the engine does other work between. */
export const SAVED_AT_ONCE = 50;
/** What waits for the record to take it, of all runs together, is at most this long, in bytes. */
export const UNSAVED_MAX_BYTES = 16 * 1024 * 1024;
/** A handoff is already committed. Give the program this long to identify its completed call. */
const HANDOFF_RECEIPT_MS = 2000;
/** How a program names a tool of the engine's own server, before the tool's own name. */
const ENGINE_TOOLS = `mcp__${TOOL_SERVER_NAME}__`;
/** A task's line when its agent's conversation could not go on and nothing could be carried over. */
export const FRESH_CONVERSATION_LINE =
  "The earlier conversation could not be continued, so this one starts fresh.";
const agentNames: Readonly<Record<string, string | undefined>> = AGENT_NAMES;
/** A task's line when its agent's new conversation was handed the conversation so far. */
/** Why a turn ended when its program didn't confirm a Stop. */
export const STOP_UNCONFIRMED =
  "The bot's program didn't confirm the stop, so its session was closed.";
/** Why a turn on a machine ended when the machine didn't confirm a steer or an answer. */
export const INPUT_UNCONFIRMED =
  "The machine this bot works on didn't confirm it took that, so the run was stopped. Nothing was sent again.";
/** How long a chat's next run waits at most for a message that comes back from the one before. */
export const RETURNED_WAIT_MS = 5_000;
/** A Stop that hasn't ended its turn in this long is taken as not confirmed. */
export const STOP_CONFIRM_MS = 30_000;

export const carriedOnLine = (agent: string): string =>
  `Continued on ${agentNames[agent] ?? agent} with the conversation so far.`;
/** The same for a chat brought over that began anew (`import/anew.ts`), `bot` being its bot's name. */
export const begunAnewLine = (bot: string): string =>
  `${bot} starts a new conversation here. It knows what you wrote, and can read the rest of this chat when you ask.`;
/**
 * A failed turn's line when its conversation is too long for its agent and the turn did not go on
 * by itself: whether the task's next message can carry on from what was said, or a new task has to.
 */
export const tooLongLine = (agent: string, carriesOn: boolean): string => {
  const name = agentNames[agent] ?? agent;
  return carriesOn
    ? `This conversation got too long for ${name}. ` +
        "Your next message carries on from what was said so far."
    : `This conversation is too long for ${name} to go on. ` +
        "Start a new task; this one stays as it is.";
};
/** The most a failed turn keeps of the words of its failure, on one line. */
export const FAILURE_TEXT_MAX_CHARS = 300;
/** A path on this computer or another: from a root, a drive or a home folder, to its end. */
const PATH = /(?:[A-Za-z]:[\\/]|~[\\/]|(?<![\w.])\/)[^\s"'`<>|,;]+/gu;

/**
 * What a failed turn keeps of its failure's words, which can be a program's own: a path in them
 * named only as one, on one line, cut to `FAILURE_TEXT_MAX_CHARS`; null when nothing is left.
 */
function failureText(
  message: string | undefined,
  max: number = FAILURE_TEXT_MAX_CHARS,
): string | null {
  if (message === undefined) return null;
  const text = cleanText(message.replace(PATH, "[a path]"), max);
  return text === "" ? null : text;
}

/**
 * A turn's failure when the agent's program would not run its model, effort or speed. `again` is
 * for the person who wrote its message: nobody has a routine's or another bot's to send.
 */
export const modelRefusedLine = (again: boolean): string =>
  `The agent would not run this model or effort. Pick another one${again ? " and send again" : ""}.`;
export const MODEL_REFUSED_LINE = modelRefusedLine(true);

/** How many times a turn resolves its bot while the record keeps changing under it. */
export const RESOLVE_TRIES = 3;

/** Why a turn did not start: the program of `agent` can't hold the rules `cannot` names. */
export const rulesNotHeldLine = (agent: string, cannot: readonly string[]): string =>
  notHeldLine(AGENT_NAMES[agent as BotAgent] ?? agent, cannot);

/**
 * Why a turn's message wasn't sent, or its run ended (`left`): the program of `agent` doesn't run by
 * the rules of asking first. `bot`, only for the person who wrote its message: what to do about it.
 */
const rulesNotTakenLine = (agent: string, left: boolean, bot: string | undefined): string => {
  const [what, next] = left
    ? ["stopped following the rules for Ask before changes, so this run ended", "Send your message"]
    : ["didn't take the rules for Ask before changes, so nothing was sent", "Try"];
  // Its rules go by its hooks.
  const why = agent === "codex" && !left ? " Its hooks may be switched off." : "";
  return (
    `${AGENT_NAMES[agent as BotAgent] ?? agent} ${what}.` +
    (bot === undefined ? "" : `${why} ${next} again, or let ${bot} run on something else.`)
  );
};

/** The same where an administrator's settings are stronger than the rules. */
const rulesOverruledLine = (agent: string, bot: string | undefined): string =>
  `An administrator's settings let ${AGENT_NAMES[agent as BotAgent] ?? agent} use a tool without ` +
  "asking, so Ask before changes doesn't work here." +
  (bot === undefined ? "" : ` Let ${bot} run on something else.`);

/**
 * Why a run ended: the program of `agent` did something it hadn't put to the engine. `person`: a
 * person wrote its message, and can send it again.
 */
const notCheckedLine = (agent: string, person: boolean): string => {
  const name = AGENT_NAMES[agent as BotAgent] ?? agent;
  const what = `${name} took a step without checking with Clawtrate first, so this run was stopped.`;
  return person ? `${what} Send your message again. If it happens again, update ${name}.` : what;
};

/** The same, where a tool the person added, `tool`, has the name of one of the program's own. */
const toolTwiceLine = (agent: string, tool: string, name: string, again: boolean): string =>
  `You added a tool named ${tool} to ${AGENT_NAMES[agent as BotAgent] ?? agent}, in place of its own. ` +
  `${name} can't leave it out while it asks before changes, so nothing was sent.` +
  (again ? ` Rename that tool, or let ${name} run on something else.` : "");

/** The same, where the program was still loading what the person added to it. */
const stillLoadingLine = (agent: string, again: boolean): string =>
  `${AGENT_NAMES[agent as BotAgent] ?? agent} is still loading the tools you added to it, so nothing was sent.` +
  (again ? " Try again in a moment." : "");

/** The same on the computer `there`, whose Clawtrate is too old to hold them. */
export const updateThereLine = (there: string | undefined, cannot: readonly string[]): string =>
  `This bot's rules are not enforced on ${there ?? "the computer it works on"}: ` +
  `${cannot.join(", ")}. Update Clawtrate there, then try again.`;

/** Why a turn did not start: its bot's settings kept changing as it was about to. `again` as above. */
export const settingsChangedLine = (again: boolean): string =>
  `This bot's settings changed before it could start.${again ? " Try again." : ""}`;
export const SETTINGS_CHANGED_LINE = settingsChangedLine(true);

/**
 * What a turn runs on as the record has it now, for a task: its bot's agent, subscription (its
 * agent's default when the one it names is not of its agent, as `resolveBot` takes it), model,
 * effort, speed, permissions and model choice, and the task's own model. Compared before and
 * after a bot is resolved, to tell whether any of them changed meanwhile. What a message that waited
 * was sent for, by its turn, stands in place of those the bot and task have now.
 */
function settingsOf(state: StateView, taskId: string, botId: string, turnId: string) {
  const bot = state.bot(botId);
  const task = state.task(taskId);
  if (bot === undefined || task === undefined) return undefined;
  const sent = state.sentFor(turnId);
  const row = sent === undefined ? bot : { ...bot, ...sent, modelSubscription: sent.subscription };
  const named = state.subscription(row.subscription);
  const subscription = named?.agent === row.agent ? row.subscription : row.agent;
  const { agent, model, effort, fast, permissions, modelSubscription, rules, askFirst } = row;
  return {
    agent,
    subscription,
    model,
    effort,
    fast,
    permissions,
    modelSubscription,
    taskModel: (sent ?? task).model,
    rules,
    askFirst,
  };
}

type RunSettings = ReturnType<typeof settingsOf>;

/**
 * How long until another computer is asked again whether it is signed in, while a message asks where
 * to go because it wasn't: twice as long after each look, up to the most.
 */
const HELD_LOOK_FIRST_MS = 60_000;
const HELD_LOOK_MOST_MS = 15 * 60_000;

/** What moves a bot: back to what a turn that asks was sent for, it can run there after all. */
const LETS_GO: ReadonlySet<string> = new Set(["bot.subscribed", "bot.set", "bot.relocated"]);

/** An ordinary run already set to ask can keep asking if that alone was switched off. */
function settingsMatch(before: RunSettings, now: RunSettings, keepAsking = false): boolean {
  if (keepAsking && before?.permissions === "ask" && now?.permissions === "full")
    return isDeepStrictEqual(before, { ...now, permissions: "ask" });
  return isDeepStrictEqual(before, now);
}

/** The settings of a bot as the record has them now, as the engine's resolver answers them. */
export type BotSettingsNow = Pick<
  BotSetup,
  | "agent"
  | "subscription"
  | "home"
  | "model"
  | "effort"
  | "fast"
  | "permissions"
  | "botRules"
  | "askFirst"
>;

/** Whether a resolved setup runs on exactly the settings the record has now. */
function sameSettings(resolved: BotSetup, now: BotSettingsNow | undefined): boolean {
  return (
    now !== undefined &&
    resolved.agent === now.agent &&
    (resolved.subscription ?? resolved.agent) === (now.subscription ?? now.agent) &&
    resolved.home === now.home &&
    resolved.model === now.model &&
    resolved.effort === now.effort &&
    (resolved.fast ?? false) === (now.fast ?? false) &&
    resolved.permissions === now.permissions &&
    JSON.stringify(resolved.botRules) === JSON.stringify(now.botRules) &&
    JSON.stringify(resolved.askFirst) === JSON.stringify(now.askFirst)
  );
}

/** How a bot runs: what `resolveBot` answers. */
export interface BotSetup {
  readonly folder: string;
  /** The agent kind, a key of `agents`. */
  readonly agent: string;
  /** The subscription it runs on; the agent's default when not given. */
  readonly subscription?: string;
  /** That subscription's home, which the agent's program is started with; none for a default. */
  readonly home?: string;
  readonly model?: string;
  readonly effort?: string;
  /** Its turns run in the agent's faster mode only when true. */
  readonly fast?: boolean;
  readonly permissions?: PermissionMode;
  /**
   * The runner's, for a turn that only answers, one of a message from Slack or Discord (`chat/`):
   * the turn, whose session no other turn goes on in. `instructions` are then all it is told.
   */
  readonly onlyAnswers?: string;
  /**
   * The runner's, for real work from a person's private chat (`chat/work.ts`): a session of its own
   * that asks every time, keeps to the bot's folder and has the engine's tools for that alone.
   */
  readonly forWork?: ChatService;
  /**
   * The runner's, for a turn that asks for its words (`asksForWords`): a session of its own, as one
   * the bot's other turns use may go on with what was allowed there for the session.
   */
  readonly forWords?: true;
  /** What the engine stops it from doing: its rules, held by its agent's adapter or not run. */
  readonly botRules?: BotRules;
  /** The tools it asks about before each use: held by the engine and its agent's adapter, or not run. */
  readonly askFirst?: readonly string[];
  /** The bot's own text. */
  readonly instructions: string;
  /** That text in its labelled parts, when the resolver gives them. */
  readonly parts?: readonly ContextPart[];
  /** Checked where the session opens. A change here opens a new session there (`keyOf`). */
  readonly remoteReferences?: readonly GivenReference[];
  /**
   * The bot's `AGENTS.md` where its program loads it itself, not in that text. It does so only as it
   * starts, or on Codex as a conversation begins, so the engine reads it too: a change here opens a
   * new session (`keyOf`), where Claude Code reads it again, and one on Codex is told of it.
   */
  readonly loadedInstructions?: string;
  /** The parts of its own text not known now (`givenText`): a file there could not be read. */
  readonly unread?: readonly string[];
  /** The engine's rules, which follow it. */
  readonly rules?: string;
  /** Its settings file can't be opened now, so this run gets no accounts (`bots/folder-held.ts`). */
  readonly withoutAccounts?: true;
  /** Values no event may show. */
  readonly secrets?: readonly string[];
}

/** The time and the timers the runner uses; tests pass one they move by hand. */
export interface TurnClock {
  now(): number;
  /** Time that cannot go backwards when the wall clock changes. It may pause during sleep. */
  elapsed?(): number;
  /** How long this computer was awake since it started; undefined when it can't be read. */
  awake?(): Promise<number | undefined>;
  /** How long ago it started, asleep or awake. */
  up?(): number;
  /** Calls `fn` after `ms`; what it returns cancels that. */
  after(ms: number, fn: () => void): () => void;
  /** The time zone, by its name; the system's when unset. */
  readonly timeZone?: string;
}

export interface TurnRunnerOptions {
  record: EngineRecord;
  /** When a turn's end asks its program for its plan's limits; without it none does. */
  limitReads?: LimitReads;
  /** Whether `agent` was last found with only its own free models to run; none has with it unset. */
  hasOnlyFree?: (agent: unknown) => boolean;
  agents: ReadonlyMap<string, AgentAdapter>;
  /**
   * The sign-ins of the subscriptions here (`AgentWork`): a message that waited goes to one its bot
   * has left only once a look found that very one signed in. Without it, none is held to that. One
   * for which no paid plan was named is looked at again after a run on it failed.
   */
  signIns?: Pick<AgentWork, "isSignedIn" | "lookAt"> &
    Partial<Pick<AgentWork, "lookAtUnpaid" | "ran" | "signsInByKeyHelper">>;
  /**
   * Undefined when the bot is gone; for a turn, given its task. With `current`, the engine's own
   * (`createBotResolver`): a setup it resolved is held to the record's settings for the bot now
   * before a turn begins.
   */
  resolveBot: ((
    botId: string,
    taskId?: string,
    sent?: SentFor,
  ) => Promise<BotSetup | undefined>) & {
    current?(botId: string, sent?: SentFor): BotSettingsNow | undefined;
    missing?(botId: string): string | undefined;
    /** As a turn resolves it, with nothing recorded; without it the resolver itself. */
    preview?(botId: string, taskId: string): BotSetup | undefined;
  };
  /** On Windows, what a turn waits out first: this engine's `openingWait`. */
  folderWait?: Promise<void> | undefined;
  live: Live;
  /** Told which tasks' turns wait for their program to load the person's tools. */
  loading?: LoadingTasks;
  /** Told which tasks' runs the time limit stops soon, and in how many minutes. */
  near?: LimitNear;
  clock: TurnClock;
  /** The environment an agent's program runs with. */
  env?: Readonly<Record<string, string>>;
  /** Tells each session where its bot is; without it a session gets the bot's text and rules only. */
  situation?: Situation;
  /** The engine's tools for agents; without it a session is opened with none. */
  tools?: ToolGrants;
  /** Hands the agent the files a person's message carries; without it, a turn gets none. */
  files?: TaskFiles;
  /**
   * Hands the files a bot's whole reply links in its own folder (`tools/reply-files.ts`); without
   * it, a reply is kept as written.
   */
  replyFiles?: ReplyFiles;
  /**
   * Keeps a bot's own skills where its agent's program finds them: `link` before a session of the
   * bot opens and after each of its turns. It answers what it left as it was, which the turn's task
   * is told once. Without it nothing is linked.
   */
  skills?: BotSkills;
  /**
   * All that the turn of a message from Slack or Discord is given but the message itself and its
   * pictures (`chat/limited.ts`). Without it such a turn fails.
   */
  onlyAnswers?(turn: LimitedTurn): LimitedInput;
  /**
   * Looks at a bot's own files as a turn begins, and keeps what the turn changed as it ends.
   * `outside`, before it begins, keeps what changed while no turn ran, and hands on what it saw.
   */
  changes?: {
    outside(botId: string): ReturnType<typeof lookAt>;
    look(botId: string, turnId: string, seen: ReturnType<typeof lookAt>): ReturnType<typeof lookAt>;
    keep(before: ReturnType<typeof lookAt>, turnId: string, beside: string[]): void;
  };
  /** Runs a turn on the machine it was sent for. Without it such a turn fails. */
  machines?: Pick<
    MachineHub,
    | "adapter"
    | "asksNotYet"
    | "linked"
    | "dropped"
    | "cut"
    | "carry"
    | "sendsFiles"
    | "models"
    | "canAskEveryTimeNow"
  > &
    Partial<Pick<MachineHub, "signIns" | "look">>;
  /** A machine's name now, which the line of a turn it was cut off from says. */
  machineName?(machineId: string): string | undefined;
  /**
   * Settles once no update of `agent`'s program on the engine's own computer runs, or `signal`
   * aborts, with how many have run: a turn that starts meanwhile waits for it, and one after it goes
   * on in no session from before.
   */
  updated?(agent: unknown, signal: AbortSignal): Promise<number>;
  /** The name of the engine's own computer, which the line of a program to update on it says. */
  computerName?(): string | undefined;
}

/** Why a turn bound to a machine doesn't run: it was queued with no subscription to run on there. */
export const NO_SUBSCRIPTION_THERE =
  "This message was sent with no subscription chosen to run on that machine.";

/** What the runner asks of the bots' folders about their skills. */
export interface BotSkills {
  link(
    botId: string,
    signal: AbortSignal,
    incomplete: (path: string, linked: readonly string[]) => void,
  ): readonly LeftSkill[] | Promise<readonly LeftSkill[]>;
  /**
   * Resolves true once no program of the bot's steps is left running (on Windows one told to end
   * can outlive its step), or false when `signal` stops the wait first.
   */
  ended?(botId: string, signal?: AbortSignal): Promise<boolean>;
  /** The bot's own skills now, as a turn begins and ends: one made or changed between is its. */
  read?(botId: string): ReadonlyMap<string, SeenSkill | null>;
  /**
   * Before a run's session opens: puts the skills shared with the bot in its folder, unless another
   * run of the bot is going (`beside`). Undefined when none is; it never fails a run.
   */
  place?(botId: string, turnId: string, beside: boolean): Promise<void> | undefined;
}

/**
 * A call of the engine's own tool, as its handler took it: the work item it is, its tool, and once
 * it did what it was asked, the title of the record it acted on, as the record had it then.
 */
export interface EngineCall {
  readonly turnId: string;
  readonly itemId: string;
  readonly tool: string;
  readonly title?: string;
  /** The call found what it was to make already there, and made nothing (`remember`). */
  readonly existed?: true;
  /** The call was refused before it did anything (`message_bot`). */
  readonly refused?: true;
  /** With `refused`, when it was for the message's files: why. */
  readonly refusedFiles?: FilesRefused;
  /** What a refused call's row says in place of what the bot was told (`ToolRefusal.forPerson`). */
  readonly forPerson?: string;
  /** The task the call has started, told while it still waits (`message_bot`). */
  readonly startedTaskId?: string;
}

/** The call a card or a question is for, by its work item, and the one that waits for that call. */
export type AskedCall = {
  readonly itemId?: string | undefined;
  /** `RequestEvent.within`. */
  readonly within?: string | undefined;
};

/** What the session's grant is told and keeps of its calls of the engine's tools. */
export interface GrantCalls {
  /** Told of each call its handler took with the ticket the adapter got for the call's item. */
  engineCall?: (call: EngineCall) => void;
  /** Each answer carries a receipt the adapter gives back with the done item (`redeem`). */
  receipts?: boolean;
  /** Its program sends each call with its ticket (`AgentCapabilities.engineTickets`). */
  tickets?: boolean;
  /** The session runs on a machine bots work on (`ToolContext.elsewhere`). */
  elsewhere?: boolean;
  /** That machine offers the files its bot sends: the session is given `send_file`. */
  sendsFiles?: boolean;
  /** Told as each of its calls, by its work item where known, starts and stops waiting on a person. */
  waiting?: (turnId: string, requestId: string, waits: boolean, item?: AskedCall) => void;
  /** The engine asks the person about its calls itself: its adapter is told which (`engineAsks`). */
  asks?: boolean;
  /**
   * The list its session was opened with (`OpenSessionInput.askFirst`), on a machine bots work on:
   * its program leaves these to the engine until it closes, whatever the list says meanwhile.
   */
  askFirst?: readonly string[];
  /** Its program was opened to ask before changes (`ToolContext.asksChanges`). */
  asksChanges?: boolean | "never";
  /** Real work from a person's private chat: its own few tools, for such turns alone. */
  work?: boolean;
  /** Runs `save`, a call's write of the notes `saved` to the bot's memory (`MemoryPlace.saving`). */
  saving?: (saved: readonly string[], save: () => void) => void;
}

/** What the runner asks of the engine's tool endpoint. */
export interface ToolGrants {
  /**
   * A new token for one agent session of the bot's task, with the endpoint's address; undefined
   * when the endpoint has no address. `revoke` ends it. `redeem` takes a receipt once: the call it
   * was made for, when made in `turnId`, and tells its tool the call's work item `itemId`.
   */
  grant(
    botId: string,
    taskId: string,
    calls?: GrantCalls,
  ):
    | {
        toolServer: ToolServer;
        /** With `GrantCalls.asks`: the names of the tools the engine asks about itself. */
        asks?: readonly string[];
        revoke(): void;
        redeem?(
          turnId: string,
          receipt: string,
          itemId: string,
        ): Omit<EngineCall, "itemId"> | undefined;
        /** Whether a request has come with this session's token: its program reached the tools. */
        heard?(): boolean;
        /** How many calls of the engine's tools ran for this session. */
        ran?(): number;
      }
    | undefined;
  /** Gives a person's answer to a tool call waiting on that request; false when none waits. */
  answer(turnId: string, requestId: string, answer: RequestAnswer): boolean;
}

export interface TurnRunner {
  /** For the record's worker: `turn.start` and the effects of what a person sends during a turn. */
  readonly handlers: Record<string, EffectHandler>;
  /** For the record's worker: what a person sends that puts a turn back to work (`wakes`). */
  readonly wakes: NonNullable<WorkerOptions["wakes"]>;
  /**
   * Whether the turn only waits on calls of the engine's tools that ask: it does nothing else
   * (`noteWait`), and its program itself asks nothing.
   */
  onlyAsks(turnId: string): boolean;
  /**
   * Closes every open agent session and opens no more; waits for those still opening up to
   * `SESSION_OPEN_WAIT_MS`.
   */
  close(): Promise<void>;
  /**
   * Writes now what the runs going on have shown and not written yet, and then what the runs
   * reported and the record refused, where it takes it now. It ends none of them. The engine's own
   * close asks for it in the same step in which its record stops taking commands: by `close`, which
   * comes after, nothing can be written.
   */
  save(): void;
  /**
   * A person's Stop (`turn.stop`) the record refused, as on a full disk: the run's bot is stopped
   * now, and one not begun never begins. So are the runs its `message_bot` calls started. The Stop
   * is kept until it is written, ahead of how each of them ended. False when there is nothing to
   * stop, or the engine is closing.
   */
  stopUnsaved(command: Command): boolean;
  /**
   * While `on`, a run here whose agent program ends by itself isn't ended: what ends this engine may
   * end that program first, and the next start then says that a restart stopped the run. One whose
   * program can't be started waits. Off, a run left so ends as it would have; a Stop ends it at once.
   */
  leaveEnded(on: boolean): void;
  /** Sign-ins have changed: a turn that asks where to go runs once it can on what it was sent for. */
  lookAtHeld(): void;
  /**
   * Closes the bot's open sessions, whose programs run in its folder; resolves once they have
   * closed. Windows refuses to move a folder a program is running in.
   */
  closeBot(botId: string): Promise<void>;
  /**
   * Has each task's next turn of the bot open its session anew, going on with its conversation: a
   * file its program reads as it starts has changed. A running turn goes on as it is.
   */
  reopen(botId: string): void;
  /**
   * Exclude the app's write from each running turn. A save of SKILL.md alone leaves
   * changes to the rest of the skill for the turn's Undo.
   */
  skillMoved(botId: string, name: string, main?: string): void;
  /**
   * What the bot gets when its next turn starts in the task, built as a turn builds it, with the
   * setup it runs on: the text its session opens with, in parts, and the note ahead of the turn's
   * message. Starts nothing and records nothing. Undefined when the task or its bot is gone.
   * `title`: what stands for the task's title, when it has none yet. `profile` false: for one who
   * may not see the person's profile, which the note's memory then leaves out.
   */
  preview(
    taskId: string,
    title?: string,
    profile?: boolean,
  ): Promise<{ bot: BotSetup; parts: readonly ContextPart[]; note: string } | undefined>;
}

/**
 * How a turn ended badly: as its agent's program said, or the engine's own reason. `auth_required`
 * is the agent's typed answer that the model choice it tried (`choice`) needs signing in: about that
 * choice alone, never the subscription's sign-in.
 */
type Failure =
  | TurnFailure
  | { readonly kind: "home_changed" | "choice_needed" | "machine_away"; readonly message?: string };

const FAILURE_KINDS: Record<Failure["kind"], FailureKind> = {
  home_changed: "home-changed",
  choice_needed: "choice-needed",
  machine_away: "machine-away",
  auth_required: "auth-required",
  busy: "busy",
  usage_limit: "usage-limit",
  not_found: "not-found",
  not_signed_in: "not-signed-in",
  process_ended: "process-ended",
  model_refused: "model-refused",
  no_answer: "other",
  other: "other",
};

/**
 * What the turn runs on: the task's choice over the bot's, field by field. Fast goes to the agent
 * only when the models its program last listed say the model can; `fastUnavailable` says it was
 * asked and could not be.
 */
/**
 * `there`: the agent's capabilities on the machine the bot works on, whose own list `models` then
 * is. With none said there, a fast mode is the program's own, at its own tier.
 */
function choiceFor(
  task: Task,
  bot: BotSetup,
  models: readonly KeptModel[] | null,
  there?: AgentCapabilities,
): { choice: TurnChoice; fastUnavailable: boolean } {
  const model = task.model ?? bot.model;
  const effort = task.effort ?? bot.effort;
  const asked = task.fast ?? bot.fast ?? false;
  const entry = entryFor(models, model);
  const listed = there === undefined || models !== null;
  const fast =
    asked && runsFast({ listed, fast: entry?.fast, speedOption: there?.hasSpeedOption }) === true;
  return {
    choice: {
      ...(model === undefined ? {} : { model }),
      ...(effort === undefined ? {} : { effort }),
      fast,
      ...(fast && entry?.fastTier !== undefined ? { fastTier: entry.fastTier } : {}),
    },
    fastUnavailable: asked && !fast,
  };
}

/** Whether the agent said the turn's conversation no longer fits its model. */
const isTooLong = (failure: Failure | undefined): boolean =>
  failure?.kind === "other" && failure.tooLong === true;

/** Whether the turn's failure is a rule of its bot's that its agent's program can't be held to. */
const isRulesNotHeld = (failure: Failure | undefined): boolean =>
  failure?.kind === "other" && failure.rulesNotHeld === true;

/** Whether the turn's program can't go on as its bot's folder is now. */
const isFolderChanged = (failure: Failure | undefined): boolean =>
  failure?.kind === "other" && failure.folderChanged === true;

/** What the turn's program is too old for, where that ended it; undefined where it isn't that. */
const tooOldFor = (failure: Failure): "runs" | "asks" | undefined => {
  if (failure.kind === "process_ended" && failure.tooOld === true) return "runs";
  return failure.kind === "other" && failure.tooOldToAsk === true ? "asks" : undefined;
};

/**
 * Whether the line `failureLine` has for the person who wrote says what to change first: that of an
 * administrator's settings, and that of a tool they added under a name of the program's own.
 */
const saysChange = (failure: Failure | undefined): boolean =>
  failure?.kind === "other" &&
  (failure.rulesOverruled === true ||
    (failure.rulesNotTaken === true &&
      failure.rulesLeft !== true &&
      failure.stillLoading !== true &&
      cleanText(failure.toolTwice ?? "", LINE_TOOL_SERVER_CHARS) !== ""));

/**
 * Name the agent that ran this turn even if the bot later changes subscriptions. `bot`: its name
 * now, for the person who wrote the message. `name`: the same for anyone.
 */
function failureLine(
  agent: string,
  failure: Failure | undefined,
  bot?: string,
  name = "this bot",
): string | undefined {
  if (failure?.kind === "other" && (failure.rulesNotTaken === true || failure.rulesLeft === true)) {
    if (failure.stillLoading === true) return stillLoadingLine(agent, bot !== undefined);
    const tool = cleanText(failure.toolTwice ?? "", LINE_TOOL_SERVER_CHARS);
    return tool === "" || failure.rulesLeft === true
      ? rulesNotTakenLine(agent, failure.rulesLeft === true, bot)
      : toolTwiceLine(agent, tool, name, bot !== undefined);
  }
  if (failure?.kind === "other" && failure.rulesOverruled === true)
    return rulesOverruledLine(agent, bot);
  if (failure?.kind === "other" && failure.notChecked === true)
    return notCheckedLine(agent, bot !== undefined);
  // Only of a session opened for real work.
  if (failure?.kind === "other" && failure.notKept === true) return CANT_WORK;
  // Only of one opened for an answer alone.
  if (failure?.kind === "other" && failure.notLimited === true) return CANT_ONLY_ANSWER;
  if (failure?.kind === "busy") return `${agentNames[agent] ?? "The agent"} is busy right now`;
  if (failure?.kind !== "auth_required" || !isKnown(agent)) return undefined;
  // Theirs is of the model choice alone: their own words stand.
  if (agent === "claude" || agent === "codex") return undefined;
  return failure.withoutPlugins === true
    ? signInWithoutPluginsLine(agent, name)
    : signInNeededLine(agent);
}

/** A choice that drops a model or effort the session has in force needs a session opened anew. */
const drops = (now: TurnChoice, next: TurnChoice): boolean =>
  (now.model !== undefined && next.model === undefined) ||
  (now.effort !== undefined && next.effort === undefined);

/** An ISO 8601 time that names its zone, in milliseconds; NaN for one that does not. */
const zonedTime = (text: string | undefined): number =>
  text !== undefined && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(text) ? Date.parse(text) : NaN;

/**
 * The other names a program may give the folder: with its links resolved, and on Windows the
 * system's own (long names, in their own case). One that cannot be told is left out.
 */
function otherNamesOf(folder: string): string[] {
  const resolvers =
    process.platform === "win32" ? [realpathSync, realpathSync.native] : [realpathSync];
  const names = new Set<string>();
  for (const real of resolvers) {
    try {
      names.add(real(folder));
    } catch {
      // Not to be told now.
    }
  }
  names.delete(folder);
  return [...names];
}

/** `text` as a pattern that finds it as it is. */
const exactly = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Where a path in the bot's folder plainly ends: at the end of the text, a line break or tab, or
 * one to four closing marks or stops and then a space or the end. A space alone does not end one,
 * as a name can hold a space and go on past it. A longer name past a mark is in the folder too.
 */
const PATH_END = /(?=$|[\t\n\r]|[.,;:!?'"`)\]}>]{1,4}(?:$|\s))/.source;

/**
 * Where any other path, or the folder itself, surely ends: at the end of the text or a line break
 * or tab, after at most four closing marks or stops; on Windows also before a character no name
 * there holds. A name can hold a mark and a space, so a longer one past them can name a place
 * outside the folder.
 */
const SURE_END = (
  process.platform === "win32"
    ? /(?=[.,;:!?'"`)\]}>]{0,4}(?:$|[\t\n\r]|["*<>?|]))/
    : /(?=[.,;:!?'"`)\]}>]{0,4}(?:$|[\t\n\r]))/
).source;

/**
 * Where a path surely begins: at the start of the text or past a line break or tab, and on Windows
 * also past a character no name there holds. Past any other, a name can go on into it.
 */
const SURE_START = (process.platform === "win32" ? /(?<=^|[\t\n\r"*<>?|])/ : /(?<=^|[\t\n\r])/)
  .source;

/**
 * Where an absolute path plainly begins: where any path surely does (`SURE_START`), or past a space
 * or an opening mark. Past any other character it is the end of a longer path.
 */
const PATH_START = (process.platform === "win32" ? /(?<=^|[\s"'`([{<*>?|])/ : /(?<=^|[\s"'`([{<])/)
  .source;

/**
 * A pattern that finds the path `path` followed by `after`, as a whole path: an absolute one where
 * it plainly begins (`PATH_START`), any other only where it surely begins (`SURE_START`), as the
 * end of a longer name may be the same text. On Windows an absolute one is found with either
 * separator and its drive in either case, as Windows reads a path. It is found in another case
 * only where it surely ends (`SURE_END`): a folder that tells case apart can hold another entry by
 * that name, and a longer name past it would be that entry's.
 */
function pathPattern(path: string, after: string): RegExp {
  const start = isAbsolute(path) ? PATH_START : SURE_START;
  if (process.platform === "win32" && isAbsolute(path)) {
    const [drive = "", ...rest] = path.split(/[\\/]+/);
    const either = (letter: string) => `[${letter.toLowerCase()}${letter.toUpperCase()}]`;
    const parts = [exactly(drive).replace(/^[A-Za-z](?=:$)/, either), ...rest.map(exactly)];
    return new RegExp(start + parts.join("[\\\\/]+") + after, after === SURE_END ? "giu" : "gu");
  }
  return new RegExp(start + exactly(path) + after, "gu");
}

/** How many of an item's reported paths are taken out of its detail. */
const DETAIL_PATHS = 50;
/** A file-change item's detail is shown with at most this many characters. */
const DETAIL_CHARS = 2000;
/** And at most this many of the agent's are read for it. */
const DETAIL_READ_CHARS = 64_000;
/** A file-change item's detail in place of one that may name a path `withoutPaths` cannot. */
export const DETAIL_PATH_LINE = "The agent's reason is not shown, as it may name a path.";
/** A path's separator. */
const SEPARATOR = sep === "\\" ? /[\\/]/ : /\//;
/**
 * A hunk's count, as in "Hunk 1/2 failed": "Hunk", a space and one `/` between digits, after a
 * space or the start, and before a space or the end, or one to four closing marks or stops and
 * then one.
 */
const HUNK_COUNT = /(?<=^|\s)Hunk \d+\/\d+(?=$|\s|[.,;:!?'"`)\]}>]{1,4}(?:$|\s))/g;
/** The slash in an ordinary I/O error, only as whole words outside a path. */
const IO_ERROR = /(?<=^|\s)I\/O error(?=$|\s|[.,;:!?](?:$|\s))/gi;
/** Stands for a name put in, in the text `withoutPaths` keeps; as no space, nothing ends at it. */
const PUT_IN = "\0";
/**
 * What any path surely ends before (`SURE_END`): a line break or tab, and on Windows also a
 * character no name there holds.
 */
const SURE_BREAK = process.platform === "win32" ? /[\t\n\r"*<>?|]/ : /[\t\n\r]/;
/**
 * On Windows, a drive with a name past it and no separator, as in `C:notes.md`, a path in that
 * drive's own folder: a letter past no letter or digit, a colon, and anything but a space.
 */
const DRIVE_PATH = process.platform === "win32" ? /(?<![\p{L}\p{N}])[A-Za-z]:(?=\S)/u : undefined;
/**
 * On POSIX, where a `\` is part of a name, a drive's root or a network path's as Windows writes
 * them with one, as in `C:\Users` or `\\server\share`: another path.
 */
const WINDOWS_ROOT = process.platform === "win32" ? undefined : /[A-Za-z]:\\|\\\\/;

/**
 * A pattern that finds a known path, the name shown for it, whether the path surely ends where it
 * is found, the folder's name it finds when it finds one, and what it found last.
 */
interface Finder {
  readonly pattern: RegExp;
  readonly name: string;
  readonly sure: boolean;
  readonly folder?: string;
  next?: RegExpExecArray | null;
}

/** A path a finder found: where it begins and ends, and what the finder gives for it. */
interface Found {
  readonly at: number;
  readonly end: number;
  readonly name: string;
  readonly sure: boolean;
  readonly folder: string | undefined;
}

/**
 * The first path the finders find in `text` at `from` or past it, and of two that begin together,
 * the longer. A finder looks again only once `from` has passed what it found, so each goes through
 * the text once, keeping only its next find.
 */
function firstFound(finders: readonly Finder[], text: string, from: number): Found | undefined {
  let first: Found | undefined;
  for (const finder of finders) {
    if (finder.next === undefined || (finder.next !== null && finder.next.index < from)) {
      finder.pattern.lastIndex = from;
      finder.next = finder.pattern.exec(text);
    }
    if (!finder.next) continue;
    const at = finder.next.index;
    const end = at + finder.next[0].length;
    if (first === undefined || at < first.at || (at === first.at && end > first.end)) {
      first = { at, end, name: finder.name, sure: finder.sure, folder: finder.folder };
    }
  }
  return first;
}

/**
 * A file-change item's detail (a failed change's reason) with each path it reported, and each of
 * the session's folder's names, given as the name the item shows instead; `named`, the item's
 * report (`ChangeNamer.report`), says where each path it named is, and whether a name of the
 * folder the detail gives still leads to it, told once in the report; nothing else is looked at
 * here. A path the report did not name, as one whose change it dropped, is given as nothing. A
 * path in the bot's folder is found where it plainly ends (`PATH_END`), and the folder before a
 * separator, each only as it is spelled and as a whole path (`pathPattern`); any other, and the
 * folder itself, only where it surely ends (`SURE_END`). A detail with any other path, as one not
 * reported or by a name of the folder that no longer leads to it, past the first `DETAIL_PATHS`,
 * one that does not parse (`parses`: the session keeps no such change, and its pattern may be too
 * large to run) or going on past one of those into a longer name, is `DETAIL_PATH_LINE`: a name
 * can hold a space or a mark, so where such a path ends cannot be told. A separator past either of
 * the first two, before what surely ends any path (`SURE_BREAK`), is taken for that path's however
 * it reads; any other, except in a hunk's count or an I/O error, for another path's, and so is a
 * drive with a name past it (`DRIVE_PATH`), and on POSIX a root written with a `\`
 * (`WINDOWS_ROOT`). At most `DETAIL_READ_CHARS` are read, and none past what is shown.
 */
function withoutPaths(
  named: NamedReport,
  reported: readonly { path: string }[],
  detail: string | undefined,
): string | undefined {
  if (detail === undefined) return undefined;
  // Cut between characters, never inside one.
  const text = detail.slice(0, DETAIL_READ_CHARS).replace(/[\ud800-\udbff]$/, "");
  let cut = text.length < detail.length;
  const paths = new Set(
    reported.slice(0, DETAIL_PATHS).flatMap(({ path }) => (parses(path) ? [path] : [])),
  );
  const finders: Finder[] = [
    ...[...paths].map((path) => {
      const change = named.places.get(path);
      const inside = change !== undefined && change.outside !== true;
      return {
        pattern: pathPattern(path, inside ? PATH_END : SURE_END),
        name: change === undefined ? "" : shownName(change.path),
        sure: !inside,
      };
    }),
    ...named.folders.flatMap((folder) => [
      { pattern: pathPattern(`${folder}${sep}`, ""), name: "", sure: false, folder },
      { pattern: pathPattern(folder, SURE_END), name: "", sure: true, folder },
    ]),
  ];
  let kept = "";
  let shown = "";
  // Whether the text at `from` may go on a path found just before it.
  let goesOn = false;
  for (let from = 0; ;) {
    const found = firstFound(finders, text, from);
    const before = text.slice(from, found?.at);
    // Until it surely ends, a path found just before goes on: a separator there is its own.
    const stop = goesOn ? before.search(SURE_BREAK) : 0;
    const rest = before.slice(0, stop === -1 ? undefined : stop);
    if (SEPARATOR.test(rest.replace(IO_ERROR, ""))) return DETAIL_PATH_LINE;
    // A name of the folder that no longer leads to it begins a path outside the folder.
    if (found?.folder !== undefined && !named.leads(found.folder)) return DETAIL_PATH_LINE;
    kept += before;
    shown += `${before}${found?.name ?? ""}`;
    if (found === undefined) break;
    kept += PUT_IN;
    goesOn = !found.sure;
    from = found.end;
    // Past here is more than is shown.
    if (shown.length > DETAIL_CHARS) {
      cut ||= from < text.length;
      break;
    }
  }
  // What was not read may go on a count where the reading stopped, so none ends there.
  if (cut) kept += PUT_IN;
  // Other separators outside the names put in are part of another path, as
  // is a drive with a name past it, or on POSIX a root Windows writes with a `\`.
  if (
    SEPARATOR.test(kept.replace(HUNK_COUNT, "").replace(IO_ERROR, "")) ||
    DRIVE_PATH?.test(kept) ||
    WINDOWS_ROOT?.test(kept)
  ) {
    return DETAIL_PATH_LINE;
  }
  return shownName(`${shown}${cut ? "…" : ""}`.replace(/[\t\n]/g, " "), DETAIL_CHARS);
}

/**
 * A work item's call's input the first time it is reported, and nothing after. One past
 * `ITEM_INPUT_MAX_BYTES` is not kept, only that it was too long. A file change keeps none: its
 * input names the files' full paths and holds their whole contents.
 */
function inputOf(
  turn: Pick<Running, "inputs">,
  itemId: string,
  input: unknown,
): { input: unknown } | { inputCut: true } | Record<string, never> {
  if (input === undefined || input === null || turn.inputs.has(itemId)) return {};
  turn.inputs.add(itemId);
  const fits = Buffer.byteLength(JSON.stringify(input)) <= ITEM_INPUT_MAX_BYTES;
  return fits ? { input } : { inputCut: true };
}

/**
 * The linked tasks as the agent is given them: each one's id and name, not what the app shows of
 * it; one the person unlinked is left out.
 */
const turnLinks = (record: EngineRecord, held: Held, links: readonly TaskLink[]): TurnLink[] =>
  record.view((state) =>
    links
      .filter(
        (link) =>
          link.state !== "unlinked" &&
          (!worksElsewhere(held.machine) || state.task(link.taskId)?.botId === held.botId),
      )
      .map(({ taskId, name }) => ({ taskId, name })),
  );

/** Removes the empty folder made for a session, once its program is told to end. */
const dropFolder = async (folder: string | undefined): Promise<void> => {
  if (folder === undefined) return;
  await rm(folder, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
};

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Which of a turn's reasons not to go again two of `settingsOf`'s answers show: its `account` (agent
 * or subscription) or its `model` (the bot's or the task's) changed. Any other setting that changed
 * gives no reason of its own.
 */
function settingsMoved(before: RunSettings, after: RunSettings): string[] {
  const model = before?.model !== after?.model || before?.taskModel !== after?.taskModel;
  const account = before?.agent !== after?.agent || before?.subscription !== after?.subscription;
  return [...(model ? ["model"] : []), ...(account ? ["account"] : [])];
}

/** Whether a restart's attempt of `turn` may still go at `now`: still running, and within its limits. */
function stillGoes(state: StateView, turn: Running, now: number): boolean {
  const kept = state.turn(turn.id);
  return kept?.status === "running" && mayGoAgain(state, kept, now);
}

/** A turn that could not start, in the engine's own line for the person, which is kept as it is. */
class LineError extends Error {
  /** Whether it says what to change first (`Turn.failureDetail`). */
  readonly changeFirst: boolean;

  constructor(line: string, changeFirst = false) {
    super(line);
    this.changeFirst = changeFirst;
  }
}

/** A turn that did not start because its subscription's folder moved or changed. */
class HomeChangedError extends LineError {}

/** A turn that did not start because its agent needs a sign-in the person runs: what to run. */
class SignInLineError extends LineError {}

/**
 * A turn that could not run: its agent's program is not on this computer, its subscription's folder
 * changed, it needs a sign-in, or the error's words.
 */
const failureOf = (error: unknown): Failure =>
  error instanceof ProgramNotFoundError
    ? { kind: "not_found", message: error.message }
    : error instanceof HomeChangedError
      ? { kind: "home_changed" }
      : error instanceof SignInLineError
        ? { kind: "auth_required" }
        : error instanceof RulesNotHeldError || error instanceof RulesNotHeldThereError
          ? { kind: "other", rulesNotHeld: true, message: error.message }
          : error instanceof RulesNotTakenError
            ? { kind: "other", [error.why]: true, message: error.message }
            : { kind: "other", message: reason(error) };

/**
 * Whether a task's saved conversation goes on in the folder its subscription is confirmed on now
 * (`now`). On a default subscription, which has no folder of its own, it does, as it always has. On
 * a named one only when it was made in that same folder (`made`): one kept before folders were kept
 * with it proves nothing, and neither does one of another folder, so neither is carried on.
 */
export function conversationGoesOn(named: boolean, made: string | null, now: string | null) {
  if (!named) return true;
  return made !== null && now !== null && made === now;
}

/** A task's open agent session, kept for its later turns. */
interface Held {
  readonly session: AgentSession;
  /** Why its program ended by itself, once it has. */
  over?: TurnFailure;
  /** What the program reported for this session, until a turn overrides it. */
  report?: { agentSessionId: string; model?: string; effort?: string };
  /**
   * Opened for one turn that only answers (`BotSetup.onlyAnswers`): the empty folder made for it,
   * which goes with it. Nothing it says of itself is the bot's or the task's.
   */
  readonly ownFolder: string | undefined;
  /** For a named subscription, the folder it was confirmed on when this session was opened. */
  readonly home: string | null;
  /** The bot's setup it was opened with, or has by its own save; a change opens a new one. */
  key: string;
  /**
   * The bot's skills as they were just before it was opened; a change opens a new one. None on a
   * machine, which gets no skills from the engine, or when they could not be read.
   */
  readonly skills: SkillMarks | undefined;
  /** How often its bot's sessions had been outdated (`TurnRunner.reopen`) as it began to open. */
  readonly outdatings: number;
  /** How many updates of its program had run (`TurnRunnerOptions.updated`); none on a machine. */
  readonly updates: number;
  /** Opened for a turn that asks for its words (`BotSetup.forWords`). */
  readonly forWords: boolean;
  readonly botId: string;
  /** The bot's agent it runs, which what it offers by name is about. */
  readonly agent: string;
  /** Names each change its agent reports, in the bot's folder it runs in. */
  readonly named: ChangeNamer;
  /** The folder names used to match reads of files the person gave the bot. */
  readonly givenFolder: { folder: string; real: string | undefined };
  /** The subscription it was opened under, which what it reports is about. */
  readonly subscription: string;
  /** Its subscription's account as it was opened (`LimitReads.account`): limits it tells are of that one. */
  readonly account: number | undefined;
  /**
   * The machine bots work on it runs on; none for this engine. That machine's subscription is its
   * own: its limits are kept nowhere here, and its usage marks none here.
   */
  readonly machine: string | undefined;
  /** The bot's own text as a conversation on Codex or Claude Code has it (`givenText`). */
  text: GivenText | undefined;
  /** The hashes of that in the start text its program was opened with. */
  readonly startHash: string | undefined;
  /** What that start text says of what can change. */
  readonly startTold: Told | undefined;
  /** The hashes of that its conversation has: older ones until a turn that told of new ones answers. */
  given?: string | undefined;
  /**
   * Steers and answers given to its machine and not yet confirmed: while any is, the session goes
   * on with no other turn, and a close ends its turn as not confirmed.
   */
  unconfirmed: number;
  /** Opened fresh because its task's conversation was made under another subscription. */
  moved: boolean;
  /** Its conversation is new: no stored one was asked for. */
  fresh: boolean;
  /** The program said the conversation it was asked to resume is gone, and started a new one. */
  gone: boolean;
  /** Its conversation holds something from before the next turn it is given. */
  holds: boolean;
  /** The task's conversation so far, for its first turn; none once given, or when nothing was said. */
  history?: string | undefined;
  /** It was opened with the conversation so far to hand over. */
  readonly carries: boolean;
  /**
   * No line says it has the conversation so far: the message before came from Slack or Discord, whose
   * turn left none to go on with, or was brought over, and the line there says it.
   */
  readonly noLine: boolean;
  /** It is the first since its chat began anew (`begunAnewLine`). */
  readonly anew: boolean;
  /** It was opened to go on with a conversation from before. */
  readonly resumed: boolean;
  /** It goes on with a conversation that began new and was never handed it: it is given as a note. */
  readonly resumedOwing: boolean;
  /** An ordinary turn has taken the conversation so far. */
  tookHistory: boolean;
  /**
   * The new conversation the task's line about the conversation so far is still to be written for:
   * it is written once an ordinary turn has taken it, never before.
   */
  carriedTo?: string | undefined;
  sessionId: string | null;
  closeIdle?: (() => void) | undefined;
  /** What its conversation was last told of what can change; nothing while that isn't known. */
  told?: Told | undefined;
  /** Ends the session's tool token. */
  revoke?: () => void;
  /** Takes a receipt once: the call of the engine's tool it was made for. */
  redeem?:
    | ((turnId: string, receipt: string, itemId: string) => Omit<EngineCall, "itemId"> | undefined)
    | undefined;
  /** The session's own engine calls are this mark's: a call of another session is not taken. */
  readonly calls: object;
  /** Whether a request has come with the session's tool token: its program reached the tools. */
  readonly heard?: (() => boolean) | undefined;
  /** How many calls of the engine's tools ran for it. */
  readonly ran?: (() => number) | undefined;
  /**
   * Its program said the tool server under the engine's tool server's name is up, and the engine
   * had never heard from it: another server has that name. None of its calls is the engine's.
   */
  shadowed?: boolean;
  /** What its program was last told to run on. */
  choice: TurnChoice;
  /** Stands for its agent session's id in a report's id while the program has named none. */
  readonly unnamed: string;
}

/** What a turn was begun with: what each session it is given to is opened and asked with. */
interface Begun {
  readonly task: Task;
  /** The turn's own. */
  readonly message: Message;
  readonly bot: BotSetup;
  readonly adapter: AgentAdapter;
  readonly choice: TurnChoice;
  readonly machine: string | undefined;
  /** A restart put it back, on what it began on: the record's settings then (`resumedOn`). */
  readonly resuming: boolean;
  readonly resumedOn: RunSettings;
  /** What a brief routine's run was frozen by, and is handed by: how its session opens too. */
  readonly briefIds: RunIds;
  /** For a turn that only answers: the text files on its message, which go with it as text. */
  readonly attached: LimitedInput["attached"];
  /** For one of a message from a Slack channel: what it goes on with once its bot asks for it. */
  readonly more?: LimitedInput["more"];
}

/** A turn its handler is running. */
interface Running {
  readonly id: string;
  readonly taskId: string;
  /** Ends the wait for a Stop to end the turn (`interrupt`). */
  stopWait?: () => void;
  /** Makes each report's command id. */
  count: number;
  session?: Held;
  /** Confirmed for this prompt only, after any settings changed. With no model, it is unknown. */
  settings?: Extract<AgentEvent, { type: "turn_settings" }>;
  /** The agent has answered: its subscription is in use. */
  answered: boolean;
  /** What the session knows once the agent has taken this turn and its note. */
  told?: Told;
  /** Its note has what changed of the bot's own text: its conversation has it once it answers. */
  tellsText?: boolean;
  whenStarted: Promise<void>;
  markStarted: () => void;
  stopRequested: boolean;
  /** Ends the opening of its session, and the sending of its files: a Stop, or the engine closing. */
  readonly opening: AbortController;
  /** Ends a wait for skills when Stop is recorded, even before its interrupt runs. */
  readonly halted: AbortController;
  /** While its files go to the machine it runs on: ends that when its bot is moved elsewhere. */
  carrying?: AbortController;
  ended: boolean;
  /**
   * It was given nothing and goes again, or ends as a restart ends it, once the record takes that:
   * until then nothing else ends it. Called, it stops trying.
   */
  leaving?: () => void;
  /** Some of what it reported had no room to wait in: it never counts as finished. */
  unsaved?: true;
  /** The turn ended, or left its session to go on in a new one (`left`). */
  whenEnded: Promise<void>;
  /** The messages being given to it, each until what came of that is written. */
  readonly steers: Set<Promise<void>>;
  /** Ended without finishing: once each message it never took is where it goes next. */
  returned?: Promise<unknown>;
  markEnded: () => void;
  /**
   * As its input went: how many calls of the engine's tools had run for its session, whether the
   * session's conversation held anything yet, and whether it runs a command.
   */
  before?: { ran: number; held: boolean; command: boolean };
  /** The session it left, to be closed before the turn goes on in another. */
  left?: Held | undefined;
  /** Whether its session may ask for more by its whole answer (`LimitedInput.more`). */
  more?: boolean;
  /** In a turn that only answers: what its bot asked to be given, and whether it said more. */
  asks?: { of?: ChatReadOf | undefined; said?: true };
  /** The agent's requests it is waiting on, each with the work item it names. */
  readonly asking: Map<string, AskedCall>;
  /** The private answers it was given, by the effect that hands each over: here alone, until then. */
  readonly privateAnswers: Map<string, RequestAnswer>;
  /** The private answers its program takes once it has those to what it asked with them. */
  readonly together: Set<string>;
  /** The agent's work items under way, each with the one it was made in (`WorkItemEvent.within`). */
  readonly going: Map<string, string | undefined>;
  /** It said something since it last asked: at work, not waiting. */
  stirred: boolean;
  /** The requests its calls of the engine's tools wait on an answer to, each with the call's item. */
  readonly waits: Map<string, AskedCall>;
  /** When its current wait for a person began, by the time awake. */
  waitingSince?: number | undefined;
  /** How long it waited on a person before that: its time limit doesn't count it. */
  waited: number;
  /** Tells the worker its lane waits on a person, or no longer does. */
  rest?: ((resting: boolean) => void) | undefined;
  /** The lines about the bot's skills said so far this turn. */
  skillLines: number;
  /** Its bot's own skills as it began, when they could be read. */
  skillsBefore?: { botId: string; skills: ReadonlyMap<string, SeenSkill | null> };
  /** Its bot's own files as it began, with a team. */
  filesBefore?: ReturnType<typeof lookAt>;
  /** The bot's other turns that ran at some time while this one did. */
  readonly beside: Set<string>;
  /** The program's warnings this turn: those said in a line, those only counted, and its agent. */
  warnings: { said: number; more: number; agent?: string };
  /** When each streaming message, and each thought, was last written to the record. */
  readonly written: Map<string, number>;
  /** Each streaming message's, and each thought's, newest piece not written yet, and its timer. */
  readonly unwritten: Map<string, { write: () => void; cancel: () => void }>;
  /** The items whose call's input has been reported: it goes once, in the first report. */
  readonly inputs: Set<string>;
  /** Its calls that name a file only the owner is told of (`hidesPaths`). */
  readonly unnamed: Set<string>;
  /**
   * The calls of the engine's own tools its handler took this turn, by item: the tool, and what the
   * handler has told of the call since. The first proof for an item holds; another tool's is not taken.
   */
  readonly engine: Map<string, Omit<EngineCall, "turnId" | "itemId">>;
  /** Each tool call's last report this turn, without its input: a proof that comes after it adds to it. */
  readonly reported: Map<string, Payload>;
  /** When each item was first reported running, by the runner's clock. */
  readonly began: Map<string, number>;
  /** Set by the record, never by the program's account of a call. No more work on this turn. */
  delegated?: { taskId: string; cancel: () => void };
  /** Messages stored whole: final, so later pieces for them are dropped. */
  readonly whole: Set<string>;
  /** What of its words is the answer, and what progress on the way. */
  readonly answer: TaskAnswer;
  /** The person's message its program took last, until the bot says something after it. */
  took?: string | undefined;
  /** A stream the adapter closed only because its turn ended. */
  unfinished?: true;
  /** A message held unwritten while its words so far repeat the turn's last (`onMessage`). */
  echo?: string;
  /** The held message is whole: only the start of the turn's last words, as a cut one closes. */
  echoWhole?: true;
  /** Its answer goes back to its original conversation. */
  replyBack?: true;
  /** The model it asked its agent for, once known: a refusal of it names it. */
  model?: string | undefined;
  /** Its first start by the wall clock, and by the time awake for the limit. */
  startedAt?: number;
  from?: number;
  /**
   * Which attempt of the turn this is: 1 for its first, one more for each a restart put back. The
   * commands it reports under are its own: `prefix`, the turn's id for the first, a fresh one after.
   */
  generation: number;
  prefix: string;
  /** Its input is being given to the agent's program: past here a restart never runs it again. */
  sending: boolean;
  /** Its stop at the engine's time limit has been asked for. */
  limitReached?: boolean;
  /** The bytes its reports have written, counted for a turn on a machine (`KEPT_A_TURN`). */
  kept: number;
  /** What its program last said was used, by the conversation it ran in: a turn can go on in another. */
  readonly usage: Map<string | null, UsageReading>;
}

/** What a turn's start and its end are waited on by: made anew when it goes on in a new session. */
function newMarks(): Pick<Running, "whenStarted" | "markStarted" | "whenEnded" | "markEnded"> {
  let markStarted!: () => void;
  let markEnded!: () => void;
  const whenStarted = new Promise<void>((resolve) => (markStarted = resolve));
  const whenEnded = new Promise<void>((resolve) => (markEnded = resolve));
  return { whenStarted, markStarted, whenEnded, markEnded };
}

function newRunning(id: string, taskId: string): Running {
  return {
    id,
    taskId,
    generation: 1,
    prefix: id,
    sending: false,
    count: 0,
    answered: false,
    ...newMarks(),
    stopRequested: false,
    opening: new AbortController(),
    halted: new AbortController(),
    steers: new Set(),
    ended: false,
    asking: new Map(),
    privateAnswers: new Map(),
    together: new Set(),
    going: new Map(),
    stirred: false,
    waits: new Map(),
    waited: 0,
    skillLines: 0,
    beside: new Set(),
    warnings: { said: 0, more: 0 },
    written: new Map(),
    unwritten: new Map(),
    whole: new Set(),
    inputs: new Set(),
    unnamed: new Set(),
    engine: new Map(),
    reported: new Map(),
    began: new Map(),
    answer: new TaskAnswer(),
    kept: 0,
    usage: new Map(),
  };
}

/** One turn keeps at most this many calls of the engine's tools as its own; past it, none more. */
export const MAX_ENGINE_CALLS_A_TURN = 256;

/** An item's report's fields that say it is a call of the engine's own tool, and its title. */
const engineFields = (call: Omit<EngineCall, "turnId" | "itemId"> | undefined): Payload =>
  call === undefined
    ? {}
    : {
        engineTool: call.tool,
        ...(call.title === undefined ? {} : { engineTitle: call.title }),
        ...(call.existed === true ? { engineExisted: true } : {}),
        ...(call.refused === true ? { engineRefused: true } : {}),
        ...(call.refusedFiles === undefined ? {} : { refusedFiles: call.refusedFiles }),
        ...(call.startedTaskId === undefined ? {} : { startedTaskId: call.startedTaskId }),
      };

/** Whether a message is a person's own, and runs one of the commands the bot's agent offers. */
const isCommand = (state: StateView, message: Message, botId: string) =>
  !message.quotes?.length &&
  state.sentByClient(message.id) &&
  runsCommand(state, botId, message.text);

/**
 * Runs each turn with the bot's agent, one open session a task, and commits what the agent reports
 * as it goes. At creation it stops what the last process left running.
 */
export function createTurnRunner(options: TurnRunnerOptions): TurnRunner {
  const {
    record,
    agents,
    resolveBot,
    live,
    clock,
    env = {},
    situation,
    tools,
    files,
    replyFiles,
    skills,
    changes,
    machines,
    limitReads,
    hasOnlyFree = () => false,
    loading,
    near,
  } = options;
  const elapsed = () => clock.elapsed?.() ?? clock.now();
  const awake = (record.awake ??= awakeTime(clock));
  const sessions = new Map<string, Held>();
  const active = new Map<string, Running>();
  /** The zone a handoff's times are told in, the situation's. */
  const zone = () => ownZone(clock.timeZone);
  /**
   * Each session being opened, until it is open (or, after a close began or its task was deleted,
   * closed again).
   */
  const opening = new Set<Promise<void>>();
  /**
   * By task: its session closing, until it has closed. The task's next turn waits for that before
   * its conversation is opened again, and `close()` waits for all of them.
   */
  const ending = new Map<string, Promise<void>>();
  /** By task: what its conversation was last told, for the session that next carries it on. */
  const lastTold = new Map<string, { conversation: string; told: Told }>();
  /** Each bot's last step on its skills, until it has ended: `close()` stops and waits for them. */
  const linking = new Map<string, Promise<void>>();
  const unlinked = new Map<string, Map<string, Set<string>>>();
  const stopLinks = new AbortController();
  /** By bot: how often its sessions were outdated (`TurnRunner.reopen`). */
  const outdatings = new Map<string, number>();
  const reopen = (botId: string) => {
    outdatings.set(botId, (outdatings.get(botId) ?? 0) + 1);
  };
  let closing = false;
  /**
   * A task deleted, by itself or with its purged bot, is gone from the record: nothing more is
   * reported of it, and a session of it still opening is closed. The record is asked, never a list
   * kept, so a bot made again with a purged bot's name runs at once.
   */
  const deleted = (taskId: string): boolean =>
    record.view((state) => state.task(taskId) === undefined);

  /** A report the record refused, as on a full disk; `key` when a later one can stand for it. */
  type Unsaved = {
    command: Command;
    key: string | undefined;
    bytes: number;
    /** Of a Stop in another chat, whose run asked for this one's: what waits there goes first. */
    from: string | undefined;
  };
  /** By task: what waits to be written, in order. Nothing of the task is written ahead of it. */
  const unsaved = new Map<string, { list: Unsaved[]; saved: PromiseWithResolvers<void> }>();
  let unsavedBytes = 0;
  let cancelSaving: (() => void) | undefined;
  /** Resolved as `close()` begins: ends each wait for the record. */
  const closed = Promise.withResolvers<void>();

  /**
   * Writes what waits of the task, in order, `most` reports of it: how many it wrote. It throws when
   * the record still refuses it.
   */
  const saveNow = (taskId: string, most = Infinity): number => {
    const waiting = unsaved.get(taskId);
    if (waiting === undefined) return 0;
    const { list, saved } = waiting;
    const gone = deleted(taskId);
    let written = 0;
    // Taken out before it is written: what hears of the write may report, and save, too.
    while (written < most) {
      const next = list.shift();
      if (next === undefined) break;
      unsavedBytes -= next.bytes;
      if (gone) continue;
      written += 1;
      try {
        if (next.from !== undefined) saveNow(next.from);
        record.commit(next.command);
      } catch (error) {
        if (!isRefusedWrite(error)) continue; // Never to be written: as any report is dropped.
        list.unshift(next);
        unsavedBytes += next.bytes;
        throw error;
      }
    }
    if (list.length > 0) return written;
    if (unsaved.get(taskId) === waiting) unsaved.delete(taskId);
    saved.resolve();
    return written;
  };
  const saveAll = (): void => {
    for (const taskId of [...unsaved.keys()]) {
      try {
        saveNow(taskId);
      } catch {
        // Tried again. A closed record takes nothing more: this process is ending.
      }
    }
  };
  const saveLater = (wait = WRITE_AGAIN_MS): void => {
    if (cancelSaving !== undefined || closing || unsaved.size === 0) return;
    cancelSaving = clock.after(wait, () => {
      cancelSaving = undefined;
      let room = SAVED_AT_ONCE;
      let refused = false;
      for (const taskId of [...unsaved.keys()]) {
        if (room <= 0) break;
        try {
          room -= saveNow(taskId, room);
        } catch {
          refused = true;
        }
      }
      saveLater(refused ? WRITE_AGAIN_MS : 0);
    });
  };

  /** Keeps a refused report until it is written. False: too much waits already, and it is lost. */
  const keepUnsaved = (
    taskId: string,
    command: Command,
    key: string | undefined,
    from?: string,
  ): boolean => {
    const waiting = unsaved.get(taskId) ?? { list: [], saved: Promise.withResolvers<void>() };
    const { list } = waiting;
    const at = key === undefined ? -1 : list.findIndex((each) => each.key === key);
    const before = list[at];
    // Who pressed Stop first stopped the run, as when it is written at once.
    if (before !== undefined && command.kind === "turn.stop") return true;
    // A later piece stands where the first came, and for what only that one had.
    const next =
      before === undefined
        ? command
        : {
            ...command,
            at: before.command.at,
            payload: { ...before.command.payload, ...command.payload },
          };
    const bytes = Buffer.byteLength(JSON.stringify(next));
    const total = unsavedBytes - (before?.bytes ?? 0) + bytes;
    // How a run ended, and a Stop of it, are always kept: each is small, and one a run.
    const always =
      command.kind === "turn.end" || command.kind === "turn.stop" || command.kind === "turn.limit";
    if (total > UNSAVED_MAX_BYTES && !always) return false;
    unsavedBytes = total;
    if (before === undefined) list.push({ command: next, key, bytes, from });
    else list[at] = { command: next, key, bytes, from };
    unsaved.set(taskId, waiting);
    saveLater();
    return true;
  };

  /**
   * Internal commands carry the worker's report prefix, which no client may send. One about a
   * deleted task is dropped before anything is written. One the record refuses now is kept until it
   * is written (`keepUnsaved`), after what already waits of its task, unless it is `now` or never:
   * its answer decides what comes next. `key`: a later one under it stands for it while it waits.
   * `lost` is called when it can't be kept.
   */
  const commitAs = (
    taskId: string,
    id: string,
    kind: string,
    payload: Payload,
    { now, key, lost }: { now?: boolean; key?: string; lost?: () => void } = {},
  ): CommitResult | undefined => {
    const command = { id: `${REPORT_ID_PREFIX}${id}`, kind, payload, at: clock.now() };
    try {
      if (deleted(taskId)) return undefined;
      saveNow(taskId, now === true ? Infinity : SAVED_AT_ONCE);
      // Else more waits still, and this one goes after it.
      if (!unsaved.has(taskId)) return record.commit(command);
    } catch (error) {
      // The record is closed: this process is ending.
      if (!isRefusedWrite(error)) return undefined;
    }
    if (kind === "turn.limit") stopUnsaved(command);
    else if (now !== true && !keepUnsaved(taskId, command, key)) lost?.();
    return undefined;
  };
  /**
   * For work that is not done until it is written: a failure, the engine closing included, is the
   * handler's. One about a deleted task is dropped, like a report.
   */
  const mustCommit = (
    taskId: string,
    id: string,
    kind: string,
    payload: Payload,
  ): CommitResult | undefined => {
    if (deleted(taskId)) return undefined;
    saveNow(taskId);
    return record.commit({ id: `${REPORT_ID_PREFIX}${id}`, kind, payload, at: clock.now() });
  };
  /** Until the record may take a write again: `WRITE_AGAIN_MS`, or the engine's close. */
  const untilWritable = async (): Promise<void> => {
    let cancel = () => {};
    const wait = new Promise<void>((resolve) => (cancel = clock.after(WRITE_AGAIN_MS, resolve)));
    await Promise.race([wait, closed.promise]);
    cancel();
    if (closing) throw new EngineClosingError();
  };
  /** A turn on a machine past `KEPT_A_TURN` writes nothing more: it ends, and its session. */
  const takes = (turn: Running, payload: Payload): boolean => {
    const held = turn.session;
    if (held?.machine !== undefined && !turn.ended) {
      turn.kept += Buffer.byteLength(JSON.stringify(payload));
      if (turn.kept > KEPT_A_TURN) {
        // Past it, nothing more is written: a piece held is not written as it ends.
        dropUnwritten(turn);
        finish(turn, "failed", { kind: "other" }, SENT_TOO_MUCH);
        void closeSession(turn.taskId, held);
        return false;
      }
    }
    return true;
  };
  const report = (
    turn: Running,
    kind: string,
    payload: Payload,
    how: { now?: boolean; key?: string } = {},
  ) => {
    if (!takes(turn, payload)) return undefined;
    const lost = () => {
      turn.unsaved = true;
      if (turn.ended) return;
      // Nothing of it could be shown any more, now or later: it doesn't go on unseen.
      const held = turn.session;
      finish(turn, "failed", { kind: "other" }, NOT_SAVED_LINE);
      if (held !== undefined) void closeSession(turn.taskId, held);
    };
    return commitAs(
      turn.taskId,
      `${turn.prefix}:${++turn.count}`,
      kind,
      { turnId: turn.id, ...payload },
      { ...how, lost },
    );
  };

  /**
   * A call of the engine's own tool, proved for an item of the turn: kept, the first tool, title
   * and started task holding, and an item already reported is reported again with it. `again` false:
   * the caller reports the item itself.
   */
  const markEngine = (turn: Running, call: EngineCall, again = true): void => {
    const known = turn.engine.get(call.itemId);
    if (known !== undefined && known.tool !== call.tool) return;
    if (known === undefined && turn.engine.size >= MAX_ENGINE_CALLS_A_TURN) return;
    const title = known?.title ?? call.title;
    const existed = known?.existed ?? call.existed;
    const refused = known?.refused ?? call.refused;
    const refusedFiles = known?.refusedFiles ?? call.refusedFiles;
    const forPerson = known?.forPerson ?? call.forPerson;
    const startedTaskId = known?.startedTaskId ?? call.startedTaskId;
    if (
      known !== undefined &&
      known.title === title &&
      known.existed === existed &&
      known.refused === refused &&
      known.refusedFiles === refusedFiles &&
      known.forPerson === forPerson &&
      known.startedTaskId === startedTaskId
    )
      return;
    const kept = {
      tool: call.tool,
      ...(title === undefined ? {} : { title }),
      ...(existed === true ? { existed } : {}),
      ...(refused === true ? { refused } : {}),
      ...(refusedFiles === undefined ? {} : { refusedFiles }),
      ...(forPerson === undefined ? {} : { forPerson }),
      ...(startedTaskId === undefined ? {} : { startedTaskId }),
    };
    turn.engine.set(call.itemId, kept);
    const last = turn.reported.get(call.itemId);
    if (!again || last === undefined) return;
    const shown = { ...last, ...engineFields(kept) };
    turn.reported.set(call.itemId, shown);
    report(turn, "turn.item", shown);
  };

  /** A call the engine's handler took for the session granted `calls`, in its task's running turn. */
  const engineCall = (taskId: string, calls: object, call: EngineCall): void => {
    const turn = active.get(taskId);
    if (turn === undefined || turn.ended || turn.id !== call.turnId) return;
    if (turn.session?.calls !== calls || turn.session.shadowed === true) return;
    markEngine(turn, call);
  };

  /**
   * Tells the turn's task what a step on the bot's skills left as it was, each thing once: what was
   * said before is left out first, then at most `SKILL_LINES_A_TURN` lines a turn are said, and one
   * line counts the rest, which later turns name.
   */
  const sayLeft = (turn: Running, botId: string, left: readonly LeftSkill[]): void => {
    const { taskId } = turn;
    const idOf = (each: LeftSkill) => `skill-left:${botId}:${each.reason}:${each.key}:${each.path}`;
    const said = record.decided(left.map((each) => `${REPORT_ID_PREFIX}${idOf(each)}`));
    const fresh = left
      .filter((each) => !said.has(`${REPORT_ID_PREFIX}${idOf(each)}`))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const room = Math.max(0, SKILL_LINES_A_TURN - turn.skillLines);
    for (const each of fresh.slice(0, room)) {
      const { reason, name, path } = each;
      const done = commitAs(taskId, idOf(each), "turn.skill.left", { taskId, reason, name, path });
      if (done?.committed === true && done.events.length > 0) turn.skillLines += 1;
    }
    const rest = fresh.slice(room);
    if (rest.length === 0) return;
    const digest = createHash("sha256").update(rest.map(idOf).join("\n")).digest("hex");
    commitAs(taskId, `skills-left:${botId}:${digest.slice(0, 32)}`, "turn.skill.left", {
      taskId,
      more: rest.length,
    });
  };

  const readSkills = (botId: string): ReadonlyMap<string, SeenSkill | null> | undefined => {
    try {
      return skills?.read?.(botId);
    } catch {
      return undefined; // The bot's folder could not be read now: this turn learns nothing.
    }
  };

  /** What a session on `machine` is held to of the bot's skills as `seen`; none when it has none of them. */
  const marksOf = (
    machine: string | undefined,
    seen: ReadonlyMap<string, SeenSkill | null> | undefined,
  ): SkillMarks | undefined =>
    machine === undefined && seen !== undefined ? skillMarks(seen) : undefined;

  /**
   * Tells the turn's task of each skill of its bot's own the turn made or changed, by any tool.
   * The app's changes reset the comparison for that skill. A write outside the app, including
   * another task's, can still count as this turn's.
   */
  const sayLearned = (turn: Running): void => {
    const before = turn.skillsBefore;
    if (before === undefined) return;
    const after = readSkills(before.botId);
    if (after === undefined) return;
    const learned = learnedSkills(before.skills, after);
    for (const each of learned) {
      commitAs(turn.taskId, `${turn.prefix}:learned:${each.name}`, "turn.skill.learned", {
        taskId: turn.taskId,
        turnId: turn.id,
        botId: before.botId,
        ...each,
      });
    }
    if (learned.length > 0) record.filesChanged(before.botId);
  };

  /** Keeps what the turn changed in its bot's own files, with whose words it had. */
  const keepChanged = (turn: Running): void => {
    try {
      changes?.keep(turn.filesBefore, turn.id, [...turn.beside]);
    } catch {
      // The record is closed: this process is ending.
    }
  };

  /**
   * Resolves once `step` has ended, or at once when `signal` stops the wait first. The step goes on
   * either way, and a removal of the bot still waits for it.
   */
  const until = (step: Promise<void>, signal: AbortSignal): Promise<void> =>
    new Promise((resolve) => {
      const done = () => {
        signal.removeEventListener("abort", done);
        resolve();
      };
      signal.addEventListener("abort", done, { once: true });
      if (signal.aborted) done();
      void step.then(done);
    });

  // A folder can be reported missing during a skill step or a session open. Only the record's
  // check or a queued write can clear that failure, even if the path exists again.
  const missingFolder = (botId: string) =>
    record.view((state) => missingFolderLine(state.bot(botId)));
  const checkFolder = (botId: string): void => {
    const missing = missingFolder(botId);
    if (missing !== undefined) throw new LineError(missing, true);
  };

  /**
   * Makes the links the bot's skills need; the turn's task is told what was left as it was. A bot's
   * steps run one after another, each after the one before it has ended, so a step before a session
   * opens comes after the step that followed the bot's last turn. None fails. With `signal`, what it
   * answers resolves at once when the signal stops the wait (see `until`), and the step, if it is
   * still waiting for those before it, is skipped and starts no program.
   */
  const linkFor = (turn: Running, botId: string, signal?: AbortSignal): Promise<void> => {
    if (skills === undefined) return Promise.resolve();
    const step = (linking.get(botId) ?? Promise.resolve()).then(async () => {
      if (signal?.aborted === true) return;
      try {
        if (missingFolder(botId) !== undefined) return;
        const now = new Map<string, Set<string>>();
        const left = await skills.link(botId, stopLinks.signal, (path, linked) => {
          now.set(path, new Set(linked));
        });
        // Stopped as the runner closed: the places it says are the stop's, not the bot's.
        if (stopLinks.signal.aborted) return;
        // A program that only looks at startup missed these skills even if their files never changed.
        const before = unlinked.get(botId);
        for (const { path, linked } of left) now.set(path, new Set(linked));
        // A place can gain one link while another still fails there.
        if (before) {
          for (const [path, linked] of before) {
            const current = now.get(path);
            if (!current || [...current].some((name) => !linked.has(name))) {
              reopen(botId);
              break;
            }
          }
        }
        if (now.size) unlinked.set(botId, now);
        else unlinked.delete(botId);
        sayLeft(turn, botId, left);
      } catch {
        // The bot's folder could not be read now: the next step tries again.
      }
    });
    linking.set(botId, step);
    void step.finally(() => {
      if (linking.get(botId) === step) linking.delete(botId);
    });
    return signal === undefined ? step : until(step, signal);
  };

  /**
   * Whether the turn can go no further: stopped, ended or its task deleted. A Stop counts once the
   * record holds it, before its effect reaches this turn.
   */
  const calledOff = (turn: Running, taskId: string): boolean =>
    turn.stopRequested ||
    turn.ended ||
    deleted(taskId) ||
    record.view((state) => state.turn(turn.id)?.stopRequested === true);

  const closeSession = (taskId: string, held: Held): Promise<void> => {
    if (sessions.get(taskId) === held) sessions.delete(taskId);
    held.closeIdle?.();
    held.revoke?.();
    const ended = held.session
      .close()
      .catch(() => {})
      .then(() => dropFolder(held.ownFolder));
    ending.set(taskId, ended);
    void ended.finally(() => {
      if (ending.get(taskId) === ended) ending.delete(taskId);
    });
    return ended;
  };

  const closeBot = async (botId: string): Promise<void> => {
    const closed = [...sessions].filter(([, held]) => held.botId === botId);
    await Promise.all(closed.map(([taskId, held]) => closeSession(taskId, held)));
    await linking.get(botId);
    if (skills?.ended !== undefined && !(await skills.ended(botId, stopLinks.signal))) {
      throw new EngineClosingError();
    }
  };

  /**
   * A piece of a reply or a thought that came within `STREAM_WRITE_MS` of its last write is written
   * once that time is over, the newest only, so a chat opened while the bot pauses reads all of it.
   */
  const writeLater = (turn: Running, id: string, write: () => void): void => {
    const known = turn.unwritten.get(id);
    if (known !== undefined) {
      known.write = write;
      return;
    }
    const due = turn.written.get(id)! + STREAM_WRITE_MS - elapsed();
    const later = {
      write,
      cancel: clock.after(due, () => {
        turn.unwritten.delete(id);
        // Never after its run ended, however it ended, or the engine began closing.
        if (!turn.ended && !closing) later.write();
      }),
    };
    turn.unwritten.set(id, later);
  };
  /**
   * Its pieces not written yet are written now, each as it would have been: as its run ends, before
   * the end is recorded, the words the person saw are kept.
   */
  const writeUnwritten = (turn: Running): void => {
    for (const [id, later] of turn.unwritten) {
      later.cancel();
      turn.unwritten.delete(id);
      later.write();
    }
  };
  /**
   * As its run ends: words held back while they repeat the turn's last, with nothing between, are
   * left out, and the words said first stand for them (#4745). After a person's words they are new.
   */
  const dropEcho = (turn: Running): void => {
    if (turn.echo !== undefined && turn.answer.said !== undefined) dropUnwritten(turn, turn.echo);
  };

  // A stream across the choice or the end cannot prove a whole reply after the choice.
  const hasUnfinishedMessage = (turn: Running) =>
    turn.unfinished ||
    turn.echo !== undefined ||
    [...turn.written.keys()].some((id) => id.startsWith(`${turn.prefix}/`) && !turn.whole.has(id));

  /** Whole words held as the start of the turn's last are written once it goes on or finishes. */
  const releaseEcho = (turn: Running): void => {
    const held = turn.echo === undefined ? undefined : turn.unwritten.get(turn.echo);
    if (held === undefined || !turn.echoWhole) return;
    dropUnwritten(turn, turn.echo);
    held.write();
  };
  /** Its pieces not written yet are never written: the one id's, or all of the turn's. */
  const dropUnwritten = (turn: Running, id?: string): void => {
    for (const [each, later] of turn.unwritten) {
      if (id !== undefined && each !== id) continue;
      later.cancel();
      turn.unwritten.delete(each);
    }
  };

  /**
   * After a turn, its open session's program is asked for its plan's limits when they are due. A
   * machine's are its own.
   */
  const askLimits = (held: Held): void => {
    const { session } = held;
    if (closing || held.machine !== undefined || session.readLimits === undefined) return;
    if (held.home !== confirmedOn(held.subscription, held.home !== null)) return;
    if (held.account !== limitReads?.account(held.subscription)) return;
    const answered = limitReads?.take(held.subscription);
    if (answered === undefined) return;
    void session.readLimits().then(answered, () => answered(undefined));
  };

  /** Whether the turn's line may ask for its message again: only a person has one to send. */
  const canSendAgain = (turn: Running): boolean =>
    record.view((state) => personCanSendAgain(state, turn.id));

  /** What a sentence calls the bot, by its name as it is now. */
  const botName = (botId: string): string =>
    record.view((state) => state.bot(botId)?.name) ?? "this bot";

  /** Turns whose session closed while their files went to its machine, and that went again. */
  const carriedAgain = new Set<string>();

  /** The ends of the runs left as they are (`leaveEnded`), while that is on. */
  let endsLater: Map<Running, () => void> | undefined;

  /** Nobody can tell of the answers `turn` holds together. Never written, it is the next start's. */
  const unsureOf = (turn: Running): void => {
    const requestIds = [...turn.together];
    turn.together.clear();
    if (requestIds.length === 0) return;
    const said = { turnId: turn.id, requestIds, delivery: "unsure" };
    commitAs(turn.taskId, `${turn.id}:${requestIds.join()}:unsure`, "request.delivered", said);
  };

  const finish = (
    turn: Running,
    status: "finished" | "stopped" | "failed",
    failure?: Failure,
    line?: string,
    /** `line` says what to do instead of sending the same again (`Turn.failureDetail`). */
    saysWhatToDo = false,
  ): void => {
    if (turn.ended || turn.leaving !== undefined) return;
    live.triedAgain(turn.taskId, turn.id);
    if (
      endsLater !== undefined &&
      failure?.kind === "process_ended" &&
      turn.session?.machine === undefined &&
      !turn.stopRequested
    ) {
      // The first alone says why: a program's session closes after it, with no reason of its own.
      if (!endsLater.has(turn))
        endsLater.set(turn, () => finish(turn, status, failure, line, saysWhatToDo));
      return;
    }
    turn.ended = true;
    if (status !== "finished") turn.returned = Promise.all(turn.steers);
    turn.halted.abort();
    carriedAgain.delete(turn.id);
    turn.stopWait?.();
    turn.delegated?.cancel();
    // However it ends: what was shown live, its last piece included, stays. A repeat held back
    // was not shown. Whole words of a run that finished were not cut short: they are its own.
    if (status === "finished") releaseEcho(turn);
    const reply = turn.answer.questionReply;
    const linked = reply && !hasUnfinishedMessage(turn);
    dropEcho(turn);
    writeUnwritten(turn);
    // Its last words had no room to wait in: what is there isn't the whole of it.
    if (turn.unsaved && status === "finished") {
      status = "failed";
      failure = { kind: "other" };
      line = NOT_SAVED_LINE;
      turn.returned = Promise.all(turn.steers);
    }
    // A time without its zone would be read in this computer's: it is taken as none.
    const resetsAt = failure?.kind === "usage_limit" ? zonedTime(failure.resetsAt) : NaN;
    const detail =
      failure?.kind === "model_refused" || failure?.kind === "busy"
        ? failureText(failure.message)
        : isTooLong(failure)
          ? (failureText(failure?.message) ?? line ?? null)
          : isRulesNotHeld(failure)
            ? (line ?? failureText(failure?.message))
            : saysWhatToDo
              ? (line ?? null)
              : null;
    const { session } = turn;
    const here = session !== undefined && session.machine === undefined;
    const sameAccount = session?.account === limitReads?.account(session?.subscription ?? "");
    const window = failure?.kind === "usage_limit" && !failure.free ? failure.choice : undefined;
    const limitedModel =
      isModelLimitChoice(window) &&
      here &&
      sameAccount &&
      session.agent === "claude" &&
      record.view((state) =>
        onlyModelLimited(
          state.subscriptionState(session.subscription)?.limits,
          window,
          resetsAt,
          clock.now(),
          LIMITS_KEEP_MS,
        ),
      )
        ? window
        : null;
    // The model choice an authentication is asked for, or the one refused, one line; for a rule
    // its agent can't be held to, the bot's rules; for its agent's free models used up, those.
    const choice =
      failure?.kind === "auth_required"
        ? failureText(failure.choice, MODEL_TEXT_MAX_CHARS)
        : failure?.kind === "model_refused"
          ? failureText(turn.model, MODEL_TEXT_MAX_CHARS)
          : isRulesNotHeld(failure)
            ? RULES_CHOICE
            : failure?.kind === "usage_limit" && failure.free
              ? FREE_MODELS_CHOICE
              : limitedModel;
    const failed = failure && {
      failureKind: FAILURE_KINDS[failure.kind],
      failureMessage:
        line ??
        (failure.kind === "model_refused"
          ? modelRefusedLine(canSendAgain(turn))
          : failureText(failure.message)),
      ...(detail === null ? {} : { failureDetail: detail }),
      ...(choice === null ? {} : { failureChoice: choice }),
      resetsAt: Number.isFinite(resetsAt) ? resetsAt : null,
    };
    if (turn.warnings.more > 0) {
      commitAs(turn.taskId, `${turn.prefix}:warnings`, "turn.notice", {
        taskId: turn.taskId,
        more: turn.warnings.more,
        agent: turn.warnings.agent,
      });
    }
    markProgress(turn, turn.answer.end(), false);
    // ACP applies its settings after opening. Its startup model is never a prompt report,
    // including on an older machine that sends no turn settings.
    const { model: ranModel, effort: ranEffort } = turn.settings ?? session?.report ?? {};
    // Its open items and requests are settled in the same commit.
    report(turn, "turn.end", {
      ...(linked && reply),
      status,
      ...failed,
      ...(turn.delegated && { delegated: true }),
      ...(turn.replyBack && { answerIds: turn.answer.ids }),
      ...(turn.usage.size > 0 && { usage: [...turn.usage.values()] }),
      ...(ranModel !== undefined && { ranModel }),
      ...(ranEffort !== undefined && { ranEffort }),
    });
    // Its program never had these, unless it is on a machine that didn't say. As the engine closes,
    // the next start says so.
    if ((session?.unconfirmed ?? 0) > 0) unsureOf(turn);
    else if (!closing)
      for (const requestId of turn.together)
        commitAs(turn.taskId, `${turn.id}:${requestId}:forward`, "request.forward", {
          turnId: turn.id,
          requestId,
        });
    // A skill the agent wrote in one program's place gets its link in the other's.
    if (here && session.ownFolder === undefined) void linkFor(turn, session.botId);
    sayLearned(turn);
    keepChanged(turn);
    if (status === "finished") markAnswered(turn);
    // A usage limit is the subscription's: a bot on another one goes on. One of the account before
    // says nothing of the one signed in since. Its agent's free models used up are all of it only
    // while it has no other: a bot on another provider's model goes on.
    if (failure?.kind === "not_signed_in" || failure?.kind === "other") {
      const { worksOn, subscriptionId } = record.view((state) => state.turn(turn.id)) ?? {};
      if (worksOn === undefined && subscriptionId !== undefined)
        void options.signIns?.lookAtUnpaid?.(subscriptionId).catch(() => {});
    }
    const refused = failure?.kind === "not_signed_in";
    const { startedAt } = turn;
    if (here && sameAccount && startedAt !== undefined && (refused || status === "finished"))
      options.signIns?.ran?.(session.subscription, { startedAt, refused });
    const all =
      failure?.kind === "usage_limit" &&
      !limitedModel &&
      (!failure.free || hasOnlyFree(session?.agent));
    if (all && here && sameAccount) {
      commitAs(turn.taskId, `${turn.prefix}:out`, "subscription.out", {
        subscriptionId: session.subscription,
        until: failed?.resetsAt ?? null,
      });
    }
    if (active.get(turn.taskId) === turn) {
      active.delete(turn.taskId);
      loading?.set(turn.taskId, false);
      near?.set(turn.taskId, undefined);
    }
    if (active.size === 0) stopLimitCheck();
    const held = turn.session;
    // How much of a turn that didn't finish its conversation kept isn't known. Work from a private
    // chat is told less than the task's own turns.
    if (held?.ownFolder === undefined) {
      if (status === "finished" && held?.sessionId && held.told?.others !== undefined)
        lastTold.set(turn.taskId, { conversation: held.sessionId, told: held.told });
      else lastTold.delete(turn.taskId);
      // One that started may have what its note told, or not. Compacted meanwhile, it has its
      // start text's.
      if (status !== "finished" && held !== undefined && held.told === turn.told)
        held.told = undefined;
    }
    if (held?.ownFolder !== undefined) void closeSession(turn.taskId, held);
    else if (held !== undefined && sessions.get(turn.taskId) === held) {
      held.closeIdle = clock.after(SESSION_IDLE_MS, () => void closeSession(turn.taskId, held));
      // Signed out, a program gives no plan limits, which says nothing of the person's plan.
      if (failure?.kind !== "not_signed_in") askLimits(held);
    }
    turn.markStarted(); // What waits for a start that will not come goes on.
    turn.markEnded();
  };

  /**
   * Whether `turn` is of a routine's run that may not go on in its team chat as that is now
   * (`teamRunRefusal`): ended then, failed with that reason, or as stopped once a Stop was asked.
   * One the routine's hold ended in the record is over here too, whatever its team is by now.
   */
  const endedForTeam = (turn: Running): boolean => {
    const { stale, status } = record.view((state) => ({
      stale: teamRunRefusal(state, turn.id),
      status: state.turn(turn.id)?.status,
    }));
    const over = status !== undefined && status !== "running";
    if (stale === undefined && !over) return false;
    if (over || calledOff(turn, turn.taskId)) finish(turn, "stopped");
    else finish(turn, "failed", { kind: "other" }, stale);
    return true;
  };

  /**
   * Does `leave`, which writes how a turn that was given nothing leaves this run and then ends it
   * here: now, or once the record takes it. Until then the turn is the record's as it was.
   */
  const leavesOnceWritten = (turn: Running, leave: () => void): void => {
    if (turn.ended || turn.leaving !== undefined) return;
    try {
      leave();
    } catch (error) {
      if (!isRefusedWrite(error)) throw error;
      // It is left as it is, and the next start runs it (`turns/recovery.ts`).
      if (closing) throw new EngineClosingError();
      turn.leaving = clock.after(WRITE_AGAIN_MS, () => {
        delete turn.leaving;
        try {
          leavesOnceWritten(turn, leave);
        } catch (failure) {
          if (!closing) failed(turn, failure);
        }
      });
    }
  };

  /** A restart's attempt ended before its input went, as the restart ends a turn (`turn.restart.end`). */
  const endedByRestart = (turn: Running, reasons: readonly string[] = []): void =>
    leavesOnceWritten(turn, () => leaveByRestart(turn, reasons));
  const leaveByRestart = (turn: Running, reasons: readonly string[]): void => {
    live.triedAgain(turn.taskId, turn.id);
    mustCommit(turn.taskId, `${turn.prefix}:restart-end`, "turn.restart.end", {
      turnId: turn.id,
      reasons: [...reasons],
    });
    turn.ended = true;
    if (active.get(turn.taskId) === turn) {
      active.delete(turn.taskId);
      loading?.set(turn.taskId, false);
      near?.set(turn.taskId, undefined);
    }
    if (active.size === 0) stopLimitCheck();
    turn.markStarted();
    turn.markEnded();
  };

  /**
   * A turn on a machine whose link went before its input did: nothing ran there, so it waits for
   * the machine again (`turn.requeue`), as a message sent while it was away does. Its next start is
   * a new run, counted from nothing against `KEPT_A_TURN`: this one wrote nothing the machine sent.
   * So does one here whose settings changed as it waited for an update, and, no sooner than
   * `after`, one whose program couldn't be started. `line` is why it failed, where it can't be
   * queued again.
   */
  const waitsAgain = (turn: Running, line = MACHINE_GONE, after?: number): void =>
    leavesOnceWritten(turn, () => goesAgain(turn, line, after));
  /** Its begin or its hand-over couldn't be written. A little later, as small writes may still fit. */
  const notGiven = (turn: Running): void =>
    waitsAgain(turn, NOT_SAVED_LINE, clock.now() + WRITE_AGAIN_MS);
  const goesAgain = (turn: Running, line: string, after: number | undefined): void => {
    live.triedAgain(turn.taskId, turn.id);
    const requeued = mustCommit(turn.taskId, `${turn.prefix}:requeue`, "turn.requeue", {
      turnId: turn.id,
      ...(after !== undefined && { after }),
    })?.events.some((event) => event.kind === "turn.requeued");
    if (requeued !== true) {
      // The link can go before the worker delivers the Stop.
      if (turn.stopRequested || record.view((state) => state.turn(turn.id)?.stopRequested))
        return finish(turn, "stopped");
      return finish(turn, "failed", { kind: "other" }, line);
    }
    turn.ended = true;
    if (active.get(turn.taskId) === turn) {
      active.delete(turn.taskId);
      loading?.set(turn.taskId, false);
      near?.set(turn.taskId, undefined);
    }
    if (active.size === 0) stopLimitCheck();
    turn.markStarted();
    turn.markEnded();
  };

  /** The one id a turn goes on in a new conversation under, whatever restarts between. */
  const afreshId = (turnId: string): string => `${turnId}:afresh`;
  /** Whether it was decided that the turn goes on in a new conversation, a restart before included. */
  const wentAfresh = (turnId: string): boolean =>
    record.decided([`${REPORT_ID_PREFIX}${afreshId(turnId)}`]).size > 0;

  /** Whether the turn did anything, by its agent's word, the engine's own tools or the record. */
  const didAnything = (turn: Running, held: Held, failure: Failure | undefined): boolean =>
    (failure?.kind === "other" && failure.acted === true) ||
    (turn.before !== undefined && turn.before.ran !== (held.ran?.() ?? 0)) ||
    record.view((state) => state.didAnything(turn.id));

  /** Whether the turn left `held`, whose conversation can't go on, to go on in a new one. */
  const goesOnAfresh = (turn: Running, held: Held): boolean => {
    const { taskId, id: turnId } = turn;
    // Never later: refused now, the turn ends here instead.
    const done = commitAs(taskId, afreshId(turnId), "turn.afresh", { turnId }, { now: true });
    const event = done?.committed === true ? done.events[0] : undefined;
    if (event === undefined) return false;
    turn.generation = Number(event.payload.generation);
    turn.prefix = `${turn.id}~${turn.generation}`;
    delete turn.asks;
    leaves(turn, held);
    return true;
  };

  /** The turn goes on in another session than `held` (`give`). */
  const leaves = (turn: Running, held: Held): void => {
    turn.left = held;
    dropUnwritten(turn);
    turn.answer.heard();
    // As before its session opened: a Stop, a steer or its machine's going finds it so.
    delete turn.session;
    delete turn.settings;
    delete turn.told;
    delete turn.tellsText;
    turn.sending = false;
    const { markStarted, markEnded } = turn;
    Object.assign(turn, newMarks());
    markStarted();
    markEnded();
  };

  /**
   * The turn's agent said its conversation is too long. A turn that did nothing yet goes on by
   * itself in a new one, handed the conversation so far, once (`turn.afresh`). Never when the
   * conversation held nothing but this turn's message, or the turn runs a command: a new one would
   * be given the same, or nothing. Any other ends, saying whether the task's next message can go on
   * that way: not after a turn that did nothing in a conversation that was new already.
   */
  const tooLong = (turn: Running, held: Held, failure: Failure | undefined): void => {
    const did = didAnything(turn, held, failure);
    // Read before it is asked for, which decides it whatever the answer.
    const isNew = turn.before?.held !== true || wentAfresh(turn.id);
    if (!did && !isNew && turn.before?.command !== true && goesOnAfresh(turn, held)) return;
    finish(turn, "failed", failure, tooLongLine(held.agent, did || !isNew));
  };

  /**
   * Whether the turn goes on by itself in a new conversation, handed the one so far, as its agent
   * said it doesn't have it any more: when one that got too long would (`tooLong`), and only then.
   */
  const goneGoesOn = (turn: Running, held: Held, failure: Failure | undefined): boolean =>
    failure?.kind === "other" &&
    failure.conversationGone === true &&
    !didAnything(turn, held, failure) &&
    turn.before?.held === true &&
    turn.before.command !== true &&
    !wentAfresh(turn.id) &&
    goesOnAfresh(turn, held);

  /** Retire the program as soon as its task takes over, without tying up a worker for the reply. */
  const handedOff = (turn: Running): void => {
    if (!turn.delegated || turn.ended) return;
    finish(turn, turn.stopRequested ? "stopped" : "finished");
    if (turn.session && sessions.get(turn.taskId) === turn.session) {
      void closeSession(turn.taskId, turn.session);
    }
  };

  const reportTools = (taskId: string, report: Payload): void => {
    if (record.view((state) => toolsReported(state, report)) === undefined) return;
    commitAs(taskId, `tools:${randomUUID()}`, "bot.tools.report", report);
  };

  /** Keeps which rules `agent`, the turn's, would not run with, so the bot's settings say so of each. */
  const keepUnheld = (turn: Running, agent: string, unheld: readonly string[]): void => {
    const bot = record.view((state) => {
      const task = state.task(turn.taskId);
      return task && state.bot(task.botId);
    });
    if (bot === undefined || unheld.length === 0) return;
    const botId = bot.id;
    // A list counts only where it says what can't be held.
    const known = bot.tools?.agent === agent && bot.tools.unheld ? bot.tools : undefined;
    const isTool = (pattern: string) => ruleKind(pattern) === "tool";
    const unheldTools = [...(known?.unheldTools ?? []), ...unheld.filter(isTool).map(serverForm)];
    reportTools(turn.taskId, {
      botId,
      agent,
      tools: (known?.tools ?? []).filter(
        (each) =>
          !unheld.some((pattern) => isAboutServer(pattern, each)) &&
          !(isTool(each) && unheldTools.includes(serverForm(each))),
      ),
      unheld: [...(known?.unheld ?? []), ...unheld.filter((pattern) => !isTool(pattern))],
      ...(unheldTools.length > 0 && { unheldTools }),
    });
  };

  /** What a sentence calls the computer a bot works on: `machine`, or this one. */
  const computerOf = (machine: string | undefined): string =>
    machine === undefined
      ? (options.computerName?.() ?? "this computer")
      : (options.machineName?.(machine) ?? "the computer it works on");

  /** A turn ended by an error: the engine's own line as it is, any other error's words cleaned. */
  const failed = (turn: Running, error: unknown, agent?: string): void => {
    if (
      (error instanceof RulesNotHeldError || error instanceof RulesNotHeldThereError) &&
      agent !== undefined
    )
      keepUnheld(turn, agent, error.unheld);
    const botId = record.view((state) => state.task(turn.taskId)?.botId);
    const bot = botId !== undefined && canSendAgain(turn) ? botName(botId) : undefined;
    finish(
      turn,
      "failed",
      failureOf(error),
      error instanceof LineError || error instanceof RulesNotHeldError
        ? error.message
        : error instanceof RulesNotTakenError && agent !== undefined
          ? failureLine(agent, failureOf(error), bot)
          : undefined,
      error instanceof LineError
        ? error.changeFirst
        : bot !== undefined && saysChange(failureOf(error)),
    );
  };

  /**
   * The conversation has the bot's own text as `given` hashes it, as it is now by default: kept, so
   * no later turn tells it.
   */
  const keepGiven = (
    turn: Running,
    held: Held,
    id = "instructions",
    given = held.text && givenAfter(held.given, held.text),
  ): void => {
    held.given = given;
    commitAs(turn.taskId, `${turn.prefix}:${id}`, "turn.session", {
      taskId: turn.taskId,
      agentSessionId: held.sessionId,
      subscriptionId: madeOn(held.subscription, held.machine),
      given: held.given,
      home: held.home,
    });
  };

  /**
   * Runs `save`, a write of the notes `saved` to the bot's memory by a call of the task's session
   * granted `calls`. A conversation that had its memory as it was then has it as saved
   * (`givenSaved`), so the bot isn't told its own save back (#4728). When the memory is full, it goes
   * on in its session too, on any program: each save there also moves an older note out.
   */
  const ownSave = (taskId: string, calls: object, saved: readonly string[], save: () => void) => {
    const held = sessions.get(taskId);
    const turn = active.get(taskId);
    const { preview } = resolveBot;
    if (held?.calls !== calls || turn === undefined || !preview) return save();
    const before = preview(held.botId, taskId);
    save();
    const after = preview(held.botId, taskId);
    if (before === undefined || after === undefined) return;
    const untold = untoldAfter(before, after, saved);
    const [was, now] = [before, after].map((bot) => givenText(bot, held.machine));
    const same = held.key === keyOf(before, held.machine);
    if (same && untold.size === 0 && memoryFull(before)) {
      held.key = keyOf(after, held.machine);
      held.text = now;
    }
    const given = givenSaved(held.given, untold, was, now);
    if (given !== held.given) keepGiven(turn, held, `saved:${++turn.count}`, given);
  };

  /** Once a turn has an answer, a usage limit its subscription was marked with is over. */
  const markAnswered = (turn: Running): void => {
    if (turn.answered || turn.session === undefined) return;
    turn.answered = true;
    sayCarried(turn.taskId, turn.session);
    if (turn.tellsText) keepGiven(turn, turn.session);
    if (turn.session.machine !== undefined) return;
    const subscriptionId = turn.session.subscription;
    // Read first, so a turn on a subscription in use writes nothing more.
    const marked = record.view((state) => state.subscriptionState(subscriptionId)?.outAt != null);
    if (marked)
      commitAs(turn.taskId, `${turn.prefix}:back`, "subscription.back", { subscriptionId });
  };

  /**
   * Before every turn, on a session open or not: the program never runs on a home that is no longer
   * the folder that was added. A home whose identity is not yet kept has it kept now.
   */
  /** Whether a retry's turn may still run in its subscription's folder; any other turn may. */
  const retryFolderHolds = (turnId: string): boolean =>
    record.view((state) => {
      const retryOf = state.turn(turnId)?.retryOf;
      const retry = retryOf === undefined ? undefined : state.retryOf(retryOf);
      return retry === undefined || folderHolds(state, retry);
    });

  /** The folder a named subscription is confirmed on now; null for a default one. */
  const confirmedOn = (subscription: string, named: boolean): string | null =>
    named ? (record.view((state) => state.subscription(subscription)?.homeIdentity) ?? null) : null;
  const confirmedHome = (bot: BotSetup) =>
    confirmedOn(bot.subscription ?? bot.agent, bot.home !== undefined);

  /** What the subscription `bot` runs on is called (`subscriptionName`). */
  const runsOnName = (bot: BotSetup): string =>
    record.view((state) => {
      const found = state.subscription(bot.subscription ?? bot.agent);
      return found === undefined ? (agentNames[bot.agent] ?? bot.agent) : subscriptionName(found);
    });

  const checkHome = (turn: Running, bot: BotSetup): void => {
    if (bot.home === undefined) return;
    const subscription = record.view((state) => state.subscription(bot.subscription ?? bot.agent));
    const report = (payload: Payload) =>
      commitAs(turn.taskId, `${turn.prefix}:home`, "subscription.home", payload);
    if (subscription === undefined || !homeChecked(subscription, report)) {
      throw new HomeChangedError(homeChangedLine(runsOnName(bot), true));
    }
  };

  /**
   * The files the message carries, as the turn's agent is handed them. `givenBefore`: the message
   * was given before a send now cleared its mark.
   */
  const given = (turn: Running, message: Message, givenBefore = false) => {
    if (files === undefined || message.files.length === 0) return [];
    const ids = message.files.map((file) => file.id);
    const botId = record.view((state) => state.task(turn.taskId)?.botId);
    return message.fromBot !== null && botId !== undefined && message.fromBot !== botId
      ? files.receive(
          turn.taskId,
          botId,
          ids,
          givenBefore || record.view((state) => state.given(message.id)),
        )
      : files.give(turn.taskId, ids);
  };

  /** Where the bot reads a file a person sent earlier in the task, for a new conversation there. */
  const pathOf = (taskId: string) => (fileId: string) => {
    try {
      return files?.give(taskId, [fileId])[0]?.path;
    } catch {
      return undefined;
    }
  };

  /**
   * The files the message carries, put on the machine the turn runs on (`MachineHub.carry`) before
   * anything of the message is given there. Undefined when that ended with the turn, or a Stop.
   */
  const carry = async (turn: Running, held: Held, message: Message) => {
    if (files === undefined || message.files.length === 0) return [];
    const fromBot = message.fromBot !== null && message.fromBot !== held.botId;
    const moved = (turn.carrying = new AbortController());
    try {
      const ids = message.files.map((file) => file.id);
      const ends = AbortSignal.any([turn.opening.signal, moved.signal]);
      return await machines!.carry(held.session, files.stored(turn.taskId, ids), ends, fromBot);
    } catch (error) {
      if (turn.ended || turn.stopRequested) return undefined;
      if (closing) throw new EngineClosingError();
      if (moved.signal.aborted) throw new LineError(settingsChangedLine(canSendAgain(turn)));
      if (error instanceof FilesNotSentError) {
        throw new LineError(error.line(options.machineName?.(held.machine!)));
      }
      throw error;
    } finally {
      delete turn.carrying;
    }
  };

  /**
   * Starts or ends the turn's wait on a person. It waits while it asks (its program's requests, and
   * its calls of the engine's tools that ask: an approval or a question) and does nothing else: no
   * work under way but the items its requests and those calls name, the ones each of these was made
   * in, all the way out, and one for each such call whose item isn't known, and no words since it
   * last asked. Its time limit doesn't count the wait, and meanwhile its lane takes no place among
   * the worker's.
   */
  const noteWait = (turn: Running): void => {
    const ids = ({ itemId, within }: AskedCall) => [itemId, within];
    const named = new Set([...turn.asking.values(), ...turn.waits.values()].flatMap(ids));
    const unknown = [...turn.waits.values()].filter(
      (item) => !ids(item).some((id) => id !== undefined && turn.going.has(id)),
    );
    // A call a helper made holds the helper up with it, and the one that started that helper.
    for (const id of named) {
      const outer = id === undefined ? undefined : turn.going.get(id);
      if (outer !== undefined && turn.going.has(outer)) named.add(outer);
    }
    const others = [...turn.going.keys()].filter((itemId) => !named.has(itemId)).length;
    const asks = turn.asking.size + turn.waits.size > 0;
    const waits = asks && !turn.stirred && others <= unknown.length;
    const since = turn.waitingSince;
    if (turn.from !== undefined && waits !== (since !== undefined)) {
      if (since === undefined) turn.waitingSince = awake.now();
      else {
        const now = awake.now();
        turn.waited += now - since;
        turn.waitingSince = undefined;
        if (near && !turn.ended && !turn.limitReached)
          showLimit(
            turn,
            record.view((state) => state.settings().turnLimitMinutes) * 60_000 -
              (now - turn.from - turn.waited),
          );
      }
      // A sleep nobody has read of yet is in that time, and belongs to no wait.
      if (mayHaveSlept())
        lookAwake(false, (slept) => {
          turn.waited += since === undefined ? slept : -slept;
        });
    }
    // Clear the warning as soon as a question opens, before the next timer tick.
    if (waits) near?.set(turn.taskId, undefined);
    // Told each time: the worker takes its place back for an answer, which may leave it waiting.
    turn.rest?.(waits);
  };

  /** Only the helpers of this run that are idle with no answer on its way to them. */
  const blockedTurns = (source: Running): string[] =>
    record.view((state) => {
      const blocked: string[] = [];
      for (const handoff of state.handoffsOf(source.id)) {
        const turn = active.get(handoff.taskId);
        if (!turn || turn.id !== handoff.turnId || turn.ended || turn.waitingSince === undefined)
          continue;
        const requests = [...turn.asking.keys(), ...turn.waits.keys()];
        if (requests.every((id) => state.request(turn.id, id)?.status === "open"))
          blocked.push(turn.id);
      }
      return blocked;
    });

  const showLimit = (turn: Running, left: number) => {
    const says = turn.waitingSince === undefined && !turn.stopRequested;
    const soon = says && left > 0 && left <= LIMIT_SAID_FROM_MS;
    near?.set(turn.taskId, soon ? Math.ceil(left / 60_000) : undefined);
  };
  /**
   * Stops each running turn whose age is past the engine's limit as it is now: the whole run from
   * when it began, but for the time the computer slept and the time it waited on a person's answer.
   */
  const checkLimits = (): void => {
    // Whether it slept is being read: the check comes right after.
    if (awake.looking()) return;
    const limit = record.view((state) => state.settings().turnLimitMinutes) * 60_000;
    for (const turn of [...active.values()]) {
      if (turn.ended || turn.limitReached || turn.from === undefined) continue;
      const left = limit - ((turn.waitingSince ?? awake.now()) - turn.from - turn.waited);
      showLimit(turn, left);
      if (left > 0) continue;
      turn.limitReached = true;
      commitAs(turn.taskId, `${turn.prefix}:limit`, "turn.limit", {
        turnId: turn.id,
        blocked: blockedTurns(turn),
      });
    }
  };
  /** Reads whether the computer slept, then checks: what it slept is out of every turn's age. */
  const lookAwake = (anew?: boolean, fix?: (slept: number) => void): boolean => {
    const late = elapsed() - checkDue;
    const looked = awake.look(anew, fix, late < TURN_LIMIT_CHECK_MS ? 0 : late);
    void looked?.then(() => {
      // What was late until here is read: the check that comes next is late from here only.
      checkDue = Math.max(checkDue, elapsed());
      if (!closing && record.isOpen) checkLimits();
    });
    return looked !== undefined;
  };
  /** When the next check is due. */
  let checkDue = Number.POSITIVE_INFINITY;
  /** Whether the computer may have slept since the last check, with that not read yet. */
  const mayHaveSlept = (): boolean => awake.looking() || elapsed() - checkDue > LATE_CHECK_MS;
  const checkAwake = (): void => {
    if (!mayHaveSlept() || !lookAwake()) checkLimits();
  };
  /**
   * The check, every `TURN_LIMIT_CHECK_MS` while a turn runs, as the check-in scheduler ticks. It
   * stops with the last turn and lives only in this process.
   */
  let cancelLimitCheck: (() => void) | undefined;
  const watchLimits = (): void => {
    if (cancelLimitCheck !== undefined || closing) return;
    checkDue = elapsed() + TURN_LIMIT_CHECK_MS;
    cancelLimitCheck = clock.after(TURN_LIMIT_CHECK_MS, () => {
      cancelLimitCheck = undefined;
      checkAwake();
      if (active.size > 0) watchLimits();
    });
  };
  const stopLimitCheck = (): void => {
    cancelLimitCheck?.();
    cancelLimitCheck = undefined;
    checkDue = Number.POSITIVE_INFINITY;
  };

  /**
   * A Stop its program didn't take, or one that didn't end the turn in time, leaves the turn
   * running as far as anyone here knows: it ends now, and its session with its tools. The wait
   * lasts until the turn ends, not until the program answers: a program can take a Stop and run on.
   */
  const unconfirmed = (turn: Running, held: Held): void => {
    if (turn.ended || turn.session !== held) return;
    finish(turn, "failed", { kind: "other" }, STOP_UNCONFIRMED);
    void closeSession(turn.taskId, held);
  };
  /** From when the Stop is asked, its program's start announced or not. */
  const awaitStop = (turn: Running): void => {
    turn.stopWait ??= clock.after(STOP_CONFIRM_MS, () => {
      // A session still opening is given nothing once open: its turn ends as stopped there.
      if (turn.session !== undefined) unconfirmed(turn, turn.session);
    });
  };
  /**
   * A steer or an answer its machine didn't confirm may have reached the program there: it is
   * never given again, there or here. The turn ends, and its session with it.
   */
  const unconfirmedThere = (turn: Running, held: Held): void => {
    if (!turn.ended) finish(turn, "failed", { kind: "other" }, INPUT_UNCONFIRMED);
    void closeSession(turn.taskId, held);
  };
  /** Counts input given to a machine until the machine says how it went. */
  const unconfirmedUntil = async <T>(held: Held, given: Promise<T>): Promise<T> => {
    if (held.machine === undefined) return given;
    held.unconfirmed += 1;
    try {
      return await given;
    } finally {
      held.unconfirmed -= 1;
    }
  };
  const interrupt = (turn: Running): void => {
    const held = turn.session;
    if (held === undefined) return;
    awaitStop(turn);
    void held.session.interruptTurn().catch(() => unconfirmed(turn, held));
  };

  /**
   * The words of a session that only answers, without the line it asks for more with, which nobody
   * is ever shown; undefined when nothing is left.
   */
  const answered = (turn: Running, event: MessageEvent): MessageEvent | undefined => {
    const { asks, text } = withoutAsks(event.text, event.streaming);
    turn.asks ??= {};
    turn.asks.of ??= asks;
    if (text.trim() !== "") turn.asks.said = true;
    else if (asks !== undefined || event.streaming) return undefined;
    return { ...event, text };
  };

  const onMessage = (turn: Running, event: MessageEvent): void => {
    // Each attempt's replies are its own: one a restart put back never takes an earlier one's.
    const messageId = `${turn.prefix}/${event.id}`;
    if (turn.whole.has(messageId)) return;
    if (event.unfinished) turn.unfinished = true;
    // Words that so far repeat the turn's last words, with nothing between, wait until they are
    // whole: the same words again are left out, and the words said first stand for them (#4745).
    // Words that turn out to be new are shown and written from then on, all of them so far.
    const said = turn.answer.said;
    if (
      said !== undefined &&
      !turn.written.has(messageId) &&
      (turn.echo ?? messageId) === messageId &&
      said.startsWith(event.text)
    ) {
      if (!event.streaming && event.text === said) {
        dropUnwritten(turn, messageId);
        turn.whole.add(messageId);
        markProgress(turn, turn.answer.repeated(event), false);
        return;
      }
      // Held: written if anything else comes first, left out if the run ends first. A program
      // closes the words a run cut short as whole ones, before its end.
      turn.echo = messageId;
      if (event.streaming) delete turn.echoWhole;
      else turn.echoWhole = true;
      turn.unwritten.set(messageId, {
        write: () => store(turn, event, messageId),
        cancel: () => {
          if (turn.echo !== messageId) return;
          delete turn.echo;
          delete turn.echoWhole;
        },
      });
      return;
    }
    if (turn.echo === messageId) dropUnwritten(turn, messageId);
    if (event.streaming) {
      live.publish({ taskId: turn.taskId, turnId: turn.id, messageId, text: event.text });
      // Stored now and then, so the log grows with a reply's duration, not its pieces.
      const last = turn.written.get(messageId);
      if (last !== undefined && elapsed() - last < STREAM_WRITE_MS)
        return writeLater(turn, messageId, () => store(turn, event, messageId));
    }
    store(turn, event, messageId);
  };

  const store = (turn: Running, event: MessageEvent, messageId: string): void => {
    // The first new words after a person's message was taken.
    const first = !turn.written.has(messageId) && turn.took !== undefined;
    const after = first ? { after: turn.took } : {};
    if (first) delete turn.took;
    // A whole reply's links to files in the bot's folder point at those files, handed in the task
    // after it: its place is kept first, with its words as written.
    // Not from another machine: its links name files in its folder there, not here. Nor from a
    // session that only answers, which can reach no file.
    const text =
      event.streaming ||
      replyFiles === undefined ||
      turn.session?.machine !== undefined ||
      turn.session?.ownFolder !== undefined
        ? event.text
        : replyFiles.hand(
            turn.taskId,
            event.text,
            // Its bytes are kept only while this is written: refused, the link stays as written.
            (kind, payload) => report(turn, kind, payload, { now: true }),
            () => {
              if (!turn.written.has(messageId))
                report(
                  turn,
                  "turn.message",
                  { messageId, text: event.text, whole: false, ...after },
                  { key: messageId },
                );
            },
            () => noteBlockedFile(record, turn.taskId, turn.id, clock.now()),
          );
    dropUnwritten(turn, messageId);
    turn.written.set(messageId, elapsed());
    if (!event.streaming) {
      turn.whole.add(messageId);
    }
    report(
      turn,
      "turn.message",
      { messageId, text, whole: !event.streaming, ...after },
      { key: messageId },
    );
    if (!event.streaming && turn.answer.add(messageId, event))
      markProgress(turn, [messageId], true);
  };

  const markProgress = (turn: Running, messageIds: string[], progress: boolean): void => {
    if (messageIds.length > 0) report(turn, "turn.progress", { messageIds, progress });
  };

  /** The one id the line about a new conversation is said under. */
  const lineId = (taskId: string, conversation: string) => `fresh:${taskId}:${conversation}`;
  const owedLineId = (taskId: string, conversation: string) =>
    `fresh-owed:${taskId}:${conversation}`;
  const owedHistoryId = (taskId: string, conversation: string) =>
    `history-owed:${taskId}:${conversation}`;
  /**
   * What a conversation that began new is still owed, by the record: the conversation so far, until
   * an ordinary turn takes it (its first turns ran a command, or never reached the program), and
   * then its line, until its first answer. A session that goes on with it gives it what it is owed,
   * after a restart too.
   */
  const owedTo = (taskId: string, conversation: string): "history" | "line" | undefined => {
    const ids = [lineId, owedLineId, owedHistoryId].map(
      (idOf) => `${REPORT_ID_PREFIX}${idOf(taskId, conversation)}`,
    );
    const decided = record.decided(ids);
    const [said, line, history] = ids.map((id) => decided.has(id));
    if (said) return undefined;
    if (line) return "line";
    return history ? "history" : undefined;
  };

  const onSession = (taskId: string, held: Held, event: SessionEvent): void => {
    // A replacement can keep the same conversation id. Forget both fields even if
    // the new program says nothing, including for a session that only answers.
    if (
      event.retired ||
      event.conversationGone ||
      (event.agentSessionId !== undefined && event.agentSessionId !== held.report?.agentSessionId)
    ) {
      delete held.report;
      const turn = active.get(taskId);
      if (turn?.session === held) delete turn.settings;
    }
    if (event.status === "closed") {
      if (sessions.get(taskId) === held) {
        held.over = event.failure ?? { kind: "process_ended" };
        void closeSession(taskId, held);
      }
      const turn = active.get(taskId);
      if (turn?.session === held && turn.delegated) return handedOff(turn);
      if (turn?.session !== held) return;
      // The engine closed while its files went: the next start ends it, as any run left on a machine.
      if (closing && turn.carrying !== undefined) return;
      // What it was given and never confirmed is why it ended, more than its machine's going, and
      // that more than its program's end.
      if (held.unconfirmed > 0) finish(turn, "failed", { kind: "other" }, INPUT_UNCONFIRMED);
      else if (!turn.sending && machines?.cut(held.session) === true) waitsAgain(turn);
      else if (held.machine !== undefined && machines?.dropped(held.session) === true) {
        // Given its input there, it may have run on: how it ended is never taken as known.
        if (!turn.sending) waitsAgain(turn);
        else {
          const line = cutOffLine(botName(held.botId), options.machineName?.(held.machine));
          finish(turn, "failed", { kind: "machine_away" }, line);
        }
      } else if (turn.carrying !== undefined && !carriedAgain.has(turn.id)) {
        // Its machine can close it as the oldest idle one while its files wait here for another
        // chat's. It was given nothing, so it goes again, once.
        carriedAgain.add(turn.id);
        waitsAgain(turn);
      } else finish(turn, "failed", { kind: "process_ended" });
      return;
    }
    // Claude Code says it with no id, the new conversation's id following.
    if (event.conversationGone === true) {
      held.gone = true;
      held.holds = false;
      // Found out only after a turn took it, as Claude Code does: its adapter gives the new one all of it.
      held.tookHistory = held.carries && held.history === undefined;
      held.carriedTo = undefined;
    }
    const id = event.agentSessionId;
    if (id === undefined) return;
    // A session of a folder no longer confirmed: what it says of itself is not kept, and so never
    // as the new folder's. Checked here, and kept with the folder in the same write, nothing between.
    if (
      held.ownFolder === undefined &&
      held.home !== confirmedOn(held.subscription, held.home !== null)
    )
      return;
    const { model, effort, tier } = event;
    // Agents that require a model confirm it separately for each prompt. Their opening
    // settings still describe the session, even when the prompt runs on something else.
    const report = (held.report ??= { agentSessionId: id });
    if (held.agent === "claude") {
      // The model its reply came from, which says nothing of a later run's. An engine on another
      // computer from before it said each turn's says only this.
      const turn = active.get(taskId);
      if (model !== undefined && turn?.session === held)
        turn.settings ??= { type: "turn_settings", turnId: turn.id, model };
    } else if (!isKnown(held.agent) || runsWithoutModel(held.agent)) {
      if (model !== undefined) report.model = model;
      if (effort !== undefined) report.effort = effort;
    }
    if (held.ownFolder !== undefined) return;
    // The same session again tells only of a model: Claude Code says the one that answered with
    // its first reply. One report a session carries a model, whichever process says it first, so
    // the record keeps one through resumes and restarts.
    const again = id === held.sessionId;
    // The summary may lack what it was told or saved since it opened: only its start text is sure.
    const compacted = again && event.compacted === true;
    if (compacted) held.told = held.startTold;
    if (again && event.model === undefined && (!compacted || held.given === held.startHash)) return;
    held.sessionId = id;
    // Another conversation than the one it asked for began with the start text of now.
    if (!again || compacted) held.given = held.startHash;
    const isNew = !again && (held.gone || held.moved || (held.fresh && held.carries));
    // Kept before the conversation is the task's: a restart never goes on with it unaware.
    if (isNew && held.carries && !held.tookHistory) {
      commitAs(taskId, owedHistoryId(taskId, id), "turn.history.owed", { taskId });
    }
    const key = compacted
      ? `session-compacted:${randomUUID()}`
      : model === undefined
        ? `session:${taskId}:${held.subscription}:${id}`
        : `session-model:${taskId}:${id}`;
    commitAs(taskId, key, "turn.session", {
      taskId,
      agentSessionId: id,
      subscriptionId: madeOn(held.subscription, held.machine),
      ...(held.given !== undefined && { given: held.given }),
      // The folder this session was opened in, kept with the id only while it is still the one
      // confirmed (the decider's check). It goes no further than this engine's own command.
      home: held.home,
      ...(!again && (held.fresh || held.moved || held.gone) && { begun: true }),
      ...(model === undefined ? {} : { model }),
      ...(effort === undefined ? {} : { effort }),
      ...(tier === undefined ? {} : { tier }),
    });
    // A new conversation where one was before: the task says whether what was said went with it,
    // that it did only once a turn has taken it.
    if (isNew) {
      held.moved = false;
      held.gone = false;
      held.fresh = false;
      if (!held.carries) {
        commitAs(taskId, lineId(taskId, id), "turn.line", {
          taskId,
          text: FRESH_CONVERSATION_LINE,
        });
      } else if (!held.noLine) {
        held.carriedTo = id;
        sayCarried(taskId, held);
      }
    }
  };

  /**
   * The task's line that its new conversation has what was said, once a turn has taken it. A turn
   * that went on in one by itself says it only with its first answer there: that one may be too long
   * as well, and the turn's card would then say the opposite. Stopped before that answer, it is
   * owed until the conversation gives one, in another session or after a restart too.
   */
  const sayCarried = (taskId: string, held: Held): void => {
    const id = held.carriedTo;
    if (id === undefined || !held.tookHistory) return;
    const turn = active.get(taskId);
    const waits = turn?.session === held && !turn.answered;
    if (waits && (wentAfresh(turn.id) || owedTo(taskId, id) === "line")) {
      commitAs(taskId, owedLineId(taskId, id), "turn.line.owed", { taskId });
      return;
    }
    held.carriedTo = undefined;
    commitAs(taskId, lineId(taskId, id), "turn.line", {
      taskId,
      text: held.anew ? begunAnewLine(botName(held.botId)) : carriedOnLine(held.agent),
    });
  };

  /**
   * What the program said of itself, as a line in the task: a warning, at most
   * `WARNING_LINES_A_TURN` a turn and the rest counted at its end, and only while a turn of the
   * session runs; a tool server that did not start, once an agent session by its report's id, so a
   * resume or a restart does not say it again. Its words, a path in them named only as one, cut.
   */
  const onNotice = (taskId: string, held: Held, event: NoticeEvent): void => {
    const { notice } = event;
    if (notice.kind === "engine_tools_ready") {
      // Up, by the program's word, while the engine never heard from it: the program has another
      // server under the engine's tool server's name. Said once an agent session.
      if (held.heard === undefined || held.heard()) return;
      held.shadowed = true;
      const session = held.sessionId ?? held.unnamed;
      commitAs(taskId, `tools-shadowed:${taskId}:${session}`, "turn.notice", {
        taskId,
        toolsShadowed: held.agent,
      });
      return;
    }
    if (notice.kind === "folder_tools_off") {
      // Once in a chat, whatever session of it says so.
      commitAs(taskId, `folder-tools-off:${taskId}`, "turn.notice", {
        taskId,
        folderToolsOff: true,
      });
      return;
    }
    if (notice.kind === "folder_asks_each") {
      commitAs(taskId, `folder-asks-each:${taskId}`, "turn.notice", {
        taskId,
        folderAsksEach: true,
      });
      return;
    }
    if (notice.kind === "folder_settings_off") {
      // Again only once something else is missing, whatever session, program or start says it.
      const { helpers, mark, missing, skills } = notice;
      commitAs(taskId, `folder-settings-off:${taskId}:${mark}`, "turn.notice", {
        taskId,
        folderSettingsOff: { helpers, ...(missing && { missing }), ...(skills && { skills }) },
      });
      return;
    }
    if (notice.kind === "asks_without") {
      // Said before each message goes; kept once, with its chat's one line (`turn.asks-without`).
      const running = active.get(taskId);
      const parts = notice.parts.join(",");
      if (!running || record.view((state) => state.saidWithout(held.botId)) === parts) return;
      const { id: turnId } = running;
      commitAs(taskId, `asks-without:${turnId}`, "turn.asks-without", {
        ...{ taskId, turnId, agent: held.agent, parts },
      });
      return;
    }
    if (notice.kind === "tool_server_failed") {
      const name = failureText(notice.name, LINE_TOOL_SERVER_CHARS);
      if (name === null) return;
      const session = held.sessionId ?? held.unnamed;
      commitAs(taskId, `tool-server:${taskId}:${session}:${name}`, "turn.notice", {
        taskId,
        toolServer: name,
      });
      return;
    }
    const turn = active.get(taskId);
    if (turn === undefined || turn.ended || (turn.session ?? held) !== held) return;
    if (notice.kind === "file_unsaid") {
      // Once a turn: it names no file.
      commitAs(taskId, `${turn.prefix}:file-unsaid`, "turn.notice", {
        ...{ taskId, agent: held.agent, fileUnsaid: true },
      });
      return;
    }
    turn.warnings.agent = held.agent;
    // One past the turn's lines is only counted: its words are never cleaned, however long.
    if (turn.warnings.said >= WARNING_LINES_A_TURN) {
      turn.warnings.more += 1;
      return;
    }
    const text = failureText(notice.text, LINE_WARNING_CHARS);
    if (text === null) return;
    turn.warnings.said += 1;
    commitAs(taskId, `${turn.prefix}:warning:${turn.warnings.said}`, "turn.notice", {
      taskId,
      agent: held.agent,
      warning: text,
    });
  };

  const onEvent = (taskId: string, held: Held, event: AgentEvent): void => {
    if (event.type === "session") return onSession(taskId, held, event);
    if (event.type === "notice") return onNotice(taskId, held, event);
    if (event.type === "limits") {
      if (held.machine !== undefined) return;
      // An old session can still be finishing a turn after a replacement folder was confirmed.
      if (held.home !== confirmedOn(held.subscription, held.home !== null)) return;
      // Nor is what it says of the account signed in since.
      if (held.account !== limitReads?.account(held.subscription)) return;
      // The record merges it into what it has, and keeps nothing when nothing changed.
      commitAs(taskId, `limits:${randomUUID()}`, "subscription.limits", {
        subscriptionId: held.subscription,
        limits: event.limits,
      });
      return;
    }
    if (held.ownFolder !== undefined && (event.type === "commands" || event.type === "tools"))
      return;
    if (event.type === "commands") {
      // The record keeps the bot's last list, when it is still the bot's agent and subscription;
      // a list it keeps already is not reported at all.
      const report = {
        botId: held.botId,
        agent: held.agent,
        subscription: held.subscription,
        commands: [...event.commands],
      };
      if (record.view((state) => commandsReported(state, report)) === undefined) return;
      commitAs(taskId, `commands:${randomUUID()}`, "bot.commands.report", report);
      return;
    }
    if (event.type === "tools") {
      // The bot's last list under its agent: what its settings offer to deny.
      return reportTools(taskId, {
        botId: held.botId,
        agent: held.agent,
        tools: [...event.tools],
        ...(event.unheld && { unheld: [...event.unheld] }),
        ...(event.unheldTools && { unheldTools: [...event.unheldTools] }),
      });
    }
    const turn = active.get(taskId);
    // Work that outlives its turn is not the next turn's.
    if (turn === undefined || turn.session !== held || event.turnId !== turn.id) return;
    if (event.type === "turn_settings") {
      turn.settings = event;
      return;
    }
    if (event.type === "loading") return loading?.set(taskId, event.loading);
    // Over only as its adapter says so or the turn ends: other events can be a helper's.
    if (event.type === "trying_again")
      return event.trying === null
        ? live.triedAgain(taskId, turn.id)
        : live.tryAgain(taskId, turn.id, event.trying);
    // Kept as the turn ends, in that commit, whatever ends it.
    if (event.type === "usage") {
      const { type: _type, turnId: _turnId, ...said } = event;
      if (held.ownFolder === undefined)
        turn.usage.set(held.sessionId, { ...said, conversation: held.sessionId });
      // A session that only answers is opened for this turn: its conversation's total is the turn's.
      else turn.usage.set(held.ownFolder, { ...said, of: "turn", conversation: null });
      return;
    }
    if (
      event.type !== "turn_ended" &&
      (event.type !== "message" || `${turn.prefix}/${event.id}` !== turn.echo)
    )
      releaseEcho(turn);
    // Only the receipt for the accepted start can still add to this turn. In particular,
    // never let another message, command or question turn into a second attempt at the work.
    if (
      turn.delegated &&
      (event.type !== "work_item" ||
        event.kind !== "tool_call" ||
        event.status !== "completed" ||
        event.startedTaskId !== turn.delegated.taskId)
    ) {
      return handedOff(turn);
    }
    switch (event.type) {
      case "turn_started":
        if (turn.told !== undefined) held.told = turn.told;
        turn.markStarted();
        // A Stop sent as it started is given again: a program may take one only once it has the turn.
        if (turn.stopRequested) interrupt(turn);
        return;
      case "message": {
        markAnswered(turn);
        turn.stirred = true;
        noteWait(turn);
        if (held.ownFolder === undefined) return onMessage(turn, event);
        const words = answered(turn, event);
        return words && onMessage(turn, words);
      }
      case "work_item": {
        markAnswered(turn);
        const { id: itemId, kind, status } = event;
        if (status === "running") turn.going.set(itemId, event.within);
        else turn.going.delete(itemId);
        noteWait(turn);
        // A program may send a thought piece by piece, all of it so far each time. It is stored as
        // a reply is: now and then while it goes on, and whole once it ends.
        const thought = kind === "thinking" && status === "running";
        const last = turn.written.get(itemId);
        const later = thought && last !== undefined && elapsed() - last < STREAM_WRITE_MS;
        if (kind !== "thinking") markProgress(turn, turn.answer.act(itemId), true);
        // Named in the bot's folder, so no full path is written. A file-change item is titled by
        // those names only, never by what the agent called it. A path the item reported through a
        // link stays outside for it.
        const item = `${turn.id}\0${itemId}`;
        // Each path is named once, so the title, the detail and the list say the same of it.
        const named = event.changes && held.named.report(event.changes, item);
        const changes = named?.changes.map((change) =>
          // A change on another computer never names a file to read on this one.
          held.machine === undefined
            ? change
            : { ...change, path: change.path.split("/").at(-1)!, outside: true as const },
        );
        const files = kind === "file_change";
        const title = files ? fileChangeTitle(changes ?? []) : event.title;
        const said = files
          ? withoutPaths(named ?? held.named.report([], item), event.changes ?? [], event.detail)
          : event.detail;
        const detail =
          held.ownFolder === undefined || typeof said !== "string"
            ? said
            : withoutAsks(said, status === "running").text;
        const changed =
          changes === undefined
            ? {}
            : { changes: changes.slice(0, ITEM_CHANGES_MAX), changesTotal: changes.length };
        // The files the person gave the bot that this read. One given since it began isn't it, and
        // a machine bots work on names files of its own. A read whose start was never reported
        // counts from the start of its turn.
        if (status === "running" && !turn.began.has(itemId)) turn.began.set(itemId, clock.now());
        const began = turn.began.get(itemId) ?? turn.startedAt ?? clock.now();
        const filesRead =
          status !== "completed" || held.machine !== undefined || event.reads === undefined
            ? []
            : givenFilesRead(
                held.givenFolder,
                event.reads,
                record.referencesGiven(held.botId).filter((each) => each.addedAt <= began),
              );
        // A done call whose answer carried the engine's receipt is the engine's own, from now.
        if (event.engineReceipt !== undefined && status !== "running" && held.shadowed !== true) {
          const call = held.redeem?.(turn.id, event.engineReceipt, itemId);
          if (call !== undefined) markEngine(turn, { ...call, itemId }, false);
        }
        // The call says a file's name to everyone before the owner is asked about the file.
        const {
          path,
          file,
          files: sent,
        } = (event.input ?? {}) as { path?: unknown; file?: unknown; files?: unknown };
        if (
          kind === "tool_call" &&
          record.view((state) => {
            const tool = turn.engine.get(itemId)?.tool ?? title;
            // A page or app call can hold the whole document before its owner sees the card.
            if (/(?:preview_page|render_page|make_app|read_app|revise_app)$/.test(tool))
              return state.severalPeople();
            return (
              /(?:send_file|message_bot|send_gmail|set_bot_picture)$/.test(tool) &&
              hidesPaths(state, [path, file, ...(Array.isArray(sent) ? sent : [])])
            );
          })
        )
          turn.unnamed.add(itemId);
        const unnamed = turn.unnamed.has(itemId);
        // A refused call's row says its words for the person; what the bot was told is kept beside.
        const call = turn.engine.get(itemId);
        const forPerson = call?.forPerson;
        // A normal reply can tell the bot to stop. It doesn't mean the Mac did what was asked.
        const heldBack = call?.tool === "computer" && forPerson !== undefined;
        const shown: Payload = {
          itemId,
          kind,
          status: heldBack && status === "completed" ? "failed" : status,
          title,
          detail: forPerson ?? (unnamed ? null : (detail ?? null)),
          ...(!unnamed && forPerson !== undefined && { told: detail }),
          ...changed,
          ...(event.startedTaskId === undefined ? {} : { startedTaskId: event.startedTaskId }),
          ...engineFields(call),
          ...(filesRead.length > 0 && { filesRead }),
          ...(status === "completed" && event.onlyReads === true && { onlyReads: true }),
        };
        if (kind === "tool_call") turn.reported.set(itemId, shown);
        const write = () => {
          if (thought) turn.written.set(itemId, elapsed());
          report(
            turn,
            "turn.item",
            { ...shown, ...inputOf(turn, itemId, files || unnamed ? undefined : event.input) },
            // Of a thought, all of it so far comes each time.
            kind === "thinking" ? { key: itemId } : {},
          );
        };
        if (later) writeLater(turn, itemId, write);
        else {
          dropUnwritten(turn, itemId);
          write();
        }
        // A call the bot's rules refused is a row in the chat: what, and the rule. Once an item.
        if (event.blocked !== undefined && status === "failed" && turn.kept <= KEPT_A_TURN) {
          const row = { taskId, blocked: event.blocked.what, rule: event.blocked.rule };
          if (!takes(turn, row)) return;
          const noted = commitAs(taskId, `${turn.prefix}:blocked:${itemId}`, "turn.notice", row);
          // One of the engine's own tools, refused before it reached the engine: a call that names
          // a connected account is a row in that account's access history too, once however often
          // it is reported. A bot on another machine is offered no such tool, so nothing its
          // machine says is kept there.
          if (
            noted?.committed === true &&
            held.machine === undefined &&
            held.shadowed !== true &&
            kind === "tool_call" &&
            event.title.startsWith(ENGINE_TOOLS)
          )
            refusedAccess(record, held.botId, event.title.slice(ENGINE_TOOLS.length), event.input);
        }
        if (turn.delegated) handedOff(turn);
        return;
      }
      case "request": {
        const { id: requestId, kind, prompt, options: choices, status, action, itemId } = event;
        if (status === "open") {
          turn.asking.set(requestId, event);
          turn.stirred = false;
        } else {
          turn.asking.delete(requestId);
          if (status === "answered" && kind === "question" && !hasUnfinishedMessage(turn))
            turn.answer.took(requestId);
        }
        noteWait(turn);
        report(turn, "turn.request", {
          requestId,
          kind,
          prompt,
          options: [...choices],
          status,
          ...(action === undefined ? {} : { action }),
          ...(itemId === undefined ? {} : { itemId }),
          ...(event.text === undefined ? {} : { text: event.text }),
          ...(event.textCut === true ? { textCut: true } : {}),
          ...(event.ownerOnly === true ? { ownerOnly: true } : {}),
          ...(event.ruleAsked === true ? { ruleAsked: true } : {}),
          ...(event.secret === true ? { secret: true } : {}),
          ...(event.optionsOnly === true ? { optionsOnly: true } : {}),
          ...(event.several === true ? { several: true } : {}),
          ...(event.unanswered === true ? { unanswered: true } : {}),
        });
        return;
      }
      case "turn_ended": {
        // It can go on in another session from here.
        live.triedAgain(taskId, turn.id);
        if (event.outcome === "failed" && isTooLong(event.failure)) {
          return tooLong(turn, held, event.failure);
        }
        if (event.outcome === "failed" && goneGoesOn(turn, held, event.failure)) return;
        const old = event.outcome === "failed" ? tooOldFor(event.failure) : undefined;
        if (old !== undefined) {
          const name = agentNames[held.agent] ?? held.agent;
          const line = programNeedsLine(name, old, computerOf(held.machine));
          return finish(turn, "failed", { kind: "other" }, line);
        }
        if (
          event.outcome === "failed" &&
          event.failure.kind === "process_ended" &&
          event.failure.unsure === true
        ) {
          const name = agentNames[held.agent] ?? held.agent;
          const line = stoppedUnsaidLine(name, botName(held.botId));
          return finish(turn, "failed", event.failure, line, true);
        }
        // All it said was the line that asks for more: once, the turn goes on with that.
        if (event.outcome === "finished" && turn.more && turn.asks?.of && !turn.asks.said) {
          return turn.stopRequested ? finish(turn, "stopped") : leaves(turn, held);
        }
        if (event.outcome === "failed" && isFolderChanged(event.failure)) {
          return finish(turn, "failed", event.failure, folderChangedLine(canSendAgain(turn)));
        }
        // Its key comes from the settings this run left out: no sign-out, so it isn't counted as one.
        if (
          event.outcome === "failed" &&
          event.failure.kind === "not_signed_in" &&
          event.failure.withoutSettings === true &&
          options.signIns?.signsInByKeyHelper?.(held.subscription) === true
        ) {
          return finish(turn, "failed", { kind: "other" }, CANT_USE_SIGN_IN, true);
        }
        return finish(
          turn,
          event.outcome,
          event.outcome === "failed" ? event.failure : undefined,
          event.outcome === "failed"
            ? failureLine(
                held.agent,
                event.failure,
                canSendAgain(turn) ? botName(held.botId) : undefined,
                botName(held.botId),
              )
            : undefined,
          event.outcome === "failed" && canSendAgain(turn) && saysChange(event.failure),
        );
      }
    }
  };

  /**
   * Whether a session of the bot is opened to ask before changes, as it then does to its end;
   * "never" on a program the engine can't hold to it, whose bots have no such setting.
   */
  const opensAsking = (bot: BotSetup): boolean | "never" =>
    canAskFirst(agents, bot.agent) ? bot.permissions === "ask" : "never";

  /** The start text of a session of `task`, a turn's and a preview's alike. */
  const startOf = (
    task: Task,
    bot: BotSetup,
    adapter: AgentAdapter | undefined,
    machine: string | undefined,
  ) => {
    // An agent that asks as its own settings say is given no mode, and its start text names none.
    const ownPermissions = adapter?.capabilities().ownPermissions === true;
    const { permissions: _permissions, ...unmoded } = bot;
    return situation?.start(task, ownPermissions ? unmoded : bot, machine);
  };

  // A new model, effort or speed goes with the turn; only a dropped one opens the session anew.
  const keyOf = (bot: BotSetup, machine: string | undefined): string => {
    const { model: _model, effort: _effort, fast: _fast, parts: _parts, ...setup } = bot;
    return JSON.stringify({ ...setup, machine });
  };

  /** Whether a turn on `choice` goes on in the session `kept`, or opens one anew; `skills` are the bot's now. */
  const keeps = (
    kept: Held,
    bot: BotSetup,
    adapter: AgentAdapter,
    choice: TurnChoice,
    machine: string | undefined,
    skills: SkillMarks | undefined,
  ) => {
    // An agent held to one model a session opens anew for another, carrying on the conversation.
    const remodel =
      adapter.capabilities().modelPerSession === true && kept.choice.model !== choice.model;
    // A program may look for skills only as it starts. Skills that can't be read now are not taken as
    // changed.
    const reskilled =
      skills !== undefined && (kept.skills === undefined || skillsChanged(kept.skills, skills));
    // A session belongs to the folder it was opened in: another confirmed in its place opens anew.
    // So does another sign-in there: a program that runs goes on with the one it started on.
    return (
      kept.key === keyOf(bot, machine) &&
      kept.home === confirmedHome(bot) &&
      (machine !== undefined || kept.account === limitReads?.account(kept.subscription)) &&
      !drops(kept.choice, choice) &&
      !remodel &&
      !reskilled &&
      kept.outdatings === (outdatings.get(kept.botId) ?? 0) &&
      kept.unconfirmed === 0
    );
  };

  /** The conversation a new session of `task` opened in `openedIn` carries on, if any. */
  const carriedOn = (
    task: Task,
    bot: BotSetup,
    adapter: AgentAdapter,
    openedIn: string | null,
    machine?: string,
  ) => {
    const saved = record.view((state) => ({
      id: state.task(task.id)?.agentSessionId ?? null,
      subscription: state.task(task.id)?.agentSubscription ?? null,
      made: state.agentHome(task.id),
      given: state.agentGiven(task.id),
    }));
    const subscription = bot.subscription ?? bot.agent;
    const earlier = adapter.capabilities().canResumeAfterRestart ? saved.id : null;
    const text = givenText(bot, machine);
    // A conversation made under one home cannot be carried on under another, nor in another folder,
    // nor one given its instructions by the engine as one whose program loads them.
    const moved =
      earlier !== null &&
      (saved.subscription !== madeOn(subscription, machine) ||
        (machine === undefined && engineGave(saved.given) !== (text?.gives === true)) ||
        !conversationGoesOn(bot.home !== undefined, saved.made, openedIn));
    const resume = moved ? null : earlier;
    const given = resume === null ? text?.hash : (saved.given ?? undefined);
    const last = lastTold.get(task.id);
    const told = resume !== null && last?.conversation === resume ? last.told : undefined;
    return { saved, subscription, moved, resume, text, given, told };
  };

  /**
   * `held` once its program has shown that it started, or `off`. One that ends before that was given
   * nothing, so a turn is written as given only from then on.
   */
  const onceStarted = async (held: Held, off: AbortSignal): Promise<Held> => {
    if (held.session.started !== undefined) {
      await until(held.session.started(), off);
      if (closing) throw new EngineClosingError();
    }
    return held;
  };

  /** The models the bot's subscription's program last listed, or null. */
  const modelsOf = (bot: { agent: string; subscription?: string | null }): KeptModel[] | null =>
    record.view((state) => {
      const subscription = bot.subscription ?? bot.agent;
      const stored =
        state.subscriptionState(subscription)?.models ??
        state.subscriptionState(bot.agent)?.models ??
        null;
      return stored === null ? null : (JSON.parse(stored) as KeptModel[]);
    });

  /**
   * The task's own model, when the list its bot's program gave, here or on `machine`, doesn't have
   * it: `turn.model.left` decides whether the bot left it behind. With no list known it stays.
   */
  const leaveModel = (turn: Running, { botId, model }: Task, machine: string | undefined): void => {
    const bot = model === null ? undefined : record.view((state) => state.bot(botId));
    if (bot === undefined || model === null) return;
    const listed =
      machine === undefined ? modelsOf(bot) : machines?.models(machine, bot.agent, true);
    if (!listed?.length || entryFor(listed, model) !== undefined) return;
    const id = `${turn.id}:model-left:${randomUUID()}`;
    mustCommit(turn.taskId, id, "turn.model.left", { turnId: turn.id, model });
  };

  const sessionFor = async (
    task: Task,
    messageId: string,
    bot: BotSetup,
    adapter: AgentAdapter,
    choice: TurnChoice,
    turn: Running,
    machine: string | undefined,
    updates: number,
    canStart: () => boolean,
    reopened = false,
  ): Promise<Held | undefined> => {
    const off = AbortSignal.any([turn.halted.signal, stopLinks.signal]);
    const localSkills = machine === undefined && bot.onlyAnswers === undefined;
    // A kept session also waits for links the previous run is still making.
    const pending = localSkills && linking.get(task.botId);
    if (pending) {
      await until(pending, off);
      if (closing) throw new EngineClosingError();
      if (calledOff(turn, task.id)) return undefined;
      checkFolder(task.botId);
    }
    const key = keyOf(bot, machine);
    const kept = sessions.get(task.id);
    const skillsNow = marksOf(machine, turn.skillsBefore?.skills);
    if (
      kept !== undefined &&
      kept.updates === updates &&
      keeps(kept, bot, adapter, choice, machine, skillsNow)
    ) {
      kept.closeIdle?.();
      kept.closeIdle = undefined;
      // A Stop may have ended the run it was opened for before its program started.
      return onceStarted(kept, off);
    }
    // One closed before, as idle or by a Stop, can still have its program in the conversation.
    const closed = kept === undefined ? ending.get(task.id) : closeSession(task.id, kept);
    if (closed !== undefined) await until(closed, off);
    // A settings edit during linking can miss the helper's list. Keep the skills it
    // started with so the next turn opens a fresh session for that edit.
    const openedWith = localSkills ? marksOf(machine, readSkills(task.botId)) : undefined;
    if (localSkills && skills !== undefined) await linkFor(turn, task.botId, off);
    if (closing) throw new EngineClosingError();
    if (calledOff(turn, task.id)) return undefined;
    // A program no longer chosen may refuse to open. Recheck before asking it to start.
    if (localSkills && skills !== undefined && !canStart()) return undefined;
    checkFolder(task.botId);
    // Read again after that wait, together and with nothing between them and the open: the folder
    // on disk, the folder confirmed now, and the conversation kept with the folder it was made in.
    // What was read before the wait may be of a folder replaced and confirmed meanwhile.
    checkHome(turn, bot);
    const openedIn = confirmedHome(bot);
    const { saved, subscription, moved, resume, text, given, told } = carriedOn(
      task,
      bot,
      adapter,
      openedIn,
      machine,
    );
    const onlyAnswers = bot.onlyAnswers !== undefined;
    const ownPermissions = adapter.capabilities().ownPermissions === true;
    const elsewhere = worksElsewhere(machine);
    const start = onlyAnswers ? undefined : startOf(task, bot, adapter, machine);
    const ownAndRules = [bot.instructions, bot.rules ?? ""].filter((part) => part !== "");
    // The token is made here and lives only as long as this session. Its calls of the engine's
    // tools are told to this session's turns alone.
    const calls = {};
    // By this engine's own adapter of that kind: a machine that says so of its program never lets a
    // call go without its ticket.
    const proves = (machine === undefined ? adapter : agents.get(bot.agent))?.capabilities();
    const granted = (onlyAnswers ? undefined : tools)?.grant(task.botId, task.id, {
      engineCall: (call) => engineCall(task.id, calls, call),
      saving: (saved, save) => ownSave(task.id, calls, saved, save),
      // Whether its calls come with no ticket, or each with its own.
      ...(proves?.engineReceipts === true && { receipts: true }),
      ...(proves?.engineTickets === true && { tickets: true }),
      elsewhere,
      ...(machine !== undefined && { sendsFiles: machines?.sendsFiles(machine) === true }),
      waiting(turnId, requestId, waits, item = {}) {
        const turn = active.get(task.id);
        if (turn?.id !== turnId) return;
        if (waits) {
          turn.waits.set(requestId, item);
          turn.stirred = false;
        } else turn.waits.delete(requestId);
        noteWait(turn);
      },
      // Wherever the session runs, but not for a program that never asks first, by this engine's own
      // adapter of its kind. The session is told the tools from the grant, so one of the two asks.
      asks: proves?.ownPermissions !== true,
      ...(elsewhere && bot.askFirst !== undefined && { askFirst: bot.askFirst }),
      asksChanges: opensAsking(bot),
      ...(bot.forWork !== undefined && { work: true }),
    });
    // Held the moment it opens, so a close or a delete from then on closes it with the others.
    let held: Held | undefined;
    const secrets = [...(bot.secrets ?? []), ...(granted ? [granted.toolServer.bearerToken] : [])];
    // Its reports are named in the folder as it is before the program starts in it.
    const otherNames = otherNamesOf(bot.folder);
    const named = changeNamer(bot.folder, otherNames);
    // What was said before this turn's message, for a conversation that turns out new. A resumed
    // one holds it already, and its agent gives the program none of it.
    const history = onlyAnswers
      ? undefined
      : taskHistory(record, {
          taskId: task.id,
          before: messageId,
          timeZone: zone(),
          readTask: granted !== undefined,
          elsewhere,
          asks: opensAsking(bot) === true,
          ...(machine === undefined && { pathOf: pathOf(task.id) }),
        });
    const { noLine, anew } = record.view((state) => state.lineFor(task.id, messageId));
    const ownFolder = onlyAnswers ? mkdtempSync(join(tmpdir(), "clawtrate-answer-")) : undefined;
    // Read last, so a change from here on, even while it opens, is one the next turn finds.
    const outdated = outdatings.get(task.botId) ?? 0;
    const account = limitReads?.account(subscription);
    const input: OpenSessionInput = {
      cwd: bot.folder,
      instructions: start?.text ?? ownAndRules.join("\n"),
      env,
      ...(bot.home === undefined ? {} : { home: bot.home }),
      ...(resume ? { resumeSessionId: resume } : {}),
      ...choice,
      ...(bot.permissions === undefined || ownPermissions
        ? {}
        : { permissionMode: bot.permissions }),
      ...((bot.forWords === true || bot.forWork !== undefined) && { asksEveryTime: true }),
      ...(bot.forWork !== undefined && { ownFolderOnly: true }),
      ...(bot.botRules === undefined ? {} : { rules: bot.botRules }),
      ...(bot.askFirst === undefined ? {} : { askFirst: bot.askFirst }),
      ...(files === undefined ? {} : { filesFolder: files.folder(task.id) }),
      ...(granted === undefined ? {} : { toolServer: granted.toolServer }),
      // Its program reaches the engine's tools before it can call one: until a request has come with
      // the session's token, or once another server has the name, its program's calls are asked about.
      // One on a machine bots work on is told only if its bot asks: else that machine's limit decides.
      ...(granted?.asks &&
        (!elsewhere || bot.permissions === "ask") && {
          engineAsks: {
            tools: granted.asks,
            own: () => granted.heard?.() === true && held?.shadowed !== true,
          },
        }),
      ...(secrets.length === 0 ? {} : { secrets }),
      signal: turn.opening.signal,
    };
    const opened = adapter.openSession(
      ownFolder === undefined
        ? input
        : {
            cwd: ownFolder,
            instructions: bot.instructions,
            env,
            ...(bot.home === undefined ? {} : { home: bot.home }),
            ...choice,
            answersOnly: true,
            ...(secrets.length === 0 ? {} : { secrets }),
            signal: turn.opening.signal,
          },
    );
    const gone = () => closing || deleted(task.id);
    // Another folder confirmed while it opened: it is given nothing, and opened once more.
    let replaced = false;
    let missingOnOpen: string | undefined;
    const settled = opened.then(
      (session) => {
        // Subscribing can replace the saved conversation id immediately.
        if (!gone()) missingOnOpen = missingFolder(task.botId);
        if (gone() || missingOnOpen !== undefined || confirmedHome(bot) !== openedIn) {
          replaced = !gone();
          granted?.revoke();
          return session
            .close()
            .catch(() => {})
            .then(() => dropFolder(ownFolder));
        }
        const sessionId = moved ? null : saved.id;
        const botId = task.botId;
        const isOwed = resume === null ? undefined : owedTo(task.id, resume);
        const owesLine = isOwed === "line";
        const kept: Held = {
          session,
          ownFolder,
          home: openedIn,
          key,
          skills: openedWith,
          outdatings: outdated,
          updates,
          forWords: bot.forWords === true,
          botId,
          agent: bot.agent,
          named,
          givenFolder: { folder: bot.folder, real: otherNames[0] },
          subscription,
          account,
          machine,
          text,
          startHash: text?.hash,
          startTold: start?.told,
          given,
          unconfirmed: 0,
          moved,
          fresh: resume === null,
          gone: false,
          holds: resume !== null,
          history,
          carries: history !== undefined,
          noLine,
          anew,
          resumed: resume !== null,
          resumedOwing: isOwed === "history",
          tookHistory: owesLine,
          ...(owesLine && resume !== null && { carriedTo: resume }),
          sessionId,
          choice,
          unnamed: randomUUID(),
          calls,
          redeem: granted?.redeem,
          heard: granted?.heard,
          ran: granted?.ran,
        };
        if (granted !== undefined) kept.revoke = granted.revoke;
        // A resumed conversation has what it was told. After a restart of the engine, or a turn
        // that didn't finish, that isn't known: it is told everything again.
        kept.told = resume ? told : start?.told;
        held = kept;
        sessions.set(task.id, kept);
        session.subscribe((event) => onEvent(task.id, kept, event));
      },
      () => {
        granted?.revoke();
        return dropFolder(ownFolder);
      },
    );
    opening.add(settled);
    void settled.finally(() => opening.delete(settled));
    const session = await opened.catch((error: unknown) => {
      // A refusal from a program the person switched away from no longer applies.
      if (!closing && !calledOff(turn, task.id) && !canStart()) return undefined;
      // Its program changed since it was asked: nothing of it was started for the turn.
      if (error instanceof CantAnswerOnlyError) throw new LineError(CANT_ONLY_ANSWER);
      if (error instanceof CantAskEveryTimeError)
        throw new LineError(
          bot.forWork !== undefined
            ? CANT_WORK
            : bot.forWords === true
              ? CANT_ASK_REFUSED
              : updateToAskLine(AGENT_NAMES[bot.agent as BotAgent], computerOf(machine)),
        );
      if (error instanceof AsksNotYetError) {
        const program = AGENT_NAMES[bot.agent as BotAgent] ?? bot.agent;
        const cant = error.fullNotAllowed ? "limited" : true;
        throw new LineError(notYetLine(cant, program, botName(task.botId)), cant === "limited");
      }
      if (error instanceof FolderSettingsError) {
        const { name = "this bot" } = record.view((state) => state.bot(task.botId)) ?? {};
        const elsewhere = error.refusal === "elsewhere" || error.refusal === "git-elsewhere";
        throw new LineError(settingsRefusalText(name, error.refusal), elsewhere);
      }
      if (error instanceof ProgramNeedsError) {
        const name = AGENT_NAMES[bot.agent as BotAgent] ?? bot.agent;
        throw new LineError(programNeedsLine(name, error.needs, computerOf(machine)));
      }
      if (error instanceof UntriedVersionError) {
        const { name = "this bot" } = record.view((state) => state.bot(task.botId)) ?? {};
        const program = AGENT_NAMES[bot.agent as BotAgent] ?? bot.agent;
        throw new LineError(untriedLine(program, error.untried, name), error.untried.asks);
      }
      // Refused for want of a sign-in the person runs: the line says what to run.
      const line =
        error instanceof SignInNeededError
          ? failureLine(bot.agent, { kind: "auth_required" })
          : undefined;
      throw line === undefined ? error : new SignInLineError(line);
    });
    if (session === undefined) return undefined;
    // Closed already: the turn waits for the next start.
    if (closing) throw new EngineClosingError();
    if (missingOnOpen !== undefined) {
      if (calledOff(turn, task.id)) return undefined;
      throw new LineError(missingOnOpen, true);
    }
    if (replaced && !gone()) {
      if (reopened) throw new LineError(settingsChangedLine(canSendAgain(turn)));
      checkHome(turn, bot);
      return sessionFor(
        task,
        messageId,
        bot,
        adapter,
        choice,
        turn,
        machine,
        updates,
        canStart,
        true,
      );
    }
    // Its task was deleted: the delete ended the turn.
    if (held === undefined || gone()) throw new Error("This task was deleted.");
    return onceStarted(held, off);
  };

  /**
   * Whether the message of `turn` can't run on what it was `sent` for: that subscription is gone or
   * isn't known to be signed in, or its program can't be held to ask, which its bot does now and
   * didn't then. "unchecked": nothing has looked at that sign-in yet, as after a restart. Only while
   * its bot runs on something else: on the same one its run says what is wrong.
   */
  const cantRunAsSent = (
    turn: { id: string; taskId: string },
    sent: SentFor,
  ): boolean | "unchecked" => {
    const { moved, gone, asks } = record.view((state) => ({
      moved: movedSince(state, turn),
      gone: state.subscription(sent.subscription) === undefined,
      asks: state.bot(state.task(turn.taskId)?.botId ?? "")?.permissions === "ask",
    }));
    if (!moved) return false;
    if (gone || (asks && !sent.asks && !canAskFirst(agents, sent.agent))) return true;
    if (sent.worksOn === null) {
      const signedIn = options.signIns?.isSignedIn(sent.subscription) ?? true;
      return signedIn === "unchecked" ? signedIn : !signedIn;
    }
    // A machine says only its agents' own sign-ins.
    if (sent.subscription !== sent.agent) return true;
    const found = machines?.signIns?.(sent.worksOn)?.[sent.agent] ?? "unchecked";
    return found === "unchecked" ? found : found !== "ready";
  };
  /** The same once a sign-in nothing has looked at was, or couldn't be: then it can't. */
  const stuck = async (turn: Running, sent: SentFor): Promise<boolean> => {
    if (cantRunAsSent(turn, sent) === "unchecked") {
      if (sent.worksOn === null) await options.signIns?.lookAt(sent.subscription);
      else await machines?.look?.(sent.worksOn, "first");
      if (closing) throw new EngineClosingError();
    }
    return cantRunAsSent(turn, sent) !== false;
  };

  const heldTurns = () =>
    record.view((state) => state.unfinishedTurns()).filter((turn) => turn.meantFor !== undefined);

  /** The connected computers whose own sign-in a message that asks where to go waits for. */
  const signedOutThere = (): string[] => {
    const there = heldTurns().flatMap(({ id }) => {
      const sent = record.view((state) => state.sentFor(id));
      if (sent?.worksOn == null || sent.subscription !== sent.agent) return [];
      const ready = machines?.signIns?.(sent.worksOn)?.[sent.agent] === "ready";
      return !ready && machines?.linked(sent.worksOn) ? [sent.worksOn] : [];
    });
    return [...new Set(there)];
  };
  /**
   * A computer says its sign-ins as it connects and when it is asked, never by itself: it is asked
   * again while a message waits for one, and left alone once none does.
   */
  let heldLookIn = HELD_LOOK_FIRST_MS;
  let cancelHeldLook: (() => void) | undefined;
  const watchHeld = (): void => {
    if (cancelHeldLook !== undefined || closing) return;
    if (signedOutThere().length === 0) {
      heldLookIn = HELD_LOOK_FIRST_MS;
      return;
    }
    cancelHeldLook = clock.after(heldLookIn, () => {
      cancelHeldLook = undefined;
      heldLookIn = Math.min(heldLookIn * 2, HELD_LOOK_MOST_MS);
      void Promise.all(signedOutThere().map((id) => machines?.look?.(id))).then(lookAtHeld);
    });
  };
  const stopHeldLook = (): void => {
    cancelHeldLook?.();
    cancelHeldLook = undefined;
  };

  /** Starts what asks where to go and can run on what it was sent for again. */
  const lookAtHeld = (): void => {
    if (closing) return;
    for (const turn of heldTurns()) {
      const sent = record.view((state) => state.sentFor(turn.id));
      if (sent === undefined || cantRunAsSent(turn, sent) !== false) continue;
      const { taskId, id: turnId } = turn;
      const id = `${turnId}:unhold`;
      // Asked for again at each look: one is enough while it can't be written.
      commitAs(taskId, `${id}:${randomUUID()}`, "turn.unhold", { turnId }, { key: id });
    }
    watchHeld();
  };

  const appGone = (message: Message) =>
    message.app !== undefined && record.view((state) => state.app(message.app) === undefined);

  /**
   * Until how long this computer was awake is read, or its reading given up. Sooner once anything of
   * the turn's task changes, such as a Stop.
   */
  const untilAwakeRead = async (turn: Running): Promise<void> => {
    const changed = Promise.withResolvers<void>();
    const forget = record.subscribe(({ taskId }) => {
      if (taskId === turn.taskId) changed.resolve();
    });
    await Promise.race([awake.look(), changed.promise, closed.promise]);
    forget();
    if (closing) throw new EngineClosingError();
  };

  const run = async (
    turn: Running,
    deferIfPaused?: () => void,
    waitedForModels = false,
  ): Promise<void> => {
    const { queuedTask, waiting, attempt } = record.view((state) => ({
      queuedTask: state.task(turn.taskId),
      waiting: state.turn(turn.id),
      attempt: state.attempt(turn.id),
    }));
    // A turn a restart put back while it ran goes again from its begin, once (`turns/recovery.ts`).
    const resuming =
      waiting?.status === "running" && attempt?.phase === "queued" && attempt.recoveredAt !== null;
    const queued = waiting?.status === "queued" || resuming ? waiting : undefined;
    const message = queued && record.view((state) => state.message(queued.messageId));
    // Stopped or cancelled while it waited.
    if (queuedTask === undefined || message === undefined) return;
    // By the wall clock its time is up, and how much of that the computer slept isn't read yet: it
    // alone waits for that, so a sleep never ends it.
    if (
      resuming &&
      queued !== undefined &&
      record.view(
        (state) =>
          mayGoAgain(state, queued, clock.now()) &&
          pastLimit(state, turn.id, clock.now()) === undefined,
      )
    ) {
      await untilAwakeRead(turn);
      return run(turn, deferIfPaused, waitedForModels);
    }
    if (appGone(message)) return finish(turn, "failed", { kind: "other" }, APP_GONE);
    // Sent for a machine bots work on: it runs there or nowhere, on the subscription it was sent
    // for, never one chosen here. While that machine isn't linked, the turn waits queued, holding
    // no running slot, until the machine is back (`machine.back`) or the person cancels it.
    const machine = queued?.worksOn;
    // A message from Slack or Discord is only answered, by an agent here that can be held to that,
    // but for one its person lets do real work, by one that can be held to what that may do.
    const work = record.view((state) => state.workOf(message.id));
    const onlyAnswers = message.via !== undefined && work === undefined;
    if (message.via !== undefined && machine !== undefined) {
      return finish(turn, "failed", { kind: "other" }, ONLY_ANSWERS_HERE);
    }
    if (machine !== undefined) {
      if (!machines) {
        return finish(turn, "failed", { kind: "other" }, REMOTE_TURNS_OFF);
      }
      if (!machines.linked(machine)) return;
      // A link wakes queued sends before its first look. Only a candidate needs to wait. Read
      // the turn and its setup again afterwards, even if the look timed out or the link changed.
      const { model, botId } = queuedTask;
      if (
        !resuming &&
        !waitedForModels &&
        model !== null &&
        machines.look &&
        machines.signIns?.(machine) === undefined &&
        record.view((state) => {
          const bot = state.bot(botId);
          return (
            bot?.worksOn === machine &&
            !movedSince(state, turn) &&
            subscriptionLeft(state, queuedTask.id, model, bot.agent) !== undefined
          );
        })
      ) {
        await machines.look(machine, "first");
        deferIfPaused?.();
        return run(turn, deferIfPaused, true);
      }
    }
    if (!resuming) leaveModel(turn, queuedTask, machine);
    // Never on what its bot moved to since it was sent: when it can't run on what it was sent for,
    // it asks, and stays with its files. What was sent after it doesn't wait for the answer.
    // One sent again as a run that ended signed out asks nothing: it goes there or not at all, below.
    const { sent, heldTo } = record.view((state) => ({
      sent: state.sentFor(turn.id),
      heldTo: state.heldTo(turn.id),
    }));
    if (sent !== undefined && heldTo === undefined && (await stuck(turn, sent))) {
      // Its machine went meanwhile: it waits for that one, and is looked at again then.
      if (machine !== undefined && !machines?.linked(machine)) return;
      mustCommit(turn.taskId, `${turn.id}:hold:${randomUUID()}`, "turn.hold", { turnId: turn.id });
      // Soon again for this one, however long the last one has waited.
      stopHeldLook();
      heldLookIn = HELD_LOOK_FIRST_MS;
      watchHeld();
      return;
    }
    turn.generation =
      attempt?.phase === "queued" ? attempt.generation : (attempt?.generation ?? 0) + 1;
    if (turn.generation > 1) turn.prefix = `${turn.id}~${turn.generation}`;
    // The bot as resolved, and the record as it was when resolving began: when any setting it runs
    // on changed meanwhile, it is resolved again, at most `RESOLVE_TRIES` times, then the turn fails
    // and nothing starts. From here to its begin nothing waits, so the turn runs on one set of
    // values: the record's as they are now, the task's included.
    let task: Task = queuedTask;
    let bot: BotSetup | undefined;
    for (let tries = 1; ; tries++) {
      const botId = task.botId;
      const before = record.view((state) => settingsOf(state, task.id, botId, turn.id));
      bot = await resolveBot(botId, task.id, sent);
      if (bot === undefined) {
        const row = record.view((state) => state.bot(botId));
        const missing = missingFolderLine(row) ?? resolveBot.missing?.(botId);
        const line =
          missing ??
          (row?.status === "ready" ? notOpenedLine(row.name) : "This bot no longer exists.");
        return finish(turn, "failed", { kind: "other" }, line, missing !== undefined);
      }
      const resolved = bot;
      // Asked here, as nothing waits after this: what a program can be held to goes by its version.
      // Real work looks as its session opens.
      if (message.via === undefined && record.view((state) => willAskForWords(state, turn.id))) {
        const { agent, folder: cwd, home } = bot;
        if (machine !== undefined) await machines?.canAskEveryTimeNow(machine, agent);
        else await canAskEveryTimeNow(agents, agent, { env, cwd, ...(home && { home }) });
      }
      // A pause may have been acknowledged while we checked the program. Nothing waits
      // between this check on the final pass and turn.begin, so a later pause sees the run.
      deferIfPaused?.();
      const fresh = record.view((state) => ({
        task: state.task(task.id),
        // Answered where to go, or asking it, since this start read what it was sent for: another
        // start is queued for that, or waits for the answer.
        asSent:
          state.turn(turn.id)?.meantFor === undefined &&
          isDeepStrictEqual(state.sentFor(turn.id), sent),
        same: settingsMatch(before, settingsOf(state, task.id, botId, turn.id)),
        // Send now may have queued a replacement start behind another turn while we waited.
        first:
          machine === undefined ||
          state.activeTurns(task.id).find((each) => each.worksOn === machine && !each.meantFor)
            ?.id === turn.id,
      }));
      // The engine's own resolver's setup, held to the record's settings now as well: one that
      // answered settings the record doesn't hold is never run on.
      const now = resolveBot.current?.(botId, sent);
      if (resolveBot.current !== undefined) fresh.same &&= sameSettings(resolved, now);
      if (fresh.task === undefined || !fresh.first || !fresh.asSent) return;
      task = fresh.task;
      if (sent !== undefined) {
        const { model, effort, fast } = sent;
        task = { ...task, model, effort, fast };
      }
      if (fresh.same) break;
      if (tries >= RESOLVE_TRIES) {
        return finish(turn, "failed", { kind: "other" }, settingsChangedLine(canSendAgain(turn)));
      }
    }
    // Nobody can tell now whether its folder is still its own (`bots/folder-held.ts`): a message from
    // Slack or Discord isn't run, and any other gets no accounts.
    const { withoutAccounts } = bot;
    if (withoutAccounts && message.via !== undefined)
      return finish(turn, "failed", { kind: "other" }, notOpenedLine(botName(task.botId)));
    // Sent again as a run that ended signed out: on that run's subscription and computer, or not at
    // all. Another computer's default goes by the same name as the one here.
    const now = record.view((state) => state.bot(task.botId));
    const runs = (sent === undefined ? bot.subscription : now?.subscription) ?? bot.agent;
    const asHeld = heldTo === runs && (now?.worksOn ?? undefined) === machine;
    if (!resuming && heldTo !== undefined && !asHeld) {
      return finish(turn, "failed", { kind: "other" }, NOT_AS_IT_RAN);
    }
    // An agent this engine doesn't offer, or one that needs a chosen model and has none for this
    // subscription: never started, and never on another agent's program.
    const unrunnable = record.view((state) => whyNotRunnable(state, task, sent));
    if (unrunnable === CHOICE_NEEDED_LINE) {
      return finish(turn, "failed", { kind: "choice_needed" }, CHOICE_NEEDED_LINE);
    }
    if (unrunnable !== undefined) return finish(turn, "failed", { kind: "other" }, unrunnable);
    let adapter: AgentAdapter | undefined;
    if (machine === undefined) adapter = agents.get(bot.agent);
    else {
      const bound = queued?.subscriptionId;
      if (bound === undefined) {
        return finish(turn, "failed", { kind: "other" }, NO_SUBSCRIPTION_THERE);
      }
      adapter = machines?.adapter(machine, {
        botId: task.botId,
        agent: bot.agent,
        subscription: bound,
        ...(bot.remoteReferences !== undefined && { references: bot.remoteReferences }),
      });
      if (adapter === undefined) return;
      // Its subscription's sign-in is that machine's: nothing of one here goes with it.
      const { home: _home, ...there } = bot;
      bot = { ...there, subscription: bound };
    }
    if (adapter === undefined) {
      return finish(turn, "failed", {
        kind: "other",
        message: `No agent "${bot.agent}" is set up.`,
      });
    }
    // A bot never runs without its rules: one its agent's program can't hold stops the turn.
    // A connected tool is asked about by its adapter, on another machine by one that says it can.
    const { botRules, askFirst = [] } = bot;
    const held = asksHeld(bot.agent);
    const unruled = botRules ? unenforced(botRules, RULES_ENFORCED[bot.agent] ?? []) : [];
    const asks = asksHeld(bot.agent, adapter.capabilities());
    const cannot = [...unruled, ...notAsked(askFirst, asks)];
    if (cannot.length > 0) {
      const line =
        machine !== undefined && unruled.length + notAsked(askFirst, held).length === 0
          ? updateThereLine(options.machineName?.(machine), cannot)
          : rulesNotHeldLine(bot.agent, cannot);
      return finish(turn, "failed", { kind: "other", rulesNotHeld: true }, line);
    }
    let inText: LimitedInput["attached"];
    let more: LimitedInput["more"];
    if (work !== undefined) {
      if (record.view((state) => state.workOf(message.id))?.holds !== true)
        return finish(turn, "failed", { kind: "other" }, WORK_OFF);
      const { asksEveryTime, ownFolderOnly } = adapter.capabilities();
      // Its program not looked at yet can be tried: opening the session looks, and refuses.
      const can = asksEveryTime === true || asksEveryTime === "unknown";
      if (!can || ownFolderOnly !== true || tools === undefined)
        return finish(turn, "failed", { kind: "other" }, CANT_WORK);
      bot = { ...bot, permissions: "ask", forWork: work.service };
    }
    if (onlyAnswers) {
      if (adapter.capabilities().answersOnly !== true || options.onlyAnswers === undefined) {
        return finish(turn, "failed", { kind: "other" }, CANT_ONLY_ANSWER);
      }
      const limited = options.onlyAnswers({
        id: turn.id,
        botId: task.botId,
        taskId: task.id,
        timeZone: zone(),
        now: clock.now(),
      });
      const { instructions } = limited;
      inText = limited.attached;
      more = limited.more;
      const { permissions: _permissions, parts: _parts, rules: _rules, ...setup } = bot;
      bot = { ...setup, instructions, onlyAnswers: turn.id };
    }
    // With a team, a turn with a Member's words asks before every change, whatever its bot's own
    // setting, and is not run where its program can't. A message from Slack or Discord only
    // gets an answer, which makes none, or starts real work, held to this above.
    if (message.via === undefined && record.view((state) => willAskForWords(state, turn.id))) {
      // A machine says it of its own program; one that doesn't tell it to can't (`asksWhenTold`).
      const can =
        machine === undefined
          ? canAskEveryTime(agents, bot.agent)
          : canAskFirst(agents, bot.agent) && adapter.capabilities().asksEveryTime === true;
      if (!can) {
        const cant =
          machine === undefined
            ? asksNotYet(adapter.capabilities())
            : notYetThere(machines?.asksNotYet(machine), bot.agent);
        // It runs for nobody there yet, so nobody else is said to use it.
        const nobody = cant === "limited" || (cant && bot.permissions === "ask");
        const program = AGENT_NAMES[bot.agent as BotAgent] ?? bot.agent;
        const why = nobody ? notYetLine(cant, program, botName(task.botId)) : CANT_ASK_REFUSED;
        return finish(turn, "failed", { kind: "other" }, why, cant === "limited");
      }
      bot = { ...bot, permissions: "ask", forWords: true };
    }
    const canSteer = adapter.capabilities().canSteer && message.via === undefined;
    const subscription = bot.subscription ?? bot.agent;
    const models =
      machine === undefined ? modelsOf(bot) : (machines?.models(machine, bot.agent) ?? null);
    const { choice, fastUnavailable } = choiceFor(
      ...([task, bot, models] as const),
      machine === undefined ? undefined : adapter.capabilities(),
    );
    turn.model = choice.model;
    // What a bot read of a Google account goes with its every message, whatever started this run.
    const notGoogles = record.view((state) =>
      googleRunRefused(state, task.botId, bot.agent, choice.model, models),
    );
    if (notGoogles !== undefined)
      return finish(turn, "failed", { kind: "other" }, notGoogles, true);
    // The subscription is kept on the turn as it begins: what it reports, and how it ends, are
    // that subscription's, whatever the bot runs on later. So are its model and folder, which a
    // restart's attempt must still be on: the folder by a digest of its path, as no path goes in
    // an event.
    const on = {
      turnId: turn.id,
      subscriptionId: subscription,
      ...(choice.model === undefined ? {} : { model: choice.model }),
      folder: createHash("sha256").update(bot.folder).digest("hex").slice(0, 32),
      ...(withoutAccounts && { folderHeld: true }),
    };
    // Hold the turn to these settings again after waiting for skills or resuming on a restart.
    const resumedOn = record.view((state) => settingsOf(state, task.id, task.botId, turn.id));
    const looked = onlyAnswers ? undefined : changes?.outside(task.botId);
    const begun = resuming
      ? mustCommit(turn.taskId, `${turn.prefix}:${++turn.count}`, "turn.resume", on)
      : mustCommit(turn.taskId, `${turn.prefix}:${++turn.count}`, "turn.begin", {
          ...on,
          canSteer,
          fastUnavailable,
        });
    // Begun only by its own `turn.began`: a retry cancelled at its begin is never run. A turn a
    // restart put back that may not go again was ended by its `turn.resume`, as a restart ends one.
    const began = begun?.events.some(
      (event) =>
        (event.kind === "turn.began" || event.kind === "turn.resumed") &&
        event.payload.turnId === turn.id,
    );
    if (began !== true) return;
    const beside = [...active.values()].some(
      (each) => record.view((state) => state.task(each.taskId)?.botId) === task.botId,
    );
    active.set(turn.taskId, turn);
    // Once a chat while it lasts, and only when these words could have used an account.
    const heldSince = record.view((state) =>
      withoutAccounts && missesAccounts(state, task.botId, turn.id)
        ? state.folderHeld(task.botId)
        : undefined,
    );
    if (heldSince !== undefined)
      commitAs(task.id, `folder-held:${task.id}:${heldSince}`, "turn.notice", {
        taskId: task.id,
        accountsOff: true,
      });
    // Its time limit counts from when it first began, whatever restarts came between.
    turn.startedAt = record.view((state) => state.firstAttempt(turn.id)?.startedAt) ?? clock.now();
    const counted = () => awake.now() - record.view((state) => ranFor(state, turn.id, clock.now()));
    let from = counted();
    turn.from = from;
    // Put back before it is read how long the computer was awake: a sleep is still in that time.
    const unread = resuming && awake.sinceStart() === undefined;
    // Kept with it, for a restart.
    const keep = () => {
      const since = awake.sinceStart();
      if (since === undefined || turn.ended) return;
      try {
        record.keepAwakeAt(turn.id, since.awake - (awake.now() - from));
      } catch {
        // Not written: a restart then goes by the wall clock.
      }
    };
    // Beside another turn whose check isn't late, what was read last still holds. The first turn to
    // run looks anew: nothing looked since the last.
    if (cancelLimitCheck !== undefined && !mayHaveSlept() && awake.sinceStart() !== undefined)
      keep();
    else
      lookAwake(cancelLimitCheck === undefined, (slept) => {
        const known = unread && record.isOpen && awake.sinceStart() !== undefined;
        from = known ? counted() : from - slept;
        turn.from = from;
        keep();
      });
    watchLimits();
    // A brief routine's run: what it may read is frozen as its turn begins, before its session
    // opens, so nothing that happens while it opens can widen it.
    const asksChanges = opensAsking(bot);
    const briefIds = { botId: task.botId, taskId: task.id, turnId: turn.id, asksChanges };
    if (message.checkInId !== null) {
      freezeBrief(record, briefIds, (payload) =>
        mustCommit(turn.taskId, `${turn.prefix}:brief`, "brief.hand", payload),
      );
    }
    // Before its skills are looked at: what is put there now is nothing the turn learned.
    // One that only answers has none of them, and nothing in the bot's folder.
    const placing =
      machine === undefined && !onlyAnswers && skills?.place?.(task.botId, turn.id, beside);
    if (placing) {
      await placing;
      if (closing) throw new EngineClosingError();
      if (turn.ended) return;
    }
    const seen = onlyAnswers ? undefined : readSkills(task.botId);
    if (seen !== undefined) turn.skillsBefore = { botId: task.botId, skills: seen };
    // One that only answers has nothing to write to the bot's files with.
    turn.filesBefore = onlyAnswers
      ? undefined
      : changes?.look(task.botId, turn.id, placing ? undefined : looked);
    for (const other of turn.filesBefore === undefined ? [] : active.values()) {
      if (other === turn || other.filesBefore?.botId !== task.botId) continue;
      other.beside.add(turn.id);
      turn.beside.add(other.id);
    }
    return give(turn, {
      task,
      message,
      bot,
      adapter,
      choice,
      machine,
      resuming,
      resumedOn,
      briefIds,
      attached: inText,
      ...(more && { more }),
    });
  };

  /** Opens the begun turn's session, gives it its input, and waits until the turn ends. */
  const give = async (turn: Running, first: Begun): Promise<void> => {
    let begun = first;
    const { task, message, adapter, choice, machine, resuming, resumedOn } = begun;
    const { briefIds } = begun;
    let { bot } = begun;
    const asks = briefIds.asksChanges === true;
    const { whenEnded } = turn;
    const stopping = () =>
      turn.stopRequested ||
      (machine !== undefined && record.view((state) => state.turn(turn.id)?.stopRequested));
    try {
      const settings = () =>
        record.view((state) => settingsOf(state, task.id, task.botId, turn.id));
      const before = settings();
      const updated = machine === undefined ? options.updated : undefined;
      const updates = updated === undefined ? 0 : await updated(bot.agent, turn.opening.signal);
      turn.opening.signal.throwIfAborted();
      if (turn.ended) return;
      // Its bot's settings changed during that wait: it begins again, on what they are now.
      if (!resuming && !settingsMatch(before, settings())) {
        return waitsAgain(turn, settingsChangedLine(canSendAgain(turn)));
      }
      const wanted = turn.asks?.of;
      if (begun.more !== undefined && wanted !== undefined) {
        const { more, ...rest } = begun;
        const { attached, instructions } = await more(wanted, turn.opening.signal);
        if (turn.ended) return;
        turn.opening.signal.throwIfAborted();
        if (record.view((state) => state.turn(turn.id)?.stopRequested) === true)
          return finish(turn, "stopped");
        bot = { ...bot, instructions };
        begun = { ...rest, bot, attached };
        // It asks once: the line is still taken out of what it says from here on.
        delete turn.asks;
        turn.whole.clear();
      }
      turn.more = begun.more !== undefined;
      checkHome(turn, bot);
      // Check after linking and again once open. A restart keeps its original limits and
      // settings. An ordinary turn can wait again for the new settings.
      const canStart = () => {
        if (endedForTeam(turn)) return false;
        if (resuming && !record.view((state) => stillGoes(state, turn, clock.now()))) {
          checkLimits();
          finish(turn, "stopped");
          return false;
        }
        const withSkills =
          machine === undefined && bot.onlyAnswers === undefined && skills !== undefined;
        if (!resuming && !withSkills) return true;
        const now = settings();
        if (settingsMatch(resumedOn, now, !resuming)) return true;
        if (resuming) endedByRestart(turn, settingsMoved(resumedOn, now));
        else waitsAgain(turn, settingsChangedLine(canSendAgain(turn)));
        return false;
      };
      const opened = await sessionFor(
        task,
        message.id,
        bot,
        adapter,
        choice,
        turn,
        machine,
        updates,
        canStart,
      );
      if (opened === undefined) return finish(turn, "stopped");
      const held = (turn.session = opened);
      // A turn can override the session without reopening it. Its old report no longer applies.
      if (choice.model !== held.choice.model) delete held.report;
      if (held.report && choice.effort !== undefined && choice.effort !== held.report.effort)
        delete held.report.effort;
      const work = record.view((state) => state.workOf(message.id));
      if (calledOff(turn, task.id) || work?.holds === false) return finish(turn, "stopped");
      // Its program ended as it opened, before this turn held it: it was given nothing.
      const { over } = held;
      if (over !== undefined && held.machine === undefined) {
        const now = clock.now();
        // One too old, or that refuses the model, would only say so again.
        const mayStart = over.kind === "process_ended" && over.tooOld !== true;
        if (mayStart && record.view((state) => startsLater(state, turn, now)))
          return waitsAgain(turn, "", now + PROGRAM_ENDED_WAIT_MS);
        const ended = { type: "turn_ended", turnId: turn.id, outcome: "failed" } as const;
        return onEvent(task.id, held, { ...ended, failure: over });
      }
      // Its machine went as the session opened, before this turn held it, or linked again.
      if (machines?.dropped(held.session) === true || machines?.cut(held.session) === true) {
        return waitsAgain(turn);
      }
      // Before the checks below, which hold for what is so once the files are there.
      const carried = held.machine === undefined ? undefined : await carry(turn, held, message);
      if (turn.ended) return;
      if (stopping()) return finish(turn, "stopped");
      if (!canStart()) {
        if (resuming) setImmediate(() => void closeSession(turn.taskId, held));
        else void closeSession(turn.taskId, held);
        return;
      }
      // Checked again once its session is open, before the program is given anything: the folder
      // on disk, and for a retry the folder it may run in. A changed one gives it nothing, and the
      // session opened on it is not kept.
      try {
        checkFolder(task.botId);
        checkHome(turn, bot);
        // The folder its session was opened in, still the one confirmed: else it is given nothing.
        if (held.home !== confirmedHome(bot))
          throw new LineError(settingsChangedLine(canSendAgain(turn)));
        if (!retryFolderHolds(turn.id)) {
          throw new HomeChangedError(homeChangedLine(runsOnName(bot), true));
        }
      } catch (error) {
        // Closed once its turn has ended with why, so its end is never taken for the program's.
        setImmediate(() => void closeSession(turn.taskId, held));
        throw error;
      }
      // A message a client sent that runs one of the agent's own commands reaches it as written,
      // with no note ahead: the program takes it as the command only at the start. How the message
      // came into the record decides, never how it reads: a task a bot started, a bot's message and
      // a check-in's run are never the person's command.
      const command = record.view((state) => isCommand(state, message, task.botId));
      // The app could have gone while the program was starting.
      if (appGone(message)) return finish(turn, "failed", { kind: "other" }, APP_GONE);
      const elsewhere = worksElsewhere(held.machine);
      const onlyAnswers = message.via !== undefined && work === undefined;
      const changed = changedText(held.given, held.text);
      const note =
        command || onlyAnswers
          ? undefined
          : situation?.note(task, held.told, held.machine, undefined, changed, work !== undefined);
      if (note !== undefined) {
        turn.told = note.told;
        turn.tellsText = changed !== undefined;
      }
      // A message another bot's agent sent says whose it is, even once that bot is gone; a run of
      // a check-in the bot scheduled is its own words from before.
      const from =
        message.fromBot === null
          ? undefined
          : record.view((state) => state.bot(message.fromBot as string));
      const quoted = withQuotes(message.text, message.quotes);
      const body = guardMark(
        command ? quoted : record.view((state) => withRepliedPage(state, message, quoted)),
      );
      const ownCheckIn = message.checkInId !== null && message.fromBot === task.botId;
      // A message the bot sent itself from another task of its own names that task.
      const sentFrom = record.view((state) =>
        ownWritten(state, message) && message.fromTask !== undefined
          ? { taskId: message.fromTask, title: state.task(message.fromTask)?.title }
          : undefined,
      );
      const checkIn = ownCheckIn
        ? record.view((state) => state.checkIn(message.checkInId as string))
        : undefined;
      // Written before the program is given the input, so a message it may have is never deleted.
      const told = (note?.unlinked ?? []).map(({ messageId, taskId }) => ({ messageId, taskId }));
      // Replies that came back after a wait ended, with no turn of their own: an ordinary turn
      // gives the oldest that fit, and only they count as given. The rest wait for the next.
      const late =
        command || message.via !== undefined
          ? []
          : record.view((state) => repliesGiven(state, turn.id, held.forWords));
      // What was said in the bot team's open chat it was asked from goes first, on its own.
      const chatNote = late.find((each) => each.chatGiven !== undefined);
      const cameBack = late.filter((each) => each !== chatNote);
      const lateHandoff = fitLateReplies(record, {
        replies: cameBack,
        timeZone: zone(),
        readRepliesFrom: held.revoke !== undefined ? held.machine : undefined,
      });
      const leftOut = cameBack.slice(lateHandoff?.kept ?? 0).map((each) => each.id);
      const replies = late.map((each) => each.id).filter((id) => !leftOut.includes(id));
      const givenBefore = late.some((each) => record.view((state) => state.given(each.id)));
      // Its files are there before that commit: a restart half-way through them runs it again, and
      // one that can't be put there leaves the message not given.
      const inText = begun.attached;
      const attached =
        carried ??
        given(
          turn,
          inText === undefined
            ? message
            : { ...message, files: message.files.filter(({ id }) => !inText.ids.includes(id)) },
        );
      // What was brought over since its conversation began: a new one is given it with what was said
      // (`taskHandoff`) or told of it by its start text, one that goes on is told where it is.
      const canRead = note !== undefined && held.revoke !== undefined;
      const later = canRead && record.view((state) => state.untoldLines(task.id)).length > 0;
      const isNew =
        !held.holds || (held.history !== undefined && (!held.resumed || held.resumedOwing));
      // The attempt is `sending` in this commit, flushed before the input goes: a restart from
      // here on never gives it again.
      try {
        mustCommit(turn.taskId, `${turn.prefix}:handed`, "turn.hand", {
          turnId: turn.id,
          told,
          ...(replies.length === 0 ? {} : { replies }),
          ...(leftOut.length === 0 ? {} : { leftOut }),
          ...(later && { lines: true }),
        });
      } catch (error) {
        // Written all the same, or by this attempt before it asked for more: its input goes. A run
        // queued again, or in a new conversation, has a new attempt, `claimed` until its own mark is
        // written, so no input ever goes on another one's mark.
        const phase = record.view((state) => state.attempt(turn.id)?.phase);
        if (!isRefusedWrite(error) || (phase !== "sending" && phase !== "accepted")) throw error;
      }
      turn.sending = true;
      turn.before = { ran: held.ran?.() ?? 0, held: held.holds, command };
      held.holds = true;
      const links = turnLinks(record, held, message.links);
      // A command's turn gives the program its words first, so the next ordinary turn hands it
      // over. A conversation that goes on is given it only as a note: its agent gives it no history.
      // An earlier attempt was given some of the late replies: they go once, not in the history too.
      const history = command
        ? undefined
        : held.history !== undefined && givenBefore
          ? taskHistory(record, {
              taskId: task.id,
              before: message.id,
              timeZone: zone(),
              readTask: held.revoke !== undefined,
              elsewhere,
              asks,
              without: new Set(replies),
              ...(held.machine === undefined && { pathOf: pathOf(task.id) }),
            })
          : held.history;
      const owing = history !== undefined && held.resumedOwing;
      const chatText =
        chatNote &&
        record.view((state) =>
          chatNoteText(state, chatNote.id, { timeZone: zone(), elsewhere, asks }),
        );
      // Another bot's brief, or its reply that came back, goes in a handoff of its own, ahead of
      // the note: never that bot's conversation.
      const brief = briefHandoff(record, {
        taskId: task.id,
        message,
        timeZone: zone(),
        readTask: held.revoke !== undefined,
        machine: held.machine,
        withChat: chatText !== undefined,
      });
      // A new request, not an answer that came back nor news of a T3 Code thread.
      const asksAnew =
        brief !== undefined && message.fromTask === undefined && message.t3Code === undefined;
      // And told, as its input goes, what the record holds now of what was frozen: never more.
      const briefRoutine = message.checkInId === null ? undefined : handedBrief(record, briefIds);
      const started =
        task.startedBy?.botId === task.botId
          ? record.view((state) => state.handoffTo(turn.id))
          : undefined;
      if (started?.tool === "start_task" && started.replyBack) turn.replyBack = true;
      const assignment =
        started?.tool === "start_task"
          ? "You own the work in this brief. Do it here once. Do not pass the same job on again. " +
            (started.replyBack
              ? "Clawtrate delivers your final answer and the files you send here to the original chat automatically. Put the complete answer in your final reply."
              : "Give the result in this task.")
          : undefined;
      // Words said on a call: the bot is told they were spoken and its reply will be read aloud.
      const spoken = message.call !== undefined && !command ? SPOKEN_NOTE : undefined;
      // A run of a routine the person made or imported, not handed a brief: its reply is read later,
      // so the bot is asked to lead with what needs them. A bot's own check-in's run carries its bot
      // and a brief its material. How the run came into the record decides, never its words; its
      // reply is kept as the bot wrote it.
      const personRoutine =
        message.checkInId !== null && message.fromBot === null && briefRoutine === undefined;
      const { checkInId } = message;
      const accountsNote =
        checkInId === null
          ? undefined
          : record.view((state) => accountsLeftOut(state, checkInId, task.id));
      const sent =
        checkInId === null ? undefined : record.view((state) => state.lastSentRun(checkInId));
      const due = sent?.firedAt === message.createdAt ? sent.slot : undefined;
      const now = clock.now();
      const context = [
        owing ? history : undefined,
        assignment,
        chatText,
        brief?.handoff,
        asksAnew ? requestFilesText(message) : undefined,
        lateHandoff?.text,
        briefRoutine && briefRunText(briefRoutine),
        note?.context,
        later && !isNew ? broughtLaterNote(task.id) : undefined,
        checkInId === null
          ? undefined
          : routineRunNote(
              briefRoutine ? "brief" : ownCheckIn ? "check-in" : "routine",
              due !== undefined && now - due > MISSED_GRACE_MS
                ? { due, now, timeZone: zone() }
                : undefined,
            ),
        personRoutine ? ROUTINE_REPLY_NOTE : undefined,
        accountsNote,
        lateNote(message, turn.id),
        spoken,
        inText?.text,
      ].filter((part) => part);
      // Its program can wait on its settings before the input goes. A change of its team chat until
      // then ends the turn, and its session, closed, gives the program nothing.
      const unwatch =
        record.view((state) => scheduledTeamOf(state, turn.id)) &&
        record.subscribe(() => {
          if (!turn.ended && endedForTeam(turn)) void closeSession(turn.taskId, held);
        });
      try {
        await held.session.startTurn({
          turnId: turn.id,
          text: ownCheckIn
            ? checkInText(checkIn?.name, body)
            : brief !== undefined
              ? brief.text
              : sentFrom !== undefined
                ? fromOwnTaskText(sentFrom.title, sentFrom.taskId, body)
                : message.fromBot
                  ? fromBotText(from?.name, body)
                  : body,
          files: attached,
          ...(links.length > 0 && { links }),
          ...(context.length === 0 ? {} : { context: context.join("\n\n") }),
          ...(history !== undefined && !owing && { history }),
          ...(command && { command }),
          choice,
        });
      } finally {
        unwatch?.();
      }
      held.choice = choice;
      // Handed over once the program has the turn: one its agent ended unanswered as it started
      // (a model refused before the prompt was sent) leaves it for the next.
      const taken = turn.session === held && !(turn.ended && !turn.answered);
      if (history !== undefined && taken) {
        held.history = undefined;
        held.tookHistory = true;
        // A conversation that began new and was owed it says so now, as one new here does.
        if (owing) held.carriedTo ??= held.sessionId ?? held.unnamed;
        sayCarried(turn.taskId, held);
      }
    } catch (error) {
      // That it is being given its input couldn't be written, so it was given nothing: it goes again.
      if (isRefusedWrite(error) && !turn.sending && !turn.ended) {
        const held = turn.session;
        notGiven(turn);
        if (held !== undefined) void closeSession(turn.taskId, held);
        return;
      }
      if (error instanceof MachineGoneError && !turn.sending) return waitsAgain(turn);
      // Its session was still opening when a Stop or the engine closing ended that.
      const cut = turn.session === undefined && turn.opening.signal.aborted;
      if ((cut || (machine !== undefined && !turn.sending)) && stopping())
        return finish(turn, "stopped");
      // Not for a refusal of the engine's own, which a later start gets too.
      const failure = failureOf(error);
      const notStarted =
        turn.session === undefined && failure.kind === "other" && !(error instanceof LineError);
      const now = clock.now();
      const waits =
        endsLater !== undefined || record.view((state) => startsLater(state, turn, now));
      if (!cut && notStarted && waits)
        return waitsAgain(turn, failureText(failure.message) ?? "", now + PROGRAM_ENDED_WAIT_MS);
      // Its program ended as it opened, or its time to start is over: the next one waiting has its
      // own. A refusal with a mark of its own says more than that no program started.
      const isPlain = Object.keys(failure).every((key) => key === "kind" || key === "message");
      if (
        !cut &&
        notStarted &&
        isPlain &&
        (error instanceof ProgramEndedError || record.view((state) => waitedToStart(state, turn)))
      )
        return finish(turn, "failed", { ...failure, kind: "process_ended" });
      if (!cut && !(error instanceof EngineClosingError)) return failed(turn, error, bot.agent);
      // The engine closing is not a Stop: a turn whose input never went is left as it is, its
      // start put back, and the next start runs it (`turns/recovery.ts`).
      if (turn.sending) finish(turn, "stopped");
      throw cut ? new EngineClosingError() : error;
    }
    await whenEnded;
    const { left } = turn;
    if (left === undefined) return;
    delete turn.left;
    await closeSession(turn.taskId, left);
    // Its task was deleted meanwhile.
    if (turn.ended) return;
    // Its new attempt is no restart's, even in a turn a restart put back.
    return give(turn, { ...begun, resuming: false });
  };

  /**
   * Only a pause before the turn begins or a close before the agent has it puts the start back.
   * A retry after that could start it twice, so other errors end the turn instead.
   */
  const startTurn: EffectHandler = async (effect, rest, deferIfPaused) => {
    const turn = newRunning(String(effect.payload.turnId), effect.taskId ?? "");
    turn.rest = rest;
    const release =
      process.platform === "win32" ? await prepareReports(options.folderWait) : undefined;
    try {
      for (;;) {
        try {
          await run(turn, deferIfPaused);
          break;
        } catch (error) {
          if (!isRefusedWrite(error) || turn.sending || turn.ended) throw error;
        }
        // Its begin, or what comes right after it, couldn't be written: its bot was given nothing.
        const begun = active.get(turn.taskId) === turn;
        if (!begun) await untilWritable();
        // A begin can be written although the write failed. Begun either way, it is queued again,
        // which the record does only for a run that was given nothing.
        if (begun || record.view((state) => state.attempt(turn.id)?.phase === "claimed")) {
          active.set(turn.taskId, turn);
          notGiven(turn);
          break;
        }
      }
      if (turn.leaving !== undefined) {
        await Promise.race([turn.whenEnded, closed.promise]);
        if (!turn.ended) throw new EngineClosingError();
      }
      // The task's next run starts on a record that has all of this one.
      while (unsaved.has(turn.taskId) && !closing)
        await Promise.race([unsaved.get(turn.taskId)!.saved.promise, closed.promise]);
      // Nothing written after a message that comes back from this turn starts ahead of it.
      if (turn.returned !== undefined) {
        const long = Promise.withResolvers<void>();
        const cancel = clock.after(RETURNED_WAIT_MS, long.resolve);
        await Promise.race([turn.returned, long.promise]);
        cancel();
      }
    } catch (error) {
      if (error instanceof EffectDeferredError) throw error;
      failed(turn, error);
    } finally {
      release?.();
    }
    return undefined;
  };

  /** What a bot is told now ahead of `message` in `turnId`, when it answers a question of another turn. */
  const lateNote = ({ answers }: Message, turnId: string): string | undefined => {
    if (!answers || answers.turnId === turnId) return undefined;
    const question = record.view((state) => state.request(answers.turnId, answers.requestId));
    return question && lateAnswerNote(question.createdAt, clock.now(), zone());
  };

  /** The running turn the effect names, if this process is running it. */
  const runningFor = (payload: Payload): Running | undefined => {
    const turn = active.get(String(payload.taskId));
    return turn !== undefined && turn.id === payload.turnId && !turn.ended ? turn : undefined;
  };
  record.holdPrivateAnswer = ({ effectId, payload, answer }) =>
    void runningFor(payload)?.privateAnswers.set(effectId, answer);
  /**
   * The worker took the task's place back for an answer or a steer (`wakes`) that its running turn
   * never got: that turn may still wait on a person, and so gives the place up again.
   */
  const waitsStill = (taskId: string): void => {
    const turn = active.get(taskId);
    if (turn !== undefined && !turn.ended) noteWait(turn);
  };

  /**
   * What came of each steer that isn't to be given again, by its effect, until that is written: a
   * write that fails runs the effect again, and the program may have the words.
   */
  const steersOver = new Map<string, { said: Payload; later: UnansweredError["later"] }>();
  /**
   * What came of each private answer once it was handed over, by its effect, until that is written: a
   * write that fails runs the effect again, and the answer is gone.
   */
  const answersOver = new Map<string, { requestIds: string[]; delivery: "given" | "unsure" }>();
  /** Each message being given to a run, by its steer: called once what came of it is written. */
  const beingGiven = new Map<string, () => void>();

  /** A Stop of the running turn reaches its program. */
  const stopNow = (turn: Running): void => {
    turn.stopRequested = true;
    turn.halted.abort();
    turn.opening.abort();
    // Its program has ended already: nothing is there to answer.
    if (endsLater?.has(turn)) return finish(turn, "stopped");
    awaitStop(turn);
    // Also while its program still starts: it ends the start, and takes nothing more.
    if (turn.sending) interrupt(turn);
  };

  const stopUnsaved = (command: Command): boolean => {
    const turn = record.view((state) => state.turn(String(command.payload.turnId)));
    if (closing || (turn?.status !== "queued" && turn?.status !== "running")) return false;
    const { id: turnId, taskId } = turn;
    const key = `${command.kind}:${turnId}`;
    keepUnsaved(taskId, command, key);
    const running = runningFor({ taskId, turnId });
    if (running === undefined || running.stopRequested) return true;
    // Queue the same stop ahead of each helper's reports, including its end.
    const reached = record.view((state) => {
      if (turn.stopRequested) return [];
      if (command.kind === "turn.limit")
        return limitReaches(state, turn, command).map((each) => each.turn);
      return stopReaches(state, turnId)
        .flatMap(({ turn: each }) =>
          each?.status === "queued" || each?.status === "running" ? [each] : [],
        )
        .filter((each) => each.taskId !== taskId);
    });
    for (const asked of reached) keepUnsaved(asked.taskId, command, key, taskId);
    stopNow(running);
    for (const asked of reached) {
      const other = runningFor({ taskId: asked.taskId, turnId: asked.id });
      if (other !== undefined && !other.stopRequested) stopNow(other);
    }
    return true;
  };

  const handlers: Record<string, EffectHandler> = {
    "turn.start": startTurn,

    async "turn.interrupt"(effect) {
      const turn = runningFor(effect.payload);
      // Its program was told already when the record refused that Stop (`stopUnsaved`).
      if (turn !== undefined && !turn.stopRequested) stopNow(turn);
      return undefined;
    },

    async "turn.steer"(effect, rest) {
      const { messageId, text } = effect.payload as { messageId: string; text: string };
      // Given to the program before this steer was sent (`queued.send-now`).
      const givenBefore = effect.payload.given === true;
      // What the program said of words it was given, when it said anything (`message.requeue`).
      let { said, later } = steersOver.get(effect.effectId) ?? { said: {}, later: undefined };
      const turn = runningFor(effect.payload);
      if (turn !== undefined && !steersOver.has(effect.effectId)) {
        // A fresh session replaces the start promise before releasing the old one's waiters.
        let start: Promise<void>;
        do {
          start = turn.whenStarted;
          await start;
        } while (effect.diesWithAgent && start !== turn.whenStarted);
        const held = turn.session;
        // Leave the steer pending for the remote turn's end to restore in order.
        if (
          held?.machine !== undefined &&
          (turn.stopRequested ||
            turn.delegated ||
            record.view((state) => state.turn(turn.id)?.stopRequested))
        ) {
          await turn.whenEnded;
          return undefined;
        }
        const stirred = turn.stirred;
        try {
          // Let the steer take its own turn below if its app went away.
          const message = record.view((state) => state.message(messageId));
          if (
            message !== undefined &&
            !appGone(message) &&
            !turn.ended &&
            !turn.stopRequested &&
            !turn.delegated &&
            held !== undefined &&
            missingFolder(held.botId) === undefined
          ) {
            // A steer carries its message's files and links into the turn: both agents take them
            // mid-turn.
            const steered = given(turn, message, givenBefore);
            const links = turnLinks(record, held, message.links);
            const quoted = withQuotes(text, message.quotes);
            const botId = record.view((state) => state.task(turn.taskId)?.botId);
            // A command keeps its words as written here too. The program runs none mid-turn, but a
            // message it doesn't take gets a turn of its own.
            const words = guardMark(
              botId !== undefined && record.view((state) => isCommand(state, message, botId))
                ? quoted
                : record.view((state) => withRepliedPage(state, message, quoted)),
            );
            const input = {
              // A steer that answers an earlier run, or said on a call, carries its turn's notes.
              text: [lateNote(message, turn.id), message.call && SPOKEN_NOTE, words]
                .filter((part) => part)
                .join("\n\n"),
              ...(steered.length > 0 && { files: steered }),
              ...(links.length > 0 && { links }),
              // The program can take them much later. Meanwhile this effect stays running, so a
              // killed engine finds it, but keeps no place a Stop or an answer needs.
              written: () => rest?.(true),
              taken: () => {
                turn.took = messageId;
              },
            };
            // Written before the program is given the words: from then on the message is given,
            // whatever follows. Under this steer's own id, as the requeue below is: a message sent
            // now after a refusal is steered again, and each attempt writes its own events.
            mustCommit(turn.taskId, `${effect.effectId}:handed`, "message.hand", { messageId });
            // Words the bot says after it are no repeat of its words before.
            turn.answer.heard();
            // Steered, it works: the place the worker gave it back is never given away meanwhile.
            turn.stirred = true;
            noteWait(turn);
            await unconfirmedUntil(held, held.session.steerTurn(input));
            return undefined;
          }
        } catch (error) {
          if (held?.machine !== undefined) return void unconfirmedThere(turn, held);
          // The agent would not take it, or ended first: the message gets a turn of its own, and
          // the run is as it was, still waiting if it did. One it may have taken gets one that has
          // failed.
          turn.stirred = stirred;
          if (!(error instanceof UnansweredError)) said = { refused: true };
          else {
            later = error.later;
            said = later ? { silent: true } : { stopped: !closing };
          }
          steersOver.set(effect.effectId, { said, later });
        }
      }
      waitsStill(String(effect.payload.taskId));
      mustCommit(String(effect.payload.taskId), `${effect.effectId}:requeue`, "message.requeue", {
        messageId,
        ...said,
        ...(givenBefore && { given: true }),
        ...(effect.payload.now === true && { now: true }),
      });
      steersOver.delete(effect.effectId);
      const { taskId, turnId } = effect.payload;
      void later?.then((answer) => {
        const payload = { messageId, turnId, ...answer };
        if (answer)
          commitAs(String(taskId), `${effect.effectId}:late`, "message.answered-late", payload);
      });
      return undefined;
    },

    async "request.respond"(effect) {
      const { effectId } = effect;
      const taskId = String(effect.payload.taskId);
      const {
        turnId,
        requestId,
        answer: stored,
      } = effect.payload as {
        turnId: string;
        requestId: string;
        answer: RequestAnswer | null;
      };
      // Only what a private answer came to is written, and never its words.
      const isPrivate = stored === null;
      const cameTo = (requestIds: string[], delivery: "given" | "unsure"): undefined => {
        answersOver.set(effectId, { requestIds, delivery });
        const said = { turnId, requestIds, delivery };
        mustCommit(taskId, `${effectId}:delivered`, "request.delivered", said);
        answersOver.delete(effectId);
      };
      const over = answersOver.get(effectId);
      if (over !== undefined) return cameTo(over.requestIds, over.delivery);
      // Handed to nobody: the next start opens its question again.
      if (isPrivate && closing) throw new EngineClosingError();
      const turn = runningFor(effect.payload);
      let answer = stored ?? turn?.privateAnswers.get(effectId);
      turn?.privateAnswers.delete(effectId);
      // Its team chat changed since the answer was taken: the run ends before it can act on it.
      const decline =
        saysNo(answer) &&
        record.view((state) => {
          const request = state.request(turnId, requestId);
          return request?.kind === "approval" || request?.status === "skipped";
        });
      if (turn !== undefined && !decline && endedForTeam(turn)) {
        answer = undefined;
        if (turn.session !== undefined) void closeSession(turn.taskId, turn.session);
      }
      // Words the bot says after it are no repeat of its words before.
      turn?.answer.heard(record.view((state) => state.request(turnId, requestId)));
      // A tool call that asked takes the answer itself.
      if (answer && tools?.answer(turnId, requestId, answer) === true) {
        if (turn && !hasUnfinishedMessage(turn)) turn.answer.took(requestId);
        return isPrivate ? cameTo([requestId], "given") : undefined;
      }
      const asked = turn?.asking.get(requestId);
      const held = asked && turn?.session;
      if (turn !== undefined && asked !== undefined && held !== undefined && answer) {
        // Answered now, so the place the worker gave it back is never given away meanwhile.
        turn.asking.delete(requestId);
        noteWait(turn);
        let given: readonly string[] | null | undefined;
        try {
          const reply = await unconfirmedUntil(held, held.session.respond({ requestId, answer }));
          given = reply || (isPrivate && held.machine !== undefined ? null : [requestId]);
        } catch (error) {
          if (isPrivate && error instanceof NotTakenError) {
            // Its program has none of it, and waits for one still unless its run ended meanwhile.
            if (!turn.ended) turn.asking.set(requestId, asked);
          } else {
            // What went with it may have got there too, and so may a private answer.
            unsureOf(turn);
            if (held.machine !== undefined) unconfirmedThere(turn, held);
            if (isPrivate) return cameTo([requestId], "unsure");
            if (held.machine !== undefined) return undefined;
            // The agent stopped waiting.
          }
        }
        if (given === null) return cameTo([requestId], "unsure");
        if (given !== undefined) {
          if (isPrivate) turn.together.add(requestId);
          // Its run ended as it went: nobody will say of what it was asked with.
          if (turn.ended && turn.together.size > 0 && given.length === 0)
            return cameTo([...turn.together], "unsure");
          const took = given.filter((id) => turn.together.delete(id));
          return took.length > 0 ? cameTo(took, "given") : undefined;
        }
      }
      // An answer goes to the task as a new message; a skip needs none.
      waitsStill(taskId);
      // A question can lose more than one private answer: each says so once.
      const id = isPrivate ? effectId : `${turnId}:${requestId}`;
      const stillAsks = isPrivate && turn?.ended === false && turn.asking.has(requestId);
      mustCommit(taskId, `${id}:forward`, "request.forward", {
        turnId,
        requestId,
        ...(stillAsks && { stillAsks }),
        ...(effect.payload.liveOnly === true && { liveOnly: true }),
      });
      return undefined;
    },
  };
  // The task's next run waits for each message being given to this one (`Running.returned`), until
  // what came of it is written: a write that fails is tried again, for the same effect.
  const giveSteer = handlers["turn.steer"]!;
  handlers["turn.steer"] = (effect, rest) => {
    const { effectId } = effect;
    const given = giveSteer(effect, rest);
    const turn = runningFor(effect.payload);
    if (turn !== undefined && !beingGiven.has(effectId)) {
      const written = Promise.withResolvers<void>();
      beingGiven.set(effectId, written.resolve);
      turn.steers.add(written.promise);
    }
    const over = () => {
      beingGiven.get(effectId)?.();
      beingGiven.delete(effectId);
    };
    given.then(over, () => {
      if (closing) over();
    });
    return given;
  };

  // A deleted task's turn ends here and its session closes at once; a purged bot's sessions too.
  const unsubscribe = record.subscribe((event) => {
    if (
      event.kind === "task.origin" &&
      event.taskId !== null &&
      event.payload.tool === "start_task" &&
      (event.payload.handoff === "here" || event.payload.handoff === "task")
    ) {
      const turn = active.get(String(event.payload.taskId));
      if (turn && turn.id === event.payload.turnId && !turn.ended && !turn.delegated) {
        turn.delegated = {
          taskId: event.taskId,
          cancel: clock.after(HANDOFF_RECEIPT_MS, () => handedOff(turn)),
        };
      }
      return;
    }
    if (event.kind === "settings.changed") {
      checkAwake();
      return;
    }
    // Its bot may be back on what it was sent for: read once this is written.
    if (LETS_GO.has(event.kind))
      queueMicrotask(() => {
        if (record.isOpen) lookAtHeld();
      });
    if (event.kind === "bot.relocated") {
      for (const turn of active.values()) {
        if (turn.session?.botId === event.payload.botId) turn.carrying?.abort();
      }
      return;
    }
    if (event.kind === "bot.purged") {
      // As the engine closes, a program of its steps still running is let go.
      closeBot(String(event.payload.botId)).catch(() => {});
      return;
    }
    if (event.kind === "turn.stopping" && event.taskId !== null) {
      // A Stop the record holds ends the turn's waits on skill steps at once, while its interrupt
      // may still wait for a lane: a step of its own still queued is skipped.
      const turn = active.get(event.taskId);
      if (turn !== undefined && turn.id === event.payload.turnId) turn.halted.abort();
      return;
    }
    if (event.kind !== "task.deleted" || event.taskId === null) return;
    const { taskId } = event;
    const turn = active.get(taskId);
    if (turn !== undefined) {
      turn.leaving?.();
      delete turn.leaving;
      finish(turn, "stopped");
    }
    const held = sessions.get(taskId);
    if (held !== undefined) void closeSession(taskId, held);
    lastTold.delete(taskId);
    // What waited to be written of it goes with it.
    saveNow(taskId);
  });

  for (const { id, kind } of atStart()) record.commit({ id, kind, payload: {}, at: clock.now() });
  record.closeEarlierAnswers(clock.now());

  return {
    handlers,
    wakes: (effect) =>
      effect.kind === "request.respond" || effect.kind === "turn.steer"
        ? String(effect.payload.taskId)
        : undefined,
    onlyAsks(turnId) {
      const turn = [...active.values()].find((each) => each.id === turnId);
      return turn?.waitingSince !== undefined && turn.asking.size === 0;
    },
    closeBot,
    reopen,
    lookAtHeld,
    skillMoved(botId, name, main) {
      const turns = [...active.values()].filter((turn) => turn.skillsBefore?.botId === botId);
      if (turns.length === 0) return;
      const seen = readSkills(botId);
      // Not known now: then no turn says anything of it.
      const now = seen === undefined ? null : seen.get(name);
      for (const turn of turns) {
        const skills = new Map(turn.skillsBefore!.skills);
        if (main !== undefined) skills.set(name, withSavedMain(name, skills.get(name), main, now));
        else if (now === undefined) skills.delete(name);
        else skills.set(name, now);
        turn.skillsBefore = { botId, skills };
      }
    },
    async preview(taskId, title, profile = true) {
      const { task: found } = record.snapshot(taskId, 1);
      if (found === undefined) return undefined;
      const task = title === undefined ? found : { ...found, title };
      const bot = await (resolveBot.preview ?? resolveBot)(task.botId, task.id);
      const adapter = bot && agents.get(bot.agent);
      const machine = record.view((state) => state.bot(task.botId)?.worksOn) ?? undefined;
      if (bot === undefined || adapter === undefined || !situation) return undefined;
      // As `sessionFor` decides, opening nothing: a session kept or resumed goes on from what its
      // conversation was told; a new one, since its start.
      const kept = sessions.get(task.id);
      const { choice } = choiceFor(task, bot, modelsOf(bot));
      const skillsNow = kept && marksOf(machine, readSkills(task.botId));
      const goesOn =
        kept !== undefined && keeps(kept, bot, adapter, choice, machine, skillsNow)
          ? kept
          : carriedOn(task, bot, adapter, confirmedHome(bot), machine);
      const start = startOf(task, bot, adapter, machine);
      if (start === undefined) return undefined;
      const told = "resume" in goesOn && goesOn.resume === null ? start.told : goesOn.told;
      const changed = changedText(goesOn.given, goesOn.text, profile);
      const note = situation.note(task, told, machine, title, changed);
      return { bot, parts: start.parts, note: note.context };
    },
    leaveEnded(on) {
      const ends = endsLater;
      endsLater = on ? (ends ?? new Map()) : undefined;
      if (!on) for (const end of ends?.values() ?? []) end();
    },
    save() {
      // The words a run still holds come first: each goes behind what already waits of its chat, and
      // refused, waits there with it. Then all that waits is tried once more.
      for (const turn of active.values()) {
        dropEcho(turn);
        writeUnwritten(turn);
      }
      saveAll();
    },
    stopUnsaved,
    async close() {
      closing = true;
      closed.resolve();
      cancelSaving?.();
      for (const turn of active.values()) turn.leaving?.();
      // Those left as they are end as any run going on does now: the record has them as running.
      this.leaveEnded(false);
      for (const over of beingGiven.values()) over();
      unsubscribe();
      record.holdPrivateAnswer = undefined;
      stopLimitCheck();
      stopHeldLook();
      stopLinks.abort();
      // A run still going as the engine closes keeps what it showed, as one that ends now does.
      for (const turn of active.values()) {
        dropEcho(turn);
        writeUnwritten(turn);
        turn.opening.abort();
      }
      let cancel = () => {};
      const giveUp = new Promise<void>(
        (resolve) => (cancel = clock.after(SESSION_OPEN_WAIT_MS, resolve)),
      );
      // A session a delete closed is closing already: it is waited for, not closed again.
      for (const [taskId, held] of [...sessions]) void closeSession(taskId, held);
      await Promise.all(ending.values());
      await Promise.race([Promise.all(opening), giveUp]);
      await Promise.all(linking.values());
      cancel();
      // Once more, where the record still takes it. What it doesn't is lost with this process: the
      // next start ends such a run as stopped, and never runs it again.
      saveAll();
    },
  };
}
