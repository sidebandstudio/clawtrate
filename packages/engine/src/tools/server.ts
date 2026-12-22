// The engine's tools for agents: an MCP endpoint at `/mcp` on the engine's own HTTP server,
// stateless, one MCP server a request. Each agent session gets its own token; only its SHA-256 is
// kept, in memory, with the bot and task it stands for, and every tool acts as that bot in that
// task. The engine server checks `Host` and refuses an `Origin` before a request reaches here.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getParseErrorMessage } from "@modelcontextprotocol/sdk/server/zod-compat.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import {
  deniedWords,
  denyingRule,
  ENGINE_RECEIPT,
  ENGINE_TICKET,
  ENGINE_TICKET_ARGUMENT,
  engineToolPrompt,
  proofIn,
  refusalText,
  STARTED_TASK_ADDRESS,
  TOOL_SERVER_NAME,
  type EngineToolCard,
  type EngineToolRefusal,
  type RequestAnswer,
} from "@clawtrate/agents";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import {
  ErrorCode,
  McpError,
  type JSONRPCMessage,
  type RequestId,
  type ServerNotification,
  type ServerRequest,
} from "@modelcontextprotocol/sdk/types.js";
import { ENGINE_VERSION } from "../version.ts";
import type { EngineRecord } from "../record.ts";
import type { OwnerMarks } from "../turns/owner-marks.ts";
import type { EngineCall, ToolGrants } from "../turns/runner.ts";
import type { StoredEvent } from "../types.ts";
import { REPORT_ID_PREFIX } from "../worker.ts";
import { isOffered } from "../wire/frames.ts";
import { BotError } from "../bots/files.ts";
import { sentence } from "../bots/record.ts";
import type { DirectCall } from "../server.ts";
import type { DirectRequest } from "../bots/work.ts";
import type { ComputerHost } from "../computer.ts";
import { computerTool } from "./computer.ts";
import type { GoogleUse } from "../connections/accounts.ts";
import { googleTools } from "./google.ts";
import { askQuestion } from "./ask-question.ts";
import { cutResult } from "./limits.ts";
import { makeBot } from "./make-bot.ts";
import { forgetTool, MEMORY_TOOLS_ELSEWHERE, rememberTool, replaceMemoryTool } from "./memory.ts";
import { PROFILE_FOLDER } from "../memory/index.ts";
import { guardMark } from "../situation.ts";
import { createFileStore, sweepUnused, taskFileReader, type FileStore } from "./files.ts";
import { engineCard, MAX_WAITING_CALLS, messageBot } from "./message-bot.ts";
import { previewPage, renderPage } from "./page.ts";
import { proposeBrief } from "./propose-brief.ts";
import { publishBrief } from "./publish-brief.ts";
import { sendFile } from "./send-file.ts";
import { setBotPicture } from "./set-bot-picture.ts";
import { readTask } from "./read-task.ts";
import { renameBot } from "./rename-bot.ts";
import { setAsking, setInstructions, setJob } from "./own-settings.ts";
import { RUN_SETTING_TOOLS, setEffort } from "./run-settings.ts";
import { ROUTINE_TOOLS } from "./routines.ts";
import { scheduleCheckIn } from "./schedule-check-in.ts";
import { startBrief } from "./start-brief.ts";
import { startTask } from "./start-task.ts";
import { createTurnSignIns, SIGN_IN_WORDS, signInAgent, signInFor } from "./sign-in.ts";
import { setOwnModel, SETTINGS_TOOLS } from "./subscriptions.ts";
import {
  ToolRefusal,
  type Tool,
  type ToolContext,
  type ToolPrograms,
  type ToolResult,
} from "./tool.ts";

export const MCP_PATH = "/mcp";
/** What may leave a stored file that nothing holds. */
const SWEPT_AFTER = new Set(["task.deleted", "bot.purged", "turn.cancelled", "file.dropped"]);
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
  scheduleCheckIn,
  ...ROUTINE_TOOLS,
  makeBot,
  startBrief,
  publishBrief,
  proposeBrief,
  rememberTool,
  forgetTool,
  replaceMemoryTool,
  setJob,
  setInstructions,
  setAsking,
  ...RUN_SETTING_TOOLS,
  ...SETTINGS_TOOLS,
  signInAgent,
];

