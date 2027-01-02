// The bounds of everything the host keeps in its state, declared against the
// state's own types: a field added to one of them without a bound here does
// not compile. `enforceState` applies them where state is written; the
// worst-case totals are arithmetic over them (`worstCase`), and
// `docs/decisions.md` states the same numbers. All lengths are JSON
// characters (`bounds.ts`).

import { MAX_QUOTES, MAX_QUOTE_CHARS, type ReplyQuote } from "./quotes.ts";
import type { ComputerAsk, ComputerAsks } from "./computer-asks.ts";
import type { OpenClawUpdate } from "./gateway-update.ts";
import type { BackgroundEngine, BackgroundEngineUpdate, OtherComputer } from "./other-computer.ts";
import type { LanState, PhoneJoined, TunnelState } from "./phone-wifi.ts";
import {
  MAX_JOIN_COMMAND_CHARS,
  MAX_JOIN_REQUESTS,
  type Joining,
  type JoinRequest,
  type JoinWait,
} from "./joining.ts";
import {
  MAX_MOVE_REASON_CHARS,
  MOVE_BOTS_MAX,
  type EngineMove,
  type EngineWork,
} from "./move-bots.ts";
import {
  MAX_KEPT_MACHINES,
  MAX_MACHINE_RESULTS_CHARS,
  MAX_SSH_NAME_CHARS,
  type KeptMachineEntry,
  type KeptMachineState,
  type MachineCheck,
  type MachineRun,
  type MachineState,
} from "./ssh-machines.ts";
import {
  MAX_UPDATE_NOTE_CHARS,
  MAX_UPDATE_REASON_CHARS,
  type OpenClawUpdateState,
  type UpdateRunView,
} from "./openclaw-update.ts";
import { MAX_GATEWAY_URL_CHARS } from "./gateway-url.ts";
import {
  MAX_DEVICE_REQUESTS,
  MAX_REPORTED_JSON_CHARS,
  PAIR_CODE_CHOICES,
  type DeviceHolding,
  type DeviceRequest,
  type DeviceRequestsState,
} from "./device-approval.ts";
import type { UpdateRoom } from "./desktop-updates.ts";
import { MAX_UPDATED_RUNS, type UpdatedRun } from "./update-notice.ts";
import { MAX_FOUND, type FoundAccount, type FoundAccounts } from "./found-accounts.ts";
import {
  HELP_CHECK_IDS,
  MAX_HELP_LINE_CHARS,
  MAX_HELP_WORDS_CHARS,
  type HelpCheck,
  type HelpState,
} from "./diagnostics.ts";
import type { HelpSubject } from "./diagnostics-bot.ts";
import { MAX_CONNECT_ATTEMPTS, type ConnectAttempt } from "./connect-errors.ts";
import { MAX_OPEN_QUESTIONS, type OpenQuestion } from "./open-questions.ts";
import type { TaskFast } from "./fast-mode.ts";
import { MAX_BOT_FILE_GIVEN_NAME } from "./bot-file.ts";
import { MAX_DEVICE_NAME_CHARS } from "./paired-devices.ts";
import {
  MAX_SKILL_NAME_CHARS,
  MAX_SKILL_NOTE_AGENT_CHARS,
  MAX_SKILL_NOTE_SKILLS,
  SKILL_REVIEW_ID_CHARS,
  type SkillNote,
  type SkillNoteSkill,
} from "./skill-notes.ts";
import {
  DEFAULT_MODEL,
  MAX_ACCOUNT_MODELS,
  MAX_ACCOUNTS,
  MAX_CATALOG_MODELS,
  MAX_EFFORT_LEVELS,
  MAX_FALLBACKS,
  MAX_KEY_PROVIDERS,
  MAX_LOCK_CHECKS,
  MAX_ORDER_IDS,
  MAX_SIGNIN_METHODS,
  type AccountsState,
  type AccountWrite,
  type ModelAllowed,
  type RefusedBotModel,
  type BotBinding,
  type BotCreationState,
  type CatalogModel,
  type ModelAllowlist,
  type PickerCut,
  type GatewayAccount,
  type KeyProvider,
  type LockCheck,
  type LockEvidence,
  MAX_PUT_BACK_MODEL_CHARS,
  type SignInMethod,
  type SignInResult,
  type SignInState,
  type SignInStep,
  type StoredOrder,
} from "./accounts.ts";
import {
  BRIEF_READS,
  MAX_ENGINE_ROUTINE_TEXT_BYTES,
  MAX_ROUTINE_FILES,
  MAX_ROUTINES,
  type BriefDelivery,
  type BriefRead,
  MAX_ROUTINE_RUN_TEXT_CHARS,
  type Routine,
  type RoutineSchedule,
  type RoutinesState,
} from "./routines.ts";
import type {
  ApprovalCard,
  ApprovalResolver,
  DecisionAttempt,
  ExecApprovalDetail,
  SentRequest,
  SettlingRecord,
  PluginApprovalDetail,
  SystemAgentApprovalDetail,
} from "./approvals.ts";
import {
  cutText,
  enforce,
  flagged,
  id,
  json,
  jsonTextLength,
  list,
  map,
  MAX_CUT_PATHS,
  object,
  scalar,
  text,
  union,
  unionElse,
  worstCase,
  type Bound,
} from "./bounds.ts";
import { DOCUMENT_ID_CHARS, MAX_DOCUMENT_NAME_CHARS } from "./chat-document.ts";
import type { InterSessionMessage, LinkedRun, McpToolIdentity } from "./cards.ts";
import { MAX_START_TASKS_REASON_CHARS, type StartTasks } from "./start-tasks.ts";
import { MAX_ARCHIVED_LISTED } from "./task-actions.ts";
import {
  MAX_BUDGET_ID_CHARS,
  MAX_BUDGETS,
  MAX_LIMIT_PROVIDERS,
  MAX_LIMIT_TEXT_CHARS,
  MAX_LIMIT_WINDOWS,
  MAX_ROUTINE_NAME_CHARS,
  MAX_TIME_ZONE_CHARS,
  type Budget,
  type BudgetCount,
  type DateRange,
  type LimitWindow,
  type ProviderLimit,
  type ProviderLimits,
  type UsageState,
} from "./usage.ts";
import type {
  CaughtUp,
  ClosedCard,
  OutgoingAttachmentInfo,
  MeantFor,
  OutgoingMessage,
  PendingCard,
  QuestionCard,
  QuestionItem,
  QuestionOption,
  Preamble,
  Run,
  RunEnding,
  RunError,
  RunRecovery,
  Step,
  StepFiles,
  RunErrorRaw,
  StoppedWith,
  StepText,
} from "./runs.ts";
import { MAX_STEP_PATH_CHARS, MAX_STEP_PATHS } from "./file-paths.ts";
import {
  MAX_SECTION_NAME_CHARS,
  MAX_SIDEBAR_BOTS,
  MAX_SIDEBAR_ID_CHARS,
  MAX_SIDEBAR_SECTIONS,
  type SidebarPrefs,
  type SidebarSection,
  type SidebarState,
} from "./sidebar.ts";
import type { Digest } from "./bounds.ts";
import type { ComputerUseUndo } from "./not-run.ts";
import { MAX_ACTION_FACTS_CHARS } from "./actions.ts";
import { MAX_RECORD_CHANGES } from "./bot-names.ts";
import { MAX_JUDGED_RUNS, MAX_NEW_BOT_LINES, type NewBotLine } from "./bot-requests.ts";
/**
 * A job in JSON characters: at most `MAX_BOT_JOB_CHARS` code points of two UTF-16 units each, with
 * no control character left to escape (`cleanJob`), quoted.
 */
export const MAX_NEW_BOT_JOB_CHARS = 1_024;
import type {
  Bot,
  ClawtrateState,
  ConnectionError,
  ConnectionState,
  ListedRow,
  MachineWait,
  QuietEnd,
  ReadingPlace,
  SavedMark,
  QuietTail,
  ReadStamp,
  DiscoveryState,
  EngineAgent,
  EngineImport,
  WorkMachine,
  ConnectionsState,
  GoogleAccount,
  GoogleOffer,
  ServiceLink,
  ServiceLinking,
  ServiceLinksState,
  EngineUpdateState,
  BotChangesSaid,
  EngineLine,
  ProposalReceipt,
  RunsOnSide,
  LimitLowered,
  HandedTo,
  MissedRun,
  RoutineMade,
  MessageReaction,
  PairingRequest,
  PersonShown,
  ReplyReference,
  AnsweredQuestion,
  SendLimits,
  JobsOn,
  Task,
  TaskAsking,
  TaskAskingAction,
  TaskContext,
  TaskRoutine,
  TaskRoutineRun,
  TaskServiceWait,
  TaskStarter,
  TaskCreation,
  ToolResult,
  TaskCall,
  Transcript,
  TranscriptBlock,
  TranscriptItem,
  ChatDocument,
  ChatFile,
  MessageFile,
  ChatPicture,
  NameLine,
  NameRecordChange,
  SentAttachment,
  SentThreadLink,
  BriefAnswer,
  BriefCount,
  BriefRow,
  BriefSource,
  BriefSummary,
  RoutineBrief,
  SettledMacTask,
  WeekLimit,
} from "./types.ts";
import {
  BOT_TEAM_GOAL_MAX_CHARS,
  BOT_TEAM_MAX_BOTS,
  BOT_TEAM_NAME_MAX_CHARS,
  BOT_TEAM_ROLE_MAX_CHARS,
  MAX_BOT_TEAMS,
  MAX_TEAM_STOPPED,
  type BotTeam,
  type BotTeamMember,
  type BotTeamReceipt,
  type ProposedBotTeam,
  type TeamChat,
  type TeamStopped,
} from "./bot-teams.ts";
import { APP_NAME_MAX_CHARS, MAX_APPS, type AppSummary } from "./apps.ts";

// Field caps, in JSON characters --------------------------------------------------

/** Ids, session keys and run ids. A longer one is replaced by its digest (`#…`), never cut. */
export const MAX_ID_CHARS = 1_024;
/** Short gateway strings: phases, reasons, kinds, model and agent names. */
export const MAX_NAME_CHARS = 256;
/** The machines bots work on a client keeps, of one engine. */
export const MAX_WORK_MACHINES = 64;
/** The models of all those machines together. */
export const MAX_MACHINE_MODELS = 1_024;
/** A bot's `closedTo`: the engine names at most 64 bots, each id a folder name of at most 48. */
export const MAX_CLOSED_TO_CHARS = 64 * 51 + 16;
/** A step's title. */
export const MAX_TITLE_CHARS = 256;
/** Each of a step's arguments, output and result as displayed; the raw table holds them whole. */
export const MAX_STEP_BODY_CHARS = 2_048;
/**
 * The start of what a bot sent to T3 Code, on its step. The engine keeps up to 20,000 characters;
 * the open card reads the whole of a longer one with its call (`readStepRaw`).
 */
export const MAX_T3_SENT_CHARS = 2_000;
/** What became of a call to T3 Code, in the engine's words, which are at most 1,000 characters. */
export const MAX_T3_REASON_CHARS = 1_024;
/** How much of a long step text's end a step keeps (`StepText.tail`): where tools write notices. */
export const MAX_TEXT_TAIL = 400;
/** An error message, on a step, a run or a card. */
export const MAX_ERROR_JSON_CHARS = 2_048;
/** Each retried-attempt error and a failed Stop's message on a run. */
export const MAX_ATTEMPT_ERROR_CHARS = 1_024;
/** A step's raw payload carried inline; a larger one is read with `readStepRaw`. */
export const MAX_INLINE_RAW_CHARS = 2_048;
/** A run's streaming reply text as displayed; the transcript holds it whole. */
export const MAX_RUN_TEXT_CHARS = 16_384;

/** The part of a running reply that both the stored message and the bounded display hold. */
export function storedRunPrefix(stored: string, shown: string): number {
  const kept = cutText(stored, MAX_RUN_TEXT_CHARS);
  let end = 0;
  while (end < kept.length && kept.charCodeAt(end) === shown.charCodeAt(end)) end++;
  // Two different characters can share the first half of a surrogate pair.
  const last = kept.charCodeAt(end - 1);
  return last >= 0xd800 && last <= 0xdbff ? end - 1 : end;
}

/**
 * Each reasoning or tool block of a history item, and a text beside a tool call (`Preamble`);
 * `readHistoryItem` reads an item whole.
 */
export const MAX_BLOCK_CHARS = 2_048;
/**
 * Each text block of a history item: the words of a person's message or a bot's reply, which a
 * person reads whole. As much as the live reply keeps (`MAX_RUN_TEXT_CHARS`), so a reply does not
 * lose its end when history's row takes the live one's place (#1257). The gateway sends 8,000
 * characters of a row's text unless asked for more; a longer text is cut here, marked in `cut`,
 * and `readHistoryItem` reads it whole.
 */
export const MAX_TEXT_BLOCK_CHARS = MAX_RUN_TEXT_CHARS;
/** An inter-session message's text. */
export const MAX_INTER_SESSION_CHARS = 2_048;
/** A tool call's arguments and result as an item of the history page shows them; the step holds more. */
export const MAX_ITEM_TOOL_CHARS = 1_024;
/** An outgoing message's text. Refused at sending past it, never cut: it is the user's instruction. */
export const MAX_MESSAGE_JSON_CHARS = 34_000;
/** A file name or type kept for an outgoing message. */
export const MAX_FILE_NAME_CHARS = 600;
/**
 * How much of a scheduled routine's instructions its chat's line keeps (`RoutineMade.text`), and the
 * longest cron expression it keeps: with every value of each field named once, one has 355.
 */
export const MAX_ROUTINE_MADE_TEXT_CHARS = 512;
export const MAX_ROUTINE_MADE_CRON_CHARS = 360;
/** A question's text; each option's label and description. */
export const MAX_QUESTION_CHARS = 2_048;
export const MAX_OPTION_CHARS = 512;
/** Each answer string kept on a settled question for display. */
export const MAX_ANSWER_CHARS = 512;
/** An approval's command, or the text a plugin or system-agent approval asks about. Past it only deny is offered until the whole text is read. */
export const MAX_COMMAND_CHARS = 8_192;
/**
 * A plugin approval's detail: on the engine, the whole text an engine tool's card shows the first
 * words of, which the engine keeps up to this many characters (`CARD_TEXT_MAX_CHARS`).
 */
export const MAX_PLUGIN_DETAIL_CHARS = 20_000;
/** An approval's other descriptive fields (directory, path, warning, description). */
export const MAX_APPROVAL_FIELD_CHARS = 2_048;
/** Records kept as received: an approval's or question's record, scope, analysis or run plan. */
export const MAX_RECORD_CHARS = 2_048;
/** A bot's avatar (a data: or https: URL); a larger one is not kept. */
export const MAX_AVATAR_CHARS = 32_768;
/** A bot's rules and their status, as JSON; larger ones are not kept. */
export const MAX_BOT_RULES_CHARS = 16_384;
/** A bot's allowed actions, as JSON: the engine keeps no longer list (`ALLOWED_LIST_CHARS`). */
export const MAX_BOT_ALLOWED_CHARS = 16_384;
/** The tools a bot's agent said it has, and each one's name, as the engine keeps them. */
export const MAX_BOT_TOOLS = 256;
export const MAX_BOT_TOOL_CHARS = 512;
/** A task's title or preview in the task list. */
export const MAX_TASK_LINE_CHARS = 1_024;
/** A waiting task's request, as the list keeps it: its id, its words, and an approval's call. */
export const MAX_ASKING_ID_CHARS = 256;
export const MAX_ASKING_PROMPT_CHARS = 512;
export const MAX_ASKING_CALL_CHARS = 256;
/** A task's open requests, as the engine lists them; the client keeps no longer list. */
export const MAX_OPEN_REQUEST_IDS = 16;
/** What waits in a task from Slack or Discord: the engine takes no more than 5 at once for a link. */
export const MAX_SERVICE_WAITS = 8;
/** Across tasks, room for the five late messages and five answers per listed link, plus posts in flight. */
export const MAX_LISTED_SERVICE_WAITS = 2_048;
/** Connection and discovery messages, and the approve commands shown. */
export const MAX_MESSAGE_LINE_CHARS = 2_048;

