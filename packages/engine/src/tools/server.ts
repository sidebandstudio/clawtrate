// The engine's tools for agents: an MCP endpoint at `/mcp` on the engine's own HTTP server,
// stateless, one MCP server a request. Each agent session gets its own token; only its SHA-256 is
// kept, in memory, with the bot and task it stands for, and every tool acts as that bot in that
// task. The engine server checks `Host` and refuses an `Origin` before a request reaches here.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  deniedWords,
  type AgentCapabilities,
  type BotRules,
  denyingRule,
  denyRule,
  ENGINE_RECEIPT,
  ENGINE_TICKET,
  ENGINE_TICKET_ARGUMENT,
  OWN_TASK_TOOLS,
  proofIn,
  refusalText,
  STARTED_TASK_ADDRESS,
  TOOL_SERVER_NAME,
  type RequestAnswer,
} from "@clawtrate/agents";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type {
  JSONRPCMessage,
  RequestId,
  ServerNotification,
  ServerRequest,
} from "@modelcontextprotocol/sdk/types.js";
import { settingIn } from "../setting-refusal.ts";
import { settingLink } from "./setting-link.ts";
import { ENGINE_VERSION } from "../version.ts";
import type { EngineRecord } from "../record.ts";
import {
  ownerOnly as isOwnerOnly,
  ownersWords,
  ownWords,
  readIn,
  turnAsks,
  wordsCount,
  wordsMayManage,
} from "../turns/speaker.ts";
import type { AskedCall, EngineCall, GrantCalls, ToolGrants } from "../turns/runner.ts";
import { TASK_FILES_FOLDER } from "../turns/files.ts";
import type { CanAsk, FilesRefused, RequestAction, ShellTask } from "../wire/frames.ts";
import type { MacYes, StoredEvent } from "../types.ts";
import { REPORT_ID_PREFIX } from "../worker.ts";
import type { AskingBot } from "../bots/can-ask.ts";
import { BotError } from "../bots/files.ts";
import { turnsOff } from "../bots/stop-asking.ts";
import { sentence } from "../bots/record.ts";
import type { DirectCall } from "../server.ts";
import type { DirectRequest } from "../bots/work.ts";
import type { ComputerHost } from "../computer.ts";
import { computerTool } from "./computer.ts";
import type { GoogleUse } from "../connections/accounts.ts";
import { googleTools, refusedAccess, withAccount, withTimes } from "./google.ts";
import { NOT_MANAGING, RUN_READ_OTHERS } from "../devices/writes.ts";
import { askQuestion } from "./ask-question.ts";
import { APP_SETTINGS_TOOLS } from "./app-settings.ts";
import { listBotTeams, proposeBotTeam } from "./bot-teams.ts";
import { cutResult } from "./limits.ts";
import { asksFirst, askPerson, NotAllowed } from "./asking.ts";
import { hidesPaths } from "./key-review.ts";
import { DECLINE } from "../turns/commands.ts";
import { makeBot } from "./make-bot.ts";
import { forgetTool, MEMORY_TOOLS_ELSEWHERE, rememberTool, replaceMemoryTool } from "./memory.ts";
import { PROFILE_FOLDER } from "../memory/index.ts";
import { guardMark } from "../situation.ts";
import { createFileStore, sweepUnused, taskFileReader, type FileStore } from "./files.ts";
import { MAX_WAITING_CALLS, messageBot } from "./message-bot.ts";
import { previewPage, renderPage } from "./page.ts";
import { proposeBrief } from "./propose-brief.ts";
import { publishBrief } from "./publish-brief.ts";
import { readUsage } from "./read-usage.ts";
import { sendFile } from "./send-file.ts";
import { setBotPicture } from "./set-bot-picture.ts";
import { readTask } from "./read-task.ts";
import { listTasks } from "./list-tasks.ts";
import { messageTask } from "./message-task.ts";
import { checkBot, REPAIRS_OVER, type HelpReach } from "./check-bot.ts";
import { createRunChecks } from "./run-checks.ts";
import { checkFolder, type PersonFolders } from "./check-folder.ts";
import { connectApp } from "./connect-app.ts";
import { offeredServices, type ChatServiceConfig } from "../chat/service-config.ts";
import { installAgent } from "./install-agent.ts";
import { DEVICE_TOOLS, inviteSomeone, listDevices } from "./devices.ts";
import { checkForUpdate, UPDATE_TOOLS, updateClawtrate } from "./update-clawtrate.ts";
import type { AskedUpdates } from "../asked-update.ts";
import type { OwnSkills } from "../bots/own-skills.ts";
import type { PairedDevices } from "../device-changes.ts";
import { renameBot } from "./rename-bot.ts";
import { keepChanges, lookBefore } from "../bots/changes.ts";
import { setAsking, setInstructions, setJob } from "./own-settings.ts";
import { setMacAccess } from "./mac-access.ts";
import { setMacLevel } from "./mac-level.ts";
import { RUN_SETTING_TOOLS } from "./run-settings.ts";
import { ACCESS_TOOLS } from "./access-settings.ts";
import { ASKED_BOT_TOOLS } from "./asked-bots.ts";
import { removeSubscription, SETTING_CHANGE_TOOLS } from "./change-setting.ts";
import { APPS_OFF } from "../apps/on.ts";
import { makeWidget, updateWidget, widgetGuide } from "./widgets.ts";
import { APP_TOOLS } from "./apps.ts";
import { loadingTasks, type LoadingTasks } from "../turns/loading.ts";
import { listRoutines, ROUTINE_TOOLS } from "./routines.ts";
import { scheduleCheckIn } from "./schedule-check-in.ts";
import { startBrief } from "./start-brief.ts";
import { startTask } from "./start-task.ts";
import { createTurnSignIns, signInAgent } from "./sign-in.ts";
import { listComputers } from "./computers.ts";
import { COMPUTERS_TOOLS } from "./remove-computer.ts";
import { removeOwnSkill } from "./remove-skill.ts";
import { setT3Code, T3_CODE_CHANGES, T3_CODE_TOOLS, type T3CodeReach } from "./t3code.ts";
import type { AppRequests } from "../app-settings.ts";
import type { ComputerRequests } from "../computer-requests.ts";
import { addSubscription, setBotModel, setOwnModel, SETTINGS_TOOLS } from "./subscriptions.ts";
import type { OfferedFile } from "../offer.ts";
import { createTurnReads } from "./turn-reads.ts";
import { teamRunRefusal } from "../checkins/team-target.ts";
import { allowedAccounts, asksInWork, closedToUnnamed, heldToItsWork, workTools } from "./work.ts";
import {
  RuledOut,
  SESSION_ENDED,
  ToolRefusal,
  type Tool,
  type ToolContext,
  type ToolPrograms,
  type ToolResult,
} from "./tool.ts";

export const MCP_PATH = "/mcp";
/** What may leave a stored file that nothing holds. */
const SWEPT_AFTER = new Set([
  "task.deleted",
  "bot.purged",
  "turn.cancelled",
  "file.dropped",
  "checkin.purged",
]);
/** A request's body is read up to this many bytes; a longer one is answered 413. */
export const MAX_TOOL_REQUEST_BYTES = 256 * 1024;
/**
 * One agent session has at most this many requests in flight that are at work; past it they are
 * answered 429. A call that waits for a person or another bot can wait for hours, so it doesn't
 * count, and a session has at most `MAX_CALLS_HELD` with those.
 */
