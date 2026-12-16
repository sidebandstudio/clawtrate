// The engine's tools for agents: an MCP endpoint at `/mcp` on the engine's own HTTP server,
// stateless, one MCP server a request. Each agent session gets its own token; only its SHA-256 is
// kept, in memory, with the bot and task it stands for, and every tool acts as that bot in that
// task. The engine server checks `Host` and refuses an `Origin` before a request reaches here.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { engineToolPrompt, STARTED_TASK_ADDRESS, type RequestAnswer } from "@clawtrate/agents";
import { ENGINE_VERSION } from "../version.ts";
import type { EngineRecord } from "../record.ts";
import type { ToolGrants } from "../turns/runner.ts";
import type { StoredEvent } from "../types.ts";
import { REPORT_ID_PREFIX } from "../worker.ts";
import { BotError } from "../bots/files.ts";
import { sentence } from "../bots/record.ts";
import type { DirectCall } from "../server.ts";
import type { DirectRequest } from "../bots/work.ts";
import type { ComputerHost } from "../computer.ts";
import { computerTool } from "./computer.ts";
import { askQuestion } from "./ask-question.ts";
import { MAX_TOOL_RESULT_CHARS } from "./limits.ts";
import { makeBot } from "./make-bot.ts";
import { guardMark } from "../situation.ts";
import { createFileStore, sweepUnused, taskFileReader, type FileStore } from "./files.ts";
import { botNamed, MAX_WAITING_CALLS, messageBot } from "./message-bot.ts";
import { previewPage, renderPage } from "./page.ts";
import { sendFile } from "./send-file.ts";
import { setBotPicture } from "./set-bot-picture.ts";
import { readTask } from "./read-task.ts";
import { renameBot } from "./rename-bot.ts";
import { scheduleCheckIn } from "./schedule-check-in.ts";
import { startTask } from "./start-task.ts";
import { ToolRefusal, type Tool, type ToolContext, type ToolResult } from "./tool.ts";

export const MCP_PATH = "/mcp";
/** What may leave a stored file that nothing holds. */
const SWEPT_AFTER = new Set(["task.deleted", "bot.purged", "turn.cancelled", "file.dropped"]);
/** A request's body is read up to this many bytes; a longer one is answered 413. */
export const MAX_TOOL_REQUEST_BYTES = 256 * 1024;
/** One agent session has at most this many requests in flight; past it they are answered 429. */
export const MAX_CALLS_IN_FLIGHT = 4;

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
  makeBot,
];

export interface ToolEndpointOptions {
  /** Absent while off. A standalone Mac engine without its app gets null. */
  computerHost?: ComputerHost | null;
  record: EngineRecord;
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

interface Grant {
  readonly hash: Buffer;
  readonly botId: string;
  readonly taskId: string;
  /** Each request in flight, by its abort. */
  readonly calls: Set<AbortController>;
  /** `start_task`'s count, for the turn that last used it. */
  started: { turnId: string; count: number } | undefined;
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
    for (const call of grant.calls) call.abort();
  };

  /** The grant a request's bearer token stands for, compared by its hash in constant time. */
  const authenticate = (header: string | undefined): Grant | undefined => {
    const token = BEARER.exec(header ?? "")?.[1];
    if (token === undefined) return undefined;
    const hash = digest(token);
    const grant = grants.get(hash.toString("hex"));
    return grant !== undefined && timingSafeEqual(grant.hash, hash) ? grant : undefined;
  };

  // A turn's end ends what waits on it; a question it asked stays open. The files of a deleted
  // task, a purged bot, a cancelled message and a dropped file go.
  const unsubscribe = record.subscribe((event) => {
    if (SWEPT_AFTER.has(event.kind)) sweepFiles();
    if (event.kind === "computer.changed" && event.payload.on === false)
      computer?.revoke(event.payload.botId);
    if (event.kind === "request.skipped") computer?.skip(event.payload.requestId);
    if (event.kind === "task.deleted") computer?.end(event.taskId);
    if (event.kind === "turn.stopping" || event.kind === "turn.ended")
      computer?.end(event.taskId, event.payload.turnId);
    if (event.kind !== "turn.ended" && event.kind !== "task.deleted") return;
    for (const waiter of [...waiters.values()]) {
      const ended =
        event.kind === "turn.ended"
          ? waiter.turnId === event.payload.turnId
          : waiter.taskId === event.taskId;
      if (ended) waiter.resolve(undefined);
    }
  });

  // What a stopped engine left: files no task holds.
  sweepFiles();