// Counts ---------------------------------------------------------------------------

/**
 * Tasks the client follows at once: the default, and the most a host may set
 * (`ClientOptions.limits.trackedTasks`); a host on a smaller device sets fewer.
 */
export const MAX_TRACKED_TASKS = 8;
/** Runs one task keeps, finished or not; finished ones are at most `MAX_RUNS_PER_TASK`. */
export const MAX_RUN_LIST = 32;
/** Steps one task keeps across its runs. */
export const MAX_STEPS_PER_TASK = 128;
/** Cards a run holds pending, suspended by Stop, or closed. */
export const MAX_PENDING_CARDS = 4;
export const MAX_CLOSED_CARDS_PER_RUN = 8;
/** Texts beside a tool call kept per run (`Run.preambles`). */
export const MAX_PREAMBLES_PER_RUN = 8;
/** Steers the gateway took into one run that it keeps (`Run.steers`). */
export const MAX_STEERS_PER_RUN = 8;
/**
 * Files the person gave the bot that a run read (`Run.filesRead`): as many as a bot can be given,
 * and across a task's runs, where the newest runs keep theirs first.
 */
export const MAX_FILES_READ_PER_RUN = 50;
export const MAX_TASK_FILES_READ = 100;
/** Retried-attempt errors kept per run. */
export const MAX_ATTEMPT_ERROR_COUNT = 5;
/** Items of a task's history page (`chat.history` limit) and blocks across them. */
export const MAX_HISTORY_ITEMS = 200;
/**
 * The calls a task keeps (`Transcript.calls`), the newest: as many as a page of the engine's
 * history carries, and as its messages are.
 */
export const MAX_TASK_CALLS = 200;
/** As many as the page holds: a run of many actions keeps every block the page can, in one item. */
/** The facts a history block keeps of its result's details (`ToolResult.facts`). */
export const MAX_TOOL_FACTS_CHARS = 512;
export const MAX_BLOCKS_PER_ITEM = 300;
export const MAX_HISTORY_BLOCKS = 300;
/** Pictures a bot's turn hands over, and across a task's history page (`ChatPicture`). */
export const MAX_PICTURES_PER_ITEM = 8;
export const MAX_HISTORY_PICTURES = 16;
/** Other files a bot's turn hands over (`ChatFile`), and across a task's history page. */
export const MAX_FILES_PER_ITEM = 20;
export const MAX_HISTORY_FILES = 40;
/** Files a person's message names (`SentAttachment`), and across a task's history page. */
export const MAX_ATTACHMENTS_PER_ITEM = 20;
export const MAX_HISTORY_ATTACHMENTS = 40;
export const MAX_HISTORY_QUOTES = 40;
/**
 * A brief a brief routine published (`RoutineBrief`), as the engine bounds it (its `briefs/state.ts`):
 * a title of 120 characters, 8 rows a section, 500 characters, 5 sources and 2 answers a row. Each
 * text has room for every character to be escaped once. Across a task's history page, the briefs'
 * rows draw on one count, two whole briefs' worth: past it the oldest briefs lose their rows (the
 * item's `cut` says so), and their reply's words still read whole.
 */
export const MAX_BRIEF_TITLE_CHARS = 120;
export const MAX_BRIEF_SECTION_ROWS = 8;
export const MAX_BRIEF_ROW_CHARS = 500;
export const MAX_BRIEF_ROW_SOURCES = 5;
export const MAX_BRIEF_ROW_ANSWERS = 2;
export const MAX_HISTORY_BRIEF_ROWS = 2 * 3 * MAX_BRIEF_SECTION_ROWS;
/** The rows of the Stops a bot team's chat shows, shared by the page's lines: four at their most. */
export const MAX_HISTORY_STOP_ROWS = 4 * MAX_TEAM_STOPPED;
/**
 * The ids of a brief's sources that the engine makes, its task's and bot's (at most 128, as the
 * engine caps a started task's id and a bot's), its messages', files', turns' and routines': one
 * longer is kept as its digest, so that source no longer opens. A question's own id is the
 * agent's, an `ID`.
 */
export const MAX_BRIEF_ID_CHARS = 130;
/** Threads a person's message links (`SentThreadLink`): the most the engine lets one link. */
export const MAX_SENT_LINKS_PER_ITEM = 8;

/**
 * History's list of the files a person's message carried may have been cut to its bound (the
 * newest messages keep theirs first): then whether the message had files isn't known (#686). A
 * full list of cut paths may have let that one go.
 */
export function attachmentsCut(item: { cut?: string[] }): boolean {
  const cut = item.cut ?? [];
  return cut.length >= MAX_CUT_PATHS || cut.some((path) => path.startsWith("attachments"));
}
/**
 * A person's message whose words may not be whole (#726): the gateway cut its row (`truncated`),
 * a text block was cut to `MAX_TEXT_BLOCK_CHARS`, or a full list of cut paths may have let that one go.
 */
export function wordsCut(item: { truncated?: boolean; cut?: string[] }): boolean {
  const cut = item.cut ?? [];
  return (
    item.truncated === true ||
    cut.length >= MAX_CUT_PATHS ||
    cut.some((path) => path.startsWith("blocks"))
  );
}
/**
 * Whether the text block at `index` of a history item shows only its start (#1257): the gateway
 * sent only its start (`clipped`), the state cut it to `MAX_TEXT_BLOCK_CHARS`, or a full list of
 * cut paths may have let its path go and the text is as long as the bound allows.
 * `readHistoryItem` reads the item whole.
 */
export function textBlockCut(
  item: { cut?: string[]; blocks: readonly TranscriptBlock[] },
  index: number,
): boolean {
  const block = item.blocks[index];
  if (block?.kind !== "text") return false;
  // The gateway's own cut (`clipped`), or the state's.
  if (block.clipped === true) return true;
  const cut = item.cut ?? [];
  if (cut.includes(`blocks[${index}].text`)) return true;
  // A cut text is within a surrogate pair or an escape (at most 6) of its bound.
  return cut.length >= MAX_CUT_PATHS && jsonTextLength(block.text) > MAX_TEXT_BLOCK_CHARS - 6;
}
/** Inter-session messages kept per task, newest. */
export const MAX_INTER_SESSION = 64;
/** Outgoing messages per task (also `MAX_OUTBOX_PER_TASK`). */
export const MAX_OUTBOX = 16;
export const MAX_FILES_PER_MESSAGE = 20;
/** Files a bot sends another bot with one message, as the engine takes them. */
export const MAX_BOT_MESSAGE_FILES = 10;
/**
 * Of those, listed across a task's messages to other bots, and again across those it received,
 * newest.
 */
export const MAX_BOT_MESSAGE_FILES_PER_TASK = 100;
/** Pending questions per task; past it a question is counted in `questionsOmitted`. */
export const MAX_PENDING_QUESTIONS_PER_TASK = 4;
/** Settled questions per task (also `MAX_SETTLED_QUESTIONS`). */
export const MAX_SETTLED_QUESTION_COUNT = 4;
export const MAX_QUESTION_ITEMS = 3;
export const MAX_QUESTION_OPTIONS = 8;
export const MAX_ANSWERS_PER_QUESTION = 8;
/** Pending approvals per task (also `MAX_PENDING_APPROVALS_PER_TASK`), settled ones kept. */
export const MAX_PENDING_APPROVAL_COUNT = 16;
/** Records the gateway sent that settled a request, kept per request: one per source (event, reply, read-back). */
export const MAX_SETTLING_RECORDS = 3;
/** Decisions this client sent, kept per approval: the newest. */
export const MAX_SENT_DECISIONS = 4;
export const MAX_SETTLED_APPROVAL_COUNT = 8;
export const MAX_COMMAND_ARGS = 16;
/** Recipient runs a task's sends name. */
export const MAX_LINKED_RUNS = 32;
/** Tool-server tools a task keeps from `tools.effective`, by effective name. */
export const MAX_MCP_TOOLS = 128;
/** Built-in and plugin tools a task keeps from `tools.effective`, by effective name. */
export const MAX_BUILTIN_TOOLS = 256;
/** A tool's effective name: the gateway cuts it to 64 characters (`buildSafeToolName`). */
export const MAX_TOOL_NAME_CHARS = 128;
/** Steer aliases per task (also `MAX_STEER_ALIASES`). */
export const MAX_STEER_ALIAS_COUNT = 16;
/** Queue aliases per task (also `MAX_QUEUE_ALIASES`). */
export const MAX_QUEUE_ALIAS_COUNT = 16;
/** Bots listed, and tasks listed across bots. */
export const MAX_BOTS = 32;
export const MAX_WIDGETS_CHARS = 4 * 1024 * 1024;
/** Google accounts the owner's Settings lists. */
export const MAX_GOOGLE_ACCOUNTS = 32;
/** Slack and Discord links Settings lists, everyone's together. */
export const MAX_SERVICE_LINKS = 64;
export const MAX_LISTED_TASKS = 500;
/** Jobs running at once across bots: the engine's `MAX_SESSIONS`. */
export const MAX_RUNNING_JOBS = 16;
/** Approvals no followed task shows (also `MAX_UNROUTED_APPROVALS`). */
export const MAX_UNROUTED = 16;
/** Task creations kept until settled. */
export const MAX_CREATIONS = 8;
/** Scopes in a grant or request. */
export const MAX_SCOPES = 16;
/** What a stop's note names of each kind it also stopped (`Run.stoppedWith`). */
export const MAX_STOPPED_NAMED = 8;
/** The gateway's preview of a message replied to, as kept on the reply (F-067). */
export const MAX_REPLY_PREVIEW_CHARS = 512;
/** Messages whose reactions a task keeps: at most one per history row shown. */
export const MAX_REACTED_MESSAGES = MAX_HISTORY_ITEMS;
/** Distinct emoji kept per message, the most counted first. */
export const MAX_REACTIONS_PER_MESSAGE = 12;
/** Others named on one of them: past three people a badge names two and counts the rest. */
export const MAX_REACTION_NAMES = 3;
/** One emoji: the gateway accepts one grapheme of at most 32 code points. */
export const MAX_EMOJI_CHARS = 66;

// The schema -----------------------------------------------------------------------

const ID = id(MAX_ID_CHARS);
// Apps have engine-generated UUIDs, with two quotes in JSON.
const APP_ID = id(38);
const NAME = text(MAX_NAME_CHARS);
/** The name `ssh` reaches a computer by: whole or not at all, as a cut one could reach another. */
const SSH_NAME = json(MAX_SSH_NAME_CHARS + 2);
const NUMBER = scalar(24);
const FLAG = scalar(5);
const ENUM = scalar(32);