export const MAX_CALLS_IN_FLIGHT = 4;
export const MAX_CALLS_HELD = 32;
/** How often a call under way says so to a program that asked for progress. */
export const PROGRESS_MS = 20_000;
/** One agent session holds at most this many tickets, or receipts, not yet taken; the oldest go. */
export const MAX_PROOFS_HELD = 64;

const WIDGET_TOOLS: readonly Tool[] = [widgetGuide, makeWidget, updateWidget];

export const TOOLS: readonly Tool[] = [
  renameBot,
  setBotPicture,
  sendFile,
  previewPage,
  renderPage,
  askQuestion,
  startTask,
  messageBot,
  readTask,
  listTasks,
  messageTask,
  scheduleCheckIn,
  ...ROUTINE_TOOLS,
  ...(APPS_OFF === undefined ? APP_TOOLS : []),
  ...WIDGET_TOOLS,
  makeBot,
  listBotTeams,
  proposeBotTeam,
  startBrief,
  publishBrief,
  proposeBrief,
  rememberTool,
  forgetTool,
  replaceMemoryTool,
  setJob,
  setInstructions,
  setAsking,
  removeOwnSkill,
  ...RUN_SETTING_TOOLS,
  ...ACCESS_TOOLS,
  checkBot,
  readUsage,
  ...SETTINGS_TOOLS,
  installAgent,
  signInAgent,
  ...SETTING_CHANGE_TOOLS,
  ...ASKED_BOT_TOOLS,
  ...DEVICE_TOOLS,
  inviteSomeone,
  ...UPDATE_TOOLS,
  // Offered with or without an app open: the call says what to open or update (#3873).
  ...COMPUTERS_TOOLS,
  ...APP_SETTINGS_TOOLS,
];

/**
 * A session on another machine: only its own model, none of this engine's subscriptions,
 * sign-ins or checks of a bot, no make_bot, copy_bot or delete_bot, whose bots are this engine's own, nothing of the bot
 * teams, whose list names every bot and its job, no remove_skill, which can't reach its folder
 * there (`botFile`), and its own memory without the person's profile. `send_file` only where that
 * machine offers a file (`TOOLS_SENDING`).
 */
const TOOLS_ELSEWHERE: readonly Tool[] = [
  ...TOOLS.filter(
    (tool) =>
      tool !== makeBot &&
      tool !== listBotTeams &&
      tool !== proposeBotTeam &&
      tool !== sendFile &&
      tool !== checkBot &&
      tool !== readUsage &&
      tool !== installAgent &&
      tool !== signInAgent &&
      tool !== inviteSomeone &&
      tool !== removeOwnSkill &&
      !SETTING_CHANGE_TOOLS.includes(tool) &&
      !ASKED_BOT_TOOLS.includes(tool) &&
      !(DEVICE_TOOLS as readonly Tool[]).includes(tool) &&
      !(UPDATE_TOOLS as readonly Tool[]).includes(tool) &&
      !ACCESS_TOOLS.includes(tool) &&
      !(COMPUTERS_TOOLS as readonly Tool[]).includes(tool) &&
      !(APP_SETTINGS_TOOLS as readonly Tool[]).includes(tool) &&
      ![rememberTool, forgetTool, replaceMemoryTool].includes(tool) &&
      !SETTINGS_TOOLS.includes(tool),
  ),
  ...MEMORY_TOOLS_ELSEWHERE,
  setOwnModel,
];

const TOOLS_SENDING: readonly Tool[] = [...TOOLS_ELSEWHERE, sendFile];

const asRules = (tools: Iterable<Tool>): readonly string[] =>
  [...tools].map(({ name }) => `mcp__${TOOL_SERVER_NAME}__${name}`);
/** This server's tools such a session hasn't got, as a bot's rules name them. */
export const NOT_ELSEWHERE: readonly string[] = asRules(
  [...TOOLS, ...T3_CODE_TOOLS].filter(
    // It is there only to say why T3 Code can't be used from there.
    (each) => each !== setT3Code && !TOOLS_ELSEWHERE.some((tool) => tool.name === each.name),
  ),
);
const NOT_SENDING = NOT_ELSEWHERE.filter((name) => !asRules([sendFile]).includes(name));
/** T3 Code's send and start, named the same way. */
export const T3_CHANGES: readonly string[] = asRules(T3_CODE_CHANGES);
/**
 * Whether a session at home is given those two, where T3 Code is reached: `known` when its calls are
 * known by their items, and `deny` the bot's rules.
 */
export const givesT3Changes = (deny: readonly string[], known: boolean): boolean =>
  known && denyingRule(deny, "Bash") === undefined;
/**
 * This server's tools a session of the bot hasn't got here, or `elsewhere`, as its rules name them.
 * `says`: what an agent's adapter here can do. `t3Code`: whether T3 Code can be reached from here.
 * `sends`: the machine it runs on offers the files its bot sends.
 */
export const notGivenTo =
  (says: (agent: string) => Partial<AgentCapabilities> | undefined, t3Code: boolean) =>
  (
    agent: string,
    rules: BotRules | null | undefined,
    elsewhere: boolean,
    sends = false,
  ): readonly string[] => {
    if (elsewhere) return sends ? NOT_SENDING : NOT_ELSEWHERE;
    const can = says(agent);
    const known = can?.engineTickets === true || can?.engineReceipts === true;
    return t3Code && givesT3Changes(rules?.deny ?? [], known) ? [] : T3_CHANGES;
  };

/**
 * The tools that change a bot's settings or routines, or make a bot: refused to a turn with words
 * said with less than `manage` (`wordsMayManage`), and to one that read such words in another chat
 * (`readIn`).
 */
export const MANAGING: ReadonlySet<Tool> = new Set([
  renameBot,
  setBotPicture,
  scheduleCheckIn,
  ...ROUTINE_TOOLS.filter((tool) => tool !== listRoutines),
  makeBot,
  setJob,
  setInstructions,
  setAsking,
  removeOwnSkill,
  setMacAccess,
  setMacLevel,
  ...RUN_SETTING_TOOLS,
  setBotModel,
  setOwnModel,
]);
/**
 * The tools that change what is the original owner's alone to ask for, whose own checks go by the
 * words of the turn: refused to a turn that read anyone else's in another chat too (`readIn`). Those
 * beside them that only read stay out.
 */
export const OWNERS_CHANGES: ReadonlySet<Tool> = new Set<Tool>([
  makeWidget,
  updateWidget,
  setMacAccess,
  setMacLevel,
  ...ACCESS_TOOLS,
  ...ASKED_BOT_TOOLS,
  addSubscription,
  installAgent,
  signInAgent,
  ...SETTING_CHANGE_TOOLS,
  ...UPDATE_TOOLS.filter((tool) => tool !== checkForUpdate),
  ...COMPUTERS_TOOLS.filter((tool) => tool !== listComputers),
  ...DEVICE_TOOLS.filter((tool) => tool !== listDevices),
  ...T3_CODE_CHANGES,
  setT3Code,
]);
/**
 * What repairs something `check_bot` found: refused once a look after one of them still found
 * something wrong, until the person says something (`run-checks.ts`). Each says itself for which
 * bots it changed something, once it did.
 */
const REPAIRS: ReadonlySet<Tool> = new Set([
  setBotModel,
  addSubscription,
  removeSubscription,
  installAgent,
  signInAgent,
  updateClawtrate,
]);
/** The tools that write the bot's own files, each at once: what one changed is its turn's alone. */
const WRITES_OWN_FILES: ReadonlySet<Tool> = new Set([
  setJob,
  setInstructions,
  rememberTool,
  forgetTool,
  replaceMemoryTool,
  ...MEMORY_TOOLS_ELSEWHERE,
]);
/**
 * With a team, or once a message came from Slack or Discord, a call that came while no turn ran has
 * no words to go by.
 */