/**
 * A session on another machine: only its own model, none of this engine's subscriptions or
 * sign-ins, no make_bot, whose bot would work here with this engine's reach, no send_file, which
 * can't take a file from its folder there (`botFile`), and its own memory without the person's
 * profile.
 */
const TOOLS_ELSEWHERE: readonly Tool[] = [
  ...TOOLS.filter(
    (tool) =>
      tool !== makeBot &&
      tool !== sendFile &&
      tool !== signInAgent &&
      ![rememberTool, forgetTool, replaceMemoryTool].includes(tool) &&
      !SETTINGS_TOOLS.includes(tool),
  ),
  ...MEMORY_TOOLS_ELSEWHERE,
  setOwnModel,
];

export interface ToolEndpointOptions {
  /** Absent while off. A standalone Mac engine without its app gets null. */
  computerHost?: ComputerHost | null;
  /** Present only while Google sign-in is configured: the tools that use a granted account. */
  google?: GoogleUse;
  record: EngineRecord;
  /** The agents' programs, for the tools of Settings › Subscriptions; absent where none are looked at. */
  programs?: ToolPrograms;
  /** Which turns have only the owner's words; without it, none is taken to. */
  owners?: Pick<OwnerMarks, "only">;
  botsRoot: string;
  /** The engine's own folder: handed-over files are stored under `files` in it. */
  home: string;
  /** The store in `home`, when the engine shares it; else the endpoint opens it. */
  files?: FileStore;
  clock?: { now(): number };
}

export interface ToolEndpoint extends ToolGrants {
  readonly computer?: Record<string, DirectRequest | DirectCall>;
  /** Set by the engine server once it listens; until then no session gets a token. */
  listening(url: string | undefined): void;
  /** Answers one request to `/mcp` that passed the server's own checks. */
  handle(request: IncomingMessage, response: ServerResponse): void;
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
  readonly tickets: Map<string, { turnId: string; itemId: string }>;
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
          placed?: (itemId: string) => void;
        }
      >
    | undefined;
  /** Told of each call of the engine's tool its handler took with its ticket. */
  readonly onCall: ((call: EngineCall) => void) | undefined;
  /** A request has come with this session's token: its program reached the engine's tools. */
  heard: boolean;
  /** How many calls of the engine's tools it ran for this session. */
  ran: number;
  /**
   * The session runs on a machine bots work on: that machine's program holds the bot's rules, and
   * so does this endpoint, as a machine can call it on its own.
   */
  readonly elsewhere: boolean;
}

/**
 * The header a machine's tool call comes with from the home's side of its link (`remote.ts`): the
 * turn it was made in, which must still run for the call to.
 */