const digest = object<Digest>()({ length: NUMBER, a: NUMBER, b: NUMBER });
const stepText = object<StepText>()({
  text: text(MAX_STEP_BODY_CHARS),
  totalChars: NUMBER,
  tail: text(MAX_TEXT_TAIL + 48),
  lines: NUMBER,
});
/** The sentence for a message its files stopped: two names of bots, or a file's, and its words. */
const MAX_FILES_REFUSAL_CHARS = 512;
const messageFile = object<MessageFile>()({
  // The engine's own id for a file: a UUID and its two quotes.
  artifactId: id(38),
  name: text(MAX_FILE_NAME_CHARS),
  mimeType: NAME,
  sizeBytes: NUMBER,
});
export const STEP: Bound = flagged<Step>()({
  id: ID,
  kind: ENUM,
  title: text(MAX_TITLE_CHARS),
  toolName: ID,
  toolCallId: ID,
  status: ENUM,
  startedAt: NUMBER,
  endedAt: NUMBER,
  argsText: stepText,
  output: stepText,
  result: stepText,
  error: text(MAX_ERROR_JSON_CHARS),
  approvalId: ID,
  failureKind: NAME,
  truncated: FLAG,
  replaceable: FLAG,
  correction: NUMBER,
  continuation: digest,
  // Inline only when its whole JSON fits; otherwise null and read with `readStepRaw`.
  raw: json(MAX_INLINE_RAW_CHARS),
  rawSize: NUMBER,
  // What the reading of an action needs, projected to fit (`projectArgs`, `projectDetails`).
  args: json(MAX_ACTION_FACTS_CHARS),
  details: json(MAX_ACTION_FACTS_CHARS),
  commandBearing: FLAG,
  rowTimes: FLAG,
  omittedBefore: NUMBER,
  resultCut: FLAG,
  gatewayTitle: text(MAX_NAME_CHARS),
  // A path is an id: never cut, since a cut path would name another file.
  files: object<StepFiles>()({
    paths: list(MAX_STEP_PATHS, id(MAX_STEP_PATH_CHARS)),
    changed: FLAG,
    created: FLAG,
  }),
  // Ids, never cut: a cut one would name another bot, task or turn.
  messaged: object<NonNullable<Step["messaged"]>>()({
    botId: ID,
    taskId: ID,
    turnId: ID,
    unavailable: ENUM,
    asked: text(MAX_STEP_BODY_CHARS),
    askedCut: FLAG,
    files: list(MAX_BOT_MESSAGE_FILES, messageFile, { pool: "messageFiles" }),
    outcome: ENUM,
    refusal: text(MAX_FILES_REFUSAL_CHARS),
    going: FLAG,
    replied: FLAG,
  }),
  startedTask: ID,
  t3: object<NonNullable<Step["t3"]>>()({
    tool: ENUM,
    title: text(MAX_TITLE_CHARS),
    // An id or a path: a cut one would name another project.
    project: ID,
    computer: NAME,
    sent: text(MAX_T3_SENT_CHARS),
    outcome: ENUM,
    reason: text(MAX_T3_REASON_CHARS),
    watch: ENUM,
  }),
  // A tool's name is an id: a cut one would name another tool. The engine's are at most 64
  // letters and digits (`ENGINE_TOOL_NAME`), 66 JSON characters with its quotes, and a client
  // drops a longer one. The title is the row's (`engineRowTitle`): 60 characters, whose JSON is at
  // most 122.
  engineTool: id(66),
  engineTitle: text(128),
  existed: FLAG,
  mayBeSaved: FLAG,
  // The engine cuts them (`MAX_SERVICE_NAME_CHARS`, `MAX_SERVICE_ADDRESS_CHARS`): 128 characters
  // and 240, whose JSON is at most 258 and 482.
  service: object<NonNullable<Step["service"]>>()({
    name: text(258),
    tool: text(258),
    address: text(482),
  }),
});
const pendingCard = object<PendingCard>()({ id: ID, kind: ENUM, since: NUMBER });
const closedCard = object<ClosedCard>()({
  id: ID,
  kind: ENUM,
  since: NUMBER,
  reason: ENUM,
  answeredAt: NUMBER,
});
const runError = object<RunError>()({
  message: text(MAX_ERROR_JSON_CHARS),
  kind: NAME,
  raw: object<RunErrorRaw>()({ holds: ENUM, chars: NUMBER }),
  beforeReply: FLAG,
  quiet: FLAG,
  reason: ENUM,
  resetsAt: NUMBER,
  free: FLAG,
  subscription: ID,
  worksOn: ID,
  choice: ID,
  rules: FLAG,
  detail: text(MAX_ERROR_JSON_CHARS),
});
const runEnding = object<RunEnding>()({
  stopReason: NAME,
  timeoutPhase: NAME,
  providerStarted: FLAG,
  status: NAME,
});
const preamble = object<Preamble>()({
  id: ID,
  item: ID,
  text: text(MAX_BLOCK_CHARS),
  ended: FLAG,
  beforeCall: ID,
});
const runRecovery = object<RunRecovery>()({
  outcome: ENUM,
  reasons: list(5, ENUM),
  action: FLAG,
  target: object<NonNullable<RunRecovery["target"]>>()({ kind: ENUM, id: ID }),
});
export const RUN: Bound = flagged<Run>()({
  id: ID,
  bound: FLAG,
  state: ENUM,
  noBrief: FLAG,
  origin: ENUM,
  messageId: ID,
  anchorItemId: ID,
  phase: NAME,
  model: NAME,
  reportedEffort: text(9), // The longest level, "minimal", with its quotes.
  // At most 100 characters, none of them escaped (`askedOf` in the engine's client), and its quotes.
  asked: object<NonNullable<Run["asked"]>>()({ model: text(102), unrecorded: FLAG }),
  text: text(MAX_RUN_TEXT_CHARS),
  textSource: ENUM,
  textItemId: ID,
  textCall: object<NonNullable<Run["textCall"]>>()({ id: ID, storedUpTo: NUMBER }),
  textEarlier: FLAG,
  followed: object<NonNullable<Run["followed"]>>()({ call: ID, items: NUMBER }),
  textAfter: object<NonNullable<Run["textAfter"]>>()({ call: ID }),
  endUnread: FLAG,
  textComplete: FLAG,
  steps: list(MAX_STEPS_PER_TASK, STEP, { pool: "steps" }),
  pendingCards: list(MAX_PENDING_CARDS, pendingCard),
  suspendedCards: list(MAX_PENDING_CARDS, pendingCard),
  closedCards: list(MAX_CLOSED_CARDS_PER_RUN, closedCard),
  startedAt: NUMBER,
  reportedStartAt: NUMBER,
  snapshotStartAt: NUMBER,
  endedAt: NUMBER,
  error: runError,
  stopRequestedAt: NUMBER,
  finishedBeforeStop: FLAG,
  stopError: text(MAX_ATTEMPT_ERROR_CHARS),
  stopErrorAt: NUMBER,
  stopUnconfirmed: FLAG,
  sentAgain: FLAG,
  notGiven: FLAG,
  sendsAgain: NUMBER,
  failedOn: ID,
  lastSeq: NUMBER,
  ending: runEnding,
  outcomeKnown: FLAG,
  attemptErrors: list(MAX_ATTEMPT_ERROR_COUNT, text(MAX_ATTEMPT_ERROR_CHARS)),
  omittedSteps: NUMBER,
  omittedTools: NUMBER,
  omittedToolsAtEnd: NUMBER,
  endFromRows: FLAG,
  ranInHistory: FLAG,
  errorItemId: ID,
  startSaid: FLAG,
  quietEnd: ENUM,
  quietError: runError,
  unansweredInHistory: FLAG,
  answeredInHistory: FLAG,
  gaveBack: FLAG,
  endedOnNo: ENUM,
  restarted: FLAG,
  recovery: runRecovery,
  anchorKeyed: FLAG,
  retryFiles: ENUM,
  atReset: object<NonNullable<Run["atReset"]>>()({
    at: NUMBER,
    state: ENUM,
    triedAt: NUMBER,
    week: object<NonNullable<NonNullable<Run["atReset"]>["week"]>>()({
      tokens: NUMBER,
      resetsAt: NUMBER,
    }),
  }),
  retryGatewayChanged: FLAG,
  computerUseGatewayChanged: FLAG,
  computerUseReadback: ENUM,
  preambles: list(MAX_PREAMBLES_PER_RUN, preamble),
  steers: list(MAX_STEERS_PER_RUN, ID),
  steerable: FLAG,
  filesWait: FLAG,
  endReadWhole: FLAG,
  reasoningAnchor: ID,
  nextReasoning: NUMBER,
  reasoningRevision: NUMBER,
  requestId: ID,
  stoppedWith: object<StoppedWith>()({
    helpers: NUMBER,
    bots: list(MAX_STOPPED_NAMED, ID),
    uncertain: list(MAX_STOPPED_NAMED, ID),
    refused: list(MAX_STOPPED_NAMED, ID),
    unanswered: list(MAX_STOPPED_NAMED, ID),
    followUps: list(MAX_STOPPED_NAMED, ID),
    omitted: NUMBER,
    recipientsAsked: FLAG,
  }),
  // An engine turn starts at most five tasks, so its Stop reaches fewer than this.
  handoffs: list(
    MAX_STOPPED_NAMED,
    object<NonNullable<Run["handoffs"]>[number]>()({ taskId: ID, botId: ID, stop: ENUM }),
  ),
  // The engine's names are at most 200 bytes (`PLAIN_NAME_MAX_BYTES`) with nothing JSON escapes, 202
  // characters with their quotes, and never cut: a cut one would name another file.
  filesRead: list(
    MAX_FILES_READ_PER_RUN,
    object<NonNullable<Run["filesRead"]>[number]>()({ name: id(202), addedAt: NUMBER }),
    { pool: "filesRead" },
  ),
  stoppedForTimeouts: NUMBER,
  stoppedAsFollowUp: FLAG,
  turnLimit: NUMBER,
  retry: object<NonNullable<Run["retry"]>>()({ attempt: NUMBER, of: NUMBER, reason: NAME }),
});
/** The engine's id of a file, a UUID with its two quotes. */
const FILE_ID = id(38);
const attachmentInfo = object<OutgoingAttachmentInfo>()({
  fileName: text(MAX_FILE_NAME_CHARS),
  mimeType: text(MAX_FILE_NAME_CHARS),
  sizeBytes: NUMBER,
  fileId: FILE_ID,
});
const replyQuote = object<ReplyQuote>()({
  messageId: ID,
  at: NUMBER,
  text: text(MAX_QUOTE_CHARS * 6 + 2),
  comment: text(MAX_QUOTE_CHARS * 6 + 2),
  cut: FLAG,
  from: NAME,
  tags: FLAG,
});
const person = object<PersonShown>()({ name: NAME, owner: FLAG, you: FLAG, unknown: FLAG });
/**
 * What a waiting message was sent for, at the engine's own limits: a subscription and a machine have
 * its UUIDs, or an agent's kind for its own subscription, and a subscription's name has at most 60
 * characters (`SUBSCRIPTION_NAME_MAX_CHARS`), here with an escape at every one. Two quotes each.
 */