const NO_TURN = "This task has no turn running, so you can't make this change here.";

export interface ToolEndpointOptions {
  /** Absent while off. A standalone Mac engine without its app gets null. */
  computerHost?: ComputerHost | null;
  /** What a sentence calls the engine's computer now (`computerNames`). */
  computerName?: () => string | undefined;
  /** On a Mac, in the app: the folders macOS asks the person about (`check-folder.ts`). */
  personFolders?: PersonFolders | undefined;
  /** Whether other people can be invited here (`PEOPLE`). */
  people?: boolean;
  /** What a bot can be made to ask about before each use (`bots/can-ask.ts`). */
  canAsk?: () => (bot: AskingBot) => CanAsk;
  /** Present only while Google sign-in is configured: the tools that use a granted account. */
  google?: GoogleUse;
  /** The channel service as the build names it: whether a bot can say that Slack is linked here. */
  chat?: ChatServiceConfig | undefined;
  /** Which bots can be linked there, once the engine serves them. */
  chats?: () => ToolContext["chats"];
  record: EngineRecord;
  /** The agents' programs, for the tools of Settings › Providers; absent where none are looked at. */
  programs?: ToolPrograms;
  /** The owner's apps that carry out a change to their computers, for the Computers tools. */
  computers?: ComputerRequests;
  /** The app a person's message came from, for the settings it keeps on its device. */
  appSettings?: AppRequests;
  /** The devices paired with the engine and its sharing, once the engine server listens. */
  devices?: () => PairedDevices | undefined;
  /** What `check_bot` looks at besides the programs, once the engine server listens. */
  help?: () => HelpReach | undefined;
  /** The engine's own update, for its tools. */
  updates?: AskedUpdates;
  /** The bots' own skills, once the engine's library is open. */
  skills?: () => OwnSkills | undefined;
  /** How T3 Code is reached on this computer, for its tools; absent, they aren't offered (#49). */
  t3Code?: T3CodeReach;
  botsRoot: string;
  /** The engine's own folder: handed-over files are stored under `files` in it. */
  home: string;
  /** The file a call from a machine names there, by the word its home put with it (`remote.ts`). */
  offered?: (word: string) => OfferedFile | undefined;
  takesBotFiles?: ToolContext["takesBotFiles"];
  /** The store in `home`, when the engine shares it; else the endpoint opens it. */
  files?: FileStore;
  clock?: { now(): number };
  /** The engine's log, told why a page's temporary browser failed. */
  log?: (line: string) => void;
}

/** A task that the engine's Mac is held for now, and each change of it. */
interface MacTask {
  task(): string | undefined;
  subscribe(listener: () => void): () => void;
}

/** The task whose bot has the engine's Mac, and what its run was given and waits for. */
interface MacSession extends MacTask {
  seen(): Pick<ShellTask, "sawMac" | "macNeeds" | "macPaused" | "macWaits">;
}

export interface ToolEndpoint extends ToolGrants {
  readonly computer?: Record<string, DirectRequest | DirectCall>;
  /** The task whose bot waits while someone uses the engine's Mac, and each change of it. */
  readonly personAtMac?: MacTask;
  /** Turns checking an app, including calls only identified by their receipt once done. */
  readonly checkingApps?: Pick<LoadingTasks, "has" | "subscribe">;
  /** The task whose bot has the engine's Mac, where its screen can be watched. */
  readonly macSession?: MacSession;
  /** Why the turn can't have the engine's Mac now: another run has it. `named`: with its bot. */
  macInUse?(turnId: string, named: boolean): string | undefined;
  /** Set by the engine server once it listens; until then no session gets a token. */
  listening(url: string | undefined): void;
  /** Answers one request to `/mcp` that passed the server's own checks. */
  handle(request: IncomingMessage, response: ServerResponse): void;
  /** Whether the running turn called the Mac's `computer` tool, whatever that then answered. */
  usedMac(turnId: string): boolean;
  /** The reads of handed-over files, for the engine server: `task.file`. */
  readers(): Record<string, DirectRequest>;
  /** Ends every token and every call. */
  close(): void;
  /** The last error a tool threw; the agent is told only that it failed. */
  readonly lastError: unknown;
}

/** A request in flight. */
interface Call {
  readonly abort: AbortController;
  /** A tool call's own id. */
  id?: RequestId;
  /** The work item its ticket was made for. */
  item?: AskedCall;
  /** It waits for a person or another bot. */
  waits: boolean;
}

interface Grant {
  readonly hash: Buffer;
  readonly botId: string;
  readonly taskId: string;
  /** Each request in flight. */
  readonly calls: Set<Call>;
  started: ({ turnId: string } & ReturnType<ToolContext["startedThisTurn"]>) | undefined;
  /** The tickets made for this session's calls and not yet taken, each with its work item. */
  readonly tickets: Map<string, { turnId: string; itemId: string; within?: string | undefined }>;
  /** With receipts on: each answered call's receipt not yet taken, with what the call was. */
  readonly receipts:
    | Map<
        string,
        {
          turnId: string;
          tool: string;
          title?: string;
          existed?: true;
          refused?: true;
          refusedFiles?: FilesRefused;
          forPerson?: string;
          placed?: (itemId: string) => void;
        }
      >
    | undefined;
  /** Its calls are known by their work items: by a ticket from their start, or a receipt once done. */
  readonly known: boolean;
  /** Told of each call of the engine's tool its handler took with its ticket. */
  readonly onCall: ((call: EngineCall) => void) | undefined;
  /** A request has come with this session's token: its program reached the engine's tools. */
  heard: boolean;
  /** How many calls of the engine's tools it ran for this session. */
  ran: number;
  /** The session runs on a machine bots work on, which can call this endpoint on its own. */
  readonly elsewhere: boolean;
  /** That machine offers the files its bot sends (`offer.ts`). */
  readonly sendsFiles: boolean;
  readonly waiting: GrantCalls["waiting"];
  readonly saving: GrantCalls["saving"];
  /** The engine asks the person about this session's calls itself (`asking.ts`). */
  readonly asks: boolean;
  /** The list its session was opened with, on a machine bots work on (`GrantCalls.askFirst`). */
  readonly askFirst: readonly string[];
  /** Its program was opened to ask before changes (`ToolContext.asksChanges`). */
  readonly asksChanges: boolean | "never";
  /** The session is one for real work from a person's private chat (`work.ts`). */
  readonly work: boolean;
  /** The running turn's `start_task` calls so far. */
  starts: { turnId: string; count: number } | undefined;
}

/**
 * The header a machine's tool call comes with from the home's side of its link (`remote.ts`): the
 * turn it was made in, which must still run for the call to.
 */
export const CALL_TURN_HEADER = "x-clawtrate-turn";
/** Beside it, when that machine's own limit asks before changes: the call then asks here. */
export const CALL_ASKS_HEADER = "x-clawtrate-asks";
/** Beside them, the word for the file the call names there (`ToolEndpointOptions.offered`). */
export const CALL_OFFER_HEADER = "x-clawtrate-offer";
/** An id or a name from an agent's program or a machine is kept at most this long. */
export const NAME_CHARS = 256;
/** Why a machine's tool call didn't run: the turn it was made in no longer runs. */
export const NOT_ITS_TURN = "The turn this call was made in has ended.";