export const CALL_TURN_HEADER = "x-clawtrate-turn";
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
  params?: { requestId?: unknown; _meta?: { progressToken?: unknown } };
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
    options.computerHost === undefined ? undefined : computerTool(options.computerHost);
  const google = googleTools(options.google);
  const files = options.files ?? createFileStore(options.home);
  const sweepFiles = (): void => sweepUnused(record, files);
  /** By the hex of the token's hash: the token itself is never kept. */
  const grants = new Map<string, Grant>();
  /** Tool calls waiting on a person's answer, by turn and request. */
  const waiters = new Map<string, Waiter>();
  /** Calls waiting on another task's turn, across the engine. */
  let waitingOnTasks = 0;
  let url: string | undefined;
  let closed = false;
  let lastError: unknown;

  const end = (grant: Grant): void => {
    grants.delete(grant.hash.toString("hex"));
    for (const call of grant.calls) call.abort.abort();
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
  // task, a purged bot, a cancelled message and a dropped file go.
  const unsubscribe = record.subscribe((event) => {
    if (SWEPT_AFTER.has(event.kind)) sweepFiles();
    if (event.kind === "computer.changed" && event.payload.on === false)
      computer?.revoke(event.payload.botId);
    if (event.kind === "request.skipped") computer?.skip(event.payload.requestId);
    if (event.kind === "task.deleted") computer?.end(event.taskId);
    if (event.kind === "turn.stopping" || event.kind === "turn.ended")
      computer?.end(event.taskId, event.payload.turnId);
    if (!["turn.stopping", "turn.ended", "task.deleted"].includes(event.kind)) return;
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

  const commit: ToolContext["commit"] = (
    kind,
    payload,
    id = `${REPORT_ID_PREFIX}tool:${randomUUID()}`,
  ) =>
    record.commit({
      id,
      kind,
      payload,
      at: clock.now(),
    });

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
  const ownerOnly = (turnId: string): boolean => options.owners?.only(turnId) === true;

  const contextFor = (
    grant: Grant,
    call: Call,
    signal: AbortSignal = call.abort.signal,
  ): ToolContext => ({
    botId: grant.botId,
    taskId: grant.taskId,
    record,
    ...(options.programs === undefined ? {} : { programs: options.programs }),
    botsRoot,
    ...(grant.elsewhere && { elsewhere: true }),
    profile: join(options.home, PROFILE_FOLDER),
    files,
    sweepFiles,
    signal,
    commit,
    refusal: (kind, payload) =>
      record.refusal({
        id: `${REPORT_ID_PREFIX}tool:${randomUUID()}`,
        kind,
        payload,
        at: clock.now(),
      }),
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
            until.removeEventListener("abort", aborted);
            resolve(answer);
          };
          const aborted = () => done(undefined);
          if (until.aborted) return aborted();
          // Waiting before it opens, so an answer can never come before anyone waits.
          waiters.set(key, { taskId: grant.taskId, turnId, resolve: done });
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
  });

  /** The task's running turn, by the record; undefined for none. */
  const runningTurnOf = (taskId: string): string | undefined =>
    record.snapshot(taskId, 1).turns.find((each) => each.status === "running")?.id;

  /**
   * Why a call of `name` with `input` would be refused now, before anyone is asked: input the tool
   * would not take, in the words the MCP server refuses it with as it runs, or the tool's own
   * `refusal`, with whether it lasts. Undefined for a call that may be asked. A message
   * `message_bot` refuses goes to no bot, so its work item `call`, when it is known, is marked as
   * one refused while it runs is.
   */
  const refusedAnyway = (
    grant: Grant,
    name: string,
    input: Record<string, unknown>,
    call: Parameters<EngineToolCard>[2],
  ): EngineToolRefusal | undefined => {
    // The tools `register` gives this grant, and no other.
    const offered = [
      ...(grant.elsewhere ? TOOLS_ELSEWHERE : TOOLS),
      ...(computer ? [computer.tool] : []),
      ...(grant.elsewhere ? [] : google),
    ];
    const tool = offered.find((each) => each.name === name);
    if (tool === undefined) return undefined;
    const given = z.object(tool.input).safeParse(input);
    if (!given.success) {
      const why = getParseErrorMessage(given.error);
      const { message } = new McpError(
        ErrorCode.InvalidParams,
        `Input validation error: Invalid arguments for tool ${name}: ${why}`,
      );
      return { refused: message };
    }
    if (tool.refusal === undefined) return undefined;
    const turnId = runningTurnOf(grant.taskId);
    const context = contextFor(grant, { abort: new AbortController(), waits: false });
    let why: EngineToolRefusal | undefined;
    try {
      const said = tool.refusal(
        given.data,
        turnId === undefined ? context : { ...context, turnId },
      );
      why = typeof said === "string" ? { refused: said } : said;
    } catch (error) {
      if (error instanceof ToolRefusal) why = { refused: error.message };
      else lastError = error;
    }
    if (why !== undefined && call !== undefined && tool === messageBot)
      grant.onCall?.({ ...call, tool: name, refused: true });
    return why;
  };

  /** `madeIn`: for a session on a machine, the turn its call was made in, as the home says it. */
  const register = (
    server: McpServer,
    tool: Tool,
    context: ToolContext,
    grant: Grant,
    madeIn: string | undefined,
  ): void => {
    server.registerTool(
      tool.name,
      { description: tool.description, inputSchema: tool.input },
      async (
        input: Record<string, unknown>,
        extra: RequestHandlerExtra<ServerRequest, ServerNotification>,
      ) => {
        grant.ran += 1;
        // A call with its ticket is the engine's own from here, for the item the ticket was made
        // for: it is marked before it runs, whatever it then answers.
        const claim = take(grant.tickets, proofIn(extra._meta, ENGINE_TICKET));
        // Said from the call's start, and of a call that fails too.
        const own = tool.title?.(input as never);
        const named = own === undefined ? {} : { title: own };
        if (claim !== undefined) grant.onCall?.({ ...claim, tool: tool.name, ...named });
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
        let isError = false;
        const settled = grant.elsewhere ? undefined : saysUnderWay(extra);
        try {
          // Between acceptance and the program reporting the completed call, a parallel
          // request on this session must not start the same work again.
          if (grant.started?.handedOff) throw new ToolRefusal("This turn handed off its work.");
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
            const deny = record.view((state) => state.bot(grant.botId)?.rules?.deny) ?? [];
            const rule = denyingRule(deny, `mcp__${TOOL_SERVER_NAME}__${tool.name}`);
            if (rule !== undefined) throw new ToolRefusal(refusalText(deniedWords(rule)));
          }
          // This call's own turn, so a tool can hold what it does to the turn that asked for it.
          const turnId = claim?.turnId ?? madeIn ?? runningTurnOf(grant.taskId);
          const call = {
            ...context,
            ...(turnId === undefined ? {} : { turnId }),
            ...(claim === undefined
              ? {}
              : {
                  tellStarted: (started: string) =>
                    grant.onCall?.({ ...claim, tool: tool.name, startedTaskId: started }),
                }),
          };
          const result: ToolResult = await tool.run(input as never, call);
          ({ text, startedTaskId, png, title, existed, placed } =
            typeof result === "string" ? { text: result } : result);
        } catch (error) {
          isError = true;
          if (error instanceof ToolRefusal) {
            text = error.message;
            // It refuses only before it starts a task, so the message went to no bot.
            if (tool === messageBot) refused = true;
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
        // The title the record had at this call: only for a call that did what it was asked.
        const titled = {
          ...(!isError && title !== undefined && title !== "" ? { title } : {}),
          ...(!isError && existed === true ? { existed } : {}),
          ...(refused === true ? { refused } : {}),
        };
        if (claim !== undefined && Object.keys(titled).length > 0)
          grant.onCall?.({ ...claim, tool: tool.name, ...titled });
        // The call's work item, to a tool that keeps what it did by it: now with a ticket, else as
        // its receipt is taken.
        const told = isError ? undefined : placed;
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
    for (const tool of grant.elsewhere ? TOOLS_ELSEWHERE : TOOLS)
      register(server, tool, context, grant, madeIn);
    if (!grant.elsewhere) {
      if (computer) register(server, computer.tool, context, grant, madeIn);
      for (const tool of google) register(server, tool, context, grant, madeIn);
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
        onCall: calls.engineCall,
        heard: false,
        ran: 0,
        elsewhere: calls.elsewhere === true,
      };
      grants.set(hash.toString("hex"), grant);
      const ticket =
        calls.engineCall === undefined
          ? {}
          : {
              ticket: (turnId: string, itemId: string) => hold(grant.tickets, { turnId, itemId }),
            };
      return {
        toolServer: { url, bearerToken: token, ...ticket },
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
        // A call the engine would refuse anyway is refused with no card. A card names the bot whose
        // effort changes, or the bot's own routine a change is for, as it is called now, or the bot
        // a message will go to (`engineCard`); else the adapter's own words.
        card(tool, input, call) {
          const refused = refusedAnyway(grant, tool, input, call);
          if (refused !== undefined) return refused;
          if (tool === setEffort.name) {
            const botName = record.view((state) => state.bot(botId)?.name);
            return botName === undefined ? undefined : engineToolPrompt(tool, input, { botName });
          }
          if (tool === signInAgent.name)
            return isOffered(input.agent)
              ? SIGN_IN_WORDS.card(signInFor(input.agent).name)
              : undefined;
          if (ROUTINE_TOOLS.some((each) => each.name === tool)) {
            const { routine_id: id } = input;
            const routine =
              typeof id === "string" ? record.view((state) => state.checkIn(id)) : undefined;
            return routine?.botId === botId
              ? engineToolPrompt(tool, input, { routineName: routine.name })
              : undefined;
          }
          return engineCard(
            record.view((state) => state.bots()),
            tool,
            input,
          );
        },
      };
    },
    answer(turnId, requestId, answer) {
      const waiter = waiters.get(`${turnId}\n${requestId}`);
      waiter?.resolve(answer);
      return waiter !== undefined;
    },
    ...(computer && options.computerHost && { computer: computer.callers(commit, record) }),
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
      computer?.close();
      for (const grant of [...grants.values()]) end(grant);
      for (const waiter of [...waiters.values()]) waiter.resolve(undefined);
    },
    get lastError() {
      return lastError;
    },
  };
}