const meantFor = object<MeantFor>()({
  agent: ENUM,
  subscriptionId: id(38),
  name: text(60 * 2 + 2),
  worksOn: id(38),
});
export const OUTGOING: Bound = object<OutgoingMessage>()({
  id: ID,
  retryGatewayId: ID,
  notSentReason: ENUM,
  text: text(MAX_MESSAGE_JSON_CHARS),
  mode: ENUM,
  status: ENUM,
  runId: ID,
  messageSeq: NUMBER,
  leftAt: NUMBER,
  createdAt: NUMBER,
  error: text(MAX_ERROR_JSON_CHARS),
  attachments: list(MAX_FILES_PER_MESSAGE, attachmentInfo),
  replyToId: ID,
  idempotencyKey: ID,
  app: APP_ID,
  quotes: list(MAX_QUOTES, replyQuote),
  callId: ID,
  handTo: id(MAX_BRIEF_ID_CHARS),
  waitsFor: ID,
  meantFor,
  apart: FLAG,
  sessionId: ID,
  steer: ENUM,
  earlierDelivery: ENUM,
  unanswered: FLAG,
  onItsWay: FLAG,
  carried: ENUM,
  takingBack: FLAG,
  unmarked: FLAG,
  gatewayId: ID,
  from: person,
  via: ENUM,
  cantChange: FLAG,
});
const questionOption = object<QuestionOption>()({
  index: NUMBER,
  label: text(MAX_OPTION_CHARS),
  description: text(MAX_OPTION_CHARS),
  value: text(MAX_OPTION_CHARS),
});
const questionItem = object<QuestionItem>()({
  id: ID,
  header: text(MAX_OPTION_CHARS),
  question: text(MAX_QUESTION_CHARS),
  options: list(MAX_QUESTION_OPTIONS, questionOption),
  optionsOmitted: NUMBER,
  multiSelect: FLAG,
  allowsOther: FLAG,
  secret: FLAG,
});
/** A record the gateway sent that settled a request, and where it came from. */
const settlingRecord = object<SettlingRecord>()({ via: NAME, record: json(MAX_RECORD_CHARS) });
/** A request this client sent to settle one: its method and parameters. */
const sentRequest = object<SentRequest>()({ method: NAME, params: json(MAX_RECORD_CHARS) });
export const QUESTION: Bound = flagged<QuestionCard>()({
  id: ID,
  runId: ID,
  status: ENUM,
  questions: list(MAX_QUESTION_ITEMS, questionItem),
  createdAt: NUMBER,
  expiresAt: NUMBER,
  answers: map(
    MAX_QUESTION_ITEMS,
    MAX_ID_CHARS,
    list(MAX_ANSWERS_PER_QUESTION, text(MAX_ANSWER_CHARS)),
  ),
  submitting: FLAG,
  error: text(MAX_ERROR_JSON_CHARS),
  raw: json(MAX_RECORD_CHARS),
  ordinary: FLAG,
  you: json(MAX_RECORD_CHARS),
  canAnswer: json(MAX_RECORD_CHARS),
  sent: sentRequest,
  settledBy: list(MAX_SETTLING_RECORDS, settlingRecord),
  delivery: ENUM,
  answeredAt: NUMBER,
});
const execDetail = object<ExecApprovalDetail>()({
  command: text(MAX_COMMAND_CHARS),
  commandArgv: list(MAX_COMMAND_ARGS, text(MAX_OPTION_CHARS)),
  cwd: text(MAX_APPROVAL_FIELD_CHARS),
  host: NAME,
  nodeId: ID,
  security: NAME,
  ask: NAME,
  resolvedPath: text(MAX_APPROVAL_FIELD_CHARS),
  warningText: text(MAX_APPROVAL_FIELD_CHARS),
  commandAnalysis: json(MAX_RECORD_CHARS),
  runsOn: ENUM,
  systemRunPlan: json(MAX_RECORD_CHARS),
});
type ToBot = NonNullable<PluginApprovalDetail["toBot"]>;
const pluginDetail = object<PluginApprovalDetail>()({
  title: text(MAX_APPROVAL_FIELD_CHARS),
  description: text(MAX_APPROVAL_FIELD_CHARS),
  detail: text(MAX_PLUGIN_DETAIL_CHARS),
  detailCut: FLAG,
  files: list(MAX_BOT_MESSAGE_FILES, messageFile),
  routineTarget: ENUM,
  toBot: object<ToBot>()({
    chat: object<NonNullable<ToBot["chat"]>>()({ messages: NUMBER, part: FLAG }),
  }),
  severity: NAME,
  pluginId: NAME,
  toolName: ID,
});
const systemAgentDetail = object<SystemAgentApprovalDetail>()({
  title: text(MAX_APPROVAL_FIELD_CHARS),
  description: text(MAX_APPROVAL_FIELD_CHARS),
  command: text(MAX_COMMAND_CHARS),
  proposalHash: NAME,
});
const resolver = object<ApprovalResolver>()({ kind: ENUM, id: ID });
const decisionAttempt = object<DecisionAttempt>()({ attempt: NUMBER, decision: ENUM });
export const APPROVAL: Bound = flagged<ApprovalCard>()({
  id: ID,
  kind: ENUM,
  status: ENUM,
  decision: ENUM,
  reason: NAME,
  sessionKey: ID,
  agentId: NAME,
  runId: ID,
  toolCallId: ID,
  stepId: ID,
  runEnded: FLAG,
  createdAt: NUMBER,
  expiresAt: NUMBER,
  resolvedAt: NUMBER,
  resolvedBy: NAME,
  resolver,
  inferred: FLAG,
  outcomeUnknown: FLAG,
  applicationStatus: NAME,
  allowedDecisions: list(4, ENUM),
  unavailableDecisions: list(3, ENUM),
  parentSessionKey: ID,
  relation: ENUM,
  exec: execDetail,
  plugin: pluginDetail,
  // Kept whole or not at all: a cut list of files would count fewer than the change has.
  action: json(MAX_RECORD_CHARS),
  draft: json(MAX_RECORD_CHARS),
  accessEnded: FLAG,
  ownerOnly: FLAG,
  accountsClosed: FLAG,
  byOwner: FLAG,
  mailState: ENUM,
  ruleAsked: FLAG,
  setting: ENUM,
  declineLabel: NAME,
  t3Code: ENUM,
  stopAsking: ENUM,
  you: json(MAX_RECORD_CHARS),
  canAnswer: json(MAX_RECORD_CHARS),
  systemAgent: systemAgentDetail,
  scope: json(MAX_RECORD_CHARS),
  decisionDigest: NAME,
  decisionCut: FLAG,
  submitting: FLAG,
  submittingDecision: ENUM,
  attempt: NUMBER,
  inFlight: list(2, decisionAttempt),
  unknownAt: NUMBER,
  unknownDeny: FLAG,
  readingAt: NUMBER,
  sent: list(MAX_SENT_DECISIONS, sentRequest),
  settledBy: list(MAX_SETTLING_RECORDS, settlingRecord),
  error: text(MAX_ERROR_JSON_CHARS),
  decisionError: ENUM,
  stillOpen: FLAG,
  raw: json(MAX_RECORD_CHARS),
});
const toolResult = object<ToolResult>()({
  isError: FLAG,
  text: text(MAX_ITEM_TOOL_CHARS),
  // An exit code, three flags, two line counts and an MCP App's server, tool and view (`mcpAppOf`).
  facts: json(MAX_TOOL_FACTS_CHARS),
  clipped: FLAG,
});
const block = union<TranscriptBlock, "kind">("kind")({
  text: object<Extract<TranscriptBlock, { kind: "text" }>>()({
    kind: ENUM,
    text: text(MAX_TEXT_BLOCK_CHARS),
    messageId: ID,
    replyToId: ID,
    gatewayRow: FLAG,
    afterCall: FLAG,
    clipped: FLAG,
  }),
  reasoning: object<Extract<TranscriptBlock, { kind: "reasoning" }>>()({
    kind: ENUM,
    text: text(MAX_BLOCK_CHARS),
  }),
  "tool-call": object<Extract<TranscriptBlock, { kind: "tool-call" }>>()({
    kind: ENUM,
    callId: ID,
    name: text(MAX_NAME_CHARS),
    argumentsText: text(MAX_ITEM_TOOL_CHARS),
    argumentsAbsent: FLAG,
    result: toolResult,
  }),
});
// A document's id is the engine's UUID and its name at most `MAX_DOCUMENT_NAME_CHARS`
// (`chatDocument`), each with its two quotes.
const DOCUMENT = object<ChatDocument>()({
  id: id(DOCUMENT_ID_CHARS + 2),
  name: text(MAX_DOCUMENT_NAME_CHARS + 2),
});
const picture = object<ChatPicture>()({
  artifactId: ID,
  alt: NAME,
  prompt: NAME,
  mimeType: NAME,
  width: NUMBER,
  height: NUMBER,
  sizeBytes: NUMBER,
  sentAt: NUMBER,
  messageId: ID,
  lookedAt: FLAG,
  document: DOCUMENT,
});
const chatFile = object<ChatFile>()({
  artifactId: ID,
  updates: ID,
  page: ID,
  app: ID,
  name: text(MAX_FILE_NAME_CHARS),
  mimeType: NAME,
  sizeBytes: NUMBER,
  sentAt: NUMBER,
  messageId: ID,
  document: DOCUMENT,
});
const sentAttachment = object<SentAttachment>()({
  fileName: text(MAX_FILE_NAME_CHARS),
  mimeType: NAME,
  sizeBytes: NUMBER,
  fileId: FILE_ID,
});
// Only the engine supplies these links. Each key names a task, as it does in a brief.
const sentLink = object<SentThreadLink>()({
  key: id(MAX_BRIEF_ID_CHARS),
  title: NAME,
  state: ENUM,
});
// Each id with its two quotes, as bounds count JSON characters.
const skillNoteSkill = object<SkillNoteSkill>()({
  name: id(MAX_SKILL_NAME_CHARS + 2),
  action: ENUM,
});
const skillNote = object<SkillNote>()({
  reviewId: id(SKILL_REVIEW_ID_CHARS + 2),
  skills: list(MAX_SKILL_NOTE_SKILLS, skillNoteSkill),
  agentId: id(MAX_SKILL_NOTE_AGENT_CHARS + 2),
  after: NUMBER,
});
const BRIEF_ID = id(MAX_BRIEF_ID_CHARS);
// A proposed brief's days (0 to 6, each once), its time ("HH:MM", quoted) and its zone (quoted).
const PROPOSED_DAYS = list(7, scalar(1));
const PROPOSED_TIME = text(7);
const PROPOSED_ZONE = text(MAX_TIME_ZONE_CHARS + 2);
// The engine cuts each of the four names in its lines about what a bot runs on to 80 characters
// (`nameInLine`): the bot's, a named subscription's on either kind of line, and a model's. It takes
// an effort of at most 100 (`checkSetting`). Bounds count JSON characters, so each has room for its
// two quotes and an escape at every character: what the engine kept whole stays whole here.
const LINE_NAME = text(80 * 2 + 2);
const LINE_EFFORT = text(100 * 2 + 2);
const runsOnSide = object<RunsOnSide>()({
  agent: ENUM,
  subscriptionId: ID,
  subscription: LINE_NAME,
  modelId: NAME,
  model: LINE_NAME,
  effort: LINE_EFFORT,
});
// The engine names two people and each of the 8 kinds once. A person's name is at most a device's,
// with room for its two quotes and an escape at every character; a skill's or a file's is a plain name.
const DEVICE_NAME = text(MAX_DEVICE_NAME_CHARS * 2 + 2);
const changesSaid = {
  people: list(2, DEVICE_NAME),
  others: NUMBER,
  unknown: FLAG,
  device: DEVICE_NAME,
  changes: list(
    8,
    object<BotChangesSaid["changes"][number]>()({
      what: ENUM,
      name: text(MAX_BOT_FILE_GIVEN_NAME + 2),
      count: NUMBER,
      removed: FLAG,
    }),
  ),
  more: NUMBER,
  since: NUMBER,
  at: NUMBER,
};
/** Which run a bot changed something of itself in (`MadeInRun`). */
const madeInRun = { turnId: ID, setup: FLAG };
// The engine cuts a line's name to 100 characters and its path to 200.
const engineLine = union<EngineLine, "kind">("kind")({
  "branched-from": object<Extract<EngineLine, { kind: "branched-from" }>>()({
    kind: ENUM,
    taskId: ID,
    messageId: ID,
    title: NAME,
    state: ENUM,
    earlier: FLAG,
  }),
  "fresh-start": object<Extract<EngineLine, { kind: "fresh-start" }>>()({
    kind: ENUM,
    product: ENUM,
    at: NUMBER,
    goesOn: FLAG,
  }),
  "skill-left": object<Extract<EngineLine, { kind: "skill-left" }>>()({
    kind: ENUM,
    reason: ENUM,
    name: NAME,
    path: NAME,
  }),
  "skills-left": object<Extract<EngineLine, { kind: "skills-left" }>>()({
    kind: ENUM,
    count: NUMBER,
  }),
  "tools-shadowed": object<Extract<EngineLine, { kind: "tools-shadowed" }>>()({
    kind: ENUM,
    agent: ENUM,
  }),
  "folder-tools-off": object<Extract<EngineLine, { kind: "folder-tools-off" }>>()({ kind: ENUM }),
  "google-access": object<Extract<EngineLine, { kind: "google-access" }>>()({
    kind: ENUM,
    botId: ID,
    botSequence: NUMBER,
  }),
  "folder-asks-each": object<Extract<EngineLine, { kind: "folder-asks-each" }>>()({ kind: ENUM }),
  "folder-settings-off": object<Extract<EngineLine, { kind: "folder-settings-off" }>>()({
    kind: ENUM,
    missing: list(4, ENUM),
    skills: ENUM,
  }),
  // The engine cuts what was blocked and the rule to 200 characters each.
  blocked: object<Extract<EngineLine, { kind: "blocked" }>>()({
    kind: ENUM,
    what: NAME,
    rule: NAME,
  }),
  // A made bot's job is cut to 300 characters.
  "bot-made": object<Extract<EngineLine, { kind: "bot-made" }>>()({
    kind: ENUM,
    botId: ID,
    name: NAME,
    makeId: ID,
    job: text(MAX_REPLY_PREVIEW_CHARS),
    jobCut: FLAG,
    copyOf: NAME,
    undone: FLAG,
  }),
  "bot-renamed": object<Extract<EngineLine, { kind: "bot-renamed" }>>()({
    kind: ENUM,
    botId: ID,
    renameId: ID,
    from: NAME,
    to: NAME,
    undone: FLAG,
  }),
  "routine-changed": object<Extract<EngineLine, { kind: "routine-changed" }>>()({
    kind: ENUM,
    checkInId: ID,
    changeId: ID,
    messageId: ID,
    name: NAME,
    change: ENUM,
    until: NUMBER,
    kinds: object<NonNullable<Extract<EngineLine, { kind: "routine-changed" }>["kinds"]>>()({
      from: ENUM,
      to: ENUM,
    }),
    undone: FLAG,
  }),
  "bot-changed": object<Extract<EngineLine, { kind: "bot-changed" }>>()({
    kind: ENUM,
    botId: ID,
    ...changesSaid,
    runs: object<BotChangesSaid>()(changesSaid),
    outside: FLAG,
  }),
  "skill-learned": object<Extract<EngineLine, { kind: "skill-learned" }>>()({
    kind: ENUM,
    ...madeInRun,
    botId: ID,
    changeId: ID,
    name: NAME,
    change: ENUM,
    noUndo: FLAG,
    undone: FLAG,
  }),
  // Its ids are the engine's own (a bot's at most 128 characters, the rest UUIDs), its days at
  // most seven, its time HH:MM, its zone a name the engine knows; its receipt the same.
  "brief-proposed": object<Extract<EngineLine, { kind: "brief-proposed" }>>()({
    kind: ENUM,
    botId: BRIEF_ID,
    proposalId: BRIEF_ID,
    routineId: BRIEF_ID,
    change: BRIEF_ID,
    days: PROPOSED_DAYS,
    time: PROPOSED_TIME,
    timeZone: PROPOSED_ZONE,
    phone: FLAG,
    receipt: object<ProposalReceipt>()({
      did: ENUM,
      days: PROPOSED_DAYS,
      time: PROPOSED_TIME,
      timeZone: PROPOSED_ZONE,
    }),
  }),
  "bot-team-proposed": object<Extract<EngineLine, { kind: "bot-team-proposed" }>>()({
    kind: ENUM,
    botId: BRIEF_ID,
    proposalId: BRIEF_ID,
    teamId: BRIEF_ID,
    revision: NUMBER,
    team: object<ProposedBotTeam>()({
      name: text(BOT_TEAM_NAME_MAX_CHARS * 2 + 2),
      goal: text(BOT_TEAM_GOAL_MAX_CHARS * 2 + 2),
      example: text(BOT_TEAM_GOAL_MAX_CHARS * 2 + 2),
      leadBotId: BRIEF_ID,
      members: list(
        BOT_TEAM_MAX_BOTS,
        object<ProposedBotTeam["members"][number]>()({
          botId: BRIEF_ID,
          name: LINE_NAME,
          role: text(BOT_TEAM_ROLE_MAX_CHARS * 2 + 2),
        }),
      ),
    }),
    receipt: object<BotTeamReceipt>()({
      did: ENUM,
      teamId: BRIEF_ID,
      name: text(BOT_TEAM_NAME_MAX_CHARS * 2 + 2),
    }),
  }),
  "bot-proposed": object<Extract<EngineLine, { kind: "bot-proposed" }>>()({
    kind: ENUM,
    botId: BRIEF_ID,
    proposalId: BRIEF_ID,
    name: LINE_NAME,
    job: text(MAX_NEW_BOT_JOB_CHARS),
    receipt: object<NonNullable<Extract<EngineLine, { kind: "bot-proposed" }>["receipt"]>>()({
      botId: BRIEF_ID,
      name: LINE_NAME,
      createdAt: NUMBER,
    }),
  }),
  "runs-on-changed": object<Extract<EngineLine, { kind: "runs-on-changed" }>>()({
    kind: ENUM,
    botId: ID,
    changeId: ID,
    bot: LINE_NAME,
    from: runsOnSide,
    to: runsOnSide,
    undone: FLAG,
  }),
  "subscription-added": object<Extract<EngineLine, { kind: "subscription-added" }>>()({
    kind: ENUM,
    subscriptionId: ID,
    addId: ID,
    agent: ENUM,
    name: LINE_NAME,
    undone: FLAG,
  }),
  "subscription-checked": object<Extract<EngineLine, { kind: "subscription-checked" }>>()({
    kind: ENUM,
    check: ENUM,
    agent: ENUM,
    subscription: LINE_NAME,
    models: NUMBER,
  }),
  "mac-view-only": object<Extract<EngineLine, { kind: "mac-view-only" }>>()({
    kind: ENUM,
    ...madeInRun,
    botId: ID,
    changeId: ID,
    undone: FLAG,
  }),
  "asking-turned-off": object<Extract<EngineLine, { kind: "asking-turned-off" }>>()({
    kind: ENUM,
    botId: ID,
    by: ENUM,
    device: LINE_NAME,
  }),
  "bot-moved": object<Extract<EngineLine, { kind: "bot-moved" }>>()({
    kind: ENUM,
    botId: ID,
    from: LINE_NAME,
    permissions: ENUM,
    decides: LINE_NAME,
    rules: FLAG,
    routines: NUMBER,
    notYet: LINE_NAME,
    limited: FLAG,
    others: FLAG,
  }),
  // The engine cuts a job in a line to 300 characters (`LINE_JOB_CHARS`), as a made bot's: room
  // for its quotes and six JSON characters each keeps them whole, whatever they are.
  "bot-setting-changed": object<Extract<EngineLine, { kind: "bot-setting-changed" }>>()({
    kind: ENUM,
    ...madeInRun,
    botId: ID,
    changeId: ID,
    setting: ENUM,
    job: text(300 * 6 + 2),
    jobCut: FLAG,
    undone: FLAG,
  }),
  // Its levels are efforts, as a move's line keeps them.
  "run-setting-changed": object<Extract<EngineLine, { kind: "run-setting-changed" }>>()({
    kind: ENUM,
    ...madeInRun,
    botId: ID,
    changeId: ID,
    setting: ENUM,
    from: LINE_EFFORT,
    to: LINE_EFFORT,
    back: LINE_EFFORT,
    undone: FLAG,
  }),
  "accounts-ended": object<Extract<EngineLine, { kind: "accounts-ended" }>>()({
    kind: ENUM,
    name: LINE_NAME,
    device: LINE_NAME,
    mark: ENUM,
    works: ENUM,
    answered: FLAG,
  }),
  "run-stopped": object<Extract<EngineLine, { kind: "run-stopped" }>>()({
    kind: ENUM,
    turnId: ID,
    name: LINE_NAME,
    owner: FLAG,
    you: FLAG,
  }),
});
const briefSource = union<BriefSource, "kind">("kind")({
  task: object<Extract<BriefSource, { kind: "task" }>>()({
    kind: ENUM,
    taskId: BRIEF_ID,
    botId: BRIEF_ID,
  }),
  message: object<Extract<BriefSource, { kind: "message" }>>()({
    kind: ENUM,
    messageId: BRIEF_ID,
    taskId: BRIEF_ID,
    botId: BRIEF_ID,
  }),
  request: object<Extract<BriefSource, { kind: "request" }>>()({
    kind: ENUM,
    turnId: BRIEF_ID,
    requestId: ID,
    taskId: BRIEF_ID,
    botId: BRIEF_ID,
  }),
  file: object<Extract<BriefSource, { kind: "file" }>>()({
    kind: ENUM,
    fileId: BRIEF_ID,
    taskId: BRIEF_ID,
    botId: BRIEF_ID,
  }),
  routine: object<Extract<BriefSource, { kind: "routine" }>>()({
    kind: ENUM,
    routineId: BRIEF_ID,
    botId: BRIEF_ID,
    at: NUMBER,
  }),
  unknown: object<Extract<BriefSource, { kind: "unknown" }>>()({ kind: ENUM }),
});
const briefRow = object<BriefRow>()({
  text: text(2 * MAX_BRIEF_ROW_CHARS + 2),
  sources: list(MAX_BRIEF_ROW_SOURCES, briefSource),
  answers: list(
    MAX_BRIEF_ROW_ANSWERS,
    object<BriefAnswer>()({ turnId: BRIEF_ID, requestId: ID, taskId: BRIEF_ID }),
  ),
});
const briefRows = list(MAX_BRIEF_SECTION_ROWS, briefRow, { pool: "briefRows" });
const briefCount = object<BriefCount>()({ handed: NUMBER, total: NUMBER });
const routineBrief = object<RoutineBrief>()({
  routineId: BRIEF_ID,
  title: text(2 * MAX_BRIEF_TITLE_CHARS + 2),
  needsYou: briefRows,
  today: briefRows,
  overnight: briefRows,
  read: object<BriefSummary>()({
    since: NUMBER,
    bots: NUMBER,
    overnight: briefCount,
    questions: briefCount,
    approvals: briefCount,
    failed: briefCount,
    routines: briefCount,
  }),
});

// Its ids are the engine's own, as a proposed brief's are.
const teamStopped = list(
  MAX_TEAM_STOPPED,
  object<TeamStopped>()({ botId: BRIEF_ID, taskKey: BRIEF_ID, runId: BRIEF_ID, was: ENUM }),
  { pool: "stopRows" },
);
const briefFields = flagged<Pick<TranscriptItem, "routineBrief" | "teamStopped" | "cut">>()({
  routineBrief,
  teamStopped,
});

/** The engine client builds its own history. Share the page's row limits across its briefs and
 * Stops without changing the reply text or writing cuts back into the cached message items. */
export function boundHistoryBriefs(items: TranscriptItem[]): TranscriptItem[] {
  if (!items.some((item) => item.routineBrief || item.teamStopped)) return items;
  const fields = items.map(({ routineBrief, teamStopped, cut }) => ({
    ...{ routineBrief, teamStopped, cut },
  }));
  const page = list(items.length, briefFields, {
    pools: { briefRows: MAX_HISTORY_BRIEF_ROWS, stopRows: MAX_HISTORY_STOP_ROWS },
  });
  const kept = enforce(page, fields);
  if (kept === fields) return items;
  return items.map((item, i) => (kept[i] === fields[i] ? item : { ...item, ...kept[i] }));
}

// Every item of a page can hold a routine's line or a lowered limit, so each keeps to what the engine
// writes: a routine, a run, a subscription and a change have a UUID, or a short name of the engine's.
const routineMade = object<RoutineMade>()({
  routineId: BRIEF_ID,
  runId: BRIEF_ID,
  name: text(MAX_TASK_LINE_CHARS),
  // A time is an ISO date, and the engine's schedules have no name of their own.
  schedule: object<RoutineSchedule>()({
    kind: ENUM,
    expr: text(MAX_ROUTINE_MADE_CRON_CHARS),
    tz: PROPOSED_ZONE,
    everyMs: NUMBER,
    anchorMs: NUMBER,
    staggerMs: NUMBER,
    at: text(32),
    name: text(4),
  }),
  text: text(MAX_ROUTINE_MADE_TEXT_CHARS),
  textCut: FLAG,
  newTask: FLAG,
  firstRunAt: NUMBER,
});