/** Tells a tool its call's work item; what it keeps by that is no part of the call's answer. */
function tell(placed: ((itemId: string) => void) | undefined, itemId: string): void {
  try {
    placed?.(itemId);
  } catch {
    // Kept without it: found by its words while they tell it apart.
  }
}

/** Random words the engine makes for one call, kept until taken; the oldest go past the limit. */
function hold<T>(held: Map<string, T>, value: T): string {
  const proof = randomBytes(24).toString("base64url");
  if (held.size >= MAX_PROOFS_HELD) held.delete(held.keys().next().value!);
  held.set(proof, value);
  return proof;
}

/** What `proof` was made for, once: taken, it is gone. */
function take<T>(held: Map<string, T> | undefined, proof: string | undefined): T | undefined {
  if (held === undefined || proof === undefined) return undefined;
  const value = held.get(proof);
  held.delete(proof);
  return value;
}

/**
 * A call of a tool as the engine's handler reads it: a ticket a program could only put in the
 * call's arguments (`ENGINE_TICKET_ARGUMENT`) goes to its `_meta`, and no tool ever reads it.
 */
export function ticketToMeta(message: JSONRPCMessage): JSONRPCMessage {
  if (!("method" in message) || message.method !== "tools/call") return message;
  const params = message.params as { arguments?: unknown; _meta?: unknown } | undefined;
  const args = params?.arguments;
  if (typeof args !== "object" || args === null || !(ENGINE_TICKET_ARGUMENT in args)) {
    return message;
  }
  const { [ENGINE_TICKET_ARGUMENT]: ticket, ...rest } = args as Record<string, unknown>;
  const meta = typeof params?._meta === "object" && params._meta !== null ? params._meta : {};
  const given = ENGINE_TICKET in meta ? {} : { [ENGINE_TICKET]: ticket };
  return { ...message, params: { ...params, arguments: rest, _meta: { ...meta, ...given } } };
}

/** What a request's body holds: `too-large` past `MAX_TOOL_REQUEST_BYTES`, undefined for no JSON. */
async function bodyOf(request: IncomingMessage): Promise<unknown> {
  const parts: Buffer[] = [];
  let bytes = 0;
  for await (const part of request as AsyncIterable<Buffer>) {
    bytes += part.length;
    if (bytes > MAX_TOOL_REQUEST_BYTES) return "too-large";
    parts.push(part);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString("utf8")) as unknown;
  } catch {
    return undefined;
  }
}

/** The parts of a message this endpoint reads before the MCP server does. */
interface Asked {
  method?: unknown;
  params?: { name?: unknown; requestId?: unknown; _meta?: { progressToken?: unknown } };
}
const messagesIn = (body: unknown): Asked[] =>
  (Array.isArray(body) ? body : [body]).filter(
    (each): each is Asked => typeof each === "object" && each !== null,
  );

/**
 * Says a call is still under way, again and again until the returned function is called, to a
 * program that asked for its progress: such a program starts its own limit again each time.
 */
function saysUnderWay(extra: RequestHandlerExtra<ServerRequest, ServerNotification>): () => void {
  const progressToken = extra._meta?.progressToken;
  if (progressToken === undefined) return () => {};
  let progress = 0;
  const timer = setInterval(() => {
    progress += 1;
    extra
      .sendNotification({
        method: "notifications/progress",
        params: { progressToken, progress },
      })
      .catch(() => {});
  }, PROGRESS_MS);
  timer.unref();
  return () => clearInterval(timer);
}

interface Waiter {
  readonly taskId: string;
  readonly turnId: string;
  resolve(answer: RequestAnswer | undefined): void;
}

const digest = (token: string): Buffer => createHash("sha256").update(token).digest();
const BEARER = /^Bearer ([A-Za-z0-9_-]{16,256})$/;