  const commit: ToolContext["commit"] = (kind, payload) =>
    record.commit({
      id: `${REPORT_ID_PREFIX}tool:${randomUUID()}`,
      kind,
      payload,
      at: clock.now(),
    });

  const contextFor = (grant: Grant, signal: AbortSignal): ToolContext => ({
    botId: grant.botId,
    taskId: grant.taskId,
    record,
    botsRoot,
    files,
    sweepFiles,
    signal,
    commit,
    nextEvent: (match) =>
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
    awaitAnswer: (turnId, requestId, open, until = signal) =>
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
    holdWait() {
      if (waitingOnTasks >= MAX_WAITING_CALLS) return undefined;
      waitingOnTasks += 1;
      let held = true;
      return () => {
        if (held) waitingOnTasks -= 1;
        held = false;
      };
    },
    startedThisTurn(turnId) {
      if (grant.started?.turnId !== turnId) grant.started = { turnId, count: 0 };
      return grant.started;
    },
  });

  const register = (server: McpServer, tool: Tool, context: ToolContext): void => {
    server.registerTool(
      tool.name,
      { description: tool.description, inputSchema: tool.input },
      async (input: Record<string, unknown>) => {
        let text: string;
        let startedTaskId: string | undefined;
        let png: string | undefined;
        let isError = false;
        try {
          const result: ToolResult = await tool.run(input as never, context);
          ({ text, startedTaskId, png } = typeof result === "string" ? { text: result } : result);
        } catch (error) {
          isError = true;
          if (error instanceof ToolRefusal) text = error.message;
          else if (error instanceof BotError) text = sentence(error.message);
          else {
            lastError = error;
            text = "The tool failed.";
          }
        }
        // What a tool returns holds words of people and other bots: none reads as the engine's mark.
        text = guardMark(text);
        if (text.length > MAX_TOOL_RESULT_CHARS) {
          text = `${text.slice(0, MAX_TOOL_RESULT_CHARS)}\n[The rest is left out.]`;
        }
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
        return {
          content: [
            { type: "text" as const, text },
            ...started,
            ...(png ? [{ type: "image" as const, mimeType: "image/png", data: png }] : []),
          ],
          ...(isError ? { isError } : {}),
        };
      },
    );
  };

  const serve = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const grant = closed ? undefined : authenticate(request.headers.authorization);
    // Nothing else is said to a caller without a live token.
    if (grant === undefined) return void response.writeHead(401).end();
    // Stateless: no stream of the server's own to open, no session to end.
    if (request.method !== "POST") return void response.writeHead(405, { Allow: "POST" }).end();
    if (grant.calls.size >= MAX_CALLS_IN_FLIGHT) return void response.writeHead(429).end();
    const call = new AbortController();
    grant.calls.add(call);
    const server = new McpServer({ name: "clawtrate", version: ENGINE_VERSION });
    const context = contextFor(grant, call.signal);
    for (const tool of TOOLS) register(server, tool, context);
    if (computer) register(server, computer.tool, context);
    // Plain JSON: no tool sends anything before its result, so no call needs a stream.
    const transport = new StreamableHTTPServerTransport({
      maxRequestBodySize: MAX_TOOL_REQUEST_BYTES,
      enableJsonResponse: true,
    });
    response.once("close", () => {
      call.abort();
      grant.calls.delete(call);
      void server.close().catch(() => {});
    });
    // A token ended while the call ran closes its connection.
    call.signal.addEventListener("abort", () => {
      if (!response.writableEnded) response.destroy();
    });
    await server.connect(transport);
    await transport.handleRequest(request, response);
  };

  return {
    grant(botId, taskId) {
      if (closed || url === undefined) return undefined;
      const token = randomBytes(32).toString("base64url");
      const hash = digest(token);
      const grant: Grant = { hash, botId, taskId, calls: new Set(), started: undefined };
      grants.set(hash.toString("hex"), grant);
      return {
        toolServer: { url, bearerToken: token },
        revoke: () => {
          if (grants.get(hash.toString("hex")) === grant) end(grant);
        },
        // A message's card names the bot it will go to as it is called now; else the adapter's own.
        card(tool, input) {
          const bot = tool === messageBot.name ? input.bot : undefined;
          const target =
            typeof bot === "string"
              ? botNamed(
                  record.view((state) => state.bots()),
                  bot,
                )
              : undefined;
          return target && engineToolPrompt(tool, input, { botName: target.name });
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
      computer?.close();
      for (const grant of [...grants.values()]) end(grant);
      for (const waiter of [...waiters.values()]) waiter.resolve(undefined);
    },
    get lastError() {
      return lastError;
    },
  };
}