/**
 * A scheduled routine as its chat's line keeps it: its instructions cut to their bound, which
 * `textCut` says. Null when anything else of it is longer than the line keeps: a cut id would open
 * nothing and a cut schedule would be another one, so that line stays the engine's own words.
 */
export function boundRoutineMade(made: RoutineMade): RoutineMade | null {
  const facts = { ...made, text: "" };
  if (enforce(routineMade, facts) !== facts) return null;
  const kept = cutText(made.text, MAX_ROUTINE_MADE_TEXT_CHARS);
  return kept === made.text ? made : { ...made, text: kept, textCut: true };
}

const missedRun = object<MissedRun>()({
  kind: ENUM,
  routineId: BRIEF_ID,
  name: text(MAX_TASK_LINE_CHARS),
  dueAt: NUMBER,
  timeZone: NAME,
  wallAt: NUMBER,
  sinceWallAt: NUMBER,
  days: NUMBER,
  why: ENUM,
  plan: object<NonNullable<MissedRun["plan"]>>()({ id: BRIEF_ID, name: NAME, until: NUMBER }),
});
const limitLowered = object<LimitLowered>()({
  kind: ENUM,
  ...madeInRun,
  botId: ID,
  changeId: BRIEF_ID,
  from: NUMBER,
  to: NUMBER,
  undone: FLAG,
});
const item = flagged<TranscriptItem>()({
  id: ID,
  role: ENUM,
  timestamp: NUMBER,
  wentAt: NUMBER,
  blocks: list(MAX_BLOCKS_PER_ITEM, block, { pool: "blocks" }),
  model: NAME,
  pictures: list(MAX_PICTURES_PER_ITEM, picture, { pool: "pictures" }),
  files: list(MAX_FILES_PER_ITEM, chatFile, { pool: "files" }),
  handedOrdinal: NUMBER,
  attachments: list(MAX_ATTACHMENTS_PER_ITEM, sentAttachment, { pool: "attachments" }),
  links: list(MAX_SENT_LINKS_PER_ITEM, sentLink),
  app: APP_ID,
  quotes: list(MAX_QUOTES, replyQuote, { pool: "quotes" }),
  truncated: FLAG,
  messageId: ID,
  replyTo: object<ReplyReference>()({
    id: ID,
    text: text(MAX_REPLY_PREVIEW_CHARS),
    sender: NAME,
  }),
  idempotencyKey: ID,
  owner: FLAG,
  runless: FLAG,
  runId: ID,
  skillNote,
  brief: FLAG,
  reportRunId: ID,
  updateRunId: ID,
  updateNoticeAfter: NUMBER,
  updateNoticeWrittenAt: NUMBER,
  steered: FLAG,
  steerWaiting: FLAG,
  beforeFirstCall: FLAG,
  intoRun: ID,
  gatewayEvent: FLAG,
  sessionNotice: FLAG,
  sessionNoticeAfter: NUMBER,
  sender: ENUM,
  routineId: ID,
  via: ENUM,
  from: person,
  writerUnknown: FLAG,
  broughtOver: FLAG,
  notAtReset: FLAG,
  cantChange: FLAG,
  directInstruction: FLAG,
  engineLine,
  missedRun,
  routineMade,
  runsUsed: NUMBER,
  limitLowered,
  teamStopped,
  unfinishedIn: BRIEF_ID,
  settingChange: object<NonNullable<TranscriptItem["settingChange"]>>()({
    changeId: ID,
    rulesBotId: ID,
    setting: ENUM,
    installAgent: ENUM,
    undone: FLAG,
    replaced: FLAG,
    yours: FLAG,
  }),
  followsCall: ID,
  answers: object<AnsweredQuestion>()({ id: ID, question: text(MAX_QUESTION_CHARS), replyId: ID }),
  callId: ID,
  heardUpTo: NUMBER,
  progress: FLAG,
  answerToSave: FLAG,
  branchable: FLAG,
  routineBrief,
  // Its ids are the engine's own, as a proposed brief's are.
  handedTo: object<HandedTo>()({
    botId: BRIEF_ID,
    taskKey: BRIEF_ID,
    state: ENUM,
    end: ENUM,
    answer: object<NonNullable<HandedTo["answer"]>>()({
      messageId: BRIEF_ID,
      at: NUMBER,
      theirId: BRIEF_ID,
    }),
  }),
});
const call = object<TaskCall>()({
  id: ID,
  startedAt: NUMBER,
  endedAt: NUMBER,
  ended: ENUM,
  incomplete: FLAG,
  subject: NAME,
  speech: ENUM,
  voice: NAME,
  pace: NUMBER,
  feedback: ENUM,
  yours: FLAG,
});
const reaction = object<MessageReaction>()({
  emoji: id(MAX_EMOJI_CHARS),
  count: NUMBER,
  mine: FLAG,
  others: list(MAX_REACTION_NAMES, person),
});
const interSession = flagged<InterSessionMessage>()({
  itemId: ID,
  text: text(MAX_INTER_SESSION_CHARS),
  sourceSessionKey: ID,
  sourceTool: NAME,
  senderLabel: NAME,
  senderAgentId: NAME,
  timestamp: NUMBER,
  runId: ID,
  files: list(MAX_BOT_MESSAGE_FILES, messageFile, { pool: "messageFiles" }),
  t3Code: FLAG,
});
const linkedRun = object<LinkedRun>()({
  id: ID,
  sessionKey: ID,
  state: ENUM,
  outcomeKnown: FLAG,
  hasAnswer: FLAG,
  startedAt: NUMBER,
  endedAt: NUMBER,
});
const caughtUp = object<CaughtUp>()({ reason: ENUM, at: NUMBER });
/** A task's list row, as a read of its history is checked against it: its time and preview. */
const listedRow = { updatedAt: NUMBER, preview: text(MAX_TASK_LINE_CHARS) };
export const TRANSCRIPT: Bound = flagged<Transcript>()({
  runs: list(MAX_RUN_LIST, RUN, {
    pools: {
      steps: MAX_STEPS_PER_TASK,
      filesRead: MAX_TASK_FILES_READ,
      messageFiles: MAX_BOT_MESSAGE_FILES_PER_TASK,
    },
  }),
  outbox: list(MAX_OUTBOX, OUTGOING),
  questions: list(MAX_PENDING_QUESTIONS_PER_TASK + MAX_SETTLED_QUESTION_COUNT, QUESTION),
  approvals: list(MAX_PENDING_APPROVAL_COUNT + MAX_SETTLED_APPROVAL_COUNT, APPROVAL),
  running: object<NonNullable<Transcript["running"]>>()({
    ...{ runId: ID, subscription: ID, worksOn: ID, fast: FLAG },
  }),
  approvalAccess: ENUM,
  approvalSources: map(3, 16, ENUM),
  steerAliases: map(MAX_STEER_ALIAS_COUNT, MAX_ID_CHARS, ID),
  queueAliases: map(MAX_QUEUE_ALIAS_COUNT, MAX_ID_CHARS, ID),
  caughtUp,
  questionsOmitted: NUMBER,
  runsOmitted: NUMBER,
  sessionId: ID,
  sessionKey: ID,
  status: ENUM,
  items: list(MAX_HISTORY_ITEMS, item, {
    pools: {
      blocks: MAX_HISTORY_BLOCKS,
      pictures: MAX_HISTORY_PICTURES,
      files: MAX_HISTORY_FILES,
      attachments: MAX_HISTORY_ATTACHMENTS,
      quotes: MAX_HISTORY_QUOTES,
      briefRows: MAX_HISTORY_BRIEF_ROWS,
      stopRows: MAX_HISTORY_STOP_ROWS,
    },
  }),
  error: text(MAX_MESSAGE_LINE_CHARS),
  hasMore: FLAG,
  startsInRun: FLAG,
  earlierLimit: FLAG,
  readsBack: FLAG,
  gapBefore: ID,
  listedAs: object<ListedRow>()(listedRow),
  live: object<NonNullable<Transcript["live"]>>()({ runId: ID, text: text(MAX_RUN_TEXT_CHARS) }),
  linkedRuns: map(MAX_LINKED_RUNS, MAX_ID_CHARS, linkedRun),
  interSession: list(MAX_INTER_SESSION, interSession, {
    pools: { messageFiles: MAX_BOT_MESSAGE_FILES_PER_TASK },
  }),
  mcpTools: map(
    MAX_MCP_TOOLS,
    MAX_TOOL_NAME_CHARS,
    object<McpToolIdentity>()({ server: NAME, tool: NAME }),
  ),
  // Names and a root are ids: a cut one would name another tool or folder.
  builtinTools: list(MAX_BUILTIN_TOOLS, id(MAX_TOOL_NAME_CHARS)),
  workspaceRoot: id(MAX_STEP_PATH_CHARS),
  runsOn: NAME,
  startTasks: object<StartTasks>()({ can: FLAG, reason: text(MAX_START_TASKS_REASON_CHARS) }),
  reactions: map(MAX_REACTED_MESSAGES, MAX_ID_CHARS, list(MAX_REACTIONS_PER_MESSAGE, reaction)),
  loadedAt: NUMBER,
  calls: list(MAX_TASK_CALLS, call),
  behind: FLAG,
});