export function createToolEndpoint(options: ToolEndpointOptions): ToolEndpoint {
  const { record, botsRoot, clock = { now: Date.now } } = options;
  const computer =
    options.computerHost === undefined
      ? undefined
      : computerTool(options.computerHost, options.computerName);
  // Its level is offered where a bot can use the Mac at all.
  const macTools = computer
    ? [computer.tool, ...(options.computerHost ? [setMacAccess, setMacLevel] : [])]
    : [];
  const folderTools = options.personFolders ? [checkFolder(options.personFolders)] : [];
  const google = googleTools(options.google);
  const connects = connectApp({
    google: options.google?.groups ?? [],
    chat: offeredServices(options.chat),
  });
  const files = options.files ?? createFileStore(options.home);
  const sweepFiles = (): void => sweepUnused(record, files);
  /** By the hex of the token's hash: the token itself is never kept. */
  const grants = new Map<string, Grant>();
  /** Tool calls waiting on a person's answer, by turn and request. */
  const waiters = new Map<string, Waiter>();
  /** Runs under way as a card turned their bot's asking off: each asks until it ends (#4144). */
  const stillAsking = new Set<string>();
  /** Runs under way that called the Mac's `computer` tool. */
  const onMac = new Set<string>();
  const checkingApps = loadingTasks();
  const checkingApp = (turnId: string) => {
    // A second call in the same turn waits until the first has closed its browser.
    if (checkingApps.has(turnId)) return null;
    checkingApps.set(turnId, true);
    return () => checkingApps.set(turnId, false);
  };
  /** Runs under way whose question calls ended for their routine's next run (#5349). */
  const gaveWay = new Set<string>();
  /** Calls waiting on another task's turn, across the engine. */
  let waitingOnTasks = 0;
  let url: string | undefined;
  let closed = false;
  let lastError: unknown;

  const end = (grant: Grant): void => {
    grants.delete(grant.hash.toString("hex"));
    for (const call of grant.calls) call.abort.abort(SESSION_ENDED);
    // An ended session's tickets and receipts prove nothing from here.
    grant.tickets.clear();
    grant.receipts?.clear();
  };

  /** The grant a request's bearer token stands for, compared by its hash in constant time. */
  const authenticate = (header: string | undefined): Grant | undefined => {
    const token = BEARER.exec(header ?? "")?.[1];
    if (token === undefined) return undefined;
    const hash = digest(token);
    const grant = grants.get(hash.toString("hex"));
    return grant !== undefined && timingSafeEqual(grant.hash, hash) ? grant : undefined;
  };

  // A turn's end ends what waits on it, and so does a Stop of it: an answer given meanwhile is a
  // message, not one for a call being cut off. A question it asked stays open. The files of a deleted
  // task, a purged bot or routine, a cancelled message and a dropped file go, and those a routine is
  // given no more.
  const unsubscribe = record.subscribe((event) => {
    if (
      SWEPT_AFTER.has(event.kind) ||
      (event.payload.files !== undefined && event.kind === "checkin.changed")
    )
      sweepFiles();
    if (event.kind === "computer.changed" && event.payload.on === false) {
      const { botId, taskId } = event.payload;
      if (taskId === undefined) computer?.revoke(botId);
      else computer?.revokeTask(taskId, record);
    }
    // An Undo that takes the bot's own yes back ends its use of the Mac, as the switch does.
    if (event.kind === "computer.restored" && (event.payload.yes as MacYes).bot === 0)
      computer?.revoke(event.payload.botId);
    if (event.kind === "computer.level.changed")
      computer?.level(event.payload.botId, event.payload.level);
    if (event.kind === "request.skipped") computer?.skip(event.payload.requestId);
    if (event.kind === "task.deleted") computer?.end(event.taskId);
    if (event.kind === "turn.stopping" || event.kind === "turn.ended")
      computer?.end(event.taskId, event.payload.turnId);
    const { turnId, requestId } = event.payload;
    if (event.kind === "request.answered" && turnsOff(event.payload.answer)) {
      record.view((state) => {
        if (!state.request(String(turnId), String(requestId))?.stopAsking) return;
        const botId = state.task(event.taskId ?? "")?.botId ?? "";
        for (const id of state.botActiveTurns(botId))
          if (state.turn(id)?.status === "running") stillAsking.add(id);
      });
    }
    if (event.kind === "checkin.ran" && typeof event.payload.ends === "string") {
      gaveWay.add(event.payload.ends);
      for (const waiter of [...waiters.values()])
        if (waiter.turnId === event.payload.ends) waiter.resolve(undefined);
    }
    // The card closed under the call that waits on it.
    const asksControl = (event.payload.action as RequestAction | undefined)?.macControl;
    if (
      event.kind === "request.closed" ||
      (event.kind === "request.changed" &&
        (event.payload.stopAsking === "changed" ||
          (asksControl && event.payload.status === "dismissed")))
    )
      waiters.get(`${turnId}\n${requestId}`)?.resolve(undefined);
    if (!["turn.stopping", "turn.ended", "task.deleted"].includes(event.kind)) return;
    if (event.kind !== "turn.stopping")
      for (const ids of [stillAsking, onMac, gaveWay])
        for (const id of ids)
          if (record.view((state) => state.turn(id))?.status !== "running") ids.delete(id);
    for (const waiter of [...waiters.values()]) {
      const ended =
        event.kind === "task.deleted"
          ? waiter.taskId === event.taskId
          : waiter.turnId === event.payload.turnId;
      if (ended) waiter.resolve(undefined);
    }
  });

  // What a stopped engine left: files no task holds.
  sweepFiles();

  /** Commits for a tool; for one called in the turn `turnId`, saying so. */
  const commitIn =
    (turnId?: string): ToolContext["commit"] =>
    (kind, payload, id = `${REPORT_ID_PREFIX}tool:${randomUUID()}`) =>
      record.commit({
        id,
        kind,
        payload,
        ...(turnId !== undefined && { turnId }),
        at: clock.now(),
      });
  const commit = commitIn();

  /** Holds a call as one that waits until `work` ends. */
  const waiting = <T>(call: Call, work: Promise<T>): Promise<T> => {
    call.waits = true;
    return work.finally(() => (call.waits = false));
  };

  /** What the turn's calls have started so far, kept until the session's next turn. */
  const startedIn = (grant: Grant, turnId: string) => {
    if (grant.started?.turnId !== turnId) grant.started = { turnId, count: 0 };
    return grant.started;
  };
  const signIns = createTurnSignIns(record);
  const turnReads = createTurnReads(record);
  const checks = createRunChecks(record);
  const ownerOnly = (turnId: string): boolean => record.view((state) => isOwnerOnly(state, turnId));

  const stillAsks = (turnId: string | undefined): boolean =>
    turnId !== undefined && stillAsking.has(turnId);

  const contextFor = (
    grant: Grant,
    call: Call,
    signal: AbortSignal = call.abort.signal,
  ): ToolContext => ({
    botId: grant.botId,
    taskId: grant.taskId,
    record,
    ...(options.programs === undefined ? {} : { programs: options.programs }),
    ...(options.computers === undefined ? {} : { computers: options.computers }),
    ...(options.appSettings === undefined ? {} : { appSettings: options.appSettings }),
    ...(options.devices === undefined ? {} : { devices: options.devices() }),
    ...(options.updates === undefined ? {} : { updates: options.updates }),
    ...(options.help === undefined ? {} : { help: options.help }),
    ...(options.chats === undefined ? {} : { chats: options.chats() }),
    checks,
    now: () => clock.now(),
    ...(options.log === undefined ? {} : { log: options.log }),
    ...(options.skills === undefined ? {} : { skills: options.skills() }),
    botsRoot,
    ...(grant.elsewhere && { elsewhere: true }),
    ...(options.takesBotFiles && { takesBotFiles: options.takesBotFiles }),
    ...(grant.work && { work: true }),
    asksChanges: grant.asksChanges,
    profile: join(options.home, PROFILE_FOLDER),
    files,
    taskFiles: join(options.home, TASK_FILES_FOLDER, grant.taskId),
    ...(!grant.asks && !grant.elsewhere && { ownAsk: true }),
    ...(grant.saving && { saving: grant.saving }),
    sweepFiles,
    signal,
    commit,
    refusal: (kind, payload) => {
      const why = record.refusalOf({
        id: `${REPORT_ID_PREFIX}tool:${randomUUID()}`,
        kind,
        payload,
        at: clock.now(),
      });
      if (!why) return undefined;
      const setting = settingIn(why.refusedDetail);
      if (setting) throw new ToolRefusal(why.refused, { setting });
      return why.refused;
    },
    waitsFor: (work) => waiting(call, work),
    nextEvent: (match) =>
      waiting(
        call,
        new Promise<StoredEvent | undefined>((resolve) => {
          const done = (event: StoredEvent | undefined) => {
            stop();
            signal.removeEventListener("abort", aborted);
            resolve(event);
          };
          const aborted = () => done(undefined);
          const stop = record.subscribe((event) => {
            if (match(event)) done(event);
          });
          if (signal.aborted) return aborted();
          signal.addEventListener("abort", aborted);
        }),
      ),
    awaitAnswer: (turnId, requestId, open, until = signal) =>
      waiting(
        call,
        new Promise<RequestAnswer | undefined>((resolve) => {
          const key = `${turnId}\n${requestId}`;
          const done = (answer: RequestAnswer | undefined) => {
            waiters.delete(key);
            grant.waiting?.(turnId, requestId, false);
            until.removeEventListener("abort", aborted);
            resolve(answer);
          };
          const aborted = () => done(undefined);
          if (until.aborted) return aborted();
          // Waiting before it opens, so an answer can never come before anyone waits.
          waiters.set(key, { taskId: grant.taskId, turnId, resolve: done });
          grant.waiting?.(turnId, requestId, true, call.item);
          until.addEventListener("abort", aborted);
          try {
            if (!open()) done(undefined);
          } catch (error) {
            done(undefined);
            throw error;
          }
        }),
      ),
    holdWait() {
      if (waitingOnTasks >= MAX_WAITING_CALLS) return undefined;
      waitingOnTasks += 1;
      let held = true;
      return () => {
        if (held) waitingOnTasks -= 1;
        held = false;
      };
    },
    startedThisTurn: (turnId) => startedIn(grant, turnId),
    signInsOf: signIns.of,
    ownerOnly,
    ownersWords: (turnId) => record.view((state) => ownersWords(state, turnId)),
    ownWords: (turnId) => record.view((state) => ownWords(state, turnId)),
    ...(options.computerName && { computerName: options.computerName }),
    ...(options.people && { people: true }),
    ...(options.canAsk && { canAsk: options.canAsk }),
    ...(options.t3Code && { t3Code: options.t3Code }),
    stillAsks,
    gaveWay: (turnId) => gaveWay.has(turnId),
    ...(computer && { endMacUse: () => computer.endOnce(grant.botId) }),
    turnReads,
  });

  /**
   * The tools a session is given: all this server registers for it. T3 Code's only at home, but for
   * its switch, which says elsewhere why the bot can't use it. A
   * send or a start only to a bot whose rules let it run commands, as they are now, in a session
   * whose calls are known by their items: the chat shows each on its call. Real work from a private
   * chat has a list of its own, without them.
   */
  const offered = ({
    botId,
    elsewhere,
    sendsFiles,
    work,
    known,
  }: Pick<Grant, "botId" | "elsewhere" | "sendsFiles" | "work" | "known">): readonly Tool[] => {
    if (work) return workTools(google);
    const tools = elsewhere
      ? [
          ...(sendsFiles ? TOOLS_SENDING : TOOLS_ELSEWHERE),
          connects,
          ...(options.t3Code === undefined ? [] : [setT3Code]),
        ]
      : [
          ...TOOLS,
          connects,
          ...macTools,
          ...folderTools,
          ...google,
          ...(options.t3Code === undefined ? [] : t3CodeTools(botId, known)),
        ];
    return options
      .devices?.()
      ?.list()
      .some((phone) => phone.widgets)
      ? tools
      : tools.filter((tool) => !WIDGET_TOOLS.includes(tool));
  };
  const t3CodeTools = (botId: string, known: boolean): readonly Tool[] => {
    const deny = record.view((state) => state.bot(botId)?.rules?.deny) ?? [];
    const changes = givesT3Changes(deny, known);
    return T3_CODE_TOOLS.filter((tool) => changes || !T3_CODE_CHANGES.has(tool));
  };

  /** The task's running turn, by the record; undefined for none. */
  const runningTurnOf = (taskId: string): string | undefined =>
    record.snapshot(taskId, 1).turns.find((each) => each.status === "running")?.id;

  /**
   * Refuses a call of `tool` that the bot's own rules deny, as they are now, with a row in the
   * task's chat that says what was blocked and by which rule, as for a call its program refuses.
   * `input`, of a call that hasn't begun: one that names a connected account is a row in that
   * account's access history too. A call that has begun keeps its own row there.
   */
  const heldToRules = ({ botId, taskId }: Grant, tool: string, input?: unknown): void => {
    const deny = record.view((state) => state.bot(botId)?.rules?.deny) ?? [];
    const rule = denyingRule(deny, `mcp__${TOOL_SERVER_NAME}__${tool}`);
    if (rule === undefined) return;
    const what = deniedWords(rule);
    commit("turn.notice", { taskId, blocked: what, rule: denyRule(rule) });
    if (input !== undefined) refusedAccess(record, botId, tool, input);
    throw new ToolRefusal(refusalText(what));
  };

  /**
   * Whether the bot asks before each use of the engine's `tool`, as it is set now or, on a machine
   * bots work on, was as its session opened: the program there doesn't ask about one of those.
   */
  const ruleAsks = ({ botId, askFirst }: Grant, tool: string): boolean => {
    const now = record.view((state) => state.bot(botId)?.askFirst) ?? [];
    const name = `mcp__${TOOL_SERVER_NAME}__${tool}`;
    return denyingRule([...now, ...askFirst], name) !== undefined;
  };

  /**
   * What a tool with a card of its own waits on: the card's answer. After a yes the bot's rules and
   * whose words the turn has are checked again, as either may have changed while the card waited, and
   * a call they refuse then gets `RuledOut` in place of the answer. A no stays the person's own.
   * `ruledOut` asks the same again later in the call.
   */
  const answeredUnderRules = (
    grant: Grant,
    tool: Tool,
    context: ToolContext,
    turnId: string | undefined,
  ): Required<Pick<ToolContext, "awaitAnswer" | "ruledOut">> => {
    const refused = (): string | undefined => {
      try {
        heldToRules(grant, tool.name);
        heldToWords(tool, grant.taskId, turnId);
        return undefined;
      } catch (error) {
        if (error instanceof ToolRefusal) return error.message;
        throw error;
      }
    };
    return {
      ruledOut: () => refused() !== undefined,
      async awaitAnswer(...args) {
        const answer = await context.awaitAnswer(...args);
        const yes = answer !== undefined && "optionId" in answer && answer.optionId !== DECLINE;
        const why = yes ? refused() : undefined;
        if (why !== undefined) throw new RuledOut(why);
        return answer;
      },
    };
  };

  /**
   * Refuses a call of a tool in `MANAGING` to a turn whose words may not change settings, and, with
   * a team or once a message came from Slack or Discord, one that came while no turn ran. One in
   * `OWNERS_CHANGES` is refused to a turn that read someone else's words. One in `REPAIRS` is
   * refused once a look after a repair still found something wrong, also when the run is over.
   */
  const heldToWords = (tool: Tool, taskId: string, turnId: string | undefined): void => {
    if (REPAIRS.has(tool) && checks.over({ taskId, turnId })) throw new ToolRefusal(REPAIRS_OVER);
    if (OWNERS_CHANGES.has(tool) && record.view((state) => readIn(state, turnId)) !== undefined)
      throw new ToolRefusal(RUN_READ_OTHERS);
    if (!MANAGING.has(tool)) return;
    if (turnId === undefined && record.view(wordsCount)) throw new ToolRefusal(NO_TURN);
    const may = record.view(
      (state) => wordsMayManage(state, turnId) && readIn(state, turnId) !== "operate",
    );
    if (!may) throw new ToolRefusal(NOT_MANAGING);
  };

  /** Which `OWN_TASK_TOOLS` call of the turn this one is, let through or asked. */
  const startsNow = (grant: Grant, turnId: string | undefined): number | undefined => {
    if (turnId === undefined) return undefined;
    if (grant.starts?.turnId !== turnId) grant.starts = { turnId, count: 0 };
    return ++grant.starts.count;
  };

  /**
   * `madeIn`: for a session on a machine, the turn its call was made in, as the home says it.
   * `limitAsks`: that machine's own limit asks before changes, whatever the bot's setting is now.
   * `offered`: the file the call names there.
   */
  const register = (
    server: McpServer,
    tool: Tool,
    context: ToolContext,
    grant: Grant,
    made: Call,
    madeIn: string | undefined,
    limitAsks = false,
    offered?: OfferedFile,
  ): void => {
    server.registerTool(
      tool.name,
      { description: tool.description, inputSchema: tool.input },
      async (
        given: Record<string, unknown>,
        extra: RequestHandlerExtra<ServerRequest, ServerNotification>,
      ) => {
        grant.ran += 1;
        let input = given;
        // A call with its ticket is the engine's own from here, for the item the ticket was made
        // for: it is marked before it runs, whatever it then answers.
        const claim = take(grant.tickets, proofIn(extra._meta, ENGINE_TICKET));
        // Said from the call's start, and of a call that fails too.
        const own = tool.title?.(input as never, record);
        const named = own === undefined ? {} : { title: own };
        if (claim !== undefined) {
          made.item = claim;
          grant.onCall?.({ ...claim, tool: tool.name, ...named });
        }
        // Without one, a receipt in the answer, when the session takes them.
        const answering =
          claim === undefined && grant.receipts !== undefined
            ? runningTurnOf(grant.taskId)
            : undefined;
        let text: string;
        let startedTaskId: string | undefined;
        let png: string | undefined;
        let title: string | undefined;
        let existed: true | undefined;
        let placed: ((itemId: string) => void) | undefined;
        let refused: true | undefined;
        let refusedFiles: FilesRefused | undefined;
        let forPerson: string | undefined;
        let advice: string | undefined;
        let isError = false;
        const settled = grant.elsewhere ? undefined : saysUnderWay(extra);
        const notHandedOff = () => {
          if (!grant.started?.handedOff) return;
          refusedAccess(record, grant.botId, tool.name, input);
          throw new ToolRefusal("This turn handed off its work.");
        };
        try {
          // Between acceptance and the program reporting the completed call, a parallel
          // request on this session must not start the same work again.
          notHandedOff();
          if (grant.elsewhere) {
            const running = runningTurnOf(grant.taskId);
            // A ticket it brings is one made in that turn and not used yet. A call with none only
            // where this engine answers it with a receipt, which this engine decides.
            const brought =
              typeof extra._meta === "object" &&
              extra._meta !== null &&
              ENGINE_TICKET in extra._meta;
            const ours =
              claim === undefined
                ? !brought && grant.receipts !== undefined
                : claim.turnId === madeIn;
            if (madeIn === undefined || madeIn !== running || !ours) {
              throw new ToolRefusal(NOT_ITS_TURN);
            }
          }
          // Whatever program made the call, and whether or not it asks first.
          heldToRules(grant, tool.name, input);
          // This call's own turn, so a tool can hold what it does to the turn that asked for it.
          const turnId = claim?.turnId ?? madeIn ?? runningTurnOf(grant.taskId);
          if (tool === computer?.tool && turnId !== undefined) onMac.add(turnId);
          const heldToWork = () =>
            record.view((state) =>
              heldToItsWork(state, grant.work, [turnId, state.runningTurn(grant.taskId)?.id]),
            );
          const heldToTeam = () => {
            if (turnId === undefined) return;
            const why = record.view((state) => teamRunRefusal(state, turnId));
            if (why) throw new ToolRefusal(why);
          };
          const held = () => {
            heldToTeam();
            heldToWork();
            notHandedOff();
            heldToRules(grant, tool.name, input);
            heldToWords(tool, grant.taskId, turnId);
          };
          const call = {
            ...context,
            ...(turnId === undefined
              ? {}
              : { turnId, commit: commitIn(turnId), checkingApp: () => checkingApp(turnId) }),
            ...(offered && {
              offered: {
                ...offered,
                // Checked again once it came: a rule may be new since.
                take: async (signal: AbortSignal) => {
                  const bytes = await offered.take(signal);
                  held();
                  return bytes;
                },
              },
            }),
            ...(tool.ownCard && {
              ...answeredUnderRules(grant, tool, context, turnId),
              ruleAsked: () => ruleAsks(grant, tool.name),
            }),
            ...((claim === undefined
              ? grant.receipts !== undefined
              : claim.itemId.length <= NAME_CHARS) && { itemKnown: true as const }),
            ...(claim === undefined
              ? {}
              : {
                  ...(claim.itemId.length <= NAME_CHARS && { itemId: claim.itemId }),
                  tellStarted: (started: string) =>
                    grant.onCall?.({ ...claim, tool: tool.name, startedTaskId: started }),
                }),
          };
          // Before any card, and again after a yes: words can join the turn while it waits.
          heldToTeam();
          heldToWork();
          heldToWords(tool, grant.taskId, turnId);
          // From here the call is for one account and the same days, also while a card waits.
          if (grant.work) closedToUnnamed(tool, input, call);
          input = withTimes(tool.name, withAccount(tool.name, input, call));
          if (grant.work) {
            await allowedAccounts(tool, input, call, () => {
              heldToWork();
              heldToRules(grant, tool.name, input);
            });
          }
          let approved: Pick<ToolContext, "approved" | "approvedChat"> = {};
          let unasked = false;
          let unheld = true;
          // It only adds a question: every refusal came before it, and comes again after a yes. A
          // tool with a card of its own asks on that one (`ToolContext.ruleAsked`).
          const ruleAsked = tool.ownCard !== true && ruleAsks(grant, tool.name);
          const must = tool.mustAsk?.(input as never, call) === true;
          if (grant.asks || ruleAsked || must) {
            const done = tool.doneBefore?.(input, call) === true;
            const count =
              !done && OWN_TASK_TOOLS.has(tool.name) ? startsNow(grant, turnId) : undefined;
            // The bot's setting as it is at this call: turned on in the middle of a run, it holds.
            // With a team, a Member's words in the turn ask too. Turned off on its card, it holds until
            // the run ends.
            const asking =
              grant.asks &&
              (limitAsks ||
                stillAsks(turnId) ||
                record.view((state) => turnAsks(state, grant.botId, turnId))) &&
              (grant.work ? asksInWork(tool) : asksFirst(tool, count));
            if (!done && (asking || ruleAsked || must)) {
              unheld = false;
              unasked = !ruleAsked && !must && tool.allowed?.(input, call) === true;
              if (!unasked) {
                // No await between confirmation and the synchronous write of a schedule.
                const confirm = await askPerson(tool, input, call, held, ruleAsked);
                approved = confirm();
              }
            }
          }
          heldToTeam();
          const before = WRITES_OWN_FILES.has(tool)
            ? lookBefore(record, botsRoot, grant.botId)
            : undefined;
          const result: ToolResult = await tool.run(input as never, {
            ...call,
            ...approved,
            ...(unasked && { unasked }),
            ...(unheld && { unheld }),
          });
          keepChanges(record, botsRoot, before, { turnId });
          if (typeof result !== "string" && result.setting)
            advice = settingLink(record.engineId, context.botId, result.setting);
          ({ text, startedTaskId, png, title, existed, placed, forPerson } =
            typeof result === "string" ? { text: result } : result);
        } catch (error) {
          isError = true;
          if (error instanceof ToolRefusal) {
            text = error.message;
            title = error.title;
            placed = error.placed;
            forPerson = error.forPerson;
            advice = error.setting
              ? settingLink(record.engineId, context.botId, error.setting)
              : error.advice;
            if (advice) forPerson ??= text;
            // It refuses only before it starts a task, so the message went to no bot. When that is
            // how its card ended, the card says it.
            if (tool === messageBot && !(error instanceof NotAllowed)) {
              refused = true;
              const { files } = error;
              const hidden = record.view((state) => hidesPaths(state, [files?.name]));
              refusedFiles = files && hidden ? { why: files.why } : files;
            }
          } else if (error instanceof BotError) text = sentence(error.message);
          else {
            lastError = error;
            text = "The tool failed.";
          }
        } finally {
          settled?.();
        }
        // What a tool returns holds words of people and other bots: none reads as the engine's mark.
        text = cutResult(guardMark(text));
        // A task it started is named apart from the text, as the engine made it: the adapter puts
        // it on this call's work item.
        const started =
          startedTaskId === undefined
            ? []
            : [
                {
                  type: "resource_link" as const,
                  uri: `${STARTED_TASK_ADDRESS}${startedTaskId}`,
                  name: "Started task",
                },
              ];
        // The title the record had at this call: only for a call that did what it was asked, or that
        // may have (`ToolRefusal.title`).
        const titled = {
          ...(title !== undefined && title !== "" ? { title } : {}),
          ...(!isError && existed === true ? { existed } : {}),
          ...(refused === true ? { refused } : {}),
          ...(refusedFiles === undefined ? {} : { refusedFiles }),
          ...(forPerson === undefined ? {} : { forPerson }),
        };
        if (claim !== undefined && Object.keys(titled).length > 0)
          grant.onCall?.({ ...claim, tool: tool.name, ...titled });
        // The call's work item, to a tool that keeps what it did by it: now with a ticket, else as
        // its receipt is taken.
        // A refused call tells it only when the refusal kept what it did (`ToolRefusal.placed`).
        const told = placed;
        if (claim !== undefined) tell(told, claim.itemId);
        const receipt =
          answering === undefined
            ? undefined
            : hold(grant.receipts!, {
                turnId: answering,
                tool: tool.name,
                ...named,
                ...titled,
                ...(told === undefined ? {} : { placed: told }),
              });
        return {
          content: [
            { type: "text" as const, text },
            ...(advice ? [{ type: "text" as const, text: advice }] : []),
            ...started,
            ...(png ? [{ type: "image" as const, mimeType: "image/png", data: png }] : []),
          ],
          ...(isError ? { isError } : {}),
          ...(receipt === undefined ? {} : { _meta: { [ENGINE_RECEIPT]: receipt } }),
        };
      },
    );
  };

  /**
   * A program that stops waiting for a call may leave its connection open and only say so. The
   * call ends then, as on a closed connection: a question it asked stays open, and no answer goes
   * to a call nobody reads. An id two calls of the session carry names neither.
   */
  const givenUp = (grant: Grant, id: unknown): void => {
    const named = [...grant.calls].filter((call) => call.id !== undefined && call.id === id);
    if (named.length === 1) named[0]!.abort.abort();
  };

  const serve = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const grant = closed ? undefined : authenticate(request.headers.authorization);
    // Nothing else is said to a caller without a live token.
    if (grant === undefined) return void response.writeHead(401).end();
    grant.heard = true;
    // Stateless: no stream of the server's own to open, no session to end.
    if (request.method !== "POST") return void response.writeHead(405, { Allow: "POST" }).end();
    const atWork = [...grant.calls].filter((each) => !each.waits).length;
    const full = atWork >= MAX_CALLS_IN_FLIGHT || grant.calls.size >= MAX_CALLS_HELD;
    const call: Call = { abort: new AbortController(), waits: false };
    if (!full) grant.calls.add(call);
    response.once("close", () => {
      call.abort.abort();
      grant.calls.delete(call);
    });
    // A token ended while the call ran closes its connection.
    call.abort.signal.addEventListener("abort", () => {
      if (!response.writableEnded) response.destroy();
    });
    const body = await bodyOf(request);
    // Its session ended, or its program left, while it was read.
    if (call.abort.signal.aborted) return;
    const asked = messagesIn(body);
    // A note that a call was given up is taken whatever else is in flight.
    const notes = asked.filter(({ method }) => method === "notifications/cancelled");
    for (const { params } of notes) givenUp(grant, params?.requestId);
    if (full) {
      const noted = notes.length > 0 && notes.length === asked.length;
      return void response.writeHead(noted ? 202 : 429).end();
    }
    if (body === "too-large") return void response.writeHead(413).end();
    const server = new McpServer({ name: "clawtrate", version: ENGINE_VERSION });
    const context = contextFor(grant, call);
    const said = request.headers[CALL_TURN_HEADER];
    const madeIn = grant.elsewhere && typeof said === "string" ? said : undefined;
    const limitAsks = grant.elsewhere && request.headers[CALL_ASKS_HEADER] !== undefined;
    const word = request.headers[CALL_OFFER_HEADER];
    const file = grant.elsewhere && typeof word === "string" ? options.offered?.(word) : undefined;
    const tools = offered(grant);
    for (const tool of tools) {
      register(server, tool, context, grant, call, madeIn, limitAsks, file);
    }
    // A program may still call a tool it saw before a phone was unpaired or a rule changed.
    // Real work from a private chat has nothing of T3 Code's, as any tool not on its list.
    if (!grant.work) {
      const called = new Set(
        asked.flatMap(({ method, params }) => (method === "tools/call" ? [params?.name] : [])),
      );
      const changes = !grant.elsewhere && options.t3Code !== undefined ? T3_CODE_CHANGES : [];
      for (const tool of [...changes, ...WIDGET_TOOLS])
        if (called.has(tool.name) && !tools.includes(tool))
          register(server, tool, context, grant, call, madeIn);
    }
    // Plain JSON, but for a call that asks for its progress: an event stream, so there is something
    // to send while it waits, and its program doesn't give it up. A machine's link carries one
    // whole answer, so nothing is sent there before it (`remote.ts`).
    const streams =
      !grant.elsewhere &&
      asked.some(
        ({ method, params }) =>
          method === "tools/call" && params?._meta?.progressToken !== undefined,
      );
    if (streams && !response.shouldKeepAlive) {
      // The transport explicitly asks for keep-alive on progress streams. Set a header so
      // Node merges writeHead through setHeader, and keep this reply's connection policy.
      response.setHeader("Connection", "close");
      const setHeader = response.setHeader.bind(response);
      response.setHeader = (name, value) =>
        setHeader(name, name.toLowerCase() === "connection" ? "close" : value);
    }
    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: !streams });
    response.once("close", () => void server.close().catch(() => {}));
    await server.connect(transport);
    const deliver = transport.onmessage;
    transport.onmessage = (message, extra) => {
      if ("method" in message && message.method === "tools/call" && "id" in message)
        call.id = message.id;
      deliver?.(ticketToMeta(message), extra);
    };
    await transport.handleRequest(request, response, body ?? {});
  };

  return {
    grant(botId, taskId, calls = {}) {
      if (closed || url === undefined) return undefined;
      const token = randomBytes(32).toString("base64url");
      const hash = digest(token);
      const grant: Grant = {
        hash,
        botId,
        taskId,
        calls: new Set(),
        started: undefined,
        tickets: new Map(),
        receipts: calls.receipts === true ? new Map() : undefined,
        known: calls.receipts === true || calls.tickets === true,
        onCall: calls.engineCall,
        heard: false,
        ran: 0,
        elsewhere: calls.elsewhere === true,
        sendsFiles: calls.sendsFiles === true,
        waiting: calls.waiting,
        saving: calls.saving,
        asks: calls.asks === true,
        askFirst: calls.askFirst ?? [],
        asksChanges: calls.asksChanges ?? false,
        work: calls.work === true,
        starts: undefined,
      };
      grants.set(hash.toString("hex"), grant);
      const ticket =
        calls.engineCall === undefined
          ? {}
          : {
              ticket: (turnId: string, itemId: string, within?: string) =>
                hold(grant.tickets, { turnId, itemId, within }),
            };
      return {
        toolServer: { url, bearerToken: token, ...ticket },
        ...(grant.asks && { asks: offered(grant).map((tool) => tool.name) }),
        revoke: () => {
          if (grants.get(hash.toString("hex")) === grant) end(grant);
        },
        heard: () => grant.heard,
        ran: () => grant.ran,
        redeem(turnId, receipt, itemId) {
          const taken = take(grant.receipts, receipt);
          if (taken?.turnId !== turnId) return undefined;
          const { placed, ...call } = taken;
          tell(placed, itemId);
          return call;
        },
      };
    },
    answer(turnId, requestId, answer) {
      const waiter = waiters.get(`${turnId}\n${requestId}`);
      waiter?.resolve(answer);
      return waiter !== undefined;
    },
    checkingApps,
    usedMac: (turnId) => onMac.has(turnId),
    ...(computer &&
      options.computerHost && {
        computer: computer.callers(commit, record),
        personAtMac: computer.person,
        macInUse: computer.inUse,
        ...(options.computerHost.preview && { macSession: computer.session }),
      }),
    readers: () => ({ "task.file": taskFileReader(record, files) }),
    listening(address) {
      url = address;
    },
    handle(request, response) {
      serve(request, response).catch((error: unknown) => {
        lastError = error;
        if (!response.headersSent) response.writeHead(500).end();
        else response.destroy();
      });
    },
    close() {
      closed = true;
      unsubscribe();
      signIns.close();
      turnReads.close();
      checks.close();
      computer?.close();
      for (const grant of [...grants.values()]) end(grant);
      for (const waiter of [...waiters.values()]) waiter.resolve(undefined);
    },
    get lastError() {
      return lastError;
    },
  };
}