const pairing = object<PairingRequest>()({
  requestId: ID,
  deviceId: ID,
  message: text(MAX_MESSAGE_LINE_CHARS),
  approveCommand: text(MAX_MESSAGE_LINE_CHARS),
  approveNote: text(MAX_MESSAGE_LINE_CHARS),
  requestedScopes: list(MAX_SCOPES, NAME),
  code: ENUM,
});
const connectionError = object<ConnectionError>()({
  code: NAME,
  message: text(MAX_MESSAGE_LINE_CHARS),
  hint: text(MAX_MESSAGE_LINE_CHARS),
  protocol: object<NonNullable<ConnectionError["protocol"]>>()({ gateway: NUMBER, client: NUMBER }),
  removed: FLAG,
});
const joinWait = object<JoinWait>()({
  expiresAt: NUMBER,
  command: text(MAX_JOIN_COMMAND_CHARS),
  ended: ENUM,
  way: ENUM,
});
const connection = object<ConnectionState>()({
  status: ENUM,
  gatewayUrl: text(MAX_GATEWAY_URL_CHARS),
  gatewayId: ID,
  gatewayName: NAME,
  serverVersion: NAME,
  openclawUpdate: object<OpenClawUpdate>()({ current: NAME, latest: NAME, channel: NAME }),
  protocol: NUMBER,
  scopes: list(MAX_SCOPES, NAME),
  gatewayRequestedScopes: list(MAX_SCOPES, NAME),
  canOperate: FLAG,
  replyQuotes: FLAG,
  quoteTags: FLAG,
  savedAnswers: NUMBER,
  profileRev: NUMBER,
  signInAttempts: FLAG,
  pushKinds: FLAG,
  pushOffUntil: FLAG,
  pushBotCode: FLAG,
  pushWidgets: FLAG,
  pushActivities: FLAG,
  apps: FLAG,
  appsStay: FLAG,
  putsBack: FLAG,
  widgets: FLAG,
  pageEdits: FLAG,
  engineStartId: ID,
  botTeams: FLAG,
  botTeamProposals: FLAG,
  botTeamOpen: FLAG,
  botTeamPause: FLAG,
  routineRestore: FLAG,
  sendsAtReset: FLAG,
  sendsRunAgain: FLAG,
  routineGuards: FLAG,
  routineFiles: FLAG,
  teamRoutines: FLAG,
  routineSkip: FLAG,
  checksBots: FLAG,
  macComputer: FLAG,
  macAccessOnly: FLAG,
  macTaskAccess: FLAG,
  virtualScreen: FLAG,
  googleAccounts: FLAG,
  wordsRemoved: NUMBER,
  phoneCodes: FLAG,
  calls: FLAG,
  briefs: FLAG,
  briefRoutines: FLAG,
  proposalReceipts: FLAG,
  google: object<GoogleOffer>()({ groups: list(2, ENUM), disconnect: FLAG }),
  unknownAccounts: FLAG,
  pageRevisions: FLAG,
  botEdits: FLAG,
  importFileTarget: FLAG,
  givenNames: FLAG,
  askFirst: json(2_048),
  queueSends: FLAG,
  sendsAsRun: FLAG,
  copySource: FLAG,
  retryTargets: FLAG,
  skillSamples: FLAG,
  waitsAsSent: FLAG,
  handTo: FLAG,
  branchTask: FLAG,
  library: FLAG,
  libraryOwn: FLAG,
  canAnswer: FLAG,
  canApprove: FLAG,
  canManage: FLAG,
  deviceId: ID,
  pairingId: ID,
  pairing,
  error: connectionError,
  retryAt: NUMBER,
  connectedAt: NUMBER,
  hello: NUMBER,
  marksTold: NUMBER,
  clientId: ID,
  restart: ENUM,
  target: NUMBER,
  paired: FLAG,
  engine: FLAG,
  bundledEngine: FLAG,
  diskFull: FLAG,
  computer: NAME,
  otherComputer: object<OtherComputer>()({
    name: NAME,
    host: text(MAX_GATEWAY_URL_CHARS),
    current: FLAG,
    here: NAME,
    lan: FLAG,
  }),
  machine: object<MachineState>()({
    kept: object<KeptMachineState>()({
      name: NAME,
      current: FLAG,
      revoked: FLAG,
      removal: json(MAX_MACHINE_RESULTS_CHARS),
    }),
    list: list(
      MAX_KEPT_MACHINES,
      object<KeptMachineEntry>()({
        id: ID,
        target: SSH_NAME,
        name: NAME,
        current: FLAG,
        revoked: FLAG,
        removal: json(MAX_MACHINE_RESULTS_CHARS),
        trying: FLAG,
        failed: json(MAX_MACHINE_RESULTS_CHARS),
        unfinished: FLAG,
        check: object<MachineCheck>()({
          state: ENUM,
          name: NAME,
          key: NUMBER,
          id: ID,
          target: SSH_NAME,
        }),
      }),
    ),
    run: object<MachineRun>()({
      name: SSH_NAME,
      step: ENUM,
      status: ENUM,
      results: json(MAX_MACHINE_RESULTS_CHARS),
      opened: FLAG,
      again: FLAG,
      by: ID,
    }),
    check: object<MachineCheck>()({
      state: ENUM,
      name: NAME,
      key: NUMBER,
      id: ID,
      target: SSH_NAME,
    }),
    setup: object<NonNullable<MachineState["setup"]>>()({ by: ID, removal: FLAG, join: joinWait }),
  }),
  sendLimits: object<SendLimits>()({
    imageBytes: NUMBER,
    fileBytes: NUMBER,
    payloadBytes: NUMBER,
    files: NUMBER,
  }),
  lan: object<LanState>()({ on: FLAG, listening: FLAG, reason: ENUM, port: NUMBER }),
  tunnel: object<TunnelState>()({
    looking: FLAG,
    working: FLAG,
    offPending: FLAG,
    available: FLAG,
    reason: ENUM,
    on: FLAG,
    ours: FLAG,
  }),
  ownersDevice: FLAG,
  servicesOnceMarked: list(2, ENUM),
  cantSetTurnLimit: FLAG,
  checksTurnLimit: FLAG,
  cantRunComputer: FLAG,
  ownersAlone: FLAG,
  onlyReads: FLAG,
  needsUnreadMark: FLAG,
  joined: object<PhoneJoined>()({ codeId: ID, deviceId: ID, name: NAME }),
  join: joinWait,
  wait: object<MachineWait>()({
    since: NUMBER,
    failed: NUMBER,
    stopped: FLAG,
    gaveUp: json(MAX_MACHINE_RESULTS_CHARS),
  }),
  saved: object<SavedMark>()({
    at: NUMBER,
    tasks: list(1, ID),
    url: text(MAX_GATEWAY_URL_CHARS),
    engineId: ID,
    covers: list(MAX_BOTS * MAX_LISTED_TASKS, ID),
    place: object<ReadingPlace>()({ item: ID, offset: NUMBER }),
  }),
  backgroundEngine: object<BackgroundEngine>()({
    state: ENUM,
    version: NAME,
    why: ENUM,
    reason: text(MAX_MESSAGE_LINE_CHARS),
    retries: FLAG,
    sharing: FLAG,
    service: FLAG,
    launcher: FLAG,
    back: NAME,
    update: object<BackgroundEngineUpdate>()({
      back: FLAG,
      restarting: FLAG,
      long: FLAG,
      state: ENUM,
      why: ENUM,
      missing: NUMBER,
    }),
    offer: ENUM,
    lists: FLAG,
    app: ENUM,
    join: joinWait,
  }),
});
const discovery = object<DiscoveryState>()({
  status: ENUM,
  error: text(MAX_MESSAGE_LINE_CHARS),
  detail: text(MAX_MESSAGE_LINE_CHARS),
  partial: FLAG,
  tasksRead: object<ReadStamp>()({ gatewayId: ID, target: NUMBER, connectedAt: NUMBER }),
  botsRead: object<ReadStamp>()({ gatewayId: ID, target: NUMBER, connectedAt: NUMBER }),
});
const bot = flagged<Bot>()({
  missingFolder: text(MAX_STEP_PATH_CHARS),
  id: ID,
  name: NAME,
  emoji: NAME,
  avatarUrl: json(MAX_AVATAR_CHARS),
  theme: NAME,
  model: NAME,
  isDefault: FLAG,
  ownerless: FLAG,
  createdAt: NUMBER,
  botSequence: NUMBER,
  renameId: ID,
  permissions: ENUM,
  routinesOn: NUMBER,
  closedTo: json(MAX_CLOSED_TO_CHARS),
  canUseMac: FLAG,
  macLevel: ENUM,
  usesProfile: FLAG,
  commandsRev: NUMBER,
  instructionsRev: NUMBER,
  filesRev: NUMBER,
  rules: json(MAX_BOT_RULES_CHARS),
  // At most 64 names, as its rules.
  askFirst: json(MAX_BOT_RULES_CHARS),
  askStatus: json(MAX_BOT_RULES_CHARS),
  asksWithout: text(MAX_MESSAGE_LINE_CHARS),
  canAsk: json(2_048),
  google: json(2_048),
  allowed: json(MAX_BOT_ALLOWED_CHARS),
  // A time or null for each of the 64 actions the engine keeps at most (`ALLOWED_MAX`).
  allowedAt: json(1_024),
  keptAlways: list(8, ENUM),
  tools: list(MAX_BOT_TOOLS, id(MAX_BOT_TOOL_CHARS + 2)),
  runsADay: NUMBER,
  weekLimit: object<WeekLimit>()({ tokens: NUMBER, pause: FLAG, until: NUMBER, held: FLAG }),
  usedAt: NUMBER,
  // What the engine gives: a subscription's id is a UUID or its agent's kind, and its name has at
  // most 60 characters (`SUBSCRIPTION_NAME_MAX_CHARS`), escaped.
  jobsOn: list(
    MAX_RUNNING_JOBS,
    object<JobsOn>()({
      id: id(64),
      removed: object<NonNullable<JobsOn["removed"]>>()({ agent: ENUM, name: text(60 * 2 + 2) }),
      tasks: list(MAX_RUNNING_JOBS, ID, { pool: "jobs" }),
    }),
    { pool: "jobsOn" },
  ),
  ownModels: object<NonNullable<Bot["ownModels"]>>()({ chats: NUMBER, effort: FLAG }),
  archivedTasks: NUMBER,
  settledMac: list(
    MAX_ARCHIVED_LISTED,
    object<SettledMacTask>()({ key: ID, title: text(MAX_TASK_LINE_CHARS), createdAt: NUMBER }),
  ),
  worksOn: ID,
  needsSubscription: FLAG,
  needsModel: FLAG,
  arriving: FLAG,
  cantChat: FLAG,
  // A sentence with the bot's name in it, up to three times.
  cantChatWhy: text(MAX_MESSAGE_LINE_CHARS),
  cantStartMain: FLAG,
});
const nameLine = object<NameLine>()({
  botId: ID,
  from: NAME,
  to: NAME,
  stamp: object<NameLine["stamp"]>()({ gatewayId: ID, target: NUMBER }),
  run: ID,
  whose: ENUM,
  source: ENUM,
  status: ENUM,
  reason: ENUM,
  after: NAME,
  error: text(MAX_MESSAGE_LINE_CHARS),
});
const newBotLine = object<NewBotLine>()({
  botId: ID,
  run: ID,
  stamp: object<NewBotLine["stamp"]>()({ gatewayId: ID, target: NUMBER }),
  status: ENUM,
  name: NAME,
  job: text(MAX_NEW_BOT_JOB_CHARS),
  made: ID,
  createdAt: NUMBER,
  reason: ENUM,
  error: text(MAX_MESSAGE_LINE_CHARS),
  stays: FLAG,
  filesKept: FLAG,
});
const nameRecordChange = object<NameRecordChange>()({
  bot: ID,
  field: ENUM,
  from: NAME,
  to: NAME,
  at: NUMBER,
  run: ID,
  whose: ENUM,
  source: ENUM,
  file: ID,
  done: NUMBER,
  undone: NUMBER,
  step: ENUM,
});
const updateRun = object<UpdateRunView>()({
  runId: ID,
  gatewayId: ID,
  mine: FLAG,
  from: NAME,
  to: NAME,
  phase: ENUM,
  outcome: ENUM,
  reason: text(MAX_UPDATE_REASON_CHARS),
  note: text(MAX_UPDATE_NOTE_CHARS),
  reported: NAME,
});
const openclawUpdating = object<OpenClawUpdateState>()({
  run: updateRun,
  updated: list(
    MAX_UPDATED_RUNS,
    object<UpdatedRun>()({ gatewayId: ID, runId: ID, to: NAME, at: NUMBER, succeededAt: NUMBER }),
  ),
  checkingKept: FLAG,
  starting: FLAG,
  blocked: object<NonNullable<OpenClawUpdateState["blocked"]>>()({
    reason: text(MAX_UPDATE_REASON_CHARS),
    note: text(MAX_UPDATE_NOTE_CHARS),
  }),
  error: text(MAX_UPDATE_NOTE_CHARS),
  looking: FLAG,
  lookFailed: FLAG,
  held: object<NonNullable<OpenClawUpdateState["held"]>>()({ gatewayId: ID, to: NAME }),
});
/** Waiting devices (`device-approval.ts`). */
const reported = text(MAX_REPORTED_JSON_CHARS);
export const DEVICE_REQUESTS: Bound = object<DeviceRequestsState>()({
  access: ENUM,
  requests: list(
    MAX_DEVICE_REQUESTS,
    object<DeviceRequest>()({
      requestId: ID,
      deviceId: ID,
      publicKey: ID,
      name: reported,
      platform: reported,
      app: reported,
      remoteIp: reported,
      origin: reported,
      originDigest: ID,
      roles: list(8, reported),
      scopes: list(16, reported),
      at: NUMBER,
      repair: FLAG,
      paired: object<DeviceHolding>()({
        name: reported,
        nameReported: FLAG,
        scopes: list(16, reported),
      }),
      blocked: ENUM,
      choices: list(PAIR_CODE_CHOICES, ENUM),
      spent: FLAG,
      deciding: FLAG,
    }),
  ),
  omitted: NUMBER,
  noticed: NUMBER,
  prompt: ID,
  error: text(MAX_MESSAGE_LINE_CHARS),
  listedOn: NUMBER,
  approvals: NUMBER,
});
const askedCall = text(MAX_ASKING_CALL_CHARS);
const askedOf = {
  kind: ENUM,
  computer: ENUM,
  macLevel: ENUM,
  macControl: ENUM,
  macBlocked: ENUM,
};
/**
 * What an approval asks to do carries the one call of its kind, or none (`askingOf` in the engine's
 * client), so a task has room for the longest of them and not for all.
 */
const askedAction = union<TaskAskingAction, "kind">("kind")({
  command: object<Omit<TaskAskingAction, "paths" | "tool" | "server" | "place">>()({
    ...askedOf,
    command: askedCall,
  }),
  file_change: object<Omit<TaskAskingAction, "command" | "tool" | "server" | "place">>()({
    ...askedOf,
    paths: list(4, askedCall),
  }),
  tool: object<Omit<TaskAskingAction, "command" | "paths">>()({
    ...askedOf,
    tool: text(MAX_BOT_TOOL_CHARS),
    server: text(MAX_BOT_TOOL_CHARS),
    place: object<NonNullable<TaskAskingAction["place"]>>()({
      name: askedCall,
      folder: askedCall,
      search: FLAG,
    }),
  }),
  // Access to places: Codex names those it would write in.
  access: object<Omit<TaskAskingAction, "command" | "tool" | "server" | "place">>()({
    ...askedOf,
    paths: list(4, askedCall),
  }),
});
const task = flagged<Task>()({
  key: ID,
  botId: ID,
  sessionId: ID,
  title: text(MAX_TASK_LINE_CHARS),
  preview: text(MAX_TASK_LINE_CHARS),
  missedRun,
  updatedAt: NUMBER,
  lastInteractionAt: NUMBER,
  runStartedAt: NUMBER,
  running: object<NonNullable<Task["running"]>>()({ turnId: ID, startedAt: NUMBER }),
  status: ENUM,
  unread: FLAG,
  isMain: FLAG,
  pinned: FLAG,
  waitingFor: ENUM,
  waitingSince: NUMBER,
  // The engine sends a prompt of at most 240 characters and each part of an action of at most
  // 200, four paths at most; a longer id is told apart by its digest.
  asking: object<TaskAsking>()({
    requestId: id(MAX_ASKING_ID_CHARS),
    kind: ENUM,
    prompt: text(MAX_ASKING_PROMPT_CHARS),
    createdAt: NUMBER,
    action: askedAction,
    ownerOnly: FLAG,
    byOwner: FLAG,
    setting: ENUM,
    live: FLAG,
    endsWithRun: FLAG,
    stopAsking: FLAG,
    inWords: FLAG,
    title: text(MAX_ASKING_CALL_CHARS),
  }),
  // The engine lists at most 16 and leaves the list out past it. Each id is told apart by the same
  // digest as `asking.requestId`.
  openRequests: list(MAX_OPEN_REQUEST_IDS, id(MAX_ASKING_ID_CHARS)),
  liveHiddenQuestion: FLAG,
  liveApproval: FLAG,
  serviceWaits: list(
    MAX_SERVICE_WAITS,
    object<TaskServiceWait>()({
      seq: NUMBER,
      stands: ENUM,
      service: ENUM,
      place: NAME,
      workspace: NAME,
      channel: object<NonNullable<TaskServiceWait["channel"]>>()({
        linkedAt: NUMBER,
        sameName: FLAG,
        server: NAME,
      }),
      at: NUMBER,
    }),
    { pool: "serviceWaits" },
  ),
  unreadMarker: NUMBER,
  readThrough: NUMBER,
  suggestionsAfter: ID,
  replyInProgress: FLAG,
  context: object<TaskContext>()({ used: NUMBER, window: NUMBER, fresh: FLAG }),
  effort: NAME,
  modelOverride: text(MAX_TASK_LINE_CHARS),
  inheritedModel: text(MAX_TASK_LINE_CHARS),
  fast: object<TaskFast>()({ mode: ENUM, from: ENUM, own: ENUM }),
  otherTool: FLAG,
  channel: NAME,
  startedBy: object<TaskStarter>()({ botId: ID, fromKey: ID }),
  startedByBot: ID,
  stillSettingUp: ID,
  filesRev: NUMBER,
  noMessages: FLAG,
  cutOff: FLAG,
  endedAs: ENUM,
  waitsForReset: FLAG,
  notTriedAgain: object<NonNullable<Task["notTriedAgain"]>>()({
    turnId: ID,
    at: NUMBER,
    moved: FLAG,
  }),
  lastRun: object<NonNullable<Task["lastRun"]>>()({ id: ID, status: ENUM, asks: FLAG }),
  waitsFor: ID,
  sendsApart: FLAG,
  // As many as a task's outbox holds. The engine's ids are UUIDs, 38 characters with their quotes.
  waitingApart: list(MAX_OUTBOX, id(38)),
  runningOn: id(MAX_BRIEF_ID_CHARS),
  activityAt: NUMBER,
  askedFromChat: ID,
  teamPreviewBy: object<NonNullable<Task["teamPreviewBy"]>>()({
    botId: ID,
    messageId: ID,
    from: person,
    routine: FLAG,
  }),
  teamHeld: FLAG,
  teamChat: object<TeamChat>()({
    teamId: ID,
    route: ENUM,
    botIds: list(BOT_TEAM_MAX_BOTS, ID),
    atWork: FLAG,
  }),
  routine: object<TaskRoutine>()({
    id: ID,
    name: text(MAX_TASK_LINE_CHARS),
    at: NUMBER,
    deleted: FLAG,
    named: FLAG,
  }),
  routineRun: object<TaskRoutineRun>()({ id: ID, endedAt: NUMBER, failed: FLAG, brief: FLAG }),
  personAtMac: FLAG,
  loadsTools: FLAG,
  checkingApp: FLAG,
  limitIn: NUMBER,
  usesMac: FLAG,
  sawMac: FLAG,
  macNeeds: ENUM,
  macPaused: FLAG,
  macWaits: FLAG,
  mayUseMac: FLAG,
  createdAt: NUMBER,
  cantChange: FLAG,
  cantDelete: FLAG,
  cantWrite: FLAG,
  waitsForOthers: FLAG,
  whose: object<NonNullable<Task["whose"]>>()({ name: NAME, owner: FLAG }),
});
/** The rail's arrangement as the gateway keeps it (`sidebar.ts`). */
const sidebarId = id(MAX_SIDEBAR_ID_CHARS);
const sidebar = object<SidebarState>()({
  status: ENUM,
  prefs: object<SidebarPrefs>()({
    pins: list(MAX_SIDEBAR_BOTS, sidebarId),
    sections: list(
      MAX_SIDEBAR_SECTIONS,
      object<SidebarSection>()({
        // A name of `MAX_SECTION_NAME_CHARS` characters, each escaped at its longest (`\u0000`), never cut.
        name: text(MAX_SECTION_NAME_CHARS * 6 + 2),
        bots: list(MAX_SIDEBAR_BOTS, sidebarId),
      }),
    ),
    hidden: list(MAX_SIDEBAR_BOTS, sidebarId),
    order: list(MAX_SIDEBAR_BOTS, sidebarId),
    rev: NUMBER,
  }),
});
/** Warning budgets, their counts and the providers' limits (`usage.ts`). */
// An id bound counts JSON characters: a plain id of `MAX_BUDGET_ID_CHARS` and its two quotes,
// and a budget's key, `routine:` before such an id.
const usageId = id(MAX_BUDGET_ID_CHARS + 2);
const budgetKey = id("routine:".length + MAX_BUDGET_ID_CHARS + 2);
const zone = text(MAX_TIME_ZONE_CHARS + 2);
// A date, YYYY-MM-DD, quoted.
const date = text(12);
const dateRange = object<DateRange>()({ startDate: date, endDate: date, timeZone: zone });
const budget = object<Budget>()({
  id: budgetKey,
  botId: usageId,
  routineId: usageId,
  // A name of `MAX_ROUTINE_NAME_CHARS` characters, each escaped at its longest (`\u0000`).
  routineName: text(MAX_ROUTINE_NAME_CHARS * 6 + 2),
  period: ENUM,
  tokens: NUMBER,
  timeZone: zone,
  setAt: NUMBER,
});
const budgetCount = object<BudgetCount>()({
  budgetId: budgetKey,
  range: dateRange,
  used: NUMBER,
  asOf: NUMBER,
  counting: FLAG,
  partial: FLAG,
  error: text(MAX_MESSAGE_LINE_CHARS),
});
const limitText = text(MAX_LIMIT_TEXT_CHARS * 6 + 2);
const limitWindow = object<LimitWindow>()({
  label: limitText,
  usedPercent: NUMBER,
  resetAt: NUMBER,
  readAt: NUMBER,
  readAtShared: FLAG,
});
const providerLimit = object<ProviderLimit>()({
  provider: usageId,
  displayName: limitText,
  windows: list(MAX_LIMIT_WINDOWS, limitWindow),
  error: limitText,
  account: ID,
  none: FLAG,
  endedAt: NUMBER,
  notTold: FLAG,
});
export const USAGE: Bound = object<UsageState>()({
  budgetsStatus: ENUM,
  budgets: list(MAX_BUDGETS, budget),
  rev: NUMBER,
  counts: list(MAX_BUDGETS, budgetCount),
  limits: object<ProviderLimits>()({
    status: ENUM,
    updatedAt: NUMBER,
    providers: list(MAX_LIMIT_PROVIDERS, providerLimit),
    refreshing: FLAG,
  }),
});
/** A task creation as kept (`MAX_CREATIONS` of them). */
export const CREATION: Bound = object<TaskCreation>()({
  id: ID,
  botId: ID,
  text: text(MAX_MESSAGE_JSON_CHARS),
  label: text(MAX_TASK_LINE_CHARS),
  status: ENUM,
  createdAt: NUMBER,
  error: text(MAX_ERROR_JSON_CHARS),
  key: ID,
  gatewayBootId: NAME,
  gatewayId: ID,
});
const retentionAlarm = object<ClawtrateState["retention"]>()({
  estimated: NUMBER,
  bound: NUMBER,
  near: FLAG,
});

// Provider accounts (accounts.ts). Nothing here holds a credential or anything typed.
const listedModel = {
  alias: ID,
  provider: ID,
  id: ID,
  name: NAME,
  available: FLAG,
  levels: list(MAX_EFFORT_LEVELS, ENUM),
  defaultLevel: ENUM,
  supportsFast: FLAG,
  today: NAME,
  note: NAME,
  price: ENUM,
  noGoogle: FLAG,
};
// Only an agent's own pick names the model it starts on, and that row's id is `DEFAULT_MODEL`: no
// row holds both a program's long id and `startingModelId`.
const catalogModel = unionElse(
  "id",
  {
    [DEFAULT_MODEL]: object<CatalogModel>()({
      ...listedModel,
      id: id(DEFAULT_MODEL.length + 2),
      // A listed model's id: the engine accepts at most 100 code points (MODEL_TEXT_MAX_CHARS),
      // each at most six JSON characters, plus the two quotes.
      startingModelId: id(6 * 100 + 2),
    }),
  },
  object<Omit<CatalogModel, "startingModelId">>()(listedModel),
);
const account = object<GatewayAccount>()({
  id: ID,
  provider: ID,
  label: NAME,
  type: ENUM,
  status: ENUM,
  expiresAt: NUMBER,
  kind: ENUM,
  made: ENUM,
  keptBy: ID,
  keptStatuses: map(MAX_BOTS, MAX_ID_CHARS, ENUM),
  logoutSupported: FLAG,
  title: NAME,
  detail: NAME,
  plan: ID,
  namesNoPaidPlan: FLAG,
  nameMax: NUMBER,
  startsHere: FLAG,
  homeChanged: FLAG,
  out: object<NonNullable<GatewayAccount["out"]>>()({ until: NUMBER, skips: FLAG }),
  fullUntil: NUMBER,
  ownSignIn: ENUM,
  ownSignedOutBecause: ENUM,
  neverSignedIn: FLAG,
  freeModels: ENUM,
  programNeeds: ENUM,
  asksNotYet: FLAG,
  programUntried: NUMBER,
  launcherRefused: FLAG,
  doesntStart: FLAG,
  ownSigningIn: FLAG,
  ownLastSignIn: ENUM,
  ownLastSignInId: ID,
  ownSigningInId: ID,
  ownSignInSlow: FLAG,
  ownLookedAt: NUMBER,
  subscription: ID,
  models: list(MAX_ACCOUNT_MODELS, catalogModel),
  noGoogle: FLAG,
});
const signInMethod = object<SignInMethod>()({
  id: ID,
  provider: ID,
  providerLabel: NAME,
  label: NAME,
  hint: NAME,
  kind: ENUM,
  flow: ENUM,
  billing: ENUM,
});
const keyProvider = object<KeyProvider>()({ provider: ID, hasKey: FLAG, method: ID });
const pickerCut = object<PickerCut>()({ provider: ID, total: NUMBER });
const modelAllowlist = object<ModelAllowlist>()({
  whole: list(MAX_KEY_PROVIDERS, ID),
  wildcards: FLAG,
  prefixWildcards: FLAG,
});
const storedOrder = object<StoredOrder>()({
  ids: list(MAX_ORDER_IDS, ID),
  stored: FLAG,
  configured: ENUM,
});
const lockEvidence = object<LockEvidence>()({
  status: ENUM,
  checkedAt: NUMBER,
  lastMatchAt: NUMBER,
  lostAt: NUMBER,
  readSeq: NUMBER,
  attemptSeq: NUMBER,
  startedSeq: NUMBER,
  readGateway: ID,
  providerRead: FLAG,
  error: text(MAX_MESSAGE_LINE_CHARS),
});
const binding = object<BotBinding>()({
  botId: ID,
  primary: ID,
  provider: ID,
  model: ID,
  modelChoice: ENUM,
  account: ID,
  mode: ENUM,
  fallbacks: list(MAX_FALLBACKS, ID),
  suffixLost: FLAG,
  accountMissing: FLAG,
  effort: ENUM,
  levels: list(MAX_EFFORT_LEVELS, LINE_EFFORT),
  fast: ENUM,
  order: storedOrder,
  evidence: lockEvidence,
  fallbacksUnwritten: FLAG,
});
const signInStep = object<SignInStep>()({
  id: ID,
  type: ENUM,
  title: NAME,
  message: text(MAX_MESSAGE_LINE_CHARS),
  url: text(MAX_MESSAGE_LINE_CHARS),
  code: NAME,
  expiresInMinutes: NUMBER,
  placeholder: NAME,
  sensitive: FLAG,
});
const lockCheck = object<LockCheck>()({ botId: ID, account: ID, outcome: ENUM });
const signInResult = object<SignInResult>()({
  added: list(MAX_ACCOUNTS, ID),
  landed: ENUM,
  keptBy: ID,
  readFailed: FLAG,
  locks: list(MAX_LOCK_CHECKS, lockCheck),
  modelChange: object<NonNullable<SignInResult["modelChange"]>>()({
    before: id(MAX_PUT_BACK_MODEL_CHARS),
    after: id(MAX_PUT_BACK_MODEL_CHARS),
  }),
  model: ID,
});
const signIn = object<SignInState>()({
  id: ID,
  method: ID,
  provider: ID,
  label: NAME,
  flow: ENUM,
  forBot: ID,
  keptOnly: FLAG,
  stage: ENUM,
  step: signInStep,
  error: text(MAX_MESSAGE_LINE_CHARS),
  cancelling: FLAG,
  saving: FLAG,
  startedAt: NUMBER,
  result: signInResult,
  byKey: FLAG,
  known: list(MAX_ACCOUNTS, ID),
  cancelUnknown: FLAG,
  unsure: FLAG,
  request: ID,
});
const botCreation = object<BotCreationState>()({
  name: NAME,
  job: text(MAX_NEW_BOT_JOB_CHARS),
  status: ENUM,
  slow: FLAG,
  botId: ID,
  error: text(MAX_MESSAGE_LINE_CHARS),
  accountCheck: ENUM,
  accountChecked: ID,
  missing: list(6, ENUM),
  uncertain: FLAG,
  pendingRemoval: ID,
  onPlan: FLAG,
});
const accountWrite = object<AccountWrite>()({
  what: ENUM,
  target: ID,
  status: ENUM,
  error: text(MAX_MESSAGE_LINE_CHARS),
  at: NUMBER,
});
const refusedBotModel = object<RefusedBotModel>()({
  botId: ID,
  provider: ID,
  model: ID,
  why: ENUM,
});
const modelAllowed = object<ModelAllowed>()({
  id: ID,
  gatewayId: ID,
  botId: ID,
  provider: ID,
  model: ID,
  entry: ID,
  scope: ENUM,
  revision: ID,
  status: ENUM,
  error: text(MAX_MESSAGE_LINE_CHARS),
  at: NUMBER,
});
export const ACCOUNTS: Bound = object<AccountsState>()({
  status: ENUM,
  error: text(MAX_MESSAGE_LINE_CHARS),
  readAt: NUMBER,
  readOn: object<ReadStamp>()({ gatewayId: ID, target: NUMBER, connectedAt: NUMBER }),
  labels: FLAG,
  defaultModel: ID,
  mainShared: FLAG,
  accounts: list(MAX_ACCOUNTS, account),
  methods: list(MAX_SIGNIN_METHODS, signInMethod),
  keyProviders: list(MAX_KEY_PROVIDERS, keyProvider),
  models: list(MAX_CATALOG_MODELS, catalogModel),
  modelsStatus: ENUM,
  firstBotModels: list(
    MAX_ACCOUNTS,
    object<{ provider: string; model: string }>()({
      provider: ID,
      model: ID,
    }),
  ),
  modelsCut: list(MAX_KEY_PROVIDERS, pickerCut),
  modelAllowlist,
  bindings: list(MAX_BOTS, binding),
  signIn,
  creation: botCreation,
  write: accountWrite,
  modelsRefused: list(MAX_BOTS, refusedBotModel),
  allowed: modelAllowed,
  found: object<FoundAccounts>()({
    on: object<FoundAccounts["on"]>()({ gatewayId: ID, target: NUMBER, connectedAt: NUMBER }),
    rows: list(
      MAX_FOUND,
      object<FoundAccount>()({ kind: ID, provider: ID, where: ENUM, model: ID, label: NAME }),
    ),
    claudeCode: ID,
  }),
});

// Routines (routines.ts): the list only; runs and their conversations are never kept.
const routineSchedule = object<RoutineSchedule>()({
  kind: ENUM,
  expr: NAME,
  tz: NAME,
  everyMs: NUMBER,
  anchorMs: NUMBER,
  staggerMs: NUMBER,
  at: NAME,
  name: NAME,
});
// As the host's state holds one: with its files' ids, never `files`.
const routine = object<Omit<Routine, "files">>()({
  change: ID,
  id: ID,
  botId: ID,
  name: NAME,
  enabled: FLAG,
  schedule: routineSchedule,
  payload: ENUM,
  text: text(MAX_ENGINE_ROUTINE_TEXT_BYTES),
  textCut: FLAG,
  canRecreate: FLAG,
  target: ENUM,
  sharedSessionKey: ID,
  delivery: ENUM,
  deliveryChannel: NAME,
  nextRunAt: NUMBER,
  skipAt: NUMBER,
  skipAction: ENUM,
  lastRunAt: NUMBER,
  lastEndedAt: NUMBER,
  lastStatus: ENUM,
  lastSkip: ENUM,
  notRun: ENUM,
  lastFailure: ENUM,
  lastDueAt: NUMBER,
  lastError: text(MAX_ROUTINE_RUN_TEXT_CHARS),
  lastTurn: ENUM,
  waitsFor: ID,
  waitsOn: ENUM,
  waitsIn: NAME,
  waitsDue: NUMBER,
  waitsTurn: ID,
  runsToCome: NUMBER,
  waitingSessionKey: ID,
  waitingOnHelper: FLAG,
  madeBy: ENUM,
  pausedReason: ENUM,
  unconfirmedTeam: FLAG,
  importedFrom: ENUM,
  movedHere: FLAG,
  purpose: ENUM,
  reads: list(BRIEF_READS.length, object<BriefRead>()({ kind: ENUM })),
  deliver: object<BriefDelivery>()({ chat: FLAG, phone: FLAG }),
  // Engine UUIDs. The files' names are read with the routine (`RoutineWhole`).
  fileIds: list(MAX_ROUTINE_FILES, id(38)),
  lostFiles: scalar(4),
  cantReword: FLAG,
  whose: object<NonNullable<Routine["whose"]>>()({ name: NAME, owner: FLAG }),
  runningAt: NUMBER,
  deleteAfterRun: FLAG,
  gated: FLAG,
  updatedAt: NUMBER,
});
export const ROUTINES: Bound = object<RoutinesState>()({
  status: ENUM,
  error: text(MAX_MESSAGE_LINE_CHARS),
  schedulerOn: FLAG,
  routines: list(MAX_ROUTINES, routine),
  omitted: NUMBER,
  revision: NUMBER,
  removed: object<NonNullable<RoutinesState["removed"]>>()({
    id: ID,
    ranOnce: FLAG,
    runAt: NUMBER,
  }),
  listedOn: NUMBER,
});

/** Get help (`diagnostics.ts`): one fixed sentence per check, and the gateway's words, cut. */
export const HELP: Bound = object<HelpState>()({
  status: ENUM,
  origin: object<HelpState["origin"]>()({ gatewayId: ID, target: NUMBER }),
  checks: list(
    HELP_CHECK_IDS.length,
    object<HelpCheck>()({
      id: ENUM,
      agent: ENUM,
      version: NAME,
      failureKind: ENUM,
      unexplained: FLAG,
      outcome: ENUM,
      line: text(MAX_HELP_LINE_CHARS),
      reason: text(MAX_HELP_LINE_CHARS),
      source: text(MAX_HELP_LINE_CHARS),
      words: text(MAX_HELP_WORDS_CHARS),
      fix: ENUM,
      account: ID,
      instead: text(MAX_HELP_LINE_CHARS),
      causes: text(MAX_HELP_LINE_CHARS),
    }),
  ),
  repair: ENUM,
  checkedAt: NUMBER,
  subject: object<HelpSubject>()({
    botId: ID,
    run: object<NonNullable<HelpSubject["run"]>>()({ key: ID, runId: ID }),
    routine: ID,
    desktop: ENUM,
  }),
  attempts: list(
    MAX_CONNECT_ATTEMPTS,
    object<ConnectAttempt>()({ at: NUMBER, stage: ENUM, kind: ENUM, code: NAME, close: NUMBER }),
  ),
});

/** Every part of the state but the transcripts, and the transcripts as one map. */
/** The fields of each kind of a type that has several. */
type AnyOf<T> = { [K in T extends unknown ? keyof T : never]: unknown };
/** A computer's name as this app shows it: at its longest, an SSH name. */
const COMPUTER_NAME = text(MAX_SSH_NAME_CHARS + 2);

/** Where a Slack or Discord link answers (`ServiceLinkPlace`). */
const SERVICE_LINK_PLACE = {
  service: ENUM,
  workspaceId: ID,
  workspace: NAME,
  placeId: ID,
  place: NAME,
  direct: FLAG,
  audience: ENUM,
};

export const STATE: Bound = flagged<ClawtrateState>()({
  connection,
  botHomeId: ID,
  // A partial list could hide the focused home. Keep the sidebar collection whole or omit it.
  botHomes: json(8_388_608),
  pendingRemovals: list(
    100,
    object<NonNullable<ClawtrateState["pendingRemovals"]>[number]>()({
      homeId: ID,
      computer: NAME,
    }),
  ),
  newEngine: object<NonNullable<ClawtrateState["newEngine"]>>()({ id: ID, name: NAME }),
  deviceMarked: object<NonNullable<ClawtrateState["deviceMarked"]>>()({
    id: ID,
    name: NAME,
    computer: NAME,
    app: FLAG,
  }),
  markedAlready: object<NonNullable<ClawtrateState["markedAlready"]>>()({
    id: ID,
    computer: NAME,
    count: NUMBER,
  }),
  deviceJoined: object<NonNullable<ClawtrateState["deviceJoined"]>>()({
    id: ID,
    name: NAME,
    computer: NAME,
    by: object<NonNullable<ClawtrateState["deviceJoined"]>["by"]>()({ name: NAME, you: FLAG }),
  }),
  discovery,
  bots: list(MAX_BOTS, bot, { pools: { jobsOn: MAX_RUNNING_JOBS, jobs: MAX_RUNNING_JOBS } }),
  tasksByBot: map(MAX_BOTS, MAX_ID_CHARS, list(MAX_LISTED_TASKS, task, { pool: "tasks" })),
  taskNews: list(MAX_LISTED_TASKS, ID),
  transcripts: map(MAX_TRACKED_TASKS, MAX_ID_CHARS, TRANSCRIPT),
  unroutedApprovals: list(MAX_UNROUTED, APPROVAL),
  unroutedApprovalsOmitted: NUMBER,
  creations: list(MAX_CREATIONS, CREATION),
  accounts: ACCOUNTS,
  routines: ROUTINES,
  retention: retentionAlarm,
  sidebar,
  openQuestions: object<NonNullable<ClawtrateState["openQuestions"]>>()({
    kept: ENUM,
    open: list(MAX_OPEN_QUESTIONS, object<OpenQuestion>()({ key: ID, session: ID, since: NUMBER })),
  }),
  help: HELP,
  computerUseUndo: object<ComputerUseUndo>()({
    taskKey: ID,
    runId: ID,
    previous: FLAG,
    expiresAt: NUMBER,
  }),
  turnLimitMinutes: NUMBER,
  freeModelChoice: ENUM,
  t3Code: FLAG,
  // One row for each agent kind the engine knows, with room for the ones still to come.
  engineAgents: list(
    8,
    object<EngineAgent>()({
      agent: ENUM,
      state: ENUM,
      canAskFirst: FLAG,
      asksNotYet: FLAG,
      canInstall: FLAG,
      canSignIn: FLAG,
      signsInBy: ENUM,
      freeModels: ENUM,
      signInAccounts: list(4, ENUM),
      installCommand: text(512),
      signInCommand: text(512),
      installing: FLAG,
      installStep: ENUM,
      installSize: text(20),
      installSlow: FLAG,
      installUnfinished: FLAG,
      signedOutBecause: ENUM,
      launcherRefused: FLAG,
      doesntStart: FLAG,
      version: text(100),
      programNeeds: ENUM,
      programUntried: NUMBER,
      canUpdate: FLAG,
      updateWaits: FLAG,
      updating: FLAG,
      updateBroke: FLAG,
      updateLosesChats: FLAG,
      updateCommand: text(512),
      homebrewAhead: FLAG,
      updateTo: text(100),
      updateFrom: text(100),
      sameCopy: FLAG,
      signingIn: FLAG,
      signInSlow: FLAG,
      lastSignIn: ENUM,
      lastSignInId: ID,
      signingInId: ID,
      checkFailed: ENUM,
      lookedAt: NUMBER,
    }),
  ),
  // As many as an engine keeps sessions for, each with a row for each agent kind it knows.
  workMachines: list(
    MAX_WORK_MACHINES,
    object<WorkMachine>()({
      id: ID,
      name: NAME,
      connected: FLAG,
      lastSeenAt: NUMBER,
      agents: list(
        8,
        object<NonNullable<WorkMachine["agents"]>[number]>()({
          agent: ENUM,
          state: ENUM,
          tooOldToAsk: list(3, ENUM),
        }),
      ),
      asksNotYet: object<NonNullable<WorkMachine["asksNotYet"]>>()({
        agents: list(8, ENUM),
        limited: FLAG,
      }),
      moveLink: object<NonNullable<WorkMachine["moveLink"]>>()({ id: ID, bots: NUMBER }),
      bringing: FLAG,
      sendsFiles: FLAG,
      canDuplicate: FLAG,
      twoConnected: FLAG,
      models: list(MAX_MACHINE_MODELS, catalogModel, { pool: "machineModels" }),
    }),
    { pools: { machineModels: MAX_MACHINE_MODELS } },
  ),
  botsElsewhere: FLAG,
  cantMakeBots: FLAG,
  runsHeld: FLAG,
  reviewsStarts: FLAG,
  projectFolders: FLAG,
  connections: object<ConnectionsState>()({
    readsAsk: FLAG,
    reviewed: NUMBER,
    accounts: list(
      MAX_GOOGLE_ACCOUNTS,
      object<GoogleAccount>()({
        id: ID,
        // A mailbox address is at most 254 characters.
        address: text(254),
        state: ENUM,
        confirmed: FLAG,
        offered: list(3, ENUM),
        held: list(3, ENUM),
        grantsKnown: FLAG,
        bots: list(
          MAX_BOTS,
          object<GoogleAccount["bots"][number]>()({
            botId: ID,
            allowed: list(3, ENUM),
            renew: list(3, ENUM),
            send: ENUM,
            stored: FLAG,
            paused: FLAG,
          }),
        ),
        revokePending: FLAG,
        readsAsk: FLAG,
        scopeLoss: list(
          3,
          object<NonNullable<GoogleAccount["scopeLoss"]>[number]>()({
            ability: ENUM,
            reason: ENUM,
          }),
        ),
      }),
    ),
  }),
  serviceLinks: object<ServiceLinksState>()({
    reviewed: NUMBER,
    offered: list(2, ENUM),
    reachable: FLAG,
    outdated: FLAG,
    addToServer: text(2_000),
    links: list(
      MAX_SERVICE_LINKS,
      object<ServiceLink>()({
        id: ID,
        ...SERVICE_LINK_PLACE,
        botId: ID,
        by: NAME,
        linkedAt: NUMBER,
        // Room for what a newer engine may offer.
        offers: list(8, ENUM),
        use: ENUM,
        needsUpdate: FLAG,
        read: ENUM,
        readEnded: ENUM,
        trouble: ENUM,
      }),
    ),
    cannotLink: list(
      MAX_BOTS,
      object<ServiceLinksState["cannotLink"][number]>()({ botId: ID, why: ENUM }),
    ),
    linking: union<ServiceLinking, "step">("step")({
      browser: object<Extract<ServiceLinking, { step: "browser" }>>()({
        step: ENUM,
        service: ENUM,
      }),
      command: object<Extract<ServiceLinking, { step: "command" }>>()({
        step: ENUM,
        service: ENUM,
        person: NAME,
      }),
      confirm: object<Extract<ServiceLinking, { step: "confirm" }>>()({
        step: ENUM,
        request: ID,
        ...SERVICE_LINK_PLACE,
        person: NAME,
        chosenAt: NUMBER,
        laterIgnored: FLAG,
        elsewhere: FLAG,
      }),
      linking: object<Extract<ServiceLinking, { step: "linking" }>>()({
        step: ENUM,
        service: ENUM,
        botId: ID,
      }),
      linked: object<Extract<ServiceLinking, { step: "linked" }>>()({
        step: ENUM,
        service: ENUM,
        linkId: ID,
        appId: ID,
      }),
      ended: object<Extract<ServiceLinking, { step: "ended" }>>()({
        step: ENUM,
        service: ENUM,
        why: ENUM,
      }),
    }),
    linkingId: ID,
  }),
  botTeams: list(
    MAX_BOT_TEAMS,
    object<BotTeam>()({
      id: ID,
      // As JSON, where each character may take six, with its quotes: what the engine takes stays whole.
      name: text(BOT_TEAM_NAME_MAX_CHARS * 6 + 2),
      goal: text(BOT_TEAM_GOAL_MAX_CHARS * 6 + 2),
      leadBotId: ID,
      example: text(BOT_TEAM_GOAL_MAX_CHARS * 6 + 2),
      revision: NUMBER,
      route: ENUM,
      chatKey: ID,
      members: list(
        BOT_TEAM_MAX_BOTS,
        object<BotTeamMember>()({
          botId: ID,
          role: text(BOT_TEAM_ROLE_MAX_CHARS * 6 + 2),
          removed: NAME,
          unreachable: ENUM,
          paused: FLAG,
        }),
      ),
    }),
  ),
  removedAppsWithoutBot: FLAG,
  widgets: json(MAX_WIDGETS_CHARS),
  apps: list(
    MAX_APPS,
    object<AppSummary>()({
      id: ID,
      botId: ID,
      name: text(APP_NAME_MAX_CHARS * 6 + 2),
      icon: ENUM,
      tint: ENUM,
      saved: FLAG,
      taskId: ID,
      pinnedAt: NUMBER,
      openedAt: NUMBER,
      version: NUMBER,
      proposed: NUMBER,
      changed: NUMBER,
      updatedAt: NUMBER,
    }),
  ),
  lastEndedImportId: ID,
  engineImport: object<EngineImport>()({
    id: ID,
    product: ENUM,
    bots: object<EngineImport["bots"]>()({ done: NUMBER, total: NUMBER }),
    chats: object<EngineImport["chats"]>()({ done: NUMBER, total: NUMBER }),
    messages: object<EngineImport["messages"]>()({ done: NUMBER }),
  }),
  people: NUMBER,
  hasTeam: FLAG,
  joining: object<Joining>()({
    letIn: FLAG,
    requests: list(
      MAX_JOIN_REQUESTS,
      object<JoinRequest>()({
        id: ID,
        codeId: ID,
        name: NAME,
        askedAt: NUMBER,
        expiresAt: NUMBER,
      }),
    ),
    answered: object<NonNullable<Joining["answered"]>>()({ id: ID, yes: FLAG }),
  }),
  computerAsks: object<ComputerAsks>()({
    ask: object<AnyOf<ComputerAsk>>()({
      id: ID,
      from: COMPUTER_NAME,
      askedAt: NUMBER,
      expiresAt: NUMBER,
      quiet: FLAG,
      chosen: FLAG,
      name: COMPUTER_NAME,
      what: ENUM,
      address: text(302),
      kind: ENUM,
      ownName: COMPUTER_NAME,
      shown: FLAG,
      asker: FLAG,
    }),
    notDone: object<AnyOf<NonNullable<ComputerAsks["notDone"]>>>()({
      id: ID,
      name: COMPUTER_NAME,
      what: ENUM,
      why: ENUM,
      installed: FLAG,
      kind: ENUM,
    }),
  }),
  engineCopied: object<NonNullable<ClawtrateState["engineCopied"]>>()({
    state: ENUM,
    from: ID,
    phones: FLAG,
  }),
  engineWork: object<EngineWork>()({
    joined: FLAG,
    computer: NAME,
    move: object<EngineMove>()({
      id: ID,
      bots: list(
        MOVE_BOTS_MAX,
        object<EngineMove["bots"][number]>()({
          id: ID,
          name: NAME,
          removedThere: FLAG,
          otherJoin: text(MAX_MOVE_REASON_CHARS),
          closedToAll: FLAG,
        }),
      ),
      moved: NUMBER,
      state: ENUM,
      waitsForAllow: FLAG,
      reason: text(MAX_MOVE_REASON_CHARS),
      cantGo: ID,
      unfinished: object<NonNullable<EngineMove["unfinished"]>>()({
        engineId: ID,
        botId: ID,
        createdAt: NUMBER,
      }),
    }),
  }),
  engineUpdate: union<EngineUpdateState, "phase">("phase")({
    checking: object<Extract<EngineUpdateState, { phase: "checking" }>>()({ phase: ENUM }),
    available: object<Extract<EngineUpdateState, { phase: "available" }>>()({
      phase: ENUM,
      current: NAME,
      newest: NAME,
    }),
    current: object<Extract<EngineUpdateState, { phase: "current" }>>()({
      phase: ENUM,
      current: NAME,
      asked: FLAG,
    }),
    waiting: object<Extract<EngineUpdateState, { phase: "waiting" }>>()({ phase: ENUM }),
    updating: object<Extract<EngineUpdateState, { phase: "updating" }>>()({
      phase: ENUM,
      waitsForBots: FLAG,
      stopsBots: FLAG,
    }),
    restarting: object<Extract<EngineUpdateState, { phase: "restarting" }>>()({
      phase: ENUM,
      long: FLAG,
    }),
    updated: object<Extract<EngineUpdateState, { phase: "updated" }>>()({
      phase: ENUM,
      from: NAME,
      to: NAME,
      atNextStart: FLAG,
    }),
    "rolled-back": object<Extract<EngineUpdateState, { phase: "rolled-back" }>>()({
      phase: ENUM,
      version: NAME,
      ssh: ENUM,
    }),
    failed: object<Extract<EngineUpdateState, { phase: "failed" }>>()({
      phase: ENUM,
      reason: ENUM,
      asked: FLAG,
      cutOff: FLAG,
      detail: ENUM,
      missing: NUMBER,
      room: object<UpdateRoom>()({ needed: NUMBER, free: NUMBER }),
      ssh: ENUM,
    }),
  }),
  showChannelChats: FLAG,
  showOtherToolSessions: FLAG,
  showGatewayBot: FLAG,
  usage: USAGE,
  botNames: list(MAX_BOTS, nameLine),
  botRequests: list(MAX_NEW_BOT_LINES, newBotLine),
  botRequestRuns: list(
    MAX_JUDGED_RUNS,
    object<NonNullable<ClawtrateState["botRequestRuns"]>[number]>()({ gatewayId: ID, run: ID }),
  ),
  botNameRecord: object<NonNullable<ClawtrateState["botNameRecord"]>>()({
    stamp: object<NameLine["stamp"]>()({ gatewayId: ID, target: NUMBER }),
    changes: list(MAX_RECORD_CHANGES, nameRecordChange),
  }),
  openclawUpdating,
  quietTails: map(
    MAX_LISTED_TASKS,
    MAX_ID_CHARS,
    object<QuietTail>()({
      ...listedRow,
      gatewayId: text(MAX_ID_CHARS),
      end: object<QuietEnd>()({ readFrom: NUMBER, shown: text(MAX_TASK_LINE_CHARS) }),
    }),
  ),
  deviceRequests: DEVICE_REQUESTS,
});
/** The listed tasks and their waits, shared across bots. */
const STATE_POOLS = { tasks: MAX_LISTED_TASKS, serviceWaits: MAX_LISTED_SERVICE_WAITS };
const STATE_ROOT: Bound = { kind: "list", max: 1, item: STATE, pools: STATE_POOLS };

// Enforcing and the totals ------------------------------------------------------------

/** Bring state written by the client within its bounds. Unchanged parts are not walked again. */
export function enforceState(state: ClawtrateState): ClawtrateState {
  return enforce(STATE_ROOT, [state])[0] as ClawtrateState;
}

/** The most JSON characters one task's transcript can take. */
export const WORST_TASK_CHARS = worstCase(TRANSCRIPT);
/** The most JSON characters the whole state can take: every followed task, the lists and the rest. */
export const WORST_STATE_CHARS = worstCase(STATE_ROOT);
/** The most one viewer's snapshot can take: the state with only that viewer's open tasks. */
export function worstViewerChars(openTasks: number): number {
  return (
    WORST_STATE_CHARS - (MAX_TRACKED_TASKS - openTasks) * (MAX_ID_CHARS + 2 + WORST_TASK_CHARS)
  );
}
